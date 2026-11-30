/**
 * LAW: THE TURN RANGE PROTECTION IS CHEAP WHERE IT APPLIES (PLO-OWNER lead-11 lane l11-river 2026-11-29,
 * omahaStrongHandCheckIsPriced v2). Where the final turn answer is a heads-up single-raised bet with nothing to call
 * the option adds one card-impact turn read at the bet's amount and closed-form river terms. This law measures the
 * engine's own decide on those states, on against off, telemetry off (the live decision) and on, the way
 * theServerSuiteAssertsNoTightWallClockBound requires (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import type { Card, CardRank, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { omahaStrongHandCheckRangeSpot } from './HorseOmahaStrongHandCheckRange.js';

const RATIO = 3;
const OPTION = 'omahaStrongHandCheckIsPriced';
const MIN_APPLICABLE = 10;
const SUIT: Record<string, Card['suit']> = {
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
  s: 'spades',
} as Record<string, Card['suit']>;
const cards = (t: string): Card[] =>
  Array.from({ length: t.length / 2 }, (_, i) => ({
    rank: t[2 * i] as CardRank,
    suit: SUIT[t[2 * i + 1]],
  }));
function state(variant: string, hole: string, board: string, ip: boolean) {
  const heroSeat = ip ? 2 : 1;
  const mk = (seat: number): SeatPlayer =>
    ({
      seat,
      user_id: seat === heroSeat ? 'hero' : 'villain-cost',
      username: `p${seat}`,
      stack: 370,
      bet: 0,
      totalInvested: 30,
      cards: seat === heroSeat ? cards(hole) : [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: seat === heroSeat,
    }) as SeatPlayer;
  const players = [mk(1), mk(2)];
  const history: Array<Record<string, unknown>> = [
    { stage: 'preflop', seat: 2, userId: 'x', action: 'raise', amount: 15 },
    { stage: 'preflop', seat: 1, userId: 'x', action: 'call', amount: 13 },
    { stage: 'flop', seat: 1, userId: 'x', action: 'check', amount: 0 },
    { stage: 'flop', seat: 2, userId: 'x', action: 'bet', amount: 15 },
    { stage: 'flop', seat: 1, userId: 'x', action: 'call', amount: 15 },
  ];
  if (ip)
    history.push({ stage: 'turn', seat: 1, userId: 'villain-cost', action: 'check', amount: 0 });
  const gs = {
    players,
    communityCards: cards(board),
    pot: 60,
    currentBet: 0,
    toCall: 0,
    minRaiseTo: 2,
    maxRaiseTo: 60,
    legalActions: ['check', 'bet', 'all_in'],
    stage: 'turn',
    gameVariant: variant,
    bettingStructure: 'pot_limit',
    gameMode: 'cash',
    bigBlind: 2,
    dealerSeat: 2,
    actionHistory: history.map((a, k) => ({ ...a, timestamp: k })),
  } as unknown as HorseGameStateV2;
  return { hero: players[heroSeat - 1], gs };
}
const HOLES = [
  'AsAd8c6hKd',
  'Ac7s5d4hJc',
  'KhKc9d9h2s',
  '7c7h6d5s4c',
  'QsJsTd9hAh',
  '8d8s3c3s2h',
  'AhKh4c4d9s',
  'JcTc9s8sQd',
];
const BOARDS = ['Ah7d2c9s', 'Kd8c4h4s', 'Qh9h5c2d', 'Js8d7c3h'];
function decide(s: ReturnType<typeof state>, on: boolean, telemetry: boolean) {
  seedFastRandom(11);
  HorseMind.reset();
  return HorseLogic.decide(s.hero, JSON.parse(JSON.stringify(s.gs)), 'balanced', {}, {
    observeMind: false,
    omahaFacingBetEv: true,
    telemetry,
    ...(on ? { [OPTION]: true } : {}),
  } as never);
}

describe('LAW: the turn range protection is cheap where it applies', () => {
  const applicable = HOLES.flatMap((h) =>
    BOARDS.flatMap((b) =>
      (['plo5', 'plo4'] as const).flatMap((v) =>
        [false, true].map((ip) => state(v, v === 'plo4' ? h.slice(0, 8) : h, b, ip))
      )
    )
  ).filter((s) => {
    if (!omahaStrongHandCheckRangeSpot(s.hero, s.gs)) return false;
    const d = decide(s, false, false);
    return d.action === 'bet' || d.action === 'all_in';
  });

  it('the measured states are ones the option prices', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`heads-up single-raised turn bet, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const s of applicable) decide(s, true, telemetry);
        },
        () => {
          for (const s of applicable) decide(s, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[turn range protection telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
