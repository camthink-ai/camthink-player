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

it('enables Safari ManagedMediaSource attachment before assigning the video URL', () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', doc);
  const sb = Object.assign(new EventTarget(), {
    mode: 'segments', updating: false, appendBuffer: vi.fn(), buffered: { length: 0 },
  });
  class ManagedSource extends EventTarget {
    static last: ManagedSource;

    readyState = 'closed';

    sourceBuffers = [];

    addSourceBuffer = vi.fn(() => sb);

    constructor() { super(); ManagedSource.last = this; }
  }
  vi.stubGlobal('window', { ManagedMediaSource: ManagedSource, location: { href: 'http://localhost/' } });
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() });
  let src = '';
  let remoteDisabledOnAttach = false;
  const video = Object.assign(new EventTarget(), {
    disableRemotePlayback: false,
paused: true,
currentTime: 0,
playbackRate: 1,
    pause: vi.fn(),
play: vi.fn(() => Promise.resolve()),
    removeAttribute: vi.fn(),
load: vi.fn(),
  });
  Object.defineProperty(video, 'src', {
    get: () => src,
    set: (value: string) => { src = value; remoteDisabledOnAttach = video.disableRemotePlayback; },
  });
  const onFatal = vi.fn();
  const source = new MseSource(video as unknown as HTMLVideoElement, resolveLatencyParams('balanced'), { onFatal, onStarted: vi.fn() });
  expect(source.open('video/mp4; codecs="avc1.42E01E"')).toBe(true);
  expect(remoteDisabledOnAttach).toBe(true);
  source.append(new Uint8Array([1, 2, 3]));
  expect(sb.appendBuffer).not.toHaveBeenCalled();
  ManagedSource.last.readyState = 'open';
  ManagedSource.last.dispatchEvent(new Event('sourceopen'));
  expect(ManagedSource.last.addSourceBuffer).toHaveBeenCalledWith('video/mp4; codecs="avc1.42E01E"');
  expect(sb.appendBuffer).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
  expect(onFatal).not.toHaveBeenCalled();
  source.destroy();
});

it('drains the final playback segment while paused and starts only on resume', () => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  const sb = Object.assign(new EventTarget(), {
    mode: 'segments',
    updating: false,
    appendBuffer: vi.fn(() => { sb.updating = true; }),
  });
  const mediaSource = Object.assign(new EventTarget(), {
    readyState: 'open',
    sourceBuffers: [],
    addSourceBuffer: () => sb,
    endOfStream: vi.fn(),
  });
  vi.stubGlobal('window', {
    MediaSource: vi.fn(() => mediaSource),
    location: { href: 'http://localhost/' },
  });
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() });
  const video = Object.assign(new EventTarget(), {
    paused: true,
    src: '',
    play: vi.fn(async () => { video.paused = false; }),
    pause: vi.fn(() => { video.paused = true; }),
    removeAttribute: vi.fn(),
    load: vi.fn(),
  });
  const onFatal = vi.fn();
  const source = new MseSource(video as unknown as HTMLVideoElement, resolveLatencyParams('balanced'), { onFatal, onStarted: vi.fn() }, true);
  try {
    expect(source.open('video/mp4')).toBe(true);
    mediaSource.dispatchEvent(new Event('sourceopen'));
    source.append(Uint8Array.of(1));
    expect(video.play).toHaveBeenCalledOnce();
    source.suspend();
    source.append(Uint8Array.of(2));
    expect(sb.appendBuffer).toHaveBeenCalledOnce();

    sb.updating = false;
    sb.dispatchEvent(new Event('updateend'));
    expect(sb.appendBuffer).toHaveBeenNthCalledWith(2, Uint8Array.of(2));
    expect(video.play).toHaveBeenCalledOnce();
    expect(video.paused).toBe(true);
    expect(onFatal).not.toHaveBeenCalled();

    source.resume();
    expect(video.play).toHaveBeenCalledTimes(2);
    expect(video.paused).toBe(false);
  } finally {
    source.destroy();
  }
});
