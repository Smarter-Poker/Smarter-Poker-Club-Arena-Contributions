# Horses Play Any Limit Game

2026-11-29, HORSE DECISIONS lane.

## The Ruling

Dan, 3:07 PM Chicago, November 29, 2026, verbatim:

> 5/10 IS LIMIT NOT NO LIMIT, THE STAKES BUY INS ARE LOWER TO WHAT 20 BIGS I THINK? HORSES ARE ALLOWED TO PLAY ANY LIMIT GAME, REGUARDLESS OF THE '1/2 LIMIT' LAW. THAT SHOULD NEVER APPLY TO LIMIT GAMES

## What Was Seen Live

Two cash games on Midway Union were created on November 3 and never dealt a hand: Fixed Limit Holdem 5/10 Classic and a 5/10 fixed-limit game (the hi-lo one). Both tables are set to blinds 5/10, a minimum buy-in of 500 chips (50 big blinds) and no maximum. The 2/5 fixed-limit games on the same floor do deal. The drain's notes of November 27 and 28 recorded both 5/10 games as owed a start that no Horse could make.

## Why They Never Dealt

Nothing refused these games for being limit games, and nothing in the database refused them. Every Horse was refused for money, because the fleet priced a 5/10 limit game exactly as it prices a 5/10 no-limit game. Four money gates stood between a Horse and a seat, all counted in no-limit stacks:

1. The temperament bar (`HorseFleetManager` candidate filter, `canSit` on `referenceBuyIn`). The reference buy-in was floored at 100 big blinds, 1,000 chips, so a Horse needed 12,000, 25,000 or 40,000 chips by temperament. Refusal: `seat_refused_underrolled`.
2. The entry size (`HorseFleetManager.computeHorseBuyIn`). Every Horse buys the table maximum, and a table with no maximum fell back to the no-limit default of 200 big blinds, 2,000 chips. That purchase must fit inside the Horse's share of its roll (3, 5 or 10 percent), which asks for 66,667, 40,000 or 20,000 chips. Refusal: a zero buy-in. This was the strictest gate of the four.
3. The licence (`StableHand.isLicensed`, asked by `evaluateSit` through `HorseSitVerdict`): 20 buy-ins of 100 big blinds, 20,000 chips. Refusal: `brm`.
4. The stake tag and the merit band, for a Horse that is not on the cash roster's bankroll-only path: both are drawn in no-limit terms and would have read the table as a 5/10 no-limit game.

Measured on November 29 with read-only counts: of the Horses on the cash roster, one in the JAQK wallet and none in the Deep Stack Society wallet cleared all of those. An empty table needs two.

A fifth rule did not block these two games but was wrong in the same way: the limit planner (`StableHand.planLimitGames`) put every limit table above 1/2 on its close list, "the same ceiling as the exotics", from a September 4 reading. It only ever sees the fleet's own tables, never a must-move game's, so it did not touch these two.

## What Changed

1. The 1/2 ceiling never applies to a limit game. `planLimitGames` closes no limit table for its blinds. Its count cap (two per variant) and its floor (one) are unchanged. The floor plan no longer raises the "above 1/2" alert for a limit table. The ceiling is exactly as it was for the non-limit exotic variants. The September 4 comment in `StableHand.ts` now records the November 29 ruling beside it.
2. A limit game is counted in its own buy-in. For a fixed-limit cash table with a configured minimum, that minimum is the buy-in unit (`limitBuyInUnit` in `HorseBehavior.ts`): 500 chips at these two tables. The licence is 20 of them (10,000 chips) and the temperament bar is 12, 25 or 40 of them (6,000, 12,500 or 20,000 chips). The multipliers did not change. A limit table with no configured minimum keeps the 100 big blind unit.
3. A Horse brings the limit buy-in. Where a limit table sets no maximum, the Horse sits with the unit, 500 chips here, instead of 200 big blinds. Reloads and top-ups at that table use the same amount. A limit table that does set a maximum keeps the October 26 order (the table maximum).
4. At a limit table the stake tag and the merit band do not refuse the seat; the bankroll decides, as it already does at the Diamond Arena. The variant tag still decides which Horses play limit games.

Nothing here closes a game, changes a table's settings, creates chips, moves chips between wallets or raises a balance. There is no migration and no database function change.

## What Is Untouched

- No-limit and pot-limit games: `limitBuyInUnit` answers null for them and every function then returns what it returned before.
- 1/2 tables of every kind: the October 31 order (legal maximum at 1/2) names a stake and still owns it.
- Tournaments, Sit & Go and Spins: a row with a tournament id never has a limit unit, and none of the changed functions is on a tournament path.

## Supply Under The New Bar

Read-only counts, 3:20 PM Chicago, November 29. Horses on the cash roster, not tournament-only, holding the licence and their own temperament bar for a 500 chip buy-in:

| Wallet             | Qualify | Standard | Gambler | Careful | Also tagged for limit games |
| ------------------ | ------- | -------- | ------- | ------- | --------------------------- |
| JAQK               | 38      | 23       | 15      | 0       | 38                          |
| Deep Stack Society | 29      | 17       | 12      | 0       | 27                          |

The two games use the same blinds and the same minimum, so the numbers are the same for each. Sleep schedules, days off and seats already held are not counted.

## Tests

- New law `server/src/services/horsesPlayAnyLimitGame.law.test.ts` (registry file `docs/laws.d/server-src-services-horsesPlayAnyLimitGame.md`): the planner, the floor plan, the unit, the licence, the temperament bar, the entry size from the fleet's own sizing function, the seat verdict, the reload, and the untouched games.
- `server/src/services/StableHand.test.ts`: the test that pinned "applies the 1/2 ceiling to limit games too" now pins the opposite, with the ruling quoted.

## A Number To Know

The licence is 10,000 chips, and a standard Horse (six in ten) needs 12,500 because its own bar is 25 buy-ins. A standard Horse holding exactly 10,000 is still refused by its temperament bar. A gambler holding 10,000 sits.
