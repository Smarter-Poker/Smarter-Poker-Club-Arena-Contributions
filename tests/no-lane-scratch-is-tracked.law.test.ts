/**
 * LAW: no agent lane scratch is ever a tracked file (2026-12-01, PLO-OWNER lead-12 worker HARDEN).
 *
 * WHY. On 2026-11-29 the PLO bluff lane committed 530 files under `l11-bluff/tmp/pre/node-compile-cache/` into
 * PR #12430 (and the PR #12437 stacked on it). The lane kept its scratch folder inside its own worktree and pointed
 * TMPDIR there for the pre-push run; Node wrote its compile cache under TMPDIR, and a whole-tree `git add` staged it.
 * Nothing in the repository refused it: the lead caught it by reading the file list before the merge job ran
 * (plo-lead7-01TLQer8/LEAD11-STATE.md, 8:58 PM CST Nov 29). Root causes and the method:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "Process P3".
 *
 * WHAT. (1) `.gitignore` ignores a root lane folder `l<digits>-<lane>/` and every `node-compile-cache/`, so a
 * whole-tree add cannot stage them; (2) no tracked path is a lane scratch path, so a forced add fails the build.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

/** A path an agent lane writes as scratch: a root lane folder (l11-bluff/...) or a Node compile cache anywhere. */
export function isLaneScratchPath(path: string): boolean {
  const p = path.replace(/\\/g, '/');
  return /^l\d+-[A-Za-z0-9._-]+\//.test(p) || /(^|\/)node-compile-cache\//.test(p);
}

function tracked(): string[] {
  return execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

describe('LAW: no agent lane scratch is a tracked file', () => {
  it('recognises the scratch that reached PR #12430, and nothing that is source', () => {
    // The shape of the 530 paths of PR #12430 (head edb25735, removed in 5dcfe86c before the merge).
    expect(
      isLaneScratchPath('l11-bluff/tmp/pre/node-compile-cache/v24.11.1-arm64-6b2e/0a1b2c3d')
    ).toBe(true);
    expect(isLaneScratchPath('l12-harden/BUILD.md')).toBe(true);
    expect(isLaneScratchPath('server/node_modules/.cache/node-compile-cache/x')).toBe(true);
    expect(isLaneScratchPath('server/src/engine/HorseLogic.ts')).toBe(false);
    expect(isLaneScratchPath('docs/laws.d/l10-something.md')).toBe(false);
    expect(isLaneScratchPath('server/scratch/league-flat.ts')).toBe(false);
  });

  it('.gitignore keeps a root lane folder and every Node compile cache out of a whole-tree add', () => {
    const ignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(ignore).toMatch(/^\/l\[0-9\]\*-\*\/$/m);
    expect(ignore).toMatch(/^node-compile-cache\/$/m);
    const probe = ['l11-bluff/tmp/pre/x.txt', 'server/tmp/node-compile-cache/a'];
    const ignored = execFileSync('git', ['check-ignore', '--no-index', ...probe], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    expect(ignored.sort()).toEqual([...probe].sort());
  });

  it('no tracked path is lane scratch', () => {
    const bad = tracked().filter(isLaneScratchPath);
    expect(
      bad.slice(0, 20),
      `${bad.length} tracked lane scratch path(s). Remove them with git rm --cached and keep lane folders and TMPDIR outside the worktree.`
    ).toEqual([]);
  }, 120_000);
});
