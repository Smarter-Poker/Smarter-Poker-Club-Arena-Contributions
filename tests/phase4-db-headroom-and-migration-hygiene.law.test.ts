/**
 * PHASE 4 DB HEADROOM BLOAT / IDLE-IN-TXN / UNUSED-INDEX & MIGRATION HYGIENE LAW (2026-12-07)
 *
 * Ensures:
 *  1. Migration 20261207164125 passes transaction, cost, probe, zero-new-cron,
 *     bounded-delete, banned-dash, naming, live-proof, operator auth/redaction,
 *     and anon-revoke laws.
 *  2. public.fn_ops_db_headroom_scorecard(uuid) preserves all Phase 3 keys and
 *     adds Phase 4 idle-in-txn, lock waits, database size, non-PK/non-unique
 *     unused large index telemetry, and dead_pct / last_autovacuum without
 *     redacted JSONB keys or forbidden terms.
 *  3. Forward-looking Migration Hygiene Law (strictly scoped to migrations with
 *     timestamp >= 20261207164125) enforces clean naming, single-transaction
 *     shape, zero banned dashes, -- @live-proof:, SET LOCAL lock_timeout when
 *     DDL runs inside BEGIN;...COMMIT;, and zero non-concurrent CREATE INDEX
 *     on existing tables inside BEGIN;...COMMIT;.
 *  4. PlatformHeadroomCard in AdminDashboardPage wires the Phase 4 fields
 *     cleanly below CashFloorOpsCard with zero forbidden terms or :hover.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';
import { findUnboundedCronDeleteViolations } from '../scripts/ci/check-cron-deletes-are-bounded.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = resolve(ROOT, 'supabase/migrations');
const HYGIENE_CUTOFF = '20261207164125';
/**
 * Reviewed before this law reached main (#12867) and merged beside it. Each names
 * only the line it lacks; every other rule still applies to it. Each creates a
 * function, which check-migrations-are-live.mjs proves by name. Nothing else
 * joins this list: a new migration carries both lines.
 */
const WRITTEN_BEFORE_THE_LAW: Record<string, Array<'live-proof' | 'lock_timeout'>> = {
  '20261207170249_the_daily_digest_carries_a_cost_watch.sql': ['live-proof'],
  '20261207175402_horse_option_trial_admission_accepts_side_scoped_declared_ch.sql': ['live-proof'],
  '20261207180824_every_club_join_reads_the_recorded_referral_first.sql': [
    'live-proof',
    'lock_timeout',
  ],
};
const MIGRATION_NAME = '20261207164125_phase4_db_headroom_bloat_idle_txn_and_unused_indexes.sql';
const MIGRATION_PATH = resolve(MIGRATIONS_DIR, MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

function stripSqlComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

function extractTransactionBody(text: string): string {
  const beginMatch = /^\s*BEGIN\s*;/im.exec(text);
  const commitMatch = /\bCOMMIT\s*;\s*$/im.exec(text.trim());
  if (!beginMatch || !commitMatch) return text;
  const start = beginMatch.index + beginMatch[0].length;
  const end = text.lastIndexOf(commitMatch[0]);
  return end > start ? text.slice(start, end) : text.slice(start);
}

/** A definition compared as text builds nothing. Text handed to EXECUTE or format() can. */
function blankComparedLiterals(text: string): string {
  return text.replace(
    /(\bEXECUTE\s+|\bformat\s*\(\s*)?'(?:[^']|'')*'/gi,
    (literal, runs: string | undefined) => (runs ? literal : "''")
  );
}

function findNonConcurrentExistingTableIndexes(txnBody: string): string[] {
  const cleaned = blankComparedLiterals(stripSqlComments(txnBody));
  const createdTables = new Set<string>();
  for (const m of cleaned.matchAll(
    /\bCREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?[a-z_][a-z0-9_]*"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?)/gi
  )) {
    createdTables.add(m[1].toLowerCase());
  }
  const violations: string[] = [];
  const idxRe =
    /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?[a-z_][a-z0-9_]*"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?\s+)?ON\s+(?:ONLY\s+)?(?:(?:"?[a-z_][a-z0-9_]*"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?)/gi;
  for (const m of cleaned.matchAll(idxRe)) {
    const idxName = m[1] ?? '<unnamed>';
    const tableName = (m[2] ?? '').toLowerCase();
    if (!createdTables.has(tableName)) {
      violations.push(`${idxName} ON ${tableName}`);
    }
  }
  return violations;
}

describe('Phase 4 DB headroom upgrade and forward Migration Hygiene Law', () => {
  it('obeys transaction, cost, probe, cron, bounded-delete, dash, naming, and live-proof laws', () => {
    expect(namingProblems(MIGRATION_NAME)).toEqual([]);
    expect(migrationTransactionShape(MIGRATION_NAME, sql).ok).toBe(true);
    expect(migrationCostRisks(MIGRATION_NAME, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(scheduledJobs(sql).added).toEqual([]);
    expect(findUnboundedCronDeleteViolations(sql, MIGRATION_NAME)).toEqual([]);
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
  });

  it('upgrades fn_ops_db_headroom_scorecard with Phase 4 telemetry while preserving auth, redaction, and Law 10.5', () => {
    expect(sql).toContain('IF NOT public.fn_lightning_operator_may(p_club_id) THEN');
    expect(sql).toContain('RETURN public.fn_lightning_operator_redact(');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;'
    );

    const fnStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ops_db_headroom_scorecard');
    const fnEnd = sql.indexOf('END $fn$;', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = sql.slice(fnStart, fnEnd);

    expect(fnBody.toLowerCase()).not.toContain('horse');

    for (const requiredKey of [
      'ready_for_2xl_connections',
      'active_connections',
      'idle_connections',
      'idle_in_transaction_connections',
      'longest_idle_in_txn_sec',
      'longest_active_query_sec',
      'waiting_on_locks_count',
      'total_connections',
      'max_connections',
      'cache_hit_pct',
      'cron_run_details_est_rows',
      'cron_run_details_bytes',
      'unused_large_indexes_count',
      'unused_large_indexes_bytes',
      'database_size_bytes',
      'bloat_and_txn_healthy',
      'top_dead_tuple_tables',
      'dead_pct',
      'last_autovacuum',
      'unused_large_indexes',
      'index_name',
      'index_bytes',
    ]) {
      expect(fnBody).toContain(`'${requiredKey}'`);
    }

    expect(fnBody).toContain('NOT ix.indisprimary');
    expect(fnBody).toContain('NOT ix.indisunique');

    const keyMatches = [...fnBody.matchAll(/'([a-z0-9_]+)'\s*,/g)].map((m) => m[1]);
    for (const key of keyMatches) {
      expect(key).not.toMatch(/(card|hole|deck|seed|shuffle)/i);
    }
  });

  it('enforces forward Migration Hygiene Law on all migrations with timestamp >= 20261207164125', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .filter((f) => {
        const m = /^(\d{14})_/.exec(f);
        return m !== null && m[1] >= HYGIENE_CUTOFF;
      })
      .sort();

    expect(files).toContain(MIGRATION_NAME);

    for (const file of files) {
      const content = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8');
      expect(namingProblems(file), `${file}: namingProblems`).toEqual([]);
      expect(migrationTransactionShape(file, content).ok, `${file}: transaction shape`).toBe(true);
      expect(findBannedDashLines(content), `${file}: banned dashes`).toEqual([]);
      const lacks = WRITTEN_BEFORE_THE_LAW[file] ?? [];
      if (!lacks.includes('live-proof'))
        expect(content, `${file}: -- @live-proof:`).toMatch(/^-- @live-proof: .+/m);

      const txnBody = extractTransactionBody(content);
      const cleanedBody = stripSqlComments(txnBody);
      const hasDdl = /\b(?:CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|COMMENT\s+ON)\b/i.test(
        cleanedBody
      );
      // A daily-window file is sent with WINDOW_LOCK_TIMEOUT_MS set by its installer
      // (scripts/ci/maintenance-window-migrations.mjs).
      const installerSetsIt = /^-- @install-window: daily-maintenance\s*$/m.test(content);
      if (hasDdl && !installerSetsIt && !lacks.includes('lock_timeout')) {
        expect(cleanedBody, `${file}: SET LOCAL lock_timeout`).toMatch(
          /\bSET\s+LOCAL\s+lock_timeout\b/i
        );
      }

      const badIndexes = findNonConcurrentExistingTableIndexes(txnBody);
      expect(badIndexes, `${file}: non-concurrent CREATE INDEX on existing table`).toEqual([]);
    }
  });

  it('reads an index build, dynamic or not, and not a definition compared as text', () => {
    const found = findNonConcurrentExistingTableIndexes;
    expect(found('CREATE INDEX a ON public.t (x);')).toEqual(['a ON t']);
    expect(found("DO $$ BEGIN EXECUTE 'CREATE INDEX a ON public.t (x)'; END $$;")).toEqual([
      'a ON t',
    ]);
    expect(found("EXECUTE format('CREATE INDEX a ON public.t (%I)', c);")).toEqual(['a ON t']);
    expect(
      found("IF pg_get_indexdef(i) <> 'CREATE INDEX a ON public.t (x) WHERE (k = ''b'')' THEN")
    ).toEqual([]);
  });

  it('wires Phase 4 headroom telemetry in PlatformHeadroomCard without forbidden terms or :hover', () => {
    const adminSrc = readFileSync(resolve(ROOT, 'src/pages/AdminDashboardPage.tsx'), 'utf8');
    const cashCardRender = adminSrc.indexOf('<CashFloorOpsCard clubId={clubId} />');
    const headroomRender = adminSrc.indexOf('<PlatformHeadroomCard clubId={clubId} />');
    expect(cashCardRender).toBeGreaterThan(-1);
    expect(headroomRender).toBeGreaterThan(cashCardRender);

    const fnStart = adminSrc.indexOf('function PlatformHeadroomCard');
    const nextSection = adminSrc.indexOf('function SettlementsTab', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(nextSection).toBeGreaterThan(fnStart);
    const fnSource = adminSrc.slice(fnStart, nextSection);

    expect(fnSource).toContain('Platform Database Headroom');
    expect(fnSource).toContain('Idle In Transaction');
    expect(fnSource).toContain('Database Size');
    expect(fnSource).toContain('idle_in_transaction_connections');
    expect(fnSource).toContain('dead_pct');
    expect(fnSource).toContain('unused_large_indexes');
    expect(fnSource).toContain('unused_large_indexes_bytes');
    expect(fnSource).toContain('database_size_bytes');
    expect(fnSource.toLowerCase()).not.toContain('horse');
    expect(fnSource).not.toMatch(/[\u2013\u2014]/);
    expect(fnSource).not.toContain(':hover');
  });
});
