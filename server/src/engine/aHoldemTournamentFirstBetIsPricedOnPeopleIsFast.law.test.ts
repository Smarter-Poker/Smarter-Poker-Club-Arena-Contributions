/**
 * LAW: THE HOLD'EM TOURNAMENT FIRST-BET PRICE IS CHEAP (PLO-OWNER lead-14 worker MTTBET 2026-12-04,
 * holdemTournamentFirstBetIsPricedOnPeople). A few table lookups per heads-up tournament check with nothing to call;
 * the brain's own equity is reused (no range read, no equity fill). Measured on the real tournament nodes of the
 * behaviour law, the engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  holdemTourneyFirstBetDecide,
  loadHoldemTourneyFirstBetNodes,
} from './HorseHoldemTournamentFirstBetIsPricedOnPeople.test-support.js';

const RATIO = 3;
const BASE = {};
const ON = { ...BASE, holdemTournamentFirstBetIsPricedOnPeople: true };

describe("LAW: the hold'em tournament first-bet price is cheap", () => {
  const nodes = loadHoldemTourneyFirstBetNodes();
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) holdemTourneyFirstBetDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) holdemTourneyFirstBetDecide(n, BASE, 1, false, telemetry);
        }
        // the repository's own robust defaults (3 warm-up, 15 timed rounds, median of paired rounds)
      );
      console.info(
        `[holdem tournament first bet telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
