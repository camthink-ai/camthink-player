/** dist 级验证：回放两轮（含 PTS 大幅回跳），断言两轮内部分别严格升序且重置生效。 */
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
let boundaryIdx = -1; // 第二轮首帧在释放流中的位置
let round2Seen = false;
for (const f of frames) {
  const isRound2 = f.seq >= 300 - firstIdr + firstIdr + (msgs.length - firstIdr) * 0 && f.pts90k !== undefined && false; // 用 pts 判定不可靠，改用序号
}
// 简化：直接按 frames 顺序（帧 0..299 为第一轮，之后为第二轮）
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
