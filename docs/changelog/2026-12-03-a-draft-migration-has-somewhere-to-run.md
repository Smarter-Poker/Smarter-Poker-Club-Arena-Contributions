# A Draft Migration Has Somewhere To Run (2026-12-03)

## Why

On 2026-12-02 a probe of a draft migration against production held a lock on
the hand save and three events froze
(`docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md`).
CLAUDE.md DDL rules 3 and 7 already forbid DDL probes against production. The
missing piece was a safe place to try a draft before a pull request exists:
the window rehearsal ran only on `pull_request_target`.

## What Changed

- `.github/workflows/window-migrations-install-before-merge.yml` gains a
  `workflow_dispatch` door with inputs `ref` (a branch of this repository) and
  optional `verify_sql_path`. The same jobs run as for a pull request:
  - `scope` (no secret) checks the inputs with the default branch's
    `scripts/dev/draft-migration-rehearsal.mjs`, refuses a run not dispatched
    from main, resolves the branch's commit, and lists its added or changed
    migrations against main through the compare API (UNKNOWN at 300 or more
    files, where the list could be incomplete).
  - `capture` and `capture-guards` are unchanged: default-branch checkout,
    environment `ci-main` (main only), the only jobs with a secret. They now
    also refuse a run started by the job token, as every dispatchable
    secret-holding job must.
  - `rehearse` and `guards` overlay the branch's migrations at its commit as
    data, exactly as the pull-request path does, into the throwaway copy.
  - When `verify_sql_path` is given, `rehearse` fetches that file at the
    branch's commit and runs it with psql in the throwaway copy, writing its
    output and timing to the job summary with a statement that the copy is
    schema-only with no rows. Its exit code is reported; it does not change the
    install verdict.
- `scripts/dev/rehearse-migration.sh [verify.sql] [--wait]` refuses (exit 2)
  unless the current branch is pushed and origin equals HEAD (and the verify
  file is committed), dispatches from main with the agent's own `gh` login,
  prints the run URL, and with `--wait` exits 0 installed, 1 refused, 3 could
  not tell.
- CLAUDE.md section 2 DDL rule 7 and the header of `scripts/dev/probe-rpc.sql`
  name the command.
- Law `tests/a-draft-migration-has-somewhere-to-run.law.test.ts`, unit test
  `tests/unit/draftMigrationRehearsal.test.ts`; the two existing window and
  guard laws now expect the second trigger.

## Not Done

Reusing a schema artifact under an hour old from an earlier run was not built:
it needs a cross-run artifact read and a trust check on the source run, which
is not simple. Every dispatch captures afresh (about the same cost as a pull
request run).

## Acceptance After Merge

From a pushed branch that adds a migration:

    bash scripts/dev/rehearse-migration.sh --wait
