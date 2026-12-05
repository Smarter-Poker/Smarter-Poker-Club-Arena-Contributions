# 2026-12-05 - Daily grade: the range grade's G1 checks itself on the cards of everyone who put chips in

One change to the read-only daily Horse decision grade
(`server/src/benchmark/HorseDailyDecisionGrade.ts`, run by
`server/scripts/horse-daily-decision-grade.ts`). No engine code, option, registry or
migration changes. The validation bar does not move. The range weights do not change.
Nothing here can reach a live Horse decision.

## Why It Broke

The range grade judges the Horse decisions where a person's cards were never shown, by
pricing them against a range built from the public action line. Before its rows are
trusted, each group must pass a declared check against real cards, every day.

Group G2 (preflop decisions that do not close the betting) has been checked on an
unselected sample since Dec 1 (`2026-12-01-the-range-grade-validates-on-chips-in-cards.md`).
Group G1 (every postflop decision, and the preflop decisions that close the betting) was
left on the old truth: a person's cards SHOWN AT SHOWDOWN, plus the heads-up all-in read.
That sample is chosen by what happens AFTER the decision:

- a holding that goes on to a showdown is stronger than the public range at the node;
- a pot the person won without a showdown (the Horse folded, or everyone did) never
  enters it, so the very spots the range grade exists for were the ones its check could
  not see;
- it held only 302 to 605 decisions a day, in the largest pots (mean abs real value 21 to
  79 bb), so the result swung with a handful of hands and with one frequent person.

G1 read NOT GRADED on Dec 2 (gap +16.35 bb against a bar of 15.28) and on Dec 3 (with the
most frequent person excluded, -2.75 against 2.43), and 1,051 and 769 decisions went
unjudged for a reason the grade could not tell apart from range error.

## The Authorization

On Nov 28 the lane lead told the owner (Dan) that `ca_hand_facts.hole_cards` holds the
cards of every person who put chips in, including those who later folded without showing,
that those cards would let the range grade check almost all of its decisions, and that the
lane would not use them without his word. On Dec 1 at 9:13 AM Chicago the owner authorized
that use for G2. On Dec 5 the lead listed the rest again among the open improvements
("Using the stored cards of players who folded would close it; I left that alone"). The
owner's reply, 12:44 PM CST Dec 5, verbatim:

> FINISH UP ANY AND ALL UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS.

That is the authorization. It covers this use only: the daily grade's range-grade
VALIDATION reading, inside the database filter, the stored chips-in cards of people
(`invested > 0`) to compare the range-priced value with the real-card value.

## The Privacy Limits (Unchanged, Restated, Pinned)

- The owner rule of 2026-11-13 11:42 PM Chicago stands: the cards of a hand folded with no
  chips in are never stored or reconstructed. The statement keeps `f.invested > 0`, and the
  one reader (`storedPersonCards`) drops any row with nothing invested or belonging to a
  Horse, exactly as the all-in path does.
- The cards are validation truth for the range grade and nothing else: the gap between the
  range-priced and the real-card value, in aggregate. No Horse decision is graded or
  flagged on them. The real-card grade keeps its two sources (a showdown; chips in and
  all-in, heads-up).
- Never printed, never logged, never in the report JSON or the markdown, never in a
  scratch file. No hand id, no card, no user id in any output. People appear by table
  alias only, as before.
- An information split never shows fewer than 10 decisions.
- Offline grading code only (`server/src/benchmark`, `server/scripts`).

The grade's header now states the third source, its exact filter and its single permitted
use. `HorseDailyDecisionGradeChipsInTruth.law.test.ts` pins all of it.

## What Changed

- G1's verdict is taken on every G1 decision where EVERY live person already had chips in
  the pot when the Horse decided (the public seat line at the node: invested beyond an
  ante, or a wager on the street), priced on the cards the hand facts store for those
  chips. It is the sample rule G2 has used since Dec 1. It was declared for G1, with the
  bar and the evidence windows, before the first run (criteria file sha256
  `89b2c23d2d7c0e29...`, 12:53 PM Chicago Dec 5).
- The bar is the same bar: n >= 60; sign agreement >= 70%; mean gap within 2 SE and within
  25% of mean abs real; on all validation decisions and again with the sample's own most
  frequent person excluded. Fewer than 60 decisions reads NOT GRADED with the reason. It
  never passes by smallness.
- G1 stays one group. G2 is exactly as on main (two-way and three-or-more, each alone).
- The showdown-only figure stays in the report as a second row, marked "showdown only,
  comparison". It decides nothing.
- The report now says, for each group, how many of its range-graded decisions are in the
  sample and why the rest are not (a live person with no chips in yet; no stored card; a
  Horse's kept cards missing).
- For reading only: G1's gap split by game (Hold'em, PLO), cash or tournament, and street.
- Flags, the watch mark, the one-person rule, the repeat-day rule and the pooled section
  are untouched (#12322, #12415).

Saved report JSON: fields are added, none renamed or moved. `range.validation[]` gains
`coverage` (both groups), and for G1 `showdownOnly`, `bySpot` and `bySpotSmall`; G1's
`truth` now reads `chips_in` (it read `showdown`). `verdict`, `all` and
`excludingTopPerson` stay where they were and now hold the chips-in figures for G1, as
they have for G2 since Dec 1. A read that does not select the stored cards is judged on
the showdown exactly as before.

## Is The New Sample Really Unselected?

A decision enters the sample when every live opponent's cards are known. With the stored
chips-in cards that depends on one thing: each live person had chips in the pot at the
node. That is a public fact fixed BEFORE the Horse acts. Whether the person later folds,
calls, shows or mucks no longer matters, because the hand facts store the cards of anyone
who paid, and a person with chips in at the node has paid.

What could still select, and how each is handled:

1. A live person with NO chips in yet at the node (possible only preflop: no blind, still
   to act). His cards are stored only if he goes on to pay, so reading them would bring
   the old selection back. Such a decision stays out, even when his cards are in the
   table, and the report counts it. Measured, Nov 28 to Dec 5: 0 of 10,638 G1 decisions
   and 29 of 13,756 G2 decisions (0.2%).
2. Chips in at the node but no stored card. Measured: 0 decisions. Storage is complete:
   21,939 of 21,939 person rows with chips in carry cards (windows ending Nov 21 to Dec 5,
   Hold'em 8,494, PLO 13,445), every one with the full dealt count for its game (2, 4, 5
   or 6), and all 4,565 that were also shown at showdown equal the shown cards. No row
   with nothing invested carries a card (0 of 9,244).
3. A person who paid only an ante counts as "not in the pot" (the conservative reading).
   Same handling as 1.
4. A Horse's kept cards missing: the decision stays out and is counted. Measured: 0.
5. Decisions the range grade cannot price at all (no Horse cards, no board, too thin a
   range) are in neither column. Bomb pots and games outside Hold'em and PLO are not
   graded at all, as before.

So in these eight windows the sample is the whole of G1: 10,638 of 10,638 range-graded
decisions, against 3,798 on the showdown sample.

## What The Unselected Sample Shows (Eight Windows, 5:00 AM To 5:00 AM Chicago)

Gap = range-grade mean minus real-card mean, bb per decision. Bar = the smaller of 2 SE
and 25% of mean abs real. Each window was run once on this branch
(`hd-01TLQer9/tmp/chipsin/out/`); the showdown column reproduces the archived reports.

| Window ending | Showdown only (before): n, gap, bar, verdict     | Chips-in (now): n, gap, SE, bar, verdict | Chips-in, top person excluded: n, gap, bar |
| ------------- | ------------------------------------------------ | ---------------------------------------- | ------------------------------------------ |
| Nov 28        | 605, +1.21, 4.51, PASS                           | 1,630, -0.40, 1.05, 2.10, PASS           | 1,084, -0.56, 3.12                         |
| Nov 29        | 545, -2.84, 8.65, PASS                           | 1,811, -1.87, 1.64, 3.28, PASS           | 501, -0.01, 1.36                           |
| Nov 30        | 595, +11.81, 12.32, PASS                         | 1,638, +3.31, 2.74, 5.47, PASS           | 378, +0.32, 2.33                           |
| Dec 1         | 582, +5.02, 13.91, PASS                          | 1,609, +2.84, 2.95, 5.91, PASS           | 711, +0.29, 1.14                           |
| Dec 2         | 380, +16.35, 15.28, FAIL                         | 1,051, +3.25, 3.34, 6.68, PASS           | 177, -1.22, 3.30                           |
| Dec 3         | 308, -0.71, 6.88, FAIL (excluded: -2.75 vs 2.43) | 769, +1.59, 2.06, 4.13, PASS             | 484, -0.47, 1.96                           |
| Dec 4         | 481, +1.47, 4.48, PASS                           | 1,233, +0.77, 1.12, 2.24, PASS           | 857, +1.11, 3.18                           |
| Dec 5         | 302, -6.16, 6.41, PASS                           | 897, -0.95, 1.69, 3.38, PASS             | 400, +0.67, 1.60                           |

Reading:

- G1 passes on all eight windows on the unselected sample, under a bar that is about half
  as wide as before on every day (2 SE of 2.10 to 6.68 against 4.48 to 15.28). Nothing was
  tuned.
- The two NOT GRADED days are graded: 1,051 decisions on Dec 2 and 769 on Dec 3.
- The largest showdown gaps were mostly selection: +16.35 reads +3.25 and +11.81 reads
  +3.31 on the whole sample.
- Sign agreement is 73% to 77% each day against the floor of 70%. It passes, with little
  room. Pooled over the eight windows: 10,638 decisions, gap +1.01 bb, SE 0.81.
- By game, cash or tournament, and street, pooled over the eight windows (information),
  no split is beyond 2 SE except one of fourteen: PLO cash flop, +1.37 bb on 3,066
  decisions (SE 0.63; mean abs real 25.8 bb). It is not beyond 2 SE on any single day.
  One in fourteen at that level is what chance gives; it is a row to watch, not a finding.
- G2 is unchanged by this change, number for number.

## Seven Earlier Windows: G1 Does Fail On The Unselected Sample On Three Days

The eight windows above were the declared evidence. The seven windows before them (ending
Nov 21 to Nov 27) were then run once each to measure coverage back to Nov 20. They are
reported here because they are not all passes.

| Window ending | Showdown only (before): n, gap, bar, verdict     | Chips-in (now): n, gap, bar, verdict             | Chips-in, top person excluded: n, gap, bar |
| ------------- | ------------------------------------------------ | ------------------------------------------------ | ------------------------------------------ |
| Nov 21        | 214, +7.15, 9.36, PASS                           | 499, +2.13, 4.64, PASS                           | 385, +0.88, 3.57                           |
| Nov 22        | 468, -3.16, 5.11, FAIL (excluded: -3.64 vs 2.43) | 1,739, -2.41, 2.03, FAIL                         | 838, -0.15, 1.05                           |
| Nov 23        | 319, -5.12, 6.57, PASS                           | 1,095, -2.64, 2.39, FAIL                         | 470, +0.16, 0.65                           |
| Nov 24        | 940, -2.75, 2.93, PASS                           | 2,735, -0.34, 1.54, PASS                         | 1,565, -0.38, 2.58                         |
| Nov 25        | 453, -4.02, 3.45, FAIL                           | 1,361, -0.47, 1.56, PASS                         | 917, -0.82, 2.07                           |
| Nov 26        | 834, -1.53, 2.59, PASS                           | 2,843, +0.01, 1.16, PASS                         | 2,235, -0.20, 1.36                         |
| Nov 27        | 235, -3.03, 4.61, PASS                           | 833, -0.63, 2.73, FAIL (excluded: +0.97 vs 0.89) | 354, +0.97, 0.89                           |

- Over all fifteen windows G1 passes on 12 on the unselected sample and is NOT GRADED on 3
  (Nov 22, Nov 23, Nov 27). On the showdown sample it passed on 11 and missed on 4 (Nov
  22, Nov 25, Dec 2, Dec 3). Coverage is the same: 21,743 of 21,743 G1 decisions in the
  sample (7,261 on the showdown sample); G2 23,870 of 23,909, with 39 left out for a
  live person not yet in the pot.
- Nov 22 and Nov 23 are range error, not selection. The range grade read the Horses as
  losing 2.4 and 2.6 bb per decision LESS than the real cards say. It sits in PLO cash
  river decisions (-16.06 bb, SE 6.09, on 205 decisions; -24.07, SE 11.76, on 80) and in
  the decisions against the most frequent person: with that person excluded the gap is
  -0.15 and +0.16. On those two days that person's river holdings in PLO cash were
  stronger than the public range gives him. Pooled over Nov 21 to 27 the PLO cash river
  gap is -7.08 bb (SE 2.91, 1,048 decisions); over Nov 28 to Dec 5 it is +4.05 (SE 6.36,
  1,052 decisions). So it is not a steady bias of the weights in one direction.
- Nov 27 misses by 0.08 bb, on the person-excluded check only (+0.97 against 0.89, 354
  decisions), spread over small Hold'em flop and turn splits.
- Nothing was tuned for any of this. The bar and the weights are as they were.

## What It Still Cannot Grade

- This check tests the RANGE only. Both columns price the decision the same way (no
  betting after it), so it cannot show whether that pricing is right.
- G1 is one group. PLO cash pots are so much larger than the rest (mean abs real 26 to
  125 bb against 2 to 27) that they set the standard error of the whole group, so an
  error confined to Hold'em or to tournaments could sit inside the bar. The split table
  is printed so it can be seen; validating G1 by game the way G2 is validated by players
  in the pot is a design for the lane lead, not built here.
- G2 two-way and G2 three-or-more still miss the bar on some days (two-way on six of the
  eight windows, three-or-more on two). They were already on the unselected sample, so
  that is range error, and nothing was changed to move it.
- A node with a live person who has no chips in yet has no real-card check (0.2% of G2).
- The real-card grade is as it was: a heads-up fold to a bet that is not all-in is still
  not graded on real cards. These stored cards are not used for that.

## Tests (They Fail On The Previous Code)

- `HorseDailyDecisionRangeGrade.test.ts`: a postflop decision is priced on the stored
  cards of a person who paid and was never shown, the same number the showdown gives for
  the same cards, and the range grade does not move with them; a G1 node with a live
  person not yet in the pot stays out even though his cards are stored, with the reason
  counted; a fact with nothing invested is never read; G1 passes on the unselected sample
  while the showdown sample fails beside it; THE BAR IS NOT LOOSENED (G1 fails on the
  unselected sample while the showdown sample passes, and is NOT GRADED with no flag); too
  few decisions is NOT GRADED with the reason; the most frequent person is excluded on the
  chips-in sample; a read without the stored cards is judged on the showdown as before;
  the coverage line; the split never shows under 10 decisions and never changes the
  verdict; no card, hand id, user id or per-decision reason in the JSON or the markdown,
  and the real-card sections are byte for byte what they are without the stored cards.
- `HorseDailyDecisionGradeChipsInTruth.law.test.ts` (law entry updated): the lookup sits
  in one expression of `rangeGradeHand` behind the chips-in-before-the-decision test; the
  number it yields is read by the validation alone; the real-card grade keeps its two
  sources; no renderer and no section builder names it; the header states the third
  source, its filter and its single use with the owner's words verbatim; the bar and both
  declared samples.
