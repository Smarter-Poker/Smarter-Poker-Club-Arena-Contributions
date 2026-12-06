/**
 * LAW: OMAHA RECENCY AND REGIME-SHIFT ADAPTATION IS BOUNDED IN COST WHERE IT APPLIES
 * (2026-12-06 horse-recency: omahaOwnRecordIsRecencyWeighted, omahaRiverFreqIsRecencyBlended,
 * omahaRiverOpeningIsRecencyAndRaisePriced).
 *
 * Measured on real committed river facing-bet and river opening decisions where each option reads its recency record,
 * through the engine's own decide, on against off, telemetry off and on, with src/testing/relativeCost.ts (paired
 * rounds, never a raw wall-clock bound): on costs at most RATIO times off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaBetReadLearn,
  omahaBetReadReset,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import {
  decideRiverFreq,
  RIVER_FREQ_BASE,
  riverFreqStates,
} from './HorseOmahaRiverFrequencyPrior.test-support.js';
import { omahaLifetimeStreetRecordHudProvider } from './opponentHud/OmahaTurn4bHudProviders.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const RATIO = 4;
const MEASURED_DECISIONS = 30;
const MIN_APPLICABLE = 15;
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
};

afterEach(() => {
  drainFires();
  omahaBetReadReset();
  clearDecisionHud();
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  HorseMind.reset();
});

function seedBetReadFor(villains: readonly string[]): void {
  const board = cards('KhQs8d7c3h');
  const set = cards('KdKcAs4d2h');
  const air = cards('Js9c6h5d2s');
  const mk = (key: string, v: string, uid: string, c: Card[]): OmahaBetReadHand => ({
    handKey: key,
    variant: v,
    mode: 'cash',
    actions: [
      { stage: 'preflop', userId: uid, action: 'raise', amount: 6, origin: 'player' },
      { stage: 'preflop', userId: `c-${key}`, action: 'call', amount: 6, origin: 'player' },
      { stage: 'flop', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: uid, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: uid, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: uid, action: 'bet', amount: 8, origin: 'player' },
      { stage: 'river', userId: `c-${key}`, action: 'call', amount: 8, origin: 'player' },
    ] as OmahaBetReadAction[],
    board,
    shown: new Map([
      [uid, c],
      [`c-${key}`, cards(v === 'plo4' ? '2c3d4h5s' : '2c3d4h5s6c')],
    ]),
    showdown: [
      { user_id: uid, mucked: false },
      { user_id: `c-${key}`, mucked: false },
    ],
  });
  for (const v of ['plo4', 'plo5']) {
    for (let i = 0; i < 20; i++) omahaBetReadLearn(mk(`pop-${v}-${i}`, v, `p-${i}`, set));
    for (const uid of villains) {
      for (let i = 0; i < 12; i++) omahaBetReadLearn(mk(`old-${v}-${uid}-${i}`, v, uid, air));
      for (let i = 0; i < 8; i++) omahaBetReadLearn(mk(`new-${v}-${uid}-${i}`, v, uid, set));
    }
  }
}

describe('LAW: Omaha recency and regime-shift adaptation is cheap where it applies', () => {
  enableBrainTelemetry();
  const riverFreqOn = {
    ...RIVER_FREQ_BASE,
    omahaRiverBetPriorReadsHisFrequency: true,
    omahaRiverFreqIsRecencyBlended: true,
  };
  const riverFreqBase = {
    ...RIVER_FREQ_BASE,
    omahaRiverBetPriorReadsHisFrequency: true,
  };
  const applicableRiver = riverFreqStates()
    .filter((s) =>
      withDecisionFireScope(() =>
        decideRiverFreq(s, riverFreqOn, true, { bets: 18, opps: 100 })
      ).fired.has('omaha_river_freq_recency_read')
    )
    .slice(0, MEASURED_DECISIONS);

  it('the measured river facing-bet states are ones the options actually read', () => {
    expect(applicableRiver.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true]) {
    it(`omahaRiverFreqIsRecencyBlended (telemetry ${telemetry ? 'on' : 'off'}): on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const s of applicableRiver)
            decideRiverFreq(s, riverFreqOn, telemetry, { bets: 18, opps: 100 });
        },
        () => {
          for (const s of applicableRiver)
            decideRiverFreq(s, riverFreqBase, telemetry, { bets: 18, opps: 100 });
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[omahaRiverFreqIsRecencyBlended telemetry ${telemetry ? 'on' : 'off'}] ${applicableRiver.length} decisions: on ${(cost.subjectMs / applicableRiver.length).toFixed(2)} ms, off ${(cost.referenceMs / applicableRiver.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);

    it(`omahaOwnRecordIsRecencyWeighted (telemetry ${telemetry ? 'on' : 'off'}): on costs a bounded multiple of off`, () => {
      const villains = [
        ...new Set(
          applicableRiver.flatMap((s) =>
            (s.gs.players ?? [])
              .filter((p) => p.seat !== s.player.seat && !p.is_folded)
              .map((p) => p.user_id)
          )
        ),
      ].slice(0, 6);
      seedBetReadFor(villains);
      const onOpts = {
        omahaFacingBetEv: true,
        omahaFacingBetPriorIsPeopleMeasured: true,
        omahaOwnRecordIsRecencyWeighted: true,
        mind: true,
        telemetry,
      };
      const offOpts = {
        omahaFacingBetEv: true,
        omahaFacingBetPriorIsPeopleMeasured: true,
        omahaOwnRecordIsRecencyWeighted: false,
        mind: true,
        telemetry,
      };
      const cost = measureRelativeCost(
        () => {
          for (const s of applicableRiver) {
            seedFastRandom(7);
            HorseLogic.decide(s.player, s.gs, 'grinder' as never, {} as never, onOpts as never);
          }
        },
        () => {
          for (const s of applicableRiver) {
            seedFastRandom(7);
            HorseLogic.decide(s.player, s.gs, 'grinder' as never, {} as never, offOpts as never);
          }
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[omahaOwnRecordIsRecencyWeighted telemetry ${telemetry ? 'on' : 'off'}] ${applicableRiver.length} decisions: on ${(cost.subjectMs / applicableRiver.length).toFixed(2)} ms, off ${(cost.referenceMs / applicableRiver.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);

    it(`omahaRiverOpeningIsRecencyAndRaisePriced (telemetry ${telemetry ? 'on' : 'off'}): on costs a bounded multiple of off`, () => {
      const T0 = Date.UTC(2026, 11, 5, 18, 0, 0);
      const villain = '10000000-0000-4000-8000-00000000fast';
      HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
      installDecisionHud({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: 'plo5',
        pri: {},
        opp: {
          [villain]: {
            hands: 500,
            lc: { 'r.fb.sm.hu': [100, 70], 'r.fb.bg.hu': [100, 75] },
            eff: { 'r.fb.sm.hu': [40, 20], 'r.fb.bg.hu': [40, 22], 'r.rBet.hu': [50, 15] },
            rc: {},
            ss: {
              at: T0 - 30_000,
              m: 1,
              sW: 10,
              sSw: 0,
              n: 10,
              f: 0,
              st: { 'r.fb.sm.hu': [10, 0], 'r.fb.bg.hu': [10, 0] },
            },
          },
        },
      });
      const spots: Array<{ hero: SeatPlayer; gs: HorseGameStateV2 }> = [];
      const boards = [
        'QhJs8d5c3s',
        'QsJh9c4d3s',
        'KdJh8s5c3d',
        'QdJc9h4s3c',
        'KhTc7d4s2c',
        'Jd9s6h4c2d',
      ];
      const holes = ['AsKs9d6c2h', 'AdKd7c5s2d', 'AsQs6d4c2h'];
      for (const b of boards) {
        const bSet = new Set(b.match(/../g));
        for (const h of holes) {
          if (h.match(/../g)!.some((x) => bSet.has(x))) continue;
          const hero = {
            seat: 1,
            user_id: 'hero-fast',
            username: 'h',
            stack: 300,
            bet: 0,
            totalInvested: 30,
            cards: cards(h),
            is_folded: false,
            is_all_in: false,
            is_sitting_out: false,
            is_horse: true,
          } as never as SeatPlayer;
          const opp = {
            seat: 2,
            user_id: villain,
            username: 'v',
            stack: 300,
            bet: 0,
            totalInvested: 30,
            cards: [],
            is_folded: false,
            is_all_in: false,
            is_sitting_out: false,
            is_horse: false,
          } as never as SeatPlayer;
          const gs = {
            players: [hero, opp],
            communityCards: cards(b),
            pot: 60,
            currentBet: 0,
            toCall: 0,
            minRaise: 2,
            stage: 'river',
            gameVariant: 'plo5',
            bigBlind: 2,
            smallBlind: 1,
            dealerSeat: 1,
            gameMode: 'cash',
            format: 'cash',
            actionHistory: [
              {
                seat: 1,
                userId: 'hero-fast',
                action: 'raise',
                amount: 6,
                stage: 'preflop',
                timestamp: T0 - 4000,
              },
              {
                seat: 2,
                userId: villain,
                action: 'call',
                amount: 6,
                stage: 'preflop',
                timestamp: T0 - 3500,
              },
              {
                seat: 2,
                userId: villain,
                action: 'check',
                amount: 0,
                stage: 'flop',
                timestamp: T0 - 3000,
              },
              {
                seat: 1,
                userId: 'hero-fast',
                action: 'check',
                amount: 0,
                stage: 'flop',
                timestamp: T0 - 2500,
              },
              {
                seat: 2,
                userId: villain,
                action: 'check',
                amount: 0,
                stage: 'turn',
                timestamp: T0 - 2000,
              },
              {
                seat: 1,
                userId: 'hero-fast',
                action: 'check',
                amount: 0,
                stage: 'turn',
                timestamp: T0 - 1500,
              },
              {
                seat: 2,
                userId: villain,
                action: 'check',
                amount: 0,
                stage: 'river',
                timestamp: T0 - 1000,
              },
            ],
          } as never as HorseGameStateV2;
          spots.push({ hero, gs });
        }
      }
      expect(spots.length).toBeGreaterThanOrEqual(10);
      const base = {
        omahaCardImpact: true,
        omahaRiverValueBetInPositionIsPriced: true,
        omahaRiverBluffIsPricedOnBlockers: true,
        omahaRiverBluffIsPricedOnPeopleFolds: true,
        omahaRiverBluffRollIsPriced: true,
        mind: true,
        telemetry,
      };
      const cost = measureRelativeCost(
        () => {
          for (const sp of spots) {
            seedFastRandom(7);
            HorseLogic.decide(
              sp.hero,
              sp.gs,
              'grinder' as never,
              {} as never,
              { ...base, omahaRiverOpeningIsRecencyAndRaisePriced: true } as never
            );
          }
        },
        () => {
          for (const sp of spots) {
            seedFastRandom(7);
            HorseLogic.decide(
              sp.hero,
              sp.gs,
              'grinder' as never,
              {} as never,
              { ...base, omahaRiverOpeningIsRecencyAndRaisePriced: false } as never
            );
          }
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[omahaRiverOpeningIsRecencyAndRaisePriced telemetry ${telemetry ? 'on' : 'off'}] ${spots.length} decisions: on ${(cost.subjectMs / spots.length).toFixed(2)} ms, off ${(cost.referenceMs / spots.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
  }
});
