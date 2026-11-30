/**
 * Audio endpoints: /audio/stream sends a 440Hz PCM test tone; /audio/talk counts uplink talkback bytes.
 */

import type { RawData, WebSocket } from 'ws';

/** Handle an audio connection; non-audio paths return false for other modules to handle. */
export function handleAudioConnection(ws: WebSocket, pathname: string): boolean {
  if (pathname === '/audio/stream') {
    const rate = 48000;
    const chunk = new Int16Array(480); // 10ms
    let phase = 0;
    const t = setInterval(() => {
      if (ws.readyState !== 1) { clearInterval(t); return; }
      for (let i = 0; i < chunk.length; i++) {
        chunk[i] = Math.round(Math.sin(phase) * 8000);
        phase += (2 * Math.PI * 440) / rate;
      }
      ws.send(Buffer.from(chunk.buffer), { binary: true });
    }, 10);
    ws.on('close', () => clearInterval(t));
    return true;
  }
  if (pathname === '/audio/talk') {
    let bytes = 0;
    const byteLength = (d: RawData): number => Buffer.isBuffer(d) ? d.length : d instanceof ArrayBuffer ? d.byteLength : d.reduce((s, b) => s + b.length, 0);
    ws.on('message', (d: RawData, b: boolean) => { if (b) bytes += byteLength(d); });
    ws.on('close', () => console.log('[testbed] talk ended, uplink bytes=' + bytes));
    ws.on('ping', () => {});
    return true;
  }
  return false;
}
