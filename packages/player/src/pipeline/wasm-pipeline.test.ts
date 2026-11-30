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
  /** Simulate one decode-done: releases a credit and triggers follow-up dispatch. */
  const ack = () => {
    kernel.inFlight = Math.max(0, kernel.inFlight - 1);
    (pipeline as unknown as { onKernelEvent: (e: { ev: string; seq: number }) => void }).onKernelEvent({ ev: 'decode-done', seq: -1 });
  };
  /** Age the entire waiting queue by ms (simulating local queueing delay). */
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
    expect(kernel.decode).toHaveBeenCalledTimes(3); // credit limit: the rest queue locally
    expect(kernel.inFlight).toBe(3);
    expect(pipeline.stats().dropped).toBe(0);
    for (let i = 0; i < 14; i++) ack();
    expect(kernel.decode).toHaveBeenCalledTimes(17);
    expect(pipeline.stats().dropped).toBe(0);
  });

  it('does not trip while the queue is young, even if a single frame decodes slowly', () => {
    // Regression: the old implementation counted the "currently decoding frame" toward the 150ms threshold, so one slow large IDR dropped the whole GOP
    const { pipeline, kernel, frame, ageQueue } = setup();
    pipeline.submit(frame(true, 0));
    for (let i = 1; i <= 12; i++) pipeline.submit(frame(false, i));
    ageQueue(300); // the queue head waits 300ms locally (still within threshold); the worker's 3 in-flight frames get no ack for a long while
    pipeline.submit(frame(false, 13));
    expect(kernel.decode).toHaveBeenCalledTimes(3);
    expect(pipeline.stats().dropped).toBe(0);
    expect(pipeline.stats().wasmDrops?.queueOverflow).toBe(0);
  });

  it('absorbs a deep startup/throttle burst while the queue is young (decode has headroom)', () => {
    // Scenario: a burst delivering ~1s of frames arrives during the wasm init
    // window / background throttling. When decoding has headroom, all of them
    // should be absorbed rather than clearing the queue to wait for the next
    // IDR (one trip = several seconds of visual corruption)
    const { pipeline, kernel, frame } = setup();
    pipeline.submit(frame(true, 0));
    for (let i = 1; i <= 40; i++) pipeline.submit(frame(false, i)); // 37 frames queued, queue-head age ≈ 0
    expect(pipeline.stats().dropped).toBe(0);
    expect(pipeline.stats().wasmDrops?.queueOverflow).toBe(0);
    expect(kernel.decode).toHaveBeenCalledTimes(3);
  });

  it('clears the aged waiting queue on sustained overload and resyncs on a keyframe', () => {
    const { pipeline, kernel, frame, ageQueue, ack } = setup();
    pipeline.submit(frame(true, 0));
    pipeline.submit(frame(false, 1));
    pipeline.submit(frame(false, 2));
    for (let i = 3; i <= 10; i++) pipeline.submit(frame(false, i)); // 8 frames queued
    ageQueue(1600); // persistently falling behind: the queue head ages past the 1.5s threshold
    pipeline.submit(frame(false, 11)); // triggers the queue clear (9 frames including this one)
    expect(pipeline.stats().wasmDrops).toMatchObject({ queueOverflow: 9 });
    pipeline.submit(frame(false, 12)); // reference chain already lost: waiting for a keyframe
    expect(pipeline.stats().wasmDrops).toMatchObject({ waitingForKeyframe: 1 });
    ack(); ack(); ack();
    pipeline.submit(frame(true, 13));
    expect(kernel.decode).toHaveBeenCalledTimes(4); // f0,f1,f2 + new keyframe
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
