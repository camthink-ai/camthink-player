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
    // 重排缓冲整组释放（槽 0..7，33.3ms 间隔）一次性入队
    p.push([0, 1, 2, 3, 4, 5, 6, 7].map(s => ({ pts: s * 3000, item: s })));
    expect(presented).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(presented).toEqual([0]);
    vi.advanceTimersByTime(250); // dueMs 含 1/3ms 小数，定时器按整毫秒向上取整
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
});
