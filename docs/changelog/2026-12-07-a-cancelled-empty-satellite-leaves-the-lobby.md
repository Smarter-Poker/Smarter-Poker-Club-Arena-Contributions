# What a player sees of a satellite nobody entered (2026-12-07)

Since 2026-12-07 a scheduled MTT-format satellite waits for a person, and one
nobody entered is cancelled about one minute after its start (three so far on
2026-12-07: 09:45, 11:15 and 11:45 AM Chicago, cancelled at :46:03, :19:06 and
:46:03).

Read from the client code, then pinned by
`tests/a-cancelled-empty-satellite-leaves-the-lobby.test.tsx` with the real
lobby row builder, the real `LobbyTable` and a row copied from production:

- Before its start it is an ordinary upcoming satellite: "Starts In mm:ss",
  a Register button, and no guarantee chip (its guarantee is 0, and the board
  prints a guarantee only above 0, so there is no "0 GTD").
- From its start to the cancel (one to four minutes) it reads "Start Pending",
  never "Running" or "Late Reg".
- After the cancel it is gone from every default list, phone and desktop
  alike (the same components serve both): the club lobby reads only live
  statuses and drops the row on its realtime UPDATE; TournamentService (the
  club tournament page and Quick Join) reads only live statuses; `/tournaments`
  defaults to Upcoming, which reads only live statuses and re-reads every 20
  seconds; a target event's Satellites tab reads only live statuses.
- The one place it still appears is the non-default All tab of
  `/tournaments`, which appends the 30 most recent finished events labelled
  "Cancelled" or "Completed". That history already holds many empty Spins and
  Sit & Gos; the satellites add a few rows a day and say truthfully what
  happened, so it was left as it is.

No player-facing behaviour changed; this adds the proof only.

Noted, not changed: `LobbyTable`'s action cell would still offer Register on a
row whose status key is `closed`. A cancelled event never reaches it (its only
caller, ClubHomePage, drops such rows), and the test pins that it has one caller.

Undo: delete the test and this file.
