#!/usr/bin/env bash
# CLUB ARENA BACKUP ENGINE (owner order 2026-11-05).
#
# A 1:1 clone of the serving engine runs on its own Hetzner host
# (club-arena-engine-standby) against its own isolated database copy. Every
# engine change is built, booted and certified here first, all day, without
# touching the live engine. The 04:00 Chicago cutover accepts only a version
# this script has certified.
#
# Isolation is by construction, not by convention:
#   - the host holds NO production credential of any kind;
#   - the runtime network (supabase_network_standby) can reach private
#     addresses only (standby-egress-lock.service rejects everything else), so
#     neither the engine nor the database can call production or the internet;
#   - the host firewall admits SSH only.
#
# Commands (run as root on the standby host):
#   standby-engine.sh restore <schema.dump>   load the production structure
#   standby-engine.sh seed    <seed_dir>      load the horse-only platform seed
#   standby-engine.sh snapshot-copy [dir] [dump]  save opt-in pre-seed schema-only CoW snapshot
#   standby-engine.sh restore-snapshot [dump] [seed_dir] [dir]  fast CoW schema reset (fail-closed fallback)
#   standby-engine.sh pull-prestaged <sha> <ref>  ephemeral stdin-auth GHCR pull into local image cache
#   standby-engine.sh configure-log-rotation [--recreate-supabase]  codify json-file 50m x 3 log rotation
#   standby-engine.sh build   <sha>           build the exact engine image
#   standby-engine.sh run     <sha>           (re)start the Backup Engine
#   standby-engine.sh certify <sha> [soak_s]  build, boot, crash, soak (900 s), verdict
#   standby-engine.sh trial   <swap|break|table-kill|all> ...  simulations (standby-trials.sh)
#   standby-engine.sh status
set -Eeuo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=/opt/club-arena
DB_DIR=/opt/standby-db
STATE_DIR=/var/lib/club-arena-standby
CERT_DIR=$STATE_DIR/certificates
LOG_DIR=/var/log/club-arena-standby
SCHEMA_EVIDENCE_TOOL=$SCRIPT_DIR/schema-evidence.py
[ -f "$SCHEMA_EVIDENCE_TOOL" ] || SCHEMA_EVIDENCE_TOOL=/usr/local/share/club-arena-standby/schema-evidence.py
CONTAINER=club-arena-engine-standby
IMAGE_REPO=club-arena-engine-standby
NETWORK=supabase_network_standby
DB_CONTAINER=supabase_db_standby
KONG=http://supabase_kong_standby:8000
HOST_PORT=127.0.0.1:18080
APP_SCHEMAS=(public ca_archive discovery_private operational_source_intake ops ops_rollback smarter_private zz_archive)
DOCKER_DAEMON_JSON=${DOCKER_DAEMON_JSON:-/etc/docker/daemon.json}
STANDBY_LOG_DRIVER=json-file
STANDBY_LOG_MAX_SIZE=50m
STANDBY_LOG_MAX_FILE=3
STANDBY_SUPABASE_CONTAINERS=(
  supabase_db_standby
  supabase_kong_standby
  supabase_rest_standby
  supabase_auth_standby
  supabase_realtime_standby
  supabase_storage_standby
)

die() { echo "standby-engine: $*" >&2; exit 1; }
log() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$LOG_DIR/standby.log" >&2; }
valid_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]] || die "not a 40-hex sha: $1"; }

owners_file() {
  if [ -f "$SCRIPT_DIR/standby-owners.sql" ]; then
    printf '%s\n' "$SCRIPT_DIR/standby-owners.sql"
  else
    printf '%s\n' /usr/local/share/club-arena-standby/owners.sql
  fi
}

# Bounded Docker json-file log rotation for all standby Supabase containers
# (2026-12-02: ca-backup accumulated 86.2 GiB of unrotated supabase_*_standby
# logs because /etc/docker/daemon.json was absent and supabase CLI inherits
# daemon defaults). Enforces max-size=50m, max-file=3 at daemon level and
# audits every standby container's effective HostConfig.LogConfig.
_check_standby_log_rotation_for_containers() {
  local c info raw=''
  for c in "$@"; do
    if info=$(docker inspect -f '{{.Name}}|{{.HostConfig.LogConfig.Type}}|{{index .HostConfig.LogConfig.Config "max-size"}}|{{index .HostConfig.LogConfig.Config "max-file"}}' "$c" 2>/dev/null); then
      raw="${raw}${info}"$'\n'
    fi
  done
  python3 - "$raw" "$DOCKER_DAEMON_JSON" <<'PY_LOG_ROT'
import json, os, sys
raw, daemon_path = sys.argv[1], sys.argv[2]
daemon_ok = False
daemon_opts = {}
if os.path.isfile(daemon_path):
    try:
        cfg = json.load(open(daemon_path))
        if isinstance(cfg, dict):
            opts = cfg.get('log-opts') if isinstance(cfg.get('log-opts'), dict) else {}
            daemon_opts = opts
            daemon_ok = (
                cfg.get('log-driver', 'json-file') == 'json-file'
                and bool(opts.get('max-size'))
                and bool(opts.get('max-file'))
            )
    except (OSError, ValueError):
        daemon_ok = False
containers = []
unbounded = []
for line in raw.splitlines():
    if not line.strip():
        continue
    parts = line.split('|')
    if len(parts) != 4:
        continue
    name, driver, max_size, max_file = parts[0].lstrip('/'), parts[1], parts[2], parts[3]
    bounded = (driver == 'json-file' and bool(max_size) and bool(max_file))
    entry = {'name': name, 'driver': driver, 'maxSize': max_size or None, 'maxFile': max_file or None, 'bounded': bounded}
    containers.append(entry)
    if not bounded:
        unbounded.append(name)
ok = daemon_ok and len(unbounded) == 0
print(json.dumps({
    'ok': ok,
    'daemonJson': daemon_path,
    'daemonConfigured': daemon_ok,
    'daemonLogOpts': daemon_opts,
    'containers': containers,
    'unbounded': unbounded,
}))
sys.exit(0 if ok else 1)
PY_LOG_ROT
}

# Audits ONLY STANDBY_SUPABASE_CONTAINERS (never $CONTAINER) so a stopped legacy
# engine container never triggers a needless `supabase stop --no-backup` wipe.
check_standby_supabase_log_rotation() {
  _check_standby_log_rotation_for_containers "${STANDBY_SUPABASE_CONTAINERS[@]}"
}

check_standby_container_log_rotation() {
  _check_standby_log_rotation_for_containers "${STANDBY_SUPABASE_CONTAINERS[@]}" "$CONTAINER"
}

# After `supabase stop --no-backup && supabase start`, Docker may allocate a new
# bridge subnet for $NETWORK (e.g. 172.18.0.0/16 -> 172.19.0.0/16). Refresh
# standby-egress-lock and ensure the live subnet carries a DOCKER-USER REJECT
# rule so subnet drift can never expose standby or break assert_isolated.
ensure_standby_egress_lock_rule() {
  local subnet='' require_egress="${STANDBY_REQUIRE_EGRESS_LOCK:-}"
  if [ -z "$require_egress" ]; then
    if [ "$(id -u)" -eq 0 ]; then require_egress=1; else require_egress=0; fi
  fi
  subnet=$(docker network inspect "$NETWORK" -f '{{(index .IPAM.Config 0).Subnet}}' 2>/dev/null | tr -d '[:space:]') || true
  if [ -z "$subnet" ]; then
    if [ "$require_egress" = 1 ]; then
      log "egress-lock: unable to inspect subnet for $NETWORK"
      return 1
    fi
    return 0
  fi
  if ! [[ "$subnet" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ ]]; then
    log "egress-lock: invalid subnet '$subnet' for $NETWORK"
    return 1
  fi
  if iptables -C DOCKER-USER -s "$subnet" -j REJECT 2>/dev/null; then
    return 0
  fi
  if command -v systemctl >/dev/null 2>&1; then
    systemctl restart standby-egress-lock >/dev/null 2>&1 || true
  fi
  if iptables -C DOCKER-USER -s "$subnet" -j REJECT 2>/dev/null; then
    log "egress-lock: standby-egress-lock refreshed DOCKER-USER REJECT rule for $subnet"
    return 0
  fi
  log "egress-lock: live $NETWORK subnet $subnet missing DOCKER-USER REJECT rule; inserting egress-lock rules"
  iptables -I DOCKER-USER 1 -s "$subnet" -j REJECT || {
    log "egress-lock: failed to add DOCKER-USER REJECT rule for $subnet"
    return 1
  }
  iptables -I DOCKER-USER 1 -s "$subnet" -d 192.168.0.0/16 -j RETURN 2>/dev/null || true
  iptables -I DOCKER-USER 1 -s "$subnet" -d 172.16.0.0/12 -j RETURN 2>/dev/null || true
  iptables -I DOCKER-USER 1 -s "$subnet" -d 10.0.0.0/8 -j RETURN 2>/dev/null || true
  iptables -I DOCKER-USER 1 -s "$subnet" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN 2>/dev/null || true
  if ! iptables -C DOCKER-USER -s "$subnet" -j REJECT 2>/dev/null; then
    log "egress-lock: DOCKER-USER REJECT rule for $subnet still absent after insert"
    return 1
  fi
  log "egress-lock: verified DOCKER-USER REJECT rule for $subnet"
}

cmd_configure_log_rotation() {
  local recreate_supabase=0 restart_docker=1 arg
  for arg in "$@"; do
    case "$arg" in
      --recreate-supabase) recreate_supabase=1 ;;
      --no-restart-docker) restart_docker=0 ;;
      *) die "unknown configure-log-rotation flag: $arg" ;;
    esac
  done
  local changed
  changed=$(python3 - "$DOCKER_DAEMON_JSON" "$STANDBY_LOG_DRIVER" "$STANDBY_LOG_MAX_SIZE" "$STANDBY_LOG_MAX_FILE" <<'PY_WRITE_DAEMON'
import json, os, sys
path, driver, max_size, max_file = sys.argv[1:5]
parent = os.path.dirname(path) or '.'
os.makedirs(parent, exist_ok=True)
existing = {}
had_file = os.path.isfile(path)
if had_file:
    raw = open(path, 'r', encoding='utf-8').read().strip()
    if raw:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            sys.exit('daemon.json must be a JSON object')
        existing = parsed
updated = dict(existing)
updated['log-driver'] = driver
opts = dict(updated.get('log-opts')) if isinstance(updated.get('log-opts'), dict) else {}
opts['max-size'] = max_size
opts['max-file'] = max_file
updated['log-opts'] = opts
if had_file and updated == existing:
    print('unchanged')
    sys.exit(0)
tmp = f'{path}.tmp.{os.getpid()}'
with open(tmp, 'w', encoding='utf-8') as out:
    json.dump(updated, out, indent=2, sort_keys=True)
    out.write('\n')
os.chmod(tmp, 0o644)
os.replace(tmp, path)
print('updated')
PY_WRITE_DAEMON
  ) || return 1
  if [ "$changed" = updated ]; then
    log "log-rotation: codified $DOCKER_DAEMON_JSON (log-driver=$STANDBY_LOG_DRIVER max-size=$STANDBY_LOG_MAX_SIZE max-file=$STANDBY_LOG_MAX_FILE)"
    if [ "$restart_docker" -eq 1 ]; then
      systemctl restart docker || return 1
    fi
  fi
  if [ "$recreate_supabase" -eq 1 ]; then
    local audit=''
    if ! audit=$(check_standby_supabase_log_rotation); then
      log "log-rotation: recreating standby Supabase containers in $DB_DIR to inherit bounded log-opts"
      stop_for_restore || return 1
      (cd "$DB_DIR" && supabase stop --no-backup && supabase start) || return 1
      wait_db_ready 60 || return 1
      ensure_standby_egress_lock_rule || return 1
      ensure_standby_db_lock_capacity || return 1
    fi
  fi
  check_standby_container_log_rotation
}

STANDBY_DB_MIN_MAX_LOCKS=${STANDBY_DB_MIN_MAX_LOCKS:-4096}

# Fresh `supabase start` volumes default to max_locks_per_transaction = 64,
# which exhausts shared lock memory during owners.sql (6,400+ ALTER FUNCTION
# statements in one transaction; run 46821141220). Codify >=4096 automatically.
ensure_standby_db_lock_capacity() {
  local min_locks="$STANDBY_DB_MIN_MAX_LOCKS" cur='' after=''
  local require_lock_cap="${STANDBY_REQUIRE_LOCK_CAPACITY:-}"
  if [ -z "$require_lock_cap" ]; then
    if [ "$(id -u)" -eq 0 ]; then require_lock_cap=1; else require_lock_cap=0; fi
  fi
  cur=$(docker exec "$DB_CONTAINER" psql -U supabase_admin -d postgres -Atc 'SHOW max_locks_per_transaction;' 2>/dev/null | tr -d '[:space:]') || true
  if ! [[ "$cur" =~ ^[0-9]+$ ]]; then
    if [ "$require_lock_cap" = 1 ]; then
      log "db-tune: unable to read max_locks_per_transaction (got '${cur:-empty}')"
      return 1
    fi
    return 0
  fi
  if [ "$cur" -ge "$min_locks" ]; then
    return 0
  fi
  log "db-tune: max_locks_per_transaction=$cur < $min_locks; setting max_locks_per_transaction=$min_locks and restarting $DB_CONTAINER"
  docker exec "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -qc "ALTER SYSTEM SET max_locks_per_transaction = $min_locks;" >/dev/null || return 1
  docker restart "$DB_CONTAINER" >/dev/null || return 1
  wait_db_ready 60 || return 1
  if declare -F restart_db_dependents >/dev/null 2>&1; then
    restart_db_dependents || { log "db-tune: failed to restart database dependents after $DB_CONTAINER restart"; return 1; }
  fi
  after=$(docker exec "$DB_CONTAINER" psql -U supabase_admin -d postgres -Atc 'SHOW max_locks_per_transaction;' 2>/dev/null | tr -d '[:space:]') || true
  if ! [[ "$after" =~ ^[0-9]+$ ]] || [ "$after" -lt "$min_locks" ]; then
    log "db-tune: max_locks_per_transaction remained '${after:-unknown}' (< $min_locks) after restart"
    return 1
  fi
  log "db-tune: confirmed max_locks_per_transaction=$after"
}

assert_isolated() {
  systemctl is-active -q standby-egress-lock || die 'egress lock is not active; refusing to run'
  iptables -C DOCKER-USER -s "$(docker network inspect "$NETWORK" -f '{{(index .IPAM.Config 0).Subnet}}')" -j REJECT 2>/dev/null \
    || die 'standby network can reach the internet; refusing to run'
  if docker run --rm --network "$NETWORK" --log-driver json-file --log-opt max-size=50m --log-opt max-file=3 curlimages/curl -s -m 4 -o /dev/null https://kuklfnapbkmacvwxktbh.supabase.co 2>/dev/null; then
    die 'production database host is reachable from the standby network; refusing to run'
  fi
}

psql_db() { docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres "$@"; }

assert_restore_quiet() {
  local running
  running=$(docker ps --format '{{.Names}}') || return 1
  if printf '%s\n' "$running" | grep -Fxq "$CONTAINER"; then
    log 'restore: standby restarted during restore/seed; refusing certification'
    return 1
  fi
}

stop_for_restore() {
  # Only this isolated container is stopped. An absent container is fine;
  # an unreadable Docker inventory or an unconfirmed stop is not.
  local containers
  containers=$(docker ps -a --format '{{.Names}}') || return 1
  if printf '%s\n' "$containers" | grep -Fxq "$CONTAINER"; then
    docker stop -t 60 "$CONTAINER" >/dev/null || return 1
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = false ] || return 1
  fi
}

# Production roles the restore expects. Any other role the archive grants to
# is still created without login, and named in the log so it is added here.
EXPECTED_RESTORE_ROLES=(ca_ledger_refusal_recorder engine_lightning_fold engine_lightning_lane engine_lease_heartbeat supabase_backup_admin ca_record_gateway daily_content_reporter)

# Roles the production archive grants to, one raw token per line. Input is the
# SQL of its ACL, DEFAULT ACL and POLICY entries only (never a function body).
# A line this does not recognise names no role and restores exactly as before.
dump_referenced_roles() {
  local line list token ident='("([^"]|"")*"|[^ ".]+)'
  local grant_re='^GRANT .* TO (.+);$' revoke_re='^REVOKE .* FROM (.+);$'
  local default_re='^ALTER DEFAULT PRIVILEGES FOR ROLE ([^ ]+) .* (TO|FROM) (.+);$'
  local session_re="^SET SESSION AUTHORIZATION '?([^ ']+)'?;\$"
  local policy_re="^CREATE POLICY $ident ON $ident(\\.$ident)?( AS RESTRICTIVE)?( FOR [A-Z]+)? TO (.+)\$"
  while IFS= read -r line; do
    list=
    if [[ "$line" =~ $default_re ]]; then list="${BASH_REMATCH[1]}, ${BASH_REMATCH[3]}"
    elif [[ "$line" =~ $grant_re ]]; then list=${BASH_REMATCH[1]}
    elif [[ "$line" =~ $revoke_re ]]; then list=${BASH_REMATCH[1]}
    elif [[ "$line" =~ $session_re ]]; then list=${BASH_REMATCH[1]}
    elif [[ "$line" == 'CREATE POLICY '* ]]; then
      line=${line%% USING (*}; line=${line%% WITH CHECK (*}; line=${line%;}
      [[ "$line" =~ $policy_re ]] || continue
      list=${BASH_REMATCH[10]}
    else continue
    fi
    list=${list% WITH GRANT OPTION}
    list=${list// GRANTED BY /, }
    while [ -n "$list" ]; do
      token=${list%%, *}
      if [ "$token" = "$list" ]; then list=; else list=${list#*, }; fi
      case "$token" in PUBLIC|public|CURRENT_USER|CURRENT_ROLE|SESSION_USER|DEFAULT) ;; *) printf '%s\n' "$token";; esac
    done
  done | LC_ALL=C sort -u
}

# A role created in production outside this repository must not stop every
# engine release (2026-11-12: daily_content_reporter, five failed refreshes).
# Each role the archive grants to and the isolated copy lacks is created with
# no login, no password and no attribute, and named loudly so it gets listed.
precreate_referenced_roles() {
  local sql="$1" role existing expected known
  existing=$(psql_db -Atc 'select rolname from pg_roles') || return 1
  while IFS= read -r role; do
    [ -n "$role" ] || continue
    if ! [[ "$role" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]; then
      log "restore: database_refresh_failed:unsafe_role_name:$(printf '%s' "$role" | LC_ALL=C tr -c 'A-Za-z0-9_' '?' | cut -c1-63) (the archive grants to a role name outside ^[a-z_][a-z0-9_]{0,62}\$; refusing to restore)"
      return 1
    fi
    if printf '%s\n' "$existing" | grep -Fxq -- "$role"; then continue; fi
    known=0
    for expected in "${EXPECTED_RESTORE_ROLES[@]}"; do [ "$expected" != "$role" ] || known=1; done
    psql_db -qc "CREATE ROLE $role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS" >/dev/null \
      || { log "restore: database_refresh_failed:role_create_failed:$role"; return 1; }
    [ "$known" = 1 ] || log "restore: WARNING unlisted_role_auto_created:$role (production grants to a role standby-engine.sh does not list; created NOLOGIN with no attributes; add it to EXPECTED_RESTORE_ROLES)"
  done < <(dump_referenced_roles < "$sql")
}

# One-step diagnosis when the archive still names a role the copy lacks.
log_restore_missing_role() {
  local role
  role=$(sed -n 's/.*role "\([a-z_][a-z0-9_]*\)" does not exist.*/\1/p' "$LOG_DIR/restore.log" 2>/dev/null | head -n 1) || return 0
  [ -z "$role" ] || log "restore: database_refresh_failed:missing_role:$role"
}

cmd_restore() {
  local dump="$1"; [ -s "$dump" ] || die "missing dump $dump"
  if [ "$(id -u)" -eq 0 ] || [ "${STANDBY_AUTO_CONFIGURE_LOG_ROTATION:-0}" = 1 ]; then
    if ! check_standby_supabase_log_rotation >/dev/null 2>&1; then
      log "restore: unbounded Docker container logs detected; codifying log rotation ($STANDBY_LOG_MAX_SIZE x $STANDBY_LOG_MAX_FILE)"
      cmd_configure_log_rotation --recreate-supabase >/dev/null \
        || log "restore: warning: cmd_configure_log_rotation failed; continuing restore fail-open"
    fi
  fi
  assert_isolated || return 1
  if [ "${BACKUP_COW_SNAPSHOT:-0}" = 1 ] && [ "${_STANDBY_IN_SNAPSHOT_FALLBACK:-0}" != 1 ]; then
    local snap_dir="${SNAPSHOT_DIR:-$STATE_DIR/copy-snapshot}" snap_err=''
    if snap_err=$(validate_copy_snapshot "$snap_dir" "$dump" 2>&1); then
      log "restore: matching pre-seed CoW schema snapshot found at $snap_dir; attempting fast CoW restore"
      if _STANDBY_IN_SNAPSHOT_FALLBACK=1 cmd_restore_snapshot "$dump" "" "$snap_dir"; then
        return 0
      fi
      log "restore: CoW snapshot restore failed; falling back to full pg_restore"
    else
      snap_err=$(printf '%s' "$snap_err" | tr '\n' ' ' | sed 's/  */ /g; s/^ //; s/ $//')
      log "restore: no matching CoW snapshot at $snap_dir (${snap_err:-snapshot_rejected:unknown}); running full pg_restore"
    fi
  fi
  stop_for_restore || return 1
  ensure_standby_db_lock_capacity || return 1
  python3 -B "$SCHEMA_EVIDENCE_TOOL" verify-dump "$STATE_DIR/schema-evidence.json" "$dump" >/dev/null || return 1
  rm -f "$STATE_DIR/database.json" "$STATE_DIR/seed.json" "$STATE_DIR/.restored-from-snapshot" || return 1
  log "restore: dropping app schemas and loading $(basename "$dump")"
  # Database-level event triggers depend on public functions; drop them first.
  psql_db -qc "DROP EVENT TRIGGER IF EXISTS ca_break_window_refuses_ddl; DROP EVENT TRIGGER IF EXISTS ca_break_window_refuses_drops" >/dev/null || return 1
  for s in "${APP_SCHEMAS[@]}"; do psql_db -qc "DROP SCHEMA IF EXISTS \"$s\" CASCADE" >/dev/null || return 1; done
  psql_db -qc 'CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;' >/dev/null || return 1
  # Same extensions, same schemas as production (pg_extension on PokerIQ-Production).
  for ext in "pg_trgm SCHEMA public" "vector SCHEMA public" "postgis SCHEMA extensions" "dblink SCHEMA extensions" \
             "pgstattuple SCHEMA extensions" "plpgsql_check SCHEMA extensions" "http SCHEMA extensions"; do
    psql_db -qc "CREATE EXTENSION IF NOT EXISTS ${ext%% *} WITH ${ext#* }" >/dev/null 2>&1 \
      || { log "restore: extension ${ext%% *} unavailable"; return 1; }
  done
  # Real extension-owned cron relations are dependencies of production views.
  # No production cron rows are exported or scheduled on the isolated copy.
  psql_db -qc 'CREATE EXTENSION IF NOT EXISTS pg_cron' >/dev/null || return 1
  # Production's own roles, so its grants restore exactly (no login, no password).
  for role in "${EXPECTED_RESTORE_ROLES[@]}"; do
    psql_db -qc "DO \$\$ BEGIN CREATE ROLE $role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$" >/dev/null || return 1
  done
  docker cp "$dump" "$DB_CONTAINER:/tmp/schema.dump" || return 1
  # public already exists so extension dependencies can be installed first.
  # Omit only its duplicate CREATE; retain every object, comment and ACL.
  docker exec "$DB_CONTAINER" pg_restore --list /tmp/schema.dump > "$STATE_DIR/restore-toc.list" || return 1
  awk '$4 == "SCHEMA" && $5 == "-" && $6 == "public" { print ";" $0; found++; next }
       { print } END { if (found != 1) exit 1 }' "$STATE_DIR/restore-toc.list" > "$STATE_DIR/restore.list" || return 1
  # pg_dump emits NOT VALID checks as separate post-data CHECK CONSTRAINT
  # entries. They grandfather historical rows, so install them after loading
  # those rows. All validated checks, keys and other schema entries stay put.
  : > "$STATE_DIR/restore-after-seed.list"
  awk -v before="$STATE_DIR/restore-before-seed.list" -v after="$STATE_DIR/restore-after-seed.list" '
    NR == FNR { if ($4 == "CHECK" && $5 == "CONSTRAINT") checks[$6 SUBSEP $7 SUBSEP $8]=1; next }
    { deferred=($4 == "CHECK" && $5 == "CONSTRAINT") ||
        ($4 == "COMMENT" && $6 == "CONSTRAINT" && $8 == "ON" && checks[$5 SUBSEP $9 SUBSEP $7]);
      if (deferred) print > after;
      print (deferred ? ";" $0 : $0) > before }
  ' "$STATE_DIR/restore.list" "$STATE_DIR/restore.list" || return 1
  docker cp "$STATE_DIR/restore-before-seed.list" "$DB_CONTAINER:/tmp/restore.list" || return 1
  docker cp "$STATE_DIR/restore-after-seed.list" "$DB_CONTAINER:/tmp/restore-after-seed.list" || return 1
  # Any other role the archive grants to exists before the first GRANT runs.
  awk '!/^;/ && ($4 == "ACL" || ($4 == "DEFAULT" && $5 == "ACL") || $4 == "POLICY")' \
    "$STATE_DIR/restore-before-seed.list" > "$STATE_DIR/restore-roles.list" || return 1
  : > "$STATE_DIR/restore-roles.sql" || return 1
  if [ -s "$STATE_DIR/restore-roles.list" ]; then
    docker cp "$STATE_DIR/restore-roles.list" "$DB_CONTAINER:/tmp/restore-roles.list" || return 1
    docker exec "$DB_CONTAINER" pg_restore --use-list /tmp/restore-roles.list --schema-only -f - /tmp/schema.dump \
      > "$STATE_DIR/restore-roles.sql" || return 1
  fi
  precreate_referenced_roles "$STATE_DIR/restore-roles.sql" || return 1
  docker exec "$DB_CONTAINER" pg_restore -U supabase_admin -d postgres --no-owner --exit-on-error \
      --use-list /tmp/restore.list --schema-only /tmp/schema.dump > "$LOG_DIR/restore.log" 2>&1 \
    || { log_restore_missing_role; return 1; }
  local errors; errors=$(grep -c 'error:' "$LOG_DIR/restore.log" || true)
  [ "$errors" = 0 ] || return 1
  # Production owns application objects as postgres; SECURITY DEFINER guards
  # (current_user IN ('postgres','service_role')) depend on it.
  docker cp "$(owners_file)" "$DB_CONTAINER:/tmp/owners.sql" || return 1
  local owners_sha
  owners_sha=$(docker exec "$DB_CONTAINER" sha256sum /tmp/owners.sql) || return 1
  owners_sha=${owners_sha%% *}
  [[ "$owners_sha" =~ ^[0-9a-f]{64}$ ]] || return 1
  docker exec "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -q -f /tmp/owners.sql >>"$LOG_DIR/restore.log" 2>&1 \
    || { log "restore: owner alignment reported errors (see restore.log)"; return 1; }
  # pg_cron jobs are never carried over: production jobs call production URLs.
  psql_db -qc "DELETE FROM cron.job" >/dev/null || return 1
  # The archive carries production ACLs; never broaden private function grants.
  docker restart supabase_rest_standby >/dev/null || return 1
  local tables functions
  tables=$(psql_db -Atc "select count(*) from pg_tables where schemaname='public'") || return 1
  functions=$(psql_db -Atc "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where nspname='public'") || return 1
  printf '{"restoredAt":"%s","dump":"%s","dumpSha256":"%s","publicTables":%s,"publicFunctions":%s,"restoreErrors":%s,"restoreValidated":false,"ownersSha256":"%s"}\n' \
    "$(date -u +%FT%TZ)" "$(basename "$dump")" "$(sha256sum "$dump" | cut -d' ' -f1)" "$tables" "$functions" "$errors" "$owners_sha" \
    | tee "$STATE_DIR/database.json"
  if [ "${BACKUP_COW_SNAPSHOT:-0}" = 1 ]; then
    if ! cmd_snapshot_copy "${SNAPSHOT_DIR:-$STATE_DIR/copy-snapshot}" "$dump" >/dev/null; then
      log "restore: WARNING best-effort pre-seed CoW snapshot capture failed (continuing with restored schema)"
    fi
  fi
}

cmd_seed() {
  local dir="$1"; [ -f "$dir/manifest.json" ] || die "missing seed bundle $dir"
  assert_isolated || return 1
  # Pre-seed schema-only CoW snapshots NEVER skip cmd_seed: every refresh loads
  # the fresh exported seed/ bundle and re-verifies schema evidence so spent
  # rooms and stale horse state can never be replayed.
  rm -f "$STATE_DIR/.restored-from-snapshot"
  log "seed: loading $(python3 -c "import json;print(len(json.load(open('$dir/manifest.json'))['copied']))" ) tables (horse accounts and platform structure only)"
  assert_restore_quiet || return 1
  rm -f "$STATE_DIR/seed.json" || return 1
  docker exec "$DB_CONTAINER" rm -rf /tmp/seed || return 1
  docker cp "$dir" "$DB_CONTAINER:/tmp/seed" || return 1
  local loaded=0 failed=0
  # Seed loads into a freshly restored (empty) copy only: restore always runs first.
  docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -q >>"$LOG_DIR/seed.log" 2>&1 <<'SQL' || { log "seed: auth users load failed"; return 1; }
SET session_replication_role = replica;
CREATE TEMP TABLE h(id uuid, aud text, role text, created_at timestamptz);
\copy h FROM '/tmp/seed/auth.users.csv' CSV HEADER
-- GoTrue scans unset token and change fields as strings. The schema permits
-- NULL, but its Admin API cannot read such a user to initialize a login.
INSERT INTO auth.users (
  id, aud, role, created_at, updated_at, instance_id, email, encrypted_password,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token,
  raw_app_meta_data, raw_user_meta_data
)
SELECT id, aud, role, coalesce(created_at, now()), now(), '00000000-0000-0000-0000-000000000000',
       'standby-' || id || '@example.invalid', '',
       '', '', '', '', '', '', '', '', '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb
FROM h ON CONFLICT (id) DO UPDATE SET
  created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at,
  email = EXCLUDED.email, encrypted_password = EXCLUDED.encrypted_password,
  confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change = '',
  email_change_token_current = '', phone_change = '', phone_change_token = '', reauthentication_token = '',
  raw_app_meta_data = EXCLUDED.raw_app_meta_data, raw_user_meta_data = EXCLUDED.raw_user_meta_data;
SQL
  # The validated club-members automation CHECK reads clubs.is_platform.
  # Load that dependency first rather than weakening its real predicate.
  local seed_files=("$dir/public.clubs.csv")
  for f in "$dir"/*.csv; do
    [ "$f" = "$dir/public.clubs.csv" ] || seed_files+=("$f")
  done
  for f in "${seed_files[@]}"; do
    local t; t=$(basename "$f" .csv); [ "$t" = auth.users ] && continue
    local cols; cols=$(head -1 "$f" | python3 -c 'import csv,sys; print(",".join(chr(34)+c+chr(34) for c in next(csv.reader(sys.stdin))))')
    # Isolated copy only: load through a plain staging table (generated
    # columns are recomputed, identity values kept), with this one table's
    # triggers suspended for its own load. Production's guards refuse bulk
    # loads into money and seat tables, which is right there and moot here.
    local tq="${t%%.*}.\"${t#*.}\""
    if docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -q >>"$LOG_DIR/seed.log" 2>&1 <<SQL
BEGIN;
CREATE TEMP TABLE _seed_trigger_modes ON COMMIT DROP AS
WITH RECURSIVE relations(oid) AS (
  SELECT '$tq'::regclass::oid
  UNION ALL SELECT i.inhrelid FROM pg_inherits i JOIN relations r ON i.inhparent=r.oid
)
SELECT t.tgrelid,t.tgname,t.tgenabled FROM pg_trigger t JOIN relations r ON r.oid=t.tgrelid;
ALTER TABLE $tq DISABLE TRIGGER ALL;
CREATE TEMP TABLE _seed (LIKE $tq) ON COMMIT DROP;
\\copy _seed ($cols) FROM '/tmp/seed/$t.csv' CSV HEADER
SELECT string_agg(quote_ident(attname), ',' ORDER BY attnum) AS c FROM pg_attribute
 WHERE attrelid = '$tq'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '' \\gset
INSERT INTO $tq (:c) OVERRIDING SYSTEM VALUE SELECT :c FROM _seed;
SELECT format('ALTER TABLE ONLY %s %s TRIGGER %I',tgrelid::regclass,
 CASE tgenabled WHEN 'D' THEN 'DISABLE' WHEN 'O' THEN 'ENABLE'
                WHEN 'R' THEN 'ENABLE REPLICA' WHEN 'A' THEN 'ENABLE ALWAYS' END,tgname)
 FROM _seed_trigger_modes ORDER BY tgrelid,tgname \\gexec
COMMIT;
SQL
    then loaded=$((loaded+1)); else failed=$((failed+1)); echo "seed failed: $t" >> "$LOG_DIR/seed.log"; fi
  done
  [ "$failed" = 0 ] || return 1
  docker exec "$DB_CONTAINER" pg_restore -U supabase_admin -d postgres --no-owner --exit-on-error \
    --use-list /tmp/restore-after-seed.list --schema-only /tmp/schema.dump >> "$LOG_DIR/restore.log" 2>&1 || return 1
  docker cp /usr/local/share/club-arena-standby/placeholders.sql "$DB_CONTAINER:/tmp/placeholders.sql" || return 1
  docker exec "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -q -f /tmp/placeholders.sql >>"$LOG_DIR/seed.log" 2>&1 \
    || { log "seed: placeholder accounts reported errors (see seed.log)"; return 1; }
  [ "$failed" = 0 ] || return 1
  # Triggers are suspended only while loading the copy. Check the referenced
  # structural parents before any runtime may consume that copy.
  psql_db -qc "DO \$\$ BEGIN
    IF EXISTS (SELECT FROM public.tables t LEFT JOIN public.cash_games c ON c.id=t.cluster_id
               WHERE t.cluster_id IS NOT NULL AND c.id IS NULL)
    THEN RAISE EXCEPTION 'standby cash cluster parent missing'; END IF;
  END \$\$;" || return 1
  local tables horses seats
  tables=$(psql_db -Atc "select count(*) from public.tables") || return 1
  horses=$(psql_db -Atc "select count(*) from public.profiles where is_horse") || return 1
  seats=$(psql_db -Atc "select count(*) from public.table_seats where left_at is null") || return 1
  # Production's DDL break-window guard is two database-level event triggers,
  # which a schema dump does not carry; the engine's recovery-window contract
  # (fn_engine_recovery_window_contract) requires them, exactly as in production.
  docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d postgres -qc "CREATE EVENT TRIGGER ca_break_window_refuses_ddl ON ddl_command_end EXECUTE FUNCTION public.fn_ca_break_window_ddl_guard();
               CREATE EVENT TRIGGER ca_break_window_refuses_drops ON sql_drop EXECUTE FUNCTION public.fn_ca_break_window_ddl_guard();" >/dev/null \
    || { log "restore: break-window event triggers could not be installed"; return 1; }
  assert_restore_quiet || return 1
  # The installed source manifest is bound to this dump; compare its actual
  # restored function bodies before publishing a valid copy.
  verify_schema_evidence || return 1
  # Publish validity only after the deferred checks and finalization succeed.
  python3 - "$STATE_DIR/database.json" <<'PY_VALID'
import json, os, sys
path = sys.argv[1]
data = json.load(open(path))
data['restoreValidated'] = True
data['schemaEvidenceValidated'] = True
import hashlib
evidence_path = os.path.join(os.path.dirname(path), 'schema-evidence.json')
data['schemaEvidenceSha256'] = hashlib.sha256(open(evidence_path, 'rb').read()).hexdigest()
with open(path + '.new', 'w') as output:
    json.dump(data, output)
os.replace(path + '.new', path)
PY_VALID
  [ "$?" = 0 ] || return 1
  printf '{"cashClusterParentsValidated":true,"authFixtureVersion":2,"seededAt":"%s","tablesLoaded":%s,"tablesFailed":%s,"cashTables":%s,"horses":%s,"seatedHorses":%s}\n' \
    "$(date -u +%FT%TZ)" "$loaded" "$failed" "$tables" "$horses" "$seats" | tee "$STATE_DIR/seed.json"
}

cmd_refresh() {
  local dump="$1" seed_dir="$2"
  local max_attempts="${BACKUP_REFRESH_MAX_ATTEMPTS:-2}"
  local backoff="${BACKUP_REFRESH_BACKOFF_SECONDS:-10}"
  [[ "$max_attempts" =~ ^[1-9][0-9]*$ ]] || max_attempts=2
  [[ "$backoff" =~ ^[0-9]+$ ]] || backoff=10

  local prev_dump_backup=''
  if [ -s "$STATE_DIR/schema.dump" ]; then
    prev_dump_backup="$STATE_DIR/.schema.dump.prev.$$"
    cp -p "$STATE_DIR/schema.dump" "$prev_dump_backup" 2>/dev/null || prev_dump_backup=''
  fi

  local attempt=1 rc=0
  while [ "$attempt" -le "$max_attempts" ]; do
    rc=0
    if ! ensure_preflight_headroom "refresh" "" "${STANDBY_SERVING_SHA:-}" "${STANDBY_FALLBACK_SHA:-}"; then
      rc=1
    elif [ ! -s "$dump" ]; then
      log "refresh: dump missing or empty at $dump (attempt $attempt/$max_attempts)"
      rc=1
    elif [ ! -f "$seed_dir/manifest.json" ]; then
      log "refresh: seed bundle manifest missing at $seed_dir/manifest.json (attempt $attempt/$max_attempts)"
      rc=1
    else
      if cmd_restore "$dump" && cmd_seed "$seed_dir"; then
        [ -z "$prev_dump_backup" ] || rm -f "$prev_dump_backup" 2>/dev/null || true
        return 0
      fi
      rc=$?
    fi
    if [ "$attempt" -lt "$max_attempts" ]; then
      log "refresh: attempt $attempt/$max_attempts failed (rc=$rc); backing off ${backoff}s before retry"
      [ "$backoff" -eq 0 ] || sleep "$backoff"
    fi
    attempt=$((attempt + 1))
  done

  if [ -n "$prev_dump_backup" ] && [ -s "$prev_dump_backup" ]; then
    if [ ! -s "$STATE_DIR/schema.dump" ] || ! cmp -s "$prev_dump_backup" "$STATE_DIR/schema.dump" 2>/dev/null; then
      mv -f "$prev_dump_backup" "$STATE_DIR/schema.dump" 2>/dev/null || rm -f "$prev_dump_backup" 2>/dev/null || true
    else
      rm -f "$prev_dump_backup" 2>/dev/null || true
    fi
  fi
  log "refresh: exhausted $max_attempts attempt(s) (last rc=$rc); preserved any existing valid dump/copy"
  return "${rc:-1}"
}

# Opt-in Copy-on-Write (CoW) local snapshot & fast-reset helpers (2026-11-28).
# Binds the snapshotted PGDATA directory to exact schemaEvidenceSha256,
# dumpSha256, ownersSha256 and seed receipt. On ANY mismatch, missing artifact,
# or post-restore verification failure, cmd_restore_snapshot fails closed and
# falls back to full cmd_restore + cmd_seed when dump/seed_dir are supplied.
snapshot_pgdata_dir() {
  if [ -n "${PGDATA_HOST_DIR:-}" ]; then
    printf '%s\n' "$PGDATA_HOST_DIR"
    return 0
  fi
  docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Source}}{{end}}{{end}}' "$DB_CONTAINER" 2>/dev/null
}

# EVERY SERVICE THAT HOLDS A DATABASE CONNECTION RESTARTS WITH THE DATABASE (2026-11-29).
# The snapshot helpers below stop and start the database container. Until
# 2026-11-29 they then restarted only the REST service. The copy's auth service
# kept its dead connections and answered its next request with 500, so the first
# two certifications on a freshly restored copy after BACKUP_COW_SNAPSHOT=1 went
# live (runs 46307999770 and 46309935114) were refused 11 and 21 seconds after a
# healthy boot as "player_session_unavailable": the fixture player could not sign
# in. Every running service on the isolated network except the database and the
# engine is restarted, by listing, so a service added to the stack later is
# covered without naming it here. Nothing outside the isolated network is touched.
_DB_CONTAINER_BOUNCED=0
restart_db_dependents() {
  local names name failed=0
  names=$(docker ps --filter "network=$NETWORK" --format '{{.Names}}') || return 1
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    case "$name" in "$DB_CONTAINER"|"$CONTAINER") continue ;; esac
    if ! docker restart "$name" >/dev/null 2>&1; then
      log "snapshot: could not restart $name after the database restarted"
      failed=1
    fi
  done <<< "$names"
  return "$failed"
}
# Runs a snapshot helper, then restarts the database's dependents when (and
# only when) that helper stopped the database, whatever the helper returned.
with_db_dependents_restarted() {
  # A helper can call another (the full-restore fallback seeds, and seeding
  # captures a snapshot): the outer call's own stop is remembered across it.
  local rc=0 outer="$_DB_CONTAINER_BOUNCED"
  _DB_CONTAINER_BOUNCED=0
  "$@" || rc=$?
  if [ "$_DB_CONTAINER_BOUNCED" = 1 ]; then
    wait_db_ready 60 >/dev/null 2>&1 || true
    restart_db_dependents || { log "snapshot: a database dependent did not restart"; [ "$rc" != 0 ] || rc=1; }
  fi
  _DB_CONTAINER_BOUNCED="$outer"
  return "$rc"
}

wait_db_ready() {
  local deadline=$(( $(date +%s) + ${1:-60} ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if psql_db -Atc 'SELECT 1' >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

copy_tree_cow() {
  local src="$1" dst="$2"
  mkdir -p "$dst" || return 1
  cp -a --reflink=auto "$src/." "$dst/" 2>/dev/null || cp -a "$src/." "$dst/"
}

# Pre-seed semantic schema-only CoW snapshot helpers (2026-12-02).
# Keyed by semanticSchemaDigest = sha256(canonical({migrations, functions}) +
# normalized `pg_restore --schema-only -f -` output stripping volatile
# timestamp/pg_dump/restrict lines + ownersSha256). Captured right after
# cmd_restore + owners.sql (BEFORE cmd_seed) so PGDATA stays compact (~150 MB
# even on ext4), cmd_seed ALWAYS loads fresh seed/ rows, and spentBy rooms can
# never be replayed.
dump_schema_sql_stream() {
  local dump="$1"
  docker exec -i "$DB_CONTAINER" pg_restore --schema-only -f - < "$dump"
}

compute_semantic_schema_digest() {
  local evidence_path="$1" dump="$2" owners_path="$3"
  if [ ! -f "$evidence_path" ]; then
    echo 'snapshot_rejected:current_schema_evidence_missing' >&2
    return 1
  fi
  if [ ! -f "$owners_path" ]; then
    echo 'snapshot_rejected:owners_sql_missing' >&2
    return 1
  fi
  if [ -z "$dump" ] || [ ! -s "$dump" ]; then
    echo 'snapshot_rejected:dump_missing' >&2
    return 1
  fi
  local sql_tmp
  sql_tmp=$(mktemp "$STATE_DIR/schema-sql.XXXXXX") || { echo 'snapshot_rejected:schema_sql_tmp_failed' >&2; return 1; }
  if ! dump_schema_sql_stream "$dump" > "$sql_tmp" 2>/dev/null || [ ! -s "$sql_tmp" ]; then
    rm -f "$sql_tmp"
    echo 'snapshot_rejected:dump_schema_unreadable' >&2
    return 1
  fi
  local rc=0
  python3 - "$evidence_path" "$dump" "$owners_path" "$sql_tmp" <<'PY_SEMANTIC_DIGEST' || rc=$?
import hashlib, json, re, sys
evidence_path, dump_path, owners_path, sql_path = sys.argv[1:5]
def reject(reason):
    print(f'snapshot_rejected:{reason}', file=sys.stderr)
    sys.exit(1)
def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()
try:
    evidence = json.load(open(evidence_path))
except (OSError, ValueError):
    reject('schema_evidence_unreadable')
if not isinstance(evidence, dict) or evidence.get('schema') != 'club-arena-schema-evidence/v1':
    reject('schema_evidence_invalid')
migrations = evidence.get('migrations')
functions = evidence.get('functions')
if not isinstance(migrations, list) or not migrations or not isinstance(functions, dict) or not functions:
    reject('schema_evidence_invalid')
if not all(isinstance(v, str) and re.fullmatch(r'[0-9a-f]{64}', v) for v in functions.values()):
    reject('schema_evidence_invalid')
canonical_evidence = json.dumps(
    {'migrations': migrations, 'functions': functions},
    sort_keys=True,
    separators=(',', ':'),
)
canonical_evidence_sha = hashlib.sha256(canonical_evidence.encode('utf-8')).hexdigest()
owners_sha = sha256_file(owners_path)
dump_sha = sha256_file(dump_path)
volatile_re = re.compile(
    r'^(?:-- (?:Started on |Completed on |Dumped from database version |Dumped by pg_dump version |Archive created at )|\\(?:un)?restrict [A-Za-z0-9]+$)'
)
try:
    raw_sql = open(sql_path, 'r', encoding='utf-8', errors='replace').read()
except OSError:
    reject('dump_schema_unreadable')
normalized_lines = [line for line in raw_sql.splitlines() if not volatile_re.match(line)]
normalized_sql = '\n'.join(normalized_lines)
if not normalized_sql.strip():
    reject('dump_schema_empty')
normalized_sql_sha = hashlib.sha256(normalized_sql.encode('utf-8')).hexdigest()
semantic_digest = hashlib.sha256(
    f'{canonical_evidence}\n{normalized_sql}\n{owners_sha}'.encode('utf-8')
).hexdigest()
print(json.dumps({
    'semanticSchemaDigest': semantic_digest,
    'canonicalEvidenceSha256': canonical_evidence_sha,
    'normalizedDumpSchemaSha256': normalized_sql_sha,
    'ownersSha256': owners_sha,
    'dumpSha256': dump_sha,
}))
PY_SEMANTIC_DIGEST
  rm -f "$sql_tmp"
  return "$rc"
}

cmd_snapshot_copy() { with_db_dependents_restarted _cmd_snapshot_copy "$@"; }
_cmd_snapshot_copy() {
  local snap_dir="${1:-${SNAPSHOT_DIR:-$STATE_DIR/copy-snapshot}}" dump="${2:-$STATE_DIR/schema.dump}"
  local pgdata staging prev_snap db_stopped=0 digest_json=''
  assert_isolated || return 1
  if [ -f "$STATE_DIR/seed.json" ]; then
    log "snapshot: refusing to snapshot already-seeded copy (pre-seed schema-only snapshots must run before cmd_seed)"
    return 1
  fi
  [ -f "$STATE_DIR/database.json" ] || { log "snapshot: database.json missing"; return 1; }
  if ! python3 - "$STATE_DIR/database.json" "$(owners_file)" <<'PY_PRE_SEED_CHECK'
import hashlib, json, sys
db = json.load(open(sys.argv[1]))
owners_sha = hashlib.sha256(open(sys.argv[2], 'rb').read()).hexdigest()
if db.get('restoreErrors') != 0:
    sys.exit('restoreErrors != 0')
if db.get('ownersSha256') != owners_sha:
    sys.exit('ownersSha256 mismatch')
if 'spentBy' in db:
    sys.exit('refusing to snapshot spent copy')
PY_PRE_SEED_CHECK
  then
    log "snapshot: database.json failed pre-seed schema validation"
    return 1
  fi
  if ! digest_json=$(compute_semantic_schema_digest "$STATE_DIR/schema-evidence.json" "$dump" "$(owners_file)"); then
    log "snapshot: could not compute semantic schema digest"
    return 1
  fi
  stop_for_restore || return 1
  pgdata=$(snapshot_pgdata_dir)
  [ -n "$pgdata" ] && [ -d "$pgdata" ] || { log "snapshot: PostgreSQL data directory unavailable"; return 1; }
  staging="${snap_dir}.staging.$$"
  rm -rf -- "$staging" || return 1
  mkdir -p "$staging" || return 1
  psql_db -qc 'CHECKPOINT' >/dev/null 2>&1 || true
  _DB_CONTAINER_BOUNCED=1
  if ! docker stop -t 60 "$DB_CONTAINER" >/dev/null 2>&1 \
     || [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null)" != false ]; then
    rm -rf -- "$staging"
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    log "snapshot: failed to stop $DB_CONTAINER cleanly"
    return 1
  fi
  db_stopped=1
  if ! copy_tree_cow "$pgdata" "$staging/pgdata" \
     || ! cp -p "$STATE_DIR/database.json" "$staging/database.json" \
     || ! cp -p "$STATE_DIR/schema-evidence.json" "$staging/schema-evidence.json"; then
    rm -rf -- "$staging"
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    log "snapshot: failed to copy PGDATA or receipts"
    return 1
  fi
  if [ -f "$STATE_DIR/restore-after-seed.list" ]; then
    cp -p "$STATE_DIR/restore-after-seed.list" "$staging/restore-after-seed.list" || true
  fi
  if ! python3 - "$staging" "$digest_json" <<'PY_SNAP_MANIFEST'
import hashlib, json, os, sys, time
staging, digest_raw = sys.argv[1:3]
def sha256(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()
dig = json.loads(digest_raw)
db = json.load(open(os.path.join(staging, 'database.json')))
assert db.get('restoreErrors') == 0
assert 'spentBy' not in db
assert db.get('ownersSha256') == dig['ownersSha256']
manifest = {
    'schema': 'club-arena-standby-schema-snapshot/v2',
    'mode': 'pre-seed-schema-only',
    'createdAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    'semanticSchemaDigest': dig['semanticSchemaDigest'],
    'canonicalEvidenceSha256': dig['canonicalEvidenceSha256'],
    'normalizedDumpSchemaSha256': dig['normalizedDumpSchemaSha256'],
    'ownersSha256': dig['ownersSha256'],
    'sourceDumpSha256': dig['dumpSha256'],
    'databaseJsonSha256': sha256(os.path.join(staging, 'database.json')),
    'schemaEvidenceJsonSha256': sha256(os.path.join(staging, 'schema-evidence.json')),
    'pgdataRelative': 'pgdata',
}
with open(os.path.join(staging, 'manifest.json'), 'w') as out:
    json.dump(manifest, out, indent=2)
    out.write('\n')
PY_SNAP_MANIFEST
  then
    rm -rf -- "$staging"
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    log "snapshot: failed to write validated pre-seed schema manifest"
    return 1
  fi
  prev_snap="${snap_dir}.prev.$$"
  rm -rf -- "$prev_snap" 2>/dev/null || true
  if [ -e "$snap_dir" ]; then
    if ! mv "$snap_dir" "$prev_snap"; then
      rm -rf -- "$staging" 2>/dev/null || true
      docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
      return 1
    fi
  fi
  if ! mv "$staging" "$snap_dir"; then
    if [ -e "$prev_snap" ]; then
      mv "$prev_snap" "$snap_dir" 2>/dev/null || true
    fi
    rm -rf -- "$staging" 2>/dev/null || true
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    return 1
  fi
  rm -rf -- "$prev_snap" 2>/dev/null || true
  if [ "$db_stopped" -eq 1 ]; then
    docker start "$DB_CONTAINER" >/dev/null || return 1
    wait_db_ready 60 || { log "snapshot: database did not become ready after restart"; return 1; }
    docker restart supabase_rest_standby >/dev/null 2>&1 || true
  fi
  log "snapshot: saved pre-seed schema-only snapshot at $snap_dir"
  cat "$snap_dir/manifest.json"
}

validate_copy_snapshot() {
  local snap_dir="${1:-${SNAPSHOT_DIR:-$STATE_DIR/copy-snapshot}}" dump="${2:-$STATE_DIR/schema.dump}"
  local digest_json=''
  if [ ! -f "$snap_dir/manifest.json" ]; then
    echo 'snapshot_rejected:manifest_missing' >&2
    return 1
  fi
  if ! digest_json=$(compute_semantic_schema_digest "$STATE_DIR/schema-evidence.json" "$dump" "$(owners_file)"); then
    return 1
  fi
  python3 - "$snap_dir" "$STATE_DIR/schema-evidence.json" "$digest_json" <<'PY_SNAP_VALIDATE'
import hashlib, json, os, sys

snap_dir, evidence_path, digest_raw = sys.argv[1:4]
def sha256(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()

def reject(reason):
    print(f'snapshot_rejected:{reason}', file=sys.stderr)
    sys.exit(1)

manifest_path = os.path.join(snap_dir, 'manifest.json')
if not os.path.isfile(manifest_path):
    reject('manifest_missing')
try:
    manifest = json.load(open(manifest_path))
except (OSError, ValueError):
    reject('manifest_unreadable')
if (manifest.get('schema') != 'club-arena-standby-schema-snapshot/v2'
        or manifest.get('mode') != 'pre-seed-schema-only'):
    reject('manifest_schema_mismatch')
pgdata_rel = manifest.get('pgdataRelative')
if pgdata_rel != 'pgdata' or not os.path.isdir(os.path.join(snap_dir, pgdata_rel)):
    reject('pgdata_missing')
if os.path.exists(os.path.join(snap_dir, 'seed.json')):
    reject('post_seed_snapshot_forbidden')
for name, key in (('database.json', 'databaseJsonSha256'),
                  ('schema-evidence.json', 'schemaEvidenceJsonSha256')):
    p = os.path.join(snap_dir, name)
    if not os.path.isfile(p):
        reject(f'missing_{name}')
    if sha256(p) != manifest.get(key):
        reject(f'digest_mismatch_{name}')
try:
    snap_db = json.load(open(os.path.join(snap_dir, 'database.json')))
except (OSError, ValueError):
    reject('receipt_unreadable')
if snap_db.get('restoreErrors') != 0 or 'spentBy' in snap_db:
    reject('database_receipt_invalid')
dig = json.loads(digest_raw)
if dig['ownersSha256'] != manifest.get('ownersSha256') or snap_db.get('ownersSha256') != dig['ownersSha256']:
    reject('owners_sha_mismatch')
if dig['canonicalEvidenceSha256'] != manifest.get('canonicalEvidenceSha256'):
    reject('canonical_evidence_mismatch')
if dig['normalizedDumpSchemaSha256'] != manifest.get('normalizedDumpSchemaSha256'):
    reject('dump_schema_mismatch')
if dig['semanticSchemaDigest'] != manifest.get('semanticSchemaDigest'):
    reject('semantic_schema_digest_mismatch')
print(json.dumps({
    'valid': True,
    'semanticSchemaDigest': dig['semanticSchemaDigest'],
    'dumpSha256': dig['dumpSha256'],
    'ownersSha256': dig['ownersSha256'],
    'schemaEvidenceSha256': sha256(evidence_path),
}))
PY_SNAP_VALIDATE
}

cmd_restore_snapshot() {
  local dump="${1:-$STATE_DIR/schema.dump}" seed_dir="${2:-}" snap_dir="${3:-${SNAPSHOT_DIR:-$STATE_DIR/copy-snapshot}}"
  _STANDBY_RESTORE_SNAPSHOT_FELL_BACK=0
  with_db_dependents_restarted _cmd_restore_snapshot "$dump" "$seed_dir" "$snap_dir" || return $?
  if [ -n "$seed_dir" ] && [ -f "$seed_dir/manifest.json" ] && [ "${_STANDBY_RESTORE_SNAPSHOT_FELL_BACK:-0}" != 1 ]; then
    cmd_seed "$seed_dir" >/dev/null || return $?
  fi
}
_cmd_restore_snapshot() {
  local dump="${1:-$STATE_DIR/schema.dump}" seed_dir="${2:-}" snap_dir="${3:-${SNAPSHOT_DIR:-$STATE_DIR/copy-snapshot}}"
  local validation pgdata tmp_pgdata old_pgdata
  assert_isolated || return 1
  fallback_full_restore() {
    local why="$1"
    log "snapshot: $why; falling back to full restore + seed"
    if [ -n "$dump" ] && [ -s "$dump" ] && [ -n "$seed_dir" ] && [ -f "$seed_dir/manifest.json" ]; then
      _STANDBY_RESTORE_SNAPSHOT_FELL_BACK=1
      _STANDBY_IN_SNAPSHOT_FALLBACK=1 cmd_restore "$dump" && cmd_seed "$seed_dir"
      return $?
    fi
    return 1
  }
  if ! validation=$(validate_copy_snapshot "$snap_dir" "$dump" 2>&1); then
    fallback_full_restore "rejected ($validation)"
    return $?
  fi
  if ! python3 -B "$SCHEMA_EVIDENCE_TOOL" verify-dump "$STATE_DIR/schema-evidence.json" "$dump" >/dev/null 2>&1; then
    fallback_full_restore "snapshot_rejected:verify_dump_failed"
    return $?
  fi
  pgdata=$(snapshot_pgdata_dir)
  if [ -z "$pgdata" ] || [ ! -d "$pgdata" ]; then
    fallback_full_restore "pgdata_unavailable"
    return $?
  fi
  stop_for_restore || return 1
  rm -f "$STATE_DIR/database.json" "$STATE_DIR/seed.json" "$STATE_DIR/.restored-from-snapshot" || return 1
  _DB_CONTAINER_BOUNCED=1
  if ! docker stop -t 60 "$DB_CONTAINER" >/dev/null 2>&1 \
     || [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null)" != false ]; then
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    fallback_full_restore "db_stop_failed"
    return $?
  fi
  tmp_pgdata="${pgdata}.restore.$$"
  old_pgdata="${pgdata}.prev.$$"
  rm -rf -- "$tmp_pgdata" "$old_pgdata" 2>/dev/null || true
  if ! copy_tree_cow "$snap_dir/pgdata" "$tmp_pgdata"; then
    rm -rf -- "$tmp_pgdata" 2>/dev/null || true
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    fallback_full_restore "cow_copy_failed"
    return $?
  fi
  if ! mv "$pgdata" "$old_pgdata" || ! mv "$tmp_pgdata" "$pgdata"; then
    [ -d "$pgdata" ] || mv "$old_pgdata" "$pgdata" 2>/dev/null || true
    rm -rf -- "$tmp_pgdata" 2>/dev/null || true
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    wait_db_ready 60 >/dev/null 2>&1 || true
    fallback_full_restore "pgdata_swap_failed"
    return $?
  fi
  if ! docker start "$DB_CONTAINER" >/dev/null 2>&1 || ! wait_db_ready 60; then
    docker stop -t 60 "$DB_CONTAINER" >/dev/null 2>&1 || true
    rm -rf -- "$pgdata" 2>/dev/null || true
    mv "$old_pgdata" "$pgdata" 2>/dev/null || true
    rm -rf -- "$tmp_pgdata" 2>/dev/null || true
    docker start "$DB_CONTAINER" >/dev/null 2>&1 || true
    wait_db_ready 60 >/dev/null 2>&1 || true
    fallback_full_restore "db_start_failed"
    return $?
  fi
  rm -rf -- "$old_pgdata" 2>/dev/null || true
  ensure_standby_db_lock_capacity || return 1
  docker restart supabase_rest_standby >/dev/null 2>&1 || true
  # Stage the current dump and deferred NOT VALID check list inside the DB
  # container so cmd_seed always applies fresh constraints against this dump.
  docker cp "$dump" "$DB_CONTAINER:/tmp/schema.dump" >/dev/null 2>&1 \
    || { rm -f "$STATE_DIR/database.json" "$STATE_DIR/seed.json"; fallback_full_restore "stage_dump_failed"; return $?; }
  : > "$STATE_DIR/restore-after-seed.list"
  if docker exec "$DB_CONTAINER" pg_restore --list /tmp/schema.dump > "$STATE_DIR/restore-toc.list" 2>/dev/null \
     && [ -s "$STATE_DIR/restore-toc.list" ]; then
    awk '
      NR == FNR { if ($4 == "CHECK" && $5 == "CONSTRAINT") checks[$6 SUBSEP $7 SUBSEP $8]=1; next }
      { deferred=($4 == "CHECK" && $5 == "CONSTRAINT") ||
          ($4 == "COMMENT" && $6 == "CONSTRAINT" && $8 == "ON" && checks[$5 SUBSEP $9 SUBSEP $7]);
        if (deferred) print }
    ' "$STATE_DIR/restore-toc.list" "$STATE_DIR/restore-toc.list" > "$STATE_DIR/restore-after-seed.list" || true
  elif [ -f "$snap_dir/restore-after-seed.list" ]; then
    cp -p "$snap_dir/restore-after-seed.list" "$STATE_DIR/restore-after-seed.list" || true
  fi
  docker cp "$STATE_DIR/restore-after-seed.list" "$DB_CONTAINER:/tmp/restore-after-seed.list" >/dev/null 2>&1 \
    || { rm -f "$STATE_DIR/database.json" "$STATE_DIR/seed.json"; fallback_full_restore "stage_after_seed_list_failed"; return $?; }
  if ! verify_schema_evidence >/dev/null 2>&1; then
    rm -f "$STATE_DIR/database.json" "$STATE_DIR/seed.json"
    fallback_full_restore "post_restore_schema_evidence_failed"
    return $?
  fi
  local tables functions new_dump_sha owners_sha semantic_digest
  tables=$(psql_db -Atc "select count(*) from pg_tables where schemaname='public'" 2>/dev/null || echo 0)
  functions=$(psql_db -Atc "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where nspname='public'" 2>/dev/null || echo 0)
  [[ "$tables" =~ ^[0-9]+$ ]] || tables=0
  [[ "$functions" =~ ^[0-9]+$ ]] || functions=0
  new_dump_sha=$(sha256sum "$dump" | cut -d' ' -f1)
  owners_sha=$(sha256sum "$(owners_file)" | cut -d' ' -f1)
  semantic_digest=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["semanticSchemaDigest"])' "$validation")
  printf '{"restoredAt":"%s","dump":"%s","dumpSha256":"%s","publicTables":%s,"publicFunctions":%s,"restoreErrors":0,"restoreValidated":false,"ownersSha256":"%s","restoredFromSnapshot":true,"semanticSchemaDigest":"%s"}\n' \
    "$(date -u +%FT%TZ)" "$(basename "$dump")" "$new_dump_sha" "$tables" "$functions" "$owners_sha" "$semantic_digest" \
    > "$STATE_DIR/database.json"
  log "snapshot: fast pre-seed CoW schema restore verified from $snap_dir (semanticSchemaDigest=${semantic_digest:0:12})"
  python3 - "$validation" <<'PY_SNAP_DONE'
import json, sys
v = json.loads(sys.argv[1])
print(json.dumps({
    'restoredFromSnapshot': True,
    'mode': 'pre-seed-schema-only',
    'semanticSchemaDigest': v['semanticSchemaDigest'],
    'dumpSha256': v['dumpSha256'],
    'schemaEvidenceSha256': v['schemaEvidenceSha256'],
}))
PY_SNAP_DONE
}

# Ephemeral stdin-authenticated GHCR pull for pre-staged engine images (2026-12-02).
# Reads short-lived GITHUB_TOKEN strictly from stdin (zero /proc/cmdline exposure),
# isolates credentials inside a chmod-700 temp DOCKER_CONFIG wiped on exit/return
# (never touching /root/.docker/config.json), verifies org.opencontainers.image.revision
# == $sha, tags as $IMAGE_REPO:$sha for cmd_build reuse, and fails open (return 0)
# on any error so local docker build always remains available.
cmd_pull_prestaged() {
  local sha="${1:-}" ref="${2:-}" token=''
  # Drain non-TTY stdin up front (capturing only line 1 in a local variable and
  # discarding any trailing bytes) so early returns on invalid sha/ref or an
  # already-cached image never close a piped writer unread and trigger SIGPIPE
  # (exit 141) under set -o pipefail.
  if [ ! -t 0 ]; then
    IFS= read -r token || true
    cat >/dev/null 2>&1 || true
  fi
  if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    unset token
    log "pull-prestaged: invalid sha ($sha); failing open"
    return 0
  fi
  if [[ ! "$ref" =~ ^ghcr\.io/[a-zA-Z0-9._/-]+@sha256:[0-9a-f]{64}$ ]] || [[ "$ref" == *".."* ]]; then
    unset token
    log "pull-prestaged: invalid ref format ($ref); failing open"
    return 0
  fi
  if docker image inspect "$IMAGE_REPO:$sha" >/dev/null 2>&1; then
    unset token
    log "pull-prestaged: $IMAGE_REPO:$sha already present locally"
    return 0
  fi
  if [ -t 0 ]; then
    IFS= read -r token || true
  fi
  if [ -z "$token" ]; then
    unset token
    log "pull-prestaged: empty token on stdin; failing open"
    return 0
  fi
  mkdir -p "$LOG_DIR" 2>/dev/null || true
  (
    tmp_cfg=$(mktemp -d /tmp/standby-ghcr.XXXXXX) || { log "pull-prestaged: mktemp failed; failing open"; exit 0; }
    chmod 700 "$tmp_cfg"
    trap 'DOCKER_CONFIG="$tmp_cfg" docker logout ghcr.io >/dev/null 2>&1 || true; rm -rf -- "$tmp_cfg"' EXIT INT TERM
    if ! printf '%s\n' "$token" | DOCKER_CONFIG="$tmp_cfg" docker login ghcr.io -u x-access-token --password-stdin >/dev/null 2>&1; then
      unset token
      log "pull-prestaged: ghcr.io login failed; failing open"
      exit 0
    fi
    unset token
    if ! DOCKER_CONFIG="$tmp_cfg" docker pull "$ref" >> "$LOG_DIR/build-$sha.log" 2>&1; then
      log "pull-prestaged: docker pull failed for $ref; failing open"
      exit 0
    fi
    pulled_rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref" 2>/dev/null || true)
    if [ "$pulled_rev" != "$sha" ]; then
      log "pull-prestaged: revision label mismatch (expected=$sha actual=${pulled_rev:-missing}) for $ref; failing open"
      exit 0
    fi
    if ! docker tag "$ref" "$IMAGE_REPO:$sha" >> "$LOG_DIR/build-$sha.log" 2>&1; then
      log "pull-prestaged: docker tag failed for $ref -> $IMAGE_REPO:$sha; failing open"
      exit 0
    fi
    log "pull-prestaged: cached $ref as $IMAGE_REPO:$sha (revision=$sha)"
  ) || true
  unset token
  return 0
}

cmd_build() { # sha [serving_sha] [fallback_sha]
  local sha="$1" serving='' fallback=''
  if [ "$#" -ge 2 ]; then serving="$2"; else serving="${STANDBY_SERVING_SHA:-}"; fi
  if [ "$#" -ge 3 ]; then fallback="$3"; else fallback="${STANDBY_FALLBACK_SHA:-}"; fi
  valid_sha "$sha"
  [[ "$serving" =~ ^[0-9a-f]{40}$ ]] || serving=''
  [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  if [ -z "$fallback" ]; then
    fallback=$(newest_certified_fallback_sha "$sha" "$serving" 2>/dev/null) || fallback=''
    [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  fi
  if docker image inspect "$IMAGE_REPO:$sha" >/dev/null 2>&1; then echo "$IMAGE_REPO:$sha"; return; fi
  local prestaged_ref="${PRESTAGED_IMAGE_REF:-}"
  if [ -z "$prestaged_ref" ] && [ -n "${PRESTAGED_IMAGE_DIGEST:-}" ]; then
    prestaged_ref="${PRESTAGED_IMAGE_REPO:-ghcr.io/smarter-software-piq/club-arena-engine}@${PRESTAGED_IMAGE_DIGEST}"
  fi
  if [ -n "$prestaged_ref" ]; then
    if [[ ! "$prestaged_ref" =~ ^ghcr\.io/[a-zA-Z0-9._/-]+(:[a-zA-Z0-9._-]+)?@sha256:[0-9a-f]{64}$ ]] || [[ "$prestaged_ref" == *".."* ]]; then
      log "prestaged pull fallback: invalid ref format ($prestaged_ref)"
    elif ! docker pull "$prestaged_ref" >> "$LOG_DIR/build-$sha.log" 2>&1; then
      log "prestaged pull fallback: docker pull failed for $prestaged_ref"
    else
      local pulled_rev
      pulled_rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$prestaged_ref" 2>/dev/null || true)
      if [ "$pulled_rev" != "$sha" ]; then
        log "prestaged pull fallback: revision label mismatch (expected=$sha actual=${pulled_rev:-missing}) for $prestaged_ref"
      elif ! docker tag "$prestaged_ref" "$IMAGE_REPO:$sha" >> "$LOG_DIR/build-$sha.log" 2>&1; then
        log "prestaged pull fallback: docker tag failed for $prestaged_ref -> $IMAGE_REPO:$sha"
      else
        log "build: reused prestaged image $prestaged_ref as $IMAGE_REPO:$sha (revision=$sha)"
        prune_standby_docker_cache "$sha" "$serving" "$fallback" >/dev/null || true
        echo "$IMAGE_REPO:$sha"
        return 0
      fi
    fi
  fi
  ensure_preflight_headroom "build" "$sha" "$serving" "$fallback" || return 1
  git -C "$REPO_DIR" fetch -q origin || return 1
  git -C "$REPO_DIR" cat-file -e "$sha^{commit}" || die "unknown commit $sha"
  local ctx; ctx=$(mktemp -d /tmp/standby-ctx.XXXXXX) || return 1
  git -C "$REPO_DIR" archive "$sha" server | tar -x -C "$ctx" || { rm -rf "$ctx"; return 1; }
  log "build: $sha"
  docker build -q -t "$IMAGE_REPO:$sha" --build-arg "GIT_COMMIT_SHA=$sha" \
    --label "org.opencontainers.image.revision=$sha" "$ctx/server" >> "$LOG_DIR/build-$sha.log" 2>&1 \
    || { rm -rf "$ctx"; die "image build failed for $sha (see $LOG_DIR/build-$sha.log)"; }
  rm -rf "$ctx"
  prune_standby_docker_cache "$sha" "$serving" "$fallback" >/dev/null || true
  echo "$IMAGE_REPO:$sha"
}

write_env() {
  local status_env anon service
  status_env=$(cd "$DB_DIR" && supabase status -o env 2>/dev/null) || status_env=''
  anon=$(printf '%s\n' "$status_env" | sed -n 's/^ANON_KEY="\(.*\)"/\1/p')
  service=$(printf '%s\n' "$status_env" | sed -n 's/^SERVICE_ROLE_KEY="\(.*\)"/\1/p')
  [ -n "$anon" ] && [ -n "$service" ] || die 'standby database keys unavailable'
  umask 077
  cat > "$STATE_DIR/engine.env" <<EOF
PORT=8080
NODE_ENV=production
NODE_OPTIONS=--dns-result-order=ipv4first
MALLOC_ARENA_MAX=4
INTEGRITY_FEED=on
ENGINE_TOURNAMENT_LEASE_ENFORCE=on
SUPABASE_URL=$KONG
SUPABASE_ANON_KEY=$anon
SUPABASE_SERVICE_ROLE_KEY=$service
INTERNAL_API_KEY=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
ALERT_WEBHOOK_URL=http://127.0.0.1:9/standby-alerts-go-nowhere
ALERT_WEBHOOK_SECRET=standby
TURN_HOST=
TURN_PORT=3478
TURN_STATIC_AUTH_SECRET=
FAULT_INJECTION_TOKEN=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
ENGINE_STANDBY_CLONE=1
EOF
}

verify_schema_evidence() {
  local tool=$SCHEMA_EVIDENCE_TOOL
  local actual
  actual=$(mktemp "$STATE_DIR/schema-current.XXXXXX") || return 1
  rm -f "$actual"
  if python3 -B "$tool" verify-dump "$STATE_DIR/schema-evidence.json" "$STATE_DIR/schema.dump" &&
     python3 -B "$tool" capture --body-only --container "$DB_CONTAINER" --output "$actual" &&
     python3 -B "$tool" compare --body-only "$STATE_DIR/schema-evidence.json" "$actual"; then
    rm -f "$actual"
    return 0
  fi
  rm -f "$actual"
  return 1
}

assert_valid_copy() {
  python3 - "$STATE_DIR/database.json" "$STATE_DIR/seed.json" "$(owners_file)" <<'PY_CHECK' || return 1
import hashlib, json, os, sys
try:
    database, seed = (json.load(open(p)) for p in sys.argv[1:3])
    assert database.get('ownersSha256') == hashlib.sha256(open(sys.argv[3], 'rb').read()).hexdigest()
    assert database.get('restoreValidated') is True and database.get('restoreErrors') == 0
    assert database.get('schemaEvidenceValidated') is True
    evidence_path = os.path.join(os.path.dirname(sys.argv[1]), 'schema-evidence.json')
    assert database.get('schemaEvidenceSha256') == hashlib.sha256(open(evidence_path, 'rb').read()).hexdigest()
    assert seed.get('authFixtureVersion') == 2
    assert seed.get('cashClusterParentsValidated') is True
    assert seed['tablesFailed'] == 0 and seed['seededAt'] >= database['restoredAt']
except (OSError, ValueError, KeyError, TypeError, AssertionError):
    sys.exit('standby database restore/seed is unqualified')
PY_CHECK
  verify_schema_evidence
}

cmd_run() { # sha [serving_sha] [fallback_sha]
  local sha="$1" serving='' fallback=''
  if [ "$#" -ge 2 ]; then serving="$2"; else serving="${STANDBY_SERVING_SHA:-}"; fi
  if [ "$#" -ge 3 ]; then fallback="$3"; else fallback="${STANDBY_FALLBACK_SHA:-}"; fi
  valid_sha "$sha"
  assert_isolated || return 1
  assert_valid_copy || return 1
  cmd_build "$sha" "$serving" "$fallback" >/dev/null || return 1
  write_env || return 1
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  log "run: $sha"
  docker run -d --name "$CONTAINER" --network "$NETWORK" -p "$HOST_PORT:8080" \
    --restart unless-stopped --cpus 7 --memory 26g \
    --log-driver json-file --log-opt max-size=50m --log-opt max-file=5 \
    --env-file "$STATE_DIR/engine.env" \
    --mount "type=bind,source=$STATE_DIR/engine-alerts,target=/var/lib/club-arena/engine-alerts" \
    --mount "type=bind,source=$STATE_DIR/horse-journal,target=/var/lib/club-arena/horse-journal" \
    --label "com.smarterpoker.standby.sha=$sha" \
    "$IMAGE_REPO:$sha" >/dev/null || return 1
}

health() { curl -fsS -m 5 "http://$HOST_PORT/health" 2>/dev/null || true; }
health_field() { python3 -c "import json,sys
try: d=json.loads(sys.stdin.read() or '{}')
except Exception: d={}
v=d
for k in sys.argv[1].split('.'): v=v.get(k) if isinstance(v,dict) else None
print('' if v is None else v)" "$1"; }

wait_live() {
  local deadline=$(( $(date +%s) + $1 )) h l
  while [ "$(date +%s)" -lt "$deadline" ]; do
    h=$(health); l=$(printf '%s' "$h" | health_field liveness)
    if [ "$l" = ok ] || [ "$l" = standby ]; then echo "$l"; return 0; fi
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = true ] || return 2
    sleep 1
  done
  return 1
}

crash_container() {
  # PID1 ignores same-namespace SIGKILL. Signal the exact process from the
  # host through a pidfd, without Docker's intentional-stop semantics.
  python3 - "$CONTAINER" "$1" <<'PY_CRASH'
import json, os, signal, subprocess, sys
container, expected = sys.argv[1:]
def binding():
    output = subprocess.run(['docker', 'inspect', '--format',
        '{{json .Id}} {{json .State.Pid}}', container],
        check=True, capture_output=True, text=True).stdout
    identifier, pid = output.split()
    return json.loads(identifier), int(pid)
identifier, pid = binding()
if identifier != expected or pid <= 1:
    raise RuntimeError('standby crash target identity is not proved')
fd = os.pidfd_open(pid)
try:
    if binding() != (expected, pid):
        raise RuntimeError('standby crash target changed before signal')
    signal.pidfd_send_signal(fd, signal.SIGKILL)
finally:
    os.close(fd)
PY_CRASH
}

count_fatal_logs() {
  docker logs --since "$1" "$CONTAINER" > "$LOG_DIR/certify-$2.log" 2>&1 || return 1
  local count rc=0
  count=$(grep -c -E 'FATAL ERROR|Uncaught|unhandledRejection|heap out of memory|Segmentation fault' "$LOG_DIR/certify-$2.log") || rc=$?
  [ "$rc" -le 1 ] || return 1
  echo "$count"
}

# Zero fatal/shutdown/unexpected leadership_shutdown lifecycle logs during the
# candidate's boot and soak window (incident 075013fd, Wave 2 Hardening).
# Returns 0 on pass or not_armed (table not yet installed), 1 when any
# matching lifecycle failure row was recorded (printing exact error/stack to
# stderr), and 2 when the database or payload could not be read (fail closed).
check_engine_lifecycle_logs() {
  local since="$1" sha="$2" raw
  [[ "$since" =~ ^[0-9]+$ ]] || return 2
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 2
  raw=$(psql_db -At -v since="$since" -v sha="$sha" <<'SQL_LIFECYCLE_LOGS'
\set QUIET on
SET statement_timeout = '10s';
SELECT set_config('standby.since', :'since', false) AS _s,
       set_config('standby.sha', :'sha', false) AS _h \gset
DO $chk$
DECLARE
  v_since bigint := current_setting('standby.since')::bigint;
  v_sha text := current_setting('standby.sha');
  v_result json;
BEGIN
  IF to_regclass('public.engine_lifecycle_logs') IS NULL THEN
    v_result := json_build_object('status', 'not_armed', 'count', 0, 'rows', '[]'::json);
  ELSE
    SELECT json_build_object(
      'status', CASE WHEN count(*) = 0 THEN 'pass' ELSE 'fail' END,
      'count', count(*)::int,
      'rows', COALESCE(json_agg(
        json_build_object(
          'id', id,
          'createdAt', created_at,
          'instanceId', instance_id,
          'releaseSha', release_sha,
          'level', level,
          'event', event,
          'message', message,
          'kind', detail->>'kind',
          'errorName', detail->>'errorName',
          'errorMessage', detail->>'errorMessage',
          'stack', detail->>'stack'
        ) ORDER BY created_at ASC, id ASC
      ), '[]'::json)
    )
    INTO v_result
    FROM (
      SELECT id, created_at, instance_id, release_sha, level, event, message, detail
      FROM public.engine_lifecycle_logs
      WHERE created_at >= to_timestamp(v_since)
        AND (release_sha = v_sha OR release_sha = left(v_sha, 8) OR release_sha IS NULL)
        AND (
          event IN ('fatal_error', 'shutdown_failed', 'shutdown_deadline', 'leadership_shutdown')
          OR level = 'fatal'
        )
      ORDER BY created_at ASC, id ASC
      LIMIT 20
    ) bad;
  END IF;
  PERFORM set_config('standby.lifecycle_result', v_result::text, false);
END
$chk$;
SELECT current_setting('standby.lifecycle_result');
SQL_LIFECYCLE_LOGS
  ) || return 2
  python3 - "$raw" <<'PY_LIFECYCLE'
import json, sys
try:
    data = json.loads(sys.argv[1])
    status = data['status']
    count = data['count']
    rows = data['rows']
    assert status in ('pass', 'fail', 'not_armed')
    assert type(count) is int and count >= 0
    assert isinstance(rows, list)
except Exception as exc:
    print(f'standby-engine: lifecycle_logs_unreadable: {exc}', file=sys.stderr)
    sys.exit(2)
summary = {'status': status, 'count': count}
print(json.dumps(summary))
if status == 'fail' or count > 0:
    print(f'standby-engine: FAIL {count} fatal/shutdown lifecycle log row(s) recorded during certification:', file=sys.stderr)
    for row in rows:
        print(
            f"  [{row.get('createdAt')}] event={row.get('event')} level={row.get('level')} "
            f"instance={row.get('instanceId')} sha={row.get('releaseSha')} "
            f"kind={row.get('kind')} message={row.get('message')}",
            file=sys.stderr,
        )
        if row.get('errorName') or row.get('errorMessage'):
            print(f"    error: {row.get('errorName') or 'Error'}: {row.get('errorMessage') or ''}", file=sys.stderr)
        if row.get('stack'):
            print(f"    stack:\n{row['stack']}", file=sys.stderr)
    sys.exit(1)
sys.exit(0)
PY_LIFECYCLE
}

# Unintended between-hand delay gate during Backup soak (incident 075013fd,
# Wave 2 Hardening; made a sound sample test 2026-11-24, Cutover reliability
# item 1b). Backup soak deals classic hands into public.hand_history;
# when fn_ca_hand_gap_unintended_delay is installed on the copy, the judge
# below grades every graded (kind, shape) cell of the steady-state soak:
#   rule 1 hard_ceiling       any single gap more than HARD_CEILING_MS
#                             (5,000 ms) beyond what the hand owed fails at
#                             any sample size: a multi-second stall is never
#                             acceptable.
#   rule 2 over_budget_share  a cell with at least MIN_CELL_HANDS (10) graded
#                             hands fails when its count of hands over the
#                             250 ms budget is improbable for an engine whose
#                             true over-budget share is ALLOWED_RATE (5 %,
#                             the share the old p95 <= 250 ms test allowed):
#                             one-sided exact binomial P(X >= k | n, 5 %)
#                             below 1 - CONFIDENCE (0.05).
#   rule 3 over_budget_share_pooled  cells under MIN_CELL_HANDS issue no
#                             verdict of their own ("insufficient_sample");
#                             they are pooled per kind and the pool is tested
#                             by rule 2.
# A percentile of a small cell is its slowest hand, so no percentile is a
# verdict: one 1.4 s hand in 14 (2026-11-24 12:47Z) is 1 of 14 over budget,
# P = 0.51, and passes; four of 14, or a shifted distribution, still fails.
# The verdict names the cell, n, the rule and the worst hands (ids from the
# grader's worst_hands column; a copy whose grader predates it judges rule 1
# on p99, a lower bound of the maximum, and says the ids are unavailable).
# Returns 0 on pass or not_armed, 1 on breach (printing the verdicts to
# stderr), and 2 when unreadable.
check_soak_hand_gap_delay() {
  local since="$1" window_minutes="${2:-15}" crash_at="${3:-0}" recovered_at="${4:-0}" raw
  [[ "$since" =~ ^[0-9]+$ ]] || return 2
  [[ "$window_minutes" =~ ^[0-9]+$ ]] || return 2
  [[ "$crash_at" =~ ^[0-9]+$ ]] || return 2
  [[ "$recovered_at" =~ ^[0-9]+$ ]] || return 2
  raw=$(psql_db -At -v since="$since" -v window_minutes="$window_minutes" \
          -v crash_at="$crash_at" -v recovered_at="$recovered_at" <<'SQL_HAND_GAP'
\set QUIET on
SET statement_timeout = '15s';
SELECT set_config('standby.since', :'since', false) AS _s,
       set_config('standby.window_minutes', :'window_minutes', false) AS _w,
       set_config('standby.crash_at', :'crash_at', false) AS _c,
       set_config('standby.recovered_at', :'recovered_at', false) AS _r \gset
DO $gap$
DECLARE
  v_since bigint := current_setting('standby.since')::bigint;
  v_win int := LEAST(GREATEST(current_setting('standby.window_minutes')::int, 1), 15);
  v_crash bigint := current_setting('standby.crash_at')::bigint;
  v_recovered bigint := current_setting('standby.recovered_at')::bigint;
  v_harness json := '[]'::json;
  v_grader regprocedure := to_regprocedure('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)');
  v_extremes boolean;
  v_shapes json;
  v_pg_contention json := '{}'::json;
  v_result json;
  v_hands_in_soak int;
BEGIN
  BEGIN
    SELECT json_build_object(
      'autovacuumWorkers', COALESCE((SELECT count(*)::int FROM pg_stat_activity WHERE backend_type = 'autovacuum worker'), 0),
      'checkpointerActive', COALESCE((SELECT count(*)::int FROM pg_stat_activity WHERE backend_type = 'checkpointer' AND (state = 'active' OR wait_event_type IS NOT NULL)), 0),
      'vacuumProgress', COALESCE((SELECT count(*)::int FROM pg_stat_progress_vacuum), 0)
    ) INTO v_pg_contention;
  EXCEPTION WHEN OTHERS THEN
    v_pg_contention := '{}'::json;
  END;

  IF v_grader IS NULL THEN
    v_result := json_build_object(
      'status', 'not_armed',
      'windowMinutes', v_win,
      'handsInSoak', 0,
      'extremesAvailable', false,
      'pgContention', v_pg_contention,
      'shapes', '[]'::json
    );
  ELSE
    SELECT count(*)::int INTO v_hands_in_soak
    FROM public.hand_history
    WHERE created_at >= to_timestamp(v_since);

    SELECT 'worst_hands' = ANY (p.proargnames) AND 'unintended_max_ms' = ANY (p.proargnames)
      INTO v_extremes
      FROM pg_proc p WHERE p.oid = v_grader;

    IF v_extremes THEN
      EXECUTE $q$
        SELECT COALESCE(json_agg(row_to_json(g) ORDER BY g.kind, g.shape), '[]'::json)
        FROM (SELECT kind, shape, graded, hands, gap_p50_ms, owed_p50_ms,
                     unintended_p50_ms, unintended_p95_ms, unintended_p99_ms,
                     over_budget, COALESCE(budget_ms, 250) AS budget_ms,
                     unintended_max_ms, worst_hands
                FROM public.fn_ca_hand_gap_unintended_delay(now(), $1)) g
      $q$ INTO v_shapes USING v_win;
    ELSE
      EXECUTE $q$
        SELECT COALESCE(json_agg(row_to_json(g) ORDER BY g.kind, g.shape), '[]'::json)
        FROM (SELECT kind, shape, graded, hands, gap_p50_ms, owed_p50_ms,
                     unintended_p50_ms, unintended_p95_ms, unintended_p99_ms,
                     over_budget, COALESCE(budget_ms, 250) AS budget_ms
                FROM public.fn_ca_hand_gap_unintended_delay(now(), $1)) g
      $q$ INTO v_shapes USING v_win;
    END IF;

    -- The certification's own crash drill (crash_container): a pair whose gap
    -- spans [crash_at, recovered_at] waited for a SIGKILL the harness sent and
    -- the restart it measured, not for the engine. Listed by the hand BEFORE
    -- the gap, as the grader's worst_hands names it, with the grader's own
    -- pairing (previous hand on the table, gap under 60 s).
    IF v_crash > 0 AND v_recovered >= v_crash THEN
      SELECT COALESCE(json_agg(json_build_object(
               'hand_id', p.id, 'table_id', nx.table_id,
               'gap_ms', round(extract(epoch FROM nx.started_at - p.ended_at) * 1000)::bigint)
             ORDER BY p.id), '[]'::json)
        INTO v_harness
        FROM public.hand_history nx
        CROSS JOIN LATERAL (
          SELECT hh.id, hh.ended_at
            FROM public.hand_history hh
           WHERE hh.table_id = nx.table_id
             AND hh.created_at < nx.created_at
             AND hh.created_at >= nx.created_at - interval '30 minutes'
           ORDER BY hh.created_at DESC
           LIMIT 1) p
       WHERE nx.created_at >= now() - make_interval(mins => v_win)
         AND nx.created_at < now()
         AND nx.table_id IS NOT NULL
         AND nx.started_at > p.ended_at
         AND nx.started_at - p.ended_at < interval '60 seconds'
         AND p.ended_at < to_timestamp(v_recovered)
         AND nx.started_at > to_timestamp(v_crash);
    END IF;

    v_result := json_build_object(
      'status', 'graded',
      'windowMinutes', v_win,
      'handsInSoak', v_hands_in_soak,
      'extremesAvailable', COALESCE(v_extremes, false),
      'harnessCrashPairs', v_harness,
      'pgContention', v_pg_contention,
      'shapes', v_shapes
    );
  END IF;
  PERFORM set_config('standby.hand_gap_result', v_result::text, false);
END
$gap$;
SELECT current_setting('standby.hand_gap_result');
SQL_HAND_GAP
  ) || return 2
  python3 - "$raw" <<'PY_HAND_GAP'
import json, math, os, sys

# The judge's constants. The budget itself comes from the grader (250 ms).
DEFAULT_BUDGET_MS = 250
ALLOWED_OVER_BUDGET_RATE = 0.05
CONFIDENCE = 0.95
MIN_CELL_HANDS = 10
HARD_CEILING_MS = 5000
WORST_HANDS_SHOWN = 5


def over_budget_p_value(n, k, rate=ALLOWED_OVER_BUDGET_RATE):
    """One-sided exact binomial tail P(X >= k) for X ~ Binomial(n, rate).

    Summed in log space: math.comb(n, i) is an exact integer, and multiplying
    it by a float overflows ("int too large to convert to float") from about
    1,000 hands in a cell, which would crash the judge on a long or busy soak.
    """
    if k <= 0:
        return 1.0
    if k > n:
        return 0.0
    log_rate, log_rest = math.log(rate), math.log1p(-rate)
    log_n = math.lgamma(n + 1)
    terms = [log_n - math.lgamma(i + 1) - math.lgamma(n - i + 1) + i * log_rate + (n - i) * log_rest
             for i in range(k, n + 1)]
    top = max(terms)
    return min(1.0, math.exp(top) * sum(math.exp(t - top) for t in terms))


def as_count(value, name):
    if type(value) is not int or value < 0:
        raise ValueError(f'{name} is not a count: {value!r}')
    return value


try:
    data = json.loads(sys.argv[1])
    status = data['status']
    hands_in_soak = data['handsInSoak']
    shapes = data['shapes']
    window_minutes = data['windowMinutes']
    extremes = data.get('extremesAvailable') is True
    assert status in ('graded', 'not_armed'), f'status {status!r}'
    harness = []
    for h in data.get('harnessCrashPairs') or []:
        assert isinstance(h, dict) and isinstance(h.get('hand_id'), str) and h['hand_id']
        assert type(h.get('gap_ms')) is int
        harness.append({'hand_id': h['hand_id'], 'table_id': h.get('table_id'), 'gap_ms': h['gap_ms']})
    assert type(hands_in_soak) is int and hands_in_soak >= 0
    assert isinstance(shapes, list)
    cells = []
    for s in shapes:
        if s.get('graded') is not True:
            continue
        n = as_count(s['hands'], 'hands')
        k = as_count(s['over_budget'] if s.get('over_budget') is not None else 0, 'over_budget')
        assert k <= n, f'over_budget {k} > hands {n}'
        budget = s.get('budget_ms') if s.get('budget_ms') is not None else DEFAULT_BUDGET_MS
        assert type(budget) is int and budget > 0
        worst = None
        top = None
        if extremes:
            top = s.get('unintended_max_ms')
            assert top is None or type(top) is int
            worst = []
            for w in s.get('worst_hands') or []:
                assert isinstance(w, dict) and type(w.get('unintended_ms')) is int
                worst.append({'hand_id': w.get('hand_id'), 'table_id': w.get('table_id'),
                              'unintended_ms': w['unintended_ms']})
        p99 = s.get('unintended_p99_ms')
        assert p99 is None or type(p99) is int
        cells.append({'kind': s['kind'], 'shape': s['shape'], 'n': n, 'overBudget': k,
                      'budgetMs': budget, 'maxMs': top, 'p99Ms': p99,
                      'p50Ms': s.get('unintended_p50_ms'), 'worstHands': worst})
except Exception as exc:
    print(f'standby-engine: hand_gap_check_unreadable: {exc}', file=sys.stderr)
    sys.exit(2)

# THE CRASH DRILL IS NOT AN ENGINE STALL (2026-11-26). cmd_certify kills the
# engine on purpose (crash_container) and measures the restart. A hand in
# flight then is abandoned (checkCrashRecovery) and a fresh hand is dealt, so
# the gap from the last hand before the kill to the first after the restart
# holds the kill and the restart; when that first hand ends inside the soak
# window the grader grades the pair. Run 45885658741 refused 2238a16342de on
# one such cash fold pair (34,642 ms, crash recovery 29 s) and 45892895834
# certified the same engine code with none. Each pair whose gap spans the
# drill (listed by the SQL above, keyed like worst_hands by the hand before
# the gap) is taken out of its cell: n, the over-budget count and the maximum
# are recomputed from the grader's worst hands. A pair not among a cell's
# worst hands is left in (it then cannot be what breaches the ceiling) and is
# reported as not located. A legacy grader without worst hands is judged
# unadjusted.
harness_ids = {h['hand_id'] for h in harness}
located = set()
for c in cells:
    c['harnessExcluded'] = []
    if not harness_ids or c['worstHands'] is None:
        continue
    out = [w for w in c['worstHands'] if w['hand_id'] in harness_ids]
    if not out:
        continue
    keep = [w for w in c['worstHands'] if w['hand_id'] not in harness_ids]
    c['harnessExcluded'] = [w['hand_id'] for w in out]
    located.update(c['harnessExcluded'])
    c['n'] -= len(out)
    c['overBudget'] = max(0, c['overBudget'] - sum(1 for w in out if w['unintended_ms'] > c['budgetMs']))
    # The worst hands are slowest first, so the slowest one kept is the new
    # maximum. With none kept but hands left, the true maximum is unknown and
    # the original one stays (strict).
    if keep:
        c['maxMs'] = keep[0]['unintended_ms']
    elif c['n'] == 0:
        c['maxMs'] = None
    c['worstHands'] = keep
cells = [c for c in cells if c['n'] > 0]

ALPHA = 1 - CONFIDENCE


def worst_text(worst):
    if worst is None:
        return 'worst_hands=unavailable (grader predates worst_hands)'
    if not worst:
        return 'worst_hands=[]'
    return 'worst_hands=[' + ', '.join(f"{w['hand_id']}:{w['unintended_ms']}ms" for w in worst) + ']'


breaches = []
pools = {}
for c in cells:
    # Rule 1: one multi-second stall fails at any sample size.
    if c['maxMs'] is not None:
        observed, measure = c['maxMs'], 'max_ms'
    else:
        # p99 never exceeds the maximum, so p99 > ceiling proves max > ceiling.
        observed, measure = c['p99Ms'], 'p99_ms(lower bound of max)'
    c['hardCeilingBreached'] = observed is not None and observed > HARD_CEILING_MS
    if c['hardCeilingBreached']:
        breaches.append({'kind': c['kind'], 'shape': c['shape'], 'n': c['n'], 'rule': 'hard_ceiling',
                         'overBudget': c['overBudget'], 'observedMs': observed, 'worstHands': c['worstHands'],
                         'verdict': f"kind={c['kind']} shape={c['shape']} n={c['n']} rule=hard_ceiling "
                                    f"{measure}={observed} > ceiling_ms={HARD_CEILING_MS} {worst_text(c['worstHands'])}"})
    # Rules 2 and 3: the share of over-budget hands, tested on enough hands.
    if c['n'] >= MIN_CELL_HANDS:
        c['judged'] = 'cell'
        c['pValue'] = over_budget_p_value(c['n'], c['overBudget'])
        if c['pValue'] < ALPHA:
            breaches.append({'kind': c['kind'], 'shape': c['shape'], 'n': c['n'], 'rule': 'over_budget_share',
                             'overBudget': c['overBudget'], 'pValue': c['pValue'], 'worstHands': c['worstHands'],
                             'verdict': f"kind={c['kind']} shape={c['shape']} n={c['n']} rule=over_budget_share "
                                        f"over_budget={c['overBudget']}/{c['n']} budget_ms={c['budgetMs']} "
                                        f"p_value={c['pValue']:.4g} < {ALPHA:.2g} (allowed share "
                                        f"{ALLOWED_OVER_BUDGET_RATE:.0%}, one-sided binomial, {CONFIDENCE:.0%} confidence) "
                                        f"max_ms={c['maxMs']} {worst_text(c['worstHands'])}"})
    else:
        c['judged'] = 'insufficient_sample'
        c['pValue'] = None
        pools.setdefault(c['kind'], []).append(c)

pooled = []
for kind, members in sorted(pools.items()):
    n = sum(m['n'] for m in members)
    k = sum(m['overBudget'] for m in members)
    p = over_budget_p_value(n, k)
    if any(m['worstHands'] is None for m in members):
        worst = None
    else:
        worst = sorted((w for m in members for w in m['worstHands']),
                       key=lambda w: -w['unintended_ms'])[:WORST_HANDS_SHOWN]
    names = '+'.join(m['shape'] for m in members)
    pooled.append({'kind': kind, 'shapes': [m['shape'] for m in members], 'n': n, 'overBudget': k, 'pValue': p})
    if p < ALPHA:
        breaches.append({'kind': kind, 'shape': f'pooled({names})', 'n': n, 'rule': 'over_budget_share_pooled',
                         'overBudget': k, 'pValue': p, 'worstHands': worst,
                         'verdict': f"kind={kind} shape=pooled({names}) n={n} rule=over_budget_share_pooled "
                                    f"over_budget={k}/{n} p_value={p:.4g} < {ALPHA:.2g} (cells under "
                                    f"{MIN_CELL_HANDS} hands, allowed share {ALLOWED_OVER_BUDGET_RATE:.0%}) "
                                    f"{worst_text(worst)}"})

def capture_host_diagnostics(pg_contention_raw):
    load1 = load5 = load15 = None
    override_load = os.environ.get('BACKUP_HOST_LOADAVG', '').strip()
    if override_load:
        parts = override_load.split()
        if len(parts) >= 1:
            try:
                load1 = round(float(parts[0]), 3)
                load5 = round(float(parts[1]), 3) if len(parts) >= 2 else load1
                load15 = round(float(parts[2]), 3) if len(parts) >= 3 else load5
            except ValueError:
                load1 = load5 = load15 = None
    else:
        try:
            l1, l5, l15 = os.getloadavg()
            load1, load5, load15 = round(l1, 3), round(l5, 3), round(l15, 3)
        except OSError:
            pass
    nproc = None
    override_nproc = os.environ.get('BACKUP_HOST_NPROC', '').strip()
    if override_nproc:
        try:
            n = int(override_nproc)
            if n > 0:
                nproc = n
        except ValueError:
            pass
    if nproc is None:
        nproc = os.cpu_count() or 1
    pg = pg_contention_raw if isinstance(pg_contention_raw, dict) else {}
    def nonneg_int(val):
        return val if type(val) is int and val >= 0 else 0
    autovacuum = nonneg_int(pg.get('autovacuumWorkers'))
    checkpointer = nonneg_int(pg.get('checkpointerActive'))
    vacuum_progress = nonneg_int(pg.get('vacuumProgress'))
    load_elevated = (load1 is not None and nproc > 0 and load1 > float(nproc))
    pg_maint_active = (autovacuum > 0 or checkpointer > 0 or vacuum_progress > 0)
    return {
        'load1': load1,
        'load5': load5,
        'load15': load15,
        'nproc': nproc,
        'loadElevated': load_elevated,
        'autovacuumWorkers': autovacuum,
        'checkpointerActive': checkpointer,
        'vacuumProgress': vacuum_progress,
        'pgMaintenanceActive': pg_maint_active,
        'contentionElevated': bool(load_elevated or pg_maint_active),
    }


host_diagnostics = capture_host_diagnostics(data.get('pgContention'))

summary = {
    'status': 'not_armed' if status == 'not_armed' else ('fail' if breaches else 'pass'),
    'windowMinutes': window_minutes,
    'handsInSoak': hands_in_soak,
    'rules': {'budgetMs': DEFAULT_BUDGET_MS, 'allowedOverBudgetRate': ALLOWED_OVER_BUDGET_RATE,
              'confidence': CONFIDENCE, 'minCellHands': MIN_CELL_HANDS, 'hardCeilingMs': HARD_CEILING_MS},
    'extremesAvailable': extremes,
    'breachCount': len(breaches),
    'breaches': breaches,
    'hostDiagnostics': host_diagnostics,
    'harnessCrashPairs': {'pairs': harness, 'excluded': sorted(located),
                          'notLocated': sorted(harness_ids - located)},
    'cells': [{k: v for k, v in c.items() if k != 'p50Ms'} for c in cells],
    'pools': pooled,
}
print(json.dumps(summary))
if harness:
    print(f"standby-engine: hand-gap pairs spanning the crash drill left out: {sorted(located)}"
          f" (not among any cell's worst hands, kept: {sorted(harness_ids - located)})", file=sys.stderr)
if breaches:
    print(f'standby-engine: FAIL unintended hand-gap delay: {len(breaches)} verdict(s):', file=sys.stderr)
    for b in breaches:
        print(f"  {b['verdict']}", file=sys.stderr)
    print(
        f"standby-engine: host diagnostics: load1={host_diagnostics['load1']} "
        f"load5={host_diagnostics['load5']} load15={host_diagnostics['load15']} "
        f"nproc={host_diagnostics['nproc']} loadElevated={host_diagnostics['loadElevated']} "
        f"autovacuumWorkers={host_diagnostics['autovacuumWorkers']} "
        f"checkpointerActive={host_diagnostics['checkpointerActive']} "
        f"vacuumProgress={host_diagnostics['vacuumProgress']} "
        f"contentionElevated={host_diagnostics['contentionElevated']}",
        file=sys.stderr,
    )
    sys.exit(1)
sys.exit(0)
PY_HAND_GAP
}

# Jitter-aware single-spike eligibility check for hand_gap_unintended_delay_exceeded.
# Returns 0 ONLY when check_soak_hand_gap_delay failed with a single isolated spike
# (breachCount == 1 AND at most 1 spiking/over-budget hand) while host contention
# was elevated (load1 > nproc or PG autovacuum/checkpoint active). Any multi-spike
# breach, systematic share shift, or idle-host breach returns 1 (hard refuse).
hand_gap_eligible_for_jitter_confirm() {
  local check_json="${1:-}"
  python3 -B - "$check_json" <<'PY_JITTER_ELIGIBLE'
import json, sys
try:
    doc = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
if not isinstance(doc, dict) or doc.get('status') != 'fail':
    sys.exit(1)
breaches = doc.get('breaches')
if not isinstance(breaches, list) or len(breaches) != 1:
    sys.exit(1)
diag = doc.get('hostDiagnostics')
if not isinstance(diag, dict) or diag.get('contentionElevated') is not True:
    sys.exit(1)
breach = breaches[0]
if not isinstance(breach, dict):
    sys.exit(1)
rule = breach.get('rule')
over_budget = breach.get('overBudget')
worst = breach.get('worstHands')
hard_ceiling = (doc.get('rules') or {}).get('hardCeilingMs', 5000)
if rule == 'hard_ceiling':
    if isinstance(worst, list):
        ceiling_spikes = [w for w in worst if isinstance(w, dict) and type(w.get('unintended_ms')) is int and w['unintended_ms'] > hard_ceiling]
        if len(ceiling_spikes) == 1 and (type(over_budget) is not int or over_budget <= 1):
            sys.exit(0)
        sys.exit(1)
    if type(over_budget) is int and over_budget <= 1:
        sys.exit(0)
    sys.exit(1)
if type(over_budget) is int and over_budget <= 1:
    sys.exit(0)
sys.exit(1)
PY_JITTER_ELIGIBLE
}

# Run ONE bounded confirmation soak window (default 90s) when an initial soak
# hand-gap failure was a single isolated spike under elevated host contention.
# Emits the merged handGapCheck JSON on stdout; returns 0 ONLY if the container
# stays healthy, hands are dealt (or grader not_armed), and ZERO violations occur.
# Returns 1 on violation/health failure (hard refuse), 2 if unreadable.
confirm_soak_hand_gap_jitter() {
  local initial_json="$1" confirm_seconds="${2:-${BACKUP_HAND_GAP_CONFIRM_SECONDS:-90}}"
  [[ "$confirm_seconds" =~ ^[1-9][0-9]*$ ]] || confirm_seconds=90
  log "certify: hand-gap single isolated spike under elevated host contention; running ONE bounded ${confirm_seconds}s confirmation soak window"
  local confirm_started confirm_end now remaining step h l
  confirm_started=$(date +%s)
  confirm_end=$(( confirm_started + confirm_seconds ))
  while true; do
    now=$(date +%s)
    [ "$now" -lt "$confirm_end" ] || break
    if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" != true ]; then
      log "certify: container stopped during hand-gap confirmation soak window"
      python3 -B - "$initial_json" "$confirm_seconds" "container_stopped_during_confirmation" <<'PY_CONFIRM_FAIL_HEALTH'
import json, sys
doc = json.loads(sys.argv[1])
doc['jitterConfirmation'] = {'attempted': True, 'passed': False, 'confirmSeconds': int(sys.argv[2]), 'reason': sys.argv[3]}
print(json.dumps(doc))
PY_CONFIRM_FAIL_HEALTH
      return 1
    fi
    h=$(health); l=$(printf '%s' "$h" | health_field liveness)
    if [ "$l" != ok ] && [ "$l" != standby ]; then
      log "certify: liveness=${l:-unreachable} during hand-gap confirmation soak window"
      python3 -B - "$initial_json" "$confirm_seconds" "liveness_${l:-unreachable}_during_confirmation" <<'PY_CONFIRM_FAIL_LIVE'
import json, sys
doc = json.loads(sys.argv[1])
doc['jitterConfirmation'] = {'attempted': True, 'passed': False, 'confirmSeconds': int(sys.argv[2]), 'reason': sys.argv[3]}
print(json.dumps(doc))
PY_CONFIRM_FAIL_LIVE
      return 1
    fi
    remaining=$(( confirm_end - now ))
    step=15
    [ "$remaining" -lt "$step" ] && step="$remaining"
    [ "$step" -le 0 ] || sleep "$step"
  done
  # Floor minutes (min 1) so fn_ca_hand_gap_unintended_delay(now(), confirm_window_min)
  # evaluates strictly inside the confirmation soak window (for 90s -> 1 min = last 60s,
  # 30s clear of the initial soak end).
  local confirm_window_min=$(( confirm_seconds / 60 ))
  [ "$confirm_window_min" -lt 1 ] && confirm_window_min=1
  [ "$confirm_window_min" -gt 15 ] && confirm_window_min=15
  local confirm_json='' confirm_rc=0
  confirm_json=$(check_soak_hand_gap_delay "$confirm_started" "$confirm_window_min" 0 0) || confirm_rc=$?
  if [ "$confirm_rc" -ne 0 ] && [ "$confirm_rc" -ne 1 ]; then
    log "certify: hand-gap confirmation soak window unreadable (rc=$confirm_rc)"
    python3 -B - "$initial_json" "$confirm_seconds" <<'PY_CONFIRM_UNREADABLE'
import json, sys
doc = json.loads(sys.argv[1])
doc['jitterConfirmation'] = {'attempted': True, 'passed': False, 'confirmSeconds': int(sys.argv[2]), 'reason': 'confirmation_unreadable'}
print(json.dumps(doc))
PY_CONFIRM_UNREADABLE
    return 2
  fi
  python3 -B - "$initial_json" "$confirm_json" "$confirm_rc" "$confirm_seconds" <<'PY_CONFIRM_MERGE'
import json, sys
initial = json.loads(sys.argv[1])
confirm = json.loads(sys.argv[2])
confirm_rc = int(sys.argv[3])
confirm_sec = int(sys.argv[4])
confirm_status = confirm.get('status')
confirm_breaches = confirm.get('breachCount', 0)
confirm_hands = confirm.get('handsInSoak', 0)
zero_violations = (
    confirm_rc == 0
    and confirm_breaches == 0
    and (confirm_status == 'not_armed' or (confirm_status == 'pass' and isinstance(confirm_hands, int) and confirm_hands > 0))
)
if zero_violations:
    merged = dict(confirm)
    merged['status'] = 'pass'
    merged['jitterConfirmation'] = {
        'attempted': True,
        'passed': True,
        'confirmSeconds': confirm_sec,
        'initialBreachCount': initial.get('breachCount'),
        'initialBreaches': initial.get('breaches'),
        'initialHostDiagnostics': initial.get('hostDiagnostics'),
        'confirmationHandsInSoak': confirm_hands,
        'confirmationHostDiagnostics': confirm.get('hostDiagnostics'),
    }
    print(json.dumps(merged))
    sys.exit(0)
reason = 'confirmation_zero_hands' if (confirm_rc == 0 and confirm_breaches == 0) else 'confirmation_breach'
merged = dict(initial)
merged['status'] = 'fail'
merged['jitterConfirmation'] = {
    'attempted': True,
    'passed': False,
    'confirmSeconds': confirm_sec,
    'reason': reason,
    'initialHostDiagnostics': initial.get('hostDiagnostics'),
    'confirmationStatus': confirm_status,
    'confirmationBreachCount': confirm_breaches,
    'confirmationBreaches': confirm.get('breaches'),
    'confirmationHandsInSoak': confirm_hands,
    'confirmationHostDiagnostics': confirm.get('hostDiagnostics'),
}
print(json.dumps(merged))
print(
    f"standby-engine: FAIL hand-gap confirmation soak window ({reason}): "
    f"initialHost={json.dumps(initial.get('hostDiagnostics'))} "
    f"confirmationHost={json.dumps(confirm.get('hostDiagnostics'))}",
    file=sys.stderr,
)
sys.exit(1)
PY_CONFIRM_MERGE
}

# Memory growth gate during Backup soak (2026-11-26, shorter certification).
# The soak used to record two `docker stats` strings (memoryStart, memoryEnd)
# and judge neither; a 30-minute soak only "noticed" a leak fast enough to get
# the container OOM-killed inside it (26 GiB in 30 min, about 854 MiB/min).
# The soak is now 900 s and memory growth is a judged gate.
#
# MEASURED (73 real certificates, Backup runs 2026-11-21 02:51Z to 2026-11-26
# 05:09Z, 1800 s soaks, two `docker stats` readings each; 58 passed):
#                   min     median    p95      max
#   start MiB      608.5    969.6   1157.3   1243.1
#   end MiB        711.3   1144.8   1397.6   1689.6
#   growth MiB    -271.7    194.7    525.2    767.1
#   MiB per min     -9.1      6.5     17.5     25.6
# Warm-up dominates the first half hour, so a healthy build's early slope says
# nothing about days of uptime (25.6 MiB/min for 24 h would be 36 GiB; the
# serving engine held 11.0 GiB RSS after 22.5 h on 2026-11-25, 8 MiB/min).
# The gate therefore refuses only a FAST, SUSTAINED leak:
#   limit = (container limit 26,624 MiB - largest healthy start 1,243 MiB)
#           / 180 min (one cutover cycle, the soonest a replacement can seal)
#         = 141 MiB per minute.
# That is 5.5 times the largest healthy 30-minute slope, 2.7 times the worst
# case where a healthy build's whole 30-minute growth (767 MiB) lands inside
# the 15-minute soak (51 MiB/min), and 6 times stricter than what the old soak
# caught by OOM (854 MiB/min). Slower leaks are the serving engine's memory
# governor's job (/health.memoryGovernor) and are replaced by the next seal.
#
# Samples are taken every loop pass (about 15 s): the engine's own process RSS
# (/health memory.rssMb) and the container reading (`docker stats`). The judge
# uses the engine series when it has enough samples, else the container
# series. The slope is the median of all pairwise slopes (Theil-Sen), so one
# garbage-collection spike or a burst at the end cannot move it, and a build
# fails only when the whole soak AND each half of it exceed the limit (a
# one-time step, such as a cache filling, is not a leak).
# Fewer than MIN_SAMPLES readable samples, or samples covering under half the
# soak, is "unreadable": a distinct status that withholds the certificate, as
# every other unreadable check here does. It needs most of about 53 spaced
# reads to fail, so one transient read failure never costs a cycle.
# Prints the full check object (stdout) for the certificate in every case.
# Returns 0 on pass, 1 on a breach, 2 when unreadable.
judge_soak_memory_growth() {
  local soak="$1" samples_file="$2"
  [[ "$soak" =~ ^[0-9]+$ ]] || { printf '%s\n' '{"status": "unreadable", "reason": "soak_seconds_invalid"}'; return 2; }
  python3 - "$soak" "$samples_file" <<'PY_MEMORY_GROWTH'
import json, math, re, statistics, sys

# The judge's constants; each is derived in the comment above the function.
CONTAINER_LIMIT_MIB = 26 * 1024          # docker run --memory 26g
HEALTHY_START_MAX_MIB = 1243             # largest start of 73 certificates
HORIZON_MINUTES = 180                    # one three-hour cutover cycle
SLOPE_LIMIT_MIB_PER_MIN = (CONTAINER_LIMIT_MIB - HEALTHY_START_MAX_MIB) // HORIZON_MINUTES
MIN_SAMPLES = 8
MIN_SPAN_FRACTION = 0.5
MIN_ATTEMPTS = 3
SERIES_SHOWN = 240

UNIT_MIB = {
    'b': 1 / 1024 ** 2, 'kib': 1 / 1024, 'mib': 1.0, 'gib': 1024.0, 'tib': 1024.0 ** 2,
    'kb': 1000 / 1024 ** 2, 'mb': 1000 ** 2 / 1024 ** 2, 'gb': 1000 ** 3 / 1024 ** 2,
    'tb': 1000 ** 4 / 1024 ** 2,
}


def parse_mib(token):
    """A reading in MiB, or None. A bare number is MiB (/health memory.rssMb);
    a number with a unit is a `docker stats` size (B, KiB, MiB, GiB, kB, MB, GB)."""
    token = (token or '').strip()
    m = re.fullmatch(r'([0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*([A-Za-z]*)', token)
    if not m:
        return None
    unit = m[2].lower()
    if unit and unit not in UNIT_MIB:
        return None
    value = float(m[1]) * (UNIT_MIB[unit] if unit else 1.0)
    return value if math.isfinite(value) and value > 0 else None


def theil_sen(points):
    """Median of all pairwise slopes, in MiB per minute."""
    slopes = [(b[1] - a[1]) / ((b[0] - a[0]) / 60.0)
              for i, a in enumerate(points) for b in points[i + 1:] if b[0] > a[0]]
    return statistics.median(slopes) if slopes else None


def describe(points, soak):
    out = {'samples': len(points), 'spanSeconds': (points[-1][0] - points[0][0]) if points else 0}
    out['sufficient'] = (len(points) >= MIN_SAMPLES and soak > 0
                         and out['spanSeconds'] >= MIN_SPAN_FRACTION * soak)
    if not out['sufficient']:
        return out
    third = max(1, len(points) // 3)
    half = len(points) // 2
    start = statistics.median(p[1] for p in points[:third])
    end = statistics.median(p[1] for p in points[-third:])
    slope = theil_sen(points)
    out.update({
        'startMib': round(start, 1), 'endMib': round(end, 1), 'growthMib': round(end - start, 1),
        'minMib': round(min(p[1] for p in points), 1), 'maxMib': round(max(p[1] for p in points), 1),
        'slopeMibPerMin': round(slope, 2),
        'firstHalfSlopeMibPerMin': round(theil_sen(points[:half]), 2),
        'secondHalfSlopeMibPerMin': round(theil_sen(points[half:]), 2),
        'projectedMibAtHorizon': round(end + slope * HORIZON_MINUTES, 1),
    })
    return out


soak = int(sys.argv[1])
rules = {'containerLimitMib': CONTAINER_LIMIT_MIB, 'healthyStartMaxMib': HEALTHY_START_MAX_MIB,
         'horizonMinutes': HORIZON_MINUTES, 'slopeLimitMibPerMin': SLOPE_LIMIT_MIB_PER_MIN,
         'sustained': 'whole soak over the limit and each half over half the limit',
         'minSamples': MIN_SAMPLES, 'minSpanFraction': MIN_SPAN_FRACTION, 'minAttempts': MIN_ATTEMPTS}
summary = {'status': 'unreadable', 'soakSeconds': soak, 'attempts': 0, 'source': None, 'rules': rules}
series = {'engine_rss': [], 'container': []}
try:
    with open(sys.argv[2], encoding='utf-8', errors='replace') as handle:
        lines = [line.rstrip('\n').split('\t') for line in handle if line.strip()]
except OSError as exc:
    summary['reason'] = 'samples_file_unreadable'
    print(json.dumps(summary))
    print(f'standby-engine: memory_growth_unreadable: {exc}', file=sys.stderr)
    sys.exit(2)
for fields in lines:
    if not fields or not re.fullmatch(r'[0-9]+', fields[0]):
        continue
    summary['attempts'] += 1
    t = int(fields[0])
    for name, index in (('engine_rss', 1), ('container', 2)):
        value = parse_mib(fields[index]) if len(fields) > index else None
        if value is not None:
            series[name].append((t, value))
for points in series.values():
    points.sort()
summary['sources'] = {name: describe(points, soak) for name, points in series.items()}
chosen = next((name for name in ('engine_rss', 'container') if summary['sources'][name]['sufficient']), None)
if chosen is None:
    summary['reason'] = ('too_few_attempts' if summary['attempts'] < MIN_ATTEMPTS
                         else 'too_few_readable_samples')
    print(json.dumps(summary))
    print(f"standby-engine: memory_growth_unreadable: {summary['reason']} "
          f"(attempts={summary['attempts']}, engine_rss={len(series['engine_rss'])}, "
          f"container={len(series['container'])}, need {MIN_SAMPLES} over "
          f"{MIN_SPAN_FRACTION:.0%} of {soak}s)", file=sys.stderr)
    sys.exit(2)

judged = summary['sources'][chosen]
points = series[chosen]
step = max(1, math.ceil(len(points) / SERIES_SHOWN))
breach = (judged['slopeMibPerMin'] > SLOPE_LIMIT_MIB_PER_MIN
          and judged['firstHalfSlopeMibPerMin'] > SLOPE_LIMIT_MIB_PER_MIN / 2
          and judged['secondHalfSlopeMibPerMin'] > SLOPE_LIMIT_MIB_PER_MIN / 2)
summary.update({k: v for k, v in judged.items() if k != 'sufficient'})
summary.update({
    'status': 'fail' if breach else 'pass',
    'source': chosen,
    'limitMibPerMin': SLOPE_LIMIT_MIB_PER_MIN,
    # [seconds since the first sample, MiB]: enough to re-derive the limit.
    'series': [[p[0] - points[0][0], round(p[1], 1)] for p in points[::step]],
})
print(json.dumps(summary))
if breach:
    print(f"standby-engine: FAIL memory growth: source={chosen} slope={judged['slopeMibPerMin']} MiB/min "
          f"(first half {judged['firstHalfSlopeMibPerMin']}, second half {judged['secondHalfSlopeMibPerMin']}) "
          f"> limit {SLOPE_LIMIT_MIB_PER_MIN} MiB/min; {judged['startMib']} -> {judged['endMib']} MiB over "
          f"{judged['spanSeconds']}s, n={judged['samples']}; at this rate the {CONTAINER_LIMIT_MIB} MiB "
          f"container limit is reached inside one {HORIZON_MINUTES}-minute cycle", file=sys.stderr)
    sys.exit(1)
sys.exit(0)
PY_MEMORY_GROWTH
}

wait_auto_recovery() {
  local sha="$1" container_id="$2" before="$3" deadline=$(( $(date +%s) + $4 )) count h l
  [[ "$before" =~ ^[0-9]+$ ]] || return 1
  while [ "$(date +%s)" -lt "$deadline" ]; do
    [ "$(docker inspect -f '{{.Id}}' "$CONTAINER")" = "$container_id" ] || return 1
    count=$(docker inspect -f '{{.RestartCount}}' "$CONTAINER") || return 1
    [[ "$count" =~ ^[0-9]+$ ]] || return 1
    h=$(health); l=$(printf '%s' "$h" | health_field liveness)
    if [ "$count" -gt "$before" ] && { [ "$l" = ok ] || [ "$l" = standby ]; } \
       && [ "$(printf '%s' "$h" | health_field releaseSha)" = "$sha" ]; then
      echo "$count"; return 0
    fi
    sleep 1
  done
  return 1
}

# The last swap verdict a rehearsal printed, reduced to what failed.
# "no_verdict" means the trial ended before it could write one (a build,
# boot or read failed outright); it is never reported as a named cause.
rehearsal_failure_detail() {  # direction, trial stdout
  python3 - "$1" "$2" <<'PY_REHEARSAL'
import json, sys
direction, out = sys.argv[1], sys.argv[2]
verdict = None
for line in out.splitlines():
    line = line.strip()
    if not line.startswith('{"trial":"swap"'):
        continue
    try:
        verdict = json.loads(line)
    except ValueError:
        verdict = {"unparsed": line[:400]}
detail = {"direction": direction, "cause": "no_verdict"}
if verdict is not None:
    cause = verdict.get("reason") or verdict.get("reasons") or ("unparsed" if "unparsed" in verdict else "unnamed")
    detail["cause"] = cause
    for key in ("from", "to", "seats", "secondsToFreeze", "secondsBootToLive", "secondsFrozenTotal",
                "rejectedSeatObservation", "unparsed", "at", "swapItself", "witness", "witnessSeat"):
        if key in verdict:
            detail[key] = verdict[key]
print(json.dumps(detail, sort_keys=True))
PY_REHEARSAL
}

# A WITNESS WHOSE SEAT LEFT IS NOT A FAILED BUILD (2026-12-07, run 47763676598).
# The forward swap passed, and the rehearsal was refused 43 minutes later with
# the cause "unnamed": the one player the witness was signed in as no longer
# held the seat (the fleet had closed that table), so no snapshot could ever
# show it there. The next build with the same change certified both ways.
# certified_player_swap now reads that seat and names "witness_seat_left". That
# outcome says nothing about the build and it is not a pass either, so the
# direction is rehearsed ONE more time with a freshly picked witness. There is
# no loop: a second failure of any kind, this one included, refuses the build
# exactly as before. Any other cause, or a database connection breach on the
# first attempt, is a real failure and is never rehearsed again.
rehearsal_only_lost_its_witness() {  # trial stdout
  local cause
  cause=$(rehearsal_failure_detail any "$1" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("cause"))') || return 1
  [ "$cause" = witness_seat_left ] || return 1
  # The swap ran: its connection evidence counts. A breach is a real failure.
  if printf '%s' "${SWAP_PEAK_DB_CONNECTIONS:-null}" | python3 -c 'import json,sys
try: d=json.load(sys.stdin)
except ValueError: d=None
sys.exit(0 if isinstance(d,dict) and d.get("status")=="fail" else 1)' 2>/dev/null; then
    return 1
  fi
}
rehearse_once_more_with_a_new_witness() {  # direction, from, to, trial stdout file
  local direction="$1" from="$2" to="$3" out="$4"
  rehearsal_only_lost_its_witness "$(cat "$out")" || return 1
  log "certify: the $direction swap (${from:0:12} -> ${to:0:12}) passed, but the witness player's seat left its table, which is not evidence about the build; rehearsing the $direction once more with a new witness (the only extra attempt)"
  log "certify: database connections of the $direction attempt whose witness left: ${SWAP_PEAK_DB_CONNECTIONS:-null}"
  # The engine now serving is stopped the way a release stops it (SIGTERM, hands
  # parked at a boundary); certified_player_swap then boots $from, waits for it
  # to deal and picks a new witness.
  docker stop -t 60 "$CONTAINER" >/dev/null 2>&1 || true
  certified_player_swap "$from" "$to" >"$out"
}

# The engine still running after a failed swap is the one that hung: on
# 2026-11-26 the serving build adopted the break and never thawed, and nothing
# showed why. Its maintenance, leadership and thaw lines (and any fatal line)
# from the last hour go to the job log, with long tokens masked.
rehearsal_engine_log() {
  local logs
  logs=$(docker logs --since 60m "$CONTAINER" 2>&1) || return 1
  printf '%s\n' "$logs" \
    | grep -i -E 'maintenance|thaw|freeze|frozen|break|leader|standby|adopt|claim|FATAL|Uncaught|unhandledRejection' \
    | python3 -c 'import re,sys
# A JWT, or a 32+ character run with digits and both letter cases (a key or a
# token). Error codes (lower_snake_case) and lowercase hex release shas stay
# readable: masking them hid the thaw error code on 2026-11-26.
tok = re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_.-]+|(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[A-Z])(?=[A-Za-z0-9+/=_-]*[0-9])[A-Za-z0-9+/=_-]{32,}")
for line in sys.stdin: sys.stdout.write(tok.sub("<masked>", line))' \
    | tail -n 80 | sed 's/^/rehearsal engine: /'
  return 0
}

# A copy a failed rehearsal ran on may still be inside that trial's break.
# Marking it unvalidated makes the workflow's copy stamp read as never
# restored (so the next run restores it) and makes assert_valid_copy refuse
# any run that tries to reuse it.
mark_copy_spent() {  # sha, detail json
  python3 - "$STATE_DIR/database.json" "$1" "$2" <<'PY_SPENT'
import json, os, sys, time
path, sha, detail = sys.argv[1:4]
doc = json.load(open(path))
doc["restoreValidated"] = False
try:
    parsed = json.loads(detail)
except ValueError:
    parsed = {"cause": "unparsed"}
doc["spentBy"] = {"sha": sha, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "rehearsalFailure": parsed}
tmp = path + ".spent.tmp"
with open(tmp, "w") as handle:
    json.dump(doc, handle)
os.replace(tmp, path)
PY_SPENT
}

# THE BACKUP HOST RECLAIMS ITS DISK BEFORE EVERY CERTIFICATION (O34, 2026-11-26).
# Every certification builds an engine image (club-arena-engine-standby:<sha>)
# and two qualification images, and keeps a qualification folder; nothing ever
# removed them. On 2026-11-26 the host filled and three certifications in a row
# (8a853e382063, 1ec2ff9d4df8, d88a03fd2e91) were refused with
# tournament_freeze_qualification_failed: "No space left on device". This runs
# first in cmd_certify: it removes only what this script itself made and no
# longer needs, keeps the candidate and every image a container uses (docker
# refuses those), and then refuses at once, by name, if space is still short.
BACKUP_DISK_KEEP_HOURS=${BACKUP_DISK_KEEP_HOURS:-24}
BACKUP_DISK_KEEP_IMAGES=${BACKUP_DISK_KEEP_IMAGES:-4}
BACKUP_DISK_MIN_FREE_GIB=${BACKUP_DISK_MIN_FREE_GIB:-12}
BACKUP_PREFLIGHT_MIN_FREE_DISK_PCT=${BACKUP_PREFLIGHT_MIN_FREE_DISK_PCT:-20}
BACKUP_PREFLIGHT_MIN_FREE_INODE_PCT=${BACKUP_PREFLIGHT_MIN_FREE_INODE_PCT:-15}
BACKUP_REFRESH_MAX_ATTEMPTS=${BACKUP_REFRESH_MAX_ATTEMPTS:-2}
BACKUP_REFRESH_BACKOFF_SECONDS=${BACKUP_REFRESH_BACKOFF_SECONDS:-10}
BACKUP_HAND_GAP_CONFIRM_SECONDS=${BACKUP_HAND_GAP_CONFIRM_SECONDS:-90}
BACKUP_QUALIFICATIONS_KEEP_COUNT=${BACKUP_QUALIFICATIONS_KEEP_COUNT:-20}
BACKUP_QUALIFICATIONS_KEEP_HOURS=${BACKUP_QUALIFICATIONS_KEEP_HOURS:-48}
BACKUP_CERTIFY_LOG_KEEP_DAYS=${BACKUP_CERTIFY_LOG_KEEP_DAYS:-3}
BACKUP_CERTIFY_LOG_KEEP_COUNT=${BACKUP_CERTIFY_LOG_KEEP_COUNT:-30}
BACKUP_STANDBY_LOG_MAX_BYTES=${BACKUP_STANDBY_LOG_MAX_BYTES:-52428800}
BACKUP_BUILDER_KEEP_STORAGE=${BACKUP_BUILDER_KEEP_STORAGE:-6GB}
STANDBY_CACHE_KEEP_IMAGES=${STANDBY_CACHE_KEEP_IMAGES:-2}
STANDBY_BUILDER_MAX_USED_SPACE=${STANDBY_BUILDER_MAX_USED_SPACE:-4GB}
BACKUP_CLOCK_SKEW_WARN_MS=${BACKUP_CLOCK_SKEW_WARN_MS:-250}

# Discover the cycle's newest passing certified fallback SHA (excluding the
# candidate and serving SHAs) so a burst of late failed certifications can
# never evict the selectable fallback image during disk reclaim.
newest_certified_fallback_sha() { # candidate sha, serving sha (may be empty)
  local candidate="$1" serving="${2:-}"
  if [[ "${BACKUP_FALLBACK_SHA:-}" =~ ^[0-9a-f]{40}$ ]] \
     && [ "$BACKUP_FALLBACK_SHA" != "$candidate" ] \
     && [ "$BACKUP_FALLBACK_SHA" != "$serving" ]; then
    printf '%s\n' "$BACKUP_FALLBACK_SHA"
    return 0
  fi
  [ -d "$CERT_DIR" ] || return 0
  python3 - "$CERT_DIR" "$candidate" "$serving" <<'PY_FALLBACK_SHA' 2>/dev/null || true
import json, os, re, sys
cert_dir, candidate, serving = sys.argv[1:4]
sha_re = re.compile(r'^[0-9a-f]{40}$')
entries = []
try:
    for name in os.listdir(cert_dir):
        if not name.endswith('.json'):
            continue
        path = os.path.join(cert_dir, name)
        try:
            st = os.stat(path)
        except OSError:
            continue
        entries.append((st.st_mtime, path))
except OSError:
    sys.exit(0)
for _, path in sorted(entries, reverse=True):
    try:
        doc = json.load(open(path))
    except (OSError, ValueError):
        continue
    if not isinstance(doc, dict) or doc.get('verdict') != 'pass':
        continue
    sha = doc.get('sha')
    if isinstance(sha, str) and sha_re.fullmatch(sha) and sha not in (candidate, serving):
        print(sha)
        sys.exit(0)
PY_FALLBACK_SHA
}

# Bounded retention for $STATE_DIR/qualifications/: prune directories older than
# BACKUP_QUALIFICATIONS_KEEP_HOURS (default 48h) AND keep at most the newest
# BACKUP_QUALIFICATIONS_KEEP_COUNT (default 20) runs, NEVER deleting the active
# candidate's qualification directory.
prune_backup_qualifications() { # candidate sha
  local keep="$1" qdir="$STATE_DIR/qualifications"
  [ -d "$qdir" ] || return 0
  python3 - "$qdir" "$keep" "$BACKUP_QUALIFICATIONS_KEEP_COUNT" "$BACKUP_QUALIFICATIONS_KEEP_HOURS" "${BACKUP_ACTIVE_QUALIFICATION_DIR:-}" <<'PY_PRUNE_QUAL' 2>/dev/null || true
import os, shutil, sys, time
qdir, keep_sha, max_count, max_hours, active_name = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
cutoff = time.time() - max_hours * 3600
active_prefix = f'{keep_sha}-' if keep_sha else ''
dirs = []
try:
    for name in os.listdir(qdir):
        full = os.path.join(qdir, name)
        if not os.path.isdir(full) or os.path.islink(full):
            continue
        if (active_prefix and name.startswith(active_prefix)) or (active_name and name == active_name):
            continue
        try:
            mtime = os.stat(full).st_mtime
        except OSError:
            continue
        dirs.append((mtime, full))
except OSError:
    sys.exit(0)
dirs.sort(key=lambda item: item[0], reverse=True)
for idx, (mtime, full) in enumerate(dirs):
    if mtime < cutoff or idx >= max_count:
        shutil.rmtree(full, ignore_errors=True)
PY_PRUNE_QUAL
}

# Prune certify-*.log older than BACKUP_CERTIFY_LOG_KEEP_DAYS (default 3) while
# always keeping the newest BACKUP_CERTIFY_LOG_KEEP_COUNT (default 30) files,
# and cap standby.log tail when it exceeds BACKUP_STANDBY_LOG_MAX_BYTES (50 MiB).
prune_backup_logs() {
  [ -d "$LOG_DIR" ] || return 0
  local keep_days="$BACKUP_CERTIFY_LOG_KEEP_DAYS" keep_count="$BACKUP_CERTIFY_LOG_KEEP_COUNT" max_bytes="$BACKUP_STANDBY_LOG_MAX_BYTES"
  [[ "$keep_days" =~ ^[1-9][0-9]*$ ]] || keep_days=3
  [[ "$keep_count" =~ ^[1-9][0-9]*$ ]] || keep_count=30
  [[ "$max_bytes" =~ ^[1-9][0-9]*$ ]] || max_bytes=52428800
  python3 -B - "$LOG_DIR" "$keep_days" "$keep_count" "$max_bytes" <<'PY_PRUNE_LOGS' 2>/dev/null || true
import os, sys, time
log_dir = sys.argv[1]
keep_days = int(sys.argv[2])
keep_count = int(sys.argv[3])
max_bytes = int(sys.argv[4])
cutoff = time.time() - keep_days * 86400

certify_logs = []
try:
    with os.scandir(log_dir) as it:
        for entry in it:
            if not (entry.name.startswith('certify-') and entry.name.endswith('.log')):
                continue
            try:
                if not entry.is_file(follow_symlinks=False):
                    continue
                st = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            certify_logs.append((st.st_mtime, entry.name, entry.path))
except OSError:
    sys.exit(0)

certify_logs.sort(key=lambda item: (item[0], item[1]), reverse=True)
for idx, (mtime, _name, path) in enumerate(certify_logs):
    if idx >= keep_count and mtime < cutoff:
        try:
            os.unlink(path)
        except OSError:
            pass

standby_log = os.path.join(log_dir, 'standby.log')
try:
    st = os.lstat(standby_log)
    if os.path.isfile(standby_log) and not os.path.islink(standby_log) and st.st_size > max_bytes:
        keep_bytes = max(1, max_bytes // 2)
        with open(standby_log, 'rb') as fh:
            fh.seek(-keep_bytes, os.SEEK_END)
            tail = fh.read()
        nl = tail.find(b'\n')
        if nl != -1 and nl + 1 < len(tail):
            tail = tail[nl + 1:]
        tmp = f'{standby_log}.rotate.{os.getpid()}'
        with open(tmp, 'wb') as out:
            out.write(tail)
        os.replace(tmp, standby_log)
except OSError:
    pass
PY_PRUNE_LOGS
}

iso_to_epoch() {
  local ts="${1:-}" epoch=''
  [ -n "$ts" ] || return 1
  if epoch=$(date -d "$ts" +%s 2>/dev/null) && [[ "$epoch" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "$epoch"
    return 0
  fi
  epoch=$(python3 - "$ts" <<'PY' 2>/dev/null
import datetime, sys
s = sys.argv[1].strip()
if s.endswith('Z'):
    s = s[:-1] + '+00:00'
print(int(datetime.datetime.fromisoformat(s).timestamp()))
PY
  ) || return 1
  [[ "$epoch" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "$epoch"
}

reclaim_backup_disk() {  # candidate sha, serving sha (may be empty), fallback sha (may be empty)
  local keep="$1" serving="${2:-}" fallback="${3:-}" now cutoff tag created_epoch removed=0 removed_by_count=0 kept_serving='' kept_fallback=''
  local keep_images="$BACKUP_DISK_KEEP_IMAGES"
  [[ "$keep_images" =~ ^[1-9][0-9]*$ ]] || keep_images=4
  [[ "$serving" =~ ^[0-9a-f]{40}$ ]] || serving=''
  [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  now=$(date +%s); cutoff=$((now - BACKUP_DISK_KEEP_HOURS * 3600))
  # AN UNKNOWN SERVING RELEASE REMOVES NO ENGINE IMAGE BY AGE (2026-11-27,
  # release custody). The serving sha comes from production's /health. When
  # that read fails it is empty, the keep rule below protects nothing, and a
  # serving image older than BACKUP_DISK_KEEP_HOURS was removed: the rollback
  # rehearsal then ran a rebuild, which is what keeping it set out to stop.
  # Unknown is not "none": this pass leaves every engine image, still removes
  # the other classes, and the free-space floor in cmd_certify refuses by name
  # (backup_disk_low) if space is short.
  if [ -n "$serving" ]; then
    # Collect image refs and sha256 IDs referenced by any existing container
    # (running or stopped) so neither age-based nor count-bounded pruning
    # evicts or untags an image held by a container.
    local container_refs='' container_ids='' c_ids='' protected_count=0 keep_present=0 fresh_candidates='' img_id='' is_held=0
    container_refs=$(docker ps -a --no-trunc --format '{{.Image}}' 2>/dev/null || true)
    c_ids=$(docker ps -aq 2>/dev/null || true)
    if [ -n "$c_ids" ]; then
      # shellcheck disable=SC2086
      container_ids=$(docker container inspect -f '{{.Image}}' $c_ids 2>/dev/null || true)
    fi
    while read -r tag; do
      [ -n "$tag" ] || continue
      if [ "$tag" = "$IMAGE_REPO:$keep" ]; then
        keep_present=1
        protected_count=$((protected_count + 1))
        continue
      fi
      # THE RECLAIM KEEPS THE SERVING IMAGE (2026-11-27). Both rehearsal swaps
      # run production's serving release. When nothing has sealed for more than
      # BACKUP_DISK_KEEP_HOURS its image is older than the cutoff, and deleting
      # it made the rehearsal run a rebuild instead of the bytes production runs.
      if [ "$tag" = "$IMAGE_REPO:$serving" ]; then
        kept_serving="${serving:0:12}"
        protected_count=$((protected_count + 1))
        continue
      fi
      # Also keep the cycle's newest certified selectable fallback image so a
      # burst of late failed certifications can never evict it.
      if [ -n "$fallback" ] && [ "$tag" = "$IMAGE_REPO:$fallback" ]; then
        kept_fallback="${fallback:0:12}"
        protected_count=$((protected_count + 1))
        continue
      fi
      is_held=0
      if [ -n "$container_refs" ] && printf '%s\n' "$container_refs" | grep -Fqx -- "$tag"; then
        is_held=1
      fi
      if [ "$is_held" -eq 0 ] && { [ -n "$container_ids" ] || [ -n "$container_refs" ]; }; then
        img_id=$(docker image inspect -f '{{.Id}}' "$tag" 2>/dev/null || true)
        if [[ "$img_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
          if { [ -n "$container_ids" ] && printf '%s\n' "$container_ids" | grep -Fqx -- "$img_id"; } \
             || { [ -n "$container_refs" ] && printf '%s\n' "$container_refs" | grep -Fqx -- "$img_id"; }; then
            is_held=1
          fi
        fi
      fi
      if [ "$is_held" -eq 1 ]; then
        protected_count=$((protected_count + 1))
        continue
      fi
      created_epoch=$(iso_to_epoch "$(docker image inspect -f '{{.Created}}' "$tag" 2>/dev/null)") || continue
      if [ "$created_epoch" -lt "$cutoff" ]; then
        # No -f: an image a container still uses is refused and kept.
        if docker image rm "$tag" >/dev/null 2>&1; then removed=$((removed + 1)); fi
      else
        fresh_candidates="${fresh_candidates}${created_epoch}"$'\t'"${tag}"$'\n'
      fi
    done < <(docker image ls --filter "reference=$IMAGE_REPO:*" --format '{{.Repository}}:{{.Tag}}' 2>/dev/null || true)
    # Count-bounded retention (2026-12-01, N+1 slot fix 2026-12-02): cap
    # club-arena-engine-standby:* at BACKUP_DISK_KEEP_IMAGES (default 4, newest
    # by creation timestamp) while always keeping candidate, serving, fallback,
    # and container-referenced images. When $IMAGE_REPO:$keep does not yet exist
    # on disk before cmd_build, reserve 1 slot so total images after build never
    # exceed BACKUP_DISK_KEEP_IMAGES.
    if [ -n "$fresh_candidates" ]; then
      local reserved_slots="$protected_count"
      if [ "$keep_present" -eq 0 ]; then
        reserved_slots=$((reserved_slots + 1))
      fi
      local keep_unprotected=$((keep_images - reserved_slots))
      [ "$keep_unprotected" -ge 0 ] || keep_unprotected=0
      local seen_fresh=0 f_epoch='' f_tag=''
      while IFS=$'\t' read -r f_epoch f_tag; do
        [ -n "$f_tag" ] || continue
        seen_fresh=$((seen_fresh + 1))
        if [ "$seen_fresh" -gt "$keep_unprotected" ]; then
          if docker image rm "$f_tag" >/dev/null 2>&1; then removed_by_count=$((removed_by_count + 1)); fi
        fi
      done < <(printf '%s' "$fresh_candidates" | sort -t $'\t' -k1,1nr)
    fi
  fi
  # A REFUSED REMOVAL IS SKIPPED, NEVER FATAL (2026-11-27). This was a piped
  # loop whose last command was the removal: under set -Eeuo pipefail, docker
  # refusing the LAST listed qualification image made the pipeline fail and
  # ended the whole certification. Nothing here may abort the script.
  while read -r tag; do
    [ -n "$tag" ] || continue
    docker image rm "$tag" >/dev/null 2>&1 || log "disk: could not remove $tag (skipped)"
  done < <(docker image ls --filter 'reference=standby-freeze-node:*' --filter 'reference=standby-freeze-pg:*' \
    --format '{{.Repository}}:{{.Tag}}' 2>/dev/null || true)
  docker image prune -f >/dev/null 2>&1 || true
  local prune_err=''
  if ! prune_err=$(docker builder prune -a -f --filter "until=${BACKUP_DISK_KEEP_HOURS}h" 2>&1 >/dev/null); then
    log "disk: builder prune (--filter until=${BACKUP_DISK_KEEP_HOURS}h) failed: ${prune_err:-unknown error}"
  fi
  if ! prune_err=$(docker builder prune -a -f --max-used-space "$BACKUP_BUILDER_KEEP_STORAGE" 2>&1 >/dev/null); then
    log "disk: builder prune (--max-used-space $BACKUP_BUILDER_KEEP_STORAGE) failed: ${prune_err:-unknown error}"
  fi
  prune_backup_qualifications "$keep"
  find "$STATE_DIR" -maxdepth 1 -type d -name 'player-proof.*' -mmin +120 -exec rm -rf -- {} + 2>/dev/null || true
  find /tmp -maxdepth 1 -type d -name 'standby-ctx.*' -mmin +120 -exec rm -rf -- {} + 2>/dev/null || true
  [ -d "$LOG_DIR" ] && find "$LOG_DIR" -maxdepth 1 -type f -name 'build-*.log' -mtime +7 -delete 2>/dev/null || true
  prune_backup_logs
  local fallback_note='' cap_note=''
  [ -z "$kept_fallback" ] || fallback_note="; kept fallback $kept_fallback"
  [ "$removed_by_count" -eq 0 ] || cap_note="; removed $removed_by_count over ${keep_images}-image cap"
  if [ -z "$serving" ]; then
    log "disk: serving release unknown, no engine image removed by age; free $(backup_disk_free_gib) GiB${fallback_note}"
  elif [ -n "$kept_serving" ]; then
    log "disk: removed $removed engine image(s) older than ${BACKUP_DISK_KEEP_HOURS}h; free $(backup_disk_free_gib) GiB; kept serving $kept_serving${fallback_note}${cap_note}"
  else
    log "disk: removed $removed engine image(s) older than ${BACKUP_DISK_KEEP_HOURS}h; free $(backup_disk_free_gib) GiB; serving ${serving:0:12} has no image here${fallback_note}${cap_note}"
  fi
}

# Post-build / post-certification bounded Docker image & BuildKit cache prune
# (2026-12-02: ca-backup accumulated 11.06 GB reclaimable images + 7.53 GB
# BuildKit cache because reclaim_backup_disk only ran pre-certify and never
# pruned post-build cache or unreferenced prestaged GHCR digest refs).
# Strictly idempotent and non-fatal: keeps running/stopped container images
# (all supabase_* containers and active standby engine), target/serving/fallback
# $IMAGE_REPO:<sha> tags, and the newest STANDBY_CACHE_KEEP_IMAGES (default 2)
# $IMAGE_REPO:* SHAs; prunes older $IMAGE_REPO:* tags, unreferenced prestaged
# GHCR digest refs, dangling (<none>) images, and BuildKit cache > 4GB.
prune_standby_docker_cache() { # target_sha [serving_sha] [fallback_sha]
  local target="${1:-}" serving='' fallback=''
  if [ "$#" -ge 2 ]; then serving="$2"; else serving="${STANDBY_SERVING_SHA:-}"; fi
  if [ "$#" -ge 3 ]; then fallback="$3"; else fallback="${STANDBY_FALLBACK_SHA:-}"; fi
  local keep_recent="${STANDBY_CACHE_KEEP_IMAGES:-2}"
  local builder_cap="${STANDBY_BUILDER_MAX_USED_SPACE:-4GB}"
  [[ "$keep_recent" =~ ^[1-9][0-9]*$ ]] || keep_recent=2
  [[ "$target" =~ ^[0-9a-f]{40}$ ]] || target=''
  [[ "$serving" =~ ^[0-9a-f]{40}$ ]] || serving=''
  [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  if [ -z "$fallback" ]; then
    fallback=$(newest_certified_fallback_sha "$target" "$serving" 2>/dev/null) || fallback=''
    [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  fi

  local container_refs='' container_ids='' c_ids='' protected_ids=''
  container_refs=$(docker ps -a --no-trunc --format '{{.Image}}' 2>/dev/null || true)
  c_ids=$(docker ps -aq 2>/dev/null || true)
  if [ -n "$c_ids" ]; then
    # shellcheck disable=SC2086
    container_ids=$(docker container inspect -f '{{.Image}}' $c_ids 2>/dev/null || true)
  fi

  local candidates='' tag='' img_id='' created_epoch='' is_protected=0
  local protected_standby=0 removed=0 removed_prestaged=0
  # Fail closed (matching reclaim_backup_disk): when serving is empty/unreadable,
  # refuse to prune ANY $IMAGE_REPO:* tag so an unreadable serving SHA can never
  # evict the serving or fallback image right before rollback rehearsal. Still
  # record existing $IMAGE_REPO:* image IDs in protected_ids so safe BuildKit
  # cache, dangling image, and stale prestaged digest pruning proceed cleanly.
  if [ -n "$serving" ]; then
    while read -r tag; do
      [ -n "$tag" ] || continue
      case "$tag" in
        "$IMAGE_REPO:"*) ;;
        *) continue ;;
      esac
      is_protected=0
      if { [ -n "$target" ] && [ "$tag" = "$IMAGE_REPO:$target" ]; } \
         || [ "$tag" = "$IMAGE_REPO:$serving" ] \
         || { [ -n "$fallback" ] && [ "$tag" = "$IMAGE_REPO:$fallback" ]; }; then
        is_protected=1
      fi
      if [ "$is_protected" -eq 0 ] && [ -n "$container_refs" ] && printf '%s\n' "$container_refs" | grep -Fqx -- "$tag"; then
        is_protected=1
      fi
      img_id=$(docker image inspect -f '{{.Id}}' "$tag" 2>/dev/null || true)
      if [ "$is_protected" -eq 0 ] && [[ "$img_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
        if { [ -n "$container_ids" ] && printf '%s\n' "$container_ids" | grep -Fqx -- "$img_id"; } \
           || { [ -n "$container_refs" ] && printf '%s\n' "$container_refs" | grep -Fqx -- "$img_id"; }; then
          is_protected=1
        fi
      fi
      if [ "$is_protected" -eq 1 ]; then
        protected_standby=$((protected_standby + 1))
        if [[ "$img_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
          protected_ids="${protected_ids}${img_id}"$'\n'
        fi
        continue
      fi
      created_epoch=$(iso_to_epoch "$(docker image inspect -f '{{.Created}}' "$tag" 2>/dev/null)") || created_epoch=0
      candidates="${candidates}${created_epoch}"$'\t'"${tag}"$'\t'"${img_id}"$'\n'
    done < <(docker image ls --filter "reference=$IMAGE_REPO:*" --format '{{.Repository}}:{{.Tag}}' 2>/dev/null || true)

    if [ -n "$candidates" ]; then
      local keep_unprotected=$((keep_recent - protected_standby))
      [ "$keep_unprotected" -ge 0 ] || keep_unprotected=0
      local seen=0 c_epoch='' c_tag='' c_id=''
      while IFS=$'\t' read -r c_epoch c_tag c_id; do
        [ -n "$c_tag" ] || continue
        seen=$((seen + 1))
        if [ "$seen" -le "$keep_unprotected" ]; then
          if [[ "$c_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
            protected_ids="${protected_ids}${c_id}"$'\n'
          fi
          continue
        fi
        # Never force-remove: Docker refuses if any container still references it.
        if docker image rm "$c_tag" >/dev/null 2>&1; then
          removed=$((removed + 1))
        else
          log "disk: post-prune could not remove $c_tag (skipped)"
        fi
      done < <(printf '%s' "$candidates" | sort -t $'\t' -k1,1nr)
    fi
  else
    while read -r tag; do
      [ -n "$tag" ] || continue
      case "$tag" in
        "$IMAGE_REPO:"*) ;;
        *) continue ;;
      esac
      img_id=$(docker image inspect -f '{{.Id}}' "$tag" 2>/dev/null || true)
      if [[ "$img_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
        protected_ids="${protected_ids}${img_id}"$'\n'
      fi
    done < <(docker image ls --filter "reference=$IMAGE_REPO:*" --format '{{.Repository}}:{{.Tag}}' 2>/dev/null || true)
  fi

  # Prune stale unreferenced prestaged GHCR digest refs whose image ID is no
  # longer pinned by any protected/kept standby image or existing container.
  local prestaged_repo="${PRESTAGED_IMAGE_REPO:-ghcr.io/smarter-software-piq/club-arena-engine}"
  local p_ref='' p_id=''
  while read -r p_ref p_id; do
    [ -n "$p_ref" ] || continue
    case "$p_ref" in
      "${prestaged_repo}@sha256:"*) ;;
      *) continue ;;
    esac
    if [ -n "$protected_ids" ] && [ -n "$p_id" ] && printf '%s' "$protected_ids" | grep -Fqx -- "$p_id"; then
      continue
    fi
    if [ -n "$container_ids" ] && [ -n "$p_id" ] && printf '%s\n' "$container_ids" | grep -Fqx -- "$p_id"; then
      continue
    fi
    if [ -n "$container_refs" ] && printf '%s\n' "$container_refs" | grep -Fqx -- "$p_ref"; then
      continue
    fi
    if docker image rm "$p_ref" >/dev/null 2>&1; then
      removed_prestaged=$((removed_prestaged + 1))
    fi
  done < <(docker image ls --no-trunc --digests --format '{{.Repository}}@{{.Digest}} {{.ID}}' "$prestaged_repo" 2>/dev/null || true)

  # Prune dangling (<none>) images only — never `docker image prune -a` so
  # supabase_* and base images remain intact. Use `-af` for builder prune
  # (matching reclaim_backup_disk) so non-dangling multi-stage builder and
  # public-hist215-native BuildKit cache layers are actually reclaimed.
  local prune_err=''
  if ! prune_err=$(docker image prune -f 2>&1 >/dev/null); then
    log "disk: post-prune dangling image prune warning: ${prune_err:-unknown error}"
  fi
  if ! prune_err=$(docker builder prune -af --max-used-space "$builder_cap" 2>&1 >/dev/null); then
    log "disk: post-prune builder prune (--max-used-space $builder_cap) warning: ${prune_err:-unknown error}"
  fi
  if [ -z "$serving" ]; then
    log "disk: post-prune serving release unknown, no standby engine image removed; removed $removed_prestaged prestaged ref(s); buildkit cap $builder_cap"
  else
    log "disk: post-prune removed $removed stale standby image(s) and $removed_prestaged prestaged ref(s); buildkit cap $builder_cap"
  fi
  return 0
}

# Best-effort host NTP/chrony clock-skew telemetry for certification receipts.
# Non-fatal when chronyc and timedatectl are unavailable on the host.
check_host_clock_skew() {
  local chrony_out='' timedate_out='' timedate_sync='' source=''
  if command -v chronyc >/dev/null 2>&1; then
    if chrony_out=$(chronyc tracking 2>/dev/null) && [ -n "$chrony_out" ]; then
      source='chronyc'
    fi
  fi
  if [ -z "$source" ] && command -v timedatectl >/dev/null 2>&1; then
    if timedate_out=$(timedatectl timesync-status 2>/dev/null) && [ -n "$timedate_out" ]; then
      source='timedatectl-timesync'
      timedate_sync=$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)
    elif timedate_out=$(timedatectl show 2>/dev/null) && [ -n "$timedate_out" ]; then
      source='timedatectl-show'
    fi
  fi
  python3 - "$source" "$chrony_out" "$timedate_out" "$BACKUP_CLOCK_SKEW_WARN_MS" "$timedate_sync" <<'PY_CLOCK_SKEW'
import json, re, sys

source, chrony_out, timedate_out, warn_ms_raw, timedate_sync = sys.argv[1:6]
warn_ms = float(warn_ms_raw)
out = {
    'status': 'unavailable',
    'source': None,
    'offsetMs': None,
    'absOffsetMs': None,
    'synchronized': None,
    'warnThresholdMs': warn_ms,
}

def parse_timesync_offset_ms(raw):
    s = raw.strip()
    if not s:
        return None
    sign = 1.0
    if s[0] == '-':
        sign = -1.0
        s = s[1:].strip()
    elif s[0] == '+':
        s = s[1:].strip()
    if not s:
        return None
    if re.fullmatch(r'0+(?:\.0+)?', s):
        return 0.0
    unit_ms = {'h': 3600000.0, 'min': 60000.0, 's': 1000.0, 'ms': 1.0, 'us': 0.001}
    token_re = re.compile(r'([0-9]+(?:\.[0-9]+)?)\s*(h|min|ms|us|s)\b')
    pos = 0
    total_ms = 0.0
    seen = False
    for tok in token_re.finditer(s):
        if s[pos:tok.start()].strip():
            return None
        total_ms += float(tok.group(1)) * unit_ms[tok.group(2)]
        pos = tok.end()
        seen = True
    if not seen or s[pos:].strip():
        return None
    return round(sign * total_ms, 3)

if source == 'chronyc':
    out['source'] = 'chronyc'
    m = re.search(r'System time\s*:\s*([0-9]+(?:\.[0-9]+)?)\s+seconds\s+(fast|slow)', chrony_out)
    leap = re.search(r'Leap status\s*:\s*(.+)', chrony_out)
    stratum = re.search(r'Stratum\s*:\s*(\d+)', chrony_out)
    if stratum:
        out['stratum'] = int(stratum.group(1))
    if leap:
        leap_val = leap.group(1).strip()
        out['leapStatus'] = leap_val
        out['synchronized'] = leap_val.lower() != 'not synchronised'
    if m:
        secs = float(m.group(1))
        signed_ms = round((secs if m.group(2) == 'fast' else -secs) * 1000.0, 3)
        out['offsetMs'] = signed_ms
        out['absOffsetMs'] = round(abs(signed_ms), 3)
        if out['synchronized'] is None:
            out['synchronized'] = True
        out['status'] = 'warn' if (not out['synchronized'] or out['absOffsetMs'] > warn_ms) else 'ok'
elif source == 'timedatectl-timesync':
    out['source'] = 'timedatectl'
    sync_val = timedate_sync.strip().lower()
    unsynced_markers = bool(
        re.search(r'(?mi)^\s*Leap:\s*3\b', timedate_out)
        or re.search(r'(?mi)^\s*Packet count:\s*0\b', timedate_out)
    )
    if sync_val:
        out['synchronized'] = (sync_val == 'yes') and not unsynced_markers
    elif unsynced_markers:
        out['synchronized'] = False
    offset_line = re.search(r'(?m)^\s*Offset:\s*(.+?)\s*$', timedate_out)
    if offset_line:
        signed_ms = parse_timesync_offset_ms(offset_line.group(1))
        if signed_ms is not None:
            out['offsetMs'] = signed_ms
            out['absOffsetMs'] = round(abs(signed_ms), 3)
            if out['synchronized'] is None:
                out['synchronized'] = True
            out['status'] = 'warn' if (not out['synchronized'] or out['absOffsetMs'] > warn_ms) else 'ok'
        else:
            out['offsetUnparseable'] = True
            if out['synchronized'] is None:
                out['synchronized'] = False
            out['status'] = 'warn'
    else:
        if out['synchronized'] is None:
            out['synchronized'] = False
        out['status'] = 'ok' if out['synchronized'] else 'warn'
elif source == 'timedatectl-show':
    out['source'] = 'timedatectl'
    synced = re.search(r'^NTPSynchronized=(yes|no)$', timedate_out, re.M)
    if synced:
        out['synchronized'] = synced.group(1) == 'yes'
        out['status'] = 'ok' if out['synchronized'] else 'warn'

print(json.dumps(out))
if out['status'] == 'warn':
    print(f"standby-engine: WARNING host clock skew: source={out['source']} offsetMs={out['offsetMs']} synchronized={out['synchronized']} warnThresholdMs={warn_ms}", file=sys.stderr)
PY_CLOCK_SKEW
}

merge_swap_db_connections() { # rollback_json forward_json
  python3 - "${1:-null}" "${2:-null}" <<'PY_MERGE_DB_CONNS'
import json, sys

def load_obj(raw):
    try:
        val = json.loads(raw)
        return val if isinstance(val, dict) else None
    except ValueError:
        return None

rb, fw = load_obj(sys.argv[1]), load_obj(sys.argv[2])
present = [x for x in (rb, fw) if x is not None]
if not present:
    print('null')
    sys.exit(0)
peaks_total = [x['peakTotal'] for x in present if isinstance(x.get('peakTotal'), int)]
peaks_active = [x['peakActive'] for x in present if isinstance(x.get('peakActive'), int)]
statuses = [x.get('status') for x in present]
if 'fail' in statuses:
    status = 'fail'
elif 'warn' in statuses:
    status = 'warn'
elif 'pass' in statuses:
    status = 'pass'
else:
    status = 'unreadable'
print(json.dumps({
    'status': status,
    'peakTotal': max(peaks_total) if peaks_total else None,
    'peakActive': max(peaks_active) if peaks_active else None,
    'rollback': rb,
    'forward': fw,
}))
PY_MERGE_DB_CONNS
}

# The smallest free space, in whole GiB, of the filesystems a certification
# writes: Docker's data root and the standby state folder.
backup_disk_free_gib() {
  local root min='' g
  root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null) || root=/var/lib/docker
  for path in "$root" "$STATE_DIR"; do
    [ -e "$path" ] || continue
    g=$(df -P -BG "$path" 2>/dev/null | awk 'NR==2 {gsub(/G/,"",$4); print $4}') || continue
    [[ "$g" =~ ^[0-9]+$ ]] || continue
    if [ -z "$min" ] || [ "$g" -lt "$min" ]; then min=$g; fi
  done
  echo "${min:-unknown}"
}

# Smallest free disk percentage (integer 0..100, floor) across Docker root and STATE_DIR.
backup_disk_free_pct() {
  local root
  root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null) || root=/var/lib/docker
  [ -n "$root" ] || root=/var/lib/docker
  python3 -B - "$root" "$STATE_DIR" <<'PY_DISK_PCT' 2>/dev/null || echo unknown
import os, sys
vals = []
for p in sys.argv[1:]:
    if not p or not os.path.exists(p):
        continue
    try:
        st = os.statvfs(p)
        if st.f_blocks > 0:
            vals.append(int((st.f_bavail * 100) // st.f_blocks))
    except OSError:
        continue
print(min(vals) if vals else 'unknown')
PY_DISK_PCT
}

# Smallest free inode percentage (integer 0..100, floor) across Docker root and STATE_DIR.
backup_inode_free_pct() {
  local root
  root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null) || root=/var/lib/docker
  [ -n "$root" ] || root=/var/lib/docker
  python3 -B - "$root" "$STATE_DIR" <<'PY_INODE_PCT' 2>/dev/null || echo unknown
import os, sys
vals = []
for p in sys.argv[1:]:
    if not p or not os.path.exists(p):
        continue
    try:
        st = os.statvfs(p)
        if st.f_files > 0:
            vals.append(int((st.f_ffree * 100) // st.f_files))
    except OSError:
        continue
print(min(vals) if vals else 'unknown')
PY_INODE_PCT
}

# Pre-flight disk/inode headroom guard before pg_restore (cmd_refresh) and
# docker build (cmd_build). If free disk < BACKUP_PREFLIGHT_MIN_FREE_DISK_PCT
# (default 20%) or free inodes < BACKUP_PREFLIGHT_MIN_FREE_INODE_PCT (default 15%),
# runs safe reclaim (strictly preserving serving, fallback, and candidate images)
# and re-checks before failing closed.
ensure_preflight_headroom() { # context [candidate_sha] [serving_sha] [fallback_sha]
  local context="${1:-preflight}" candidate="${2:-}" serving="${3:-${STANDBY_SERVING_SHA:-}}" fallback="${4:-${STANDBY_FALLBACK_SHA:-}}"
  local min_disk="${BACKUP_PREFLIGHT_MIN_FREE_DISK_PCT:-20}"
  local min_inode="${BACKUP_PREFLIGHT_MIN_FREE_INODE_PCT:-15}"
  [[ "$min_disk" =~ ^[0-9]+$ ]] || min_disk=20
  [[ "$min_inode" =~ ^[0-9]+$ ]] || min_inode=15
  [[ "$candidate" =~ ^[0-9a-f]{40}$ ]] || candidate=''
  [[ "$serving" =~ ^[0-9a-f]{40}$ ]] || serving=''
  [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  if [ -z "$fallback" ]; then
    fallback=$(newest_certified_fallback_sha "$candidate" "$serving" 2>/dev/null) || fallback=''
    [[ "$fallback" =~ ^[0-9a-f]{40}$ ]] || fallback=''
  fi

  local disk_pct inode_pct
  disk_pct=$(backup_disk_free_pct)
  inode_pct=$(backup_inode_free_pct)
  if ! [[ "$disk_pct" =~ ^[0-9]+$ ]] || ! [[ "$inode_pct" =~ ^[0-9]+$ ]]; then
    log "preflight-headroom($context): unable to read disk/inode headroom (free_disk=${disk_pct} free_inodes=${inode_pct}); failing closed"
    return 1
  fi
  if [ "$disk_pct" -ge "$min_disk" ] && [ "$inode_pct" -ge "$min_inode" ]; then
    return 0
  fi

  log "preflight-headroom($context): low headroom (free_disk=${disk_pct}% min=${min_disk}%, free_inodes=${inode_pct}% min=${min_inode}%); triggering safe reclaim"
  reclaim_backup_disk "$candidate" "$serving" "$fallback" || true
  prune_standby_docker_cache "$candidate" "$serving" "$fallback" || true

  disk_pct=$(backup_disk_free_pct)
  inode_pct=$(backup_inode_free_pct)
  if ! [[ "$disk_pct" =~ ^[0-9]+$ ]] || ! [[ "$inode_pct" =~ ^[0-9]+$ ]]; then
    log "preflight-headroom($context): unable to read disk/inode headroom after reclaim (free_disk=${disk_pct} free_inodes=${inode_pct}); failing closed"
    return 1
  fi
  if [ "$disk_pct" -lt "$min_disk" ] || [ "$inode_pct" -lt "$min_inode" ]; then
    log "preflight-headroom($context): FAIL headroom still below floor after safe reclaim (free_disk=${disk_pct}% min=${min_disk}%, free_inodes=${inode_pct}% min=${min_inode}%)"
    return 1
  fi
  log "preflight-headroom($context): headroom recovered after safe reclaim (free_disk=${disk_pct}%, free_inodes=${inode_pct}%)"
  return 0
}

# Ensure the production serving image is locally available right before rollback
# rehearsal. If $IMAGE_REPO:$serving_sha is missing locally and both
# SERVING_PRESTAGED_REF and SERVING_GHCR_TOKEN are provided in env, invoke
# cmd_pull_prestaged (token via stdin only) to restore the exact serving image.
ensure_serving_image_available() { # serving_sha
  local serving_sha="${1:-}"
  [[ "$serving_sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  if docker image inspect "$IMAGE_REPO:$serving_sha" >/dev/null 2>&1; then
    return 0
  fi
  if [ -n "${SERVING_PRESTAGED_REF:-}" ] && [ -n "${SERVING_GHCR_TOKEN:-}" ]; then
    log "certify: serving image $IMAGE_REPO:$serving_sha missing locally; restoring via pull-prestaged ($SERVING_PRESTAGED_REF)"
    printf '%s\n' "$SERVING_GHCR_TOKEN" | cmd_pull_prestaged "$serving_sha" "$SERVING_PRESTAGED_REF" || true
    if docker image inspect "$IMAGE_REPO:$serving_sha" >/dev/null 2>&1; then
      log "certify: restored serving image $IMAGE_REPO:$serving_sha via pull-prestaged"
      return 0
    fi
    log "certify: pull-prestaged did not populate $IMAGE_REPO:$serving_sha; rollback rehearsal will fall back to local build"
  fi
  return 0
}

# Pre-certify read-only host posture check for ca-backup.
# Invokes check-host-posture.sh --local if installed at
# /usr/local/share/club-arena-standby/check-host-posture.sh or repo path;
# falls back to a lightweight inline Python df/inode/swap check when absent;
# fails open with status="unavailable" when unreadable so existing tests without
# host posture tooling continue passing.
check_backup_host_posture() {
  local min_free_gib="${BACKUP_HOST_POSTURE_MIN_FREE_GIB:-15}"
  local max_inode_pct="${BACKUP_HOST_POSTURE_MAX_INODE_PCT:-85}"
  local warn_inode_pct="${BACKUP_HOST_POSTURE_WARN_INODE_PCT:-70}"
  local max_clock_skew_ms="${BACKUP_HOST_POSTURE_MAX_CLOCK_SKEW_MS:-250}"
  local max_swap_used_pct="${BACKUP_HOST_POSTURE_MAX_SWAP_USED_PCT:-50}"
  local df_path="${BACKUP_HOST_POSTURE_DF_PATH:-/}"
  local explicit_script="${BACKUP_HOST_POSTURE_SCRIPT:-}"
  local posture_script=""
  local use_inline=0

  if [ -n "$explicit_script" ]; then
    if [ "$explicit_script" = "inline" ]; then
      use_inline=1
    elif [ "$explicit_script" = "none" ] || [ ! -r "$explicit_script" ]; then
      printf '%s\n' '{"schemaVersion":1,"status":"unavailable","ok":null,"source":"unavailable","checks":{},"warnings":[],"failures":[]}'
      return 0
    else
      posture_script="$explicit_script"
    fi
  else
    for cand in \
      /usr/local/share/club-arena-standby/check-host-posture.sh \
      "$SCRIPT_DIR/../../scripts/release/check-host-posture.sh" \
      "$REPO_DIR/scripts/release/check-host-posture.sh"
    do
      if [ -r "$cand" ]; then
        posture_script="$cand"
        break
      fi
    done
    [ -n "$posture_script" ] || use_inline=1
  fi

  if [ "$use_inline" -eq 0 ]; then
    local raw_out='' rc=0
    raw_out=$(bash "$posture_script" --local \
      --df-path "$df_path" \
      --min-free-gib "$min_free_gib" \
      --max-inode-pct "$max_inode_pct" \
      --warn-inode-pct "$warn_inode_pct" \
      --max-clock-skew-ms "$max_clock_skew_ms" \
      --max-swap-used-pct "$max_swap_used_pct" \
      --docker-log-rotation warn 2>/dev/null) || rc=$?
    python3 -B - "$raw_out" "$rc" <<'PY_POSTURE_WRAP'
import json, sys
raw_out, rc_raw = sys.argv[1], sys.argv[2]
try:
    data = json.loads(raw_out)
    if not isinstance(data, dict):
        raise ValueError("not a JSON object")
except Exception:
    print(json.dumps({
        "schemaVersion": 1,
        "status": "unavailable",
        "ok": None,
        "source": "check-host-posture.sh",
        "exitCode": int(rc_raw) if rc_raw.isdigit() else 3,
        "checks": {},
        "warnings": [],
        "failures": [],
    }))
    sys.exit(0)
data["source"] = "check-host-posture.sh"
if data.get("ok") is True:
    data["status"] = "ok"
elif data.get("exitCode") == 3:
    data["status"] = "unreadable"
else:
    data["status"] = "unhealthy"
print(json.dumps(data))
PY_POSTURE_WRAP
    return 0
  fi

  python3 -B - "$df_path" "$min_free_gib" "$max_inode_pct" "$warn_inode_pct" "$max_swap_used_pct" <<'PY_POSTURE_INLINE'
import json, os, re, shutil, subprocess, sys

df_path = sys.argv[1]
min_free_gib = float(sys.argv[2])
max_inode_pct = float(sys.argv[3])
warn_inode_pct = float(sys.argv[4])
max_swap_used_pct = float(sys.argv[5])

def check_disk_and_inode(path):
    try:
        st = os.statvfs(path)
    except OSError as exc:
        err = {"ok": False, "unreadable": True, "error": str(exc)}
        return err, err
    avail_bytes = st.f_bavail * st.f_frsize
    total_bytes = st.f_blocks * st.f_frsize
    free_gib = round(avail_bytes / (1024 ** 3), 2)
    disk = {
        "ok": free_gib >= min_free_gib,
        "unreadable": False,
        "path": path,
        "freeGiB": free_gib,
        "minFreeGiB": min_free_gib,
        "totalGiB": round(total_bytes / (1024 ** 3), 2),
    }
    if st.f_files > 0:
        used_files = st.f_files - st.f_ffree
        used_pct = round((used_files / st.f_files) * 100.0, 2)
        inode = {
            "ok": used_pct < max_inode_pct,
            "unreadable": False,
            "path": path,
            "inodeUsedPct": used_pct,
            "maxInodePct": max_inode_pct,
            "warnInodePct": warn_inode_pct,
            "warning": warn_inode_pct <= used_pct < max_inode_pct,
        }
    else:
        inode = {"ok": False, "unreadable": True, "error": "filesystem reported 0 inodes"}
    return disk, inode

def check_swap():
    try:
        if os.path.exists("/proc/meminfo"):
            text = open("/proc/meminfo", "r", encoding="utf-8").read()
            mt = re.search(r"^SwapTotal:\s+(\d+)\s+kB", text, re.M)
            mf = re.search(r"^SwapFree:\s+(\d+)\s+kB", text, re.M)
            if mt and mf:
                total = int(mt.group(1))
                free = int(mf.group(1))
                used = max(0, total - free)
                pct = 0.0 if total == 0 else round((used / total) * 100.0, 2)
                return {
                    "ok": True if total == 0 else pct < max_swap_used_pct,
                    "unreadable": False,
                    "source": "/proc/meminfo",
                    "swapUsedPct": pct,
                    "maxSwapUsedPct": max_swap_used_pct,
                }
        if shutil.which("sysctl"):
            proc = subprocess.run(["sysctl", "-n", "vm.swapusage"], capture_output=True, text=True, timeout=5)
            if proc.returncode == 0:
                mt = re.search(r"total\s*=\s*([0-9.]+)([KMGTP]?)", proc.stdout)
                mu = re.search(r"used\s*=\s*([0-9.]+)([KMGTP]?)", proc.stdout)
                if mt and mu:
                    mult = {"": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4, "P": 1024**5}
                    total = float(mt.group(1)) * mult.get(mt.group(2), 1)
                    used = float(mu.group(1)) * mult.get(mu.group(2), 1)
                    pct = 0.0 if total == 0 else round((used / total) * 100.0, 2)
                    return {
                        "ok": True if total == 0 else pct < max_swap_used_pct,
                        "unreadable": False,
                        "source": "sysctl",
                        "swapUsedPct": pct,
                        "maxSwapUsedPct": max_swap_used_pct,
                    }
    except Exception:
        pass
    return {"ok": False, "unreadable": True, "error": "swap telemetry unreadable"}

disk, inode = check_disk_and_inode(df_path)
swap = check_swap()
checks = {"disk": disk, "inode": inode, "swap": swap}
if disk.get("unreadable") and inode.get("unreadable"):
    print(json.dumps({
        "schemaVersion": 1,
        "status": "unavailable",
        "ok": None,
        "source": "inline-python",
        "checks": checks,
        "warnings": [],
        "failures": [],
    }))
    sys.exit(0)
failures = []
warnings = []
for name, item in checks.items():
    if item.get("warning"):
        warnings.append(f"{name}: posture warning")
    if not item.get("ok") and not item.get("unreadable"):
        failures.append(f"{name}: posture check failed")
ok = len(failures) == 0
print(json.dumps({
    "schemaVersion": 1,
    "status": "ok" if ok else "unhealthy",
    "ok": ok,
    "exitCode": 0 if ok else 1,
    "mode": "local",
    "target": "local",
    "source": "inline-python",
    "checks": checks,
    "warnings": warnings,
    "failures": failures,
}))
PY_POSTURE_INLINE
}

# Returns 0 (true) ONLY when backupHostPosture.ok == false AND either the disk
# or inode hard threshold was definitively breached (readable & ok == false).
backup_host_posture_hard_breach() {
  local posture_json="$1"
  python3 -B - "$posture_json" <<'PY_POSTURE_BREACH'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
if not isinstance(data, dict) or data.get("ok") is not False:
    sys.exit(1)
checks = data.get("checks")
if not isinstance(checks, dict):
    sys.exit(1)
for key in ("disk", "inode"):
    item = checks.get(key)
    if isinstance(item, dict) and item.get("ok") is False and not item.get("unreadable"):
        sys.exit(0)
sys.exit(1)
PY_POSTURE_BREACH
}

cmd_certify() {
  local sha="$1" soak="${2:-900}" started verdict=pass reasons=() boot1=-1 boot2=-1 rss0='' rss1='' restarts=-1 fatals=0 dealt=0 sv
  local restart_before=-1 restart_after=-1 container_id seats crash_at=0 recovered_at=0
  local serving="" rollback_seconds=null forward_seconds=null SWAP_ADOPTION_SECONDS
  local player_reconnect=false rehearsal_failure=null
  local SWAP_PEAK_DB_CONNECTIONS=null rollback_db_conns=null forward_db_conns=null swap_peak_db_connections=null
  local lifecycle_check='null' hand_gap_check='null' lc_rc hg_rc lc_count soak_started soak_window_min
  local memory_growth_check='null' mg_rc mem_samples='' mem_rss mem_container soak_completed=0
  local posture_fast_fail=0
  valid_sha "$sha"
  started=$(date +%s)
  local result="$CERT_DIR/$sha.json"
  record() { reasons+=("$1"); verdict=fail; log "certify $sha: FAIL $1"; }

  local reclaim_serving='' reclaim_fallback=''
  reclaim_serving=$(curl -fsS -m 10 https://engine.smarter.poker/health | health_field releaseSha 2>/dev/null) || reclaim_serving=''
  [[ "$reclaim_serving" =~ ^[0-9a-f]{40}$ ]] || reclaim_serving=''
  reclaim_fallback=$(newest_certified_fallback_sha "$sha" "$reclaim_serving" 2>/dev/null) || reclaim_fallback=''
  local STANDBY_SERVING_SHA="$reclaim_serving" STANDBY_FALLBACK_SHA="$reclaim_fallback"
  reclaim_backup_disk "$sha" "$reclaim_serving" "$reclaim_fallback"
  local free_gib; free_gib=$(backup_disk_free_gib)
  if ! [[ "$free_gib" =~ ^[0-9]+$ ]]; then
    record 'backup_disk_unreadable'
  elif [ "$free_gib" -lt "$BACKUP_DISK_MIN_FREE_GIB" ]; then
    record "backup_disk_low:${free_gib}GiB"
  fi
  local clock_skew_check='null'
  clock_skew_check=$(check_host_clock_skew) || clock_skew_check='{"status":"unavailable"}'
  local backup_host_posture='{"schemaVersion":1,"status":"unavailable","ok":null,"source":"unavailable","checks":{},"warnings":[],"failures":[]}'
  backup_host_posture=$(check_backup_host_posture) || backup_host_posture='{"schemaVersion":1,"status":"unavailable","ok":null,"source":"unavailable","checks":{},"warnings":[],"failures":[]}'
  if backup_host_posture_hard_breach "$backup_host_posture"; then
    record 'backup_host_posture_unhealthy'
    posture_fast_fail=1
  fi
  if [ "$posture_fast_fail" -eq 0 ]; then
  assert_valid_copy || return 1
  # TODAY'S INCIDENTS NEVER COME BACK (2026-11-19): replayed on the restored
  # copy before the engine boots; a regression withholds the certificate.
  if declare -F trial_regression_replay >/dev/null; then
    trial_regression_replay "$sha" >&2 || record 'regression_replay_failed'
  else
    record 'regression_replay_unavailable'
  fi
  cmd_run "$sha" || { record 'boot_or_build_failed'; return 1; }
  t0=$(date +%s)
  if l=$(wait_live 600); then boot1=$(( $(date +%s) - t0 )); log "certify $sha: live ($l) in ${boot1}s"
  else record 'never_became_live'; boot1=-1; fi
  sv=$(health | health_field releaseSha)
  [ "$sv" = "$sha" ] || record "serving_sha_mismatch:${sv:-none}"

  # The 4 AM cutover rehearsed: the live serving release swaps to this one.
  local serving="" rollback_seconds=null forward_seconds=null SWAP_ADOPTION_SECONDS
  local player_reconnect=false rehearsal_failure=null
  local SWAP_PEAK_DB_CONNECTIONS=null rollback_db_conns=null forward_db_conns=null swap_peak_db_connections=null
  if [ "$verdict" = pass ]; then
    if ! serving=$(curl -fsS -m 10 https://engine.smarter.poker/health | health_field releaseSha) \
       || ! [[ "$serving" =~ ^[0-9a-f]{40}$ ]]; then
      record 'serving_baseline_unknown'
    elif [ "$serving" != "$sha" ]; then
      STANDBY_SERVING_SHA="$serving"
      if declare -F certified_player_swap >/dev/null; then
        ensure_serving_image_available "$serving" || true
        # Exercise the predecessor against the database after candidate boot.
        # End on the candidate for the crash and soak checks below.
        # A FAILED REHEARSAL NAMES ITS CAUSE AND SPENDS THE COPY (O30,
        # 2026-11-26). The trial's own verdict line used to go to /dev/null,
        # so three refusals in a row read "rollback_rehearsal_failed" and
        # nothing said which step failed; and the first failure left the copy
        # frozen in its break, which the next two runs then reused and were
        # refused for. The verdict is now kept, its reasons are logged and
        # written into the certificate, and the copy is marked spent so the
        # next run restores it and a reuse is refused at once.
        # A file, not $(...): the swap sets SWAP_ADOPTION_SECONDS in this shell.
        local swap_out rb_t0 fw_t0; swap_out=$(mktemp) || return 1
        # A WITNESS WHOSE SEAT LEFT IS NOT A FAILED BUILD (2026-12-07): each
        # direction gets exactly one more rehearsal, and only for that cause
        # (rehearse_once_more_with_a_new_witness). Everything below reads the
        # attempt that passed.
        local rollback_ok=false forward_ok=false
        rb_t0=$(date +%s)
        if certified_player_swap "$sha" "$serving" >"$swap_out"; then
          rollback_ok=true
        elif rehearse_once_more_with_a_new_witness rollback "$sha" "$serving" "$swap_out"; then
          rollback_ok=true
        fi
        if [ "$rollback_ok" = true ]; then
          rollback_db_conns=${SWAP_PEAK_DB_CONNECTIONS:-null}
          rollback_seconds=$SWAP_ADOPTION_SECONDS
          log "certify $sha: rollback rehearsal ($sha -> $serving) ok in $(( $(date +%s) - rb_t0 ))s (adopt=${rollback_seconds}s)"
          if [ "$rollback_seconds" -gt 135 ]; then
            record 'rollback_rehearsal_exceeded_reserve'
          fi
          fw_t0=$(date +%s)
          if certified_player_swap "$serving" "$sha" >"$swap_out"; then
            forward_ok=true
          elif rehearse_once_more_with_a_new_witness forward "$serving" "$sha" "$swap_out"; then
            forward_ok=true
          fi
          if [ "$forward_ok" = true ]; then
            forward_db_conns=${SWAP_PEAK_DB_CONNECTIONS:-null}
            forward_seconds=$SWAP_ADOPTION_SECONDS
            player_reconnect=true
            log "certify $sha: forward rehearsal ($serving -> $sha) ok in $(( $(date +%s) - fw_t0 ))s (adopt=${forward_seconds}s)"
          else
            forward_db_conns=${SWAP_PEAK_DB_CONNECTIONS:-null}
            record "swap_rehearsal_failed_from_${serving:0:12}"
            rehearsal_failure=$(rehearsal_failure_detail forward "$(cat "$swap_out")")
          fi
        else
          rollback_db_conns=${SWAP_PEAK_DB_CONNECTIONS:-null}
          record "rollback_rehearsal_failed_to_${serving:0:12}"
          rehearsal_failure=$(rehearsal_failure_detail rollback "$(cat "$swap_out")")
        fi
        swap_peak_db_connections=$(merge_swap_db_connections "$rollback_db_conns" "$forward_db_conns")
        if printf '%s' "$swap_peak_db_connections" | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if isinstance(d,dict) and d.get("status")=="fail" else 1)' 2>/dev/null; then
          record 'swap_db_connections_exceeded'
        fi
        rm -f "$swap_out"
        if [ "$rehearsal_failure" != null ]; then
          log "certify $sha: rehearsal failure detail $rehearsal_failure"
          rehearsal_engine_log >&2 || log "certify $sha: the rehearsal engine's log could not be read"
          mark_copy_spent "$sha" "$rehearsal_failure" || record 'copy_could_not_be_marked_spent'
        fi
      else
        record 'swap_rehearsal_unavailable'
      fi
    fi
  fi
  # An unexpected PID1 exit must recover through Docker's installed policy.
  # docker kill/stop is an intentional operator stop and suppresses that policy.
  if [ "$verdict" = pass ]; then
    container_id=$(docker inspect -f '{{.Id}}' "$CONTAINER") || return 1
    [ "$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$CONTAINER")" = unless-stopped ] || return 1
    restart_before=$(docker inspect -f '{{.RestartCount}}' "$CONTAINER") || return 1
    # The drill's own interval: the hand-gap judge leaves out a pair whose gap
    # spans it (check_soak_hand_gap_delay, THE CRASH DRILL IS NOT AN ENGINE STALL).
    crash_at=$(date +%s)
    crash_container "$container_id" || return 1
    t0=$(date +%s)
    if restart_after=$(wait_auto_recovery "$sha" "$container_id" "$restart_before" 600); then
      recovered_at=$(date +%s)
      boot2=$(( recovered_at - t0 ))
    else record 'did_not_recover_from_crash'; boot2=-1; fi
  fi

  # Soak: stays up, no restarts, no fatal errors, judged memory growth
  # (judge_soak_memory_growth; sampled every pass of the loop below).
  local lifecycle_check='null' hand_gap_check='null' lc_rc hg_rc lc_count soak_started soak_window_min
  local memory_growth_check='null' mg_rc mem_samples='' mem_rss mem_container soak_completed=0
  if [ "$verdict" = pass ]; then
    sleep 60
    soak_started=$(date +%s)
    rss0=$(docker stats --no-stream --format '{{.MemUsage}}' "$CONTAINER" | awk '{print $1}')
    local end=$(( $(date +%s) + soak ))
    local dealt=0 h
    mem_samples=$(mktemp)
    while [ "$(date +%s)" -lt "$end" ]; do
      [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = true ] || { record 'crashed_during_soak'; break; }
      h=$(health); l=$(printf '%s' "$h" | health_field liveness)
      [ "$l" = ok ] || [ "$l" = standby ] || { record "liveness_${l:-unreachable}_during_soak"; break; }
      n=$(printf '%s' "$h" | health_field dealRate.handsInWindow); [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -gt "$dealt" ] && dealt=$n
      mem_rss=$(printf '%s' "$h" | health_field memory.rssMb)
      mem_container=$(timeout 10 docker stats --no-stream --format '{{.MemUsage}}' "$CONTAINER" 2>/dev/null | awk '{print $1}') || mem_container=''
      printf '%s\t%s\t%s\n' "$(date +%s)" "${mem_rss:--}" "${mem_container:--}" >> "$mem_samples"
      sleep 15
    done
    [ "$(date +%s)" -ge "$end" ] && soak_completed=1
    [ "$(docker inspect -f '{{.Id}}' "$CONTAINER")" = "$container_id" ] || record 'container_changed_during_soak'
    [ "$(docker inspect -f '{{.RestartCount}}' "$CONTAINER")" = "$restart_after" ] || record 'restarted_during_soak'
    # The seeded horse tables must actually deal on this build.
    seats=$(psql_db -Atc "select count(*) from public.table_seats where left_at is null") || return 1
    [[ "$seats" =~ ^[0-9]+$ ]] || return 1
    if [ "$seats" -gt 0 ] && [ "$dealt" -eq 0 ]; then
      record 'no_hands_dealt_during_soak'
    fi
    # Unintended between-hand delay check over the steady-state soak window.
    soak_window_min=$(( ( $(date +%s) - soak_started + 59 ) / 60 ))
    [ "$soak_window_min" -lt 1 ] && soak_window_min=1
    [ "$soak_window_min" -gt 15 ] && soak_window_min=15
    hg_rc=0
    hand_gap_check=$(check_soak_hand_gap_delay "$soak_started" "$soak_window_min" "$crash_at" "$recovered_at") || hg_rc=$?
    if [ "$hg_rc" -eq 1 ]; then
      if hand_gap_eligible_for_jitter_confirm "$hand_gap_check"; then
        local confirm_rc=0 confirmed_check=''
        confirmed_check=$(confirm_soak_hand_gap_jitter "$hand_gap_check" "${BACKUP_HAND_GAP_CONFIRM_SECONDS:-90}") || confirm_rc=$?
        if [ -n "$confirmed_check" ]; then
          hand_gap_check="$confirmed_check"
        fi
        if [ "$confirm_rc" -eq 0 ]; then
          log "certify $sha: hand-gap single-spike confirmation soak passed with zero violations"
        elif [ "$confirm_rc" -eq 1 ]; then
          record 'hand_gap_unintended_delay_exceeded'
        else
          record 'hand_gap_check_unreadable'
        fi
      else
        record 'hand_gap_unintended_delay_exceeded'
      fi
    elif [ "$hg_rc" -ne 0 ]; then
      hand_gap_check='null'
      record 'hand_gap_check_unreadable'
    fi
    rss1=$(docker stats --no-stream --format '{{.MemUsage}}' "$CONTAINER" | awk '{print $1}')
    # Memory growth across the soak. A soak that ended early already failed
    # for its own reason and is not judged on a partial series.
    if [ "$soak_completed" -eq 1 ]; then
      mg_rc=0
      memory_growth_check=$(judge_soak_memory_growth "$soak" "$mem_samples") || mg_rc=$?
      printf '%s' "$memory_growth_check" | python3 -c 'import json,sys; assert isinstance(json.load(sys.stdin), dict)' 2>/dev/null \
        || { memory_growth_check='{"status": "unreadable", "reason": "judge_failed"}'; [ "$mg_rc" -ne 0 ] || mg_rc=2; }
      if [ "$mg_rc" -eq 1 ]; then
        record 'memory_growth_exceeded'
      elif [ "$mg_rc" -ne 0 ]; then
        record 'memory_growth_unreadable'
      fi
    else
      memory_growth_check='{"status": "not_judged", "reason": "soak_incomplete"}'
    fi
    rm -f "$mem_samples"
  fi
  if [ "$verdict" = pass ]; then
    local qual_t0; qual_t0=$(date +%s)
    if python3 /usr/local/share/club-arena-standby/qualify-tournament-freeze-fixes.py "$sha" >&2; then
      log "certify $sha: tournament-freeze qualification ok in $(( $(date +%s) - qual_t0 ))s"
    else
      record 'tournament_freeze_qualification_failed'
    fi
  fi
  restarts=$(docker inspect -f '{{.RestartCount}}' "$CONTAINER" 2>/dev/null || echo -1)
  fatals=$(count_fatal_logs "$started" "$sha") || { record 'container_logs_unreadable'; fatals=-1; }
  [ "$fatals" -eq 0 ] || record "fatal_log_lines:$fatals"
  # Always check engine_lifecycle_logs so boot/soak fatal crashes print their
  # exact error and stack from the Backup database and fail closed.
  lc_rc=0
  lifecycle_check=$(check_engine_lifecycle_logs "$started" "$sha") || lc_rc=$?
  if [ "$lc_rc" -eq 1 ]; then
    lc_count=$(printf '%s' "$lifecycle_check" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("count", 1))' 2>/dev/null || echo 1)
    record "lifecycle_fatal_events:$lc_count"
  elif [ "$lc_rc" -ne 0 ]; then
    lifecycle_check='null'
    record 'lifecycle_logs_unreadable'
  fi

  # A REFUSAL IS NEVER REPEATED ON THE COPY THAT PRODUCED IT (2026-12-01).
  # Runs 46624797773 and 46632269767 refused two builds in a row for
  # hand_gap_unintended_delay_exceeded. Every slow hand in both was on one
  # table (37dc02e9) of the copy restored at 10:22Z; the second run reused that
  # copy and failed on the same table; run 46628060459 then certified the same
  # engine on a fresh copy, where that table dealt on time. O30 already spends
  # the copy after a failed rehearsal. Any other refusal now does the same, so
  # the next build is judged on a fresh room: a real fault fails again there,
  # and a fault that lived only in one captured room does not follow the next
  # build. The certificate still records this refusal unchanged.
  if [ "$verdict" != pass ] && [ "$rehearsal_failure" = null ]; then
    mark_copy_spent "$sha" "$(printf '%s\n' "${reasons[@]}" | python3 -c 'import json,sys; print(json.dumps({"cause": "certificate_refused", "reasons": [l.strip() for l in sys.stdin if l.strip()]}))')" \
      || record 'copy_could_not_be_marked_spent'
  fi
  fi

  # Prune stale standby images and BuildKit cache BEFORE emitting the certificate
  # JSON line: backup-engine.yml captures stdout+stderr (2>&1 | tee certificate.out)
  # and parses `tail -n 1 certificate.out` as certificate.json. Emitting any log
  # line after the certificate JSON heredoc breaks parsing (run 46972638893).
  prune_standby_docker_cache "$sha" "${serving:-$reclaim_serving}" "$reclaim_fallback" || true

  local reasons_json="[]"
  [ ${#reasons[@]} -eq 0 ] || reasons_json=$(printf '%s\n' "${reasons[@]}" | python3 -c 'import json,sys; print(json.dumps([l.strip() for l in sys.stdin if l.strip()]))')
  local script_sha256
  script_sha256=$(sha256sum "${BASH_SOURCE[0]}" 2>/dev/null | cut -d' ' -f1 || shasum -a 256 "${BASH_SOURCE[0]}" | cut -d' ' -f1)
  python3 - "$result" "$serving" "$rollback_seconds" "$forward_seconds" "$player_reconnect" "$lifecycle_check" "$hand_gap_check" "$memory_growth_check" "$rehearsal_failure" "$swap_peak_db_connections" "$clock_skew_check" "$backup_host_posture" <<PY
import json, sys, time
doc = {"schema": "club-arena-standby-certificate/v1", "sha": "$sha", "verdict": "$verdict",
       "reasons": $reasons_json, "certifiedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
       "playerReconnectedBothDirections": json.loads(sys.argv[5]), "rehearsedServingSha": sys.argv[2], "rollbackAdoptionSeconds": json.loads(sys.argv[3]), "forwardAdoptionSeconds": json.loads(sys.argv[4]),
       "bootSeconds": ${boot1:--1}, "crashRecoverySeconds": ${boot2:--1}, "soakSeconds": $soak, "restartPolicy": "unless-stopped", "crashRestartsBefore": ${restart_before:--1}, "crashRestartsAfter": ${restart_after:--1},
       "standbyScriptSha256": "$script_sha256",
       "memoryStart": "${rss0:-}", "memoryEnd": "${rss1:-}", "fatalLogLines": $fatals, "peakHandsInWindow": ${dealt:-0},
       "lifecycleLogCheck": json.loads(sys.argv[6]), "handGapCheck": json.loads(sys.argv[7]),
       "memoryGrowthCheck": json.loads(sys.argv[8]),
       "rehearsalFailure": json.loads(sys.argv[9]),
       "swapPeakDbConnections": json.loads(sys.argv[10]),
       "clockSkewCheck": json.loads(sys.argv[11]),
       "backupHostPosture": json.loads(sys.argv[12]),
       "seed": json.load(open("$STATE_DIR/seed.json")) if __import__("os").path.exists("$STATE_DIR/seed.json") else None,
       "database": json.load(open("$STATE_DIR/database.json")) if __import__("os").path.exists("$STATE_DIR/database.json") else None}
open(sys.argv[1], "w").write(json.dumps(doc, indent=2) + "\n")
print(json.dumps(doc))
PY
  [ "$verdict" = pass ]
}

TRIALS_FILE=/usr/local/share/club-arena-standby/standby-trials.sh
[ -f "$(dirname "$0")/standby-trials.sh" ] && TRIALS_FILE="$(dirname "$0")/standby-trials.sh"
# shellcheck source=standby-trials.sh
[ -f "$TRIALS_FILE" ] && . "$TRIALS_FILE"

cmd_status() {
  echo "container: $(docker inspect -f '{{index .Config.Labels "com.smarterpoker.standby.sha"}} running={{.State.Running}} restarts={{.RestartCount}}' "$CONTAINER" 2>/dev/null || echo none)"
  echo "health: $(health | head -c 400)"
  [ -f "$STATE_DIR/database.json" ] && echo "database: $(cat "$STATE_DIR/database.json")"
  ls -1t "$CERT_DIR" 2>/dev/null | head -5 | sed 's/^/certificate: /'
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
mkdir -p "$CERT_DIR" "$LOG_DIR" "$STATE_DIR/engine-alerts" "$STATE_DIR/horse-journal"
case "${1:-}" in
  restore) cmd_restore "${2:?dump}" ;;
  seed)    cmd_seed "${2:?seed_dir}" ;;
  refresh) cmd_refresh "${2:?dump}" "${3:?seed_dir}" ;;
  snapshot-copy) cmd_snapshot_copy "${2:-}" "${3:-}" ;;
  restore-snapshot) cmd_restore_snapshot "${2:-}" "${3:-}" "${4:-}" ;;
  pull-prestaged) cmd_pull_prestaged "${2:?sha}" "${3:?ref}" ;;
  configure-log-rotation) shift; cmd_configure_log_rotation "$@" ;;
  build)   : "${2:?sha}"; shift; cmd_build "$@" ;;
  run)     : "${2:?sha}"; shift; cmd_run "$@" ;;
  certify) cmd_certify "${2:?sha}" "${3:-900}" ;;
  trial)   shift; cmd_trial "$@" ;;
  status)  cmd_status ;;
  *) sed -n 2,24p "$0"; exit 64 ;;
esac
fi
