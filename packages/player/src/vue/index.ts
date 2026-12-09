/**
 * Vue 3 integration. Usage:
 *   const { container, stats, state } = useCTPlayer({ source, latency: 'balanced' });
 *   <template><div ref="container" style="width:640px;height:360px" /></template>
 */

import { onScopeDispose, ref, shallowRef, toValue, watch } from 'vue';
import type { MaybeRefOrGetter } from 'vue';
import { CTPlayer } from '../index';
import type {
  CTError,
  CTPlayerOptions,
  CTSource,
  CTStats,
  StateEvent,
  StreamChangeResponse,
} from '../index';

export interface UseCTPlayerOptions extends CTPlayerOptions {
  source: MaybeRefOrGetter<CTSource | null>;
}

export function useCTPlayer(options: UseCTPlayerOptions) {
  const container = ref<HTMLElement | null>(null);
  const player = shallowRef<CTPlayer | null>(null);
  const state = ref<StateEvent | null>(null);
  const stats = ref<CTStats | null>(null);
  const error = ref<CTError | null>(null);

  watch(
    container,
    (el) => {
      player.value?.destroy();
      player.value = null;
      if (!el) return;
      const p = new CTPlayer(options);
      p.attach(el);
      p.on('state', (s) => {
        state.value = s;
      });
      p.on('stats', (s) => {
        stats.value = s;
      });
      p.on('error', (e) => {
        error.value = e;
      });
      player.value = p;
    },
    { immediate: true }
  );

  watch(
    [player, () => toValue(options.source)],
    ([p, src], _previous, onCleanup) => {
      if (!p || !src) return;
      let active = true;
      onCleanup(() => { active = false; });
      p.play(src).catch((err: unknown) => {
        if (active) error.value = { code: 'NETWORK_ERROR', fatal: true, detail: String(err) };
      });
    },
    { immediate: true }
  );

  onScopeDispose(() => {
    player.value?.destroy();
    player.value = null;
  });

  const respondStreamChange = (response: StreamChangeResponse): void => {
    player.value?.respondStreamChange(response);
  };

  return { container, player, state, stats, error, respondStreamChange };
}
