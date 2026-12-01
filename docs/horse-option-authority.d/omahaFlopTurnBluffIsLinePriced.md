# omahaFlopTurnBluffIsLinePriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261130050431_horse_option_register_flop_turn_bluff_is_line_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaFlopTurnBluffIsLinePriced`, compiled scope 0 = PLO4 and PLO5.

**Evidence NOT MET for PLO5 (2026-12-01, version L4): every bar passes except the audited-replay lane bar (fixed at least 2x newly wrong on each audit set), which has no PLO5 evidence on the daily 2026-11-25 set (0 fixed / 0 newly wrong) and passes on the Nov 20-24 set (27 / 3); the repo replay law (newly wrong never above fixed) holds on both sets. Evidence NOT MET for PLO4 (2026-12-01): the audited replay fails (daily 3 / 3, Nov 20-24 0 / 11); PLO4 does not ship.** Scope to publish before any switch write: `horse.omahaGameScope.omahaFlopTurnBluffIsLinePriced` = 5 (PLO5 only), and the same value for `horse.omahaGameScope.omahaFlopTurnBluffRollIsPriced`, which is switched together with this option and never without it. ON in PLO5 is to be judged only by the pre-registered live shadow read (lane record `plo-lead7-01TLQer8/l12-line2/SHADOW-BARS-omahaFlopTurnBluffIsLinePriced-L4-PLO5.md`). This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk); finished 2026-12-01 by PLO-OWNER lead-12 worker LINE (version L, `plo-lead7-01TLQer8/l12-line/BUILD.md`) and corrected by lead-12 worker LINE2 (versions L2, L3, L4, `plo-lead7-01TLQer8/l12-line2/BUILD.md`), on Dan's order of 2026-11-29 2:12 PM CST ("CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)").

## The Defect It Answers

The V38 EV engine prices a Horse's heads-up flop and turn bets with mdfFold s / (P + s) x foldMul, foldMul from OMAHA_EV_FOLD_MODEL foldOverMdf (PLO4 1.289, PLO5 1.458), fitted on every seat of every pot pooled. Heads-up, people fold at about the equilibrium (0.88 to 1.18 times s / (P + s), 27,759 people hands), so V38 credited his fold 30 to 50% too high; and the flop/turn semi-bluff table, the V86 probes and the V7 turn plan rolled bluffs at fixed frequencies (`omahaFlopTurnBluffRollIsPriced` routes them to this price).

## What It Does (version L4)

PLO4/PLO5 cash in the priced scope (`omahaPricedInScope`), heads-up, flop or turn, nothing to call, the decision prices two LINES on the same footing (HorseOmahaV38PeopleFold.ts THE LINE, HorseEvEngine.evaluateSpot):

- his fold share to every bet size: m x s / (P + s), m = his record -> people's heads-up cell (line, pot type, size) -> 1;
- the bet: f P + (cont - rho) EV_band + rho max(-s, EV facing the raise): rho = people's measured raise share of that cell (HorseOmahaLineRaiseBranch.ts; the Horse's equity against the raisers by the engine's continuing-range identity; the answer by omahaPricedSitesFlopRaiseAnswer); the called band keeps the bet line's later value (1 - eqBand) x Qb x W_next(P + 2s);
- the check: realized equity x pot + (1 - eq) x Qc x W_next(P): a check keeps its own later line (he checks it through, the Horse bets the next street);
- W = the later-street zero-equity option value, the better of the Horse's bet and check lines there, never below 0; Q = people's measured chance to check the line through (lead cells, 28,373 people hands Oct 28 - Nov 30, public actions only); the river leg counts only the live river logic's measured share of bluffs (rho_r, the R+C column when `omahaRiverBluffRollIsPriced` and `omahaRiverBluffIsPricedOnPeopleFolds` are both on);
- the decision is deterministic: the best bet size only when its EV beats the check's by more than SE(Delta), the measurement error of the people / record cells both lines read (kept per cell, so shared cells cancel in the difference); otherwise the check. No indifference roll. (V38's equity input is a seeded Monte Carlo estimate, as before; the rule itself draws nothing.)

Receipt `omaha_flop_turn_line_priced`. No identity input, no size rule, no clamp, no frequency cap.

## What Was Measured (version L4, lane BUILD.md, bars written before every run)

Bars were written in the lane BUILD.md before every run; a failed bar is recorded, never re-seeded.

- Audited-decision replay (scripts/audited-decision-replay.ts, verdict-only, seeds 1, 7, 42, the live switch rows of 2026-12-01), with `omahaFlopTurnBluffRollIsPriced`: daily 2026-11-25 set fixed 3 / newly wrong 3, Nov 20-24 set 24 / 14 (both games). By game: PLO4 3 / 3 and 0 / 11 (fails; 12 of PLO4's 14 newly wrong are baseline flop c-bets with a pair that the measured-edge rule checks: their edge over the check is 1 to 4% of the pot, inside the error of the PLO4 turn cells the line value rests on); PLO5 0 / 0 (no judged PLO5 change on the daily set) and 27 / 3. L alone: 0 / 2 and 12 / 10. Earlier versions on the same sets (lane record): L 8 / 18 and 48 / 34 with F; L2 9 / 9 and 51 / 20; L3 8 / 5 and 44 / 15.
- Memory-on real-node replay (6,139 PLO4/PLO5 decisions with nothing to call in hands with a person, Nov 24 to 29, 3 seeds): heads-up bluff-class bet% live -> L4 with F, people's own bet% in brackets: PLO5 flop c-bet 62.4 -> 79.3 (52), flop stab 44.4 -> 54.1 (49), turn barrel 60.1 -> 61.8 (61), turn delayed 37.0 -> 50.0 (53), turn probe 55.3 -> 50.4 (63), turn stab 25.0 -> 12.5 (51, 24 node-seeds); PLO4 flop c-bet 65.1 -> 69.6 (50), flop limped 26.8 -> 5.7 (31), turn barrel 53.1 -> 42.0 (58), turn probe 48.0 -> 33.3 (26). No new under-bluffed cell by the bar (single-street zero-equity value against people above 2 SE) and no cell whose zero-equity line loses by more than 2 SE gets more bluffs. Read against the line value instead, PLO5 turn probe and turn stab and PLO4 flop limped and turn barrel sit further below people's bet% than live does: the live shadow read must watch them.
- Receipts: every rolled heads-up flop/turn table bluff yields (ft*bluff_baseline*\* PLO4 231 / PLO5 460 -> 0 / 0); v86_range_cbet_or_probe 0.
- Cost law: ratio 2.21 / 1.17 (telemetry off / on), limit 3. Flag-off: see the pull request.

Fixed harness (scripts/horse-grade.ts, ON minus the same-seed no-op, bb/100, pooled over 2 seeds; probes 6,000 deals seeds 611/612, three seats 621/622, mirrors seeds 631/632; base = the live switch rows of 2026-11-29 with the v18 game scopes; every no-op 0.00 with 0 divergent deals), L4 with F:

| card                      | PLO4                 | PLO5                 | bar                     |
| ------------------------- | -------------------- | -------------------- | ----------------------- |
| people responder heads-up | -0.84 +/- 2.33 PASS  | +3.02 +/- 3.11 PASS  | >= -1 SE                |
| people responder 3 seats  | +5.54 +/- 2.80 PASS  | +1.44 +/- 3.16 PASS  | >= -1 SE                |
| calling station           | -0.20 +/- 1.50 PASS  | +0.08 +/- 1.50 PASS  | >= -1 SE                |
| over-folder               | +13.23 +/- 2.13 PASS | +13.38 +/- 2.56 PASS | point >= 0 and >= -1 SE |
| balanced                  | -0.18 +/- 2.26 PASS  | -0.54 +/- 2.70 PASS  | >= -2 SE                |
| mirror heads-up           | +1.32 +/- 2.96 PASS  | +0.13 +/- 3.41 PASS  | >= -2 SE                |
| mirror six-max            | +3.46 +/- 1.70 PASS  | +0.32 +/- 2.06 PASS  | >= -2 SE                |

ON-divergent deals over the people and mirror cards: PLO4 3,347, PLO5 4,056.

What is not proven: no added or removed decision of this option has been read against live people; the audited replay gives PLO5 no evidence on the daily set; the raiser equity uses the engine's continuing-range identity, not an exact sample; the fold and raise errors of one cell are treated as independent (their small negative correlation is ignored).

## Prior anchor

- Baseline: equilibrium (m = 1; lead share 0 where nothing is measured; raise share from the street's size cell).
- Population weight: PEOPLE-ONLY heads-up answers (HorseOmahaV38PeopleFoldTables.json, scripts/ops/omaha-v38-people-fold-fit.mjs: fold and raise cells 27,759 hands Oct 28 - Nov 29; lead cells 28,373 hands Oct 28 - Nov 30), each cell shrunk to its parent by k = 27.8.
- Own record: his public fold records (c-bet counts, turn first-wager records, durable fold-to-bet counters) move people's fold multiplier; no own record is read for raise or lead shares.
- No unshown cards: the fits read public actions only; at decision time the option reads the public state and the deciding Horse's own cards.

## Replay

- Replay: fixed 0; newlyWrong 2; changed 5; unchanged 864; unjudged 2; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm L4 vs off; replayed 869 of 869
- Replay: fixed 12; newlyWrong 10; changed 43; unchanged 2654; unjudged 19; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm L4 vs off; replayed 2697 of 2697
- Replay: fixed 3; newlyWrong 3; changed 12; unchanged 857; unjudged 5; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm L4F vs off; replayed 869 of 869
- Replay: fixed 24; newlyWrong 14; changed 80; unchanged 2617; unjudged 39; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm L4F vs off; replayed 2697 of 2697
- Replay: fixed 1; newlyWrong 16; changed 34; unchanged 835; unjudged 17; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm L vs off; replayed 869 of 869
- Replay: fixed 27; newlyWrong 28; changed 86; unchanged 2611; unjudged 30; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm L vs off; replayed 2697 of 2697
