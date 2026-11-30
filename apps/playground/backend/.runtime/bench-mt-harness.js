/** Benchmark function executed inside the page (injected via CDP Runtime.evaluate; must be self-contained). */
async () => {
  const W = 1920, H = 1080;
  const BASE = '/dist/wasm-kernel/';
  const buf = new Uint8Array(await (await fetch('/bbb1080.265')).arrayBuffer());
  const aus = [];
  let cur = null, curVcl = false;
  for (let i = 0; i + 5 <= buf.length; i++) {
    if (buf[i] !== 0 || buf[i + 1] !== 0 || buf[i + 2] !== 0 || buf[i + 3] !== 1) continue;
    const t = (buf[i + 4] >> 1) & 0x3f;
    let boundary = false;
    if (t >= 32 && t <= 35) boundary = true;
    else if (t <= 31 && curVcl && (buf[i + 6] & 0x80) !== 0) boundary = true;
    if (boundary && cur) { aus.push(buf.subarray(cur, i)); cur = null; curVcl = false; }
    if (!cur) cur = i;
    if (t <= 31) curVcl = true;
    i += 3;
  }
  if (cur) aus.push(buf.subarray(cur));

  function run(threads, rounds, timeoutMs) {
    return new Promise(resolve => {
      const worker = new Worker(BASE + 'kernel-worker.js?v=1.2.0');
      const times = [], events = [];
      let fed = 0, done = 0, frames = 0, roundT0 = 0, round = 0, error = null;
      const to = setTimeout(() => { worker.terminate(); resolve({ threads, timeout: true, fed, done, frames, events: events.slice(-25) }); }, timeoutMs);
      worker.onerror = e => { clearTimeout(to); worker.terminate(); resolve({ threads, workerError: (e.message || '') + ' @' + (e.filename || '') + ':' + (e.lineno || 0), stack: String(e.error && e.error.stack || '').slice(0, 900) }); };
      worker.onmessage = e => {
        const m = e.data;
        events.push(m.ev + (m.code ? ':' + m.code : '') + (m.line ? ':' + String(m.line).slice(0, 120) : '') + (m.threads !== undefined ? ':x' + m.threads : ''));
        if (m.ev === 'frame') frames++;
        else if (m.ev === 'decode-done') { done++; if (done === fed) nextRound(); }
        else if (m.ev === 'configured') nextRound();
        else if (m.ev === 'error' || m.ev === 'load-error') { error = m; clearTimeout(to); worker.terminate(); resolve({ threads, error: JSON.stringify(m).slice(0, 300) }); }
      };
      function nextRound() {
        if (round > 0) times.push(performance.now() - roundT0);
        if (round >= rounds) { clearTimeout(to); worker.terminate(); resolve({ threads, times: times.map(t => Math.round(t)), frames }); return; }
        round++; fed = 0; done = 0; roundT0 = performance.now();
        for (const au of aus) {
          fed++;
          const copy = au.slice();
          worker.postMessage({ cmd: 'decode', data: copy.buffer, seq: fed }, [copy.buffer]);
        }
      }
      worker.postMessage({ cmd: 'load', baseUrl: BASE });
      worker.postMessage({ cmd: 'configure', codec: 'h265', width: W, height: H, threads });
    });
  }

  // standard emscripten usage for comparison: decoder-mt.js directly as the top-level worker script
  const direct = await new Promise(resolve => {
    const w = new Worker(BASE + 'decoder-mt.js');
    const to = setTimeout(() => { w.terminate(); resolve('no-error-in-4s'); }, 4000);
    w.onerror = e => { clearTimeout(to); w.terminate(); resolve('ERR ' + e.message + ' @' + (e.filename||'').split('/').pop() + ':' + e.lineno); };
  });
  const st = await run(0, 3, 15000);
  const mt = await run(4, 3, 30000);
  const fmt = r => r.timeout ? `TIMEOUT fed=${r.fed} done=${r.done} frames=${r.frames} ev=${r.events.join('|')}`
    : r.error ? r.error : r.workerError ? 'WORKER_ERR ' + r.workerError : `${r.times}ms frames=${r.frames}`;
  return {
    isolated: crossOriginIsolated,
    cores: navigator.hardwareConcurrency,
    aus: aus.length,

    st: fmt(st),
    mt: fmt(mt),
  };
}
