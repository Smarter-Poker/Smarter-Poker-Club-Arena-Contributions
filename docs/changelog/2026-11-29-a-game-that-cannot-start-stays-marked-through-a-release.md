# A Game That Cannot Start Stays Marked Through A Release

2026-11-29, HORSE DECISIONS lane. Follow-up to docs/changelog/2026-11-27-the-drain-review-follow-ups.md (#12297, the cannot-start mark) and docs/changelog/2026-11-28-a-waiting-game-keeps-its-clock-through-a-release.md (#12323, the one read per boot).

## What Was Seen Live

The 10 PM CST release of 2026-11-28. The room was full (40 tables counted, cap 40) and the only games owed a start were the two 5/10 fixed-limit games no Horse can afford a seat in (clusters 0736e5db and 580989b9). All times Chicago:

- 9:57:57 PM: the fleet's last beat before the stop. Both games owed, both named in `detail.variety_cannot_start`, reason `owed_cannot_start`, no table released. Every beat had said the same for hours.
- 10:05:19 PM: the first beat after the restart. Both games owed, `variety_cannot_start` empty, reason `released`: the drain released a Horse-only feeder table for them.
- 10:06:44 PM: a second Horse-only table released.
- 10:18:13 PM: the last beat that named them. Six Horses had walked off one of the tables and it closed.

No person was affected. A Horse-only table was emptied and closed for two starts that could not be made.

## Why It Broke

#12297 taught the drain to free a slot only for a start the cap is blocking. A game whose start fails for a reason of its own gets a "cannot start" mark (`VarietyStartMemory` in `server/src/services/HorseVarietyFirst.ts`), and `drainOwedGames` leaves marked games out of what the drain releases for.

The mark was kept only in the memory of the fleet process, and the fleet restarts at every release. The class said so on purpose: "a restart simply asks every game again, which is the safe direction". That is true of the 5-minute rest. It is not true of the mark, because of how a mark is made: the walk only tries a game the hourly cap admits, and only a tried start can fail "for its own reason". With the room full nothing is admitted, so nothing is tried, so the mark cannot come back by itself. The drain meanwhile sees an owed game with no mark and frees a slot for it. The mark returns only after that slot has been freed and the start has failed again, which is exactly the release the mark exists to prevent.

On the other four restarts of Nov 28 many games were owed, the drain had real cap-blocked starts to serve, and the loss did not show. It shows on any restart where the room is full and only games that cannot start are owed.

A second, smaller hole sat beside it. The heartbeat's `variety_cannot_start` lists only marked games that are on the published owed list. A marked game leaves that list for 5 minutes after every failed try (its rest). On Nov 28 between 6 PM and 7 PM, 30 of 116 beats had the first 5/10 game resting and so not listed. A carry that read only that list would lose the mark whenever the stop fell inside a rest.

## The Fix

The heartbeat is the durable copy of the fleet's memory, and #12323 already reads the newest beat written before boot, once, in `HorseFleetManager.start()`. The marks now come back from that same row.

1. No new query and no per-cycle read. The one boot read (`readBeatBeforeBoot`, renamed from `readOwedSinceBeforeBoot`) returns three detail keys from the row instead of one.
2. `HorseVarietyFirst.carriedCannotStart` (pure) decides which games that beat marked. It uses the same freshness rule as the first-owed times (the beat is at most 20 minutes old on the first seating cycle and not from the future; both functions now share one check). A list that is not an array carries nothing; an entry that is not a non-empty string is skipped.
3. `VarietyStartMemory.carryCannotStart` puts the mark on each of those games that is owed on the first seating cycle, and on no other. The fleet calls it once, right after it takes the boot read and before the drain reads the marks, so the first decision after a restart already knows.
4. Every beat now carries `detail.variety_start_marks`: every game marked when the beat is written, owed or resting, after that cycle's walk. A game named by either list is carried, so the first restart onto this build (whose last beat has only `variety_cannot_start`) still carries.

Heartbeat detail only, no migration.

## A Carried Mark Is An Ordinary Mark

- It rests nothing. The game stays on the published owed list, the holds still keep the next free slot for the owed games, and the walk tries it the moment the cap admits it.
- It is cleared by the rules that clear any mark: the game starts, a try is refused only by the cap, or the game is neither owed nor resting (`forgetAllBut`).
- A mark this process already holds keeps its own time.
- A failed boot read, a beat older than 20 minutes or a malformed list carries nothing. The drain then frees a slot for the game as it did before this change, and the mark returns the old way.

## Other Memory The Drain Loses At A Restart

Checked for the same loss; none needs a guard:

- The 5-minute rest (`VarietyStartMemory.failedAt`): losing it means the game is asked once more, which costs one try and no table. With the mark carried, that try frees no slot.
- The released tables (`varietyDrainTableIds`) and their publication: rebuilt from the floor by the first decided cycle, and only for a start the cap is really blocking. A withheld first cycle has nothing remembered and releases nothing.
- The pace clock (`varietyDrainNewAtMs`): starts at zero, so the first decided cycle may add one table without waiting 90 seconds. One table, for a real cap-blocked start.
- The holds and the seat-call door set: republished every cycle, fresh for 90 seconds.
- The first-owed times: carried by #12323.

## Tests

`server/src/services/aGameThatCannotStartStaysMarkedThroughARelease.law.test.ts` (new, 15 tests): the measured release with and without the carry; a cap-blocked game beside the two still gets its table; a stop inside a rest; the 20-minute bound; malformed lists; only an owed game takes a mark; no rest is carried; a start, a cap refusal and `forgetAllBut` clear it; the fleet's single query returns the marks and is taken once; a cycle that ends early still publishes every mark; the order in the cycle. Fourteen of the fifteen fail on the code before this change (the fifteenth states the old behaviour).

`server/src/services/aWaitingGameKeepsItsClockThroughARelease.law.test.ts`: follows the rename of the boot read; its assertions are otherwise unchanged.
