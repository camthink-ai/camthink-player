/**
 * 新内核冒烟测试（Node）：验证 SIMD 重编 + 7 参平面回调 ABI 端到端可出帧。
 * 运行：node smoke.cjs <decoder-dir> <annexb-file> <expected-frames>
 * 垫片说明：胶水为 ENVIRONMENT=worker（依赖 self.location / 全局 var HEAPU8），
 * 用间接 eval 在全局作用域加载 + 预注入 wasmBinary 绕过 fetch(file://)。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || path.join(__dirname, '..', 'packages', 'player', 'src', 'wasm-kernel');
const stream = process.argv[3] || path.join(__dirname, '..', 'tmp', 'hevcjs', 'full_qcif_10f.265');
const expectFrames = Number(process.argv[4] || 10);
// kernel=decoder|decoder-mt；bench 为基准循环次数（>1 时输出多轮耗时对比）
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
    // 旧内核 3 参 ABI：(dataPtr, width, height)，dataPtr 已是连续打包 YUV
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
  // 该构建的 wasm 加载路径硬编码 fetch/XHR（worker 环境），Node 下用 instantiateWasm 钩子注入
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
  const codecType = /\.(h265|hevc|265)$/i.test(stream) ? 3 : 0; // 按文件后缀选 h264/h265 内核
  if (create(0, 0, codecType) < 0) { console.error('FAIL: create'); process.exit(1); }
  const data = fs.readFileSync(stream);
  const aus = splitAnnexbAccessUnits(data);
  let ret = 0;
  const rounds = [];
  for (let round = 0; round < bench; round++) {
    frames.length = 0; // bench 多轮：帧计数按首轮口径（末轮 held 判定同样有效）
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
  const held = aus.length - frames.length; // DPB 重排滞留，需 flush 才输出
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
 * AnnexB → 访问单元切分（真实管道同样按 AU 送解码器）。
 * 边界判定：参数集/AUD（NAL 32-35）开启新 AU；VCL NAL（0-31）的
 * first_slice_segment_in_pic_flag（NAL 头后首 bit）为 1 且当前 AU 已含 VCL 时切分。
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
