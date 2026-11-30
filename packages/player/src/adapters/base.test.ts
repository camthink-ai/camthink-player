import { describe, expect, it } from 'vitest';
import { NaluFramer, avccToAnnexB, normalizeToAnnexB, singleAvccToAnnexB } from './base';
import { concatAll, h264Nal, h265Nal } from '../testing/nal-fixtures';

describe('NaluFramer（message 模式）', () => {
  it('keeps all H.264 slices in a message together', () => {
    const framer = new NaluFramer({ framing: 'message' });
    const chunk = concatAll(
      h264Nal(7, [1]),
      h264Nal(8, [2]),
      h264Nal(5, [3, 3, 3]),
      h264Nal(5, [4]),
      h264Nal(5, [5])
    );
    const frames = [...framer.push(chunk), ...framer.endMessage()];
    expect(frames).toHaveLength(1);
    expect(frames.every((f) => f.codec === 'h264')).toBe(true);
    expect(frames[0].keyframe).toBe(true);
    // the first frame contains three NALUs: SPS/PPS/IDR
    expect(frames[0].nalus.map((n) => n.type)).toEqual([7, 8, 5, 5, 5]);
    // canonical frame: unified 4-byte start codes
    expect([...frames[0].data.slice(0, 4)]).toEqual([0, 0, 0, 1]);
    // seq is monotonic
    expect(frames.map((f) => f.seq)).toEqual([0]);
  });

  it('codec 未知前丢弃 P 帧（等参数集）', () => {
    const framer = new NaluFramer({ framing: 'message' });
    const frames = [...framer.push(h264Nal(1, [9])), ...framer.endMessage()];
    expect(frames).toHaveLength(0);
  });

  it('h265 流：VPS/SPS/PPS+IRAP 为关键帧', () => {
    const framer = new NaluFramer({ framing: 'message' });
    const chunk = concatAll(
      h265Nal(32, [1]),
      h265Nal(33, [2]),
      h265Nal(34, [3]),
      h265Nal(19, [4, 4]), // IDR_W_RADL
      h265Nal(19, [5]) // second slice
    );
    const frames = [...framer.push(chunk), ...framer.endMessage()];
    expect(frames).toHaveLength(1);
    expect(frames[0].codec).toBe('h265');
    expect(frames[0].keyframe).toBe(true);
    expect(frames[0].nalus.map((n) => n.type)).toEqual([32, 33, 34, 19, 19]);
  });

  it('时间戳透传', () => {
    const framer = new NaluFramer({ framing: 'message' });
    const frames = [
      ...framer.push(concatAll(h264Nal(7), h264Nal(8), h264Nal(5)), { pts90k: 9000, dts90k: 9000 }),
      ...framer.endMessage({ pts90k: 9000, dts90k: 9000 }),
    ];
    expect(frames).toHaveLength(1);
    expect(frames[0].pts90k).toBe(9000);
    expect(frames[0].dts90k).toBe(9000);
  });

  it('reset 后重新等待参数集', () => {
    const framer = new NaluFramer({ framing: 'message' });
    framer.push(concatAll(h264Nal(7), h264Nal(8), h264Nal(5)));
    framer.endMessage();
    framer.reset();
    const after = [...framer.push(h264Nal(1)), ...framer.endMessage()];
    expect(after).toHaveLength(0);
  });
});

describe('NaluFramer（stream 模式）', () => {
  it('NALU 跨 chunk 截断拼接', () => {
    const framer = new NaluFramer({ framing: 'stream' });
    const sps = h264Nal(7, [1]);
    const idr = h264Nal(5, [2, 2, 2, 2]);
    const p1 = h264Nal(1, [3]);
    const whole = concatAll(sps, idr, p1);

    const cut = sps.length + 3; // cut lands inside the IDR start code
    const first = framer.push(whole.subarray(0, cut));
    expect(first).toHaveLength(0);

    // complete the IDR + P: P is partial and the IDR cannot be closed (no complete VCL follows it)
    const second = framer.push(whole.subarray(cut));
    expect(second).toHaveLength(0);

    // end of stream: the IDR frame and P frame are flushed one after the other
    const flush = framer.flush();
    expect(flush).toHaveLength(2);
    expect(flush[0].keyframe).toBe(true);
    expect(flush[0].nalus.map((n) => n.type)).toEqual([7, 5]);
    expect(flush[1].nalus.map((n) => n.type)).toEqual([1]);
  });

  it('SPS 变更检测（lastSps 更新）', () => {
    const framer = new NaluFramer({ framing: 'stream' });
    framer.push(concatAll(h264Nal(7, [1, 1]), h264Nal(5)));
    framer.flush();
    expect(framer.lastSps).not.toBeNull();
    const before = framer.lastSps!;
    framer.push(concatAll(h264Nal(7, [9, 9]), h264Nal(5)));
    framer.flush();
    expect(framer.lastSps!.length).toBe(before.length);
    expect([...framer.lastSps!]).not.toEqual([...before]);
  });
});

describe('AVCC 转换', () => {
  it('多 NAL AVCC → AnnexB', () => {
    const avcc = new Uint8Array([0, 0, 0, 2, 0x67, 1, 0, 0, 0, 2, 0x68, 2]);
    const annexb = avccToAnnexB(avcc)!;
    expect([...annexb]).toEqual([...concatAll(h264Nal(7, [1]), h264Nal(8, [2]))]);
    expect(avccToAnnexB(new Uint8Array([0, 0, 0, 99, 1]))).toBeNull();
  });

  it('单 NAL AVCC', () => {
    const single = singleAvccToAnnexB(new Uint8Array([0, 0, 0, 2, 0x67, 9]))!;
    expect([...single]).toEqual([...h264Nal(7, [9])]);
  });

  it('normalizeToAnnexB 三态', () => {
    const annexb = h264Nal(7, [1]);
    expect(normalizeToAnnexB(annexb)).toBe(annexb); // AnnexB passes through
    const fromAvcc = normalizeToAnnexB(new Uint8Array([0, 0, 0, 2, 0x67, 1]));
    expect([...fromAvcc]).toEqual([...annexb]);
  });

  it('validates length prefixes containing an Annex B start-code sequence', () => {
    const nal = new Uint8Array(366).fill(0x55);
    nal[0] = 0x4e;
    const payload = concatAll(new Uint8Array([0, 0, 1, 110]), nal);
    expect(normalizeToAnnexB(payload)).toEqual(concatAll(new Uint8Array([0, 0, 0, 1]), nal));
  });
});
