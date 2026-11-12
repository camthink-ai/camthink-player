/**
 * FFmpeg 子进程 PID 登记 + 启动收割：node --watch 硬重启不触发 exit 钩子，
 * 当时活跃的摄像头编码进程会变孤儿并永久独占 dshow 设备（"device in use" 根源）。
 * 修复：spawn 时把 PID 记入运行目录文件；后端启动时核对文件里的存活 PID，
 * 确认进程名仍为 ffmpeg 后强杀，再重写文件。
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

/** 后端启动时调用：收割上次实例泄漏的 ffmpeg 孤儿。 */
export function reapOrphanFfmpegs(): void {
  const stale = readPids().filter(pid => {
    if (process.platform !== 'win32') return false;
    try {
      // 用 tasklist 核对 PID 仍存活且进程名为 ffmpeg（防 PID 复用误杀）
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
      /* 已退出则忽略 */
    }
  }
  tracked.clear();
  writePids([]);
}

/** 登记子进程 PID（结合 live.ts 的 children 集合调用）。 */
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
