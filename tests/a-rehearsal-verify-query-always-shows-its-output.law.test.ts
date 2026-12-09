/**
 * A REHEARSAL VERIFY QUERY ALWAYS SHOWS ITS OUTPUT (2026-12-05).
 *
 * The manual door of window-migrations-install-before-merge.yml runs a verify
 * query (scripts/dev/rehearsals/*.verify.sql) in the throwaway schema-only
 * copy. The step was inline and GitHub runs a step as `bash -e`, so a psql
 * that exited non-zero ended the step before the lines that printed its
 * output and wrote the summary. The 20261203213645 query reports through an
 * error on purpose (RAISE EXCEPTION 'VERIFY PASSED ...' undoes its fixtures):
 * it showed nothing, pass or fail, and its pass turned the step red.
 *
 * scripts/ci/run-rehearsal-verify.sh now owns the step. This law runs that
 * script, under `bash -e` as the step would, against a stand-in psql, and
 * holds three things: the output is printed whatever psql's exit code, the
 * verdict comes from what the query said, and a verdict that is not a pass
 * still fails the step.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const RUNNER = 'scripts/ci/run-rehearsal-verify.sh';
const WF = '.github/workflows/window-migrations-install-before-merge.yml';
const REHEARSALS = 'scripts/dev/rehearsals';

// A stand-in psql: records its arguments and standard input, prints the canned
// output and exits with the canned code, exactly what the runner must survive.
function runWith(output: string, exit: number, shellFlags: string[] = ['-e']) {
  const dir = mkdtempSync(join(tmpdir(), 'rehearsal-verify-law-'));
  try {
    writeFileSync(join(dir, 'canned.out'), output);
    writeFileSync(join(dir, 'verify.sql'), "SELECT 'the verify query';\n");
    writeFileSync(
      join(dir, 'psql.sh'),
      `printf '%s\\n' "$*" > "${dir}/args"\ncat > "${dir}/stdin"\ncat "${dir}/canned.out"\nexit ${exit}\n`
    );
    const r = spawnSync('bash', [...shellFlags, resolve(ROOT, RUNNER)], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        TMPDIR: dir,
        VERIFY_SQL: join(dir, 'verify.sql'),
        VERIFY_NAME: 'scripts/dev/rehearsals/00000000000000_stand_in.verify.sql',
        REHEARSAL_PSQL: `bash ${join(dir, 'psql.sh')}`,
        GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
      },
    });
    return {
      status: r.status,
      stdout: r.stdout,
      summary: readFileSync(join(dir, 'summary.md'), 'utf8'),
      args: readFileSync(join(dir, 'args'), 'utf8'),
      stdin: readFileSync(join(dir, 'stdin'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CONTEXT = 'CONTEXT:  PL/pgSQL function inline_code_block line 212 at RAISE\n';
const PASS_BY_ERROR = `Timing is on.\nERROR:  VERIFY PASSED: 31 checks held, 0 not run; this error is the pass\n${CONTEXT}`;
const FAIL_BY_ERROR = `Timing is on.\nERROR:  VERIFY FAILED: a new note wrote 2 revisions, expected 1\n${CONTEXT}`;
const CANNOT_RUN = `Timing is on.\nERROR:  VERIFY COULD NOT RUN: fixture accounts could not be created (42501: denied)\n${CONTEXT}`;
const PASS_BY_NOTICE =
  'Timing is on.\nNOTICE:  VERIFY PASSED: 14 checks held\nDO\nTime: 41.201 ms\n';
const FAIL_BY_NOTICE =
  'Timing is on.\nNOTICE:  VERIFY FAILED: C3 the new twin went to <NULL>\nDO\nTime: 39.004 ms\n';
const ERROR_BY_NOTICE =
  'Timing is on.\nNOTICE:  VERIFY ERROR: relation "x" does not exist (42P01)\nDO\n';
const PLAIN_READ = 'Timing is on.\n count \n-------\n     0\n(1 row)\n\nTime: 0.412 ms\n';
const BROKEN_SCRIPT =
  'Timing is on.\nERROR:  syntax error at or near "SELEC"\nLINE 1: SELEC 1;\n        ^\n';
const NO_CONNECTION =
  'psql: error: connection to server at "window-rehearsal-db" (172.17.0.2), port 5432 failed: Connection refused\n';

describe('LAW: a rehearsal verify query always shows its output', () => {
  it('prints the output and the summary when psql exits non-zero, under bash -e', () => {
    for (const [out, code] of [
      [PASS_BY_ERROR, 3],
      [FAIL_BY_ERROR, 3],
      [CANNOT_RUN, 3],
      [BROKEN_SCRIPT, 3],
      [NO_CONNECTION, 2],
    ] as const) {
      for (const flags of [['-e'], ['-e', '-o', 'pipefail'], []]) {
        const r = runWith(out, code, flags);
        expect(r.stdout, out).toContain(out.trimEnd());
        expect(r.summary, out).toContain(out.trimEnd());
        expect(r.summary).toContain(`psql exited ${code} after`);
        expect(r.stdout).toMatch(/VERIFY VERDICT: (PASSED|FAILED) \(/);
      }
    }
  });

  it('an error that says VERIFY PASSED is the pass: the step succeeds', () => {
    const r = runWith(PASS_BY_ERROR, 3);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('VERIFY VERDICT: PASSED');
    expect(r.summary).toContain('**Verdict: PASSED.**');
    expect(r.stdout).not.toContain('::error::');
  });

  it('a verdict that is not a pass fails the step, after the output', () => {
    for (const [out, code] of [
      [FAIL_BY_ERROR, 3],
      [CANNOT_RUN, 3],
      [BROKEN_SCRIPT, 3],
      [NO_CONNECTION, 2],
      // A query that catches its own failure and prints it exits 0.
      [FAIL_BY_NOTICE, 0],
      [ERROR_BY_NOTICE, 0],
      // A failing verdict is never outvoted by a later pass line.
      [FAIL_BY_NOTICE + PASS_BY_ERROR, 3],
      [FAIL_BY_NOTICE + PASS_BY_NOTICE, 0],
    ] as const) {
      const r = runWith(out, code);
      expect(r.status, out).toBe(1);
      expect(r.stdout, out).toContain('VERIFY VERDICT: FAILED');
      expect(r.summary, out).toContain('**Verdict: FAILED.**');
      expect(r.stdout.indexOf('----- end of output -----'), out).toBeGreaterThan(-1);
      expect(r.stdout.indexOf('::error::'), out).toBeGreaterThan(
        r.stdout.indexOf('----- end of output -----')
      );
    }
  });

  it('a query that exits 0 with a pass line or with no verdict at all succeeds', () => {
    for (const out of [PASS_BY_NOTICE, PLAIN_READ]) {
      const r = runWith(out, 0);
      expect(r.status, out).toBe(0);
      expect(r.stdout).toContain(out.trimEnd());
      expect(r.summary).toContain('**Verdict: PASSED.**');
    }
  });

  it('a non-zero psql whose last error is not the pass fails, even after a pass notice', () => {
    const r = runWith(PASS_BY_NOTICE + BROKEN_SCRIPT, 3);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('its last error is not a VERIFY PASSED verdict');
  });

  it('sends the file to the named psql with timing on and stops at the first error', () => {
    const r = runWith(PLAIN_READ, 0);
    expect(r.args.trim()).toBe('-X -v ON_ERROR_STOP=1');
    expect(r.stdin).toBe("\\timing on\nSELECT 'the verify query';\n");
  });

  it('refuses a missing or statement-empty file without calling psql', () => {
    const r = spawnSync('bash', ['-e', resolve(ROOT, RUNNER)], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        VERIFY_SQL: '/nonexistent/verify.sql',
        REHEARSAL_PSQL: 'false',
      },
    });
    expect(r.status).toBe(2);

    const dir = mkdtempSync(join(tmpdir(), 'rehearsal-verify-empty-'));
    try {
      const commentOnly = join(dir, 'empty.verify.sql');
      writeFileSync(commentOnly, '-- comment only\n   \n-- nothing executable\n');
      const rEmpty = spawnSync('bash', ['-e', resolve(ROOT, RUNNER)], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          VERIFY_SQL: commentOnly,
          REHEARSAL_PSQL: 'false',
        },
      });
      expect(rEmpty.status).toBe(2);
      expect(rEmpty.stdout + rEmpty.stderr).toContain('contains no executable SQL statements');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts a long verify query: the statement check never dies of a broken pipe', () => {
    // 2026-12-09: `grep -v ... | grep -q` under pipefail refused every query
    // longer than one pipe write as "no executable SQL statements".
    const dir = mkdtempSync(join(tmpdir(), 'rehearsal-verify-long-'));
    try {
      const long = join(dir, 'long.verify.sql');
      const lines = ['-- a long, real verify query'];
      for (let i = 0; i < 2000; i++)
        lines.push(`SELECT ${i} AS step, 'the verify query keeps going';`);
      writeFileSync(long, lines.join('\n') + '\n');
      writeFileSync(join(dir, 'psql.sh'), 'cat > /dev/null\necho "SELECT 1"\nexit 0\n');
      const r = spawnSync('bash', ['-e', resolve(ROOT, RUNNER)], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          TMPDIR: dir,
          VERIFY_SQL: long,
          REHEARSAL_PSQL: `bash ${join(dir, 'psql.sh')}`,
          GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
        },
      });
      expect(r.stdout + r.stderr).not.toContain('contains no executable SQL statements');
      expect(r.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the workflow step runs the script and no longer runs psql inline', () => {
    const wf = parse(read(WF)) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string; shell?: string }> }>;
    };
    const steps = wf.jobs.rehearse.steps.filter((s) => /verify query/.test(String(s.name)));
    expect(steps).toHaveLength(1);
    const run = String(steps[0].run);
    expect(run).toContain('bash scripts/ci/run-rehearsal-verify.sh');
    expect(run).not.toMatch(/\bpsql\b/);
    // Nothing after the script: its exit code is the step's.
    expect(run.trimEnd().split('\n').pop()!.trim()).toBe('bash scripts/ci/run-rehearsal-verify.sh');
    // The script never lets errexit decide, whatever shell flags it is given.
    const sh = read(RUNNER);
    expect(sh).toMatch(/^set \+e$/m);
    expect(sh).not.toMatch(/^set -[a-z]*e/m);
    expect(sh.indexOf('cat "$OUT"')).toBeLessThan(sh.indexOf('exit 1'));
  });

  it('every committed verify query speaks the verdict words the script reads', () => {
    const files = readdirSync(resolve(ROOT, REHEARSALS)).filter((f) => f.endsWith('.verify.sql'));
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      const sql = read(`${REHEARSALS}/${f}`);
      expect(sql, f).toMatch(/RAISE (EXCEPTION|NOTICE) 'VERIFY PASSED/);
      expect(sql, f).toMatch(/RAISE EXCEPTION 'VERIFY FAILED/);
      // A catch-all handler must re-print under a VERIFY word, never swallow.
      if (/EXCEPTION WHEN OTHERS THEN\s+IF SQLERRM LIKE 'VERIFY %'/.test(sql))
        expect(sql, f).toContain("RAISE NOTICE 'VERIFY ERROR:");
    }
  });
});
