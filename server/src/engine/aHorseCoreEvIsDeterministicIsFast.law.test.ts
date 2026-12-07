/**
 * LAW: horseCoreEvIsDeterministic IS BOUNDED IN COST WHERE IT APPLIES (2026-12-06 Mandate #1).
 *
 * Measured on real NLH and PLO4/PLO5 decisions through HorseLogic.decide, on against off,
 * telemetry off and on, using paired rounds via src/testing/relativeCost.ts (never raw
 * wall-clock assertions): on costs at most RATIO (4) times off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';

const RATIO = 4;
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2) {
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  }
  return out;
};

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
const FIXED_TIME_MS = Date.UTC(2026, 11, 6, 12, 0, 0);

interface Case {
  key: string;
  player: SeatPlayer;
  gs: HorseGameStateV2;
  extraOpts?: Record<string, unknown>;
}

function buildCases(): Case[] {
  const out: Case[] = [];
  const nlhSpots: Array<[string, string, 'flop' | 'turn' | 'river', number, number]> = [
    ['AsKs', 'Kd7c2s', 'flop', 40, 0],
    ['AhQh', 'Qd8c3s4h', 'turn', 50, 0],
    ['JdTd', 'Js9h4d2c7s', 'river', 80, 40],
    ['Ac9c', 'Kc7c2d', 'flop', 30, 15],
    ['KhQd', 'Qc8s3d6h2s', 'river', 60, 0],
  ];
  for (let i = 0; i < 6; i++) {
    for (const [h, b, st, pot, toCall] of nlhSpots) {
      const hero = {
        seat: 1,
        user_id: `cost-nlh-${i}-${st}`,
        username: 'Hero',
        stack: 200,
        bet: 0,
        totalInvested: 6,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        cards: cards(h),
      } as SeatPlayer;
      const villain = {
        seat: 2,
        user_id: `cost-v-${i}`,
        username: 'V',
        stack: 200,
        bet: toCall,
        totalInvested: 6 + toCall,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        cards: [],
      } as SeatPlayer;
      out.push({
        key: `nlh-${i}-${h}-${st}`,
        player: hero,
        gs: {
          stage: st,
          pot,
          currentBet: toCall,
          toCall,
          minRaise: 2,
          bigBlind: 2,
          smallBlind: 1,
          minRaiseTo: toCall > 0 ? toCall * 2 : 2,
          maxRaiseTo: 200,
          dealerSeat: 1,
          communityCards: cards(b),
          players: [hero, villain],
          actionHistory: [
            {
              stage: 'preflop',
              seat: 1,
              userId: hero.user_id,
              action: 'raise',
              amount: 6,
              timestamp: 1000,
            },
            {
              stage: 'preflop',
              seat: 2,
              userId: villain.user_id,
              action: 'call',
              amount: 6,
              timestamp: 2000,
            },
            ...(toCall > 0
              ? [
                  {
                    stage: st,
                    seat: 2,
                    userId: villain.user_id,
                    action: 'bet' as const,
                    amount: toCall,
                    timestamp: 3000,
                  },
                ]
              : [
                  {
                    stage: st,
                    seat: 2,
                    userId: villain.user_id,
                    action: 'check' as const,
                    amount: 0,
                    timestamp: 3000,
                  },
                ]),
          ],
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stateSchemaVersion: 1,
          legalActions: toCall > 0 ? ['fold', 'call', 'raise'] : ['check', 'bet'],
          publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
        } as HorseGameStateV2,
      });
    }
  }
  // PLO4 river nuts + flop/turn value spots with omahaValueSizeIsUnreadable
  for (let i = 0; i < 10; i++) {
    const hero = {
      seat: 1,
      user_id: `cost-plo-${i}`,
      username: 'HeroPlo',
      stack: 400,
      bet: 0,
      totalInvested: 6,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      cards: cards('AsKsQhJc'),
    } as SeatPlayer;
    const villain = {
      seat: 2,
      user_id: `cost-plo-v-${i}`,
      username: 'VPlo',
      stack: 400,
      bet: 0,
      totalInvested: 6,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      cards: [],
    } as SeatPlayer;
    out.push({
      key: `plo4-river-${i}`,
      player: hero,
      gs: {
        stage: 'river',
        pot: 60,
        currentBet: 0,
        toCall: 0,
        minRaise: 2,
        bigBlind: 2,
        smallBlind: 1,
        minRaiseTo: 2,
        maxRaiseTo: 60,
        dealerSeat: 1,
        communityCards: cards('Ts7s3s4d2c'),
        players: [hero, villain],
        actionHistory: [
          {
            stage: 'preflop',
            seat: 1,
            userId: hero.user_id,
            action: 'raise',
            amount: 6,
            timestamp: 1000,
          },
          {
            stage: 'preflop',
            seat: 2,
            userId: villain.user_id,
            action: 'call',
            amount: 6,
            timestamp: 2000,
          },
          {
            stage: 'river',
            seat: 2,
            userId: villain.user_id,
            action: 'check',
            amount: 0,
            timestamp: 3000,
          },
        ],
        gameVariant: 'plo4',
        bettingStructure: 'pot_limit',
        stateSchemaVersion: 1,
        legalActions: ['check', 'bet'],
        publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
      } as HorseGameStateV2,
      extraOpts: {
        omahaNutClassValueSize: true,
        omahaValueSizeIsUnreadable: true,
      },
    });
  }
  return out;
}

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
});

describe('LAW: horseCoreEvIsDeterministic is fast where it applies (ratio <= 4)', () => {
  const cases = buildCases();

  const runBatch = (on: boolean, telemetry: boolean) => {
    if (telemetry) enableBrainTelemetry();
    else disarmBrainTelemetryForTest();
    let count = 0;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      seedFastRandom(harnessStreamSeed(c.key, i));
      const exec = () =>
        HorseLogic.decide(c.player, c.gs, 'grinder', MODS, {
          ...(c.extraOpts ?? {}),
          mind: false,
          telemetry,
          decisionTimeMs: FIXED_TIME_MS,
          horseCoreEvIsDeterministic: on,
        });
      if (telemetry) withDecisionFireScope(exec);
      else exec();
      count++;
    }
    return count;
  };

  it('telemetry off: ON costs at most 4x OFF across NLH and PLO4 spots', () => {
    const res = measureRelativeCost(
      () => runBatch(false, false),
      () => runBatch(true, false),
      { rounds: 5 }
    );
    expect(res.ratio).toBeLessThanOrEqual(RATIO);
  });

  it('telemetry on: ON costs at most 4x OFF across NLH and PLO4 spots', () => {
    const res = measureRelativeCost(
      () => runBatch(false, true),
      () => runBatch(true, true),
      { rounds: 5 }
    );
    expect(res.ratio).toBeLessThanOrEqual(RATIO);
  });
});
