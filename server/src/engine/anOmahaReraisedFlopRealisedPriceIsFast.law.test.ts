/**
 * LAW: THE RE-RAISED FLOP FOLD AT ITS REALISED PRICE IS BOUNDED IN COST WHERE IT APPLIES (PLO-OWNER lead-13 FLOP3B
 * 2026-12-03, omahaReraisedFlopFoldIsRealisedPrice). Only a FOLD in a re-raised PLO4/PLO5 cash flop pot reaches it,
 * and there it computes one class key (one partial-board evaluation and one straight-out count) and reads one table
 * cell. Measured on the real re-raised-pot flop decisions of its fixture where it applies, the engine's own decide,
 * on against off, telemetry off and on, with src/testing/relativeCost.ts: on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { flopCapDecide } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadReraisedFlopFoldNodes } from './HorseOmahaReraisedFlopFold.test-support.js';

const RATIO = 1.5;
const OPTION = 'omahaReraisedFlopFoldIsRealisedPrice';
const MIN_APPLICABLE = 10;

describe('LAW: the re-raised flop fold at its realised price is bounded in cost where it applies', () => {
  const applicable = loadReraisedFlopFoldNodes().filter((n) => {
    const f = flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }).fired;
    return f.has('omaha_reraised_flop_realised_call') || f.has('omaha_reraised_flop_realised_fold');
  });

  it('the measured states are ones the option actually reads', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`re-raised flop fold, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of applicable)
            flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }, 1, telemetry);
        },
        () => {
          for (const n of applicable) flopCapDecide(n.player, n.gs, { ...n.opts }, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[re-raised flop realised price telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
