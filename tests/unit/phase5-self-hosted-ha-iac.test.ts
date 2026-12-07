import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const read = (relPath: string) => readFileSync(join(ROOT, relPath), 'utf8');

const ALL_DELIVERABLES = [
  'infra/self-hosted-db/provision-hetzner-ha.mjs',
  'infra/self-hosted-db/patroni.yml.tmpl',
  'infra/self-hosted-db/haproxy.cfg.tmpl',
  'infra/self-hosted-db/pgbouncer.ini.tmpl',
  'infra/self-hosted-db/pgbackrest.conf.tmpl',
  'infra/self-hosted-db/docker-compose.api.yml',
  'infra/self-hosted-db/Caddyfile.api',
  'infra/self-hosted-db/prometheus-alerts.yml',
  'infra/self-hosted-db/scripts/sync-storage-to-r2.mjs',
  'infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs',
  'infra/self-hosted-db/scripts/dr-restore-drill.mjs',
  'docs/OFF-SUPABASE-MIGRATION-RUNBOOK.md',
] as const;

const MJS_SCRIPTS = [
  'infra/self-hosted-db/provision-hetzner-ha.mjs',
  'infra/self-hosted-db/scripts/sync-storage-to-r2.mjs',
  'infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs',
  'infra/self-hosted-db/scripts/dr-restore-drill.mjs',
] as const;

const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ['Supabase JWT/eyJ token', /eyJhbGciOi[A-Za-z0-9_-]{20,}/],
  ['GitHub PAT', /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/],
  ['AWS/R2 Access Key literal', /\bAKIA[0-9A-Z]{16}\b/],
  ['Private key block', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['Postgres credential literal', /postgres:\/\/[^:\s]+:(?!\$\{)[^@\s]{8,}@/],
];

describe('Phase 5 Stream 3: Self-Hosted Hetzner HA + Cloudflare R2 IaC Suite', () => {
  describe('File existence, syntax, zero secrets, and zero em/en dashes', () => {
    it.each(ALL_DELIVERABLES)('%s exists and has zero em/en dashes or embedded secrets', (rel) => {
      const fullPath = join(ROOT, rel);
      expect(existsSync(fullPath), `${rel} must exist`).toBe(true);
      const content = read(rel);
      expect(content.length).toBeGreaterThan(100);
      expect(content.includes('\u2014'), `${rel} must not contain em dashes`).toBe(false);
      expect(content.includes('\u2013'), `${rel} must not contain en dashes`).toBe(false);

      for (const [label, regex] of SECRET_PATTERNS) {
        expect(regex.test(content), `${rel} matched forbidden secret pattern: ${label}`).toBe(
          false
        );
      }
    });

    it.each(MJS_SCRIPTS)('%s passes node --check syntax validation', (rel) => {
      const fullPath = join(ROOT, rel);
      expect(() =>
        execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' })
      ).not.toThrow();
    });
  });

  describe('provision-hetzner-ha.mjs fail-closed dry-run & firewall invariants', () => {
    const scriptPath = join(ROOT, 'infra/self-hosted-db/provision-hetzner-ha.mjs');

    it('defaults to --dry-run, exits 0, targets ash and smarter-poker-internal (10.0.0.0/16), and blocks public 5432', () => {
      const res = spawnSync(process.execPath, [scriptPath, '--json'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH || '' },
      });
      expect(res.status, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.mode).toBe('dry-run');
      expect(parsed.apiCallsMade).toBe(0);
      expect(parsed.plan.location).toBe('ash');
      expect(parsed.plan.network.name).toBe('smarter-poker-internal');
      expect(parsed.plan.network.cidr).toBe('10.0.0.0/16');

      const serverNames = parsed.plan.servers.map((s: { name: string }) => s.name);
      expect(serverNames).toEqual(['sp-db-primary', 'sp-db-standby', 'sp-db-witness']);

      for (const fw of parsed.plan.firewalls) {
        expect(fw.publicPort5432Blocked).toBe(true);
        for (const rule of fw.rules) {
          const isPublic =
            rule.source_ips.includes('0.0.0.0/0') || rule.source_ips.includes('::/0');
          if (isPublic) {
            expect(['5432', '5000', '5001', '6543', '8008', '2379-2380']).not.toContain(rule.port);
          }
        }
      }
    });

    it('fails closed when --execute is passed without HCLOUD_TOKEN', () => {
      const res = spawnSync(process.execPath, [scriptPath, '--execute'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH || '' },
      });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('HCLOUD_TOKEN');
    });
  });

  describe('Database HA, Proxy, Pooler, Backup, Gateway, and Alerting templates', () => {
    it('patroni.yml.tmpl enforces PG17 tuning, logical WAL, SSL, extensions, and idle tx timeout', () => {
      const patroni = read('infra/self-hosted-db/patroni.yml.tmpl');
      expect(patroni).toContain('shared_buffers: 32GB');
      expect(patroni).toContain('effective_cache_size: 96GB');
      expect(patroni).toContain('work_mem: 32MB');
      expect(patroni).toContain('maintenance_work_mem: 2GB');
      expect(patroni).toContain('max_connections: 300');
      expect(patroni).toContain('wal_level: logical');
      expect(patroni).toContain('idle_in_transaction_session_timeout: 30000');
      expect(patroni).toContain('shared_preload_libraries: pg_stat_statements,pg_cron');
      expect(patroni).toContain('ssl: on');
      expect(patroni).toContain('pgbackrest --stanza=smarter-poker-prod archive-push %p');
    });

    it('haproxy.cfg.tmpl routes :5000 to /primary and :5001 to /replica', () => {
      const haproxy = read('infra/self-hosted-db/haproxy.cfg.tmpl');
      const rwBlock = haproxy.slice(
        haproxy.indexOf('listen postgres_rw'),
        haproxy.indexOf('listen postgres_ro')
      );
      const roBlock = haproxy.slice(haproxy.indexOf('listen postgres_ro'));

      expect(rwBlock).toContain(':5000');
      expect(rwBlock).toContain('option httpchk GET /primary');
      expect(roBlock).toContain(':5001');
      expect(roBlock).toContain('option httpchk GET /replica');
    });

    it('pgbouncer.ini.tmpl configures transaction pooling on :6543, pool limits, and TLS', () => {
      const pgb = read('infra/self-hosted-db/pgbouncer.ini.tmpl');
      expect(pgb).toContain('listen_port = 6543');
      expect(pgb).toContain('pool_mode = transaction');
      expect(pgb).toContain('default_pool_size = 40');
      expect(pgb).toContain('max_client_conn = 2000');
      expect(pgb).toContain('server_idle_timeout = 120');
      expect(pgb).toContain('server_lifetime = 3600');
      expect(pgb).toContain('client_tls_sslmode = require');
      expect(pgb).toContain('server_tls_sslmode = require');
    });

    it('pgbackrest.conf.tmpl enforces AES-256-CBC encryption and S3/R2 archiving', () => {
      const pgb = read('infra/self-hosted-db/pgbackrest.conf.tmpl');
      expect(pgb).toContain('repo1-type=s3');
      expect(pgb).toContain('repo1-cipher-type=aes-256-cbc');
      expect(pgb).toContain('repo1-retention-full=14');
      expect(pgb).toContain('compress-type=zst');
      expect(pgb).toContain('repo1-s3-endpoint=${R2_S3_ENDPOINT}');
    });

    it('docker-compose.api.yml and Caddyfile.api wire GoTrue, PostgREST, and Realtime behind sb.smarter.poker', () => {
      const compose = read('infra/self-hosted-db/docker-compose.api.yml');
      const caddy = read('infra/self-hosted-db/Caddyfile.api');
      expect(compose).toContain('GOTRUE_JWT_SECRET: "${JWT_SECRET}"');
      expect(compose).toContain('GOTRUE_SMTP_HOST: "${SMTP_HOST}"');
      expect(compose).toContain('PGRST_DB_URI:');
      expect(compose).toContain(':6543/postgres');
      expect(compose).toContain('supabase/realtime');
      expect(caddy).toContain('sb.smarter.poker');
      expect(caddy).toContain('/auth/v1/*');
      expect(caddy).toContain('/rest/v1/*');
      expect(caddy).toContain('/realtime/v1/*');
    });

    it('prometheus-alerts.yml defines all 6 required HA and backup alerts', () => {
      const alerts = read('infra/self-hosted-db/prometheus-alerts.yml');
      for (const alertName of [
        'PatroniFailoverDetected',
        'PostgresReplicationLagHigh',
        'PostgresDiskUsageHigh',
        'PostgresIdleInTransactionLong',
        'PgBouncerPoolSaturationHigh',
        'PgBackRestArchiveStale',
      ]) {
        expect(alerts).toContain(`alert: ${alertName}`);
      }
    });
  });

  describe('Operational scripts fail-closed --dry-run defaults', () => {
    it.each([
      'infra/self-hosted-db/scripts/sync-storage-to-r2.mjs',
      'infra/self-hosted-db/scripts/cutover-verify-and-sync-sequences.mjs',
      'infra/self-hosted-db/scripts/dr-restore-drill.mjs',
    ])('%s exits 0 in default --dry-run mode and fails closed on --execute without env', (rel) => {
      const fullPath = join(ROOT, rel);

      const dryRunRes = spawnSync(process.execPath, [fullPath, '--json'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH || '' },
      });
      expect(dryRunRes.status, dryRunRes.stderr).toBe(0);
      const parsed = JSON.parse(dryRunRes.stdout);
      expect(parsed.mode).toBe('dry-run');

      const execRes = spawnSync(process.execPath, [fullPath, '--execute'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH || '' },
      });
      expect(execRes.status).not.toBe(0);
    });
  });

  describe('Runbook path integrity', () => {
    it('every backticked repo path cited in docs/OFF-SUPABASE-MIGRATION-RUNBOOK.md exists', () => {
      const runbook = read('docs/OFF-SUPABASE-MIGRATION-RUNBOOK.md');
      const pathRef = /`((?:infra|docs|scripts|tests|server|\.github)\/[^`\s]+)`/g;
      const matches = [...runbook.matchAll(pathRef)];
      expect(matches.length).toBeGreaterThan(5);
      for (const m of matches) {
        const cited = m[1].replace(/[),.;]+$/, '');
        expect(existsSync(join(ROOT, cited)), `Cited path ${cited} must exist`).toBe(true);
      }
    });
  });
});
