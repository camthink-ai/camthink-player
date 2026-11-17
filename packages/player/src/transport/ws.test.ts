import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CTSource } from '../shared/types';
import { WsTransport } from './ws';

class FakeWorker {
  static last: FakeWorker;
  onmessage = null;
  onerror = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { FakeWorker.last = this; }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('transport adapter selection', () => {
  it('uses auto when the source omits an adapter and preserves explicit choices', () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const source: CTSource = { transport: { type: 'ws', url: 'ws://localhost' } };
    const transport = new WsTransport();
    transport.open(source.transport.url, source.adapter);
    expect(FakeWorker.last.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      cmd: 'connect', adapter: { name: 'auto', options: undefined },
    }));
    transport.destroy();

    const explicit = new WsTransport();
    explicit.open(source.transport.url, { name: 'annexb', options: { framing: 'message' } });
    expect(FakeWorker.last.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      cmd: 'connect', adapter: { name: 'annexb', options: { framing: 'message' } },
    }));
    explicit.destroy();
  });
});
