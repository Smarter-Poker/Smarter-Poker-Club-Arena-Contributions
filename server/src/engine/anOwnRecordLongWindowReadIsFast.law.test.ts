/**
 * LAW: THE OWN-RECORD LONG WINDOW IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-12 lane INFRA 2026-12-01,
 * omahaOwnRecordReadsLongWindow and holdemOwnRecordReadsLongWindow). With the option on and a long layer loaded, a
 * decision enters one frame and each read of the per-opponent record adds one row of the long layer to the recent
 * row (a few dozen additions). Measured on real-shaped river decisions that read the record (a bluff catcher facing a
 * two-thirds-pot bet, the per-opponent read on), the engine's own decide, on against off, telemetry off and on
 * (src/testing/relativeCost.ts): on costs at most RATIO times off. The layer's one-off build is measured by the
 * worker (latency scope own_record_long_layer_build / _slice), never on a decision.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { drainFires } from './BrainTelemetry.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  omahaBetReadIncrementsOf,
  omahaBetReadLearn,
  omahaBetReadLongBuilder,
  omahaBetReadReset,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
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
const RATIO = 1.5;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

describe('LAW: the own-record long window is cheap where it applies', () => {
  omahaBetReadReset();
  seed('plo5', 0);
  const b = omahaBetReadLongBuilder({
    longDays: 30,
    halfLifeDays: 30,
    throughMs: NOW,
    nowMs: NOW,
  })!;
  b.add(
    Array.from({ length: 200 }, (_, i) => {
      const h = handOf(
        `c-${i}`,
        'plo5',
        i % 2 ? VILLAIN : `p${i % 30}`,
        i % 3 ? AIR5 : SET5,
        BOARD5,
        MID,
        {
          street: 'river',
        }
      );
      return {
        handKey: h.handKey,
        atMs: NOW - (i % 30) * DAY,
        variant: 'plo5',
        speed: null,
        incs: omahaBetReadIncrementsOf(h),
      };
    })
  );
  b.commit();
  const nodes = [30, 40, 50, 60].flatMap((bet) =>
    ['QhJd4c5s2d', 'QdJh4s5c2c', 'Kc9d4c5s2d'].map((hole) => turn('plo5', hole, BOARD5, bet))
  );
  const decideAll = (opts: Record<string, unknown>, telemetry: boolean) => {
    for (const n of nodes) {
      seedFastRandom(7);
      HorseMind.reset();
      HorseLogic.decide(n.hero, n.gs as never, 'balanced', {}, {
        telemetry,
        mind: true,
        ...opts,
      } as never);
    }
  };
  for (const telemetry of [false, true])
    it(`record-reading river decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () =>
          decideAll(
            { ...ON, omahaOwnRecordReadsLongWindow: true, holdemOwnRecordReadsLongWindow: true },
            telemetry
          ),
        () => decideAll(ON, telemetry),
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[own-record long window telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(3)} ms, off ${(cost.referenceMs / nodes.length).toFixed(3)} ms per decision, ratio ${cost.ratio.toFixed(3)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
