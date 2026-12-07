/**
 * LAW: IN A PLO5 TWO-BOARD BOMB POT THE BETTOR IS A WEIGHTED RANGE, READ FROM HIS OWN RECORD FIRST, THEN PEOPLE, THEN
 * THEORY (omahaBombPotFacingBetIsPriced v3, PLO-OWNER lead-15 worker BOMBPOT3 2026-12-05; bars b412832a + addendum
 * 69df7a62).
 *
 * v2 drew the bettor from a hard cut (the top F of his band), so a bettor who bets far more often than people was read
 * as far stronger than he is (G2: 185 call -> fold spots), and nothing read his own record. v3 reads him as P(bet | top F)
 * = 1 - q and P(bet | below) = qF / (1 - F): F and q from people's measured bomb-pot bets (cell -> pooled bomb-pot
 * cell -> theory), moved by his OWN record (bet frequency and shown value, through the existing per-opponent bet
 * read and its one rule) when he has one.
 *
 * The laws, on the owner hand's real river node with the bettor's record learned through the real store: a bettor whose
 * shown bets are air reads as bluffing more than people, one whose shown bets are value reads as bluffing less; with
 * memory off (no own record) the people's share stands; the shares feed the sampled range (the price moves).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { harnessStreamSeed } from './harnessStreamSeed.js';
import { HorseMind } from './HorseMind.js';
import { stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import {
  bombPotBelowWeight,
  bombPotBluffShare,
  bombPotFacingBetPrice,
  bombPotShrunkShare,
  BOMB_POT_PEOPLE_SHOWN_OUTSIDE,
  clearBombPotPriceCache,
} from './HorseOmahaBombPotFacingBetPriced.js';
import {
  omahaBetReadLearn,
  omahaBetReadReset,
  type OmahaBetReadAction,
} from './HorseOmahaBetRead.js';
import { seedFastRandom, simulateCorrelatedMultiBoardEquity, variantInfo } from './HorseEval.js';
import type { Card, CardRank } from '../types.js';
import FIXTURE from './anOmahaBombPotFacingBetIsPriced.fixture.json';

const FX = FIXTURE as unknown as ComplaintFixture;
const node = (ord: number) => FX.actions.find((a) => a.ord === ord)!;
const SUITS: Record<string, Card['suit']> = { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' };
function cards(text: string): Card[] {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
}
const VILLAIN = '10000000-0000-4000-8000-0000000bomb3';
const BOARD5 = 'KhQs8d7c3h';
const AIR5 = 'Js9c6h5d2s';
const SET5 = 'KdKcAs4d2h';

/** A single-board PLO5 cash hand: `bettor` makes the first river bet of a pot (the node's size bucket) and shows `bettorCards`. */
function learn(key: string, bettor: string, bettorCards: string, callerId?: string): boolean {
  const caller = callerId ?? `${bettor}-caller-${key}`;
  const actions: OmahaBetReadAction[] = [
    { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin: 'player' },
    { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: 'player' },
    { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'flop', userId: bettor, action: 'check', amount: 0, origin: 'player' },
    { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin: 'player' },
    { stage: 'river', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'river', userId: bettor, action: 'bet', amount: 12, origin: 'player' },
    { stage: 'river', userId: caller, action: 'call', amount: 12, origin: 'player' },
  ];
  return omahaBetReadLearn({
    handKey: key,
    variant: 'plo5',
    mode: 'cash',
    actions,
    board: cards(BOARD5),
    shown: new Map([
      [bettor, cards(bettorCards)],
      [caller, cards('2c3d4h5s6c')],
    ]),
    showdown: [
      { user_id: bettor, mucked: false },
      { user_id: caller, mucked: false },
    ],
  });
}
/** People: 30 persons, half their shown river bets value and half air; then the villain's own `n` bets, and `checks`
 *  rivers where he checked and called (seen, no bet). */
function seed(villainCards: string, n: number, checks = 0): void {
  for (let i = 0; i < 30; i++) learn(`pop-${i}`, `p${i}`, i % 2 === 0 ? SET5 : AIR5);
  for (let i = 0; i < n; i++) learn(`v-${i}`, VILLAIN, villainCards);
  for (let i = 0; i < checks; i++) learn(`vc-${i}`, `q${i}`, SET5, VILLAIN);
}
/** The owner hand's river node (seat 4 facing seat 6's bet), the bettor carrying the villain's id. */
function riverState() {
  const st = stateAt(FX, node(20));
  const gs = st.gs as unknown as { players: Array<{ seat: number; user_id?: string }> };
  for (const p of gs.players) if (p.seat === 6) p.user_id = VILLAIN;
  return st;
}
const INP = { enabled: true, tournament: false, inPosition: false, deduction: 0, telemetry: false };

describe('LAW: a bomb-pot bettor is a weighted range read from his own record, then people, then theory', () => {
  afterEach(() => {
    omahaBetReadReset();
    clearBombPotPriceCache();
    HorseMind.reset();
  });

  it("people's share: the cell shrinks to the pooled bomb-pot cell, the pooled cell to theory", () => {
    const t = 0.25;
    const r = bombPotShrunkShare({ k: 0, n: 0 }, { k: 0, n: 0 }, t);
    expect(r.p).toBeCloseTo(t, 12);
    const river = bombPotShrunkShare(
      BOMB_POT_PEOPLE_SHOWN_OUTSIDE.river,
      BOMB_POT_PEOPLE_SHOWN_OUTSIDE.pooled,
      t
    );
    const pooled = (9 + 10 * t) / 30;
    expect(river.p).toBeCloseTo((1 + 10 * pooled) / 15, 12);
    expect(river.se).toBeGreaterThan(0);
  });

  it('his own record moves the share both ways; memory off reads people', () => {
    const people = bombPotBluffShare('river', 0.67, null);
    seed(AIR5, 12);
    const st = riverState();
    const onAir = bombPotFacingBetPrice(st.hero, st.gs as never, { ...INP, ownRecord: true })!;
    const offAir = bombPotFacingBetPrice(st.hero, st.gs as never, { ...INP, ownRecord: false })!;
    expect(offAir.bluffShare).toBeCloseTo(people, 1);
    expect(offAir.ownRecord).toBe(false);
    expect(onAir.ownRecord).toBe(true);
    expect(onAir.bluffShare).toBeGreaterThan(offAir.bluffShare + 0.05);
    // a wider range is a better call (same deals, same node seed)
    expect(onAir.evCall).toBeGreaterThan(offAir.evCall);

    omahaBetReadReset();
    clearBombPotPriceCache();
    seed(SET5, 12, 36); // a hard value bettor: bets a third of his rivers, shows value
    const st2 = riverState();
    const onVal = bombPotFacingBetPrice(st2.hero, st2.gs as never, { ...INP, ownRecord: true })!;
    expect(onVal.ownRecord).toBe(true);
    expect(onVal.bluffShare).toBeLessThan(offAir.bluffShare - 0.05);
    expect(onVal.evCall).toBeLessThan(offAir.evCall);
  });

  it('the weighted range is drawn: a bettor read as bluffing is sampled wider than the hard cut', () => {
    const st = riverState();
    const p = bombPotFacingBetPrice(st.hero, st.gs as never, { ...INP, ownRecord: false })!;
    expect(p.bluffShare).toBeGreaterThan(0);
    expect(p.betShare).toBeGreaterThan(0);
    expect(p.betShare).toBeLessThan(1);
    const F = p.betShare;
    const q = p.bluffShare;
    const w = bombPotBelowWeight(F, q);
    expect(w).toBeCloseTo((q * F) / ((1 - F) * (1 - q)), 12);
    expect(bombPotBelowWeight(F, 0)).toBe(0);
    // the sampler draws it: the same deals against the weighted range give the Horse more than against the hard cut
    const boards = [st.gs.communityCards, st.gs.communityCards2 ?? []] as Card[][];
    const vi = variantInfo('plo5');
    const eq = (gate: { fraction: number; below?: number }) => {
      seedFastRandom(harnessStreamSeed('bomb-pot-bettor-record', 9));
      return simulateCorrelatedMultiBoardEquity(
        st.hero.cards,
        boards,
        1,
        vi,
        400,
        [null],
        [],
        [null],
        {
          prefix: true,
          gates: [gate],
          fullBandIsRandom: true,
        }
      ).prefixEquity![1];
    };
    expect(eq({ fraction: F, below: w })).toBeGreaterThan(eq({ fraction: F }) + 0.02);
    expect(p.eqContenders).toBeGreaterThan(eq({ fraction: F }));
  });

  it("v4: the equity against the bettor ALONE is read from his weighted range (the fixed raise rule's input)", () => {
    const st = riverState();
    const p = bombPotFacingBetPrice(st.hero, st.gs as never, { ...INP, ownRecord: false })!;
    expect(p.contenders).toBe(1);
    expect(p.eqBettor).not.toBeNull();
    // heads-up after the bettor the bettor IS the contenders
    expect(p.eqBettor!).toBeCloseTo(p.eqContenders, 12);
    // multiway (the flop node: three still to act) the bettor alone is an easier opponent than the field
    const flop = stateAt(FX, node(12));
    const pf = bombPotFacingBetPrice(flop.hero, flop.gs as never, { ...INP, ownRecord: false })!;
    expect(pf.stillToAct).toBeGreaterThan(0);
    expect(pf.eqBettor!).toBeGreaterThanOrEqual(pf.eqContenders);
    expect(pf.seBettor).toBeGreaterThan(0);
  });
});
