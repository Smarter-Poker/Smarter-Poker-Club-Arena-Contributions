# One free time bank per tournament level (2026-12-06)

Dan, 2026-12-06 19:59 Chicago: "SURE GIVE EACH PLAYER ONE TIME BANK PER LEVEL,
(THEY DO NOT CARRY OVER)". Follows the CoachTim68 audit (players with no banks
left were folded on a slow phone).

## What a player gets

- At every tournament table, each player has one free 20 second time bank for
  the current blind level, on top of their own (session, VIP or bought) banks.
- It is spent first and costs them nothing: no seconds leave their own pool and
  no `fn_consume_time_bank` debit is sent, Lifetime VIP included.
- It works with an empty pool, auto or manual (armed early), and still counts
  toward the two-per-street cap.
- It does not carry over: when the level changes, an unused one is replaced by
  the new level's one, never added to it.
- Horses get it exactly as humans do (CLAUDE.md 10.5). Cash tables have no
  level and get none.

## How

- `TimeBankEngine` carries `levelBank { level, available }` per bank;
  `applyLevelBank(table, tournament, level, players)` sets it, and a
  process-wide ledger keyed tournament+player stops a moved or re-seated
  player collecting a second one on the same level.
- `getUsesRemaining` (what the felt and timeout notices show) includes it;
  `getPaidUsesRemaining` (what the hand commit saves to the seat) does not, so
  a save and reload can never turn it into an owned bank.
- `tournamentLevelRegistry` is fed by the tournament manager at all three
  places it sets `currentLevel`; the table engine applies the level bank as
  each hand is dealt (normal and original-hand paths).

## Known limit

The ledger is process memory. An engine restart (the three-hourly cutover)
forgets that a player spent the current level's bank, so at most one extra can
be handed back on the level running across a cutover. It can never carry one
from one level to the next.

Pinned by `server/src/engine/aFreeTimeBankEachLevel.law.test.ts`.
