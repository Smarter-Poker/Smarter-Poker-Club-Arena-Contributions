/**
 * LAW: THE HOLD'EM BLUFF-ROLL PRICE ON PEOPLE IS CHEAP (PLO-OWNER lead-14 worker VALUE-RANDVAL 2026-12-03, holdemBluffRollIsPricedOnPeople). A few table lookups
 * per decision that reaches the flop c-bet roll or the pure-bluff roll.
 * Measured on real bluff-roll-site decisions, the engine's own decide, on against off, telemetry off and on
 * (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadHoldemBluffRollNodes,
  holdemBluffRollDecide,
} from './HorseHoldemBluffRollIsPricedOnPeople.test-support.js';

const RATIO = 3;
const BASE = {};
const ON = { ...BASE, holdemBluffRollIsPricedOnPeople: true };

describe("LAW: the hold'em bluff-roll price on people is cheap", () => {
  const nodes = loadHoldemBluffRollNodes();
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) holdemBluffRollDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) holdemBluffRollDecide(n, BASE, 1, false, telemetry);
        }
        // the repository's own robust defaults (3 warm-up, 15 timed rounds, median of paired rounds)
      );
      console.info(
        `[holdem bluff roll on people telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
