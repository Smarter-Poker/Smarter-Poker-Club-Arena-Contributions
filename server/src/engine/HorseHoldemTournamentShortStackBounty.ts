/**
 * NLH TOURNAMENT SHORT-STACK ALL-SEAT RAISE DEFENCE + PKO BOUNTY EV + TIGHT-JAMMER SHRINKAGE + LIGHT 3-BET VS TIGHT OPENERS
 * (option `holdemTournamentShortStackAndBountyIsPriced`, default OFF, read strictly `=== true`; 2026-12-06).
 *
 * Pure deterministic math-core EV + ICM + PKO arithmetic:
 *   - ZERO Math.random(), ZERO fastRandom(), ZERO FNV coin flips.
 *   - ZERO Date.now().
 *   - ZERO unshown opponent hole cards (public actions and shown hands only).
 *   - ZERO identity keys (never checks username/userId/isHorse).
 *   - ZERO opponentHud/ imports.
 *
 * WHAT IT SOLVES:
 *   1. Retires the static `jamCallThresh = raises >= 2 ? 0.85 : 0.72` blanket bar at `HorsePreflop.ts:2520`
 *      across ALL seats (blind AND non-blind) at `<= 25 bb` facing a non-all-in raise, fixing the missing
 *      tournament call branch and the 825 non-blind jam-best folds with exact deterministic EV(fold, call, jam)
 *      using the 169x169 precomputed `equityVsRange` table, opener width, fold-to-jam read, pot odds, live ICM
 *      (PKO-weighted) bubble factor, and PKO bounty chip overlay.
 *   2. Exact PKO / Bounty Chip-Equivalent Overlay (`holdemTourneyBountyChipOverlay`) via `IcmModel.bountyChipEquivalence`
 *      plus continuous tight-jammer range shrinkage (`shrinkTightJammerRange`) for `HorseHoldemTournamentAllInCall.ts`
 *      and `nashCallVsJam`, so 24%-width tight jammers are not called with 35%-width Nash ranges.
 *   3. Replaces the hard `!tightOpener` block in NLH tournaments (`HorsePreflop.ts:3796, 3869`) with deterministic
 *      EV-priced light 3-bets & re-steals conditioned on `raiserFoldTo3Bet` (closing the 96.5% fold-to-3bet leak
 *      while remaining strictly conservative when unread).
 */
import type { Card } from '../types.js';
import { bountyChipEquivalence } from './IcmModel.js';
import {
  OVERCALL_SHARE,
  holdemRangeWidth,
  holdemTopOfRange,
  holdemTopRange,
  rejamWidth,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import {
  HOLDEM_TOURNAMENT_RAISE_DEFENCE_PRIORS,
  type PriorCell,
} from './HorseHoldemTournamentRaiseDefencePriors.data.js';
import {
  TIE_EPS_BB,
  equityVsRange,
  foldToShoveAt,
  isCommitted,
  priorAt,
  raiserModel,
  realisation,
  type BehindPlayer,
  type RaiserRole,
} from './HorseHoldemTournamentRaiseDefence.js';

export const SHORT_STACK_ALL_SEAT_DEFENCE_MAX_BB = 25;
export const TIGHT_JAMMER_SHRINK_PRIOR_N = 12;
export const TIGHT_JAMMER_MIN_WIDTH_SCALE = 0.4;
export const LIGHT_THREE_BET_F3B_PRIOR_N = 6;
export const LIGHT_THREE_BET_MIN_EXCESS_FOLD = 0.04;
export const LIGHT_THREE_BET_MAX_RISK_STACK_SHARE = 0.45;
export const BOUNTY_OVERLAY_MAX_TARGET_MULT = 2.5;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);

// ── 1. Exact PKO / Bounty Chip Overlay ───────────────────────────────────────────────────────────────

export interface HoldemTourneyBountyContextInput {
  readonly isPko?: boolean;
  readonly isBounty?: boolean;
  readonly isMysteryBounty?: boolean;
  readonly mysteryBountyStage?: 'none' | 'pending' | 'active' | 'complete';
  readonly satellite?: boolean;
  readonly bountyFactor?: number;
  readonly bountyByUser?: Record<string, number>;
  readonly meanBountyCents?: number;
  readonly mysteryMeanCents?: number;
  readonly buyInCents?: number | null;
  readonly prizePoolCents?: number;
  readonly bountyPoolCents?: number;
  readonly startingStackChips?: number | null;
  readonly avgStackChips?: number | null;
  readonly playersLeft?: number;
  readonly stacks?: readonly number[];
}

/**
 * Convert a covered target's PKO / flat bounty / active mystery bounty head into chip-equivalent pot overlay.
 * Returns 0 if hero does not cover the target, if the event is a satellite or non-bounty, or if mystery bounties
 * are not active. Uses `IcmModel.bountyChipEquivalence` with a dimensionally consistent fallback when pool totals
 * are absent.
 */
export function holdemTourneyBountyChipOverlay(input: {
  readonly tournament: HoldemTourneyBountyContextInput | null | undefined;
  readonly targetUserId?: string;
  readonly heroTotalChips: number;
  readonly targetTotalChips: number;
  readonly bigBlind: number;
}): number {
  const t = input.tournament;
  if (!t || t.satellite === true) return 0;
  if (!fin(input.heroTotalChips) || !fin(input.targetTotalChips) || !(input.targetTotalChips > 0)) {
    return 0;
  }
  const heroCoversTarget = input.heroTotalChips >= input.targetTotalChips - 1e-9;
  if (!heroCoversTarget) return 0;

  const isPko = t.isPko === true;
  const isMystery = t.isMysteryBounty === true;
  const isBounty = isPko || isMystery || t.isBounty === true || (t.bountyFactor ?? 0) > 0;
  if (!isBounty) return 0;

  const mysteryActive = isMystery && t.mysteryBountyStage === 'active';
  if (isMystery && !mysteryActive) return 0;

  const headCents =
    input.targetUserId && t.bountyByUser && fin(t.bountyByUser[input.targetUserId])
      ? Math.max(0, t.bountyByUser[input.targetUserId]!)
      : Math.max(0, t.meanBountyCents ?? 0);

  let totalChipsInPlay = 0;
  if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    for (const s of t.stacks) if (fin(s) && s > 0) totalChipsInPlay += s;
  } else if (
    fin(t.avgStackChips) &&
    t.avgStackChips! > 0 &&
    fin(t.playersLeft) &&
    t.playersLeft! > 0
  ) {
    totalChipsInPlay = t.avgStackChips! * t.playersLeft!;
  }

  const startStack =
    fin(t.startingStackChips) && t.startingStackChips! > 0
      ? t.startingStackChips!
      : fin(t.avgStackChips) && t.avgStackChips! > 0
        ? t.avgStackChips!
        : input.targetTotalChips;

  const capChips = input.targetTotalChips * BOUNTY_OVERLAY_MAX_TARGET_MULT;

  if ((headCents > 0 || (mysteryActive && (t.mysteryMeanCents ?? 0) > 0)) && startStack > 0) {
    const buyInCents =
      fin(t.buyInCents) && t.buyInCents! > 0
        ? t.buyInCents!
        : headCents > 0 && fin(t.bountyFactor) && t.bountyFactor! > 0.05
          ? headCents / t.bountyFactor!
          : Math.max(100, headCents * 2);
    const eq = bountyChipEquivalence({
      headBountyCents: headCents,
      isPko,
      isMysteryBounty: isMystery,
      mysteryBountyActive: mysteryActive,
      mysteryMeanCents: t.mysteryMeanCents ?? 0,
      buyInCents,
      prizePoolCents: t.prizePoolCents,
      // The all-equity chip value, as this option has priced it since #12873 (N-C5), from the pool the context
      // carries. A context without the figure hands over "unknown" (NaN), never a guess: the value is then the
      // buy-in per starting chip (IcmModel.bountyChipEquivalence).
      allRemainingEquity: { remainingBountyCents: t.bountyPoolCents ?? Number.NaN },
      totalChipsInPlay: totalChipsInPlay > 0 ? totalChipsInPlay : undefined,
      startingStackChips: startStack,
      bigBlind: input.bigBlind > 0 ? input.bigBlind : 1,
      heroCoversTarget: true,
    });
    if (fin(eq.bountyOverlayChips) && eq.bountyOverlayChips > 0) {
      return Math.min(capChips, eq.bountyOverlayChips);
    }
  }

  // Fallback when only bountyFactor and stack scale exist (50/50 PKO 1x head = 0.25 starting stack).
  const bfShare = clamp01(fin(t.bountyFactor) ? t.bountyFactor! : 0);
  if (!(bfShare > 0) || !(startStack > 0)) return 0;
  const meanCents = Math.max(0, t.meanBountyCents ?? 0);
  const headScale = headCents > 0 && meanCents > 0 ? clamp(headCents / meanCents, 0.5, 4) : 1;
  const collectibleFrac = isPko ? 0.5 : 1;
  const rawOverlay = startStack * bfShare * collectibleFrac * headScale;
  return clamp(rawOverlay, 0, capChips);
}

// ── 2. Continuous Tight-Jammer Width Shrinkage ───────────────────────────────────────────────────────

export interface TightJammerShrinkInput {
  readonly baseRange: HoldemClassRange;
  /** Jammer's observed open/jam width as a fraction of 1326 combos (e.g. 0.24 for 24%). */
  readonly observedWidth: number | null | undefined;
  /** Effective sample size (opportunities / hands) behind observedWidth. */
  readonly sampleN: number;
  /** Optional confidence scalar in [0, 1] (multiplies effective sample weight). */
  readonly confidence?: number;
}

export interface TightJammerShrinkResult {
  readonly range: HoldemClassRange;
  readonly baseWidth: number;
  readonly shrunkWidth: number;
  readonly scale: number;
  readonly tightened: boolean;
}

/**
 * Continuously shrink a jammer's baseline Nash range toward his observed tighter width without cliffs.
 * Example: vs a 24%-width tight jammer where Nash is 35% (n=30), shrinks smoothly to ~27% width so
 * marginal hands that only beat a 35% Nash jammer fold cleanly. Unread or wide jammers stay at scale 1.
 */
export function shrinkTightJammerRange(input: TightJammerShrinkInput): TightJammerShrinkResult {
  const baseWidth = holdemRangeWidth(input.baseRange);
  if (
    !(baseWidth > 0.01) ||
    !fin(input.observedWidth) ||
    !(input.observedWidth > 0) ||
    !fin(input.sampleN) ||
    !(input.sampleN > 0)
  ) {
    return {
      range: input.baseRange,
      baseWidth,
      shrunkWidth: baseWidth,
      scale: 1,
      tightened: false,
    };
  }
  const conf = fin(input.confidence) ? clamp01(input.confidence) : 1;
  const effN = input.sampleN * conf;
  if (!(effN > 0) || input.observedWidth >= baseWidth) {
    return {
      range: input.baseRange,
      baseWidth,
      shrunkWidth: baseWidth,
      scale: 1,
      tightened: false,
    };
  }
  const obs = clamp(input.observedWidth, 0.03, baseWidth);
  const shrunkWidth =
    (effN * obs + TIGHT_JAMMER_SHRINK_PRIOR_N * baseWidth) / (effN + TIGHT_JAMMER_SHRINK_PRIOR_N);
  const scale = clamp(shrunkWidth / baseWidth, TIGHT_JAMMER_MIN_WIDTH_SCALE, 1);
  if (scale >= 0.995) {
    return {
      range: input.baseRange,
      baseWidth,
      shrunkWidth: baseWidth,
      scale: 1,
      tightened: false,
    };
  }
  return {
    range: holdemTopOfRange(input.baseRange, scale),
    baseWidth,
    shrunkWidth: baseWidth * scale,
    scale,
    tightened: true,
  };
}

// ── 3. All-Seat Short-Stack (<=25 bb) Raise Defence (Retires jamCallThresh) ──────────────────────────

/**
 * Correlated 3-way showdown equity from pairwise equities against two independent opponent ranges (N-m4).
 * Avoids the naive `eq * eqOc` collapse (which gives 0.25 instead of ~1/3 at 0.50/0.50).
 */
export function correlatedThreeWayEquity(eqVsA: number, eqVsB: number): number {
  const a = clamp01(eqVsA);
  const b = clamp01(eqVsB);
  const num = a * b;
  const den = num + (1 - a) * (1 - b) + 0.5 * (a * (1 - b) + (1 - a) * b);
  return den > 1e-12 ? clamp01(num / den) : 0;
}

export interface ShortStackBehindPlayer extends BehindPlayer {
  /** Optional PKO/bounty chip overlay collectible if hero covers and knocks out this player on a wake-up jam (N-m4). */
  readonly bountyChipOverlay?: number;
}

export interface ShortStackAllSeatDefenceSpot {
  readonly hero: readonly Card[];
  readonly bb: number;
  readonly pot: number;
  readonly heroStack: number;
  readonly heroBet: number;
  readonly raiserStack: number;
  readonly raiserBet: number;
  readonly raiserBehind: number;
  readonly dealt: number;
  readonly raises: number;
  readonly callers: number;
  readonly heroInPosition: boolean;
  readonly behind: readonly ShortStackBehindPlayer[];
  /** Live ICM / PKO-weighted bubble factor (>= 1). */
  readonly bubbleFactor: number;
  /** Exact PKO bounty chip overlay when hero covers the raiser (0 otherwise). */
  readonly bountyChipOverlay: number;
  /** Raiser's observed open-width ratio (own / population), or null if unread. */
  readonly widthScale?: number | null;
  /** Raiser's observed fold-to-3bet / fold-to-jam ratio (own / population), or null if unread. */
  readonly foldScale?: number | null;
  readonly canCall: boolean;
  readonly canJam: boolean;
}

export interface ShortStackAllSeatDefenceVerdict {
  readonly action: 'fold' | 'call' | 'jam';
  readonly evFold: 0;
  readonly evCall: number | null;
  readonly evJam: number | null;
  readonly equity: number;
  readonly equityCalled: number;
  readonly foldToJam: number;
  readonly raiserWidth: number;
  readonly bubbleFactor: number;
  readonly bountyChipOverlay: number;
  readonly committed: boolean;
}

/**
 * Deterministic EV(fold, call, jam) for ANY seat (blind OR non-blind) facing a non-all-in raise at <= 25 bb.
 * Retires the static `jamCallThresh = raises >= 2 ? 0.85 : 0.72` blanket bar and provides a priced call branch.
 * Pure O(169) table arithmetic — zero Monte Carlo, zero RNG, zero identity keys.
 */
export function priceHoldemTourneyShortStackRaiseDefence(
  spot: ShortStackAllSeatDefenceSpot
): ShortStackAllSeatDefenceVerdict | null {
  const bb = spot.bb;
  if (!(bb > 0) || !(spot.pot > 0) || !(spot.heroStack > 0) || spot.hero.length !== 2) return null;
  const C = Math.max(0, spot.raiserBet - spot.heroBet);
  if (!(C > 0) || C >= spot.heroStack) return null;

  const heroTotal = spot.heroStack + spot.heroBet;
  const raiserTotal = spot.raiserStack + spot.raiserBet;
  const effBB = Math.min(heroTotal, raiserTotal) / bb;
  if (!(effBB > 0) || effBB > SHORT_STACK_ALL_SEAT_DEFENCE_MAX_BB) return null;

  const bf = fin(spot.bubbleFactor) && spot.bubbleFactor >= 1 ? spot.bubbleFactor : 1;
  const bounty =
    fin(spot.bountyChipOverlay) && spot.bountyChipOverlay > 0 ? spot.bountyChipOverlay : 0;

  const role: RaiserRole = spot.raises <= 1 ? 'open' : spot.raises === 2 ? 'three_bet' : 'four_bet';
  const raiser = raiserModel({
    role,
    dealt: Math.max(2, spot.dealt),
    raiserBehind: Math.max(1, spot.raiserBehind),
    depthBB: effBB,
    widthScale: spot.widthScale ?? null,
    foldScale: spot.foldScale ?? null,
  });

  const eqSingle = equityVsRange(spot.hero, raiser.range);
  if (eqSingle === null) return null;

  // Multiway discount when 1+ flat callers already entered behind the raiser.
  const callers = Math.max(0, Math.floor(spot.callers));
  const multiwayEqFactor = callers > 0 ? Math.pow(0.84, Math.min(4, callers)) : 1;
  const eq = clamp01(eqSingle * multiwayEqFactor);

  const P = spot.pot;
  const matched = Math.min(heroTotal, raiserTotal);
  const Ah = Math.max(0, matched - spot.heroBet);
  const Ar = Math.max(0, matched - spot.raiserBet);
  const committed = isCommitted({
    behindAfterCall: spot.heroStack - C,
    potAfterCall: P + C,
    raiseTo: spot.raiserBet,
    chipsAtStreetStart: heroTotal,
  });
  const raiserCommitted = isCommitted({
    behindAfterCall: spot.raiserStack,
    potAfterCall: P + C,
    raiseTo: spot.raiserBet,
    chipsAtStreetStart: raiserTotal,
  });

  // Fold equity of a shove: raiser folds at the price the jam lays him; callers already in reduce fold-through.
  const baseFold = raiserCommitted || !(Ar > 0) ? 0 : foldToShoveAt(raiser, Ar / (P + Ah + Ar));
  const f = clamp01(baseFold * Math.pow(0.72, Math.min(4, callers)));
  const callingRange = f > 0 ? holdemTopOfRange(raiser.range, 1 - f) : raiser.range;
  const eqCalledSingle = (f > 0 ? equityVsRange(spot.hero, callingRange) : eqSingle) ?? eqSingle;
  const eqCalled = clamp01(
    eqCalledSingle * (callers > 0 ? Math.pow(0.88, Math.min(4, callers)) : 1)
  );

  // Players still to act behind hero: squeeze/overcall on a call, wake-up on a jam.
  const PR = HOLDEM_TOURNAMENT_RAISE_DEFENCE_PRIORS;
  let noSqueeze = 1;
  let noOvercall = 1;
  let overcaller: { oc: number; width: number; call: number } | null = null;
  let nobodyWake = 1;
  let widestWake: { width: number; total: number; bet: number; bountyOverlay: number } | null =
    null;
  for (const p of spot.behind) {
    const depth = Math.min(p.total, heroTotal) / bb;
    const sq = clamp01(priorAt(PR.squeeze as readonly PriorCell[], depth));
    const oc = clamp01(priorAt(PR.overcall as readonly PriorCell[], depth));
    noSqueeze *= 1 - sq;
    noOvercall *= 1 - oc;
    if (!overcaller || oc > overcaller.oc) {
      overcaller = { oc, width: Math.min(1, sq + oc), call: Math.max(0, spot.raiserBet - p.bet) };
    }
    const w = clamp01(rejamWidth(depth) * OVERCALL_SHARE);
    nobodyWake *= 1 - w;
    if (!widestWake || w > widestWake.width) {
      const coversWake = heroTotal >= p.total - 1e-9;
      const wakeBountyOverlay = coversWake
        ? fin(p.bountyChipOverlay) && p.bountyChipOverlay > 0
          ? p.bountyChipOverlay
          : bounty > 0
            ? Math.min(bounty, p.total * BOUNTY_OVERLAY_MAX_TARGET_MULT)
            : 0
        : 0;
      widestWake = { width: w, total: p.total, bet: p.bet, bountyOverlay: wakeBountyOverlay };
    }
  }
  const squeezeP = 1 - noSqueeze;
  const overcallP = 1 - noOvercall;
  const wakeP = 1 - nobodyWake;

  let evWake = 0;
  if (widestWake && wakeP > 0) {
    const eqWake = equityVsRange(spot.hero, holdemTopRange(widestWake.width));
    const mW = Math.min(heroTotal, widestWake.total);
    const AhW = Math.max(0, mW - spot.heroBet);
    const AwW = Math.max(0, mW - widestWake.bet);
    if (eqWake !== null) {
      // N-m4: include covered wake-up player's bounty overlay in evWake.
      evWake = eqWake * (P + AwW + widestWake.bountyOverlay) - bf * (1 - eqWake) * AhW;
    }
  }

  // Showdown EV when all-in vs raiser includes PKO bounty chip overlay when hero covers the raiser.
  const allInEv = (e: number) => e * (P + Ar + bounty) - bf * (1 - e) * Ah;

  let evJam: number | null = null;
  if (spot.canJam) {
    const huJamEv = f * P + (1 - f) * allInEv(eqCalled);
    evJam = ((1 - wakeP) * huJamEv + wakeP * evWake) / bb;
  }

  let evCall: number | null = null;
  if (spot.canCall) {
    if (committed) {
      evCall = ((1 - wakeP) * allInEv(eq) + wakeP * evWake) / bb;
    } else {
      const spr = Math.min(spot.heroStack - C, spot.raiserStack) / (P + C);
      const real = realisation(spr, spot.heroInPosition, eq);
      const re = clamp01(real * eq);
      // Partial bounty credit on non-all-in call when covering a short raiser.
      const callBountyCredit = bounty * clamp01(1 / Math.max(1, spr + 1));
      const evHu = re * (P + callBountyCredit) - bf * (1 - re) * C;
      let ev3Way = evHu;
      if (overcaller && overcallP > 0) {
        const eqOc = equityVsRange(spot.hero, holdemTopRange(overcaller.width));
        if (eqOc !== null) {
          // N-m4: correlated 3-way equity (~0.33 for 0.50/0.50) instead of naive `eq * eqOc = 0.25`.
          const e3 = correlatedThreeWayEquity(eq, eqOc);
          const r3 = clamp01(realisation(spr, spot.heroInPosition, e3, 1 / 3) * e3);
          ev3Way = r3 * (P + overcaller.call + callBountyCredit) - bf * (1 - r3) * C;
        }
      }
      evCall =
        ((1 - squeezeP) * ((1 - overcallP) * evHu + overcallP * ev3Way) - squeezeP * bf * C) / bb;
    }
  }

  // Deterministic tie-broken argmax: fold -> call -> jam.
  let action: 'fold' | 'call' | 'jam' = 'fold';
  let bestEv = 0;
  if (evCall !== null && evCall > bestEv + TIE_EPS_BB) {
    action = 'call';
    bestEv = evCall;
  }
  if (evJam !== null && evJam > bestEv + TIE_EPS_BB) {
    action = 'jam';
    bestEv = evJam;
  }

  return {
    action,
    evFold: 0,
    evCall,
    evJam,
    equity: eq,
    equityCalled: eqCalled,
    foldToJam: f,
    raiserWidth: raiser.width,
    bubbleFactor: bf,
    bountyChipOverlay: bounty,
    committed,
  };
}

// ── 4. EV-Priced Light 3-Bet / Re-Steal vs Tight Openers (Replaces Hard !tightOpener Block) ──────────

export interface LightThreeBetVsTightOpenerInput {
  readonly hero?: readonly Card[] | null;
  readonly strength: number;
  readonly pot: number;
  readonly currentBet: number;
  readonly raiseTo: number;
  readonly heroBet: number;
  readonly heroStack: number;
  /** Observed fold-to-3-bet frequency (0..1) of the tight opener, or null/undefined if unread. */
  readonly raiserFoldTo3Bet: number | null | undefined;
  /** Effective opportunities behind raiserFoldTo3Bet (default 10 when read is already qualified). */
  readonly raiserFoldTo3BetOpps?: number;
  /** Estimated opening width of the tight opener in % (e.g. 15 = 15% of hands). */
  readonly openerWidthPct?: number;
  readonly callers: number;
  readonly inPosition: boolean;
  readonly bubbleFactor: number;
  readonly hasBlocker: boolean;
}

export interface LightThreeBetVsTightOpenerVerdict {
  readonly shouldThreeBet: boolean;
  readonly evThreeBet: number;
  readonly margin: number;
  readonly shrunkFoldTo3Bet: number;
  readonly breakEvenFold: number;
  readonly equityVsContinue: number;
}

/**
 * Deterministic EV price for a light 3-bet or squeeze against a tight opener who over-folds to 3-bets.
 * - Unread tight openers (`raiserFoldTo3Bet == null`): shrunkFold === breakEven -> NEVER fires.
 * - Evidenced over-folders (e.g. 96.5% fold-to-3-bet, BE ~55%): fires cleanly on positive EV > 1 SE
 *   with playable blocker/strength floor. Zero random draws.
 */
export function priceHoldemTourneyLightThreeBetVsTightOpener(
  input: LightThreeBetVsTightOpenerInput
): LightThreeBetVsTightOpenerVerdict {
  const zero: LightThreeBetVsTightOpenerVerdict = {
    shouldThreeBet: false,
    evThreeBet: 0,
    margin: 0,
    shrunkFoldTo3Bet: 0,
    breakEvenFold: 1,
    equityVsContinue: 0,
  };
  if (
    !fin(input.pot) ||
    !(input.pot > 0) ||
    !fin(input.raiseTo) ||
    !(input.raiseTo > input.currentBet) ||
    !fin(input.heroStack) ||
    !(input.heroStack > 0)
  ) {
    return zero;
  }
  const risk = Math.max(0, input.raiseTo - Math.max(0, input.heroBet));
  if (!(risk > 0) || risk >= input.heroStack * LIGHT_THREE_BET_MAX_RISK_STACK_SHARE) return zero;
  const be = risk / (risk + input.pot);
  if (!fin(input.raiserFoldTo3Bet)) {
    return { ...zero, shrunkFoldTo3Bet: be, breakEvenFold: be };
  }
  const bf = fin(input.bubbleFactor) && input.bubbleFactor >= 1 ? input.bubbleFactor : 1;
  const rawF3b = clamp01(input.raiserFoldTo3Bet);
  const opps =
    fin(input.raiserFoldTo3BetOpps) && input.raiserFoldTo3BetOpps! > 0
      ? input.raiserFoldTo3BetOpps!
      : 10;
  // Shrink observed fold-to-3bet toward break-even so thin/unread tight openers never trigger light 3-bets.
  const k = LIGHT_THREE_BET_F3B_PRIOR_N;
  const f3b = (rawF3b * opps + k * be) / (opps + k);
  // Multiway callers reduce fold-through slightly.
  const callers = Math.max(0, Math.floor(input.callers));
  const fAll = clamp01(f3b * Math.pow(0.84, Math.min(3, callers)));
  const se = Math.sqrt((fAll * (1 - fAll)) / (opps + k));

  const openWidth = clamp((input.openerWidthPct ?? 15) / 100, 0.06, 0.45);
  const contWidth = clamp(openWidth * (1 - f3b), 0.025, 0.25);
  let eqCont = clamp(input.strength * 0.52, 0.16, 0.44);
  if (input.hero && input.hero.length === 2) {
    const exactEq = equityVsRange(input.hero, holdemTopRange(contWidth));
    if (exactEq !== null) eqCont = exactEq;
  }
  const realCont = input.inPosition ? 0.85 : 0.72;
  const rEq = clamp01(eqCont * realCont);
  const callAdd = Math.max(0, input.raiseTo - input.currentBet);
  const evThreeBet =
    fAll * input.pot + (1 - fAll) * (rEq * (input.pot + callAdd) - bf * (1 - rEq) * risk);
  const margin = se * (input.pot + risk);

  const playable = input.strength >= 0.42 || (input.hasBlocker && input.strength >= 0.34);
  const shouldThreeBet =
    playable && fAll > be + LIGHT_THREE_BET_MIN_EXCESS_FOLD && evThreeBet > margin;

  return {
    shouldThreeBet,
    evThreeBet,
    margin,
    shrunkFoldTo3Bet: fAll,
    breakEvenFold: be,
    equityVsContinue: eqCont,
  };
}
