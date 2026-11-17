/**
 * React integration. Usage:
 *   const { setContainer, state, stats } = useCTPlayer({ source, latency: 'balanced' });
 *   return <div ref={setContainer} style={{ width: 640, height: 360 }} />;
 */

import { useEffect, useRef, useState } from 'react';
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
  /** null disables playback; changing the object reference triggers a reconnect. */
  source: CTSource | null;
}

export function useCTPlayer(options: UseCTPlayerOptions) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const playerRef = useRef<CTPlayer | null>(null);
  const [state, setState] = useState<StateEvent | null>(null);
  const [stats, setStats] = useState<CTStats | null>(null);
  const [error, setError] = useState<CTError | null>(null);

  // Keep options in a ref so a new object on each render does not recreate the player.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { source } = options;

  useEffect(() => {
    if (!container) return;
    const player = new CTPlayer(optionsRef.current);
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
