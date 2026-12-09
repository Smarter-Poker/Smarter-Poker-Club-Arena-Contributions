/**
 * A PRICED OR DEFAULT-OFF OPTION PROVES ITS DECISION COST (2026-11-26, PLO-OWNER lead-7, lane HARDENING).
 *
 * WHY. On 2026-11-26 omahaOopReraiseRangeHoldsVsReraise went into live shadow and re-decided in 33-94 ms where it
 * applied; the shadow stage's breaker (HorseOptionShadowStage: three re-decisions over 50 ms in 20, or one over
 * 150 ms) switched it off. Nobody had measured what it costs per decision: nothing asked. It was fixed (#12034) and
 * a second option is being fixed, but the root cause is that a priced option could be registered, staged and
 * switched with no proof of its speed. This file is the gate (modelled on the shadow-stage registration rule,
 * HorseOptionShadowStage.optionShadowStageRegistrationGaps, #11922).
 *
 * THE RULE. Every registered option that can change a live decision and is priced by name (/pric/i) or off by
 * release default (OPTION_SWITCH_REGISTRY: not off-only; an off-only option can never be switched on) does ONE of:
 *  - names its relative-cost law in OPTION_COST_LAWS: a *.law.test.ts under server/src that names the option and
 *    measures it with src/testing/relativeCost.ts (the option on against the same decisions off, or the new code
 *    against the code it replaces). Absolute millisecond limits are forbidden by
 *    theServerSuiteAssertsNoTightWallClockBound; the pattern is anOopReraiseRangePriceIsFast.law.test.ts.
 *  - carries a reasoned exemption in OPTION_COST_EXEMPT: why it cannot add cost worth a law ("a pure threshold on a
 *    number the decision already computed: no sampling, no equity, no loop"). One sentence, at least
 *    OPTION_COST_EXEMPT_MIN_REASON characters, never a bare word.
 *  - or was registered before this gate (grandfathered, OPTION_COST_GRANDFATHERED): a frozen set that can only
 *    shrink. It holds the first 12 hex of sha256(name) of each such option (some names may not be listed in
 *    plain text by owner rule), so a new name can never join it. Their measured cost is the generated table
 *    docs/ops/horse-option-cost.md (scripts/ops/horse-option-cost.mjs, one harness for every registered option);
 *    giving one a law or an exemption takes it out of the set's use, and its hash may then be removed.
 * Never two of them. The law aPricedOptionProvesItsDecisionCost.law.test.ts fails the build otherwise
 * (optionCostProofGaps).
 *
 * WHAT A COST LAW MUST SHOW (WORKER-RULES SPEED). Measured offline on the compiled build where the option applies
 * (at least 500 applicable spots incl. deep stacks): p95 <= 10 ms, max <= 25 ms, nothing over 50 ms. The law test
 * holds the ratio that keeps it there; the measurement goes in the PR and in the law's header.
 *
 * Pure data and pure checks: nothing here is read by a decision.
 */
import { createHash } from 'node:crypto';

/** Option -> its relative-cost law, a path under server/src (e.g. engine/anXIsFast.law.test.ts). */
export const OPTION_COST_LAWS: Readonly<Record<string, string>> = Object.freeze({
  // #12034 (2026-11-26): the id samplers behind its three equities, and the applicable decision on against off
  omahaOopReraiseRangeHoldsVsReraise: 'engine/anOopReraiseRangePriceIsFast.law.test.ts',
  // the opener's own record read inside that rule (and its Hold'em twin): the parent with the read against the parent
  omahaOopReraiseRangeReadsOpenerRecord: 'engine/anOpenerRecordReadIsFast.law.test.ts',
  holdemOopReraiseRangeReadsOpenerRecord: 'engine/anOpenerRecordReadIsFast.law.test.ts',
  // the PLO flop call tree (rank-pair score tables, 2026-11-26)
  omahaFlopRealizationIsPriced: 'engine/anOmahaFlopCallTreeIsFast.law.test.ts',
  // the corrected PLO facing-bet price: heads-up (F1, F2, F6) and with a field (M1, M2)
  omahaFacingBetRangeIsMeasuredByLine: 'engine/anOmahaFacingBetPriceIsFast.law.test.ts',
  omahaFacingBetIndifferenceCalls: 'engine/anOmahaFacingBetPriceIsFast.law.test.ts',
  omahaFacingBetMinimumDefencePrior: 'engine/anOmahaFacingBetPriceIsFast.law.test.ts',
  omahaFacingBetFieldIsJoint: 'engine/anOmahaFacingBetPriceIsFast.law.test.ts',
  omahaMultiwayCallNeedsNutShare: 'engine/anOmahaFacingBetPriceIsFast.law.test.ts',
  // the people-measured bettor prior inside the facing-bet price (#12116, 2026-11-26): its cell lookup and, with
  // telemetry on, the second verdict that names omaha_people_prior_changed; on against off where it prices
  omahaFacingBetPriorIsPeopleMeasured: 'engine/anOmahaPeoplePriorIsFast.law.test.ts',
  // the people-measured multiway field inside the facing-bet price (2026-11-27): two cell lookups, one more top-share
  // count and, with telemetry on, the second verdict that names omaha_mw_people_field_changed
  omahaMultiwayFieldIsPeopleMeasured: 'engine/anOmahaMultiwayPeopleFieldIsFast.law.test.ts',
  // the hidden-bet people cells (2026-11-27): one keyed lookup and one preflop / flop history scan where it prices
  omahaPeoplePriorCountsHiddenBets: 'engine/anOmahaPeoplePriorHiddenIsFast.law.test.ts',
  // the river record's mucked bets (2026-11-27): one preflop history scan on the river (no extra record read)
  omahaRiverRecordCountsMuckedBets: 'engine/anOmahaRiverRecordMuckedBetsIsFast.law.test.ts',
  // the give-up pricing inside the turn facing-bet price (2026-11-27): one more threshold and three more exact
  // counts per river card (the weakest pool), only where the hidden-bets prior prices a heads-up turn bet
  omahaHiddenBetsArePricedAsGiveUps: 'engine/anOmahaHiddenGiveUpPriceIsFast.law.test.ts',
  // the pot-type river cell (2026-11-27): one preflop history scan and one keyed lookup where the people prior prices a river bet
  omahaRiverBetPriorIsPotTypeSplit: 'engine/anOmahaRiverPotPriorIsFast.law.test.ts',
  // the river frequency prior (2026-11-27): one lifetime-record lookup, one preflop history scan and a second people-prior price where the people prior prices a heads-up river bet
  omahaRiverBetPriorReadsHisFrequency: 'engine/anOmahaRiverFrequencyPriorIsFast.law.test.ts',
  // 2026-12-06 horse-recency: O(1) two-window blend on cached EvCore counts, 7d recency two-way river frequency,
  // and single-bin-enumeration recency/session fold + raise-back pricing
  omahaOwnRecordIsRecencyWeighted: 'engine/anOmahaRecencyAdaptationIsFast.law.test.ts',
  omahaRiverFreqIsRecencyBlended: 'engine/anOmahaRecencyAdaptationIsFast.law.test.ts',
  omahaRiverOpeningIsRecencyAndRaisePriced: 'engine/anOmahaRecencyAdaptationIsFast.law.test.ts',
  // 2026-12-06 horse-recency-wave2: pure arithmetic (zero extra Monte Carlo) across all five wave 2 options
  omahaSmallBetRangeIsProtected: 'engine/anOmahaWave2AdaptationIsFast.law.test.ts',
  omahaHudReadsAreRecencyBlended: 'engine/anOmahaWave2AdaptationIsFast.law.test.ts',
  omahaDeepTurnRealizationIsDynamic: 'engine/anOmahaWave2AdaptationIsFast.law.test.ts',
  omahaBetSizeReadsFoldElasticity: 'engine/anOmahaWave2AdaptationIsFast.law.test.ts',
  omahaSeatRelativeAggressionIsPriced: 'engine/anOmahaWave2AdaptationIsFast.law.test.ts',
  // 2026-12-06 Mandate #1: removes random/hash/clock mixing draws (strictly cheaper or equal work)
  horseCoreEvIsDeterministic: 'engine/aHorseCoreEvIsDeterministicIsFast.law.test.ts',
  // the checked-turn river line prior (2026-11-29): one lifetime-record lookup, one history scan and a second people-prior price where the people prior prices a heads-up river bet after a checked turn
  omahaRiverCheckedTurnBetReadsHisLineFrequency:
    'engine/anOmahaRiverLineFrequencyPriorIsFast.law.test.ts',
  // the recent own record both ways (2026-12-08): six cells read, one band, one people-prior share and at most ONE
  // re-run of the served price, only where the band excludes his whole-record ratio
  omahaFacingBetOwnRecordPricesBothWays: 'engine/anOmahaOwnRecordBothWaysIsFast.law.test.ts',
  // his last shown bets' posterior (2026-12-08, version 2): six cells and at most 40 ring bets read, two fixed-step
  // Gamma quantiles, one people-prior share and at most ONE re-run of the served price, only where an edge is past 1
  omahaFacingBetOwnRecordPosteriorPrices: 'engine/anOmahaOwnRecordPosteriorIsFast.law.test.ts',
  // the priced flop pressure cap: one sampled flop count where the V40 cap prices a weak made hand (2026-11-26)
  omahaFlopPressureCapIsPriced: 'engine/anOmahaFlopPressureCapPriceIsFast.law.test.ts',
  // the people-priced bare-overpair continuation (2026-11-27): one sampled flop count (the flop pressure cap's own,
  // 6 rivers per turn card) in place of up to four sampler equities, only in the continuation's heads-up spot
  omahaBareOverpairContinuationIsPeoplePriced:
    'engine/anOmahaBareOverpairPeoplePriceIsFast.law.test.ts',
  // the indifference call inside the give-up price (2026-11-27): one comparison on the verdict already computed
  omahaGiveUpPricedTurnCallIsAtIndifference:
    'engine/anOmahaGiveUpIndifferenceCallIsFast.law.test.ts',
  // the checked-flop turn record (2026-11-29): one flop-pot scan and one record cell read in place of another
  omahaTurnCheckedFlopRecordIsLineCell: 'engine/anOmahaTurnCheckedFlopRecordIsFast.law.test.ts',
  // the re-raised pot's turn cell (2026-12-01): one preflop scan, one cell and one record read, and one more verdict
  // count only where the served verdict folds a re-raised pot's turn bet
  omahaTurnBetPriorIsPotTypeSplit: 'engine/anOmahaTurnPotPriorIsFast.law.test.ts',
  // the per-player people tables (2026-12-08): the same reads through one door, one frame per decision; with telemetry
  // armed, one counterfactual decide with the option off for the per-hand receipt
  omahaPeopleTablesArePerPlayer: 'engine/theOmahaPeopleTablesPerPlayerAreFast.law.test.ts',
  // 2026-12-05 lead-15 FIND15: the token-price equity at 3x budget on a node-keyed stream
  omahaCheapCallEquityIsNodeKeyed: 'engine/aCheapCallEquityIsNodeKeyed.law.test.ts',
  // 2026-12-08 plo6-bluff: the PLO6 postflop decision at the measured equity depth 2.5x (on against off, same node)
  plo6EquityBudgetIsMeasured: 'engine/aPlo6EquityBudgetIsMeasured.law.test.ts',
  // the record's own-cell reference (2026-12-03): one population-row cell read beside the record cell already read
  omahaRecordReadsItsOwnCell: 'engine/anOmahaRecordOwnCellIsFast.law.test.ts',
  // 2026-12-08 plo6-facing (Evidence NOT MET, cost bar H failed): a regression guard on the five changed real nodes
  plo6FacingBetIsLinePriced: 'engine/aPlo6FacingBetIsPricedAgainstTheLine.law.test.ts',
  // the people-priced flop facing-bet equity (2026-11-28): one scope check and a scan of the flop actions on the
  // number the priced flop pressure cap has already computed
  omahaFlopFacingBetEquityIsPeoplePriced: 'engine/anOmahaFlopPeoplePricedEquityIsFast.law.test.ts',
  // 2026-12-08 plo6-bluff: the PLO6 heads-up river bluff price (six-card bins on the board scorer), on against off
  plo6RiverBluffIsPricedOnPeopleFolds: 'engine/aPlo6RiverBluffIsPricedOnPeopleFolds.law.test.ts',
  // the re-raised flop fold price (2026-12-01): one flop verdict, only on a re-raised-pot flop fold
  omahaReraisedFlopFoldIsPriced: 'engine/anOmahaReraisedFlopFoldPriceIsFast.law.test.ts',
  // the bomb-pot facing-bet price (2026-12-03; v2 2026-12-04): ONE joint two-board equity read per node (cached), only on a PLO5 two-board
  // bomb-pot decision facing a wager
  omahaBombPotFacingBetIsPriced: 'engine/anOmahaBombPotFacingBetPriceIsFast.law.test.ts',
  // the re-raised flop fold at its realised price (2026-12-03): one class key and one table lookup, only on a
  // re-raised-pot flop fold
  omahaReraisedFlopFoldIsRealisedPrice: 'engine/anOmahaReraisedFlopRealisedPriceIsFast.law.test.ts',
  // the turn range protection (2026-11-29, lane l11-river): one card-impact turn read with two amounts' worth of
  // closed-form river terms, only where the final turn answer is a heads-up single-raised bet with nothing to call
  omahaStrongHandCheckIsPriced: 'engine/anOmahaStrongHandCheckRangeIsFast.law.test.ts',
  // the line-split turn prior inside the facing-bet price (2026-11-27): one line scan, one cell lookup and, with
  // telemetry on, the second verdict that names omaha_turn_line_prior_changed
  omahaTurnFacingBetPriorIsLineSplit: 'engine/anOmahaTurnLinePriorIsFast.law.test.ts',
  // the multiway river people cell and own record inside the facing-bet price (2026-11-27): one preflop history scan, two cell lookups and one record read where it prices a multiway river bet
  omahaMultiwayRiverBetPriorIsPeopleMeasured:
    'engine/anOmahaMultiwayRiverPeoplePriorIsFast.law.test.ts',
  // the priced multiway value bet (M3): its joint sample keeps the hand's pool by card ids (2026-11-26)
  omahaMultiwayValueBetIsPriced: 'engine/anOmahaMultiwayValueBetIsFast.law.test.ts',
  // the PLO re-raised pot price (id samplers, #12081)
  omahaReraisedPotCallIsPriced: 'engine/anOmahaReraisedPotPriceIsFast.law.test.ts',
  omahaReraisedPotReraiseIsPriced: 'engine/anOmahaReraisedPotPriceIsFast.law.test.ts',
  omahaReraisedPotFoldReraiseIsPriced: 'engine/anOmahaReraisedPotFoldReraiseIsPriced.law.test.ts',
  omahaLimpReraiseVsIsoRaiser: 'engine/anOmahaLimpReraiseVsIsoRaiser.law.test.ts',
  // PLO-OWNER lead-11 lane aces 2026-11-29: one public spot read and one comparison where it applies
  omahaAcesReraiseWhenCommitted: 'engine/anOmahaAcesReraiseWhenCommitted.law.test.ts',
  omahaAcesFoldReraisesWhenCommitted: 'engine/anOmahaAcesFoldReraisesWhenCommitted.law.test.ts',
  omahaOpenerFacingThreeBetRealisedPrice:
    'engine/anOmahaOpenerFacingThreeBetRealisedPrice.law.test.ts',
  omahaReraisedPositionVsEveryoneToAct: 'engine/HorseOmahaReraisedPositionVsEveryone.law.test.ts',
  omahaFlopRaiseIsPriced: 'engine/anOmahaFlopRaiseIsPricedIsFast.law.test.ts',
  // the PLO river opening bet (value in position, bluff on blockers) and the trips-board full house
  omahaRiverValueBetInPositionIsPriced: 'engine/anOmahaRiverOpeningBetIsFast.law.test.ts',
  omahaRiverBluffIsPricedOnBlockers: 'engine/anOmahaRiverOpeningBetIsFast.law.test.ts',
  omahaRiverBluffIsPricedOnRangeAdvantage: 'engine/anOmahaRiverOpeningBetIsFast.law.test.ts',
  omahaMultiwayRiverBluffIsPricedOnBlockers: 'engine/anOmahaMultiwayRiverBluffIsFast.law.test.ts',
  // the bluff rolls that yield to the price (2026-11-29): one scope check where a roll would have been drawn; the
  // priced decision downstream already runs
  omahaRiverBluffRollIsPriced: 'engine/anOmahaBluffRollIsPricedIsFast.law.test.ts',
  omahaFlopTurnBluffRollIsPriced: 'engine/anOmahaBluffRollIsPricedIsFast.law.test.ts',
  // 2026-12-01 lane random: the same scope check at the persona and plan sites
  omahaBarrelPlanRollIsPriced: 'engine/anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts',
  // 2026-12-04 lane PREFLOPROLL: one node hash and the replaced draws, inside the preflop decision that already runs
  preflopDecisionIsDeterministic: 'engine/aPreflopDecisionIsDeterministicIsFast.law.test.ts',
  // 2026-12-04 lane MCSEED: one node hash per decision, one input hash and a stream save / seed / restore per estimate
  horseEstimatesAreSeededPerNode: 'engine/horseEstimatesAreSeededPerNodeIsFast.law.test.ts',
  omahaRaisedOwnBetReadsRaiserRecord: 'engine/anOmahaRaisedOwnBetRecordIsFast.law.test.ts',
  // 2026-12-01 lane INFRA: a read adds one row of the long layer (a few dozen additions); nothing else runs
  omahaOwnRecordReadsLongWindow: 'engine/anOwnRecordLongWindowReadIsFast.law.test.ts',
  holdemOwnRecordReadsLongWindow: 'engine/anOwnRecordLongWindowReadIsFast.law.test.ts',
  // 2026-12-01 lead-12 VALUE2: one pool of 160 holdings x 16 runouts per priced V7 thin-value decision
  omahaThinValueBetIsPricedOnContinuingRange:
    'engine/anOmahaThinValueBetIsPricedIsFast.law.test.ts',
  // 2026-12-03 lead-13 RANDVAL: one price per decision where a value-class roll was drawn (pool, river bins or raise rows)
  omahaValueRollIsPriced: 'engine/anOmahaValueRollIsPricedIsFast.law.test.ts',
  // the river math leg (2026-11-29): one more pass over the size rows the river opening price already computed
  omahaRiverBluffIsPricedOnPeopleFolds: 'engine/anOmahaBluffRollIsPricedIsFast.law.test.ts',
  // V38's people-measured fold model (2026-11-29): one cell lookup and one product per priced bet size
  omahaFlopTurnBluffIsLinePriced: 'engine/anOmahaV38PeopleFoldIsFast.law.test.ts',
  // 2026-12-01 lane value: one people cell lookup (six levels) per priced raise size
  omahaRaiseFoldIsPeopleMeasured: 'engine/anOmahaRaiseFoldIsPeopleMeasuredIsFast.law.test.ts',
  omahaFourWayPlusRiverBluffIsPricedOnBlockers:
    'engine/anOmahaMultiwayRiverBluffIsFast.law.test.ts',
  // his check read inside the two river bet rules (river-station, 2026-11-26): on against the river rules alone
  omahaRiverBetCheckIsHisRecord: 'engine/HorseOmahaRiverBetCheckRecord.law.test.ts',
  omahaRiverTripsBoardBoatIsNotNutClass: 'engine/anOmahaTripsBoardBoatIsFast.law.test.ts',
  // Hold'em: the opening side (cash, heads-up) and the tournament bluff
  holdemOpeningValueBetIsPriced: 'engine/aHoldemOpeningPriceIsFast.law.test.ts',
  holdemOpeningBluffIsPriced: 'engine/aHoldemOpeningPriceIsFast.law.test.ts',
  holdemRiverBluffIsPricedOnPeople: 'engine/aHoldemRiverBluffIsPricedOnPeople.law.test.ts',
  holdemRiverFacingBetPriorIsPeopleMeasured:
    'engine/aHoldemRiverFacingBetPriorIsPeopleMeasured.law.test.ts',
  holdemRiverFacingBetMarginIsPeopleMeanError:
    'engine/aHoldemRiverFacingBetMarginIsPeopleMeanError.law.test.ts',
  holdemTurnBluffIsPricedOnPeople: 'engine/aHoldemTurnBluffIsPricedOnPeople.law.test.ts',
  // 2026-12-03 lead-14 VALUE-RANDVAL: a few people-table lookups per decision where a bluff roll was reached
  holdemBluffRollIsPricedOnPeople: 'engine/aHoldemBluffRollIsPricedOnPeopleIsFast.law.test.ts',
  // 2026-12-03 lead-14 NLHFLOP: table lookups and one 47-card outs count where a flop coin flip was reached
  holdemFlopFirstBetIsPriced: 'engine/aHoldemFlopFirstBetIsPricedIsFast.law.test.ts',
  holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced:
    'engine/aHoldemTurnFacingBetAfterCheckedFlopIsPeoplePriced.law.test.ts',
  opponentWagerFrequencyPricesTheCall: 'engine/anOpponentWagerFrequencyPricesTheCall.law.test.ts',
  holdemTournamentRiverBluffIsPriced: 'engine/aHoldemTournamentBluffPriceIsFast.law.test.ts',
  // 2026-12-04 lead-14 MTTBET: a few table lookups per heads-up tournament check (the brain's equity is reused)
  holdemTournamentFirstBetIsPricedOnPeople:
    'engine/aHoldemTournamentFirstBetIsPricedOnPeopleIsFast.law.test.ts',
  // 2026-12-06 registration: closed-form EV(check) vs EV(bet) comparison on flop/turn monsters (reuses brain equity)
  horseSlowplayIsPriced: 'engine/AHorseSlowplayIsPriced.law.test.ts',
  holdemTournamentTurnBluffIsPriced: 'engine/aHoldemTournamentBluffPriceIsFast.law.test.ts',
  // 2026-12-05 lead-15 FIND15: one size computed instead of a draw (no extra estimate)
  holdemPremiumFourBetIsOneSize: 'engine/aPremiumFourBetIsOneSize.law.test.ts',
  // 2026-12-06 NLH tournament Burls & Wave-2 parity + short-stack/PKO + ICM table-shared cache + aggression registration
  holdemTournamentPostflopParityIsPriced: 'engine/aHoldemTournamentParityIsFast.law.test.ts',
  holdemTournamentShortStackAndBountyIsPriced: 'engine/aHoldemTournamentParityIsFast.law.test.ts',
  holdemTournamentIcmCacheIsTableShared: 'engine/aHoldemTournamentParityIsFast.law.test.ts',
  holdemTournamentAggressionIsPriced: 'engine/aHoldemTournamentParityIsFast.law.test.ts',
  holdemMultiwayOpeningBluffIsPriced: 'engine/aHoldemMultiwayOpeningPriceIsFast.law.test.ts',
  holdemMultiwayOpeningValueBetIsPriced: 'engine/aHoldemMultiwayOpeningPriceIsFast.law.test.ts',
  // 2026-12-06 NLH cash Burls / Wave-2 parity: two-sided turn/river facing-bet & raise defence + cash adaptation parity
  holdemFacingBetIsTwoSidedAndRecencyPriced: 'engine/aHoldemCashBurlsParityIsFast.law.test.ts',
  holdemCashAdaptationParityIsPriced: 'engine/aHoldemCashBurlsParityIsFast.law.test.ts',
  // 2026-12-08 holdem-honest-v2: the class-table turn plan and the river price, timed per node on the real tail nodes
  holdemFacingBetIsPlannedOnOwnEvidence: 'engine/aHoldemOwnEvidencePlanIsFast.law.test.ts',
  opponentRecordIsOnePerPlayer:
    'engine/opponentRecord/anOpponentIsReadFromHisOneRecordOnHandOne.law.test.ts',
});

/** Option -> why it cannot add a decision cost worth a law. */
export const OPTION_COST_EXEMPT: Readonly<Record<string, string>> = Object.freeze({
  omahaRiverBetFoldIsPeopleMeasured:
    'replaces each point of the river response curve the price already builds with a lookup in the generated people fold table (omahaPeopleRiverCurve): one multiply per bet size, no sampling, no equity, no new loop',
});

/** An exemption reason is at least this long: a sentence, not a word. */
export const OPTION_COST_EXEMPT_MIN_REASON = 24;

/** The options this gate applies to: priced by name, or off by release default; never an off-only option. */
export const OPTION_COST_PRICED_NAME = /pric/i;

/**
 * The options registered before this gate (2026-11-26), by the first 12 hex of sha256(name). Frozen: a name whose
 * hash is not here needs a law or an exemption. Remove a hash when its option gets either (or leaves the registry).
 */
export const OPTION_COST_GRANDFATHERED: ReadonlySet<string> = new Set([
  '00bfd3bca437',
  '07f32864f5ff',
  '0bbef92f8ca9',
  '0c983d466938',
  '1909d77a005a',
  '1a578e010d7a',
  '23b54b25600b',
  '289b1e03f0dc',
  '291b91de0270',
  '29853f1896c5',
  '2c295a0dccf4',
  '309e40af5736',
  '31c6158cc9d0',
  '3ab1cbaa817f',
  '3ab5c5897836',
  '3b03d28c74a5',
  '3effb10aa9ad',
  '42bd1616d997',
  '46235daba306',
  '4769353c3a40',
  '479a27eab244',
  '4910eb519cc8',
  '52fdf9ca06e1',
  '532289722723',
  '5e31f88f5091',
  '5f0e61272d9b',
  '61739f7b215b',
  '61d8f6261177',
  '67c49ed32c54',
  '685ced2a7df7',
  '69738e44272e',
  '6a436f8a15da',
  '6be0f3f4a264',
  '738bbfd335e8',
  '73baa2bbe21f',
  '7593d7513ec7',
  '765044328738',
  '770055ebad06',
  '7908623b8dcd',
  '7987f750aa29',
  '7c951dd75266',
  '813733d2f91b',
  '83797ca46e74',
  '866fb1a0fd48',
  '89f6f2b175ba',
  '8c129b7f4734',
  '8dfb7a5e282c',
  '90017e42bbfe',
  '94bc527d93f4',
  '9ab4cefc3e5c',
  '9b4d8dc6242c',
  '9dcc61b2d058',
  '9e7a58072cc1',
  'a5c56d672b4e',
  'a78ca45b30ea',
  'ac719ce9b926',
  'ac7eb0a9b026',
  'af9a688610b5',
  'b0ecdb5b9f47',
  'b3ff22458df3',
  'b3ff2f95a69b',
  'b41be549cc06',
  'b421a928e2a5',
  'b64ae13570f1',
  'b6b0419a708e',
  'bb9deb7f57dd',
  'bc5e349c3b75',
  'c0eb7531adbf',
  'c2ae87b1f5b1',
  'c2fb6866e456',
  'c5456d78e353',
  'c87ad2969d66',
  'cb3b511a7d0a',
  'cb3ff987d1f1',
  'cbbc94d8f514',
  'cdf86dcfd2f2',
  'd57e2e682026',
  'd990b364ab62',
  'dd887cc68313',
  'e05f959a78a9',
  'e08037b98cb7',
  'e319ef74039b',
  'ed47827eec00',
  'ee49655fbab1',
  'efe15ac7cae0',
  'f00c069caa84',
  'f231c1597205',
  'f28af1cba30f',
  'f3398b592f59',
  'f793bc015ee0',
  'f82455a62609',
  'fb7c97ed4a12',
  'fcd4efb32a83',
]);

/** The grandfather key of an option name. */
export function optionCostKey(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 12);
}

export interface OptionCostRegistryEntry {
  readonly name: string;
  readonly releaseDefault: string;
  readonly offOnly?: unknown;
}

/** True for an option the gate holds to a cost proof. */
export function optionCostGated(e: OptionCostRegistryEntry): boolean {
  return !e.offOnly && (e.releaseDefault === 'off' || OPTION_COST_PRICED_NAME.test(e.name));
}

/** What a cost law file must contain: the option's name and the relative-cost measurement. */
export function optionCostLawText(name: string, text: string | null): string | null {
  if (text === null) return 'its cost law file does not exist';
  if (!new RegExp(`\\b${name}\\b`).test(text)) return 'its cost law does not name the option';
  if (!/measureRelativeCost\s*\(/.test(text) || !/testing\/relativeCost(\.js)?['"]/.test(text))
    return 'its cost law does not measure with src/testing/relativeCost.ts (measureRelativeCost)';
  return null;
}

/**
 * The gaps: every gated option has exactly one proof (a law that exists, names it and measures relative cost; a
 * reasoned exemption; or a grandfather key), and every law or exemption names a registered gated option. `readLaw`
 * returns a law file's text, or null when it does not exist. Empty when the gate holds.
 */
export function optionCostProofGaps(
  registry: readonly OptionCostRegistryEntry[],
  readLaw: (path: string) => string | null,
  laws: Readonly<Record<string, string>> = OPTION_COST_LAWS,
  exempt: Readonly<Record<string, string>> = OPTION_COST_EXEMPT,
  grandfathered: ReadonlySet<string> = OPTION_COST_GRANDFATHERED
): string[] {
  const gaps: string[] = [];
  const byName = new Map(registry.map((e) => [e.name, e]));
  for (const e of registry) {
    if (!optionCostGated(e)) continue;
    const law = Object.hasOwn(laws, e.name);
    const ex = Object.hasOwn(exempt, e.name);
    const old = grandfathered.has(optionCostKey(e.name));
    if (!law && !ex && !old)
      gaps.push(
        `${e.name}: a priced or default-off option names its relative-cost law (OPTION_COST_LAWS) or a reasoned exemption (OPTION_COST_EXEMPT)`
      );
    if (law && ex) gaps.push(`${e.name}: both a cost law and an exemption`);
    if (law) {
      const why = optionCostLawText(e.name, readLaw(laws[e.name]!));
      if (why) gaps.push(`${e.name}: ${why} (${laws[e.name]})`);
    }
    if (ex && String(exempt[e.name] ?? '').trim().length < OPTION_COST_EXEMPT_MIN_REASON)
      gaps.push(
        `${e.name}: the exemption reason is not a reason (under ${OPTION_COST_EXEMPT_MIN_REASON} characters)`
      );
  }
  for (const [kind, table] of [
    ['cost law', laws],
    ['exemption', exempt],
  ] as const)
    for (const name of Object.keys(table)) {
      const e = byName.get(name);
      if (!e)
        gaps.push(
          `${name}: has ${kind === 'exemption' ? 'an' : 'a'} ${kind} but is not registered`
        );
      else if (!optionCostGated(e))
        gaps.push(
          `${name}: has ${kind === 'exemption' ? 'an' : 'a'} ${kind} but is neither priced nor default-off (or is off-only)`
        );
    }
  const live = new Set(registry.filter(optionCostGated).map((e) => optionCostKey(e.name)));
  for (const key of grandfathered)
    if (!live.has(key))
      gaps.push(
        `grandfather key ${key}: matches no registered priced or default-off option (remove it)`
      );
  return gaps;
}
