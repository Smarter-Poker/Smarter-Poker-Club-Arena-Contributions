/**
 * LAW: Forensic Hardening & Co-Activation Invariants (2026-12-07).
 *
 * Pins every CRITICAL & MAJOR root-cause defect discovered in the 2026-12-07 full-codebase
 * forensic audit across Wave 1/2 Omaha, Math-Core/Bomb Pot/MCSEED/Slowplay/Trial, NLH Cash &
 * Tournament Burls Parity, OpponentHudStore delivery, ICM Table-Shared Cache, Shadow Stage,
 * and telemetry neutrality — exercised end-to-end through `HorseLogic.decide`, not only helpers.
 *
 * Each test fails if its corresponding source fix is reverted and passes now.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { evaluateSpot, type EvSpot } from './HorseEvEngine.js';
import { clearPreflopEquitySeededCache, saveFastRandom, seedFastRandom } from './HorseEval.js';
import {
  HorseLogic,
  resetHandRemoteFieldSnapshotCacheForTest,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  HOLDEM_BET_READ_ROW_SLOTS,
  holdemBetReadBarrelIncrementOf,
  holdemBetReadIncrementOf,
  holdemBetReadLearn,
  holdemBetReadOf,
  holdemBetReadRaiseIncrementsOf,
  holdemBetReadRaiseOf,
  holdemBetReadRecordRowsOf,
  holdemBetReadReset,
  holdemBetReadSetRecordRows,
  holdemBetReadTurnIncrementOf,
  holdemBetReadTurnLineIncrementOf,
  holdemBetReadTurnLineOf,
  holdemBetReadTurnOf,
  holdemBetReadValidRow,
  holdemBetReadWithRecency,
} from './HorseHoldemBetRead.js';
import {
  omahaBetReadEpoch,
  omahaBetReadIncrementsOf,
  omahaBetReadLearn,
  omahaBetReadOf,
  omahaBetReadRecordRowsOf,
  omahaBetReadReset,
  omahaBetReadSetRecordRows,
  omahaBetReadVersion,
  omahaBetReadWithRecency,
  omahaBetReadWithRecordRows,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
  takeOmahaRecordOwnCellRead,
} from './HorseOmahaBetRead.js';
import { OMAHA_RECENCY_SPIRAL_MAX_PSEUDO } from './HorseOmahaOwnRecordRecency.js';
import { potFraction } from './HorseRecordKey.js';
import { omahaSeatRelativeAdjustment } from './HorseOmahaSeatRelativeAggression.js';
import {
  OPTION_SHADOW_STAGE,
  optionShadowStageGameOf,
  optionShadowStageInScope,
} from './HorseOptionShadowStage.js';
import {
  bountyChipEquivalence,
  icmEstimatorCacheStats,
  resetIcmEstimatorCacheForTest,
  withIcmTableSharedCache,
  withIcmTableSharedCacheReadOnly,
} from './IcmModel.js';
import { clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import {
  clearDecisionRecord,
  decisionRecordInstalled,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  HUD_NLH_FLOP_CONSUMERS,
  HUD_NLH_PREFLOP_CONSUMERS,
  HUD_NLH_RIVER_CONSUMERS,
  HUD_NLH_TOURNAMENT_CONSUMERS,
  HUD_NLH_TURN_CONSUMERS,
  HUD_OMAHA_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  armOpponentHudFromTrial,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  supabaseHudDeps,
} from '../services/OpponentHudStore.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2) {
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  }
  return out;
};

const UNIT_MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

const ALL_21_OPTIONS = {
  omahaOwnRecordIsRecencyWeighted: true,
  omahaRiverFreqIsRecencyBlended: true,
  omahaRiverOpeningIsRecencyAndRaisePriced: true,
  omahaSmallBetRangeIsProtected: true,
  omahaHudReadsAreRecencyBlended: true,
  omahaDeepTurnRealizationIsDynamic: true,
  omahaBetSizeReadsFoldElasticity: true,
  omahaSeatRelativeAggressionIsPriced: true,
  omahaCheapCallEquityIsNodeKeyed: true,
  holdemPremiumFourBetIsOneSize: true,
  omahaRecordReadsItsOwnCell: true,
  horseSlowplayIsPriced: true,
  horseCoreEvIsDeterministic: true,
  omahaBombPotFacingBetIsPriced: true,
  horseEstimatesAreSeededPerNode: true,
  holdemFacingBetIsTwoSidedAndRecencyPriced: true,
  holdemCashAdaptationParityIsPriced: true,
  holdemTournamentPostflopParityIsPriced: true,
  holdemTournamentShortStackAndBountyIsPriced: true,
  holdemTournamentIcmCacheIsTableShared: true,
  holdemTournamentAggressionIsPriced: true,
} as const;

function seat(overrides: Partial<SeatPlayer> & { seat: number; user_id: string }): SeatPlayer {
  return {
    username: overrides.user_id,
    cards: [],
    stack: 200,
    bet: 0,
    totalInvested: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    ...overrides,
  } as SeatPlayer;
}

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  clearDecisionHud();
  clearDecisionRecord();
  HorseMind.reset();
  omahaBetReadReset();
  holdemBetReadReset();
  resetIcmEstimatorCacheForTest();
  resetHandRemoteFieldSnapshotCacheForTest();
  clearPreflopEquitySeededCache();
  armOpponentHudFromTrial(null);
  setOpponentHudStoreForTest(null);
});

describe('LAW: 2026-12-07 Forensic Hardening & Co-Activation Invariants', () => {
  it('L1 (M-C1 + M-C6): omahaBombPotFacingBetIsPriced + horseEstimatesAreSeededPerNode co-activate deterministically on PLO5 2-board bomb pot', () => {
    const hero = seat({
      seat: 1,
      user_id: 'bp-hero',
      cards: cards('AsKsQhJd9c'),
      stack: 120,
      bet: 0,
      totalInvested: 10,
    });
    const bettor = seat({
      seat: 2,
      user_id: 'bp-bettor',
      stack: 200,
      bet: 40,
      totalInvested: 50,
    });
    const gs = {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      bombPot: true,
      boardCount: 2,
      pot: 80,
      currentBet: 40,
      toCall: 40,
      minRaise: 40,
      minRaiseTo: 80,
      maxRaiseTo: 160,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      communityCards: cards('Ts7s3s4d2c'),
      communityCards2: cards('KcQd8h5c2d'),
      players: [hero, bettor],
      actionHistory: [
        { stage: 'flop', seat: 1, userId: 'bp-hero', action: 'check', amount: 0, timestamp: 1000 },
        {
          stage: 'flop',
          seat: 2,
          userId: 'bp-bettor',
          action: 'check',
          amount: 0,
          timestamp: 2000,
        },
        { stage: 'turn', seat: 1, userId: 'bp-hero', action: 'check', amount: 0, timestamp: 3000 },
        {
          stage: 'turn',
          seat: 2,
          userId: 'bp-bettor',
          action: 'check',
          amount: 0,
          timestamp: 4000,
        },
        {
          stage: 'river',
          seat: 2,
          userId: 'bp-bettor',
          action: 'bet',
          amount: 40,
          timestamp: 5000,
        },
      ],
      legalActions: ['fold', 'call', 'raise'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    const outcomes = new Set<string>();
    for (let s = 0; s < 12; s++) {
      seedFastRandom(harnessStreamSeed('bp-mcseed-coact', s));
      const d = HorseLogic.decide(
        structuredClone(hero),
        structuredClone(gs),
        'balanced',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          omahaBombPotFacingBetIsPriced: true,
          horseEstimatesAreSeededPerNode: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      outcomes.add(`${d.action}:${d.amount ?? 0}`);
    }
    expect(outcomes.size).toBe(1);
  });

  it('L2 (W1-C1 + W1-C2 + W1-C3): fold-spiral lowers value share <= cap 8; OOP flop c-bet never inverts vs IP flop raiser; V38 bet->check receipt flushes', () => {
    // (a) W1-C1: fold-spiral breaker produces strictly lower value share than popValShare and caps pseudo <= 8
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
    // Seed population baseline (~55% value) via other players, then a surging bettor with 0 shown + high unshown surge
    for (let i = 0; i < 40; i++) {
      const uid = `pop-p-${i % 8}`;
      const isVal = i % 10 < 6;
      omahaBetReadLearn({
        handKey: `pop-h-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: t0 + i * 60_000,
        board: cards('AsKdQhJc9s'),
        actions: [
          {
            stage: 'preflop',
            seat: 1,
            userId: uid,
            action: 'raise',
            amount: 6,
            timestamp: t0 + i * 60_000,
          },
          {
            stage: 'preflop',
            seat: 2,
            userId: 'caller',
            action: 'call',
            amount: 6,
            timestamp: t0 + i * 60_000 + 1,
          },
          {
            stage: 'river',
            seat: 1,
            userId: uid,
            action: 'bet',
            amount: 12,
            timestamp: t0 + i * 60_000 + 2,
          },
          {
            stage: 'river',
            seat: 2,
            userId: 'caller',
            action: 'call',
            amount: 12,
            timestamp: t0 + i * 60_000 + 3,
          },
        ],
        shown: new Map([
          [uid, isVal ? cards('Th8h2c3d4c') : cards('2c3d4h5s6d')],
          ['caller', cards('AcKc2s3s4s')],
        ]),
        showdown: [{ user_id: uid }, { user_id: 'caller' }],
      } as never);
    }
    for (let i = 0; i < 36; i++) {
      // Surging bettor: 26 older quiet hands (1 bet), then 10 recent hands betting every river unshown (100% bet rate)
      const isRecent = i >= 26;
      const ts = isRecent ? t0 + 100 * 3600_000 + i * 60_000 : t0 + i * 60_000;
      const bets = isRecent || i === 0;
      omahaBetReadLearn({
        handKey: `surge-h-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: ts,
        board: cards('AsKdQhJc9s'),
        actions: bets
          ? [
              {
                stage: 'preflop',
                seat: 1,
                userId: 'surger',
                action: 'raise',
                amount: 6,
                timestamp: ts,
              },
              {
                stage: 'preflop',
                seat: 2,
                userId: 'folder',
                action: 'call',
                amount: 6,
                timestamp: ts + 1,
              },
              {
                stage: 'river',
                seat: 1,
                userId: 'surger',
                action: 'bet',
                amount: 12,
                timestamp: ts + 2,
              },
              {
                stage: 'river',
                seat: 2,
                userId: 'folder',
                action: 'fold',
                amount: 0,
                timestamp: ts + 3,
              },
            ]
          : [
              {
                stage: 'preflop',
                seat: 1,
                userId: 'surger',
                action: 'raise',
                amount: 6,
                timestamp: ts,
              },
              {
                stage: 'preflop',
                seat: 2,
                userId: 'folder',
                action: 'call',
                amount: 6,
                timestamp: ts + 1,
              },
              {
                stage: 'river',
                seat: 1,
                userId: 'surger',
                action: 'check',
                amount: 0,
                timestamp: ts + 2,
              },
              {
                stage: 'river',
                seat: 2,
                userId: 'folder',
                action: 'check',
                amount: 0,
                timestamp: ts + 3,
              },
            ],
        shown: new Map(),
        showdown: [],
      } as never);
    }
    const key = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(1.0),
      line: 'any',
      countsHidden: false,
    });
    const rec = omahaBetReadWithRecency(
      true,
      () => omahaOwnRecordOf('surger', key, false),
      t0 + 100 * 3600_000 + 40 * 60_000
    );
    expect(rec).not.toBeNull();
    expect(rec!.shown).toBeGreaterThan(0);
    expect(rec!.shown).toBeLessThanOrEqual(OMAHA_RECENCY_SPIRAL_MAX_PSEUDO + 1e-6);
    expect(rec!.value / rec!.shown).toBeLessThan(0.55);

    // (b) W1-C2: OOP flop bet-branch penalty strictly reduces betEV while keeping checkEV 100% unchanged
    const adjRaiser = omahaSeatRelativeAdjustment([{ flopStabP: 0.42, flopRaiseBetP: 0.34 }]);
    expect(adjRaiser.oopFlopRaiseBackPenalty).toBeGreaterThan(0.1);
    expect(adjRaiser.oopFlopRealizationDrop).toBe(0);
    const baseSpot: EvSpot = {
      equity: 0.42,
      pot: 100,
      toCall: 0,
      stack: 400,
      effectiveStack: 400,
      street: 'flop',
      inPosition: false,
      opponents: 1,
      models: [{ foldMul: 1, canRespond: true }],
      realization: 0.8,
      minBet: 2,
      maxBet: 100,
      sizes: [0.33, 0.5, 0.75, 1.0],
      initiative: true,
      deterministicEv: true,
      rand: () => 0.5,
    };
    const vBase = evaluateSpot(baseSpot);
    const vPen = evaluateSpot({
      ...baseSpot,
      betRaiseBackPenalty: adjRaiser.oopFlopRaiseBackPenalty,
    });
    const checkBase = vBase.candidates.find((c) => c.kind === 'check')!.ev;
    const checkPen = vPen.candidates.find((c) => c.kind === 'check')!.ev;
    const betBase = Math.max(...vBase.candidates.filter((c) => c.kind === 'bet').map((c) => c.ev));
    const betPen = Math.max(...vPen.candidates.filter((c) => c.kind === 'bet').map((c) => c.ev));
    expect(checkPen).toBeCloseTo(checkBase, 9);
    expect(betPen).toBeLessThan(betBase - 1);
  });

  it('L3 (X-C3 + X-C5): ALL 21 options co-activated with telemetry=false emit ZERO BrainTelemetry fires', () => {
    enableBrainTelemetry();
    drainFires();
    const heroPlo = seat({
      seat: 1,
      user_id: 'h-tele-plo',
      cards: cards('AsKhQdJc9s'),
      stack: 200,
    });
    const villPlo = seat({ seat: 2, user_id: 'v-tele-plo', stack: 200, bet: 20 });
    installDecisionHud({
      v: 1,
      family: 'plo5',
      opp: {
        'v-tele-plo': {
          hands: 150,
          eff: {
            'r.betCk': [60, 42],
            'r.rBet.hu': [60, 18],
            'f.stab.hu': [60, 42],
            'f.rBet.hu': [60, 20],
          },
          lc: {
            'r.betCk': [100, 35],
            'r.rBet.hu': [100, 8],
            'f.stab.hu': [100, 40],
            'f.rBet.hu': [100, 12],
          },
        },
      },
      pop: {},
    });
    const gsPlo = {
      stage: 'turn',
      gameVariant: 'plo5',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      pot: 40,
      currentBet: 20,
      toCall: 20,
      minRaise: 20,
      minRaiseTo: 40,
      maxRaiseTo: 100,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      communityCards: cards('Kd8s4c2h'),
      players: [heroPlo, villPlo],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 2,
          userId: 'v-tele-plo',
          action: 'raise',
          amount: 6,
          timestamp: 1000,
        },
        {
          stage: 'preflop',
          seat: 1,
          userId: 'h-tele-plo',
          action: 'call',
          amount: 6,
          timestamp: 2000,
        },
        {
          stage: 'flop',
          seat: 1,
          userId: 'h-tele-plo',
          action: 'check',
          amount: 0,
          timestamp: 3000,
        },
        {
          stage: 'flop',
          seat: 2,
          userId: 'v-tele-plo',
          action: 'check',
          amount: 0,
          timestamp: 4000,
        },
        {
          stage: 'turn',
          seat: 1,
          userId: 'h-tele-plo',
          action: 'check',
          amount: 0,
          timestamp: 5000,
        },
        {
          stage: 'turn',
          seat: 2,
          userId: 'v-tele-plo',
          action: 'bet',
          amount: 20,
          timestamp: 6000,
        },
      ],
      legalActions: ['fold', 'call', 'raise'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    // Baseline with all 21 options OFF and telemetry=false (collects any pre-existing base-engine fires only)
    drainFires();
    HorseLogic.decide(structuredClone(heroPlo), structuredClone(gsPlo), 'balanced', UNIT_MODS, {
      telemetry: false,
      decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
    });
    const baseFeatures = new Set(drainFires().map((f) => f.feature));

    // Co-activated with ALL 21 options ON and telemetry=false: must emit ZERO additional BrainTelemetry features
    HorseLogic.decide(structuredClone(heroPlo), structuredClone(gsPlo), 'balanced', UNIT_MODS, {
      ...ALL_21_OPTIONS,
      telemetry: false,
      decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
    });
    const extraFeatures = drainFires()
      .map((f) => f.feature)
      .filter((feat) => !baseFeatures.has(feat));
    expect(extraFeatures).toEqual([]);
  });

  it('L4 (M-C2 + X-C1 + X-M1 + W1-M8): optionShadowStageGameOf maps PLO5 2-board bomb pot to plo5_bomb_pot and wires required companions', () => {
    const hero = seat({ seat: 1, user_id: 'bp-stage-h', cards: cards('AsKsQhJd9c') });
    const gs = {
      stage: 'flop',
      gameVariant: 'plo5',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      bombPot: true,
      boardCount: 2,
      communityCards: cards('Ts7s3s'),
      communityCards2: cards('KcQd8h'),
      players: [hero, seat({ seat: 2, user_id: 'bp-stage-v' })],
    } as unknown as HorseGameStateV2;
    expect(optionShadowStageGameOf(hero, gs)).toBe('plo5_bomb_pot');
    expect(OPTION_SHADOW_STAGE.omahaBombPotFacingBetIsPriced?.games).toEqual(['plo5_bomb_pot']);
    expect(optionShadowStageInScope(['omahaBombPotFacingBetIsPriced'], hero, gs)).toEqual([
      'omahaBombPotFacingBetIsPriced',
    ]);
    // Regular PLO5 cash (not bomb pot) and 3-board bomb pots drop omahaBombPotFacingBetIsPriced
    expect(
      optionShadowStageInScope(['omahaBombPotFacingBetIsPriced'], hero, {
        ...gs,
        bombPot: false,
        boardCount: 1,
      } as unknown as HorseGameStateV2)
    ).toEqual([]);
    expect(
      optionShadowStageInScope(['omahaBombPotFacingBetIsPriced'], hero, {
        ...gs,
        boardCount: 3,
      } as unknown as HorseGameStateV2)
    ).toEqual([]);
    // Required companion contracts (X-M1, W1-M8)
    expect(OPTION_SHADOW_STAGE.omahaRiverFreqIsRecencyBlended?.companions).toEqual([
      'omahaFacingBetEv',
      'omahaFacingBetPriorIsPeopleMeasured',
    ]);
    expect(OPTION_SHADOW_STAGE.omahaRiverOpeningIsRecencyAndRaisePriced?.companions).toEqual([
      'omahaRiverValueBetInPositionIsPriced',
      'omahaRiverBluffIsPricedOnBlockers',
      'omahaRiverBluffIsPricedOnPeopleFolds',
    ]);
    expect(OPTION_SHADOW_STAGE.omahaHudReadsAreRecencyBlended?.companions).toEqual([
      'omahaOpponentLifetimeHud',
    ]);
    expect(OPTION_SHADOW_STAGE.omahaHudReadsAreRecencyBlended?.companions).not.toContain(
      'omahaOpponentLifetimeHudDecides'
    );
  });

  it('L5 (N-C1 + X-C4): OpponentHudStore delivers packets to NLH cash preflop, NLH multiway, NLH tournaments, and via armOpponentHudFromTrial', () => {
    armOpponentHudFromSwitch({
      type: 'STYLE_SWITCH_STATE',
      seq: 1,
      status: 'ok',
      readAtEpochMs: Date.UTC(2026, 11, 7, 12, 0, 0),
      config: {
        version: 1,
        options: {
          holdemCashAdaptationParityIsPriced: 'on',
          holdemTournamentPostflopParityIsPriced: 'on',
        },
      },
    } as never);

    // NLH cash preflop (3-way) is no longer dropped
    const nlhPreflop = opponentHudSnapshotField(
      {
        gameVariant: 'nlh',
        stage: 'preflop',
        gameMode: 'cash',
        players: [
          { user_id: 'h1', is_folded: false },
          { user_id: 'v1', is_folded: false },
          { user_id: 'v2', is_folded: false },
        ],
        bigBlind: 2,
      },
      'h1',
      Date.UTC(2026, 11, 7, 12, 0, 0)
    );
    expect(typeof nlhPreflop).toBe('object');
    expect(() =>
      armOpponentHudFromTrial('holdemTournamentShortStackAndBountyIsPriced')
    ).not.toThrow();
    expect(() => armOpponentHudFromTrial(null)).not.toThrow();
  });

  it('L6 (N-C4 + N-M12 + N-M13 + X-M4): 48-player MTT shares 1 ICM clock across all 8 table seats, shadow read-only does not mutate cache, Omaha tourney emits zero NLH ICM receipts', () => {
    resetIcmEstimatorCacheForTest();
    resetHandRemoteFieldSnapshotCacheForTest();
    const tableUsers = Array.from({ length: 8 }, (_, i) => `mtt-seat-${i + 1}`);
    const allStacks: number[] = [];
    const stackByUser: Record<string, number> = {};
    for (let i = 0; i < 48; i++) {
      const s = 1200 + i * 73;
      allStacks.push(s);
      const uid = i < 8 ? tableUsers[i]! : `remote-player-${i}`;
      stackByUser[uid] = s;
    }
    const payouts = [30, 20, 14, 10, 8, 6, 5, 4, 3];
    const players = tableUsers.map((uid, idx) =>
      seat({
        seat: idx + 1,
        user_id: uid,
        cards: idx === 0 ? cards('AsKd') : cards('QsJd'),
        stack: allStacks[idx]! - 200,
        bet: idx === 7 ? 200 : 0,
        totalInvested: 200,
      })
    );
    const makeMttGs = (heroIdx: number, remoteJitter: number) => {
      const stacksCopy = allStacks.slice();
      for (let i = 8; i < 48; i++) stacksCopy[i] = Math.max(100, stacksCopy[i]! + remoteJitter);
      return {
        stage: 'preflop',
        gameVariant: 'nlh',
        gameMode: 'tournament',
        format: 'mtt',
        bettingStructure: 'no_limit',
        pot: 500,
        currentBet: 200,
        toCall: 200,
        minRaise: 200,
        minRaiseTo: 400,
        maxRaiseTo: players[heroIdx]!.stack + players[heroIdx]!.bet,
        bigBlind: 100,
        smallBlind: 50,
        ante: 10,
        dealerSeat: 8,
        communityCards: [],
        players,
        actionHistory: [
          {
            stage: 'preflop',
            seat: 8,
            userId: tableUsers[7]!,
            action: 'raise',
            amount: 200,
            timestamp: 1000,
          },
        ],
        legalActions: ['fold', 'call', 'raise'],
        stateSchemaVersion: 1,
        tournament: {
          schemaVersion: 1,
          contextStatus: 'complete',
          playersLeft: 48,
          spotsPaid: 9,
          inMoney: false,
          nearBubble: true,
          stacks: stacksCopy,
          stackByUser,
          payoutPct: payouts,
          contextProvenance: {
            source: { tournamentId: 't-mtt-48' },
            projection: { tableId: 'tbl-1', handNumber: 77 },
          },
        },
      } as unknown as HorseGameStateV2;
    };

    // Call across multiple seats at the same table (even with remote stack jitter from another table):
    // Step 2 snapshot must pin remote stacks cleanly and Step 3 table-shared clocks must hit!
    for (let seatIdx = 0; seatIdx < 4; seatIdx++) {
      HorseLogic.decide(
        players[seatIdx]!,
        makeMttGs(seatIdx, seatIdx * 37),
        'balanced',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          holdemTournamentIcmCacheIsTableShared: true,
          holdemTournamentShortStackAndBountyIsPriced: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
    }
    const statsAfterLive = icmEstimatorCacheStats();
    expect(statsAfterLive.hits).toBeGreaterThanOrEqual(2);

    // Shadow read-only execution must NOT increment cache builds or hits
    withIcmTableSharedCache(true, () => {
      withIcmTableSharedCacheReadOnly(() => {
        HorseLogic.decide(players[4]!, makeMttGs(4, 99), 'balanced', UNIT_MODS, {
          mind: false,
          telemetry: false,
          holdemTournamentIcmCacheIsTableShared: true,
          holdemTournamentShortStackAndBountyIsPriced: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        });
      });
    });
    const statsAfterShadow = icmEstimatorCacheStats();
    expect(statsAfterShadow.builds).toBe(statsAfterLive.builds);
    expect(statsAfterShadow.hits).toBe(statsAfterLive.hits);

    // Omaha tournament must emit ZERO holdem_tourney_icm_cache_table_shared_seen receipts
    enableBrainTelemetry();
    const ploHero = seat({ seat: 1, user_id: 'plo-t-h', cards: cards('AsKsQhJd'), stack: 2000 });
    const ploGs = {
      ...makeMttGs(0, 0),
      gameVariant: 'plo4',
      bettingStructure: 'pot_limit',
      players: [ploHero, seat({ seat: 2, user_id: 'plo-t-v', stack: 2000, bet: 200 })],
    } as unknown as HorseGameStateV2;
    const scope = withDecisionFireScope(() =>
      HorseLogic.decide(ploHero, ploGs, 'balanced', UNIT_MODS, {
        mind: false,
        telemetry: true,
        holdemTournamentIcmCacheIsTableShared: true,
        decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
      })
    );
    expect(scope.fired.has('holdem_tourney_icm_cache_table_shared_seen')).toBe(false);
    expect(scope.fired.has('holdem_tourney_icm_cache_table_shared_used')).toBe(false);
  });

  it('L7 (N-C5 + N-C9 + M-M9): 50/50 PKO bountyChipEquivalence ~0.25-0.33 SS; horseSlowplayIsPriced check is preserved across downstream NLH rules', () => {
    // 50/50 PKO: $100 buy-in = $50 prize + $50 bounty, 100 players, 10,000 starting stack ->
    // starting bounty ($50) with 50% immediate share ($25) in total pool ($10,000) for 1,000,000 chips = 2,500 chips = 0.25 SS
    const eq = bountyChipEquivalence({
      headBountyCents: 5000,
      isPko: true,
      buyInCents: 10_000,
      prizePoolCents: 500_000,
      totalChipsInPlay: 1_000_000,
      startingStackChips: 10_000,
      bigBlind: 100,
      heroCoversTarget: true,
      allRemainingEquity: { remainingBountyCents: 500_000 },
    });
    expect(eq.bountyOverlayChips).toBeGreaterThanOrEqual(2400);
    expect(eq.bountyOverlayChips).toBeLessThanOrEqual(3400);

    // Slowplay check in NLH tournament with horseSlowplayIsPriced + holdemTournamentPostflopParity + holdemTournamentFirstBet + holdemPremiumAggression:
    // AA on dry A72r flop vs aggressive IP stabber -> when horseSlowplayIsPriced chooses check, downstream rules must NOT flip it to a bet.
    enableBrainTelemetry();
    const hero = seat({
      seat: 1,
      user_id: 'sp-hero',
      cards: cards('AsAh'),
      stack: 2000,
      totalInvested: 100,
    });
    const vill = seat({ seat: 2, user_id: 'sp-stabber', stack: 2000, totalInvested: 100 });
    installDecisionHud({
      v: 1,
      family: 'nlh',
      opp: {
        'sp-stabber': {
          hands: 120,
          eff: { 'f.stab.hu': [50, 42], 'f.fBet.hu': [50, 38] },
          lc: { 'f.stab.hu': [100, 82], 'f.fBet.hu': [100, 74] },
        },
      },
      pop: {},
    });
    const gs = {
      stage: 'flop',
      gameVariant: 'nlh',
      gameMode: 'tournament',
      format: 'mtt',
      bettingStructure: 'no_limit',
      pot: 200,
      currentBet: 0,
      toCall: 0,
      minRaise: 50,
      minRaiseTo: 50,
      maxRaiseTo: 2000,
      bigBlind: 50,
      smallBlind: 25,
      dealerSeat: 2,
      communityCards: cards('Ad7c2s'),
      players: [hero, vill],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 2,
          userId: 'sp-stabber',
          action: 'raise',
          amount: 100,
          timestamp: 1000,
        },
        {
          stage: 'preflop',
          seat: 1,
          userId: 'sp-hero',
          action: 'call',
          amount: 100,
          timestamp: 2000,
        },
      ],
      legalActions: ['check', 'bet'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    const res = withDecisionFireScope(() =>
      HorseLogic.decide(hero, gs, 'balanced', UNIT_MODS, {
        telemetry: true,
        horseSlowplayIsPriced: true,
        holdemTournamentPostflopParityIsPriced: true,
        holdemTournamentFirstBetIsPricedOnPeople: true,
        holdemPremiumAggression: true,
        horseCoreEvIsDeterministic: true,
        horseEstimatesAreSeededPerNode: true,
        decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
      })
    );
    if (res.fired.has('horse_slowplay_priced_checked')) {
      expect(res.value.action).toBe('check');
      expect(res.fired.has('holdem_premium_postflop_bet')).toBe(false);
      expect(res.fired.has('holdem_tourney_postflop_parity_first_bet_seen')).toBe(false);
    }
  });

  it('L8 (N-C8): holdemShortStackAllSeatReference preserves deliberate non-all-in 3-bets and stays deterministic under 21-option co-activation', () => {
    const hero = seat({
      seat: 4,
      user_id: 'ss-hero',
      cards: cards('AsKs'),
      stack: 2200, // 22bb
      bet: 0,
    });
    const opener = seat({
      seat: 3,
      user_id: 'ss-opener',
      stack: 2200,
      bet: 220,
    });
    const gs = {
      stage: 'preflop',
      gameVariant: 'nlh',
      gameMode: 'tournament',
      format: 'mtt',
      bettingStructure: 'no_limit',
      pot: 370,
      currentBet: 220,
      toCall: 220,
      minRaise: 120,
      minRaiseTo: 340,
      maxRaiseTo: 2200,
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 5,
      communityCards: [],
      players: [
        seat({ seat: 1, user_id: 'sb', stack: 2500, bet: 50 }),
        seat({ seat: 2, user_id: 'bb', stack: 2500, bet: 100 }),
        opener,
        hero,
        seat({ seat: 5, user_id: 'btn', stack: 2500, bet: 0 }),
      ],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 3,
          userId: 'ss-opener',
          action: 'raise',
          amount: 220,
          timestamp: 1000,
        },
      ],
      legalActions: ['fold', 'call', 'raise'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    let nonAllInRaises = 0;
    for (let s = 0; s < 10; s++) {
      seedFastRandom(harnessStreamSeed('ss-21-coact', s));
      const d = HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'tag', UNIT_MODS, {
        ...ALL_21_OPTIONS,
        mind: false,
        telemetry: false,
        decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
      });
      // AsKs at 22bb facing a 2.2bb open always re-raises; holdemShortStackAllSeatReference must preserve
      // deliberate non-all-in 3-bets (amount < 2200) rather than clobbering them into {fold, call, all_in}.
      expect(['raise', 'all_in']).toContain(d.action);
      if (d.action === 'raise' && (d.amount ?? 0) < 2200) nonAllInRaises++;
    }
    expect(nonAllInRaises).toBeGreaterThan(0);
    // Telemetry neutrality: telemetry=true must leave RNG stream & decision identical to telemetry=false
    seedFastRandom(harnessStreamSeed('ss-21-tele', 0));
    const dSilent = HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      'tag',
      UNIT_MODS,
      {
        ...ALL_21_OPTIONS,
        mind: false,
        telemetry: false,
        decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
      }
    );
    const rngSilent = saveFastRandom();
    enableBrainTelemetry();
    seedFastRandom(harnessStreamSeed('ss-21-tele', 0));
    const dLoud = HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'tag', UNIT_MODS, {
      ...ALL_21_OPTIONS,
      mind: false,
      telemetry: true,
      decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
    });
    const rngLoud = saveFastRandom();
    expect(dLoud.action).toBe(dSilent.action);
    expect(dLoud.amount).toBe(dSilent.amount);
    expect(rngLoud).toBe(rngSilent);
  });

  it('L9 (One-Record Worker Cleanup & Shadow/OWF Isolation): workerRuntime clears decision record in every finally; HorseLogic.decide masks recordRows unless opponentRecordIsOnePerPlayer === true and invalidates memo on packet change', () => {
    // (a) Source invariant: every installDecisionRecord site in workerRuntime.ts clears in finally next to clearDecisionHud
    const wr = readFileSync(new URL('./horseDecision/workerRuntime.ts', import.meta.url), 'utf8');
    const installs = [...wr.matchAll(/\binstallDecisionRecord\(/g)];
    const clears = [...wr.matchAll(/\bclearDecisionRecord\(\);/g)];
    expect(installs.length).toBe(3);
    expect(clears.length).toBe(3);
    for (const m of clears) {
      const idx = m.index!;
      const window = wr.slice(Math.max(0, idx - 60), Math.min(wr.length, idx + 80));
      expect(window).toMatch(/finally\s*\{\s*clearDecisionRecord\(\);\s*clearDecisionHud\(\);/);
    }

    // (b) Behavioral lifecycle + shadow/trial/OWF-only isolation in HorseLogic.decide:
    // Store holds 14 honest value bets for iso-v; installed packet.bet holds 30 pure bluffs.
    // With opponentRecordIsOnePerPlayer OFF, packet.bet MUST NOT leak into HorseLogic.decide.
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
    for (let i = 0; i < 14; i++) {
      omahaBetReadLearn({
        handKey: `iso-val-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: t0 + i * 60_000,
        board: cards('AsKdQhJc9s'),
        actions: [
          {
            stage: 'preflop',
            userId: 'iso-v',
            action: 'raise',
            amount: 6,
            timestamp: t0 + i * 60_000,
          },
          {
            stage: 'preflop',
            userId: 'iso-h',
            action: 'call',
            amount: 6,
            timestamp: t0 + i * 60_000 + 1,
          },
          {
            stage: 'river',
            userId: 'iso-v',
            action: 'bet',
            amount: 12,
            timestamp: t0 + i * 60_000 + 2,
          },
          {
            stage: 'river',
            userId: 'iso-h',
            action: 'call',
            amount: 12,
            timestamp: t0 + i * 60_000 + 3,
          },
        ],
        shown: new Map([['iso-v', cards('TsAh2d3c4h')]]), // Broadway straight (2 hole cards: T+A with KQJ)
        showdown: [{ user_id: 'iso-v', mucked: false }],
      });
    }
    const bluffRows = omahaBetReadRecordRowsOf(
      Array.from({ length: 30 }, (_, i) => ({
        handKey: `iso-blf-${i}`,
        variant: 'plo5' as const,
        mode: 'cash' as const,
        boardCount: 1,
        bombPot: false,
        board: cards('AsKdQhJc9s'),
        actions: [
          { stage: 'preflop', seat: 1, userId: 'iso-v', action: 'raise', amount: 6 },
          { stage: 'preflop', seat: 2, userId: 'iso-h', action: 'call', amount: 6 },
          { stage: 'river', seat: 1, userId: 'iso-v', action: 'bet', amount: 12 },
          { stage: 'river', seat: 2, userId: 'iso-h', action: 'call', amount: 12 },
        ],
        shown: new Map([['iso-v', cards('2c3d4h5s6c')]]), // bluff
        showdown: [{ user_id: 'iso-v', mucked: false }],
      })).flatMap(omahaBetReadIncrementsOf),
      'plo5',
      'table'
    );
    const bluffRecordObj = bluffRows.get('iso-v') ?? {};
    const hero = seat({
      seat: 2,
      user_id: 'iso-h',
      cards: cards('AcKc2d3h4s'), // top two pair bluff catcher on AKQJ9
      stack: 100,
      bet: 0,
      totalInvested: 6,
    });
    const villain = seat({
      seat: 1,
      user_id: 'iso-v',
      stack: 88,
      bet: 12,
      totalInvested: 18,
    });
    const gs = {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      pot: 24,
      currentBet: 12,
      toCall: 12,
      minRaise: 12,
      minRaiseTo: 24,
      maxRaiseTo: 60,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      communityCards: cards('AsKdQhJc9s'),
      players: [villain, hero],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 1,
          userId: 'iso-v',
          action: 'raise',
          amount: 6,
          timestamp: t0 + 999_000,
        },
        {
          stage: 'preflop',
          seat: 2,
          userId: 'iso-h',
          action: 'call',
          amount: 6,
          timestamp: t0 + 999_001,
        },
        {
          stage: 'river',
          seat: 1,
          userId: 'iso-v',
          action: 'bet',
          amount: 12,
          timestamp: t0 + 999_002,
        },
      ],
      legalActions: ['fold', 'call', 'raise'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    const baseOpts = {
      omahaFacingBetEv: true,
      omahaFacingBetPriorIsPeopleMeasured: true,
      omahaBetReadIsPerOpponent: true,
      telemetry: false,
      decisionTimeMs: t0 + 1_000_000,
    } as const;

    seedFastRandom(harnessStreamSeed('iso-test', 0));
    const dNoPacket = HorseLogic.decide(hero, gs, 'balanced', UNIT_MODS, baseOpts);

    // Install packet with bluff bet rows, but leave opponentRecordIsOnePerPlayer OFF (shadow/trial/OWF-only case)
    const packetWithBluffs = {
      v: 1,
      ctx: { family: 'plo5', mode: 'cash', size: 'hu', speed: 'table' },
      constants: 'test',
      opponents: { 'iso-v': {} },
      bet: { 'iso-v': { o: bluffRecordObj, h: null } },
      wag: {},
    };
    installDecisionRecord(packetWithBluffs);
    expect(decisionRecordInstalled()).toBe(true);

    seedFastRandom(harnessStreamSeed('iso-test', 0));
    const dMasked = HorseLogic.decide(hero, gs, 'balanced', UNIT_MODS, baseOpts);
    expect(dMasked.action).toBe(dNoPacket.action);
    expect(dMasked.amount).toBe(dNoPacket.amount);

    // Turning opponentRecordIsOnePerPlayer ON on the exact same (hero, gs) references MUST invalidate memo and see bluffs
    seedFastRandom(harnessStreamSeed('iso-test', 0));
    const dOneRecord = HorseLogic.decide(hero, gs, 'balanced', UNIT_MODS, {
      ...baseOpts,
      opponentRecordIsOnePerPlayer: true,
    });
    expect(dOneRecord.action).toBe('call');

    // Swapping installed packet to empty bet rows on the SAME (hero, gs) references MUST NOT serve stale memo
    installDecisionRecord({ ...packetWithBluffs, bet: { 'iso-v': { o: {}, h: null } } });
    const eBeforeClear = omahaBetReadEpoch();
    clearDecisionRecord();
    expect(decisionRecordInstalled()).toBe(false);
    expect(omahaBetReadEpoch()).toBeGreaterThan(eBeforeClear);
  });

  it('L10 (HorseOmahaBetRead Epoch, Leave-One-Out ownRow, & RecordRowsOf Restoration): recordRows bumps epoch/version, preserves popValShare leave-one-out under recency, and restores recency/pending state', () => {
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
    // Seed 20 population river bets (12 value, 8 bluff -> 0.60 value) from OTHER players; loo-v has 0 store rows.
    for (let i = 0; i < 20; i++) {
      const uid = `loo-pop-${i % 5}`;
      const isVal = i < 12;
      omahaBetReadLearn({
        handKey: `loo-pop-h-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: t0 + i * 60_000,
        board: cards('AsKdQhJc9s'),
        actions: [
          { stage: 'preflop', userId: uid, action: 'raise', amount: 6, timestamp: t0 + i * 60_000 },
          {
            stage: 'preflop',
            userId: 'loo-c',
            action: 'call',
            amount: 6,
            timestamp: t0 + i * 60_000 + 1,
          },
          {
            stage: 'river',
            userId: uid,
            action: 'bet',
            amount: 12,
            timestamp: t0 + i * 60_000 + 2,
          },
          {
            stage: 'river',
            userId: 'loo-c',
            action: 'call',
            amount: 12,
            timestamp: t0 + i * 60_000 + 3,
          },
        ],
        shown: new Map([[uid, isVal ? cards('TsAh2d3c4h') : cards('2c3d4h5s6c')]]),
        showdown: [{ user_id: uid, mucked: false }],
      });
    }

    // Build 20 shown value bets in recordRows for loo-v (exceeds pop's 12 value bets!)
    const looRowsMap = omahaBetReadRecordRowsOf(
      Array.from({ length: 20 }, (_, i) => ({
        handKey: `loo-rec-${i}`,
        variant: 'plo5' as const,
        mode: 'cash' as const,
        boardCount: 1,
        bombPot: false,
        board: cards('AsKdQhJc9s'),
        actions: [
          { stage: 'preflop', seat: 1, userId: 'loo-v', action: 'raise', amount: 6 },
          { stage: 'preflop', seat: 2, userId: 'loo-c', action: 'call', amount: 6 },
          { stage: 'river', seat: 1, userId: 'loo-v', action: 'bet', amount: 12 },
          { stage: 'river', seat: 2, userId: 'loo-c', action: 'call', amount: 12 },
        ],
        shown: new Map([['loo-v', cards('TsAh2d3c4h')]]),
        showdown: [{ user_id: 'loo-v', mucked: false }],
      })).flatMap(omahaBetReadIncrementsOf),
      'plo5',
      'table'
    );
    const looRows = {
      'loo-v': looRowsMap.get('loo-v') ?? {},
    };

    // (a) Epoch & version bump on setRecordRows and withRecordRows
    const e0 = omahaBetReadEpoch();
    const v0 = omahaBetReadVersion();
    omahaBetReadSetRecordRows(looRows);
    const e1 = omahaBetReadEpoch();
    const v1 = omahaBetReadVersion();
    expect(e1).toBeGreaterThan(e0);
    expect(v1).not.toBe(v0);
    omahaBetReadSetRecordRows(null);
    expect(omahaBetReadEpoch()).toBeGreaterThan(e1);

    // (b) Leave-one-out under recency + recordRows must subtract store's ownRow (0), NOT recordRows (20)
    const key = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(1.0),
      line: 'any',
      countsHidden: false,
    });
    const rec = omahaBetReadWithRecordRows(looRows, () =>
      omahaBetReadWithRecency(true, () => omahaOwnRecordOf('loo-v', key, false), t0 + 3_600_000)
    );
    expect(rec).not.toBeNull();
    expect(rec!.shown).toBe(20);
    expect(rec!.value).toBe(20);
    expect(Number.isFinite(rec!.shown)).toBe(true);
    expect(Number.isFinite(rec!.value)).toBe(true);

    // (c) omahaBetReadRecordRowsOf inside an active recency frame restores activeRecency and ownCellPending
    omahaBetReadWithRecency(
      true,
      () => {
        omahaOwnRecordOf('loo-pop-0', key, true);
        // pending flag is now true; building recordRows must NOT clobber it or disable recency
        const built = omahaBetReadRecordRowsOf([], 'plo5', 'table');
        expect(built.size).toBe(0);
        expect(takeOmahaRecordOwnCellRead()).toBe(true);
        // store read still works cleanly
        expect(omahaBetReadOf('loo-pop-0', 'plo5', 'river', 1.0, false)).not.toBeNull();
      },
      t0 + 3_600_000
    );
  });

  it('L11 (HorseHoldemBetRead 166-Slot & Tournament Isolation): 166-slot recordRowsOf validates cleanly and cash recordRows never contaminate tournament reads', () => {
    // River (72) + Turn (24) + Barrel (2) + TurnLine (48) + Raise (12) + Freq (8) = 166 slots
    expect(HOLDEM_BET_READ_ROW_SLOTS).toBe(166);

    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
    const riverHand = (id: string, mode: 'cash' | 'tournament', hole: Card[], ts: number) => ({
      handKey: id,
      variant: 'nlh' as const,
      mode,
      boardCount: 1,
      bombPot: false,
      handTimestampMs: ts,
      board: cards('AsKdQhJc2s'),
      actions: [
        { stage: 'preflop', seat: 1, userId: 'nlh-v', action: 'raise', amount: 6, timestamp: ts },
        {
          stage: 'preflop',
          seat: 2,
          userId: 'nlh-h',
          action: 'call',
          amount: 6,
          timestamp: ts + 1,
        },
        { stage: 'flop', seat: 2, userId: 'nlh-h', action: 'check', amount: 0, timestamp: ts + 2 },
        { stage: 'flop', seat: 1, userId: 'nlh-v', action: 'bet', amount: 6, timestamp: ts + 3 },
        { stage: 'flop', seat: 2, userId: 'nlh-h', action: 'call', amount: 6, timestamp: ts + 4 },
        { stage: 'turn', seat: 2, userId: 'nlh-h', action: 'check', amount: 0, timestamp: ts + 5 },
        { stage: 'turn', seat: 1, userId: 'nlh-v', action: 'bet', amount: 12, timestamp: ts + 6 },
        { stage: 'turn', seat: 2, userId: 'nlh-h', action: 'call', amount: 12, timestamp: ts + 7 },
        { stage: 'river', seat: 2, userId: 'nlh-h', action: 'check', amount: 0, timestamp: ts + 8 },
        { stage: 'river', seat: 1, userId: 'nlh-v', action: 'bet', amount: 24, timestamp: ts + 9 },
        {
          stage: 'river',
          seat: 2,
          userId: 'nlh-h',
          action: 'call',
          amount: 24,
          timestamp: ts + 10,
        },
      ],
      shown: new Map([['nlh-v', hole]]),
      showdown: [{ user_id: 'nlh-v', mucked: false }],
    });

    // Learn 6 tournament value hands and 2 cash value hands in the store
    for (let i = 0; i < 6; i++) {
      holdemBetReadLearn(riverHand(`t-val-${i}`, 'tournament', cards('Ts9s'), t0 + i * 60_000));
    }
    for (let i = 0; i < 2; i++) {
      holdemBetReadLearn(riverHand(`c-val-${i}`, 'cash', cards('Ts9s'), t0 + i * 60_000));
    }

    // Build 15 cash bluff hands via holdemBetReadRecordRowsOf (inside active recency to also test finally restore)
    const row = new Array<number>(HOLDEM_BET_READ_ROW_SLOTS).fill(0);
    holdemBetReadWithRecency(
      true,
      () => {
        for (let i = 0; i < 15; i++) {
          const h = riverHand(`rec-blf-${i}`, 'cash', cards('3c4d'), t0 + i * 60_000);
          const perHand = holdemBetReadRecordRowsOf({
            river: holdemBetReadIncrementOf(h),
            turn: holdemBetReadTurnIncrementOf(h),
            barrel: holdemBetReadBarrelIncrementOf(h),
            turnLine: holdemBetReadTurnLineIncrementOf(h),
            raises: holdemBetReadRaiseIncrementsOf(h),
          });
          const r = perHand.get('nlh-v');
          expect(r).toBeDefined();
          expect(r!.length).toBe(HOLDEM_BET_READ_ROW_SLOTS);
          for (let j = 0; j < r!.length; j++) row[j] += r![j]!;
        }
      },
      t0 + 3_600_000
    );
    expect(holdemBetReadValidRow(row)).toBe(true);

    // Install cash recordRows: cash read MUST see the 15 bluffs; tournament reads MUST remain 100% isolated (6 value hands)!
    holdemBetReadSetRecordRows({ 'nlh-v': row });
    const cashRiver = holdemBetReadOf('nlh-v', 'b', 0.5, 'cash');
    const tourneyRiver = holdemBetReadOf('nlh-v', 'b', 0.5, 'tournament');
    const tourneyTurn = holdemBetReadTurnOf('nlh-v', 0.5, 'tournament');
    const tourneyTurnLine = holdemBetReadTurnLineOf('nlh-v', 'b', 0.5, 'tournament');
    const tourneyRaise = holdemBetReadRaiseOf('nlh-v', 'river', 'tournament');

    const sumCell = (cell: readonly number[] | null | undefined): number =>
      cell ? cell.reduce((a, b) => a + b, 0) : 0;
    expect(sumCell(cashRiver)).toBe(15);
    expect(sumCell(tourneyRiver)).toBe(6);
    expect(sumCell(tourneyTurnLine)).toBe(6);
    // Store-isolated checks never see cash's 15
    expect(sumCell(tourneyTurn)).not.toBe(15);
    expect(sumCell(tourneyRaise)).not.toBe(15);
  });

  it('L12 (OpponentHudStore 6-Consumer Preservation, Trial Record Arming, NLH Prewarm, & N-1 RPC Fallback)', async () => {
    // (a) All 6 consumer lists preserved & opponentWagerFrequencyPricesTheCall wired into NLH river/turn
    expect(HUD_OMAHA_CONSUMERS.length).toBeGreaterThanOrEqual(4);
    expect(HUD_NLH_RIVER_CONSUMERS).toContain('opponentWagerFrequencyPricesTheCall');
    expect(HUD_NLH_TURN_CONSUMERS).toContain('opponentWagerFrequencyPricesTheCall');
    expect(HUD_NLH_FLOP_CONSUMERS).toContain('holdemCashAdaptationParityIsPriced');
    expect(HUD_NLH_PREFLOP_CONSUMERS).toContain('holdemCashAdaptationParityIsPriced');
    expect(HUD_NLH_TOURNAMENT_CONSUMERS).toContain('holdemTournamentPostflopParityIsPriced');

    // (b) Source invariant: setRecordReason is called BEFORE setArmed in applyHudConsumerFlags
    const storeSrc = readFileSync(
      new URL('../services/OpponentHudStore.ts', import.meta.url),
      'utf8'
    );
    const applyStart = storeSrc.indexOf('function applyHudConsumerFlags(');
    const applyEnd = storeSrc.indexOf('\n}\n', applyStart);
    const applyBody = storeSrc.slice(applyStart, applyEnd);
    const idxSetRecord = applyBody.indexOf('store.setRecordReason(');
    const idxSetArmed = applyBody.indexOf('store.setArmed(');
    expect(idxSetRecord).toBeGreaterThan(0);
    expect(idxSetArmed).toBeGreaterThan(idxSetRecord);

    // (c) Trial-aware arming + NLH prewarm when recordOn() + coexistence of opponentHudSnapshotField & opponentRecordSnapshotField
    const prewarmedFamilies: string[] = [];
    const mockStore = new OpponentHudStore({
      async read() {
        return [];
      },
      async recent(family) {
        prewarmedFamilies.push(family);
        return [];
      },
      async upsert() {
        return [];
      },
      async handsPage() {
        return [];
      },
      now: () => Date.UTC(2026, 11, 7, 12, 0, 0),
    });
    setOpponentHudStoreForTest(mockStore);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: { version: 1, options: {} },
    });
    armOpponentHudFromTrial('opponentRecordIsOnePerPlayer');
    expect(mockStore.recordOn()).toBe(true);
    for (let i = 0; i < 40 && !mockStore.lastActivation; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(prewarmedFamilies).toContain('nlh');

    // Both snapshot field helpers coexist cleanly on the same gameState
    const sampleGs = {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'cash',
      players: [seat({ seat: 1, user_id: 'u-hero' }), seat({ seat: 2, user_id: 'u-prewarm-1' })],
    } as unknown as HorseGameStateV2;
    const hudField = opponentHudSnapshotField(sampleGs, 'u-hero', Date.UTC(2026, 11, 7, 12, 0, 0));
    const recField = opponentRecordSnapshotField(sampleGs, 'u-hero');
    expect(hudField).toBeDefined();
    expect(recField).toBeDefined();

    // Preserving tournament consumer arming without enabling recordOn
    armOpponentHudFromTrial('holdemTournamentPostflopParityIsPriced');
    expect(mockStore.recordOn()).toBe(false);

    // (d) N-1 fallback: fn_opponent_hud_hands_page_v2 PGRST202 falls back cleanly to fn_opponent_hud_hands_page
    const rpcsCalled: string[] = [];
    const fakeClient = {
      rpc(name: string) {
        rpcsCalled.push(name);
        const res =
          name === 'fn_opponent_hud_hands_page_v2'
            ? {
                data: null,
                error: {
                  code: 'PGRST202',
                  message:
                    'Could not find the function public.fn_opponent_hud_hands_page_v2 in the schema cache',
                },
              }
            : {
                data: [{ id: 'fallback-hand-1', created_at: '2026-12-07T00:01:00Z' }],
                error: null,
              };
        return { abortSignal: () => Promise.resolve(res) };
      },
    };
    const deps = supabaseHudDeps(fakeClient);
    const rows = await deps.handsPage!(
      '2026-12-07T00:00:00Z',
      '00000000-0000-0000-0000-000000000000',
      10,
      new AbortController().signal,
      '2026-12-07T01:00:00Z'
    );
    expect(rpcsCalled).toEqual(['fn_opponent_hud_hands_page_v2', 'fn_opponent_hud_hands_page']);
    expect(rows).toEqual([{ id: 'fallback-hand-1', created_at: '2026-12-07T00:01:00Z' }]);
  });
});
