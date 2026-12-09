import { effectScope, nextTick, shallowRef } from 'vue';
import { expect, it, vi } from 'vitest';
import { CTPlayer, type CTSource } from '../index';
import { useCTPlayer } from './index';

it('starts an existing source when the container mounts or is replaced', async () => {
  const scope = effectScope();
  const source = shallowRef<CTSource>({ transport: { type: 'ws', url: 'ws://video.invalid' } });
  vi.spyOn(CTPlayer.prototype, 'attach').mockReturnThis();
  const play = vi.spyOn(CTPlayer.prototype, 'play').mockResolvedValue(undefined);
  try {
    const hook = scope.run(() => useCTPlayer({ source }))!;
    expect(play).not.toHaveBeenCalled();
    hook.container.value = {} as HTMLElement;
    await nextTick();
    expect(play).toHaveBeenNthCalledWith(1, source.value);

    hook.container.value = {} as HTMLElement;
    await nextTick();
    expect(play).toHaveBeenNthCalledWith(2, source.value);
  } finally {
    scope.stop();
    vi.restoreAllMocks();
  }
});
