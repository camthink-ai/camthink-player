/**
 * FallbackMachine: a three-axis degradation state machine — tech × stream × quality
 * (P2: decisions centralized, pure logic, unit-testable).
 * The Player executes the Actions it outputs; each degradation emits a FallbackTransition for event reporting.
 */

import type {
  FallbackPolicy,
  TechKind,
  VideoCodec,
} from '../shared/types';
import type { CapabilityProfile } from '../shared/capability';
import type { CTErrorCode, CTError } from '../shared/errors';
import { ctError } from '../shared/errors';
import type { FallbackLevel } from '../shared/events';

export type FsmStateName =
  | 'idle'
  | 'switching'
  | 'running'
  | 'restarting'
  | 'waiting-stream'
  | 'terminal';

export type FsmInput =
  | { type: 'start'; codec: VideoCodec; capability: CapabilityProfile; policy: FallbackPolicy }
  | { type: 'ready' }
  | { type: 'fatal'; code: CTErrorCode }
  | { type: 'codec-mismatch' }
  | { type: 'stream-arrived'; codec: VideoCodec }
  | { type: 'stream-declined' }
  | { type: 'stall' };

export type FsmAction =
  | { type: 'use-tech'; tech: TechKind }
  | { type: 'restart-tech'; tech: TechKind }
  | { type: 'request-stream'; codec: VideoCodec }
  | { type: 'terminal'; error: CTError };

export interface FallbackTransition {
  from: TechKind | null;
  to: TechKind | 'stream-switch' | 'none';
  level: FallbackLevel;
  reason: string;
}

export interface FsmOutput {
  actions: FsmAction[];
  transition?: FallbackTransition;
}

/** Generate the tech chain filtered by capability (policy.techChain can override the order). */
export function selectTechChain(
  codec: VideoCodec,
  capability: CapabilityProfile,
  policy: FallbackPolicy
): TechKind[] {
  // wasm is the final fallback: hardware-decode chain (filtered by codec capability) comes first
  const preferred: TechKind[] = ['webcodecs', 'mse', 'wasm'];
  const ordered = policy.techChain ? policy.techChain : preferred;
  const available = ordered.filter((tech) => {
    if (tech === 'webcodecs') {
      return codec === 'h264' ? capability.webcodecsH264 : capability.webcodecsH265;
    }
    if (tech === 'mse') {
      return codec === 'h264' ? capability.mseH264 : capability.mseH265;
    }
    if (tech === 'wasm') {
      // An explicitly specified techChain counts as expert mode: only require WebAssembly to exist (for testing / forced software decode).
      const explicit = policy.techChain !== undefined;
      return capability.wasm && (policy.allowQualityFallback || explicit);
    }
    return false; // WHEP is connected via a dedicated source and stays out of the fallback chain
  });
  return available;
}

export class FallbackMachine {
  state: FsmStateName = 'idle';

  techChain: TechKind[] = [];

  techIndex = -1;

  codec: VideoCodec | null = null;

  private capability: CapabilityProfile | null = null;

  private policy: FallbackPolicy | null = null;

  private restarts = 0;

  /** Stream-level degradation is requested only once: after a decline, never re-request (otherwise infinite loop with the host). */
  private streamFallbackTried = false;

  private streamFallbackCause: CTErrorCode = 'CODEC_MISMATCH';

  get currentTech(): TechKind | null {
    return this.techIndex >= 0 ? this.techChain[this.techIndex] ?? null : null;
  }

  dispatch(input: FsmInput): FsmOutput {
    switch (input.type) {
      case 'start':
        return this.onStart(input);
      case 'ready':
        return this.onReady();
      case 'fatal':
        return this.onFatal(input.code, input);
      case 'codec-mismatch':
        return this.onCodecMismatch();
      case 'stream-arrived':
        return this.onStreamArrived(input.codec);
      case 'stream-declined':
        return this.onStreamDeclined();
      case 'stall':
        return this.onStall();
      // no default
    }
  }

  private onStart(input: {
    codec: VideoCodec;
    capability: CapabilityProfile;
    policy: FallbackPolicy;
  }): FsmOutput {
    if (this.state !== 'idle' && this.state !== 'terminal') {
      return { actions: [] };
    }
    this.codec = input.codec;
    this.capability = input.capability;
    this.policy = input.policy;
    this.restarts = 0;
    this.techChain = selectTechChain(input.codec, input.capability, input.policy);
    if (this.techChain.length === 0) {
      this.state = 'terminal';
      return {
        actions: [
          {
            type: 'terminal',
            error: ctError('CODEC_UNSUPPORTED', {
              detail: { codec: input.codec, platform: input.capability.platform },
              recovery: 'no tech in fallback chain can decode this codec',
            }),
          },
        ],
      };
    }
    this.techIndex = 0;
    this.state = 'switching';
    return {
      actions: [{ type: 'use-tech', tech: this.techChain[0] }],
      transition: {
        from: null,
        to: this.techChain[0],
        level: 'tech',
        reason: 'initial selection',
      },
    };
  }

  private onReady(): FsmOutput {
    if (this.state === 'switching' || this.state === 'restarting') {
      this.state = 'running';
      // Note: restarts is NOT reset here — the count of consecutive watchdog restarts must
      // accumulate across ready events; otherwise every brief recovery would reset the budget
      // and maxInternalRestarts would never be reached.
    }
    return { actions: [] };
  }

  private onFatal(code: CTErrorCode, _input?: FsmInput): FsmOutput {
    if (this.state === 'idle' || this.state === 'terminal' || this.state === 'waiting-stream') {
      return { actions: [] };
    }
    const prevTech = this.currentTech;
    const next = this.techIndex + 1;
    if (next < this.techChain.length) {
      this.techIndex = next;
      this.state = 'switching';
      this.restarts = 0;
      return {
        actions: [{ type: 'use-tech', tech: this.techChain[next] }],
        transition: { from: prevTech, to: this.techChain[next], level: 'tech', reason: code },
      };
    }
    return this.degradeBeyondTechs(code, prevTech);
  }

  /** Tech chain exhausted: h265 → stream level (ask the host to switch to h264, once only); then quality level / terminal. */
  private degradeBeyondTechs(code: CTErrorCode, prevTech: TechKind | null): FsmOutput {
    if (this.codec === 'h265' && this.policy?.allowStreamFallback && !this.streamFallbackTried) {
      this.streamFallbackTried = true;
      this.streamFallbackCause = code;
      this.state = 'waiting-stream';
      return {
        actions: [{ type: 'request-stream', codec: 'h264' }],
        transition: { from: prevTech, to: 'stream-switch', level: 'stream', reason: code },
      };
    }
    if (this.policy?.allowQualityFallback && this.capability?.wasm && !this.techChain.includes('wasm')) {
      // If wasm fails afterwards, the resulting fatal moves the FSM into the terminal state.
      this.techChain = [...this.techChain, 'wasm'];
      this.techIndex = this.techChain.length - 1;
      this.state = 'switching';
      return {
        actions: [{ type: 'use-tech', tech: 'wasm' }],
        transition: { from: prevTech, to: 'wasm', level: 'quality', reason: code },
      };
    }
    this.state = 'terminal';
    return {
      actions: [{ type: 'terminal', error: ctError(code, { detail: { codec: this.codec } }) }],
    };
  }

  private onCodecMismatch(): FsmOutput {
    // Real SPS probe failed: the current codec is undecodable on the hardware chain.
    // While wasm is still in the chain, degrade to wasm first (tech level); only after the chain
    // is exhausted go to stream level — same path as onFatal.
    return this.onFatal('CODEC_MISMATCH');
  }

  private onStreamArrived(codec: VideoCodec): FsmOutput {
    if (this.state !== 'waiting-stream' && this.state !== 'running') {
      return { actions: [] };
    }
    this.codec = codec;
    this.techChain = selectTechChain(codec, this.capability!, this.policy!);
    this.restarts = 0;
    this.streamFallbackTried = false;
    if (this.techChain.length === 0) {
      this.state = 'terminal';
      return {
        actions: [
          { type: 'terminal', error: ctError('CODEC_UNSUPPORTED', { detail: { codec } }) },
        ],
      };
    }
    this.techIndex = 0;
    this.state = 'switching';
    return {
      actions: [{ type: 'use-tech', tech: this.techChain[0] }],
      transition: {
        from: null,
        to: this.techChain[0],
        level: 'stream',
        reason: 'stream switched after fallback request',
      },
    };
  }

  private onStreamDeclined(): FsmOutput {
    if (this.state !== 'waiting-stream') return { actions: [] };
    return this.degradeBeyondTechs(this.streamFallbackCause, this.currentTech);
  }

  private onStall(): FsmOutput {
    if (this.state !== 'running' && this.state !== 'restarting' && this.state !== 'switching') {
      return { actions: [] };
    }
    const tech = this.currentTech;
    const max = this.policy?.maxInternalRestarts ?? 3;
    if (this.restarts < max && tech) {
      this.restarts += 1;
      this.state = 'restarting';
      return { actions: [{ type: 'restart-tech', tech }] };
    }
    return this.onFatal('NO_KEYFRAME_TIMEOUT', { type: 'stall' });
  }
}
