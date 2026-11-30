# A Lightning pool opens its next table (2026-11-29)

Dan, 16:09 Chicago: "LIGHTNING GAMES LITERALLY HAVE 6 PLAYERS IN ALL OF THEM... NO WAITING LISTS". On 2026-11-17 he had ruled, for the seeded pools: "Fill each to 10-12" (`LIGHTNING_SEEDED_POOL_PLAYERS = 12`).

## What was measured (production, 2026-11-30 01:30-02:00 UTC)

- Every Lightning game in pool mode (`cluster_mode = 'lightning'`) had exactly one front table and six pool sessions, each anchored to one of its six chairs.
- At 19:30 Chicago on each of the last eleven days, the biggest pool was 6 on eight of them, and 12 only on November 19, 21 and 28.
- PLO4 0.25/0.50, PLO5 1.00/2.00 and NLH 0.25/0.50 converted lightning -> must_move -> lightning every 15 to 20 minutes all afternoon (`cash_cluster_conversion`). Six players convert a game to a pool, the pool cannot grow, the drift thins it to two or three, it reverts, refills to six and converts again.
- Both second tables NLH 1.00/2.00 had tonight (17:31 and 17:55) were opened by one person's Join.

## Cause

A pool grows by its next front table, and nothing opened one for a Horse:

- `fn_cash_cluster_tick_uncapped` is the opener that a full table's buyer probe reaches. The 2026-11-17 change relied on it: "A full Main hands the start to the game's feeder, which the ClusterController opens on the full table's buyer probe". It returns at its first statement for any game not in must-move mode (STAND DOWN BEFORE THE LOCK, 2026-09-26).
- `fn_cash_game_join` opens one more live table when every chair is taken (LIGHTNING NEVER QUEUES, 20261024073506), but only for the person who pressed Join.
- Horses never queue for a Lightning game (`HorseGameQueue`).

So a person joining a full pool got a new table and a Horse never did. That is the CLAUDE.md 10.5 shape: the same door must serve both.

## Change (20261130015136)

The pool-mode stand-down now also answers the buyer probe the engine already sends with every tick (`p_eligible_horses`), through one new function, `fn_lightning_open_next_table`. It opens one more live table exactly as the join door does (`fn_cash_cluster_open_table(game, 'feeder', NULL, 'live', NULL)`), and only when all of these hold:

1. The game is enabled, Lightning-enabled and in pool mode.
2. At least two Horses are buyers. This is the must-move tick's own rule (`v_buyers >= 2`; `FULL_TABLE_BUYER_PROBE = 2`).
3. No chair is open anywhere in the game, using the join door's test. A new table's chairs are all open, so it stops the next one: one table at a time.
4. The hourly cash-table cap admits the game's next table (`fn_cash_hourly_feeder_admissible`). At a full cap that means outranking the worst kept Horse-only table (20261129225316).
5. The game row is free. It is taken `FOR NO KEY UPDATE SKIP LOCKED`, never waited for. A held row costs one pass; the next pass asks again five seconds later.

Tests 1 to 4 read without a lock, so a pass that opens nothing takes no lock. What fills the table is unchanged: the fleet's seeded target of 12, the 70 to 90 second arrival pace, and every admission rule. Opening a table moves no chips and seats nobody.

## Not changed

- The person's Join, the conversion thresholds, the matcher, the arrival pace, the tick's must-move path, and the frozen-platform return before every step.
- At a full cap, test 4 needs the ranked branch of `fn_cash_hourly_feeder_admissible`. That branch is live only once the engine certified at the 22:00 cutover (heartbeat `owed_starts_admitted_only`) is serving.

## Evidence

- `scripts/ci/test-a-lightning-pool-opens-its-next-table-postgres.py`: 31 checks on a disposable PostgreSQL 16, chained into `test-hourly-cash-caps-postgres.py`. RED before: a full pool with five buyers stands down and opens nothing. GREEN after: it opens one live feeder and records it, and the next tick opens nothing more. One buyer, an open chair, a refusing cap, a disabled game, a pending_on pool and a game with no live table open nothing. A held row costs the pass in 0.01 s. A must-move tick is unchanged. A drifted stand-down block and a replay fail closed. The replaced block's bytes are pinned to production's by md5.
- `tests/a-lightning-pool-opens-its-next-table.law.test.ts`.
- A read-only production dry run of tests 1 to 4 at 02:00 UTC: all six pool games were full, and each was refused only by the cap, as expected before the 22:00 engine.
