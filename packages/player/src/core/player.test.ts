import { describe, expect, it, vi } from 'vitest';
import { CTPlayer } from './player';
import type { CapabilityProfile } from '../shared/capability';
import type { EncodedFrame } from '../shared/types';
import type { Pipeline } from '../pipeline/types';
import { HealthMonitor } from './health';
import { FallbackMachine } from './fallback';
import { WebCodecsPipeline } from '../pipeline/webcodecs-pipeline';
import { MsePipeline } from '../pipeline/mse-pipeline';
import { resolveLatencyParams } from './presets';
import { PcmAudioChannel } from '../audio/pcm-channel';
import { RenderTargetManager } from '../render/render-target';
import { WsTransport } from '../transport/ws';
import type { CTSource, StreamChangeRequest } from '../shared/types';

const capability: CapabilityProfile = {
  webcodecs: true,
webcodecsH264: true,
webcodecsH265: false,
  mse: true,
mseH264: true,
mseH265: true,
wasm: true,
wasmSimd: true,
  wasmThreads: false,
  platform: { iosWebkit: false, safari: false, firefox: false, android: false, mobile: false },
};

describe('playback sessions', () => {
  function createAttachedPlayer() {
    vi.spyOn(RenderTargetManager.prototype, 'attach').mockReturnThis();
    return new CTPlayer({ fallback: { techChain: ['mse'], allowQualityFallback: true } })
      .attach({} as HTMLElement);
  }

  function source(url: string): CTSource {
    return { transport: { type: 'ws', url } };
  }

  function startMseStream(player: CTPlayer, codec: EncodedFrame['codec']) {
    const internal = player as unknown as {
      capability: CapabilityProfile;
      onFrame(frame: EncodedFrame): void;
      dispatchMachine(input: { type: 'fatal'; code: 'DECODE_ERROR' }): void;
    };
    internal.capability = capability;
    internal.onFrame({ codec, data: new Uint8Array(), nalus: [], keyframe: false, seq: 1 });
    internal.dispatchMachine({ type: 'fatal', code: 'DECODE_ERROR' });
  }

  it('isolates an old switch response from a new playback session', async () => {
    const player = createAttachedPlayer();
    const open = vi.spyOn(WsTransport.prototype, 'open').mockImplementation(() => undefined);
    const requests: StreamChangeRequest[] = [];
    vi.spyOn(MsePipeline.prototype, 'init').mockImplementation(() => undefined);
    player.on('request-stream', request => { requests.push(request); });
    try {
      await player.play(source('ws://old.invalid'));
      startMseStream(player, 'h265');
      requests[0].respond({ accepted: true, url: 'ws://old-fallback.invalid' });
      await player.play(source('ws://new.invalid'));
      startMseStream(player, 'h265');
      requests[0].respond({ accepted: true, url: 'ws://late.invalid' });
      requests[1].respond({ accepted: true, url: 'ws://new-fallback.invalid' });
      await Promise.resolve();
      expect(open.mock.calls.map(([url]) => url)).toEqual([
        'ws://old.invalid', 'ws://new.invalid', 'ws://new-fallback.invalid',
      ]);
    } finally {
      player.destroy();
      vi.restoreAllMocks();
    }
  });

  it('ignores an accepted switch response after destroy', async () => {
    const player = createAttachedPlayer();
    const open = vi.spyOn(WsTransport.prototype, 'open').mockImplementation(() => undefined);
    vi.spyOn(MsePipeline.prototype, 'init').mockImplementation(() => undefined);
    player.on('request-stream', () => player.respondStreamChange({ accepted: true, url: 'ws://fallback.invalid' }));
    try {
      await player.play(source('ws://old.invalid'));
      startMseStream(player, 'h265');
      player.destroy();
      await Promise.resolve();
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      player.destroy();
      vi.restoreAllMocks();
    }
  });

  it('ignores an unscoped late reply while a new session is waiting for its own reply', async () => {
    const player = createAttachedPlayer();
    const open = vi.spyOn(WsTransport.prototype, 'open').mockImplementation(() => undefined);
    const requests: StreamChangeRequest[] = [];
    vi.spyOn(MsePipeline.prototype, 'init').mockImplementation(() => undefined);
    player.on('request-stream', request => { requests.push(request); });
    try {
      await player.play(source('ws://old.invalid'));
      startMseStream(player, 'h265');
      await player.play(source('ws://new.invalid'));
      startMseStream(player, 'h265');

      player.respondStreamChange({ accepted: true, url: 'ws://old-fallback.invalid' });
      requests[1].respond({ accepted: true, url: 'ws://new-fallback.invalid' });
      await Promise.resolve();
      expect(open.mock.calls.map(([url]) => url)).toEqual([
        'ws://old.invalid', 'ws://new.invalid', 'ws://new-fallback.invalid',
      ]);
    } finally {
      player.destroy();
      vi.restoreAllMocks();
    }
  });

  it('keeps a playback session on MSE after a fatal decoder error', async () => {
    const player = createAttachedPlayer();
    vi.spyOn(WsTransport.prototype, 'open').mockImplementation(() => undefined);
    vi.spyOn(MsePipeline.prototype, 'init').mockImplementation(() => undefined);
    try {
      await player.play({ ...source('ws://video.invalid'), mode: 'playback' });
      startMseStream(player, 'h264');
      expect(player.getStats()).toMatchObject({ state: 'error', tech: 'mse' });
    } finally {
      player.destroy();
      vi.restoreAllMocks();
    }
  });

  it('keeps the current audio channel when old initialization fails', async () => {
    let rejectStart!: (reason: Error) => void;
    const firstStart = new Promise<void>((_resolve, reject) => { rejectStart = reject; });
    const player = createAttachedPlayer();
    vi.spyOn(WsTransport.prototype, 'open').mockImplementation(() => undefined);
    vi.spyOn(PcmAudioChannel.prototype, 'start').mockReturnValueOnce(firstStart).mockResolvedValueOnce();
    const close = vi.spyOn(PcmAudioChannel.prototype, 'close');
    const onError = vi.fn();
    player.on('error', onError);
    const videoWithAudio = { ...source('ws://video.invalid'), audio: { url: 'ws://audio.invalid' } };
    try {
      await player.play(videoWithAudio);
      await player.play(videoWithAudio);
      rejectStart(new Error('old audio failed'));
      await Promise.resolve();
      expect(close).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      player.destroy();
      vi.restoreAllMocks();
    }
  });
});

it('reports a startup stall and repeatedly monitors a stalled pipeline until fallback is exhausted', () => {
  vi.useFakeTimers();
  const player = new CTPlayer({ fallback: { techChain: ['webcodecs'], maxInternalRestarts: 1 } });
  const internal = player as unknown as { health: HealthMonitor; machine: FallbackMachine; transport: { close(): void }; onStall(): void; createPipeline(tech: string): void };
  const errors = vi.fn();
  player.bus.on('error', errors);
  internal.transport = { close: vi.fn() };
  internal.health = new HealthMonitor({ stallMs: 1000, tickMs: 1000, onStall: () => internal.onStall() });
  internal.health.start();
  internal.health.isOpen = true;
  vi.advanceTimersByTime(1000);
  expect(errors).toHaveBeenCalledWith(expect.objectContaining({ code: 'NO_KEYFRAME_TIMEOUT', fatal: true }));
  expect(internal.transport.close).toHaveBeenCalledOnce();
  errors.mockClear();
  internal.machine.dispatch({ type: 'start', codec: 'h264', capability, policy: { techChain: ['webcodecs'], maxInternalRestarts: 1, allowStreamFallback: true, allowQualityFallback: false } });
  vi.spyOn(internal, 'createPipeline').mockImplementation(() => undefined);
  internal.health.reset();
  internal.health.isOpen = true;
  vi.advanceTimersByTime(2000);
  expect(errors).toHaveBeenCalledWith(expect.objectContaining({ code: 'NO_KEYFRAME_TIMEOUT', fatal: true }));
  expect(internal.machine.state).toBe('terminal');
  internal.health.stop();
  vi.useRealTimers();
});

describe('initial stream frame', () => {
  it('replays startup parameter sets after hardware fallback and watchdog restart', () => {
    const player = new CTPlayer({ fallback: { techChain: ['webcodecs', 'mse'] } });
    const internal = player as unknown as {
      playing: boolean; capability: CapabilityProfile; render: object; latency: ReturnType<typeof resolveLatencyParams>;
      onFrame(frame: EncodedFrame): void; dispatchMachine(input: { type: 'fatal'; code: 'CONFIGURE_FAILED' } | { type: 'stall' }): void;
    };
    internal.playing = true;
    internal.capability = capability;
    internal.render = {};
    internal.latency = resolveLatencyParams('balanced');
    const wcInit = vi.spyOn(WebCodecsPipeline.prototype, 'init').mockImplementation(() => undefined);
    const wcSubmit = vi.spyOn(WebCodecsPipeline.prototype, 'submit').mockImplementation(() => undefined);
    const mseInit = vi.spyOn(MsePipeline.prototype, 'init').mockImplementation(() => undefined);
    const mseSubmit = vi.spyOn(MsePipeline.prototype, 'submit').mockImplementation(() => undefined);
    try {
      const parameters: EncodedFrame = { codec: 'h264', data: new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0, 0x1e, 0, 0, 0, 1, 0x68, 0x80]), nalus: [{ offset: 0, size: 8, type: 7 }, { offset: 8, size: 6, type: 8 }], keyframe: false, seq: 0 };
      const keyframe: EncodedFrame = { codec: 'h264', data: new Uint8Array([0, 0, 0, 1, 0x65, 0x80]), nalus: [{ offset: 0, size: 6, type: 5 }], keyframe: true, seq: 1 };
      internal.onFrame(parameters);
      internal.dispatchMachine({ type: 'fatal', code: 'CONFIGURE_FAILED' });
      internal.onFrame(keyframe);
      expect(mseSubmit.mock.lastCall?.[0].nalus.map(n => n.type)).toEqual([7, 8, 5]);
      internal.dispatchMachine({ type: 'stall' });
      internal.onFrame(keyframe);
      expect(mseSubmit.mock.lastCall?.[0].nalus.map(n => n.type)).toEqual([7, 8, 5]);
    } finally {
      wcInit.mockRestore(); wcSubmit.mockRestore(); mseInit.mockRestore(); mseSubmit.mockRestore();
    }
  });
  it('reports input and dropped counts from the same current pipeline', () => {
    const player = new CTPlayer();
    const internal = player as unknown as { pipeline: Pipeline | null };
    expect(player.getStats().pipelineFramesIn).toBeUndefined();
    internal.pipeline = { stats: () => ({ framesIn: 100, framesOut: 90, dropped: 10 }), latencyInfo: () => ({ latencyMs: null, bufferedMs: null }) } as unknown as Pipeline;
    expect(player.getStats()).toMatchObject({ pipelineFramesIn: 100, droppedFrames: 10 });
    internal.pipeline = { stats: () => ({ framesIn: 5, framesOut: 5, dropped: 0 }), latencyInfo: () => ({ latencyMs: null, bufferedMs: null }) } as unknown as Pipeline;
    expect(player.getStats()).toMatchObject({ pipelineFramesIn: 5, droppedFrames: 0 });
  });
  it('delivers the initial keyframe to the newly selected decoder', () => {
    const player = new CTPlayer();
    const internal = player as unknown as {
      playing: boolean;
      capability: CapabilityProfile;
      pipeline: Pipeline | null;
      createPipeline: (tech: string) => void;
      onFrame: (frame: EncodedFrame) => void;
    };
    const submit = vi.fn();
    internal.playing = true;
    internal.capability = capability;
    vi.spyOn(internal, 'createPipeline').mockImplementation(() => {
      internal.pipeline = { submit } as unknown as Pipeline;
    });
    const frame: EncodedFrame = { codec: 'h264', data: new Uint8Array([0, 0, 0, 1, 0x65]), nalus: [{ offset: 0, size: 5, type: 5 }], keyframe: true, seq: 0 };
    internal.onFrame(frame);
    expect(submit).toHaveBeenCalledExactlyOnceWith(frame);
  });

  it('automatically falls back from unsupported HEVC WebCodecs to WASM and preserves parameter sets', () => {
    const player = new CTPlayer();
    const internal = player as unknown as {
      playing: boolean; capability: CapabilityProfile; pipeline: Pipeline | null;
      createPipeline: (tech: string) => void; onFrame: (frame: EncodedFrame) => void;
      dispatchMachine: (input: { type: 'fatal'; code: 'CODEC_UNSUPPORTED' }) => void;
    };
    internal.playing = true;
    internal.capability = { ...capability, webcodecsH265: true, mseH265: false };
    const submit = vi.fn();
    vi.spyOn(internal, 'createPipeline').mockImplementation((tech) => {
      internal.pipeline = { tech, submit } as unknown as Pipeline;
      (internal as unknown as { pipelineNeedsParameters: boolean }).pipelineNeedsParameters = true;
    });
    const parameters: EncodedFrame = { codec: 'h265', data: new Uint8Array([0, 0, 0, 1, 64, 0, 0, 0, 1, 66, 0, 0, 0, 1, 68]), nalus: [{ offset: 0, size: 5, type: 32 }, { offset: 5, size: 5, type: 33 }, { offset: 10, size: 5, type: 34 }], keyframe: false, seq: 0 };
    internal.onFrame(parameters);
    internal.dispatchMachine({ type: 'fatal', code: 'CODEC_UNSUPPORTED' });
    expect(internal.pipeline?.tech).toBe('wasm');
    const keyframe: EncodedFrame = { codec: 'h265', data: new Uint8Array([0, 0, 0, 1, 38]), nalus: [{ offset: 0, size: 5, type: 19 }], keyframe: true, seq: 1 };
    internal.onFrame(keyframe);
    const delivered = submit.mock.lastCall?.[0] as EncodedFrame;
    expect(delivered.nalus.map((n) => n.type)).toEqual([32, 33, 34, 19]);
    expect(Array.from(delivered.data)).toEqual([...parameters.data, ...keyframe.data]);
  });
});

it('reports MSE presentation FPS rather than MP4 submission rate', () => {
  vi.useFakeTimers();
  const player = new CTPlayer();
  const internal = player as unknown as { pipeline: Pipeline; startStatsTimer(): void; statsTimer: ReturnType<typeof setInterval> };
  let renderedFrames = 24;
  internal.pipeline = { tech: 'mse', stats: () => ({ framesIn: 100, framesOut: 100, dropped: 0, renderedFrames }), latencyInfo: () => ({ latencyMs: null, bufferedMs: null }) } as Pipeline;
  internal.startStatsTimer();
  try {
    vi.advanceTimersByTime(1000);
    expect(player.getStats().renderedFps).toBe(24);
    renderedFrames = 49;
    vi.advanceTimersByTime(1000);
    expect(player.getStats().renderedFps).toBe(25);
    vi.advanceTimersByTime(1000);
    expect(player.getStats().renderedFps).toBe(0);
  } finally {
    clearInterval(internal.statsTimer);
    vi.useRealTimers();
  }
});
