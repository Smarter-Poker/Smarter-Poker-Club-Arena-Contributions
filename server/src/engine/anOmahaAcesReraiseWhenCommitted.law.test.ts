/**
 * LAW: omahaAcesReraiseWhenCommitted (default OFF; PLO-OWNER lead-11 lane ACES 2026-11-29; owner order 2026-11-28
 * 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be").
 *
 * In PLO4/PLO5 cash, preflop, a final CALL of a pair of aces facing a 3-bet or more becomes the pot-size re-raise (the
 * all-in when it is the whole stack) exactly where that re-raise commits the stack: the effective chips left after it
 * is called are at most the pot then, so the call of a shove after it costs at most 1/3 of the final pot. In and out
 * of position. Deeper, the call stands. Every raise, every fold, every other hand, a decision the three-way pricing
 * judged, PLO6, PLO8, hold'em and tournaments are untouched; off is byte-identical and draws the same random numbers;
 * the re-raise passes the response validator; the applicable decisions cost a bounded multiple of off.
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
  OMAHA_ACES_COMMIT_SPR,
  omahaAcesCommittedReraiseRule,
  omahaAcesCommittedSpot,
} from './HorseOmahaAcesCommittedReraise.js';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));
const RANKS = '23456789TJQKA'.split('') as CardRank[];
const SUITS: CardSuit[] = ['spades', 'hearts', 'diamonds', 'clubs'];
const ON: HorseDecideOpts = { omahaAcesReraiseWhenCommitted: true };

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
const uid = (n: number) => `4500000${n}-0000-4000-8000-00000000000${n}`;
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
describe('the commit price', () => {
  it('is derived: chips behind at most the pot after the re-raise is called (a shove then costs at most 1/3)', () => {
    expect(OMAHA_ACES_COMMIT_SPR).toBe(1);
    // B / (P2 + 2B) <= 1/3  <=>  B <= P2
    for (const [b, p2] of [
      [10, 10],
      [9, 10],
      [11, 10],
    ] as const)
      expect(b / (p2 + 2 * b) <= 1 / 3 + 1e-12).toBe(b <= OMAHA_ACES_COMMIT_SPR * p2);
  });
  it('a cold 3-bet at 100 bb: the pot 4-bet commits (118 behind into 174) and the call becomes it; at 200 bb it does not', () => {
    const { hero, gs } = stateOf(aces, { threeBet: true });
    const spot = omahaAcesCommittedSpot(hero, gs)!;
    expect(spot.raises).toBe(2);
    expect(spot.raiseTo).toBe(82);
    expect(spot.potAfter).toBe(174);
    expect(spot.behind).toBe(118);
    expect(spot.commits).toBe(true);
    const c = { action: 'call', amount: 24, thinkTime: 900 };
    expect(omahaAcesCommittedReraiseRule(c, hero, gs, true)).toEqual({
      action: 'raise',
      amount: 82,
      thinkTime: 900,
    });
    const deep = stateOf(aces, { threeBet: true, stack: 400 });
    expect(omahaAcesCommittedSpot(deep.hero, deep.gs)!.commits).toBe(false);
    expect(omahaAcesCommittedReraiseRule(c, deep.hero, deep.gs, true)).toBe(c);
  });
  it('as the opener facing a 3-bet out of position too (the big blind 3-bet, the Horse on the button is in position; the small blind is not)', () => {
    const ip = stateOf(aces, { heroOpened: true });
    expect(omahaAcesCommittedSpot(ip.hero, ip.gs)!.inPosition).toBe(true);
    expect(
      omahaAcesCommittedReraiseRule({ action: 'call', amount: 17 }, ip.hero, ip.gs, true).action
    ).toBe('raise');
    const oop = stateOf(aces, { threeBet: true, heroSeat: 1 });
    expect(omahaAcesCommittedSpot(oop.hero, oop.gs)!.inPosition).toBe(false);
    expect(
      omahaAcesCommittedReraiseRule({ action: 'call', amount: 23 }, oop.hero, oop.gs, true).action
    ).toBe('raise');
  });
  it('facing a 4-bet: the pot re-raise that is the whole stack is the all-in; a deeper stack still commits against a 400-chip opponent', () => {
    const { hero, gs } = stateOf(aces, { fourBet: true, stack: 200 });
    expect(omahaAcesCommittedReraiseRule({ action: 'call', amount: 80 }, hero, gs, true)).toEqual({
      action: 'all_in',
    });
    // the engine names no raise range when the only re-raise left is the whole stack (fold, call, all_in)
    const noRange = stateOf(aces, { fourBet: true, stack: 200 });
    Object.assign(noRange.gs, {
      minRaiseTo: null,
      maxRaiseTo: null,
      legalActions: ['fold', 'call', 'all_in'],
    });
    expect(omahaAcesCommittedSpot(noRange.hero, noRange.gs)!.behind).toBe(0);
    expect(
      omahaAcesCommittedReraiseRule({ action: 'call', amount: 80 }, noRange.hero, noRange.gs, true)
    ).toEqual({ action: 'all_in' });
    (noRange.gs as { legalActions: string[] }).legalActions = ['fold', 'call'];
    expect(omahaAcesCommittedSpot(noRange.hero, noRange.gs)).toBeNull();
    const deep = stateOf(aces, { fourBet: true, stack: 1200 });
    const spot = omahaAcesCommittedSpot(deep.hero, deep.gs)!;
    expect(spot.effective).toBe(400);
    expect(spot.commits).toBe(true);
    expect(
      omahaAcesCommittedReraiseRule({ action: 'call', amount: 80 }, deep.hero, deep.gs, true)
    ).toEqual({
      action: 'raise',
      amount: 267,
    });
    const allDeep = stateOf(aces, { fourBet: true, stack: 3000, others: 3000 });
    expect(omahaAcesCommittedSpot(allDeep.hero, allDeep.gs)!.commits).toBe(false);
  });
});

describe('only a call of aces, only where a raise is legal and someone can answer it', () => {
  const c = { action: 'call', amount: 24 };
  it('raises, folds, other hands, one raise, a three-way-priced call and no legal raise are untouched', () => {
    const { hero, gs } = stateOf(aces, { threeBet: true });
    for (const d of [{ action: 'raise', amount: 82 }, { action: 'fold' }, { action: 'all_in' }])
      expect(omahaAcesCommittedReraiseRule(d, hero, gs, true)).toBe(d);
    for (const hole of ['KsKh7d4c2s', 'AsKhQd7c2s', '9s8s7h6h2d']) {
      const s = stateOf(cards(hole), { threeBet: true });
      expect(omahaAcesCommittedReraiseRule(c, s.hero, s.gs, true)).toBe(c);
    }
    const one = stateOf(aces, { stack: 40 });
    expect(omahaAcesCommittedSpot(one.hero, one.gs)).toBeNull();
    const priced = { ...c, omahaPreflopThreeWay: { verdict: 'call' } };
    expect(omahaAcesCommittedReraiseRule(priced, hero, gs, true)).toBe(priced);
    const noRaise = stateOf(aces, { threeBet: true });
    (noRaise.gs as { legalActions: string[] }).legalActions = ['fold', 'call'];
    expect(omahaAcesCommittedReraiseRule(c, noRaise.hero, noRaise.gs, true)).toBe(c);
    const nobody = stateOf(aces, { threeBet: true });
    for (const p of nobody.gs.players) if (p.seat !== 5 && !p.is_folded) p.is_all_in = true;
    expect(omahaAcesCommittedSpot(nobody.hero, nobody.gs)).toBeNull();
  });
  it('off, PLO6, PLO8, hold-em and a tournament return the same object', () => {
    const { hero, gs } = stateOf(aces, { threeBet: true });
    expect(omahaAcesCommittedReraiseRule(c, hero, gs, false)).toBe(c);
    for (const [hole, shape] of [
      [cards('AsAh7d4c2s3d'), { variant: 'plo6' }],
      [cards('AsAh7d4c'), { variant: 'plo8' }],
      [cards('AsAh'), { variant: 'nlh' }],
      [aces, { gameMode: 'tournament' }],
    ] as const) {
      const s = stateOf(hole as Card[], { ...(shape as Shape), threeBet: true });
      expect(omahaAcesCommittedSpot(s.hero, s.gs)).toBeNull();
      expect(omahaAcesCommittedReraiseRule(c, s.hero, s.gs, true)).toBe(c);
    }
  });
});

const bytesOf = (d: unknown): string =>
  JSON.stringify(d, (k, v) => (k === 'latencyMs' || k === 'elapsedMs' ? undefined : v));
function decide(hole: Card[], shape: Shape, opts: HorseDecideOpts, seed: number, telemetry = true) {
  if (telemetry) enableBrainTelemetry();
  HorseMind.reset();
  const { hero, gs } = stateOf(hole, shape);
  drainFires();
  seedFastRandom(seed);
  const d = structuredClone(
    HorseLogic.decide(hero, gs, 'balanced', {}, { telemetry, ...opts } as never)
  );
  return { hero, gs, d, next: fastRandom(), fires: drainFires().map((f) => f.feature) };
}
const SHAPES: Shape[] = [
  { threeBet: true },
  { threeBet: true, heroSeat: 1 },
  { threeBet: true, heroSeat: 2 },
  { heroOpened: true },
  { fourBet: true },
  { fourBet: true, heroSeat: 1 },
  { fourBet: true, stack: 600 },
  { threeBet: true, stack: 400 },
  { threeBet: true, stack: 120 },
  { fourBet: true, stack: 3000, others: 3000 },
  { heroSeat: 2 },
  {},
];

describe('in the decision (seeded census)', () => {
  it('every call of aces that the committing re-raise replaces becomes a re-raise the validator admits; nothing else moves', () => {
    for (const [variant, n] of [
      ['plo5', 5],
      ['plo4', 4],
    ] as const) {
      const rnd = mulberry32(20261129 + n);
      let raised = 0;
      let kept = 0;
      for (let k = 0; k < 120; k++) {
        const hole = randomHole(rnd, n, k % 5 === 4 ? [] : cards('AsAh'));
        const shape: Shape = { ...SHAPES[k % SHAPES.length]!, variant, lightning: k % 4 === 3 };
        const off = decide(hole, shape, {}, 7100 + k);
        const on = decide(hole, shape, ON, 7100 + k);
        const spot = omahaAcesCommittedSpot(off.hero, off.gs);
        if (off.d.action === 'call' && spot !== null && spot.commits) {
          raised++;
          expect(['raise', 'all_in']).toContain(on.d.action);
          expect(on.fires).toContain('omaha_aces_committed_reraise');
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
          expect(on.fires).not.toContain('omaha_aces_committed_reraise');
        }
      }
      expect(kept).toBeGreaterThan(0);
      // the census must reach the rule (the engine calls aces facing re-raises often enough on these shapes)
      expect(raised).toBeGreaterThan(0);
    }
  });
  it('PLO6 and a tournament are byte-identical with the option on', () => {
    const rnd = mulberry32(629);
    for (let k = 0; k < 40; k++) {
      const plo6 = k % 2 === 0;
      const hole = randomHole(rnd, plo6 ? 6 : 5, cards('AsAh'));
      const shape: Shape = {
        ...SHAPES[k % SHAPES.length]!,
        ...(plo6 ? { variant: 'plo6' } : { gameMode: 'tournament' as const }),
      };
      const off = decide(hole, shape, {}, 7600 + k);
      const on = decide(hole, shape, ON, 7600 + k);
      expect(bytesOf(on.d)).toBe(bytesOf(off.d));
      expect(on.next).toBe(off.next);
      expect(on.fires).not.toContain('omaha_aces_committed_reraise');
    }
  });
});

describe('LAW: the committed aces re-raise is cheap where it applies', () => {
  const RATIO = 1.5;
  const states = (() => {
    const rnd = mulberry32(31);
    const out: { hole: Card[]; shape: Shape }[] = [];
    for (let k = 0; out.length < 24 && k < 400; k++) {
      const shape: Shape = { ...SHAPES[k % 10]!, variant: k % 2 ? 'plo4' : 'plo5' };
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
        `[committed aces re-raise telemetry ${telemetry ? 'on' : 'off'}] ${states.length} decisions: on ${(cost.subjectMs / states.length).toFixed(2)} ms, off ${(cost.referenceMs / states.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
