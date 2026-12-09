/**
 * LAW: HIS LAST SHOWN BETS' POSTERIOR IS CHEAP WHERE IT APPLIES (omahaFacingBetOwnRecordPosteriorPrices; version 2 of
 * the own record both ways, lead-16 regime-v2 2026-12-08). Inside omahaFacingBetEv (PLO4/PLO5 cash, a bettor's
 * heads-up first turn or river wager) the option adds one read of his six turn/river cells and his ring (at most 40
 * bets), two fixed-step Gamma quantiles, one people-prior share at the edge and, only where that edge lies past 1 on
 * the served side and beyond the served share, ONE re-run of the served price (worst case: one extra price per
 * covered decision, source-checked below). Measured on the committed real states where the option read the record,
 * with the record that re-runs the most (he turned value-only: every served call is re-run), the engine's own
 * decide, on against off, telemetry off and on (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { OWN_POSTERIOR_QUANTILE_STEPS } from './HorseOmahaOwnRecordPosterior.js';
import { OMAHA_OWN_SHOWN_RING } from './HorseOmahaBetRead.js';
import {
  decideOwnPost,
  OWN_POST_BASE,
  OWN_POST_ON,
  OWN_POST_READ,
  ownPostStates,
  postRecord,
} from './HorseOmahaOwnRecordPosterior.test-support.js';

const RATIO = 3;
const MEASURED_DECISIONS = 40;
const MIN_APPLICABLE = 20;
const FULL = postRecord(200, 0.5, 40, 1);

describe("LAW: his last shown bets' posterior is cheap where it applies", () => {
  enableBrainTelemetry();
  const applicable = ownPostStates()
    .filter((s) =>
      withDecisionFireScope(() => decideOwnPost(s, OWN_POST_ON, true, FULL)).fired.has(
        OWN_POST_READ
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
          for (const s of applicable) decideOwnPost(s, OWN_POST_ON, telemetry, FULL);
        },
        () => {
          for (const s of applicable) decideOwnPost(s, OWN_POST_BASE, telemetry, FULL);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[own record posterior telemetry ${telemetry}] ${applicable.length} decisions ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);

  it('WORST CASE (source): one re-run of the served price per decision, bounded ring and quantile work', () => {
    const src = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const a = src.indexOf(
      '// omahaFacingBetOwnRecordPosteriorPrices (default off; HorseOmahaOwnRecordPosterior'
    );
    const b = src.indexOf('omahaFacingBetEvCountMemo = {', a);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    const block = src.slice(a, b);
    expect(block.match(/computeInner\(/g)?.length).toBe(1);
    expect(block).not.toMatch(/\b(for|while)\s*\(/);
    expect(OMAHA_OWN_SHOWN_RING).toBeLessThanOrEqual(40);
    expect(OWN_POSTERIOR_QUANTILE_STEPS).toBeLessThanOrEqual(60);
  });
});
