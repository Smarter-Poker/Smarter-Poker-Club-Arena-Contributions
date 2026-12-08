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
 * fails keeps the last answer for that viewer. Opponent numbers stay hidden until the first successful read.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { supabase } from '../../lib/supabase';

export const HUD_STREAM_RECHECK_MS = 60_000;

type StreamStatus = 'unknown' | 'live' | 'offline';

const answers = new Map<string, { status: StreamStatus; checkedAt: number }>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

export function readHudStreamStatus(viewerId: string | null): StreamStatus {
  return (viewerId && answers.get(viewerId)?.status) || 'unknown';
}

export function subscribeHudStreamHidden(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reuse this viewer’s recent answer or pending request across their open tables. */
export function checkHudStreamHidden(
  viewerId: string | null,
  { force = false, now = Date.now() }: { force?: boolean; now?: number } = {}
): Promise<void> {
  if (!viewerId) return Promise.resolve();
  const existing = pending.get(viewerId);
  if (existing) return existing;
  const answer = answers.get(viewerId);
  if (!force && answer && now - answer.checkedAt < HUD_STREAM_RECHECK_MS) {
    return Promise.resolve();
  }
  const check = async () => {
    const { data, error } = await supabase
      .from('live_streams')
      .select('id')
      .eq('broadcaster_id', viewerId)
      .eq('status', 'live')
      .is('ended_at', null)
      .limit(1);
    if (error || !Array.isArray(data)) return;
    const status = data.length > 0 ? 'live' : 'offline';
    const previous = readHudStreamStatus(viewerId);
    answers.set(viewerId, { status, checkedAt: Date.now() });
    if (status !== previous) for (const listener of [...listeners]) listener();
  };
  const request = check()
    .catch(() => {
      /* A failed read keeps this viewer's last answer, including unknown. */
    })
    .finally(() => pending.delete(viewerId));
  pending.set(viewerId, request);
  return request;
}

/**
 * Whether the HUD hides for a live stream. `watching` is true while the HUD could draw something (an
 * entitled viewer); while it is false nothing is read.
 */
export function useHudStreamStatus(viewerId: string | null, watching: boolean): StreamStatus {
  const status = useSyncExternalStore(
    subscribeHudStreamHidden,
    () => readHudStreamStatus(viewerId),
    () => readHudStreamStatus(viewerId)
  );
  useEffect(() => {
    if (!viewerId || !watching) return undefined;
    void checkHudStreamHidden(viewerId);
    const timer = setInterval(() => void checkHudStreamHidden(viewerId), HUD_STREAM_RECHECK_MS);
    const onOnline = () => void checkHudStreamHidden(viewerId, { force: true });
    window.addEventListener('online', onOnline);
    const onVisible = () => {
      if (document.visibilityState === 'visible')
        void checkHudStreamHidden(viewerId, { force: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [viewerId, watching]);
  return status;
}

export function __resetHudStreamHiddenForTests(): void {
  answers.clear();
  pending.clear();
}
