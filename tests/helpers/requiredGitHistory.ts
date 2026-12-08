/**
 * A TEST THAT READS OLD COMMITS NAMES THE COMMIT IT IS MISSING (2026-12-08).
 *
 * Several release and migration tests read history: `git show <sha>:<path>`,
 * `git cat-file commit <sha>`, `git rev-list <old>..origin/main`, often from a
 * Python qualification suite the test spawns. CI checks out with
 * `fetch-depth: 0`, so they pass there. In a shallow clone (`git clone
 * --depth 1`, a cloud session's `--depth=50` worktree) the commit is absent and
 * the test died with a raw `fatal: path ... exists on disk, but not in '<sha>'`
 * or `fatal: invalid object name`, four Python tracebacks deep, naming nothing
 * an agent could act on. One test (aMigrationFitsTheInstallBudget) instead
 * caught the error and quietly skipped its assertion, which is worse.
 *
 * `requireGitHistory` runs before the reads. For every need it either makes the
 * history present (one bounded fetch from `origin` of exactly what is missing)
 * or throws ONE error naming the missing commit and the command that fixes it.
 * It never skips: a test that cannot get its history fails, out loud.
 *
 * In a full clone (CI, the Mac) every need is already satisfied and nothing is
 * fetched. Pinned by tests/a-history-test-names-the-missing-commit.law.test.ts.
 */
import { spawnSync } from 'node:child_process';

export type GitHistoryNeed =
  /** The commit object (and its tree) must be readable. Full 40-hex SHA. */
  | { commit: string; why: string }
  /** refs/remotes/origin/main must exist. */
  | { originMain: true; why: string }
  /** Unbroken history from `ancestor` up to origin/main (rev-list ranges, merge-base). */
  | { ancestor: string; ofOriginMain: true; why: string };

const FULL_SHA = /^[0-9a-f]{40}$/;
const ORIGIN_MAIN = 'refs/remotes/origin/main';
const MAIN_REFSPEC = `+refs/heads/main:${ORIGIN_MAIN}`;
/** Generous for one bounded fetch; a fetch that does not finish is a failure, never a skip. */
export const GIT_HISTORY_FETCH_TIMEOUT_MS = 240_000;

type Run = { status: number | null; stdout: string; stderr: string };

/**
 * A pre-push hook exports the pushing tree's repository selectors; they would
 * point every call at that repository instead of `root`. Credentials, proxy and
 * TLS settings are kept, so a fetch goes out the way the caller's would.
 */
const REPOSITORY_SELECTORS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
];

function git(root: string, args: string[], timeout = 30_000): Run {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const name of REPOSITORY_SELECTORS) delete env[name];
  const r = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    timeout,
    // A history read must never prompt for credentials and hang the suite.
    env,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: (r.stderr ?? '') + (r.error ? String(r.error.message) : ''),
  };
}

const hasCommit = (root: string, sha: string) =>
  git(root, ['cat-file', '-e', `${sha}^{commit}`]).status === 0;
const hasOriginMain = (root: string) =>
  git(root, ['rev-parse', '--verify', '-q', ORIGIN_MAIN]).status === 0;
const isShallow = (root: string) =>
  git(root, ['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true';
/** In a shallow repository a cut history answers "not an ancestor", so true means connected. */
const reachesOriginMain = (root: string, sha: string) =>
  git(root, ['merge-base', '--is-ancestor', sha, ORIGIN_MAIN]).status === 0;

function fetch(root: string, args: string[]): Run {
  return git(
    root,
    ['fetch', '--no-tags', '--quiet', 'origin', ...args],
    GIT_HISTORY_FETCH_TIMEOUT_MS
  );
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? 'no output'
  );
}

export class MissingGitHistoryError extends Error {}

function missing(
  root: string,
  what: string,
  why: string,
  fixCommand: string,
  attempt: Run | null
): MissingGitHistoryError {
  const shallow = isShallow(root);
  const tried = attempt
    ? `Fetching it from origin failed: ${firstLine(attempt.stderr)}.`
    : 'No fetch was attempted.';
  return new MissingGitHistoryError(
    `[git-history] This checkout (${root}) is missing ${what}, which this test reads (${why}). ` +
      `${shallow ? 'It is a shallow clone. ' : ''}${tried} ` +
      `Fix: run \`git -C ${root} ${fixCommand}\`${shallow ? ` (or \`git -C ${root} fetch --unshallow origin\`)` : ''}, then rerun. ` +
      'The test does not skip without its history (tests/helpers/requiredGitHistory.ts).'
  );
}

/**
 * Make every need present, fetching only what is missing, or throw one
 * MissingGitHistoryError naming the first need that cannot be met.
 */
export function requireGitHistory(root: string, needs: readonly GitHistoryNeed[]): void {
  for (const need of needs) {
    if ('commit' in need) {
      if (!FULL_SHA.test(need.commit))
        throw new Error(
          `requireGitHistory: '${need.commit}' is not a full 40-hex SHA (a fetch needs one)`
        );
      if (hasCommit(root, need.commit)) continue;
      const attempt = fetch(root, ['--depth=1', need.commit]);
      if (hasCommit(root, need.commit)) continue;
      throw missing(
        root,
        `commit ${need.commit}`,
        need.why,
        `fetch --no-tags --depth=1 origin ${need.commit}`,
        attempt
      );
    } else if ('originMain' in need) {
      if (hasOriginMain(root)) continue;
      const attempt = fetch(
        root,
        [isShallow(root) ? '--depth=1' : '', MAIN_REFSPEC].filter(Boolean)
      );
      if (hasOriginMain(root)) continue;
      throw missing(root, ORIGIN_MAIN, need.why, `fetch --no-tags origin ${MAIN_REFSPEC}`, attempt);
    } else {
      requireGitHistory(root, [
        { commit: need.ancestor, why: need.why },
        { originMain: true, why: need.why },
      ]);
      if (reachesOriginMain(root, need.ancestor)) continue;
      // A full clone where origin/main does not contain the commit is a real
      // failure of the test's premise, not missing history: no fetch can fix it.
      if (!isShallow(root)) {
        throw new MissingGitHistoryError(
          `[git-history] origin/main in ${root} does not descend from ${need.ancestor} (${need.why}), and the clone is not shallow, so this is not missing history. ` +
            `Run \`git -C ${root} fetch origin ${MAIN_REFSPEC}\` if origin/main is stale.`
        );
      }
      // Deepen main back to one day before the ancestor's commit time: the
      // smallest connected history that answers the range.
      const ct = Number(git(root, ['log', '-1', '--format=%ct', need.ancestor]).stdout.trim());
      const since = String(ct - 86_400);
      const attempt = fetch(root, [`--shallow-since=${since}`, MAIN_REFSPEC]);
      if (reachesOriginMain(root, need.ancestor)) continue;
      throw missing(
        root,
        `the history from ${need.ancestor} to origin/main`,
        need.why,
        `fetch --no-tags --shallow-since=${since} origin ${MAIN_REFSPEC}`,
        attempt
      );
    }
  }
}
