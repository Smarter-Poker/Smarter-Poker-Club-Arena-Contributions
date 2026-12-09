# plo6RiverBluffIsPricedOnPeopleFolds: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261208220801_horse_option_register_plo6_river_bluff_is_priced_on_people_f`; switchable `off / shadow / on_shadow / on`. **Evidence NOT MET for PLO6 cash: two pre-written bars failed (B4b calling-station probe, B6 sizes); every other bar passed (see "What Was Measured").** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully. This supersedes the 2026-11-19 "PLO6 never" notes (HorseOmahaOptionGameScope.ts header, HorsePlo45High.ts) for PLO6 work done under that order.

Built 2026-12-08 by PLO lead-16 worker plo6-bluff (session 01BNteGa). Lane record: `plo-lead16-01BNteGa/plo6-bluff/` (LOG.md; bars `BARS-BLUFF.md`, sha256 cf67e9e5b08b7df8741a93d51b7521229de28fc90af8bc2ab8fc9063574bc70e, written before the grade; results `out/gradeBluff.json`, `out/probes.log`, `out/foldcells-raw.json`).

## The Defect It Answers

Horses essentially never bluff the PLO6 river: 0.2% air in 806 called-and-shown heads-up Horse river bets (30 days), while people fold 64.8-70.0% to Horse river bets of a third of the pot or more (n 596, break-even 30-51%). The priced heads-up river bluff (`HorseOmahaRiverOpeningBet.ts`, live in PLO4/PLO5) stops at five hole cards in every input it reads (spot, exact card-removal bins, range and fold tables, the OPPONENT-HUD record reader); PLO6 kept only the unpriced river tables. Root cause: `docs/horse-root-causes.d/plo6-river-bluff-was-never-priced.md`.

## What It Does

PLO6 high cash (one board, no bomb pot, not a tournament), heads-up river, nothing to call, a final CHECK (he checked to the Horse, or the Horse is first to act): the check and every card-impact candidate amount (0.33 / 0.5 / 0.66 / 0.75 / 1 x pot, clamped to the stacks) are priced with `omahaRiverOpeningPrice`:

- his range: the PLO6 people cell (`HorsePlo6RiverBluffTables.json`, `scripts/ops/plo6-river-bluff-fit.mjs`: people's shown PLO6 river hands) unless the cell is refused, then the PLO5 people cell of the same role and line;
- exact six-card card removal: his six-card holdings from the cards he cannot see, cut into strength bins, each moved by the share the Horse's six cards leave him (`omahaOpeningBinsOnBoard(..., six)`, the six-card holding counter and the bit-identical board scorer);
- his fold share per size: people's answers to Horse heads-up river first wagers in PLO6 by line and size (each answer counted once), unless the cell is refused, then the PLO5 people line-and-size multiplier with no answers behind it; his own public answers to river aggression (`HorseMind.riverBetFoldRecordOf`, against the scope's population fold rate, k = 75.9) move it;
- REFUSAL: a cell is refused when its most frequent person holds more than 1/3 of it or the top three more than 2/3. On the 30 days to 2026-12-08 EVERY PLO6 fold cell (top1 0.51-0.74) and every range cell (top1 0.58-0.80) is refused, so today the option prices on the PLO5 priors everywhere, with the PLO6 board through exact six-card card removal;
- the best bluff amount (the Horse winning under half when called) whose EV beats the check by more than its fold share's error is bet. A spot whose best bet is a value bet is left to the value rules. Only a check into a bet; never a raise, never facing a bet, never multiway; no identity input, no unshown card, no random draw. Receipt `plo6_river_bluff_priced_on_people_folds` (acted receipt).

## What Was Measured (graded once, bars written before the grade)

Real-node replay: the 851 PLO6 person-present heads-up river nodes where a Horse had nothing to call (30 days; the Horse's own cards: shown at showdown, or read from ca_hand_facts for Horse accounts only), memory off, live hybrid cash profile, 30 node-mixed seeds, OFF vs ON, `EQUITY_GOVERNOR=off`, code 3344304f700f. ON turns 6,811 of 14,591 OFF checks into bets (46.7%), at 260 of the 851 nodes. Harness cards: `server/scripts/horse-grade.ts`, heads-up PLO6 100 bb, ON minus the same-seed no-op (every no-op 0.00 with 0 divergent deals), base options none (the audit found no live option acting on PLO6 strategy).

| Bar                                                                        | Result                                                                                                                                                                                                                                                                                  | Verdict               |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| B1 flag-off, set full, origin/main 67cdbe2de989 vs HEAD 3344304f700f       | 0 differences in 34,254 decisions (17,127 states x 2 seeds, 1,600 of them PLO6 cash)                                                                                                                                                                                                    | PASS                  |
| B2 realised fold equity per size (people's answers to Horse HU river bets) | b40-70 (57% of added): fold 0.597 +/- 0.040 (n 154) vs break-even 0.396; without the top person 0.516 (n 64). c70-110 (43%): 0.676 +/- 0.032 (n 216) vs 0.500; without the top person 0.691 (n 81). If every called bluff loses: +16.72 +/- 3.28 and +14.53 +/- 2.63 bb per added bluff | PASS                  |
| B3 no value into bluffs                                                    | 0 changes where OFF did not check; 44 of 6,811 added bets (0.6%) at nodes whose showdown share vs his range is >= 0.5 (limit 10%)                                                                                                                                                       | PASS                  |
| B4a calling station at the real nodes (record 10 folds of 100)             | 0 nodes bluffed                                                                                                                                                                                                                                                                         | PASS                  |
| B4b probe `caller`, 3,000 deals x 2                                        | 411: -0.88 +/- 0.68 (4 divergent deals); 412: -0.93 +/- 0.51 (4); pooled -0.905 +/- 0.425 = -2.1 SE (limit >= -1 SE)                                                                                                                                                                    | **FAIL**              |
| B5 cost                                                                    | per-node ON/OFF median 1.27, p99 1.80; worst ON decision 9.6 ms                                                                                                                                                                                                                         | PASS                  |
| B6 sizes priced on amounts                                                 | 89 of 6,811 added bets (3 of 260 nodes) bet the legalizer's chip rounding of the stack-capped candidate (for example 48.55 priced, 48.5 bet), not a candidate amount; every node bets one amount across its seeds                                                                       | **FAIL** (as written) |
| B7 field                                                                   | mirror HU 2,500 pairs: 431 +16.40 +/- 6.10, 432 +14.24 +/- 6.75, pooled +15.32 +/- 4.55; probe `folder`: 411 +4.55 +/- 2.33, 412 +7.95 +/- 4.09, pooled +6.25 +/- 2.35                                                                                                                  | PASS                  |
| B8 minimum samples                                                         | 851 nodes, 6,811 added bluff node-seeds                                                                                                                                                                                                                                                 | PASS                  |

Reported: on recorded traffic the added bluffs are about 227 per 30 days (6,811 / 30 seeds); at the realised fold shares that is of order +3,500 bb per 30 days if people kept folding as they do against today's value-only Horse river bets, above the audit's 1,000-2,000 bb upper bound; people will fold less once Horses bluff, so this is not a forecast.

## What The Two Failures Mean, And The Fix For A Second Build

- B4b: against a player who calls every bet the option still bluffed 4 deals in 3,000 per seed and lost them. His record has to outweigh the people prior (k = 75.9 river answers) before it stops the bluff, so a station is bluffed while his record is thin. A second build should read the river fold record with a smaller prior weight where his record is far below the population, or require a minimum record before bluffing an unknown player, and be graded again.
- B6: the price reads the candidate amounts; the engine's legalizer then rounds a stack-capped amount down to the chip unit (it does the same for every Omaha opening rule). A second build should price the legalized amounts (legalize each candidate first) so the amount bet is the amount priced.

## Replay

- Replay: NOT RUN (not run on the placed HVH48 auditor C PLO6 cash set; the option is graded on the 851 real PLO6 river nodes and the harness cards above. Corrected 2026-12-09 by ci-fix: the earlier reason said the audited sets hold no PLO6 nodes, which was wrong)

## Tests

`aPlo6RiverBluffIsPricedOnPeopleFolds.law.test.ts` (real node of hand a7bdb14b: OFF checks every stream, ON bets one priced candidate amount every stream and names the option; calling station not bluffed; dominated cells never read; six-card bins exact on both counters; PLO5, a bet to call and a third player untouched; cost < 3x). Proven to fail with the wiring removed (1) and with six-card bins refused (3).

## Watch And Rollback

- If trialled: any receipt outside PLO6 cash heads-up river, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- Added river bluffs against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even), or any bluff into a player whose own river fold record is under half the population's: roll back.

## Prior anchor

- Baseline: the PLO5 people line-and-size fold multiplier and the PLO5 people river range cell (both people-only), read where the PLO6 cell is refused (today: every cell); equilibrium behind them where they are thin.
- Population weight: PEOPLE-ONLY (answers by people to Horse bets; people's shown hands).
- Own record: his public answers to river aggression in the decision's read scope (HorseMind riverBetFolds / riverBetOpps), against the scope's population fold rate, k = 75.9.
- No unshown cards: the deciding Horse's own cards and the public state only; the tables read only public actions and hands people showed. No identity input.
