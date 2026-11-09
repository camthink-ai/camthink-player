import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** catch (e) 场景下的统一错误文案。 */
export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
