# omahaRiverCheckedTurnBetReadsHisLineFrequency: Authority For The Live Switch

**Evidence NOT MET (2026-11-29): the option is inert against every person who exists today (0 changes of 274 real heads-up checked-turn river nodes; no live person's line record clears its two bars), so the pre-registered real-node bar on the high-frequency bettors FAILS by its letter, and the delayed-river-bluffer card in PLO5 is -0.24 +/- 0.26 bb/100 (6 divergent deals; bar >= 0). Every safety card is 0.00 with 0 divergent deals.** (plo-lead7-01TLQer8/l11-linerec/BUILD.md) Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaRiverCheckedTurnBetReadsHisLineFrequency`; compiled scope 0 = PLO4 and PLO5). It acts only inside `omahaFacingBetPriorIsPeopleMeasured`'s heads-up river price: inert unless that option is on. Built 2026-11-29 by PLO-OWNER lead-11 lane LINEREC (session 01BbZPDk) on the owner's order of 2026-11-27 ("#1 priority ... the over folding bugs ... not just multiway, but also heads up").

**State: OFF** (release default: no switch row; never switched).

## The Defect It Answers

The largest heads-up river over-fold left is the river after a CHECKED TURN in single-raised pots (lead-11 RIVER and PLO4 lanes: PLO5 fold ~80% vs 44% break-even, PLO4 ~82% vs 42%). Against the average person those folds are right (people bet that river 29% of the time, mostly for value; the folded hands lose 5-12 bb per call against people's shown bets). The bettor who profits is the one who bets that river far more often than people. The record #12305 reads pools every river line, so nothing could tell him from an average person.

## What It Does

PLO4/PLO5 cash, heads-up, the river, a first bet (never a raise), single-raised or limped pot, the turn checked through, inside the people-measured facing-bet price:

1. His record on the line: OPPONENT-HUD's lifetime raw counter `r.probe` (his first river action with no wager yet on it and no wager on the turn, and whether he made the first wager; players and pot types pooled), shipped in the decision packet's raw lifetime map (`HorseMind.omahaCheckedLineRecordOf`). Shrunk to people's measured rate 0.264 (2,804 opportunities) by 23 pseudo-opportunities (between-people k 22.6).
2. Its lower bound at two standard errors must be above people's rate, or nothing changes: an average person, a thin record and a record within the error are never touched.
3. The bound is mapped to the heads-up line by odds ratio against people's heads-up single-raised + limped line rate 0.291, and read as VALUE FIRST: people who bet this line more often do not show measurably more bluffs (slope 0.18 +/- 0.39 of the non-value share on the frequency ratio, 66 shown bets), so his extra frequency is value until every value hand he can hold bets (people-measured 0.170 + 2 SE); only the rest is non-value.
4. The non-value share left moves people's share by odds ratio as the PRIOR MEAN of his shown-bet record (8 pseudo-bets), exactly where #12305 puts its share; his shown bets dominate as they grow. Fold -> call only.

No clamp of its own (the min is the physical bound of held value), no size rule, no identity input, no unshown card. It never raises. Receipts `omaha_river_line_frequency_read`, `omaha_river_line_frequency_called`. Staged for shadow re-decision on the river.

## Prior anchor

- Baseline: equilibrium. The balanced share for the price (`omahaEquilibriumAnchor`) weighs 30 pseudo-bets behind the people cell, unchanged.
- Population weight: PEOPLE-ONLY rate on the line record (0.264), its between-people spread (k 23), people's heads-up line rate (0.291), value-bet rate (0.128) and held-value share (0.170 +/- 0.019) from people's shown bets and checks.
- Own record: his own public line frequency sets the prior of his own shown river bets, which keep 8 pseudo-bets and dominate as they grow.
- No unshown cards: the measurement reads public actions and cards people showed at showdown; at decision time the option reads his public action counts and the deciding Horse's own cards.

## Measurement (people only, public actions, cards only where PEOPLE showed; Oct 27 - Nov 29, 29,241 hands)

- People's river first-wager rate after a checked-through turn, heads-up: 0.313 (1,848 opportunities, 41 people; single-raised + limped 0.291 of 1,146); pooled with multiway (the record's unit) 0.264 of 2,804. Between-people spread sd 0.09-0.11 (k 17-23). Production lifetime profiles agree: PLO4 0.256, PLO5 0.266.
- Opportunities per person per week: median 1.65 (heads-up, all pots); 2 SE separation from people needs ~80 opportunities at a true rate of 0.40, ~23 at 0.50, ~10 at 0.60.
- Non-value share of people's shown line bets against their own leave-one-out line rate: slope 0.18 +/- 0.39 (beats < 80% of holdings) and -0.20 +/- 0.22 (beats < 50%) per unit of frequency ratio (66 shown bets; bettor bootstrap). The value-density identity (#12305's shape: slope 0.42 / 0.88) is not supported inside the people range; hence the value-first reading.
- The heavy live bettor WooWoo bets this line at people's rate (PLO5 lifetime 384 / 1,537 = 0.25); BlackB has 12 PLO4 opportunities (3 bets).

## Grades

Real-node replay (memory on: as-of opponent memory, as-of shown-bet record, as-of lifetime pooled and line records built from history hands; 274 recorded Horse decisions facing a person's first river bet heads-up after a checked turn in single-raised pots; serving switch rows with the v20 game scopes; seeds 1/7/42): read 261, changed 0. By the bettor's as-of line-rate tercile, zero-equity bluffer bb per bet (serving = option): low +14.35 +/- 2.87, middle +18.45 +/- 3.75, high +14.57 +/- 2.66 (fold 78-80% vs break-even 39-42%). Low and middle: 0 changes (PASS). High: FAIL (0 changes while over by 5.5 SE). Added calls vs shown hands: TOO FEW (0).

Fixed harness (server/scripts/horse-grade.ts), option minus same-seed no-op, bb/100, every no-op 0.00 / 0 divergent; base = live switch rows + v20 game scopes:

| card                                                        | PLO4                           | PLO5                           | bar                   | result                                             |
| ----------------------------------------------------------- | ------------------------------ | ------------------------------ | --------------------- | -------------------------------------------------- |
| delayed river bluffer (riverbluff, seed 601, 6,000 deals)   | 0.00 (0 divergent)             | -0.24 +/- 0.26 (6 divergent)   | >= 0, not below -1 SE | PLO4 PASS (inert), PLO5 FAIL by the point estimate |
| value-only bettor (nobluff, 211 + 212, 8,000 each)          | 0.00 (0 divergent)             | 0.00 (0 divergent)             | >= -3.0 / -4.0        | PASS                                               |
| calling station (caller, 211 + 212, 6,000 each)             | 0.00 (0 divergent)             | 0.00 (0 divergent)             | >= -1 SE              | PASS                                               |
| people responder (211 + 212, 6,000 each)                    | 0.00 (0 divergent)             | 0.00 (0 divergent)             | >= -1 SE              | PASS                                               |
| mirrors heads-up 5,000 / 6-max 2,500 pairs, seeds 311 + 312 | 0.00 on all four (0 divergent) | 0.00 on all four (0 divergent) | not below -2 SE       | PASS (inert)                                       |

A bettor who bets every checked-turn river is first priced after 19 line opportunities (true rate 0.8: 32; 0.6: 92; 0.5: not within 400).

## Replay

- Replay: NOT RUN (the PLO audit sets serve no lifetime line record, so a fold-to-call option that reads only that record cannot change an audited decision; the real-node replay above is the evidence)

## Speed

Cost law (anOmahaRiverLineFrequencyPriorIsFast): 1.01 / 1.02 times off (telemetry off / on, limit 4; 40 real river decisions the option reads).

## Limits

- The record is pooled over players (heads-up + multiway) and pot types: the HUD counts the line only that way since every profile's first hand; a split record would need new counters that start empty. It is read against people's rate on the same pooled counter and mapped to the heads-up line by odds ratio.
- The value-first step is conservative by construction: it prices only frequency that no holding can supply as value. Against today's people it never acts.
- NLH not built (separate code path); people's NLH line rate 0.270 (79 people).

## What On Needs

ON is not recommended from this evidence: it changes nothing against people today. A shadow read can show whether any live bettor's record clears the bars (SHADOW-BARS in l11-linerec). ON needs at least 10 people-present changes whose added calls, valued against that bettor's own shown checked-turn river bets, are not below 0 by more than 2 SE.

## Rollback

Switch off on any change that is not fold -> call, any change outside a heads-up single-raised or limped river bet after a checked turn, any error, breaker trip or decision over 50 ms, or realised chips of the added calls against people below 0 by more than 2 SE after 30 calls.
