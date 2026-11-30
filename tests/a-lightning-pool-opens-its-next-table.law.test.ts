/**
 * LAW - A LIGHTNING POOL OPENS ITS NEXT TABLE (20261130015136).
 *
 * Dan 2026-11-29: "LIGHTNING GAMES LITERALLY HAVE 6 PLAYERS IN ALL OF THEM...
 * NO WAITING LISTS". Dan 2026-11-17, on the seeded pools: "Fill each to 10-12".
 *
 * A pool grows by its next front table, and in pool mode nothing opened one
 * for a Horse. fn_cash_cluster_tick_uncapped - the opener the full table's
 * buyer probe reaches - returns at its first statement for a pool
 * (STAND DOWN BEFORE THE LOCK), and only a person's Join opened a table
 * (LIGHTNING NEVER QUEUES, 20261024073506). Every pool sat at one table of six
 * and flipped lightning -> must_move -> lightning every 15-20 minutes.
 *
 * The stand-down now answers the buyer probe through
 * fn_lightning_open_next_table, which opens one more live table exactly as the
 * join door does, and only when: the game is a pool, two Horses are buyers, no
 * chair is open anywhere (the join door's own test, so one table at a time),
 * the hourly cap admits the game's next table, and the game row is free
 * (SKIP LOCKED - it never waits, so the stand-down still never holds a pool's
 * row against a formation). Behaviour is proved natively by
 * scripts/ci/test-a-lightning-pool-opens-its-next-table-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261130015136_a_lightning_pool_opens_its_next_table.sql'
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
  'CREATE FUNCTION public.fn_lightning_open_next_table(',
  '$function$;'
);
const STAND_DOWN = between(MIGRATION, 'repl constant text := $r$', '$r$;');

describe('a Lightning pool opens its next table', () => {
  it('the pool-mode stand-down answers the buyer probe, and only for a pool', () => {
    expect(STAND_DOWN).toContain("'lightning_cluster_stands_down'");
    expect(STAND_DOWN).toContain(
      "'next_table', CASE WHEN g_mode.cluster_mode = 'lightning'\n                         THEN public.fn_lightning_open_next_table(p_game_id, p_eligible_horses) END"
    );
  });

  it('opens nothing for fewer than two Horse buyers (the must-move rule, v_buyers >= 2)', () => {
    expect(FN).toContain('IF coalesce(p_eligible, 0) < 2 THEN');
    const probe = read('server/src/services/HorseBuyerAllocation.ts');
    expect(probe).toMatch(/export const FULL_TABLE_BUYER_PROBE = 2;/);
  });

  it('opens nothing while a chair is open anywhere in the game: the join door test, twice', () => {
    const test =
      "AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')\n" +
      '                AND public.fn_cash_game_open_seats(tb.id) > 0) THEN';
    expect(FN.split(test).length - 1).toBe(2);
  });

  it('asks the hourly cash-table cap before it opens', () => {
    expect(FN).toContain('IF NOT public.fn_cash_hourly_feeder_admissible(p_game_id) THEN');
  });

  it('never waits for the game row', () => {
    expect(FN).toContain('FOR NO KEY UPDATE SKIP LOCKED;');
    expect(FN.replace(/FOR NO KEY UPDATE SKIP LOCKED/g, '')).not.toMatch(
      /FOR (NO KEY )?UPDATE|FOR SHARE|LOCK TABLE/
    );
    expect(FN.indexOf('SKIP LOCKED')).toBeGreaterThan(
      FN.indexOf('fn_cash_hourly_feeder_admissible')
    );
  });

  it('opens the table as the join door opens it, and says so', () => {
    expect(FN).toContain(
      "public.fn_cash_cluster_open_table(p_game_id, 'feeder', NULL, 'live', NULL)"
    );
    expect(FN).toContain("'lightning_table_opened_for_buyers'");
  });

  it('is private, replaces the stand-down only where it is unchanged, and is probed before commit', () => {
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_lightning_open_next_table(uuid, integer) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain(
      "IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN"
    );
    expect(MIGRATION).toContain('-- @probe-for: public.fn_lightning_open_next_table');
    expect(MIGRATION).toContain('-- @probe-for: public.fn_cash_cluster_tick_uncapped');
  });

  it('the seeded pool target it serves stays two rings', () => {
    expect(read('server/src/services/HorseUnionCashPlan.ts')).toMatch(
      /export const LIGHTNING_SEEDED_POOL_PLAYERS = 12;/
    );
  });

  it('its native proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-a-lightning-pool-opens-its-next-table-postgres.py'
    );
  });
});
