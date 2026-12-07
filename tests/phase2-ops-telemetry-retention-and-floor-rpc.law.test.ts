/**
 * PHASE 2 DATABASE HARDENING & OPS TELEMETRY LAW (2026-12-06)
 *
 * Ensures:
 *  1. cron.job_run_details (>= 7 days) and public.ca_horse_fleet_heartbeat (>= 30 days)
 *     keep their owner-only bounded rolling retention pruner and hourly schedule.
 *  2. Hot admission/telemetry tables retain their fillfactor & autovacuum reloptions.
 *  3. public.fn_ops_cash_floor_telemetry(uuid) stays SECURITY DEFINER, gated via
 *     fn_lightning_operator_may, redacted via fn_lightning_operator_redact, and
 *     revoked from anon.
 *  4. AdminDashboardPage.tsx surfaces CashFloorOpsCard without horse terminology.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { PERIODIC_WORK_MARKER, scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';
import { findUnboundedCronDeleteViolations } from '../scripts/ci/check-cron-deletes-are-bounded.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATION_NAME = '20261206200500_ops_telemetry_retention_hot_reloptions_and_floor_rpc.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Phase 2 operational telemetry retention, hot reloptions, and ops floor RPC', () => {
  it('obeys transaction, cost, probe, periodic-work, bounded-delete, and live-proof laws', () => {
    expect(migrationTransactionShape(MIGRATION_NAME, sql).ok).toBe(true);
    expect(migrationCostRisks(MIGRATION_NAME, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(PERIODIC_WORK_MARKER.test(sql)).toBe(true);
    expect(findUnboundedCronDeleteViolations(sql, MIGRATION_NAME)).toEqual([]);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
  });

  it('schedules owner-only bounded telemetry retention at :17 hourly', () => {
    expect(scheduledJobs(sql).added).toEqual(['ca-ops-telemetry-retention']);
    expect(sql).toContain("'17 * * * *'");
    expect(sql).toContain("IF p_cron_keep IS NULL OR p_cron_keep < interval '7 days' THEN");
    expect(sql).toContain("IF p_heartbeat_keep IS NULL OR p_heartbeat_keep < interval '30 days' THEN");
    expect(sql).toContain('LEAST(25000, GREATEST(COALESCE(p_batch, 10000), 1))');
    expect(sql).toContain('pg_try_advisory_xact_lock');
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_ca_prune_operational_telemetry\(interval, interval, integer\)\s+FROM PUBLIC, anon, authenticated, service_role;/
    );
  });

  it('sets hot-table fillfactor and autovacuum insert-threshold reloptions', () => {
    expect(sql).toContain('ALTER TABLE public.cash_hourly_table_starts SET');
    expect(sql).toContain('fillfactor = 70');
    expect(sql).toContain('ALTER TABLE public.ca_horse_fleet_heartbeat SET');
    expect(sql).toContain('ALTER TABLE public.cash_cluster_events SET');
    expect(sql).toContain('autovacuum_vacuum_insert_threshold = 5000');
  });

  it('gates and redacts fn_ops_cash_floor_telemetry for authenticated operators only', () => {
    expect(sql).toContain('IF NOT public.fn_lightning_operator_may(p_club_id) THEN');
    expect(sql).toContain('RETURN public.fn_lightning_operator_redact(');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ops_cash_floor_telemetry(uuid) FROM PUBLIC, anon;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ops_cash_floor_telemetry(uuid) TO authenticated, service_role;'
    );
  });

  it('declares both new functions in schema-manifest.d', () => {
    const manifest = JSON.parse(
      readFileSync(
        resolve(ROOT, 'scripts/ci/schema-manifest.d/ops-telemetry-retention-and-floor-rpc.json'),
        'utf8'
      )
    ) as { functions?: string[] };
    expect(manifest.functions).toEqual([
      'fn_ca_prune_operational_telemetry',
      'fn_ops_cash_floor_telemetry',
    ]);
  });

  it('wires CashFloorOpsCard in AdminDashboardPage without horse terminology', () => {
    const page = readFileSync(resolve(ROOT, 'src/pages/AdminDashboardPage.tsx'), 'utf8');
    const cardStart = page.indexOf('function CashFloorOpsCard');
    expect(cardStart).toBeGreaterThan(-1);
    const cardSource = page.slice(cardStart);
    expect(cardSource).toContain("supabase.rpc('fn_ops_cash_floor_telemetry'");
    expect(cardSource).toContain('Cash Floor &amp; Lightning Operations');
    expect(cardSource.toLowerCase()).not.toContain('horse');
  });
});
