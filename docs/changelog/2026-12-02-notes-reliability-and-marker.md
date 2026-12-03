# Player notes: anonymous tables, a live feed that recovers, one read per session, and a marker a phone can read

2026-12-02

Six things were wrong or weak around private player notes and the post-it marker on the seat. Each is fixed at its cause.

## 1. An anonymous table gave seats away through notes

What was wrong. At an anonymous table the engine hides every name and portrait, but each seat still carries its user id. The post-it, its colour, the Add Note or Edit Note door in the seat menu and the notes editor are all keyed on that id. A player who held a note on someone saw the post-it on that scrubbed seat, and could open the note and read whose it was.

The fix. `TablePage` now derives the map every seat reads from one gated line: at an anonymous table it is an empty map, so no seat gets `hasNote` or `noteColor` and `selectedPlayerHasNote` is false. A seat tap never opens the editor there. `TableModalsLayer` takes `seatNotesHidden` and turns a seat into a note target in one place (`noteTarget`), so the dialog gets no seat id and the menu gets no note door. The throwable menu opens as before. The hero hub's Player Notes library, which has no seat target, is unchanged.

## 2. The live feed died silently

What was wrong. `subscribeRealtime` retires a channel binding on CHANNEL_ERROR or TIMED_OUT and leaves the replacement to the owner. `usePlayerNoteMarkers` handled SUBSCRIBED only, so after one socket drop a note written on another device never arrived until the table was reopened.

The fix. The feed now recovers the way `useMasterBusChannel` does: it registers a factory with the MasterBus channel health monitor and runs it through the shared resubscribe backoff (`createResubscribeScheduler`). The monitor evicts the dead channel, the factory binds a fresh one, and the set is read once when that replacement reports SUBSCRIBED. There is no timer loop in the hook. A failure is reported once per episode, and a dropped shared socket is filed as one transport report rather than one per channel.

## 3. The whole set was read about once a minute

What was found. The feed closed and deleted itself when its last reader unmounted. `MultiTablePage` keys each `TablePage` on its table id, and a fresh `TablePage` starts as `guest` and resolves the signed-in user asynchronously. So every table move (a Lightning seat, a tournament rebalance, a switch between tile and tab view) unmounted the only reader, closed the feed and its channel, and the replacement table opened a new feed: one full read and one new channel per move. In addition, every SUBSCRIBED after the first triggered a read with nothing to share an in-flight one, so repeated acknowledgements produced several reads in a second.

The fix. The feed outlives its last reader by five minutes (`NOTE_FEED_LINGER_MS`), so the table that replaces it finds it open and paints from it at once. A read after the first happens only when the channel was lost and has rejoined. A SUBSCRIBED repeated on a healthy binding reads nothing. Requests that arrive during a read share it, with at most one more after it. A change that lands while a read is in flight is laid over the result instead of being overwritten. A first read that failed is tried again by the next reader or the next rejoin, since the feed no longer reopens on every table.

## 4. A failed export read looked like an empty library

What was wrong. `PlayerNotesService.getAllNotes` returned an empty map when the read failed.

The fix. It throws the read error. It has no caller anywhere in the repository today (checked across `src`, `server`, `tests` and `scripts`), so there was no caller to update; the next one gets an error it has to handle. Rows with no opponent id are skipped.

## 5. The marker was hard to see on a phone

What was wrong. A 16px brass square on a busy portrait.

The fix. The marker is 18px, and on a phone up to 20px: `clamp(16px, 42%, 20px)` of its own avatar wrap, so it is 20px on every chair 48px or wider and never under the old 16px. The limit is the chair, not the viewport: on the narrowest full ring chair (34px on an iPhone SE) the status dot stands 16px in from the right and a 20px marker would reach it. The face and the fold carry a thin dark outline (`--sp-note-edge`, the path's own stroke) so the marker separates from any portrait. It keeps `pointer-events: none` and its floor on the name plate's overlap token. No avatar, portrait, plate or card changes size.

## 6. Tests

- `tests/unit/usePlayerNoteMarkers.test.tsx`: recovery after CHANNEL_ERROR, TIMED_OUT and CLOSED, a failed first join, a table move that does not read again, the linger, repeated SUBSCRIBED, a burst of rejoins, a change during a read, and a retried first read.
- `tests/unit/playerNotesExportRead.test.ts`: the export read throws on an error.
- `tests/unit/seatNoteMarkerMarkup.test.tsx`: renders the real `SeatSlot` and checks the marker's parent, when it is painted, its colour class, and that it is exactly the markup the browser spec draws (`tests/e2e/support/noteMarkerMarkup.ts`).
- `tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts`: now also measures the size per viewport, the outline, that the marker never reaches the position badge, status dot or bounty pill, and that every other box on the seat measures the same with and without it. It runs in WebKit as well as Chromium: `playwright.config.ts` adds it to the `webkit-footer` project, which the CSS Beats CI command already selects, so `ci.yml` is unchanged.
- `tests/the-post-it-marks-a-noted-opponent.law.test.ts`: pins for the anonymous gate, the recovery route, the marker size and outline, and the WebKit run.
