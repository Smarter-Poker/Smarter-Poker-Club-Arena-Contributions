# A cutover hour takes one pause, not two

## What players saw

Coachtim68 reported "a lot of delays" in Satellite Into Sunday Funday Mini Main
Event on 2026-12-06. At the 12:55 Chicago break every table of that event
finished its last hand by 12:55:19 and did not deal again until 13:05:08.
Every running MTT on the platform did the same: no hand anywhere between
12:58:39 and 13:05:01 Chicago.

## Why it broke

Two correct rules met and nobody had re-checked the result after the schedule
changed:

1. The tournament break is called at :55 UTC and lasts five minutes from each
   tournament's own last hand (Dan 2026-08-19 and 2026-10-25).
2. `MaintenanceBreak.tournamentBreakEndsAt()` (2026-11-06) makes a tournament
   break that would overlap the coming maintenance break end WITH it, so a
   tournament is never released into a platform freeze.

When the maintenance break ran once a day at 04:00, rule 2 stretched one break
a day (03:55 to 04:05), and the November 7 work labelled it an "Extended Break"
on purpose. Since the owner order of 2026-11-21 the maintenance break runs at
01, 04, 07, 10, 13, 16, 19 and 22 Chicago, so eight breaks a day became ten
minutes: the five-minute tournament break and then the five-minute cutover,
back to back. Nobody re-checked rule 2 against the new frequency.

## The fix

`server/src/tournament/cutoverHourBreak.ts` (`synchronizedBreakCallAt`): when
the :55 timer fires and the maintenance last hand
(`MaintenanceBreak.msUntilNextLastHand()`) falls inside the tournament break
:55 would start, the tournament's last hand is called with the maintenance
last hand (the :58 call) instead. The tournament's break is then the
maintenance window and ends with it, exactly as before. Every other hour still
calls it at :55. `GameServer.callSynchronizedBreak` is the one door for both
the :55 timer and the boot catch-up, and a shutdown drops a deferred call.

Expected result: in a cutover hour, play runs until the :58 last hand and
resumes at :05, about six to seven minutes of pause instead of about ten. No
release-control file changed (`server/src/maintenance/**` is untouched).

## Pins

- `tests/a-cutover-hour-takes-one-pause.law.test.ts` (with
  `docs/laws.d/a-cutover-hour-takes-one-pause.md`)
- `server/src/tournament/cutoverHourBreak.test.ts`
- `server/src/SynchronizedBreakUtcCadence.test.ts` (deferral and ordinary hour)

## Not changed

The lobby's late-registration estimate (`src/components/lobby/lateRegCountdown.ts`)
still assumes ten minutes of level-clock pause per synchronized break; it is an
estimate, and is left to the lobby owner.
