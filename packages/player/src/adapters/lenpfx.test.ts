import { describe, expect, it } from 'vitest';
import type { EncodedFrame } from '../shared/types';
import { isHevcRap } from '../media/nalu';
import { createAutoAdapter } from './auto';
import { createBuiltinAdapter } from './registry';
import { createLenpfxAdapter, isLenpfxMessage } from './lenpfx';

const SC = [0, 0, 0, 1];
const vps = Uint8Array.from([0x40, 0x01, 1, 2, 3, 4]);
const sps = Uint8Array.from([0x42, 0x01, 5, 6, 7, 8]);
const pps = Uint8Array.from([0x44, 0x01, 9, 10]);
const idrNal = Uint8Array.from([0x26, 0x01, 0xaa, 0xbb, 0xcc]); // IDR_W_RADIX(19)
const pNal = Uint8Array.from([0x02, 0x01, 0xdd, 0xee]); // TRAIL_R(1)

function u32be(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

/** 按逆向出的设备格式合成一条消息 */
function makeMessage(withParams: boolean, nal: Uint8Array): Uint8Array {
  const parts: number[] = [0xff, 0xd8, 0xff, 0x00, 0x01, 0x01, 0x47, 0x13, 0xdf, 0x36, 0x47, 0x13, 0xdf, 0x36, 0, 0, 0, 0];
  if (withParams) {
    parts.push(...u32be(vps.length), ...vps, ...u32be(sps.length), ...sps, ...u32be(pps.length), ...pps);
  } else {
    parts.push(0x6e, 0x01, 0x01, 0x05); // 元数据区样例
  }
  parts.push(...Array.from(new TextEncoder().encode('{"Hailo":{"isp_timestamp_ns":1},"User":{}}')));
  parts.push(0x80, ...u32be(nal.length), ...nal);
  return Uint8Array.from(parts);
}

describe('lenpfx adapter', () => {
  it('parses an IDR message into an AnnexB AU with in-band parameter sets', () => {
    const adapter = createLenpfxAdapter();
    const frames = adapter.push(makeMessage(true, idrNal));
    expect(frames).toHaveLength(1);
    const f = frames[0] as EncodedFrame;
    expect(f.codec).toBe('h265');
    expect(f.keyframe).toBe(true);
    expect(f.nalus.map(n => n.type)).toEqual([32, 33, 34, 19]);
    // 头部 [6..10) 的 90kHz PTS（显示序）直通输出
    expect(f.pts90k).toBe(0x4713df36);
    // 规范 AnnexB：VPS/SPS/PPS/IDR 各带 4 字节起始码
    const expectBytes = [...SC, ...vps, ...SC, ...sps, ...SC, ...pps, ...SC, ...idrNal];
    expect(Array.from(f.data)).toEqual(expectBytes);
    expect(f.seq).toBe(0);
  });

  it('parses a P-frame message without touching parameter sets', () => {
    const adapter = createLenpfxAdapter();
    adapter.push(makeMessage(true, idrNal));
    const frames = adapter.push(makeMessage(false, pNal));
    expect(frames).toHaveLength(1);
    const f = frames[0] as EncodedFrame;
    expect(f.keyframe).toBe(false);
    expect(f.nalus.map(n => n.type)).toEqual([1]);
    expect(Array.from(f.data)).toEqual([...SC, ...pNal]);
    expect(f.seq).toBe(1);
  });

  it('skips malformed and foreign messages', () => {
    const adapter = createLenpfxAdapter();
    expect(adapter.push(Uint8Array.from([1, 2, 3]))).toHaveLength(0);
    // 对照：正常 P 帧消息可解析
    expect(adapter.push(makeMessage(false, pNal))).toHaveLength(1);
    // magic 破坏后跳过
    const bad = makeMessage(false, pNal);
    bad[0] = 0x00;
    expect(adapter.push(bad)).toHaveLength(0);
    // 尾部截断（长度不闭合）跳过
    const truncated = makeMessage(false, pNal).subarray(0, 30);
    expect(adapter.push(Uint8Array.from(truncated))).toHaveLength(0);
    expect(isHevcRap(19)).toBe(true);
  });

  it('is selected by the auto adapter from the magic + closing-tail signature', () => {
    const auto = createAutoAdapter();
    expect(auto.isDetecting?.() ?? true).toBe(true);
    // magic + 尾部闭合特征即可判定：首条消息（哪怕是非关键帧）立即锁定并回放产出
    const first = auto.push(makeMessage(false, pNal));
    expect(auto.isDetecting?.() ?? false).toBe(false);
    expect(first).toHaveLength(1);
    expect((first[0] as EncodedFrame).keyframe).toBe(false);
    const frames = auto.push(makeMessage(true, idrNal));
    expect(frames).toHaveLength(1);
    expect((frames[0] as EncodedFrame).keyframe).toBe(true);
  });

  it('registers under createBuiltinAdapter', () => {
    const a = createBuiltinAdapter({ name: 'lenpfx' });
    expect(a).not.toBeNull();
    expect(a!.name).toBe('lenpfx');
    expect(a!.push(makeMessage(false, pNal))).toHaveLength(1);
    expect(isLenpfxMessage(makeMessage(true, idrNal))).toBe(true);
  });
});
