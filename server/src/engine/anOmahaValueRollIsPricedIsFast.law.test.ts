/**
 * LAW: THE VALUE-ROLL PRICE IS CHEAP (PLO-OWNER lead-13 worker RANDVAL 2026-12-03, omahaValueRollIsPriced). One price
 * per decision that reaches a value-class roll site (the continuing-range pool, the river bins or the raise rows).
 * Measured on real value-roll-site decisions, the engine's own decide, on against off, telemetry off and on
 * (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { loadValueRollNodes, valueRollDecide } from './HorseOmahaValueRollIsPriced.test-support.js';

const RATIO = 3;
const BASE = { omahaPricedInLightning: true };
const ON = { ...BASE, omahaValueRollIsPriced: true };

describe('LAW: the value-roll price is cheap', () => {
  const nodes = loadValueRollNodes();
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) valueRollDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) valueRollDecide(n, BASE, 1, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[value roll price telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
