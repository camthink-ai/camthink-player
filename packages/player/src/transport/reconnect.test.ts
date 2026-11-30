import { describe, expect, it } from 'vitest';
import { DEFAULT_RECONNECT_POLICY, ReconnectController } from './reconnect';
import type { ReconnectPolicy as Policy } from '../shared/types';

function makeController(
  opts: { now?: () => number; random?: () => number; policy?: Policy } = {}
) {
  let t = 0;
  const now = opts.now ?? (() => t);
  return {
    ctl: new ReconnectController(
      opts.policy ?? DEFAULT_RECONNECT_POLICY,
      now,
      opts.random ?? (() => 0)
    ),
    advance(ms: number) {
      t += ms;
    },
  };
}

describe('ReconnectController', () => {
  it('异常关闭（1006）→ 指数退避重连', () => {
    const { ctl } = makeController();
    const d1 = ctl.onClose(1006, '');
    expect(d1).toMatchObject({ action: 'reconnect', attempt: 1, delayMs: 1000 });
    ctl.onOpen();
    const d2 = ctl.onClose(1006, '');
    expect(d2).toMatchObject({ action: 'reconnect', attempt: 1, delayMs: 1000 }); // open resets
  });

  it('连续失败退避递增且封顶', () => {
    const { ctl } = makeController();
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      const d = ctl.onClose(1006, '');
      if (d.action === 'reconnect') delays.push(d.delayMs);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 10000]);
  });

  it('抖动注入', () => {
    const { ctl } = makeController({ random: () => 0.5 });
    const d = ctl.onClose(1006, '');
    expect(d).toMatchObject({ action: 'reconnect', delayMs: 1150 }); // 1000 + floor(0.5*300)
  });

  it('1000–1005 正常关闭不重连（默认契约）', () => {
    const { ctl } = makeController();
    expect(ctl.onClose(1000, 'normal')).toEqual({ action: 'report' });
    expect(ctl.onClose(1005, '')).toEqual({ action: 'report' });
  });

  it('reconnectOnNormalClose 开启后正常关闭走退避重连（电池设备 30s 会话制）', () => {
    const { ctl } = makeController({
      policy: { ...DEFAULT_RECONNECT_POLICY, reconnectOnNormalClose: true },
    });
    const d = ctl.onClose(1000, 'session-end');
    expect(d).toMatchObject({ action: 'reconnect', attempt: 1, delayMs: 1000 });
  });

  it('顶替语义（1008 / Connection replaced）→ superseded 不重连', () => {
    const a = makeController();
    expect(a.ctl.onClose(1008, '')).toEqual({ action: 'superseded' });
    const b = makeController();
    expect(b.ctl.onClose(1006, 'Connection replaced')).toEqual({ action: 'superseded' });
  });

  it('宿主主动关闭 → report', () => {
    const { ctl } = makeController();
    ctl.markManual();
    expect(ctl.onClose(1006, '')).toEqual({ action: 'report' });
  });

  it('窗口内重试耗尽 → give-up；窗口滑过计数归零', () => {
    const { ctl, advance } = makeController();
    for (let i = 0; i < DEFAULT_RECONNECT_POLICY.maxAttempts; i++) {
      expect(ctl.onClose(1006, '').action).toBe('reconnect');
    }
    expect(ctl.onClose(1006, '')).toEqual({ action: 'give-up' });

    // Window has slid past: the counter resets
    const b = makeController();
    b.ctl.onClose(1006, '');
    b.advance(DEFAULT_RECONNECT_POLICY.windowMs + 1);
    const d = b.ctl.onClose(1006, '');
    expect(d).toMatchObject({ action: 'reconnect', attempt: 1 });
  });
});
