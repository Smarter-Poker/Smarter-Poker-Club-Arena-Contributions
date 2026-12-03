/**
 * LAW - EVERY CASH DOOR HONOURS THE HUMAN WAIT, POOL PACKING AND FIRST-THREE-TABLES ORDER (20261202040731).
 *
 * Post-install audit of the table-break and cash-floor fixes (20261129220330
 * through 20261201153659) found three gaps:
 *   1. fn_cash_hourly_table_admit and fn_cash_hourly_call_admissible never
 *      checked fn_lightning_pool_prefers_another_table, so a stale cycle read
 *      could anchor a Horse onto a sparser Lightning pool table.
 *   2. fn_cash_hourly_table_admit and fn_cash_hourly_call_admissible checked
 *      only currently seated humans, not fn_cash_table_holds_its_human, so an
 *      emptied table inside its 30-60 min human wait was refused refills at cap.
 *   3. fn_cash_hourly_feeder_admissible let a 4th+ (deep) feeder steal a newly
 *      expired floor-pacing slot 0.4 s after expiry before the 30 s Horse fleet
 *      beat could wake up and start dormant first-three-tables games.
 *
 * Behaviour is proved natively by
 * scripts/ci/test-cash-doors-honour-dwell-pool-and-rank-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261202040731_cash_doors_honour_dwell_pool_packing_and_first_three_tables.sql'
);

describe('every cash door honours human wait, pool packing and first-three-tables order', () => {
  it('enforces Lightning pool packing at both authoritative buy-in and seat-call doors', () => {
    expect(MIGRATION).toContain(
      "IF NOT coalesce(funded_move,false) AND public.fn_lightning_pool_prefers_another_table(p_table_id) THEN\n  RAISE EXCEPTION 'cash_hourly_lightning_pool_prefers_fuller' USING ERRCODE='42501'; END IF;"
    );
    expect(MIGRATION).toContain(
      'WHEN public.fn_lightning_pool_prefers_another_table(p_table_id) THEN false'
    );
  });

  it('honours fn_cash_table_holds_its_human at both buy-in and seat-call doors', () => {
    expect(MIGRATION).toContain(
      'OR public.fn_cash_table_holds_its_human(p_table_id, now_at) INTO human;'
    );
    expect(MIGRATION).toContain('OR public.fn_cash_table_holds_its_human(p_table_id) THEN true');
  });

  it('makes a 4th+ feeder yield one fleet cycle (45 s) to dormant first-three-tables games', () => {
    expect(MIGRATION).toContain('AND NOT (nt.ordinal > 3');
    expect(MIGRATION).toContain("AND pc.next_open_at > clock_timestamp() - interval '45 seconds')");
    expect(MIGRATION).toContain('WHERE NOT c.occupied AND NOT c.deep AND c.yields)))');
  });

  it('pins all three predecessors and probes every rewritten function before commit', () => {
    expect(MIGRATION).toContain("RAISE EXCEPTION 'cash_doors_hardening_predecessor_changed:%'");
    expect(MIGRATION).toContain("'d0ff7cc8b079365dec2be6606d51dab8'");
    expect(MIGRATION).toContain("'e5d70d463c0cea77bb18fad28e478d96'");
    expect(MIGRATION).toContain("'c5ea4664b7973243fd554487b6ca6605'");
    for (const fn of [
      'fn_cash_hourly_table_admit',
      'fn_cash_hourly_call_admissible',
      'fn_cash_hourly_feeder_admissible',
    ]) {
      expect(MIGRATION).toContain(`-- @probe-for: public.${fn}\nDO $probe$`);
    }
  });

  it('its native proof runs in CI and stays deterministic during quiet overnight cap hours', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-cash-doors-honour-dwell-pool-and-rank-postgres.py'
    );
    const proof = read('scripts/ci/test-cash-doors-honour-dwell-pool-and-rank-postgres.py');
    expect(proof).toContain('if c < 11:');
    expect(proof).toContain('check(c >= 11,');
  });
});
