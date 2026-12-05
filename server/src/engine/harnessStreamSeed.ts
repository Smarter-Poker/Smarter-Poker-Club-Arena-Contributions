/**
 * THE ONE SEED OF A MEASURING HARNESS (2026-12-05, docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md
 * "A replay harness seeds the strategy stream through one mixer").
 *
 * The strategy stream (HorseEval.fastRandom) is xorshift32. Started from a small integer it returns a run of
 * near-zero values: seed 1 -> 0.00006, 0.016; 7 -> 0.00044; 42 -> 0.00264; 9 of the 10 COMPLAINT_SEEDS give a
 * first draw under 0.05. The replay harnesses (replayAt, replayAtWithMemory, the memory-ON replay, the flag-off
 * cross-build replay, the option cost table) re-seeded the stream with those raw integers at EVERY node, so every
 * `fastRandom() < p` roll fired and every jitter drew its extreme in every replayed node: an arm that still
 * contains a roll was measured with the roll always on (LAND15 B4, 2026-12-05: PLO5 VPIP ON-OFF +2.38 on seeds
 * 1/7/42 vs +0.43 on mixed seeds). Live decisions were never affected: the worker seeds each decision from a
 * sha256 key through an avalanche (workerRuntime.requestRngSeed), uniform over real decisions.
 *
 * A harness now names the node it replays and the seed index; this returns the stream seed: FNV-1a of the node
 * key, the seed spread by the golden ratio, then the splitmix32/lowbias32 finaliser. The first draw is uniform
 * over nodes and over seeds, and two arms replaying the same node with the same seed index still get the same
 * stream (the comparison stays paired). Pure: no import, so scripts mirror it byte for byte
 * (scripts/ops/horse-decision-crossbuild-replay-lib.mjs harnessStreamSeed; equal on 10,000 inputs by law).
 *
 * Guard: tests/a-measuring-harness-seeds-the-stream-through-one-mixer.law.test.ts (every stream seed in a
 * benchmark, replay or script goes through this; first draws uniform over 10,000 nodes).
 */

/** The seed scheme a replay header records: two replays seeded by different schemes are never compared. */
export const HARNESS_SEED_SCHEME = 'node-mixed-v1';

/** The strategy-stream seed for one replayed node and one seed index. Never 0 (xorshift32's fixed point). */
export function harnessStreamSeed(nodeKey: string, seed: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < nodeKey.length; i++) {
    h ^= nodeKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= Math.imul(seed >>> 0, 0x9e3779b9);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0 || 1;
}

const PINNED_RAW = Symbol.for('horse.harnessStreamSeed.pinnedRawSeeds');

/**
 * A REGRESSION TEST's pinned stream: these seeds reach the stream raw, unmixed, exactly as the tests written before
 * 2026-12-05 were measured. It is not a measurement (raw small seeds fire every roll), so only a `*.test.ts` file
 * may call this (the law's scan refuses it anywhere else). A test that pins the raw stream says so by calling it.
 */
export function pinnedRawSeeds(seeds: readonly number[]): readonly number[] {
  return Object.freeze(Object.assign([...seeds], { [PINNED_RAW]: true }));
}

/** The stream seed a harness uses for one node and one seed index: harnessStreamSeed, or the raw seed when a
 *  regression test pinned the list with pinnedRawSeeds. */
export function harnessStreamSeedFor(
  seeds: readonly number[],
  nodeKey: string,
  seed: number
): number {
  return (seeds as { [PINNED_RAW]?: boolean })[PINNED_RAW] === true
    ? seed >>> 0 || 1
    : harnessStreamSeed(nodeKey, seed);
}
