/**
 * GTO POSTFLOP LOADER (V29 flop, V30 turn/river — Dan 2026-08-29)
 *
 * Hydrates gto_postflop_compact into the in-memory store the open-node
 * consult reads synchronously. Paged at 500 rows so no single response
 * carries more than ~1.5MB of jsonb; refreshed every 6 hours so the ongoing
 * V30 aggregation (GtoAggregationDriver folding turn/river in) reaches the
 * fleet without a deploy. The live worker explicitly awaits the initial load;
 * this module's timer owns periodic refresh and bounded failed-load recovery.
 *
 * Reads ONLY the compact table. The 79 GB warehouse is never touched at
 * runtime — that is the whole architecture (2026-08-15 incident).
 *
 * The load is COLLECT-THEN-SWAP: all pages are fetched first and the store
 * is replaced only on full success. That makes a DB-side purge (like the
 * 2026-08-29 facing-cell deletion) reach memory on the next refresh, while
 * a failed or partial load changes nothing — the brain keeps yesterday's
 * cells rather than half a table.
 *
 * A failed load is loud but not fatal: gtoStreetAdvice returns null on an
 * empty store and yesterday's heuristics decide while bounded retries recover.
 */

import { supabase } from './supabase/client.js';
import { reportError } from './errorReporter.js';
import {
  replaceGtoPostflop,
  gtoPostflopCount,
  type GtoPostflopRow,
} from '../engine/GtoPostflop.js';
import { createAdaptiveRefreshLoop, type BootRetryOptions } from './AdaptiveRefreshLoop.js';

const REFRESH_MS = 6 * 60 * 60_000;
const RETRY_MS = 30_000;
const MAX_RETRY_MS = 5 * 60_000;
const PAGE = 500;
/** Bounded page-fetch concurrency once exact row count is known at snapshotBoundary(). */
export const GTO_POSTFLOP_FETCH_CONCURRENCY = 4;

export interface GtoPostflopSnapshotBoundary {
  count: number | null;
  latestBuiltAt: string | null;
}

export function assertCompleteGtoPostflopSnapshot(
  before: GtoPostflopSnapshotBoundary,
  fetched: number,
  after: GtoPostflopSnapshotBoundary
): void {
  if (before.count === null || after.count === null) {
    throw new Error('gto_postflop_exact_count_unavailable');
  }
  if (
    before.count !== after.count ||
    fetched !== before.count ||
    before.latestBuiltAt !== after.latestBuiltAt
  ) {
    throw new Error(
      `gto_postflop_snapshot_shifted:before=${before.count}@${before.latestBuiltAt ?? 'empty'}:` +
        `fetched=${fetched}:after=${after.count}@${after.latestBuiltAt ?? 'empty'}`
    );
  }
}

async function snapshotBoundary(): Promise<GtoPostflopSnapshotBoundary> {
  const [count, latest] = await Promise.all([
    supabase.from('gto_postflop_compact').select('street', { count: 'exact', head: true }),
    supabase
      .from('gto_postflop_compact')
      .select('built_at')
      .order('built_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (count.error) throw new Error(count.error.message);
  if (latest.error) throw new Error(latest.error.message);
  const latestBuiltAt = (latest.data as { built_at?: unknown } | null)?.built_at;
  if (latestBuiltAt !== undefined && typeof latestBuiltAt !== 'string') {
    throw new Error('gto_postflop_snapshot_revision_malformed');
  }
  return { count: count.count, latestBuiltAt: latestBuiltAt ?? null };
}

export interface GtoPostflopSnapshot {
  rows: GtoPostflopRow[];
  /** The table's exact count and latest built_at, equal on both sides of the paged read. */
  boundary: GtoPostflopSnapshotBoundary;
}

async function fetchGtoPostflopPage(
  offset: number,
  signal?: AbortSignal
): Promise<GtoPostflopRow[]> {
  const query = supabase
    .from('gto_postflop_compact')
    .select('street, game_family, position, depth_bucket, texture_class, facing, hand_matrix')
    // the full unique key, so paging stays stable while the V30 driver
    // inserts rows into the same table
    .order('street', { ascending: true })
    .order('game_family', { ascending: true })
    .order('position', { ascending: true })
    .order('depth_bucket', { ascending: true })
    .order('texture_class', { ascending: true })
    .order('facing', { ascending: true })
    .range(offset, offset + PAGE - 1);
  const abortable = query as typeof query & {
    abortSignal?: (s: AbortSignal) => typeof query;
  };
  const { data, error } =
    signal && typeof abortable.abortSignal === 'function'
      ? await abortable.abortSignal(signal)
      : await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as GtoPostflopRow[];
}

/**
 * The one read of the open-node source: a complete, boundary-checked snapshot.
 * The live load and the offline Phase 6C store snapshot
 * (scripts/phase6c-store-snapshot.mjs) both use it.
 */
export async function fetchGtoPostflopSnapshot(): Promise<GtoPostflopSnapshot> {
  const before = await snapshotBoundary();
  if (before.count === null) {
    throw new Error('gto_postflop_exact_count_unavailable');
  }

  const rows: GtoPostflopRow[] = [];
  const totalPages = Math.ceil(before.count / PAGE);
  if (totalPages > 0) {
    const pages: Array<GtoPostflopRow[]> = new Array(totalPages);
    let nextPage = 0;
    let aborted = false;
    let firstError: unknown = null;
    const abortController = new AbortController();
    const concurrency = Math.min(GTO_POSTFLOP_FETCH_CONCURRENCY, totalPages);
    const workers = Array.from({ length: concurrency }, async () => {
      for (;;) {
        if (aborted || abortController.signal.aborted) return;
        const pageIndex = nextPage++;
        if (pageIndex >= totalPages) return;
        try {
          const page = await fetchGtoPostflopPage(pageIndex * PAGE, abortController.signal);
          if (aborted || abortController.signal.aborted) return;
          pages[pageIndex] = page;
        } catch (err) {
          if (!aborted) {
            aborted = true;
            firstError = err;
            abortController.abort();
          }
          return;
        }
      }
    });
    const settled = await Promise.allSettled(workers);
    if (aborted) {
      throw firstError;
    }
    const rejected = settled.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (rejected) {
      throw rejected.reason;
    }
    for (let i = 0; i < totalPages; i++) {
      const page = pages[i];
      if (page && page.length > 0) rows.push(...page);
    }
  }
  const after = await snapshotBoundary();
  assertCompleteGtoPostflopSnapshot(before, rows.length, after);
  return { rows, boundary: after };
}

async function loadGtoPostflopAttempt(): Promise<{ ok: boolean; count: number }> {
  try {
    const { rows, boundary } = await fetchGtoPostflopSnapshot();

    // Full success only. Validation builds a separate Map and one assignment
    // swaps it, so an invalid/duplicate row cannot clear or partially replace
    // the last-known-good policy. Exact counts and the table's latest build
    // revision on both sides catch inserts and in-place aggregation updates
    // that could otherwise mix two offset-paginated snapshots.
    const applied = replaceGtoPostflop(rows, boundary.latestBuiltAt);
    console.log(
      `[GtoPostflopLoader] ${applied} solver open-node cells loaded (${gtoPostflopCount()} in the store)`
    );
    return { ok: true, count: applied };
  } catch (err) {
    reportError(err, 'GtoPostflopLoader.load');
    console.warn(
      `[GtoPostflopLoader] solver cell load FAILED - the brain falls back to heuristics (${gtoPostflopCount()} cached)`
    );
    return { ok: false, count: 0 };
  }
}

const refreshLoop = createAdaptiveRefreshLoop({
  load: loadGtoPostflopAttempt,
  refreshMs: REFRESH_MS,
  retryMs: RETRY_MS,
  maxRetryMs: MAX_RETRY_MS,
});

export async function loadGtoPostflop(): Promise<number> {
  return (await refreshLoop.runNow()).count;
}

/** First authoritative load of a live decision worker: retried in-budget
 * (AdaptiveRefreshLoop BOOT_RETRY_DELAYS_MS) so one transient read failure
 * cannot leave this worker on a different corpus than its siblings. */
export async function loadGtoPostflopForBoot(options?: BootRetryOptions): Promise<number> {
  return (await refreshLoop.runBoot(options)).count;
}

export function startGtoPostflopLoader(): void {
  refreshLoop.start();
}

export function stopGtoPostflopLoader(): void {
  refreshLoop.stop();
}
