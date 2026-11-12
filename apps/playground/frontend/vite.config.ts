import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type ProxyOptions } from 'vite';

const backend = process.env.TESTBED_BACKEND_URL || 'http://127.0.0.1:18080';

// COOP/COEP：开启页面跨域隔离（crossOriginIsolated），WASM 多线程内核的
// SharedArrayBuffer 前置条件。副作用：跨域子资源需 CORP 头（本应用仅同源资源 + wss，不受影响）。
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
const proxy = Object.fromEntries(['/api', '/dist', '/stream', '/live', '/audio', '/legacy', '/probe-kernel.js'].map(path => [path, proxyOptions]));

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { proxy, headers: coopCoep },
  preview: { proxy, headers: coopCoep },
  build: { outDir: 'web-dist', emptyOutDir: true, rollupOptions: { external: ['/dist/index.js'] } },
});
