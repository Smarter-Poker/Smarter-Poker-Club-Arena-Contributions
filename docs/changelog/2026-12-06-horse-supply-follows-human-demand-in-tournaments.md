# 2026-12-06 - horse supply follows human demand in tournaments

Owner order: far fewer horse-only hands, to cut database load. Cash tables are a separate change; this one is
tournaments.

## What production showed (seven Chicago days, 2026-11-29 to 2026-12-05, `hand_history`)

| Kind               | Events | Hands   | Events a person was dealt into     |
| ------------------ | ------ | ------- | ---------------------------------- |
| Satellites         | 139    | 61,570  | 0                                  |
| Ordinary paid MTTs | 205    | -       | 20 (185 horse-only, 142,069 hands) |
| Free Buys          | 35     | 153,822 | 33                                 |
| Nightly 20K        | 7      | 53,441  | -                                  |

The platform deals about 76,000 hands a day. Satellites nobody played were about 8,800 of them.

The satellites that dealt those hands are the schedule-spawned, MTT-format "Satellite Into ..." events
(`ScheduledTournamentService`, `format_contract` mtt-v1/mtt-v2 with `satellite_target_id`): on 2026-12-04 and 12-05
they were 50 events and 22,488 hands, against 9 events and 540 hands for the fixed 6 and 9 seat Sit & Go feeders.
Each ran 34 to 49 horses for one seat.

Ordinary paid MTTs: 195 of the 198 that completed that week carry a guarantee, and their horse field is already
the entries that cover the guarantee plus a random margin of up to 30% (`mttPlannedField`). Example: 500
guaranteed at 9.00 needs 56 entries and ran 61 to 73.

## What changed

One pure decision, `server/src/services/humanDemandHorseSupply.ts`, read where the fleet decides how many horses
to send (`TournamentRecurringService.registerHorses`, which every automated horse entry into an MTT passes, and
the late-registration plan in `HorseOverlayGuard`). Nothing in payout, refund or statistics code reads it: a horse
that entered is paid, refunded and counted exactly as before (CLAUDE.md 10.5).

**A. A scheduled satellite waits for a person.** No horse enters until a person holds an entry. With a person in
(before the start, or during late registration of a running satellite) the fleet fills it exactly as before. With
nobody in at its start, the existing empty-event rule (`tournament/emptyPastStartEvent.ts` ->
`atomic_cancel_tournament`) cancels it one minute later. (Corrected 2026-12-07: this first shipped as thirty
minutes, which would have left every empty satellite counted as a late start; see
`2026-12-07-a-satellite-nobody-entered-is-cancelled-at-its-start.md`.) Nobody paid, so nothing is
refunded; had anyone paid, that path refunds every entrant the same way.

A satellite that already holds entrants is always filled and played. With the rule on no horse enters first, so
entrants mean a person started it; if that person then leaves, or the rule comes on while horses are already
registered (the first cutover), the fleet still fills it. Holding horses back there would leave the entrants below
the starting field in an event the empty-event cancel can no longer end.

**B. An ordinary paid MTT with nobody entered runs a smaller horse field.** The fleet aims at the published
fraction (default one half) of the normal field, never below what the event needs to start; a person entering
restores the normal field for every later arrival. Scope 1 (the default) applies it to events with no guarantee.
Scope 2 also applies it to guaranteed events, never below guarantee cover plus one.

## Why scope 2 is built but not the default

For a guaranteed event the field cannot go below guarantee cover (owner ruling 2026-11-05: horses register so
there is no overlay), so the most rule B can remove is the margin above cover: about 15% of entries. That margin
is also what keeps the late-registration plan ahead of the guarantee: with it, the guarantee-short warning
(`HorseOverlayGuard.guarantee_tracking_short`) fired 14 times in the eight days to 2026-12-06. Planning exactly
to cover would leave most no-person events still short thirty minutes before registration closes, relying on the
closing rescue (the mechanism that failed on 2026-11-13 and cost a 7,295 overlay) and raising that warning on
most of them. That is not a trade to make by default for about 3,000 hands a day. It is one settings publish away
if the owner wants it.

The lever that would actually halve those fields is the guarantee itself (half the guarantee is half the cover)
or fewer scheduled events in hours nobody plays. Both are schedule decisions, not fleet code.

## Switches (live, no engine cutover: `engine/runtimeSettings/registry.ts`, read every 30 seconds)

| Setting                                    | Values                                              | Compiled |
| ------------------------------------------ | --------------------------------------------------- | -------- |
| `tournamentSupply.satelliteWaitsForHuman`  | 0 off, 1 on                                         | 1        |
| `tournamentSupply.mttNoHumanFieldScope`    | 0 off, 1 events with no guarantee, 2 guaranteed too | 1        |
| `tournamentSupply.mttNoHumanFieldFraction` | 0.1 to 1                                            | 0.5      |

The compiled values serve as soon as an engine carrying this code is live; no migration and no publish is needed.
Change one with `server/scripts/runtime-settings-publish.ts`, only after that engine is serving: an engine that
does not know a published key refuses the whole version and keeps its last good one.

## Exempt, unchanged

Every free entry event (Free Buys and freerolls, 400 to 600 horses), the Nightly 20K, the 40 Chip Freezeouts, the
Sunday events, every pinned event, every Spin and Sit & Go, and the fixed Sit & Go satellite feeders.

## What it does not know

An unreadable roster or profile read, or a roster of 2,000 or more, answers "could not tell" and the fleet
supplies the normal field. A person seen once is remembered for the life of the process; "nobody" is remembered
for one minute.

## Target events

A satellite seat was one extra entry in its target. The target's own field is planned and covered independently
(pre-start ramp, late plan, overlay cover on net funding), none of which counts on satellite winners, so a
satellite that does not run leaves no gap. Horses already holding a ticket still redeem it.

## Alerts

No alert rule changed. The scheduled-occurrence page is about an event that could not be created; these
satellites are created as before. An empty event is not overdue until its cancel is
(`20261016013324`), which is the path they take.

## Expected effect

About 8,800 fewer hands a day (every satellite hand of the measured week), about 11.5% of the platform, plus the
registrations, seats, eliminations and payouts of about 20 events of 34 to 49 horses a day. Rule B at its default
changes about three events a week.

## Tests

`humanDemandHorseSupply.test.ts`, `horseSupplyFollowsHumanDemand.law.test.ts`
(`docs/laws.d/server-src-services-horseSupplyFollowsHumanDemand.md`),
`compiledDefaultsMatchTheCode.law.test.ts`.
