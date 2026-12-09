import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EncodedFrame } from '../shared/types';
import type { PipelineContext } from './types';
import { MsePipeline } from './mse-pipeline';

const mocks = vi.hoisted(() => ({ instances: [] as Array<{ cb: { onFatal: (code: string, detail?: unknown) => void }; reset: ReturnType<typeof vi.fn>; append: ReturnType<typeof vi.fn> }> }));
vi.mock('./mse-source', () => ({
  MseSource: class {
    cb: { onFatal: (code: string, detail?: unknown) => void };

    open = vi.fn(() => true);

    reset = vi.fn();

    append = vi.fn();

    destroy = vi.fn();

    constructor(_video: unknown, _latency: unknown, cb: typeof this.cb) { this.cb = cb; mocks.instances.push(this); }
  },
}));

function frame(codec: 'h264' | 'h265', bytes: number[], type: number, keyframe = false): EncodedFrame {
  const data = new Uint8Array([0, 0, 0, 1, ...bytes]);
  return { codec, data, nalus: [{ offset: 0, size: data.length, type }], keyframe, seq: 0 };
}

function makePipeline() {
  const onFatal = vi.fn();
  const ctx = { render: { getVideo: () => ({}), useSurface: vi.fn() }, latency: {}, objectFit: 'contain', mode: 'live', onFatal, onReady: vi.fn() } as unknown as PipelineContext;
  const pipeline = new MsePipeline(ctx);
  pipeline.init();
  return { pipeline, source: mocks.instances[mocks.instances.length - 1], onFatal };
}

afterEach(() => { vi.useRealTimers(); mocks.instances.length = 0; });

describe('MSE frame safety and recovery', () => {
  it('reuses replacement PPS in the same access unit as a changed SPS and IDR', () => {
    const { pipeline, source } = makePipeline();
    pipeline.submit(frame('h264', [0x67, 0x42, 0, 0x1e, 0x80], 7));
    pipeline.submit(frame('h264', [0x68, 0x80], 8));
    pipeline.submit(frame('h264', [0x65, 0x80], 5, true));
    const data = new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0, 0x1f, 0x80, 0, 0, 0, 1, 0x68, 0x81, 0, 0, 0, 1, 0x65, 0x80]);
    const before = source.append.mock.calls.length;
    pipeline.submit({ codec: 'h264', data, nalus: [{ offset: 0, size: 9, type: 7 }, { offset: 9, size: 6, type: 8 }, { offset: 15, size: 6, type: 5 }], keyframe: true, seq: 1 });
    expect(source.reset).toHaveBeenCalledOnce();
    expect(source.append.mock.calls.length).toBe(before + 2);
    pipeline.destroy();
  });
  it('rejects invalid NAL headers without rejecting a legal H.265 zero first byte', () => {
    const { pipeline } = makePipeline();
    pipeline.submit(frame('h265', [0, 1, 0x80], 0));
    expect(pipeline.stats().dropped).toBe(0);
    pipeline.submit(frame('h265', [0, 0, 0x80], 0));
    pipeline.submit(frame('h265', [0x80, 1, 0x80], 0));
    pipeline.submit(frame('h265', [0], 0));
    expect(pipeline.stats().dropped).toBe(3);
    pipeline.destroy();
  });

  it('rebuilds after decode errors and bounds retries', () => {
    vi.useFakeTimers();
    const { pipeline, source, onFatal } = makePipeline();
    source.cb.onFatal('DECODE_ERROR');
    source.cb.onFatal('DECODE_ERROR');
    expect(source.reset).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(source.reset).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 2; i++) { source.cb.onFatal('DECODE_ERROR'); vi.advanceTimersByTime(300); }
    source.cb.onFatal('DECODE_ERROR', 'repeated');
    expect(onFatal).toHaveBeenCalledWith('DECODE_ERROR', 'repeated');
    pipeline.destroy();
  });

  it('cancels a pending rebuild on destroy', () => {
    vi.useFakeTimers();
    const { pipeline, source } = makePipeline();
    source.cb.onFatal('DECODE_ERROR');
    pipeline.destroy();
    vi.advanceTimersByTime(300);
    expect(source.reset).not.toHaveBeenCalled();
  });

  it('resumes after recovery only on a keyframe, using cached parameters', () => {
    vi.useFakeTimers();
    const { pipeline, source } = makePipeline();
    pipeline.submit(frame('h264', [0x67, 0x42, 0, 0x1e, 0x80], 7));
    pipeline.submit(frame('h264', [0x68, 0x80], 8));
    pipeline.submit(frame('h264', [0x65, 0x80], 5, true));
    source.cb.onFatal('DECODE_ERROR');
    vi.advanceTimersByTime(300);
    const before = source.append.mock.calls.length;
    pipeline.submit(frame('h264', [0x41, 0x80], 1));
    expect(source.append.mock.calls.length).toBe(before + 1); // init segment only
    pipeline.submit(frame('h264', [0x65, 0x80], 5, true));
    expect(source.append.mock.calls.length).toBe(before + 2);
    pipeline.destroy();
  });

  it('drops bad H.264 headers and waits for a keyframe before submitting more video', () => {
    const { pipeline, source } = makePipeline();
    pipeline.submit(frame('h264', [0x67, 0x42, 0, 0x1e, 0x80], 7));
    pipeline.submit(frame('h264', [0x68, 0x80], 8));
    pipeline.submit(frame('h264', [0x65, 0x80], 5, true));
    const before = source.append.mock.calls.length;
    pipeline.submit(frame('h264', [0x00, 0x80], 0));
    pipeline.submit(frame('h264', [0x41, 0x80], 1));
    expect(source.append.mock.calls.length).toBe(before);
    pipeline.submit(frame('h264', [0x65, 0x80], 5, true));
    expect(source.append.mock.calls.length).toBe(before + 1);
    expect(pipeline.stats().dropped).toBe(2);
    pipeline.destroy();
  });
});
