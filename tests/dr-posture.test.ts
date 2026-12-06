/**
 * DR posture stays wired (2026-09-01, audit phase 4).
 *
 * The disaster-recovery story is only real while its pieces exist and point
 * at each other. This does not touch any secret or any live system; it pins
 * that the runbook and the secret-backup script are present, name the one
 * component that lives on a single disk, and never leak a value.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { classifyChangedPaths } from '../scripts/ci/classify-ci-changes.mjs';

const root = (p: string) => resolve(__dirname, '..', p);
const RUNBOOK = 'docs/dr/RESTORE-RUNBOOK.md';
const BACKUP = 'scripts/dr/backup-engine-secrets.sh';

describe('disaster recovery is documented and wired', () => {
  it('the restore runbook exists and covers the three loss scenarios', () => {
    expect(existsSync(root(RUNBOOK))).toBe(true);
    const t = readFileSync(root(RUNBOOK), 'utf8');
    expect(t).toMatch(/engine box is gone/i);
    expect(t).toMatch(/database corruption/i);
    expect(t).toMatch(/the mac is gone/i);
    // Configuration is verifiable through the provider; a restore needs isolation.
    expect(t).toMatch(/PITR/);
    expect(t).toContain('GET /v1/projects/{ref}/database/backups');
    expect(t).toContain('Disabling these after startup is not isolation.');
    expect(t).toContain('Not a restore drill.');
    expect(t).not.toMatch(/agent cannot (?:check|toggle)|human action/i);
  });

  it('the engine-secret backup is explicit, pinned and never reads local env authority', () => {
    expect(existsSync(root(BACKUP))).toBe(true);
    const s = readFileSync(root(BACKUP), 'utf8');
    expect(s).toContain('openssl enc -aes-256-cbc');
    expect(s).toContain('.dr-backups');
    expect(s).toContain('security find-generic-password');
    expect(s).toContain('--authorized-offline-backup');
    expect(s).toContain('DR_ENGINE_SSH_KEY_FILE');
    expect(s).toContain('DR_ENGINE_HOST_KEY');
    expect(s).toContain('StrictHostKeyChecking=yes');
    expect(s).toContain('UserKnownHostsFile="$DR_TMP_DIR/known_hosts"');
    expect(s).toContain('GlobalKnownHostsFile=/dev/null');
    expect(s).toContain('IdentitiesOnly=yes');
    expect(s).not.toContain('StrictHostKeyChecking=accept-new');
    expect(s).not.toMatch(/source\s+.*\.env|hetzner_engine_key|ENGINE_HOST:-engine/);
  });

  it('.dr-backups is gitignored so an encrypted secret can never be committed', () => {
    const gi = readFileSync(root('.gitignore'), 'utf8');
    expect(gi).toMatch(/^\.dr-backups\/?$/m);
  });

  it('the runbook names the single-copy component explicitly', () => {
    const t = readFileSync(root(RUNBOOK), 'utf8');
    expect(t).toMatch(/server\/\.env/);
    expect(t).toMatch(/only one disk|single copy|Hetzner disk only/i);
  });

  it('native recovery qualification runs in the existing required accounting jobs', () => {
    for (const path of [
      'scripts/dr/native-supabase-export.py',
      'scripts/dr/build-native-export-client.py',
      'scripts/ci/test_native_supabase_export.py',
      'scripts/ci/test_launch_reporting_prearchive.py',
      'scripts/ci/fixtures/launch-reset/derived-prearchive/source-pins.json',
      'scripts/verification-harness/leaderboard-native-function-batch.mjs',
    ]) {
      expect(classifyChangedPaths([path]).server).toBe(true);
    }
    const workflow = readFileSync(root('.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toContain(
      'python3 -B -m unittest discover -s scripts/ci -p test_native_supabase_export.py'
    );
    expect(workflow).toContain('python3 -B scripts/dr/build-native-export-client.py');
    expect(workflow).toContain('pkg-config libssl-dev libzstd-dev');
    const guide = readFileSync(root('docs/dr/NATIVE-LOGICAL-EXPORT.md'), 'utf8');
    expect(guide).toContain('restore_qualified: false');
    expect(guide).toContain('pre-execution external-effect containment');
    const builder = readFileSync(root('scripts/dr/build-native-export-client.py'), 'utf8');
    expect(builder).toContain("'production_restore_qualified': False");
    expect(builder).toContain('actual-restore-qualification');
  });
});

// Exercise the actual standby shell functions with bounded command doubles.
// Hosted backup qualification separately proves the real Docker/Postgres path.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

it('recovers the same seated session across two actual WebSocket connections', () => {
  const result = spawnSync(
    process.execPath,
    ['--test', root('server/standby/player-reconnect.test.mjs')],
    { encoding: 'utf8' }
  );
  expect(result.status, result.stderr + result.stdout).toBe(0);
});

const STANDBY = 'server/standby/standby-engine.sh';
const schemaEvidenceFixture = {
  schema: 'club-arena-schema-evidence/v1',
  migrations: [['20261108041131', 'net_guarantee']],
  functions: Object.fromEntries(
    [
      'public.fn_ca_guarantee_funding(uuid)',
      'public.fn_ca_guarantee_house_supplements(uuid)',
      'public.fn_ca_fund_union_guarantee_promo_locked(uuid)',
      'public.fn_tournament_late_registration_open(uuid)',
      'public.fn_register_horse_for_tournament(uuid,uuid)',
      'public.fn_register_horse_for_tournament(uuid,uuid,boolean)',
      'public.fn_register_horse_for_tournament_to_target(uuid,uuid,boolean,bigint)',
      'smarter_private.weekly_payout_next_round()',
    ].map((signature) => [signature, 'a'.repeat(64)])
  ),
  dumpSha256: createHash('sha256').update('fixture').digest('hex'),
};
function standbyShell(body: string, files: Record<string, unknown> = {}) {
  const dir = mkdtempSync(resolve(tmpdir(), 'standby-regression-'));
  mkdirSync(resolve(dir, 'logs'));
  writeFileSync(resolve(dir, 'schema.dump'), 'fixture');
  writeFileSync(resolve(dir, 'schema-evidence.json'), JSON.stringify(schemaEvidenceFixture));
  for (const [name, value] of Object.entries(files))
    writeFileSync(resolve(dir, name), JSON.stringify(value));
  try {
    return spawnSync(
      'bash',
      [
        '-c',
        'source "$1"; STATE_DIR="$2"; LOG_DIR="$2/logs"; ' +
          // GNU date is `date` on the Backup host and `gdate` on the Ops Mac (BSD date has no -d).
          'if ! date -u -d \'-1 day\' +%s >/dev/null 2>&1 && command -v gdate >/dev/null 2>&1; then date() { gdate "$@"; }; fi; ' +
          body,
        'regression',
        root(STANDBY),
        dir,
      ],
      { encoding: 'utf8', timeout: 15000 }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const validCopy = {
  'database.json': {
    restoredAt: '2026-11-06T17:00:00Z',
    restoreErrors: 0,
    restoreValidated: true,
    schemaEvidenceValidated: true,
    schemaEvidenceSha256: createHash('sha256')
      .update(JSON.stringify(schemaEvidenceFixture))
      .digest('hex'),
    ownersSha256: createHash('sha256')
      .update(readFileSync(root('server/standby/standby-owners.sql')))
      .digest('hex'),
  },
  'seed.json': {
    cashClusterParentsValidated: true,
    authFixtureVersion: 2,
    seededAt: '2026-11-06T17:01:00Z',
    tablesFailed: 0,
  },
};

describe('the Backup Engine refuses partial restores and proves automatic recovery', () => {
  it('rejects schema drift and mismatched dump evidence', () => {
    const result = spawnSync('python3', ['-B', root('server/standby/test_schema_evidence.py')], {
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it('exports required cash cluster parents without human profile or auth data', () => {
    const result = spawnSync('python3', ['-B', root('scripts/ci/test_backup_cluster_seed.py')], {
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it('runs qualification admission regressions in the existing required DR suite', () => {
    const result = spawnSync(
      'python3',
      [
        '-B',
        '-m',
        'unittest',
        'discover',
        '-s',
        root('server/standby'),
        '-p',
        'test_qualify_tournament_freeze_fixes.py',
      ],
      { encoding: 'utf8', timeout: 15000 }
    );
    expect(result.status, result.stderr).toBe(0);
  });

  it('qualifies real sequence ownership in the required native accounting job', () => {
    const workflow = readFileSync(root('.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toContain(
      'python3 -B scripts/verification-harness/standby-sequence-owners.py --pg-bin /usr/lib/postgresql/17/bin --scratch-root'
    );
    expect(classifyChangedPaths(['server/standby/standby-owners.sql']).server).toBe(true);
    expect(
      classifyChangedPaths(['scripts/verification-harness/standby-sequence-owners.py']).server
    ).toBe(true);
  });

  it('aligns standalone sequences after owning tables without broadening grants', () => {
    const sql = readFileSync(root('server/standby/standby-owners.sql'), 'utf8');
    expect(sql).toContain("c.relkind IN ('r','p','v','m','f','S')");
    expect(sql).toContain("ORDER BY (c.relkind = 'S'), n.nspname, c.relname");
    expect(sql).toContain("WHEN 'S' THEN 'SEQUENCE'");
    expect(sql).not.toMatch(/GRANT\s/i);
  });

  it.each(['success', 'ssh-failure', 'output-failure', 'scp-failure'])(
    'retains a certificate verdict under bash errexit (%s)',
    (mode) => {
      const workflow = readFileSync(root('.github/workflows/backup-engine.yml'), 'utf8');
      const start = workflow.indexOf('          : > certificate.out');
      const end = workflow.indexOf('          exit 0', start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const body = workflow.slice(start, end);
      const result = standbyShell(`
      cd "$STATE_DIR"
      STANDBY_HOST=fixture SHA=fixture GITHUB_SHA=protected-fixture CONTROL_SHA=protected-fixture GITHUB_OUTPUT="$STATE_DIR/output"
      ssh() { printf '%s\\n' '{"reasons":["fixture_refusal"]}'; [ '${mode}' != ssh-failure ]; }
      scp() { [ '${mode}' != scp-failure ]; }
      cat() { if [ "$1" = certificate.out ] && [ '${mode}' = output-failure ]; then return 1; fi; command cat "$@"; }
      ${body}
      command cat "$GITHUB_OUTPUT" certificate.json
    `);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(mode === 'success' ? 'rc=0' : 'rc=1');
      expect(result.stdout.trim()).toMatch(/\{"reasons":\["fixture_refusal"\]\}$/);
    }
  );

  it('passes Docker a supported epoch timestamp while retaining log read failures', () => {
    const result = standbyShell(`
      docker() { [ "$1" = logs ] && [ "$2" = --since ] && [ "$3" = 1793999125 ] || return 19; echo healthy; }
      count_fatal_logs 1793999125 fixture
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('0');
  });

  it('admits only a zero-error restore with its successful seed', () => {
    expect(
      standbyShell('verify_schema_evidence() { return 0; }; assert_valid_copy', validCopy).status
    ).toBe(0);
    for (const files of [
      {},
      { ...validCopy, 'database.json': { ...validCopy['database.json'], ownersSha256: undefined } },
      {
        ...validCopy,
        'database.json': { ...validCopy['database.json'], ownersSha256: '0'.repeat(64) },
      },
      { ...validCopy, 'database.json': { ...validCopy['database.json'], restoreErrors: 7 } },
      {
        ...validCopy,
        'database.json': { ...validCopy['database.json'], schemaEvidenceValidated: undefined },
      },
      {
        ...validCopy,
        'database.json': { ...validCopy['database.json'], schemaEvidenceSha256: '0'.repeat(64) },
      },
      { ...validCopy, 'database.json': { ...validCopy['database.json'], restoreValidated: false } },
      {
        ...validCopy,
        'seed.json': { ...validCopy['seed.json'], cashClusterParentsValidated: undefined },
      },
      { ...validCopy, 'seed.json': { ...validCopy['seed.json'], authFixtureVersion: undefined } },
      { ...validCopy, 'seed.json': { ...validCopy['seed.json'], authFixtureVersion: 1 } },
      { ...validCopy, 'seed.json': { ...validCopy['seed.json'], tablesFailed: 1 } },
      {
        ...validCopy,
        'seed.json': { ...validCopy['seed.json'], seededAt: '2026-11-05T00:00:00Z' },
      },
    ])
      expect(
        standbyShell('verify_schema_evidence() { return 0; }; assert_valid_copy', files).status
      ).not.toBe(0);
  });

  it.each(['matching', 'missing', 'changed'])(
    'refresh selection binds the exact owner source (%s)',
    (mode) => {
      const workflow = readFileSync(root('.github/workflows/backup-engine.yml'), 'utf8');
      const stamp = workflow
        .split('\n')
        .find((line) => line.trimStart().startsWith('stamp=$(ssh'))!;
      const database = {
        ...validCopy['database.json'],
        ownersSha256:
          mode === 'matching'
            ? validCopy['database.json'].ownersSha256
            : mode === 'missing'
              ? undefined
              : '0'.repeat(64),
      };
      const result = standbyShell(
        `
      STANDBY_HOST=fixture
      owners_sha='${validCopy['database.json'].ownersSha256}'
      ssh() {
        local command="\${@: -1}"
        local prefix=/var/lib/club-arena-standby
        command="\${command//$prefix/$STATE_DIR}"
        bash -c "$command"
      }
      ${stamp}
      printf '%s' "$stamp"
    `,
        { ...validCopy, 'database.json': database }
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(
        mode === 'matching' ? validCopy['database.json'].restoredAt : '1970-01-01T00:00:00Z'
      );
    }
  );

  it.each(['restore', 'owners', 'role', 'lightning-role', 'content-reporter-role', 'extension'])(
    'propagates %s failure and invalidates the previous receipt even under a conditional caller',
    (fault) => {
      const result = standbyShell(
        `
      assert_isolated() { return 0; }
      log() { :; }
      psql_db() {
        case "$*" in
          *'CREATE ROLE engine_lightning_lane NOLOGIN'*) [ '${fault}' != lightning-role ] || return 19;;
          *'CREATE ROLE daily_content_reporter NOLOGIN'*) [ '${fault}' != content-reporter-role ] || return 19;;
          *'CREATE ROLE'*) [ '${fault}' != role ] || return 19;;
          *'CREATE EXTENSION'*) [ '${fault}' != extension ] || return 19;;
        esac
        case "$*" in *'select count'*) echo 4;; esac
        return 0
      }
      docker() {
        case "$*" in
          *'sha256sum /tmp/owners.sql'*) printf '%064d  /tmp/owners.sql\n' 0; return 0;;
          *'pg_restore --list'*) echo '5; 2615 2200 SCHEMA - public postgres'; return 0;;
          *'pg_restore -U'*) [ '${fault}' != restore ] || return 19;;
          *'-f /tmp/owners.sql'*) [ '${fault}' != owners ] || return 19;;
          *'CREATE EVENT TRIGGER'*) [ '${fault}' != triggers ] || return 19;;
        esac
        return 0
      }
      if cmd_restore "$STATE_DIR/schema.dump"; then exit 42; fi
      [ ! -e "$STATE_DIR/database.json" ] && [ ! -e "$STATE_DIR/seed.json" ]
    `,
        validCopy
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
    }
  );

  it.each(['checks', 'triggers'])(
    'refuses seed certification when final %s installation fails',
    (fault) => {
      const result = standbyShell(
        `
      assert_isolated() { return 0; }; log() { :; }
      mkdir "$STATE_DIR/seed"
      printf '%s' '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
      printf 'id\\n' > "$STATE_DIR/seed/public.clubs.csv"
      docker() {
        case "$*" in
          *'pg_restore'*) [ '${fault}' != checks ] || return 19;;
          *'CREATE EVENT TRIGGER'*) [ '${fault}' != triggers ] || return 19;;
        esac
        return 0
      }
      if cmd_seed "$STATE_DIR/seed"; then exit 42; fi
      [ ! -e "$STATE_DIR/seed.json" ]
    `,
        validCopy
      );
      expect(result.status, result.stderr).toBe(0);
    }
  );

  it('never starts a runtime when its copy validation fails', () => {
    const result = standbyShell(`
      assert_isolated() { return 0; }
      docker() { echo forbidden-docker-call; return 0; }
      if cmd_run 1111111111111111111111111111111111111111; then exit 42; fi
    `);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain('forbidden-docker-call');
  });

  it.each([
    ['same', '2', 'qualified', 0],
    ['different', '2', 'qualified', 1],
    ['same', '1', 'qualified', 1],
    ['same', '2', 'stale', 1],
  ])(
    'requires same container, increased restart count and exact SHA (%s/%s/%s)',
    (id, count, sha, expected) => {
      const result = standbyShell(`
      echo 0 > "$STATE_DIR/clock"
      date() { n=$(cat "$STATE_DIR/clock"); echo $((n+1)) > "$STATE_DIR/clock"; echo "$n"; }
      sleep() { :; }
      docker() { case "$*" in *RestartCount*) echo '${count}';; *) echo '${id}';; esac; }
      health() { echo '{"liveness":"ok","releaseSha":"${sha}"}'; }
      wait_auto_recovery qualified same 1 4
    `);
      expect(result.status).toBe(expected);
    }
  );

  it('refuses unreadable container logs instead of reporting zero fatal lines', () => {
    expect(standbyShell('docker() { return 19; }; count_fatal_logs 0 fixture').status).toBe(1);
    expect(
      standbyShell('docker() { echo healthy; }; count_fatal_logs 0 fixture').stdout.trim()
    ).toBe('0');
  });

  it.each([false, true])('binds the host PID signal to the exact container (%s)', (changed) => {
    const script = readFileSync(root(STANDBY), 'utf8');
    const crash = script.split("<<'PY_CRASH'\n")[1].split('\nPY_CRASH')[0];
    const program = `
import os, signal, subprocess, sys
from unittest.mock import patch
from types import SimpleNamespace
sys.argv = ['crash', 'standby', 'expected']
with patch.object(subprocess, 'run', side_effect=[SimpleNamespace(stdout='"expected" 123'), SimpleNamespace(stdout='"${changed ? 'replaced' : 'expected'}" 123')]), patch.object(os, 'pidfd_open', create=True, return_value=9), patch.object(os, 'close'), patch.object(signal, 'pidfd_send_signal', create=True) as send:
    try:
        exec(${JSON.stringify(crash)})
    except RuntimeError:
        pass
    assert send.call_count == ${changed ? 0 : 1}
`;
    const result = spawnSync('python3', ['-c', program], { encoding: 'utf8', timeout: 15000 });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it.each(['absent', 'stopped', 'daemon-failure', 'stop-failure', 'still-running'])(
    'requires a confirmed isolated stop before restore (%s)',
    (mode) => {
      const result = standbyShell(`
      docker() {
        case "$1" in
          ps) [ '${mode}' != daemon-failure ] || return 19; [ '${mode}' = absent ] || echo "$CONTAINER";;
          stop) [ '${mode}' != stop-failure ];;
          inspect) [ '${mode}' != still-running ] && echo false || echo true;;
        esac
      }
      stop_for_restore
    `);
      expect(result.status === 0).toBe(mode === 'absent' || mode === 'stopped');
    }
  );

  it('creates the isolated Lightning lane without login before restoring its schema grants', () => {
    const result = standbyShell(`
      assert_isolated() { return 0; }
      log() { :; }
      psql_db() {
        case "$*" in
          *'CREATE ROLE engine_lightning_lane NOLOGIN'*) touch "$STATE_DIR/lightning-role";;
          *'select count'*) echo 4;;
        esac
        return 0
      }
      sha256sum() { echo fixture; }
      docker() {
        case "$*" in
          *'sha256sum /tmp/owners.sql'*) printf '%064d  /tmp/owners.sql\\n' 0;;
          *'pg_restore --list'*) echo '5; 2615 2200 SCHEMA - public postgres';;
          *'pg_restore -U'*) [ -e "$STATE_DIR/lightning-role" ] || return 19;;
        esac
        return 0
      }
      cmd_restore "$STATE_DIR/schema.dump" || exit 1
      [ -e "$STATE_DIR/database.json" ]
    `);
    expect(result.status, result.stderr).toBe(0);
  });

  it('creates the isolated daily content reporter without login before restoring its schema grants', () => {
    const result = standbyShell(`
      assert_isolated() { return 0; }
      log() { :; }
      psql_db() {
        case "$*" in
          *'CREATE ROLE daily_content_reporter NOLOGIN'*) touch "$STATE_DIR/content-reporter-role";;
          *'select count'*) echo 4;;
        esac
        return 0
      }
      sha256sum() { echo fixture; }
      docker() {
        case "$*" in
          *'sha256sum /tmp/owners.sql'*) printf '%064d  /tmp/owners.sql\\n' 0;;
          *'pg_restore --list'*) echo '5; 2615 2200 SCHEMA - public postgres';;
          *'pg_restore -U'*) [ -e "$STATE_DIR/content-reporter-role" ] || return 19;;
        esac
        return 0
      }
      cmd_restore "$STATE_DIR/schema.dump" || exit 1
      [ -e "$STATE_DIR/database.json" ]
    `);
    expect(result.status, result.stderr).toBe(0);
  });

  // 2026-11-12: production gained daily_content_reporter outside the repository
  // and five Backup refreshes failed at its first GRANT. The archive's own ACL,
  // default-ACL and policy entries now say which roles must exist.
  const roleRestore = (aclSql: string[], restoreBody = 'return 0') => `
      assert_isolated() { return 0; }
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      : > "$STATE_DIR/log"; : > "$STATE_DIR/created"
      psql_db() {
        case "$*" in
          *'select rolname'*) printf '%s\\n' anon authenticated service_role postgres pg_monitor "\${EXPECTED_RESTORE_ROLES[@]}";;
          *'DO '*'CREATE ROLE'*) ;;
          *'CREATE ROLE'*) printf '%s\\n' "$*" >> "$STATE_DIR/created";;
          *'select count'*) echo 4;;
        esac
        return 0
      }
      sha256sum() { echo fixture; }
      docker() {
        case "$*" in
          *'sha256sum /tmp/owners.sql'*) printf '%064d  /tmp/owners.sql\\n' 0;;
          *'pg_restore --list'*) printf '%s\\n' '5; 2615 2200 SCHEMA - public postgres' '6; 0 0 ACL public TABLE t postgres' '7; 826 1 DEFAULT ACL public DEFAULT PRIVILEGES FOR TABLES postgres' '8; 3256 2 POLICY public t p postgres' ';9; 0 0 ACL public TABLE skipped postgres';;
          *'pg_restore --use-list /tmp/restore-roles.list'*)
            grep -c . "$STATE_DIR/restore-roles.list" > "$STATE_DIR/role-entries"
            cat <<'ACL_SQL'
${aclSql.join('\n')}
ACL_SQL
            ;;
          *'pg_restore -U'*) touch "$STATE_DIR/restore-ran"; ${restoreBody};;
        esac
        return 0
      }
      rc=0; cmd_restore "$STATE_DIR/schema.dump" >/dev/null || rc=$?
      echo "rc=$rc entries=$(cat "$STATE_DIR/role-entries" 2>/dev/null) ran=$([ -e "$STATE_DIR/restore-ran" ] && echo yes || echo no) receipt=$([ -e "$STATE_DIR/database.json" ] && echo yes || echo no)"
      echo CREATED; cat "$STATE_DIR/created"; echo LOGGED; cat "$STATE_DIR/log"
    `;
  const roleOutcome = (stdout: string) => {
    const [head, rest] = stdout.split('CREATED\n');
    const [created, logged] = rest.split('LOGGED\n');
    return { head: head.trim(), created: created.trim().split('\n').filter(Boolean), logged };
  };

  it('creates every role the archive grants to, without login or attributes, and names the unlisted ones', () => {
    const result = standbyShell(
      roleRestore(
        [
          '-- Name: TABLE t; Type: ACL; Schema: public; Owner: postgres',
          'GRANT ALL ON TABLE public.t TO anon;',
          'GRANT SELECT ON TABLE public.t TO PUBLIC;',
          'GRANT SELECT ON TABLE public.t TO pg_monitor;',
          'GRANT SELECT ON TABLE public.t TO daily_content_reporter;',
          'GRANT SELECT(id) ON TABLE public."odd TO name" TO brand_new_reader WITH GRANT OPTION;',
          'REVOKE ALL ON FUNCTION public.f(a text, b integer) FROM revoked_role;',
          'SET SESSION AUTHORIZATION grantor_role;',
          'RESET SESSION AUTHORIZATION;',
          'ALTER DEFAULT PRIVILEGES FOR ROLE default_owner IN SCHEMA public GRANT ALL ON TABLES TO default_grantee;',
          'CREATE POLICY "Allow access TO members" ON public.t FOR SELECT USING ((id = 1));',
          "CREATE POLICY p ON public.t AS RESTRICTIVE FOR SELECT TO policy_role, authenticated USING ((note = ' TO not_a_role USING ('));",
          '  TO continuation_line_role;',
        ],
        `grep -q 'CREATE ROLE brand_new_reader ' "$STATE_DIR/created" || return 19`
      )
    );
    expect(result.status, result.stderr).toBe(0);
    const { head, created, logged } = roleOutcome(result.stdout);
    // Three role-bearing entries were read; the commented one was not.
    expect(head).toBe('rc=0 entries=3 ran=yes receipt=yes');
    const names = created.map((line) => / CREATE ROLE (\S+) /.exec(line)![1]);
    expect(names).toEqual([
      'brand_new_reader',
      'default_grantee',
      'default_owner',
      'grantor_role',
      'policy_role',
      'revoked_role',
    ]);
    for (const line of created) {
      expect(line).toMatch(
        / CREATE ROLE [a-z_][a-z0-9_]* NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS$/
      );
      expect(line).not.toMatch(
        /PASSWORD|IN ROLE|ADMIN|(?<!NO)(LOGIN|SUPERUSER|CREATEDB|CREATEROLE|REPLICATION|BYPASSRLS)/
      );
    }
    for (const name of names)
      expect(logged).toContain(`restore: WARNING unlisted_role_auto_created:${name} `);
    expect(logged).not.toMatch(/auto_created:(anon|daily_content_reporter|pg_monitor|PUBLIC)/);
  });

  it.each([
    [
      'GRANT SELECT ON TABLE public.t TO "Reporter; DROP ROLE postgres";',
      '?Reporter??DROP?ROLE?postgres? ',
    ],
    ['GRANT SELECT ON TABLE public.t TO "MixedCase";', '?MixedCase?'],
    [`GRANT SELECT ON TABLE public.t TO ${'a'.repeat(64)};`, 'a'.repeat(63)],
    ['CREATE POLICY p ON public.t TO "quoted role" USING (true);', '?quoted?role?'],
  ])(
    'refuses the restore when the archive names a role outside the strict pattern (%s)',
    (sql, shown) => {
      const result = standbyShell(
        roleRestore(['GRANT ALL ON TABLE public.t TO fine_role;', sql]),
        validCopy
      );
      expect(result.status, result.stderr).toBe(0);
      const { head, created, logged } = roleOutcome(result.stdout);
      expect(head).toBe('rc=1 entries=3 ran=no receipt=no');
      for (const line of created) expect(line).toMatch(/ CREATE ROLE fine_role NOLOGIN /);
      expect(logged).toContain(`restore: database_refresh_failed:unsafe_role_name:${shown}`);
    }
  );

  it('names the missing role when the restore still stops on one', () => {
    const result = standbyShell(
      roleRestore(
        [],
        `echo 'pg_restore: error: could not execute query: ERROR:  role "unparsed_role" does not exist'; return 1`
      ),
      validCopy
    );
    expect(result.status, result.stderr).toBe(0);
    const { head, created, logged } = roleOutcome(result.stdout);
    expect(head).toBe('rc=1 entries=3 ran=yes receipt=no');
    expect(created).toEqual([]);
    expect(logged).toContain('restore: database_refresh_failed:missing_role:unparsed_role');
  });

  it('never gives a restored role a login, a password or an attribute', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    const creates = script.split('\n').filter((line) => line.includes('CREATE ROLE '));
    expect(creates).toHaveLength(2);
    for (const line of creates) {
      expect(line).toContain(' NOLOGIN');
      expect(line).not.toMatch(
        /PASSWORD|IN ROLE|ADMIN|(?<!NO)(LOGIN|SUPERUSER|CREATEDB|CREATEROLE|REPLICATION|BYPASSRLS)/
      );
    }
    expect(script).not.toMatch(/ALTER ROLE|GRANT [a-z_$"{}]+ TO /);
  });

  it('retains all ordinary schema entries and defers only pg_dump post-data checks', () => {
    const result = standbyShell(`
      assert_isolated() { return 0; }
      log() { :; }
      psql_db() { case "$*" in *'select count'*) echo 4;; esac; return 0; }
      sha256sum() { echo fixture; }
      docker() {
        case "$*" in
          *'sha256sum /tmp/owners.sql'*) printf '%064d  /tmp/owners.sql\\n' 0;;
          *'pg_restore --list'*) printf '%s\\n' '5; 2615 2200 SCHEMA - public postgres' '6; 1259 1 TABLE public existing postgres' '7; 2606 2 CHECK CONSTRAINT public existing historical_not_valid postgres' '8; 2606 3 FK CONSTRAINT public existing existing_fk postgres' '9; 0 0 COMMENT public CONSTRAINT historical_not_valid ON existing postgres';;
        esac
        return 0
      }
      cmd_restore "$STATE_DIR/schema.dump"
      cat "$STATE_DIR/restore-before-seed.list"
      echo DEFERRED
      cat "$STATE_DIR/restore-after-seed.list"
    `);
    expect(result.status, result.stderr).toBe(0);
    const [before, after] = result.stdout.split('DEFERRED');
    expect(before).toContain('8; 2606 3 FK CONSTRAINT');
    expect(before).toContain(';7; 2606 2 CHECK CONSTRAINT');
    expect(after.trim()).toBe(
      '7; 2606 2 CHECK CONSTRAINT public existing historical_not_valid postgres\n9; 0 0 COMMENT public CONSTRAINT historical_not_valid ON existing postgres'
    );
  });

  it('restores each trigger mode transactionally instead of enabling retired guards', () => {
    const seed = readFileSync(root(STANDBY), 'utf8');
    const placeholders = readFileSync(root('server/standby/standby-placeholders.sql'), 'utf8');
    for (const source of [seed, placeholders]) {
      expect(source).toContain('t.tgrelid,t.tgname,t.tgenabled');
      expect(source).toContain("WHEN 'D' THEN 'DISABLE' WHEN 'O' THEN 'ENABLE'");
      expect(source).toContain("WHEN 'R' THEN 'ENABLE REPLICA' WHEN 'A' THEN 'ENABLE ALWAYS'");
      expect(source).toContain('ALTER TABLE ONLY %s %s TRIGGER %I');
      expect(source).toContain('FROM pg_inherits i JOIN relations r');
      expect(source).not.toMatch(/ENABLE TRIGGER (ALL|USER)/);
      expect(source).toContain('ON COMMIT DROP');
    }
    expect(seed.indexOf('BEGIN;\nCREATE TEMP TABLE _seed_trigger_modes')).toBeGreaterThan(-1);
    expect(placeholders.indexOf('BEGIN;')).toBeLessThan(
      placeholders.indexOf('DISABLE TRIGGER USER')
    );
    expect(placeholders.trim().endsWith('COMMIT;')).toBe(true);
    expect(placeholders).toContain('WHERE NOT t.tgisinternal');
  });

  it('wires restore dependencies, strict errors and the actual restart mechanism into the owning route', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    expect(script).toContain('CREATE EXTENSION IF NOT EXISTS pg_cron');
    expect(script).toContain('supabase_backup_admin ca_record_gateway');
    expect(script).toContain('CREATE ROLE $role NOLOGIN');
    expect(script).toContain('--no-owner --exit-on-error');
    expect(script.indexOf('stop_for_restore || return 1')).toBeLessThan(
      script.indexOf('DROP SCHEMA IF EXISTS')
    );
    expect(script).toContain('local seed_files=("$dir/public.clubs.csv")');
    expect(script).toContain('--use-list /tmp/restore-after-seed.list --schema-only');
    expect(script).not.toContain('GRANT EXECUTE ON ALL FUNCTIONS');
    expect(script).toContain("record 'tournament_freeze_qualification_failed'");
    expect(script).toContain('$4 == "SCHEMA" && $5 == "-" && $6 == "public"');
    expect(script).toContain('--restart unless-stopped');
    expect(script).toContain('signal.pidfd_send_signal(fd, signal.SIGKILL)');
    expect(script).toContain('if binding() != (expected, pid):');
    expect(script).not.toContain('process.kill(1');
    expect(script).not.toContain('docker start "$CONTAINER"');
    expect(script).toContain("record 'restarted_during_soak'");
    const workflow = readFileSync(root('.github/workflows/backup-engine.yml'), 'utf8');
    expect(workflow).toContain('REFRESH_RESULT: ${{ needs.refresh.result }}');
    expect(workflow).toContain('if [ "$REFRESH_RESULT" != success ]; then');
    expect(workflow).toContain('database_refresh_failed');
    expect(workflow).toContain(
      'name: Publish the verdict on the exact commit\n        if: always()'
    );
    expect(workflow).toContain('restoreValidated');
    expect(workflow).toContain('sha256sum server/standby/standby-owners.sql');
    expect(workflow).toContain('ownersSha256');
    expect(workflow).toContain('tablesFailed');
  });
});

describe('standby seat proof observes the protected interval', () => {
  for (const trial of ['swap', 'break']) {
    it.each([
      'legitimate-boundary-activity',
      'frozen-mutation',
      'unreadable',
      'different-window',
      'early-thaw',
      'receipt-refused',
      'arbitrary-owner',
      'semantic-change',
      'second-rotation',
      'tail-incomplete',
      'tail-foreign',
      'tail-malformed',
      'tail-early-unfrozen',
      'tail-seat-mutation',
      'tail-missing',
      'tail-clock-crossing',
      'tail-foreign-boundary',
      ...(trial === 'swap'
        ? [
            'process-restart',
            'delayed-first-tail',
            'delayed-first-incomplete',
            'delayed-first-foreign',
            'delayed-first-window',
          ]
        : []),
    ])(`${trial} refuses invalid frozen evidence (%s)`, (mode) => {
      const sha = 'a'.repeat(40);
      const frozen = {
        frozen: true,
        evidenceKind: 'active',
        observedAt: '2026-11-06T22:13:12.000+00:00',
        observationStartedAt: '2026-11-06T22:13:12.000+00:00',
        token: '1135e041-af7d-417b-9121-32e30090652a',
        declaredBy: trial === 'swap' ? 'bbbbbbbb' : sha.slice(0, 8),
        phase: 'counting_down',
        announcedAt: '2026-11-06T22:11:11.748+00:00',
        reason: 'urgent',
        startedAt: '2026-11-06T22:13:11.748+00:00',
        releaseAt: '2026-11-06T22:18:11.748+00:00',
        count: 1,
        fingerprint: 'b'.repeat(32),
      };
      const successor =
        trial === 'swap'
          ? {
              ...frozen,
              token: '2135e041-af7d-417b-9121-32e30090652a',
              declaredBy: sha.slice(0, 8),
            }
          : frozen;
      const tail = {
        ...successor,
        evidenceKind: 'certified_tail',
        phase: null,
        reason: null,
        observedAt: '2026-11-06T22:16:42.000+00:00',
        activeReleaseAt: successor.releaseAt,
        tailContractVersion: 3,
        tailComplete: true,
        tailRequiredSteps: true,
      };
      const badTail =
        mode === 'tail-clock-crossing'
          ? {
              ...tail,
              activeReleaseAt: null,
              observationStartedAt: '2026-11-06T22:18:11.000+00:00',
              observedAt: '2026-11-06T22:18:12.000+00:00',
            }
          : mode === 'tail-foreign-boundary'
            ? { ...tail, activeReleaseAt: '2026-11-06T22:19:11.748+00:00' }
            : mode === 'tail-incomplete'
              ? { ...tail, tailRequiredSteps: false }
              : mode === 'tail-foreign'
                ? { ...tail, token: '4135e041-af7d-417b-9121-32e30090652a' }
                : mode === 'tail-malformed'
                  ? { ...tail, tailComplete: 'true' }
                  : mode === 'tail-early-unfrozen'
                    ? { ...tail, frozen: false }
                    : mode === 'tail-seat-mutation'
                      ? { ...tail, fingerprint: 'f'.repeat(32) }
                      : { ...tail, evidenceKind: 'absent', token: null };
      const changed = { ...successor, fingerprint: 'c'.repeat(32) };
      const different = { ...successor, startedAt: '2026-11-06T22:13:12.748+00:00' };
      const arbitrary = { ...successor, declaredBy: 'cccccccc' };
      const semantic = { ...successor, reason: 'other' };
      const rotated = { ...successor, token: '3135e041-af7d-417b-9121-32e30090652a' };
      const thawed = {
        ...changed,
        frozen: false,
        observedAt: '2026-11-06T22:18:12.000+00:00',
        token: null,
        startedAt: null,
        releaseAt: null,
      };
      const result = standbyShell(`
        source '${root('server/standby/standby-trials.sh')}'
        cmd_run() { :; }; cmd_build() { :; }; wait_live() { :; }; wait_dealing() { :; }; wait_pretrial_dealing() { :; }
        maintenance_field() { echo 0; }
        health() { echo '${JSON.stringify({ releaseSha: sha, version: sha.slice(0, 8), instanceId: 'candidate-instance', liveness: 'ok', handsInFlightTotal: 0, maintenance: { unparkedTables: 0 } })}'; }
        sleep() { :; }; docker() { if [ "$1" = inspect ]; then case "$*" in *'.Id'*) local n=0; [ ! -f "$STATE_DIR/inspect" ] || n=$(cat "$STATE_DIR/inspect"); echo $((n+1)) > "$STATE_DIR/inspect"; if [ '${mode}' = process-restart ] && [ "$n" -gt 0 ]; then echo '${'d'.repeat(64)} ${sha} true 1'; else echo '${'d'.repeat(64)} ${sha} true 0'; fi;; *) echo '${sha}';; esac; fi; }
        # Old proof would compare a pre-announcement A against post-thaw C.
        seat_fingerprint() { echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; }
        request_break() { echo 0 > "$STATE_DIR/sample"; }
        psql_db() {
          case "$*" in *'-v version='*) [ '${mode}' = receipt-refused ] && echo f || echo t; return 0;; esac
          local n; n=$(cat "$STATE_DIR/sample"); n=$((n+1)); echo "$n" > "$STATE_DIR/sample"
          if [ '${mode}' = unreadable ]; then return 19; fi
          if [ "$n" -eq 2 ]; then
            case '${mode}' in
              delayed-first-tail) printf '%s' '${JSON.stringify(tail)}'; return 0;;
              delayed-first-incomplete) printf '%s' '${JSON.stringify({ ...tail, tailComplete: false })}'; return 0;;
              delayed-first-foreign) printf '%s' '${JSON.stringify({ ...tail, declaredBy: 'cccccccc' })}'; return 0;;
              delayed-first-window) printf '%s' '${JSON.stringify({ ...tail, releaseAt: '2026-11-06T22:19:11.748+00:00' })}'; return 0;;
              frozen-mutation) printf '%s' '${JSON.stringify(changed)}'; return 0;;
              different-window) printf '%s' '${JSON.stringify(different)}'; return 0;;
              arbitrary-owner) printf '%s' '${JSON.stringify(arbitrary)}'; return 0;;
              semantic-change) printf '%s' '${JSON.stringify(semantic)}'; return 0;;
              early-thaw) printf '%s' '${JSON.stringify(thawed)}'; return 0;;
            esac
          fi
          if [ "$n" -eq 3 ] && [ '${mode}' = second-rotation ]; then printf '%s' '${JSON.stringify(rotated)}'; return 0; fi
          if [ "$n" -eq 3 ]; then
            case '${mode}' in tail-*) printf '%s' '${JSON.stringify(badTail)}';; *) printf '%s' '${JSON.stringify(tail)}';; esac
            return 0
          fi
          if [ "$n" -gt 1 ] && [ "$n" -lt 4 ]; then printf '%s' '${JSON.stringify(successor)}'; return 0; fi
          if [ "$n" -ge 4 ]; then printf '%s' '${JSON.stringify(thawed)}'; else printf '%s' '${JSON.stringify(frozen)}'; fi
        }
        trial_${trial} '${sha}' '${sha}'
      `);
      // Break has no engine boot and can legitimately release on its second sample.
      const passing =
        mode === 'legitimate-boundary-activity' ||
        mode === 'delayed-first-tail' ||
        mode === 'tail-clock-crossing' ||
        (trial === 'break' && mode === 'early-thaw');
      expect(result.status === 0, result.stderr + result.stdout).toBe(passing);
      if (passing) expect(result.stdout).toContain('"frozenSeatBoundary":');
      if (mode.startsWith('tail-') && !passing) {
        const verdict = JSON.parse(result.stdout.trim());
        expect(verdict.rejectedSeatObservation.observation).toEqual(badTail);
        expect(verdict.rejectedSeatObservation.reason).toContain('frozen_seat_boundary:');
      }
    });
  }
});

describe('the swap seat boundary is read after the serving engine drains', () => {
  // Run 42445553096: hand 1000165 settled 13 s after the first frozen sample
  // and moved the boundary. The release transaction stops an engine only on
  // handsInFlightTotal == 0 and unparkedTables == 0; the swap trial does too.
  it.each(['drains', 'in-flight', 'unparked', 'unreadable'])('%s', (mode) => {
    const frozen = { frozen: true, fingerprint: 'b'.repeat(32) };
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      clock=1000; echo 0 > "$STATE_DIR/polls"
      date() { echo "$clock"; }
      sleep() { clock=$((clock + 3)); }
      health() {
        local polls hands=1 unparked=0
        polls=$(($(cat "$STATE_DIR/polls") + 1)); echo "$polls" > "$STATE_DIR/polls"
        if [ '${mode}' = drains ] && [ "$polls" -gt 2 ]; then hands=0; fi
        if [ '${mode}' = unparked ]; then hands=0; unparked=1; fi
        if [ '${mode}' = unreadable ]; then echo '{"liveness":"ok"}'; return; fi
        printf '{"handsInFlightTotal":%s,"maintenance":{"unparkedTables":%s}}' "$hands" "$unparked"
      }
      frozen_seat_snapshot() { echo "snapshot after $(cat "$STATE_DIR/polls") drain reads" >> "$STATE_DIR/snaps"; echo '${JSON.stringify(frozen)}'; }
      frozen_seat_state() { echo frozen; }
      capture_frozen_seats 1060 drained || { echo "$FROZEN_SEATS_REJECTION"; cat "$STATE_DIR/snaps" 2>/dev/null >&2; exit 1; }
      cat "$STATE_DIR/snaps" >&2
    `);
    expect(result.status === 0, result.stderr + result.stdout).toBe(mode === 'drains');
    if (mode === 'drains') expect(result.stderr.trim()).toBe('snapshot after 3 drain reads');
    else {
      expect(result.stderr).not.toContain('snapshot after');
      expect(JSON.parse(result.stdout.trim()).reason).toBe('serving_engine_not_drained');
    }
  });

  it('only the swap demands the drain witness', () => {
    const script = readFileSync(root('server/standby/standby-trials.sh'), 'utf8');
    expect(script).toContain(
      'capture_frozen_seats "$((t0 + 600))" drained || { trial_verdict swap fail'
    );
  });
});

describe('standby adoption authority and timing', () => {
  it.each(['exact', 'wrong-label', 'wrong-health', 'wrong-version'])(
    'binds the controlled candidate (%s)',
    (mode) => {
      const sha = 'a'.repeat(40);
      const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      docker() { echo '${'d'.repeat(64)} ${mode === 'wrong-label' ? 'b'.repeat(40) : sha} true 0'; }
      health() { echo '${JSON.stringify({ releaseSha: mode === 'wrong-health' ? 'b'.repeat(40) : sha, version: mode === 'wrong-version' ? 'bbbbbbbb' : 'aaaaaaaa', instanceId: 'candidate-instance', liveness: 'ok' })}'; }
      # Exercise the real JSON consumer with the producer delayed.
      printf() { sleep 0.02; builtin printf "$@"; }
      swap_target_identity '${sha}'
    `);
      expect(result.status === 0, result.stderr + result.stdout).toBe(mode === 'exact');
    }
  );
  it.each([
    'recovered',
    'below-floor',
    'metric-lag',
    'stale',
    'silent',
    'stuck',
    'unknown',
    'db-error',
    'restarted',
  ])('requires open play and a fresh recorded hand before a trial (%s)', (mode) => {
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
        clock=1000
        swap_target_identity() {
          if [ '${mode}' = restarted ] && [ "$clock" -gt 1000 ]; then echo new; else echo original; fi
        }
        date() { echo "$clock"; }
        sleep() { clock=$((clock + 100)); }
        health() {
          local phase=idle hands=1
          if [ "$clock" -eq 1000 ]; then hands=0; fi
          if [ "$clock" -ge 1100 ] && { [ "$clock" -lt 1600 ] || [ '${mode}' = stuck ]; }; then phase=counting_down; fi
          if [ '${mode}' = unknown ]; then phase=invalid; fi
          if [ '${mode}' = silent ]; then hands=0; fi
          if [ '${mode}' = below-floor ]; then hands=null; fi
          if [ '${mode}' = metric-lag ]; then hands=0; fi
          printf '{"liveness":"ok","maintenance":{"phase":"%s"},"dealRate":{"handsInWindow":%s}}' "$phase" "$hands"
        }
        psql_db() {
          cat >/dev/null
          [ '${mode}' != db-error ] || return 1
          if [ "$clock" -ge 1100 ] && [ "$clock" -lt 1600 ]; then echo maintenance
          elif [ "$clock" -ge 1700 ] && [ "$3" = since=1601 ] && [ '${mode}' != stale ] && [ '${mode}' != silent ]; then echo hand
          else echo waiting; fi
        }
        wait_pretrial_dealing fixture
      `);
    expect(result.status === 0, result.stderr).toBe(
      ['recovered', 'below-floor', 'metric-lag'].includes(mode)
    );
  });

  it.each([
    'missing',
    'malformed',
    'unavailable',
    'same',
    'different',
    'rollback-failed',
    'slow-rollback',
  ])('requires the serving baseline and its applicable rehearsal (%s)', (mode) => {
    const sha = 'a'.repeat(40);
    const serving =
      ({ missing: '', malformed: 'invalid', same: sha } as Record<string, string>)[mode] ??
      'b'.repeat(40);
    const script = readFileSync(root(STANDBY), 'utf8');
    const gate = script.slice(
      script.indexOf('  # The 4 AM cutover rehearsed:'),
      script.indexOf('  # An unexpected PID1 exit')
    );
    const result = standbyShell(`
        admission() {
          sha='${sha}'; verdict=pass
          record() { echo "$1"; verdict=fail; }
          log() { echo "log:$*"; }
          mark_copy_spent() { echo "spent:$2"; }
          curl() { echo '{"releaseSha":"${serving}"}'; }
          unset -f certified_player_swap || :
          if [ '${mode}' = different ] || [ '${mode}' = rollback-failed ] || [ '${mode}' = slow-rollback ]; then
            certified_player_swap() { SWAP_ADOPTION_SECONDS=5; [ '${mode}' != slow-rollback ] || SWAP_ADOPTION_SECONDS=136; echo "$1->$2" >&2; echo '{"trial":"swap","verdict":"fail","reasons":"to_did_not_deal_after_thaw"}'; [ '${mode}' != rollback-failed ]; }
          fi
          ${gate}
          [ "$verdict" = pass ]
        }
        admission
      `);
    expect(result.status === 0).toBe(mode === 'same' || mode === 'different');
    if (mode === 'different')
      expect(result.stderr.trim().split('\n')).toEqual([
        `${sha}->${serving}`,
        `${serving}->${sha}`,
      ]);
    if (mode === 'rollback-failed') {
      expect(result.stderr.trim()).toBe(`${sha}->${serving}`);
      expect(result.stdout).toContain('rollback_rehearsal_failed_to_');
      // O30: the trial's own cause is logged and the copy is spent.
      expect(result.stdout).toContain('"cause": "to_did_not_deal_after_thaw"');
      expect(result.stdout).toMatch(
        /spent:\{"cause": "to_did_not_deal_after_thaw", "direction": "rollback"/
      );
    } else {
      expect(result.stdout).not.toContain('spent:');
    }
    // The swap runs in this shell: a slow rollback is still measured.
    if (mode === 'slow-rollback')
      expect(result.stdout).toContain('rollback_rehearsal_exceeded_reserve');
  });
  it('consumes health JSON even when the pipeline producer is delayed', () => {
    const sha = 'a'.repeat(40);
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      docker() { echo '${'d'.repeat(64)} ${sha} true 0'; }
      health() { echo '${JSON.stringify({ releaseSha: sha, version: sha.slice(0, 8), instanceId: 'candidate-instance', liveness: 'ok' })}'; }
      printf() { sleep 0.05; builtin printf "$@"; }
      swap_target_identity '${sha}'
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).instanceId).toBe('candidate-instance');
  });

  it('reports unknown and reversed observations as null', () => {
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      trial_elapsed 100 ''; echo; trial_elapsed '' 105; echo; trial_elapsed 105 100; echo; trial_elapsed 100 105
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('null\nnull\nnull\n5');
  });
});

it('table-kill compares running state and restart count separately', () => {
  const script = readFileSync(root('server/standby/standby-trials.sh'), 'utf8');
  const trial = script.slice(script.indexOf('trial_table_kill()'), script.indexOf('cmd_trial()'));
  expect(trial).toContain("docker inspect -f '{{.State.Running}}'");
  expect(trial).not.toContain('{{.State.Running}} {{.RestartCount}}');
  expect(trial).toContain('"$restarts_before" ] || reasons="$reasons,engine_process_restarted"');
});

describe('trial_swap avoids redundant container reboot only when from is clean, valid, and imaged', () => {
  it.each([
    ['already-running-healthy', true],
    ['already-running-no-healthcheck', true],
    ['unhealthy', false],
    ['restarted', false],
    ['paused', false],
    ['restarting', false],
    ['different-sha', false],
    ['stopped', false],
    ['missing-image', false],
    ['invalid-copy', false],
  ])('handles %s (reuse=%s)', (mode, shouldReuse) => {
    const from = 'a'.repeat(40);
    const to = 'b'.repeat(40);
    const inspectByMode: Record<string, string> = {
      'already-running-healthy': `${from} true false false 0 healthy`,
      'already-running-no-healthcheck': `${from} true false false 0 none`,
      unhealthy: `${from} true false false 0 unhealthy`,
      restarted: `${from} true false false 1 healthy`,
      paused: `${from} true true false 0 healthy`,
      restarting: `${from} true false true 0 healthy`,
      'different-sha': `${to} true false false 0 healthy`,
      stopped: `${from} false false false 0 healthy`,
      'missing-image': `${from} true false false 0 healthy`,
      'invalid-copy': `${from} true false false 0 healthy`,
    };
    const imageRc = mode === 'missing-image' ? 1 : 0;
    const copyRc = mode === 'invalid-copy' ? 1 : 0;
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      docker() {
        if [ "$1" = inspect ]; then echo '${inspectByMode[mode]}'; return 0; fi
        if [ "$1" = image ] && [ "$2" = inspect ]; then return ${imageRc}; fi
        return 0
      }
      assert_valid_copy() { return ${copyRc}; }
      cmd_run() { echo "cmd_run:$1" >> "$STATE_DIR/calls"; return 0; }
      wait_live() { echo "wait_live" >> "$STATE_DIR/calls"; return 1; }
      trial_verdict() { echo "verdict:$1:$2" >> "$STATE_DIR/calls"; }
      trial_swap '${from}' '${to}' || true
      cat "$STATE_DIR/calls"
    `);
    expect(result.status, result.stderr).toBe(0);
    const calls = result.stdout.trim().split('\n');
    if (shouldReuse) {
      expect(calls).not.toContain(`cmd_run:${from}`);
    } else {
      expect(calls).toContain(`cmd_run:${from}`);
    }
    expect(calls).toContain('wait_live');
  });
});

describe('standby swap acceleration eliminates dead polling and duplicate CLI spawns without weakening proofs', () => {
  it('write_env invokes supabase status exactly once to extract both keys', () => {
    const result = standbyShell(`
      DB_DIR="$STATE_DIR"
      supabase() {
        echo "call" >> "$STATE_DIR/supa-calls"
        printf 'ANON_KEY="anon-fixture-key"\\nSERVICE_ROLE_KEY="service-fixture-key"\\n'
      }
      write_env
      printf 'calls=%s\\n' "$(wc -l < "$STATE_DIR/supa-calls" | tr -d ' ')"
      grep -E '^SUPABASE_(ANON|SERVICE_ROLE)_KEY=' "$STATE_DIR/engine.env"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('calls=1');
    expect(result.stdout).toContain('SUPABASE_ANON_KEY=anon-fixture-key');
    expect(result.stdout).toContain('SUPABASE_SERVICE_ROLE_KEY=service-fixture-key');
  });

  it('uses tight polling intervals in swap/live loops while preserving soak cadence and proof bounds', () => {
    const engine = readFileSync(root('server/standby/standby-engine.sh'), 'utf8');
    const trials = readFileSync(root('server/standby/standby-trials.sh'), 'utf8');
    const waitLive = engine.slice(
      engine.indexOf('wait_live() {'),
      engine.indexOf('crash_container() {')
    );
    expect(waitLive).toContain('sleep 1');
    expect(waitLive).not.toContain('sleep 3');
    const waitAuto = engine.slice(
      engine.indexOf('wait_auto_recovery() {'),
      engine.indexOf('rehearsal_failure_detail() {')
    );
    expect(waitAuto).toContain('sleep 1');
    expect(waitAuto).not.toContain('sleep 3');
    const capture = trials.slice(
      trials.indexOf('capture_frozen_seats() {'),
      trials.indexOf('frozen_seat_receipt() {')
    );
    expect(capture).toContain('sleep 1');
    expect(capture).not.toContain('sleep 3');
    const waitDealing = trials.slice(
      trials.indexOf('wait_dealing() {'),
      trials.indexOf('request_break() {')
    );
    expect(waitDealing).toContain('sleep 1');
    expect(waitDealing).not.toContain('sleep 5');
    expect(waitDealing).toContain('(( now - start < 1200 )) || return 1');
    expect(waitDealing).toContain('(( eligible < 300 )) || return 1');
    const witness = trials.slice(
      trials.indexOf('start_player_witness() {'),
      trials.indexOf('certified_player_swap() {')
    );
    expect(witness).toContain('sleep 0.2');
    // Phase timing breakdown fields are emitted on every swap verdict.
    expect(trials).toContain('\\"secondsPretrial\\"');
    expect(trials).toContain('\\"secondsBuildTo\\"');
    expect(trials).toContain('\\"secondsWitnessStart\\"');
    expect(trials).toContain('\\"secondsPostThawDeal\\"');
  });
});

describe('reclaim_backup_disk pins fallback SHA, bounds qualification history, and caps BuildKit cache', () => {
  const CANDIDATE = 'c'.repeat(40);
  const SERVING = 'e'.repeat(40);
  const FALLBACK = 'f'.repeat(40);
  const OLD_EVICTABLE = 'a'.repeat(40);

  it('pins the 3rd fallback_sha argument, never evicts it, uses BuildKit -a --max-used-space (never --keep-storage), and logs prune stderr non-fatally', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    expect(script).toContain(
      'docker builder prune -a -f --filter "until=${BACKUP_DISK_KEEP_HOURS}h"'
    );
    expect(script).toContain(
      'docker builder prune -a -f --max-used-space "$BACKUP_BUILDER_KEEP_STORAGE"'
    );
    expect(script).not.toContain('--keep-storage');
    const result = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "image ls")
            case "$*" in
              *club-arena-engine-standby*) printf '%s\\n' club-arena-engine-standby:${OLD_EVICTABLE} club-arena-engine-standby:${FALLBACK} club-arena-engine-standby:${CANDIDATE} club-arena-engine-standby:${SERVING} ;;
              *standby-freeze*) ;;
            esac ;;
          "image inspect") echo "${new Date(Date.now() - 5 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
          "builder prune")
            case "$*" in *--max-used-space*) echo "buildkit prune simulated stderr" >&2; return 1 ;; esac ;;
          "info -f") echo "$STATE_DIR" ;;
        esac
        return 0
      }
      df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 250G 40G 87%% /\\n'; }
      reclaim_backup_disk ${CANDIDATE} ${SERVING} ${FALLBACK}
      cat "$STATE_DIR/docker-calls"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`image rm club-arena-engine-standby:${OLD_EVICTABLE}`);
    expect(result.stdout).not.toContain(`image rm club-arena-engine-standby:${FALLBACK}`);
    expect(result.stdout).not.toContain(`image rm club-arena-engine-standby:${SERVING}`);
    expect(result.stdout).not.toContain(`image rm club-arena-engine-standby:${CANDIDATE}`);
    expect(result.stdout).toContain('builder prune -a -f --filter until=24h');
    expect(result.stdout).toContain('builder prune -a -f --max-used-space 6GB');
    expect(result.stderr).toContain('buildkit prune simulated stderr');
    expect(result.stderr).toContain(`kept serving ${SERVING.slice(0, 12)}`);
    expect(result.stderr).toContain(`kept fallback ${FALLBACK.slice(0, 12)}`);
  });

  it('enforces count-bounded standby image retention (default 4) on fresh <24h images while protecting candidate, serving, fallback, and container-referenced image IDs', () => {
    const FRESH_1 = '1'.repeat(40);
    const FRESH_2 = '2'.repeat(40);
    const FRESH_3 = '3'.repeat(40);
    const FRESH_4 = '4'.repeat(40);
    const FRESH_5 = '5'.repeat(40);
    const FRESH_6 = '6'.repeat(40);
    const FRESH_7 = '7'.repeat(40);
    const CONTAINER_HELD = '8'.repeat(40);
    const HELD_IMG_ID = `sha256:${'d'.repeat(64)}`;

    // Case 1: 10 fresh (<24h) standby images with 3 protected (candidate, serving, fallback)
    // + 7 unprotected -> keeps 3 protected + 1 newest unprotected (FRESH_1) = 4 total; evicts 6.
    const burst = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "ps -a"|"ps -aq") return 0 ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${CANDIDATE} \\
                  club-arena-engine-standby:${FRESH_1} \\
                  club-arena-engine-standby:${SERVING} \\
                  club-arena-engine-standby:${FRESH_2} \\
                  club-arena-engine-standby:${FALLBACK} \\
                  club-arena-engine-standby:${FRESH_3} \\
                  club-arena-engine-standby:${FRESH_4} \\
                  club-arena-engine-standby:${FRESH_5} \\
                  club-arena-engine-standby:${FRESH_6} \\
                  club-arena-engine-standby:${FRESH_7} ;;
              *standby-freeze*) ;;
            esac ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*)
                case "$*" in
                  *${CANDIDATE}*) echo "sha256:${'c'.repeat(64)}" ;;
                  *${SERVING}*) echo "sha256:${'e'.repeat(64)}" ;;
                  *${FALLBACK}*) echo "sha256:${'f'.repeat(64)}" ;;
                  *${FRESH_1}*) echo "sha256:${'1'.repeat(64)}" ;;
                  *${FRESH_2}*) echo "sha256:${'2'.repeat(64)}" ;;
                  *${FRESH_3}*) echo "sha256:${'3'.repeat(64)}" ;;
                  *${FRESH_4}*) echo "sha256:${'4'.repeat(64)}" ;;
                  *${FRESH_5}*) echo "sha256:${'5'.repeat(64)}" ;;
                  *${FRESH_6}*) echo "sha256:${'6'.repeat(64)}" ;;
                  *${FRESH_7}*) echo "sha256:${'7'.repeat(64)}" ;;
                esac ;;
              *)
                case "$*" in
                  *${CANDIDATE}*) echo "${new Date(Date.now() - 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_1}*) echo "${new Date(Date.now() - 20 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${SERVING}*) echo "${new Date(Date.now() - 1 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_2}*) echo "${new Date(Date.now() - 2 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FALLBACK}*) echo "${new Date(Date.now() - 3 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_3}*) echo "${new Date(Date.now() - 4 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_4}*) echo "${new Date(Date.now() - 5 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_5}*) echo "${new Date(Date.now() - 6 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_6}*) echo "${new Date(Date.now() - 7 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_7}*) echo "${new Date(Date.now() - 8 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                esac ;;
            esac ;;
          "info -f") echo "$STATE_DIR" ;;
        esac
        return 0
      }
      df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 200G 100G 67%% /\\n'; }
      reclaim_backup_disk ${CANDIDATE} ${SERVING} ${FALLBACK}
      cat "$STATE_DIR/docker-calls"
    `);
    expect(burst.status, burst.stderr).toBe(0);
    const removedLines = burst.stdout
      .split('\n')
      .filter((l) => l.startsWith('image rm club-arena-engine-standby:'));
    // Protected 3 + newest 1 unprotected (FRESH_1) kept:
    expect(removedLines.join('\n')).not.toContain(CANDIDATE);
    expect(removedLines.join('\n')).not.toContain(SERVING);
    expect(removedLines.join('\n')).not.toContain(FALLBACK);
    expect(removedLines.join('\n')).not.toContain(FRESH_1);
    // 6 older fresh unprotected images evicted by count cap:
    for (const evicted of [FRESH_2, FRESH_3, FRESH_4, FRESH_5, FRESH_6, FRESH_7]) {
      expect(removedLines).toContain(`image rm club-arena-engine-standby:${evicted}`);
    }
    expect(removedLines.every((l) => !/\s-f\b|--force/.test(l))).toBe(true);
    expect(burst.stderr).toContain('removed 6 over 4-image cap');
    expect(burst.stderr).toContain(`kept serving ${SERVING.slice(0, 12)}`);
    expect(burst.stderr).toContain(`kept fallback ${FALLBACK.slice(0, 12)}`);

    // Case 2: An image whose sha256 ID is referenced by a container (even older than 24h
    // and beyond the 4-image cap) is NEVER passed to docker image rm.
    const held = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "ps -a") echo "${HELD_IMG_ID}" ;;
          "ps -aq") echo "deadbeef0001" ;;
          "container inspect") echo "${HELD_IMG_ID}" ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${CANDIDATE} \\
                  club-arena-engine-standby:${SERVING} \\
                  club-arena-engine-standby:${FALLBACK} \\
                  club-arena-engine-standby:${FRESH_1} \\
                  club-arena-engine-standby:${FRESH_2} \\
                  club-arena-engine-standby:${CONTAINER_HELD} ;;
              *standby-freeze*) ;;
            esac ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*)
                case "$*" in
                  *${CONTAINER_HELD}*) echo "${HELD_IMG_ID}" ;;
                  *${FRESH_1}*) echo "sha256:${'1'.repeat(64)}" ;;
                  *${FRESH_2}*) echo "sha256:${'2'.repeat(64)}" ;;
                  *) echo "sha256:${'9'.repeat(64)}" ;;
                esac ;;
              *)
                case "$*" in
                  *${CONTAINER_HELD}*) echo "${new Date(Date.now() - 5 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_1}*) echo "${new Date(Date.now() - 1 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *${FRESH_2}*) echo "${new Date(Date.now() - 2 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                  *) echo "${new Date(Date.now() - 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
                esac ;;
            esac ;;
          "info -f") echo "$STATE_DIR" ;;
        esac
        return 0
      }
      df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 200G 100G 67%% /\\n'; }
      reclaim_backup_disk ${CANDIDATE} ${SERVING} ${FALLBACK}
      cat "$STATE_DIR/docker-calls"
    `);
    expect(held.status, held.stderr).toBe(0);
    const heldRemoved = held.stdout
      .split('\n')
      .filter((l) => l.startsWith('image rm club-arena-engine-standby:'));
    expect(heldRemoved.join('\n')).not.toContain(CONTAINER_HELD);
    expect(heldRemoved.join('\n')).not.toContain(CANDIDATE);
    expect(heldRemoved.join('\n')).not.toContain(SERVING);
    expect(heldRemoved.join('\n')).not.toContain(FALLBACK);
    // 4 protected (candidate + serving + fallback + container-held) >= cap 4 -> both FRESH_1 and FRESH_2 evicted.
    expect(heldRemoved).toContain(`image rm club-arena-engine-standby:${FRESH_1}`);
    expect(heldRemoved).toContain(`image rm club-arena-engine-standby:${FRESH_2}`);

    // Case 3: Unknown serving SHA still removes ZERO engine images (neither age nor count).
    const unknown = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${CANDIDATE} \\
                  club-arena-engine-standby:${FRESH_1} \\
                  club-arena-engine-standby:${FRESH_2} \\
                  club-arena-engine-standby:${FRESH_3} \\
                  club-arena-engine-standby:${FRESH_4} \\
                  club-arena-engine-standby:${FRESH_5} ;;
            esac ;;
          "image inspect") echo "${new Date(Date.now() - 1 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
          "info -f") echo "$STATE_DIR" ;;
        esac
        return 0
      }
      df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 200G 100G 67%% /\\n'; }
      reclaim_backup_disk ${CANDIDATE} ''
      cat "$STATE_DIR/docker-calls"
    `);
    expect(unknown.status, unknown.stderr).toBe(0);
    expect(unknown.stdout).not.toContain('image rm club-arena-engine-standby:');

    // Case 4 (N+1 off-by-one fix): when $IMAGE_REPO:$keep does NOT exist on disk yet before
    // cmd_build, reclaim_backup_disk reserves 1 slot for $keep so total images AFTER build never
    // exceed BACKUP_DISK_KEEP_IMAGES (4): 2 protected (SERVING, FALLBACK) + 1 reserved ($keep)
    // leaves room for only 1 fresh image (FRESH_1); FRESH_2 and FRESH_3 are evicted.
    const reserveSlot = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "ps -a"|"ps -aq") return 0 ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${SERVING} \\
                  club-arena-engine-standby:${FALLBACK} \\
                  club-arena-engine-standby:${FRESH_1} \\
                  club-arena-engine-standby:${FRESH_2} \\
                  club-arena-engine-standby:${FRESH_3} ;;
              *standby-freeze*) ;;
            esac ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*) echo "sha256:${'9'.repeat(64)}" ;;
              *${FRESH_1}*) echo "${new Date(Date.now() - 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
              *${FRESH_2}*) echo "${new Date(Date.now() - 20 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
              *${FRESH_3}*) echo "${new Date(Date.now() - 30 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
              *) echo "${new Date(Date.now() - 1 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}" ;;
            esac ;;
          "info -f") echo "$STATE_DIR" ;;
        esac
        return 0
      }
      df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 200G 100G 67%% /\\n'; }
      reclaim_backup_disk ${CANDIDATE} ${SERVING} ${FALLBACK}
      cat "$STATE_DIR/docker-calls"
    `);
    expect(reserveSlot.status, reserveSlot.stderr).toBe(0);
    const reserveRemoved = reserveSlot.stdout
      .split('\n')
      .filter((l) => l.startsWith('image rm club-arena-engine-standby:'));
    expect(reserveRemoved).toContain(`image rm club-arena-engine-standby:${FRESH_2}`);
    expect(reserveRemoved).toContain(`image rm club-arena-engine-standby:${FRESH_3}`);
    expect(reserveRemoved.join('\n')).not.toContain(FRESH_1);
    expect(reserveRemoved.join('\n')).not.toContain(SERVING);
    expect(reserveRemoved.join('\n')).not.toContain(FALLBACK);
  });

  it('newest_certified_fallback_sha selects the newest passing certificate and ignores late failed runs', () => {
    const failedSha = '9'.repeat(40);
    const olderPass = '8'.repeat(40);
    const result = standbyShell(`
      CERT_DIR="$STATE_DIR/certs"
      mkdir -p "$CERT_DIR"
      printf '{"sha":"%s","verdict":"pass"}\\n' '${olderPass}' > "$CERT_DIR/${olderPass}.json"
      printf '{"sha":"%s","verdict":"pass"}\\n' '${FALLBACK}' > "$CERT_DIR/${FALLBACK}.json"
      printf '{"sha":"%s","verdict":"fail"}\\n' '${failedSha}' > "$CERT_DIR/${failedSha}.json"
      python3 - "$CERT_DIR" <<'PY'
import os, sys, time
d = sys.argv[1]
now = time.time()
os.utime(os.path.join(d, '${olderPass}.json'), (now - 300, now - 300))
os.utime(os.path.join(d, '${FALLBACK}.json'), (now - 100, now - 100))
os.utime(os.path.join(d, '${failedSha}.json'), (now - 10, now - 10))
PY
      newest_certified_fallback_sha '${CANDIDATE}' '${SERVING}'
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(FALLBACK);
  });

  it('prunes qualifications beyond newest 20 or older than 48h while never deleting the active candidate run', () => {
    const result = standbyShell(`
      qdir="$STATE_DIR/qualifications"
      mkdir -p "$qdir"
      python3 - "$qdir" '${CANDIDATE}' <<'PY'
import os, sys, time
qdir, cand = sys.argv[1:3]
now = time.time()
# Active run is old (72h) and beyond 20, yet must NEVER be removed.
active = os.path.join(qdir, f'{cand}-active')
os.makedirs(active)
os.utime(active, (now - 72 * 3600, now - 72 * 3600))
# 24 recent runs (< 48h): newest 20 stay, oldest 4 are pruned.
for i in range(24):
    p = os.path.join(qdir, f'recent-{i:02d}')
    os.makedirs(p)
    t = now - (i + 1) * 60
    os.utime(p, (t, t))
# 1 stale run (> 48h): must be pruned.
stale = os.path.join(qdir, 'stale-72h')
os.makedirs(stale)
os.utime(stale, (now - 72 * 3600, now - 72 * 3600))
PY
      prune_backup_qualifications '${CANDIDATE}'
      ls -1 "$qdir" | sort
    `);
    expect(result.status, result.stderr).toBe(0);
    const remaining = result.stdout.trim().split('\n').filter(Boolean);
    expect(remaining).toContain(`${CANDIDATE}-active`);
    expect(remaining).not.toContain('stale-72h');
    expect(remaining).toContain('recent-00');
    expect(remaining).toContain('recent-19');
    expect(remaining).not.toContain('recent-20');
    expect(remaining).not.toContain('recent-23');
    expect(remaining).toHaveLength(21);
  });
});

describe('standby connection-pool spike and host clock-skew telemetry', () => {
  it.each([
    [
      'healthy',
      '{"total":15,"active":3}',
      ['{"total":30,"active":8}'],
      '{"total":18,"active":2}',
      0,
      'pass',
    ],
    [
      'warn-high',
      '{"total":15,"active":3}',
      ['{"total":85,"active":20}'],
      '{"total":20,"active":2}',
      0,
      'warn',
    ],
    [
      'fail-spike',
      '{"total":15,"active":3}',
      ['{"total":125,"active":40}'],
      '{"total":20,"active":2}',
      1,
      'fail',
    ],
    [
      'fail-leak',
      '{"total":15,"active":3}',
      ['{"total":50,"active":10}'],
      '{"total":45,"active":4}',
      1,
      'fail',
    ],
    ['unreadable', '', [], '', 2, 'unreadable'],
  ])(
    'evaluate_swap_db_connections classifies %s accurately',
    (_mode, baseline, samples, post, expectedRc, expectedStatus) => {
      const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
        printf '%s\\n' ${samples.map((s) => JSON.stringify(s)).join(' ') || "''"} > "$STATE_DIR/samples"
        rc=0
        out=$(evaluate_swap_db_connections ${JSON.stringify(baseline)} "$STATE_DIR/samples" ${JSON.stringify(post)} 120 80 25) || rc=$?
        printf 'rc=%s\\n%s\\n' "$rc" "$out"
      `);
      expect(result.status, result.stderr).toBe(0);
      const [rcLine, jsonLine] = result.stdout.trim().split('\n');
      expect(rcLine).toBe(`rc=${expectedRc}`);
      const parsed = JSON.parse(jsonLine);
      expect(parsed.status).toBe(expectedStatus);
      if (expectedStatus === 'fail') {
        expect(parsed.breaches.length).toBeGreaterThan(0);
      }
    }
  );

  it('certified_player_swap records SWAP_PEAK_DB_CONNECTIONS and fails closed on connection leak', () => {
    const shaA = 'a'.repeat(40);
    const shaB = 'b'.repeat(40);
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      SWAP_DB_CONN_SAMPLE_SECONDS=60
      echo 0 > "$STATE_DIR/conn-call"
      sample_db_connections() {
        local n; n=$(($(cat "$STATE_DIR/conn-call") + 1)); echo "$n" > "$STATE_DIR/conn-call"
        if [ "$n" -eq 1 ]; then echo '{"total":12,"active":2}'; else echo '{"total":55,"active":5}'; fi
      }
      trial_swap() {
        printf '{"ok":true}\\n' > "$witness_dir/verdict"
        (sleep 0) &
        witness_pid=$!
        return 0
      }
      rc=0
      certified_player_swap '${shaA}' '${shaB}' || rc=$?
      printf 'rc=%s\\n%s\\n' "$rc" "$SWAP_PEAK_DB_CONNECTIONS"
    `);
    expect(result.status, result.stderr).toBe(0);
    const lines = result.stdout.trim().split('\n');
    expect(lines[0]).toBe('rc=1');
    const summary = JSON.parse(lines[1]);
    expect(summary.status).toBe('fail');
    expect(summary.deltaAfterSwap).toBe(43);
    expect(summary.breaches.join(',')).toContain('db_connection_leak_after_swap');
  });

  it('certified_player_swap cleans up sampler process, witness container, and witness_dir on SIGTERM', () => {
    const shaA = 'a'.repeat(40);
    const shaB = 'b'.repeat(40);
    const result = standbyShell(`source '${root('server/standby/standby-trials.sh')}'
      SWAP_DB_CONN_SAMPLE_SECONDS=60
      sample_db_connections() { echo '{"total":10,"active":1}'; }
      docker() {
        printf 'docker:%s\\n' "$*" >> "$STATE_DIR/docker-ops"
        return 0
      }
      trial_swap() {
        printf '%s\\n' "$conn_sampler_pid" > "$STATE_DIR/sampler-pid"
        printf '%s\\n' "$witness_dir" > "$STATE_DIR/witness-dir"
        printf '%s\\n' "$witness_name" > "$STATE_DIR/witness-name"
        sleep 10 </dev/null >/dev/null 2>&1 &
        local s=$!
        wait "$s"
      }
      (
        certified_player_swap '${shaA}' '${shaB}'
      ) &
      swap_pid=$!
      for _ in $(seq 1 100); do
        [ -s "$STATE_DIR/witness-name" ] && break
        sleep 0.05
      done
      kill -TERM "$swap_pid" 2>/dev/null || true
      wait "$swap_pid" 2>/dev/null || true
      sleep 0.2
      sampler_pid=$(cat "$STATE_DIR/sampler-pid")
      witness_dir=$(cat "$STATE_DIR/witness-dir")
      witness_name=$(cat "$STATE_DIR/witness-name")
      sampler_alive=0
      if kill -0 "$sampler_pid" 2>/dev/null; then
        sampler_alive=1
        kill -9 "$sampler_pid" 2>/dev/null || true
      fi
      dir_exists=0
      [ -d "$witness_dir" ] && dir_exists=1
      printf 'sampler_alive=%s dir_exists=%s witness_name=%s\\n' "$sampler_alive" "$dir_exists" "$witness_name"
      cat "$STATE_DIR/docker-ops" 2>/dev/null || true
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('sampler_alive=0 dir_exists=0');
    expect(result.stdout).toMatch(/docker:(stop|rm -f) standby-player-proof\./);
  });

  it('check_host_clock_skew warns on unsynchronized timesyncd, multi-unit >=60s offsets, and unparseable Offset lines', () => {
    const cases: Array<{
      name: string;
      timesync: string;
      showSync?: string;
      expectedStatus: string;
      expectedSync: boolean | null;
      expectedOffsetMs?: number | null;
    }> = [
      {
        name: 'unsynchronized via NTPSynchronized=no even with tiny offset',
        timesync: 'Server: 169.254.169.123\nOffset: +1.5ms\n',
        showSync: 'no',
        expectedStatus: 'warn',
        expectedSync: false,
        expectedOffsetMs: 1.5,
      },
      {
        name: 'unsynchronized via Leap: 3',
        timesync: 'Leap: 3 (not synchronized)\nOffset: +1.0ms\n',
        showSync: 'yes',
        expectedStatus: 'warn',
        expectedSync: false,
        expectedOffsetMs: 1,
      },
      {
        name: 'unsynchronized via Packet count: 0 with no Offset',
        timesync: 'Server: n/a\nPacket count: 0\n',
        showSync: '',
        expectedStatus: 'warn',
        expectedSync: false,
        expectedOffsetMs: null,
      },
      {
        name: 'multi-unit >=60s skew 1min 2.345s',
        timesync: 'Server: 169.254.169.123\nOffset: 1min 2.345s\n',
        showSync: 'yes',
        expectedStatus: 'warn',
        expectedSync: true,
        expectedOffsetMs: 62345,
      },
      {
        name: 'multi-unit negative skew -1h 2min 3s',
        timesync: 'Server: 169.254.169.123\nOffset: -1h 2min 3s\n',
        showSync: 'yes',
        expectedStatus: 'warn',
        expectedSync: true,
        expectedOffsetMs: -3723000,
      },
      {
        name: 'present but unparseable Offset line warns fail-closed',
        timesync: 'Server: 169.254.169.123\nOffset: 2days 3s\n',
        showSync: 'yes',
        expectedStatus: 'warn',
        expectedSync: true,
        expectedOffsetMs: null,
      },
    ];
    for (const c of cases) {
      const showBody =
        c.showSync !== undefined && c.showSync !== ''
          ? `printf '%s\\n' '${c.showSync}'; return 0`
          : 'return 1';
      const result = standbyShell(`
        command() { if [ "$1" = -v ] && [ "$2" = chronyc ]; then return 1; fi; builtin command "$@"; }
        timedatectl() {
          if [ "$1" = timesync-status ]; then
            cat <<'TS_EOF'
${c.timesync}TS_EOF
            return 0
          fi
          if [ "$1" = show ]; then
            ${showBody}
          fi
          return 1
        }
        check_host_clock_skew
      `);
      expect(result.status, `${c.name}: ${result.stderr}`).toBe(0);
      const parsed = JSON.parse(result.stdout.trim());
      expect(parsed.status, c.name).toBe(c.expectedStatus);
      expect(parsed.synchronized, c.name).toBe(c.expectedSync);
      expect(parsed.offsetMs, c.name).toBe(c.expectedOffsetMs);
      expect(result.stderr, c.name).toContain('WARNING host clock skew');
    }
  });

  it.each(['chronyc-ok', 'chronyc-warn', 'timedatectl-ok', 'unavailable'])(
    'check_host_clock_skew handles %s non-fatally',
    (mode) => {
      const stub =
        mode === 'chronyc-ok'
          ? `chronyc() { printf 'Stratum : 2\\nSystem time : 0.001250000 seconds fast of NTP time\\nLeap status : Normal\\n'; }; timedatectl() { return 127; }`
          : mode === 'chronyc-warn'
            ? `chronyc() { printf 'Stratum : 3\\nSystem time : 0.420000000 seconds slow of NTP time\\nLeap status : Normal\\n'; }; timedatectl() { return 127; }`
            : mode === 'timedatectl-ok'
              ? `command() { if [ "$1" = -v ] && [ "$2" = chronyc ]; then return 1; fi; builtin command "$@"; }; timedatectl() { if [ "$1" = timesync-status ]; then printf 'Offset: -12.5ms\\n'; return 0; fi; return 1; }`
              : `command() { if [ "$1" = -v ] && { [ "$2" = chronyc ] || [ "$2" = timedatectl ]; }; then return 1; fi; builtin command "$@"; }`;
      const result = standbyShell(`${stub}\ncheck_host_clock_skew`);
      expect(result.status, result.stderr).toBe(0);
      const parsed = JSON.parse(result.stdout.trim());
      if (mode === 'chronyc-ok') {
        expect(parsed).toMatchObject({
          status: 'ok',
          source: 'chronyc',
          offsetMs: 1.25,
          synchronized: true,
        });
      } else if (mode === 'chronyc-warn') {
        expect(parsed).toMatchObject({ status: 'warn', source: 'chronyc', offsetMs: -420 });
        expect(result.stderr).toContain('WARNING host clock skew');
      } else if (mode === 'timedatectl-ok') {
        expect(parsed).toMatchObject({ status: 'ok', source: 'timedatectl', offsetMs: -12.5 });
      } else {
        expect(parsed).toMatchObject({ status: 'unavailable', source: null, offsetMs: null });
      }
    }
  );

  it('wires swapPeakDbConnections and clockSkewCheck into the certificate JSON', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    expect(script).toContain('"swapPeakDbConnections": json.loads(sys.argv[10]),');
    expect(script).toContain('"clockSkewCheck": json.loads(sys.argv[11]),');
    expect(script).toContain("record 'swap_db_connections_exceeded'");
  });
});

// 2026-11-29: the rig broke its own auth service and refused two healthy builds
// as "player_session_unavailable". A fault of the rig is not a verdict on a build.
describe('the Backup rig proves its own sign-in before it judges a build', () => {
  // mode: what the auth service says before a restart / after a restart.
  const rig = (before: string, after: string) => `
      source "${root('server/standby/standby-trials.sh')}"
      log() { echo "$*" >> "$STATE_DIR/log"; }
      sleep() { :; }
      RIG_AUTH_FIRST_WAIT=0; RIG_AUTH_SECOND_WAIT=0
      : > "$STATE_DIR/ops"
      docker() {
        case "$1" in
          exec)
            echo "ask" >> "$STATE_DIR/ops"
            if grep -q '^restart:' "$STATE_DIR/ops"; then reading='${after}'; else reading='${before}'; fi
            [ "$reading" = exec-fails ] && return 1
            echo "$reading" ;;
          ps) printf '%s\\n' supabase_db_standby club-arena-engine-standby supabase_kong_standby supabase_auth_standby ;;
          restart) echo "restart:$2" >> "$STATE_DIR/ops" ;;
        esac
      }
      rc=0; ensure_rig_auth || rc=$?
      echo "rc=$rc restarts=$(grep -c '^restart:' "$STATE_DIR/ops" || true) asks=$(grep -c '^ask' "$STATE_DIR/ops" || true)"
      cat "$STATE_DIR/log" 2>/dev/null || true
    `;

  it.each(['answers:200', 'answers:404', 'answers:401'])(
    'asks once and touches nothing when the auth service answers (%s)',
    (reading) => {
      const result = standbyShell(rig(reading, reading));
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('rc=0 restarts=0 asks=1');
    }
  );

  it('repairs once on a 5xx, by restarting the database dependents, and then proceeds', () => {
    const result = standbyShell(rig('silent:500', 'answers:404'));
    expect(result.status, result.stderr).toBe(0);
    // kong and auth, never the database or the engine.
    expect(result.stdout).toContain('rc=0 restarts=2');
    expect(result.stdout).toContain('cannot serve (silent:500)');
    expect(result.stdout).toContain('the auth service answers after the restart (answers:404)');
  });

  it('names the rig, not the build, only when a 5xx survives exactly one repair', () => {
    const result = standbyShell(rig('silent:500', 'silent:503'));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('rc=1 restarts=2');
    expect(result.stdout).toContain('still cannot serve (silent:503)');
    expect(result.stdout).toContain('a fault of the Backup rig, not of the build');
  });

  // Run 46320824674: the first question was wrong, said "does not answer" on a
  // healthy host, and restarted the dependents twice for nothing.
  it.each(['unknown:no-key', 'unknown:TimeoutError', 'exec-fails', 'garbage'])(
    'restarts nothing and concludes nothing when the question could not be asked (%s)',
    (reading) => {
      const result = standbyShell(rig(reading, reading));
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('rc=2 restarts=0 asks=1');
      expect(result.stdout).toContain('nothing restarted, the witness decides');
      expect(result.stdout).not.toContain('a fault of the Backup rig');
    }
  );

  it('an unknown reading after the repair does not name the rig either', () => {
    const result = standbyShell(rig('silent:500', 'unknown:TimeoutError'));
    expect(result.stdout).toContain('rc=2 restarts=2');
    expect(result.stdout).not.toContain('a fault of the Backup rig');
  });

  it('runs before the witness in trial_swap, never refuses by itself, and only a surviving 5xx names the rig', () => {
    const trials = readFileSync(root('server/standby/standby-trials.sh'), 'utf8');
    const check = trials.indexOf('ensure_rig_auth || rig_rc=$?');
    const witness = trials.indexOf('start_player_witness "$from" "$to" || {');
    expect(check).toBeGreaterThan(0);
    expect(witness).toBeGreaterThan(check);
    expect(trials).toContain('[ "$rig_rc" != 1 ] || rig_auth=silent');
    const refusal = trials.slice(witness, trials.indexOf('return 1', witness));
    expect(refusal).toContain(
      `if [ "$rig_auth" = silent ]; then trial_verdict swap fail ',"reason":"rig_auth_unavailable"'`
    );
    expect(refusal).toContain(
      `else trial_verdict swap fail ',"reason":"player_session_unavailable"'; fi`
    );
    // The self-check alone ends no trial.
    expect(trials).not.toMatch(/ensure_rig_auth \|\| \{[^}]*return 1/);
    // The question is the witness's own dependency (one user by id), and any answer below 500 is an answer.
    expect(trials).toContain('/auth/v1/admin/users/00000000-0000-0000-0000-000000000000');
    expect(trials).toContain('r.status < 500 ? "answers:"');
    expect(trials).not.toContain('per_page=1');
  });
});

describe('CoW pre-seed semantic schema-only snapshot helper binds semantic schema digest and falls back fail-closed', () => {
  const dumpSha = createHash('sha256').update('fixture').digest('hex');
  const preSeedValidCopy = {
    'database.json': {
      restoredAt: '2026-11-06T17:00:00Z',
      dump: 'schema.dump',
      dumpSha256: dumpSha,
      publicTables: 10,
      publicFunctions: 20,
      restoreErrors: 0,
      restoreValidated: false,
      ownersSha256: validCopy['database.json'].ownersSha256,
    },
  };
  const schemaStreamDouble = `
      dump_schema_sql_stream() {
        cat "$1"
      }`;

  it('cmd_snapshot_copy creates a pre-seed semantic v2 manifest and cmd_restore_snapshot restores it via CoW', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { :; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata"
      printf 'pg-marker-v1' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      docker() {
        case "$1" in
          ps) echo '' ;;
          stop) echo "db-stopped" >> "$STATE_DIR/ops" ;;
          inspect) echo false ;;
          start) echo "db-started" >> "$STATE_DIR/ops" ;;
          restart) echo "rest-restarted" >> "$STATE_DIR/ops" ;;
          cp|exec) return 0 ;;
        esac
        return 0
      }
      psql_db() { echo 1; return 0; }
      cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" > "$STATE_DIR/snap-out.json"
      # Mutate live PGDATA, then restore from the validated pre-seed schema snapshot.
      printf 'mutated' > "$STATE_DIR/pgdata/PG_VERSION"
      cmd_restore_snapshot "$STATE_DIR/schema.dump" "" "$STATE_DIR/snap" > "$STATE_DIR/restore-out.json"
      cat "$STATE_DIR/pgdata/PG_VERSION"
      echo ""
      cat "$STATE_DIR/restore-out.json"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    const [marker, jsonOut] = result.stdout.trim().split('\n');
    expect(marker).toBe('pg-marker-v1');
    const receipt = JSON.parse(jsonOut);
    expect(receipt.restoredFromSnapshot).toBe(true);
    expect(receipt.mode).toBe('pre-seed-schema-only');
    expect(receipt.dumpSha256).toBe(dumpSha);
    expect(receipt.semanticSchemaDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  // 2026-11-29, Backup runs 46307999770 and 46309935114: the helpers restarted
  // the database and only the REST service. The auth service answered 500 and a
  // healthy candidate was refused as player_session_unavailable, twice.
  const stackDocker = `
      docker() {
        case "$1" in
          ps)
            if [ "$2" = --filter ]; then
              [ "$3" = "network=$NETWORK" ] || { echo "unexpected filter $3" >&2; return 1; }
              printf '%s\\n' supabase_db_standby club-arena-engine-standby supabase_kong_standby supabase_rest_standby supabase_auth_standby supabase_realtime_standby
            else echo ''; fi ;;
          stop) echo "stop:$4" >> "$STATE_DIR/ops" ;;
          inspect) echo false ;;
          start) echo "start:$2" >> "$STATE_DIR/ops" ;;
          restart) echo "restart:$2" >> "$STATE_DIR/ops" ;;
          cp|exec) return 0 ;;
        esac
        return 0
      }`;
  const dependents = [
    'restart:supabase_kong_standby',
    'restart:supabase_rest_standby',
    'restart:supabase_auth_standby',
    'restart:supabase_realtime_standby',
  ];

  it('every service on the isolated network restarts after the snapshot helpers restart the database', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { :; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata"
      printf 'pg-marker-v1' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      ${stackDocker}
      psql_db() { echo 1; return 0; }
      cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" >/dev/null
      echo "--- restore" >> "$STATE_DIR/ops"
      cmd_restore_snapshot "$STATE_DIR/schema.dump" "" "$STATE_DIR/snap" >/dev/null
      cat "$STATE_DIR/ops"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    const [capture, restore] = result.stdout.trim().split('--- restore\n');
    for (const phase of [capture, restore]) {
      const ops = phase.trim().split('\n');
      const started = ops.lastIndexOf('start:supabase_db_standby');
      expect(started, phase).toBeGreaterThanOrEqual(0);
      // After the database is back, and never the database or the engine itself.
      for (const dependent of dependents)
        expect(ops.lastIndexOf(dependent), `${dependent} in ${phase}`).toBeGreaterThan(started);
      expect(ops).not.toContain('restart:supabase_db_standby');
      expect(ops).not.toContain('restart:club-arena-engine-standby');
    }
  });

  it('the dependents restart even when the capture fails after stopping the database, and not when it never stopped it', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { :; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata"
      printf 'pg-marker-v1' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      ${stackDocker}
      psql_db() { echo 1; return 0; }
      copy_tree_cow() { return 1; }
      rc=0; cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" >/dev/null || rc=$?
      echo "failed-capture rc=$rc"
      cat "$STATE_DIR/ops"; : > "$STATE_DIR/ops"
      rc=0; cmd_restore_snapshot "$STATE_DIR/schema.dump" "" "$STATE_DIR/no-such-snapshot" >/dev/null 2>&1 || rc=$?
      echo "refused-restore rc=$rc ops=$(wc -l < "$STATE_DIR/ops" | tr -d ' ')"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('failed-capture rc=1');
    for (const dependent of dependents) expect(result.stdout).toContain(dependent);
    expect(result.stdout).toContain('refused-restore rc=1 ops=0');
  });

  it.each([
    ['missing-manifest', 'snapshot_rejected:manifest_missing'],
    ['schema-evidence-drift', 'snapshot_rejected:schema_evidence_invalid'],
    ['dump-ddl-drift', 'snapshot_rejected:dump_schema_mismatch'],
    ['forbidden-post-seed-file', 'snapshot_rejected:post_seed_snapshot_forbidden'],
    ['post-restore-verify-fails', 'post_restore_schema_evidence_failed'],
  ])(
    'cmd_restore_snapshot falls back fail-closed to full cmd_restore + cmd_seed on %s and logs rejection reason',
    (fault, expectedReason) => {
      const result = standbyShell(
        `
        assert_isolated() { return 0; }
        verify_schema_evidence() { return 0; }
        log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
        ${schemaStreamDouble}
        mkdir -p "$STATE_DIR/pgdata" "$STATE_DIR/seed"
        printf 'pg-live' > "$STATE_DIR/pgdata/PG_VERSION"
        printf '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
        PGDATA_HOST_DIR="$STATE_DIR/pgdata"
        docker() {
          case "$1" in
            ps) echo '' ;;
            inspect) echo false ;;
          esac
          return 0
        }
        psql_db() { echo 1; return 0; }
        cmd_restore() { echo "fallback:cmd_restore:$1" >> "$STATE_DIR/fallback"; return 0; }
        cmd_seed() { echo "fallback:cmd_seed:$1" >> "$STATE_DIR/fallback"; return 0; }
        if [ '${fault}' != missing-manifest ]; then
          cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" >/dev/null
        fi
        case '${fault}' in
          schema-evidence-drift) printf '{"drifted":true}' > "$STATE_DIR/schema-evidence.json" ;;
          dump-ddl-drift) printf 'CREATE TABLE public.drifted(id int);\\n' > "$STATE_DIR/schema.dump" ;;
          forbidden-post-seed-file) printf '{"tablesFailed":0}' > "$STATE_DIR/snap/seed.json" ;;
          post-restore-verify-fails) verify_schema_evidence() { return 1; } ;;
        esac
        cmd_restore_snapshot "$STATE_DIR/schema.dump" "$STATE_DIR/seed" "$STATE_DIR/snap"
        cat "$STATE_DIR/fallback"
        echo "---LOG---"
        cat "$STATE_DIR/log"
      `,
        preSeedValidCopy
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`fallback:cmd_restore:`);
      expect(result.stdout).toContain(`fallback:cmd_seed:`);
      expect(result.stdout).toContain(expectedReason);
    }
  );

  it('cmd_restore_snapshot refuses without mutating PGDATA when snapshot is invalid and no fallback dump/seed is given', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      log() { :; }
      mkdir -p "$STATE_DIR/pgdata"
      printf 'untouched' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      rc=0
      cmd_restore_snapshot "$STATE_DIR/schema.dump" "" "$STATE_DIR/missing-snap" || rc=$?
      printf 'rc=%s marker=%s\\n' "$rc" "$(cat "$STATE_DIR/pgdata/PG_VERSION")"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('rc=1 marker=untouched');
  });

  it('cmd_restore_snapshot restores old PGDATA and restarts DB before fallback_full_restore when snapshot PGDATA fails to boot', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata" "$STATE_DIR/seed"
      printf 'good-live-pgdata' > "$STATE_DIR/pgdata/PG_VERSION"
      printf '{"copied":[]}' > "$STATE_DIR/seed/manifest.json"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      echo 0 > "$STATE_DIR/start-count"
      docker() {
        case "$1" in
          ps) echo '' ;;
          inspect) echo false ;;
          stop) echo "docker:stop" >> "$STATE_DIR/ops" ;;
          start)
            local c; c=$(($(cat "$STATE_DIR/start-count") + 1)); echo "$c" > "$STATE_DIR/start-count"
            echo "docker:start:$c:$(cat "$STATE_DIR/pgdata/PG_VERSION" 2>/dev/null || echo missing)" >> "$STATE_DIR/ops"
            # 1st start is after cmd_snapshot_copy; 2nd start is booting the corrupted snapshot PGDATA -> fail!
            if [ "$c" -eq 2 ]; then return 1; fi
            ;;
          restart) echo "docker:restart" >> "$STATE_DIR/ops" ;;
        esac
        return 0
      }
      psql_db() { echo 1; return 0; }
      cmd_restore() {
        printf 'fallback:cmd_restore:pgdata=%s\\n' "$(cat "$STATE_DIR/pgdata/PG_VERSION" 2>/dev/null || echo missing)" >> "$STATE_DIR/ops"
        return 0
      }
      cmd_seed() { echo "fallback:cmd_seed" >> "$STATE_DIR/ops"; return 0; }
      cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" >/dev/null
      # Corrupt snapshot PGDATA so booting it fails, while live PGDATA has known-good marker
      printf 'corrupted-snap-pgdata' > "$STATE_DIR/snap/pgdata/PG_VERSION"
      printf 'good-live-pgdata' > "$STATE_DIR/pgdata/PG_VERSION"
      cmd_restore_snapshot "$STATE_DIR/schema.dump" "$STATE_DIR/seed" "$STATE_DIR/snap"
      cat "$STATE_DIR/ops"
      echo "FINAL_PGDATA=$(cat "$STATE_DIR/pgdata/PG_VERSION")"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('docker:start:2:corrupted-snap-pgdata');
    expect(result.stdout).toContain('docker:start:3:good-live-pgdata');
    expect(result.stdout).toContain('fallback:cmd_restore:pgdata=good-live-pgdata');
    expect(result.stdout).toContain('FINAL_PGDATA=good-live-pgdata');
  });

  it('cmd_snapshot_copy preserves prior valid snapshot when replacing it fails mid-swap', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { :; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata"
      printf 'pg-v1' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      docker() {
        case "$1" in
          ps) echo '' ;;
          inspect) echo false ;;
        esac
        return 0
      }
      psql_db() { echo 1; return 0; }
      cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" >/dev/null
      printf 'pg-v2' > "$STATE_DIR/pgdata/PG_VERSION"
      # Fail the second mv (staging -> snap_dir) after snap_dir was moved to .prev.$$
      mv() {
        if [[ "$1" == *.staging.* && "$2" == "$STATE_DIR/snap" ]]; then
          return 1
        fi
        command mv "$@"
      }
      rc=0
      cmd_snapshot_copy "$STATE_DIR/snap" "$STATE_DIR/schema.dump" >/dev/null || rc=$?
      printf 'rc=%s preserved=%s\\n' "$rc" "$(cat "$STATE_DIR/snap/pgdata/PG_VERSION" 2>/dev/null || echo GONE)"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('rc=1 preserved=pg-v1');
  });

  it('semantic schema digest hits across capturedAt / pg_dump timestamp / \\restrict noise and misses on DDL, function, migration, or owners diffs while logging exact snapshot_rejected:<reason>', () => {
    const dump1 = [
      '--',
      '-- PostgreSQL database dump',
      '--',
      '\\restrict AAAA1111bbbb2222cccc3333',
      '-- Dumped from database version 17.6',
      '-- Dumped by pg_dump version 17.11',
      '-- Started on 2026-12-01 22:09:41 UTC',
      'CREATE TABLE public.tables (id uuid primary key);',
      '-- Completed on 2026-12-01 22:09:45 UTC',
      '\\unrestrict ZZZZ9999yyyy8888xxxx7777',
      '',
    ].join('\n');
    const dump2SameSchemaDifferentTimestamps = [
      '--',
      '-- PostgreSQL database dump',
      '--',
      '\\restrict QQQQ5555wwww6666eeee7777',
      '-- Dumped from database version 17.6',
      '-- Dumped by pg_dump version 17.11',
      '-- Started on 2026-12-01 23:49:36 UTC',
      'CREATE TABLE public.tables (id uuid primary key);',
      '-- Completed on 2026-12-01 23:49:40 UTC',
      '\\unrestrict MMMM3333nnnn4444oooo5555',
      '',
    ].join('\n');
    const dump3DdlDiff = dump2SameSchemaDifferentTimestamps.replace(
      'CREATE TABLE public.tables (id uuid primary key);',
      'CREATE TABLE public.tables (id uuid primary key, stakes text);'
    );
    const dump1Sha = createHash('sha256').update(dump1).digest('hex');
    const dump2Sha = createHash('sha256').update(dump2SameSchemaDifferentTimestamps).digest('hex');
    const dump3Sha = createHash('sha256').update(dump3DdlDiff).digest('hex');
    expect(dump1Sha).not.toBe(dump2Sha);

    const ev1 = {
      ...schemaEvidenceFixture,
      capturedAt: '2026-12-01T22:09:41Z',
      dumpSha256: dump1Sha,
    };
    const ev2 = {
      ...schemaEvidenceFixture,
      capturedAt: '2026-12-01T23:49:36Z',
      dumpSha256: dump2Sha,
    };
    const ev3Ddl = { ...ev2, dumpSha256: dump3Sha };
    const evFnDiff = {
      ...ev2,
      functions: {
        ...ev2.functions,
        'public.fn_ca_guarantee_funding(uuid)': 'b'.repeat(64),
      },
    };
    const evMigDiff = {
      ...ev2,
      migrations: [...ev2.migrations, ['20261202000000', 'new_migration']],
    };

    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      assert_restore_quiet() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata"
      printf 'pg-schema-only-v1' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      SNAPSHOT_DIR="$STATE_DIR/snap"
      docker() {
        case "$1" in
          ps) echo '' ;;
          inspect) echo false ;;
          exec|cp|restart|stop|start) return 0 ;;
        esac
        return 0
      }
      psql_db() { echo 1; return 0; }
      cat > "$STATE_DIR/schema.dump" <<'SQL1'
${dump1}SQL1
      cat > "$STATE_DIR/schema-evidence.json" <<'EV1'
${JSON.stringify(ev1)}
EV1
      cmd_snapshot_copy "$SNAPSHOT_DIR" "$STATE_DIR/schema.dump" >/dev/null

      # (a1) Second export differing ONLY in capturedAt, dumpSha256, pg_dump timestamps, and \\restrict tokens -> MUST HIT!
      printf 'mutated-pgdata' > "$STATE_DIR/pgdata/PG_VERSION"
      cat > "$STATE_DIR/schema.dump" <<'SQL2'
${dump2SameSchemaDifferentTimestamps}SQL2
      cat > "$STATE_DIR/schema-evidence.json" <<'EV2'
${JSON.stringify(ev2)}
EV2
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" > "$STATE_DIR/hit.json"
      echo "HIT_PGDATA=$(cat "$STATE_DIR/pgdata/PG_VERSION")"
      echo "HIT_DB_DUMP_SHA=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["dumpSha256"])' "$STATE_DIR/database.json")"
      echo "HIT_DB_VALIDATED=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["restoreValidated"])' "$STATE_DIR/database.json")"

      # Intercept verify-dump on misses so full pg_restore aborts fast after logging exact snapshot_rejected:<reason>
      python3() {
        if [[ "$*" == *"verify-dump"* ]]; then return 1; fi
        command python3 "$@"
      }

      # (a2) DDL diff -> MUST MISS with snapshot_rejected:dump_schema_mismatch
      cat > "$STATE_DIR/schema.dump" <<'SQL3'
${dump3DdlDiff}SQL3
      cat > "$STATE_DIR/schema-evidence.json" <<'EV3'
${JSON.stringify(ev3Ddl)}
EV3
      : > "$STATE_DIR/log"
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      echo "DDL_MISS=$(grep -o 'snapshot_rejected:[a-z0-9_]*' "$STATE_DIR/log" | head -1)"

      # (a3) Function hash diff -> MUST MISS with snapshot_rejected:canonical_evidence_mismatch
      cat > "$STATE_DIR/schema.dump" <<'SQL2B'
${dump2SameSchemaDifferentTimestamps}SQL2B
      cat > "$STATE_DIR/schema-evidence.json" <<'EVFN'
${JSON.stringify(evFnDiff)}
EVFN
      : > "$STATE_DIR/log"
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      echo "FN_MISS=$(grep -o 'snapshot_rejected:[a-z0-9_]*' "$STATE_DIR/log" | head -1)"

      # (a4) Migration list diff -> MUST MISS with snapshot_rejected:canonical_evidence_mismatch
      cat > "$STATE_DIR/schema-evidence.json" <<'EVMIG'
${JSON.stringify(evMigDiff)}
EVMIG
      : > "$STATE_DIR/log"
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      echo "MIG_MISS=$(grep -o 'snapshot_rejected:[a-z0-9_]*' "$STATE_DIR/log" | head -1)"

      # (a5) owners.sql diff -> MUST MISS with snapshot_rejected:owners_sha_mismatch
      cat > "$STATE_DIR/schema-evidence.json" <<'EV2B'
${JSON.stringify(ev2)}
EV2B
      printf '%s\\n' '-- modified owners' > "$STATE_DIR/custom-owners.sql"
      owners_file() { printf '%s\\n' "$STATE_DIR/custom-owners.sql"; }
      : > "$STATE_DIR/log"
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      echo "OWNERS_MISS=$(grep -o 'snapshot_rejected:[a-z0-9_]*' "$STATE_DIR/log" | head -1)"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('HIT_PGDATA=pg-schema-only-v1');
    expect(result.stdout).toContain(`HIT_DB_DUMP_SHA=${dump2Sha}`);
    expect(result.stdout).toContain('HIT_DB_VALIDATED=False');
    expect(result.stdout).toContain('DDL_MISS=snapshot_rejected:dump_schema_mismatch');
    expect(result.stdout).toContain('FN_MISS=snapshot_rejected:canonical_evidence_mismatch');
    expect(result.stdout).toContain('MIG_MISS=snapshot_rejected:canonical_evidence_mismatch');
    expect(result.stdout).toContain('OWNERS_MISS=snapshot_rejected:owners_sha_mismatch');
  });

  it('cmd_seed ALWAYS loads fresh seed/ after CoW schema hit, never replays a spentBy room, and cmd_snapshot_copy refuses seeded or spentBy state', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      assert_restore_quiet() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata" "$STATE_DIR/seed"
      printf 'pg-clean-schema' > "$STATE_DIR/pgdata/PG_VERSION"
      printf '{"copied":["public.clubs"]}' > "$STATE_DIR/seed/manifest.json"
      printf 'id\\n' > "$STATE_DIR/seed/auth.users.csv"
      printf 'id\\n' > "$STATE_DIR/seed/public.clubs.csv"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      SNAPSHOT_DIR="$STATE_DIR/snap"
      docker() {
        case "$1" in
          ps) echo '' ;;
          inspect) echo false ;;
          cp)
            if [[ "$*" == *":/"*seed* ]]; then echo "FRESH_SEED_COPIED" >> "$STATE_DIR/ops"; fi
            return 0
            ;;
          exec|restart|stop|start) return 0 ;;
        esac
        return 0
      }
      psql_db() { echo 1; return 0; }
      # 1) Capture clean pre-seed schema snapshot
      cmd_snapshot_copy "$SNAPSHOT_DIR" "$STATE_DIR/schema.dump" >/dev/null
      # 2) Simulate a refused certification that marked live database.json with spentBy and left seed.json behind
      mark_copy_spent "${'a'.repeat(40)}" '{"cause":"certificate_refused","reasons":["hand_gap_unintended_delay_exceeded"]}'
      printf '{"tablesFailed":0}' > "$STATE_DIR/seed.json"
      # 3) cmd_snapshot_copy MUST refuse while seeded or spentBy!
      rc_snap_seeded=0
      cmd_snapshot_copy "$SNAPSHOT_DIR" "$STATE_DIR/schema.dump" >/dev/null 2>&1 || rc_snap_seeded=$?
      echo "SNAP_SEEDED_RC=$rc_snap_seeded"
      rm -f "$STATE_DIR/seed.json"
      rc_snap_spent=0
      cmd_snapshot_copy "$SNAPSHOT_DIR" "$STATE_DIR/schema.dump" >/dev/null 2>&1 || rc_snap_spent=$?
      echo "SNAP_SPENT_RC=$rc_snap_spent"
      # 4) Next refresh: CoW restore hits clean pre-seed schema (no spentBy), then cmd_seed ALWAYS loads fresh seed/
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null
      echo "HAS_SPENT_AFTER_RESTORE=$(python3 -c 'import json,sys; print("spentBy" in json.load(open(sys.argv[1])))' "$STATE_DIR/database.json")"
      BACKUP_COW_SNAPSHOT=1 cmd_seed "$STATE_DIR/seed" >/dev/null
      echo "SEED_RC=$?"
      cat "$STATE_DIR/ops"
      echo "SKIP_LOG_COUNT=$(grep -c 'skipping redundant seed' "$STATE_DIR/log" || true)"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('SNAP_SEEDED_RC=1');
    expect(result.stdout).toContain('SNAP_SPENT_RC=1');
    expect(result.stdout).toContain('HAS_SPENT_AFTER_RESTORE=False');
    expect(result.stdout).toContain('SEED_RC=0');
    expect(result.stdout).toContain('FRESH_SEED_COPIED');
    expect(result.stdout).toContain('SKIP_LOG_COUNT=0');
  });

  it('cmd_restore with BACKUP_COW_SNAPSHOT=1 preserves #12380 old_pgdata recovery and falls back to full pg_restore when snapshot fails to boot', () => {
    const result = standbyShell(
      `
      assert_isolated() { return 0; }
      verify_schema_evidence() { return 0; }
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      ${schemaStreamDouble}
      mkdir -p "$STATE_DIR/pgdata" "$STATE_DIR/seed"
      printf 'known-good-pg' > "$STATE_DIR/pgdata/PG_VERSION"
      PGDATA_HOST_DIR="$STATE_DIR/pgdata"
      SNAPSHOT_DIR="$STATE_DIR/snap"
      echo 0 > "$STATE_DIR/start-count"
      docker() {
        case "$1" in
          ps) echo '' ;;
          inspect) echo false ;;
          start)
            local c; c=$(($(cat "$STATE_DIR/start-count") + 1)); echo "$c" > "$STATE_DIR/start-count"
            if [ "$c" -eq 2 ]; then return 1; fi
            ;;
        esac
        return 0
      }
      psql_db() { echo 1; return 0; }
      cmd_snapshot_copy "$SNAPSHOT_DIR" "$STATE_DIR/schema.dump" >/dev/null
      printf 'bad-snap-pg' > "$SNAPSHOT_DIR/pgdata/PG_VERSION"
      printf 'known-good-pg' > "$STATE_DIR/pgdata/PG_VERSION"
      # Intercept full pg_restore entry point after fallback to prove both old_pgdata recovery and full fallback entry.
      python3() {
        if [[ "$*" == *"verify-dump"* ]]; then
          if [ -f "$STATE_DIR/boot-attempted" ]; then
            echo "FALLBACK_PGDATA=$(cat "$STATE_DIR/pgdata/PG_VERSION")" >> "$STATE_DIR/fallback-hit"
            return 1
          fi
          touch "$STATE_DIR/boot-attempted"
          return 0
        fi
        command python3 "$@"
      }
      rc=0
      BACKUP_COW_SNAPSHOT=1 cmd_restore "$STATE_DIR/schema.dump" || rc=$?
      cat "$STATE_DIR/fallback-hit" 2>/dev/null || true
      echo "FALLBACK_LOG=$(grep -c 'CoW snapshot restore failed; falling back to full pg_restore' "$STATE_DIR/log" || true)"
    `,
      preSeedValidCopy
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('FALLBACK_PGDATA=known-good-pg');
    expect(result.stdout).toContain('FALLBACK_LOG=1');
  });
});

describe('GHCR pre-staged image reuse in cmd_build with strict revision verification and fail-safe fallback', () => {
  const sha = 'a'.repeat(40);
  const validDigest = `sha256:${'b'.repeat(64)}`;
  const validRef = `ghcr.io/smarter-software-piq/club-arena-engine@${validDigest}`;

  it('reuses PRESTAGED_IMAGE_REF when ref format is valid and org.opencontainers.image.revision matches $sha exactly', () => {
    const result = standbyShell(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      git() { echo "UNEXPECTED_GIT_CALL:$*" >&2; return 1; }
      docker() {
        case "$1:$2" in
          image:inspect)
            if [[ "$*" == *"org.opencontainers.image.revision"* ]]; then
              echo "${sha}"
              return 0
            fi
            return 1
            ;;
          pull:*)
            echo "PULLED:$2" >> "$STATE_DIR/ops"
            return 0
            ;;
          tag:*)
            echo "TAGGED:$2->$3" >> "$STATE_DIR/ops"
            return 0
            ;;
          build:*)
            echo "UNEXPECTED_LOCAL_BUILD" >> "$STATE_DIR/ops"
            return 1
            ;;
        esac
        return 1
      }
      out=$(PRESTAGED_IMAGE_REF="${validRef}" cmd_build "${sha}")
      echo "OUT=$out"
      cat "$STATE_DIR/ops"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`OUT=club-arena-engine-standby:${sha}`);
    expect(result.stdout).toContain(`PULLED:${validRef}`);
    expect(result.stdout).toContain(`TAGGED:${validRef}->club-arena-engine-standby:${sha}`);
    expect(result.stdout).not.toContain('UNEXPECTED_LOCAL_BUILD');
  });

  it.each([
    ['invalid-registry', `docker.io/evil/engine@${validDigest}`, 'valid', true],
    ['missing-digest', 'ghcr.io/smarter-software-piq/club-arena-engine:latest', 'valid', true],
    ['path-traversal', `ghcr.io/smarter-software-piq/../engine@${validDigest}`, 'valid', true],
    ['pull-failure', validRef, 'valid', false],
    ['missing-label', validRef, '', true],
    ['revision-mismatch', validRef, 'c'.repeat(40), true],
  ])(
    'falls back cleanly to local docker build on %s',
    (_caseName, ref, labelValue, pullSucceeds) => {
      const actualLabel = labelValue === 'valid' ? sha : labelValue;
      const result = standbyShell(`
        log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
        backup_disk_free_pct() { echo 50; }
        backup_inode_free_pct() { echo 50; }
        git() {
          case "$3" in
            fetch|cat-file) return 0 ;;
            archive)
              local tmp; tmp=$(mktemp -d "$STATE_DIR/arch.XXXXXX")
              mkdir -p "$tmp/server"
              tar -C "$tmp" -cf - server
              rm -rf "$tmp"
              return 0
              ;;
          esac
          return 0
        }
        docker() {
          case "$1:$2" in
            image:inspect)
              if [[ "$*" == *"org.opencontainers.image.revision"* ]]; then
                printf '%s\\n' "${actualLabel}"
                return 0
              fi
              return 1
              ;;
            pull:*)
              ${pullSucceeds ? 'return 0' : 'return 1'}
              ;;
            build:*)
              echo "LOCAL_BUILD_RAN" >> "$STATE_DIR/ops"
              return 0
              ;;
          esac
          return 1
        }
        out=$(PRESTAGED_IMAGE_REF="${ref}" cmd_build "${sha}")
        echo "OUT=$out"
        cat "$STATE_DIR/ops"
        grep -o 'prestaged pull fallback:' "$STATE_DIR/log" | head -1
      `);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`OUT=club-arena-engine-standby:${sha}`);
      expect(result.stdout).toContain('LOCAL_BUILD_RAN');
      expect(result.stdout).toContain('prestaged pull fallback:');
    }
  );
});

describe('ca-backup pre-certify host posture guard in standby-engine.sh', () => {
  const sha = 'd'.repeat(40);

  it('wires backupHostPosture into the certificate JSON alongside clockSkewCheck', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    expect(script).toContain('"backupHostPosture": json.loads(sys.argv[12]),');
    expect(script).toContain("record 'backup_host_posture_unhealthy'");
    expect(script).toContain('/usr/local/share/club-arena-standby/check-host-posture.sh');
  });

  it('check_backup_host_posture invokes check-host-posture.sh with expected local thresholds and returns structured JSON', () => {
    const result = standbyShell(`
      stub="$STATE_DIR/fake-posture.sh"
      cat > "$stub" <<'SH'
#!/usr/bin/env bash
printf '%s\\n' "$*" > "${'${POSTURE_ARGS_FILE}'}"
cat <<'JSON'
{"schemaVersion":1,"ok":true,"exitCode":0,"mode":"local","target":"local","checks":{"disk":{"ok":true,"unreadable":false,"freeGiB":42.5},"inode":{"ok":true,"unreadable":false,"inodeUsedPct":18.2},"swap":{"ok":true,"unreadable":false,"swapUsedPct":4.0}},"warnings":[],"failures":[]}
JSON
exit 0
SH
      chmod +x "$stub"
      POSTURE_ARGS_FILE="$STATE_DIR/args.txt" BACKUP_HOST_POSTURE_SCRIPT="$stub" check_backup_host_posture
      echo "---ARGS---"
      cat "$STATE_DIR/args.txt"
    `);
    expect(result.status, result.stderr).toBe(0);
    const [jsonPart, argsPart] = result.stdout.split('---ARGS---');
    const parsed = JSON.parse(jsonPart.trim());
    expect(parsed.ok).toBe(true);
    expect(parsed.status).toBe('ok');
    expect(parsed.source).toBe('check-host-posture.sh');
    expect(parsed.checks.disk.freeGiB).toBe(42.5);
    expect(argsPart).toContain('--local');
    expect(argsPart).toContain('--min-free-gib 15');
    expect(argsPart).toContain('--max-inode-pct 85');
    expect(argsPart).toContain('--warn-inode-pct 70');
    expect(argsPart).toContain('--max-clock-skew-ms 250');
    expect(argsPart).toContain('--max-swap-used-pct 50');
    expect(argsPart).toContain('--docker-log-rotation warn');
  });

  it('check_backup_host_posture supports lightweight inline Python df/inode/swap check and fails open to status=unavailable when script is absent or unreadable', () => {
    const inlineRes = standbyShell(`
      BACKUP_HOST_POSTURE_SCRIPT=inline BACKUP_HOST_POSTURE_DF_PATH="$STATE_DIR" check_backup_host_posture
    `);
    expect(inlineRes.status, inlineRes.stderr).toBe(0);
    const inlineParsed = JSON.parse(inlineRes.stdout.trim());
    expect(inlineParsed.source).toBe('inline-python');
    expect(typeof inlineParsed.ok).toBe('boolean');
    expect(inlineParsed.checks.disk).toBeDefined();
    expect(inlineParsed.checks.inode).toBeDefined();
    expect(inlineParsed.checks.swap).toBeDefined();

    const missingRes = standbyShell(`
      BACKUP_HOST_POSTURE_SCRIPT="$STATE_DIR/does-not-exist.sh" check_backup_host_posture
    `);
    expect(missingRes.status, missingRes.stderr).toBe(0);
    const missingParsed = JSON.parse(missingRes.stdout.trim());
    expect(missingParsed.status).toBe('unavailable');
    expect(missingParsed.ok).toBeNull();

    const unreadableRes = standbyShell(`
      stub="$STATE_DIR/broken-posture.sh"
      printf '#!/usr/bin/env bash\\necho not-json\\nexit 3\\n' > "$stub"
      chmod +x "$stub"
      BACKUP_HOST_POSTURE_SCRIPT="$stub" check_backup_host_posture
    `);
    expect(unreadableRes.status, unreadableRes.stderr).toBe(0);
    const unreadableParsed = JSON.parse(unreadableRes.stdout.trim());
    expect(unreadableParsed.status).toBe('unavailable');
    expect(unreadableParsed.ok).toBeNull();
  });

  it.each([
    [
      'disk-below-15gib',
      '{"schemaVersion":1,"ok":false,"exitCode":1,"mode":"local","target":"local","checks":{"disk":{"ok":false,"unreadable":false,"freeGiB":9.5,"minFreeGiB":15},"inode":{"ok":true,"unreadable":false,"inodeUsedPct":20.0}},"warnings":[],"failures":["disk: freeGiB 9.5 < 15"]}',
    ],
    [
      'inode-at-or-above-85pct',
      '{"schemaVersion":1,"ok":false,"exitCode":1,"mode":"local","target":"local","checks":{"disk":{"ok":true,"unreadable":false,"freeGiB":45.0,"minFreeGiB":15},"inode":{"ok":false,"unreadable":false,"inodeUsedPct":88.4,"maxInodePct":85}},"warnings":[],"failures":["inode: 88.4% >= 85%"]}',
    ],
  ])(
    'cmd_certify fails fast with backup_host_posture_unhealthy before copy/run/soak on %s and embeds backupHostPosture in certificate JSON',
    (_caseName, postureJson) => {
      const result = standbyShell(`
        CERT_DIR="$STATE_DIR/certs"
        mkdir -p "$CERT_DIR"
        log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
        curl() { return 1; }
        reclaim_backup_disk() { echo "RECLAIM_RAN" >> "$STATE_DIR/ops"; }
        backup_disk_free_gib() { echo 40; }
        check_host_clock_skew() { echo '{"status":"ok","offsetMs":1.2}'; }
        assert_valid_copy() { echo "UNEXPECTED_ASSERT_VALID_COPY" >> "$STATE_DIR/ops"; return 0; }
        trial_regression_replay() { echo "UNEXPECTED_REPLAY" >> "$STATE_DIR/ops"; return 0; }
        cmd_run() { echo "UNEXPECTED_CMD_RUN" >> "$STATE_DIR/ops"; return 0; }
        stub="$STATE_DIR/fail-posture.sh"
        cat > "$stub" <<'SH'
#!/usr/bin/env bash
printf '%s\\n' '${postureJson}'
exit 1
SH
        chmod +x "$stub"
        rc=0
        BACKUP_HOST_POSTURE_SCRIPT="$stub" cmd_certify "${sha}" 900 > "$STATE_DIR/cert.stdout" || rc=$?
        echo "RC=$rc"
        cat "$STATE_DIR/ops"
        echo "---CERT---"
        cat "$CERT_DIR/${sha}.json"
      `);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('RC=1');
      expect(result.stdout).toContain('RECLAIM_RAN');
      expect(result.stdout).not.toContain('UNEXPECTED_ASSERT_VALID_COPY');
      expect(result.stdout).not.toContain('UNEXPECTED_REPLAY');
      expect(result.stdout).not.toContain('UNEXPECTED_CMD_RUN');
      const certRaw = result.stdout.split('---CERT---')[1].trim();
      const cert = JSON.parse(certRaw);
      expect(cert.verdict).toBe('fail');
      expect(cert.reasons).toContain('backup_host_posture_unhealthy');
      expect(cert.backupHostPosture).toBeDefined();
      expect(cert.backupHostPosture.ok).toBe(false);
    }
  );

  it('cmd_certify does NOT fail fast when posture is unavailable (fail-open) or only non-disk/inode check warns/fails', () => {
    for (const [label, postureScriptBody] of [
      ['unavailable', 'echo "not-json"; exit 3'],
      [
        'swap-only-failure',
        `printf '%s\\n' '{"schemaVersion":1,"ok":false,"exitCode":1,"mode":"local","target":"local","checks":{"disk":{"ok":true,"unreadable":false,"freeGiB":40},"inode":{"ok":true,"unreadable":false,"inodeUsedPct":20},"swap":{"ok":false,"unreadable":false,"swapUsedPct":65}},"warnings":[],"failures":["swap: 65% >= 50%"]}'; exit 1`,
      ],
    ] as const) {
      const result = standbyShell(`
        CERT_DIR="$STATE_DIR/certs"
        mkdir -p "$CERT_DIR"
        log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
        curl() { return 1; }
        reclaim_backup_disk() { :; }
        backup_disk_free_gib() { echo 40; }
        check_host_clock_skew() { echo '{"status":"ok","offsetMs":1.0}'; }
        assert_valid_copy() { echo "REACHED_ASSERT_VALID_COPY"; return 1; }
        stub="$STATE_DIR/posture-${label}.sh"
        printf '#!/usr/bin/env bash\\n%s\\n' '${postureScriptBody}' > "$stub"
        chmod +x "$stub"
        rc=0
        BACKUP_HOST_POSTURE_SCRIPT="$stub" cmd_certify "${sha}" 900 || rc=$?
        echo "RC=$rc"
      `);
      expect(result.status, `${label}: ${result.stderr}`).toBe(0);
      expect(result.stdout, label).toContain('REACHED_ASSERT_VALID_COPY');
      expect(result.stdout, label).not.toContain('backup_host_posture_unhealthy');
    }
  });
});

describe('ephemeral stdin-auth cmd_pull_prestaged in standby-engine.sh', () => {
  const sha = 'a'.repeat(40);
  const validDigest = `sha256:${'b'.repeat(64)}`;
  const validRef = `ghcr.io/smarter-software-piq/club-arena-engine@${validDigest}`;

  it('exposes pull-prestaged CLI subcommand and keeps credentials strictly ephemeral via stdin and temp DOCKER_CONFIG', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    expect(script).toContain('pull-prestaged) cmd_pull_prestaged "${2:?sha}" "${3:?ref}" ;;');
    const fn = script.slice(
      script.indexOf('cmd_pull_prestaged() {'),
      script.indexOf('cmd_build() {')
    );
    expect(fn).toContain('IFS= read -r token');
    expect(fn).toContain('mktemp -d /tmp/standby-ghcr.XXXXXX');
    expect(fn).toContain('chmod 700 "$tmp_cfg"');
    expect(fn).toContain('docker login ghcr.io -u x-access-token --password-stdin');
    expect(fn).toContain('docker logout ghcr.io');
    expect(fn).toContain('org.opencontainers.image.revision');
    expect(fn).not.toContain('/root/.docker/config.json');
  });

  it('logs in via stdin into ephemeral DOCKER_CONFIG, verifies revision, tags image, logs out, and removes temp config without touching HOME/.docker', () => {
    const result = standbyShell(`
      HOME="$STATE_DIR/fake-home"
      mkdir -p "$HOME"
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      docker() {
        case "$1" in
          image)
            if [ "$2" = inspect ] && [[ "$*" == *"org.opencontainers.image.revision"* ]]; then
              echo "${sha}"
              return 0
            fi
            return 1
            ;;
          login)
            local stdin_tok=''
            IFS= read -r stdin_tok || true
            echo "LOGIN:cfg=\${DOCKER_CONFIG:-unset}:perm=$(stat -c '%a' "$DOCKER_CONFIG" 2>/dev/null || stat -f '%Lp' "$DOCKER_CONFIG"):tok=$stdin_tok" >> "$STATE_DIR/ops"
            printf '%s\\n' "$DOCKER_CONFIG" > "$STATE_DIR/cfg-path"
            mkdir -p "$DOCKER_CONFIG"
            printf '{"auths":{"ghcr.io":{}}}\\n' > "$DOCKER_CONFIG/config.json"
            return 0
            ;;
          pull)
            echo "PULL:cfg=\${DOCKER_CONFIG:-unset}:ref=$2" >> "$STATE_DIR/ops"
            return 0
            ;;
          tag)
            echo "TAG:$2->$3" >> "$STATE_DIR/ops"
            return 0
            ;;
          logout)
            echo "LOGOUT:cfg=\${DOCKER_CONFIG:-unset}:reg=$2" >> "$STATE_DIR/ops"
            return 0
            ;;
        esac
        return 1
      }
      printf 'ghs_secret_stdin_token\\n' | cmd_pull_prestaged "${sha}" "${validRef}"
      echo "RC=$?"
      cfg=$(cat "$STATE_DIR/cfg-path")
      echo "CFG_EXISTS=$([ -e "$cfg" ] && echo yes || echo no)"
      echo "HOME_DOCKER_EXISTS=$([ -e "$HOME/.docker" ] && echo yes || echo no)"
      cat "$STATE_DIR/ops"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('RC=0');
    expect(result.stdout).toContain('CFG_EXISTS=no');
    expect(result.stdout).toContain('HOME_DOCKER_EXISTS=no');
    expect(result.stdout).toMatch(
      /LOGIN:cfg=\/tmp\/standby-ghcr\.[^:]+:perm=700:tok=ghs_secret_stdin_token/
    );
    expect(result.stdout).toMatch(
      new RegExp(`PULL:cfg=/tmp/standby-ghcr\\.[^:]+:ref=${validRef.replace(/[.+]/g, '\\$&')}`)
    );
    expect(result.stdout).toContain(`TAG:${validRef}->club-arena-engine-standby:${sha}`);
    expect(result.stdout).toMatch(/LOGOUT:cfg=\/tmp\/standby-ghcr\.[^:]+:reg=ghcr\.io/);
  });

  it('short-circuits immediately without login/pull when $IMAGE_REPO:$sha is already present locally', () => {
    const result = standbyShell(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      docker() {
        case "$1:$2" in
          image:inspect) return 0 ;;
          *) echo "UNEXPECTED_DOCKER:$*" >> "$STATE_DIR/ops"; return 1 ;;
        esac
      }
      printf 'unused-token\\n' | cmd_pull_prestaged "${sha}" "${validRef}"
      echo "RC=$?"
      cat "$STATE_DIR/ops" 2>/dev/null || true
      cat "$STATE_DIR/log"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('RC=0');
    expect(result.stdout).not.toContain('UNEXPECTED_DOCKER');
    expect(result.stdout).toContain('already present locally');
  });

  it.each([
    ['invalid-sha', 'not-a-sha', validRef, 'tok', 'valid', true, true],
    ['invalid-registry', sha, `docker.io/evil/engine@${validDigest}`, 'tok', 'valid', true, true],
    [
      'path-traversal',
      sha,
      `ghcr.io/smarter-software-piq/../engine@${validDigest}`,
      'tok',
      'valid',
      true,
      true,
    ],
    ['empty-stdin-token', sha, validRef, '', 'valid', true, true],
    ['login-failed', sha, validRef, 'tok', 'valid', false, true],
    ['pull-failed', sha, validRef, 'tok', 'valid', true, false],
    ['revision-mismatch', sha, validRef, 'tok', 'c'.repeat(40), true, true],
  ])(
    'fails open (return 0) and cleans up ephemeral DOCKER_CONFIG on %s',
    (_caseName, testSha, testRef, token, labelVal, loginOk, pullOk) => {
      const actualLabel = labelVal === 'valid' ? testSha : labelVal;
      const result = standbyShell(`
        log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
        backup_disk_free_pct() { echo 50; }
        backup_inode_free_pct() { echo 50; }
        docker() {
          case "$1" in
            image)
              if [ "$2" = inspect ] && [[ "$*" == *"org.opencontainers.image.revision"* ]]; then
                printf '%s\\n' "${actualLabel}"
                return 0
              fi
              return 1
              ;;
            login)
              printf '%s\\n' "$DOCKER_CONFIG" > "$STATE_DIR/cfg-path"
              ${loginOk ? 'return 0' : 'return 1'}
              ;;
            pull)
              ${pullOk ? 'return 0' : 'return 1'}
              ;;
            tag)
              echo "UNEXPECTED_TAG:$*" >> "$STATE_DIR/ops"
              return 0
              ;;
            logout)
              echo "LOGOUT_RAN" >> "$STATE_DIR/ops"
              return 0
              ;;
          esac
          return 1
        }
        printf '%s' "${token ? `${token}\\n` : ''}" | cmd_pull_prestaged "${testSha}" "${testRef}"
        echo "RC=$?"
        if [ -f "$STATE_DIR/cfg-path" ]; then
          cfg=$(cat "$STATE_DIR/cfg-path")
          echo "CFG_EXISTS=$([ -e "$cfg" ] && echo yes || echo no)"
        else
          echo "CFG_EXISTS=no"
        fi
        cat "$STATE_DIR/ops" 2>/dev/null || true
        cat "$STATE_DIR/log"
      `);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('RC=0');
      expect(result.stdout).toContain('CFG_EXISTS=no');
      expect(result.stdout).not.toContain('UNEXPECTED_TAG');
      expect(result.stdout).toContain('failing open');
    }
  );

  it('drains piped stdin under set -o pipefail on early returns (invalid-sha and already-present) without SIGPIPE 141', () => {
    const validSha = 'a'.repeat(40);
    const validRef = `ghcr.io/smarter-software-piq/club-arena-engine@sha256:${'b'.repeat(64)}`;
    const result = standbyShell(`
      set -o pipefail
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      docker() {
        if [ "$1" = image ] && [ "$2" = inspect ]; then
          return 0
        fi
        return 1
      }
      # Generate >128 KiB (> Linux 64 KiB pipe buffer) so an unread close deterministically
      # triggers SIGPIPE (141) under set -o pipefail!
      big_pipe() {
        python3 -B -c 'import sys; sys.stdout.write("ghs_token\\n" + ("x" * 200000) + "\\n")'
      }
      rc_invalid=0
      big_pipe | cmd_pull_prestaged "not-a-sha" "${validRef}" || rc_invalid=$?
      echo "RC_INVALID=$rc_invalid"

      rc_present=0
      big_pipe | cmd_pull_prestaged "${validSha}" "${validRef}" || rc_present=$?
      echo "RC_PRESENT=$rc_present"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('RC_INVALID=0');
    expect(result.stdout).toContain('RC_PRESENT=0');
  });
});

describe('Docker log rotation codified for all standby Supabase and engine containers', () => {
  it('codifies server/standby/docker-daemon.json with json-file max-size=50m and max-file=3', () => {
    const daemonPath = root('server/standby/docker-daemon.json');
    expect(existsSync(daemonPath), 'server/standby/docker-daemon.json must exist').toBe(true);
    const parsed = JSON.parse(readFileSync(daemonPath, 'utf8'));
    expect(parsed['log-driver']).toBe('json-file');
    expect(parsed['log-opts']?.['max-size']).toBe('50m');
    expect(parsed['log-opts']?.['max-file']).toBe('3');
  });

  it('every docker run invocation across server/standby/ carries bounded json-file log rotation', () => {
    for (const rel of ['server/standby/standby-engine.sh', 'server/standby/standby-trials.sh']) {
      const content = readFileSync(root(rel), 'utf8');
      const lines = content.split('\n');
      let found = 0;
      for (let i = 0; i < lines.length; i++) {
        const codeOnly = lines[i].replace(/#.*$/, '');
        if (!/\bdocker run\b/.test(codeOnly)) continue;
        // Collect backslash-continued command block
        let block = lines[i];
        let j = i;
        while (block.trimEnd().endsWith('\\') && j + 1 < lines.length) {
          j++;
          block += '\n' + lines[j];
        }
        found++;
        expect(block, `${rel}:${i + 1} missing --log-driver json-file`).toContain(
          '--log-driver json-file'
        );
        expect(block, `${rel}:${i + 1} missing --log-opt max-size=`).toMatch(
          /--log-opt max-size=\d+[kmg]/
        );
        expect(block, `${rel}:${i + 1} missing --log-opt max-file=`).toMatch(
          /--log-opt max-file=\d+/
        );
      }
      expect(found, `${rel} must contain at least one docker run invocation`).toBeGreaterThan(0);
    }
  });

  it('cmd_configure_log_rotation merges max-size=50m & max-file=3 into daemon.json, audits all supabase_*_standby containers, and recreates unbounded ones when requested', () => {
    const result = standbyShell(`
      DOCKER_DAEMON_JSON="$STATE_DIR/etc-docker/daemon.json"
      DB_DIR="$STATE_DIR/standby-db"
      mkdir -p "$STATE_DIR/etc-docker" "$DB_DIR"
      printf '{"live-restore":true}\\n' > "$DOCKER_DAEMON_JSON"
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      systemctl() { echo "SYSTEMCTL:$*" >> "$STATE_DIR/ops"; return 0; }
      stop_for_restore() { echo "STOP_ENGINE" >> "$STATE_DIR/ops"; return 0; }
      wait_db_ready() { return 0; }
      echo 0 > "$STATE_DIR/recreated"
      supabase() {
        echo "SUPABASE:$*" >> "$STATE_DIR/ops"
        if [ "$1" = start ]; then echo 1 > "$STATE_DIR/recreated"; fi
        return 0
      }
      docker() {
        if [ "$1" = inspect ]; then
          local c="$4"
          if [ "$(cat "$STATE_DIR/recreated")" = 1 ] || [ "$c" = "$CONTAINER" ]; then
            printf '/%s|json-file|50m|3\\n' "$c"
          else
            printf '/%s|json-file||\\n' "$c"
          fi
          return 0
        fi
        return 0
      }
      out=$(cmd_configure_log_rotation --recreate-supabase)
      echo "OUT=$out"
      echo "---DAEMON---"
      cat "$DOCKER_DAEMON_JSON"
      echo "---OPS---"
      cat "$STATE_DIR/ops"
    `);
    expect(result.status, result.stderr).toBe(0);
    const outLine = result.stdout.split('\n').find((l) => l.startsWith('OUT=')) ?? '';
    const audit = JSON.parse(outLine.slice(4));
    expect(audit.ok).toBe(true);
    expect(audit.unbounded).toEqual([]);
    expect(audit.containers.map((c: any) => c.name)).toEqual(
      expect.arrayContaining([
        'supabase_db_standby',
        'supabase_kong_standby',
        'supabase_rest_standby',
        'supabase_auth_standby',
        'supabase_realtime_standby',
        'supabase_storage_standby',
        'club-arena-engine-standby',
      ])
    );
    const daemonJson = JSON.parse(
      result.stdout.split('---DAEMON---')[1].split('---OPS---')[0].trim()
    );
    expect(daemonJson['live-restore']).toBe(true);
    expect(daemonJson['log-driver']).toBe('json-file');
    expect(daemonJson['log-opts']).toEqual({ 'max-size': '50m', 'max-file': '3' });
    expect(result.stdout).toContain('SYSTEMCTL:restart docker');
    expect(result.stdout).toContain('SUPABASE:stop --no-backup');
    expect(result.stdout).toContain('SUPABASE:start');
  });

  it('cmd_restore auto-invokes cmd_configure_log_rotation --recreate-supabase when log rotation is missing, and skips when already bounded', () => {
    const result = standbyShell(`
      DOCKER_DAEMON_JSON="$STATE_DIR/etc-docker/daemon.json"
      DB_DIR="$STATE_DIR/standby-db"
      mkdir -p "$STATE_DIR/etc-docker" "$DB_DIR"
      printf 'fake-dump' > "$STATE_DIR/schema.dump"
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      systemctl() { echo "SYSTEMCTL:$*" >> "$STATE_DIR/ops"; return 0; }
      stop_for_restore() { echo "STOP_ENGINE" >> "$STATE_DIR/ops"; return 0; }
      wait_db_ready() { return 0; }
      assert_isolated() { echo "ASSERT_ISOLATED" >> "$STATE_DIR/ops"; return 99; }
      echo 0 > "$STATE_DIR/recreated"
      supabase() {
        echo "SUPABASE:$*" >> "$STATE_DIR/ops"
        if [ "$1" = start ]; then echo 1 > "$STATE_DIR/recreated"; fi
        return 0
      }
      docker() {
        if [ "$1" = inspect ]; then
          local c="$4"
          if [ "$(cat "$STATE_DIR/recreated")" = 1 ] || [ "$c" = "$CONTAINER" ]; then
            printf '/%s|json-file|50m|3\\n' "$c"
          else
            printf '/%s|json-file||\\n' "$c"
          fi
          return 0
        fi
        return 0
      }
      # First restore: daemon.json missing -> MUST configure + recreate before assert_isolated
      STANDBY_AUTO_CONFIGURE_LOG_ROTATION=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      echo "FIRST_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"
      # Second restore: daemon.json + all containers now bounded -> MUST NOT restart docker or supabase
      : > "$STATE_DIR/ops"
      STANDBY_AUTO_CONFIGURE_LOG_ROTATION=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      echo "SECOND_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('SYSTEMCTL:restart docker');
    expect(result.stdout).toContain('SUPABASE:stop --no-backup');
    expect(result.stdout).toContain('SUPABASE:start');
    expect(result.stdout).toContain('ASSERT_ISOLATED');
    const secondOps = result.stdout.split('\n').find((l) => l.startsWith('SECOND_OPS=')) ?? '';
    expect(secondOps).toContain('ASSERT_ISOLATED');
    expect(secondOps).not.toContain('SYSTEMCTL:restart docker');
    expect(secondOps).not.toContain('SUPABASE:stop');
  });

  it('ensure_standby_db_lock_capacity raises max_locks_per_transaction to >=4096 with restart when Postgres defaults to 64, no-ops when >=4096, and fails closed if restart keeps 64', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    expect(script).toContain('ensure_standby_db_lock_capacity');

    const result = standbyShell(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      wait_db_ready() { echo "WAIT_DB_READY:$1" >> "$STATE_DIR/ops"; return 0; }
      echo 64 > "$STATE_DIR/locks"
      echo 0 > "$STATE_DIR/pending_locks"
      docker() {
        case "$1" in
          exec)
            if [[ "$*" == *"SHOW max_locks_per_transaction"* ]]; then
              cat "$STATE_DIR/locks"
              return 0
            fi
            if [[ "$*" == *"ALTER SYSTEM SET max_locks_per_transaction = 4096"* ]]; then
              echo "ALTER_SYSTEM_4096" >> "$STATE_DIR/ops"
              echo 4096 > "$STATE_DIR/pending_locks"
              return 0
            fi
            return 0
            ;;
          restart)
            echo "RESTART:$2" >> "$STATE_DIR/ops"
            if [ "$(cat "$STATE_DIR/pending_locks")" = 4096 ] && [ ! -f "$STATE_DIR/stick_at_64" ]; then
              echo 4096 > "$STATE_DIR/locks"
            fi
            return 0
            ;;
        esac
        return 0
      }
      # 1) Default 64 -> must ALTER SYSTEM, restart DB container, wait_db_ready, and confirm 4096
      ensure_standby_db_lock_capacity
      echo "FIRST_RC=$?"
      echo "FIRST_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"
      # 2) Already 4096 -> must be a read-only no-op (no ALTER SYSTEM, no restart)
      : > "$STATE_DIR/ops"
      ensure_standby_db_lock_capacity
      echo "SECOND_RC=$?"
      echo "SECOND_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"
      # 3) Stuck at 64 after restart -> must fail closed (non-zero)
      echo 64 > "$STATE_DIR/locks"
      echo 0 > "$STATE_DIR/pending_locks"
      touch "$STATE_DIR/stick_at_64"
      rc_stuck=0
      ensure_standby_db_lock_capacity || rc_stuck=$?
      echo "STUCK_RC=$rc_stuck"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('FIRST_RC=0');
    expect(result.stdout).toContain('ALTER_SYSTEM_4096');
    expect(result.stdout).toContain('RESTART:supabase_db_standby');
    expect(result.stdout).toContain('WAIT_DB_READY:60');
    expect(result.stdout).toContain('SECOND_RC=0');
    expect(result.stdout).toContain('SECOND_OPS=');
    const secondOps = result.stdout.split('\n').find((l) => l.startsWith('SECOND_OPS=')) ?? '';
    expect(secondOps).toBe('SECOND_OPS=');
    expect(result.stdout).toContain('STUCK_RC=1');
  });

  it('ensure_standby_db_lock_capacity restarts DB dependents after Postgres bounce, fails closed on non-numeric output when STANDBY_REQUIRE_LOCK_CAPACITY=1, and runs AFTER PGDATA swap in _cmd_restore_snapshot', () => {
    // 1) Static ordering check inside _cmd_restore_snapshot:
    //    ensure_standby_db_lock_capacity MUST run AFTER docker start + wait_db_ready on swapped PGDATA,
    //    not before docker stop/swap.
    const script = readFileSync(root(STANDBY), 'utf8');
    const fnStart = script.indexOf('_cmd_restore_snapshot() {');
    const fnEnd = script.indexOf('\n}\n', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = script.slice(fnStart, fnEnd);
    const dbStartIdx = fnBody.indexOf('docker start "$DB_CONTAINER"');
    const waitReadyIdx = fnBody.indexOf('wait_db_ready 60', dbStartIdx);
    const lockCapIdx = fnBody.indexOf('ensure_standby_db_lock_capacity');
    expect(dbStartIdx).toBeGreaterThan(-1);
    expect(waitReadyIdx).toBeGreaterThan(dbStartIdx);
    expect(lockCapIdx).toBeGreaterThan(waitReadyIdx);

    // 2) Behavioral check: restarting DB container in ensure_standby_db_lock_capacity restarts
    //    supabase_auth_standby & siblings via restart_db_dependents, and non-numeric/empty SHOW
    //    output fails closed when STANDBY_REQUIRE_LOCK_CAPACITY=1.
    const result = standbyShell(`
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      wait_db_ready() { echo "WAIT_DB_READY:$1" >> "$STATE_DIR/ops"; return 0; }
      echo 64 > "$STATE_DIR/locks"
      docker() {
        case "$1" in
          exec)
            if [[ "$*" == *"SHOW max_locks_per_transaction"* ]]; then
              cat "$STATE_DIR/locks"
              return 0
            fi
            if [[ "$*" == *"ALTER SYSTEM SET max_locks_per_transaction = 4096"* ]]; then
              echo "ALTER_SYSTEM" >> "$STATE_DIR/ops"
              echo 4096 > "$STATE_DIR/pending"
              return 0
            fi
            return 0
            ;;
          restart)
            echo "RESTART:$2" >> "$STATE_DIR/ops"
            if [ "$2" = "$DB_CONTAINER" ] && [ -f "$STATE_DIR/pending" ]; then
              cat "$STATE_DIR/pending" > "$STATE_DIR/locks"
            fi
            return 0
            ;;
          ps)
            printf '%s\\n' supabase_db_standby supabase_auth_standby supabase_rest_standby club-arena-engine-standby
            return 0
            ;;
        esac
        return 0
      }
      ensure_standby_db_lock_capacity
      echo "TUNE_RC=$?"
      echo "TUNE_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"

      # Empty/non-numeric output with STANDBY_REQUIRE_LOCK_CAPACITY=1 MUST fail closed (rc=1)
      printf '' > "$STATE_DIR/locks"
      rc_empty=0
      STANDBY_REQUIRE_LOCK_CAPACITY=1 ensure_standby_db_lock_capacity || rc_empty=$?
      echo "EMPTY_REQ_RC=$rc_empty"

      printf 'ERROR: connection refused\\n' > "$STATE_DIR/locks"
      rc_nonnum=0
      STANDBY_REQUIRE_LOCK_CAPACITY=1 ensure_standby_db_lock_capacity || rc_nonnum=$?
      echo "NONNUM_REQ_RC=$rc_nonnum"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('TUNE_RC=0');
    const tuneOps = result.stdout.split('\n').find((l) => l.startsWith('TUNE_OPS=')) ?? '';
    expect(tuneOps).toContain('RESTART:supabase_db_standby');
    expect(tuneOps).toContain('RESTART:supabase_auth_standby');
    expect(tuneOps).toContain('RESTART:supabase_rest_standby');
    expect(tuneOps.indexOf('RESTART:supabase_auth_standby')).toBeGreaterThan(
      tuneOps.indexOf('RESTART:supabase_db_standby')
    );
    expect(result.stdout).toContain('EMPTY_REQ_RC=1');
    expect(result.stdout).toContain('NONNUM_REQ_RC=1');
  });

  it('check_standby_supabase_log_rotation ignores stopped unbounded engine container and cmd_configure_log_rotation refreshes DOCKER-USER egress-lock after subnet drift', () => {
    const result = standbyShell(`
      DOCKER_DAEMON_JSON="$STATE_DIR/etc-docker/daemon.json"
      DB_DIR="$STATE_DIR/standby-db"
      mkdir -p "$STATE_DIR/etc-docker" "$DB_DIR"
      printf '{"log-driver":"json-file","log-opts":{"max-size":"50m","max-file":"3"}}\\n' > "$DOCKER_DAEMON_JSON"
      printf 'fake-dump' > "$STATE_DIR/schema.dump"
      log() { printf '%s\\n' "$*" >> "$STATE_DIR/log"; }
      systemctl() { echo "SYSTEMCTL:$*" >> "$STATE_DIR/ops"; return 0; }
      stop_for_restore() { echo "STOP_ENGINE" >> "$STATE_DIR/ops"; return 0; }
      wait_db_ready() { return 0; }
      assert_isolated() { echo "ASSERT_ISOLATED" >> "$STATE_DIR/ops"; return 99; }
      supabase() { echo "SUPABASE:$*" >> "$STATE_DIR/ops"; return 0; }

      # Case 1: All STANDBY_SUPABASE_CONTAINERS are bounded, ONLY stopped $CONTAINER is unbounded.
      # Neither cmd_restore nor cmd_configure_log_rotation --recreate-supabase may wipe Supabase!
      docker() {
        if [ "$1" = inspect ]; then
          local c="$4"
          if [ "$c" = "$CONTAINER" ]; then
            printf '/%s|json-file||\\n' "$c"
          else
            printf '/%s|json-file|50m|3\\n' "$c"
          fi
          return 0
        fi
        return 0
      }
      check_standby_supabase_log_rotation >/dev/null
      echo "SUPA_AUDIT_RC=$?"
      STANDBY_AUTO_CONFIGURE_LOG_ROTATION=1 cmd_restore "$STATE_DIR/schema.dump" >/dev/null 2>&1 || true
      cmd_configure_log_rotation --recreate-supabase >/dev/null 2>&1 || true
      echo "CASE1_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"

      # Case 2: Supabase containers ARE unbounded -> recreate runs -> subnet drifts to 172.19.0.0/16
      # and standby-egress-lock still only has 172.18.0.0/16 -> must insert DOCKER-USER REJECT for 172.19.0.0/16!
      : > "$STATE_DIR/ops"
      echo 0 > "$STATE_DIR/recreated"
      echo 0 > "$STATE_DIR/has_172_19"
      supabase() {
        echo "SUPABASE:$*" >> "$STATE_DIR/ops"
        if [ "$1" = start ]; then echo 1 > "$STATE_DIR/recreated"; fi
        return 0
      }
      docker() {
        if [ "$1" = network ] && [ "$2" = inspect ]; then
          echo '172.19.0.0/16'
          return 0
        fi
        if [ "$1" = inspect ]; then
          local c="$4"
          if [ "$(cat "$STATE_DIR/recreated")" = 1 ] || [ "$c" = "$CONTAINER" ]; then
            printf '/%s|json-file|50m|3\\n' "$c"
          else
            printf '/%s|json-file||\\n' "$c"
          fi
          return 0
        fi
        return 0
      }
      iptables() {
        echo "IPTABLES:$*" >> "$STATE_DIR/ops"
        if [ "$1" = -C ] && [[ "$*" == *"172.19.0.0/16"* ]] && [[ "$*" == *"-j REJECT"* ]]; then
          [ "$(cat "$STATE_DIR/has_172_19")" = 1 ]
          return $?
        fi
        if [ "$1" = -I ] && [[ "$*" == *"172.19.0.0/16"* ]] && [[ "$*" == *"-j REJECT"* ]]; then
          echo 1 > "$STATE_DIR/has_172_19"
          return 0
        fi
        return 0
      }
      cmd_configure_log_rotation --recreate-supabase >/dev/null
      echo "CASE2_RC=$?"
      echo "CASE2_HAS_RULE=$(cat "$STATE_DIR/has_172_19")"
      echo "CASE2_OPS=$(tr '\\n' ',' < "$STATE_DIR/ops")"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('SUPA_AUDIT_RC=0');
    const case1Ops = result.stdout.split('\n').find((l) => l.startsWith('CASE1_OPS=')) ?? '';
    expect(case1Ops).toContain('ASSERT_ISOLATED');
    expect(case1Ops).not.toContain('SUPABASE:stop');
    expect(case1Ops).not.toContain('SUPABASE:start');
    expect(result.stdout).toContain('CASE2_RC=0');
    expect(result.stdout).toContain('CASE2_HAS_RULE=1');
    const case2Ops = result.stdout.split('\n').find((l) => l.startsWith('CASE2_OPS=')) ?? '';
    expect(case2Ops).toContain('IPTABLES:-I DOCKER-USER');
    expect(case2Ops).toContain('172.19.0.0/16');
    expect(case2Ops).toContain('-j REJECT');
  });

  it('reclaim_backup_disk prunes certify-*.log older than 3 days while keeping newest 30 files and caps standby.log', () => {
    const result = standbyShell(`
      mkdir -p "$LOG_DIR"
      # Create 35 old certify-*.log files (5 days old) and 5 recent ones (1 day old) -> 40 total.
      # Newest 30 must be kept (all 5 recent + 25 newest old); oldest 10 must be pruned!
      python3 -B - "$LOG_DIR" <<'PY'
import os, sys, time
log_dir = sys.argv[1]
now = time.time()
for i in range(35):
    p = os.path.join(log_dir, f'certify-old-{i:02d}.log')
    with open(p, 'w') as fh:
        fh.write('old')
    ts = now - (5 * 86400) + i * 60
    os.utime(p, (ts, ts))
for i in range(5):
    p = os.path.join(log_dir, f'certify-new-{i:02d}.log')
    with open(p, 'w') as fh:
        fh.write('new')
    ts = now - 3600 + i * 60
    os.utime(p, (ts, ts))
standby_log = os.path.join(log_dir, 'standby.log')
with open(standby_log, 'w') as fh:
    for line_no in range(500):
        fh.write(f'line-{line_no:04d}-' + ('x' * 30) + '\\n')
PY
      docker() { return 0; }
      df() { printf 'Filesystem 1G-blocks Used Available Capacity Mounted\\n/dev/sda 300G 200G 100G 67%% /\\n'; }
      BACKUP_STANDBY_LOG_MAX_BYTES=4096 reclaim_backup_disk "${'a'.repeat(40)}" ""
      echo "CERTIFY_COUNT=$(find "$LOG_DIR" -maxdepth 1 -type f -name 'certify-*.log' | wc -l | tr -d ' ')"
      echo "OLDEST_EXISTS=$([ -f "$LOG_DIR/certify-old-00.log" ] && echo yes || echo no)"
      echo "NEWEST_OLD_EXISTS=$([ -f "$LOG_DIR/certify-old-34.log" ] && echo yes || echo no)"
      echo "RECENT_EXISTS=$([ -f "$LOG_DIR/certify-new-04.log" ] && echo yes || echo no)"
      echo "STANDBY_BYTES=$(wc -c < "$LOG_DIR/standby.log" | tr -d ' ')"
      echo "STANDBY_HAS_TAIL=$(grep -q 'line-0499-' "$LOG_DIR/standby.log" && echo yes || echo no)"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('CERTIFY_COUNT=30');
    expect(result.stdout).toContain('OLDEST_EXISTS=no');
    expect(result.stdout).toContain('NEWEST_OLD_EXISTS=yes');
    expect(result.stdout).toContain('RECENT_EXISTS=yes');
    const bytesLine = result.stdout.split('\n').find((l) => l.startsWith('STANDBY_BYTES=')) ?? '';
    const standbyBytes = Number(bytesLine.split('=')[1]);
    expect(standbyBytes).toBeGreaterThan(0);
    expect(standbyBytes).toBeLessThanOrEqual(4096);
    expect(result.stdout).toContain('STANDBY_HAS_TAIL=yes');
  });
});

describe('prune_standby_docker_cache bounds ca-backup images and BuildKit cache non-fatally', () => {
  const TARGET = 'a'.repeat(40);
  const SERVING = 'b'.repeat(40);
  const FALLBACK = 'e'.repeat(40);
  const PREV_STANDBY = '4'.repeat(40);
  const RECENT_1 = '1'.repeat(40);
  const OLD_2 = '2'.repeat(40);
  const OLD_3 = '3'.repeat(40);
  const PRESTAGED_KEPT_DIGEST = `sha256:${'c'.repeat(64)}`;
  const PRESTAGED_STALE_DIGEST = `sha256:${'d'.repeat(64)}`;
  const PRESTAGED_REPO = 'ghcr.io/smarter-software-piq/club-arena-engine';

  it('invokes prune_standby_docker_cache after cmd_build and cmd_certify without touching supabase_* images', () => {
    const script = readFileSync(root(STANDBY), 'utf8');
    const uncommented = script.replace(/^\s*#.*$/gm, '');
    expect(script).toContain('prune_standby_docker_cache()');
    expect(script).toContain(
      'STANDBY_BUILDER_MAX_USED_SPACE=${STANDBY_BUILDER_MAX_USED_SPACE:-4GB}'
    );
    expect(script).toContain('docker builder prune -af --max-used-space "$builder_cap"');
    expect(uncommented).not.toContain('docker image prune -a');

    const buildStart = script.indexOf('cmd_build() {');
    const buildEnd = script.indexOf('\nwrite_env() {', buildStart);
    expect(script.slice(buildStart, buildEnd)).toContain(
      'prune_standby_docker_cache "$sha" "$serving" "$fallback"'
    );

    const certifyStart = script.indexOf('cmd_certify() {');
    const certifyEnd = script.indexOf('\nTRIALS_FILE=', certifyStart);
    const certifyBody = script.slice(certifyStart, certifyEnd);
    const pruneIdx = certifyBody.indexOf('prune_standby_docker_cache "$sha"');
    const jsonPrintIdx = certifyBody.lastIndexOf('\nprint(json.dumps(doc))\n');
    expect(pruneIdx).toBeGreaterThan(0);
    expect(jsonPrintIdx).toBeGreaterThan(pruneIdx);

    // backup-engine.yml captures stdout+stderr (2>&1 | tee certificate.out) and
    // reads `tail -n 1 certificate.out` as certificate.json. Nothing may run or
    // log between the certificate heredoc terminator (PY) and `[ "$verdict" = pass ]`
    // (caught live on run 46972638893 when stderr post-prune log followed the JSON).
    const afterJsonHeredoc = certifyBody.slice(certifyBody.indexOf('\nPY\n', jsonPrintIdx) + 4);
    const nonCommentLinesAfterJson = afterJsonHeredoc
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#') && line !== '}');
    expect(nonCommentLinesAfterJson).toEqual(['[ "$verdict" = pass ]']);
  });

  it('prunes old standby tags beyond last 2 SHAs, stale prestaged digest refs, dangling images, and BuildKit cache >4GB while preserving target, active containers, and supabase_* images', () => {
    const result = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "ps -a")
            printf '%s\\n' \\
              supabase/postgres:15.8.1.048 \\
              kong:2.8.1 \\
              postgrest/postgrest:v12.2.3 \\
              club-arena-engine-standby:${TARGET}
            ;;
          "ps -aq")
            printf '%s\\n' c_pg c_kong c_engine
            ;;
          "container inspect")
            printf '%s\\n' \\
              sha256:0000000000000000000000000000000000000000000000000000000000000001 \\
              sha256:0000000000000000000000000000000000000000000000000000000000000002 \\
              sha256:${'a'.repeat(64)}
            ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${TARGET} \\
                  club-arena-engine-standby:${RECENT_1} \\
                  club-arena-engine-standby:${OLD_2} \\
                  club-arena-engine-standby:${OLD_3}
                ;;
              *${PRESTAGED_REPO}*)
                printf '%s\\n' \\
                  "${PRESTAGED_REPO}@${PRESTAGED_KEPT_DIGEST} sha256:${'a'.repeat(64)}" \\
                  "${PRESTAGED_REPO}@${PRESTAGED_STALE_DIGEST} sha256:${'9'.repeat(64)}"
                ;;
            esac
            ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*)
                case "$*" in
                  *${TARGET}*) echo "sha256:${'a'.repeat(64)}" ;;
                  *${RECENT_1}*) echo "sha256:${'1'.repeat(64)}" ;;
                  *${OLD_2}*) echo "sha256:${'2'.repeat(64)}" ;;
                  *${OLD_3}*) echo "sha256:${'3'.repeat(64)}" ;;
                esac
                ;;
              *)
                case "$*" in
                  *${TARGET}*) echo "2026-12-02T12:00:00Z" ;;
                  *${RECENT_1}*) echo "2026-12-02T11:00:00Z" ;;
                  *${OLD_2}*) echo "2026-12-02T09:00:00Z" ;;
                  *${OLD_3}*) echo "2026-12-02T07:00:00Z" ;;
                esac
                ;;
            esac
            ;;
          "builder prune")
            echo "simulated non-fatal buildkit prune failure" >&2
            return 1
            ;;
        esac
        return 0
      }
      prune_standby_docker_cache ${TARGET} ${TARGET}
      cat "$STATE_DIR/docker-calls"
    `);
    expect(result.status, result.stderr).toBe(0);
    const removedLines = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('image rm '))
      .join('\n');
    // Preserves target + newest 1 other SHA (= 2 total SHAs) and all Supabase/active images.
    expect(removedLines).not.toContain(`image rm club-arena-engine-standby:${TARGET}`);
    expect(removedLines).not.toContain(`image rm club-arena-engine-standby:${RECENT_1}`);
    expect(removedLines).not.toContain('supabase');
    expect(removedLines).not.toContain('kong');
    // Prunes older tags beyond last 2 SHAs.
    expect(removedLines).toContain(`image rm club-arena-engine-standby:${OLD_2}`);
    expect(removedLines).toContain(`image rm club-arena-engine-standby:${OLD_3}`);
    // Preserves prestaged ref pinned by target image ID, prunes stale unreferenced prestaged ref.
    expect(removedLines).not.toContain(`image rm ${PRESTAGED_REPO}@${PRESTAGED_KEPT_DIGEST}`);
    expect(removedLines).toContain(`image rm ${PRESTAGED_REPO}@${PRESTAGED_STALE_DIGEST}`);
    // Prunes dangling images (never -a) and caps all BuildKit cache (-af) at 4GB non-fatally.
    expect(result.stdout).toContain('image prune -f');
    expect(result.stdout).not.toContain('image prune -a');
    expect(result.stdout).toContain('builder prune -af --max-used-space 4GB');
    expect(result.stderr).toContain('simulated non-fatal buildkit prune failure');
    expect(result.stderr).toContain(
      'post-prune removed 2 stale standby image(s) and 1 prestaged ref(s); buildkit cap 4GB'
    );
  });

  it('preserves both target and serving SHAs and prunes all older unprotected standby tags when 2 protected SHAs exist', () => {
    const result = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "ps -a"|"ps -aq") return 0 ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${TARGET} \\
                  club-arena-engine-standby:${SERVING} \\
                  club-arena-engine-standby:${RECENT_1} \\
                  club-arena-engine-standby:${OLD_2}
                ;;
            esac
            ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*) echo "sha256:${'f'.repeat(64)}" ;;
              *) echo "2026-12-02T10:00:00Z" ;;
            esac
            ;;
        esac
        return 0
      }
      prune_standby_docker_cache ${TARGET} ${SERVING}
      cat "$STATE_DIR/docker-calls"
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain(`image rm club-arena-engine-standby:${TARGET}`);
    expect(result.stdout).not.toContain(`image rm club-arena-engine-standby:${SERVING}`);
    expect(result.stdout).toContain(`image rm club-arena-engine-standby:${RECENT_1}`);
    expect(result.stdout).toContain(`image rm club-arena-engine-standby:${OLD_2}`);
  });

  it('refuses to delete any standby engine image when serving SHA is empty/unreadable while still pruning stale prestaged refs, dangling images, and BuildKit cache (-af)', () => {
    const result = standbyShell(`
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "ps -a"|"ps -aq") return 0 ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${TARGET} \\
                  club-arena-engine-standby:${SERVING} \\
                  club-arena-engine-standby:${FALLBACK} \\
                  club-arena-engine-standby:${OLD_2}
                ;;
              *${PRESTAGED_REPO}*)
                printf '%s\\n' \\
                  "${PRESTAGED_REPO}@${PRESTAGED_KEPT_DIGEST} sha256:${'b'.repeat(64)}" \\
                  "${PRESTAGED_REPO}@${PRESTAGED_STALE_DIGEST} sha256:${'9'.repeat(64)}"
                ;;
            esac
            ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*)
                case "$*" in
                  *${TARGET}*) echo "sha256:${'a'.repeat(64)}" ;;
                  *${SERVING}*) echo "sha256:${'b'.repeat(64)}" ;;
                  *${FALLBACK}*) echo "sha256:${'e'.repeat(64)}" ;;
                  *${OLD_2}*) echo "sha256:${'2'.repeat(64)}" ;;
                esac
                ;;
              *) echo "2026-12-02T10:00:00Z" ;;
            esac
            ;;
        esac
        return 0
      }
      # Even if an outer shell variable was set, passing explicit empty serving must fail closed.
      STANDBY_SERVING_SHA="${SERVING}" prune_standby_docker_cache ${TARGET} ""
      echo "---EXPLICIT_EMPTY_DONE---"
      : > "$STATE_DIR/docker-calls-omitted"
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls-omitted"
        case "$1 $2" in
          "ps -a"|"ps -aq") return 0 ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' club-arena-engine-standby:${TARGET} club-arena-engine-standby:${OLD_2}
                ;;
            esac
            ;;
          "image inspect")
            case "$*" in
              *"{{.Id}}"*) echo "sha256:${'2'.repeat(64)}" ;;
              *) echo "2026-12-02T10:00:00Z" ;;
            esac
            ;;
        esac
        return 0
      }
      unset STANDBY_SERVING_SHA
      prune_standby_docker_cache ${TARGET}
      cat "$STATE_DIR/docker-calls"
      echo "---OMITTED---"
      cat "$STATE_DIR/docker-calls-omitted"
    `);
    expect(result.status, result.stderr).toBe(0);
    const [explicitCalls, omittedCalls] = result.stdout.split('---OMITTED---');
    const explicitRemoved = explicitCalls
      .split('\n')
      .filter((line) => line.startsWith('image rm '))
      .join('\n');
    // Zero $IMAGE_REPO:* tags deleted when serving is empty.
    expect(explicitRemoved).not.toContain('image rm club-arena-engine-standby:');
    // Prestaged ref pinned by kept serving image ID is preserved; unreferenced stale ref is pruned.
    expect(explicitRemoved).not.toContain(`image rm ${PRESTAGED_REPO}@${PRESTAGED_KEPT_DIGEST}`);
    expect(explicitRemoved).toContain(`image rm ${PRESTAGED_REPO}@${PRESTAGED_STALE_DIGEST}`);
    // Dangling images and full BuildKit cache (-af) still pruned safely.
    expect(explicitCalls).toContain('image prune -f');
    expect(explicitCalls).toContain('builder prune -af --max-used-space 4GB');
    expect(result.stderr).toContain('serving release unknown, no standby engine image removed');
    // Omitted serving with unset STANDBY_SERVING_SHA also refuses to prune $IMAGE_REPO:*.
    expect(omittedCalls).not.toContain('image rm club-arena-engine-standby:');
    expect(omittedCalls).toContain('builder prune -af --max-used-space 4GB');
  });

  it('cmd_run and cmd_build preserve serving and fallback images before rollback rehearsal even while $CONTAINER runs a previous standby image', () => {
    const result = standbyShell(
      `
      CERT_DIR="$STATE_DIR/certs"
      mkdir -p "$CERT_DIR"
      assert_isolated() { return 0; }
      assert_valid_copy() { return 0; }
      write_env() { : > "$STATE_DIR/engine.env"; }
      backup_disk_free_pct() { echo 50; }
      backup_inode_free_pct() { echo 50; }
      git() {
        case "$3" in
          fetch|cat-file) return 0 ;;
          archive)
            local tmp; tmp=$(mktemp -d "$STATE_DIR/arch.XXXXXX")
            mkdir -p "$tmp/server"
            tar -C "$tmp" -cf - server
            rm -rf "$tmp"
            return 0
            ;;
        esac
        return 0
      }
      echo 0 > "$STATE_DIR/built"
      docker() {
        echo "$*" >> "$STATE_DIR/docker-calls"
        case "$1 $2" in
          "image inspect")
            case "$*" in
              *"{{.Id}}"*)
                case "$*" in
                  *${TARGET}*) echo "sha256:${'a'.repeat(64)}" ;;
                  *${SERVING}*) echo "sha256:${'b'.repeat(64)}" ;;
                  *${FALLBACK}*) echo "sha256:${'e'.repeat(64)}" ;;
                  *${PREV_STANDBY}*) echo "sha256:${'4'.repeat(64)}" ;;
                  *${OLD_2}*) echo "sha256:${'2'.repeat(64)}" ;;
                esac
                return 0
                ;;
              *"{{.Created}}"*)
                case "$*" in
                  *${TARGET}*) echo "2026-12-03T05:00:00Z" ;;
                  *${PREV_STANDBY}*) echo "2026-12-03T04:00:00Z" ;;
                  *${SERVING}*) echo "2026-12-02T04:00:00Z" ;;
                  *${FALLBACK}*) echo "2026-12-01T04:00:00Z" ;;
                  *${OLD_2}*) echo "2026-12-01T01:00:00Z" ;;
                esac
                return 0
                ;;
              *${TARGET}*)
                [ "$(cat "$STATE_DIR/built")" = 1 ]
                return $?
                ;;
            esac
            return 0
            ;;
          "build -q")
            echo 1 > "$STATE_DIR/built"
            return 0
            ;;
          "ps -a")
            # $CONTAINER still holds PREV_STANDBY while cmd_build runs inside cmd_run!
            printf '%s\\n' club-arena-engine-standby:${PREV_STANDBY}
            ;;
          "ps -aq")
            printf '%s\\n' c_prev
            ;;
          "container inspect")
            printf '%s\\n' sha256:${'4'.repeat(64)}
            ;;
          "image ls")
            case "$*" in
              *club-arena-engine-standby*)
                printf '%s\\n' \\
                  club-arena-engine-standby:${TARGET} \\
                  club-arena-engine-standby:${PREV_STANDBY} \\
                  club-arena-engine-standby:${SERVING} \\
                  club-arena-engine-standby:${FALLBACK} \\
                  club-arena-engine-standby:${OLD_2}
                ;;
            esac
            ;;
        esac
        return 0
      }
      # Mirrors cmd_certify setting STANDBY_SERVING_SHA/STANDBY_FALLBACK_SHA before cmd_run "$sha".
      STANDBY_SERVING_SHA="${SERVING}" STANDBY_FALLBACK_SHA="${FALLBACK}" cmd_run "${TARGET}"
      cat "$STATE_DIR/docker-calls"
    `,
      validCopy
    );
    expect(result.status, result.stderr).toBe(0);
    const removedLines = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('image rm '))
      .join('\n');
    // TARGET, PREV_STANDBY ($CONTAINER), SERVING, and FALLBACK must ALL survive build-before-rollback-rehearsal.
    expect(removedLines).not.toContain(`image rm club-arena-engine-standby:${TARGET}`);
    expect(removedLines).not.toContain(`image rm club-arena-engine-standby:${PREV_STANDBY}`);
    expect(removedLines).not.toContain(`image rm club-arena-engine-standby:${SERVING}`);
    expect(removedLines).not.toContain(`image rm club-arena-engine-standby:${FALLBACK}`);
    // Unprotected older tag IS pruned, and BuildKit prune uses -af.
    expect(removedLines).toContain(`image rm club-arena-engine-standby:${OLD_2}`);
    expect(result.stdout).toContain('builder prune -af --max-used-space 4GB');
  });
});
