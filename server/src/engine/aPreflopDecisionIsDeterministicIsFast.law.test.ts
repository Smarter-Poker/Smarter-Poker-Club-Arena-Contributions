/**
 * LAW: NO PREFLOP COIN FLIPS IS CHEAP (PLO-OWNER lead-14 lane PREFLOPROLL 2026-12-04, preflopDecisionIsDeterministic).
 * The option adds one node hash, a stream save / seed / restore and the replaced draws (a class quantile lookup at
 * most) to a preflop decision that already runs. Measured on the real preflop decisions, the engine's own decide, on
 * against off, telemetry off and on (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadPreflopDeterministicNodes,
  preflopDeterministicDecide,
} from './HorsePreflopDecisionIsDeterministic.test-support.js';

const RATIO = 3;
const ON = { preflopDecisionIsDeterministic: true };

describe('LAW: no preflop coin flips is cheap', () => {
  const nodes = loadPreflopDeterministicNodes();
  it('the measured decisions are preflop draw sites', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(240);
  });
  for (const telemetry of [false, true])
    it(`preflop decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) preflopDeterministicDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) preflopDeterministicDecide(n, {}, 1, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[preflop deterministic telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
