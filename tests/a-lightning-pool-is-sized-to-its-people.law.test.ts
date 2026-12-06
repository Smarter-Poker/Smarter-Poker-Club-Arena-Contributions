/**
 * LAW - A LIGHTNING POOL IS SIZED TO ITS PEOPLE (2026-12-05, Dan's Supabase
 * cost order, round 2).
 *
 * A Lightning pool seats at most one six-max ring per person plus two: 12
 * with nobody in it (Dan 2026-11-17, "Fill each to 10-12"), 18 with one
 * person (where the wait for the next hand stops improving), 24 with two. The
 * Horse seat trigger refuses a Horse at a full pool, Horse buyers open no
 * table for it and the fleet is not offered its chairs. Conversely, while an
 * enabled Lightning pool has active human demand and is below its target,
 * fn_ca_lightning_pool_needs_ring admits Rings 2 & 3 as additional
 * human-demand capacity even when the tightened 2-10 horse-only hourly floor
 * cap is full, without draining the horse-only Must-Move floor. A person is
 * never refused, nothing is taken from a seated Horse, and the paced door
 * keeps its exact bytes (its Lightning readiness law_10_5 recognition,
 * 20261112135242).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const MIGRATION = read(
  'supabase/migrations/20261206000259_a_lightning_pool_is_sized_to_its_people.sql'
);

describe('a Lightning pool is sized to its people', () => {
  it('targets one ring per person plus two, in pool mode only', () => {
    expect(MIGRATION).toContain(
      "(cg.cluster_mode IN ('lightning', 'pending_off') AND coalesce(cg.lightning_enabled, false)) AS in_pool"
    );
    expect(MIGRATION).toContain('greatest(2, coalesce(cg.handedness, 6)) AS ring');
    expect(MIGRATION).toContain(
      '(g.ring * ((SELECT count(*) FROM seated WHERE NOT horse) + 2))::integer'
    );
    const target = (people: number, ring = 6) => ring * (people + 2);
    expect([target(0), target(1), target(2)]).toEqual([12, 18, 24]);
  });

  it('counts every seated player, Horse or person, once; the one being seated is not counted', () => {
    expect(MIGRATION).toContain('AND s.user_id IS DISTINCT FROM p_exclude');
    expect(MIGRATION).toContain('SELECT DISTINCT s.user_id, coalesce(p.is_horse, false) AS horse');
  });

  it('refuses only a Horse, at the Horse seat trigger, with the refusal the fleet classifies', () => {
    expect(MIGRATION).toContain(
      "pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure)"
    );
    expect(MIGRATION).toContain(
      'IF public.fn_ca_horse_lightning_pool_full(v_game, NEW.user_id) THEN'
    );
    expect(MIGRATION).toContain(
      "MESSAGE='LIGHTNING_ADMISSION_DEMAND: the pool already holds the players its people need'"
    );
    expect(read('server/src/services/HorseBuyInRefusal.ts')).toContain(
      "if (m.includes('LIGHTNING_ADMISSION_DEMAND')) return 'lightning_demand';"
    );
    // The person's door is not touched.
    expect(MIGRATION).not.toMatch(/fn_cash_game_join\(uuid\)'::regprocedure/);
  });

  it('keeps the paced door byte for byte, so its readiness recognition holds', () => {
    expect(MIGRATION).not.toMatch(
      /s := pg_get_functiondef\('public\.fn_lightning_horse_admit_paced/
    );
    expect(MIGRATION).not.toMatch(/FUNCTION public\.fn_lightning_horse_admit_paced/);
    expect(MIGRATION).toContain(
      "md5(pg_get_functiondef('public.fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'ba5d6df55992dde8d2dce9a9295816cd'"
    );
  });

  it('opens no table for Horse buyers and offers no chair to the fleet at a full pool', () => {
    expect(MIGRATION).toContain('IF public.fn_ca_horse_lightning_pool_full(p_game_id) THEN');
    expect(MIGRATION).toContain("'reason', 'pool_holds_its_players'");
    expect(MIGRATION).toContain('AND NOT public.fn_ca_horse_lightning_pool_full(t.cluster_id),');
  });

  it('admits multi-ring expansion up to target for human-demand pools even when the horse-only floor cap is full', () => {
    expect(MIGRATION).toContain(
      'CREATE FUNCTION public.fn_ca_lightning_pool_needs_ring(p_game_id uuid, p_exclude uuid DEFAULT NULL)'
    );
    expect(MIGRATION).toContain(
      "coalesce((public.fn_cash_cluster_human_demand(p_game_id) ->> 'demand')::boolean, false)"
    );
    expect(MIGRATION).toContain(
      'AND NOT public.fn_ca_horse_lightning_pool_full(p_game_id, p_exclude);'
    );
    expect(MIGRATION).toContain('IF NOT public.fn_ca_lightning_pool_needs_ring(p_game_id)');
    expect(MIGRATION).toContain('OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id)');
    expect(MIGRATION).toContain(
      'OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id) INTO human;'
    );
    expect(MIGRATION).toContain(
      'VALUES(p_table_id, public.fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id))'
    );
  });

  it('pins its predecessors and keeps the native proof in CI', () => {
    for (const md5 of [
      '1ac012558b74645624102d94e92b3fa0',
      '485f48a727fc13d9723a4771ca9a70c7',
      'ebaa91737c1204a8e50a305a9fa15aa7',
      '92db5e43110482059e946db6b69ce363',
    ])
      expect(MIGRATION).toContain(`IS DISTINCT FROM '${md5}'`);
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-a-lightning-pool-is-sized-to-its-people-postgres.py'
    );
  });
});
