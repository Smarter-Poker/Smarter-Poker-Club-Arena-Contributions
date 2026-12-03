# Player notes, core round two (2026-12-02)

Three follow-ups to `2026-12-02-notes-reliability-and-marker.md`.

## 1. The note feed rejoins at once after a lost channel

**Before.** When the feed's realtime channel reported CHANNEL_ERROR, TIMED_OUT or
CLOSED, `usePlayerNoteMarkers` did nothing itself. The replacement channel was
made only when the MasterBus channel health monitor next looked, and it looks
every 30 seconds (`src/core/MasterBus.ts`, `startChannelHealthMonitor`). A note
written on another device could therefore be missing from the seat for up to
half a minute after a blip.

**Now.** On a failure status the feed asks the shared resubscribe scheduler
(`createResubscribeScheduler` in `src/lib/realtimeDegradationPolicy.ts`, the one
the factory already runs through) for a rejoin straight away. The scheduler's
own rule decides the timing: at once after the first failure, then 1 s, 2 s,
4 s and so on, capped at 30 s, with jitter. Nothing new was built: there is no
timer in the hook, and the monitor and its registered factory are unchanged and
remain the backstop.

Details that matter:

- The request leaves the SDK's callback stack first (`queueMicrotask`) and
  stands down if the feed has closed or a newer attempt has started. A CLOSED
  can be delivered from inside the monitor's own eviction, which then calls the
  factory itself; a rejoin started in the middle of that would have its fresh
  channel dropped from the MasterBus registry.
- The scheduler holds one pending run, so the monitor and the owner asking
  together still bind one channel.
- A hidden tab does not rejoin on its own. The monitor skips hidden tabs
  because the OS throttles their sockets, and the prompt path follows it; the
  monitor recovers the channel once the tab is visible.
- One re-read of the noted set after a successful rejoin, as before. Failed
  attempts read nothing.

**Why this is safe to do from the callback's turn.** `subscribeRealtime` retires
a failed binding with `channel.unsubscribe()` before it tells the owner. In
realtime-js 2.90.1 that call sets the state to `leaving` first, so its own
`_canPush()` is false and the leave is acknowledged locally in the same turn:
the channel is closed and off the client's list before the owner hears of the
failure. A fresh channel on the same topic is therefore a new object, not the
retired one handed back.

**Not changed.** `useMasterBusChannel` and `useMasterBusBroadcastChannel` still
wait for the monitor (the broadcast owner also retries on sign-in, token
refresh and `online`). They serve many pages and were outside this assignment.

Tests: `tests/unit/usePlayerNoteMarkers.test.tsx`, block "recovery timing"
(immediate first rejoin, the backoff steps and cap, one rejoin per failure, the
monitor absorbed, hidden tab, closed feed). The law
`tests/the-post-it-marks-a-noted-opponent.law.test.ts` pins the call and its
hidden-tab guard.

## 2. The anonymous table gating is now a rendered test

`tests/unit/anonymousTableOffersNoNote.test.tsx` renders the real
`TableModalsLayer` with the real `ThrowableSelector` inside it, with
`seatNotesHidden` true and false. Hidden: the menu opens with its throwables and
shows no Add Note or Edit Note door, no colour tag row, no note text and no
first-use hint, and the notes dialog receives no seat target. Not hidden: all of
those appear and the dialog carries the tapped seat. `PlayerNotesDialog` and the
data services are stand-ins; the dialog stand-in records the target it is given.

**A defect the test found, fixed here.** At an anonymous table the layer still
passed `hasNote` for the tapped seat to the menu. The menu shows nothing without
a note door, but it reads the note's text whenever it is told a note exists, so
a noted opponent behind an anonymous seat caused a private note read that was
never displayed. `TableModalsLayer` now passes `hasNote` only when there is a
note target. The law's pin on that prop moved with it.

## 3. A failed one-tap colour tag is recorded

A failed tag showed a toast and nothing else: a law keeps `reportError` out of
`ThrowableSelector.tsx`. The writer, `src/services/playerNoteQuickTag.ts`, now
calls the in-house `reportError` once before rethrowing, as
`playerNoteQuickTag.read`, `.insert`, `.update` or `.delete`. A refused argument
(unknown colour, tagging yourself) is a caller mistake and is not reported as a
database failure. No telemetry dependency was added. Two source pins in the law
moved to the reported form with the same intent (a failed read still throws;
subscribers are told only after a checked write).
