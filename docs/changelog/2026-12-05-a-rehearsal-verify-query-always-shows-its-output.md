# A rehearsal verify query always shows its output (2026-12-05)

The manual door of `window-migrations-install-before-merge.yml` runs a verify
query (`scripts/dev/rehearsals/*.verify.sql`) in the throwaway schema-only copy
of production. The step ran psql inline, saved its exit code, then printed the
output and wrote the run summary. GitHub runs a step as `bash -e`, and the
step's own `set -uo pipefail` does not turn that off, so a psql that exited
non-zero ended the step on that line: nothing after it ran.

The `20261203213645` verify query reports through an error on purpose (it ends
in `RAISE EXCEPTION 'VERIFY PASSED ...'` so that every fixture rolls back).
Through the door it printed nothing at all, pass or fail, and its pass turned
the step red. The `20261205152317` query was written around the defect: it
catches its own exception and prints a NOTICE so psql exits 0, which also meant
a `VERIFY FAILED` notice left the step green.

Reproduced on PostgreSQL 17 with the old step text under `bash -e`: exit 3, no
output.

## The fix

`scripts/ci/run-rehearsal-verify.sh` owns the step. It turns errexit off
whatever flags bash was given, runs the file through the copy's psql, and then,
in this order: prints everything psql wrote, decides the verdict, writes the
summary (verdict, exit code, time, output), and exits.

The verdict comes from the query's own words:

- any `VERIFY FAILED`, `VERIFY COULD NOT RUN` or `VERIFY ERROR` line, raised or
  printed as a notice, is a failure, even when psql exited 0;
- otherwise psql exiting 0 is a pass;
- otherwise psql exiting non-zero is a pass only when its last error line is
  `ERROR:  VERIFY PASSED ...`;
- any other stopping error (a broken script, no connection) is a failure.

A verdict that is not a pass fails the step, after the output. Before, the
step's last line meant a failing verify to be a warning that left the install
verdict alone, but that line was never reached; the step has always gone red
on a non-zero psql. That stays, now with the output and the reason.

`rehearse-migration.sh --wait` still exits 1 for it, and its `REFUSED` line now
says the verify query refused the draft and that the migrations installed
(`draft-migration-rehearsal.mjs` reads which step failed).

Both committed verify queries were checked against the script: the error-style
`20261203213645` query passes and fails with its output shown, and the
notice-style `20261205152317` query keeps passing on `VERIFY PASSED` and now
fails the step on its `VERIFY FAILED`, `COULD NOT RUN` and `ERROR` notices.

## Decisions

- **A script, not a fixed inline step**: the behaviour can be run by a test
  with a stand-in psql. An inline `set +e` could be lost again unnoticed.
- **A notice-style failure fails the step**: a verdict the query itself calls
  FAILED must not depend on how the query chose to print it.
- **No schedule, no retry**: one run per dispatch, as before.

Law: `tests/a-rehearsal-verify-query-always-shows-its-output.law.test.ts`.
