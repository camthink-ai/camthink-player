import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const backend = process.env.TESTBED_BACKEND_URL || 'http://127.0.0.1:18080';
const proxy = Object.fromEntries(['/api', '/dist', '/stream', '/live', '/audio', '/legacy', '/probe-kernel.js'].map(path => [path, { target: backend, ws: true }]));

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { proxy },
  preview: { proxy },
  build: { outDir: 'web-dist', emptyOutDir: true, rollupOptions: { external: ['/dist/index.js'] } },
});
