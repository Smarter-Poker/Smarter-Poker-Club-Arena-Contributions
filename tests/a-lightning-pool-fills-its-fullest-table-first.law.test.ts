/**
 * LAW - A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659).
 *
 * Production 2026-12-01 01:10 Chicago: Lightning PLO4 0.25/0.50 held three
 * counted tables for seven players (3, 1, 3). In pool mode a chair is only an
 * anchor, yet the join door took the emptiest table first and admissions
 * allowed every pool table, so a shrinking pool kept refilling its emptiest
 * table and never gave one back.
 *
 * Both doors now put the next anchor at the fullest live table with a free
 * chair (ties: the oldest), through fn_lightning_pool_prefers_another_table.
 * Must-move and Classic games are untouched. Behaviour is proved natively by
 * scripts/ci/test-a-lightning-pool-fills-its-fullest-table-first-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261201153659_a_lightning_pool_fills_its_fullest_table_first.sql'
);

function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  expect(a, `missing: ${start}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a + start.length);
  expect(b, `missing end after: ${start}`).toBeGreaterThan(a);
  return text.slice(a, b + end.length);
}

const RULE = between(
  MIGRATION,
  'CREATE FUNCTION public.fn_lightning_pool_prefers_another_table(',
  '$function$;'
);

describe('a Lightning pool fills its fullest table first', () => {
  it('the rule applies in pool mode only and prefers the fuller, then the older, table with a free chair', () => {
    expect(RULE).toContain("g.cluster_mode = 'lightning'");
    expect(RULE).toContain('public.fn_cash_game_open_seats(s.id) > 0');
    expect(RULE).toContain(
      'sn.seated > me.seated\n          OR (sn.seated = me.seated AND (s.created_at, s.id) < (me.created_at, me.id))'
    );
  });

  it('admissions refuses a Horse at a table the pool prefers another over', () => {
    expect(MIGRATION).toContain('AND NOT public.fn_lightning_pool_prefers_another_table(t.id),');
  });

  it('the join door searches a pool fullest first, before the must-move order', () => {
    const joinBlock = between(MIGRATION, 'DO $join$', 'END $join$;');
    const order = between(joinBlock, 'repl constant text := $r$', '$r$;');
    expect(order.indexOf("WHEN g.cluster_mode = 'lightning'")).toBeGreaterThan(-1);
    expect(order.indexOf("WHEN g.cluster_mode = 'lightning'")).toBeLessThan(
      order.indexOf("(tb.role = 'feeder' AND NOT v_never_moves) ASC")
    );
  });

  it('is private, pins its predecessors and is probed or exempted before commit', () => {
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_lightning_pool_prefers_another_table(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain("'71d3f0bf9cbb3458fa4e3b09fdbf818d'");
    expect(MIGRATION).toContain("'7c3aa9961a8d4fd35c92f422167fd476'");
    expect(MIGRATION).toContain('-- @probe-for: public.fn_lightning_pool_prefers_another_table\nDO $probe$');
    expect(MIGRATION).toContain('-- @probe-for: public.fn_cash_hourly_table_admissions\nDO $probe$');
    expect(MIGRATION).toMatch(/^-- @probe-exempt: public\.fn_cash_game_join .{20,}$/m);
  });

  it('its native proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-a-lightning-pool-fills-its-fullest-table-first-postgres.py'
    );
  });
});
