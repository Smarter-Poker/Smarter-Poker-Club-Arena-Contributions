/**
 * GTO CHART LOADER (Dan 2026-08-29)
 *
 * Hydrates the PioSolver push/fold charts (memory_charts_gold, 240 rows,
 * ~330KB) into the in-memory store the horse brain reads synchronously.
 * The live worker explicitly awaits the authoritative initial load before it
 * publishes READY. This module's start/stop pair owns the slow periodic
 * refresh plus bounded recovery after a failed load; requests never overlap.
 *
 * The refresh is HOURLY and the table is 240 rows — this loader must never
 * become the 2026-08-15 incident (a dashboard count on the 79GB solver
 * warehouse starving the platform). It reads the small charts table only;
 * solved_spots_gold is Stage 2 and will arrive as a pre-aggregated compact
 * table, never a live read.
 *
 * A failed load is loud but not fatal: the brain's chart lookups return null
 * and the heuristics that ran yesterday keep deciding while bounded retries
 * recover the store. The solver upgrades the brain; its absence must never
 * lobotomize it.
 */

import { supabase } from './supabase/client.js';
import { reportError } from './errorReporter.js';
import { setGtoCharts, gtoChartCount, type GtoChartRow } from '../engine/GtoCharts.js';
import {
  recordChartPolicyRefreshError,
  solverPolicyArtifactStatus,
} from '../gto/SolverPolicyArtifactLoader.js';
import {
  assertCompleteGtoChartCorpus,
  CANONICAL_GTO_CHART_GAME_TYPES,
  CANONICAL_GTO_CHART_VILLAIN_ACTIONS,
} from '../gto/GtoChartCorpus.js';
import { createAdaptiveRefreshLoop, type BootRetryOptions } from './AdaptiveRefreshLoop.js';

const REFRESH_MS = 60 * 60_000;
const RETRY_MS = 30_000;
const MAX_RETRY_MS = 5 * 60_000;

/**
 * The one read of the chart source. The live load and the offline Phase 6C
 * store snapshot (scripts/phase6c-store-snapshot.mjs) both use it, so a
 * snapshot is the exact row set a worker would hydrate.
 *
 * Scoped to the canonical 240-row no-ante Cash/Tournament push/fold lattice
 * (`game_type` IN ('Cash', 'Tournament') AND `villain_action` IN
 * ('fold_to_hero', 'sb_push')) so additional BBA/PKO chart families stored in
 * `memory_charts_gold` (e.g. `Tournament_bba`, `Tournament_6max_pko_bba`) do
 * not trip `assertValidChartPolicyRow` and leave the engine with 0 cached
 * charts.
 */
export async function fetchGtoChartRows(): Promise<GtoChartRow[]> {
  const { data, error } = await supabase
    .from('memory_charts_gold')
    .select(
      'chart_id, game_type, stack_depth, hero_position, villain_action, hand_matrix, created_at'
    )
    .in('game_type', [...CANONICAL_GTO_CHART_GAME_TYPES])
    .in('villain_action', [...CANONICAL_GTO_CHART_VILLAIN_ACTIONS]);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as GtoChartRow[];
  assertCompleteGtoChartCorpus(rows);
  return rows;
}

async function loadGtoChartsAttempt(): Promise<{ ok: boolean; count: number }> {
  try {
    const rows = await fetchGtoChartRows();
    const applied = setGtoCharts(rows);
    console.log(
      `[GtoChartLoader] ${applied} solver charts loaded (${gtoChartCount()} rows, ` +
        `${solverPolicyArtifactStatus().charts.count} canonical policies)`
    );
    return { ok: true, count: applied };
  } catch (err) {
    recordChartPolicyRefreshError(err);
    reportError(err, 'GtoChartLoader.load');
    console.warn(
      `[GtoChartLoader] chart load FAILED - the brain falls back to heuristics (${gtoChartCount()} cached)`
    );
    return { ok: false, count: 0 };
  }
}

const refreshLoop = createAdaptiveRefreshLoop({
  load: loadGtoChartsAttempt,
  refreshMs: REFRESH_MS,
  retryMs: RETRY_MS,
  maxRetryMs: MAX_RETRY_MS,
});

export async function loadGtoCharts(): Promise<number> {
  return (await refreshLoop.runNow()).count;
}

/** First authoritative load of a live decision worker: retried in-budget
 * (AdaptiveRefreshLoop BOOT_RETRY_DELAYS_MS) so one transient read failure
 * cannot leave this worker on a different corpus than its siblings. */
export async function loadGtoChartsForBoot(options?: BootRetryOptions): Promise<number> {
  return (await refreshLoop.runBoot(options)).count;
}

export function startGtoChartLoader(): void {
  refreshLoop.start();
}

export function stopGtoChartLoader(): void {
  refreshLoop.stop();
}
