/** Rebuild Annex B raw streams from a dump: arrival.bin (arrival order) and pts.bin (PTS-sorted), for ffmpeg decode comparison. */
import fs from 'node:fs';

const dump = fs.readFileSync(process.argv[2] || '.runtime/hailo-main.bin');
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}

function toAu(m) {
  // tail: [0x80][4B len][NAL]
  let marker = -1;
  for (let i = m.length - 5; i >= 18; i--) {
    if (m[i] === 0x80 && i + 5 + m.readUInt32BE(i + 1) === m.length) { marker = i; break; }
  }
  if (marker < 0) return null;
  const parts = [];
  // parameter-set region: [4B len][VPS/SPS/PPS]
  let off = 18;
  while (off + 4 <= marker) {
    const len = m.readUInt32BE(off);
    if (len <= 0 || len > 4096 || off + 4 + len > marker) break;
    const t = (m[off + 4] >> 1) & 0x3f;
    if (t < 32 || t > 34) break;
    parts.push(Buffer.from([0, 0, 0, 1]), m.subarray(off + 4, off + 4 + len));
    off += 4 + len;
  }
  parts.push(Buffer.from([0, 0, 0, 1]), m.subarray(marker + 5));
  return Buffer.concat(parts);
}

const recs = msgs.map((m, i) => ({ i, pts: m.readUInt32BE(6), au: toAu(m) })).filter(r => r.au);
fs.writeFileSync('.runtime/arrival.hevc', Buffer.concat(recs.map(r => r.au)));
fs.writeFileSync('.runtime/pts-sorted.hevc', Buffer.concat([...recs].sort((a, b) => a.pts - b.pts).map(r => r.au)));
console.log(`arrival: ${recs.length} AU, pts-sorted: ${recs.length} AU`);
