import { describe, expect, it } from 'vitest';
import { H264Muxer, buildAvcConfigurationRecord } from './h264-muxer';
import { HevcMuxer, parseHevcSpsPtl, parseHevcSpsResolution } from './hevc-muxer';
import { parseH264SpsCodedSize, h264CodecString } from '../sps-h264';

// ---- bitstream builder (constructs controllable SPS test vectors) ----

class BitWriter {
  private bits: number[] = [];

  bit(v: number): this {
    this.bits.push(v & 1);
    return this;
  }

  bitsN(v: number, n: number): this {
    for (let i = n - 1; i >= 0; i--) this.bits.push((v >>> i) & 1);
    return this;
  }

  ue(v: number): this {
    const codeNum = v + 1;
    const n = 32 - Math.clz32(codeNum);
    return this.bitsN(0, n - 1).bitsN(codeNum, n);
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((b, i) => {
      if (b) out[i >> 3] |= 1 << (7 - (i & 7));
    });
    return out;
  }
}

/** H.264 constrained-baseline SPS: 320x192 (profile 66 skips the high-profile branch) */
function craftH264Sps(): Uint8Array {
  const bw = new BitWriter();
  bw.ue(0); // sps_id
  bw.ue(0); // log2_max_frame_num_minus4
  bw.ue(0); // pic_order_cnt_type
  bw.ue(0); // log2_max_pic_order_cnt_lsb_minus4
  bw.ue(1); // max_num_ref_frames
  bw.bit(0); // gaps_in_frame_num_value_allowed_flag
  bw.ue(19); // pic_width_in_mbs_minus1 → 20 macroblocks → 320
  bw.ue(11); // pic_height_in_map_units_minus1 → 12 → 192
  bw.bit(1); // frame_mbs_only_flag
  return new Uint8Array([0x67, 0x42, 0x00, 0x0a, ...bw.bytes()]);
}

/** HEVC Main profile SPS: 320x240, level 93 */
function craftHevcSps(): Uint8Array {
  const bw = new BitWriter();
  bw.bitsN(0, 4); // sps_video_parameter_set_id
  bw.bitsN(0, 3); // max_sub_layers_minus1
  bw.bit(1); // sps_temporal_id_nesting_flag
  bw.bitsN(0, 2); // general_profile_space
  bw.bit(0); // general_tier_flag
  bw.bitsN(1, 5); // general_profile_idc = Main
  bw.bitsN(0x60000000, 32); // compat flags
  for (let i = 0; i < 6; i++) bw.bitsN(0, 8); // constraint flags
  bw.bitsN(93, 8); // general_level_idc
  bw.ue(0); // sps_seq_parameter_set_id
  bw.ue(1); // chroma_format_idc = 4:2:0
  bw.ue(320); // pic_width_in_luma_samples
  bw.ue(240); // pic_height_in_luma_samples
  bw.bit(0); // conformance_window_flag
  return new Uint8Array([0x42, 0x01, ...bw.bytes()]);
}

// ---- box utilities ----

function indexOfSeq(data: Uint8Array, seq: number[] | string): number {
  const needle = typeof seq === 'string' ? [...seq].map((c) => c.charCodeAt(0)) : seq;
  outer: for (let i = 0; i + needle.length <= data.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (data[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function boxSize(data: Uint8Array, offset: number): number {
  return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
}

const SPS = craftH264Sps();
const PPS = new Uint8Array([0x68, 0xee, 0x31, 0x12]);

describe('H264 SPS 解析', () => {
  it('Exp-Golomb 解析出编码尺寸', () => {
    expect(parseH264SpsCodedSize(SPS)).toEqual({ width: 320, height: 192 });
  });

  it('codec string 来自 profile/compat/level', () => {
    expect(h264CodecString(SPS)).toBe('avc1.42000a');
  });

  it('畸形输入返回 null / 默认值', () => {
    expect(parseH264SpsCodedSize(new Uint8Array([0x67, 0x01]))).toBeNull();
    expect(h264CodecString(new Uint8Array([0x67]))).toBe('avc1.42E01E');
  });
});

describe('HEVC SPS 解析', () => {
  it('PTL：Main profile L93', () => {
    const ptl = parseHevcSpsPtl(craftHevcSps())!;
    expect(ptl.generalProfileSpace).toBe(0);
    expect(ptl.generalTierFlag).toBe(0);
    expect(ptl.generalProfileIdc).toBe(1);
    expect(ptl.generalProfileCompatibilityFlags).toBe(0x60000000);
    expect(ptl.generalLevelIdc).toBe(93);
  });

  it('分辨率（无裁剪窗口）', () => {
    expect(parseHevcSpsResolution(craftHevcSps())).toEqual({ width: 320, height: 240 });
  });
});

describe('H264Muxer', () => {
  it('init segment：ftyp + moov，avcC 回填 SPS/PPS', () => {
    const muxer = new H264Muxer();
    const seg = muxer.createInitSegment(SPS, PPS, 320, 192);
    expect(seg.length).toBeGreaterThan(100);
    expect(boxSize(seg, 0)).toBeLessThan(seg.length); // ftyp is the first box
    expect(indexOfSeq(seg, 'moov')).toBeGreaterThan(0);
    expect(indexOfSeq(seg, 'avc1')).toBeGreaterThan(0);
    const avccPos = indexOfSeq(seg, 'avcC');
    expect(avccPos).toBeGreaterThan(0);
    // avcC content starts after the box header: SPS length prefix + SPS bytes
    const spsPos = indexOfSeq(seg, [...SPS]);
    expect(spsPos).toBeGreaterThan(avccPos);
    expect(seg[spsPos - 2]).toBe(0);
    expect(seg[spsPos - 1]).toBe(SPS.length); // 2-byte length prefix
  });

  it('media segment：moof(100B) + mdat，tfdt/trun 字段正确', () => {
    const muxer = new H264Muxer();
    muxer.setFrameRate(25);
    const sample = new Uint8Array([0, 0, 0, 4, 0x65, 1, 2, 3, 4]);
    const seg = muxer.createMediaSegment(sample, true, 9000, -100);

    // box = size(4B) + type(4B): the moof type string sits at offset 4
    expect(indexOfSeq(seg, 'moof')).toBe(4);
    expect(boxSize(seg, 0)).toBe(100); // layout constant: trun data_offset depends on it
    const mdatTypePos = indexOfSeq(seg, 'mdat');
    expect(mdatTypePos).toBe(104);
    expect(boxSize(seg, mdatTypePos - 4)).toBe(8 + sample.length);
    expect([...seg.subarray(mdatTypePos + 4)]).toEqual([...sample]);

    // tfdt: after typePos come version/flags(4B) + baseMediaDecodeTime(4B)
    const tfdtPos = indexOfSeq(seg, 'tfdt');
    const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
    expect(dv.getUint8(tfdtPos + 4)).toBe(0); // version 0
    expect(dv.getUint32(tfdtPos + 8, false)).toBe(9000);

    // trun v1: flags=0xf01, negative CTO in two's complement
    // content layout: count@+8 data_offset@+12 duration@+16 size@+20 flags@+24 cto@+28
    const trunPos = indexOfSeq(seg, 'trun');
    expect(dv.getUint8(trunPos + 4)).toBe(1); // version 1 (signed CTO)
    expect(dv.getUint32(trunPos + 4, false) & 0xffffff).toBe(0xf01);
    expect(dv.getUint32(trunPos + 12, false)).toBe(108); // data_offset = moof(100) + mdat header(8)
    expect(dv.getUint32(trunPos + 16, false)).toBe(3600); // duration = 90000/25
    expect(dv.getUint32(trunPos + 20, false)).toBe(sample.length);
    expect(dv.getUint32(trunPos + 24, false)).toBe(0x02000000); // key sample
    expect(dv.getUint32(trunPos + 28, false)).toBe(-100 >>> 0);
  });

  it('avcC 构建器（WebCodecs description 复用）', () => {
    const record = buildAvcConfigurationRecord(SPS, PPS);
    expect(record[0]).toBe(1);
    expect(record[1]).toBe(0x42);
    expect(record[2]).toBe(0x00);
    expect(record[3]).toBe(0x0a);
    expect(record[4]).toBe(0xff); // lengthSizeMinusOne
    expect(record[5]).toBe(0xe1); // one SPS
    expect(record[6]).toBe(0);
    expect(record[7]).toBe(SPS.length);
  });

  it('无时间戳 → 计数器推进', () => {
    const muxer = new H264Muxer();
    muxer.setFrameRate(25);
    const sample = new Uint8Array([0, 0, 0, 1, 0x41]);
    const s1 = muxer.createMediaSegment(sample, false);
    const s2 = muxer.createMediaSegment(sample, false);
    const tfdt1 = indexOfSeq(s1, 'tfdt');
    const tfdt2 = indexOfSeq(s2, 'tfdt');
    const dv1 = new DataView(s1.buffer, s1.byteOffset, s1.byteLength);
    const dv2 = new DataView(s2.buffer, s2.byteOffset, s2.byteLength);
    expect(dv1.getUint32(tfdt1 + 8, false)).toBe(0);
    expect(dv2.getUint32(tfdt2 + 8, false)).toBe(3600); // 90000/25
  });
});

describe('HevcMuxer', () => {
  it('media segment 布局与 h264 一致', () => {
    const muxer = new HevcMuxer();
    const sample = new Uint8Array([0, 0, 0, 4, 0x26, 1, 2, 3, 4]);
    const seg = muxer.createMediaSegment(sample, true, 18000, 0);
    expect(indexOfSeq(seg, 'moof')).toBe(4);
    expect(boxSize(seg, 0)).toBe(100);
    const tfdtPos = indexOfSeq(seg, 'tfdt');
    const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
    expect(dv.getUint32(tfdtPos + 8, false)).toBe(18000);
  });
});
