# What a player sees when an empty satellite is cancelled (2026-12-07)

Since this morning scheduled MTT-format satellites wait for a person, and one
nobody enters is cancelled one minute after its start time. About twenty a day
will end that way; the first was "Satellite Into 40 Chip Freezeout (NLH)",
09:45 Chicago, cancelled 09:46:03 with no entry (read from production).

## What was checked (client code read, then pinned by a test)

| Moment                     | Club lobby (phone and desktop use the same list)                                                                                | Tournament schedule page                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Before the start           | An ordinary open satellite: "Starts In mm:ss", 0 entered, buy-in shown, no guarantee line (it has no guarantee, so no "0 GTD")  | Same, under Upcoming                                                                                        |
| The minute after the start | The same card, reading "Start Pending"                                                                                          | Same                                                                                                        |
| Once cancelled             | Gone. The live update removes the card (`belongsInTournamentList`), and the next read never fetches it (joinable statuses only) | Gone from Upcoming (the default). Listed as "Cancelled", with no way to enter, only if the player picks All |

So it does not linger as "Cancelled" in any list a player joins from, and it
never shows a misleading guarantee. No client change was needed.

A person who WAS registered in a cancelled event is unaffected by any of this:
nothing was removed from the history surfaces (the schedule's All view, the
union games history, the event's own page), which is where a cancelled
registration and its refund are found.

## One thing left as it is, on purpose

The schedule's All view shows the last 30 finished or cancelled events, and
the union games page the last 50. Production already cancels about 26 events
nobody entered per day (79 in the three days to 2026-12-07 11:00 Chicago: 34
Spins, 23 Sit & Gos and 22 MTTs with no entry at all), so those two history strips were already mostly
cancelled events before today; about twenty more satellites a day add to it.
Hiding them correctly needs the entry count of each cancelled event (the
stored player count is reset to 0 on every cancellation, entered or not, so it
cannot tell an empty event from a refunded one), and a wrong filter would hide
a person's own cancelled registration. That is a separate, deliberate change,
not something to slip in here.

## Pinned by

`tests/an-empty-cancelled-satellite-leaves-the-lobby.law.test.tsx` (8 checks,
including the real `TournamentLobbyCard` rendered with the cancelled
zero-entry satellite).

## Undo

Delete the test and its `docs/laws.d` file. Nothing in the product changed.
