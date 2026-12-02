# 2026-12-01 - Daily grade: the range grade's G2 is validated on the stored chips-in cards, an unselected truth

One change to the read-only daily Horse decision grade
(`server/src/benchmark/HorseDailyDecisionGrade.ts`, run by
`server/scripts/horse-daily-decision-grade.ts`). No engine code, option, registry or
migration changes. The validation bar does not move.

## Why It Broke

The range grade prices every Horse decision against ranges built from public actions,
and must pass a declared validation against real cards before its rows are trusted. For
its preflop group G2 (preflop realisation 1) the only real cards of a person were cards
SHOWN AT SHOWDOWN. A holding that reaches a showdown is stronger than the public range at
the preflop decision, so the truth sample was selected by the showdown. The grade could
not tell that selection apart from range error (changelog of 2026-11-27), and G2 missed
its bar on Nov 27, Nov 28, Nov 30 and Dec 1, leaving 1,100 to 2,700 decisions a day with
no judgment. An attempt with forced-show hands had too few hands.

## What The Rule On Cards Says

- Dan, 2026-09-01, verbatim (migration
  `20260901200000_no_cards_for_hands_nobody_paid_into.sql`): "MUCKED HANDS SHOULDN'T BE
  RECORDED AND TRACKED, ONLY HANDS WHERE THE HERO PUTS CHIPS IN POT." A trigger nulls
  `ca_hand_facts.hole_cards` whenever `invested` is 0, so the table holds the cards of a
  person who put chips in (a blind, a call, a bet or a raise) and of nobody else.
- The grade's own header restates it (owner rule, 2026-11-13 11:42 PM Chicago): the cards
  of a hand folded with no chips in are never stored or reconstructed.
- Dan, 2026-12-01 9:13 AM Chicago, authorized using those stored chips-in cards as the
  validation truth for G2.

## What Changed

- The hands statement returns one more field, `chipsin_cards`: `ca_hand_facts.hole_cards`
  of a person (never a Horse) with `invested > 0`. One function, `storedPersonCards`, reads
  it (the same reader the heads-up all-in rule already used) and drops any Horse row or any
  fact with nothing invested even if such a row came back.
- G2's validation sample is every G2 decision where EVERY live person already had chips in
  the pot when the Horse decided (the public seat line: invested beyond an ante, or a wager
  on the street), priced on those stored cards. For those people the card exists whatever
  happens after the decision, so nothing after the decision selects the sample. A live
  person with no chips in yet is left out: his card would exist only if he went on to pay,
  which is the showdown selection again. The sample was declared (`G2_TRUTH`) before any
  number on it was run. It covers 99.7% or more of G2's range-graded decisions each day.
- The bar is the same: n >= 60, sign agreement >= 70%, mean gap within 2 SE and within 25%
  of mean abs real, on all validation decisions and again with the most frequent person
  excluded.
- The showdown-only figure is still computed and printed in the row below, for comparison.
  It decides nothing.
- If G2 passes, its rows are graded and flagged under the existing flag rule (#12322) and
  pooled rule (#12415) with no other change. If it fails it is NOT GRADED as before, and
  the report now says the miss is range error, not showdown selection.
- G1 (postflop and closing preflop decisions) is untouched.
- Also printed, for reading only: G2's validation gap, and the G2 roll-up rows, split by
  game family and by players in the pot when the Horse decided (two-way, three or more).
  A preflop decision is priced as "continue and realise all of your equity, with no betting
  after", so a fold prices as a loss two-way and as right three-way or more (plo4
  tournaments over 11 days: +1.00 +/- 0.07 bb against -1.06 +/- 0.09). A G2 row must be
  read through that split. No flag is taken on the split rows.

Saved report JSON: fields are added, none renamed. `range.validation[]` gains `truth`,
`showdownOnly` and `byPlayers`; `range` gains `rollupG2ByPlayers`. Reports written before
read exactly as before (the pooled section reads `verdict` and the roll-up rows).

## Hard Limits On These Cards

1. Only the cards of a person who put chips in that hand, exactly what `ca_hand_facts`
   stores. Never any other source of unseen cards.
2. Used only inside the offline grade, only for G2's validation totals. Never a per-hand
   output; never in the markdown, the JSON, a log or a fixture; no decision is graded on
   them; nothing in the live engine or any Horse decision path reads them.
3. The bar is not loosened.

## What The Unselected Truth Shows (Seven Windows, 5:00 AM To 5:00 AM Chicago)

Gap = range-grade mean minus real-card mean, bb per decision. Bar = the smaller of 2 SE
and 25% of mean abs real.

| Window ending | Showdown only: n, gap, bar, verdict                                  | Chips-in: n, gap, SE, bar, verdict | Chips-in, top person excluded: n, gap |
| ------------- | -------------------------------------------------------------------- | ---------------------------------- | ------------------------------------- |
| Nov 25        | 235, -0.03, 0.29, PASS                                               | 1,109, 0.00, 0.09, 0.17, PASS      | 484, +0.03, pass                      |
| Nov 26        | 405, +0.34, 0.50, PASS                                               | 2,037, +0.17, 0.07, 0.14, FAIL     | 1,072, +0.11, pass                    |
| Nov 27        | 196, +0.30, 0.76, FAIL (top person excluded: 86, +0.22 against 0.21) | 1,119, +0.24, 0.12, 0.24, FAIL     | 216, -0.01, pass                      |
| Nov 28        | 385, +1.09, 0.79, FAIL                                               | 1,374, +0.54, 0.14, 0.29, FAIL     | 390, +0.46, fail                      |
| Nov 29        | 589, +0.09, 0.66, PASS                                               | 2,860, +0.17, 0.10, 0.20, PASS     | 427, +0.22, pass                      |
| Nov 30        | 697, +0.80, 0.68, FAIL                                               | 2,722, +0.41, 0.12, 0.24, FAIL     | 355, +0.08, pass                      |
| Dec 1         | 524, +1.00, 0.72, FAIL                                               | 2,053, +0.50, 0.12, 0.25, FAIL     | 449, +0.24, pass                      |

Reading:

- G2 passes on 2 of the 7 windows on the unselected truth (Nov 25, Nov 29), against 3 on
  the showdown sample. It is NOT made gradeable by the better truth. That is a valid
  result and nothing was bent to change it.
- On the failing days the unselected gap is about half the showdown gap (+0.54 against
  +1.09, +0.41 against +0.80, +0.50 against +1.00). About half of what the showdown
  sample showed was selection. The other half is real range error, and with four to five
  times the decisions the standard error is small enough to see it (Nov 26: +0.17 bb is
  outside 2 SE = 0.14).
- The error is not in folds (gap between -0.16 and +0.17 every day). It is in calls
  (+0.30 to +1.62 on five of seven days) and raises (+0.92 to +1.87 on six), and in
  two-way pots: two-way alone misses the bar on five of seven days (PLO two-way +1.66,
  +0.80, +1.83, +1.84 on the last four), three or more in the pot passes on five of seven.
  With the most frequent person excluded the two-way PLO gap is gone on Nov 30 and Dec 1.
  So the range model's fixed weights rate one frequent person's two-way range as stronger
  than the cards he holds.
- This validation cannot test the all-equity-realised pricing: both of its columns price
  the decision the same way. It tests the range only.

## Tests (They Fail On The Previous Code)

- `HorseDailyDecisionRangeGrade.test.ts`, "range grade: G2 is validated on the stored
  chips-in cards, an unselected truth": a person who paid and folded unseen is priced on
  his stored cards; a person with nothing invested, a Horse row, an ante alone, or a person
  not yet in the pot is never read; only G2 carries it; G2 passes on the unselected truth
  while the showdown sample fails beside it; G2 FAILS on the unselected truth even when
  the showdown sample passes (the bar is not loosened); too few unselected decisions is
  INCONCLUSIVE; a read without the field is judged on the showdown as before; nothing of
  the stored cards reaches the markdown or the JSON; the split tables.
- `HorseDailyDecisionGradeChipsInTruth.law.test.ts` (law entry
  `docs/laws.d/server-src-benchmark-HorseDailyDecisionGradeChipsInTruth.md`): only the
  grade and its tests name these cards; no runtime source outside `server/src/benchmark`
  gains a read of the hand facts cards; one lookup, inside `rangeGradeHand`, never in the
  real-card grade or a renderer; the statement asks only for a person with chips in; the
  bar is the declared one.
- `HorseDailyDecisionGrade.test.ts` and `HorseDailyDecisionGradeHouseTake.test.ts`: the
  statement reads the hand facts cards in exactly two clauses, both for a person with
  `invested > 0`.

## Not Done Here

- Grading G2's two-way and three-or-more decisions as two separately validated groups.
  The figures above would support it (three or more passes on five of seven windows), but
  it changes the roll-up keys, the flag families and the pooled section, and it would not
  touch the pricing question. Reported to the lane lead as a design.
- A real-card grade for the "person cards not shown" folds (910 to 2,072 a day) on the
  same stored cards. Most of them are preflop folds that stay ungraded for another reason;
  215 to 614 a day are postflop folds. It would turn single unseen hands into report rows,
  which limit 2 above forbids. Reported as a design, not built.
