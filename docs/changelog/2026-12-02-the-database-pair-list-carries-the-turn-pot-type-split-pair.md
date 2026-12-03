# The Database Pair List Carries The Turn Pot Type Split Pair

**2026-12-02, PLO-OWNER lead-13.** Main was red on `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` from the merge of #12509 (16:10 Chicago) for every pull request, in Client Unit Tests shard 6.

## What Happened

Two correct pull requests crossed. #12505 (merged 2026-12-01 16:11 Chicago) registered `omahaTurnBetPriorIsPotTypeSplit` and added its pair, follower of `omahaFacingBetPriorIsPeopleMeasured`, to `PAIRED_OPTION_PARENTS` in `scripts/ops/horse-option-switch-lib.mjs`. #12509 (`20261201194358_the_horse_option_switch_keeps_paired_options_in_order.sql`) had been written before that and wrote `fn_ca_horse_option_pairs()` with the five earlier pairs. Each branch was green on its own. Together, the database rule missed one pair, and the test #12509 added to catch exactly that went red on main.

The cost was not only a red build. `fn_ca_horse_option_switch_set` reads the pairs through that function, so a writer calling the database directly could have switched the turn pot type split up while its leader was down, or taken the leader down under it. No such write happened: the follower has no switch row (State: OFF).

## The Fix

`20261202223138_the_database_pair_list_carries_the_turn_pot_type_split_pair.sql` replaces `fn_ca_horse_option_pairs()` with all six rows of `PAIRED_OPTION_PARENTS`. The set function is unchanged and picks the sixth pair up on its next call. The install refuses if a live row already breaks the order of the six pairs, and reads back six rows, the new pair, the set function's use of the pairs function and the browser roles' lack of access.

## Proof

- `npx vitest run tests/unit/horseOptionPairsMatchTheDatabase.test.ts` and every migration, manifest and horse-option unit suite: 2,775 passed.
- `tests/unit/aMigrationMovesThePinsOnWhatItChanges.pg.test.ts` and `tests/unit/aMigrationPassesProductionsDdlGuardsBeforeMerge.pg.test.ts` on a local PostgreSQL 16: 18 passed.

## Guard

The pair test now stands on main, so any later pull request that adds a pair to `PAIRED_OPTION_PARENTS` without the matching migration fails its own build. What it cannot see is two such pull requests crossing again, each green against an older main. That is the general merge-race gap named in `docs/ops/engine-cutover-timetable.md` (a merge queue), not a gap in this rule.
