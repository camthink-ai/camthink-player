import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveLatencyParams } from '../core/presets';
import type { EncodedFrame } from '../shared/types';
import type { PipelineContext } from './types';
import { WebCodecsPipeline } from './webcodecs-pipeline';

function makePipeline() {
  const ctx = {
    latency: resolveLatencyParams('balanced'),
    onFatal: vi.fn(), onReady: vi.fn(), objectFit: 'contain', mode: 'live',
  } as unknown as PipelineContext;
  const pipeline = new WebCodecsPipeline(ctx);
  const internal = pipeline as unknown as {
    decoder: { decodeQueueSize: number; decode: ReturnType<typeof vi.fn> };
    ctx2d: object; canvas: object;
    enqueueFrame: (frame: VideoFrame) => void;
    renderFrame: (frame: VideoFrame) => void;
  };
  return { pipeline, internal };
}

function encoded(keyframe: boolean): EncodedFrame {
  return { codec: 'h264', data: new Uint8Array([0, 0, 0, 1, keyframe ? 0x65 : 0x41]),
    nalus: [{ offset: 0, size: 5, type: keyframe ? 5 : 1 }], keyframe, seq: 1 };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('WebCodecs buffering', () => {
  it('reconfigures changed H.264 parameter sets and stops safely if configuration fails', () => {
    vi.stubGlobal('EncodedVideoChunk', class { constructor(_init: unknown) {} });
    const { pipeline } = makePipeline();
    const state = pipeline as unknown as { decoder: any; sps: Uint8Array; pps: Uint8Array; ctx: PipelineContext };
    const decoder = { decodeQueueSize: 0, decode: vi.fn(), reset: vi.fn(), configure: vi.fn(), state: 'configured', close: vi.fn() };
    state.decoder = decoder;
    state.sps = new Uint8Array([0x67, 0x42, 0, 0x1e, 0x80]);
    state.pps = new Uint8Array([0x68, 0x80]);
    const data = new Uint8Array([0,0,0,1,0x67,0x42,0,0x1f,0x80, 0,0,0,1,0x68,0x81, 0,0,0,1,0x65,0x80]);
    const changed: EncodedFrame = { codec:'h264', data, nalus:[{offset:0,size:9,type:7},{offset:9,size:6,type:8},{offset:15,size:6,type:5}], keyframe:true, seq:1 };
    pipeline.submit(changed);
    expect(decoder.configure).toHaveBeenCalledOnce();
    expect(decoder.decode).toHaveBeenCalledOnce();
    decoder.configure.mockImplementation(() => { throw new Error('unsupported'); });
    (state.ctx.onFatal as ReturnType<typeof vi.fn>).mockImplementation(() => pipeline.destroy());
    data[7] = 0x20;
    expect(() => pipeline.submit(changed)).not.toThrow();
    expect(state.ctx.onFatal).toHaveBeenCalledWith('CONFIGURE_FAILED', expect.any(Error));
    expect(decoder.decode).toHaveBeenCalledOnce();
  });
  it('waits for a keyframe after dropping a frame due to decoder backpressure', () => {
    vi.stubGlobal('EncodedVideoChunk', class { constructor(_init: unknown) {} });
    const { pipeline, internal } = makePipeline();
    const decoder = { decodeQueueSize: 0, decode: vi.fn() };
    internal.decoder = decoder;
    pipeline.submit(encoded(true));
    decoder.decodeQueueSize = 9;
    pipeline.submit(encoded(false));
    decoder.decodeQueueSize = 0;
    pipeline.submit(encoded(false));
    expect(decoder.decode).toHaveBeenCalledTimes(1);
    pipeline.submit(encoded(true));
    pipeline.submit(encoded(false));
    expect(decoder.decode).toHaveBeenCalledTimes(3);
    expect(pipeline.stats().dropped).toBe(2);
  });

  it('buffers decoded frames briefly and renders them on their timestamps', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const { pipeline, internal } = makePipeline();
    internal.ctx2d = {};
    internal.canvas = {};
    const render = vi.spyOn(internal, 'renderFrame');
    render.mockImplementation(() => undefined);
    const frame = (timestamp: number) => ({ timestamp, close: vi.fn() }) as unknown as VideoFrame;
    const first = frame(0);
    const second = frame(33_000);
    internal.enqueueFrame(first);
    internal.enqueueFrame(second);
    vi.advanceTimersByTime(99);
    expect(render).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(render).toHaveBeenCalledWith(first);
    vi.advanceTimersByTime(33);
    expect(render).toHaveBeenCalledWith(second);
    pipeline.suspend();
  });

  it('reorders scrambled decoder output by timestamp (decode-order stream)', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const { pipeline, internal } = makePipeline();
    internal.ctx2d = {};
    internal.canvas = {};
    const render = vi.spyOn(internal, 'renderFrame').mockImplementation(() => undefined);
    // Decode-order slots measured on Hailo: timestamps backtrack repeatedly (max 10 slots ≈ 333ms < 500ms tolerance cap)
    const slots = [10, 4, 1, 0, 3, 7, 6, 9];
    const frames = slots.map(s => ({ timestamp: s * 33_000, close: vi.fn() }) as unknown as VideoFrame);
    frames.forEach(f => internal.enqueueFrame(f));
    // ordered insertion, no queue clearing, no drops
    const queue = (pipeline as unknown as { presentQueue: { frame: VideoFrame }[] }).presentQueue;
    expect(queue.map(q => q.frame.timestamp)).toEqual([0, 1, 3, 4, 6, 7, 9, 10].map(s => s * 33_000));
    expect(frames.every(f => (f.close as ReturnType<typeof vi.fn>).mock.calls.length === 0)).toBe(true);
    // presented in timestamp order once slots arrive
    for (let i = 0; i < 64; i++) vi.advanceTimersByTime(16);
    expect(render.mock.calls.map(c => (c[0] as VideoFrame).timestamp))
      .toEqual([0, 1, 3, 4, 6, 7, 9, 10].map(s => s * 33_000));
    pipeline.suspend();
  });

  it('re-anchors only on large timestamp backtracks (stream restart)', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const { pipeline, internal } = makePipeline();
    internal.ctx2d = {};
    internal.canvas = {};
    const a = { timestamp: 1_000_000, close: vi.fn() } as unknown as VideoFrame;
    const b = { timestamp: 300_000, close: vi.fn() } as unknown as VideoFrame; // backtracks 700ms > 500ms
    internal.enqueueFrame(a);
    internal.enqueueFrame(b);
    expect(a.close).toHaveBeenCalledOnce(); // re-anchoring clears the old queue
    const queue = (pipeline as unknown as { presentQueue: { frame: VideoFrame }[] }).presentQueue;
    expect(queue).toHaveLength(1);
    expect(queue[0].frame).toBe(b);
    pipeline.suspend();
  });

  it('bounds burst backlog and re-buffers after a long interruption', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const { pipeline, internal } = makePipeline();
    internal.ctx2d = {};
    internal.canvas = {};
    const render = vi.spyOn(internal, 'renderFrame').mockImplementation(() => undefined);
    const frames = Array.from({ length: 31 }, (_, i) =>
      ({ timestamp: i * 33_000, close: vi.fn() }) as unknown as VideoFrame);
    frames.forEach((frame) => internal.enqueueFrame(frame));
    expect(pipeline.stats().dropped).toBe(30);
    expect(frames[0].close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(100);
    expect(render).toHaveBeenCalledWith(frames[30]);
    vi.advanceTimersByTime(1000);
    const next = { timestamp: 31 * 33_000, close: vi.fn() } as unknown as VideoFrame;
    internal.enqueueFrame(next);
    vi.advanceTimersByTime(99);
    expect(render).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(render).toHaveBeenCalledWith(next);
    pipeline.suspend();
  });
});


describe('WebCodecs live background recovery', () => {
  it('discards queued work, skips background decoding and resumes at a new keyframe', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('EncodedVideoChunk', class { constructor(_init: unknown) {} });
    const doc = new EventTarget() as EventTarget & { hidden: boolean };
    doc.hidden = false;
    vi.stubGlobal('document', doc);
    const { pipeline, internal } = makePipeline();
    const decoder = { decodeQueueSize: 0, decode: vi.fn(), reset: vi.fn(), configure: vi.fn(), state: 'configured', close: vi.fn() };
    const privateState = pipeline as unknown as { decoder: typeof decoder; decoderConfig: VideoDecoderConfig; ctx2d: object; canvas: object; onVisibilityChange: () => void; enqueueFrame: (frame: VideoFrame) => void };
    privateState.decoder = decoder;
    privateState.decoderConfig = { codec: 'avc1.42E01E' };
    privateState.ctx2d = {};
    privateState.canvas = {};
    pipeline.submit(encoded(true));
    const queued = { timestamp: 0, close: vi.fn() } as unknown as VideoFrame;
    privateState.enqueueFrame(queued);
    doc.hidden = true;
    privateState.onVisibilityChange();
    expect(queued.close).toHaveBeenCalledOnce();
    for (let i = 0; i < 100; i++) pipeline.submit(encoded(false));
    expect(decoder.decode).toHaveBeenCalledTimes(1);
    expect(pipeline.stats().dropped).toBe(0);
    const stale = { timestamp: 10, close: vi.fn() } as unknown as VideoFrame;
    privateState.enqueueFrame(stale);
    expect(stale.close).toHaveBeenCalledOnce();
    doc.hidden = false;
    privateState.onVisibilityChange();
    expect(decoder.reset).toHaveBeenCalledTimes(2);
    expect(decoder.configure).toHaveBeenCalledOnce();
    pipeline.submit(encoded(false));
    pipeline.submit(encoded(true));
    pipeline.submit(encoded(false));
    expect(decoder.decode).toHaveBeenCalledTimes(3);
    expect(pipeline.stats().dropped).toBe(1);
    pipeline.destroy();
  });
  it('does not resume rendering a manually paused player when the page returns', () => {
    vi.stubGlobal('window', globalThis);
    const doc = new EventTarget() as EventTarget & { hidden: boolean };
    doc.hidden = false;
    vi.stubGlobal('document', doc);
    const { pipeline } = makePipeline();
    const state = pipeline as unknown as { onVisibilityChange: () => void; presenting: boolean };
    pipeline.suspend();
    doc.hidden = true; state.onVisibilityChange();
    doc.hidden = false; state.onVisibilityChange();
    expect(state.presenting).toBe(false);
    pipeline.destroy();
  });
});
