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
import { supabase } from './supabase/client.js';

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

/**
 * WAITLIST DELIVERY SLA PRODUCTION ALERT (`WaitlistDeliverySlaDegraded`).
 *
 * Evaluates rolling 24h human `smarter_private.cash_seat_receipts` metrics
 * (via `fn_cash_seat_service_report` on a lightweight 5-minute cadence, zero
 * hot-path overhead):
 *   - Fires when `totalHumanOffers >= 5` AND
 *     (`expiredUnseen / totalHumanOffers > 0.10` OR `medianDisplayLatencyMs > 3000`).
 *   - Auto-resolves via `resolveEngineAlert` when healthy.
 */
export const WAITLIST_SLA_ALERT_NAME = 'WaitlistDeliverySlaDegraded';
export const WAITLIST_SLA_COMPONENT = 'cash-waitlist-delivery';
export const WAITLIST_SLA_MIN_HUMAN_OFFERS = 5;
export const WAITLIST_SLA_MAX_EXPIRED_UNSEEN_RATE = 0.1;
export const WAITLIST_SLA_MAX_MEDIAN_DISPLAY_MS = 3_000;
export const WAITLIST_SLA_POLL_INTERVAL_MS = 5 * 60_000;
export const WAITLIST_SLA_WINDOW_MS = 24 * 60 * 60_000;

export interface WaitlistDeliverySlaMetrics {
  totalHumanOffers: number;
  expiredUnseen: number;
  medianDisplayLatencyMs: number | null;
}

export interface WaitlistDeliverySlaEvaluation {
  degraded: boolean;
  unseenRate: number;
  expiredUnseenBreached: boolean;
  displayLatencyBreached: boolean;
  reasons: string[];
}

/**
 * PURE. Evaluates rolling 24h human receipt metrics against the waitlist
 * delivery SLA thresholds.
 */
export function evaluateWaitlistDeliverySla(
  metrics: WaitlistDeliverySlaMetrics
): WaitlistDeliverySlaEvaluation {
  const total = Number.isFinite(metrics.totalHumanOffers)
    ? Math.max(0, Math.floor(metrics.totalHumanOffers))
    : 0;
  const expiredUnseen = Number.isFinite(metrics.expiredUnseen)
    ? Math.max(0, Math.floor(metrics.expiredUnseen))
    : 0;
  const unseenRate = total > 0 ? expiredUnseen / total : 0;

  if (total < WAITLIST_SLA_MIN_HUMAN_OFFERS) {
    return {
      degraded: false,
      unseenRate,
      expiredUnseenBreached: false,
      displayLatencyBreached: false,
      reasons: [],
    };
  }

  const expiredUnseenBreached = unseenRate > WAITLIST_SLA_MAX_EXPIRED_UNSEEN_RATE;
  const displayLatencyBreached =
    metrics.medianDisplayLatencyMs !== null &&
    Number.isFinite(metrics.medianDisplayLatencyMs) &&
    metrics.medianDisplayLatencyMs > WAITLIST_SLA_MAX_MEDIAN_DISPLAY_MS;

  const reasons: string[] = [];
  if (expiredUnseenBreached) {
    reasons.push(
      `Expired Unseen Rate ${(unseenRate * 100).toFixed(1)}% (${expiredUnseen}/${total}) Exceeds 10%`
    );
  }
  if (displayLatencyBreached && metrics.medianDisplayLatencyMs !== null) {
    reasons.push(
      `Median Display Latency ${Math.round(metrics.medianDisplayLatencyMs)}ms Exceeds ${WAITLIST_SLA_MAX_MEDIAN_DISPLAY_MS}ms`
    );
  }

  return {
    degraded: expiredUnseenBreached || displayLatencyBreached,
    unseenRate,
    expiredUnseenBreached,
    displayLatencyBreached,
    reasons,
  };
}

/**
 * PURE. Extracts `WaitlistDeliverySlaMetrics` from the JSONB payload returned
 * by `public.fn_cash_seat_service_report(p_from, p_to)`.
 */
export function parseCashSeatServiceReportMetrics(
  report: unknown
): WaitlistDeliverySlaMetrics | null {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
  const obj = report as Record<string, unknown>;
  if (obj.valid_window === false) return null;
  const humans = obj.humans;
  if (!humans || typeof humans !== 'object' || Array.isArray(humans)) return null;
  const h = humans as Record<string, unknown>;

  const totalHumanOffers = Number(h.offered ?? 0);
  if (!Number.isFinite(totalHumanOffers) || totalHumanOffers < 0) return null;

  const endReasons =
    h.end_reasons && typeof h.end_reasons === 'object' && !Array.isArray(h.end_reasons)
      ? (h.end_reasons as Record<string, unknown>)
      : {};
  const expiredUnseen = Number(endReasons.expired_unseen ?? 0);

  const p50Seconds = h.display_after_offer_p50_s;
  const medianDisplayLatencyMs =
    p50Seconds !== null && p50Seconds !== undefined && Number.isFinite(Number(p50Seconds))
      ? Number(p50Seconds) * 1000
      : null;

  return {
    totalHumanOffers: Math.max(0, Math.floor(totalHumanOffers)),
    expiredUnseen: Number.isFinite(expiredUnseen) ? Math.max(0, Math.floor(expiredUnseen)) : 0,
    medianDisplayLatencyMs,
  };
}

let slaCurrentlyFiring = false;
let lastSlaCheckMs = 0;

/** Test helper to reset module-level SLA alert and cadence state. */
export function resetWaitlistDeliverySlaStateForTests(): void {
  slaCurrentlyFiring = false;
  lastSlaCheckMs = 0;
}

/**
 * Evaluates human receipt metrics and raises or auto-resolves the
 * `WaitlistDeliverySlaDegraded` production alert.
 */
export async function reportWaitlistDeliverySla(
  metrics: WaitlistDeliverySlaMetrics
): Promise<WaitlistDeliverySlaEvaluation> {
  const evaluation = evaluateWaitlistDeliverySla(metrics);
  if (evaluation.degraded) {
    slaCurrentlyFiring = true;
    await raiseEngineAlert({
      alertname: WAITLIST_SLA_ALERT_NAME,
      component: WAITLIST_SLA_COMPONENT,
      severity: 'warning',
      summary: 'Waitlist Seat Offer Delivery SLA Degraded Over Rolling 24h Window',
      description: `Human Offers: ${metrics.totalHumanOffers}. ${evaluation.reasons.join('. ')}. Check Push Dispatch And Realtime Offer Delivery.`,
    });
  } else if (slaCurrentlyFiring) {
    slaCurrentlyFiring = false;
    await resolveEngineAlert(
      WAITLIST_SLA_ALERT_NAME,
      WAITLIST_SLA_COMPONENT,
      'Waitlist Seat Offer Delivery SLA Recovered Within Thresholds Over Rolling 24h Window'
    );
  }
  return evaluation;
}

/**
 * Lightweight 5-minute cadence check against `fn_cash_seat_service_report`
 * over the rolling 24h window. Returns null when throttled or unreadable so
 * callers have zero hot-path overhead and never throw.
 */
export async function maybeCheckWaitlistDeliverySla(
  nowMs: number = Date.now()
): Promise<WaitlistDeliverySlaEvaluation | null> {
  if (nowMs - lastSlaCheckMs < WAITLIST_SLA_POLL_INTERVAL_MS) return null;
  lastSlaCheckMs = nowMs;
  try {
    const { data, error } = await supabase.rpc('fn_cash_seat_service_report', {
      p_from: new Date(nowMs - WAITLIST_SLA_WINDOW_MS).toISOString(),
      p_to: new Date(nowMs).toISOString(),
    });
    if (error) return null;
    const metrics = parseCashSeatServiceReportMetrics(data);
    if (!metrics) return null;
    return await reportWaitlistDeliverySla(metrics);
  } catch {
    return null;
  }
}
