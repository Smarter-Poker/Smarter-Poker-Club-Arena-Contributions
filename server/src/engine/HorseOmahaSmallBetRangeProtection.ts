/**
 * SMALL-BET SIZE-TELL PROTECTION (omahaSmallBetRangeIsProtected, default OFF; 2026-12-06).
 *
 * Pure arithmetic: zero extra Monte Carlo, zero wall-clock reads, zero identity, zero random draw.
 *
 * WHY (FACERAISE measurement, docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md). Live Horse small flop bets (< 0.40 pot)
 * contain only 13.4% strong hands (trips+) vs 35.9% at half-pot, and small turn bets 26.9% vs 51.3-57.7%. Sharp
 * regulars exploit that size tell by raising Horse small bets aggressively (18.9% vs 9.1% people), where Horses
 * fold 69.2% against a 52.7% zero-equity break-even (+1.07 pot per raise with any two cards).
 *
 * WHAT. PLO4/PLO5 cash (one board, high only, no bomb pot, uncapped pot-limit), heads-up flop or turn with nothing
 * to call (`toCall <= 0.005`), when the decision is `'bet'` (never touches check/call/fold/raise/all-in):
 *   Reads people's measured answer shares `[fold, call, raise]` per `(game, street, boardHigh, band)` from
 *   `OMAHA_THIN_VALUE_PEOPLE` (24,372 hands, 8,129 wagers; people-only, zero Horses) shrunk with the opponent's
 *   decision HUD (`${f|t}.{fBet|rBet}.${band}` injected by HorseLogic — never importing OpponentHud here).
 *   Two strictly priced legs (`EV(B_alt) - EV(B_orig) > SE(dEV)`):
 *     1. Up-size exposed weak small bets (`frac < 0.40`, `!isStrong`) to half-pot (`0.50 * pot`) when facing heavy
 *        small-bet raising & low small-bet fold equity makes half-pot strictly higher EV than small.
 *     2. Protect small bets (`0.33 * pot`) with non-vulnerable strong hands (`isNutClass` or non-beaten `cat >= 4` on
 *        non-threatening boards, `SPR >= 2.0`, non-committing) when an aggressive small-bet raiser makes inducing a
 *        raise at `0.33 pot` strictly higher EV than betting large (never traps calling stations).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaNutStatus, scoreOmahaHiPartial } from './HorseEval.js';
import {
  omahaBeatenByBoard,
  omahaBoardThreat,
  omahaNutClassNow,
} from './HorseOmahaMadeHandDefense.js';
import { omahaFlopHandClass } from './HorseOmahaFlopFacingBetEv.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import {
  omahaRaisedOwnBetBandOf,
  omahaRaisedOwnBetBoardOf,
} from './HorseOmahaRaisedOwnBetRecord.js';
import { OMAHA_THIN_VALUE_PEOPLE } from './HorseOmahaThinValueContinuingRange.data.js';
import { realizationFactor } from './GtoFacingDefenseV32.js';

export type OmahaSmallBetProtectBand = 's' | 'm' | 'l';

export interface OmahaSmallBetProtectHud {
  stat: (
    opponentId: string,
    family: 'plo4' | 'plo5',
    stat: string,
    prior?: number | null,
    receipt?: boolean,
    respectExplicitPrior?: boolean
  ) => { p: number | null; n: number; k: number };
}

export interface OmahaSmallBetProtectDeps {
  readonly hud: OmahaSmallBetProtectHud;
  readonly rake: number;
  readonly inPosition: boolean;
  readonly snapLegal: (amount: number) => { action: string; amount?: number } | null;
}

export interface OmahaSmallBetProtectResult {
  readonly decision: HorseDecision;
  readonly changed?: 'upsized' | 'trapped';
  readonly failed?: true;
}

export interface OmahaSmallBetBandShares {
  readonly f: number;
  readonly c: number;
  readonly r: number;
  readonly foldSe: number;
  readonly raiseSe: number;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const round2 = (x: number): number => Math.round(x * 100) / 100;

/** Equilibrium fallback anchor when a cell has no measured sample. */
const EQ_FOLD_FALLBACK: Readonly<Record<OmahaSmallBetProtectBand, number>> = Object.freeze({
  s: 0.25,
  m: 0.35,
  l: 0.48,
});
const EQ_RAISE_FALLBACK: Readonly<Record<OmahaSmallBetProtectBand, number>> = Object.freeze({
  s: 0.12,
  m: 0.09,
  l: 0.06,
});
const CELL_PRIOR_K = 20;

/**
 * Resolve people-anchored + HUD-shrunk `[fold, call, raise]` answer shares and SEs for one `(game, street, board, band)`.
 * Pure O(1) lookup on `OMAHA_THIN_VALUE_PEOPLE` + injected `hud.stat`.
 */
export function omahaSmallBetBandAnswerShares(params: {
  readonly game: 'plo4' | 'plo5';
  readonly street: 'flop' | 'turn';
  readonly board: 'low' | 'mid' | 'high';
  readonly band: OmahaSmallBetProtectBand;
  readonly opponentId: string | null;
  readonly hud: OmahaSmallBetProtectHud;
  readonly telemetry: boolean;
}): OmahaSmallBetBandShares {
  const cell =
    OMAHA_THIN_VALUE_PEOPLE[`${params.game}|${params.street}|${params.board}|${params.band}`];
  const parent = OMAHA_THIN_VALUE_PEOPLE[`${params.game}|${params.street}|*|${params.band}`];
  const eqF = EQ_FOLD_FALLBACK[params.band];
  const eqR = EQ_RAISE_FALLBACK[params.band];

  const pN = parent ? parent[0] + parent[1] + parent[2] : 0;
  const parF = pN > 0 ? (parent![0] + CELL_PRIOR_K * eqF) / (pN + CELL_PRIOR_K) : eqF;
  const parR = pN > 0 ? (parent![2] + CELL_PRIOR_K * eqR) / (pN + CELL_PRIOR_K) : eqR;

  const cN = cell ? cell[0] + cell[1] + cell[2] : 0;
  const popF = cN > 0 ? (cell![0] + CELL_PRIOR_K * parF) / (cN + CELL_PRIOR_K) : parF;
  const popR = cN > 0 ? (cell![2] + CELL_PRIOR_K * parR) / (cN + CELL_PRIOR_K) : parR;
  const effPopN = cN + Math.min(pN, CELL_PRIOR_K) + CELL_PRIOR_K;
  const popFSe = Math.sqrt((popF * (1 - popF)) / effPopN);
  const popRSe = Math.sqrt((popR * (1 - popR)) / effPopN);

  let f = popF;
  let r = popR;
  let foldSe = popFSe;
  let raiseSe = popRSe;
  const sk = params.street === 'flop' ? 'f' : 't';
  if (params.opponentId) {
    // Pass `respectExplicitPrior = true` so `hudAnchorMode()` never clobbers our people-only
    // `OMAHA_THIN_VALUE_PEOPLE` prior (`popF` / `popR`) on `n = 0`.
    const hf = params.hud.stat(
      params.opponentId,
      params.game,
      `${sk}.fBet.${params.band}`,
      popF,
      params.telemetry,
      true
    );
    if (fin(hf.p)) {
      f = clamp(hf.p, 0.02, 0.92);
      const n = fin(hf.n) ? Math.max(0, hf.n) : 0;
      const k = fin(hf.k) && hf.k > 0 ? hf.k : CELL_PRIOR_K;
      const wP = k / (n + k);
      const ownSe = n > 0 ? Math.sqrt((f * (1 - f)) / (n + k)) : 0;
      foldSe = Math.hypot(ownSe, wP * popFSe);
    }
    const hr = params.hud.stat(
      params.opponentId,
      params.game,
      `${sk}.rBet.${params.band}`,
      popR,
      params.telemetry,
      true
    );
    if (fin(hr.p)) {
      r = clamp(hr.p, 0.01, 0.55);
      const n = fin(hr.n) ? Math.max(0, hr.n) : 0;
      const k = fin(hr.k) && hr.k > 0 ? hr.k : CELL_PRIOR_K;
      const wP = k / (n + k);
      const ownSe = n > 0 ? Math.sqrt((r * (1 - r)) / (n + k)) : 0;
      raiseSe = Math.hypot(ownSe, wP * popRSe);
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

/** EV and partial derivatives for a non-strong hand that folds facing a raise. */
export function omahaSmallBetWeakEv(
  pot: number,
  B: number,
  rake: number,
  eqCall: number,
  realization: number,
  sh: OmahaSmallBetBandShares
): { ev: number; se: number } {
  const keep = 1 - clamp(rake, 0, 0.25);
  const evFold = pot * keep;
  const evCall = realization * eqCall * (pot + 2 * B) * keep - B;
  const evRaise = -B;
  const ev = sh.f * evFold + sh.c * evCall + sh.r * evRaise;
  // Moving f by df shifts weight between fold and call; moving r by dr shifts weight between raise and call.
  const dF = (evFold - evCall) * sh.foldSe;
  const dR = (evRaise - evCall) * sh.raiseSe;
  return { ev, se: Math.hypot(dF, dR) };
}

/** EV and partial derivatives for a non-vulnerable strong hand that continues against a pot-limit raise. */
export function omahaSmallBetStrongEv(
  pot: number,
  B: number,
  effStack: number,
  rake: number,
  eqCall: number,
  eqRaise: number,
  sh: OmahaSmallBetBandShares
): { ev: number; se: number } {
  const keep = 1 - clamp(rake, 0, 0.25);
  const raiseTo = Math.min(effStack, pot + 3 * B);
  const evFold = pot * keep;
  const evCall = eqCall * (pot + 2 * B) * keep - B;
  const evRaise = eqRaise * (pot + 2 * raiseTo) * keep - raiseTo;
  const ev = sh.f * evFold + sh.c * evCall + sh.r * evRaise;
  const dF = (evFold - evCall) * sh.foldSe;
  const dR = (evRaise - evCall) * sh.raiseSe;
  return { ev, se: Math.hypot(dF, dR) };
}

export function omahaSmallBetRangeProtectionRule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  deps: OmahaSmallBetProtectDeps
): OmahaSmallBetProtectResult {
  const same: OmahaSmallBetProtectResult = { decision };
  if (decision.action !== 'bet' || !fin(decision.amount) || !(decision.amount > 0)) return same;
  try {
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (variant !== 'plo4' && variant !== 'plo5') return same;
    const hole = hero.cards ?? [];
    if (hole.length !== (variant === 'plo5' ? 5 : 4)) return same;
    if (omahaIsTournamentMode(gs)) return same;
    if (gs.gameMode !== undefined && gs.gameMode !== 'cash') return same;
    if (gs.bombPot === true) return same;
    if (
      (gs.boardCount ?? 1) > 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0
    )
      return same;
    if (gs.variantRules?.splitLow8OrBetter === true) return same;
    if (
      gs.bettingStructure === 'fixed_limit' ||
      gs.allInOrFold === true ||
      gs.wagersCapped === true
    )
      return same;
    const street = gs.stage === 'flop' ? 'flop' : gs.stage === 'turn' ? 'turn' : null;
    if (!street) return same;
    const board = gs.communityCards ?? [];
    if (board.length !== (street === 'flop' ? 3 : 4)) return same;
    const toCall = Math.max(0, (gs.currentBet ?? 0) - (hero.bet ?? 0));
    if (toCall > 0.005) return same;
    const pot = gs.pot ?? 0;
    if (!(pot > 0.005)) return same;
    const live = (gs.players ?? []).filter((p) => !p.is_folded && !p.is_sitting_out);
    if (live.length !== 2) return same;
    const opp = live.find((p) => p.seat !== hero.seat);
    if (!opp) return same;
    const bd = omahaRaisedOwnBetBoardOf(board);
    if (!bd) return same;

    const bOrig = decision.amount;
    const effStack = Math.min(hero.stack, opp.stack);
    if (!(effStack > 0.005)) return same;
    if (bOrig >= effStack - 0.005) return same;
    const fracOrig = bOrig / pot;
    const spr = effStack / pot;

    const isNutClass = omahaNutClassNow(hero, gs);
    const status = omahaNutStatus(hole, board);
    const beaten = omahaBeatenByBoard(hole, board);
    const isStrong = isNutClass || (status.category >= 4 && !beaten);

    const resizedBet = (bAlt: number): HorseDecision => {
      // Changing the wager size voids stale size-specific metadata (`valueSize`, `continuationGuard`).
      const { valueSize: _valueSize, continuationGuard: _continuationGuard, ...rest } = decision;
      return { ...rest, action: 'bet', amount: bAlt };
    };

    const sharesOf = (band: OmahaSmallBetProtectBand) =>
      omahaSmallBetBandAnswerShares({
        game: variant,
        street,
        board: bd,
        band,
        opponentId: opp.user_id ?? null,
        hud: deps.hud,
        telemetry: false,
      });

    // LEG 1: Up-size exposed weak small bets (< 0.40 pot, !isStrong) to half-pot when strictly higher EV.
    if (fracOrig < 0.4 && !isStrong) {
      const targetAmt = round2(pot * 0.5);
      if (targetAmt <= bOrig + 0.005 || targetAmt >= effStack - 0.005) return same;
      const legal = deps.snapLegal(targetAmt);
      if (
        !legal ||
        legal.action !== 'bet' ||
        !fin(legal.amount) ||
        legal.amount >= effStack - 0.005
      )
        return same;
      const bAlt = round2(legal.amount);
      if (bAlt <= bOrig + 0.005 || bAlt / pot < 0.4) return same;

      const dead = hero.knownDeadCards ?? [];
      let eqCall = 0.18;
      if (street === 'flop') {
        const klass = omahaFlopHandClass(hole, board, dead);
        eqCall = klass === 'made' ? 0.42 : klass === 'draw' ? 0.36 : 0.18;
      } else {
        const scoreCat = Math.floor(scoreOmahaHiPartial(hole, board) / 0x100000);
        eqCall = scoreCat >= 3 ? 0.42 : scoreCat === 2 ? 0.32 : 0.18;
      }
      const real = realizationFactor({ street, inPosition: deps.inPosition });
      const origEval = omahaSmallBetWeakEv(pot, bOrig, deps.rake, eqCall, real, sharesOf('s'));
      const altEval = omahaSmallBetWeakEv(
        pot,
        bAlt,
        deps.rake,
        eqCall,
        real,
        sharesOf(omahaRaisedOwnBetBandOf(bAlt / pot))
      );
      const margin = Math.hypot(origEval.se, altEval.se);
      if (altEval.ev - origEval.ev > margin) {
        return { decision: resizedBet(bAlt), changed: 'upsized' };
      }
      return same;
    }

    // LEG 2: Protect small bets (0.33 pot) with non-vulnerable strong hands when inducing a raise is strictly +EV.
    if (fracOrig >= 0.4 && isStrong && spr >= 2.0 && bOrig < hero.stack * 0.6) {
      const threat = omahaBoardThreat(board);
      const isProtectStrong =
        isNutClass || (status.category >= 4 && !beaten && !threat.straight && !threat.flush);
      if (!isProtectStrong) return same;
      const targetAmt = round2(pot * 0.33);
      if (targetAmt >= bOrig - 0.005 || targetAmt < (gs.bigBlind ?? 1) - 0.005) return same;
      const legal = deps.snapLegal(targetAmt);
      if (!legal || legal.action !== 'bet' || !fin(legal.amount) || legal.amount >= bOrig - 0.005)
        return same;
      const bAlt = round2(legal.amount);
      if (bAlt / pot >= 0.4 || bAlt / pot < 0.25) return same;

      const eqCall = isNutClass ? 0.9 : 0.82;
      const eqRaise = isNutClass ? 0.84 : 0.72;
      const origBand = omahaRaisedOwnBetBandOf(fracOrig);
      const origEval = omahaSmallBetStrongEv(
        pot,
        bOrig,
        effStack,
        deps.rake,
        eqCall,
        eqRaise,
        sharesOf(origBand)
      );
      const altEval = omahaSmallBetStrongEv(
        pot,
        bAlt,
        effStack,
        deps.rake,
        eqCall,
        eqRaise,
        sharesOf('s')
      );
      const margin = Math.hypot(origEval.se, altEval.se);
      if (altEval.ev - origEval.ev > margin) {
        return { decision: resizedBet(bAlt), changed: 'trapped' };
      }
    }
    return same;
  } catch {
    return { decision, failed: true };
  }
}
