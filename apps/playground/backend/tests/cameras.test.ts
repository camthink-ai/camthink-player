import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const children: Array<EventEmitter & { stderr: PassThrough; stdout: PassThrough; kill: () => boolean }> = [];
const commands: string[][] = [];
mock.module('node:child_process', { namedExports: {
  spawn: (_file: string, args: string[]) => {
    commands.push(args);
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), stdout: new PassThrough(), kill: () => true });
    children.push(child);
    return child;
  },
  spawnSync: () => ({ stdout: '', status: 0 }),
} });
const { listCameras, startLiveStream } = await import('../src/live.ts');

test('macOS lists cameras without audio and screen devices and captures via AVFoundation', t => {
  const { platform } = process;
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  t.after(() => Object.defineProperty(process, 'platform', { value: platform, configurable: true }));
  let devices: string[] = [];
  listCameras((cameras, error) => { assert.equal(error, undefined); devices = cameras; });
  children[0].stderr.write('[AVFoundation @ 0] AVFoundation video devices:\n[AVFoundation @ 0] [0] FaceTime HD Camera\n[AVFoundation @ 0] [1] Capture screen 0\n[AVFoundation @ 0] AVFoundation audio devices:\n[AVFoundation @ 0] [0] Microphone\n');
  children[0].emit('close', 1); // Enumeration normally exits with a nonzero status.
  assert.deepEqual(devices, ['FaceTime HD Camera']);
  const socket = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, close: () => assert.fail('capture rejected') });
  startLiveStream(socket as never, new URLSearchParams('source=camera&device=FaceTime+HD+Camera'), '.');
  assert.ok(commands[1].includes('avfoundation'));
  assert.ok(commands[1].includes('FaceTime HD Camera:none'));
  socket.emit('close');
});

test('missing FFmpeg reports an error exactly once', t => {
  const { platform } = process;
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  t.after(() => Object.defineProperty(process, 'platform', { value: platform, configurable: true }));
  let calls = 0;
  listCameras((cameras, error) => { calls++; assert.deepEqual(cameras, []); assert.match(error!, /FFmpeg/); });
  const child = children.at(-1)!;
  child.emit('error', new Error('ENOENT'));
  child.emit('close', -2);
  assert.equal(calls, 1);
});
