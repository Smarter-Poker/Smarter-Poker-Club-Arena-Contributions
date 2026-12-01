# omahaPeoplePriorCountsHiddenBets: Authority For The Live Switch

**State: LIVE ON since audit #217, 2026-11-28T07:30:16Z.** Built 2026-11-27 by lead-8 lane OFA (session 013U37ba) on Dan's order of 2026-11-27 12:27 PM ("WE STILL AREN'T EVEN CLOSE TO FIXING THE OVER FOLDING BUG, AND THAT SHOULD BE YOUR NUMBER 1 PRIORITY!"). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaPeoplePriorCountsHiddenBets`). **Evidence MET** (PLO-OWNER lead-12 ruling, 2026-12-01, recorded in "Live Switch Record 2026-12-01" below): every bar lane OFA wrote before its grades has a recorded pass on the final head 39d7b38a except B1 as first written, which was replaced on production evidence and is stated in full below; the audited replay rows read 0 fixed / 0 newly wrong (the replay law holds; the rows are uninformative). Switched ON at audit #217 (2026-11-28T07:30:16Z) by PLO-OWNER lead-10.

## Live Switch Record 2026-12-01 (PLO-OWNER lead-12)

Ruling (PLO-OWNER lead-12, 2026-12-01, verbatim): "KEEP ON. The bm -> bp replacement is ruled a legitimate correction, on production evidence not on the result: production always shows a called river bettor (2,820 of 2,820; lead-9, l9-river/l9-rsr), so the mucking-barreller bot priced a state that cannot occur."

Sources: the lane BUILD.md named in each row (`plo-lead7-01TLQer8/...`), the ON declaration cited by the switch evidence row, and the live rollback read `plo-lead7-01TLQer8/l12-val/READ-0308CT.md` (2026-12-01 09:08Z). Bars are the ones the lane wrote before its grades; "replaced" means the bar was changed and the change is stated.

| Bar (lane OFA, `plo-lead7-01TLQer8/l8-ofa/BUILD.md`, written 19:02Z 2026-11-27)                                            | Recorded grade                                                                                                                                                   | Verdict                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 mucking persistent barreller (bm), zero-equity barrel EV per line not above 0 by more than 2 SE, PLO4 and PLO5 heads-up | bm PLO4 +2.96 +/- 0.47 -> +2.77 +/- 0.53; PLO5 +1.24 +/- 0.62 -> +1.20 +/- 0.68                                                                                  | FAILED as first written. The bot mucks called river bets, which production never does (every called river bettor is shown); replaced by bp (production muck rule): unchanged negative, PASS |
| B2 flop and turn give-up bot (ftk), same bar                                                                               | PLO4 +1.36 -> -1.08 +/- 0.36; PLO5 +0.14 -> -1.34 +/- 0.45                                                                                                       | PASS                                                                                                                                                                                        |
| B3 value-only bettor, not below -2 SE (the lead replaced it with -3.0 / -4.0 bb/100 after the first-version result)        | final head, 2 seeds pooled: PLO4 +0.41 +/- 0.61, PLO5 -0.16 +/- 0.55 (first version PLO5 seed 211 -2.98 +/- 1.25, -2.4 SE)                                       | PASS on both the first-written and the replaced bar                                                                                                                                         |
| B3 flop value-only                                                                                                         | PLO4 -0.86 +/- 1.17, PLO5 -1.43 +/- 1.12                                                                                                                         | PASS                                                                                                                                                                                        |
| B4 people-calibrated responder, not below -1 SE                                                                            | PLO4 -0.71 +/- 1.09 (-0.65 SE), PLO5 -1.12 +/- 1.12 (-1.00 SE)                                                                                                   | PASS (PLO5 at the bar)                                                                                                                                                                      |
| B5 audited replay, fixed at least 2 x newly wrong                                                                          | 0 fixed / 0 newly wrong on both sets (rows below)                                                                                                                | Met trivially; uninformative                                                                                                                                                                |
| B6 flag-off                                                                                                                | 0 differences in 28,000                                                                                                                                          | PASS                                                                                                                                                                                        |
| B7 cost law                                                                                                                | ratio 1.02 / 1.00                                                                                                                                                | PASS                                                                                                                                                                                        |
| Real-node added calls that were recorded calls (report)                                                                    | -3.3 +/- 8.4 bb (n 45)                                                                                                                                           | Not shown wrong                                                                                                                                                                             |
| Live since ON (READ-0308CT)                                                                                                | errors 0, breaker 0; in-scope Horse calls against people: tables +0.76 +/- 5.76 bb (n 174), Lightning -5.43 +/- 2.36 bb (n 29), pooled -0.12 +/- 4.95 bb (n 203) | No rollback trigger. OPEN WATCH: Lightning -5.43 +/- 2.36 (n 29)                                                                                                                            |

## The Defect It Answers

The people-only flop and turn cells behind omahaFlopPressureCapIsPriced and omahaFacingBetPriorIsPeopleMeasured are measured on the bets whose cards were SHOWN at showdown. Of the people's flop or turn bets that were called and not raised (Oct 27 - Nov 27, PLO4/PLO5 cash, public events only; `plo-lead7-01TLQer8/l8-ofa/out/hidden.md`), only 37-57% were shown. The rest were folded later in the hand, mucked at the showdown, or won with no showdown. For example, PLO5 turn heads-up bets of 0.7 pot and over: 329 called, of which 171 shown, 16 mucked, 47 folded later and 95 won with no showdown. The folded and mucked bets are the weak end, and the fit never sees them. Every called river bettor is shown (461 of 461), so the river is not affected.

The same bias defeats the bettor's own record, which counts only shown bets. A barreller who mucks his lost showdowns is read as value-heavy. Lane OFE, PLO5 heads-up, Horse memory on, the serving options on: a persistent air barreller who mucks wins +1.58 +/- 0.60 bb per line (out of position +2.17 +/- 0.84). The Horses fold 70% on the turn against a 45% break-even. The same bot loses -5.52 when it shows its losing hands.

## What It Does

PLO4/PLO5 cash (tables and Lightning), heads-up, inside the two existing priced verdicts (HorseOmahaPeoplePriorHidden.ts):

- **The flop (omahaFlopPressureCapIsPriced) and the turn (omahaFacingBetPriorIsPeopleMeasured).** The people cell is read from split cells, fitted per game. The flop is split by pot type: limped, single-raised, or re-raised (the pooled flop sample is mostly re-raised pots, which are value-heavy). The turn is split by line: the flop checked through, the bettor made the flop wager, or another player did.
- **How the split cells count.** Each split cell counts every hidden bet as non-value, in both units: the price's value region and the record's top-20% unit. A hidden bet is a voluntary give-up (he checked a later street and then folded to a bet) or a muck at the showdown (lead ruling 2026-11-27). A fold facing a raise of his own wager is not counted (a value hand can be outdrawn or priced out). A bet won with no showdown keeps the shown mix. Bets only: a turn raise keeps today's people raise cell.
- **Re-raised pots.** The option does not act in a re-raised pot (two or more preflop raises), on the flop or the turn: today's people cell and the shown-only record stand there. The public data refutes the low-SPR stack-off reading: re-raised give-ups and mucks are deep, SPR 4 and over, like single-raised pots. So the counts give no public reason to treat them differently. But re-raised pots are value-heavy; the serving engine already folds there under the pure-bluff break-even (PLO5 flop 30.7% vs 46.1%; turn 42.0% on 200 people's bets); and the calls a correction added lost (lane OFC: -40.6 +/- 17.2 bb, n 5). The fit still reports the re-raised split cells (hidden counts not counted).
- **Thin cells.** A thin per-game split cell first shrinks toward the same split pooled over PLO4 and PLO5 (30 pseudo-bets, still people data; lead ruling 2026-11-27). What stays thin is then blended toward the equilibrium anchor by its n, using the existing blend with 30 pseudo-bets. It is never replaced by the pooled all-pots cell. There is no clamp on the output.
- **The bettor's own record.** HorseOmahaBetRead now also counts his hidden bets, learned from public folds and the showdown list. With the option on, the record reads shown + hidden against value, in the same unit as the corrected people share.
- **Untouched.** The river, multiway, PLO6, tournaments and hold'em are untouched. Off, every cell, share and record read is exactly today's (law test). No input reads whether a player is a person or a Horse, a name, or an account. No unshown card is read. The option never raises. Receipt: `omaha_hidden_bets_prior_read`.

## What Was Measured

Corrected people shares (fit `server/scripts/omaha-facing-bet-people-prior-fit.ts`, same 26,823-hand people-only export as the current data; generated `HorseOmahaPeoplePriorHidden.data.ts`), selected cells (shown share -> corrected, n shown + hidden):

| cell                                         | shown | corrected | n        |
| -------------------------------------------- | ----- | --------- | -------- |
| PLO5 turn HU big, bettor made the flop wager | 0.356 | 0.493     | 160 + 43 |
| PLO5 turn HU big, flop checked through       | 0.556 | 0.677     | 45 + 17  |
| PLO5 flop HU big, single-raised pot          | 0.271 | 0.571     | 70 + 49  |
| PLO5 flop HU big, re-raised pot              | 0.416 | 0.509     | 245 + 46 |
| PLO4 flop HU big, re-raised pot              | 0.286 | 0.333     | 42 + 3   |

Grades: pending (see Known Limits). They must include the first-encounter / mucking barreller, the value-only bettor, the people-calibrated responder, real-chips natural experiment in re-raised pots, the audited replay and flag-off.

## Bars (lead ruling 2026-11-27 19:3xZ)

- Value-only bettor (turn + river), incremental cost pooled over 2 seeds, point estimate: no worse than PLO4 -3.0 / PLO5 -4.0 bb/100. Any over-fold fix costs something against a never-bluffer; #12116 passed on magnitude bars with an approved cost of PLO4 -2.73, PLO5 -3.93.
- Flop value-only bettor: no worse than -4.0 bb/100, same rule.
- People-calibrated responder: at least -1 SE.
- Flop + turn give-up barreller (mucks) and the production-rule barreller: not profitable for the bluffer.
- Flag-off: 0 of 28,000. Audited replay: fixed at least 2 x newly wrong. Cost law.

## Prior anchor

- Baseline: the balanced non-value share for the price (omahaEquilibriumAnchor; three streets on the flop), the whole prior where a split cell has no bets, and the weight behind a thin one.
- Population weight: the PEOPLE-ONLY split cell, a thin per-game cell shrunk toward the same split over both games by 30 pseudo-bets (people's bets; cards people showed with mucked = false; hidden bets known only from public folds and mucks), weight n / (n + 30), n = shown + hidden; Horse play never enters; never the HUD '\*' rows.
- Own record: his own flop / turn bets of the size, shown and hidden, move the share as a Beta-binomial ratio with 8 pseudo-bets, so his own record dominates from about 8 bets, and a mucking barreller's hidden bets now count.
- No unshown cards: the fit reads only cards people showed; a hidden bet is counted from public events (a fold, a muck at the showdown), never from its cards.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 1; unchanged 868; unjudged 1; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer 5302af2ab3e; source placed verdict-only; arm HB vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 2; unchanged 2695; unjudged 2; set PLO-hand-audit-2026-11-20-to-24; scorer 5302af2ab3e; source placed verdict-only; arm HB vs off; replayed 2697 of 2697

The audited replay runs with no bettor record (verdict-only, memory off), so it tests only the split people cells. It changes 3 of 3,566 audited decisions, all folds that become calls, none judged. It neither supports nor refutes the option.

## Known Limits

- Evidence NOT MET until the pre-registered grades in `plo-lead7-01TLQer8/l8-ofa/BUILD.md` pass.
- A hidden bet counted as non-value is the upper end: a value bet outdrawn and mucked, or a value bet folded to a later raise, is counted as non-value too. Re-raised pots (SPR / stack-off give-ups) are the cell most exposed to this; they must be graded on their own.
- The fit window is Oct 27 - Nov 26 (the current people export); refit with the same script.
