# omahaOwnRecordIsRecencyWeighted: Authority For The Live Switch

**State: SHADOW since audit #269, 2026-12-06T18:09:16Z.** Pull request from branch `agent/horse-recency-ad3eb4de`. Registered by migration `20261206120056_horse_option_register_omaha_recency_adaptation`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaOwnRecordIsRecencyWeighted`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** In a strictly causal, memory-ON people-only offline replay across 18,421 PLO4/PLO5 cash hands (Nov 17-26 warm-up, 5,879 evaluation hands / 2,804 Horse turn/river decisions across Nov 27 to Dec 5 with daily 04:00 Chicago 72-hour rebuilds, zero errors, zero missing per-hand receipts), the option changed 15 PLO5 decisions (14 in Nov 27-Dec 3: 8 call-to-fold and 6 fold-to-call; 1 call-to-fold in Dec 4-5) and 0 PLO4 decisions (thin-sample protection kept every low-volume opponent on 100% of his 72-hour cell). On the 4 publicly scored call-to-fold decisions with realized showdown outcomes, it saved +655.5 bb total (+163.86 +/- 95.31 bb per decision). It ships dark because all 15 flips occurred against one high-volume regular and multi-player / live-shadow evidence is not yet established. This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`) following the Dec 4-5 PLO5 regime-shift forensic investigation.

## The Defect It Answers

`HorseOmahaBetRead` holds an undecayed 72-hour window (`OMAHA_BET_READ_DECAY = 1`) rebuilt oldest-first at every daily restart. A uniform fixed decay previously failed in `CR2.md` because shrinking counts uniformly erased thin-sample opponents' records. Conversely, with `decay = 1`, a high-volume regular who logs 1,000+ hyper-aggressive hands over two days and abruptly shifts to tight value-heavy river betting keeps all stale bluffs at full weight for 48 to 72 hours (Dec 4-5 PLO5: `omahaFacingBetPriorIsPeopleMeasured` went from +6,350.9 bb incremental EV on Dec 1-3 to -980.6 bb on Dec 4-5 until Dec 1-2 aged out of boot).

## What It Does

Alongside the 72-hour rows, `HorseOmahaBetRead` maintains a per-opponent parallel fast-decay layer (`OMAHA_BET_READ_FAST_DECAY = 0.99` per street opportunity, half-life ~69 street opportunities). Inside `omahaFacingBetEvCount` (PLO4/PLO5 cash turn and river facing-bet pricing), when `omahaOwnRecordIsRecencyWeighted === true` and an opponent has at least `OMAHA_RECENCY_MIN_SHOWN` (4) fast-layer shown bets AND at least `OMAHA_RECENCY_MIN_OLD_SHOWN` (4) older shown bets in the exact `(game, street, size, line)` cell, `omahaBlendRecencyCell` (`HorseOmahaOwnRecordRecency.ts`) computes the standardized two-proportion divergence `z^2` between his recent value share and older value share and blends smoothly with `alpha = max(min(0.5, nFast / (nFast + 12)), z^2 > 1 ? z^2 / (z^2 + 4) : 0)`. Thin-sample opponents keep 100% of their 72-hour record (`alpha = 0`). Stationary high-volume players keep their rate unchanged. High-volume players who shift gears in either direction (loose-to-tight OR tight-to-loose) adapt within ~1 session. Public actions and showdown reveals only; no identity; no random draw; exact per-hand receipt `omaha_own_record_recency_changed`.

## What Was Measured

Strictly causal memory-ON people-only replay (Nov 17 to Dec 5, 2026, `EQUITY_GOVERNOR=off`, exact live production switch stack as baseline):

| slice                                           | decisions          | changed     | c2f / f2c | distinct villains | missing receipts | realized EV (public showdown)         |
| ----------------------------------------------- | ------------------ | ----------- | --------- | ----------------- | ---------------- | ------------------------------------- |
| PLO5 Nov 27 - Dec 3 (all / top player / others) | 2,161 / 2,146 / 15 | 14 / 14 / 0 | 8 / 6     | 1                 | 0                | n=4, +655.5 bb (+163.86 +/- 95.31 bb) |
| PLO5 Dec 4 - Dec 5 (all / top player / others)  | 415 / 407 / 8      | 1 / 1 / 0   | 1 / 0     | 1                 | 0                | n=0 (real hero folded)                |
| PLO4 Nov 27 - Dec 5 (all)                       | 228                | 0           | 0 / 0     | 0                 | 0                | n=0 (thin-sample guard active)        |

- Cost law (`anOmahaRecencyAdaptationIsFast.law.test.ts`, limit 4.0): ratio 1.00 (telemetry off), 1.01 (telemetry on).
- Behaviour & receipt law (`anOmahaRecencyAdaptationIsPriced.law.test.ts`): passes unit checks, fast look, second look, both shift directions (`call -> fold` and `fold -> call`), tournament exclusion, and flag-off identity.
- Flag-off check (`scripts/ops/horse-flag-off-check.sh --set full`): 0 differences.

### Wave 2 Enhancement (2026-12-06, branch `agent/horse-recency-wave2-ad3eb4de`)

Extended the existing `omahaOwnRecordIsRecencyWeighted` path while preserving flag-off identity and the thin-sample guard:

- **Deterministic 12-hour half-life timestamp decay** driven strictly from `handTimestampMs` (propagated by `HorseExploitHydrator` and `workerRuntime`, never wall-clock `Date.now()`).
- **O(1) pooled 3x3 cross-street shift detector (`z^2`)** across flop/turn/river buckets so a sudden street-wide gear change accelerates adaptation even before a single narrow `(street, size, line)` cell fills.
- **Faster `big`-bucket response & frequency-implied fold-spiral breaker**: when an opponent accumulates `>= 8` recent betting opportunities (`OMAHA_RECENCY_SPIRAL_MIN_SEEN = 8`) with sparse showdowns because Horses have been folding out, public bet-frequency elevation smoothly informs the recent bluff prior (preserving Bayes-implied baseline value share when `shown < 2`) without reading unshown cards.
- **Complete flop coverage**: wired all four previously unwrapped flop `omahaOwnRecordOf` read sites in `HorseLogic.ts`.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`): 787 PLO5 / 39 PLO4 decisions evaluated with `0` errors and `0` missing receipts. Live `shadow` trial active on production since `audit #269` (`2026-12-06T18:09:16Z`).

## Prior anchor

- Baseline: unchanged `HorseOmahaFacingBetPeoplePrior` people-only cell and equilibrium anchor.
- Population weight: unchanged; `fastRows` stores per-opponent rows only and never writes to the population row or census.
- Own record: two-window blend operates strictly on the opponent's own public showdown counts in the same `RecordKey` cell.
- No unshown cards: public actions and non-mucked showdown reveals only.

## Replay

- Replay: NOT RUN (memory-ON regime-shift option; scored via strictly causal Nov 17 - Dec 5 people-only replay above; live shadow trial required before Evidence MET)

## Tests

`server/src/engine/anOmahaRecencyAdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaRecencyAdaptationIsFast.law.test.ts`, `server/src/engine/aRecordReadOrWriteUsesTheSharedKey.law.test.ts`, `server/src/engine/HorseOmahaBetRead.law.test.ts`.
