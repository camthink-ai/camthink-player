/**
 * 测试台共享类型。播放器相关类型复用 workspace 中 player 的声明，
 * 与运行时加载的 /dist/index.js 同源。
 */

import type { CKStats, LatencyPresetName, PlayMode, PlayerState, TechKind } from 'player';

export type { CKStats, LatencyPresetName, PlayMode, PlayerState, TechKind };
export type TestbedState = PlayerState;
/** 解码路径选择：'auto' 由播放器自动选路，其余为强制单路径。 */
export type TechChoice = 'auto' | Exclude<TechKind, 'whep'>;
/** 界面展示用：初始选择或播放器 state 事件上报的实际路径。 */
export type TechDisplay = TechChoice | TechKind;
export type SourceKind = 'pattern' | 'camera' | 'dump' | 'file';
export type AdapterChoice = 'auto' | 'annexb' | 'avcc';
export type CodecChoice = 'h264' | 'h265';
export type SelectKey = 'source' | 'codec' | 'adapter' | 'tech' | 'latency' | 'mode';
export type NumberKey = 'width' | 'height' | 'fps' | 'bitrate' | 'gop' | 'dropEvery' | 'disconnectAfter';

export interface TestbedConfig {
  source: SourceKind;
  device: string;
  file: string;
  url: string;
  codec: CodecChoice;
  adapter: AdapterChoice;
  headerBytes: string;
  width: string;
  height: string;
  fps: string;
  bitrate: string;
  gop: string;
  tech: TechChoice;
  latency: LatencyPresetName;
  mode: PlayMode;
  dropEvery: string;
  disconnectAfter: string;
  audio: boolean;
  recordFrames: boolean;
}

export type LogLevel = 'info' | 'warning' | 'error';
export type LogCategory = 'action' | 'connection' | 'fallback' | 'error';

export interface LogEntry {
  time: string;
  message: string;
  level: LogLevel;
  category: LogCategory;
  details?: unknown;
}

export interface LogRecordItem extends LogEntry {
  type: 'log';
}

export interface StatsRecordItem {
  type: 'stats';
  time: string;
  data: CKStats;
}

export interface PlayConfigSnapshot {
  source: SourceKind;
  headerBytes?: number;
  codec: CodecChoice | 'auto';
  adapter: AdapterChoice;
  tech: TechChoice;
  mode: PlayMode;
  width: string;
  height: string;
  fps: string;
  gop: string;
  dropEvery: string;
  disconnectAfter: string;
}

export interface PlayConfigRecordItem {
  type: 'play-config';
  time: string;
  data: PlayConfigSnapshot;
}

/** 页面内留存的导出记录（事件 / 指标 / 启动配置）。 */
export type RecordItem = LogRecordItem | StatsRecordItem | PlayConfigRecordItem;

export type BackendStatus = 'checking' | 'online' | 'offline';

/** 以下与 backend/src/frame-logs.ts 的 FrameRecord / FrameLogSnapshot 保持镜像。 */
export type FrameOutcome = 'send-attempt' | 'injected-drop';

export interface FrameRow {
  time: string;
  connectionId: string;
  sequence: number;
  codec: string;
  adapter: string;
  pts90k: number;
  bytes: number;
  nalTypes?: number[];
  keyframe: boolean;
  outcome: FrameOutcome;
}

export interface FrameLogResponse {
  capturedAt: string;
  point: string;
  limit: number;
  omitted: number;
  frames: FrameRow[];
}

export interface CamerasResponse {
  cameras: string[];
}
