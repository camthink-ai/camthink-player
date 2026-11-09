/**
 * player 全库数据契约（P1 原则：NALU 在适配层解析一次，下游只消费索引）。
 */

export type VideoCodec = 'h264' | 'h265';

export type TechKind = 'webcodecs' | 'mse' | 'wasm' | 'whep';

/** 一条 NALU 的索引项。offset 指向 4 字节起始码首字节（规范帧内已统一为 4 字节起始码）。 */
export interface NaluIndex {
  /** 起始码在 EncodedFrame.data 中的偏移 */
  offset: number;
  /** 含起始码在内到下一条 NALU（或帧尾）的字节数 */
  size: number;
  /** h264: header & 0x1f；h265: (header >> 1) & 0x3f */
  type: number;
}

/** 适配层输出的规范帧：一个 AnnexB 访问单元（AU），NALU 已解析索引。 */
export interface EncodedFrame {
  codec: VideoCodec;
  /** 规范化 AnnexB 数据（4 字节起始码），transferable */
  data: Uint8Array;
  nalus: NaluIndex[];
  keyframe: boolean;
  /** 设备时间戳（90kHz），存在且通过可信性校验时才有值 */
  pts90k?: number;
  dts90k?: number;
  /** 适配层实例内的单调序号 */
  seq: number;
}

/** 从流中解析出的静态描述（SPS 级）。 */
export interface StreamMeta {
  codec: VideoCodec;
  width: number;
  height: number;
  fps?: number;
}

export type PlayerState =
  | 'idle'
  | 'connecting'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'degraded'
  | 'ended'
  | 'error';

export interface CKStats {
  state: PlayerState;
  tech: TechKind | null;
  codec: VideoCodec | null;
  /** 适配层产出帧速率（帧/秒，1Hz 采样） */
  fps: number;
  /** Canvas 管道上一采样周期实际绘制的帧率；MSE 不提供。 */
  renderedFps: number | null;
  /** 传输层包速率（消息/秒） */
  pps: number;
  /** 传输层带宽估算（kB/s） */
  bitrateKBps: number;
  /** 已接收字节数 */
  bytes: number;
  /** MSE 缓冲末尾与播放位置之差（ms），不含端到端延迟；其他管道为 null。 */
  latencyMs: number | null;
  /** MSE 首缓存区间起点至末区间终点的跨度（ms），可能包含间隙。 */
  bufferedMs: number | null;
  /** 因缓冲上限/首 IDR 前丢弃的帧数 */
  droppedFrames: number;
  /** WASM 丢帧原因计数；其他管道不提供。 */
  wasmDrops?: { beforeConfiguration: number; waitingForKeyframe: number; queueOverflow: number; suspended: number };
  /** WASM timings are cumulative per-session averages in milliseconds. */
  wasmPerf?: { decodeMs: number | null; roundTripMs: number | null; renderMs: number | null; queue: number; peakQueue: number; samples: number; initMs: number | null };
  /** 已发生的技术级降级次数 */
  fallbacks: number;
  /** 重连次数 */
  reconnects: number;
}

// ---------------------------------------------------------------------------
// 适配器（SourceAdapter）：把私有帧头协议翻译成 EncodedFrame。
// 运行在 Transport Worker 内（或主线程回退路径），push 一次 = 一条 WS 消息。
// ---------------------------------------------------------------------------

export interface SourceAdapter {
  readonly name: string;
  /** Optional detection state used to bound startup waiting. */
  isDetecting?(): boolean;
  /** 处理一条传输层二进制消息，返回完整产出的帧（data 可被 transfer）。 */
  push(chunk: Uint8Array): EncodedFrame[];
  /** 重连后调用：清状态、重新等待参数集与 IDR。 */
  reset(): void;
}

export type AdapterRef =
  | string
  | { name: string; options?: Record<string, unknown> }
  | (() => Promise<{ default: SourceAdapter } | SourceAdapter>);

export interface AdapterDescriptor {
  name: string;
  options?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 传输层
// ---------------------------------------------------------------------------

export type TransportStatus =
  | { status: 'connecting' }
  | { status: 'open' }
  | { status: 'reconnecting'; attempt: number; delayMs: number }
  | { status: 'closed'; code: number; reason: string }
  | { status: 'superseded'; code: number; reason: string }
  | { status: 'retry-exhausted' }
  | { status: 'error'; message: string }
  | { status: 'parse-error'; message: string };

export interface ReconnectPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
  jitterMs: number;
  maxAttempts: number;
  /** 重试窗口长度：窗口滑过后计数归零 */
  windowMs: number;
  supersededCodes: number[];
  supersededReasons: string[];
  /**
   * 1000–1005 正常关闭后是否仍重连（默认 false：契约语义为服务端策略性关闭）。
   * 电池类设备（30 秒会话制）应开启：正常关闭 = "本段结束，想看请重连"。
   */
  reconnectOnNormalClose: boolean;
}

// ---------------------------------------------------------------------------
// Worker 协议（transport-ws）
// ---------------------------------------------------------------------------

export type WorkerCommand =
  | {
      cmd: 'connect';
      url: string;
      adapter: AdapterDescriptor;
      reconnect?: Partial<ReconnectPolicy>;
    }
  | { cmd: 'disconnect' };

export type WorkerEvent =
  | { ev: 'status'; status: TransportStatus }
  | { ev: 'frame'; frame: EncodedFrame }
  | { ev: 'stats'; bytes: number; messages: number };

// ---------------------------------------------------------------------------
// 对外配置
// ---------------------------------------------------------------------------

export type LatencyPresetName = 'ultra' | 'balanced' | 'stable';

export type PlayMode = 'live' | 'playback';

export interface CKSource {
  transport: {
    type: 'ws';
    url: string;
    /** 覆盖重连策略（可选） */
    reconnect?: Partial<ReconnectPolicy>;
  };
  adapter: AdapterRef;
  /** 'auto'：由首帧嗅探决定（默认） */
  codec?: VideoCodec | 'auto';
  /**
   * live（默认）：低延迟追帧策略；
   * playback：全量缓冲、禁追帧，支持 seek/倍速（技术固定 MSE）
   */
  mode?: PlayMode;
  /** 音频（可选，配置即开启；PCM S16LE 裸流通道） */
  audio?: {
    /** 显式开关（默认 true；置 false 可临时关音频而不删配置） */
    enabled?: boolean;
    url: string;
    sampleRate?: number;
    channels?: number;
    /** A/V 同步：视频向音频缓冲深度对齐的微调（默认开启，150ms 阈值） */
    sync?: { maxDriftMs?: number } | false;
  };
}

export interface FallbackPolicy {
  /** 技术级降级链（按优先级）。默认按能力探测自动生成。 */
  techChain?: TechKind[];
  /** 硬解不可用时是否允许请求宿主切换码流（默认 true） */
  allowStreamFallback: boolean;
  /** 是否允许自动使用 WASM 软解兜底（默认 true；显式 techChain 单独控制） */
  allowQualityFallback: boolean;
  /** 同技术看门狗重启上限，超过后按技术级降级处理 */
  maxInternalRestarts: number;
}

export interface CKPlayerOptions {
  latency?: LatencyPresetName;
  fallback?: Partial<FallbackPolicy>;
  /** WASM 内核配置（软解兜底；默认使用随包分发的内核资产） */
  wasm?: { kernelBaseUrl?: string };
  /** 日志级别，默认 'warn' */
  logLevel?: 'debug' | 'info' | 'warn' | 'silent';
}

/** 码流级降级请求：宿主收到事件后切换后端编码并回传结果。 */
export interface StreamChangeRequest {
  codec: VideoCodec;
  reason: 'codec-mismatch' | 'decode-fallback';
  current: { codec: VideoCodec; tech: TechKind | null };
}

export interface StreamChangeResponse {
  accepted: boolean;
  /** 可选：切换后的流地址（宿主主动换 URL 时提供，库会重连该地址） */
  url?: string;
}
