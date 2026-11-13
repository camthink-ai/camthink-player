/**
 * Vue 3 integration. Usage:
 *   const { container, stats, state } = useCKPlayer({ source, latency: 'balanced' });
 *   <template><div ref="container" style="width:640px;height:360px" /></template>
 */

import { onScopeDispose, ref, shallowRef, toValue, watch } from 'vue';
import type { MaybeRefOrGetter } from 'vue';
import { CKPlayer } from '../index';
import type {
  CKError,
  CKPlayerOptions,
  CKSource,
  CKStats,
  StateEvent,
  StreamChangeResponse,
} from '../index';

export interface UseCKPlayerOptions extends CKPlayerOptions {
  source: MaybeRefOrGetter<CKSource | null>;
}

export function useCKPlayer(options: UseCKPlayerOptions) {
  const container = ref<HTMLElement | null>(null);
  const player = shallowRef<CKPlayer | null>(null);
  const state = ref<StateEvent | null>(null);
  const stats = ref<CKStats | null>(null);
  const error = ref<CKError | null>(null);

  watch(
    container,
    (el) => {
      player.value?.destroy();
      player.value = null;
      if (!el) return;
      const p = new CKPlayer(options);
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
    () => toValue(options.source),
    (src) => {
      const p = player.value;
      if (!p || !src) return;
      void p.play(src).catch((err: unknown) => {
        error.value = { code: 'NETWORK_ERROR', fatal: true, detail: String(err) };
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
