/**
 * LAW: A BACKUP EXPORT IS NEVER INVALIDATED BY OUT-OF-BAND DDL (2026-11-30).
 *
 * Backup run 46351540847 exported production from 04:15 to 04:28 UTC while
 * migrations were applied straight through the Supabase MCP (ledger versions
 * 20261130041730, 20261130042056, 20261130042451). Its schema evidence
 * compare refused twice, the certificate for 957b97ef failed, and the 04:00
 * Chicago cutover shipped nothing (incidents db5a8a84, 19214937).
 *
 * What this pins:
 *   1. The export step holds one session advisory lock before its first
 *      schema capture and releases it only when the step ends (trap EXIT), on
 *      an idle autocommit connection (psql fed from a FIFO, no pg_sleep, so
 *      no open transaction or held snapshot).
 *   2. The key the workflow takes equals smarter_private.ca_backup_export_lock_key().
 *   3. Production refuses non-temporary DDL from every governed session while
 *      another session holds it, on both ddl_command_end and sql_drop, and
 *      GRANT/REVOKE pass. An undecidable guard allows rather than blocks.
 *   4. An unconfirmed lock is a warning, never a failure of the export.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const MIGRATION = join(
  ROOT,
  'supabase/migrations/20261130132934_a_backup_export_is_never_invalidated_by_out_of_band_ddl.sql'
);
const sql = readFileSync(MIGRATION, 'utf8');
const workflow = parse(readFileSync(join(ROOT, '.github/workflows/backup-engine.yml'), 'utf8'));
const exportStep = workflow.jobs.refresh.steps.find(
  (s: any) => typeof s.name === 'string' && s.name.startsWith('Export the production structure')
);
const run: string = exportStep.run;
const KEY_LITERAL = "hashtextextended('ca-backup-export-reads-production', 0)";
const proofPath = 'scripts/ci/test-backup-export-ddl-guard-postgres.py';
const proofWorkflow = parse(
  readFileSync(join(ROOT, '.github/workflows/manual-ddl-guard-proof.yml'), 'utf8')
);

describe('a backup export is never invalidated by out-of-band DDL', () => {
  it('the export holds its lock from before the first capture to the end of the step', () => {
    const take = run.indexOf(`SELECT pg_advisory_lock(${KEY_LITERAL});`);
    expect(take).toBeGreaterThan(0);
    const firstCall = run.indexOf('\nexport_once\n');
    expect(firstCall).toBeGreaterThan(take);
    expect(run).toMatch(/trap 'exec 9>&- [^']*wait "\$lock_pid"[^']*' EXIT/);
    expect(run).toContain('mkfifo "$lock_fifo"');
    // The lock holder never sleeps; only the separate confirmation query
    // waits, bounded (80 x 0.25 s, 30 s statement timeout), never a shell loop.
    for (const line of run.split('\n').filter((l) => l.includes('>&9')))
      expect(line).not.toMatch(/pg_sleep/);
    expect(run).toMatch(/statement_timeout=30s' psql[^\n]*pg_sleep\(0\.25\)[^\n]*i < 80/);
    expect(run).not.toMatch(/seq 1 20/);
  });

  it('the workflow key is the SQL key', () => {
    expect(sql).toMatch(
      /FUNCTION smarter_private\.ca_backup_export_lock_key\(\)[\s\S]*SELECT hashtextextended\('ca-backup-export-reads-production', 0\)/
    );
    expect(run.split(KEY_LITERAL).length - 1).toBeGreaterThanOrEqual(3);
  });

  it('an unconfirmed lock never fails the export', () => {
    expect(run).toContain('::warning::the export lock was not confirmed');
    expect(run).not.toMatch(/not confirmed[^\n]*exit 1/);
  });

  it('production refuses governed DDL while another session holds the lock', () => {
    expect(sql).toMatch(
      /CREATE EVENT TRIGGER ca_backup_export_refuses_ddl ON ddl_command_end\s+EXECUTE FUNCTION smarter_private\.fn_ca_backup_export_ddl_guard\(\);/
    );
    expect(sql).toMatch(
      /CREATE EVENT TRIGGER ca_backup_export_refuses_drops ON sql_drop\s+EXECUTE FUNCTION smarter_private\.fn_ca_backup_export_ddl_guard\(\);/
    );
    expect(sql).toContain('public.fn_ca_break_window_governs(session_user::text, v_app)');
    expect(sql).toContain("TG_TAG IN ('GRANT', 'REVOKE')");
    expect(sql).toContain('l.pid <> pg_backend_pid()');
    expect(sql).toContain('could not decide (% %), so it allowed the command');
    expect(sql).not.toMatch(/cron\.schedule/);
  });

  it('the existing native DDL workflow executes the two-session proof for every shared input', () => {
    const inputs = [
      'supabase/migrations/20261130132934_a_backup_export_is_never_invalidated_by_out_of_band_ddl.sql',
      'supabase/migrations/20260910154446_the_database_refuses_migrations_inside_the_break_window.sql',
      '.github/workflows/backup-engine.yml',
      proofPath,
      'tests/a-backup-export-is-never-invalidated-by-out-of-band-ddl.law.test.ts',
    ];
    for (const event of ['pull_request', 'push']) {
      for (const input of inputs) expect(proofWorkflow.on[event].paths).toContain(input);
    }
    const step = proofWorkflow.jobs.prove.steps.find(
      (s: any) => typeof s.run === 'string' && s.run.includes(proofPath)
    );
    expect(step).toBeDefined();
    expect(step.if).toBeUndefined();
    expect(step['continue-on-error']).toBeUndefined();
    expect(step.run).toContain('set -euo pipefail');
    expect(step.run).toContain('--pg-bin /usr/lib/postgresql/17/bin');
    expect(step.run).toContain('--out artifacts/manual-ddl-guard/backup-export-pg17.json');
    expect(step.run).not.toMatch(/\|\|\s*true/);
    expect(readFileSync(join(ROOT, proofPath), 'utf8')).toContain(
      'textwrap.dedent(match.group(0))'
    );
  });
});
