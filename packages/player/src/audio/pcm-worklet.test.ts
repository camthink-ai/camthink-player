import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { WORKLET_SRC } from './pcm-channel';

describe('PCM audio worklet', () => {
  it('prebuffers once, consumes consecutive blocks and reports sample PTS', () => {
    const postMessage = vi.fn();
    let Processor: new () => { port: { onmessage: (e: { data: unknown }) => void }; process: (input: unknown[], output: Float32Array[][]) => boolean };
    class Base { port = { postMessage, onmessage: vi.fn() }; }
    runInNewContext(WORKLET_SRC, {
      AudioWorkletProcessor: Base,
      registerProcessor: (_name: string, processor: typeof Processor) => { Processor = processor; },
      Float32Array,
      sampleRate: 2560,
      currentTime: 10,
    });
    const worklet = new Processor!();
    worklet.port.onmessage({ data: { cmd: 'config', prebufferFrames: 256 } });
    worklet.port.onmessage({ data: { chunk: new Float32Array(256).fill(0.5), pts90k: 90000 } });
    const first = new Float32Array(128);
    const second = new Float32Array(128);
    worklet.process([], [[first]]);
    worklet.process([], [[second]]);
    expect(first.every(value => value === 0.5)).toBe(true);
    expect(second.every(value => value === 0.5)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ ev: 'clock', pts90k: 99000 }));
  });
});
