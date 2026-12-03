/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * HORSE MIND PERSISTENCE — Unlimited Learning Horizon (V12 — 2026-08-22)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Dan: "they should be watching and tracking all of their plays, as well as the
 * plays of everyone else at their tables, and constantly improving the more
 * they play."
 *
 * Before V12 the horses' learned opponent reads lived only in process memory,
 * rebuilt after every restart by replaying 72h of hand_history — anything
 * older than the replay window was forgotten forever. This service closes the
 * loop with the `horse_mind_stats` table:
 *
 *  - FLUSH: every FLUSH_INTERVAL_MS, rows that changed since the last flush go
 *    to the DB through the `upsert_horse_mind_stats` RPC. The RPC merges with
 *    GREATEST on lifetime counters, so a bounded-memory generation swap in the
 *    engine can never clobber accumulated history.
 *  - HYDRATE: on boot, the most-observed opponents load back instantly, then
 *    the history replay covers only the un-flushed tail since the last flush.
 *
 * Fail-safe by construction: every DB touch is caught and reported; a failed
 * flush requeues its rows for the next cycle; a failed hydrate falls back to
 * the pre-V12 behavior (full-window replay). Decisions never wait on any of
 * this. NEVER refer to the horses as "bots" — they are HORSES only.
 */

import { supabase } from './supabase.js';
import { HorseMind, type ReadScope, type OpponentStats } from '../engine/HorseMind.js';
import { normalizeHorseObservationWindow } from '../engine/HorseObservationWindow.js';
import { reportError } from './errorReporter.js';

const FLUSH_INTERVAL_MS = 5 * 60 * 1000;
const FLUSH_CHUNK = 400;
/** A transport success is not proof that every exported row was processed.
 * These three existing RPCs return a scalar integer count, not a row list. */
function hasCompleteRowReceipt(value: unknown, expected: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value === expected;
}

/** Hydrate the most-observed opponents first, matching the engine's own
 *  MAX_TRACKED_PLAYERS cap. */
const HYDRATE_LIMIT = 4000;
/** V12.3: pairs have their OWN cap (MAX_PAIRS = 20000) and there are far more
 *  of them than players — one shared 3000 was dropping ~85% of the targeting
 *  memory on every boot, so most hunters still got the clean slate this table
 *  was built to deny them. Paged, because it is over PostgREST's default. */
const HYDRATE_LIMIT_PAIRS = 20_000;
const HYDRATE_PAGE = 1000;

let flushTimer: NodeJS.Timeout | null = null;
let lifecycleGeneration = 0;
let lifecycleActive = false;
let stopOperation: Promise<void> | null = null;
const inFlightFlushes = new Set<Promise<void>>();

type DbRow = {
  user_id: string;
  hands: number;
  vpip: number;
  pfr: number;
  three_bet: number;
  aggr: number;
  passive: number;
  folds: number;
  faced_aggr: number;
  cbet_opps?: number;
  cbet_folds?: number;
  f3b_opps?: number;
  f3b_folds?: number;
  bigbet_sd?: number;
  bigbet_sd_strong?: number;
  post_aggr?: number;
  post_passive?: number;
  /** V34 (2026-09-02): the V23 river read and the V28 check counters,
   *  persisted at last — see 20260902233000_horse_mind_persist_postflop_af_and_river_reads. */
  river_bet_opps?: number;
  river_bet_folds?: number;
  checks?: number;
  r_checks?: number;
  /** V43 (2026-09-05): tempo reads - see 20260905210642_the_fleet_state_says_when_a_horse_last_acted_and_the_mind_remembers_tempo. */
  snap_bet_sd?: number;
  snap_bet_sd_strong?: number;
  tank_bet_sd?: number;
  tank_bet_sd_strong?: number;
  /** 2026-10-25: river call reads - see the horse_mind_river_call_reads
   *  migration. Absent on a database that has not installed it yet. */
  river_call_sd?: number;
  river_call_sd_weak?: number;
  r_hands: number;
  r_folds: number;
  r_faced_aggr: number;
  r_aggr: number;
  r_passive: number;
  updated_at?: string;
  source_window?: unknown;
};

const toDb = (r: { user_id: string } & OpponentStats): DbRow => ({
  user_id: r.user_id,
  source_window: normalizeHorseObservationWindow(r.sourceWindow),
  hands: r.hands,
  vpip: r.vpip,
  pfr: r.pfr,
  three_bet: r.threeBet,
  aggr: r.aggr,
  passive: r.passive,
  folds: r.folds,
  faced_aggr: r.facedAggr,
  cbet_opps: r.cbetOpps,
  cbet_folds: r.cbetFolds,
  f3b_opps: r.f3bOpps,
  f3b_folds: r.f3bFolds,
  bigbet_sd: r.bigBetSD,
  bigbet_sd_strong: r.bigBetSDStrong,
  post_aggr: r.postAggr,
  post_passive: r.postPassive,
  river_bet_opps: r.riverBetOpps,
  river_bet_folds: r.riverBetFolds,
  snap_bet_sd: r.snapBetSD,
  snap_bet_sd_strong: r.snapBetSDStrong,
  tank_bet_sd: r.tankBetSD,
  tank_bet_sd_strong: r.tankBetSDStrong,
  // Sent before and after the migration alike: until the RPC reads these
  // keys it ignores them (it takes named keys from each JSON row), so a flush
  // never fails on them; the counters simply are not stored until then.
  river_call_sd: r.riverCallSD,
  river_call_sd_weak: r.riverCallSDWeak,
  checks: r.checks,
  r_checks: r.rChecks,
  r_hands: r.rHands,
  r_folds: r.rFolds,
  r_faced_aggr: r.rFacedAggr,
  r_aggr: r.rAggr,
  r_passive: r.rPassive,
});

const fromDb = (r: DbRow): { user_id: string } & OpponentStats => ({
  user_id: r.user_id,
  sourceWindow: normalizeHorseObservationWindow(r.source_window),
  hands: r.hands,
  vpip: r.vpip,
  pfr: r.pfr,
  threeBet: r.three_bet,
  aggr: r.aggr,
  passive: r.passive,
  folds: r.folds,
  facedAggr: r.faced_aggr,
  cbetOpps: r.cbet_opps ?? 0,
  cbetFolds: r.cbet_folds ?? 0,
  f3bOpps: r.f3b_opps ?? 0,
  f3bFolds: r.f3b_folds ?? 0,
  bigBetSD: r.bigbet_sd ?? 0,
  bigBetSDStrong: r.bigbet_sd_strong ?? 0,
  postAggr: r.post_aggr ?? 0,
  postPassive: r.post_passive ?? 0,
  // V34: the V23 river reads and the V28 check counters are persisted now
  // (they were memory-only, so every deploy forgot who folds rivers). The
  // columns are nullable-by-age on a snapshot that predates the migration;
  // importStats keeps the larger of live and incoming for these, so a
  // hydrate can only add information.
  riverBetOpps: r.river_bet_opps ?? 0,
  riverBetFolds: r.river_bet_folds ?? 0,
  // Conditional counts rebuild from this horse own accepted public window.
  // Legacy pooled persistence is not authority for an individual read.
  riverLastToActOpps: 0,
  riverLastToActBets: 0,
  riverTripleCheckRaiseOpps: 0,
  riverTripleCheckRaiseFolds: 0,
  snapBetSD: r.snap_bet_sd ?? 0,
  snapBetSDStrong: r.snap_bet_sd_strong ?? 0,
  tankBetSD: r.tank_bet_sd ?? 0,
  tankBetSDStrong: r.tank_bet_sd_strong ?? 0,
  riverCallSD: r.river_call_sd ?? 0,
  riverCallSDWeak: r.river_call_sd_weak ?? 0,
  rHands: r.r_hands,
  rFolds: r.r_folds,
  rFacedAggr: r.r_faced_aggr,
  rAggr: r.r_aggr,
  rPassive: r.r_passive,
  checks: r.checks ?? 0,
  rChecks: r.r_checks ?? 0,
});

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function pickNewerTimestamp(current: string | null, candidate: string | undefined): string | null {
  const candidateMs = parseTimestampMs(candidate);
  if (!Number.isFinite(candidateMs)) return current;
  const currentMs = parseTimestampMs(current);
  if (!Number.isFinite(currentMs) || candidateMs > currentMs) return candidate!;
  return current;
}

type DbPairRow = {
  attacker_id: string;
  victim_id: string;
  n3: number;
  opp3: number;
  n_r: number;
  opp_r: number;
  updated_at?: string;
};

/**
 * V12.1: the anti-exploit pair-targeting counters (who 3-bets whose opens,
 * who raises whose bets) used to be in-memory only, rebuilt after a restart
 * by the 72h replay — a hunter with a longer memory than that got a clean
 * slate every deploy. Same flush/hydrate contract as the stats table.
 */
export async function flushHorseMindPairs(): Promise<{ flushed: number; failed: number }> {
  const rows = HorseMind.exportDirtyPairs();
  if (rows.length === 0) return { flushed: 0, failed: 0 };
  let flushed = 0;
  let failed = 0;
  for (let i = 0; i < rows.length; i += FLUSH_CHUNK) {
    const chunk = rows.slice(i, i + FLUSH_CHUNK);
    try {
      const { data, error } = await supabase.rpc('upsert_horse_mind_pairs', {
        rows: chunk.map(
          (r): DbPairRow => ({
            attacker_id: r.attacker_id,
            victim_id: r.victim_id,
            n3: r.n3,
            opp3: r.opp3,
            n_r: r.nR,
            opp_r: r.oppR,
          })
        ),
      });
      if (error) throw new Error(error.message || 'upsert_horse_mind_pairs failed');
      if (!hasCompleteRowReceipt(data, chunk.length)) {
        // Some rows may already have committed. The scalar count cannot name
        // them. Retain current keys for a later snapshot; do not blindly
        // repeat this unconfirmed batch through immediate individual writes.
        HorseMind.requeueDirtyPairs(chunk);
        failed += chunk.length;
        reportError(
          new Error('horse_mind_persistence_receipt_unconfirmed'),
          'HorseMindPersistence.flushPairs.receipt'
        );
        continue;
      }
      flushed += chunk.length;
    } catch (err) {
      // Isolate a failed chunk row by row so unaffected rows can progress.
      // A failed individual request does not establish a permanent bad row:
      // transport or service failures can affect every row. Retain only those
      // keys for a later flush, which exports current counters, not this stale
      // snapshot. No requeued key is retried again in this invocation.
      let recovered = 0;
      for (const row of chunk) {
        try {
          const { data, error } = await supabase.rpc('upsert_horse_mind_pairs', {
            rows: [
              {
                attacker_id: row.attacker_id,
                victim_id: row.victim_id,
                n3: row.n3,
                opp3: row.opp3,
                n_r: row.nR,
                opp_r: row.oppR,
              },
            ],
          });
          if (error) throw new Error(error.message);
          if (!hasCompleteRowReceipt(data, 1))
            throw new Error('horse_mind_persistence_receipt_unconfirmed');
          recovered++;
        } catch {
          HorseMind.requeueDirtyPairs([row]);
        }
      }
      flushed += recovered;
      failed += chunk.length - recovered;
      reportError(err, 'HorseMindPersistence.flushPairs');
    }
  }
  return { flushed, failed };
}

/** Keyset cursor on the pair hydrate's TOTAL order:
 *  opps DESC, then the primary key (attacker_id ASC, victim_id ASC). */
export type HorsePairCursor = { opps: number; attackerId: string; victimId: string };

/** PostgREST quoting for a value inside an or=(...) filter. */
function pgrstQuote(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The strictly-after-the-cursor filter for the pair hydrate. It is sent beside
 * a plain `opps <= cursor.opps` bound, which is what lets
 * horse_mind_pairs_opps_idx seek to the page instead of rescanning from the
 * top (measured 2026-11-08 at depth 10,000: 17 ms, 1,211 index rows read).
 */
export function horsePairSeekFilter(c: HorsePairCursor): string {
  const a = pgrstQuote(c.attackerId);
  const v = pgrstQuote(c.victimId);
  return (
    `opps.lt.${c.opps},` +
    `and(opps.eq.${c.opps},attacker_id.gt.${a}),` +
    `and(opps.eq.${c.opps},attacker_id.eq.${a},victim_id.gt.${v})`
  );
}

type DbPairPageRow = DbPairRow & { opps: number };

/**
 * Keyset pager over the pair table's total order. `fetchPage(cursor, limit)`
 * returns the next `limit` rows strictly after `cursor` (null = from the top).
 * Stops at `cap` rows, on a short page, or on an empty page. Because the order
 * is total, every row of the top-`cap` is returned exactly once, including
 * rows whose `opps` ties straddle a page boundary (OFFSET paging on
 * `opps desc, attacker_id` alone could skip or repeat those).
 */
export async function pageHorsePairs(
  fetchPage: (cursor: HorsePairCursor | null, limit: number) => Promise<DbPairPageRow[]>,
  onPage: (rows: DbPairPageRow[]) => void,
  cap: number = HYDRATE_LIMIT_PAIRS,
  pageSize: number = HYDRATE_PAGE
): Promise<number> {
  let read = 0;
  let cursor: HorsePairCursor | null = null;
  while (read < cap) {
    const limit = Math.min(pageSize, cap - read);
    const rows = await fetchPage(cursor, limit);
    if (!rows || rows.length === 0) break;
    const page = rows.slice(0, limit);
    read += page.length;
    onPage(page);
    if (page.length < limit) break;
    const last = page[page.length - 1];
    cursor = { opps: last.opps, attackerId: last.attacker_id, victimId: last.victim_id };
  }
  return read;
}

/** One page of the pair hydrate: total order, keyset seek, no OFFSET. */
async function fetchHorsePairPage(
  cursor: HorsePairCursor | null,
  limit: number
): Promise<DbPairPageRow[]> {
  let q = supabase
    .from('horse_mind_pairs')
    .select('attacker_id,victim_id,n3,opp3,n_r,opp_r,opps,updated_at');
  if (cursor) q = q.lte('opps', cursor.opps).or(horsePairSeekFilter(cursor));
  const { data, error } = await q
    .order('opps', { ascending: false })
    .order('attacker_id', { ascending: true })
    .order('victim_id', { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message || 'horse_mind_pairs read failed');
  return (data ?? []) as DbPairPageRow[];
}

/**
 * Boot-time pair hydration: the most-contested pairs first (ordered by total
 * observed opportunities via the generated `opps` column, ties broken by the
 * primary key so the order is total). Fail-safe: any error is reported and
 * swallowed — the pre-V12.1 behavior (replay only) is the fallback. Returns
 * `{ applied, newestFlush }` without module-level mutable state.
 */
export async function hydrateHorsePairsFromDb(): Promise<{
  applied: number;
  newestFlush: string | null;
}> {
  try {
    const t0 = Date.now();
    let applied = 0;
    let newest: string | null = null;
    const read = await pageHorsePairs(fetchHorsePairPage, (data) => {
      applied += HorseMind.importPairs(
        data.map((r) => ({
          attacker_id: r.attacker_id,
          victim_id: r.victim_id,
          n3: r.n3,
          opp3: r.opp3,
          nR: r.n_r,
          oppR: r.opp_r,
        }))
      );
      for (const r of data) {
        newest = pickNewerTimestamp(newest, r.updated_at);
      }
    });
    if (read === 0) return { applied: 0, newestFlush: null };
    console.log(
      `[HorseMind] DB pair hydration: ${applied}/${read} targeting pairs restored in ` +
        `${Date.now() - t0}ms`
    );
    return { applied, newestFlush: newest };
  } catch (err) {
    reportError(err, 'HorseMindPersistence.hydratePairs');
    return { applied: 0, newestFlush: null };
  }
}

/** Push dirty rows; retain individually failed keys for a later flush. */
export async function flushHorseMind(): Promise<{ flushed: number; failed: number }> {
  const rows = HorseMind.exportDirty();
  if (rows.length === 0) return { flushed: 0, failed: 0 };
  let flushed = 0;
  let failed = 0;
  for (let i = 0; i < rows.length; i += FLUSH_CHUNK) {
    const chunk = rows.slice(i, i + FLUSH_CHUNK);
    try {
      const { data, error } = await supabase.rpc('upsert_horse_mind_stats', {
        rows: chunk.map(toDb),
      });
      if (error) throw new Error(error.message || 'upsert_horse_mind_stats failed');
      if (!hasCompleteRowReceipt(data, chunk.length)) {
        // Some rows may already have committed. The scalar count cannot name
        // them. Retain current keys for a later snapshot; do not blindly
        // repeat this unconfirmed batch through immediate individual writes.
        HorseMind.requeueDirty(chunk.map((row) => row.user_id));
        failed += chunk.length;
        reportError(
          new Error('horse_mind_persistence_receipt_unconfirmed'),
          'HorseMindPersistence.flush.receipt'
        );
        continue;
      }
      flushed += chunk.length;
    } catch (err) {
      // Preserve row isolation and retain unresolved keys for a later flush.
      // Re-marking never restores an older snapshot over concurrent learning.
      let recovered = 0;
      for (const row of chunk) {
        try {
          const { data, error } = await supabase.rpc('upsert_horse_mind_stats', {
            rows: [toDb(row)],
          });
          if (error) throw new Error(error.message);
          if (!hasCompleteRowReceipt(data, 1))
            throw new Error('horse_mind_persistence_receipt_unconfirmed');
          recovered++;
        } catch {
          HorseMind.requeueDirty([row.user_id]);
        }
      }
      flushed += recovered;
      failed += chunk.length - recovered;
      reportError(err, 'HorseMindPersistence.flush');
    }
  }
  return { flushed, failed };
}

/** Additive columns a new engine may read before their migration installs.
 * Each group is dropped from the projection as a unit, at most once. */
const OPTIONAL_COLUMN_GROUPS: ReadonlyArray<readonly string[]> = [
  ['river_call_sd', 'river_call_sd_weak'],
  ['source_window'],
];

/** A new engine may start before the additive schema is installed. Only a
 * specific absent optional column permits one narrower projection (one per
 * group, so at most three reads); never mask permission, transport or other
 * schema errors. Legacy time remains unknown and absent river-call counters
 * read as 0 (fromDb). The river-call columns install in the 04:00 daily
 * maintenance window, so an engine can run a day without them. */
async function readStatsWithWindow(
  table: 'horse_mind_stats' | 'horse_mind_stats_scoped',
  columns: string,
  limit: number
): Promise<{ data: unknown[] | null; error: { code: string; message: string } | null }> {
  const read = (optional: ReadonlyArray<readonly string[]>) =>
    supabase
      .from(table)
      .select([columns, ...optional.flat()].join(','))
      .order('hands', { ascending: false })
      .limit(limit);
  let optional = OPTIONAL_COLUMN_GROUPS;
  for (;;) {
    const result = await read(optional);
    const message = result.error?.message ?? '';
    const absent =
      result.error?.code === '42703'
        ? optional.find((group) => group.some((c) => new RegExp(`\\b${c}\\b`).test(message)))
        : undefined;
    if (!absent) return result;
    optional = optional.filter((group) => group !== absent);
  }
}

/**
 * Boot-time hydration. Returns the timestamp of the most recent flushed row
 * (so the caller can replay only the un-flushed hand_history tail), or null
 * when the table is empty / unreadable (caller falls back to the full-window
 * replay — the exact pre-V12 behavior).
 */
export async function hydrateHorseMindFromDb(): Promise<string | null> {
  // V12.1 + V45 + Wave H boot acceleration: pairs, scoped, and pooled stats
  // read three independent tables into three independent HorseMind maps
  // (importPairs, importScoped, importStats). Running all three concurrently
  // eliminates two serial PostgREST scans per decision worker shard while
  // preserving per-table fail-safe isolation and the V12.3 replay bound.
  const t0 = Date.now();
  const [pairsOutcome, _scopedApplied, statsOutcome] = await Promise.all([
    hydrateHorsePairsFromDb(),
    hydrateHorseMindScopedFromDb(),
    readStatsWithWindow(
      'horse_mind_stats',
      'user_id,hands,vpip,pfr,three_bet,aggr,passive,folds,faced_aggr,cbet_opps,cbet_folds,f3b_opps,f3b_folds,bigbet_sd,bigbet_sd_strong,post_aggr,post_passive,river_bet_opps,river_bet_folds,checks,snap_bet_sd,snap_bet_sd_strong,tank_bet_sd,tank_bet_sd_strong,r_checks,r_hands,r_folds,r_faced_aggr,r_aggr,r_passive,updated_at',
      HYDRATE_LIMIT
    ).then(
      (result) => ({ ok: true as const, result }),
      (error: unknown) => ({ ok: false as const, error })
    ),
  ]);
  void _scopedApplied;
  const pairsApplied = pairsOutcome.applied;
  const pairsNewestFlush = pairsOutcome.newestFlush;
  const clearPairsForFullReplay = (reason: string): void => {
    if (pairsApplied > 0) {
      HorseMind.clearPairs();
      console.warn(
        `[HorseMind] ${reason}; dropped hydrated pairs so the full replay cannot double-count them`
      );
    }
  };
  try {
    if (!statsOutcome.ok) throw statsOutcome.error;
    const { data, error } = statsOutcome.result;
    if (error) throw new Error(error.message || 'horse_mind_stats read failed');
    if (!data || data.length === 0) {
      clearPairsForFullReplay('horse_mind_stats is empty');
      return null;
    }

    const applied = HorseMind.importStats((data as DbRow[]).map(fromDb));
    let newest: string | null = null;
    for (const r of data as DbRow[]) {
      newest = pickNewerTimestamp(newest, r.updated_at);
    }
    // ── V12.3: bound the replay by BOTH tables ───────────────────────────
    // observe() INCREMENTS pair counters, so replaying history that the
    // hydrated pairs already contain double-counts them — and the DB merge is
    // GREATEST-monotonic, which makes that inflation permanent and
    // unrecoverable. Replay from the OLDER of the two flush marks so neither
    // table is double-fed and neither has a gap.
    const newestMs = parseTimestampMs(newest);
    const pairsMs = parseTimestampMs(pairsNewestFlush);
    const replayFrom =
      Number.isFinite(newestMs) && Number.isFinite(pairsMs)
        ? pairsMs < newestMs
          ? pairsNewestFlush
          : newest
        : Number.isFinite(newestMs)
          ? newest
          : null;
    if (replayFrom === null) {
      clearPairsForFullReplay('horse_mind_stats had no valid flush timestamp');
      return null;
    }
    console.log(
      `[HorseMind] DB hydration: ${applied}/${data.length} opponent profiles restored in ` +
        `${Date.now() - t0}ms (replay tail since ${replayFrom})`
    );
    return replayFrom;
  } catch (err) {
    reportError(err, 'HorseMindPersistence.hydrate');
    // The stats read failed, so the caller falls back to a FULL-WINDOW replay.
    // Any pairs we just hydrated would then be incremented by history they
    // already contain. Drop them and let the replay rebuild them cleanly —
    // the DB copy is untouched and the next boot restores it.
    clearPairsForFullReplay('stats hydrate failed');
    return null;
  }
}

// ═══ V45 SCOPED ROWS (2026-09-05) ═══ same shape as the pooled flush, its own
// table, its own RPC, its own fail-safe: a scoped failure never costs the
// pooled flush and vice versa. No recency columns travel (they stay pooled).
type ScopedDbRow = Omit<
  DbRow,
  'r_hands' | 'r_folds' | 'r_faced_aggr' | 'r_aggr' | 'r_passive' | 'r_checks'
> & {
  scope: ReadScope;
};

const toScopedDb = (r: { user_id: string; scope: ReadScope } & OpponentStats): ScopedDbRow => {
  const base = toDb(r);
  const { r_hands, r_folds, r_faced_aggr, r_aggr, r_passive, r_checks, ...rest } = base;
  void r_hands;
  void r_folds;
  void r_faced_aggr;
  void r_aggr;
  void r_passive;
  void r_checks;
  return { ...rest, scope: r.scope };
};

export async function flushHorseMindScoped(): Promise<{ flushed: number; failed: number }> {
  const rows = HorseMind.exportDirtyScoped();
  if (rows.length === 0) return { flushed: 0, failed: 0 };
  let flushed = 0;
  let failed = 0;
  for (let i = 0; i < rows.length; i += FLUSH_CHUNK) {
    const chunk = rows.slice(i, i + FLUSH_CHUNK);
    try {
      const { data, error } = await supabase.rpc('upsert_horse_mind_stats_scoped', {
        rows: chunk.map(toScopedDb),
      });
      if (error) throw new Error(error.message || 'upsert_horse_mind_stats_scoped failed');
      if (!hasCompleteRowReceipt(data, chunk.length)) {
        // Some rows may already have committed. The scalar count cannot name
        // them. Retain current keys for a later snapshot; do not blindly
        // repeat this unconfirmed batch through immediate individual writes.
        HorseMind.requeueDirtyScoped(chunk);
        failed += chunk.length;
        reportError(
          new Error('horse_mind_persistence_receipt_unconfirmed'),
          'HorseMindPersistence.flushScoped.receipt'
        );
        continue;
      }
      flushed += chunk.length;
    } catch (err) {
      let recovered = 0;
      for (const row of chunk) {
        try {
          const { data, error } = await supabase.rpc('upsert_horse_mind_stats_scoped', {
            rows: [toScopedDb(row)],
          });
          if (error) throw new Error(error.message);
          if (!hasCompleteRowReceipt(data, 1))
            throw new Error('horse_mind_persistence_receipt_unconfirmed');
          recovered++;
        } catch {
          HorseMind.requeueDirtyScoped([row]);
        }
      }
      flushed += recovered;
      failed += chunk.length - recovered;
      reportError(err, 'HorseMindPersistence.flushScoped');
    }
  }
  return { flushed, failed };
}

/** V45 boot hydration of the scoped overlay. Best-effort; returns rows applied. */
export async function hydrateHorseMindScopedFromDb(): Promise<number> {
  try {
    const { data, error } = await readStatsWithWindow(
      'horse_mind_stats_scoped',
      'user_id,scope,hands,vpip,pfr,three_bet,aggr,passive,folds,faced_aggr,cbet_opps,cbet_folds,f3b_opps,f3b_folds,bigbet_sd,bigbet_sd_strong,post_aggr,post_passive,river_bet_opps,river_bet_folds,checks,snap_bet_sd,snap_bet_sd_strong,tank_bet_sd,tank_bet_sd_strong',
      HYDRATE_LIMIT * 3
    );
    if (error) throw new Error(error.message || 'horse_mind_stats_scoped read failed');
    if (!data || data.length === 0) return 0;
    const applied = HorseMind.importScoped(
      (data as Array<ScopedDbRow>).map((r) => ({
        ...fromDb({ ...r, r_hands: 0, r_folds: 0, r_faced_aggr: 0, r_aggr: 0, r_passive: 0 }),
        scope: r.scope,
        user_id: r.user_id,
      }))
    );
    console.log(`[HorseMind] scoped hydration: ${applied}/${data.length} scoped profiles restored`);
    return applied;
  } catch (err) {
    reportError(err, 'HorseMindPersistence.hydrateScoped');
    return 0;
  }
}

/** Start the periodic flush loop. Idempotent. */
export function startHorseMindPersistence(): void {
  if (flushTimer) return;
  lifecycleActive = true;
  lifecycleGeneration += 1;
  stopOperation = null;
  flushTimer = setInterval(() => {
    // V12.3: track the in-flight flush. exportDirty() CLEARS the dirty set
    // before the network call, so a shutdown that lands mid-flush used to find
    // an empty set, flush nothing, and exit — losing up to five minutes of
    // learning. stopHorseMindPersistence() now awaits this first.
    const generation = lifecycleGeneration;
    if (!lifecycleActive || inFlightFlushes.size > 0) return;
    let tracked!: Promise<void>;
    tracked = (async () => {
      if (!lifecycleActive || lifecycleGeneration !== generation) return;
      await Promise.all([flushHorseMind(), flushHorseMindPairs(), flushHorseMindScoped()]);
    })().finally(() => {
      inFlightFlushes.delete(tracked);
    });
    inFlightFlushes.add(tracked);
  }, FLUSH_INTERVAL_MS);
  // Never keep the process alive just to flush horse memory.
  flushTimer.unref?.();
}

/** Final best-effort flush for graceful shutdown (bounded by caller's race). */
export async function stopHorseMindPersistence(): Promise<void> {
  if (stopOperation) return stopOperation;
  lifecycleActive = false;
  lifecycleGeneration += 1;
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  // Let any in-flight cycle finish before draining, or its already-cleared
  // dirty entries are lost.
  stopOperation = (async () => {
    while (inFlightFlushes.size > 0) {
      await Promise.allSettled([...inFlightFlushes]);
    }
    // Run all three together: sequential awaits inside the caller's old
    // shutdown race meant the pair flush was always the first sacrificed.
    await Promise.all([flushHorseMind(), flushHorseMindPairs(), flushHorseMindScoped()]);
  })();
  return stopOperation;
}
