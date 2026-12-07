---
group: The Record Key Class Of Bug
options: [omahaRecordReadsItsOwnCell]
guards: [anOmahaRecordReadsItsOwnCell.law.test.ts]
---

### omahaRecordReadsItsOwnCell (lead-14 worker OWNCELL, 2026-12-03)

- Symptom: the record-key census (`the-record-key-class-of-bug.md`) listed 14 live comparison classes (L1, L2, L3, L4, L5, L7, L8) where a price read an opponent's own bet record against a people reference measured in a different key (size band, line, field, pot type, hidden counting, or game).
- Why and how: every price had evolved its own ad-hoc comparison against bare `{ shown, value }` counts before `HorseRecordKey.ts` unified the key; fixing live mismatches changes live decisions, so the fixes ship behind one graded default-off option rather than inside the zero-diff key refactor. Class K4.
- Fix: `omahaRecordReadsItsOwnCell` (default OFF, `docs/horse-option-authority.d/omahaRecordReadsItsOwnCell.md`): every reader passes `omahaOwnRecordOf(user, key, true)`, so the record carries people's share in its own cell (the learner's population row of the same key, every person but him), and the one ratio, the river priors, the flop cap region and the measured range read that share. It also covers L2 (the turn line record counts hidden bets where its cell does) and L3 (the barrel cell by the learner's own rule). Graded once: G1 FAILS on one raise that becomes a call (the flop raise price reads the flop cap region), and G2 to G5 pass (added calls +57.13 +/- 37.48 bb, n 31; removed calls -8.83 +/- 43.54, n 26). Per-hand receipt (P17, lead-14 worker OWNCELL): `omaha_record_own_cell_decided`, before none, after the action of each outermost decision in which a price read a record through the option; telemetry only, no decision changed. While the option is off, `KNOWN_RECORD_KEY_MISMATCHES` still names every class.
- Guard: `anOmahaRecordReadsItsOwnCell.law.test.ts` (with the option on, the census is like with like; a gate bypass fails two tests).
