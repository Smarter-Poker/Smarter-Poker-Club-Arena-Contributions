/**
 * Shared constants and helpers for the V54 river bluff league benchmark suites.
 *
 * Split across sibling Vitest files on fast shards (zero dropped assertions):
 *  - HorseV54RiverBluffLeagueGates.test.ts: standing-card registration + all
 *    four 40-pair telemetry gate reachability checks.
 *  - HorseV54RiverBluffNlhCard.test.ts: 6,000-pair Hold'em non-inertness
 *    benchmark at seed 4242.
 *  - HorseV54RiverBluffPlo6Evaluation.test.ts (Slice 1/3, seed 4242, 2,000 pairs),
 *    HorseV54RiverBluffPlo6EvaluationSlice2.test.ts (Slice 2/3, seed 4243, 2,000 pairs),
 *    HorseV54RiverBluffPlo6EvaluationSlice3.test.ts (Slice 3/3, seed 4244, 2,000 pairs):
 *    full 6,000-pair PLO6 non-inertness benchmark split cleanly across 3 equal
 *    2,000-pair deterministic slices so no single shard carries a 672s single-core floor.
 */
export const V54_CARDS: ReadonlyArray<readonly [string, string | undefined]> = [
  ['v54_river_bluff', undefined],
  ['plo4_v54_river_bluff', 'plo4'],
  ['plo5_v54_river_bluff', 'plo5'],
  ['plo6_v54_river_bluff', 'plo6'],
];

export const V54_BENCHMARK_SEED = 4242;
export const V54_PLO6_SLICE_PAIRS = 2000;
export const V54_PLO6_SLICE_SEEDS = [
  V54_BENCHMARK_SEED,
  V54_BENCHMARK_SEED + 1,
  V54_BENCHMARK_SEED + 2,
] as const;

// The PLO6 card plays 6,000 paired hands. Measured 2026-11-01: about 700 s
// on a hosted CI runner and 1,017 s on a two-core agent box (main, alone), so
// a 900 s budget refused the pre-push gate on every engine change there. The
// assertions are unchanged; only the wall-clock budget has headroom now.
export const V54_BENCHMARK_TIMEOUT_MS = 2_400_000;
