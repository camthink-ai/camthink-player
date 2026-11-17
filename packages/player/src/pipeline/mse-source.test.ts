import { afterEach, expect, it, vi } from 'vitest';
import { MseSource } from './mse-source';
import { resolveLatencyParams } from '../core/presets';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('reports a stalled live video with recent input, but ignores paused or hidden playback', () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', doc);
  const video = Object.assign(new EventTarget(), { currentTime: 0, paused: false, seeking: false, ended: false, src: '', playbackRate: 1, pause: vi.fn(), play: vi.fn() });
  const onFatal = vi.fn();
  const source = new MseSource(video as unknown as HTMLVideoElement, resolveLatencyParams('balanced'), { onFatal, onStarted: vi.fn() });
  const internal = source as unknown as { started: boolean; startStallTimer(): void };
  internal.started = true;
  internal.startStallTimer();
  video.paused = true;
  for (let i = 0; i < 6; i++) { source.append(new Uint8Array([1])); vi.advanceTimersByTime(1000); }
  expect(onFatal).not.toHaveBeenCalled();
  video.paused = false;
  doc.hidden = true;
  for (let i = 0; i < 6; i++) { source.append(new Uint8Array([1])); vi.advanceTimersByTime(1000); }
  expect(onFatal).not.toHaveBeenCalled();
  doc.hidden = false;
  for (let i = 0; i < 6; i++) { source.append(new Uint8Array([1])); vi.advanceTimersByTime(1000); }
  expect(onFatal).toHaveBeenCalledExactlyOnceWith('DECODE_ERROR', { source: 'playback-stall' });
  source.destroy();
});
