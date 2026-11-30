/**
 * Local Iconify icon set (src/icons.json, a lucide subset).
 * Offline IconifyIcon objects are built by spreading the JSON data; no network requests are made.
 */

import type { ComponentProps } from 'react';
import { Icon } from '@iconify/react';
import lucide from '@/icons.json';

export type IconLike = ComponentProps<typeof Icon>['icon'];

/** Spreadable structure of the JSON icon data (IconifyIcon's body is required, the rest optional). */
const collection = lucide.icons as Record<string, { body: string }>;

export const icon = (name: string): IconLike => ({ ...collection[name], width: lucide.width, height: lucide.height });

export const icons = {
  activity: icon('activity'),
  camera: icon('camera'),
  download: icon('download'),
  gauge: icon('gauge'),
  maximize: icon('maximize'),
  mic: icon('mic'),
  minimize: icon('minimize'),
  monitor: icon('monitor'),
  pause: icon('pause'),
  play: icon('play'),
  refreshCw: icon('refresh-cw'),
  scanLine: icon('scan-line'),
  settings2: icon('settings-2'),
  square: icon('square'),
  terminal: icon('terminal'),
  trash2: icon('trash-2'),
} as const;
