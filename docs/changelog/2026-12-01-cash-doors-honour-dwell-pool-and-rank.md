# Every cash door honours the human wait, pool packing and first-three-tables order (2026-12-01)

Line-by-line post-install audit of the table-break and cash-floor programme (`20261129220330` through `20261201153659`) against live production on 2026-12-01 uncovered three gaps between the advisory projection and the authoritative database doors.

## What was found

1. **Authoritative doors lacked Lightning pool packing (`20261201153659`)**: `fn_cash_hourly_table_admissions` (advisory, read once per 30-118 s Horse fleet cycle) and `fn_cash_game_join` enforced fullest-first anchoring, but `fn_cash_hourly_table_admit` and `fn_cash_hourly_call_admissible` did not. A seat opening on a fuller pool table mid-cycle allowed a Horse to buy into a sparser table on stale admissions and occupy an unnecessary hourly-cap slot.
2. **Authoritative doors lacked human departure dwell (`20261129220330` / `20261201054411`)**: `fn_cash_hourly_table_census`, `fn_cash_hourly_table_close` and `fn_cash_cluster_tick_uncapped` all protected tables inside their 30-60 minute human departure wait, but `fn_cash_hourly_table_admit` and `fn_cash_hourly_call_admissible` checked only currently seated humans - refusing refills at a full cap if a short-handed table emptied inside its wait.
3. **4th+ feeders stole newly expired pacing slots from dormant first-three-tables games**: Live at 18:38:25 Chicago (0.4 s after `next_open_at` expired), the 5 s cluster tick opened PLO6 0.10/0.25 Classic's 6th table (`deep = true`), locking out dormant `deep = false` games (`NLH 1/2 Classic`, `PLO5 1/2 Lightning`, `PLO4 0.50/1 Classic`) before the 30 s Horse fleet cycle woke up, and driving 9 of the 24 hourly closures between 18:39 and 19:58 CST as those 4th-7th feeders had to be drained back down.

## Change (`20261202040731`)

- `fn_cash_hourly_table_admit`: enforces `NOT fn_lightning_pool_prefers_another_table(p_table_id)` under the capacity lock (raising `cash_hourly_lightning_pool_prefers_fuller`, already handled as `hourly_cap` by `HorseBuyInRefusal`) and includes `fn_cash_table_holds_its_human(p_table_id, now_at)` in its `human` guard.
- `fn_cash_hourly_call_admissible`: mirrors `fn_cash_hourly_table_admit` and `fn_cash_hourly_table_admissions` on both `fn_lightning_pool_prefers_another_table` and `fn_cash_table_holds_its_human`.
- `fn_cash_hourly_feeder_admissible`: in its ranked branch, a 4th+ (`nt.ordinal > 3`) feeder yields for 45 seconds after `cash_hourly_table_pacing.next_open_at` expires whenever any dormant `deep = false` candidate yields in `fn_cash_hourly_slot_plan()`. 2nd/3rd tables and human waitlists are never delayed, and non-Horse games can never deadlock 4th+ tables past 45 seconds.

## Hardening

- All three predecessors are md5-pinned and fail closed on drift or replay; all three functions are probed before commit (`-- @probe-for:`).
- `scripts/ci/test-cash-doors-honour-dwell-pool-and-rank-postgres.py` proves red-before / green-after on a disposable PostgreSQL 17 instance rebuilding production's exact installed chain and is chained into `scripts/ci/test-hourly-cash-caps-postgres.py`.
- `tests/cash-doors-honour-dwell-pool-and-rank.law.test.ts` fails the build if any of the three guards or the CI wiring is removed.
