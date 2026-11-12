/**
 * 按 PTS 节奏呈现器：重排缓冲成组释放的帧按真实 PTS 间隔摊平上屏。
 *
 * 配合 PtsReorderBuffer 使用：乱序流的释放天然成组突发（整组在新组最大帧
 * 到达时一次性释放），直接逐帧 draw 会"连画 7 帧 + 停 400ms"。本类维护
 * dueMs = 锚点 + (pts - basePts)/90 的有序队列，定时器到槽呈现；多帧同时
 * 过期时收敛到最新（贴 live edge），超限丢最早到期帧。
 */

import type { ReleasedEntry } from './reorder';

export interface PacedPresenterOptions<T> {
  /** 首帧起播缓冲（ms） */
  jitterMs: number;
  /** 队列上限：超出丢弃最早到期帧 */
  maxPending: number;
  present: (item: T) => void;
  /** 丢弃回调（过期折叠/清空）：负责回收资源 */
  discard: (item: T) => void;
  now?: () => number;
}

interface Queued<T> {
  pts: number;
  item: T;
  dueMs: number;
}

export class PacedPresenter<T> {
  private queue: Queued<T>[] = []; // 按 dueMs 升序
  private epochMs: number | null = null;
  private basePts: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: PacedPresenterOptions<T>) {}

  get size(): number {
    return this.queue.length;
  }

  private now(): number {
    return this.opts.now?.() ?? performance.now();
  }

  push(entries: ReleasedEntry<T>[]): void {
    if (entries.length === 0) return;
    const now = this.now();
    for (const e of entries) this.insert(e, now);
    while (this.queue.length > this.opts.maxPending) this.opts.discard(this.queue.shift()!.item);
    this.schedule();
  }

  private insert(e: ReleasedEntry<T>, now: number): void {
    if (this.basePts === null || this.epochMs === null) {
      this.basePts = e.pts;
      this.epochMs = now + this.opts.jitterMs;
    }
    let dueMs = this.epochMs + ((e.pts - this.basePts) | 0) / 90;
    // 长时间断流后重建缓冲：避免新帧按旧锚点全部立即倾泻
    if (this.queue.length === 0 && dueMs < now - 50) {
      this.basePts = e.pts;
      this.epochMs = now + this.opts.jitterMs;
      dueMs = this.epochMs;
    }
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1].dueMs > dueMs) i--;
    this.queue.splice(i, 0, { pts: e.pts, item: e.item, dueMs });
  }

  private schedule(): void {
    if (this.timer !== null) return;
    const next = this.queue[0]?.dueMs;
    if (next === undefined) return;
    const delay = Math.max(0, Math.min(16, next - this.now()));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, delay);
  }

  private tick(): void {
    const now = this.now();
    while (this.queue.length > 0 && this.queue[0].dueMs <= now) {
      const item = this.queue.shift()!;
      // 多帧同时过期：收敛到最新，旧帧直接回收
      if (this.queue.length > 0 && this.queue[0].dueMs <= now) this.opts.discard(item.item);
      else this.opts.present(item.item);
    }
    this.schedule();
  }

  /** 丢弃全部并停表（挂起/销毁/重连）。 */
  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const q of this.queue) this.opts.discard(q.item);
    this.queue = [];
    this.basePts = null;
    this.epochMs = null;
  }
}
