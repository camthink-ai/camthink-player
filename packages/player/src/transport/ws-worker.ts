/**
 * Transport Worker: WebSocket stream receiving + built-in adapter parsing; frames
 * are posted back to the main thread zero-copy as transferables.
 * See WorkerCommand / WorkerEvent in shared/types.ts for the protocol.
 */

import { createBuiltinAdapter } from '../adapters/registry';
import type {
  EncodedFrame,
  TransportStatus,
  WorkerCommand,
  WorkerEvent,
} from '../shared/types';
import { WsDriver } from './driver';

const ctx = globalThis as unknown as {
  postMessage(msg: WorkerEvent, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerCommand>) => void) | null;
};

let driver: WsDriver | null = null;
let statsTimer: ReturnType<typeof setInterval> | null = null;

function postEvent(ev: WorkerEvent, transfer?: Transferable[]): void {
  ctx.postMessage(ev, transfer);
}

function postStatus(status: TransportStatus): void {
  postEvent({ ev: 'status', status });
}

ctx.onmessage = (e: MessageEvent<WorkerCommand>) => {
  const msg = e.data;
  if (!msg) return;
  switch (msg.cmd) {
    case 'connect': {
      teardown();
      let adapter;
      try {
        adapter = createBuiltinAdapter(msg.adapter);
        if (!adapter) throw new Error(`unknown adapter: ${msg.adapter.name}`);
      } catch (err) {
        postStatus({ status: 'configuration-error', message: `adapter: ${String(err)}` });
        return;
      }
      driver = new WsDriver(adapter, {
        status: postStatus,
        frame: (frame: EncodedFrame) => {
          postEvent({ ev: 'frame', frame }, [frame.data.buffer as ArrayBuffer]);
        },
      }, msg.reconnect);
      driver.start(msg.url);
      statsTimer = setInterval(() => {
        if (!driver) return;
        const s = driver.getStats();
        postEvent({ ev: 'stats', bytes: s.bytes, messages: s.messages });
      }, 1000);
      break;
    }
    case 'disconnect': {
      teardown();
      postStatus({ status: 'closed', code: 1000, reason: 'client-disconnect' });
      break;
    }
    default:
      break;
  }
};

function teardown(): void {
  if (statsTimer !== null) {
    clearInterval(statsTimer);
    statsTimer = null;
  }
  driver?.stop();
  driver = null;
}
