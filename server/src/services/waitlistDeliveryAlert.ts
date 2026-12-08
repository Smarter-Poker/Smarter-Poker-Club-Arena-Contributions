/**
 * WAITLIST AUTO-START HEALTH ALERT (Dan 2026-12-07).
 *
 * Watches the in-memory `cash_game_waitlist` + live table snapshot that
 * `HorseFleetManager.syncHorseGameQueues` already reads (zero extra DB load).
 * If any enabled, non-Lightning full cash game holds >= 3 waiters whose
 * 3rd-oldest waiter has been waiting > 30s with no opening feeder table,
 * raises a deduplicated `CashWaitlistStuckOverThreshold` alert via the
 * sanctioned `raiseEngineAlert` path and auto-resolves it once clear.
 */
import { raiseEngineAlert, resolveEngineAlert } from './engineAlerts.js';

export const WAITLIST_STUCK_THRESHOLD = 3;
export const WAITLIST_STUCK_GRACE_MS = 30_000;
const ALERT_NAME = 'CashWaitlistStuckOverThreshold';
const ALERT_COMPONENT = 'cash-waitlist-autostart';

export interface WaitlistHealthRow {
  game_id: string;
  created_at: string;
  status: string;
}

export interface WaitlistHealthTable {
  cluster_id?: string | null;
  lifecycle?: string | null;
  max_players?: number | null;
}

export interface StuckWaitlistGame {
  gameId: string;
  waitingCount: number;
  oldestThirdAgeMs: number;
}

/**
 * PURE. Returns any enabled, non-excluded game whose live tables are all full,
 * that has no opening table, and that has >= 3 waiters with the 3rd-oldest
 * waiter older than `WAITLIST_STUCK_GRACE_MS`.
 */
export function findStuckWaitlistGames(input: {
  openRows: readonly WaitlistHealthRow[];
  tables: readonly WaitlistHealthTable[];
  seatsByTable: ReadonlyMap<string, ReadonlyArray<{ user_id: string }>>;
  excludedGameIds: ReadonlySet<string>;
  nowMs: number;
}): StuckWaitlistGame[] {
  const byGame = new Map<string, number[]>();
  for (const r of input.openRows) {
    if (r.status !== 'waiting' && r.status !== 'notified') continue;
    if (input.excludedGameIds.has(r.game_id)) continue;
    const ts = Date.parse(r.created_at);
    if (!Number.isFinite(ts)) continue;
    const list = byGame.get(r.game_id) ?? [];
    list.push(ts);
    byGame.set(r.game_id, list);
  }

  const hasOpening = new Set<string>();
  const allFull = new Map<string, boolean>();
  for (const t of input.tables) {
    const gameId = t.cluster_id ? String(t.cluster_id) : null;
    if (!gameId) continue;
    if (t.lifecycle === 'opening') {
      hasOpening.add(gameId);
      continue;
    }
    if (t.lifecycle && t.lifecycle !== 'live') continue;
    const max = Number(t.max_players) || 0;
    const seated = (input.seatsByTable.get((t as { id?: string }).id ?? '') ?? []).length;
    const full = max > 0 && seated >= max;
    allFull.set(gameId, (allFull.get(gameId) ?? true) && full);
  }

  const stuck: StuckWaitlistGame[] = [];
  for (const [gameId, timestamps] of byGame) {
    if (timestamps.length < WAITLIST_STUCK_THRESHOLD) continue;
    if (hasOpening.has(gameId)) continue;
    if (allFull.get(gameId) !== true) continue;
    timestamps.sort((a, b) => a - b);
    const thirdAgeMs = input.nowMs - timestamps[WAITLIST_STUCK_THRESHOLD - 1];
    if (thirdAgeMs > WAITLIST_STUCK_GRACE_MS) {
      stuck.push({ gameId, waitingCount: timestamps.length, oldestThirdAgeMs: thirdAgeMs });
    }
  }
  return stuck;
}

let currentlyFiring = false;

export async function reportWaitlistStuckHealth(
  stuck: readonly StuckWaitlistGame[]
): Promise<void> {
  if (stuck.length > 0) {
    currentlyFiring = true;
    const detail = stuck
      .map(
        (s) =>
          `${s.gameId.slice(0, 8)} (${s.waitingCount} waiting, ${Math.round(s.oldestThirdAgeMs / 1000)}s)`
      )
      .join(', ');
    await raiseEngineAlert({
      alertname: ALERT_NAME,
      component: ALERT_COMPONENT,
      severity: 'warning',
      summary: `${stuck.length} Full Cash Game(s) Held >= 3 Waiters For > 30s Without Opening A 2nd Table`,
      description: `Games: ${detail}. Check Cluster Tick And Feeder Admissibility.`,
    });
  } else if (currentlyFiring) {
    currentlyFiring = false;
    await resolveEngineAlert(
      ALERT_NAME,
      ALERT_COMPONENT,
      'All full cash games with >= 3 waiters have opened a 2nd table or cleared below threshold'
    );
  }
}
