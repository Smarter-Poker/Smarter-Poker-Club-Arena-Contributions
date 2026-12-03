# omahaOwnRecordReadsLongWindow: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261201165502_horse_option_register_own_record_reads_long_window`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaOwnRecordReadsLongWindow`. **Evidence NOT MET (2026-12-01):** no grade has been run on the long layer yet. It acts only after the runtime setting `horse.opponentRecordWindowDays` is published above 3, the migration `20261201164409` is installed and the long layer has been written (or back-filled) and loaded; with the setting at its default it can change nothing. This file does not authorize switching the option on.

Built 2026-12-01 by PLO-OWNER lead-12 worker INFRA (session 01BNteGY). Lane record: `plo-lead7-01TLQer8/l12-infra/BUILD.md`.

## The Defect It Answers

The per-opponent bet record (`HorseOmahaBetRead`) is memory only: each decision worker rebuilds it at boot from the last 72 hours of hands a person was dealt into (`HorseExploitHydrator`, `EXPLOIT_HYDRATION_WINDOW_HOURS`) and learns live hands after that. A person who makes a given bet a few times a month never has an own record in it, so the evidence order (own record, then people, then the equilibrium anchor) stops at the people cell for him every time. Lead-9 (NLOF2) found a three-way river own record can never form for this reason; several accepted residuals rest on it.

## What It Does

PLO4/PLO5 cash. With the option on and a long layer loaded, every read of the record in the decision adds, cell by cell, the LONG LAYER: the learners' own per-hand increments of the hands older than the boot read, up to `horse.opponentRecordWindowDays`, each at its age weight 2^(-age / `horse.opponentRecordHalfLifeDays`) (default 30 days), from the table `horse_own_record_hands`. The weighted counts are fractional, so a stale or thin record weighs by its age and its sample in the shrink each consumer already applies (minimum shown, pseudo-observations); no clamp is added. A read made with the layer states its window (field `window`). Receipt `own_record_long_window_read_omaha_seen` when a read took long-layer counts. Off, or no layer: the record of before, value for value.

No identity input, no unshown card: the increments are the learners' public facts (first bets by street, line and size; whether shown at showdown; whether the shown hand was value). PLO6, tournaments and Hold'em are untouched by this option.

## What Was Measured

- Empty own records (lane BUILD.md, measurement 1): Nov 24 - Dec 1, 3,418 Horse decisions facing a person's first bet of a postflop street (488 a day). Own cell empty at 72 hours: 134 a day; filled by 30 days 44 a day, by 90 days 46 a day. PLO5 heads-up: 11.0 of 16.6 a day empty, 8.7 filled by 30 days; below the read's 4 shown: 16.6, 11.7 reach it by 30 days. PLO4 multiway: 42.7 of 58.9 empty, 14.7 filled.
- Cost: `anOwnRecordLongWindowReadIsFast.law.test.ts` ratio 1.01 (telemetry off) and 1.00 (on), limit 1.5.
- Flag-off: see the pull request (0 differences in 28,000 required).

## Tests

`anOpponentRecordLongWindow.law.test.ts` (flag-off identity with a loaded layer; ON: a hand at age 0 counts exactly as the same hand learned into the recent store and the decision changes, which fails if the frame is bypassed; the half-life weight; no hand counted twice; a decay clock other than 1 refuses the layer; the row codec refuses malformed rows; the receipt), `anOwnRecordLongWindowReadIsFast.law.test.ts`.

## Watch And Rollback

- Any receipt outside PLO4/PLO5 cash, any error, breaker trip or decision over 50 ms: roll back.
- Calls it adds against people below 0 by more than 2 SE after 30 such calls: roll back.

## Prior anchor

- Baseline: equilibrium, as each consumer of the record already anchors (unchanged).
- Population weight: the people cells of the same store, with the long layer the same days.
- Own record: his record over the configured window, age-weighted.
- No unshown cards: increments come from public actions and showdown reveals only.

## Replay

- Replay: NOT RUN (the audited node replay builds no opponent record from history, so a long layer cannot act there; the grade is the memory-ON real-node replay with a long layer, to be run before any switch write)
