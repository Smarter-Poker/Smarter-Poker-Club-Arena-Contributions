# tests/the-hud-rollback-plan-matches-the-code.law.test.ts

`docs/player-hud/ROLLBACK.md` cites the exact live Smarter HUD runtime setting keys registered in `server/src/engine/runtimeSettings/registry.ts`, the advisory lock and publisher function `fn_ca_engine_runtime_settings_publish` over `ca_engine_runtime_settings_active`, the pre-rollback key-withdrawal SQL (`- 'playerHud.rollout' - 'playerHud.integrityPublish'`), the acceptance log line `[EngineRuntimeSettings] version N accepted`, and the emergency host hard-off `PLAYER_VIP_HUD=off` in `PlayerHudRollout.ts`.
