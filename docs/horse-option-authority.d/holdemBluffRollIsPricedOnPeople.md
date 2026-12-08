# holdemBluffRollIsPricedOnPeople: Authority For The Live Switch

**State: OFF (ships dark).** **Evidence NOT MET for NLH.** Graded once on one build (engine commit e7db0649ebae; bars written and hashed before the build, sha256 437b2bc2a95877aa00d112929088e552046dfe4dfb166589b930275b4d5dbe4a, lane record `plo-lead7-01TLQer8/l14-hbr2/BARS.md`). It fails V4 (the heads-up turn open rate moves further above people's: 0.591 -> 0.612 against 0.393 +/- 0.027), V7 (heads-up turn bets a day 27.71 -> 28.67, SE 0.73) and V9b (on the flop, where people's fold pays a 0.33-pot bet, it makes 0.71 pure bluffs a day against people, under the bar's 1). V6 (audited replay) is NOT EVALUABLE: no NLH audited set exists; it is never a pass. Before any ON, a watch-only read against people on bars written beforehand is the substitute for V6 (the route of the hold'em river margin option). Caveat: the realised cells, the harness cards (people 3 seats +1.63 +/- 1.74, where v1 read -6.11) and the cost law (0.96 / 1.02, where v1 read 3.20 / 3.37) pass.

Built 2026-12-03 by PLO-OWNER lead-14 worker VALUE-RANDVAL (session 013U37bY); lane record `plo-lead7-01TLQer8/l14-hbr2/BUILD.md` (fit, bars, grade). v2 of holdemBluffRollIsPriced (lead-13, graded once, NOT MET, never shipped). Owner order: a Horse's decision comes from the math, never a roll; the stats are used against people, not Horses.

## What It Does

NLH cash (table and Lightning), one board, two cards, no limit, heads-up, nothing to call. At the generic c-bet roll of `HorseLogic.decidePostflop` on the flop, and at the heads-up pure-bluff roll (equity < 0.3) on every street, the roll is not drawn (`HorseHoldemBluffRollOnPeople.ts`). For each candidate size B in 0.33, 0.5, 0.75 of the pot P his fold f is people's measured fold to a heads-up first wager of that street, line and size (flop: `HorseHoldemPeopleFlopFoldTables.json`; turn: `HorseHoldemPeopleTurnFold`; river: `HorseHoldemPeopleRiverFold`), scaled by his own record. With e the site's own equity, the lower bound of the bet's gain over the check is G = f P + max(0, e - f)(P + 2B) - (1 - f) B - e P. The size with the largest G - se*f (P + B) is bet when that is above zero; otherwise the pure-bluff site checks, and the c-bet site skips its roll (the code below it goes on as when the roll fails). Receipts: `holdem_bluff_roll_people*<cbet|purebluff>\_<bet|check>`; per-hand acted receipts `holdem_bluff_roll_people_bet`/`\_check`.

## Prior anchor

- Baseline: equilibrium, his fold at the bettor's break-even B / (P + B) (the multiplier 1 every people cell is shrunk to); the roll it replaces is the arm it is graded against, never a prior.
- Population weight: PEOPLE's answers only (no Horse answer enters the flop, turn or river fold tables), each line-and-size cell shrunk to its size cell and the size cell to the anchor by the measured between-player prior strength (flop k 25.6); the Horse population is never a prior.
- Own record: his record scales people's cell (his decayed fold-to-bet record on the flop; his lifetime first-answer record by size on the turn and river, else his decayed record), shrunk by the same k, so it dominates once it has a real sample.
- No unshown cards: every table is built from public actions; the only cards read are the deciding Horse's own (through the site's equity).

## What Was Measured (bars V1 to V10, `l14-hbr2/BARS.md`; lane plo-lead7-01TLQer8/l14-hbr2: replay out/hg2-people.jsonl, grade out/grade-h2.txt and the V9 script)

People's flop fold (fit Oct 1 - Nov 22 00:00Z, 1,056 answers): to a continuation bet under 40% of the pot 0.353 (n 465, 1.62 x equilibrium), 40-70% 0.428 (292), 70-110% 0.582 (110); after a limped preflop 0.380 (163); to a lead into the raiser 0.542 (24).

| bar                                                | NLH                                                                                                                                      |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| V1 flag-off, 28,000 deals                          | 0 differences (origin/main 90156cd6a251 vs 68658b7a32de, set full): PASS                                                                 |
| V2 cost law (ratio, limit 3)                       | 0.96 off / 1.02 on: PASS                                                                                                                 |
| V3 behaviour law + mutations                       | PASS (c-bet and pure-bluff sites each sent back to the roll fail the law)                                                                |
| V4 rate band vs people                             | FAIL (turn open 0.591 -> 0.612 vs 0.393 +/- 0.027; flop open 0.584 -> 0.545 toward 0.234; river and facing cells unmoved)                |
| V5 harness (4,000 deals x 2 seeds, ON minus no-op) | people heads-up -0.82 +/- 1.94 PASS; people 3 seats +1.63 +/- 1.74 PASS; value-only +1.44 +/- 2.41 PASS; no-ops 0/0                      |
| V6 audited replay                                  | NOT EVALUABLE (no NLH audited set)                                                                                                       |
| V7 river follow-through                            | river barrel share 0.719 -> 0.719 PASS; heads-up turn bets/day 27.71 -> 28.67 (SE 0.73) FAIL                                             |
| V8 realised cells (>= live - 1 SE)                 | c-bet +3.20 +/- 1.40 -> +4.50 PASS; pure bluff +0.46 +/- 1.12 -> -0.48 PASS; semi-bluff (untouched) +1.50 -> +1.86                       |
| V9 under-bluff                                     | (a) rate floor PASS; (b) flop: people's fold pays a 0.33-pot bet (0.353 +/- 0.022 vs 0.248), 0.71 pure bluffs a day against people: FAIL |
| V10 receipts, census, docs                         | per-hand receipt law, census law, root-cause law, prior-anchor law: PASS                                                                 |

Receipts a day with people (replay): flop c-bet bet 1.38 / check 13.1; pure bluff flop 1.81 / 8.52, turn 4.24 / 6.33, river 1.62 / 1.81.

## Replay

- Replay: NOT RUN (no NLH audited decision set exists for the scorer; bar V6 is not evaluable, never a pass; a watch-only read against people on bars written beforehand is the substitute before any ON)

## Root cause

`docs/horse-root-causes.d/holdem-bluff-roll-is-priced-on-people.md`.
