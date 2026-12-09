# holdemFacingBetIsPlannedOnOwnEvidence: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261208221128_horse_option_register_holdem_facing_bet_planned_on_own_evide`. **Evidence NOT MET**: its one pre-registered grade (2026-12-08) failed bars C7 (audited Replay row) and C10/C10b (per-node cost p99). This file does not authorize switching the option on.

Built 2026-12-08 by PLO lead-16 worker holdem-honest-v2 (branch `agent/plo-lead16-01BNteGa/holdem-honest-v2`, build commit `c4a7646ce37b`) on the lead's ruling after the grade of `holdemFacingBetIsTwoSidedAndRecencyPriced` (PR #12972): build the successor that grade points to, as one new default-OFF option, keeping both old options as records; no bar loosened.

## The Defect It Answers

The two-sided read passed every value bar but on real people 20 of its 26 turn changes were fold -> call, the opposite of what tight, honest bettors need (root cause: `docs/horse-root-causes.d/holdem-facing-bet-turn-call-priced-as-a-showdown-on-population.md`):

1. Its turn call was priced as a showdown (no river betting); the only correction lived behind another option's switch (`holdemCashAdaptationParityIsPriced`).
2. It acted on unread bettors from people's population cell, with no check that the change went the way the bettor's own evidence points.

## What It Does

Scope: no-limit hold'em cash (table and Lightning), one board, no bomb pot, not all-in-or-fold, heads-up at the wager, turn and river, facing the street's first bet or a raise of the Horse's own first wager; the decision so far a fold or a call. Never raises. Code: `server/src/engine/HorseHoldemFacingBetOwnEvidence.ts`, `HorseLogic.holdemFacingBetOwnEvidence`.

- His shares: people's cell (river: size, line, pot type; turn: size, flop line, pot type; raises: the frozen people raise table) -> his lifetime/7-day HUD honesty/value shift (`holdemHudAdjustedPeopleShares`) -> his own shown record of the cell against the measured between-bettor pseudo-bets. The error's bets are those pseudo-bets (discounted by people's own cell) plus his shown bets: a HUD signal moves the mean, never narrows the error.
- Own-evidence gate. Minimum evidence: one shown bet of his in the exact cell (street, line, size; for raises the street) of the Hold'em bet read, or a HUD shift of his own: an honesty/value signal (at least 6 heads-up first-wager opportunities on that street with a rate below people's, or at least 10 showdowns with won-at-showdown above 0.525 after shrinkage, or at least 4 shown-strength opportunities with a strong share above 0.28 after shrinkage) or a loose signal (at least 8 opportunities at 1.15 times people's rate or more, not contradicted by showdown strength). Without it the live decision stands (`holdem_own_evidence_unread`).
- How fast it reacts: the bet read learns every completed hand the decision worker sees (72-hour record, blended with its 12-hour fast layer); the HUD store applies every accepted hand of the engine process at once and re-reads profiles other processes saved within 30 minutes (`HUD_REFRESH_MS`). The next decision after the hand reads it.
- Direction: a call becomes a fold only when his evidence makes him more honest than people (his not-top share q below people's q0); a fold becomes a call only when it makes him less honest (q > q0). Otherwise nothing is priced (`holdem_own_evidence_direction_holds`).
- Two-way at P >= 0.75: the change is taken only when the value with his not-top share moved 0.6745 standard errors against the change still favours it (river: the price clears 0.6745 of its error the change's way). Symmetric.
- Turn: the call priced with the river played to the plan of `HorseHoldemTurnRiverPlan` (his turn range by turn region, his river barrel by Bayes from his river bets after his own turn wager, the Horse's river calls by the river price at the same 0.6745 margin), computed by rank/suit classes, equal to the reference plan within 1e-9 (0.2 ms against 4.9 ms). River: the exact region wins against his river or raise shares.
- Composition: it runs after `holdemRiverFacingBetPriorIsPeopleMeasured` (live ON) and after `holdemFacingBetIsTwoSidedAndRecencyPriced`, takes their output as the decision and does NOT replace either; it may reverse a live river call only for a bettor whose own evidence makes him more honest than people. It reads no other option's switch.
- Tournaments are out of scope: the people cells, the raise table and the HUD signals are cash measurements; a tournament call is priced in chips whose value ICM changes; the bet read keeps tournaments in their own sparse partition. In the grade it changed 0 of 51,658 tournament replay nodes and 0 of 5,356 audited tournament nodes.

Pure arithmetic; public actions, shown cards and the Horse's own cards only; no identity; no random draw. Per-hand receipts: `holdem_own_evidence_call`, `holdem_own_evidence_fold`.

## Evidence (one grade, bars written and hashed before the build)

Lane record `plo-lead16-01BNteGa/holdem-honest-v2/`: `BARS.md` (sha256 `1d4b99bf...b21086` before any code; addendum before the grade `15aa1554...9e804a`), `LOG.md`, `probe/out/pooled.json`, `job/runs/grade-c4a7646ce37b/`. The same replay set, personas and seeds as the burls-grade of the two-sided read.

| bar                                    | result                                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| C1 people-only changes >= 20           | 34 (10 people) PASS                                                                       |
| C2 replay real cards, bb per change    | +14.20 +/- 8.50; without the top person +10.56 PASS                                       |
| C3 no harm, not tight                  | replay n 33 +14.26 +/- 8.76; probe horse +1.69 +/- 2.20, pot barreler +7.28 +/- 7.00 PASS |
| C4 gain vs tight-honest (bb/100)       | +5.33 +/- 1.27 (217 divergent deals) PASS; real tight people n 1 (reported)               |
| C5 value-only bettor not paid off      | +4.27 +/- 1.35 PASS                                                                       |
| C6 bluffer not over-folded to          | +1.46 +/- 1.96 PASS                                                                       |
| C7 HVH48-D Replay row                  | fixed 0, newly wrong 1 (2 changes) FAIL                                                   |
| C8 hard safety                         | 0 illegal, 0 refused, 0 arm-only errors; probe no-op divergent 0 PASS                     |
| C9 flag-off 28,000                     | see the PR                                                                                |
| C10 cost, wall, ON/OFF per priced node | median 1.14, p99 3.68 (n 393) FAIL; own cost law (real tail nodes) PASS                   |
| C10b cost, thread CPU                  | median 1.14, p99 3.61 FAIL                                                                |
| D1 / D2 direction                      | honest 217 call->fold, 0 fold->call; value 218 / 0 PASS                                   |
| U1 unread untouched                    | PASS                                                                                      |
| L1 live river option's calls reversed  | 0 of 14 (vacuous) PASS                                                                    |
| T1 / T2 tournaments                    | 0 changes, 0 errors PASS                                                                  |

People-only changes by transition (real cards, bb): turn call->fold 10, +17.48 +/- 7.21; turn fold->call 9, -3.65 +/- 6.22; river fold->call 10, +41.65 +/- 20.15; river call->fold 5, -15.14 +/- 33.30.

## Replay

Run 2026-12-08 on `c4a7646ce37b` (production switch rows of 2026-12-08, `EQUITY_GOVERNOR=off`, seeds 1, 7, 42, memory ON as of each decision), scored unedited by `server/scripts/audited-decision-replay.ts --row`:

- Replay: fixed 0; newlyWrong 1; changed 2; unchanged 2732; unjudged 1; set hvh48-D-nlh-asof-honest-v2; scorer a65e649867c; source placed verdict-only; arm he vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 5356; unjudged 0; set hvh48-E-nlh-asof-honest-v2; scorer a65e649867c; source placed verdict-only; arm he vs off; replayed 5356 of 10937

## Tests

`server/src/engine/aHoldemFacingBetIsPlannedOnOwnEvidence.law.test.ts` (guards G-a to G-d, each proven to fail with its fix removed), `server/src/engine/aHoldemOwnEvidencePlanIsFast.law.test.ts` (tail bars and relative cost on the real hold'em tail nodes).
