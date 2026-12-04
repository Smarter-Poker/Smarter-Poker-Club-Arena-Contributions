/**
 * LAW - WEEKENDS RUN AT MOST 20% MORE CASH TABLES (Dan 2026-12-03):
 * "NO WEEKEND CAN INCREASE BY UP TO 20% FROM WHAT IT CURRENTLY IS AT NOW FOR
 * THE MONDAY - THURSDAY" and "DON'T GO NUTS AND ADD A SHIT TON OF TABLES ON
 * THE WEEKEND". Replaces the 2026-11-29 third-more rule.
 *
 * fn_cash_hourly_table_range (20261204021701) runs Saturday and Sunday at
 * floor(weekday x 1.2) in every hour and enforces that as a CEILING, so no
 * weekend hour can exceed the weekday by more than 20%.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const MIGRATION = read(
  'supabase/migrations/20261204021701_weekends_run_twenty_percent_more_cash_tables.sql'
);
const array = (name: string): number[] => {
  const m = MIGRATION.match(new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};

describe('weekends run at most 20% more cash tables', () => {
  it('keeps the weekday schedule exactly as 20261203194215 set it', () => {
    expect(array('hi')).toEqual([
      5, 4, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6,
    ]);
    expect(array('lo')).toEqual([
      4, 3, 3, 2, 2, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 5,
    ]);
  });

  it('never lets a weekend hour exceed the weekday hour by more than 20%', () => {
    const hi = array('hi');
    const lo = array('lo');
    const whi = array('whi');
    const wlo = array('wlo');
    for (let h = 0; h < 24; h++) {
      expect(whi[h]).toBe(Math.floor((hi[h] * 12) / 10));
      expect(wlo[h]).toBe(Math.floor((lo[h] * 12) / 10));
    }
    expect(whi.reduce((a, b) => a + b, 0)).toBe(125);
  });

  it('enforces 20% as a ceiling, and the old third-more floor is gone', () => {
    expect(MIGRATION).toContain('least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer)');
    expect(MIGRATION).toContain('least(s.raw_min, floor(s.wd_eff_min * 1.2)::integer)');
    expect(MIGRATION).not.toContain('ceil(s.wd_eff_cap * 1.33)');
  });

  it('pins its predecessor and keeps the native proof in CI', () => {
    expect(MIGRATION).toContain("IS DISTINCT FROM '64da147729998e7bf3f9994742c6cd9c'");
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-weekends-run-twenty-percent-more-postgres.py'
    );
  });
});
