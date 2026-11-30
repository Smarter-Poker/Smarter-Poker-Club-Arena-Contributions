# omahaAcesReraiseWhenCommitted: authority for the live switch

Built 2026-11-29 by PLO-OWNER lead-11 lane ACES on the owner's order of 2026-11-28 6:50 PM Chicago. **Evidence MET on the lane's pre-registered bars B0 to B6** (lane ACES, 2026-11-29; bars written before any grade, Grades below): flag-off 0 of 28,000; the memory-on real-node replay reaches every committed call and nothing else; the re-raise line is not worse in real chips than the call line (+1.64 +/- 1.83 bb a changed decision, n 386); no harness card below zero by more than 2 SE; audited replay 0 newly wrong. Limits stated below: the harness meets the option rarely (it shows no harm, not value) and most measured opponents were Horses. The switch-on decision is the lead's. Default off (read `=== true`), switchable live, PLO4/PLO5 cash only (table and Lightning), preflop only. This file does not authorize switching it on: switches are made only by the lead through the delivery path.

**State: OFF** (release default: no switch row; never switched).

## The owner's order it follows

- 2026-11-28 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be, I've seen them just calling 3 bets (even in position) instead of getting it all in pre." In and out of position; PLO4, PLO5 and No Limit Hold'em cash.
- No blanket rules: the change is priced on this hand's pot, stacks and the raise the engine offers (the commit price below), not on a size or a class bar.
- No rule keyed on person-versus-Horse identity or a named player; no unshown card.

## What was measured (public data only)

A Horse's hole cards were read only where it showed them at showdown (hand_history.showdown, mucked = false). Cash, 14 days, 2026-11-15 19:30Z to 2026-11-29 19:30Z, PLO4 / PLO5 (two or more aces) and NLH (exactly AA), every such Horse decision facing a 3-bet or more with a raise legal and somebody live with chips behind (2,490 decisions). Zones by the pot-size re-raise: JAM = it puts the effective stack all in; COMMIT = the chips left after it is called are at most the pot then; DEEP = neither.

| Game | Zone   | n   | Called        | Re-raised |
| ---- | ------ | --- | ------------- | --------- |
| PLO4 | JAM    | 251 | 67.3% +/- 3.0 | 82        |
| PLO4 | COMMIT | 321 | 22.7% +/- 2.3 | 248       |
| PLO4 | DEEP   | 397 | 40.6% +/- 2.5 | 236       |
| PLO5 | JAM    | 259 | 61.0% +/- 3.0 | 101       |
| PLO5 | COMMIT | 417 | 24.0% +/- 2.1 | 317       |
| PLO5 | DEEP   | 490 | 34.7% +/- 2.2 | 320       |
| NLH  | all    | 355 | 0 calls       | 355       |

Facing a 4-bet or more in the JAM zone: PLO4 75.7% +/- 4.0 in position (n 115), 75.6% +/- 4.6 out of position (n 86); PLO5 71.8% +/- 4.0 (n 124) and 58.4% +/- 4.6 (n 113). Shown hands only: a call that folded later and a re-raise that won preflop are both missing, so the direction of that bias is unknown. Lane folder: l11-aces in the PLO-OWNER lead-7 shared-capacity folder on the work SSD (BUILD.md, m/agg.txt).

Where the call comes from: the V38 preflop all-in price (receipt `v38_preflop_allin_price`) jams only to isolate another live player (`canIsoJam38`), so heads-up it calls however few chips stay behind. `omahaAcesReraiseIsMeasured` (OFF) covers only a 3-bet at 250 bb or less, never a 4-bet or more.

NLH: no Horse call with AA facing a 3-bet or more was found, so no NLH option is built.

## What it does

`server/src/engine/HorseOmahaAcesCommittedReraise.ts`, at the wager_rules node right after `omahaAcesReraiseMeasuredRule`. The node's final answer is a CALL of a pair of aces facing two or more raises, a raise is legal and somebody live has chips behind. R = the pot-size re-raise = max(minimum raise, min(the engine's maximum raise, the pot raise, the effective stack)). P2 = the pot after R is called; B = the effective chips left behind then. Where B <= P2 the call becomes the raise to R (the all-in when R is the Horse's whole stack). Otherwise the call stands. Only a call is changed. A decision `omahaPreflopJamFacingReraiseIsPriced` priced stands (one owner per cell).

Receipt: `omaha_aces_committed_reraise` (noteFire and the decision rule receipt, before call, after raise).

## Prior anchor

None is needed: the rule reads no opponent statistic. The threshold is the price of the shove that would follow: B / (P2 + 2B) <= 1/3 exactly when B <= P2. The aces' equity against the hands people show after re-raising preflop (OMAHA_RAISE_RANGE_COMPOSITION, people-only shown 3-bet / 4-bet / 5-bet ranges) was measured on every shown Horse aces hand of the JAM and COMMIT nodes: minimum 0.470, 5th percentile 0.536, none below 1/3 (lane BUILD.md, B5). So after such a re-raise the aces never fold to the shove: the re-raise commits the stack.

## Grades

Bars written in the lane BUILD.md (lane folder l11-aces) before any grade ran.

- B0 flag-off: 0 differences in 28,000 decisions (origin/main da0b17fb vs the branch, --set full). Cost law: whole decision on/off ratio 1.00 (telemetry off) and 0.97 (on), limit 1.5; the rule alone on the 2,488 real states: p50 0.0005 ms, p95 0.0019 ms, max 3.74 ms. PASS.
- B1 scope (memory-on real-node replay, production-shaped learner, live switch rows, seeds 1/7/42, 2,488 public decisions, 0 errors): 0 changes in the deep zone (886), in NLH (354; the serving NLH engine re-raises every one) and on every raise or fold; every change is call -> raise or all-in. PASS.
- B2 reach: of the calls the serving engine makes in the commit zone, all became the re-raise: PLO4 jam zone 174 of 174 (118 all-in), commit zone 89 of 89; PLO5 164 of 164 (112 all-in) and 117 of 117. PASS. The calls come from the V38 preflop all-in price and the maniac-pressure preflop route (receipts).
- B3 real chips (changed decisions whose recorded action was the call, heads-up, the last raiser shown at showdown; the actual board; the re-raise line assumes he calls the committed stack, no fold equity credited, full rake cap charged): re-raise line minus the realised call line +1.64 +/- 1.83 bb (n 386); jam zone +0.09 +/- 1.35 (291), commit zone +6.39 +/- 6.17 (95); PLO4 -0.06 +/- 1.80 (185), PLO5 +3.21 +/- 3.09 (201). PASS (not below zero by more than 2 SE).
- B4 harness (ON minus same-seed no-op, bb/100, live options; the no-op reads 0.00 with 0 divergent deals on every card): mirror heads-up 100 bb PLO4 -2.95 +/- 2.68 and +0.00 (seeds 1, 2), PLO5 +0.43 +/- 2.91 and -2.29 +/- 2.66; mirror 6-max 100 bb PLO4 +0.42 +/- 1.51 and +2.70 +/- 2.00, PLO5 +1.52 +/- 1.34 and +1.34 +/- 1.77; people responder heads-up PLO4 +0.23 +/- 0.23, PLO5 +0.00 +/- 0.22; tight re-raiser (re-raises and continues only with aces) PLO4 +0.16 +/- 0.16, PLO5 -0.32 +/- 0.22. PASS (worst -1.45 SE). Added after reading, information only: mirror heads-up 200 bb PLO4 +1.52 +/- 2.96 and +0.00, PLO5 -3.29 +/- 2.29 and +0.00; 6-max 200 bb PLO4 -0.07 +/- 0.07, PLO5 +0.14 +/- 0.29; 'strong' re-raiser (aces or the top 5%) PLO4 +0.53 +/- 0.31, PLO5 +0.05 +/- 0.34. LIMIT: the probes diverge on 0 to 4 deals in 12,000 and the mirrors' divergent deals are a cascade through opponent memory from a few direct changes, so the harness shows no harm, not value.
- B5 equity floor: every shown Horse aces hand of the jam and commit decisions against the people-shown 3-bet / 4-bet / 5-bet ranges: minimum 0.470, 5th percentile 0.536, none below 1/3. PASS.
- B6 audited replay: rows below (0 changed, 0 newly wrong). PASS.
- People: the last raiser was a person in about 10% of the PLO5 and 1% of the PLO4 measured decisions; no people-only grade of the change exists yet (owed from live watch-only reads).

## Tests

`server/src/engine/anOmahaAcesReraiseWhenCommitted.law.test.ts`: the commit price, the cells (cold 3-bet at 100 bb and 200 bb, the opener in and out of position, a 4-bet whole-stack all-in, a deep Horse against a 400-chip opponent), only a call of aces with a legal raise and someone to answer, the three-way-priced call kept, PLO6 / PLO8 / hold'em / tournaments untouched, a seeded census through HorseLogic.decide (changed decisions pass the response validator; every other decision byte-identical with the same random draws), and the relative-cost law.

## Evidence rows

- Mechanism, scope, receipts, tests: MET (law test).
- Option unset or false byte-identical: MET (flag-off 0 of 28,000).
- Value: MET on the lane bars (Grades); people-only evidence NOT MET. Live reach: NOT MET (never switched).

## Rollback

`fn_ca_horse_option_switch_set('omahaAcesReraiseWhenCommitted', 'off', ...)` through the delivery path: the call stands again.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm AC vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm AC vs off; replayed 2697 of 2697
