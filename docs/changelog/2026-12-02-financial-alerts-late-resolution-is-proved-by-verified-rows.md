# 2026-12-02 - Financial-Alerts Late Resolution Is Proved By Verified Alert Rows

## Incident

- `24cc0da7-0ac0-4c95-b501-762ce750f5da` (`weekly_club_accounting`)

## Root Cause (Why & How It Broke)

1. **What happened:** All three `weekly_club_accounting` alert rows (`4b92e0cc`, `5141619f`, `8a5f4ff1`) fired on 2026-11-30 04:35-04:40 CST, aged into `stale_unverified` 24 hours later (2026-12-01 04:41 CST), and then resolved on verified `union_accounting_runs` receipts at 2026-12-01 10:24:00 CST. Even though the controller received all three resolve signals and marked every member `resolved`, `24cc0da7` stayed `stale_unverified` and `escalated`.
2. **Why the system allowed it:** `smarter_private.reliability_apply_signal` moves a `stale_unverified` incident to `verifying` only when `smarter_private.reliability_proved_source_resolution(i.id)` returns `true`. That function's source allowlist named five sources (`owner-operational-notifications`, `sp-critical-pager`, `sp-daily-digest`, `ca-stall-watch`, `weekly-payout`) and omitted `financial-alerts`.
3. **Why nothing caught it sooner:** Most `financial-alerts` incidents resolve within 24 hours (before aging into `stale_unverified`), where `reliability_apply_signal` does not require `reliability_proved_source_resolution`.
4. **Guard that now refuses regression:** Migration `20261202065752` adds a strict `financial-alerts` proof branch to `smarter_private.reliability_proved_source_resolution(uuid)` (requiring a same-episode `financial-alerts-updates` resolved observation and requiring every episode member to map to a resolved `public.financial_alerts` row with verified or re-measured resolution text after `last_firing_at`), transitions already-received proved stale rows strictly via `reliability_transition`, and pins the invariant with `tests/financial-alerts-late-resolution-is-proved-by-verified-rows.law.test.ts`.
