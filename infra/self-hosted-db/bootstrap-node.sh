#!/usr/bin/env bash
# Idempotent Ubuntu 24.04 bootstrap script for OVHcloud Vint Hill, VA bare-metal
# PostgreSQL 17 HA database nodes (Path A: OVHcloud NVMe + Hetzner Ashburn
# WireGuard Witness + Cloudflare R2).
#
# Safety invariants:
# - Defaults strictly to --dry-run (zero host mutations).
# - Requires --role primary|standby.
# - Requires --execute (and root + explicit OPS_ADMIN_CIDR) to mutate host.
# - Configures UFW fail-closed: denies public TCP 5432 and allows DB/cluster
#   ports (5432, 5000, 5001, 6543, 8008, 2379, 2380) ONLY on wg0 from
#   10.10.0.0/24, plus WireGuard UDP 51820.

set -euo pipefail

ROLE=""
DRY_RUN=1
EXECUTE=0
DATA_MOUNT="${PG_DATA_MOUNT:-/var/lib/postgresql}"
WG_INTERFACE="${WG_INTERFACE:-wg0}"
WG_SUBNET="${WG_SUBNET:-10.10.0.0/24}"
WG_PORT="${WG_PORT:-51820}"
OPS_ADMIN_CIDR="${OPS_ADMIN_CIDR:-}"
TEMPLATE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat <<'EOF'
Usage: infra/self-hosted-db/bootstrap-node.sh --role <primary|standby> [options]

Options:
  --role <primary|standby>  Required node role (sp-db-primary or sp-db-standby)
  --dry-run                 Print planned actions without mutating host (default)
  --execute                 Apply packages, UFW rules, templates, and services
  --data-mount <path>       NVMe RAID-1 mount path (default: /var/lib/postgresql)
  --ops-admin-cidr <cidr>   Admin CIDR allowed for SSH port 22 (required with --execute)
  -h, --help                Show help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --role)
      [[ $# -ge 2 ]] || { echo "FAIL-CLOSED: --role requires primary or standby" >&2; exit 2; }
      ROLE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      EXECUTE=0
      shift
      ;;
    --execute)
      DRY_RUN=0
      EXECUTE=1
      shift
      ;;
    --data-mount)
      [[ $# -ge 2 ]] || { echo "FAIL-CLOSED: --data-mount requires a path" >&2; exit 2; }
      DATA_MOUNT="$2"
      shift 2
      ;;
    --ops-admin-cidr)
      [[ $# -ge 2 ]] || { echo "FAIL-CLOSED: --ops-admin-cidr requires a CIDR" >&2; exit 2; }
      OPS_ADMIN_CIDR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "FAIL-CLOSED: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$ROLE" != "primary" && "$ROLE" != "standby" ]]; then
  echo "FAIL-CLOSED: --role must be 'primary' or 'standby' (got '${ROLE:-empty}')." >&2
  exit 2
fi

NODE_NAME="sp-db-${ROLE}"
if [[ "$ROLE" == "primary" ]]; then
  NODE_WG_IP="10.10.0.1"
else
  NODE_WG_IP="10.10.0.2"
fi

run_cmd() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf '[DRY-RUN] %s\n' "$*"
  else
    printf '[EXECUTE] %s\n' "$*"
    "$@"
  fi
}

log_step() {
  printf '==> [%s] %s\n' "$NODE_NAME" "$1"
}

verify_nvme_raid1_mount() {
  log_step "Step 1: Verify NVMe RAID-1 data mount at ${DATA_MOUNT}"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[DRY-RUN] Would verify ${DATA_MOUNT} is mounted on an active NVMe RAID-1 array (/proc/mdstat or NVMe mirror)"
    return 0
  fi

  if ! mountpoint -q "$DATA_MOUNT"; then
    echo "FAIL-CLOSED: ${DATA_MOUNT} is not an active mountpoint. Mount the NVMe RAID-1 volume before running --execute." >&2
    exit 1
  fi

  if [[ -r /proc/mdstat ]] && grep -Eq 'raid1' /proc/mdstat; then
    echo "Verified active RAID-1 array in /proc/mdstat for ${DATA_MOUNT}."
  else
    echo "WARNING: /proc/mdstat does not report mdadm raid1; confirm hardware/ZFS NVMe RAID-1 before production writes." >&2
  fi
}

install_packages() {
  log_step "Step 2: Install PostgreSQL 17, postgresql-17-cron, Patroni, etcd, HAProxy, PgBouncer, pgBackRest, WireGuard"
  run_cmd apt-get update
  run_cmd apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    lsb-release \
    gettext-base \
    ufw \
    wireguard \
    wireguard-tools \
    etcd-server \
    etcd-client \
    haproxy \
    pgbouncer \
    pgbackrest \
    python3-psycopg2

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[DRY-RUN] Would configure PGDG apt repository for Ubuntu 24.04 (noble) and install postgresql-17 postgresql-17-cron patroni"
  else
    install -d /usr/share/postgresql-common/pgdg
    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
      -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list
    apt-get update
    apt-get install -y --no-install-recommends \
      postgresql-17 \
      postgresql-17-cron \
      patroni
  fi
}

configure_ufw_fail_closed() {
  log_step "Step 3: Configure UFW fail-closed (block public 5432, allow DB/cluster ports ONLY on ${WG_INTERFACE} ${WG_SUBNET}, allow UDP ${WG_PORT})"
  local ssh_cidr="${OPS_ADMIN_CIDR:-\${OPS_ADMIN_CIDR}}"

  run_cmd ufw default deny incoming
  run_cmd ufw default allow outgoing
  run_cmd ufw deny in proto tcp to any port 5432 comment "Block public PostgreSQL 5432"
  run_cmd ufw allow in proto udp to any port "${WG_PORT}" comment "WireGuard mesh UDP 51820"
  run_cmd ufw allow in from "${ssh_cidr}" to any port 22 proto tcp comment "Ops SSH restricted CIDR"

  local port
  for port in 5432 5000 5001 6543 8008 2379 2380; do
    run_cmd ufw allow in on "${WG_INTERFACE}" from "${WG_SUBNET}" to any port "${port}" proto tcp comment "Internal DB/HA port ${port} on ${WG_INTERFACE} only"
  done

  run_cmd ufw --force enable
}

render_config_templates() {
  log_step "Step 4: Render configuration templates into /etc/"
  local mappings=(
    "${TEMPLATE_DIR}/wireguard-mesh.conf.tmpl:/etc/wireguard/${WG_INTERFACE}.conf:0600"
    "${TEMPLATE_DIR}/patroni.yml.tmpl:/etc/patroni/patroni.yml:0600"
    "${TEMPLATE_DIR}/haproxy.cfg.tmpl:/etc/haproxy/haproxy.cfg:0644"
    "${TEMPLATE_DIR}/pgbouncer.ini.tmpl:/etc/pgbouncer/pgbouncer.ini:0640"
    "${TEMPLATE_DIR}/pgbackrest.conf.tmpl:/etc/pgbackrest/pgbackrest.conf:0640"
  )

  local entry src dst mode
  for entry in "${mappings[@]}"; do
    IFS=':' read -r src dst mode <<< "$entry"
    if [[ ! -f "$src" ]]; then
      echo "FAIL-CLOSED: Missing required template: ${src}" >&2
      exit 1
    fi
    if [[ "$DRY_RUN" -eq 1 ]]; then
      echo "[DRY-RUN] envsubst < ${src} > ${dst} (chmod ${mode})"
    else
      install -d "$(dirname "$dst")"
      envsubst < "$src" > "$dst"
      chmod "$mode" "$dst"
    fi
  done
}

enable_services() {
  log_step "Step 5: Enable and start HA services"
  # Patroni manages PostgreSQL 17 directly; keep stock systemd unit disabled.
  run_cmd systemctl disable --now postgresql || true
  run_cmd systemctl enable --now "wg-quick@${WG_INTERFACE}"
  run_cmd systemctl enable --now etcd
  run_cmd systemctl enable --now patroni
  run_cmd systemctl enable --now haproxy
  run_cmd systemctl enable --now pgbouncer
}

main() {
  if [[ "$EXECUTE" -eq 1 ]]; then
    if [[ "$(id -u)" -ne 0 ]]; then
      echo "FAIL-CLOSED: --execute must be run as root." >&2
      exit 1
    fi
    if [[ -z "$OPS_ADMIN_CIDR" || "$OPS_ADMIN_CIDR" == "0.0.0.0/0" || "$OPS_ADMIN_CIDR" == "::/0" ]]; then
      echo "FAIL-CLOSED: --execute requires an explicit non-public OPS_ADMIN_CIDR." >&2
      exit 1
    fi
  fi

  echo "Smarter.Poker Path A OVHcloud Bare-Metal DB Bootstrap"
  echo "  Role: ${ROLE} (${NODE_NAME} @ ${NODE_WG_IP})"
  echo "  Mode: $([[ "$DRY_RUN" -eq 1 ]] && echo 'dry-run' || echo 'execute')"
  echo "  Data Mount: ${DATA_MOUNT}"
  echo "  WireGuard: ${WG_INTERFACE} (${WG_SUBNET}, UDP ${WG_PORT})"

  verify_nvme_raid1_mount
  install_packages
  configure_ufw_fail_closed
  render_config_templates
  enable_services

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[DRY-RUN] Completed bootstrap plan for ${NODE_NAME} with zero host mutations."
  else
    echo "[EXECUTE] Bootstrap completed for ${NODE_NAME}."
  fi
}

main
