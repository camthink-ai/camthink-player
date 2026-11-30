import { describe, expect, it } from 'vitest';
import { PcmRing } from './pcm-ring';

describe('PcmRing', () => {
  it('S16 → Float32 转换', () => {
    const f = PcmRing.toFloat(new Int16Array([0, 32767, -32768, 16384]));
    expect(f[0]).toBe(0);
    expect(f[1]).toBeCloseTo(1, 4);
    expect(f[2]).toBeCloseTo(-1, 4);
    expect(f[3]).toBeCloseTo(0.5, 3);
  });

  it('push/pull 帧计数与顺序', () => {
    const ring = new PcmRing(1000);
    ring.push(new Float32Array([1, 2, 3]));
    ring.push(new Float32Array([4, 5]));
    expect(ring.bufferedFrames).toBe(5);
    expect(ring.bufferedMs).toBe(5);
    const out = ring.pull(4)!;
    expect([...out]).toEqual([1, 2, 3, 4]);
    const rest = ring.pull(10)!;
    expect([...rest]).toEqual([5]);
    expect(ring.pull(10)).toBeNull();
  });

  it('超限丢最旧（maxBufferMs）', () => {
    const ring = new PcmRing(1000, 10); // at most 10 frames
    for (let i = 0; i < 5; i++) ring.push(new Float32Array([i, i]));
    // capacity 10 frames, 10 pushed → nothing dropped
    expect(ring.bufferedFrames).toBe(10);
    ring.push(new Float32Array([9, 9]));
    // over the limit: drop the oldest chunk (2 frames)
    expect(ring.bufferedFrames).toBe(10);
    const out = ring.pull(10)!;
    expect(out[0]).toBe(1); // the first chunk [0,0] was dropped
    expect(out[9]).toBe(9);
  });

  it('clear', () => {
    const ring = new PcmRing(1000);
    ring.push(new Float32Array(100));
    ring.clear();
    expect(ring.bufferedFrames).toBe(0);
    expect(ring.bufferedMs).toBe(0);
  });
});
