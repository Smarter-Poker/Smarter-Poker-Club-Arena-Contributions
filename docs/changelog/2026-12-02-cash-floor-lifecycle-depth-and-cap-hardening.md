# 2026-12-02 — Cash Floor Round 2: Lifecycle Hygiene, Depth Consolidation, Smooth Caps & Floor Audit

## Why

Live production telemetry on 2026-12-02 (after PR #12529 installed at 04:17 CST) confirmed zero live human-wait breaks and zero `<30m` arrival-displacement closures, and surfaced six concrete remaining gaps plus owner-directed floor consolidation and overnight alignment:

1. **Stuck `lifecycle = 'opening'` on Lightning conversion**: `NLH 1.00/2.00 Lightning Games Feeder` (`76228cf9`) sat at `lifecycle = 'opening'` for 5h 10m while dealing 6/6 Lightning hands because `fn_cash_cluster_commit_lightning` halted cash dealing without promoting `opening` feeders to `live` before `fn_cash_cluster_tick_uncapped` stood down.
2. **Free-slot deep-feeder race & 3-table Horse-only depth cap**: At `11:00:00.710` CST, `NLH 1/2 Classic`'s 4th table grabbed the new 11 AM cap slot 0.71 s into the hour on the free-slot branch before the 30 s Horse fleet beat could wake dormant top games, leaving 5 games holding 17 slots (`PLO5 1/2 Madness` at 5 tables).
3. **Unsettled deep table shielding settled deep tables**: Because `fn_cash_hourly_slot_plan`'s `worst` CTE inspected only the single highest rank `n`, one 7-minute-old table at `n = 17` shielded a 60-minute-old settled deep table at `n = 15`, blocking all dormant starts (`yields = false`).
4. **Broadcast swap admission**: At a full cap, `yields = true` broadcast to 15-20 dormant games simultaneously for one swap slot.
5. **Sharp top-of-hour cap cliffs & 3-8 AM night-cap mismatch**: Weekday 03:00-07:59 table caps (`15/10/8/7/9`) exceeded Stable Hand's 30-body / 39-seat night cap (~7 tables), and abrupt `:00` drops (`40 -> 29`, `54 -> 39`) forced early closures on newly opened tables.
6. **Popularity noise & 7-day drop-off**: Lone taps on empty `opening` feeders incremented `cash_game_human_days`, and active 30-day games with 0 visits in 7 days tied with unplayed games.
7. **Unplayed Midway Union games & Lightning table labels**: 19 Midway Union games had zero human activity ever; extra Lightning pool tables received duplicate `Feeder` labels.

## What Changed

- `supabase/migrations/20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql`:
  - `fn_cash_cluster_commit_lightning`: promotes active `opening` member tables to `live` + one-time repair for currently stuck Lightning rows (`76228cf9`).
  - `fn_cash_cluster_open_table`: names extra tables in `lightning` clusters `<game> Table N` (must-move keeps `Feeder`).
  - `fn_cash_game_roster_track` & `fn_cash_game_popularity_ranked()`: ignores lone taps on empty `opening` feeders and breaks 7-day popularity ties with 30-day human tables before recency.
  - `fn_cash_hourly_table_range()`: aligns 03:00-07:59 caps (`8/7/6/6/7` weekday, `11/10/8/8/10` weekend), smooths downward hour transitions over four 15-minute quarters, and preserves `>= ceil(1.33x)` weekend uplift at every quarter-hour.
  - `fn_cash_hourly_slot_plan()` & `fn_cash_hourly_table_drain_candidate()`: settled-only `worst`, thin-first drain tiebreak (`seated DESC` in keep order), settled-first over-cap drain, and top-3 distinct dormant game swap admission.
  - `fn_cash_hourly_feeder_admissible()`: enforces first-three-tables priority and 45 s post-pacing / top-of-hour yield on both free-slot and full-cap paths (real humans waiting always bypass).
  - Retires the 19 zero-human-ever Midway Union `cash_games` (only when zero seated players and zero human history; other clubs untouched).
- `src/utils/customCashGameName.ts`: strips generated `Table N` suffixes for Lightning pool tables while preserving custom host names.
- `scripts/audit/cash-floor-health.py`: read-only 5-KPI live Cash Floor Health Audit CLI.
- `scripts/ci/test-cash-floor-lifecycle-depth-and-cap-hardening-postgres.py` (chained into `scripts/ci/test-hourly-cash-caps-postgres.py`) & `tests/cash-floor-lifecycle-depth-and-cap-hardening.law.test.ts` (+ `docs/laws.d/` registration).
