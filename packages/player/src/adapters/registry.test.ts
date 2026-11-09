import { describe, expect, it } from 'vitest';
import { createBuiltinAdapter } from './registry';

describe('generic message header handling', () => {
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
});
