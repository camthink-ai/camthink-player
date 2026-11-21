/**
 * player testbed：假设备服务器入口。
 * - HTTP：/api/*（健康检查、摄像头列表、帧日志）、/dist/*（播放器构建产物）、
 *   /legacy/* 与 /probe-kernel.js（历史对照与 WASM 内核探针）
 * - WS：/stream（裸流 dump 推流）、/live（FFmpeg 实时编码）、/audio/*（测试音与对讲）
 *
 * dump 生成（ffmpeg）：
 *   ffmpeg -i input.mp4 -an -c:v copy -bsf:v h264_mp4toannexb -f h264 dumps/sample.h264
 *   ffmpeg -i input.mp4 -an -c:v copy -bsf:v hevc_mp4toannexb -f hevc dumps/sample.h265
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket as RawWebSocket, type WebSocket } from 'ws';
import { startLiveStream, listCameras } from './live.ts';
import { reapOrphanFfmpegs } from './ffmpeg-pids.ts';
import { startDumpStream } from './dump-stream.ts';
import { handleAudioConnection } from './audio.ts';
import { readFrames } from './frame-logs.ts';

reapOrphanFfmpegs();

const directory = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(directory, '..');
const PORT = Number(process.env.PORT || 18080);
const DUMPS = path.join(PACKAGE_ROOT, 'dumps');
const PLAYER_ROOT = path.resolve(process.env.CT_PLAYER_ROOT || path.join(PACKAGE_ROOT, '..', '..', '..', 'packages', 'player'));
const PLAYER_DIST = path.join(PLAYER_ROOT, 'dist');

// ---- HTTP 静态服务 ----

const MIME: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.map': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  let filePath: string | null = null;
  if (url.pathname === '/api/frame-log') {
    const data = readFrames(url.searchParams.get('capture'));
    res.writeHead(data ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data ?? { error: 'No frame metadata available (empty, expired or unknown session).' }));
    return;
  }
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/api/cameras') {
    listCameras((cameras, error) => { res.writeHead(error ? 503 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify({ cameras, ...(error ? { error } : {}) })); });
    return;
  }
  if (url.pathname === '/probe-kernel.js') {
    filePath = path.join(PACKAGE_ROOT, 'probe-kernel.js');
  } else if (url.pathname.startsWith('/legacy/')) {
    filePath = path.join(PACKAGE_ROOT, 'legacy', path.normalize(url.pathname.slice('/legacy/'.length)));
  } else if (url.pathname.startsWith('/dist/')) {
    filePath = path.join(PLAYER_DIST, path.normalize(url.pathname.slice('/dist/'.length)));
  }
  if (!filePath) {
    res.writeHead(404).end('not found');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  });
});

// ---- WS ----

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
  const { pathname } = new URL(req.url ?? '/', `http://${req.headers.host}`);
  if (pathname.startsWith('/cam/')) { proxyCameraWs(req, socket, head); return; }
  if (!['/stream', '/live', '/audio/stream', '/audio/talk'].includes(pathname)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

/**
 * 实验用相机 WS 反向代理：/cam/<远端路径>?<query> → wss://<CAM_PROXY_TARGET>/<远端路径>?<query>
 * 绕过浏览器对自签名证书的拒绝（后端侧 rejectUnauthorized:false）。
 */
const CAM_PROXY_TARGET = process.env.CAM_PROXY_TARGET || 'wss://192.168.67.216';

function proxyCameraWs(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
  const u = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const target = new URL(u.pathname.replace(/^\/cam/, '') + u.search, CAM_PROXY_TARGET);
  const upstream = new RawWebSocket(target, { rejectUnauthorized: false, handshakeTimeout: 8000 });
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    for (const s of [upstream]) { try { s.close(); } catch { /* ignore */ } }
    try { socket.destroy(); } catch { /* ignore */ }
  };
  upstream.on('open', () => {
    if (closed) return;
    wss.handleUpgrade(req, socket, head, ws => {
      ws.on('message', (data, isBinary) => { if (upstream.readyState === RawWebSocket.OPEN) upstream.send(data, { binary: isBinary }); });
      upstream.on('message', (data, isBinary) => { if (ws.readyState === RawWebSocket.OPEN) ws.send(data, { binary: isBinary }); });
      ws.on('close', done);
      ws.on('error', done);
    });
  });
  upstream.on('close', () => { if (!closed) { closed = true; try { socket.destroy(); } catch { /* ignore */ } } });
  upstream.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } });
}

wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
  const u = new URL(req.url ?? '/', `http://${req.headers.host}`);
  if (handleAudioConnection(ws, u.pathname)) return;
  if (u.pathname === '/live') { startLiveStream(ws, u.searchParams, DUMPS); return; }
  startDumpStream(ws, u.searchParams, DUMPS);
});

fs.mkdirSync(DUMPS, { recursive: true });
const HOST = process.env.HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log(`[player testbed] http://${HOST}:${PORT}`);
  console.log(`[player testbed] player dist: ${PLAYER_DIST}`);
  console.log(`[player testbed] dumps: ${DUMPS}（放入 .h264/.h265 裸流文件后即可播放）`);
});
