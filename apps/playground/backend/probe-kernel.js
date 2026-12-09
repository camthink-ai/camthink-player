/**
 * WASM kernel isolation probe: verifies the Decode input contract.
 * Usage: new Worker('/probe-kernel.js') → postMessage({cmd:'run', aus: number[][]})
 * Output: {ev:'report', variant, ret, frames, lastDims}
 */
(function probeWorker() {
  let ready = false;
  let cfg = null;

  globalThis.onmessage = (e) => {
    if (e.data.cmd === 'run') {
      cfg = e.data;
      if (ready) run();
    }
  };

  function initialize() {
    const kernelDirectory = '/dist/wasm-kernel/';
    globalThis.Module = {
      locateFile: name => `${kernelDirectory}${name}?v=probe`,
      printErr() {},
    };
    globalThis.importScripts(`${kernelDirectory}decoder.js`);
    let attempts = 0;
    const timer = setInterval(() => {
      const { _av_malloc: malloc } = globalThis.Module;
      if (malloc) {
        clearInterval(timer);
        ready = true;
        if (cfg) run();
      } else if (++attempts > 200) {
        clearInterval(timer);
        globalThis.postMessage({ ev: 'report', results: [], err: 'WASM kernel did not initialize' });
      }
    }, 50);
  }

  try {
    initialize();
  } catch (error) {
    globalThis.postMessage({ ev: 'report', results: [], err: String(error) });
  }

  function mkHeader(payLen, codetype) {
    const H = new Uint8Array(88);
    const dv = new DataView(H.buffer);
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

  function startCodeLength(data, offset) {
    if (data[offset] !== 0 || data[offset + 1] !== 0) return 0;
    if (data[offset + 2] === 1) return 3;
    return data[offset + 2] === 0 && data[offset + 3] === 1 ? 4 : 0;
  }

  function toAvcc(data) {
    const parts = [];
    let offset = 0;
    let total = 0;
    while (offset + 4 <= data.length) {
      const prefixLength = startCodeLength(data, offset);
      if (!prefixLength) break;
      const start = offset + prefixLength;
      let end = data.length;
      for (let i = start; i + 3 <= data.length; i++) {
        if (startCodeLength(data, i)) {
          end = i;
          break;
        }
      }
      const size = end - start;
      const part = new Uint8Array(4 + size);
      new DataView(part.buffer).setUint32(0, size);
      part.set(data.subarray(start, end), 4);
      parts.push(part);
      total += part.length;
      offset = end;
    }
    const dataAvcc = new Uint8Array(total);
    offset = 0;
    for (const part of parts) {
      dataAvcc.set(part, offset);
      offset += part.length;
    }
    return dataAvcc;
  }

  function trial(aus, variant, codetype, withHeader, useAvcc) {
    const kernel = globalThis.Module;
    const { _av_malloc: malloc, _av_free: free } = kernel;
    const create = kernel.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']);
    const decode = kernel.cwrap('Decode', 'number', ['number', 'number', 'number']);
    const createRet = create(640, 368, codetype);
    let frames = 0;
    let dims = null;
    const retHistogram = {};
    globalThis.kernel_frame_out = (_y, _u, _v, width, height) => {
      frames++;
      dims = `${width}x${height}`;
    };
    for (const au of aus) {
      const data = useAvcc ? toAvcc(au) : au;
      let input = data;
      if (withHeader) {
        input = new Uint8Array(88 + data.length);
        input.set(mkHeader(data.length, codetype));
        input.set(data, 88);
      }
      const ptr = malloc(input.length);
      // Allocating or decoding can grow the heap, so use the current view.
      let ret;
      try {
        (globalThis.HEAPU8 ?? kernel.HEAPU8).set(input, ptr);
        ret = decode(640, ptr, input.length);
      } finally {
        free(ptr);
      }
      retHistogram[ret] = (retHistogram[ret] || 0) + 1;
    }
    return { variant, createRet, frames, dims, retHistogram };
  }

  function run() {
    const results = [];
    try {
      const aus = cfg.aus.map(a => new Uint8Array(a));
      results.push(trial(aus, 'ct0h', 0, true, false));
      globalThis.postMessage({ ev: 'progress', s: 1 });
      results.push(trial(aus, 'ct0avcc', 0, true, true));
      globalThis.postMessage({ ev: 'progress', s: 2 });
      results.push(trial(aus, 'ct0raw', 0, false, false));
      globalThis.postMessage({ ev: 'progress', s: 3 });
      globalThis.postMessage({ ev: 'report', results });
    } catch (error) {
      globalThis.postMessage({ ev: 'report', results, err: String(error) });
    }
  }
}());
