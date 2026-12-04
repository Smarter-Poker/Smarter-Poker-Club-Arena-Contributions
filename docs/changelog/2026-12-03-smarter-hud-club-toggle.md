# Smarter HUD: the club's per-table off switch (lanes CLUB-TOGGLE and CLUB-SWITCH, 2026-12-03)

Nothing here is applied, merged, published or deployed. The migration is a draft inside the unapplied
`supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql`; it has not run on any PostgreSQL.

## Why the first approach was dropped

Lane CLUB-TOGGLE found that the engine's switch (`hudOff: true` in `tables.settings` / `tournaments.settings`) could
not be set from the app without changing table creation: `fn_cash_game_create_impl_20260905` drops unknown option
keys, `fn_cash_cluster_open_table` never writes `settings`, and `fn_cash_apply_ruleset` never projects it. A one-off
UPDATE of the first table would miss every table the cluster opens later. Owner decision, December 3, 2026: do not
touch `fn_cash_game_create*`, `fn_cash_cluster_open_table`, `fn_cash_apply_ruleset` or any table-creation path;
give the switch its own storage. Lane CLUB-SWITCH built that.

## The switch, on its own table

`public.player_hud_table_switches (game_key uuid primary key, hud_off boolean not null, set_by uuid, set_at
timestamptz)`, in the draft migration's one transaction. Row level security on, no policy, every privilege revoked
from PUBLIC, anon, authenticated (SELECT granted to service_role only). No foreign key to any table.

**The key.** A table opened by a cash game's cluster carries `tables.cluster_id`, which is `cash_games.id`
(`fn_cash_cluster_open_table` inserts `cluster_id = p_game_id`). So:

- a cluster table is governed by its game: key = the cash game id. One row covers every table the game opens, now or
  later, and no `tables` row is written;
- a Lightning room is governed by its cluster's game the same way (`LightningHandHost.clusterId`, confirmed as
  `cash_games.id` by `lightningClusterMode`). Before this lane a Lightning room was governed by no switch;
- any other table (a tournament table, a hand-run table with no cluster) by its table id.

No row means allowed. There is no tournament-wide switch any more (there is no `tournaments.settings` column in
production; a tournament table can be switched by its table id through the function, but no screen offers it).

**Functions.**

| Function                                                        | Who           | What                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fn_player_hud_set_table_switch(p_key uuid, p_hud_off boolean)` | authenticated | resolves `p_key` (a cash game id, or a table id whose cluster game wins), checks the caller, upserts the row. Answers `{ok, key, hud_off}` or `{ok false, reason}`: `not_signed_in`, `invalid_request`, `game_not_found`, `not_authorized` |
| `fn_player_hud_get_table_switch(p_key uuid)`                    | authenticated | same resolution and check; answers `{ok, key, hud_off}` (false with no row)                                                                                                                                                                |
| `fn_player_hud_table_switch_read(p_key uuid)`                   | service_role  | the engine's read: true, false, or NULL (no row)                                                                                                                                                                                           |

All three SECURITY DEFINER with `search_path = pg_catalog, public`. The two reads of `cash_games` and `tables` are one
row by primary key, without a lock.

**Authority helper: `public.fn_can_create_games(club_id, user_id)`** (latest definition
`supabase/migrations/20261002152925_club_retirement_safe_unwind.sql`). It is the check of the game's own create door
(`fn_cash_game_create`) and edit door (`fn_update_managed_game`): an active club, and the caller is the club's
owner, co-owner or admin (`fn_club_is_staff`), or, where a union manages the club, the union's owner or an admin.
No new rule was written. (`fn_update_table_bomb_settings` spells an owner/co_owner/admin list inline; it was not
used because it ignores union management, which the create door applies.)

**Probes** (house style, `-- @probe-for:` DO blocks ending in `probe-unwind`): set refuses with no caller; as the
owner of a club holding one of the first 20 cash games, refuses an unknown id, then either writes (reads back off,
then on through the engine read) or answers `not_authorized`; get refuses with no caller and an unknown id; the
engine read answers NULL for NULL and an unknown key.

**Guards run on the file** (imported from `scripts/ci/`): `migrationCostRisks`, `unboundedInstallTimeFunctionCalls`,
`overBudgetCalls`, `overBudgetRelationReads`, `wallClockLatencyGates`, `wideLiveTableScans`,
`overBudgetStatementTimeouts`, `correlatedHotTableSubqueries`, `operationalAlertTriggerDoubleIngest`,
`missingProbes`, `installerClaimRisks`: every list empty; `migrationTransactionShape`: ok. Schema manifest fragment
`scripts/ci/schema-manifest.d/player-hud-format-and-versus-profiles.json` lists the new table and three functions.

## Engine

- `server/src/services/playerHud/PlayerHudTableSwitch.ts`: reads `fn_player_hud_table_switch_read` by the record's
  `hudSwitchKey` instead of the two `settings` columns. Same cache and failure rules (one read in flight per key,
  fresh 60 s, stale served while refreshing, last good answer 5 minutes through failures, fail closed with none,
  5 s between retries, 4,096 keys), same refusal `HUD Is Off At This Table` (403) and 503 when it cannot tell. A key
  that is not a uuid is never sent; a database without the function (`PGRST202`) reads as allowed. Header rewritten.
- `server/src/services/playerHud/PlayerHudTable.ts`: the record's `tableSettingsId` and `tournamentId` are replaced
  by `hudSwitchKey`.
- `server/src/engine/ServerTableEngineBase.ts`: `playerHudCashGameId()` (read-only, memory): `tableInfo.cluster_id`
  for a cash table, null for a tournament table or a table with no cluster.
- `server/src/GameServer.ts` `playerHudTable`: `hudSwitchKey = engine.playerHudCashGameId() ?? tableId`; a Lightning
  room `host.clusterId`.
- Tests: `PlayerHudTableSwitch.test.ts` rewritten (6 tests, including the engine key on a stand-in `this`);
  `thePlayerHudReadsNoCards.law.test.ts` (the switch's only database call is the one read function by key; no
  `from`/`select`/write) and its `docs/laws.d` line; `PlayerHudFormatVersus.law.test.ts` (three tables, ten
  functions, the club functions granted to authenticated only and gated by `fn_can_create_games` before the
  write); `thePlayerHudIsForSeatedPlayersOnly.law.test.ts` (record field).

## Client

- `src/services/PlayerHudTableSwitchService.ts` (new): `setPlayerHudTableSwitch(key, hudOff)` and
  `getPlayerHudTableSwitch(key)`, never throw, every refusal in Title Case words.
- `src/components/cash/CashGameCreateFlow.tsx`: toggle "Allow Smarter HUD At This Table" (the same `Toggle` as Ban
  Chat, default on). Left on, nothing is sent. Turned off, after `fn_cash_game_create` answers, the switch is set for
  the created `game_id` (the same pattern as the kill-pot door); a refusal toasts
  `Game Created With The HUD Allowed: <reason>` and the create continues. `fn_cash_game_create` never sees it.
- `src/pages/GameManagementPage.tsx`: Edit Table (the club's existing editor for a running or waiting table) gets
  `PlayerHudSwitchField`: Allowed / Off chrome keys (`arena-switch arena-ops-keys`, the dialog's own keys), read on
  open through the get function by the table id (the database answers it for the table's cash game), saved the
  moment a key is pressed and separate from Save Changes; the answer is said inside the dialog (status, or an alert
  on refusal).
- `src/types/club.types.ts`: the unused `hudOff` key is removed from `TableSettings` (nothing read it).
- `docs/player-hud/OWNER-VERIFICATION.md` 8b: where the switch now is.
- Test: `tests/unit/playerHudClubTableSwitch.test.tsx` (6 tests).

## Not done, and why

- No screen offers the switch for a tournament table or a whole tournament (the owner's order named cash games).
- Never executed against a database; the probes run at install.

## Verification (run in this checkout, 2026-12-03)

- `cd server && NODE_OPTIONS=--max-old-space-size=5200 npx tsc --noEmit`: exit 0.
- Root `NODE_OPTIONS=--max-old-space-size=5200 npx tsc --noEmit`: exit 0.
- `cd server && npx vitest run src/services/playerHud src/handlers/playerHud.test.ts`: 19 files, 410 tests passed.
- `npx vitest run tests/unit/playerHudClubTableSwitch.test.tsx tests/cash-games-are-created-from-a-template.law.test.tsx
tests/unit/gameManagementDialogs.accessibility.test.tsx tests/unit/tableManagementSectionsAreSeparatePages.test.tsx
tests/unit/round2ClubOpsUnionHardening.test.tsx`: 5 files, 82 tests passed.
- Migration scan tests (`tests/law-registry.law.test.ts`, `a-migration-proves-its-functions-before-commit`,
  `a-migration-version-is-reserved-not-guessed`, `unit/migrationVersionUniqueness`,
  `unit/aMigrationFitsTheInstallBudget`, `unit/aMergedMigrationIsInstallable`, `unit/migrationCatalogLiterals`,
  `unit/migrationInstallBudget`): 8 files, 4834 tests passed.
- `tests/every-rpc-the-engine-calls-is-one-the-engine-may-execute.law.test.ts` and
  `tests/the-engine-ships-only-with-its-doors.law.test.ts`: 2 files, 44 tests passed.
- `node scripts/ci/check-ui-text.mjs`: no dollar sign, no em dashes. `node scripts/ci/check-title-case.mjs`: OK.
