/**
 * HARDENING LAW — THREE ON THE LIST STARTS THE SECOND TABLE (Dan 2026-12-07)
 *
 * Prevents regression of both root causes behind full cash games accumulating
 * 4-6 players on `cash_game_waitlist` without auto-starting a 2nd table:
 *   1. `fn_cash_cluster_tick_uncapped` must use `v_waiting < 3` (never `< 4`)
 *      so 3 players on any full game's list auto-start the 2nd table.
 *   2. When the hourly horse-only cap refuses a 2nd table (0 humans on list),
 *      excess horse-only `'waiting'` rows beyond 2 are trimmed in FIFO order
 *      without ever touching human rows or `'notified'` offers.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationFiles, migrationNames } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const MIG_NAME = '20261208021351_three_on_the_list_starts_the_second_table.sql';
const MIG = readFileSync(join(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');

describe('three on the list starts the second table (Dan 2026-12-07)', () => {
  it('lowers the full-ring waitlist threshold from 4 to 3 and keeps fn_cash_hourly_feeder_admissible', () => {
    expect(MIG).toContain('IF v_full_ring AND v_waiting < 3 THEN');
    expect(MIG).toContain('fn_cash_hourly_feeder_admissible(g.id)');
    expect(MIG).toContain('horse_waitlist_trimmed');
  });

  it('trims only excess horse-only waiting rows beyond 2, never human rows or notified offers', () => {
    expect(MIG).toContain("AND w2.status = 'waiting'");
    expect(MIG).toContain('AND coalesce(p2.is_horse, false) = true');
    expect(MIG).toContain('ORDER BY w2.created_at ASC, w2.id ASC');
    expect(MIG).toContain('OFFSET 2');
  });

  it('uses an exact predecessor MD5 guard, single transaction, and touches no money path', () => {
    expect(MIG).toContain("IF md5(s) IS DISTINCT FROM 'c1535a4de3ece939d60e79af26a75679'");
    expect(MIG.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIG.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(MIG).toContain("SET LOCAL lock_timeout = '1s';");
    expect(MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(MIG).toContain('-- @live-proof:');
    expect(MIG).toContain('-- @probe-for: public.fn_cash_cluster_tick_uncapped');
    expect(MIG).not.toMatch(/chip_balance|fn_credit|fn_add_chips|chip_ledger/);
  });

  it('no later migration re-introduces the old v_waiting < 4 full-ring threshold', () => {
    const later = migrationFiles(migrationNames().filter((n) => n > MIG_NAME));
    for (const m of later) {
      expect(m.sql, m.name).not.toContain('IF v_full_ring AND v_waiting < 4 THEN');
    }
  });
});
