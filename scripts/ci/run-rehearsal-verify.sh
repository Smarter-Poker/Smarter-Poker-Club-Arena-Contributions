#!/usr/bin/env bash
# A REHEARSAL VERIFY QUERY ALWAYS SHOWS ITS OUTPUT (2026-12-05).
#
# Runs one verify query (scripts/dev/rehearsals/*.verify.sql) in the throwaway
# schema-only copy of production that the manual door of
# window-migrations-install-before-merge.yml has just installed into, prints
# everything psql wrote, writes the run summary, and only then decides.
#
# WHY THIS IS A SCRIPT. The step used to be inline. GitHub runs a step as
# `bash -e`, so the line that ran psql ended the step the moment psql exited
# non-zero: the lines that printed the output and wrote the summary never ran.
# A verify query that reports through an error (the 20261203213645 query ends
# in RAISE EXCEPTION 'VERIFY PASSED ...' so that its fixtures roll back) showed
# nothing at all, pass or fail. Here psql's exit code is read, never allowed
# to end the script, and the verdict comes from what the query said.
#
# THE VERDICT, from psql's exit code and its output (ON_ERROR_STOP is on, so
# the first error is the last thing psql ran):
#   FAILED  any line "<SEVERITY>:  VERIFY FAILED ...", "VERIFY COULD NOT RUN
#           ..." or "VERIFY ERROR ...", whether raised as an error or printed
#           as a notice (a query that catches its own failure and prints it
#           exits 0, and is still a failure);
#   PASSED  otherwise, when psql exited 0;
#   PASSED  otherwise, when psql exited non-zero and its last error line is
#           "ERROR:  VERIFY PASSED ..." (the error is the pass);
#   FAILED  otherwise: psql stopped on an error that is not a verdict.
#
# INPUT (environment)
#   VERIFY_SQL      the file to run
#   VERIFY_NAME     its repository path, for the log and the summary
#   REHEARSAL_PSQL  the psql command for the copy (default: the rehearsal
#                   container's)
#   GITHUB_STEP_SUMMARY  optional; the summary is appended there
#
# EXIT  0 the verdict is PASSED; 1 the verdict is FAILED; 2 bad input.
# The output is printed before either.

# No errexit, whatever the caller passed to bash: a failing psql must not end
# this script before its output is shown.
set +e
set -uo pipefail

[ -n "${VERIFY_SQL:-}" ] && [ -r "$VERIFY_SQL" ] || { echo "::error::run-rehearsal-verify: VERIFY_SQL is not a readable file."; exit 2; }
# One grep, no pipe (2026-12-09): `grep -v ... | grep -q` under pipefail
# failed every query longer than one pipe write, because grep -q exits at its
# first match and the writer dies of SIGPIPE ("grep: write error: Broken
# pipe"), so a real 11 kB verify query was refused as statement-empty.
grep -qvE '^[[:space:]]*(--|$)' "$VERIFY_SQL" || { echo "::error::run-rehearsal-verify: VERIFY_SQL contains no executable SQL statements."; exit 2; }
NAME=${VERIFY_NAME:-$VERIFY_SQL}
PSQL=${REHEARSAL_PSQL:-docker exec -i window-rehearsal-db psql -U postgres -d postgres}
OUT=$(mktemp "${TMPDIR:-/tmp}/rehearsal-verify.XXXXXX") || { echo "::error::run-rehearsal-verify: no temporary file."; exit 2; }
trap 'rm -f "$OUT"' EXIT

now_ms() {
  local n
  n=$(date +%s%N 2>/dev/null)
  case "$n" in
    '' | *[!0-9]*) echo $(($(date +%s) * 1000)) ;;
    *) echo $((n / 1000000)) ;;
  esac
}

start=$(now_ms)
# shellcheck disable=SC2086  # REHEARSAL_PSQL is a command line, as in rehearse-window-queue.sh
{
  printf '%s\n' '\timing on'
  cat "$VERIFY_SQL"
} | $PSQL -X -v ON_ERROR_STOP=1 > "$OUT" 2>&1
rc=${PIPESTATUS[1]}
ms=$(($(now_ms) - start))

# 1. The output, always, before anything can end this script.
echo "----- output of $NAME (psql exited $rc after ${ms} ms) -----"
cat "$OUT"
echo "----- end of output -----"

# 2. The verdict.
SEV='(ERROR|FATAL|PANIC|WARNING|NOTICE|INFO|LOG|DEBUG):[[:space:]]+'
failing=$(grep -E "${SEV}VERIFY (FAILED|COULD NOT RUN|ERROR)" "$OUT" | head -n 1)
last_error=$(grep -E '(ERROR|FATAL|PANIC):[[:space:]]' "$OUT" | tail -n 1)
if [ -n "$failing" ]; then
  verdict=FAILED
  why="the query reported: ${failing}"
elif [ "$rc" -eq 0 ]; then
  verdict=PASSED
  if grep -qE "${SEV}VERIFY PASSED" "$OUT"; then
    why="the query reported VERIFY PASSED and psql exited 0"
  else
    why="psql exited 0 and the query reported no failing verdict"
  fi
elif printf '%s\n' "$last_error" | grep -qE 'ERROR:[[:space:]]+VERIFY PASSED'; then
  verdict=PASSED
  why="the query reported VERIFY PASSED through the error that undid its fixtures (psql exited $rc)"
else
  verdict=FAILED
  why="psql exited $rc and its last error is not a VERIFY PASSED verdict: ${last_error:-no error line was printed}"
fi

# 3. The summary.
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "## Verify query \`$NAME\`"
    echo
    echo "Run against a schema-only copy of production restored into a throwaway container, after the queue and this branch's migrations installed. The copy holds production's schema and **no rows**, so counts read zero and timings measure an empty database, not production."
    echo
    echo "**Verdict: $verdict.** psql exited $rc after ${ms} ms."
    echo
    echo '```'
    head -c 60000 "$OUT"
    echo '```'
  } >> "$GITHUB_STEP_SUMMARY"
fi

echo "VERIFY VERDICT: $verdict ($why)"
if [ "$verdict" = FAILED ]; then
  echo "::error::The verify query $NAME did not pass: ${why}. Its full output is above; the migrations themselves installed."
  exit 1
fi
exit 0
