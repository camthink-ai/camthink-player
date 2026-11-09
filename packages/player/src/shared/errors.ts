export type CKErrorCode =
  | 'NETWORK_ERROR'
  | 'AUTH_FAILED'
  | 'SUPERSEDED'
  | 'RETRY_EXHAUSTED'
  | 'PROTOCOL_PARSE_ERROR'
  | 'STREAM_FORMAT_ERROR'
  | 'NO_KEYFRAME_TIMEOUT'
  | 'CODEC_UNSUPPORTED'
  | 'CODEC_MISMATCH'
  | 'DECODE_ERROR'
  | 'CONFIGURE_FAILED'
  | 'WORKER_CRASHED'
  | 'WASM_LOAD_FAILED'
  | 'RENDER_INIT_FAILED'
  | 'DESTROYED';

export interface CKError {
  code: CKErrorCode;
  /** fatal=true：降级链已耗尽，播放停止；false：已被处理，仅通知 */
  fatal: boolean;
  tech?: 'webcodecs' | 'mse' | 'wasm' | 'whep';
  detail?: unknown;
  /** 引擎采取的恢复动作（人读） */
  recovery?: string;
}

export function ckError(
  code: CKErrorCode,
  opts: { fatal?: boolean; tech?: CKError['tech']; detail?: unknown; recovery?: string } = {}
): CKError {
  return {
    code,
    fatal: opts.fatal ?? true,
    tech: opts.tech,
    detail: opts.detail,
    recovery: opts.recovery,
  };
}
