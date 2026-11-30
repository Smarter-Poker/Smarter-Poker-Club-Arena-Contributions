# The most played games get the tables

**Owner:** Dan, 2026-11-29 16:09 Chicago: "AND WHY ARE ALL THE GAMES LIMITED TO
THE TABLE LIMIT?! WHY AREN'T THEIR 2 OR 3 TABLES RUNNING FOR THE POPULAR GAMES,
WITH WAITING LISTS?" ... 16:12: "GAMES SHOULD BE CONSOLIDATED INTO SMALLER GAMES
WITH MORE PLAYER IN EACH GAME, RATHER THEN MORE GAME TYPES."

## What was measured

At 16:42 Chicago on Sunday: 20 counted cash tables against a cap of 20. Every
table was full (6/6 or 9/9) and every one was a different game. Four of those
games no person has ever played (Fixed Limit Holdem 0.25/0.50, Omaha 8o Fixed
Limit 0.25/0.50, Pineapple 0.50/1, Short Deck 0.50/1). Several more had not seen
a person in 3 to 10 days.

PLO5 1/2 Madness had no table. It is the most played game on the platform: 25
tables with a person on them in the last 7 days, on 8 different days. NLH
0.05/0.10 Classic, which a person played four hours earlier, had one table. So
did every Lightning pool, which is why each one showed six players.

## Why it broke

At a full cap, three rules decided which tables ran, and none of them asked
which games people play:

1. **The database kept the oldest tables.** `fn_cash_hourly_table_excess`,
   `_drain_candidate` and `_admissions` (20261116153902) ranked Horse-only
   tables by age: the oldest stayed, the newest was drained.
2. **The database refused every second table while a game was owed one.**
   `fn_cash_hourly_feeder_admissible` (20261124072701) opened an extra table
   only if every game the fleet listed as owed still fitted under the cap.
3. **The fleet owed a start to every plan game with no table and held every
   extra table for it** (HorseVarietyFirst, 2026-11-18 and 11-24). There were
   16 owed games.

Together they produced exactly one table per game, chosen by age, for as long
as the cap stayed full. The rules were written on 2026-11-18 and 11-24 after
games went dark for hours; they solved that by giving every game a table, and
the cost was that no game could ever have two.

## The fix (migration 20261129225316 and the fleet)

**One ranking, read by every door.** `fn_cash_hourly_slot_plan()` ranks every
counted Horse-only table:

- a game's 1st, 2nd and 3rd tables before any 4th or later table;
- then the game more people played (tables a person sat at in the last 7
  Chicago days), then the game a person played most recently;
- then the game's own order (its 1st table before its 2nd), then age.

The cap keeps the best ranked. The least played table past the cap is the one
that is excess and the one the drain closes, at its own hand boundary. An empty
table (a dormant game's Main 1, a Lightning pool's next ring, a feeder) that
ranks above the worst kept Horse-only table may take that slot even at a full
cap, one swap at a time: nothing takes a slot while the floor is over its cap,
and the floor clock still spaces every start. Admissions, admit, the seat-call
question, excess, the drain and the feeder opener all read the same plan.

**What "played" means.** A new table, `cash_game_human_days`, keeps one row per
game per Chicago day: how many tables a person sat at that day (each table
counted once a day) and the latest such seat. The game roster's existing seat
trigger, `fn_cash_game_roster_track`, now also writes it, in a block of its own
so a failure there never undoes the roster row. It was backfilled from
`tables.last_human_seen_at` for the last 30 days.

**The fleet owes a start only where the cap admits it.**
`HorseVarietyFirst.varietyPlanAdmittedOnly` cuts the plan to the starts this
cycle's hourly admission admits. A game the cap gives no table now holds no
extra table, gets no drain, and is not on the heartbeat's owed list. The
heartbeat carries `owed_starts_admitted_only: true`.

**Second tables of running games wait for that engine.** The feeder opener
gives a running game's next table a slot by rank only while a fresh heartbeat
carries `owed_starts_admitted_only`. An older engine still holds every extra
table for its owed games, and a feeder it held would open and be abandoned.
Starts and Lightning rings take a slot by rank from the moment the migration
installs.

## What it does not change

- A person is never refused. A table with a person on it, or that a person left
  within its 30 to 60 minute wait (20261129220330), is never ranked and never
  displaced.
- Horses play every table exactly as before. This decides only which games'
  tables the cap keeps, the same question it already answered by age.
- The cap's size (including the weekend third, 20261129223443) is unchanged.

## Proof

- `scripts/ci/test-popular-games-get-the-tables-postgres.py`: 97 checks on a
  disposable PostgreSQL rebuilt from the production chain, including the red
  state before the migration (the most played game refused; the drain taking
  the most played running game's table).
- `server/src/services/popularGamesGetTheTables.law.test.ts`.
- Two pins of the 2026-11-24 rule that the hold must ignore the admission moved
  to the new rule in the same commit, citing this ruling:
  `aPlanGameWithNoTableStartsFirst.test.ts`,
  `anOwedMainStartsBeforeAnExtraTable.law.test.ts`.
