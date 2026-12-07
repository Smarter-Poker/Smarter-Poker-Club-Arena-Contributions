/**
 * THE SMARTER HUD HIDES ITSELF WHILE YOU STREAM (2026-12-06, wave 3 lane B).
 *
 * A player broadcasting on Smarter.Poker Live shows their screen to an audience. Opponent numbers on that
 * screen would give every viewer the HUD the viewers never paid for, and give the streamer's opponents a
 * reason to dislike the HUD. So while the signed-in player has an active stream, the HUD draws nothing: no
 * seat plates, no sheet numbers. Their own stats (My Stats) stay, as they are always free.
 *
 * The source is the player's OWN row in public.live_streams (written by the World Hub's
 * pages/api/live/heartbeat.js and the Go Live flow). Measured on production 2026-12-06: RLS policy
 * "Public read access" (SELECT, qual true) and column SELECT grants to `authenticated` on id,
 * broadcaster_id, status, started_at and ended_at, so a player can read their own row with no new grant.
 * `live_streams_one_live_per_broadcaster` keeps at most one 'live' row per broadcaster.
 *
 * It is read when the HUD first needs it, again every STREAM_RECHECK_MS while a table with an entitled HUD
 * is open, and again when the tab comes back into view. One read serves every table of the tab. A read that
 * fails keeps the last answer it had: it never flips a hidden HUD back on because the network blinked.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { supabase } from '../../lib/supabase';

export const HUD_STREAM_RECHECK_MS = 60_000;

interface StreamState {
  viewerId: string | null;
  live: boolean;
  checkedAt: number;
}

let state: StreamState = { viewerId: null, live: false, checkedAt: 0 };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: StreamState): void {
  const changed = next.viewerId !== state.viewerId || next.live !== state.live;
  state = next;
  if (changed) for (const listener of [...listeners]) listener();
}

/** True while this viewer's own Smarter.Poker live stream is on. */
export function readHudStreamHidden(viewerId: string | null): boolean {
  return !!viewerId && state.viewerId === viewerId && state.live;
}

export function subscribeHudStreamHidden(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Ask the database once; a second ask inside the recheck gap, or while one is in flight, is ignored. */
export function checkHudStreamHidden(
  viewerId: string | null,
  { force = false, now = Date.now() }: { force?: boolean; now?: number } = {}
): Promise<void> {
  if (!viewerId) return Promise.resolve();
  if (inFlight) return inFlight;
  if (!force && state.viewerId === viewerId && now - state.checkedAt < HUD_STREAM_RECHECK_MS) {
    return Promise.resolve();
  }
  inFlight = (async () => {
    try {
      const { data, error } = await supabase
        .from('live_streams')
        .select('id')
        .eq('broadcaster_id', viewerId)
        .eq('status', 'live')
        .is('ended_at', null)
        .limit(1);
      if (error || !Array.isArray(data)) {
        // Could not tell: keep what we knew for this viewer; a new viewer starts from "not streaming".
        if (state.viewerId !== viewerId) publish({ viewerId, live: false, checkedAt: 0 });
        return;
      }
      publish({ viewerId, live: data.length > 0, checkedAt: Date.now() });
    } catch {
      if (state.viewerId !== viewerId) publish({ viewerId, live: false, checkedAt: 0 });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * Whether the HUD hides for a live stream. `watching` is true while the HUD could draw something (an
 * entitled viewer); while it is false nothing is read.
 */
export function useHudStreamHidden(viewerId: string | null, watching: boolean): boolean {
  const hidden = useSyncExternalStore(
    subscribeHudStreamHidden,
    () => readHudStreamHidden(viewerId),
    () => readHudStreamHidden(viewerId)
  );
  useEffect(() => {
    if (!viewerId || !watching) return undefined;
    void checkHudStreamHidden(viewerId);
    const timer = setInterval(() => void checkHudStreamHidden(viewerId), HUD_STREAM_RECHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible')
        void checkHudStreamHidden(viewerId, { force: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [viewerId, watching]);
  return hidden;
}

export function __resetHudStreamHiddenForTests(): void {
  state = { viewerId: null, live: false, checkedAt: 0 };
  inFlight = null;
}
