/**
 * 工作台静态配置：默认值、选项列表与状态文案。
 */

import type { AdapterChoice, CodecChoice, LatencyPresetName, PlayMode, SelectKey, SourceKind, TechChoice, TestbedConfig, TestbedState } from '@/types';

export const stateLabels: Record<TestbedState, string> = { idle: '待机', connecting: '连接中', buffering: '缓冲中', playing: '播放中', paused: '已暂停', degraded: '恢复中', ended: '已结束', error: '播放错误' };

export function createDefaultConfig(query: URLSearchParams): TestbedConfig {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const techParam = query.get('tech');
  const config: TestbedConfig = {
    source: 'pattern',
    device: '',
    file: '',
    url: `${proto}//${location.host}/stream?file=sample.h264&adapter=annexb&fps=25`,
    codec: 'h264',
    adapter: 'annexb',
    headerBytes: '0',
    width: '640',
    height: '360',
    fps: '25',
    bitrate: '1000',
    gop: '50',
    tech: ['mse', 'webcodecs', 'wasm', 'hevcjs'].includes(techParam ?? '') ? techParam as TechChoice : 'auto',
    latency: 'balanced',
    mode: query.get('mode') === 'playback' ? 'playback' : 'live',
    dropEvery: '0',
    disconnectAfter: '0',
    audio: false,
    recordFrames: true,
  };
  if (config.mode === 'playback') config.source = 'dump';
  return config;
}

export const selectLabels: Record<SelectKey, string> = { source: '输入类型', codec: '视频编码', adapter: '流协议', tech: '解码路径', latency: '延迟预设', mode: '播放模式' };

export const sourceOptions: ReadonlyArray<readonly [SourceKind, string]> = [['pattern', '实时测试画面'], ['camera', '本机摄像头（Windows）'], ['dump', '已有裸流 / 自定义地址'], ['file', '文件循环编码']];
export const codecOptions: ReadonlyArray<readonly [CodecChoice, string]> = [['h264', 'H.264'], ['h265', 'H.265']];
export const adapterOptions: ReadonlyArray<readonly [AdapterChoice, string]> = [['auto', '自动识别'], ['annexb', 'Annex B'], ['avcc', 'AVCC'], ['lenpfx', '长度前缀（Hailo 系）']];
export const techOptions: ReadonlyArray<readonly [TechChoice, string]> = [['auto', '自动选择'], ['webcodecs', 'WebCodecs'], ['mse', 'MSE'], ['wasm', 'WASM'], ['hevcjs', 'HEVC.js（实验）']];
export const latencyOptions: ReadonlyArray<readonly [LatencyPresetName, string]> = [['raw', '无缓冲'], ['balanced', 'Balanced'], ['ultra', 'Ultra'], ['stable', 'Stable']];
export const modeOptions: ReadonlyArray<readonly [PlayMode, string]> = [['live', '实时直播'], ['playback', '回放（仅裸流）']];

