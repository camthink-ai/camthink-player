import { fileURLToPath, URL } from 'node:url';
import { readFile } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type ProxyOptions, type ViteDevServer, type PreviewServer } from 'vite';

const backend = process.env.TESTBED_BACKEND_URL || 'http://127.0.0.1:18080';

// COOP/COEP: enables page cross-origin isolation (crossOriginIsolated), the prerequisite for the
// multi-threaded WASM kernel's SharedArrayBuffer. Side effect: cross-origin subresources need CORP
// headers (this app uses only same-origin resources + wss, so it is unaffected).
const coopCoep = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};
const proxyOptions: ProxyOptions = {
  target: backend,
  ws: true,
  configure: (server) => {
    server.on('proxyRes', response => Object.assign(response.headers, coopCoep));
  },
};
const proxy = Object.fromEntries(['/api', '/stream', '/live', '/audio', '/legacy', '/probe-kernel.js'].map(route => [route, proxyOptions]));

// External WebSocket playback needs the SDK even when the optional backend is
// stopped. Serve built assets directly in both dev and preview.
const playerDist = path.resolve(process.env.CT_PLAYER_ROOT || fileURLToPath(new URL('../../../packages/player', import.meta.url)), 'dist');
function servePlayer(server: ViteDevServer | PreviewServer) {
  server.middlewares.use('/dist', (req, res) => {
    let filename: string;
    try {
      filename = path.resolve(playerDist, `.${decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname)}`);
    } catch {
      res.writeHead(400).end('Invalid player asset path');
      return;
    }
    if (!filename.startsWith(playerDist + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    readFile(filename, (error, data) => {
      if (error) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Player asset missing. Run pnpm build before starting the playground.');
        return;
      }
      const mime: Record<string, string> = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.map': 'application/json' };
      res.writeHead(200, { ...coopCoep, 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  });
}

export default defineConfig({
  plugins: [tailwindcss(), { name: 'playground-player-assets', configureServer: servePlayer, configurePreviewServer: servePlayer }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { proxy, headers: coopCoep },
  preview: { proxy, headers: coopCoep },
  build: { outDir: 'web-dist', emptyOutDir: true, rollupOptions: { external: ['/dist/index.js'] } },
});
