#!/usr/bin/env bash
# Retain the sealed/running/leased engine images plus five recent rollback tags.
# This is exact-tag garbage collection, never a generic Docker prune.
set -euo pipefail

CONTROL_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
RELEASE_SEAL="$CONTROL_DIR/engine-release-seal.py"
LEASE_ROOT="${ENGINE_RELEASE_IMAGE_LEASE_ROOT:-/var/lib/club-arena/engine-image-leases}"
LEASE_ORPHAN_MAX_AGE_SECONDS="${ENGINE_IMAGE_LEASE_ORPHAN_MAX_AGE_SECONDS:-604800}"
CONTROL_STAGING_ROOT="${CONTROL_STAGING_ROOT:-${ENGINE_CONTROL_STAGING_ROOT:-/var/lib/club-arena/control-staging}}"
BUILD_CONTEXTS_ROOT="${BUILD_CONTEXTS_ROOT:-${ENGINE_BUILD_CONTEXT_ROOT:-/var/lib/club-arena/engine-build-contexts}}"
INTAKE_REQUESTS_ROOT="${INTAKE_REQUESTS_ROOT:-${ENGINE_RELEASE_INTAKE_ROOT:-/var/lib/club-arena/engine-intake-requests}}"
RELEASE_REQUESTS_ROOT="${ENGINE_RELEASE_REQUEST_ROOT:-/var/lib/club-arena/engine-release-requests}"
RELEASE_RESULTS_ROOT="${ENGINE_RELEASE_RESULT_DIR:-/var/lib/club-arena/engine-release-results}"
INODE_RETENTION_MIN_AGE_MINUTES="${ENGINE_INODE_RETENTION_MIN_AGE_MINUTES:-1440}"
BUILD_LOCK="${ENGINE_BUILD_LOCK_FILE:-/var/lock/club-arena-engine-build.lock}"
IMAGE_REPO="${IMAGE_REPO:-club-arena-engine}"
PRESTAGE_REPO="${PRESTAGE_REPO:-club-arena-prestage}"
PRESTAGE_IMAGE_MAX_AGE_SECONDS="${PRESTAGE_IMAGE_MAX_AGE_SECONDS:-86400}"
CONTAINER="${CONTAINER:-club-arena-engine}"
MAX_SECONDS="${ENGINE_IMAGE_RETENTION_MAX_SECONDS:-60}"

die() {
  echo "[retain-engine-images] FATAL: $*" >&2
  exit 1
}

[ "$(id -u)" = 0 ] || die 'must run as root'
[[ "$MAX_SECONDS" =~ ^[1-9][0-9]*$ ]] && [ "$MAX_SECONDS" -le 300 ] \
  || die 'retention deadline must be between one and 300 seconds'
[[ "$PRESTAGE_IMAGE_MAX_AGE_SECONDS" =~ ^[1-9][0-9]*$ ]] \
  || die 'prestage image max age must be a positive integer number of seconds'
[[ "$LEASE_ORPHAN_MAX_AGE_SECONDS" =~ ^[1-9][0-9]*$ ]] \
  || die 'lease orphan max age must be a positive integer number of seconds'
DEADLINE=$(( $(date +%s) + MAX_SECONDS ))

remaining_seconds() {
  local remaining=$((DEADLINE - $(date +%s)))
  [ "$remaining" -gt 0 ] || die 'image retention deadline expired'
  printf '%s\n' "$remaining"
}

bounded() {
  local remaining
  remaining="$(remaining_seconds)"
  timeout --signal=TERM --kill-after=2s "${remaining}s" "$@"
}

install -d -m 0700 "$LEASE_ROOT"
python3 - "$LEASE_ROOT" "$(dirname "$LEASE_ROOT")" <<'PY'
import os, sys
for path in sys.argv[1:]:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try: os.fsync(fd)
    finally: os.close(fd)
PY
exec 7>"$BUILD_LOCK"
LOCK_WAIT="$(remaining_seconds)"
[ "$LOCK_WAIT" -le 30 ] || LOCK_WAIT=30
flock -w "$LOCK_WAIT" 7 || die 'engine image build lock is unavailable for retention'

declare -A protected=()
declare -a validated_lease_files=()
declare -a validated_lease_names=()
declare -a validated_lease_shas=()
shopt -s nullglob
for file in "$LEASE_ROOT"/*.lease; do
  lease_name="$(basename "$file")"
  [[ "$lease_name" =~ ^[1-9][0-9]*(-[1-9][0-9]*)?\.lease$ ]] \
    || die 'engine image lease directory contains an invalid entry'
  mapfile -t lease_lines < "$file" || die 'engine image lease is unreadable'
  [ "${#lease_lines[@]}" = 1 ] || die 'engine image lease has an invalid field count'
  leased_sha="${lease_lines[0]}"
  [[ "$leased_sha" =~ ^[0-9a-f]{40}$ ]] || die 'engine image lease has an invalid SHA'
  validated_lease_files+=("$file")
  validated_lease_names+=("$lease_name")
  validated_lease_shas+=("$leased_sha")
done

desired_sha="$($RELEASE_SEAL get desired-sha)"
protected["$desired_sha"]=1
running_sha="$(bounded docker container inspect -f '{{index .Config.Labels "sp.release.sha"}}' "$CONTAINER")"
[[ "$running_sha" =~ ^[0-9a-f]{40}$ ]] || die 'running engine has no exact release label during retention'
protected["$running_sha"]=1

declare -A container_ref_holder=()
declare -A container_id_holder=()
declare -A live_container_ids=()
declare -A live_container_shas=()
live_container_shas["$running_sha"]=1
containers="$(bounded docker ps -a --no-trunc --format '{{.Image}}\t{{.ID}}\t{{.Status}}')" \
  || die 'could not list containers inside the retention deadline'
while IFS=$'\t' read -r c_image c_id c_status; do
  [ -n "$c_id" ] || continue
  c_holder="$c_id (${c_status:-unknown})"
  if [ -n "$c_image" ] && [ -z "${container_ref_holder[$c_image]:-}" ]; then
    container_ref_holder["$c_image"]="$c_holder"
  fi
  if [[ "$c_image" =~ ^sha256:[0-9a-f]{64}$ ]] && [ -z "${container_id_holder[$c_image]:-}" ]; then
    container_id_holder["$c_image"]="$c_holder"
  fi
  c_img_id="$(bounded docker container inspect -f '{{.Image}}' "$c_id")" \
    || die "could not inspect container $c_id during retention"
  if [ -n "$c_img_id" ] && [ -z "${container_id_holder[$c_img_id]:-}" ]; then
    container_id_holder["$c_img_id"]="$c_holder"
  fi
  if [[ "${c_status:-}" =~ ^(Up|Restarting)($|[[:space:]]) ]]; then
    if [[ "$c_image" =~ ^${IMAGE_REPO}:([0-9a-f]{40})$ ]]; then
      live_container_shas["${BASH_REMATCH[1]}"]=1
    fi
    if [[ "$c_img_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      live_container_ids["$c_img_id"]=1
    fi
  fi
done <<< "$containers"

container_holder_for() {
  local ref="$1"
  local img_id="${2:-}"
  if [ -n "$ref" ] && [ -n "${container_ref_holder[$ref]:-}" ]; then
    printf '%s\n' "${container_ref_holder[$ref]}"
    return 0
  fi
  if [ -n "$img_id" ] && [ -n "${container_id_holder[$img_id]:-}" ]; then
    printf '%s\n' "${container_id_holder[$img_id]}"
    return 0
  fi
  return 1
}

kept_extra=0
removed=0
skipped=0
declare -A protected_ids=()
refs="$(bounded docker image ls --no-trunc "$IMAGE_REPO" --format '{{.Repository}}:{{.Tag}}\t{{.ID}}')" \
  || die 'could not list engine image tags inside the retention deadline'

while IFS=$'\t' read -r ref ref_id; do
  [ -n "$ref" ] || continue
  if [[ "$ref" =~ ^${IMAGE_REPO}:([0-9a-f]{40})$ ]] && [ "${live_container_ids[$ref_id]:-0}" = 1 ]; then
    live_container_shas["${BASH_REMATCH[1]}"]=1
  fi
done <<< "$refs"

# Probe active/activating intake and release systemd units once for both lease
# retirement and control-staging liveness gating (fail-closed if unavailable).
systemd_probe="$(python3 -B - <<'PY' 2>/dev/null || echo '0'
import re, subprocess
try:
    proc = subprocess.run(
        [
            "systemctl", "list-units", "--all", "--plain", "--no-legend",
            "club-arena-engine-intake-v1@*",
            "club-arena-engine-release-v1@*",
        ],
        capture_output=True,
        text=True,
        timeout=5,
    )
except Exception:
    print("0")
    raise SystemExit(0)
if proc.returncode != 0:
    print("0")
    raise SystemExit(0)
pat = re.compile(r"^club-arena-engine-(?:intake|release)-v1@([1-9][0-9]*(?:-[1-9][0-9]*)?)\.(?:service|path)$")
keys = set()
for line in proc.stdout.splitlines():
    parts = line.split()
    if len(parts) < 3:
        continue
    if parts[2] not in ("active", "activating", "reloading", "deactivating"):
        continue
    m = pat.fullmatch(parts[0])
    if m:
        keys.add(m.group(1))
print("1 " + " ".join(sorted(keys)))
PY
)"
read -r SYSTEMD_QUERY_OK SYSTEMD_ACTIVE_KEYS <<< "${systemd_probe:-0}"

retired_leases=0
if [ "${#validated_lease_files[@]}" -gt 0 ]; then
  live_shas_list="$(printf '%s ' "${!live_container_shas[@]}")"
  lease_decisions="$(
    for idx in "${!validated_lease_files[@]}"; do
      printf '%s\t%s\t%s\n' "${validated_lease_files[$idx]}" "${validated_lease_names[$idx]}" "${validated_lease_shas[$idx]}"
    done | python3 -B -c '
import json
from pathlib import Path
import re
import sys
import time

results_root = Path(sys.argv[1])
orphan_max_age = int(sys.argv[2])
systemd_ok = sys.argv[3] == "1"
active_units = set(sys.argv[4].split())
live_shas = set(sys.argv[5].split())
now = time.time()
run_key_re = re.compile(r"^[1-9][0-9]*(?:-[1-9][0-9]*)?$")
terminal_outcomes = {"sealed", "already-released", "failed", "superseded", "aborted", "cancelled"}


def has_terminal_result(key: str) -> bool:
    if not run_key_re.fullmatch(key):
        return False
    if not results_root.is_dir() or results_root.is_symlink():
        return False
    candidate = results_root / f"{key}.json"
    if candidate.is_symlink() or not candidate.is_file():
        return False
    try:
        if candidate.resolve().parent != results_root.resolve():
            return False
        data = json.loads(candidate.read_text(encoding="utf-8"))
    except Exception:
        return False
    return isinstance(data, dict) and data.get("result") in terminal_outcomes


for raw_line in sys.stdin:
    line = raw_line.rstrip("\r\n")
    if not line:
        continue
    file_path, lease_name, leased_sha = line.split("\t", 2)
    key = lease_name[:-6] if lease_name.endswith(".lease") else lease_name
    try:
        age = max(0.0, now - Path(file_path).lstat().st_mtime)
    except OSError:
        print(f"keep\tstat-error\t{file_path}\t{lease_name}\t{leased_sha}")
        continue
    if key in active_units:
        print(f"keep\tactive-unit\t{file_path}\t{lease_name}\t{leased_sha}")
        continue
    if has_terminal_result(key):
        if systemd_ok or age >= 86400:
            print(f"retire\tterminal-result\t{file_path}\t{lease_name}\t{leased_sha}")
        else:
            print(f"keep\tterminal-fresh-no-systemd\t{file_path}\t{lease_name}\t{leased_sha}")
        continue
    if age > orphan_max_age and leased_sha not in live_shas:
        print(f"retire\tstale-orphan-gt-7d\t{file_path}\t{lease_name}\t{leased_sha}")
        continue
    print(f"keep\tactive-or-fresh\t{file_path}\t{lease_name}\t{leased_sha}")
' "$RELEASE_RESULTS_ROOT" "$LEASE_ORPHAN_MAX_AGE_SECONDS" "${SYSTEMD_QUERY_OK:-0}" "${SYSTEMD_ACTIVE_KEYS:-}" "$live_shas_list"
  )"
  while IFS=$'\t' read -r decision reason file_path lease_name leased_sha; do
    [ -n "$decision" ] || continue
    if [ "$decision" = retire ]; then
      rm -f -- "$file_path" || true
      echo "[retain-engine-images] retired orphaned lease $lease_name ($reason; unpinned $leased_sha)"
      retired_leases=$((retired_leases + 1))
    else
      protected["$leased_sha"]=1
    fi
  done <<< "$lease_decisions"
  if [ "$retired_leases" -gt 0 ]; then
    python3 -B - "$LEASE_ROOT" <<'PY' 2>/dev/null || true
import os, sys
fd = os.open(sys.argv[1], os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
try: os.fsync(fd)
finally: os.close(fd)
PY
  fi
fi
while IFS=$'\t' read -r ref ref_id; do
  [ -n "$ref" ] || continue
  if [[ "$ref" =~ ^${IMAGE_REPO}:[0-9a-f]{40}-candidate-[1-9][0-9]*$ ]]; then
    if holder="$(container_holder_for "$ref" "$ref_id")"; then
      echo "[retain-engine-images] skipping referenced candidate tag $ref (container $holder)"
      skipped=$((skipped + 1))
      continue
    fi
    bounded docker image rm "$ref" >/dev/null \
      || die "could not retire abandoned candidate tag $ref"
    removed=$((removed + 1))
    continue
  fi
  ref_sha="${ref#"$IMAGE_REPO:"}"
  [[ "$ref_sha" =~ ^[0-9a-f]{40}$ ]] || continue
  if [ "${protected[$ref_sha]:-0}" = 1 ]; then
    if [[ "$ref_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      protected_ids["$ref_id"]=1
    fi
    continue
  fi
  if [ "$kept_extra" -lt 5 ]; then
    protected["$ref_sha"]=1
    if [[ "$ref_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      protected_ids["$ref_id"]=1
    fi
    kept_extra=$((kept_extra + 1))
    continue
  fi
  if holder="$(container_holder_for "$ref" "$ref_id")"; then
    echo "[retain-engine-images] skipping referenced engine tag $ref (container $holder)"
    skipped=$((skipped + 1))
    continue
  fi
  bounded docker image rm "$ref" >/dev/null || die "could not retire unleased engine tag $ref"
  removed=$((removed + 1))
done <<< "$refs"

# Replacing an unproven exact-SHA tag can leave the old Club Arena-built image
# dangling. Remove only images carrying this repository's build-contract and
# revision labels, and never a revision protected by the seal/running/leases.
dangling_ids="$(bounded docker image ls --no-trunc --filter dangling=true --format '{{.ID}}')" \
  || die 'could not list dangling images inside the retention deadline'
while IFS= read -r image_id; do
  [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || continue
  revision="$(bounded docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_id")" \
    || die "could not inspect dangling image $image_id"
  contract="$(bounded docker image inspect -f '{{index .Config.Labels "com.smarterpoker.engine.build-contract"}}' "$image_id")" \
    || die "could not inspect dangling image contract $image_id"
  [ "$contract" = clean-server-archive-v1 ] || continue
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]] || die 'Club Arena-built dangling image has an invalid revision label'
  [ "${protected[$revision]:-0}" = 1 ] && continue
  if holder="$(container_holder_for "$image_id" "$image_id")"; then
    echo "[retain-engine-images] skipping referenced dangling engine image $image_id (container $holder)"
    skipped=$((skipped + 1))
    continue
  fi
  bounded docker image rm "$image_id" >/dev/null \
    || die "could not retire unprotected dangling engine image $image_id"
  removed=$((removed + 1))
done <<< "$dangling_ids"

# Prune stale (>24h default) abandoned transport tags (`club-arena-prestage:*`)
# that are not referenced by any container, do not share an image ID with any
# protected (sealed/running/leased/rollback) engine image, and were not created
# within PRESTAGE_IMAGE_MAX_AGE_SECONDS. Never touches `hvh-reader:*` or any
# other repository.
pruned_prestage=0
preserved_prestage=0
now_epoch="$(date +%s)"
prestage_refs="$(bounded docker image ls --no-trunc "$PRESTAGE_REPO" --format '{{.Repository}}:{{.Tag}}\t{{.ID}}')" \
  || die 'could not list prestage image tags inside the retention deadline'
prestage_created_payload=''
while IFS=$'\t' read -r p_ref p_id; do
  [ -n "$p_ref" ] || continue
  [[ "$p_ref" == "${PRESTAGE_REPO}:"* ]] || continue
  p_tag="${p_ref#"$PRESTAGE_REPO:"}"
  [ -n "$p_tag" ] && [ "$p_tag" != '<none>' ] || continue
  if holder="$(container_holder_for "$p_ref" "$p_id")"; then
    echo "[retain-engine-images] skipping referenced prestage tag $p_ref (container $holder)"
    skipped=$((skipped + 1))
    preserved_prestage=$((preserved_prestage + 1))
    continue
  fi
  if [[ "$p_id" =~ ^sha256:[0-9a-f]{64}$ ]] && [ "${protected_ids[$p_id]:-0}" = 1 ]; then
    preserved_prestage=$((preserved_prestage + 1))
    continue
  fi
  [ "$((DEADLINE - $(date +%s)))" -gt 0 ] || die 'image retention deadline expired'
  p_created=''
  p_inspect_rc=0
  p_created="$(bounded docker image inspect -f '{{.Created}}' "$p_ref" 2>/dev/null)" || p_inspect_rc=$?
  if [ "$p_inspect_rc" -eq 124 ] || [ "$p_inspect_rc" -eq 137 ] || [ "$((DEADLINE - $(date +%s)))" -le 0 ]; then
    die 'image retention deadline expired'
  fi
  if [ "$p_inspect_rc" -ne 0 ] || [ -z "$p_created" ]; then
    preserved_prestage=$((preserved_prestage + 1))
    continue
  fi
  prestage_created_payload+="${p_ref}"$'\t'"${p_created}"$'\n'
done <<< "$prestage_refs"
if [ -n "$prestage_created_payload" ]; then
  [ "$((DEADLINE - $(date +%s)))" -gt 0 ] || die 'image retention deadline expired'
  prestage_ages="$(printf '%s' "$prestage_created_payload" | python3 -B -c '
from datetime import datetime, timezone
import re, sys
now = int(sys.argv[1])
pat = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$")
for line in sys.stdin:
    line = line.rstrip("\r\n")
    if "\t" not in line:
        continue
    ref, raw = line.split("\t", 1)
    raw = raw.strip()
    m = pat.match(raw)
    if not m:
        print(f"{ref}\t-1")
        continue
    frac = (m.group(2) or "")[:6].ljust(6, "0")
    tz = "+00:00" if m.group(3) == "Z" else m.group(3)
    try:
        dt = datetime.fromisoformat(f"{m.group(1)}.{frac}{tz}").astimezone(timezone.utc)
        print(f"{ref}\t{int(now - dt.timestamp())}")
    except ValueError:
        print(f"{ref}\t-1")
' "$now_epoch")" || die 'could not compute prestage image ages'
  while IFS=$'\t' read -r p_ref p_age; do
    [ -n "$p_ref" ] || continue
    if ! [[ "$p_age" =~ ^[0-9]+$ ]] || [ "$p_age" -le "$PRESTAGE_IMAGE_MAX_AGE_SECONDS" ]; then
      preserved_prestage=$((preserved_prestage + 1))
      continue
    fi
    [ "$((DEADLINE - $(date +%s)))" -gt 0 ] || die 'image retention deadline expired'
    p_rm_rc=0
    bounded docker image rm "$p_ref" >/dev/null || p_rm_rc=$?
    if [ "$p_rm_rc" -ne 0 ]; then
      if [ "$p_rm_rc" -eq 124 ] || [ "$p_rm_rc" -eq 137 ] || [ "$((DEADLINE - $(date +%s)))" -le 0 ]; then
        die 'image retention deadline expired'
      fi
      echo "[retain-engine-images] WARN: could not retire stale prestage tag $p_ref (exit $p_rm_rc); continuing" >&2
      preserved_prestage=$((preserved_prestage + 1))
      continue
    fi
    pruned_prestage=$((pruned_prestage + 1))
    removed=$((removed + 1))
  done <<< "$prestage_ages"
fi
echo "[retain-engine-images] prestage image hygiene: pruned ${pruned_prestage} stale ${PRESTAGE_REPO}:* image(s) (max age ${PRESTAGE_IMAGE_MAX_AGE_SECONDS}s, preserved ${preserved_prestage})"

# Bounded, fail-safe release-owned inode hygiene: prune stale (>24h) unreferenced
# staging and build-context subdirectories and run a bounded BuildKit cache prune.
# Never runs a whole-daemon system prune and never touches protected non-release
# paths (horse-decisions, hvh-preserve-*, restoration-archive-*,
# engine-image-leases, engine-intake-requests) or any active intake-referenced
# staging directory.
hygiene_counts="$(python3 -B - "$CONTROL_STAGING_ROOT" "$BUILD_CONTEXTS_ROOT" "$INTAKE_REQUESTS_ROOT" "$RELEASE_REQUESTS_ROOT" "$INODE_RETENTION_MIN_AGE_MINUTES" "$RELEASE_RESULTS_ROOT" "${SYSTEMD_QUERY_OK:-0}" "${SYSTEMD_ACTIVE_KEYS:-}" <<'PY' || echo '0 0 0 0'
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time

staging_root = Path(sys.argv[1])
contexts_root = Path(sys.argv[2])
intake_root = Path(sys.argv[3])
release_req_root = Path(sys.argv[4])
min_age_seconds = max(60, int(sys.argv[5]) * 60)
results_root = Path(sys.argv[6])
systemd_ok = sys.argv[7] == "1"
active_systemd_keys = set(sys.argv[8].split())
now = time.time()
cutoff = now - min_age_seconds
active_request_max_age_seconds = 86400
run_key_re = re.compile(r"^[1-9][0-9]*(?:-[1-9][0-9]*)?$")
terminal_outcomes = {"sealed", "already-released", "failed", "superseded", "aborted", "cancelled"}

PROTECTED_EXACT = {
    "horse-decisions",
    "engine-image-leases",
    "engine-intake-requests",
}
PROTECTED_PREFIXES = (
    "hvh-preserve-",
    "restoration-archive-",
)


def is_protected_name(name: str) -> bool:
    return name in PROTECTED_EXACT or any(name.startswith(p) for p in PROTECTED_PREFIXES)


def has_terminal_result(key: str) -> bool:
    if not run_key_re.fullmatch(key):
        return False
    if not results_root.is_dir() or results_root.is_symlink():
        return False
    candidate = results_root / f"{key}.json"
    if candidate.is_symlink() or not candidate.is_file():
        return False
    try:
        if candidate.resolve().parent != results_root.resolve():
            return False
        data = json.loads(candidate.read_text(encoding="utf-8"))
    except Exception:
        return False
    return isinstance(data, dict) and data.get("result") in terminal_outcomes


def collect_active_refs(roots: list[Path]) -> tuple[set[str], list[str]]:
    names: set[str] = set(active_systemd_keys)
    bodies: list[str] = []
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        try:
            entries = list(root.iterdir())
        except OSError:
            continue
        for entry in entries:
            entry_name = entry.name
            if entry_name.startswith("."):
                continue
            stem = entry_name.split(".", 1)[0]
            key = stem if run_key_re.fullmatch(stem) else None
            try:
                entry_mtime = entry.lstat().st_mtime
            except OSError:
                continue
            is_fresh = (now - entry_mtime) < active_request_max_age_seconds
            unit_active = key is not None and key in active_systemd_keys
            terminal = key is not None and has_terminal_result(key)
            if unit_active:
                is_active = True
            elif not systemd_ok:
                # Fail-closed when systemd cannot be queried: preserve <24h
                # requests rather than pinning 6-month-old terminal history.
                is_active = is_fresh
            else:
                is_active = (not terminal) and is_fresh
            if not is_active:
                continue
            names.add(entry_name)
            if stem:
                names.add(stem)
            if entry.is_file() and not entry.is_symlink():
                try:
                    with entry.open("rb") as fh:
                        raw = fh.read(65536)
                    bodies.append(raw.decode("utf-8", errors="ignore"))
                except OSError:
                    continue
    return names, bodies


def is_referenced(dir_name: str, full_path: str, names: set[str], bodies: list[str]) -> bool:
    if dir_name in names:
        return True
    for body in bodies:
        if dir_name in body or full_path in body:
            return True
    return False


active_names, active_bodies = collect_active_refs([intake_root, release_req_root])
pruned_staging = 0
preserved_staging = 0
pruned_contexts = 0

if staging_root.is_dir() and not staging_root.is_symlink():
    resolved_root = staging_root.resolve()
    try:
        children = list(staging_root.iterdir())
    except OSError:
        children = []
    for child in children:
        if child.is_symlink() or not child.is_dir():
            continue
        if is_protected_name(child.name):
            continue
        try:
            if child.resolve().parent != resolved_root:
                continue
            mtime = child.lstat().st_mtime
        except OSError:
            continue
        if mtime >= cutoff:
            continue
        if is_referenced(child.name, str(child), active_names, active_bodies):
            preserved_staging += 1
            continue
        try:
            shutil.rmtree(child)
            pruned_staging += 1
        except OSError:
            continue

if contexts_root.is_dir() and not contexts_root.is_symlink():
    resolved_ctx = contexts_root.resolve()
    try:
        children = list(contexts_root.iterdir())
    except OSError:
        children = []
    for child in children:
        if child.is_symlink() or not child.is_dir():
            continue
        if is_protected_name(child.name):
            continue
        try:
            if child.resolve().parent != resolved_ctx:
                continue
            mtime = child.lstat().st_mtime
        except OSError:
            continue
        if mtime >= cutoff:
            continue
        try:
            shutil.rmtree(child)
            pruned_contexts += 1
        except OSError:
            continue

pruned_histograms = 0
hist_pat = re.compile(r'^\.[^/]*\.freeze-drain-histogram\.[^/]*\.json(?:\.tmp\.\d+)?$')
if release_req_root.is_dir() and not release_req_root.is_symlink():
    resolved_req = release_req_root.resolve()
    try:
        req_children = list(release_req_root.iterdir())
    except OSError:
        req_children = []
    for child in req_children:
        if child.is_symlink() or not child.is_file():
            continue
        if not hist_pat.fullmatch(child.name):
            continue
        try:
            if child.resolve().parent != resolved_req:
                continue
            mtime = child.lstat().st_mtime
        except OSError:
            continue
        if mtime >= cutoff:
            continue
        try:
            child.unlink()
            pruned_histograms += 1
        except OSError:
            continue

print(f"{pruned_staging} {preserved_staging} {pruned_contexts} {pruned_histograms}")
PY
)"
read -r pruned_staging preserved_staging pruned_contexts pruned_histograms <<< "${hygiene_counts:-0 0 0 0}"

if [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
  builder_prune_err=''
  builder_prune_rc=0
  builder_prune_err="$(bounded docker builder prune --force --filter until=168h --max-used-space 10GB 2>&1 >/dev/null)" || builder_prune_rc=$?
  if [ "$builder_prune_rc" -ne 0 ]; then
    echo "[retain-engine-images] WARN: docker builder prune failed (exit $builder_prune_rc): ${builder_prune_err:-no stderr}" >&2
  fi
fi

inode_pct="$(df -ih / 2>/dev/null | awk 'NR==2 { for (i=1; i<=NF; i++) if ($i ~ /%$/) { print $i; exit } }')"
[ -n "$inode_pct" ] || inode_pct='unknown'
echo "[retain-engine-images] inode hygiene: pruned ${pruned_staging:-0} stale control-staging dir(s) (${preserved_staging:-0} active-intake preserved), ${pruned_contexts:-0} stale build-context dir(s), ${pruned_histograms:-0} stale histogram dotfile(s); root inode usage: $inode_pct"

if [ "$skipped" -gt 0 ]; then
  echo "retained sealed, running, leased, and $kept_extra rollback engine tag(s); removed $removed; skipped $skipped container-referenced image(s)"
else
  echo "retained sealed, running, leased, and $kept_extra rollback engine tag(s); removed $removed"
fi
