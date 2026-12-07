# 2026-12-06: a slow phone is never folded early

## What happened

Coachtim68 played the Satellite Into Sunday Funday Mini Main Event on an older
Android phone whose screen ran 3 to 7 seconds behind the engine. After the
13:00 CT break, the engine acted for him on 25 of his 54 decisions. In hand
62128648 he held pocket kings and raised preflop. Then:

| Time (CT)    | What the engine did                                                                        |
| ------------ | ------------------------------------------------------------------------------------------ |
| 13:10:17.776 | Flop: his clock ran out and it checked for him (strike 1)                                  |
| 13:10:25     | His all-in arrived 7.5 s late. Refused as STALE_ACTION, and nothing remembered it          |
| 13:10:36.107 | Turn: his clock ran out and it checked for him (strike 2). The two-strike rule sat him out |
| 13:10:38.645 | Facing a 1,799 bet, he was folded on the 1.25 s sit-out beat                               |
| to 13:17:11  | Eleven more hands were auto-folded at the beat while his phone was still connected         |

## Why it broke

1. **A refused tap counted for nothing.** Only an action the engine accepted
   cleared the timeout streak (`recordPlayerActed`). His late all-in proved he
   was at the table, but the `STALE_ACTION` branch of `handlePlayerAction`
   returned before anything recorded it.
2. **The clock ignored his lag.** The turn clock started on the server. His
   phone showed it seconds late and his tap travelled back seconds late, so a
   15 s clock gave him about 8 s. Nothing measured that delay.
3. **A server-made action did not say why.** Each of those 25 rows read only
   `origin: "forced"`, the same word a blind post carries. The player could
   not tell whether his clock ran out, he was sitting out or his connection had
   dropped, and the audit had to reconstruct it from timestamps.
4. **Found in the same audit: a disconnect could shorten a decision.** The
   absolute reconnect allowance (`reconnectDeadlineMs`) survives a reconnect
   by design (2026-09-09). So a phone that blinked early in a hand still
   carried a nearly spent allowance. A second blink on a later decision got
   only the 1.25 s floor, even when the seat was facing a bet.

The parent audit first suspected a missed clock being counted twice, because
tables show `max_consecutive_timeouts = 3`. There was no double count.
`DisconnectEngine.configure` ignores table settings under an owner directive,
and the platform limit is two strikes (`DEFAULT_CONFIG`, pinned by
`headsUpIntegrityRulings.law.test.ts`). The `tables.max_consecutive_timeouts`
column, which reads 3, is not what the engine enforces. That limit is
unchanged here.

## The fixes

- **A late tap is proof of a person.** A refused action from a seated player,
  or from a player the engine has just acted for, now calls
  `DisconnectEngine.recordPresenceProof`. That clears the streak, the
  away-blind budget and the reconnect allowance. The action itself is still
  never applied.
- **The lag is given back as time.** `EngineWebSocketServer` remembers the
  server-clock `ts` of each PING. A PONG that echoes that exact `ts` is a
  round trip timed by the server alone, and it goes to the table engine as
  `onLatency` and `recordSeatLatency`. In `server/src/engine/seatLatency.ts`
  the estimate is the median of the last three samples, halved. Under 300 ms
  counts as 0, the cap is 5 s, and samples go stale after 120 s.
  `handleTurnChange` adds that one-way lag to the published clock and twice it
  to the enforcement grace. The grace counts twice because the slow-phone
  harness showed one lag was not enough: a phone that learns its clock from
  one-way samples draws its ring up to one lag late, and the tap then travels
  back one lag. Both refused-action restore paths keep the same grace and
  never grant a fresh one. Horses have no socket and so no samples, which
  gives them exactly what a human on a perfect connection gets. Each new
  estimate is also sent privately to that player as a `seat_lag` event with
  `one_way_lag_ms`. A browser can only learn a lower bound of its own lag, so
  the table client takes the larger of its own estimate and this one to draw
  the true remaining time.
- **Every server-made action says why.** `autoReason` (`timeout`,
  `disconnected`, `sat_out` or `recovery`) is written on the `PLAYER_ACTION`
  event and the persisted hand-history row of every forced fold or check. A
  tap refused after the engine acted is answered with
  `hint: { lateByMs, autoReason }`, plus a private `late_action_refused` event
  to that player.
- **A disconnect can lengthen a turn, never shorten it.** `onPlayerTurn` now
  receives the instant a present seat's clock plus grace would end. A missing
  seat is never acted for before then.

## Tests

- `server/src/engine/aSlowPhoneIsNeverFoldedEarly.law.test.ts`
- `server/src/engine/aSlowConnectionGetsItsLagBackAsTime.law.test.ts`
- `server/src/engine/aServerMadeActionSaysWhy.law.test.ts`
- `server/src/transport/aPongMeasuresTheSeatsLag.test.ts`

## Delivery

This is engine code. It activates at the next scheduled three-hourly cutover
after merge.
