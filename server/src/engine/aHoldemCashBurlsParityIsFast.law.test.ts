/**
 * LAW: NLH CASH BURLS AND WAVE-2 ADAPTATION PARITY ARE BOUNDED IN COST WHERE THEY APPLY
 * (2026-12-06: holdemFacingBetIsTwoSidedAndRecencyPriced, holdemCashAdaptationParityIsPriced).
 *
 * Measured on applicable NLH cash decisions through the engine's own HorseLogic.decide,
 * on against off, telemetry off and on, with src/testing/relativeCost.ts (paired alternating
 * rounds, never a tight wall-clock bound): on costs at most RATIO (4) times off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import {
  holdemBetReadLearn,
  holdemBetReadReset,
  type HoldemBetReadHand,
} from './HorseHoldemBetRead.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const RATIO = 4;
const T0 = Date.UTC(2026, 11, 6, 18, 0, 0);
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2) {
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  }
  return out;
};

type Spot = { hero: SeatPlayer; gs: HorseGameStateV2 };

function mkSeat(seat: number, userId: string, hole: Card[], stack = 200, bet = 0): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `p${seat}`,
    stack,
    bet,
    totalInvested: 12 + bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: seat === 1,
  } as never as SeatPlayer;
}

function buildFacingSpots(villainId: string): Spot[] {
  const boards = [
    'KhQd8c5s2h',
    'AhJd7s4c2d',
    'QsTs6h3d2c',
    'Kc9h7d4s2s',
    'Jd8h5c3s2d',
    'Td9c6d4h2s',
  ];
  const holes = ['QsJs', 'Ks9s', '5c4c', 'As7h'];
  const spots: Spot[] = [];
  for (const b of boards) {
    const bSet = new Set(b.match(/../g));
    for (const h of holes) {
      if (h.match(/../g)!.some((x) => bSet.has(x))) continue;
      const hero = mkSeat(1, 'hero-cost', cards(h), 200, 0);
      const villain = mkSeat(2, villainId, [], 200, 15);
      spots.push({
        hero,
        gs: {
          players: [hero, villain],
          communityCards: cards(b),
          pot: 30,
          currentBet: 15,
          minRaise: 15,
          stage: 'river',
          gameVariant: 'nlh',
          bigBlind: 2,
          smallBlind: 1,
          dealerSeat: 2,
          actionHistory: [
            {
              stage: 'preflop',
              seat: 2,
              userId: villainId,
              action: 'raise',
              amount: 6,
              timestamp: T0 - 40_000,
            },
            {
              stage: 'preflop',
              seat: 1,
              userId: 'hero-cost',
              action: 'call',
              amount: 6,
              timestamp: T0 - 38_000,
            },
            {
              stage: 'flop',
              seat: 1,
              userId: 'hero-cost',
              action: 'check',
              amount: 0,
              timestamp: T0 - 30_000,
            },
            {
              stage: 'flop',
              seat: 2,
              userId: villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 28_000,
            },
            {
              stage: 'turn',
              seat: 1,
              userId: 'hero-cost',
              action: 'check',
              amount: 0,
              timestamp: T0 - 20_000,
            },
            {
              stage: 'turn',
              seat: 2,
              userId: villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 18_000,
            },
            {
              stage: 'river',
              seat: 1,
              userId: 'hero-cost',
              action: 'check',
              amount: 0,
              timestamp: T0 - 10_000,
            },
            {
              stage: 'river',
              seat: 2,
              userId: villainId,
              action: 'bet',
              amount: 15,
              timestamp: T0 - 5_000,
            },
          ],
          gameMode: 'cash',
          format: 'cash',
        } as never as HorseGameStateV2,
      });
    }
  }
  return spots.slice(0, 18);
}

function buildParitySpots(villainId: string): Spot[] {
  const boards = ['KdQc8h3c', 'AhJs7d2s', 'Qs9h6c2d', 'KcTd5s3h', 'Jd8s4c2h', 'Th9d6s3c'];
  const holes = ['As5s', 'Ac4d', 'Ks9c', 'QsJh'];
  const spots: Spot[] = [];
  for (const b of boards) {
    const bSet = new Set(b.match(/../g));
    for (const h of holes) {
      if (h.match(/../g)!.some((x) => bSet.has(x))) continue;
      const hero = mkSeat(1, 'hero-cost', cards(h), 200, 0);
      const villain = mkSeat(2, villainId, [], 200, 0);
      spots.push({
        hero,
        gs: {
          players: [hero, villain],
          communityCards: cards(b),
          pot: 24,
          currentBet: 0,
          minRaise: 2,
          stage: 'turn',
          gameVariant: 'nlh',
          bigBlind: 2,
          smallBlind: 1,
          dealerSeat: 1,
          actionHistory: [
            {
              stage: 'preflop',
              seat: 1,
              userId: 'hero-cost',
              action: 'raise',
              amount: 6,
              timestamp: T0 - 40_000,
            },
            {
              stage: 'preflop',
              seat: 2,
              userId: villainId,
              action: 'call',
              amount: 6,
              timestamp: T0 - 38_000,
            },
            {
              stage: 'flop',
              seat: 2,
              userId: villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 30_000,
            },
            {
              stage: 'flop',
              seat: 1,
              userId: 'hero-cost',
              action: 'bet',
              amount: 6,
              timestamp: T0 - 28_000,
            },
            {
              stage: 'flop',
              seat: 2,
              userId: villainId,
              action: 'call',
              amount: 6,
              timestamp: T0 - 25_000,
            },
            {
              stage: 'turn',
              seat: 2,
              userId: villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 10_000,
            },
          ],
          gameMode: 'cash',
          format: 'cash',
        } as never as HorseGameStateV2,
      });
    }
  }
  return spots.slice(0, 18);
}

function seedVillainRecord(villainId: string): void {
  const board = cards('KhQd8c5s2h');
  const mk = (key: string, hole: Card[], at: number): HoldemBetReadHand => ({
    handKey: key,
    variant: 'nlh',
    mode: 'cash',
    actions: [
      { stage: 'preflop', userId: villainId, action: 'raise', amount: 6, origin: 'player' },
      { stage: 'preflop', userId: `c-${key}`, action: 'call', amount: 6, origin: 'player' },
      { stage: 'flop', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: villainId, action: 'bet', amount: 6, origin: 'player' },
      { stage: 'river', userId: `c-${key}`, action: 'call', amount: 6, origin: 'player' },
    ],
    board,
    shown: new Map([
      [villainId, hole],
      [`c-${key}`, cards('As2c')],
    ]),
    showdown: [
      { user_id: villainId, mucked: false },
      { user_id: `c-${key}`, mucked: false },
    ],
    handTimestampMs: at,
  });
  for (let i = 0; i < 8; i++)
    holdemBetReadLearn(mk(`old-${i}`, cards('7c3d'), T0 - 36 * 3_600_000 + i * 60_000));
  for (let i = 0; i < 8; i++)
    holdemBetReadLearn(mk(`new-${i}`, cards('KdKc'), T0 - 600_000 + i * 60_000));
}

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  clearDecisionHud();
  HorseMind.reset();
});

describe('LAW: NLH cash Burls and Wave-2 parity options are cheap where they apply', () => {
  enableBrainTelemetry();

  const villainId = '10000000-0000-4000-8000-0000nlhfast1';
  const facingSpots = buildFacingSpots(villainId);
  const paritySpots = buildParitySpots(villainId);

  it('the measured spots are applicable decisions the options actually enter', () => {
    seedVillainRecord(villainId);
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'nlh',
      pri: {},
      opp: {
        [villainId]: {
          hands: 300,
          lc: {
            'r.b1.hu': [100, 18],
            't.fb.sm.hu': [100, 65],
            't.fb.bg.hu': [100, 68],
          },
          eff: {
            'r.b1.hu': [40, 7],
            't.fb.sm.hu': [40, 28],
            't.fb.bg.hu': [40, 30],
            'f.rBet.hu': [40, 12],
          },
          rc: {},
          ss: {
            at: T0 - 30_000,
            m: 1,
            sW: 10,
            sSw: 0,
            n: 10,
            f: 7,
            st: { 't.fb.sm.hu': [8, 6], 't.fb.bg.hu': [8, 6] },
          },
        },
      },
    });
    let facingHits = 0;
    for (const s of facingSpots) {
      const res = withDecisionFireScope(() => {
        seedFastRandom(7);
        return HorseLogic.decide(s.hero, s.gs, 'balanced', {}, {
          mind: true,
          telemetry: true,
          decisionTimeMs: T0,
          holdemFacingBetIsTwoSidedAndRecencyPriced: true,
        } as never);
      });
      if (
        res.fired.has('holdem_facing_bet_two_sided_fold') ||
        res.fired.has('holdem_facing_bet_two_sided_call') ||
        res.fired.has('holdem_facing_bet_two_sided_stands')
      ) {
        facingHits++;
      }
    }
    expect(facingHits).toBeGreaterThanOrEqual(12);
    expect(paritySpots.length).toBeGreaterThanOrEqual(12);
  });

  for (const telemetry of [false, true]) {
    it(`holdemFacingBetIsTwoSidedAndRecencyPriced (telemetry ${telemetry ? 'on' : 'off'}): on costs a bounded multiple of off`, () => {
      seedVillainRecord(villainId);
      installDecisionHud({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: 'nlh',
        pri: {},
        opp: {
          [villainId]: {
            hands: 300,
            lc: { 'r.b1.hu': [100, 18] },
            eff: { 'r.b1.hu': [40, 7] },
            rc: {},
          },
        },
      });
      const onOpts = {
        mind: true,
        telemetry,
        decisionTimeMs: T0,
        holdemFacingBetIsTwoSidedAndRecencyPriced: true,
      };
      const offOpts = {
        mind: true,
        telemetry,
        decisionTimeMs: T0,
        holdemFacingBetIsTwoSidedAndRecencyPriced: false,
      };
      const cost = measureRelativeCost(
        () => {
          for (const s of facingSpots) {
            seedFastRandom(7);
            HorseLogic.decide(s.hero, s.gs, 'balanced', {}, onOpts as never);
          }
        },
        () => {
          for (const s of facingSpots) {
            seedFastRandom(7);
            HorseLogic.decide(s.hero, s.gs, 'balanced', {}, offOpts as never);
          }
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[holdemFacingBetIsTwoSidedAndRecencyPriced telemetry ${telemetry ? 'on' : 'off'}] ${facingSpots.length} decisions: on ${(cost.subjectMs / facingSpots.length).toFixed(2)} ms, off ${(cost.referenceMs / facingSpots.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);

    it(`holdemCashAdaptationParityIsPriced (telemetry ${telemetry ? 'on' : 'off'}): on costs a bounded multiple of off`, () => {
      installDecisionHud({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: 'nlh',
        pri: {},
        opp: {
          [villainId]: {
            hands: 300,
            lc: { 't.fb.sm.hu': [100, 65], 't.fb.bg.hu': [100, 68] },
            eff: { 't.fb.sm.hu': [40, 28], 't.fb.bg.hu': [40, 30], 'f.rBet.hu': [40, 12] },
            rc: {},
            ss: {
              at: T0 - 30_000,
              m: 1,
              sW: 10,
              sSw: 0,
              n: 10,
              f: 7,
              st: { 't.fb.sm.hu': [8, 6], 't.fb.bg.hu': [8, 6] },
            },
          },
        },
      });
      const onOpts = {
        mind: true,
        telemetry,
        decisionTimeMs: T0,
        holdemTurnBluffIsPricedOnPeople: true,
        holdemCashAdaptationParityIsPriced: true,
      };
      const offOpts = {
        mind: true,
        telemetry,
        decisionTimeMs: T0,
        holdemTurnBluffIsPricedOnPeople: true,
        holdemCashAdaptationParityIsPriced: false,
      };
      const cost = measureRelativeCost(
        () => {
          for (const s of paritySpots) {
            seedFastRandom(19);
            HorseLogic.decide(s.hero, s.gs, 'balanced', {}, onOpts as never);
          }
        },
        () => {
          for (const s of paritySpots) {
            seedFastRandom(19);
            HorseLogic.decide(s.hero, s.gs, 'balanced', {}, offOpts as never);
          }
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[holdemCashAdaptationParityIsPriced telemetry ${telemetry ? 'on' : 'off'}] ${paritySpots.length} decisions: on ${(cost.subjectMs / paritySpots.length).toFixed(2)} ms, off ${(cost.referenceMs / paritySpots.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
  }
});
