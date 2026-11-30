/**
 * NALU utilities: scanning, codec sniffing, keyframe detection, AnnexB↔AVCC conversion.
 * The start code is scanned only here in the whole library (P1: parse once, reuse everywhere).
 */

import type { EncodedFrame, VideoCodec } from '../shared/types';

export const H264_NAL_TYPE = {
  SLICE: 1,
  IDR: 5,
  SEI: 6,
  SPS: 7,
  PPS: 8,
  AUD: 9,
} as const;

export const HEVC_NAL_TYPE = {
  VPS: 32,
  SPS: 33,
  PPS: 34,
  IDR_W_RADL: 19,
  IDR_N_LP: 20,
} as const;

/** All HEVC IRAP NALUs (BLA/IDR/CRA, 16..23) are treated as random access points. */
export function isHevcRap(type: number): boolean {
  return type >= 16 && type <= 23;
}

export function isH264Vcl(type: number): boolean {
  return type >= 1 && type <= 5;
}

export function isHevcVcl(type: number): boolean {
  return (type >= 0 && type <= 9) || (type >= 16 && type <= 21);
}

/** Scan result: location info for one NALU (handles both 3/4-byte start codes). */
export interface ScannedNalu {
  /** Offset of the first byte of the start code */
  start: number;
  /** Start code length (3 or 4) */
  codeLen: number;
  /** Offset of the NALU header byte (excluding the start code) */
  header: number;
  /** Payload length up to the next start code (or the end of the buffer) */
  payloadLen: number;
  /** h264: header&0x1f; must be interpreted in codec context */
  rawHeader: number;
  /** Whether the NALU is fully received as of the buffer tail (true = truncated) */
  partial: boolean;
}

function findStartCode(data: Uint8Array, from: number): { pos: number; codeLen: number } | null {
  for (let i = from; i + 3 <= data.length; i++) {
    // Check the 4-byte form first: 00 00 00 01 would be falsely reported at i+1 by the 3-byte check
    if (i + 4 <= data.length && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1) {
      return { pos: i, codeLen: 4 };
    }
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      return { pos: i, codeLen: 3 };
    }
  }
  return null;
}

/**
 * Scan all NALUs in an AnnexB buffer (handles both 3/4-byte start codes).
 * If the last NALU has no following start code to delimit it, partial=true is set
 * (it may have been truncated in transit); the caller decides whether to keep it for
 * concatenation or treat it as complete.
 */
export function scanAnnexBNalus(data: Uint8Array): ScannedNalu[] {
  const out: ScannedNalu[] = [];
  let cur = findStartCode(data, 0);
  while (cur) {
    const header = cur.pos + cur.codeLen;
    const next = findStartCode(data, header);
    let end = data.length;
    let partial = true;
    if (next) {
      end = next.pos;
      // Trailing zeros before a start code belong to the start code prefix (a valid RBSP never ends with 00 00)
      while (end > header && data[end - 1] === 0) end--;
      partial = false;
    }
    out.push({
      start: cur.pos,
      codeLen: cur.codeLen,
      header,
      payloadLen: Math.max(0, end - header),
      rawHeader: data[header] ?? 0,
      partial,
    });
    cur = next;
  }
  return out;
}

/**
 * Codec hint from a single NALU header (ported from the base project's sniffCodecIfUnknown).
 * SPS/PPS/VPS byte signatures are unambiguous; slice NALUs are ambiguous, so null is
 * returned and the upper layer keeps the known state.
 */
export function nalCodecHint(rawHeader: number): VideoCodec | null {
  if (rawHeader & 0x80) return null; // forbidden_zero_bit must be 0
  const h264t = rawHeader & 0x1f;
  const h264Ref = (rawHeader >> 5) & 0x3;
  const hevcT = (rawHeader >> 1) & 0x3f;
  // h264 parameter sets: type 7/8 with ref_idc>0. The header byte is not necessarily
  // 0x67/0x68 -- observed devices (WSFS protocol) send 0x27/0x28 (ref_idc=1), so this
  // must be judged by the type semantics. The low 5 bits of h265 parameter-set header
  // bytes 0x40/0x42/0x44 are 0/2/4, which do not collide with types 7/8.
  if (h264Ref > 0 && (h264t === 7 || h264t === 8)) return 'h264';
  if (hevcT >= 32 && hevcT <= 34) {
    // The 6-bit aligned signature beats the 5-bit ambiguity (h265 parameter sets are checked first)
    if (rawHeader === 0x40 || rawHeader === 0x42 || rawHeader === 0x44) return 'h265';
    if (h264t >= 1 && h264t <= 5) return null; // slice: ambiguous, defer to continuity
    if (h264t === 0) return 'h265';
  }
  return null;
}

/**
 * Single-NAL AVCC detection: the big-endian length in the first 4 bytes exactly equals
 * the remaining payload (the same protocol convention as the base project).
 */
export function isSingleAvccNalu(data: Uint8Array): boolean {
  if (data.length < 5) return false;
  const first =
    ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
  return first > 0 && first + 4 === data.length;
}

/** AnnexB frame → AVCC byte stream (4-byte length prefixes). Uses the nalus index; no rescanning. */
export function frameToAvcc(frame: EncodedFrame, filter?: (type: number) => boolean): Uint8Array {
  const selected: number[] = [];
  let total = 0;
  for (let i = 0; i < frame.nalus.length; i++) {
    const n = frame.nalus[i];
    const payloadLen = n.size - 4;
    if (payloadLen <= 0) continue;
    if (filter && !filter(n.type)) continue;
    selected.push(i);
    total += 4 + payloadLen;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const i of selected) {
    const n = frame.nalus[i];
    const payloadLen = n.size - 4;
    out[off] = (payloadLen >>> 24) & 0xff;
    out[off + 1] = (payloadLen >>> 16) & 0xff;
    out[off + 2] = (payloadLen >>> 8) & 0xff;
    out[off + 3] = payloadLen & 0xff;
    out.set(frame.data.subarray(n.offset + 4, n.offset + 4 + payloadLen), off + 4);
    off += 4 + payloadLen;
  }
  return out;
}

/** Return a copy of the payload (excluding the start code) of the i-th NALU. */
export function naluPayload(frame: EncodedFrame, i: number): Uint8Array {
  const n = frame.nalus[i];
  if (!n) return new Uint8Array(0);
  return new Uint8Array(frame.data.subarray(n.offset + 4, n.offset + n.size));
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
