/**
 * LAW: THE RECENT OWN RECORD BOTH WAYS IS CHEAP WHERE IT APPLIES (omahaFacingBetOwnRecordPricesBothWays; lead-15
 * PLO2SIDE design, lead-16 build 2026-12-08). Inside omahaFacingBetEv (PLO4/PLO5 cash, a bettor's heads-up first turn
 * or river wager) the option adds one read of his six turn/river cells, one band, one people-prior share at the band
 * edge and, only where that edge lies beyond the served share, ONE re-run of the served price (worst case: one extra
 * price per covered decision, source-checked below). Measured on the committed real states where the option read the
 * record, with the record that re-runs the most (he turned value-only: every served call is re-run), the engine's own
 * decide, on against off, telemetry off and on (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { readFileSync } from 'node:fs';
import {
  decideOwnBoth,
  OWN_BOTH_BASE,
  OWN_BOTH_ON,
  OWN_BOTH_READ,
  ownBothStates,
  recordCells,
} from './HorseOmahaOwnRecordBothWays.test-support.js';

const RATIO = 3;
const MEASURED_DECISIONS = 40;
const MIN_APPLICABLE = 20;
const FULL = recordCells(200, 0.5, 40, 1);

describe('LAW: the recent own record both ways is cheap where it applies', () => {
  enableBrainTelemetry();
  const applicable = ownBothStates()
    .filter((s) =>
      withDecisionFireScope(() => decideOwnBoth(s, OWN_BOTH_ON, true, FULL)).fired.has(
        OWN_BOTH_READ
      )
    )
    .filter((_, i) => i < MEASURED_DECISIONS);

  it('the measured states are ones the option actually reads', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`a record that re-runs every served call, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const s of applicable) decideOwnBoth(s, OWN_BOTH_ON, telemetry, FULL);
        },
        () => {
          for (const s of applicable) decideOwnBoth(s, OWN_BOTH_BASE, telemetry, FULL);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[own record both ways telemetry ${telemetry}] ${applicable.length} decisions ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);

  it('WORST CASE (source): the option re-runs the served price at most once per decision', () => {
    const src = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const a = src.indexOf(
      '// omahaFacingBetOwnRecordPricesBothWays (default off; HorseOmahaOwnRecordBothWays)'
    );
    // version 2's block (omahaFacingBetOwnRecordPosteriorPrices) follows this one and has its own law
    const b = src.indexOf(
      '// omahaFacingBetOwnRecordPosteriorPrices (default off; HorseOmahaOwnRecordPosterior',
      a
    );
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    const block = src.slice(a, b);
    expect(block.match(/computeInner\(/g)?.length).toBe(1);
    expect(block).not.toMatch(/\b(for|while)\s*\(/);
  });
});
