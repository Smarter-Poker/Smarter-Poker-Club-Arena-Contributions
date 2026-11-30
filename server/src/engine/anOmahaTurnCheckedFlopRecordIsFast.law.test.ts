/**
 * LAW: THE CHECKED-FLOP TURN RECORD IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-11 lane TURN 2026-11-29,
 * omahaTurnCheckedFlopRecordIsLineCell). Inside omahaFacingBetEv (PLO4/PLO5 cash, a heads-up turn bet after a checked
 * flop that the hidden-bets people prior prices) the option adds one scan of the preflop actions (the pot type) and
 * reads one record cell in place of another. This law measures that cost on real turn decisions where the option
 * applied (omaha_turn_checked_flop_record_read fired), the engine's own decide, on against off, telemetry off (the
 * live decision) and on. Measured the way theServerSuiteAssertsNoTightWallClockBound requires
 * (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import {
  decideTurnLine,
  loadTurnLineStates,
} from './HorseOmahaTurnLinePeoplePrior.test-support.js';

const RATIO = 3;
const BASE = { omahaFacingBetPriorIsPeopleMeasured: true, omahaPeoplePriorCountsHiddenBets: true };
const ON = { ...BASE, omahaTurnCheckedFlopRecordIsLineCell: true };
const MEASURED_DECISIONS = 40;
const MIN_APPLICABLE = 20;

describe('LAW: the checked-flop turn record is cheap where it applies', () => {
  enableBrainTelemetry();
  const applicable = loadTurnLineStates()
    .filter((s) =>
      withDecisionFireScope(() => decideTurnLine(s.player, s.gs, false, true, ON)).fired.has(
        'omaha_turn_checked_flop_record_read'
      )
    )
    .filter((_, i) => i < MEASURED_DECISIONS);

  it('the measured states are ones the option actually applies to', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`heads-up checked-flop turn bet, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const s of applicable) decideTurnLine(s.player, s.gs, false, telemetry, ON);
        },
        () => {
          for (const s of applicable) decideTurnLine(s.player, s.gs, false, telemetry, BASE);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[checked-flop turn record telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
