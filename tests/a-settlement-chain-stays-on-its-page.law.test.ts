/**
 * LAW: A HAND'S SETTLEMENT TRANSITIONS STAY ON THEIR PAGE (2026-12-05).
 *
 * Every hand inserts one public.ca_settlements row and moves it through six
 * states in the same transaction. Production measured 235.3M updates and 0 HOT
 * updates since 2026-10-04, because idx_ca_settlements_final_updated_at put
 * `state` in an index predicate: each transition wrote a dead entry into every
 * index of the table (25 index tuples per hand). 20261205145717 drops that
 * index and sets fillfactor 50 so the chain is heap-only; 20261205145715 moves
 * its one dependent reader, sp_prune_ca_settlements, onto a cursor so the
 * kept 'failed' rows at the old end of updated_at are read once.
 *
 * These pins keep the next agent from re-adding an index on a column the
 * transitions change, and from putting the prune back on a scan from the
 * oldest row. Native proof (HOT counts, WAL, prune shapes):
 * scripts/ci/test-settlement-chain-stays-on-its-page-postgres.py.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const files = fs
  .readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const read = (suffix: string): string => {
  const hit = files.filter((f) => f.endsWith(suffix));
  expect(hit, suffix).toHaveLength(1);
  return fs.readFileSync(path.join(MIGRATIONS, hit[0]), 'utf8');
};
const code = (sql: string): string =>
  sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

const PRUNE = read('20261205145715_settlement_prune_reads_each_row_once.sql');
const CHAIN = read('20261205145717_settlement_transitions_stay_on_their_page.sql');
const CHANGING = ['state', 'totals', 'error_detail'];

describe("a hand's settlement transitions stay on their page", () => {
  it('drops the state-predicate index in the 04:00 window, after the cursor prune is installed', () => {
    expect(
      CHAIN.startsWith('-- @install-window: daily-maintenance\n-- @locks: public.ca_settlements\n')
    ).toBe(true);
    const body = code(CHAIN);
    expect(body).toContain('DROP INDEX IF EXISTS public.idx_ca_settlements_final_updated_at;');
    expect(body).toContain('ALTER TABLE public.ca_settlements SET (fillfactor = 50);');
    expect(body.indexOf('SETTLEMENT_PRUNE_NOT_ON_CURSOR')).toBeLessThan(body.indexOf('DROP INDEX'));
    expect(body).toContain('SETTLEMENT_CHAIN_NOT_HOT');
    expect(body.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(body.match(/^COMMIT;$/gm)).toHaveLength(1);
  });

  it('no later migration indexes a column the settlement transitions change', () => {
    const later = files.filter((f) => f > '20261205145717');
    for (const f of later) {
      const body = code(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
      for (const m of body.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX[\s\S]*?\bON\s+(?:ONLY\s+)?(?:public\.)?ca_settlements\b([\s\S]*?);/gi
      )) {
        for (const col of CHANGING) {
          expect(new RegExp(`\\b${col}\\b`).test(m[1]), `${f} indexes ca_settlements.${col}`).toBe(
            false
          );
        }
      }
    }
  });

  it('the prune reads past a cursor, keeps the hand_stacks-only rule and moves the cursor to the last row read', () => {
    const body = code(PRUNE);
    expect(PRUNE).toMatch(
      /^-- @replaces-md5: public\.sp_prune_ca_settlements\(integer,integer\)=[0-9a-f]{32}$/m
    );
    expect(body).toContain('FROM smarter_private.ca_settlements_prune_cursor c');
    expect(body).toContain('(s.updated_at, s.id) > (v_after_at, v_after_id)');
    expect(body).toContain('ORDER BY s.updated_at, s.id');
    expect(body).toContain("AND s.settlement_type = 'hand_stacks'");
    expect(body).toContain("AND s.state = 'final'");
    expect(body).toContain('p_retain_days < 7');
    expect(body).toContain('public.fn_platform_frozen()');
    expect(body).toContain('SET scanned_through_at = v_last_at');
    expect(body).not.toMatch(/REFERENCES/i);
  });

  it('the native proof runs on every change to either file', () => {
    const wf = fs.readFileSync(
      path.join(process.cwd(), '.github/workflows/settlement-chain-stays-on-its-page.yml'),
      'utf8'
    );
    expect(wf).toContain('scripts/ci/test-settlement-chain-stays-on-its-page-postgres.py');
    expect(wf).toContain('20261205145715_settlement_prune_reads_each_row_once.sql');
    expect(wf).toContain('20261205145717_settlement_transitions_stay_on_their_page.sql');
    expect(wf).not.toMatch(/^\s*schedule:/m);
  });
});
