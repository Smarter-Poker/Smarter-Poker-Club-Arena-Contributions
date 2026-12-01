/**
 * LAW: A PAIRED OPTION ACTS ONLY WITH ITS PARENTS ON (PLO-OWNER lead-12 ruling 2026-12-01, worker WIRING).
 *
 * Four options were graded only with other options on, and their declarations said "never ON alone": B
 * omahaTurnFacingBetPriorIsLineSplit (with A omahaPeoplePriorCountsHiddenBets; alone its heads-up bars failed), E
 * omahaHiddenBetsArePricedAsGiveUps (stacked on A and B), R omahaRiverBluffRollIsPriced (with C
 * omahaRiverBluffIsPricedOnPeopleFolds; R alone failed its cards) and omahaAcesFoldReraisesWhenCommitted (after
 * omahaAcesReraiseWhenCommitted). The rule lived only in declarations, so one lane rolling a parent back alone would
 * have put a failed configuration live. The engine now reads each child only with its parents on (behaviour laws in
 * each option's own law file: anOmahaTurnFacingBetPriorIsLineSplit, anOmahaHiddenBetsArePricedAsGiveUps,
 * HorseOmahaBluffRollIsPriced, anOmahaAcesFoldReraisesWhenCommitted); this file holds the shadow stage to the same
 * pairs: a staged re-decision of a child passes its parents true, so the child's shadow measures the pair (R's shadow
 * re-decides with C true while C is itself in shadow), and the switch tool keeps the order
 * (scripts/ops/horse-option-switch-lib.mjs PAIRED_OPTION_PARENTS, tests/unit/horseOptionSwitchCli.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { OPTION_SHADOW_STAGE, optionShadowStageCompanions } from './HorseOptionShadowStage.js';
import { omahaBluffRollSiteIsOn } from './HorseOmahaBluffRollIsPriced.js';

const PAIRS: Record<string, string[]> = {
  omahaTurnFacingBetPriorIsLineSplit: ['omahaPeoplePriorCountsHiddenBets'],
  omahaHiddenBetsArePricedAsGiveUps: [
    'omahaPeoplePriorCountsHiddenBets',
    'omahaTurnFacingBetPriorIsLineSplit',
  ],
  omahaRiverBluffRollIsPriced: ['omahaRiverBluffIsPricedOnPeopleFolds'],
  omahaAcesFoldReraisesWhenCommitted: ['omahaAcesReraiseWhenCommitted'],
  omahaTurnBetPriorIsPotTypeSplit: ['omahaFacingBetPriorIsPeopleMeasured'],
};

describe('LAW: a paired option acts only with its parents on', () => {
  it('every child is staged with its parents as companions, so its shadow measures the pair', () => {
    for (const [child, parents] of Object.entries(PAIRS)) {
      expect(OPTION_SHADOW_STAGE[child], child).toBeDefined();
      expect([...(OPTION_SHADOW_STAGE[child]!.companions ?? [])].sort(), child).toEqual(
        [...parents].sort()
      );
      // flipped to true with no parent on: every parent is passed true
      expect(optionShadowStageCompanions(child, true, {})).toEqual(
        Object.fromEntries(parents.map((p) => [p, true]))
      );
      // a parent already on is not re-passed; flipping to false passes none
      expect(
        optionShadowStageCompanions(child, true, Object.fromEntries(parents.map((p) => [p, true])))
      ).toEqual({});
      expect(optionShadowStageCompanions(child, false, {})).toEqual({});
    }
  });

  it('R re-decides with C while C is only in shadow (C is passed false to the acted decision)', () => {
    const acted = { omahaRiverBluffIsPricedOnPeopleFolds: false };
    const extra = optionShadowStageCompanions('omahaRiverBluffRollIsPriced', true, acted);
    expect(extra).toEqual({ omahaRiverBluffIsPricedOnPeopleFolds: true });
    expect(
      omahaBluffRollSiteIsOn(
        { ...acted, ...extra, omahaRiverBluffRollIsPriced: true },
        'river_table',
        'river'
      )
    ).toBe(true);
    expect(
      omahaBluffRollSiteIsOn(
        { ...acted, omahaRiverBluffRollIsPriced: true },
        'river_table',
        'river'
      )
    ).toBe(false);
  });
});
