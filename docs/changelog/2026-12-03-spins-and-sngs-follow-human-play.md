# 2026-12-03 - Spins and Sit and Gos follow human play

Dan, verbatim: "i would even cut the cash games by 33% more then your
suggestion... we don't need this many running for a hand full of humans...
make sure you audit the spins as well. make the same 'downgrades' to spins and
sit n go's as well please."

## Measured (production, read-only)

Since the seat-first ladder settled (2026-11-10 .. 2026-12-03 Chicago):

- Spins: a flat ~107 started a day, about 6 in every open Chicago hour
  (closed 03-06), whatever the time. 0-9 a day had a person in them.
- Heads-Up Sit and Gos: 10-40 a day, ~11 a day over the last week.
- 20 people played 197 Spin/Heads-Up boards in total. The most Spins with a
  person on them at one moment (5-minute buckets) in any Chicago hour was 3;
  the most Heads-Up games 4.
- Last 7 days: 751 Spins dealt 27,906 hands and 117 Heads-Up games 3,080:
  3.6% of the 862,062 hands on the platform.
- People sat at a horse-seeded Spin in 90 of 92 human Spins; Heads-Up was 50
  human-opened, 55 joined a horse-seeded board.
- Satellite feeder Sit and Gos (6/9-max, feeding scheduled MTTs): 111 completed
  in 30 days, none with a person. Left alone: they belong to the MTT schedule,
  which is out of scope, and their daily horse budget is already 3-5 boards
  (`smarter_private.sng_horse_plan`).

## The lever

How many boards a horse opens is engine code, not a database row:
`SPIN_BOARD_OPEN_TARGET` / `SNG_BOARD_OPEN_TARGET` in
`server/src/config/seatFirstLadder.ts`, read by
`TournamentRecurringService.seatFirstBoardRoom`. Each horse-seeded board then
climbs the ladder (Spin 90-140 min, Heads-Up 3-4 h) and deals, so horse-only
deals scale with the target. No config table or SQL function decides it; a DB
refusal in `fn_seat_horse_in_seat_first_game` would strand paid boards until
the unfilled sweep cancelled and refunded them, so it was not used.

## What changed

| Constant                  | Was   | Now    |
| ------------------------- | ----- | ------ |
| SPIN_BOARD_OPEN_TARGET    | 11    | 4      |
| SPIN_MAX_TWO_OF_THREE     | 5     | 2      |
| SPIN_IMMEDIATE_SEED_FLOOR | 3     | 2      |
| SPIN_SEED_SPACING_MS      | 8 min | 25 min |
| SNG_BOARD_OPEN_TARGET     | 2     | 1      |

Sized like the cash floor: demand baseline = most Spins people used at once +
two (5), horse-seeded supply a third below it, rounded up so it is never below
the measured maximum: 4. Heads-Up was already under its human maximum at 2; a
third below is 1. Spacing was chosen by sweeping the 12-hour simulation in
`everyOptionOpenEmptyAndOccupancyMixed.law.test.ts` so the smaller cohort still
mixes 1/3 and 2/3 more than 95% of the steady-state day.

Expected: ~39 horse-only Spins a day (from ~107) and ~5-6 Heads-Up (from ~11).

## Nobody waits longer, nothing is cancelled

- The empty 0/3 and 0/2 catalogue has its own budget and is unchanged.
- A person who sits anywhere is joined in 3-7 minutes, exactly as before.
- A board a person sits at counts as opened, so it is never starved.
- Running and registering boards are untouched; the fleet opens fewer new
  ones. Every horse already in a board plays, is paid and is refunded exactly
  as before (CLAUDE.md 10.5).

## Ships

Engine code: live at the next certified three-hourly engine cutover after merge.

Law: `tests/spins-and-sngs-follow-human-play.law.test.ts`.
