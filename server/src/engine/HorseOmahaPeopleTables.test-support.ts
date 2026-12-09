/**
 * Test support of omahaPeopleTablesArePerPlayer (PLO lead-16 2026-12-08): the option set its laws decide with.
 */
/** The people-priced Omaha options on in production when the law was written (2026-12-08 switch state). */
export const PEOPLE_TABLES_LIVE_BASE = Object.freeze({
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaPeoplePriorCountsHiddenBets: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaRiverBetPriorIsPotTypeSplit: true,
  omahaRiverBetPriorReadsHisFrequency: true,
  omahaMultiwayRiverBetPriorIsPeopleMeasured: true,
  omahaRiverBluffIsPricedOnPeopleFolds: true,
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
  omahaMultiwayRiverBluffIsPricedOnBlockers: true,
  omahaReraisedPotFoldReraiseIsPriced: true,
  omahaFlopPressureCapIsPriced: true,
  omahaFlopFacingBetEquityIsPeoplePriced: true,
  omahaFlopRaiseIsPriced: true,
});
