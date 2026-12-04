/**
 * PER-HAND RETENTION NEVER PRUNES MONEY OF RECORD (2026-12-03)
 *
 * Owner order 2026-12-03 ("WE ARE GETTING KILLED WITH SUPABASE BILLING"):
 * give the big per-hand tables a retention rule, done safely. The audit
 * (docs/changelog/2026-12-03-per-hand-table-retention-audit.md) found one
 * derivative table whose rows provably guard nothing once their hand is gone:
 * public.ca_hand_fact_projection_receipts. Every other large table is money of
 * record, a reconcile/proof input, an immutable receipt guarded by a trigger,
 * a lifetime stat, a replay fence, or already pruned.
 *
 * This law pins:
 *   1. The receipt pruner deletes a receipt only when it is older than the
 *      live hand_history_retention_policy.horse_retention_days, its hand has
 *      no hand_atomic_commits row and no hand_projection_outbox row; it is
 *      bounded (cap 5000), steps aside while frozen or while a retention lane
 *      is held, has a dry-run mode, and is owner-only.
 *   2. One cron job, every minute, 3000-row page, short timeouts.
 *   3. The migration's only DELETE target is the receipts table, and no
 *      retention/prune migration from this one on deletes or truncates a
 *      money-of-record, reconcile-input or immutable-receipt table.
 *   4. Transaction, cost, probe, periodic-work and live-proof laws; the
 *      schema manifest fragment; the native proof wired into its workflow.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { PERIODIC_WORK_MARKER, scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const VERSION = '20261203195114';
const MIGRATION_NAME = `${VERSION}_hand_fact_projection_receipts_are_pruned_once_their_hand_s_a.sql`;
const sql = readFileSync(resolve(MIGRATIONS, MIGRATION_NAME), 'utf8');
const FN = 'public.fn_ca_prune_hand_fact_projection_receipts';

/**
 * Never pruned by retention. Money ledgers, settlement and accounting
 * records, union P&L, tournament money, financial alerts, every input of a
 * conservation/reconcile/proof function measured in the 2026-12-03 audit,
 * and every per-hand receipt an immutability trigger refuses to delete.
 */
const NEVER_PRUNED = [
  'chip_ledger',
  'chip_transactions',
  'wallet_transactions',
  'club_wallet_transactions',
  'union_wallet_transactions',
  'financial_alerts',
  'ca_mint_ledger',
  'settlement_idempotency_keys',
  'horse_settlement_key_certificates',
  'union_pnl_inventory_events',
  'union_pnl_inventory_seal_build_rows',
  'union_pnl_cash_outcomes',
  'union_pnl_cash_outcome_link_resolutions',
  'union_pnl_transaction_frames',
  'union_pnl_original_flows',
  'accounting_cash_rake_sources',
  'accounting_cash_accrual_batches',
  'accounting_cash_source_receipts',
  'accounting_cash_bank_receipts',
  'rake_records',
  'rake_attributions',
  'rake_distribution_legs',
  'agent_commissions',
  'rakeback_stats_applied',
  'bbj_contributions',
  'bbj_payouts',
  'tournament_participant_funding_receipts',
  'tournament_obligation_events',
  'tournament_accounting_credit_receipts',
  'tournament_refund_entitlements',
  'tournament_payouts',
  'cash_hand_provenance_receipts',
  'cash_hand_participant_manifests',
  'hand_submissions',
  'hand_submission_disposals',
  'hand_submission_dispositions',
  'accepted_hand_rosters',
  'f06_hand_permits',
  'horse_retained_stats_basis',
  'horse_adaptive_disposal_certificates',
  'horse_adaptive_batch_hand_membership',
  'horse_adaptive_observation_fences',
  'horse_cash_payload_certificates',
  'ca_hand_facts',
  'ca_hand_transfers',
];

function deleteTargets(text: string): string[] {
  const out: string[] = [];
  const re = /\b(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:ONLY\s+)?([a-z_."]+)/gi;
  for (const m of text.matchAll(re)) {
    out.push(m[1].replace(/"/g, '').split('.').pop()!.toLowerCase());
  }
  return out;
}

describe('per-hand retention never prunes money of record', () => {
  it('the receipt pruner deletes only receipts whose hand is gone, past the live window', () => {
    expect(sql).toContain(`CREATE OR REPLACE FUNCTION ${FN}(`);
    expect(sql).toContain('p_batch integer DEFAULT 3000');
    expect(sql).toContain('p_dry_run boolean DEFAULT false');
    expect(sql).toContain('LEAST(GREATEST(COALESCE(p_batch, 3000), 1), 5000)');
    expect(sql).toMatch(/horse_retention_days[\s\S]*FROM public\.hand_history_retention_policy/);
    expect(sql).toContain('v_cutoff := now() - make_interval(days => v_days);');
    // The age bound, the commit and the outbox are re-checked in the DELETE itself.
    const del = sql.slice(sql.indexOf('DELETE FROM public.ca_hand_fact_projection_receipts'));
    expect(del).toMatch(/r\.projected_at < v_cutoff/);
    expect(del).toMatch(
      /NOT EXISTS \(SELECT 1 FROM public\.hand_atomic_commits c\s+WHERE c\.hand_id = r\.hand_id\)/
    );
    expect(del).toMatch(
      /NOT EXISTS \(SELECT 1 FROM public\.hand_projection_outbox o\s+WHERE o\.hand_id = r\.hand_id\)/
    );
    expect(del).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('IF public.fn_platform_frozen() IS DISTINCT FROM false THEN');
    expect(sql).toContain('pg_try_advisory_xact_lock_shared(530090, 2)');
    expect(sql).toContain('pg_try_advisory_xact_lock_shared(530090, 1)');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain("SET statement_timeout TO '20s'");
    expect(sql).toContain("SET lock_timeout TO '1s'");
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_ca_prune_hand_fact_projection_receipts\(integer, boolean\)\s+FROM PUBLIC, anon, authenticated, service_role;/
    );
  });

  it('the cursor table carries no foreign key (CLAUDE.md section 2 rule 7)', () => {
    const create = sql.slice(
      sql.indexOf(
        'CREATE TABLE IF NOT EXISTS smarter_private.hand_fact_projection_receipt_retention_cursor'
      ),
      sql.indexOf('ALTER TABLE smarter_private.hand_fact_projection_receipt_retention_cursor')
    );
    expect(create).not.toMatch(/REFERENCES/i);
  });

  it('schedules exactly one bounded job and its command deletes nothing itself', () => {
    const { added } = scheduledJobs(sql);
    expect(added).toEqual(['ca-hand-fact-projection-receipts-retention']);
    expect(sql).toContain(
      "$cron$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(3000);$cron$"
    );
    expect(sql).not.toMatch(/\$cron\$[\s\S]*DELETE\s+FROM[\s\S]*\$cron\$/i);
  });

  it('the probe runs the dry run only', () => {
    const probe = sql.slice(sql.indexOf(`-- @probe-for: ${FN}`));
    expect(probe).toContain(`PERFORM ${FN}(10, true);`);
  });

  it("the migration's only DELETE target is the receipts table", () => {
    const code = sql.replace(/--[^\n]*/g, '');
    expect([...new Set(deleteTargets(code))]).toEqual(['ca_hand_fact_projection_receipts']);
  });

  it('no retention or prune migration from this one on deletes money of record', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(MIGRATIONS)) {
      const version = file.slice(0, 14);
      if (!/^\d{14}_/.test(file) || version < VERSION) continue;
      if (!/(retention|prune|pruning|purge)/i.test(file)) continue;
      const text = readFileSync(resolve(MIGRATIONS, file), 'utf8').replace(/--[^\n]*/g, '');
      for (const target of deleteTargets(text)) {
        if (NEVER_PRUNED.includes(target)) offenders.push(`${file}: ${target}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('satisfies transaction shape, cost shape, function-probe, periodic-work and live-proof laws', () => {
    expect(migrationTransactionShape(MIGRATION_NAME, sql).ok).toBe(true);
    expect(migrationCostRisks(MIGRATION_NAME, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(PERIODIC_WORK_MARKER.test(sql)).toBe(true);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
    expect(sql).not.toMatch(/^-- @install-window:/m);
  });

  it('declares the pruner in schema-manifest.d and wires its native proof', () => {
    const manifest = JSON.parse(
      readFileSync(
        resolve(ROOT, 'scripts/ci/schema-manifest.d/hand-fact-projection-receipts-retention.json'),
        'utf8'
      )
    ) as { functions?: string[] };
    expect(manifest.functions).toContain('fn_ca_prune_hand_fact_projection_receipts');
    const proof = 'scripts/ci/test-hand-fact-projection-receipts-retention.py';
    expect(existsSync(resolve(ROOT, proof))).toBe(true);
    const workflow = readFileSync(
      resolve(ROOT, '.github/workflows/snapshot-prune-reads-its-age-bound.yml'),
      'utf8'
    );
    expect(workflow).toContain(`supabase/migrations/${MIGRATION_NAME}`);
    expect(workflow).toContain(`python3 ${proof}`);
  });
});
