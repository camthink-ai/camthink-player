/**
 * CTPlayer orchestrates transport, pipelines, fallback, and health monitoring.
 * Public methods expose playback control, snapshots, stats, and events.
 */

import {
  EventBus,
  type CTEventMap,
  type FallbackEvent,
  type Unsubscribe,
} from '../shared/events';
import type {
  CTPlayerOptions,
  CTSource,
  CTStats,
  EncodedFrame,
  FallbackPolicy,
  LatencyPresetName,
  PlayMode,
  PlayerState,
  StreamChangeResponse,
  TechKind,
  TransportStatus,
  VideoCodec,
} from '../shared/types';
import { ctError, type CTErrorCode } from '../shared/errors';
import { setLogLevel, createLogger } from '../shared/log';
import { detectCapabilities, type CapabilityProfile } from '../shared/capability';
import { WsTransport } from '../transport/ws';
import { RenderTargetManager } from '../render/render-target';
import type { Pipeline, PipelineContext } from '../pipeline/types';
import type { WasmKernelOptions } from '../wasm/kernel-client';
import { MsePipeline } from '../pipeline/mse-pipeline';
import { WebCodecsPipeline } from '../pipeline/webcodecs-pipeline';
import { WasmPipeline } from '../pipeline/wasm-pipeline';
import { FallbackMachine, type FsmAction, type FsmInput } from './fallback';
import { HealthMonitor } from './health';
import { resolveLatencyParams, type LatencyParams } from './presets';
import { PcmAudioChannel } from '../audio/pcm-channel';
import { AudioTalker } from '../audio/talker';

const log = createLogger('player');

export class CTPlayer {
  readonly bus = new EventBus();

  private render: RenderTargetManager | null = null;

  private transport: WsTransport | null = null;

  private pipeline: Pipeline | null = null;

  private machine = new FallbackMachine();

  private health: HealthMonitor | null = null;

  private capability: CapabilityProfile | null = null;

  private latencyName: LatencyPresetName;

  private latency: LatencyParams | null = null;

  private readonly policy: FallbackPolicy;

  private sourceRef: CTSource | null = null;

  private mode: PlayMode = 'live';

  private readonly wasmOptions: WasmKernelOptions | undefined;

  private audio: PcmAudioChannel | null = null;

  private audioSyncMaxDriftMs: number | null = null;

  private talker: AudioTalker | null = null;

  private codecDetected: VideoCodec | null = null;

  private parameterSets = new Map<number, Uint8Array>();

  private pipelineNeedsParameters = false;

  private state: PlayerState = 'idle';

  private destroyed = false;

  private playing = false;

  private sessionGeneration = 0;

  private finishStreamChange: ((response: StreamChangeResponse | null) => void) | null = null;

  private synchronousStreamReply: ((response: StreamChangeResponse) => void) | null = null;

  private streamReplyMayBeStale = false;

  // Statistics
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  private framesThisSecond = 0;

  private fps = 0;

  private renderedFps: number | null = null;

  private lastRenderPipeline: Pipeline | null = null;

  private lastFramesOut = 0;

  private pps = 0;

  private bitrateKBps = 0;

  private lastTransportStats = { bytes: 0, messages: 0 };

  private fallbackCount = 0;

  private reconnectCount = 0;

  private droppedTotal = 0;

  constructor(opts: CTPlayerOptions = {}) {
    this.latencyName = opts.latency ?? 'balanced';
    this.policy = {
      allowStreamFallback: true,
      allowQualityFallback: true,
      maxInternalRestarts: 3,
      ...opts.fallback,
    };
    this.wasmOptions = opts.wasm
      ? { baseUrl: opts.wasm.kernelBaseUrl, threads: opts.wasm.threads }
      : undefined;
    setLogLevel(opts.logLevel ?? 'warn');
  }

  attach(target: HTMLElement | string): this {
    if (!this.render) {
      this.render = new RenderTargetManager();
    }
    this.render.attach(target);
    return this;
  }

  async play(source: CTSource): Promise<void> {
    if (this.destroyed) throw new Error('player destroyed');
    if (!this.render) throw new Error('call attach() before play()');
    this.stopSession();
    const generation = this.sessionGeneration;
    this.playing = true;
    this.sourceRef = source;
    this.mode = source.mode ?? 'live';
    this.capability = await detectCapabilities();
    if (this.destroyed || generation !== this.sessionGeneration) return;
    this.latency = resolveLatencyParams(this.latencyName, this.capability.platform);
    this.codecDetected =      source.codec && source.codec !== 'auto' ? source.codec : null;
    this.machine = new FallbackMachine();
    this.fallbackCount = 0;
    this.droppedTotal = 0;
    this.renderedFps = null;
    this.lastRenderPipeline = null;
    this.lastFramesOut = 0;

    this.health = new HealthMonitor({
      onStall: () => this.onStall(),
      onErrorBurst: () => this.dispatchMachine({ type: 'fatal', code: 'DECODE_ERROR' }),
    });
    this.health.start();

    this.setState('connecting');
    if (generation !== this.sessionGeneration) return;
    this.transport = new WsTransport();
    this.transport.onStatus((s) => this.onTransportStatus(s));
    this.transport.onFrame((f) => this.onFrame(f));
    this.transport.open(source.transport.url, source.adapter, {
      reconnect: source.transport.reconnect,
    });
    if (generation !== this.sessionGeneration) return;
    this.startStatsTimer();

    // Audio is enabled by configuration and can be temporarily disabled with enabled: false.
    if (source.audio && source.audio.enabled !== false) {
      const audio = new PcmAudioChannel({
        url: source.audio.url,
        sampleRate: source.audio.sampleRate,
        channels: source.audio.channels,
        parsePacket: source.audio.parsePacket,
      });
      this.audio = audio;
      this.audioSyncMaxDriftMs = source.audio.sync === false ? null : (source.audio.sync?.maxDriftMs ?? 150);
      audio.start().catch((err) => {
        if (generation !== this.sessionGeneration || this.audio !== audio) return;
        audio.close();
        this.audio = null;
        this.bus.emit(
          'error',
          ctError('NETWORK_ERROR', { fatal: false, detail: `audio: ${String(err)}` })
        );
      });
    }
  }

  /** Playback mode uses MSE for buffering and seeking. */
  private effectivePolicy(): FallbackPolicy {
    if (this.mode !== 'playback') return this.policy;
    return { ...this.policy, techChain: ['mse'], allowQualityFallback: false };
  }

  /** Playback: seek to a buffered position in seconds. */
  seek(sec: number): void {
    if (this.mode !== 'playback') return;
    this.pipeline?.seek?.(sec);
  }

  /** Playback: set speed from 0.25 to 4x; unavailable in live mode. */
  setSpeed(rate: number): void {
    if (this.mode !== 'playback') return;
    this.pipeline?.setSpeed?.(rate);
  }

  /** Playback: return timeline information. */
  getTimeline(): { durationMs: number | null; positionMs: number; ranges: Array<[number, number]> } {
    return this.pipeline?.timeline?.() ?? { durationMs: null, positionMs: 0, ranges: [] };
  }

  pause(): void {
    this.pipeline?.suspend();
    this.audio?.suspend();
    if (this.state !== 'error') this.setState('paused');
  }

  resume(): void {
    this.audio?.resume();
    this.pipeline?.resume();
    if (this.pipeline && this.state === 'paused') this.setState('playing');
  }

  async snapshot(): Promise<Blob> {
    return this.render!.snapshot();
  }

  setLatency(preset: LatencyPresetName): void {
    this.latencyName = preset;
    // Takes effect on the next play call, when the pipeline is created.
  }

  getStats(): CTStats {
    const info = this.pipeline?.latencyInfo() ?? { latencyMs: null, bufferedMs: null };
    const pipelineStats = this.pipeline?.stats();
    return {
      state: this.state,
      tech: this.machine.currentTech,
      codec: this.codecDetected,
      fps: this.fps,
      renderedFps: this.renderedFps,
      pps: this.pps,
      bitrateKBps: this.bitrateKBps,
      bytes: this.lastTransportStats.bytes,
      latencyMs: info.latencyMs,
      bufferedMs: info.bufferedMs,
      droppedFrames: pipelineStats?.dropped ?? this.droppedTotal,
      ...(pipelineStats ? { pipelineFramesIn: pipelineStats.framesIn } : {}),
      ...(pipelineStats?.drawTiming ? { drawTiming: pipelineStats.drawTiming } : {}),
      ...(pipelineStats?.decodeErrors !== undefined ? { decodeErrors: pipelineStats.decodeErrors } : {}),
      ...(pipelineStats?.wasmDrops ? { wasmDrops: pipelineStats.wasmDrops } : {}),
      ...(pipelineStats?.wasmPresentation ? { wasmPresentation: pipelineStats.wasmPresentation } : {}),
      ...(pipelineStats?.avSync ? { avSync: pipelineStats.avSync } : {}),
      ...(pipelineStats?.wasmPerf ? { wasmPerf: pipelineStats.wasmPerf } : {}),
      fallbacks: this.fallbackCount,
      reconnects: this.reconnectCount,
    };
  }

  on<K extends keyof CTEventMap>(key: K, handler: (payload: CTEventMap[K]) => void): Unsubscribe {
    return this.bus.on(key, handler);
  }

  /** Talkback: stream microphone audio over WebSocket as S16LE. */
  async startTalk(url: string, opts?: { sampleRate?: number; chunkMs?: number }): Promise<void> {
    if (this.destroyed) throw new Error('player destroyed');
    this.stopTalk();
    const talker = new AudioTalker();
    this.talker = talker;
    try {
      await talker.start({ url, ...opts });
    } catch (err) {
      if (this.talker === talker) this.talker = null;
      throw err;
    }
  }

  stopTalk(): void {
    this.talker?.stop();
    this.talker = null;
  }

  destroy(): void {
    this.destroyed = true;
    this.playing = false;
    this.stopTalk();
    this.stopSession();
    this.render?.destroy();
    this.render = null;
    this.bus.clear();
  }

  // -------------------------------------------------------------------------

  private stopSession(): void {
    this.sessionGeneration += 1;
    this.finishStreamChange?.(null);
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.audio?.close();
    this.audio = null;
    this.audioSyncMaxDriftMs = null;
    this.health?.stop();
    this.health = null;
    this.transport?.destroy();
    this.transport = null;
    this.pipeline?.destroy();
    this.pipeline = null;
    this.codecDetected = null;
    this.parameterSets.clear();
    this.pipelineNeedsParameters = false;
    this.playing = false;
    this.sourceRef = null;
    this.lastTransportStats = { bytes: 0, messages: 0 };
  }

  private setState(state: PlayerState, detail?: string): void {
    this.state = state;
    this.bus.emit('state', { state, tech: this.machine.currentTech, detail });
  }

  private onStall(): void {
    if (this.machine.state === 'idle') {
      if (this.health) this.health.isOpen = false;
      this.transport?.close();
      this.bus.emit('error', ctError('NO_KEYFRAME_TIMEOUT'));
      this.setState('error', 'NO_KEYFRAME_TIMEOUT');
    } else {
      this.health?.reset();
      this.dispatchMachine({ type: 'stall' });
    }
  }

  private onTransportStatus(s: TransportStatus): void {
    switch (s.status) {
      case 'connecting':
        if (!this.pipeline) this.setState('connecting');
        break;
      case 'open':
        if (this.health) { this.health.reset(); this.health.isOpen = true; }
        if (!this.pipeline) this.setState('buffering');
        break;
      case 'reconnecting':
        if (this.health) this.health.isOpen = false;
        this.reconnectCount += 1;
        if (this.pipeline) this.setState('degraded', `reconnect #${s.attempt}`);
        else this.setState('connecting', `reconnect #${s.attempt}, retry in ${s.delayMs}ms`);
        break;
      case 'closed':
        if (this.health) this.health.isOpen = false;
        this.bus.emit(
          'error',
          ctError('NETWORK_ERROR', { fatal: false, detail: { code: s.code, reason: s.reason } })
        );
        if (!this.pipeline) this.setState('idle', s.reason);
        break;
      case 'superseded':
        if (this.health) this.health.isOpen = false;
        this.bus.emit(
          'error',
          ctError('SUPERSEDED', { fatal: true, detail: { code: s.code, reason: s.reason } })
        );
        this.setState('error', 'superseded');
        break;
      case 'retry-exhausted':
        if (this.health) this.health.isOpen = false;
        this.bus.emit('error', ctError('RETRY_EXHAUSTED', { fatal: true }));
        this.setState('error', 'retry exhausted');
        break;
      case 'parse-error':
        if (this.health) this.health.isOpen = false;
        this.bus.emit('error', ctError('PROTOCOL_PARSE_ERROR', { fatal: true, detail: s.message }));
        this.setState('error', s.message);
        break;
      case 'configuration-error':
        this.stopSession();
        this.setState('error', s.message);
        this.bus.emit('error', ctError('CONFIGURE_FAILED', { detail: s.message }));
        break;
      case 'error':
        this.bus.emit('error', ctError('NETWORK_ERROR', { fatal: false, detail: s.message }));
        break;
      default:
        break;
    }
  }

  private onFrame(f: EncodedFrame): void {
    this.health?.markFrame();
    this.framesThisSecond += 1;
    if (!this.playing) return;

    if (this.codecDetected && f.codec !== this.codecDetected) this.parameterSets.clear();
    const parameterTypes = f.codec === 'h265' ? [32, 33, 34] : [7, 8];
    for (const nalu of f.nalus) {
      if (parameterTypes.includes(nalu.type)) {
        this.parameterSets.set(nalu.type, f.data.slice(nalu.offset, nalu.offset + nalu.size));
      }
    }

    if (this.machine.state === 'idle') {
      this.codecDetected = f.codec;
      this.dispatchMachine({
        type: 'start',
        codec: f.codec,
        capability: this.capability!,
        policy: this.effectivePolicy(),
      });
      // The first access unit can carry the only parameter sets and initial IDR.
      // Pipeline selection is synchronous; forward that unit to the selected pipeline.
      this.submitFrame(f);
      return;
    }
    if (f.codec !== this.codecDetected) {
      // Stream fallback completed and the new codec has arrived.
      this.codecDetected = f.codec;
      this.dispatchMachine({ type: 'stream-arrived', codec: f.codec });
      this.submitFrame(f);
      return;
    }
    this.submitFrame(f);
  }

  private submitFrame(frame: EncodedFrame): void {
    if (this.pipeline && this.pipelineNeedsParameters && frame.keyframe) {
      const types = frame.codec === 'h265' ? [32, 33, 34] : [7, 8];
      const missing = types.filter((type) => !frame.nalus.some((nalu) => nalu.type === type));
      const sets = missing.map((type) => ({ type, data: this.parameterSets.get(type) }));
      if (sets.every((set) => set.data)) {
        const prefixSize = sets.reduce((size, set) => size + set.data!.length, 0);
        const data = new Uint8Array(prefixSize + frame.data.length);
        const nalus = [] as EncodedFrame['nalus'];
        let offset = 0;
        for (const set of sets) {
          data.set(set.data!, offset);
          nalus.push({ offset, size: set.data!.length, type: set.type });
          offset += set.data!.length;
        }
        data.set(frame.data, offset);
        nalus.push(...frame.nalus.map((nalu) => ({ ...nalu, offset: nalu.offset + offset })));
        frame = { ...frame, data, nalus };
        this.pipelineNeedsParameters = false;
      }
    }
    this.pipeline?.submit(frame);
  }

  private dispatchMachine(input: FsmInput): void {
    const generation = this.sessionGeneration;
    const out = this.machine.dispatch(input);
    if (out.transition) {
      this.fallbackCount += 1;
      const t = out.transition;
      const ev: FallbackEvent = { from: t.from, to: t.to, level: t.level, reason: t.reason };
      log.info(`fallback: ${t.from} -> ${String(t.to)} (${t.level}, ${t.reason})`);
      this.bus.emit('fallback', ev);
    }
    for (const action of out.actions) {
      if (generation !== this.sessionGeneration) break;
      this.executeAction(action);
    }
  }

  private executeAction(action: FsmAction): void {
    switch (action.type) {
      case 'use-tech':
        this.createPipeline(action.tech);
        break;
      case 'restart-tech':
        this.pipeline?.destroy();
        this.pipeline = null;
        this.createPipeline(action.tech);
        break;
      case 'request-stream':
        this.requestStreamSwitch(action.codec);
        break;
      case 'terminal':
        this.bus.emit('error', action.error);
        this.setState('error', action.error.code);
        break;
      default:
        break;
    }
  }

  private createPipeline(tech: TechKind): void {
    if (!this.render || !this.latency) return;
    this.pipeline?.destroy();
    this.pipeline = null;

    const ctx: PipelineContext = {
      render: this.render,
      latency: this.latency,
      objectFit: 'contain',
      mode: this.mode,
      wasm: this.wasmOptions,
      ...(this.sourceRef?.audio?.parsePacket && this.audioSyncMaxDriftMs !== null
        ? { audioClock: { getPts90k: () => this.audio?.playbackPts90k ?? null, maxDriftMs: this.audioSyncMaxDriftMs } }
        : {}),
      onFatal: (code: CTErrorCode, detail?: unknown) => {
        this.bus.emit(
          'error',
          ctError(code, { fatal: false, tech, detail, recovery: 'handled by fallback chain' })
        );
        if (code === 'CODEC_MISMATCH') {
          this.dispatchMachine({ type: 'codec-mismatch' });
        } else {
          this.dispatchMachine({ type: 'fatal', code });
        }
      },
      onReady: () => {
        this.dispatchMachine({ type: 'ready' });
        if (this.state !== 'error') this.setState('playing');
      },
      onDecodeError: () => this.health?.recordError(),
    };

    let pipeline: Pipeline | null = null;
    if (tech === 'webcodecs') pipeline = new WebCodecsPipeline(ctx);
    else if (tech === 'mse') pipeline = new MsePipeline(ctx);
    else if (tech === 'wasm') pipeline = new WasmPipeline(ctx);

    if (!pipeline) {
      this.dispatchMachine({ type: 'fatal', code: 'CONFIGURE_FAILED' });
      return;
    }
    this.pipeline = pipeline;
    this.pipelineNeedsParameters = true;
    pipeline.init();
    log.info(`pipeline created: ${tech}`);
  }

  /**
   * Request a stream switch; the host responds with acceptance and an optional URL.
   * If no listener responds, the request times out, or the host declines, continue fallback or terminate.
   */
  private async requestStreamSwitch(codec: VideoCodec): Promise<void> {
    const source = this.sourceRef;
    const generation = this.sessionGeneration;
    if (!source) return;
    if (!this.bus.hasHandlers('request-stream')) {
      log.warn('no request-stream handler; treat as declined');
      this.dispatchMachine({ type: 'stream-declined' });
      return;
    }
    this.finishStreamChange?.(null);
    const response = await new Promise<StreamChangeResponse | null>((resolve) => {
      const finish = (result: StreamChangeResponse | null) => {
        if (this.finishStreamChange !== finish) return;
        this.finishStreamChange = null;
        if (result === null) this.streamReplyMayBeStale = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), 5000);
      this.finishStreamChange = finish;
      const previousReply = this.synchronousStreamReply;
      this.synchronousStreamReply = finish;
      this.bus.emit('request-stream', {
        codec,
        reason: 'codec-mismatch',
        current: { codec: this.codecDetected ?? codec, tech: this.machine.currentTech },
        respond: finish,
      });
      this.synchronousStreamReply = previousReply;
    });
    if (generation !== this.sessionGeneration || this.machine.state !== 'waiting-stream') return;
    if (!response || !response.accepted) {
      this.dispatchMachine({ type: 'stream-declined' });
      return;
    }
    if (response.url && response.url !== source.transport.url) {
      // Reconnect to the replacement URL and wait for the new codec.
      log.info('reconnecting to fallback stream url');
      this.codecDetected = null; // Detect the codec again after the host changes the stream.
      this.parameterSets.clear();
      this.transport?.destroy();
      this.transport = new WsTransport();
      this.transport.onStatus((s) => this.onTransportStatus(s));
      this.transport.onFrame((f) => this.onFrame(f));
      this.transport.open(response.url, source.adapter, {
        reconnect: source.transport.reconnect,
      });
    }
    // For a codec switch on the same URL, keep the connection and wait for the new stream.
  }

  /** Reply to the current request. Async event handlers should use request.respond(). */
  respondStreamChange(response: StreamChangeResponse): void {
    // After a cancelled request, an unscoped async response could belong to the old request.
    const reply = this.synchronousStreamReply ?? (this.streamReplyMayBeStale ? null : this.finishStreamChange);
    reply?.(response);
  }

  private startStatsTimer(): void {
    if (this.statsTimer !== null) clearInterval(this.statsTimer);
    this.statsTimer = setInterval(() => {
      this.fps = this.framesThisSecond;
      this.framesThisSecond = 0;
      const pipe = this.pipeline;
      const pipeStats = pipe?.stats();
      const rendered = pipe?.tech === 'mse' ? pipeStats?.renderedFrames : pipeStats?.framesOut;
      if (pipe && rendered != null) {
        this.renderedFps = Math.max(0, rendered - (pipe === this.lastRenderPipeline ? this.lastFramesOut : 0));
        this.lastRenderPipeline = pipe;
        this.lastFramesOut = rendered;
      } else {
        this.renderedFps = null;
        this.lastRenderPipeline = pipe;
        this.lastFramesOut = 0;
      }
      const t = this.transport?.getStats() ?? { bytes: 0, messages: 0 };
      const dBytes = t.bytes - this.lastTransportStats.bytes;
      const dMsgs = t.messages - this.lastTransportStats.messages;
      this.bitrateKBps = Math.max(0, Math.round(dBytes / 1024));
      this.pps = dMsgs;
      if (t.bytes >= this.lastTransportStats.bytes) {
        this.lastTransportStats = { bytes: t.bytes, messages: t.messages };
      }
      // A/V sync uses audio as the master clock and seeks to the live edge when video falls too far behind.
      if (this.audio?.active && !this.sourceRef?.audio?.parsePacket && this.audioSyncMaxDriftMs !== null && this.pipeline) {
        const v = this.pipeline.latencyInfo().latencyMs;
        const a = this.audio.bufferedMs;
        if (v !== null && v - a > this.audioSyncMaxDriftMs + 200) {
          this.pipeline.seek?.(Number.NaN); // In live mode, seek(NaN) jumps to the live edge.
          log.info(`av-sync: video lag ${Math.round(v - a)}ms > threshold, seeking live edge`);
        }
      }
      this.bus.emit('stats', this.getStats());
    }, 1000);
  }
}

export function createPlayer(opts: CTPlayerOptions = {}): CTPlayer {
  return new CTPlayer(opts);
}
