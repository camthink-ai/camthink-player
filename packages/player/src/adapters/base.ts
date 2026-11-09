/**
 * 适配器基础设施：NaluFramer（NALU 流 → 规范化 EncodedFrame）与格式工具。
 *
 * AU（访问单元）边界启发式：新 VCL NALU 到来且当前 AU 已含 VCL → 关闭当前 AU。
 * 参数集（SPS/PPS/VPS）会并入紧随其后的 AU；codec 未知前丢弃无法分类的 NALU
 * （首个 IDR 前的 P 帧本就不可解码）。
 */

import type { EncodedFrame, VideoCodec } from '../shared/types';
import {
  bytesEqual,
  isH264Vcl,
  isHevcRap,
  isHevcVcl,
  nalCodecHint,
  scanAnnexBNalus,
} from '../media/nalu';

export interface FramerTimestamp {
  pts90k?: number;
  dts90k?: number;
}

export interface FramerOptions {
  /**
   * 'stream'：chunk 可在任意位置切断 NALU（跨 chunk 拼接，默认）
   * 'message'：每次 push 的 chunk 为自包含完整 AU 集合（设备按帧发消息）
   */
  framing?: 'stream' | 'message';
  /** 缓冲增长上限（无起始码的垃圾数据保护），超出即重置 */
  maxBufferBytes?: number;
}

interface NaluRecord {
  /** 不含起始码的负载副本 */
  payload: Uint8Array;
  /** codec 语境下的 nal 类型 */
  type: number;
  vcl: boolean;
}

const START_CODE = new Uint8Array([0, 0, 0, 1]);

export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** 探测缓冲是否以 AnnexB 组织（前 maxScan 字节内出现起始码）。 */
export function looksLikeAnnexB(data: Uint8Array, maxScan = 4096): boolean {
  const n = Math.min(data.length, maxScan);
  for (let i = 0; i + 3 < n; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) return true;
  }
  return false;
}

/**
 * 多 NAL AVCC（4 字节大端长度前缀序列）→ AnnexB。结构不合法返回 null。
 */
export function avccToAnnexB(data: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let idx = 0;
  while (idx + 4 <= data.length) {
    const len =
      ((data[idx] << 24) | (data[idx + 1] << 16) | (data[idx + 2] << 8) | data[idx + 3]) >>> 0;
    idx += 4;
    if (len <= 0 || idx + len > data.length) return null;
    parts.push(START_CODE, data.subarray(idx, idx + len));
    idx += len;
  }
  if (idx !== data.length || parts.length === 0) return null;
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** 单 NAL AVCC（长度恰好等于剩余负载）→ AnnexB。 */
export function singleAvccToAnnexB(data: Uint8Array): Uint8Array | null {
  if (data.length < 5) return null;
  const len = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
  if (len <= 0 || len + 4 !== data.length) return null;
  return concatBytes(START_CODE, data.subarray(4));
}

export class NaluFramer {
  private buf: Uint8Array = new Uint8Array(0);
  private pendingAu: NaluRecord[] = [];
  private readonly framing: 'stream' | 'message';
  private readonly maxBufferBytes: number;
  private seq = 0;

  /** SPS 变更检测用：最近一次 SPS 负载。 */
  lastSps: Uint8Array | null = null;

  constructor(opts: FramerOptions = {}) {
    this.framing = opts.framing ?? 'stream';
    this.maxBufferBytes = opts.maxBufferBytes ?? 2 * 1024 * 1024;
  }

  private codecInternal: VideoCodec | null = null;

  get codec(): VideoCodec | null {
    return this.codecInternal;
  }

  reset(): void {
    this.buf = new Uint8Array(0);
    this.codecInternal = null;
    this.lastSps = null;
    this.pendingAu = [];
  }

  /**
   * 喂入一段字节流。message 模式下调用方应在每次 push 后调用 endMessage()。
   * 返回本次完整产出的帧。
   */
  push(chunk: Uint8Array, ts?: FramerTimestamp): EncodedFrame[] {
    this.buf = concatBytes(this.buf, chunk);
    if (this.buf.length > this.maxBufferBytes) {
      this.buf = new Uint8Array(0);
      this.pendingAu = [];
      return [];
    }
    const scanned = scanAnnexBNalus(this.buf);
    // Preserve a possible start code split across transport messages.
    let keepFrom = scanned.length === 0 ? Math.max(0, this.buf.length - 3) : this.buf.length;
    for (const n of scanned) {
      if (n.partial) {
        keepFrom = n.start;
        break;
      }
    }
    const frames: EncodedFrame[] = [];
    for (const n of scanned) {
      if (n.partial) continue;
      this.feedNalu(n, frames, ts);
      // 关闭的 AU 记录持有旧缓冲的视图（旧缓冲仍被引用，GC 安全），
      // 无需回退 keepFrom——回退会让 endMessage 重复喂数据
    }
    this.buf = keepFrom < this.buf.length ? this.buf.slice(keepFrom) : new Uint8Array(0);
    return frames;
  }

  /** message 模式：当前消息结束，尾部疑似截断的 NALU 按完整处理并冲刷 AU。 */
  endMessage(ts?: FramerTimestamp): EncodedFrame[] {
    const frames: EncodedFrame[] = [];
    const scanned = scanAnnexBNalus(this.buf);
    for (const n of scanned) {
      this.feedNalu(n, frames, ts);
    }
    this.buf = new Uint8Array(0);
    const last = this.emitPending(ts);
    if (last) frames.push(last);
    return frames;
  }

  /** 流结束：冲刷一切。 */
  flush(ts?: FramerTimestamp): EncodedFrame[] {
    return this.endMessage(ts);
  }

  private feedNalu(
    n: { header: number; rawHeader: number; payloadLen: number },
    frames: EncodedFrame[],
    ts?: FramerTimestamp
  ): boolean {
    if (n.payloadLen <= 0) return false;
    if (this.codecInternal === null) {
      const hint = nalCodecHint(n.rawHeader);
      if (!hint) return false; // codec 未知且无法判定 → 丢弃（等参数集）
      this.codecInternal = hint;
    }
    const codec = this.codecInternal;
    const type = codec === 'h264' ? n.rawHeader & 0x1f : (n.rawHeader >> 1) & 0x3f;
    const vcl = codec === 'h264' ? isH264Vcl(type) : isHevcVcl(type);

    let closedAu = false;
    if (vcl && this.pendingAu.some((r) => r.vcl)) {
      const frame = this.emitPending(ts);
      if (frame) frames.push(frame);
      closedAu = true;
    }
    this.pendingAu.push({
      payload: this.buf.subarray(n.header, n.header + n.payloadLen),
      type,
      vcl,
    });
    return closedAu;
  }

  private emitPending(ts?: FramerTimestamp): EncodedFrame | null {
    if (this.pendingAu.length === 0 || this.codec === null) return null;
    const records = this.pendingAu;
    this.pendingAu = [];

    let total = 0;
    for (const r of records) total += 4 + r.payload.length;
    const data = new Uint8Array(total);
    const nalus: EncodedFrame['nalus'] = [];
    let off = 0;
    let keyframe = false;
    for (const r of records) {
      data.set(START_CODE, off);
      data.set(r.payload, off + 4);
      nalus.push({ offset: off, size: 4 + r.payload.length, type: r.type });
      if (r.vcl) {
        if (this.codec === 'h264' ? r.type === 5 : isHevcRap(r.type)) keyframe = true;
      }
      off += 4 + r.payload.length;
    }
    // SPS 记录（供 pipeline 做 SPS 变更检测）
    const spsType = this.codec === 'h264' ? 7 : 33;
    for (let i = 0; i < records.length; i++) {
      if (records[i].type === spsType) {
        const payload = data.subarray(nalus[i].offset + 4, nalus[i].offset + nalus[i].size);
        if (!this.lastSps || !bytesEqual(this.lastSps, payload)) this.lastSps = payload.slice();
      }
    }
    return {
      codec: this.codec,
      data,
      nalus,
      keyframe,
      pts90k: ts?.pts90k,
      dts90k: ts?.dts90k,
      seq: this.seq++,
    };
  }
}

/** 任意负载 → AnnexB 归一化（AnnexB / 单 NAL AVCC / 多 NAL AVCC 三态尝试）。 */
export function normalizeToAnnexB(payload: Uint8Array): Uint8Array {
  // A length prefix can itself contain 00 00 01. Validate the complete
  // length-prefixed sequence before looking for Annex B start codes.
  const multi = avccToAnnexB(payload);
  if (multi) return multi;
  if (looksLikeAnnexB(payload)) return payload;
  return payload; // 无法识别时原样交给 framer（其垃圾缓冲保护会兜底）
}
