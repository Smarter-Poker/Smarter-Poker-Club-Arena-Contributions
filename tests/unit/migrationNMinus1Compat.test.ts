import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
// @ts-expect-error plain ESM helper
import {
  extractBreakingDdlOps,
  checkMigrationNMinus1Compat,
  buildServingReferenceIndex,
  isNMinus1SafeAnnotated,
} from '../../scripts/ci/check-migration-n-minus-1-compat.mjs';

const ROOT = resolve(__dirname, '../..');

function makeIndex(files: Record<string, string>) {
  return buildServingReferenceIndex(
    Object.entries(files).map(([path, content]) => ({ path, content }))
  );
}

describe('N-1 serving-engine & window-migration backward-compatibility guard', () => {
  const servingIndex = makeIndex({
    'server/src/engine/HandRecorder.ts': `
      export async function saveHand(db: any) {
        await db.from('hand_history').insert({ table_id: 1, pot_total: 100, status: 'done' });
        await db.rpc('fn_record_hand_result', { p_id: 1 });
      }
    `,
    'server/src/engine/TableService.ts': `
      export async function loadTable(db: any) {
        // comment mentioning legacy_removed_table should never trigger a false positive
        return db.from('tables').select('id, max_players, status');
      }
    `,
    'src/services/walletService.ts': `
      export async function fetchWallet(supabase: any) {
        return supabase.rpc('fn_client_wallet_summary', {});
      }
    `,
  });

  it('refuses DROP TABLE when the table is still referenced by server/src or src', () => {
    const sql = 'BEGIN;\nDROP TABLE IF EXISTS public.hand_history;\nCOMMIT;\n';
    const res = checkMigrationNMinus1Compat('20261128010000_drop_hh.sql', sql, servingIndex);
    expect(res.ok).toBe(false);
    expect(res.violations).toHaveLength(1);
    expect(res.violations[0]).toMatchObject({
      kind: 'DROP_TABLE',
      target: 'public.hand_history',
    });
    expect(res.violations[0].references).toContain('server/src/engine/HandRecorder.ts');
  });

  it('refuses DROP COLUMN, ALTER COLUMN TYPE, RENAME COLUMN, and RENAME TABLE on serving tables', () => {
    const cases: Array<[string, string]> = [
      ['BEGIN;\nALTER TABLE public.tables DROP COLUMN status;\nCOMMIT;\n', 'DROP_COLUMN'],
      [
        'BEGIN;\nALTER TABLE public.hand_history ALTER COLUMN pot_total TYPE bigint;\nCOMMIT;\n',
        'ALTER_COLUMN_TYPE',
      ],
      [
        'BEGIN;\nALTER TABLE public.tables RENAME COLUMN max_players TO seat_cap;\nCOMMIT;\n',
        'RENAME_COLUMN',
      ],
      ['BEGIN;\nALTER TABLE public.tables RENAME TO poker_tables;\nCOMMIT;\n', 'RENAME_TABLE'],
    ];
    for (const [sql, expectedKind] of cases) {
      const res = checkMigrationNMinus1Compat('20261128010001_break.sql', sql, servingIndex);
      expect(res.ok, expectedKind).toBe(false);
      expect(res.violations[0].kind).toBe(expectedKind);
    }
  });

  it('refuses DROP FUNCTION when referenced in server/src or shared src RPC callers', () => {
    const serverDrop =
      'BEGIN;\nDROP FUNCTION IF EXISTS public.fn_record_hand_result(uuid);\nCOMMIT;\n';
    const r1 = checkMigrationNMinus1Compat('20261128010002_drop_fn.sql', serverDrop, servingIndex);
    expect(r1.ok).toBe(false);
    expect(r1.violations[0]).toMatchObject({
      kind: 'DROP_FUNCTION',
      target: 'public.fn_record_hand_result',
    });

    const clientDrop = 'BEGIN;\nDROP FUNCTION public.fn_client_wallet_summary();\nCOMMIT;\n';
    const r2 = checkMigrationNMinus1Compat('20261128010003_drop_rpc.sql', clientDrop, servingIndex);
    expect(r2.ok).toBe(false);
    expect(r2.violations[0].references).toContain('src/services/walletService.ts');
  });

  it('refuses ADD COLUMN NOT NULL without DEFAULT on a table referenced by N-1 serving code', () => {
    const sql =
      'BEGIN;\nALTER TABLE public.hand_history ADD COLUMN rake_bucket text NOT NULL;\nCOMMIT;\n';
    const res = checkMigrationNMinus1Compat('20261128010004_not_null.sql', sql, servingIndex);
    expect(res.ok).toBe(false);
    expect(res.violations[0]).toMatchObject({
      kind: 'ADD_COLUMN_NOT_NULL_NO_DEFAULT',
      target: 'public.hand_history.rake_bucket',
    });
  });

  it('checks daily-maintenance window migrations as strictly as ordinary migrations (rollback safety)', () => {
    const windowSql = [
      '-- @install-window: daily-maintenance',
      '-- @locks: public.tables',
      'BEGIN;',
      'ALTER TABLE public.tables DROP COLUMN max_players;',
      'COMMIT;',
    ].join('\n');
    const res = checkMigrationNMinus1Compat(
      '20261128010005_window_drop.sql',
      windowSql,
      servingIndex
    );
    expect(res.ok).toBe(false);
    expect(res.violations[0].kind).toBe('DROP_COLUMN');
  });

  it('handles multi-action ALTER TABLE statements and catches breaking clauses alongside safe ones', () => {
    const sql = `BEGIN;
ALTER TABLE public.tables
  ADD COLUMN safe_nullable text,
  ADD COLUMN safe_default integer NOT NULL DEFAULT 0,
  DROP COLUMN IF EXISTS status;
COMMIT;`;
    const ops = extractBreakingDdlOps(sql);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ kind: 'DROP_COLUMN', table: 'tables', column: 'status' });
    const res = checkMigrationNMinus1Compat('20261128010006_multi.sql', sql, servingIndex);
    expect(res.ok).toBe(false);
  });

  it('allows safe expand-and-contract migrations and unreferenced/temp objects', () => {
    const safeCases = [
      'BEGIN;\nALTER TABLE public.tables ADD COLUMN next_flag boolean;\nCOMMIT;\n',
      'BEGIN;\nALTER TABLE public.tables ADD COLUMN next_flag boolean NOT NULL DEFAULT false;\nCOMMIT;\n',
      "BEGIN;\nALTER TABLE public.tables ADD COLUMN next_flag text DEFAULT 'ok' NOT NULL;\nCOMMIT;\n",
      'BEGIN;\nALTER TABLE public.tables ADD COLUMN computed int GENERATED ALWAYS AS (1) STORED NOT NULL;\nCOMMIT;\n',
      'BEGIN;\nCREATE OR REPLACE FUNCTION public.fn_record_hand_result(p_id int) RETURNS void LANGUAGE sql AS $$ SELECT 1; $$;\nCOMMIT;\n',
      'BEGIN;\nDROP TABLE IF EXISTS public.legacy_removed_table;\nCOMMIT;\n',
      'BEGIN;\nDROP TABLE IF EXISTS pg_temp.hand_history;\nCOMMIT;\n',
      '-- DROP TABLE public.hand_history;\nBEGIN;\nSELECT 1;\nCOMMIT;\n',
    ];
    for (const sql of safeCases) {
      const res = checkMigrationNMinus1Compat('20261128010007_safe.sql', sql, servingIndex);
      expect(res.ok, sql).toBe(true);
      expect(res.violations).toEqual([]);
    }
  });

  it('honors explicit -- @n-minus-1-safe: <reason> and rejects empty reasons', () => {
    const breaking = 'BEGIN;\nALTER TABLE public.tables DROP COLUMN status;\nCOMMIT;\n';
    expect(isNMinus1SafeAnnotated(breaking)).toBe(false);
    expect(isNMinus1SafeAnnotated('-- @n-minus-1-safe: \n' + breaking)).toBe(false);
    expect(isNMinus1SafeAnnotated('-- @n-minus-1-safe: ok\n' + breaking)).toBe(false);

    const annotated =
      '-- @n-minus-1-safe: verified column unused by serving engine after phase-1 drain\n' +
      breaking;
    expect(isNMinus1SafeAnnotated(annotated)).toBe(true);
    const res = checkMigrationNMinus1Compat('20261128010008_exempt.sql', annotated, servingIndex);
    expect(res.ok).toBe(true);
    expect(res.annotatedSafe).toBe(true);
  });

  it('scans the real repository server/src and src trees cleanly', () => {
    const realIndex = buildServingReferenceIndex(ROOT);
    const dropReal = 'BEGIN;\nDROP TABLE public.hand_history;\nCOMMIT;\n';
    const res = checkMigrationNMinus1Compat('20261128010009_real.sql', dropReal, realIndex);
    expect(res.ok).toBe(false);
    expect(res.violations[0].references.length).toBeGreaterThan(0);
  });

  it('catches destructive DDL inside DO $$ ... IF / ELSIF / FOR / EXCEPTION blocks', () => {
    const idx = makeIndex({
      'server/src/engine/SeatService.ts': `
        export async function loadSeats(db: any) {
          return db.from('table_seats').select('id, stack, status');
        }
      `,
    });
    const doIfDrop = `
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1) THEN
    ALTER TABLE public.table_seats DROP COLUMN stack;
  END IF;
END $$;
COMMIT;
`;
    const r1 = checkMigrationNMinus1Compat('20261128010010_do_if_drop.sql', doIfDrop, idx);
    expect(r1.ok).toBe(false);
    expect(r1.violations).toHaveLength(1);
    expect(r1.violations[0]).toMatchObject({
      kind: 'DROP_COLUMN',
      target: 'public.table_seats.stack',
    });

    const doLoopExcept = `
BEGIN;
DO $$
DECLARE
  v_ok boolean := true;
BEGIN
  FOR r IN SELECT 1 LOOP
    ALTER TABLE public.table_seats DROP COLUMN status;
  END LOOP;
EXCEPTION WHEN others THEN
  DROP TABLE public.table_seats;
END $$;
COMMIT;
`;
    const ops = extractBreakingDdlOps(doLoopExcept);
    expect(ops.map((o: any) => o.kind)).toEqual(['DROP_COLUMN', 'DROP_TABLE']);
  });

  it('catches destructive DDL executed dynamically via EXECUTE and EXECUTE format(...)', () => {
    const execDirect = `
BEGIN;
DO $$
BEGIN
  EXECUTE 'ALTER TABLE public.tables DROP COLUMN status';
END $$;
COMMIT;
`;
    const r1 = checkMigrationNMinus1Compat(
      '20261128010011_exec_direct.sql',
      execDirect,
      servingIndex
    );
    expect(r1.ok).toBe(false);
    expect(r1.violations[0]).toMatchObject({
      kind: 'DROP_COLUMN',
      target: 'public.tables.status',
    });

    const execFormat = `
BEGIN;
DO $$
BEGIN
  EXECUTE format('ALTER TABLE %I.%I DROP COLUMN %I', 'public', 'tables', 'max_players');
END $$;
COMMIT;
`;
    const r2 = checkMigrationNMinus1Compat(
      '20261128010012_exec_format.sql',
      execFormat,
      servingIndex
    );
    expect(r2.ok).toBe(false);
    expect(r2.violations[0]).toMatchObject({
      kind: 'DROP_COLUMN',
      target: 'public.tables.max_players',
    });
  });

  it('ignores -- @n-minus-1-safe: waivers hidden inside single-quoted strings or dollar-quoted bodies', () => {
    const spoofedString = `
BEGIN;
INSERT INTO public.audit_notes (body) VALUES ('
-- @n-minus-1-safe: spoofed waiver hidden inside single-quoted literal
');
ALTER TABLE public.tables DROP COLUMN status;
COMMIT;
`;
    expect(isNMinus1SafeAnnotated(spoofedString)).toBe(false);
    const r1 = checkMigrationNMinus1Compat(
      '20261128010013_spoof_str.sql',
      spoofedString,
      servingIndex
    );
    expect(r1.ok).toBe(false);
    expect(r1.annotatedSafe).toBe(false);

    const spoofedDollar = `
BEGIN;
DO $$
BEGIN
  PERFORM $msg$
-- @n-minus-1-safe: spoofed waiver hidden inside dollar-quoted body
$msg$;
END $$;
ALTER TABLE public.tables DROP COLUMN status;
COMMIT;
`;
    expect(isNMinus1SafeAnnotated(spoofedDollar)).toBe(false);
    const r2 = checkMigrationNMinus1Compat(
      '20261128010014_spoof_dollar.sql',
      spoofedDollar,
      servingIndex
    );
    expect(r2.ok).toBe(false);
  });

  describe('two-phase NOT VALID data-constraint guard on existing tables', () => {
    it('refuses ADD CHECK without NOT VALID on existing tables (named and unnamed, even if unreferenced in TS)', () => {
      const named = `
BEGIN;
ALTER TABLE public.tables ADD CONSTRAINT tables_max_players_pos CHECK (max_players > 0);
COMMIT;
`;
      const r1 = checkMigrationNMinus1Compat('20261128020001_chk_named.sql', named, servingIndex);
      expect(r1.ok).toBe(false);
      expect(r1.violations).toHaveLength(1);
      expect(r1.violations[0]).toMatchObject({
        kind: 'ADD_CHECK_WITHOUT_NOT_VALID',
        table: 'tables',
        constraint: 'tables_max_players_pos',
        target: 'public.tables.tables_max_players_pos',
      });

      const unnamedUnref = `
BEGIN;
ALTER TABLE public.some_existing_sql_only_table ADD CHECK (amount >= 0);
COMMIT;
`;
      const r2 = checkMigrationNMinus1Compat(
        '20261128020002_chk_unnamed.sql',
        unnamedUnref,
        servingIndex
      );
      expect(r2.ok).toBe(false);
      expect(r2.violations[0]).toMatchObject({
        kind: 'ADD_CHECK_WITHOUT_NOT_VALID',
        table: 'some_existing_sql_only_table',
        target: 'public.some_existing_sql_only_table',
      });
    });

    it('refuses ADD FOREIGN KEY without NOT VALID on existing tables', () => {
      const namedFk = `
BEGIN;
ALTER TABLE public.hand_history
  ADD CONSTRAINT hand_history_table_fk
    FOREIGN KEY (table_id) REFERENCES public.tables (id) ON DELETE RESTRICT;
COMMIT;
`;
      const r1 = checkMigrationNMinus1Compat('20261128020003_fk_named.sql', namedFk, servingIndex);
      expect(r1.ok).toBe(false);
      expect(r1.violations).toHaveLength(1);
      expect(r1.violations[0]).toMatchObject({
        kind: 'ADD_FOREIGN_KEY_WITHOUT_NOT_VALID',
        table: 'hand_history',
        constraint: 'hand_history_table_fk',
      });

      const unnamedFk = `
BEGIN;
ALTER TABLE public.legacy_orders ADD FOREIGN KEY (user_id) REFERENCES public.users (id);
COMMIT;
`;
      const r2 = checkMigrationNMinus1Compat(
        '20261128020004_fk_unnamed.sql',
        unnamedFk,
        servingIndex
      );
      expect(r2.ok).toBe(false);
      expect(r2.violations[0]).toMatchObject({
        kind: 'ADD_FOREIGN_KEY_WITHOUT_NOT_VALID',
        table: 'legacy_orders',
      });
    });

    it('refuses ALTER COLUMN SET NOT NULL on existing tables/columns not added with DEFAULT in same migration', () => {
      const existingCol = `
BEGIN;
ALTER TABLE public.tables ALTER COLUMN status SET NOT NULL;
COMMIT;
`;
      const r1 = checkMigrationNMinus1Compat(
        '20261128020005_set_not_null.sql',
        existingCol,
        servingIndex
      );
      expect(r1.ok).toBe(false);
      expect(r1.violations[0]).toMatchObject({
        kind: 'ALTER_COLUMN_SET_NOT_NULL',
        table: 'tables',
        column: 'status',
        target: 'public.tables.status',
      });

      // Short form without COLUMN keyword
      const shortForm = `
BEGIN;
ALTER TABLE public.legacy_ledger ALTER amount SET NOT NULL;
COMMIT;
`;
      const r2 = checkMigrationNMinus1Compat(
        '20261128020006_set_not_null_short.sql',
        shortForm,
        servingIndex
      );
      expect(r2.ok).toBe(false);
      expect(r2.violations[0]).toMatchObject({
        kind: 'ALTER_COLUMN_SET_NOT_NULL',
        target: 'public.legacy_ledger.amount',
      });

      // Added WITHOUT DEFAULT in the same migration -> still unsafe!
      const addedWithoutDefault = `
BEGIN;
ALTER TABLE public.tables ADD COLUMN tag text;
ALTER TABLE public.tables ALTER COLUMN tag SET NOT NULL;
COMMIT;
`;
      const r3 = checkMigrationNMinus1Compat(
        '20261128020007_no_default_then_not_null.sql',
        addedWithoutDefault,
        servingIndex
      );
      expect(r3.ok).toBe(false);
      expect(r3.violations[0]).toMatchObject({
        kind: 'ALTER_COLUMN_SET_NOT_NULL',
        target: 'public.tables.tag',
      });

      // ALTER COLUMN SET DEFAULT on an existing column does NOT backfill existing NULLs -> still unsafe!
      const setDefaultThenNotNull = `
BEGIN;
ALTER TABLE public.tables ALTER COLUMN status SET DEFAULT 'idle';
ALTER TABLE public.tables ALTER COLUMN status SET NOT NULL;
COMMIT;
`;
      const r4 = checkMigrationNMinus1Compat(
        '20261128020008_set_default_not_null.sql',
        setDefaultThenNotNull,
        servingIndex
      );
      expect(r4.ok).toBe(false);
      expect(r4.violations[0].kind).toBe('ALTER_COLUMN_SET_NOT_NULL');
    });

    it('detects unsafe CHECK, FOREIGN KEY, and SET NOT NULL inside DO $$ IF blocks and dynamic EXECUTE', () => {
      const doIfConstraints = `
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pos') THEN
    ALTER TABLE public.tables ADD CONSTRAINT chk_pos CHECK (max_players > 0);
  END IF;
  IF EXISTS (SELECT 1) THEN
    EXECUTE 'ALTER TABLE public.hand_history ADD CONSTRAINT fk_tbl FOREIGN KEY (table_id) REFERENCES public.tables (id)';
    EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I SET NOT NULL', 'public', 'tables', 'status');
  END IF;
END $$;
COMMIT;
`;
      const res = checkMigrationNMinus1Compat(
        '20261128020009_do_exec_constraints.sql',
        doIfConstraints,
        servingIndex
      );
      expect(res.ok).toBe(false);
      expect(res.violations.map((v: any) => v.kind)).toEqual([
        'ADD_CHECK_WITHOUT_NOT_VALID',
        'ADD_FOREIGN_KEY_WITHOUT_NOT_VALID',
        'ALTER_COLUMN_SET_NOT_NULL',
      ]);
    });

    it('passes cleanly for two-phase NOT VALID + VALIDATE CONSTRAINT, newly created tables, newly added DEFAULT columns, and explicit waivers', () => {
      const safeTwoPhase = `
BEGIN;
ALTER TABLE public.tables
  ADD CONSTRAINT tables_max_players_pos CHECK (max_players > 0) NOT VALID;
ALTER TABLE public.hand_history
  ADD CONSTRAINT hand_history_table_fk
    FOREIGN KEY (table_id) REFERENCES public.tables (id) ON DELETE RESTRICT NOT VALID;
COMMIT;
`;
      expect(
        checkMigrationNMinus1Compat('20261128020010_not_valid.sql', safeTwoPhase, servingIndex).ok
      ).toBe(true);

      const safeValidate = `
BEGIN;
ALTER TABLE public.tables VALIDATE CONSTRAINT tables_max_players_pos;
ALTER TABLE public.hand_history VALIDATE CONSTRAINT hand_history_table_fk;
COMMIT;
`;
      expect(
        checkMigrationNMinus1Compat('20261128020011_validate.sql', safeValidate, servingIndex).ok
      ).toBe(true);

      // Newly created table earlier in the same migration (including schema-unqualified vs public.)
      const safeNewTable = `
BEGIN;
CREATE TABLE IF NOT EXISTS fresh_audit_log (
  id uuid PRIMARY KEY,
  table_id uuid,
  amount bigint
);
ALTER TABLE public.fresh_audit_log
  ADD CONSTRAINT fresh_audit_log_amount_nonneg CHECK (amount >= 0),
  ADD CONSTRAINT fresh_audit_log_tbl_fk FOREIGN KEY (table_id) REFERENCES public.tables (id),
  ALTER COLUMN amount SET NOT NULL;
COMMIT;
`;
      expect(
        checkMigrationNMinus1Compat('20261128020012_new_table.sql', safeNewTable, servingIndex).ok
      ).toBe(true);

      // Column newly added with ADD COLUMN ... DEFAULT ... in same migration (separate stmt & same stmt)
      const safeAddedDefault = `
BEGIN;
ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS variant_code text DEFAULT 'nlh';
ALTER TABLE public.tables ALTER COLUMN variant_code SET NOT NULL;
ALTER TABLE public.tables
  ADD COLUMN seat_tier smallint DEFAULT 1,
  ALTER COLUMN seat_tier SET NOT NULL;
COMMIT;
`;
      expect(
        checkMigrationNMinus1Compat(
          '20261128020013_new_col_default.sql',
          safeAddedDefault,
          servingIndex
        ).ok
      ).toBe(true);

      // DROP NOT NULL and ENABLE ROW LEVEL SECURITY are always safe
      const safeRelax = `
BEGIN;
ALTER TABLE public.tables ALTER COLUMN status DROP NOT NULL;
ALTER TABLE public.tables ENABLE ROW LEVEL SECURITY;
COMMIT;
`;
      expect(
        checkMigrationNMinus1Compat('20261128020014_drop_not_null.sql', safeRelax, servingIndex).ok
      ).toBe(true);

      // Explicit outside-string waiver passes
      const waived = `
-- @n-minus-1-safe: verified zero NULL rows on production tables and table < 3k rows in daily window
BEGIN;
ALTER TABLE public.tables ADD CONSTRAINT tables_pos CHECK (max_players > 0);
ALTER TABLE public.tables ALTER COLUMN status SET NOT NULL;
COMMIT;
`;
      const waivedRes = checkMigrationNMinus1Compat(
        '20261128020015_waived.sql',
        waived,
        servingIndex
      );
      expect(waivedRes.ok).toBe(true);
      expect(waivedRes.annotatedSafe).toBe(true);

      // Spoofed waiver inside string still fails
      const spoofedWaiver = `
BEGIN;
SELECT '-- @n-minus-1-safe: spoofed waiver inside single-quoted string';
ALTER TABLE public.tables ADD CONSTRAINT tables_pos CHECK (max_players > 0);
COMMIT;
`;
      expect(
        checkMigrationNMinus1Compat('20261128020016_spoofed.sql', spoofedWaiver, servingIndex).ok
      ).toBe(false);
    });
  });
});
