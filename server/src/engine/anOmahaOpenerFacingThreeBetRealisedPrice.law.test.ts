/**
 * LAW: omahaOpenerFacingThreeBetRealisedPrice (default OFF; PLO-OWNER lead-13 worker PREFLOP 2026-12-02;
 * HorseOmahaOpenerThreeBetRealisedPrice.ts and its measured table HorseOmahaOpenerThreeBetRealisedPrice.data.ts).
 *
 * THE TABLE (the guard against a constant fitted on too few hands, the cause of the stale V53 realization): every level
 * and cell carries n, mean and SE; every weight is recomputed here as tau^2 / (tau^2 + SE^2) with tau^2 the method-of-
 * moments variance stored beside it, every posterior from those weights; a cell under 2 hands may not exist; a branch
 * prices a node only inside its own observed equity range (lead-13 selection-bias ruling), else the anchor alone.
 *
 * THE NODES: 27 REAL recorded PLO4/PLO5 cash decisions (HorseOmahaOpenerThreeBetRealisedPrice.realHands.fixture.json:
 * public actions and ONLY the deciding Horse's own cards, no user id, no hand id): a Horse opened and faces one 3-bet
 * from a person, heads-up or with others in or behind. 9 are the aces folded out of position (cause 2 of
 * l12-preflop/PREFLOP-CAUSES.md), 6 out-of-position folds of top-15% hands, 8 PLO5 in position, 4 PLO4. Every decision
 * runs through HorseLogic.decide with the production switch snapshot, fast look and second look (deepEquity 6), table
 * and Lightning.
 *  - unset / false: byte-identical to no option at all;
 *  - on: the final answer is the module's priced choice on every node in scope (one verdict receipt, the action kind
 *    equal to it); fewer of the 9 aces nodes fold than with the option off; out of position the call is admitted;
 *  - the option is not bypassed: at least the pinned count of nodes change, every change fires the receipt, and the
 *    measured residual itself moves answers (the same nodes priced with an empty table differ);
 *  - every changed decision passes the worker receipt validator;
 *  - cost: relative to the option off, inside the lane's ratio.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import { freshExploitCounters, type ExploitCounters } from './HorseOpponentExploit.js';
import { seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  horseNodes,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { withoutMeasurements } from './HorseDeclaredWork.test-support.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { omahaPreflopReraiseDefenceSpot } from './HorseOmahaPreflopReraiseDefenceRule.js';
import {
  omahaOpenerFacingThreeBetRealisedPrice,
  openerThreeBetCellKey,
  openerThreeBetResidual,
} from './HorseOmahaOpenerThreeBetRealisedPrice.js';
import {
  OPENER_THREE_BET_CELLS,
  OPENER_THREE_BET_LEVELS,
  OPENER_THREE_BET_TAU2,
  OPENER_THREE_BET_TAU_L2,
} from './HorseOmahaOpenerThreeBetRealisedPrice.data.js';
import FIXTURE from './HorseOmahaOpenerThreeBetRealisedPrice.realHands.fixture.json';

type Node = ComplaintFixture & { ord: number; recorded: string; tag: string };
const NODES = FIXTURE as unknown as Node[];
const P = 'omahaOpenerFacingThreeBetRealisedPrice';
const PROFILE = replayProfiles('cash').find((p) => p.live)!;
const bytes = (d: unknown) =>
  JSON.stringify(withoutMeasurements(d), (k, v) => (k === 'thinkTime' ? 0 : v));
const kind = (a: string) =>
  a === 'fold' ? 'fold' : a === 'call' || a === 'check' ? 'call' : 'raise';
let BASE: Record<string, unknown> = {};

beforeAll(async () => {
  BASE = await productionDecideOpts();
  delete BASE[P];
});
afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

/**
 * The 3-bettor read as production holds it for the measured wide 3-bettor of the sample (40 hands of weight: VPIP 0.79,
 * PFR 0.76, 3-bet 57% of 3-bet chances, fold to a 3-bet 4%; WooWoo's public 96-hour line, l12-woo96 CAUSES.md
 * appendix), on the anonymised seat of the last raiser: the read that sent the recorded decisions down the V38 maniac
 * price. Nothing is keyed to an account: the seat id is the fixture's.
 */
function setWideThreeBettor(n: Node): void {
  HorseMind.reset();
  let seat = -1;
  for (const a of n.actions) {
    if (a.ord >= n.ord || a.stage !== 'preflop') continue;
    if (a.action === 'raise' || a.action === 'bet' || a.action === 'all_in') seat = a.seat;
  }
  const c: ExploitCounters = freshExploitCounters();
  c.hands = 40;
  c.vpip = 31.6;
  c.pfr = 30.4;
  c.rfiOpp = 20;
  c.rfi = 15.8;
  c.threeBetOpp = 15;
  c.threeBet = 8.55;
  c.foldTo3BetOpp = 8;
  c.foldTo3Bet = 0.32;
  const map = (HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> })
    .exploitCounters;
  for (const size of [2, 4, 6]) map.set(`${readScopeOf(n.variant, size)}|p${seat}`, c);
}

function decide(
  n: Node,
  opts: Record<string, unknown>,
  look: 'fast' | 'deep',
  lightning: boolean,
  seed = 1
) {
  const node = horseNodes(n).find((x) => x.ord === n.ord)!;
  const st = stateAt(n, node);
  const gs = lightning ? { ...st.gs, publicMemoryDomain: { speed: 'lightning' } } : st.gs;
  setWideThreeBettor(n);
  drainFires();
  seedFastRandom(seed);
  const d = HorseLogic.decide(st.hero, gs as never, PROFILE.style, PROFILE.mods, {
    telemetry: true,
    observeMind: false,
    ...BASE,
    ...(look === 'deep' ? { deepEquity: 6 } : {}),
    ...opts,
  } as never);
  return { d, hero: st.hero, gs, fires: drainFires().map((f) => f.feature) };
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-4 * Math.max(1, Math.abs(b));
const wOf = (t2: number, se: number) => (t2 + se * se > 0 ? t2 / (t2 + se * se) : 0);

describe('LAW: the measured table of the opener facing a 3-bet recomputes from its own n, mean and SE', () => {
  it('every level weight is tau_L^2 / (tau_L^2 + SE^2) of its game and its posterior is w x mean (shrunk to 0)', () => {
    const keys = Object.keys(OPENER_THREE_BET_LEVELS);
    expect(keys.length).toBeGreaterThanOrEqual(8);
    for (const k of keys) {
      const l = OPENER_THREE_BET_LEVELS[k]!;
      const g = k.split('|')[0]!;
      expect(l.n).toBeGreaterThanOrEqual(2);
      expect(l.se).toBeGreaterThan(0);
      expect(close(l.w, wOf(OPENER_THREE_BET_TAU_L2[g]!, l.se))).toBe(true);
      expect(close(l.post, l.w * l.mean)).toBe(true);
    }
    // tau_L^2 is the method-of-moments estimate of the game's levels (mean square minus mean SE^2, floored at 0)
    for (const g of Object.keys(OPENER_THREE_BET_TAU_L2)) {
      const ls = keys.filter((k) => k.startsWith(`${g}|`)).map((k) => OPENER_THREE_BET_LEVELS[k]!);
      const mom =
        ls.reduce((s, l) => s + l.mean * l.mean, 0) / ls.length -
        ls.reduce((s, l) => s + l.se * l.se, 0) / ls.length;
      expect(close(OPENER_THREE_BET_TAU_L2[g]!, Math.max(0, mom))).toBe(true);
    }
  });

  it('every cell has n >= 2, an observed equity range, w = tau^2 / (tau^2 + SE^2) and shrinks to its own level', () => {
    const keys = Object.keys(OPENER_THREE_BET_CELLS);
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      const c = OPENER_THREE_BET_CELLS[k]!;
      const [g, side, branch] = k.split('|');
      const level = OPENER_THREE_BET_LEVELS[`${g}|${side}|${branch}`]!;
      expect(level).toBeDefined();
      expect(c.n).toBeGreaterThanOrEqual(2);
      expect(c.eqMin).toBeLessThanOrEqual(c.eqMax);
      expect(close(c.w, wOf(OPENER_THREE_BET_TAU2[`${g}|${branch}`]!, c.se))).toBe(true);
      expect(close(c.post, level.post + c.w * (c.mean - level.post))).toBe(true);
    }
  });

  it('a branch prices a node only inside its own observations: else the residual is 0 (the anchor), never the level', () => {
    const k = Object.keys(OPENER_THREE_BET_CELLS).find(
      (x) => OPENER_THREE_BET_CELLS[x]!.post !== 0
    )!;
    const c = OPENER_THREE_BET_CELLS[k]!;
    expect(openerThreeBetResidual(OPENER_THREE_BET_CELLS, k, c.eqMin)).toEqual({
      rho: c.post,
      supported: true,
    });
    expect(openerThreeBetResidual(OPENER_THREE_BET_CELLS, k, c.eqMin - 1e-6).rho).toBe(0);
    expect(openerThreeBetResidual(OPENER_THREE_BET_CELLS, k, c.eqMax + 1e-6).rho).toBe(0);
    expect(openerThreeBetResidual(OPENER_THREE_BET_CELLS, 'plo5|oop|call|hu|8|2', 0.42).rho).toBe(
      0
    );
    // a cell of ONE hand, however large its mean, moves nothing
    const one = { [k]: { ...c, n: 1, post: 9 } };
    expect(openerThreeBetResidual(one, k, c.eqMin).rho).toBe(0);
    expect(openerThreeBetCellKey('PLO5', false, 'call', true, 0.531, 7.9)).toBe(
      'plo5|oop|call|mw|10|0'
    );
    expect(openerThreeBetCellKey('plo5', true, 'raise', false, 0.2, 25)).toBe(
      'plo5|ip|raise|hu|8|2'
    );
    expect(openerThreeBetCellKey('plo5', true, 'raise', false, 0.9, 8)).toBe(
      'plo5|ip|raise|hu|12|1'
    );
  });
});

describe('LAW: the opener facing a 3-bet is priced on realised chips of its matched class (real nodes)', () => {
  enableBrainTelemetry();

  it('the fixture is real and anonymised: 27 opener-vs-3-bet nodes, the deciding Horse cards only', () => {
    expect(NODES.length).toBe(27);
    for (const n of NODES) {
      expect(Object.keys(n.hole)).toHaveLength(1);
      expect(JSON.stringify(n)).not.toMatch(/user_?id|handId/i);
      expect(['plo4', 'plo5']).toContain(n.variant);
    }
  });

  for (const look of ['fast', 'deep'] as const)
    for (const lightning of [false, true])
      it(`off is byte-identical; on plays the priced choice (${look} look, ${lightning ? 'Lightning' : 'tables'})`, () => {
        let changed = 0;
        let aaFolds = 0;
        let aaFoldsOff = 0;
        let oopCalls = 0;
        let acesOwned = 0;
        let residualMoves = 0;
        for (const n of NODES) {
          const off = decide(n, {}, look, lightning);
          expect(bytes(decide(n, { [P]: false }, look, lightning).d)).toBe(bytes(off.d));
          const on = decide(n, { [P]: true }, look, lightning);
          // ONE OWNER PER CELL: where an aces option answered the node, it stands and this option stays silent.
          if (off.fires.some((f) => f.startsWith('omaha_aces_committed_'))) {
            acesOwned++;
            expect(bytes(on.d)).toBe(bytes(off.d));
            expect(on.fires.some((f) => f.startsWith('omaha_opener_three_bet_realised_'))).toBe(
              false
            );
            continue;
          }
          // the option answered (one verdict receipt) and the final answer is that verdict
          const verdicts = on.fires.filter((f) =>
            /^omaha_opener_three_bet_realised_(fold|call|raise)$/.test(f)
          );
          expect(verdicts).toHaveLength(1);
          const chosen = verdicts[0]!.replace('omaha_opener_three_bet_realised_', '');
          expect(kind(on.d.action)).toBe(chosen);
          const inPosition = omahaPreflopReraiseDefenceSpot(on.hero, on.gs as never)!.spot
            .inPosition;
          if (!inPosition && on.d.action === 'call') oopCalls++;
          if (kind(on.d.action) !== kind(off.d.action)) {
            changed++;
            expect(on.fires).toContain('omaha_opener_three_bet_realised_changed');
            expect(
              horseDecisionReceiptRefusal(structuredClone(on.d) as never, n.variant, {
                player: on.hero,
                gameState: on.gs as never,
              })
            ).toBeNull();
          }
          // the measured residual is what prices: the same node with an empty table (the anchor alone)
          const mind = { mind: true };
          setWideThreeBettor(n);
          const withTable = omahaOpenerFacingThreeBetRealisedPrice(
            off.d,
            on.hero,
            on.gs as never,
            mind
          );
          setWideThreeBettor(n);
          const anchorOnly = omahaOpenerFacingThreeBetRealisedPrice(
            off.d,
            on.hero,
            on.gs as never,
            mind,
            {}
          );
          if (withTable && anchorOnly && withTable.chosen !== anchorOnly.chosen) residualMoves++;
          if (n.tag.includes('|AA|')) {
            if (on.d.action === 'fold') aaFolds++;
            if (off.d.action === 'fold') aaFoldsOff++;
          }
        }
        console.info(
          `[opener vs 3-bet realised ${look} ${lightning ? 'lightning' : 'tables'}] changed ${changed} of ${NODES.length}; aces folds off ${aaFoldsOff} / on ${aaFolds} (of 9); OOP calls ${oopCalls}; residual moves ${residualMoves}; aces-option cells ${acesOwned}`
        );
        expect(changed).toBeGreaterThanOrEqual(5);
        expect(residualMoves).toBeGreaterThanOrEqual(1);
        // cause 2: the priced answer folds fewer of the nine recorded out-of-position aces folds than the node did
        expect(aaFolds).toBeLessThan(aaFoldsOff);
        // the out-of-position call is priced like every branch (lead-13 ruling on the measured chips)
        expect(oopCalls).toBeGreaterThan(0);
      }, 600_000);

  it('cost: relative to the option off on the same 27 nodes, inside the lane ratio', () => {
    // The option adds one seeded 400-sample equity estimate (the 3-bettor's range) to a preflop node whose fast look
    // otherwise samples none in most of these spots: about 1.7x on this host (2026-12-01, the lead-12 build of the same spot). Absolute speed is graded apart
    // (>= 500 spots, p95 and max; lane BUILD.md); this ratio only catches a regression of the option's own work.
    const RATIO = 2.5;
    const cost = measureRelativeCost(
      () => {
        for (const n of NODES) decide(n, { [P]: true }, 'fast', false);
      },
      () => {
        for (const n of NODES) decide(n, {}, 'fast', false);
      },
      { warmupRounds: 3, rounds: 15 }
    );
    console.info(`[opener vs 3-bet] cost ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`);
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 600_000);
});
