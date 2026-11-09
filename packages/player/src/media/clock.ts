/**
 * MediaClock：全库唯一时间源（P6）。
 *
 * 时间戳策略（移植 ne301 getAdaptivePreviewFrameDuration 的结论）：
 * - 设备 PTS 存在**细粒度**差值（连续 ≥2 次落在 5–60fps 窗口）→ 采信：PTS 差驱动帧率，
 *   ptsRelative/cto 用真实值（B 帧流必需）
 * - 设备 PTS 粗粒度/缺失（实测设备同一秒内所有帧 PTS 相同）→ 丢弃 PTS 信息，
 *   改按**到达节奏**实测帧率（单帧间隔 EWMA 平滑），dts 计数合成、cto=0。
 *   用错误粒度的 PTS 驱动时间轴会让 MSE 以 1.7x 速度耗尽缓冲 → 周期性停顿。
 */

export interface FrameTiming {
  /** 单调递增解码时间（90kHz） */
  dts: number;
  /** 相对展示时间（90kHz）；PTS 不可信时恒等于 dts */
  ptsRelative: number;
  /** composition time offset = ptsRelative - dts（B 帧可为负；合成时为 0） */
  cto: number;
  /** 当前估计帧率 */
  fps: number;
}

const FPS_MIN = 5;
const FPS_MAX = 60;
/** 5–60fps 对应的 PTS 差值窗口（90kHz ticks） */
const PTS_DIFF_MIN = 1500;
const PTS_DIFF_MAX = 18000;
/** 到达间隔合理窗口（ms）：5–66fps；窗口外的间隔（暂停/网络空洞）不计入估计 */
const ARRIVAL_DT_MIN = 15;
const ARRIVAL_DT_MAX = 200;
/** 采信 PTS 所需的连续有效差值次数 */
const PTS_TRUST_THRESHOLD = 2;

export interface MediaClockOptions {
  initialFps?: number;
  now?: () => number;
}

export class MediaClock {
  private detectedFps: number;
  private readonly now: () => number;

  private lastPts: number | undefined;
  private firstPts: number | undefined;
  private nextDts = 0;
  private validPtsDiffs = 0;
  private ptsTrusted = false;

  // 到达节奏帧率估计（EWMA）
  private ewmaFps: number | null = null;
  private lastArrivalMs: number | null = null;

  constructor(opts: MediaClockOptions = {}) {
    this.detectedFps = opts.initialFps ?? 30;
    this.now = opts.now ?? (() => Date.now());
  }

  reset(): void {
    this.lastPts = undefined;
    this.firstPts = undefined;
    this.nextDts = 0;
    this.detectedFps = 30;
    this.validPtsDiffs = 0;
    this.ptsTrusted = false;
    this.ewmaFps = null;
    this.lastArrivalMs = null;
  }

  get fps(): number {
    return this.detectedFps;
  }

  /** 每个访问单元调用一次。 */
  next(pts90k?: number): FrameTiming {
    // —— 到达节奏测量（始终进行，供 PTS 不可信时使用） ——
    const nowMs = this.now();
    if (this.lastArrivalMs !== null) {
      const dt = nowMs - this.lastArrivalMs;
      if (dt >= ARRIVAL_DT_MIN && dt <= ARRIVAL_DT_MAX) {
        const inst = 1000 / dt;
        this.ewmaFps = this.ewmaFps === null ? inst : this.ewmaFps * 0.75 + inst * 0.25;
      }
    }
    this.lastArrivalMs = nowMs;

    // —— PTS 可信性判定与帧率来源选择 ——
    if (pts90k !== undefined) {
      if (this.firstPts === undefined) this.firstPts = pts90k;
      if (this.lastPts !== undefined) {
        const diff = pts90k - this.lastPts;
        if (diff >= PTS_DIFF_MIN && diff <= PTS_DIFF_MAX) {
          this.validPtsDiffs += 1;
          const measured = Math.round(90000 / diff);
          if (measured >= FPS_MIN && measured <= FPS_MAX) this.detectedFps = measured;
          if (this.validPtsDiffs >= PTS_TRUST_THRESHOLD) this.ptsTrusted = true;
        } else if (!this.ptsTrusted) {
          // 建立信任前：0（同秒多帧）或大跳变（秒级粒度）视为无信息，重数连续计数
          this.validPtsDiffs = 0;
        }
        // 已采信的流偶发抖动（网络空洞）不降级——只有 reset()（重连/SPS 变更）清除信任
      }
      this.lastPts = pts90k;
    }

    if (!this.ptsTrusted && this.ewmaFps !== null) {
      const clamped = Math.min(FPS_MAX, Math.max(FPS_MIN, Math.round(this.ewmaFps)));
      if (clamped !== this.detectedFps) this.detectedFps = clamped;
    }

    const dts = this.nextDts;
    this.nextDts += Math.round(90000 / this.detectedFps);

    if (this.ptsTrusted && pts90k !== undefined && this.firstPts !== undefined) {
      // uint32 减法（|0 强制 int32）天然支持 90kHz 时间戳回绕
      const ptsRelative = (pts90k - this.firstPts) | 0;
      return { dts, ptsRelative, cto: ptsRelative - dts, fps: this.detectedFps };
    }
    // 合成：PTS 不可信时展示时间与解码时间同轨（cto=0），由到达节奏决定播放速率
    return { dts, ptsRelative: dts, cto: 0, fps: this.detectedFps };
  }
}
