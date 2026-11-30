/** Replay a real captured Hailo stream: send message by message at 20msg/s in the original arrival order, looping from the first IDR. */
import { WebSocketServer } from 'ws';
import fs from 'node:fs';

const dump = fs.readFileSync(new URL('./hailo-main.bin', import.meta.url));
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}
const firstIdr = msgs.findIndex(m => m[4] === 0x00); // b4=0 → keyframe
console.log(`loaded ${msgs.length} msgs, first IDR at #${firstIdr}`);

const wss = new WebSocketServer({ host: '127.0.0.1', port: 18081 });
wss.on('connection', ws => {
  let i = firstIdr;
  console.log('client connected, replay from #%d', i);
  const timer = setInterval(() => {
    if (ws.readyState !== 1) { clearInterval(timer); return; }
    ws.send(msgs[i], { binary: true });
    i = (i + 1) % msgs.length;
    if (i === 0) i = firstIdr; // back to the first IDR
  }, 50);
  ws.on('close', () => clearInterval(timer));
});
console.log('replay server on ws://127.0.0.1:18081');
