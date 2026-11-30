/**
 * FFmpeg child-process PID registry + startup reaping: a hard restart of node --watch does not fire
 * exit hooks, so camera-encoding processes active at that moment become orphans and hold the dshow
 * device forever (the root cause of "device in use").
 * Fix: record PIDs into a file in the runtime directory at spawn time; at backend startup, check the
 * live PIDs listed in the file, verify the process name is still ffmpeg, kill them hard, then rewrite the file.
 */

import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNTIME_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.runtime');
const PID_FILE = path.join(RUNTIME_DIR, 'ffmpeg-pids.txt');

function readPids(): number[] {
  try {
    return fs.readFileSync(PID_FILE, 'utf8').split(/\r?\n/).map(Number).filter(Number.isInteger);
  } catch {
    return [];
  }
}

function writePids(pids: number[]): void {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(PID_FILE, pids.join('\n'));
}

const tracked = new Set<number>();

/** Called at backend startup: reap ffmpeg orphans leaked by the previous instance. */
export function reapOrphanFfmpegs(): void {
  const stale = readPids().filter(pid => {
    if (process.platform !== 'win32') return false;
    try {
      // use tasklist to verify the PID is still alive and the process name is ffmpeg (guards against PID-reuse kills)
      const out = spawnSyncOutput('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
      return /ffmpeg\.exe/i.test(out);
    } catch {
      return false;
    }
  });
  for (const pid of stale) {
    try {
      spawnSyncOutput('taskkill', ['/F', '/PID', String(pid)]);
      console.error(`[live] reaped orphan ffmpeg pid=${pid} (leaked by previous backend restart)`);
    } catch {
      /* ignore if already exited */
    }
  }
  tracked.clear();
  writePids([]);
}

/** Register a child process's PID (called alongside the children set in live.ts). */
export function trackFfmpegChild(child: ChildProcess): void {
  if (!child.pid) return;
  tracked.add(child.pid);
  writePids([...tracked]);
  child.once('close', () => {
    tracked.delete(child.pid!);
    writePids([...tracked]);
  });
}

function spawnSyncOutput(cmd: string, args: string[]): string {
  return spawnSync(cmd, args, { windowsHide: true, encoding: 'utf8', timeout: 5000 }).stdout ?? '';
}
