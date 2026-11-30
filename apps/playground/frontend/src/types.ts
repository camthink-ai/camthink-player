/**
 * Testbed shared types. Player-related types are reused from the player package's declarations
 * in the workspace, the same source as the runtime-loaded /dist/index.js.
 */

import type { CTStats, LatencyPresetName, PlayMode, PlayerState, TechKind } from '@camthink/player';

export type { CTStats, LatencyPresetName, PlayMode, PlayerState, TechKind };
export type TestbedState = PlayerState;
/** Decode-path selection: 'auto' lets the player choose; the rest force a single path. */
export type TechChoice = 'auto' | Exclude<TechKind, 'whep'>;
/** For UI display: the initial selection or the actual path reported by the player's state events. */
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
  ptsOffset: string;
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
  data: CTStats;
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

/** In-page retained export records (events / metrics / startup config). */
export type RecordItem = LogRecordItem | StatsRecordItem | PlayConfigRecordItem;

export type BackendStatus = 'checking' | 'online' | 'offline';

/** The following mirror FrameRecord / FrameLogSnapshot in backend/src/frame-logs.ts. */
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
