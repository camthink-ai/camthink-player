import type { EncodedFrame, SourceAdapter } from '../shared/types';
import { NaluFramer, normalizeToAnnexB } from './base';

/** AVCC (4-byte big-endian length prefix) adapter: each message is a self-contained NALU sequence. */
export function createAvccAdapter(): SourceAdapter {
  const framer = new NaluFramer({ framing: 'message', maxBufferBytes: 4 * 1024 * 1024 });
  return {
    name: 'avcc',
    push(chunk: Uint8Array, timestamp?: { pts90k?: number; dts90k?: number }): EncodedFrame[] {
      const annexb = normalizeToAnnexB(chunk);
      const frames = framer.push(annexb, timestamp);
      return [...frames, ...framer.endMessage(timestamp)];
    },
    reset() {
      framer.reset();
    },
  };
}
