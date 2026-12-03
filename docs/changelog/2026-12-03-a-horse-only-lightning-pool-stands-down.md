# 2026-12-03 - A horse-only Lightning pool stands down to must-move

Lane step 2 of Dan's 2026-12-03 Supabase cost order: "SIGNIFICANTLY REDUCE THE
AMOUNT OF TABLES RUNNING WHEN HUMANS ARE NOT ONLINE... NOTHING SHOULD CHANGE
FOR TOURNAMENTS, JUST CASH GAMES."

## What was wrong (read from production rows, 19:44 UTC)

- NLH 1.00/2.00 Lightning Games (563279fc) and PLO4 0.25/0.50 Lightning Games
  (705270cd): ~92K hands in 7 days, 1-2% with a person, two or three tables
  each, ~450-500 hands an hour each with nobody there.
- Last person: NLH 1/2 pool exit 03:34:51 UTC (table stamp 03:35:52); PLO4
  .25/.50 exit 00:09:39 UTC. Both still in `cluster_mode = 'lightning'` at
  19:44 with `live_eligible` 18 and 8, all horses.
- `cash_cluster_conversion` shows horse-only populations switching them INTO
  Lightning repeatedly the same day: 705270cd at 13:50 (5), 14:12 (7), 15:25
  (5), 19:06 (8); 563279fc at 11:21 (6), 13:29 (5), 14:05 (6).

**Cause:** `fn_cash_cluster_lightning_state`'s verdict:
`would_turn_on = ... v_live >= v_on`, `would_turn_off = ... v_live <= v_off`.
`v_live` counts every funded player (horses rightly count as players), the
thresholds are ON 5 / OFF 4, and the horse fleet alone keeps the population
above both. Nothing in the lifecycle asked whether anybody the pool exists
for was there.

## What changed (migration 20261203195013, database functions only)

- New `fn_cash_cluster_human_demand(game)`: present = a non-horse player
  seated at an open table of the game, in an open pool session, or holding an
  open cash session there; within_dwell = the game's latest
  `tables.last_human_seen_at` is inside `fn_cash_human_departure_dwell` (the
  30-60 minute wait every cash door already honours); demand = either.
- `fn_cash_cluster_lightning_state`: ON also needs a person present; OFF also
  fires when there is no demand. The verdict now reports `human_present`,
  `human_demand`, `last_human_seen_at`.
- `fn_cash_cluster_begin_pending_off`: the new trigger is named
  `no_human_in_the_game` and keeps the same `pending_off_dwell_ms` wait.
- `fn_cash_cluster_lightning_drive` (pending_off branch) and
  `fn_cash_cluster_commit_must_move` (step 10): a population above OFF cancels
  a reversion only while a person is in demand.

Everything else is the existing lifecycle: undealt formations are voided,
dealing hands finish, `commit_must_move` returns every pooled player to the
anchor seat they never left and asserts the seat/session/ledger digest is
unchanged. Once in must-move the hourly census stops counting the game's
tables as human tables (it only does that for `cluster_mode = 'lightning'`),
so they sit under the hourly cap like any other horse table. When a person
sits down, Lightning returns at the same threshold and dwells as before.

Horses (CLAUDE.md 10.5): no horse loses a seat, chip, session, rule or payout;
`is_horse` is read only as the demand signal, the use the hourly census
already makes of it.

## Proof

- `scripts/ci/test-a-horse-only-lightning-pool-stands-down-postgres.py`
  installs the four production bodies (captured and md5-verified,
  `scripts/ci/fixtures/lightning-horse-only-pool/`), shows the defect, applies
  the migration and proves: stand-down through dwell and reversion with money
  byte-identical; horses alone never convert; a person converts as before; a
  seated, pooled, session-holding, unknown or recently departed player keeps
  the pool; a returning person cancels a pending reversion at both re-asks.
- `tests/a-horse-only-lightning-pool-stands-down.law.test.ts` pins the rule.

## Not changed here

- The engine's seeded-Lightning starter still targets 12 horses for the
  seeded games (`HorseUnionCashPlan.ts`); in must-move mode that is bounded by
  the database's hourly table cap and doors, which the parent lane is
  lowering in the same order. Tournaments untouched.
