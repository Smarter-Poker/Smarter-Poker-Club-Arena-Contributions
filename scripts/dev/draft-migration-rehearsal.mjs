// A DRAFT MIGRATION HAS SOMEWHERE TO RUN (2026-12-03).
//
// The checks shared by the manual door of
// .github/workflows/window-migrations-install-before-merge.yml and its caller
// scripts/dev/rehearse-migration.sh:
//
//   check-inputs <ref> [verify_sql_path]   exit 0 when both are safe to use as
//                                          a branch name and a repository path
//   verdict                                reads `gh run view --json
//                                          status,conclusion,jobs` on stdin and
//                                          exits 0 installed, 1 refused, 3
//                                          could not tell
//
// Nothing here reads or writes a database. "Could not tell" is its own exit
// code and never folds into installed or refused (CLAUDE.md 10.86 rule 1).
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

export const INSTALLED = 0;
export const REFUSED = 1;
export const UNKNOWN = 3;

// The job names in window-migrations-install-before-merge.yml. Two of them are
// required checks (scripts/ci/apply-main-ruleset.mjs), so they never change.
export const JOBS = {
  scope: 'Which migrations this pull request changes',
  capture: "Capture production's schema (read-only)",
  captureGuards: "Capture what production's DDL guards read (read-only)",
  rehearse: "Window migrations install against production's schema",
  guards: "Production's DDL guards pass before merge",
};

// The step of the rehearse job that runs the draft's verify query.
export const VERIFY_STEP = "Run the draft's verify query against the schema-only copy";

// A branch of this repository other than main: git's own refname rules,
// narrowed to the characters agent branches use.
export function refProblem(ref) {
  const r = String(ref ?? '');
  if (!r) return 'no branch was named';
  if (r.length > 200) return 'the branch name is longer than 200 characters';
  if (!/^[A-Za-z0-9._/-]+$/.test(r))
    return 'the branch name holds a character outside A-Z a-z 0-9 . _ / -';
  if (r.startsWith('-') || r.startsWith('/') || r.endsWith('/') || r.endsWith('.'))
    return 'the branch name starts with - or /, or ends with / or .';
  if (
    r.includes('..') ||
    r.includes('//') ||
    r.endsWith('.lock') ||
    r.includes('/.') ||
    r.startsWith('.')
  )
    return 'the branch name is not a valid git branch name';
  if (r === 'main' || r === 'HEAD') return 'main is not a draft; name your own branch';
  return null;
}

// A repository-relative .sql file: no absolute path, no parent step.
export function verifyPathProblem(path) {
  const p = String(path ?? '');
  if (!p) return null;
  if (p.length > 300) return 'the verify path is longer than 300 characters';
  if (!/^[A-Za-z0-9._/-]+\.sql$/.test(p))
    return 'the verify path must be a repository-relative .sql file';
  if (
    p.startsWith('/') ||
    p.startsWith('-') ||
    p.split('/').some((s) => s === '..' || s === '.' || s === '')
  )
    return 'the verify path must be repository-relative with no . or .. step';
  return null;
}

// The run's verdict, from its five jobs. Production's schema must have been
// captured (both captures green) before a red rehearsal can mean the draft is
// at fault; anything unfinished, missing, skipped or cancelled is UNKNOWN.
export function verdict(run) {
  if (!run || run.status !== 'completed')
    return { code: UNKNOWN, reason: 'the run has not finished' };
  const jobs = Array.isArray(run.jobs) ? run.jobs : [];
  const find = (name) => jobs.find((j) => j && j.name === name);
  const got = {};
  for (const [key, name] of Object.entries(JOBS)) {
    const job = find(name);
    if (!job) return { code: UNKNOWN, reason: `job "${name}" is missing from the run` };
    if (job.status !== 'completed')
      return { code: UNKNOWN, reason: `job "${name}" has not finished` };
    got[key] = job.conclusion;
  }
  for (const key of ['scope', 'capture', 'captureGuards']) {
    if (got[key] !== 'success')
      return {
        code: UNKNOWN,
        reason: `job "${JOBS[key]}" ended ${got[key] || 'without a conclusion'}`,
      };
  }
  if (got.rehearse === 'success' && got.guards === 'success')
    return {
      code: INSTALLED,
      reason: "the draft installed against production's schema and passed its DDL guards",
    };
  const failed = ['rehearse', 'guards'].filter((k) => got[k] === 'failure');
  if (failed.length) {
    // The verify query runs after the install. When it is the step that
    // failed, the migrations installed and the query's verdict is the refusal
    // (scripts/ci/run-rehearsal-verify.sh printed its output first).
    const steps = find(JOBS.rehearse).steps;
    const verifyFailed =
      got.rehearse === 'failure' &&
      Array.isArray(steps) &&
      steps.some((s) => s && s.name === VERIFY_STEP && s.conclusion === 'failure');
    const names = failed.map((k) =>
      k === 'rehearse' && verifyFailed
        ? 'the verify query (the migrations installed; its verdict was not a pass, and its output is in the step log and the run summary)'
        : JOBS[k]
    );
    return { code: REFUSED, reason: `refused by: ${names.join('; ')}` };
  }
  return { code: UNKNOWN, reason: `rehearse ended ${got.rehearse}, guards ended ${got.guards}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'check-inputs') {
    const problem = refProblem(a) || verifyPathProblem(b);
    if (problem) {
      console.error(problem);
      process.exit(1);
    }
    process.exit(0);
  } else if (cmd === 'verdict') {
    let run;
    try {
      run = JSON.parse(readFileSync(0, 'utf8'));
    } catch {
      console.log('UNKNOWN: the run could not be read');
      process.exit(UNKNOWN);
    }
    const v = verdict(run);
    console.log(
      `${v.code === INSTALLED ? 'INSTALLED' : v.code === REFUSED ? 'REFUSED' : 'UNKNOWN'}: ${v.reason}`
    );
    process.exit(v.code);
  } else {
    console.error(
      'usage: draft-migration-rehearsal.mjs check-inputs <ref> [verify_sql_path] | verdict < run.json'
    );
    process.exit(2);
  }
}
