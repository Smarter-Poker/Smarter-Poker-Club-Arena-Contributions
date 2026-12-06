# The People Opponent Of The Horse Grading Harness (Hold'em)

Added 2026-12-01 by the HORSE DECISIONS lane on the owner's order. The grading harness (`server/src/benchmark/HorseGradeHarness.ts`, run with `server/scripts/horse-grade.ts`) grades a Horse option by playing it against other Horses or against a scripted seat. Until now no scripted Hold'em seat played the way people on this platform play: one never folds, the others bet by a fixed rule. This seat folds, calls, raises and bets at people's measured frequencies.

## How To Run It

From `server/`:

```
OPTS_FILE=<live switch rows json> npx tsx scripts/horse-grade.ts probe people nlh <seats> <stackBB> <deals> <seed> '{"<option>":true}'
```

`probe people plo4` and `probe people plo5` are unchanged (the PLO responder that already existed). Read every grade as `onMinusNoop`.

Two more kinds, Hold'em only, play the same seat with a share of bluffs: `probe people-bluff-low nlh ...` and `probe people-bluff-high nlh ...` (section "The Bluff Variants"). `probe people nlh` itself is unchanged.

## What Is Measured And What Is Not

- Measured: how often people fold, call, raise and bet in each situation below, and how big they wager.
- Not measured: which hands they do it with. The seat sorts its holdings by strength, folds its weakest share and wagers with its strongest. People bluff and slowplay; this seat does neither (the bluff variants below bluff at a declared share; no variant slowplays). Its betting range is stronger, hand for hand, than a person's range at the same frequency. A grade against it says "chips against an opponent with people's frequencies", not "chips against people".
- One seat is scripted. A 6-max cell is one people seat and five Horses.
- Heads-up, people fold the first-in small blind 80% of the time (336 of 420 decisions, 46 people). The seat does the same.
- A cell with fewer than 30 measured decisions is not played. The next wider level answers, down to the street's pooled figure (column "Played As").

## Source

Production `hand_history` (actions with their public node), read-only. Hold'em cash, hands with at least one person, single board, no bomb pot, 2026-10-19T00:00Z to 2026-12-01T11:00Z: 14,141 hands, 87 people, 26,750 decisions. A person is an account that is not a Horse. Clock-forced actions are not decisions and are left out. Aggregates only: no card and no id is kept.

The table is `server/src/benchmark/PeopleHoldemFrequencies.v1.ts`. To measure again, change the two window bounds in `scripts/sql/people-holdem-frequencies-rates.sql` and `scripts/sql/people-holdem-frequencies-sizes.sql`, run both (read-only), and write a new version file beside version 1. Never edit a version in place: a grade names the version it ran on.

## Version 1 Frequencies

Cell names: `unbet` is a postflop spot with nothing to call and no wager yet on the street (who wagered last on the street before: SELF, OTHER or N for nobody; first to act or checked to; heads-up or multiway). `face_bet` faces the street's first wager (small is up to 0.4 pot, medium up to 0.7, large above). `face_raise` faces a raise. `pre_first_in` is preflop with no raise and no caller yet. `pre_limped` has a caller and no raise. `pre_option` is the big blind's free option. `pre_face_open` faces one raise, `pre_face_3bet` two or more.

| Cell                             | n     | People | Top Person | Fold  | Check Or Call | Bet Or Raise | Played As                          |
| -------------------------------- | ----- | ------ | ---------- | ----- | ------------- | ------------ | ---------------------------------- |
| face_bet.flop                    | 2,062 | 59     | 15.0%      | 0.459 | 0.467         | 0.074        | itself                             |
| face_bet.flop.large.hu           | 190   | 39     | 18.9%      | 0.621 | 0.363         | 0.016        | itself                             |
| face_bet.flop.large.mw           | 95    | 31     | 24.2%      | 0.674 | 0.316         | 0.011        | itself                             |
| face_bet.flop.medium.hu          | 599   | 52     | 14.9%      | 0.424 | 0.486         | 0.090        | itself                             |
| face_bet.flop.medium.mw          | 212   | 39     | 17.9%      | 0.604 | 0.349         | 0.047        | itself                             |
| face_bet.flop.small.hu           | 704   | 52     | 15.6%      | 0.352 | 0.555         | 0.092        | itself                             |
| face_bet.flop.small.mw           | 262   | 43     | 20.6%      | 0.515 | 0.412         | 0.073        | itself                             |
| face_bet.turn                    | 1,166 | 55     | 15.0%      | 0.445 | 0.480         | 0.075        | itself                             |
| face_bet.turn.large.hu           | 255   | 40     | 15.7%      | 0.525 | 0.424         | 0.051        | itself                             |
| face_bet.turn.large.mw           | 56    | 29     | 19.6%      | 0.714 | 0.232         | 0.054        | itself                             |
| face_bet.turn.medium.hu          | 451   | 44     | 12.2%      | 0.395 | 0.530         | 0.075        | itself                             |
| face_bet.turn.medium.mw          | 88    | 28     | 20.5%      | 0.602 | 0.364         | 0.034        | itself                             |
| face_bet.turn.small.hu           | 254   | 41     | 14.6%      | 0.303 | 0.583         | 0.114        | itself                             |
| face_bet.turn.small.mw           | 62    | 22     | 25.8%      | 0.597 | 0.323         | 0.081        | itself                             |
| face_bet.river                   | 644   | 50     | 14.4%      | 0.533 | 0.385         | 0.082        | itself                             |
| face_bet.river.large.hu          | 230   | 39     | 16.5%      | 0.578 | 0.335         | 0.087        | itself                             |
| face_bet.river.large.mw          | 21    | 14     | 19.0%      | 0.667 | 0.286         | 0.048        | thin: face_bet.river.large         |
| face_bet.river.medium.hu         | 240   | 40     | 13.3%      | 0.483 | 0.433         | 0.083        | itself                             |
| face_bet.river.medium.mw         | 24    | 14     | 16.7%      | 0.792 | 0.167         | 0.042        | thin: face_bet.river.medium        |
| face_bet.river.small.hu          | 113   | 34     | 14.2%      | 0.407 | 0.496         | 0.097        | itself                             |
| face_bet.river.small.mw          | 16    | 11     | 31.2%      | 0.938 | 0.062         | 0.000        | thin: face_bet.river.small         |
| face_raise.flop                  | 92    | 30     | 18.5%      | 0.522 | 0.315         | 0.163        | itself                             |
| face_raise.flop.hu               | 81    | 25     | 18.5%      | 0.494 | 0.333         | 0.173        | itself                             |
| face_raise.flop.mw               | 11    | 9      | 18.2%      | 0.727 | 0.182         | 0.091        | thin: face_raise.flop              |
| face_raise.turn                  | 75    | 32     | 12.0%      | 0.520 | 0.360         | 0.120        | itself                             |
| face_raise.turn.hu               | 66    | 31     | 10.6%      | 0.485 | 0.379         | 0.136        | itself                             |
| face_raise.turn.mw               | 9     | 6      | 44.4%      | 0.778 | 0.222         | 0.000        | thin: face_raise.turn              |
| face_raise.river                 | 33    | 17     | 18.2%      | 0.424 | 0.424         | 0.152        | itself                             |
| face_raise.river.hu              | 30    | 15     | 20.0%      | 0.367 | 0.467         | 0.167        | itself                             |
| face_raise.river.mw              | 3     | 3      | 33.3%      | 1.000 | 0.000         | 0.000        | thin: face_raise.river             |
| pre_face_3bet.preflop            | 1,289 | 56     | 21.8%      | 0.687 | 0.265         | 0.048        | itself                             |
| pre_face_open.preflop            | 7,211 | 59     | 18.1%      | 0.529 | 0.412         | 0.059        | itself                             |
| pre_face_open.preflop.hu         | 99    | 21     | 13.1%      | 0.455 | 0.444         | 0.101        | itself                             |
| pre_face_open.preflop.ring       | 7,112 | 58     | 18.3%      | 0.530 | 0.412         | 0.058        | itself                             |
| pre_first_in.preflop             | 6,309 | 86     | 22.7%      | 0.590 | 0.219         | 0.191        | itself                             |
| pre_first_in.preflop.hu          | 420   | 46     | 3.8%       | 0.800 | 0.117         | 0.083        | itself                             |
| pre_first_in.preflop.ring.button | 1,196 | 52     | 27.0%      | 0.548 | 0.165         | 0.288        | itself                             |
| pre_first_in.preflop.ring.early  | 4,189 | 57     | 27.5%      | 0.604 | 0.217         | 0.179        | itself                             |
| pre_first_in.preflop.ring.sb     | 504   | 46     | 19.8%      | 0.395 | 0.448         | 0.157        | itself                             |
| pre_limped.preflop               | 179   | 14     | 31.8%      | 0.536 | 0.279         | 0.184        | itself                             |
| pre_limped.preflop.ring          | 179   | 14     | 31.8%      | 0.536 | 0.279         | 0.184        | itself                             |
| pre_option.preflop               | 175   | 43     | 13.7%      | 0.000 | 0.800         | 0.200        | itself                             |
| pre_option.preflop.hu            | 7     | 6      | 28.6%      | 0.000 | 0.714         | 0.286        | thin: pre_option.preflop           |
| pre_option.preflop.ring          | 168   | 41     | 14.3%      | 0.000 | 0.804         | 0.196        | itself                             |
| unbet.flop                       | 3,588 | 60     | 16.3%      | 0.000 | 0.767         | 0.233        | itself                             |
| unbet.flop.N.checked_to.hu       | 198   | 37     | 17.7%      | 0.000 | 0.652         | 0.348        | itself                             |
| unbet.flop.N.checked_to.mw       | 14    | 8      | 21.4%      | 0.000 | 0.643         | 0.357        | thin: unbet.flop.N.checked_to      |
| unbet.flop.N.first.hu            | 188   | 37     | 26.1%      | 0.000 | 0.766         | 0.234        | itself                             |
| unbet.flop.N.first.mw            | 10    | 6      | 30.0%      | 0.000 | 0.900         | 0.100        | thin: unbet.flop.N.first           |
| unbet.flop.OTHER.checked_to.hu   | 284   | 46     | 12.0%      | 0.000 | 0.785         | 0.215        | itself                             |
| unbet.flop.OTHER.checked_to.mw   | 531   | 49     | 20.9%      | 0.000 | 0.823         | 0.177        | itself                             |
| unbet.flop.OTHER.first.hu        | 1,112 | 56     | 15.2%      | 0.000 | 0.935         | 0.065        | itself                             |
| unbet.flop.OTHER.first.mw        | 516   | 48     | 20.0%      | 0.000 | 0.957         | 0.043        | itself                             |
| unbet.flop.SELF.checked_to.hu    | 415   | 37     | 25.5%      | 0.000 | 0.313         | 0.687        | itself                             |
| unbet.flop.SELF.checked_to.mw    | 150   | 35     | 38.0%      | 0.000 | 0.527         | 0.473        | itself                             |
| unbet.flop.SELF.first.hu         | 156   | 34     | 18.6%      | 0.000 | 0.327         | 0.673        | itself                             |
| unbet.flop.SELF.first.mw         | 14    | 12     | 14.3%      | 0.000 | 0.571         | 0.429        | thin: unbet.flop.SELF.first        |
| unbet.turn                       | 2,276 | 58     | 14.6%      | 0.000 | 0.699         | 0.301        | itself                             |
| unbet.turn.N.checked_to.hu       | 246   | 42     | 12.2%      | 0.000 | 0.654         | 0.346        | itself                             |
| unbet.turn.N.checked_to.mw       | 201   | 39     | 19.9%      | 0.000 | 0.771         | 0.229        | itself                             |
| unbet.turn.N.first.hu            | 415   | 46     | 14.5%      | 0.000 | 0.677         | 0.323        | itself                             |
| unbet.turn.N.first.mw            | 205   | 38     | 20.0%      | 0.000 | 0.702         | 0.298        | itself                             |
| unbet.turn.OTHER.checked_to.hu   | 143   | 34     | 15.4%      | 0.000 | 0.573         | 0.427        | itself                             |
| unbet.turn.OTHER.checked_to.mw   | 29    | 15     | 24.1%      | 0.000 | 0.931         | 0.069        | thin: unbet.turn.OTHER.checked_to  |
| unbet.turn.OTHER.first.hu        | 536   | 48     | 17.2%      | 0.000 | 0.938         | 0.062        | itself                             |
| unbet.turn.OTHER.first.mw        | 49    | 24     | 20.4%      | 0.000 | 0.918         | 0.082        | itself                             |
| unbet.turn.SELF.checked_to.hu    | 261   | 40     | 18.4%      | 0.000 | 0.467         | 0.533        | itself                             |
| unbet.turn.SELF.checked_to.mw    | 21    | 13     | 23.8%      | 0.000 | 0.476         | 0.524        | thin: unbet.turn.SELF.checked_to   |
| unbet.turn.SELF.first.hu         | 163   | 41     | 16.0%      | 0.000 | 0.362         | 0.638        | itself                             |
| unbet.turn.SELF.first.mw         | 7     | 4      | 42.9%      | 0.000 | 0.143         | 0.857        | thin: unbet.turn.SELF.first        |
| unbet.river                      | 1,599 | 57     | 15.3%      | 0.000 | 0.681         | 0.319        | itself                             |
| unbet.river.N.checked_to.hu      | 276   | 42     | 17.4%      | 0.000 | 0.757         | 0.243        | itself                             |
| unbet.river.N.checked_to.mw      | 135   | 33     | 25.2%      | 0.000 | 0.763         | 0.237        | itself                             |
| unbet.river.N.first.hu           | 415   | 50     | 15.7%      | 0.000 | 0.646         | 0.354        | itself                             |
| unbet.river.N.first.mw           | 85    | 26     | 21.2%      | 0.000 | 0.776         | 0.224        | itself                             |
| unbet.river.OTHER.checked_to.hu  | 96    | 33     | 13.5%      | 0.000 | 0.688         | 0.312        | itself                             |
| unbet.river.OTHER.checked_to.mw  | 3     | 3      | 33.3%      | 0.000 | 1.000         | 0.000        | thin: unbet.river.OTHER.checked_to |
| unbet.river.OTHER.first.hu       | 249   | 36     | 21.7%      | 0.000 | 0.888         | 0.112        | itself                             |
| unbet.river.OTHER.first.mw       | 13    | 8      | 30.8%      | 0.000 | 1.000         | 0.000        | thin: unbet.river.OTHER.first      |
| unbet.river.SELF.checked_to.hu   | 134   | 32     | 12.7%      | 0.000 | 0.463         | 0.537        | itself                             |
| unbet.river.SELF.checked_to.mw   | 7     | 7      | 14.3%      | 0.000 | 0.429         | 0.571        | thin: unbet.river.SELF.checked_to  |
| unbet.river.SELF.first.hu        | 178   | 39     | 18.0%      | 0.000 | 0.399         | 0.601        | itself                             |
| unbet.river.SELF.first.mw        | 8     | 7      | 25.0%      | 0.000 | 0.500         | 0.500        | thin: unbet.river.SELF.first       |

## Version 1 Wager Sizes

`bet` is the first wager of a postflop street over the pot before it. `raise` is the raise-to over the bet faced. `open` is a preflop raise-to in big blinds with no raise before it. `threebet` is the raise-to over the raise faced. The seat draws one of the 20 quantile midpoints, then clamps to the legal range.

| Wager            | n     | People | Top Person | All-In | Mean  | Median | 20 Quantile Midpoints                                                                                                                                            |
| ---------------- | ----- | ------ | ---------- | ------ | ----- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bet.flop         | 835   | 56     | 16.2%      | 38     | 0.656 | 0.529  | 0.1314, 0.2381, 0.3315, 0.3418, 0.3636, 0.4000, 0.4615, 0.5000, 0.5007, 0.5200, 0.5333, 0.5385, 0.5564, 0.6380, 0.7500, 0.7692, 0.8000, 1.0000, 1.0000, 1.6803   |
| bet.river        | 510   | 50     | 12.7%      | 50     | 0.740 | 0.546  | 0.0702, 0.1538, 0.2276, 0.3302, 0.3459, 0.3932, 0.5000, 0.5055, 0.5128, 0.5263, 0.5893, 0.7500, 0.7554, 0.7692, 0.7937, 0.9974, 1.0000, 1.0000, 1.0266, 2.5084   |
| bet.turn         | 686   | 52     | 12.5%      | 44     | 0.675 | 0.526  | 0.1053, 0.2175, 0.3077, 0.3333, 0.3587, 0.4045, 0.5000, 0.5000, 0.5111, 0.5200, 0.5385, 0.5894, 0.6936, 0.7547, 0.7692, 0.8031, 0.9572, 1.0000, 1.0000, 1.3650   |
| open.preflop     | 1,239 | 52     | 29.0%      | 29     | 4.639 | 3.000  | 2.0000, 2.0000, 2.0000, 2.5000, 2.5000, 2.5000, 2.5000, 3.0000, 3.0000, 3.0000, 3.0000, 3.0000, 3.0000, 3.5000, 3.5000, 4.0000, 4.0000, 4.0000, 4.0000, 8.8670   |
| raise.flop       | 152   | 38     | 19.1%      | 33     | 3.992 | 3.000  | 1.4791, 2.0000, 2.0000, 2.0000, 2.0189, 2.2989, 2.5000, 2.6892, 2.9455, 3.0000, 3.0156, 3.2903, 3.5000, 4.0000, 4.0000, 4.4800, 5.1821, 6.3962, 7.2779, 9.3004   |
| raise.river      | 53    | 24     | 26.4%      | 15     | 3.258 | 2.941  | 1.1016, 1.1717, 1.2625, 1.6346, 2.0000, 2.0034, 2.0330, 2.2515, 2.7059, 2.8852, 2.9731, 3.0000, 3.0000, 3.4609, 3.5000, 3.5000, 3.5011, 3.8191, 4.0000, 10.7921  |
| raise.turn       | 87    | 27     | 21.8%      | 29     | 3.310 | 2.835  | 1.0625, 1.5925, 2.0000, 2.0052, 2.0153, 2.1752, 2.4047, 2.5000, 2.6241, 2.7235, 2.9258, 3.0000, 3.0000, 3.1552, 3.3625, 3.5315, 4.0000, 4.6272, 5.7073, 11.3011  |
| threebet.preflop | 426   | 51     | 11.5%      | 72     | 5.572 | 3.500  | 1.6429, 1.7382, 2.1421, 2.4286, 2.5161, 2.8562, 3.0000, 3.0000, 3.3155, 3.5000, 3.5000, 3.7911, 4.0000, 4.0000, 4.0000, 4.0000, 4.4316, 6.5152, 11.9313, 25.6619 |

## The Bluff Variants

Added 2026-12-05 by the HORSE DECISIONS lane. `probe people-bluff-low nlh` and `probe people-bluff-high nlh` are the people seat with one change: a declared share of its postflop wagers is made with its weakest holdings instead of its next-strongest. `probe people nlh` is unchanged, decision for decision.

### Why

A Horse that checks a strong hand is paid when the opponent then bets a worse hand. `people` only ever bets its strongest hands, so it under-pays that check. In the grade of 2026-12-05 the priced slowplay (`horseSlowplayIsPriced`) chose "check" 0 times in 124 heads-up priced spots against `people`, for main and for the closed rebuild alike, so the harness could neither reward nor punish multi-street slowplay pricing. People bet worse hands too. How many of their bets are bluffs can be bounded from shown cards.

### What A Bluff Is

Fixed in writing before any count was read: the maker's two hole cards add no pair or better to what the board shows at the time of the wager. A draw with no made hand counts as a bluff (the "No Draw" column shows how many had no draw either). Any pair made with a hole card, bottom pair and underpairs included, counts as a made hand, so the definition is narrow and leans low. A hand that only improves the kicker or the flush card of the board's own hand counts as a bluff.

### Source

Production `hand_history`, read-only, aggregates only. Hold'em cash, hands with at least one person, single board, no bomb pot, 2026-10-19T00:00Z to 2026-12-05T22:00Z: 16,015 hands, 100 people. Cards come only from `hand_history.hole_cards`, which holds the cards a seat showed at showdown; nobody's folded cards were read. The statement is `scripts/sql/people-holdem-bluff-shares.sql`; the pinned counts are `server/src/benchmark/PeopleHoldemBluffShares.v2.ts` (which also records the hashes of the definition, the statement and its output). Version 1 still answers every frequency and size. Never edit a version in place.

### Version 2 Bluff Shares

A wager is a bet, a raise, or an all-in that raised the level, made by a person. "Folded Out" is how often every other player folded at once. "Shown" is how many of the wagers had their maker's cards shown at showdown. `s` is bluffs over shown. "Floor" is the share if no unseen wager was a bluff.

| Cell                 | Wagers | People | Folded Out  | Shown | People Shown | Bluffs | No Draw | s     | s Without Top Person | Floor | LOW   | HIGH  |
| -------------------- | ------ | ------ | ----------- | ----- | ------------ | ------ | ------- | ----- | -------------------- | ----- | ----- | ----- |
| flop.bet_checked_to  | 685    | 56     | 302 (0.441) | 149   | 35           | 31     | 19      | 0.208 | 0.198                | 0.045 | 0.198 | 0.833 |
| flop.bet_first       | 304    | 51     | 109 (0.359) | 95    | 38           | 25     | 13      | 0.263 | 0.262                | 0.082 | 0.262 | 0.771 |
| flop.raise           | 180    | 44     | 64 (0.356)  | 72    | 31           | 16     | 7       | 0.222 | 0.227                | 0.089 | 0.222 | 0.689 |
| turn.bet_checked_to  | 386    | 48     | 197 (0.510) | 108   | 33           | 17     | 6       | 0.157 | 0.170                | 0.044 | 0.157 | 0.775 |
| turn.bet_first       | 398    | 54     | 141 (0.354) | 166   | 47           | 37     | 16      | 0.223 | 0.246                | 0.093 | 0.223 | 0.704 |
| turn.raise           | 113    | 30     | 39 (0.345)  | 53    | 23           | 11     | 6       | 0.208 | 0.200                | 0.097 | 0.200 | 0.628 |
| river.bet_checked_to | 236    | 40     | 130 (0.551) | 102   | 36           | 26     | 26      | 0.255 | 0.306                | 0.110 | 0.255 | 0.712 |
| river.bet_first      | 351    | 52     | 193 (0.550) | 148   | 44           | 36     | 36      | 0.243 | 0.260                | 0.103 | 0.243 | 0.703 |
| river.raise          | 63     | 26     | 15 (0.238)  | 46    | 23           | 2      | 2       | 0.043 | 0.057                | 0.032 | 0.043 | 0.313 |

A re-raise (facing a raise and raising again) was shown 14, 9 and 4 times on the three streets: not pinned, the seat does not bluff there. Preflop is not measured.

### The Bias, And The Two Bounds

Cards are seen only when a wager is called down and shown. A bluff that got a fold is never seen, and on the flop and turn a bluff that gave up on a later street is never seen either. So the shown share is not the true share, and the direction of the error is known:

- LOW is `s`, the shown share. It would be the true share if bluffs and value wagers were shown equally often. For a called river bet that is close to true, because the caller decides without seeing the cards. It is a lower bound because people pick their bluffs on boards, lines and sizes where folds are likelier, and because on the flop and turn a bluff is abandoned before showdown more often than a made hand.
- HIGH assumes every wager whose cards were never seen was a bluff: `1 - (shown - bluffs) / wagers`. Nothing can be higher.
- Both are computed with everyone and again with the cell's most-shown person removed. LOW is the smaller of the two, HIGH the larger.

Worked example, the flop stab: 685 wagers, 149 shown, 31 bluffs. `s` = 31 / 149 = 0.208; without the top person (105 wagers, 28 shown, 7 bluffs) 24 / 121 = 0.198, so LOW = 0.198. Ceiling = 1 - (149 - 31) / 685 = 0.828; without the top person 1 - (121 - 24) / 580 = 0.833, so HIGH = 0.833. Worked example, the river bet after a check: 236 wagers, 130 folded out at once (0.551), 102 shown, 26 bluffs: LOW = 26 / 102 = 0.255; with everyone the ceiling is 1 - 76 / 236 = 0.678, and without the top person (31 wagers, 17 shown, 0 bluffs) it is 1 - 59 / 205 = 0.712, so HIGH = 0.712.

The truth lies between LOW and HIGH. HIGH is a ceiling, not an estimate: on the flop and turn it says that four stabs in five are bluffs, far above anything plausible. The gap is wide because only 22% of flop stabs and 43% of river bets are ever shown.

### River Bets By Size And Pot (Description Only)

The seat's bluff share does not vary by bet size or pot size; the cells are too thin to pin. First bets of the river, both node types together:

| Band                          | Wagers | People | Folded Out  | Shown | People Shown | Bluffs | s     | s Without Top Person |
| ----------------------------- | ------ | ------ | ----------- | ----- | ------------ | ------ | ----- | -------------------- |
| up to 0.4 pot                 | 164    | 34     | 56 (0.341)  | 100   | 31           | 25     | 0.250 | 0.271                |
| 0.4 to 0.7 pot                | 165    | 38     | 83 (0.503)  | 77    | 30           | 15     | 0.195 | 0.230                |
| above 0.7 pot                 | 258    | 43     | 184 (0.713) | 73    | 30           | 22     | 0.301 | 0.219                |
| pot under 10 big blinds       | 117    | 35     | 68 (0.581)  | 42    | 20           | 7      | 0.167 | 0.194                |
| pot 10 to under 40 big blinds | 375    | 47     | 210 (0.560) | 158   | 42           | 41     | 0.259 | 0.287                |
| pot 40 big blinds and over    | 95     | 33     | 45 (0.474)  | 50    | 25           | 14     | 0.280 | 0.273                |
| heads-up                      | 520    | 54     | 283 (0.544) | 223   | 48           | 59     | 0.265 | 0.296                |
| multiway                      | 67     | 26     | 40 (0.597)  | 27    | 19           | 3      | 0.111 | 0.136                |

Large river bets are folded to 71% of the time against 34% for small ones, so they are the least seen. The one cell that stands out, large bets into pots of 40 big blinds and over, is 8 bluffs of 14 shown.

### How The Seat Plays A Bluff Share

With wager share `r` and bluff share `b` in a cell, the seat wagers with its strongest `r * (1 - b)` and its weakest `r * b` holdings of that cell. Facing a bet, the weakest `r * b` raise, the next weakest fold share folds, and the rest is as in `people`. The share of folds and the share of wagers in every cell stay exactly the measured ones; only which hands wager changes.

- Which hands are "weakest" is read from the same running rank the seat already keeps for each cell. There is no new draw: same seed, same play.
- A bluff that is raised arrives in the facing-a-raise cell as one of its weakest holdings, so that cell's measured fold share folds it first. The cell's fold, call and re-raise shares stay as measured.
- When the only wager left is an all-in that merely calls, the weakest holdings fold instead of calling off.
- Sizes are drawn as before. A bluff is not sized differently from a value bet.

### Reading A Grade Against The Variants

Run both variants and read them separately; never pool them. A result that holds against one and not the other is not a result, because the truth lies between them. `people-bluff-high` is a seat that bluffs far more than people plausibly do: against it a check with a strong hand is paid far more often than in real play.

## Reading A Grade Against It

One seed is one history: the scripted seat and the Horses learn about each other over the run, so cells of different seeds can differ by more than their own standard errors. In the first grade (`horseSlowplayIsPriced`, 2026-12-01) the three seeds read -1.46, +2.00 and +4.73 bb per 100 hands, each ± about 1.2. Run at least three seeds, look at the spread between seeds before trusting a pooled error, and declare the bar before the run.
