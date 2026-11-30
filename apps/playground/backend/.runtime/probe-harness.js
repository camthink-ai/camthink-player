/** pthread probe harness (CDP-injected): blob wrapper + importScripts mt-probe.js, same delegation pattern as kernel-worker. */
async () => {
  const wrapper = `
    if (self.name === 'em-pthread') {
      importScripts(location.origin + '/mt-probe.js');
    } else {
      self.Module = { locateFile: p => location.origin + '/' + p };
      importScripts(location.origin + '/mt-probe.js');
      self.onmessage = e => {
        const m = e.data;
        if (m.cmd === 'run') {
          const t0 = setInterval(() => {
            const mod = self.Module;
            if (mod && typeof mod._ProbeStart === 'function') {
              clearInterval(t0);
              try {
                const n = mod._ProbeStart(m.n);
                self.postMessage({ ok: true, n, ms: 0 });
              } catch (err) {
                self.postMessage({ ok: false, err: String(err && err.stack || err).slice(0, 400) });
              }
            }
          }, 50);
          setTimeout(() => { clearInterval(t0); self.postMessage({ ok: false, err: 'probe not ready in 10s' }); }, 10000);
        }
      };
    }
  `;
  const url = URL.createObjectURL(new Blob([wrapper], { type: 'text/javascript' }));
  return await new Promise(resolve => {
    const w = new Worker(url);
    const to = setTimeout(() => { w.terminate(); resolve('TIMEOUT'); }, 15000);
    w.onerror = e => { clearTimeout(to); resolve('WORKER_ERR ' + e.message); };
    w.onmessage = ev => { clearTimeout(to); w.terminate(); resolve(JSON.stringify(ev.data)); };
    w.postMessage({ cmd: 'run', n: 4 });
  });
}
