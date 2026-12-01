# The Live Check Says How Many Slots Are Free

Date: 2026-12-01. Lane: Horse Decisions. Scripts, tests and docs only; no engine change.

## What Was Wrong

`scripts/sql/variety-drain-live-check.sql` printed `owed_waiting_now: 31 admitted a start in the last 60 minutes and not dealing` at 5:21 AM CST on 2026-12-01. Read alone that is 31 tables that should be dealing and are not. The room had 7 tables counted against a cap of 8: one free slot.

## Why It Misled

Since #12435 a game is on the owed list only on the cycles the hourly plan admits its table, and the plan admits each dormant game in turn. The row counts every game admitted in the last hour that has not dealt, so its number is the length of the queue for the free slots, never the number of free slots. The row carried nothing to tell the two apart.

## The Fix

On an admitted-only owed list the row now ends with the room at this moment: `; room now: 1 free slot(s) (7 counted, cap 8), so at most that many of them can be dealing at once`. Free slots are the cap of `fn_cash_hourly_table_range()` minus the tables of `fn_cash_hourly_table_capacity_census()`, never below 0 (a room above a cap that fell has none). A build without `owed_starts_admitted_only` keeps its wording.

## Hardening

- `tests/unit/varietyDrainLiveCheckCap.pg.test.ts` runs the shipped statement on a real PostgreSQL: 31 admitted games with 7 counted against a cap of 8 read one free slot; a room at its cap and a room above a cap that fell read 0; a build without the key prints no room. It fails on the old statement, and the older admitted-only case now expects the room too.
- `tests/unit/varietyDrainLiveCheck.test.ts` pins the expression and its floor of 0.
- `docs/HORSE-DECISIONS-REGRESSION-METHOD.md`: a defects row, and a trap for the night finding below.

## What The Night Measurement Found (No Engine Change Here)

Admitted starts do not deal from 3 AM to 8 AM Chicago because the Stable Hand night cap binds, not the hourly table cap and not the drain. On 2026-12-01 the cap was 30 bodies and 39 seats on Midway Union; the room held 30 to 38 bodies and 40 to 47 seats on every beat from 4 AM to 8 AM, and the fleet refused every new body at the host cap (`gates.host_cap`). That holds about six tables of five or six players against an hourly cap of 15, 10, 8, 7 and 9. The night cap is an owner ruling (2026-09-04, 2026-11-13) and belongs to Horse staffing; nothing in the drain or the variety walk is at fault. The same measurement found the fleet and the Stable Hand controller counting two different populations for that cap, which is reported to the staffing owner and not changed here.

## Not Changed

Every other row. The count itself, its 60 minute window and its timing are as #12457 left them.
