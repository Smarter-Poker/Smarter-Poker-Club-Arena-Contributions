/**
 * omahaOpenerFacingThreeBetRealisedPrice (default OFF, read `=== true`; PLO-OWNER lead-13 worker PREFLOP, 2026-12-02).
 *
 * THE SPOT. PLO4/PLO5 cash (tables and Lightning), high only, one board, no bomb pot, not All-In-Or-Fold, preflop. The
 * Horse made the first preflop raise (it opened) and faces exactly one 3-bet, the 3-bettor not all in, chips behind
 * after a call, fold legal; heads-up or multiway. The same spot against every 3-bettor: it never reads whether he is a
 * person or a Horse, and nothing is keyed to one player.
 *
 * WHAT WAS WRONG (lane l12-preflop, PREFLOP-CAUSES.md rank 1): a PLO5 Horse that opened folded to a person's 3-bet 61%
 * out of position where people fold 0% in the same node. The fold rests on fixed realization constants (V53 0.10 / 0.05,
 * fitted once on 88 hands on 2026-10-24; the PLO5 domination 0.06; the maniac 0.03) on top of a realization model whose
 * out-of-position terms were fitted on recorded calls that included Horse-against-Horse pots. Measured on the Horse's own
 * stored cards: its out-of-position calls of PEOPLE's 3-bets realise +0.079 +/- 0.023 of the chips in play ABOVE that
 * model's price (n 243). The first build (lead-12) multiplied the model by a measured factor shrunk to 1 by a hand-set
 * prior and failed its bars; see docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md.
 *
 * WHAT IT DOES. The node's final answer becomes the largest of EV(fold) = 0, EV(call) and EV(the pot-size 4-bet):
 *  - anchor: the priced defence verdict (HorseOmahaPreflopReraiseDefence.omahaPreflopDefenceVerdict): the Horse's exact
 *    cards against the 3-bettor's own measured width, his fold share to a 4-bet over the people prior, the fitted
 *    realization model; NO fixed margin;
 *  - plus, per branch, the realised-chip residual of its own matched class times S (pot after the call + effective
 *    chips behind): a three-level empirical-Bayes estimate (HorseOmahaOpenerThreeBetRealisedPrice.data.ts) over Horse
 *    continues against people's 3-bets: the level (game | side | branch) shrunk to 0 by its standard error, the cell
 *    (heads-up or multiway | equity band | SPR band) shrunk to its level; every weight tau^2 / (tau^2 + SE^2) from the
 *    data, no hand-set prior.
 *  - SUPPORT (lead-13 ruling 2026-12-02, selection bias): a branch's residual was measured only on hands the serving
 *    policy sent down that branch, so it prices a node only inside that branch's own observations: the cell has n >= 2
 *    and the node's equity lies inside the cell's observed equity range. Anywhere else the residual is 0 (the anchor
 *    alone), never the level.
 * In and out of position alike: the out-of-position call is priced like every branch (lead-13 ruling on the measured
 * chips, against the earlier standing opinion "no out-of-position 3-bet/4-bet call builds").
 *
 * Deterministic: the equity sampler is seeded from the cards (no draw from the brain's random stream). Never touches
 * a decision whose cell an aces option already answered (HorseLogic passes that), PLO6, Hold'em or tournaments.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaPreflopDefenceVerdict,
  type OmahaPreflopDefenceVerdict,
} from './HorseOmahaPreflopReraiseDefence.js';
import {
  omahaPreflopReraiseDefenceSpot,
  omahaPreflopReraiserReadOf,
} from './HorseOmahaPreflopReraiseDefenceRule.js';
import { OPENER_THREE_BET_CELLS } from './HorseOmahaOpenerThreeBetRealisedPrice.data.js';

export type OpenerThreeBetBranch = 'call' | 'raise';

/** The matched class key of a node and branch (the table's cell key). */
export function openerThreeBetCellKey(
  variant: string,
  inPosition: boolean,
  branch: OpenerThreeBetBranch,
  multiway: boolean,
  equity: number,
  sprAfter: number
): string {
  const band = Math.min(12, Math.max(8, Math.floor(equity * 20)));
  const spr = sprAfter < 8 ? 0 : sprAfter < 20 ? 1 : 2;
  return `${String(variant).toLowerCase()}|${inPosition ? 'ip' : 'oop'}|${branch}|${multiway ? 'mw' : 'hu'}|${band}|${spr}`;
}

/**
 * The measured residual (share of the chips in play) of a branch at a node, or 0 where the branch has no support of its
 * own there (no cell, fewer than 2 hands, or the node's equity outside the cell's observed range).
 */
export function openerThreeBetResidual(
  cells: Readonly<Record<string, { n: number; post: number; eqMin: number; eqMax: number }>>,
  key: string,
  equity: number
): { rho: number; supported: boolean } {
  const c = cells[key];
  if (!c || !(c.n >= 2) || !(equity >= c.eqMin && equity <= c.eqMax) || !Number.isFinite(c.post))
    return { rho: 0, supported: false };
  return { rho: c.post, supported: true };
}

export interface OmahaOpenerThreeBetPriced {
  decision: HorseDecision;
  /** the anchor verdict (no residual) */
  verdict: OmahaPreflopDefenceVerdict;
  /** the priced EVs in chips after the residuals (null: not a candidate) */
  evCall: number;
  evRaise: number | null;
  supported: { call: boolean; raise: boolean };
  /** the action chosen after the branch scope (fold / call / raise) */
  chosen: 'fold' | 'call' | 'raise';
  inPosition: boolean;
}

const cents = (x: number): number => Math.round(x * 100) / 100;

/** The priced answer in the spot, or null outside it (the standing decision then plays). */
export function omahaOpenerFacingThreeBetRealisedPrice(
  standing: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: { mind: boolean },
  cells: Readonly<
    Record<string, { n: number; post: number; eqMin: number; eqMax: number }>
  > = OPENER_THREE_BET_CELLS
): OmahaOpenerThreeBetPriced | null {
  try {
    if (String(gs.stage ?? '') !== 'preflop') return null;
    const found = omahaPreflopReraiseDefenceSpot(player, gs);
    if (!found || found.spot.preflopRaises !== 2) return null;
    const raises = (gs.actionHistory ?? []).filter(
      (a) =>
        a.stage === 'preflop' &&
        (a.action === 'raise' ||
          a.action === 'bet' ||
          (a.action === 'all_in' && a.isFullRaise !== undefined))
    );
    if (raises.length !== 2) return null;
    if (raises[0]!.seat !== player.seat || raises[1]!.seat !== found.raiserSeat) return null;
    const raiser = (gs.players ?? []).find((p) => p.seat === found.raiserSeat);
    if (!raiser || raiser.is_all_in === true) return null;
    const { spot, heroBet } = found;
    if (!(spot.stack > spot.call + 0.005)) return null;
    // The pot-size 4-bet the engine offers (raise-to, capped by the stack); none when no raise is legal.
    const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
    const allIn = heroBet + spot.stack;
    let raiseTo: number | null = null;
    if (
      Number.isFinite(gs.maxRaiseTo) &&
      (gs.maxRaiseTo as number) > (gs.currentBet || 0) + 0.005 &&
      (!legal || legal.includes('raise') || legal.includes('all_in'))
    )
      raiseTo = Math.min(allIn, gs.maxRaiseTo as number);
    const risk = raiseTo === null ? null : Math.max(0, raiseTo - heroBet);
    const read = omahaPreflopReraiserReadOf(
      found.raiserUserId,
      spot.variant,
      found.dealt,
      opts.mind,
      // identity-free: the people prior of the answer to a 4-bet for every 3-bettor, his own record over it
      { preflopRaises: 2, kind: null }
    );
    // The people prior folds 0 of 196 to a 4-bet (0.0025 after Jeffreys): under 1% the second equity sample of the
    // narrowed range moves nothing but the cost, so it is read as no fold (his own record above 1% is used as it is).
    const readUsed = read.foldToReraise < 0.01 ? { ...read, foldToReraise: 0 } : read;
    const verdict = omahaPreflopDefenceVerdict(
      spot,
      player.cards ?? [],
      player.knownDeadCards ?? [],
      readUsed,
      risk !== null && risk > spot.call + 0.005 ? { risk } : null
    );
    if (!verdict) return null;
    const call = Math.min(spot.call, spot.stack);
    const inPlay =
      spot.pot + call + Math.max(0, Math.min(spot.stack - call, Math.max(0, spot.raiserBehind)));
    const multiway = (spot.othersIn ?? 0) + (spot.playersBehind ?? 0) > 0;
    const res = (b: OpenerThreeBetBranch) =>
      openerThreeBetResidual(
        cells,
        openerThreeBetCellKey(
          spot.variant,
          spot.inPosition,
          b,
          multiway,
          verdict.equity,
          verdict.sprAfter
        ),
        verdict.equity
      );
    const rc = res('call');
    const rr = res('raise');
    const evCall = verdict.evCall + rc.rho * inPlay;
    const evRaise = verdict.evRaise === null ? null : verdict.evRaise + rr.rho * inPlay;
    let chosen: 'fold' | 'call' | 'raise' = 'fold';
    let best = 0;
    if (evCall > best) {
      chosen = 'call';
      best = evCall;
    }
    if (evRaise !== null && raiseTo !== null && evRaise > best) chosen = 'raise';
    let decision: HorseDecision;
    if (chosen === 'fold') {
      decision = { ...standing, action: 'fold' };
      delete decision.amount;
    } else if (chosen === 'call') {
      const callIsAllIn = spot.stack <= spot.call + 0.005;
      decision = callIsAllIn
        ? { ...standing, action: 'all_in' }
        : { ...standing, action: 'call', amount: cents(spot.call) };
      if (callIsAllIn) delete decision.amount;
    } else {
      const to = raiseTo as number;
      decision =
        to >= allIn - 0.005
          ? { ...standing, action: 'all_in' }
          : { ...standing, action: 'raise', amount: cents(to) };
      if (decision.action === 'all_in') delete decision.amount;
    }
    delete decision.continuationGuard;
    return {
      decision,
      verdict,
      evCall,
      evRaise,
      supported: { call: rc.supported, raise: rr.supported },
      chosen,
      inPosition: spot.inPosition,
    };
  } catch {
    return null;
  }
}
