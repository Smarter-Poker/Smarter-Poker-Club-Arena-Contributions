/**
 * LAW: INSIDE THE PEOPLE-PRICED RIVER FOLD, THE CALL'S MARGIN IS THE ERROR OF THE PRICE'S MEAN
 * (holdemRiverFacingBetMarginIsPeopleMeanError; default OFF, read `=== true`; PLO-OWNER lead-11 2026-11-29;
 * docs/horse-option-authority.d/holdemRiverFacingBetMarginIsPeopleMeanError.md).
 *
 *  1. THE MARGIN: holdemRiverFacingBetPriorIsPeopleMeasured calls only when the call's value clears one standard error
 *     of the not-top share. Shipped, that error counts K_eff ~ 7 pseudo-bets for a bettor never shown: the spread
 *     BETWEEN bettors. The value is linear in his shares, so which bettor he is averages out of the expected value;
 *     with this option the error is that of the MEAN: people's measured cell (people.n bets) carried through his own
 *     shown bets, n = people.n x ((K_own + his bets) / K_own)^2. It is never a wider margin than the shipped one.
 *  2. REAL RECORDED NODES (NLH cash, a PERSON's heads-up river first bet; the deciding Horse's own cards only): with the
 *     river prior on the brain folds and the fold stands; with this option too, the fold becomes a call on every seed
 *     with its receipt where the call clears the error of the mean, and stays a fold where it does not. With the
 *     river prior off this option changes nothing (inert alone); a truthy non-boolean is off.
 *  3. Only fold -> call: shares, scope, regions and the record are the river prior's; nothing else is read.
 *  4. COST: a bounded multiple of the same decision without it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HOLDEM_FACING_BET_OWN_PRIOR_BETS,
  holdemFacingBetMeanErrorShares,
  holdemFacingBetOwnShares,
  holdemFacingBetPeopleShares,
} from './HorseHoldemFacingBetPeoplePrior.js';
import { holdemBetReadNewStore, holdemBetReadUseStore } from './HorseHoldemBetRead.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import { restoreFastRandom, saveFastRandom } from './HorseEval.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'holdemRiverFacingBetMarginIsPeopleMeanError';
const RIVER = 'holdemRiverFacingBetPriorIsPeopleMeasured';
const RATIO_DECISION = 16;
interface FixNode {
  hand: ExtractedHand;
  ord: number;
  street: string;
  option: string;
  expect: 'mean_error_call' | 'stands';
}
const FIX = JSON.parse(
  readFileSync(
    new URL('./HorseHoldemRiverFacingBetMarginIsPeopleMeanError.fixture.json', import.meta.url),
    'utf8'
  )
) as { nodes: FixNode[]; productionOpts: Record<string, unknown> };
const PROD = { ...FIX.productionOpts, [RIVER]: true, mind: true, observeMind: false };
const prof = replayProfiles('cash')[0];
const SEEDS = [1, 7, 42];
const CALL = 'holdem_river_people_prior_call';
const STANDS = 'holdem_river_people_prior_fold_stands';
const MEAN = 'holdem_river_people_prior_mean_error_call';
const stateOf = (n: FixNode) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);
const adds = FIX.nodes.filter((n) => n.expect === 'mean_error_call');
const stays = FIX.nodes.filter((n) => n.expect === 'stands');

describe("the margin: the error of the price's mean", () => {
  it("a stranger is priced on the error of people's cell, never a wider margin than the river prior's own", () => {
    const k = HOLDEM_FACING_BET_OWN_PRIOR_BETS;
    for (const ratio of [0.3, 0.55, 0.8, 1.0, 1.5])
      for (const line of ['b', 'c', 'x'] as const)
        for (const pot of ['limped', 'single', 'reraised', null] as const)
          for (const his of [null, [0, 0, 0, 0, 0, 1], [3, 1, 0, 0, 2, 4], [12, 6, 6, 2, 2, 12]]) {
            const own = holdemFacingBetOwnShares(ratio, line, pot, his);
            const mean = holdemFacingBetMeanErrorShares(ratio, line, pot, own);
            const people = holdemFacingBetPeopleShares(ratio, line, pot);
            // the same shares: only the bets behind their error change
            expect(mean.share).toEqual(own.share);
            const m = own.shown;
            expect(mean.n).toBeCloseTo(people.n * ((k + m) / k) ** 2, 9);
            expect(mean.n).toBeGreaterThanOrEqual(own.n);
            if (m === 0) expect(mean.n).toBe(people.n);
          }
  });
});

describe('real recorded river nodes against people: only fold -> call, only with the river prior on', () => {
  it("the fixture is real: NLH cash river nodes, each hand copy carrying only the deciding Horse's cards", () => {
    expect(adds.length).toBeGreaterThanOrEqual(4);
    expect(stays.length).toBeGreaterThanOrEqual(2);
    for (const n of FIX.nodes) {
      expect(n.street).toBe('river');
      const hole = (n.hand as unknown as { horseHoleCards: Record<string, unknown> })
        .horseHoleCards;
      expect(Object.keys(hole)).toHaveLength(1);
      const me = n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction & {
        userId: string;
      };
      expect(Object.keys(hole)[0]).toBe(me.userId);
    }
  });

  for (const [i, n] of FIX.nodes.entries()) {
    it(`node ${i + 1} (${n.expect})`, () => {
      const rng = saveFastRandom();
      const before = holdemBetReadUseStore(holdemBetReadNewStore());
      try {
        const st = stateOf(n);
        const base = replayAt(st, prof, SEEDS, PROD);
        expect(base.kinds, 'the river prior alone').toEqual({ fold: SEEDS.length });
        expect(base.receipts[STANDS]).toBe(SEEDS.length);
        const on = replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true });
        if (n.expect === 'mean_error_call') {
          expect(on.kinds).toEqual({ call: SEEDS.length });
          expect(on.receipts[MEAN]).toBe(SEEDS.length);
          expect(on.receipts[CALL]).toBe(SEEDS.length);
          expect(on.receipts[STANDS] ?? 0).toBe(0);
        } else {
          expect(on.kinds).toEqual({ fold: SEEDS.length });
          expect(on.receipts[STANDS]).toBe(SEEDS.length);
          expect(on.receipts[MEAN] ?? 0).toBe(0);
        }
        // inert alone: the river prior off, nothing is priced
        const alone = replayAt(st, prof, SEEDS, { ...PROD, [RIVER]: false, [OPTION]: true });
        expect(alone.kinds).toEqual({ fold: SEEDS.length });
        expect(alone.receipts[MEAN] ?? 0).toBe(0);
        // a truthy non-boolean is off
        const truthy = replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: 1 as unknown as boolean });
        expect(truthy.kinds).toEqual({ fold: SEEDS.length });
      } finally {
        holdemBetReadUseStore(before);
        restoreFastRandom(rng);
      }
    });
  }

  it("the hook only ever turns the river prior's fold into a call", () => {
    const logic = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const at = logic.indexOf('private static holdemRiverFacingBetOnPeople(');
    const body = logic.slice(at, logic.indexOf('\n  /**', at));
    expect(body).toMatch(
      /if \(!price\.call && opts\.holdemRiverFacingBetMarginIsPeopleMeanError === true\)/
    );
    expect(body).toMatch(
      /holdemFacingBetMeanErrorShares\(\s*ratio,\s*line,\s*holdemFacingBetPotOf\(gs\.actionHistory\),\s*shares\s*\)/
    );
    expect(body).toMatch(
      /if \(opts\.holdemRiverFacingBetPriorIsPeopleMeasured !== true\) return decision;/
    );
  });
});

describe('LAW: the mean-error margin is cheap where it applies', () => {
  it('an applicable decision with the option on costs a bounded multiple of the river prior alone', () => {
    const spots = FIX.nodes.map((n) => stateOf(n));
    const costSeeds = [1, 7];
    const cost = measureRelativeCost(
      () => {
        for (const st of spots) replayAt(st, prof, costSeeds, { ...PROD, [OPTION]: true });
      },
      () => {
        for (const st of spots) replayAt(st, prof, costSeeds, PROD);
      },
      { warmupRounds: 1, rounds: 5 }
    );
    const n = spots.length * costSeeds.length;
    console.info(
      `[holdem river mean-error margin] on ${(cost.subjectMs / n).toFixed(2)} ms, off ${(cost.referenceMs / n).toFixed(2)} ms ` +
        `per decision over ${n} decisions, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO_DECISION}, fastest of ${cost.rounds})`
    );
    expect(cost.ratio).toBeLessThan(RATIO_DECISION);
  }, 300_000);
});
