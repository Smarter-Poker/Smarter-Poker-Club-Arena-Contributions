---
group: Opponent Records
options: [omahaOwnRecordReadsLongWindow, holdemOwnRecordReadsLongWindow]
guards:
  [
    server/src/engine/anOpponentRecordLongWindow.law.test.ts,
    server/src/engine/anOwnRecordLongWindowReadIsFast.law.test.ts,
  ]
---

### omahaOwnRecordReadsLongWindow and holdemOwnRecordReadsLongWindow (lane INFRA, 2026-12-01)

- Symptom: a person who makes a given bet a few times a month never has an own record, so every option that reads the bettor's own record first (own record, then people, then the anchor) falls to the people cell for him; lead-9 (NLOF2) could not build a three-way river own record ("the record can never form"), and several accepted residuals rest on it. Measured Nov 24 - Dec 1: 134 Horse decisions a day facing a person's first bet read an empty own cell; a 30-day window fills 44 a day of them (90 days: 46).
- Why and how it broke: `HorseOmahaBetRead` (2026-11-20) and `HorseHoldemBetRead` (2026-11-27) were built "memory only, rebuilt at every boot ... so it needs no table and no migration", on the boot read of `HorseExploitHydrator` (`EXPLOIT_HYDRATION_WINDOW_HOURS` = 72, a window chosen in October for the decayed maniac read, whose 30-hand half-life makes older hands immaterial). The bet records keep raw counts with no decay, and their rare cells need weeks, so the 72-hour window that was right for the first reader became the binding limit of the later ones; no record stated its window, so nothing showed it.
- Fix: a LONG LAYER kept at the source: the learners' own per-hand increments in `horse_own_record_hands` (migration 20261201164409; written by the owning worker, back-filled by `server/scripts/horse-own-record-backfill.ts`), loaded once per worker for hands older than the boot read, each at its age weight 2^(-age / half-life), and added cell by cell only inside the options' frame; a read from it states its window. Settings `horse.opponentRecordWindowDays` (default 3 = today) and `horse.opponentRecordHalfLifeDays` (30). Default OFF; Evidence NOT MET until graded.
- Guard: `server/src/engine/anOpponentRecordLongWindow.law.test.ts` (flag-off identity with a loaded layer, the ON equivalence that fails when the frame is bypassed, the half-life weight, no double count, the decay-clock refusal, the row codec) and `server/src/engine/anOwnRecordLongWindowReadIsFast.law.test.ts`.
- Gaps: the hold'em record keeps heads-up river cells only, so a three-way river own record still has no cell to fill (a new cell is a decision change, not a window); the long layer is loaded once per worker boot (a changed window or half-life takes effect at the next boot); rows are never deleted (about 1,000 a day).
