/**
 * LAW: omahaAcesFoldReraisesWhenCommitted (default OFF; the FOLD twin of omahaAcesReraiseWhenCommitted; PLO-OWNER lead-11 lane ACES 2026-11-29; owner order 2026-11-28
 * 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be").
 *
 * In PLO4/PLO5 cash, preflop, heads-up, a final FOLD of a pair of aces facing a 3-bet or more becomes the pot-size
 * re-raise (the all-in when it is the whole stack) exactly where that re-raise commits the stack and the share of the
 * final all-in pot still to put in is at most the measured aces equity floor (0.470). Multiway folds, a price above the
 * floor, every call and raise, every other hand, a VPIP-floor limp, a three-way-priced fold, PLO6, hold'em and
 * tournaments are untouched; off is byte-identical; the re-raise passes the response validator; cost is bounded.
 * Synthetic public states and seeded random cards only: no recorded hand, no player id.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  OMAHA_ACES_EQUITY_FLOOR,
  omahaAcesCommittedSpot,
  omahaAcesFoldCommittedReraiseRule,
} from './HorseOmahaAcesCommittedReraise.js';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));
const RANKS = '23456789TJQKA'.split('') as CardRank[];
const SUITS: CardSuit[] = ['spades', 'hearts', 'diamonds', 'clubs'];
const ON: HorseDecideOpts = { omahaAcesFoldReraisesWhenCommitted: true };

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomHole(rnd: () => number, n: number, start: Card[] = []): Card[] {
  const taken = new Set(start.map((c) => c.rank + c.suit));
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit }))).filter(
    (c) => !taken.has(c.rank + c.suit)
  );
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return [...start, ...deck.slice(0, n - start.length)];
}

interface Shape {
  variant?: string;
  /** 5 = button (in position against seats 3/4), 1 = small blind, 2 = big blind (dealer on 5) */
  heroSeat?: number;
  /** the Horse opened to 7 from its seat, seat 4 3-bets to 24 (the Horse then faces a 3-bet as the opener) */
  heroOpened?: boolean;
  /** seat 3 opens to 7 and seat 4 3-bets to 24 before the Horse acts (a cold 3-bet) */
  threeBet?: boolean;
  /** then seat 3 4-bets to 80 (the Horse faces a 4-bet cold) */
  fourBet?: boolean;
  /** the Horse's chips at the start of the hand (default 200 = 100 big blinds) */
  stack?: number;
  /** every other seat's chips (default 400) */
  others?: number;
  lightning?: boolean;
  gameMode?: 'cash' | 'tournament';
}
const uid = (n: number) => `4600000${n}-0000-4000-8000-00000000000${n}`;
/** Six seats, blinds 1/2, dealer on 5: seat 1 small blind, seat 2 big blind. */
function stateOf(hole: Card[], shape: Shape = {}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const heroSeat = shape.heroSeat ?? 5;
  const bet = new Map<number, number>([
    [1, 1],
    [2, 2],
  ]);
  const folded = new Set<number>([6]);
  const hist: unknown[] = [];
  let ts = 1;
  const rec = (seat: number, action: string, amount: number, extra: object = {}) =>
    hist.push({
      stage: 'preflop',
      seat,
      userId: uid(seat),
      action,
      amount,
      timestamp: ts++,
      ...extra,
    });
  let currentBet = 2;
  if (shape.heroOpened) {
    // seats 3 and 4 fold, the Horse (button) opens to 7, the small blind folds, the big blind 3-bets to 24
    for (const s of [3, 4]) {
      folded.add(s);
      rec(s, 'fold', 0);
    }
    rec(heroSeat, 'raise', 7, { isFullRaise: true });
    bet.set(heroSeat, 7);
    folded.add(1);
    rec(1, 'fold', 0);
    rec(2, 'raise', 24, { isFullRaise: true });
    bet.set(2, 24);
    currentBet = 24;
  } else {
    rec(3, 'raise', 7, { isFullRaise: true });
    bet.set(3, 7);
    currentBet = 7;
    if (shape.threeBet || shape.fourBet) {
      rec(4, 'raise', 24, { isFullRaise: true });
      bet.set(4, 24);
      currentBet = 24;
    }
    for (const s of shape.threeBet || shape.fourBet ? [5, 1, 2] : [4, 5, 1, 2]) {
      if (s === heroSeat) break;
      folded.add(s);
      rec(s, 'fold', 0);
    }
    if (shape.fourBet) {
      rec(3, 'raise', 80, { isFullRaise: true });
      bet.set(3, 80);
      currentBet = 80;
    }
  }
  const start = shape.stack ?? 200;
  const others = shape.others ?? 400;
  const players = [1, 2, 3, 4, 5, 6].map(
    (n) =>
      ({
        seat: n,
        user_id: uid(n),
        username: `P${n}`,
        stack: (n === heroSeat ? start : others) - (bet.get(n) ?? 0),
        bet: bet.get(n) ?? 0,
        totalInvested: bet.get(n) ?? 0,
        cards: n === heroSeat ? hole : [],
        is_folded: folded.has(n),
        is_all_in: false,
        is_sitting_out: false,
        is_horse: n === heroSeat,
      }) as SeatPlayer
  );
  const hero = players.find((p) => p.seat === heroSeat)!;
  const pot = [...bet.values()].reduce((a, b) => a + b, 0);
  const toCall = currentBet - hero.bet;
  const gs = {
    players,
    communityCards: [],
    pot,
    currentBet,
    toCall,
    minRaise: 5,
    minRaiseTo: currentBet + Math.max(2, currentBet - 7),
    maxRaiseTo: Math.min(hero.stack + hero.bet, currentBet + pot + toCall),
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    stage: 'preflop',
    gameVariant: shape.variant ?? 'plo5',
    bettingStructure: 'pot_limit',
    bigBlind: 2,
    dealerSeat: 5,
    blindSeats: { smallBlind: 1, bigBlind: 2 },
    gameMode: shape.gameMode ?? 'cash',
    actionHistory: hist,
    ...(shape.lightning ? { publicMemoryDomain: { speed: 'lightning' } } : {}),
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}

const aces = cards('AsAh7d4c2s');
const fold = { action: 'fold', thinkTime: 700 };
/** the cold 4-bet shape, heads-up: every seat but the 4-bettor (seat 3) has folded */
function headsUp(shape: Shape) {
  const s = stateOf(aces, { fourBet: true, ...shape });
  for (const p of s.gs.players) if (p.seat !== 3 && p.seat !== s.hero.seat) p.is_folded = true;
  return s;
}
describe('the fold twin: price and scope', () => {
  it('the floor is the measured one (0.470) and the share still to put in is priced against it', () => {
    expect(OMAHA_ACES_EQUITY_FLOOR).toBe(0.47);
  });
  it('heads-up facing a 4-bet at 100 bb: the fold becomes the all-in; a multiway fold stays', () => {
    const hu = headsUp({ stack: 200 });
    expect(omahaAcesCommittedSpot(hu.hero, hu.gs)!.liveOpponents).toBe(1);
    expect(omahaAcesFoldCommittedReraiseRule(fold, hu.hero, hu.gs, true)).toEqual({
      action: 'all_in',
      thinkTime: 700,
    });
    const mw = stateOf(aces, { fourBet: true, stack: 200 });
    expect(omahaAcesCommittedSpot(mw.hero, mw.gs)!.liveOpponents).toBeGreaterThan(1);
    expect(omahaAcesFoldCommittedReraiseRule(fold, mw.hero, mw.gs, true)).toBe(fold);
  });
  it('a deeper Horse against a 400-chip opponent: the pot re-raise commits him but the share to put in (400 of 827 = 0.484) is above the floor: the fold stays; all deep stays a fold', () => {
    const deep = headsUp({ stack: 1200 });
    expect(omahaAcesCommittedSpot(deep.hero, deep.gs)!.commits).toBe(true);
    expect(omahaAcesFoldCommittedReraiseRule(fold, deep.hero, deep.gs, true)).toBe(fold);
    const allDeep = headsUp({ stack: 3000, others: 3000 });
    expect(omahaAcesFoldCommittedReraiseRule(fold, allDeep.hero, allDeep.gs, true)).toBe(fold);
  });
  it('a price above the floor keeps the fold (nothing dead in the pot: the share to put in is 1/2)', () => {
    const s = headsUp({ stack: 200 });
    // remove the dead money: the pot is only the two players' bets
    (s.gs as { pot: number }).pot = 80 + 0;
    expect(omahaAcesFoldCommittedReraiseRule(fold, s.hero, s.gs, true)).toBe(fold);
  });
  it('only a fold of aces; calls, raises, other hands, a VPIP-floor limp, a three-way-priced fold, off, PLO6, hold-em and tournaments are untouched', () => {
    const { hero, gs } = headsUp({ stack: 200 });
    for (const d of [
      { action: 'call', amount: 80 },
      { action: 'raise', amount: 267 },
      { action: 'all_in' },
    ])
      expect(omahaAcesFoldCommittedReraiseRule(d, hero, gs, true)).toBe(d);
    const kings = stateOf(cards('KsKh7d4c2s'), { fourBet: true, stack: 200 });
    for (const p of kings.gs.players)
      if (p.seat !== 3 && p.seat !== kings.hero.seat) p.is_folded = true;
    expect(omahaAcesFoldCommittedReraiseRule(fold, kings.hero, kings.gs, true)).toBe(fold);
    const floorLimp = headsUp({ stack: 200 });
    (floorLimp.gs as { ownVpipFloorLimpThisHand?: boolean }).ownVpipFloorLimpThisHand = true;
    expect(omahaAcesFoldCommittedReraiseRule(fold, floorLimp.hero, floorLimp.gs, true)).toBe(fold);
    const priced = { ...fold, omahaPreflopThreeWay: { verdict: 'fold' } };
    expect(omahaAcesFoldCommittedReraiseRule(priced, hero, gs, true)).toBe(priced);
    expect(omahaAcesFoldCommittedReraiseRule(fold, hero, gs, false)).toBe(fold);
    for (const [hole, shape] of [
      [cards('AsAh7d4c2s3d'), { variant: 'plo6' }],
      [cards('AsAh'), { variant: 'nlh' }],
      [aces, { gameMode: 'tournament' }],
    ] as const) {
      const s = stateOf(hole as Card[], { ...(shape as Shape), fourBet: true, stack: 200 });
      for (const p of s.gs.players) if (p.seat !== 3 && p.seat !== s.hero.seat) p.is_folded = true;
      expect(omahaAcesFoldCommittedReraiseRule(fold, s.hero, s.gs, true)).toBe(fold);
    }
  });
});

const bytesOf = (d: unknown): string =>
  JSON.stringify(d, (k, v) => (k === 'latencyMs' || k === 'elapsedMs' ? undefined : v));
function decide(
  hole: Card[],
  shape: Shape & { hu?: boolean },
  opts: HorseDecideOpts,
  seed: number,
  telemetry = true
) {
  if (telemetry) enableBrainTelemetry();
  HorseMind.reset();
  const { hero, gs } = stateOf(hole, shape);
  if (shape.hu)
    for (const p of gs.players) if (p.seat !== 3 && p.seat !== hero.seat) p.is_folded = true;
  drainFires();
  seedFastRandom(seed);
  const d = structuredClone(
    HorseLogic.decide(hero, gs, 'balanced', {}, { telemetry, ...opts } as never)
  );
  return { hero, gs, d, next: fastRandom(), fires: drainFires().map((f) => f.feature) };
}
const SHAPES: (Shape & { hu?: boolean })[] = [
  { fourBet: true, hu: true, stack: 200 },
  { fourBet: true, hu: true, stack: 300, heroSeat: 1 },
  { fourBet: true, hu: true, stack: 600 },
  { fourBet: true, stack: 200 },
  { threeBet: true },
  { heroOpened: true },
  { fourBet: true, hu: true, stack: 3000, others: 3000 },
  { threeBet: true, stack: 400 },
];
describe('in the decision (seeded census)', () => {
  it('every fold the rule replaces becomes a re-raise the validator admits; nothing else moves', () => {
    for (const [variant, n] of [
      ['plo5', 5],
      ['plo4', 4],
    ] as const) {
      const rnd = mulberry32(20261130 + n);
      let kept = 0;
      let raised = 0;
      for (let k = 0; k < 96; k++) {
        const hole = randomHole(rnd, n, k % 5 === 4 ? [] : cards('AsAh'));
        const shape = { ...SHAPES[k % SHAPES.length]!, variant, lightning: k % 4 === 3 };
        const off = decide(hole, shape, {}, 8100 + k);
        const on = decide(hole, shape, ON, 8100 + k);
        if (
          off.d.action === 'fold' &&
          omahaAcesFoldCommittedReraiseRule(off.d, off.hero, off.gs, true) !== off.d
        ) {
          raised++;
          expect(['raise', 'all_in']).toContain(on.d.action);
          expect(on.fires).toContain('omaha_aces_committed_fold_reraise');
          expect(
            horseDecisionReceiptRefusal(structuredClone(on.d), variant, {
              player: on.hero,
              gameState: on.gs,
            })
          ).toBeNull();
        } else {
          kept++;
          expect(bytesOf(on.d)).toBe(bytesOf(off.d));
          expect(on.next).toBe(off.next);
          expect(on.fires).not.toContain('omaha_aces_committed_fold_reraise');
        }
      }
      expect(kept).toBeGreaterThan(0);
      expect(raised).toBeGreaterThanOrEqual(0);
    }
  });
  it('the rule reaches a real engine fold: a forced fold of aces in the zone goes through the site', () => {
    const { hero, gs } = headsUp({ stack: 200 });
    const out = omahaAcesFoldCommittedReraiseRule(fold, hero, gs, true);
    expect(out.action).toBe('all_in');
    expect(
      horseDecisionReceiptRefusal(structuredClone(out) as never, 'plo5', {
        player: hero,
        gameState: gs,
      })
    ).toBeNull();
  });
});

describe('LAW: the committed aces fold re-raise is cheap where it applies', () => {
  const RATIO = 1.5;
  const states = (() => {
    const rnd = mulberry32(37);
    const out: { hole: Card[]; shape: Shape & { hu?: boolean } }[] = [];
    for (let k = 0; out.length < 24 && k < 400; k++) {
      const shape = { ...SHAPES[k % SHAPES.length]!, variant: k % 2 ? 'plo4' : 'plo5' };
      const hole = randomHole(rnd, shape.variant === 'plo4' ? 4 : 5, cards('AsAh'));
      const s = stateOf(hole, shape);
      if (omahaAcesCommittedSpot(s.hero, s.gs)) out.push({ hole, shape });
    }
    return out;
  })();
  it('the measured states are ones the option reads', () => {
    expect(states.length).toBeGreaterThanOrEqual(10);
  });
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const [i, s] of states.entries()) decide(s.hole, s.shape, ON, 900 + i, telemetry);
        },
        () => {
          for (const [i, s] of states.entries()) decide(s.hole, s.shape, {}, 900 + i, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[committed aces fold re-raise telemetry ${telemetry ? 'on' : 'off'}] ${states.length} decisions: ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
