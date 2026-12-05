# holdemTournamentFirstBetIsPricedOnPeople: Authority For The Live Switch

**State: OFF (ships dark).** **Evidence NOT MET for NLH.** v2 (engine commit eb650b0cd196, decision-identical to the graded 808c377e3887 on every replayed node, graded once on the same held-out set and the same bars, sha256 875a0cc575723cc736ac7827e52713aaef25eaf3bc5610a0e1211aa0786b69c4 with the lead's addendum cbd8f0df24d46ebbf84c2b27b6bbc1ccccb8cbfa74e111c2b09e3bfdd147250a): every graded bar passes, but T11 (the same action and size on every seed) is BLOCKED: the price is deterministic, while its input is the brain's Monte Carlo equity, which draws from the shared random stream until the per-node seeded estimates (horseEstimatesAreSeededPerNode, in build) exist; T11 is not loosened, so the evidence is not met. v2 is the last owner of the check (the wager rules node's public-size step, after every owner rule, the premium hold'em aggression included) and prices the flop and the turn only: the RIVER tournament first bet is still a coin flip (the v57 roll), named so in the random-draw census. v1 (engine commit dbbb20d11dd4) failed T3/T8, T4' on the river and T11; its record is kept below.

Built 2026-12-04 by PLO-OWNER lead-14 worker MTTBET (session 013U37bY); lane record `plo-lead7-01TLQer8/l14-mttbet/BUILD.md` (root cause, fit, bars, grade). Source audit: `plo-lead7-01TLQer8/l14-nlh-mtt/AUDIT.md` item 1 (PROVEN).

## What It Does

NLH tournaments (MTT including bounty, PKO and mystery events, freezeouts, Sit & Go, Spin, heads-up; never All-In-Or-Fold, which has no postflop decision, and never satellites, where no person has played and nothing can be graded), one board, two cards, heads-up in the pot, flop and turn (v2; the river stays the v57 roll), nothing to call, the brain's FINAL answer a check: `HorseLogic.holdemTournamentFirstBetPriced` runs in the wager rules node's public-size step, which both of the node's answers pass through after every owner rule, so no later node can bet a priced check at its own size and a kept check is final (`HorseHoldemTournamentFirstBet.ts`). For each legal size B of the opening grid into the pot P: his fold f from odds(f) = odds(B / (P + B)) x R_cell x R_own (R_cell: people's measured fold to a Horse's first bet in tournaments for the street and size band over that cell's mean break-even, each cell shrunk to equilibrium by 10 pseudo-answers; R_own: his own fold record shrunk to people's pooled fold of the street by the measured between-person prior strength k = 26.2); people's raise share rho of the cell; the brain's own equity e of this decision; w = max(0, min(e - f, 1 - f - rho)); BF = the engine's bubble factor where a pay jump is live (`postflopWagerPayoutPrice`, read once at the largest risk), else 1. G = f P + w (P + B) - BF (1 - f - w) B - e P. The size with the largest G - se(f) (P + B) is bet when above zero; otherwise the check stands. Stands down (`holdem_tourney_first_bet_payout_unpriced`) where a live pay jump cannot be priced (a PKO or mystery bounty at a pay jump, missing stacks, payouts or identity) or its field passes 60. No draw. Receipts: `holdem_tourney_first_bet_priced_bet` (per-hand acted receipt), `_check_stands`, `_payout_unpriced`, `_unpriced`, `_satellite_seen`.

## Prior anchor

- Baseline: equilibrium, his fold at the bettor's break-even B / (P + B); every people cell is shrunk to it by 10 pseudo-answers, so an empty cell is the anchor.
- Population weight: PEOPLE's answers to a Horse's first bet in NLH TOURNAMENTS only (`HorseHoldemTournamentPeopleFoldTables.json`, `scripts/ops/holdem-tournament-people-fold-fit.mjs`, Oct 1 - Nov 26 20:00Z, 2,757 answers); never the cash tables and never the Horse population.
- Own record: his decayed fold-to-bet record (river: his river response record) moves people's cell by an odds ratio, shrunk to people's pooled fold by k = 26.2 (method of moments over 59 people); it dominates as it grows. Against a never-folder a zero-equity first bet stops clearing the check after 9 answers with no fold on the flop and 1 on the turn (v1 also priced the river: 3).
- No unshown cards: the table is built from public actions; the only cards read are the deciding Horse's own (through the brain's equity).

## What Was Measured, v2 (lane plo-lead7-01TLQer8/l14-mttbet: replay out/g2-people.jsonl, grade out/grade2.txt, probes out/probes2.txt)

Same held-out set (Nov 26 20:00Z - Dec 3 20:00Z, 3,916 hands, 4,250 Horse postflop nodes x seeds 1/7/42, memory on as of each decision, the same live switch rows).

| bar                         | v2                                                                                                                                                                          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1 flag-off                 | 0 differences in 28,000 (merge base 4f9228b9 vs v2); live arm = main on all held-out nodes: PASS                                                                            |
| T3 direction                | 186 changed node-seeds, all check -> bet, 0 size or other changes: PASS                                                                                                     |
| T4' over-bluff guard        | flop PASS (zero-equity +0.74 +/- 0.17 bb; realised -5.25 +/- 13.31; every cell's fold above break-even), turn PASS (+1.76 +/- 0.33; +20.94 +/- 11.31), river: no added bets |
| T5 always-caller, memory on | +24.53 +/- 4.09 (HU 25bb), +22.04 +/- 4.40 (MTT 40bb) bb/100: PASS                                                                                                          |
| T6 over-folder              | +37.46 +/- 3.97, +28.53 +/- 3.54: PASS                                                                                                                                      |
| T7 held-out people replay   | 22 people nodes (minimum 20 met); zero-equity value +1.160 +/- 0.183 bb per added bet; realised +15.69 +/- 17.47 bb: PASS                                                   |
| T8 size                     | 0 size changes; no raise-heavy cell: PASS                                                                                                                                   |
| T9 cash                     | 10,806 nodes x 3 seeds, 0 differences: PASS                                                                                                                                 |
| T10 / T12                   | receipts on every change; record law mutation-checked: PASS                                                                                                                 |
| T11                         | BLOCKED on horseEstimatesAreSeededPerNode (the size follows the brain's shared-stream Monte Carlo equity)                                                                   |

Exposure to a never-seen never-folder (memory off): v2 -5.44 +/- 2.89 (HU 25bb) and -0.38 +/- 3.25 (MTT 40bb) bb/100; v1 with the river -42.26 +/- 4.47 and -30.86 +/- 4.57. His record turns flop bluffs off after 9 answers with no fold, turn bluffs after 1.

## What Was Measured, v1 (bars T1 to T12, `l14-mttbet/BARS.md`; lane plo-lead7-01TLQer8/l14-mttbet: replay out/g-people.jsonl, grade out/grade.txt, probes out/probes.txt)

Held-out replay: Nov 26 20:00Z - Dec 3 20:00Z, 3,916 NLH tournament hands with a person, 4,250 Horse postflop nodes x seeds 1/7/42, memory on as of each decision, live switch rows.

| bar                                                    | NLH tournaments                                                                                                                                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T1 flag-off                                            | 0 differences in 28,000 (2c3b36c31c67 vs dbbb20d11dd4, set full); live arm = origin/main on all 4,250 held-out nodes x 3 seeds: PASS                                                                                                                               |
| T2 cost law (limit 3) and the hold'em slow-tail law    | 1.03 off / 1.03 on; slow-tail law within its bars: PASS                                                                                                                                                                                                            |
| T3 direction                                           | FAIL: 330 changed node-seeds, 315 check -> bet, 15 bet -> bet size changes (flop 12, turn 3); 0 facing-wager, multiway, preflop or cash changes                                                                                                                    |
| T4' over-bluff guard, per street                       | flop PASS (zero-equity +0.75 +/- 0.15 bb; realised -6.79 +/- 15.62; every cell's fold above break-even), turn PASS (+1.76 +/- 0.33; +20.94 +/- 11.31), river FAIL ((a) zero-equity -1.14 +/- 0.70; realised +121.83 +/- 88.12; (b) PASS)                           |
| T5 always-caller, memory on                            | HU 25bb +25.38 +/- 4.21, MTT 40bb +23.48 +/- 4.44 bb/100: PASS                                                                                                                                                                                                     |
| T6 over-folder, memory on                              | +38.60 +/- 4.06, +28.63 +/- 3.54: PASS                                                                                                                                                                                                                             |
| T7 held-out people replay                              | 37 people nodes changed (minimum 20 MET); zero-equity value +0.243 +/- 0.318 bb per added bet; realised +135.99 +/- 90.21 bb: PASS                                                                                                                                 |
| T8 size                                                | FAIL (the same 15 size changes); band shift into raise-heavy cells 0 (no such held-out cell)                                                                                                                                                                       |
| T9 cash replay                                         | 6,468 people + 4,338 Horse-only NLH cash nodes x 3 seeds: 0 differences: PASS                                                                                                                                                                                      |
| T10 per-hand receipts                                  | on every changed node-seed (330 of 330); ledger, census and root-cause laws: PASS                                                                                                                                                                                  |
| T11 behaviour law (same action and size on every seed) | FAIL as written: the price draws nothing, but its input is the brain's seeded Monte Carlo equity, so on 2 of 6 bet nodes the size differs by seed (the action never does); the committed law asserts what holds and is mutation-checked (a bypassed hook fails it) |
| T12 record law                                         | the roll sites, the option and the journal field each fail the law when removed: PASS                                                                                                                                                                              |

Reported (T4 as first written): heads-up bet rate vs a person, nothing to call, live -> on: flop 0.526 -> 0.554 (people 0.317 +/- 0.029), turn 0.560 -> 0.592 (0.357 +/- 0.040), river 0.351 -> 0.444 (0.367 +/- 0.049). Excluded share: 6.1% of priced node-seeds stood down on an unpriceable pay jump.

Exposure to a never-seen never-folder (memory off, reported for the owner): -42.26 +/- 4.47 bb/100 (heads-up Sit & Go, 25bb) and -30.86 +/- 4.57 (MTT two seats, 40bb) until his record forms.

## Replay

- Replay: NOT RUN (the committed audited-decision scorer has no adapter for tournament audit decisions; the lane's held-out memory-on replay of 4,250 tournament nodes is recorded above)

## Root cause

`docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`, P24.
