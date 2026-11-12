/**
 * hevc.js 实验播放控制器：WS → player 包适配层（解私有帧头/AU 切分）→ 解码 worker → WebGL 渲染。
 *
 * 不经过 player 包管道，用于 A/B 对比自建 FFmpeg wasm 内核与 hevc.js
 * （lid-labs/hevc.js，自研单线程 SIMD HEVC 解码器）的软解表现。
 * 指标按 CKStats 形状上报，复用 MetricsPanel 展示（wasmPerf 字段承载解码耗时）。
 */

import type { CKStats } from '@/types';
import type { EncodedFrame, SourceAdapter } from 'player';
import { WebGLYuvRenderer } from './webgl-yuv';

export interface HevcJsEvents {
  onState: (state: 'connecting' | 'buffering' | 'playing' | 'error', detail?: string) => void;
  onFirstFrame: () => void;
  onStats: (stats: CKStats) => void;
  onError: (message: string) => void;
}

export class HevcJsExperimental {
  private worker: Worker | null = null;
  private ws: WebSocket | null = null;
  private renderer: WebGLYuvRenderer | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private destroyed = false;
  private hasKey = false;
  private ready = false;
  private h264Warned = false;

  // 统计（1Hz 采样差分）
  private framesIn = 0;
  private framesOut = 0;
  private dropped = 0;
  private bytes = 0;
  private inFlight = 0;
  private peakQueue = 0;
  private decodeTotalMs = 0;
  private decodeSamples = 0;
  private renderTotalMs = 0;
  private initMs: number | null = null;
  private lastSample = performance.now();
  private lastFramesIn = 0;
  private lastFramesOut = 0;
  private lastBytes = 0;
  private statsTimer = 0;

  constructor(
    private readonly parent: HTMLElement,
    private readonly url: string,
    private readonly adapter: SourceAdapter,
    private readonly events: HevcJsEvents
  ) {}

  async start(): Promise<void> {
    const t0 = performance.now();
    this.events.onState('connecting');

    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.objectFit = 'contain';
    this.parent.replaceChildren(canvas);
    this.canvas = canvas;
    this.renderer = new WebGLYuvRenderer(canvas);
    if (!this.renderer.available) {
      this.events.onError('WebGL 不可用');
      this.events.onState('error', 'WebGL unavailable');
      return;
    }

    const worker = new Worker('/hevcjs/hevcjs-worker.js');
    this.worker = worker;
    worker.onmessage = (e: MessageEvent) => this.onWorkerMessage(e.data, t0);
    worker.onerror = () => this.events.onError('解码 worker 异常');
    worker.postMessage({ type: 'init' });

    this.connect();
    this.statsTimer = window.setInterval(() => this.emitStats(), 1000);
  }

  private connect(): void {
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { if (!this.destroyed) this.events.onState('buffering'); };
    ws.onmessage = (e: MessageEvent) => {
      if (this.destroyed || typeof e.data === 'string') return;
      if (!this.ready) return; // worker 未就绪：直接丢（实验路径不排队）
      const chunk = new Uint8Array(e.data);
      this.bytes += chunk.byteLength;
      let frames: EncodedFrame[];
      try {
        frames = this.adapter.push(chunk);
      } catch (err) {
        this.events.onError(`适配器解析失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      for (const frame of frames) this.submitFrame(frame);
    };
    ws.onclose = () => {
      this.adapter.reset();
      if (!this.destroyed) this.events.onError('WebSocket 已断开');
    };
    ws.onerror = () => { if (!this.destroyed) this.events.onError('WebSocket 连接失败'); };
  }

  private submitFrame(frame: EncodedFrame): void {
    if (frame.codec === 'h264') {
      if (!this.h264Warned) {
        this.h264Warned = true;
        this.events.onError('流为 H.264，hevc.js 实验路径仅支持 H.265');
      }
      this.dropped++;
      return;
    }
    if (!this.hasKey) {
      if (!frame.keyframe) { this.dropped++; return; }
      this.hasKey = true;
    }
    this.framesIn++;
    this.inFlight++;
    this.peakQueue = Math.max(this.peakQueue, this.inFlight);
    this.worker?.postMessage({ type: 'decode', data: frame.data.buffer, seq: frame.seq }, [frame.data.buffer]);
  }

  /** hevc.js 内核输出即显示序（实测内容比对与 ffmpeg 一致）：解码完成直接渲染。 */
  private drawFrame(yuv: ArrayBuffer, width: number, height: number): void {
    const started = performance.now();
    this.renderer?.draw(new Uint8Array(yuv), width, height);
    this.renderTotalMs += performance.now() - started;
    this.framesOut++;
    this.events.onFirstFrame();
    this.events.onState('playing');
    this.worker?.postMessage({ type: 'recycle', yuv }, [yuv]);
  }

  private onWorkerMessage(msg: Record<string, unknown>, t0: number): void {
    if (this.destroyed) return;
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.initMs = Math.round(performance.now() - t0);
        break;
      case 'frame': {
        // 内核输出即显示序（见 drawFrame 注释）：解码完成直接渲染
        this.drawFrame(msg.yuv as ArrayBuffer, msg.width as number, msg.height as number);
        break;
      }
      case 'decode-done':
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.decodeTotalMs += (msg.decodeMs as number) ?? 0;
        this.decodeSamples++;
        break;
      case 'error':
        this.events.onError(String(msg.message ?? 'decoder error'));
        break;
      default:
        break;
    }
  }

  private emitStats(): void {
    if (this.destroyed) return;
    const now = performance.now();
    const dt = (now - this.lastSample) / 1000;
    const stats: CKStats = {
      state: 'playing',
      tech: 'wasm',
      codec: 'h265',
      fps: Math.round((this.framesIn - this.lastFramesIn) / dt),
      renderedFps: Math.round((this.framesOut - this.lastFramesOut) / dt),
      pps: 0,
      bitrateKBps: Math.round((this.bytes - this.lastBytes) / dt / 1024),
      bytes: this.bytes,
      latencyMs: null,
      bufferedMs: null,
      droppedFrames: this.dropped,
      wasmDrops: { beforeConfiguration: 0, waitingForKeyframe: this.dropped, queueOverflow: 0, suspended: 0 },
      wasmPerf: {
        decodeMs: this.decodeSamples ? this.decodeTotalMs / this.decodeSamples : null,
        roundTripMs: null,
        renderMs: this.renderTotalMs && this.framesOut ? this.renderTotalMs / this.framesOut : null,
        queue: this.inFlight,
        peakQueue: this.peakQueue,
        samples: this.decodeSamples,
        initMs: this.initMs,
      },
      fallbacks: 0,
      reconnects: 0,
    };
    this.lastSample = now;
    this.lastFramesIn = this.framesIn;
    this.lastFramesOut = this.framesOut;
    this.lastBytes = this.bytes;
    this.events.onStats(stats);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.statsTimer) { clearInterval(this.statsTimer); this.statsTimer = 0; }
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.worker?.terminate();
    this.worker = null;
    this.renderer?.destroy();
    this.renderer = null;
    if (this.canvas) this.parent.replaceChildren();
    this.canvas = null;
  }
}
