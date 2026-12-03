# 2026-12-02 — Cash Floor Round 2 Post-Install Audit Hardening

## Why

Line-by-line post-install forensic audit of `20261202174000` (PR #12551) against live production identified four subtle edge-case gaps that could surface under weekend 54-table peaks, multi-table churn, or human-initiated dormant starts:

1. **Lightning Pool Table Name Collision (`fn_cash_cluster_open_table`)**: `v_n + 1` collided with an existing `Table 3` whenever `Table 2` closed while `Table 3` remained open.
2. **Opening-Feeder 2nd-Seat Popularity Miss (`fn_cash_game_roster_track`)**: Lone human taps on empty `opening` tables were skipped, so (a) when a Horse joined that human as seat #2 to start the game, `NEW.user_id` was a Horse and the game was never counted in `cash_game_human_days`; and (b) when Main 1 had already counted `human_tables > 0` today and Human 2 joined Human 1 on opening feeder `T2`, `zz_note_human_seat_seen` had already stamped `T2.last_human_seen_at = now()`, causing seat #2 to score `0`.
3. **Cross-Club Contamination in Top-3 Swap Admission (`fn_cash_hourly_slot_plan`)**: `dense_rank()` partitioned only by `cd.beats_worst`, allowing unrelated clubs' empty tables (such as Poker Club `3f4fcf8f`) to consume Midway Union's top-3 swap slots.
4. **People-Only Free-Slot Deadlock on Weekend Peaks (`fn_cash_hourly_feeder_admissible`)**: Checking `c.yields` / `played_30d > 0` unconditionally on free slots allowed people-only games with 30-day visits (which Horses never start) to block 4th tables permanently once all Horse-startable games held 3 tables, and did not scope `deep_yields_to_first_three` to the same host.

## What Changed

- **`supabase/migrations/20261203014500_cash_floor_round2_postinstall_hardening.sql`**:
  - Picks `min(gs)` from `generate_series(2, v_n + 2)` unused by active tables in the cluster for Lightning pool ring names.
  - Tallies `+1` in `cash_game_human_days` on the exact `1 -> 2` seated transition of an `opening` table whenever at least one of the two players is human (covering both Human+Horse and multi-table Human+Human openings), while lone taps, Horse-only openings, and 3rd+ seats remain `0`.
  - Projects `coalesce(cg.union_id, cg.club_id) AS host_id` in `fn_cash_hourly_slot_plan()` and partitions `dense_rank()` by `(cd.beats_worst, cd.host_id)`.
  - Scopes `deep_yields_to_first_three` in `fn_cash_hourly_feeder_admissible()` to the same host and binds the free-slot branch strictly to `owed.n > 0` or the 45 s post-pacing / top-of-hour grace window, while preserving full-cap `c.yields` swap priority.
  - MD5-pins all four live `20261202174000` predecessors, includes `@probe-for` blocks for all four functions, and ships a `@live-proof` query.
- **Proof & Regression Locks**:
  - `scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py` (34 RED/GREEN PG17 assertions), chained into `scripts/ci/test-hourly-cash-caps-postgres.py`.
  - `tests/cash-floor-round2-postinstall-hardening.law.test.ts` + `docs/laws.d/tests-cash-floor-round2-postinstall-hardening.md`.
