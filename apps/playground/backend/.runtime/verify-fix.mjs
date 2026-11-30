/** End-to-end verification: real capture (300 messages) → built artifacts (dist) adapter + reorder buffer. */
import fs from 'node:fs';
import { createAutoAdapter, PtsReorderBuffer } from 'file:///C:/Users/admin/Desktop/ck-player/packages/player/dist/index.js';

const dump = fs.readFileSync(new URL('./hailo-main.bin', import.meta.url));
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}

// 1) feed the auto adapter (the frontend default path) message by message
const adapter = createAutoAdapter();
const frames = [];
let detecting = 0;
for (const m of msgs) {
  if (adapter.isDetecting?.()) detecting++;
  frames.push(...adapter.push(m));
}

// 2) decode-order output → reorder buffer (simulating the decode-completion order the wasm/hevcjs render layer sees)
const reorder = new PtsReorderBuffer();
const released = [];
let keyframes = 0;
for (const f of frames) {
  if (f.pts90k === undefined) throw new Error('frame missing pts90k');
  const rel = f.keyframe ? [...reorder.flushBefore(f.pts90k), ...reorder.push(f.pts90k, f.seq)] : reorder.push(f.pts90k, f.seq);
  if (f.keyframe) keyframes++;
  for (const e of rel) released.push(e.pts);
}
const tail = reorder.flush().map(e => e.pts); // end-of-stream flush
released.push(...tail);

// 3) assertions
let ascending = true;
for (let i = 1; i < released.length; i++) if (((released[i] - released[i - 1]) | 0) <= 0) { ascending = false; break; }
const sortedPts = [...new Set(frames.map(f => f.pts90k))].sort((a, b) => ((a - b) | 0));

console.log(`消息 ${msgs.length} → 帧 ${frames.length}（IDR ${keyframes}），探测期消息 ${detecting}`);
console.log(`重排释放 ${released.length}（含尾部冲刷 ${tail.length}）`);
console.log(`释放序严格 PTS 升序: ${ascending}`);
console.log(`释放集合 == 全部帧 PTS 集合: ${released.length === sortedPts.length && sortedPts.every((p, i) => p === released[i])}`);
console.log(ascending && released.length === sortedPts.length && frames.length === 300 ? 'PASS' : 'FAIL');
