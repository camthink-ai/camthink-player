import { describe, expect, it } from 'vitest';
import { PtsReorderBuffer } from './reorder';

describe('PtsReorderBuffer', () => {
  it('解码序到达、按 PTS 升序释放（Hailo 实测乱序形态）', () => {
    // 实抓槽位图（槽=3000 ticks），窗口 30000 = 实测最大回退深度
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 30000, maxDepth: 16 });
    const ptsOf = (slot: number) => slot * 3000;
    // 组 0 到达序：10 4 1 0 3 7 6 9
    expect(buf.push(ptsOf(10), 10)).toEqual([]);
    expect(buf.push(ptsOf(4), 4)).toEqual([]);
    expect(buf.push(ptsOf(1), 1)).toEqual([]); // 落后 27000 < 窗口
    // 0 到达：落后 30000 ≥ 窗口 → 只释放 0（1 落后 27000 仍持有）
    expect(buf.push(ptsOf(0), 0).map(e => e.item)).toEqual([0]);
    expect(buf.push(ptsOf(3), 3)).toEqual([]);
    expect(buf.push(ptsOf(7), 7)).toEqual([]);
    expect(buf.push(ptsOf(6), 6)).toEqual([]);
    expect(buf.push(ptsOf(9), 9)).toEqual([]);
    expect(buf.size).toBe(7); // 1 3 4 6 7 9 10
    // 组 1 首帧（组最大 22）到达：整组释放，按 PTS 升序
    const burst = buf.push(ptsOf(22), 22);
    expect(burst.map(e => e.item)).toEqual([1, 3, 4, 6, 7, 9, 10]);
    // 组 1 中段：12 到达时落后 30000 → 自释放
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
    // 同 PTS 不冲刷（严格早于）
    buf.push(12000, 12);
    expect(buf.flushBefore(12000)).toEqual([]);
    expect(buf.size).toBe(1);
  });

  it('u32 回绕感知排序', () => {
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 1e9 });
    const max = 0xffff_f000;
    buf.push(max, 1);
    buf.push((max + 6000) >>> 0, 2); // 回绕后的"更新"帧
    buf.push(max - 6000, 3); // 回绕前的"更旧"帧
    expect(buf.flush().map(e => e.item)).toEqual([3, 1, 2]);
  });

  it('时间轴大幅回跳（流重启/循环回放）→ 丢弃缓冲重置基点，重排继续生效', () => {
    const discarded: number[] = [];
    const buf = new PtsReorderBuffer<number>({
      releaseWindowTicks: 30000,
      onDiscard: items => discarded.push(...items),
    });
    const ptsOf = (slot: number) => slot * 3000;
    // 组 0 到达序 10 4 1 0：0 释放、其余持有
    buf.push(ptsOf(10), 10);
    buf.push(ptsOf(4), 4);
    buf.push(ptsOf(1), 1);
    buf.push(ptsOf(0), 0);
    expect(buf.size).toBe(3);
    // 循环回放：PTS 跳回更早时间线（落后 120000 > 60000 阈值）
    const base = ptsOf(10) - 120000;
    expect(buf.push(base, 100)).toEqual([]); // 新时间线首帧，旧缓冲被丢弃
    expect(discarded).toEqual([1, 4, 10]);
    expect(buf.size).toBe(1); // 新帧正常持有
    // 不重置的话此后所有帧都会"落后旧 maxSeen 超窗"被立即释放（退化成乱序）
    expect(buf.push(base + 12000, 112)).toEqual([]);
    expect(buf.push(base + 9000, 109)).toEqual([]);
    expect(buf.size).toBe(3);
  });

  it('正常乱序回退（≤ 释放窗口）与 u32 回绕不触发重置', () => {
    const noReset = () => { throw new Error('不应触发'); };
    const ptsOf = (slot: number) => slot * 3000;
    const buf = new PtsReorderBuffer<number>({ releaseWindowTicks: 30000, onDiscard: noReset });
    buf.push(ptsOf(10), 10);
    expect(buf.push(ptsOf(0), 0).map(e => e.item)).toEqual([0]); // 窗口内回退：正常重排
    // 回绕附近的连贯序列（新缓冲）：回绕值视为"更新"帧、回绕前的窗口内回退正常重排
    const wrapBuf = new PtsReorderBuffer<number>({ releaseWindowTicks: 30000, onDiscard: noReset });
    wrapBuf.push(0xffff_f000, 1);
    wrapBuf.push(0x0000_0600, 2); // 回绕后的下一帧：无重置、正常持有
    wrapBuf.push(0xffff_f000 - 20000, 3); // 回绕前 20000（窗口内回退）：正常重排
    expect(wrapBuf.size).toBe(3);
    expect(wrapBuf.flush().map(e => e.item)).toEqual([3, 1, 2]);
  });
});
