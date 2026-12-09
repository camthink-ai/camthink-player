import { afterEach, expect, it, vi } from 'vitest';
import { WasmKernelClient } from './kernel-client';

afterEach(() => vi.unstubAllGlobals());

it('counts one completion per decode even when the worker reports an error first', () => {
  class FakeWorker {
    static instance: FakeWorker;

    onmessage: ((event: { data: unknown }) => void) | null = null;

    onerror = null;

    constructor() { FakeWorker.instance = this; }

    postMessage = vi.fn();

    terminate = vi.fn();
  }
  vi.stubGlobal('Worker', FakeWorker);
  const client = new WasmKernelClient({}, vi.fn());
  expect(client.configure('h265', 640, 360)).toBe(true);
  const { instance } = FakeWorker;
  instance.onmessage!({ data: { ev: 'configured', codec: 'h265', threads: 2 } });
  client.decode(new Uint8Array([1]), 1);
  client.decode(new Uint8Array([2]), 2);
  instance!.onmessage!({ data: { ev: 'decode-error', seq: 1, ret: -1 } });
  expect(client.inFlight).toBe(2);
  instance!.onmessage!({ data: { ev: 'decode-done', seq: 1, decodeMs: 2 } });
  expect(client.inFlight).toBe(1);
  expect(client.timings.completed).toBe(1);
  expect(client.timings.decodeMs).toBe(2);
  expect(client.timings.peakQueue).toBe(2);
  expect(client.timings.recentDecodeMs).toBe(2);
  expect(client.timings.recentDecodeP95Ms).toBe(2);
  expect(client.timings.threads).toBe(2);
});
