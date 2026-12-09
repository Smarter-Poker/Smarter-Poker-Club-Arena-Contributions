/**
 * PER-HAND OPTION RECEIPTS (2026-11-25, Hold'em Strategy lane).
 *
 * Until now a Horse option left only a daily count in the database
 * (horse_brain_telemetry: day, feature, fires). Which hands it changed lived
 * in the engine host's 72-hour decision journal and nowhere a results query
 * could join. This module is the one definition of the record that closes the
 * gap: for a listed option, each decision the option CHANGED says so in the
 * worker's reply, the table engine (and the Lightning hand host) counts those
 * per hand in memory, and the hand's existing asynchronous save writes one row
 * per (hand, receipt) into public.ca_horse_hand_receipts, for hands a person
 * was dealt into.
 *
 * WHAT A RECEIPT IS, AND ALL IT IS: the option's name, the KIND of action the
 * option was given and the KIND it left (fold, check, call, bet, raise,
 * all_in), and on the row a count of decisions. Nothing else exists in the
 * type or the row text: no card, board, hand strength, equity, amount or
 * seat. The vocabulary is closed (HAND_OPTION_RECEIPT_ROW), enforced here on
 * the way out of the worker, again on the way into the hand's count, and by a
 * CHECK on the table.
 *
 * Measurement only. Nothing reads a receipt to decide anything, and every
 * function here is synchronous, pure and total (it never throws): the
 * decision path and the action path gain no await, I/O or database call.
 * Pinned by HorseHandOptionReceipts.law.test.ts.
 */

/** The options whose changed decisions are recorded per hand. An option joins by being listed here and
 * recording a rule receipt under its own name where it changes the action (BrainTelemetry.noteDecisionRuleReceipt). */
/**
 * PLO-OWNER lead-12 ruling 2026-12-01 (worker WIRING): the PLO4 / PLO5 / NLH cash options of the over-fold and
 * bluff programme record their changes per hand too, so whether an ON option acted in a hand a person was dealt into
 * is read from the hand, not from a replay. Their decisions record a named rule receipt (noteDecisionRuleReceipt);
 * HAND_OPTION_RULE_RECEIPTS names the option each such receipt belongs to. Option names and action words only.
 */
export const HAND_OPTION_RULE_RECEIPTS = {
  omaha_people_prior_changed: 'omahaFacingBetPriorIsPeopleMeasured',
  // omahaPeopleTablesArePerPlayer (lead-16 2026-12-08): the decision with the option off, compared in HorseLogic.decide
  omaha_people_tables_per_player_changed: 'omahaPeopleTablesArePerPlayer',
  omaha_turn_line_prior_changed: 'omahaTurnFacingBetPriorIsLineSplit',
  omaha_mw_river_people_prior_changed: 'omahaMultiwayRiverBetPriorIsPeopleMeasured',
  omaha_hidden_give_up_priced_call: 'omahaHiddenBetsArePricedAsGiveUps',
  omaha_river_frequency_prior_called: 'omahaRiverBetPriorReadsHisFrequency',
  omaha_flop_people_priced_equity_call: 'omahaFlopFacingBetEquityIsPeoplePriced',
  omaha_reraised_pot_priced_fold_reraised: 'omahaReraisedPotFoldReraiseIsPriced',
  omaha_limp_reraise_limped: 'omahaLimpReraiseVsIsoRaiser',
  omaha_limp_reraise_reraised: 'omahaLimpReraiseVsIsoRaiser',
  vpip_floor_limp_raised_fold: 'vpipFloorLimpFoldsToARaise',
  omaha_aces_committed_reraise: 'omahaAcesReraiseWhenCommitted',
  omaha_aces_committed_fold_reraise: 'omahaAcesFoldReraisesWhenCommitted',
  omaha_opener_three_bet_realised_changed: 'omahaOpenerFacingThreeBetRealisedPrice',
  omaha_river_bluff_priced: 'omahaRiverBluffIsPricedOnBlockers',
  omaha_river_bluff_priced_on_range: 'omahaRiverBluffIsPricedOnRangeAdvantage',
  omaha_multiway_river_bluff_priced_on_blockers: 'omahaMultiwayRiverBluffIsPricedOnBlockers',
  omaha_river_bluff_priced_on_people_folds: 'omahaRiverBluffIsPricedOnPeopleFolds',
  omaha_flop_raise_priced_called: 'omahaFlopRaiseIsPriced',
  omaha_flop_raise_priced_folded: 'omahaFlopRaiseIsPriced',
  omaha_flop_raise_priced_resized: 'omahaFlopRaiseIsPriced',
  omaha_reraised_flop_realised_call: 'omahaReraisedFlopFoldIsRealisedPrice',
  holdem_river_people_bluff_bet: 'holdemRiverBluffIsPricedOnPeople',
  holdem_turn_people_bluff_bet: 'holdemTurnBluffIsPricedOnPeople',
  holdem_bluff_roll_people_bet: 'holdemBluffRollIsPricedOnPeople',
  holdem_bluff_roll_people_check: 'holdemBluffRollIsPricedOnPeople',
  holdem_flop_first_bet_priced_bet: 'holdemFlopFirstBetIsPriced',
  holdem_flop_first_bet_priced_check: 'holdemFlopFirstBetIsPriced',
  holdem_tourney_first_bet_priced_bet: 'holdemTournamentFirstBetIsPricedOnPeople',
  horse_slowplay_priced_checked: 'horseSlowplayIsPriced',
  horse_slowplay_priced_bet: 'horseSlowplayIsPriced',
  omaha_token_call_equity_node_keyed: 'omahaCheapCallEquityIsNodeKeyed',
  plo6_equity_budget_measured: 'plo6EquityBudgetIsMeasured',
  holdem_river_people_prior_call: 'holdemRiverFacingBetPriorIsPeopleMeasured',
  omaha_thin_value_priced_bet: 'omahaThinValueBetIsPricedOnContinuingRange',
  plo6_river_bluff_priced_on_people_folds: 'plo6RiverBluffIsPricedOnPeopleFolds',
  omaha_thin_value_priced_check: 'omahaThinValueBetIsPricedOnContinuingRange',
  omaha_value_roll_priced_bet: 'omahaValueRollIsPriced',
  omaha_value_roll_priced_check: 'omahaValueRollIsPriced',
  omaha_value_roll_priced_raise: 'omahaValueRollIsPriced',
  omaha_value_roll_priced_call: 'omahaValueRollIsPriced',
  omaha_value_roll_priced_fold: 'omahaValueRollIsPriced',
  // PLO-OWNER lead-13 worker RECEIPTS 2026-12-03: the seven lane options that shipped ON-capable without a per-hand
  // receipt (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P17). The four whose option-off answer is a random draw (the
  // V38 mix, the bluff rolls) name the action they decided in place of the draw with `before` none.
  omaha_reraised_flop_fold_priced_call: 'omahaReraisedFlopFoldIsPriced',
  omaha_bomb_pot_priced_call: 'omahaBombPotFacingBetIsPriced',
  omaha_bomb_pot_priced_fold: 'omahaBombPotFacingBetIsPriced',
  omaha_bomb_pot_priced_fixed_raise: 'omahaBombPotFacingBetIsPriced',
  omaha_bomb_pot_priced_fixed_call: 'omahaBombPotFacingBetIsPriced',
  omaha_turn_pot_prior_call: 'omahaTurnBetPriorIsPotTypeSplit',
  omaha_raise_fold_people_measured_changed: 'omahaRaiseFoldIsPeopleMeasured',
  omaha_flop_turn_line_priced_decided: 'omahaFlopTurnBluffIsLinePriced',
  omaha_river_bluff_roll_priced_decided: 'omahaRiverBluffRollIsPriced',
  omaha_flop_turn_bluff_roll_priced_decided: 'omahaFlopTurnBluffRollIsPriced',
  omaha_barrel_plan_roll_priced_decided: 'omahaBarrelPlanRollIsPriced',
  // lead-14 RECEIPTS 2026-12-03: #12514 merged ON-capable without one (refused by the registry law on the merge result)
  omaha_raised_own_bet_record_call: 'omahaRaisedOwnBetReadsRaiserRecord',
  // PLO-OWNER lead-14 lane PREFLOPROLL 2026-12-04: the preflop draws decided in place (before: none; the off answer is a draw)
  preflop_deterministic_decided: 'preflopDecisionIsDeterministic',
  // lead-14 OWNCELL 2026-12-03: an input of every record comparison; names the action of each decision in which a price
  // read a record through it (before none, like the options that decide in place of a draw)
  omaha_record_own_cell_decided: 'omahaRecordReadsItsOwnCell',
  // 2026-12-06 horse-recency: per-hand receipts for the three recency & regime-shift adaptation options
  omaha_own_record_recency_changed: 'omahaOwnRecordIsRecencyWeighted',
  omaha_river_freq_recency_changed: 'omahaRiverFreqIsRecencyBlended',
  omaha_river_opening_recency_changed: 'omahaRiverOpeningIsRecencyAndRaisePriced',
  // 2026-12-08 lead-16 regime-read: the recent-record band turned the served heads-up turn/river call or fold
  omaha_own_record_both_ways_called: 'omahaFacingBetOwnRecordPricesBothWays',
  omaha_own_record_both_ways_folded: 'omahaFacingBetOwnRecordPricesBothWays',
  // 2026-12-08 lead-16 regime-v2: his last shown bets' posterior turned the served heads-up turn/river call or fold
  omaha_own_record_posterior_called: 'omahaFacingBetOwnRecordPosteriorPrices',
  omaha_own_record_posterior_folded: 'omahaFacingBetOwnRecordPosteriorPrices',
  // 2026-12-06 horse-recency-wave2: per-hand receipts for the five wave 2 adaptation options
  omaha_small_bet_range_protected_changed: 'omahaSmallBetRangeIsProtected',
  omaha_hud_recency_changed: 'omahaHudReadsAreRecencyBlended',
  omaha_deep_turn_realization_changed: 'omahaDeepTurnRealizationIsDynamic',
  omaha_bet_size_elasticity_changed: 'omahaBetSizeReadsFoldElasticity',
  omaha_seat_relative_aggression_changed: 'omahaSeatRelativeAggressionIsPriced',
  // lead-15 FIND15 2026-12-05: the one-size premium 4-bet (switchable since the preflop hold was lifted by name)
  holdem_premium_four_bet_one_size: 'holdemPremiumFourBetIsOneSize',
  // 2026-12-06 NLH cash Burls / Wave-2 parity: per-hand receipts for two-sided facing-bet/raise defence & adaptation parity
  holdem_facing_bet_two_sided_fold: 'holdemFacingBetIsTwoSidedAndRecencyPriced',
  holdem_facing_bet_two_sided_call: 'holdemFacingBetIsTwoSidedAndRecencyPriced',
  // PLO lead-16 holdem-honest-v2 2026-12-08: the facing bet priced on the bettor's own evidence (call -> fold, fold -> call)
  holdem_own_evidence_call: 'holdemFacingBetIsPlannedOnOwnEvidence',
  holdem_own_evidence_fold: 'holdemFacingBetIsPlannedOnOwnEvidence',
  holdem_cash_adaptation_parity_preflop_changed: 'holdemCashAdaptationParityIsPriced',
  holdem_cash_adaptation_parity_turn_bluff_bet: 'holdemCashAdaptationParityIsPriced',
  holdem_cash_adaptation_parity_opening_changed: 'holdemCashAdaptationParityIsPriced',
  holdem_cash_adaptation_parity_small_bet_changed: 'holdemCashAdaptationParityIsPriced',
  // 2026-12-06 NLH tournament Burls & Wave-2 parity + short-stack/PKO + ICM table-shared cache + aggression registration
  holdem_tourney_postflop_parity_changed: 'holdemTournamentPostflopParityIsPriced',
  holdem_tourney_short_stack_bounty_changed: 'holdemTournamentShortStackAndBountyIsPriced',
  holdem_tourney_icm_cache_table_shared_used: 'holdemTournamentIcmCacheIsTableShared',
  holdem_tourney_aggro_priced_decided: 'holdemTournamentAggressionIsPriced',
  // 2026-12-06 Mandate #1: per-hand receipt for deterministic core EV resolution
  horse_core_ev_deterministic_decided: 'horseCoreEvIsDeterministic',
  // PLO-OWNER lead-14 lane MCSEED 2026-12-04: the decision rested on a node-seeded estimate (before: none; off draws its sample)
  horse_estimates_seeded_decided: 'horseEstimatesAreSeededPerNode',
  // PLO-OWNER lead-9 lane RV (ported & hardened 2026-12-07): counting called-and-mucked river bets changed the river verdict
  omaha_river_mucked_bets_record_changed: 'omahaRiverRecordCountsMuckedBets',
  // lead-15 SEATJOIN 2026-12-05: per-hand receipt when a decision read the player's one opponent record (before: none)
  opponent_record_one_per_player_decided: 'opponentRecordIsOnePerPlayer',
  // lead-14 AGGREAD 2026-12-04: the two-sided wager-frequency price (call -> fold and fold -> call)
  owf_omaha_call: 'opponentWagerFrequencyPricesTheCall',
  owf_omaha_fold: 'opponentWagerFrequencyPricesTheCall',
  owf_holdem_call: 'opponentWagerFrequencyPricesTheCall',
  owf_holdem_fold: 'opponentWagerFrequencyPricesTheCall',
  // PLO lead-16 plo6-facing 2026-12-08: PLO6 turn/river facing-bet price against the bettor line (and the V58/V59 /
  // paired-board folds standing aside for it)
  plo6_facing_bet_line_priced_changed: 'plo6FacingBetIsLinePriced',
} as const;

export const HAND_OPTION_RECEIPT_OPTIONS = [
  'holdemTournamentAllInCallIsPriced',
  'cashDefenceTrimColdCalls',
  'omahaFacingBetPriorIsPeopleMeasured',
  'omahaPeopleTablesArePerPlayer',
  'omahaTurnFacingBetPriorIsLineSplit',
  'omahaMultiwayRiverBetPriorIsPeopleMeasured',
  'omahaHiddenBetsArePricedAsGiveUps',
  'omahaRiverBetPriorReadsHisFrequency',
  'omahaFlopFacingBetEquityIsPeoplePriced',
  'omahaReraisedPotFoldReraiseIsPriced',
  'omahaLimpReraiseVsIsoRaiser',
  'vpipFloorLimpFoldsToARaise',
  'omahaAcesReraiseWhenCommitted',
  'omahaAcesFoldReraisesWhenCommitted',
  'omahaOpenerFacingThreeBetRealisedPrice',
  'omahaRiverBluffIsPricedOnBlockers',
  'omahaRiverBluffIsPricedOnRangeAdvantage',
  'omahaMultiwayRiverBluffIsPricedOnBlockers',
  'omahaRiverBluffIsPricedOnPeopleFolds',
  'omahaFlopRaiseIsPriced',
  'omahaReraisedFlopFoldIsRealisedPrice',
  'holdemRiverBluffIsPricedOnPeople',
  'holdemTurnBluffIsPricedOnPeople',
  'holdemBluffRollIsPricedOnPeople',
  'holdemFlopFirstBetIsPriced',
  'holdemTournamentFirstBetIsPricedOnPeople',
  'horseSlowplayIsPriced',
  'omahaCheapCallEquityIsNodeKeyed',
  'plo6EquityBudgetIsMeasured',
  'holdemRiverFacingBetPriorIsPeopleMeasured',
  'omahaThinValueBetIsPricedOnContinuingRange',
  'plo6RiverBluffIsPricedOnPeopleFolds',
  'omahaValueRollIsPriced',
  'omahaReraisedFlopFoldIsPriced',
  'omahaBombPotFacingBetIsPriced',
  'omahaTurnBetPriorIsPotTypeSplit',
  'omahaRaiseFoldIsPeopleMeasured',
  'omahaFlopTurnBluffIsLinePriced',
  'omahaRiverBluffRollIsPriced',
  'omahaFlopTurnBluffRollIsPriced',
  'omahaBarrelPlanRollIsPriced',
  'omahaRaisedOwnBetReadsRaiserRecord',
  'preflopDecisionIsDeterministic',
  'omahaRecordReadsItsOwnCell',
  'omahaOwnRecordIsRecencyWeighted',
  'omahaRiverFreqIsRecencyBlended',
  'omahaRiverOpeningIsRecencyAndRaisePriced',
  // 2026-12-08 lead-16 regime-read: the recent-record band's call or fold
  'omahaFacingBetOwnRecordPricesBothWays',
  // 2026-12-08 lead-16 regime-v2: the posterior's call or fold
  'omahaFacingBetOwnRecordPosteriorPrices',
  'omahaSmallBetRangeIsProtected',
  'omahaHudReadsAreRecencyBlended',
  'omahaDeepTurnRealizationIsDynamic',
  'omahaBetSizeReadsFoldElasticity',
  'omahaSeatRelativeAggressionIsPriced',
  'holdemPremiumFourBetIsOneSize',
  'holdemFacingBetIsTwoSidedAndRecencyPriced',
  // PLO lead-16 holdem-honest-v2 2026-12-08: the successor, priced on the bettor's own evidence
  'holdemFacingBetIsPlannedOnOwnEvidence',
  'holdemCashAdaptationParityIsPriced',
  'holdemTournamentPostflopParityIsPriced',
  'holdemTournamentShortStackAndBountyIsPriced',
  'holdemTournamentIcmCacheIsTableShared',
  'holdemTournamentAggressionIsPriced',
  'horseCoreEvIsDeterministic',
  'horseEstimatesAreSeededPerNode',
  'omahaRiverRecordCountsMuckedBets',
  // lead-15 SEATJOIN 2026-12-05: one lifetime opponent record per player
  'opponentRecordIsOnePerPlayer',
  // lead-14 AGGREAD 2026-12-04: the two-sided wager-frequency price
  'opponentWagerFrequencyPricesTheCall',
  'plo6FacingBetIsLinePriced',
] as const;
export type HandOptionReceiptOption = (typeof HAND_OPTION_RECEIPT_OPTIONS)[number];

/** The only action words a receipt may carry. */
export const HAND_OPTION_RECEIPT_KINDS = [
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'all_in',
] as const;
export type HandOptionReceiptKind = (typeof HAND_OPTION_RECEIPT_KINDS)[number];

/** One decision an option changed, as the worker's reply carries it. */
export interface HandOptionReceipt {
  option: HandOptionReceiptOption;
  /** The kind of action the option was given; null when it produced the action itself. */
  before: HandOptionReceiptKind | null;
  /** The kind of action the option left. */
  after: HandOptionReceiptKind;
}

/** One decision's reply carries at most this many (BrainTelemetry.DECISION_RULE_RECEIPTS_MAX). */
export const HAND_OPTION_RECEIPTS_PER_DECISION_MAX = 16;
/** One hand keeps at most this many distinct receipt texts; the table's smallint count is capped too. */
export const HAND_OPTION_RECEIPTS_PER_HAND_MAX = 32;
export const HAND_OPTION_RECEIPT_DECISIONS_MAX = 999;

/** The exact text of ca_horse_hand_receipts.receipt: `<option>:<before|none>><after>`. The table's CHECK is this
 * expression with the option names widened to any identifier. */
export const HAND_OPTION_RECEIPT_ROW = new RegExp(
  `^(${HAND_OPTION_RECEIPT_OPTIONS.join('|')}):(none|${HAND_OPTION_RECEIPT_KINDS.join('|')})>(${HAND_OPTION_RECEIPT_KINDS.join('|')})$`
);

const OPTIONS: ReadonlySet<string> = new Set(HAND_OPTION_RECEIPT_OPTIONS);
const KINDS: ReadonlySet<string> = new Set(HAND_OPTION_RECEIPT_KINDS);

/** The kind of an action word, or null for anything that is not one of the six. */
export function handOptionReceiptKind(action: unknown): HandOptionReceiptKind | null {
  return typeof action === 'string' && KINDS.has(action) ? (action as HandOptionReceiptKind) : null;
}

/**
 * The listed options' receipts among one decision's rule receipts, action kinds only, in order; undefined when
 * there is none (the reply then has no such field and is byte for byte what it was). A rule receipt of any other
 * rule, and one whose action is not one of the six kinds, is left out. Never throws.
 */
export function handOptionReceiptsOf(
  ruleReceipts:
    | readonly {
        receipt: string;
        before: { action: string } | null;
        after: { action: string };
      }[]
    | null
    | undefined
): HandOptionReceipt[] | undefined {
  try {
    if (!Array.isArray(ruleReceipts) || ruleReceipts.length === 0) return undefined;
    const out: HandOptionReceipt[] = [];
    for (const r of ruleReceipts) {
      if (out.length >= HAND_OPTION_RECEIPTS_PER_DECISION_MAX) break;
      if (!r) continue;
      const option = OPTIONS.has(r.receipt)
        ? r.receipt
        : Object.hasOwn(HAND_OPTION_RULE_RECEIPTS, r.receipt)
          ? HAND_OPTION_RULE_RECEIPTS[r.receipt as keyof typeof HAND_OPTION_RULE_RECEIPTS]
          : null;
      if (option === null) continue;
      const after = handOptionReceiptKind(r.after?.action);
      const before = r.before === null ? null : handOptionReceiptKind(r.before?.action);
      if (after === null || (r.before !== null && before === null)) continue;
      out.push({ option: option as HandOptionReceiptOption, before, after });
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** The row text of one receipt, or null for anything that is not exactly a listed option and two kinds. */
export function handOptionReceiptText(receipt: unknown): string | null {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  const r = receipt as Record<string, unknown>;
  if (typeof r.option !== 'string' || !OPTIONS.has(r.option)) return null;
  const after = handOptionReceiptKind(r.after);
  if (after === null) return null;
  const before = r.before === null ? 'none' : handOptionReceiptKind(r.before);
  if (before === null) return null;
  return `${r.option}:${before}>${after}`;
}

/**
 * Count one executed decision's receipts into its hand. `receipts` is what a worker reply carried and is not
 * trusted: anything but a list of exact receipts adds nothing. A receipt text counts once per decision, however
 * often the reply repeats it. In memory, bounded, synchronous; never throws.
 */
export function countHandOptionReceipts(tally: Map<string, number>, receipts: unknown): void {
  try {
    if (!Array.isArray(receipts) || receipts.length === 0) return;
    const seen = new Set<string>();
    for (const receipt of receipts.slice(0, HAND_OPTION_RECEIPTS_PER_DECISION_MAX)) {
      const text = handOptionReceiptText(receipt);
      if (text === null || seen.has(text)) continue;
      seen.add(text);
      const had = tally.get(text);
      if (had === undefined && tally.size >= HAND_OPTION_RECEIPTS_PER_HAND_MAX) continue;
      tally.set(text, Math.min(HAND_OPTION_RECEIPT_DECISIONS_MAX, (had ?? 0) + 1));
    }
  } catch {
    /* a receipt is evidence; it never endangers the action being taken */
  }
}

/**
 * The hand's count as the settlement snapshot carries it to the hand save: a plain copy, or undefined when
 * nothing was counted (or the count is not there at all). Never throws: evidence never endangers a settlement.
 */
export function handOptionReceiptCounts(tally: unknown): Record<string, number> | undefined {
  try {
    if (!(tally instanceof Map) || tally.size === 0) return undefined;
    const out: Record<string, number> = {};
    for (const [receipt, n] of tally)
      if (
        typeof receipt === 'string' &&
        HAND_OPTION_RECEIPT_ROW.test(receipt) &&
        Number.isInteger(n)
      )
        out[receipt] = n;
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** One row of public.ca_horse_hand_receipts. */
export interface HorseHandReceiptRow {
  hand_id: string;
  receipt: string;
  decisions: number;
}

/**
 * The rows one hand writes: one per receipt text, each re-checked against the closed row text. Empty for an
 * empty count, a missing hand id, or texts that are not receipts. Never throws.
 */
export function horseHandReceiptRows(
  handId: string,
  counts: Readonly<Record<string, number>> | null | undefined
): HorseHandReceiptRow[] {
  if (typeof handId !== 'string' || handId.length === 0 || !counts || typeof counts !== 'object')
    return [];
  const rows: HorseHandReceiptRow[] = [];
  for (const [receipt, n] of Object.entries(counts)) {
    if (rows.length >= HAND_OPTION_RECEIPTS_PER_HAND_MAX) break;
    if (!HAND_OPTION_RECEIPT_ROW.test(receipt)) continue;
    if (!Number.isInteger(n) || n < 1) continue;
    rows.push({
      hand_id: handId,
      receipt,
      decisions: Math.min(HAND_OPTION_RECEIPT_DECISIONS_MAX, n),
    });
  }
  return rows;
}
