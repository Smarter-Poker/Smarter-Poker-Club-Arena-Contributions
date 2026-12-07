/**
 * NLH TOURNAMENT POSTFLOP PARITY + BURLS TWO-SIDED FACING-BET/RAISE + PKO HONESTY UNBLOCK + WAVE-2 PARITY
 * (option `holdemTournamentPostflopParityIsPriced`, default OFF, read strictly `=== true`; 2026-12-06).
 *
 * Pure deterministic EV + ICM arithmetic:
 *   - ZERO Math.random(), ZERO fastRandom(), ZERO FNV coin flips.
 *   - ZERO Date.now() (all time decay uses deterministic hand/action timestamps).
 *   - ZERO unshown opponent hole cards (public actions and showdown reveals only).
 *   - ZERO identity keys (one rule for every opponent; never checks username/userId/isHorse).
 *   - ZERO opponentHud/ imports (HUD stats injected cleanly by HorseLogic.ts).
 *
 * WHAT IT SOLVES:
 *   1. Two-Sided Tournament Turn & River Facing-Bet / Raise Pricing (with ICM bubble factor + PKO bounty equity):
 *      Cash facing-bet readers exit on `isTournamentMode(gs)` and only turn folds into calls. In tournaments,
 *      value-heavy bettors (e.g., 15% river air / 7% turn air / 0% bluff raises) punished calls while over-bluffers
 *      went uncalled. `priceHoldemTourneyFacingBetTwoSided` prices BOTH sides (`call -> fold` vs honest bettors &
 *      value-heavy raisers, AND `fold -> call` vs evidenced bluffers) with ICM loss weighting and PKO knockout equity.
 *   2. Deterministic Recency-Weighted & Lifetime Opponent Reads (Zero 72h Amnesia):
 *      Blends recent decayed counters (12h deterministic timestamp half-life + z^2 regime-shift acceleration) with
 *      lifetime HUD / long-window counts so reads adapt rapidly to shifts and never suffer 72-hour cold-start amnesia.
 *   3. PKO / Bounty Style Unblock:
 *      Replaces the blanket `!styleBountyContext(trustedTournament)` stand-downs (which disabled style exploits and
 *      big-bet honesty on 59% of all person-present tournament hands) with bounty-adjusted thresholds.
 *   4. Wave-2 Parity in NLH Tournaments:
 *      - Sizing fold elasticity (`holdemTourneySizingFoldElasticity`): separates small (<=0.70 pot) and big (>0.70 pot)
 *        opponent fold curves inside tournament first-bet & bluff pricing.
 *      - Small-bet range protection (`holdemTourneySmallBetRangeProtection`): upsizes exposed weak small bets (<0.40 pot)
 *        and protects 0.33-pot strong traps against aggressive small-bet raisers (with ICM loss weighting).
 *      - Seat-relative IP/OOP aggression (`holdemTourneySeatRelativeAdjustment`): discounts OOP realization and barrel
 *        aggression against aggressive in-position opponents (`actsAfterPostflop`).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import {
  HOLDEM_FACING_BET_TOP_REGIONS,
  holdemFacingBetOwnShares,
  holdemFacingBetRegionWins,
  holdemFacingBetTopShare,
  type HoldemFacingBetLine,
  type HoldemFacingBetPot,
  type HoldemFacingBetRegions,
} from './HorseHoldemFacingBetPeoplePrior.js';
import { realizationFactor } from './GtoFacingDefenseV32.js';

// ── Constants ────────────────────────────────────────────────────────────────────────────────────────

/** Deterministic elapsed-time half-life for recent tournament reads (12 hours; strictly timestamp-derived). */
export const HOLDEM_TOURNEY_RECENCY_HALF_LIFE_MS = 12 * 3_600_000;
export const HOLDEM_TOURNEY_RECENCY_MIN_RECENT = 3;
export const HOLDEM_TOURNEY_RECENCY_PRIOR_N = 12;
export const HOLDEM_TOURNEY_RECENCY_MAX_BASE_WEIGHT = 0.55;
export const HOLDEM_TOURNEY_RECENCY_SHIFT_Z2_HALF = 4;

/** Two-sided facing-bet / raise constants (anchored to equilibrium and people priors). */
export const HOLDEM_TOURNEY_HONESTY_PRIOR_BET = 8;
export const HOLDEM_TOURNEY_HONESTY_PRIOR_RAISE = 6;
export const HOLDEM_TOURNEY_RAISE_BLUFF_RATIO = 0.42;
export const HOLDEM_TOURNEY_BLUFF_CATCH_VALUE_CEILING = 0.45;
export const HOLDEM_TOURNEY_MIN_HONESTY_SHOWN = 3;
export const HOLDEM_TOURNEY_MIN_BLUFFER_SHOWN = 4;
/** In OpponentHudProfile, `sd.strong.*` / `vs.*` count straight+ (`STRONG_MIN = 4`), whose NLH baseline is ~0.22 (N-C2). */
export const HOLDEM_TOURNEY_HUD_STRAIGHT_PLUS_BASE = 0.22;
export const HOLDEM_TOURNEY_HUD_STRAIGHT_PLUS_PRIOR_K = 14;

/** Sizing fold elasticity constants (NLH tournament parity with HorseOmahaSizingElasticity). */
export const HOLDEM_TOURNEY_ELASTICITY_PRIOR_K = 20;
export const HOLDEM_TOURNEY_ELASTICITY_SMALL_FRAC = 0.45;
export const HOLDEM_TOURNEY_ELASTICITY_BIG_FRAC = 0.95;
export const HOLDEM_TOURNEY_ELASTICITY_MIN_MULT = 0.45;
export const HOLDEM_TOURNEY_ELASTICITY_MAX_MULT = 1.65;

export const HOLDEM_TOURNEY_ELASTICITY_BASE_FOLD: Readonly<
  Record<'flop' | 'turn' | 'river', Readonly<{ small: number; big: number }>>
> = Object.freeze({
  flop: Object.freeze({ small: 0.31, big: 0.47 }),
  turn: Object.freeze({ small: 0.34, big: 0.49 }),
  river: Object.freeze({ small: 0.33, big: 0.49 }),
});

/** Small-bet range protection constants (NLH tournament parity with HorseOmahaSmallBetRangeProtection). */
export type HoldemTourneySmallBetBand = 's' | 'm' | 'l';

const SMALL_BET_PRIOR_K = 20;
const SMALL_BET_EQ_FOLD: Readonly<Record<HoldemTourneySmallBetBand, number>> = Object.freeze({
  s: 0.28,
  m: 0.38,
  l: 0.49,
});
const SMALL_BET_EQ_RAISE: Readonly<Record<HoldemTourneySmallBetBand, number>> = Object.freeze({
  s: 0.11,
  m: 0.08,
  l: 0.05,
});

/** Seat-relative IP aggressor constants (NLH tournament parity with HorseOmahaSeatRelativeAggression). */
export const HOLDEM_TOURNEY_SEAT_REL_PRIOR_3BET = 0.085;
export const HOLDEM_TOURNEY_SEAT_REL_PRIOR_FLOP_STAB = 0.44;
export const HOLDEM_TOURNEY_SEAT_REL_PRIOR_FLOP_RAISE = 0.12;
export const HOLDEM_TOURNEY_SEAT_REL_MAX_REALIZATION_DROP = 0.08;
export const HOLDEM_TOURNEY_SEAT_REL_MAX_AGGRO_TRIM = 0.25;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);
const round2 = (x: number): number => Math.round(x * 100) / 100;

// ── 1. Deterministic Recency-Weighted & Lifetime Opponent Read Blending ──────────────────────────────

export interface HoldemTourneyRateCount {
  readonly hits: number;
  readonly opps: number;
  /** Optional recorded timestamp (ms) of the last observation; never Date.now(). */
  readonly lastAtMs?: number | null;
}

export interface HoldemTourneyRecencyBlendResult {
  readonly hits: number;
  readonly opps: number;
  readonly rate: number | null;
  readonly alpha: number;
  readonly z2: number;
  readonly source: 'none' | 'recent' | 'lifetime' | 'blended';
}

/** Deterministic elapsed-time half-life decay factor for a non-negative ms gap (1 when timestamps absent). */
export function holdemTourneyFastTimeDecay(elapsedMs: number): number {
  if (!fin(elapsedMs) || !(elapsedMs > 0)) return 1;
  return Math.pow(0.5, elapsedMs / HOLDEM_TOURNEY_RECENCY_HALF_LIFE_MS);
}

/**
 * Blend recent (decayed) and lifetime (HUD / long-window) public action counts deterministically.
 * - Zero 72h amnesia: if recent is absent/empty, falls back cleanly to lifetime.
 * - Regime-shift aware: accelerates weight toward recent when z^2 divergence between recent and older
 *   play is statistically elevated (`z^2 >= 4`).
 * - Pure arithmetic: zero Date.now(), zero RNG, zero identity keys.
 */
export function holdemTourneyRecencyBlendCount(input: {
  readonly recent?: HoldemTourneyRateCount | null;
  readonly lifetime?: HoldemTourneyRateCount | null;
  readonly decisionTimeMs?: number | null;
}): HoldemTourneyRecencyBlendResult {
  const rawRecentN =
    input.recent && fin(input.recent.opps) && input.recent.opps > 0 ? input.recent.opps : 0;
  const rawRecentH =
    rawRecentN > 0 && input.recent && fin(input.recent.hits)
      ? clamp(input.recent.hits, 0, rawRecentN)
      : 0;
  let timeDecay = 1;
  if (
    rawRecentN > 0 &&
    fin(input.decisionTimeMs) &&
    fin(input.recent?.lastAtMs) &&
    input.decisionTimeMs! > input.recent!.lastAtMs!
  ) {
    timeDecay = holdemTourneyFastTimeDecay(input.decisionTimeMs! - input.recent!.lastAtMs!);
  }
  const fastN = rawRecentN * timeDecay;
  const fastH = rawRecentH * timeDecay;

  const lifeN =
    input.lifetime && fin(input.lifetime.opps) && input.lifetime.opps > 0 ? input.lifetime.opps : 0;
  const lifeH =
    lifeN > 0 && input.lifetime && fin(input.lifetime.hits)
      ? clamp(input.lifetime.hits, 0, lifeN)
      : 0;

  if (!(fastN > 0) && !(lifeN > 0)) {
    return { hits: 0, opps: 0, rate: null, alpha: 0, z2: 0, source: 'none' };
  }
  if (!(fastN > 0)) {
    return { hits: lifeH, opps: lifeN, rate: lifeH / lifeN, alpha: 0, z2: 0, source: 'lifetime' };
  }
  if (!(lifeN > 0)) {
    return { hits: fastH, opps: fastN, rate: fastH / fastN, alpha: 1, z2: 0, source: 'recent' };
  }

  // If lifetime is strictly larger than recent, treat lifetime as full = old + recent; else combine independently.
  const nested = lifeN >= fastN + 1e-6;
  const fullN = nested ? lifeN : lifeN + fastN;
  const fullH = nested ? lifeH : lifeH + fastH;
  const oldN = Math.max(0, fullN - fastN);
  const oldH = nested ? clamp(fullH - fastH, 0, oldN) : lifeH;

  if (fastN < HOLDEM_TOURNEY_RECENCY_MIN_RECENT || oldN < HOLDEM_TOURNEY_RECENCY_MIN_RECENT) {
    const p = fullH / fullN;
    return { hits: fullH, opps: fullN, rate: p, alpha: 0, z2: 0, source: 'blended' };
  }

  const pFull = clamp01(fullH / fullN);
  const pFast = clamp01(fastH / fastN);
  const pOld = clamp01(oldH / oldN);
  const pPool = (fullH + 1) / (fullN + 2);
  const se2 = pPool * (1 - pPool) * (1 / fastN + 1 / oldN);
  const diff = pFast - pOld;
  const z2 = se2 > 1e-12 ? (diff * diff) / se2 : 0;

  const wBase = Math.min(
    HOLDEM_TOURNEY_RECENCY_MAX_BASE_WEIGHT,
    fastN / (fastN + HOLDEM_TOURNEY_RECENCY_PRIOR_N)
  );
  const wShift = z2 > 1 ? z2 / (z2 + HOLDEM_TOURNEY_RECENCY_SHIFT_Z2_HALF) : 0;
  const alpha = clamp01(Math.max(wBase, wShift));
  const pEff = clamp01(alpha * pFast + (1 - alpha) * pFull);
  const nEff = Math.max(fastN, alpha * fastN + (1 - alpha) * fullN);
  return {
    hits: clamp(nEff * pEff, 0, nEff),
    opps: nEff,
    rate: pEff,
    alpha,
    z2,
    source: 'blended',
  };
}

// ── 2. Two-Sided Tournament Turn / River Facing-Bet & Raise Pricing ─────────────────────────────────

export interface HoldemTourneyHudStraightPlus {
  /** Total showdowns observed for this street/action bucket (`sd.strong.*` / `vs.*` denominator). */
  readonly opps: number;
  /** Straight+ (`STRONG_MIN = 4`) hits observed (`sd.strong.*` / `vs.*` numerator; NLH baseline ~0.22). */
  readonly hits: number;
  /** Optional raise-specific straight+ showdown denominator. */
  readonly raiseOpps?: number;
  /** Optional raise-specific straight+ hits. */
  readonly raiseHits?: number;
}

export interface HoldemTourneyVillainHonesty {
  /** Hold'em shown bets (turn/river big or general bets) & Hold'em strong-value count (baseline ~0.75). */
  readonly shownCount: number;
  readonly valueCount: number;
  /** Optional Hold'em shown raises & strong-value raise count (when available separately). */
  readonly raiseShownCount?: number;
  readonly raiseValueCount?: number;
  /** Optional Hold'em shown river-specific bets & strong-value count. */
  readonly riverShownCount?: number;
  readonly riverValueCount?: number;
  /**
   * Optional OpponentHud `STRONG_MIN = 4` (straight+) showdown counts (NLH baseline ~0.22), kept strictly
   * separate from Hold'em strong-value `shownCount/valueCount` (N-C2) so a 0.22 straight+ rate is mapped via
   * excess over 0.22 rather than plugged directly into 0.70-0.85 `effTop`!
   */
  readonly hudStraightPlus?: HoldemTourneyHudStraightPlus | null;
}

/**
 * Map OpponentHud `STRONG_MIN = 4` (straight+, NLH baseline ~0.22) showdown counts into a prior shift on
 * `baseTop` strictly via excess over 0.22 (N-C2, matching `HorseHoldemFacingBetTwoSided.ts:461-499`).
 * At the normal 0.22 NLH straight+ baseline, `effTop === baseTop` (zero unit-inversion distortion).
 */
export function holdemTourneyHudStraightPlusShift(
  hud: HoldemTourneyHudStraightPlus | null | undefined,
  isRaise: boolean,
  baseTop: number
): {
  readonly effTop: number;
  readonly pseudoN: number;
  readonly shrunkStraightPlus: number;
  readonly valueHeavy: boolean;
  readonly looseBluffer: boolean;
} {
  const base = HOLDEM_TOURNEY_HUD_STRAIGHT_PLUS_BASE;
  const k = HOLDEM_TOURNEY_HUD_STRAIGHT_PLUS_PRIOR_K;
  if (!hud) {
    return {
      effTop: baseTop,
      pseudoN: 0,
      shrunkStraightPlus: base,
      valueHeavy: false,
      looseBluffer: false,
    };
  }
  const useRaise = isRaise && fin(hud.raiseOpps) && hud.raiseOpps! >= 4;
  const opps = useRaise ? hud.raiseOpps! : fin(hud.opps) && hud.opps > 0 ? hud.opps : 0;
  const rawHits = useRaise ? (hud.raiseHits ?? 0) : hud.hits;
  if (!(opps >= 4)) {
    return {
      effTop: baseTop,
      pseudoN: 0,
      shrunkStraightPlus: base,
      valueHeavy: false,
      looseBluffer: false,
    };
  }
  const hits = clamp(fin(rawHits) ? rawHits : 0, 0, opps);
  const shrunk = (hits + k * base) / (opps + k);
  const notTop0 = clamp(1 - baseTop, 0.04, 0.75);
  let notTop1 = notTop0;
  let valueHeavy = false;
  let looseBluffer = false;
  if (shrunk > base + 0.02) {
    // High straight+ share (> 0.24): tight/value-heavy opponent -> shrink non-value share cleanly.
    const highScore = clamp((shrunk - base) / 0.34, 0, 1);
    notTop1 = clamp(notTop0 * (1 - 0.65 * highScore), 0.03, notTop0);
    valueHeavy = shrunk >= 0.29;
  } else if (shrunk < base - 0.02) {
    // Low straight+ share (< 0.20): looser/bluff-heavier opponent -> modestly increase non-value share.
    const lowScore = clamp((base - shrunk) / 0.18, 0, 1);
    notTop1 = clamp(notTop0 + 0.16 * lowScore, notTop0, 0.72);
    looseBluffer = shrunk <= 0.14;
  }
  return {
    effTop: clamp(1 - notTop1, 0.08, 0.97),
    pseudoN: clamp(opps * 0.5, 0, 14),
    shrunkStraightPlus: shrunk,
    valueHeavy,
    looseBluffer,
  };
}

const RANK_VAL_TOURNEY: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

/** Detect TPTK (top pair with >= T kicker) or overpair for turn single-pair `eqVsVal` differentiation (N-M5). */
function isHeroTptkOrOverpair(hero: readonly Card[], board: readonly Card[]): boolean {
  if (hero.length !== 2 || board.length < 3) return false;
  const h0 = RANK_VAL_TOURNEY[hero[0]!.rank] ?? 0;
  const h1 = RANK_VAL_TOURNEY[hero[1]!.rank] ?? 0;
  if (!(h0 > 0) || !(h1 > 0)) return false;
  let maxBoard = 0;
  for (const c of board) {
    const v = RANK_VAL_TOURNEY[c.rank] ?? 0;
    if (v > maxBoard) maxBoard = v;
  }
  if (!(maxBoard > 0)) return false;
  // Overpair
  if (h0 === h1 && h0 > maxBoard) return true;
  // Top pair with good kicker (T/J/Q/K/A)
  if (h0 === maxBoard && h1 >= 10) return true;
  if (h1 === maxBoard && h0 >= 10) return true;
  return false;
}

/**
 * Exact 0-based board rank-multiplicity category (matching `HorseLogic.ts` `Math.max(0, cat - 1)`):
 * 0=HC, 1=1P, 2=2P, 3=Trips, 6=FH, 7=Quads (N-C7: prevents air on board trips/quads from qualifying as `isStrong`).
 */
export function holdemBoardCategory0Based(board: readonly Card[]): number {
  const rankCounts = new Map<string, number>();
  for (const c of board) rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
  let maxMult = 0;
  let pairs = 0;
  for (const cnt of rankCounts.values()) {
    if (cnt > maxMult) maxMult = cnt;
    if (cnt === 2) pairs++;
  }
  if (maxMult >= 4) return 7;
  if (maxMult === 3 && pairs >= 1) return 6;
  if (maxMult === 3) return 3;
  if (pairs >= 2) return 2;
  if (maxMult === 2) return 1;
  return 0;
}

/** Strip stale `amount` whenever a snapped decision transitions to `'all_in'` (N-m6). */
export function applySnappedTourneyBetDecision(
  base: HorseDecision,
  snappedAction: string,
  snappedAmount?: number
): HorseDecision {
  if (snappedAction === 'all_in') {
    const out: HorseDecision = { ...base, action: 'all_in' };
    delete out.amount;
    return out;
  }
  return {
    ...base,
    action: snappedAction as HorseDecision['action'],
    ...(snappedAmount !== undefined ? { amount: snappedAmount } : {}),
  };
}

export interface HoldemTourneyFacingBetInput {
  readonly street: 'turn' | 'river';
  /** Current brain decision action ('call' | 'fold'). Raises are never modified. */
  readonly action: 'call' | 'fold';
  readonly hero: readonly Card[];
  readonly board: readonly Card[];
  readonly potBeforeBet: number;
  /** Winnable chips already in the pot (capped at hero's matchable contribution). */
  readonly winnable: number;
  readonly toCall: number;
  /** Optional villain bet size as fraction of `potBeforeBet` (`villainIn / potBeforeBet`), separate from hero's capped `toCall` (N-M5). */
  readonly betPotFrac?: number;
  /** Optional flag indicating an all-in turn call (`toCall >= heroStack` or villain all-in) so realization is 1.00 (N-M5). */
  readonly isAllInCall?: boolean;
  /** Optional hint differentiating TPTK/overpair from weak single pairs in turn `eqVsVal` (N-M5; auto-detected from cards when omitted). */
  readonly isTopPairGoodKickerOrOverpair?: boolean;
  readonly isRaise: boolean;
  readonly line: HoldemFacingBetLine;
  readonly potType: HoldemFacingBetPot;
  /** Effective ICM bubble factor (>= 1; PKO-weighted when PKO). */
  readonly bubbleFactor: number;
  /** Exact PKO/bounty chip overlay when hero covers an all-in bettor (0 otherwise). */
  readonly bountyChipOverlay: number;
  /** Already-computed brain equity from decidePostflop (0..1). */
  readonly brainEquity: number;
  /** Hand category (0=high, 1=pair, 2=two-pair, 3=trips/set, 4+=straight+). */
  readonly handCategory: number;
  /** True on turn when hero holds >= 8 clean draw outs (flush/OESD/combo). */
  readonly hasStrongDraw: boolean;
  readonly inPosition: boolean;
  /** Optional 6-region shown river bet record for this opponent. */
  readonly ownRiverRegionRecord?: readonly number[] | null;
  /** Recency-blended & lifetime-backed shown honesty evidence for the bettor/raiser. */
  readonly villainHonesty?: HoldemTourneyVillainHonesty | null;
}

export interface HoldemTourneyFacingBetVerdict {
  readonly action: 'call' | 'fold';
  readonly changed: boolean;
  readonly direction: 'none' | 'call_to_fold' | 'fold_to_call';
  readonly equity: number;
  readonly requiredEquity: number;
  readonly evCall: number;
  readonly error: number;
  readonly valueShare: number;
  readonly bubbleFactor: number;
  readonly reason: string;
}

function shiftRegionShares(
  base: HoldemFacingBetRegions,
  targetTopShare: number
): HoldemFacingBetRegions {
  const topN = HOLDEM_FACING_BET_TOP_REGIONS;
  const rLen = base.length;
  const tTarget = clamp(targetTopShare, 0.05, 0.98);
  const restTarget = 1 - tTarget;
  let baseTop = 0;
  let baseRest = 0;
  for (let i = 0; i < rLen; i++) {
    const v = Math.max(0, base[i] ?? 0);
    if (i < topN) baseTop += v;
    else baseRest += v;
  }
  const out = new Array<number>(rLen).fill(0);
  for (let i = 0; i < topN; i++) {
    out[i] = baseTop > 1e-9 ? (tTarget * Math.max(0, base[i] ?? 0)) / baseTop : tTarget / topN;
  }
  const restCount = Math.max(1, rLen - topN);
  for (let i = topN; i < rLen; i++) {
    out[i] =
      baseRest > 1e-9
        ? (restTarget * Math.max(0, base[i] ?? 0)) / baseRest
        : restTarget / restCount;
  }
  return out;
}

/**
 * Two-sided tournament turn/river facing-bet & raise price with ICM bubble factor and PKO bounty equity.
 * - River: exact 990-combo `holdemFacingBetRegionWins` against bettor's recency-blended & raise-adjusted
 *   6-region distribution (own shown record -> people prior -> equilibrium).
 * - Turn: pure O(1) arithmetic on already-computed `brainEquity` adjusted by bettor's shown honesty & raise prior.
 */
export function priceHoldemTourneyFacingBetTwoSided(
  input: HoldemTourneyFacingBetInput
): HoldemTourneyFacingBetVerdict | null {
  if (
    !fin(input.winnable) ||
    !(input.winnable > 0) ||
    !fin(input.toCall) ||
    !(input.toCall > 0) ||
    !fin(input.potBeforeBet) ||
    !(input.potBeforeBet > 0)
  ) {
    return null;
  }
  const bf = fin(input.bubbleFactor) && input.bubbleFactor >= 1 ? input.bubbleFactor : 1;
  const bountyOverlay =
    fin(input.bountyChipOverlay) && input.bountyChipOverlay > 0 ? input.bountyChipOverlay : 0;
  const winPot = input.winnable + bountyOverlay;
  const denom = winPot + bf * input.toCall;
  if (!(denom > 0)) return null;
  const requiredEquity = (bf * input.toCall) / denom;
  // N-M5: use villain's actual bet-to-pot fraction (`betPotFrac`) for bucket lookup when supplied,
  // separate from hero's stack-capped `toCall`.
  const rawRatio =
    fin(input.betPotFrac) && input.betPotFrac > 0
      ? input.betPotFrac
      : input.toCall / input.potBeforeBet;
  const ratio = clamp(rawRatio, 0.05, 5);

  const hon = input.villainHonesty ?? null;

  if (input.street === 'river') {
    const regionWins = holdemFacingBetRegionWins(input.hero, input.board);
    if (!regionWins) return null;
    const wins = regionWins.wins;
    const ownShares = holdemFacingBetOwnShares(
      ratio,
      input.line,
      input.potType,
      input.ownRiverRegionRecord
    );
    const baseTop = holdemFacingBetTopShare(ownShares.share);
    // Raises on the river carry substantially fewer bluffs than opening first bets.
    const baselineBluff = clamp(1 - baseTop, 0.04, 0.75);
    const actionBaseTop = input.isRaise
      ? clamp(1 - baselineBluff * HOLDEM_TOURNEY_RAISE_BLUFF_RATIO, baseTop, 0.94)
      : baseTop;

    // Incorporate opponent's recency-blended shown honesty (river-specific > raise-specific > pooled big-bet).
    let shownN = 0;
    let shownV = 0;
    if (hon) {
      if (
        input.isRaise &&
        fin(hon.raiseShownCount) &&
        hon.raiseShownCount! >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN
      ) {
        shownN = hon.raiseShownCount!;
        shownV = clamp(hon.raiseValueCount ?? 0, 0, shownN);
      } else if (
        fin(hon.riverShownCount) &&
        hon.riverShownCount! >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN
      ) {
        shownN = hon.riverShownCount!;
        shownV = clamp(hon.riverValueCount ?? 0, 0, shownN);
      } else if (fin(hon.shownCount) && hon.shownCount >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN) {
        shownN = hon.shownCount;
        shownV = clamp(hon.valueCount, 0, shownN);
      }
    }

    // N-C2: map OpponentHud STRONG_MIN=4 (straight+, NLH baseline ~0.22) strictly via excess over 0.22
    // BEFORE shrinking Hold'em strong-value counts (baseline ~0.75) onto the prior.
    const hudShift = holdemTourneyHudStraightPlusShift(
      hon?.hudStraightPlus,
      input.isRaise,
      actionBaseTop
    );
    const priorTop = hudShift.effTop;

    const kHon = input.isRaise
      ? HOLDEM_TOURNEY_HONESTY_PRIOR_RAISE
      : HOLDEM_TOURNEY_HONESTY_PRIOR_BET;
    let effTop = priorTop;
    let effN = ownShares.n + hudShift.pseudoN;
    if (shownN >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN) {
      effTop = clamp((shownV + kHon * priorTop) / (shownN + kHon), 0.08, 0.97);
      effN += shownN;
    }
    const share = shiftRegionShares(ownShares.share, effTop);

    let equity = 0;
    let topEq = 0;
    for (let i = 0; i < share.length; i++) {
      const part = (share[i] as number) * (wins[i] as number);
      equity += part;
      if (i < HOLDEM_FACING_BET_TOP_REGIONS) topEq += part;
    }
    const top = holdemFacingBetTopShare(share);
    const q = clamp01(1 - top);
    const winsTop = top > 1e-9 ? topEq / top : 0;
    const winsRest = q > 1e-9 ? (equity - topEq) / q : winsTop;
    const se = Math.sqrt((q * (1 - q)) / Math.max(1, effN));
    const error = Math.abs(winsRest - winsTop) * se * denom;
    const evCall = equity * winPot - bf * (1 - equity) * input.toCall;

    const hasHonestEvidence =
      input.isRaise ||
      (shownN >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN && effTop > baseTop + 0.04) ||
      (hudShift.valueHeavy && effTop > baseTop + 0.04) ||
      (ownShares.shown >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN && baseTop > 0.72) ||
      bf > 1.15;
    const isBluffCatcher = winsTop < HOLDEM_TOURNEY_BLUFF_CATCH_VALUE_CEILING;

    if (input.action === 'call' && isBluffCatcher && hasHonestEvidence && evCall < -error) {
      return {
        action: 'fold',
        changed: true,
        direction: 'call_to_fold',
        equity,
        requiredEquity,
        evCall,
        error,
        valueShare: top,
        bubbleFactor: bf,
        reason: input.isRaise ? 'tourney_river_raise_honest_fold' : 'tourney_river_bet_honest_fold',
      };
    }

    const callMargin = input.isRaise ? error * 1.25 : error;
    const hasBlufferEvidence =
      !input.isRaise ||
      (shownN >= HOLDEM_TOURNEY_MIN_BLUFFER_SHOWN && effTop < actionBaseTop - 0.08) ||
      (hudShift.looseBluffer && effTop < actionBaseTop - 0.08);
    if (input.action === 'fold' && hasBlufferEvidence && evCall > callMargin) {
      return {
        action: 'call',
        changed: true,
        direction: 'fold_to_call',
        equity,
        requiredEquity,
        evCall,
        error,
        valueShare: top,
        bubbleFactor: bf,
        reason: input.isRaise
          ? 'tourney_river_raise_bluffer_call'
          : 'tourney_river_bet_bluffer_call',
      };
    }

    return {
      action: input.action,
      changed: false,
      direction: 'none',
      equity,
      requiredEquity,
      evCall,
      error,
      valueShare: top,
      bubbleFactor: bf,
      reason: 'tourney_river_unchanged',
    };
  }

  // ── Turn (pure O(1) arithmetic on already-computed brainEquity; zero extra MC) ──
  const brainEq = clamp01(fin(input.brainEquity) ? input.brainEquity : 0.5);
  const eqBluff = ratio / (1 + 2 * ratio);
  const baseBluff = input.isRaise
    ? clamp(eqBluff * HOLDEM_TOURNEY_RAISE_BLUFF_RATIO, 0.05, 0.22)
    : clamp(eqBluff * 1.1, 0.14, 0.42);

  let shownN = 0;
  let shownV = 0;
  if (hon) {
    if (
      input.isRaise &&
      fin(hon.raiseShownCount) &&
      hon.raiseShownCount! >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN
    ) {
      shownN = hon.raiseShownCount!;
      shownV = clamp(hon.raiseValueCount ?? 0, 0, shownN);
    } else if (fin(hon.shownCount) && hon.shownCount >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN) {
      shownN = hon.shownCount;
      shownV = clamp(hon.valueCount, 0, shownN);
    }
  }
  // N-C2: map HUD STRONG_MIN=4 (straight+, baseline 0.22) strictly via excess over 0.22 onto turn bluff prior.
  const turnHudShift = holdemTourneyHudStraightPlusShift(
    hon?.hudStraightPlus,
    input.isRaise,
    1 - baseBluff
  );
  const hudBaseBluff = clamp(1 - turnHudShift.effTop, 0.03, 0.78);
  const kHon = input.isRaise
    ? HOLDEM_TOURNEY_HONESTY_PRIOR_RAISE
    : HOLDEM_TOURNEY_HONESTY_PRIOR_BET;
  const airCount = Math.max(0, shownN - shownV);
  const pBluff =
    shownN >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN
      ? clamp((airCount + kHon * hudBaseBluff) / (shownN + kHon), 0.03, 0.78)
      : hudBaseBluff;
  const effN = shownN + turnHudShift.pseudoN + kHon;
  const seBluff = Math.sqrt((pBluff * (1 - pBluff)) / Math.max(1, effN));
  const valueShare = 1 - pBluff;
  // N-M5: all-in turn calls realize 1.00 equity with zero river fold/bluff drag.
  const real =
    input.isAllInCall === true ? 1 : input.hasStrongDraw ? 0.95 : input.inPosition ? 0.92 : 0.82;

  // Side A: Fold marginal bluff-catchers facing honest turn bets or value-heavy turn raises.
  const isTurnBluffCatcher = input.handCategory <= 2 && !input.hasStrongDraw;
  const turnHonestEvidence =
    input.isRaise ||
    (shownN >= HOLDEM_TOURNEY_MIN_HONESTY_SHOWN && pBluff < baseBluff - 0.05) ||
    (turnHudShift.valueHeavy && pBluff < baseBluff - 0.05) ||
    bf > 1.25;
  if (input.action === 'call' && isTurnBluffCatcher && turnHonestEvidence) {
    // N-M5: differentiate high-card air (0.08), weak/medium single pair (0.14), TPTK/overpair (0.25), and two pair (0.28).
    const isTptkOrOverpair =
      input.handCategory === 1 &&
      (input.isTopPairGoodKickerOrOverpair === true ||
        (input.isTopPairGoodKickerOrOverpair === undefined &&
          isHeroTptkOrOverpair(input.hero, input.board)));
    const eqVsVal =
      input.handCategory <= 0
        ? 0.08
        : input.handCategory === 1
          ? isTptkOrOverpair
            ? 0.25
            : 0.14
          : 0.28;
    const eqVsAir = 0.84;
    const adjEq = Math.min(brainEq, pBluff * eqVsAir + (1 - pBluff) * eqVsVal);
    const realEq = clamp01(adjEq * real);
    const evCall = realEq * winPot - bf * (1 - realEq) * input.toCall;
    const error = Math.abs(eqVsAir - eqVsVal) * seBluff * real * denom;
    if (evCall < -error) {
      return {
        action: 'fold',
        changed: true,
        direction: 'call_to_fold',
        equity: realEq,
        requiredEquity,
        evCall,
        error,
        valueShare,
        bubbleFactor: bf,
        reason: input.isRaise ? 'tourney_turn_raise_honest_fold' : 'tourney_turn_bet_honest_fold',
      };
    }
    return {
      action: 'call',
      changed: false,
      direction: 'none',
      equity: realEq,
      requiredEquity,
      evCall,
      error,
      valueShare,
      bubbleFactor: bf,
      reason: 'tourney_turn_call_stands',
    };
  }

  // Side B: Call turn bets against evidenced over-bluffers (never turn folds vs raises without strong bluff evidence).
  const turnBlufferEvidence =
    (shownN >= HOLDEM_TOURNEY_MIN_BLUFFER_SHOWN || turnHudShift.looseBluffer) &&
    pBluff > baseBluff + (input.isRaise ? 0.12 : 0.07);
  if (input.action === 'fold' && turnBlufferEvidence) {
    const excessAir = pBluff - baseBluff;
    const eqVsAir = 0.84;
    const adjEq = clamp(brainEq + excessAir * Math.max(0, eqVsAir - brainEq), 0, 0.95);
    const realEq = clamp01(adjEq * real);
    const evCall = realEq * winPot - bf * (1 - realEq) * input.toCall;
    const error = Math.abs(eqVsAir - brainEq) * seBluff * real * denom;
    if (evCall > error) {
      return {
        action: 'call',
        changed: true,
        direction: 'fold_to_call',
        equity: realEq,
        requiredEquity,
        evCall,
        error,
        valueShare,
        bubbleFactor: bf,
        reason: input.isRaise ? 'tourney_turn_raise_bluffer_call' : 'tourney_turn_bet_bluffer_call',
      };
    }
  }

  const realEqBase = clamp01(brainEq * real);
  return {
    action: input.action,
    changed: false,
    direction: 'none',
    equity: realEqBase,
    requiredEquity,
    evCall: realEqBase * winPot - bf * (1 - realEqBase) * input.toCall,
    error: 0,
    valueShare,
    bubbleFactor: bf,
    reason: 'tourney_turn_unchanged',
  };
}

// ── 3. PKO / Bounty Style Unblock Adjustments ────────────────────────────────────────────────────────

/**
 * Replaces the blanket `!styleBountyContext` stand-down for bluff-widening style reads (`styleTightPlayerExploit`,
 * `styleFoldBluff`). Instead of disabling the read on 59% of all tournament hands, smoothly discounts the
 * bluff multiplier only when hero is covered by a bounty hunter (whose wider calling frequency reduces fold equity).
 */
export function holdemTourneyBountyBluffDiscount(
  bountyFactor: number,
  heroCoveredByVillain: boolean
): number {
  const bf = clamp01(fin(bountyFactor) ? bountyFactor : 0);
  if (!(bf > 0) || !heroCoveredByVillain) return 1;
  return clamp(1 - 0.35 * bf, 0.65, 1);
}

// ── 4. Wave-2 Parity: Sizing Fold Elasticity ─────────────────────────────────────────────────────────

export interface HoldemTourneyFoldBucketRecord {
  readonly folds: number;
  readonly opps: number;
}

export interface HoldemTourneyElasticityResult {
  readonly multiplier: number;
  readonly nEff: number;
  readonly mSmall: number;
  readonly mBig: number;
  readonly mPooled: number;
  readonly relativeTilt: number;
  readonly hasRecord: boolean;
}

function elasticityBucketMult(
  rec: HoldemTourneyFoldBucketRecord | null | undefined,
  baseRate: number,
  k: number
): { mult: number; n: number } {
  if (!rec || !fin(rec.opps) || !(rec.opps > 0)) return { mult: 1, n: 0 };
  const n = rec.opps;
  const f = clamp(fin(rec.folds) ? rec.folds : 0, 0, n);
  const g = clamp(baseRate, 0.05, 0.9);
  const shrunk = (f + k * g) / (n + k);
  return {
    mult: clamp(shrunk / g, HOLDEM_TOURNEY_ELASTICITY_MIN_MULT, HOLDEM_TOURNEY_ELASTICITY_MAX_MULT),
    n,
  };
}

/**
 * Per-opponent bet-sizing fold elasticity for NLH tournaments (parity with HorseOmahaSizingElasticity).
 * Shrinks small-bet (<= 0.70 pot) and big-bet (> 0.70 pot) opponent fold records independently toward
 * tournament MDF priors (`k = 20`), returning `relativeTilt` (zero double-counting when baseline already
 * carries pooled fold rate) and `multiplier`. Unread -> exact identity (`1`).
 */
export function holdemTourneySizingFoldElasticity(params: {
  readonly street: 'flop' | 'turn' | 'river';
  readonly potFrac: number;
  readonly foldSmall: HoldemTourneyFoldBucketRecord | null | undefined;
  readonly foldBig: HoldemTourneyFoldBucketRecord | null | undefined;
  readonly smallPrior?: number;
  readonly bigPrior?: number;
  readonly k?: number;
}): HoldemTourneyElasticityResult {
  const base = HOLDEM_TOURNEY_ELASTICITY_BASE_FOLD[params.street];
  const k = fin(params.k) && params.k > 0 ? params.k : HOLDEM_TOURNEY_ELASTICITY_PRIOR_K;
  const sm = elasticityBucketMult(params.foldSmall, params.smallPrior ?? base.small, k);
  const bg = elasticityBucketMult(params.foldBig, params.bigPrior ?? base.big, k);
  if (!(sm.n > 0) && !(bg.n > 0)) {
    return {
      multiplier: 1,
      nEff: 0,
      mSmall: 1,
      mBig: 1,
      mPooled: 1,
      relativeTilt: 1,
      hasRecord: false,
    };
  }
  const frac = fin(params.potFrac) && params.potFrac > 0 ? params.potFrac : 0.5;
  const t = clamp01(
    (frac - HOLDEM_TOURNEY_ELASTICITY_SMALL_FRAC) /
      (HOLDEM_TOURNEY_ELASTICITY_BIG_FRAC - HOLDEM_TOURNEY_ELASTICITY_SMALL_FRAC)
  );
  const multiplier = clamp(
    (1 - t) * sm.mult + t * bg.mult,
    HOLDEM_TOURNEY_ELASTICITY_MIN_MULT,
    HOLDEM_TOURNEY_ELASTICITY_MAX_MULT
  );
  const nEff = (1 - t) * sm.n + t * bg.n;
  const mPooled = clamp(
    (sm.n * sm.mult + bg.n * bg.mult) / Math.max(1e-9, sm.n + bg.n),
    HOLDEM_TOURNEY_ELASTICITY_MIN_MULT,
    HOLDEM_TOURNEY_ELASTICITY_MAX_MULT
  );
  const relativeTilt = clamp(
    multiplier / mPooled,
    HOLDEM_TOURNEY_ELASTICITY_MIN_MULT,
    HOLDEM_TOURNEY_ELASTICITY_MAX_MULT
  );
  return {
    multiplier,
    nEff,
    mSmall: sm.mult,
    mBig: bg.mult,
    mPooled,
    relativeTilt,
    hasRecord: true,
  };
}

// ── 5. Wave-2 Parity: Small-Bet Range Protection in NLH Tournaments ──────────────────────────────────

export interface HoldemTourneySmallBetHud {
  stat: (
    opponentId: string,
    family: 'nlh',
    stat: string,
    prior?: number | null,
    receipt?: boolean
  ) => { p: number | null; n: number; k: number };
}

export interface HoldemTourneySmallBetBandShares {
  readonly f: number;
  readonly c: number;
  readonly r: number;
  readonly foldSe: number;
  readonly raiseSe: number;
}

export function holdemTourneySmallBetBandOf(frac: number): HoldemTourneySmallBetBand {
  return frac < 0.4 ? 's' : frac <= 0.7 ? 'm' : 'l';
}

export function holdemTourneySmallBetAnswerShares(params: {
  readonly street: 'flop' | 'turn';
  readonly band: HoldemTourneySmallBetBand;
  readonly opponentId: string | null;
  readonly hud?: HoldemTourneySmallBetHud | null;
  readonly fallbackRaiseRate?: number | null;
  readonly fallbackRaiseOpps?: number;
  readonly fallbackFoldRate?: number | null;
  readonly fallbackFoldOpps?: number;
}): HoldemTourneySmallBetBandShares {
  const eqF = SMALL_BET_EQ_FOLD[params.band];
  const eqR = SMALL_BET_EQ_RAISE[params.band];
  let f = eqF;
  let r = eqR;
  let foldSe = Math.sqrt((eqF * (1 - eqF)) / SMALL_BET_PRIOR_K);
  let raiseSe = Math.sqrt((eqR * (1 - eqR)) / SMALL_BET_PRIOR_K);

  const sk = params.street === 'flop' ? 'f' : 't';
  if (params.opponentId && params.hud) {
    const hf = params.hud.stat(params.opponentId, 'nlh', `${sk}.fBet.${params.band}`, eqF, false);
    if (fin(hf.p)) {
      f = clamp(hf.p, 0.02, 0.92);
      const n = fin(hf.n) ? Math.max(0, hf.n) : 0;
      const k = fin(hf.k) && hf.k > 0 ? hf.k : SMALL_BET_PRIOR_K;
      foldSe = Math.sqrt((f * (1 - f)) / Math.max(1, n + k));
    }
    const hr = params.hud.stat(params.opponentId, 'nlh', `${sk}.rBet.${params.band}`, eqR, false);
    if (fin(hr.p)) {
      r = clamp(hr.p, 0.01, 0.55);
      const n = fin(hr.n) ? Math.max(0, hr.n) : 0;
      const k = fin(hr.k) && hr.k > 0 ? hr.k : SMALL_BET_PRIOR_K;
      raiseSe = Math.sqrt((r * (1 - r)) / Math.max(1, n + k));
    }
  } else {
    if (
      fin(params.fallbackFoldRate) &&
      fin(params.fallbackFoldOpps) &&
      params.fallbackFoldOpps! > 0
    ) {
      const n = params.fallbackFoldOpps!;
      f = clamp(
        (clamp01(params.fallbackFoldRate!) * n + SMALL_BET_PRIOR_K * eqF) / (n + SMALL_BET_PRIOR_K),
        0.02,
        0.92
      );
      foldSe = Math.sqrt((f * (1 - f)) / (n + SMALL_BET_PRIOR_K));
    }
    if (
      fin(params.fallbackRaiseRate) &&
      fin(params.fallbackRaiseOpps) &&
      params.fallbackRaiseOpps! > 0
    ) {
      const n = params.fallbackRaiseOpps!;
      r = clamp(
        (clamp01(params.fallbackRaiseRate!) * n + SMALL_BET_PRIOR_K * eqR) /
          (n + SMALL_BET_PRIOR_K),
        0.01,
        0.55
      );
      raiseSe = Math.sqrt((r * (1 - r)) / (n + SMALL_BET_PRIOR_K));
    }
  }

  const sum = f + r;
  if (sum > 0.96) {
    const scale = 0.96 / sum;
    f *= scale;
    r *= scale;
  }
  const c = Math.max(0.04, 1 - f - r);
  return { f, c, r, foldSe, raiseSe };
}

export interface HoldemTourneySmallBetProtectInput {
  readonly decision: HorseDecision;
  readonly street: 'flop' | 'turn';
  readonly pot: number;
  readonly effStack: number;
  readonly heroStack: number;
  readonly bigBlind: number;
  readonly inPosition: boolean;
  readonly handCategory: number;
  /** Optional board cards (3 or 4 cards) to detect board trips/quads so air on `7-7-7` / `7-7-7-7` is never `isStrong` (N-C7). */
  readonly board?: readonly Card[];
  readonly brainEquity: number;
  readonly boardWetness: number;
  readonly bubbleFactor: number;
  readonly opponentId: string | null;
  readonly hud?: HoldemTourneySmallBetHud | null;
  readonly snapLegal: (amount: number) => { action: string; amount?: number } | null;
}

export interface HoldemTourneySmallBetProtectResult {
  readonly decision: HorseDecision;
  readonly changed?: 'upsized' | 'trapped';
}

function smallBetWeakEvTourney(
  pot: number,
  B: number,
  bf: number,
  eqCall: number,
  real: number,
  sh: HoldemTourneySmallBetBandShares
): { ev: number; se: number } {
  const evFold = pot;
  const rEq = clamp01(real * eqCall);
  const evCall = rEq * (pot + B) - bf * (1 - rEq) * B;
  const evRaise = -bf * B;
  const ev = sh.f * evFold + sh.c * evCall + sh.r * evRaise;
  const dF = (evFold - evCall) * sh.foldSe;
  const dR = (evRaise - evCall) * sh.raiseSe;
  return { ev, se: Math.hypot(dF, dR) };
}

function smallBetStrongEvTourney(
  pot: number,
  B: number,
  effStack: number,
  bf: number,
  eqCall: number,
  eqRaise: number,
  sh: HoldemTourneySmallBetBandShares
): { ev: number; se: number } {
  const raiseTo = Math.min(effStack, pot + 3 * B);
  const evFold = pot;
  const evCall = eqCall * (pot + B) - bf * (1 - eqCall) * B;
  const evRaise = eqRaise * (pot + raiseTo) - bf * (1 - eqRaise) * raiseTo;
  const ev = sh.f * evFold + sh.c * evCall + sh.r * evRaise;
  const dF = (evFold - evCall) * sh.foldSe;
  const dR = (evRaise - evCall) * sh.raiseSe;
  return { ev, se: Math.hypot(dF, dR) };
}

/**
 * Small-bet size-tell protection for NLH tournaments (parity with HorseOmahaSmallBetRangeProtection,
 * incorporating ICM bubbleFactor). Pure O(1) arithmetic; only touches `'bet'` decisions.
 */
export function holdemTourneySmallBetRangeProtection(
  input: HoldemTourneySmallBetProtectInput
): HoldemTourneySmallBetProtectResult {
  const same: HoldemTourneySmallBetProtectResult = { decision: input.decision };
  if (
    input.decision.action !== 'bet' ||
    !fin(input.decision.amount) ||
    !(input.decision.amount > 0) ||
    !(input.pot > 0.005) ||
    !(input.effStack > 0.005)
  ) {
    return same;
  }
  const bOrig = input.decision.amount;
  if (bOrig >= input.effStack - 0.005) return same;
  const fracOrig = bOrig / input.pot;
  const spr = input.effStack / input.pot;
  const bf = fin(input.bubbleFactor) && input.bubbleFactor >= 1 ? input.bubbleFactor : 1;
  // N-C7: exact board rank-multiplicity check (0-based) so air on board trips/quads never qualifies as `isStrong`.
  const boardCat =
    input.board && input.board.length >= 3 ? holdemBoardCategory0Based(input.board) : -1;
  const beatsBoard = input.handCategory > boardCat;
  const isStrong =
    beatsBoard &&
    (input.handCategory >= 3 || (input.handCategory >= 2 && input.brainEquity >= 0.82));

  const sharesOf = (band: HoldemTourneySmallBetBand) =>
    holdemTourneySmallBetAnswerShares({
      street: input.street,
      band,
      opponentId: input.opponentId,
      hud: input.hud,
    });

  // Leg 1: Up-size exposed weak small bets (< 0.40 pot, !isStrong) to half-pot when strictly higher EV.
  if (fracOrig < 0.4 && !isStrong) {
    const targetAmt = round2(input.pot * 0.5);
    if (targetAmt <= bOrig + 0.005 || targetAmt >= input.effStack - 0.005) return same;
    const legal = input.snapLegal(targetAmt);
    if (
      !legal ||
      legal.action !== 'bet' ||
      !fin(legal.amount) ||
      legal.amount >= input.effStack - 0.005
    ) {
      return same;
    }
    const bAlt = round2(legal.amount);
    if (bAlt <= bOrig + 0.005 || bAlt / input.pot < 0.4) return same;
    const eqCall = clamp(fin(input.brainEquity) ? input.brainEquity * 0.72 : 0.24, 0.1, 0.55);
    const real = realizationFactor({ street: input.street, inPosition: input.inPosition });
    const origEval = smallBetWeakEvTourney(input.pot, bOrig, bf, eqCall, real, sharesOf('s'));
    const altEval = smallBetWeakEvTourney(
      input.pot,
      bAlt,
      bf,
      eqCall,
      real,
      sharesOf(holdemTourneySmallBetBandOf(bAlt / input.pot))
    );
    const margin = Math.hypot(origEval.se, altEval.se);
    if (altEval.ev - origEval.ev > margin) {
      return {
        decision: applySnappedTourneyBetDecision(input.decision, legal.action, bAlt),
        changed: 'upsized',
      };
    }
    return same;
  }

  // Leg 2: Protect small bets (0.33 pot) with non-vulnerable strong hands on dry/medium boards when inducing raises is +EV.
  if (
    fracOrig >= 0.4 &&
    isStrong &&
    spr >= 2.0 &&
    bOrig < input.heroStack * 0.6 &&
    input.boardWetness <= 0.55
  ) {
    const targetAmt = round2(input.pot * 0.33);
    if (targetAmt >= bOrig - 0.005 || targetAmt < input.bigBlind - 0.005) return same;
    const legal = input.snapLegal(targetAmt);
    if (!legal || legal.action !== 'bet' || !fin(legal.amount) || legal.amount >= bOrig - 0.005) {
      return same;
    }
    const bAlt = round2(legal.amount);
    if (bAlt / input.pot >= 0.4 || bAlt / input.pot < 0.25) return same;
    const eqCall = input.handCategory >= 4 ? 0.91 : 0.84;
    const eqRaise = input.handCategory >= 4 ? 0.85 : 0.75;
    const origEval = smallBetStrongEvTourney(
      input.pot,
      bOrig,
      input.effStack,
      bf,
      eqCall,
      eqRaise,
      sharesOf(holdemTourneySmallBetBandOf(fracOrig))
    );
    const altEval = smallBetStrongEvTourney(
      input.pot,
      bAlt,
      input.effStack,
      bf,
      eqCall,
      eqRaise,
      sharesOf('s')
    );
    const margin = Math.hypot(origEval.se, altEval.se);
    if (altEval.ev - origEval.ev > margin) {
      return {
        decision: applySnappedTourneyBetDecision(input.decision, legal.action, bAlt),
        changed: 'trapped',
      };
    }
  }
  return same;
}

// ── 6. Wave-2 Parity: Seat-Relative IP/OOP Aggression in NLH Tournaments ─────────────────────────────

export interface HoldemTourneyIpAggressorStats {
  readonly threeBetP?: number | null;
  readonly threeBetPrior?: number | null;
  readonly flopStabP?: number | null;
  readonly flopStabPrior?: number | null;
  readonly flopRaiseBetP?: number | null;
  readonly flopRaiseBetPrior?: number | null;
}

export interface HoldemTourneySeatRelativeAdjustment {
  readonly pfExcess: number;
  readonly postExcess: number;
  /** Realization discount subtracted on OOP postflop bets/bluffs (`[0, 0.08]`). */
  readonly oopRealizationDrop: number;
  /** Aggression multiplier for OOP postflop bluffs/c-bets (`[0.75, 1.0]`). */
  readonly oopAggroMult: number;
}

function relExcess(
  p: number | null | undefined,
  prior: number | null | undefined,
  defPrior: number
): number {
  const pr = fin(prior) && prior > 0.01 ? prior : defPrior;
  if (!fin(p)) return 0;
  return (p - pr) / pr;
}

/**
 * Seat-relative aggression adjustment from in-position opponents (`actsAfterPostflop`) in NLH tournaments.
 * Unread opponents yield exact 0 excess (`oopRealizationDrop = 0`, `oopAggroMult = 1`).
 */
export function holdemTourneySeatRelativeAdjustment(
  ipOpponents: readonly HoldemTourneyIpAggressorStats[]
): HoldemTourneySeatRelativeAdjustment {
  let maxPf = 0;
  let maxPost = 0;
  for (const opp of ipOpponents) {
    const e3b = relExcess(opp.threeBetP, opp.threeBetPrior, HOLDEM_TOURNEY_SEAT_REL_PRIOR_3BET);
    const eStab = relExcess(
      opp.flopStabP,
      opp.flopStabPrior,
      HOLDEM_TOURNEY_SEAT_REL_PRIOR_FLOP_STAB
    );
    const eRaise = relExcess(
      opp.flopRaiseBetP,
      opp.flopRaiseBetPrior,
      HOLDEM_TOURNEY_SEAT_REL_PRIOR_FLOP_RAISE
    );
    const pf = clamp01(0.55 * e3b + 0.45 * eStab);
    const post = clamp01(0.6 * eRaise + 0.4 * eStab);
    if (pf > maxPf) maxPf = pf;
    if (post > maxPost) maxPost = post;
  }
  return {
    pfExcess: maxPf,
    postExcess: maxPost,
    oopRealizationDrop: clamp(
      maxPost * HOLDEM_TOURNEY_SEAT_REL_MAX_REALIZATION_DROP,
      0,
      HOLDEM_TOURNEY_SEAT_REL_MAX_REALIZATION_DROP
    ),
    oopAggroMult: clamp(
      1 - HOLDEM_TOURNEY_SEAT_REL_MAX_AGGRO_TRIM * maxPost,
      1 - HOLDEM_TOURNEY_SEAT_REL_MAX_AGGRO_TRIM,
      1
    ),
  };
}

/** Pure seat-relative postflop order check (matches HorseLogic.actsAfterPostflop). */
export function holdemTourneyActsAfterPostflop(
  seatA: number,
  seatB: number,
  dealerSeat: number | undefined
): boolean {
  if (!fin(dealerSeat)) return false;
  const rel = (s: number) => (((s - dealerSeat - 1) % 10) + 10) % 10;
  return rel(seatA) > rel(seatB);
}

/** Helper to check whether hero is covered by villain in a tournament hand (for PKO bluff discount). */
export function holdemTourneyHeroCoveredBy(
  hero: Pick<SeatPlayer, 'stack' | 'bet'>,
  opp: Pick<SeatPlayer, 'stack' | 'bet'>
): boolean {
  const hTotal = Math.max(0, Number(hero.stack) || 0) + Math.max(0, Number(hero.bet) || 0);
  const oTotal = Math.max(0, Number(opp.stack) || 0) + Math.max(0, Number(opp.bet) || 0);
  return oTotal > hTotal + 1e-9;
}
