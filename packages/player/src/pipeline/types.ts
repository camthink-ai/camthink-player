import type { EncodedFrame, PlayMode, TechKind } from '../shared/types';
import type { CTErrorCode } from '../shared/errors';
import type { LatencyParams } from '../core/presets';
import type { RenderTargetManager } from '../render/render-target';
import type { WasmKernelOptions } from '../wasm/kernel-client';

export interface PipelineStats {
  framesIn: number;
  framesOut: number;
  /** MSE compositor frames (or playback-quality estimate); null if unavailable. */
  renderedFrames?: number | null;
  dropped: number;
  drawTiming?: { currentGapMs: number | null; p95GapMs: number | null; stalls: number };
  decodeErrors?: number;
  avSync?: { status: 'waiting' | 'active' | 'unavailable'; driftMs: number | null; dropped: number; queued: number };
  wasmDrops?: { beforeConfiguration: number; waitingForKeyframe: number; queueOverflow: number; suspended: number; presentation?: number };
  wasmPresentation?: { queued: number; nextInMs: number | null; resets: number };
  wasmPerf?: { decodeMs: number | null; roundTripMs: number | null; renderMs: number | null; queue: number; peakQueue: number; samples: number; initMs: number | null; recentDecodeMs?: number | null; recentDecodeP95Ms?: number | null; threads?: number | null };
}

export interface PipelineTimeline {
  durationMs: number | null;
  positionMs: number;
  /** Buffered ranges [startSec, endSec] */
  ranges: Array<[number, number]>;
}

export interface PipelineContext {
  render: RenderTargetManager;
  latency: LatencyParams;
  objectFit: 'contain' | 'cover';
  mode: PlayMode;
  /** WASM kernel configuration (used by the wasm pipeline only) */
  wasm?: WasmKernelOptions;
  audioClock?: { getPts90k: () => number | null; maxDriftMs: number };
  /** Fatal error → for FallbackMachine to decide */
  onFatal: (code: CTErrorCode, detail?: unknown) => void;
  /** First frame successfully presented */
  onReady: () => void;
  /** Recoverable decode error (for HealthMonitor burst counting) */
  onDecodeError?: () => void;
}

export interface Pipeline {
  readonly tech: TechKind;
  init(): void;
  submit(frame: EncodedFrame): void;
  /** Page backgrounded / paused by the host */
  suspend(): void;
  resume(): void;
  stats(): PipelineStats;
  /** Live latency info (available for MSE; null on the Canvas path) */
  latencyInfo(): { latencyMs: number | null; bufferedMs: number | null };
  /** Playback controls (implemented only by pipelines in playback mode) */
  seek?(sec: number): void;
  setSpeed?(rate: number): void;
  timeline?(): PipelineTimeline;
  destroy(): void;
}
