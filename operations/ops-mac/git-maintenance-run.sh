#!/bin/bash
# Smarter.Poker scheduled git maintenance runner (2026-12-08).
#
# WHY. The three launchd jobs `git maintenance start` installed
# (org.git-scm.git.hourly/daily/weekly) ran the git binary itself as the job's
# program. macOS privacy protection (TCC) refuses that binary any read of
# ~/Documents when launchd starts it, so every run of every job failed in every
# repository with "fatal: Unable to read current working directory: Operation
# not permitted" and exited 1 (measured 2026-12-08 under a probe LaunchAgent
# with the identical ProgramArguments). Nothing was ever repacked: club-arena
# held 4,466 pack files, World Hub 2,522 and Smarter-Poker-Club-Arena 1,707, and
# "Git Maintenance Not Keeping Up" fired every day. Run by /bin/bash (which the
# Mac has granted access, as the hourly guard beside this proves) the same git
# command succeeds.
#
# So each launchd job now runs this script with /bin/bash, and this script runs
# `git maintenance run --schedule=<schedule>` once per maintenance.repo:
#   - one instance at a time (a held lock with a live pid means this run exits);
#   - every repository bounded by REPO_TIMEOUT seconds, enforced here: the git
#     run is its own process group and the whole group is stopped at the limit,
#     so nothing it started outlives the run;
#   - only repositories that exist with a .git directory; a missing one is
#     logged and skipped, never an error that hides the others;
#   - core.fsmonitor forced off, so a run can never leave a long-lived
#     `git fsmonitor--daemon` behind (95 were orphaned on 2026-12-07);
#   - the soft open-file limit raised (launchd's default soft limit is 256 and a
#     repository with thousands of packs needs more).
# It never deletes objects, branches or worktrees: git maintenance decides that.
#
# Tracked at operations/ops-mac/git-maintenance-run.sh; installed to
# ~/Library/Application Support/SmarterPoker/ by
# operations/ops-mac/install-git-maintenance.sh.
#
# Usage: git-maintenance-run.sh hourly|daily|weekly
# Env (tests): GIT_MAINT_REPOS (newline-separated), GIT_MAINT_LOG,
#   GIT_MAINT_LOCK, REPO_TIMEOUT, GIT_BIN, GIT_MAINT_DRY=1 (log what would run).
set -u
SCHEDULE="${1:-}"
case "$SCHEDULE" in hourly | daily | weekly) ;; *)
  echo "usage: $0 hourly|daily|weekly" >&2
  exit 2
  ;;
esac
STATE="$HOME/Library/Application Support/SmarterPoker"
LOG="${GIT_MAINT_LOG:-$HOME/Library/Logs/smarter-git-maintenance-run.log}"
LOCK="${GIT_MAINT_LOCK:-$STATE/git-maintenance-run.lock}"
REPO_TIMEOUT="${REPO_TIMEOUT:-1500}"
GIT_BIN="${GIT_BIN:-$(command -v git || echo /usr/bin/git)}"
mkdir -p "$(dirname "$LOG")" "$(dirname "$LOCK")"
log() { printf '%s [%s] %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$SCHEDULE" "$*" >>"$LOG"; }

# One instance: mkdir is atomic. A lock whose pid is gone is taken over.
if ! mkdir "$LOCK" 2>/dev/null; then
  held=$(cat "$LOCK/pid" 2>/dev/null)
  if [ -n "$held" ] && kill -0 "$held" 2>/dev/null; then
    log "another run (pid $held) holds $LOCK; this run exits"
    exit 0
  fi
  log "lock $LOCK left by pid ${held:-unknown}, which is gone; taking it over"
  rm -rf "$LOCK" && mkdir "$LOCK" || {
    log "could not take the lock; exiting"
    exit 1
  }
fi
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

ulimit -n 10240 2>/dev/null || ulimit -n "$(ulimit -Hn)" 2>/dev/null || true

repos="${GIT_MAINT_REPOS:-$("$GIT_BIN" config --global --get-all maintenance.repo)}"
fail=0
ran=0
set -m # each background job below gets its own process group
while IFS= read -r repo; do
  [ -n "$repo" ] || continue
  if [ ! -d "$repo/.git" ]; then
    log "skip $repo: no .git directory here (not mounted or removed)"
    continue
  fi
  ran=$((ran + 1))
  if [ "${GIT_MAINT_DRY:-0}" = 1 ]; then
    log "DRY would run maintenance --schedule=$SCHEDULE in $repo"
    continue
  fi
  start=$(date +%s)
  ( cd "$repo" && exec "$GIT_BIN" -c core.fsmonitor=false -c credential.interactive=false \
      -c core.askPass=true maintenance run --schedule="$SCHEDULE" ) </dev/null >>"$LOG" 2>&1 &
  job=$!
  while kill -0 "$job" 2>/dev/null; do
    if [ $(($(date +%s) - start)) -ge "$REPO_TIMEOUT" ]; then
      log "$repo: over ${REPO_TIMEOUT}s; stopping its process group $job"
      kill -TERM -- "-$job" 2>/dev/null
      sleep 5
      kill -KILL -- "-$job" 2>/dev/null
      break
    fi
    sleep 1
  done
  wait "$job"
  rc=$?
  packs=$(ls "$repo/.git/objects/pack/"*.pack 2>/dev/null | wc -l | tr -d ' ')
  log "$repo: exit $rc in $(($(date +%s) - start))s; $packs pack files"
  [ "$rc" -eq 0 ] || fail=1
done <<<"$repos"
log "run complete: $ran repositories, $([ $fail = 0 ] && echo 'all succeeded' || echo 'at least one failed')"
exit $fail
