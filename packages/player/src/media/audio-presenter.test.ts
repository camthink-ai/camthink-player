import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioPresenter } from './audio-presenter';

afterEach(() => vi.useRealTimers());

describe('audio-clock video presenter', () => {
  it('waits for an early frame and presents it when the audio clock catches up', () => {
    vi.useFakeTimers();
    let clock = 90000;
    const present = vi.fn();
    const discard = vi.fn();
    const scheduler = new AudioPresenter({ clock: () => clock, present, discard, maxDriftMs: 150 });
    scheduler.push('frame', 99000);
    expect(present).not.toHaveBeenCalled();
    clock = 99000;
    vi.advanceTimersByTime(10);
    expect(present).toHaveBeenCalledExactlyOnceWith('frame');
    expect(scheduler.snapshot().status).toBe('active');
    scheduler.clear();
  });

  it('discards overdue frames while retaining the most recent frame', () => {
    vi.useFakeTimers();
    let clock: number | null = null;
    const present = vi.fn();
    const discard = vi.fn();
    const scheduler = new AudioPresenter({ clock: () => clock, present, discard, maxDriftMs: 150 });
    scheduler.push('old', 90000);
    scheduler.push('new', 99000);
    clock = 117000;
    vi.advanceTimersByTime(10);
    expect(discard).toHaveBeenCalledExactlyOnceWith('old');
    expect(present).toHaveBeenCalledExactlyOnceWith('new');
    expect(scheduler.snapshot().dropped).toBe(1);
    scheduler.clear();
  });

  it('handles 32-bit timestamp wraparound', () => {
    vi.useFakeTimers();
    let clock = 0xfffffff0;
    const present = vi.fn();
    const scheduler = new AudioPresenter({ clock: () => clock, present, discard: vi.fn(), maxDriftMs: 150 });
    scheduler.push('frame', 884);
    expect(present).not.toHaveBeenCalled();
    clock = 884;
    vi.advanceTimersByTime(10);
    expect(present).toHaveBeenCalledOnce();
    scheduler.clear();
  });

  it('falls back when the audio clock never becomes available', () => {
    vi.useFakeTimers();
    const present = vi.fn();
    const scheduler = new AudioPresenter({ clock: () => null, present, discard: vi.fn(), maxDriftMs: 150 });
    scheduler.push('frame', 90000);
    vi.advanceTimersByTime(1010);
    expect(present).toHaveBeenCalledExactlyOnceWith('frame');
    expect(scheduler.snapshot().status).toBe('unavailable');
    scheduler.push('next', 93000);
    expect(present).toHaveBeenLastCalledWith('next');
    scheduler.clear();
  });
});
