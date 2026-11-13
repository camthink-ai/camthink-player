import { describe, expect, it } from 'vitest';
import { createAutoAdapter } from './auto';
import { concatAll, h264Nal } from '../testing/nal-fixtures';

const annex = concatAll(h264Nal(7, [1, 2]), h264Nal(8, [3]), h264Nal(5, [4]));
const avcc = new Uint8Array([0, 0, 0, 3, 0x67, 1, 2, 0, 0, 0, 2, 0x65, 4]);

describe('automatic adapter', () => {
  it('recognizes complete AVCC messages', () => {
    const frames = createAutoAdapter().push(avcc);
    expect(frames[0].codec).toBe('h264');
    expect(frames[0].nalus.map(n => n.type)).toEqual([7, 5]);
  });
  it('detects AVCC when the parameter set arrives after the first message', () => {
    const a = createAutoAdapter();
    const delta = new Uint8Array([0, 0, 0, 2, 0x41, 0x44]);
    expect(a.push(delta)).toEqual([]);
    const frames = a.push(avcc);
    expect(frames.some(f => f.nalus.some(n => n.type === 7))).toBe(true);
    expect(a.isDetecting?.()).toBe(false);
  });
  it('preserves message timestamps while detecting AVCC', () => {
    const a = createAutoAdapter();
    const delta = new Uint8Array([0, 0, 0, 2, 0x41, 0x44]);
    expect(a.push(delta, { pts90k: 6000 })).toEqual([]);
    const frames = a.push(avcc, { pts90k: 3000 });
    expect(frames[frames.length - 1]?.pts90k).toBe(3000);
    expect(a.push(delta, { pts90k: 9000 })[0]?.pts90k).toBe(9000);
  });
  it('rejects per-message timestamps if auto detection finds an Annex B stream', () => {
    expect(() => createAutoAdapter().push(annex, { pts90k: 0 })).toThrow(/AVCC/);
  });
  it('replays Annex B input split across message boundaries', () => {
    const a = createAutoAdapter();
    expect(a.push(annex.slice(0, 2))).toEqual([]);
    const frames = [...a.push(annex.slice(2)), ...a.push(h264Nal(1, [5])), ...a.push(h264Nal(1, [6]))];
    expect(frames.some(f => f.keyframe && f.nalus.some(n => n.type === 7))).toBe(true);
  });
  it('does not assume an unrecognized private header is a standard stream', () => {
    const a = createAutoAdapter({ maxMessages: 2 });
    const packet = concatAll(new Uint8Array(64), annex);
    expect(a.push(packet)).toEqual([]);
    expect(a.push(packet)).toEqual([]);
    expect(() => a.push(packet)).toThrow(/select the adapter manually/);
  });
  it('limits buffered data and can detect a different format after reset', () => {
    const a = createAutoAdapter({ maxBytes: 1024 });
    expect(() => a.push(new Uint8Array(1025))).toThrow(/limit reached/);
    a.reset();
    expect(a.push(avcc)[0].codec).toBe('h264');
  });
});
