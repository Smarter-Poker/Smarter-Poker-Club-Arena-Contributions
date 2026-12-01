# omahaTurnBetPriorIsPotTypeSplit: Authority For The Live Switch

Built 2026-12-01 by PLO-OWNER lead-12 worker RR-TURN (session 01BNteGY9SwWGxhxm8ZQTVDj; lane record `plo-lead7-01TLQer8/l12-rrturn/BUILD.md`) for cause 2 of the 96-hour audit of one frequent PLO5 player (`l12-woo96/CAUSES.md`): Horse turn folds facing a wager in 3-bet+ pots. Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaTurnBetPriorIsPotTypeSplit`; compiled scope 0 = PLO4 and PLO5). Pair parent `omahaFacingBetPriorIsPeopleMeasured` (it acts only with it on; its multiway part acts only inside `omahaTurnFacingBetPriorIsLineSplit`).

**Evidence NOT MET for PLO5; Evidence NOT MET for PLO4 (2026-12-01).** **State: OFF** (registered by migration 20261201125158, no switch row). PLO5: the memory-on real-node over-call bar FAILS as written. Two heads-up cells go below the pure-bluff break-even by more than 2 SE where the served engine was not: a person's 0.7 to 1.1 pot turn bet after his own flop wager (zero-equity bluff -10.35 +/- 11.09 -> -26.37 +/- 10.97 bb per bet, n 292) and after another player's flop wager (-18.79 +/- 10.66 -> -24.78 +/- 10.52, n 153; fold rate .373 against .468, -2.45 SE). The checked-flop line closes (+15.99 +/- 3.56 -> +2.51 +/- 3.62, n 390). Real added calls win (+55.66 +/- 36.86 bb, n 30; checked-flop sub-cell +30.31 +/- 21.01, n 20). PLO4: real-node evidence is thin (9 changes, 2 real added calls); the over-call bar is not failed there, but the harness cards do not reach the option (see below). Do not switch on.

## The Defect It Answers

The turn facing-bet price (`omahaFacingBetEv`'s verdict, `HorseLogic.omahaFacingBetEvOf`) prices a bettor as a value region plus a non-value share q. In a re-raised pot (two or more preflop raises), q came from one people cell per size that pools every pot type and every flop line. Heads-up that cell is #12116's (A's hidden-bets cells stand aside in re-raised pots). Multiway it is B's line cell, which is pot-blind. People's shown turn bets are not the same hands in a re-raised pot. Fit on the people export of Oct 27 to Nov 30, heads-up, 0.7 pot and over, the share outside the price's value region is .461 in re-raised pots (n 217), .312 in single-raised pots (n 138) and .391 pooled (the served cell, n 297). Inside re-raised pots it depends on the line: after his own flop wager .405 (n 131), after another player's .462 (n 39), after a checked flop .617 (n 47). Class K3.

A second defect sits in the bettor's record. The record is the learner's cell (`HorseOmahaBetRead`: his barrels `cells2` when he made the first bet of the flop, otherwise every first turn bet), in the learner's size buckets, heads-up and multiway pooled, pot-blind, shown only. #12116 compares it with people's line-blind heads-up share in the PRICE's size bucket (big .434), not with people's share in the record's own cell (big barrels .393). An average barreller's record therefore cuts q by about a tenth. Class K4, the family of #12345.

Measured where it matters (memory-on real-node replay, below): heads-up PLO5, a person's 0.7 to 1.1 pot turn bet after a CHECKED flop in a re-raised pot, the served engine folds 63% against a 47% break-even: a zero-equity bluff makes +15.99 +/- 3.56 bb per bet (n 390). Lead-11 measured +15.37 +/- 4.21 and left it open after E's re-raised key lost on real hands.

What it is not: the safety margin is `facingBetEvMargin` (0.02) times the final pot. EV scales with the pot the same way, so the margin asks the same equity edge at every pot size and has no arithmetic error. The categorical paired-board fold never decides where this verdict exists (`omahaFacingBetEvRule` runs after it in both decision chains). On a paired turn the constant that acts is inside the verdict: the 0.42 realization cap.

Scope of the audit's number: of the 63 audited turn folds behind cause 2 (+3,722 bb by the audit), the audit's best action is a raise on 56. Calling has positive EV by the audit's own prices on 22 and is above tolerance on 14 (+1,182 bb). A fold to call fix can only take that part.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), the turn, a BET (never a raise) in a RE-RAISED pot (two or more preflop raises, `omahaPeoplePriorFlopPotOf`). Heads-up, inside `omahaFacingBetPriorIsPeopleMeasured`'s price; multiway, inside `omahaTurnFacingBetPriorIsLineSplit`'s price.

- The people cell is people's shown turn bets of re-raised pots of the bettor's flop line (x: the flop checked through, b: he made a flop wager, c: another player did) and size, heads-up or multiway, PLO4 and PLO5 pooled (`HorseOmahaTurnPotPrior.data.ts`, from `server/scripts/omaha-facing-bet-people-prior-fit.ts`, people export Oct 27 to Nov 30, 29,651 hands). It is shrunk toward the same pot type pooled over the lines (30 pseudo-bets), then blended toward the equilibrium anchor (30 pseudo-bets) as before.
- His record is the learner's own cell (`omahaBetReadOwnCellOf` with the learner's barrel key `omahaBetReadIsLaterBarrel`), read against people's share in that record's own unit: the learner's cell and size bucket, pot-blind, heads-up and multiway pooled, shown only (`omahaTurnPotRecordReference`).
- On a paired turn the non-boat realization (today the constant 0.42) is the measured share of people's called heads-up turn bets after which the bettor made no river wager (re-raised .464, n 97; every pot .505, n 208; shrunk .474).
- Hidden bets are reported in the data and never counted (re-raised pots keep the shown-only unit, as `omahaPeoplePriorCountsHiddenBets` rules).
- The verdict with this read is used only where the served verdict folds and it calls: the option turns a fold into a call and nothing else. No clamp, no size rule, no identity input, no unshown card. PLO6, tournaments, the flop, the river, raises and single-raised or limped pots are untouched. Receipts `omaha_turn_pot_prior_read`, `_priced`, `_multiway`, `_record_read`, `omaha_turn_pot_paired_realization_read`, acted `omaha_turn_pot_prior_call`. Staged for shadow re-decision on the turn.

## What Was Measured

Memory-on real-node replay: the repository's `server/scripts/horse-memory-replay.ts` (production-shaped as-of opponent history and bet-read learner), seeds 1/7/42 majority. Switch rows live at 2026-12-01 12:00Z, shadow rows read as off, runtime-setting game scopes applied per game. Re-raised-pot turn decisions of Horses: R1 = the 31-day turn set of lead-8 (Oct 27 to Nov 26; PLO5 1,708, PLO4 405) and R2 = the 96-hour audit (Nov 27 to Dec 1; PLO5 1,337). Control: the re-raised river decisions of R2 (631).

- Changes: 97 of 3,450 re-raised turn decisions, every one fold to call (PLO5 63 + 25, PLO4 9). River: 0 changes and 0 receipts.
- Heads-up, a person's first turn bet, zero-equity bluff bb per bet (served -> on), fold rate against break-even:

| cell (heads-up, re-raised pot)                | n     | break-even | fold served / on | bluff served     | bluff on                  |
| --------------------------------------------- | ----- | ---------- | ---------------- | ---------------- | ------------------------- |
| PLO5 checked flop, 0.7-1.1 pot                | 390   | .47        | .63 / .51        | +15.99 +/- 3.56  | +2.51 +/- 3.62            |
| PLO5 checked flop, 0.4-0.7 pot                | 97    | .34        | .46 / .44        | +12.36 +/- 6.86  | +11.38 +/- 6.87           |
| PLO5 his flop wager, 0.7-1.1 pot              | 292   | .47        | .46 / .42        | -10.35 +/- 11.09 | -26.37 +/- 10.97 (z -2.4) |
| PLO5 another player's flop wager, 0.7-1.1 pot | 153   | .47        | .41 / .37        | -18.79 +/- 10.66 | -24.78 +/- 10.52 (z -2.4) |
| PLO5 all lines                                | 1,225 | .42        | .46 / .40        | -5.61 +/- 3.63   | -15.38 +/- 3.59 (z -4.3)  |
| PLO4 checked flop, 0.7-1.1 pot                | 26    | .47        | .69 / .58        | +22.28 +/- 9.76  | +15.17 +/- 10.21          |
| PLO4 all lines                                | 95    | .37        | .38 / .34        | -17.14 +/- 8.45  | -19.92 +/- 8.37           |

- Real added calls (the option calls, served folds, the Horse really called), realised bb from the call on, public results only: all +55.05 +/- 34.70 (n 32). Against people +67.86 +/- 40.31 (n 27). PLO5 +55.66 +/- 36.86 (n 30). PLO4 +45.82 +/- 78.96 (n 2). Checked-flop sub-cell +30.31 +/- 21.01 (n 20); E's re-raised checked-flop key lost -23.09 +/- 8.52 (n 9), and this cell does not repeat that. Tables +67.69 +/- 42.13 (n 26), Lightning +0.27 +/- 25.01 (n 6), multiway -346.35 (n 1).
- The audited folds of cause 2 (63, memory on): 4 change, all fold to call. Fixed 2 by the audit's call price (+17.69, tol 9.30; +13.56, tol 6.08), within tolerance 2 (-13.46, tol 18.23; -0.90, tol 5.18), newly wrong 0.

## Bars And Results

Bars were written before any grade (lane BUILD.md, "BARS").

- T0 flag-off: 0 differences in 28,000 decisions (`scripts/ops/horse-flag-off-check.sh --set full`, head c68a8f3e4270 after the merge of origin/main 40217974d9e2, against that base): PASS. Cost law ratio 1.05 (telemetry off) / 1.07 (on), limit 3: PASS.
- T1 direction: 97 of 97 changes fold to call; 0 river changes: PASS.
- T2 over-call on the memory-on replay: PLO5 FAIL as written (his-flop-wager and other-player's-flop-wager 0.7-1.1 pot cells, and PLO5 pooled, go below the pure-bluff break-even by more than 2 SE where the served engine was not). PLO4: no cell crosses (thin). The checked-flop cell closes in both games.
- T3 real added calls: PASS (PLO5 +55.66 +/- 36.86, n 30; checked-flop sub-cell +30.31 +/- 21.01, n 20); PLO4 THIN (n 2).
- T4 harness value-only (fixed harness `server/scripts/horse-grade.ts`, served base, ON minus same-seed no-op, seeds 211 + 212): first card PLO4 HU -0.24 +/- 0.24 (1 divergent deal), PLO4 6-max -2.16 +/- 2.16 (1), PLO5 HU 0.00 (0), PLO5 6-max -0.48 +/- 3.43 (5). Divergent below 30 everywhere, so by the bar the 4x card is the result: PLO4 HU -0.11 +/- 0.08 bb/100 (2 divergent in 48,000 deals), PLO4 6-max +0.36 +/- 1.36 (8 in 16,000), PLO5 HU 0.00 (0), PLO5 6-max +1.12 +/- 1.49 (8). Inside the -3.0 / -4.0 limits, but the bar asks for at least 30 divergent deals and the 4x card still has 0 to 8: UNINFORMATIVE, not a pass (the fixed harness rarely deals a re-raised turn where a Horse folds a bet near the price).
- T5 people-calibrated responder: PLO4 HU +0.82 +/- 0.60, 6-max -2.16 +/- 2.16 (-1.00 SE, at the bar); PLO5 HU -0.60 +/- 1.54, 6-max +1.95 +/- 3.24: PASS, on 1 to 6 divergent deals (near-uninformative).
- T6 mirrors (seeds 311 + 312): HU PLO4 +0.20 +/- 1.77 (357 divergent), PLO5 +1.10 +/- 3.08 (868); 6-max PLO4 -0.98 +/- 0.71 (-1.4 SE), PLO5 -0.92 +/- 0.83 (-1.1 SE): PASS.
- T7 audited-decision replay as served (memory off, repository method):

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm T vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm T vs off; replayed 2697 of 2697

  Repo law PASS; the lane 2x bar is uninformative (0 judged changes). With memory on, the 63 audited folds of cause 2: fixed 2, newly wrong 0.

- T8 behaviour law on real audited nodes (108-node fixture: 62 folds the option calls in the fast and second look, 14 of them Lightning; 16 unchanged; 30 single-raised controls): PASS. Replacing the gate with false fails 2 tests; reverting the unit fix fails the unit law.

## What Is Not Proven

- The PLO5 over-call failure sits on the bet-flop lines (b, c). This option does not separate them, and splitting it after the bars were read would be tuning. A follow-up option with its own pre-registered bars is the lead's call.
- PLO4: 9 changes, 2 real added calls; the fixed harness barely reaches re-raised turns facing a bet (value-only and people cards: 0 to 6 divergent deals).
- The audit's raise valuation (56 of 63 best = raise) is not taken: non-nut hands never raise the turn.
- Two pair the audit put below .30 equity realises +92.9 +/- 38.6 per call (n 27, the audit's own sample). On the 11 audited heads-up two-pair folds the verdict's win probability (.236) agrees with the audit's equity (.234) against a .302 price. That realised value is not reproduced by any one-street price and is not built here.
- Gaps left in the served path: #12116's record comparison (K4) with the option off, and B's multiway path, which reads a shown-only record against a hidden-counted reference.
