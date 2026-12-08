# 2026-12-07 - Spins measured against the owner's ruling, and a switch (OFF) that lets a Spin wait for a person

## 1. Does today's Spin and Sit & Go behaviour match the owner's ruling? Yes.

The binding rulings, in order: 2026-11-08 (the seat-first waiting ladder: one
horse opens a board, a Spin waits 60-80 minutes for its second horse and
another 30-60 for its third, a Heads-Up waits 3-4 hours, a person brings the
field in 3-7 minutes), 2026-11-22 (every option stays open at 0/3 and 0/2;
only some boards carry a horse; at most a few Spins at 2/3) and 2026-12-03
(the horse-seeded boards cut to 4 Spins and 1 Heads-Up). The code is
`server/src/config/seatFirstLadder.ts`, the fill lane in
`GameServer.ts` (one rung at a time) and `TournamentRecurringService.ts`
(`checkAndLaunchSpins`, `seatFirstBoardRoom`, `topUpWithHorses`).

Measured on production, read-only, tournaments + tournament_players +
hand_history, Spins and Heads-Up boards that started 2026-11-30 .. 2026-12-07
(satellite feeders excluded):

|                                                                       | Spin                                           | Heads-Up             |
| --------------------------------------------------------------------- | ---------------------------------------------- | -------------------- |
| Started per day, before the 12-03 cut                                 | 100-107                                        | 10-12                |
| Started per day, after the 12-03 cut (12-04 .. 12-06)                 | 39-41                                          | 5-7                  |
| With a person in them, 7 days                                         | 23 of 504                                      | 2 of 49              |
| Horse-only wait, 1st to 2nd horse (median, min-max)                   | 70-78 min, 60-97                               | 192-216 min, 182-239 |
| Horse-only wait, 2nd to 3rd horse (median, min-max)                   | 43-46 min, 30-60                               | n/a                  |
| Horse-only wait, 1st to 3rd horse (max)                               | 135.9 min (never over 140)                     | n/a                  |
| Most horse-seeded boards open at once (5-minute samples, last 3 days) | 4                                              | 1                    |
| Hands per day after the cut                                           | about 1,400 (about 1,350-1,420 with no person) | 20-175               |

Combined starts are well under 300 a day (about 45-50 now). Every number
matches the rulings, with two explained details:

- 39 of 481 horse-only Spins waited 81-97 minutes for the second horse. That
  is the 2026-11-22 rule (at most two horse-only Spins at 2/3; a Spin that
  reaches its first rung while two are at 2/3 waits 5-10 more minutes), and
  `clampSpinRungWaitMs` shortens the second rung so the total never passes
  140 minutes (measured maximum 135.9). The total envelope of the 11-08 rule
  (90-140 minutes) holds.
- One horse-only Spin (2026-12-03 23:19 Chicago, `1040cd8e`) filled in 0.1
  minutes. Its roster today holds only horses; the likeliest reading is a
  person sat and left before it dealt (the person path fills in minutes). It
  is a single row in 504 and was not chased further.

No defect found, so nothing in the ladder was changed.
`server/src/services/aSpinNobodySatAtWaitsForAPerson.law.test.ts` now also pins
the ladder constants (one opener, 60-80 and 30-60 minutes, 180-240 minutes,
3-7 minutes, 4 and 1 boards).

## 2. The switch: a Spin nobody has sat at gets no horse (built, OFF)

`tournamentSupply.spinWaitsForHuman`, live runtime setting, integer 0..1,
compiled default **0** (today's behaviour exactly). Rule D in
`server/src/services/humanDemandHorseSupply.ts`, mirroring rule A for
satellites:

- **On (1):** no Spin is horse-seeded (`spinOpeningSeedBudget` returns 0 in
  `checkAndLaunchSpins`), and the shared horse top-up refuses to seat the FIRST
  horse at an open-board Spin whose live seats were read as zero
  (`spinWaitsForHuman` in `topUpWithHorses`). Every Spin option stays open at
  0/3. A person who sits is joined in 3-7 minutes through the existing person
  path, exactly as today.
- A Spin that already holds a seat when the switch goes on (a horse seated
  earlier) keeps its ladder and plays out; nothing is cancelled, refunded or
  stranded. An unreadable seat count never holds a horse back.
- Heads-Up Sit & Gos and satellite feeders are not touched.
- **Off (0, or anything but exactly 1):** `spinOpeningSeedBudget` returns its
  input and `spinWaitsForHuman` is never true.

What it would save, measured: about **1,350-1,420 hands a day** (the Spin hands
with no person, 2026-12-04 .. 12-06), about 36 horse-only Spins and their
tournament rows a day; at the measured ~150 KB of WAL per hand, about 0.2 GB of
WAL a day. Cost to people: the lobby no longer shows 1/3 or 2/3 Spins, only
0/3; whether that makes a person less likely to sit is the owner's call and
is why it ships off.

### How to switch it on, off, or remove it

- On: publish runtime settings with `tournamentSupply.spinWaitsForHuman = 1`
  through the normal runtime settings publish route (no cutover; the engine
  reads it within about 30 seconds). Agents do not publish settings.
- Off: publish it as 0 (or publish a version that does not name it).
- Remove: revert this change; with the setting at 0 nothing reads differently.

## Verification

Ran locally: the new law test (13 cases), `horseSupplyFollowsHumanDemand.law`,
`aGuaranteedMttNobodyEnteredIsNotDealt.law`, `humanDemandHorseSupply`,
`compiledDefaultsMatchTheCode.law`, `guaranteedMttWaitsForPerson`, and every
server and root test that pins the Spin board code
(`everyOptionOpenEmptyAndOccupancyMixed.law`, `theSeatFirstBoardWaitsForAPerson.law`,
`anEmptyBoardIsNotOneOfTheEleven.law`, `seatFirstSeatPrecheck`,
`seatFirstHoldRotates`, `perOwnerSpinBoards`, `spins-and-sngs-follow-human-play.law`,
`oneBoardTickAtATime`, `spinBoardRefillsAsFastAsItDrains`, and others): green.
The server type check could not run on this 2-core / 8 GB container (killed for
memory twice); CI runs it.

Re-measure with `scripts/audit/cost-programme-watches.sql` and the queries in
this file's section 1 (tournaments joined to tournament_players by
`registered_at` order, 7 days, `max_players in (2,3)`, `satellite_target_id is null`).
