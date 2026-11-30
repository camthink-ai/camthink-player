/** MT kernel benchmark: ST vs MT decode-time comparison inside headless Chrome (CDP).
 *  The page needs COOP/COEP (vite is configured); headless Chrome supports cross-origin isolation. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9223;
const URL = 'http://127.0.0.1:5173/';

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--user-data-dir=C:/Users/admin/Desktop/ck-player/tmp/chrome-bench-profile',
  '--no-first-run', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-logging=stderr', '--v=0',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

chrome.stderr.on('data', d => { const t = d.toString(); if (t.includes('CONSOLE') || t.includes('ERROR')) process.stderr.write('[chrome] ' + t); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  // wait for CDP to be ready
  let targets = null;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      targets = await res.json();
      if (targets.length) break;
    } catch { /* retry */ }
  }
  const page = targets.find(t => t.type === 'page');
  const { WebSocket } = require('ws');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 });
  await new Promise(r => ws.on('open', r));
  let seq = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: URL });
  await sleep(3000);

  const harness = fs.readFileSync(require('node:path').join(__dirname, (process.env.HARNESS || 'bench-mt-harness.js')), 'utf8');
  const result = await send('Runtime.evaluate', {
    expression: `(${harness})()`,
    awaitPromise: true, returnByValue: true, timeout: 120000,
  });
  console.log(JSON.stringify(result.result?.value ?? result, null, 2));
  ws.close();
  chrome.kill();
  process.exit(0);
}

main().catch(e => { console.error(e); chrome.kill(); process.exit(1); });
