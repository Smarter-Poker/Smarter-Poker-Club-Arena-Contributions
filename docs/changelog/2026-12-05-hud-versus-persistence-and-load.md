# 2026-12-05: Smarter HUD, Versus You across restarts, engine load, no timing statistics

Lane 1 (engine data) of the HUD build-out swarm.

## Versus You across engine restarts

The task as handed over said the per-opponent Versus You records lived only in engine memory and were lost at
every cutover. They do not: lane FORMAT-VERSUS already built the persistent store on December 3.
`player_hud_versus_profiles` (migration `20261203195942`, installed in production) holds one row per (game family,
viewer, opponent), service role only, RLS on with no policy, no foreign key. `PlayerHudFormatStore` counts hands in
memory, saves changed pairs in batches on its 30-minute timer and at the graceful stop
(`persistPlayerHudBeforeExit`, called from `server/src/index.ts` after every dealer drains), reads a pair on demand
when a seated viewer with access is served, and forgets a pair 90 days after the two last met (read side skips it,
and the save path deletes at most 500 such rows once every six hours per process; no cron). Gating is unchanged: a
pair is counted only for a viewer the packet route noted (seated, with access), and nothing runs while the rollout
is off.

Read on production, 2026-12-05 (read-only `SELECT`s): `player_hud_versus_profiles` holds 0 rows while
`player_hud_format_profiles` holds 922, last written that day. The owner's account, the only beta viewer, has no
format profile and no `player_hud` usage row, i.e. he has not been dealt a hand while being served the HUD since it
went live. So no versus pair has ever been owed; the empty table is not a persistence defect.

No new table was added: a second one would duplicate the first. What was missing was a test that pins the round
trip, so it cannot quietly become memory only. `server/src/services/playerHud/PlayerHudVersusRestart.test.ts`:
save and load between two store instances, a restart (graceful stop flushes, a new process serves the records and
adds its own hands, a hand the old process counted is not counted twice), nothing for a viewer who was not noted,
nothing at all with the rollout off, and the lifetime store's parsed hand (the Horse decision input) left exactly
as handed over (deep-frozen; no error, deep-equal after).

Known limit, unchanged: hands dealt after the last save of a process that does NOT stop gracefully (a crash) are
not in Versus You, because they cannot be rebuilt from hand history. Every scheduled cutover stops gracefully.

## Engine load and phone data

`server/src/handlers/playerHudLoad.test.ts` and `docs/player-hud/LOAD.md`: a deterministic nine-seat benchmark
through the real recorder and handlers, 1, 5 and 9 viewers, cash and tournament. Worst case about 0.37 ms to record
a hand and 0.17 ms per viewer to answer the plates; about 3.4 KB per plates answer and 4.5 KB per popup, raw. No
hot spot needing a root fix; budgets at about 3x CPU and measured bytes plus a quarter.

## Law: no timing statistic

`server/src/services/playerHud/aPlayerHudShowsNoTimingStat.law.test.ts` (registry:
`docs/laws.d/server-src-services-playerHud-aPlayerHudShowsNoTimingStat.md`). Horses act on an even rhythm; a speed,
think-time, time-bank or similar statistic would reveal which seats are Horses. The law scans the executable code
of every module that defines, counts, builds or carries a statistic, every statistic the engine can send (ids,
labels, titles, plate allow lists of every family and format, a fully populated popup with Versus You), the
handler's strings, and the client's mirror of the contract.
