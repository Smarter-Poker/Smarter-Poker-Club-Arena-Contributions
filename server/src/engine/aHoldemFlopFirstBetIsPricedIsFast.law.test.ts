/**
 * LAW: THE NLH FLOP FIRST-BET PRICE IS CHEAP (PLO-OWNER lead-14 worker NLHFLOP 2026-12-03, holdemFlopFirstBetIsPriced).
 * Where a flop coin-flip site is reached: a few people-table lookups and one 47-card outs count, the brain's own equity,
 * no range read and no equity fill (the cost root of holdemBluffRollIsPriced v1). Measured on real site decisions, the
 * engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts); the limit is never raised.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadHoldemFlopFirstBetNodes,
  holdemFlopFirstBetDecide,
} from './HorseHoldemFlopFirstBetIsPriced.test-support.js';

const RATIO = 3;
const BASE = {};
const ON = { ...BASE, holdemFlopFirstBetIsPriced: true };

describe('LAW: the NLH flop first-bet price is cheap', () => {
  const nodes = loadHoldemFlopFirstBetNodes();
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) holdemFlopFirstBetDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) holdemFlopFirstBetDecide(n, BASE, 1, false, telemetry);
        }
        // the repository's own robust defaults (3 warm-up, 15 timed rounds, median of paired rounds)
      );
      console.info(
        `[holdem flop first bet telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
