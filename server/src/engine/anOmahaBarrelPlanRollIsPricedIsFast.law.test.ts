/**
 * LAW: THE PERSONA AND PLAN ROLL YIELD IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-12 lane random 2026-12-01,
 * omahaBarrelPlanRollIsPriced). At a persona or plan site the option adds one scope check and a count of the live seats
 * (the V38 EV engine it hands over to already runs). Measured on the
 * real roll-site decisions, the engine's own decide, on against off, telemetry off and on
 * (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  barrelPlanRollDecide,
  loadBarrelPlanRollNodes,
} from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';

const RATIO = 3;
const BASE = { omahaNoDrawRaiseOutOfPosition: true };
const ON = { ...BASE, omahaBarrelPlanRollIsPriced: true };

describe('LAW: the persona and plan roll yield is cheap where it applies', () => {
  const nodes = loadBarrelPlanRollNodes().filter((n) => !n.tag.startsWith('ctrl_'));
  it('the measured decisions are roll sites', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(60);
  });
  for (const telemetry of [false, true])
    it(`roll-site decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) barrelPlanRollDecide(n, ON, 1, n.plan, false, telemetry);
        },
        () => {
          for (const n of nodes) barrelPlanRollDecide(n, BASE, 1, n.plan, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[barrel plan roll yield telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
