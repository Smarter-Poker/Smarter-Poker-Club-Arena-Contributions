# 2026-12-07 - a guaranteed MTT nobody entered is not dealt (built, switched OFF)

Owner order (2026-12-06): far fewer horse-only hands, to cut database load. This is the next phase after
`2026-12-06-horse-supply-follows-human-demand-in-tournaments.md`. It ships switched off and changes nothing until
the setting below is published.

## The target (production, seven Chicago days, 2026-11-29 to 2026-12-05, `hand_history`)

Ordinary paid MTTs (not a Free Buy, not a satellite, not the Nightly 20K): 205 events, 185 never dealt a person
in, 142,069 hands in those 185. About 20,300 hands a day, roughly a quarter of every hand the platform writes.
195 of 198 such events a week carry a guarantee and horses are what cover it, so yesterday's "half field" rule
does little for them.

## What it does when switched on (rule C of `server/src/services/humanDemandHorseSupply.ts`)

For an ordinary paid guaranteed MTT:

1. Up to one minute before the start: nothing changes. Horses pre-register from about an hour out, the lobby is
   today's, and a person who enters gets the normal full event with its guarantee covered.
2. The last minute (when the field would be pre-seated): if entrants are on the roster and a complete read finds
   no person among them, the field is not pre-seated yet. A person who enters in this minute is seen and the
   event starts.
3. At the advertised start, still nobody: one fresh read (roster, satellite seats, unredeemed tickets), then one
   ask of the platform's one cancellation authority, `atomic_cancel_tournament`. It refunds every entry in full
   through the refund entitlement each registration wrote, a horse exactly as a person, reverses the fees, closes
   the event's banks at zero and writes the immutable receipt, in one transaction. The event never launched: no
   table, no hand, no guarantee shortfall.
4. Anything else starts the event exactly as today: a person entered, a satellite seat or an unredeemed ticket
   for the event, any read that could not tell, a cancel the authority refused (reported once), and an event more
   than eight minutes past its start (inside the ten minutes at which `TournamentNeverStarted` begins counting).

There is no window after the start. That was the choice, and the reason is below.

## Why cancel at the start, and not hold the event open afterwards

- A held event with horses on its roster is counted by `fn_tournament_metrics` as "never started" from start +
  10 minutes (critical page five minutes later), and by `fn_tournament_launch_lateness_metrics` as a late start
  from 240 seconds. Holding it open would page on purpose, or need the monitors changed.
- Releasing the horses and leaving an empty event open for thirty minutes (what a satellite does) avoids the page
  but shows an empty, past-start event in the lobby, and forty single unregisters are forty chances for a person
  to arrive half way through.
- One atomic cancel refunds everyone or no one. Over the last 45 days the same function cancelled 119 MTTs that
  held entrants and refunded 5,752 entries, every receipt fully settled (`tournament_cancellation_receipts`).

## READ THIS BEFORE SWITCHING IT ON: most people enter these events after they start

Measured on production, 21 days to 2026-12-07, completed ordinary paid guaranteed MTTs: 460 events, 54 had a
person. When the first person registered:

| First person registered          | Events |
| -------------------------------- | ------ |
| Before the start                 | 10     |
| 0 to 10 minutes after the start  | 10     |
| 10 to 30 minutes after the start | 12     |
| More than 30 minutes after       | 22     |

So 44 of the 54 events a person played (about two a day) were entered through late registration, into a field
of horses that was already playing. With this switch on those events are cancelled at their start and the late
arrival finds nothing to enter. The saving (about 20,000 hands a day) is real, and so is that cost. Keeping
those players would need the event held open through its late-registration window without dealing, which needs
the two monitors above taught about a held event (a database migration) and is not built here.

## The switch

| Setting                                       | Values      | Compiled |
| --------------------------------------------- | ----------- | -------- |
| `tournamentSupply.guaranteedMttWaitsForHuman` | 0 off, 1 on | 0 (OFF)  |

Switched off, the block in the start gate is not entered: no extra read, no hold, no cancel
(`aGuaranteedMttNobodyEnteredIsCancelledAtStart.test.ts`, "switched off").

To switch it on (nothing in this change publishes anything):

1. Precondition: the serving engine must carry this code. An engine that does not register a published key
   refuses the whole settings version and keeps its last good one. Check `https://engine.smarter.poker/health`
   names a release that contains this change.
2. A publish replaces the whole settings object (a key left out returns to its compiled default). Read what is
   published now, `SELECT public.fn_ca_engine_runtime_settings_current();` (version 23 on 2026-12-07, 22 keys),
   save its `settings` object to a file and add `"tournamentSupply.guaranteedMttWaitsForHuman": 1`.
3. From `server/`: `npx tsx scripts/runtime-settings-publish.ts --check settings.json`, then
   `npx tsx scripts/runtime-settings-publish.ts --sql settings.json --note "<why>"` for the reviewed migration
   route (or `--publish settings.json --note "<why>" --actor "<who>"`). Engines read it within 30 seconds.

To switch it off: publish the same object with the key at 0 or left out, or
`npx tsx scripts/runtime-settings-publish.ts --rollback <previous version> --note "<why>" --actor "<who>"`.
An event already cancelled stays cancelled; every event not yet at its start is started as today.

## Exempt, unchanged

Every free entry event (Free Buys and freerolls), the Nightly 20K, the 40 Chip Freezeouts, the Sunday events,
every pinned event, satellites (their own rule), every Spin and Sit & Go, events with no guarantee, and any event
somebody holds a satellite seat or an unredeemed ticket for. The exemption list is rule B's own function
(`smallerFieldExemption`), not a copy.

## What it does not touch

Payout, refund, statistic and report code do not read the rule. The refund is the cancellation authority's own
and does not read who is a horse. No migration, no job, no sweep, no timer, no monitor. An engine restart needs
no memory: the decision is read from the board each pass and a repeated ask is answered with the stored receipt.

## What is left, said plainly

- A person whose registration commits in the instant between the fresh read and the cancel's row locks is
  refunded in full by the same receipt and sees the event cancelled. The window is one request long.
- The last time `atomic_cancel_tournament` cancelled an MTT that held entrants on production was 2026-11-07; the
  function was changed on 2026-11-19 (single-event finish lane). Watch the first cancelled event's receipt.
- Recurring events: about 26 cancelled events a day would appear in the lobby's history as cancelled.

Law: `server/src/services/aGuaranteedMttNobodyEnteredIsNotDealt.law.test.ts`.
