/**
 * LAW: A HAND SETTLEMENT ROW IS WRITTEN TWICE, NOT SEVEN TIMES (2026-12-05).
 *
 * fn_ca_settle_hand_stacks_absolute used to walk its ca_settlements row
 * through six states inside the hand's own subtransaction, a new row version
 * (and WAL record) each time, although no other session can ever see an
 * intermediate state. 20261205191108 records the walk as one guarded update
 * to 'final', and fn_ca_settlement_transition_guard admits that one forward
 * jump only for the row the settlement core names in a transaction-local
 * setting. Native proof: scripts/ci/test-a-hand-settlement-is-written-once.py.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const files = fs
  .readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const SHIPPED = fs.readFileSync(
  path.join(
    MIGRATIONS,
    files.find((f) => f.endsWith('_a_hand_settlement_is_written_once_not_seven_times.sql'))!
  ),
  'utf8'
);

describe('a hand settlement is written once', () => {
  it('replaces every forward transition with one final update, guarded as the chain was', () => {
    for (const step of [
      'locked_for_calculation',
      'validated',
      'ledger_posted',
      'post_commit_verified',
    ]) {
      expect(SHIPPED).toContain(
        `UPDATE public.ca_settlements SET state='${step}' WHERE id = v_ca_id`
      );
    }
    expect(SHIPPED).toContain(
      "PERFORM set_config('app.ca_settlement_one_write', v_ca_id::text, true);"
    );
    expect(SHIPPED).toContain("PERFORM set_config('app.ca_settlement_one_write', '', true);");
    expect(SHIPPED).toContain("totals = CASE WHEN state IN ('open','locked_for_calculation')");
    expect(SHIPPED).toMatch(/c_pre CONSTANT text := '[0-9a-f]{32}'/);
    expect(SHIPPED).toMatch(/c_post CONSTANT text := '[0-9a-f]{32}'/);
  });

  it('the guard admits the jump only for the named row and keeps final immutable', () => {
    const guard = SHIPPED.slice(
      SHIPPED.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_settlement_transition_guard()'),
      SHIPPED.indexOf('DO $subs$')
    );
    expect(guard.indexOf("IF OLD.state = 'final' THEN")).toBeLessThan(
      guard.indexOf('app.ca_settlement_one_write')
    );
    expect(guard.indexOf("IF OLD.state = 'failed' THEN")).toBeLessThan(
      guard.indexOf('app.ca_settlement_one_write')
    );
    expect(guard).toContain("current_setting('app.ca_settlement_one_write', true) = OLD.id::text");
    expect(guard).toContain('IF ord_old IS NULL OR ord_new IS NULL OR ord_new <> ord_old + 1 THEN');
  });

  it('no later migration puts the per-hand transitions back', () => {
    const later = files.filter((f) => f.slice(0, 14) > '20261205191108');
    for (const f of later) {
      const body = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
      expect(body.includes("SET state='locked_for_calculation' WHERE id = v_ca_id"), f).toBe(false);
    }
  });
});
