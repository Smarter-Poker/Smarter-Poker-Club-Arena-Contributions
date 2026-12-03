/**
 * LAW: an option that is switched ON names its changes per hand, or is on a closed list that may only shrink (2026-12-02, P17).
 *
 * #12468 (2026-12-01) made the over-fold and bluff options of the PLO lane record each change they make in a hand a
 * person was dealt into (`ca_horse_hand_receipts`, `<option>:<before>><after>`), because acted receipts were day
 * counts with no hand and no lane option could be shown acting against a person except by replay. Its law
 * (server/src/engine/HorseHandOptionReceipts.law.test.ts) checks that every MAPPED receipt is recorded and carries no
 * card; nothing checked the other direction. Five options merged the same day (#12454/#12470, #12467, #12472,
 * #12499, #12505) shipped with no per-hand receipt, and the scoreboard of #12487 can only show such an option's day
 * counters. This law fails when an option is ON in the committed switch snapshot while it names no per-hand change
 * (`HAND_OPTION_RECEIPT_OPTIONS` in server/src/engine/HorseHandOptionReceipts.ts) and is on neither closed list.
 *
 * Deterministic: it reads the committed snapshot docs/horse-option-switch-state.json and the source text, never the
 * database. Repair: add the option's before/after rule receipt (HAND_OPTION_RULE_RECEIPTS) at its change site, or,
 * for an option whose change has no point of its own, record why in docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P17.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const RECEIPTS_SRC = 'server/src/engine/HorseHandOptionReceipts.ts';
const SNAPSHOT = 'docs/horse-option-switch-state.json';

/** ON at audit #251 (2026-12-01T19:28Z) before any per-hand receipt named them. May only shrink. */
const ON_BEFORE_PER_HAND_RECEIPTS = Object.freeze([
  'holdemCallDownExcludesCurrentHand',
  'holdemCallDownNeedsStyleEvidence',
  'holdemGearShiftReach',
  'holdemManiacSampleGate',
  'holdemManiacShortHandedReach',
  'holdemPersonaPostflop',
  'holdemProfileCompletenessCap',
  'holdemRiverFullHouseValue',
  'holdemRiverFullHouseValueIsPriced',
  'horseActionTimeIsPublicOnly',
  'huBbDefendsUnreadToPrice',
  'icmBustPaysPlace',
  'omahaBareOverpairOopFlopCheck',
  'omahaBigBetIsPotShare',
  'omahaBigDrawAggression',
  'omahaBlanketRowsOffInPlo45Cash',
  'omahaCardImpact',
  'omahaEliteContinuesVsMeasuredWideThreeBettor',
  'omahaFacingBetEv',
  'omahaFlopPressureCapIsPriced',
  'omahaMadeHandDefenseVsValueLeader',
  'omahaManiacReRaiseWidthMeasured',
  'omahaMathCorePlo5Flop',
  'omahaNoCallColdFourBetWithoutPremium',
  'omahaNoDrawRaiseOutOfPosition',
  'omahaOopReraisedPotStrongRange',
  'omahaOpponentLifetimeHud',
  'omahaOverpairNoOopBarrelVsValueLeader',
  'omahaPairedBoardFoldRespectsPrice',
  'omahaPairedRiverNoThinLeadVsValueLeader',
  'omahaPairedTurnNoBarrelWithoutBoatVsValueLeader',
  'omahaPeoplePriorCountsHiddenBets',
  'omahaPreflopReraiseDefencePricedInPosition',
  'omahaPricedRaiseNeverMakesNonNutRaise',
  'omahaReraiseRangeEarlyPosition',
  'omahaRiverBetPriorIsPotTypeSplit',
  'omahaRiverCurrentNutsCallFloor',
  'omahaRiverMediumBetStrongHandCalls',
  'omahaStrategyInTournaments',
  'omahaStrongHandValue',
  'omahaTurnRiverRaiseIsPriced',
  'omahaTurnRiverRaiseNeedsNuts',
  'omahaValueSizeIsUnreadable',
  'omahaVpipFloorByLimp',
  'styleBigBetHonesty',
  'styleFoldBluff',
  'styleFoldRatePreRepair',
  'styleLongShownMemory',
  'styleRaiseRespect',
  'styleTightMultiSignal',
  'styleTightPlayerExploit',
  'styleTightReRaiserRespect',
  'styleValueBettorNotManiac',
  'styleValueExtraction',
  'tournamentUtilityStackScaledMargin',
  'vpipFloorLimpOnly',
  'vpipFloorLimpOnlyTenHandWindow',
]);

/**
 * Lane options merged with no per-hand receipt that may be switched ON before one is added (the receipt is OWED:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P17, gap list). May only shrink. EMPTY since 2026-12-03 (lead-13
 * RECEIPTS): the seven owed options record their per-hand receipts, proven on their real nodes by
 * server/src/engine/aLaneOptionNamesItsChangesPerHand.law.test.ts, which also refuses a new option registered
 * ON-capable without one. Nothing may be added.
 */
const PER_HAND_RECEIPT_OWED: readonly string[] = Object.freeze([]);

const ACTING = new Set(['on', 'on_shadow']);

/** The options the hand receipts name, read from the source text (the module imports nothing, so text is exact). */
function perHandReceiptOptions(source: string): Set<string> {
  const m = /export const HAND_OPTION_RECEIPT_OPTIONS = \[([\s\S]*?)\] as const;/.exec(source);
  if (!m) throw new Error(`HAND_OPTION_RECEIPT_OPTIONS not found in ${RECEIPTS_SRC}`);
  return new Set([...m[1]!.matchAll(/'([A-Za-z0-9]+)'/g)].map((x) => x[1]!));
}

/** Options ON (or on_shadow) in the snapshot that name no per-hand change and are on neither closed list. */
function onOptionsWithoutPerHandReceipts(
  rows: Record<string, { state: string }>,
  named: Set<string>,
  allowed: readonly string[]
): string[] {
  const ok = new Set(allowed);
  return Object.entries(rows)
    .filter(([o, r]) => ACTING.has(r.state) && !named.has(o) && !ok.has(o))
    .map(([o]) => o)
    .sort();
}

describe('an option that is switched ON names its changes per hand', () => {
  const named = perHandReceiptOptions(readFileSync(join(ROOT, RECEIPTS_SRC), 'utf8'));
  const snapshot = JSON.parse(readFileSync(join(ROOT, SNAPSHOT), 'utf8'));
  const allowed = [...ON_BEFORE_PER_HAND_RECEIPTS, ...PER_HAND_RECEIPT_OWED];

  it('reads the receipt list and the snapshot (not vacuous)', () => {
    expect(named.size).toBeGreaterThanOrEqual(20);
    expect(named.has('omahaFlopRaiseIsPriced')).toBe(true);
    expect(Object.keys(snapshot.rows).length).toBeGreaterThan(50);
  });

  it('every ON option names its changes per hand or is on a closed list', () => {
    expect(
      onOptionsWithoutPerHandReceipts(snapshot.rows, named, allowed),
      'Add the per-hand rule receipt (HAND_OPTION_RULE_RECEIPTS) before switching it ON; see P17.'
    ).toEqual([]);
  });

  it('the owed list is empty and stays empty (2026-12-03): no ON-capable lane option owes its receipt', () => {
    expect(PER_HAND_RECEIPT_OWED).toEqual([]);
    for (const o of [
      'omahaBarrelPlanRollIsPriced',
      'omahaFlopTurnBluffIsLinePriced',
      'omahaFlopTurnBluffRollIsPriced',
      'omahaRaiseFoldIsPeopleMeasured',
      'omahaReraisedFlopFoldIsPriced',
      'omahaRiverBluffRollIsPriced',
      'omahaTurnBetPriorIsPotTypeSplit',
    ])
      expect(named.has(o), o).toBe(true);
  });

  it('the closed lists only shrink: a member that names its changes per hand leaves its list', () => {
    expect(allowed.filter((o) => named.has(o))).toEqual([]);
    for (const list of [ON_BEFORE_PER_HAND_RECEIPTS, PER_HAND_RECEIPT_OWED]) {
      expect([...list]).toEqual([...new Set(list)].sort());
    }
    expect(ON_BEFORE_PER_HAND_RECEIPTS.filter((o) => PER_HAND_RECEIPT_OWED.includes(o))).toEqual(
      []
    );
  });

  it('catches a new option switched ON with no per-hand receipt; shadow and off are not judged', () => {
    const rows = {
      newOn: { state: 'on' },
      newOnShadow: { state: 'on_shadow' },
      newShadow: { state: 'shadow' },
      newOff: { state: 'off' },
      mapped: { state: 'on' },
      listed: { state: 'on' },
    };
    expect(onOptionsWithoutPerHandReceipts(rows, new Set(['mapped']), ['listed'])).toEqual([
      'newOn',
      'newOnShadow',
    ]);
  });
});
