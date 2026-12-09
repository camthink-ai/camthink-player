import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { AudioTalker } from './talker';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('releases access granted after talkback has been cancelled', async () => {
  let grantAccess!: (stream: { getTracks: () => { stop: () => void }[] }) => void;
  const permission = new Promise<Parameters<typeof grantAccess>[0]>((resolve) => { grantAccess = resolve; });
  const track = { stop: vi.fn() };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => permission } });
  const AudioContext = vi.fn();
  const WebSocket = vi.fn();
  vi.stubGlobal('AudioContext', AudioContext);
  vi.stubGlobal('WebSocket', WebSocket);

  const talker = new AudioTalker();
  const starting = talker.start({ url: 'ws://talk.invalid' });
  talker.stop();
  grantAccess({ getTracks: () => [track] });
  await starting;

  expect(track.stop).toHaveBeenCalledOnce();
  expect(AudioContext).not.toHaveBeenCalled();
  expect(WebSocket).not.toHaveBeenCalled();
});

it('sends exactly chunkMs of little-endian PCM and carries samples across worklet blocks', async () => {
  type Worklet = { process: (inputs: Float32Array[][]) => boolean };
  let workletOptions!: AudioWorkletNodeOptions;
  let workletSource!: Blob;
  let postWorkletMessage!: (data: unknown) => void;
  const send = vi.fn();
  const stop = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    if (!(blob instanceof Blob)) throw new Error('expected worklet source blob');
    workletSource = blob;
    return 'blob:talk';
  });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000;

    state = 'running';

    audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };

    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));

    close = vi.fn().mockResolvedValue(undefined);
  });
  vi.stubGlobal('WebSocket', class extends EventTarget {
    static OPEN = 1;

    readyState = 1;

    send = send;

    close = vi.fn();

    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
  });
  vi.stubGlobal('AudioWorkletNode', class {
    port = { onmessage: null as ((event: MessageEvent) => void) | null };

    connect = vi.fn();

    disconnect = vi.fn();

    constructor(_context: unknown, _name: string, options: AudioWorkletNodeOptions) {
      workletOptions = options;
      postWorkletMessage = data => this.port.onmessage?.(new MessageEvent('message', { data }));
    }
  });

  const talker = new AudioTalker();
  try {
    await talker.start({ url: 'ws://talk.invalid', sampleRate: 16000, chunkMs: 20 });
    const processor = runInNewContext(`${await workletSource.text()}\nnew CTTalkProcessor(workletOptions)`, {
      workletOptions,
      AudioWorkletProcessor: class { port = { postMessage: postWorkletMessage }; },
      registerProcessor: vi.fn(),
    }) as Worklet;
    const renderBlock = (sample: number) => processor.process([[new Float32Array(128).fill(sample)]]);
    renderBlock(1);
    renderBlock(1);
    expect(send).not.toHaveBeenCalled();
    renderBlock(-1);
    expect(send).toHaveBeenCalledTimes(1);
    renderBlock(0);
    renderBlock(0);
    expect(send).toHaveBeenCalledTimes(2);
    const first = new DataView(send.mock.calls[0][0]);
    const second = new DataView(send.mock.calls[1][0]);
    expect(first.byteLength).toBe(640);
    expect(second.byteLength).toBe(640);
    expect(first.getInt16(0, true)).toBe(32767);
    expect(first.getInt16(638, true)).toBe(-32768);
    expect(second.getInt16(0, true)).toBe(-32768);
    expect(second.getInt16(128, true)).toBe(0);
  } finally {
    talker.stop();
  }
  expect(stop).toHaveBeenCalledOnce();
});
