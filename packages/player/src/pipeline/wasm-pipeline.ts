/**
 * WASM 软解管道：EncodedFrame → WASM 内核（Worker 内 FFmpeg）→ YUV → WebGL 渲染。
 * 兜底定位：硬解不可用（如 Windows 无 HEVC 扩展的 H.265）时保住播放；
 * 背压策略：解码积压时丢非关键帧贴 live edge，关键帧必发保持解码器同步。
 */

import type { EncodedFrame } from '../shared/types';
import type { Pipeline, PipelineContext, PipelineStats } from './types';
import { WasmKernelClient, type KernelEvent } from '../wasm/kernel-client';
import { WebGLYuvRenderer } from '../render/webgl-yuv';
import { parseH264SpsCodedSize } from '../media/sps-h264';
import { parseHevcSpsResolution } from '../media/fmp4/hevc-muxer';
import { createLogger } from '../shared/log';

const log = createLogger('wasm-pipeline');

// Allow short message bursts while bounding both memory and real queue age.
const MAX_PENDING_DECODE_FRAMES = 32;
const MAX_PENDING_DECODE_MS = 150;

export class WasmPipeline implements Pipeline {
  readonly tech = 'wasm';

  private kernel: WasmKernelClient | null = null;
  private renderer: WebGLYuvRenderer | null = null;
  private configured = false;
  private hasKey = false;
  private suspended = false;
  private readyReported = false;
  private decodeErrors = 0;
  private configureStarted = 0;
  private initMs: number | null = null;
  private renderTotalMs = 0;
  private renderSamples = 0;
  private statsData: PipelineStats = { framesIn: 0, framesOut: 0, dropped: 0 };
  private dropReasons = { beforeConfiguration: 0, waitingForKeyframe: 0, queueOverflow: 0, suspended: 0 };
  /** SPS 解析出的尺寸（Create 需要真实宽高分配输出缓冲） */
  private dims: { width: number; height: number } | null = null;

  constructor(private readonly ctx: PipelineContext) {}

  init(): void {
    const canvas = this.ctx.render.getCanvas('webgl');
    if (!canvas) {
      this.ctx.onFatal('RENDER_INIT_FAILED', 'no canvas element');
      return;
    }
    this.ctx.render.useSurface('canvas');
    this.renderer = new WebGLYuvRenderer(canvas, this.ctx.objectFit);
    if (!this.renderer.available) {
      this.renderer.destroy();
      this.renderer = null;
      this.ctx.onFatal('RENDER_INIT_FAILED', 'WebGL unavailable');
    }
  }

  submit(frame: EncodedFrame): void {
    this.statsData.framesIn += 1;
    // 尺寸未定：从 SPS 解析（Create 需要真实宽高）
    if (!this.dims) {
      const spsType = frame.codec === 'h264' ? 7 : 33;
      for (let i = 0; i < frame.nalus.length; i++) {
        if (frame.nalus[i].type === spsType) {
          const payload = frame.data.subarray(
            frame.nalus[i].offset + 4,
            frame.nalus[i].offset + frame.nalus[i].size
          );
          const d = frame.codec === 'h264' ? parseH264SpsCodedSize(payload) : parseHevcSpsResolution(payload);
          if (d) {
            this.dims = d;
            log.info(`stream dims ${d.width}x${d.height}`);
          }
          break;
        }
      }
    }
    if (!this.configured && this.dims) {
      const kernel = new WasmKernelClient(this.ctx.wasm ?? {}, (ev) => this.onKernelEvent(ev));
      this.configureStarted = performance.now();
      if (!kernel.configure(frame.codec, this.dims.width, this.dims.height)) {
        this.ctx.onFatal('WASM_LOAD_FAILED', 'kernel worker spawn failed');
        return;
      }
      this.kernel = kernel;
      this.configured = true;
      log.info(`kernel configuring for ${frame.codec} ${this.dims.width}x${this.dims.height}`);
    }
    if (!this.configured) {
      // 等参数集定尺寸
      this.dropReasons.beforeConfiguration += 1;
      this.statsData.dropped += 1;
      return;
    }

    if (!this.hasKey) {
      if (!frame.keyframe) {
        this.dropReasons.waitingForKeyframe += 1;
        this.statsData.dropped += 1;
        return;
      }
      this.hasKey = true;
    }

    if (this.suspended) {
      if (!frame.keyframe) {
        this.hasKey = false;
        this.dropReasons.suspended += 1;
        this.statsData.dropped += 1; // 挂起期间仅保留关键帧维持解码器同步
        return;
      }
    }

    const kernel = this.kernel;
    if (!kernel) return;
    if (kernel.inFlight >= MAX_PENDING_DECODE_FRAMES || kernel.oldestInFlightMs > MAX_PENDING_DECODE_MS) {
      this.hasKey = false;
      this.dropReasons.queueOverflow += 1;
      this.statsData.dropped += 1; // Bounded backlog: wait for a fresh random-access frame.
      return;
    }
    kernel.decode(frame.data, frame.seq);
  }

  private onKernelEvent(ev: KernelEvent): void {
    switch (ev.ev) {
      case 'configured':
        this.initMs = performance.now() - this.configureStarted;
        return;
      case 'frame': {
        if (!this.suspended && this.renderer) {
          const started = performance.now();
          this.renderer.draw(new Uint8Array(ev.yuv), ev.width, ev.height);
          this.renderTotalMs += performance.now() - started;
          this.renderSamples++;
          this.statsData.framesOut += 1;
          if (!this.readyReported) {
            this.readyReported = true;
            this.ctx.onReady();
          }
        }
        return;
      }
      case 'decode-error':
        // ffmpeg 对个别坏包返回错误是正常容忍（跳帧继续）：
        // 只有持续报错且始终无输出才判定致命，不参与全局风暴计数
        this.decodeErrors += 1;
        if (this.decodeErrors > 60 && this.statsData.framesOut === 0) {
          this.ctx.onFatal('DECODE_ERROR', { decodeErrors: this.decodeErrors, framesOut: 0 });
        }
        return;
      case 'log':
        log.info(ev.line);
        return;
      case 'error':
      case 'load-error':
        log.error('kernel fatal', ev);
        this.ctx.onFatal('WASM_LOAD_FAILED', ev);
        return;
      default:
        return;
    }
  }

  suspend(): void {
    this.suspended = true;
  }

  resume(): void {
    this.suspended = false;
  }

  stats(): PipelineStats {
    const timings = this.kernel?.timings;
    return { ...this.statsData, wasmDrops: { ...this.dropReasons }, wasmPerf: {
      decodeMs: timings?.decodeMs ?? null, roundTripMs: timings?.roundTripMs ?? null,
      renderMs: this.renderSamples ? this.renderTotalMs / this.renderSamples : null,
      queue: this.kernel?.inFlight ?? 0, peakQueue: timings?.peakQueue ?? 0,
      samples: timings?.completed ?? 0, initMs: this.initMs,
    } };
  }

  latencyInfo(): { latencyMs: number | null; bufferedMs: number | null } {
    return { latencyMs: null, bufferedMs: null };
  }

  destroy(): void {
    this.kernel?.destroy();
    this.kernel = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.configured = false;
    this.hasKey = false;
  }
}
