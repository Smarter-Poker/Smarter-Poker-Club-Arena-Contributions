# The daily digest carries a cost watch (2026-12-07)

## Why

The cost programme removes database work nobody benefits from: hands no person
is dealt into, satellites nobody entered, cash tables with nobody at them. Its
effect was only visible when an agent ran a query by hand. The owner reads one
email a day, so the figures go in it.

## What changed (migration 20261207170249)

Nothing a player can see, no table, no chip movement, no switch and **no new
scheduled job**.

| Piece                             | What it does                                                                                                                                                                                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fn_sp_digest_cost_day(day)`      | The day's measures the nightly row did not hold: satellites dealt with no person (and their hands), cash table hours run (a table counts for each five minutes in which it dealt a hand), the part with no person, and the designed limit for tables with no person (`fn_cash_hourly_table_range` summed over the day). |
| `fn_sp_digest_cost_snapshot(day)` | That, plus the database's write-ahead log position, taken once and only for the day that just ended. It cannot raise: a failure is stored as `{"unavailable": reason}`.                                                                                                                                                 |
| `fn_sp_daily_metrics_snapshot`    | The existing nightly job (pg_cron `sp-daily-metrics-snapshot`, 12:15 AM Chicago) stores it under `metrics.cost`. One anchored line.                                                                                                                                                                                     |
| `fn_sp_digest_cost_watch(day)`    | The block the email prints: eleven ready rows `{label, value, note, worse}` and one line naming the largest change for the worse above 15%. Reads stored nightly rows only; nothing heavy runs at send time.                                                                                                            |
| `fn_sp_daily_digest`              | Returns the block under `cost_watch`. One anchored line.                                                                                                                                                                                                                                                                |

The rows: Total Hands, Hands With A Person, Hands With No Person (with its share
of all hands), Cash Hands, Tournament Hands, Satellites Dealt With No Person
(should be 0), Cash Table Hours Run, Cash Table Hours With No Person (beside the
designed limit), Database Size, Database Change Log Written, Largest Change For
The Worse. Each figure is printed beside the day before and the same weekday
last week.

"Worse" means more work for nobody (total hands, hands with no person,
satellites with no person, cash table hours with no person, change log all
going up) or less play by people (hands with a person going down).

## What the owner sees and when

- The email itself is drawn by the World Hub (`src/lib/dailyDigest/render.mjs`,
  route `/api/cron/daily-digest`). Until the World Hub prints the `cost_watch`
  rows, the block is in the digest data and not in the email.
- The first night after install stores the new figures for the day that just
  ended. Hand comparisons work at once (they were already stored). Satellite
  and table-hour comparisons say "not recorded" for days before the install,
  and the change log figure appears on the second morning (it needs two
  nightly readings).

## Proof

- `scripts/ci/test-digest-cost-watch-postgres.py`: a private PostgreSQL
  cluster loads both production preimages from the 2026-12-03 bootstrap dump
  (their md5s equal the ones production holds), applies the migration verbatim
  and passes 11 checks (pins, replay refusal, grants, figures against a
  hand-counted fixture, the log position kept on recompute, the largest change
  line, "not recorded" instead of an invented number, a failing cost read
  leaving the nightly row intact). Run locally on PostgreSQL 16.15.
- The same SQL as `fn_sp_digest_cost_day` was run read-only against production
  for 2026-12-05 and 2026-12-06. Hand totals equal the stored nightly rows
  exactly (75,732 / 11,688 cash / 64,044 tournament / 1,679 with a person; and
  81,942 / 10,989 / 70,953 / 1,413). New figures: satellites dealt with no
  person 28 (12,400 hands) and 26 (10,917 hands); cash table hours 141.7
  (129.4 with no person) and 133.3 (123.6 with no person); designed limit 86.

## Undo

No setting to flip; it is read-only reporting. To remove it, one migration
(reserve the version with `node scripts/new-migration.mjs`) that, in one
transaction:

1. checks `md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure))`
   and the same for `public.fn_sp_daily_metrics_snapshot(date)` against the
   values production holds after this install (read them first; refuse on
   drift);
2. runs the same `replace()` in reverse on each definition, removing the line
   `'cost_watch', public.fn_sp_digest_cost_watch(v_day),` from the digest and
   the line `v_m := v_m || jsonb_build_object('cost', public.fn_sp_digest_cost_snapshot(v_day));`
   from the snapshot (each must match exactly once);
3. drops the three `fn_sp_digest_cost_*` functions.

After step 2 the preimages are byte-for-byte the ones this migration pinned:
digest `393b94d1910abc1622fbfabc01afd3f4`, snapshot
`c09e40be306548176f84cfae3571ff9b`. Players are unaffected either way. The
stored `metrics.cost` values in old nightly rows are harmless and may stay.
