/**
 * THE UNSCANNED TOURNAMENT WALLET WINDOW INDEX LEAVES ONLY WHILE IT IS STILL
 * UNSCANNED AND ITS REPLACEMENT STILL COVERS IT (2026-12-07, workstream W2).
 *
 * 20261207180246 drops idx_wallet_tx_club_data_tournament_user_window (618 MB,
 * zero reads since the 2026-10-04 postmaster start). This pins, from the file:
 *   - it installs only in the daily 04:00 window (wallet_transactions is hot);
 *   - it drops exactly that one index and nothing else;
 *   - every refusal (read since measured, definition moved, constraint-backed,
 *     replacement missing or changed) sits BEFORE the DROP;
 *   - the replacement it checks covers the same keys, a superset INCLUDE and
 *     the dropped predicate as one arm of its OR.
 * The native proof is scripts/ci/test-unscanned-wallet-window-index-drop.sh.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  declaresMaintenanceWindow,
  validateWindowMigration,
} from '../../scripts/ci/maintenance-window-migrations.mjs';

const FILE = '20261207180246_unscanned_tournament_wallet_window_index_leaves_wallet_trans.sql';
const sql = readFileSync(resolve(__dirname, '../../supabase/migrations', FILE), 'utf8');
const DROP = 'DROP INDEX IF EXISTS public.idx_wallet_tx_club_data_tournament_user_window;';

describe('20261207180246 unscanned wallet window index drop', () => {
  it('installs only in the daily window and declares its hot relation', () => {
    expect(declaresMaintenanceWindow(sql)).toBe(true);
    expect(validateWindowMigration(FILE, sql, { preamble: [] })).toBe(true);
    expect(sql).toMatch(/^-- @locks: public\.wallet_transactions$/m);
  });

  it('drops exactly one index and nothing else', () => {
    const drops = [...sql.matchAll(/^\s*DROP\s+\w+.*$/gim)].map((m) => m[0].trim());
    expect(drops).toEqual([DROP]);
    const code = sql.replace(/'(?:[^']|'')*'/g, "''").replace(/^--.*$/gm, '');
    expect(code).not.toMatch(
      /CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|TABLE|INDEX)|\bALTER\s+TABLE\b|\bCONCURRENTLY\b/i
    );
  });

  it('refuses before the drop on every changed premise', () => {
    const at = sql.indexOf(DROP);
    for (const refusal of [
      'tournament_wallet_window_index_now_used',
      'tournament_wallet_window_index_changed',
      'tournament_wallet_window_index_backs_a_constraint',
      'tournament_wallet_window_replacement_missing',
      'tournament_wallet_window_replacement_changed',
    ]) {
      const i = sql.indexOf(refusal);
      expect(i, refusal).toBeGreaterThan(0);
      expect(i, refusal).toBeLessThan(at);
    }
    expect(sql).toContain('s.idx_scan > 0');
    expect(sql).toContain('i.indisvalid AND i.indisready AND i.indislive');
  });

  it('checks a replacement that covers the dropped index', () => {
    const cover =
      sql.match(/'(CREATE INDEX idx_wallet_tx_club_data_player_window [^\n]+)' THEN/)?.[1] ?? '';
    const target =
      sql.match(
        /'(CREATE INDEX idx_wallet_tx_club_data_tournament_user_window [^\n]+)' THEN/
      )?.[1] ?? '';
    expect(cover).toContain('btree (user_id, created_at)');
    expect(target).toContain('btree (user_id, created_at)');
    for (const col of ['category', 'amount', 'related_entity_id']) {
      expect(cover).toMatch(new RegExp(`INCLUDE \\([^)]*\\b${col}\\b`));
    }
    const targetPred = target.slice(target.indexOf('WHERE ') + 'WHERE '.length);
    expect(cover).toContain(` OR ${targetPred})`);
  });
});
