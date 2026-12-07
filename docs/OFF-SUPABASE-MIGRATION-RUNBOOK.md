# Off-Supabase Self-Hosted Hetzner HA + Cloudflare R2 Migration Runbook

This runbook defines the end-to-end 6-stage migration of Smarter.Poker (Club Arena + World Hub) off managed Supabase onto a self-hosted PostgreSQL 17 High-Availability cluster in Hetzner Cloud Ashburn, VA (`ash`) paired with Cloudflare R2 for encrypted WAL backups and zero-egress object storage.

All IaC templates and operational CLIs referenced below live under `infra/self-hosted-db/`. Every operational script defaults fail-closed to `--dry-run`.

---

## 1. Architecture Summary

- **Region & Private VLAN**: Hetzner Cloud `ash` (Ashburn, VA), co-located with `ca-engine` on the existing private network `smarter-poker-internal` (`10.0.0.0/16`).
- **Database HA Tier**: Two dedicated NVMe nodes (`sp-db-primary` at `10.0.10.11`, `sp-db-standby` at `10.0.10.12`) managed by Patroni + etcd3 quorum (`sp-db-witness` at `10.0.10.13`) in a Hetzner `spread` placement group.
- **Read/Write Split & Pooling**:
  - HAProxy (`infra/self-hosted-db/haproxy.cfg.tmpl`): `:5000` routes to Patroni `/primary` (RW for `ca-engine` and transactional writes); `:5001` routes to Patroni `/replica` (RO for Admin, Leaderboards, Digests, and World Hub reads). Automatic failover completes in under 15 seconds.
  - PgBouncer (`infra/self-hosted-db/pgbouncer.ini.tmpl`): Transaction-mode pooling on `:6543` (`default_pool_size = 40`, `max_client_conn = 2000`) and session-mode pooling on `:5432` for migrations and advisory locks.
- **Stateless API Gateway**: `infra/self-hosted-db/docker-compose.api.yml` + `infra/self-hosted-db/Caddyfile.api` running GoTrue (Auth with preserved `${JWT_SECRET}`), PostgREST (via PgBouncer `:6543`), and lean Realtime behind Caddy TLS (`sb.smarter.poker`).
- **Backups & Storage**:
  - Continuous encrypted WAL archiving + daily full/diff backups to Cloudflare R2 via `infra/self-hosted-db/pgbackrest.conf.tmpl` (`aes-256-cbc`, `compress-type=zst`, `repo1-retention-full=14`).
  - Zero-egress media/asset storage on Cloudflare R2 synchronized via `infra/self-hosted-db/scripts/sync-storage-to-r2.mjs`.
- **Network Security**: Public TCP `:5432`, `:5000`, `:5001`, `:6543`, `:8008`, `:2379-2380` are completely blocked by `sp-db-nodes-fw` and `sp-api-gateway-fw` in `infra/self-hosted-db/provision-hetzner-ha.mjs`. Only HTTPS (`:443`) and ACME HTTP-01 (`:80`) are open publicly on the Caddy API gateway.

---

## 2. Hetzner Ashburn Hardware Shopping List & Monthly Cost Table

| Role                                                    | Hostname        | Private IP   | Hetzner Type        | Specs                                               | Storage                                 | Est. Monthly Cost (USD) |
| ------------------------------------------------------- | --------------- | ------------ | ------------------- | --------------------------------------------------- | --------------------------------------- | ----------------------- |
| Primary PostgreSQL 17                                   | `sp-db-primary` | `10.0.10.11` | `ccx53`             | 32 dedicated vCPU, 128 GB RAM                       | 600 GB local NVMe + 1000 GB NVMe Volume | $289 + $52 = $341       |
| Hot-Standby PostgreSQL 17                               | `sp-db-standby` | `10.0.10.12` | `ccx53`             | 32 dedicated vCPU, 128 GB RAM                       | 600 GB local NVMe + 1000 GB NVMe Volume | $289 + $52 = $341       |
| Patroni Witness + Prometheus                            | `sp-db-witness` | `10.0.10.13` | `cpx11` (or `cx23`) | 2 vCPU, 2-4 GB RAM                                  | 40 GB NVMe                              | $6                      |
| Stateless API Gateway (Caddy/GoTrue/PostgREST/Realtime) | `sp-api-gw-1`   | `10.0.10.20` | `ccx23`             | 4 dedicated vCPU, 16 GB RAM                         | 160 GB NVMe                             | $36                     |
| Cloudflare R2 (WAL Backups + Media Buckets)             | R2 Global       | N/A          | Standard Storage    | Zero egress, AES-256-CBC backups + immutable assets | ~2 TB estimated                         | $30                     |
| **Total Self-Hosted Production HA**                     |                 |              |                     | **64 dedicated DB vCPU, 256 GB RAM HA**             | **2 TB+ NVMe + R2**                     | **~$754 / mo**          |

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

### Stage 1: Provision Hetzner HA Cluster & Firewalls (Zero Production Impact)

1. Validate provisioning plan in fail-closed dry-run mode:
   ```bash
   node infra/self-hosted-db/provision-hetzner-ha.mjs --dry-run --json
   ```
2. Execute provisioning with `HCLOUD_TOKEN` and explicit `OPS_ADMIN_CIDR`:
   ```bash
   HCLOUD_TOKEN=... OPS_ADMIN_CIDR=... node infra/self-hosted-db/provision-hetzner-ha.mjs --execute
   ```
3. Verify firewall rules block public `:5432` and allow `:5432`, `:5000`, `:5001`, `:6543`, `:8008`, `:2379-2380` exclusively inside `10.0.0.0/16`.

### Stage 2: Bootstrap Patroni PG17, HAProxy, PgBouncer, pgBackRest & Prometheus

1. Render and deploy `infra/self-hosted-db/patroni.yml.tmpl` onto `sp-db-primary` and `sp-db-standby` using `envsubst`.
2. Initialize etcd3 quorum across `10.0.10.11`, `10.0.10.12`, and `10.0.10.13` and verify `patronictl list` reports 1 Leader + 1 Sync Standby.
3. Deploy `infra/self-hosted-db/haproxy.cfg.tmpl` and verify `:5000` routes to `/primary` and `:5001` routes to `/replica`.
4. Deploy `infra/self-hosted-db/pgbouncer.ini.tmpl` (`:6543` transaction mode + `:5432` session mode).
5. Deploy `infra/self-hosted-db/pgbackrest.conf.tmpl`, run `pgbackrest --stanza=smarter-poker-prod stanza-create`, and verify an initial full backup + WAL push to Cloudflare R2.
6. Load `infra/self-hosted-db/prometheus-alerts.yml` onto `sp-db-witness` and verify Alertmanager routing.

### Stage 3: Schema, Extensions & Logical Replication Seeding

1. Apply the full schema baseline (including `auth`, `public`, `storage`, `pg_stat_statements`, `pg_cron`) onto Hetzner Primary.
2. Create logical replication publication on Supabase (`CREATE PUBLICATION sp_cutover_pub FOR ALL TABLES;`) and subscription on Hetzner Primary (`CREATE SUBSCRIPTION sp_hetzner_cutover_sub ...`).
3. Monitor initial table sync until all tables enter `streaming` state and replication lag approaches 0 bytes.
4. Deploy stateless API gateway (`infra/self-hosted-db/docker-compose.api.yml` + `infra/self-hosted-db/Caddyfile.api`) and run read-only shadow verification against `sb.smarter.poker`.

### Stage 4: Monthly Partitioning Plan (High-Growth Tables)

Prepare monthly declarative range partitioning (`PARTITION BY RANGE (created_at)`) on high-churn append-only tables (`hand_histories`, `chip_ledger` archive views, telemetry logs) using `pg_cron` pre-creation jobs:

1. Pre-create monthly partitions 3 months ahead (`YYYY_MM` naming, e.g., `hand_histories_2026_12`, `hand_histories_2027_01`).
2. Attach local B-tree indexes per partition (`(table_id, created_at DESC)`, `(user_id, created_at DESC)`).
3. Schedule monthly `pg_cron` maintenance at `02:00 UTC` on the 1st of each month to create future partitions and detach cold partitions (> 12 months) for Parquet/R2 archival without table-wide vacuum stalls.
4. Keep active hot window (current + previous 2 months) resident in 128 GB RAM / 32 GB `shared_buffers` for sub-millisecond reads.

### Stage 5: Pre-Cutover Storage Sync & Zero-Trust DR Drill

1. Complete final incremental Cloudflare R2 storage sync with SHA-256 parity verification:
   ```bash
   node infra/self-hosted-db/scripts/sync-storage-to-r2.mjs --execute
   ```
2. Run the zero-trust DR restore drill to prove R2 backups can restore cleanly before cutover:
   ```bash
   node infra/self-hosted-db/scripts/dr-restore-drill.mjs --dry-run
   HCLOUD_TOKEN=... R2_BACKUP_BUCKET=... node infra/self-hosted-db/scripts/dr-restore-drill.mjs --execute
   ```

### Stage 6: 04:00 CST Production Cutover & 48-Hour Reverse-Replication Rollback

#### 04:00-04:05 America/Chicago Cutover Window

1. **03:58 CST**: Standard last-hand maintenance notice runs (consistent with `docs/ENGINE-RELEASE-RUNBOOK.md`).
2. **04:00 CST**: `ca-engine` enters maintenance pause and flushes all in-flight table writes. Set Supabase source read-only (`ALTER SYSTEM SET default_transaction_read_only = on; SELECT pg_reload_conf();`).
3. **04:01 CST**: Run Stage 6 verification & sequence sync CLI:
   ```bash
   node infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs --dry-run
   SOURCE_SUPABASE_DB_URL=... TARGET_HETZNER_DB_URL=... node infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs --execute
   ```
   Confirm:
   - Logical replication lag == `0` bytes.
   - All `public` and `auth` sequences synchronized via `setval`.
   - Exact row counts and financial ledger checksums match for `wallets`, `chip_ledger`, `hand_histories`, and `auth.users`.
4. **04:02 CST**: Drop forward subscription on Hetzner Primary (`DROP SUBSCRIPTION sp_hetzner_cutover_sub;`). Enable reverse logical replication publication on Hetzner Primary -> Supabase standby for the 48-hour safety window.
5. **04:03 CST**: Flip `ca-engine` DB DSN to HAProxy RW (`10.0.10.10:5000`), World Hub + PostgREST/GoTrue to PgBouncer (`:6543`) / HAProxy RO (`:5001`), and DNS `sb.smarter.poker` to the Caddy API gateway.
6. **04:04 CST**: Resume `ca-engine` tables, verify live login (zero forced logouts), verify hand settlement write + readback, and confirm Prometheus alerts are green.

#### 48-Hour Reverse-Replication Rollback Procedure

If any critical defect occurs within 48 hours of cutover:

1. Trigger maintenance pause on `ca-engine` and set Hetzner Primary to read-only.
2. Confirm reverse logical replication lag (Hetzner -> Supabase) == `0` bytes.
3. Run `cutover-verify-and-sync-sequences.mjs --execute` with `SOURCE_SUPABASE_DB_URL` and `TARGET_HETZNER_DB_URL` swapped to sync sequences and verify checksum parity back onto Supabase.
4. Point `ca-engine` and API DNS back to Supabase and resume traffic.

---

## 5. Day+7 Supabase Decommission Checklist

Execute only after 7 consecutive days of clean production operation on Hetzner HA + Cloudflare R2 and at least one post-cutover weekly DR drill pass:

- [ ] Verify 7 days of zero critical Prometheus alerts (`PatroniFailoverDetected`, `PostgresReplicationLagHigh`, `PgBackRestArchiveStale`).
- [ ] Verify at least one completed post-cutover `infra/self-hosted-db/scripts/dr-restore-drill.mjs` run with verified ledger checksums and clean VM teardown.
- [ ] Drop reverse logical replication publication (`DROP PUBLICATION sp_reverse_rollback_pub;`) on Hetzner Primary so WAL retention does not accumulate.
- [ ] Take one final archival `pg_dump` snapshot of legacy Supabase metadata and upload encrypted copy to Cloudflare R2 cold archive.
- [ ] Confirm zero live traffic on Supabase project dashboard (0 req/min on Auth, PostgREST, Realtime, Storage, and Postgres connections).
- [ ] Rotate all legacy Supabase API keys and database passwords, remove unused Supabase env vars from production secrets, and downgrade/pause the Supabase project before final deletion.
