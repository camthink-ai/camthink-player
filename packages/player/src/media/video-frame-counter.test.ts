import { expect, it, vi } from 'vitest';
import { VideoFrameCounter } from './video-frame-counter';

it('counts compositor frames even when callbacks skip frames and cancels on destroy', () => {
  let callback: VideoFrameRequestCallback;
  const video = {
    requestVideoFrameCallback: vi.fn((cb: VideoFrameRequestCallback) => { callback = cb; return 7; }),
    cancelVideoFrameCallback: vi.fn(),
  };
  const counter = new VideoFrameCounter(video as unknown as HTMLVideoElement);
  expect(counter.count()).toBe(0);
  callback!(0, { presentedFrames: 10 } as VideoFrameCallbackMetadata);
  callback!(100, { presentedFrames: 13 } as VideoFrameCallbackMetadata);
  expect(counter.count()).toBe(4);
  counter.destroy();
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(7);
  callback!(200, { presentedFrames: 20 } as VideoFrameCallbackMetadata);
  expect(counter.count()).toBe(4);
});

it('falls back to playback quality, excludes dropped frames and handles a reset', () => {
  let total = 100;
  const video = { getVideoPlaybackQuality: () => ({ totalVideoFrames: total, droppedVideoFrames: 2 }) };
  const counter = new VideoFrameCounter(video as HTMLVideoElement);
  total = 130;
  expect(counter.count()).toBe(30);
  expect(counter.count()).toBe(30);
  total = 2;
  expect(counter.count()).toBe(30);
  total = 12;
  expect(counter.count()).toBe(40);
});

it('returns null if video frame statistics are unsupported', () => {
  expect(new VideoFrameCounter({} as HTMLVideoElement).count()).toBeNull();
});
