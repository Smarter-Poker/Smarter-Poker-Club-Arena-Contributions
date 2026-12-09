# Anonymous tables: the last account ids on the public channel and in table voice (review E2)

Date: 2026-12-08 (Chicago; work done 2026-12-09 UTC). Branch `security/e2-anonymous-engine-gaps-2026-12-09`.

E1 (#12992) aliased other seats in every frame the engine sends through
`TableStateHub`. W3C-A/B (#12971, #13006) made table voice a private channel
and gave the public `table:<id>` channel random presence keys. Three senders
still named accounts at an anonymous table (`tables.is_anonymous`).

## Causes

1. **Time bank.** `services/timeBankBroadcast.ts` sends `time_bank_activated`
   straight onto the public `table:<id>` Realtime channel, outside the hub and
   its alias book. All three engine callers (manual and automatic activation in
   `ServerTableEngineTurns`, the continuation path in `ServerTableEngineBase`)
   put the acting player's account id in `player_id`. Anyone subscribed to the
   topic learned which account held which seat.
2. **Horse gestures.** `services/HorseTableGestures.ts` `broadcastChat` sent a
   horse's throw or reaction with `sender: <horse account id>` at every table.
   A person's browser at an anonymous table already sends `sender: 'anonymous'`
   (`RoomService.wireSender`). Horses are players (CLAUDE.md 10.5), so this was
   also an identical-treatment defect: the wire told watchers which seats were
   horses.
3. **Table voice.** `VoiceSignalService` keyed presence, `from`/`to` and the
   offer tie-break on the account id, so each seated player in the voice room
   received every other seated player's account id.

## Fix

- `server/src/engine/presentation/publicChannelIdentity.ts` is the one place
  the engine decides what a public-channel frame may say about a seat:
  `tableMayHideIdentity` (anonymous, or no table row: hide),
  `publicChannelSender` (the browser's rule, same `anonymous` literal) and
  `timeBankActivationForPublicChannel`.
- Time bank: every caller goes through
  `ServerTableEngineBase.timeBankActivationForPublicChannel`. At an anonymous
  table `player_id` is the seat's per-table alias (`TableStateHub.publicAliasOf`,
  the same alias every other viewer sees in the hub's frames), plus `seat` and
  `anonymous: true`; with no alias the id is dropped. An ordinary table's payload
  is unchanged: there every seat's account id is already in the state each
  viewer receives, beside the player's name, so removing it from this one event
  would protect nothing.
- Client: `TableWebSocket` forwards `seat`/`anonymous`; `TablePage` recognises
  the hero's own activation by seat when the payload is anonymous (the hub path
  still restores the viewer's own id); the chat line names the seat.
- Gestures: `TalkTable.hidesIdentity` is read from the table row in
  `talkTableFrom`; `throwItem`/`sendReaction`/`broadcastChat` take it and send
  `publicChannelSender(horseId, hidesIdentity)`. The charge
  (`fn_horse_use_throwable`) and hit record still bind the horse server side,
  exactly as a person's RPCs bind the caller.
- Voice: each `TableVoiceSession` mints `voiceKey = randomPresenceKey('voice')`;
  presence key, `from`, `to` and the tie-break use it, and the presence entry
  carries only `{ seat, joinedAt }`. The session exposes `speakingSeats` and
  its own `seat`; `TablePage` maps a speaking seat to the id its felt shows in
  that chair, so the speaking bubble now also lands on the right chair at an
  anonymous table (before, a real id never matched an aliased chair).

## Verified

- New restricted-case tests fail on `origin/main` code and pass after:
  `server/src/engine/aTimeBankOnThePublicChannelNamesNoAccount.test.ts`
  (manual and automatic, 2 failed before), the "a gesture at an anonymous table
  names no account" cases in `HorseTableGestures.test.ts` (2 failed before),
  the "the voice room never carries an account id" cases in
  `tests/unit/tableVoice.test.tsx` (2 failed before).
- Legitimate flows: ordinary-table time bank payload unchanged (new test and
  the existing `timeBankBroadcast.test.ts`), gestures at a named table still
  send the horse's id, voice offer/answer/drop tests pass with voice keys.
- 196 server test files touching the time bank, table talk, gestures or the
  hub: 4459 passed. Server and client type-checks clean. Determinism check PASS.

## Left

- `table_chat` rows (read by everyone at the table under
  `table_chat_read_follows_its_table`) carry the author's `user_id`, including
  at an anonymous table. That is a database read rule, not an engine frame; it
  needs an aliasing read path like `hand_history_for_viewer`. Not fixed here.
- A voice peer announces its own seat; a modified client could claim another
  seat, which only misplaces a speaking bubble. The room is still limited to
  seated players by `fn_ca_realtime_voice_member`.
