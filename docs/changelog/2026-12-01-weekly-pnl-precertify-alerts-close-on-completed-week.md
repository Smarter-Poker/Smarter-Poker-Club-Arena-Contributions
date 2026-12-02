# 2026-12-01 - Weekly P&L Precertify Alerts Close On Verified Union Week Completion

## Incident

- `59818085-696e-4fa5-a39a-b41bcf390ab4` (`weekly_pnl_precertify`)
- Linked alert: `public.financial_alerts` `11cdb291-6a21-4170-baeb-da401f8f376e`, `public.ca_drift_incidents` `7db10aea-4215-49f7-8959-bc23a2515254`

## Root Cause (Why & How It Broke)

1. **What happened:** After PR #12490 (`20261201163132`) certified hand `85c580c7 #61255040` and unblocked union week `fade0000` (`2026-11-23..2026-11-30`), the union week completed cleanly at `2026-12-02 01:26:59Z` (`status = 'complete'`, all 4 clubs' invoices and statements issued, 1,000 horse promo wallets paid). All `union_accounting_scheduler` alerts auto-resolved (`bbe8983c`), but `weekly_pnl_precertify` (`59818085`) stayed open and escalated.
2. **Why the system allowed it:** `smarter_private.weekly_pnl_precertify` (added 2026-11-26) executes only in the pre-payout window (`n >= e AND n < due - 10 minutes`). Once the payout window begins, it never runs again for that week. `smarter_private.financial_alerts_proven_over` (last updated 2026-11-24, two days before `weekly_pnl_precertify` was introduced) closed `weekly_club_accounting`, `union_accounting_scheduler`, `lightning_alerts`, and BBJ alerts on evidence, but had no branch for `weekly_pnl_precertify`.
3. **Why nothing caught it sooner:** No prior week had triggered a `weekly_pnl_precertify` block that later recovered after the pre-payout window.
4. **Guard that now refuses regression:** Migration `20261202013927` adds a strict `union_week_complete` branch to `smarter_private.financial_alerts_proven_over(boolean, integer)` (requiring exact `union_id`, `period_start`, `period_end`, `status = 'complete'`, `result->>'success' = 'true'`, and `finished_at > a.created_at`), and `tests/weekly-pnl-precertify-alerts-close-on-completed-week.law.test.ts` fails CI if the pre/post hashes, ACL revocation, or `union_week_complete` branch are removed or overwritten.
