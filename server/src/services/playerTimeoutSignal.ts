/**
 * PLAYER TIMEOUT SIGNAL (Dan 2026-12-06)
 *
 * Coachtim68 was force-sat-out in a satellite while his phone was still
 * connected and trying to act, and twelve hands were folded for him before
 * anybody knew. Nobody was told until he complained.
 *
 * This is the engine's half of the incident door added by migration
 * 20261206195814: at the instant a CONNECTED player is force-sat-out by the
 * timeout ladder, or a late tap of theirs is refused, the engine calls
 * `fn_ca_player_timeout_signal` with failing = true; when they sit back in it
 * calls it with failing = false. The reliability controller opens one
 * client_health incident per player and table and resolves it on its own.
 *
 * Nothing here schedules, polls or retries on a timer (CLAUDE.md 10.12,
 * 10.85): the signal is the event itself. It never throws and never awaits on
 * a gameplay path, so a database blip cannot slow a hand. It reads no horse
 * flag (CLAUDE.md 10.5): a horse force-sat-out while connected is the same
 * defect and is reported the same way.
 */
import { supabase } from './supabase.js';

export type PlayerTimeoutSignalKind = 'forced_sit_out' | 'late_action_refused';

export interface PlayerTimeoutSignal {
  kind: PlayerTimeoutSignalKind;
  failing: boolean;
  userId: string;
  tableId: string;
  tournamentId?: string | null;
  handNumber?: number | null;
  detail?: Record<string, unknown>;
}

/** Minimum gap between two identical signals for one member (same kind, same state). */
export const PLAYER_TIMEOUT_SIGNAL_REPEAT_MS = 60_000;

const lastSent = new Map<string, number>();

/** The RPC arguments, exactly. Exported so the shape is pinned by a test. */
export function playerTimeoutSignalArgs(signal: PlayerTimeoutSignal): Record<string, unknown> {
  return {
    p_kind: signal.kind,
    p_failing: signal.failing,
    p_user_id: signal.userId,
    p_table_id: signal.tableId,
    p_tournament_id: signal.tournamentId ?? null,
    p_hand_number:
      typeof signal.handNumber === 'number' && Number.isFinite(signal.handNumber)
        ? Math.trunc(signal.handNumber)
        : null,
    p_detail: signal.detail ?? {},
  };
}

/** True when this exact signal was sent within the repeat window. */
export function isRepeatedPlayerTimeoutSignal(
  signal: PlayerTimeoutSignal,
  now: number = Date.now()
): boolean {
  const key = `${signal.kind}:${signal.failing ? 1 : 0}:${signal.userId}:${signal.tableId}`;
  const previous = lastSent.get(key);
  if (previous !== undefined && now - previous < PLAYER_TIMEOUT_SIGNAL_REPEAT_MS) return true;
  lastSent.set(key, now);
  if (lastSent.size > 5_000) {
    for (const [k, at] of lastSent) {
      if (now - at >= PLAYER_TIMEOUT_SIGNAL_REPEAT_MS) lastSent.delete(k);
    }
  }
  return false;
}

/** Fire-and-forget. Never throws, never rejects. */
export function signalPlayerTimeout(signal: PlayerTimeoutSignal): void {
  try {
    if (!signal.userId || !signal.tableId) return;
    if (isRepeatedPlayerTimeoutSignal(signal)) return;
    void Promise.resolve(
      supabase.rpc('fn_ca_player_timeout_signal', playerTimeoutSignalArgs(signal))
    )
      .then((res: { error?: { message?: string } | null } | null | undefined) => {
        const error = res?.error;
        if (error) console.warn('[playerTimeoutSignal] rpc failed:', error.message ?? error);
      })
      .catch((err: unknown) => {
        console.warn('[playerTimeoutSignal] rpc threw:', err);
      });
  } catch (err) {
    try {
      console.warn('[playerTimeoutSignal] could not send:', err);
    } catch {
      /* a broken stderr must not reach gameplay */
    }
  }
}

/** Test seam. */
export function _resetPlayerTimeoutSignalsForTests(): void {
  lastSent.clear();
}
