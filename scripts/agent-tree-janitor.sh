#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# agent-tree-janitor.sh — keep the agent worktree estate from filling this Mac.
#
# 2026-09-29: 659 registered worktrees, 490 of them on the boot disk, which
# reached 100% (116 MiB free) and broke every agent on the machine: npm ci,
# vitest and git all failed with ENOSPC, and the failures looked like bugs in
# whatever the agent was doing. scripts/prune-stale-worktrees.sh already
# removes trees that are clean, pushed and idle - but almost no tree qualifies,
# because agents leave uncommitted files behind. What actually fills the disk
# is node_modules: ~400 MiB per tree, regenerable in a minute by npm ci.
#
# So this sweeps in tiers, safest first, and never deletes anything that cannot
# be regenerated or that is not already saved somewhere else:
#
#   TIER 1  build junk in idle trees: node_modules, dist*, coverage,
#           playwright-report, test-results, .vite caches. Regenerable.
#   TIER 2  the repo's own pruner: remove trees that are clean, pushed and
#           idle (it refuses a dirty tree; `git worktree remove` is the guard).
#   TIER 3  trees abandoned for ARCHIVE_DAYS with work still in them: the
#           branch commits go into a git bundle, the uncommitted diff into a
#           patch and untracked files into a tar, all under
#           /Volumes/SmarterArchives/agent-evidence/abandoned-trees/<name>/,
#           and only then is the tree removed.
#
# "Idle" means no tracked file in the tree has changed for IDLE_DAYS, and the
# tree is not one this run was told to keep (KEEP_PATTERN).
#
# Usage:
#   bash scripts/agent-tree-janitor.sh                  # report only (default)
#   bash scripts/agent-tree-janitor.sh --apply          # tiers 1 and 2
#   bash scripts/agent-tree-janitor.sh --apply --archive  # tiers 1, 2 and 3
#   IDLE_DAYS=3 ARCHIVE_DAYS=21 KEEP_PATTERN='my-tree' bash scripts/agent-tree-janitor.sh
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

CLONE="${CA_CLONE:-$HOME/Documents/club-arena}"
IDLE_DAYS="${IDLE_DAYS:-3}"
ARCHIVE_DAYS="${ARCHIVE_DAYS:-21}"
ARCHIVE_ROOT="${ARCHIVE_ROOT:-/Volumes/SmarterArchives/agent-evidence/abandoned-trees}"
KEEP_PATTERN="${KEEP_PATTERN:-}"
APPLY=0; ARCHIVE=0
for a in "$@"; do
  case "$a" in
    --apply) APPLY=1 ;;
    --archive) ARCHIVE=1 ;;
    --help|-h) sed -n '2,36p' "$0"; exit 0 ;;
  esac
done

# THE HELPERS COME FROM BESIDE THIS SCRIPT, NEVER FROM $CLONE (2026-11-26).
# The scheduled job runs this script once per clone (club-arena,
# Smarter-Poker-World-Hub, smarter-poker-workers, ...). It used to run
# "$CLONE/scripts/prune-stale-worktrees.sh" and
# "$CLONE/scripts/ops/safe-worktree-prune.mjs": whatever bytes that clone
# happened to have checked out. The shared club-arena checkout was from before
# the safe pruner existed and every other clone has never had it, so each
# scheduled run still reached a bare `git worktree prune`, the command that
# deleted the registrations of every tree on SSD1 when it dropped (2026-11-22).
# Both helpers are now resolved relative to this file, so the scheduled runner
# (~/bin/ca-tree-janitor-run, which extracts this script and scripts/ops/
# from origin/main) runs current main's helpers against every clone. If the
# safe pruner is not beside this script, nothing is pruned (fail closed).
SELF_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SAFE_PRUNE="$SELF_DIR/ops/safe-worktree-prune.mjs"
STALE_PRUNER="$SELF_DIR/prune-stale-worktrees.sh"

# EVERY DELETE GOES THROUGH THE GUARD (2026-12-08). "Idle" below means only
# that no file changed for IDLE_DAYS, which is exactly how a folder looks when a
# service is running from it: on 2026-12-07 a cleanup deleted the folder the
# Counselors terminal server ran from (a symlink in ~/.config pointed into it).
# Nothing here deletes a folder itself any more: operations/ops-mac/guarded-delete.py
# deletes it only when no symlink, launchd job, running process or worktree
# registration points into it, and logs every refusal with its reason. Without
# the helper nothing is deleted or removed (fail closed).
GUARDED_DELETE="${GUARDED_DELETE:-$SELF_DIR/../operations/ops-mac/guarded-delete.py}"
GUARD_LOG="${GUARDED_DELETE_LOG:-$HOME/Library/Logs/smarter-guarded-delete.log}"
# A pass runs git in every worktree: none may start a long-lived fsmonitor
# daemon (95 were orphaned on 2026-12-07).
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false

cd "$CLONE" || { echo "no clone at $CLONE" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
human() { awk -v b="$1" 'BEGIN{ split("B KiB MiB GiB TiB",u," "); i=1; while(b>=1024 && i<5){b/=1024;i++} printf "%.1f %s", b, u[i] }'; }

FREED=0; T1=0; T2=0; T3=0; KEPT=0
NOW=$(date +%s)
IDLE_CUTOFF=$(( NOW - IDLE_DAYS * 86400 ))
ARCHIVE_CUTOFF=$(( NOW - ARCHIVE_DAYS * 86400 ))
# BSD find (macOS) cannot parse "@<epoch>" for -newermt: it printed
# "Can't parse date/time", matched nothing, and every registered tree looked
# idle, so --apply stripped node_modules from trees agents were working in
# (2026-10-17: src-S, src-9ccf, hb-select, hb-league... freed hours after
# creation). Give find a calendar time both BSD and GNU find accept.
stamp() { date -r "$1" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || date -d "@$1" '+%Y-%m-%d %H:%M:%S'; }
IDLE_STAMP=$(stamp "$IDLE_CUTOFF")
ARCHIVE_STAMP=$(stamp "$ARCHIVE_CUTOFF")
[ -n "$IDLE_STAMP" ] && [ -n "$ARCHIVE_STAMP" ] || { echo "cannot format the idle cutoff; refusing to sweep" >&2; exit 1; }

say "ca-tree-janitor  $(date '+%Y-%m-%d %H:%M')  apply=$APPLY archive=$ARCHIVE idle=${IDLE_DAYS}d archive_after=${ARCHIVE_DAYS}d"
say "clone: $CLONE"

# Registered worktrees, minus the clone itself and anything locked.
# bash 3.2 on macOS has no mapfile, and a pipe would put the loop in a subshell
# where every counter it increments dies with it. A temp list keeps it here.
TREE_LIST=$(mktemp "${TMPDIR:-/tmp}/catrees.XXXXXX")
JUNK_LIST=$(mktemp "${TMPDIR:-/tmp}/cajunk.XXXXXX")
trap 'rm -f "$TREE_LIST" "$JUNK_LIST" "$JUNK_LIST.paths" "$JUNK_LIST.out"' EXIT
GUARD_OK=0
if [ -f "$GUARDED_DELETE" ] && command -v python3 >/dev/null 2>&1; then GUARD_OK=1; fi
[ "$GUARD_OK" = 1 ] || say "  GUARD MISSING: $GUARDED_DELETE; nothing will be deleted or removed this run (fail closed)"
git worktree list --porcelain | awk '/^worktree /{p=substr($0,10)} /^locked/{p=""} /^$/{ if (p != "") print p; p="" } END{ if (p != "") print p }' > "$TREE_LIST"

while IFS= read -r T; do
  [ "$T" = "$CLONE" ] && continue
  [ -d "$T" ] || continue
  if [ -n "$KEEP_PATTERN" ] && printf '%s' "$T" | grep -Eq "$KEEP_PATTERN"; then
    KEPT=$((KEPT+1)); continue
  fi
  # Newest tracked-ish file, ignoring build junk and .git bookkeeping.
  NEWEST=$(find "$T" -maxdepth 4 -type f \
      -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/dist*/*' \
      -not -path '*/coverage/*' -not -path '*/test-results/*' -not -path '*/playwright-report/*' \
      -newermt "$IDLE_STAMP" -print -quit 2>/dev/null)
  if [ -n "$NEWEST" ]; then
    KEPT=$((KEPT+1))
    continue   # somebody is working in there right now
  fi

  # TIER 1 — regenerable weight.
  for JUNK in node_modules dist dist-native dist-diamond coverage playwright-report test-results .vite; do
    [ -e "$T/$JUNK" ] || continue
    SZ=$(du -sk "$T/$JUNK" 2>/dev/null | cut -f1); SZ=$(( ${SZ:-0} * 1024 ))
    if [ "$APPLY" = 1 ]; then printf '%s\t%s\n' "$SZ" "$T/$JUNK" >> "$JUNK_LIST"
    else FREED=$((FREED+SZ)); T1=$((T1+1)); say "  would free  $(human $SZ)  $T/$JUNK"; fi
  done

  # TIER 3 — abandoned with work in it: archive, then remove.
  if [ "$ARCHIVE" = 1 ]; then
    OLDEST_OK=$(find "$T" -maxdepth 4 -type f -not -path '*/node_modules/*' -not -path '*/.git/*' \
        -newermt "$ARCHIVE_STAMP" -print -quit 2>/dev/null)
    if [ -z "$OLDEST_OK" ]; then
      DIRTY=$(git -C "$T" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
      BRANCH=$(git -C "$T" rev-parse --abbrev-ref HEAD 2>/dev/null)
      AHEAD=$(git -C "$T" rev-list --count origin/main..HEAD 2>/dev/null || echo 0)
      # A local .env is ignored, so it is not in the untracked tar and must
      # never be copied into a shared archive either. Nearly every tree holds
      # one and nearly every one is a byte-for-byte copy of the canonical
      # clone's - regenerable, so removing the tree loses nothing. A tree whose
      # .env DIFFERS is somebody's own configuration: it is reported and left
      # exactly where it is. (2026-09-29: 210 of 442 trees were kept by this.)
      ENV_DIFFERS=0
      for E in "$T"/.env*; do
        [ -f "$E" ] || continue
        BASE=$(basename "$E")
        if [ -f "$CLONE/$BASE" ] && cmp -s "$E" "$CLONE/$BASE"; then continue; fi
        ENV_DIFFERS=1; break
      done
      if [ "$ENV_DIFFERS" = 1 ]; then
        say "  KEEP (its own local $BASE)  $T"
        continue
      fi
      if [ "${DIRTY:-0}" != "0" ] || [ "${AHEAD:-0}" != "0" ]; then
        NAME=$(basename "$T"); DEST="$ARCHIVE_ROOT/$(date +%Y%m%d)-$NAME"
        if [ "$APPLY" = 1 ]; then
          mkdir -p "$DEST"
          git -C "$T" status --porcelain > "$DEST/status.txt" 2>/dev/null
          git -C "$T" diff HEAD > "$DEST/uncommitted.patch" 2>/dev/null
          git -C "$T" ls-files --others --exclude-standard -z 2>/dev/null \
            | tar -C "$T" --null -T - -czf "$DEST/untracked.tgz" 2>/dev/null
          [ "${AHEAD:-0}" != "0" ] && git -C "$T" bundle create "$DEST/branch.bundle" origin/main.."$BRANCH" >/dev/null 2>&1
          printf 'tree=%s\nbranch=%s\nahead=%s\ndirty=%s\narchived=%s\n' "$T" "$BRANCH" "$AHEAD" "$DIRTY" "$(date)" > "$DEST/README.txt"
          if [ "$GUARD_OK" != 1 ]; then
            say "  ARCHIVE KEPT (guard missing)  $T"
          elif ! G=$(python3 "$GUARDED_DELETE" --check --allow-worktree --log "$GUARD_LOG" "$T" 2>/dev/null); then
            say "  ARCHIVE KEPT (guard refused)  ${G#REFUSED }"
          elif git worktree remove --force "$T" 2>/dev/null; then
            T3=$((T3+1)); say "  archived+removed  $T  -> $DEST"
          else
            say "  ARCHIVE KEPT (remove refused)  $T"
          fi
        else
          T3=$((T3+1)); say "  would archive+remove  $T  (dirty=$DIRTY ahead=$AHEAD)"
        fi
        continue
      fi
    fi
  fi
done < "$TREE_LIST"

# TIER 1, applied: one guarded call for every build folder found above.
if [ "$APPLY" = 1 ] && [ -s "$JUNK_LIST" ]; then
  if [ "$GUARD_OK" = 1 ]; then
    cut -f2- "$JUNK_LIST" > "$JUNK_LIST.paths"
    python3 "$GUARDED_DELETE" --log "$GUARD_LOG" --from-file "$JUNK_LIST.paths" > "$JUNK_LIST.out" 2>/dev/null
    while IFS= read -r LINE; do
      case "$LINE" in
        "DELETED "*)
          P=${LINE#DELETED }
          SZ=$(awk -F'\t' -v p="$P" '$2 == p { print $1; exit }' "$JUNK_LIST")
          FREED=$((FREED+${SZ:-0})); T1=$((T1+1)); say "  freed  $(human ${SZ:-0})  $P" ;;
        "REFUSED "*) say "  KEPT (guard refused)  ${LINE#REFUSED }" ;;
      esac
    done < "$JUNK_LIST.out"
  else
    say "  KEPT $(wc -l < "$JUNK_LIST" | tr -d ' ') build folders: guard missing"
  fi
fi

# TIER 2 — the repo's own pruner: clean, pushed and idle trees only.
if [ "$APPLY" = 1 ]; then
  say "-- prune-stale-worktrees.sh"
  if [ -f "$STALE_PRUNER" ] && [ -f "$SAFE_PRUNE" ]; then
    # cwd is $CLONE: the pruner works on the repository it is run in.
    IDLE_HOURS=$(( IDLE_DAYS * 24 )) bash "$STALE_PRUNER" 2>&1 | grep -E "^(PRUNE|SQUASHED|Removed|removed|KEEP  \(guarded\)|KEEP  \(no guard\))" | sed 's/^/  /'
  else
    say "  SKIPPED: $STALE_PRUNER or $SAFE_PRUNE is missing; no tree removed and nothing pruned (fail closed)"
  fi
  T2=$(git worktree list | wc -l | tr -d ' ')
  # Never a bare prune: a tree on an unmounted drive is not a deleted tree (2026-11-22).
  if [ -f "$SAFE_PRUNE" ]; then
    node "$SAFE_PRUNE" --repo "$CLONE" || true
  else
    say "  PRUNE REFUSED: $SAFE_PRUNE is missing; registrations left untouched (fail closed)"
  fi
else
  say "-- prune-stale-worktrees.sh --dry-run"
  if [ -f "$STALE_PRUNER" ] && [ -f "$SAFE_PRUNE" ]; then
    IDLE_HOURS=$(( IDLE_DAYS * 24 )) bash "$STALE_PRUNER" --dry-run 2>&1 | grep -cE "^PRUNE" | sed 's/^/  prunable trees: /'
    node "$SAFE_PRUNE" --repo "$CLONE" --dry-run || true
  else
    say "  SKIPPED: $STALE_PRUNER or $SAFE_PRUNE is missing (a real run would prune nothing)"
  fi
fi

say "-- summary"
say "  build folders swept: $T1   freed: $(human $FREED)"
say "  trees archived+removed: $T3   trees left registered: $(git worktree list | wc -l | tr -d ' ')   busy trees kept: $KEPT"
# The free-space line is informational: a df without -g (GNU) must not fail the run.
df -g "$HOME" /Volumes/SmarterWork 2>/dev/null | awk 'NR==1 || /\//{printf "  %s\n", $0}' || true
