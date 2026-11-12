/**
 * 本地 Iconify 图标集（src/icons.json，lucide 子集）。
 * 通过展开 JSON 数据构造离线 IconifyIcon 对象，不发起网络请求。
 */

import type { ComponentProps } from 'react';
import { Icon } from '@iconify/react';
import lucide from '@/icons.json';

export type IconLike = ComponentProps<typeof Icon>['icon'];

/** JSON 图标数据的可展开结构（IconifyIcon 的 body 为必填，其余可选）。 */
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
