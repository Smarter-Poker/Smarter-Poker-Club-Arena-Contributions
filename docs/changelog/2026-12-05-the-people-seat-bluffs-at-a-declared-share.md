# The People Seat Bluffs At A Declared Share

Date: 2026-12-05. Lane: Horse Decisions. Offline grading code, a data file, one read-only query, tests and docs. No engine decision changes; no option is switched. `probe people nlh` is unchanged.

## What Was Missing

The grading harness's people seat (`probe people nlh`, #12513) plays people's measured frequencies as strength thresholds: every bet it makes is one of its strongest hands. It never bluffs. That limit was declared on 2026-12-01.

On 2026-12-05 the limit decided a grade. A Horse that checks a strong hand is paid when the opponent then bets a worse hand. Against a seat that only bets its best hands, a check is never worth it, so the priced slowplay (`horseSlowplayIsPriced`) chose "check" 0 times in 124 heads-up priced spots, for main and for the closed rebuild alike. The harness could not tell the two versions apart and could neither reward nor punish multi-street slowplay pricing.

## Why

On 2026-12-01 only frequencies were measured: how often people fold, call, raise and bet. Which hands they do it with needs cards, and the lane's rule is that nobody's folded cards are read. So the seat sorted its hands by strength, and the bluff share was left at zero rather than guessed.

Cards that were shown at showdown can be read. They bound the bluff share from both sides: the share among shown wagers is a floor-leaning figure (bluffs that got a fold are never seen), and assuming every unseen wager was a bluff gives a ceiling.

## What Changed

- `scripts/sql/people-holdem-bluff-shares.sql`: the read-only statement. Hold'em cash, people only, 2026-10-19 to 2026-12-05, 16,015 hands, 100 people. It reads `hand_history.hole_cards` (cards shown at showdown) and nothing else for cards.
- `server/src/benchmark/PeopleHoldemBluffShares.v2.ts`: the pinned counts and the LOW and HIGH bound for nine cells (flop, turn, river; bet after a check, bet first to act, raise), with the hashes of the definition, the statement and its output. Version 1 is untouched and still answers every frequency and size.
- `server/src/benchmark/PeopleHoldemOpponent.ts`: an optional bluff variant. With wager share `r` and bluff share `b`, the seat wagers its strongest `r * (1 - b)` and its weakest `r * b` holdings of the cell. The share of folds and of wagers in every cell stays the measured one. Which hands bluff comes from the running rank the seat already keeps: no new draw. A raised bluff is one of the weakest holdings of the facing-a-raise cell, so that cell's measured fold share folds it first.
- `server/scripts/horse-grade.ts`: `probe people-bluff-low nlh` and `probe people-bluff-high nlh`. Both refuse any game but Hold'em.
- `docs/HORSE-GRADE-PEOPLE-OPPONENT.md`: the definition, the table, the bias argument with its arithmetic, and how to read a grade against the two variants.

## The Measured Bounds

A bluff, fixed in writing before any count was read: the two hole cards add no pair or better to what the board shows at the time of the wager.

| Cell                     | Wagers | Shown | People Shown | Bluffs | LOW   | HIGH  |
| ------------------------ | ------ | ----- | ------------ | ------ | ----- | ----- |
| flop, bet after a check  | 685    | 149   | 35           | 31     | 0.198 | 0.833 |
| flop, bet first to act   | 304    | 95    | 38           | 25     | 0.262 | 0.771 |
| flop, raise              | 180    | 72    | 31           | 16     | 0.222 | 0.689 |
| turn, bet after a check  | 386    | 108   | 33           | 17     | 0.157 | 0.775 |
| turn, bet first to act   | 398    | 166   | 47           | 37     | 0.223 | 0.704 |
| turn, raise              | 113    | 53    | 23           | 11     | 0.200 | 0.628 |
| river, bet after a check | 236    | 102   | 36           | 26     | 0.255 | 0.712 |
| river, bet first to act  | 351    | 148   | 44           | 36     | 0.243 | 0.703 |
| river, raise             | 63     | 46    | 23           | 2      | 0.043 | 0.313 |

LOW is the smaller of the shown share with everyone and with the most-shown person removed. HIGH is the larger of the two ceilings. The truth lies between; HIGH is a ceiling, not an estimate.

The first run of the statement was void: it read shown hole cards as text while they are stored as objects, so every hand parsed as a pair. The statement's sanity column now fails any card that does not parse. The void run and its statement are kept beside the evidence.

## `people` Is Unchanged

Two stored cells of today's grade (`people`, heads-up seed 42 and 6-max seed 7, option ON, 6,000 deals) were re-run on this branch and on untouched main at the same commit. All three agree in every field but the run time: +5.17 ± 2.45 with 43 divergent deals, and +7.58 ± 4.97 with 79.

## Tests

`server/src/benchmark/PeopleHoldemOpponentBluff.test.ts`, 13 tests. With the two edited files put back to main's, 9 of them fail (the other 4 read only the new data file):

- the pinned bounds equal the arithmetic of the pinned counts, each cell on at least 30 shown wagers;
- with no bluff share the choice rule is version 1's, comparison for comparison;
- over a fine grid of ranks the wager share and the fold share are the cell's own for every bluff share, and the bluffs are the weakest holdings of all;
- a seat whose only wager left is an all-in that merely calls folds its weakest holdings instead of calling off;
- for each variant, over 3,000 heads-up and 1,200 six-handed deals: the played fold and wager shares match the measured ones in every cell played at least 150 times, the played bluff share of the wagers matches the declared one, no action is illegal, and the seat folds the measured share when raised;
- each variant is the same hand for hand on one seed and is not `people`; `people` never bluffs.

The existing `PeopleHoldemOpponent.test.ts` (8 tests) passes unchanged.

## First Grade With It

Pending: the Dec 5 first grade run stopped on a disk-full error during `b2` diagnostics; the variants are verified by `server/src/benchmark/PeopleHoldemOpponentBluff.test.ts` and ready to grade on a fresh run.

## Limits

- LOW and HIGH are far apart because only 22% of flop stabs and 43% of river bets are ever shown. Neither variant is "people".
- A bluff is sized like a value bet. Sizes by hand strength were not measured.
- The seat still does not slowplay: its checks hide no strong hand.
- Bet size and pot size do not move the bluff share; the cells are too thin to pin.
- One seat is scripted; the others are Horses.
