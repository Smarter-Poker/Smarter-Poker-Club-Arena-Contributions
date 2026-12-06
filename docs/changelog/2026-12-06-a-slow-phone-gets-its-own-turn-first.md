# A slow phone gets its own turn first (2026-12-06)

Coachtim68 played a satellite on an older Android phone over a weak link. His
table fell 3 to 7 seconds behind the engine about fifteen times, his clock ran
out 25 times in 54 decisions after the 13:00 break, his kings (hand 62128648)
were checked twice and folded on the turn, and one tap reached the engine 7.5
seconds after his clock had expired. This is the client half of the fix; the
engine half (one strike per missed clock, a refused late tap counts as
presence, measured lag) is Phase 1's.

## What was broken, and why

1. **His own turn waited behind the past.** The client queue drains engine
   frames one render at a time and only skips to the present once its head has
   waited 3 seconds (`INBOX_STALE_MS`, built for Whytegold502 on 2026-11-14).
   On a slow device that 3 seconds was routinely spent with his own
   `turn_change` sitting in the queue behind other seats' chip slides while the
   engine's clock on that turn was running.
   Fix: `INBOX_OWN_TURN_STALE_MS = 1000`. A backlog that holds a `turn_change`
   for the signed-in viewer is brought to the present after one second. Every
   other guarantee of the skip holds (state applied, owed events delivered,
   only past moments dropped and reported as the gap); another seat's turn still
   waits for the ordinary bound, so its animations play (10.6).

2. **The ring could not see a delay every frame shares.** `serverClock` takes
   the best one-way sample (Cristian's algorithm). That removes jitter but not a
   constant delay: on a link where every frame takes five seconds, the best
   sample is itself five seconds late and the ring shows five seconds that do
   not exist, for the whole session. (Reproduced by the Phase 6 slow-phone
   harness: a tap at 3.0 s on the ring was refused as 7 s late.)
   Fix: a round trip measures it. The heartbeat's round trip is recorded
   (`noteRoundTrip`), including a lower bound when a beat is abandoned at its
   deadline, and the engine's own PING measurement arrives privately as
   `seat_lag`. `serverNow()` adds the larger one-way estimate (bounded at 8 s),
   which only ever moves the ring toward less time, never more.

3. **Background reads competed with his action.** While he sat at the table his
   phone logged the account profile read, the seated appearance read and the
   table settings read timing out. Those requests shared the thin link with his
   action at the moment it mattered.
   Fix: `lib/actionLane.ts`. While a table has the viewer's own decision up,
   the account and seated-appearance reads wait (bounded at 20 s) until it ends.
   The action, pre-action and heartbeat never wait.

4. **A dead send waited before its re-send, and every send gave up at 4 s.**
   An undelivered action waited 400 ms before its first re-send, and each send
   was abandoned at a fixed 4 seconds, so on his 6 to 14 second round trips
   every send was abandoned while still in flight ("Your Action Could Not Be
   Confirmed").
   Fix: the first re-send goes at once; each send waits half again the typical
   recent round trip (4 to 9 seconds), still inside the 10 second delivery
   budget and always under the same idempotency key.

5. **Nothing told him.** No warning of a slow link, no warning before a sit-out.
   Fix: through the toast layer (Title Case, no em dash), a Slow Connection
   warning when frames run late (median frame lateness or the measured one-way
   delay at 1.5 s or more; once per episode, at most every two minutes) that
   names the pre-action buttons, and an Are You Still Here warning on the first
   timeout, the last turn before the engine sits the player out. The existing
   sitting-out bar's Resume Play / I'm Back button is unchanged.

6. **His hand history drew the engine's folds as his own.** Rows the engine
   made (`origin: 'forced'` fold or check) now carry a plain-English note:
   Clock Ran Out, Sitting Out, Disconnected, "Clock Ran Out, Action Arrived N
   Seconds Late", or Acted By The Table for older hands without a
   reason. Shown on the hand detail rows and in the exported text.

## Tests

- `tests/a-players-own-decision-comes-first.law.test.ts` (law, registered)
- `tests/engine-event-ordering.test.ts`: own turn cut at one second; another
  seat's turn is not
- `tests/unit/serverClockFrameLag.test.ts`: frame lateness, constant-delay
  correction by round trip and by `seat_lag`, bounds and staleness
- `tests/unit/actionLane.test.ts`, `tests/unit/tablePresenceNotices.test.ts`,
  `tests/unit/autoActionNote.test.ts`
- `tests/an-action-that-did-not-arrive-is-sent-again.test.ts`: a slow link's
  second send waits for it; the give-up case now pins one key and the budget
  rather than exactly three sends (the second send now waits longer)
