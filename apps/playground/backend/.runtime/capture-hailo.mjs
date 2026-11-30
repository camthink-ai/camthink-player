/** Capture the raw WS stream of a Hailo-family camera: [u32 BE len][msg]... serialized to disk for offline analysis. */
import WebSocket from 'ws';
import fs from 'node:fs';

const URL_ = process.argv[2] || 'wss://192.168.67.216/api/v1/h264/main?token=dFeAMhBMnFoImU3wmdOvGsC9woTTGqNQq3SOOz7wPyo&reconnect=0';
const DURATION = Number(process.argv[3] || 15000);
const OUT = process.argv[4] || 'hailo-dump.bin';

const ws = new WebSocket(URL_, { rejectUnauthorized: false, handshakeTimeout: 8000 });
const msgs = [];
const t0 = Date.now();
let bytes = 0;
ws.on('open', () => console.log('[open]', new Date().toISOString()));
ws.on('message', (data, isBinary) => {
  if (!isBinary) { console.log('[text]', data.toString().slice(0, 300)); return; }
  msgs.push(Buffer.from(data));
  bytes += data.length;
});
ws.on('error', e => console.error('[error]', e.message));
ws.on('close', (c, r) => console.log('[close]', c, String(r).slice(0, 120)));

setTimeout(() => {
  const total = msgs.reduce((s, m) => s + 4 + m.length, 0);
  const buf = Buffer.alloc(total);
  let o = 0;
  for (const m of msgs) { buf.writeUInt32BE(m.length, o); m.copy(buf, o + 4); o += 4 + m.length; }
  fs.writeFileSync(OUT, buf);
  console.log(`captured ${msgs.length} msgs, ${bytes} bytes in ${Date.now() - t0}ms -> ${OUT}`);
  process.exit(0);
}, DURATION);
