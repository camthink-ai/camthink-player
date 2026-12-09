import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

class FakeProcess extends EventEmitter {
  stdout = new PassThrough();

  stderr = new PassThrough();

  killed = false;

  kill() { this.killed = true; this.emit('close', 0); return true; }
}
class FakeSocket extends EventEmitter {
  readyState = 1;

  bufferedAmount = 0;

  frames: Buffer[] = [];

  send(data: Buffer) { this.frames.push(data); }

  close() { this.readyState = 3; this.emit('close'); }
}

test('camera clients share an encoder and reconnect without reopening the device', async t => {
  const { platform } = process;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  t.after(() => Object.defineProperty(process, 'platform', { value: platform, configurable: true }));
  const children: FakeProcess[] = [];
  mock.module('node:child_process', {
    namedExports: {
      spawn: () => { const child = new FakeProcess(); children.push(child); return child; },
      // ffmpeg-pids.ts uses spawnSync for process reaping (nothing to kill in the test environment; empty output is fine)
      spawnSync: () => ({ stdout: '', status: 0 }),
    },
  });
  const { startLiveStream } = await import('../src/live.ts');
  const params = new URLSearchParams('source=camera&device=Test+Camera&codec=h264&adapter=annexb');
  const first = new FakeSocket();
  const second = new FakeSocket();
  startLiveStream(first as never, params, '.');
  startLiveStream(second as never, params, '.');
  assert.equal(children.length, 1);
  // AUD + SPS + IDR, followed by the next AUD to flush the first access unit.
  const keyframe = Buffer.from([0, 0, 0, 1, 9, 0xf0, 0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x65, 1, 0, 0, 0, 1, 9, 0xf0, 0, 0, 0, 1, 0x41, 1]);
  children[0].stdout.write(keyframe);
  assert.equal(first.frames.length, 1);
  assert.equal(second.frames.length, 1);
  first.close(); second.close();
  const reconnect = new FakeSocket();
  startLiveStream(reconnect as never, params, '.');
  assert.equal(children.length, 1);
  assert.equal(children[0].killed, false);
  reconnect.close();
  await new Promise(resolve => { setTimeout(resolve, 1100); });
  assert.equal(children[0].killed, true);
});
