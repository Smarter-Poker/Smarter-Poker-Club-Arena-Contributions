import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { equityGovernor } from './EquityLoadGovernor.js';
import { drawsIn } from './HorseDecisionRollCensus.test-support.js';
import { estimateNodeSeed } from './HorseEstimateNodeSeed.js';
import {
  ESTIMATE_SITE,
  clearPreflopEquitySeededCache,
  closeEstimateFrame,
  estimateCallerPinIsOpen,
  estimateStreamStart,
  fastRandom,
  openEstimateFrame,
  preflopEquity,
  restoreFastRandom,
  saveFastRandom,
  seedFastRandom,
  setEquityDepth,
  simulateCorrelatedMultiBoardEquity,
  variantInfo,
} from './HorseEval.js';
import {
  holdemPremiumAggressionVerdict,
  type HoldemPremiumDecision,
  type HoldemPremiumInput,
} from './HorseHoldemPremiumAggression.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaBetReadLearn,
  omahaBetReadReset,
  type OmahaBetReadAction,
} from './HorseOmahaBetRead.js';
import {
  bombPotFacingBetPrice,
  clearBombPotPriceCache,
  omahaBombPotFacingBetRule,
} from './HorseOmahaBombPotFacingBetPriced.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  OptionSwitchHolder,
  optionSwitchSourceFromStates,
  type OptionSwitchStates,
} from './HorseOptionSwitch.js';
import { OPTION_SHADOW_STAGE } from './HorseOptionShadowStage.js';
import {
  OptionTrialHolder,
  optionTrialArmOf,
  optionTrialOptionAdmissible,
  optionTrialScreen,
  optionTrialSideOf,
  parseOptionTrialConfig,
} from './HorseOptionTrial.js';
import {
  priceMonsterSlowplay,
  riskAdjustedCallUtility,
  slowplayCalledEquity,
  type SlowplayOpponentInput,
} from './HorseSlowplayPriced.js';
import { tokenCallNodeSeed } from './HorseTokenCallNodeKeyedEquity.js';
import {
  buildHorseDecisionKey,
  type DeepHorseDecisionRequest,
  type DeepHorseDecisionResult,
  type FastHorseDecisionRequest,
  type FastHorseDecisionResult,
  type HorseDecisionWorkerResponse,
} from './horseDecision/protocol.js';
import {
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from './horseDecision/workerRuntime.js';
import { liveHorsePhase8Safety } from './HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from './HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../gto/SolverPolicyArtifactLoader.js';
import { currentReplaySolverStores } from './horseDecision/replay/references.js';
import { qualifiedReplayAdmissions } from './horseDecision/replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './horseDecision/replay/fixtures/index.js';
import { clearDecisionHud, hudStat, installDecisionHud } from './opponentHud/OpponentHud.js';
import { stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import BOMB_FIXTURE from './anOmahaBombPotFacingBetIsPriced.fixture.json';

// MECHANISM TEST (2026-12-08): this file pins how the option decides WHEN IT ACTS. Since the per-mode re-grade of
// 2026-12-08 the production table (HorseOptionModeEvidence.ts) refuses the option in the modes whose evidence is not
// met, so here every mode is read as MET. That the production table is obeyed is pinned by
// anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts and aPremiumFourBetOneSizeStaysInItsGradedScope.law.test.ts.
vi.mock('./HorseOptionModeEvidence.js', async (original) => ({
  ...(await original<typeof import('./HorseOptionModeEvidence.js')>()),
  horseOptionActsInMode: () => true,
}));

const SUITS: Record<string, CardSuit> = {
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
  s: 'spades',
};

function cards(text: string): Card[] {
  const clean = text.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

describe('Builder A2 forensic hardening regression tests', () => {
  beforeEach(() => {
    HorseMind.reset();
    omahaBetReadReset();
    clearBombPotPriceCache();
    clearPreflopEquitySeededCache();
    clearDecisionHud();
    setEquityDepth(1);
    equityGovernor.__setScaleForTest(null);
    enableBrainTelemetry();
    drainFires();
  });

  afterEach(() => {
    closeEstimateFrame(0);
    setEquityDepth(1);
    equityGovernor.__setScaleForTest(null);
    clearDecisionHud();
    omahaBetReadReset();
    clearBombPotPriceCache();
    HorseMind.reset();
    drainFires();
  });

  describe('HorseEval (M-C1, M-M3, M-M4)', () => {
    it('M-C1: simulateCorrelatedMultiBoardEquity forwards extra inside openEstimateFrame and keys gates deterministically', () => {
      const vi = variantInfo('plo5');
      const hero = cards('AsKsQsJsTs');
      const b1 = cards('Ah9h4c');
      const b2 = cards('KdJd2s');
      let poolSeen = 0;
      const prev = openEstimateFrame(0x13579bdf);
      try {
        const tight = simulateCorrelatedMultiBoardEquity(
          hero,
          [b1, b2],
          2,
          vi,
          120,
          [null, null],
          [],
          [null, null],
          {
            prefix: true,
            fullBandIsRandom: true,
            gates: [{ fraction: 0.25, tight: 0.05 }, null],
            onPool: (sz) => {
              poolSeen = sz;
            },
          }
        );
        expect(tight.prefixEquity).toBeDefined();
        expect(tight.prefixEquity?.length).toBe(3);
        expect(tight.gated).toBe(true);
        expect(poolSeen).toBeGreaterThan(0);

        const wide = simulateCorrelatedMultiBoardEquity(
          hero,
          [b1, b2],
          2,
          vi,
          120,
          [null, null],
          [],
          [null, null],
          {
            prefix: true,
            fullBandIsRandom: true,
            gates: [{ fraction: 0.6, below: 0.5 }, null],
          }
        );
        expect(wide.prefixEquity).toBeDefined();
        expect(wide.gated).toBe(true);
        expect(wide.meanEquity).not.toBe(tight.meanEquity);
      } finally {
        closeEstimateFrame(prev);
      }
    });

    it('M-M3: 7-opponent PLO5 2-board bomb pot with gated opponent never corrupts deck shuffle', () => {
      const vi = variantInfo('plo5');
      const hero = cards('AsKsQs9d8d');
      const b1 = cards('Ah7h2c');
      const b2 = cards('KdJd3s');
      // 52 - 11 known = 41 deck cards; cardsNeeded = 4 + 7*5 = 39 <= 41; after removing 5 gated cards nLive = 36 < 39.
      seedFastRandom(20261207);
      const res = simulateCorrelatedMultiBoardEquity(
        hero,
        [b1, b2],
        7,
        vi,
        80,
        Array(7).fill(null),
        [],
        Array(7).fill(null),
        {
          prefix: true,
          fullBandIsRandom: true,
          gates: [{ fraction: 0.35, below: 0.25 }, null, null, null, null, null, null],
        }
      );
      expect(res.gated).toBe(true);
      expect(res.samples).toBe(80);
      expect(Number.isFinite(res.meanEquity)).toBe(true);
      expect(res.meanEquity).toBeGreaterThanOrEqual(0);
      expect(res.meanEquity).toBeLessThanOrEqual(1);
      expect(res.prefixEquity?.length).toBe(8);
      for (const eq of res.prefixEquity!) {
        expect(Number.isFinite(eq)).toBe(true);
        expect(eq).toBeGreaterThanOrEqual(0);
        expect(eq).toBeLessThanOrEqual(1);
      }
    });

    it('M-M4: caller-pin restores cleanly after intermediate draws, nested pins, and nested frames', () => {
      const prev1 = openEstimateFrame(0xaaaa1111);
      try {
        const s0 = saveFastRandom();
        fastRandom(); // advances rngState before seedFastRandom!
        seedFastRandom(12345);
        expect(estimateCallerPinIsOpen()).toBe(true);
        // Nested pin inside pin
        const s1 = saveFastRandom();
        seedFastRandom(67890);
        expect(estimateCallerPinIsOpen()).toBe(true);
        // Nested frame preserves outer pin state on close
        const prev2 = openEstimateFrame(0xbbbb2222);
        try {
          expect(estimateCallerPinIsOpen()).toBe(false);
        } finally {
          closeEstimateFrame(prev2);
        }
        expect(estimateCallerPinIsOpen()).toBe(true);
        // Closing inner pin keeps outer pin open
        restoreFastRandom(s1);
        expect(estimateCallerPinIsOpen()).toBe(true);
        // Closing outer pin (despite intermediate fastRandom() before seed) closes pin!
        restoreFastRandom(s0);
        expect(estimateCallerPinIsOpen()).toBe(false);
      } finally {
        closeEstimateFrame(prev1);
      }
      expect(estimateCallerPinIsOpen()).toBe(false);
    });

    it('M-M4: estimateStreamStart accepts optional parts for distinct deterministic streams', () => {
      const prev = openEstimateFrame(0x55aa55aa);
      try {
        const base = estimateStreamStart(ESTIMATE_SITE.JOINT);
        expect(estimateStreamStart(ESTIMATE_SITE.JOINT)).toBe(base);
        const a = estimateStreamStart(ESTIMATE_SITE.JOINT, ['flop', 1]);
        const b = estimateStreamStart(ESTIMATE_SITE.JOINT, ['flop', 2]);
        expect(a).not.toBe(base);
        expect(a).not.toBe(b);
        expect(estimateStreamStart(ESTIMATE_SITE.JOINT, ['flop', 1])).toBe(a);
      } finally {
        closeEstimateFrame(prev);
      }
    });

    it('M-M4: preflopEquitySeededCache ignores transient equityDepth and equityGovernor scaling', () => {
      const vi = variantInfo('nlh');
      const hole = cards('AhKs');
      const prev = openEstimateFrame(0x77778888);
      try {
        clearPreflopEquitySeededCache();
        setEquityDepth(1);
        equityGovernor.__setScaleForTest(1);
        const canonical = preflopEquity(hole, 2, vi, 'nlh');

        clearPreflopEquitySeededCache();
        setEquityDepth(6);
        equityGovernor.__setScaleForTest(0.25);
        const underLoadAndDeep = preflopEquity(hole, 2, vi, 'nlh');

        expect(underLoadAndDeep).toBe(canonical);
      } finally {
        closeEstimateFrame(prev);
      }
    });
  });

  describe('HorseEstimateNodeSeed (M-m4)', () => {
    it('differentiates sitting-out seats and knownDeadCards while staying byte-identical when default/absent', () => {
      const player = {
        seat: 1,
        stack: 100,
        bet: 0,
        cards: cards('AsKs'),
      };
      const gs = {
        stage: 'flop',
        gameVariant: 'nlh',
        pot: 20,
        currentBet: 0,
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 2,
        communityCards: cards('Ah7d2c'),
        players: [
          { seat: 1, stack: 100, bet: 0, is_folded: false, is_all_in: false },
          { seat: 2, stack: 100, bet: 0, is_folded: false, is_all_in: false },
        ],
        actionHistory: [],
      };
      const base = estimateNodeSeed(player, gs);
      // Explicit false / empty dead cards are byte-identical to absent
      expect(
        estimateNodeSeed(
          { ...player, knownDeadCards: [] },
          {
            ...gs,
            players: gs.players.map((p) => ({ ...p, is_sitting_out: false })),
          }
        )
      ).toBe(base);
      // Sitting out changes seed
      expect(
        estimateNodeSeed(player, {
          ...gs,
          players: [gs.players[0]!, { ...gs.players[1]!, is_sitting_out: true }],
        })
      ).not.toBe(base);
      // Known dead cards change seed (order-independent)
      const dead1 = estimateNodeSeed({ ...player, knownDeadCards: cards('QhJc') }, gs);
      const dead2 = estimateNodeSeed({ ...player, knownDeadCards: cards('JcQh') }, gs);
      expect(dead1).not.toBe(base);
      expect(dead1).toBe(dead2);
    });
  });

  describe('HorseOmahaBombPotFacingBetPriced (M-C6, M-M1, M-M2, M-M7, M-M10, M-m5)', () => {
    const FX = BOMB_FIXTURE as unknown as ComplaintFixture;
    const node = (ord: number) => FX.actions.find((a) => a.ord === ord)!;
    const baseInp = {
      enabled: true,
      tournament: false,
      inPosition: false,
      deduction: 0,
      telemetry: false,
    };

    it('M-C6: subtracts uncallable excess, sets realization=1 on all-in calls, and caps yet-player calls', () => {
      const st = stateAt(FX, node(12));
      // Clone flop state where bettor bet 40 into 40 pot (total pot=80), Hero has stack=10 (uncallable excess=30).
      const gsShort = structuredClone(st.gs) as HorseGameStateV2;
      const heroShort: SeatPlayer = { ...st.hero, stack: 10, bet: 0 };
      gsShort.pot = 80;
      gsShort.currentBet = 40;
      gsShort.players = gsShort.players.map((p) =>
        p.seat === heroShort.seat
          ? heroShort
          : p.seat === 2
            ? { ...p, bet: 40, stack: 200 }
            : { ...p, bet: 0, stack: 200 }
      );
      const priceShort = bombPotFacingBetPrice(heroShort, gsShort, baseInp)!;
      // Uncallable excess = 40 - 10 = 30 subtracted from pot=80 -> winnable pot = 50!
      expect(priceShort.pot).toBe(50);
      expect(priceShort.toCall).toBe(10);

      // Compare flop all-in call (R=1) vs non-all-in call for the exact same toCall & winnable pot:
      // Hero with stack=100 facing bet=10 into winnable pot=50 (non-all-in -> R = realizationFactor < 1)
      // vs Hero with stack=10 facing bet=10 into winnable pot=50 (all-in -> R = 1).
      const gsNonAllIn = structuredClone(gsShort);
      gsNonAllIn.pot = 50;
      gsNonAllIn.currentBet = 10;
      gsNonAllIn.players = gsNonAllIn.players.map((p) =>
        p.seat === heroShort.seat
          ? { ...heroShort, stack: 100, bet: 0 }
          : p.seat === 2
            ? { ...p, bet: 10, stack: 200 }
            : { ...p, bet: 0, stack: 200 }
      );
      const gsExactAllIn = structuredClone(gsNonAllIn);
      gsExactAllIn.players = gsExactAllIn.players.map((p) =>
        p.seat === heroShort.seat ? { ...heroShort, stack: 10, bet: 0 } : p
      );
      const pDeep = bombPotFacingBetPrice(
        gsNonAllIn.players.find((p) => p.seat === heroShort.seat)!,
        gsNonAllIn,
        baseInp
      )!;
      const pAllIn = bombPotFacingBetPrice(
        gsExactAllIn.players.find((p) => p.seat === heroShort.seat)!,
        gsExactAllIn,
        baseInp
      )!;
      expect(pAllIn.evCall).toBeGreaterThan(pDeep.evCall);

      // Multiway `yet` player short-stack cap: if all `yet` players have stack=1 (cannot call full bet=40),
      // Hero's evCall must be strictly lower than when `yet` players have stack=200!
      const gsDeepYet = structuredClone(st.gs) as HorseGameStateV2;
      const gsShortYet = structuredClone(st.gs) as HorseGameStateV2;
      gsShortYet.players = gsShortYet.players.map((p) =>
        p.seat === st.hero.seat || p.seat === 2 || p.is_folded ? p : { ...p, stack: 1, bet: 0 }
      );
      const pDeepYet = bombPotFacingBetPrice(st.hero, gsDeepYet, baseInp)!;
      const pShortYet = bombPotFacingBetPrice(st.hero, gsShortYet, baseInp)!;
      expect(pShortYet.evCall).toBeLessThan(pDeepYet.evCall);
    });

    it('M-M1 & M-M2: returns own-record betShare/bettorTop and invalidates priceCache on bettor/record/dealer/isFullRaise changes', () => {
      const board5 = cards('KhQs8d7c3h');
      const air5 = cards('Js9c6h5d2s');
      const set5 = cards('KdKcAs4d2h');
      const learnRiver = (key: string, bettor: string, bettorCards: Card[], callerId?: string) => {
        const caller = callerId ?? `${bettor}-c-${key}`;
        const actions: OmahaBetReadAction[] = [
          { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin: 'player' },
          { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: 'player' },
          { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: 'player' },
          { stage: 'flop', userId: bettor, action: 'check', amount: 0, origin: 'player' },
          { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: 'player' },
          { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin: 'player' },
          { stage: 'river', userId: caller, action: 'check', amount: 0, origin: 'player' },
          { stage: 'river', userId: bettor, action: 'bet', amount: 12, origin: 'player' },
          { stage: 'river', userId: caller, action: 'call', amount: 12, origin: 'player' },
        ];
        omahaBetReadLearn({
          handKey: key,
          variant: 'plo5',
          mode: 'cash',
          actions,
          board: board5,
          shown: new Map([
            [bettor, bettorCards],
            [caller, cards('2c3d4h5s6c')],
          ]),
          showdown: [
            { user_id: bettor, mucked: false },
            { user_id: caller, mucked: false },
          ],
        });
      };
      const V1 = '10000000-0000-4000-8000-00000000v001';
      const V2 = '10000000-0000-4000-8000-00000000v002';
      for (let i = 0; i < 20; i++) learnRiver(`pop-${i}`, `p${i}`, i % 2 === 0 ? set5 : air5);
      // V1 bets 100% of rivers with air; V2 checks 30 times and bets 6 times with sets (much lower F!)
      for (let i = 0; i < 10; i++) learnRiver(`v1-${i}`, V1, air5);
      for (let i = 0; i < 6; i++) learnRiver(`v2-${i}`, V2, set5);
      for (let i = 0; i < 30; i++) learnRiver(`v2c-${i}`, `q${i}`, set5, V2);

      const st1 = stateAt(FX, node(20));
      for (const p of st1.gs.players) if (p.seat === 6) p.user_id = V1;
      const p1 = bombPotFacingBetPrice(st1.hero, st1.gs as never, { ...baseInp, ownRecord: true })!;
      const pOff = bombPotFacingBetPrice(st1.hero, st1.gs as never, {
        ...baseInp,
        ownRecord: false,
      })!;
      // M-M1: betShare and bettorTop must reflect own-record F (not people's raw top)
      expect(p1.ownRecord).toBe(true);
      expect(p1.betShare).not.toBeCloseTo(pOff.betShare, 4);
      expect(p1.bettorTop).toBe(p1.betShare);

      // M-M2: swapping bettor user_id WITHOUT clearBombPotPriceCache() must NOT return V1's cached price!
      const st2 = stateAt(FX, node(20));
      for (const p of st2.gs.players) if (p.seat === 6) p.user_id = V2;
      const p2 = bombPotFacingBetPrice(st2.hero, st2.gs as never, { ...baseInp, ownRecord: true })!;
      expect(p2.betShare).toBeLessThan(p1.betShare - 0.05);
      expect(p2.bluffShare).toBeLessThan(p1.bluffShare - 0.05);

      // M-M2: mutating V1's record WITHOUT clearBombPotPriceCache() invalidates cache!
      for (let i = 0; i < 40; i++) learnRiver(`v1c-${i}`, `r${i}`, set5, V1);
      const p1After = bombPotFacingBetPrice(st1.hero, st1.gs as never, {
        ...baseInp,
        ownRecord: true,
      })!;
      expect(p1After.betShare).toBeLessThan(p1.betShare);
    });

    it('M-M7: reads bettor own record on FLOP bets via omahaOwnRecordOf', () => {
      const board5 = cards('KhQs8d7c3h');
      const air5 = cards('Js9c6h5d2s');
      const set5 = cards('KdKcAs4d2h');
      const learnFlop = (key: string, bettor: string, bettorCards: Card[]) => {
        const caller = `${bettor}-fc-${key}`;
        const actions: OmahaBetReadAction[] = [
          { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin: 'player' },
          { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: 'player' },
          { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: 'player' },
          { stage: 'flop', userId: bettor, action: 'bet', amount: 12, origin: 'player' },
          { stage: 'flop', userId: caller, action: 'call', amount: 12, origin: 'player' },
          { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: 'player' },
          { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin: 'player' },
          { stage: 'river', userId: caller, action: 'check', amount: 0, origin: 'player' },
          { stage: 'river', userId: bettor, action: 'check', amount: 0, origin: 'player' },
        ];
        omahaBetReadLearn({
          handKey: key,
          variant: 'plo5',
          mode: 'cash',
          actions,
          board: board5,
          shown: new Map([
            [bettor, bettorCards],
            [caller, cards('2c3d4h5s6c')],
          ]),
          showdown: [
            { user_id: bettor, mucked: false },
            { user_id: caller, mucked: false },
          ],
        });
      };
      const FLOP_AIR = '10000000-0000-4000-8000-00000000fa01';
      const FLOP_VAL = '10000000-0000-4000-8000-00000000fv01';
      for (let i = 0; i < 10; i++) learnFlop(`fa-${i}`, FLOP_AIR, air5);
      for (let i = 0; i < 10; i++) learnFlop(`fv-${i}`, FLOP_VAL, set5);

      const stAir = stateAt(FX, node(12));
      for (const p of stAir.gs.players) if (p.seat === 2) p.user_id = FLOP_AIR;
      const stVal = stateAt(FX, node(12));
      for (const p of stVal.gs.players) if (p.seat === 2) p.user_id = FLOP_VAL;

      const pOff = bombPotFacingBetPrice(stAir.hero, stAir.gs as never, {
        ...baseInp,
        ownRecord: false,
      })!;
      const pAir = bombPotFacingBetPrice(stAir.hero, stAir.gs as never, {
        ...baseInp,
        ownRecord: true,
      })!;
      const pVal = bombPotFacingBetPrice(stVal.hero, stVal.gs as never, {
        ...baseInp,
        ownRecord: true,
      })!;

      expect(pOff.ownRecord).toBe(false);
      expect(pAir.ownRecord).toBe(true);
      expect(pVal.ownRecord).toBe(true);
      expect(pAir.bluffShare).toBeGreaterThan(pOff.bluffShare + 0.05);
      expect(pVal.bluffShare).toBeLessThan(pOff.bluffShare - 0.05);
    });

    it('M-M10 & M-m5: strips continuationGuard when overturning fold->call and suppresses telemetry when inconclusive', () => {
      const st = stateAt(FX, node(12));
      const ruledWithGuard: HorseDecision = {
        action: 'fold',
        thinkTime: 1000,
        continuationGuard: 'omaha_cold_flush_pressure',
      };
      drainFires();
      const overturned = omahaBombPotFacingBetRule(ruledWithGuard, st.hero, st.gs as never, {
        ...baseInp,
        telemetry: true,
      });
      expect(overturned.action).toBe('call');
      expect(overturned.continuationGuard).toBeUndefined();
      expect('continuationGuard' in overturned).toBe(false);
      const firesDecisive = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
      expect(firesDecisive.omaha_bomb_pot_priced_call).toBe(1);

      // Construct an inconclusive spot (|evCall| <= se) by adjusting pot so Hero is right at break-even:
      const gsClose = structuredClone(st.gs) as HorseGameStateV2;
      const baseP = bombPotFacingBetPrice(st.hero, gsClose, baseInp)!;
      // Search for a pot near break-even (where |evCall| <= se)
      let foundInconclusive = false;
      for (let pot = 1; pot <= 400; pot += 1) {
        gsClose.pot = pot;
        const p = bombPotFacingBetPrice(st.hero, gsClose, baseInp);
        if (p && Math.abs(p.evCall) <= p.se) {
          drainFires();
          const res = omahaBombPotFacingBetRule(
            { action: 'fold', thinkTime: 1000 },
            st.hero,
            gsClose,
            { ...baseInp, telemetry: true }
          );
          expect(res.action).toBe('fold');
          const fires = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
          expect(fires.omaha_bomb_pot_priced_fold).toBeUndefined();
          expect(fires.omaha_bomb_pot_priced_call).toBeUndefined();
          foundInconclusive = true;
          break;
        }
      }
      expect(baseP.samples).toBeGreaterThan(0);
      expect(foundInconclusive).toBe(true);
    });
  });

  describe('HorseTokenCallNodeKeyedEquity (M-M11)', () => {
    it('differentiates actionHistory, dealerSeat, bigBlind, is_all_in, is_sitting_out, and knownDeadCards', () => {
      const base = {
        variant: 'plo5',
        street: 'turn',
        hole: cards('6dQs4d9cJd'),
        board: cards('Ks8d3d2h'),
        pot: 50,
        toCall: 5,
        opponents: 2,
        seats: [
          [1, 100, 5, false, false, false] as const,
          [2, 100, 0, false, false, false] as const,
          [3, 100, 0, false, false, false] as const,
        ],
        dealerSeat: 1,
        bigBlind: 2,
        knownDeadCards: [] as Card[],
        actionHistory: [{ stage: 'turn', seat: 1, action: 'bet', amount: 5 }],
      };
      const s0 = tokenCallNodeSeed(base);
      expect(tokenCallNodeSeed({ ...base, dealerSeat: 2 })).not.toBe(s0);
      expect(tokenCallNodeSeed({ ...base, bigBlind: 5 })).not.toBe(s0);
      expect(
        tokenCallNodeSeed({
          ...base,
          seats: [[1, 100, 5, false, true, false] as const, base.seats[1]!, base.seats[2]!],
        })
      ).not.toBe(s0);
      expect(
        tokenCallNodeSeed({
          ...base,
          seats: [base.seats[0]!, [2, 100, 0, false, false, true] as const, base.seats[2]!],
        })
      ).not.toBe(s0);
      expect(tokenCallNodeSeed({ ...base, knownDeadCards: cards('Ah') })).not.toBe(s0);
      expect(
        tokenCallNodeSeed({
          ...base,
          actionHistory: [
            ...base.actionHistory,
            { stage: 'turn', seat: 2, action: 'call', amount: 5 },
          ],
        })
      ).not.toBe(s0);
      // 4-tuple backwards compatibility
      const s4 = tokenCallNodeSeed({
        variant: base.variant,
        street: base.street,
        hole: base.hole,
        board: base.board,
        pot: base.pot,
        toCall: base.toCall,
        opponents: base.opponents,
        seats: [[1, 100, 5, false] as const, [2, 100, 0, false] as const],
      });
      expect(Number.isInteger(s4) && s4 > 0).toBe(true);
    });
  });

  describe('HorseHoldemPremiumAggression (M-C7, M-M8, M-M5, slowplayPricedCheck)', () => {
    function threeWaySpot(opts: {
      hole: string;
      heroStackBB: number;
      openerStackBB: number;
      threeBettorStackBB: number;
      fourBetIsOneSize?: boolean;
      jam?: boolean;
    }): HoldemPremiumInput {
      const bb = 2;
      const open = 5;
      const three = Math.min(18, opts.threeBettorStackBB * bb);
      return {
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        multiBoard: false,
        stage: 'preflop',
        board: [],
        hero: {
          seat: 3,
          user_id: 'h',
          cards: cards(opts.hole),
          stack: opts.heroStackBB * bb - 2,
          bet: 2,
        },
        players: [
          {
            seat: 1,
            user_id: 'p1',
            is_folded: false,
            is_all_in: false,
            stack: opts.openerStackBB * bb - open,
            bet: open,
          },
          {
            seat: 2,
            user_id: 'p2',
            is_folded: false,
            is_all_in: opts.threeBettorStackBB * bb <= three,
            stack: Math.max(0, opts.threeBettorStackBB * bb - three),
            bet: three,
          },
          {
            seat: 3,
            user_id: 'h',
            is_folded: false,
            is_all_in: false,
            stack: opts.heroStackBB * bb - 2,
            bet: 2,
          },
        ],
        pot: 3 + open + three,
        currentBet: three,
        bigBlind: bb,
        toCall: three - 2,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: three + (three - open),
        maxRaiseTo: opts.heroStackBB * bb,
        chipUnit: 0.01,
        fourBetIsOneSize: opts.fourBetIsOneSize,
        jamOverThreeBetIsPricedOneSize: opts.jam,
        actionHistory: [
          { stage: 'preflop', seat: 1, action: 'raise', amount: open },
          { stage: 'preflop', seat: 2, action: 'raise', amount: three },
        ],
      };
    }

    // 2026-12-08 (PLO lead-16 holdem-regrade): #12873 put the two behaviours below under holdemPremiumFourBetIsOneSize
    // after that option's grade. They now belong to holdemJamOverThreeBetIsPricedOneSize (default OFF, ungraded); the
    // one-size option alone leaves both spots exactly as with every option off.
    it('M-C7: the any-live-opponent depth test belongs to holdemJamOverThreeBetIsPricedOneSize, never to the one-size option', () => {
      // 3-bettor is only 12bb (<=20bb), but opener is 150bb live behind!
      const base = { hole: 'As5s', heroStackBB: 150, openerStackBB: 150, threeBettorStackBB: 12 };
      const spot = threeWaySpot({ ...base, jam: true });
      const v = holdemPremiumAggressionVerdict({ action: 'raise', amount: 45 }, spot);
      expect(v?.rule).toBe('no_four_bet_bluff');
      expect(v?.byOption).toBe('holdemJamOverThreeBetIsPricedOneSize');
      expect(v?.decision.action).toBe('call');
      // M-M5: explicit call amount (never undefined!)
      expect(v?.decision.amount).toBe(spot.toCall);
      // Every option off, and the one-size option alone: the last-raiser depth test, so no verdict.
      expect(
        holdemPremiumAggressionVerdict({ action: 'raise', amount: 45 }, threeWaySpot(base))
      ).toBeNull();
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'raise', amount: 45 },
          threeWaySpot({ ...base, fourBetIsOneSize: true })
        )
      ).toBeNull();
    });

    it('M-M8 & M-M5: a premium all-in over a 3-bet is re-made only by holdemJamOverThreeBetIsPricedOneSize', () => {
      // 60bb effective: rule2Size (2.3 * 18 = 41.4) is legal and commits -> all_in becomes raise to 41.4
      const commit = { hole: 'QsQh', heroStackBB: 60, openerStackBB: 60, threeBettorStackBB: 60 };
      const commitSpot = threeWaySpot({ ...commit, fourBetIsOneSize: true, jam: true });
      const vRaise = holdemPremiumAggressionVerdict(
        { action: 'raise', amount: 50 } as HoldemPremiumDecision,
        commitSpot
      );
      const vJam = holdemPremiumAggressionVerdict(
        { action: 'all_in' } as HoldemPremiumDecision,
        commitSpot
      );
      expect(vRaise?.rule).toBe('premium_four_bet_one_size');
      expect(vRaise?.byOption).toBeUndefined();
      expect(vJam?.rule).toBe('premium_four_bet_one_size');
      expect(vJam?.byOption).toBe('holdemJamOverThreeBetIsPricedOneSize');
      expect(vJam?.decision.action).toBe('raise');
      expect(vJam?.decision.amount).toBe(vRaise?.decision.amount);

      // 250bb deep: rule2Size does NOT commit -> the all_in flats to an explicit call amount
      const deep = { hole: 'QsQh', heroStackBB: 250, openerStackBB: 250, threeBettorStackBB: 250 };
      const deepSpot = threeWaySpot({ ...deep, jam: true });
      const vDeepJam = holdemPremiumAggressionVerdict(
        { action: 'all_in' } as HoldemPremiumDecision,
        deepSpot
      );
      expect(vDeepJam?.rule).toBe('premium_four_bet_one_size');
      expect(vDeepJam?.byOption).toBe('holdemJamOverThreeBetIsPricedOneSize');
      expect(vDeepJam?.decision.action).toBe('call');
      expect(vDeepJam?.decision.amount).toBe(deepSpot.toCall);

      // Every option off, and the one-size option alone: an all_in is never changed.
      for (const s of [commit, deep]) {
        expect(holdemPremiumAggressionVerdict({ action: 'all_in' }, threeWaySpot(s))).toBeNull();
        expect(
          holdemPremiumAggressionVerdict(
            { action: 'all_in' },
            threeWaySpot({ ...s, fourBetIsOneSize: true })
          )
        ).toBeNull();
      }
    });

    it('slowplayPricedCheck=true prevents Rule 3 from flipping an explicitly priced check into a bet', () => {
      const postflopSpot: HoldemPremiumInput = {
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        multiBoard: false,
        stage: 'flop',
        board: cards('9h5s3c'),
        hero: { seat: 1, user_id: 'h', cards: cards('AsAh'), stack: 200, bet: 0 },
        players: [
          { seat: 1, user_id: 'h', is_folded: false, is_all_in: false, stack: 200, bet: 0 },
          { seat: 2, user_id: 'v', is_folded: false, is_all_in: false, stack: 200, bet: 0 },
        ],
        pot: 40,
        currentBet: 0,
        bigBlind: 2,
        toCall: 0,
        legalActions: ['check', 'bet', 'all_in'],
        minRaiseTo: 2,
        maxRaiseTo: 200,
      };
      // Default/false: Rule 3 turns AA check into bet
      expect(holdemPremiumAggressionVerdict({ action: 'check' }, postflopSpot)?.rule).toBe(
        'premium_postflop_bet'
      );
      // slowplayPricedCheck=true: respects priced check
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'check' },
          { ...postflopSpot, slowplayPricedCheck: true }
        )
      ).toBeNull();
    });
  });

  describe('HorseSlowplayPriced (M-M9)', () => {
    it('models explicit 2-opponent branches (both fold, 1 calls pot+b, both call pot+2b)', () => {
      const opp: SlowplayOpponentInput = {
        hudOpp: { eff: { 'f.fb.bg.hu': [40, 10], 'f.fb.bg.mw': [40, 10], 'f.betCk': [40, 10] } },
      };
      const base = {
        equity: 0.81,
        pot: 100,
        candidateBet: 80,
        effectiveStack: 400,
        street: 'flop' as const,
        inPosition: false,
        spr: 4,
        flopTexture: 'unpaired_nonmono' as const,
        heroBubbleFactor: 1,
      };
      const hu = priceMonsterSlowplay({ ...base, oppCount: 1, opponents: [opp] });
      const mw = priceMonsterSlowplay({ ...base, oppCount: 2, opponents: [opp, opp] });
      const f = Math.sqrt(mw.foldProb);
      const g = f / (1 - f);
      const e1 = Math.sqrt(base.equity);
      const eCall1 = slowplayCalledEquity(e1, g, 'flop');
      const eCallBoth = eCall1 * eCall1;
      const expectedEvBet =
        f * f * base.pot +
        2 * (1 - f) * f * riskAdjustedCallUtility(eCall1, base.pot, 80, 1) +
        (1 - f) * (1 - f) * (eCallBoth * (base.pot + 2 * 80) - (1 - eCallBoth) * 80);
      expect(mw.evBet).toBeCloseTo(expectedEvBet, 10);
      // Old buggy single-caller formula understated 2-caller EV significantly
      const buggySingleCallerEv =
        mw.foldProb * base.pot +
        (1 - mw.foldProb) * riskAdjustedCallUtility(mw.calledEquity, base.pot, 80, 1);
      expect(mw.evBet).toBeGreaterThan(buggySingleCallerEv + 20);
      // HU unchanged
      expect(hu.evBet).toBeCloseTo(
        hu.foldProb * base.pot +
          (1 - hu.foldProb) * riskAdjustedCallUtility(hu.calledEquity, base.pot, 80, 1),
        10
      );
    });
  });

  describe('HorseOptionTrial & workerRuntime (M-C4, M-M5, X-m1, X-m2)', () => {
    const TABLE = '7a1e0000-0000-4000-8000-00000000c0de';
    const WALL = Date.parse('2026-12-04T00:00:00.000Z');
    const OPTION = OPTION_SWITCH_PLAIN_NAMES.find((n) => {
      if (!optionTrialOptionAdmissible(n)) return false;
      const e = Object.hasOwn(OPTION_SHADOW_STAGE, n) ? OPTION_SHADOW_STAGE[n] : undefined;
      return !e || (e.games.includes('nlh_cash') && (!e.streets || e.streets.includes('river')));
    })!;

    function makeTrial(declaredChanges: string[]) {
      return parseOptionTrialConfig(
        {
          version: 1,
          trials: [
            {
              trial_id: '11111111-2222-4333-8444-555555555555',
              option: OPTION,
              game: 'nlh_cash',
              share_bp: 2000,
              starts_at: '2026-12-03T00:00:00.000Z',
              expires_at: '2026-12-10T00:00:00.000Z',
              declared_changes: declaredChanges,
            },
          ],
        },
        WALL
      ).trial!;
    }

    it('X-m1: optionTrialSideOf handles allin, prevents short all-in calls stealing aggressorSeat, and skips all-in seats behind', () => {
      // Dealer seat 5: postflop order is 1, 2, 3, 4, 5.
      // Seat 1 raises to 100, seat 5 short all-in calls for 30 -> aggressorSeat MUST remain seat 1 (so seat 3 is IP!).
      const gsShortAllInCall = {
        stage: 'flop',
        dealerSeat: 5,
        players: [
          { seat: 1, is_folded: false, is_sitting_out: false, is_all_in: false },
          { seat: 3, is_folded: false, is_sitting_out: false, is_all_in: false },
          { seat: 5, is_folded: false, is_sitting_out: false, is_all_in: true },
        ],
        actionHistory: [
          { stage: 'flop', seat: 1, action: 'bet', amount: 100 },
          { stage: 'flop', seat: 5, action: 'allin', amount: 30 },
        ],
      };
      expect(optionTrialSideOf({ seat: 3 }, gsShortAllInCall)).toBe('ip');

      // When seat 5 actually raises allin to 200 (>100), seat 5 DOES become aggressorSeat (so seat 3 is OOP!).
      const gsAllInRaise = {
        ...gsShortAllInCall,
        actionHistory: [
          { stage: 'flop', seat: 1, action: 'bet', amount: 100 },
          { stage: 'flop', seat: 5, action: 'allin', amount: 200 },
        ],
      };
      expect(optionTrialSideOf({ seat: 3 }, gsAllInRaise)).toBe('oop');

      // Unopened street: seat 5 (BTN) is already all-in; only seat 1 (SB) and hero (seat 3, CO) have chips -> hero acts last -> IP!
      const gsUnopenedAllInBehind = {
        stage: 'turn',
        dealerSeat: 5,
        players: [
          { seat: 1, is_folded: false, is_sitting_out: false, is_all_in: false },
          { seat: 3, is_folded: false, is_sitting_out: false, is_all_in: false },
          { seat: 5, is_folded: false, is_sitting_out: false, is_all_in: true },
        ],
        actionHistory: [],
      };
      expect(optionTrialSideOf({ seat: 3 }, gsUnopenedAllInBehind)).toBe('ip');
    });

    it('M-M5: optionTrialScreen resolves call without amount via toCall (no false call>call, no stackoff bypass)', () => {
      const trial = makeTrial(['fold>call']);
      // call(40) -> call(undefined) with toCall=40 is unchanged (null, NOT undeclared call>call!)
      expect(
        optionTrialScreen(trial, { action: 'call', amount: 40 }, { action: 'call' }, 200, 'ip', 40)
      ).toBeNull();
      // Even without toCall, call(40) -> call(undefined) is never a false call>call size change
      expect(
        optionTrialScreen(trial, { action: 'call', amount: 40 }, { action: 'call' }, 200, 'ip')
      ).toBeNull();
      // fold -> call(undefined) with toCall=80 and stack=200 (80*3 >= 200) MUST trip stackoff!
      expect(optionTrialScreen(trial, { action: 'fold' }, { action: 'call' }, 200, 'ip', 80)).toBe(
        'stackoff'
      );
      // fold -> call(undefined) with NO toCall fails closed as stackoff!
      expect(optionTrialScreen(trial, { action: 'fold' }, { action: 'call' }, 200, 'ip')).toBe(
        'stackoff'
      );
      // fold -> call(undefined) with toCall=20 and stack=200 (20*3 < 200) passes!
      expect(
        optionTrialScreen(trial, { action: 'fold' }, { action: 'call' }, 200, 'ip', 20)
      ).toBeNull();
    });

    it('M-C4 & X-m2: workerRuntime screens DEEP second look ON-arm trial decisions and clears HUD in finally', async () => {
      const snap = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
        phase6cFixtureRecord(IDS.cashNlhRiver)
      ).snapshot;
      const baseFast = structuredClone(snap) as FastHorseDecisionRequest;
      const hand = 1_000_042;
      const mySeat = baseFast.player.seat;
      const trialId = (() => {
        for (let i = 0; i < 10_000; i++) {
          const id = `22222222-2222-4333-8444-${String(i).padStart(12, '0')}`;
          if (optionTrialArmOf(id, `${TABLE}:${hand}`, 2000) === 'on') return id;
        }
        throw new Error('no on-arm id');
      })();

      const fastReq: FastHorseDecisionRequest = {
        ...baseFast,
        requestId: 1,
        fence: `${TABLE}:${hand}:${mySeat}:${baseFast.generation}`,
        decisionTimeMs: Date.UTC(2099, 0, 1, 0, 0, 30),
        opponentHud: {
          v: 1,
          family: 'nlh',
          pv: 1,
          pri: { 'f.betCk.dry': [0.5, 10] },
          opp: { 'hud-leak-probe': { hands: 50, eff: { 'f.betCk.dry': [50, 45] }, rc: {} } },
        },
        gameState: {
          ...baseFast.gameState,
          publicMemoryDomain: { version: 1, speed: 'table', ante: 0 },
        },
      } as unknown as FastHorseDecisionRequest;
      delete (fastReq as { handJournalCoordinate?: unknown }).handJournalCoordinate;
      fastReq.decisionKey = buildHorseDecisionKey(fastReq);

      const messages: HorseDecisionWorkerResponse[] = [];
      const features: string[] = [];
      const readiness = () => {
        const { identity, charts, postflop, postflopV31, postflopV31Dataset } =
          currentReplaySolverStores();
        return {
          solverStores: { charts, postflop, postflopV31, postflopV31Dataset },
          solverStoreIdentity: identity,
          solverPolicyArtifact: solverPolicyArtifactStatus(),
          governor: equityGovernor.snapshot(),
        };
      };
      const trialRaw = {
        version: 1,
        trials: [
          {
            trial_id: trialId,
            option: OPTION,
            game: 'nlh_cash',
            share_bp: 2000,
            starts_at: '2026-12-03T00:00:00.000Z',
            expires_at: '2026-12-10T00:00:00.000Z',
            declared_changes: ['call>fold'],
          },
        ],
      };
      let sawHudInstalledDuringDecide = false;
      const deps: HorseDecisionWorkerDependencies = {
        ...qualifiedReplayAdmissions,
        journalEnabled: () => false,
        async startServices() {
          prepareTournamentFutureHandFacts();
          return readiness();
        },
        async stopServices() {},
        // FAST look: ON changes call -> fold (declared, passes screen).
        // DEEP look (deepEquity > 1): ON changes call -> raise (UNDECLARED, MUST trip trial and fall back to OFF call!).
        decide: ((
          _p: unknown,
          _g: unknown,
          _s: unknown,
          _m: unknown,
          o: Record<string, unknown> = {}
        ) => {
          if (hudStat('hud-leak-probe', 'nlh', 'f.betCk.dry', 0.5).n === 50) {
            sawHudInstalledDuringDecide = true;
          }
          const isDeep = Number(o.deepEquity ?? 1) > 1;
          const isOn = o[OPTION] === true;
          if (!isOn) return { action: 'call', amount: 40, thinkTime: 0 };
          if (isDeep) return { action: 'raise', amount: 120, thinkTime: 0 };
          return { action: 'fold', thinkTime: 0 };
        }) as never,
        decideDiscard: HorseLogic.decideDiscard.bind(HorseLogic),
        captureDecisionEffects: (fn) => HorseMind.captureDecisionEffects(fn),
        applyDecisionEffects: () => {},
        saveRng: saveFastRandom,
        restoreRng: restoreFastRandom,
        governorScale: () => equityGovernor.current(),
        atGovernorScale: (fn) => equityGovernor.withDecisionScale(fn),
        workerReadiness: readiness,
        phase8SafetyDisabledReason: () => liveHorsePhase8Safety.disabledReason,
        observeCompletedHand: () => {},
        noteDecision: () => {},
        noteFeature: (k) => features.push(k),
        now: () => 1_000,
        optionSwitch: new OptionSwitchHolder(
          optionSwitchSourceFromStates({ [OPTION]: 'off' } as OptionSwitchStates),
          () => {}
        ),
        optionTrial: new OptionTrialHolder(
          () => ({ kind: 'present', raw: trialRaw, receivedAtMs: 0 }),
          (k) => features.push(k),
          () => WALL
        ),
      };

      const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
      await runtime.start();

      // 1. Run FAST look
      runtime.receive(fastReq);
      await runtime.drain();
      const fastRes = messages.find((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT')!;
      expect(fastRes.decision.action).toBe('fold');
      expect(sawHudInstalledDuringDecide).toBe(true);
      // X-m2: HUD must be cleared after executeFast returns!
      expect(hudStat('hud-leak-probe', 'nlh', 'f.betCk.dry', 0.5).n).toBe(0);

      // 2. Run DEEP second look on same decision (deepEquity=6): ON tries undeclared call->raise -> MUST trip & return OFF call!
      const deepReq: DeepHorseDecisionRequest = {
        ...fastReq,
        type: 'DECIDE_DEEP',
        requestId: 2,
        rngBefore: fastRes.rngBefore,
        deepEquity: 6,
      };
      runtime.receive(deepReq);
      await runtime.drain();
      const deepRes = messages.find((m): m is DeepHorseDecisionResult => m.type === 'DEEP_RESULT')!;
      expect(deepRes.decision.action).toBe('call');
      expect(features).toContain(`option_trial_${OPTION}_tripped_undeclared_seen`);
      // X-m2: HUD must be cleared after executeDeep returns!
      expect(hudStat('hud-leak-probe', 'nlh', 'f.betCk.dry', 0.5).n).toBe(0);

      // 3. X-m2: Early return ('refused') in executeDeep also clears HUD!
      installDecisionHud(fastReq.opponentHud);
      expect(hudStat('hud-leak-probe', 'nlh', 'f.betCk.dry', 0.5).n).toBe(50);
      const staleDeepReq: DeepHorseDecisionRequest = {
        ...deepReq,
        requestId: 3,
        rngBefore: 999999999, // no retained reads -> refused early return
      };
      runtime.receive(staleDeepReq);
      await runtime.drain();
      expect(hudStat('hud-leak-probe', 'nlh', 'f.betCk.dry', 0.5).n).toBe(0);
    });
  });

  describe('HorseDecisionRollCensus AST scanner (M-M12)', () => {
    it('flags exported FNV helpers, intermediate variable hash draws, and non-finally restoreFastRandom', () => {
      const src = [
        'export function fnvHash(s: string) {',
        '  let h = 0x811c9dc5;',
        '  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;',
        '  return h;',
        '}',
        'function decide() {',
        '  const direct = fnvHash("a") % 10;',
        '  const h = fnvHash("b");',
        '  const indirect = (h >>> 0) % 100;',
        '  const ok = saveFastRandom(); try { doWork(); } finally { restoreFastRandom(ok); }',
        '  const leaked = saveFastRandom(); doWork(); restoreFastRandom(leaked);',
        '  const before = saveFastRandom(); doWork(); const after = saveFastRandom(); restoreFastRandom(before); try { doAlt(); } finally { restoreFastRandom(after); }',
        '  return direct + indirect;',
        '}',
      ].join('\n');
      const found = drawsIn('engine/TestSample.ts', src).map((d) => [d.fn, d.kind, d.line]);
      expect(found).toEqual([
        ['decide', 'draw', 7], // exported FNV direct modulo
        ['decide', 'draw', 8], // exported FNV intermediate variable modulo
        ['decide', 'position', 11], // non-finally restoreFastRandom flagged!
      ]);
    });
  });
});
