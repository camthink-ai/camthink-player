/** Offline analysis of capture-hailo.mjs dumps: validates the "fixed 18-byte frame header" hypothesis + simulates lenpfx classification. */
import fs from 'node:fs';

const dump = fs.readFileSync(process.argv[2] || '.runtime/hailo-main.bin');
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}

const hex = (b, n = 18) => [...b.subarray(0, n)].map(x => x.toString(16).padStart(2, '0')).join(' ');
const u32 = (b, o) => b.readUInt32BE(o);
/** Same as lenpfx.findPayload: scan from the tail for the last [0x80][4B BE len] that closes exactly */
function findPayload(m, maxPayload = 4 * 1024 * 1024) {
  for (let i = m.length - 5; i >= 18; i--) {
    if (m[i] !== 0x80) continue;
    const len = u32(m, i + 1);
    if (len > 0 && len <= maxPayload && i + 5 + len === m.length) return { payloadOff: i + 5, markerAt: i };
  }
  return null;
}
function countStartCodes(m) {
  let c3 = 0, c4 = 0;
  for (let i = 0; i + 3 < m.length; i++) {
    if (m[i] === 0 && m[i + 1] === 0 && m[i + 2] === 0 && m[i + 3] === 1) { c4++; i += 3; }
    else if (m[i] === 0 && m[i + 1] === 0 && m[i + 2] === 1) { c3++; i += 2; }
  }
  return { c3, c4 };
}
function findJson(m, from, to) {
  const s = m.toString('latin1', from, Math.min(to, from + 4096));
  const i = s.indexOf('{"');
  return i < 0 ? null : { at: from + i, text: s.slice(i, s.indexOf('}', s.lastIndexOf('}')) + 1).slice(0, 400) };
}

const stats = { total: msgs.length, magicOk: 0, closed: 0, noClose: 0, paramWalkOk: 0, vcl: 0, nonVcl: 0, adapterDrop: 0 };
const typeCounts = new Map();
let prevPts = null;
const rows = [];

msgs.forEach((m, idx) => {
  const magicOk = m[0] === 0xff && m[1] === 0xd8 && m[2] === 0xff && m[3] === 0x00;
  if (magicOk) stats.magicOk++;
  const b4 = m[4], b5 = m[5];
  const pts = magicOk && m.length >= 10 ? u32(m, 6) : null;
  const dts = magicOk && m.length >= 14 ? u32(m, 10) : null;
  const tail = findPayload(m);
  if (tail) stats.closed++; else stats.noClose++;

  let nalType = null, paramWalk = null;
  if (tail) {
    const nal = m.subarray(tail.payloadOff);
    nalType = (nal[0] >> 1) & 0x3f;           // HEVC interpretation
    const h264T = nal[0] & 0x1f;               // H.264 interpretation (for comparison)
    typeCounts.set(nalType, (typeCounts.get(nalType) ?? 0) + 1);
    // parameter-set region: walk [4B len][VPS/SPS/PPS] starting at 18
    const types = [];
    let off = 18, ok = true;
    while (off + 4 <= tail.markerAt) {
      const len = u32(m, off);
      if (len <= 0 || len > 4096 || off + 4 + len > tail.markerAt) { ok = false; break; }
      const t = (m[off + 4] >> 1) & 0x3f;
      if (t < 32 || t > 34) { ok = false; break; }
      types.push(t); off += 4 + len;
    }
    paramWalk = { ok, types, end: off };
    if (ok) stats.paramWalkOk++;
    if (nalType <= 21) stats.vcl++; else stats.nonVcl++;
  }

  const sc = countStartCodes(m);
  const json = tail ? findJson(m, 18, tail.markerAt) : null;
  const dPts = pts != null && prevPts != null ? pts - prevPts : null;
  prevPts = pts;

  // simulate lenpfx.push's drop points
  let verdict = 'FRAME';
  if (!magicOk || !tail) verdict = 'DROP(format)';
  else if (nalType > 21) verdict = 'SKIP(non-VCL)';
  if (verdict !== 'FRAME') stats.adapterDrop++;

  if (idx < 40 || verdict !== 'FRAME' || (json && idx < 300 && json.text.length > 10 && idx % 25 === 0)) {
    rows.push({ idx, len: m.length, verdict, b4, b5, pts, dts, dPts, nalType, paramWalk: paramWalk ? `${paramWalk.ok ? 'ok' : 'FAIL'}[${paramWalk.types}]@${paramWalk.end}` : null, tailAt: tail?.markerAt, sc, json: json?.text?.slice(0, 160) ?? null, head: hex(m) });
  }
});

console.log('== 汇总 ==');
console.log(`消息总数 ${stats.total}, magic ok ${stats.magicOk}, 尾部闭合 ${stats.closed}, 不闭合 ${stats.noClose}`);
console.log(`参数集区(从18起)解析成功 ${stats.paramWalkOk}, VCL 帧 ${stats.vcl}, 非 VCL ${stats.nonVcl}, 适配器将丢弃/跳过 ${stats.adapterDrop}`);
console.log('NAL 类型分布(HEVC):', [...typeCounts.entries()].sort((a, b) => a[0] - b[0]).map(([t, c]) => `t${t}×${c}`).join(' '));
console.log('\n== 逐条(前40 + 异常) ==');
for (const r of rows) {
  console.log(`#${r.idx} len=${r.len} ${r.verdict} b4=${(r.b4 ?? 0).toString(16)} b5=${(r.b5 ?? 0).toString(16).padStart(2, '0')} pts=${r.pts} dts=${r.dts} dPts=${r.dPts} nalT=${r.nalType} params=${r.paramWalk} 0x80@${r.tailAt} sc(3/4)=${r.sc.c3}/${r.sc.c4}`);
  if (r.json) console.log(`   json: ${r.json}`);
  if (r.idx < 8) console.log(`   head: ${r.head}`);
}
