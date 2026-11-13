/**
 * PCM audio channel: receive raw S16LE over WebSocket and play it in an inline
 * AudioWorklet. Configure source.audio to enable it, or set enabled to false.
 */

import { PcmRing } from './pcm-ring';
import { ReconnectController, DEFAULT_RECONNECT_POLICY } from '../transport/reconnect';
import { createLogger } from '../shared/log';

const log = createLogger('audio');

export interface PcmAudioOptions {
  url: string;
  sampleRate?: number;
  channels?: number;
  /** Prebuffer duration in milliseconds for startup and underruns. */
  prebufferMs?: number;
  reconnect?: Partial<typeof DEFAULT_RECONNECT_POLICY>;
}

const WORKLET_SRC = `
class CKPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.frames = 0;
    this.prebufferFrames = 48000 * 0.3;
    this.underruns = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'config') this.prebufferFrames = m.prebufferFrames;
      else if (m.chunk) {
        this.queue.push(new Float32Array(m.chunk));
        this.frames += m.chunk.length;
        while (this.frames > 48000 * 1.2 && this.queue.length > 1) {
          const c = this.queue.shift();
          this.frames -= c.length;
        }
      }
    };
    this.port.postMessage({ ev: 'ready' });
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (this.frames < this.prebufferFrames) {
      out.fill(0);
      return true; // Prebuffering.
    }
    let off = 0;
    while (off < out.length && this.queue.length > 0) {
      const c = this.queue[0];
      const take = Math.min(c.length, out.length - off);
      out.set(c.subarray(0, take), off);
      if (take === c.length) this.queue.shift();
      else this.queue[0] = c.subarray(take);
      this.frames -= take;
      off += take;
    }
    if (off < out.length) {
      out.fill(0, off);
      this.underruns += 1;
    }
    return true;
  }
}
registerProcessor('ck-pcm', CKPcmProcessor);
`;

export class PcmAudioChannel {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private ring = new PcmRing(48000);
  private reconnect = new ReconnectController(DEFAULT_RECONNECT_POLICY);
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private readonly sampleRate: number;
  private readonly prebufferMs: number;

  constructor(private readonly opts: PcmAudioOptions) {
    this.sampleRate = opts.sampleRate ?? 48000;
    this.prebufferMs = opts.prebufferMs ?? 300;
    this.ring = new PcmRing(this.sampleRate);
  }

  async start(): Promise<void> {
    if (this.closed) return;
    const Ctx = window.AudioContext;
    this.ctx = new Ctx({ sampleRate: this.sampleRate });
    const blobUrl = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
    await this.ctx.audioWorklet.addModule(blobUrl);
    URL.revokeObjectURL(blobUrl);
    this.node = new AudioWorkletNode(this.ctx, 'ck-pcm', { outputChannelCount: [1] });
    this.node.port.postMessage({
      cmd: 'config',
      prebufferFrames: Math.round((this.sampleRate * this.prebufferMs) / 1000),
    });
    this.node.connect(this.ctx.destination);
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => undefined);
    this.connect();
    // 主线程泵：环缓冲 → worklet（限幅防 worklet 内积压）
    this.timer = setInterval(() => this.pump(), 100);
  }

  private connect(): void {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.opts.url);
    } catch (err) {
      log.warn('ws failed', err);
      return;
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => this.reconnect.onOpen();
    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const int16 = new Int16Array(ev.data);
      this.ring.push(PcmRing.toFloat(int16));
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws || this.closed) return;
      this.ws = null;
      const d = this.reconnect.onClose(ev.code, ev.reason);
      if (d.action === 'reconnect') {
        setTimeout(() => this.connect(), d.delayMs);
      }
    };
    ws.onerror = () => undefined;
  }

  private pump(): void {
    if (!this.node || this.closed) return;
    // worklet 端自带预缓冲与上限，主线程按到达顺序转发即可
    while (this.ring.bufferedFrames > 0) {
      const chunk = this.ring.pull(this.ring.bufferedFrames)!;
      this.node.port.postMessage({ chunk }, [chunk.buffer]);
    }
  }

  /** Current buffered duration in milliseconds for A/V synchronization. */
  get bufferedMs(): number {
    return this.ring.bufferedMs;
  }

  /** Whether the audio master clock is running and producing output. */
  get active(): boolean {
    return !!this.node && !this.closed;
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.node?.disconnect();
    this.node = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
