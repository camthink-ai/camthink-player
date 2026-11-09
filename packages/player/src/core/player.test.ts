import { describe, expect, it, vi } from 'vitest';
import { CKPlayer } from './player';
import type { CapabilityProfile } from '../shared/capability';
import type { EncodedFrame } from '../shared/types';
import type { Pipeline } from '../pipeline/types';

const capability: CapabilityProfile = {
  webcodecs: true, webcodecsH264: true, webcodecsH265: false,
  mse: true, mseH264: true, mseH265: true, wasm: true, wasmSimd: true,
  wasmThreads: false,
  platform: { iosWebkit: false, safari: false, firefox: false, android: false, mobile: false },
};

describe('initial stream frame', () => {
  it('delivers the initial keyframe to the newly selected decoder', () => {
    const player = new CKPlayer();
    const internal = player as unknown as {
      playing: boolean;
      capability: CapabilityProfile;
      pipeline: Pipeline | null;
      createPipeline: (tech: string) => void;
      onFrame: (frame: EncodedFrame) => void;
    };
    const submit = vi.fn();
    internal.playing = true;
    internal.capability = capability;
    vi.spyOn(internal, 'createPipeline').mockImplementation(() => {
      internal.pipeline = { submit } as unknown as Pipeline;
    });
    const frame: EncodedFrame = { codec: 'h264', data: new Uint8Array([0, 0, 0, 1, 0x65]), nalus: [{offset: 0, size: 5, type: 5}], keyframe: true, seq: 0 };
    internal.onFrame(frame);
    expect(submit).toHaveBeenCalledExactlyOnceWith(frame);
  });

  it('automatically falls back from unsupported HEVC WebCodecs to WASM and preserves parameter sets', () => {
    const player = new CKPlayer();
    const internal = player as unknown as {
      playing: boolean; capability: CapabilityProfile; pipeline: Pipeline | null;
      createPipeline: (tech: string) => void; onFrame: (frame: EncodedFrame) => void;
      dispatchMachine: (input: { type: 'fatal'; code: 'CODEC_UNSUPPORTED' }) => void;
    };
    internal.playing = true;
    internal.capability = { ...capability, webcodecsH265: true, mseH265: false };
    const submit = vi.fn();
    vi.spyOn(internal, 'createPipeline').mockImplementation((tech) => {
      internal.pipeline = { tech, submit } as unknown as Pipeline;
      if (tech === 'wasm') (internal as unknown as { wasmNeedsParameters: boolean }).wasmNeedsParameters = true;
    });
    const parameters: EncodedFrame = { codec: 'h265', data: new Uint8Array([0,0,0,1,64,0,0,0,1,66,0,0,0,1,68]), nalus: [{offset: 0, size: 5, type: 32}, {offset: 5, size: 5, type: 33}, {offset: 10, size: 5, type: 34}], keyframe: false, seq: 0 };
    internal.onFrame(parameters);
    internal.dispatchMachine({ type: 'fatal', code: 'CODEC_UNSUPPORTED' });
    expect(internal.pipeline?.tech).toBe('wasm');
    const keyframe: EncodedFrame = { codec: 'h265', data: new Uint8Array([0,0,0,1,38]), nalus: [{offset: 0, size: 5, type: 19}], keyframe: true, seq: 1 };
    internal.onFrame(keyframe);
    const delivered = submit.mock.lastCall?.[0] as EncodedFrame;
    expect(delivered.nalus.map((n) => n.type)).toEqual([32, 33, 34, 19]);
    expect(Array.from(delivered.data)).toEqual([...parameters.data, ...keyframe.data]);
  });
});
