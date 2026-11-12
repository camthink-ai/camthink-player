/**
 * WASM 内核客户端：经典 Worker 生命周期 + 消息协议 + 背压计数。
 */

import type { VideoCodec } from '../shared/types';
import { createLogger } from '../shared/log';

const log = createLogger('wasm');

/** 资产版本（与 kernel-worker.js 的 ASSET_VER 同步；升级即破缓存） */
const KERNEL_VERSION = '1.0.9';

export type KernelEvent =
  | { ev: 'loaded' }
  | { ev: 'configured'; codec: VideoCodec }
  | { ev: 'frame'; seq: number; width: number; height: number; yuv: ArrayBuffer }
  | { ev: 'decode-done'; seq: number; decodeMs?: number }
  | { ev: 'decode-error'; seq: number; ret: number }
  | { ev: 'error'; code: string; detail?: unknown }
  | { ev: 'load-error'; message: string }
  | { ev: 'log'; line: string };

export interface WasmKernelOptions {
  /** 内核资产基址（decoder.js/decoder.wasm 所在目录，以 / 结尾）；默认随包 dist/wasm-kernel/ */
  baseUrl?: string;
}

export class WasmKernelClient {
  private worker: Worker | null = null;
  /** 已下发未完成的解码请求数（背压丢弃依据） */
  private outstanding = 0;
  private sentAt = new Map<number, number>();
  private completed = 0;
  private decodeTotalMs = 0;
  private roundTripTotalMs = 0;
  private peakOutstanding = 0;
  private loadFailed = false;

  constructor(
    private readonly opts: WasmKernelOptions,
    private readonly onEvent: (e: KernelEvent) => void
  ) {}

  /** 进行中的解码数。 */
  get inFlight(): number {
    return this.outstanding;
  }

  get timings() {
    return { completed: this.completed, decodeMs: this.completed ? this.decodeTotalMs / this.completed : null,
      roundTripMs: this.completed ? this.roundTripTotalMs / this.completed : null, peakQueue: this.peakOutstanding };
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.loadFailed) return this.worker;
    try {
      // Vite/打包器静态分析要求 new URL 的 url 参数为字面量；
      // 资产版本（缓存击穿）改为运行时附加查询参数。
      const workerUrl = new URL('./wasm-kernel/kernel-worker.js', import.meta.url);
      workerUrl.searchParams.set('v', KERNEL_VERSION);
      const worker = new Worker(workerUrl);
      worker.onmessage = (e: MessageEvent<KernelEvent>) => {
        const msg = e.data;
        if (!msg) return;
        if (msg.ev === 'decode-done') {
          this.outstanding = Math.max(0, this.outstanding - 1);
          const started = this.sentAt.get(msg.seq);
          if (started !== undefined && msg.decodeMs !== undefined) {
            this.completed++;
            this.decodeTotalMs += msg.decodeMs;
            this.roundTripTotalMs += performance.now() - started;
          }
          this.sentAt.delete(msg.seq);
        }
        this.onEvent(msg);
      };
      worker.onerror = (e) => {
        const where = ` @${e.lineno ?? 0}:${e.colno ?? 0}`;
        log.error('kernel worker error', `${e.message || 'error'}${where}`);
        this.loadFailed = true;
        this.onEvent({ ev: 'load-error', message: `${e.message || 'worker error'}${where}` });
      };
      this.worker = worker;
      const base =
        this.opts.baseUrl ??
        new URL('./wasm-kernel/', import.meta.url).href;
      worker.postMessage({ cmd: 'load', baseUrl: base });
      return worker;
    } catch (err) {
      log.error('kernel worker spawn failed', err);
      this.loadFailed = true;
      return null;
    }
  }

  configure(codec: VideoCodec, width?: number, height?: number): boolean {
    const worker = this.ensureWorker();
    if (!worker) return false;
    worker.postMessage({ cmd: 'configure', codec, width, height });
    return true;
  }

  /** data 为规范 AnnexB 访问单元（会被 transfer，调用方不得复用）。 */
  decode(data: Uint8Array, seq: number): void {
    const worker = this.worker;
    if (!worker) return;
    this.outstanding += 1;
    this.sentAt.set(seq, performance.now());
    this.peakOutstanding = Math.max(this.peakOutstanding, this.outstanding);
    worker.postMessage({ cmd: 'decode', data: data.buffer, seq }, [data.buffer]);
  }

  /**
   * 帧缓冲回收：渲染完成后把 frame 事件的 yuv 缓冲寄回 worker 复用，
   * 消除每帧 ~1.4MB（720p）的分配 churn（GC 停顿会误触背压丢弃）。
   * 回收的 buffer 归 worker 所有，调用方不得再引用。
   */
  recycle(yuv: ArrayBuffer): void {
    this.worker?.postMessage({ cmd: 'recycle', yuv }, [yuv]);
  }

  destroy(): void {
    if (!this.worker) return;
    this.worker.postMessage({ cmd: 'destroy' });
    // 给内核一点时间释放上下文，再终止
    const worker = this.worker;
    this.worker = null;
    setTimeout(() => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    }, 250);
    this.outstanding = 0;
    this.sentAt.clear();
  }
}
