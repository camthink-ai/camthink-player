/**
 * WASM software-decode pipeline: EncodedFrame → WASM kernel (FFmpeg inside a Worker) → YUV → WebGL rendering.
 * Fallback role: keeps playback alive when hardware decode is unavailable (e.g. H.265 on Windows without the HEVC extension).
 * Backpressure strategy: credit-based dispatch (≤ MAX_INFLIGHT_DECODES frames in flight inside the worker); when the local
 * waiting queue exceeds its watermark it is flushed entirely to stick to the live edge, and keyframes are always sent
 * afterwards to keep the decoder in sync.
 *
 * The decoder outputs pictures in presentation order. When output-picture PTS is
 * available, schedule presentation against the audio clock or a jitter buffer.
 * Never use the input request sequence as the output picture's timestamp.
 */

import type { EncodedFrame } from '../shared/types';
import type { Pipeline, PipelineContext, PipelineStats } from './types';
import { WasmKernelClient, type KernelEvent } from '../wasm/kernel-client';
import { WebGLYuvRenderer } from '../render/webgl-yuv';
import { parseH264SpsCodedSize } from '../media/sps-h264';
import { parseHevcSpsResolution } from '../media/fmp4/hevc-muxer';
import { createLogger } from '../shared/log';
import { DrawTiming } from './draw-timing';
import { AudioPresenter } from '../media/audio-presenter';
import { PacedPresenter } from '../media/paced-presenter';
import { MediaClock, PTS_DIFF_MAX } from '../media/clock';

const log = createLogger('wasm-pipeline');

// Decode credits: at most MAX_INFLIGHT_DECODES frames are pushed into the worker at any moment; the rest wait in a local queue.
// Overflow drops only clear locally unsent frames — stale work on the worker side is bounded by the credit cap, so recovery
// need not chew through the entire backlog before the next keyframe gets its turn.
const MAX_INFLIGHT_DECODES = 3;
// Local waiting-queue watermark: the hard limit guards against memory blow-up; the soft threshold (depth + head age)
// detects "persistently falling behind". Measured: the 720p SIMD kernel runs ~5ms/frame (~5x realtime headroom), so the
// queue only grows during main-thread stalls (GC etc.) or stream bursts — in those cases the headroom should absorb the
// spike (catching up within milliseconds), rather than dropping frames and waiting for a keyframe (one trip inside a
// GOP = several seconds of visual corruption). Hence the thresholds are set at the lower bound:
//   soft age 1500ms: tolerates GC/throttling-level main-thread pauses;
//   hard limit 64 frames (≈2.5s @25fps): only stick to the live edge and resync when truly falling behind.
const QUEUE_HARD_LIMIT = 64;
const QUEUE_SOFT_DEPTH = 8;
const QUEUE_HEAD_MAX_AGE_MS = 1500;
const RECOVERY_KEYFRAME_MAX_AGE_MS = 1000;

export class WasmPipeline implements Pipeline {
  readonly tech = 'wasm';

  private kernel: WasmKernelClient | null = null;

  private renderer: WebGLYuvRenderer | null = null;

  private presenter: AudioPresenter<{ yuv: ArrayBuffer; width: number; height: number }> | null = null;

  private pacedPresenter: PacedPresenter<{ yuv: ArrayBuffer; width: number; height: number }> | null = null;

  private readonly untimedClock = new MediaClock({ now: () => performance.now() });

  private lastOutputPts: number | undefined;

  private coarsePts = false;

  private finePtsStreak = 0;

  private configured = false;

  private hasKey = false;

  private suspended = false;

  private readyReported = false;

  private decodeErrors = 0;

  private configureStarted = 0;

  private initMs: number | null = null;

  private renderTotalMs = 0;

  private renderSamples = 0;

  private readonly drawTiming = new DrawTiming();

  private statsData: PipelineStats = { framesIn: 0, framesOut: 0, dropped: 0 };

  private dropReasons = { beforeConfiguration: 0, waitingForKeyframe: 0, queueOverflow: 0, suspended: 0, presentation: 0 };

  /** Frames waiting to be dispatched to the worker (credit-based: sent only while in-flight < MAX_INFLIGHT_DECODES) */
  private waiting: { frame: EncodedFrame; at: number }[] = [];

  private peakQueueLen = 0;

  /** Dimensions parsed from the SPS (Create needs the real width/height to allocate output buffers) */
  private dims: { width: number; height: number } | null = null;

  constructor(private readonly ctx: PipelineContext) {}

  init(): void {
    const canvas = this.ctx.render.getCanvas('webgl');
    if (!canvas) {
      this.ctx.onFatal('RENDER_INIT_FAILED', 'no canvas element');
      return;
    }
    this.ctx.render.useSurface('canvas');
    this.renderer = new WebGLYuvRenderer(canvas, this.ctx.objectFit);
    if (!this.renderer.available) {
      this.renderer.destroy();
      this.renderer = null;
      this.ctx.onFatal('RENDER_INIT_FAILED', 'WebGL unavailable');
    }
    if (this.renderer && this.ctx.audioClock) {
      this.presenter = new AudioPresenter({
        clock: this.ctx.audioClock.getPts90k,
        maxDriftMs: this.ctx.audioClock.maxDriftMs,
        present: frame => this.drawFrame(frame.yuv, frame.width, frame.height),
        discard: frame => { this.statsData.dropped++; this.dropReasons.presentation++; this.kernel?.recycle(frame.yuv); },
      });
    } else if (this.renderer && this.ctx.latency.jitterBufferMs > 0) {
      this.pacedPresenter = new PacedPresenter({
        jitterMs: this.ctx.latency.jitterBufferMs,
        maxPending: this.ctx.latency.maxPendingFrames,
        maxLeadMs: 1500,
        resyncOnOverflow: true,
        present: frame => this.drawFrame(frame.yuv, frame.width, frame.height),
        discard: frame => { this.statsData.dropped++; this.dropReasons.presentation++; this.kernel?.recycle(frame.yuv); },
      });
    }
  }

  submit(frame: EncodedFrame): void {
    this.statsData.framesIn += 1;
    // Dimensions unknown yet: parse from the SPS (Create needs the real width/height)
    if (!this.dims) {
      const spsType = frame.codec === 'h264' ? 7 : 33;
      for (let i = 0; i < frame.nalus.length; i++) {
        if (frame.nalus[i].type === spsType) {
          const payload = frame.data.subarray(
            frame.nalus[i].offset + 4,
            frame.nalus[i].offset + frame.nalus[i].size
          );
          const d = frame.codec === 'h264' ? parseH264SpsCodedSize(payload) : parseHevcSpsResolution(payload);
          if (d) {
            this.dims = d;
            log.info(`stream dims ${d.width}x${d.height}`);
          }
          break;
        }
      }
    }
    if (!this.configured && this.dims) {
      const kernel = new WasmKernelClient(this.ctx.wasm ?? {}, (ev) => this.onKernelEvent(ev));
      this.configureStarted = performance.now();
      if (!kernel.configure(frame.codec, this.dims.width, this.dims.height)) {
        this.ctx.onFatal('WASM_LOAD_FAILED', 'kernel worker spawn failed');
        return;
      }
      this.kernel = kernel;
      this.configured = true;
      log.info(`kernel configuring for ${frame.codec} ${this.dims.width}x${this.dims.height}`);
    }
    if (!this.configured) {
      // wait for parameter sets to pin down dimensions
      this.dropReasons.beforeConfiguration += 1;
      this.statsData.dropped += 1;
      return;
    }

    if (!this.hasKey) {
      if (!frame.keyframe) {
        this.dropReasons.waitingForKeyframe += 1;
        this.statsData.dropped += 1;
        return;
      }
      this.hasKey = true;
    }

    if (this.suspended) {
      if (!frame.keyframe) {
        this.hasKey = false;
        this.dropReasons.suspended += 1;
        this.statsData.dropped += 1; // while suspended, keep only keyframes to maintain decoder sync
        return;
      }
    }

    const { kernel } = this;
    if (!kernel) return;
    this.waiting.push({ frame, at: performance.now() });
    this.dispatch();
  }

  /**
   * Dispatch the queue head when a credit frees up; if the waiting queue exceeds its watermark,
   * flush it entirely to stick to the live edge. Overflow only affects locally unsent frames;
   * age counts local waiting time only — a slow frame that is currently decoding (large IDRs are
   * common) never triggers a false drop; only genuine backlog aging does.
   */
  private dispatch(): void {
    const { kernel } = this;
    if (!kernel) return;
    const head = this.waiting[0];
    if (this.waiting.length > QUEUE_HARD_LIMIT
        || (this.waiting.length >= QUEUE_SOFT_DEPTH && head && performance.now() - head.at > QUEUE_HEAD_MAX_AGE_MS)) {
      // Resume at the newest recent keyframe already in the queue, if any.
      // Older in-flight frames remain before it in worker decode order.
      const now = performance.now();
      let keyIndex = -1;
      for (let i = this.waiting.length - 1; i > 0; i--) {
        if (this.waiting[i].frame.keyframe && now - this.waiting[i].at <= RECOVERY_KEYFRAME_MAX_AGE_MS) {
          keyIndex = i;
          break;
        }
      }
      const dropped = keyIndex >= 0 ? keyIndex : this.waiting.length;
      this.waiting = keyIndex >= 0 ? this.waiting.slice(keyIndex) : [];
      this.hasKey = keyIndex >= 0;
      this.dropReasons.queueOverflow += dropped;
      this.statsData.dropped += dropped;
    }
    while (this.waiting.length > 0 && kernel.inFlight < MAX_INFLIGHT_DECODES) {
      const next = this.waiting.shift()!;
      kernel.decode(next.frame.data, next.frame.seq, next.frame.pts90k);
    }
    this.peakQueueLen = Math.max(this.peakQueueLen, kernel.inFlight + this.waiting.length);
  }

  private onKernelEvent(ev: KernelEvent): void {
    switch (ev.ev) {
      case 'configured':
        this.initMs = performance.now() - this.configureStarted;
        log.info(`kernel configured (${ev.codec}${ev.threads ? `, slice x${ev.threads}` : ', single-threaded'}) init=${this.initMs}ms`);
        return;
      case 'decode-done':
        // credit released: immediately dispatch the head of the waiting queue
        this.dispatch();
        return;
      case 'frame': {
        // The kernel returns display-order pictures with their own PTS when available.
        if (!this.suspended && this.renderer) {
          const pts = ev.pts90k;
          if (pts !== undefined && this.lastOutputPts !== undefined) {
            const delta = (pts - this.lastOutputPts) | 0;
            if (delta === 0 && !this.coarsePts) {
              this.coarsePts = true;
              this.finePtsStreak = 0;
              this.untimedClock.reset();
              this.presenter?.clear();
              this.pacedPresenter?.clear();
            } else if (this.coarsePts) {
              this.finePtsStreak = delta >= 1500 && delta <= PTS_DIFF_MAX ? this.finePtsStreak + 1 : 0;
              if (this.finePtsStreak >= 3) {
                this.coarsePts = false;
                this.presenter?.clear();
                this.pacedPresenter?.clear();
              }
            }
          }
          this.lastOutputPts = pts;
          const picture = { yuv: ev.yuv, width: ev.width, height: ev.height };
          if (pts !== undefined && this.coarsePts && this.pacedPresenter) {
            this.pacedPresenter.push([{ pts: this.untimedClock.next().ptsRelative, item: picture }]);
          } else if (pts !== undefined && !this.coarsePts && this.presenter) this.presenter.push(picture, pts);
          else if (pts !== undefined && !this.coarsePts && this.pacedPresenter) this.pacedPresenter.push([{ pts, item: picture }]);
          else { this.presenter?.clear(); this.presenter?.untimed(); this.pacedPresenter?.clear(); this.drawFrame(ev.yuv, ev.width, ev.height); }
        } else {
          // ship the buffer back to the worker for reuse (frames left unrendered while suspended are also recycled), eliminating per-frame large-allocation GC pauses
          this.kernel?.recycle(ev.yuv);
        }
        return;
      }
      case 'decode-error':
        // ffmpeg returning errors for the occasional bad packet is normal and tolerated (skip and continue):
        // only persistent errors with zero output ever count as fatal; excluded from global storm counting
        this.decodeErrors += 1;
        if (this.decodeErrors > 60 && this.statsData.framesOut === 0) {
          this.ctx.onFatal('DECODE_ERROR', { decodeErrors: this.decodeErrors, framesOut: 0 });
        }
        return;
      case 'log':
        log.info(ev.line);
        return;
      case 'error':
      case 'load-error':
        log.error('kernel fatal', ev);
        this.ctx.onFatal('WASM_LOAD_FAILED', ev);
        break;
      default:
    }
  }

  /** Render one frame and recycle the buffer. */
  private drawFrame(yuv: ArrayBuffer, width: number, height: number): void {
    if (this.renderer) {
      const started = performance.now();
      this.renderer.draw(new Uint8Array(yuv), width, height);
      this.drawTiming.record(performance.now());
      this.renderTotalMs += performance.now() - started;
      this.renderSamples++;
      this.statsData.framesOut += 1;
      if (!this.readyReported) {
        this.readyReported = true;
        this.ctx.onReady();
      }
    }
    // ship the buffer back to the worker for reuse, eliminating per-frame large-allocation GC pauses
    this.kernel?.recycle(yuv);
  }

  suspend(): void {
    this.suspended = true;
    this.presenter?.clear();
    this.pacedPresenter?.clear();
    this.drawTiming.pause();
  }

  resume(): void {
    this.suspended = false;
    this.lastOutputPts = undefined;
    this.coarsePts = false;
    this.finePtsStreak = 0;
    this.untimedClock.reset();
  }

  stats(): PipelineStats {
    const timings = this.kernel?.timings;
    return {
      ...this.statsData,
      ...(this.presenter ? { avSync: this.presenter.snapshot() } : {}),
      ...(this.pacedPresenter ? { wasmPresentation: this.pacedPresenter.diagnostics } : {}),
      drawTiming: this.drawTiming.snapshot(performance.now()),
      decodeErrors: this.decodeErrors,
      wasmDrops: { ...this.dropReasons },
      wasmPerf: {
        decodeMs: timings?.decodeMs ?? null,
        roundTripMs: timings?.roundTripMs ?? null,
        recentDecodeMs: timings?.recentDecodeMs ?? null,
        recentDecodeP95Ms: timings?.recentDecodeP95Ms ?? null,
        threads: timings?.threads ?? null,
        renderMs: this.renderSamples ? this.renderTotalMs / this.renderSamples : null,
        queue: (this.kernel?.inFlight ?? 0) + this.waiting.length,
        peakQueue: Math.max(timings?.peakQueue ?? 0, this.peakQueueLen),
        samples: timings?.completed ?? 0,
        initMs: this.initMs,
      },
    };
  }

  // eslint-disable-next-line class-methods-use-this -- The canvas pipeline implements the shared latency API.
  latencyInfo(): { latencyMs: number | null; bufferedMs: number | null } {
    return { latencyMs: null, bufferedMs: null };
  }

  destroy(): void {
    this.presenter?.clear();
    this.presenter = null;
    this.pacedPresenter?.clear();
    this.pacedPresenter = null;
    this.kernel?.destroy();
    this.kernel = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.configured = false;
    this.hasKey = false;
    this.waiting = [];
  }
}
