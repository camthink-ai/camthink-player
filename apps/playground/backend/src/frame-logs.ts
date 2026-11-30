// Bounded, ephemeral testbed-side frame metadata; never stores media payloads.
// FrameRow/FrameLogResponse in frontend/src/types.ts mirror this structure.

export type FrameOutcome = 'send-attempt' | 'injected-drop';

export interface FrameRecord {
  time: string;
  connectionId: string;
  sequence: number;
  codec: string;
  adapter: string;
  pts90k: number;
  bytes: number;
  nalTypes: number[];
  keyframe: boolean;
  outcome: FrameOutcome;
}

export interface FrameLogSnapshot {
  capturedAt: string;
  point: 'testbed-source';
  limit: number;
  omitted: number;
  frames: FrameRecord[];
}

const MAX_SESSIONS = 16;
const MAX_FRAMES = 50000;
const TTL_MS = 30 * 60 * 1000;

interface FrameSession {
  frames: FrameRecord[];
  omitted: number;
  updated: number;
}

const sessions = new Map<string, FrameSession>();

const validId = (id: string | null | undefined): id is string => /^[a-f0-9-]{36}$/.test(id || '');

function prune() {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.updated > TTL_MS) sessions.delete(id);
}

export function appendFrame(id: string | null | undefined, frame: FrameRecord) {
  if (!validId(id)) return;
  prune();
  let session = sessions.get(id);
  if (!session) {
    while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
    session = { frames: [], omitted: 0, updated: 0 };
    sessions.set(id, session);
  }
  session.updated = Date.now();
  if (session.frames.length >= MAX_FRAMES) { session.omitted++; return; }
  session.frames.push(frame);
}

export function readFrames(id: string | null | undefined): FrameLogSnapshot | null {
  if (!validId(id)) return null;
  prune();
  const session = sessions.get(id);
  if (!session) return null;
  return { capturedAt: new Date().toISOString(), point: 'testbed-source', limit: MAX_FRAMES, omitted: session.omitted, frames: session.frames };
}
