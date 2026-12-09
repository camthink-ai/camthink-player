import { expect, it } from 'vitest';
import { detectCapabilities } from './capability';

it('reports SIMD support in the Node test runtime', async () => {
  expect((await detectCapabilities()).wasmSimd).toBe(true);
});
