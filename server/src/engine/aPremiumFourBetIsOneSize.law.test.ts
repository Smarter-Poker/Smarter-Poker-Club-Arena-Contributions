/**
 * LAW: A PREMIUM 4-BET OVER A 3-BET IS NOT A COIN FLIP (PLO-OWNER lead-15 worker FIND15, 2026-12-05,
 * holdemPremiumFourBetIsOneSize, default OFF; the owner preflop range hold is lifted for it by name, 2026-12-05;
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P30).
 *
 * At the QQ complaint node (hand d4ec1ccd, decision 9: QQ in the big blind facing a 3-bet with a deeper opener behind)
 * today's brain 4-bets or flats by two draws: the preflop strength jitter (V7-strength-jitter) and the 4-bet size draw
 * (PF-4bet-size), which rule 4a priced. With the option the 4-bet is priced and made at the one rule-2 size: the same
 * node takes one action at every stream. Where that size commits (the same hand, every stack at 60bb) every profile
 * 4-bets to exactly 2.3x the 3-bet at every stream; where it does not (the recorded stacks) every profile flats.
 * An acted decision names the option per hand. On costs less than 3x off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import FIXTURE from './horseComplaints/qq-big-blind-four-bet-then-fold-to-the-deeper-opener.fixture.json';

// MECHANISM TEST (2026-12-08): this file pins how the option decides WHEN IT ACTS. Since the per-mode re-grade of
// 2026-12-08 the production table (HorseOptionModeEvidence.ts) refuses the option in the modes whose evidence is not
// met, so here every mode is read as MET. That the production table is obeyed is pinned by
// anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts and aPremiumFourBetOneSizeStaysInItsGradedScope.law.test.ts.
vi.mock('./HorseOptionModeEvidence.js', async (original) => ({
  ...(await original<typeof import('./HorseOptionModeEvidence.js')>()),
  horseOptionActsInMode: () => true,
}));

const ON = { holdemPremiumFourBetIsOneSize: true };
const MIXED_200 = Array.from({ length: 200 }, (_, i) => i + 1);

function node9(behind?: number) {
  const fx = structuredClone(FIXTURE) as any;
  if (behind !== undefined)
    for (const a of fx.actions)
      if (a.publicNode) for (const s of a.publicNode.seats) if (s[6] !== 1) s[1] = behind;
  const f = fx as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === 9)!);
}
const run = (st: ReturnType<typeof node9>, opts: Record<string, unknown>, seeds = MIXED_200) =>
  replayProfiles(st.pn.mode).map((p) => replayAt(st, p, seeds, opts));

describe('LAW: a premium 4-bet over a 3-bet is priced and made at one size (holdemPremiumFourBetIsOneSize)', () => {
  afterEach(() => HorseMind.reset());

  it('the recorded stacks: every profile flats at every one of 200 node-mixed streams, and names the option', () => {
    const on = run(node9(), ON);
    for (const r of on) expect(r.kinds, r.profile).toEqual({ call: 200 });
    // lag's own brain 4-bets here at every stream: the option acted (and named itself) at every one
    expect(on.find((r) => r.profile === 'lag')!.receipts.holdem_premium_four_bet_one_size).toBe(
      200
    );
  }, 300_000);

  it('60bb stacks: every profile 4-bets to exactly 2.3x the 3-bet (7.66bb x 2.3) at every stream', () => {
    for (const r of run(node9(30), ON)) {
      expect(r.kinds, r.profile).toEqual({ raise: 200 });
      expect(new Set(r.sizesBb), r.profile).toEqual(new Set([17.62]));
    }
  }, 300_000);

  it('control: without the option the 4-bet-or-flat and the size depend on the stream', () => {
    const off = run(node9(), {});
    expect(off.some((r) => Object.keys(r.kinds).length > 1)).toBe(true);
    const off60 = run(node9(30), {});
    expect(off60.some((r) => new Set(r.sizesBb).size > 1)).toBe(true);
    for (const r of off) expect(r.receipts.holdem_premium_four_bet_one_size ?? 0).toBe(0);
  }, 300_000);

  it('on costs less than 3x off at the node (measureRelativeCost)', () => {
    const sts = [node9(), node9(30)];
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => {
        for (const st of sts) replayAt(st, p, [1, 2, 3], ON);
      },
      () => {
        for (const st of sts) replayAt(st, p, [1, 2, 3], {});
      }
    );
    console.info(`[premium four-bet one size] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
