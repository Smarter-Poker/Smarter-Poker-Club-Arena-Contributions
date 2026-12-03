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
SYSTEMD_UNIT_DIR="${ENGINE_SYSTEMD_UNIT_DIR:-/etc/systemd/system}"
SYSTEMD_UNIT_ORPHAN_MAX_AGE_SECONDS="${ENGINE_SYSTEMD_UNIT_ORPHAN_MAX_AGE_SECONDS:-604800}"
JOURNALD_CONF_DIR="${ENGINE_JOURNALD_CONF_DIR:-/etc/systemd/journald.conf.d}"
JOURNALD_MAX_USE="${ENGINE_JOURNALD_MAX_USE:-1G}"
JOURNALD_MAX_RETENTION="${ENGINE_JOURNALD_MAX_RETENTION:-14day}"
ENGINE_STATE_DIR="${ENGINE_RELEASE_STATE_DIR:-/var/lib/club-arena}"
ENGINE_AUDIT_FILE="${ENGINE_RELEASE_AUDIT_FILE:-$ENGINE_STATE_DIR/engine-release-audit.jsonl}"
ENGINE_SEAL_FILE="${ENGINE_RELEASE_STATE_FILE:-$ENGINE_STATE_DIR/engine-release-seal.json}"
AUDIT_BACKUP_ROOT="${ENGINE_AUDIT_BACKUP_ROOT:-$ENGINE_STATE_DIR/audit-backups}"
AUDIT_BACKUP_KEEP_DAYS="${ENGINE_AUDIT_BACKUP_KEEP_DAYS:-14}"
INODE_RETENTION_MIN_AGE_MINUTES="${ENGINE_INODE_RETENTION_MIN_AGE_MINUTES:-1440}"
BUILD_LOCK="${ENGINE_BUILD_LOCK_FILE:-/var/lock/club-arena-engine-build.lock}"
IMAGE_REPO="${IMAGE_REPO:-club-arena-engine}"
PRESTAGE_REPO="${PRESTAGE_REPO:-club-arena-prestage}"
PRESTAGE_IMAGE_MAX_AGE_SECONDS="${PRESTAGE_IMAGE_MAX_AGE_SECONDS:-86400}"
SCALE_CONTAINER_MAX_AGE_SECONDS="${ENGINE_SCALE_CONTAINER_MAX_AGE_SECONDS:-604800}"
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
[[ "$SCALE_CONTAINER_MAX_AGE_SECONDS" =~ ^[1-9][0-9]*$ ]] \
  || die 'scale container max age must be a positive integer number of seconds'
[[ "$LEASE_ORPHAN_MAX_AGE_SECONDS" =~ ^[1-9][0-9]*$ ]] \
  || die 'lease orphan max age must be a positive integer number of seconds'
[[ "$SYSTEMD_UNIT_ORPHAN_MAX_AGE_SECONDS" =~ ^[1-9][0-9]*$ ]] \
  || die 'systemd unit orphan max age must be a positive integer number of seconds'
[[ "$AUDIT_BACKUP_KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] \
  || die 'audit backup keep days must be a positive integer'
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

# Bounded, fail-safe retirement of ancient (>7d default, status=exited)
# `ca-native-scale-*` qualification containers BEFORE engine image retention so
# abandoned scale-fixture images are unpinned cleanly. Never force-removes and
# never touches running containers, `club-arena-engine*`, or any non-scale
# container.
removed_scale_containers=0
if [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
  scale_candidates="$(bounded docker ps -a --no-trunc --filter status=exited --filter 'name=^/ca-native-scale-' --format '{{.Names}}\t{{.ID}}\t{{.Status}}' 2>/dev/null || true)"
  scale_inspect_payload=''
  while IFS=$'\t' read -r s_name s_id s_status; do
    s_name="${s_name#/}"
    [[ "$s_name" =~ ^ca-native-scale-[A-Za-z0-9._-]+$ ]] || continue
    [[ "$s_id" =~ ^[0-9a-f]{12,64}$ ]] || continue
    [[ "${s_status:-}" =~ ^Exited[[:space:]] ]] || continue
    [ "$((DEADLINE - $(date +%s)))" -gt 2 ] || break
    s_inspect="$(bounded docker container inspect -f '{{.Name}}\t{{.State.Status}}\t{{.State.Running}}\t{{.State.FinishedAt}}' "$s_id" 2>/dev/null || true)"
    [ -n "$s_inspect" ] || continue
    scale_inspect_payload+="${s_id}"$'\t'"${s_name}"$'\t'"${s_inspect}"$'\n'
  done <<< "$scale_candidates"
  if [ -n "$scale_inspect_payload" ]; then
    scale_now_epoch="$(date +%s)"
    scale_eligible="$(printf '%s' "$scale_inspect_payload" | python3 -B -c '
from datetime import datetime, timezone
import re, sys
now = int(sys.argv[1])
max_age = int(sys.argv[2])
name_re = re.compile(r"^ca-native-scale-[A-Za-z0-9._-]+$")
ts_re = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$")
for raw in sys.stdin:
    line = raw.rstrip("\r\n")
    parts = line.split("\t")
    if len(parts) != 6:
        continue
    cid, expected_name, inspected_name, status, running, finished = parts
    clean_name = inspected_name.lstrip("/")
    if clean_name != expected_name or not name_re.fullmatch(clean_name):
        continue
    if clean_name.startswith("club-arena-engine"):
        continue
    if status != "exited" or running.lower() != "false":
        continue
    finished = finished.strip()
    if finished.startswith("0001-01-01"):
        continue
    m = ts_re.match(finished)
    if not m:
        continue
    frac = (m.group(2) or "")[:6].ljust(6, "0")
    tz = "+00:00" if m.group(3) == "Z" else m.group(3)
    try:
        dt = datetime.fromisoformat(f"{m.group(1)}.{frac}{tz}").astimezone(timezone.utc)
    except ValueError:
        continue
    if (now - dt.timestamp()) > max_age:
        print(f"{cid}\t{clean_name}")
' "$scale_now_epoch" "$SCALE_CONTAINER_MAX_AGE_SECONDS" 2>/dev/null || true)"
    while IFS=$'\t' read -r s_cid s_cname; do
      [ -n "$s_cid" ] || continue
      [[ "$s_cname" =~ ^ca-native-scale-[A-Za-z0-9._-]+$ ]] || continue
      [ "$((DEADLINE - $(date +%s)))" -gt 2 ] || break
      s_rm_err=''
      s_rm_rc=0
      s_rm_err="$(bounded docker container rm "$s_cid" 2>&1 >/dev/null)" || s_rm_rc=$?
      if [ "$s_rm_rc" -eq 0 ]; then
        removed_scale_containers=$((removed_scale_containers + 1))
      else
        echo "[retain-engine-images] WARN: could not retire ancient scale container $s_cname ($s_cid, exit $s_rm_rc): ${s_rm_err:-no stderr}" >&2
      fi
    done <<< "$scale_eligible"
  fi
fi
echo "[retain-engine-images] scale container hygiene: removed ${removed_scale_containers} ancient (>${SCALE_CONTAINER_MAX_AGE_SECONDS}s exited) ca-native-scale-* container(s)"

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
            "club-arena-engine-legacy-reconciliation-v1@*",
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
pat = re.compile(r"^club-arena-engine-(?:intake|release|legacy-reconciliation)-v1@([1-9][0-9]*(?:-[1-9][0-9]*)?)\.(?:service|path)$")
keys = set()
for line in proc.stdout.splitlines():
    parts = line.split()
    if len(parts) < 3:
        continue
    if parts[2] in ("inactive", "failed"):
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
    "audit-backups",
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

# Bounded, fail-safe retirement of completed stale per-run systemd unit files
# and explicit systemd mask symlinks (`-> /dev/null`) under SYSTEMD_UNIT_DIR.
# Only touches concrete @<digits>-<digits> instance files/masks whose systemd
# unit is proven inactive/not-loaded (fail-closed if SYSTEMD_QUERY_OK != 1) AND
# whose engine-release-results/<key>.json is terminal OR older than
# SYSTEMD_UNIT_ORPHAN_MAX_AGE_SECONDS (7 days). Refuses symlinks to any target
# other than `/dev/null`, and never touches template @.service/@.path files,
# bounded-restarts.conf, hygiene-write-paths.conf, crash-restart, money-health,
# or verify units.
retired_units=0
daemon_reloaded=0
if [ "${SYSTEMD_QUERY_OK:-0}" = 1 ] && [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
  if [ -d "$SYSTEMD_UNIT_DIR" ] && [ ! -L "$SYSTEMD_UNIT_DIR" ] && [ -w "$SYSTEMD_UNIT_DIR" ]; then
    retired_units="$(python3 -B - "$SYSTEMD_UNIT_DIR" "$RELEASE_RESULTS_ROOT" "$SYSTEMD_UNIT_ORPHAN_MAX_AGE_SECONDS" "${SYSTEMD_ACTIVE_KEYS:-}" <<'PY' || echo '0'
import json
import os
from pathlib import Path
import re
import sys
import time

unit_dir = Path(sys.argv[1])
results_root = Path(sys.argv[2])
orphan_max_age = int(sys.argv[3])
active_keys = set(sys.argv[4].split())
now = time.time()
per_run_re = re.compile(
    r"^club-arena-engine-(?:intake-v1@([1-9][0-9]*-[1-9][0-9]*)\.(?:service|path)|(?:release|legacy-reconciliation)-v1@([1-9][0-9]*-[1-9][0-9]*)\.service)$"
)
run_key_re = re.compile(r"^[1-9][0-9]*-[1-9][0-9]*$")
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


retired = 0
if unit_dir.is_dir() and not unit_dir.is_symlink():
    resolved_unit_dir = unit_dir.resolve()
    wants_dir = unit_dir / "multi-user.target.wants"
    try:
        entries = list(unit_dir.iterdir())
    except OSError as exc:
        print(f"[retain-engine-images] WARN: could not read {unit_dir}: {exc}", file=sys.stderr)
        entries = []
    for entry in entries:
        m = per_run_re.fullmatch(entry.name)
        if not m:
            continue
        key = m.group(1) or m.group(2)
        if not key or key in active_keys:
            continue
        try:
            if entry.is_symlink():
                if os.readlink(entry) != "/dev/null":
                    continue
            elif entry.is_file():
                if entry.resolve().parent != resolved_unit_dir:
                    continue
            else:
                continue
            age = max(0.0, now - entry.lstat().st_mtime)
        except OSError:
            continue
        if not (has_terminal_result(key) or age > orphan_max_age):
            continue
        try:
            entry.unlink()
            retired += 1
        except OSError as exc:
            print(
                f"[retain-engine-images] WARN: could not retire stale per-run unit {entry.name}: {exc}",
                file=sys.stderr,
            )
            continue
        if wants_dir.is_dir() and not wants_dir.is_symlink():
            wants_link = wants_dir / entry.name
            if wants_link.is_symlink():
                try:
                    wants_link.unlink()
                except OSError:
                    pass
print(retired)
PY
    )"
    [[ "$retired_units" =~ ^[0-9]+$ ]] || retired_units=0
    if [ "$retired_units" -gt 0 ] && [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
      if bounded systemctl daemon-reload >/dev/null 2>&1; then
        daemon_reloaded=1
      else
        echo "[retain-engine-images] WARN: systemctl daemon-reload failed after retiring $retired_units stale per-run unit file(s)" >&2
      fi
    fi
  elif [ -d "$SYSTEMD_UNIT_DIR" ] && [ ! -L "$SYSTEMD_UNIT_DIR" ]; then
    echo "[retain-engine-images] WARN: skipping systemd unit hygiene: $SYSTEMD_UNIT_DIR is not writable" >&2
  else
    echo "[retain-engine-images] WARN: skipping systemd unit hygiene: $SYSTEMD_UNIT_DIR is missing or a symlink" >&2
  fi
fi
echo "[retain-engine-images] systemd unit hygiene: retired ${retired_units:-0} stale per-run unit file(s) (daemon_reload=$daemon_reloaded)"

# Idempotent bounded journald disk cap (SystemMaxUse=1G, MaxRetentionSec=14day)
# and non-fatal vacuum. Emits explicit non-fatal WARN when JOURNALD_CONF_DIR is
# not writable so ProtectSystem/permission blocks never fail silently.
journald_conf_updated=0
journald_conf_file="$JOURNALD_CONF_DIR/90-club-arena-retention.conf"
journald_parent="$(dirname "$JOURNALD_CONF_DIR")"
if [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
  journald_dir_writable=0
  if [ -d "$JOURNALD_CONF_DIR" ] && [ ! -L "$JOURNALD_CONF_DIR" ] && [ -w "$JOURNALD_CONF_DIR" ]; then
    journald_dir_writable=1
  elif [ ! -e "$JOURNALD_CONF_DIR" ] && [ -d "$journald_parent" ] && [ ! -L "$journald_parent" ] && [ -w "$journald_parent" ]; then
    if install -d -m 0755 "$JOURNALD_CONF_DIR" 2>/dev/null; then
      journald_dir_writable=1
    fi
  fi
  if [ "$journald_dir_writable" = 1 ]; then
    desired_journald_conf="$(printf '# Managed by Club Arena retain-engine-images.sh\n[Journal]\nSystemMaxUse=%s\nMaxRetentionSec=%s\n' "$JOURNALD_MAX_USE" "$JOURNALD_MAX_RETENTION")"
    current_journald_conf=''
    if [ -f "$journald_conf_file" ] && [ ! -L "$journald_conf_file" ]; then
      current_journald_conf="$(cat "$journald_conf_file" 2>/dev/null || true)"
    fi
    if [ "$current_journald_conf" != "$desired_journald_conf" ]; then
      tmp_journald_conf="$JOURNALD_CONF_DIR/.90-club-arena-retention.conf.tmp.$$"
      if printf '%s\n' "$desired_journald_conf" > "$tmp_journald_conf" 2>/dev/null \
        && chmod 0644 "$tmp_journald_conf" 2>/dev/null \
        && mv -f "$tmp_journald_conf" "$journald_conf_file" 2>/dev/null; then
        journald_conf_updated=1
      else
        rm -f -- "$tmp_journald_conf" 2>/dev/null || true
        echo "[retain-engine-images] WARN: could not write $journald_conf_file" >&2
      fi
    fi
    if [ "$journald_conf_updated" = 1 ] && [ "${SYSTEMD_QUERY_OK:-0}" = 1 ] && [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
      bounded systemctl restart systemd-journald.service >/dev/null 2>&1 \
        || echo '[retain-engine-images] WARN: systemd-journald.service restart failed after updating retention cap' >&2
    fi
  else
    echo "[retain-engine-images] WARN: skipping journald retention drop-in: $JOURNALD_CONF_DIR is not writable (parent $journald_parent)" >&2
  fi
  if command -v journalctl >/dev/null 2>&1 && [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
    if [ -n "${ENGINE_JOURNALD_CONF_DIR:-}" ] || [ -w /var/log/journal ] || [ -w /run/log/journal ]; then
      journal_vac_err=''
      journal_vac_rc=0
      journal_vac_err="$(bounded journalctl --vacuum-size="$JOURNALD_MAX_USE" 2>&1 >/dev/null)" || journal_vac_rc=$?
      if [ "$journal_vac_rc" -ne 0 ]; then
        echo "[retain-engine-images] WARN: journalctl --vacuum-size=$JOURNALD_MAX_USE failed (exit $journal_vac_rc): ${journal_vac_err:-no stderr}" >&2
      fi
    fi
  fi
fi

# Bounded non-fatal daily snapshot copy of engine-release-audit.jsonl and
# engine-release-seal.json into AUDIT_BACKUP_ROOT/YYYY-MM-DD/ (retaining last
# AUDIT_BACKUP_KEEP_DAYS daily copies) with SHA-256 checksums for summary proof.
if [ "$((DEADLINE - $(date +%s)))" -gt 2 ]; then
  if [ -r "$ENGINE_AUDIT_FILE" ] || [ -r "$ENGINE_SEAL_FILE" ]; then
    audit_backup_line="$(python3 -B - "$ENGINE_AUDIT_FILE" "$ENGINE_SEAL_FILE" "$AUDIT_BACKUP_ROOT" "$AUDIT_BACKUP_KEEP_DAYS" <<'PY' 2>/dev/null || true
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import re
import shutil
import sys

audit_src = Path(sys.argv[1])
seal_src = Path(sys.argv[2])
backup_root = Path(sys.argv[3])
keep_days = max(1, int(sys.argv[4]))
day_re = re.compile(r"^\d{4}-\d{2}-\d{2}$")

parent = backup_root.parent
if backup_root.is_symlink():
    raise SystemExit(0)
if backup_root.exists():
    if not backup_root.is_dir() or not os.access(backup_root, os.W_OK):
        raise SystemExit(0)
else:
    if not parent.is_dir() or parent.is_symlink() or not os.access(parent, os.W_OK):
        raise SystemExit(0)
    backup_root.mkdir(mode=0o700, parents=True, exist_ok=True)

day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
day_dir = backup_root / day
if day_dir.is_symlink():
    raise SystemExit(0)
day_dir.mkdir(mode=0o700, exist_ok=True)


def snapshot_file(src: Path, dest_name: str) -> str:
    if src.is_symlink() or not src.is_file():
        return "absent"
    data = src.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    tmp = day_dir / f".{dest_name}.tmp.{os.getpid()}"
    dest = day_dir / dest_name
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, data)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, dest)
    return digest


audit_sha = snapshot_file(audit_src, "engine-release-audit.jsonl")
seal_sha = snapshot_file(seal_src, "engine-release-seal.json")
lines = []
if audit_sha != "absent":
    lines.append(f"{audit_sha}  engine-release-audit.jsonl\n")
if seal_sha != "absent":
    lines.append(f"{seal_sha}  engine-release-seal.json\n")
if lines:
    chk_tmp = day_dir / f".checksums.sha256.tmp.{os.getpid()}"
    chk_dest = day_dir / "checksums.sha256"
    fd = os.open(chk_tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, "".join(lines).encode("utf-8"))
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(chk_tmp, chk_dest)

resolved_root = backup_root.resolve()
day_dirs = sorted(
    (
        p for p in backup_root.iterdir()
        if not p.is_symlink() and p.is_dir() and day_re.fullmatch(p.name)
    ),
    key=lambda p: p.name,
    reverse=True,
)
pruned = 0
for old_dir in day_dirs[keep_days:]:
    try:
        if old_dir.resolve().parent != resolved_root:
            continue
        shutil.rmtree(old_dir)
        pruned += 1
    except OSError:
        continue
retained = min(len(day_dirs), keep_days)
print(f"[retain-engine-images] audit backup: day={day} audit_sha256={audit_sha} seal_sha256={seal_sha} retained={retained} pruned={pruned}")
PY
    )"
    if [ -n "$audit_backup_line" ]; then
      echo "$audit_backup_line"
    fi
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
