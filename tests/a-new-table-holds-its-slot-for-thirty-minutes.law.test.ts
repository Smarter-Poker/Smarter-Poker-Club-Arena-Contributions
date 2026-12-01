/**
 * LAW - A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918).
 *
 * Production, 24 hours to 2026-12-01: 30 of 129 hourly-cap closures closed a
 * table under 15 minutes old, 28 of them a popular game's new feeder, 25 while
 * another table had just opened. 20261129225316 let an arriving table push the
 * worst ranked table past the cap without asking how long it had run, so on a
 * full floor feeders ping-ponged between the popular games.
 *
 * Now an empty table takes a slot by rank only when the worst kept table, the
 * one it would push past the cap, has run fn_cash_hourly_table_settle(). The
 * drain itself is untouched: it still takes the worst ranked table, so a more
 * played game's settled table is never closed to keep a young table of a game
 * nobody plays. Behaviour is proved natively by
 * scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql'
);

function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  expect(a, `missing: ${start}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a + start.length);
  expect(b, `missing end after: ${start}`).toBeGreaterThan(a);
  return text.slice(a, b + end.length);
}

const PLAN = between(MIGRATION, 'CREATE FUNCTION public.fn_cash_hourly_slot_plan()', '$function$;');

describe('a new table holds its slot for thirty minutes', () => {
  it('the settle time is thirty minutes, in one function', () => {
    expect(
      between(MIGRATION, 'CREATE FUNCTION public.fn_cash_hourly_table_settle()', '$function$;')
    ).toContain("SELECT interval '30 minutes';");
    expect(PLAN).toContain(
      'coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled'
    );
  });

  it('an empty table yields only over the worst kept table, and only once it is settled', () => {
    expect(PLAN).toContain('SELECT nb.* FROM numbered nb ORDER BY nb.n DESC LIMIT 1');
    expect(PLAN).toMatch(
      /FROM worst wt\s+WHERE wt\.settled\s+AND ROW\(wt\.deep, -wt\.played, -wt\.last_played, wt\.ordinal\)\s+> ROW\(cd\.deep, -cd\.played, -cd\.last_played, cd\.ordinal\)/
    );
  });

  it('the drain is untouched: rank alone decides what closes', () => {
    expect(MIGRATION).not.toContain('FUNCTION public.fn_cash_hourly_table_excess');
    expect(MIGRATION).not.toContain('FUNCTION public.fn_cash_hourly_table_drain_candidate');
    expect(MIGRATION).toContain("'023a6685200f031bae553aa3945ecbe5'");
    expect(MIGRATION).toContain("'ee25291e8e33a43302108b60a9473dd7'");
  });

  it("the feeder opener's ranked branch asks the same question", () => {
    expect(MIGRATION).toContain(
      'AND pl.n = (SELECT max(p2.n) FROM plan p2 WHERE p2.occupied) AND pl.settled'
    );
  });

  it('is private, pins its predecessors and is probed before commit', () => {
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain("RAISE EXCEPTION 'slot_settle_predecessor_changed:%'");
    for (const fn of [
      'fn_cash_hourly_slot_plan',
      'fn_cash_hourly_table_settle',
      'fn_cash_hourly_feeder_admissible',
    ]) {
      expect(MIGRATION).toContain(`-- @probe-for: public.${fn}\nDO $probe$`);
    }
  });

  it('its native proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py'
    );
  });
});
