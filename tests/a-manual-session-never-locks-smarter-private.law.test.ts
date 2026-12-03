/**
 * LAW: A MANUAL SESSION NEVER LOCKS SMARTER_PRIVATE (2026-12-02, incidents
 * 77e30480, 84a55549, 153d749a, 816b36a9).
 *
 * At 22:40:25 UTC a direct postgres session probed a migration draft: DROP
 * and CREATE TRIGGER on smarter_private.hand_submission_dispositions, then a
 * 35 s query in the same transaction. The 2026-11-19 guard that refuses
 * manual DDL on a live table before its lock reads a list of public table
 * names, so it said nothing. Every hand save reads that table: 323 saves
 * queued for 38 s, 63 table engines fenced themselves and three events froze
 * for twenty minutes.
 *
 * What this pins (native proof:
 * scripts/ci/test-live-guards-reach-smarter-private-postgres.py, run by
 * manual-ddl-guard-proof.yml on PostgreSQL 16 and 17):
 *   1. smarter_private is a live SCHEMA: every relation in it, present and
 *      future, is refused manual DDL. Never a longer list of table names.
 *   2. The name reader counts only relations that exist (to_regclass), so a
 *      function named in EXECUTE FUNCTION is not mistaken for one.
 *   3. The ddl_command_end backstop covers the schema's tables, except the
 *      one a CREATE TABLE has just created.
 *   4. The public rules, the judged login role and the applier exemption are
 *      unchanged.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const MIG = read(
  'supabase/migrations/20261202233707_a_manual_session_never_locks_smarter_private.sql'
);
const code = MIG.replace(/--[^\n]*/g, ' ');
const WORKFLOW = read('.github/workflows/manual-ddl-guard-proof.yml');
const PROOF = read('scripts/ci/test-live-guards-reach-smarter-private-postgres.py');
const fn = (name: string) => {
  const at = code.indexOf(`CREATE OR REPLACE FUNCTION smarter_private.${name}(`);
  expect(at, name).toBeGreaterThan(-1);
  return code.slice(at, code.indexOf('$fn$;', at));
};

describe('a manual session never locks smarter_private', () => {
  it('is one transaction that registers the schema, not a list of its tables', () => {
    expect(MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).toContain('CREATE TABLE smarter_private.ca_live_schemas (');
    expect(code).toMatch(
      /INSERT INTO smarter_private\.ca_live_schemas \(nspname, why\) VALUES\s*\('smarter_private',/
    );
    expect(code).not.toContain('INSERT INTO smarter_private.ca_live_tables');
    expect(code).not.toMatch(/CREATE (OR REPLACE )?EVENT TRIGGER|DROP EVENT TRIGGER/);
    for (const pin of [
      'smarter_private.fn_ca_live_tables_named(text, text)=4630c764e3cbd2da20b4b87db4d5d616',
      'smarter_private.fn_ca_live_table_noop_add_columns(text)=ea1f5078960c28ec5f356275e788fc97',
      'smarter_private.fn_ca_live_tables_refuse_manual_ddl_held()=3f2250c66461cd1fe4cd373783765e47',
    ])
      expect(MIG).toContain(`-- @replaces-md5: ${pin}`);
  });

  it('names every existing relation of a live schema, and keeps the public rule byte for byte', () => {
    const body = fn('fn_ca_live_tables_named');
    expect(body).toContain('FROM smarter_private.ca_live_tables h ORDER BY h.relname');
    expect(body).toContain(
      `'("?public"?[[:space:]]*\\.[[:space:]]*)?"?' || r.relname || '"?([^a-z0-9_\\$]|\\Z)'`
    );
    expect(body).toContain('FROM smarter_private.ca_live_schemas s ORDER BY s.nspname');
    expect(body).toContain(
      `v_lead || '"?' || r.nspname || '"?[[:space:]]*\\.[[:space:]]*"?([a-z_][a-z0-9_\\$]*)"?', 'gi')`
    );
    expect(body).toContain("to_regclass(format('%I.%I', r.nspname, v_rel)) IS NOT NULL");
  });

  it('refuses a no-op ADD COLUMN IF NOT EXISTS in a live schema before its lock', () => {
    const body = fn('fn_ca_live_table_noop_add_columns');
    expect(body).toContain(
      'CONTINUE WHEN NOT EXISTS (SELECT 1 FROM smarter_private.ca_live_schemas s WHERE s.nspname = v_nsp);'
    );
    expect(body).toContain("v_oid := to_regclass(format('%I.%I', v_nsp, v_tbl));");
  });

  it('the backstop covers the live schema and exempts only the table a CREATE TABLE just made', () => {
    const body = fn('fn_ca_live_tables_refuse_manual_ddl_held');
    expect(body).toContain("IF session_user::text <> 'postgres' THEN");
    expect(body).toContain('smarter_private.fn_ca_migration_applier_claimed()');
    expect(body).toContain('JOIN smarter_private.ca_live_tables h ON h.relname = c.relname');
    expect(body).toContain('JOIN smarter_private.ca_live_schemas s ON s.nspname = n.nspname');
    expect(body).toContain("AND c.relkind IN ('r', 'p')");
    expect(body).toMatch(
      /AND NOT \(TG_TAG = 'CREATE TABLE'\s*AND c\.oid IN \(SELECT d\.objid\s*FROM pg_catalog\.pg_event_trigger_ddl_commands\(\) d/
    );
    expect(body).not.toContain('c.xmin');
  });

  it('is proved by execution on both PostgreSQL majors, the probe replayed', () => {
    expect(PROOF).toContain("'*_a_manual_session_never_locks_smarter_private.sql'");
    expect(PROOF).toContain('the 2026-12-02 probe is refused at its DROP TRIGGER, before any lock');
    expect(PROOF).toContain('no lock request was ever queued behind the live reader');
    for (const major of ['16', '17'])
      expect(WORKFLOW).toContain(
        `python3 -B scripts/ci/test-live-guards-reach-smarter-private-postgres.py --pg-bin /usr/lib/postgresql/${major}/bin`
      );
    expect(WORKFLOW).toContain("grep -q '^PASS  every smarter_private guard assertion held$'");
  });
});
