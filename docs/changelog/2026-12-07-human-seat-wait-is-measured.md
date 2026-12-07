# 2026-12-07 How long a person waits for a cash seat is measured, end to end

## Why

The cash horse-only table caps (two tables 04:00-08:59, four otherwise) are
meant to save database work without making a real player wait. An earlier
audit found all 21 expired human cash requests in its window had exactly one
recorded table offer, a median of 8.9 s to that offer and a p95 of 127.3 s,
but nothing said whether the player's phone ever showed the offer or why the
request ended. Two saved Supabase notebooks ("Cash seat service by verified
observation window" and "Human cash seat requests and offers") answered
`collector_pending` because the collector they expected was never installed.

## What changed

Migration `20261207180428_cash_seat_wait_is_measured.sql`:

- `smarter_private.cash_seat_receipts`, append-only (updates and deletes
  refused except the 30-day retention), no foreign keys, indexed on request
  id, offer and time. One row per stage: `requested`, `offered`, `delivered`,
  `displayed`, `buy_in_submitted`, `buy_in_refused`, `offer_ended`, `ended`.
- ONE request id from start to end: the `cash_game_waitlist` row when Join
  Game queued the player (`game_queue`), the `table_waitlist` hold when Join
  Game held a chair at once (`join_hold`), or the table list row
  (`table_list`). Each offer generation is the hold row plus its
  `notified_at`.
- Every request ends exactly once (a unique index) with one reason: `seated`,
  `expired_unoffered`, `expired_unseen`, `expired_seen_not_accepted`,
  `declined`, `insufficient_funds`, `cancelled_by_player`,
  `cancelled_by_platform`, `superseded`, `table_closed`.
- Server stages are written by two AFTER ROW triggers on `table_waitlist` and
  `cash_game_waitlist` in the same transaction as the write that caused them,
  whichever function made it (Join Game, `fn_offer_open_seat`, the cluster
  tick, the buy-in, the sweeps). No queue function is replaced: who is
  offered a seat, in what order and how fast is unchanged. A recording error
  is caught inside the trigger and never refuses the queue write.
- `public.fn_cash_seat_receipt(offer, offered_at, stage, reason)`: the one
  browser door. The caller's own offer only (another player's offer answers
  exactly like a missing one), the exact generation, idempotent per stage,
  `displayed` only while the hold is still open, at most 30 device receipts a
  minute a player. Anon cannot call it.
- `public.fn_cash_seat_service_report(p_from, p_to)`: read-only, service role
  only, windows up to 31 days. Requests, offered, delivered, displayed,
  seated, still open; p50/p95 time to offer, offer to display and request to
  seat; end reasons; split by Chicago hour and by game. People and horses are
  reported side by side (`humans`, `horses`); the owner's question is the
  `humans` section.
- Retention: 30 days (as `cash_cluster_events` and the seat occupancy
  history), pruned 20 rows at a time by the request writer itself. No cron.

Client (`src/lib/cashSeatReceipts.ts`, wired in `cashSeatOfferTiming.ts` and
`TablePage.tsx`):

- `delivered` when the offer reaches the app (the existing `received` mark).
- `displayed` when the buy-in sheet for it is open on a VISIBLE page while
  the hold is live. A background tab or a sleeping iPhone Home Screen app
  records it on `visibilitychange`/`pageshow` when it comes back, and never
  if the hold lapsed meanwhile or the sheet closed first.
- `buy_in_submitted` when the player presses buy-in, and `buy_in_refused`
  (`insufficient_funds` or `other`) when the server refuses it.
- Fire-and-forget; a lost answer may be resent by a later event, a server
  answer is final. Nothing waits on it.

Cost: about 1,300 queue rows a day today (people and horses), each producing
two to seven small receipt rows, so roughly 5,000 to 9,000 rows a day and
about 30 days of them retained (well under 100 MB). No Realtime change.

## Tests

- `scripts/ci/test-cash-seat-receipts-postgres.mjs` (run in hosted CI by
  `scripts/ci/test-hourly-cash-caps-postgres.py`, Server Engine shard 2, the
  same chain as the other cash-floor proofs; no workflow of its own): installs the migration byte for byte
  on a throwaway PostgreSQL cluster; one request id end to end, every end
  reason exactly once, duplicate device receipts, spoofing refused, stale
  generation refused, grants and RLS, a recorder failure never refuses the
  queue write, a hold refreshed in place keeps its request, and the report.
- `tests/unit/cashSeatReceipts.test.ts`: background/resume, lapsed hold on
  resume, duplicate deliveries, re-offer generations, transport failure.
- `tests/a-cash-seat-request-ends-exactly-once.law.test.ts`.

## Switch off or undo

Stop all server recording (the device calls then answer `no_offer_record`
and record nothing):

```sql
ALTER TABLE public.table_waitlist DISABLE TRIGGER zz_cash_seat_receipts_offer;
ALTER TABLE public.cash_game_waitlist DISABLE TRIGGER zz_cash_seat_receipts_request;
```

Undo entirely: drop those two triggers, the functions
`smarter_private.fn_cash_seat_receipts_from_offer()`,
`smarter_private.fn_cash_seat_receipts_from_request()`,
`smarter_private.fn_cash_seat_offer_end_reason(...)`,
`smarter_private.fn_cash_seat_receipts_immutable()`,
`public.fn_cash_seat_receipt(...)`, `public.fn_cash_seat_service_report(...)`,
and the table. The client module only calls the RPC and ignores refusals.

## The two Supabase notebooks

Their cells read `smarter_private.cash_seat_offer_journeys` and a
`cash_game_waitlist.expiry_reason` column, an earlier design that never
reached GitHub; neither exists, and adding a column to the live queue table
was not worth a lock for a report. The notebooks cannot be edited from the
agent tools, so replace each cell's SQL with the one below (read-only).

"Human cash seat requests and offers", and "Cash seat service by verified
observation window" cell 1 (prior Chicago day):

```sql
SELECT public.fn_cash_seat_service_report(
  (((now() AT TIME ZONE 'America/Chicago')::date - 1)::timestamp AT TIME ZONE 'America/Chicago'),
  (((now() AT TIME ZONE 'America/Chicago')::date)::timestamp AT TIME ZONE 'America/Chicago')
) -> 'humans' AS report;
```

"Cash seat service by verified observation window" cell 2 (prior Chicago day,
7-8 a.m.):

```sql
SELECT public.fn_cash_seat_service_report(
  ((((now() AT TIME ZONE 'America/Chicago')::date - 1) + time '07:00') AT TIME ZONE 'America/Chicago'),
  ((((now() AT TIME ZONE 'America/Chicago')::date - 1) + time '08:00') AT TIME ZONE 'America/Chicago')
) -> 'humans' AS report;
```

Drop `-> 'humans'` to see the horses section too. Check `recording_since` in
the full report before reading a zero: a window that starts before it is not
covered.
