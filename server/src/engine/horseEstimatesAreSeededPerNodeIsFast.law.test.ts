/**
 * LAW: SEEDED ESTIMATES ARE CHEAP (PLO-OWNER lead-14 lane MCSEED 2026-12-04, horseEstimatesAreSeededPerNode).
 * The option adds one node hash per postflop decision and, per estimate, one hash of the call's inputs and a stream
 * save / seed / restore; the samples are the same in number. Measured on the real postflop decisions of the law's
 * fixture, the engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts): on costs at
 * most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadSeededEstimateNodes,
  seededEstimateDecide,
  seededEstimateLiveOpts,
} from './HorseEstimatesAreSeededPerNode.test-support.js';

const RATIO = 3;
const ON = { horseEstimatesAreSeededPerNode: true };

describe('LAW: seeded estimates are cheap', () => {
  const nodes = loadSeededEstimateNodes();
  const live = seededEstimateLiveOpts();
  it('the measured decisions are postflop estimate sites', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(400);
  });
  for (const telemetry of [false, true])
    it(`postflop decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) seededEstimateDecide(n, { ...live, ...ON }, 1, telemetry);
        },
        () => {
          for (const n of nodes) seededEstimateDecide(n, live, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[seeded estimates telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 600_000);
});
