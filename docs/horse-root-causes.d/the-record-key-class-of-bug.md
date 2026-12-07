---
group: The Record Key Class Of Bug
options: []
guards:
  [
    aRecordReadOrWriteUsesTheSharedKey.law.test.ts,
    aRecordKeyRefusesMixedUnits.test.ts,
    aRecordReaderKeyHasAWriter.law.test.ts,
  ]
kind: process
---

## The Record Key Class Of Bug

Four incidents, one shared key (lead-13 worker KEYTYPE, 2026-12-03; lane record `plo-lead7-01TLQer8/l13-keytype/BUILD.md`).

### The Four Incidents

A bettor's own record (the bet-read learner, `HorseOmahaBetRead`) reached each price as a bare count pair (`{ shown, value }`), and the people share it was compared with reached it as a bare number. Neither carried the key it was measured in, so a reader could compare a record of one cell with a people share of another and nothing showed it. Class K4. It happened four times, each time found late by a memory-on replay:

1. #12144 (2026-11-26, the value definition): the record's "value" is a shown holding that beats 80% of holdings; it was compared with the price's bluff share, which uses the price's value region. Fix: people's share in the record's unit (`nonTop20`).
2. #12345 (2026-11-28, the pot type): `omahaRiverBetPriorIsPotTypeSplit` read the pot-blind record against the re-raised cell's share (0.551), so an average person's record read as 0.417 / 0.551 = 0.76 and cancelled the split. Fix: the pot-blind reference.
3. #12428 (2026-11-29, the flop line): with the hidden-bets key on the checked-flop line, the reference was the checked-line cell and the record was line-blind. Fix (option `omahaTurnCheckedFlopRecordIsLineCell`): the checked-through record.
4. #12505 / #12558 (2026-12-01, the barrel line and the size band): the turn-pot price read the barrel record (learner bands 0.505 / 0.805) against people's line-blind heads-up share in the price's bands (0.4 / 0.7 / 1.1). Fix: `omahaTurnPotRecordReference`, the learner's cell and band.

How it got there: every price wrote its own comparison, and every fix corrected one comparison inside one option, so the next price or the served path kept the old pairing (the open gaps of the turn-pot and P7 sections said so). P7 recorded why no repository law could be written: no function saw both keys.

### The Shared Key

`server/src/engine/HorseRecordKey.ts` (no decision change):

- Branded units `PotFraction`, `BigBlinds` and `Chips`; a size in one unit does not compile where another is expected.
- One constructor, `recordKeyOf`, for every dimension a record or a reference cell is keyed by: store, game, street, line, band system and band, pot type, field, hidden counting and value definition. The brand is not exported.
- The learner's cells are written and read through one accessor (`familyOf`, `seenAt`, `raiseCellOf`). Every reader builds its key with `omahaOwnRecordKeyOf` and reads `omahaOwnRecordOf`, which returns the record with its key.
- Every people reference returns its value with its key (`omahaPeopleNonTop20Reference`, `omahaPeopleCellKeyOf`, `omahaTurnPotRecordReferenceKeyed`, the line cell's key). The one ratio function `omahaPeoplePriorRecordRatio(record, reference)` replaces the two inline copies in the turn line prior and the flop cap region.
- A census that only laws install records each comparison, read and write. Production pays one null check.

Zero decision change, measured before the PR: the memory-on real-node replay of 6,033 people-present decisions facing a wager (2026-11-24 to 12-01; seeds 1, 7, 42; the production switch set, plus an arm with the eight off record options on) gives the same bytes on main and on the refactor (kinds and receipts of every node); flag-off check 0 differences.

### Guards

- `aRecordReadOrWriteUsesTheSharedKey.law.test.ts` (static): no engine source calls the old positional readers, touches a cell family outside the accessor, writes the ratio arithmetic outside the one function, makes a `RecordKey` by a cast, or reads a record without building its key. Its own test applies each bypass and expects a failure.
- `aRecordKeyRefusesMixedUnits.test.ts` (types): six mixed-unit calls carry `@ts-expect-error`; dropping a brand makes a directive unused and the TypeScript check fails.
- `aRecordReaderKeyHasAWriter.law.test.ts` (runtime): real decisions replayed with the production learner under the census. Every record that reaches a comparison carries its key, every key a reader reads is one the learner writes, and every comparison either agrees or is listed in `KNOWN_RECORD_KEY_MISMATCHES`. A listed one that no longer occurs fails too, so the list only shrinks.
- Mutation checks (lane record): a reader put back on the positional reader, inline ratio arithmetic, the L2 fix made without updating the list, a record spread without its key, the learner no longer writing barrel cells, and the `PotFraction` brand dropped each fail their guard.

### Known Live Mismatches

The census lists 14 comparison classes that read a record against a reference measured in another key. The findings are L1 (learner bands against price bands, every served price except the turn-pot one), L2 (a shown-only record against a hidden-counted reference, the turn line prior), L4 (a line-blind or barrel record against another line's cell), L5 (a field-pooled record against a heads-up or multiway cell), L7 (a per-game record against a game-pooled cell) and L8 (a pot-blind record against a pot-type split cell). L3 is chosen before the key is built: the reader takes the barrel cell for any wager on the street before, but the learner files only a first bet there. No key difference shows L3, so it is recorded here and owned by the fix option. Measured on the replay above, with the reader switched to the matching key: L1, L4 and L5 together change 128 decisions (74 fold to call, 53 call to fold, 1 raise to call); added calls realised +45.23 +/- 38.45 bb (n 30) and removed calls -1.34 +/- 43.56 (n 26). L2 changes 9 (fold to call) and L3 changes 6 (fold to call). The lead ruled that each is a math error by construction. They change live decisions, so they ship as one graded default-off option and not inside this refactor; each fixed class leaves the list only when that option is on.

### Gaps

- Hold'em records (`HorseHoldemBetRead`) are not on the shared key yet. The NLH lane found no unit mismatch there (the record is region counts, not a ratio).
- L3 is not visible to the key. The line of a node is computed by the reader (`omahaMeasuredLineOf`) and not by the learner's own predicate.
- The census fixture holds 108 decisions. A comparison class that only occurs outside it is not listed and not caught until a fixture holds it.
