/**
 * THE SERVER SHARDS ARE BALANCED BY MEASURED TIME (2026-11-29)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Vitest splits a sharded run by sorting file paths by their SHA-1 and cutting
 * the list into equal COUNTS. Equal counts are not equal work: on main
 * 287742ac2a16 (prequalification run 46282656817) the eight shards each held
 * about 339 files, but their summed test time ran from 637 seconds to 1,825
 * seconds, and the run took as long as its slowest shard: 20 minutes, against
 * 8 for the fastest. Every minute of that is a minute a late commit does not
 * have before the cutover cutoff.
 *
 * This assigns files to shards by their measured duration instead
 * (measuredTestDurations.json, medians of recent prequalification runs):
 * longest first, each to the shard carrying the least so far. A file with no
 * measurement counts as a short one, so a new file is always placed and a
 * stale table only costs balance, never coverage.
 *
 * The assignment is a pure function of the file list and the table, both of
 * which are in the commit, so the eight jobs of one run always agree: every
 * file lands in exactly one shard
 * (tests/unit/serverShardsAreBalancedByMeasuredTime.test.ts).
 *
 * Some shards run named work alone before their sharded run (the retained
 * historical qualification, the loaded census proof, and on pull requests the
 * regression suites of shard 2). The table's `preload` gives each of those
 * shards a head start in the same unit, per workflow, keyed by the shard
 * variable that workflow already sets, so they are handed less of the sharded
 * work and finish with the rest.
 *
 * No test, assertion, timeout or shard count changes. Only which shard a file
 * runs in.
 */

/** The shard variables the two workflows set; the first one present names the preload row. */
export const SHARD_VARIABLES = ['RELEASE_TEST_SHARD', 'SERVER_TEST_SHARD'] as const;

/** The preload row for this process's workflow, or none. Every job of a workflow sets the same variable. */
export function preloadFor(
  text: string,
  env: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, number>> {
  try {
    const table = (JSON.parse(text) as { preload?: Record<string, Record<string, number>> })
      .preload;
    for (const name of SHARD_VARIABLES)
      if (env[name] !== undefined && env[name] !== '') return table?.[name] ?? {};
  } catch {
    // An unreadable table has no preload; the caller has already fallen back.
  }
  return {};
}

/** Charged to every file on top of its tests: importing it is not free (about 1.2 s each, measured). */
export const PER_FILE_OVERHEAD_MS = 1200;
/** A file the table does not name. The median measured file takes 70 ms. */
export const UNMEASURED_FILE_MS = 100;

export type MeasuredDurations = Readonly<Record<string, number>>;

const weight = (path: string, durations: MeasuredDurations): number => {
  const measured = Object.prototype.hasOwnProperty.call(durations, path) ? durations[path] : NaN;
  const ms =
    typeof measured === 'number' && Number.isFinite(measured) && measured >= 0
      ? measured
      : UNMEASURED_FILE_MS;
  return ms + PER_FILE_OVERHEAD_MS;
};

/**
 * Every path's shard (1-based), for `count` shards. Deterministic: the input
 * order does not matter, ties break on the path and then on the lowest shard.
 */
export function assignMeasuredShards(
  paths: readonly string[],
  count: number,
  durations: MeasuredDurations,
  preload: Readonly<Record<string, number>> = {}
): Map<string, number> {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('shard count must be positive');
  const unique = [...new Set(paths)];
  if (unique.length !== paths.length) throw new Error('a test file was listed twice');
  const ordered = unique
    .map((path) => ({ path, weight: weight(path, durations) }))
    .sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // A shard that runs by-name work before its sharded run starts that much fuller.
  const load = new Array<number>(count).fill(0);
  for (const [shard, ms] of Object.entries(preload)) {
    const index = Number(shard);
    if (!Number.isSafeInteger(index) || index < 1 || index > count) continue;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) load[index - 1] = ms;
  }
  const assigned = new Map<string, number>();
  for (const file of ordered) {
    let lightest = 0;
    for (let shard = 1; shard < count; shard++) if (load[shard] < load[lightest]) lightest = shard;
    load[lightest] += file.weight;
    assigned.set(file.path, lightest + 1);
  }
  return assigned;
}

/**
 * THE LONGEST FILES START FIRST (2026-11-29, the first balanced run).
 *
 * Prequalification run 46313725868 was the first with balanced shards. Seven
 * shards finished in 555 to 931 seconds; shard 1 took 1,169. Its work was not
 * larger. One file in it runs a single 445-second test
 * (HorseV54RiverBluffPlo6Evaluation.test.ts), Vitest starts files in order of
 * file size when it has no cache, and that file was started near the end: the
 * shard waited 445 seconds for it after everything else was done.
 *
 * A shard cannot finish before its longest file does, so that file must be
 * the first to start. This orders a run's files by measured duration, longest
 * first. Unmeasured files keep a stable order after the measured ones.
 */
export function longestFirst(paths: readonly string[], durations: MeasuredDurations): string[] {
  return [...paths].sort(
    (a, b) => weight(b, durations) - weight(a, durations) || (a < b ? -1 : a > b ? 1 : 0)
  );
}

/** The table as read from disk, or null when it is not a usable table (the caller then keeps Vitest's own split). */
export function parseMeasuredDurations(text: string): MeasuredDurations | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const files = (parsed as { files?: unknown }).files;
  if (files === null || typeof files !== 'object' || Array.isArray(files)) return null;
  const entries = Object.entries(files as Record<string, unknown>);
  if (entries.length === 0) return null;
  for (const [path, ms] of entries)
    if (!path.startsWith('src/') || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0)
      return null;
  return files as MeasuredDurations;
}
