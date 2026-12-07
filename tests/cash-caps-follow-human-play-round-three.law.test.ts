/**
 * LAW - CASH CAPS FOLLOW HUMAN PLAY, ROUND 3 (owner cost order, 2026-12-06).
 *
 * fn_cash_hourly_table_range (20261207045821) runs 2 horse-only cash tables at
 * 04:00-08:59 Chicago and 4 in every other hour: 86 weekday table-hours, was
 * 108. Saturday and Sunday run the same numbers, because floor(weekday x 1.2)
 * of 2 and 4 is 2 and 4 (the 2026-12-03 "at most 20% more" rule, still
 * enforced as a ceiling). Humans always get a table on top of the cap.
 *
 * Why 4 and not 3: a companion change reserves one horse-only slot each for
 * NLH 1/2 Classic and PLO4 1/2 Classic outside 04:00-08:59 (owner ruling
 * 2026-11-05). At cap 3 that would leave one slot chosen by human play and
 * PLO5 1/2 Madness, the most played human cash game, would lose its horse
 * table. Cap 4 keeps two such slots. 03:00-03:59 therefore rises from 3 to 4;
 * no other hour rises.
 *
 * This law also pins the two things a cap change has broken before:
 *   - the lowest cap stays 2, the number the engine floor alarms are tied to
 *     (incident 942f1432, tests/fleet-floor-honours-designed-cash-cap.law.test.ts);
 *   - the only cap-2 hours are 04:00-08:59, the hours the owner's 2026-11-05
 *     ruling exempts from "a 1/2 No Limit and a 1/2 PLO game are always
 *     running". Every other hour keeps 4 slots.
 * And it refuses a later migration that raises any hour back above these
 * numbers without replacing this law.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const FILE = '20261207045821_cash_caps_follow_human_play_round_three.sql';
const MIGRATION = read(`supabase/migrations/${FILE}`);
const PREDECESSOR = read(
  'supabase/migrations/20261205234624_weekday_early_morning_runs_two_cash_tables.sql'
);
const array = (src: string, name: string): number[] => {
  const m = src.match(new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};
const functionBody = (src: string): string => {
  const start = src.indexOf('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(');
  const end = src.indexOf('$function$;', start);
  if (start < 0 || end < 0) throw new Error('no fn_cash_hourly_table_range body');
  return src.slice(start, end);
};
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

const HI = [4, 4, 4, 4, 2, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4];
// 03:00-03:59 rises from 3 to 4 so the two ruled games and two popular games fit.
const RAISED_HOURS = [3];
// 04:00-08:59 Chicago: the hours the 2026-11-05 ruling exempts.
const EXEMPT_HOURS = [4, 5, 6, 7, 8];

describe('cash caps follow human play, round 3', () => {
  it('runs 2 tables at 04:00-08:59 and 4 otherwise (86 table-hours, was 108)', () => {
    expect(array(MIGRATION, 'hi')).toEqual(HI);
    expect(sum(HI)).toBe(86);
    expect(sum(array(PREDECESSOR, 'hi'))).toBe(108);
  });

  it('raises no hour of any day above what it ran before, except 03:00 from 3 to 4', () => {
    for (const name of ['hi', 'lo', 'whi', 'wlo']) {
      const before = array(PREDECESSOR, name);
      const after = array(MIGRATION, name);
      for (let h = 0; h < 24; h++) {
        if (RAISED_HOURS.includes(h)) expect(after[h], `${name} hour ${h}`).toBe(before[h] + 1);
        else expect(after[h], `${name} hour ${h}`).toBeLessThanOrEqual(before[h]);
      }
    }
  });

  it('keeps every minimum one below its cap', () => {
    const hi = array(MIGRATION, 'hi');
    const lo = array(MIGRATION, 'lo');
    for (let h = 0; h < 24; h++) expect(lo[h]).toBe(hi[h] - 1);
  });

  it('keeps weekends at exactly floor(weekday x 1.2), which now equals the weekday', () => {
    const hi = array(MIGRATION, 'hi');
    const lo = array(MIGRATION, 'lo');
    const whi = array(MIGRATION, 'whi');
    const wlo = array(MIGRATION, 'wlo');
    for (let h = 0; h < 24; h++) {
      expect(whi[h]).toBe(Math.floor((hi[h] * 12) / 10));
      expect(wlo[h]).toBe(Math.floor((lo[h] * 12) / 10));
    }
    expect(whi).toEqual(hi);
    expect(sum(whi)).toBe(86);
  });

  it('keeps the lowest cap at 2, the number the engine floor alarms are tied to', () => {
    expect(Math.min(...array(MIGRATION, 'hi'), ...array(MIGRATION, 'whi'))).toBe(2);
  });

  it('runs 2 tables only in the hours the 2026-11-05 ruling exempts, and 4 otherwise', () => {
    for (const name of ['hi', 'whi']) {
      const caps = array(MIGRATION, name);
      for (let h = 0; h < 24; h++) {
        if (EXEMPT_HOURS.includes(h)) expect(caps[h], `${name} hour ${h}`).toBe(2);
        else expect(caps[h], `${name} hour ${h}`).toBe(4);
      }
    }
  });

  it('changes nothing in the function but the four arrays and the leading comment', () => {
    const strip = (body: string) =>
      body
        .split('\n')
        .filter(
          (line) => !/^\s*--/.test(line) && !/ARRAY\[[0-9,]+\] AS (lo|hi|wlo|whi)\b/.test(line)
        )
        .join('\n');
    expect(strip(functionBody(MIGRATION))).toBe(strip(functionBody(PREDECESSOR)));
    expect(MIGRATION).toContain('least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer)');
    expect(MIGRATION).toContain('least(s.raw_min, floor(s.wd_eff_min * 1.2)::integer)');
    expect(MIGRATION).toContain('round(((r.prev_cap - r.cur_cap)::numeric * r.step) / 4.0)');
  });

  it('pins its predecessor, restates the grants and keeps the native proof in CI', () => {
    expect(MIGRATION).toContain("IS DISTINCT FROM '9c52022e3625be096810b02c658d6f2f'");
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;'
    );
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-cash-caps-round-three-postgres.py'
    );
  });

  it('no later migration raises an hour above this schedule', () => {
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f > FILE)
      .sort()
      .filter((f) =>
        /CREATE OR REPLACE FUNCTION\s+public\.fn_cash_hourly_table_range\b/i.test(
          readFileSync(join(MIGRATIONS, f), 'utf8')
        )
      );
    for (const f of later) {
      const src = readFileSync(join(MIGRATIONS, f), 'utf8');
      const hi = array(src, 'hi');
      const whi = array(src, 'whi');
      for (let h = 0; h < 24; h++) {
        expect(hi[h], `${f} weekday hour ${h}`).toBeLessThanOrEqual(HI[h]);
        expect(whi[h], `${f} weekend hour ${h}`).toBeLessThanOrEqual(Math.floor(HI[h] * 1.2));
      }
      expect(Math.min(...hi, ...whi), `${f} lowest cap`).toBeGreaterThanOrEqual(2);
    }
  });
});
