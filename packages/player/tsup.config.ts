import { cpSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    react: 'src/react/index.ts',
    vue: 'src/vue/index.ts',
    'ws-worker': 'src/transport/ws-worker.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  splitting: true,
  treeshake: true,
  target: 'es2020',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  async onSuccess() {
    // WASM 内核资产（解码器 + 经典 worker）原样复制进 dist
    cpSync('src/wasm-kernel', 'dist/wasm-kernel', { recursive: true });
  },
});
