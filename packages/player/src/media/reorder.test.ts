import { describe, expect, it } from 'vitest';
import { PtsReorderBuffer } from './reorder';

describe('PtsReorderBuffer', () => {
  it('解码序到达、按 PTS 升序释放（Hailo 实测乱序形态）', () => {
    // Real-stream slot map (slot = 3000 ticks); window 30000 = measured max backward depth
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 30000, maxDepth: 16 });
    const ptsOf = (slot: number) => slot * 3000;
    // Group 0 arrival order: 10 4 1 0 3 7 6 9
    expect(buf.push(ptsOf(10), 10)).toEqual([]);
    expect(buf.push(ptsOf(4), 4)).toEqual([]);
    expect(buf.push(ptsOf(1), 1)).toEqual([]); // lag 27000 < window
    // 0 arrives: lag 30000 >= window → release only 0 (1 still held at lag 27000)
    expect(buf.push(ptsOf(0), 0).map(e => e.item)).toEqual([0]);
    expect(buf.push(ptsOf(3), 3)).toEqual([]);
    expect(buf.push(ptsOf(7), 7)).toEqual([]);
    expect(buf.push(ptsOf(6), 6)).toEqual([]);
    expect(buf.push(ptsOf(9), 9)).toEqual([]);
    expect(buf.size).toBe(7); // 1 3 4 6 7 9 10
    // First frame of group 1 (group max 22) arrives: the whole group is released in ascending PTS order
    const burst = buf.push(ptsOf(22), 22);
    expect(burst.map(e => e.item)).toEqual([1, 3, 4, 6, 7, 9, 10]);
    // Mid group 1: lag is 30000 when 12 arrives → self-release
    expect(buf.push(ptsOf(16), 16)).toEqual([]);
    expect(buf.push(ptsOf(13), 13)).toEqual([]);
    expect(buf.push(ptsOf(12), 12).map(e => e.item)).toEqual([12]);
  });

  it('深度硬上限兜底释放最旧帧', () => {
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 1e9, maxDepth: 3 });
    buf.push(100, 1);
    buf.push(200, 2);
    buf.push(300, 3);
    expect(buf.push(400, 4).map(e => e.item)).toEqual([1]);
    expect(buf.flush().map(e => e.item)).toEqual([2, 3, 4]);
  });

  it('flushBefore 释放严格早于关键帧的旧 GOP 帧', () => {
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 1e9 });
    buf.push(9000, 9);
    buf.push(3000, 3);
    buf.push(6000, 6);
    expect(buf.flushBefore(12000).map(e => e.item)).toEqual([3, 6, 9]);
    expect(buf.size).toBe(0);
    // Same PTS is not flushed (strictly earlier than)
    buf.push(12000, 12);
    expect(buf.flushBefore(12000)).toEqual([]);
    expect(buf.size).toBe(1);
  });

  it('u32 回绕感知排序', () => {
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 1e9 });
    const max = 0xffff_f000;
    buf.push(max, 1);
    buf.push((max + 6000) >>> 0, 2); // "newer" frame after wraparound
    buf.push(max - 6000, 3); // "older" frame from before wraparound
    expect(buf.flush().map(e => e.item)).toEqual([3, 1, 2]);
  });

  it('时间轴大幅回跳（流重启/循环回放）→ 丢弃缓冲重置基点，重排继续生效', () => {
    const discarded: number[] = [];
    const buf = new PtsReorderBuffer<number>({
      releaseWindowTicks: 30000,
      onDiscard: items => discarded.push(...items),
    });
    const ptsOf = (slot: number) => slot * 3000;
    // Group 0 arrival order 10 4 1 0: 0 released, the rest held
    buf.push(ptsOf(10), 10);
    buf.push(ptsOf(4), 4);
    buf.push(ptsOf(1), 1);
    buf.push(ptsOf(0), 0);
    expect(buf.size).toBe(3);
    // Loop playback: PTS jumps back to an earlier timeline (lag 120000 > 60000 threshold)
    const base = ptsOf(10) - 120000;
    expect(buf.push(base, 100)).toEqual([]); // first frame of the new timeline; the old buffer is discarded
    expect(discarded).toEqual([1, 4, 10]);
    expect(buf.size).toBe(1); // the new frame is held normally
    // Without the reset, every later frame would "lag the old maxSeen past the window" and be released immediately (degenerating to out-of-order)
    expect(buf.push(base + 12000, 112)).toEqual([]);
    expect(buf.push(base + 9000, 109)).toEqual([]);
    expect(buf.size).toBe(3);
  });

  it('正常乱序回退（≤ 释放窗口）与 u32 回绕不触发重置', () => {
    const noReset = () => { throw new Error('不应触发'); };
    const ptsOf = (slot: number) => slot * 3000;
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 30000, onDiscard: noReset });
    buf.push(ptsOf(10), 10);
    expect(buf.push(ptsOf(0), 0).map(e => e.item)).toEqual([0]); // backward step within the window: normal reordering
    // Coherent sequence near wraparound (fresh buffer): the wrapped value counts as a "newer" frame; a backward step within the window from before the wrap reorders normally
    const wrapBuf = new PtsReorderBuffer<number>({ releaseWindowTicks: 30000, onDiscard: noReset });
    wrapBuf.push(0xffff_f000, 1);
    wrapBuf.push(0x0000_0600, 2); // next frame after wraparound: no reset, held normally
    wrapBuf.push(0xffff_f000 - 20000, 3); // 20000 before the wrap (backward step within the window): normal reordering
    expect(wrapBuf.size).toBe(3);
    expect(wrapBuf.flush().map(e => e.item)).toEqual([3, 1, 2]);
  });
});
