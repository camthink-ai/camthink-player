/**
 * PTS 显示重排缓冲。
 *
 * Hailo 系设备按**解码序**推流（帧间参考先行），头部 PTS 是**显示序**：
 * 实测到达序 PTS 乱序率 ~48%、组内轮转（组最小槽到达时落后已见最大 PTS
 * 10 槽 = 30000 ticks）。解码输出必须按 PTS 升序释放才是时间连续的画面：
 * 直接按解码序渲染 = 时序来回跳（观感即"掉帧"），而先按 PTS 排序再送解码
 * 会打断参考链（实测 48% 帧不可解码）。
 *
 * 释放规则：队首 PTS 落后"已见最大 PTS"超过 releaseWindow 即释放。窗口必须
 * ≥ 流的最大回退深度（本设备实测 30000），代价是重排上界延迟（约一个轮转组
 * 周期）；释放常成组突发，由呈现层按 PTS 节奏摊平（PacedPresenter）。
 * 关键帧解码完成时可用 flushBefore 冲刷旧 GOP（解码序保证旧 GOP 帧已全部到达）。
 * u32 90kHz 时间戳的回绕用差值 int32 化比较（单次回绕内正确）。
 */

export interface PtsReorderOptions<T = unknown> {
  /** 释放窗口（90kHz ticks）：队首落后已见最大 PTS 达此值即释放。默认 333ms。 */
  releaseWindowTicks?: number;
  /** 缓冲深度硬上限：超过立即释放最旧帧（内存与延迟上界）。默认 16。 */
  maxDepth?: number;
  /**
   * 时间轴大幅回跳判定阈值（90kHz ticks）：新帧 PTS 落后已见最大 PTS 超过此值
   * 视为流重启/循环回放（正常乱序深度 ≤ 释放窗口），丢弃全部缓冲并重置基点。
   * 不重置的话 maxSeen 永不回落，此后所有帧都会"落后超窗"被立即释放，
   * 重排永久失效（画面退化为解码序 = 持续回退抖动）。默认 667ms。
   */
  resetThresholdTicks?: number;
  /** 流重启丢弃缓冲时的回收回调（yuv 缓冲等资源）。 */
  onDiscard?: (items: T[]) => void;
}

export interface ReleasedEntry<T> {
  pts: number;
  item: T;
}

interface Entry<T> {
  pts: number;
  item: T;
}

export class PtsReorderBuffer<T> {
  private readonly window: number;
  private readonly maxDepth: number;
  private readonly resetThreshold: number;
  private readonly onDiscard: ((items: T[]) => void) | null;
  private buf: Entry<T>[] = []; // 按 pts 升序维护
  private maxSeen: number | null = null;

  constructor(opts: PtsReorderOptions<T> = {}) {
    this.window = opts.releaseWindowTicks ?? 30000;
    this.maxDepth = opts.maxDepth ?? 16;
    this.resetThreshold = opts.resetThresholdTicks ?? 60000;
    this.onDiscard = opts.onDiscard ?? null;
  }

  get size(): number {
    return this.buf.length;
  }

  /** u32 回绕感知序比较：a 是否在 b 之前。 */
  private before(a: number, b: number): boolean {
    return ((a - b) | 0) < 0;
  }

  /** 解码完成序插入一帧，返回本次应释放的帧（PTS 升序）。 */
  push(pts: number, item: T): ReleasedEntry<T>[] {
    // 时间轴大幅回跳（流重启/循环回放）：maxSeen 若不重置会永久压死释放窗口
    if (this.maxSeen !== null && ((this.maxSeen - pts) | 0) > this.resetThreshold) {
      const dropped = this.buf;
      this.buf = [];
      this.maxSeen = null;
      this.onDiscard?.(dropped.map(e => e.item));
    }
    if (this.maxSeen === null || this.before(this.maxSeen, pts)) this.maxSeen = pts;
    let i = this.buf.length;
    while (i > 0 && this.before(pts, this.buf[i - 1].pts)) i--;
    this.buf.splice(i, 0, { pts, item });
    return this.release();
  }

  /** 释放 PTS 严格早于给定值的帧（关键帧到达后冲刷旧 GOP）。 */
  flushBefore(pts: number): ReleasedEntry<T>[] {
    const out: ReleasedEntry<T>[] = [];
    while (this.buf.length > 0 && this.before(this.buf[0].pts, pts)) out.push(this.buf.shift()!);
    return out;
  }

  /** 释放全部（挂起/销毁）。 */
  flush(): ReleasedEntry<T>[] {
    const out = this.buf.slice();
    this.buf = [];
    return out;
  }

  private release(): ReleasedEntry<T>[] {
    const out: ReleasedEntry<T>[] = [];
    while (this.buf.length > 0) {
      // 队首落后 maxSeen 不足一个窗口：更早的帧仍可能到来
      const behind = (this.maxSeen! - this.buf[0].pts) | 0;
      if (behind < this.window) break;
      out.push(this.buf.shift()!);
    }
    while (this.buf.length > this.maxDepth) out.push(this.buf.shift()!);
    return out;
  }
}
