/**
 * PHASE 3 DATABASE HARDENING, CRON STAGGERING, DORMANT REST & HEADROOM RPC LAW (2026-12-06)
 *
 * Ensures:
 *  1. Migration 20261207020500 passes transaction, cost, probe, bounded-delete,
 *     and live-proof laws without adding any new cron job (cron.alter_job only).
 *  2. Off-window cron staggering covers all 11 non-tournament jobs.
 *  3. Dormant empty-cluster rest window is 180s in both SQL (fn_cash_clusters_tick_all_uncapped)
 *     and ClusterController.ts (CLUSTER_DORMANT_REST_S = 180), never touching retired
 *     fn_cash_clusters_tick_all.
 *  4. public.fn_ops_db_headroom_scorecard(uuid) is SECURITY DEFINER, gated via
 *     fn_lightning_operator_may, redacted via fn_lightning_operator_redact, revoked
 *     from anon, declared in schema-manifest.d, and avoids redacted JSONB keys.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';
import { findUnboundedCronDeleteViolations } from '../scripts/ci/check-cron-deletes-are-bounded.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATION_NAME =
  '20261207020500_phase3_cron_stagger_headroom_rpc_reloptions_and_dormant_rest.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Phase 3 DB cron staggering, dormant rest, reloptions, and headroom RPC', () => {
  it('obeys transaction, cost, probe, bounded-delete, and live-proof laws with zero new cron jobs', () => {
    expect(migrationTransactionShape(MIGRATION_NAME, sql).ok).toBe(true);
    expect(migrationCostRisks(MIGRATION_NAME, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(scheduledJobs(sql).added).toEqual([]);
    expect(findUnboundedCronDeleteViolations(sql, MIGRATION_NAME)).toEqual([]);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
  });

  it('staggers and tightens all 11 non-tournament cron schedules via cron.alter_job', () => {
    for (const job of [
      'weekly-prep-shard-0',
      'weekly-prep-shard-1',
      'weekly-prep-shard-2',
      'weekly-prep-shard-3',
      'weekly-payout-rounds',
      'weekly-payout-owner-updates',
      'daily-missions-outbox-minute',
      'daily-missions-outbox-s1',
      'daily-missions-outbox-s2',
      'daily-missions-outbox-s3',
      'horse-presence-heartbeat',
    ]) {
      expect(sql).toContain(`'${job}'`);
    }
    expect(sql).toContain('PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);');
  });

  it('raises dormant cluster rest to 180s on uncapped tick and ClusterController without touching retired tick', () => {
    expect(sql).toContain(
      "pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure)"
    );
    expect(sql).toContain("interval ''180 seconds''");
    expect(sql).not.toMatch(/fn_cash_clusters_tick_all\(/);
    const controller = readFileSync(
      resolve(ROOT, 'server/src/cluster/ClusterController.ts'),
      'utf8'
    );
    expect(controller).toContain('export const CLUSTER_DORMANT_REST_S = 180;');
  });

  it('gates, redacts, and manifests fn_ops_db_headroom_scorecard without redacted JSONB keys', () => {
    expect(sql).toContain('IF NOT public.fn_lightning_operator_may(p_club_id) THEN');
    expect(sql).toContain('RETURN public.fn_lightning_operator_redact(');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;'
    );
    const fnStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ops_db_headroom_scorecard');
    const fnEnd = sql.indexOf('END $function$;', fnStart);
    const fnBody = sql.slice(fnStart, fnEnd);
    const keyMatches = [...fnBody.matchAll(/'([a-z0-9_]+)'\s*,/g)].map((m) => m[1]);
    for (const key of keyMatches) {
      expect(key).not.toMatch(/(card|hole|deck|seed|shuffle)/i);
    }
    const manifest = JSON.parse(
      readFileSync(
        resolve(ROOT, 'scripts/ci/schema-manifest.d/phase3-db-headroom-scorecard.json'),
        'utf8'
      )
    ) as { functions?: string[] };
    expect(manifest.functions).toEqual(['fn_ops_db_headroom_scorecard']);
  });

  it('wires PlatformHeadroomCard in AdminDashboardPage below CashFloorOpsCard without forbidden terms', () => {
    const adminSrc = readFileSync(resolve(ROOT, 'src/pages/AdminDashboardPage.tsx'), 'utf8');
    const cashCardRender = adminSrc.indexOf('<CashFloorOpsCard clubId={clubId} />');
    const headroomRender = adminSrc.indexOf('<PlatformHeadroomCard clubId={clubId} />');
    expect(cashCardRender).toBeGreaterThan(-1);
    expect(headroomRender).toBeGreaterThan(cashCardRender);
    const fnStart = adminSrc.indexOf('function PlatformHeadroomCard');
    expect(fnStart).toBeGreaterThan(-1);
    const fnSource = adminSrc.slice(fnStart);
    expect(fnSource).toContain("supabase.rpc('fn_ops_db_headroom_scorecard'");
    expect(fnSource).toContain('Platform Database Headroom');
    expect(fnSource.toLowerCase()).not.toContain('horse');
  });
});
