# Off-Supabase Path A Turnkey Migration Runbook (OVHcloud Vint Hill, VA Bare-Metal + Hetzner Ashburn WireGuard Witness + Cloudflare R2)

This runbook defines the end-to-end 6-stage migration of Smarter.Poker (Club Arena + World Hub) off managed Supabase onto **Path A**: two dedicated OVHcloud Vint Hill, VA bare-metal NVMe PostgreSQL 17 HA servers paired with a Hetzner Cloud Ashburn, VA (`ash`) `cpx11` Patroni/etcd3 witness over an encrypted WireGuard mesh (`10.10.0.0/24`, UDP `51820`), plus Cloudflare R2 for encrypted WAL backups and zero-egress object storage.

All IaC templates and operational CLIs referenced below live under `infra/self-hosted-db/`. Every operational script defaults fail-closed to `--dry-run`.

---

## Hard Rule: No Cutover or Supabase Shutoff Without Full Validation

**Nothing is ever shut off or officially moved off of Supabase until it has been thoroughly tested and validated.**

No service (Club Arena, World Hub, Auth, PostgREST, Realtime, Storage, or Postgres) may cut over to the self-hosted cluster, and no Supabase component may be paused, downgraded, or shut off, until ALL of the following validation stages have passed and been recorded in a signed-off JSON validation receipt:

1. **Stage 1 (HA Failover + PITR Restore Drills)**: Automated Patroni leader failover (`< 15 s` promotion with zero lost committed transactions) AND a zero-trust Cloudflare R2 PITR restore drill (`infra/self-hosted-db/scripts/dr-restore-drill.mjs`) pass cleanly.
2. **Stage 2 (R2 Checksum Parity)**: Full Cloudflare R2 storage sync (`infra/self-hosted-db/scripts/sync-storage-to-r2.mjs`) completes with 0 SHA-256 mismatches across all buckets and verified CDN caching headers.
3. **Stage 3 (GoTrue / PostgREST / Auth Parity)**: Self-hosted GoTrue (`${JWT_SECRET}` preserved), PostgREST (via PgBouncer `:6543`), RLS policies, and custom SMTP (SPF/DKIM/DMARC `PASS`) pass parity tests with zero forced player logouts.
4. **Stage 4 (0-Byte Logical Replication Lag)**: Continuous logical replication from Supabase to OVHcloud Primary is in `streaming` state with verified `0` bytes replication lag.
5. **Stage 5 (Full Shadow Validation on `ca-backup` + Staging World Hub)**: End-to-end shadow traffic validation on `ca-backup` (`10.10.0.11`) and staging World Hub proves login, World Hub flows, Club Arena Cash / Lightning / Spins / MTTs, Horses, and exact financial ledger checksums (`wallets`, `chip_ledger`, `hand_histories`, `auth.users`) all pass with zero regressions.

**Fail-Closed CLI Enforcement**: `infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs` refuses `--execute` unless `--validation-receipt <path>` is supplied and every required boolean gate (`failoverDrillPassed`, `pitrRestoreDrillPassed`, `r2ParityPassed`, `authAndRlsParityPassed`, `shadowEngineAndHorsesPassed`, `shadowWorldHubPassed`, `ledgerChecksumsMatched`) is strictly `true`.

**Post-Cutover Soak Requirement**: Even after a validated cutover, Supabase remains online under 48-hour reverse logical replication and MUST NOT be shut off or decommissioned until **7 clean post-cutover days** have passed with zero critical alerts and at least one post-cutover DR restore drill pass.

---

## 1. Chosen Architecture: Path A (OVHcloud Vint Hill Bare-Metal + Hetzner Ashburn WireGuard Witness + Cloudflare R2)

### Why Path A Was Selected (and Why Hetzner Cloud Ashburn `ccx53` Was Rejected)

Live Hetzner Cloud API pricing verification for Ashburn (`ash`) showed that provisioning two `ccx53` dedicated VMs plus 2x 1 TB volumes and gateway nodes totals **`$1,521/mo`**, which is ~4x more expensive than bare-metal NVMe in Northern Virginia while offering less local NVMe capacity.

**Path A** locks in **~$300-$420/mo all-in** for far stronger hardware:

- **2x OVHcloud Vint Hill, VA Bare-Metal Servers** (`sp-db-primary`, `sp-db-standby`): each with **128 GB RAM + 2x 3.84 TB enterprise NVMe in RAID-1**, located in Vint Hill, VA (**`< 2 ms` RTT** to `ca-engine` in Hetzner Ashburn, VA).
- **1x Hetzner Cloud Ashburn `cpx11` Witness** (`sp-db-witness`, `$6/mo`): breaks etcd3/Patroni Raft quorum ties across independent providers so a single-provider outage cannot cause split-brain. Provisioned via `infra/self-hosted-db/provision-hetzner-ha.mjs` with `--witness-only`.
- **Encrypted WireGuard Mesh (`10.10.0.0/24`, UDP `51820`)**: Configured from `infra/self-hosted-db/wireguard-mesh.conf.tmpl` (`PersistentKeepalive = 25`), linking OVHcloud Vint Hill (`sp-db-primary` `10.10.0.1`, `sp-db-standby` `10.10.0.2`) with Hetzner Ashburn (`sp-db-witness` `10.10.0.3`, `ca-engine` `10.10.0.10`, `ca-backup` `10.10.0.11`).
- **Bootstrap Automation**: Each OVHcloud bare-metal Ubuntu 24.04 node is configured idempotently via `infra/self-hosted-db/bootstrap-node.sh` (verifies NVMe RAID-1 mount, installs PostgreSQL 17 + `postgresql-17-cron` + Patroni + etcd + HAProxy + PgBouncer + pgBackRest + WireGuard, enforces UFW fail-closed rules blocking public `:5432` and allowing DB/cluster ports exclusively on `wg0` `10.10.0.0/24`).
- **Read/Write Split & Pooling**:
  - HAProxy (`infra/self-hosted-db/haproxy.cfg.tmpl`): `:5000` routes to Patroni `/primary` (RW for `ca-engine` and transactional writes); `:5001` routes to Patroni `/replica` (RO for Admin, Leaderboards, Digests, and World Hub reads). Automatic failover completes in under 15 seconds.
  - PgBouncer (`infra/self-hosted-db/pgbouncer.ini.tmpl`): Transaction-mode pooling on `:6543` (`default_pool_size = 40`, `max_client_conn = 2000`) and session-mode pooling on `:5432` for migrations and advisory locks.
- **Stateless API Gateway**: `infra/self-hosted-db/docker-compose.api.yml` + `infra/self-hosted-db/Caddyfile.api` running GoTrue (Auth with preserved `${JWT_SECRET}`), PostgREST (via PgBouncer `:6543`), and lean Realtime behind Caddy TLS (`sb.smarter.poker`).
- **Backups & Storage**:
  - Continuous encrypted WAL archiving + daily full/diff backups to Cloudflare R2 via `infra/self-hosted-db/pgbackrest.conf.tmpl` (`aes-256-cbc`, `compress-type=zst`, `repo1-retention-full=14`).
  - Zero-egress media/asset storage on Cloudflare R2 synchronized via `infra/self-hosted-db/scripts/sync-storage-to-r2.mjs`.
- **Network Security**: Public TCP `:5432`, `:5000`, `:5001`, `:6543`, `:8008`, `:2379-2380` are completely blocked by UFW on OVHcloud (`infra/self-hosted-db/bootstrap-node.sh`) and by `sp-db-witness-wg-fw` in `infra/self-hosted-db/provision-hetzner-ha.mjs` (`--witness-only`). Only WireGuard UDP `:51820` (and HTTPS `:443` / ACME `:80` on the Caddy API gateway) are publicly reachable.

---

## 2. Path A Hardware Shopping List & Monthly Cost Table

| Role                                                    | Provider & Region           | Hostname        | WireGuard IP | Specs                                                 | Storage                             | Est. Monthly Cost (USD)  |
| ------------------------------------------------------- | --------------------------- | --------------- | ------------ | ----------------------------------------------------- | ----------------------------------- | ------------------------ |
| Primary PostgreSQL 17                                   | OVHcloud Vint Hill, VA      | `sp-db-primary` | `10.10.0.1`  | Bare-Metal, 128 GB RAM                                | 2x 3.84 TB Enterprise NVMe (RAID-1) | $135-$185                |
| Hot-Standby PostgreSQL 17                               | OVHcloud Vint Hill, VA      | `sp-db-standby` | `10.10.0.2`  | Bare-Metal, 128 GB RAM                                | 2x 3.84 TB Enterprise NVMe (RAID-1) | $135-$185                |
| Patroni/etcd3 Witness + Prometheus                      | Hetzner Cloud Ashburn `ash` | `sp-db-witness` | `10.10.0.3`  | `cpx11` (2 vCPU, 2 GB RAM, `smarter-poker-internal`)  | 40 GB NVMe                          | $6                       |
| Cloudflare R2 (WAL Backups + Media Buckets)             | Cloudflare R2 Global        | R2 Global       | N/A          | Standard Storage, zero egress, AES-256-CBC backups    | ~2 TB estimated                     | $24-$44                  |
| **Total Path A Production HA (Chosen)**                 | **OVHcloud + Hetzner + R2** |                 |              | **256 GB RAM Bare-Metal HA + Cross-Provider Witness** | **7.68 TB Raw NVMe RAID-1 + R2**    | **~$300-$420 / mo**      |
| _Rejected Alternative: Hetzner Cloud `ccx53` x2 + Vols_ | _Hetzner Cloud Ashburn_     | _N/A_           | _N/A_        | _2x `ccx53` + 2x 1 TB volumes (live API verified)_    | _2 TB attached volumes_             | _$1,521 / mo (Rejected)_ |

---

## 3. Pre-Flight Checklists: Cloudflare R2 & GoTrue SMTP

### 3.1 Cloudflare R2 Setup Checklist

- [ ] Create dedicated R2 bucket for pgBackRest encrypted backups (`${R2_BACKUP_BUCKET}`) with private access only and lifecycle lock matching 14-day full retention.
- [ ] Create R2 media buckets (`avatars`, `club-assets`, `hand-replays`, `media-uploads`, `tournament-banners`) behind custom domain with Cloudflare CDN caching enabled.
- [ ] Generate scoped R2 API tokens (separate read/write backup key for `pgBackRest` vs media sync key for `infra/self-hosted-db/scripts/sync-storage-to-r2.mjs`).
- [ ] Dry-run and execute storage parity sync:
  ```bash
  node infra/self-hosted-db/scripts/sync-storage-to-r2.mjs --dry-run
  node infra/self-hosted-db/scripts/sync-storage-to-r2.mjs --execute
  ```
- [ ] Confirm `Cache-Control: public, max-age=31536000, immutable` and 0 SHA-256 mismatches across all buckets.

### 3.2 GoTrue Custom SMTP (SPF / DKIM / DMARC) Checklist

- [ ] Provision production transactional SMTP relay (Postmark, Resend, or AWS SES) for `auth@smarter.poker`.
- [ ] Publish and verify DNS records on `smarter.poker`:
  - **SPF**: `v=spf1 include:<smtp-provider> ~all` (single SPF record, <= 10 DNS lookups).
  - **DKIM**: 2048-bit provider DKIM CNAME/TXT selector verified and active.
  - **DMARC**: `_dmarc.smarter.poker` set to `v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc@smarter.poker` (upgrade to `p=reject` after 7-day clean report).
- [ ] Preserve exact `${JWT_SECRET}` from Supabase inside `infra/self-hosted-db/docker-compose.api.yml` so active player sessions experience zero forced logouts at cutover.
- [ ] Send test signup, magic-link, and password-reset emails via `https://sb.smarter.poker/auth/v1/` and verify SPF/DKIM/DMARC `PASS` headers.

---

## 4. Six-Stage Migration Procedure

### Stage 1: Provision Hetzner Witness + WireGuard Mesh & Bootstrap OVHcloud Bare-Metal Nodes (Zero Production Impact)

1. Validate Hetzner Ashburn witness-only provisioning plan in fail-closed dry-run mode (plans ONLY `sp-db-witness` `cpx11` + WireGuard UDP `51820` firewall on `smarter-poker-internal` `10.0.0.0/16`, zero DB VMs/volumes):
   ```bash
   node infra/self-hosted-db/provision-hetzner-ha.mjs --witness-only --dry-run --json
   ```
2. Execute witness-only provisioning with `HCLOUD_TOKEN` and explicit `OPS_ADMIN_CIDR`:
   ```bash
   HCLOUD_TOKEN=... OPS_ADMIN_CIDR=... node infra/self-hosted-db/provision-hetzner-ha.mjs --witness-only --execute
   ```
3. On each OVHcloud Vint Hill bare-metal Ubuntu 24.04 server (`sp-db-primary` and `sp-db-standby`), validate and run `infra/self-hosted-db/bootstrap-node.sh`:
   ```bash
   bash infra/self-hosted-db/bootstrap-node.sh --role primary --dry-run
   OPS_ADMIN_CIDR=... sudo -E bash infra/self-hosted-db/bootstrap-node.sh --role primary --execute
   ```
   Repeat with `--role standby` on `sp-db-standby`.
4. Render `infra/self-hosted-db/wireguard-mesh.conf.tmpl` across `sp-db-primary` (`10.10.0.1`), `sp-db-standby` (`10.10.0.2`), `sp-db-witness` (`10.10.0.3`), `ca-engine` (`10.10.0.10`), and `ca-backup` (`10.10.0.11`). Confirm `< 2 ms` ping latency between `10.10.0.10` (`ca-engine`) and `10.10.0.1` (`sp-db-primary`).
5. Verify UFW and Hetzner firewalls block public `:5432` completely and allow DB/cluster ports exclusively over `wg0` (`10.10.0.0/24`) and `smarter-poker-internal` (`10.0.0.0/16`).

### Stage 2: Initialize Patroni PG17, HAProxy, PgBouncer, pgBackRest & Prometheus + Failover/PITR Drills

1. Verify `infra/self-hosted-db/patroni.yml.tmpl` is rendered on `sp-db-primary` and `sp-db-standby`, initialize etcd3 quorum across `10.10.0.1`, `10.10.0.2`, and `10.10.0.3`, and verify `patronictl list` reports 1 Leader + 1 Sync Standby.
2. Verify `infra/self-hosted-db/haproxy.cfg.tmpl` routes `:5000` to `/primary` and `:5001` to `/replica`, and `infra/self-hosted-db/pgbouncer.ini.tmpl` serves `:6543` transaction mode + `:5432` session mode.
3. Verify `infra/self-hosted-db/pgbackrest.conf.tmpl`, run `pgbackrest --stanza=smarter-poker-prod stanza-create`, and verify an initial full backup + WAL push to Cloudflare R2.
4. Load `infra/self-hosted-db/prometheus-alerts.yml` onto `sp-db-witness` and verify Alertmanager routing.
5. Run a live Patroni failover drill (`patronictl switchover` + simulated primary crash) and record `failoverDrillPassed: true` in the validation receipt.

### Stage 3: Schema, Extensions, Logical Replication Seeding & Auth/API Parity

1. Apply the full schema baseline (including `auth`, `public`, `storage`, `pg_stat_statements`, `pg_cron`) onto OVHcloud Primary (`10.10.0.1`).
2. Create logical replication publication on Supabase (`CREATE PUBLICATION sp_cutover_pub FOR ALL TABLES;`) and subscription on OVHcloud Primary (`CREATE SUBSCRIPTION sp_hetzner_cutover_sub ...`).
3. Monitor initial table sync until all tables enter `streaming` state and replication lag reaches `0` bytes.
4. Deploy stateless API gateway (`infra/self-hosted-db/docker-compose.api.yml` + `infra/self-hosted-db/Caddyfile.api`) and run Auth/GoTrue/PostgREST/RLS parity checks against `sb.smarter.poker`. Record `authAndRlsParityPassed: true`.

### Stage 4: Monthly Partitioning Plan (High-Growth Tables)

Prepare monthly declarative range partitioning (`PARTITION BY RANGE (created_at)`) on high-churn append-only tables (`hand_histories`, `chip_ledger` archive views, telemetry logs) using `pg_cron` pre-creation jobs:

1. Pre-create monthly partitions 3 months ahead (`YYYY_MM` naming, e.g., `hand_histories_2026_12`, `hand_histories_2027_01`).
2. Attach local B-tree indexes per partition (`(table_id, created_at DESC)`, `(user_id, created_at DESC)`).
3. Schedule monthly `pg_cron` maintenance at `02:00 UTC` on the 1st of each month to create future partitions and detach cold partitions (> 12 months) for Parquet/R2 archival without table-wide vacuum stalls.
4. Keep active hot window (current + previous 2 months) resident in 128 GB RAM / 32 GB `shared_buffers` for sub-millisecond reads.

### Stage 5: Pre-Cutover R2 Parity, Zero-Trust DR Drill & Full Shadow Validation (`ca-backup` + Staging World Hub)

1. Complete final incremental Cloudflare R2 storage sync with SHA-256 parity verification and record `r2ParityPassed: true`:
   ```bash
   node infra/self-hosted-db/scripts/sync-storage-to-r2.mjs --execute
   ```
2. Run the zero-trust DR restore drill to prove R2 backups restore cleanly before cutover and record `pitrRestoreDrillPassed: true`:
   ```bash
   node infra/self-hosted-db/scripts/dr-restore-drill.mjs --dry-run
   HCLOUD_TOKEN=... R2_BACKUP_BUCKET=... node infra/self-hosted-db/scripts/dr-restore-drill.mjs --execute
   ```
3. Run full shadow validation on `ca-backup` (`10.10.0.11`) and staging World Hub covering login, World Hub flows, Club Arena Cash / Lightning / Spins / MTTs, Horses, and ledger checksums. Record `shadowEngineAndHorsesPassed: true`, `shadowWorldHubPassed: true`, and `ledgerChecksumsMatched: true` in the JSON validation receipt.

### Stage 6: 04:00 CST Production Cutover & 48-Hour Reverse-Replication Rollback

#### 04:00-04:05 America/Chicago Cutover Window

1. **03:58 CST**: Standard last-hand maintenance notice runs (consistent with `docs/ENGINE-RELEASE-RUNBOOK.md`).
2. **04:00 CST**: `ca-engine` enters maintenance pause and flushes all in-flight table writes. Set Supabase source read-only (`ALTER SYSTEM SET default_transaction_read_only = on; SELECT pg_reload_conf();`).
3. **04:01 CST**: Run Stage 6 verification & sequence sync CLI with the signed-off `--validation-receipt`:
   ```bash
   node infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs --dry-run
   SOURCE_SUPABASE_DB_URL=... TARGET_HETZNER_DB_URL=... node infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs --execute --validation-receipt /path/to/validation-receipt.json
   ```
   Confirm:
   - Validation receipt passes all 7 required boolean checks strictly (`=== true`).
   - Logical replication lag == `0` bytes.
   - All `public` and `auth` sequences synchronized via `setval`.
   - Exact row counts and financial ledger checksums match for `wallets`, `chip_ledger`, `hand_histories`, and `auth.users`.
4. **04:02 CST**: Drop forward subscription on OVHcloud Primary (`DROP SUBSCRIPTION sp_hetzner_cutover_sub;`). Enable reverse logical replication publication on OVHcloud Primary -> Supabase standby for the 48-hour safety window.
5. **04:03 CST**: Flip `ca-engine` DB DSN to HAProxy RW over WireGuard (`10.10.0.1:5000`), World Hub + PostgREST/GoTrue to PgBouncer (`:6543`) / HAProxy RO (`:5001`), and DNS `sb.smarter.poker` to the Caddy API gateway.
6. **04:04 CST**: Resume `ca-engine` tables, verify live login (zero forced logouts), verify hand settlement write + readback, and confirm Prometheus alerts are green.

#### 48-Hour Reverse-Replication Rollback Procedure

If any critical defect occurs within 48 hours of cutover:

1. Trigger maintenance pause on `ca-engine` and set OVHcloud Primary to read-only.
2. Confirm reverse logical replication lag (OVHcloud -> Supabase) == `0` bytes.
3. Run `infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs` with `--execute --validation-receipt ...` and `SOURCE_SUPABASE_DB_URL` / `TARGET_HETZNER_DB_URL` swapped to sync sequences and verify checksum parity back onto Supabase.
4. Point `ca-engine` and API DNS back to Supabase and resume traffic.

---

## 5. Day+7 Supabase Decommission Checklist

Execute ONLY after **7 consecutive clean post-cutover days** of production operation on Path A (OVHcloud Vint Hill Bare-Metal + Hetzner Ashburn WireGuard Witness + Cloudflare R2) and at least one post-cutover weekly DR drill pass:

- [ ] Verify 7 days of zero critical Prometheus alerts (`PatroniFailoverDetected`, `PostgresReplicationLagHigh`, `PgBackRestArchiveStale`).
- [ ] Verify at least one completed post-cutover `infra/self-hosted-db/scripts/dr-restore-drill.mjs` run with verified ledger checksums and clean VM teardown.
- [ ] Drop reverse logical replication publication (`DROP PUBLICATION sp_reverse_rollback_pub;`) on OVHcloud Primary so WAL retention does not accumulate.
- [ ] Take one final archival `pg_dump` snapshot of legacy Supabase metadata and upload encrypted copy to Cloudflare R2 cold archive.
- [ ] Confirm zero live traffic on Supabase project dashboard (0 req/min on Auth, PostgREST, Realtime, Storage, and Postgres connections).
- [ ] Rotate all legacy Supabase API keys and database passwords, remove unused Supabase env vars from production secrets, and downgrade/pause the Supabase project before final deletion.
