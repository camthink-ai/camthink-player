/**
 * Protocol probing tool: analyzes the frame-header characteristics of an unknown WS raw stream and
 * trial-parses it with the player's built-in adapters.
 * Usage: node src/probe.ts ws://192.168.10.10:8081/stream [capture seconds = 3]
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The probe only consumes the adapters' push output; declare its shape as needed here (aligned with the player's EncodedFrame). */
interface ProbeFrame {
  codec?: string;
  keyframe?: boolean;
  pts90k?: number;
  nalus: Array<{ type: number }>;
}
interface ProbeAdapter {
  push(chunk: Uint8Array): ProbeFrame[];
}
interface PlayerModule {
  BUILTIN_ADAPTERS: Record<string, () => ProbeAdapter>;
}

const root = path.resolve(process.env.CT_PLAYER_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'player'));
const { BUILTIN_ADAPTERS } = (await import(pathToFileURL(path.join(root, 'dist', 'index.js')).href)) as PlayerModule;

const url = process.argv[2] || 'ws://192.168.10.10:8081/stream';
const durationMs = Number(process.argv[3] || 3) * 1000;

const hex = (buf: Uint8Array, max = 96): string =>
  [...buf.subarray(0, max)].map(b => b.toString(16).padStart(2, '0')).join(' ');

function findStartCode(buf: Buffer, from: number, limit?: number): number {
  const n = Math.min(buf.length, limit ?? buf.length);
  for (let i = from; i + 3 < n; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && (buf[i + 2] === 1 || (buf[i + 2] === 0 && buf[i + 3] === 1))) {
      return i;
    }
  }
  return -1;
}

console.log(`[probe] connecting ${url} ...`);
const { default: WebSocket } = await import('ws');
const ws = new WebSocket(url);
ws.binaryType = 'nodebuffer';

const messages: Buffer[] = [];
let textCount = 0;

const timer = setTimeout(() => {
  ws.close();
}, durationMs);

ws.on('open', () => console.log('[probe] connected'));
ws.on('error', (e: Error) => {
  console.log(`[probe] error: ${e.message}`);
  process.exit(1);
});
ws.on('close', () => {
  clearTimeout(timer);
  analyze();
});

ws.on('message', (data: Buffer, isBin: boolean) => {
  if (!isBin) {
    textCount += 1;
    if (textCount <= 2) console.log('[probe] text message:', String(data).slice(0, 120));
    return;
  }
  messages.push(Buffer.from(data));
});

function analyze(): void {
  console.log(`\n[probe] collected ${messages.length} binary messages (${textCount} text) in ${durationMs / 1000}s`);
  if (messages.length === 0) {
    console.log('[probe] 没有收到二进制数据——可能需要先发送订阅/开始命令（服务端 hello 协议）');
    return;
  }

  const lens = messages.map(m => m.length);
  const total = lens.reduce((s, v) => s + v, 0);
  console.log(`[probe] size: min=${Math.min(...lens)} max=${Math.max(...lens)} avg=${Math.round(total / lens.length)} total=${total}B`);

  console.log('\n[probe] msg0 head(96B):', hex(messages[0]));
  console.log('[probe] msg1 head(96B):', hex(messages[1] ?? new Uint8Array()));

  // start-code offset distribution (to infer the private frame-header length)
  const offsets: Record<string, number> = {};
  for (const m of messages) {
    const off = findStartCode(m, 0, Math.min(m.length, 512));
    if (off >= 0) offsets[off] = (offsets[off] ?? 0) + 1;
  }
  const top = Object.entries(offsets).sort((a, b) => b[1] - a[1]).slice(0, 5);
  console.log('\n[probe] start-code offset distribution (top5):', JSON.stringify(top));

  // trial-parse with each adapter
  console.log('\n[probe] adapter parse results:');
  for (const name of ['annexb', 'avcc']) {
    const adapter = BUILTIN_ADAPTERS[name]();
    let frames: ProbeFrame[] = [];
    for (const m of messages) frames = frames.concat(adapter.push(new Uint8Array(m)));
    if (frames.length === 0) {
      console.log(`  ${name.padEnd(11)} → 0 帧`);
      continue;
    }
    const codecs = new Set(frames.map(f => f.codec));
    const keys = frames.filter(f => f.keyframe).length;
    const withPts = frames.filter(f => f.pts90k !== undefined).length;
    const types0 = frames[0].nalus.map(n => n.type).join(',');
    console.log(
      `  ${name.padEnd(11)} → ${frames.length} 帧 codec=${[...codecs].join('/')} key=${keys} pts=${withPts} 首帧NAL类型=[${types0}]`
    );
  }
  process.exit(0);
}
