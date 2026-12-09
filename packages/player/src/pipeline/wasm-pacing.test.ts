import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveLatencyParams } from '../core/presets';
import type { PipelineContext } from './types';
import { WasmPipeline } from './wasm-pipeline';

const draw = vi.hoisted(() => vi.fn());
vi.mock('../render/webgl-yuv', () => ({
  WebGLYuvRenderer: class {
    available = true;

    draw = draw;

    destroy = vi.fn();
  },
}));

afterEach(() => { vi.useRealTimers(); draw.mockClear(); });

function setup(preset: 'raw' | 'stable', audioClock?: () => number | null) {
  const ctx = {
    render: { getCanvas: () => ({}), useSurface: vi.fn() },
    latency: resolveLatencyParams(preset),
    onFatal: vi.fn(),
onReady: vi.fn(),
objectFit: 'contain',
mode: 'live',
    ...(audioClock ? { audioClock: { getPts90k: audioClock, maxDriftMs: 150 } } : {}),
  } as unknown as PipelineContext;
  const pipeline = new WasmPipeline(ctx);
  pipeline.init();
  const recycle = vi.fn();
  Object.assign(pipeline, { kernel: { recycle, destroy: vi.fn() } });
  const emit = (pts90k?: number) => (pipeline as unknown as { onKernelEvent: (ev: unknown) => void }).onKernelEvent({ ev: 'frame', seq: 0, yuv: new ArrayBuffer(6), width: 2, height: 2, pts90k });
  return { pipeline, emit, recycle };
}

describe('WASM presentation pacing', () => {
  it('keeps accurate 4 fps output evenly spaced', () => {
    vi.useFakeTimers();
    const times: number[] = [];
    draw.mockImplementation(() => { times.push(performance.now()); });
    const { pipeline, emit } = setup('stable');
    for (let i = 0; i < 12; i++) {
      emit(i * 22500);
      vi.advanceTimersByTime(250);
    }
    vi.advanceTimersByTime(300);
    expect(times).toHaveLength(12);
    for (let i = 1; i < times.length; i++) expect(Math.abs(times[i] - times[i - 1] - 250)).toBeLessThanOrEqual(16);
    pipeline.destroy();
    draw.mockReset();
  });
  it.each([1, 3, 4])('recovers accurate %i fps timestamps after a repeated PTS', (fps) => {
    vi.useFakeTimers();
    const { pipeline, emit } = setup('stable');
    emit(0);
    vi.advanceTimersByTime(1000 / fps);
    emit(0);
    for (let i = 1; i <= 8; i++) {
      vi.advanceTimersByTime(1000 / fps);
      emit(Math.round((i * 90000) / fps));
    }
    expect((pipeline as unknown as { coarsePts: boolean }).coarsePts).toBe(false);
    const start = draw.mock.calls.length;
    for (let i = 9; i <= 13; i++) {
      vi.advanceTimersByTime(1000 / fps);
      emit(Math.round((i * 90000) / fps));
    }
    vi.advanceTimersByTime(500);
    expect(draw.mock.calls.length - start).toBeGreaterThanOrEqual(4);
    pipeline.destroy();
  });
  it('continues presenting frames when PTS only changes once per second', () => {
    vi.useFakeTimers();
    const { pipeline, emit } = setup('stable');
    for (let i = 0; i < 125; i++) {
      emit(Math.floor(i / 25) * 90000);
      vi.advanceTimersByTime(40);
    }
    vi.advanceTimersByTime(500);
    expect(draw.mock.calls.length).toBeGreaterThanOrEqual(120);
    expect(pipeline.stats().wasmDrops?.presentation).toBeLessThanOrEqual(5);
    pipeline.destroy();
  });

  it('disables audio synchronization for repeated PTS and restores it when timestamps recover', () => {
    vi.useFakeTimers();
    const { pipeline, emit, recycle } = setup('stable', () => 0);
    emit(9000); // queued ahead of the audio clock
    emit(9000); // repeated PTS clears the stale queue and renders immediately
    expect(recycle).toHaveBeenCalledTimes(2); // discarded queued frame and rendered frame
    expect(draw).toHaveBeenCalledOnce();
    expect(pipeline.stats().avSync?.status).toBe('unavailable');
    emit(12000);
    emit(15000);
    emit(18000);
    expect(pipeline.stats().avSync?.status).toBe('active');
    pipeline.destroy();
  });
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
