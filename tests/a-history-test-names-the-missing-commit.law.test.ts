/**
 * LAW: A TEST THAT READS OLD COMMITS FETCHES THEM OR NAMES THE ONE IT IS MISSING (2026-12-08)
 *
 * In a shallow clone, the release and migration tests that read history died
 * with raw `fatal: path ... exists on disk, but not in '<sha>'` / `invalid
 * object name` errors from inside spawned Python suites, and
 * tests/unit/aMigrationFitsTheInstallBudget.test.ts caught the same error and
 * skipped its assertions (also swallowing any failing assertion inside the try).
 * tests/helpers/requiredGitHistory.ts now runs before those reads: it fetches
 * exactly the missing objects from origin, or throws ONE error naming the
 * commit and the command that fixes it. It never skips.
 *
 * This pins the helper against a real upstream and a real `--depth 1` clone,
 * and pins that every history-reading test uses it and none skips.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';
import { MissingGitHistoryError, requireGitHistory } from './helpers/requiredGitHistory';

const ROOT = resolve(__dirname, '..');
const DAY = 86_400;

let base = '';
let upstream = '';
const commits: string[] = [];

function run(cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...gitFixtureEnvironment(), ...extraEnv },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function shallowClone(name: string): string {
  const dir = join(base, name);
  run(base, ['clone', '-q', '--depth', '1', '--branch', 'main', pathToFileURL(upstream).href, dir]);
  expect(run(dir, ['rev-parse', '--is-shallow-repository'])).toBe('true');
  return dir;
}

const has = (dir: string, sha: string) =>
  spawnSync('git', ['-C', dir, 'cat-file', '-e', `${sha}^{commit}`], {
    env: gitFixtureEnvironment(),
  }).status === 0;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'git-history-law-'));
  const work = join(base, 'work');
  run(base, ['init', '-q', '-b', 'main', work]);
  run(work, ['config', 'user.email', 'law@example.invalid']);
  run(work, ['config', 'user.name', 'law']);
  // Three commits a week apart, so a shallow-since deepen has real dates to cut on.
  const start = 1_790_000_000;
  for (let i = 0; i < 3; i += 1) {
    writeFileSync(join(work, 'f.txt'), `v${i}\n`);
    run(work, ['add', 'f.txt']);
    const when = `@${start + i * 7 * DAY} +0000`;
    run(work, ['commit', '-q', '-m', `c${i}`], {
      GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_DATE: when,
    });
    commits.push(run(work, ['rev-parse', 'HEAD']));
  }
  upstream = join(base, 'upstream.git');
  run(base, ['clone', '-q', '--bare', work, upstream]);
});

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe('a history test names the missing commit', () => {
  it('is a no-op in a full clone', () => {
    const full = join(base, 'full');
    run(base, ['clone', '-q', pathToFileURL(upstream).href, full]);
    expect(() =>
      requireGitHistory(full, [
        { commit: commits[0], why: 'fixture' },
        { originMain: true, why: 'fixture' },
        { ancestor: commits[0], ofOriginMain: true, why: 'fixture' },
      ])
    ).not.toThrow();
  });

  it('fetches exactly a missing commit into a shallow clone', () => {
    const dir = shallowClone('fetch-commit');
    expect(has(dir, commits[0])).toBe(false);
    requireGitHistory(dir, [{ commit: commits[0], why: 'fixture' }]);
    expect(has(dir, commits[0])).toBe(true);
    expect(run(dir, ['show', `${commits[0]}:f.txt`])).toBe('v0');
  });

  it('restores a missing origin/main and deepens to an ancestor so a range reads true history', () => {
    const dir = shallowClone('ancestor');
    run(dir, ['update-ref', '-d', 'refs/remotes/origin/main']);
    requireGitHistory(dir, [{ ancestor: commits[0], ofOriginMain: true, why: 'fixture' }]);
    expect(run(dir, ['rev-parse', 'refs/remotes/origin/main'])).toBe(commits[2]);
    expect(run(dir, ['rev-list', `${commits[0]}..origin/main`]).split('\n')).toEqual([
      commits[2],
      commits[1],
    ]);
  });

  it('fails with one clear message naming the commit and the fix when origin cannot supply it, and never skips', () => {
    const dir = shallowClone('unreachable');
    run(dir, ['remote', 'set-url', 'origin', join(base, 'does-not-exist.git')]);
    let error: unknown;
    try {
      requireGitHistory(dir, [{ commit: commits[0], why: 'the fixture source' }]);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MissingGitHistoryError);
    const message = (error as Error).message;
    expect(message).toContain(`missing commit ${commits[0]}`);
    expect(message).toContain('the fixture source');
    expect(message).toContain('shallow clone');
    expect(message).toContain(`fetch --no-tags --depth=1 origin ${commits[0]}`);
    expect(message).toContain('fetch --unshallow origin');
    expect(message).not.toMatch(/^fatal:/m);
  });

  it('refuses an abbreviated SHA, which no fetch can name', () => {
    const dir = shallowClone('abbrev');
    expect(() => requireGitHistory(dir, [{ commit: commits[0].slice(0, 10), why: 'x' }])).toThrow(
      /not a full 40-hex SHA/
    );
  });

  it('every history-reading release and migration test goes through the helper and none skips', () => {
    const users: Record<string, string[]> = {
      'tests/engine-release-seal.law.test.ts': [
        '303d8cc7d38a97c3bcdc32a577b555232ad726bf',
        '41551479ba47a4f077d6ed83f1b388c2b068fdd3',
      ],
      'tests/a-window-migration-waits-for-the-daily-break.law.test.ts': [
        '4e9c32285477176df8e4afcef4e743d5fe961047',
        'ef1d921b635318263b66445c33fce425a415bae1',
      ],
      'tests/the-break-clocks-agree.law.test.ts': ['eed06fe51dea622069c661a6213d5b031ff3a9e3'],
      'tests/cross-version-bootstrap-compatibility.law.test.ts': [
        'eed06fe51dea622069c661a6213d5b031ff3a9e3',
      ],
      'tests/unit/aMigrationFitsTheInstallBudget.test.ts': [
        '978c425beff10bd6d7f8d394c592c355bb2f2c46',
        'd3e6fe1fe83fe039006a0104b677b980d9a867df',
        '4dc04652224fbe88bd60a6015f40f3a7fc60843d',
        'f9abf5eb78fb780119217ee92bcc8866f71aac6a',
      ],
    };
    for (const [file, shas] of Object.entries(users)) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src, file).toMatch(/requireGitHistory\(/);
      for (const sha of shas) expect(src, `${file} names ${sha}`).toContain(sha);
    }
    // The budget test reads history only through the helper: no skip on a missing commit.
    const budget = readFileSync(
      join(ROOT, 'tests/unit/aMigrationFitsTheInstallBudget.test.ts'),
      'utf8'
    );
    expect(budget).not.toMatch(/shallow checkout may not hold the commit/);
    expect(budget).not.toMatch(/catch\s*\{/);
  });
});
