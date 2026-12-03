#!/usr/bin/env bash
# Install one immutable, protected-main Club Arena engine control generation.
# Game releases do not manage operator SSH keys, host firewall policy, or
# fail2ban. Those host-security controls are prerequisites outside this narrow
# engine-release authority and are never rewritten as a side effect of a game.
set -euo pipefail

REPO_DIR="${REPO_DIR:-/opt/club-arena}"
CONTROL_DIR="${ENGINE_CONTROL_DIR:-/usr/local/lib/club-arena/engine-control}"
CONTROL_PARENT="$(dirname "$CONTROL_DIR")"
GENERATION_ROOT="$CONTROL_PARENT/engine-control-generations"
UNIT_WRAPPER_V1="$CONTROL_PARENT/engine-release-unit-wrapper-v1.sh"
# The money/settlement/cron collector is installed at a stable path OUTSIDE the
# active generation, unlike verify-recovery-stack.sh. It takes no part in a
# release: it must keep publishing across one, including a failed one, and
# binding it to the generation symlink would stop money monitoring for the
# duration of every switch. Fifteen alert rules read what it writes.
HEALTH_COLLECTOR="$CONTROL_PARENT/collect-monitoring-health.sh"
RELEASE_UNIT_V1="/etc/systemd/system/club-arena-engine-release-v1@.service"
PROTOCOL_V1_FILE="engine-release-protocol-v1.schema"
PROTOCOL_V1_SHA256="7c5aba4d2bc572edc5ef84c5280e1ffe517e5949b41788c18eeb003abea74044"
LOCK_FILE="${LOCK_FILE:-/var/lock/club-arena-engine-up.lock}"
SOURCE_LOCK="${SOURCE_LOCK_FILE:-/var/lock/club-arena-source.lock}"
# The engine's existing environment file. collect-monitoring-health.sh reads
# SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from it. Nothing here creates,
# rotates or embeds a credential.
ENGINE_ENV_FILE="${ENGINE_ENV_FILE:-/opt/club-arena/server/.env}"
CONTROL_SHA="${ENGINE_CONTROL_SHA:-}"
RUN_ID="${ENGINE_RELEASE_RUN_ID:-}"
RUN_URL="${ENGINE_RELEASE_RUN_URL:-}"
RUN_ACTOR="${ENGINE_RELEASE_ACTOR:-}"

REQUIRED_FILES=(
  engine-supervisor.sh
  engine-up.sh
  build-engine-image.sh
  engine-release-protocol-v1.schema
  engine-release-seal.py
  verify-recovery-stack.sh
  collect-monitoring-health.sh
  engine-release-database-proof.py
  engine-release-inflight-hands.py
  engine-release-lightning-hold.py
  engine-release-window-doors.py
  engine-release-installed-migrations.py
  engine-release-transaction.sh
  engine-release-activation-floor.py
  prewarm-engine-image.sh
  legacy-census-scale-preflight.py
  legacy-census-scale-fixture.mjs
  legacy-census-scale-composition.mjs
  main-inspector-retirement.py
  main-inspector-retirement-entry.mjs
  main-inspector-socket-qualification.mjs
  retire-owned-main-inspector.mjs
  legacy-engine-checkpoint.sh
  legacy-engine-checkpoint.mjs
  legacy-engine-checkpoint-guard.mjs
  retained-original-checkpoint-guard.mjs
  engine-release-recover.sh
  engine-release-unit-wrapper.sh
  observe-engine-release.sh
  launch-engine-release.sh
  engine-release-intake.sh
  install-engine-intake.sh
  install-engine-drill.sh
  retain-engine-images.sh
  install-engine-supervisor.sh
  quarantine-generated-control-cache.py
)
CORE_FILES=(
  engine-supervisor.sh
  engine-up.sh
  engine-release-protocol-v1.schema
  engine-release-seal.py
  verify-recovery-stack.sh
)

die() {
  echo "[install-engine-supervisor] FATAL: $*" >&2
  exit 1
}

retry() {
  echo "[install-engine-supervisor] RETRY: $*" >&2
  exit 75
}

fsync_paths() {
  python3 - "$@" <<'PY'
import os, sys
for path in sys.argv[1:]:
    flags = os.O_RDONLY | (getattr(os, "O_DIRECTORY", 0) if os.path.isdir(path) else 0)
    fd = os.open(path, flags)
    try: os.fsync(fd)
    finally: os.close(fd)
PY
}

validate_v1_protocol() {
  local generation="$1" declaration digest
  declaration="$generation/$PROTOCOL_V1_FILE"
  [ -f "$declaration" ] && [ ! -L "$declaration" ] \
    || die "control generation has no regular $PROTOCOL_V1_FILE declaration"
  digest="$(python3 - "$declaration" <<'PY'
import hashlib
import pathlib
import sys

print(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())
PY
)" || die 'could not hash the release protocol declaration'
  [ "$digest" = "$PROTOCOL_V1_SHA256" ] \
    || die 'control generation is incompatible with the frozen release v1 protocol'
}

validate_active_generation() {
  local sha="$1" active expected file
  active="$(readlink -e -- "$CONTROL_DIR")" || die 'active control target is unavailable'
  expected="$GENERATION_ROOT/$sha"
  [ "$active" = "$expected" ] && [ -d "$active" ] && [ ! -L "$active" ] \
    || die 'active control target is not its canonical deterministic generation'
  validate_v1_protocol "$active"
  [ -f "$active/generation-files" ] \
    || die 'active deterministic control generation has no immutable file manifest'
  mapfile -t ACTIVE_FILES < "$active/generation-files" \
    || die 'active deterministic control generation file manifest is unreadable'
  python3 - "$active" "${CORE_FILES[@]}" <<'PY' \
    || die 'active deterministic control generation manifest or filesystem is invalid'
import os, re, stat, sys
root = sys.argv[1]
core = set(sys.argv[2:])
with open(os.path.join(root, 'generation-files'), encoding='utf-8') as handle:
    names = handle.read().splitlines()
if not names or len(names) != len(set(names)) or not core.issubset(set(names)):
    raise SystemExit(1)
if any(not re.fullmatch(r'[A-Za-z0-9._-]+', name) for name in names):
    raise SystemExit(1)
expected = set(names) | {'control-sha', 'generation-files'}
if set(os.listdir(root)) != expected:
    raise SystemExit(1)
for name in expected:
    mode = os.lstat(os.path.join(root, name)).st_mode
    if not stat.S_ISREG(mode):
        raise SystemExit(1)
PY
  for file in "${ACTIVE_FILES[@]}"; do
    GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" show "$sha:server/scripts/$file" \
      | cmp -s - "$active/$file" \
      || die "active control generation differs from protected commit bytes: $file"
  done
}

quarantine_known_generated_cache() {
  local sha="$1" helper
  [ "$sha" = 303d8cc7d38a97c3bcdc32a577b555232ad726bf ] || return 0
  [ -e "$GENERATION_ROOT/$sha/__pycache__" ] || [ -L "$GENERATION_ROOT/$sha/__pycache__" ] || \
    [ -e "$CONTROL_PARENT/engine-control-cache-quarantine/$sha/$RUN_ID" ] || return 0
  helper="$(dirname "$(readlink -e -- "${BASH_SOURCE[0]}")")/quarantine-generated-control-cache.py"
  [ -f "$helper" ] && [ ! -L "$helper" ] || die 'qualified cache quarantine helper unavailable'
  python3 -I -B - "$REPO_DIR" "$CONTROL_SHA" "$helper" <<'PY' \
    || die 'qualified cache quarantine helper differs from protected source'
import os, stat, subprocess, sys
repo, sha, path = sys.argv[1:]
fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
try:
    before = os.fstat(fd)
    assert stat.S_ISREG(before.st_mode) and before.st_uid == 0 and not before.st_mode & 0o022
    assert 0 < before.st_size <= 65536
    raw = os.read(fd, 65537)
    after = os.fstat(fd)
    identity = lambda s: (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    assert len(raw) == before.st_size and identity(before) == identity(after)
finally:
    os.close(fd)
env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
env.update(GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0')
result = subprocess.run(['git', '-C', repo, 'show', sha + ':server/scripts/quarantine-generated-control-cache.py'],
    env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5, check=True)
assert len(result.stdout) <= 65536 and raw == result.stdout
PY
  timeout --signal=TERM --kill-after=2s 30s python3 -I -B "$helper" --run-id "$RUN_ID" --control-sha "$CONTROL_SHA" \
    || die 'active generated cache was not positively qualified; generation remains refused'
}

[ "$(id -u)" = 0 ] || die 'must run as root'
[[ "$CONTROL_SHA" =~ ^[0-9a-f]{40}$ ]] \
  || die 'ENGINE_CONTROL_SHA must be one lowercase 40-hex commit'
[[ "$RUN_ID" =~ ^[1-9][0-9]*-[1-9][0-9]*$ ]] || die 'audited release run key is required'
[ "$RUN_URL" = "https://github.com/Smarter-Poker/Smarter-Poker-Club-Arena/actions/runs/${RUN_ID%%-*}" ] \
  || die 'audited release URL does not match the run key'
python3 - "$RUN_ACTOR" <<'PY' || die 'audited release actor is invalid'
import sys
value = sys.argv[1]
raise SystemExit(0 if value and len(value) <= 128 and all(ord(c) >= 32 and ord(c) != 127 for c in value) else 1)
PY
[ -d "$REPO_DIR/.git" ] || die 'Club Arena Git object store is missing'

# All installers take the engine lock before the source lock. This serializes
# bootstrap/seal and generation activation against an actual cutover, while
# immutable run pins keep long image builds and break waits generation-stable.
exec 9>"$LOCK_FILE"
flock -w 600 9 || retry "could not acquire $LOCK_FILE for control-plane installation"
exec 8>"$SOURCE_LOCK"
flock -w 90 8 || retry "could not acquire $SOURCE_LOCK"

FETCHED=0
for attempt in 1 2 3; do
  if GIT_NO_REPLACE_OBJECTS=1 GIT_HTTP_LOW_SPEED_LIMIT=1024 GIT_HTTP_LOW_SPEED_TIME=15 \
    timeout --signal=TERM --kill-after=5s 30s \
    env -u GIT_CONFIG -u GIT_CONFIG_COUNT -u GIT_CONFIG_PARAMETERS \
      -u GIT_ASKPASS -u SSH_ASKPASS -u GIT_SSL_NO_VERIFY \
      GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 \
      bash -c '
    set -euo pipefail
    # Fetch public source without changing origin or using host credentials.
    # Local includes, rewrites and HTTP overrides must not redirect this request.
    if git -C "$1" config --local --no-includes --name-only \
      --get-regexp "^(url\..*\.insteadof|include\..*|includeif\..*|http\..*|extensions\.worktreeconfig)$" >/dev/null; then
      echo "unsafe local Git transport configuration" >&2
      exit 78
    else
      rc=$?
      [ "$rc" = 1 ] || exit "$rc"
    fi
    exec git -c credential.helper= -c core.askPass=/bin/false \
      -c http.extraHeader= -c http.followRedirects=false -c http.sslVerify=true \
      -c protocol.allow=never -c protocol.https.allow=always \
      -C "$1" fetch --no-tags \
      https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena.git \
      +refs/heads/main:refs/remotes/origin/main
    ' -- "$REPO_DIR"; then
    FETCHED=1
    break
  fi
  [ "$attempt" = 3 ] || sleep 3
done
[ "$FETCHED" = 1 ] || retry 'protected-main fetch failed after three bounded attempts'
GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" cat-file -e "$CONTROL_SHA^{commit}"
GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" merge-base --is-ancestor "$CONTROL_SHA" origin/main \
  || die 'control SHA is not contained in protected main'

ACTIVE_CONTROL_SHA=''
ACTIVE_IS_CURRENT_GENERATION=0
if [ -L "$CONTROL_DIR" ] && [ -r "$CONTROL_DIR/control-sha" ]; then
  ACTIVE_CONTROL_SHA="$(tr -d '\r\n' < "$CONTROL_DIR/control-sha")"
  [[ "$ACTIVE_CONTROL_SHA" =~ ^[0-9a-f]{40}$ ]] \
    || die 'active control generation has an invalid SHA manifest'
  GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" cat-file -e "$ACTIVE_CONTROL_SHA^{commit}"
  GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" merge-base --is-ancestor "$ACTIVE_CONTROL_SHA" origin/main \
    || die 'active control generation is no longer contained in protected main'
  ACTIVE_TARGET="$(readlink -e -- "$CONTROL_DIR")" \
    || die 'active control generation target is unavailable'
  case "$ACTIVE_TARGET" in
    "$GENERATION_ROOT"/*) ;;
    *) die 'active control generation is outside the managed generation root' ;;
  esac
  if [ "$ACTIVE_TARGET" = "$GENERATION_ROOT/$ACTIVE_CONTROL_SHA" ]; then
    quarantine_known_generated_cache "$ACTIVE_CONTROL_SHA"
    validate_active_generation "$ACTIVE_CONTROL_SHA"
    ACTIVE_IS_CURRENT_GENERATION=1
  else
    # Predecessor installers used a random generation directory. Its manifest
    # SHA is used only for the protected-main ancestry/downgrade decision; no
    # executable byte from that directory is trusted or invoked here.
    echo "migrating predecessor control generation $ACTIVE_TARGET"
  fi
  if [ "$ACTIVE_CONTROL_SHA" != "$CONTROL_SHA" ]; then
    if GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" merge-base --is-ancestor "$CONTROL_SHA" "$ACTIVE_CONTROL_SHA"; then
      [ "$ACTIVE_IS_CURRENT_GENERATION" = 1 ] \
        || die 'unvalidated predecessor claims a newer control SHA; only its authoritative newer intake may dispatch'
      echo "control generation $ACTIVE_CONTROL_SHA is newer; refusing downgrade to $CONTROL_SHA"
      echo "ENGINE_CONTROL_INSTALL_SHA=$ACTIVE_CONTROL_SHA"
      echo "ENGINE_CONTROL_INSTALL_GENERATION=$ACTIVE_TARGET"
      exit 0
    fi
    GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" merge-base --is-ancestor "$ACTIVE_CONTROL_SHA" "$CONTROL_SHA" \
      || die 'control generations diverge'
  fi
elif [ -L "$CONTROL_DIR" ]; then
  # The original immutable-generation installer did not write a control-sha
  # manifest and named directories by run and timestamp. Accept exactly that
  # structural shape as a one-time replacement target. We deliberately do not
  # execute it or infer release authority from its mutable contents.
  ACTIVE_TARGET="$(readlink -e -- "$CONTROL_DIR")" \
    || die 'legacy control generation target is unavailable'
  case "$ACTIVE_TARGET" in
    "$GENERATION_ROOT"/*) ;;
    *) die 'legacy control generation is outside the managed generation root' ;;
  esac
  [ -d "$ACTIVE_TARGET" ] && [ ! -L "$ACTIVE_TARGET" ] \
    || die 'legacy control generation target is not an immutable directory'
  echo "migrating unmanifested predecessor control generation $ACTIVE_TARGET"
elif [ -e "$CONTROL_DIR" ]; then
  die "$CONTROL_DIR exists but is not the managed generation symlink"
fi

# Ignore caller-supplied source directories. Materialize every installed byte
# from the authenticated commit object with replacement refs disabled.
ARCHIVE_STAGE="$(mktemp -d /run/club-arena-control-archive.XXXXXXXX)"
UNIT_STAGE="$(mktemp -d /run/club-arena-engine-units.XXXXXXXX)"
GENERATION_STAGE=''
NEXT_WRAPPER=''
NEXT_COLLECTOR=''
NEXT_LINK=''
NEXT_UNIT=''
NEXT_RELEASE_UNIT=''
NEXT_DROPIN=''
NEXT_HYGIENE_DROPIN=''
cleanup_stages() {
  for path in "$ARCHIVE_STAGE" "$UNIT_STAGE" "${GENERATION_STAGE:-}"; do
    [ -n "$path" ] || continue
    case "$path" in
      /run/club-arena-control-archive.*|/run/club-arena-engine-units.*|"$GENERATION_ROOT"/.generation.*)
        rm -rf -- "$path"
        ;;
      *) echo "[install-engine-supervisor] refusing unsafe stage cleanup: $path" >&2 ;;
    esac
  done
  for path in "$NEXT_WRAPPER" "$NEXT_COLLECTOR" "$NEXT_LINK" "$NEXT_UNIT" "$NEXT_RELEASE_UNIT" "$NEXT_DROPIN" "$NEXT_HYGIENE_DROPIN"; do
    [ -n "$path" ] || continue
    case "$path" in
      "$CONTROL_PARENT"/.engine-release-unit-wrapper-v1.next.*|\
      "$CONTROL_PARENT"/.collect-monitoring-health.next.*|\
      "$CONTROL_PARENT"/.engine-control.next.*|\
      /etc/systemd/system/.*.next.*|\
      /etc/systemd/system/club-arena-engine-release-v1@.service.d/.*.next.*)
        rm -f -- "$path"
        ;;
      *) echo "[install-engine-supervisor] refusing unsafe temporary-file cleanup: $path" >&2 ;;
    esac
  done
}
trap cleanup_stages EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
GIT_NO_REPLACE_OBJECTS=1 git -C "$REPO_DIR" archive "$CONTROL_SHA" server/scripts \
  | tar --no-same-owner -xf - -C "$ARCHIVE_STAGE"
SOURCE_DIR="$ARCHIVE_STAGE/server/scripts"
for file in "${REQUIRED_FILES[@]}"; do
  [ -f "$SOURCE_DIR/$file" ] || die "control commit is missing server/scripts/$file"
done
validate_v1_protocol "$SOURCE_DIR"

install -d -m 0755 "$CONTROL_PARENT" "$GENERATION_ROOT"
fsync_paths "$GENERATION_ROOT" "$CONTROL_PARENT" "$(dirname "$CONTROL_PARENT")"
GENERATION_DIR="$GENERATION_ROOT/$CONTROL_SHA"
if [ -e "$GENERATION_DIR" ]; then
  [ -d "$GENERATION_DIR" ] && [ ! -L "$GENERATION_DIR" ] \
    || die 'existing deterministic control generation is not an immutable directory'
  [ "$(tr -d '\r\n' < "$GENERATION_DIR/control-sha")" = "$CONTROL_SHA" ] \
    || die 'existing deterministic control generation has the wrong manifest'
  printf '%s\n' "${REQUIRED_FILES[@]}" \
    | cmp -s - "$GENERATION_DIR/generation-files" \
    || die 'existing deterministic control generation has the wrong file manifest'
  python3 - "$GENERATION_DIR" "${REQUIRED_FILES[@]}" <<'PY' \
    || die 'existing deterministic control generation has unexpected filesystem entries'
import os, stat, sys
root = sys.argv[1]
expected = set(sys.argv[2:]) | {'control-sha', 'generation-files'}
if set(os.listdir(root)) != expected:
    raise SystemExit(1)
for name in expected:
    if not stat.S_ISREG(os.lstat(os.path.join(root, name)).st_mode):
        raise SystemExit(1)
PY
  for file in "${REQUIRED_FILES[@]}"; do
    cmp -s "$SOURCE_DIR/$file" "$GENERATION_DIR/$file" \
      || die "existing control generation differs from commit bytes: $file"
  done
  validate_v1_protocol "$GENERATION_DIR"
else
  GENERATION_STAGE="$(mktemp -d "$GENERATION_ROOT/.generation.XXXXXXXX")"
  for file in "${REQUIRED_FILES[@]}"; do
    if [ "$file" = "$PROTOCOL_V1_FILE" ]; then
      install -m 0644 "$SOURCE_DIR/$file" "$GENERATION_STAGE/$file"
    else
      install -m 0755 "$SOURCE_DIR/$file" "$GENERATION_STAGE/$file"
    fi
  done
  printf '%s\n' "${REQUIRED_FILES[@]}" > "$GENERATION_STAGE/generation-files"
  printf '%s\n' "$CONTROL_SHA" > "$GENERATION_STAGE/control-sha"
  chmod 0644 "$GENERATION_STAGE/control-sha" "$GENERATION_STAGE/generation-files"
  for script in \
    engine-supervisor.sh engine-up.sh build-engine-image.sh verify-recovery-stack.sh \
    collect-monitoring-health.sh prewarm-engine-image.sh \
    engine-release-transaction.sh engine-release-recover.sh engine-release-unit-wrapper.sh \
    legacy-engine-checkpoint.sh \
    observe-engine-release.sh launch-engine-release.sh engine-release-intake.sh \
    install-engine-intake.sh install-engine-drill.sh retain-engine-images.sh \
    install-engine-supervisor.sh; do
    bash -n "$GENERATION_STAGE/$script"
  done
  for script in engine-release-seal.py engine-release-database-proof.py \
    engine-release-inflight-hands.py engine-release-lightning-hold.py engine-release-window-doors.py engine-release-installed-migrations.py \
    engine-release-activation-floor.py main-inspector-retirement.py legacy-census-scale-preflight.py quarantine-generated-control-cache.py; do
    python3 -c 'compile(open(__import__("sys").argv[1], encoding="utf-8").read(), __import__("sys").argv[1], "exec")' \
      "$GENERATION_STAGE/$script"
  done
  validate_v1_protocol "$GENERATION_STAGE"
  fsync_paths "$GENERATION_STAGE"/* "$GENERATION_STAGE" "$GENERATION_ROOT"
  mv -T "$GENERATION_STAGE" "$GENERATION_DIR"
  GENERATION_STAGE=''
  fsync_paths "$GENERATION_ROOT"
fi

install -d -m 0700 /var/lib/club-arena
fsync_paths /var/lib/club-arena /var/lib
timeout --signal=TERM --kill-after=2s 10s docker info >/dev/null 2>&1 \
  || retry 'Docker is unavailable before release-seal bootstrap'
set +e
"$GENERATION_DIR/engine-release-seal.py" bootstrap-running \
  --container "${CONTAINER:-club-arena-engine}" --repo "$REPO_DIR" \
  --run-id "$RUN_ID" --run-url "$RUN_URL" --actor "$RUN_ACTOR" \
  --reason "${ENGINE_RELEASE_REASON:-install protected-main engine release authority}"
BOOTSTRAP_RC=$?
set -e
if [ "$BOOTSTRAP_RC" -ne 0 ]; then
  timeout --signal=TERM --kill-after=2s 10s docker info >/dev/null 2>&1 \
    || retry "Docker disappeared during release-seal bootstrap (status $BOOTSTRAP_RC)"
  die "release-seal bootstrap failed while Docker remained available (status $BOOTSTRAP_RC)"
fi

# The v1 wrapper is a deliberately frozen request protocol. Future changes
# need a separately named wrapper and unit migration; silently replacing this
# executable could split ExecStart and ExecStopPost across incompatible bytes.
if [ -e "$UNIT_WRAPPER_V1" ]; then
  cmp -s "$SOURCE_DIR/engine-release-unit-wrapper.sh" "$UNIT_WRAPPER_V1" \
    || die 'stable release wrapper v1 differs; an explicit protocol migration is required'
else
  NEXT_WRAPPER="$CONTROL_PARENT/.engine-release-unit-wrapper-v1.next.$$"
  install -m 0755 "$SOURCE_DIR/engine-release-unit-wrapper.sh" "$NEXT_WRAPPER"
  bash -n "$NEXT_WRAPPER"
  fsync_paths "$NEXT_WRAPPER" "$CONTROL_PARENT"
  mv -T "$NEXT_WRAPPER" "$UNIT_WRAPPER_V1"
  NEXT_WRAPPER=''
  fsync_paths "$CONTROL_PARENT"
fi

NEXT_COLLECTOR="$CONTROL_PARENT/.collect-monitoring-health.next.$$"
install -m 0755 "$SOURCE_DIR/collect-monitoring-health.sh" "$NEXT_COLLECTOR"
bash -n "$NEXT_COLLECTOR"
fsync_paths "$NEXT_COLLECTOR" "$CONTROL_PARENT"
mv -T "$NEXT_COLLECTOR" "$HEALTH_COLLECTOR"
NEXT_COLLECTOR=''
fsync_paths "$CONTROL_PARENT"

# Unit policy is static and generation-independent. The release wrapper reads
# a request-bound immutable generation. The historical 60-second supervisor
# units are intentionally absent: exact desired restoration is a synchronous
# release/ExecStopPost operation, never an autonomous mutation.

cat > "$UNIT_STAGE/club-arena-verify.service" <<UNIT
[Unit]
Description=Verify the Club Arena recovery stack is still wired up
After=docker.service

[Service]
Type=oneshot
# The active-generation link is switched only after these units validate.
# Verify the stable interpreter on a clean host; runtime still fails closed if
# the required control script is unavailable after installation.
ExecStart=/bin/bash $CONTROL_DIR/verify-recovery-stack.sh
Environment=ENGINE_CONTROL_DIR=$CONTROL_DIR
UNIT

# The audit runs after the daily 04:00-04:05 America/Chicago release window
# (10:00Z in CST, 09:00Z in CDT), so each day's result describes the control
# generation that window just installed. At 09:17Z it ran before the window and
# a repaired verifier could not clear a false RecoveryStackDegraded for two days
# (2026-11-13). 11:17Z is after the window in both offsets.
cat > "$UNIT_STAGE/club-arena-verify.timer" <<'UNIT'
[Unit]
Description=Daily Club Arena recovery-stack verification

[Timer]
OnCalendar=*-*-* 11:17:00 UTC
Persistent=true
RandomizedDelaySec=120
Unit=club-arena-verify.service

[Install]
WantedBy=timers.target
UNIT

cat > "$UNIT_STAGE/club-arena-money-health.service" <<UNIT
[Unit]
Description=Publish the Club Arena money, settlement and cron health gauges
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
# Fifteen alert rules read the gauges this writes. It is a oneshot on a timer
# rather than a daemon so that a failure is a failure: nothing is published,
# the collection timestamp ages, and the three *MetricsBlind alerts fire. A
# long-lived process that kept answering with stale numbers would not.
ExecStart=/bin/bash $HEALTH_COLLECTOR
Environment=ENGINE_ENV_FILE=$ENGINE_ENV_FILE
TimeoutStartSec=45s
UNIT

cat > "$UNIT_STAGE/club-arena-money-health.timer" <<'UNIT'
[Unit]
Description=Collect Club Arena money, settlement and cron health every minute

[Timer]
OnBootSec=90s
OnUnitActiveSec=60s
AccuracySec=5s
Unit=club-arena-money-health.service

[Install]
WantedBy=timers.target
UNIT

cat > "$UNIT_STAGE/club-arena-engine-release-v1@.service" <<UNIT
[Unit]
Description=Club Arena Engine Release Transaction %i
After=docker.service network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=oneshot
ExecStart=$UNIT_WRAPPER_V1 start %i
ExecStopPost=$UNIT_WRAPPER_V1 recover %i \${SERVICE_RESULT} \${EXIT_CODE} \${EXIT_STATUS}
TimeoutStartSec=145min
# ExecStopPost owns up to 300 seconds of exact desired recovery plus bounded
# receipt validation and durable retirement overhead.
TimeoutStopSec=330s
Restart=on-failure
# Exit 75 is already a failure, so Restart=on-failure retries it naturally.
# RestartForceExitStatus is invalid for Type=oneshot on production systemd.
RestartPreventExitStatus=1
RestartSec=30s
KillMode=control-group
NoNewPrivileges=false
PrivateTmp=true
ProtectHome=tmpfs
BindReadOnlyPaths=/root/.ssh
ProtectSystem=full
ReadWritePaths=/var/lib/club-arena /var/lock /var/log/club-arena-engine /opt/club-arena /etc/systemd/system/multi-user.target.wants

[Install]
WantedBy=multi-user.target
UNIT

systemd-analyze verify "$UNIT_STAGE"/*
fsync_paths "$UNIT_STAGE"/* "$UNIT_STAGE"
for unit_name in club-arena-verify.service club-arena-verify.timer \
  club-arena-money-health.service club-arena-money-health.timer; do
  NEXT_UNIT="/etc/systemd/system/.$unit_name.next.$$"
  install -m 0644 "$UNIT_STAGE/$unit_name" "$NEXT_UNIT"
  fsync_paths "$NEXT_UNIT"
  mv -T "$NEXT_UNIT" "/etc/systemd/system/$unit_name"
  NEXT_UNIT=''
done

# Like its wrapper, the v1 unit policy is a frozen protocol boundary. Never
# rewrite the template underneath an older running transaction; incompatible
# policy requires a separately named v2 unit and explicit migration.
NEXT_RELEASE_UNIT="/etc/systemd/system/.club-arena-engine-release-v1.next.$$"
install -m 0644 "$UNIT_STAGE/club-arena-engine-release-v1@.service" "$NEXT_RELEASE_UNIT"
fsync_paths "$NEXT_RELEASE_UNIT"
if ! ln -- "$NEXT_RELEASE_UNIT" "$RELEASE_UNIT_V1" 2>/dev/null; then
  [ -f "$RELEASE_UNIT_V1" ] && [ ! -L "$RELEASE_UNIT_V1" ] \
    || die 'frozen release v1 unit is not a regular file'
  [ "$(stat -c '%u:%a' "$RELEASE_UNIT_V1")" = '0:644' ] \
    || die 'frozen release v1 unit ownership or mode is invalid'
  cmp -s "$NEXT_RELEASE_UNIT" "$RELEASE_UNIT_V1" \
    || die 'frozen release v1 unit differs; install a new protocol version instead'
fi
rm -f -- "$NEXT_RELEASE_UNIT"
NEXT_RELEASE_UNIT=''

# The restart bound lives in a drop-in because the v1 template above is frozen
# byte for byte. 2026-11-05: putting StartLimitBurst into the template itself
# (#9630) made every later control generation die at install with "frozen
# release v1 unit differs" (run 42162399056-1). Five failed starts in 20
# minutes is a dead transaction: systemd parks it in failed state so it stops
# counting as a live owner instead of looping every 30 s forever (run
# 42099609162-1: 222 restarts). A drop-in is ordinary mutable policy, so it is
# rewritten atomically on every install.
RELEASE_UNIT_V1_DROPIN_DIR="$RELEASE_UNIT_V1.d"
RELEASE_UNIT_V1_DROPIN="$RELEASE_UNIT_V1_DROPIN_DIR/bounded-restarts.conf"
install -d -m 0755 "$RELEASE_UNIT_V1_DROPIN_DIR"
NEXT_DROPIN="$RELEASE_UNIT_V1_DROPIN_DIR/.bounded-restarts.conf.next.$$"
cat > "$NEXT_DROPIN" <<'DROPIN'
# Club Arena release v1 restart bound. The frozen v1 template keeps
# StartLimitIntervalSec=0; this drop-in bounds an owner that can never finish
# to five starts in 20 minutes, after which systemd parks it in failed state.
[Unit]
StartLimitIntervalSec=20min
StartLimitBurst=5
DROPIN
chmod 0644 "$NEXT_DROPIN"
fsync_paths "$NEXT_DROPIN"
mv -T "$NEXT_DROPIN" "$RELEASE_UNIT_V1_DROPIN"
NEXT_DROPIN=''

# Ensure /etc/systemd/journald.conf.d exists and install the mutable hygiene
# write-paths drop-in beside the frozen v1 release template. Because the frozen
# template sets ProtectSystem=full with ReadWritePaths limited to
# /etc/systemd/system/multi-user.target.wants, retain-engine-images.sh needs
# this drop-in to retire completed per-run unit files/masks under
# /etc/systemd/system and maintain the bounded journald retention drop-in.
#
# THE INSTALLER NEVER NEEDS A PATH ITS OWN SANDBOX FORBIDS (2026-12-03).
# This script runs inside club-arena-engine-intake-v1@, whose frozen unit is
# ProtectSystem=full with ReadWritePaths limited to /var/lib/club-arena,
# /var/lock, /usr/local/lib/club-arena, /etc/systemd/system and /run
# (install-engine-intake.sh), so /etc/systemd is read-only here. #12620 created
# this directory unconditionally; it did not exist on the production host, the
# sandbox refused the mkdir ("install: cannot change permissions of
# '/etc/systemd/journald.conf.d': No such file or directory"), the control
# generation "failed permanently" and the 13:00 Chicago cycle of 2026-12-03
# was refused before anything reached the engine (receiver 47174687783-1).
# The directory is a convenience for retain-engine-images.sh, which already
# skips its journald drop-in with a warning when it cannot write there. So: a
# directory that exists is left alone (no chmod on a read-only mount), one that
# can be created is created, and one that cannot is reported and skipped.
JOURNALD_CONF_DIR="${ENGINE_JOURNALD_CONF_DIR:-/etc/systemd/journald.conf.d}"
ensure_journald_conf_dir() {
  if [ -d "$JOURNALD_CONF_DIR" ] && [ ! -L "$JOURNALD_CONF_DIR" ]; then
    return 0
  fi
  if install -d -m 0755 "$JOURNALD_CONF_DIR" 2>/dev/null \
    && [ -d "$JOURNALD_CONF_DIR" ] && [ ! -L "$JOURNALD_CONF_DIR" ]; then
    fsync_paths "$JOURNALD_CONF_DIR" "$(dirname "$JOURNALD_CONF_DIR")" || true
    return 0
  fi
  echo "[install-engine-supervisor] WARN: $JOURNALD_CONF_DIR is absent and this unit's sandbox cannot create it; the control generation installs without it and retain-engine-images.sh skips the journald retention drop-in until the host has the directory" >&2
  return 0
}
ensure_journald_conf_dir
RELEASE_UNIT_V1_HYGIENE_DROPIN="$RELEASE_UNIT_V1_DROPIN_DIR/hygiene-write-paths.conf"
NEXT_HYGIENE_DROPIN="$RELEASE_UNIT_V1_DROPIN_DIR/.hygiene-write-paths.conf.next.$$"
cat > "$NEXT_HYGIENE_DROPIN" <<'DROPIN'
# Club Arena release v1 hygiene write paths. The frozen v1 template keeps
# ProtectSystem=full; this mutable drop-in appends write paths so
# retain-engine-images.sh can retire stale per-run unit files/masks under
# /etc/systemd/system and maintain /etc/systemd/journald.conf.d.
[Service]
ReadWritePaths=/etc/systemd/system -/etc/systemd/journald.conf.d
DROPIN
chmod 0644 "$NEXT_HYGIENE_DROPIN"
fsync_paths "$NEXT_HYGIENE_DROPIN"
mv -T "$NEXT_HYGIENE_DROPIN" "$RELEASE_UNIT_V1_HYGIENE_DROPIN"
NEXT_HYGIENE_DROPIN=''
fsync_paths "$RELEASE_UNIT_V1_DROPIN_DIR"
fsync_paths /etc/systemd/system
systemctl daemon-reload || retry 'systemd daemon-reload failed'

# A canonical, validated active directory can still be an older generation.
# Keep same-SHA installs inert; forward upgrades must publish the new link.
if [ "$ACTIVE_IS_CURRENT_GENERATION" != 1 ] || [ "$ACTIVE_CONTROL_SHA" != "$CONTROL_SHA" ]; then
  NEXT_LINK="$CONTROL_PARENT/.engine-control.next.$$"
  rm -f -- "$NEXT_LINK"
  ln -s "$GENERATION_DIR" "$NEXT_LINK"
  fsync_paths "$CONTROL_PARENT"
  mv -Tf "$NEXT_LINK" "$CONTROL_DIR"
  NEXT_LINK=''
  fsync_paths "$CONTROL_PARENT"
fi

# Retire every installation edge for the old periodic mutator. `disable` is
# best-effort because a clean host has no such unit; the explicit path removal
# and postconditions are authoritative.
systemctl disable --now club-arena-supervisor.timer >/dev/null 2>&1 || true
systemctl stop club-arena-supervisor.service >/dev/null 2>&1 || true
rm -f -- \
  /etc/systemd/system/timers.target.wants/club-arena-supervisor.timer \
  /etc/systemd/system/club-arena-supervisor.timer \
  /etc/systemd/system/club-arena-supervisor.service

# Remove the retired mutator's exported heartbeat and private sampling state.
# Leaving either behind would make monitoring report a ghost supervisor or
# allow a future accidental reinstall to inherit stale counters. These are the
# complete, exact paths used by the former implementation.
rm -f -- \
  /var/lib/node-exporter-textfile/club_arena_supervisor.prom \
  /var/lib/club-arena/supervisor-fails \
  /var/lib/club-arena/recoveries \
  /var/lib/club-arena/last-started-at \
  /var/lib/club-arena/last-container-id \
  /var/lib/club-arena/boot-churn \
  /var/lib/club-arena/restarting-samples
fsync_paths /etc/systemd/system
fsync_paths /var/lib/club-arena
if [ -d /etc/systemd/system/timers.target.wants ]; then
  fsync_paths /etc/systemd/system/timers.target.wants
fi
if [ -d /var/lib/node-exporter-textfile ]; then
  fsync_paths /var/lib/node-exporter-textfile
fi
systemctl daemon-reload || retry 'systemd daemon-reload failed after retiring the engine supervisor timer'
for retired_unit in club-arena-supervisor.timer club-arena-supervisor.service; do
  [ ! -e "/etc/systemd/system/$retired_unit" ] \
    || retry "$retired_unit still exists after retirement"
  ! systemctl is-active --quiet "$retired_unit" \
    || retry "$retired_unit is still active after retirement"
  ! systemctl is-enabled --quiet "$retired_unit" 2>/dev/null \
    || retry "$retired_unit is still enabled after retirement"
done
systemctl enable --now club-arena-verify.timer \
  || retry 'could not activate the recovery verification timer'
systemctl is-enabled club-arena-verify.timer | grep -qx enabled \
  || retry 'recovery verification timer is not durably enabled'
systemctl enable --now club-arena-money-health.timer \
  || retry 'could not activate the money health collection timer'
systemctl is-enabled club-arena-money-health.timer | grep -qx enabled \
  || retry 'money health collection timer is not durably enabled'
systemctl enable docker >/dev/null \
  || retry 'could not enable Docker for host boot'
systemctl is-enabled docker | grep -qx enabled \
  || retry 'Docker is not durably enabled'

cleanup_stages
trap - EXIT HUP INT TERM
echo 'installed immutable Club Arena engine control generation:' "$CONTROL_SHA"
echo "ENGINE_CONTROL_INSTALL_SHA=$CONTROL_SHA"
echo "ENGINE_CONTROL_INSTALL_GENERATION=$GENERATION_DIR"
systemctl list-timers --no-legend --no-pager 'club-arena-*' \
  || retry 'could not read the installed Club Arena timers'
