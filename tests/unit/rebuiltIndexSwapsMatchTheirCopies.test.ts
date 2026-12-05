/**
 * A REBUILT INDEX SWAP NEVER DROPS AN ORIGINAL WITHOUT ITS EXACT COPY
 * (2026-12-05, Supabase cost programme round 2, lane storage-reclaim).
 *
 * 20261205150335 builds compact copies of three bloated indexes CONCURRENTLY
 * (<index>_rebuilt); 20261205150337 and 20261205150338 drop each original in
 * the 04:00 window and rename its copy to the original name. Readers find
 * these indexes by name AND definition (riverAcceptedWindow.ts, the
 * settlement-attribution preflights), so a copy whose definition drifted
 * from its original would silently change a hand-path plan, and a swap that
 * dropped before checking its copy would leave a live table without the
 * index. This pins, from the files themselves:
 *   - every preamble copy is CREATE INDEX CONCURRENTLY IF NOT EXISTS of the
 *     exact definition the swap file expects (same table, same keys);
 *   - every swap file is a window migration, checks the copy VALID and exact
 *     BEFORE its DROP, and renames the copy to the dropped name;
 *   - the unused-index drop and the empty-archive reindex refuse instead of
 *     acting when what was measured is no longer true.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitConcurrentPreamble } from '../../scripts/ci/migration-concurrent-preamble.mjs';
import {
  declaresMaintenanceWindow,
  validateWindowMigration,
} from '../../scripts/ci/maintenance-window-migrations.mjs';

const MIG = resolve(__dirname, '../../supabase/migrations');
const read = (f: string) => readFileSync(resolve(MIG, f), 'utf8');

const COPIES = '20261205150335_rebuilt_copies_of_bloated_hand_and_horse_indexes.sql';
const SWAPS: Record<string, { schema: string; table: string; tail: string }[]> = {
  '20261205150337_hand_atomic_commit_indexes_swap_to_their_rebuilt_copies.sql': [
    {
      schema: 'public',
      table: 'hand_atomic_commits',
      tail: 'USING btree (hand_number) INCLUDE (hand_id, table_id)',
    },
    {
      schema: 'public',
      table: 'hand_atomic_commits',
      tail: 'USING btree (committed_at, hand_id)',
    },
  ],
  '20261205150338_horse_statistics_scope_index_swaps_to_its_rebuilt_copy.sql': [
    {
      schema: 'smarter_private',
      table: 'horse_adaptive_statistics',
      tail: 'USING btree (actor_key, scope_key, partition, origin, observed_at_ms)',
    },
  ],
};
const NAMES: Record<string, string[]> = {
  '20261205150337_hand_atomic_commit_indexes_swap_to_their_rebuilt_copies.sql': [
    'idx_hand_atomic_commit_identity',
    'horse_accepted_window_time',
  ],
  '20261205150338_horse_statistics_scope_index_swaps_to_its_rebuilt_copy.sql': [
    'horse_adaptive_statistics_scope',
  ],
};
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('rebuilt index copies and their window swaps agree', () => {
  const copies = splitConcurrentPreamble(read(COPIES));

  it('builds every copy online, outside the transaction, through the sanctioned preamble', () => {
    expect(copies.ok).toBe(true);
    if (!copies.ok) return;
    expect(copies.indexes.map((i) => i.name).sort()).toEqual(
      Object.values(NAMES)
        .flat()
        .map((n) => `${n}_rebuilt`)
        .sort()
    );
  });

  for (const [file, specs] of Object.entries(SWAPS)) {
    const sql = read(file);
    NAMES[file].forEach((name, k) => {
      const spec = specs[k];
      it(`${name}: the copy is the original's exact definition`, () => {
        if (!copies.ok) throw new Error(copies.reason);
        const ix = copies.indexes.find((i) => i.name === `${name}_rebuilt`);
        expect(ix?.schema).toBe(spec.schema);
        expect(ix?.table).toBe(spec.table);
        expect(squash(ix!.statement)).toBe(
          squash(
            `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name}_rebuilt ON ${spec.schema}.${spec.table} ${spec.tail};`
          )
        );
      });
      it(`${name}: the swap checks the copy before it drops, then renames it`, () => {
        const check = sql.indexOf('swap_copy_not_ready');
        const drop = sql.indexOf(`DROP INDEX ${spec.schema}.${name};`);
        const rename = sql.indexOf(`ALTER INDEX ${spec.schema}.${name}_rebuilt RENAME TO ${name};`);
        expect(check).toBeGreaterThan(0);
        expect(drop).toBeGreaterThan(check);
        expect(rename).toBeGreaterThan(drop);
        expect(sql).toContain('indisvalid AND i.indisready AND i.indislive');
      });
    });
    it(`${file} installs only in the daily window`, () => {
      expect(declaresMaintenanceWindow(sql)).toBe(true);
      expect(validateWindowMigration(file, sql, { preamble: [] })).toBe(true);
    });
  }

  it('the unused-index drop refuses if the planner has started reading it', () => {
    const f = '20261205150336_unused_cash_opportunity_index_leaves_ca_hand_facts.sql';
    const sql = read(f);
    expect(declaresMaintenanceWindow(sql)).toBe(true);
    expect(validateWindowMigration(f, sql, { preamble: [] })).toBe(true);
    expect(sql.indexOf('s.idx_scan > 0')).toBeGreaterThan(0);
    expect(sql.indexOf('s.idx_scan > 0')).toBeLessThan(
      sql.indexOf('DROP INDEX IF EXISTS public.idx_ca_hand_facts_user_cash_opportunities;')
    );
  });

  it('the archive reindex refuses when the table holds rows', () => {
    const sql = read('20261205150334_empty_launch_archive_index_returns_its_space.sql');
    expect(declaresMaintenanceWindow(sql)).toBe(false);
    const guard = sql.indexOf('launch_archive_not_empty');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(
      sql.indexOf('REINDEX INDEX public.ca_launch_accounting_archives_pkey;')
    );
    expect(sql).not.toMatch(/\bDELETE\b|\bTRUNCATE\b/i);
  });
});
