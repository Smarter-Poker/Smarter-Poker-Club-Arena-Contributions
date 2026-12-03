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

  it('extracts modified public and smarter_private functions and finds their law tests', () => {
    const fns = extractTouchedFunctions(
      'CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(date,jsonb)\nPERFORM smarter_private.reliability_proved_source_resolution(id);'
    );
    expect(fns).toEqual(['fn_sp_digest_attention', 'reliability_proved_source_resolution']);
    const tests = findReferencingLawTests(ROOT, ['fn_sp_digest_attention']);
    expect(tests).toContain('tests/the-horse-fleet-measures-its-stuck-horses.law.test.ts');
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
