import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuParser, wrapAu } from '../src/annexb.ts';

test('AUD parser retains access units across arbitrary stdout chunks', () => {
  const au1 = Buffer.from([0, 0, 0, 1, 9, 0xf0, 0, 0, 1, 0x65, 0xaa]);
  const au2 = Buffer.from([0, 0, 1, 9, 0xf0, 0, 0, 1, 0x41, 0xbb]);
  const au3 = Buffer.from([0, 0, 1, 9, 0xf0, 0, 0, 1, 0x41, 0xcc]);
  const input = Buffer.concat([au1, au2, au3]);
  const result: Buffer[] = []; const parser = createAuParser('h264', au => result.push(Buffer.from(au)));
  for (const byte of input) parser.push(Buffer.from([byte]));
  assert.deepEqual(result, [au1, au2]);
});

test('AVCC preserves NAL units', () => {
  const au = Buffer.from([0, 0, 0, 1, 9, 0xf0, 0, 0, 1, 0x65, 0xaa]);
  assert.deepEqual(wrapAu(au, 'avcc', 'h264', 0), Buffer.from([0, 0, 0, 2, 9, 0xf0, 0, 0, 0, 2, 0x65, 0xaa]));
});
