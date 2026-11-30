/** dist-level verification: replay two rounds (including a large PTS backtrack), asserting each round is strictly ascending internally and that the reset takes effect. */
import fs from 'node:fs';
import { createAutoAdapter, PtsReorderBuffer } from 'file:///C:/Users/admin/Desktop/ck-player/packages/player/dist/index.js';

const dump = fs.readFileSync(new URL('./hailo-main.bin', import.meta.url));
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}
const firstIdr = msgs.findIndex(m => m[4] === 0x00);

const adapter = createAutoAdapter();
const frames = [];
for (const round of [0, 1]) {
  const start = round === 0 ? 0 : firstIdr;
  for (let i = start; i < msgs.length; i++) frames.push(...adapter.push(msgs[i]));
}

let discarded = 0;
const reorder = new PtsReorderBuffer({ onDiscard: () => { discarded++; } });
const releasedPts = [];
let boundaryIdx = -1; // position of round 2's first frame in the release stream
let round2Seen = false;
for (const f of frames) {
  const isRound2 = f.seq >= 300 - firstIdr + firstIdr + (msgs.length - firstIdr) * 0 && f.pts90k !== undefined && false; // pts-based detection is unreliable; use the sequence number instead
}
// simplified: just go by frames order (frames 0..299 are round 1, everything after is round 2)
frames.forEach((f, idx) => {
  const rel = f.keyframe ? [...reorder.flushBefore(f.pts90k), ...reorder.push(f.pts90k, f.seq)] : reorder.push(f.pts90k, f.seq);
  if (idx >= msgs.length) round2Seen = true;
  for (const e of rel) { releasedPts.push({ pts: e.pts, round: idx >= msgs.length ? 2 : 1 }); }
});
releasedPts.push(...reorder.flush().map(e => ({ pts: e.pts, round: 2 })));

const asc = arr => arr.every((p, i) => i === 0 || ((p.pts - arr[i - 1].pts) | 0) > 0);
const r1 = releasedPts.filter(r => r.round === 1);
const r2 = releasedPts.filter(r => r.round === 2);
console.log(`帧 ${frames.length}（两轮），释放 ${releasedPts.length}（轮1 ${r1.length} / 轮2 ${r2.length}），丢弃 ${discarded}`);
console.log(`轮1 严格升序: ${asc(r1)}；轮2 严格升序: ${asc(r2)}`);
console.log(asc(r1) && asc(r2) && discarded > 0 ? 'PASS' : 'FAIL');
