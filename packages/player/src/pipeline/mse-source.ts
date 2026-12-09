/**
 * MseSource: MediaSource/SourceBuffer state machine + batched appends + frame chasing + buffer trimming.
 * Ported from the foundation project's media.ts and the ne301 iOS strategy:
 * - generation guards prevent stale sourceopen callbacks from polluting a new generation
 * - batched appends: backlog segments are merged within one updateend window, so the producer cannot outrun the consumer
 * - remove runs on an independent timer (remove inside updateend would recursively trigger updateend)
 * - drop frames while the tab is backgrounded + seek to the live edge on returning to the foreground (countermeasure for Chrome pausing video-only media in background tabs)
 */

import type { LatencyParams } from '../core/presets';
import type { CTErrorCode } from '../shared/errors';
import { createLogger } from '../shared/log';

const log = createLogger('mse');
const PLAYBACK_STALL_MS = 5000;
const RECENT_INPUT_MS = 2000;

interface MseSourceCallbacks {
  onFatal: (code: CTErrorCode, detail?: unknown) => void;
  onStarted: () => void;
  onDecodeError?: () => void;
}

type MediaSourceConstructor = new () => MediaSource;

export class MseSource {
  private mediaSource: MediaSource | null = null;

  private sourceBuffer: SourceBuffer | null = null;

  private mimeCodec = '';

  private frameBuffer: Uint8Array[] = [];

  /** 1 = idle and appendable; 0 = updating */
  private updateend = 1;

  private generation = 0;

  private started = false;

  private suspended = false;

  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  private stallTimer: ReturnType<typeof setInterval> | null = null;

  private lastInputAt = 0;

  private lastProgressAt = 0;

  private lastPlaybackTime = 0;

  private stallReported = false;

  private lastSeekTime = 0;

  private lastIosSeekTime = 0;

  private lastDecodeErrorRecovery = 0;

  private readonly video: HTMLVideoElement;

  private readonly params: LatencyParams;

  private readonly cb: MseSourceCallbacks;

  /** playback: full buffering, chasing/trimming disabled, keep feeding data in the background */
  private readonly playbackMode: boolean;

  private speed = 1;

  private readonly onVisibilityChange = () => {
    if (document.hidden || this.suspended || this.playbackMode) return;
    this.seekToLiveEdge();
    this.startPlayback();
  };

  private readonly onVideoError = (e: Event) => this.handleVideoError(e);

  constructor(
    video: HTMLVideoElement,
    params: LatencyParams,
    cb: MseSourceCallbacks,
    playbackMode = false
  ) {
    this.video = video;
    this.params = params;
    this.cb = cb;
    this.playbackMode = playbackMode;
    video.addEventListener('error', this.onVideoError);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** Create the MediaSource and attach it to video.src; the SourceBuffer is created after sourceopen. */
  open(mimeCodec: string): boolean {
    const MS = MseSource.getMediaSourceCtor();
    if (!MS) {
      log.error('MediaSource not supported');
      return false;
    }
    this.closeBuffer(); // stream switch: clear old MS state to prevent decoder cross-talk
    this.mimeCodec = mimeCodec;
    this.generation += 1;
    const gen = this.generation;
    this.started = false;

    try {
      const ms = new MS();
      this.mediaSource = ms;
      // error events from the old src may be queued — detach before swapping src and re-attach after the new src is set
      this.video.removeEventListener('error', this.onVideoError);
      if (this.video.src && this.video.src !== window.location.href) {
        try {
          URL.revokeObjectURL(this.video.src);
        } catch {
          /* ignore */
        }
      }
      // Safari does not attach ManagedMediaSource unless remote playback is
      // disabled (or an alternative AirPlay source is supplied). Without this,
      // sourceopen never fires and queued segments cannot reach a SourceBuffer.
      const managed = (window as unknown as { ManagedMediaSource?: MediaSourceConstructor }).ManagedMediaSource;
      if (managed && ms instanceof managed) this.video.disableRemotePlayback = true;
      this.video.src = URL.createObjectURL(ms);
      this.video.addEventListener('error', this.onVideoError);
      this.video.pause();

      ms.addEventListener('sourceopen', () => {
        if (this.mediaSource !== ms || this.generation !== gen) return;
        this.initSourceBuffer();
        this.flushQueue();
      });
    } catch (err) {
      log.error('open failed', err);
      return false;
    }
    return true;
  }

  private static getMediaSourceCtor(): MediaSourceConstructor | null {
    const w = window as unknown as {
      ManagedMediaSource?: MediaSourceConstructor;
      MediaSource?: MediaSourceConstructor;
    };
    return w.ManagedMediaSource ?? w.MediaSource ?? null;
  }

  private initSourceBuffer(): void {
    if (!this.mediaSource || this.sourceBuffer) return;
    try {
      const sb = this.mediaSource.addSourceBuffer(this.mimeCodec);
      this.sourceBuffer = sb;
      if (sb.mode === 'segments') sb.mode = 'sequence';
      const gen = this.generation;
      sb.addEventListener('updateend', () => {
        if (this.sourceBuffer === sb && this.generation === gen) this.handleUpdateEnd();
      });
      sb.addEventListener('error', (e) => {
        if (this.sourceBuffer !== sb || this.generation !== gen) return;
        log.error('SourceBuffer error', e);
        this.cb.onFatal('DECODE_ERROR', { source: 'sourcebuffer' });
      });
      if (!this.playbackMode) {
        this.startCleanupTimer(); // playback: buffer fully, no trimming
        this.startStallTimer();
      }
    } catch (err) {
      log.error('addSourceBuffer failed', err);
      this.cb.onFatal('CONFIGURE_FAILED', err);
    }
  }

  /** Frame chasing: runs inside the updateend window (lag is based on the latest buffered.end). */
  private handleUpdateEnd(): void {
    this.updateend = 1;
    const sb = this.sourceBuffer;
    if (!sb || !this.mediaSource || this.mediaSource.readyState !== 'open') return;
    if (!this.suspended && !this.playbackMode) this.chaseLiveEdge(sb);
    if (!this.suspended || this.playbackMode) this.flushQueue();
  }

  private chaseLiveEdge(sb: SourceBuffer): void {
    try {
      const { buffered } = sb;
      if (buffered.length === 0) return;
      const lagSec = buffered.end(buffered.length - 1) - this.video.currentTime;
      const now = performance.now();

      if (this.params.usePlaybackRate) {
        if (lagSec * 1000 > this.params.hardSeekMs && now - this.lastSeekTime > this.params.seekCooldownMs) {
          const target = buffered.end(buffered.length - 1) - 0.1;
          if (target > this.video.currentTime) this.video.currentTime = target;
          this.video.playbackRate = 1.0;
          this.lastSeekTime = now;
        } else if (lagSec * 1000 > this.params.chaseStartMs) {
          this.video.playbackRate = this.params.chaseRate;
        } else if (lagSec * 1000 < this.params.startBufferMs) {
          this.video.playbackRate = 1.0;
        }
      } else if (
          lagSec * 1000 > this.params.chaseStartMs
          && now - this.lastIosSeekTime > 1000
        ) {
          const target = buffered.end(buffered.length - 1) - 0.1;
          if (target > this.video.currentTime) this.video.currentTime = target;
          this.lastIosSeekTime = now;
      }
    } catch (err) {
      log.warn('chase error', err);
    }
  }

  private flushQueue(): void {
    const sb = this.sourceBuffer;
    if (!sb || this.updateend !== 1) return;
    try {
      if (sb.updating) return;
    } catch {
      return; // SourceBuffer already removed
    }
    if (this.mediaSource?.readyState !== 'open' || this.video.error) return;
    if (this.frameBuffer.length === 0) return;

    // queue cap: when exceeded, drop the oldest 30% (prevents unbounded backlog growth in background tabs or during stalls)
    if (this.frameBuffer.length > this.params.maxPendingFrames) {
      const drop = Math.floor(this.params.maxPendingFrames * 0.3);
      this.frameBuffer.splice(0, drop);
    }

    const total = this.frameBuffer.reduce((s, b) => s + b.length, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const b of this.frameBuffer) {
      merged.set(b, off);
      off += b.length;
    }
    this.frameBuffer = [];
    try {
      sb.appendBuffer(merged);
      this.updateend = 0;
      this.startPlayback();
    } catch (err) {
      log.error('appendBuffer failed', err);
      this.cb.onFatal('DECODE_ERROR', err);
    }
  }

  private startPlayback(): void {
    if (this.suspended || !this.video.paused) return;
    const { generation } = this;
    this.video.play().then(() => {
      if (generation !== this.generation || this.suspended || this.started) return;
      this.started = true;
      this.cb.onStarted();
    }).catch(() => {
      // Retry autoplay on the next append or when returning to the foreground.
    });
  }

  /** Trim the buffer window on an independent timer (remove must not run inside updateend — it would recurse). */
  private startCleanupTimer(): void {
    this.stopCleanupTimer();
    this.cleanupTimer = setInterval(() => {
      try {
        const sb = this.sourceBuffer;
        if (
          !sb
          || sb.updating
          || this.mediaSource?.readyState !== 'open'
          || !this.video
        ) {
          return;
        }
        const { buffered } = sb;
        if (buffered.length === 0) return;
        const bufferStart = buffered.start(0);
        const bufferEnd = buffered.end(buffered.length - 1);
        const removeEnd = bufferEnd - this.params.bufferWindowSec;
        if (removeEnd > bufferStart && this.video.currentTime > bufferStart) {
          // keep only 0.5s before the playhead (all-intra mode can resume from any keyframe at any time)
          const safeEnd = Math.min(removeEnd, this.video.currentTime - 0.5);
          if (safeEnd > bufferStart) {
            sb.remove(bufferStart, safeEnd);
            const ms = this.mediaSource as MediaSource & {
              setLiveSeekableRange?: (s: number, e: number) => void;
            };
            ms.setLiveSeekableRange?.(safeEnd, bufferEnd);
          }
        }
      } catch {
        /* ignore */
      }
    }, 1000);
  }

  private stopCleanupTimer(): void {
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private startStallTimer(): void {
    if (this.stallTimer !== null) clearInterval(this.stallTimer);
    this.lastProgressAt = Date.now();
    this.lastPlaybackTime = this.video.currentTime;
    this.stallReported = false;
    this.stallTimer = setInterval(() => {
      const now = Date.now();
      const current = this.video.currentTime;
      if (!this.started || this.suspended || document.hidden || this.video.paused || this.video.seeking || this.video.ended || now - this.lastInputAt > RECENT_INPUT_MS) {
        this.lastProgressAt = now;
        this.lastPlaybackTime = current;
        return;
      }
      if (Math.abs(current - this.lastPlaybackTime) >= 0.01) {
        this.lastPlaybackTime = current;
        this.lastProgressAt = now;
        return;
      }
      if (!this.stallReported && now - this.lastProgressAt >= PLAYBACK_STALL_MS) {
        this.stallReported = true;
        this.cb.onFatal('DECODE_ERROR', { source: 'playback-stall' });
      }
    }, 1000);
  }

  append(data: Uint8Array): void {
    // playback mode: keep feeding data even in the background (full buffer for seeking); background dropping is live-only
    if (!this.playbackMode && (this.suspended || document.hidden) && this.mediaSource) return;
    this.lastInputAt = Date.now();
    if (this.frameBuffer.length > this.params.maxPendingFrames) {
      const drop = Math.floor(this.params.maxPendingFrames * 0.3);
      this.frameBuffer.splice(0, drop);
    }
    this.frameBuffer.push(data);
    this.flushQueue();
  }

  seekToLiveEdge(): void {
    const sb = this.sourceBuffer;
    if (!sb) return;
    try {
      const { buffered } = sb;
      if (buffered.length === 0) return;
      const lag = buffered.end(buffered.length - 1) - this.video.currentTime;
      if (lag > this.params.chaseStartMs / 1000) {
        this.video.currentTime = buffered.end(buffered.length - 1) - 0.1;
      }
    } catch {
      /* ignore */
    }
  }

  suspend(): void {
    this.suspended = true;
    this.video.pause();
  }

  resume(): void {
    this.suspended = false;
    if (!this.playbackMode) this.seekToLiveEdge();
    this.startPlayback();
    this.flushQueue();
  }

  /** playback: seek to any position (in seconds) within the buffered range */
  seek(sec: number): void {
    const sb = this.sourceBuffer;
    if (!sb) return;
    try {
      const { buffered } = sb;
      for (let i = 0; i < buffered.length; i++) {
        if (sec >= buffered.start(i) && sec <= buffered.end(i)) {
          this.video.currentTime = sec;
          return;
        }
      }
      // target outside the buffered ranges: jump to the nearest boundary (MSE has no random access into unbuffered regions)
      const last = buffered.length - 1;
      if (last >= 0) {
        this.video.currentTime = sec < buffered.start(0) ? buffered.start(0) : buffered.end(last);
      }
    } catch {
      /* ignore */
    }
  }

  /** playback: speed control (disabled in live mode; the frame-chasing strategy owns playbackRate exclusively) */
  setSpeed(rate: number): void {
    if (!this.playbackMode) return;
    const r = Math.min(4, Math.max(0.25, rate));
    this.speed = r;
    this.video.playbackRate = r;
  }

  timeline(): { durationMs: number | null; positionMs: number; ranges: Array<[number, number]> } {
    const sb = this.sourceBuffer;
    if (!sb) return { durationMs: null, positionMs: 0, ranges: [] };
    try {
      const b = sb.buffered;
      const ranges: Array<[number, number]> = [];
      for (let i = 0; i < b.length; i++) ranges.push([b.start(i), b.end(i)]);
      const durationMs = ranges.length ? ranges[ranges.length - 1][1] * 1000 : null;
      return { durationMs, positionMs: this.video.currentTime * 1000, ranges };
    } catch {
      return { durationMs: null, positionMs: 0, ranges: [] };
    }
  }

  latencyInfo(): { latencyMs: number | null; bufferedMs: number | null } {
    const sb = this.sourceBuffer;
    if (!sb) return { latencyMs: null, bufferedMs: null };
    try {
      const { buffered } = sb;
      if (buffered.length === 0) return { latencyMs: null, bufferedMs: null };
      const end = buffered.end(buffered.length - 1);
      const start = buffered.start(0);
      return {
        latencyMs: Math.max(0, (end - this.video.currentTime) * 1000),
        bufferedMs: (end - start) * 1000,
      };
    } catch {
      return { latencyMs: null, bufferedMs: null };
    }
  }

  private handleVideoError(e: Event): void {
    if (!this.mediaSource) return;
    const target = e.target as HTMLVideoElement;
    const err = target?.error;
    if (!err) return;
    if (err.code === err.MEDIA_ERR_ABORTED) return;
    if (err.code === err.MEDIA_ERR_DECODE) {
      const now = Date.now();
      if (now - this.lastDecodeErrorRecovery < 1000) {
        this.cb.onFatal('DECODE_ERROR', err);
        return;
      }
      this.lastDecodeErrorRecovery = now;
      this.cb.onDecodeError?.();
      this.cb.onFatal('DECODE_ERROR', err);
      return;
    }
    this.cb.onFatal('DECODE_ERROR', err);
  }

  /** Same-stream rebuild after an MSE error (the pipeline still holds the SPS/PPS, so an immediate rebuild saves 1-2s of black screen). */
  reset(): void {
    this.closeBuffer();
    this.frameBuffer = [];
    this.updateend = 1;
  }

  private closeBuffer(): void {
    this.generation += 1;
    this.stopCleanupTimer();
    if (this.stallTimer !== null) clearInterval(this.stallTimer);
    this.stallTimer = null;
    this.started = false;
    this.lastInputAt = 0;
    if (this.sourceBuffer) {
      try {
        if (this.mediaSource && this.mediaSource.sourceBuffers.length > 0) {
          for (let i = 0; i < this.mediaSource.sourceBuffers.length; i++) {
            this.mediaSource.removeSourceBuffer(this.mediaSource.sourceBuffers[i]);
          }
        }
      } catch {
        /* ignore */
      }
      this.sourceBuffer = null;
    }
    if (this.mediaSource) {
      try {
        if (this.mediaSource.readyState === 'open') this.mediaSource.endOfStream();
      } catch {
        /* already closed */
      }
      this.mediaSource = null;
    }
  }

  destroy(): void {
    this.closeBuffer();
    this.video.removeEventListener('error', this.onVideoError);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.video.playbackRate = 1.0;
    this.video.pause();
    if (this.video.src && this.video.src !== window.location.href) {
      try {
        URL.revokeObjectURL(this.video.src);
      } catch {
        /* ignore */
      }
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.frameBuffer = [];
  }
}
