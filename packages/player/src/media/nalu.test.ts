import { describe, expect, it } from 'vitest';
import {
  frameToAvcc,
  isSingleAvccNalu,
  nalCodecHint,
  scanAnnexBNalus,
} from './nalu';
import { concatAll, h264Nal, SC4 } from '../testing/nal-fixtures';
import type { EncodedFrame } from '../shared/types';

describe('scanAnnexBNalus', () => {
  it('识别 4 字节与 3 字节起始码', () => {
    const data = concatAll(
      h264Nal(7, [1, 2]),
      new Uint8Array([0, 0, 1, 0x68, 9]) // 3-byte start code PPS
    );
    const nalus = scanAnnexBNalus(data);
    expect(nalus).toHaveLength(2);
    expect(nalus[0].codeLen).toBe(4);
    expect(nalus[0].rawHeader).toBe(0x67);
    expect(nalus[0].partial).toBe(false);
    expect(nalus[1].codeLen).toBe(3);
    expect(nalus[1].rawHeader).toBe(0x68);
    expect(nalus[1].partial).toBe(true); // no following start code to delimit it
  });

  it('下一起始码前的前导零不计入上一条负载', () => {
    const data = new Uint8Array([...SC4, 0x67, 1, 0, 0, 0, ...SC4, 0x68, 2]);
    const nalus = scanAnnexBNalus(data);
    expect(nalus).toHaveLength(2);
    // payloadLen semantics: includes the NALU header byte ([0x67, 0x01]); the 3 leading zeros belong to the start code
    expect(nalus[0].payloadLen).toBe(2);
    expect(nalus[1].payloadLen).toBe(2); // the last NALU is undelimited, counted up to the buffer end
  });

  it('无起始码返回空', () => {
    expect(scanAnnexBNalus(new Uint8Array([1, 2, 3, 4, 5]))).toHaveLength(0);
  });
});

describe('nalCodecHint', () => {
  it('SPS/PPS/VPS 按 NAL 类型语义判定（兼容 ref_idc 变体）', () => {
    expect(nalCodecHint(0x67)).toBe('h264'); // h264 SPS ref_idc=3
    expect(nalCodecHint(0x68)).toBe('h264'); // h264 PPS ref_idc=3
    expect(nalCodecHint(0x27)).toBe('h264'); // real-device SPS ref_idc=1 (WSFS protocol)
    expect(nalCodecHint(0x28)).toBe('h264'); // real-device PPS ref_idc=1
    expect(nalCodecHint(0x40)).toBe('h265'); // VPS (type 32)
    expect(nalCodecHint(0x42)).toBe('h265'); // SPS (type 33)
    expect(nalCodecHint(0x44)).toBe('h265'); // PPS (type 34)
    expect(nalCodecHint(0x65)).toBeNull(); // h264 IDR: ambiguous, left to continuity
    expect(nalCodecHint(0x26)).toBeNull(); // h265 IDR_W_RADL: same
    expect(nalCodecHint(0x8c)).toBeNull(); // forbidden bit set: invalid
  });
});

describe('isSingleAvccNalu', () => {
  it('长度字段恰等于剩余负载', () => {
    expect(isSingleAvccNalu(new Uint8Array([0, 0, 0, 3, 0x67, 1, 2]))).toBe(true);
    expect(isSingleAvccNalu(new Uint8Array([0, 0, 0, 5, 0x67, 1, 2]))).toBe(false);
  });
});

describe('frameToAvcc', () => {
  it('按索引转换并支持过滤', () => {
    const sps = h264Nal(7, [1]);
    const idr = h264Nal(5, [2, 3]);
    const data = concatAll(sps, idr);
    const frame: EncodedFrame = {
      codec: 'h264',
      data,
      nalus: [
        { offset: 0, size: sps.length, type: 7 },
        { offset: sps.length, size: idr.length, type: 5 },
      ],
      keyframe: true,
      seq: 0,
    };
    const all = frameToAvcc(frame);
    expect(all).toHaveLength(4 + 2 + 4 + 3); // two length prefixes + payloads
    expect(all[4]).toBe(0x67); // SPS header
    expect(all[4 + 2 + 4]).toBe(0x65); // IDR header

    const noSps = frameToAvcc(frame, (t) => t !== 7);
    expect(noSps).toHaveLength(4 + 3);
    expect(noSps[4]).toBe(0x65);
  });
});
