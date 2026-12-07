# The ruled 1/2 games always run (2026-12-07)

Dan, 2026-11-05 15:38 Chicago: "WE NEED TO HAVE AT LEAST ONE 1/2 NO LIMIT GAME, AND AT LEAST ONE 1/2 PLO GAME RUNNING DURING ALL HOURS EXCEPT 'NONE PEAK TIMES' LIKE 4AM TO 9AM. MAKE SURE THAT THERE IS ALWAYS A MINIMUM OF ONE GAME RUNNING", then "NOT LIGHTNING GAME, REGULAR CLASSIC POKER".

## What was wrong (measured, production, read-only, 2026-12-07 00:03 Chicago)

- Both ruled games exist and are enabled in the Midway Union: NLH 1/2 Classic (`bc1a347f`) and PLO4 1/2 Classic (`a20ceacc`). Both are template `classic`, not Lightning, blinds 1/2.
- PLO4 1/2 Classic had dealt no hand since 2026-12-02 20:33 Chicago. Its Main 1 is open and empty, and Horses dealt it daily before the caps fell (1,437 hands on 2026-11-29). `fn_cash_hourly_table_admissions` answered `allowed = false` for that table: nobody played the game in 7 days, so its first table never outranked the worst kept table. Nothing else refused it.
- NLH 1/2 Classic was dealing only because people play it. By 7-day human tables it ranked 4th (NLH 0.05/0.10 25, PLO5 1/2 Madness 20, PLO6 0.10/0.25 12, NLH 1/2 11), so it is out at a cap of 3.

## Cause

`fn_cash_hourly_slot_plan` hands every horse-only slot out by human play. Nothing in it knew the two games the owner ruled must run. The 2026-11-05 change put them on the engine's schedule, but since 2026-11-29 the database decides which games get the tables.

## Fix (20261207060332, functions only)

- New `fn_cash_hourly_ruled_games()` names the ruled games by what they are: enabled, union-scoped, template `classic`, not Lightning, blinds 1/2, variant `nlh` or `plo4`, one per union per variant (the oldest). No name and no id. It names nothing while the cap's own clock (`fn_cash_hourly_table_range`) says the Chicago hour is 4 to 8.
- `fn_cash_hourly_slot_plan`: the first table of a ruled game is tier 0. It ranks ahead of every other horse-only table, its empty table always yields, and the budget the drain reads never drops below the ruled tables running. So the admission starts it and the drain never picks it.
- `fn_cash_hourly_feeder_admissible`: the same tier 0, so another game's next table never outranks a ruled table.
- `fn_cash_hourly_table_admissions`: a kept table is one within the plan's budget, so a ruled table keeps taking Horses.

The ruled tables count inside the cap. The cap function is not touched. No engine change: the engine already owes a start to a plan game the database admits (both games are in `horseUnionCashPlan.json`), seats through `fn_cash_hourly_table_admit`, and closes the table `fn_cash_hourly_table_drain_candidate` names.

## What it costs the other games

Slots left after the two ruled tables go out by human play as before. With the round-three caps and today's 7-day play:

| Chicago hours | Cap | Before (by play) | After |
| --- | --- | --- | --- |
| 00-03, 09-16, 23 (13 hours) | 3 | NLH 0.05/0.10, PLO5 1/2 Madness, PLO6 0.10/0.25 | NLH 1/2, PLO4 1/2, NLH 0.05/0.10 |
| 17-22 (6 hours) | 4 | the three above and NLH 1/2 | NLH 1/2, PLO4 1/2, NLH 0.05/0.10, PLO5 1/2 Madness |
| 04-08 (5 hours) | 2 | NLH 0.05/0.10, PLO5 1/2 Madness | unchanged |

So PLO5 1/2 Madness (20 human tables in 7 days, 93 in 30) loses its horse-only table in the 13 cap-3 hours, and PLO6 0.10/0.25 Classic (12 and 39) loses its horse-only table in all 19 hours outside 04:00-08:59. A person can still start either game at any hour: a human-started table is on top of the cap, and a table with a person on it is never closed.

## One case holds more than the cap, on purpose

When tables with real people on them leave fewer than two horse-only slots, the ruled tables still stay. That is at most two tables over the cap, only while those people play. The ruling says the two games run at all of these hours, and a table with a person is never closed. How often this happens was not measured.

## Proof

- `scripts/ci/test-the-ruled-half-games-always-run-postgres.py`: 52 checks on a disposable Postgres built from production's chain. All three preimage MD5s equal production's. RED before, then GREEN: who is ruled at each hour, admission at a full cap, a Horse seated through the real door, the drain order down to the cap, people filling the cap, a person at a ruled game, 04:00-08:59 by play alone, grants, @live-proof and fail-closed replay. Chained from `scripts/ci/test-every-played-game-gets-a-table-first-postgres.py`.
- Law: `tests/the-ruled-half-games-always-run.law.test.ts`, registered in `docs/laws.d/`.

## Check it live after install

```sql
SELECT cg.name FROM public.fn_cash_hourly_ruled_games() r JOIN public.cash_games cg ON cg.id = r.game_id;
SELECT cg.name, p.occupied, p.n, p.budget, p.yields
  FROM public.fn_cash_hourly_slot_plan() p JOIN public.cash_games cg ON cg.id = p.game_id
 WHERE p.occupied OR p.yields ORDER BY p.occupied DESC, p.n;
```

Outside 04:00-08:59 Chicago the first returns both games, and in the second they are `n` 1 and 2 once running (or `yields = true` while empty).
