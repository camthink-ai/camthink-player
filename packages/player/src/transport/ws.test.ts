import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CTSource } from '../shared/types';
import { WsTransport } from './ws';

class FakeWorker {
  static last: FakeWorker;

  onmessage: ((event: MessageEvent) => void) | null = null;

  onerror = null;

  postMessage = vi.fn();

  terminate = vi.fn();

  constructor() { FakeWorker.last = this; }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('transport adapter selection', () => {
  it.each(['missing', 'constructor'])('reports an unknown adapter %s as a configuration error', (name) => {
    vi.stubGlobal('Worker', FakeWorker);
    const transport = new WsTransport();
    const status = vi.fn();
    transport.onStatus(status);
    transport.open('ws://localhost', name);
    expect(status).toHaveBeenCalledExactlyOnceWith({
      status: 'configuration-error', message: expect.stringContaining(`unknown adapter: ${name}`),
    });
    transport.destroy();
  });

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

class FakeSocket {
  static CONNECTING = 0;

  static OPEN = 1;

  static CLOSING = 2;

  static count = 0;

  readyState = 0;

  constructor() { FakeSocket.count++; }

  close() { this.readyState = FakeSocket.CLOSING; }

  addEventListener = vi.fn();
}

describe('worker connection fallback', () => {
  it('keeps a worker whose socket opens successfully', () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const transport = new WsTransport();
    transport.open('ws://localhost');
    const worker = FakeWorker.last;
    worker.onmessage?.({ data: { ev: 'status', status: { status: 'open' } } } as MessageEvent);
    vi.advanceTimersByTime(10000);
    expect(worker.terminate).not.toHaveBeenCalled();
    transport.destroy();
  });
  it('retries on the main thread if a worker never opens the socket', () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.count = 0;
    const transport = new WsTransport();
    transport.open('ws://localhost');
    const worker = FakeWorker.last;
    vi.advanceTimersByTime(10000);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(FakeSocket.count).toBe(1);
    transport.destroy();
  });

  it('does not start a fallback connection after destruction', () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.count = 0;
    const transport = new WsTransport();
    transport.open('ws://localhost');
    transport.destroy();
    vi.advanceTimersByTime(20000);
    expect(FakeSocket.count).toBe(0);
  });
});
