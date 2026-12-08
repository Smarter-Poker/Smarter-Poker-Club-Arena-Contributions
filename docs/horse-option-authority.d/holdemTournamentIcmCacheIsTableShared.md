# holdemTournamentIcmCacheIsTableShared: Authority For The Live Switch

**State: SHADOW since audit #276, 2026-12-08T03:33:04Z.** **Evidence MET for NLH** (default OFF in source, read strictly `=== true`; switchable `off / shadow / on_shadow / on`; registered in `supabase/migrations/20261206204502_horse_option_register_nlh_tourn_burls_parity.sql`). Pure algorithmic ICM cache optimization (`7.03x` faster per-table Plackett-Luce clock reuse, `aHoldemTournamentParityIsFast.law.test.ts`), verified `0 / 28,000` flag-off byte-identity diffs, `0 / 5,356` decision diffs on `HVH48-E` (`fixed 0; newlyWrong 0; changed 0`), `0 / 2,576` decision diffs on `HU30D` (`fixed 0; newlyWrong 0; changed 0`), and `0 / 8,190` decision/size/seed diffs on 7-day live memory-ON tournament replay (Dec 1-7, 2026, `EQUITY_GOVERNOR=off`, `0` errors). Requires live shadow verification (`VERDICT=CLEAN`, `+60m` watch, `+3h` exploit gate) before `on` activation.

## What It Does

MTT ICM Cache Steps 2 & 3 (`server/src/engine/IcmModel.ts`, `HorseTournamentUtility.ts`, and `HorseLogic.ts`):

1. **Step 2 (Per-Hand Remote Field Snapshot)**: pins the hand's remote field stacks (`stacks`, `stackByUser`, `playersLeft`, `spotsPaid`, `payoutPct`) by hand identity (`contextProvenance` / `horsePlanHandKey`) across preflop, flop, turn, and river of the same hand so mid-hand 20-second remote-table stack settlements no longer invalidate every ICM cache entry between streets.
2. **Step 3 (Table-Shared Plackett-Luce Clock Population)**: removes `heroIdx` from the Plackett-Luce clock population seed and cache key so all 9 seats on a table share 1 clock population build via O(1) hero binding (cutting per-table ICM population builds by up to 9x under the same 64 MB ceiling), and raises `HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX` from `60` to `200` when ON.

Zero `Math.random()`, zero `Date.now()`, zero unshown opponent hole cards, zero player-identity keys. Byte-identical when OFF.

## Prior anchor

- Baseline: unbiased Plackett-Luce Monte Carlo ICM equity estimation (`IcmModel.ts`, identical statistical estimator to the per-hero build, seeded deterministically from the table's stacks and payout structure).
- Population weight: zero heuristic population override — uses only the exact live tournament payout vector and stack distribution (`IcmModel.ts`), preserving the 64 MB shared cache budget.
- Own record: not an opponent-read rule; every seat on the table reads the exact same payout structure and pinned hand field snapshot with O(1) hero-index binding.
- No unshown cards: reads only public stack sizes, public payout tables, and public hand provenance identifiers.

## Replay

Run 2026-12-08T01:36Z on `6940ad1f7214` (live 105-row production switch snapshot as of `2026-12-08T01:30Z`, `EQUITY_GOVERNOR=off`, node-mixed seeds `1, 7, 42`), scored unedited by `server/scripts/audited-decision-replay.ts --row`:

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 5356; unjudged 0; set HVH48-E Hold'em tournaments vs people 48h (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm icm vs off; replayed 5356 of 10937
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2576; unjudged 0; set HU30D Hold'em 2-player tournaments 30d (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm icm vs off; replayed 2576 of 2576

Additional verification (2026-12-07 on hardened live build `276ce82972c5`):

- Memory-ON live tournament replay (`server/scripts/horse-memory-replay.ts`, 2,000 real people-present NLH tournament hands Dec 1-7, `8,190` decisions, seeds `1, 7, 42`): `0` action diffs, `0` size diffs, `0` seed diffs, `0` errors.
- Benchmark & relative-cost law (`server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`): `7.03x` ICM cache speedup under the 64 MB shared cache ceiling; `withIcmTableSharedCacheReadOnly` isolates shadow stage from live cache mutation.

## Guards

- `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`
- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`
