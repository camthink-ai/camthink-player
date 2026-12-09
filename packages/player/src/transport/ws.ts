/**
 * Transport facade: built-in adapters run in a Worker (receiving + parsing
 * the stream stays off the main thread); custom adapter factories or an
 * unavailable Worker fall back to the main-thread driver.
 */

import type {
  AdapterRef,
  EncodedFrame,
  ReconnectPolicy,
  SourceAdapter,
  TransportStatus,
  WorkerCommand,
  WorkerEvent,
} from '../shared/types';
import type { Unsubscribe } from '../shared/events';
import { createBuiltinAdapter, isBuiltinAdapter } from '../adapters/registry';
import { createLogger } from '../shared/log';
import { WsDriver } from './driver';

const log = createLogger('transport');

type StatusHandler = (s: TransportStatus) => void;
type FrameHandler = (f: EncodedFrame) => void;

export interface WsTransportOptions {
  reconnect?: Partial<ReconnectPolicy>;
}

export class WsTransport {
  private worker: Worker | null = null;

  private driver: WsDriver | null = null;

  private workerTimer: ReturnType<typeof setTimeout> | null = null;

  private statusHandlers = new Set<StatusHandler>();

  private frameHandlers = new Set<FrameHandler>();

  private stats = { bytes: 0, messages: 0 };

  private destroyed = false;

  onFrame(cb: FrameHandler): Unsubscribe {
    this.frameHandlers.add(cb);
    return () => this.frameHandlers.delete(cb);
  }

  onStatus(cb: StatusHandler): Unsubscribe {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  getStats(): { bytes: number; messages: number } {
    return { ...this.stats };
  }

  /** Resolve an AdapterRef → built-in descriptor (Worker-compatible) or custom factory. */
  private static resolveAdapter(ref: AdapterRef): { descriptor: AdapterDescriptorLike } | { factory: () => Promise<SourceAdapter> } {
    if (typeof ref === 'string') return { descriptor: { name: ref, options: undefined } };
    if (typeof ref === 'function') {
 return { factory: async () => {
      const mod = await ref();
      return 'default' in mod ? mod.default : mod;
    } };
}
    return { descriptor: { name: ref.name, options: ref.options } };
  }

  open(url: string, ref: AdapterRef = 'auto', opts: WsTransportOptions = {}): void {
    if (this.destroyed) return;
    const resolved = WsTransport.resolveAdapter(ref);
    const descriptor = 'descriptor' in resolved ? resolved.descriptor : null;
    const canWorker =      descriptor !== null && isBuiltinAdapter(descriptor.name) && typeof Worker !== 'undefined';

    if (canWorker && descriptor) {
      try {
        this.startWorker(url, descriptor, opts);
        return;
      } catch (err) {
        this.stopWorker();
        log.warn('worker spawn failed, fallback to main thread', err);
      }
    }
    this.startMain(url, resolved, opts);
  }

  private emitStatus(s: TransportStatus): void {
    for (const h of [...this.statusHandlers]) h(s);
  }

  private emitFrame(f: EncodedFrame): void {
    for (const h of [...this.frameHandlers]) h(f);
  }

  private startWorker(url: string, descriptor: AdapterDescriptorLike, opts: WsTransportOptions): void {
    const worker = new Worker(new URL('./ws-worker.js', import.meta.url), { type: 'module' });
    this.worker = worker;
    const fallback = () => {
      if (this.worker !== worker || this.destroyed) return;
      this.stopWorker();
      this.startMain(url, { descriptor }, opts);
    };
    // Some browsers can create a module worker without ever completing its
    // module load or WebSocket handshake. Retry once on the main thread.
    this.workerTimer = setTimeout(fallback, 10000);
    worker.onmessage = (e: MessageEvent<WorkerEvent>) => {
      if (this.worker !== worker) return;
      const msg = e.data;
      if (!msg) return;
      if (msg.ev === 'status') {
        if (msg.status.status === 'configuration-error') {
          this.stopWorker();
          this.emitStatus(msg.status);
          return;
        }
        if (msg.status.status === 'open') {
          if (this.workerTimer !== null) clearTimeout(this.workerTimer);
          this.workerTimer = null;
        }
        if (msg.status.status === 'error' && this.workerTimer !== null) {
          fallback();
          return;
        }
        this.emitStatus(msg.status);
      } else if (msg.ev === 'frame') {
        this.emitFrame(msg.frame);
      } else if (msg.ev === 'stats') {
        this.stats = { bytes: msg.bytes, messages: msg.messages };
      }
    };
    worker.onerror = (err) => {
      log.warn('worker crashed, fallback to main thread', err.message || err);
      fallback();
    };
    const cmd: WorkerCommand = {
      cmd: 'connect',
      url,
      adapter: { name: descriptor.name, options: descriptor.options },
      reconnect: opts.reconnect,
    };
    worker.postMessage(cmd);
  }

  private stopWorker(): void {
    if (this.workerTimer !== null) clearTimeout(this.workerTimer);
    this.workerTimer = null;
    if (!this.worker) return;
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
    this.worker = null;
  }

  private async startMain(
    url: string,
    resolved: { descriptor: AdapterDescriptorLike } | { factory: () => Promise<SourceAdapter> },
    opts: WsTransportOptions
  ): Promise<void> {
    let adapter: SourceAdapter;
    try {
      if ('factory' in resolved) {
        adapter = await resolved.factory();
      } else {
        const builtin = createBuiltinAdapter(resolved.descriptor);
        if (!builtin) throw new Error(`unknown adapter: ${resolved.descriptor.name}`);
        adapter = builtin;
      }
    } catch (err) {
      if (!this.destroyed) this.emitStatus({ status: 'configuration-error', message: `adapter: ${String(err)}` });
      return;
    }
    if (this.destroyed) return;
    const driver = new WsDriver(
      adapter,
      {
        status: (s) => this.emitStatus(s),
        frame: (f) => this.emitFrame(f),
      },
      opts.reconnect
    );
    this.driver = driver;
    driver.start(url);
    const timer = setInterval(() => {
      if (this.driver !== driver || this.destroyed) {
        clearInterval(timer);
        return;
      }
      this.stats = driver.getStats();
    }, 1000);
  }

  close(): void {
    if (this.workerTimer !== null) clearTimeout(this.workerTimer);
    this.workerTimer = null;
    if (this.worker) {
      this.worker.postMessage({ cmd: 'disconnect' } satisfies WorkerCommand);
      // Give the worker a moment to shut down gracefully, then terminate it
      setTimeout(() => this.stopWorker(), 250);
    }
    this.driver?.stop();
    this.driver = null;
  }

  destroy(): void {
    this.destroyed = true;
    this.close();
    this.statusHandlers.clear();
    this.frameHandlers.clear();
  }
}

interface AdapterDescriptorLike {
  name: string;
  options?: Record<string, unknown>;
}
