/**
 * Annex B raw-stream utilities: start-code scanning, NALU type detection, AU description, and protocol wrapping.
 * Shared by dump streaming (dump-stream.ts) and FFmpeg live streaming (live.ts).
 */

export type AdapterName = 'annexb' | 'avcc';
export type CodecName = 'h264' | 'h265';

export interface AuMeta {
  nalTypes: number[];
  keyframe: boolean;
}

function startCodes(buffer: Buffer): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 3 < buffer.length; i++) {
    if (buffer[i] === 0 && buffer[i + 1] === 0 && buffer[i + 2] === 1) { out.push([i, 3]); i += 2; }
    else if (buffer[i] === 0 && buffer[i + 1] === 0 && buffer[i + 2] === 0 && buffer[i + 3] === 1) { out.push([i, 4]); i += 3; }
  }
  return out;
}

function nalType(nal: Buffer, codec: CodecName): number {
  return codec === 'h264' ? nal[0] & 31 : (nal[0] >> 1) & 63;
}

export function describeAu(buffer: Buffer, codec: CodecName): AuMeta {
  const starts = startCodes(buffer);
  const nalus = starts.map(([pos, size], i) => buffer.subarray(pos + size, starts[i + 1]?.[0] ?? buffer.length)).filter(n => n.length);
  const types = nalus.map(n => nalType(n, codec));
  return { nalTypes: types, keyframe: types.some(t => codec === 'h264' ? t === 5 : t >= 16 && t <= 21) };
}

export function wrapAu(buffer: Buffer, adapter: AdapterName, _codec: CodecName, _pts: number): Buffer {
  const starts = startCodes(buffer);
  const nalus = starts.map(([pos, size], i) => buffer.subarray(pos + size, starts[i + 1]?.[0] ?? buffer.length)).filter(n => n.length);
  if (adapter === 'avcc') return Buffer.concat(nalus.flatMap(n => { const len = Buffer.alloc(4); len.writeUInt32BE(n.length); return [len, n]; }));
  return buffer;
}

export interface AuParser {
  push(chunk: Buffer): void;
}

// FFmpeg is configured to emit an AUD before every access unit. Retain incomplete
// NAL units between reads; stdout chunk boundaries are not media boundaries.
export function createAuParser(codec: CodecName, onAu: (au: Buffer) => void): AuParser {
  let buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 32 * 1024 * 1024) throw new Error('access unit exceeds 32 MiB');
      const starts = startCodes(buffer);
      const auds = starts.filter(([p, s]) => p + s < buffer.length && nalType(buffer.subarray(p + s), codec) === (codec === 'h264' ? 9 : 35));
      if (auds.length >= 2) {
        for (let i = 0; i < auds.length - 1; i++) onAu(buffer.subarray(auds[i][0], auds[i + 1][0]));
        buffer = buffer.subarray(auds.at(-1)![0]);
      }
    },
  };
}
