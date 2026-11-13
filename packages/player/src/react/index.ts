/**
 * React integration. Usage:
 *   const { setContainer, state, stats } = useCKPlayer({ source, latency: 'balanced' });
 *   return <div ref={setContainer} style={{ width: 640, height: 360 }} />;
 */

import { useEffect, useRef, useState } from 'react';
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
  /** null disables playback; changing the object reference triggers a reconnect. */
  source: CKSource | null;
}

export function useCKPlayer(options: UseCKPlayerOptions) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const playerRef = useRef<CKPlayer | null>(null);
  const [state, setState] = useState<StateEvent | null>(null);
  const [stats, setStats] = useState<CKStats | null>(null);
  const [error, setError] = useState<CKError | null>(null);

  // Keep options in a ref so a new object on each render does not recreate the player.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { source } = options;

  useEffect(() => {
    if (!container) return;
    const player = new CKPlayer(optionsRef.current);
    playerRef.current = player;
    player.attach(container);
    const offs = [
      player.on('state', setState),
      player.on('stats', setStats),
      player.on('error', setError),
    ];
    return () => {
      for (const off of offs) off();
      player.destroy();
      playerRef.current = null;
    };
  }, [container]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !source) return;
    let cancelled = false;
    void player.play(source).catch((err: unknown) => {
      if (!cancelled) {
        setError({ code: 'NETWORK_ERROR', fatal: true, detail: String(err) });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [source, container]);

  const respondStreamChange = (response: StreamChangeResponse): void => {
    playerRef.current?.respondStreamChange(response);
  };

  return { setContainer, playerRef, state, stats, error, respondStreamChange };
}
