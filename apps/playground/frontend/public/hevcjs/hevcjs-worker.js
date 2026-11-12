/**
 * hevc.js 实验解码 Worker（classic worker：Emscripten 胶水需要 importScripts）。
 * 解码器资产来自 lid-labs/hevc.js（自研单线程 SIMD HEVC 解码器，~337KB wasm）。
 *
 * 协议：
 *   主线程 → worker: {type:'init'} | {type:'decode', data:ArrayBuffer, seq} | {type:'recycle', yuv:ArrayBuffer}
 *   worker → 主线程: {type:'ready'} | {type:'frame', seq, yuv, width, height}
 *                | {type:'decode-done', seq, decodeMs, frames} | {type:'error', message}
 *
 * seq 原样回传：设备按解码序推流，主线程需要 seq→pts90k 映射做显示重排。
 *
 * 帧输出：连续打包 I420 8bit [Y|U|V]（stride=width，>8bit 右移截位），
 * transferable 回传，缓冲由主线程画完后 recycle 寄回复用。
 */

/* eslint-disable no-redeclare */
var POOL_MAX = 8;
var pool = [];

var api = null;
var dec = 0;
var layout = null;
var framePtr = 0;
var countPtr = 0;

function post(msg, transfer) {
  self.postMessage(msg, transfer || []);
}

function takeBuffer(total) {
  for (var i = 0; i < pool.length; i++) {
    if (pool[i].byteLength === total) return new Uint8Array(pool.splice(i, 1)[0]);
  }
  return new Uint8Array(total);
}

/** "y:8,cb:12,...,_size:88" → 偏移表（内核自报 ABI，避免硬编码结构体布局）。 */
function parseLayout(text) {
  var out = { size: 0 };
  text.split(',').forEach(function (kv) {
    var p = kv.split(':');
    out[p[0].trim()] = Number(p[1]);
  });
  return out;
}

function init() {
  importScripts('./hevc-decode.js');
  HEVCDecoderModule({ locateFile: function (p) { return new URL(p, self.location.href).href; } })
    .then(function (m) {
      var frameLayout = m.cwrap('hevc_frame_layout', 'string', []);
      api = {
        create: m.cwrap('hevc_decoder_create', 'number', []),
        destroy: m.cwrap('hevc_decoder_destroy', null, ['number']),
        feed: m.cwrap('hevc_decoder_feed', 'number', ['number', 'number', 'number']),
        drain: m.cwrap('hevc_decoder_drain', 'number', ['number', 'number']),
        getDrainedFrame: m.cwrap('hevc_decoder_get_drained_frame', 'number', ['number', 'number', 'number']),
        malloc: m._malloc,
        free: m._free,
        getValue: m.getValue,
        HEAPU8: m.HEAPU8,
        HEAPU16: m.HEAPU16,
      };
      layout = parseLayout(frameLayout());
      framePtr = api.malloc(layout._size);
      countPtr = api.malloc(4);
      dec = api.create();
      if (!dec) throw new Error('hevc_decoder_create failed');
      post({ type: 'ready' });
    })
    .catch(function (e) { post({ type: 'error', message: String((e && e.message) || e) }); });
}

/** 行拷贝一个平面（源带 stride；16bit 源右移截位到 8bit）。 */
function copyPlane(dst, dstOff, ptrField, w, h, strideField) {
  var heap = api.HEAPU8;
  var src = api.getValue(framePtr + layout[ptrField], '*');
  var stride = api.getValue(framePtr + layout[strideField], 'i32');
  var bps = api.getValue(framePtr + layout.bytes_per_sample, 'i32');
  if (bps === 2) {
    var h16 = api.HEAPU16;
    var base16 = src >> 1;
    for (var row = 0; row < h; row++) {
      var s = base16 + row * stride;
      for (var x = 0; x < w; x++) dst[dstOff + x] = h16[s + x] >> (api.getValue(framePtr + layout.bit_depth, 'i32') - 8);
      dstOff += w;
    }
    return;
  }
  for (var r = 0; r < h; r++) {
    dst.set(heap.subarray(src, src + w), dstOff);
    src += stride;
    dstOff += w;
  }
}

function decode(data, seq) {
  if (!api || !dec) return;
  var t0 = performance.now();
  var size = data.byteLength;
  if (size <= 0) { post({ type: 'decode-done', seq: seq, decodeMs: 0, frames: 0 }); return; }
  var ptr = api.malloc(size);
  if (!ptr) { post({ type: 'error', message: 'malloc failed' }); return; }
  var frames = 0;
  try {
    api.HEAPU8.set(new Uint8Array(data), ptr);
    var fret = api.feed(dec, ptr, size);
    if (fret !== 0) {
      post({ type: 'error', message: 'feed ret=' + fret });
    } else if (api.drain(dec, countPtr) === 0) {
      var count = api.getValue(countPtr, 'i32');
      for (var i = 0; i < count; i++) {
        if (api.getDrainedFrame(dec, i, framePtr) !== 0) continue;
        var w = api.getValue(framePtr + layout.width, 'i32');
        var h = api.getValue(framePtr + layout.height, 'i32');
        var cw = api.getValue(framePtr + layout.chroma_width, 'i32');
        var ch = api.getValue(framePtr + layout.chroma_height, 'i32');
        if (w <= 0 || h <= 0) continue;
        var yLen = w * h;
        var uvLen = cw * ch;
        var merged = takeBuffer(yLen + uvLen * 2);
        copyPlane(merged, 0, 'y', w, h, 'stride_y');
        copyPlane(merged, yLen, 'cb', cw, ch, 'stride_c');
        copyPlane(merged, yLen + uvLen, 'cr', cw, ch, 'stride_c');
        frames++;
        post({ type: 'frame', seq: seq, yuv: merged.buffer, width: w, height: h }, [merged.buffer]);
      }
    }
  } finally {
    api.free(ptr);
  }
  post({ type: 'decode-done', seq: seq, decodeMs: performance.now() - t0, frames: frames });
}

self.onmessage = function (e) {
  var msg = e.data || {};
  switch (msg.type) {
    case 'init':
      init();
      break;
    case 'decode':
      decode(msg.data, msg.seq);
      break;
    case 'recycle':
      if (msg.yuv && pool.length < POOL_MAX) pool.push(msg.yuv);
      break;
    default:
      break;
  }
};
