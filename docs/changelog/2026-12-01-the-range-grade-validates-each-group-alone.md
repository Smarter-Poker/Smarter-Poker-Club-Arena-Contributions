# 2026-12-01 - Daily grade: the range grade's G2 validates two-way and three-or-more each alone

Follow-up to `2026-12-01-the-range-grade-validates-on-chips-in-cards.md`, in the read-only
daily Horse decision grade (`server/src/benchmark/HorseDailyDecisionGrade.ts`). No engine
code, option, registry or migration changes. The validation bar does not move. The range
weights do not change.

## Why It Broke

The range grade's preflop group G2 validated every preflop decision as ONE group, whether
the Horse faced one opponent or several. On the unselected chips-in truth the range error
sits in two-way pots (the gap is +0.4 to +1.7 bb per decision on five of seven windows),
while pots of three or more read within 0.26 bb every day. As one group:

- the larger group's accuracy HID the smaller group's error (Nov 29: whole G2 passed with
  two-way +0.84 off, so 539 badly priced two-way decisions were graded and could flag);
- the smaller group's error SANK the larger (Nov 26, Nov 30, Dec 1: whole G2 failed and
  1,500 to 2,200 well-priced three-or-more decisions a day carried no judgment).

## What Changed

- G2 is two groups, two-way and three or more (players in the pot when the Horse decided),
  each validated ALONE on the chips-in truth under the unchanged bar: n >= 60, sign
  agreement >= 70%, mean gap within 2 SE and within 25% of mean abs real, on all of the
  group's decisions and again with the group's own most frequent person excluded.
- A group that fails alone is NOT GRADED. The report names it, says which check missed and
  by how much, and its decisions are not in the G2 rows.
- G2's verdict, which the flag rule (#12322) and the pooled section (#12415) read, is PASS
  only when at least one group passed alone. The G2 rows then hold the passing groups'
  decisions only, under the same row keys. A whole-G2 pass with neither group passing alone
  is not a pass.
- The whole-G2 figure is still printed, marked "all, information". It decides nothing.
- Without the chips-in truth (a read that did not select it) G2 is one group on the
  showdown sample, exactly as before. G1 is untouched.
- Pooled section: its limits now say that a pooled G2 row can mix whole-G2 days (reports
  written before this change) with days that hold one group only. The pooled code is
  unchanged.
- Saved JSON: one field added (`range.validation[].groups`), none renamed.

## Seven Windows (5:00 AM To 5:00 AM Chicago), Fixed Weights, Chips-In Truth

Gap = range-grade mean minus real-card mean, bb per decision.

| Window ending | Whole G2 (before): n, gap, verdict | Three or more alone: n, gap, verdict | Two-way alone: n, gap, verdict |
| ------------- | ---------------------------------- | ------------------------------------ | ------------------------------ |
| Nov 25        | 1,109, 0.00, PASS                  | 847, +0.02, PASS                     | 262, -0.07, PASS               |
| Nov 26        | 2,037, +0.17, FAIL                 | 1,507, +0.08, PASS                   | 530, +0.41, FAIL               |
| Nov 27        | 1,119, +0.24, FAIL                 | 902, +0.26, FAIL                     | 217, +0.17, PASS               |
| Nov 28        | 1,374, +0.54, FAIL                 | 1,045, +0.25, FAIL                   | 329, +1.47, FAIL               |
| Nov 29        | 2,860, +0.17, PASS                 | 2,321, +0.01, PASS                   | 539, +0.84, FAIL               |
| Nov 30        | 2,722, +0.41, FAIL                 | 2,229, +0.15, PASS                   | 493, +1.59, FAIL               |
| Dec 1         | 2,053, +0.50, FAIL                 | 1,628, +0.17, PASS                   | 425, +1.74, FAIL               |

- Three or more is graded on 5 of 7 windows, two-way on 2 of 7. As one group G2 was graded
  on 2 of 7.
- On six of the seven windows some G2 decisions are graded (not Nov 28), against two before.
- Nov 28 fails for both groups. Nov 27's three-or-more misses by 0.04 bb (+0.26 against a
  bar of 0.22).

Not solved, stated plainly:

- Two-way pots have no validated price on five of seven days. The remaining two-way error
  sits in the decisions against the most frequent person (with that person excluded the
  two-way gap on Nov 30 and Dec 1 is -0.22 and +0.01) and is not explained.
- This validation cannot test the all-equity-realised pricing: both of its columns price
  the decision the same way.

## Measured And Not Shipped

The same day, pricing people on MEASURED preflop ranges (the spread of people's hands per
game family, pool, action and players in the pot, fitted on the chips-in truth of earlier
windows only, out of sample) was built, measured on the same seven windows and dropped:

- Uncapped fit: whole G2 passed on 6 of 7 windows. Rejected: its PLO cells were 80% to 96%
  one person (one person's unseen cards in aggregate form), and two-way was over-corrected
  to about -1.0 bb while riding on three-or-more.
- Capped fit (no person above 25% of a cell, no cell under 4 people): whole G2 passed on 5
  of 7, and two-way still failed its declared test (the two-way gap was smaller than on the
  fixed weights on 4 of 6 windows and averaged 0.57 bb against 1.04).
- Capped fit for three-or-more only, with the separate validation: three-or-more passed
  alone on 6 of 7, against 5 of 7 for the separate validation on the fixed weights.

So the fit bought one window in seven for three-or-more, did not cure two-way, and would
have stored range data derived from never-shown cards for that gain. It is not in the code.
The stored chips-in cards are still read for one thing only, G2's validation totals
(`HorseDailyDecisionGradeChipsInTruth.law.test.ts`, unchanged). Criteria and results:
`hd-01TLQer9/tmp/g2truth/CRITERIA-g2fit.md`.

## Tests (Five Fail On The Previous Code)

`HorseDailyDecisionRangeGrade.test.ts`:

- "G2 IS TWO GROUPS: two-way that fails alone is not graded and no longer sinks
  three-or-more": the day failed as one group; now three-or-more is graded, the G2 rows
  hold its decisions only, two-way is named NOT GRADED; and the mirror case.
- "a whole-G2 pass is not enough: a group is never graded on the strength of the other":
  the whole passes its own checks, each group is under the minimum n, G2 is not graded;
  each group is judged with its own most frequent person excluded.
- "G2 passes on the unselected truth while the showdown-only sample still fails beside it"
  and "THE BAR IS NOT LOOSENED": now on groups of 90, with each group's own row and the NOT
  GRADED line per group.
- "without the chips-in truth G2 stays one group on the showdown sample, as before" (it
  fails on the previous code only because the helper it reads is new).
- Updated, passing on both: "the G2 gap and the G2 roll-up are also printed by players in
  the pot, and decide nothing".
