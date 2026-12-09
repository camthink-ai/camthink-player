/**
 * Talkback: capture microphone audio with Web Audio and send raw S16LE over WebSocket.
 */

import { createLogger } from '../shared/log';

const log = createLogger('talk');

export interface TalkOptions {
  url: string;
  sampleRate?: number;
  /** Outgoing chunk duration in milliseconds. */
  chunkMs?: number;
}

const TALK_WORKLET = `
class CTTalkProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.framesPerChunk = processorOptions.framesPerChunk;
    this.chunk = new Float32Array(this.framesPerChunk);
    this.filled = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      const count = Math.min(input.length - offset, this.framesPerChunk - this.filled);
      this.chunk.set(input.subarray(offset, offset + count), this.filled);
      this.filled += count;
      offset += count;
      if (this.filled === this.framesPerChunk) {
        this.port.postMessage({ chunk: this.chunk }, [this.chunk.buffer]);
        this.chunk = new Float32Array(this.framesPerChunk);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('ct-talk', CTTalkProcessor);
`;

export class AudioTalker {
  private ws: WebSocket | null = null;

  private ctx: AudioContext | null = null;

  private stream: MediaStream | null = null;

  private node: AudioWorkletNode | null = null;

  private controller: AbortController | null = null;

  private sentBytes = 0;

  async start(opts: TalkOptions): Promise<void> {
    this.stop();
    const chunkMs = opts.chunkMs ?? 100;
    if (!Number.isFinite(chunkMs) || chunkMs <= 0) throw new RangeError('chunkMs must be positive and finite');
    const sampleRate = opts.sampleRate ?? 48000;
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (signal.aborted) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      const ctx = new AudioContext({ sampleRate });
      this.ctx = ctx;
      const framesPerChunk = Math.max(1, Math.round((ctx.sampleRate * chunkMs) / 1000));
      if (!Number.isSafeInteger(framesPerChunk)) throw new RangeError('invalid audio chunk size');
      const blobUrl = URL.createObjectURL(new Blob([TALK_WORKLET], { type: 'application/javascript' }));
      try {
        await ctx.audioWorklet.addModule(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      if (signal.aborted) return;

      const ws = new WebSocket(opts.url);
      this.ws = ws;
      await new Promise<void>((resolve, reject) => {
        const rejectConnection = () => reject(new Error('talk ws failed'));
        ws.addEventListener('open', () => resolve(), { once: true, signal });
        ws.addEventListener('error', rejectConnection, { once: true, signal });
        ws.addEventListener('close', rejectConnection, { once: true, signal });
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      if (signal.aborted) return;
      ws.addEventListener('close', () => this.stop(), { once: true, signal });

      const node = new AudioWorkletNode(ctx, 'ct-talk', { processorOptions: { framesPerChunk } });
      this.node = node;
      node.port.onmessage = ({ data }) => {
        if (signal.aborted || ws.readyState !== WebSocket.OPEN || !data?.chunk) return;
        const samples = data.chunk as Float32Array;
        const pcm = new DataView(new ArrayBuffer(samples.length * 2));
        for (let i = 0; i < samples.length; i++) {
          const sample = Math.max(-1, Math.min(1, samples[i]));
          pcm.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        }
        ws.send(pcm.buffer);
        this.sentBytes += pcm.byteLength;
      };
      ctx.createMediaStreamSource(stream).connect(node);
      // The worklet emits silence on its audio output while sending PCM through its port.
      node.connect(ctx.destination);
      if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
      if (!signal.aborted) log.info(`talk started → ${opts.url}`);
    } catch (err) {
      if (signal.aborted) return;
      this.stop();
      throw err;
    }
  }

  stop(): void {
    this.controller?.abort();
    this.controller = null;
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  get sent(): number {
    return this.sentBytes;
  }
}
