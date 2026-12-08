/**
 * LAW: Phase 2 Forensic Hardening & Co-Activation Invariants (2026-12-07).
 */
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
  omahaBetReadLearn,
  omahaBetReadReset,
  omahaBetReadWithRecency,
  omahaOwnRecordIncludedHidden,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
} from './HorseOmahaBetRead.js';
import { OMAHA_RECENCY_SPIRAL_MAX_PSEUDO } from './HorseOmahaOwnRecordRecency.js';
import {
  ownReferenceOf,
  potFraction,
  recordKeyDifferences,
  withRecordCensus,
} from './HorseRecordKey.js';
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
  armOpponentHudFromSwitch,
  armOpponentHudFromTrial,
  opponentHudSnapshotField,
} from '../services/OpponentHudStore.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';
import {
  preflopDeterministicInScope,
  preflopDeterministicRefusedDraws,
  preflopNodeSeed,
  resetPreflopDeterministicRefusedDraws,
} from './HorsePreflopDeterministic.js';
import { loadPreflopDeterministicNodes } from './HorsePreflopDecisionIsDeterministic.test-support.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import {
  holdemBluffRollGainLowerBound,
  holdemBluffRollOnPeopleInScope,
  holdemBluffRollOnPeopleVerdict,
} from './HorseHoldemBluffRollOnPeople.js';
import {
  holdemFlopDrawFloor,
  holdemFlopFirstBetFold,
  holdemFlopFirstBetGain,
  holdemFlopFirstBetInScope,
  holdemFlopFirstBetRaise,
  holdemFlopFirstBetVerdict,
  holdemFlopOuts,
} from './HorseHoldemFlopFirstBet.js';
import {
  holdemBluffRollDecide,
  loadHoldemBluffRollNodes,
} from './HorseHoldemBluffRollIsPricedOnPeople.test-support.js';
import {
  holdemFlopFirstBetDecide,
  loadHoldemFlopFirstBetNodes,
} from './HorseHoldemFlopFirstBetIsPriced.test-support.js';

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
  HorseMind.reset();
  omahaBetReadReset();
  resetIcmEstimatorCacheForTest();
  resetHandRemoteFieldSnapshotCacheForTest();
  clearPreflopEquitySeededCache();
  armOpponentHudFromTrial(null);
});

describe('LAW: 2026-12-07 Phase 2 Forensic Hardening & Co-Activation Invariants', () => {
  it('L9: 22-option co-activation (ALL_21_OPTIONS + preflopDecisionIsDeterministic) stays deterministic with 0 refused draws, stream preservation, and tournament scope isolation', () => {
    const ALL_22 = { ...ALL_21_OPTIONS, preflopDecisionIsDeterministic: true } as const;
    const fixedTime = Date.UTC(2026, 11, 7, 12, 0, 0);
    const scenarios: Array<{
      name: string;
      inScope: boolean;
      hero: SeatPlayer;
      gs: HorseGameStateV2;
    }> = [
      {
        name: 'plo5_cash_open',
        inScope: true,
        hero: seat({
          seat: 4,
          user_id: 'co22-plo5-h',
          cards: cards('AsKsQhJd9c'),
          stack: 200,
          bet: 0,
        }),
        gs: {
          stage: 'preflop',
          gameVariant: 'plo5',
          gameMode: 'cash',
          bettingStructure: 'pot_limit',
          pot: 3,
          currentBet: 2,
          toCall: 2,
          minRaise: 2,
          minRaiseTo: 4,
          maxRaiseTo: 7,
          bigBlind: 2,
          smallBlind: 1,
          dealerSeat: 4,
          communityCards: [],
          players: [
            seat({ seat: 1, user_id: 'sb', stack: 200, bet: 1 }),
            seat({ seat: 2, user_id: 'bb', stack: 200, bet: 2 }),
            seat({ seat: 3, user_id: 'utg', stack: 200, bet: 0, is_folded: true }),
            seat({
              seat: 4,
              user_id: 'co22-plo5-h',
              cards: cards('AsKsQhJd9c'),
              stack: 200,
              bet: 0,
            }),
          ],
          actionHistory: [{ stage: 'preflop', seat: 3, userId: 'utg', action: 'fold', amount: 0 }],
          legalActions: ['fold', 'call', 'raise'],
          stateSchemaVersion: 1,
        } as unknown as HorseGameStateV2,
      },
      {
        name: 'nlh_cash_vs_open_parity',
        inScope: true,
        hero: seat({
          seat: 2,
          user_id: 'co22-nlh-h',
          cards: cards('Ac5c'),
          stack: 200,
          bet: 2,
        }),
        gs: {
          stage: 'preflop',
          gameVariant: 'nlh',
          gameMode: 'cash',
          bettingStructure: 'no_limit',
          pot: 8,
          currentBet: 5,
          toCall: 3,
          minRaise: 3,
          minRaiseTo: 8,
          maxRaiseTo: 202,
          bigBlind: 2,
          smallBlind: 1,
          dealerSeat: 3,
          communityCards: [],
          players: [
            seat({ seat: 1, user_id: 'sb', stack: 199, bet: 1, is_folded: true }),
            seat({ seat: 2, user_id: 'co22-nlh-h', cards: cards('Ac5c'), stack: 200, bet: 2 }),
            seat({ seat: 3, user_id: 'btn-open', stack: 195, bet: 5 }),
          ],
          actionHistory: [
            { stage: 'preflop', seat: 3, userId: 'btn-open', action: 'raise', amount: 5 },
            { stage: 'preflop', seat: 1, userId: 'sb', action: 'fold', amount: 0 },
          ],
          legalActions: ['fold', 'call', 'raise'],
          stateSchemaVersion: 1,
        } as unknown as HorseGameStateV2,
      },
      {
        name: 'nlh_cash_qq_vs_3bet_fourbet_one_size',
        inScope: true,
        hero: seat({
          seat: 3,
          user_id: 'co22-qq-h',
          cards: cards('QsQh'),
          stack: 194,
          bet: 6,
        }),
        gs: {
          stage: 'preflop',
          gameVariant: 'nlh',
          gameMode: 'cash',
          bettingStructure: 'no_limit',
          pot: 27,
          currentBet: 18,
          toCall: 12,
          minRaise: 12,
          minRaiseTo: 30,
          maxRaiseTo: 200,
          bigBlind: 2,
          smallBlind: 1,
          dealerSeat: 3,
          communityCards: [],
          players: [
            seat({ seat: 1, user_id: 'sb', stack: 199, bet: 1, is_folded: true }),
            seat({ seat: 2, user_id: 'bb-3b', stack: 182, bet: 18 }),
            seat({ seat: 3, user_id: 'co22-qq-h', cards: cards('QsQh'), stack: 194, bet: 6 }),
          ],
          actionHistory: [
            { stage: 'preflop', seat: 3, userId: 'co22-qq-h', action: 'raise', amount: 6 },
            { stage: 'preflop', seat: 1, userId: 'sb', action: 'fold', amount: 0 },
            { stage: 'preflop', seat: 2, userId: 'bb-3b', action: 'raise', amount: 18 },
          ],
          legalActions: ['fold', 'call', 'raise'],
          stateSchemaVersion: 1,
        } as unknown as HorseGameStateV2,
      },
      {
        name: 'nlh_tourney_out_of_scope',
        inScope: false,
        hero: seat({
          seat: 4,
          user_id: 'co22-mtt-h',
          cards: cards('AsKs'),
          stack: 2200,
          bet: 0,
        }),
        gs: {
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
            seat({ seat: 3, user_id: 'mtt-op', stack: 2200, bet: 220 }),
            seat({ seat: 4, user_id: 'co22-mtt-h', cards: cards('AsKs'), stack: 2200, bet: 0 }),
            seat({ seat: 5, user_id: 'btn', stack: 2500, bet: 0 }),
          ],
          actionHistory: [
            { stage: 'preflop', seat: 3, userId: 'mtt-op', action: 'raise', amount: 220 },
          ],
          legalActions: ['fold', 'call', 'raise'],
          stateSchemaVersion: 1,
        } as unknown as HorseGameStateV2,
      },
    ];

    resetPreflopDeterministicRefusedDraws();
    for (const sc of scenarios) {
      const seen = new Set<string>();
      for (let s = 0; s < 6; s++) {
        const seed = harnessStreamSeed(`co22-${sc.name}`, s);
        seedFastRandom(seed);
        const beforeStream = saveFastRandom();
        const d = HorseLogic.decide(
          structuredClone(sc.hero),
          structuredClone(sc.gs),
          'tag',
          UNIT_MODS,
          { ...ALL_22, mind: false, telemetry: false, decisionTimeMs: fixedTime }
        );
        const afterStream = saveFastRandom();
        if (sc.inScope) {
          // Outer live stream is saved before preflopNodeSeed and restored byte-for-byte after.
          expect(afterStream, `${sc.name} stream preserved`).toBe(beforeStream);
        }
        seen.add(`${d.action}:${d.amount ?? '-'}`);
      }
      if (sc.inScope) {
        expect(seen.size, `${sc.name} deterministic across 6 seeds`).toBe(1);
      }

      // Telemetry neutrality & receipt presence/absence by scope
      enableBrainTelemetry();
      seedFastRandom(harnessStreamSeed(`co22-tele-${sc.name}`, 0));
      const dSilent = HorseLogic.decide(
        structuredClone(sc.hero),
        structuredClone(sc.gs),
        'tag',
        UNIT_MODS,
        { ...ALL_22, mind: false, telemetry: false, decisionTimeMs: fixedTime }
      );
      const rngSilent = saveFastRandom();
      seedFastRandom(harnessStreamSeed(`co22-tele-${sc.name}`, 0));
      const rLoud = withDecisionFireScope(() =>
        HorseLogic.decide(structuredClone(sc.hero), structuredClone(sc.gs), 'tag', UNIT_MODS, {
          ...ALL_22,
          mind: false,
          telemetry: true,
          decisionTimeMs: fixedTime,
        })
      );
      const rngLoud = saveFastRandom();
      expect(rLoud.value.action, sc.name).toBe(dSilent.action);
      expect(rLoud.value.amount, sc.name).toBe(dSilent.amount);
      expect(rngLoud, sc.name).toBe(rngSilent);
      const hasPfDetReceipt = [...rLoud.fired].some((k) => k.startsWith('preflop_deterministic_'));
      expect(hasPfDetReceipt, `${sc.name} inScope=${sc.inScope}`).toBe(sc.inScope);
    }
    expect(preflopDeterministicRefusedDraws()).toBe(0);
  });

  it('L10: horseCoreEvIsDeterministic + preflopDecisionIsDeterministic co-activate on V7-strength-jitter and V38-pf-call-band without starving either option receipts', () => {
    const bandNodes = loadPreflopDeterministicNodes().filter((n) => n.tag === 'band');
    expect(bandNodes.length).toBeGreaterThan(0);
    enableBrainTelemetry();
    let bothJitterFired = 0;
    for (const n of bandNodes) {
      HorseMind.reset();
      seedFastRandom(17);
      const r = withDecisionFireScope(() =>
        HorseLogic.decide(
          structuredClone(n.player),
          structuredClone(n.gs),
          'grinder' as never,
          UNIT_MODS,
          {
            preflopDecisionIsDeterministic: true,
            horseCoreEvIsDeterministic: true,
            mind: false,
            telemetry: true,
          }
        )
      );
      if (r.fired.has('preflop_deterministic_unjittered_strength')) bothJitterFired++;
      // Verify per-hand receipt for preflopDecisionIsDeterministic is NOT starved by horseCoreEvIsDeterministic.
      const receipts = handOptionReceiptsOf(r.ruleReceipts) ?? [];
      expect(receipts.some((x) => x.option === 'preflopDecisionIsDeterministic')).toBe(true);
    }
    expect(bothJitterFired).toBeGreaterThan(0);

    // Exact PLO4 preflop all-in V38 call-band spot (|gap38| <= 0.015): BOTH options must emit their own
    // fire + per-hand receipts without starving each other, and agree across seeds.
    const bandHero = seat({
      seat: 1,
      user_id: 'b-h',
      cards: cards('KdQhJc8s'),
      stack: 80,
      bet: 2,
      totalInvested: 2,
    });
    const bandJam = seat({
      seat: 2,
      user_id: 'b-j',
      stack: 0,
      bet: 82,
      totalInvested: 82,
      is_all_in: true,
    });
    const bandGs = {
      stage: 'preflop',
      gameVariant: 'plo4',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      pot: 68,
      currentBet: 82,
      toCall: 80,
      minRaise: 80,
      minRaiseTo: 162,
      maxRaiseTo: 82,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      communityCards: [],
      players: [bandHero, bandJam],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 2,
          userId: 'b-j',
          action: 'all_in',
          amount: 82,
          isFullRaise: true,
        },
      ],
      legalActions: ['fold', 'call'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    const actions = new Set<string>();
    for (const s of [1, 7, 42, 99, 123]) {
      HorseMind.reset();
      seedFastRandom(s);
      const r = withDecisionFireScope(() =>
        HorseLogic.decide(
          structuredClone(bandHero),
          structuredClone(bandGs),
          'balanced',
          UNIT_MODS,
          {
            preflopDecisionIsDeterministic: true,
            horseCoreEvIsDeterministic: true,
            mind: false,
            telemetry: true,
          }
        )
      );
      actions.add(r.value.action);
      expect(r.fired.has('preflop_deterministic_unjittered_strength')).toBe(true);
      expect(r.fired.has('preflop_deterministic_priced_call_band')).toBe(true);
      expect(r.fired.has('horse_core_ev_deterministic_preflop_band_resolved')).toBe(true);
      const recs = handOptionReceiptsOf(r.ruleReceipts) ?? [];
      expect(recs.some((x) => x.option === 'preflopDecisionIsDeterministic')).toBe(true);
      expect(recs.some((x) => x.option === 'horseCoreEvIsDeterministic')).toBe(true);
    }
    expect(actions.size).toBe(1);
  });

  it('L11: nested counterfactuals (omahaHudReadsAreRecencyBlended offHudRec, omahaSeatRelativeAggressionIsPriced seatRelOffIntent) isolate frame state with 0 refused draws and exact telemetry neutrality', () => {
    enableBrainTelemetry();
    const fixedTime = Date.UTC(2026, 11, 7, 12, 0, 0);
    const hero = seat({
      seat: 3,
      user_id: 'cf-hero',
      cards: cards('KsQhJd9c5s'),
      stack: 200,
      bet: 0,
    });
    const aggIp = seat({
      seat: 4,
      user_id: 'cf-agg-ip',
      stack: 200,
      bet: 0,
    });
    installDecisionHud({
      v: 1,
      family: 'plo5',
      opp: {
        'cf-agg-ip': {
          hands: 80,
          eff: { 'pf.3bet': [40, 12], 'f.stab.hu': [40, 28], 'f.rBet.hu': [40, 14] },
          lc: { 'pf.3bet': [80, 8], 'f.stab.hu': [80, 24], 'f.rBet.hu': [80, 10] },
          r7: { 'pf.3bet': [20, 10], 'f.stab.hu': [20, 18], 'f.rBet.hu': [20, 10] },
        },
      },
      pop: {},
    });
    const gs = {
      stage: 'preflop',
      gameVariant: 'plo5',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      pot: 3,
      currentBet: 2,
      toCall: 2,
      minRaise: 2,
      minRaiseTo: 4,
      maxRaiseTo: 7,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 4,
      communityCards: [],
      players: [
        seat({ seat: 1, user_id: 'sb', stack: 200, bet: 1 }),
        seat({ seat: 2, user_id: 'bb', stack: 200, bet: 2 }),
        hero,
        aggIp,
      ],
      actionHistory: [],
      legalActions: ['fold', 'call', 'raise'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    resetPreflopDeterministicRefusedDraws();
    const opts = {
      preflopDecisionIsDeterministic: true,
      omahaHudReadsAreRecencyBlended: true,
      omahaOpponentLifetimeHud: true,
      omahaSeatRelativeAggressionIsPriced: true,
      decisionTimeMs: fixedTime,
    };

    const decisions = new Set<string>();
    for (let s = 0; s < 6; s++) {
      seedFastRandom(harnessStreamSeed('l11-cf', s));
      const before = saveFastRandom();
      const r = withDecisionFireScope(() =>
        HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'balanced', UNIT_MODS, {
          ...opts,
          telemetry: true,
        })
      );
      expect(saveFastRandom()).toBe(before);
      decisions.add(`${r.value.action}:${r.value.amount ?? '-'}`);
    }
    expect(decisions.size).toBe(1);
    expect(preflopDeterministicRefusedDraws()).toBe(0);

    // Silent vs loud telemetry neutrality under active counterfactuals
    seedFastRandom(42);
    const dSilent = HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      'balanced',
      UNIT_MODS,
      { ...opts, telemetry: false }
    );
    seedFastRandom(42);
    const dLoud = withDecisionFireScope(() =>
      HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'balanced', UNIT_MODS, {
        ...opts,
        telemetry: true,
      })
    );
    expect(dLoud.value.action).toBe(dSilent.action);
    expect(dLoud.value.amount).toBe(dSilent.amount);
    expect(dLoud.fired.has('preflop_deterministic_unjittered_strength')).toBe(true);
  });

  it('L12: short-stack NLH cash Nash call determinism, preflopNodeSeed sensitivity, scope guards, and shadow stage registration', () => {
    // 1. Short-stack NLH cash facing a lone open-jam (<= 12bb): hits NASH-call in NLH cash.
    const hero = seat({
      seat: 2,
      user_id: 'ss-cash-bb',
      cards: cards('Kc8d'),
      stack: 18, // 10bb total with 2bb posted
      bet: 2,
    });
    const jammer = seat({
      seat: 3,
      user_id: 'ss-cash-btn',
      stack: 0,
      bet: 20,
      is_all_in: true,
    });
    const gsCashJam = {
      stage: 'preflop',
      gameVariant: 'nlh',
      gameMode: 'cash',
      bettingStructure: 'no_limit',
      pot: 23,
      currentBet: 20,
      toCall: 18,
      minRaise: 18,
      minRaiseTo: 38,
      maxRaiseTo: 20,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 3,
      communityCards: [],
      players: [
        seat({ seat: 1, user_id: 'sb', stack: 199, bet: 1, is_folded: true }),
        hero,
        jammer,
      ],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 3,
          userId: 'ss-cash-btn',
          action: 'all_in',
          amount: 20,
          isFullRaise: true,
        },
        { stage: 'preflop', seat: 1, userId: 'sb', action: 'fold', amount: 0 },
      ],
      legalActions: ['fold', 'call'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    const onResults = new Set<string>();
    for (let s = 0; s < 15; s++) {
      seedFastRandom(harnessStreamSeed('l12-cash-jam', s));
      const d = HorseLogic.decide(
        structuredClone(hero),
        structuredClone(gsCashJam),
        'balanced',
        UNIT_MODS,
        { preflopDecisionIsDeterministic: true, mind: false, telemetry: false }
      );
      onResults.add(`${d.action}:${d.amount ?? '-'}`);
    }
    expect(onResults.size).toBe(1);

    // 2. preflopNodeSeed differentiates is_all_in / is_sitting_out / knownDeadCards
    const seedA = preflopNodeSeed(hero, gsCashJam);
    const gsSitOut = structuredClone(gsCashJam);
    gsSitOut.players[0]!.is_sitting_out = true;
    expect(preflopNodeSeed(hero, gsSitOut)).not.toBe(seedA);
    const heroDead = { ...hero, knownDeadCards: cards('2h') };
    expect(preflopNodeSeed(heroDead, gsCashJam)).not.toBe(seedA);

    // 3. preflopDeterministicInScope excludes fixed_limit, tournaments, PLO6, and 2-board bomb pots
    expect(
      preflopDeterministicInScope(hero, { ...gsCashJam, bettingStructure: 'fixed_limit' })
    ).toBe(false);
    expect(preflopDeterministicInScope(hero, { ...gsCashJam, gameMode: 'tournament' })).toBe(false);
    expect(
      preflopDeterministicInScope(
        { ...hero, cards: cards('AsKsQhJd9c8s') },
        { ...gsCashJam, gameVariant: 'plo6', bettingStructure: 'pot_limit' }
      )
    ).toBe(false);
    expect(
      preflopDeterministicInScope(
        { ...hero, cards: cards('AsKsQhJd9c') },
        {
          ...gsCashJam,
          gameVariant: 'plo5',
          bettingStructure: 'pot_limit',
          bombPot: true,
          boardCount: 2,
        }
      )
    ).toBe(false);

    // 4. OPTION_SHADOW_STAGE stages preflopDecisionIsDeterministic for PLO4/PLO5/NLH cash preflop only
    expect(OPTION_SHADOW_STAGE.preflopDecisionIsDeterministic?.games).toEqual([
      4,
      5,
      'nlh_cash',
      'nlh_lightning',
    ]);
    expect(OPTION_SHADOW_STAGE.preflopDecisionIsDeterministic?.streets).toEqual(['preflop']);
    expect(optionShadowStageInScope(['preflopDecisionIsDeterministic'], hero, gsCashJam)).toEqual([
      'preflopDecisionIsDeterministic',
    ]);
    expect(
      optionShadowStageInScope(['preflopDecisionIsDeterministic'], hero, {
        ...gsCashJam,
        stage: 'flop',
      })
    ).toEqual([]);
    expect(
      optionShadowStageInScope(['preflopDecisionIsDeterministic'], hero, {
        ...gsCashJam,
        gameMode: 'tournament',
      })
    ).toEqual([]);
  });

  it('L13: holdemFlopFirstBetIsPriced + holdemBluffRollIsPricedOnPeople co-activation priority, final-check preservation, and 23-option neutrality', () => {
    const bluffNodes = loadHoldemBluffRollNodes();
    const flopNodes = loadHoldemFlopFirstBetNodes();
    const BOTH = {
      holdemFlopFirstBetIsPriced: true,
      holdemBluffRollIsPricedOnPeople: true,
    };
    const ALL_23_OPTIONS = {
      ...ALL_21_OPTIONS,
      ...BOTH,
      holdemRiverBluffIsPricedOnPeople: true,
      holdemTurnBluffIsPricedOnPeople: true,
    };
    const FLOP_RX = /^holdem_flop_first_bet_/;
    const BLUFF_RX = /^holdem_bluff_roll_people_/;

    // 1. On the flop, holdemFlopFirstBetIsPriced strictly owns flop c-bet and pure-bluff sites:
    //    bluffRollOnPeople must never double-fire on any flop node when both options are ON.
    let flopCoActiveHits = 0;
    for (const n of bluffNodes.filter((x) => x.street === 'flop' && x.tag.startsWith('site_'))) {
      const onlyBluff = holdemBluffRollDecide(
        n,
        { holdemBluffRollIsPricedOnPeople: true },
        1,
        false
      );
      const both = holdemBluffRollDecide(n, BOTH, 1, false);
      if ([...onlyBluff.fired].some((f) => BLUFF_RX.test(f))) {
        expect(
          [...both.fired].some((f) => FLOP_RX.test(f)),
          `${n.k}: flop price owns flop`
        ).toBe(true);
        expect(
          [...both.fired].some((f) => BLUFF_RX.test(f)),
          `${n.k}: bluff-roll price never double-fires on flop when flop price is ON`
        ).toBe(false);
        flopCoActiveHits++;
      }
    }
    expect(flopCoActiveHits).toBeGreaterThanOrEqual(2);

    // 2. On turn/river, holdemFlopFirstBetIsPriced stands aside completely and holdemBluffRollIsPricedOnPeople owns purebluff.
    let turnBluffHits = 0;
    for (const n of bluffNodes.filter((x) => x.street === 'turn' && x.tag === 'site_purebluff')) {
      const both = holdemBluffRollDecide(n, BOTH, 1, false);
      expect(
        [...both.fired].some((f) => FLOP_RX.test(f)),
        `${n.k}: no flop receipt on turn`
      ).toBe(false);
      if ([...both.fired].some((f) => BLUFF_RX.test(f))) turnBluffHits++;
    }
    expect(turnBluffHits).toBeGreaterThanOrEqual(1);

    // 3. Co-activation with holdemCashAdaptationParityIsPriced + holdemOpeningValueBetIsPriced + ALL_23_OPTIONS:
    //    a FINAL flop check from holdemFlopFirstBetIsPriced is never overridden into a bet by holdemOpeningPriced.
    let finalChecksPreserved = 0;
    for (const n of flopNodes.filter((x) => x.street === 'flop' && x.tag.startsWith('site_'))) {
      const res = holdemFlopFirstBetDecide(
        n,
        {
          ...ALL_23_OPTIONS,
          holdemOpeningValueBetIsPriced: true,
        },
        1,
        false
      );
      expect(
        [...res.fired].some((f) => BLUFF_RX.test(f)),
        `${n.k}: no double-fire under ALL_23`
      ).toBe(false);
      if (res.fired.has('holdem_flop_first_bet_priced_check')) {
        expect(res.decision.action, `${n.k}: final flop check preserved under parity+opening`).toBe(
          'check'
        );
        finalChecksPreserved++;
      }
      if (res.decision.action === 'bet') {
        expect(Number.isFinite(res.decision.amount)).toBe(true);
        expect(res.decision.amount!).toBeGreaterThan(0);
      }
    }
    expect(finalChecksPreserved).toBeGreaterThan(0);

    // 4. Co-activation with horseEstimatesAreSeededPerNode: flop price decision + size become seed-invariant across seeds.
    for (const n of flopNodes.filter((x) => x.tag === 'site_cbet').slice(0, 3)) {
      const baseline = holdemFlopFirstBetDecide(
        n,
        { ...BOTH, horseEstimatesAreSeededPerNode: true, horseCoreEvIsDeterministic: true },
        11,
        false
      ).decision;
      for (const s of [22, 33, 44]) {
        const alt = holdemFlopFirstBetDecide(
          n,
          { ...BOTH, horseEstimatesAreSeededPerNode: true, horseCoreEvIsDeterministic: true },
          s,
          false
        ).decision;
        expect({ action: alt.action, amount: alt.amount ?? 0 }, `${n.k} seed ${s}`).toEqual({
          action: baseline.action,
          amount: baseline.amount ?? 0,
        });
      }
    }

    // 5. Telemetry neutrality under ALL_23_OPTIONS on a real flop node.
    const sample = flopNodes.find((x) => x.tag === 'site_cbet')!;
    HorseMind.reset();
    seedFastRandom(harnessStreamSeed('nlh-flop-23-tele', 0));
    const dOff = HorseLogic.decide(
      structuredClone(sample.player),
      structuredClone(sample.gs),
      'grinder' as never,
      UNIT_MODS as never,
      { ...ALL_23_OPTIONS, mind: false, telemetry: false } as never
    );
    const rngOff = saveFastRandom();
    enableBrainTelemetry();
    HorseMind.reset();
    seedFastRandom(harnessStreamSeed('nlh-flop-23-tele', 0));
    const dOn = HorseLogic.decide(
      structuredClone(sample.player),
      structuredClone(sample.gs),
      'grinder' as never,
      UNIT_MODS as never,
      { ...ALL_23_OPTIONS, mind: false, telemetry: true } as never
    );
    const rngOn = saveFastRandom();
    expect(dOn.action).toBe(dOff.action);
    expect(dOn.amount).toBe(dOff.amount);
    expect(rngOn).toBe(rngOff);
  });

  it('L10: NLH flop-roll boundary hardening (minBet floor, 0-pot, 0-stack/short villain, NaN, sizingMultiplier, multi-board, shadow scope)', () => {
    const emptyRecs = { recent: null, lifetime: null, riverRecent: null };
    const preRaise = [{ seat: 1, stage: 'preflop', action: 'raise' }];

    // 1. minRatio filters out sub-minBet candidate sizes in limped pots <= 3bb (e.g., pot=2, minBet=1 => minRatio=0.5).
    const unflooredBluff = holdemBluffRollOnPeopleVerdict('flop', preRaise, 1, 0, emptyRecs, 10);
    const flooredBluff = holdemBluffRollOnPeopleVerdict('flop', preRaise, 1, 0, emptyRecs, 10, 0.5);
    expect(unflooredBluff.ratio).toBe(0.33);
    if (flooredBluff.ratio !== null) expect(flooredBluff.ratio).toBeGreaterThanOrEqual(0.5);

    const flooredFlop = holdemFlopFirstBetVerdict({
      line: 'agg',
      record: null,
      equity: 0.25,
      iterations: 300,
      drawFloor: 0.1,
      maxRatio: 10,
      minRatio: 0.5,
    });
    if (flooredFlop.ratio !== null) expect(flooredFlop.ratio).toBeGreaterThanOrEqual(0.5);

    // 2. NaN / non-finite / 0-pot / 0-stack / duplicate-card guards never produce NaN or throw.
    expect(holdemBluffRollGainLowerBound(Number.NaN, 0.2, 0.5)).toBe(0);
    expect(holdemBluffRollGainLowerBound(0.5, Number.NaN, 0.5)).toBe(0);
    expect(holdemBluffRollGainLowerBound(0.5, 0.2, Number.NaN)).toBe(0);
    expect(holdemBluffRollGainLowerBound(0.5, 0.2, 0)).toBe(0);
    expect(
      holdemBluffRollOnPeopleVerdict('flop', preRaise, 1, Number.NaN, emptyRecs, 10).ratio
    ).toBeNull();
    expect(holdemBluffRollOnPeopleVerdict('flop', preRaise, 1, 0.1, emptyRecs, 0).ratio).toBeNull();
    expect(
      holdemBluffRollOnPeopleVerdict('flop', preRaise, 1, 0.1, emptyRecs, Number.NaN).ratio
    ).toBeNull();
    expect(
      holdemBluffRollOnPeopleVerdict('flop', preRaise, 1, 0.1, emptyRecs, 10, Infinity).ratio
    ).toBeNull();

    expect(holdemFlopFirstBetFold('agg', Number.NaN, null).fold).toBe(0.01);
    expect(holdemFlopFirstBetFold('agg', 0, null).fold).toBe(0.01);
    expect(holdemFlopFirstBetRaise('agg', Number.NaN)).toBe(0);
    expect(holdemFlopDrawFloor(Number.NaN)).toBe(0);
    expect(holdemFlopFirstBetGain(Number.NaN, 0.1, 0.5, 0.1, 0.5)).toBe(0);
    expect(holdemFlopFirstBetGain(0.4, Number.NaN, 0.5, 0.1, 0.5)).toBe(0);
    expect(holdemFlopFirstBetGain(0.4, 0.1, Number.NaN, 0.1, 0.5)).toBe(0);
    expect(holdemFlopFirstBetGain(0.4, 0.1, 0.5, Number.NaN, 0.5)).toBe(0);
    expect(holdemFlopFirstBetGain(0.4, 0.1, 0.5, 0.1, 0)).toBe(0);
    expect(holdemFlopOuts(cards('AhAh'), cards('2h7h9c'))).toBe(0);
    expect(
      holdemFlopFirstBetVerdict({
        line: 'agg',
        record: null,
        equity: Number.NaN,
        iterations: 300,
        drawFloor: 0.1,
        maxRatio: 10,
      }).ratio
    ).toBeNull();
    expect(
      holdemFlopFirstBetVerdict({
        line: 'agg',
        record: null,
        equity: 0.7,
        iterations: 300,
        drawFloor: 0.1,
        maxRatio: 0,
      }).ratio
    ).toBeNull();

    // 3. Scope excludes 3-board, boardCount > 1, wagersCapped, and gs.tournament != null.
    const viNlh = { isOmaha: false, isShortDeck: false, isFixedLimit: false, holeCount: 2 };
    const hSeat = seat({ seat: 1, user_id: 'h', cards: cards('AsKd'), stack: 100 });
    const baseFlopGs = {
      stage: 'flop',
      gameVariant: 'nlh',
      gameMode: 'cash',
      communityCards: cards('7c8d2s'),
    } as unknown as HorseGameStateV2;
    expect(holdemBluffRollOnPeopleInScope(hSeat, baseFlopGs, viNlh, 1, false)).toBe(true);
    expect(holdemFlopFirstBetInScope(hSeat, baseFlopGs, viNlh, 1, false, false)).toBe(true);
    for (const bad of [
      { boardCount: 2 },
      { communityCards2: cards('3c4d5s') },
      { communityCards3: cards('3c4d5s') },
      { wagersCapped: true },
      { tournament: { id: 't1' } },
      { bombPot: true },
      { allInOrFold: true },
    ]) {
      const badGs = { ...baseFlopGs, ...bad } as unknown as HorseGameStateV2;
      expect(holdemBluffRollOnPeopleInScope(hSeat, badGs, viNlh, 1, false)).toBe(false);
      expect(holdemFlopFirstBetInScope(hSeat, badGs, viNlh, 1, false, false)).toBe(false);
    }

    // 4. End-to-end HorseLogic.decide boundary tests: 0-pot, 0-stack villain, legalActions=['check'], sizingMultiplier=0.
    const sample = loadHoldemFlopFirstBetNodes().find((x) => x.tag === 'site_cbet')!;
    const runEdge = (
      mutate: (p: SeatPlayer, g: HorseGameStateV2) => void,
      mods = UNIT_MODS,
      opts: Record<string, unknown> = {
        holdemFlopFirstBetIsPriced: true,
        holdemBluffRollIsPricedOnPeople: true,
      }
    ) => {
      enableBrainTelemetry();
      const p = structuredClone(sample.player);
      const g = structuredClone(sample.gs);
      mutate(p, g);
      return withDecisionFireScope(() => {
        HorseMind.reset();
        seedFastRandom(7);
        return HorseLogic.decide(
          p,
          g,
          'grinder' as never,
          mods as never,
          {
            ...opts,
            mind: false,
            telemetry: true,
          } as never
        );
      });
    };

    // Villain has 0 stack (already all-in): must not price a bet.
    const zeroVillain = runEdge((_p, g) => {
      for (const pl of g.players) if (pl.seat !== sample.player.seat) pl.stack = 0;
    });
    expect(zeroVillain.value.action).toBe('check');
    expect(zeroVillain.fired.has('holdem_flop_first_bet_priced_bet')).toBe(false);
    expect(zeroVillain.fired.has('holdem_bluff_roll_people_bet')).toBe(false);

    // Hero has 0 stack: must check cleanly.
    const zeroHero = runEdge((p, g) => {
      p.stack = 0;
      g.maxRaiseTo = 0;
    });
    expect(zeroHero.value.action).toBe('check');
    expect(zeroHero.fired.has('holdem_flop_first_bet_priced_bet')).toBe(false);

    // Pot = 0: must check cleanly, zero NaN.
    const zeroPot = runEdge((_p, g) => {
      g.pot = 0;
    });
    expect(zeroPot.value.action).toBe('check');
    expect(zeroPot.fired.has('holdem_flop_first_bet_priced_bet')).toBe(false);

    // legalActions = ['check'] only: must never emit _bet receipt or illegal bet.
    const checkOnly = runEdge((_p, g) => {
      g.legalActions = ['check'];
    });
    expect(checkOnly.value.action).toBe('check');
    expect(checkOnly.fired.has('holdem_flop_first_bet_priced_bet')).toBe(false);
    expect(checkOnly.fired.has('holdem_bluff_roll_people_bet')).toBe(false);

    // Corrupt sizingMultiplier=0 with holdemBluffRollIsPricedOnPeople alone: must never emit illegal bet or 0-amount bet.
    const zeroMult = runEdge(
      () => {},
      { ...UNIT_MODS, sizingMultiplier: 0 },
      { holdemBluffRollIsPricedOnPeople: true }
    );
    if (zeroMult.value.action === 'bet') {
      expect(Number.isFinite(zeroMult.value.amount)).toBe(true);
      expect(zeroMult.value.amount!).toBeGreaterThanOrEqual(
        sample.gs.minRaiseTo ?? sample.gs.bigBlind
      );
    }

    // 5. Explicit HorseOptionShadowStage scope checks: never runs on Omaha or tournaments; flopFirstBet is flop-only.
    expect(OPTION_SHADOW_STAGE.holdemFlopFirstBetIsPriced).toBeDefined();
    expect(OPTION_SHADOW_STAGE.holdemBluffRollIsPricedOnPeople).toBeDefined();
    const bothOpts = ['holdemFlopFirstBetIsPriced', 'holdemBluffRollIsPricedOnPeople'] as const;
    const pNlh = seat({ seat: 1, user_id: 'h', cards: cards('AsKd'), stack: 100 });
    const pPlo4 = seat({ seat: 1, user_id: 'h', cards: cards('AsKdQhJc'), stack: 100 });
    const pPlo5 = seat({ seat: 1, user_id: 'h', cards: cards('AsKdQhJc9s'), stack: 100 });
    expect(
      optionShadowStageInScope(bothOpts, pNlh, {
        gameVariant: 'nlh',
        gameMode: 'cash',
        stage: 'flop',
      })
    ).toEqual(['holdemFlopFirstBetIsPriced', 'holdemBluffRollIsPricedOnPeople']);
    expect(
      optionShadowStageInScope(bothOpts, pNlh, {
        gameVariant: 'nlh',
        gameMode: 'cash',
        isLightning: true,
        stage: 'flop',
      })
    ).toEqual(['holdemFlopFirstBetIsPriced', 'holdemBluffRollIsPricedOnPeople']);
    expect(
      optionShadowStageInScope(bothOpts, pNlh, {
        gameVariant: 'nlh',
        gameMode: 'cash',
        stage: 'turn',
      })
    ).toEqual(['holdemBluffRollIsPricedOnPeople']);
    expect(
      optionShadowStageInScope(bothOpts, pNlh, {
        gameVariant: 'nlh',
        gameMode: 'cash',
        stage: 'river',
      })
    ).toEqual(['holdemBluffRollIsPricedOnPeople']);
    expect(
      optionShadowStageInScope(bothOpts, pNlh, {
        gameVariant: 'nlh',
        gameMode: 'cash',
        stage: 'preflop',
      })
    ).toEqual([]);
    expect(
      optionShadowStageInScope(bothOpts, pNlh, {
        gameVariant: 'nlh',
        gameMode: 'tournament',
        stage: 'flop',
      })
    ).toEqual([]);
    expect(
      optionShadowStageInScope(bothOpts, pPlo4, {
        gameVariant: 'plo4',
        gameMode: 'cash',
        stage: 'flop',
      })
    ).toEqual([]);
    expect(
      optionShadowStageInScope(bothOpts, pPlo5, {
        gameVariant: 'plo5',
        gameMode: 'cash',
        stage: 'flop',
      })
    ).toEqual([]);
  });

  it('L15 (RV-MUCKED CO-ACT): omahaRiverRecordCountsMuckedBets co-activates cleanly with all 21 hardened options, recency, own-cell, shadow stage, and telemetry neutrality', () => {
    expect(OPTION_SHADOW_STAGE.omahaRiverRecordCountsMuckedBets).toEqual({
      games: [4, 5],
      streets: ['river'],
      companions: ['omahaFacingBetEv', 'omahaFacingBetPriorIsPeopleMeasured'],
    });
    const plo5Hero = { cards: cards('AsKh9d6c2s') };
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], plo5Hero, {
        gameVariant: 'plo5',
        stage: 'river',
        gameMode: 'cash',
        boardCount: 1,
        bombPot: false,
      })
    ).toEqual(['omahaRiverRecordCountsMuckedBets']);
    expect(
      optionShadowStageInScope(['omahaRiverRecordCountsMuckedBets'], plo5Hero, {
        gameVariant: 'plo5',
        stage: 'turn',
        gameMode: 'cash',
        boardCount: 1,
        bombPot: false,
      })
    ).toEqual([]);

    const t0 = Date.UTC(2026, 11, 5, 12, 0, 0);
    const board = cards('KhQs8d7c3h');
    // Seed 14 population river bets (other persons) so omahaRecordReadsItsOwnCell is non-thin (>= 12)
    for (let i = 0; i < 14; i++) {
      const uid = `rv-pop-${i % 5}`;
      const isVal = i < 8;
      omahaBetReadLearn({
        handKey: `rv-coact-pop-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: t0 + i * 60_000,
        board,
        shown: new Map([[uid, isVal ? cards('KdKcAs4d2h') : cards('Js9c6h5d2s')]]),
        showdown: [
          { user_id: 'rv-caller', mucked: false },
          { user_id: uid, mucked: false },
        ],
        actions: [
          {
            stage: 'preflop',
            userId: uid,
            action: 'raise',
            amount: 6,
            origin: 'player',
            timestamp: t0 + i * 60_000,
          },
          {
            stage: 'preflop',
            userId: 'rv-caller',
            action: 'call',
            amount: 6,
            origin: 'player',
            timestamp: t0 + i * 60_000,
          },
          {
            stage: 'river',
            userId: uid,
            action: 'bet',
            amount: 12,
            origin: 'player',
            timestamp: t0 + i * 60_000,
            publicNode: { pot: 12, toCall: 0 },
          },
          {
            stage: 'river',
            userId: 'rv-caller',
            action: 'call',
            amount: 12,
            origin: 'player',
            timestamp: t0 + i * 60_000,
            publicNode: { pot: 24, toCall: 12 },
          },
        ],
      });
    }
    // Seed villain with 4 old shown river value bets + 10 recent called-and-mucked river bets
    for (let i = 0; i < 4; i++) {
      omahaBetReadLearn({
        handKey: `rv-coact-v-old-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: t0 + (20 + i) * 60_000,
        board,
        shown: new Map([['rv-villain', cards('KdKcAs4d2h')]]),
        showdown: [
          { user_id: 'rv-caller', mucked: false },
          { user_id: 'rv-villain', mucked: false },
        ],
        actions: [
          {
            stage: 'preflop',
            userId: 'rv-villain',
            action: 'raise',
            amount: 6,
            origin: 'player',
            timestamp: t0 + (20 + i) * 60_000,
          },
          {
            stage: 'preflop',
            userId: 'rv-caller',
            action: 'call',
            amount: 6,
            origin: 'player',
            timestamp: t0 + (20 + i) * 60_000,
          },
          {
            stage: 'river',
            userId: 'rv-villain',
            action: 'bet',
            amount: 12,
            origin: 'player',
            timestamp: t0 + (20 + i) * 60_000,
            publicNode: { pot: 12, toCall: 0 },
          },
          {
            stage: 'river',
            userId: 'rv-caller',
            action: 'call',
            amount: 12,
            origin: 'player',
            timestamp: t0 + (20 + i) * 60_000,
            publicNode: { pot: 24, toCall: 12 },
          },
        ],
      });
    }
    const t1 = t0 + 30 * 3_600_000;
    for (let i = 0; i < 10; i++) {
      omahaBetReadLearn({
        handKey: `rv-coact-v-muck-${i}`,
        variant: 'plo5',
        mode: 'cash',
        boardCount: 1,
        bombPot: false,
        handTimestampMs: t1 + i * 60_000,
        board,
        shown: new Map(),
        showdown: [
          { user_id: 'rv-caller', mucked: false },
          { user_id: 'rv-villain', mucked: true },
        ],
        actions: [
          {
            stage: 'preflop',
            userId: 'rv-villain',
            action: 'raise',
            amount: 6,
            origin: 'player',
            timestamp: t1 + i * 60_000,
          },
          {
            stage: 'preflop',
            userId: 'rv-caller',
            action: 'call',
            amount: 6,
            origin: 'player',
            timestamp: t1 + i * 60_000,
          },
          {
            stage: 'river',
            userId: 'rv-villain',
            action: 'bet',
            amount: 12,
            origin: 'player',
            timestamp: t1 + i * 60_000,
            publicNode: { pot: 12, toCall: 0 },
          },
          {
            stage: 'river',
            userId: 'rv-caller',
            action: 'call',
            amount: 12,
            origin: 'player',
            timestamp: t1 + i * 60_000,
            publicNode: { pot: 24, toCall: 12 },
          },
        ],
      });
    }

    // Verify own-cell + recency key agreement directly
    const keyOn = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(1),
      line: 'any',
      countsHidden: true,
    })!;
    const rec = omahaBetReadWithRecency(
      true,
      () => omahaOwnRecordOf('rv-villain', keyOn, true),
      t1 + 20 * 60_000
    )!;
    expect(omahaOwnRecordIncludedHidden(rec)).toBe(true);
    const ownRef = ownReferenceOf(rec)!;
    expect(ownRef.value).not.toBeNull();
    expect(recordKeyDifferences(rec.key, ownRef.key)).toEqual([]);

    // End-to-end through HorseLogic.decide with ALL_21_OPTIONS + omahaFacingBetEv + omahaFacingBetPriorIsPeopleMeasured + omahaRiverRecordCountsMuckedBets
    const hero = seat({
      seat: 1,
      user_id: 'rv-hero',
      cards: cards('AsKh9d6c2s'),
      stack: 160,
      bet: 0,
      totalInvested: 12,
    });
    const villain = seat({
      seat: 2,
      user_id: 'rv-villain',
      stack: 140,
      bet: 24,
      totalInvested: 36,
    });
    const gs = {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      bombPot: false,
      boardCount: 1,
      pot: 48,
      currentBet: 24,
      toCall: 24,
      minRaise: 24,
      minRaiseTo: 48,
      maxRaiseTo: 96,
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      communityCards: board,
      players: [hero, villain],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 2,
          userId: 'rv-villain',
          action: 'raise',
          amount: 6,
          timestamp: t1 + 15 * 60_000,
        },
        {
          stage: 'preflop',
          seat: 1,
          userId: 'rv-hero',
          action: 'call',
          amount: 6,
          timestamp: t1 + 15 * 60_000 + 1,
        },
        {
          stage: 'flop',
          seat: 1,
          userId: 'rv-hero',
          action: 'check',
          amount: 0,
          timestamp: t1 + 15 * 60_000 + 2,
        },
        {
          stage: 'flop',
          seat: 2,
          userId: 'rv-villain',
          action: 'check',
          amount: 0,
          timestamp: t1 + 15 * 60_000 + 3,
        },
        {
          stage: 'turn',
          seat: 1,
          userId: 'rv-hero',
          action: 'check',
          amount: 0,
          timestamp: t1 + 15 * 60_000 + 4,
        },
        {
          stage: 'turn',
          seat: 2,
          userId: 'rv-villain',
          action: 'check',
          amount: 0,
          timestamp: t1 + 15 * 60_000 + 5,
        },
        {
          stage: 'river',
          seat: 1,
          userId: 'rv-hero',
          action: 'check',
          amount: 0,
          timestamp: t1 + 15 * 60_000 + 6,
        },
        {
          stage: 'river',
          seat: 2,
          userId: 'rv-villain',
          action: 'bet',
          amount: 24,
          timestamp: t1 + 15 * 60_000 + 7,
        },
      ],
      legalActions: ['fold', 'call', 'raise'],
      stateSchemaVersion: 1,
    } as unknown as HorseGameStateV2;

    const fullOpts = {
      ...ALL_21_OPTIONS,
      omahaFacingBetEv: true,
      omahaFacingBetPriorIsPeopleMeasured: true,
      omahaRiverRecordCountsMuckedBets: true,
      mind: true,
      decisionTimeMs: t1 + 20 * 60_000,
    };
    seedFastRandom(42);
    const silent = HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      'balanced',
      UNIT_MODS,
      {
        ...fullOpts,
        telemetry: false,
      }
    );
    const rngSilent = saveFastRandom();
    enableBrainTelemetry();
    seedFastRandom(42);
    const { result: loud, census } = withRecordCensus(() =>
      withDecisionFireScope(() =>
        HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'balanced', UNIT_MODS, {
          ...fullOpts,
          telemetry: true,
        })
      )
    );
    const rngLoud = saveFastRandom();
    expect(loud.value.action).toBe(silent.action);
    expect(loud.value.amount).toBe(silent.amount);
    expect(rngLoud).toBe(rngSilent);
    expect(loud.fired.has('omaha_river_mucked_bets_record_read')).toBe(true);
    // Telemetry counterfactual must NEVER pollute RecordCensus with mismatched or off-arm comparisons
    expect(
      census.comparisons.filter(
        (c) => !c.record || recordKeyDifferences(c.record, c.reference).length > 0
      )
    ).toEqual([]);
  });
});
