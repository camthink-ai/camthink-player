/** 回放实抓的 Hailo 流：按原始到达顺序、20msg/s 逐条下发，循环从首个 IDR 开始。 */
import { WebSocketServer } from 'ws';
import fs from 'node:fs';

const dump = fs.readFileSync(new URL('./hailo-main.bin', import.meta.url));
const msgs = [];
for (let o = 0; o + 4 <= dump.length;) {
  const len = dump.readUInt32BE(o); o += 4;
  msgs.push(dump.subarray(o, o + len)); o += len;
}
const firstIdr = msgs.findIndex(m => m[4] === 0x00); // b4=0 → 关键帧
console.log(`loaded ${msgs.length} msgs, first IDR at #${firstIdr}`);

const wss = new WebSocketServer({ host: '127.0.0.1', port: 18081 });
wss.on('connection', ws => {
  let i = firstIdr;
  console.log('client connected, replay from #%d', i);
  const timer = setInterval(() => {
    if (ws.readyState !== 1) { clearInterval(timer); return; }
    ws.send(msgs[i], { binary: true });
    i = (i + 1) % msgs.length;
    if (i === 0) i = firstIdr; // 回到首个 IDR
  }, 50);
  ws.on('close', () => clearInterval(timer));
});
console.log('replay server on ws://127.0.0.1:18081');
