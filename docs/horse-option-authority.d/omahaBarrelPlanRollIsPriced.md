# omahaBarrelPlanRollIsPriced: Authority For The Live Switch

**State: SHADOW since audit #261 (2026-12-02T22:31:23Z, watch-only written by PLO-OWNER lead-13; PLO5 only through settings v21 scope 5).** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261201102410_horse_option_register_barrel_plan_roll_is_priced`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaBarrelPlanRollIsPriced`. **Evidence NOT MET for PLO5 (2026-12-03, lead-14 ruling of 4:25 PM CST: its grade never saw the bet size it changes, and the size change fails the pre-written bar Z3); Evidence NOT MET for PLO4 (2026-12-01).** Game scope: runtime setting `horse.omahaGameScope.omahaBarrelPlanRollIsPriced` = 5 (PLO5 only) is published before any switch write; in a PLO4 decision the option is then off (receipt `omaha_option_game_scope_omahaBarrelPlanRollIsPriced_off_in_plo4_seen`). PLO5: every pre-registered ACTION bar had a recorded pass, but those grades recorded the action kind only and never the bet size the option changes (flag-off 0 in 28,000; cost law; law tests in the fast and second look, tables and Lightning; memory-on real-node replay with the barrel plan injected: no new under- or over-bluffed cell, the river barrel share unchanged; fixed harness: every card passes). Caveats, PLO5: the audited-decision replay rows are 0 fixed / 0 newly wrong and uninformative (the audited nodes carry no barrel-plan state, so the plan rolls are not reached there); no changed decision has been read against a person yet; a live shadow read against the pre-registered shadow bars (lane `SHADOW-BARS-omahaBarrelPlanRollIsPriced.md`: changes only check <-> bet at heads-up V7-plan / persona nodes; >= 30 people-present changed decisions; realised chips of the changed lines against people not below 0 by more than 2 SE; heads-up turn barrel bluff-class bet% at or below people's 61% + 2 SE) is required before ON. PLO4: the fixed-harness calling-station card FAILS (-0.11 +/- 0.08 bb/100, -1.4 SE against the -1 SE bar, on 5 divergent deals in 12,000), recorded and not re-seeded; do not switch it on in PLO4. Size caveat (2026-12-03, lead-14): the bet size the option hands to the V38 engine was graded with amounts and FAILED its pre-written size bar Z3 (44.1% of the size-changed bets under 0.4 pot against 29.4% rolled, the band people raise .294 against .138 pooled); lead-14 ruling: PLO5 evidence is NOT MET and the option is not to be switched ON on this evidence. A size price (v2) was built and FAILED its own bars (Z1, Z3); it is not shipped (see Size Grade below).

Built 2026-12-01 by PLO-OWNER lead-12 lane random (session 01BNteGY) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l12-random/BUILD.md`.

## The Defect It Answers

After the flop/turn frequency table (omahaFlopTurnBluffRollIsPriced, NOT MET) and the river tables (omahaRiverBluffRollIsPriced with omahaRiverBluffIsPricedOnPeopleFolds), the remaining unpriced bluff draws on the flop and turn are persona dials and the V7 barrel plan: the V86 persona probe that overrides a V38 check, the V86 nut combo-draw pump, and on the turn the barrel plan's continuation roll (0.52 x bluff scale) after a planned bluff and its give-up roll (0.8) after an unplanned one. The plan itself is drawn (0.35) when the Horse bluffs or semi-bluffs, and the V38 turn scare-card blocker read depended on it. Re-audit on main 7196431f (lane random, 7 days Nov 24 - Dec 1, PLO4/PLO5 cash, memory-on replay of every Horse decision in hands with a person and a sample of Horse-only hands, plan state injected): per day the give-up roll checks 3.6 (PLO4) / 7.0 (PLO5) decisions with a person in the hand and 405 / 144 Horse-only, of which 1.7 / 3.1 and 235 / 109 are spots where the priced engine would bet; the continuation roll 2.2 / 3.5 rolls with a person (0.7 / 0.8 bets) and 233 / 81 Horse-only. The persona probe and pump: under one roll a day with a person, about 12 a day Horse-only each.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), heads-up flop and turn, nothing to call: the V86 persona probes (range c-bet or probe, scare-card blocker probe, bully counter), the V86 nut combo-draw pump and the V7 turn barrel-plan continuation and give-up rolls do not roll; the V38 EV engine prices the bet against the check (mixing only inside its EV indifference window). The V38 turn scare-card blocker read no longer depends on the drawn plan. The flop/turn frequency table is not this option's; the river (including the river barrel plan) is omahaRiverBluffRollIsPriced's; the plan is still drawn and recorded, so the river logic is unchanged. Overlap with omahaFlopTurnBluffRollIsPriced: that option's sites include these three, and both make a site yield to the same V38 decision (HorseOmahaBluffRollIsPriced.omahaBluffRollSiteIsOn: off the river a site yields when F is on, or when this option is on and the site is one of its three), so with F on this option changes nothing at those sites and adds only the plan-independent scare-card blocker read; no site is claimed in two different ways. With omahaFlopTurnBluffIsLinePriced on, the V38 decision these sites yield to is the line price. Multiway (two or more opponents) nothing changes (3% of the plan rolls). Receipts `omaha_bluff_roll_priced_v86_probe`, `_combo_draw_pump`, `_barrel_plan`, `_scare_blocker_plan`.

No identity input, no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## What Was Measured

- Memory-on real-node replay (16,612 Horse decisions in people hands, Nov 24 08:40Z - Dec 1 08:40Z, seeds 1, 7, 42, plan injected): only the heads-up turn barrel cells move. Bluff-class (beats under 40% of random holdings) bet% PLO4 40.0 -> 49.7 (people bet 58%, n 57; a zero-equity bet against people +2.26 +/- 1.38 bb, n 176), PLO5 35.1 -> 45.0 (people 61%, n 257; -0.15 +/- 4.85, n 412). Every other heads-up flop, turn and river cell is identical. The heads-up river barrel bluff-class share is unchanged (PLO4 32.5%, PLO5 58.1%).
- Fixed harness (base: live rows of Nov 29 per game), ON minus no-op bb/100, 2 seeds. PLO4: people heads-up +1.39 +/- 1.48, three seats +2.05 +/- 1.60, calling station -0.11 +/- 0.08 (FAIL), over-folder +3.35 +/- 1.04, balanced +0.27 +/- 1.02, mirrors heads-up -0.67 +/- 2.08 and six-max +1.05 +/- 0.79. PLO5: people heads-up -0.69 +/- 1.64, three seats +0.07 +/- 1.70, calling station -0.40 +/- 0.41, over-folder +9.28 +/- 2.12, balanced +4.92 +/- 1.53, mirrors heads-up -1.14 +/- 3.43 and six-max +0.55 +/- 1.32. Every no-op 0.00 with 0 divergent deals.
- Flag-off 0 differences in 28,000 (a57ea2048573).

## Size Grade (2026-12-03)

The option replaces a rolled bet size as well as a rolled bet/check: where both arms bet, the V38 engine sizes the bet instead of `sizeBase + 0.15 + U(0, 0.1)` pot. The grades above recorded the action kind only and could not see it (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, P27). Graded with amounts on the G4 nodes (PLO5 heads-up turn, a person, seeds 1, 7, 42, plan injected; bars `plo-lead7-01TLQer8/l13-val/BARREL-SIZE-BARS.md`, written first):

- v1 (this option as built): 102 of 2,797 both-bet node-seeds change size (3.6%, 46 nodes); bands of the changed sizes, rolled <0.4 30 / 0.4-0.7 45 / 0.7-1.1 27 against V38 45 / 0 / 57. Z0 met; Z1 fold equity +1.67 +/- 0.61 bb PASS; Z2 realised -1.13 +/- 2.44 bb PASS; Z3 FAIL (+14.7 points into the <0.4 band, limit 5); Z4 PASS.
- v2 (the size priced on people's answers by size, the Horse's equity and the raise cost; lane `plo-lead7-01TLQer8/l14-barrel2`, bars `BARS-BARREL2.md` written first): 111 size changes, v2 bands <0.4 85 / 0.7-1.1 26 against rolled 40 / 40 / 31. Z1 FAIL -1.83 +/- 0.57 bb; Z2 PASS -0.00 +/- 2.40 bb; Z3 FAIL (+40.5 points); Z4 PASS; against v1 a bet and a check flipped at 10 node-seeds (bars K1, K2 FAIL). Not shipped.

## Tests

`HorseOmahaBarrelPlanRollIsPriced.law.test.ts` (111 real decisions, fast and second look, tables and Lightning; fails when a site returns to a roll: mutation-checked), `anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts` (ratio 1.23 / 1.18, limit 3).

## Watch And Rollback

- Any option receipt in a hand that is not PLO4/PLO5 cash, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- Turn bets it adds against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even): roll back.

## Prior anchor

- Baseline: equilibrium. The V38 EV engine's minimum-defence fold share for every size.
- Population weight: the V38 EV engine's fold model as live (no new people table is read by this option).
- Own record: his read inside V38 as live.
- No unshown cards: at decision time the option reads the public state and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm B vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 3; unchanged 2694; unjudged 2; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm B vs off; replayed 2697 of 2697
- Note (2026-12-01): the audited node replay holds no barrel-plan state (the plan lives in the Horse mind, not in the node), so the V7 continuation and give-up rolls are not reached there; the rows say little. The evidence is the memory-on real-node replay with the plan injected (lane BUILD.md G4) and the fixed-harness grade.
