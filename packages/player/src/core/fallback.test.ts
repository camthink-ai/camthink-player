import { describe, expect, it } from 'vitest';
import { FallbackMachine, selectTechChain } from './fallback';
import type { CapabilityProfile } from '../shared/capability';
import type { FallbackPolicy } from '../shared/types';

const platform = { iosWebkit: false, safari: false, firefox: false, android: false, mobile: false };

const capFull: CapabilityProfile = {
  webcodecs: true,
  webcodecsH264: true,
  webcodecsH265: false, // simulate a browser without a usable HEVC WebCodecs path
  mse: true,
  mseH264: true,
  mseH265: true,
  wasm: true,
  wasmSimd: true,
  wasmThreads: false,
  platform,
};

const capNoWebCodecs: CapabilityProfile = { ...capFull, webcodecsH264: false };
const capNoHevc: CapabilityProfile = { ...capFull, mseH265: false };

const policy: FallbackPolicy = {
  allowStreamFallback: true,
  allowQualityFallback: false,
  maxInternalRestarts: 3,
};

describe('selectTechChain', () => {
  it('h264 全能力 → webcodecs 优先', () => {
    expect(selectTechChain('h264', capFull, policy)).toEqual(['webcodecs', 'mse']);
  });

  it('h264 全能力 + 允许软解 → wasm 为链尾兜底', () => {
    expect(selectTechChain('h264', capFull, { ...policy, allowQualityFallback: true })).toEqual([
      'webcodecs',
      'mse',
      'wasm',
    ]);
  });

  it('h265 不具备 WebCodecs 能力时使用 mse', () => {
    expect(selectTechChain('h265', capFull, policy)).toEqual(['mse']);
  });

  it('h265 WebCodecs 候选支持时优先尝试，并可回退 MSE', () => {
    const m = new FallbackMachine();
    const capability = { ...capFull, webcodecsH265: true };
    expect(m.dispatch({ type: 'start', codec: 'h265', capability, policy }).actions).toEqual([{ type: 'use-tech', tech: 'webcodecs' }]);
    expect(m.dispatch({ type: 'fatal', code: 'CODEC_UNSUPPORTED' }).actions).toEqual([{ type: 'use-tech', tech: 'mse' }]);
  });

  it('h265 无 HEVC 硬解 → 空链（未开软解）', () => {
    expect(selectTechChain('h265', capNoHevc, policy)).toEqual([]);
  });

  it('h265 无 HEVC 硬解 + 允许软解 → 直入 wasm', () => {
    expect(selectTechChain('h265', capNoHevc, { ...policy, allowQualityFallback: true })).toEqual([
      'wasm',
    ]);
  });

  it('policy.techChain 覆盖顺序（仍按能力过滤）', () => {
    expect(selectTechChain('h264', capNoWebCodecs, { ...policy, techChain: ['webcodecs', 'mse'] })).toEqual([
      'mse',
    ]);
  });
});

describe('FallbackMachine', () => {
  it('H.264：webcodecs → mse → 终止', () => {
    const m = new FallbackMachine();
    let out = m.dispatch({ type: 'start', codec: 'h264', capability: capFull, policy });
    expect(m.state).toBe('switching');
    expect(out.actions).toEqual([{ type: 'use-tech', tech: 'webcodecs' }]);
    expect(out.transition?.from).toBeNull();
    expect(out.transition?.to).toBe('webcodecs');

    m.dispatch({ type: 'ready' });
    expect(m.state).toBe('running');

    out = m.dispatch({ type: 'fatal', code: 'DECODE_ERROR' });
    expect(out.actions).toEqual([{ type: 'use-tech', tech: 'mse' }]);
    expect(out.transition?.level).toBe('tech');

    m.dispatch({ type: 'ready' });
    out = m.dispatch({ type: 'fatal', code: 'DECODE_ERROR' });
    // h264 has no stream level to degrade to: no wasm → terminal
    expect(m.state).toBe('terminal');
    expect(out.actions[0]).toMatchObject({ type: 'terminal' });
    expect(out.actions[0].type === 'terminal' && out.actions[0].error.code).toBe('DECODE_ERROR');
  });

  it('H.265 码流级降级：request-stream → 新流到达 → h264 链', () => {
    const m = new FallbackMachine();
    m.dispatch({ type: 'start', codec: 'h265', capability: capFull, policy });
    m.dispatch({ type: 'ready' });

    // SPS probe failure → stream level
    let out = m.dispatch({ type: 'codec-mismatch' });
    expect(m.state).toBe('waiting-stream');
    expect(out.actions).toEqual([{ type: 'request-stream', codec: 'h264' }]);
    expect(out.transition?.level).toBe('stream');

    // fatal no longer advances while waiting-stream
    expect(m.dispatch({ type: 'fatal', code: 'DECODE_ERROR' }).actions).toEqual([]);

    // host finished switching streams; h264 arrives
    out = m.dispatch({ type: 'stream-arrived', codec: 'h264' });
    expect(out.actions).toEqual([{ type: 'use-tech', tech: 'webcodecs' }]);
    expect(m.currentTech).toBe('webcodecs');
    m.dispatch({ type: 'ready' });
    expect(m.state).toBe('running');
  });

  it('宿主拒绝切流且无 wasm → 终止 CODEC_MISMATCH', () => {
    const m = new FallbackMachine();
    m.dispatch({ type: 'start', codec: 'h265', capability: capFull, policy });
    m.dispatch({ type: 'codec-mismatch' });
    const out = m.dispatch({ type: 'stream-declined' });
    expect(m.state).toBe('terminal');
    expect(out.actions[0].type).toBe('terminal');
    expect(out.actions[0].type === 'terminal' && out.actions[0].error.code).toBe('CODEC_MISMATCH');
  });

  it('宿主拒绝切流时保留导致切流的原始错误', () => {
    const m = new FallbackMachine();
    m.dispatch({ type: 'start', codec: 'h265', capability: capFull, policy: { ...policy, techChain: ['wasm'] } });
    m.dispatch({ type: 'fatal', code: 'WASM_LOAD_FAILED' });
    const out = m.dispatch({ type: 'stream-declined' });
    expect(out.actions[0].type === 'terminal' && out.actions[0].error.code).toBe('WASM_LOAD_FAILED');
  });

  it('H.265 codec-mismatch：链中有 wasm → 先降软解（技术级）', () => {
    const m = new FallbackMachine();
    const allowWasm = { ...policy, allowQualityFallback: true };
    m.dispatch({ type: 'start', codec: 'h265', capability: capFull, policy: allowWasm });
    expect(m.techChain).toEqual(['mse', 'wasm']);
    m.dispatch({ type: 'ready' });
    const out = m.dispatch({ type: 'codec-mismatch' });
    expect(out.actions).toEqual([{ type: 'use-tech', tech: 'wasm' }]);
    expect(out.transition?.level).toBe('tech');
    // wasm also fails → stream level
    m.dispatch({ type: 'ready' });
    const out2 = m.dispatch({ type: 'fatal', code: 'DECODE_ERROR' });
    expect(out2.actions).toEqual([{ type: 'request-stream', codec: 'h264' }]);
    expect(out2.transition?.level).toBe('stream');
  });

  it('H.265 无硬解 + 允许软解 → 直入 wasm（最终兜底）', () => {
    const m = new FallbackMachine();
    const allowWasm = { ...policy, allowQualityFallback: true };
    const out = m.dispatch({ type: 'start', codec: 'h265', capability: capNoHevc, policy: allowWasm });
    expect(m.techChain).toEqual(['wasm']);
    expect(out.actions).toEqual([{ type: 'use-tech', tech: 'wasm' }]);
  });

  it('能力空链 → 启动即终止 CODEC_UNSUPPORTED', () => {
    const m = new FallbackMachine();
    const out = m.dispatch({ type: 'start', codec: 'h265', capability: capNoHevc, policy });
    expect(m.state).toBe('terminal');
    expect(out.actions[0].type === 'terminal' && out.actions[0].error.code).toBe('CODEC_UNSUPPORTED');
  });

  it('stall：同技术重启至上限后转技术级', () => {
    const m = new FallbackMachine();
    m.dispatch({ type: 'start', codec: 'h264', capability: capFull, policy });
    m.dispatch({ type: 'ready' });

    for (let i = 0; i < 3; i++) {
      const out = m.dispatch({ type: 'stall' });
      expect(out.actions).toEqual([{ type: 'restart-tech', tech: 'webcodecs' }]);
      m.dispatch({ type: 'ready' });
    }
    // 4th stall: restart budget exhausted → tech-level degradation
    const out = m.dispatch({ type: 'stall' });
    expect(out.actions).toEqual([{ type: 'use-tech', tech: 'mse' }]);
    expect(out.transition?.level).toBe('tech');
  });

  it('idle/terminal 态忽略输入', () => {
    const m = new FallbackMachine();
    expect(m.dispatch({ type: 'fatal', code: 'DECODE_ERROR' }).actions).toEqual([]);
    expect(m.dispatch({ type: 'stall' }).actions).toEqual([]);
  });
});
