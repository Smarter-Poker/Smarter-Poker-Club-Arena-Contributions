#!/usr/bin/env bash
# Read-only host inode audit and Horse Decision Journal shard inode census.
#
# STRICT READ-ONLY CONTRACT:
#   - Zero mutations, zero sudo writes, zero SSH key additions.
#   - Remote mode accepts ONLY the Mac's fail-closed SSH aliases:
#     `ca-engine` or `ca-backup` (never raw IPs, never retries refused SSH).
#   - Local mode (`--local`) runs the exact same read-only probe locally.
#   - Reads horse-decisions/archive*/horse-journal-archive.sqlite in read-only
#     mode (O(1) via archive_meta.segments) to avoid walking millions of files.
#
# Exit codes (fail-closed):
#   0  Inode usage healthy (usedPct < warnPct)
#   1  Inode usage at warning (>= warnPct) or critical (>= abortPct)
#   3  Invalid usage, disallowed host, SSH refusal/error, or unreadable df -Pi
set -euo pipefail

MODE=""
HOST_ALIAS=""
DF_PATH="/"
DATA_DIR="/var/lib/club-arena"
TOP_N="10"
WARN_PCT="70"
ABORT_PCT="85"
DAILY_GROWTH=""

usage() {
  cat >&2 <<'EOF'
Usage: audit-host-inodes.sh (--local | --host ca-engine|ca-backup) [options]

Options:
  --local                       Run read-only inode audit on the local host
  --host <ca-engine|ca-backup>  Run read-only inode audit over fail-closed SSH alias
  --df-path <path>              Filesystem path for df -Pi check (default: /)
  --data-dir <path>             Club Arena data directory to inspect (default: /var/lib/club-arena)
  --top <N>                     Number of top inode consumers to report (default: 10)
  --warn-pct <N>                Warning inode usage threshold percent (default: 70)
  --abort-pct <N>               Cutover abort inode ceiling percent (default: 85)
  --daily-growth <N>            Override estimated daily inode growth (default: 500000)
EOF
}

emit_error_json() {
  local code="$1"
  local mode_val="$2"
  local target_val="$3"
  local msg="$4"
  python3 -B - "$code" "$mode_val" "$target_val" "$msg" <<'PY'
import json, sys
print(json.dumps({
    "schemaVersion": 1,
    "ok": False,
    "severity": "error",
    "exitCode": int(sys.argv[1]),
    "mode": sys.argv[2] or "unknown",
    "target": sys.argv[3] or "unknown",
    "error": sys.argv[4],
}, indent=2))
PY
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local)
      if [[ -n "$MODE" ]]; then
        emit_error_json 3 "unknown" "unknown" "specify exactly one of --local or --host"
        exit 3
      fi
      MODE="local"
      shift
      ;;
    --host)
      if [[ -n "$MODE" ]]; then
        emit_error_json 3 "unknown" "unknown" "specify exactly one of --local or --host"
        exit 3
      fi
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        emit_error_json 3 "remote" "" "--host requires an argument (ca-engine or ca-backup)"
        exit 3
      fi
      MODE="remote"
      HOST_ALIAS="$2"
      shift 2
      ;;
    --df-path)
      if [[ $# -lt 2 ]]; then
        emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "--df-path requires a value"
        exit 3
      fi
      DF_PATH="$2"
      shift 2
      ;;
    --data-dir)
      if [[ $# -lt 2 ]]; then
        emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "--data-dir requires a value"
        exit 3
      fi
      DATA_DIR="$2"
      shift 2
      ;;
    --top)
      if [[ $# -lt 2 ]]; then
        emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "--top requires a value"
        exit 3
      fi
      TOP_N="$2"
      shift 2
      ;;
    --warn-pct)
      if [[ $# -lt 2 ]]; then
        emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "--warn-pct requires a value"
        exit 3
      fi
      WARN_PCT="$2"
      shift 2
      ;;
    --abort-pct)
      if [[ $# -lt 2 ]]; then
        emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "--abort-pct requires a value"
        exit 3
      fi
      ABORT_PCT="$2"
      shift 2
      ;;
    --daily-growth)
      if [[ $# -lt 2 ]]; then
        emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "--daily-growth requires a value"
        exit 3
      fi
      DAILY_GROWTH="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      emit_error_json 3 "${MODE:-unknown}" "${HOST_ALIAS:-local}" "unknown argument: $1"
      exit 3
      ;;
  esac
done

if [[ -z "$MODE" ]]; then
  emit_error_json 3 "unknown" "unknown" "missing required mode: specify --local or --host ca-engine|ca-backup"
  exit 3
fi

if [[ "$MODE" == "remote" && "$HOST_ALIAS" != "ca-engine" && "$HOST_ALIAS" != "ca-backup" ]]; then
  emit_error_json 3 "remote" "$HOST_ALIAS" "disallowed SSH host '$HOST_ALIAS': only fail-closed aliases ca-engine or ca-backup are permitted"
  exit 3
fi

if ! [[ "$TOP_N" =~ ^[1-9][0-9]*$ ]] || ! [[ "$WARN_PCT" =~ ^[1-9][0-9]*$ ]] || ! [[ "$ABORT_PCT" =~ ^[1-9][0-9]*$ ]]; then
  emit_error_json 3 "$MODE" "${HOST_ALIAS:-local}" "numeric options --top, --warn-pct, and --abort-pct must be positive integers"
  exit 3
fi

if (( WARN_PCT < 1 || ABORT_PCT > 100 || WARN_PCT >= ABORT_PCT )); then
  emit_error_json 3 "$MODE" "${HOST_ALIAS:-local}" "thresholds must satisfy 1 <= --warn-pct < --abort-pct <= 100 (got warn=${WARN_PCT}, abort=${ABORT_PCT})"
  exit 3
fi

if [[ -n "$DAILY_GROWTH" ]] && ! [[ "$DAILY_GROWTH" =~ ^[0-9]+$ ]]; then
  emit_error_json 3 "$MODE" "${HOST_ALIAS:-local}" "--daily-growth must be a non-negative integer"
  exit 3
fi

PROBE_PY=$(cat <<'PY'
import json
import math
import os
import re
import sqlite3
import subprocess
import sys

mode = sys.argv[1]
target = sys.argv[2]
df_path = sys.argv[3]
data_dir = sys.argv[4]
top_n = int(sys.argv[5])
warn_pct = int(sys.argv[6])
abort_pct = int(sys.argv[7])
daily_growth_arg = sys.argv[8]

DEFAULT_DAILY_GROWTH = 500_000
MAX_SCANDIR_ENTRIES = 50_000


if not (1 <= warn_pct < abort_pct <= 100):
    raise RuntimeError(
        f"thresholds must satisfy 1 <= warn_pct < abort_pct <= 100 (got warn={warn_pct}, abort={abort_pct})"
    )


def parse_df_inodes(path):
    proc = subprocess.run(["df", "-Pi", path], capture_output=True, text=True, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(f"df -Pi {path} failed: {(proc.stderr or proc.stdout).strip()}")
    lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
    if len(lines) < 2:
        raise RuntimeError(f"df -Pi {path} returned insufficient lines")
    header = [tok.lower() for tok in lines[0].split()]
    cols = lines[-1].split()

    if "inodes" in header and "iused" in header and "ifree" in header:
        # GNU coreutils df -Pi (6 columns: Filesystem Inodes IUsed IFree IUse% Mounted on)
        total_idx = header.index("inodes")
        used_idx = header.index("iused")
        free_idx = header.index("ifree")
        pct_idx = header.index("iuse%") if "iuse%" in header else next(
            (i for i, h in enumerate(header) if h.endswith("%")), -1
        )
        if pct_idx < 0 or len(cols) <= max(total_idx, used_idx, free_idx, pct_idx):
            raise RuntimeError(f"df -Pi {path} unexpected GNU columns: {lines[-1]}")
        total = int(cols[total_idx])
        used = int(cols[used_idx])
        free = int(cols[free_idx])
        pct_raw = cols[pct_idx]
    elif "iused" in header and "ifree" in header and "%iused" in header:
        # macOS/BSD df -Pi (9 columns: Filesystem 512-blocks Used Available Capacity iused ifree %iused Mounted on)
        used_idx = header.index("iused")
        free_idx = header.index("ifree")
        pct_idx = header.index("%iused")
        if len(cols) <= max(used_idx, free_idx, pct_idx):
            raise RuntimeError(f"df -Pi {path} unexpected BSD columns: {lines[-1]}")
        used = int(cols[used_idx])
        free = int(cols[free_idx])
        total = used + free
        pct_raw = cols[pct_idx]
    else:
        raise RuntimeError(f"df -Pi {path} unrecognized header: {lines[0]}")

    pct_str = pct_raw.rstrip("%")
    if pct_str in ("", "-"):
        used_pct = round((used * 100.0) / total, 2) if total > 0 else 0
    else:
        used_pct = float(pct_str) if "." in pct_str else int(pct_str)
    return {
        "filesystem": cols[0],
        "path": path,
        "totalInodes": total,
        "usedInodes": used,
        "freeInodes": free,
        "usedPct": used_pct,
        "warnPct": warn_pct,
        "abortPct": abort_pct,
    }


def read_sqlite_shard(shard_dir):
    db_path = os.path.join(shard_dir, "horse-journal-archive.sqlite")
    if not os.path.isfile(db_path):
        return None
    conn = None
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=0.5)
        conn.execute("PRAGMA query_only=ON;")
        row = conn.execute(
            "SELECT segments, records, bytes, max_segments, max_bytes FROM archive_meta WHERE id=1"
        ).fetchone()
        if not row:
            return None
        return {
            "segments": int(row[0]),
            "records": int(row[1]),
            "bytes": int(row[2]),
            "maxSegments": int(row[3]),
            "maxBytes": int(row[4]),
            "source": "sqlite_catalog",
        }
    except Exception:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def bounded_count_entries(root_dir, limit=MAX_SCANDIR_ENTRIES):
    count = 0
    capped = False
    stack = [root_dir]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    count += 1
                    if count >= limit:
                        capped = True
                        return count, capped
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(entry.path)
                    except OSError:
                        pass
        except OSError:
            pass
    return count, capped


def shard_sort_key(name):
    if name == "archive":
        return (0, 0)
    m = re.match(r"^archive-shard-([1-9][0-9]*)$", name)
    if m:
        return (1, int(m.group(1)))
    return (2, name)


try:
    fs_info = parse_df_inodes(df_path)
except Exception as exc:
    print(json.dumps({
        "schemaVersion": 1,
        "ok": False,
        "severity": "error",
        "exitCode": 3,
        "mode": mode,
        "target": target,
        "error": str(exc),
    }, indent=2))
    sys.exit(3)

horse_shards = []
consumers = []

if os.path.isdir(data_dir):
    try:
        top_entries = sorted(os.scandir(data_dir), key=lambda e: e.name)
    except OSError:
        top_entries = []
    for entry in top_entries:
        try:
            is_dir = entry.is_dir(follow_symlinks=False)
        except OSError:
            continue
        if not is_dir:
            continue
        if entry.name == "horse-decisions":
            try:
                sub_names = sorted(os.listdir(entry.path), key=shard_sort_key)
            except OSError:
                sub_names = []
            loose_files = 0
            loose_capped = False
            for sub in sub_names:
                sub_path = os.path.join(entry.path, sub)
                if not os.path.isdir(sub_path) or os.path.islink(sub_path):
                    loose_files += 1
                    if loose_files >= MAX_SCANDIR_ENTRIES:
                        loose_capped = True
                    continue
                if sub == "archive" or re.match(r"^archive-shard-[1-9][0-9]*$", sub):
                    meta = read_sqlite_shard(sub_path)
                    if meta is not None:
                        shard_row = {
                            "shard": sub,
                            "path": sub_path,
                            **meta,
                        }
                        horse_shards.append(shard_row)
                        consumers.append({
                            "path": sub_path,
                            "inodes": meta["segments"],
                            "source": "sqlite_catalog",
                            "capped": False,
                        })
                    else:
                        cnt, capped = bounded_count_entries(sub_path)
                        horse_shards.append({
                            "shard": sub,
                            "path": sub_path,
                            "segments": cnt,
                            "source": "bounded_scandir",
                            "capped": capped,
                        })
                        consumers.append({
                            "path": sub_path,
                            "inodes": cnt,
                            "source": "bounded_scandir",
                            "capped": capped,
                        })
                else:
                    cnt, capped = bounded_count_entries(sub_path)
                    consumers.append({
                        "path": sub_path,
                        "inodes": cnt,
                        "source": "bounded_scandir",
                        "capped": capped,
                    })
            if loose_files > 0:
                consumers.append({
                    "path": entry.path,
                    "inodes": loose_files,
                    "source": "bounded_scandir",
                    "capped": loose_capped,
                })
        else:
            cnt, capped = bounded_count_entries(entry.path)
            consumers.append({
                "path": entry.path,
                "inodes": cnt,
                "source": "bounded_scandir",
                "capped": capped,
            })

consumers.sort(key=lambda c: (-c["inodes"], c["path"]))
top_consumers = consumers[:top_n]

abort_inodes = math.floor(fs_info["totalInodes"] * (abort_pct / 100.0))
inodes_remaining_to_abort = max(0, abort_inodes - fs_info["usedInodes"])

if daily_growth_arg != "":
    daily_growth = int(daily_growth_arg)
    daily_growth_source = "override"
else:
    daily_growth = DEFAULT_DAILY_GROWTH
    daily_growth_source = "default_estimate"

if fs_info["usedPct"] >= abort_pct:
    estimated_days_to_abort = 0.0
elif daily_growth > 0:
    estimated_days_to_abort = round(inodes_remaining_to_abort / float(daily_growth), 2)
else:
    estimated_days_to_abort = None

if fs_info["usedPct"] >= abort_pct:
    severity = "critical"
elif fs_info["usedPct"] >= warn_pct:
    severity = "warning"
else:
    severity = "ok"

ok = severity == "ok"
exit_code = 0 if ok else 1

report = {
    "schemaVersion": 1,
    "ok": ok,
    "severity": severity,
    "exitCode": exit_code,
    "mode": mode,
    "target": target,
    "filesystem": fs_info,
    "inodesRemainingToAbort": inodes_remaining_to_abort,
    "dailyGrowthInodes": daily_growth,
    "dailyGrowthSource": daily_growth_source,
    "estimatedDaysToAbort": estimated_days_to_abort,
    "horseJournalShards": horse_shards,
    "horseJournalTotalSegments": sum(s.get("segments", 0) for s in horse_shards),
    "topConsumers": top_consumers,
}
print(json.dumps(report, indent=2))
sys.exit(exit_code)
PY
)

if [[ "$MODE" == "local" ]]; then
  exec python3 -B - "local" "local" "$DF_PATH" "$DATA_DIR" "$TOP_N" "$WARN_PCT" "$ABORT_PCT" "$DAILY_GROWTH" <<< "$PROBE_PY"
fi

REMOTE_ARGS=$(printf '%q %q %q %q %q %q %q %q' "remote" "$HOST_ALIAS" "$DF_PATH" "$DATA_DIR" "$TOP_N" "$WARN_PCT" "$ABORT_PCT" "$DAILY_GROWTH")
set +e
case "$HOST_ALIAS" in
  ca-engine)
    REMOTE_OUT=$(ssh ca-engine "python3 -B - ${REMOTE_ARGS}" <<< "$PROBE_PY")
    REMOTE_RC=$?
    ;;
  ca-backup)
    REMOTE_OUT=$(ssh ca-backup "python3 -B - ${REMOTE_ARGS}" <<< "$PROBE_PY")
    REMOTE_RC=$?
    ;;
  *)
    emit_error_json 3 "remote" "$HOST_ALIAS" "disallowed SSH target"
    exit 3
    ;;
esac
set -e

if [[ -z "$REMOTE_OUT" || "$REMOTE_RC" -eq 255 ]]; then
  emit_error_json 3 "remote" "$HOST_ALIAS" "SSH connection failed or refused (fail-closed, not retried; rc=${REMOTE_RC})"
  exit 3
fi

if ! python3 -B -c 'import json, sys; obj = json.loads(sys.stdin.read()); assert isinstance(obj, dict)' <<< "$REMOTE_OUT" 2>/dev/null; then
  emit_error_json 3 "remote" "$HOST_ALIAS" "remote SSH output was not valid JSON (fail-closed; rc=${REMOTE_RC})"
  exit 3
fi

printf '%s\n' "$REMOTE_OUT"
exit "$REMOTE_RC"
