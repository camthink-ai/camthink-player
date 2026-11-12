import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLenpfxAdapter, isLenpfxMessage } from '../src/lib/hailo-adapter.ts';
import { createPlaygroundAdapter } from '../src/lib/playground-adapter.ts';
import { createAutoAdapter, isBuiltinAdapter } from '../../../../packages/player/dist/index.js';

const u32 = n => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const vps = [0x40, 1, 1, 2], sps = [0x42, 1, 3], pps = [0x44, 1, 4], idr = [0x26, 1, 5];
const packet = Uint8Array.from([0xff, 0xd8, 0xff, 0, 1, 1, 0x47, 0x13, 0xdf, 0x36, 0, 0, 0, 0, 0, 0, 0, 0,
  ...u32(vps.length), ...vps, ...u32(sps.length), ...sps, ...u32(pps.length), ...pps, 0x80, ...u32(idr.length), ...idr]);

test('Hailo adapter extracts parameter sets, frame, and PTS', () => {
  assert.equal(isLenpfxMessage(packet), true);
  const adapter = createLenpfxAdapter();
  const [frame] = adapter.push(packet);
  assert.equal(frame.codec, 'h265');
  assert.equal(frame.keyframe, true);
  assert.equal(frame.pts90k, 0x4713df36);
  assert.deepEqual(frame.nalus.map(n => n.type), [32, 33, 34, 19]);
  assert.deepEqual([...frame.data], [0, 0, 0, 1, ...vps, 0, 0, 0, 1, ...sps, 0, 0, 0, 1, ...pps, 0, 0, 0, 1, ...idr]);
  assert.deepEqual(adapter.push(packet.slice(0, 20)), []);
  adapter.reset();
  assert.equal(adapter.push(packet)[0].seq, 0);
});

test('playground auto detection, header handling, and reset', () => {
  const standard = () => ({ name: 'auto', isDetecting: () => true, push: () => [], reset() {} });
  const adapter = createPlaygroundAdapter(standard, 'auto', 2);
  assert.equal(adapter.isDetecting(), true);
  assert.equal(adapter.push(Uint8Array.from([9, 9, ...packet]))[0].codec, 'h265');
  assert.equal(adapter.isDetecting(), false);
  adapter.reset();
  assert.equal(adapter.isDetecting(), true);
  assert.equal(adapter.push(Uint8Array.from([9, 9, ...packet]))[0].seq, 0);
});

test('player stays generic while playground auto recognizes both device and AVCC streams', () => {
  assert.equal(isBuiltinAdapter('lenpfx'), false);
  const adapter = createPlaygroundAdapter(createAutoAdapter, 'auto');
  assert.equal(adapter.push(packet)[0].codec, 'h265');
  adapter.reset();
  const avcc = Uint8Array.from([0, 0, 0, 3, 0x67, 1, 2, 0, 0, 0, 2, 0x65, 4]);
  assert.equal(adapter.push(avcc)[0].codec, 'h264');
  adapter.reset();
  assert.equal(adapter.push(packet)[0].codec, 'h265');
  assert.equal(createPlaygroundAdapter(createAutoAdapter, 'lenpfx').push(packet)[0].codec, 'h265');
});
