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
    // copy WASM kernel assets (decoder + classic worker) into dist unchanged
    cpSync('src/wasm-kernel', 'dist/wasm-kernel', { recursive: true });
  },
});
