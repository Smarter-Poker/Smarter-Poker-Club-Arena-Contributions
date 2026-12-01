/**
 * LAW: THE RE-RAISED FLOP FOLD PRICE IS BOUNDED IN COST WHERE IT APPLIES (PLO-OWNER lead-12 2026-12-01,
 * omahaReraisedFlopFoldIsPriced). Only a FOLD in a re-raised PLO4/PLO5 cash flop pot reaches it, and there it runs one
 * flop facing-bet verdict (sampled runouts against the bettor's range). This law measures that cost on the real
 * re-raised-pot flop decisions of its fixture where the option prices the fold, the engine's own decide, on against
 * off, telemetry off (the live decision) and on, the way theServerSuiteAssertsNoTightWallClockBound requires
 * (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { omahaFlopEvCountsResetCache } from './HorseOmahaFlopFacingBetEv.js';
import { flopCapDecide } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadReraisedFlopFoldNodes } from './HorseOmahaReraisedFlopFold.test-support.js';

const RATIO = 3;
const OPTION = 'omahaReraisedFlopFoldIsPriced';
const MEASURED_DECISIONS = 30;
const MIN_APPLICABLE = 10;

describe('LAW: the re-raised flop fold price is bounded in cost where it applies', () => {
  const applicable = loadReraisedFlopFoldNodes()
    .filter((n) => {
      const f = flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }).fired;
      return (
        f.has('omaha_reraised_flop_fold_priced_call') ||
        f.has('omaha_reraised_flop_fold_priced_fold')
      );
    })
    .slice(0, MEASURED_DECISIONS);

  it('the measured states are ones the option actually prices', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`re-raised flop fold, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of applicable) {
            omahaFlopEvCountsResetCache();
            flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }, 1, telemetry);
          }
        },
        () => {
          for (const n of applicable) {
            omahaFlopEvCountsResetCache();
            flopCapDecide(n.player, n.gs, { ...n.opts }, 1, telemetry);
          }
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[re-raised flop fold price telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
