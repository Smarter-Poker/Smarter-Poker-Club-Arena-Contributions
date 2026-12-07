/**
 * LAW: NLH CASH BURLS AND WAVE-2 ADAPTATION PARITY ARE PRICED, RECENCY-WEIGHTED,
 * RECEIPTED, SCOPED TO NLH CASH, AND BYTE-IDENTICAL WHEN OFF (2026-12-06).
 *
 * Covers both default-OFF NLH cash options:
 *   1. `holdemFacingBetIsTwoSidedAndRecencyPriced`
 *      - HorseHoldemBetRead 12h deterministic timestamp decay (out-of-order safe),
 *        0.99 per-opp fast layer, pooled cross-street regime-shift z^2, fold-spiral
 *        breaker, turn barrel (b/c) tracking, and shown turn/river raise tracking.
 *      - Two-sided facing-bet & facing-raise consumer (fold->call and call->fold),
 *        Burls 0.50-pot honest turn/river folds, 100%-value turn/river raise folds,
 *        value-heavy safety guard, continuous 0.40-pot bigBetRespect honesty, and
 *        lifetime + 7d recency HUD frequency prior adjustment (no 72h amnesia).
 *   2. `holdemCashAdaptationParityIsPriced`
 *      - All-lines turn bluffing (agg barrel & vsAgg probe) using lifetime + 7d + session
 *        turn fold records over people's line priors (unknown stays checked on agg/vsAgg).
 *      - Deterministic EV light 3-bets & squeezes replacing hard !tightOpener veto,
 *        f3bScale <= 1.45 cap, and coin flips in HorsePreflop.
 *      - Sizing-elasticity fold curve (<=0.70 vs >0.70 pot), deep-stack small-bet (<0.40)
 *        range protection (upsize & trap, guarded by effStack & mind !== false),
 *        SPR-scaled deep turn realization with draw-outs shield, and seat-relative IP/OOP
 *        aggression (actsAfterPostflop).
 *   3. Per-hand receipts, OpponentHudStore NLH packet attach, scope isolation (tournaments
 *      and Omaha untouched), truthy non-boolean treated as OFF, and byte-identical OFF.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import {
  holdemBetReadLearn,
  holdemBetReadOf,
  holdemBetReadRaiseOf,
  holdemBetReadReset,
  holdemBetReadTurnLineOf,
  holdemBetReadWithRecency,
  type HoldemBetReadHand,
} from './HorseHoldemBetRead.js';
import {
  applySnappedHoldemBetDecision,
  holdemBlendFoldRecencyRecord,
  holdemBoardCategory1Based,
  holdemDeepTurnRealization,
  holdemPreflopLightThreeBetEv,
  holdemSeatRelativeAdjustment,
  holdemSizingFoldElasticity,
  holdemSmallBetRangeProtectionRule,
  holdemTurnBluffAllLinesFold,
  holdemTurnDrawOuts,
} from './HorseHoldemCashAdaptationParity.js';
import {
  HOLDEM_BET_READ_FAST_TIME_HALF_LIFE_MS,
  holdemBlendRecencyRegions,
  holdemFacingBetRealized,
  holdemFacingBetTwoSidedVerdict,
  holdemFacingRaisePeopleShares,
  holdemFastTimeDecay,
  holdemFoldSpiralPseudoNonValue,
  holdemHudAdjustedPeopleShares,
  holdemPooledShiftZ2,
  holdemTurnFacingWagerRegionEquities,
} from './HorseHoldemFacingBetTwoSided.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import type { OmahaBetReadAction } from './HorseOmahaBetRead.js';
type HorseDecision = ReturnType<typeof HorseLogic.decide>;
import { HorseMind } from './HorseMind.js';
import {
  HOLDEM_CONTINUOUS_HONESTY_MIN_POT_FRACTION,
  bigBetRespect,
  type OpponentStyleRead,
} from './HorseOpponentStyle.js';
import { decidePreflopV7, type PreflopCtx } from './HorsePreflop.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import {
  HUD_NLH_FLOP_CONSUMERS,
  HUD_NLH_RIVER_CONSUMERS,
  HUD_NLH_TURN_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudSnapshotField,
  setOpponentHudStoreForTest,
} from '../services/OpponentHudStore.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2) {
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  }
  return out;
};

const T0 = Date.UTC(2026, 11, 6, 18, 0, 0);

function mkSeat(
  seat: number,
  userId: string,
  hole: Card[],
  stack = 200,
  bet = 0,
  extra: Partial<SeatPlayer> = {}
): SeatPlayer {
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
    ...extra,
  } as never as SeatPlayer;
}

function mkRiverHand(
  handKey: string,
  villainId: string,
  shownHole: Card[],
  betSize: number,
  handTimestampMs: number,
  opts?: { raiseOn?: 'turn' | 'river'; turnBarrel?: boolean }
): HoldemBetReadHand {
  const heroId = `c-${handKey}`;
  const board = cards('KhQd8c5s2h');
  const actions: OmahaBetReadAction[] = [
    { stage: 'preflop', userId: villainId, action: 'raise', amount: 6, origin: 'player' },
    { stage: 'preflop', userId: heroId, action: 'call', amount: 6, origin: 'player' },
  ];
  if (opts?.raiseOn === 'turn') {
    actions.push(
      { stage: 'flop', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: heroId, action: 'bet', amount: 6, origin: 'player' },
      { stage: 'turn', userId: villainId, action: 'raise', amount: 20, origin: 'player' },
      { stage: 'turn', userId: heroId, action: 'call', amount: 20, origin: 'player' },
      { stage: 'river', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: villainId, action: 'check', amount: 0, origin: 'player' }
    );
  } else if (opts?.raiseOn === 'river') {
    actions.push(
      { stage: 'flop', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: heroId, action: 'bet', amount: 6, origin: 'player' },
      { stage: 'river', userId: villainId, action: 'raise', amount: 22, origin: 'player' },
      { stage: 'river', userId: heroId, action: 'call', amount: 22, origin: 'player' }
    );
  } else if (opts?.turnBarrel) {
    actions.push(
      { stage: 'flop', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: villainId, action: 'bet', amount: 6, origin: 'player' },
      { stage: 'flop', userId: heroId, action: 'call', amount: 6, origin: 'player' },
      { stage: 'turn', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: villainId, action: 'bet', amount: betSize, origin: 'player' },
      { stage: 'turn', userId: heroId, action: 'call', amount: betSize, origin: 'player' },
      { stage: 'river', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: villainId, action: 'check', amount: 0, origin: 'player' }
    );
  } else {
    actions.push(
      { stage: 'flop', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: villainId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: heroId, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: villainId, action: 'bet', amount: betSize, origin: 'player' },
      { stage: 'river', userId: heroId, action: 'call', amount: betSize, origin: 'player' }
    );
  }
  return {
    handKey,
    variant: 'nlh',
    mode: 'cash',
    actions,
    board,
    shown: new Map([
      [villainId, shownHole],
      [heroId, cards('As2c')],
    ]),
    showdown: [
      { user_id: villainId, mucked: false },
      { user_id: heroId, mucked: false },
    ],
    handTimestampMs,
  };
}

function mkRiverFacingSpot(params: {
  villainId: string;
  heroHole: Card[];
  board: Card[];
  pot: number;
  bet: number;
  raise?: boolean;
  gameMode?: 'cash' | 'tournament';
  variant?: 'nlh' | 'plo4';
  heroStack?: number;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero = mkSeat(1, 'hero-1', params.heroHole, params.heroStack ?? 200, params.raise ? 10 : 0);
  const villain = mkSeat(2, params.villainId, [], 200, params.bet);
  const history = params.raise
    ? [
        {
          stage: 'preflop',
          seat: 2,
          userId: params.villainId,
          action: 'raise',
          amount: 6,
          timestamp: T0 - 40_000,
        },
        {
          stage: 'preflop',
          seat: 1,
          userId: 'hero-1',
          action: 'call',
          amount: 6,
          timestamp: T0 - 38_000,
        },
        {
          stage: 'flop',
          seat: 1,
          userId: 'hero-1',
          action: 'check',
          amount: 0,
          timestamp: T0 - 30_000,
        },
        {
          stage: 'flop',
          seat: 2,
          userId: params.villainId,
          action: 'check',
          amount: 0,
          timestamp: T0 - 28_000,
        },
        {
          stage: 'turn',
          seat: 1,
          userId: 'hero-1',
          action: 'check',
          amount: 0,
          timestamp: T0 - 20_000,
        },
        {
          stage: 'turn',
          seat: 2,
          userId: params.villainId,
          action: 'check',
          amount: 0,
          timestamp: T0 - 18_000,
        },
        {
          stage: 'river',
          seat: 1,
          userId: 'hero-1',
          action: 'bet',
          amount: 10,
          timestamp: T0 - 10_000,
        },
        {
          stage: 'river',
          seat: 2,
          userId: params.villainId,
          action: 'raise',
          amount: params.bet,
          timestamp: T0 - 5_000,
        },
      ]
    : [
        {
          stage: 'preflop',
          seat: 2,
          userId: params.villainId,
          action: 'raise',
          amount: 6,
          timestamp: T0 - 40_000,
        },
        {
          stage: 'preflop',
          seat: 1,
          userId: 'hero-1',
          action: 'call',
          amount: 6,
          timestamp: T0 - 38_000,
        },
        {
          stage: 'flop',
          seat: 1,
          userId: 'hero-1',
          action: 'check',
          amount: 0,
          timestamp: T0 - 30_000,
        },
        {
          stage: 'flop',
          seat: 2,
          userId: params.villainId,
          action: 'check',
          amount: 0,
          timestamp: T0 - 28_000,
        },
        {
          stage: 'turn',
          seat: 1,
          userId: 'hero-1',
          action: 'check',
          amount: 0,
          timestamp: T0 - 20_000,
        },
        {
          stage: 'turn',
          seat: 2,
          userId: params.villainId,
          action: 'check',
          amount: 0,
          timestamp: T0 - 18_000,
        },
        {
          stage: 'river',
          seat: 1,
          userId: 'hero-1',
          action: 'check',
          amount: 0,
          timestamp: T0 - 10_000,
        },
        {
          stage: 'river',
          seat: 2,
          userId: params.villainId,
          action: 'bet',
          amount: params.bet,
          timestamp: T0 - 5_000,
        },
      ];
  const gs = {
    players: [hero, villain],
    communityCards: params.board,
    pot: params.pot,
    currentBet: params.bet,
    minRaise: params.bet,
    stage: 'river',
    gameVariant: params.variant ?? 'nlh',
    bigBlind: 2,
    smallBlind: 1,
    dealerSeat: 2,
    actionHistory: history,
    gameMode: params.gameMode ?? 'cash',
    format: params.gameMode === 'tournament' ? 'mtt' : 'cash',
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function mkTurnOpeningSpot(params: {
  villainId: string;
  heroHole: Card[];
  board: Card[];
  line: 'agg' | 'vsAgg' | 'chk';
  pot?: number;
  gameMode?: 'cash' | 'tournament';
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero = mkSeat(1, 'hero-1', params.heroHole, 200, 0);
  const villain = mkSeat(2, params.villainId, [], 200, 0);
  const pot = params.pot ?? 24;
  const flopActions =
    params.line === 'agg'
      ? [
          {
            stage: 'flop',
            seat: 2,
            userId: params.villainId,
            action: 'check',
            amount: 0,
            timestamp: T0 - 30_000,
          },
          {
            stage: 'flop',
            seat: 1,
            userId: 'hero-1',
            action: 'bet',
            amount: 6,
            timestamp: T0 - 28_000,
          },
          {
            stage: 'flop',
            seat: 2,
            userId: params.villainId,
            action: 'call',
            amount: 6,
            timestamp: T0 - 25_000,
          },
          {
            stage: 'turn',
            seat: 2,
            userId: params.villainId,
            action: 'check',
            amount: 0,
            timestamp: T0 - 10_000,
          },
        ]
      : params.line === 'vsAgg'
        ? [
            {
              stage: 'flop',
              seat: 2,
              userId: params.villainId,
              action: 'bet',
              amount: 6,
              timestamp: T0 - 30_000,
            },
            {
              stage: 'flop',
              seat: 1,
              userId: 'hero-1',
              action: 'call',
              amount: 6,
              timestamp: T0 - 28_000,
            },
            {
              stage: 'turn',
              seat: 2,
              userId: params.villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 10_000,
            },
          ]
        : [
            {
              stage: 'flop',
              seat: 2,
              userId: params.villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 30_000,
            },
            {
              stage: 'flop',
              seat: 1,
              userId: 'hero-1',
              action: 'check',
              amount: 0,
              timestamp: T0 - 28_000,
            },
            {
              stage: 'turn',
              seat: 2,
              userId: params.villainId,
              action: 'check',
              amount: 0,
              timestamp: T0 - 10_000,
            },
          ];
  const gs = {
    players: [hero, villain],
    communityCards: params.board,
    pot,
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
        userId: 'hero-1',
        action: 'raise',
        amount: 6,
        timestamp: T0 - 40_000,
      },
      {
        stage: 'preflop',
        seat: 2,
        userId: params.villainId,
        action: 'call',
        amount: 6,
        timestamp: T0 - 38_000,
      },
      ...flopActions,
    ],
    gameMode: params.gameMode ?? 'cash',
    format: params.gameMode === 'tournament' ? 'mtt' : 'cash',
  } as never as HorseGameStateV2;
  return { hero, gs };
}

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  clearDecisionHud();
  HorseMind.reset();
  setOpponentHudStoreForTest(null);
});

describe('Option 1: holdemFacingBetIsTwoSidedAndRecencyPriced', () => {
  enableBrainTelemetry();

  it('12h deterministic timestamp decay, out-of-order safety, pooled cross-street z^2, and fold-spiral breaker', () => {
    expect(holdemFastTimeDecay(0)).toBe(1);
    expect(holdemFastTimeDecay(-5_000)).toBe(1);
    expect(holdemFastTimeDecay(HOLDEM_BET_READ_FAST_TIME_HALF_LIFE_MS)).toBeCloseTo(0.5, 6);
    expect(holdemFastTimeDecay(2 * HOLDEM_BET_READ_FAST_TIME_HALF_LIFE_MS)).toBeCloseTo(0.25, 6);

    // Pooled cross-street shift z^2 distinguishes a regime shift from stationary play
    const z2Shift = holdemPooledShiftZ2(
      { shown: 52, value: 21, seen: 130, bets: 52 },
      { shown: 12, value: 11, seen: 30, bets: 12 }
    );
    const z2Same = holdemPooledShiftZ2(
      { shown: 52, value: 26, seen: 130, bets: 52 },
      { shown: 12, value: 6, seen: 30, bets: 12 }
    );
    expect(z2Shift).toBeGreaterThan(4);
    expect(z2Same).toBeLessThan(0.2);

    // Fold-spiral breaker activates when recent unshown bets spike far above older baseline bet rate
    const spiral = holdemFoldSpiralPseudoNonValue({
      fastSeen: 24,
      fastStreetBets: 18,
      refSeen: 80,
      refStreetBets: 20,
      unshownFastBets: 15,
    });
    expect(spiral.pseudoNonValue).toBeGreaterThan(0);
    const noSpiral = holdemFoldSpiralPseudoNonValue({
      fastSeen: 24,
      fastStreetBets: 6,
      refSeen: 80,
      refStreetBets: 20,
      unshownFastBets: 1,
    });
    expect(noSpiral.pseudoNonValue).toBe(0);

    // Out-of-order timestamp safety in HorseHoldemBetRead: learning newer then older stays finite and valid
    const v = 'villain-ooo';
    holdemBetReadLearn(mkRiverHand('h-new', v, cards('KdKc'), 8, T0));
    holdemBetReadLearn(mkRiverHand('h-old', v, cards('7c3d'), 8, T0 - 24 * 3_600_000));
    const recencyCell = holdemBetReadWithRecency(true, () => holdemBetReadOf(v, 'x', 0.65), T0);
    expect(recencyCell).not.toBeNull();
    expect(recencyCell!.every((x) => Number.isFinite(x) && x >= 0)).toBe(true);

    // Two-window blend shifts smoothly toward recent regime once both windows have sufficient shown bets
    const blended = holdemBlendRecencyRegions([10, 4, 2, 2, 4, 16], [8, 2, 0, 0, 0, 0], {
      isBig: true,
      pooledZ2: z2Shift,
    });
    expect(blended.blended).toBe(true);
    expect(blended.alpha).toBeGreaterThan(0.5);
    expect(blended.cell[0] / blended.cell.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.45);
  });

  it('tracks turn barrels (b/c) and shown turn/river raises in HorseHoldemBetRead without disturbing OFF reads', () => {
    const v = 'villain-tag-raiser';
    for (let i = 0; i < 6; i++) {
      // Preflop 12 + flop 12 = 24 pot -> 12 turn barrel = 0.50 pot (band 1)
      holdemBetReadLearn(
        mkRiverHand(`tb-${i}`, v, cards('KdKc'), 12, T0 - (10 - i) * 60_000, { turnBarrel: true })
      );
      holdemBetReadLearn(
        mkRiverHand(`tr-${i}`, v, cards('KdKc'), 20, T0 - (10 - i) * 60_000, { raiseOn: 'turn' })
      );
      holdemBetReadLearn(
        mkRiverHand(`rr-${i}`, v, cards('KdKc'), 22, T0 - (10 - i) * 60_000, { raiseOn: 'river' })
      );
    }
    const turnBarrel = holdemBetReadTurnLineOf(v, 'b', 0.5);
    expect(turnBarrel).not.toBeNull();
    expect(turnBarrel!.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(5);
    expect(turnBarrel![0]).toBeGreaterThan(0);

    const turnRaise = holdemBetReadRaiseOf(v, 'turn');
    expect(turnRaise).not.toBeNull();
    expect(turnRaise!.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(5);
    expect(turnRaise![0]).toBeGreaterThan(0);

    const riverRaise = holdemBetReadRaiseOf(v, 'river');
    expect(riverRaise).not.toBeNull();
    expect(riverRaise!.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(5);
    expect(riverRaise![0]).toBeGreaterThan(0);
  });

  it('continuous 0.40-pot big-bet honesty lowers the 0.66-pot floor ONLY when continuousMinPotFraction is passed', () => {
    const neutralBucket = { side: 'neutral' as const, magnitude: 0, discount: 1 };
    const honestStyle = {
      family: 'holdem',
      consumersMayAct: true,
      evidence: { state: 'supported_individual_read' },
      confidence: 'supported',
      confidenceCap: 1.0,
      release: { fraction: 0.0, standDown: false },
      bettingRange: {
        side: 'value-weighted',
        evidence: { shownValue: 0.72, frequencyValue: 0.55 },
      },
      signals: {
        shownBySize: {
          small: neutralBucket,
          medium: { side: 'value', magnitude: 0.75, discount: 1 },
          large: { side: 'value', magnitude: 0.8, discount: 1 },
          overbet: neutralBucket,
        },
      },
    } as never as OpponentStyleRead;

    const spot50 = { street: 'river' as const, potFraction: 0.5, isRaise: false };
    // OFF (no continuousMinPotFraction): 0.50 pot is below 0.66 floor -> 0
    expect(bigBetRespect(honestStyle, spot50)).toBe(0);
    // ON (continuousMinPotFraction = 0.40): 0.50 pot gets smooth positive honesty respect
    const onRespect = bigBetRespect(honestStyle, {
      ...spot50,
      continuousMinPotFraction: HOLDEM_CONTINUOUS_HONESTY_MIN_POT_FRACTION,
    });
    expect(onRespect).toBeGreaterThan(0.03);
    // Below 0.40 floor -> still 0
    expect(
      bigBetRespect(honestStyle, {
        street: 'river',
        potFraction: 0.35,
        isRaise: false,
        continuousMinPotFraction: HOLDEM_CONTINUOUS_HONESTY_MIN_POT_FRACTION,
      })
    ).toBe(0);
    // Turn raise included when continuousMinPotFraction is passed
    expect(
      bigBetRespect(honestStyle, {
        street: 'turn',
        potFraction: 0.6,
        isRaise: true,
        continuousMinPotFraction: HOLDEM_CONTINUOUS_HONESTY_MIN_POT_FRACTION,
      })
    ).toBeGreaterThan(0);
  });

  it('lifetime + 7d HUD frequency prior solves 72h amnesia and two-sided verdict guards value-heavy ranges', () => {
    const basePrior = holdemFacingRaisePeopleShares('river', 'single', 0.8);
    expect(basePrior.n).toBeGreaterThan(0);

    // Tight low-frequency regular (3% river raise, 68% WSD, 55% strong shown) tightens prior toward value
    const tightHud = holdemHudAdjustedPeopleShares(basePrior, {
      kind: 'raise',
      street: 'river',
      wagerOpps: 100,
      wagerHits: 3,
      valueShownOpps: 20,
      valueShownHits: 11,
      wsdOpps: 50,
      wsdHits: 34,
    });
    const baseTop = basePrior.share[0] + basePrior.share[1] + basePrior.share[2];
    const tightTop = tightHud.share[0] + tightHud.share[1] + tightHud.share[2];
    expect(tightTop).toBeGreaterThan(baseTop);
    expect(tightHud.valueHeavy).toBe(true);

    // Loose high-frequency bettor (68% river bet, 42% WSD, 10% strong shown) widens prior toward non-value
    const looseHud = holdemHudAdjustedPeopleShares(basePrior, {
      kind: 'bet',
      street: 'river',
      wagerOpps: 100,
      wagerHits: 68,
      valueShownOpps: 20,
      valueShownHits: 2,
      wsdOpps: 50,
      wsdHits: 21,
    });
    const looseTop = looseHud.share[0] + looseHud.share[1] + looseHud.share[2];
    expect(looseTop).toBeLessThan(baseTop);
    expect(looseHud.looseEvidence).toBe(true);

    // Value-heavy safety guard: refuses fold->call when valueHeavy is true with <3 own shown bets
    expect(
      holdemFacingBetTwoSidedVerdict(
        { value: 5, error: 1, equity: 0.45, needed: 0.33, n: 20 } as never,
        { isCall: false, valueHeavy: true, shown: 0 }
      )
    ).toBeNull();
    // Folds marginal call when value + error < 0
    expect(
      holdemFacingBetTwoSidedVerdict(
        { value: -4, error: 1.5, equity: 0.15, needed: 0.33, n: 20 } as never,
        { isCall: true, valueHeavy: true, shown: 10 }
      )
    ).toBe('fold');
    // Calls standing fold when value - error > 0 and not value-heavy
    expect(
      holdemFacingBetTwoSidedVerdict(
        { value: 4, error: 1.5, equity: 0.52, needed: 0.33, n: 20 } as never,
        { isCall: false, valueHeavy: false, shown: 10 }
      )
    ).toBe('call');

    // Exact turn suit-isomorphism equity returns 6 bounded win shares
    const turnEq = holdemTurnFacingWagerRegionEquities(cards('AsKd'), cards('Kh9c4d2s'));
    expect(turnEq).not.toBeNull();
    expect(turnEq!.wins.length).toBe(6);
    expect(turnEq!.wins[5]).toBeGreaterThan(turnEq!.wins[0]);
  });

  it('end-to-end HorseLogic.decide: folds marginal bluff-catcher vs 0.50-pot honest bettor & 100%-value river raiser, calls vs shown bluffer, emits per-hand receipts, and is byte-identical OFF', () => {
    const honestV = 'villain-honest-burls';
    const raiserV = 'villain-value-raiser';
    const blufferV = 'villain-pure-bluffer';
    // Populate 14 shown nut hands for honest 0.50-pot bettor (12 pot -> 6 bet = 0.50 pot)
    for (let i = 0; i < 14; i++) {
      holdemBetReadLearn(
        mkRiverHand(`hon-${i}`, honestV, cards('KdKc'), 6, T0 - (20 - i) * 60_000)
      );
      holdemBetReadLearn(
        mkRiverHand(`rai-${i}`, raiserV, cards('KdKc'), 22, T0 - (20 - i) * 60_000, {
          raiseOn: 'river',
        })
      );
      holdemBetReadLearn(
        mkRiverHand(`blf-${i}`, blufferV, cards('7c3d'), 12, T0 - (20 - i) * 60_000)
      );
    }

    // 1. Marginal bluff-catcher (third pair 87s on K-Q-8-5-2) facing true 0.50-pot honest river bet (potBefore=30, bet=15 -> gs.pot=45)
    const honestSpot = mkRiverFacingSpot({
      villainId: honestV,
      heroHole: cards('8s7s'),
      board: cards('KhQd8c5s2h'),
      pot: 45,
      bet: 15,
    });
    const offHonest = withFrozenDecisionClock(() => {
      seedFastRandom(7);
      return HorseLogic.decide(honestSpot.hero, honestSpot.gs, 'balanced', {}, {
        mind: true,
        telemetry: false,
        decisionTimeMs: T0,
      } as never);
    });
    const offHonestTruthy = withFrozenDecisionClock(() => {
      seedFastRandom(7);
      return HorseLogic.decide(honestSpot.hero, honestSpot.gs, 'balanced', {}, {
        mind: true,
        telemetry: false,
        decisionTimeMs: T0,
        holdemFacingBetIsTwoSidedAndRecencyPriced: 'yes',
      } as never);
    });
    expect(offHonestTruthy).toEqual(offHonest);

    const onHonestCap = withDecisionFireScope(() =>
      withFrozenDecisionClock(() => {
        seedFastRandom(7);
        return HorseLogic.decide(honestSpot.hero, honestSpot.gs, 'balanced', {}, {
          mind: true,
          telemetry: true,
          decisionTimeMs: T0,
          holdemFacingBetIsTwoSidedAndRecencyPriced: true,
        } as never);
      })
    );
    expect(onHonestCap.value.action).toBe('fold');
    expect(onHonestCap.fired.has('holdem_facing_bet_two_sided_own_record_read')).toBe(true);
    if (offHonest.action === 'call') {
      expect(onHonestCap.fired.has('holdem_facing_bet_two_sided_fold')).toBe(true);
      expect(
        handOptionReceiptsOf(onHonestCap.ruleReceipts)?.some(
          (r) =>
            r.option === 'holdemFacingBetIsTwoSidedAndRecencyPriced' &&
            r.before === 'call' &&
            r.after === 'fold'
        )
      ).toBe(true);
    }

    // 2. Facing 100%-value river raise with top-pair weak kicker (K9 on K-Q-8-5-2)
    const raiseSpot = mkRiverFacingSpot({
      villainId: raiserV,
      heroHole: cards('Ks9s'),
      board: cards('KhQd8c5s2h'),
      pot: 74,
      bet: 22,
      raise: true,
    });
    const offRaise = withFrozenDecisionClock(() => {
      seedFastRandom(7);
      return HorseLogic.decide(raiseSpot.hero, raiseSpot.gs, 'balanced', {}, {
        mind: true,
        telemetry: true,
        decisionTimeMs: T0,
      } as never);
    });
    const onRaiseCap = withDecisionFireScope(() =>
      withFrozenDecisionClock(() => {
        seedFastRandom(7);
        return HorseLogic.decide(raiseSpot.hero, raiseSpot.gs, 'balanced', {}, {
          mind: true,
          telemetry: true,
          decisionTimeMs: T0,
          holdemFacingBetIsTwoSidedAndRecencyPriced: true,
        } as never);
      })
    );
    expect(onRaiseCap.value.action).toBe('fold');
    expect(onRaiseCap.fired.has('holdem_facing_bet_two_sided_own_record_read')).toBe(true);
    if (offRaise.action === 'call') {
      expect(onRaiseCap.fired.has('holdem_facing_bet_two_sided_fold')).toBe(true);
      expect(
        handOptionReceiptsOf(onRaiseCap.ruleReceipts)?.some(
          (r) => r.option === 'holdemFacingBetIsTwoSidedAndRecencyPriced' && r.after === 'fold'
        )
      ).toBe(true);
    }

    // 3. Facing shown pure bluffer with weak bluff-catcher (54o = bottom pair on K-Q-8-5-2, 1.0 pot bet: potBefore=30, bet=30 -> gs.pot=60)
    const bluffSpot = mkRiverFacingSpot({
      villainId: blufferV,
      heroHole: cards('5c4c'),
      board: cards('KhQd8c5s2h'),
      pot: 60,
      bet: 30,
    });
    const offBluff = withFrozenDecisionClock(() => {
      seedFastRandom(7);
      return HorseLogic.decide(bluffSpot.hero, bluffSpot.gs, 'balanced', {}, {
        mind: true,
        telemetry: true,
        decisionTimeMs: T0,
      } as never);
    });
    const onBluffCap = withDecisionFireScope(() =>
      withFrozenDecisionClock(() => {
        seedFastRandom(7);
        return HorseLogic.decide(bluffSpot.hero, bluffSpot.gs, 'balanced', {}, {
          mind: true,
          telemetry: true,
          decisionTimeMs: T0,
          holdemFacingBetIsTwoSidedAndRecencyPriced: true,
        } as never);
      })
    );
    expect(offBluff.action).toBe('fold');
    expect(onBluffCap.value.action).toBe('call');
    expect(onBluffCap.fired.has('holdem_facing_bet_two_sided_call')).toBe(true);
    expect(
      handOptionReceiptsOf(onBluffCap.ruleReceipts)?.some(
        (r) =>
          r.option === 'holdemFacingBetIsTwoSidedAndRecencyPriced' &&
          r.before === 'fold' &&
          r.after === 'call'
      )
    ).toBe(true);

    // 4. Scope isolation: tournament copy is completely untouched
    const tourneySpot = mkRiverFacingSpot({
      villainId: blufferV,
      heroHole: cards('5c4c'),
      board: cards('KhQd8c5s2h'),
      pot: 60,
      bet: 30,
      gameMode: 'tournament',
    });
    const tourneyOff = withFrozenDecisionClock(() => {
      seedFastRandom(7);
      return HorseLogic.decide(tourneySpot.hero, tourneySpot.gs, 'balanced', {}, {
        mind: true,
        decisionTimeMs: T0,
      } as never);
    });
    const tourneyOn = withFrozenDecisionClock(() => {
      seedFastRandom(7);
      return HorseLogic.decide(tourneySpot.hero, tourneySpot.gs, 'balanced', {}, {
        mind: true,
        decisionTimeMs: T0,
        holdemFacingBetIsTwoSidedAndRecencyPriced: true,
      } as never);
    });
    expect(tourneyOn).toEqual(tourneyOff);
  });
});

describe('Option 2: holdemCashAdaptationParityIsPriced', () => {
  enableBrainTelemetry();

  it('turn-bluff all-lines fold blends lifetime + 7d recency + live-session over people line priors, unlocking barrel bluffs vs 61% turn folders while unknown stays conservative', () => {
    const blended = holdemBlendFoldRecencyRecord(
      { opps: 80, folds: 49 },
      { opps: 25, folds: 17 },
      { opps: 8, folds: 6 }
    );
    expect(blended).not.toBeNull();
    expect(blended!.folds / blended!.opps).toBeGreaterThan(0.62);

    const unknownAgg = holdemTurnBluffAllLinesFold({
      line: 'agg',
      matched: 12,
      into: 24,
      foldSmall: null,
      foldBig: null,
    });
    const burlsAgg = holdemTurnBluffAllLinesFold({
      line: 'agg',
      matched: 12,
      into: 24,
      foldSmall: blended,
      foldBig: blended,
    });
    expect(unknownAgg.hasOwnRecord).toBe(false);
    expect(burlsAgg.hasOwnRecord).toBe(true);
    expect(burlsAgg.fold).toBeGreaterThan(unknownAgg.fold + 0.1);
    expect(burlsAgg.fold).toBeGreaterThan(0.45);

    // End-to-end HorseLogic.decide on a turn barrel (agg) spot with 65%+ turn folder HUD vs unknown
    const folderId = 'villain-61pct-turn-folder';
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'nlh',
      pri: {},
      opp: {
        [folderId]: {
          hands: 300,
          lc: { 't.fb.sm.hu': [100, 65], 't.fb.bg.hu': [100, 68] },
          eff: { 't.fb.sm.hu': [40, 28], 't.fb.bg.hu': [40, 30] },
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
    const spotFolder = mkTurnOpeningSpot({
      villainId: folderId,
      heroHole: cards('As5s'),
      board: cards('KdQc8h3c'),
      line: 'agg',
    });
    const offTurn = withFrozenDecisionClock(() => {
      seedFastRandom(19);
      return HorseLogic.decide(spotFolder.hero, spotFolder.gs, 'balanced', {}, {
        mind: true,
        telemetry: true,
        decisionTimeMs: T0,
      } as never);
    });
    const onTurnCap = withDecisionFireScope(() =>
      withFrozenDecisionClock(() => {
        seedFastRandom(19);
        return HorseLogic.decide(spotFolder.hero, spotFolder.gs, 'balanced', {}, {
          mind: true,
          telemetry: true,
          decisionTimeMs: T0,
          holdemCashAdaptationParityIsPriced: true,
        } as never);
      })
    );
    if (offTurn.action === 'check') {
      expect(onTurnCap.value.action).toBe('bet');
      expect(onTurnCap.fired.has('holdem_cash_adaptation_parity_turn_bluff_bet')).toBe(true);
      expect(
        handOptionReceiptsOf(onTurnCap.ruleReceipts)?.some(
          (r) => r.option === 'holdemCashAdaptationParityIsPriced' && r.after === 'bet'
        )
      ).toBe(true);
    }

    // Unknown opponent on the exact same agg spot: no own record -> no parity barrel bluff fired
    clearDecisionHud();
    const spotUnknown = mkTurnOpeningSpot({
      villainId: 'villain-unknown-agg',
      heroHole: cards('As5s'),
      board: cards('KdQc8h3c'),
      line: 'agg',
    });
    const onUnknown = withDecisionFireScope(() =>
      withFrozenDecisionClock(() => {
        seedFastRandom(19);
        return HorseLogic.decide(spotUnknown.hero, spotUnknown.gs, 'balanced', {}, {
          mind: true,
          telemetry: true,
          decisionTimeMs: T0,
          holdemCashAdaptationParityIsPriced: true,
        } as never);
      })
    );
    expect(onUnknown.fired.has('holdem_cash_adaptation_parity_turn_bluff_bet')).toBe(false);
  });

  it('replaces hard !tightOpener preflop veto and coin flip with deterministic EV light 3-bets/squeezes', () => {
    const evHigh = holdemPreflopLightThreeBetEv({
      pot: 9,
      toCall: 6,
      heroInvested: 0,
      threeBetTo: 18,
      effectiveStack: 200,
      callers: 0,
      inPosition: true,
      handStrength: 0.56,
      hasBlocker: true,
      raiserFoldTo3Bet: 0.78,
      raiserFoldTo3BetOpps: 40,
      tightOpener: true,
    });
    expect(evHigh.shouldRaise).toBe(true);
    expect(evHigh.ev - evHigh.margin).toBeGreaterThan(0);

    const evLow = holdemPreflopLightThreeBetEv({
      pot: 9,
      toCall: 6,
      heroInvested: 0,
      threeBetTo: 18,
      effectiveStack: 200,
      callers: 0,
      inPosition: true,
      handStrength: 0.56,
      hasBlocker: true,
      raiserFoldTo3Bet: 0.35,
      raiserFoldTo3BetOpps: 40,
      tightOpener: true,
    });
    expect(evLow.shouldRaise).toBe(false);

    // Direct decidePreflopV7 test with tight opener + high fold-to-3-bet
    const baseCtx = (parity: boolean, f3b: number, rVal: number): PreflopCtx => ({
      strength: 0.56,
      position: 'late',
      raiserPosition: 'early',
      raises: 1,
      limpers: 0,
      callers: 0,
      oppsLeft: 2,
      toCall: 6,
      currentBet: 6,
      pot: 9,
      bigBlind: 2,
      stack: 200,
      stackBB: 100,
      tightness: 1.0,
      bluffFreq: 0.2,
      aggression: 1.0,
      slowplayFreq: 0.1,
      sizingMultiplier: 1.0,
      isOmaha: false,
      isPotLimit: false,
      riskAdd: 0,
      mode: 'cash',
      format: 'cash',
      holdsAce: true,
      raiserFoldTo3Bet: f3b,
      exploitOpener: {
        wide: false,
        threeBetBar: 0.88,
        flatBar: 0.72,
        bbFlatBar: 0.65,
        noBluffThreeBet: false,
        maxBarMove: 0.05,
        callBump: 0.03,
      },
      ...(parity
        ? {
            holdemCashAdaptationParity: {
              lightThreeBet: {
                heroInvested: 0,
                raiserFoldTo3Bet: f3b,
                raiserFoldTo3BetOpps: 40,
                isTightOpener: true,
              },
            },
          }
        : {}),
      rand: () => rVal,
    });

    // OFF: blocked by !tightOpener even when rand() = 0.001
    const offIntent = decidePreflopV7(baseCtx(false, 0.82, 0.001));
    expect(offIntent.receipt).not.toBe('holdem_cash_adaptation_parity_three_bet');

    // ON: deterministic EV 3-bet invariant across rand()=0.01 and rand()=0.99 (zero coin flip!)
    const onLowRand = decidePreflopV7(baseCtx(true, 0.82, 0.01));
    const onHighRand = decidePreflopV7(baseCtx(true, 0.82, 0.99));
    expect(onLowRand.a).toBe('raiseTo');
    expect(onHighRand.a).toBe('raiseTo');
    expect(onLowRand.receipt).toBe('holdem_cash_adaptation_parity_three_bet');
    expect(onHighRand).toEqual(onLowRand);

    // ON with low raiserFoldTo3Bet (0.35): stays disciplined (no parity light 3-bet)
    const onLowF3b = decidePreflopV7(baseCtx(true, 0.35, 0.01));
    expect(onLowF3b.receipt).not.toBe('holdem_cash_adaptation_parity_three_bet');
  });

  it('sizing elasticity, small-bet range protection (with mind/stack/station guards), deep turn realization, and seat-relative IP/OOP aggression', () => {
    // 1. Sizing elasticity
    const elSmall = holdemSizingFoldElasticity({
      street: 'turn',
      potFrac: 0.4,
      foldSmall: { opps: 40, folds: 8 },
      foldBig: { opps: 40, folds: 30 },
    });
    const elBig = holdemSizingFoldElasticity({
      street: 'turn',
      potFrac: 0.95,
      foldSmall: { opps: 40, folds: 8 },
      foldBig: { opps: 40, folds: 30 },
    });
    expect(elSmall.hasRecord).toBe(true);
    expect(elSmall.relativeTilt).toBeLessThan(0.95);
    expect(elBig.relativeTilt).toBeGreaterThan(1.05);
    const elUnread = holdemSizingFoldElasticity({
      street: 'turn',
      potFrac: 0.5,
      foldSmall: null,
      foldBig: null,
    });
    expect(elUnread.hasRecord).toBe(false);
    expect(elUnread.multiplier).toBe(1);
    expect(elUnread.relativeTilt).toBe(1);

    // 2. Small-bet range protection: Leg 1 weak upsize & Leg 2 strong trap + mindOff & passive guards
    const heroWeak = mkSeat(1, 'hero-sb', cards('As9c'), 200, 0);
    const oppAgg = mkSeat(2, 'opp-sb-raiser', [], 200, 0);
    const flopGs = {
      players: [heroWeak, oppAgg],
      communityCards: cards('Kd9h4c'),
      pot: 30,
      currentBet: 0,
      minRaise: 2,
      stage: 'flop',
      gameVariant: 'nlh',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 1,
      actionHistory: [],
      gameMode: 'cash',
    } as never as HorseGameStateV2;
    const origSmallBet: HorseDecision = { action: 'bet', amount: 8, thinkTime: 100 };
    const aggHud = {
      stat: (_uid: string, key: string, fallback?: number | null) => {
        if (key === 'f.fBet.s') return { p: 0.14, n: 80, k: 12 };
        if (key === 'f.rBet.s') return { p: 0.36, n: 80, k: 12 };
        if (key === 'f.fBet.m') return { p: 0.56, n: 80, k: 12 };
        if (key === 'f.rBet.m') return { p: 0.06, n: 80, k: 12 };
        return { p: fallback ?? null, n: 0, k: 12 };
      },
    };
    const sbMindOff = holdemSmallBetRangeProtectionRule(origSmallBet, heroWeak, flopGs, {
      mindOn: false,
      hud: aggHud,
      rake: 0.05,
      inPosition: true,
      snapLegal: (amt) => ({ action: 'bet', amount: amt, thinkTime: 0 }),
    });
    expect(sbMindOff.changed).toBeUndefined();
    expect(sbMindOff.decision).toBe(origSmallBet);

    const sbAgg = holdemSmallBetRangeProtectionRule(origSmallBet, heroWeak, flopGs, {
      mindOn: true,
      hud: aggHud,
      rake: 0.05,
      inPosition: true,
      snapLegal: (amt) => ({ action: 'bet', amount: amt, thinkTime: 0 }),
    });
    expect(sbAgg.changed).toBe('upsized');
    expect(sbAgg.decision.amount).toBeGreaterThan(origSmallBet.amount!);

    // Passive calling station (low raise rate): weak small bet does NOT falsely upsize
    const passiveHud = {
      stat: (_uid: string, key: string, fallback?: number | null) => {
        if (key === 'f.fBet.s') return { p: 0.36, n: 80, k: 12 };
        if (key === 'f.rBet.s') return { p: 0.03, n: 80, k: 12 };
        if (key === 'f.fBet.m') return { p: 0.38, n: 80, k: 12 };
        if (key === 'f.rBet.m') return { p: 0.03, n: 80, k: 12 };
        return { p: fallback ?? null, n: 0, k: 12 };
      },
    };
    const sbPassive = holdemSmallBetRangeProtectionRule(origSmallBet, heroWeak, flopGs, {
      mindOn: true,
      hud: passiveHud,
      rake: 0.05,
      inPosition: true,
      snapLegal: (amt) => ({ action: 'bet', amount: amt, thinkTime: 0 }),
    });
    expect(sbPassive.changed).toBeUndefined();

    // Leg 2: strong full house on dry board (KK on Kd Kh 4c) traps small to induce high small-bet raiser who folds large bets
    const heroBoat = mkSeat(1, 'hero-boat', cards('KsKc'), 200, 0);
    const boatGs = {
      ...flopGs,
      communityCards: cards('KdKh4c'),
      pot: 40,
      players: [heroBoat, oppAgg],
    } as never as HorseGameStateV2;
    const origLargeBet: HorseDecision = { action: 'bet', amount: 32, thinkTime: 100 };
    const trapHud = {
      stat: (_uid: string, key: string, fallback?: number | null) => {
        if (key === 'f.fBet.s') return { p: 0.08, n: 120, k: 12 };
        if (key === 'f.rBet.s') return { p: 0.45, n: 120, k: 12 };
        if (key === 'f.fBet.l') return { p: 0.8, n: 120, k: 12 };
        if (key === 'f.rBet.l') return { p: 0.02, n: 120, k: 12 };
        return { p: fallback ?? null, n: 0, k: 12 };
      },
    };
    const sbTrap = holdemSmallBetRangeProtectionRule(origLargeBet, heroBoat, boatGs, {
      mindOn: true,
      hud: trapHud,
      rake: 0.05,
      inPosition: true,
      snapLegal: (amt) => ({ action: 'bet', amount: amt, thinkTime: 0 }),
    });
    expect(sbTrap.changed).toBe('trapped');
    expect(sbTrap.decision.amount).toBeLessThan(origLargeBet.amount!);

    // 3. Deep-stack turn realization + draw-outs shield
    const fdOuts = holdemTurnDrawOuts(cards('AsQs'), cards('Ks8s4d2c'));
    expect(fdOuts).toBeGreaterThanOrEqual(9);
    const deepOopNoDraw = holdemDeepTurnRealization({
      sprAfterCall: 6,
      inPosition: false,
      riverBetCkDelta: 0.25,
      riverRaiseDelta: 0.1,
      drawOuts: 0,
    });
    const deepIpWithDraw = holdemDeepTurnRealization({
      sprAfterCall: 6,
      inPosition: true,
      riverBetCkDelta: 0.25,
      riverRaiseDelta: 0.1,
      drawOuts: fdOuts,
    });
    expect(deepOopNoDraw.realization).toBeLessThan(0.8);
    expect(deepIpWithDraw.realization).toBeGreaterThan(deepOopNoDraw.realization + 0.1);

    // 4. Seat-relative IP/OOP aggression
    const seatUnread = holdemSeatRelativeAdjustment([]);
    expect(seatUnread.openBump).toBe(0);
    expect(seatUnread.oopCallBump).toBe(0);
    expect(seatUnread.oopFlopRealizationDrop).toBe(0);
    expect(seatUnread.oopFlopCbetMult).toBe(1);

    const seatAgg = holdemSeatRelativeAdjustment([
      {
        threeBetP: 0.15,
        threeBetPrior: 0.075,
        flopStabP: 0.65,
        flopStabPrior: 0.4,
        flopRaiseBetP: 0.22,
        flopRaiseBetPrior: 0.11,
      },
    ]);
    expect(seatAgg.openBump).toBeGreaterThan(0.02);
    expect(seatAgg.oopCallBump).toBeGreaterThan(0.01);
    expect(seatAgg.oopFlopRealizationDrop).toBeGreaterThan(0.03);
    expect(seatAgg.oopFlopCbetMult).toBeLessThan(0.92);
  });

  it('OpponentHudStore attaches NLH turn/river/flop packets ONLY when the new consumers are switched on/shadow/on_shadow', () => {
    expect(HUD_NLH_RIVER_CONSUMERS).toContain('holdemFacingBetIsTwoSidedAndRecencyPriced');
    expect(HUD_NLH_TURN_CONSUMERS).toContain('holdemFacingBetIsTwoSidedAndRecencyPriced');
    expect(HUD_NLH_RIVER_CONSUMERS).toContain('holdemCashAdaptationParityIsPriced');
    expect(HUD_NLH_TURN_CONSUMERS).toContain('holdemCashAdaptationParityIsPriced');
    expect(HUD_NLH_FLOP_CONSUMERS).toContain('holdemCashAdaptationParityIsPriced');

    const store = new OpponentHudStore({
      read: async () => [],
      recent: async () => [],
      upsert: async () => [],
      now: () => T0,
    });
    setOpponentHudStoreForTest(store);
    const two = [
      { user_id: '10000000-0000-4000-8000-000000000001' },
      { user_id: '10000000-0000-4000-8000-000000000002' },
    ];
    // OFF: attaches nothing on flop/turn/river
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          holdemFacingBetIsTwoSidedAndRecencyPriced: 'off',
          holdemCashAdaptationParityIsPriced: 'off',
        },
      },
    });
    expect(
      opponentHudSnapshotField(
        { gameVariant: 'nlh', gameMode: 'cash', stage: 'flop', players: two, bigBlind: 2 },
        two[0].user_id,
        T0
      )
    ).toEqual({});

    // SHADOW on holdemCashAdaptationParityIsPriced: attaches NLH heads-up flop/turn/river
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          holdemCashAdaptationParityIsPriced: 'shadow',
        },
      },
    });
    for (const stage of ['flop', 'turn', 'river']) {
      expect(
        opponentHudSnapshotField(
          { gameVariant: 'nlh', gameMode: 'cash', stage, players: two, bigBlind: 2 },
          two[0].user_id,
          T0
        ).opponentHud?.family
      ).toBe('nlh');
    }
    // Never attaches on tournaments
    expect(
      opponentHudSnapshotField(
        { gameVariant: 'nlh', gameMode: 'tournament', stage: 'flop', players: two, bigBlind: 2 },
        two[0].user_id,
        T0
      )
    ).toEqual({});
  });

  it('N-C10, N-C7, N-M9, N-m6, N-C6: fixes preflop EV callAdd, board trips/quads category, all-in turn realization, board-only straight outs, nut wins[0] shield, all_in amount strip, and baseline GTO 3-bet bluff preservation', () => {
    // N-C10: BB (invested 1) facing BTN open to 3 (toCall = 2, pot = 4.5), 3-betting to 10 -> risk = 9, callAdd = 7 (NOT 9).
    const resZeroFold = holdemPreflopLightThreeBetEv({
      pot: 4.5,
      toCall: 2,
      heroInvested: 1,
      threeBetTo: 10,
      effectiveStack: 100,
      callers: 0,
      inPosition: false,
      handStrength: 0.6,
      hasBlocker: true,
      raiserFoldTo3Bet: 0.0,
      raiserFoldTo3BetOpps: 1000,
      raiserFourBetRate: 0.0,
      raiserFourBetOpps: 1000,
    });
    // With ~0 fold and ~0 4-bet, final pot on call = 4.5 + 9 + 7 = 20.5 (vs buggy 4.5 + 18 = 22.5 -> EV strictly lower).
    expect(resZeroFold.ev).toBeLessThan(0.78 * 0.38 * 22.5 - 9);
    expect(resZeroFold.evidencedLowFoldVeto).toBe(true);

    // N-C7: 9-high air on 7-7-7 (flop) and 7-7-7-7 (turn) MUST NOT qualify as strong / very strong.
    expect(holdemBoardCategory1Based(cards('7s7h7d'))).toBe(4);
    expect(holdemBoardCategory1Based(cards('7s7h7d7c'))).toBe(8);
    const trapHudNC7 = {
      stat: (_uid: string, key: string, fallback?: number | null) => {
        if (key === 'f.fBet.s') return { p: 0.08, n: 120, k: 12 };
        if (key === 'f.rBet.s') return { p: 0.45, n: 120, k: 12 };
        if (key === 'f.fBet.l') return { p: 0.8, n: 120, k: 12 };
        if (key === 'f.rBet.l') return { p: 0.02, n: 120, k: 12 };
        return { p: fallback ?? null, n: 0, k: 12 };
      },
    };
    const mkBoardGs = (boardStr: string, stage: 'flop' | 'turn'): HorseGameStateV2 =>
      ({
        gameVariant: 'nlh',
        gameMode: 'cash',
        stage,
        pot: 20,
        currentBet: 0,
        bigBlind: 2,
        communityCards: cards(boardStr),
        players: [
          { seat: 1, user_id: 'hero', stack: 200, bet: 0, cards: cards('9c8d') },
          { seat: 2, user_id: 'vil', stack: 200, bet: 0 },
        ],
      }) as unknown as HorseGameStateV2;
    const origBet: HorseDecision = { action: 'bet', amount: 12, thinkTime: 0 };
    const onTrips = holdemSmallBetRangeProtectionRule(
      origBet,
      { seat: 1, user_id: 'hero', stack: 200, bet: 0, cards: cards('9c8d') } as SeatPlayer,
      mkBoardGs('7s7h7d', 'flop'),
      {
        mindOn: true,
        inPosition: true,
        rake: 0.05,
        hud: trapHudNC7,
        snapLegal: (amt) => ({ action: 'bet', amount: amt }),
      }
    );
    expect(onTrips.changed).toBeUndefined();
    const onQuads = holdemSmallBetRangeProtectionRule(
      origBet,
      { seat: 1, user_id: 'hero', stack: 200, bet: 0, cards: cards('9c8d') } as SeatPlayer,
      mkBoardGs('7s7h7d7c', 'turn'),
      {
        mindOn: true,
        inPosition: true,
        rake: 0.05,
        hud: trapHudNC7,
        snapLegal: (amt) => ({ action: 'bet', amount: amt }),
      }
    );
    expect(onQuads.changed).toBeUndefined();

    // N-M9 (a): All-in turn call (`sprAfterCall <= 1e-6`) realizes 1.00 immediately.
    const allInTurn = holdemDeepTurnRealization({
      sprAfterCall: 0,
      inPosition: false,
      riverBetCkDelta: 0.3,
      riverRaiseDelta: 0.2,
      drawOuts: 0,
    });
    expect(allInTurn.realization).toBe(1);

    // N-M9 (b): K-2 on 5-6-7-8 gets 0 straight outs (board-only straight), whereas 9-2 gets 4 (hero's 9 completes 6-7-8-9-T).
    expect(holdemTurnDrawOuts(cards('Kd2c'), cards('5s6h7d8c'))).toBe(0);
    expect(holdemTurnDrawOuts(cards('9d2c'), cards('5s6h7d8c'))).toBe(4);

    // N-M9 (c): holdemFacingBetRealized NEVER haircuts nut equity wins[0] or made-nut regions below 1.0.
    const nutRealized = holdemFacingBetRealized([1, 1, 1, 1, 1, 1], 0.72);
    expect(nutRealized[0]).toBe(1);
    expect(nutRealized.every((v) => v === 1)).toBe(true);
    const catcherRealized = holdemFacingBetRealized([0.05, 0.25, 0.6, 0.85, 0.95, 1], 0.72);
    expect(catcherRealized[0]).toBe(0.05);
    expect(catcherRealized[2]).toBeCloseTo(0.6 * 0.72, 6);

    // N-m6: strip stale amount when snapped action is all_in.
    const stripped = applySnappedHoldemBetDecision(
      { action: 'bet', amount: 12, thinkTime: 0 },
      'all_in'
    );
    expect(stripped.action).toBe('all_in');
    expect('amount' in stripped).toBe(false);

    // N-C6: Against an unread opener (`f3bN < 4`), holdemCashAdaptationParityIsPriced preserves baseline V74/V7 blocker 3-bet bluffs;
    // against an evidenced calling station (`f3bN >= 4, f3b = 0.15`), it suppresses them!
    const mkPreflopCtx = (
      parity: { raiserFoldTo3Bet: number | null; raiserFoldTo3BetOpps: number } | undefined
    ): PreflopCtx => ({
      strength: 0.58,
      position: 'late',
      raiserPosition: 'late',
      raises: 1,
      limpers: 0,
      callers: 0,
      oppsLeft: 2,
      toCall: 6,
      currentBet: 6,
      pot: 9,
      bigBlind: 2,
      stack: 200,
      stackBB: 100,
      tightness: 1.0,
      bluffFreq: 0.3,
      aggression: 1.0,
      slowplayFreq: 0.1,
      sizingMultiplier: 1.0,
      isOmaha: false,
      isPotLimit: false,
      riskAdd: 0,
      mode: 'cash',
      format: 'cash',
      holdsAce: true,
      holdsKing: false,
      rand: () => 0.01,
      ...(parity
        ? {
            holdemCashAdaptationParity: {
              lightThreeBet: {
                heroInvested: 0,
                raiserFoldTo3Bet: parity.raiserFoldTo3Bet,
                raiserFoldTo3BetOpps: parity.raiserFoldTo3BetOpps,
                raiserFourBetRate: null,
                raiserFourBetOpps: 0,
                isTightOpener: false,
              },
            },
          }
        : {}),
    });
    const baseline = decidePreflopV7(mkPreflopCtx(undefined));
    const unreadParity = decidePreflopV7(
      mkPreflopCtx({ raiserFoldTo3Bet: null, raiserFoldTo3BetOpps: 0 })
    );
    const stationParity = decidePreflopV7(
      mkPreflopCtx({ raiserFoldTo3Bet: 0.15, raiserFoldTo3BetOpps: 20 })
    );
    expect(baseline.a).toBe('raiseTo');
    expect(unreadParity.a).toBe('raiseTo');
    expect(stationParity.a).not.toBe('raiseTo');
  });
});
