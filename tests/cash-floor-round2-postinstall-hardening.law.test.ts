/**
 * LAW - CASH FLOOR ROUND 2 POST-INSTALL AUDIT HARDENING (20261203014500).
 *
 * Locks four edge-case defects found during line-by-line live forensic audit of
 * Cash Floor Round 2 (20261202174000) so none can regress:
 * 1. Collision-free Lightning pool table numbering (lowest unused Table N >= 2).
 * 2. Opening-feeder 2nd-seat human popularity tally for both Human+Horse starts
 *    and multi-table Human+Human opening feeders.
 * 3. Host-scoped top-3 swap admission in fn_cash_hourly_slot_plan.
 * 4. Host-scoped, deadlock-free free-slot deep-feeder yield in
 *    fn_cash_hourly_feeder_admissible.
 *
 * Runtime SQL behaviour is proved natively on PostgreSQL 17 by
 * scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261203014500_cash_floor_round2_postinstall_hardening.sql'
);

describe('cash floor round 2 post-install audit hardening (20261203014500)', () => {
  it('picks the lowest unused Lightning Table N >= 2 instead of colliding on v_n + 1', () => {
    expect(MIGRATION).toContain('SELECT min(gs) FROM generate_series(2, v_n + 2) gs');
    expect(MIGRATION).toContain("AND existing.name = left(g.name, 50) || ' Table ' || gs");
  });

  it('tallies 1 -> 2 opening-feeder transitions for both Human+Horse and multi-table Human+Human starts', () => {
    expect(MIGRATION).toContain('AND COALESCE(p0.is_horse, false) = false');
    expect(MIGRATION).toContain("WHERE t0.id = NEW.table_id AND t0.lifecycle = 'opening'");
    expect(MIGRATION).toContain('AND other0.id <> NEW.id) = 1');
  });

  it('scopes top-3 swap admission and free-slot deep-feeder yield per host without people-only deadlock', () => {
    expect(MIGRATION).toContain('coalesce(cg.union_id, cg.club_id) AS host_id');
    expect(MIGRATION).toContain('PARTITION BY cd.beats_worst, cd.host_id');
    expect(MIGRATION).toContain(
      'AND coalesce(cg_c.union_id, cg_c.club_id) IS NOT DISTINCT FROM coalesce(cg_p.union_id, cg_p.club_id)'
    );
    expect(MIGRATION).toContain('(SELECT o.n FROM owed o) > 0');
    expect(MIGRATION).toContain(
      '(SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) >= (SELECT rm.cap FROM room rm)'
    );
  });

  it('pins all four live 20261202174000 preimages, probes every function, and chains PG17 proof into CI', () => {
    expect(MIGRATION).toContain(
      "RAISE EXCEPTION 'cash_floor_r2_postinstall_predecessor_changed:%'"
    );
    for (const digest of [
      'd86c3bcd941a6fa524ed0f5c02ac87fe',
      'f3f7c0d88e0cdb1d0497839ee0def860',
      '8f49491d59554c4162627c1138872b68',
      'dc12a4a6b47139ef668c8ecbf5f72a37',
    ]) {
      expect(MIGRATION).toContain(`'${digest}'`);
    }
    for (const fn of [
      'fn_cash_cluster_open_table',
      'fn_cash_game_roster_track',
      'fn_cash_hourly_slot_plan',
      'fn_cash_hourly_feeder_admissible',
    ]) {
      expect(MIGRATION).toContain(`-- @probe-for: public.${fn}\nDO $probe$`);
    }
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py'
    );
  });
});
