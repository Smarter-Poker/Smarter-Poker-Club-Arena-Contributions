# The Priced Run It Twice Answer Rolls Nothing (horseRunItTwiceIsPriced, Default OFF)

HORSE DECISIONS lane, 2026-12-05. No decision changes in production: the option is OFF, unregistered and has no switch row, and with it OFF every answer is byte-identical (the existing 302,400-input identity test). Its declared replay FAILED twice today, so it stays OFF; this change is the honest record of both and the better of the two builds.

## Why

Owner, 2026-12-03: "there are never to be random coin flips in Horse decisions; everything is always decided by math."

This lane audited its five dark priced options against the all-games roll census (#12660, `server/src/engine/HorseDecisionRollSites.census.json`). Four of them (`horseSlowplayIsPriced`, `v17PosIsPriced`, `v17ShortDeckIsPriced`, `v78NoCommittingBluffRaiseIsPriced`) hold no draw. The fifth did: `HorseRunItTwicePriced.ts` rolled a hash of (horse, hand number) against the measured rate, once for "more than one run" and once for "three runs".

## Why It Was There And Why Nobody Saw It

Running a board more than once does not change anyone's expected share of the pot (rake and jackpot are taken once), so the option priced the choice at the rate people choose it and then reproduced that rate with a roll. The roll was a local FNV hash called `bucket01`, so that a replay would answer the same way. Replayable is not the same as decided: the same Horse in the same public spot answered differently from one hand to the next. The census scanner recognises a draw by its name, and `bucket01` is not one of its names, so the census never listed it. The rule that serves today with the option OFF (`HorseRunItTwice.ts`, two hash gates named `bucket`) is invisible to the scanner for the same reason.

## First Build: A Hard Cut At One Half. Wrong, And Why

The first roll-free build (this PR's first commit) answered "more than once" exactly when the measured rate was at least one half. A second agent ran the option's declared replay on it against a bar written first (RIT2). It failed: the cut turned a population rate into a single answer. "55% of people say yes here" became "every Horse says yes here", so choosers said yes 77% of the time against people's 55%, responders 1% to 6% against 26% to 34%, three runs never happened, and one person, who gave 45% of the stored answers, decided the responder side (60% of answers flipped when he left the data).

## Second Build (This Change): The Rank Carries The Rate

- `server/src/engine/HorseRunItTwicePriced.ts`: every Horse has one fixed rank in [0, 1) (`horseRunItTwiceRank`: its existing persona preference, from its id alone). It runs more than once exactly when its rank is below the cell's measured rate, and three times exactly when its rank is below rate x P(3 | multi). A cell people accept 34% of the time is accepted by the 34% of Horses that like running it most; a Horse that says three always also says more than once; the same Horse in the same public cell answers the same on every hand. No roll, no hand number. The one-half cut and the 0.5 logit tilt are gone.
- `server/src/engine/compileRunItTwicePeopleCurve.ts` and `HorseRunItTwicePeople.data.ts` (version 2): no one person carries more than one fifth of a cell's weight. Compiled from the same stored Nov 20 rows as version 1 (the compiler without the cap reproduces version 1 exactly from them); no newer rows, because since Nov 21 they are 87% one person. One fifth was fixed before compiling, from the bar's own 25% limit on answers one person may flip.
- `server/src/engine/HorseRunItTwiceRankSample.test-support.ts`: 400 real Horse ids (test support only) to prove the rank is uniform over the real Horses.
- `server/src/engine/HorseRunItTwicePriced.test.ts`: 19 tests. New or rewritten: one answer per Horse per cell on every hand, equal to its rank against the rate; the rank is uniform over the 400 real ids; the share of Horses saying yes in a cell is the cell's rate and the share saying three is rate x P(3 | multi); nesting and rank order; an injected curve; the cap and the committed curve; the no-draw guard over all five of this lane's priced modules, now also that the priced answer does not read the hand number.
- Authority docs: `horseRunItTwiceIsPriced` (the design, the weighting, RIT2's failure unedited, RIT3's result) and `horseSlowplayIsPriced` ("The Coin Flip It Removes": census draw `V2-slowplay`, and the two size jitters of the sizing lane that still run in that spot).

## The Replay Of The Second Build (RIT3): FAIL

Bar written before the curve was compiled and before any run (sha256 `33731d58170ef230aeaa93a7a62accfbb177c4a96a7d14cd69398cef44afa81c`): RIT2's items unchanged plus four added ones. Fixed by the rank rule: the population no longer polarises (choosers 61% to 62% against people's 55%), three runs are back (10% against people's 14% to 22%), one person flips 3% to 12% of answers instead of 60%, and no answer depends on the hand. Still failing: the responder rate (0.50 against 0.34 and 0.26 on all rows; 0.52 and 0.585 without the most frequent person), one cell on the original set, the chooser comparison without that person on the current set (49 rows), and agreement with people's own answers (0.51 against today's gates' 0.52 to 0.53). The full table is in the authority doc. The cause is the data, not a constant: 48 people, one of them nearly half the rows, do not say whether people accept a second run 30% or 50% of the time.

## What Is Given Up By The Rank Rule

One Horse no longer varies inside a cell. Because the measured rates only span 0.44 to 0.63, about half the Horses say yes in every cell that is not lopsided and about a third say no in every one. "Sometimes, not all the time" holds for the Horses as a population and, for each Horse, through the lopsided cut.

## Proof The New Tests Fail On The Old Code

Against this PR's first commit (`120e95d817e5`: the three source files restored from it, the new tests kept) the new and rewritten tests fail. They pass on the new code. Counts are in the PR.

## Not Changed, Reported To The Owners Instead

- The census scanner and the census file (PLO lead-14's law): the scanner's name list misses locally named hash draws, the serving `HorseRunItTwice.ts` among them. Adding them would raise the frozen class A count, which that law forbids, so it is the census owner's call.
- `HorseRunItTwice.ts`, the rule that serves today: unchanged.
- The river fold-to-raise prior (0.537 in `server/src/engine/holdemEmpiricalPriors.ts`): unchanged, reported with the re-measured numbers (river answers still under 100; other lanes' modules read it).
