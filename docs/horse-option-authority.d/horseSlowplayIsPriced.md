# horseSlowplayIsPriced: authority for the live switch

**State: OFF since audit #284, 2026-12-08T18:09:20Z.** (default OFF in source, read `=== true`; registered in the SQL option switch via `supabase/migrations/20261206235958_horse_option_register_slowplay_priced.sql`, no switch row; staged in `OPTION_SHADOW_STAGE` for `nlh_cash`, `nlh_lightning`, `nlh_tournament` flop/turn). **Evidence NOT MET** in either game mode taken alone (re-graded per mode on 2026-12-08 on main `8e754ed18220`, after #12873 changed this option's two-opponent EV(bet), its candidate bet size and what happens to a priced check; bars written and hashed before the run, `plo-lead16-01BNteGa/holdem-regrade/BARS-REGRADE.md`, sha256 8b851e8de25845b7f9aae1e2e7a67d0afafa68441e8c1e9df5326c964597a801; graded once): the declared reach bar of 20 changed people-only decisions is reached by neither mode (NLH cash 6, NLH tournament 17), which is too few to judge a mode. Pooled over the two modes, as the criteria of 2026-11-28 pooled them, the reach and real-card legs hold on today's code (n 23, +2.36 +/- 0.86 bb per changed decision; without the most frequent person n 19, +2.77 +/- 0.98 bb); that figure is reported and is not a per-mode verdict. The figures of 2026-12-05 (n 20, +3.13 +/- 0.81 bb) were measured on the code before #12873 and are superseded. In source the option is refused in both modes (`server/src/engine/HorseOptionModeEvidence.ts`): with its switch row on it decides exactly as off. Known limitations S2-S4 and S6 remain documented below.

Criteria declared before build or replay: `/Volumes/SmarterWork/agent-work/extreme-capacity/hd-abe2654e/criteria/CRITERIA-H4-SLOWPLAY-PRICED.md` (sha256 `5791476db747bfe945f0ef3dab049059c9fa0e78ad63c00e25084d55246bc693`, HORSE DECISIONS lane 2026-11-22).

## Re-Grade 2026-12-08 On Current Main (After #12873), Per Game Mode

- Mode evidence: NLH cash NOT MET; NLH tournament NOT MET

The line above is machine-read: `anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts` holds it equal to `HORSE_OPTION_MODE_EVIDENCE.horseSlowplayIsPriced` and proves on `HorseLogic.decide` that the option changes nothing and writes no receipt in a mode that is NOT MET.

Why a re-grade: commit 276ce82972c5 (#12873, 2026-12-07) changed three things in this option after its people-only grade of 2026-12-05 and before its switch-on of 2026-12-08: the EV(bet) formula against two opponents (`HorseSlowplayPriced.ts`), the candidate bet (now multiplied by the persona's sizing multiplier), and the fate of a priced check (the premium rule and the tournament first-bet layers no longer turn it back into a bet). The audited-decision rows of 2026-12-08 on `6940ad1f7214` above already post-date that commit; the people-only real-card leg did not.

Run (one, 2026-12-08, `plo-lead16-01BNteGa/holdem-regrade/jobB/runs/regrade-main-8e754ed18220/summary.json`, sha256 6c1672ff2756203770fadafaac02d39f775258facedcd39cd55e563865a9ac51): the people-replay lane's own scripts (`grade-runs/people-replay-01Gw7aDq`: pull, job builder, driver, scorer) with two edits only, the window end and the switch file. Tree: main `8e754ed18220`, no source change. Arm: this option only. Base: the 107 production switch rows read 2026-12-08 with this option's own row removed (1 shadow row dropped by the driver). Opponent memory ON as of each decision (112,085 history hands), seeds 1, 7 and 42, `EQUITY_GOVERNOR=off`, amounts recorded on both arms. Sample: 18,342 Hold'em hands with a person, 2026-11-20 06:00Z to 2026-12-08 11:00Z; 82,153 Horse decisions replayed (cash 30,495, tournament 51,658), 9,329 of them people-only (cash 4,829, 34 people; tournament 4,500, 38 people). 0 arm errors. The base arm reproduces the recorded action on 88.8% of decisions (people-only 81.1%).

| Bar                                                         | NLH cash                               | NLH tournament                              | Pooled (the 2026-11-28 rule; not a verdict here) |
| ----------------------------------------------------------- | -------------------------------------- | ------------------------------------------- | ------------------------------------------------ |
| B1 reach: people-only action changes, bar 20 in the mode    | 6 (3 people): FAIL, too few to judge   | 17 (8 people): FAIL, too few to judge       | 23 (11 people)                                   |
| B2 real cards per changed decision                          | +5.68 +/- 2.75 bb (n 6)                | +1.19 +/- 0.45 bb (n 17)                    | +2.36 +/- 0.86 bb (n 23)                         |
| B2 without the most frequent person (bar: >= 0)             | +7.40 +/- 3.89 bb (n 4): pass          | +1.43 +/- 0.41 bb (n 13): pass              | +2.77 +/- 0.98 bb (n 19)                         |
| B3 hard safety                                              | 0 errors, 0 out-of-scope changes: pass | 0 errors, 0 out-of-scope changes: pass      | pass                                             |
| B4 sizes included (bar: mean + 2 SE >= 0)                   | +0.25 +/- 0.17 bb (n 146): pass        | +0.30 +/- 0.11 bb (n 83 graded of 84): pass | +0.26 +/- 0.11 bb (n 229)                        |
| B5 audited verdict leg (rows above, 2026-12-08, not re-run) | HVH48-D fixed 0, newly wrong 0: pass   | HVH48-E 1 and 1, HU30D 2 and 0: pass        |                                                  |
| Verdict                                                     | NOT MET (too few)                      | NOT MET (too few)                           |                                                  |

- Every people-only action change is a check made a bet (cash: flop 3, turn 3; tournament: flop 14, turn 3). No priced check against people in either mode.
- New since #12873: 5 priced checks now stand as checks (turn bet to check; cash 4, tournament 1), all in Horse-only pots; 6 `horse_slowplay_priced_checked` receipts against 842 `horse_slowplay_priced_bet`. Before #12873 the premium rule turned such a check back into a bet. Horse-only action changes: 31, +2.73 +/- 1.01 bb.
- Flop re-sizes against people are slightly negative in cash (-0.12 +/- 0.08 bb, n 85) and flat in tournaments (+0.04 +/- 0.06 bb, n 51); turn re-sizes +0.21 +/- 0.20 bb (cash, n 55).
- What decides the verdict: the reach bar was declared as 20 changed decisions. Read per mode it is met by neither; at about 0.3 changes a day in cash and 0.9 in tournaments it is reachable in tournaments within days and in cash not for weeks. Limitations S2, S3, S4 and S6 stand.

## What it replaces

Unowned blanket random coin flip `H4` (`HorseLogic.ts`: `!isRiver && wetness < 0.5 && !scare.any && !vulnerable && !turnSetPound && fastRandom() < params.slowplayFreq && oppCount <= 2`) in non-Omaha / non-Fixed-Limit flop and turn monster spots.

## How each decision is priced

- Pure deterministic module `server/src/engine/HorseSlowplayPriced.ts` (zero `fastRandom()` draw, zero opponent hole cards, zero `opponentHud/` import).
- Uses measured NLH empirical pool priors with smooth Empirical-Bayes shrinkage from `server/src/engine/holdemEmpiricalPriors.ts` (`estimateHoldemFlopCbetFold`, `estimateHoldemTurnBetFold`, `estimateHoldemBetWhenCheckedTo`) against each live opponent's `ExploitCounters` (and structural `HoldemHudPacketOpponent` when provided).
- r2 (2026-11-24, criteria `hd-01BNteGZ/sp/CRITERIA-H4-SLOWPLAY-PRICED-R2.md`, sha256 `3178e72583229b197c3add048da6fbc7c8302cf12b8e3e7a9f224c4fe9fafe71`, declared before the measurement and the replay): every input is measured. Compares `EV(bet) = F * P + (1 - F) * U(e_c, P, b, bf)` against `EV(check) = B * U(e, P, s, bf) + (1 - B) * e * P`, where `U(e, P, w, bf) = e * (P + w) - (1 - e) * bf * w` (reducing identically to `e * (P + 2 * w) - w` at `bf = 1`), `F = prod_i F_i`, `B = 1 - prod_i (1 - B_i)`.
- Called equity `e_c = e ^ (1 + kappa * F / (1 - F))` (`conditionEquityAgainstRaiseCallRange`) with the measured NLH continuation sharpness `kappa` (flop 0.3151, turn 0.4068; `NLH_REFERENCE_CONTINUATION_SHARPNESS`). Multiway: `F` is the field fold probability, the called branch its complement.
- Stab size `s = min(effStack, frac * P)`, `frac` = measured pooled mean pot fraction of the first bet into a checked-to position (production `hand_history`, NLH, single board, no bomb pot, 2026-11-17T05:00Z..2026-11-24T05:00Z): flop 0.5009 (n 79,449), turn 0.6185 (n 37,846). Provenance pinned in `SLOWPLAY_PRICED_PROVENANCE`.
- No free-card penalty (r1 used `0.005 + 0.12 * wetness`, scaled by opponents and street, a hand-picked constant): over one street, with ranges fixed, expected equity after the next card equals current equity, so a free card costs no equity in expectation. Board wetness is not priced.
- r2b (2026-11-24, addendum `hd-01BNteGZ/sp/CRITERIA-H4-SLOWPLAY-PRICED-R2B-ADDENDUM.md`, sha256 `3212ee024a3551d6aee14481518468d462a5c8381c764bff1ac15e23ceafef12`): in position the Horse acts last on the street with no bet faced, so its check closes the street: stab probability `B = 0` and `EV(check) = e * P`. Out of position unchanged.
- r2c (2026-11-24, addendum `hd-01BNteGZ/sp/CRITERIA-H4-SLOWPLAY-PRICED-R2C-ADDENDUM.md`, sha256 `837667b1545af55dbbe4355968b01a4ae133db9b01e1c9e0fa4f6a2be1103a0c`, after audit `hd-01BNteGZ/aud/AUDIT.md`): replaces the r2b position rule. A stab is charged only by opponents who act after the Horse on this street and are live and not all-in (`canStab`, from dealer-relative seat order with the V17 players-behind predicate, independent of the street-IQ switch); none can stab: `B = 0`, `EV(check) = e * P`. Called equity `e_c = e ^ (1 + kappa * meanG)`, `meanG` = mean over opponents of `F_i / (1 - F_i)` (per-opponent, as `kappa` was measured; an all-in seat enters with `g = 0`). Heads-up equal to r2.

## Prior anchor

- Baseline: equilibrium fold / stab response anchored by the measured NLH empirical priors in `server/src/engine/holdemEmpiricalPriors.ts` (`estimateHoldemFlopCbetFold`, `estimateHoldemTurnBetFold`, `estimateHoldemBetWhenCheckedTo`) and conditioned called equity `e_c = e ^ (1 + kappa * meanG)` with `NLH_REFERENCE_CONTINUATION_SHARPNESS` (`kappa` flop `0.3151`, turn `0.4068`), combined with `EV(bet)` vs `EV(check)` utility under `heroBubbleFactor`.
- Population weight: smooth Empirical-Bayes shrinkage blends the measured NLH pool prior (`holdemEmpiricalPriors.ts`, flop/turn fold-to-bet and bet-when-checked-to) with the opponent's own counts; because the measured stab pot fraction (flop `0.5009`, turn `0.6185`) is currently dominated by Horse bets (known limitation S3), its influence is bounded to the check-branch stab term and reduced whenever an opponent's own record is observed or when no live opponent can act behind (`B = 0`, `EV(check) = e * P`).
- Own record: each live opponent's own `HorseMind` `ExploitCounters` (`foldToBet`, `betCheckedTo`) dominate the shrunk fold and stab rates as that opponent's observed opportunity count grows.
- No unshown cards: only public table state, the deciding Horse's own hole cards and equity, `heroBubbleFactor`, and each live opponent's public `ExploitCounters` are read; zero unshown opponent hole cards are ever read to fit or evaluate any input.

## Known limitations (activation blockers)

- S2, continuation sharpness not converged: the measured `kappa` rises with the number of villain-strength samples K (NLH turn 0.326 at K 14, 0.372 at K 40, 0.4068 at K 120; flop 0.295 / 0.327 / 0.3151), so the pinned turn value is likely still low; its +/- SE is bootstrap over spots and omits this bias. It was fit on uniform-random hero and villain hands (0.02 < e < 0.98), not on monster hands or real ranges.
- S3, stab size is mostly the fleet's own sizing: 99.85% of the measured sample are Horse bets (flop 79,328 / 79,449; turn 37,783 / 37,846). People stab bigger (mean 0.614 flop, 0.756 turn, n 121 / 63). The pinned value drifts with the Horses' policy.
- S4, mean taken before the stack cap: the model uses `min(effStack, mean_r * P)`; the right statistic is `E[min(effStack, r * P)]`, which is no larger. About 0.5% of the sample are jams of 3x pot or more (they lift the flop mean from about 0.46 to 0.50). Overstates the stab when stacks are shallow.
- S6, one street only: the benefit of checking (value from later streets, induced bluffs on later streets) is not priced, while the free-card cost was removed by the one-street martingale argument. In the HVH48 sample the option never prices a check when the Horse is last to act; in practice it is close to "never slowplay in position".
- Checks (slowplays) ONLY when `EV(check) > EV(bet)`.
- OFF / unset / false, Omaha (`vi.isOmaha`), and Fixed-Limit (`vi.isFixedLimit`) remain 100% byte-identical to `origin/main`.

## Receipts & Tests

- Acted & per-hand receipts (`HorseDataLedger.ts`, `HorseHandOptionReceipts.ts`, `scripts/ops/horse-option-acted-receipts.json`): `horse_slowplay_priced_checked`, `horse_slowplay_priced_bet` (per-hand rule receipts recorded with `before: null` because option-off is the `V2-slowplay` random coin flip).
- Dedicated law & relative-cost proof (`docs/laws.d/server-src-engine-AHorseSlowplayIsPriced.md`, `HorseOptionCostProof.ts`): `server/src/engine/AHorseSlowplayIsPriced.law.test.ts` (r2c + registration + per-hand receipts + `measureRelativeCost` < 2x).
- Shadow stage (`HorseOptionShadowStage.ts`): staged for `nlh_cash`, `nlh_lightning`, `nlh_tournament` on `flop` and `turn`.

## Proposed Rollback Rule

- Immediate rollback (set switch row back to `off` via audited `fn_ca_horse_option_switch_set`) if any of the following occurs in shadow or live play:
  1. Hard safety: any illegal action, refusal, or brain exception attributable to `horseSlowplayIsPriced` (`> 0`).
  2. Latency / breaker: worker latency breaker trips (`> 150 ms` single re-decision or 3 of 20 `> 50 ms` net of major GC) or `gc_rate_above_live` flags DIRTY in `horse-option-shadow-watch`.
  3. Acted leak in shadow: any `horse_slowplay_priced_checked` or `horse_slowplay_priced_bet` acted counter fires while the switch row is `shadow`.
  4. Direction / live EV harm: in live play (`on`), per-hand realized EV across people-present hands carrying `horseSlowplayIsPriced` receipts drops below `0` by more than `2 SE` (with `n >= 20` changed people-only decisions), or unexpected direction changes occur outside monster flop/turn check-vs-bet spots (e.g. any fold or out-of-scope Omaha / Fixed-Limit receipt).

## Replay

The `- Replay:` rows below are the r1 rows (scorer-written, r1 code). r2 results follow in their own section.

HVH48 `D` (NLH cash, 3,891 audited / 2,734 replayed) + `E` (NLH tournament, 10,937 audited / 5,356 replayed), AsOf opponent memory (76,098 settled `has_human` hands), seeds `1, 7, 42`, base switch `prod-switch-20261120T2115Z.json`, deduplicated on `(hand, seat, decision time, toCall, currentBet)` (0 duplicates). Note (historical, 2026-11-22): at the time of this r1 run before its 2026-12-06 switch registration, the replay runner injected `horseSlowplayIsPriced: true` on top of the sanitized base switch set and passed `--allow-unchanged h4_priced` to `audited-decision-replay.ts` for zero-change splits.

- Replay: fixed 0; newlyWrong 0; changed 2; unchanged 2732; unjudged 2; set hvh48-D-nlh-cash-asof; scorer 5302af2ab3e; source placed verdict-only; arm h4_priced vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 0; changed 2; unchanged 5354; unjudged 2; set hvh48-E-nlh-tourney-asof; scorer 5302af2ab3e; source placed verdict-only; arm h4_priced vs off; replayed 5356 of 10937

### r2c Audited-Decision Replay Closure (2026-12-08, `6940ad1f7214`, live 105-row production switch snapshot)

Run 2026-12-08T01:36Z (`EQUITY_GOVERNOR=off`, node-mixed seeds `1, 7, 42`), scored unedited by `server/scripts/audited-decision-replay.ts --row` (closes the audited-verdict leg across Hold'em cash, MTT, and HU tournaments, and confirms `0` leakage in PLO4/PLO5):

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2734; unjudged 0; set HVH48-D Hold'em cash vs people 48h (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sp vs off; replayed 2734 of 3891
- Replay: fixed 1; newlyWrong 1; changed 8; unchanged 5348; unjudged 6; set HVH48-E Hold'em tournaments vs people 48h (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sp vs off; replayed 5356 of 10937
- Replay: fixed 2; newlyWrong 0; changed 12; unchanged 2564; unjudged 10; set HU30D Hold'em 2-player tournaments 30d (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sp vs off; replayed 2576 of 2576

Additional 7-day memory-ON live replay (Dec 1-7, 2026 on hardened `276ce82972c5`, `19,899` NLH cash + tournament decisions): `15` action changes (`14/15` `check -> bet/raise`), `168` resizes, `0` errors. PLO4/PLO5 audited scope check (`3,566` replayed nodes across `PLO-hand-audit-daily-2026-11-25T230000Z` and `PLO-hand-audit-2026-11-20-to-24`): `0` changed, `0` resized, `0` errors.

### Facing Splits & Real-Card EV Grade (`audited-node-real-card-grade.py`, no hole cards or hand IDs)

| Set & Facing                | Audited / Replayed | Base Fidelity | Action Changed (up / dn) | Resized Only | Illegal / Refused / Err | Scorer fx / nw / unj | Real-Card EV (n, mean +/- SE, total)     | Top-Person Excluded (n, mean +/- SE)    |
| --------------------------- | ------------------ | ------------- | ------------------------ | ------------ | ----------------------- | -------------------- | ---------------------------------------- | --------------------------------------- |
| D all                       | 3,891 / 2,734      | 86.8%         | 2 (2 / 0)                | 33           | 0 / 0 / 0               | 0 / 0 / 2            | —                                        | —                                       |
| D people                    | 251 / 251          | 85.7%         | 0 (0 / 0)                | 6            | 0 / 0 / 0               | 0 / 0 / 0            | n=6, +0.454 +/- 0.614 bb (+2.73 bb)      | n=4, -0.168 +/- 0.118 bb (-0.67 bb)     |
| D horse_only                | 1,483 / 1,483      | 87.5%         | 2 (2 / 0)                | 20           | 0 / 0 / 0               | 0 / 0 / 2            | n=22, -0.068 +/- 0.664 bb (-1.50 bb)     | n=22, -0.068 +/- 0.664 bb               |
| D mixed                     | 1,000 / 1,000      | 86.0%         | 0 (0 / 0)                | 7            | 0 / 0 / 0               | 0 / 0 / 0            | n=7, -1.114 +/- 0.947 bb (-7.80 bb)      | n=3, -0.953 +/- 1.550 bb (-2.86 bb)     |
| E all                       | 10,937 / 5,356     | 86.2%         | 2 (2 / 0)                | 22           | 0 / 0 / 0               | 0 / 0 / 2            | —                                        | —                                       |
| E people                    | 681 / 681          | 80.8%         | 1 (1 / 0)                | 6            | 0 / 0 / 0               | 0 / 0 / 1            | n=7, +0.192 +/- 0.120 bb (+1.34 bb)      | n=2, +0.046 +/- 0.004 bb (+0.09 bb)     |
| E horse_only                | 3,281 / 3,281      | 86.6%         | 1 (1 / 0)                | 15           | 0 / 0 / 0               | 0 / 0 / 1            | n=16, +0.455 +/- 0.224 bb (+7.27 bb)     | n=16, +0.455 +/- 0.224 bb               |
| E mixed                     | 1,394 / 1,394      | 87.9%         | 0 (0 / 0)                | 1            | 0 / 0 / 0               | 0 / 0 / 0            | n=1, -0.021 bb (-0.02 bb)                | n=0                                     |
| **D + E people (pooled)**   | **932 / 932**      | **82.1%**     | **1 (1 / 0)**            | **12**       | **0 / 0 / 0**           | **0 / 0 / 1**        | **n=13, +0.313 +/- 0.279 bb (+4.07 bb)** | **n=8, +0.352 +/- 0.454 bb (+2.82 bb)** |
| **D + E action-only (all)** | —                  | —             | **4 (4 flop check>bet)** | —            | **0 / 0 / 0**           | **0 / 0 / 4**        | **n=4, +2.477 +/- 0.584 bb (+9.91 bb)**  | —                                       |

Receipts across D + E: `horse_slowplay_priced_bet` fired 77 times (`45` D, `32` E); `horse_slowplay_priced_checked` fired `0` times. Resized-only rows (`33` D, `22` E) arise solely from eliminating the `fastRandom() < params.slowplayFreq` coin flip ahead of downstream `monsterFrac` sizing jitter.

Verdict (r1, 2026-11-22): **Hard safety PASS** (`0` illegal / `0` refusals / `0` errors across 8,090 replayed nodes), action-only real-card EV delta is `+2.477 +/- 0.584 bb` (`n=4`), and pooled people-only real-card EV delta is `+0.313 +/- 0.279 bb` (`n=13`, `+0.352 +/- 0.454 bb` without top person), **but `n = 13 < 20` on people-only changed decisions -> `Evidence NOT MET` -> stays strictly dark (OFF).**

## r2, r2b and r2c replay (2026-11-24, measured inputs; r2b = no stab in position; r2c = stab only by players acting after, per-opponent conditioning)

Same material as r1: r1 harness copied and repointed only (`hd-01BNteGZ/sp/replay/`, `replay-r2b/`, `replay-r2c/`; r2c against the combined worktree `follow-wt`), jobs `replay6/nodes/{D,E}.job.json`, base switch `prod-switch-20261120T2115Z.json`, AsOf memory (76,098 hands), seeds `1, 7, 42`, de-dup on `(hand, seat, decision time, toCall, currentBet)` (0 duplicates), committed scorer `5302af2ab3e2` (rows without the meta line, as in r1). Cells: action changed (up / dn) / resized only / scorer fixed-newly wrong-unjudged; illegal / refused / errors 0 / 0 / 0 in every cell.

| Set & Facing           | Replayed | r2                     | r2b                    | r2c                    |
| ---------------------- | -------- | ---------------------- | ---------------------- | ---------------------- |
| D all                  | 2,734    | 2 (2 / 0) / 33 / 0-0-2 | 2 (2 / 0) / 33 / 0-0-2 | 2 (2 / 0) / 33 / 0-0-2 |
| D people               | 251      | 0 / 6 / 0-0-0          | 0 / 6 / 0-0-0          | 0 / 6 / 0-0-0          |
| D people, top excluded | 207      | 0 / 6 / 0-0-0          | 0 / 6 / 0-0-0          | 0 / 6 / 0-0-0          |
| E all                  | 5,356    | 3 (2 / 1) / 21 / 0-1-2 | 2 (2 / 0) / 22 / 0-0-2 | 2 (2 / 0) / 22 / 0-0-2 |
| E people               | 681      | 1 (1 / 0) / 6 / 0-0-1  | 1 (1 / 0) / 6 / 0-0-1  | 1 (1 / 0) / 6 / 0-0-1  |
| E people, top excluded | 317      | 0 / 2 / 0-0-0          | 0 / 2 / 0-0-0          | 0 / 2 / 0-0-0          |

Receipts: r2 `horse_slowplay_priced_bet` 76 / `horse_slowplay_priced_checked` 1; r2b and r2c 77 / 0. The single r2 priced check (E, Horse-only, in position, turn; scored newly wrong) is a bet under r2b and r2c. The base arm is identical across r2, r2b and r2c on every node; r2c equals r2b on every decision, and on nodes where the base arm is unchanged from r1, r2c equals r1 on every decision (action and amount). No scorer-written Replay row: the committed scorer refuses to write an authority row from this harness because its rows declare no option set. Real-card EV leg not run (r1 grading cards no longer exist; hole cards not selected). Verdict (r2/r2b/r2c, 2026-11-24): hard safety PASS; **Evidence NOT MET** (people-only changed decisions n = 1; real-card leg not run; known limitations above). Stays dark (OFF).

## Graded 2026-11-28: Stays OFF On Main's Pricing

- Grading harness, bar declared before the runs, 6,000 deals per cell, heads-up and 6-max at 100 bb, seeds 1, 7 and 42: pooled +0.08 ± 0.49 bb per 100 hands. The only cell with a clear gain is heads-up against an opponent that never folds (+29.06 ± 5.37), because the option prices one street at a time.
- People-only measurement over 7,721 Hold'em hands with a person since 2026-11-20: 12 decisions changed across 8 people, +2.79 ± 1.18 bb per changed decision (top person 16.7%; without that person n 10, +2.58 ± 1.40). The bar is 20 changed decisions; at about 1.5 a day it is reachable by accumulation around 2026-12-11.
- A rebuild that prices every remaining street was graded and closed unmerged (#12338): harness pooled +0.51 ± 0.44 and -0.44 ± 0.46 with the never-folding opponent left out, failing its own declared bar; people-only 14 changed, +0.94 ± 1.87 per changed decision. It is not better than main on either measure.
- Measured input for a later attempt: a person's first bet into an unbet pot averages 0.652 pot on the flop (n 393, 33 people) and 0.638 on the turn (n 304). The pinned 0.5009 and 0.6185 are dominated by Horses' own bets.
- The harness has no opponent that folds and bets the way people do, which is why it cannot separate the two versions.

## Graded 2026-12-01 Against The People Opponent: Stays OFF

The grading harness now has a seat that folds, calls, raises and bets at people's measured Hold'em cash frequencies (`docs/HORSE-GRADE-PEOPLE-OPPONENT.md`; 14,141 hands, 87 people, 2026-10-19 to 2026-12-01). The bar was written and hashed at 10:10 AM CST, before the first graded cell at 10:49 AM (`grade-runs/peopleopp/CRITERIA-PEOPLEOPP-01BNteGX.md`, sha256 `1ec3fae5233ef32d1b8c687a74db91a660c71e0be87eb705b5a6d7b02b0dd51d`). Code graded: main at `7dd3e8b608a0`, option OFF everywhere, base switch rows of 2026-11-28.

- Cells: heads-up and 6-max at 100 bb, seeds 1, 7 and 42, read as ON minus the same-seed no-op. 6,000 deals per cell left the pooled standard error at 1.47, so by the declared sample-size rule every cell was run again at 24,000 deals. 0 illegal, 0 truncated, 0 no-op divergence in every cell.
- At 24,000 deals: pooled +1.57 ± 0.70 bb per 100 hands (z 2.25). Heads-up +1.32 ± 0.85, 6-max +2.11 ± 1.23. No cell at or below -2 standard errors. 1,250 deals differed between the arms, +2.16 bb per differing deal.
- By the declared bar this is a pass, and the harness agrees in sign with the real-hand people-only figure of 2026-11-28 (+2.79 ± 1.18 bb per changed decision, 12 decisions). The two per-decision sizes are close (+2.16 against +2.79).
- How far to trust it: not far. At 6,000 deals the same six cells read +2.68 ± 1.47 (z 1.82), which the bar calls "cannot tell". The six cells disagree with each other more than their own errors allow (seed 1 pooled -1.46 ± 1.15, seed 7 +2.00 ± 1.22, seed 42 +4.73 ± 1.26), so the ± 0.70 is too narrow; counting the three seeds as three readings gives about +1.8 ± 1.8. Without the one heads-up cell of seed 42 the pool is +0.60 ± 0.80. The pooled standard error also stayed above the 0.60 the criteria aimed for.
- What the opponent cannot show: its frequencies and sizes are measured, but which hands people act with is not. It bets only its strongest hands, so a checked strong hand is paid less by it than by a person who also bluffs. That leans against this option.
- The switch bar is unchanged: 20 changed people-only decisions on real hands (12 at 2026-11-28). The option stays OFF.

## People-Only Replay 2026-12-05: Reach And Real-Card Legs Met; Stays OFF Until The Switch Lane Acts

The 2026-11-28 people-only replay ended at 12 changed decisions against the bar of 20. A dated addendum written and hashed at 8:46 AM CST on 2026-12-05, before any hand was pulled (`grade-runs/people-replay-01Gw7aDq/CRITERIA-ADDENDUM-2026-12-05.md`, sha256 `ec55deda9659791b58e519b357ffffe1002b5a86957a212fbd64b6e726eefccf`), fixed two looks in advance: this one, and a second on 2026-12-11 only if this one ended under 20. Code replayed: main at `9edb1eb1dd91`, this option as the only arm, the 101 live switch rows of that morning, seeds 1, 7 and 42.

- Sample: 15,465 Hold'em hands with a person, 2026-11-20 to 5:00 AM CST 2026-12-05 (cash 4,959, tournament 10,506); 8,078 people-only Horse decisions. 0 errors, 0 illegal, 0 refused. The base arm reproduces the recorded action on 80.0% of people-only decisions (79.5% on 2026-11-28).
- Reach: 20 people-only decisions changed their action (cash 6, tournament 14), across 12 people, the most frequent person on 3 of the 20. The bar is 20, met with none to spare. The hands up to 2026-11-28 give the same 12 changes as that day's run.
- Every change is an old coin-flip check made a bet (flop 12, turn 8). No priced check against people. A further 175 decisions kept their action and changed size only; they do not count toward the 20.
- Real cards: +3.13 ± 0.81 bb per changed decision (total +62.69 bb). Without the most frequent person: 17 decisions, +3.09 ± 0.94 bb. Cash +6.38 ± 2.08 (6), tournament +1.74 ± 0.38 (14). Sizes included: 194 graded decisions, +0.35 ± 0.14 bb.
- By the declared rule the reach leg and the real-card leg are met and the second look is not taken. The "fixed at least as many as newly wrong" leg cannot be evaluated on these hands (they carry no audit verdicts), so the whole bar is not declared met by this lane.
- What this does not show (as of 2026-12-05): nothing live yet (no switch row and never decided a real hand). Limitations S2, S3, S4 and S6 above stand, and in practice the option is close to "bet the monster when someone can still act behind" against people.
- Registration status (updated 2026-12-06): registered default OFF via `supabase/migrations/20261206235958_horse_option_register_slowplay_priced.sql` with shadow stage entry and rollback rule above; remains OFF in production pending shadow verification and the remaining switch-gate criteria.

## The Coin Flip It Removes (Owner Ruling 2026-12-03)

Owner, 2026-12-03: "there are never to be random coin flips in Horse decisions; everything is always decided by math." Read against the all-games roll census (`server/src/engine/HorseDecisionRollSites.census.json`, #12660) on 2026-12-05:

- The draw this option removes: census id `V2-slowplay`, class A-action, in `HorseLogic.decidePostflop`, source line `fastRandom() < params.slowplayFreq &&`. With a monster on a dry flop or turn against one or two opponents, the Horse checks when a random number falls under its persona's slowplay frequency. It is live today in every game, Hold'em cash and tournaments included; no option that is ON replaces it.
- With this option ON, inside its scope (not Omaha, not fixed limit): the arm that holds that draw is not reached, no random number is consumed for the check-or-bet choice, and the choice is the comparison of EV(check) and EV(bet) in `priceMonsterSlowplay`. `HorseSlowplayPriced.ts` holds no draw of any kind; `HorseRunItTwicePriced.test.ts` ("the five priced modules of this lane draw nothing") pins that with the census's own scanner.
- What still draws in the same spot with this option ON, and is not this option's: when the priced answer is a bet, the size of that bet still carries the monster size jitter (census id `MONSTER-size2`, `fastRandom() * 0.1` or `* 0.2` of pot) and the snap jitter of every snapped size (`V9-snap`, plus or minus 4% of pot). Both are class A-size and belong to the sizing lane. This option prices the check against the bet at the mean of that jitter (`+ 0.05` and `+ 0.4` in `horseSlowplayPricedDecision`), so the action is decided by math and the size is not yet.
- Outside its scope (Omaha, fixed limit) the old draw still runs with this option ON; its replacement there belongs to the PLO owners.
- This section records what the code does. The option is now registered default OFF via `supabase/migrations/20261206235958_horse_option_register_slowplay_priced.sql` with no switch row; it stays OFF in production until shadow verification and the remaining switch-gate criteria are satisfied.
