# The Smarter HUD: Operator Rollback Plan (2026-12-05)

This document defines the exact, step-by-step rollback procedures for the Smarter HUD (`playerHud.rollout`) and its optional operator integrity event sink (`playerHud.integrityPublish`).

Every reference below is pinned against the live engine source by `tests/the-hud-rollback-plan-matches-the-code.law.test.ts`.

---

## 1. Soft Turn-Off (No Engine Cutover, ~30 Seconds After Migration Install)

The normal turn-off path requires **no engine cutover, no container restart, and no host `.env` edit**.

- **Runtime setting key:** `playerHud.rollout` (`server/src/engine/runtimeSettings/registry.ts`, read by `server/src/services/playerHud/PlayerHudRollout.ts`).
- **Optional integrity sink key:** `playerHud.integrityPublish` (`server/src/engine/runtimeSettings/registry.ts`, read by `server/src/integrity/PublicCountEventSink.ts`, compiled default `0`).
- **Polling cadence:** the engine's runtime settings store (`server/src/engine/runtimeSettings/store.ts`) polls `fn_ca_engine_runtime_settings_current()` every 30 seconds (`RUNTIME_SETTINGS_POLL_MS = 30_000`).
- **Effect of `playerHud.rollout = 0`:**
  - `POST /hud/table`, `POST /hud/player`, and `POST /hud/me` immediately answer `404 {"error":"Not Found"}` before authentication.
  - Hand recording (`playerHudRecording()`) returns `false` on its first line; zero format or versus profiles are updated and zero HUD usage timers run.
  - Every Horse runtime setting in `ca_engine_runtime_settings_active` remains untouched because the publish merges onto the currently active `settings` JSONB under the publisher advisory lock.

### Exact Soft Turn-Off Migration Body

Reserve a fresh migration version with `node scripts/new-migration.mjs "turn smarter hud rollout off"` (or `bash scripts/reserve-migration-version.sh turn_smarter_hud_rollout_off`) and write:

```sql
BEGIN;

SET LOCAL lock_timeout = '2s';

SELECT pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));

SELECT public.fn_ca_engine_runtime_settings_publish(
  coalesce(
    (SELECT v.settings
       FROM public.ca_engine_runtime_settings_active a
       JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
      WHERE a.singleton),
    '{}'::jsonb
  ) || jsonb_build_object('playerHud.rollout', 0, 'playerHud.integrityPublish', 0),
  'The Smarter HUD: soft turn-off (rollout 0, integrityPublish 0)',
  'migration <reserved-version>'
);

COMMIT;
```

### Verification

1. Within 30 seconds of migration installation, confirm the serving engine logs:
   `[EngineRuntimeSettings] version N accepted`
2. Run the read-only live spectator and gate probe from the repository root:
   `node scripts/ops/verify-hud-spectator-gate.mjs`
   Confirm all three routes (`/hud/table`, `/hud/player`, `/hud/me`) answer `404` and the script exits `0`.

---

## 2. Mandatory Pre-Rollback Ordering Rule (Before Any Engine Rollback Below Key Registration)

### The Trap

`parseRuntimeSettings` in `server/src/engine/runtimeSettings/snapshot.ts` validates **every key** present in the active settings JSON against `RUNTIME_SETTINGS_REGISTRY` (`server/src/engine/runtimeSettings/registry.ts`).

If `ca_engine_runtime_settings_active` points to a version whose JSON contains `playerHud.rollout` or `playerHud.integrityPublish`, and the engine is rolled back to an older image built before those keys were registered:

1. On boot, the older engine rejects the entire published settings version (`[EngineRuntimeSettings] refused version N: unknown setting key ...`).
2. Because it has no prior accepted database version in memory after restart, **the older engine falls back to `COMPILED_RUNTIME_SETTINGS` for ALL settings** - silently resetting every live Horse tuning parameter and game-scope setting to its compiled default.

### Mandatory Ordering Sequence

Before rolling the engine image back below the release that registered `playerHud.rollout` or `playerHud.integrityPublish`, **always withdraw those keys from the active settings version first**:

1. **Step 1 - Withdraw the HUD keys while the current engine is still serving** (removing a key returns that key to its compiled default `0` while preserving every Horse setting verbatim):

```sql
BEGIN;

SET LOCAL lock_timeout = '2s';

SELECT pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));

SELECT public.fn_ca_engine_runtime_settings_publish(
  coalesce(
    (SELECT v.settings
       FROM public.ca_engine_runtime_settings_active a
       JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
      WHERE a.singleton),
    '{}'::jsonb
  ) - 'playerHud.rollout' - 'playerHud.integrityPublish',
  'Withdraw playerHud runtime setting keys before engine rollback',
  'migration <reserved-version>'
);

COMMIT;
```

2. **Step 2 - Confirm acceptance before image swap:** wait up to 30 seconds and verify that the serving engine logs `[EngineRuntimeSettings] version N accepted` for the key-withdrawn version, and that `SELECT (v.settings ? 'playerHud.rollout') OR (v.settings ? 'playerHud.integrityPublish') FROM public.ca_engine_runtime_settings_active a JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version WHERE a.singleton;` evaluates to `false`.
3. **Step 3 - Execute the certified engine rollback** through the normal protected release route (`docs/ENGINE-RELEASE-RUNBOOK.md`). Because the active settings JSON now contains only keys known to the older image, the older engine accepts version `N` on boot and preserves every Horse setting.

Never roll the engine image back first and clean up the settings table afterward.

---

## 3. Emergency Host Hard-Off (`PLAYER_VIP_HUD=off`)

As a last-resort host override (`server/src/services/playerHud/PlayerHudRollout.ts`, constants `PLAYER_HUD_OPTION_ENV = 'PLAYER_VIP_HUD'` and `PLAYER_HUD_ENV_HARD_OFF = 'off'`):

- Setting `PLAYER_VIP_HUD=off` in the engine environment forces `playerHudRollout()` to return `0` regardless of what is published in `ca_engine_runtime_settings_active`.
- Any other value of `PLAYER_VIP_HUD` (including `on` or unset) turns nothing on; only the exact string `off` acts as a hard override.
- Per `docs/ENGINE-RELEASE-RUNBOOK.md`, agents never hand-edit `/opt/club-arena/server/.env` on the production host; this override exists strictly for human operator emergency use when database migration installation is unavailable.
