// Offline kernel-only benchmark. Set BENCH_STREAM_URL to a WebSocket video
// source; raw frames are retained in memory only and never written to disk.
import fs from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createBuiltinAdapter } from '../../../../packages/player/dist/index.js';

const url = process.env.BENCH_STREAM_URL;
const inputFile = process.env.BENCH_INPUT_FILE;
if (!url && !inputFile) throw new Error('Set BENCH_STREAM_URL or BENCH_INPUT_FILE');
const headerBytes = Number(process.env.BENCH_HEADER_BYTES ?? 0);
const seconds = Number(process.env.BENCH_SECONDS ?? 8);
const frames = [];
let bytes = 0;
if (inputFile) {
  const codecFormat = process.env.BENCH_CODEC === 'h264' ? 'h264' : 'hevc';
  const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
  const probe = spawnSync(ffprobe, ['-v', 'error', '-f', codecFormat, '-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=pos,size', '-of', 'json', inputFile], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (probe.status !== 0) throw new Error(`ffprobe failed: ${probe.stderr || probe.error?.message || probe.status}`);
  const source = fs.readFileSync(inputFile);
  const packets = JSON.parse(probe.stdout).packets ?? [];
  for (const packet of packets) {
    const offset = Number(packet.pos);
    const size = Number(packet.size);
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || size <= 0 || offset + size > source.length) continue;
    frames.push({
      codec: process.env.BENCH_CODEC === 'h265' ? 'h265' : 'h264',
      data: new Uint8Array(source.buffer, source.byteOffset + offset, size),
      nalus: [],
      keyframe: String(packet.flags ?? '').includes('K'),
      seq: frames.length,
    });
  }
  bytes = source.byteLength;
} else {
  const adapter = createBuiltinAdapter({ name: 'avcc', options: { headerBytes } });
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    let timer;
    socket.onopen = () => { timer = setTimeout(() => socket.close(), seconds * 1000); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('WebSocket connection failed')); };
    socket.onmessage = event => {
      if (!(event.data instanceof ArrayBuffer)) return;
      for (const frame of adapter.push(new Uint8Array(event.data))) {
        frames.push(frame);
        bytes += frame.data.byteLength;
        if (bytes > 64 * 1024 * 1024) socket.close();
      }
    };
    socket.onclose = () => { clearTimeout(timer); resolve(); };
  });
}
const firstKey = inputFile ? 0 : frames.findIndex(frame => frame.keyframe && frame.nalus.some(n => n.type === (frame.codec === 'h265' ? 33 : 7)));
if (!inputFile && firstKey < 0) throw new Error('No keyframe with SPS received during capture');
const captured = inputFile ? frames : frames.slice(firstKey);
if (captured.length === 0) throw new Error('No access units found in input');
const codec = process.env.BENCH_CODEC ?? captured[0].codec;
let outputFrames = 0;
let dimensions;
const compareNative = process.env.BENCH_COMPARE_NATIVE === '1';
const wasmHashes = [];
let wasmHashMs = 0;
const wasm = fs.readFileSync(new URL('../../../../packages/player/dist/wasm-kernel/decoder.wasm', import.meta.url));
const script = fs.readFileSync(new URL('../../../../packages/player/dist/wasm-kernel/decoder.js', import.meta.url), 'utf8');
let runtimeReady;
const ready = new Promise(resolve => { runtimeReady = resolve; });
const context = vm.createContext({
  console, performance, WebAssembly, URL, TextDecoder, TextEncoder, setTimeout, clearTimeout,
  self: { location: { href: 'http://localhost/decoder.js' }, thread_callback: (ptr, width, height) => {
    outputFrames++; dimensions = { width, height };
    if (compareNative) {
      const started = performance.now();
      wasmHashes.push(createHash('sha256').update(new Uint8Array(context.HEAPU8.buffer, ptr, width * height * 3 / 2)).digest('hex'));
      wasmHashMs += performance.now() - started;
    }
  } },
  Module: {
    instantiateWasm(imports, callback) { WebAssembly.instantiate(wasm, imports).then(({ instance }) => callback(instance)); return {}; },
    onRuntimeInitialized: runtimeReady,
  },
});
vm.runInContext(script, context, { filename: 'decoder.js' });
await ready;
const create = context.Module.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']);
const decode = context.Module.cwrap('Decode', 'number', ['number', 'number', 'number']);
if (create(1920, 1080, codec === 'h265' ? 3 : 0) < 0) throw new Error('WASM decoder initialization failed');
let errors = 0;
const durations = [];
for (const frame of captured) {
  const ptr = context.Module._av_malloc(frame.data.length);
  if (!ptr) throw new Error('WASM allocation failed');
  context.HEAPU8.set(frame.data, ptr);
  const start = performance.now();
  if (decode(1920, ptr, frame.data.length) < 0) errors++;
  durations.push(performance.now() - start);
  context.Module._av_free(ptr);
}
durations.sort((a, b) => a - b);
const totalMs = durations.reduce((a, b) => a + b, 0);
const decodeMsWithoutHashing = Math.max(0, totalMs - wasmHashMs);
const report = { codec, inputFile: inputFile ?? null, inputBytes: bytes, captureSeconds: inputFile ? null : seconds, inputFrames: captured.length, capturedInputFps: inputFile ? null : +(captured.length / seconds).toFixed(1), outputFrames, dimensions, errors, totalDecodeMs: Math.round(totalMs), meanDecodeMs: +(totalMs / durations.length).toFixed(2), p95DecodeMs: +durations[Math.floor((durations.length - 1) * 0.95)].toFixed(2), kernelOutputFps: +(outputFrames * 1000 / totalMs).toFixed(1), ...(compareNative ? { wasmHashMs: +wasmHashMs.toFixed(1), meanDecodeMsWithoutHashing: +(decodeMsWithoutHashing / durations.length).toFixed(2), kernelOutputFpsWithoutHashing: +(outputFrames * 1000 / decodeMsWithoutHashing).toFixed(1) } : {}) };
if (compareNative && dimensions) {
  const proc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-threads', '1', '-f', codec === 'h265' ? 'hevc' : 'h264', '-i', 'pipe:0', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
  let pending = Buffer.alloc(0), warningLines = 0, missingReferences = 0;
  const nativeHashes = [];
  const size = dimensions.width * dimensions.height * 3 / 2;
  proc.stdout.on('data', chunk => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= size) {
      nativeHashes.push(createHash('sha256').update(pending.subarray(0, size)).digest('hex'));
      pending = pending.subarray(size);
    }
  });
  proc.stderr.on('data', chunk => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      warningLines++;
      if (line.includes('Could not find ref')) missingReferences++;
    }
  });
  let nativeError;
  proc.on('error', error => { nativeError = error.message; });
  for (const frame of captured) proc.stdin.write(Buffer.from(frame.data));
  proc.stdin.end();
  const nativeExit = await new Promise(resolve => {
    proc.on('close', (code, signal) => resolve({ code, signal }));
  });
  const nativePartialBytes = pending.length;
  const rows = wasmHashes.length + 1;
  const columns = nativeHashes.length + 1;
  const lcs = new Uint16Array(rows * columns);
  let sameIndexMatches = 0;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < columns; j++) {
      if (wasmHashes[i - 1] === nativeHashes[j - 1]) {
        lcs[i * columns + j] = lcs[(i - 1) * columns + (j - 1)] + 1;
        if (i === j) sameIndexMatches++;
      } else {
        lcs[i * columns + j] = Math.max(lcs[(i - 1) * columns + j], lcs[i * columns + (j - 1)]);
      }
    }
  }
  Object.assign(report, { nativeExit: nativeExit.code, nativeSignal: nativeExit.signal, nativeFrames: nativeHashes.length, nativePartialBytes, sameIndexMatches, sequenceAlignedMatches: lcs[rows * columns - 1], wasmFramesWithoutNativeMatch: wasmHashes.length - lcs[rows * columns - 1], nativeFramesWithoutWasmMatch: nativeHashes.length - lcs[rows * columns - 1], nativeWarnings: warningLines, missingReferenceWarnings: missingReferences, ...(nativeError ? { nativeError } : {}) });
}
console.log(JSON.stringify(report, null, 2));
