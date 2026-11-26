import { describe, expect, it } from 'vitest';
import { createBuiltinAdapter } from './registry';

describe('generic message header handling', () => {
  it('accepts a relay access unit larger than 2 MiB', () => {
    const adapter = createBuiltinAdapter({ name: 'avcc' })!;
    const message = new Uint8Array(3 * 1024 * 1024);
    message.set([0, 0, 0, 1, 0x67, 0x42, 0, 0x1e, 0x80, 0, 0, 0, 1, 0x65]);
    message.fill(0x55, 14);
    const frames = adapter.push(message);
    expect(frames).toHaveLength(1);
    expect(frames[0].data.length).toBe(message.length);
    expect(frames[0].keyframe).toBe(true);
  });
  it('strips a fixed header before parsing a length-prefixed H.265 message', () => {
    const adapter = createBuiltinAdapter({ name: 'avcc', options: { headerBytes: 18 } })!;
    const payload = new Uint8Array([0, 0, 0, 3, 0x40, 1, 0xaa, 0, 0, 0, 4, 0x26, 1, 0x80, 0x55]);
    const message = new Uint8Array(18 + payload.length);
    message.fill(0xa5, 0, 18);
    message.set(payload, 18);
    const frames = adapter.push(message);
    expect(frames).toHaveLength(1);
    expect(frames[0].codec).toBe('h265');
    expect(frames[0].keyframe).toBe(true);
    expect(frames[0].nalus.map(n => n.type)).toEqual([32, 19]);
    expect(adapter.push(new Uint8Array(18))).toEqual([]);
  });

  it('rejects invalid header lengths', () => {
    expect(() => createBuiltinAdapter({ name: 'avcc', options: { headerBytes: -1 } })).toThrow(/headerBytes/);
  });

  it('preserves each AVCC message header PTS, including reordered timestamps', () => {
    const adapter = createBuiltinAdapter({ name: 'avcc', options: { headerBytes: 18, ptsOffset: 6 } })!;
    const message = (pts: number, payload: number[]) => {
      const bytes = new Uint8Array(18 + payload.length);
      new DataView(bytes.buffer).setUint32(6, pts, false);
      bytes.set(payload, 18);
      return bytes;
    };
    const idr = [0, 0, 0, 3, 0x40, 1, 0xaa, 0, 0, 0, 4, 0x26, 1, 0x80, 0x55];
    const delta = [0, 0, 0, 4, 0x02, 1, 0x80, 0x55];
    expect(adapter.push(message(18000, idr))[0].pts90k).toBe(18000);
    expect(adapter.push(message(9000, delta))[0].pts90k).toBe(9000);
    expect(adapter.push(message(12000, delta))[0].pts90k).toBe(12000);
    adapter.reset();
    expect(adapter.push(message(24000, idr))[0].pts90k).toBe(24000);
  });

  it('validates that the timestamp fits in an AVCC message header', () => {
    expect(() => createBuiltinAdapter({ name: 'avcc', options: { headerBytes: 8, ptsOffset: 5 } })).toThrow(/ptsOffset/);
    expect(() => createBuiltinAdapter({ name: 'annexb', options: { headerBytes: 18, ptsOffset: 6 } })).toThrow(/ptsOffset/);
  });
});
