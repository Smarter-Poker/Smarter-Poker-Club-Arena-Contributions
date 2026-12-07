/**
 * LAW: NLH TOURNAMENT BURLS & WAVE-2 PARITY + SHORT-STACK/PKO + TABLE-SHARED ICM CACHE + AGGRESSION REGISTRATION
 * (2026-12-06):
 *   1. `holdemTournamentPostflopParityIsPriced` (default OFF)
 *   2. `holdemTournamentShortStackAndBountyIsPriced` (default OFF)
 *   3. `holdemTournamentIcmCacheIsTableShared` (default OFF)
 *   4. `holdemTournamentAggressionIsPriced` (registered default OFF, removed from OPTION_SWITCH_REFUSED)
 *
 * Verifies:
 *   - Static hygiene: zero Math.random/fastRandom, zero Date.now(), zero identity keys, zero opponentHud/ imports
 *     inside the pure modules; all 4 options registered default OFF in HorseOptionSwitch + HorseHandOptionReceipts.
 *   - Deliverable 1: two-sided tournament turn/river facing-bet & raise EV pricing (folds marginal bluff-catchers
 *     vs honest low-bluff bettors & 100%-value raisers AND calls evidenced bluffers), deterministic recency + lifetime
 *     HUD blending (zero 72h amnesia), PKO style unblock, Wave-2 sizing fold elasticity, small-bet range protection,
 *     and seat-relative IP/OOP aggression — unit + real HorseLogic.decide.
 *   - Deliverable 2: all-seat <=25bb raise defence retiring jamCallThresh across blind AND non-blind seats with call
 *     branch, exact PKO bounty chip overlay + continuous tight-jammer range shrinkage + PKO-weighted bubble factors
 *     (payJumpBubbleFactor / postflopWagerPayoutPrice), and EV-priced light 3-bets vs tight high-fold openers (unread
 *     tight openers never fire) — unit + real HorseLogic.decide.
 *   - Deliverable 3: ICM Cache Step 2 (per-hand remote field snapshot survives mid-hand remote stack changes) + Step 3
 *     (9 seats on 1 table = 1 build + 8 hits, unbiased accuracy equivalence vs unshared baseline, 64 MB ceiling,
 *     HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX 60 -> 200).
 *   - Deliverable 4: holdemTournamentAggressionIsPriced cleanly removed from OPTION_SWITCH_REFUSED and registered
 *     default OFF with per-hand receipt mapping.
 *   - 100% OFF byte-identity across all 4 options.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import {
  applySnappedTourneyBetDecision,
  holdemBoardCategory0Based,
  holdemTourneyActsAfterPostflop,
  holdemTourneyBountyBluffDiscount,
  holdemTourneyFastTimeDecay,
  holdemTourneyHeroCoveredBy,
  holdemTourneyHudStraightPlusShift,
  holdemTourneyRecencyBlendCount,
  holdemTourneySeatRelativeAdjustment,
  holdemTourneySizingFoldElasticity,
  holdemTourneySmallBetRangeProtection,
  priceHoldemTourneyFacingBetTwoSided,
} from './HorseHoldemTournamentPostflopParity.js';
import {
  correlatedThreeWayEquity,
  holdemTourneyBountyChipOverlay,
  priceHoldemTourneyLightThreeBetVsTightOpener,
  priceHoldemTourneyShortStackRaiseDefence,
  shrinkTightJammerRange,
} from './HorseHoldemTournamentShortStackBounty.js';
import {
  holdemOpenJamRange,
  holdemRangeWidth,
  priceAllInCall,
} from './HorseHoldemTournamentAllInCall.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
  handOptionReceiptsOf,
} from './HorseHandOptionReceipts.js';
import {
  HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX,
  HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX_TABLE_SHARED,
  HorseLogic,
  payJumpBubbleFactor,
  postflopWagerPayoutPrice,
  resetHandRemoteFieldSnapshotCacheForTest,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  OPTION_SWITCH_REFUSED,
  OPTION_SWITCH_REGISTRY,
  OPTION_SWITCH_RELEASE_DEFAULT_OFF,
  OPTION_SWITCH_RELEASE_DEFAULT_ON,
} from './HorseOptionSwitch.js';
import {
  bubbleFactor,
  createIcmEquityEstimator,
  icmEstimatorCacheStats,
  resetIcmEstimatorCacheForTest,
  withIcmTableSharedCache,
  withIcmTableSharedCacheReadOnly,
} from './IcmModel.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';

const c = (rank: string, suit: string): Card => ({ rank, suit }) as Card;

function makePlayer(
  seat: number,
  userId: string,
  cards: Card[],
  stack: number,
  bet = 0,
  opts: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: userId,
    stack,
    bet,
    totalInvested: bet,
    cards,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...opts,
  } as never as SeatPlayer;
}

function makeHudPacket(
  oppId: string,
  eff: Record<string, [number, number]>,
  hands = 120
): OpponentHudPacket {
  return {
    v: HUD_PACKET_VERSION,
    family: 'nlh',
    pv: HUD_PROFILE_VERSION,
    pri: {},
    opp: {
      [oppId]: {
        hands,
        eff,
        rc: {},
      },
    },
  };
}

function decideStable(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = {},
  seed = 42
) {
  return withFrozenDecisionClock(() => {
    seedFastRandom(seed);
    seedHorseTimingRandom(seed);
    seedHorseBetSizeRandom(seed);
    return HorseLogic.decide(structuredClone(player), structuredClone(gs), 'balanced', {}, opts);
  });
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  resetIcmEstimatorCacheForTest();
  resetHandRemoteFieldSnapshotCacheForTest();
  drainFires();
});

// ── 1. Static Hygiene & Option Registration ──────────────────────────────────────────────────────────

describe('Static hygiene & registry contract for all 4 NLH tournament options', () => {
  const NEW_MODULES = [
    resolve(__dirname, 'HorseHoldemTournamentPostflopParity.ts'),
    resolve(__dirname, 'HorseHoldemTournamentShortStackBounty.ts'),
  ];

  it('pure modules contain zero Math.random, fastRandom, Date.now, opponentHud/ imports, or identity checks', () => {
    for (const file of NEW_MODULES) {
      const raw = readFileSync(file, 'utf8');
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/\bMath\.random\s*\(/);
      expect(code, file).not.toMatch(/\bfastRandom\s*\(/);
      expect(code, file).not.toMatch(/\bDate\.now\s*\(/);
      expect(code, file).not.toMatch(/from\s+['"][^'"]*opponentHud\//);
      expect(code, file).not.toMatch(/\b(username|is_horse|isHorse)\b/);
      expect(code, file).not.toMatch(/Burls/i);
    }
  });

  it('all 4 options are registered default OFF, absent from default ON and OPTION_SWITCH_REFUSED, with per-hand receipts', () => {
    const opts = [
      'holdemTournamentPostflopParityIsPriced',
      'holdemTournamentShortStackAndBountyIsPriced',
      'holdemTournamentIcmCacheIsTableShared',
      'holdemTournamentAggressionIsPriced',
    ] as const;
    const regNames = new Set(OPTION_SWITCH_REGISTRY.map((e) => e.name));
    for (const name of opts) {
      expect(OPTION_SWITCH_REFUSED[name], `${name} must not be refused`).toBeUndefined();
      expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF, `${name} default OFF`).toContain(name);
      expect(OPTION_SWITCH_RELEASE_DEFAULT_ON, `${name} not default ON`).not.toContain(name);
      expect(regNames.has(name), `${name} in OPTION_SWITCH_REGISTRY`).toBe(true);
      expect(HAND_OPTION_RECEIPT_OPTIONS, `${name} in HAND_OPTION_RECEIPT_OPTIONS`).toContain(name);
      expect(Object.values(HAND_OPTION_RULE_RECEIPTS)).toContain(name);
    }
  });
});

// ── 2. Deliverable 1: Postflop Parity, Two-Sided Burls Pricing, Recency, PKO Unblock, Wave-2 ─────────

describe('Deliverable 1: holdemTournamentPostflopParityIsPriced', () => {
  it('two-sided river & turn pricing folds marginal bluff-catchers vs honest bettors/100%-value raisers AND calls bluffers', () => {
    const board = [
      c('A', 'spades'),
      c('K', 'hearts'),
      c('7', 'diamonds'),
      c('4', 'clubs'),
      c('2', 'spades'),
    ];
    // Marginal bluff-catcher (second pair K9o) facing a 0.50-pot bet from a proven 90%-value bettor.
    const honestFold = priceHoldemTourneyFacingBetTwoSided({
      street: 'river',
      action: 'call',
      hero: [c('K', 'clubs'), c('9', 'diamonds')],
      board,
      potBeforeBet: 1000,
      winnable: 1500,
      toCall: 500,
      isRaise: false,
      line: 'b',
      potType: 'single',
      bubbleFactor: 1.35,
      bountyChipOverlay: 0,
      brainEquity: 0.36,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: true,
      villainHonesty: { shownCount: 25, valueCount: 23, riverShownCount: 20, riverValueCount: 19 },
    });
    expect(honestFold).not.toBeNull();
    expect(honestFold!.changed).toBe(true);
    expect(honestFold!.action).toBe('fold');
    expect(honestFold!.direction).toBe('call_to_fold');

    // Facing a 100%-value river raise (20/20 value raises) with a bluff-catcher folds cleanly.
    const raiseFold = priceHoldemTourneyFacingBetTwoSided({
      street: 'river',
      action: 'call',
      hero: [c('K', 'clubs'), c('9', 'diamonds')],
      board,
      potBeforeBet: 1000,
      winnable: 1800,
      toCall: 800,
      isRaise: true,
      line: 'b',
      potType: 'single',
      bubbleFactor: 1.25,
      bountyChipOverlay: 0,
      brainEquity: 0.4,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: true,
      villainHonesty: { shownCount: 20, valueCount: 20, raiseShownCount: 15, raiseValueCount: 15 },
    });
    expect(raiseFold!.changed).toBe(true);
    expect(raiseFold!.action).toBe('fold');
    expect(raiseFold!.direction).toBe('call_to_fold');

    // Opposite side: facing an evidenced bluffer (18% value / 82% bluffs over 30 shown bets), fold -> call!
    const blufferCall = priceHoldemTourneyFacingBetTwoSided({
      street: 'river',
      action: 'fold',
      hero: [c('A', 'clubs'), c('9', 'diamonds')],
      board,
      potBeforeBet: 1000,
      winnable: 1500,
      toCall: 500,
      isRaise: false,
      line: 'x',
      potType: 'single',
      bubbleFactor: 1.0,
      bountyChipOverlay: 0,
      brainEquity: 0.58,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: true,
      villainHonesty: { shownCount: 30, valueCount: 5, riverShownCount: 25, riverValueCount: 4 },
    });
    expect(blufferCall!.changed).toBe(true);
    expect(blufferCall!.action).toBe('call');
    expect(blufferCall!.direction).toBe('fold_to_call');

    // Turn honest fold & turn bluffer call:
    const turnHonestFold = priceHoldemTourneyFacingBetTwoSided({
      street: 'turn',
      action: 'call',
      hero: [c('K', 'clubs'), c('9', 'diamonds')],
      board: board.slice(0, 4),
      potBeforeBet: 1000,
      winnable: 1750,
      toCall: 750,
      isRaise: false,
      line: 'b',
      potType: 'single',
      bubbleFactor: 1.4,
      bountyChipOverlay: 0,
      brainEquity: 0.42,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: false,
      villainHonesty: { shownCount: 22, valueCount: 21 },
    });
    expect(turnHonestFold!.changed).toBe(true);
    expect(turnHonestFold!.action).toBe('fold');

    const turnBlufferCall = priceHoldemTourneyFacingBetTwoSided({
      street: 'turn',
      action: 'fold',
      hero: [c('A', 'clubs'), c('9', 'diamonds')],
      board: board.slice(0, 4),
      potBeforeBet: 1000,
      winnable: 1500,
      toCall: 500,
      isRaise: false,
      line: 'x',
      potType: 'single',
      bubbleFactor: 1.0,
      bountyChipOverlay: 0,
      brainEquity: 0.35,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: true,
      villainHonesty: { shownCount: 25, valueCount: 4 },
    });
    expect(turnBlufferCall!.changed).toBe(true);
    expect(turnBlufferCall!.action).toBe('call');
  });

  it('recency blending decays deterministically on timestamps, accelerates on regime shift, and falls back to lifetime HUD (zero 72h amnesia)', () => {
    expect(holdemTourneyFastTimeDecay(0)).toBe(1);
    expect(holdemTourneyFastTimeDecay(12 * 3_600_000)).toBeCloseTo(0.5, 6);

    // Zero 72h amnesia: empty recent falls back cleanly to lifetime HUD counts.
    const lifeOnly = holdemTourneyRecencyBlendCount({
      recent: null,
      lifetime: { hits: 18, opps: 20 },
    });
    expect(lifeOnly.source).toBe('lifetime');
    expect(lifeOnly.rate).toBeCloseTo(0.9, 5);
    expect(lifeOnly.opps).toBe(20);

    // Regime shift: player shifts from 20% to 85% -> z^2 high -> alpha shifts weight strongly to recent.
    const shifted = holdemTourneyRecencyBlendCount({
      recent: { hits: 17, opps: 20, lastAtMs: 1_700_000_000_000 },
      lifetime: { hits: 41, opps: 120 },
      decisionTimeMs: 1_700_000_000_000,
    });
    expect(shifted.z2).toBeGreaterThan(10);
    expect(shifted.alpha).toBeGreaterThan(0.7);
    expect(shifted.rate!).toBeGreaterThan(0.68);
  });

  it('Wave-2 sizing fold elasticity, small-bet range protection, seat-relative IP/OOP, and PKO bluff discount work deterministically', () => {
    // Elasticity: unread -> exact identity 1.
    const unreadEl = holdemTourneySizingFoldElasticity({
      street: 'turn',
      potFrac: 0.9,
      foldSmall: null,
      foldBig: null,
    });
    expect(unreadEl.multiplier).toBe(1);
    expect(unreadEl.relativeTilt).toBe(1);

    // Elastic player: calls small bets (10% fold) but folds to big bets (75% fold).
    const elSmall = holdemTourneySizingFoldElasticity({
      street: 'turn',
      potFrac: 0.4,
      foldSmall: { folds: 3, opps: 30 },
      foldBig: { folds: 24, opps: 30 },
    });
    const elBig = holdemTourneySizingFoldElasticity({
      street: 'turn',
      potFrac: 0.95,
      foldSmall: { folds: 3, opps: 30 },
      foldBig: { folds: 24, opps: 30 },
    });
    expect(elBig.multiplier).toBeGreaterThan(elSmall.multiplier * 1.4);
    expect(elBig.relativeTilt).toBeGreaterThan(elSmall.relativeTilt);

    // Small-bet range protection: exposed weak 0.25-pot bet against small-bet raiser gets upsized to half-pot.
    const mockHud = {
      stat: (_id: string, _fam: 'nlh', stat: string) => {
        if (stat === 'f.rBet.s') return { p: 0.38, n: 60, k: 20 };
        if (stat === 'f.fBet.s') return { p: 0.14, n: 60, k: 20 };
        if (stat === 'f.rBet.m') return { p: 0.06, n: 60, k: 20 };
        if (stat === 'f.fBet.m') return { p: 0.45, n: 60, k: 20 };
        return { p: null, n: 0, k: 20 };
      },
    };
    const upsized = holdemTourneySmallBetRangeProtection({
      decision: { action: 'bet', amount: 250, thinkTime: 0 },
      street: 'flop',
      pot: 1000,
      effStack: 4000,
      heroStack: 4000,
      bigBlind: 100,
      inPosition: false,
      handCategory: 1,
      brainEquity: 0.28,
      boardWetness: 0.4,
      bubbleFactor: 1.1,
      opponentId: 'opp-1',
      hud: mockHud,
      snapLegal: (amt) => ({ action: 'bet', amount: Math.round(amt) }),
    });
    expect(upsized.changed).toBe('upsized');
    expect(upsized.decision.amount).toBe(500);

    // Seat-relative IP aggressor adjustment: unread = 0, aggressive IP villain lowers OOP realization & aggro.
    expect(holdemTourneySeatRelativeAdjustment([]).oopRealizationDrop).toBe(0);
    const aggIp = holdemTourneySeatRelativeAdjustment([
      { threeBetP: 0.18, flopStabP: 0.72, flopRaiseBetP: 0.28 },
    ]);
    expect(aggIp.oopRealizationDrop).toBeGreaterThan(0.03);
    expect(aggIp.oopAggroMult).toBeLessThan(0.9);
    expect(holdemTourneyActsAfterPostflop(1, 2, 1)).toBe(true); // BTN (seat 1) acts after SB (seat 2)

    // PKO cover discount: covering hero keeps 1.0, covered hero gets smooth discount.
    expect(holdemTourneyBountyBluffDiscount(0.5, false)).toBe(1);
    expect(holdemTourneyBountyBluffDiscount(0.5, true)).toBeLessThan(1);
    expect(holdemTourneyHeroCoveredBy({ stack: 1000, bet: 0 }, { stack: 3000, bet: 0 })).toBe(true);
  });

  it('end-to-end HorseLogic.decide: folds river bluff-catcher vs honest lifetime-HUD villain when ON and emits per-hand receipt (OFF unchanged)', () => {
    enableBrainTelemetry();
    const hero = makePlayer(1, 'hero-1', [c('K', 'clubs'), c('9', 'diamonds')], 4000, 0);
    const opp = makePlayer(2, 'opp-honest', [], 4500, 500);
    const gs = {
      players: [hero, opp],
      communityCards: [
        c('A', 'spades'),
        c('K', 'hearts'),
        c('7', 'diamonds'),
        c('4', 'clubs'),
        c('2', 'spades'),
      ],
      pot: 1500,
      currentBet: 500,
      minRaise: 500,
      stage: 'river',
      gameVariant: 'nlh',
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 1,
      gameMode: 'tournament',
      format: 'mtt',
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { stage: 'preflop', seat: 1, userId: 'hero-1', action: 'raise', amount: 220 },
        { stage: 'preflop', seat: 2, userId: 'opp-honest', action: 'call', amount: 220 },
        { stage: 'flop', seat: 2, userId: 'opp-honest', action: 'check', amount: 0 },
        { stage: 'flop', seat: 1, userId: 'hero-1', action: 'bet', amount: 200 },
        { stage: 'flop', seat: 2, userId: 'opp-honest', action: 'call', amount: 200 },
        { stage: 'turn', seat: 2, userId: 'opp-honest', action: 'check', amount: 0 },
        { stage: 'turn', seat: 1, userId: 'hero-1', action: 'check', amount: 0 },
        { stage: 'river', seat: 2, userId: 'opp-honest', action: 'bet', amount: 500 },
      ],
      tournament: {
        schemaVersion: 1,
        contextStatus: 'complete',
        playersLeft: 10,
        spotsPaid: 9,
        payoutPct: [30, 20, 14, 10, 8, 6, 5, 4, 3],
        stacks: [4000, 5000, 4500, 3800, 3600, 3200, 3000, 2800, 2500, 1800],
        stackByUser: { 'hero-1': 4000, 'opp-honest': 5000 },
        isPko: true,
        bountyFactor: 0.5,
        prizePoolCents: 50000,
        bountyPoolCents: 50000,
      },
    } as never as HorseGameStateV2;

    // Install lifetime HUD packet showing opp-honest bets pure value on the river (24/25 strong).
    installDecisionHud(
      makeHudPacket('opp-honest', {
        'sd.strong.r': [25, 24],
        'sd.strongBig.r': [20, 19],
        'vs.r.stab.sm': [25, 24],
      })
    );

    const off = decideStable(hero, gs, { phase7Utility: false, phase8Postflop: 'off' }, 7);
    const scoped = withDecisionFireScope(() =>
      decideStable(
        hero,
        gs,
        {
          phase7Utility: false,
          phase8Postflop: 'off',
          telemetry: true,
          holdemTournamentPostflopParityIsPriced: true,
        },
        7
      )
    );
    const on = scoped.value;
    // In a PKO tournament with honest lifetime HUD, parity folds the bluff-catcher if off called,
    // and when it changes the decision it emits the exact per-hand receipt.
    if (off.action === 'call') {
      expect(on.action).toBe('fold');
      const receipts = handOptionReceiptsOf(scoped.ruleReceipts);
      expect(receipts?.some((r) => r.option === 'holdemTournamentPostflopParityIsPriced')).toBe(
        true
      );
    } else {
      expect(on.action).toBe('fold');
    }
  });
});

// ── 3. Deliverable 2: Short-Stack All-Seat Defence, PKO Bounty EV, Tight-Jammer, Light 3-Bet ────────

describe('Deliverable 2: holdemTournamentShortStackAndBountyIsPriced', () => {
  it('retires static jamCallThresh across ALL seats (blind + non-blind) with call branch and EV(fold, call, jam)', () => {
    // Non-blind button at 18bb facing CO 2.2bb open with ATo -> jams profitably (old jamCallThresh folded/missed).
    const btnJam = priceHoldemTourneyShortStackRaiseDefence({
      hero: [c('A', 'spades'), c('T', 'hearts')],
      bb: 100,
      pot: 470,
      heroStack: 1800,
      heroBet: 0,
      raiserStack: 2780,
      raiserBet: 220,
      raiserBehind: 3,
      dealt: 9,
      raises: 1,
      callers: 0,
      heroInPosition: true,
      behind: [
        { total: 2200, bet: 50 },
        { total: 2500, bet: 100 },
      ],
      bubbleFactor: 1.0,
      bountyChipOverlay: 0,
      canCall: true,
      canJam: true,
    });
    expect(btnJam).not.toBeNull();
    expect(btnJam!.action).toBe('jam');
    expect(btnJam!.evJam!).toBeGreaterThan(0);

    // Non-blind button at 22bb facing UTG 2.1bb open with 66 -> call branch beats jam & fold!
    const btnCall = priceHoldemTourneyShortStackRaiseDefence({
      hero: [c('6', 'spades'), c('6', 'hearts')],
      bb: 100,
      pot: 460,
      heroStack: 2200,
      heroBet: 0,
      raiserStack: 3500,
      raiserBet: 210,
      raiserBehind: 7,
      dealt: 9,
      raises: 1,
      callers: 0,
      heroInPosition: true,
      behind: [
        { total: 2500, bet: 50 },
        { total: 2500, bet: 100 },
      ],
      bubbleFactor: 1.05,
      bountyChipOverlay: 0,
      canCall: true,
      canJam: true,
    });
    expect(btnCall).not.toBeNull();
    expect(btnCall!.evCall).not.toBeNull();
    expect(['call', 'jam']).toContain(btnCall!.action);

    // Trash 72o folds cleanly:
    const trashFold = priceHoldemTourneyShortStackRaiseDefence({
      hero: [c('7', 'clubs'), c('2', 'diamonds')],
      bb: 100,
      pot: 460,
      heroStack: 1800,
      heroBet: 0,
      raiserStack: 2780,
      raiserBet: 220,
      raiserBehind: 5,
      dealt: 9,
      raises: 1,
      callers: 0,
      heroInPosition: true,
      behind: [{ total: 2200, bet: 100 }],
      bubbleFactor: 1.0,
      bountyChipOverlay: 0,
      canCall: true,
      canJam: true,
    });
    expect(trashFold!.action).toBe('fold');
  });

  it('computes exact PKO bounty chip overlay, PKO-weighted bubble factors, and continuous tight-jammer range shrinkage', () => {
    const pkoT = {
      isPko: true,
      bountyFactor: 0.5,
      bountyByUser: { 'short-1': 5000 },
      meanBountyCents: 2500,
      buyInCents: 5000,
      prizePoolCents: 50000,
      bountyPoolCents: 50000,
      startingStackChips: 10000,
      playersLeft: 10,
      spotsPaid: 9,
      payoutPct: [30, 20, 14, 10, 8, 6, 5, 4, 3],
      stacks: [20000, 5000, 12000, 11000, 10000, 9000, 8500, 8000, 7500, 6000],
      stackByUser: { 'hero-1': 20000, 'short-1': 5000 },
    };
    const overlayCovered = holdemTourneyBountyChipOverlay({
      tournament: pkoT,
      targetUserId: 'short-1',
      heroTotalChips: 20000,
      targetTotalChips: 5000,
      bigBlind: 200,
    });
    expect(overlayCovered).toBeGreaterThan(500);

    // Not covering -> 0 overlay!
    const overlayUncovered = holdemTourneyBountyChipOverlay({
      tournament: pkoT,
      targetUserId: 'short-1',
      heroTotalChips: 4000,
      targetTotalChips: 5000,
      bigBlind: 200,
    });
    expect(overlayUncovered).toBe(0);

    // All-in call EV increases directly when bountyChipValue is added:
    const noBountyCall = priceAllInCall({
      call: 1000,
      bubbleFactor: 1.0,
      scenarios: [{ probability: 1, equity: 0.36, winnable: 1200 }],
    });
    const withBountyCall = priceAllInCall({
      call: 1000,
      bubbleFactor: 1.0,
      scenarios: [{ probability: 1, equity: 0.36, winnable: 1200, bountyChipValue: 800 }],
    });
    expect(noBountyCall!.verdict).toBe('fold');
    expect(withBountyCall!.verdict).toBe('call');

    // Continuous tight-jammer range shrinkage: 24% observed vs wider Nash shrinks smoothly, unread stays exact 1.
    const baseJam = holdemOpenJamRange(2, 10, 1);
    const baseW = holdemRangeWidth(baseJam);
    const shrunk = shrinkTightJammerRange({
      baseRange: baseJam,
      observedWidth: 0.16,
      sampleN: 30,
      confidence: 1,
    });
    expect(shrunk.tightened).toBe(true);
    expect(shrunk.shrunkWidth).toBeLessThan(baseW);
    expect(shrunk.shrunkWidth).toBeGreaterThan(0.16);
    const unread = shrinkTightJammerRange({
      baseRange: baseJam,
      observedWidth: null,
      sampleN: 0,
    });
    expect(unread.tightened).toBe(false);
    expect(unread.scale).toBe(1);

    // PKO-weighted payJumpBubbleFactor & postflopWagerPayoutPrice: OFF returns null/'unknown', ON computes PKO-weighted factor!
    const pkoGs = {
      players: [
        makePlayer(1, 'hero-1', [c('A', 'spades'), c('K', 'spades')], 12000),
        makePlayer(2, 'short-1', [], 5000),
      ],
      gameMode: 'tournament',
      bigBlind: 200,
      tournament: { schemaVersion: 1, contextStatus: 'complete', ...pkoT },
    } as never as HorseGameStateV2;
    expect(payJumpBubbleFactor(pkoGs, 60, 'hero-1', 5000, false)).toBeNull();
    const pkoBf = payJumpBubbleFactor(pkoGs, 60, 'hero-1', 5000, true);
    expect(pkoBf).not.toBeNull();
    expect(pkoBf!).toBeGreaterThan(1.0);
    expect(postflopWagerPayoutPrice(pkoGs, 60, 'hero-1', false)).toBe('unknown');
    const pkoPayout = postflopWagerPayoutPrice(pkoGs, 60, 'hero-1', true);
    expect(typeof pkoPayout).toBe('function');
  });

  it('EV-priced light 3-bet exploits a 96.5% fold-to-3-bet tight opener and NEVER fires against an unread tight opener', () => {
    const unread = priceHoldemTourneyLightThreeBetVsTightOpener({
      hero: [c('A', 'spades'), c('5', 'spades')],
      strength: 0.56,
      pot: 470,
      currentBet: 220,
      raiseTo: 660,
      heroBet: 0,
      heroStack: 4000,
      raiserFoldTo3Bet: null,
      callers: 0,
      inPosition: true,
      bubbleFactor: 1.05,
      hasBlocker: true,
    });
    expect(unread.shouldThreeBet).toBe(false);

    const highFolder = priceHoldemTourneyLightThreeBetVsTightOpener({
      hero: [c('A', 'spades'), c('5', 'spades')],
      strength: 0.56,
      pot: 470,
      currentBet: 220,
      raiseTo: 660,
      heroBet: 0,
      heroStack: 4000,
      raiserFoldTo3Bet: 0.965,
      raiserFoldTo3BetOpps: 25,
      openerWidthPct: 14,
      callers: 0,
      inPosition: true,
      bubbleFactor: 1.05,
      hasBlocker: true,
    });
    expect(highFolder.shouldThreeBet).toBe(true);
    expect(highFolder.evThreeBet).toBeGreaterThan(highFolder.margin);
  });

  it('end-to-end HorseLogic.decide: non-blind <=25bb short-stack raise defence acts and records per-hand receipt', () => {
    enableBrainTelemetry();
    const hero = makePlayer(1, 'hero-btn', [c('A', 'spades'), c('T', 'hearts')], 1400, 0);
    const co = makePlayer(9, 'co-open', [], 2500, 220);
    const sb = makePlayer(2, 'sb-1', [], 2000, 50);
    const bbP = makePlayer(3, 'bb-1', [], 2000, 100);
    const gs = {
      players: [hero, sb, bbP, co],
      communityCards: [],
      pot: 470,
      currentBet: 220,
      minRaise: 220,
      stage: 'preflop',
      gameVariant: 'nlh',
      bigBlind: 100,
      smallBlind: 50,
      ante: 100,
      bigBlindAnte: true,
      dealerSeat: 1,
      gameMode: 'tournament',
      format: 'mtt',
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { stage: 'preflop', seat: 9, userId: 'co-open', action: 'raise', amount: 220 },
      ],
    } as never as HorseGameStateV2;

    const scoped = withDecisionFireScope(() =>
      decideStable(
        hero,
        gs,
        {
          mind: false,
          phase7Utility: false,
          phase8Postflop: 'off',
          telemetry: true,
          holdemTournamentShortStackAndBountyIsPriced: true,
        },
        19
      )
    );
    expect(scoped.value.action).toBe('all_in');
    expect(scoped.fired.has('holdem_tourney_short_stack_all_seat_defence_seen')).toBe(true);
  });
});

// ── 4. Deliverable 3: ICM Cache Step 2 (Per-Hand Snapshot) + Step 3 (Table-Shared Population) ────────

describe('Deliverable 3: holdemTournamentIcmCacheIsTableShared', () => {
  it('Step 3: 9 seats on 1 table trigger 1 build + 8 cache hits with unbiased ICM equity equivalence', () => {
    resetIcmEstimatorCacheForTest();
    const fieldStacks = Array.from({ length: 48 }, (_, i) => 2000 + ((i * 733) % 8000));
    const payouts = [25, 16, 11, 8, 6, 5, 4, 3.5, 3, 2.5, 2, 2, 1.5, 1.5, 1.5, 1.5, 1, 1, 1, 1];
    const tableLocal = [0, 1, 2, 3, 4, 5, 6, 7, 8];

    // Unshared baseline across 9 seats: 9 builds, 0 hits.
    const unsharedEqs: number[] = [];
    for (const heroIdx of tableLocal) {
      const est = createIcmEquityEstimator(
        fieldStacks,
        payouts,
        heroIdx,
        tableLocal,
        1200,
        `seat-${heroIdx}`,
        false
      );
      unsharedEqs.push(est.estimate(fieldStacks).equity);
    }
    const unsharedStats = icmEstimatorCacheStats();
    expect(unsharedStats.builds).toBe(9);
    expect(unsharedStats.hits).toBe(0);

    // Table-shared across the exact same 9 seats: 1 build, 8 hits!
    resetIcmEstimatorCacheForTest();
    const sharedEqs: number[] = [];
    withIcmTableSharedCache(true, () => {
      for (const heroIdx of tableLocal) {
        const est = createIcmEquityEstimator(
          fieldStacks,
          payouts,
          heroIdx,
          tableLocal,
          1200,
          `seat-${heroIdx}`
        );
        sharedEqs.push(est.estimate(fieldStacks).equity);
      }
    });
    const sharedStats = icmEstimatorCacheStats();
    expect(sharedStats.builds).toBe(1);
    expect(sharedStats.hits).toBe(8);
    expect(sharedStats.bytes).toBeLessThanOrEqual(64 * 1024 * 1024);

    // Unbiased equivalence: every seat's shared ICM equity matches unshared within MC tolerance.
    let absSum = 0;
    for (let i = 0; i < tableLocal.length; i++) {
      const diff = Math.abs(sharedEqs[i]! - unsharedEqs[i]!);
      absSum += diff;
      expect(diff).toBeLessThan(1.0);
    }
    expect(absSum / tableLocal.length).toBeLessThan(0.5);
    expect(HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX).toBe(60);
    expect(HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX_TABLE_SHARED).toBe(200);
  });

  it('Step 2: per-hand remote field snapshot pins remote stacks across streets of the same hand', () => {
    resetIcmEstimatorCacheForTest();
    resetHandRemoteFieldSnapshotCacheForTest();
    const baseField = Array.from({ length: 30 }, (_, i) => 3200 + i * 200);
    const mutatedField = baseField.slice();
    // Simulate a 20s remote-table refresh changing remote stacks mid-hand (indices >= 2):
    mutatedField[10] = 9999;
    mutatedField[11] = 1001;
    const payouts = [30, 20, 14, 10, 8, 6, 5, 4, 3];
    const hero = makePlayer(1, 'hero-1', [c('A', 'spades'), c('K', 'hearts')], 3000, 0, {
      totalInvested: 200,
    });
    const opp = makePlayer(2, 'opp-2', [], 3200, 0, { totalInvested: 200 });
    const makeState = (stage: 'flop' | 'turn', stacks: number[]) =>
      ({
        players: [hero, opp],
        communityCards:
          stage === 'flop'
            ? [c('Q', 'clubs'), c('7', 'diamonds'), c('2', 'spades')]
            : [c('Q', 'clubs'), c('7', 'diamonds'), c('2', 'spades'), c('9', 'hearts')],
        pot: 400,
        currentBet: 0,
        minRaise: 100,
        stage,
        gameVariant: 'nlh',
        bigBlind: 100,
        smallBlind: 50,
        dealerSeat: 1,
        gameMode: 'tournament',
        format: 'mtt',
        stateSchemaVersion: 1,
        pots: [{ amount: 400, eligiblePlayers: ['hero-1', 'opp-2'] }],
        legalActions: ['check', 'bet', 'all_in'],
        actionHistory: [],
        tournament: {
          schemaVersion: 1,
          contextStatus: 'complete',
          playersLeft: stacks.length,
          spotsPaid: 9,
          payoutPct: payouts,
          stacks,
          stackByUser: { 'hero-1': 3200, 'opp-2': 3400 },
          contextProvenance: {
            source: { tournamentId: 't-step2' },
            projection: { tableId: 'tbl-1', handNumber: 42 },
          },
        },
      }) as never as HorseGameStateV2;

    enableBrainTelemetry();
    // Baseline OFF: mutated remote stacks on the turn invalidate cache and force new builds.
    decideStable(
      hero,
      makeState('flop', baseField),
      { mind: false, phase8Postflop: 'off', holdemTournamentIcmCacheIsTableShared: false },
      11
    );
    const offAfterFlop = icmEstimatorCacheStats();
    decideStable(
      hero,
      makeState('turn', mutatedField),
      { mind: false, phase8Postflop: 'off', holdemTournamentIcmCacheIsTableShared: false },
      11
    );
    const offAfterTurn = icmEstimatorCacheStats();
    expect(offAfterFlop.builds).toBeGreaterThan(0);
    expect(offAfterTurn.builds).toBeGreaterThan(offAfterFlop.builds);

    // Step 2 + Step 3 ON: flop captures the hand's remote snapshot; turn (despite mutated remote stacks on hand #42)
    // reuses the pinned hand snapshot with ZERO new builds!
    resetIcmEstimatorCacheForTest();
    resetHandRemoteFieldSnapshotCacheForTest();
    const rFlop = withDecisionFireScope(() =>
      decideStable(
        hero,
        makeState('flop', baseField),
        {
          mind: false,
          telemetry: true,
          phase8Postflop: 'off',
          holdemTournamentIcmCacheIsTableShared: true,
        },
        11
      )
    );
    const afterFlop = icmEstimatorCacheStats();
    const rTurn = withDecisionFireScope(() =>
      decideStable(
        hero,
        makeState('turn', mutatedField),
        {
          mind: false,
          telemetry: true,
          phase8Postflop: 'off',
          holdemTournamentIcmCacheIsTableShared: true,
        },
        11
      )
    );
    const afterTurn = icmEstimatorCacheStats();
    expect(afterFlop.builds).toBeGreaterThan(0);
    expect(afterTurn.builds).toBe(afterFlop.builds);
    expect(afterTurn.hits).toBeGreaterThan(afterFlop.hits);
    expect(rFlop.fired.has('holdem_tourney_icm_cache_table_shared_seen')).toBe(true);
    expect(rTurn.fired.has('holdem_tourney_icm_cache_table_shared_seen')).toBe(true);
  });
});

// ── 5. Byte-Identical Flag-OFF Invariant ─────────────────────────────────────────────────────────────

describe('Byte-identical OFF invariant across all 4 options', () => {
  it('unset and explicit false for all 4 options produce bit-identical decisions across preflop, flop, turn, river', () => {
    const hero = makePlayer(1, 'hero-off', [c('A', 'hearts'), c('J', 'spades')], 2400, 0);
    const opp = makePlayer(2, 'opp-off', [], 2600, 300);
    const states: HorseGameStateV2[] = [
      {
        players: [hero, opp],
        communityCards: [],
        pot: 450,
        currentBet: 300,
        minRaise: 200,
        stage: 'preflop',
        gameVariant: 'nlh',
        bigBlind: 100,
        smallBlind: 50,
        dealerSeat: 1,
        gameMode: 'tournament',
        format: 'mtt',
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [
          { stage: 'preflop', seat: 2, userId: 'opp-off', action: 'raise', amount: 300 },
        ],
      } as never as HorseGameStateV2,
      {
        players: [hero, opp],
        communityCards: [c('A', 'clubs'), c('8', 'diamonds'), c('3', 'hearts'), c('2', 'spades')],
        pot: 900,
        currentBet: 300,
        minRaise: 300,
        stage: 'turn',
        gameVariant: 'nlh',
        bigBlind: 100,
        smallBlind: 50,
        dealerSeat: 1,
        gameMode: 'tournament',
        format: 'mtt',
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [{ stage: 'turn', seat: 2, userId: 'opp-off', action: 'bet', amount: 300 }],
      } as never as HorseGameStateV2,
    ];
    for (const gs of states) {
      for (const seed of [7, 42, 999]) {
        const unset = decideStable(hero, gs, { mind: false, phase8Postflop: 'off' }, seed);
        const explicitOff = decideStable(
          hero,
          gs,
          {
            mind: false,
            phase8Postflop: 'off',
            holdemTournamentPostflopParityIsPriced: false,
            holdemTournamentShortStackAndBountyIsPriced: false,
            holdemTournamentIcmCacheIsTableShared: false,
            holdemTournamentAggressionIsPriced: false,
          },
          seed
        );
        expect(explicitOff).toEqual(unset);
      }
    }
  });

  it('N-C2, N-C7, N-M5, N-m6, N-m4, N-M12, N-m5: verifies HUD straight+ baseline separation, board trips/quads guard, betPotFrac/isAllInCall/TPTK eqVsVal, correlated 3-way equity + wake bounty, and ICM memo bytes/read-only cache/seatOwner', () => {
    // N-C2: normal 22% straight+ HUD rate (`STRONG_MIN = 4`) leaves Hold'em effTop unchanged (never collapses 0.75 -> 0.22).
    const normalHud = holdemTourneyHudStraightPlusShift({ opps: 40, hits: 9 }, false, 0.75);
    expect(normalHud.effTop).toBeCloseTo(0.75, 2);
    expect(normalHud.valueHeavy).toBe(false);
    expect(normalHud.looseBluffer).toBe(false);
    const nitHud = holdemTourneyHudStraightPlusShift({ opps: 40, hits: 22 }, false, 0.75);
    expect(nitHud.effTop).toBeGreaterThan(0.8);
    expect(nitHud.valueHeavy).toBe(true);

    // N-C7: 0-based board trips (3) / quads (7) never qualify as `isStrong` in holdemTourneySmallBetRangeProtection.
    expect(
      holdemBoardCategory0Based([c('7', 'spades'), c('7', 'hearts'), c('7', 'diamonds')])
    ).toBe(3);
    expect(
      holdemBoardCategory0Based([
        c('7', 'spades'),
        c('7', 'hearts'),
        c('7', 'diamonds'),
        c('7', 'clubs'),
      ])
    ).toBe(7);
    const aggHud = {
      stat: (_id: string, _fam: 'nlh', stat: string) => {
        if (stat === 'f.rBet.s') return { p: 0.45, n: 120, k: 20 };
        if (stat === 'f.fBet.s') return { p: 0.08, n: 120, k: 20 };
        if (stat === 'f.rBet.l') return { p: 0.02, n: 120, k: 20 };
        if (stat === 'f.fBet.l') return { p: 0.8, n: 120, k: 20 };
        return { p: null, n: 0, k: 20 };
      },
    };
    const trapAttemptTrips = holdemTourneySmallBetRangeProtection({
      decision: { action: 'bet', amount: 1200, thinkTime: 0 },
      street: 'flop',
      pot: 2000,
      effStack: 20000,
      heroStack: 20000,
      bigBlind: 100,
      inPosition: true,
      handCategory: 3,
      board: [c('7', 'spades'), c('7', 'hearts'), c('7', 'diamonds')],
      brainEquity: 0.5,
      boardWetness: 0.2,
      bubbleFactor: 1,
      opponentId: 'v1',
      hud: aggHud,
      snapLegal: (amt) => ({ action: 'bet', amount: amt }),
    });
    expect(trapAttemptTrips.changed).toBeUndefined();

    // N-M5: betPotFrac separate from capped toCall, isAllInCall => real = 1.0, and TPTK > weak pair in eqVsVal.
    const turnBase = {
      street: 'turn' as const,
      action: 'call' as const,
      board: [c('K', 'spades'), c('8', 'diamonds'), c('4', 'clubs'), c('2', 'hearts')],
      potBeforeBet: 1000,
      winnable: 1200,
      toCall: 200,
      betPotFrac: 1.0,
      isRaise: true,
      line: 'b' as const,
      potType: 'single' as const,
      bubbleFactor: 1.0,
      bountyChipOverlay: 0,
      brainEquity: 0.55,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: false,
      villainHonesty: { shownCount: 15, valueCount: 14 },
    };
    const weakPairNonAllIn = priceHoldemTourneyFacingBetTwoSided({
      ...turnBase,
      hero: [c('8', 'clubs'), c('5', 'hearts')],
      isAllInCall: false,
    })!;
    const tptkAllIn = priceHoldemTourneyFacingBetTwoSided({
      ...turnBase,
      hero: [c('A', 'clubs'), c('K', 'hearts')],
      isAllInCall: true,
    })!;
    expect(tptkAllIn.equity).toBeGreaterThan(weakPairNonAllIn.equity + 0.1);

    // N-m6: strip stale amount on all_in.
    const stripped = applySnappedTourneyBetDecision(
      { action: 'bet', amount: 1200, thinkTime: 0 },
      'all_in'
    );
    expect(stripped.action).toBe('all_in');
    expect('amount' in stripped).toBe(false);

    // N-m4: correlated 3-way equity avoids 0.25 collapse (`0.50/0.50 -> 1/3`), and covered wake-up player bounty lifts evJam.
    expect(correlatedThreeWayEquity(0.5, 0.5)).toBeCloseTo(1 / 3, 6);
    const wakeBase = {
      hero: [c('A', 'spades'), c('J', 'clubs')],
      bb: 100,
      pot: 450,
      heroStack: 1800,
      heroBet: 0,
      raiserStack: 2000,
      raiserBet: 250,
      raiserBehind: 4,
      dealt: 6,
      raises: 1,
      callers: 0,
      heroInPosition: true,
      bubbleFactor: 1,
      bountyChipOverlay: 0,
      canCall: true,
      canJam: true,
    };
    const noWakeBounty = priceHoldemTourneyShortStackRaiseDefence({
      ...wakeBase,
      behind: [{ total: 1000, bet: 100, bountyChipOverlay: 0 }],
    })!;
    const withWakeBounty = priceHoldemTourneyShortStackRaiseDefence({
      ...wakeBase,
      behind: [{ total: 1000, bet: 100, bountyChipOverlay: 800 }],
    })!;
    expect(withWakeBounty.evJam!).toBeGreaterThan(noWakeBounty.evJam!);

    // N-M12 + N-m5: estimateMemo updates bytes, read-only cache never mutates cache stats/entries, and bubbleFactor forwards seatOwner.
    resetIcmEstimatorCacheForTest();
    const stacks = Array.from({ length: 18 }, (_, i) => 2000 + i * 200);
    const payouts = [500, 300, 200, 100];
    withIcmTableSharedCache(true, () => {
      const est = createIcmEquityEstimator(stacks, payouts, 0, [0, 1], 400, 'seat-a', true);
      const bytesBeforeMemo = icmEstimatorCacheStats().bytes;
      est.estimate(stacks);
      const v2 = stacks.slice();
      v2[0] += 300;
      v2[1] -= 300;
      est.estimate(v2);
      expect(icmEstimatorCacheStats().bytes).toBeGreaterThan(bytesBeforeMemo);

      // bubbleFactor forwards seatOwner into mcSeatsServed
      const seatsBefore = icmEstimatorCacheStats().seats;
      bubbleFactor(stacks, payouts, 2, 400, [0, 1, 2], 'seat-bf');
      expect(icmEstimatorCacheStats().seats).toBe(seatsBefore + 1);

      // Read-only cache wrapper (shadow/second-look): zero mutation to stats on both hit AND miss!
      const snap = icmEstimatorCacheStats();
      withIcmTableSharedCacheReadOnly(() => {
        // Cache hit
        const hitEst = createIcmEquityEstimator(
          stacks,
          payouts,
          0,
          [0, 1],
          400,
          'shadow-seat',
          true
        );
        const v3 = stacks.slice();
        v3[0] += 500;
        v3[1] -= 500;
        hitEst.estimate(v3);
        // Cache miss (distinct stacks)
        const missStacks = stacks.map((s) => s + 17);
        const missEst = createIcmEquityEstimator(
          missStacks,
          payouts,
          0,
          [0, 1],
          400,
          'shadow-miss',
          true
        );
        missEst.estimate(missStacks);
      });
      expect(icmEstimatorCacheStats()).toEqual(snap);
    });
    resetIcmEstimatorCacheForTest();
  });
});
