import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  'supabase/migrations/20261207181150_spin_health_reads_a_days_adjustments_by_index.sql',
  'utf8'
);

describe('spin health reads a day of adjustments by index', () => {
  it('builds the partial index online, before the transaction', () => {
    const build = sql.indexOf(
      "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_spin_reserve_ledger_adjustment_time ON public.spin_reserve_ledger USING btree (created_at) WHERE (kind = 'adjustment'::text);"
    );
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(sql.indexOf('\nBEGIN;'));
  });

  it('refuses an invalid leftover', () => {
    expect(sql).toContain('i.indisvalid AND i.indisready AND i.indislive');
  });
});
