#!/usr/bin/env bash
# A DRAFT MIGRATION HAS SOMEWHERE TO RUN (2026-12-03).
#
# USAGE (from your own worktree, on your own pushed branch):
#   bash scripts/dev/rehearse-migration.sh [verify.sql] [--wait]
#
# Sends .github/workflows/window-migrations-install-before-merge.yml's manual
# door from main for the current branch: production's schema is captured
# read-only by main's code, and this branch's added or changed migrations are
# installed, as data, into a throwaway schema-only copy, through the same
# rehearsal and DDL-guard jobs a pull request gets. A verify.sql committed on
# the branch runs in that copy afterwards; its output and timing land in the
# run's summary. The copy holds no rows. Nothing touches production.
#
# This is how a migration is tried before a pull request exists. Never probe
# DDL against production (CLAUDE.md section 2, DDL rules 3 and 7).
#
# EXIT CODES
#   0  dispatched (without --wait), or INSTALLED (with --wait)
#   1  REFUSED: the rehearsal or production's DDL guards rejected the draft,
#      or the verify query's verdict was not a pass (its output is printed
#      first, in the step log and the run summary)
#   2  refused to dispatch: not on a pushed branch, origin differs from HEAD,
#      verify.sql not committed, or bad arguments
#   3  COULD NOT TELL: GitHub unreachable, the run not found, a capture failed,
#      or the run was cancelled or did not finish in time
set -euo pipefail

WF=window-migrations-install-before-merge.yml
WAIT_LIMIT_SECONDS=${REHEARSE_WAIT_LIMIT_SECONDS:-5400}

usage() { sed -n '4,26p' "$0" | sed 's/^# \{0,1\}//'; }
refuse() { echo "rehearse-migration: refused: $*" >&2; exit 2; }
unknown() { echo "rehearse-migration: UNKNOWN: $*" >&2; exit 3; }

verify=""
wait=0
for arg in "$@"; do
  case "$arg" in
    --wait) wait=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) refuse "unknown option $arg" ;;
    *) [ -z "$verify" ] || refuse "only one verify.sql may be named"; verify="$arg" ;;
  esac
done

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || refuse "not inside a git checkout"
cd "$ROOT"
HELPER="$ROOT/scripts/dev/draft-migration-rehearsal.mjs"
gh_own() { env -u GH_TOKEN -u GITHUB_TOKEN gh "$@"; }

branch=$(git symbolic-ref --quiet --short HEAD) || refuse "HEAD is detached; check out your branch"
head=$(git rev-parse HEAD)
remote=$(git ls-remote origin "refs/heads/$branch") || unknown "origin could not be read"
remote=${remote%%[[:space:]]*}
[ -n "$remote" ] || refuse "$branch is not pushed; push it with bash scripts/agent-push.sh"
[ "$remote" = "$head" ] || refuse "origin/$branch is $remote but HEAD is $head; push or pull first"

rel=""
if [ -n "$verify" ]; then
  rel=$(git ls-files --full-name --error-unmatch -- "$verify" 2>/dev/null) || refuse "$verify is not committed on $branch"
  git diff --quiet HEAD -- "$verify" || refuse "$verify has uncommitted changes; commit and push them"
fi
node "$HELPER" check-inputs "$branch" "$rel" || refuse "inputs rejected"

repo=$(gh_own repo view --json nameWithOwner -q .nameWithOwner) || unknown "the repository could not be read from GitHub"
since=$(date -u -v-1M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '1 minute ago' +%Y-%m-%dT%H:%M:%SZ)
args=(workflow run "$WF" --repo "$repo" --ref main -f "ref=$branch")
[ -z "$rel" ] || args+=(-f "verify_sql_path=$rel")
gh_own "${args[@]}" || unknown "the dispatch was not accepted"

title="Draft rehearsal $branch"
run_id=""
for _ in $(seq 1 20); do
  run_id=$(gh_own run list --repo "$repo" --workflow "$WF" --event workflow_dispatch --limit 30 \
    --json databaseId,displayTitle,createdAt \
    -q "[.[] | select(.displayTitle == \"$title\" and .createdAt >= \"$since\")] | sort_by(.createdAt) | last | .databaseId // empty" 2>/dev/null || true)
  [ -n "$run_id" ] && break
  sleep 3
done
[ -n "$run_id" ] || unknown "the dispatched run did not appear within a minute; look under Actions > $WF"
echo "https://github.com/$repo/actions/runs/$run_id"

[ "$wait" = 1 ] || exit 0

deadline=$(( $(date +%s) + WAIT_LIMIT_SECONDS ))
while :; do
  json=$(gh_own run view "$run_id" --repo "$repo" --json status,conclusion,jobs 2>/dev/null) || json=""
  if [ -n "$json" ] && [ "$(printf '%s' "$json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).status))')" = completed ]; then
    break
  fi
  [ "$(date +%s)" -lt "$deadline" ] || unknown "run $run_id had not finished after $WAIT_LIMIT_SECONDS s"
  sleep 30
done
set +e
printf '%s' "$json" | node "$HELPER" verdict
code=$?
set -e
case "$code" in 0 | 1 | 3) ;; *) code=3 ;; esac
exit "$code"
