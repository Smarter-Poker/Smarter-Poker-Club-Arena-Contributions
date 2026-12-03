/**
 * LAW: NEW MIGRATIONS PASS BANNED-DASH AND REFERENCING LAW TESTS BEFORE ENTERING HEAVY-QUEUE
 *
 * 2026-12-02: PR #12546 waited ~50 min in heavy-queue and failed CI shard 4 on
 * two fast static migration-corpus checks (em-dashes in SQL comments and
 * max_degraded_run preservation in fn_sp_digest_attention). Running
 * scripts/ci/check-new-migration-law-invariants.mjs pre-push catches these in
 * ~2 seconds locally before queuing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractTouchedFunctions,
  findBannedDashLines,
  findReferencingLawTests,
  parseCliArgs,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';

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
});
