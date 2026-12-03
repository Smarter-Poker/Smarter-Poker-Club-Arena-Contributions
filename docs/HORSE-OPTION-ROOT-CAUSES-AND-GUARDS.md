# Horse Option Root Causes And Guards (PLO4, PLO5 And No Limit Hold'em Cash)

Owner order (Dan, 2:24 AM CST, December 1, 2026): once every fix is verified as a real source fix (no patches), "go back through each one, figure out why it broke and how, then harden each and every one of the issues that you fixed so they can't break or regress again". Standing owner rule: the method is saved in the repository and included in every handoff.

Written 2026-12-01 by PLO-OWNER lead-12 worker HARDEN (Claude session 01BNteGY9SwWGxhxm8ZQTVDj; lane record `plo-lead7-01TLQer8/l12-harden/BUILD.md`). It covers the over-folding, zero-bluff, Hold'em and preflop fixes of the PLO lanes of 2026-11-26 to 2026-12-01 and the process defects found on the way. The general regression method of the Horse Decisions lane is `docs/HORSE-DECISIONS-REGRESSION-METHOD.md`; this file adds the per-fix root causes, the guard that pins each one, and the gaps. It does not state switch states: those are `docs/horse-option-switch-state.json` and the State lines of `docs/horse-option-authority.d/<option>.md`. The law `tests/the-root-cause-record-names-live-guards.law.test.ts` keeps this file honest: the method stays, every test file named here exists, and every listed option keeps its section.

## The Method

Every agent that fixes a Horse decision, and every agent that hands one over, runs these five steps. A handoff prompt for any Horse Decisions, PLO Strategy or Hold'em Strategy lane must include this section verbatim (or a link to `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md` with the instruction to read it first) and the list of gaps still open at the end of this file.

### 1. Verify that the fix is a real source fix, not a patch

- The change is in the code or data that makes the decision (the verdict, the prior, the table fit, the call site), not a clamp, a size ban, an identity key, a watcher, a reconciler or a runtime setting that hides the play.
- Name the receipt (`noteFire` key) and the function that made the wrong play before the fix, and show that the fix changes that function or its input. A fix in a different function than the one that made the play is a patch until shown otherwise.
- The fix reads only public actions, people-only statistics (never Horse answers in a population) and the deciding Horse's own cards. Evidence order: his own record, then people, then the equilibrium anchor.
- Off is byte-identical (flag-off 0 differences in 28,000 decisions, `scripts/ops/horse-flag-off-check.sh --set full`).

### 2. Find why it broke and how it got there

- State the symptom with its measured number (cell, n, fold rate against break-even, bb per bet with its SE) and the receipt that carried the wrong play.
- Read the code at the commit before the fix and name the exact cause: the constant, the pooled or wrongly keyed cell, the missing branch, the missing data path, the unit mismatch, the double count.
- Find the commit that introduced it (`git log -S'<symbol>' --reverse -- server/src/engine`, `git blame`) and say which design choice put it there. Be factual: cite commits and PR numbers.
- Classify it. The classes found in this programme: (K1) a population fitted on Horse play or on every player pooled; (K2) a people cell measured on shown hands only (selection bias); (K3) a cell pooled across a split that matters (flop line, pot type, field size); (K4) a unit or key mismatch between the bettor's record and the cell it is compared with; (K5) a double count of one effect; (K6) a decision path that never meets a price (a rolled bet, a rule that only prices one of the actions); (K7) a structural exclusion (a field size or a spot that no rule covers); (K8) a state the engine forgets (its own earlier action this hand); (K9) a guard that does not reach the decision (it tests a function, not the engine's decide).

### 3. Harden it

- The guard must FAIL on the pre-fix behaviour and pass now. Prove both: revert the fix locally (or replace the option's gate `opts.<option> === true` with `false`) and record the failing output in the lane BUILD.md, then restore and record the pass.
- Pin the behaviour at concrete real nodes where the fix acts: audited or recorded decisions, public actions and the deciding Horse's own cards only, never an opponent's unshown cards. The law states how many nodes its fixture holds.
- Run the engine's own `HorseLogic.decide`, not only the rule function: a guard that calls the rule directly still passes when the call site is bypassed (K9).
- No vacuous assertion: a count that may be zero (`toBeGreaterThanOrEqual(0)`) pins nothing. Assert that the option acts at least once on the fixture and that every change has the allowed direction (for example fold to call only, check to bet only).
- Pin the unit and the key: where the bettor's record is compared with a people cell, a test shows that an average person's record (equal to people's share in the record's own unit) leaves the cell where it is.
- Where the defect is a process defect, add a repository law (`*.law.test.ts`, registered in `docs/laws.d/`) that fails on the old pattern everywhere, not only in the file that had it.

### 4. Record it

- One section per fix in this file: symptom, why, how it got there, the fix, the guard (file and test name, and what it catches), gaps.
- The lane BUILD.md keeps the failing output of the revert and the passing output after it.

### 5. Hand it over

- Every handoff prompt includes this method (verbatim or by link with "read first") and the open gaps list below. A handoff without it is incomplete.

## How The Guards Were Tested (2026-12-01)

Bypass test (`l12-harden/mut/bypass.sh`): for each option, every gate `<x>.<option> === true` in non-test `server/src` was replaced with `false` in a scratch worktree of origin/main 7196431f5128, and every test file that names the option was run. Revert test (`l12-harden/mut/targeted.sh`, `targeted2.sh`): the source hunk of a correction was reverted by hand and its law run.

| Option                                     | Bypass: tests failing | Caught by                                                                                   |
| ------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------- |
| omahaFacingBetPriorIsPeopleMeasured        | 15 of 46              | its law (real audited hands) and every option built on it                                   |
| omahaPeoplePriorCountsHiddenBets           | 9 of 40               | only the laws of the options built on it; its own law passed (gap, closed below)            |
| omahaTurnFacingBetPriorIsLineSplit         | 1 of 7                | its law, the real turn states test                                                          |
| omahaFlopPressureCapIsPriced               | 5 of 32               | its law, section 4 (audited heads-up flop decisions), and the flop people-priced equity law |
| omahaFlopFacingBetEquityIsPeoplePriced     | 3 of 6                | its law (real audited decisions)                                                            |
| omahaRiverBetPriorIsPotTypeSplit           | 1 of 11               | its law, real heads-up river bets                                                           |
| omahaRiverBetPriorReadsHisFrequency        | 1 of 7                | its law, real river decisions                                                               |
| omahaMultiwayRiverBetPriorIsPeopleMeasured | 2 of 7                | its law                                                                                     |
| omahaReraisedPotFoldReraiseIsPriced        | 6 of 30               | its law and its real-hands law                                                              |
| omahaFlopRaiseIsPriced                     | 1                     | its real-hands law                                                                          |
| omahaHiddenBetsArePricedAsGiveUps          | 5 of 15               | its law and the give-up indifference law                                                    |
| omahaRiverBluffIsPricedOnBlockers          | 2 of 48               | the river opening real-hands law                                                            |
| omahaRiverBluffIsPricedOnRangeAdvantage    | 2 of 24               | the river opening real-hands law and the opening bluff law                                  |
| omahaMultiwayRiverBluffIsPricedOnBlockers  | 0 of 18               | nothing (gap, closed below)                                                                 |
| omahaRiverBluffIsPricedOnPeopleFolds       | 1 of 8                | the bluff roll law                                                                          |
| omahaRiverBluffRollIsPriced                | 2 of 8                | the bluff roll law                                                                          |
| holdemRiverBluffIsPricedOnPeople           | 7 of 14               | its law (real audited nodes)                                                                |
| holdemTurnBluffIsPricedOnPeople            | 6 of 18               | its law (real audited nodes)                                                                |
| holdemRiverFacingBetPriorIsPeopleMeasured  | 15 of 44              | its law and the river margin law (real recorded river nodes)                                |
| vpipFloorLimpFoldsToARaise                 | 1 of 25               | its law (real production nodes)                                                             |
| vpipFloorLimpOnlyTenHandWindow             | 11 of 45              | its tests (both call sites of `vpipFloorLimpOnlyTenHandWindowOn` replaced)                  |
| omahaLimpReraiseVsIsoRaiser                | 10 of 27              | its law and the reference-return laws                                                       |
| omahaAcesReraiseWhenCommitted              | 1 of 21               | its law, the seeded census in the decision                                                  |
| omahaAcesFoldReraisesWhenCommitted         | 0 of 10               | nothing (gap, closed below)                                                                 |

Revert tests: the #12345 unit fix reverted fails "an average person's record leaves the re-raised cell where it is"; the #12347 double-count fix reverted fails "the give-up class takes the verdict realization, never a second one"; the #12456 shadow-stage fix reverted fails two tests of `aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts`.

## Over-Folding In PLO

### omahaFacingBetPriorIsPeopleMeasured (PR #12116)

- Symptom: facing a winning regular's turn and river bets the Horses folded 64 to 81% where a pure bluff breaks even at 39 to 54% (daily audit 2026-11-26). 99% of those folds came from one verdict, `omahaFacingBetEv` (`HorseLogic.omahaFacingBetEvRule` to `HorseOmahaFacingBetEv.omahaFacingBetEvVerdict`).
- Why: the bettor's non-value share was the constant `OMAHA_EV_PRIOR_BLUFF`, fitted on 41 to 179 hands of Nov 10 to 15 (turn 0.22 at 0.7 pot and over, river 0.13 to 0.19), then moved by public reads measured against the HORSE mean, a field that almost never bluffs (1 bluff among 148 shown Horse bettors in the audited cell). People's own big heads-up turn bets are 0.39 non-value (n 297). On the river the bettor was modelled as a value region plus a bluff pool; the middle hands were absent. Classes K1, K7.
- How it got there: `OMAHA_EV_PRIOR_BLUFF` and `omahaFacingBetEvVerdict` came in with f4d314ca0b65 (#11020, 2026-11-15, "32 default-off options"), fitted on the pooled field when most hands were Horse against Horse.
- Fix: a people-only measured cell per street and size, weighted toward the balanced share by its n, moved only by his own shown bets (`HorseOmahaFacingBetPeoplePrior.ts`, `omahaPeoplePriorShare`).
- Guard: `server/src/engine/anOmahaFacingBetPriorIsPeopleMeasured.law.test.ts`, "real audited hands (public action and the deciding Horse own cards only)": ten audited decisions are a call with the option on and a fold with it off; "the population is people only"; the source law "no identity input". Bypass: 15 tests fail.
- Gaps: none found.

### omahaPeoplePriorCountsHiddenBets (A, PR #12237)

- Symptom: of people's called flop and turn bets only 37 to 57% were shown (PLO5 turn heads-up 0.7 pot and over: 329 called, 171 shown, 16 mucked, 47 folded later, 95 won with no showdown). A persistent air barreller who mucks won +1.58 +/- 0.60 bb per line against the Horses (out of position +2.17 +/- 0.84).
- Why: the people cells of #12116 and of the flop cap, and the bettor's own record, were measured on SHOWN bets only; the folded and mucked bets are the weak end and the fit never saw them. Class K2.
- How it got there: a design choice of #12116 (78b0793877d3) and of the flop cap fit (#12184): a non-value share needs the cards, and only shown cards are lawful, so the unshown bets were dropped instead of being counted by their public outcome.
- Fix: the split cells (flop by pot type, turn by the bettor's flop line) count a voluntary give-up or a showdown muck as non-value, never a fold to a raise; his record counts his hidden bets the same way; re-raised pots keep the shown-only cell (correction inside #12237: PLO5 turn re-raised fold 42.0% to 28.5% with 27 added calls already under break-even).
- Guard: `anOmahaPeoplePriorCountsHiddenBets.law.test.ts` (cells, keys, the give-up definition, "a fold facing a raise of his own wager is not a give-up"). Bypass: its own law passed; 9 tests of the options built on it failed (E, the give-up indifference call, the checked-flop line cell, the flop people-priced equity).
- Gap (closed in this change): no test of this option ran the engine's decide. Added to its law: "the hidden-bets prior reaches the engine decision (real turn nodes)": on real heads-up turn decisions facing a person's first bet, the option turns folds into calls and nothing else, and a re-raised pot decides exactly as off (the #12237 correction at concrete nodes).

### omahaTurnFacingBetPriorIsLineSplit (B, PR #12239)

- Symptom: split by the flop line, a person's 0.7 to 1.1 pot turn bet after a CHECKED-THROUGH flop folded PLO5 heads-up Horses 66.8% against 47.2% break-even (zero-equity bluff +9.9 +/- 2.6 bb per bet, n 337) and PLO4 84.4% against 48.1% (+5.9 +/- 1.5, n 160).
- Why: the facing-bet price read one people cell per size whatever the flop line (value-heavy after a flop bet, bluff-heavy after a checked flop), heads-up only; multiway turn bets kept the old constant. Classes K3, K7.
- How it got there: #12116 fitted the turn cell pooled over lines.
- Fix: `HorseOmahaTurnLinePeoplePrior.ts`: the people cell of his flop line, heads-up and multiway, behind his own shown bets.
- Guard: `anOmahaTurnFacingBetPriorIsLineSplit.law.test.ts` "on, it prices heads-up and multiway turn bets, changes only calls and folds, and folds less after a checked flop" (real turn states, `HorseOmahaTurnLinePeoplePrior.states.ndjson.gz`); "the flop line is read from public actions only". Bypass: 1 test fails.
- Gaps: one test carries the decision-level guard; it asserts a direction on real nodes, so it is kept as is.

### omahaFlopPressureCapIsPriced

- Symptom: heads-up PLO4 flop facing one bet over 0.8 pot, Horses folded 72.9% where people fold 49.4% (n 144 / 81, z 3.5). 75 of 76 such folds were the reference brain's call-or-fold check (`v38_ev_fold`); the V40 Omaha pressure cap cut the equity in 53.
- Why: `v40_omaha_pressure_cap` is a fixed equity ceiling per made-hand class (one pair or air 0.28, top two 0.34 / 0.50, a set 0.62, minus 0.05 per pressure signal), a number per class, not an equity against the bettor's range. Class K1.
- How it got there: 844341f556af (#2975, 2026-09-04, "V40 Omaha is not hold'em ... pressure cap").
- Fix: the cap is priced on the bettor's range from people's flop bets and his own record (`HorseOmahaFlopPressureCapPriced.ts`, #12184 and follow-ups).
- Guard: `anOmahaFlopPressureCapIsPriced.law.test.ts` section 4 "the audited heads-up flop decisions" (people bets over 0.8 pot are folded less, two audited hands decide as stated) and section 5 (nothing else moves). Bypass: 5 tests fail.
- Gaps: none found.

### omahaFlopFacingBetEquityIsPeoplePriced (PR #12362)

- Symptom: production-shaped real-node replay, heads-up single-raised pot facing the preflop raiser's 0.7 to 1.1 pot c-bet: PLO4 folds 65% against 48% break-even (+2.69 +/- 0.47 bb per bet, n 289), PLO5 57% against 47% (+2.30 +/- 0.42, n 683). With opponent memory OFF the cells were closed (PLO4 -0.61 +/- 0.48), so the leak only showed in a memory-on replay.
- Why: with history every bettor gets a PREFLOP range band from his counters, and the sampler's equity on the hands that flip from call to fold falls from 0.499 to 0.387; the flop call-or-fold read that band, not a people-priced range. Class K1.
- How it got there: the history range band is part of the HorseMind record path; the flop check had no people-priced equity to read until the flop cap (#12184) built one.
- Fix: the heads-up single-raised flop call-or-fold reads the people-priced equity of the flop cap (`HorseOmahaFlopFacingBetPeopleEquity.ts`).
- Guard: `anOmahaFlopFacingBetEquityIsPeoplePriced.law.test.ts` "lifts real audited decisions, only in single-raised pots with the bet made heads-up" and "every change is a fold that becomes a call". Bypass: 3 tests fail.
- Gaps: the defect was only visible with opponent memory ON (Process P6 below): no repository test runs a memory-on replay.

### omahaRiverBetPriorIsPotTypeSplit (PR #12271, correction #12345)

- Symptom: heads-up, a person's first river bet in a RE-RAISED pot: PLO5 fold 58% against 38% break-even, +32.8 +/- 7.7 bb per bet (n 461); PLO5 re-raised 0.7 to 1.1 pot out of position +61.1 +/- 18.7 (n 68).
- Why (#12271): the people river cell pooled every pot type; people's re-raised-pot river bets hold fewer value hands (pot-size bets 35% in the value region against 64% in single-raised pots). Class K3.
- Why (#12345): inside the new path `omahaPeoplePriorShare` compared the bettor's pot-blind shown river record with the RE-RAISED cell's non-value share; an average person's record then read as a ratio of about 0.417 / 0.551 = 0.76 and undid the split as soon as opponent memory had a record. Class K4.
- How it got there: #12271 (b78ce89e987b) replaced the cell but kept the comparison against the new cell, while the record (`HorseOmahaBetRead`: street x size x line) has no pot type.
- Fix: the record is read against people's share in its own pooled cell; the ratio moves the re-raised cell (0311e0b7b1be).
- Guard: `anOmahaRiverBetPriorIsPotTypeSplit.law.test.ts` "an average person's record leaves the re-raised cell where it is: his record is pot-blind, so it is read against people's pot-blind share" (revert of #12345: this test fails) and "reads real heads-up river bets, and only in re-raised pots" (bypass: fails).
- Gaps: none for this option. The general rule (a record is compared in its own unit) is pinned per option, not repository-wide (see the open gaps).

### omahaRiverBetPriorReadsHisFrequency (PR #12305)

- Symptom: single-raised heads-up river, a zero-equity bluff still profits (PLO5 big +14.2 +/- 5.7 bb per bet in position, +20.2 +/- 6.8 out of position; PLO4 mid +11.2 / +16.4), while calling more against the average person loses (-1.1 +/- 5.8 bb, n 47).
- Why: the only lawful lever is the bettor's own record, and a shown-bet record grows slowly; his public river first-bet frequency (non-value 33% below 0.8x people's rate to 56% above 1.2x, 26,823 hands) was not read. Class K2.
- How it got there: #12116 built the record from shown bets only.
- Fix: his frequency, shrunk to people's rate by measured pseudo-opportunities, is the prior of his shown record (`HorseOmahaRiverFrequencyPrior.ts`).
- Guard: `anOmahaRiverBetPriorReadsHisFrequency.law.test.ts` "on real river decisions: off and on without a record decide the same; with a frequent record only folds become calls". Bypass: fails.
- Gaps: none found.

### omahaMultiwayRiverBetPriorIsPeopleMeasured (PR #12287)

- Symptom: multiway river after a checked turn, PLO4 fold 79.5% against 39.5% break-even (+14.4 +/- 3.1, n 44), PLO5 58.2% against 40.3% (+15.3 +/- 5.7, n 98).
- Why: the people-measured prior and the bettor's own record acted heads-up only; a multiway river first bet was priced on the old constant (0.13 / 0.15 / 0.19 by size) against the Horse mean. Class K7.
- How it got there: `OMAHA_EV_PRIOR_BLUFF` (#11020); #12116 scoped its people prior to heads-up.
- Fix: his own shown river bets over people's multiway river cell (nothing changes on a first encounter: people's multiway bluff share 0.17 cannot justify the calls).
- Guard: `anOmahaMultiwayRiverBetPriorIsPeopleMeasured.law.test.ts` "prices only multiway river first bets outside re-raised pots", "his shown river bluffs turn folds into calls, never the reverse". Bypass: 2 tests fail.
- Gaps: none found.

### omahaReraisedPotFoldReraiseIsPriced (PR #12201)

- Symptom: of 494 real out-of-position folds to a 3-bet (PLO5, seven days), 345 were heads-up against the 3-bettor; the option's price clears at 139 of them by 6.2 big blinds on average (a model figure). People fold to a 4-bet 0 of 786 (PLO5).
- Why: every re-raised-pot rule priced a standing fold against the CALL only (`HorseOmahaReraisedPotPricedRule`); out of position the call is priced out by the realization, so the fold stood without the 4-bet being asked. Class K6.
- How it got there: the re-raised-pot priced rules (`omahaReraisedPotCallIsPriced`) were built as call-or-fold verdicts.
- Fix: a standing fold becomes the pot re-raise only where EV(re-raise) clears max(EV(call), 0) plus the deadband and the sampling error, on his own 3-bet record behind people's person-level rate.
- Guard: `anOmahaReraisedPotFoldReraiseIsPriced.law.test.ts` and `anOmahaReraisedPotFoldReraiseIsPriced.realHands.law.test.ts` (eleven real folds; "a standing fold becomes the pot re-raise at the largest legal raise-to or stays a fold, never a call"). Bypass: 6 tests fail.
- Gaps: none found.

### omahaFlopRaiseIsPriced (PR #12240)

- Symptom: on 8 real heads-up flop raises against a person the first build priced the pot raise highest on all 8 and resized only 3; before 2026-11-27 the bettor's range was the pooled every-player table.
- Why: (1) the range came from `HorseOmahaMeasuredBettorRange`, every player's shown wagers (mostly Horse play), class K1; (2) every raise row that leaves a stack behind was multiplied by the flop realization factor, which shrank the difference between two sizes of one raise below the error margin (root cause D2 of the 2026-11-26 audit), class K5.
- How it got there: `HorseOmahaMeasuredBettorRange` came in with ad8d1e8f19c7 (#12085, 2026-11-26); the realization discount was applied to the size choice by the first build of #12240.
- Fix: the range is people-only (omahaFlopRaisePeopleRange) and sizes are compared without the realization discount and the margin.
- Guard: `HorseOmahaFlopRaisePriced.realHands.law.test.ts` "off keeps the raise; on decides the graded action kind" (bypass: fails); `anOmahaFlopRaiseIsPriced.law.test.ts` LAW 6 "the rule reads no pooled every-player table" and "which size: raise sizes are compared without the realization discount and without the margin".
- Gaps: none found.

### omahaHiddenBetsArePricedAsGiveUps (E, PRs #12259, #12347, #12428)

- Symptom: with A and B on, the heads-up 0.7 to 1.1 pot turn bet after a checked-through flop still folded PLO5 Horses 58% against 48% (+6.36 +/- 1.66 bb per bet, n 634).
- Why (#12259): the turn verdict priced people's hidden bets like any non-value holding at the turn realization, so the one-pair range folded 85 to 90%. Class K2.
- Why (#12347): E's give-up share was added AFTER the whole equity was multiplied by the turn realization, at realization 1; that factor already averages over the bettor's check-downs and give-ups, so the give-up class was granted those rivers twice (over-calls against the bettor who also bet the flop: a value-only bettor gained PLO4 +1.71 +/- 0.58, PLO5 +4.33 +/- 1.20). Class K5.
- Why (#12428): as merged, E keyed a re-raised pot whose flop checked through and priced it with the checked-line cell; the evidence for that key was a replay WITHOUT opponent memory (added calls +9.3 +/- 16.7 bb, n 22), and the production-shaped replay with memory on did not support it. Process P6.
- How it got there: #12259 (9dc33428ad8f) wrote the give-up term after the realization line and added the re-raised key on a memory-off replay.
- Fix: `pWin += g x (bottom.win - other.win) x realization` (f6ba3b40cc5e); re-raised pots never keyed (db3435909547).
- Guard: `anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts` "the give-up class takes the verdict realization, never a second one (bettor who also bet the flop)" (revert of #12347: fails), "never prices a re-raised pot, its flop checked through or not (correction 2026-11-29)", "only ever turns a fold into a call" (bypass: fails).
- Gaps: none for the option. The double count and the re-raised key were found only by a memory-on replay (Process P6).

### omahaTurnBetPriorIsPotTypeSplit (lead-12 worker RR-TURN, 2026-12-01)

- Symptom: the 96-hour audit of one frequent PLO5 player (l12-woo96, 3,312 hands) found 63 Horse turn folds facing a wager in 3-bet+ pots marked "folded too strong" (+3,722 bb by the audit). Checked against the audit's own prices, the best action is a RAISE on 56 of the 63; calling has positive EV on 22, above tolerance on 14 (+1,182 bb). A fold to call fix can only take that part. In the memory-on real-node replay (31 days + the 96 hours) the open cell is heads-up PLO5, a person's 0.7 to 1.1 pot turn bet after a CHECKED flop in a re-raised pot: fold 63% against a 47% break-even, zero-equity bluff +15.99 +/- 3.56 bb per bet (n 390; lead-11 measured +15.37 +/- 4.21).
- Why: (1) the turn's people cell is blind to pot type. In a re-raised pot #12116 reads the pooled heads-up turn cell (A stands aside there), and B reads a pot-blind line cell multiway. People's shown heads-up turn bets of 0.7 pot and over are outside the price's value region 46.1% of the time in re-raised pots (n 217), 31.2% in single-raised pots (n 138) and 39.1% pooled. By flop line inside re-raised pots: after his own flop wager .405 (n 131), after another player's .462 (n 39), after a checked flop .617 (n 47). Class K3. (2) The bettor's record is the learner's cell: his barrels (cells2) when he made the first flop bet, otherwise all his first turn bets, in the learner's size buckets, heads-up and multiway pooled, shown only. It was read against people's LINE-BLIND heads-up share in the PRICE's size bucket (big .434), not people's share in the record's own cell (big barrels .393). For a barreller, an average record cut the share by about a tenth. Class K4, the #12345 family.
- How it got there: #12116 (78b0793877d3) fitted the turn cell pooled over pot types and lines. #12237 (A) split the turn by line but stood aside in re-raised pots (its hidden-bet correction lost there). The river got its pot-type split in #12271 / #12345; the turn never did. The record comparison was written once for #12116 against the price cell and was not revisited when the learner's cells were split (cells2, cellsX).
- Not the cause: the 2% margin. It is `facingBetEvMargin` (0.02) times the final pot, a fixed share of the pot. EV scales the same way, so it asks the same equity edge at every pot size and has no arithmetic error. It is not a measurement-error term (REGRADE node 0ce4bacf: +2.19 bb EV under a 3.79 bb margin = 2% of 378.8 chips). The categorical paired-board fold rule (`plo_paired_board_fold`) does not decide where the turn verdict exists either: `omahaFacingBetEvRule` wraps it in both decision chains and decides last (2ea7ca72: the paired fold fired, the verdict called, the final action was a call). On a paired turn the constant that acts is inside the verdict: the 0.42 realization cap of hand #59725321.
- Fix (default OFF, fold to call only): `HorseOmahaTurnPotPrior.ts`. A turn BET in a re-raised pot is priced on people's shown turn bets of re-raised pots of the bettor's flop line and size, heads-up and multiway, each with its own n. It is shrunk toward the line-pooled re-raised cell (30 pseudo-bets), then blended toward the equilibrium anchor as before. His record is read against people's share in the record's own unit (`omahaTurnPotRecordReference`: the learner's cell and size bucket, pot-blind, shown only). On a paired turn the realization is the measured share of people's called heads-up turn bets with no river wager (re-raised .464, n 97), not 0.42. Hidden bets are never counted in re-raised pots. Heads-up it acts inside #12116's price, multiway inside B's. The alternative verdict is used only where the served verdict folds (the `omahaRiverBetPriorReadsHisFrequency` pattern), so it cannot turn a call into a fold. Its pair parent is `omahaFacingBetPriorIsPeopleMeasured`.
- Line restriction (lead-13 worker RRTURNX, 2026-12-02, on the lead-12 ruling of 2026-12-01 3:16 PM CST): the first grade over all flop lines closed the checked-flop cell but pushed two PLO5 heads-up bet-flop cells below the pure-bluff break-even by more than 2 SE (after his own flop wager -10.35 -> -26.37 +/- 10.97 bb per bet, n 292; after another player's -18.79 -> -24.78 +/- 10.52, n 153). Why: those lines were already folding below break-even as served, and their re-raised line cells (.405 / .462) with the own-unit record raised q where no leak was measured. So the option keys only the checked-flop line: `omahaTurnPotKeyOf` returns null unless the bettor's flop line is in `OMAHA_TURN_POT_PRIOR_LINES` (['x']), and the bet-flop lines keep the served price. Re-graded once on the same bars: every PLO5 bar passes (checked flop +15.99 +/- 3.56 -> +2.51 +/- 3.62, n 390; real added calls +30.31 +/- 21.01, n 20; memory-on audited folds fixed 2, newly wrong 0); PLO4 has no evidence left (0 real added calls): game scope 5.
- How it differs from E's re-raised key (#12428 removed it after -23.09 +/- 8.52 bb, n 9): E priced re-raised checked-flop bets on the single-raised-dominated, hidden-counted checked-line cell plus a give-up term. This cell is measured on re-raised pots only, shown only, with no give-up term. Real added calls on that sub-cell: +30.31 +/- 21.01 bb (n 20).
- Guard: `server/src/engine/anOmahaTurnBetPriorIsPotTypeSplit.law.test.ts`. "on (fast look / second look): on the real re-raised turn folds of the fixture the option calls, with its receipt" fails when the gate is bypassed. "every change is a fold that becomes a call; single-raised pots never change". "the unit law: an average person's record ... leaves the cell where it is" fails if the record is read against the price's line-blind cell again. "pair: without omahaFacingBetPriorIsPeopleMeasured the option decides exactly as off". Cost law: `server/src/engine/anOmahaTurnPotPriorIsFast.law.test.ts`. Line guard: "keys only a PLO4 / PLO5 turn bet in a re-raised pot after a CHECKED flop" and "every change is a fold that becomes a call; single-raised pots and bets after a flop wager never change" (16 real re-raised turn bets after a flop wager in the fixture) fail when the line restriction is reverted to x, b, c (3 failures, mutation-checked).
- Gaps: the record reference fix lives inside this option. The same K4 mismatch stays in #12116's served path for re-raised pots with the option off, and in its single-raised path. B's multiway path reads a shown-only record against a hidden-counted reference (`omahaTurnLinePeoplePriorShare` with countsHidden). Both are listed for the next lane; neither is changed here. The authority doc carries the per-game evidence and the bars this option failed.

### omahaReraisedFlopFoldIsPriced (RR-FLOP, PR #12472)

- Symptom: lead-12 WOO96 audit of 3,312 hands of one frequent PLO5 player (96 hours to 2026-12-01 12:00Z, 29,408 Horse decisions): the Horses folded the flop facing a person's wager in a re-raised pot 148 times where the hand audit prices a call (+48.4 +/- 4.3 bb per fold; held one pair 108, two pair 26); the Horses' calls in the same cell realised +69.9 +/- 14.3 bb per call (n 274), other people's re-raised flop wagers +70.4 +/- 27.5 (n 22); single-raised pots show no leak (+2.9 +/- 9.6). 147 of the 148 were still made by the serving build.
- Why: in a re-raised flop pot no fold branch prices the later streets of the hand. Traced on the 148 (served build, seed 1, second look): the reference call-or-fold check 92 (one flat realization, 0.75 out of position and 0.85 in position, whatever is left to bet; 64 of 133 such folds had equity above the pot odds), the committed stack-off bar 28 (the capped sampler equity against the pot odds plus premiums; it never reads a priced equity), the categorical paired-board fold 21, the bare-overpair continuation 3. The first diagnosis (min(sampler, people-priced equity) in re-raised pots) binds on only 36 of 97 priced spots, and widening that scope moves 11 of 745 re-raised flop decisions. People's shown re-raised flop wagers fit the two-region range (non-value 0.396 heads-up at 0.7-1.1 pot, n 359, both regions near uniform), so the range was not the main error. Classes K6 (a decision path that never meets a price for the later streets) and K3 (one realization pooled over every pot type and depth).
- How it got there: the flat realization factor came in with f2cfd4aabe3e (#2731, 2026-09-02); the paired-board fold with acb5e84e9a6c (#8088, 2026-10-25); the flop verdict that does price the later streets (`omahaFlopFacingBetEv`) was switched off on 2026-11-24 (audit #192) because, replacing calls as well as folds, its realization fitted on the Horses' own calls drove a single-raised flop over-fold; #12362 scoped the people-priced flop equity to single-raised pots and the hidden-bet key stands aside in re-raised pots, so re-raised pots kept every unpriced fold branch.
- Fix: `HorseOmahaReraisedFlopFoldPriced.ts`, run after every other flop call rule (`omahaFacingBetEvRule`): in a re-raised PLO4/PLO5 cash flop pot facing a wager, heads-up or multiway, a FOLD is priced once more by the flop facing-bet verdict (measured realization scaled by what is left to bet, the field on the same runouts, the two-street tree heads-up facing his first bet) against the bettor's non-value share from his own record (read in its own pot-blind unit) -> people's re-raised flop cell of this size and field (shown hands, people only) -> the balanced share; where it calls, the Horse calls. Fold -> call only, so the verdict's circular realization fit cannot add a fold.
- Guard: `anOmahaReraisedFlopFoldIsPriced.law.test.ts` "on, real folds become calls through the engine decide, in the fast look and the second look" and "every change is a fold that becomes a call (or the whole-stack call); never a raise, never a new fold" (54 real re-raised flop decisions, tables and Lightning, PLO4 and PLO5; bypass with an always-off gate: 3 of 7 tests fail), "the bettor range: his record is read in its own pot-blind unit" (the K4 unit guard); `anOmahaReraisedFlopFoldPriceIsFast.law.test.ts` (cost on against off, limit 3).
- Gaps: the over-call bar part (i) fails in every judged re-raised flop cell with the option off as well as on (the serving build already folds below the pure-bluff break-even there), so no fold -> call change can meet it in this cell; the verdict's realization is still fitted on the Horses' own calls (circular, see `omahaFlopFacingBetEv`); multiway spots get the verdict without the two-street tree. v2 (2026-12-01, same option: a fold becomes a call only when the call's edge exceeds the standard error built from the n of the people cell, the realization fit and the equity sample) keeps nearly every v1 change (428 of 448 on the memory-on replay; PLO5 heads-up fold 19.0% against 40.7% break-even), because that error is small against the chip edges: the marginal calls are wrong through model error (the verdict's stated value shares and its realization model), which no cell n measures; guard: the v2 test in `anOmahaReraisedFlopFoldIsPriced.law.test.ts`.

## Zero Bluffs And Random Bluffs In PLO

### omahaRiverBluffIsPricedOnBlockers and omahaRiverBluffIsPricedOnRangeAdvantage

- Symptom: heads-up river probe and barrel out of position under-bluffed: PLO5 probe 20.5% against people's 34.2% (zero-equity bluff +29.2 +/- 7.1 bb per bet).
- Why: the river bluff paths were fixed-frequency rolls; a final check of a hand with no value was never priced against the opponent's fold, so the price never produced a bluff. Class K6.
- How it got there: the baseline river bluff range of 57d9c627a68f (#9803, 2026-11-06) is a frequency table; the priced openings came with d99330ffd5ef (#12088) and d2fe27cb1310 (#12127).
- Fix: `HorseOmahaRiverOpeningBet.ts` and `HorseOmahaOpeningBluff.ts`: a final check becomes the best-priced bluff only when the math clears the binomial error of his fold rate AND the blockers (or the range advantage) hold.
- Guard: `HorseOmahaRiverOpeningBet.realHands.law.test.ts` (audited nodes: "the blocker bluff on people's measured fold: most bets are the audit's bet, few are newly wrong"; "the range-advantage river bluff makes no bet the audit calls a check"); `anOmahaOpeningBluffIsPricedOnPeople.law.test.ts` "on real audited river nodes every change is a check into a bet". Bypass: 2 tests fail for each.
- Gaps: none found.

### omahaMultiwayRiverBluffIsPricedOnBlockers (PR #12268)

- Symptom: multiway river air bets 0 of 122: a structural zero.
- Why: `riverBluffEligibility` returns 'multiway' for more than one opponent, so no river bluff path ran three-way. Class K7.
- How it got there: 57d9c627a68f (#9803) scoped the river bluff range to heads-up.
- Fix: `HorseOmahaMultiwayRiverBluff.ts`: three-way, a final check becomes the best-priced bluff when the bet clears the price by its margin, the Horse's cards raise the field's fold share, and it folds out better hands.
- Guard: `anOmahaMultiwayRiverBluffIsPriced.law.test.ts` (the rule on real three-way river nodes).
- Gap (closed in this change): every test called `omahaMultiwayRiverBluffRule` directly; with the HorseLogic gate replaced by `false` all 18 passed. Added "the three-way river bluff reaches the engine decision": the engine's decide on the same real three-way river nodes turns checks into bets with the option on, at least once, and changes nothing else.

### omahaRiverBluffIsPricedOnPeopleFolds (C) and omahaRiverBluffRollIsPriced (R) (PR #12437)

- Symptom: live 2026-11-29: river table bets 1,082, river leads 193, multiway table 11; recorded heads-up river bets against people that came from the river table folded 44% against a 45% break-even (PLO5, n 9) while the priced blocker leg's folded 81%.
- Why: every priced bluff rule sits in the wager_rules node and changes only a final CHECK; upstream, rolled tables (the heads-up river table and leads, the multiway river table, the V7 barrel plan, the V17 probe) make bets that never meet a price. Class K6.
- How it got there: the rolled tables predate the priced rules (#9803 and earlier V7 / V17 work); the priced rules were added beside them, not in front of them.
- Fix: with R on no river bet is rolled (the Horse checks and the priced rules decide); C adds the math leg where the blocker leg does not hold. R is never on without C.
- Guard: `HorseOmahaBluffRollIsPriced.law.test.ts` "river option: no river bet is rolled; a river wager the off engine does not make is a priced rule's" and "the river math leg ... only turns a heads-up river check into a priced bluff" (fixture of real roll sites). Bypass: fails for each.
- Gap (closed 2026-12-01, second change): `server/src/engine/everyOmahaRandomBetDrawIsDeclared.law.test.ts` with `HorseRandomDrawSites.census.json`. Every random draw in `HorseLogic.ts` and `HorseOmaha*.ts` that selects an action (`fastRandom()`, `Math.random()` or the hashed persona dial `v86Hash01(...)` compared with `<`, or a raw roll handed to a bluff table) is listed with its class, keyed by its function, the nearest preceding const/let name and its code text: 57 on 2026-12-01 (13 bluff-roll sites R1 to R7 that call `bluffRollYields`, 3 declared unpriced raise rolls R8ft / R8gen / R8pump, 17 value-class, 8 preflop, 4 multi-board, 2 not pot-limit, 1 hold'em, 1 call, 1 think-time, 7 unattributed). A new selecting draw fails until it is classified; a bluff-roll site must name a site of `OMAHA_BLUFF_ROLL_SITES` whose yield call exists; a removed or changed roll must leave the census. The classes come from worker RANDOM's audit (`l12-random/out/aud-table.md`). Still open: the 3 R8 raise rolls and the 7 unattributed rolls (V54 bluff probability, V53 river bluff, the generic c-bet / semi-bluff / heads-up pure-bluff rolls, the V8 check-raise bluff and the V28 river bluff-raise) are declared, not priced.

### omahaFlopTurnBluffIsLinePriced (L, PRs #12454 and #12470)

- Symptom: the V38 EV engine priced a Horse's heads-up flop and turn bets with a fold share s / (P + s) x foldMul, foldMul from `OMAHA_EV_FOLD_MODEL` foldOverMdf (PLO4 1.289, PLO5 1.458); heads-up, people fold at about the equilibrium (0.88 to 1.18 times s / (P + s), 27,759 people hands), so V38 credited his fold 30 to 50% too high. Separately the flop/turn semi-bluff table, the V86 probes and the V7 turn plan rolled bluffs at fixed frequencies: PLO5 460 of 6,783 heads-up flop/turn decision-seeds (6.8%) and PLO4 231 of 3,102 (7.4%) were rolled bets that never met a price (authority file, memory-on replay).
- Why: (1) the fold model was fitted on every seat of every pot pooled (class K1/K3); (2) the rolled sites are fixed frequencies with no price (K6). The first line price (#12454, version L) then priced the BET as a line (later-street folds and a river barrel on every runout) while the CHECK kept only its one-street value: an asymmetric double credit (K5) that turned checks the hand audit judged correct into bets (audited replay with `omahaFlopTurnBluffRollIsPriced`: 8 fixed / 18 newly wrong daily, 48 / 34 Nov 20-24).
- How it got there: foldOverMdf came with `omahaEvFoldModel` (#10104, 110cfb0dbf31, 2026-11-08), fitted on all seats pooled; the rolled persona sites with V86 (#10441, 55b4306170b5). Version L was built 2026-11-29 to 2026-12-01 by the bluff and LINE lanes and merged dark (#12454); version L4 (#12470, 2524af798907) replaced its line arithmetic.
- Fix (`server/src/engine/HorseOmahaV38PeopleFold.ts`, `HorseOmahaV38PeopleFoldTables.json`, `HorseOmahaLineRaiseBranch.ts`, the V38 call site in `HorseEvEngine.ts` / `HorseLogic.ts`): the fold share of each bet size is people-measured (his record, then people's heads-up cell, then the equilibrium); the check keeps its own later line at people's measured chance to check it through; the river leg counts only the live river logic's measured bluff share; every size gets people's measured raise branch; the bet is taken only when its edge over the check exceeds the measurement error of the cells both lines read (deterministic, no roll). Default OFF; game scope 5 (PLO5) before any switch write; switched only together with `omahaFlopTurnBluffRollIsPriced`.
- Guard: `HorseOmahaV38PeopleFold.law.test.ts` (people cells near equilibrium; record then people then anchor; off decides exactly as absent; on prices heads-up flop/turn only, multiway, river and tournaments unchanged; line values, check-through shares, raise shares and per-cell errors; "a line-gated V38 decision never draws") and `anOmahaV38PeopleFoldIsFast.law.test.ts` (cost). Bypass check 2026-12-02 (lead-13 worker KIT, `l13-kit/hard/mut.log`): with the one gate `opts.omahaFlopTurnBluffIsLinePriced === true` in `HorseLogic.ts` replaced by `false`, 1 of 11 tests fails ("on: it prices heads-up flop/turn only ..."); the other ten test the pure functions, so the engine-level pin is that one test.
- Gaps: Evidence NOT MET in both games (PLO5: the audited-replay 2x lane bar has no PLO5 evidence on the daily set; PLO4 fails the audited replay), so it is judged only by its pre-registered live shadow read; it names no per-hand change (P17).

### omahaBarrelPlanRollIsPriced (PR #12467)

- Symptom: after the flop/turn table and the river tables were put behind a price, the remaining unpriced flop and turn bluff draws were persona dials and the V7 barrel plan: the V86 persona probe overriding a V38 check, the V86 nut combo-draw pump, and the turn barrel plan's continuation roll (0.52 x bluff scale) and give-up roll (0.8), the plan itself drawn at 0.35. Re-audit on 7196431f (Nov 24 to Dec 1, PLO4/PLO5 cash, plan state injected): per day the give-up roll checked 3.6 (PLO4) / 7.0 (PLO5) decisions with a person in the hand, 1.7 / 3.1 of them where the priced engine bets; memory-on replay heads-up turn barrel bluff-class bet% PLO4 40.0 and PLO5 35.1 against people's 58% (n 57) and 61% (n 257).
- Why: a random draw decided the action at those sites and no price was consulted (class K6); the V38 turn scare-card blocker read also depended on the drawn plan.
- How it got there: the persona dials and pump came with V86 (#10441, 55b4306170b5, 2026-11-10) and the continuation and give-up rolls with the older V7 turn plan; the random-draw census of #12465 (`HorseRandomDrawSites.census.json`) declared them as selecting rolls (lane random labels R4 to R6) without pricing them.
- Fix (`server/src/engine/HorseOmahaBluffRollIsPriced.ts` site table and its call sites in `HorseLogic.ts`; census entries updated): with the option on, heads-up flop and turn with nothing to call, the persona probes, the combo-draw pump and the barrel-plan continuation and give-up rolls do not roll; the V38 EV engine prices the bet against the check; the plan is still drawn and recorded, so the river (the river option's) is unchanged. Default OFF; game scope 5 (PLO4 NOT MET: harness calling-station card -0.11 +/- 0.08, -1.4 SE).
- Guard: `HorseOmahaBarrelPlanRollIsPriced.law.test.ts` (111 real decisions, fast and second look, tables and Lightning: off the drawn plan decides; on it yields to V38; the river barrel plan untouched; facing a wager unchanged; scope 5 leaves PLO4 untouched) and `anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts` (cost). Mutation check recorded in the lane (`l12-random/BUILD.md`, a57ea204): taking `barrel_plan` out of the option's site set fails 2 law tests (fast and second look). The random-draw census law (`everyOmahaRandomBetDrawIsDeclared.law.test.ts`) fails if a site is re-added as an undeclared roll.
- Gaps: the audited-decision replay is uninformative (0 / 0: audited nodes carry no plan state); it names no per-hand change (P17).

## Hold'em

### holdemRiverBluffIsPricedOnPeople (PR #12195)

- Symptom: "NLH cash river: missed profitable bluff" was the top Hold'em chip leak (2026-11-26: 18 decisions, 175 bb). After a checked turn heads-up, Horses bluffed 11.9% against people's 35.5% while people fold 63% against 37% break-even.
- Why: the existing river bluff options priced on `HOLDEM_EMPIRICAL_RIVER_FOLD_TO_FIRST_BET`, a curve of 14,830 Horse answers pooled with 793 people's (72.7% and 79.2% folds where people fold 55.6% and 58.3%). Class K1.
- How it got there: 9ea7cd665362 (#11724, 2026-11-22, "measured NLH empirical priors").
- Fix: people's fold by size and line (`HorseHoldemPeopleRiverFoldTables.json`, people only), then his own lifetime river record by size.
- Guard: `aHoldemRiverBluffIsPricedOnPeople.law.test.ts` "real audited nodes: off checks, on bets one size with its receipt" and "his own river record decides". Bypass: 7 tests fail.
- Gaps: none found.

### holdemTurnBluffIsPricedOnPeople (PR #12260)

- Symptom: people fold 38.6% of bets under 0.4 pot after a checked flop where equilibrium folds 22.4% (+3.15 +/- 1.28 bb per bet with no equity); Horses chose the half-pot size 59% of the time there.
- Why: no step priced the turn bluff after a checked flop on people's measured fold by size, so the small size that people over-fold was not chosen on price. Class K6.
- How it got there: no people turn fold table existed before #12260.
- Fix: people's turn fold by size after a checked flop, then his own turn record.
- Guard: `aHoldemTurnBluffIsPricedOnPeople.law.test.ts` real audited nodes (off checks, on bets one size; a station's record turns it back). Bypass: 6 tests fail.
- Gaps: none found.

### holdemRiverFacingBetPriorIsPeopleMeasured (PR #12294)

- Symptom: a person's heads-up river bet into one Horse: 0.7 to 1.1 pot folds 72.5% against 46.4% (+11.28 +/- 2.63 bb per bet, n 91); 0.4 to 0.7 pot +10.30 +/- 3.94 (n 81).
- Why: 87% of those folds left `decidePostflop` at the river call verdict (`v38_river_fold`): Monte Carlo equity against the Horse's range read, less one-pair river shades fitted on Horse stack-offs. No step read what a person's river bet is. Class K1.
- How it got there: `v38_river_fold` came with 568cd1863092 (#2739, 2026-09-02).
- Fix: the bettor's own shown river bets over people's measured river cell re-price the fold.
- Guard: `aHoldemRiverFacingBetPriorIsPeopleMeasured.law.test.ts` "real recorded river nodes against people: only fold to call, only with the river prior on". Bypass: 15 tests fail.
- Gaps: none found.

## Preflop And The VPIP Floor

### vpipFloorLimpFoldsToARaise

- Symptom: PLO5 thirty-hand tables: of 2,144 floor limps that faced a raise, 306 called (14.3%) and 1 re-raised, with hands the unfloored brain folds.
- Why: `vpipFloorLimpOnly` made the limp (`vpipFloorLimpOnlyStep`) and kept no memory of it; when the pot was raised the whole preflop brain ran again on a hand it had just folded for one big blind. Class K8.
- How it got there: dac0fbe7b1b8 (#11290, 2026-11-18) built the limp-only floor as a stateless step.
- Fix: the hand remembers its own floor limp (`ownVpipFloorLimpThisHand`, set by the table engine and the Lightning host) and that limp folds to any raise.
- Guard: `aVpipFloorLimpFoldsToARaise.law.test.ts` (real production nodes): "the limp itself: on, the floor's limp carries the mark; off it never does". Bypass: fails.
- Gaps: none found.

### vpipFloorLimpOnlyTenHandWindow (PR #12226)

- Symptom: ten-hand tables (Action and Madness judging) stayed on the old floor: `vpip_floor_limp_only_not_governed_ten_hand_window` fired 20,683 times, and the floor there still widened ranges and called raises.
- Why: #11290 exempted a table known to be judged at ten hands or fewer on purpose (integrator decision 2026-11-18: limping tops out near 51% VPIP). Class K7 (an exemption kept after its reason was measured).
- How it got there: dac0fbe7b1b8 (#11290), `vpipFloorLimpOnlyTenHandTable`.
- Fix: the option governs those tables like every other floored table, confined to the games published in `horse.vpipFloorTenHandWindowGame.<variant>` (#12226).
- Guard: `HorseVpipFloorLimpOnlyTenHandWindow.test.ts` and `aVpipFloorTenHandWindowIsScopedByGame.law.test.ts`. Bypass of both call sites of `vpipFloorLimpOnlyTenHandWindowOn`: 11 tests fail.
- Gaps: none found.

### omahaLimpReraiseVsIsoRaiser (PR #12243)

- Symptom: people isolate a limp 65.5% of the time in PLO5 (1,137) and fold to a 3-bet 0 of 786; a zero-equity isolation raise over a Horse limp won +0.42 +/- 0.18 bb (n 734) and +1.26 +/- 0.36 (n 175).
- Why: after the floor ruling every limper folds to a raise, and no rule priced a strong limp's re-raise against a habitual isolator. Class K6.
- How it got there: a consequence of vpipFloorLimpFoldsToARaise (the owner ruling stands; this option does not touch the floor limp).
- Fix: `HorseOmahaLimpReraise.ts`: a strong first-in hand limps and re-raises the isolation, priced on his own isolation rate, in position or with a rundown.
- Guard: `anOmahaLimpReraiseVsIsoRaiser.law.test.ts`, `aLimpReraiseIsAReferenceReturn.guard.test.ts`. Bypass: 10 tests fail.
- Gaps: the law is synthetic plus seeded states; the real-node replay was vacuous (owed from live people reads). Not closed: no audited node exists yet.

### omahaAcesReraiseWhenCommitted (PR #12423)

- Symptom: aces facing a 3-bet or more in the commit zone (the pot re-raise leaves at most the pot behind) were flat-called 22.7% +/- 2.3 (PLO4, n 321) and 24.0% +/- 2.1 (PLO5, n 417); 69 commit-zone calls in the 7.8 hours before the switch-on, 0 in the first hour after it.
- Why: no rule asked whether a call of aces leaves a stack that can be played behind; the preflop chain kept the call where the re-raise commits the stack. Class K6.
- How it got there: the measured aces re-raise (`omahaAcesReraiseMeasuredRule`) prices the raise against the call by frequency, not by commitment.
- Fix: `HorseOmahaAcesCommittedReraise.ts`: a final call of aces in the commit zone becomes the pot re-raise (the all-in when it is the stack).
- Guard: `anOmahaAcesReraiseWhenCommitted.law.test.ts` "in the decision (seeded census): every call of aces that the committing re-raise replaces becomes a re-raise the validator admits". Bypass: fails.
- Gaps: the census is seeded synthetic states, not recorded nodes; it reaches the decision, so it is kept as is.

### omahaAcesFoldReraisesWhenCommitted (PR #12437)

- Symptom: in the memory-on replay of 2,488 public aces decisions the serving engine folded aces in 33 commit-zone decisions (PLO4 17, PLO5 16; 28 heads-up); live after the call twin went on, 3 commit-zone folds in the first hour.
- Why: 30 of the 33 came from the V7 preflop intent "raises >= 3: jam or fold on true premiums" (`HorsePreflop`: the aces' strength percentile under the jam and call bars, or the call over 30% of the stack), 2 from the V38 preflop all-in price refusal. Class K6.
- How it got there: the V7 intent's premium bar treats aces with weak side cards as non-premium at three raises.
- Fix: a heads-up final fold of aces in the commit zone becomes the pot re-raise when the share still to put in is at most the measured aces equity floor (0.470).
- Guard: `anOmahaAcesFoldReraisesWhenCommitted.law.test.ts` (the rule function on synthetic states).
- Gap (closed in this change): the seeded census asserted `raised >= 0`, so it passed with no fold ever reached; with the HorseLogic gate replaced by `false` all 10 tests passed. Added "the fold twin reaches the engine decision": the public shape of 30 of the 33 recorded folds (the Horse 3-bets, then faces a 4-bet heads-up), where the engine folds the aces with the option off (asserted) and the option turns the fold into the re-raise through `HorseLogic.decide`, with its receipt and a validator-admitted amount.
- Gap (closed in this change): the law's cost test measured 1 warmup and 3 timed rounds instead of the helper's 3 and 15, so one stall on the loaded shared Mac decided the minimum (ratio 1.63 to 1.69 against a limit of 1.5 on three of five runs on 2026-12-01, 0.95 to 1.07 otherwise). It now uses the helper's defaults; the limit is unchanged.

### omahaRaiseFoldIsPeopleMeasured (lead-12 lane value, ships dark)

- Symptom: Horse heads-up flop raises against people lose -45.54 +/- 4.23 bb a raise at zero equity (n 607); the raise prices folded people at the equilibrium share, while people fold 20.4% to single-raised flop raises (equilibrium 29.5%), 34.5% on the turn (25.8%), 42.9% on the river (24.3%) and about 50 to 66% per multiway answerer (about 30%).
- Why: every Omaha raise price (flop X / (P + A + X), turn/river 1 - price, sampled fold to a bet x fixed scale) had no people level between the opponent's own record and the equilibrium anchor. Class K2 (an anchor read as a measurement).
- How it got there: the flop raise price (2026-11-26) compared the equilibrium with people's flop answers by size only (26.7 to 37.0%, all pot types pooled) and found them within one standard error; the pot-type and street split was never measured.
- Fix: people's measured fold to a raise by street, heads-up or multiway, pot type, size and position (HorseOmahaPeopleRaiseFold.ts), shrunk level by level to the equilibrium, in all three prices behind the option (default OFF; Evidence NOT MET: price and realised raises disagree at the non-nut and draw cells, so the owner rules stay).
- Guard: `HorseOmahaPeopleRaiseFold.law.test.ts` (fails when the flop price ignores the leg on real nodes; the engine reaches the leg on tables and Lightning in both looks), `anOmahaRaiseFoldIsPeopleMeasuredIsFast.law.test.ts`.

## Opponent Records

### omahaOwnRecordReadsLongWindow and holdemOwnRecordReadsLongWindow (lane INFRA, 2026-12-01)

- Symptom: a person who makes a given bet a few times a month never has an own record, so every option that reads the bettor's own record first (own record, then people, then the anchor) falls to the people cell for him; lead-9 (NLOF2) could not build a three-way river own record ("the record can never form"), and several accepted residuals rest on it. Measured Nov 24 - Dec 1: 134 Horse decisions a day facing a person's first bet read an empty own cell; a 30-day window fills 44 a day of them (90 days: 46).
- Why and how it broke: `HorseOmahaBetRead` (2026-11-20) and `HorseHoldemBetRead` (2026-11-27) were built "memory only, rebuilt at every boot ... so it needs no table and no migration", on the boot read of `HorseExploitHydrator` (`EXPLOIT_HYDRATION_WINDOW_HOURS` = 72, a window chosen in October for the decayed maniac read, whose 30-hand half-life makes older hands immaterial). The bet records keep raw counts with no decay, and their rare cells need weeks, so the 72-hour window that was right for the first reader became the binding limit of the later ones; no record stated its window, so nothing showed it.
- Fix: a LONG LAYER kept at the source: the learners' own per-hand increments in `horse_own_record_hands` (migration 20261201164409; written by the owning worker, back-filled by `server/scripts/horse-own-record-backfill.ts`), loaded once per worker for hands older than the boot read, each at its age weight 2^(-age / half-life), and added cell by cell only inside the options' frame; a read from it states its window. Settings `horse.opponentRecordWindowDays` (default 3 = today) and `horse.opponentRecordHalfLifeDays` (30). Default OFF; Evidence NOT MET until graded.
- Guard: `server/src/engine/anOpponentRecordLongWindow.law.test.ts` (flag-off identity with a loaded layer, the ON equivalence that fails when the frame is bypassed, the half-life weight, no double count, the decay-clock refusal, the row codec) and `server/src/engine/anOwnRecordLongWindowReadIsFast.law.test.ts`.
- Gaps: the hold'em record keeps heads-up river cells only, so a three-way river own record still has no cell to fill (a new cell is a decision change, not a window); the long layer is loaded once per worker boot (a changed window or half-life takes effect at the next boot); rows are never deleted (about 1,000 a day).

## Process Defects

### P1. The shadow stage recorded person=false before checking (PR #12456)

- Symptom: 6 of 24 people-present commit-zone aces calls did not change in the aces shadow (the replay expected all to change); the stage reported "backlog 70,211 person 0".
- Why: the shadow re-decision runs only on an idle worker and is dropped as backlog when a request is pending; both backlog paths recorded person=false BEFORE checking for a person, so people-present skips were invisible; the stage also compared against the fast look only.
- Fix: 2a7944387c58: the person flag on backlog skips and a second-look-moved counter (telemetry only).
- Guard: `server/src/engine/horseDecision/aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts` ("work queued behind the decision: the staged re-decision is dropped, never run in front of it"; "a second look that answers differently from the fast answer the stage compared against is counted"). Revert of the workerRuntime hunk: 2 tests fail.
- Gaps: none.

### P2. A JSON table missing from server/tsconfig.emit.json (caught by CI in PR #12454)

- Symptom: CI "Compile the engine and contain a real build OOM" failed: `HorseOmahaV38PeopleFoldTables.json`, imported by `HorseOmahaV38PeopleFold.ts`, was not a files root of `server/tsconfig.emit.json`.
- Why: the emitter is noResolve, so it emits only the files it lists. The lane precheck compiles `tsconfig.emit.json` with --noEmit, which passes under noResolve, and vitest resolves the JSON from source.
- Guard: `server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts` (since #11526, 2026-11-20) is exactly this condition in the server suite, and `tests/operations/engine-build-resource-proof.test.py` checks it in hosted CI. The first change of this record added a second law for it (`everyRuntimeJsonImportIsAnEmitRoot`, #12460) without seeing the first; the second change retires that duplicate.
- Why the existing law did not stop it before the push: it reads files, so the pre-push hook's related-test selection does not pick it for a changed source file, and the lane precheck's gate list did not name it. Fix: the lane precheck runs it (2026-12-01).
- Gaps: none in the repository; a lane precheck that omits it repeats the miss.

### P3. 530 lane scratch files committed into a PR (PR #12430)

- Symptom: #12430 (and #12437 stacked on it) carried 530 files under `l11-bluff/tmp/pre/node-compile-cache/`; the lead caught it by reading the file list before the merge job.
- Why: the lane kept its scratch folder inside its worktree and pointed TMPDIR there for the pre-push run; Node wrote its compile cache under TMPDIR; a whole-tree add staged it. Nothing in the repository refused it.
- Gap (closed in this change): `.gitignore` ignores a root lane folder (`/l[0-9]*-*/`) and every `node-compile-cache/`; `tests/no-lane-scratch-is-tracked.law.test.ts` fails if any tracked path is lane scratch.

### P4. An acted receipt whose consumer string did not name its option (PR #12454)

- Symptom: the generated acted-receipts table gave omahaFlopTurnBluffIsLinePriced source "unknown"; the lane's table had been hand-written as "ledger".
- Why: `HorseOptionActedReceipts.optionActedReceipts` attributes a receipt to an option only when the ledger receipt's consumer string names it; the new receipt's consumer did not.
- Guard: `server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts` ("holds for every option the registry holds today"; "the watch's table is the ledger derivation") failed in the lane precheck before the push: the guard worked.
- Gaps: none. Never hand-edit `scripts/ops/horse-option-acted-receipts.json`; regenerate it (`npx tsx scripts/gen-horse-option-acted-receipts.ts` from server/).

### P5. A replay script imported another lane's checkout (audited rows 0 / 0)

- Symptom: a lane replay re-decided with an engine imported by absolute path from another lane's worktree; its audited rows read 0 fixed / 0 newly wrong.
- Why: the script lived outside the repository and named its import by absolute path, so it ran without an error against code that was not under test.
- Gap (closed for repository code): `tests/repo-code-imports-only-inside-the-repository.law.test.ts`: no tracked file under server/src, server/scripts or scripts/ imports by an absolute path, a file: URL or a relative path that leaves the checkout; since the second change also no grade, replay, audit or league file imports from a path built from a variable (the lane replay imported `${WT}/server/src/...`, the checkout named in an environment variable).
- Gap (not closable here): scripts kept in lane folders are not in the repository. The lane rule stands: run every replay from inside the worktree under test, and commit a replay tool once it is used for a grade (the memory-on replay was committed in the second change, see P6).

### P6. A grading replay built opponent records from shown hands only, with opponent memory OFF (lead-10 "replay flaw")

- Symptom: the PLO flop c-bet over-fold (+2.69 / +2.30 bb per bet), E's double count and E's re-raised key were invisible with memory off; memory-off grades passed options that over-called with memory on.
- Why: the production engine learns every opponent's public actions (HorseMind, the bet-read learner); a replay that builds records from shown hands, or none, does not reproduce production.
- Guard: the lane grading law (lead-10): every grade includes a memory-ON real-node replay with the production-shaped learner.
- Gap (closed 2026-12-01, second change): the replay is in the repository. `server/src/benchmark/MemoryOnRealNodeReplay.ts` (from `l10-plx/src/replayD.mts`) holds the as-of opponent history, the bet-read learner fed as production feeds it (`productionBetReadHandOf`: every hand; the showdown list built from the players who never folded, a live player not shown listed as mucked) and the replay of a job per arm; `memoryModeOf` refuses a run without both memories unless memory-off is asked for by name, and every output's first line names the mode (`meta.memory`, `meta.betRead`). CLI: `server/scripts/horse-memory-replay.ts` (run from server/ in the checkout under test). Guard: `server/src/benchmark/MemoryOnRealNodeReplay.test.ts`: a give-up with no card shown is learned (a shown-only feed drops it), a live player who did not show is listed as mucked, a day is learned only two days after it, a run without memory is refused unless asked by name, a memory-on run stamps its mode and learns up to each decision, and a decision without its recorded time is refused rather than replayed without memory. The lane precheck runs it.
- Still open: a grade written from a lane script can still choose memory off; the rule that a grade cites a `meta.memory: on` replay line is the lane grading law, not a repository law.

### P7. Unit mismatch and double counting (E and the river pot type)

- Covered per option above (#12345, #12347, #12428), each pinned by a law that fails on revert.
- Why one repository-wide law cannot be written today (checked 2026-12-01 on f055146634b8): no function sees both keys. The bettor's record is built in `HorseOmahaBetRead` (`omahaBetReadOwnCellOf`: user, variant, street, size bucket, line, hidden flag, speed) and read in `HorseLogic.ts`, which hands the prior modules only a count pair (`record: { shown, value }`). The people side is built by other functions with other key types (`omahaPeopleNonTop20` and `omahaPeopleRiverRegionCell`: street, size, raise, multiway, hidden; `omahaRiverPotCell`: pot type; the turn line cells: flop line). `omahaPeoplePriorRecordRatio` divides by whatever `pNT` its caller passes. A law of the form "built by the same key function" needs both sides to be values of one key type made by one builder and carried with the record, which is a change to decision code (the record type and every caller); this lane changes no decision code. What pins it now: per option, a test that an average person's record (his rate equal to people's in the record's own unit) leaves the cell where it is (`anOmahaRiverBetPriorIsPotTypeSplit.law.test.ts`), and that a correction does not double count (`anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts`). The refactor that would make the law expressible: a `PeopleCellKey` type built once from the public node and carried with the record, and `omahaPeoplePriorRecordRatio` taking the key instead of `pNT`.

### P8. Switch writes through wrappers that bypassed the evidence preflight and the records step

- Symptom: 34 switch writes after audit #211 left `docs/horse-option-switch-state.json` at audit #210 (2026-11-27T19:22Z) while production reached #244: 10 authority-doc State tokens were wrong (for example `omahaAcesReraiseWhenCommitted` OFF against LIVE ON #243), 7 live-ON docs had no State token, and five options were live ON while their cited authority file said "Evidence NOT MET" (WIRING, `l12-wiring/BUILD.md`, 09:50Z and 09:58Z Dec 1).
- Why: lane wrappers called the database function `fn_ca_horse_option_switch_set` directly. The switch tool's evidence preflight (AUTHORITY_EVIDENCE_NOT_MET) and its records step live in `scripts/ops/horse-option-switch.mjs`, so a direct call skipped both; the law that compares authority docs with the live switch passed only because the snapshot it read was itself stale.
- Fix: PR #12461 (docs: the snapshot rebuilt at audit #244 with the tool's own pure functions, the State tokens corrected, the five live options' evidence recorded) and the gate PR #12463 (branch `agent/plo-lead12-01BNteGY/wiring-gate`, migration 20261201101524: the database refuses an `on` write whose authority file it has not read as "Evidence MET", and an executed `set` always runs the records step).
- Guard: the database check of #12463 (it cannot be bypassed by a wrapper, because the wrapper calls the same function) and the tool tests of #12463 (`tests/unit` horseOptionSwitchCli and horseOptionSwitchRecordsPr).
- Gap: the records step still writes a PR; a snapshot can lag production between a write and that PR's merge. Owned by WIRING.

### P9. Pair dependencies lived only in declarations

- Symptom: four options were graded only with other options on, and their declarations said "never ON alone", but the engine and the switch allowed each alone: B `omahaTurnFacingBetPriorIsLineSplit` acted heads-up without A (its heads-up bars failed alone), R `omahaRiverBluffRollIsPriced` could act without C (R alone failed its cards), E needed B as well as A, and the aces fold twin needed the call twin.
- Why: a dependency between options was a sentence in an off-repo declaration and an authority file, not a condition in code; nothing read it.
- Fix: WIRING's pairs change (branch `agent/plo-lead12-01BNteGY/wiring`, commit b1e1bb77, lead-12 ruling 2026-12-01): in the engine B needs A, E needs A and B, R needs C, the aces fold twin needs the call twin; the shadow stage passes each child's parents as companions; the switch tool refuses PAIRED_PARENT_NOT_READY and PAIRED_CHILD_STILL_UP. Flag-off with production's rows: 0 differences in 28,000.
- Guard: `server/src/engine/aPairedOptionActsOnlyWithItsParents.law.test.ts` (#12464: the shadow stage re-decides each child with its parents true, so a child's shadow measures the pair; the engine behaviour of each pair is pinned in the child's own law file: `anOmahaTurnFacingBetPriorIsLineSplit.law.test.ts`, `anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts`, `HorseOmahaBluffRollIsPriced.law.test.ts`, `anOmahaAcesFoldReraisesWhenCommitted.law.test.ts`) and the switch tool tests in `tests/unit/horseOptionSwitchCli.test.ts` (`PAIRED_OPTION_PARENTS` in `scripts/ops/horse-option-switch-lib.mjs`: parent before child, child down first). The database set function enforces the same order once migration 20261201194358 (PR #12509) is installed.
- Database (2026-12-01, lead-12 worker CRON, migration `20261201194358_the_horse_option_switch_keeps_paired_options_in_order.sql`): the delivery wrapper (`switch-l8.sh`) calls `fn_ca_horse_option_switch_set` directly and never read the pairs table. Its dry run of R's ON passed preflight with C in shadow, and only the authority file stopped it. The set function now applies the same rule as `checkPairedOptionOrder` for every writer, under one advisory lock (`ca_horse_option_switch:pairs`). A follower goes on/on_shadow only while every leader is on/on_shadow, and shadow only while every leader is shadow or up. A leader goes off only once every follower is off, and shadow only once no follower is on/on_shadow. A rollback of both stays possible: follower first in two calls, or both in one `DO` block, follower first. The pairs live in `public.fn_ca_horse_option_pairs()`. `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` fails the build when that list and `PAIRED_OPTION_PARENTS` differ, when the set function loses the rule or its lock, or when the two rules disagree on any pair and state (4 x 4 x 4 cases, both sides). The install refuses if a live row already breaks the order.
- Gap: a new pair must be written into both lists (the unit test fails the build until it is). A declaration alone still enforces nothing.

### P10. The rollback reader's stale state list and name-pattern over-match

- Symptom: the 1 AM rollback read (READ-0101CT) reported 27 "acted receipts while SHADOW" for the aces option; the lead ordered a hand-by-hand check; the double count of changed shadow counters read 51 instead of 30.
- Why (VAL2, `l12-val2/BUILD.md`): the reader matched receipts by a hand-written regex per option, and the aces regex also matched the base-engine receipt `omaha_reraise_by_position_aces_committed` (a pre-existing V94 rule); its changed-counter regex matched both `_changed` and `_changed_person`; it read switch states only for a hard-coded option list, with `updated_at` as the only transition (no history, no worker pickup lag).
- Fix (lane script `l12-val/rollback-read.mjs` with `state-attrib.mjs`): states and transitions from the switch audit, the pickup span from the workers' `option_switch_<opt>_<state>_seen` rows, acted names from `scripts/ops/horse-option-acted-receipts.json` (the ledger derivation), exact counter names with the person counters as subsets, and a self-check header.
- Guard: the reader is lane tooling; its acted names come from the table guarded by `server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts`.
- Gap: the reader is not in the repository, so no repository test pins it. Committing it as an ops script with a fixture test is the closing step.

### P11. The audited-replay base arm lacked #12116, so its changes were charged to another option

- Symptom: the repository replay rows of `omahaRiverBetPriorReadsHisFrequency` read "fixed 0 / newly wrong 1" on both sets, and the option was kept ON as Evidence NOT MET.
- Why (REGRADE, `l12-regrade/BUILD.md`): in the lane replay the base arm `off` was the OLD switch rows without `omahaFacingBetPriorIsPeopleMeasured` (#12116), and the scored arm added #12116 and the option together. The one newly wrong decision was #12116's change (receipt `omaha_people_prior_priced`); the option itself changed 0 audited decisions (arm with the option against arm with #12116 only: identical on every node of both sets, 869 and 2,697 decisions).
- Fix: re-graded as served (base = the live rows, which carry #12116) and the authority doc corrected on WIRING's docs branch.
- Guard: `server/scripts/audited-node-option-replay.ts` and the scorer declare each arm's option set (the README's replay rule); the scorer cannot tell whether the base arm is the serving set.
- Gap (open): no check compares a replay's base arm with the switch rows that were live at the time. Closing step: the replay reads the live switch snapshot as its base by default, and the row records the snapshot's audit id.

### P12. The hand audits could not grade a Horse's preflop fold although its cards were recorded

- Symptom: the 96-hour WooWoo audit (`l12-woo96`, 2026-12-01) left 4,402 Horse preflop folds ungraded ("no own cards stored"), and earlier audits graded folds only at node level ("no single fold can ever be called a mistake").
- Why (PREFLOP, `l12-preflop/BUILD.md`): the cards were never missing. Since 2026-11-20 19:12Z every Horse's dealt cards for every hand are kept in the private Horse dealt-cards table (migration 20261120014240, #11511), written after the hand is accepted, Horses only, service role only; on 2026-11-30 it held 1,051/1,051 NLH, 666/666 PLO4 and 3,871/3,871 PLO5 Horse seats of people-present cash hands. The PLO and Hold'em hand audits, and the lane extractors built on them, read only `hand_history.hole_cards` through the showdown list and `ca_hand_facts.hole_cards`, which is null unless chips went in. Only the Horse Decisions daily grade read the table, and the privacy law admitted only that reader, so nobody noticed the audits were the gap.
- Fix: `scripts/ops/horse-audit-own-cards.mjs` is the one opt-in reader (`--horse-own-cards` on both audit CLIs): its SQL re-joins `profiles.is_horse`, the parser keeps only seats the hand marks as Horses, and the cards are the hero's cards in the grade of that Horse's own decision only (never shown cards of the hand, never an opponent's range or hindsight); graded rows carry `cards_from` = `own` or `shown`. Re-grade of the 4,384 WOO96 folds: CORRECT 3,693, ACCEPTABLE-CLOSE 639, MISTAKE 52 (80 bb in all): the ungraded folds hid no material leak.
- Guard: `tests/horse-audit-own-cards-are-horses-only.law.test.ts` (no table name without the option; is_horse join; person entries dropped; own cards never become shown; a preflop fold is graded exactly with the option and stays node-tier without it; mutation-checked: dropping the join, the Horse-seat filter, or either audit's use of the own cards, or leaking own cards into shown, each fails it) and `tests/horse-dealt-hole-cards-stay-private.law.test.ts` (admits exactly this second reader, pinned to the read-only route).
- Lesson for every audit: before calling data missing, check the private Horse tables the engine already writes (`git grep` the migration names) and say which table and reader was checked.

### P13. The measuring instruments misled four build cycles (the hand audit priced one street; the replay scorer read verdicts only)

- Symptom: four build cycles of the flop and turn line price (L, L2, L3, L4, Nov 29 to Dec 1) failed the audited-decision replay on newly-wrong counts that were not real, and WOO96 (Dec 1) listed 2,301 flop and turn "missed bets" worth +41,021 bb by the audit's price that realised bet-minus-check in the same cells did not show; RR-TURN found the audit's best action was a raise on 56 of 63 turn folds.
- Why, instrument one (the PLO hand audit, `scripts/ops/horse-hand-audit-omaha-lib/grade.mjs`): every option was priced on ONE street. A bet collected its fold equity now; the check and call branches got no later-street value at all (the code said so in a comment and reported such verdicts as OPPORTUNITY, but lanes read them as mistakes). A Horse's raise was priced with `rfold`, which counts every responder after ANY raise when a person is live, so Horses folding to people's raises sat in the people cell (Nov 20-24: people folded to a Horse's PLO5 flop raise .289, n 90, against the cell's .323; turn .429, n 42, against .487).
- Why, instrument two (the replay scorer, `server/src/benchmark/AuditedDecisionReplay.ts` `scoreReplay`): placed sources were scored verdict-only by design (2026-11-20), and the lane placer (`plo-postflop/src/build-job.py`, outside the repository) dropped the audit's EVs. A change away from a check the audit judged CORRECT only by its tolerance counted as newly wrong even where the audit's own price preferred the bet (26 of 29 L2F newly-wrong nodes; under 5 bb no option can differ by more than the 1 bb tolerance, so every change there could only score newly wrong).
- How it got there: the audit was built to list mistakes against people quickly (one street, measured fold rates) and its OPPORTUNITY class carried the caveat; the scorer was built for audits without prices; the placer that joined the two lived in a lane folder, so no reviewer saw that it threw the prices away.
- Fix (2026-12-01, worker SCORER2): the audit keeps its one-street result byte for byte (every old column and verdict) and adds a two-street price beside it (`two` in gradeDecision; csv columns verdict2, cost2_bb, raw_gap2_bb, best2, ev_taken2_bb, ev_best2_bb, mtype2, mclass2, options2) plus `realised_bb` (what the decision realised from there on, public results only, in the audit's EV unit). The two-street price values every flop and turn option on the same footing: the current street, then the next street from the pot and equity the option leads to, with the opponents' measured continuation read in the line the option leads to (`pop.mjs` c2| cells: bet when checked to, bet first, bet size, fold to a Horse bet, raise against a Horse bet, fold to a Horse raise; game, street, heads-up or multiway, pot type, line x / b / r) and the position's realisation share; a Horse raise reads the measured fold of responders to a HORSE raise. The placer is committed (`scripts/ops/horse-hand-audit-omaha-place-nodes.mjs`, same placement as build-job.py: the daily set's nodes and job file are identical apart from the new field) and writes the audit's prices per node (one-street and two-street EVs of check, call and fold and EV grids for bets and raises in the replay's amount unit). The scorer reads them and adds a PRICED judgement per arm (FIX when the new action is priced above the old one by more than the node's tolerance, NEWLY WRONG when below by more than it, neutral otherwise), printed after the verdict-only line. The verdict-only count, the repository law (newly wrong <= fixed) and the lane bar are unchanged.
- Guards: `tests/unit/horseHandAuditOmahaTwoStreet.test.ts` (the one-street result is identical with and without the two-street block; the two-street raise fold cell counts only responders to a Horse raise while the one-street cell counts a Horse folding to a person; the csv keeps its old columns in order; the placer places every tier-A postflop row and its prices read the recorded action at the audit row's own one-street EV) and `server/src/benchmark/AuditedDecisionReplay.test.ts` (the verdict-only counts are identical with and without prices; FIX / NEWLY WRONG / neutral / unpriced on both models; grid reading; malformed prices refused with the reason).
- The continuation is the play as MEASURED, not the best later play: on the next street the Horse bets with the Horses' measured rate in that line at their measured size, the opponent bets and folds at his measured cells. A first version that credited every continuing line with the best of the audit's three bet sizes (people fold about .78 to a Horse's big river bet) was rejected by its own validation against realised chips on the WOO96 set (23,844 decisions): it doubled the "folded too strong" claims (42,076 bb against 17,038 +- 1,478 realised, where the one-street price agreed: 17,094 against 16,447 +- 1,277) and priced turn calls out of position in single-raised pots at +25.25 bb against -12.32 +- 10.87 realised.
- Limits stated, not hidden: the next street uses today's equity (no next card is dealt) and carries a narrower range's equity as a measured ratio; a realised comparison is band-matched by equity inside each cell but cannot remove every selection effect. The validation tables and every cell where the two-street price still disagrees with realised results are in the SCORER2 lane folder (`l12-scorer2/VALIDATION.md`) and in the PR description.
- Gap (open): the bar a lane applies to the priced judgement is the lead's ruling; until then the verdict-only count decides and the priced reading is information.

### P14. An option staged in shadow whose authority file the switch gate would refuse (omahaRiverBluffRollIsPriced)

- Symptom: `omahaRiverBluffRollIsPriced` (R) went to shadow at audit #251 (2026-12-01T16:41:53Z) while its authority file still opened with "**State: OFF** (dark) ... no switch row". Its "Evidence MET for PLO4 and PLO5 as the pair ..." sentence was the SECOND paragraph. The ON kit's dry run (lead-12 worker CRON, `l12-cron/dry.log`, 19:24Z) was refused: "does not state Evidence MET in its status paragraph". The repository parser (`parseAuthorityDocEvidence`) answered `none` and an emulation of the database rule gave the same refusal. The same sweep found `omahaAcesFoldReraisesWhenCommitted` still saying SHADOW after it went ON at audit #246.
- Why: (1) the file was written on 2026-11-29 (#12437) when nothing read the paragraph a claim sat in. The gate of 2026-12-01 (#12463, migration 20261201101524) reads only the first paragraph under the title, and nothing re-read the existing files against that rule. (2) The records sweep #12461 rebuilt the snapshot at audit #244 and checked State tokens plus the evidence of the five options that were live ON. At #244 R had no row, so "State OFF" was correct and its evidence was never in scope. (3) The shadow writes after #244 (#245 to #251) were made through the delivery wrapper with no records step (P8's open gap), so the snapshot stayed at #245 and the drift law compared the docs with a stale copy. (4) No law asked whether an option that acts or is staged states its evidence where the gate reads it: the drift law reads only the `**State: ...**` token.
- Fix (lead-12 worker CRON, PR on branch `agent/plo-lead12-01BNteGY/cron`): R's status paragraph now carries both the State (SHADOW since audit #251) and the evidence sentence (unchanged wording: MET as the pair, NOT MET alone). Repository parser `met`; the emulated database rule finds MET for both games. The aces fold twin's State says LIVE ON since audit #246. `omahaBarrelPlanRollIsPriced` (#12467, no row yet, ON pending with the PLO5 scope of settings v21) had the same shape: "**Evidence MET for PLO5; Evidence NOT MET for PLO4 ...**" was its second paragraph. The two paragraphs are now one, with the wording unchanged; the database and the patched delivery wrapper read it as MET for PLO5, inside the published scope. Docs whose evidence sentence still sits outside the status paragraph and that have no acting row: the NOT MET options `omahaFlopTurnBluffIsLinePriced`, `omahaFlopTurnBluffRollIsPriced`, `omahaStrongHandCheckIsPriced` and `omahaTurnCheckedFlopRecordIsLineCell`. The law below makes each one join its paragraphs before it can take a shadow row. The snapshot was rebuilt from the live rows at audit #251 with the tool's own pure functions (`snapshotFromRows`, `formatSwitchStateSnapshot`). No evidence verdict changed.
- Guard: `tests/an-acting-option-states-its-evidence.law.test.ts` reads the committed snapshot (deterministic, never the database). It fails when an option with a row in shadow, on_shadow or on has an authority file whose status paragraph states no "Evidence MET" / "Evidence NOT MET", or whose State says OFF (`findActingAuthorityDocsWithoutEvidence` in `scripts/ops/horse-option-switch-lib.mjs`). Four live-ON files written before the gate read the status paragraph (`omahaBlanketRowsOffInPlo45Cash`, `omahaOpponentLifetimeHud`, `omahaValueSizeIsUnreadable`, `vpipFloorLimpOnly`) form a closed list that may only shrink, because giving them an evidence sentence is a verdict, not a records fix. Mutation check: putting R's old file back fails the law with R named.
- Follow-up 2026-12-02 (PLO-OWNER lead-13 worker KIT, branch `agent/plo-lead13-01TLQer8/kit-docs`): the four NOT MET files named above now open with one status paragraph that carries their State and their evidence sentence (wording unchanged; every one still parses `not_met`, no verdict changed), so none of them can be refused a watch-only row for the P14 shape. `omahaHiddenBetsArePricedAsGiveUps` (E) went from shadow to off at audit #252 (2026-12-02T21:26:21Z, lead-13 ruling: Evidence NOT MET, so the gate refuses its ON and the watch-only slot is better used); its file says State OFF with the ruling and the snapshot was rebuilt from the live rows at audit #252. Noted, not changed: the per-game reading (`parseAuthorityDocEvidenceGames`, the same rule as the database function) answers `none` rather than `not_met` when every claim in the status paragraph is a per-game NOT MET (four files, among them `omahaFlopTurnBluffIsLinePriced`); both answers refuse an ON write, so no gate decision changes.
- Follow-up 2026-12-03 (lead-13 worker KIT, branch `agent/plo-lead13-01TLQer8/kit-docs2`): `omahaTurnBetPriorIsPotTypeSplit` (#12558) merged with the same shape ("Built ..." first, "Evidence MET for PLO5; Evidence NOT MET for PLO4" second, so the gate read none). Its State/evidence paragraph now comes first, wording unchanged; the per-game reading is MET for PLO5, inside the scope 5 that settings v22 is to publish. No verdict changed.
- Gap (open): the law sees a shadow write only once the snapshot records it. A wrapper write with no records step (P8) still leaves the snapshot behind until the next records PR. The delivery wrapper should run the records step after every write.

### P15. A verdict class total is not chips lost (selection on the price's own error)

- Symptom: after the two-street price (P13), the PLO hand audit still claimed about 4 times more for its "missed bet" class than the same decisions realised against matched alternatives (96-hour WooWoo set: 50,051 bb claimed against +13,030 +- 2,083 realised; one-street 54,609 against +4,954 +- 2,142), "missed raise for value" and "called too light" had the wrong sign against realised chips, and lanes and handoffs quoted class totals (for example "+41k bb of missed bets") as chips the Horses lost.
- Why (SCORER2 job B, 2026-12-01, graded FAIL): a verdict class is a SELECTED set. A decision enters it when the best of four or five priced options beats the taken action by more than the tolerance, so every member was chosen partly on the price's own error (the maximum over options plus a threshold), and the alternative is never observed for that hand. The job measured the realisation of every branch from realised chips and priced the taken action with it: the LEVEL became right (the calibrated price of the taken action was within 2 SE of realised in 33 of 38 street x action x equity-band cells on the 96-hour set), yet every class stayed inflated on that set and on the held-out Nov 20-25 set (3,556 hands, 27,924 decisions: "missed bet" 32,185 bb claimed against +8,979 +- 1,396 realised). A per-branch calibration cannot remove a selection effect. The calibrated price was not shipped.
- Rule (lead-12 ruling, 2:00 PM CST Dec 1): a verdict class total is never quoted as chips lost; only a matched realised number is (the realised alternative-minus-taken in the same cell and equity band, with its SE). The audit's report says so at its top (owned by the noise-corrected-gap change that follows this one).
- Fix in progress (SCORER2 job C): each priced gap is reduced by its own standard error (equity sampling, measured fold cell, realisation cell) before the tolerance test, in new columns, graded on hands the build never saw (bars hashed before building).
- Guard: until job C passes its grading, class totals are information about where to look, not evidence; the accepted replay bars (verdict-only law; fold to call priced one-street 2x; check to bet priced two-street 2x plus the realised bars; no priced credit for call to raise or resizes) stand.

## Gaps Closed In This Change

1. `anOmahaPeoplePriorCountsHiddenBets.law.test.ts`: the option at the engine decision on real turn nodes (fold to call only; re-raised pots unchanged).
2. `anOmahaMultiwayRiverBluffIsPriced.law.test.ts`: the three-way river bluff at the engine decision on real three-way river nodes.
3. `anOmahaAcesFoldReraisesWhenCommitted.law.test.ts`: the fold twin at the engine decision on pinned engine folds (the census no longer stands alone with nothing reached).
4. (retired in the second change as a duplicate of `server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts`, which the lane precheck now runs).
5. `tests/no-lane-scratch-is-tracked.law.test.ts` and `.gitignore`: lane scratch cannot be tracked.
6. `tests/repo-code-imports-only-inside-the-repository.law.test.ts`: repository code imports only from its own checkout.
7. `tests/the-root-cause-record-names-live-guards.law.test.ts`: this file keeps the method, names only test files that exist, and keeps a section for every option it lists.
8. Second change (2026-12-01): `server/src/benchmark/MemoryOnRealNodeReplay.test.ts` with the committed memory-on replay (P6); `server/src/engine/everyOmahaRandomBetDrawIsDeclared.law.test.ts` (rolled bluff sites); the imports law refuses a variable path in grade and replay tooling (P5); the lane precheck runs the new laws and compiles at 8 GB.
9. Third change (2026-12-02, lead-13 worker KIT, hardening audit of the PRs merged on 2026-12-01, `plo-lead7-01TLQer8/l13-kit/HARDENING-MATRIX.md`): sections for `omahaFlopTurnBluffIsLinePriced` and `omahaBarrelPlanRollIsPriced`; P9 names its guard; P17 with `tests/an-on-option-names-its-changes-per-hand.law.test.ts`; `tests/the-root-cause-record-names-live-guards.law.test.ts` now also fails when an option section heading is dropped from its covered list or a covered option loses its section; P18 with `.github/workflows/the-pair-list-matches-main-on-the-merge-result.yml` and `tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts`.

### P16. Re-pricing re-raised flop folds with the current flop verdict over-calls (omahaReraisedFlopFoldIsPriced v1 #12472, v2)

- Symptom: the fold leak in re-raised PLO flops is real on matched realised chips (WOO96: one pair at 0.45-0.60 audit equity, calls +67.1 +/- 26.1 bb n 109; two pair +94.4 +/- 45.1 n 26). Re-pricing those folds with the flop facing-bet verdict over-calls: PLO5 heads-up fold 33.3% -> 19.0% against a 40.7% break-even on the memory-on replay; value-only flop bettor at six-max -7.60 +/- 5.57 bb/100 (86 divergent).
- Why: the verdict's value shares are stated, not fitted, and its realization is fitted on the Horses' own calls (circular, see omahaFlopFacingBetEv); its call is right on average where the edge is wide and wrong at the margin. v2 gated the call on an error built from the n of every measured input (people cell, realization fit, equity sample); those n are large, so the gate removed almost nothing (428 of 448 changes kept; 7 of the 8 audit-best-fold calls remained). An n-derived error gate cannot see model error.
- Guard: the option ships dark (Evidence NOT MET, both games, both fields); `anOmahaReraisedFlopFoldIsPriced.law.test.ts` pins fold -> call only and the v2 error test.
- Open: fit the value share and the realization for the folded classes (one pair, two pair in re-raised flop pots) on realised chips, people only, then re-price. It waits for the audit noise-correction verdict (December 3).

### P17. Options that change decisions named no change per hand (#12468, #12487)

- Symptom: until 2026-12-01 an option's acted receipts were day counts in the flush telemetry with no hand, so no lane option could be shown acting in a hand a person was dealt into except by replay (WIRING matrix, defect 5). After #12468 added per-hand receipts for the lane's options, the options merged the same day (`omahaFlopTurnBluffIsLinePriced` #12454/#12470, `omahaBarrelPlanRollIsPriced` #12467, `omahaReraisedFlopFoldIsPriced` #12472, `omahaRaiseFoldIsPeopleMeasured` #12499, `omahaTurnBetPriorIsPotTypeSplit` #12505) and `omahaRiverBluffRollIsPriced` still name none, and the receipts scoreboard of #12487 can show them only as counters.
- Why: the per-hand receipt list (`HAND_OPTION_RECEIPT_OPTIONS`, `HAND_OPTION_RULE_RECEIPTS` in `server/src/engine/HorseHandOptionReceipts.ts`) is opt-in per option, and its law checks only that a mapped receipt is recorded and carries no card. Nothing asked whether an option that is switched ON is mapped, so a new option could go ON with no per-hand record (class K9: the guard did not reach the switch).
- Fix (#12468, telemetry only, decisions unchanged): the lane's rule receipts are mapped to their options and new before/after receipts sit at the change sites that had none (the facing-bet verdict change with the input that moved it, the flop people-priced call, the limp re-raise, the VPIP-floor limp fold, the re-raised-pot fold re-raise, the three Hold'em people-priced options); rows only for hands with a person; no seat column. #12487 (`scripts/ops/horse-option-receipts-scoreboard.mjs`, read-only, on demand) reads them per option, per direction, with realised chips and the people-bettor cells.
- Guard: `server/src/engine/HorseHandOptionReceipts.law.test.ts` (closed vocabulary, no card or amount, no await on the turn path; every mapped receipt is recorded); `tests/unit/horseOptionReceiptsScoreboard.test.ts` (scoreboard, SELECT only; mutation-checked in #12487); `tests/a-hand-records-which-horse-option-receipts-fired-in-it.law.test.ts` (nothing writes the table but the hand save). New (2026-12-02): `tests/an-on-option-names-its-changes-per-hand.law.test.ts` fails when an option ON or on_shadow in the committed snapshot names no per-hand change and is on neither closed list (the 57 options ON at audit #251 before per-hand receipts existed; the seven lane options above whose receipt is owed); both lists may only shrink. Mutation check (`l13-kit/hard/mut.log`): taking `omahaFlopRaiseIsPriced` (ON) out of `HAND_OPTION_RECEIPT_OPTIONS` fails it (2 of 4); adding a mapped option to the owed list fails the shrink test.
- Gap (open): the seven owed receipts are engine work (a before/after rule receipt at each change site, mapped in `HAND_OPTION_RULE_RECEIPTS`); `omahaPeoplePriorCountsHiddenBets`, the pressure cap, the river pot-type split and the ten-hand window have no change point of their own (#12468). The law reads the committed snapshot, so it sees an ON write only after a records PR (P8, P14).

### P18. A migration froze the pair list at its base while main added a pair (#12509 after #12505; main red)

- Symptom: from 2026-12-02 22:10:37Z (4:10 PM CST), when #12509 merged, `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` failed on main and on every pull request (Client Unit Tests shard 6). The database pair function `fn_ca_horse_option_pairs()` of migration 20261201194358 held five pairs; `PAIRED_OPTION_PARENTS` on main held six. A writer that calls the database directly (the delivery wrapper) could have switched `omahaTurnBetPriorIsPotTypeSplit` up with its leader `omahaFacingBetPriorIsPeopleMeasured` down. No such write happened (that option has no switch row).
- Why: #12509 (opened 2026-12-01 20:57Z, head 6251a191) copied `PAIRED_OPTION_PARENTS` into SQL as it stood on its base. #12505 merged at 2026-12-01 22:11:11Z and added the sixth pair to `PAIRED_OPTION_PARENTS`. Each PR was correct on its own base. CI checks out the pull request HEAD (`ci.yml`: `ref: github.event.pull_request.head.sha`), not the merge result, and #12509's checks had finished (21:31Z) before #12505 merged, so nothing ran the test on main plus #12509 until main itself. The lead's merge gate (lane tool `merge-gatecheck-l9.sh`) does merge main and the head locally, but it ran only seven server option-gate laws, not this root unit test. Class (K10): a migration freezes a repository list at its base, and the check that compares the two runs only on the base.
- How it got there: the pair list was made single-sourced in the repository (#12464) and then copied into the database (#12509) with a test that compares the copies; a test is only as current as the tree it runs on.
- Fix: #12561 (lead-13, migration 20261202223138, open at this writing): `fn_ca_horse_option_pairs()` returns all six rows; the set function reads the pairs through it.
- Guard (2026-12-02, lead-13 worker KIT): `.github/workflows/the-pair-list-matches-main-on-the-merge-result.yml` runs on every pull request that touches a migration or `scripts/ops/horse-option-switch-lib.mjs`: it checks out the head, merges the current `origin/main` into it and runs `horseOptionPairsMatchTheDatabase` on that merge result, so a PR whose pair migration differs from main's pair list fails before merge whichever of the two PRs merges first, provided its checks run after the other merged. `tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts` pins the workflow (its paths, the merge of `origin/main` before the test, the test file); mutation-checked. For merge time the lead's merge jobs use the lane gate `plo-lead7-01TLQer8/l13-kit/merge-gatecheck-l13.sh` (the l9 gate plus `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` on main + head).
- Gap (open): checks that ran before another PR changed the pair list stay green until they run again; only the merge-time gate (a lane tool) sees that case. The repository setting "require branches to be up to date before merging" would close it; it is a branch-protection setting, not changed here.

## Gaps Still Open

1. P6: a grade may still choose memory off in a lane script; requiring a `meta.memory: on` line in a grade is the lane grading law.
2. P5 for lane scripts: scripts outside the repository are not covered by any law.
3. P7 repository-wide: not expressible without a decision-code refactor (P7 above says exactly why and what refactor would make it a law).
4. Rolled bluff sites: the 3 R8 raise rolls and 7 unattributed rolls are declared in the census, not priced.
5. omahaLimpReraiseVsIsoRaiser: no audited real node exists to pin; the real-node replay was vacuous.
6. P8: a snapshot can lag production between a write and its records PR (WIRING).
7. P9: a new pair is enforced only once it is written into the pairs table and the database pair list (the unit test fails the build until both agree).
8. P10: the rollback reader is lane tooling with no repository test.
9. P11: no check that a replay's base arm is the serving switch set.
10. P13: the two-street price is a model (today's equity carried to the next street); the priced judgement is information until the lead rules a bar on it.
11. P14: the evidence-status law sees a switch write only after a records PR refreshes the snapshot (same root as P8).
12. P15: verdict class totals stay selected on the price's own error until a noise-corrected gap passes an unseen grading set; quote matched realised numbers only.
13. P16: the re-raised flop fold leak needs the value share and realization of the folded classes fitted on realised chips (people only) before any re-pricing; waits for the audit noise-correction verdict (December 3).
14. P17: seven lane options owe a per-hand receipt before they can be shown acting against a person per hand (`tests/an-on-option-names-its-changes-per-hand.law.test.ts` keeps the list closed).
15. P15 has no repository guard yet: the noise-corrected gap and the report header are owned by SCORER2 job C (PR #12508).
16. P18: a PR whose checks ran before another PR changed the pair list stays green until re-run; the merge-time lane gate covers it, the repository does not.

The lane precheck (`plo-lead7-01TLQer8/lead7-precheck.sh`, outside the repository; no repository equivalent exists) was changed on 2026-12-01: tsc runs at `NODE_OPTIONS=--max-old-space-size=8192`, the gate laws include `aRuntimeSourceImportsOnlyEmittedJson`, `everyOmahaRandomBetDrawIsDeclared` and `MemoryOnRealNodeReplay` (each only where present in the tree), and a new step runs the repository hardening laws (lane scratch, imports, this record, tests-are-portable).
