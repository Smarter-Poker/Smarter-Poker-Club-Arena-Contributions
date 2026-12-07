# The stall proof pins its own clock (2026-12-07)

## What broke

`scripts/ci/test-stall-progress-proof.py` (required, accounting shard 7) failed
on every run that happened to execute on a Monday between 07:55 and 08:30 UTC.

The stall watch decision (`fn_ca_table_stall_decide`) deliberately excuses a
silent table from five minutes before to thirty minutes after Monday 08:00 UTC,
the weekly payout window. The proof's tick scenarios call the real
`fn_ca_table_stall_watch_tick`, which reads `clock_timestamp()`, so inside that
window the proof's "this silent table pages" assertions saw a correctly excused
table and failed (`AssertionError: unbounded 6m v3 thaw`). Nothing in production
was wrong; the proof was reading the runner's clock.

## The fix (at the cause)

The proof now owns its clock. In its private throwaway cluster it replaces
`clock_timestamp()`, `statement_timestamp()`, `now()` and
`transaction_timestamp()` with a pinned instant that still advances with real
elapsed time (so the scenarios that sleep across a boundary keep working). The
maintained functions are not edited and their md5 pins are unchanged. Each pin
is read back through plain SQL and through PL/pgSQL and the proof refuses to
continue if the pinned clock is not the one being read (`PROOF_CLOCK_NOT_PINNED`),
so it can never silently fall back to the runner's clock.

The main body runs at Wednesday 2026-11-25 15:00 UTC. Six new checks then pin
instants on both sides of each edge of the window (Monday 2026-11-30 07:54,
07:55:30, 08:10, 08:29, 08:31 UTC and the Wednesday again) and assert both
behaviours explicitly: inside, the tick still reaches the engine, records
`weekly_payout_window` and pages nobody; outside, the same silent table pages.

## Evidence (PostgreSQL 16.15 locally; CI runs it on 17)

- Old proof with the clock pinned to Monday 2026-11-23 08:10 UTC: fails with
  `AssertionError: unbounded 6m v3 thaw` (the Monday failure, reproduced).
- Old proof pinned to Wednesday 2026-11-25 15:00 UTC: passes, 70 checks.
- New proof: passes, 76 checks, whatever the runner's clock says.

## Undo

Revert this commit. No production object, setting or migration is involved.
