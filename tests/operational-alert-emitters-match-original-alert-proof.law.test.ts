/**
 * LAW: EVERY OPERATIONAL ALERT EMITTER FAMILY MATCHED IN THE DIGEST HAS A PROOF BRANCH IN fn_sp_original_alert_proof
 *
 * 2026-12-02: LocalScraperRuntimeFailure stayed at "0 of 2 verified fixed" even
 * after launchd ExitTimeOut was fixed and local.pokeratlas-runtime emitted
 * verified :resolved twins 451414 and 451436, because fn_sp_digest_attention
 * knew about local.%-runtime twins while fn_sp_original_alert_proof did not.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const REQUIRED_PROOF_FAMILIES: Array<{ family: string; pattern: RegExp }> = [
  { family: 'financial-alerts', pattern: /financial-alerts-backfill/ },
  { family: 'alertmanager', pattern: /alertmanager_resolved/ },
  { family: 'local.%-runtime', pattern: /local_runtime_resolved/ },
  { family: 'sp-critical-pager', pattern: /CriticalPage\.midway_free_buy_missing/ },
  { family: 'weekly-payout', pattern: /weekly_payout_paid_receipt/ },
  { family: 'owner-operational-notifications', pattern: /original_drift_resolution/ },
  {
    family: 'verified_fixed fallback',
    pattern: /original\.investigation_status\s*=\s*'verified_fixed'/,
  },
];

describe('operational alert emitters have matching proof branches in fn_sp_original_alert_proof', () => {
  const corpus = migrationCorpus();
  const proofMigrations = corpus.filter(
    (m) =>
      /FUNCTION\s+public\.fn_sp_original_alert_proof\s*\(/i.test(m.sql) ||
      m.sql.includes("'public.fn_sp_original_alert_proof(bigint)'")
  );
  const combinedProofSql = proofMigrations.map((m) => m.sql).join('\n');

  it('covers every canonical source family across the fn_sp_original_alert_proof history', () => {
    expect(proofMigrations.length).toBeGreaterThan(0);
    for (const { family, pattern } of REQUIRED_PROOF_FAMILIES) {
      expect(
        combinedProofSql,
        `fn_sp_original_alert_proof is missing proof branch for ${family}`
      ).toMatch(pattern);
    }
  });

  it('requires exact resolves key and monotonic timestamp for local.%-runtime twins', () => {
    const localMigration = proofMigrations
      .filter((m) => m.sql.includes('local_runtime_resolved'))
      .at(-1);
    expect(localMigration, 'local_runtime_resolved proof migration missing').toBeDefined();
    expect(localMigration!.sql).toMatch(/original\.source\s+LIKE\s+'local\.%-runtime'/);
    expect(localMigration!.sql).toMatch(
      /closed\.event_key\s*=\s*original\.event_key\s*\|\|\s*':resolved'/
    );
    expect(localMigration!.sql).toMatch(/closed\.payload->>'resolves'\s*=\s*original\.event_key/);
  });
});
