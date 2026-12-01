/**
 * LAW - THE CLUSTER TICK NEVER BREAKS A TABLE INSIDE ITS HUMAN WAIT (20261201054411).
 *
 * Dan 2026-11-29: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS OF THE HUMAN
 * GOING BUST!! THAT CAN NEVER HAPPEN", "IT SHOULD VARY FROM 30 MINUTES TO AN
 * HOUR."
 *
 * 20261129220330 put the 30 to 60 minute wait into the hourly cap and the
 * engine's plan. The cluster tick's consolidation break never read it: on
 * 2026-11-30 it broke Lightning PLO4 0.25/0.50 table c168713a 18.8 minutes
 * after its person left (15 such breaks in 7 days, 4 within 5 minutes).
 * Its break candidate now excludes every table where a person sits or whose
 * last person left inside fn_cash_human_departure_dwell. Behaviour is proved
 * natively by
 * scripts/ci/test-the-tick-never-breaks-a-table-inside-its-human-wait-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261201054411_the_tick_never_breaks_a_table_inside_its_human_wait.sql'
);

function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  expect(a, `missing: ${start}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a + start.length);
  expect(b, `missing end after: ${start}`).toBeGreaterThan(a);
  return text.slice(a, b + end.length);
}

const FN = between(
  MIGRATION,
  'CREATE FUNCTION public.fn_cash_table_holds_its_human(',
  '$function$;'
);
const CANDIDATE = between(MIGRATION, 'repl constant text := $r$', '$r$;');

describe('the cluster tick never breaks a table inside its human wait', () => {
  it('the break candidate excludes every table that holds its human', () => {
    expect(CANDIDATE).toContain('SELECT * INTO v_candidate FROM unnest(v_census) c');
    expect(CANDIDATE).toContain('AND NOT public.fn_cash_table_holds_its_human(c.id, v_now)');
  });

  it('clears a break notice armed before a person sat, ahead of picking the candidate', () => {
    const clear = CANDIDATE.indexOf('UPDATE public.tables tb SET break_eligible_since = NULL');
    expect(clear).toBeGreaterThan(-1);
    expect(CANDIDATE).toContain('AND public.fn_cash_table_holds_its_human(tb.id, v_now);');
    expect(clear).toBeLessThan(CANDIDATE.indexOf('SELECT * INTO v_candidate'));
  });

  it('a seated person holds the table, and a Horse does not', () => {
    expect(FN).toContain('ts.table_id = p_table_id AND ts.left_at IS NULL');
    expect(FN).toContain('AND NOT coalesce(p.is_horse, false)');
  });

  it('the wait is the one shared 30 to 60 minute wait, never a copy', () => {
    expect(FN).toContain(
      't.last_human_seen_at > p_now - public.fn_cash_human_departure_dwell(t.id)'
    );
    expect(FN).not.toMatch(/interval '\d+ minutes?'/);
  });

  it('is private, replaces the candidate only where it is unchanged, and is probed before commit', () => {
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_table_holds_its_human(uuid, timestamptz) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain("IF md5(anchor) <> 'b22accb1cfa5fc012cfecd20bfa89694' THEN");
    expect(MIGRATION).toContain(
      "IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN"
    );
    expect(MIGRATION).toContain('-- @probe-for: public.fn_cash_table_holds_its_human');
    expect(MIGRATION).toContain('-- @probe-for: public.fn_cash_cluster_tick_uncapped');
  });

  it('its native proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-the-tick-never-breaks-a-table-inside-its-human-wait-postgres.py'
    );
  });
});
