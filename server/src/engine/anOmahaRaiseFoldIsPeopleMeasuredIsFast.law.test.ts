/**
 * LAW: THE PEOPLE-MEASURED FOLD TO A RAISE IS CHEAP (PLO-OWNER lead-12 lane value 2026-12-01,
 * omahaRaiseFoldIsPeopleMeasured). One people cell lookup per priced raise size. Measured on real decisions facing a
 * person's wager, the engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadPeopleRaiseFoldNodes,
  peopleRaiseFoldDecide,
} from './HorseOmahaPeopleRaiseFold.test-support.js';

const RATIO = 3;
const BASE = {
  omahaFlopRaiseIsPriced: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaFacingBetEv: true,
};
const ON = { ...BASE, omahaRaiseFoldIsPeopleMeasured: true };

describe('LAW: the people-measured fold to a raise is cheap', () => {
  const nodes = loadPeopleRaiseFoldNodes();
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) peopleRaiseFoldDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) peopleRaiseFoldDecide(n, BASE, 1, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[people raise fold telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
