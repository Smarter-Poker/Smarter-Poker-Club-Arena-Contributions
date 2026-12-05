# Request volume attribution, and two reads that could only return a known answer (2026-12-05)

Supabase cost programme, round 2, lane "engine-polling".

## Who sends the PostgREST requests (measured today, not since October)

`fn_smarter_data_api_pre_request` runs once per PostgREST request. Delta over
32.7 s at 18:47:58-18:48:31 UTC: service_role 4,336 (132/s), authenticated 730
(22/s), about 154 requests/s in all (the October-to-date average was ~290/s;
round 1's cash cuts account for most of the drop).

Edge logs, 18:35-18:45 UTC (88,1xx requests, 147/s):

| caller                                            | requests / 10 min | share |
| ------------------------------------------------- | ----------------: | ----: |
| Engine (Hetzner Ashburn, supabase-js-node 2.98.0) |            65,106 |   74% |
| World Hub server (AWS, supabase-js 2.112.4 node)  |           ~10,970 |   12% |
| Club Arena browsers (supabase-js-web 2.90.1)      |            ~7,500 |    9% |
| everything else                                   |            ~4,500 |    5% |

Hands in the same window: 1,023 tournament, 80 cash (93% tournament). The
engine sends ~58 requests per hand. The top engine paths: the tournament
hand write-ahead `fn_f06_retain_hand_continuation` 13,016 (11.7 per tournament
hand, 23/s), the per-hand roster read 2,134, per-hand `tables` reads 4,523,
`fn_ca_player_session_live` 3,029 (session revocation check on every
authenticated engine HTTP call and private resync), tournament manager reads
(`tournament_players`, `tournaments`, wakes) ~6,000, `fn_ca_operator_floor_state`
1,997, the projection outbox drain 1,263.

## What was left alone, and why

- `fn_f06_retain_hand_continuation`: a tournament-only write-ahead record of
  each controller batch before any player sees it (crash recovery of a live
  tournament hand). Coalescing batches changes what a crash can recover:
  tournament behaviour, out of scope.
- `fn_ca_player_session_live`: "No grant cache" is deliberate; a revoked
  session must stop on its next request (10.10, 2026-10-10 changelog).
- Per-hand roster, post-commit stack read, operator floor, seat moves: money,
  seat and operator-safety freshness reads.
- The projection outbox drain: realtime-driven, belongs to realtime-offload.

## Change 1 (client): the hole-card recovery read asks only when it can paint

`TablePage` re-arms a bounded recovery read of the hero's own
`table_hole_cards` row at 0, 0.6, 1.2 and 2 s after each HAND_STARTED, then
every 5 s for up to two minutes. The answer is applied only to a listed hero
holding no cards, but it was requested regardless, so on the normal hand
(engine socket delivered the cards first) every read was discarded. 865 reads
in ten minutes from four players. `src/lib/heroCardRecoveryRead.ts` asks the
same apply rule before the request. The blind hero is read exactly as before.
Pinned by `tests/unit/heroCardRecoveryReadAsksOnlyWhenItCanPaint.test.ts`;
the hero-cards law still passes.

## Change 2 (engine): an empty cash table does not ask to close

Every wait-loop pass (5 s) of an empty waiting cash table sent
`fn_cash_hourly_table_close` (31 ms mean, 4.8 M calls to date), though its own
fast path cannot close a table with no live seat. It is also the one writer
that enables the floor policy for the serving leader, so the engine skips the
call only when its roster is empty AND an earlier answer
(`within_cap_or_human`, `human_departure_dwell`, `closure_paced` or a closure,
all reached after the enable step) proved the policy enabled for this
instance. `not_serving_leader` clears the proof. An unknown earlier outcome
still retries with its original operation id. Seated tables are unchanged.
Pinned by `server/src/services/supabase/anEmptyCashTableDoesNotAskToClose.test.ts`
(including the SQL order of the newest definition). Ships through the
three-hourly certified cutover.
