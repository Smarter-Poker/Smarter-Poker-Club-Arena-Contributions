// LAW: A LIVE CREDENTIAL NEVER LANDS IN THIS PUBLIC REPOSITORY (2026-12-02).
//
// On 2026-08-22 (#191) the production Postgres superuser password was written
// inline in .github/workflows/run-sql.yml on main. Deleting the file (#421,
// and again after a rescue squash put it back on 2026-08-26) did not
// un-publish it: this repository is public and the value stays in history.
// Rotation closed it (no login role on PokerIQ-Production accepts it, checked
// 2026-12-02). This law makes sure the next one is refused before it lands:
//
//   - every rule in scripts/ci/live-credential-scan.mjs catches its shape and
//     lets obvious fixtures through;
//   - the August shape is refused;
//   - the whole tracked tree holds no live credential;
//   - the scanner never prints a value;
//   - the gate is wired: the pre-commit hook scans the staged change, and the
//     REQUIRED TypeScript Check refuses unless credential_gate succeeded.
//
// Every real-shaped value below is assembled at runtime so this file itself
// passes the scan.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

type Finding = { rule: string; line: number; path?: string; why?: string };
type Scanner = {
  scanText: (text: string) => Finding[];
  scanDiff: (diff: string) => Finding[];
  scanTree: (cwd?: string) => Finding[];
  RULES: { id: string }[];
};

const ROOT = resolve(process.cwd());
const SCANNER = join(ROOT, 'scripts/ci/live-credential-scan.mjs');
const load = async (): Promise<Scanner> =>
  (await import(pathToFileURL(SCANNER).href)) as unknown as Scanner;

// Opaque, production-shaped values (no fixture words), built at runtime.
const opaque = (n: number) => {
  const alphabet = 'Qm7vZ2kP9xLw4RtY8nB3hJ6cD5sF1gHqWeUiOp';
  let out = '';
  for (let i = 0; i < n; i++) out += alphabet[(i * 7 + 3) % alphabet.length];
  return out;
};
const jwt = (payload: Record<string, unknown>) =>
  [
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    opaque(43),
  ].join('.');
const REF = 'qwertyuiopasdfghjklz';

const REAL: Record<string, string> = {
  'postgres-url-with-inline-password': `psql "postgres${'://'}postgres:${opaque(17)}@db.${REF}.supabase.co:5432/postgres"`,
  'supabase-privileged-jwt': `const k = '${jwt({ iss: 'supabase', ref: REF, role: 'service_role', iat: 1700000000 })}'`,
  'supabase-secret-key': `SUPABASE_SERVICE_ROLE_KEY=sb_${'secret_'}${opaque(40)}`,
  'supabase-management-token': `token: sb${'p_'}${'9f3a7c1e5b'.repeat(4)}`,
  'github-token': `GH_PAT=gh${'p_'}${opaque(36)}`,
  'aws-access-key': `AKI${'A'}QWERTYUIOPLKJHGF`,
  'stripe-live-key': `sk_${'live_'}${opaque(30)}`,
  'resend-api-key': `re_${opaque(8)}_${opaque(24)}`,
  'anthropic-or-openai-key': `sk-${'ant-'}${opaque(40)}`,
  'slack-token': `xox${'b-'}${opaque(30)}`,
  'private-key-block': `-----BEGIN ${'PRIVATE'} KEY-----\n${opaque(64)}\n-----END PRIVATE KEY-----`,
};

const SYNTHETIC = [
  'postgres://postgres:postgres@localhost:5432/postgres',
  `postgres://postgres:fixture-password@db.${REF}.supabase.co:5432/postgres`,
  'postgresql://postgres:${{ secrets.SUPABASE_DB_PASSWORD }}@db.x.supabase.co/postgres',
  'postgres://svc:${PGPASSWORD}@pooler.supabase.com:6543/postgres',
  `postgres://user:${opaque(12)}@db.example.invalid/db`,
  `postgres://user:${opaque(12)}@private-host/db`,
  `postgres://user:${opaque(12)}@127.0.0.1:5432/db`,
  'SUPABASE_SERVICE_ROLE_KEY=sb_secret_test',
  'serviceRoleKey: sb_secret_certification',
  jwt({ iss: 'supabase', ref: REF, role: 'anon' }),
  `gh${'s_'}superSecret1234superSecret1234supe`,
  `AKI${'A'}IOSFODNN7EXAMPLE`,
  "assert(raw.startsWith('-----BEGIN PRIVATE KEY-----'))",
];

describe('a live credential never lands in this public repository', () => {
  it('has a refusing case for every rule', async () => {
    const { RULES } = await load();
    expect(Object.keys(REAL).sort()).toEqual(RULES.map((r) => r.id).sort());
  });

  it.each(Object.entries(REAL))('refuses %s', async (rule, text) => {
    const { scanText } = await load();
    expect(scanText(text).map((f) => f.rule)).toContain(rule);
  });

  it.each(SYNTHETIC)('lets an obvious fixture or reference through: %s', async (text) => {
    const { scanText } = await load();
    expect(scanText(text)).toEqual([]);
  });

  it('refuses the August 2026 run-sql.yml shape as an added line of a diff', async () => {
    const { scanDiff } = await load();
    const diff = [
      'diff --git a/.github/workflows/run-sql.yml b/.github/workflows/run-sql.yml',
      '--- /dev/null',
      '+++ b/.github/workflows/run-sql.yml',
      '@@ -0,0 +1,3 @@',
      '+name: Run SQL',
      '+on: push',
      `+      run: ${REAL['postgres-url-with-inline-password']} -f supabase/migrations/x.sql`,
    ].join('\n');
    expect(scanDiff(diff)).toEqual([
      expect.objectContaining({
        path: '.github/workflows/run-sql.yml',
        rule: 'postgres-url-with-inline-password',
        line: 3,
      }),
    ]);
  });

  it('ignores a credential a diff REMOVES (deleting one must never be blocked)', async () => {
    const { scanDiff } = await load();
    const diff = ['--- a/x.yml', '+++ b/x.yml', '@@ -3,1 +3,0 @@', `-${REAL['github-token']}`].join(
      '\n'
    );
    expect(scanDiff(diff)).toEqual([]);
  });

  it('refuses a committed env file by its path, and allows only templates', async () => {
    const { scanDiff, isCommittedEnvFile } = await load();
    for (const p of ['.env', '.env.local', '.env.check', '.env.vercel', 'server/.env.production']) {
      expect(isCommittedEnvFile(p), p).toBe(true);
    }
    for (const p of [
      '.env.example',
      'server/.env.example',
      'infra/monitoring/.env.example',
      '.env.sample',
      '.env.template',
      '.envrc',
      'docs/env.md',
    ]) {
      expect(isCommittedEnvFile(p), p).toBe(false);
    }
    // The shape history held: a committed .env.check. Refused even when its values look harmless.
    const diff = [
      '--- /dev/null',
      '+++ b/.env.check',
      '@@ -0,0 +1,1 @@',
      '+NEXT_PUBLIC_FLAG=on',
    ].join('\n');
    expect(scanDiff(diff)).toEqual([
      expect.objectContaining({ path: '.env.check', rule: 'committed-env-file' }),
    ]);
  });

  it('finds no live credential anywhere in the tracked tree', async () => {
    const { scanTree } = await load();
    expect(scanTree(ROOT)).toEqual([]);
  }, 60_000);

  it('refuses a staged credential from the command line without printing it', () => {
    const repo = mkdtempSync(join(tmpdir(), 'credential-scan-'));
    try {
      const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      git('init', '-q');
      const secret = opaque(17);
      writeFileSync(
        join(repo, 'deploy.yml'),
        `run: psql "postgres${'://'}postgres:${secret}@db.${REF}.supabase.co/postgres"\n`
      );
      git('add', 'deploy.yml');
      const run = spawnSync(process.execPath, [SCANNER, '--staged'], {
        cwd: repo,
        encoding: 'utf8',
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('deploy.yml:1');
      expect(run.stderr + run.stdout).not.toContain(secret);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('is wired into the pre-commit hook and the required TypeScript Check', () => {
    const hook = readFileSync(join(ROOT, '.husky/pre-commit'), 'utf8');
    expect(hook).toMatch(/^set -e$/m);
    expect(hook).toContain('scripts/ci/live-credential-scan.mjs" --staged');

    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const job = ci.slice(ci.indexOf('\n  credential_gate:'), ci.indexOf('\n  typecheck:'));
    expect(job).toContain('name: No live credential in the change');
    expect(job).toContain(
      "github.event_name == 'pull_request' || github.event_name == 'merge_group'"
    );
    expect(job).toContain('fetch-depth: 0');
    expect(job).toContain(
      'node scripts/ci/live-credential-scan.mjs --diff "$CI_BASE_SHA" "$CI_HEAD_SHA"'
    );

    const typecheck = ci.slice(ci.indexOf('\n  typecheck:'), ci.indexOf('\n  typecheck_compile:'));
    expect(typecheck).toContain('name: TypeScript Check');
    expect(typecheck).toMatch(/needs: \[[^\]]*\bcredential_gate\b[^\]]*\]/);
    expect(typecheck).toContain('CREDENTIAL_RESULT: ${{ needs.credential_gate.result }}');
    expect(typecheck).toContain('run: node scripts/ci/fixture-native-gate.mjs');
    const gateScript = readFileSync(join(ROOT, 'scripts/ci/fixture-native-gate.mjs'), 'utf8');
    expect(gateScript).toContain(
      "assert.equal(credentialResult, 'success', 'FIXTURE_GATE_CREDENTIAL_SCAN_REQUIRED')"
    );
  });

  it('keeps the August workflow gone', () => {
    const tracked = spawnSync('git', ['ls-files', '.github/workflows/run-sql.yml'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(tracked.stdout.trim()).toBe('');
  });
});
