/**
 * LAW: THE V7 THIN-VALUE PRICE IS CHEAP (PLO-OWNER lead-12 worker VALUE2 2026-12-01,
 * omahaThinValueBetIsPricedOnContinuingRange). One pool of 160 holdings over 16 runouts per priced decision. Measured
 * on real V7 thin-value decisions, the engine's own decide, on against off, telemetry off and on
 * (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadThinValueNodes,
  thinValueDecide,
} from './HorseOmahaThinValueContinuingRange.test-support.js';

const RATIO = 3;
const BASE = { omahaPricedInLightning: true };
const ON = { ...BASE, omahaThinValueBetIsPricedOnContinuingRange: true };

describe('LAW: the V7 thin-value price is cheap', () => {
  const nodes = loadThinValueNodes();
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) thinValueDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) thinValueDecide(n, BASE, 1, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[thin value price telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
