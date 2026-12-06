# 2026-12-06 — Fleet floor alarms honour the designed early-morning cash cap

Incident: `942f1432-16ee-4ac8-8014-a644486324df` (`ClubArenaFleetFloorLost`, severity CRITICAL, fired `2026-12-06 05:18:19 America/Chicago`, resolved `07:35:07 America/Chicago`).

## What happened

At `05:15:00 America/Chicago` on 2026-12-06 — the first morning after PR `#12726` (`20261205234624_weekday_early_morning_runs_two_cash_tables.sql`) was installed — the quarter-hour step-down in `public.fn_cash_hourly_table_range` cleanly lowered the horse-only cash floor from 3 tables to 2 (`NLH 1/2 Classic` closed at `05:15:19`, while `NLH 0.05/0.10 Classic` and `PLO5 1/2 Madness` continued dealing normally). Three minutes later (`05:18:19`), `DealRateVerifier` paged `CRITICAL ClubArenaFleetFloorLost` ("Only 2 table(s) should be dealing - the fleet has collapsed") and stayed firing for 2h 17m until a third table opened at `07:34:22`.

## Why it broke

`DealRateVerifier.ts` hard-coded `FLEET_FLOOR_TABLES = 3`, and `StableHand.ts` hard-coded `NIGHT_MIN_OPEN_TABLES = 3` (pinning `HorseFleetNotSeated` in `infra/monitoring/alert-rules.yml` to `poker_horses_seated < 12`, i.e., `3 * 4`). Neither was updated when PR `#12726` reduced the `05:00-08:59 Chicago` horse-only cap in `fn_cash_hourly_table_range` from `3` to `2` (both weekday and weekend, since `floor(2 * 1.2) = 2`).

## Why nothing caught it sooner

`tests/horse-fleet-alerts-honour-designed-floor.law.test.ts` checked `alert-rules.yml` against `StableHand.NIGHT_MIN_OPEN_TABLES`, but no law test cross-checked `DealRateVerifier.FLEET_FLOOR_TABLES` or `StableHand.NIGHT_MIN_OPEN_TABLES` against the actual SQL arrays (`hi`, `whi`) in `public.fn_cash_hourly_table_range`.

## Fix and hardening

1. Lowered `FLEET_FLOOR_TABLES` in `server/src/services/DealRateVerifier.ts` from `3` to `2` (0 or 1 table still pages critical `ClubArenaFleetFloorLost`).
2. Lowered `NIGHT_MIN_OPEN_TABLES` in `server/src/services/StableHand.ts` from `3` to `2`, and updated `HorseFleetNotSeated` in `infra/monitoring/alert-rules.yml` from `< 12` to `< 8` (`2 * 4`).
3. Added `tests/fleet-floor-honours-designed-cash-cap.law.test.ts` (registered in `docs/laws.d/fleet-floor-honours-designed-cash-cap.md`) which parses the newest `fn_cash_hourly_table_range` SQL migration and fails CI if `FLEET_FLOOR_TABLES`, `NIGHT_MIN_OPEN_TABLES`, or `HorseFleetNotSeated` exceeds the lowest designed hourly cash cap.
