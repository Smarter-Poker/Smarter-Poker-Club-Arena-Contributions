# Smarter HUD Operations: Engine Privacy & Integrity Hardening, Operator Switches, Rollback Plan & Spectator Gate (2026-12-06)

## Summary

Delivers the non-migration engine, integrity, rollback, spectator-gate, and operator-switch hardening package on `feat/hud-ops-switches-rollback-integrity` (paired with the companion SQL migration PR for `20261206004054_player_hud_club_and_tournament_switches.sql`):

1. **Anonymous Table Deanonymization Blocked (`403 HUD Is Off At This Table`):**
   - Adds `anonymous?: boolean` to `PlayerHudTableRecord` (`server/src/services/playerHud/PlayerHudTable.ts`), populated from `ServerTableEngineBase.playerHudIsAnonymous()` (`tableInfo?.is_anonymous === true`) and `LightningHandHost.isAnonymous` (`rules?.is_anonymous === true`) in `GameServer.playerHudTable` (`server/src/GameServer.ts`).
   - Refuses `/hud/table` and `/hud/player` with `403 HUD Is Off At This Table` before entitlement lookup or trial spend whenever `record.anonymous === true` (`server/src/handlers/playerHud.ts` and `server/src/services/playerHud/PlayerHudTableSwitch.ts`).

2. **Operator Switch Surfaces & Tournament Keying (`ClubSettingsPage`, `CreateTournamentModal`, `TableConfigPage`, `GameManagementPage`):**
   - Adds `ServerTableEngineBase.playerHudTournamentId()` and updates `GameServer.playerHudTable` (`hudSwitchKey = engine.playerHudCashGameId() ?? engine.playerHudTournamentId() ?? tableId`).
   - Updates `PlayerHudTableSwitchService.ts` to parse `clubHudOff`, expose `reason`, and present neutral `"You Cannot Change This Smarter HUD Setting"` refusal copy.
   - Wires `"Allow Smarter HUD In This Club"` on `ClubSettingsPage.tsx` (with pending `"..."` / `"Checking Current Setting"` state and backward-compatible `game_not_found` default before SQL install), `"Allow Smarter HUD In This Tournament"` on `CreateTournamentModal.tsx` (including `schedule_only` recurring schedules) and `TableConfigPage.tsx` (`sng` and `mtt` tabs), and `clubHudOff` / `role="alert"` handling on `GameManagementPage.tsx`.

3. **Operator Rollback Plan, Spectator Gate Verifier & Root-Cause Autopsy (`docs/player-hud/`):**
   - Adds `docs/player-hud/ROLLBACK.md` + `tests/the-hud-rollback-plan-matches-the-code.law.test.ts` + `docs/laws.d/the-hud-rollback-plan-matches-the-code.md`.
   - Adds `scripts/ops/verify-hud-spectator-gate.mjs` + `tests/unit/verifyHudSpectatorGate.test.ts`.
   - Adds `docs/player-hud/ROOT-CAUSES-AND-GUARDS.md` cataloging every root cause, manifestation, hard-coded source fix, and regression guard across the Smarter HUD build, Wave 1, and Wave 2.

4. **Default-OFF Integrity Event Sink, Process-Root Binding, Timeout, Cross-Club Isolation & Lightning Feed:**
   - Registers `playerHud.integrityPublish` (`0..1`, compiled default `0` OFF) in `server/src/engine/runtimeSettings/registry.ts`.
   - Wraps `IntegrityFeed.scheduleAsyncAnalyze` and `PublicCountEventSink.resolveInsert` in `bindToProcessRoot` (`dataActorContext.ts`), bounds `anti_cheat_events` inserts to `5,000ms` via `AbortController` + `.abortSignal(...)`, isolates multi-user pair flags to shared hands in `IntegrityFeed.latestContextForUsers`, and wires accepted Lightning hands into `IntegrityFeed` when `INTEGRITY_FEED=on` (`LightningHandBackend.ts`).
