/** Deep analysis: after sorting by PTS, measure disorder depth, timeline slot gaps, and the effect of PTS being used as decode order. */
import fs from 'node:fs';

const dump = fs.readFileSync(process.argv[2] || '.runtime/hailo-main.bin');
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}

const recs = msgs.map((m, i) => ({
  arrival: i,
  pts: m.readUInt32BE(6),
  dts: m.readUInt32BE(10),
  isp: Number(m.toString('latin1', 18, 250).match(/isp_timestamp_ns":(\d+)/)?.[1]),
  len: m.length,
  idr: m[4] === 0,
}));

// 1) disorder depth: arrival order vs PTS order
const sorted = [...recs].sort((a, b) => a.pts - b.pts);
let maxBackward = 0, sumAbsJump = 0, nonMonotonic = 0;
for (let i = 1; i < recs.length; i++) {
  const d = recs[i].pts - recs[i - 1].pts;
  if (d < 0) { nonMonotonic++; maxBackward = Math.min(maxBackward, d); sumAbsJump += -d; }
}
const rankOf = new Map(sorted.map((r, k) => [r.arrival, k]));
let maxDisplace = 0;
for (const r of recs) maxDisplace = Math.max(maxDisplace, Math.abs(r.arrival - rankOf.get(r.arrival)));

// 2) 30fps timeline slot gaps: adjacent-difference distribution after PTS sorting
const gaps = new Map();
for (let i = 1; i < sorted.length; i++) {
  const g = Math.round((sorted[i].pts - sorted[i - 1].pts) / 3000); // one slot = 3000 ticks (33.3ms)
  gaps.set(g, (gaps.get(g) ?? 0) + 1);
}
const spanSec = (sorted[sorted.length - 1].pts - sorted[0].pts) / 90000;
const wallSec = (recs[recs.length - 1].isp - recs[0].isp) / 1e9;

// 3) duplicate PTS?
const dup = sorted.filter((r, i) => i && r.pts === sorted[i - 1].pts).length;

// 4) impact of arrival disorder on "decode in arrival order": the backtrack window display needs
console.log('== 乱序 ==');
console.log(`非单调(PTS 比上一条小): ${nonMonotonic}/${recs.length - 1} 条, 最大回退 ${(-maxBackward / 3000).toFixed(1)} 帧(${(-maxBackward / 90000 * 1000).toFixed(0)}ms), 平均每次回退 ${(sumAbsJump / Math.max(1, nonMonotonic) / 3000).toFixed(1)} 帧`);
console.log(`到达序 vs PTS序 最大错位: ${maxDisplace} 个位置`);
console.log('\n== 帧率/缺槽(PTS 排序后相邻差, 单位=33.3ms 槽) ==');
console.log([...gaps.entries()].sort((a, b) => a[0] - b[0]).map(([g, c]) => `${g}槽×${c}`).join('  '));
console.log(`PTS 跨度 ${spanSec.toFixed(2)}s, 消息 ${recs.length} 条 → 实际 ${ (recs.length / spanSec).toFixed(1) } fps; 时间线槽 30fps`);
console.log(`ISP 时间戳跨度 ${wallSec.toFixed(2)}s (与 PTS 跨度${Math.abs(wallSec - spanSec) < 0.2 ? '一致' : '不一致!'})`);
console.log(`重复 PTS: ${dup}`);

// 5) IDR intervals and GOP
const idrs = recs.filter(r => r.idr);
console.log(`\nIDR: ${idrs.length} 个, 到达序间隔 ${idrs.map((r, i) => i ? r.arrival - idrs[i - 1].arrival : 0).join(',')} 条消息`);
console.log(`IDR PTS 间隔(ms): ${idrs.map((r, i) => i ? ((r.pts - idrs[i - 1].pts) / 90).toFixed(0) : 0).join(', ')}`);

// 6) relative PTS slot map of the first 60 messages in arrival order (visualizes the disorder)
const base = Math.floor(sorted[0].pts / 3000);
console.log('\n== 到达序槽位图(前60条, 槽=PTS/3000, #=IDR) ==');
console.log(recs.slice(0, 60).map(r => `${r.idr ? '#' : ''}${Math.round(r.pts / 3000) - base}`).join(' '));
