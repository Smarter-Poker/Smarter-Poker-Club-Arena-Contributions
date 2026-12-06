import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// @ts-expect-error plain ESM helper shared with scripts/ci/migration-guards-before-merge.mjs
import {
  HOT_BACKFILL_TABLES,
  BACKFILL_GUARD_NAME,
  backfillExemptionAnnotation,
  unbatchedHotTableBackfillFindings,
} from '../../scripts/ci/migration-unbatched-backfill-guard.mjs';
// @ts-expect-error plain ESM module
import { verdict } from '../../scripts/ci/migration-guards-before-merge.mjs';

const ROOT = resolve(__dirname, '../..');
const MIG_DIR = join(ROOT, 'supabase/migrations');

describe('unbatched hot-table backfill guard before merge', () => {
  it('covers all production hot tables verified against supabase-schema-manifest.json', () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'scripts/ci/supabase-schema-manifest.json'), 'utf8')
    ) as { tables: string[] };
    const manifestTables = new Set(manifest.tables);

    const productionHotTables = [
      'chip_ledger',
      'profiles',
      'table_seats',
      'hand_history',
      'hand_histories',
      'rakeback_period_payouts',
      'rakeback_periods',
      'rakeback_daily_user',
      'rakeback_distributions',
    ] as const;

    for (const table of productionHotTables) {
      expect(HOT_BACKFILL_TABLES, `${table} in HOT_BACKFILL_TABLES`).toContain(table);
      expect(manifestTables.has(table), `${table} exists in supabase-schema-manifest.json`).toBe(
        true
      );
    }

    // Explicitly pin hand_history (singular) and rakeback_period_payouts for unbatched UPDATE and INSERT ... SELECT
    for (const table of ['hand_history', 'rakeback_period_payouts'] as const) {
      const upd = unbatchedHotTableBackfillFindings(
        `BEGIN;\nUPDATE public.${table} SET updated_at = now();\nCOMMIT;\n`
      );
      expect(upd.findings, `unbatched UPDATE on ${table}`).toHaveLength(1);
      expect(upd.findings[0]).toMatchObject({ kind: 'update', table: `public.${table}` });

      const ins = unbatchedHotTableBackfillFindings(
        `BEGIN;\nINSERT INTO public.audit_copy (id) SELECT id FROM public.${table};\nCOMMIT;\n`
      );
      expect(ins.findings, `unbatched INSERT ... SELECT from ${table}`).toHaveLength(1);
      expect(ins.findings[0]).toMatchObject({ kind: 'insert-select', table: `public.${table}` });
    }
  });

  it.each(HOT_BACKFILL_TABLES)(
    'refuses unbounded full-table UPDATE on hot table %s (top-level and inside DO block)',
    (table) => {
      const topLevel = `BEGIN;\nUPDATE public.${table} SET updated_at = now();\nCOMMIT;\n`;
      const r1 = unbatchedHotTableBackfillFindings(topLevel);
      expect(r1.findings).toHaveLength(1);
      expect(r1.findings[0]).toMatchObject({
        guard: BACKFILL_GUARD_NAME,
        kind: 'update',
        table: `public.${table}`,
      });

      const inDo = `BEGIN;\nDO $backfill$\nBEGIN\n  UPDATE "${table}" SET updated_at = now();\nEND $backfill$;\nCOMMIT;\n`;
      const r2 = unbatchedHotTableBackfillFindings(inDo);
      expect(r2.findings).toHaveLength(1);
      expect(r2.findings[0]).toMatchObject({ kind: 'update', table: `public.${table}` });
    }
  );

  it('catches sneaky unbounded UPDATEs (subquery WHERE, FROM without WHERE, tautology WHERE true / 1=1)', () => {
    const cases: Array<[string, string]> = [
      [
        'WHERE only inside SET scalar subquery',
        `BEGIN;\nUPDATE public.profiles SET club_id = (SELECT id FROM public.clubs WHERE slug = 'main');\nCOMMIT;\n`,
      ],
      [
        'UPDATE ... FROM without outer WHERE',
        `BEGIN;\nUPDATE public.rakeback_payouts rp SET status = 'paid' FROM public.clubs c;\nCOMMIT;\n`,
      ],
      [
        'tautology WHERE true',
        `BEGIN;\nUPDATE public.table_seats SET is_sitting_out = false WHERE true;\nCOMMIT;\n`,
      ],
      [
        'tautology WHERE (1 = 1)',
        `BEGIN;\nUPDATE public.chip_ledger SET description = 'x' WHERE (1 = 1);\nCOMMIT;\n`,
      ],
    ];
    for (const [label, sql] of cases) {
      const r = unbatchedHotTableBackfillFindings(sql);
      expect(r.findings, label).toHaveLength(1);
      expect(r.findings[0].kind, label).toBe('update');
    }
  });

  it('refuses unbounded INSERT ... SELECT reading from or writing to hot tables (direct, CTE, or subquery)', () => {
    const badCases: Array<[string, string, string]> = [
      [
        'INSERT INTO hot table SELECT FROM another table without WHERE/LIMIT',
        `BEGIN;\nINSERT INTO public.rakeback_ledger (user_id, amount) SELECT user_id, amount FROM public.rakeback_staging;\nCOMMIT;\n`,
        'public.rakeback_ledger',
      ],
      [
        'INSERT INTO archive SELECT FROM hot table chip_ledger without WHERE/LIMIT',
        `BEGIN;\nINSERT INTO public.audit_snapshot (id, amount) SELECT id, amount FROM public.chip_ledger;\nCOMMIT;\n`,
        'public.chip_ledger',
      ],
      [
        'INSERT ... SELECT reading hot table via unbounded CTE',
        `BEGIN;\nWITH raw AS (SELECT id, user_id FROM public.hand_histories)\nINSERT INTO public.hand_rollup (id, user_id) SELECT id, user_id FROM raw;\nCOMMIT;\n`,
        'public.hand_histories',
      ],
      [
        'INSERT ... SELECT reading hot table via unbounded subquery',
        `BEGIN;\nINSERT INTO public.audit_snapshot (id) SELECT s.id FROM (SELECT id FROM public.profiles) s;\nCOMMIT;\n`,
        'public.profiles',
      ],
      [
        'INSERT ... SELECT inside DO block without WHERE/LIMIT',
        `BEGIN;\nDO $$\nBEGIN\n  INSERT INTO public.rakeback_payouts (user_id, amount)\n  SELECT user_id, amount FROM public.temp_payouts;\nEND $$;\nCOMMIT;\n`,
        'public.rakeback_payouts',
      ],
    ];
    for (const [label, sql, expectedTable] of badCases) {
      const r = unbatchedHotTableBackfillFindings(sql);
      expect(r.findings, label).toHaveLength(1);
      expect(r.findings[0], label).toMatchObject({
        kind: 'insert-select',
        table: expectedTable,
      });
    }
  });

  it('allows bounded UPDATE / INSERT ... SELECT (WHERE, LIMIT, FETCH FIRST, cursor, VALUES, bounded CTE, inline VALUES join)', () => {
    const okCases: Array<[string, string]> = [
      [
        'UPDATE with WHERE predicate',
        `BEGIN;\nUPDATE public.profiles SET tier = 'vip' WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;\nCOMMIT;\n`,
      ],
      [
        'UPDATE with WHERE CURRENT OF cursor',
        `BEGIN;\nDO $$\nDECLARE cur CURSOR FOR SELECT id FROM public.profiles WHERE tier IS NULL LIMIT 500;\nBEGIN\n  UPDATE public.profiles SET tier = 'standard' WHERE CURRENT OF cur;\nEND $$;\nCOMMIT;\n`,
      ],
      [
        'batched CTE UPDATE with WHERE join',
        `BEGIN;\nWITH batch AS (SELECT id FROM public.table_seats WHERE status IS NULL LIMIT 1000)\nUPDATE public.table_seats ts SET status = 'idle' FROM batch WHERE ts.id = batch.id;\nCOMMIT;\n`,
      ],
      [
        'INSERT ... SELECT with WHERE predicate',
        `BEGIN;\nINSERT INTO public.rakeback_ledger (user_id, amount) SELECT to_entity_id, amount FROM public.chip_ledger WHERE created_at >= '2026-12-01' AND id = ANY(ARRAY['a']);\nCOMMIT;\n`,
      ],
      [
        'INSERT ... SELECT with LIMIT',
        `BEGIN;\nINSERT INTO public.audit_snapshot (id) SELECT id FROM public.chip_ledger ORDER BY id LIMIT 1000;\nCOMMIT;\n`,
      ],
      [
        'INSERT ... SELECT with FETCH FIRST',
        `BEGIN;\nINSERT INTO public.audit_snapshot (id) SELECT id FROM public.hand_histories ORDER BY id FETCH FIRST 500 ROWS ONLY;\nCOMMIT;\n`,
      ],
      [
        'INSERT ... SELECT reading bounded CTE',
        `BEGIN;\nWITH b AS (SELECT id FROM public.chip_ledger WHERE category = 'rakeback' LIMIT 500)\nINSERT INTO public.rakeback_ledger (id) SELECT id FROM b;\nCOMMIT;\n`,
      ],
      [
        'INSERT INTO hot table VALUES (...)',
        `BEGIN;\nINSERT INTO public.profiles (id, username) VALUES ('00000000-0000-4000-8000-000000000001', 'bot');\nCOMMIT;\n`,
      ],
      [
        'INSERT INTO hot table scalar SELECT without FROM',
        `BEGIN;\nINSERT INTO public.profiles (id, username) SELECT gen_random_uuid(), 'bot';\nCOMMIT;\n`,
      ],
      [
        'INSERT ... SELECT driven by inline VALUES joined to profiles',
        `BEGIN;\nINSERT INTO public.avatar_unlocks (user_id, avatar_id) SELECT p.id, v.art FROM (VALUES ('00000000-0000-4000-8000-000000000001'::uuid, 'a')) AS v(uid, art) JOIN public.profiles p ON p.id = v.uid;\nCOMMIT;\n`,
      ],
      [
        'non-hot table UPDATE / INSERT ... SELECT',
        `BEGIN;\nUPDATE public.clubs SET updated_at = now();\nINSERT INTO public.club_audit SELECT * FROM public.clubs;\nCOMMIT;\n`,
      ],
    ];
    for (const [label, sql] of okCases) {
      expect(unbatchedHotTableBackfillFindings(sql).findings, label).toEqual([]);
    }
  });

  it('ignores comments, string literals, CREATE FUNCTION/PROCEDURE, CREATE VIEW, and nested dollar quotes', () => {
    const sql = `
-- UPDATE public.profiles SET x = 1;
/* INSERT INTO public.rakeback_ledger SELECT * FROM public.chip_ledger; */
BEGIN;
CREATE OR REPLACE FUNCTION public.fn_runtime_helper() RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  UPDATE public.profiles SET updated_at = now();
  INSERT INTO public.rakeback_ledger SELECT * FROM public.chip_ledger;
END $fn$;
CREATE OR REPLACE VIEW public.v_demo AS SELECT * FROM public.chip_ledger;
DO $edit$
DECLARE v_snippet text := $lit$UPDATE public.profiles SET updated_at = now();$lit$;
BEGIN
  IF position('UPDATE public.chip_ledger SET note = 1' IN v_snippet) > 0 THEN
    NULL;
  END IF;
END $edit$;
COMMIT;
`;
    expect(unbatchedHotTableBackfillFindings(sql).findings).toEqual([]);
  });

  it('honours explicit -- @bounded-backfill: and -- @offline-budget: annotations (and refuses blank tags)', () => {
    const base = `BEGIN;\nUPDATE public.profiles SET tier = 'standard';\nCOMMIT;\n`;
    expect(unbatchedHotTableBackfillFindings(base).findings).toHaveLength(1);

    const bounded = `-- @bounded-backfill: touches only 12 seeded staging rows\n${base}`;
    expect(backfillExemptionAnnotation(bounded)).toEqual({
      tag: '@bounded-backfill',
      reason: 'touches only 12 seeded staging rows',
    });
    expect(unbatchedHotTableBackfillFindings(bounded)).toMatchObject({
      findings: [],
      exemptedBy: { tag: '@bounded-backfill' },
    });

    const offline = `-- @offline-budget: 45s approved maintenance backfill\n${base}`;
    expect(unbatchedHotTableBackfillFindings(offline)).toMatchObject({
      findings: [],
      exemptedBy: { tag: '@offline-budget' },
    });

    // Blank annotation without a reason does NOT exempt
    const blank = `-- @bounded-backfill:   \n${base}`;
    expect(backfillExemptionAnnotation(blank)).toBeNull();
    expect(unbatchedHotTableBackfillFindings(blank).findings).toHaveLength(1);
  });

  it('verdict() refuses unbatched hot-table backfills even when the empty schema copy reports installed', () => {
    const backfills = unbatchedHotTableBackfillFindings(
      `BEGIN;\nUPDATE public.profiles SET updated_at = now();\nCOMMIT;\n`
    );
    const v = verdict({ outcome: 'installed' }, { stale: [] }, { findings: [] }, backfills);
    expect(v.fail).toBe(true);
    expect(v.by).toBe('static');
    expect(v.reason).toContain('public.profiles');
    expect(v.reason).toContain('unbatched hot-table backfill guard');

    // Clean migration still passes via exact half
    const ok = verdict({ outcome: 'installed' }, { stale: [] }, { findings: [] }, { findings: [] });
    expect(ok).toEqual({ fail: false, by: 'exact' });
  });

  it('passes cleanly with zero false positives across all recent production migrations (2026-10-01 onward)', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= '20261001000000')
      .sort();
    expect(files.length).toBeGreaterThan(500);
    for (const f of files) {
      const sql = readFileSync(join(MIG_DIR, f), 'utf8');
      expect(unbatchedHotTableBackfillFindings(sql).findings, f).toEqual([]);
    }
  });
});
