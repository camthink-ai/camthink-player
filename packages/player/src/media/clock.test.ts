import { describe, expect, it } from 'vitest';
import { MediaClock } from './clock';

describe('MediaClock', () => {
  it.each([1, 3, 4])('preserves timestamps at %i fps and estimates untimed input', (fps) => {
    let now = 0;
    const timestamped = new MediaClock({ now: () => now });
    const untimed = new MediaClock({ now: () => now });
    let timedResult = timestamped.next(0);
    let untimedResult = untimed.next();
    for (let i = 1; i <= 8; i++) {
      now = (i * 1000) / fps;
      timedResult = timestamped.next(Math.round((i * 90000) / fps));
      untimedResult = untimed.next();
    }
    expect(timedResult.fps).toBe(fps);
    expect(timedResult.ptsRelative).toBe(Math.round((8 * 90000) / fps));
    expect(untimedResult.fps).toBe(fps);
  });
  it('设备 PTS 单调 → 动态帧率估计 + DTS 合成', () => {
    const clock = new MediaClock();
    const t0 = clock.next(0);
    expect(t0.dts).toBe(0);
    expect(t0.cto).toBe(0);
    expect(t0.fps).toBe(30); // default

    const t1 = clock.next(3600); // 25fps interval: the first consistent delta is gated; still steps at 30fps
    expect(t1.fps).toBe(30);
    expect(t1.dts).toBe(3000);

    const t2 = clock.next(7200); // second consecutive consistent delta → frame rate switches over to PTS, which is now trusted
    expect(t2.fps).toBe(25);
    expect(t2.dts).toBe(6000); // 3000 + 90000/30
    expect(t2.ptsRelative).toBe(7200);
    expect(t2.cto).toBe(1200);

    const t3 = clock.next(10800);
    expect(t3.fps).toBe(25);
    expect(t3.dts).toBe(9600); // 6000 + 90000/25
  });

  it('解码序乱序 PTS（Hailo 形态）→ 帧率交给到达节奏，ptsRelative 用真实值', () => {
    let t = 0;
    const clock = new MediaClock({ now: () => t });
    const slots = [10, 4, 1, 0, 3, 7, 6, 9, 22, 16, 13, 12, 15, 19, 18, 21]; // captured arrival slots
    let last;
    for (const s of slots) {
      t += 50; // 20fps arrival cadence (the content's actual frame rate)
      last = clock.next(s * 3000);
    }
    // Arrival-order deltas alternate in sign and are inconsistent (+9000 → 10fps, +12000 → 8fps) → PTS-derived frame rate not trusted
    expect(last!.fps).toBe(20);
    // PTS granularity is trusted (2 consecutive deltas within the window) → display-order PTS passes through
    expect(last!.ptsRelative).toBe((21 - 10) * 3000);
    expect(last!.cto).toBe(last!.ptsRelative - last!.dts);
  });

  it('repeated reordered PTS does not lock frame rate to an incidental positive delta', () => {
    let t = 0;
    const clock = new MediaClock({ now: () => t });
    const slots = [10, 4, 1, 0, 3, 7, 6, 9, 22, 16, 13, 12, 15, 19, 18, 21, 34, 28, 25, 24, 27, 31, 30, 33, 36, 37, 49, 43, 40, 39, 42, 46, 45, 48];
    for (const slot of slots) {
      t += 50;
      const timing = clock.next(slot * 3000);
      if (t >= 100) expect(timing.fps).toBe(20);
    }
    clock.reset();
    clock.next(0); clock.next(3600);
    expect(clock.next(7200).fps).toBe(25);
  });

  it('recognizes fine-grained PTS even when decode-order timestamps alternate', () => {
    let now = 0;
    const clock = new MediaClock({ now: () => now });
    const slots = [0, 3, 1, 4, 2, 5];
    const results = slots.map(slot => { now += 33; return clock.next(slot * 3000); });
    expect(results.slice(2).map(result => result.ptsRelative)).toEqual([3000, 12000, 6000, 15000]);
  });

  it('handles a 32-bit timestamp wrap as a forward interval', () => {
    const clock = new MediaClock();
    clock.next(0xfffff000);
    clock.next((0xfffff000 + 3600) >>> 0);
    const next = clock.next((0xfffff000 + 7200) >>> 0);
    expect(next.fps).toBe(25);
    expect(next.ptsRelative).toBe(7200);
  });

  it('estimates frame rate over the arrival window when messages arrive in bursts', () => {
    let now = 0;
    const clock = new MediaClock({ now: () => now });
    let result = clock.next();
    for (let group = 0; group < 20; group++) {
      for (const delta of [0, 2, 4]) {
        now = group * 100 + delta + 100;
        result = clock.next();
      }
    }
    expect(result.fps).toBeGreaterThanOrEqual(28);
    expect(result.fps).toBeLessThanOrEqual(32);
  });

  it('无 PTS → 本地 30fps 合成', () => {
    const clock = new MediaClock();
    const a = clock.next();
    const b = clock.next();
    expect(a.dts).toBe(0);
    expect(b.dts).toBe(3000);
    expect(b.cto).toBe(0);
  });

  it('秒级粗粒度 PTS（实测设备形态）→ 到达节奏合成，cto=0', () => {
    let t = 0;
    const clock = new MediaClock({ now: () => t });
    const step = 58; // ~17fps device frame interval
    let last;
    for (let i = 0; i < 30; i++) {
      t += step;
      const pts = Math.floor(t / 1000) * 90000; // all frames within the same second share the same PTS
      last = clock.next(pts);
    }
    expect(last!.fps).toBe(17); // measured arrival rate, not a bogus 90000 delta or the default 30
    expect(last!.cto).toBe(0);
    expect(last!.ptsRelative).toBe(last!.dts); // synthesized track
    expect(last!.dts).toBeGreaterThan(29 * (90000 / 17) - 90000); // advances at roughly the 17fps rate
  });

  it('网络空洞间隔不计入到达估计', () => {
    let t = 0;
    const clock = new MediaClock({ now: () => t });
    t += 58;
    clock.next(1000);
    t += 2000;
    clock.next(1000); // 2s gap: ignored
    t += 58;
    const r = clock.next(1000);
    expect(r.fps).toBe(17);
  });

  it('已采信的流偶发抖动不降级', () => {
    const clock = new MediaClock();
    clock.next(0);
    clock.next(3600);
    clock.next(7200); // trusted
    clock.next(7200 + 40000); // network-gap-scale jump
    const t = clock.next(7200 + 40000 + 3600);
    expect(t.ptsRelative).toBe(7200 + 40000 + 3600); // still uses the real PTS
  });

  it('an isolated timestamp gap does not change a stable frame rate', () => {
    const clock = new MediaClock();
    clock.next(0);
    clock.next(3600);
    clock.next(7200); // consistent deltas → 25fps already locked
    clock.next(7200 + 90000); // one slow interval is not enough to switch frame rate
    const t = clock.next(7200 + 90000 + 3600);
    expect(t.fps).toBe(25);
  });

  it('reset 归零', () => {
    const clock = new MediaClock();
    clock.next(90000);
    clock.reset();
    const t = clock.next(5000);
    expect(t.dts).toBe(0);
    expect(t.ptsRelative).toBe(0);
  });
});
