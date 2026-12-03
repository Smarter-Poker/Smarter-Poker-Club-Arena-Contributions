/**
 * LAW - SATURDAY AND SUNDAY RUN A THIRD MORE CASH TABLES (Dan 2026-11-29):
 * "AND THIS IS SUNDAY, ITS A PRIME DAY. SATURDAY AND SUNDAY SHOULD ALWAYS HAVE
 * MORE TABLES THEN WEEK DAYS BE 33%."
 *
 * The hourly cap had one schedule for every day. fn_cash_hourly_table_range
 * (20261129223443) now reads a weekend schedule on the Chicago Saturday and
 * Sunday: every weekday number times 1.33, rounded up. This law refuses a
 * weekend number below that, a weekday number that drifts, and a CI chain
 * without the native proof.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');
const SQL = read(
  '../../../supabase/migrations/20261129223443_weekends_run_a_third_more_cash_tables.sql'
);
const array = (name: string): number[] => {
  const m = SQL.match(new RegExp(`ARRAY\\[([0-9,]+)\\] ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};
const WEEKDAY_LO = [
  18, 15, 15, 12, 7, 5, 5, 7, 9, 10, 12, 13, 15, 15, 15, 15, 15, 18, 22, 25, 30, 30, 30, 25,
];
const WEEKDAY_HI = [
  25, 18, 18, 15, 10, 8, 7, 9, 11, 13, 16, 17, 17, 18, 18, 18, 20, 22, 30, 33, 40, 40, 40, 29,
];

describe('weekends run a third more cash tables', () => {
  it('the 20261129223443 file carries the 2026-11-16 weekday schedule it was written for (superseded 2026-12-03 by 20261203194215, cash tables follow human play)', () => {
    expect(array('lo')).toEqual(WEEKDAY_LO);
    expect(array('hi')).toEqual(WEEKDAY_HI);
  });

  it('gives every weekend hour at least 33% more tables and a 33% higher minimum', () => {
    const wlo = array('wlo');
    const whi = array('whi');
    expect(wlo).toHaveLength(24);
    expect(whi).toHaveLength(24);
    for (let h = 0; h < 24; h++) {
      expect(whi[h]).toBeGreaterThanOrEqual(Math.ceil((WEEKDAY_HI[h] * 133) / 100));
      expect(wlo[h]).toBeGreaterThanOrEqual(Math.ceil((WEEKDAY_LO[h] * 133) / 100));
    }
  });

  it('reads the weekend from the Chicago calendar day', () => {
    expect(SQL).toContain(
      "extract(isodow FROM p_at AT TIME ZONE 'America/Chicago') IN (6, 7) weekend"
    );
  });

  it('the native Postgres proof runs in CI', () => {
    expect(read('../../../scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-weekends-run-a-third-more-tables-postgres.py'
    );
  });
});
