/**
 * Raw dump streaming: /stream connections loop through Annex B files in the dumps directory at the requested fps.
 * Single-stream slot semantics: a new connection for the same file kicks out the old one with 1008 'Connection replaced'
 * (exercises the superseded path).
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { appendFrame } from './frame-logs.ts';
import { describeAu, wrapAu, type CodecName } from './annexb.ts';

interface AccessUnit {
  nalus: Uint8Array[];
  keyframe: boolean;
  hasVcl: boolean;
}

// ---- Annex B → AU splitting (same VCL-boundary heuristic as the frontend NaluFramer) ----

function findStartCode(data: Uint8Array, from: number): { pos: number; len: number } | null {
  for (let i = from; i + 3 <= data.length; i++) {
    if (i + 4 <= data.length && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1) {
      return { pos: i, len: 4 };
    }
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      return { pos: i, len: 3 };
    }
  }
  return null;
}

function parseAus(buf: Buffer): { aus: AccessUnit[]; codec: CodecName | null } {
  const aus: AccessUnit[] = [];
  let codec: CodecName | null = null;
  let current: AccessUnit = { nalus: [], keyframe: false, hasVcl: false };
  let cur = findStartCode(buf, 0);
  while (cur) {
    const headerPos = cur.pos + cur.len;
    const next = findStartCode(buf, headerPos);
    let end = buf.length;
    if (next) {
      end = next.pos;
      while (end > headerPos && buf[end - 1] === 0) end--;
    }
    const rawHeader = buf[headerPos] ?? 0;
    if (codec === null) {
      if (rawHeader === 0x67 || rawHeader === 0x68) codec = 'h264';
      else if (rawHeader === 0x40 || rawHeader === 0x42 || rawHeader === 0x44) codec = 'h265';
    }
    if (codec !== null) {
      const type = codec === 'h264' ? rawHeader & 0x1f : (rawHeader >> 1) & 0x3f;
      const vcl = codec === 'h264' ? type >= 1 && type <= 5 : (type >= 0 && type <= 9) || (type >= 16 && type <= 21);
      const rap = codec === 'h264' ? type === 5 : type >= 16 && type <= 23;
      if (vcl && current.hasVcl) {
        aus.push(current);
        current = { nalus: [], keyframe: false, hasVcl: false };
      }
      current.nalus.push(buf.subarray(cur.pos, end));
      if (vcl) current.hasVcl = true;
      if (rap) current.keyframe = true;
    }
    cur = next;
  }
  if (current.nalus.length > 0) aus.push(current);
  return { aus, codec };
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildMessage(au: AccessUnit, adapter: string, _keyframe: boolean, pts90k: number): Uint8Array {
  const payload = concat(...au.nalus);
  if (adapter === 'avcc') return wrapAu(Buffer.from(payload), 'avcc', 'h264', pts90k);
  return payload;
}

// ---- single-stream slots: file → active connection ----
const slots = new Map<string, WebSocket>();

export function startDumpStream(ws: WebSocket, params: URLSearchParams, dumps: string) {
  const file = params.get('file') || 'sample.h264';
  if (path.basename(file) !== file) { ws.close(1008, 'invalid file'); return; }
  const adapter = params.get('adapter') || 'annexb';
  const fps = Math.min(120, Math.max(1, Number(params.get('fps') || 25)));
  const mode = params.get('mode') || 'live';
  const dumpPath = path.join(dumps, file);

  if (!fs.existsSync(dumpPath)) {
    ws.close(1011, `dump not found: ${file} (see testbed dumps directory)`);
    return;
  }
  const { aus, codec } = parseAus(fs.readFileSync(dumpPath));
  const keyframeAus = aus.filter(a => a.keyframe);
  if (!codec || keyframeAus.length === 0) {
    ws.close(1011, 'no keyframe AU in dump');
    return;
  }

  // single-stream slot: kick out the old connection (contract: the server starts by immediately sending an IDR)
  const prev = slots.get(file);
  if (prev && prev.readyState === 1) prev.close(1008, 'Connection replaced');
  slots.set(file, ws);

  console.log(`[testbed] stream ${file} (${codec}, ${aus.length} AU, ${keyframeAus.length} key) adapter=${adapter} fps=${fps} mode=${mode}`);

  // start from the first keyframe AU (random-access-point start contract)
  const startIdx = aus.indexOf(keyframeAus[0]);
  let idx = startIdx;
  let tick = 0;
  const step = Math.round(90000 / fps);
  const captureId = params.get('capture');
  const connectionId = randomUUID();
  const sendAu = (au: AccessUnit, sequence: number) => {
    const pts90k = sequence * step;
    if (captureId) { const payload = Buffer.concat(au.nalus); appendFrame(captureId, { time: new Date().toISOString(), connectionId, sequence, codec, adapter, pts90k, bytes: payload.length, ...describeAu(payload, codec), outcome: 'send-attempt' }); }
    ws.send(buildMessage(au, adapter, au.keyframe, pts90k), { binary: true });
  };

  if (mode === 'playback') {
    // playback mode: a real media timeline (pts = AU index × frame interval); push the whole file quickly
    // so MSE can buffer everything and support seeking
    let i = startIdx;
    const push = () => {
      if (ws.readyState !== 1) return;
      for (let k = 0; k < 8 && i < aus.length; k++, i++) {
        const au = aus[i];
        sendAu(au, i - startIdx);
      }
      if (i < aus.length) setTimeout(push, 30);
      else ws.close(1000, 'playback-end');
    };
    push();
    ws.on('close', () => {
      if (slots.get(file) === ws) slots.delete(file);
    });
    return;
  }

  const timer = setInterval(() => {
    if (ws.readyState !== 1) {
      clearInterval(timer);
      return;
    }
    const au = aus[idx % aus.length];
    idx += 1;
    sendAu(au, tick);
    tick += 1;
  }, Math.round(1000 / fps));

  ws.on('close', () => {
    clearInterval(timer);
    if (slots.get(file) === ws) slots.delete(file);
  });
}
