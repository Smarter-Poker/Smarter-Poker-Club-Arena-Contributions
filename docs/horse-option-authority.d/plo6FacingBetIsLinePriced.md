# plo6FacingBetIsLinePriced: authority for the live switch

Status: built, OFF, **Evidence NOT MET** (2026-12-08, PLO lead-16 worker plo6-facing; default OFF in source, read `=== true`, no switch row). One build (commit `51b78421593c`), one grade, against bars written and hashed before the build (sha256 `f54219694c32cba0363212180486d214ec3596d005abc8b89e097176b1f6f2d5`). It FAILED bars A1, C1, C2, D2, E, G1, G2 and H and passed A2, B1, B2, D1 and F. Do not write an `on` or `shadow` switch row. Nothing in this file switches anything on its own.

Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is to be audited and improved fully; this supersedes every earlier "PLO6 never" note (owner 2026-11-19 8:27 PM, e.g. `omahaCheapCallEquityIsNodeKeyed.md`, `HorseOmahaOptionGameScope.ts`). Lead ruling the same day: the PLO6 paired-board fold and V58/V59 are fixed rules that override the price and are in scope to be replaced by priced decisions.

## What it does

`server/src/engine/HorsePlo6FacingBetLinePriced.ts`, wired outermost in the `wager_rules` node (after `plo6FacingBetIsPricedV2`). Scope: PLO6 cash (table and Lightning), one board, no bomb pot, no All-In-Or-Fold, no hi-lo, pot-limit, the turn and the river, facing a bet or a raise (the response to a river raise included), heads-up and multiway. The Horse's final fold, call or raise is priced by equity against the opponents' line-conditioned ranges versus call / (winnable pot + call):

- bettor: top `valueShare` of unseen six-card holdings by made-hand score (weight 1 - `priorBluff`) and the rest (weight `priorBluff`); both numbers from the public line via `plo6V2Spot` (street, size, raise, barrels, pot type, paired board, jam, multiway). No people-measured cell is read: every PLO6 people turn/river wager cell of 30 days fails the concentration rule (top1 0.49-0.62 > 1/3, top3 0.86-1.00 > 2/3);
- every other live opponent (callers, earlier all-ins, players still to act): top min(0.6, 2 x valueShare);
- node-seeded estimate: river heads-up 40,000 holdings; otherwise 20,000 region holdings and 6,000 (river) or 1,400 + 400 (turn, divided by opponents) showdown samples; the SE includes the region-threshold sensitivity; a change only outside a band of max(0.01, 2 x SE); turn realization 0.9 out of position with chips behind (unmeasured);
- fold -> call when priced; call -> fold and raise -> fold when the price beats the equity; raise -> call when not a value raise (heads-up: below 0.5 against the top half of the value region). It never makes a raise. V58/V59 (`plo6RiverNutDiscipline`) and the paired-board fold stand aside in its scope (receipts `plo6_facing_bet_line_priced_river_nut_rule_not_run`, `plo6_facing_bet_line_priced_paired_fold_not_run`).

Why a new option and not a corrected `plo6FacingBetIsPricedV2`: V2 keeps the paired-board fold by design, prices the flop too, and its evidence record (F6/M6 on 2026-11-22 code, verdict-only 25/30) belongs to that design; replacing the two fixed rules is a different decision change that needed its own bars and its own record. The line range (value share, bluff prior) is V2's, reused unchanged.

Game scope: `horse.omahaGameScope` takes 0, 4 or 5 and never applies to a PLO6 option (`HorseOmahaOptionGameScope.ts`); this option is PLO6-only by its own scope test and is not game-scopable (asserted in its law). No extension was needed.

## Grade (2026-12-08, commit 51b78421593c, production switch rows read 2026-12-08 ~22:10Z, memory off)

Inputs: every Horse turn/river decision facing a wager in PLO6 cash hands since 2026-11-20 (23,318 hands, 24,921 nodes, 0 arm errors; seeds 1, 7, 42), re-decided with `server/scripts/audited-node-option-replay.ts`. 5,720 decisions changed (23%): turn call -> fold 3,660, turn raise -> call 672, river call -> fold 618, turn all-in -> call 268, turn fold -> call 147, turn raise -> fold 143, turn all-in -> fold 90, river fold -> call 73, others 49. Person-bettor nodes: few (the people pool since Nov 20 is small and concentrated).

| Bar                                                                                              | Result                                                                                                | Verdict      |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------ |
| A1 river <=0.35 fold(on) <= fold(off) - 0.10                                                     | n 34: 0.765 -> 0.794                                                                                  | FAIL         |
| A1 river 0.35-0.6                                                                                | n 34: 0.735 -> 0.794                                                                                  | FAIL         |
| A2 no class below BE - 0.05 (n >= 20)                                                            | turn <=0.35 0.286 vs BE 0.218 (n 56); every other class far above BE                                  | PASS         |
| A3 without the dominant player                                                                   | river classes n 2-24: too few to judge; turn >0.85 (n 58) and 0.6-0.85 (n 28) above BE                | TOO FEW (A1) |
| B1 value-only bettor, river, mean dEV per changed heads-up node                                  | +34.64 +/- 2.23 bb (n 573)                                                                            | PASS         |
| B2 value-only bettor, turn                                                                       | +39.56 +/- 2.46 bb (n 3,921)                                                                          | PASS         |
| C1 bluffer, river                                                                                | -51.35 +/- 3.27 bb (n 573)                                                                            | FAIL         |
| C2 bluffer, turn                                                                                 | -47.82 +/- 2.31 bb (n 3,921)                                                                          | FAIL         |
| D1 real cards, all changed nodes: mean > 0, z >= 1                                               | +15.35 +/- 2.61 bb (n 5,720, 0 ungraded; Horse bettors n 5,661 +15.51 +/- 2.64)                       | PASS         |
| D2 person-bettor changed nodes mean >= 0                                                         | -0.37 +/- 12.15 bb (n 59)                                                                             | FAIL         |
| D3 person bettors without the dominant player                                                    | +15.61 +/- 18.05 bb (n 21 < 30)                                                                       | TOO FEW      |
| E Replay row newlyWrong <= fixed                                                                 | fixed 12, newlyWrong 101                                                                              | FAIL         |
| F flag-off, full set (`scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`)         | 0 differences of 34,254 decisions (17,127 states x 2 seeds; the full set is 34,254 today, not 28,000) | PASS         |
| G1 verdict identical across 5 seeds in >= 99% of changed nodes                                   | 92.5% (n 5,720)                                                                                       | FAIL         |
| G2 max SD river <= 0.01, turn <= 0.02                                                            | river 0.0177, turn 0.0817                                                                             | FAIL         |
| H tail <= 2, max <= 3, alloc <= 1.5, alloc tail <= 2 (180 real PLO6 turn/river facing-bet nodes) | 8.38 / 11.41 / 4.25 / 5.95 (off median 1.89 ms, on 12.88 ms, on max 65.6 ms)                          | FAIL         |

Minimum samples, stated honestly: the person-bettor river cells since Nov 20 hold 18-91 nodes each (34 in the two small classes), 2-24 without the dominant player; the person-bettor real-card grade has 59 changed nodes (21 without him). The pass on D1 is carried by Horse bettors (whose river bets are 0.2% air), and B/C show the mechanism: the line range from `plo6V2Spot` is value-heavy, so the option gains against a value-only bettor and loses heavily against a bluffer, and it did NOT close the river over-fold against people (it widened it slightly).

## Replay

Machine-read (README.md, "The Replay row"); a run row is written by the scorer and copied unedited. The PLO6 audit set's `meta.jsonl` is not retained in the archive (`plo-handoff-review-01a1cbbd/hvh48-audit-01TLQer7J/C-plo6`); it was rebuilt from `decisions.csv` by placing each row at the seat whose own dealt cards (ca_hand_facts) equal the row's `hole` (a Horse's own cards) and the k-th matching horse_policy action; `server/scripts/hvh48-audit-nodes.py` then placed 10,117 of 11,558 (1,380 unpriced rows carry no cards; 61 action-word mismatches not placed).

- Replay: fixed 12; newlyWrong 101; changed 164; unchanged 9953; unjudged 41; set HVH48 auditor C PLO6 cash (placed from decisions.csv, meta rebuilt from the Horse's own cards); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 10117 of 10117

Per receipt: `plo6_facing_bet_line_priced_folded` 130 changed / 1 fixed / 93 newly wrong; `_called` 8 / 7 / 0; `_raise_to_call` 20 / 2 / 6; `_raise_folded` 8 / 0 / 4; `_river_nut_rule_not_run` 8 / 1 / 2; `_paired_fold_not_run` 2 / 2 / 0.

## What the failure says (for the next build)

1. The bettor range is the defect now: `plo6V2Spot`'s value shares and bluff priors (hand-set, Horse-shaped) make the Horse fold turn calls the auditor priced as fine (93 newly wrong) and lose ~48-51 bb per changed heads-up node against a bluffer. A replacement needs a measured line range, and PLO6 people cells cannot be measured yet under the concentration rule.
2. The turn estimate is not precise enough (seed SD up to 0.08 on the turn, 7.5% of changed verdicts move with the seed): its SE understates the error (the region thresholds and multiway rejection), and it is 6.8x the off decision in cost. A turn price needs either a much cheaper exact evaluation or to stay out of scope.
3. The river is where the order points (people's small-bet over-fold) and where the sample is thinnest (34 + 34 person-bettor nodes since Nov 20).

## Prior anchor

- Baseline: the no-record bettor range is `plo6V2Spot`'s line value share and bluff prior (the numbers of `plo6FacingBetIsPricedV2`, reused unchanged; hand-set, not an equilibrium rate, and named as the defect in "What the failure says"); the action is compared with the break-even price call / (winnable pot + call).
- Population weight: zero. No measured population rate is read: every PLO6 people turn/river wager cell of 30 days fails the concentration rule (top1 0.49-0.62 > 1/3, top3 0.86-1.00 > 2/3), so no people cell carries weight, and no Horse-population rate is fitted.
- Own record: none read. The option prices from the public line and the board only; an opponent's own record does not enter it (a rebuild that reads one must let his record dominate once it has a real sample).
- No unshown cards: the deciding Horse's own cards, the board and the public actions only; the concentration measurement read public wagers, never an unshown hole card.

## Activation

Default OFF in source (`opts.plo6FacingBetIsLinePriced === true`). The whitelist migration registers the name only. No switch row may be written: Evidence NOT MET.

## Rollback

Nothing to roll back (no switch row). If one were written: `off` via the `horse-option-switch` CLI or `fn_ca_horse_option_switch_set('plo6FacingBetIsLinePriced', 'off', ...)`.

## League card

`plo6_facing_bet_is_line_priced` in `server/src/benchmark/HorseLeague.ts` (PLO6, 6 seats, 6,000 pairs, `productionStyles: true`, arm A `{ plo6FacingBetIsLinePriced: true }`, arm B `{}`). Not run.

## Tests

`server/src/engine/aPlo6FacingBetIsPricedAgainstTheLine.law.test.ts` (law, `docs/laws.d/server-src-engine-aPlo6FacingBetIsPricedAgainstTheLine.md`); per-hand receipt lane in `aLaneOptionNamesItsChangesPerHand.law.test.ts`.
