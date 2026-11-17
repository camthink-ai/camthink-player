import { describe, expect, it, vi } from 'vitest';
import type { EncodedFrame } from '../shared/types';
import type { PipelineContext } from './types';
import { WasmPipeline } from './wasm-pipeline';

function setup() {
  const pipeline = new WasmPipeline({} as PipelineContext);
  const kernel = {
    inFlight: 0,
    decode: vi.fn((_data: Uint8Array, _seq: number, _pts?: number) => { kernel.inFlight += 1; }),
    recycle: vi.fn(),
    timings: { completed: 0, decodeMs: null, roundTripMs: null, peakQueue: 0 },
  };
  Object.assign(pipeline, { configured: true, dims: { width: 640, height: 360 }, kernel });
  const frame = (keyframe: boolean, seq: number): EncodedFrame => ({ codec: 'h265', data: new Uint8Array([0, 0, 0, 1, 2, 1]), nalus: [{ offset: 0, size: 6, type: keyframe ? 19 : 1 }], keyframe, seq });
  /** 模拟一次 decode-done：释放信用并触发补发。 */
  const ack = () => {
    kernel.inFlight = Math.max(0, kernel.inFlight - 1);
    (pipeline as unknown as { onKernelEvent: (e: { ev: string; seq: number }) => void }).onKernelEvent({ ev: 'decode-done', seq: -1 });
  };
  /** 把等待队列整体老化 ms（模拟本地排队耗时）。 */
  const ageQueue = (ms: number) => {
    const q = (pipeline as unknown as { waiting: { at: number }[] }).waiting;
    for (const w of q) w.at -= ms;
  };
  return { pipeline, kernel, frame, ack, ageQueue };
}

describe('WASM backpressure (credit-based dispatch)', () => {
  it('caps in-flight decodes at the credit limit and drains a burst without dropping', () => {
    const { pipeline, kernel, frame, ack } = setup();
    pipeline.submit(frame(true, 0));
    for (let i = 1; i <= 16; i++) pipeline.submit(frame(false, i));
    expect(kernel.decode).toHaveBeenCalledTimes(3); // 信用上限：其余在本地排队
    expect(kernel.inFlight).toBe(3);
    expect(pipeline.stats().dropped).toBe(0);
    for (let i = 0; i < 14; i++) ack();
    expect(kernel.decode).toHaveBeenCalledTimes(17);
    expect(pipeline.stats().dropped).toBe(0);
  });

  it('does not trip while the queue is young, even if a single frame decodes slowly', () => {
    // 回归：旧实现把"正在解码的帧"计入 150ms 阈值，大 IDR 一慢就丢弃整个 GOP
    const { pipeline, kernel, frame, ageQueue } = setup();
    pipeline.submit(frame(true, 0));
    for (let i = 1; i <= 12; i++) pipeline.submit(frame(false, i));
    ageQueue(300); // 队首本地等待 300ms（仍在阈值内），worker 在途 3 帧迟迟无 ack
    pipeline.submit(frame(false, 13));
    expect(kernel.decode).toHaveBeenCalledTimes(3);
    expect(pipeline.stats().dropped).toBe(0);
    expect(pipeline.stats().wasmDrops?.queueOverflow).toBe(0);
  });

  it('absorbs a deep startup/throttle burst while the queue is young (decode has headroom)', () => {
    // 场景：wasm 初始化窗口/后台节流突发送达 ~1s 的帧。解码有余量时应全部吞下，
    // 而不是清队列等下个 IDR（一次 trip = 数秒花屏）
    const { pipeline, kernel, frame } = setup();
    pipeline.submit(frame(true, 0));
    for (let i = 1; i <= 40; i++) pipeline.submit(frame(false, i)); // 37 帧排队，队首年龄≈0
    expect(pipeline.stats().dropped).toBe(0);
    expect(pipeline.stats().wasmDrops?.queueOverflow).toBe(0);
    expect(kernel.decode).toHaveBeenCalledTimes(3);
  });

  it('clears the aged waiting queue on sustained overload and resyncs on a keyframe', () => {
    const { pipeline, kernel, frame, ageQueue, ack } = setup();
    pipeline.submit(frame(true, 0));
    pipeline.submit(frame(false, 1));
    pipeline.submit(frame(false, 2));
    for (let i = 3; i <= 10; i++) pipeline.submit(frame(false, i)); // 8 帧排队
    ageQueue(1600); // 持续追不上：队首老化超过 1.5s 阈值
    pipeline.submit(frame(false, 11)); // 触发清空（含本帧共 9 帧）
    expect(pipeline.stats().wasmDrops).toMatchObject({ queueOverflow: 9 });
    pipeline.submit(frame(false, 12)); // 已丢参考链：等关键帧
    expect(pipeline.stats().wasmDrops).toMatchObject({ waitingForKeyframe: 1 });
    ack(); ack(); ack();
    pipeline.submit(frame(true, 13));
    expect(kernel.decode).toHaveBeenCalledTimes(4); // f0,f1,f2 + 新关键帧
    expect(pipeline.stats().dropped).toBe(10);
  });

  it('recovers from overload at a recent queued keyframe without waiting for another GOP', () => {
    const { pipeline, kernel, frame, ageQueue, ack } = setup();
    pipeline.submit(frame(true, 0));
    pipeline.submit(frame(false, 1));
    pipeline.submit(frame(false, 2));
    for (let i = 3; i <= 10; i++) pipeline.submit(frame(false, i));
    ageQueue(1600);
    pipeline.submit(frame(true, 11));
    pipeline.submit(frame(false, 12));
    expect(pipeline.stats().wasmDrops).toMatchObject({ queueOverflow: 8, waitingForKeyframe: 0 });
    ack();
    ack();
    expect(kernel.decode.mock.calls.map(call => call[1])).toEqual([0, 1, 2, 11, 12]);
  });
});
