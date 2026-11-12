import { describe, expect, it } from 'vitest';
import { MediaClock } from './clock';

describe('MediaClock', () => {
  it('设备 PTS 单调 → 动态帧率估计 + DTS 合成', () => {
    const clock = new MediaClock();
    const t0 = clock.next(0);
    expect(t0.dts).toBe(0);
    expect(t0.cto).toBe(0);
    expect(t0.fps).toBe(30); // 默认

    const t1 = clock.next(3600); // 25fps 间隔：连续一致门控第 1 个差值，仍按 30fps 步进
    expect(t1.fps).toBe(30);
    expect(t1.dts).toBe(3000);

    const t2 = clock.next(7200); // 连续第 2 个一致差值 → 帧率交给 PTS，并采信 PTS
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
    const slots = [10, 4, 1, 0, 3, 7, 6, 9, 22, 16, 13, 12, 15, 19, 18, 21]; // 实抓到达槽位
    let last;
    for (const s of slots) {
      t += 50; // 20fps 到达节奏（内容实际帧率）
      last = clock.next(s * 3000);
    }
    // 到达序差值正负交错且不一致（+9000→10fps、+12000→8fps）→ 不采信 PTS 帧率
    expect(last!.fps).toBe(20);
    // 采信 PTS 粒度（连续 2 个窗口内差值）→ 显示序 PTS 直通
    expect(last!.ptsRelative).toBe((21 - 10) * 3000);
    expect(last!.cto).toBe(last!.ptsRelative - last!.dts);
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
    const step = 58; // ~17fps 设备帧间隔
    let last;
    for (let i = 0; i < 30; i++) {
      t += step;
      const pts = Math.floor(t / 1000) * 90000; // 同秒内所有帧 PTS 相同
      last = clock.next(pts);
    }
    expect(last!.fps).toBe(17); // 实测到达率，而非错误的 90000 差值或默认 30
    expect(last!.cto).toBe(0);
    expect(last!.ptsRelative).toBe(last!.dts); // 合成轨
    expect(last!.dts).toBeGreaterThan(29 * (90000 / 17) - 90000); // 按 17fps 量级推进
  });

  it('网络空洞间隔不计入到达估计', () => {
    let t = 0;
    const clock = new MediaClock({ now: () => t });
    t += 58;
    clock.next(1000);
    t += 2000;
    clock.next(1000); // 2s 空洞：忽略
    t += 58;
    const r = clock.next(1000);
    expect(r.fps).toBe(17);
  });

  it('已采信的流偶发抖动不降级', () => {
    const clock = new MediaClock();
    clock.next(0);
    clock.next(3600);
    clock.next(7200); // trusted
    clock.next(7200 + 40000); // 网络空洞级跳变
    const t = clock.next(7200 + 40000 + 3600);
    expect(t.ptsRelative).toBe(7200 + 40000 + 3600); // 仍用真实 PTS
  });

  it('PTS 差值超出合理窗口（5–60fps）不更新帧率', () => {
    const clock = new MediaClock();
    clock.next(0);
    clock.next(3600);
    clock.next(7200); // 连续一致 → 25fps 已锁定
    clock.next(7200 + 90000); // 1fps：窗口外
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
