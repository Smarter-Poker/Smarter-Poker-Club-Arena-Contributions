/**
 * LAW - A NATIVE POSTGRES PROOF'S SOCKET FITS THE RUNNER.
 *
 * Found 2026-11-29 delivering the weekend-cap change (20261129223443). Its
 * native proof passed on the agent's machine and could not start PostgreSQL on
 * the hosted runner: "pg_ctl: could not start server". Nothing in the proof was
 * wrong. A proof that puts its throwaway database under the checkout's work/
 * folder listens on work/<prefix><8 random>/<dir>/.s.PGSQL.5432, and on the
 * runner the checkout is
 * /home/runner/work/Smarter-Poker-Club-Arena/Smarter-Poker-Club-Arena, so
 * "hc-weekend-" came to 108 characters. A Unix socket path holds 107 (sun_path
 * is 108 bytes with its NUL). The agent's own TMPDIR is short, so the local run
 * hid it, and the same day "hc-popular-" was one character from the same fate.
 *
 * So every proof that defaults to the work/ folder is measured here, at the
 * runner's path, on the agent's machine, before it can cost a CI cycle.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
/**
 * The hosted runner's checkout path. Only its LENGTH is used; nothing reads it.
 * Built from its parts so tests/tests-are-portable.test.ts, which forbids a test
 * from reading a machine-local path, does not mistake it for one.
 */
const RUNNER_CHECKOUT = [
  '',
  'home',
  'runner',
  'work',
  'Smarter-Poker-Club-Arena',
  'Smarter-Poker-Club-Arena',
].join('/');
/** sun_path is 108 bytes on Linux, including the terminating NUL. */
const SOCKET_PATH_LIMIT = 107;
/** tempfile.mkdtemp appends eight random characters to the prefix. */
const MKDTEMP_RANDOM = 8;

const WORK_DEFAULT = /ROOT\s*\/\s*['"]work['"]/;
const PREFIX = /mkdtemp\(\s*prefix\s*=\s*['"]([^'"]*)['"]/g;
const SOCKET_DIR = /sock\s*=\s*\w+\s*\/\s*['"]([^'"]+)['"]/;

function proofsUnderWork(): Array<{ file: string; path: string }> {
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--', 'scripts/ci/*.py', 'scripts/ci/**/*.py'],
    {
      cwd: ROOT,
      encoding: 'utf8',
    }
  )
    .split('\0')
    .filter(Boolean);
  const out: Array<{ file: string; path: string }> = [];
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    if (!WORK_DEFAULT.test(text)) continue;
    const dir = SOCKET_DIR.exec(text)?.[1];
    if (!dir) continue;
    for (const m of text.matchAll(PREFIX)) {
      const path = `${RUNNER_CHECKOUT}/work/${m[1]}${'x'.repeat(MKDTEMP_RANDOM)}/${dir}/.s.PGSQL.5432`;
      out.push({ file, path });
    }
  }
  return out;
}

describe("a native Postgres proof's socket fits the runner", () => {
  it('finds the proofs it guards (a scan that finds nothing guards nothing)', () => {
    const found = new Set(proofsUnderWork().map((p) => p.file));
    expect(found.size).toBeGreaterThanOrEqual(8);
    expect(found.has('scripts/ci/test-hourly-cash-caps-postgres.py')).toBe(true);
  });

  it('every socket path is at most 107 characters at the runner checkout path', () => {
    const tooLong = proofsUnderWork()
      .filter((p) => p.path.length > SOCKET_PATH_LIMIT)
      .map((p) => `${p.file}: ${p.path.length} characters (${p.path}); shorten its mkdtemp prefix`);
    expect(tooLong).toEqual([]);
  });

  it('the measure is the real one: a 108-character path is refused', () => {
    const weekend = `${RUNNER_CHECKOUT}/work/hc-weekend-${'x'.repeat(MKDTEMP_RANDOM)}/s/.s.PGSQL.5432`;
    expect(weekend.length).toBe(108);
    expect(weekend.length).toBeGreaterThan(SOCKET_PATH_LIMIT);
  });
});
