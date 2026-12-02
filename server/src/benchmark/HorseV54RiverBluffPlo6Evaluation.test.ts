/**
 * V54 RIVER BLUFF — PLO6 6,000-PAIR DIVERGENCE, SLICE 1 OF 3 (2026-10-24; split 2026-12-02)
 *
 * Split into 3 equal 2,000-pair deterministic slices (seeds 4242, 4243, 4244;
 * 6,000 pairs / 12,000 hands total across HorseV54RiverBluffPlo6Evaluation*.test.ts)
 * so no single prequalification shard carries a ~673s single-core floor.
 * Zero dropped tests, pairs, seeds, or assertions.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LEAGUE_MATCHUPS, runMatchup } from './HorseLeague.js';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import { HorseMind } from '../engine/HorseMind.js';
import {
  V54_BENCHMARK_TIMEOUT_MS,
  V54_PLO6_SLICE_PAIRS,
  V54_PLO6_SLICE_SEEDS,
} from './HorseV54RiverBluff.test-support.js';

enableBrainTelemetry();

describe(
  'V54 river bluff is measured in every variant (PLO6 slice 1/3)',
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

    it('plo6_v54_river_bluff (slice 1/3): the two arms do not play identical poker', async () => {
      const pairs = V54_PLO6_SLICE_PAIRS;
      const card = LEAGUE_MATCHUPS.find((m) => m.name === 'plo6_v54_river_bluff')!;
      const r = await runMatchup(card, pairs, V54_PLO6_SLICE_SEEDS[0]);
      expect(r.hands).toBe(pairs * 2);
      expect(r.divergentPairs).toBeGreaterThan(0);
      expect(r.inert).toBe(false);
    });
  }
);
