/**
 * FFmpeg 实时编码推流：摄像头相同编码配置共享进程，其他输入各自启动进程。
 * 输入源：pattern（测试画面）/ camera（Windows DirectShow）/ file（dumps 目录循环编码）。
 */

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { appendFrame } from './frame-logs.ts';
import { createAuParser, describeAu, wrapAu, type AdapterName, type CodecName } from './annexb.ts';

interface CameraStream { child: ChildProcess; clients: Set<(au: Buffer) => void>; idleTimer?: ReturnType<typeof setTimeout>; }
const cameraStreams = new Map<string, CameraStream>();
const children = new Set<ChildProcess>();
process.once('exit', () => { for (const child of children) child.kill(); });
const sockets = new WeakMap<(au: Buffer) => void, WebSocket>();

const allowedAdapters: ReadonlySet<string> = new Set(['annexb', 'avcc']);

function numberParam(params: URLSearchParams, key: string, fallback: number, min: number, max: number): number {
  const value = Number(params.get(key) ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`invalid ${key}`);
  return value;
}

export function startLiveStream(ws: WebSocket, params: URLSearchParams, dumps: string) {
  let child: ChildProcess;
  try {
    const source = params.get('source') || 'pattern';
    const codec = (params.get('codec') || 'h264') as CodecName;
    const adapter = (params.get('adapter') || 'annexb') as AdapterName;
    if (!['pattern', 'camera', 'file'].includes(source) || !['h264', 'h265'].includes(codec) || !allowedAdapters.has(adapter)) throw new Error('invalid source, codec or adapter');
    const fps = numberParam(params, 'fps', 25, 1, 60);
    const width = numberParam(params, 'width', 640, 160, 3840);
    const height = numberParam(params, 'height', 360, 120, 2160);
    const bitrate = numberParam(params, 'bitrate', 1000, 100, 30000);
    const gop = numberParam(params, 'gop', fps * 2, 1, 600);
    const dropEvery = numberParam(params, 'dropEvery', 0, 0, 10000);
    const disconnectAfter = numberParam(params, 'disconnectAfter', 0, 0, 86400);
    if (width % 2 || height % 2) throw new Error('width and height must be even');
    const input: string[] = [];
    if (source === 'pattern') input.push('-re', '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=${fps}`);
    else if (source === 'camera') {
      const device = params.get('device');
      if (!device || device.length > 200 || /[\r\n]/.test(device)) throw new Error('camera name required');
      if (process.platform !== 'win32') throw new Error('camera input currently requires Windows DirectShow');
      input.push('-f', 'dshow', '-i', `video=${device}`);
    } else {
      const file = params.get('file') || '';
      if (!file || path.basename(file) !== file) throw new Error('file must be a filename in dumps');
      const filePath = path.join(dumps, file);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error('input file not found in dumps');
      input.push('-re', '-stream_loop', '-1', '-i', filePath);
    }
    const encoder = codec === 'h264' ? 'libx264' : 'libx265';
    const options = codec === 'h264' ? ['-x264-params', 'aud=1:repeat-headers=1:threads=1:sliced-threads=0'] : ['-x265-params', 'aud=1:repeat-headers=1:log-level=error:pools=1:frame-threads=1'];
    const args = ['-hide_banner', '-loglevel', 'warning', ...input, '-an', '-vf', `scale=${width}:${height}:out_range=tv,fps=${fps}`, '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-c:v', encoder, '-preset', 'ultrafast', '-tune', 'zerolatency', '-b:v', `${bitrate}k`, '-g', String(gop), '-bf', '0', ...options, '-f', codec === 'h264' ? 'h264' : 'hevc', 'pipe:1'];
    const captureId = params.get('capture');
    const connectionId = randomUUID();
    let tick = 0;
    // A new subscriber must start at an IDR, which contains repeated codec headers.
    let waitingForKeyframe = source === 'camera';
    let unsubscribe = () => {};
    const disconnectTimer = disconnectAfter ? setTimeout(() => { if (ws.readyState === 1) ws.close(1011, 'injected disconnect'); }, disconnectAfter * 1000) : null;
    const sendAu = (au: Buffer) => {
      if (ws.readyState !== 1) return;
      if (waitingForKeyframe) {
        if (!describeAu(au, codec).keyframe) return;
        waitingForKeyframe = false;
      }
      if (ws.bufferedAmount > 8 * 1024 * 1024) { ws.close(1011, 'client too slow'); return; }
      const frame = tick++;
      const dropped = Boolean(dropEvery && (frame + 1) % dropEvery === 0);
      const pts90k = Math.round(frame * 90000 / fps);
      if (captureId) appendFrame(captureId, { time: new Date().toISOString(), connectionId, sequence: frame, codec, adapter, pts90k, bytes: au.length, ...describeAu(au, codec), outcome: dropped ? 'injected-drop' : 'send-attempt' });
      if (!dropped) ws.send(wrapAu(au, adapter, codec, pts90k), { binary: true });
    };
    const key = source === 'camera' ? JSON.stringify(args) : null;
    let stream = key ? cameraStreams.get(key) : undefined;
    if (!stream) {
      child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(child);
      child.once('close', () => children.delete(child));
      stream = { child, clients: new Set() };
      const current = stream;
      if (key) cameraStreams.set(key, current);
      let stderr = '';
      const closeClients = (reason: string) => {
        if (key && cameraStreams.get(key) === current) cameraStreams.delete(key);
        for (const client of current.clients) {
          const socket = sockets.get(client);
          if (socket?.readyState === 1) socket.close(1011, reason);
        }
      };
      const parser = createAuParser(codec, au => { for (const client of current.clients) client(au); });
      child.stdout!.on('data', chunk => { try { parser.push(chunk); } catch (e) { console.error('[live]', e instanceof Error ? e.message : e); closeClients('stream parse failed'); child.kill(); } });
      child.stderr!.on('data', data => { stderr = (stderr + data.toString()).slice(-4000); });
      child.on('error', e => { console.error('[live] FFmpeg:', e.message); closeClients('FFmpeg unavailable'); });
      child.on('close', code => { if (current.idleTimer) clearTimeout(current.idleTimer); if (key && cameraStreams.get(key) === current) cameraStreams.delete(key); if (current.clients.size) { console.error('[live] FFmpeg exited', code, stderr); closeClients('FFmpeg exited; check server log'); } });
    }
    const current = stream;
    if (current.idleTimer) { clearTimeout(current.idleTimer); current.idleTimer = undefined; }
    current.clients.add(sendAu);
    sockets.set(sendAu, ws);
    unsubscribe = () => {
      if (!current.clients.delete(sendAu)) return;
      sockets.delete(sendAu);
      if (!current.clients.size) {
        if (key) {
          // Allow immediate reconnects to reuse the camera before releasing it.
          current.idleTimer = setTimeout(() => {
            if (cameraStreams.get(key) === current) cameraStreams.delete(key);
            current.child.kill();
          }, 1000);
        } else current.child.kill();
      }
    };
    ws.on('close', () => { if (disconnectTimer) clearTimeout(disconnectTimer); unsubscribe(); });
    ws.on('error', () => unsubscribe());
    console.log(`[live] ${source} ${codec} ${width}x${height} ${fps}fps ${adapter}`);
  } catch (e) { console.error('[live]', e instanceof Error ? e.message : e); ws.close(1008, String(e instanceof Error ? e.message : e).slice(0, 120)); }
}

export function listCameras(callback: (cameras: string[]) => void) {
  if (process.platform !== 'win32') return callback([]);
  const p = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { windowsHide: true });
  let output = '';
  p.stderr.on('data', d => { output += d.toString(); });
  p.on('error', () => callback([]));
  p.on('close', () => callback([...output.matchAll(/\] "([^"\r\n]+)" \((?:video|none)\)/g)].map(m => m[1])));
}
