import { afterEach, describe, expect, it, vi } from 'vitest';
import { PacedPresenter } from './paced-presenter';

afterEach(() => { vi.useRealTimers(); });

describe('PacedPresenter', () => {
  it('把成组释放的帧按 PTS 间隔摊平上屏', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const presented: number[] = [];
    const discarded: number[] = [];
    const p = new PacedPresenter<number>({
      jitterMs: 100,
      maxPending: 10,
      present: i => presented.push(i),
      discard: i => discarded.push(i),
    });
    // the reorder buffer releases an entire group at once (slots 0..7, 33.3ms apart); all enqueued in one go
    p.push([0, 1, 2, 3, 4, 5, 6, 7].map(s => ({ pts: s * 3000, item: s })));
    expect(presented).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(presented).toEqual([0]);
    vi.advanceTimersByTime(250); // dueMs carries a fractional 1/3 ms; timers round up to whole milliseconds
    expect(presented).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(discarded).toEqual([]);
    expect(p.size).toBe(0);
  });

  it('队列超限丢弃最早到期帧（贴 live edge）', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const presented: number[] = [];
    const discarded: number[] = [];
    const p = new PacedPresenter<number>({
      jitterMs: 100,
      maxPending: 2,
      present: i => presented.push(i),
      discard: i => discarded.push(i),
    });
    p.push([0, 1, 2, 3].map(s => ({ pts: s * 3000, item: s })));
    expect(discarded).toEqual([0, 1]);
    expect(p.size).toBe(2);
    vi.advanceTimersByTime(400);
    expect(presented).toEqual([2, 3]);
  });

  it('clear 丢弃全部并停表', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const presented: number[] = [];
    const discarded: number[] = [];
    const p = new PacedPresenter<number>({
      jitterMs: 100,
      maxPending: 10,
      present: i => presented.push(i),
      discard: i => discarded.push(i),
    });
    p.push([0, 1].map(s => ({ pts: s * 3000, item: s })));
    p.clear();
    vi.advanceTimersByTime(1000);
    expect(presented).toEqual([]);
    expect(discarded).toEqual([0, 1]);
  });

  it('reanchors when a timestamp jumps far into the future', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const presented: number[] = [];
    const discarded: number[] = [];
    const p = new PacedPresenter<number>({
      jitterMs: 200,
      maxPending: 60,
      maxLeadMs: 1500,
      present: value => presented.push(value),
      discard: value => discarded.push(value),
    });
    p.push([{ pts: 90000, item: 1 }]);
    vi.advanceTimersByTime(200);
    expect(presented).toEqual([1]);
    p.push([{ pts: 90000 + 90000 * 60, item: 2 }]);
    vi.advanceTimersByTime(201);
    expect(presented).toEqual([1, 2]);
    expect(discarded).toEqual([]);
    expect(p.diagnostics.resets).toBe(1);
    p.clear();
  });

  it('recovers from a large backward timestamp jump and discards stale queued frames', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const presented: number[] = [];
    const discarded: number[] = [];
    const p = new PacedPresenter<number>({ jitterMs: 200, maxPending: 60, maxLeadMs: 1500, present: i => presented.push(i), discard: i => discarded.push(i) });
    p.push([{ pts: 90000 * 60, item: 1 }]);
    p.push([{ pts: 90000, item: 2 }]);
    vi.advanceTimersByTime(201);
    expect(presented).toEqual([2]);
    expect(discarded).toEqual([1]);
    expect(p.diagnostics.resets).toBe(1);
    p.clear();
  });

  it('keeps pacing across 32-bit timestamp wraparound', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const presented: number[] = [];
    const p = new PacedPresenter<number>({ jitterMs: 100, maxPending: 10, maxLeadMs: 1500, present: i => presented.push(i), discard: vi.fn() });
    p.push([{ pts: 0xfffffff0, item: 1 }, { pts: 2984, item: 2 }]);
    vi.advanceTimersByTime(140);
    expect(presented).toEqual([1, 2]);
    expect(p.diagnostics.resets).toBe(0);
    p.clear();
  });

  it('does not reset on sustained eight-frame live bursts', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const present = vi.fn();
    const discard = vi.fn();
    const p = new PacedPresenter<number>({ jitterMs: 200, maxPending: 60, maxLeadMs: 1500, present, discard });
    for (let group = 0; group < 60; group++) {
      p.push(Array.from({ length: 8 }, (_, index) => ({ pts: (group * 8 + index) * 3000, item: group * 8 + index })));
      vi.advanceTimersByTime(group % 3 === 2 ? 266 : 267);
    }
    vi.advanceTimersByTime(300);
    expect(present).toHaveBeenCalledTimes(480);
    expect(discard).not.toHaveBeenCalled();
    expect(p.diagnostics.resets).toBe(0);
    p.clear();
  });

  it('keeps displaying when input arrives faster than its presentation timestamps', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const times: number[] = [];
    const p = new PacedPresenter<number>({ jitterMs: 100, maxPending: 30, maxLeadMs: 1500, resyncOnOverflow: true, present: () => times.push(performance.now()), discard: vi.fn() });
    for (let i = 0; i < 600; i++) {
      p.push([{ pts: i * 3000, item: i }]);
      vi.advanceTimersByTime(25);
    }
    const gaps = times.slice(1).map((time, i) => time - times[i]);
    expect(Math.max(...gaps)).toBeLessThan(1000);
    p.clear();
  });

  it('resynchronizes an overflowing live queue to the newest frame', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const present = vi.fn();
    const discard = vi.fn();
    const p = new PacedPresenter<number>({ jitterMs: 100, maxPending: 3, maxLeadMs: 5000, resyncOnOverflow: true, present, discard });
    for (let i = 0; i < 4; i++) p.push([{ pts: i * 3000, item: i }]);
    expect(p.size).toBe(1);
    expect(discard.mock.calls.map(call => call[0])).toEqual([0, 1, 2]);
    expect(p.diagnostics.resets).toBe(1);
    vi.advanceTimersByTime(101);
    expect(present).toHaveBeenCalledExactlyOnceWith(3);
    p.clear();
  });
});
