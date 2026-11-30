/**
 * Player loading: dynamically loaded at runtime from /dist/index.js (the testbed serves the player
 * package's build output directly), so the testbed bundle does not embed the player; types come from
 * the workspace's @camthink/player package declarations.
 */

import type { CTPlayer } from '@camthink/player';

export type PlayerModule = typeof import('@camthink/player');
/** Playback timeline (the return type of getTimeline). */
export type PlayerTimeline = ReturnType<CTPlayer['getTimeline']>;

export async function loadPlayer(): Promise<PlayerModule> {
  const url = new URL('/dist/index.js', window.location.origin);
  // Failed module imports are cached by the browser; allow a retry after a
  // rebuild or server restart without reusing the failed module entry.
  url.searchParams.set('load', String(Date.now()));
  return await import(/* @vite-ignore */ url.href) as PlayerModule;
}
