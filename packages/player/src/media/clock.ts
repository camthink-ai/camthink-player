/**
 * MediaClock: the single time source for the whole library (P6).
 *
 * Timestamp policy (ported from the conclusions of ne301 getAdaptivePreviewFrameDuration):
 * - Device PTS has **fine-grained** deltas (≥2 consecutive deltas falling inside the
 *   1–60fps window) → trust it: ptsRelative/cto use the real values (mandatory for
 *   B-frames / streams delivered in decode order); the frame rate is handed over to PTS
 *   only when the deltas are **consecutively consistent** -- for a stream delivered in
 *   decode order (Hailo devices push in decode order while PTS is in display order) the
 *   arrival-order deltas alternate between positive and negative, so the frame rate
 *   measured from a single delta is noise; in that case the frame rate is supplied by
 *   the arrival-pace EWMA (observed shape: 20fps content stamped onto a 30fps PTS grid).
 * - Device PTS is coarse-grained/missing (observed: a device where all frames within the
 *   same second share the same PTS) → discard the PTS information and measure the frame
 *   rate from the **arrival pace** instead (EWMA smoothing of per-frame intervals); dts
 *   is synthesized by counting, cto=0. Driving the timeline with a wrongly grained PTS
 *   makes MSE drain the buffer at 1.7x speed → periodic stalls.
 */

export interface FrameTiming {
  /** Monotonically increasing decode time (90kHz) */
  dts: number;
  /** Relative presentation time (90kHz); always equals dts when PTS is not trusted */
  ptsRelative: number;
  /** composition time offset = ptsRelative - dts (negative for B-frames; 0 when synthesized) */
  cto: number;
  /** Current estimated frame rate */
  fps: number;
}

const FPS_MIN = 1;
const FPS_MAX = 60;
/** PTS delta window corresponding to 1–60fps (90kHz ticks) */
const PTS_DIFF_MIN = 1500;
export const PTS_DIFF_MAX = 90000;
/** Plausible arrival-interval window (ms): 1–66fps; intervals outside the window (pause / network gap) are excluded from the estimate */
const ARRIVAL_DT_MIN = 15;
const ARRIVAL_DT_MAX = 1000;
/** Consecutive valid deltas required before trusting PTS */
const PTS_TRUST_THRESHOLD = 2;
/** Consecutive consistent measurements required before trusting the PTS-delta frame rate */
const PTS_FPS_STREAK = 2;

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

  /** Last frame rate measured from consecutively consistent PTS deltas (deltas of a stream delivered in decode order are noise, see the gating below) */
  private lastMeasuredFps: number | null = null;

  private fpsStreak = 0;

  private fpsFromPts = false;

  private ptsBacktracks = 0;

  // Arrival-pace frame-rate estimation (EWMA)
  private ewmaFps: number | null = null;

  private lastArrivalMs: number | null = null;

  private arrivals: number[] = [];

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
    this.lastMeasuredFps = null;
    this.fpsStreak = 0;
    this.fpsFromPts = false;
    this.ptsBacktracks = 0;
    this.ewmaFps = null;
    this.lastArrivalMs = null;
    this.arrivals = [];
  }

  get fps(): number {
    return this.detectedFps;
  }

  /** Called once per access unit. */
  next(pts90k?: number): FrameTiming {
    // -- Arrival-pace measurement (always running, used when PTS is not trusted) --
    const nowMs = this.now();
    if (this.lastArrivalMs !== null && (nowMs < this.lastArrivalMs || nowMs - this.lastArrivalMs > 1000)) this.arrivals = [];
    this.arrivals.push(nowMs);
    while (this.arrivals.length > 2 && nowMs - this.arrivals[0] > 2000) this.arrivals.shift();
    if (this.arrivals.length > 256) this.arrivals.shift();
    if (this.lastArrivalMs !== null) {
      const dt = nowMs - this.lastArrivalMs;
      if (dt >= ARRIVAL_DT_MIN && dt <= ARRIVAL_DT_MAX) {
        const inst = 1000 / dt;
        this.ewmaFps = this.ewmaFps === null ? inst : this.ewmaFps * 0.75 + inst * 0.25;
      }
    }
    this.lastArrivalMs = nowMs;
    const arrivalSpan = nowMs - this.arrivals[0];
    const windowFps = arrivalSpan >= 500 ? ((this.arrivals.length - 1) * 1000) / arrivalSpan : null;

    // -- PTS trust decision and frame-rate source selection --
    if (pts90k !== undefined) {
      if (this.firstPts === undefined) this.firstPts = pts90k;
      if (this.lastPts !== undefined) {
        // The protocol timestamp may wrap at 2^32; interpret short deltas modulo 2^32.
        const diff = (pts90k - this.lastPts) | 0;
        if (diff < 0) {
          this.ptsBacktracks++;
          this.fpsFromPts = false;
        }
        // Presentation order may differ from decode order. A negative interval
        // with a useful magnitude is still evidence of a fine-grained PTS.
        if (Math.abs(diff) >= PTS_DIFF_MIN && Math.abs(diff) <= PTS_DIFF_MAX) {
          this.validPtsDiffs += 1;
          const measured = diff > 0 ? Math.round(90000 / diff) : 0;
          if (measured >= FPS_MIN && measured <= FPS_MAX) {
            // When the device pushes in decode order (display reordering happens at the
            // rendering layer), the arrival-order PTS deltas alternate between positive
            // and negative, and the "frame rate" measured from a single delta is noise
            // (observed bouncing between 10/8fps) -- only consecutively consistent deltas
            // hand the frame rate over to PTS; otherwise it is always supplied by the
            // arrival-pace EWMA.
            this.fpsStreak =              this.lastMeasuredFps !== null && Math.abs(measured - this.lastMeasuredFps) <= 1
                ? this.fpsStreak + 1
                : 1;
            this.lastMeasuredFps = measured;
            // Reordered presentation timestamps do not describe decode-order frame intervals.
            if (this.ptsBacktracks < 2 && this.fpsStreak >= PTS_FPS_STREAK) {
              this.detectedFps = measured;
              this.fpsFromPts = true;
            }
          }
          if (diff < 0) {
            this.fpsStreak = 0;
            this.lastMeasuredFps = null;
          }
          if (this.validPtsDiffs >= PTS_TRUST_THRESHOLD) this.ptsTrusted = true;
        } else {
          if (!this.ptsTrusted) this.validPtsDiffs = 0;
          // The consistency streak is broken by any out-of-window delta (negative delta
          // of a reordered stream / network gap): otherwise identical deltas recurring
          // in a reordered stream (e.g. +9000 twice) would be misjudged as consecutive
          // consistency
          this.fpsStreak = 0;
          this.lastMeasuredFps = null;
        }
        // An already-trusted stream is not demoted by occasional jitter (network gaps) -- only reset() (reconnect / SPS change) clears the trust
      }
      this.lastPts = pts90k;
    }

    const arrivalFps = windowFps ?? this.ewmaFps;
    if (!this.fpsFromPts && arrivalFps !== null) {
      const clamped = Math.min(FPS_MAX, Math.max(FPS_MIN, Math.round(arrivalFps)));
      if (clamped !== this.detectedFps) this.detectedFps = clamped;
    }

    const dts = this.nextDts;
    this.nextDts += Math.round(90000 / this.detectedFps);

    if (this.ptsTrusted && pts90k !== undefined && this.firstPts !== undefined) {
      // uint32 subtraction (|0 forces int32) naturally supports 90kHz timestamp wraparound
      const ptsRelative = (pts90k - this.firstPts) | 0;
      return { dts, ptsRelative, cto: ptsRelative - dts, fps: this.detectedFps };
    }
    // Synthesized: when PTS is not trusted, presentation time runs on the same timeline
    // as decode time (cto=0), and the arrival pace determines the playback rate
    return { dts, ptsRelative: dts, cto: 0, fps: this.detectedFps };
  }
}
