/**
 * WASM decode-kernel worker (classic worker: the Emscripten glue requires importScripts).
 *
 * Kernel ABI (the self-built FFmpeg 7.1 kernel currently shipped with the package; build pipeline in docs/WASM-KERNEL.md):
 *   FFMpegContextCreate(width, height, codetype 0=h264/3=h265)
 *   Decode(handle, ptr, size) → synchronously triggers the global
 *     thread_callback(yPtr, uPtr, vPtr, w, h, strideY, strideC, pts90k)   plane pointers, strides, and output frame PTS
 *     thread_callback(dataPtr, w, h)                              old kernel: already-packed contiguous YUV
 *   FFMpegSetThreads(n) (decoder-mt only) → slice-threading thread count, set before Create
 *   FFMpegContextDestroy(handle) / av_malloc / av_free
 *
 * Dual kernels: when configure requests threads>1 and SharedArrayBuffer is available (page cross-origin isolated),
 * load decoder-mt (pthread + slice threading); otherwise fall back to decoder (single-threaded).
 *
 * Output optimization: the worker performs a single row-copy per plane (source is stride-aligned,
 * destination is packed tightly) and writes directly into a transferable buffer; the old implementation
 * did a double full-frame copy (glue packing + worker re-merging).
 */

/* eslint-disable no-undef */

// Asset version (keep in sync with KERNEL_VERSION in kernel-client.ts; bump on upgrade to defeat stale caches)
var ASSET_VER = '1.3.1';

function versionedScript(path) {
  var url = new URL(path, self.location.href);
  url.searchParams.set('v', ASSET_VER);
  return url.href;
}

/* pthread delegation: the decoder-mt glue re-enters this very file as a pthread pool
 * worker via new Worker(<this script's URL>, {name:'em-pthread'}) — in that case only
 * the same glue is loaded and its ENVIRONMENT_IS_PTHREAD branch takes over onmessage;
 * the command protocol below must never be installed (otherwise the pool worker would
 * end up with this protocol and emscripten's pool handshake (cmd:1/3) would never complete = deadlock). */
if (self.name === 'em-pthread') {
  // Crash diagnostics: uncaught errors inside pool workers lose their stack by default; forward to console (visible with --enable-logging)
  self.addEventListener('error', function (ev) {
    console.error('PTHREAD_CRASH', String((ev.error && ev.error.stack) || ev.message || ev));
  });
  var mtGlue = new URL(self.location.href).searchParams.get('mtGlue') || 'decoder-mt.js';
  importScripts(versionedScript(mtGlue));
} else {
(function () {

var pendingSeq = 0;
var frameCallback = null;
var ready = false;
var pending = []; // async runtime init: configure/decode commands cached until postRun
var baseUrl = ''; // recorded on 'load'; the first configure picks the kernel based on thread needs
var assets = null;
var kernelKind = ''; // '' = not loaded / 'st' / 'mt'
var threadsWanted = 0;

// YUV buffer recycle pool: the main thread ships transferable buffers back after drawing a frame,
// eliminating the constant ~1.4MB/frame (720p) allocations → GC pressure on the main thread/worker
// is one of the main causes of spurious backpressure. Matched by byte length (old buffers age out
// naturally after a resolution change); pool depth is capped to bound resident memory.
var YUV_POOL_MAX = 8;
var yuvPool = [];

/** Copy one plane into the merged buffer row by row (source stride includes alignment padding; destination is packed to the exact width). */
function copyPlaneRows(dst, dstOff, srcPtr, w, h, stride) {
  var heap = self.HEAPU8;
  for (var row = 0; row < h; row++) {
    dst.set(heap.subarray(srcPtr, srcPtr + w), dstOff);
    srcPtr += stride;
    dstOff += w;
  }
}

// Global output callback: invoked inline by the kernel glue (plane data is only valid during this callback).
// The planar ABI passes 7 arguments plus an optional PTS; the legacy packed ABI passes 3 (dataPtr, w, h).
self.kernel_frame_out = function () {
  if (!frameCallback) return;
  var width, height, yLen, uvLen, merged;
  if (arguments.length >= 7) {
    width = arguments[3];
    height = arguments[4];
    yLen = width * height;
    uvLen = (width >> 1) * (height >> 1);
    merged = takeBuffer(yLen + uvLen * 2);
    copyPlaneRows(merged, 0, arguments[0], width, height, arguments[5]);
    copyPlaneRows(merged, yLen, arguments[1], width >> 1, height >> 1, arguments[6]);
    copyPlaneRows(merged, yLen + uvLen, arguments[2], width >> 1, height >> 1, arguments[6]);
  } else {
    // Old ABI: arguments = (dataPtr, width, height); dataPtr is already contiguous packed YUV
    width = arguments[1];
    height = arguments[2];
    yLen = width * height;
    uvLen = (width >> 1) * (height >> 1);
    merged = takeBuffer(yLen + uvLen * 2);
    merged.set(HEAPU8.subarray(arguments[0], arguments[0] + yLen), 0);
    merged.set(HEAPU8.subarray(arguments[0] + yLen, arguments[0] + yLen + uvLen), yLen);
    merged.set(HEAPU8.subarray(arguments[0] + yLen + uvLen, arguments[0] + yLen + uvLen * 2), yLen + uvLen);
  }
  frameCallback(merged, width, height, pendingSeq, arguments.length >= 8 ? arguments[7] : -1);
};

/** Take an output buffer: prefer a same-size one from the recycle pool, otherwise allocate fresh. */
function takeBuffer(total) {
  for (var i = 0; i < yuvPool.length; i++) {
    if (yuvPool[i].byteLength === total) return new Uint8Array(yuvPool.splice(i, 1)[0]);
  }
  return new Uint8Array(total);
}

// Module/HEAPU8 are installed onto the global scope by the glue via importScripts (self.Module / self.HEAPU8);
// do not redeclare same-named vars inside this IIFE (that would shadow them) — always access via self.*.
var api = null;
var handle = 0;
var codecType = -1;

function post(ev, transfer) {
  self.postMessage(ev, transfer || []);
}

function ensureApi() {
  if (api) return;
  var m = self.Module;
  api = {
    create: m.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']),
    destroy: m.cwrap('FFMpegContextDestroy', 'number', ['number']),
    decode: m.cwrap('Decode', 'number', ['number', 'number', 'number']),
    decodeTimed: typeof m._DecodeTimed === 'function' ? m.cwrap('DecodeTimed', 'number', ['number', 'number', 'number', 'number']) : null,
    malloc: m._av_malloc,
    free: m._av_free,
  };
  // Thread config exported by the MT kernel (the ST kernel has no such symbol; skip cwrap)
  if (typeof m._FFMpegSetThreads === 'function') {
    api.setThreads = m.cwrap('FFMpegSetThreads', 'number', ['number']);
  }
  // Old glue hangs HEAPU8 off Module; new glue uses a global var (self.HEAPU8) — reconcile both here
  if (m.HEAPU8 && !self.HEAPU8) self.HEAPU8 = m.HEAPU8;
}

self.onmessage = function (e) {
  var msg = e.data || {};
  switch (msg.cmd) {
    case 'load': {
      baseUrl = msg.baseUrl || '';
      assets = msg.assets || null;
      frameCallback = function (yuv, width, height, seq, pts) {
        post(
          { ev: 'frame', seq: seq, width: width, height: height, yuv: yuv.buffer, pts90k: pts >= 0 ? pts : undefined },
          [yuv.buffer]
        );
      };
      break;
    }
    case 'recycle': {
      // Main thread ships a drawn frame's buffer back (transferable); pooled for reuse — mismatched sizes age out naturally in takeBuffer
      if (msg.yuv && yuvPool.length < YUV_POOL_MAX) yuvPool.push(msg.yuv);
      break;
    }
    case 'configure': {
      // The first configure decides the kernel flavor: the multi-threaded kernel (pthread + slice threading)
      // is only loaded when the page is cross-origin isolated (SharedArrayBuffer available) and threads > 1; otherwise fall back to ST.
      threadsWanted = Math.max(0, Number(msg.threads) || 0);
      if (!kernelKind) loadKernel(threadsWanted > 1);
      if (!ready) {
        pending.push(msg);
        return;
      }
      handleReady(msg);
      break;
    }
    case 'decode':
    case 'destroy': {
      if (!ready) {
        // wasm runtime not ready yet: cache it (native functions not exported/available yet)
        pending.push(msg);
        return;
      }
      handleReady(msg);
      break;
    }
    default:
      break;
  }
};

/** Load the kernel on demand and start the readiness poll; automatically fall back to the single-threaded kernel when SAB is unavailable. */
function loadKernel(wantsMt) {
  var useMt = wantsMt && typeof SharedArrayBuffer !== 'undefined';
  if (wantsMt && !useMt) {
    post({ ev: 'log', line: 'SharedArrayBuffer unavailable; falling back to the single-threaded kernel' });
  }
  var name = useMt ? 'decoder-mt.js' : 'decoder.js';
  var scriptUrl = assets ? (useMt ? assets.multiScript : assets.singleScript) : baseUrl + name;
  var wasmUrl = assets && (useMt ? assets.multiWasm : assets.singleWasm);
  // Bundlers can rename and place the glue and binary independently.
  try {
    self.Module = {
      locateFile: function (p) {
        return wasmUrl || baseUrl + p;
      },
      printErr: function (t) {
        post({ ev: 'log', line: String(t) });
      },
    };
    importScripts(versionedScript(scriptUrl));
    kernelKind = useMt ? 'mt' : 'st';
  } catch (err) {
    post({ ev: 'load-error', message: String((err && err.stack) || err) });
    return;
  }
  waitForRuntime();
}

/** Runtime readiness check: once exported functions are usable (works for both sync and async instantiation), flush every command that arrived during the fetch window. */
function waitForRuntime() {
  var tries = 0;
  var timer = setInterval(function () {
    tries += 1;
    var m = self.Module;
    if (m && typeof m._av_malloc === 'function') {
      clearInterval(timer);
      ensureApi();
      ready = true;
      post({ ev: 'loaded' });
      var q = pending;
      pending = [];
      for (var i = 0; i < q.length; i++) self.onmessage({ data: q[i] });
    } else if (tries > 200) {
      // still not ready after 10s
      clearInterval(timer);
      post({ ev: 'load-error', message: 'runtime not ready after 10s' });
    }
  }, 50);
}

function handleReady(msg) {
  switch (msg.cmd) {
    case 'configure': {
      ensureApi();
      // Reverse-engineering conclusion (192.168.71.128 videoWorker.js): Create(width, height, codetype) —
      // the first two args are the output buffer size; Decode keys its context on the same "width" value.
      // codetype semantics: 0=h264, 3=h265
      codecType = msg.codec === 'h265' ? 3 : 0;
      var w = msg.width || 1920;
      var h = msg.height || 1080;
      var threads = 0;
      if (kernelKind === 'mt' && threadsWanted > 1 && typeof self.Module._FFMpegSetThreads === 'function') {
        // Pool depth (PTHREAD_POOL_SIZE) is a hard upper bound; exceeding it deadlocks
        threads = Math.min(threadsWanted, 6);
        api.setThreads(threads);
      }
      if (handle) api.destroy(handle);
      handle = w;
      var ret = api.create(w, h, codecType);
      if (ret < 0) {
        post({ ev: 'error', code: 'CONFIGURE_FAILED', detail: ret });
        return;
      }
      post({ ev: 'configured', codec: msg.codec, width: w, height: h, threads: threads });
      break;
    }
    case 'decode': {
      var decodeStarted = performance.now();
      if (!api || !handle) return;
      var data = new Uint8Array(msg.data);
      var size = data.byteLength;
      if (size <= 0) return;
      pendingSeq = msg.seq;
      // Frame header format confirmed by wasm disassembly (Decode scans for the magic inside the buffer, then reads fields by offset):
      //   @0 magic 33 22 11 xx (xx must be non-zero) | @4 strm_type(1=VIDEO)
      //   @40 payload size | @48 type(1=video) | @52 payload size (validated by the bundled C decoder)
      //   @56 codetype(0=h264,3=h265) | @60 pts ms | @80 usec (64-bit) | @88 AnnexB payload starts
      var framed = new Uint8Array(88 + size);
      var dv = new DataView(framed.buffer);
      framed[0] = 0x33;
      framed[1] = 0x22;
      framed[2] = 0x11;
      framed[3] = 0x01; // magic (4th byte must be non-zero)
      dv.setInt32(4, 1, true); // strm_type = VIDEO
      dv.setInt32(40, size, true); // payload length (read by the recording path)
      dv.setInt32(44, handle, true); // ch = context key (the width value, consistent with Create)
      dv.setInt32(48, 1, true); // type=video
      dv.setInt32(52, size, true); // payload length (the field the C parser reads)
      dv.setInt32(56, codecType, true);
      dv.setInt32(60, pendingSeq * 40, true); // pts ms
      dv.setUint32(80, pendingSeq * 40000, true); // usec low bits
      framed.set(data, 88);
      var ptr = api.malloc(framed.length);
      if (!ptr) {
        post({ ev: 'error', code: 'MALLOC_FAILED' });
        return;
      }
      var ret = -1;
      try {
        if (!self.HEAPU8) {
          post({ ev: 'error', code: 'MALLOC_FAILED', detail: 'HEAPU8 not ready' });
          return;
        }
        self.HEAPU8.set(framed, ptr);
        try {
          ret = api.decodeTimed ? api.decodeTimed(handle, ptr, framed.length, typeof msg.pts90k === 'number' ? msg.pts90k : -1) : api.decode(handle, ptr, framed.length);
        } catch (ex) {
          // Catch wasm exceptions such as thread stack overflow here (cross-worker ErrorEvent carries no stack)
          console.error('DECODE_THROW', String((ex && ex.stack) || ex).slice(0, 1800));
          post({ ev: 'decode-error', seq: msg.seq, ret: -999 });
          post({ ev: 'decode-done', seq: msg.seq });
          break;
        }
      } finally {
        api.free(ptr);
      }
      if (ret < 0) {
        post({ ev: 'decode-error', seq: msg.seq, ret: ret });
      }
      post({ ev: 'decode-done', seq: msg.seq, decodeMs: performance.now() - decodeStarted });
      break;
    }
    case 'destroy': {
      if (api && handle) {
        try {
          api.destroy(handle);
        } catch (err) {
          /* ignore */
        }
        handle = 0;
      }
      yuvPool = [];
      break;
    }
    default:
      break;
  }
}

})();
}
