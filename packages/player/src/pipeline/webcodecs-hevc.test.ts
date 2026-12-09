import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveLatencyParams } from '../core/presets';
import { concatAll, h265Nal } from '../testing/nal-fixtures';
import type { EncodedFrame } from '../shared/types';
import type { PipelineContext } from './types';
import { WebCodecsPipeline } from './webcodecs-pipeline';
import { hevcCodecString, parseHevcSpsPtl } from '../media/fmp4/hevc-muxer';

const sps = new Uint8Array([0x42, 1, 1, 1, 0x60, 0, 0, 0, 0, 0, 0, 0, 0, 0, 93]);
function hevcFrame(key: boolean, includeParams = false): EncodedFrame {
  const parts = includeParams ? [h265Nal(32), concatAll(new Uint8Array([0, 0, 0, 1]), sps), h265Nal(34), h265Nal(19)] : [h265Nal(key ? 19 : 1)];
  const types = includeParams ? [32, 33, 34, 19] : [key ? 19 : 1];
  let offset = 0;
  return { codec: 'h265', data: concatAll(...parts), nalus: parts.map((p, i) => { const n = { offset, size: p.length, type: types[i] }; offset += p.length; return n; }), keyframe: key, seq: key ? 1 : 2 };
}
function setup(supported: boolean) {
  const calls = { configs: [] as VideoDecoderConfig[], decoded: [] as Array<{ type: string; data: Uint8Array }> };
  class Decoder {
    static isConfigSupported = vi.fn(async (config: VideoDecoderConfig) => ({ supported, config }));

    state = 'unconfigured';

    decodeQueueSize = 0;

    configure(config: VideoDecoderConfig) { calls.configs.push(config); this.state = 'configured'; }

    decode = vi.fn((chunk: { type: string; data: Uint8Array }) => { calls.decoded.push(chunk); });

    close() { this.state = 'closed'; }
  }
  vi.stubGlobal('VideoDecoder', Decoder);
  vi.stubGlobal('EncodedVideoChunk', class {
    type: string;

    data: Uint8Array;

    constructor(init: { type: string; data: Uint8Array }) {
      this.type = init.type;
      this.data = init.data;
    }
  });
  const ctx = { latency: resolveLatencyParams('balanced'), onFatal: vi.fn(), onReady: vi.fn(), objectFit: 'contain', mode: 'live' } as unknown as PipelineContext;
  return { pipeline: new WebCodecsPipeline(ctx), ctx, calls, Decoder };
}
afterEach(() => vi.unstubAllGlobals());
describe('WebCodecs HEVC', () => {
  it('uses the SPS profile and bit-reversed compatibility flags in the codec string', () => {
    expect(hevcCodecString(parseHevcSpsPtl(sps)!)).toBe('hvc1.1.6.L93');
  });
  it('rejects a truncated HEVC profile header', () => {
    expect(parseHevcSpsPtl(sps.slice(0, 14))).toBeNull();
  });
  it('checks the actual SPS configuration and replays buffered Annex B key and delta frames', async () => {
    const { pipeline, calls, Decoder } = setup(true);
    pipeline.submit(hevcFrame(true, true));
    pipeline.submit(hevcFrame(false));
    await vi.waitFor(() => expect(calls.decoded).toHaveLength(2));
    expect(Decoder.isConfigSupported).toHaveBeenCalledWith({ codec: 'hvc1.1.6.L93', optimizeForLatency: true });
    expect(calls.configs[0].description).toBeUndefined();
    expect(calls.decoded.map(c => c.type)).toEqual(['key', 'delta']);
    expect(Array.from(calls.decoded[0].data.slice(0, 6))).toEqual([0, 0, 0, 1, 64, 1]);
    expect(pipeline.stats().framesIn).toBe(2);
    pipeline.destroy();
  });
  it('reports an unsupported exact configuration without creating a decoder', async () => {
    const { pipeline, calls, ctx } = setup(false);
    pipeline.submit(hevcFrame(true, true));
    await vi.waitFor(() => expect(ctx.onFatal).toHaveBeenCalledWith('CODEC_UNSUPPORTED', expect.objectContaining({ codec: 'hvc1.1.6.L93' })));
    expect(calls.configs).toHaveLength(0);
    pipeline.destroy();
  });
  it('detects an incompatible HEVC profile change instead of using the old configuration', async () => {
    const { pipeline, calls, ctx } = setup(true);
    pipeline.submit(hevcFrame(true, true));
    await vi.waitFor(() => expect(calls.decoded).toHaveLength(1));
    const changed = hevcFrame(true, true);
    const spsIndex = changed.nalus.find(n => n.type === 33);
    changed.data[spsIndex!.offset + 4 + 3] = 2;
    pipeline.submit(changed);
    expect(ctx.onFatal).toHaveBeenCalledWith('CODEC_MISMATCH', expect.any(String));
    expect(calls.decoded).toHaveLength(1);
    pipeline.destroy();
  });
  it('cancels an in-flight HEVC configuration when hidden and starts fresh on return', async () => {
    const { pipeline, calls, Decoder } = setup(true);
    let finish!: (value: { supported: boolean; config: VideoDecoderConfig }) => void;
    Decoder.isConfigSupported.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const doc = new EventTarget() as EventTarget & { hidden: boolean };
    doc.hidden = false;
    vi.stubGlobal('document', doc);
    const internal = pipeline as unknown as { onVisibilityChange: () => void };
    pipeline.submit(hevcFrame(true, true));
    doc.hidden = true; internal.onVisibilityChange();
    for (let i = 0; i < 150; i++) pipeline.submit(hevcFrame(false));
    finish({ supported: true, config: { codec: 'hvc1.1.6.L93' } });
    await Promise.resolve();
    expect(calls.configs).toHaveLength(0);
    doc.hidden = false; internal.onVisibilityChange();
    pipeline.submit(hevcFrame(true));
    await vi.waitFor(() => expect(calls.decoded).toHaveLength(1));
    pipeline.destroy();
  });
  it('does not configure after the pipeline has been destroyed', async () => {
    const { pipeline, calls } = setup(true);
    pipeline.submit(hevcFrame(true, true));
    pipeline.destroy();
    await Promise.resolve(); await Promise.resolve();
    expect(calls.configs).toHaveLength(0);
  });
});
