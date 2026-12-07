/**
 * LAW: OMAHA WAVE 2 ADAPTATION OPTIONS ARE BOUNDED IN COST WHERE THEY APPLY
 * (2026-12-06 horse-recency-wave2: omahaSmallBetRangeIsProtected, omahaHudReadsAreRecencyBlended,
 * omahaDeepTurnRealizationIsDynamic, omahaBetSizeReadsFoldElasticity, omahaSeatRelativeAggressionIsPriced).
 *
 * Measured through HorseLogic.decide, ON against OFF, telemetry off and on, using src/testing/relativeCost.ts
 * (paired rounds, never a raw wall-clock bound): ON costs at most RATIO times OFF.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { omahaLifetimeStreetRecordHudProvider } from './opponentHud/OmahaTurn4bHudProviders.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const RATIO = 4;
const N = 24;
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
};

afterEach(() => {
  drainFires();
  clearDecisionHud();
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  HorseMind.reset();
});

function installWave2Hud(): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'plo5',
    pri: {},
    opp: {
      'v-cost': {
        hands: 600,
        eff: {
          'pf.3bet': [300, 66],
          'f.stab.hu': [200, 130],
          'f.rBet.hu': [200, 58],
          'f.fBet.s': [200, 24],
          'f.rBet.s': [200, 72],
          'f.fBet.m': [200, 110],
          'f.rBet.m': [200, 10],
          'f.fBet.l': [200, 116],
          'f.rBet.l': [200, 8],
          'r.betCk': [200, 135],
          'r.rBet.hu': [200, 44],
          'r.fb.sm.hu': [40, 4],
          'r.fb.bg.hu': [40, 32],
          'f.fb.sm.hu': [40, 4],
          'f.fb.bg.hu': [40, 32],
        },
        rc: {},
        lc: {
          'r.fb.sm.hu': [40, 4],
          'r.fb.bg.hu': [40, 32],
          'f.fb.sm.hu': [40, 4],
          'f.fb.bg.hu': [40, 32],
          't.fb.sm.hu': [40, 4],
          't.fb.bg.hu': [40, 32],
        },
        ss: {
          at: Date.parse('2026-12-06T12:00:00Z'),
          m: 1,
          sW: 10,
          sSw: 5,
          n: 10,
          f: 5,
          st: { 'r.fb.sm.hu': [12, 1], 'r.fb.bg.hu': [12, 10] },
        },
      },
    },
  });
  HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
}

function makeTurnFacingBetSpot(i: number): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero: SeatPlayer = {
    seat: 1,
    user_id: `h-t-${i}`,
    stack: 400 + (i % 5) * 40,
    bet: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: cards(i % 2 === 0 ? 'Kh9h8c5d2s' : 'AsKsTh7d4c'),
  } as SeatPlayer;
  const vill: SeatPlayer = {
    seat: 2,
    user_id: 'v-cost',
    stack: 400,
    bet: 50,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  } as SeatPlayer;
  return {
    hero,
    gs: {
      stage: 'turn',
      gameVariant: 'plo5',
      gameMode: 'cash',
      pot: 120,
      currentBet: 50,
      bigBlind: 2,
      minRaise: 50,
      dealerSeat: 2,
      communityCards: cards('KdQc7s6s'),
      players: [hero, vill],
      actionHistory: [
        {
          seat: 2,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: Date.parse('2026-12-06T12:10:00Z'),
        },
        {
          seat: 1,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: Date.parse('2026-12-06T12:10:01Z'),
        },
        {
          seat: 1,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: Date.parse('2026-12-06T12:10:02Z'),
        },
        {
          seat: 2,
          stage: 'flop',
          action: 'bet',
          amount: 28,
          timestamp: Date.parse('2026-12-06T12:10:03Z'),
        },
        {
          seat: 1,
          stage: 'flop',
          action: 'call',
          amount: 28,
          timestamp: Date.parse('2026-12-06T12:10:04Z'),
        },
        {
          seat: 1,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: Date.parse('2026-12-06T12:10:05Z'),
        },
        {
          seat: 2,
          stage: 'turn',
          action: 'bet',
          amount: 50,
          timestamp: Date.parse('2026-12-06T12:10:06Z'),
        },
      ],
    } as unknown as HorseGameStateV2,
  };
}

function makeFlopOpenSpot(i: number): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero: SeatPlayer = {
    seat: 1,
    user_id: `h-f-${i}`,
    stack: 400,
    bet: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: cards(i % 2 === 0 ? 'KhKdKsAhQd' : 'AsQh9c4d2s'),
  } as SeatPlayer;
  const vill: SeatPlayer = {
    seat: 2,
    user_id: 'v-cost',
    stack: 400,
    bet: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  } as SeatPlayer;
  return {
    hero,
    gs: {
      stage: 'flop',
      gameVariant: 'plo5',
      gameMode: 'cash',
      pot: 80,
      currentBet: 0,
      bigBlind: 2,
      minRaise: 2,
      dealerSeat: i % 2 === 0 ? 1 : 2,
      communityCards: cards('Kc7d2h'),
      players: [hero, vill],
      actionHistory: [
        {
          seat: 1,
          stage: 'preflop',
          action: 'raise',
          amount: 10,
          timestamp: Date.parse('2026-12-06T12:10:00Z'),
        },
        {
          seat: 2,
          stage: 'preflop',
          action: 'call',
          amount: 10,
          timestamp: Date.parse('2026-12-06T12:10:01Z'),
        },
      ],
    } as unknown as HorseGameStateV2,
  };
}

function makeRiverOpenSpot(i: number): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero: SeatPlayer = {
    seat: 1,
    user_id: `h-r-${i}`,
    stack: 300,
    bet: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: cards(i % 2 === 0 ? '2c3d4h5s6c' : 'AsAdQsJh8d'),
  } as SeatPlayer;
  const vill: SeatPlayer = {
    seat: 2,
    user_id: 'v-cost',
    stack: 300,
    bet: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  } as SeatPlayer;
  return {
    hero,
    gs: {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'cash',
      pot: 100,
      currentBet: 0,
      bigBlind: 2,
      minRaise: 2,
      dealerSeat: 1,
      communityCards: cards('AcKdQhJc9s'),
      players: [hero, vill],
      actionHistory: [
        {
          seat: 1,
          stage: 'preflop',
          action: 'raise',
          amount: 10,
          timestamp: Date.parse('2026-12-06T12:10:00Z'),
        },
        {
          seat: 2,
          stage: 'preflop',
          action: 'call',
          amount: 10,
          timestamp: Date.parse('2026-12-06T12:10:01Z'),
        },
        {
          seat: 2,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: Date.parse('2026-12-06T12:10:06Z'),
        },
      ],
    } as unknown as HorseGameStateV2,
  };
}

function runSuite(
  spots: readonly { hero: SeatPlayer; gs: HorseGameStateV2 }[],
  opts: HorseDecideOpts
): void {
  for (let i = 0; i < spots.length; i++) {
    seedFastRandom(1000 + i);
    HorseLogic.decide(spots[i]!.hero, spots[i]!.gs, 'balanced', {}, opts);
  }
}

describe('LAW: Omaha Wave 2 adaptation options are cheap where they apply', () => {
  enableBrainTelemetry();
  const turnSpots = Array.from({ length: N }, (_, i) => makeTurnFacingBetSpot(i));
  const flopSpots = Array.from({ length: N }, (_, i) => makeFlopOpenSpot(i));
  const riverSpots = Array.from({ length: N }, (_, i) => makeRiverOpenSpot(i));

  const cases: {
    name: string;
    spots: readonly { hero: SeatPlayer; gs: HorseGameStateV2 }[];
    baseOpts: HorseDecideOpts;
    flag: keyof HorseDecideOpts;
  }[] = [
    {
      name: 'omahaSmallBetRangeIsProtected',
      spots: flopSpots,
      baseOpts: {},
      flag: 'omahaSmallBetRangeIsProtected',
    },
    {
      name: 'omahaHudReadsAreRecencyBlended',
      spots: riverSpots,
      baseOpts: {
        omahaOpponentLifetimeHud: true,
        omahaOpponentLifetimeHudDecides: true,
        omahaRiverValueBetInPositionIsPriced: true,
        omahaRiverBluffIsPricedOnPeopleFolds: true,
      },
      flag: 'omahaHudReadsAreRecencyBlended',
    },
    {
      name: 'omahaDeepTurnRealizationIsDynamic',
      spots: turnSpots,
      baseOpts: { omahaFacingBetEv: true, omahaFacingBetPriorIsPeopleMeasured: true },
      flag: 'omahaDeepTurnRealizationIsDynamic',
    },
    {
      name: 'omahaBetSizeReadsFoldElasticity',
      spots: riverSpots,
      baseOpts: {
        omahaRiverValueBetInPositionIsPriced: true,
        omahaRiverBluffIsPricedOnBlockers: true,
        omahaRiverBluffIsPricedOnPeopleFolds: true,
      },
      flag: 'omahaBetSizeReadsFoldElasticity',
    },
    {
      name: 'omahaSeatRelativeAggressionIsPriced',
      spots: flopSpots,
      baseOpts: { omahaOpponentLifetimeHudDecides: true },
      flag: 'omahaSeatRelativeAggressionIsPriced',
    },
  ];

  for (const c of cases) {
    for (const telemetry of [false, true]) {
      it(`${c.name} (telemetry ${telemetry ? 'on' : 'off'}): on costs a bounded multiple of off`, () => {
        installWave2Hud();
        const onOpts: HorseDecideOpts = { ...c.baseOpts, [c.flag]: true, telemetry };
        const offOpts: HorseDecideOpts = { ...c.baseOpts, [c.flag]: false, telemetry };
        const cost = measureRelativeCost(
          () => runSuite(c.spots, onOpts),
          () => runSuite(c.spots, offOpts),
          { warmupRounds: 1, rounds: 3 }
        );
        console.info(
          `[${c.name} telemetry ${telemetry ? 'on' : 'off'}] ${c.spots.length} decisions: on ${(cost.subjectMs / c.spots.length).toFixed(2)} ms, off ${(cost.referenceMs / c.spots.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
        );
        expect(cost.ratio).toBeLessThanOrEqual(RATIO);
      });
    }
  }
}, 600_000);
