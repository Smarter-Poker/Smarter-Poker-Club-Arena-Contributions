/**
 * OPPONENT RECORD LONG WINDOW (2026-12-01, PLO-OWNER lead-12 lane INFRA; HorseOwnRecordLongWindow.ts). Law:
 *  1. FLAG OFF: with a long layer loaded, every read and every decision is the one of no layer, value for value, and
 *     no read states a window (the option off, the setting at its default, or no layer: nothing changes).
 *  2. ON: a read adds the long layer cell by cell; a hand at age 0 counts exactly as the same hand learned into the
 *     recent store (the decision is the same decision), and the read STATES ITS WINDOW.
 *  3. AGE AND SAMPLE: a hand one half-life old counts one half; a long-forgotten one counts (almost) nothing, so the
 *     decision falls back toward the people prior; no clamp is added anywhere.
 *  4. A hand the recent store already learned is never counted twice; the layer refuses to load on another clock.
 *  5. The durable row codec refuses any row that is not the learners' own increments (it is never applied).
 *  6. Bypass: with the frame removed (the option read but not routed), the ON decision would equal the OFF one; the
 *     test that pins 2 fails then (the decision depends on the frame).
 * Constructed cards only (HorseOmahaBetRead.law.test.ts's hands); no unshown card is read.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  omahaBetReadIncrementsOf,
  omahaBetReadLearn,
  omahaBetReadLongBuilder,
  omahaBetReadOf,
  omahaBetReadOwnCellOf,
  omahaBetReadReset,
  omahaBetReadFitDecay,
  omahaBetReadWithLongWindow,
  opponentRecordAgeWeight,
  OMAHA_BET_READ_DECAY,
  OMAHA_BET_READ_POP_DECAY,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import {
  holdemBetReadLongBuilder,
  holdemBetReadNote,
  holdemBetReadOf,
  holdemBetReadReset,
  holdemBetReadWithLongWindow,
} from './HorseHoldemBetRead.js';
import {
  opponentRecordWindowOf,
  ownRecordRowOf,
  ownRecordStoredHandsOf,
} from './HorseOwnRecordLongWindow.js';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function cards(text: string): Card[] {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
}
const VILLAIN = '10000000-0000-4000-8000-00000000cr21';
const TIMING_KEYS = new Set(['latencyMs', 'elapsedMs', 'simulationMs', 'policyMs']);
const ON = { omahaFacingBetEv: true, omahaBetReadIsPerOpponent: true };
const BASE = { omahaFacingBetEv: true };

/** A completed hand: `bettor` makes the first turn bet of `frac` x pot and both show (or `bettor` mucks). */
function handOf(
  key: string,
  variant: string,
  bettor: string,
  bettorCards: string,
  board: string,
  frac: number,
  opts: {
    mucked?: boolean;
    horse?: boolean;
    street?: 'turn' | 'river';
    mode?: 'cash' | 'tournament';
  } = {}
): OmahaBetReadHand {
  const caller = `${bettor}-caller-${key}`;
  const street = opts.street ?? 'turn';
  const origin = opts.horse ? 'horse_policy' : 'player';
  const pot = 12;
  const actions: OmahaBetReadAction[] = [
    { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin },
    { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: 'player' },
    { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'flop', userId: bettor, action: 'check', amount: 0, origin },
  ];
  if (street === 'river')
    actions.push(
      { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin }
    );
  actions.push(
    { stage: street, userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: street, userId: bettor, action: 'bet', amount: pot * frac, origin },
    { stage: street, userId: caller, action: 'call', amount: pot * frac, origin: 'player' }
  );
  return {
    handKey: key,
    variant,
    mode: opts.mode ?? 'cash',
    actions,
    board: cards(board),
    shown: new Map([
      [bettor, cards(bettorCards)],
      [caller, cards(variant === 'plo4' ? '2c3d4h5s' : '2c3d4h5s6c')],
    ]),
    showdown: [
      { user_id: bettor, mucked: opts.mucked === true },
      { user_id: caller, mucked: false },
    ],
  };
}
const learnHand = (...a: Parameters<typeof handOf>): boolean => omahaBetReadLearn(handOf(...a));

const BOARD5 = 'KhQs8d7c3h';
const AIR5 = 'Js9c6h5d2s'; // nothing on Kh Qs 8d 7c 3h
const SET5 = 'KdKcAs4d2h'; // top set
const MID = 40 / 60;
/** The population: 30 persons whose mid-size river bets showed value; then the villain: `air` such bets shown as air. */
function seed(variant: string, air: number, opts: { horse?: boolean } = {}): void {
  for (let i = 0; i < 30; i++)
    learnHand(`pop-${variant}-${i}`, variant, `p${i}`, SET5, BOARD5, MID, { street: 'river' });
  for (let i = 0; i < air; i++)
    learnHand(`v-${variant}-${i}`, variant, VILLAIN, AIR5, BOARD5, MID, {
      ...opts,
      street: 'river',
    });
}

/** Heads-up: villain raised preflop, bet the flop (hero called), the turn checks through, hero checks the river and
 *  villain bets `bet` into 60. */
function turn(
  variant: string,
  hole: string,
  board: string,
  bet: number,
  mode = 'cash',
  horse = false
) {
  const potStart = 60;
  const pre = 15;
  const players = [
    {
      seat: 1,
      user_id: 'hero',
      username: 'h',
      stack: 370,
      bet: 0,
      totalInvested: 30,
      cards: cards(hole),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    },
    {
      seat: 2,
      user_id: VILLAIN,
      username: 'v',
      stack: 370 - bet,
      bet,
      totalInvested: 30 + bet,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: horse,
    },
  ] as SeatPlayer[];
  const history = [
    { stage: 'preflop', seat: 2, userId: VILLAIN, action: 'raise', amount: pre },
    { stage: 'preflop', seat: 1, userId: 'hero', action: 'call', amount: pre - 2 },
    { stage: 'flop', seat: 1, userId: 'hero', action: 'check', amount: 0 },
    { stage: 'flop', seat: 2, userId: VILLAIN, action: 'bet', amount: pre },
    { stage: 'flop', seat: 1, userId: 'hero', action: 'call', amount: pre },
    { stage: 'turn', seat: 1, userId: 'hero', action: 'check', amount: 0 },
    { stage: 'turn', seat: 2, userId: VILLAIN, action: 'check', amount: 0 },
    { stage: 'river', seat: 1, userId: 'hero', action: 'check', amount: 0 },
    { stage: 'river', seat: 2, userId: VILLAIN, action: 'bet', amount: bet },
  ];
  return {
    hero: players[0],
    gs: {
      players,
      communityCards: cards(board),
      pot: potStart + bet,
      currentBet: bet,
      toCall: bet,
      minRaiseTo: bet * 2,
      maxRaiseTo: 370,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      stage: 'river',
      gameVariant: variant,
      bettingStructure: 'pot_limit',
      gameMode: mode,
      bigBlind: 2,
      dealerSeat: 2,
      actionHistory: history.map((a, k) => ({ ...a, timestamp: k })),
    },
  };
}

function decideMany(s: ReturnType<typeof turn>, opts: Record<string, unknown>, seeds = 4) {
  const out: string[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    seedFastRandom(seed * 7919 + 21);
    HorseMind.reset();
    drainFires();
    const d = HorseLogic.decide(s.hero, s.gs as never, 'balanced', {}, {
      telemetry: true,
      mind: true,
      ...opts,
    } as never);
    drainFires();
    out.push(JSON.stringify(d, (k, v) => (TIMING_KEYS.has(k) ? 0 : v)));
  }
  return out;
}
const actionOf = (json: string): string => (JSON.parse(json) as { action: string }).action;

// A bluff catcher on Kh Qs 8d 7c 3h: one pair of queens, facing a two-thirds-pot river bet.
const CATCH5 = 'QhJd4c5s2d';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);
const WINDOW = { longDays: 30, halfLifeDays: 30, throughMs: NOW - 3 * DAY, nowMs: NOW };
const LONG_ON = { ...ON, omahaOwnRecordReadsLongWindow: true };

/** The villain's air river bets as stored hands of the long layer, `ageDays` old. */
function storedAir(n: number, ageDays: number) {
  return Array.from({ length: n }, (_, i) => {
    const hand = handOf(`long-${i}`, 'plo5', VILLAIN, AIR5, BOARD5, MID, { street: 'river' });
    return {
      handKey: hand.handKey,
      atMs: NOW - ageDays * DAY,
      variant: 'plo5',
      speed: null,
      incs: omahaBetReadIncrementsOf(hand),
    };
  });
}
function loadLong(n: number, ageDays: number, halfLifeDays = 30): void {
  const b = omahaBetReadLongBuilder({ ...WINDOW, halfLifeDays });
  if (!b) throw new Error('builder refused');
  b.add(storedAir(n, ageDays));
  b.commit();
}

describe('the long window of the per-opponent bet record (default OFF)', () => {
  beforeEach(() => {
    enableBrainTelemetry();
    omahaBetReadReset();
    holdemBetReadReset();
  });

  it('1. flag off: a loaded layer changes no read and no decision, and no read states a window', () => {
    seed('plo5', 0);
    const node = turn('plo5', CATCH5, BOARD5, 40);
    const before = decideMany(node, ON);
    const readBefore = JSON.stringify(omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false));
    loadLong(10, 0);
    expect(decideMany(node, ON)).toEqual(before);
    expect(decideMany(node, { ...ON, omahaOwnRecordReadsLongWindow: false })).toEqual(before);
    expect(JSON.stringify(omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false))).toBe(readBefore);
    expect(omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false)!.window).toBeUndefined();
    // the frame with the option off is the identity
    expect(
      omahaBetReadWithLongWindow(false, () => omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false))!
        .window
    ).toBeUndefined();
  });

  it('2. on: the layer is added cell by cell, a hand at age 0 counts as a learned hand, and the read states its window', () => {
    // A: the villain's 10 air bets learned into the recent store
    seed('plo5', 10);
    const node = turn('plo5', CATCH5, BOARD5, 40);
    const learned = decideMany(node, ON);
    const learnedRead = omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false)!;
    // B: the same 10 bets in the long layer at age 0, read with the option on
    omahaBetReadReset();
    seed('plo5', 0);
    const off = decideMany(node, ON);
    loadLong(10, 0);
    const on = decideMany(node, LONG_ON);
    expect(on).toEqual(learned);
    expect(on.map(actionOf)).not.toEqual(off.map(actionOf));
    const read = omahaBetReadWithLongWindow(true, () =>
      omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false)
    )!;
    expect(read.shown).toBeCloseTo(learnedRead.shown, 9);
    expect(read.bets).toBeCloseTo(learnedRead.bets, 9);
    expect(read.source).toBe('person');
    expect(read.window).toMatchObject({
      recentHours: 72,
      longDays: 30,
      halfLifeDays: 30,
      hands: 10,
    });
    const own = omahaBetReadWithLongWindow(true, () =>
      omahaBetReadOwnCellOf(VILLAIN, 'plo5', 'river', MID, false)
    )!;
    expect(own.window?.longDays).toBe(30);
  });

  it('3. age and sample: one half-life counts one half; a forgotten hand counts almost nothing (no clamp)', () => {
    expect(opponentRecordAgeWeight(0, 30)).toBe(1);
    expect(opponentRecordAgeWeight(30 * DAY, 30)).toBeCloseTo(0.5, 12);
    expect(opponentRecordAgeWeight(-DAY, 30)).toBe(1);
    seed('plo5', 0);
    loadLong(8, 30);
    const r = omahaBetReadWithLongWindow(true, () =>
      omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false)
    )!;
    expect(r.shown).toBeCloseTo(4, 9);
    // 8 bets 300 days old at a 30-day half-life weigh 8 / 1024: below the minimum sample, the people prior decides
    omahaBetReadReset();
    seed('plo5', 0);
    const node = turn('plo5', CATCH5, BOARD5, 40);
    const off = decideMany(node, ON);
    loadLong(8, 300);
    const old = omahaBetReadWithLongWindow(true, () =>
      omahaBetReadOf(VILLAIN, 'plo5', 'river', MID, false)
    )!;
    expect(old.shown).toBeCloseTo(8 / 1024, 9);
    expect(old.source).toBe('population');
    expect(decideMany(node, LONG_ON).map(actionOf)).toEqual(off.map(actionOf));
  });

  it('4. a hand the recent store holds is not counted twice; the layer refuses another clock', () => {
    seed('plo5', 0);
    const h = handOf('dup-1', 'plo5', VILLAIN, AIR5, BOARD5, MID, { street: 'river' });
    expect(omahaBetReadLearn(h)).toBe(true);
    const b = omahaBetReadLongBuilder(WINDOW)!;
    expect(
      b.add([
        {
          handKey: 'dup-1',
          atMs: NOW,
          variant: 'plo5',
          speed: null,
          incs: omahaBetReadIncrementsOf(h),
        },
      ])
    ).toBe(0);
    expect(b.commit().hands).toBe(0);
    expect(OMAHA_BET_READ_DECAY).toBe(1);
    expect(OMAHA_BET_READ_POP_DECAY).toBe(1);
    omahaBetReadFitDecay(0.99, 1);
    try {
      expect(omahaBetReadLongBuilder(WINDOW)).toBeNull();
    } finally {
      omahaBetReadFitDecay(OMAHA_BET_READ_DECAY, OMAHA_BET_READ_POP_DECAY);
    }
  });

  it("hold'em: the layer adds region counts; outside the frame the cell is the recent one and JSON never carries the window", () => {
    holdemBetReadNote(VILLAIN, 'x', 1, 2);
    const hb = holdemBetReadLongBuilder(WINDOW);
    hb.add([
      {
        handKey: 'h-1',
        atMs: NOW,
        incs: {
          river: { userId: VILLAIN, line: 'x', size: 1, region: 2, shown: true },
          turn: null,
          barrel: null,
        },
      },
      {
        handKey: 'h-2',
        atMs: NOW - 30 * DAY,
        incs: {
          river: { userId: VILLAIN, line: 'x', size: 1, region: 4, shown: true },
          turn: null,
          barrel: null,
        },
      },
    ]);
    hb.commit();
    const ratio = 0.5; // size cell 1
    const off = holdemBetReadOf(VILLAIN, 'x', ratio)!;
    expect(off[2]).toBe(1);
    expect(off.window).toBeUndefined();
    const on = holdemBetReadWithLongWindow(true, () => holdemBetReadOf(VILLAIN, 'x', ratio))!;
    expect(on[2]).toBe(2);
    expect(on[4]).toBeCloseTo(0.5, 12);
    expect(on.window?.longDays).toBe(30);
    expect(JSON.stringify(on)).toBe(JSON.stringify([...on]));
  });

  it('5. the durable row codec: round trip, and every malformed row refused', () => {
    const h = handOf('row-1', 'plo5', VILLAIN, AIR5, BOARD5, MID, { street: 'river' });
    const row = ownRecordRowOf('row-1', 'plo5', NOW, null, omahaBetReadIncrementsOf(h))!;
    const back = ownRecordStoredHandsOf([JSON.parse(JSON.stringify(row))]);
    expect(back.refused).toBe(0);
    expect(back.omaha[0]!.incs).toEqual(omahaBetReadIncrementsOf(h));
    const bad = [
      null,
      { ...row, version: 2 },
      { ...row, family: 'plo6' },
      { ...row, increments: { o: [{ userId: VILLAIN, street: 'river' }] } },
      {
        ...row,
        increments: {
          o: [
            {
              ...omahaBetReadIncrementsOf(h)[0],
              bet: { bucket: 'huge', shown: true, value: false },
            },
          ],
        },
      },
      {
        ...row,
        family: 'nlh',
        increments: {
          h: {
            river: { userId: VILLAIN, line: 'q', size: 1, region: 1, shown: true },
            turn: null,
            barrel: null,
          },
        },
      },
    ];
    expect(ownRecordStoredHandsOf(bad).refused).toBe(bad.length);
    // the settings: the default (3 days) and anything out of range is no long layer
    expect(opponentRecordWindowOf({})).toBeNull();
    expect(opponentRecordWindowOf({ opponentRecordWindowDays: 3 })).toBeNull();
    expect(opponentRecordWindowOf({ opponentRecordWindowDays: 121 })).toBeNull();
    expect(opponentRecordWindowOf({ opponentRecordWindowDays: 30 })).toEqual({
      longDays: 30,
      halfLifeDays: 30,
    });
    expect(
      opponentRecordWindowOf({ opponentRecordWindowDays: 30, opponentRecordHalfLifeDays: 7 })
    ).toEqual({ longDays: 30, halfLifeDays: 7 });
  });

  it('the receipt: a decision that read long-layer counts fires own_record_long_window_read_omaha_seen; off, none', () => {
    seed('plo5', 0);
    loadLong(10, 0);
    const node = turn('plo5', CATCH5, BOARD5, 40);
    seedFastRandom(1);
    drainFires();
    HorseLogic.decide(node.hero, node.gs as never, 'balanced', {}, {
      telemetry: true,
      mind: true,
      ...LONG_ON,
    } as never);
    const onFires = drainFires();
    HorseLogic.decide(node.hero, node.gs as never, 'balanced', {}, {
      telemetry: true,
      mind: true,
      ...ON,
    } as never);
    const offFires = drainFires();
    const count = (f: unknown) =>
      JSON.stringify(f).split('own_record_long_window_read_omaha_seen').length - 1;
    expect(count(onFires)).toBeGreaterThan(0);
    expect(count(offFires)).toBe(0);
  });
});
