#!/usr/bin/env bash
# THE ONE ENTRY POINT FOR UBUNTU PACKAGES IN CI (2026-11-19).
#
# On 2026-11-19 the Ubuntu mirror broke CI three ways in one day:
# archive.ubuntu.com stalled the native qualification Docker build, pinning
# azure.archive.ubuntu.com instead (#11384) failed on runners that cannot reach
# it, and the primary stalled Post-Deploy E2E's `playwright install --with-deps`
# for 20+ minutes. Mirror selection lived in fourteen workflows, the PostgreSQL
# installer and a private copy in the Dockerfile, each bounded differently or
# not at all. Every step that installs Ubuntu packages - apt directly,
# `playwright install --with-deps`, or .github/actions/install-postgres-17 -
# now comes through this file, so a fix reaches every install at once:
#
#   - a multi-host fallback mirror list, from ONE source file
#     (scripts/ci/ubuntu-apt-mirrors.txt), also used by the native image;
#   - bounded idle fetches with retries (an idle mirror fails over in 30 s) and
#     DPkg::Lock::Timeout "60";
#   - a time bound on every attempt, and a retry that starts on a different
#     mirror (the first-tried host is rotated to the back between attempts).
#
# Usage:
#   ubuntu-apt.sh setup                 select the mirror list and fetch bounds
#   ubuntu-apt.sh rotate                make the next host the first one tried
#   ubuntu-apt.sh install PKG...        setup, then apt-get update + install
#   ubuntu-apt.sh run CMD [ARG...]      setup, then CMD (e.g. npx playwright
#                                       install --with-deps chromium)
#
# Environment:
#   UBUNTU_APT_ATTEMPTS         attempts for install/run (default 3)
#   UBUNTU_APT_ATTEMPT_SECONDS  bound on each attempt (default 180; three
#                               attempts fit a ten-minute step bound)
#   UBUNTU_APT_IMAGE            1 inside a Docker build: no sudo, no Python;
#                               the image's sources read the shared list
#   UBUNTU_APT_ROOT             apt configuration root (default /etc/apt)
#   UBUNTU_APT_MIRRORS          mirror list (default: beside this file)
#   UBUNTU_APT_SUDO             command prefix for root (default: sudo unless
#                               already root)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${UBUNTU_APT_ROOT:-/etc/apt}"
mirrors="${UBUNTU_APT_MIRRORS:-$here/ubuntu-apt-mirrors.txt}"
attempts="${UBUNTU_APT_ATTEMPTS:-3}"
seconds="${UBUNTU_APT_ATTEMPT_SECONDS:-180}"
image="${UBUNTU_APT_IMAGE:-0}"
image_list="$root/ca-ubuntu-mirrors.txt"
if [ -n "${UBUNTU_APT_SUDO+set}" ]; then
  read -r -a sudo <<<"$UBUNTU_APT_SUDO"
elif [ "$(id -u)" = 0 ]; then
  sudo=()
else
  sudo=(sudo)
fi
[[ "$attempts" =~ ^[1-9][0-9]*$ ]] || { echo "::error::UBUNTU_APT_ATTEMPTS must be a positive integer." >&2; exit 2; }
[[ "$seconds" =~ ^[1-9][0-9]*$ ]] || { echo "::error::UBUNTU_APT_ATTEMPT_SECONDS must be a positive integer." >&2; exit 2; }
[ -s "$mirrors" ] || { echo "::error::The shared Ubuntu mirror list $mirrors is missing." >&2; exit 2; }

as_root() { "${sudo[@]+"${sudo[@]}"}" "$@"; }

can_run_as_root() {
  if [ "$(id -u)" = 0 ]; then
    return 0
  fi
  if [ "${#sudo[@]}" -gt 0 ] && "${sudo[@]+"${sudo[@]}"}" -n true >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

image_setup() {
  # The image has no Python: its Ubuntu sources are pointed at a mirrorlist
  # written from the shared file, weighted in file order.
  local entries
  entries="$(awk '{ sub(/#.*/, "") } NF { n++; printf "%s\tpriority:%d\n", $1, n }' "$mirrors")"
  [ "$(printf '%s\n' "$entries" | grep -c .)" -ge 2 ] || { echo "::error::$mirrors names fewer than two hosts." >&2; exit 2; }
  printf '%s\n' "$entries" > "$image_list"
  local source found=0
  for source in "$root/sources.list" "$root/sources.list.d/ubuntu.sources" "$root"/sources.list.d/*.list; do
    [ -f "$source" ] || continue
    # -i.suffix is the one in-place spelling GNU and BSD sed both accept.
    sed -E -i.ca-orig "s#https?://([a-z0-9-]+\.)*(archive|security)\.ubuntu\.com/ubuntu/?#mirror+file:/etc/apt/ca-ubuntu-mirrors.txt#g" "$source"
    rm -f "$source.ca-orig"
    ! grep -q 'mirror+file:/etc/apt/ca-ubuntu-mirrors.txt' "$source" || found=1
  done
  [ "$found" = 1 ] || { echo "::error::No Ubuntu source under $root reads the shared mirror list." >&2; exit 2; }
  mkdir -p "$root/apt.conf.d"
  printf 'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::Retries "3";\nDPkg::Lock::Timeout "60";\n' > "$root/apt.conf.d/80-ca-bounded-fetch"
  echo "Ubuntu mirror list (image): $(cut -f1 "$image_list" | paste -sd ' ' -)"
}

image_rotate() {
  [ -f "$image_list" ] || return 0
  local next
  next="$(awk -F '\t' 'NR > 1 { print $1 } NR == 1 { first = $1 } END { print first }' "$image_list" |
    awk '{ printf "%s\tpriority:%d\n", $1, NR }')"
  printf '%s\n' "$next" > "$image_list"
  echo "Ubuntu mirror rotated; now first: $(head -1 "$image_list" | cut -f1)"
}

setup() {
  if [ "$image" = 1 ]; then
    image_setup
  else
    as_root python3 "$here/ubuntu-apt-mirror.py" --root "$root" --mirrors "$mirrors"
  fi
}

rotate() {
  if [ "$image" = 1 ]; then
    image_rotate
  else
    as_root python3 "$here/ubuntu-apt-mirror.py" --root "$root" --rotate
  fi
}

# When `timeout` cuts off an unprivileged wrapper such as
# `npx playwright install --with-deps` (running as UID 1001 so browsers install
# into ~runner/.cache/ms-playwright), the wrapper dies while its root-owned
# `sudo apt-get` and `/usr/lib/apt/methods/http` children survive (unprivileged
# `timeout` gets EPERM trying to signal UID 0). Reaping those children as root,
# waiting up to 15s for dpkg/apt locks to release, and finishing interrupted
# dpkg configuration keeps Attempts 2 and 3 from failing immediately on locks.
cleanup_lingering_apt() {
  local exit_code="$1"
  local repair="${2:-1}"
  [ "$image" != 1 ] || return 0

  if [ -n "${UBUNTU_APT_REAP_HOOK:-}" ]; then
    "$UBUNTU_APT_REAP_HOOK" "$exit_code"
    return 0
  fi

  # Non-sudo test harness support: reap recorded child PIDs and wait for custom lock sentinel.
  if [ -n "${UBUNTU_APT_LINGERING_PIDFILE:-}" ] && [ -f "$UBUNTU_APT_LINGERING_PIDFILE" ]; then
    local pid
    while IFS= read -r pid; do
      [[ "$pid" =~ ^[0-9]+$ ]] || continue
      kill -TERM "$pid" >/dev/null 2>&1 || true
    done < "$UBUNTU_APT_LINGERING_PIDFILE"
    local tw=0 alive=0
    while [ "$tw" -lt 3 ]; do
      alive=0
      while IFS= read -r pid; do
        [[ "$pid" =~ ^[0-9]+$ ]] || continue
        if kill -0 "$pid" >/dev/null 2>&1; then
          alive=1
          break
        fi
      done < "$UBUNTU_APT_LINGERING_PIDFILE"
      [ "$alive" = 1 ] || break
      sleep 1
      tw=$((tw + 1))
    done
    if [ "$alive" = 1 ]; then
      while IFS= read -r pid; do
        [[ "$pid" =~ ^[0-9]+$ ]] || continue
        kill -KILL "$pid" >/dev/null 2>&1 || true
      done < "$UBUNTU_APT_LINGERING_PIDFILE"
      sleep 1
    fi
    if [ -n "${UBUNTU_APT_TEST_LOCK_FILE:-}" ]; then
      local tlw=0
      while [ "$tlw" -lt 15 ] && [ -f "$UBUNTU_APT_TEST_LOCK_FILE" ]; do
        sleep 1
        tlw=$((tlw + 1))
      done
    fi
    return 0
  fi

  [ "$root" = "/etc/apt" ] || return 0
  command -v pgrep >/dev/null 2>&1 || return 0

  local use_root=0
  if can_run_as_root; then
    use_root=1
  fi

  has_lingering_apt_procs() {
    pgrep -x 'apt-get|apt|dpkg|http|https|mirror' >/dev/null 2>&1 ||
      pgrep -f '/usr/lib/apt/methods/(http|https|mirror)' >/dev/null 2>&1
  }

  if has_lingering_apt_procs; then
    if [ "$use_root" = 1 ]; then
      as_root pkill -TERM -x 'apt-get|apt|dpkg' >/dev/null 2>&1 || true
      as_root pkill -TERM -f '/usr/lib/apt/methods/(http|https|mirror)' >/dev/null 2>&1 || true
    else
      pkill -TERM -x 'apt-get|apt|dpkg' >/dev/null 2>&1 || true
      pkill -TERM -f '/usr/lib/apt/methods/(http|https|mirror)' >/dev/null 2>&1 || true
    fi
    local w=0
    while [ "$w" -lt 3 ] && has_lingering_apt_procs; do
      sleep 1
      w=$((w + 1))
    done
    if has_lingering_apt_procs; then
      if [ "$use_root" = 1 ]; then
        as_root pkill -KILL -x 'apt-get|apt|dpkg' >/dev/null 2>&1 || true
        as_root pkill -KILL -f '/usr/lib/apt/methods/(http|https|mirror)' >/dev/null 2>&1 || true
      else
        pkill -KILL -x 'apt-get|apt|dpkg' >/dev/null 2>&1 || true
        pkill -KILL -f '/usr/lib/apt/methods/(http|https|mirror)' >/dev/null 2>&1 || true
      fi
      sleep 1
    fi
  fi

  if command -v fuser >/dev/null 2>&1; then
    local lw=0
    if [ "$use_root" = 1 ]; then
      while [ "$lw" -lt 15 ] && as_root fuser /var/lib/apt/lists/lock /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock >/dev/null 2>&1; do
        sleep 1
        lw=$((lw + 1))
      done
    else
      while [ "$lw" -lt 15 ] && fuser /var/lib/apt/lists/lock /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock >/dev/null 2>&1; do
        sleep 1
        lw=$((lw + 1))
      done
    fi
  fi

  if [ "$repair" = 1 ] && [ "$use_root" = 1 ]; then
    as_root env DEBIAN_FRONTEND=noninteractive dpkg --configure -a >/dev/null 2>&1 || true
  fi
}

reap_lingering_apt() {
  cleanup_lingering_apt "$@"
}

# One bounded attempt per mirror; a failed or timed-out attempt reaps any
# orphaned root apt/dpkg/http child holding the lock, finishes any interrupted
# package configuration, and retries starting on the next host.
attempt() {
  local n=1 status
  while :; do
    status=0
    if [ "${attempt_as_root:-0}" = 1 ]; then
      as_root timeout --kill-after=15 "$seconds" "$@" || status=$?
    else
      timeout --kill-after=15 "$seconds" "$@" || status=$?
    fi
    [ "$status" != 0 ] || return 0
    if [ "$status" = 124 ] || [ "$status" = 137 ]; then
      echo "::warning::attempt $n of $attempts exceeded ${seconds}s: $*" >&2
    else
      echo "::warning::attempt $n of $attempts failed ($status): $*" >&2
    fi
    if [ "$n" -ge "$attempts" ]; then
      cleanup_lingering_apt "$status" 0
      echo "::error::Ubuntu package install failed after $n attempts on different mirrors: $*" >&2
      return 1
    fi
    cleanup_lingering_apt "$status" 1
    rotate
    n=$((n + 1))
  done
}

command="${1:-}"
[ $# -eq 0 ] || shift
[ "${1:-}" != -- ] || shift
case "$command" in
  setup) setup ;;
  rotate) rotate ;;
  install)
    [ $# -gt 0 ] || { echo "::error::ubuntu-apt.sh install names no package." >&2; exit 2; }
    setup
    attempt_as_root=1 attempt env DEBIAN_FRONTEND=noninteractive bash -c \
      'apt-get update && apt-get install -y --no-install-recommends "$@"' \
      ubuntu-apt-install "$@"
    ;;
  run)
    [ $# -gt 0 ] || { echo "::error::ubuntu-apt.sh run names no command." >&2; exit 2; }
    setup
    attempt "$@"
    ;;
  *)
    echo "usage: ubuntu-apt.sh setup | rotate | install PKG... | run CMD [ARG...]" >&2
    exit 2
    ;;
esac
