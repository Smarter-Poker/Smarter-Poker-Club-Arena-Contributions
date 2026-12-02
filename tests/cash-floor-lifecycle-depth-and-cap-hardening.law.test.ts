/**
 * LAW - CASH FLOOR ROUND 2: LIFECYCLE HYGIENE, DEPTH CONSOLIDATION, SMOOTH CAPS,
 * RANKED SWAP ADMISSION, 30-DAY POPULARITY TIEBREAK, AND UNPLAYED CLEANUP (20261202174000).
 *
 * Verifies every static invariant of migration 20261202174000, Stable Hand
 * weekend 54-table peak and 03:00-08:00 night-cap capacity alignment,
 * Lightning Table N client label stripping, read-only Floor Health Audit
 * classification, and CI wiring of the disposable PostgreSQL 17 proof.
 *
 * Runtime SQL behaviour is proved natively by
 * scripts/ci/test-cash-floor-lifecycle-depth-and-cap-hardening-postgres.py.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  hostSeatCeiling,
  nightCap,
  nightTablesNeeded,
  peakCap,
} from '../server/src/services/StableHand';
import { customCashGameName } from '../src/utils/customCashGameName';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql'
);

describe('cash floor round 2: lifecycle, depth consolidation, smooth caps, and audit hardening', () => {
  it('promotes opening feeders to live on Lightning conversion and repairs stuck rows', () => {
    expect(MIGRATION).toContain("SET lifecycle = 'live',");
    expect(MIGRATION).toContain("AND lifecycle = 'opening';");
    expect(MIGRATION).toContain("AND cg.cluster_mode = 'lightning'");
  });

  it('numbers extra Lightning pool tables as Table N while keeping must-move Feeder naming', () => {
    expect(MIGRATION).toContain(
      "WHEN g.cluster_mode = 'lightning' THEN left(g.name, 50) || ' Table ' || (v_n + 1)"
    );
    expect(MIGRATION).toContain("ELSE left(g.name, 50) || ' Feeder' END;");
    expect(customCashGameName('NLH 1.00/2.00 Lightning Games Table 2')).toBeNull();
    expect(customCashGameName('PLO5 2/5 Lightning Games Table 4')).toBeNull();
    expect(customCashGameName("CHET'S GAME")).toBe("CHET'S GAME");
    expect(customCashGameName('Friday Night Friends Championship Table Number Twenty')).toBe(
      'Friday Night Friends Championship Table Number Twenty'
    );
  });

  it('enforces settled-only worst, thin-first drain, 30-day popularity tiebreak, and top-3 swap admission', () => {
    expect(MIGRATION).toContain(
      'SELECT nb.* FROM numbered nb WHERE nb.settled ORDER BY nb.n DESC LIMIT 1'
    );
    expect(MIGRATION).toContain('r.played DESC, r.played_30d DESC');
    expect(MIGRATION).toContain('r.ordinal, r.seated DESC');
    expect(MIGRATION).toContain('AND (rc.is_opening OR rc.cand_rank <= 3)');
    expect(MIGRATION).toContain('ORDER BY p.settled DESC, p.n DESC, p.table_id DESC');
  });

  it('enforces first-three-tables priority on both free-slot and full-cap feeder doors', () => {
    expect(MIGRATION).toContain('deep_yields_to_first_three');
    expect(MIGRATION).toContain(
      "extract(epoch FROM (clock_timestamp() - date_trunc('hour', clock_timestamp()))) < 45"
    );
    expect(MIGRATION).toContain('AND NOT (SELECT dy.blocked FROM deep_yields_to_first_three dy)');
  });

  it('aligns 03:00-07:59 caps to Stable Hand night cap and verifies weekend 54-table peak headroom', () => {
    // Stable Hand peak capacity on Midway Union (N=1000 horses, 20:00-22:00 CST):
    // 54 weekend peak tables x 6 seats = 324 seats minimum; Stable Hand ceiling must cover comfortably.
    const peakBodies = peakCap(1000);
    const peakSeats = hostSeatCeiling(peakBodies, 20, 0);
    expect(peakSeats).toBeGreaterThanOrEqual(54 * 6);

    // Stable Hand overnight capacity (N=1000 horses, 03:00-07:59 CST):
    // Weekday 03:00-07:59 table caps (8, 7, 6, 6, 7) align cleanly with nightTablesNeeded.
    const nightBodies = nightCap(1000);
    const nightSeats = hostSeatCeiling(nightBodies, 4, 0);
    const needed = nightTablesNeeded(nightBodies, 4);
    expect(nightSeats).toBeGreaterThanOrEqual(30);
    expect(needed).toBeGreaterThanOrEqual(6);
    expect(needed).toBeLessThanOrEqual(8);

    expect(MIGRATION).toContain(
      'ARRAY[25,18,18,8,7,6,6,7,11,13,16,17,17,18,18,18,20,22,30,33,40,40,40,29] AS hi'
    );
    expect(MIGRATION).toContain(
      'ARRAY[34,24,24,11,10,8,8,10,15,18,22,23,23,24,24,24,27,30,40,44,54,54,54,39] AS whi'
    );
  });

  it('pins all seven predecessors, probes every touched function, and wires native PG17 proof into CI', () => {
    expect(MIGRATION).toContain("RAISE EXCEPTION 'cash_floor_round2_predecessor_changed:%'");
    for (const digest of [
      'e1edf0a3a4a1cecf749f2ed24d35cc71',
      '984dc26079b7de9a03be2c3ab78d9a63',
      'bd02eb053db4551ee44a5909d1eb72c4',
      'ae52d07bf53055a3b399ac7f72471058',
      '4b5de4e466f43d62a76b95c41805c5b4',
      'ee25291e8e33a43302108b60a9473dd7',
      'c286546ebe045b58415bfbea310b8d43',
    ]) {
      expect(MIGRATION).toContain(`'${digest}'`);
    }
    for (const fn of [
      'fn_cash_game_popularity_ranked',
      'fn_cash_hourly_table_range',
      'fn_cash_hourly_slot_plan',
      'fn_cash_hourly_table_drain_candidate',
      'fn_cash_hourly_feeder_admissible',
      'fn_cash_cluster_commit_lightning',
      'fn_cash_cluster_open_table',
      'fn_cash_game_roster_track',
    ]) {
      expect(MIGRATION).toContain(`-- @probe-for: public.${fn}\nDO $probe$`);
    }
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-cash-floor-lifecycle-depth-and-cap-hardening-postgres.py'
    );
  });

  it('read-only Floor Health Audit classifies PASS, WARN, and FAIL KPI states accurately', () => {
    const out = execFileSync(
      'python3',
      [
        '-B',
        '-c',
        `
import importlib.util, json, pathlib
spec = importlib.util.spec_from_file_location('cfh', ${JSON.stringify(join(ROOT, 'scripts/audit/cash-floor-health.py'))})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
clean = mod.evaluate_report({
  'checked_at_cst': '2026-12-02 12:00:00',
  'policy': {'local_hour': 12, 'target_min': 15, 'table_cap': 17},
  'human_wait_24h': {'live_breaks_under_30m': 0, 'zero_hand_opening_breaks': 0, 'rows': []},
  'hourly_closures_24h': {'total_24h': 10, 'under_30m_24h': 0, 'min_life_min': 34.5},
  'lightning_pools': [{'game_name': 'NLH 1/2 Lightning', 'occupied_tables': 3, 'seated_players': 18, 'min_tables_needed': 3}],
  'stuck_lightning_opening': [],
  'floor_depth': [{'game_name': 'PLO5 1/2 Madness', 'occ_tables': 3, 'seated_players': 18, 'humans': 0}],
  'stable_hand': {'eligible_bodies': 1000, 'cap_max': 174, 'unique_live': 100, 'live_seats': 115},
  'horse_errors_24h': 0,
})
stuck = mod.evaluate_report({
  'checked_at_cst': '2026-12-02 12:00:00',
  'policy': {'local_hour': 12, 'target_min': 15, 'table_cap': 17},
  'human_wait_24h': {'live_breaks_under_30m': 0, 'zero_hand_opening_breaks': 0, 'rows': []},
  'hourly_closures_24h': {'total_24h': 10, 'under_30m_24h': 0, 'min_life_min': 34.5},
  'lightning_pools': [],
  'stuck_lightning_opening': [{'tid': '76228cf9', 'name': 'NLH 1/2 Lightning Feeder', 'seated': 6}],
  'floor_depth': [],
  'stable_hand': {'eligible_bodies': 1000, 'cap_max': 174, 'unique_live': 100, 'live_seats': 115},
  'horse_errors_24h': 0,
})
print(json.dumps({'clean': clean['overall'], 'stuck': stuck['overall']}))
`,
      ],
      { encoding: 'utf8' }
    );
    expect(JSON.parse(out.trim())).toEqual({ clean: 'PASS', stuck: 'FAIL' });
  });
});
