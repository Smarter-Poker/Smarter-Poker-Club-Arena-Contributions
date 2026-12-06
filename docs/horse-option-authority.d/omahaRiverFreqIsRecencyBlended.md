# omahaRiverFreqIsRecencyBlended: Authority For The Live Switch

**State: SHADOW since audit #270, 2026-12-06T19:12:35Z.** Pull request from branch `agent/horse-recency-ad3eb4de`. Registered by migration `20261206120056_horse_option_register_omaha_recency_adaptation`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRiverFreqIsRecencyBlended`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** In a strictly causal, memory-ON people-only offline replay across 18,421 PLO4/PLO5 cash hands (Nov 17-26 warm-up, 5,879 evaluation hands / 2,804 Horse turn/river decisions across Nov 27 to Dec 5, zero errors, zero missing per-hand receipts), the option changed 1 PLO4 decision (call-to-fold against a tight opponent) and 0 PLO5 decisions because over the 18-day Nov 17-Dec 5 HUD build window the top regular's `lc` (40.6%) and 7-day `eff` (41.1%) tracked closely. Multi-month live production `opponent_hud_profiles` divergence must be measured in live shadow before any switch-on. It ships dark. This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`) following the Dec 4-5 PLO5 regime-shift forensic investigation.

## The Defect It Answers

`omahaRiverBetPriorReadsHisFrequency` read an opponent's undecayed lifetime unopened river first-wager rate (`lc['r.stab.hu'] + lc['r.lead.hu']`) strictly one-way (`rate > f0`, `fold -> call` only). A long-term frequent river bettor (e.g., 57.8% over 18,744 lifetime hands) remained permanently locked into elevated bluff-share assumptions even after cooling down on recent days, and tight value-heavy river bettors below people's 34.37% average never received a tighter value-heavy prior.

## What It Does

Inside `omahaFacingBetPriorIsPeopleMeasured`'s heads-up river price (single-raised and limped pots, PLO4/PLO5 cash), `omahaRiverFreqIsRecencyBlended` reads the opponent's already-shipped 7-day recency-blended `eff` layer (`hudRecentFirstWagerRecord` via `OmahaTurn4bHudProviders` -> `HorseOmahaLifetimeHudAdapter` -> `HorseMind.omahaRecentStabDefenceRecordOf`, falling back to lifetime when `eff` is absent) and calls `omahaRiverFrequencyPriorTwoWay` (`HorseOmahaRiverFrequencyPrior.ts`). Using the same value-density identity `q = 1 - f0 * (1 - q0) / rate` clamped to `[0.08, 0.80]`, it acts two-way: `fold -> call` when recent river aggression is above people's 34.37% rate, and `call -> fold` when recent river aggression cools below people's rate or drops from a stale lifetime peak. Zero HUD packet schema changes; public actions only; no identity; exact per-hand receipt `omaha_river_freq_recency_changed`.

## What Was Measured

Strictly causal memory-ON people-only replay (Nov 17 to Dec 5, 2026, `EQUITY_GOVERNOR=off`, exact live production switch stack as baseline):

| slice                              | decisions | changed | c2f / f2c | distinct villains | missing receipts | realized EV (public showdown)              |
| ---------------------------------- | --------- | ------- | --------- | ----------------- | ---------------- | ------------------------------------------ |
| PLO5 Nov 27 - Dec 5 (all)          | 2,576     | 0       | 0 / 0     | 0                 | 0                | n=0 (18-day lc and 7d eff aligned at ~41%) |
| PLO4 Nov 27 - Dec 3 (all / others) | 215       | 1       | 1 / 0     | 1                 | 0                | n=0 (real hero folded)                     |
| PLO4 Dec 4 - Dec 5 (all)           | 13        | 0       | 0 / 0     | 0                 | 0                | n=0                                        |

- Cost law (`anOmahaRecencyAdaptationIsFast.law.test.ts`, limit 4.0): ratio 1.00 (telemetry off), 1.00 (telemetry on).
- Behaviour & receipt law (`anOmahaRecencyAdaptationIsPriced.law.test.ts`): passes unit checks, fast look, second look, both shift directions (`call -> fold` when 7d `eff` cools from 72% lifetime to 12%, and `fold -> call` when 7d `eff` spikes from 18% lifetime to 75%), and flag-off identity.
- Flag-off check (`scripts/ops/horse-flag-off-check.sh --set full`): 0 differences.

## Prior anchor

- Baseline: people's heads-up unopened river first-wager rate `OMAHA_RIVER_FREQ_PEOPLE_RATE = 0.3437` and prior pseudo-opportunities `OMAHA_RIVER_FREQ_PRIOR_OPPS = 34`.
- Population weight: people-only measurements; Horse play never enters.
- Own record: opponent's public unopened river wager counts from the shipped `eff` HUD layer.
- No unshown cards: public actions only.

## Replay

- Replay: NOT RUN (memory-ON recency HUD option; 18-day offline replay above had thin lc/eff separation; live shadow against full production opponent_hud_profiles required before Evidence MET)

## Tests

`server/src/engine/anOmahaRecencyAdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaRecencyAdaptationIsFast.law.test.ts`, `server/src/engine/TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts`, `server/src/engine/HorseOmahaTurn4bHudProviders.law.test.ts`.
