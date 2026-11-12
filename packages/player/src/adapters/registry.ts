import type { AdapterDescriptor, SourceAdapter } from '../shared/types';
import { createAutoAdapter } from './auto';
import { createAnnexbAdapter } from './annexb';
import { createAvccAdapter } from './avcc';
import { createLenpfxAdapter } from './lenpfx';

export type AdapterFactory = (options?: Record<string, unknown>) => SourceAdapter;

/** 内置适配器注册表。Worker 与主线程回退路径共用。 */
export const BUILTIN_ADAPTERS: Record<string, AdapterFactory> = {
  auto: (options) => createAutoAdapter(options),
  annexb: (options) => createAnnexbAdapter((options ?? {}) as never),
  avcc: () => createAvccAdapter(),
  lenpfx: () => createLenpfxAdapter(),
};

export function createBuiltinAdapter(desc: AdapterDescriptor): SourceAdapter | null {
  const factory = BUILTIN_ADAPTERS[desc.name];
  if (!factory) return null;
  const adapter = factory(desc.options);
  const headerBytes = desc.options?.headerBytes ?? 0;
  if (typeof headerBytes !== 'number' || !Number.isSafeInteger(headerBytes) || headerBytes < 0 || headerBytes > 65536) {
    throw new Error('headerBytes must be an integer between 0 and 65536');
  }
  if (headerBytes === 0) return adapter;
  return {
    name: adapter.name,
    ...(adapter.isDetecting ? { isDetecting: () => adapter.isDetecting!() } : {}),
    push(chunk) { return chunk.length > headerBytes ? adapter.push(chunk.subarray(headerBytes)) : []; },
    reset() { adapter.reset(); },
  };
}

export function isBuiltinAdapter(name: string): boolean {
  return name in BUILTIN_ADAPTERS;
}

