import type { SourceAdapter } from 'player';
import { createLenpfxAdapter, isLenpfxMessage } from './hailo-adapter.ts';

/** Adds the testbed's private device format without registering it in player. */
export function createPlaygroundAdapter(createStandard: () => SourceAdapter, mode: 'auto' | 'lenpfx', headerBytes = 0): SourceAdapter {
  let standard = createStandard();
  let selected: SourceAdapter | null = mode === 'lenpfx' ? createLenpfxAdapter() : null;
  return {
    name: mode,
    isDetecting: () => selected ? false : standard.isDetecting?.() ?? false,
    push(chunk) {
      if (chunk.length <= headerBytes) return [];
      const payload = headerBytes ? chunk.subarray(headerBytes) : chunk;
      if (!selected && standard.isDetecting?.() && isLenpfxMessage(payload)) selected = createLenpfxAdapter();
      return (selected ?? standard).push(payload);
    },
    reset() {
      standard.reset();
      standard = createStandard();
      selected = mode === 'lenpfx' ? createLenpfxAdapter() : null;
    },
  };
}
