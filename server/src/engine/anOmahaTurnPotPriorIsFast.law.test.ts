/**
 * LAW: THE RE-RAISED POT TURN CELL IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-12 worker RR-TURN 2026-12-01,
 * omahaTurnBetPriorIsPotTypeSplit). Inside omahaFacingBetEv (PLO4/PLO5 cash, a turn bet in a re-raised pot) the option
 * adds one scan of the preflop and flop actions (the pot type and the line), one cell and one record read, and one more
 * exact count only where the served verdict folds. This law measures that cost on real re-raised turn decisions where
 * the option applied (omaha_turn_pot_prior_read fired), the engine's own decide, on against off, telemetry off (the live
 * decision) and on. Measured the way theServerSuiteAssertsNoTightWallClockBound requires (src/testing/relativeCost.ts):
 * on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadTurnPotNodes,
  TURN_POT_BASE,
  TURN_POT_ON,
  turnPotDecide,
} from './HorseOmahaTurnPotPrior.test-support.js';

const RATIO = 3;
const MIN_APPLICABLE = 12;

describe('LAW: the re-raised pot turn cell is cheap where it applies', () => {
  const applicable = loadTurnPotNodes().filter(
    (n) => n.tag !== 'sr' && turnPotDecide(n, TURN_POT_ON).fired.has('omaha_turn_pot_prior_read')
  );

  it('the measured states are ones the option actually applies to', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`re-raised pot turn bet, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of applicable) turnPotDecide(n, TURN_POT_ON, false, 1, telemetry);
        },
        () => {
          for (const n of applicable) turnPotDecide(n, TURN_POT_BASE, false, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[re-raised pot turn cell telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
