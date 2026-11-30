/**
 * WASM kernel isolation probe: verifies the Decode input contract.
 * Usage: new Worker('/probe-kernel.js') → postMessage({cmd:'run', aus: number[][]})
 * Output: {ev:'report', variant, ret, frames, lastDims}
 */
var ready = false;
var cfg = null;

self.onmessage = function (e) {
  if (e.data.cmd === 'run') {
    cfg = e.data;
    if (ready) run();
  }
};

(async function () {
  const buf = await (await fetch('/dist/wasm-kernel/decoder.wasm?v=probe')).arrayBuffer();
  self.Module = { wasmBinary: buf, printErr: function () {} };
  importScripts('/dist/wasm-kernel/decoder.js');
  var n = 0;
  var t = setInterval(function () {
    if (self.Module._av_malloc) {
      clearInterval(t);
      ready = true;
      if (cfg) run();
    } else if (++n > 200) clearInterval(t);
  }, 50);
})();

function mkHeader(payLen, codetype) {
  var H = new Uint8Array(88);
  var dv = new DataView(H.buffer);
  H[0] = 0x33; H[1] = 0x22; H[2] = 0x11; H[3] = 0x01;
  dv.setInt32(4, 1, true);
  dv.setInt32(40, payLen, true);
  dv.setInt32(44, 1, true);
  dv.setInt32(48, 1, true);
  dv.setInt32(52, payLen, true);
  dv.setInt32(56, codetype, true);
  dv.setInt32(60, 0, true);
  return H;
}

function run() { try {
  var Create = Module.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']);
  var Decode = Module.cwrap('Decode', 'number', ['number', 'number', 'number']);
  var aus = cfg.aus.map(function (a) { return new Uint8Array(a); });
  var results = [];

  function trial(name, codetype, withHeader, useAvcc) {
    var h = Create(640, 368, codetype);
    var frames = 0, dims = null, rets = {};
    self.thread_callback = function (p, w, hh) { frames++; dims = w + 'x' + hh; };
    for (var i = 0; i < aus.length; i++) {
      var pay = aus[i];
      if (useAvcc) {
        // AnnexB → AVCC
        var parts = [];
        var j = 0;
        while (j + 4 <= pay.length) {
          var sc = (pay[j] === 0 && pay[j+1] === 0 && pay[j+2] === 0 && pay[j+3] === 1) ? 4 : (pay[j] === 0 && pay[j+1] === 0 && pay[j+2] === 1) ? 3 : 0;
          if (!sc) break;
          var s0 = j + sc, end = pay.length;
          for (var k = s0; k + 3 <= pay.length; k++) {
            if (pay[k] === 0 && pay[k+1] === 0 && ((pay[k+2] === 0 && pay[k+3] === 1) || pay[k+2] === 1)) { end = k; break; }
          }
          var len = end - s0;
          var tmp = new Uint8Array(4 + len);
          tmp[0] = (len >>> 24) & 255; tmp[1] = (len >>> 16) & 255; tmp[2] = (len >>> 8) & 255; tmp[3] = len & 255;
          tmp.set(pay.subarray(s0, end), 4);
          parts.push(tmp);
          j = end;
        }
        var total = 0; parts.forEach(function (p) { total += p.length; });
        var m = new Uint8Array(total); var off = 0;
        parts.forEach(function (p) { m.set(p, off); off += p.length; });
        pay = m;
      }
      var input = pay;
      if (withHeader) {
        input = new Uint8Array(88 + pay.length);
        input.set(mkHeader(pay.length, codetype), 0);
        input.set(pay, 88);
      }
      var ptr = Module._av_malloc(input.length);
      Module.HEAPU8.set(input, ptr);
      var r = Decode(640, ptr, input.length);
      Module._av_free(ptr);
      rets[r] = (rets[r] || 0) + 1;
    }
    results.push({ variant: name, createRet: h, frames: frames, dims: dims, retHistogram: rets });
  }

  trial('ct0h', 0, true, false); self.postMessage({ev:'progress', s:1});
  
  
  trial('ct0avcc', 0, true, true); self.postMessage({ev:'progress', s:2});
  trial('ct0raw', 0, false, false); self.postMessage({ev:'progress', s:3});
  self.postMessage({ ev: 'report', results: results }); } catch (e) { self.postMessage({ ev: 'report', results: results, err: String(e) }); }
}
