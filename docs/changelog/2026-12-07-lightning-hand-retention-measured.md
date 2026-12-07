# 2026-12-07: how many horse-only Lightning hands are stuck, and why most will now age out on their own

Lane: money-and-accounting (Supabase cost programme, workstream W2, part B).
Measurement only. No code, function, migration, switch or data changes.

## Summary

An earlier audit said no horse-only Lightning hand had been pruned since about
2026-10-20. Read on production on 2026-12-07, that is no longer the whole
picture:

- The missing Lightning admission was already built and installed by
  `20261205145751_a_pool_certified_lightning_hand_ages_out.sql` (2026-12-05).
  Lightning hands from about 2026-11-10 onward are already being pruned.
- About 2.9 million older horse-only Lightning hands (2026-10-12 to about
  2026-11-10) are still kept. About 71% of them already pass the 12-05 gate
  today; they are kept only because the retention scan passed over them before
  the gate existed and has not come back yet.
- The retention scan is about one hour behind its eight-day frontier and wraps
  back to the oldest rows at the next gap in hand flow (a cutover break eight
  days earlier). On its next pass it will delete the ready ones. Expected
  release: about 56 GB in `hand_history` and `hand_atomic_commits` over roughly
  one pass (the last pass took 7.5 days). Nothing needs to be built for that.
- About 29% (the week of 2026-10-26 to 2026-11-01) are held on purpose: for
  those hands the weekly union accounting re-reads the raw hand to find which
  club earned each result (`original_lightning_funding_owner_evidence`). That
  is about 22 GB. Releasing it needs the earning club stored durably first;
  that money-accounting change was not attempted here.

## Method (read-only queries, 2026-12-07 about 18:00-18:30 UTC)

Every count below is a block sample (`TABLESAMPLE SYSTEM`) scaled up; exact
counts over these tables exceed a safe statement time.

1. `hand_history`, 1% sample (43,262 rows, about 4.33 M rows in all):

   | aged > 8 days      | has_human | tournament | Lightning | sampled rows |                            scaled |
   | ------------------ | --------- | ---------- | --------- | -----------: | --------------------------------: |
   | yes                | false     | no         | yes       |       29,271 |                           ~2.93 M |
   | yes                | false     | no         | no        |        4,757 |                           ~0.48 M |
   | yes                | false     | yes        | no        |           68 |                              ~7 k |
   | yes                | true      | any        | any       |        1,016 | ~0.10 M (kept forever, by ruling) |
   | no (inside 8 days) | any       | any        | any       |        8,150 |                           ~0.82 M |

   Lightning = `lightning_hand.hand_history_id` links the row.

2. `lightning_hand`, 0.2% sample, by week formed, whether its history row
   still exists: weeks 2026-10-12 to 2026-11-02 are fully retained; week
   2026-11-09 is about 22% gone; weeks 2026-11-16 and 2026-11-23 are about 90%
   gone (pruned); the week of 2026-11-30 is still inside the eight days.

3. The gate itself, `smarter_private.horse_lightning_retention_accounting_ready`
   (read-only, STABLE), evaluated on sampled retained hands older than ten days:
   weeks 2026-10-12, 2026-10-19 and 2026-11-02: 120 of 120 ready; week
   2026-10-26: 13 of 60 ready (the union-booked rule keeps the rest).

4. Size per row (whole relation incl. TOAST and indexes / rows):
   `hand_history` 60,571,820,032 B / 4.43 M = about 14.0 KB;
   `hand_atomic_commits` 59,575,730,176 B / 4.66 M = about 12.8 KB.
   So ~2.09 M ready hands x ~26.8 KB = about 56 GB; the ~0.84 M held
   union-booked hands = about 22 GB. Dependent rows the prune compacts
   (`settlement_idempotency_keys`, cash play contents) were not measured.

5. The scan: `smarter_private.hand_history_prune_cursor` read 18:19, 18:22 and
   18:28 UTC: pass started 2026-11-30 03:59:37 UTC, position 1:34 then 1:08
   behind the frontier, gaining about four minutes per minute. A pass restarts
   from the oldest row only when a page finds nothing aged (resume reset in
   `sp_prune_hand_history`); the last restart, 2026-11-30 03:59 UTC, is exactly
   eight days after the 2026-11-21 22:00 Chicago cutover break, when no hands
   were dealt. Cron `sp_prune_hand_history_10m` runs every 10 seconds, at most
   75 rows a page.

## What was not done, and why

- No new Lightning admission or switch: it already exists (12-05) and is live.
  Building a second one would duplicate a money-evidence gate.
- The two dependencies the earlier audit raised were not re-proved here:
  (1) whether a settlement retry after its commit row is pruned could report
  success with a null lease generation. The live prune already closes the
  settlement request through `smarter_private.hand_submission_retention_disposal`
  in the same transaction before it deletes the commit row, for every pruned
  hand (dealt-chair and Lightning alike); its comment in `sp_prune_hand_history`
  says the closed request "must never be applied again". That disposal function
  itself was not read or executed here, so whether a late retry is refused, and
  with what answer, is still unproven. The risk is not new: it applies to every
  hand the live prune already deletes. (2) the union-booked week:
  still retained by the gate, so nothing is lost.
- Releasing the union-booked week (about 22 GB) needs the earning club stored
  at or after settlement and the weekly union reader switched to it, proven
  identical on fixtures. That touches closed-week money accounting (CLAUDE.md
  10.9, 11.5) and was held.

## Disk

Deleting rows makes their space reusable inside the same tables (after
autovacuum), so `hand_history` and `hand_atomic_commits` stop growing for a
while. It does not lower the billed Supabase disk: the provisioned size only
falls after a disk downsize or a project upgrade/repack.

## Follow-up checks (read-only)

```sql
-- Has the scan wrapped? pass_started_at moves past 2026-12-07 and resume_after drops to October.
SELECT pass_started_at, resume_after, (now()-interval '8 days')-resume_after AS behind
  FROM smarter_private.hand_history_prune_cursor;

-- Are the old Lightning hands leaving? (0.2% sample; hh_present should fall for Oct 12 - Nov 9, except Oct 26 - Nov 1)
SET statement_timeout='60s';
SELECT date_trunc('week', l.formed_at)::date wk, count(*) sampled, count(hh.id) hh_present
  FROM public.lightning_hand l TABLESAMPLE SYSTEM (0.2) REPEATABLE (7)
  LEFT JOIN public.hand_history hh ON hh.id=l.hand_history_id
 GROUP BY 1 ORDER BY 1;
```

On 2026-12-07 that second query returned hh_present/sampled of 28/32, 895/895,
2028/2035, 1570/1572, 1026/1318, 3/539, 38/337, 183/183 for the weeks of
Oct 12 through Nov 30.
