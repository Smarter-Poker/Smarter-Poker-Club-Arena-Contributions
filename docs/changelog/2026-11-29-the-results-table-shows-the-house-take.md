# 2026-11-29 - Daily grade: the results table shows the house take

The read-only daily Horse decision grade
(`server/src/benchmark/HorseDailyDecisionGrade.ts`) prints a results table,
"bb/100 in hands with a person, Horses against people", and since today a
seven-day pooled twin (`HorseDailyDecisionGradePooled.ts`). Both now show, next
to the numbers they already showed, the house take each side bore and the
result before it. No engine code, option, registry or migration changes. No
flag rule, accuracy bar or graded (decision) table changes.

## Why

The table was labelled "after rake". That was half the story. A seat's stored
net (`ca_hand_facts.net_bb`, built in
`server/src/services/supabase/handFacts.ts`) is chips awarded minus chips put
in, and the pot is awarded after BOTH the rake and the Bad Beat Jackpot drop
(`hand_history.bbj_amount`) have come out of it. So the table is after the
whole house take, and the whole take lands on whoever wins the pot.

Measured on Nov 29, 2026 over Nov 22 to Nov 29 at Hold'em cash tables (1,729
hands with a person dealt in):

|                                        | Horses bb/100 ± SE                  |
| -------------------------------------- | ----------------------------------- |
| as the table printed it ("after rake") | -20.3 ± 8.7                         |
| before the house take                  | -2.6 ± 8.8                          |
| house take borne by Horses             | 17.7 (rake 14.3 + jackpot drop 3.3) |

The -20.3 read as a Horse leak of more than two standard errors. Most of it is
the house. Check on the same hands: every seat's net plus rake plus jackpot
drop summed to zero in 1,729 of 1,729 hands (with rake alone, 988 hands were
off, by 410.8 bb, which is the jackpot drop). The report now shows all of this
itself, every day.

## What changed in the report

- **The existing columns are the same numbers**, now headed "AFTER the house
  take". Four columns are added per table: the house take borne by people and
  by Horses in bb/100, shown as one total with its two parts
  `total (rake + jackpot drop)`, and each side's result BEFORE the house take
  with its SE, clustered by hand over the same hand-seats as the after column.
- **The note under the table** says the after columns are after rake AND the
  jackpot drop, and that the before columns are the ones to read for play
  quality.
- **A self-check line** under each table: in how many of the table's hands
  every seat's net plus rake plus jackpot drop sums to zero (within a cent,
  the rounding of a stored net), and the total bb by which the rest miss. If
  any hand of a row misses, that row's before cells carry "(check failed)".
- **Tournament rows show "n/a"** for the four new columns when no hand of the
  row has a rake or a jackpot drop (tournament hands carry no house take per
  hand). If the data ever shows a per-hand deduction, the numbers are shown.
- **One line in Limits** states the attribution.

## Horses against people comes first

Owner, Nov 29, 4:06 PM Chicago: the Horses' numbers balance when they play
each other, because they only win and lose to each other; this needs to be
compared against human players, not Horses.

He is right. A Horse bb/100 averaged over every Horse hand-seat is diluted:
most Horses dealt into a hand with a person are not in the pot against that
person, and a pot between Horses only moves chips from Horse to Horse. Before
the house take every hand sums to zero across its seats, so the chips the
people's side won are exactly the chips the Horses' side lost. That transfer
is the comparison, and it is now the first results table, in the one-day
report and in the pooled section: "Horses against people, before the house
take", reported from the people's side (+ = people won from the Horses), per
game and pool:

- the total bb that moved between the two sides;
- per 100 person hand-seats, with the SE clustered by hand, and per 100 hands;
- the same restricted to the pots a person entered (a person put chips in
  voluntarily or saw the flop: `ca_hand_facts.vpip` or `saw_flop`), with the
  count of such hands;
- people after the house take beside it, over the same hands;
- **the most frequent person of each row left out** (every hand that person
  was dealt into is dropped), for the per-hand-seat figure over all hands and
  over entered pots;
- **by person**, by table alias only: hands, bb won from or lost to the table
  before the take, per 100 hands with SE, and share of the people-side total.
  A person gets a row from 30 hands in the row; the rest of a row is summed
  into one line so nothing is hidden. No cards.

Tournament rows show the transfer too, in chips per big blind (not prize
equity); there is no house take per hand to add back.

With two or more people in a hand the side total is people's summed
before-take net. Chips people win from each other are inside each person's
own row but cancel in the side total (stated in Limits).

For the pooled table each day's JSON stores, per results row and per person,
that person's own statistic and the side re-computed without that person, so
the most frequent person of the pooled days is left out exactly even when a
different person was the most frequent on a given day.

## Attribution: winner pays

A hand's take is put on the seats that were awarded chips, in proportion to
chips awarded (net plus chips put in; chips put in are already net of an
uncalled bet). With one winner that is the whole take. In a split or side pot
each winner carries a share. It is not split by who put chips in. This matches
how the stored net is built, so before = after + take borne, exactly, and
before the take a row's people and Horses sum to zero.

## What was added to the read

Two columns of `hand_history`, for the hands the grade already reads:
`rake_amount` and `bbj_amount`; and two flags of the `ca_hand_facts` rows the
grade already reads: `vpip` and `saw_flop` (the grade did not fetch them
before). No new table, no extra scan, no card. Chips awarded are worked out
from fields the grade already fetched (net and invested).

## What the daily JSON stores

Each results row gains `take`: hands that balance, bb missed, hands with a
take, and per side the bb of rake and of jackpot drop borne and the full
hand-clustered statistic of the before-take nets (n, hands, total, SE, and the
moments where a hand holds more than one seat of the side). The seven-day
table pools those the way it already pools the after columns, as one sample of
hands, so the pooled before column is what the grade would compute from the
week's hands at once.

A report saved before this change has no `take`. Nothing is re-read from
production for it. The pooled table says, per row, how many of its days (and
hands) the new columns cover, and on a row where that is fewer than the row's
days the note warns that "before" is not "after" plus the take.

## Evidence (window Nov 28, 5:00 AM to Nov 29, 5:00 AM Chicago)

| Game | Pool       | hands | Horses after   | Horses take (rake + jackpot) | Horses before  |
| ---- | ---------- | ----- | -------------- | ---------------------------- | -------------- |
| nlh  | Lightning  | 264   | -33.3 ± 19.9   | 17.2 (14.8 + 2.4)            | -16.1 ± 20.4   |
| plo4 | Lightning  | 61    | -21.6 ± 38.2   | 30.0 (22.6 + 7.5)            | +8.4 ± 41.0    |
| plo5 | Lightning  | 22    | +760.2 ± 298.4 | 39.6 (35.7 + 3.9)            | +799.9 ± 302.6 |
| nlh  | table      | 372   | -30.7 ± 13.4   | 16.3 (13.0 + 3.3)            | -14.4 ± 13.8   |
| plo5 | table      | 1039  | -38.1 ± 79.0   | 23.1 (20.8 + 2.3)            | -15.0 ± 79.4   |
| nlh  | tournament | 594   | +3.8 ± 3.9     | n/a                          | n/a            |

Horses against people, the same window (+ = people won from the Horses):

| Game | Pool       | hands | bb moved | per 100 person hand-seats | pots a person entered | per 100 person hand-seats there | most frequent person left out           |
| ---- | ---------- | ----- | -------- | ------------------------- | --------------------- | ------------------------------- | --------------------------------------- |
| nlh  | Lightning  | 264   | +174.5   | +66.1 ± 83.5              | 87                    | +277.0 ± 252.5                  | one person only                         |
| plo4 | Lightning  | 61    | -18.9    | -31.0 ± 151.1             | 37                    | -37.6 ± 250.2                   | one person only                         |
| plo5 | Lightning  | 22    | -687.9   | -3126.7 ± 1228.3          | 21                    | -3273.2 ± 1279.0                | one person only                         |
| nlh  | table      | 372   | +265.5   | +66.6 ± 63.9              | 146                   | +216.1 ± 174.1                  | +80.6 ± 79.8 (166 of 372 hands dropped) |
| plo5 | table      | 1039  | +726.3   | +69.9 ± 371.0             | 886                   | +87.6 ± 435.1                   | one person only                         |
| nlh  | tournament | 594   | -159.7   | -26.9 ± 27.9              | 144                   | -50.1 ± 115.2                   | -20.0 ± 38.6 (203 of 594 hands dropped) |

Only the PLO5 Lightning row is beyond two standard errors from zero, and it
is one person in 22 hands. At Hold'em tables one person won 269.1 bb in 112
hands, which is more than the whole people-side total of 265.5 bb.

- The after columns equal the archived report for that window, row for row
  (Hold'em tables: Horses -30.7 ± 13.4, n 1,849).
- Self-check: 2,352 of 2,352 hands balance (the 594 tournament hands with no
  take included).
- With the results table and the pooled section stripped, the branch's report
  equals the archived one line for line except the `Command:` line (it prints
  the `--out` path) and the two added Limits lines.
- Pooled table: 1 of 7 days carries the new columns in this run (the run
  itself). It reaches 7 of 7 with the seventh daily run after this change is
  on main.

## Limits

- The pooled tables cover only the days saved with the new fields: one day in
  this run. Earlier days are not re-read from production, so a seven-day
  Horses-against-people table with per-person rows exists once seven daily
  runs have been saved with this change.
- "Most frequent person left out" drops every hand that person was dealt
  into, including hands where another person was also dealt in.
- "Before the house take" hands rake and jackpot drop back to the winners. It
  is a result, not a graded decision, and never a flag.
- Bad Beat Jackpot payouts are not in a seat's net, so they are in neither
  column.
- Winner pays is the attribution the data supports. Splitting the take by
  chips put in gives nearly the same Horse number over the week (-2.4 against
  -2.6), so the conclusion does not rest on the choice.

## Tests

`server/src/benchmark/HorseDailyDecisionGradeHouseTake.test.ts` (19 tests):
the take of one hand (single winner, even split, side pot, a jackpot drop), the
self-check and each way it fails, the after columns pinned unchanged with and
without rake read, the before columns against a hand-written clustered
statistic, the "check failed" mark, tournament "n/a", the pooled sums against
one sample of all the hands, and pooling with an earlier-format day. For
Horses against people: a pot between Horses with the person folded (the
transfer is the person's blind only), heads-up person against Horse, two
people and a Horse, a split pot, the two sides pinned equal and opposite
before the take in every row, each person's own row and the side without
that person, tournament chips, and the pooled numbers (person left out
included, on a day that person did not play) against one sample of all the
hands. Eighteen of the nineteen fail on the code before this change; the
other one pins that the after columns did not move, so it passes on both by
design.
