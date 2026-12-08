/**
 * LAW: NEW MIGRATIONS PASS BANNED-DASH AND REFERENCING LAW TESTS BEFORE ENTERING HEAVY-QUEUE
 *
 * 2026-12-02: PR #12546 waited ~50 min in heavy-queue and failed CI shard 4 on
 * two fast static migration-corpus checks (em-dashes in SQL comments and
 * max_degraded_run preservation in fn_sp_digest_attention). Running
 * scripts/ci/check-new-migration-law-invariants.mjs pre-push catches these in
 * ~2 seconds locally before queuing.
 *
 * 2026-12-08: migration 20261208134440 passed this gate, then failed the
 * required "Client Unit Tests (vitest)" check because its probe called a
 * watcher with now() (tests/unit/aMigrationFitsTheInstallBudget.test.ts via
 * scripts/ci/migration-cost-shape.mjs), and missed its merge window. The gate
 * now runs that same module on every new or modified migration.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractTouchedFunctions,
  findBannedDashLines,
  findReferencingLawTests,
  installBudgetRefusals,
  parseCliArgs,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';

const ROOT = process.cwd();

describe('new migration pre-push law invariant gate', () => {
  it('flags em-dash and en-dash characters unless explicitly marked dash-ok', () => {
    expect(findBannedDashLines('-- plain hyphen - ok\nSELECT 1;')).toEqual([]);
    expect(
      findBannedDashLines('-- bad em-dash \u2014 here\n-- ok \u2014 -- dash-ok: checker')
    ).toEqual([{ line: 1, text: '-- bad em-dash \u2014 here' }]);
    expect(findBannedDashLines('-- bad en-dash \u2013 here')).toEqual([
      { line: 1, text: '-- bad en-dash \u2013 here' },
    ]);
  });

  it('extracts fn_, sp_, trg_, assert_, reliability_, hand_, and CREATE FUNCTION targets and scans nested tests/ directories', () => {
    const fns = extractTouchedFunctions(
      'CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(date,jsonb)\n' +
        'PERFORM smarter_private.reliability_proved_source_resolution(id);\n' +
        'PERFORM public.sp_ca_resolve_settled_financial_alerts_in_pages();\n' +
        'CREATE OR REPLACE FUNCTION smarter_private.custom_audit_helper() RETURNS void'
    );
    expect(fns).toEqual([
      'custom_audit_helper',
      'fn_sp_digest_attention',
      'reliability_proved_source_resolution',
      'sp_ca_resolve_settled_financial_alerts_in_pages',
    ]);
    const tests = findReferencingLawTests(ROOT, ['fn_sp_digest_attention']);
    expect(tests).toContain('tests/the-horse-fleet-measures-its-stuck-horses.law.test.ts');
    // Must also discover nested law tests under tests/law/ or tests/config/
    const nested = findReferencingLawTests(ROOT, ['fn_award_satellite_seat']);
    expect(nested).toContain('tests/law/SatelliteSeatIsBackedByTheSatellitePool.law.test.ts');
  });

  it('parses --base, --no-vitest, and --files flags cleanly', () => {
    expect(parseCliArgs([])).toEqual({ dryRun: false, base: 'origin/main', files: null });
    expect(parseCliArgs(['--base', 'HEAD~1', '--no-vitest'])).toEqual({
      dryRun: true,
      base: 'HEAD~1',
      files: null,
    });
    expect(parseCliArgs(['--files', 'a.sql', 'b.sql', '--no-vitest'])).toEqual({
      dryRun: true,
      base: 'origin/main',
      files: ['a.sql', 'b.sql'],
    });
  });

  it('is wired into .husky/pre-push before CA_HEAVY_PATHS and ca_heavy_slot()', () => {
    const hook = readFileSync(join(ROOT, '.husky/pre-push'), 'utf8');
    const gatePos = hook.indexOf('scripts/ci/check-new-migration-law-invariants.mjs');
    const heavyPathsPos = hook.indexOf('\nCA_HEAVY_PATHS=');
    const slotPos = hook.indexOf('ca_heavy_slot()');
    expect(gatePos).toBeGreaterThan(-1);
    expect(heavyPathsPos).toBeGreaterThan(-1);
    expect(slotPos).toBeGreaterThan(-1);
    expect(gatePos).toBeLessThan(heavyPathsPos);
    expect(gatePos).toBeLessThan(slotPos);
  });

  // The shape 20261208134440 was first pushed with: a probe that runs a watcher
  // over the live production window inside the install transaction.
  const LIVE_CLOCK_PROBE = `BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
CREATE OR REPLACE FUNCTION public.fn_sp_fixture_watch(p_now timestamptz DEFAULT now())
 RETURNS jsonb LANGUAGE plpgsql AS $function$
BEGIN
  RETURN '[]'::jsonb;
END $function$;
-- @probe-for: public.fn_sp_fixture_watch
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_sp_fixture_watch(now());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
`;
  const FIXTURE_CLOCK_PROBE = LIVE_CLOCK_PROBE.replace(
    'public.fn_sp_fixture_watch(now())',
    "public.fn_sp_fixture_watch('1970-01-01 00:00:00+00'::timestamptz)"
  );
  const NAME = '20261208999999_a_fixture_watch_probe.sql';

  it('refuses a probe that calls a watcher with now(), with exactly the reasons CI raises', () => {
    const ci = migrationCostRisks(NAME, LIVE_CLOCK_PROBE);
    expect(ci.length).toBeGreaterThan(0);
    expect(ci.join('\n')).toContain('public.fn_sp_fixture_watch');
    expect(
      installBudgetRefusals([{ file: `supabase/migrations/${NAME}`, sql: LIVE_CLOCK_PROBE }])
    ).toEqual([{ file: `supabase/migrations/${NAME}`, risks: ci }]);
    // A fixture-clock probe passes, and so does a file before the cost cut-over (CI skips it too).
    expect(installBudgetRefusals([{ file: NAME, sql: FIXTURE_CLOCK_PROBE }])).toEqual([]);
    expect(
      installBudgetRefusals([{ file: '20261101000000_old.sql', sql: LIVE_CLOCK_PROBE }])
    ).toEqual([]);
  });

  it("blocks the push end to end: the CLI exits 1 and prints CI's reason; the fixed file passes", () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-gate-'));
    try {
      const file = join(dir, NAME);
      writeFileSync(file, LIVE_CLOCK_PROBE);
      let status = 0;
      let stderr = '';
      try {
        execFileSync(
          process.execPath,
          ['scripts/ci/check-new-migration-law-invariants.mjs', '--no-vitest', '--files', file],
          { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }
        );
      } catch (e) {
        const err = e as { status: number; stderr: string };
        status = err.status;
        stderr = err.stderr;
      }
      expect(status).toBe(1);
      expect(stderr).toContain('does not fit the install budget');
      for (const reason of migrationCostRisks(NAME, LIVE_CLOCK_PROBE))
        expect(stderr).toContain(reason);

      writeFileSync(file, FIXTURE_CLOCK_PROBE);
      const ok = execFileSync(
        process.execPath,
        ['scripts/ci/check-new-migration-law-invariants.mjs', '--no-vitest', '--files', file],
        { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }
      );
      expect(ok).toContain('fit the install budget');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imports the install-budget rule from the module CI uses instead of re-implementing it', () => {
    const gate = readFileSync(
      join(ROOT, 'scripts/ci/check-new-migration-law-invariants.mjs'),
      'utf8'
    );
    expect(gate).toMatch(
      /import \{[^}]*\bmigrationCostRisks\b[^}]*\} from '\.\/migration-cost-shape\.mjs'/
    );
    const ciTest = readFileSync(
      join(ROOT, 'tests/unit/aMigrationFitsTheInstallBudget.test.ts'),
      'utf8'
    );
    expect(ciTest).toContain("from '../../scripts/ci/migration-cost-shape.mjs'");
  });
});
