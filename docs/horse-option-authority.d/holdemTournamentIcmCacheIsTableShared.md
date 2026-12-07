# holdemTournamentIcmCacheIsTableShared: Authority For The Live Switch

**State: OFF.** Evidence NOT MET: default OFF (ships dark at `shadow` cap; read strictly `=== true`); offline league grade and real-card replay are pending. Registered in `supabase/migrations/20261206204502_horse_option_register_nlh_tourn_burls_parity.sql`.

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

- Replay: NOT RUN (default OFF dark registration; real-card audited-decision replay waits for offline league grade)

## Guards

- `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`
- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`
