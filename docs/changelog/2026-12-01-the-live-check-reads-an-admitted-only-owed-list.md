# The Live Check Reads An Admitted-Only Owed List

Date: 2026-12-01. Lane: Horse Decisions. Scripts, tests and docs only; no engine change.

## What Was Wrong

`scripts/sql/variety-drain-live-check.sql` printed `owed_waiting_now: 0 waiting` on nearly every read of the 7 AM CST build of 2026-11-30, while about 20 games had been admitted a start and had not dealt (both 5/10 fixed-limit games among them, on about 140 beats that day).

## Why It Broke

The row counted the games on the newest heartbeat's owed list. That was right while the fleet owed a start to every plan game with no table: a waiting game was on every beat. #12435 (2026-11-29, the most played games get the tables) made an owed start only a start the cap admits, and the heartbeat says so in `detail.owed_starts_admitted_only`. A game is now on the list only on the cycles its table is admitted: 85 of 1,892 beats, about 20 games on each, and none on the beat after. The check was not changed with the meaning of the key it reads, and every row still read PASS or INFO.

## The Fix

When the newest beat that was not withheld carries `owed_starts_admitted_only`, `owed_waiting_now` counts the games admitted a start on any beat of the last 60 minutes that have not dealt since, timed from their first admission of the window, and its evidence says that is what it counts. Without the key it reads the newest beat alone, exactly as before. Both reads of "the newest beat that was not withheld" now come from one CTE (`read_beat`).

## Hardening

- `tests/unit/varietyDrainLiveCheckCap.pg.test.ts` runs the shipped statement on a real PostgreSQL: a game admitted on an earlier beat and never dealt is counted; the same game that dealt after its admission is a start made and not waiting; a build without the key reads the newest beat alone. The first case fails on the old statement.
- `tests/unit/varietyDrainLiveCheck.test.ts` pins the key read, the 60 minute window and the evidence wording.
- `docs/HORSE-DECISIONS-REGRESSION-METHOD.md`: a defects row for this and for the limit games fix (#12419), and three traps (a report day computed in UTC, a heartbeat key whose meaning another lane changed, a game with no table is no longer a defect by itself).

## Also In This Change (Docs)

The three dark Hold'em option documents (`horseSlowplayIsPriced`, `v17PosIsPriced`, `v78NoCommittingBluffRaiseIsPriced`) now carry the 2026-11-28 harness grades and people-only measurements that until now lived only in the lane's checkpoint. All three stay OFF.

## Not Changed

`owed_starts_made` already times a wait to the game's first dealt hand and needs no change. A wait that was running at the release is still timed from `variety_owed_since`; under an admitted-only list that time restarts at each admission, so such a wait keeps its "minimums" label.
