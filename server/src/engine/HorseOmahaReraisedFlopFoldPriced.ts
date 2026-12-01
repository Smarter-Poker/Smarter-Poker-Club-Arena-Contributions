/**
 * THE RE-RAISED FLOP FOLD, PRICED (omahaReraisedFlopFoldIsPriced; PLO-OWNER lead-12 worker RR-FLOP, 2026-12-01;
 * default OFF, read `=== true`).
 *
 * WHY. In 96 hours of one frequent PLO5 player's hands (lead-12 WOO96, l12-woo96/CAUSES.md, cause 1) the Horses folded
 * the flop facing a person's wager in a RE-RAISED pot 148 times where the hand audit prices a call (+48.4 +/- 4.3 bb
 * per fold), and the Horses' calls in the same cell realised +69.9 +/- 14.3 bb per call (n 274; other people's
 * 3-bet+ flop wagers +70.4 +/- 27.5, n 22; single-raised pots +2.9 +/- 9.6, no leak there). Traced on the engine
 * (l12-rrflop/BUILD.md): the folds come from four branches, none of which prices the later streets of the hand:
 * the reference call-or-fold check (one flat realization, 0.75 out of position / 0.85 in position, whatever is left
 * to bet; 64 of 133 such folds had equity above the pot odds), the committed branch's stack-off bar (the capped
 * sampler equity against the pot odds plus premiums; it never reads a priced equity), the categorical paired-board
 * fold (a call of a quarter of the stack below a full house folds), and the priced flop cap (one realization as
 * well). People's shown 3-bet+ flop wagers themselves fit the two-region range (non-value 0.396 at 0.7-1.1 pot
 * heads-up, n 359, positions inside both regions near uniform), so the range was not the main error; the price of
 * the call was.
 *
 * WHAT. PLO4/PLO5 cash, the flop, a re-raised pot (two or more preflop raises: omahaPeoplePriorFlopPotOf), facing a
 * wager, heads-up or multiway: when the decision the call rules arrive at is a FOLD (whichever branch made it), the
 * fold is priced once more by the flop facing-bet verdict (HorseOmahaFlopFacingBetEv: the hand's showdown share on
 * sampled two-card runouts, every other player priced on the same runouts, the measured flop-call realization
 * scaled by what is left to bet, and, heads-up facing his first bet with chips behind, the two-street tree of
 * HorseOmahaFlopDefenceTree with his turn and river bet rates), against ONE bettor range:
 *   1. his own record of flop wagers of this size (HorseOmahaBetRead, 8 pseudo-bets at people's rate), read against
 *      people's rate in the record's own unit (the record has no pot type, so it is compared with people's pot-blind
 *      cell; an average person's record leaves the re-raised cell where it is);
 *   2. over people's measured re-raised flop wagers of this size (people-only fit, SHOWN hands only, heads-up and
 *      multiway cells apart, a thin per-game cell shrunk toward both games pooled; HorseOmahaPeoplePriorHidden.data);
 *   3. over the equilibrium anchor (the balanced share for the price, 30 pseudo-bets behind the people cell).
 * Where that verdict calls, the Horse calls (the whole-stack call stays a whole-stack call); otherwise the fold
 * stands. It never turns a call into a fold and never makes a raise. The bare-overpair continuation's own priced
 * spot (omahaBareOverpairOopFlopCheck) is left to it, as the flop verdict leaves it.
 *
 * Identity never enters: the same arithmetic for every bettor; the population data is people-only; no unshown card.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { noteFire } from './BrainTelemetry.js';
import { omahaBetSizeBucket } from './HorseOmahaFacingBetEv.js';
import {
  OMAHA_PEOPLE_PRIOR_MAX,
  OMAHA_PEOPLE_PRIOR_MIN,
  omahaFlopBalancedShare,
  omahaPeopleFlopCell,
  omahaPeoplePriorBlend,
  omahaPeoplePriorRecordRatio,
} from './HorseOmahaFacingBetPeoplePrior.js';
import {
  omahaFlopFacingBetEvAnswer,
  type OmahaFlopFacingBetEvRuleContext,
} from './HorseOmahaFlopFacingBetEvRule.js';
import { omahaBetReadOwnCellOf } from './HorseOmahaBetRead.js';
import { omahaFlopBetWasMadeHeadsUp } from './HorseOmahaFlopFacingBetPeopleEquity.js';
import {
  omahaPeoplePriorFlopPotOf,
  omahaPeoplePriorHiddenCell,
} from './HorseOmahaPeoplePriorHidden.js';

/**
 * River cards sampled per turn card of the verdict's count (the verdict's own count samples 12 heads-up). Measured on the
 * 445 audited heads-up flop decisions of the priced flop cap (flop-pp/BUILD.md, speed): 12 rivers p95 9.9 ms per count,
 * 6 rivers 5.2 ms (mean equity difference from 12: 0.012, max 0.051), 3 rivers 2.9 ms (0.017, max 0.066). Here the
 * count runs once more on top of the decision every rule already made, so the decision keeps inside the live speed
 * limit only at 3 (this option's cost law: on 12.7 ms against off 5.5 ms per decision at 3, 20.1 ms at 6).
 */
export const OMAHA_RERAISED_FLOP_FOLD_RIVERS = 3;

type Hist =
  | ReadonlyArray<{ stage?: unknown; seat?: number; action?: string; amount?: number }>
  | null
  | undefined;

/** The option's scope, as the rule reads it (the flop verdict's own spot is checked by the verdict). */
export function omahaReraisedFlopFoldIsPricedInScope(input: {
  enabled: boolean;
  tournament: boolean;
  /** the game variant of the hand */
  variant: string;
  /** hole cards of the deciding Horse: 4 (PLO4) or 5 (PLO5); every other count is out of scope */
  holeCount: number;
  stage: string;
  history: Hist;
}): boolean {
  if (input.enabled !== true || input.tournament) return false;
  if (input.stage !== 'flop') return false;
  const game = String(input.variant ?? '').toLowerCase();
  if (!((game === 'plo4' && input.holeCount === 4) || (game === 'plo5' && input.holeCount === 5)))
    return false;
  return omahaPeoplePriorFlopPotOf(input.history) === 'reraised';
}

export interface OmahaReraisedFlopPeopleShare {
  /** the non-value share priced against this bettor */
  share: number;
  /** people's re-raised cell (null when not measured) and its people evidence */
  people: number | null;
  peopleN: number;
  /** the balanced share for the price, and the people cell blended toward it */
  balanced: number;
  prior: number;
  /** his own shown flop wagers of this size read */
  shown: number;
}

/** His record -> people's re-raised flop cell of this size and field -> the balanced share. */
export function omahaReraisedFlopPeopleShare(input: {
  game: 'plo4' | 'plo5';
  multiway: boolean;
  potFrac: number;
  isRaise: boolean;
  paid: number;
  winnable: number;
  rake: number;
  final: boolean;
  /** his own shown flop wagers of this size (always ignored for a raise), or null */
  record: { shown: number; value: number } | null;
}): OmahaReraisedFlopPeopleShare | null {
  if (!Number.isFinite(input.potFrac) || !(input.potFrac > 0)) return null;
  const balanced = omahaFlopBalancedShare(input.paid, input.winnable, input.rake, input.final);
  if (balanced === null) return null;
  const bucket = input.isRaise ? 'raise' : omahaBetSizeBucket(input.potFrac);
  const cell = omahaPeoplePriorHiddenCell('flop', input.multiway, bucket, {
    game: input.game,
    split: 'reraised',
  }) ?? { n: 0, share: null, nonTop20: null };
  const prior = omahaPeoplePriorBlend({ n: cell.n, share: cell.share }, balanced);
  // His record has no pot type: it is read against people's rate in its own (pot-blind) unit.
  const unit = omahaPeopleFlopCell(input.potFrac, input.isRaise, input.multiway, null);
  const { ratio, shown } = omahaPeoplePriorRecordRatio(
    input.isRaise ? null : input.record,
    unit.nonTop20
  );
  const share = Math.max(OMAHA_PEOPLE_PRIOR_MIN, Math.min(OMAHA_PEOPLE_PRIOR_MAX, prior * ratio));
  if (!Number.isFinite(share)) return null;
  return { share, people: cell.share, peopleN: cell.n, balanced, prior, shown };
}

/**
 * The rule: a flop fold in a re-raised pot becomes a call where the flop verdict, against the people-priced bettor
 * range, calls. Anything but a fold, anything out of scope, and any failure return the decision given.
 */
export function omahaReraisedFlopFoldRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  ctx: OmahaFlopFacingBetEvRuleContext & { tournament: boolean }
): HorseDecision {
  if (decision.action !== 'fold') return decision;
  try {
    if (
      !omahaReraisedFlopFoldIsPricedInScope({
        enabled: true,
        tournament: ctx.tournament,
        variant: String(gs.gameVariant ?? ''),
        holeCount: (player.cards ?? []).length,
        stage: String(gs.stage ?? ''),
        history: gs.actionHistory,
      })
    )
      return decision;
    const game = String(gs.gameVariant ?? '').toLowerCase() === 'plo5' ? 'plo5' : 'plo4';
    const answer = omahaFlopFacingBetEvAnswer(player, gs, {
      mind: ctx.mind,
      telemetry: ctx.telemetry,
      rake: ctx.rake,
      inPosition: ctx.inPosition,
      bareOverpairContinuation: ctx.bareOverpairContinuation,
      flopDefenceTree: true,
      riversPerTurn: OMAHA_RERAISED_FLOP_FOLD_RIVERS,
      pricedShareOf: (spot) => {
        const bettor = (gs.players ?? []).find((p) => p.seat === spot.bettorSeat);
        const record =
          ctx.mind && bettor && !spot.isRaise
            ? omahaBetReadOwnCellOf(bettor.user_id, game, 'flop', spot.potFrac, false, false)
            : null;
        const priced = omahaReraisedFlopPeopleShare({
          game,
          // the field the fit files the wager under: the players still in AT the wager
          multiway:
            spot.callers + spot.allIns + spot.behind > 0 ||
            !omahaFlopBetWasMadeHeadsUp(gs.actionHistory),
          potFrac: spot.potFrac,
          isRaise: spot.isRaise,
          paid: spot.paid,
          winnable: spot.winnable,
          rake: ctx.rake,
          final: spot.final,
          record,
        });
        return priced ? priced.share : null;
      },
    });
    if (!answer) return decision;
    const { spot, verdict } = answer;
    if (!verdict.call) {
      if (ctx.telemetry) noteFire('omaha_reraised_flop_fold_priced_fold');
      return decision;
    }
    if (ctx.telemetry) noteFire('omaha_reraised_flop_fold_priced_call');
    const called: HorseDecision = spot.allIn
      ? { ...decision, action: 'all_in' }
      : { ...decision, action: 'call', amount: spot.paid };
    // the whole-stack call carries no amount key at all
    if (spot.allIn) delete called.amount;
    delete called.continuationGuard;
    return called;
  } catch {
    if (ctx.telemetry) noteFire('omaha_strategy_rule_failed');
    return decision;
  }
}
