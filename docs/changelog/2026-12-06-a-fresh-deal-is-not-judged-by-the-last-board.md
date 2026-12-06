# A fresh deal is not judged by the last hand's board (2026-12-06)

## What a player saw

Coachtim68, playing the Satellite Into Sunday Funday Mini Main Event on an older
Android phone, logged "hole-card push refused: collides-with-board" six times in
fifty minutes (hands 62127072, 62129718, 62130378, 62130550, 62131243,
62131835). On those hands his own cards were refused and he could sit with no
cards showing while his clock ran. Across all players: 14 refusals, 5 players,
in the 7 days to 2026-12-06, every one with the row's hand equal to the live hand.

## Why it broke

The client asks one function (`heroHoleCardsAreForThisHand`) whether a holding
is for this hand. Its last check is physical: a hole card cannot also be on the
board. But the two numbers it compared came from different clocks:

- the live hand is `heroHandRef`, which HAND_STARTED moves forward at once;
- the board is read from `tableStateRef`, which only catches up after React
  commits the new hand (and a phone running seconds behind stays in that gap
  for seconds).

So the new hand's cards were compared with the previous hand's five-card board.
Proof from the data: hand 62131835 dealt him 8c 3c; the previous hand's river
was Qd 3s 8c 8s 5h (8c shared); his own hand's board 4c 7c 2h 6s 5s shared
nothing. The 2026-09-09 fix covered only rowHand > liveHand; this was
rowHand == liveHand with an older board. The recovery poll read the same stale
board and refused the same row again, so the hero stayed blind until the commit.

## The fix

`boardCanJudgeHolding(holdingHand, boardHand)` in `src/lib/tableCardDisplay.ts`:
a board from an older hand never judges a newer holding; an unknown hand on
either side keeps the board as evidence. The realtime push door passes the
board's own hand number, and the recovery poll and the post-commit net ask the
same question. A real same-hand collision is still refused.

## Pinned by

`tests/a-fresh-deal-is-not-judged-by-the-last-board.law.test.ts` (the exact
reported case, the still-refused real collision, unknown-hand behaviour, and a
source pin on all three call sites).
