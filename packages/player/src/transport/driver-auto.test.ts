import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAutoAdapter } from '../adapters/auto';
import { WsDriver } from './driver';

class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2;
  static last: FakeWebSocket;
  readyState = FakeWebSocket.CONNECTING;
  binaryType = '';
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_url: string) { FakeWebSocket.last = this; }
  close() { this.readyState = FakeWebSocket.CLOSING; }
  addEventListener() {}
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('automatic adapter transport failure', () => {
  it('reports a fatal parse status after the detection timeout', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const status = vi.fn();
    const driver = new WsDriver(createAutoAdapter(), { status, frame: vi.fn() });
    driver.start('ws://localhost');
    FakeWebSocket.last.open();
    vi.advanceTimersByTime(10000);
    expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'parse-error', message: expect.stringContaining('timed out') }));
    driver.stop();
  });
  it('reports adapter limit errors without crashing the transport', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const status = vi.fn();
    const driver = new WsDriver(createAutoAdapter({ maxBytes: 1024 }), { status, frame: vi.fn() });
    driver.start('ws://localhost');
    FakeWebSocket.last.open();
    FakeWebSocket.last.onmessage?.({ data: new ArrayBuffer(1025) });
    expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'parse-error', message: expect.stringContaining('limit reached') }));
    driver.stop();
  });
});
