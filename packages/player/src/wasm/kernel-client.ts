/**
 * WASM kernel client: classic Worker lifecycle + message protocol + backpressure accounting.
 */

import type { VideoCodec } from '../shared/types';
import { createLogger } from '../shared/log';

const log = createLogger('wasm');

/** Asset version (keep in sync with ASSET_VER in kernel-worker.js; upgrading busts the cache) */
const KERNEL_VERSION = '1.3.1';

export type KernelEvent =
  | { ev: 'loaded' }
  | { ev: 'configured'; codec: VideoCodec; threads?: number }
  | { ev: 'frame'; seq: number; width: number; height: number; yuv: ArrayBuffer; pts90k?: number }
  | { ev: 'decode-done'; seq: number; decodeMs?: number }
  | { ev: 'decode-error'; seq: number; ret: number }
  | { ev: 'error'; code: string; detail?: unknown }
  | { ev: 'load-error'; message: string }
  | { ev: 'log'; line: string };

export interface WasmKernelOptions {
  /** Base URL of kernel assets (ending in /); defaults to the bundled dist/wasm-kernel/ directory. */
  baseUrl?: string;
  /**
   * Decoder threads: 0 selects the single-threaded kernel; values above 1 use the multithreaded
   * kernel when cross-origin isolation and SharedArrayBuffer are available.
   * By default, isolated environments select 2–4 threads based on logical cores; others use 0.
   */
  threads?: number;
}

/** Thread-count cap for the multi-threaded kernel (safety margin over the worker-side PTHREAD_POOL_SIZE=6) */
const MAX_THREADS = 4;

function autoThreads(): number {
  try {
    if (typeof SharedArrayBuffer === 'undefined') return 0;
    if (typeof crossOriginIsolated !== 'undefined' && !crossOriginIsolated) return 0;
    const cores = navigator.hardwareConcurrency || 4;
    return Math.max(2, Math.min(MAX_THREADS, cores - 1));
  } catch {
    return 0;
  }
}

export class WasmKernelClient {
  private worker: Worker | null = null;

  /** Number of dispatched but unfinished decode requests (basis for backpressure drops) */
  private outstanding = 0;

  private sentAt = new Map<number, number>();

  private completed = 0;

  private decodeTotalMs = 0;

  private roundTripTotalMs = 0;

  private readonly recentDecodeMs: number[] = [];

  private actualThreads: number | null = null;

  private peakOutstanding = 0;

  private loadFailed = false;

  /** Thread count requested by the most recent configure (0 = single-threaded) */
  private threads = 0;

  constructor(
    private readonly opts: WasmKernelOptions,
    private readonly onEvent: (e: KernelEvent) => void
  ) {}

  /** Number of in-flight decodes. */
  get inFlight(): number {
    return this.outstanding;
  }

  /** Thread count requested by the most recent configure (0 = single-threaded kernel). */
  get configuredThreads(): number {
    return this.threads;
  }

  get timings() {
    const sorted = [...this.recentDecodeMs].sort((a, b) => a - b);
    return {
      completed: this.completed,
      decodeMs: this.completed ? this.decodeTotalMs / this.completed : null,
      roundTripMs: this.completed ? this.roundTripTotalMs / this.completed : null,
      peakQueue: this.peakOutstanding,
      recentDecodeMs: sorted.length ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length : null,
      recentDecodeP95Ms: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
      threads: this.actualThreads,
    };
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.loadFailed) return this.worker;
    try {
      // Vite/bundler static analysis requires the new URL argument to be a literal;
      // the asset version (cache busting) is attached as a query parameter at runtime instead.
      const workerUrl = new URL('./wasm-kernel/kernel-worker.js', import.meta.url);
      workerUrl.searchParams.set('v', KERNEL_VERSION);
      const assetBase = this.opts.baseUrl === undefined ? null : new URL(this.opts.baseUrl, workerUrl);
      const assets = {
        singleScript: (assetBase ? new URL('decoder.js', assetBase) : new URL('./wasm-kernel/decoder.js', import.meta.url)).href,
        singleWasm: (assetBase ? new URL('decoder.wasm', assetBase) : new URL('./wasm-kernel/decoder.wasm', import.meta.url)).href,
        multiScript: (assetBase ? new URL('decoder-mt.js', assetBase) : new URL('./wasm-kernel/decoder-mt.js', import.meta.url)).href,
        multiWasm: (assetBase ? new URL('decoder-mt.wasm', assetBase) : new URL('./wasm-kernel/decoder-mt.wasm', import.meta.url)).href,
      };
      // Emscripten starts its pthreads with the same worker URL, without the load message.
      workerUrl.searchParams.set('mtGlue', assets.multiScript);
      const worker = new Worker(workerUrl);
      worker.onmessage = (e: MessageEvent<KernelEvent>) => {
        const msg = e.data;
        if (!msg) return;
        if (msg.ev === 'configured') this.actualThreads = msg.threads ?? 0;
        if (msg.ev === 'decode-done') {
          this.outstanding = Math.max(0, this.outstanding - 1);
          const started = this.sentAt.get(msg.seq);
          if (started !== undefined && msg.decodeMs !== undefined) {
            this.completed++;
            this.decodeTotalMs += msg.decodeMs;
            this.recentDecodeMs.push(msg.decodeMs);
            if (this.recentDecodeMs.length > 60) this.recentDecodeMs.shift();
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
      worker.postMessage({ cmd: 'load', assets });
      return worker;
    } catch (err) {
      log.error('kernel worker spawn failed', err);
      this.loadFailed = true;
      return null;
    }
  }

  configure(codec: VideoCodec, width?: number, height?: number, threads?: number): boolean {
    const worker = this.ensureWorker();
    if (!worker) return false;
    const clamp = (n: number) => Math.max(0, Math.min(MAX_THREADS, n));
    const wanted = threads !== undefined
      ? clamp(threads)
      : this.opts.threads !== undefined ? clamp(this.opts.threads) : autoThreads();
    this.threads = wanted;
    worker.postMessage({ cmd: 'configure', codec, width, height, threads: wanted });
    return true;
  }

  /** data must be a canonical Annex B access unit (it gets transferred; the caller must not reuse it). */
  decode(data: Uint8Array, seq: number, pts90k?: number): void {
    const { worker } = this;
    if (!worker) return;
    this.outstanding += 1;
    this.sentAt.set(seq, performance.now());
    this.peakOutstanding = Math.max(this.peakOutstanding, this.outstanding);
    worker.postMessage({ cmd: 'decode', data: data.buffer, seq, pts90k }, [data.buffer]);
  }

  /**
   * Frame buffer recycling: after rendering, ship the yuv buffer from the frame event back to the worker for reuse,
   * eliminating the ~1.4MB-per-frame (720p) allocation churn (GC pauses can falsely trigger backpressure drops).
   * The recycled buffer becomes worker-owned; the caller must not reference it again.
   */
  recycle(yuv: ArrayBuffer): void {
    this.worker?.postMessage({ cmd: 'recycle', yuv }, [yuv]);
  }

  destroy(): void {
    if (!this.worker) return;
    this.worker.postMessage({ cmd: 'destroy' });
    // give the kernel a moment to release its context before terminating
    const { worker } = this;
    this.worker = null;
    worker.onmessage = null;
    worker.onerror = null;
    setTimeout(() => worker.terminate(), 250);
    this.outstanding = 0;
    this.sentAt.clear();
  }
}
