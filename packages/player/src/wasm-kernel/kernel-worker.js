/**
 * WASM 解码内核 Worker（经典 worker：Emscripten 胶水需要 importScripts）。
 *
 * 内核 ABI（当前随包分发的自建 FFmpeg 7.1 内核；构建管线见 docs/WASM-KERNEL.md）：
 *   FFMpegContextCreate(width, height, codetype 0=h264/3=h265)
 *   Decode(handle, ptr, size) → 同步触发全局
 *     thread_callback(yPtr, uPtr, vPtr, w, h, strideY, strideC)   新内核：平面指针+stride
 *     thread_callback(dataPtr, w, h)                              旧内核：已打包连续 YUV
 *   FFMpegContextDestroy(handle) / av_malloc / av_free
 *
 * 输出优化：worker 对每个平面只做一次行拷贝（源带 stride 对齐，目标紧致排列）
 * 直接写入 transferable 缓冲；旧实现为 glue 打包 + worker 再合并的双份全帧拷贝。
 */

/* eslint-disable no-undef */

// 资产版本（与 kernel-client.ts 的 KERNEL_VERSION 保持同步，升级时防旧缓存）
var ASSET_VER = '1.0.9';

var pendingSeq = 0;
var frameCallback = null;
var ready = false;
var pending = []; // runtime 异步初始化：postRun 前缓存的 configure/decode

// YUV 缓冲回收池：主线程画完帧后把 transferable 缓冲寄回复用，
// 消除 ~1.4MB/帧（720p）的持续分配 → 主线程/worker 的 GC 压力是背压误触发的主因之一。
// 按字节数匹配（分辨率变化后旧缓冲自然淘汰），池深封顶防常驻内存。
var YUV_POOL_MAX = 8;
var yuvPool = [];

/** 逐行拷贝一个平面进合并缓冲（源行距 stride 含对齐填充，目标按紧致宽度排列）。 */
function copyPlaneRows(dst, dstOff, srcPtr, w, h, stride) {
  for (var row = 0; row < h; row++) {
    dst.set(HEAPU8.subarray(srcPtr, srcPtr + w), dstOff);
    srcPtr += stride;
    dstOff += w;
  }
}

// 全局输出回调：由内核胶水内联调用（平面数据仅在本回调执行期间有效）。
// 两种 ABI 按位置区分：新内核 7 参平面指针 + stride；旧内核 3 参 (dataPtr, w, h)。
self.thread_callback = function () {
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
    // 旧 ABI：arguments = (dataPtr, width, height)，dataPtr 已是连续打包 YUV
    width = arguments[1];
    height = arguments[2];
    yLen = width * height;
    uvLen = (width >> 1) * (height >> 1);
    merged = takeBuffer(yLen + uvLen * 2);
    merged.set(HEAPU8.subarray(arguments[0], arguments[0] + yLen), 0);
    merged.set(HEAPU8.subarray(arguments[0] + yLen, arguments[0] + yLen + uvLen), yLen);
    merged.set(HEAPU8.subarray(arguments[0] + yLen + uvLen, arguments[0] + yLen + uvLen * 2), yLen + uvLen);
  }
  frameCallback(merged, width, height, pendingSeq);
};

/** 取一个输出缓冲：优先从回收池取同尺寸的，否则新分配。 */
function takeBuffer(total) {
  for (var i = 0; i < yuvPool.length; i++) {
    if (yuvPool[i].byteLength === total) return new Uint8Array(yuvPool.splice(i, 1)[0]);
  }
  return new Uint8Array(total);
}

var Module = undefined; // 不预定义：保持胶水原生初始化路径（资产同目录自动定位）
var HEAPU8 = null;
var api = null;
var handle = 0;
var codecType = -1;

function post(ev, transfer) {
  self.postMessage(ev, transfer || []);
}

function ensureApi() {
  if (api) return;
  api = {
    create: Module.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']),
    destroy: Module.cwrap('FFMpegContextDestroy', 'number', ['number']),
    decode: Module.cwrap('Decode', 'number', ['number', 'number', 'number']),
    malloc: Module._av_malloc,
    free: Module._av_free,
  };
  // 新版胶水将 HEAPU8 作为全局（importScripts 同作用域）而非 Module 属性导出；
  // 仅当 Module 上显式存在时才覆盖，避免 undefined 覆盖有效全局。
  if (Module.HEAPU8) HEAPU8 = Module.HEAPU8;
}

self.onmessage = function (e) {
  var msg = e.data || {};
  switch (msg.cmd) {
    case 'load': {
      var base = msg.baseUrl || '';
      frameCallback = function (yuv, width, height, seq) {
        post(
          { ev: 'frame', seq: seq, width: width, height: height, yuv: yuv.buffer },
          [yuv.buffer]
        );
      };
      // 主导 wasm 定位：locateFile 指向内核目录绝对地址（胶水自行流式加载，
      // 服务器需为 .wasm 提供 application/wasm 且 no-store）。
      // 就绪判定：轮询导出函数（胶水异步初始化）。
      (function () {
        try {
          self.Module = {
            locateFile: function (p) {
              return base + p;
            },
            printErr: function (t) {
              post({ ev: 'log', line: String(t) });
            },
          };
          importScripts(base + 'decoder.js?v=' + ASSET_VER);
          waitForRuntime();
        } catch (err) {
          post({ ev: 'load-error', message: String((err && err.stack) || err) });
        }
      })();
      break;
    }
    case 'recycle': {
      // 主线程画完帧寄回缓冲（transferable），入池复用；尺寸不符的由 takeBuffer 自然淘汰
      if (msg.yuv && yuvPool.length < YUV_POOL_MAX) yuvPool.push(msg.yuv);
      break;
    }
    case 'configure':
    case 'decode':
    case 'destroy': {
      if (!ready) {
        // wasm 运行时未就绪：缓存（native 函数尚未导出可用）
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

/** 运行时就绪判定：导出函数可用（兼容同步/异步实例化）后冲刷 fetch 窗口期到达的全部命令。 */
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
      // 10s 仍未就绪
      clearInterval(timer);
      post({ ev: 'load-error', message: 'runtime not ready after 10s' });
    }
  }, 50);
}

function handleReady(msg) {
  switch (msg.cmd) {
    case 'configure': {
      ensureApi();
      // 逆向结论（192.168.71.128 videoWorker.js）：Create(宽度, 高度, codetype)，
      // 前两参为输出缓冲尺寸；Decode 以同一"宽度"值作为上下文键。
      // codetype 语义：0=h264, 3=h265
      codecType = msg.codec === 'h265' ? 3 : 0;
      var w = msg.width || 1920;
      var h = msg.height || 1080;
      if (handle) api.destroy(handle);
      handle = w;
      var ret = api.create(w, h, codecType);
      if (ret < 0) {
        post({ ev: 'error', code: 'CONFIGURE_FAILED', detail: ret });
        return;
      }
      post({ ev: 'configured', codec: msg.codec, width: w, height: h });
      break;
    }
    case 'decode': {
      var decodeStarted = performance.now();
      if (!api || !handle) return;
      var data = new Uint8Array(msg.data);
      var size = data.byteLength;
      if (size <= 0) return;
      pendingSeq = msg.seq;
      // 帧头格式由 wasm 反汇编最终确认（Decode 在缓冲内扫描 magic 后按偏移取字段）：
      //   @0 magic 33 22 11 xx（xx 非 0）| @4 strm_type(1=VIDEO)
      //   @40 payload 大小 | @48 类型(1=video) | @52 payload 大小（C 取此字段 memcpy）
      //   @56 codetype(0=h264,3=h265) | @60 pts ms | @80 usec(64 位) | @88 起 AnnexB 负载
      var framed = new Uint8Array(88 + size);
      var dv = new DataView(framed.buffer);
      framed[0] = 0x33;
      framed[1] = 0x22;
      framed[2] = 0x11;
      framed[3] = 0x01; // magic（第 4 字节必须非零）
      dv.setInt32(4, 1, true); // strm_type = VIDEO
      dv.setInt32(40, size, true); // payload 长度（录制路径读取）
      dv.setInt32(44, handle, true); // ch = 上下文键（宽度值，与 Create 一致）
      dv.setInt32(48, 1, true); // type=video
      dv.setInt32(52, size, true); // payload 长度（C 解析取此字段）
      dv.setInt32(56, codecType, true);
      dv.setInt32(60, pendingSeq * 40, true); // pts ms
      dv.setUint32(80, pendingSeq * 40000, true); // usec 低位
      framed.set(data, 88);
      var ptr = api.malloc(framed.length);
      if (!ptr) {
        post({ ev: 'error', code: 'MALLOC_FAILED' });
        return;
      }
      var ret = -1;
      try {
        if (!HEAPU8) {
          post({ ev: 'error', code: 'MALLOC_FAILED', detail: 'HEAPU8 not ready' });
          return;
        }
        HEAPU8.set(framed, ptr);
        ret = api.decode(handle, ptr, framed.length);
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
