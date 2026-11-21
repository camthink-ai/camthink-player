/**
 * 播放器加载：运行时从 /dist/index.js（测试台直接提供播放器包的构建产物）
 * 动态加载，避免测试台打包时内嵌播放器；类型取自 workspace 中的 @camthink/player 包声明。
 */

import type { CTPlayer } from '@camthink/player';

export type PlayerModule = typeof import('@camthink/player');
/** 回放时间轴（getTimeline 的返回类型）。 */
export type PlayerTimeline = ReturnType<CTPlayer['getTimeline']>;

export async function loadPlayer(): Promise<PlayerModule> {
  const url = new URL('/dist/index.js', window.location.origin);
  // Failed module imports are cached by the browser; allow a retry after a
  // rebuild or server restart without reusing the failed module entry.
  url.searchParams.set('load', String(Date.now()));
  return await import(/* @vite-ignore */ url.href) as PlayerModule;
}
