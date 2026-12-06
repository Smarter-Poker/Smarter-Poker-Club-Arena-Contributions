/**
 * LAW: THE SMARTER HUD ROLLBACK PLAN MATCHES THE CODE (2026-12-05, lane HUD-OPS).
 *
 * An operator rollback runbook whose setting keys, publisher SQL, advisory lock, log witness or
 * environment override drifted from the engine code would fail at the exact moment an operator
 * needs it, or silently reset Horse runtime settings during an image rollback.
 *
 * This law pins `docs/player-hud/ROLLBACK.md` (and its link from `docs/player-hud/OWNER-VERIFICATION.md`)
 * directly against:
 *   - `server/src/engine/runtimeSettings/registry.ts` (every `playerHud.*` key registered in the engine)
 *   - `server/src/engine/runtimeSettings/store.ts` (the acceptance log witness)
 *   - `server/src/services/playerHud/PlayerHudRollout.ts` (`PLAYER_HUD_OPTION_ENV` + `PLAYER_HUD_ENV_HARD_OFF`)
 *   - `supabase/migrations/20261119211354_engine_settings_change_at_the_next_hand_without_a_cutover.sql`
 *     (`fn_ca_engine_runtime_settings_publish`, `ca_engine_runtime_settings_active`, advisory lock string)
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('LAW: docs/player-hud/ROLLBACK.md matches the live engine and database contracts', () => {
  const rollbackDoc = read('docs/player-hud/ROLLBACK.md');
  const ownerVerificationDoc = read('docs/player-hud/OWNER-VERIFICATION.md');
  const registrySrc = read('server/src/engine/runtimeSettings/registry.ts');
  const storeSrc = read('server/src/engine/runtimeSettings/store.ts');
  const rolloutSrc = read('server/src/services/playerHud/PlayerHudRollout.ts');
  const settingsMigration = read(
    'supabase/migrations/20261119211354_engine_settings_change_at_the_next_hand_without_a_cutover.sql'
  );

  it('is linked from docs/player-hud/OWNER-VERIFICATION.md and every cited repo path exists', () => {
    expect(ownerVerificationDoc).toContain('ROLLBACK.md');
    const citedPaths = [
      'server/src/engine/runtimeSettings/registry.ts',
      'server/src/engine/runtimeSettings/store.ts',
      'server/src/engine/runtimeSettings/snapshot.ts',
      'server/src/services/playerHud/PlayerHudRollout.ts',
      'server/src/integrity/PublicCountEventSink.ts',
      'scripts/ops/verify-hud-spectator-gate.mjs',
      'docs/ENGINE-RELEASE-RUNBOOK.md',
    ];
    for (const p of citedPaths) {
      expect(rollbackDoc, `ROLLBACK.md must cite ${p}`).toContain(p);
      expect(existsSync(join(ROOT, p)), `${p} must exist in the tree`).toBe(true);
    }
  });

  it('names every registered playerHud.* runtime setting key and withdraws every one before an image rollback', () => {
    const hudKeys = [...registrySrc.matchAll(/key:\s*'(playerHud\.[A-Za-z0-9]+)'/g)].map(
      (m) => m[1]
    );
    expect(hudKeys.length).toBeGreaterThanOrEqual(2);
    expect(hudKeys).toContain('playerHud.rollout');
    expect(hudKeys).toContain('playerHud.integrityPublish');

    for (const key of hudKeys) {
      expect(rollbackDoc, `ROLLBACK.md must document ${key}`).toContain(key);
      expect(
        rollbackDoc,
        `ROLLBACK.md pre-rollback withdrawal SQL must remove '${key}' so older engines do not reject the version`
      ).toContain(`- '${key}'`);
    }
  });

  it('cites the exact runtime settings publisher function, active table, advisory lock, and acceptance log witness', () => {
    expect(settingsMigration).toContain(
      "pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'))"
    );
    expect(settingsMigration).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_engine_runtime_settings_publish('
    );
    expect(settingsMigration).toContain(
      'CREATE TABLE IF NOT EXISTS public.ca_engine_runtime_settings_active ('
    );

    expect(rollbackDoc).toContain(
      "pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'))"
    );
    expect(rollbackDoc).toContain('public.fn_ca_engine_runtime_settings_publish(');
    expect(rollbackDoc).toContain('public.ca_engine_runtime_settings_active');
    expect(rollbackDoc).toContain('public.ca_engine_runtime_settings_versions');
    expect(rollbackDoc).toContain("'playerHud.rollout', 0");

    // Store log witness: `[EngineRuntimeSettings] version ${active.version} accepted`
    expect(storeSrc).toContain('[EngineRuntimeSettings] version ${active.version} accepted');
    expect(rollbackDoc).toContain('[EngineRuntimeSettings] version N accepted');
  });

  it('cites the exact emergency host environment hard-off from PlayerHudRollout.ts', () => {
    const envName = /PLAYER_HUD_OPTION_ENV\s*=\s*'([^']+)'/.exec(rolloutSrc)?.[1];
    const hardOffValue = /PLAYER_HUD_ENV_HARD_OFF\s*=\s*'([^']+)'/.exec(rolloutSrc)?.[1];
    expect(envName).toBe('PLAYER_VIP_HUD');
    expect(hardOffValue).toBe('off');

    expect(rollbackDoc).toContain('PLAYER_HUD_OPTION_ENV');
    expect(rollbackDoc).toContain('PLAYER_HUD_ENV_HARD_OFF');
    expect(rollbackDoc).toContain(`${envName}=${hardOffValue}`);
  });
});
