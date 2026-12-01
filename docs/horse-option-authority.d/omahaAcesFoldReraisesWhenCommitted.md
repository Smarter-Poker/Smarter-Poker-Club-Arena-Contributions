# omahaAcesFoldReraisesWhenCommitted: authority for the live switch

Built 2026-11-29 by PLO-OWNER lead-11 lane ACES-FOLDS (the fold twin of omahaAcesReraiseWhenCommitted) on the owner's order of 2026-11-28 6:50 PM Chicago. **Evidence MET on the lane's pre-registered bars F0 to F5** (lane ACES-FOLDS, 2026-11-29; bars written before any grade, Grades below): flag-off 0 of 28,000; the memory-on real-node replay changes 25 of the 33 commit-zone folds of aces into the re-raise and nothing else; the re-raise line beats the fold in real chips (+37.03 +/- 31.80 bb, n 24); no harness card below zero by more than 2 SE; audited replay 0 newly wrong. Limits stated below: the harness rarely reaches the spot (no harm shown, not value), and most measured opponents were Horses. The switch-on decision is the lead's. Default off (read `=== true`), switchable live, PLO4/PLO5 cash only (table and Lightning), preflop only, heads-up only. This file does not authorize switching it on: switches are made only by the lead through the delivery path.

**State: SHADOW since audit #245, 2026-12-01T11:06:29Z.** Written while build 2a7944387c58 was serving (since about 10:01Z); the switch note names d2fb76c19a54, the build that served before it (PLO-OWNER lead-12 record, 2026-12-01). (release default: no switch row; never switched).

## The owner's order it follows

- 2026-11-28 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be, I've seen them just calling 3 bets (even in position) instead of getting it all in pre." A fold of aces where a re-raise commits the stack is further from that order than the call omahaAcesReraiseWhenCommitted changes.
- No blanket rules: the change is priced on this hand's pot and stacks. No identity key, no unshown card. VPIP floor ruling: a floor limp folds to a raise; such a fold is never touched.

## What was measured (public data only)

In the memory-on replay of the 2,488 public aces decisions graded for omahaAcesReraiseWhenCommitted (Horse cards read only where shown at showdown, 14 days to 2026-11-29), the serving engine folds aces in 33 decisions where the pot-size re-raise puts the stack in or commits it: PLO4 17, PLO5 16; 30 facing a 4-bet or more; 28 heads-up, 5 multiway. Traced decision by decision: 30 come from the V7 preflop intent's "raises >= 3: jam or fold on true premiums" (HorsePreflop: the aces' strength percentile is under the jam and call bars or the call is over 30% of the stack, and neither continue exit applies), 2 from the V38 preflop all-in price refusal. In 30 of the 33 the Horse had itself raised before.

## What it does

`server/src/engine/HorseOmahaAcesCommittedReraise.ts` (`omahaAcesFoldCommittedReraiseRule`), at the wager_rules node right after `omahaAcesCommittedReraiseRule`. A final FOLD of a pair of aces facing two or more raises, heads-up, a raise legal, the opponent with chips behind, where the pot-size re-raise commits the stack (as omahaAcesReraiseWhenCommitted) AND the share of the final all-in pot still to put in, (E - own bet) / (pot + (E - own bet) + (E - his bet)), is at most 0.470: it becomes the raise to the pot-size re-raise (the all-in when that is the whole stack). Only a fold is changed.

Receipt: `omaha_aces_committed_fold_reraise`.

## Prior anchor

None is needed: no opponent statistic is read. The floor 0.470 is the lowest equity of a shown Horse aces hand against the hands people show after re-raising preflop (OMAHA_RAISE_RANGE_COMPOSITION), measured on the 1,248 commit-zone decisions of omahaAcesReraiseWhenCommitted; on the 28 heads-up fold decisions themselves the minimum is 0.512 (median 0.590). With the share to put in at most the floor, EV(re-raise) >= 0.470 x final pot - chips added >= 0 = EV(fold) even if he always calls. Multiway: 0.325-0.486 against two or three such ranges on 5 decisions: not enough for a floor, so multiway is out.

## Grades

Bars written in the lane BUILD.md (lane folder l11-acesf) before any grade ran.

- F0 flag-off: 0 differences in 28,000 decisions (both options off). Cost law: on/off ratio 0.96 (telemetry off) and 1.00 (on), limit 1.5. PASS.
- F1 scope (memory-on real-node replay of the 2,488 public aces decisions, live switch rows, seeds 1/7/42): 25 decisions change, all fold -> raise (23) or all-in (2), all PLO4/PLO5 heads-up in the commit zone (PLO4 14, PLO5 11); 0 changes in the deep zone, hold'em, multiway, calls or raises; with omahaAcesReraiseWhenCommitted also on, the same 25 and nothing else. PASS.
- F2 reach: of the 33 commit-zone folds, 25 change; the 8 that stay are 5 multiway (out by design) and 3 heads-up whose share to put in is above the floor (0.470 on rounding, 0.472, 0.478). PASS.
- F3 real chips (changed folds, heads-up, opponent shown, the actual board, he calls the committed stack, full rake cap): re-raise line vs the fold +37.03 +/- 31.80 bb (n 24); vs the realised recorded line +5.52 +/- 4.06 bb (n 24). PASS.
- F4 harness (base = live options + omahaAcesReraiseWhenCommitted on; ON minus same-seed no-op, bb/100; the no-op reads 0.00 on every card): mirror heads-up 100 bb PLO4 +0.00 / +0.00, PLO5 +0.92 +/- 0.91 / +2.45 +/- 4.01; 6-max PLO4 +0.00 / +0.00, PLO5 +2.36 +/- 2.15 / -3.61 +/- 2.31; people responder PLO4 -0.55 +/- 0.55 (one divergent deal of 12,000, -1.00 SE, the bar's edge), PLO5 +0.00; tight aces-only re-raiser 0 divergent deals. PASS. LIMIT: the harness almost never reaches this spot.
- F5 audited replay: rows below (0 changed, 0 newly wrong). PASS.
- People: no people-only grade of the change exists yet (owed from live watch-only reads).

## Tests

`server/src/engine/anOmahaAcesFoldReraisesWhenCommitted.law.test.ts`.

## Evidence rows

- Mechanism, scope, receipts, tests: MET (law test).
- Option unset or false byte-identical: MET (flag-off 0 of 28,000).
- Value: MET on the lane bars (Grades); people-only evidence NOT MET. Live reach: NOT MET (never switched).

## Rollback

`fn_ca_horse_option_switch_set('omahaAcesFoldReraisesWhenCommitted', 'off', ...)` through the delivery path: the fold stands again.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm AF vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm AF vs off; replayed 2697 of 2697
