/**
 * SHADOW STAGE FOR THE DARK PLO4/PLO5 CASH OPTIONS (2026-11-20, PLO-OWNER lane SHADOW), AND FOR THE HOLD'EM OPTIONS
 * (2026-11-24, PLO-OWNER lead-6: any registered option that declares an entry, whatever its game).
 *
 * WHY. A dark option cannot be graded offline alone: replays find too few decisions with a person in the hand. The
 * option shadow (HorseOptionShadow.ts, Horse Switch lane) already re-decides a committed decision once with one
 * option flipped and journals the counterfactual, never acting on it. For the options listed here (and only for them)
 * this file fits that shadow to a live trial:
 *  - SCOPE: a listed option is re-decided only in a decision of one of its listed GAMES (optionShadowStageGameOf) and
 *    streets. The games: 4 and 5 (PLO4 / PLO5 cash, table and Lightning; the scope the omaha option game scope reads,
 *    omahaOptionGameOf, exactly as before 2026-11-24), and nlh_cash, nlh_lightning, nlh_tournament (no-limit hold'em,
 *    two hole cards, one board, no bomb pot; tournament by HorseLogic.isTournamentMode's reading, Lightning by the
 *    public memory domain's speed). Never PLO6, PLO8, short deck, fixed limit or a game an entry does not list: there
 *    it is left out before the pick, so it spends no budget.
 *  - ACTED-TIME BUDGET: 50 ms instead of the shadow's 15 ms (most priced Omaha postflop decisions take over 15 ms).
 *  - SAMPLING: a hand with no person dealt in takes at most OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE re-decisions
 *    per worker per clock minute; the rest of the shadow's per-minute budget is left for hands with a person dealt
 *    in. This orders a measurement only: no decision reads it.
 *  - LATENCY BREAKER (automatic self-disable): per option and worker, one re-decision over 150 ms, or three over
 *    50 ms within the last 20, stops that option's re-decisions in this worker until the worker restarts. A
 *    re-decision is charged the time it actually ran (2026-11-23, see optionShadowStageChargedMs): its wall time, or
 *    the worker thread's own CPU time over the same span when that is lower, so a pause of the thread that the
 *    re-decision did not cause (descheduled, waiting) is not charged to the option.
 *  - COMPANIONS: an option that acts only with another option on (the math core's street flag needs omahaMathCore)
 *    is re-decided with the companion true as well when it is flipped to true.
 *  - WHAT A TRIAL SHOWS (2026-11-24): besides option_shadow_<option>_<changed|same>_seen, a staged re-decision in a
 *    hold'em game that changed the action counts its direction, option_shadow_<option>_dir_<from>_to_<to>_seen (or
 *    _dir_size_seen when only the amount moved; + _person_seen with a person dealt in), and its time is noted per
 *    game, latency scope option_shadow_stage_redecide_game_<plo4|plo5|nlh_cash|nlh_lightning|nlh_tournament>, beside
 *    the scope option_shadow_stage_redecide it always had. Since 2026-11-27 a changed PLO re-decision counts the same
 *    direction counters and its street x size cell (optionShadowStagePloDirectionKeys), and every stage skip, slow
 *    re-decision and trip is also counted per option (optionShadowStageOptionSkipKeys), so up to
 *    OPTION_SHADOW_STAGE_MAX_ROWS rows in shadow are read apart.
 *
 * REGISTERING AN OPTION (one line). Add `<option>: holdemStage(['nlh_cash', 'nlh_lightning'], ['flop'])` (or an
 * Omaha entry) to OPTION_SHADOW_STAGE. A registered option whose name says it is priced (/pric/i) and that takes
 * shadow or on_shadow must be listed there or in OPTION_SHADOW_STAGE_UNSTAGED with the reason it cannot be staged:
 * the law aPricedOptionDeclaresAShadowStageEntry.law.test.ts fails otherwise (optionShadowStageRegistrationGaps).
 *
 * TIMING (2026-11-20, VERIFIER V52). Nothing of a staged re-decision runs before the answer is sent: up to the
 * FAST_RESULT the worker does exactly what it does with no row, and reads no seat of the table for the stage. After
 * the answer the pick is handed over; when its job has ended it is dropped at once if any request is waiting,
 * otherwise it is put on the worker's one lane behind an event-loop turn and starts only if the worker is still idle
 * and no job has started since its decision (the Horse memory is what the decision left). The stage's gates (acted
 * time, governor scale, breaker, Horse-only cap, the shared per-minute budget) are taken then. Its receipt cannot
 * ride in its own decision's journal record (already written). It adds NO journal record kind (an engine of an older
 * release rejects an unknown kind, and after a rollback would meet it in a segment): it is held in the worker (at
 * most 8, older ones dropped and counted option_shadow_stage_receipt_dropped_seen) and rides in the NEXT decision
 * record that worker journals, field `stagedOptionShadowReceipts`: [{ decisionKey, requestId, decisionTimeMs,
 * receipt }], each naming the decision it re-decided. A reader joins on decisionKey. Receipts held when a worker
 * stops are lost (a measurement sample, never a decision). What remains: a request that arrives WHILE a
 * re-decision is running waits for it to end (at most one re-decision; the breaker bounds how long and how often).
 *
 * WHAT IT NEVER DOES. It runs after the acted decision is final and changes nothing of it (the law
 * aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts, PLO4 cash, NLH cash, Lightning and tournament). It
 * adds no row, no state and no setting: a listed option is staged by the same `shadow` row as any option. With no
 * listed option in shadow nothing here runs past a name lookup. It reads no hole card value, no opponent identity
 * and no person/Horse fact for any decision. (RARE-SPOT ADMISSION, 2026-12-01: an entry's `eligible` check reads the
 * deciding Horse's OWN hole cards and the public state after the answer, to order a measurement; never another
 * seat's cards, and nothing decides on it.)
 */
import { omahaOptionGameOf, type OmahaOptionGame } from './HorseOmahaOptionGameScope.js';
import { v81StreetWager, type V81Action } from './HorseOmahaBigBetCalls.js';
import {
  omahaAcesCommittedReraiseRule,
  omahaAcesFoldCommittedReraiseRule,
} from './HorseOmahaAcesCommittedReraise.js';
import { isHoldemPremiumFacingThreeBetPreflop } from './HorseHoldemPremiumAggression.js';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

/** A hold'em game of the stage: no-limit hold'em cash table, cash Lightning, or a tournament. */
export type OptionShadowStageHoldemGame = 'nlh_cash' | 'nlh_lightning' | 'nlh_tournament';
/** A bomb-pot game of the stage: PLO5 cash two-board bomb pot (X-C1). */
export type OptionShadowStageBombPotGame = 'plo5_bomb_pot';
/** A game of the stage: 4 = PLO4 cash, 5 = PLO5 cash (table and Lightning), PLO5 2-board bomb pot, or a hold'em game. */
export type OptionShadowStageGame =
  | OmahaOptionGame
  | OptionShadowStageBombPotGame
  | OptionShadowStageHoldemGame;
export const OPTION_SHADOW_STAGE_GAMES: readonly OptionShadowStageGame[] = Object.freeze([
  4,
  5,
  'plo5_bomb_pot',
  'nlh_cash',
  'nlh_lightning',
  'nlh_tournament',
] as const);

export interface OptionShadowStageEntry {
  /** The games the option is re-decided in (OptionShadowStageGame). */
  readonly games: readonly OptionShadowStageGame[];
  /** The streets it is re-decided on (gameState.stage); absent = every street. */
  readonly streets?: readonly string[];
  /** Options passed true with it when it is flipped to true. */
  readonly companions?: readonly string[];
  /**
   * RARE-SPOT ADMISSION (2026-12-01, PLO-OWNER lead-12 lane INFRA): "could this option act at this node?" A cheap,
   * pure check on the answered decision (the deciding Horse's own seat, the public table state and the acted
   * answer), run only after the answer is sent. A pick it holds for is admitted ahead of the Horse-only cap and the
   * shared per-minute budget and survives a backlog (optionShadowStageEligibleOf). Absent: no such admission.
   */
  readonly eligible?: OptionShadowStageEligible;
}
/** The acted answer an eligibility check reads (the decision as answered, its receipts included). */
export type OptionShadowStageActed = { readonly action: string; readonly amount?: number | null };
/** True when the option could act at this node on this answer. Never throws to the stage (a throw reads false). */
export type OptionShadowStageEligible = (
  player: unknown,
  gameState: unknown,
  acted: OptionShadowStageActed
) => boolean;
export type OptionShadowStageTable = Readonly<Record<string, OptionShadowStageEntry>>;

const PLO4_PLO5: OptionShadowStageEntry = Object.freeze({ games: Object.freeze([4, 5] as const) });

/** A hold'em entry in one line: its games and, when it acts on some streets only, those streets. */
export function holdemStage(
  games: readonly OptionShadowStageHoldemGame[],
  streets?: readonly string[]
): OptionShadowStageEntry {
  return Object.freeze({
    games: Object.freeze([...games]),
    ...(streets ? { streets: Object.freeze([...streets]) } : {}),
  });
}

/**
 * The staged options. A name the registry does not hold, or that does not take shadow there, is inert (the shadow
 * only ever picks a registered option in shadow or on_shadow). omahaOpponentLifetimeHud is NOT listed: in shadow
 * nothing arms its lifetime record, so a flipped re-decision would read "same" falsely. The math core's street flags
 * were taken out on 2026-11-20 (VERIFIER V59: a re-decision with the core cost 50-125 ms on PLO5 postflop, and a
 * request arriving on the same worker would wait behind it). omahaMathCorePlo5Flop returns on 2026-11-21 (lead-2
 * order, lane CORE-POOLED-3) because that cost is now lower: the core's 2+3 evaluator is table driven and it does no
 * work on a street whose flag is off, so a PLO5 flop decision with the core on costs p50 14.0 / p95 28.8 / max 39.9 ms
 * in all (added p50 11.5 / p95 26.5 ms; CRITERIA-CORE-POOLED-3-LATENCY-AMEND run, load 16), under the breaker's 50 ms
 * slow line. It is staged on PLO5 flop only, with omahaMathCore as its companion (the street flag acts only with it).
 * The other core street flags stay out. Like every listed name it re-decides only once its registry entry takes
 * shadow (a release-default classification, a separate switch-list change).
 */
/**
 * RARE-SPOT ADMISSION CHECKS (2026-12-01, PLO-OWNER lead-12 lane INFRA). Each asks the option's OWN rule, switched on,
 * whether it would change the answered decision: the exact "could it act here" with no second definition to drift.
 * The aces rules are pure (no opponent memory, no random draw, no equity sampling: HorseOmahaAcesCommittedReraise.ts)
 * and read the deciding Horse's own cards, the public action history, chips and seats only. A rule returns the same
 * object when it does not act.
 */
function acesCallEligible(
  player: unknown,
  gameState: unknown,
  acted: OptionShadowStageActed
): boolean {
  if (acted.action !== 'call') return false;
  return (
    omahaAcesCommittedReraiseRule(
      acted as { action: string; amount?: number | null },
      player as SeatPlayer,
      gameState as HorseGameStateV2,
      true
    ) !== acted
  );
}
function acesFoldEligible(
  player: unknown,
  gameState: unknown,
  acted: OptionShadowStageActed
): boolean {
  if (acted.action !== 'fold') return false;
  return (
    omahaAcesFoldCommittedReraiseRule(
      acted as { action: string; amount?: number | null },
      player as SeatPlayer,
      gameState as HorseGameStateV2,
      true
    ) !== acted
  );
}
function premiumFourBetOneSizeEligible(
  player: unknown,
  gameState: unknown,
  _acted: OptionShadowStageActed
): boolean {
  const p = player as SeatPlayer | null | undefined;
  const gs = gameState as HorseGameStateV2 | null | undefined;
  if (!p || !gs) return false;
  return isHoldemPremiumFacingThreeBetPreflop({
    gameVariant: gs.gameVariant,
    bettingStructure: (gs as { bettingStructure?: string }).bettingStructure,
    multiBoard: Boolean(
      (gs.boardCount ?? 1) !== 1 || gs.communityCards2?.length || gs.communityCards3?.length
    ),
    bombPot: gs.bombPot === true,
    stage: String(gs.stage ?? ''),
    board: Array.isArray(gs.communityCards) ? gs.communityCards : [],
    hero: p,
    players: Array.isArray(gs.players) ? gs.players : [],
    pot: Number(gs.pot ?? 0),
    currentBet: Number(gs.currentBet ?? 0),
    bigBlind: Number(gs.bigBlind ?? 0),
    actionHistory: Array.isArray(gs.actionHistory) ? gs.actionHistory : [],
  });
}

export const OPTION_SHADOW_STAGE: OptionShadowStageTable = Object.freeze({
  // OPPONENT-HUD-9 2026-11-21: the lifetime-HUD consumer re-decides postflop (its only scope) while the store option is
  // on and has attached the packet; with the store off no packet exists and the re-decision reads "same" (no reads).
  omahaOpponentLifetimeHudDecides: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
    companions: Object.freeze(['omahaOpponentLifetimeHud']),
  }),
  // PLO-OWNER lead-4 B4 2026-11-21: priced six-max preflop read on lifetime HUD cells
  omahaPreflopReadIsPricedFromLifetime: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
    companions: Object.freeze(['omahaOpponentLifetimeHud']),
  }),
  omahaBetSizeIsPricedForTheRange: PLO4_PLO5,
  omahaRiverCheckedToBetIsMeasured: PLO4_PLO5,
  omahaRiverFirstToActBetIsPriced: PLO4_PLO5,
  omahaFlopBetIsPricedOnHisResponse: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaFourBetFoldPricedCall: PLO4_PLO5,
  // PLO lead-6 2026-11-24: preflop facing a 3-bet or more only
  omahaReraisedPotCallIsPriced: PLO4_PLO5,
  omahaReraisedPotReraiseIsPriced: PLO4_PLO5,
  // lead-8 lane preflop 2026-11-27: preflop facing a 3-bet or more only
  omahaReraisedPotFoldReraiseIsPriced: PLO4_PLO5,
  // lead-8 lane limprr 2026-11-27: preflop only (a first-in limp, and the Horse's own limp facing one raise)
  omahaLimpReraiseVsIsoRaiser: PLO4_PLO5,
  // PLO-OWNER lead-11 lane aces 2026-11-29: preflop only (a call of aces facing a 3-bet or more)
  omahaAcesReraiseWhenCommitted: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
    // RARE-SPOT ADMISSION (lead-12 INFRA 2026-12-01): eligible where its own rule would turn the answered call
    eligible: acesCallEligible,
  }),
  // PLO-OWNER lead-11 lane aces-folds 2026-11-29: preflop only (a fold of aces facing a 3-bet or more, heads-up)
  omahaAcesFoldReraisesWhenCommitted: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
    // PAIR (lead-12 2026-12-01): it acts only with the call rule on
    companions: Object.freeze(['omahaAcesReraiseWhenCommitted']),
    // RARE-SPOT ADMISSION (lead-12 INFRA 2026-12-01): about 1 in 2,400 preflop picks; eligible where its own rule
    // would turn the answered fold (aces, facing a 3-bet or more, heads-up, the commit zone)
    eligible: acesFoldEligible,
  }),
  // PLO-OWNER lead-13 worker PREFLOP 2026-12-02: preflop only, the Horse opened and faces one 3-bet
  omahaOpenerFacingThreeBetRealisedPrice: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
  }),
  // PLO-LEAD-6 2026-11-24: acts only preflop, facing one open out of position
  omahaOopReraiseRangeHoldsVsReraise: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
  }),
  // PLO-LEAD-6 2026-11-24: the same spot, reading the opener's own record
  omahaOopReraiseRangeReadsOpenerRecord: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
  }),
  // PLO lead-7 2026-11-26: the position term of the priced call of a re-raise, preflop only
  omahaReraisedPositionVsEveryoneToAct: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop']),
  }),
  omahaStabDefenceIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  // PLO-OWNER lead-6 2026-11-24: each acts only on the postflop streets listed (the facing-bet verdicts and the
  // multiway value bet), so none is re-decided preflop or on another street.
  omahaFacingBetRangeIsMeasuredByLine: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaFacingBetIndifferenceCalls: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaFlopRealizationIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaFacingBetMinimumDefencePrior: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaFacingBetPriorIsPeopleMeasured: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaFlopPressureCapIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaFlopFacingBetEquityIsPeoplePriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  // lead-14 BOMBPOT 2026-12-03 + X-C1: PLO5 two-board cash bomb pots, facing a wager on every street
  omahaBombPotFacingBetIsPriced: Object.freeze({
    games: Object.freeze(['plo5_bomb_pot'] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaReraisedFlopFoldIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaReraisedFlopFoldIsRealisedPrice: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  // lead-11 lane l11-river 2026-11-29: the heads-up single-raised turn value bet priced beside the check (turn only)
  omahaStrongHandCheckIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
  }),
  omahaFacingBetFieldIsJoint: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaMultiwayFieldIsPeopleMeasured: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaPeoplePriorCountsHiddenBets: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  omahaRiverRecordCountsMuckedBets: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
    companions: Object.freeze(['omahaFacingBetEv', 'omahaFacingBetPriorIsPeopleMeasured']),
  }),
  omahaHiddenBetsArePricedAsGiveUps: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
    // PAIR (lead-12 2026-12-01): it acts only with A and B on
    companions: Object.freeze([
      'omahaPeoplePriorCountsHiddenBets',
      'omahaTurnFacingBetPriorIsLineSplit',
    ]),
  }),
  omahaRiverBetPriorIsPotTypeSplit: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaRiverBetPriorReadsHisFrequency: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  // 2026-12-06 horse-recency: PLO4/PLO5 cash recency & regime-shift adaptation
  omahaOwnRecordIsRecencyWeighted: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaRiverFreqIsRecencyBlended: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
    companions: Object.freeze(['omahaFacingBetEv', 'omahaFacingBetPriorIsPeopleMeasured']),
  }),
  omahaRiverOpeningIsRecencyAndRaisePriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
    companions: Object.freeze([
      'omahaRiverValueBetInPositionIsPriced',
      'omahaRiverBluffIsPricedOnBlockers',
      'omahaRiverBluffIsPricedOnPeopleFolds',
    ]),
  }),
  // 2026-12-06 horse-recency-wave2: PLO4/PLO5 cash size-tell, HUD recency, realization, elasticity, seat-rel
  omahaSmallBetRangeIsProtected: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  omahaHudReadsAreRecencyBlended: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop', 'flop', 'turn', 'river']),
    companions: Object.freeze(['omahaOpponentLifetimeHud']),
  }),
  omahaDeepTurnRealizationIsDynamic: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
    companions: Object.freeze(['omahaFacingBetEv']),
  }),
  omahaBetSizeReadsFoldElasticity: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaSeatRelativeAggressionIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['preflop', 'flop']),
  }),
  // 2026-12-06 Mandate #1: game-agnostic core math-EV determinism across PLO4/PLO5 cash and NLH cash/Lightning/tournaments
  horseCoreEvIsDeterministic: Object.freeze({
    games: Object.freeze([4, 5, 'nlh_cash', 'nlh_lightning', 'nlh_tournament'] as const),
  }),
  // 2026-12-04 lead-14 PREFLOPROLL: no preflop coin flips in PLO4/PLO5/NLH cash (tables and Lightning), preflop only
  preflopDecisionIsDeterministic: Object.freeze({
    games: Object.freeze([4, 5, 'nlh_cash', 'nlh_lightning'] as const),
    streets: Object.freeze(['preflop']),
  }),
  omahaRiverCheckedTurnBetReadsHisLineFrequency: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  // lead-14 2026-12-04 (lane AGGREAD): the facing-wager call priced two-sided on his lifetime wager frequency
  opponentWagerFrequencyPricesTheCall: Object.freeze({
    games: Object.freeze([4, 5, 'nlh_cash', 'nlh_lightning'] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaFacingBetOwnRecordPricesBothWays: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaFacingBetOwnRecordPosteriorPrices: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaMultiwayCallNeedsNutShare: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaBareOverpairContinuationIsPeoplePriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaGiveUpPricedTurnCallIsAtIndifference: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
  }),
  omahaTurnCheckedFlopRecordIsLineCell: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
  }),
  // lead-15 FIND15 2026-12-05: token-price facing-bet equity on a node-keyed stream (PLO4/PLO5, every postflop street)
  omahaCheapCallEquityIsNodeKeyed: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaPeopleTablesArePerPlayer: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaTurnBetPriorIsPotTypeSplit: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
    // PAIR (lead-12 2026-12-01): it acts only inside #12116's price (heads-up) and B's (multiway)
    companions: Object.freeze(['omahaFacingBetPriorIsPeopleMeasured']),
  }),
  omahaRecordReadsItsOwnCell: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaTurnFacingBetPriorIsLineSplit: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn']),
    // PAIR (lead-12 2026-12-01): it acts only with A on
    companions: Object.freeze(['omahaPeoplePriorCountsHiddenBets']),
  }),
  omahaMultiwayRiverBetPriorIsPeopleMeasured: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaMultiwayValueBetIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaRiverBetFoldIsHisRecord: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaRiverBetFoldIsPeopleMeasured: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaRiverBetCheckIsHisRecord: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  // PLO-OWNER lead-7 2026-11-26: each acts only on a heads-up river check (nothing to call)
  omahaRiverValueBetInPositionIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaRiverBluffIsPricedOnBlockers: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  // PLO-OWNER lead-7 lane plo-bluffs 2026-11-26: acts only on a heads-up check with nothing to call (its two turn
  // siblings were retired off-only 2026-11-29 and leave the stage)
  omahaRiverBluffIsPricedOnRangeAdvantage: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  // PLO-OWNER lead-9 lane underbluff 2026-11-27: acts only on a multiway river check with nothing to call
  omahaMultiwayRiverBluffIsPricedOnBlockers: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaFourWayPlusRiverBluffIsPricedOnBlockers: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  // PLO-OWNER lead-11 lane bluff 2026-11-29: acts only on a decision with nothing to call where a bluff roll yields
  omahaRiverBluffRollIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
    // PAIR (lead-12 2026-12-01): it acts only with its math leg on, so its shadow re-decides with C true
    companions: Object.freeze(['omahaRiverBluffIsPricedOnPeopleFolds']),
  }),
  omahaFlopTurnBluffIsLinePriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  // PLO-OWNER lead-12 lane value 2026-12-01: the raise prices facing a wager (flop, turn, river)
  omahaRaiseFoldIsPeopleMeasured: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaRiverBluffIsPricedOnPeopleFolds: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaFlopTurnBluffRollIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  // PLO-OWNER lead-12 lane random 2026-12-01: the persona and plan rolls (nothing to call, flop/turn)
  // PLO-OWNER lead-12 worker FACERAISE 2026-12-01: a heads-up flop/turn fold facing a raise of the Horse's own wager
  omahaRaisedOwnBetReadsRaiserRecord: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  omahaBarrelPlanRollIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  // PLO-OWNER lead-14 lane MCSEED 2026-12-04: every postflop Monte Carlo estimate seeded by the node (HorseEval
  // ESTIMATE_SITE); staged in every game and street it acts in so the slow-tail laws time it node by node
  horseEstimatesAreSeededPerNode: Object.freeze({
    games: Object.freeze([4, 5, 'nlh_cash', 'nlh_lightning', 'nlh_tournament'] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  // PLO-OWNER lead-12 VALUE2 2026-12-01: the V7 thin-value roll (nothing to call, heads-up flop/turn)
  omahaThinValueBetIsPricedOnContinuingRange: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  // PLO-OWNER lead-13 RANDVAL 2026-12-03: the value-class rolls (heads-up, every street, nothing to call or facing a wager)
  omahaValueRollIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  omahaRiverTripsBoardBoatIsNotNutClass: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaFlopRaiseIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaCbetRaiseIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop']),
  }),
  omahaBigBetSizeIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn', 'river']),
  }),
  // PLO-OWNER lead-5 2026-11-22: the first acts only on the turn and river facing a wager, the second only on
  // the river (the boat stage it follows is a river stage), so neither is re-decided on another street.
  omahaPricedRaiseNeverMakesNonNutRaise: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['turn', 'river']),
  }),
  omahaLateFlattenedCallIsPriced: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['river']),
  }),
  omahaBigDrawBetIsPricedOnHisResponse: Object.freeze({
    games: Object.freeze([4, 5] as const),
    streets: Object.freeze(['flop', 'turn']),
  }),
  omahaMathCorePlo5Flop: Object.freeze({
    games: Object.freeze([5] as const),
    streets: Object.freeze(['flop']),
    companions: Object.freeze(['omahaMathCore']),
  }),
  // PLO-OWNER lead-6 2026-11-24 (HOLD'EM SHADOW): the hold'em options meant to be trialled, each in the games and
  // streets it acts in (its switch scope). Open branches add theirs here, one line each.
  // NLH cash (table and Lightning), heads-up postflop
  holdemValueAndCallsArePriced: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['flop', 'turn', 'river']
  ),
  // hold'em tournaments: preflop all-in calls and postflop calls facing a jam (every street)
  holdemTournamentAllInCallIsPriced: holdemStage(['nlh_tournament']),
  // hold'em tournaments preflop: a blind facing a non-all-in open (heads-up and three or more dealt) and a non-all-in
  // re-raise after the Horse's own raise or a committing raise (the raise defence wiring acts preflop only)
  holdemTournamentHeadsUpBigBlindDefenceIsPriced: holdemStage(['nlh_tournament'], ['preflop']),
  holdemTournamentBlindDefenceIsPriced: holdemStage(['nlh_tournament'], ['preflop']),
  holdemTournamentCommittedRaiseIsPriced: holdemStage(['nlh_tournament'], ['preflop']),
  // plo-lead7 tourney-postflop 2026-11-26: the tournament bluff after the flop, heads-up in the pot, not facing a wager
  holdemTournamentRiverBluffIsPriced: holdemStage(['nlh_tournament'], ['river']),
  // lead-14 MTTBET 2026-12-04: the NLH tournament first bet of every street priced on people's measured fold
  holdemTournamentFirstBetIsPricedOnPeople: holdemStage(['nlh_tournament'], ['flop', 'turn']),
  // lead-15 FIND15 2026-12-05: NLH preflop premium 4-bet over a 3-bet at the one rule-2 size.
  // RARE-SPOT ADMISSION (2026-12-08): ~0.13% of NLH preflop picks (QQ+/AK facing exactly a 3-bet), so admit ahead
  // of Horse-only/backlog skips using HorseHoldemPremiumAggression's own pure predicate.
  holdemPremiumFourBetIsOneSize: Object.freeze({
    games: Object.freeze(['nlh_cash', 'nlh_lightning', 'nlh_tournament'] as const),
    streets: Object.freeze(['preflop']),
    eligible: premiumFourBetOneSizeEligible,
  }),
  // 2026-12-06 registration: deterministic EV monster slowplay pricing replacing V2-slowplay coin flip (NLH flop/turn)
  horseSlowplayIsPriced: holdemStage(
    ['nlh_cash', 'nlh_lightning', 'nlh_tournament'],
    ['flop', 'turn']
  ),
  holdemTournamentTurnBluffIsPriced: holdemStage(['nlh_tournament'], ['turn']),
  // 2026-12-06 NLH tournament Burls & Wave-2 parity + short-stack/PKO + ICM table-shared cache + aggression registration
  holdemTournamentPostflopParityIsPriced: holdemStage(
    ['nlh_tournament'],
    ['flop', 'turn', 'river']
  ),
  holdemTournamentShortStackAndBountyIsPriced: holdemStage(
    ['nlh_tournament'],
    ['preflop', 'flop', 'turn', 'river']
  ),
  holdemTournamentIcmCacheIsTableShared: holdemStage(
    ['nlh_tournament'],
    ['preflop', 'flop', 'turn', 'river']
  ),
  holdemTournamentAggressionIsPriced: holdemStage(['nlh_tournament'], ['flop', 'turn', 'river']),
  // NLH cash preflop facing a single open (the V85/V87 defence path reads it at cash tables, Lightning included)
  cashDefenceTrimColdCalls: holdemStage(['nlh_cash', 'nlh_lightning'], ['preflop']),
  // plo-lead7 2026-11-25: the opening side of NLH cash, heads-up, not facing a wager (value: every postflop street;
  // bluff: turn and river)
  holdemOpeningValueBetIsPriced: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['flop', 'turn', 'river']
  ),
  holdemOpeningBluffIsPriced: holdemStage(['nlh_cash', 'nlh_lightning'], ['turn', 'river']),
  // plo-lead7 2026-11-26: the first bet of the turn or river against two or more opponents (NLH cash)
  holdemMultiwayOpeningBluffIsPriced: holdemStage(['nlh_cash', 'nlh_lightning'], ['turn', 'river']),
  holdemMultiwayOpeningValueBetIsPriced: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['turn', 'river']
  ),
  // lead-8 2026-11-27: the NLH cash heads-up river bluff priced on people's river fold (river only)
  holdemRiverBluffIsPricedOnPeople: holdemStage(['nlh_cash', 'nlh_lightning'], ['river']),
  // lead-9 2026-11-27: a fold facing the first bet of a heads-up NLH cash river re-priced on people's river bets
  holdemRiverFacingBetPriorIsPeopleMeasured: holdemStage(['nlh_cash', 'nlh_lightning'], ['river']),
  // lead-11 2026-11-29: inside the river facing-bet prior's price, the margin is the error of the price's mean
  holdemRiverFacingBetMarginIsPeopleMeanError: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['river']
  ),
  // lead-9 2026-11-27: the NLH cash heads-up turn bluff after a checked flop priced on people's turn fold (turn only)
  holdemTurnBluffIsPricedOnPeople: holdemStage(['nlh_cash', 'nlh_lightning'], ['turn']),
  // 2026-12-03 lead-14 VALUE-RANDVAL: the flop c-bet roll and the heads-up pure-bluff roll, every street (NLH cash only)
  holdemBluffRollIsPricedOnPeople: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['flop', 'turn', 'river']
  ),
  // 2026-12-03 lead-14 NLHFLOP: the NLH cash heads-up flop first bet (five flop coin flips) priced; flop only
  holdemFlopFirstBetIsPriced: holdemStage(['nlh_cash', 'nlh_lightning'], ['flop']),
  // lead-10 2026-11-28: a fold facing a heads-up NLH cash turn stab after a checked flop priced with a river plan, and
  // the plan's river call facing that bettor's river bet
  holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['turn', 'river']
  ),
  // 2026-12-06 NLH cash Burls / Wave-2 parity: two-sided turn/river facing-bet & facing-raise defence with recency
  holdemFacingBetIsTwoSidedAndRecencyPriced: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['turn', 'river']
  ),
  // 2026-12-08 PLO lead-16 holdem-honest-v2: the facing bet or raise priced on the bettor's own evidence, turn planned
  holdemFacingBetIsPlannedOnOwnEvidence: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['turn', 'river']
  ),
  // 2026-12-06 NLH cash Wave-2 adaptation parity: preflop EV light 3-bet, all-lines turn bluffs, elasticity, small-bet,
  // deep turn realization and seat-relative IP/OOP aggression
  holdemCashAdaptationParityIsPriced: holdemStage(
    ['nlh_cash', 'nlh_lightning'],
    ['preflop', 'flop', 'turn', 'river']
  ),
});

/**
 * THE PRICED OPTIONS THAT ARE NOT STAGED, AND WHY (2026-11-24). A registered option whose name says it is priced and
 * that takes shadow or on_shadow is either in OPTION_SHADOW_STAGE or here (optionShadowStageRegistrationGaps). These
 * keep the inline option shadow (15 ms acted budget, re-decided before the answer, no breaker), exactly as before.
 */
const PREDATES =
  'listed before the staging rule (2026-11-24): keeps the inline option shadow until its lane adds an entry and measures its re-decision cost';
const PLO6 =
  'a PLO6 option: PLO6 is not a game of the stage (its re-decision cost is not measured)';
const EVERY_GAME =
  'acts in every game: an entry would have to list every game, and its re-decision cost is not measured outside hold-em';
export const OPTION_SHADOW_STAGE_UNSTAGED: Readonly<Record<string, string>> = Object.freeze({
  tokenCallPrice: EVERY_GAME,
  callDeductionPricing: EVERY_GAME,
  omahaPreflopReraiseDefencePricedInPosition: PREDATES,
  omahaReraisedCallVsRaisePriced: PREDATES,
  omahaPreflopJamFacingReraiseIsPriced: PREDATES,
  omahaPairedBoardFoldRespectsPrice: PREDATES,
  omahaTurnStabDefenceIsPriced: PREDATES,
  omahaRiverBluffCatchIsPriced: PREDATES,
  // the inline-shadow fixture of anOptionInShadowNeverChangesTheActedDecision.test.ts and the staged fixture of
  // aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts (which stages it by its own table)
  omahaTurnRiverRaiseIsPriced: 'the inline shadow test fixture: ' + PREDATES,
  omahaDrawRaiseIsPriced: PREDATES,
  omahaOopTurnBarrelIsPriced: PREDATES,
  omahaPressureIsPriced: PREDATES,
  omahaBigBetCallsArePriced: PREDATES,
  omahaUnderpairMultiwayIsPriced: PREDATES,
  omahaSampledRaiseIsPricedAtEverySize: PREDATES,
  omahaTurnSetSizeIsPriced: PREDATES,
  omahaBlockerBluffIsPriced: PREDATES,
  omahaPricedInLightning: PREDATES,
  plo6ManiacPriceRefusalToRangePlay: PLO6,
  plo6RiverBluffIsPricedOnPeopleFolds: PLO6,
  plo6FacingBetIsPricedV2: PLO6,
  plo6FacingBetIsLinePriced: PLO6,
  holdemRiverFullHouseValueIsPriced: PREDATES,
  huBbDefendsUnreadToPrice: PREDATES,
});

/** A priced option by name: the options the registration law holds to a stage entry or a stated reason. */
export const OPTION_SHADOW_STAGE_PRICED_NAME = /pric/i;

/**
 * The registration gaps: every registered option that takes shadow or on_shadow and is priced by name (or is
 * staged) must be staged or have a stated reason, never both; a staged or reasoned name must not be off-only.
 * Empty when the registration holds.
 */
export function optionShadowStageRegistrationGaps(
  registry: ReadonlyArray<{ readonly name: string; readonly states: readonly string[] }>,
  table: OptionShadowStageTable = OPTION_SHADOW_STAGE,
  unstaged: Readonly<Record<string, string>> = OPTION_SHADOW_STAGE_UNSTAGED
): string[] {
  const gaps: string[] = [];
  const byName = new Map(registry.map((e) => [e.name, e]));
  for (const e of registry) {
    const shadowable = e.states.includes('shadow') || e.states.includes('on_shadow');
    if (!shadowable || !OPTION_SHADOW_STAGE_PRICED_NAME.test(e.name)) continue;
    const staged = Object.hasOwn(table, e.name);
    const reason = Object.hasOwn(unstaged, e.name) ? String(unstaged[e.name] ?? '').trim() : null;
    if (!staged && reason === null)
      gaps.push(
        `${e.name}: a priced option declares a shadow stage entry or states why it cannot be staged`
      );
    if (staged && reason !== null) gaps.push(`${e.name}: both staged and listed as not staged`);
    if (reason === '') gaps.push(`${e.name}: the reason it cannot be staged is empty`);
  }
  for (const name of Object.keys(unstaged)) {
    const e = byName.get(name);
    if (!e) gaps.push(`${name}: listed as not staged but not registered`);
    else if (!e.states.includes('shadow') && !e.states.includes('on_shadow'))
      gaps.push(`${name}: listed as not staged but takes neither shadow nor on_shadow`);
  }
  for (const [name, entry] of Object.entries(table)) {
    if (entry.games.length === 0) gaps.push(`${name}: a stage entry lists no game`);
    for (const g of entry.games)
      if (!OPTION_SHADOW_STAGE_GAMES.includes(g))
        gaps.push(`${name}: unknown stage game ${String(g)}`);
  }
  return gaps;
}

/** The acted decision may have taken this long and a listed option is still re-decided. */
export const OPTION_SHADOW_STAGE_ACTED_BUDGET_MS = 50;
/** A staged re-decision over this is a slow one. */
export const OPTION_SHADOW_STAGE_SLOW_MS = 50;
/** One staged re-decision over this disables the option in this worker at once. */
export const OPTION_SHADOW_STAGE_HARD_MS = 150;
/** This many slow ones within the last OPTION_SHADOW_STAGE_WINDOW disable it. */
export const OPTION_SHADOW_STAGE_SLOW_STRIKES = 3;
export const OPTION_SHADOW_STAGE_WINDOW = 20;
/** Staged re-decisions per worker per clock minute in hands with no person dealt in. */
export const OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE = 2;
/**
 * RARE-SPOT ADMISSION (2026-12-01, PLO-OWNER lead-12 lane INFRA). WHY: a hand with no person dealt in got at most
 * OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE staged re-decisions per worker per minute, and a staged pick was dropped
 * whenever a request was waiting, so about 74% of an option's in-scope picks were never re-decided (aces-fold shadow
 * 11:06-13:40Z Dec 1: 539 re-decided, 1,754 Horse-only skips, 92 backlog skips). An option whose spot is about 1 in
 * 2,400 preflop picks (omahaAcesFoldReraisesWhenCommitted) showed 0 changed in 3 hours: its target spots were among
 * the skipped, and its shadow bar could not be measured. WHAT: a pick whose option declares `eligible` and holds for
 * the answered decision is
 *  - picked ahead of the other options of that decision (rotation among the eligible ones only);
 *  - admitted ahead of the Horse-only cap and the shared per-minute budget (it spends neither), under its own hard
 *    ceiling of OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE per worker per clock minute;
 *  - held, not dropped, when work is waiting (at most OPTION_SHADOW_STAGE_ELIGIBLE_HELD per worker, the oldest dropped
 *    and counted; at most OPTION_SHADOW_STAGE_ELIGIBLE_HELD_TTL_MS old) and re-decided at the worker's next idle
 *    moment. A held pick re-decided after other jobs ran reads the decision's own frozen read frame (the second look's
 *    original reads), never the live memory.
 * Unchanged: nothing runs before the answer, nothing runs while a request is waiting, the acted-time budget, the
 * governor scale check and the latency breaker (self-disable) hold for every pick.
 */
export const OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE = 6;
export const OPTION_SHADOW_STAGE_ELIGIBLE_HELD = 2;
/** The second look's own read TTL (HorseDecisionWorkerRuntime.SECOND_LOOK_READ_TTL_MS). */
export const OPTION_SHADOW_STAGE_ELIGIBLE_HELD_TTL_MS = 60_000;

/**
 * The options among `options` (a decision's in-scope options in shadow) whose stage entry declares `eligible` and
 * holds for this answered decision, in order. A check that throws reads false. Run after the answer only.
 */
export function optionShadowStageEligibleOf(
  options: readonly string[],
  player: unknown,
  gameState: unknown,
  acted: OptionShadowStageActed,
  table: OptionShadowStageTable = OPTION_SHADOW_STAGE
): string[] {
  const out: string[] = [];
  for (const o of options) {
    if (!Object.hasOwn(table, o)) continue;
    const check = table[o]!.eligible;
    if (!check) continue;
    try {
      if (check(player, gameState, acted) === true) out.push(o);
    } catch {
      /* a check that throws is not eligible */
    }
  }
  return out;
}

/**
 * option_shadow_<option>_eligible_<what>_seen (option_shadow_<option>_eligible_seen when `what` is empty), +
 * _person_seen when a person was dealt in.
 */
export function optionShadowStageEligibleKeys(
  option: string,
  what: string,
  personDealt: boolean
): string[] {
  const key = what
    ? `option_shadow_${option}_eligible_${what}`
    : `option_shadow_${option}_eligible`;
  return personDealt ? [`${key}_seen`, `${key}_person_seen`] : [`${key}_seen`];
}

/**
 * THE TIME A STAGED RE-DECISION IS CHARGED (2026-11-23, PLO-OWNER lead-5 PHASE4).
 *
 * WHY. The breaker read wall time only, so a pause of the worker thread during a re-decision was charged to the
 * option. Live, serving 735299cd5fda (2026-11-23 04:33-08:06Z, horse_brain_flush_receipts): omahaMathCorePlo5Flop
 * re-decided 727 times, avg 17.0 ms, and one re-decision of 195.8 ms (07:21:25-07:22:25Z, worker 78ffa527) tripped
 * the one-over-150 ms rule, while that worker's 16 PLO5 and 32 hold'em acted decisions of the same minute took at
 * most 41.4 ms. Five of the 727 took 100-200 ms (0.69%), against 80 of 137,292 acted decisions (0.058%) on the
 * engine's eight workers, and in those five minutes no acted decision of the same worker took over 78 ms. On the Mac
 * (origin/main 608f33c5, Node 22.23.3, 10,000 PLO5 flop core decisions over 624 states) the same path used at most
 * 27.5 ms of thread CPU once warm (p99.9 18.7 ms), and its one 146.1 ms wall reading used 27.5 ms of CPU. On
 * 2026-11-22 19:32Z (ea92b56f) omahaStabDefenceIsPriced, a 1.4-6.4 ms re-decision, tripped the same rule at 392.2 ms.
 *
 * WHAT. A re-decision is charged min(wall, thread CPU): the CPU the worker thread itself spent between the
 * re-decision's start and end (process.threadCpuUsage reads the calling thread only; process.cpuUsage would add every
 * other thread of the process). A re-decision that is slow because it computes is on the CPU for that time, so it is
 * charged its wall time less only the time its thread did not run, and a slow option trips at the same re-decision
 * as before. With no CPU reading (NaN, negative, absent, or a runtime without threadCpuUsage) the charge is the wall
 * time, exactly as before; a wall time that is not a number is charged as such and trips, as before. The charge is
 * never above the wall time, so the breaker trips nowhere it did not trip before. Charged: work on the worker thread
 * inside the re-decision, its own share of garbage collection included. Not charged: time the thread did not run
 * (descheduled, or blocked in a synchronous wait); the staged decide path does no synchronous I/O (the core reads
 * its tables when its modules load).
 */
export function optionShadowStageChargedMs(
  wallMs: number,
  threadCpuMs?: number | null,
  majorGcMs?: number | null
): number {
  const ran =
    typeof threadCpuMs !== 'number' || !Number.isFinite(threadCpuMs) || threadCpuMs < 0
      ? wallMs
      : threadCpuMs < wallMs
        ? threadCpuMs
        : wallMs;
  if (typeof majorGcMs !== 'number' || !Number.isFinite(majorGcMs) || majorGcMs <= 0) return ran;
  // a NaN wall time stays NaN (charged as such and trips, as before)
  return ran - majorGcMs > 0 ? ran - majorGcMs : ran === ran ? 0 : ran;
}

/** True when the wall time alone would have been a slow (or hard) re-decision and the run time (min of wall and
 *  thread CPU, before the major-GC exclusion) is not: a pause of the thread it did not cause. */
export function optionShadowStageWallOnlySlow(
  wallMs: number,
  threadCpuMs?: number | null
): boolean {
  return (
    wallMs > OPTION_SHADOW_STAGE_SLOW_MS &&
    !(optionShadowStageChargedMs(wallMs, threadCpuMs) > OPTION_SHADOW_STAGE_SLOW_MS)
  );
}

/**
 * A SLOW RE-DECISION IS A GARBAGE-COLLECTION PAUSE, NOT THE OPTION (2026-12-02, PLO-OWNER lead-13 lane cost).
 *
 * WHY. omahaBarrelPlanRollIsPriced (watch-only) re-decided in 74.17 and 107.96 ms (2 of 2,119, flushes 2026-12-02
 * 23:46:36Z and 2026-12-03 00:38:37Z) and omahaHiddenBetsArePricedAsGiveUps in 127.32 and 56.34 ms (2 of 12,298), thread
 * CPU about equal to wall, so the charge above (min of wall and CPU) put all of it on the options and the watch bar
 * "no decision over 50 ms attributable to the option" failed. Timed on 11,282 real heads-up PLO4/PLO5 flop/turn nodes
 * (memory on, live v21 options): the option re-decision after the live decide adds at most 13 ms anywhere; decided
 * cold, the on and off arms have the same tail (barrel plan PLO5 p99.9 19.6 vs 20.6 ms), the 60-130 ms readings hit
 * both arms on different nodes (one in PLO4, where the option is scoped off and its path is the off path), and every
 * one of them overlaps a major mark-compact collection of 60-90 ms: thread CPU counts the main-thread part of a
 * collection. Live, the acted PLO5 decide is over 50 ms at the same rate (20 of 24,271 in the same window). A major
 * collection runs when the WHOLE worker heap reaches its limit, filled by every decision since the last one, and its
 * cost scales with the live heap, not with the decision it lands in. Charging it to the option that happens to be
 * running read noise as cost (and would trip the breaker on any option at random).
 *
 * WHAT. The re-decision is profiled (v8.GCProfiler, about 1.5 microseconds) and the time of the major collection
 * phases inside it (OPTION_SHADOW_STAGE_MAJOR_GC_TYPES) is taken off its charge. Young-generation collections
 * (Scavenge, MinorMarkSweep) scale with what the re-decision itself allocated and stay charged. With no profile (NaN,
 * absent) the charge is exactly as before. The charge is never above the run time, so the breaker trips nowhere it
 * did not trip before except where a major collection was the slow part. Counted apart: latency scope
 * option_shadow_stage_redecide_major_gc and option_shadow_stage_gc_only_slow_seen (+ per option).
 */
export const OPTION_SHADOW_STAGE_MAJOR_GC_TYPES: ReadonlySet<string> = new Set([
  'MarkSweepCompact',
  'IncrementalMarking',
  'ProcessWeakCallbacks',
]);

/** The major-collection time (ms) in a GCProfiler result's statistics (cost in microseconds); NaN if unreadable. */
export function optionShadowStageMajorGcMs(
  statistics: ReadonlyArray<OptionShadowStageGcStat> | null | undefined
): number {
  if (!Array.isArray(statistics)) return Number.NaN;
  let us = 0;
  for (const s of statistics) {
    if (!s || !OPTION_SHADOW_STAGE_MAJOR_GC_TYPES.has(String(s.gcType))) continue;
    const c = Number(s.cost);
    if (Number.isFinite(c) && c > 0) us += c;
  }
  return us / 1000;
}

/** One GCProfiler statistics entry, as far as the stage reads it (cost in microseconds, heap sizes in bytes). */
export interface OptionShadowStageGcStat {
  gcType?: unknown;
  cost?: unknown;
  beforeGC?: { heapStatistics?: { usedHeapSize?: unknown } } | null;
  afterGC?: { heapStatistics?: { usedHeapSize?: unknown } } | null;
}

/**
 * The bytes a span allocated: the used heap at its end less at its start, plus what each collection inside it freed
 * (used before less used after). NaN when a reading is missing. (An option that allocates heavily causes the
 * collections it would otherwise be excused for: this is the number its cost tail law bounds against off.)
 */
export function optionShadowStageAllocatedBytes(
  usedStart: number,
  usedEnd: number,
  statistics: ReadonlyArray<OptionShadowStageGcStat> | null | undefined
): number {
  if (!Number.isFinite(usedStart) || !Number.isFinite(usedEnd) || !Array.isArray(statistics))
    return Number.NaN;
  let freed = 0;
  for (const s of statistics) {
    const b = Number(s?.beforeGC?.heapStatistics?.usedHeapSize);
    const a = Number(s?.afterGC?.heapStatistics?.usedHeapSize);
    if (Number.isFinite(b) && Number.isFinite(a) && b > a) freed += b - a;
  }
  return Math.max(0, usedEnd - usedStart + freed);
}

/** True when the run time would have been a slow re-decision and the charge without the major collection is not. */
export function optionShadowStageGcOnlySlow(
  wallMs: number,
  threadCpuMs?: number | null,
  majorGcMs?: number | null
): boolean {
  return (
    optionShadowStageChargedMs(wallMs, threadCpuMs) > OPTION_SHADOW_STAGE_SLOW_MS &&
    !(optionShadowStageChargedMs(wallMs, threadCpuMs, majorGcMs) > OPTION_SHADOW_STAGE_SLOW_MS)
  );
}

export function optionShadowStaged(
  option: string | null | undefined,
  table: OptionShadowStageTable = OPTION_SHADOW_STAGE
): boolean {
  return typeof option === 'string' && Object.hasOwn(table, option);
}

interface StageGameState {
  readonly gameVariant?: unknown;
  readonly gameMode?: unknown;
  readonly tournament?: unknown;
  readonly bigBlind?: unknown;
  readonly bombPot?: unknown;
  readonly boardCount?: unknown;
  readonly communityCards2?: readonly unknown[] | null;
  readonly communityCards3?: readonly unknown[] | null;
  readonly publicMemoryDomain?: { readonly speed?: unknown } | null;
}

/**
 * The hold'em game of a decision: no-limit hold'em (gameVariant nlh), two hole cards, one board, no bomb pot.
 * A tournament by HorseLogic.isTournamentMode's reading (gameMode when set, else a tournament object or a big
 * blind of 10 or more); a cash decision is Lightning when its public memory domain's speed says so. Null otherwise.
 * Reads the hole card COUNT only. Never throws.
 */
export function optionShadowStageHoldemGameOf(
  player: unknown,
  gameState: unknown
): OptionShadowStageHoldemGame | null {
  try {
    const gs = gameState as StageGameState | null;
    if (!gs || String(gs.gameVariant ?? '').toLowerCase() !== 'nlh') return null;
    const cards = (player as { cards?: unknown } | null)?.cards;
    if (!Array.isArray(cards) || cards.length !== 2) return null;
    if ((gs.boardCount ?? 1) !== 1 || gs.communityCards2?.length || gs.communityCards3?.length)
      return null;
    if (gs.bombPot === true) return null;
    const tournament = gs.gameMode
      ? gs.gameMode === 'tournament'
      : gs.tournament != null || Number(gs.bigBlind ?? 0) >= 10;
    if (tournament) return 'nlh_tournament';
    return gs.publicMemoryDomain?.speed === 'lightning' ? 'nlh_lightning' : 'nlh_cash';
  } catch {
    return null;
  }
}

/**
 * PLO5 two-board cash bomb pot game detector (X-C1): checked BEFORE `omahaOptionGameOf` (which rejects bomb pots
 * and multi-board hands) so `omahaBombPotFacingBetIsPriced` can actually be re-decided in shadow and split trials.
 * Reads hole card COUNT and public game metadata only. Never throws.
 */
export function optionShadowStagePlo5BombPotGameOf(
  player: unknown,
  gameState: unknown
): OptionShadowStageBombPotGame | null {
  try {
    const gs = gameState as StageGameState | null;
    if (!gs || gs.bombPot !== true) return null;
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo5') return null;
    const cards = (player as { cards?: unknown } | null)?.cards;
    if (!Array.isArray(cards) || cards.length !== 5) return null;
    const tournament = gs.gameMode
      ? gs.gameMode === 'tournament'
      : gs.tournament != null || Number(gs.bigBlind ?? 0) >= 10;
    if (tournament) return null;
    const hasBoard3 = Number(gs.boardCount ?? 0) > 2 || (gs.communityCards3?.length ?? 0) > 0;
    if (hasBoard3) return null;
    const isTwoBoard = Number(gs.boardCount ?? 0) === 2 || (gs.communityCards2?.length ?? 0) >= 3;
    return isTwoBoard ? 'plo5_bomb_pot' : null;
  } catch {
    return null;
  }
}

/** The stage game of a decision: PLO5 2-board cash bomb pot first (X-C1), else PLO4/PLO5 cash via omahaOptionGameOf, else hold'em. */
export function optionShadowStageGameOf(
  player: unknown,
  gameState: unknown
): OptionShadowStageGame | null {
  const bombPotGame = optionShadowStagePlo5BombPotGameOf(player, gameState);
  if (bombPotGame !== null) return bombPotGame;
  let game: OptionShadowStageGame | null = null;
  try {
    game = omahaOptionGameOf(
      player as Parameters<typeof omahaOptionGameOf>[0],
      gameState as Parameters<typeof omahaOptionGameOf>[1]
    );
  } catch {
    game = null;
  }
  return game ?? optionShadowStageHoldemGameOf(player, gameState);
}

/** The name a stage game is noted under (latency scope option_shadow_stage_redecide_game_<code>). */
export function optionShadowStageGameCode(game: OptionShadowStageGame): string {
  return game === 4 ? 'plo4' : game === 5 ? 'plo5' : game;
}

/** True for a hold'em game of the stage (the per-direction counters are taken there). */
export function optionShadowStageIsHoldem(
  game: OptionShadowStageGame | null | undefined
): game is OptionShadowStageHoldemGame {
  return game === 'nlh_cash' || game === 'nlh_lightning' || game === 'nlh_tournament';
}

const DIRECTION_ACTIONS: Readonly<Record<string, string>> = Object.freeze({
  fold: 'fold',
  check: 'check',
  call: 'call',
  bet: 'bet',
  raise: 'raise',
  all_in: 'allin',
  allin: 'allin',
  'all-in': 'allin',
});

/**
 * What a changed re-decision would have changed: `<from>_to_<to>` over fold, check, call, bet, raise, allin (any
 * other action reads `other`), or `size` when the action is the same and only the amount moved (fold_to_call,
 * call_to_fold, raise_to_call, check_to_bet, bet_to_check, size, ...). Null for a receipt that did not change.
 */
export function optionShadowStageDirection(receipt: {
  readonly changed: boolean;
  readonly actual: { readonly action: string };
  readonly would: { readonly action: string } | null;
}): string | null {
  if (!receipt.changed || !receipt.would) return null;
  const from = DIRECTION_ACTIONS[String(receipt.actual.action).toLowerCase()] ?? 'other';
  const to = DIRECTION_ACTIONS[String(receipt.would.action).toLowerCase()] ?? 'other';
  return from === to ? 'size' : `${from}_to_${to}`;
}

/** The per-direction counters of one changed staged receipt (empty when it did not change). */
export function optionShadowStageDirectionKeys(receipt: {
  readonly option: string;
  readonly changed: boolean;
  readonly personDealt: boolean;
  readonly actual: { readonly action: string };
  readonly would: { readonly action: string } | null;
}): string[] {
  const dir = optionShadowStageDirection(receipt);
  if (dir === null) return [];
  const key = `option_shadow_${receipt.option}_dir_${dir}`;
  return receipt.personDealt ? [`${key}_seen`, `${key}_person_seen`] : [`${key}_seen`];
}

/**
 * PLO DIRECTION BY STREET AND SIZE (2026-11-27, PLO-OWNER lead-8 lane acttool).
 *
 * WHY. A PLO trial read only same/changed: the lead could not tell from the counters whether a changed re-decision
 * was a fold that would call (the over-fold fixes) or a call that would fold, nor on which street and against which
 * size; the per-decision receipts sit in the engine-host journal only. A PLO re-decision now counts the same
 * direction counters as hold'em, option_shadow_<option>_dir_<from>_to_<to>_seen (+ _person_seen), and beside them
 * the cell, option_shadow_<option>_cell_<street>_<size>_<from>_to_<to>_seen (+ _person_seen): <street> preflop, flop,
 * turn, river (other for anything else), <size> the wager the decision faced as a share of the pot just before it,
 * measured as the bet read measures it (v81StreetWager): facing_lt40 (under 0.4 pot), facing_40to70 (0.4 to under
 * 0.7), facing_70plus (0.7 or more), facing_raise (the street already had a bet and a raise), facing_unread (it faced
 * a wager the street's actions do not reproduce), unopened (nothing to call), any (preflop). The bands are the cells
 * the over-fold audit and alarm grade on. Only a CHANGED PLO receipt of the staged path reads this, after the answer:
 * it reads the public action history, the street bets and the pot only (never a card), costs one pass over the
 * street's actions, and never throws.
 */
export type OptionShadowStagePloSize =
  | 'any'
  | 'unopened'
  | 'facing_lt40'
  | 'facing_40to70'
  | 'facing_70plus'
  | 'facing_raise'
  | 'facing_unread';

const PLO_CELL_STREETS: ReadonlySet<string> = new Set(['preflop', 'flop', 'turn', 'river']);

interface StagePloSeat {
  readonly seat?: unknown;
  readonly bet?: unknown;
}

/** The size cell of a PLO decision (see above). Public actions, street bets and the pot only; never throws. */
export function optionShadowStagePloSize(
  player: unknown,
  gameState: unknown
): OptionShadowStagePloSize {
  try {
    const gs = gameState as {
      readonly stage?: unknown;
      readonly pot?: unknown;
      readonly players?: readonly StagePloSeat[];
      readonly actionHistory?: readonly V81Action[];
    } | null;
    const street = String(gs?.stage ?? '').toLowerCase();
    if (street === 'preflop') return 'any';
    const hero = player as StagePloSeat | null;
    const heroBet = Number(hero?.bet ?? 0);
    const bets = new Map<number, number>();
    let maxBet = 0;
    for (const p of gs?.players ?? []) {
      const b = Number(p?.bet ?? 0);
      if (typeof p?.seat === 'number' && Number.isFinite(b)) bets.set(p.seat, b);
      if (Number.isFinite(b) && b > maxBet) maxBet = b;
    }
    if (!(maxBet > (Number.isFinite(heroBet) ? heroBet : 0) + 0.005)) return 'unopened';
    let wagers = 0;
    for (const a of gs?.actionHistory ?? [])
      if (
        String(a?.stage) === street &&
        (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
        Number(a.amount) > 0
      )
        wagers++;
    if (wagers >= 2) return 'facing_raise';
    const faced = v81StreetWager(gs?.actionHistory, street, bets, Number(gs?.pot ?? 0));
    if (!faced || faced.bettorSeat === hero?.seat) return 'facing_unread';
    const frac = faced.wager / faced.potBefore;
    if (!Number.isFinite(frac) || !(frac > 0)) return 'facing_unread';
    return frac < 0.4 ? 'facing_lt40' : frac < 0.7 ? 'facing_40to70' : 'facing_70plus';
  } catch {
    return 'facing_unread';
  }
}

/**
 * The counters of one changed staged PLO receipt: the direction (as hold'em) and its street x size cell. Empty when
 * it did not change; the size is read only then.
 */
export function optionShadowStagePloDirectionKeys(
  receipt: {
    readonly option: string;
    readonly changed: boolean;
    readonly personDealt: boolean;
    readonly street: string;
    readonly actual: { readonly action: string };
    readonly would: { readonly action: string } | null;
  },
  player: unknown,
  gameState: unknown
): string[] {
  const dir = optionShadowStageDirection(receipt);
  if (dir === null) return [];
  const keys = optionShadowStageDirectionKeys(receipt);
  const s = String(receipt.street ?? '').toLowerCase();
  const street = PLO_CELL_STREETS.has(s) ? s : 'other';
  const cell = `option_shadow_${receipt.option}_cell_${street}_${optionShadowStagePloSize(player, gameState)}_${dir}`;
  keys.push(`${cell}_seen`);
  if (receipt.personDealt) keys.push(`${cell}_person_seen`);
  return keys;
}

/**
 * True for a Lightning decision (styleReceiptFormat's reading: not a tournament, public memory speed lightning).
 * The staged PLO receipt counters are counted again under fmt_l_ there (lead-8 2026-11-27: Lightning is about a third
 * of PLO decisions). Never throws.
 */
export function optionShadowStageIsLightning(gameState: unknown): boolean {
  try {
    const gs = gameState as StageGameState | null;
    if (!gs || gs.gameMode === 'tournament' || gs.tournament) return false;
    return gs.publicMemoryDomain?.speed === 'lightning';
  } catch {
    return false;
  }
}

/**
 * PER-OPTION STAGE COUNTERS (2026-11-27, PLO-OWNER lead-8 lane acttool). The stage's skips, breaker and slow
 * re-decisions were counted under shared names only (option_shadow_skipped_<reason>_seen,
 * option_shadow_stage_self_disabled_seen, latency scope option_shadow_stage_redecide), so a trial could be read only
 * with ONE shadow row globally. Each is now also counted under the option it concerns: a staged pick that is skipped
 * counts option_shadow_<option>_stage_skipped_<reason>_seen (+ _person_seen where the shared one has it; reason
 * backlog, budget, scale, stage_disabled, horse_only, rate), a re-decision charged over the slow line counts
 * option_shadow_<option>_stage_slow_seen, a trip counts option_shadow_<option>_stage_self_disabled_seen, and its time
 * goes to latency scope option_shadow_stage_redecide_opt_<option>. The shared names are unchanged. With these, two or
 * three rows in shadow at once are read apart (OPTION_SHADOW_STAGE_MAX_ROWS); nothing decides on them.
 */
export function optionShadowStageOptionSkipKeys(
  option: string,
  reason: string,
  personDealt: boolean
): string[] {
  const key = `option_shadow_${option}_stage_skipped_${reason}`;
  return personDealt ? [`${key}_seen`, `${key}_person_seen`] : [`${key}_seen`];
}

/**
 * THE NUMBER OF ROWS IN SHADOW AT ONCE (2026-11-27, PLO-OWNER lead-8 lane acttool). The engine never had a limit: a
 * decision re-decides at most ONE of the options in shadow that are in its game and street (optionShadowPick, by
 * decision key), so the cost a decision can carry, the per-minute budget, the Horse-only cap and each option's
 * breaker do not grow with the number of rows. What grows is only how the samples of a decision that two options
 * both cover are split between them. The limit of one row was a rule of the read tools (the stage's skip, breaker and
 * latency counters were shared). With the per-option stage counters above, the switch tool admits up to this many
 * rows in shadow or on_shadow at once (scripts/ops/horse-option-switch-lib.mjs checkShadowConcurrency).
 */
export const OPTION_SHADOW_STAGE_MAX_ROWS = 3;

/**
 * The options in shadow this decision may re-decide: every option that is not listed, unchanged and in order, and a
 * listed option only when the decision is in its games and streets. With no listed option in `options` the same
 * array is returned and the decision is not read.
 */
export function optionShadowStageInScope(
  options: readonly string[],
  player: unknown,
  gameState: unknown,
  table: OptionShadowStageTable = OPTION_SHADOW_STAGE
): readonly string[] {
  if (!options.some((o) => Object.hasOwn(table, o))) return options;
  let game: OptionShadowStageGame | null = null;
  let street = '';
  try {
    game = optionShadowStageGameOf(player, gameState);
    street = String((gameState as { stage?: unknown } | null)?.stage ?? '').toLowerCase();
  } catch {
    game = null;
  }
  return options.filter((o) => {
    if (!Object.hasOwn(table, o)) return true;
    const entry = table[o]!;
    if (game === null || !entry.games.includes(game)) return false;
    return !entry.streets || entry.streets.includes(street);
  });
}

/** The companions a staged re-decision passes true: only when the option is flipped to true, only those not on. */
export function optionShadowStageCompanions(
  option: string,
  flippedTo: boolean,
  acted: Readonly<Record<string, unknown>>,
  table: OptionShadowStageTable = OPTION_SHADOW_STAGE
): Readonly<Record<string, true>> {
  const out: Record<string, true> = {};
  if (!flippedTo || !Object.hasOwn(table, option)) return out;
  for (const c of table[option]!.companions ?? []) if (acted[c] !== true) out[c] = true;
  return out;
}

/** Per worker: the latency breaker of each staged option and the Horse-only per-minute cap. */
export class OptionShadowStageGuard {
  private readonly off = new Set<string>();
  private readonly recent = new Map<string, boolean[]>();
  private window = Number.NaN;
  private horseOnlyUsed = 0;
  private eligibleWindow = Number.NaN;
  private eligibleUsed = 0;

  /** An eligible (rare-spot) pick: true at most OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE times a clock minute. */
  admitEligible(nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    const w = Math.floor(nowMs / 60_000);
    if (w !== this.eligibleWindow) {
      this.eligibleWindow = w;
      this.eligibleUsed = 0;
    }
    if (this.eligibleUsed >= OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE) return false;
    this.eligibleUsed++;
    return true;
  }

  /** True once the option's breaker has tripped in this worker; it stays true. */
  disabled(option: string): boolean {
    return this.off.has(option);
  }

  /**
   * Records one staged re-decision: its wall time and, when read, the worker thread's CPU time over the same span.
   * It is charged optionShadowStageChargedMs(ms, threadCpuMs, majorGcMs) (the major collection inside it is not the
   * option's). True exactly when this one trips the breaker.
   */
  note(
    option: string,
    ms: number,
    threadCpuMs?: number | null,
    majorGcMs?: number | null
  ): boolean {
    if (this.off.has(option)) return false;
    ms = optionShadowStageChargedMs(ms, threadCpuMs, majorGcMs);
    const slow = !(ms <= OPTION_SHADOW_STAGE_SLOW_MS);
    const ring = this.recent.get(option) ?? [];
    ring.push(slow);
    if (ring.length > OPTION_SHADOW_STAGE_WINDOW) ring.shift();
    this.recent.set(option, ring);
    const strikes = ring.reduce((n, s) => n + (s ? 1 : 0), 0);
    if (!(ms <= OPTION_SHADOW_STAGE_HARD_MS) || strikes >= OPTION_SHADOW_STAGE_SLOW_STRIKES) {
      this.off.add(option);
      this.recent.delete(option);
      return true;
    }
    return false;
  }

  /** A hand with no person dealt in: true at most OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE times a clock minute. */
  admitHorseOnly(nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    const w = Math.floor(nowMs / 60_000);
    if (w !== this.window) {
      this.window = w;
      this.horseOnlyUsed = 0;
    }
    if (this.horseOnlyUsed >= OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE) return false;
    this.horseOnlyUsed++;
    return true;
  }
}
