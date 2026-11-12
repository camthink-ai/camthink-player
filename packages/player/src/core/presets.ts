import type { LatencyPresetName } from '../shared/types';
import type { PlatformInfo } from '../shared/capability';

/**
 * 延迟预设（P4 参数化）。数值移植自底座项目调优结论：
 * balanced 即 neoruntime 的平滑优先参数（宽死区换稳定节奏，Wi-Fi 抖动链路验证）。
 */
export interface LatencyParams {
  /** 起播缓冲（ms） */
  startBufferMs: number;
  /** WebCodecs 展示前吸收网络抖动的延迟（ms） */
  jitterBufferMs: number;
  /** 温和追帧阈值（ms，超过则 playbackRate 提速） */
  chaseStartMs: number;
  /** 追帧倍率 */
  chaseRate: number;
  /** 硬 seek 阈值（ms，超过则跳 live edge） */
  hardSeekMs: number;
  /** 硬 seek 冷却（ms） */
  seekCooldownMs: number;
  /** live edge 后保留缓冲窗口（秒） */
  bufferWindowSec: number;
  /** 输入帧队列上限（超限丢最老 30%） */
  maxPendingFrames: number;
  /** iOS-WebKit 专项：playbackRate 追帧不可靠 → 低频 seek 替代（ne301 结论） */
  usePlaybackRate: boolean;
}

const PRESET_VALUES: Record<LatencyPresetName, Omit<LatencyParams, 'usePlaybackRate'>> = {
  // 无缓冲：到帧即渲染（零起播/零抖动缓冲），仅保留最小限度的追帧与硬 seek
  // 保护。网络抖动会直接体现为画面波动，适合本机/局域网低延迟链路排查。
  raw: {
    startBufferMs: 0,
    jitterBufferMs: 0,
    chaseStartMs: 300,
    chaseRate: 1.1,
    hardSeekMs: 500,
    seekCooldownMs: 2000,
    bufferWindowSec: 1,
    maxPendingFrames: 10,
  },
  ultra: {
    startBufferMs: 300,
    jitterBufferMs: 50,
    chaseStartMs: 800,
    chaseRate: 1.05,
    hardSeekMs: 1000,
    seekCooldownMs: 5000,
    bufferWindowSec: 2,
    maxPendingFrames: 20,
  },
  balanced: {
    startBufferMs: 600,
    jitterBufferMs: 100,
    chaseStartMs: 1500,
    chaseRate: 1.05,
    hardSeekMs: 3000,
    seekCooldownMs: 5000,
    bufferWindowSec: 3,
    maxPendingFrames: 30,
  },
  stable: {
    startBufferMs: 1000,
    jitterBufferMs: 200,
    chaseStartMs: 2500,
    chaseRate: 1.1,
    hardSeekMs: 5000,
    seekCooldownMs: 5000,
    bufferWindowSec: 5,
    maxPendingFrames: 60,
  },
};

export function resolveLatencyParams(
  preset: LatencyPresetName,
  platform?: PlatformInfo
): LatencyParams {
  const values = PRESET_VALUES[preset];
  const chaseByRate = !(platform?.iosWebkit || platform?.safari);
  return { ...values, usePlaybackRate: chaseByRate };
}
