/**
 * LAW: the Horse option root-cause record keeps its method and names only guards that exist
 * (2026-12-01, PLO-OWNER lead-12 worker HARDEN; owner order of 2:24 AM CST Dec 1: find why each fix broke, harden it,
 * keep the method in the repository and in every handoff).
 *
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md records, per fix, the symptom, the cause, the commit that introduced
 * it, the fix and the test that fails if the fix is reverted. A record that names a test that was renamed or deleted
 * reads as protection that is not there (the K9 class of that file: a guard that does not reach what it claims). So:
 *   - the method section and its five steps stay, with the handoff rule;
 *   - every test file it names exists;
 *   - every option it lists has a section, and every option named in a section heading is a registered option;
 *   - the policy reference index and the authority directory README point at it;
 *   - it carries no em dash (owner copy rule).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DOC = 'docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md';
const text = readFileSync(join(ROOT, DOC), 'utf8');

/** The fixes of 2026-11-26 to 2026-12-01 the owner order covers: each keeps its own section. */
const COVERED = [
  'omahaFacingBetPriorIsPeopleMeasured',
  'omahaPeoplePriorCountsHiddenBets',
  'omahaTurnFacingBetPriorIsLineSplit',
  'omahaFlopPressureCapIsPriced',
  'omahaFlopFacingBetEquityIsPeoplePriced',
  'omahaRiverBetPriorIsPotTypeSplit',
  'omahaRiverBetPriorReadsHisFrequency',
  'omahaMultiwayRiverBetPriorIsPeopleMeasured',
  'omahaReraisedPotFoldReraiseIsPriced',
  'omahaFlopRaiseIsPriced',
  'omahaHiddenBetsArePricedAsGiveUps',
  'omahaRiverBluffIsPricedOnBlockers',
  'omahaRiverBluffIsPricedOnRangeAdvantage',
  'omahaMultiwayRiverBluffIsPricedOnBlockers',
  'omahaRiverBluffIsPricedOnPeopleFolds',
  'omahaRiverBluffRollIsPriced',
  'holdemRiverBluffIsPricedOnPeople',
  'holdemTurnBluffIsPricedOnPeople',
  'holdemRiverFacingBetPriorIsPeopleMeasured',
  'vpipFloorLimpFoldsToARaise',
  'vpipFloorLimpOnlyTenHandWindow',
  'omahaLimpReraiseVsIsoRaiser',
  'omahaAcesReraiseWhenCommitted',
  'omahaAcesFoldReraisesWhenCommitted',
  // 2026-12-02 (hardening audit of the 2026-12-01 merges, P17): every option section is listed here
  'omahaTurnBetPriorIsPotTypeSplit',
  'omahaReraisedFlopFoldIsPriced',
  // 2026-12-03 lead-14 BOMBPOT
  'omahaBombPotFacingBetIsPriced',
  // 2026-12-03 lead-13 FLOP3B
  'omahaReraisedFlopFoldIsRealisedPrice',
  'omahaRaiseFoldIsPeopleMeasured',
  'omahaFlopTurnBluffIsLinePriced',
  'omahaBarrelPlanRollIsPriced',
  // 2026-12-02 FACERAISE (#12514): its section names its law and cost guards
  'omahaRaisedOwnBetReadsRaiserRecord',
  'omahaOpenerFacingThreeBetRealisedPrice',
  // 2026-12-02: #12507 added this section while #12579 added the rule that every section is listed; both merged.
  'omahaOwnRecordReadsLongWindow',
  'holdemOwnRecordReadsLongWindow',
  // 2026-12-04 lead-14 lane MCSEED
  'horseEstimatesAreSeededPerNode',
  'omahaThinValueBetIsPricedOnContinuingRange',
  'omahaValueRollIsPriced',
  // 2026-12-04 lead-14 MTTBET (P24)
  'holdemTournamentFirstBetIsPricedOnPeople',
  // 2026-12-06 horse-recency
  'omahaOwnRecordIsRecencyWeighted',
  'omahaRiverFreqIsRecencyBlended',
  'omahaRiverOpeningIsRecencyAndRaisePriced',
  // 2026-12-06 horse-recency-wave2
  'omahaSmallBetRangeIsProtected',
  'omahaHudReadsAreRecencyBlended',
  'omahaDeepTurnRealizationIsDynamic',
  'omahaBetSizeReadsFoldElasticity',
  'omahaSeatRelativeAggressionIsPriced',
  // 2026-12-05 lead-15 FIND15 (P30)
  'holdemPremiumFourBetIsOneSize',
  // 2026-12-05 lead-15 FIND15 (P31)
  'omahaCheapCallEquityIsNodeKeyed',
  // 2026-12-06 nlh-cash-burls-parity
  'holdemFacingBetIsTwoSidedAndRecencyPriced',
  'holdemCashAdaptationParityIsPriced',
  // 2026-12-06 NLH tournament Burls & Wave-2 parity + short-stack/PKO + ICM table-shared cache + aggression registration
  'holdemTournamentPostflopParityIsPriced',
  'holdemTournamentShortStackAndBountyIsPriced',
  'holdemTournamentIcmCacheIsTableShared',
  'holdemTournamentAggressionIsPriced',
  // 2026-12-06 Mandate #1 math-core determinism
  'horseCoreEvIsDeterministic',
];

/** Where a bare test file name is looked up. */
const TEST_DIRS = [
  'server/src/engine',
  'server/src/engine/horseDecision',
  'tests',
  'tests/operations',
];

function resolveTestFile(name: string): string | null {
  if (name.includes('/')) return existsSync(join(ROOT, name)) ? name : null;
  for (const d of TEST_DIRS) if (existsSync(join(ROOT, d, name))) return `${d}/${name}`;
  return null;
}

describe('LAW: the Horse option root-cause record keeps its method and names only guards that exist', () => {
  it('keeps the method, its five steps and the handoff rule', () => {
    expect(text).toContain('## The Method');
    for (const h of [
      '### 1. Verify that the fix is a real source fix, not a patch',
      '### 2. Find why it broke and how it got there',
      '### 3. Harden it',
      '### 4. Record it',
      '### 5. Hand it over',
    ])
      expect(text).toContain(h);
    expect(text).toMatch(/Every handoff prompt includes this method/);
    expect(text).toContain('## Gaps Still Open');
  });

  it('every test file it names exists', () => {
    const named = [
      ...new Set(
        [...text.matchAll(/`([A-Za-z0-9_./-]+\.test\.(?:ts|py|mjs))`/g)].map((m) => m[1]!)
      ),
    ];
    expect(named.length).toBeGreaterThan(20);
    expect(named.filter((n) => resolveTestFile(n) === null)).toEqual([]);
  });

  it('every covered option has a section, and every option in a section heading is registered', () => {
    // The option switch registry and the data ledger's flag entries (the VPIP floor options are ledger flags).
    const registry = [
      'server/src/engine/HorseOptionSwitch.ts',
      'server/src/engine/HorseDataLedger.ts',
    ]
      .map((f) => readFileSync(join(ROOT, f), 'utf8'))
      .join('\n');
    const headings = [...text.matchAll(/^### (.+)$/gm)].map((m) => m[1]!);
    const inHeadings = new Set(
      headings.flatMap((h) =>
        [...h.matchAll(/\b((?:omaha|holdem|vpip|horse)[A-Z][A-Za-z]+)\b/g)].map((m) => m[1]!)
      )
    );
    expect(COVERED.filter((o) => !inHeadings.has(o))).toEqual([]);
    // 2026-12-02: a section cannot be dropped silently either: every option named in a section heading is covered
    // (sections for #12472, #12499 and #12505 existed on 2026-12-01 while this list did not hold them).
    expect([...inHeadings].filter((o) => !COVERED.includes(o)).sort()).toEqual([]);
    expect([...inHeadings].filter((o) => !registry.includes(`'${o}'`))).toEqual([]);
  });

  it('the policy reference index and the authority README point at it', () => {
    expect(readFileSync(join(ROOT, 'docs/agent-policy/REFERENCE-INDEX.md'), 'utf8')).toContain(DOC);
    expect(readFileSync(join(ROOT, 'docs/horse-option-authority.d/README.md'), 'utf8')).toContain(
      'HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md'
    );
  });

  it('carries no em dash', () => {
    expect(text.includes('—')).toBe(false);
  });
});
