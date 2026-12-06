/**
 * LAW: A MIGRATION INSTALL WAITS OUT A BACKUP EXPORT (2026-11-09).
 *
 * Apply Merged Migration installs a merged file whenever it is dispatched.
 * Backup Engine's refresh job exports production's structure and checks the
 * export against schema evidence captured just before it. An install that
 * commits inside that export makes the copy disagree with itself and costs
 * the Backup certificate another full run, so the applier holds, inside its
 * existing bounded queue, while an export is in progress.
 *
 * What this pins:
 *   1. The hold reads only the refresh job between a successful "due" decision
 *      and the end of its export step; it never holds while the refresh is
 *      still deciding (that step waits for uninstalled merged files itself).
 *   2. The step names it reads still exist in backup-engine.yml, so renaming
 *      them cannot silently switch the hold off.
 *   3. The applier asks before anything is sent, waits out an export on its
 *      own 1500 s budget (a full export that repeats once; the queue keeps
 *      900 s, 2026-11-30), and an unreadable answer or a timeout is REFUSED with nothing
 *      sent. Nothing is retried and nothing is installed by the hold itself.
 *   4. The reader only reads (GET) GitHub; it holds no database credential.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  DUE_STEP,
  EXPORT_STEP_PREFIX,
  REFRESH_JOB,
  classifyMigrationEngineRelevance,
  countExports,
  exportInProgress,
  extractServerEngineReferences,
  isEngineInertMigration,
  shouldHoldMigrationForBackupExport,
} from '../scripts/ci/backup-export-holds-installs.mjs';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const applier = parse(read('.github/workflows/apply-merged-migration.yml')) as Record<string, any>;
const backup = parse(read('.github/workflows/backup-engine.yml')) as Record<string, any>;
const reader = read('scripts/ci/backup-export-holds-installs.mjs');

const step = (name: string, status: string, conclusion: string | null = null) => ({
  name,
  status,
  conclusion,
});
const refresh = (steps: object[], status = 'in_progress') => ({ name: REFRESH_JOB, status, steps });
const EXPORT = `${EXPORT_STEP_PREFIX} and the horse-only seed (read-only, short reads)`;

describe('a migration install waits out a Backup export', () => {
  it('holds only between a successful due decision and the end of the export', () => {
    expect(exportInProgress(refresh([step(DUE_STEP, 'in_progress')]))).toBe(false);
    expect(exportInProgress(refresh([step(DUE_STEP, 'completed', 'failure')]))).toBe(false);
    expect(
      exportInProgress(refresh([step(DUE_STEP, 'completed', 'success'), step(EXPORT, 'queued')]))
    ).toBe(true);
    expect(
      exportInProgress(
        refresh([step(DUE_STEP, 'completed', 'success'), step(EXPORT, 'in_progress')])
      )
    ).toBe(true);
    expect(exportInProgress(refresh([step(DUE_STEP, 'completed', 'success')]))).toBe(true);
    expect(
      exportInProgress(
        refresh([step(DUE_STEP, 'completed', 'success'), step(EXPORT, 'completed', 'success')])
      )
    ).toBe(false);
    // Not due: GitHub records the export step as completed/skipped.
    expect(
      exportInProgress(
        refresh([step(DUE_STEP, 'completed', 'success'), step(EXPORT, 'completed', 'skipped')])
      )
    ).toBe(false);
    expect(exportInProgress(refresh([step(DUE_STEP, 'completed', 'success')], 'completed'))).toBe(
      false
    );
    expect(exportInProgress({ name: 'certify', status: 'in_progress', steps: [] })).toBe(false);
    expect(
      countExports([
        refresh([step(DUE_STEP, 'completed', 'success')]),
        { name: 'plan', status: 'completed' },
      ])
    ).toBe(1);
  });

  it('reads step names that still exist in the Backup refresh job', () => {
    const names: string[] = (backup.jobs[REFRESH_JOB]?.steps ?? [])
      .map((s: any) => s.name)
      .filter(Boolean);
    expect(names).toContain(DUE_STEP);
    expect(names.filter((n) => n.startsWith(EXPORT_STEP_PREFIX))).toHaveLength(1);
    expect(names.indexOf(DUE_STEP)).toBeLessThan(
      names.findIndex((n) => n.startsWith(EXPORT_STEP_PREFIX))
    );
  });

  it('asks inside the bounded queue, before anything is sent, and refuses when it cannot tell', () => {
    const run: string = applier.jobs.apply.steps.find((s: any) => s.id === 'apply').run;
    const ask = run.indexOf('node scripts/ci/backup-export-holds-installs.mjs');
    expect(ask).toBeGreaterThan(run.indexOf('while :; do'));
    expect(ask).toBeLessThan(run.indexOf('node scripts/ci/apply-recorded-migration.mjs'));
    // One queue budget (900 s) and, since 2026-11-30 (incident e2b56247), one
    // export budget (1500 s) covering a full export that repeats once.
    expect(run.match(/(^|\s)deadline=\$\(\( \$\(date \+%s\) \+ 900 \)\)/g)).toHaveLength(1);
    expect(run.match(/export_deadline=\$\(\( \$\(date \+%s\) \+ 1500 \)\)/g)).toHaveLength(1);
    expect(run).toContain('[[ "$ahead" == "0" ]] && (( $(date +%s) >= export_deadline ))');
    expect(run).toContain(
      '[apply] REFUSED: could not read whether a Backup export is running. Nothing was sent'
    );
    expect(run).toContain(
      '[apply] REFUSED: a Backup export of production is still running after 1500s. Nothing was sent'
    );
    expect(run).toMatch(/\[\[ "\$exporting" == "0" \]\] && break/);
  });

  it('only reads GitHub', () => {
    expect(reader).not.toMatch(/method:\s*['"](POST|PUT|PATCH|DELETE)/);
    expect(reader).not.toMatch(/DATABASE_URL|pg\b|spawn|exec/);
  });
});

describe('engine-inert migration decoupling (Wave J)', () => {
  const realServerSrc = resolve(ROOT, 'server/src');
  const activeExportJobs = [
    refresh([step(DUE_STEP, 'completed', 'success'), step(EXPORT, 'in_progress')]),
  ];

  it('classifies non-engine promo, admin, and reporting table/function migrations as engine-inert against real server/src', () => {
    const promoAndAdminSql = `
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE IF NOT EXISTS public.promo_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_promo_campaigns_active ON public.promo_campaigns (is_active);
CREATE TABLE IF NOT EXISTS public.admin_review_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid REFERENCES auth.users(id),
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE VIEW public.reporting_promo_summary AS
  SELECT id, slug, is_active FROM public.promo_campaigns WHERE is_active = true;
CREATE OR REPLACE FUNCTION public.fn_promo_active_count()
RETURNS bigint
LANGUAGE sql
AS $$
  SELECT count(*) FROM public.promo_campaigns WHERE is_active = true;
$$;
CREATE OR REPLACE FUNCTION public.fn_promo_touch_updated()
RETURNS trigger
AS $$
BEGIN
  RETURN NEW;
END;
$$
LANGUAGE plpgsql;
CREATE TRIGGER trg_promo_campaigns_touch
  BEFORE UPDATE ON public.promo_campaigns
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_promo_touch_updated();
COMMIT;
`;
    const verdict = classifyMigrationEngineRelevance(promoAndAdminSql, {
      serverSrcDir: realServerSrc,
    });
    expect(verdict.engineInert, JSON.stringify(verdict)).toBe(true);
    expect(verdict.classification).toBe('engine-inert');
    expect(verdict.targets).toEqual(
      expect.arrayContaining(['admin_review_notes', 'promo_campaigns', 'reporting_promo_summary'])
    );
    expect(verdict.functions).toEqual(
      expect.arrayContaining(['fn_promo_active_count', 'fn_promo_touch_updated'])
    );
    expect(isEngineInertMigration(promoAndAdminSql, { serverSrcDir: realServerSrc })).toBe(true);

    // An engine-inert migration is decoupled from active Backup exports.
    const decision = shouldHoldMigrationForBackupExport(activeExportJobs, promoAndAdminSql, {
      serverSrcDir: realServerSrc,
    });
    expect(decision.hold).toBe(false);
    expect(decision.engineInert).toBe(true);
    expect(decision.activeExports).toBe(1);
  });

  it('classifies triggers on engine tables (e.g. chip_ledger) as engine-relevant and holds export', () => {
    const triggerOnChipLedger = `
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TRIGGER trg_audit_chip_ledger
  AFTER INSERT ON public.chip_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_promo_touch_updated();
COMMIT;
`;
    const verdict = classifyMigrationEngineRelevance(triggerOnChipLedger, {
      serverSrcDir: realServerSrc,
    });
    expect(verdict.engineInert).toBe(false);
    expect(verdict.classification).toBe('engine-relevant');
    expect(verdict.reasons.join(',')).toContain(
      'trigger_on_engine_or_unallowlisted_table:public.chip_ledger'
    );

    const decision = shouldHoldMigrationForBackupExport(activeExportJobs, triggerOnChipLedger, {
      serverSrcDir: realServerSrc,
    });
    expect(decision.hold).toBe(true);
    expect(decision.engineInert).toBe(false);
  });

  it('fails closed when a table is referenced by server/src/** even if it has a promo/admin prefix', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inert-server-ref-'));
    try {
      mkdirSync(join(dir, 'engine'), { recursive: true });
      writeFileSync(
        join(dir, 'engine', 'PromoReader.ts'),
        `export async function read(db: any) { return db.from('promo_live_banners').select('*'); }\n`
      );
      const scan = extractServerEngineReferences(dir);
      expect(scan.symbols.has('promo_live_banners')).toBe(true);

      const sql = `
BEGIN;
CREATE TABLE IF NOT EXISTS public.promo_live_banners (id uuid PRIMARY KEY);
COMMIT;
`;
      const verdict = classifyMigrationEngineRelevance(sql, { serverSrcDir: dir });
      expect(verdict.engineInert).toBe(false);
      expect(verdict.reasons).toContain('referenced_in_server_src:promo_live_banners');

      // Real server/src tables like chip_ledger and profiles are also detected directly.
      const realTableSql = `ALTER TABLE public.chip_ledger ADD COLUMN note text;`;
      const realVerdict = classifyMigrationEngineRelevance(realTableSql, {
        serverSrcDir: realServerSrc,
      });
      expect(realVerdict.engineInert).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed on dynamic SQL, DO blocks, SECURITY DEFINER, engine-domain tokens, and ambiguity', () => {
    const hostileCases: Array<[string, string]> = [
      [
        'dynamic EXECUTE inside function body',
        `
CREATE OR REPLACE FUNCTION public.fn_promo_dynamic()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE 'SELECT 1';
END;
$$;`,
      ],
      [
        'anonymous DO block',
        `DO $$ BEGIN INSERT INTO public.promo_campaigns(slug) VALUES ('x'); END $$;`,
      ],
      [
        'SECURITY DEFINER function',
        `
CREATE OR REPLACE FUNCTION public.fn_admin_priv()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
AS $$
  SELECT count(*) FROM public.admin_review_notes;
$$;`,
      ],
      [
        'function reading engine table',
        `
CREATE OR REPLACE FUNCTION public.fn_reporting_chips()
RETURNS bigint
LANGUAGE sql
AS $$
  SELECT count(*) FROM public.chip_ledger;
$$;`,
      ],
      [
        'promo-prefixed engine-domain table name',
        `CREATE TABLE public.promo_chip_ledger (id uuid PRIMARY KEY);`,
      ],
      ['block comment ambiguity', `/* hidden */ CREATE TABLE public.promo_x (id int);`],
      ['escape string literal', `INSERT INTO public.promo_x (slug) VALUES (E'a\\nb');`],
      ['double-quoted identifier', `CREATE TABLE public."promo_x" (id int);`],
      ['unbalanced transaction', `BEGIN; CREATE TABLE public.promo_x (id int);`],
      [
        'window annotation',
        `-- @install-window: daily-maintenance\nCREATE TABLE public.promo_x (id int);`,
      ],
    ];

    for (const [label, sql] of hostileCases) {
      const verdict = classifyMigrationEngineRelevance(sql, { serverSrcDir: realServerSrc });
      expect(verdict.engineInert, label).toBe(false);
      expect(verdict.classification, label).toBe('engine-relevant');
    }

    // Unreadable server/src fails closed.
    const missingSrc = classifyMigrationEngineRelevance(
      `CREATE TABLE public.promo_ok (id uuid PRIMARY KEY);`,
      { serverSrcDir: '/nonexistent/path/server/src' }
    );
    expect(missingSrc.engineInert).toBe(false);
    expect(missingSrc.reasons).toContain('server_src_unreadable');

    // Missing migration SQL during active export fails closed (hold = true).
    const missingSqlDecision = shouldHoldMigrationForBackupExport(activeExportJobs, null);
    expect(missingSqlDecision.hold).toBe(true);
  });

  it('supports --classify CLI mode without affecting default GitHub export count mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inert-cli-'));
    try {
      const sqlFile = join(dir, '20261205120000_promo_banners.sql');
      writeFileSync(
        sqlFile,
        `BEGIN;\nCREATE TABLE IF NOT EXISTS public.promo_banners (id uuid PRIMARY KEY);\nCOMMIT;\n`
      );
      const res = spawnSync(
        process.execPath,
        [
          resolve(ROOT, 'scripts/ci/backup-export-holds-installs.mjs'),
          '--classify',
          sqlFile,
          '--server-src',
          realServerSrc,
        ],
        { encoding: 'utf8', timeout: 15_000 }
      );
      expect(res.status, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.engineInert).toBe(true);
      expect(parsed.classification).toBe('engine-inert');
      expect(parsed.targets).toEqual(['promo_banners']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
