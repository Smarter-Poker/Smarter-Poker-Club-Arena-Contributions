/**
 * LAW - THE RULED 1/2 GAMES ALWAYS RUN (Dan 2026-11-05): "WE NEED TO HAVE AT
 * LEAST ONE 1/2 NO LIMIT GAME, AND AT LEAST ONE 1/2 PLO GAME RUNNING DURING ALL
 * HOURS EXCEPT 'NONE PEAK TIMES' LIKE 4AM TO 9AM. MAKE SURE THAT THERE IS ALWAYS
 * A MINIMUM OF ONE GAME RUNNING", then "NOT LIGHTNING GAME, REGULAR CLASSIC
 * POKER".
 *
 * Until 20261207060332 nothing enforced it: the hourly slot plan handed every
 * Horse-only table out by human play, so Classic 1/2 PLO dealt no hand from
 * 2026-12-02 and Classic 1/2 No Limit ran only while people happened to play
 * it. The slot plan now reserves the first table of each ruled game (tier 0)
 * outside 04:00-08:59 Chicago, inside the cap. This law refuses a plan that
 * hands those two slots out by popularity again, a ruled game picked by name or
 * id, a Lightning game counted as the ruled one, and a CI chain without the
 * native proof.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const MIGRATION = read('supabase/migrations/20261207060332_the_ruled_half_games_always_run.sql');
const fn = (signature: string) =>
  MIGRATION.split(`FUNCTION public.${signature}`)[1].split('$function$;')[0];
const ruled = fn('fn_cash_hourly_ruled_games()');
const slotPlan = fn('fn_cash_hourly_slot_plan()');
const feederDoor = fn('fn_cash_hourly_feeder_admissible(p_game uuid)');
const admissions = fn('fn_cash_hourly_table_admissions()');

describe('the ruled 1/2 games always run', () => {
  it('names the ruled games by what they are: union, Classic, not Lightning, 1/2, NLH or PLO4', () => {
    expect(ruled).toContain('coalesce(cg.enabled, false)');
    expect(ruled).toContain('cg.union_id IS NOT NULL');
    expect(ruled).toContain("cg.template_name = 'classic'");
    expect(ruled).toContain('NOT coalesce(cg.lightning_enabled, false)');
    expect(ruled).toContain("coalesce(cg.cluster_mode, '') <> 'lightning'");
    expect(ruled).toContain('cg.sb = 1 AND cg.bb = 2');
    expect(ruled).toContain("cg.variant IN ('nlh', 'plo4')");
    expect(ruled).toContain('PARTITION BY cg.union_id, cg.variant');
    // Never by display name or a hard-coded game id.
    expect(ruled).not.toMatch(/cg\.name\b/);
    expect(ruled).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it('rules nothing from 04:00 to 08:59 Chicago, on the cap own clock', () => {
    expect(ruled).toContain(
      '(SELECT r.local_hour FROM public.fn_cash_hourly_table_range() r) NOT BETWEEN 4 AND 8'
    );
  });

  it('gives a ruled game first table tier 0, ahead of every table handed out by play', () => {
    expect(slotPlan).toContain(
      'CASE WHEN l.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = l.game_id) THEN 0'
    );
    expect(slotPlan).toContain(
      'CASE WHEN e.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = e.game_id) THEN 0'
    );
    expect(slotPlan).toContain('row_number() OVER (ORDER BY r.tier, r.played DESC');
    expect(slotPlan).toContain('ELSE l.ordinal + 1000 END AS tier');
  });

  it('always admits a ruled empty first table and never lets a ruled table pass the budget', () => {
    expect(slotPlan).toMatch(/cd\.tier = 0\s+OR EXISTS \(SELECT 1 FROM worst wt/);
    expect(slotPlan).toMatch(/\(rc\.tier = 0\s+OR rm\.occupied \+ rm\.reserved/);
    expect(slotPlan).toContain(
      'greatest(rm.budget, (SELECT count(*) FROM numbered nb WHERE nb.tier = 0))::bigint AS budget'
    );
    expect(admissions).toContain('coalesce(pl.n,0)<=greatest(b.retained,coalesce(pl.budget,0))');
  });

  it('ranks the feeder door by the same tier 0', () => {
    expect(feederDoor).toContain(
      'CASE WHEN nr.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = p_game) THEN 0'
    );
    expect(feederDoor).toContain(
      'CASE WHEN pl.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = pl.game_id) THEN 0'
    );
  });

  it('counts the ruled tables inside the cap and leaves people first', () => {
    expect(MIGRATION).not.toMatch(/FUNCTION public\.fn_cash_hourly_table_range\(/);
    expect(MIGRATION).not.toMatch(/FUNCTION public\.fn_cash_hourly_table_census\(/);
    expect(slotPlan).toContain(
      'WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)'
    );
    expect(feederDoor).toContain(
      "WHERE w.game_id = p_game AND w.status IN ('waiting', 'notified')"
    );
  });

  it('changes functions only, pins all three predecessors and is one transaction', () => {
    expect(MIGRATION).toContain("IS DISTINCT FROM 'be835458b1c19f157ff13b03f8435c0f'");
    expect(MIGRATION).toContain("IS DISTINCT FROM '42044bd787b9b3ad2a8bcf9af652ecb8'");
    expect(MIGRATION).toContain("IS DISTINCT FROM '7dec4d8791198c4e3392e2c0abf88980'");
    expect(MIGRATION.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(MIGRATION).not.toMatch(
      /\b(ALTER TABLE|CREATE TABLE|CREATE INDEX|DROP |LOCK TABLE|cron\.schedule)\b/
    );
  });

  it('the native Postgres proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-every-played-game-gets-a-table-first-postgres.py'
    );
    expect(read('scripts/ci/test-every-played-game-gets-a-table-first-postgres.py')).toContain(
      'scripts/ci/test-the-ruled-half-games-always-run-postgres.py'
    );
  });
});
