import { publicMemoryDomainKey } from '../engine/HorsePublicMemoryDomain.js';
import { supabase } from './supabase.js';
import {
  copyLongCounters,
  copyShownRiver,
  copyFlopShownRecord,
  copyReraiseResponseRecord,
  copyOpenerResponseRecord,
  copyStreetCounters,
  copyStreetPriceRecord,
  validOpponentProfile,
  type DurableOpponentProfile,
} from '../engine/HorseOpponentMemory.js';

export interface HorsePooledPublicBootstrap {
  availableAtMs: number;
  profiles: DurableOpponentProfile[];
  /** false: the read stopped early (its budget or an error) and kept the pages already read, most evidence first */
  complete?: boolean;
  /** why it stopped early (timeout | http | invalid | order): counted, never silent */
  failure?: HorsePooledBootstrapFailure;
}
export type HorsePooledBootstrapFailure = 'timeout' | 'http' | 'invalid' | 'order';

export const HORSE_POOLED_BOOTSTRAP_CAPACITY = 32768;
/** One PostgREST page. */
export const HORSE_POOLED_BOOTSTRAP_PAGE = 1000;
/**
 * The whole boot read's budget. It runs beside the other boot loads, before
 * READY, and measured worker boots take about 35 s (engine /health
 * liveHorseDecision startedAt -> readyAt, 2026-10-31), so 30 s does not extend
 * readiness. The previous 5 s budget could not carry ~30 pages of ~1 MB each
 * from the engine host: from 2026-10-28 to 2026-10-31 every boot reported
 * horse_pooled_public_bootstrap_unavailable and none reported _loaded.
 */
export const HORSE_POOLED_BOOTSTRAP_BUDGET_MS = 30000;
/** A player holds at most variants x modes x sizes x speeds x ante modes (9 x 2 x 3 x 2 x 3). */
const MAX_ROWS_PER_PLAYER = 324;

type Page = (
  afterUserId: string | null,
  signal: AbortSignal
) => Promise<{ data: unknown; error: unknown }>;

const readPage: Page = (afterUserId, signal) => {
  let query = supabase
    .from('horse_exact_profiles')
    // Every column (2026-11-15): the long participation window (long_counters) arrives with its row once its
    // migration is installed, and a named column that is not yet installed would fail the whole boot read.
    // validOpponentProfile checks the fields it needs; the extra ones are not copied.
    .select('*')
    .gt('observed_hands', 0);
  if (afterUserId !== null) query = query.gt('user_id', afterUserId);
  return query
    .order('user_id')
    .order('variant')
    .order('mode')
    .order('size')
    .limit(HORSE_POOLED_BOOTSTRAP_PAGE)
    .abortSignal(signal) as unknown as Promise<{ data: unknown; error: unknown }>;
};

/**
 * One finite saved-only boot read before READY, not a turn request, history
 * backfill, initializer or watcher. A failed or inconsistent read supplies no
 * bootstrap; accepted-hand public updates can still warm the cache.
 *
 * KEYSET, NOT OFFSET (2026-10-31). Offset pages shift when a profile row is
 * inserted between two pages, so a live table returned a duplicate key and the
 * whole read was discarded. Each page now starts after the last COMPLETE
 * player: the trailing player of a full page is re-read whole by the next page
 * (a player has at most 324 rows, a page holds 1,000), so no row is skipped or
 * read twice. Rows with no observed hand carry no read and are not loaded.
 * More profiles than the cache holds keep the most-observed ones instead of
 * loading nothing.
 */
export async function readHorsePooledPublicBootstrap(
  page: Page = readPage,
  budgetMs = HORSE_POOLED_BOOTSTRAP_BUDGET_MS
): Promise<HorsePooledPublicBootstrap | null> {
  const profiles: DurableOpponentProfile[] = [];
  const seen = new Set<string>();
  const deadline = AbortSignal.timeout(budgetMs);
  let after: string | null = null;
  try {
    // Bounded: every full page advances past at least one complete player.
    for (let pages = 0; pages <= 2 + (4 * HORSE_POOLED_BOOTSTRAP_CAPACITY) / 50; pages++) {
      const { data, error } = await page(after, deadline);
      if (error || !Array.isArray(data) || data.length > HORSE_POOLED_BOOTSTRAP_PAGE) return null;
      const full = data.length === HORSE_POOLED_BOOTSTRAP_PAGE;
      const lastUser = full ? (data[data.length - 1] as { user_id?: unknown }).user_id : null;
      if (full && typeof lastUser !== 'string') return null;
      let kept = 0;
      for (const row of data) {
        if (!validOpponentProfile(row)) return null;
        // The trailing player of a full page may continue on the next page.
        if (full && row.user_id === lastUser) continue;
        if (after !== null && row.user_id <= after) return null;
        const key = JSON.stringify([
          row.user_id,
          row.variant,
          row.mode,
          row.size,
          publicMemoryDomainKey(row.public_memory_domain),
        ]);
        if (seen.has(key)) return null;
        seen.add(key);
        // Keep the profile's own fields only (the read is every column, see readPage).
        profiles.push({
          user_id: row.user_id,
          variant: row.variant,
          mode: row.mode,
          size: row.size,
          counters: row.counters,
          observed_hands: row.observed_hands,
          initialized: row.initialized,
          ...(row.public_memory_domain !== undefined
            ? { public_memory_domain: row.public_memory_domain }
            : {}),
          ...(row.last_accepted_hand_id !== undefined
            ? { last_accepted_hand_id: row.last_accepted_hand_id }
            : {}),
          ...copyLongCounters(row),
          // 2026-11-15 the durable shown river record (shown_river), kept when well formed.
          ...copyShownRiver(row),
          // 2026-11-17 the postflop read by street and flop texture (street_counters), kept when well formed.
          ...copyStreetCounters(row),
          // 2026-11-18 the answers to a raise of his own re-raise (reraise_response), kept when well formed.
          ...copyReraiseResponseRecord(row),
          // 2026-11-19 what his flop bets showed and what calling them returned (flop_shown), kept when well formed.
          ...copyFlopShownRecord(row),
          // 2026-11-19 the price behind his fold-to-raise cells (street_counters_price), kept when well formed.
          ...copyStreetPriceRecord(row),
          // 2026-11-24 how he answers a 3-bet of his own open (opener_response), kept when well formed.
          ...copyOpenerResponseRecord(row),
        });
        kept++;
      }
      if (!full) {
        if (profiles.length > HORSE_POOLED_BOOTSTRAP_CAPACITY) {
          profiles.sort(
            (a, b) =>
              b.observed_hands - a.observed_hands ||
              (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0) ||
              (a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0) ||
              (a.mode < b.mode ? -1 : a.mode > b.mode ? 1 : 0) ||
              (a.size < b.size ? -1 : a.size > b.size ? 1 : 0)
          );
          profiles.length = HORSE_POOLED_BOOTSTRAP_CAPACITY;
        }
        return { availableAtMs: Date.now(), profiles };
      }
      // A full page whose only player is the trailing one cannot advance.
      if (kept === 0 || HORSE_POOLED_BOOTSTRAP_PAGE <= MAX_ROWS_PER_PLAYER) return null;
      after = profiles[profiles.length - 1]!.user_id;
    }
  } catch {
    /* unavailable remains distinct from an empty successful read */
  }
  return null;
}

/**
 * THE BOOT READ THAT FAILED 4 TIMES IN 72 (lane SEATJOIN, 2026-12-05; root cause in docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md
 * "The Boot Read That Was All Or Nothing"). readHorsePooledPublicBootstrap reads the WHOLE saved table (34,423 rows,
 * ~64 MB of JSON on 2026-12-05) in ~35 serial pages under one 30 s budget, and ANY failure (the budget running out
 * while eight workers boot at once, one HTTP error) returned null and threw everything away, with the reason
 * swallowed by an empty catch. The table grows every day, so the share of boots that ran out grew with it (Dec 1:
 * 10 of 32 boots; Dec 2: 3 of 24; Dec 3: 4 of 48; 0 of the 357 boots before Nov 19 had failed). Every known player
 * was then a stranger on that worker until his next accepted hand.
 *
 * The fix: read by EVIDENCE (observed hands, most first; keyset on the database function
 * fn_horse_exact_profiles_boot_page, so pages never shift), keep every complete page read, and when the budget or an
 * error stops the read, return what was read (the best-known players) marked incomplete with the reason, which the
 * worker counts (horse_pooled_public_bootstrap_partial_<reason>). Nothing is retried in a loop and nothing runs later:
 * accepted hands warm the rest as before. Before the function is installed, the legacy whole-table read answers.
 */
type EvidencePage = (
  after: { obs: number; key: string } | null,
  signal: AbortSignal
) => Promise<{ data: unknown; error: { code?: string } | null | unknown }>;

const readEvidencePage: EvidencePage = (after, signal) =>
  supabase
    .rpc('fn_horse_exact_profiles_boot_page', {
      p_after_obs: after?.obs ?? null,
      p_after_key: after?.key ?? null,
      p_limit: HORSE_POOLED_BOOTSTRAP_PAGE,
    })
    .abortSignal(signal) as unknown as Promise<{ data: unknown; error: unknown }>;

/** The keyset key of one row: the primary key in one text, as fn_horse_exact_profiles_boot_page orders it. */
export function bootRowKey(row: {
  user_id: string;
  variant: string;
  mode: string;
  size: string;
  boot_key?: unknown;
}): string | null {
  return typeof row.boot_key === 'string' ? row.boot_key : null;
}

export async function readHorsePooledPublicBootstrapByEvidence(
  page: EvidencePage = readEvidencePage,
  budgetMs = HORSE_POOLED_BOOTSTRAP_BUDGET_MS,
  legacy: () => Promise<HorsePooledPublicBootstrap | null> = () => readHorsePooledPublicBootstrap()
): Promise<HorsePooledPublicBootstrap | null> {
  const profiles: DurableOpponentProfile[] = [];
  const seen = new Set<string>();
  const deadline = AbortSignal.timeout(budgetMs);
  let after: { obs: number; key: string } | null = null;
  const stop = (failure: HorsePooledBootstrapFailure): HorsePooledPublicBootstrap | null =>
    profiles.length
      ? { availableAtMs: Date.now(), profiles, complete: false, failure }
      : ((lastFailure = failure), null);
  let lastFailure: HorsePooledBootstrapFailure | null = null;
  try {
    while (profiles.length < HORSE_POOLED_BOOTSTRAP_CAPACITY) {
      let res: { data: unknown; error: unknown };
      try {
        res = await page(after, deadline);
      } catch {
        return stop(deadline.aborted ? 'timeout' : 'http');
      }
      const code = (res.error as { code?: string } | null)?.code;
      if (res.error) {
        // not installed yet (the function arrives with this pull request's migration): the legacy read answers
        if (after === null && (code === 'PGRST202' || code === '42883')) return legacy();
        return stop(deadline.aborted ? 'timeout' : 'http');
      }
      const data = res.data;
      if (!Array.isArray(data) || data.length > HORSE_POOLED_BOOTSTRAP_PAGE) return stop('invalid');
      for (const row of data as Record<string, unknown>[]) {
        const k = bootRowKey(row as never);
        const obs = Number(row.observed_hands);
        if (!k || !Number.isSafeInteger(obs)) return stop('invalid');
        // strictly after the last row read, in (observed desc, key asc) order
        if (after && (obs > after.obs || (obs === after.obs && k <= after.key)))
          return stop('order');
        after = { obs, key: k };
        if (!validOpponentProfile(row)) continue; // one malformed row is skipped and counted, never all of them
        const dk = JSON.stringify([
          row.user_id,
          row.variant,
          row.mode,
          row.size,
          publicMemoryDomainKey(row.public_memory_domain),
        ]);
        if (seen.has(dk)) return stop('order');
        seen.add(dk);
        profiles.push(bootProfileOf(row as unknown as DurableOpponentProfile));
        if (profiles.length >= HORSE_POOLED_BOOTSTRAP_CAPACITY) break;
      }
      if (data.length < HORSE_POOLED_BOOTSTRAP_PAGE) break;
    }
    return { availableAtMs: Date.now(), profiles, complete: true };
  } finally {
    if (lastFailure) noteBootFailure(lastFailure);
  }
}
let noteBootFailure: (f: HorsePooledBootstrapFailure) => void = () => {};
/** The worker installs its counter (horse_pooled_public_bootstrap_unavailable_<reason>). */
export function setPooledBootstrapFailureSink(
  sink: (f: HorsePooledBootstrapFailure) => void
): void {
  noteBootFailure = sink;
}
function bootProfileOf(row: DurableOpponentProfile): DurableOpponentProfile {
  return {
    user_id: row.user_id,
    variant: row.variant,
    mode: row.mode,
    size: row.size,
    counters: row.counters,
    observed_hands: row.observed_hands,
    initialized: row.initialized,
    ...(row.public_memory_domain !== undefined
      ? { public_memory_domain: row.public_memory_domain }
      : {}),
    ...(row.last_accepted_hand_id !== undefined
      ? { last_accepted_hand_id: row.last_accepted_hand_id }
      : {}),
    ...copyLongCounters(row),
    ...copyShownRiver(row),
    ...copyStreetCounters(row),
    ...copyReraiseResponseRecord(row),
    ...copyFlopShownRecord(row),
    ...copyStreetPriceRecord(row),
    ...copyOpenerResponseRecord(row),
  };
}
