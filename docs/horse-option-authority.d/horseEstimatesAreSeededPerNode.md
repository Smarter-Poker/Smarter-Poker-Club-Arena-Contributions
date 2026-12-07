# horseEstimatesAreSeededPerNode: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261206204505_horse_option_register_horse_estimates_are_seeded_per_node`; switchable `off / shadow / on_shadow / on`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH** (v1: bars S3b, S4b, S5a and the per-node S5b check failed in every game and S6 one NLH card; v2, graded once on well-mixed seeds: PLO4 fails S4b and the per-node S5b check, PLO5 the per-node S5b check, NLH S5a and the per-node S5b check; S6 fails NLH 3-seat seed 412 -14.89 +/- 6.84; see "v2" below). PLO6 and NLH tournaments are covered by the law only.

Built 2026-12-04 by PLO-OWNER lead-14 lane MCSEED (session 013U37bY) on Dan's order of 2026-12-03: "the same spot must be decided the same way every time; no coin flips". Lane record: `plo-lead7-01TLQer8/l14-mcseed/BUILD.md` (bars `BARS.md`, sha256 4936d89f, and `SITES.md`, sha256 333ded7f, written before the build).

## The Defect It Answers

`fastRandom` (HorseEval) is one xorshift stream, time-seeded per process, shared by the class-A dice and every Monte Carlo / range-sampling estimate (class B). The same node therefore priced its equity on a different sample on every run, and a fully priced decision near its threshold could flip between runs (lane MTTBET T11: the priced first-bet size changed with the seed on 2 of 6 real nodes; the roll census: person-present action changes with no class-A die involved, PLO5 5.6 and NLH 1.9 a day).

## What It Does

Postflop NLH and PLO4 / PLO5 / PLO6 high, cash and tournaments, multi-board included (not hi-lo, short deck or fixed limit; preflop is preflopDecisionIsDeterministic's):

- the decision runs in one estimate frame seeded by the node (HorseEstimateNodeSeed.ts: own cards, every board, street, button, blinds, pot, bet, every seat's stack / bet / fold / all-in, the public action history, and a constant seeding-scheme version; never a player id, a clock, another seat's cards, or the live option set, so a shadow arm prices the node on the same sample as its live arm);
- every class-B entry point (simulateEquity with its NLH fast kernel, the correlated multi-board equity, the V32 defence sampler, the joint / Omaha-variant / remaining-variant range samplers) draws from a stream seeded by hash(node, site, the call's own inputs) and the shared stream is put back after each call, so the class-A dice see the live stream as if no Monte Carlo had run; preflopEquity read postflop uses a cache whose values are seeded by their inputs alone;
- sample counts are unchanged; estimateRangeAdvantage, estimateRiverRangeComposition, the Omaha math core and the SeededRandom users were already input-seeded and are untouched;
- per-hand receipt `horse_estimates_seeded_decided` (none -> the action decided on the seeded sample).

## What Was Measured (bars written before the build)

Replay: people-present postflop nodes, PLO4 / PLO5 cash Nov 24 - Dec 1 and NLH cash Nov 22 - 29 (23,957 nodes), memory on, live switch rows, five seeds, both arms. Each node gets its own stream per seed (warm(seed ^ node hash)), identical in both arms: with one seed list for every node the option hands every node the same five class-A draws, an artefact the OFF arm hides behind its own Monte Carlo; the literal-seed run is in the lane record and fails more cells.

- S1 flag-off: see the PR (0 differences in 28,000 required).
- S2 cost: `horseEstimatesAreSeededPerNodeIsFast.law.test.ts` and the slow-tail law: see the PR.
- S3 determinism: the estimate trace is identical on five seeds on 23,957 of 23,957 nodes and in a second process on 23,957 of 23,957 (PASS); but 50 PLO nodes with no class-A die drawn change their raise SIZE between seeds: omahaValueSizeIsUnreadable reads the shared stream POSITION as a size unit without advancing it (a class-A size site the draw count cannot see). FAIL as written. Law (505 nodes, mutation-checked X1-X6): PASS.
- S4 class-A unchanged: stream never replaced (PASS); drawn values uniform, KS p 0.89 / 0.12 / 0.53 (PASS); action shares at class-A nodes: 5 of about 45 cells outside 2 SE, by 0.3 to 0.7 points (FAIL).
- S5 no systematic shift: the simulateEquity estimate ON minus OFF over 23,957 nodes +0.0002 +/- 0.0002 (PASS); aggressive share in all 9 game x street cells within 2 SE (PASS); class-A-free nodes whose action changes 0.0 to 1.8% per cell; but 7 of 86 changed class-A-free nodes take an action the option-off brain never took in 25 seeds and 24 of 99 of their estimates sit outside 2 SD of the option-off values (FAIL). ROOT CAUSE: those estimates were already deterministic (sd 0 across 25 seeds) because their caller pins the stream from the cards before calling simulateEquity (HorseOmahaOopChecks, omahaBareOverpairOopFlopCheck, live on); the frame re-seeds them with the node seed, so a decision the option-off brain makes the same way every time changes. Fix for a second build: a caller that pins the stream owns its sample.
- Reported: people-present decisions whose action would differ ON vs OFF, per day: PLO5 69, NLH 31, PLO4 26.
- S6 mirror cards (3,000 pairs, memory on): PLO5 -7.82 +/- 4.89, -8.98 +/- 4.55, -0.50 +/- 3.52, +4.69 +/- 3.31; PLO4 +7.60 +/- 4.58, -2.63 +/- 3.98, -4.87 +/- 3.27, +2.96 +/- 3.17; NLH -4.19 +/- 8.01, -14.89 +/- 6.84 (-2.18 SE, FAIL), -0.85 +/- 4.35, +1.48 +/- 4.40; noop divergent 0.

## v2 (lead-15 MCSEED2, 2026-12-05; stacked on #12699; bars BARS-V2 b4fc1b8a written before the build)

What v2 adds, all under the same option (off: byte-identical, flag-off 0 in 28,000):

- the three decision units that hashed the live stream POSITION (the omahaValueSizeIsUnreadable size band, LIVE; omahaStrongHandSlowplayMix; omahaPricedMix) hash the node seed and the site salt inside a frame, so the same spot gets the same unit. Caveat: this makes them reproducible, NOT priced; the census names the lanes that still owe a priced replacement;
- a caller that pins the stream itself (the Omaha bare-overpair flop verdict) keeps its own sample: its estimates equal the option-off values;
- the roll census scanner now sees position reads; the 8 pre-existing ones are in a separate shrink-only list (3 class A); the 156 class-A baseline is not raised.

Graded once (lane BUILD.md; replay seeds well mixed: PR #12701 node-mixed-v1, seeds 1/7/42/101/202, extra option-off seeds 1001-1020; 23,957 people-present postflop nodes, memory on, live rows, governor off; the literal one-seed-list arm was not run):

- PLO4 (4,588 nodes): NOT MET. Pass: trace identical on five seeds and in a second process; 0 class-A-free nodes change action or size; stream never replaced; class-A values uniform (KS p 0.07); S5a 0 of 6; estimate mean shift +0.0004 +/- 0.0005; aggressive share; 41 pinned nodes, 0 moved; option-off arm byte-identical to v1. Fail: S4b flop call -0.73 +/- 0.23 and fold +0.58 +/- 0.21 points at nodes where a class-A die fired (the same cells as v1); per-node S5b 2 of 6.
- PLO5 (12,901 nodes): NOT MET. Every bar above passes (S4b included; S5a 0 of 38; 119 pinned nodes, 0 moved) except per-node S5b: 3 of 38 changed nodes carry an estimate outside 2 SD of its own option-off draws.
- NLH (6,468 nodes): NOT MET. S5a: the same two nodes as v1 (one seeded estimate at +1.9 / +3.3 SD of its own option-off draws takes an action the option-off brain never took in 25 seeds; this is one legitimate tail draw, which v2 does not change); per-node S5b 5 of 38. Everything else passes.
- S6 mirror cards: S6 mirror cards (3,000 pairs, memory on, seeds 411/412): PLO5 3-seat 411: -6.89 +/- 4.88; PLO5 3-seat 412: +2.72 +/- 5.12; PLO5 6-seat 411: -2.63 +/- 3.58; PLO5 6-seat 412: +2.33 +/- 3.12; PLO4 3-seat 411: +7.79 +/- 4.91; PLO4 3-seat 412: +2.72 +/- 3.87; PLO4 6-seat 411: -4.90 +/- 3.40; PLO4 6-seat 412: +2.97 +/- 3.15; NLH 3-seat 411: -4.19 +/- 8.01; NLH 3-seat 412: -14.89 +/- 6.84; NLH 6-seat 411: -0.85 +/- 4.35; NLH 6-seat 412: +1.48 +/- 4.40; FAIL (below -2 SE): NLH 3-seat seed 412 -14.89 +/- 6.84; noop divergent 0.
- Reported: people-present decisions whose modal action would differ, per day: PLO5 63.6, NLH 29.3, PLO4 23.3.

## Replay

- Replay: NOT RUN (the option changes no strategy, only which Monte Carlo sample a node uses; its bars grade it on the memory-on people replay against today's own Monte Carlo noise, lane BUILD.md S3-S5; an audited row would only re-measure that noise)

## Tests

`horseEstimatesAreSeededPerNode.law.test.ts` (505 real nodes, five seeds; mutation-checked in the lane), `horseEstimatesAreSeededPerNodeIsFast.law.test.ts`; staged in OPTION_SHADOW_STAGE so the slow-tail laws time it node by node.

## Remaining Run-To-Run Variation (next items)

- The EQUITY LOAD GOVERNOR (EquityLoadGovernor.ts) shrinks the sample when the worker's event loop is saturated: with it enabled the same node can still get a shorter sample and, near a threshold, a different decision. Measured on the replay (option on, seed 1, scale against the full sample): the action differs on 1.9 / 2.8 / 4.1% of NLH, 2.3 / 3.4 / 4.0% of PLO4 and 2.0 / 3.6 / 3.6% of PLO5 postflop nodes at scales 0.6 / 0.35 / 0.2 (action or size 3.0-8.1%). Live share of reduced-sample decisions: not measurable from what the lanes may read (no governor field in the database; the per-decision scale is in the engine host's decision journal only); the live worker's governor read enabled false, scale 1 at 2026-12-04 02:23Z (release 955b1299), so it reduces no sample today unless re-enabled.
- The class-A dice themselves (their own lanes: preflop PREFLOPROLL, NLH flop first bet, tournaments, bomb pots, PLO value / barrel rolls).

## Watch And Rollback

- If trialled: any receipt outside postflop NLH / PLO4-6 high, any slow-tail breaker trip, or a people-present action-share move beyond its replay band: roll back.

## Prior anchor

- Baseline: the serving policy itself (its own prices and estimates); no new range, no new price.
- Population weight: none read by the option.
- Own record: none.
- No unshown cards: the deciding Horse's own cards and the public state only; no identity input.
