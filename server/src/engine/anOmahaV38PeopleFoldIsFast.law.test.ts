/**
 * LAW: V38'S PEOPLE-MEASURED FOLD MODEL IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-11 lane bluff job B 2026-11-29,
 * omahaFlopTurnBluffIsLinePriced). Per priced bet size it adds three cell lookups and one product. Measured on the
 * real heads-up flop/turn decisions, the engine's own decide, on against off, telemetry off and on, the way
 * theServerSuiteAssertsNoTightWallClockBound requires (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { bluffRollDecide, loadBluffRollNodes } from './HorseOmahaBluffRollIsPriced.test-support.js';

const RATIO = 3;
const BASE = { omahaCardImpact: true };
const ON = { ...BASE, omahaFlopTurnBluffIsLinePriced: true };

describe('LAW: the V38 people-measured fold model is cheap where it applies', () => {
  const nodes = loadBluffRollNodes()
    .filter((n) => n.street !== 'river')
    .filter((n) => bluffRollDecide(n, ON, 1).fired.has('omaha_flop_turn_line_priced'))
    .slice(0, 40);
  it('the measured decisions are ones it prices', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(10);
  });
  for (const telemetry of [false, true])
    it(`heads-up flop/turn, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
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
        `[v38 people fold telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
