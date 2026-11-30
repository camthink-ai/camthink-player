import type { EncodedFrame, SourceAdapter } from '../shared/types';
import { NaluFramer } from './base';

export interface AnnexBAdapterOptions {
  /** 'stream' (default): the byte stream may be cut anywhere; 'message': each message is a self-contained AU */
  framing?: 'stream' | 'message';
}

/** Generic Annex B raw-stream adapter (no frame-header protocol). */
export function createAnnexbAdapter(options: AnnexBAdapterOptions = {}): SourceAdapter {
  const framer = new NaluFramer({ framing: options.framing ?? 'stream' });
  return {
    name: 'annexb',
    push(chunk: Uint8Array): EncodedFrame[] {
      const frames = framer.push(chunk);
      if (options.framing === 'message') {
        return [...frames, ...framer.endMessage()];
      }
      return frames;
    },
    reset() {
      framer.reset();
    },
  };
}
