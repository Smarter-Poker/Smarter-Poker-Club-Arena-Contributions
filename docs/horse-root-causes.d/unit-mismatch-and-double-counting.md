---
legacy-id: P7
group: Process Defects
options: []
guards:
  [anOmahaRiverBetPriorIsPotTypeSplit.law.test.ts, anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts]
kind: process
---

### P7. Unit mismatch and double counting (E and the river pot type)

- Covered per option above (#12345, #12347, #12428), each pinned by a law that fails on revert.
- Why one repository-wide law cannot be written today (checked 2026-12-01 on f055146634b8): no function sees both keys. The bettor's record is built in `HorseOmahaBetRead` (`omahaBetReadOwnCellOf`: user, variant, street, size bucket, line, hidden flag, speed) and read in `HorseLogic.ts`, which hands the prior modules only a count pair (`record: { shown, value }`). The people side is built by other functions with other key types (`omahaPeopleNonTop20` and `omahaPeopleRiverRegionCell`: street, size, raise, multiway, hidden; `omahaRiverPotCell`: pot type; the turn line cells: flop line). `omahaPeoplePriorRecordRatio` divides by whatever `pNT` its caller passes. A law of the form "built by the same key function" needs both sides to be values of one key type made by one builder and carried with the record, which is a change to decision code (the record type and every caller); this lane changes no decision code. What pins it now: per option, a test that an average person's record (his rate equal to people's in the record's own unit) leaves the cell where it is (`anOmahaRiverBetPriorIsPotTypeSplit.law.test.ts`), and that a correction does not double count (`anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts`). The refactor that would make the law expressible: a `PeopleCellKey` type built once from the public node and carried with the record, and `omahaPeoplePriorRecordRatio` taking the key instead of `pNT`. Done 2026-12-03: see "The Record Key Class Of Bug" (`HorseRecordKey.ts`, the one ratio taking a keyed reference, three laws).
