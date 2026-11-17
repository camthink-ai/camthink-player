import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveLatencyParams } from '../core/presets';
import type { PipelineContext } from './types';
import { WasmPipeline } from './wasm-pipeline';

const draw = vi.hoisted(() => vi.fn());
vi.mock('../render/webgl-yuv', () => ({
  WebGLYuvRenderer: class {
    available = true;
    draw = draw;
    destroy() {}
  },
}));

afterEach(() => { vi.useRealTimers(); draw.mockClear(); });

function setup(preset: 'raw' | 'stable') {
  const ctx = {
    render: { getCanvas: () => ({}), useSurface: vi.fn() },
    latency: resolveLatencyParams(preset),
    onFatal: vi.fn(), onReady: vi.fn(), objectFit: 'contain', mode: 'live',
  } as unknown as PipelineContext;
  const pipeline = new WasmPipeline(ctx);
  pipeline.init();
  const recycle = vi.fn();
  Object.assign(pipeline, { kernel: { recycle, destroy: vi.fn() } });
  const emit = (pts90k?: number) => (pipeline as unknown as { onKernelEvent: (ev: unknown) => void }).onKernelEvent({ ev: 'frame', seq: 0, yuv: new ArrayBuffer(6), width: 2, height: 2, pts90k });
  return { pipeline, emit, recycle };
}

describe('WASM presentation pacing', () => {
  it('spreads a burst of timestamped pictures across their presentation times', () => {
    vi.useFakeTimers();
    const { pipeline, emit } = setup('stable');
    for (let i = 0; i < 8; i++) emit(i * 3000);
    expect(draw).not.toHaveBeenCalled();
    vi.advanceTimersByTime(201);
    expect(draw).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(267);
    expect(draw).toHaveBeenCalledTimes(8);
    expect(pipeline.stats().dropped).toBe(0);
    pipeline.destroy();
  });

  it('renders immediately in raw mode or when no timestamp is available', () => {
    vi.useFakeTimers();
    const raw = setup('raw');
    raw.emit(90000);
    expect(draw).toHaveBeenCalledTimes(1);
    raw.pipeline.destroy();
    const stable = setup('stable');
    stable.emit();
    expect(draw).toHaveBeenCalledTimes(2);
    stable.pipeline.destroy();
  });

  it('accounts for frames discarded by presentation scheduling separately', () => {
    vi.useFakeTimers();
    const { pipeline, emit, recycle } = setup('stable');
    emit(0);
    emit(90 * 5000);
    expect(pipeline.stats().wasmDrops?.presentation).toBe(1);
    expect(pipeline.stats().dropped).toBe(1);
    expect(pipeline.stats().wasmPresentation?.resets).toBe(1);
    expect(recycle).toHaveBeenCalledTimes(1);
    pipeline.destroy();
  });
});
