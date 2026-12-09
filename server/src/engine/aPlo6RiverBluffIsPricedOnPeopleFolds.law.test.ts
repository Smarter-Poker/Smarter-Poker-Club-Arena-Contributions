/**
 * LAW: A PLO6 HEADS-UP RIVER BLUFF IS PRICED, NOT ROLLED OR NEVER MADE (PLO lead-16 worker plo6-bluff, 2026-12-08,
 * plo6RiverBluffIsPricedOnPeopleFolds, default OFF; docs/horse-root-causes.d/plo6-river-bluff-was-never-priced.md).
 *
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully. Horses bluffed 0.2% of 806 shown
 * PLO6 river bets while people fold 64.8-70.0% to Horse river bets of a third of the pot or more; the priced river
 * bluff existed for PLO4/PLO5 only. At the real PLO6 node of hand a7bdb14b (heads-up river, checked to the Horse) the
 * brain checks every stream without the option; with it every stream bets the one priced amount, which is one of the
 * node's candidate amounts. A player whose own record says he rarely folds the river is not bluffed. A dominated
 * people cell (one person over 1/3 or the top three over 2/3) is never read: the PLO5 prior is. PLO5, a facing-bet
 * node and multiway are untouched. Six-card card removal is exact. On costs less than 3x off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  PLO6_RIVER_BLUFF_TABLE_VERSION,
  plo6RiverBluffHist,
  plo6RiverBluffPeopleFold,
  plo6RiverBluffRule,
  plo6RiverBluffSpot,
} from './HorsePlo6RiverBluff.js';
import { omahaCardImpactAmounts } from './HorseOmahaCardImpact.js';
import { omahaOpeningBinsOnBoard } from './HorseOmahaRiverOpeningBet.js';
import { omahaEvSixCardFastCount, withSixCardCount } from './HorseOmahaFacingBetEv.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import TABLES from './HorsePlo6RiverBluffTables.json';
import FIXTURE from './fixtures/horse-plo6-river-check-priced-bluff-a7bdb14b.json';
import type { Card, HorseDecision } from '../types.js';

const ON = { plo6RiverBluffIsPricedOnPeopleFolds: true };
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const ORD = (FIXTURE as unknown as ComplaintFixture).forbidden[0].ord;

function spot(edit?: (fx: any) => void) {
  const fx = structuredClone(FIXTURE) as any;
  if (edit) edit(fx);
  const f = fx as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === ORD)!);
}
const id = (d: HorseDecision) => d;
const CHECK = { action: 'check' } as HorseDecision;

describe('LAW: a PLO6 heads-up river bluff is priced (plo6RiverBluffIsPricedOnPeopleFolds)', () => {
  afterEach(() => HorseMind.reset());

  it('the real node: without the option every stream checks; with it every stream bets the one priced amount', () => {
    const st = spot();
    expect(plo6RiverBluffSpot(st.hero, st.gs)).not.toBeNull();
    const p = replayProfiles('cash')[0];
    const off = replayAt(st, p, SEEDS, {});
    const on = replayAt(st, p, SEEDS, ON);
    expect(off.kinds.check).toBe(SEEDS.length);
    expect(on.kinds.raise).toBe(SEEDS.length);
    expect(new Set(on.sizesBb).size).toBe(1);
    const amountsBb = omahaCardImpactAmounts(
      st.hero,
      plo6RiverBluffSpot(st.hero, st.gs)!.opponent,
      st.gs
    ).map((a) => Math.round((a / st.pn.bigBlind) * 100) / 100);
    expect(amountsBb).toContain(Math.round(on.sizesBb[0] * 100) / 100);
    expect(on.receipts.plo6_river_bluff_priced_on_people_folds).toBe(SEEDS.length);
  }, 300_000);

  it('a player whose own river record says he rarely folds is not bluffed', () => {
    const st = spot();
    const free = plo6RiverBluffRule(CHECK, st.hero, st.gs, true, 0, id, () => null);
    expect(free.changed).toBe(true);
    const station = plo6RiverBluffRule(CHECK, st.hero, st.gs, true, 0, id, () => ({
      folds: 10,
      opps: 100,
      prior: 0.6567,
    }));
    expect(station.changed).toBe(false);
  });

  it('off, a bet, PLO5, a bet to call and a third player: the decision given, unchanged', () => {
    const st = spot();
    expect(plo6RiverBluffRule(CHECK, st.hero, st.gs, false, 0, id, () => null).decision).toBe(
      CHECK
    );
    const bet = { action: 'bet', amount: 10 } as HorseDecision;
    expect(plo6RiverBluffRule(bet, st.hero, st.gs, true, 0, id, () => null).decision).toBe(bet);
    expect(plo6RiverBluffSpot(st.hero, { ...st.gs, gameVariant: 'plo5' } as never)).toBeNull();
    expect(plo6RiverBluffSpot(st.hero, { ...st.gs, toCall: 5 } as never)).toBeNull();
    const players = st.gs.players.map((x: any) => ({ ...x, is_folded: false }));
    expect(plo6RiverBluffSpot(st.hero, { ...st.gs, players } as never)).toBeNull();
  });

  it('a dominated PLO6 cell is never read: the PLO5 prior is, with no answers behind it', () => {
    const T = TABLES as any;
    expect(PLO6_RIVER_BLUFF_TABLE_VERSION).toBe(T.version);
    for (const c of [...Object.values(T.folds), ...Object.values(T.ranges)] as any[])
      expect(c.refused).toBe(c.top1 > 1 / 3 || c.top3 > 2 / 3);
    for (const line of ['agg', 'vsAgg', 'chk'] as const)
      for (const r of [0.33, 0.5, 0.75, 1]) {
        const key = `plo6|river|${line}|${r < 0.4 ? 'a<40' : r < 0.7 ? 'b40-70' : 'c70-110'}`;
        const read = plo6RiverBluffPeopleFold(line, r);
        if (!T.folds[key] || T.folds[key].refused) {
          expect(read.source).toBe('plo5');
          expect(read.n).toBe(0);
        }
      }
    for (const pos of ['ip', 'oop'] as const)
      for (const prev of ['bet', 'check'] as const) {
        const cell = T.ranges[`plo6|${pos === 'ip' ? 'checkfirst' : 'ipstart'}|${prev}`];
        if (!cell || cell.refused) expect(plo6RiverBluffHist(pos, prev)?.source).toBe('plo5');
      }
  });

  it('six-card card removal: exact, the same on the fast and the plain counter, only when asked for', () => {
    const st = spot();
    const hole = st.hero.cards as Card[];
    const board = st.gs.communityCards as Card[];
    expect(omahaOpeningBinsOnBoard(hole, board, [])).toBeNull();
    const fast = withSixCardCount(() => omahaOpeningBinsOnBoard(hole, board, [], undefined, true))!;
    omahaEvSixCardFastCount(false);
    let plain;
    try {
      plain = withSixCardCount(() => omahaOpeningBinsOnBoard(hole, board, [], undefined, true))!;
    } finally {
      omahaEvSixCardFastCount(true);
    }
    expect(fast).toEqual(plain);
    expect(fast.mass0.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(fast.mass.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  }, 300_000);

  it('on costs less than 3x off at the node (measureRelativeCost)', () => {
    const st = spot();
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], {})
    );
    console.info(`[plo6 river bluff] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
