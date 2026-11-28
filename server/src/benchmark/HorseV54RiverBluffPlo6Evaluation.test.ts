/**
 * V54 RIVER BLUFF — PLO6 6,000-PAIR DIVERGENCE (2026-10-24)
 *
 * Split from monolithic server/src/benchmark/HorseV54RiverBluff.test.ts onto
 * Shard 3/8 (the fastest prequalification shard) so the heavy 6,000-pair PLO6
 * matchup no longer compounds with HoldemPersonaReplayVsMainOptionsFalse on
 * Shard 2/8. Zero dropped tests, pairs, seeds, or assertions.
 *
 * Verifies the PLO6 card plays different poker in its two arms at fixed
 * development seed 4242 over the full declared 6,000-pair card.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LEAGUE_MATCHUPS, runMatchup } from './HorseLeague.js';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import { HorseMind } from '../engine/HorseMind.js';
import { V54_BENCHMARK_SEED, V54_BENCHMARK_TIMEOUT_MS } from './HorseV54RiverBluff.test-support.js';

enableBrainTelemetry();

describe(
  'V54 river bluff is measured in every variant',
  { timeout: V54_BENCHMARK_TIMEOUT_MS },
  () => {
    beforeAll(() => {
      enableBrainTelemetry();
      drainFires();
    });
    afterEach(() => {
      HorseMind.reset();
      drainFires();
    });
    afterAll(() => {
      drainFires();
    });

    it('plo6_v54_river_bluff: the two arms do not play identical poker', async () => {
      const pairs = 6000;
      const card = LEAGUE_MATCHUPS.find((m) => m.name === 'plo6_v54_river_bluff')!;
      const r = await runMatchup(card, pairs, V54_BENCHMARK_SEED);
      expect(r.hands).toBe(pairs * 2);
      expect(r.divergentPairs).toBeGreaterThan(0);
      expect(r.inert).toBe(false);
    });
  }
);
