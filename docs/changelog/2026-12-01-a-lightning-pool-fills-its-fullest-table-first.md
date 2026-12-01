# A Lightning pool fills its fullest table first (2026-12-01)

Dan, 2026-11-29: "GAMES SHOULD BE CONSOLIDATED INTO SMALLER GAMES WITH MORE PLAYER IN EACH GAME". 2026-12-01 09:19 Chicago: build the fix for a Lightning pool holding more tables than its players need.

## What was measured

At 01:10 Chicago on 2026-12-01, Lightning PLO4 0.25/0.50 held three tables for seven players (3, 1 and 3 seated). Each was a counted slot under the hourly cap that the popular Classic games wanted. A pool opens its next table only when every chair is taken, so it had once held 13 or more.

## Cause

In pool mode a chair is only an anchor, because hands are formed across the whole pool. Both doors that seat a player still spread anchors out:

- `fn_cash_game_join` (a person) took the emptiest table with a free chair first: the Classic must-move order.
- `fn_cash_hourly_table_admissions` (the Horse fleet seats only where it allows) allowed every pool table with a free chair.

A pool that shrank therefore kept refilling its emptiest table. The cluster tick stands down in pool mode, and moving an anchor would move a live player's custody, so nothing gave a table back.

## Change (20261201153659)

- `fn_lightning_pool_prefers_another_table(table)` holds the rule: in pool mode, the next anchor goes to the fullest live table with a free chair (ties: the oldest).
- Admissions refuses a Horse at a table the pool prefers another over, and the join door searches a pool's tables fullest first.
- A sparse table is no longer refilled, empties as its players leave, and an empty table is not counted.
- No chair, anchor or money moves. Must-move and Classic games are untouched, and a person is never refused.

## Why it broke, and the hardening

The join order was written for Classic tables, where the table is the game, and was reused unchanged for pools, where it is not. `scripts/ci/test-a-lightning-pool-fills-its-fullest-table-first-postgres.py` (25 checks on production's rebuilt chain, chained into `test-hourly-cash-caps-postgres.py`) proves red before, green after, ties, refill once the fullest table is full, must-move untouched, and drift and replay failing closed. `tests/a-lightning-pool-fills-its-fullest-table-first.law.test.ts` fails the build if the rule is removed.
