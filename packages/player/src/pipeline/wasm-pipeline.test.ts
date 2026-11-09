import { describe, expect, it, vi } from 'vitest';
import type { EncodedFrame } from '../shared/types';
import type { PipelineContext } from './types';
import { WasmPipeline } from './wasm-pipeline';

function setup() {
  const pipeline = new WasmPipeline({} as PipelineContext);
  const kernel = { inFlight: 0, oldestInFlightMs: 0, decode: vi.fn(), timings: { completed: 0, decodeMs: null, roundTripMs: null, peakQueue: 0 } };
  Object.assign(pipeline, { configured: true, dims: { width: 640, height: 360 }, kernel });
  const frame = (keyframe: boolean, seq: number): EncodedFrame => ({ codec: 'h265', data: new Uint8Array([0, 0, 0, 1, 2, 1]), nalus: [{ offset: 0, size: 6, type: keyframe ? 19 : 1 }], keyframe, seq });
  return { pipeline, kernel, frame };
}

describe('WASM backpressure', () => {
  it('accepts a short burst without abandoning reference frames', () => {
    const { pipeline, kernel, frame } = setup();
    pipeline.submit(frame(true, 0));
    for (let i = 1; i <= 16; i++) { kernel.inFlight = i; pipeline.submit(frame(false, i)); }
    expect(kernel.decode).toHaveBeenCalledTimes(17);
    expect(pipeline.stats().dropped).toBe(0);
  });

  it('bounds sustained queue growth and resumes only on a keyframe', () => {
    const { pipeline, kernel, frame } = setup();
    pipeline.submit(frame(true, 0));
    kernel.inFlight = 32;
    pipeline.submit(frame(false, 1));
    kernel.inFlight = 0;
    pipeline.submit(frame(false, 2));
    pipeline.submit(frame(true, 3));
    expect(kernel.decode).toHaveBeenCalledTimes(2);
    expect(pipeline.stats().wasmDrops).toMatchObject({ queueOverflow: 1, waitingForKeyframe: 1 });
  });

  it('also bounds a stalled queue even when it is short', () => {
    const { pipeline, kernel, frame } = setup();
    pipeline.submit(frame(true, 0));
    kernel.inFlight = 1;
    kernel.oldestInFlightMs = 151;
    pipeline.submit(frame(false, 1));
    expect(kernel.decode).toHaveBeenCalledTimes(1);
    expect(pipeline.stats().wasmDrops?.queueOverflow).toBe(1);
  });
});
