/**
 * LAW - THE WEEKDAY EARLY MORNING RUNS TWO CASH TABLES (2026-12-05, Dan's
 * Supabase cost order, round 2).
 *
 * fn_cash_hourly_table_range (20261205234624) lowers the weekday 05:00-08:59
 * Chicago cap from 3 to 2 horse-only tables. Measured over 30 days, a second
 * simultaneous human cash table appeared in under 5% of those hours' 5-minute
 * buckets; 03:00-04:59 (8.7-11.4%) keep 3. Every other weekday hour is
 * unchanged, weekends stay floor(weekday x 1.2) (Dan 2026-12-03), and humans
 * always get a table on top of the cap.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const MIGRATION = read(
  'supabase/migrations/20261205234624_weekday_early_morning_runs_two_cash_tables.sql'
);
const PREDECESSOR = read(
  'supabase/migrations/20261204021701_weekends_run_twenty_percent_more_cash_tables.sql'
);
const array = (src: string, name: string): number[] => {
  const m = src.match(new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};

// Share of weekday 5-minute buckets with 2+ simultaneous human cash tables,
// Chicago hours 0..23, 2026-11-05 .. 2026-12-05 (production, read-only).
const SECOND_HUMAN_TABLE_PCT = [
  26.9, 17.8, 23.9, 11.4, 8.7, 4.5, 3.0, 0.8, 3.8, 6.4, 9.5, 9.1, 12.9, 11.4, 12.9, 16.3, 15.9,
  23.5, 25.4, 29.2, 37.5, 43.6, 33.0, 36.0,
];
const LOWERED = [5, 6, 7, 8];

describe('the weekday early morning runs two cash tables', () => {
  it('runs 2 tables at 05:00-08:59 and nothing else moves', () => {
    const before = array(PREDECESSOR, 'hi');
    const after = array(MIGRATION, 'hi');
    expect(after).toEqual([5, 4, 4, 3, 3, 2, 2, 2, 2, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6]);
    for (let h = 0; h < 24; h++) {
      expect(after[h]).toBe(LOWERED.includes(h) ? 2 : before[h]);
    }
    expect(after.reduce((a, b) => a + b, 0)).toBe(108);
  });

  it('lowers exactly the cap-3 hours where a second human table appears under 5% of the time', () => {
    const before = array(PREDECESSOR, 'hi');
    const chosen = [];
    for (let h = 0; h < 24; h++) {
      if (before[h] === 3 && SECOND_HUMAN_TABLE_PCT[h] < 5) chosen.push(h);
    }
    expect(chosen).toEqual(LOWERED);
  });

  it('keeps every minimum one below its weekday cap', () => {
    const hi = array(MIGRATION, 'hi');
    const lo = array(MIGRATION, 'lo');
    for (let h = 0; h < 24; h++) expect(lo[h]).toBe(hi[h] - 1);
  });

  it('keeps weekends at exactly floor(weekday x 1.2), enforced as a ceiling', () => {
    const hi = array(MIGRATION, 'hi');
    const lo = array(MIGRATION, 'lo');
    const whi = array(MIGRATION, 'whi');
    const wlo = array(MIGRATION, 'wlo');
    for (let h = 0; h < 24; h++) {
      expect(whi[h]).toBe(Math.floor((hi[h] * 12) / 10));
      expect(wlo[h]).toBe(Math.floor((lo[h] * 12) / 10));
    }
    expect(whi.reduce((a, b) => a + b, 0)).toBe(121);
    expect(MIGRATION).toContain('least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer)');
    expect(MIGRATION).toContain('round(((r.prev_cap - r.cur_cap)::numeric * r.step) / 4.0)');
  });

  it('pins its predecessor, restates the grants and keeps the native proof in CI', () => {
    expect(MIGRATION).toContain("IS DISTINCT FROM '18a8d1fc67d8043da6f856ecd48a47cf'");
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;'
    );
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-weekday-early-morning-two-tables-postgres.py'
    );
  });
});
