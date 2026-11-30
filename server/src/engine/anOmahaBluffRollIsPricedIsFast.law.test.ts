/**
 * LAW: THE BLUFF-ROLL YIELD IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-11 lane bluff 2026-11-29,
 * omahaRiverBluffRollIsPriced / omahaFlopTurnBluffRollIsPriced). Where a roll would have been drawn the options add
 * one scope check (and heads-up, one count of the live seats); the priced decision they hand over to already runs.
 * Measured on the real roll-site decisions, the engine's own decide, on against off, telemetry off (the live
 * decision) and on, the way theServerSuiteAssertsNoTightWallClockBound requires (src/testing/relativeCost.ts): on
 * costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { bluffRollDecide, loadBluffRollNodes } from './HorseOmahaBluffRollIsPriced.test-support.js';

const RATIO = 3;
const BASE = {
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
  omahaMultiwayRiverBluffIsPricedOnBlockers: true,
  omahaCardImpact: true,
};
const ON = {
  ...BASE,
  omahaRiverBluffRollIsPriced: true,
  omahaFlopTurnBluffRollIsPriced: true,
  omahaRiverBluffIsPricedOnPeopleFolds: true,
};

describe('LAW: the bluff-roll yield is cheap where it applies', () => {
  const nodes = loadBluffRollNodes()
    .filter((n) => /_roll$|_probe$/.test(n.tag))
    .slice(0, 60);
  it('the measured decisions are roll sites', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(40);
  });
  for (const telemetry of [false, true])
    it(`roll-site decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) bluffRollDecide(n, ON, 1, telemetry);
        },
        () => {
          for (const n of nodes) bluffRollDecide(n, BASE, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[bluff roll yield telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
