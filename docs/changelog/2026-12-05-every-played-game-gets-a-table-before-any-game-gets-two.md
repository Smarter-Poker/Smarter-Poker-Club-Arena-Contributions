# Every played game gets a table before any game gets two (2026-12-05)

Dan, 08:56 Chicago: "THERE IS CURRENTLY ZERO HOLDEM GAMES RUNNING AND ONLY ONE PLO GAME. MAKE SURE THATS RIGHT AND WHAT WE ARE SUPPOSED TO HAVE RUNNING CURRENTLY AND IF NOT, FIX ANY AND ALL ISSUES."

## What was wrong (measured, production, read-only)

- Saturday 08:56 Chicago: `fn_cash_hourly_table_range` cap 3. The census held 3 horse-only cash tables, all PLO5 1/2 Madness (its main, Main 2 and Feeder). There was no Hold'em table and no other PLO game.
- Human tables (7d/30d): PLO5 1/2 Madness 27/88, NLH 0.05/0.10 Classic 25/61, NLH 1/2 Classic 12/37, NLH 1/2 Lightning 8/16.
- The fleet heartbeat said `variety_owed_games = []` and `nothing_owed`, because the engine lists only the owed starts the database admits.

## Cause

`fn_cash_hourly_slot_plan` and `fn_cash_hourly_feeder_admissible` ranked tables by `ROW(deep, -played, ...)`, where `deep` meant a game's 4th or later table. That rule was written for caps of 16 to 54. With the 2026-12-03 caps of 2 to 8, a game's 2nd and 3rd tables were never deep, so PLO5 Madness's 3rd table (played 27) outranked NLH 0.05/0.10's first table (played 25). The Hold'em table never yielded, and one game held the whole floor.

## Fix (20261205145812, functions only)

Rank by tier first. Tier is a table's ordinal within its game, or the ordinal plus 1000 when no human played that game in 30 days. `deep` now means "not a played game's first table". Every game people play gets one table before any game gets two, ordered by human play as before. A game nobody played in 30 days never displaces one. The caps, the human exception, the 30-minute dwell, the waitlist bypass, pacing, host scoping, the top-3 swap and the drain order are unchanged. Tournaments and Spins are untouched.

On live data the new plan has NLH 0.05/0.10, NLH 1/2 and NLH 1/2 Lightning first tables yielding. The swap then drains PLO5 Madness's newest extra tables one at a time, cashing horses out normally, until the floor at cap 3 is PLO5 1/2 Madness, NLH 0.05/0.10 Classic and NLH 1/2 Classic. At cap 2 it is PLO5 1/2 Madness and NLH 0.05/0.10.

## Proof

- `scripts/ci/test-every-played-game-gets-a-table-first-postgres.py` has 25 checks on a disposable Postgres built from production's chain. Both preimage MD5s equal production's. It reproduces the 08:56 floor as RED, then shows GREEN: the swaps, the drain order, cap 2, a person's table never drained, the unplayed game, @live-proof, and fail-closed replay. It is chained from `scripts/ci/test-hourly-cash-caps-postgres.py`.
- The law test is `tests/every-played-game-gets-a-table-before-any-game-gets-two.law.test.ts`, registered in `docs/laws.d/`.
