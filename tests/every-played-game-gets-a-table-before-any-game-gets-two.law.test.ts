/**
 * LAW - EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (Dan 2026-12-05):
 * "THERE IS CURRENTLY ZERO HOLDEM GAMES RUNNING AND ONLY ONE PLO GAME. MAKE
 * SURE THATS RIGHT AND WHAT WE ARE SUPPOSED TO HAVE RUNNING CURRENTLY AND IF
 * NOT, FIX ANY AND ALL ISSUES."
 *
 * At a cap of 3 the floor held PLO5 1/2 Madness three times and no Hold'em,
 * because the slot plan only demoted a game's 4th+ table. 20261205145812 ranks
 * by tier (a table's ordinal within its game; +1000 when no human played the
 * game in 30 days) so the cap is spread across the games people play. This law
 * refuses a ranking that lets one game's extra tables outrank another played
 * game's first table again, and a CI chain without the native proof.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const MIGRATION = read(
  'supabase/migrations/20261205145812_every_played_game_gets_a_table_before_any_game_gets_two.sql'
);
const slotPlan = MIGRATION.split(
  'CREATE OR REPLACE FUNCTION public.fn_cash_hourly_slot_plan()'
)[1].split('$function$;')[0];
const feederDoor = MIGRATION.split(
  'CREATE OR REPLACE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid)'
)[1].split('$function$;')[0];

describe('every played game gets a table before any game gets two', () => {
  it('ranks kept tables by tier first, so a first table outranks any game extra table', () => {
    expect(slotPlan).toContain('ELSE l.ordinal + 1000 END AS tier');
    expect(slotPlan).toContain('row_number() OVER (ORDER BY r.tier, r.played DESC');
    expect(slotPlan).toContain('r.tier > 1 AS deep');
  });

  it('a dormant first table beats the worst kept table by tier, then play', () => {
    expect(slotPlan).toContain('ELSE e.ordinal + 1000 END AS tier');
    expect(slotPlan).toContain(
      'ROW(wt.tier, -wt.played, -wt.played_30d, -wt.last_played)\n                      > ROW(cd.tier, -cd.played, -cd.played_30d, -cd.last_played)'
    );
    expect(slotPlan).toContain('ORDER BY cd.tier, cd.played DESC');
    expect(slotPlan).not.toMatch(/ordinal > 3/);
  });

  it("the feeder door yields a game's 2nd+ table to another played game's first table", () => {
    expect(feederDoor).toContain('SELECT (SELECT nt.tier > 1 FROM next_table nt)');
    expect(feederDoor).toContain(
      'CASE WHEN nr.played_30d > 0 THEN nr.ordinal ELSE nr.ordinal + 1000 END AS tier'
    );
    expect(feederDoor).toContain(
      'WHERE ROW(wt.tier, -wt.played, -wt.played_30d, -wt.last_played)\n               > ROW(nt.tier, -nt.played, -nt.played_30d, -nt.last_played))'
    );
    expect(feederDoor).not.toMatch(/ordinal > 3/);
  });

  it('keeps people first: a waiting person bypasses the cap and the human census is unchanged', () => {
    expect(feederDoor).toContain(
      "WHERE w.game_id = p_game AND w.status IN ('waiting', 'notified')"
    );
    expect(slotPlan).toContain(
      'WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)'
    );
    expect(MIGRATION).not.toMatch(/fn_cash_hourly_table_census\(\)\s*\n\s*RETURNS/);
  });

  it('changes functions only, pins both predecessors and is one transaction', () => {
    expect(MIGRATION).toContain("IS DISTINCT FROM '0d8e1e0819a0f2c5fe9dbc86a55859f8'");
    expect(MIGRATION).toContain("IS DISTINCT FROM '4866d587a571664c7acb2ad37fcd8207'");
    expect(MIGRATION.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(MIGRATION).not.toMatch(/\b(ALTER TABLE|CREATE TABLE|CREATE INDEX|DROP |LOCK TABLE)\b/);
  });

  it('the native Postgres proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-every-played-game-gets-a-table-first-postgres.py'
    );
  });
});
