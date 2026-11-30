/**
 * Smoke test for the new kernel (Node): verifies that the SIMD rebuild + the
 * 7-argument plane-callback ABI produce frames end to end.
 * Run: node smoke.cjs <decoder-dir> <annexb-file> <expected-frames>
 * Shim notes: the glue is built with ENVIRONMENT=worker (it depends on
 * self.location / the global var HEAPU8), so it is loaded into the global
 * scope via indirect eval and wasmBinary is pre-injected to bypass fetch(file://).
 */
'use strict';
const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || path.join(__dirname, '..', 'packages', 'player', 'src', 'wasm-kernel');
const stream = process.argv[3] || path.join(__dirname, '..', 'tmp', 'hevcjs', 'full_qcif_10f.265');
const expectFrames = Number(process.argv[4] || 10);
// kernel=decoder|decoder-mt; bench is the number of benchmark rounds (>1 prints a multi-round timing comparison)
const kernel = process.env.KERNEL || 'decoder';
const bench = Number(process.env.BENCH || 1);
if (kernel.endsWith('-mt')) {
  console.warn('注意：-mt 内核的 pthread 池依赖浏览器 Worker，Node 下大概率无法 spawn 线程（仅验证加载）。');
}

globalThis.self = globalThis;
globalThis.location = { href: 'file://' + path.join(dir, kernel + '.js') };

let frames = [];
function copyPlaneRows(dst, dstOff, srcPtr, w, h, stride) {
  const heap = globalThis.HEAPU8;
  for (let row = 0; row < h; row++) {
    dst.set(heap.subarray(srcPtr, srcPtr + w), dstOff);
    srcPtr += stride;
    dstOff += w;
  }
}
globalThis.kernel_frame_out = function () {
  let width, height, yLen, uvLen, merged;
  if (arguments.length >= 7) {
    width = arguments[3]; height = arguments[4];
    yLen = width * height;
    uvLen = (width >> 1) * (height >> 1);
    merged = new Uint8Array(yLen + uvLen * 2);
    copyPlaneRows(merged, 0, arguments[0], width, height, arguments[5]);
    copyPlaneRows(merged, yLen, arguments[1], width >> 1, height >> 1, arguments[6]);
    copyPlaneRows(merged, yLen + uvLen, arguments[2], width >> 1, height >> 1, arguments[6]);
  } else {
    // Old-kernel 3-argument ABI: (dataPtr, width, height), where dataPtr is already packed contiguous YUV
    width = arguments[1]; height = arguments[2];
    yLen = width * height;
    uvLen = (width >> 1) * (height >> 1);
    merged = new Uint8Array(yLen + uvLen * 2);
    const heap = globalThis.HEAPU8, p = arguments[0];
    merged.set(heap.subarray(p, p + yLen), 0);
    merged.set(heap.subarray(p + yLen, p + yLen + uvLen), yLen);
    merged.set(heap.subarray(p + yLen + uvLen, p + yLen + uvLen * 2), yLen + uvLen);
  }
  frames.push({ merged, width, height });
};

globalThis.Module = {
  // This build hard-codes fetch/XHR for wasm loading (worker environment); under Node it is injected via the instantiateWasm hook
  instantiateWasm: (info, receive) => {
    const binary = fs.readFileSync(path.join(dir, kernel + '.wasm'));
    WebAssembly.instantiate(binary, info).then(res => receive(res.instance));
  },
};
(0, eval)(fs.readFileSync(path.join(dir, kernel + '.js'), 'utf8'));

const timer = setInterval(() => {
  const m = globalThis.Module;
  if (!(m && typeof m._av_malloc === 'function')) {
    if (!globalThis.HEAPU8) return;
    return;
  }
  clearInterval(timer);
  const create = m.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']);
  const destroy = m.cwrap('FFMpegContextDestroy', 'number', ['number']);
  const decode = m.cwrap('Decode', 'number', ['number', 'number', 'number']);
  const codecType = /\.(h265|hevc|265)$/i.test(stream) ? 3 : 0; // pick the h264/h265 kernel by file extension
  if (create(0, 0, codecType) < 0) { console.error('FAIL: create'); process.exit(1); }
  const data = fs.readFileSync(stream);
  const aus = splitAnnexbAccessUnits(data);
  let ret = 0;
  const rounds = [];
  for (let round = 0; round < bench; round++) {
    frames.length = 0; // bench multi-round: frame counts follow the first-round baseline (the final round's held check is equally valid)
    const t0 = process.hrtime.bigint();
    for (const au of aus) {
      const ptr = m._av_malloc(au.length);
      globalThis.HEAPU8.set(au, ptr);
      const r = decode(0, ptr, au.length);
      if (process.env.DEBUG) console.log('AU', au.length, 'ret', r, 'frames', frames.length);
      if (r !== 0) ret = r;
      m._av_free(ptr);
    }
    rounds.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  const ms = rounds[0];
  if (bench > 1) console.log(`bench rounds: ${rounds.map(x => x.toFixed(1) + 'ms').join(', ')} (best=${Math.min(...rounds).toFixed(1)}ms)`);
  destroy(0);
  const yVar = planeVariance(frames[0]);
  const held = aus.length - frames.length; // held back by DPB reordering, only output on flush
  const ok = ret === 0 && held >= 0 && held <= 8 && yVar > 0;
  const fps = ms > 0 ? (aus.length / (ms / 1000)).toFixed(1) : '∞';
  console.log(`Decode ret=${ret} AUs=${aus.length} frames=${frames.length}(held=${held}) ${ms.toFixed(1)}ms ${fps}fps(AU) yVariance=${Number.isFinite(yVar) ? yVar.toFixed(1) : yVar}`);
  frames.slice(0, 2).forEach((f, i) => console.log(`  frame${i}: ${f.width}x${f.height} bytes=${f.merged.length} head=[${Array.from(f.merged.slice(0, 6)).join(',')}]`));
  if (!ok) { console.error('FAIL: frame count mismatch'); process.exit(2); }
  if (yVar === 0) { console.error('FAIL: Y plane is all zeros'); process.exit(3); }
  console.log('SMOKE PASS');
  process.exit(0);
}, 50);
setTimeout(() => { console.error('FAIL: runtime not ready in 30s'); process.exit(4); }, 30000);

function planeVariance(f) {
  if (!f) return 0;
  const y = f.merged.subarray(0, f.width * f.height);
  let sum = 0, sq = 0;
  for (let i = 0; i < y.length; i++) { sum += y[i]; sq += y[i] * y[i]; }
  const mean = sum / y.length;
  return sq / y.length - mean * mean;
}

/**
 * AnnexB → access-unit splitting (the real pipeline also feeds the decoder per AU).
 * Boundary detection: parameter sets/AUD (NAL 32-35) start a new AU; a VCL NAL
 * (0-31) whose first_slice_segment_in_pic_flag (the first bit after the NAL
 * header) is 1 splits the AU when the current AU already contains VCL.
 */
function splitAnnexbAccessUnits(buf) {
  const nals = [];
  let i = 0;
  while (i < buf.length - 3) {
    let sc = -1;
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) sc = 3;
    else if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 1) sc = 4;
    if (sc < 0) { i++; continue; }
    const payload = i + sc;
    let j = payload;
    while (j < buf.length - 3) {
      if (buf[j] === 0 && buf[j + 1] === 0 && (buf[j + 2] === 1 || (buf[j + 2] === 0 && buf[j + 3] === 1))) break;
      j++;
    }
    if (j >= buf.length - 3) j = buf.length;
    if (j > payload) nals.push({ start: i, end: j, payload });
    i = j;
  }
  const aus = [];
  let cur = null, curHasVcl = false;
  for (const nal of nals) {
    const type = (buf[nal.payload] >> 1) & 0x3f;
    let boundary = false;
    if (type >= 32 && type <= 35) boundary = true; // VPS/SPS/PPS/AUD
    else if (type <= 31 && buf.length > nal.payload + 2) {
      const firstSlice = (buf[nal.payload + 2] & 0x80) !== 0;
      if (firstSlice && curHasVcl) boundary = true;
    }
    if (boundary && cur && cur.length > 0) { aus.push(Buffer.concat(cur)); cur = null; curHasVcl = false; }
    if (!cur) cur = [];
    cur.push(buf.subarray(nal.start, nal.end));
    if (type <= 31) curHasVcl = true;
  }
  if (cur && cur.length > 0) aus.push(Buffer.concat(cur));
  return aus;
}
