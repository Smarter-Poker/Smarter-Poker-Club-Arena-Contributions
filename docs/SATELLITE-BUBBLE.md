# Satellite Bubble

How a satellite's bubble, hand-for-hand and finish work in the engine and in
the Horses' tournament context. Owner rulings: Dan, 2026-12-08 (satellite
414b178c, "Satellite Into 25 Chip Bankroll Builder").

## The frozen award plan

When entry closes, `fn_materialize_satellite_entitlements_locked` writes
`tournament_satellite_entitlements`:

- one `seat_or_cash` row per seat, positions `1..seats`;
- at most one `cash` row for the left over, at position `seats + 1`;
- when the field is smaller than the seats the pool buys, the left over is
  folded into the last seat row (no separate left-over place);
- a pool smaller than one ticket has no seat: one `cash` row pays 1st.

`server/src/tournament/satelliteBubbleLine.ts` (`satelliteBubbleLines`) is the
one reader of that shape. It returns `seats`, `awardDepth`, `ticketValue`,
`leftOverPlace`, `leftOverValue`, `paidLine` (the last seat, or the single cash
place of a plan with no seat) and `handForHandLine`. An unreadable or
malformed plan returns `null` (UNKNOWN), never a guessed line.

## Rules

1. **The bubble is the last seat.** The left-over place is a small cash place,
   not a seat. Hand-for-hand, the Horses' `spotsPaid` / `inMoney` /
   `nearBubble` / `handForHandExpected` all use `paidLine`.
2. **A big left over is played hand for hand too.** When the left over is at
   least `SATELLITE_LEFT_OVER_HAND_FOR_HAND_SHARE` (25%) of one ticket,
   hand-for-hand starts at `leftOverPlace + 1` left instead of `seats + 1`.
   Example: 8c42f15e, 17 seats at 25, 10.50 left over (42%) to 18th:
   hand-for-hand from 19 left. 414b178c's 2 on 25 (8%) keeps the start at 20.
3. **Inside the left-over place the deal stays synchronized.** A satellite
   enters hand-for-hand anywhere in `(paidLine, handForHandLine + 1]`, so a
   hand that busts two players at once cannot skip the start, and nothing
   bursts the bubble until the seats are reached.
4. **Zero hands after the seats.** Inside the seats the stage never bursts or
   resumes (`if (isSatellite) break handForHandStage;`). The satellite finish
   (`checkSatelliteQualifierCompletion`) settles every seat with the qualifier
   boundary held.
5. **A restart inside the seats deals no hand.** `resumeLifecycle` resets
   `handForHandActive`, so hand-for-hand is not what holds the field after a
   cutover or adoption: `startManagedTableEngine` arms the satellite qualifier
   boundary synchronously for every cohort satellite table before its dealer
   can deal, and only the qualifier authority lifts it. A qualifying field is
   never lifted.
6. **"All N Seats Awarded".** `cleanupCommittedSatelliteQualifiers` broadcasts
   one `satellite_seats_awarded` event (`seats` = the receipt's
   `ticketAwardCount`, `targetId`, `leftOverPlace`, `leftOverValue`; no
   left-over place when the left over was folded into a seat) before
   `satellite_qualifiers`, once per manager. `TablePage` shows it in
   `TournamentAnnouncementOverlay` once per tournament ("All 19 Seats
   Awarded", "20th Place Receives The 2 Left Over"; never a currency sign).
   A single-winner satellite (one seat) finishes through the winner path and
   its champion celebration instead.

## 2026-12-08 engine lane: cause, fix, hardening, tests

Cause. PR #12993 moved the engine's hand-for-hand to the seat line, but
`TournamentBrainContext.deriveContext` still used the award depth (seats plus
the left-over place) as `spotsPaid`: at 20 left in 414b178c every Horse read
`inMoney` with a seat still to win and `nearBubble` was off exactly on the
bubble; `handForHandExpected` pointed at 21. The engine had no notion of a
left-over place worth protecting, a double bust past the start skipped
hand-for-hand, and nothing told the table that every seat was decided.

Fix. One reader of the frozen plan (`satelliteBubbleLines`) is shared by the
hand-for-hand stage and the Horses' context. The stage reads the plan rows
once per manager (cached in `satelliteBubble`, verified against the frozen
award depth), uses `paidLine` as the bubble and `handForHandLine` for the
start; the brain context uses the same lines for `spotsPaid` and
`handForHandExpected`, keeping the left-over place in `payoutPct` at its true
share. The finish broadcasts `satellite_seats_awarded`.

Hardening. A plan whose rows disagree with the frozen depth, or are not the
materializer shape, leaves the bubble untouched, reports once and retries
(no guessed line). The threshold is one named constant. The announcement is
guarded server side (once per manager) and client side (once per tournament).

Tests (each proven to fail on the old code and pass on the new, except the
restart law, which proves an existing guarantee and fails when the start
hold in `startManagedTableEngine` is removed):

- `server/src/tournament/aSatelliteBubbleIsTheLastSeat.test.ts` (runs the
  real stage verbatim): seat line, big left over (start one off the left-over
  place, synchronized inside it, no burst inside the seats, double-bust
  start), threshold at exactly 25%, malformed plans, one-seat satellite, field
  smaller than seats, pool smaller than one ticket, restart with hand-for-hand
  reset.
- `server/src/services/aSatelliteBubbleIsTheLastSeatForTheHorses.test.ts`:
  414b178c at 21/20/19 left, 8c42f15e at 20/19/18 left.
- `server/src/tournament/aSatelliteRestartInsideTheSeatsDealsNoHand.law.test.ts`
  (real `startManagedTableEngine` and `checkSatelliteQualifierCompletion`).
- `server/src/tournament/aSatelliteAnnouncesAllSeatsAwardedOnce.test.ts`
  (real `cleanupCommittedSatelliteQualifiers`).
- `tests/unit/satelliteSeatsAwardedAnnouncement.test.tsx` (overlay copy and
  TablePage wiring).
- Updated: `HorsePhase6Tournament.test.ts` (`spotsPaid` is the last seat),
  `LateRegistrationCapacity.guard.test.ts` (stage contract).

Method for future agents: after a set of fixes, check every consumer of the
changed value for the same defect (here every reader of the satellite award
depth: stage, brain context, Horse pressure, ICM), confirm each fix is at the
source, then for each one work out why it broke and add a test that fails the
build if it regresses.
