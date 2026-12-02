/**
 * LAW (2026-11-26, O29): a held migration does not block the commit below it.
 *
 * On 2026-11-25 22:54 CST (04:54Z on the 26th) main gained 6f062e8f0d1d, which
 * adds migration 20261126021630. It merged inside the migration hold before
 * the 01:00 CST cycle and the nightly release schema freeze, so it could not
 * install until 04:15 CST. Backup run 45758112198 answered the O7 rule,
 * "DEFERRED ... carries uninstalled ordinary migration(s)", and handed the
 * host back. One commit below sat a5e971803865: current release controls,
 * nothing uninstalled, ahead of the serving build. Nothing certified it, the
 * 01:00 CST cycle kept serving, and for more than five hours no commit on
 * main could be certified.
 *
 * Before the hand-back the `due` step now asks once for the newest shippable
 * commit below the held migration and certifies that instead. No fallback, or
 * any answer it could not read, is exactly the old hand-back.
 *
 * The scenarios run the workflow's own shell on a disposable git repository
 * with the real step-down script, the real release-control reader and the
 * real installed-migrations reader; ssh, gh, production and /health are local.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const backup = parse(read('.github/workflows/backup-engine.yml'));
const refresh = backup.jobs.refresh;
const certify = backup.jobs.certify;
const due = refresh.steps.find((s: any) => s.id === 'due');
const SCRIPT = 'scripts/release/step-down-past-held-migration.py';
const HELD = '20261126021630';
// A restore time this many minutes before now, in the copy receipt's own format.
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const cleanEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
}, 60_000);
function temp(prefix: string) {
  const dir = mkdtempSync(resolve(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

type Fixture = { repo: string; production: string; health: string; shas: Record<string, string> };

function fixture(controlMovesWithMigration = false): Fixture {
  const dir = temp('o29-law-');
  const repo = resolve(dir, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: cleanEnv() });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(resolve(repo, name)), { recursive: true });
      writeFileSync(resolve(repo, name), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'O29 fixture');
  git('config', 'commit.gpgsign', 'false');
  const stage = '.github/workflows/stage-engine-release.yml';
  const shas: Record<string, string> = {};
  shas.serving = commit('serving build', { 'server/src/a.ts': 'a\n', [stage]: 'v1\n' });
  shas.server = commit('engine change', { 'server/src/a.ts': 'b\n' });
  shas.control = controlMovesWithMigration
    ? shas.server
    : commit('release control change', { [stage]: 'v2\n' });
  shas.migration = commit('fix with a migration', {
    [`supabase/migrations/${HELD}_fix.sql`]: 'SELECT 1;\n',
    ...(controlMovesWithMigration ? { [stage]: 'v2\n' } : {}),
  });
  shas.docs = commit('docs only', { 'docs/note.md': 'n\n' });
  // Production's saved rows: one old installed migration, the held one absent.
  const signatures = spawnSync(
    'python3',
    [
      '-B',
      '-c',
      'import importlib.util,json,sys;s=importlib.util.spec_from_file_location("se",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps({"migrations":[["20260101000000","fixture"]],"functions":{k:k for k in m.SIGNATURES}}))',
      resolve(ROOT, 'server/standby/schema-evidence.py'),
    ],
    { encoding: 'utf8' }
  );
  const production = resolve(dir, 'production.json');
  writeFileSync(production, signatures.stdout);
  const health = resolve(dir, 'health.json');
  writeFileSync(health, JSON.stringify({ running: true, releaseSha: shas.serving }));
  return { repo, production, health: pathToFileURL(health).href, shas };
}

// The step's two readers run for real from this checkout, against the saved
// production rows; its bounded waits are shortened to one second.
const HARNESS = `sha256sum() { echo "0000000000000000000000000000000000000000000000000000000000000000  $1"; }
ssh() {
  echo "ssh $*" >> "$CALLS"
  case "$*" in
    *"python3 - '"*) cat > /dev/null; echo "LEASE_RELEASED" >> "$CALLS" ;;
    *"restoredAt"*) echo "\${COPY_STAMP:-2026-11-26T04:00:00Z}" ;;
    *"restored-by"*) echo "\${COPY_RESTORED_BY:-}" ;;
    *"schemaEvidenceSha256"*) echo "\${COPY_EVIDENCE_SHA:-}" ;;
    *"schema-evidence.json"*) [ -n "\${COPY_EVIDENCE_FILE:-}" ] && cat "$COPY_EVIDENCE_FILE" || echo "" ;;
    *) echo "" ;;
  esac
}
curl() {
  echo "curl $*" >> "$CALLS"
  if [ -n "\${LIVE_HEALTH_JSON:-}" ]; then
    printf '%s\\n' "$LIVE_HEALTH_JSON"
    return 0
  fi
  return 1
}
python3() {
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = ${SCRIPT} ]; then
    shift 2
    local is_check=0
    for arg in "$@"; do
      if [ "$arg" = --check-prequal-only ]; then is_check=1; break; fi
    done
    if [ "$is_check" = 1 ]; then
      command python3 -B "$LAW_ROOT/${SCRIPT}" "$@"
    else
      command python3 -B "$LAW_ROOT/${SCRIPT}" "$@" --prequal "$LAW_ROOT/scripts/ci/read-engine-prequalification.py" \\
        --installed-tool "$LAW_ROOT/server/scripts/engine-release-installed-migrations.py" \\
        --production "$PRODUCTION" --health-url "$HEALTH_URL"
    fi
    return
  fi
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = server/scripts/engine-release-installed-migrations.py ]; then
    shift 2
    local args=() previous=''
    for arg in "$@"; do
      if [ "$previous" = --wait ]; then args+=(1); else args+=("$arg"); fi
      previous="$arg"
    done
    echo "refresh-due \${args[*]}" >> "$CALLS"
    command python3 -B "$LAW_ROOT/server/scripts/engine-release-installed-migrations.py" "\${args[@]}" --production "$PRODUCTION"
    return
  fi
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = scripts/release/copy-age.py ]; then
    shift 2
    command python3 -B "$LAW_ROOT/scripts/release/copy-age.py" "$@"
    return
  fi
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = scripts/release/backup-step-helpers.py ]; then
    shift 2
    command python3 -B "$LAW_ROOT/scripts/release/backup-step-helpers.py" "$@"
    return
  fi
  command python3 "$@"
}
`;

type PrequalMock = Record<
  string,
  | 'passed'
  | 'failed'
  | 'pending'
  | 'absent'
  | 'FAIL'
  | { status: string; conclusion?: string; id?: number }
>;
type StatusMock = Record<
  string,
  | {
      state: string;
      description?: string;
      target_url?: string;
      rehearsedServingSha?: string;
    }
  | 'FAIL'
>;

function writeFakeGh(binDir: string, prequal: PrequalMock = {}, statuses: StatusMock = {}) {
  mkdirSync(binDir, { recursive: true });
  const prequalFile = resolve(binDir, 'prequal-mock.json');
  const statusFile = resolve(binDir, 'status-mock.json');
  writeFileSync(prequalFile, JSON.stringify(prequal));
  writeFileSync(statusFile, JSON.stringify(statuses));
  writeFileSync(
    resolve(binDir, 'gh'),
    `#!/usr/bin/env python3
import io, json, os, re, sys, zipfile
args = sys.argv[1:]
calls = os.environ.get('CALLS')
if calls:
    with open(calls, 'a') as f:
        f.write('gh ' + ' '.join(args) + '\\n')
if not args or args[0] != 'api':
    sys.exit(1)
url = args[1] if len(args) > 1 else ''
jq_expr = args[args.index('--jq') + 1] if '--jq' in args else None
prequal = json.load(open(${JSON.stringify(prequalFile)}))
statuses = json.load(open(${JSON.stringify(statusFile)}))

if 'engine-release-prequalification.yml/runs' in url:
    m = re.search(r'head_sha=([0-9a-f]{40})', url)
    if not m:
        sys.exit(1)
    sha = m.group(1)
    entry = prequal.get(sha)
    if entry is None or entry == 'FAIL':
        sys.exit(1)
    if entry == 'absent':
        print(json.dumps({'workflow_runs': []}))
        sys.exit(0)
    if entry == 'passed':
        run = {'id': 46050162216, 'head_sha': sha, 'status': 'completed', 'conclusion': 'success'}
    elif entry == 'failed':
        run = {'id': 46052191027, 'head_sha': sha, 'status': 'completed', 'conclusion': 'failure'}
    elif entry == 'pending':
        run = {'id': 46052191028, 'head_sha': sha, 'status': 'in_progress', 'conclusion': None}
    else:
        run = {'id': entry.get('id', 46052191027), 'head_sha': sha, 'status': entry['status'], 'conclusion': entry.get('conclusion')}
    print(json.dumps({'workflow_runs': [run]}))
    sys.exit(0)

m_art = re.search(r'actions/runs/([0-9]+)/artifacts', url)
if m_art:
    rid = m_art.group(1)
    for sha, entry in statuses.items():
        if isinstance(entry, dict) and str(entry.get('target_url', '')).endswith('/actions/runs/' + rid):
            if entry.get('rehearsedServingSha'):
                print(rid)
                sys.exit(0)
    print('')
    sys.exit(0)

m_zip = re.search(r'actions/artifacts/([0-9]+)/zip', url)
if m_zip:
    rid = m_zip.group(1)
    for sha, entry in statuses.items():
        if isinstance(entry, dict) and str(entry.get('target_url', '')).endswith('/actions/runs/' + rid):
            rehearsed = entry.get('rehearsedServingSha')
            if rehearsed:
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, 'w') as zf:
                    zf.writestr('certificate.json', json.dumps({'rehearsedServingSha': rehearsed}))
                sys.stdout.buffer.write(buf.getvalue())
                sys.exit(0)
    sys.exit(1)

m = re.search(r'commits/([0-9a-f]{40})/statuses', url)
if m:
    sha = m.group(1)
    entry = statuses.get(sha)
    if entry == 'FAIL':
        sys.exit(1)
    rows = [] if entry is None else [{
        'context': 'backup-engine/certified',
        'state': entry['state'],
        'description': entry.get('description', ''),
        'target_url': entry.get('target_url', ''),
    }]
    if jq_expr is not None:
        if rows:
            r = rows[0]
            if '\\\\t' in jq_expr or '\\t' in jq_expr:
                print(f"{r['state']}\\t{r['description']}")
            else:
                print(f"{r['state']}|{r['target_url']}|{r['description']}")
        sys.exit(0)
    print(json.dumps(rows))
    sys.exit(0)

sys.exit(1)
`,
    { mode: 0o755 }
  );
}

function runDue(
  f: Fixture,
  env: Record<string, string>,
  mocks: { prequal?: PrequalMock; statuses?: StatusMock; copyMatchesProduction?: boolean } = {}
) {
  const dir = temp('o29-run-');
  const binDir = resolve(dir, 'bin');
  writeFakeGh(binDir, mocks.prequal, mocks.statuses);
  const output = resolve(dir, 'github-output');
  const calls = resolve(dir, 'calls');
  const summary = resolve(dir, 'summary.md');
  let copyEvidenceFile = '';
  let copyEvidenceSha = '';
  if (mocks.copyMatchesProduction) {
    const prod = JSON.parse(readFileSync(f.production, 'utf8'));
    const body = JSON.stringify({
      schema: 'club-arena-schema-evidence/v1',
      migrations: prod.migrations,
      functions: Object.fromEntries(
        Object.entries(prod.functions as Record<string, string>).map(([sig, defn]) => [
          sig,
          createHash('sha256').update(defn).digest('hex'),
        ])
      ),
      dumpSha256: 'a'.repeat(64),
    });
    copyEvidenceFile = resolve(dir, 'copy-evidence.json');
    writeFileSync(copyEvidenceFile, body);
    copyEvidenceSha = createHash('sha256').update(body).digest('hex');
  }
  const baseEnv = cleanEnv();
  const result = spawnSync('bash', ['-c', HARNESS + String(due.run)], {
    encoding: 'utf8',
    cwd: f.repo,
    env: {
      ...baseEnv,
      PATH: `${binDir}:${baseEnv.PATH ?? ''}`,
      HOME: dir,
      CALLS: calls,
      LAW_ROOT: ROOT,
      PRODUCTION: f.production,
      HEALTH_URL: f.health,
      COPY_EVIDENCE_FILE: copyEvidenceFile,
      COPY_EVIDENCE_SHA: copyEvidenceSha,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      SSH_KEY: 'fixture-key-not-a-credential',
      STANDBY_HOST: '192.0.2.1',
      STANDBY_HOST_KEY: '192.0.2.1 ssh-ed25519 AAAA',
      STATUS_CONTEXT: 'backup-engine/certified',
      DATABASE_URL: 'postgres://fixture',
      GITHUB_REPOSITORY: 'fixture/repo',
      MODE: 'auto',
      EVENT: 'push',
      RUN_ID: '888',
      RUN_ATTEMPT: '1',
      FREEZE_BASELINE: '',
      PLAN_PRIORITY: 'none',
      POST_SEAL: '',
      SEALED_SHA: '',
      INPUT_SHA: '',
      AFTER_CYCLE: '',
      ...env,
    },
  });
  const text = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
  return { ...result, out: text(output), calls: text(calls), summary: text(summary) };
}

describe('a held migration does not block the commit below it (O29)', () => {
  it('the decision logic passes its own offline cases on a real git repository', () => {
    const r = spawnSync(
      'python3',
      ['-B', resolve(ROOT, 'tests/operations/step-down-past-held-migration.test.py')],
      { encoding: 'utf8', env: cleanEnv() }
    );
    expect(r.status, r.stderr).toBe(0);
  }, 120_000);

  it('the due step wires O29/O37 prequal check + unified step-down, and every later consumer prefers its answer', () => {
    const run = String(due.run);
    // O37: one --check-prequal-only check and one unified step-down call with --repo.
    expect(run.split(`python3 -B ${SCRIPT}`).length - 1).toBe(2);
    expect(run).toContain('--check-prequal-only');
    expect(run).toContain('--repo "${GITHUB_REPOSITORY:-}"');
    expect(run).toContain('--skip-failed-prequal');
    expect(run).toContain('--producer "${GITHUB_SHA:-}"');
    expect(run).toContain('--input-sha "${INPUT_SHA:-}"');
    // Both calls are tried before the hand-back, never after it.
    expect(run.indexOf(`python3 -B ${SCRIPT}`)).toBeLessThan(run.indexOf('DEFERRED: $SHA carries'));
    expect(run.lastIndexOf(`python3 -B ${SCRIPT}`)).toBeLessThan(
      run.indexOf('DEFERRED: $SHA carries')
    );
    expect(run).toContain('echo "sha=$fallback" >> "$GITHUB_OUTPUT"');
    expect(due.env.INPUT_SHA).toBe('${{ github.event.inputs.sha }}');
    expect(due.env.AFTER_CYCLE).toBe('${{ github.event.inputs.after_cycle }}');
    // The control is never moved: the selector's producer provenance depends on it.
    expect(run).not.toMatch(/control_sha=.*GITHUB_OUTPUT/);
    const preferred =
      '${{ steps.due.outputs.sha || steps.late_retarget.outputs.sha || needs.plan.outputs.sha }}';
    expect(refresh.outputs.sha).toBe(preferred);
    expect(refresh.steps.find((s: any) => s.id === 'late_priority').env.SHA).toBe(preferred);
    // Certify reads the refresh job's sha for its pending mark, policy, soak, artifact and verdict.
    const fromRefresh = JSON.stringify(certify).split(
      'needs.refresh.outputs.sha || needs.plan.outputs.sha'
    );
    expect(fromRefresh.length - 1).toBeGreaterThanOrEqual(5);
    // Both refresh and certify sparse checkouts hold the script they run.
    const refreshCheckout = refresh.steps.find((s: any) =>
      String(s.uses ?? '').startsWith('actions/checkout')
    );
    expect(String(refreshCheckout.with['sparse-checkout']).split('\n')).toContain(SCRIPT);
    const certifyCheckout = certify.steps.find((s: any) =>
      String(s.uses ?? '').startsWith('actions/checkout')
    );
    expect(String(certifyCheckout.with['sparse-checkout']).split('\n')).toContain(SCRIPT);
    // No new trigger, timer or dispatch came with it.
    expect(run).not.toMatch(/gh workflow run|\/dispatches/);
  });

  it("tonight's shape: the push run of the migration commit certifies the release-control commit below it", () => {
    const f = fixture();
    const { migration, control } = f.shas;
    const r = runDue(f, { SHA: migration, CONTROL: migration, GITHUB_SHA: migration });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      `STEPPED DOWN: ${migration} carries held migration(s) (${HELD}) not installed until the dispatcher's window; certifying ${control}, the newest shippable commit below it.`
    );
    expect(r.out).toContain(`sha=${control}\n`);
    expect(r.out).toMatch(/^due=true$/m);
    expect(r.out).not.toContain('deferred=1');
    expect(r.stdout).not.toContain('DEFERRED:');
    expect(r.calls).not.toContain('LEASE_RELEASED');
    expect(r.summary).toContain(`STEPPED DOWN \`${migration}\` -> \`${control}\``);
    // The copy is judged again for the commit that will be certified, with the run's own control.
    expect(r.calls).toContain(`--control ${migration} --sha ${control}`);
  }, 60_000);

  it('a post-seal run whose target already sits below the held migration certifies that target', () => {
    const f = fixture();
    const { serving, control, docs } = f.shas;
    const r = runDue(f, {
      EVENT: 'repository_dispatch',
      MODE: 'force',
      POST_SEAL: '1',
      SEALED_SHA: serving,
      SHA: control,
      CONTROL: docs,
      GITHUB_SHA: docs,
      HEALTH_URL: 'file:///nonexistent-o29-health.json',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`NOT HELD: migration(s) (${HELD})`);
    expect(r.out).toContain(`sha=${control}\n`);
    expect(r.out).not.toContain('deferred=1');
    expect(r.calls).not.toContain('LEASE_RELEASED');
  }, 60_000);

  it('a Backup after keep-serving run steps down; with an explicit sha it certifies exactly that sha', () => {
    const f = fixture();
    const { control, docs, migration } = f.shas;
    const after = runDue(f, {
      EVENT: 'workflow_dispatch',
      MODE: 'force',
      AFTER_CYCLE: '2026-11-26T01',
      SHA: docs,
      CONTROL: docs,
      GITHUB_SHA: docs,
    });
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout).toContain(`STEPPED DOWN: ${docs} carries held migration(s) (${HELD})`);
    expect(after.out).toContain(`sha=${control}\n`);
    for (const env of [
      { AFTER_CYCLE: '2026-11-26T01', INPUT_SHA: migration },
      { AFTER_CYCLE: '', INPUT_SHA: '' },
      { AFTER_CYCLE: '', INPUT_SHA: migration },
    ]) {
      const exact = runDue(f, {
        EVENT: 'workflow_dispatch',
        MODE: 'force',
        SHA: migration,
        CONTROL: docs,
        GITHUB_SHA: docs,
        ...env,
      });
      expect(exact.status, exact.stderr).toBe(0);
      expect(exact.stdout).not.toContain('STEPPED DOWN');
      expect(exact.stdout).not.toContain('NOT HELD');
      expect(exact.stdout).not.toContain('DEFERRED:');
      expect(exact.out).not.toMatch(/^sha=/m);
      expect(exact.out).not.toContain('deferred=1');
    }
  }, 120_000);

  it('no shippable commit below: a push run hands back exactly as before and says why', () => {
    const f = fixture(true);
    const { migration, docs } = f.shas;
    const r = runDue(f, { SHA: migration, CONTROL: migration, GITHUB_SHA: migration });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      `DEFERRED: ${migration} carries uninstalled ordinary migration(s) (${HELD}) still absent from production after wait; certifying on a copy lacking them can never be selected. Host handed back cleanly, no status written. No commit below was certified:`
    );
    expect(r.stdout).toContain('release controls that differ');
    expect(r.out).toContain('deferred=1');
    expect(r.out).not.toMatch(/^sha=/m);
    expect(r.calls).toContain('LEASE_RELEASED');
    // FM2 (2026-11-28): the keep-serving run (after_cycle, no INPUT_SHA) in the
    // same position now honors held=1 deferral instead of wasting 48m certifying
    // an unselectable commit on a copy lacking its migrations.
    const after = runDue(f, {
      EVENT: 'workflow_dispatch',
      MODE: 'auto',
      AFTER_CYCLE: '2026-11-26T01',
      SHA: docs,
      CONTROL: docs,
      GITHUB_SHA: docs,
    });
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout).toContain(`DEFERRED: ${docs} carries uninstalled ordinary migration(s)`);
    expect(after.out).toContain('deferred=1');
    expect(after.out).not.toMatch(/^sha=/m);
    expect(after.calls).toContain('LEASE_RELEASED');
  }, 120_000);

  it('could not tell is never a step down: an unreadable serving build or a retargeted run hands back', () => {
    const f = fixture();
    const { migration, docs } = f.shas;
    const blind = runDue(f, {
      SHA: migration,
      CONTROL: migration,
      GITHUB_SHA: migration,
      HEALTH_URL: 'file:///nonexistent-o29-health.json',
    });
    expect(blind.status, blind.stderr).toBe(0);
    expect(blind.stdout).toContain(`DEFERRED: ${migration} carries`);
    expect(blind.stdout).toContain(
      'No commit below was certified: could not tell (the serving build could not be read) (CLAUDE.md 10.86).'
    );
    expect(blind.out).toContain('deferred=1');
    expect(blind.out).not.toMatch(/^sha=/m);
    // A retargeted run's control is not its own commit: the selector would refuse the certificate.
    const retargeted = runDue(f, { SHA: docs, CONTROL: docs, GITHUB_SHA: migration });
    expect(retargeted.status, retargeted.stderr).toBe(0);
    expect(retargeted.stdout).toContain(`DEFERRED: ${docs} carries`);
    expect(retargeted.stdout).toContain('retargeted');
    expect(retargeted.out).toContain('deferred=1');
    expect(retargeted.out).not.toMatch(/^sha=/m);
  }, 120_000);

  it('the freeze baseline, a booking and a forced push are still exempt from both rules', () => {
    const f = fixture();
    const { migration } = f.shas;
    for (const env of [{ FREEZE_BASELINE: '1' }, { PLAN_PRIORITY: 'booking' }, { MODE: 'force' }]) {
      const r = runDue(f, { SHA: migration, CONTROL: migration, GITHUB_SHA: migration, ...env });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain('STEPPED DOWN');
      expect(r.stdout).not.toContain('DEFERRED:');
      expect(r.out).not.toMatch(/^sha=/m);
      expect(r.out).not.toContain('deferred=1');
    }
  }, 120_000);

  it('the step-down script stays outside the release-control projection and is documented', () => {
    const prequal = read('scripts/ci/read-engine-prequalification.py');
    const inputs = prequal.slice(
      prequal.indexOf('CONTROL_INPUTS = ['),
      prequal.indexOf(']', prequal.indexOf('CONTROL_INPUTS = ['))
    );
    expect(inputs).not.toContain('scripts/release');
    expect(read('docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md')).toContain(
      '## A Held Migration Does Not Block The Commit Below It (O29, 2026-11-26)'
    );
  });
});

describe('prequalification-aware pre-soak step-down and hand-back (O37)', () => {
  function fixturePrequal(): Fixture {
    const dir = temp('o37-law-');
    const repo = resolve(dir, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: cleanEnv() });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const commit = (message: string, files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(resolve(repo, name)), { recursive: true });
        writeFileSync(resolve(repo, name), text);
      }
      git('add', '-A');
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'O37 fixture');
    git('config', 'commit.gpgsign', 'false');
    const stage = '.github/workflows/stage-engine-release.yml';
    const shas: Record<string, string> = {};
    shas.serving = commit('serving build', { 'server/src/a.ts': 'a\n', [stage]: 'v1\n' });
    shas.good = commit('good engine commit (same control)', {
      'server/src/a.ts': 'b\n',
      [stage]: 'v2\n',
    });
    shas.badPrequal = commit('commit whose prequalification failed', {
      'server/src/a.ts': 'c\n',
    });
    shas.heldMig = commit('commit carrying held migration above badPrequal', {
      [`supabase/migrations/${HELD}_fix.sql`]: 'SELECT 1;\n',
    });
    const signatures = spawnSync(
      'python3',
      [
        '-B',
        '-c',
        'import importlib.util,json,sys;s=importlib.util.spec_from_file_location("se",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps({"migrations":[["20260101000000","fixture"]],"functions":{k:"a"*64 for k in m.SIGNATURES}}))',
        resolve(ROOT, 'server/standby/schema-evidence.py'),
      ],
      { encoding: 'utf8' }
    );
    const production = resolve(dir, 'production.json');
    writeFileSync(production, signatures.stdout);
    const health = resolve(dir, 'health.json');
    writeFileSync(health, JSON.stringify({ running: true, releaseSha: shas.serving }));
    return { repo, production, health: pathToFileURL(health).href, shas };
  }

  it('steps down directly when target failed prequalification (no pending migration), and skips prequal-failed commits when stepping past a held migration', () => {
    const f = fixturePrequal();
    const { good, badPrequal, heldMig } = f.shas;

    // Direct pre-soak prequal failure (no pending migrations): steps down badPrequal -> good.
    const direct = runDue(
      f,
      { SHA: badPrequal, CONTROL: badPrequal, GITHUB_SHA: badPrequal },
      { prequal: { [badPrequal]: 'failed', [good]: 'passed' } }
    );
    expect(direct.status, direct.stderr).toBe(0);
    expect(direct.stdout).toContain(
      `STEPPED DOWN: ${badPrequal} failed Engine release prequalification (failure, run 46052191027); certifying ${good}, the newest shippable commit below it.`
    );
    expect(direct.out).toContain(`sha=${good}\n`);
    expect(direct.out).not.toContain('deferred=1');
    expect(direct.calls).not.toContain('LEASE_RELEASED');
    expect(direct.summary).toContain(`STEPPED DOWN \`${badPrequal}\` -> \`${good}\``);

    // 2026-11-27 replay (Backup 46054761856): heldMig above badPrequal above good
    // steps past BOTH the held migration AND the prequal-failed commit straight to good.
    const chained = runDue(
      f,
      { SHA: heldMig, CONTROL: heldMig, GITHUB_SHA: heldMig },
      { prequal: { [heldMig]: 'pending', [badPrequal]: 'failed', [good]: 'passed' } }
    );
    expect(chained.status, chained.stderr).toBe(0);
    expect(chained.stdout).toContain(
      `STEPPED DOWN: ${heldMig} carries held migration(s) (${HELD}) not installed until the dispatcher's window; certifying ${good}, the newest shippable commit below it.`
    );
    expect(chained.out).toContain(`sha=${good}\n`);
    expect(chained.out).not.toContain('deferred=1');
    expect(chained.calls).not.toContain('LEASE_RELEASED');
  }, 120_000);

  it('releases the host in seconds via O10 ALREADY CERTIFIED when the stepped-down good ancestor is already certified for the current copy and live serving engine, and re-certifies when rehearsedServingSha is stale (O37b BUG 1A)', () => {
    const f = fixturePrequal();
    const { serving, good, badPrequal } = f.shas;
    const oldServing = '9'.repeat(40);
    // Compute the exact comparable installed-migrations digest that refresh-due emits for `good`.
    const compRun = spawnSync(
      'python3',
      [
        '-B',
        resolve(ROOT, 'server/scripts/engine-release-installed-migrations.py'),
        'refresh-due',
        '--copy-evidence',
        '/dev/null',
        '--control',
        badPrequal,
        '--sha',
        good,
        '--wait',
        '1',
        '--production',
        f.production,
      ],
      { encoding: 'utf8', cwd: f.repo, env: cleanEnv() }
    );
    const comparable = /^comparable=([0-9a-f]{64})$/m.exec(compRun.stdout)?.[1];
    expect(comparable).toMatch(/^[0-9a-f]{64}$/);

    // Matching rehearsedServingSha == live serving: hands host back in seconds.
    const r = runDue(
      f,
      {
        SHA: badPrequal,
        CONTROL: badPrequal,
        GITHUB_SHA: badPrequal,
        LIVE_HEALTH_JSON: JSON.stringify({ running: true, releaseSha: serving }),
      },
      {
        copyMatchesProduction: true,
        prequal: { [badPrequal]: 'failed', [good]: 'passed' },
        statuses: {
          [good]: {
            state: 'success',
            description: `Certified on the Backup Engine; installed migrations ${comparable}`,
            target_url: 'https://github.com/fixture/repo/actions/runs/46090000001',
            rehearsedServingSha: serving,
          },
        },
      }
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      `STEPPED DOWN: ${badPrequal} failed Engine release prequalification`
    );
    expect(r.stdout).toContain(
      `ALREADY CERTIFIED: ${good} already carries backup-engine/certified = success for current installed migrations (${comparable})`
    );
    expect(r.out).toContain(`sha=${good}\n`);
    expect(r.out).toContain('due=false\n');
    expect(r.out).toContain('deferred=1\n');
    expect(r.calls).toContain('LEASE_RELEASED');

    // Stale rehearsedServingSha != live serving (O37b BUG 1A): must NOT defer,
    // must keep lease and re-certify `good` against the current live serving engine.
    const stale = runDue(
      f,
      {
        SHA: badPrequal,
        CONTROL: badPrequal,
        GITHUB_SHA: badPrequal,
        LIVE_HEALTH_JSON: JSON.stringify({ running: true, releaseSha: serving }),
      },
      {
        copyMatchesProduction: true,
        prequal: { [badPrequal]: 'failed', [good]: 'passed' },
        statuses: {
          [good]: {
            state: 'success',
            description: `Certified on the Backup Engine; installed migrations ${comparable}`,
            target_url: 'https://github.com/fixture/repo/actions/runs/46090000002',
            rehearsedServingSha: oldServing,
          },
        },
      }
    );
    expect(stale.status, stale.stderr).toBe(0);
    expect(stale.stdout).toContain(
      `STEPPED DOWN: ${badPrequal} failed Engine release prequalification`
    );
    expect(stale.stdout).not.toContain('ALREADY CERTIFIED');
    expect(stale.out).toContain(`sha=${good}\n`);
    expect(stale.out).not.toContain('deferred=1');
    expect(stale.calls).not.toContain('LEASE_RELEASED');
  }, 60_000);

  // 2026-11-29: #12405 changed what a restore does at 10:12 Chicago; its own
  // certification reused the 04:26 copy, and the changed restore first ran at
  // 14:42 on the only build that could ship at 16:00. It had broken the rig.
  it('a rig change newer than the copy forces a fresh copy; an older one, or a freeze baseline, does not', () => {
    const f = fixturePrequal();
    const { good } = f.shas;
    const at = (date: string, ...args: string[]) => {
      const r = spawnSync('git', args, {
        cwd: f.repo,
        encoding: 'utf8',
        env: { ...cleanEnv(), GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    const run = (sha: string, env: Record<string, string> = {}) =>
      runDue(
        f,
        { SHA: sha, CONTROL: sha, GITHUB_SHA: sha, ...env },
        { copyMatchesProduction: true, prequal: { [sha]: 'passed' } }
      );
    // No rig file anywhere in history: exactly as before (on a copy young
    // enough to rehearse on; the age rule has its own test below).
    const before = run(good, { COPY_STAMP: minutesAgo(10) });
    expect(before.status, before.stderr).toBe(0);
    expect(before.out).toContain('due=false\n');
    expect(before.stdout).not.toContain('RIG CHANGED');

    // The rig changes at 16:12Z on 2026-11-29; the copy was restored at 10:26Z.
    at('2026-11-29T16:12:00Z', 'checkout', '-q', '-b', 'rig', good);
    mkdirSync(resolve(f.repo, 'server/standby'), { recursive: true });
    writeFileSync(resolve(f.repo, 'server/standby/standby-engine.sh'), '# restore now snapshots\n');
    at('2026-11-29T16:12:00Z', 'add', '-A');
    at('2026-11-29T16:12:00Z', 'commit', '-q', '-m', 'rig: the restore captures a snapshot');
    const rig = at('2026-11-29T16:12:00Z', 'rev-parse', 'HEAD');

    const stale = run(rig, { COPY_STAMP: '2026-11-29T10:26:18Z' });
    expect(stale.status, stale.stderr).toBe(0);
    expect(stale.stderr).toContain(
      'RIG CHANGED: the Backup rig (server/standby or backup-engine.yml) changed at 2026-11-29T16:12:00Z, after this copy was restored (2026-11-29T10:26:18Z)'
    );
    expect(stale.summary).toContain('RIG CHANGED after the copy was restored');
    expect(stale.out).toContain('due=true\n');
    expect(stale.out).not.toContain('deferred=1');
    expect(stale.calls).not.toContain('LEASE_RELEASED');

    // A copy restored after the change has already run the changed rig.
    const fresh = run(rig, { COPY_STAMP: minutesAgo(10) });
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stderr).not.toContain('RIG CHANGED');
    expect(fresh.out).toContain('due=false\n');

    // The 04:00 freeze baseline keeps its frozen copy.
    const frozen = run(rig, { COPY_STAMP: '2026-11-29T10:26:18Z', FREEZE_BASELINE: '1' });
    expect(frozen.stderr).not.toContain('RIG CHANGED');

    // 2026-12-01 (10:22Z after #12450, 13:17Z after #12462): a run on the
    // PARENT commit restored the copy minutes after the workflow change
    // merged. The copy's time is newer than the change, but the changed
    // export step never ran. The copy names the commit whose run restored it.
    at('2026-11-29T16:12:00Z', 'checkout', '-q', '-b', 'workflow', good);
    mkdirSync(resolve(f.repo, '.github/workflows'), { recursive: true });
    writeFileSync(
      resolve(f.repo, '.github/workflows/backup-engine.yml'),
      '# export holds a lock\n'
    );
    at('2026-11-29T16:12:00Z', 'add', '-A');
    at('2026-11-29T16:12:00Z', 'commit', '-q', '-m', 'rig: the export holds a lock');
    const changed = at('2026-11-29T16:12:00Z', 'rev-parse', 'HEAD');
    at('2026-11-29T16:20:00Z', 'commit', '-q', '--allow-empty', '-m', 'a later commit');
    const later = at('2026-11-29T16:20:00Z', 'rev-parse', 'HEAD');
    const young = minutesAgo(10);

    const byParent = run(changed, { COPY_STAMP: young, COPY_RESTORED_BY: good });
    expect(byParent.status, byParent.stderr).toBe(0);
    expect(byParent.stderr).toContain(
      `RIG CHANGED: this copy was restored by a run of ${good.slice(0, 12)}, which does not carry the Backup workflow change ${changed.slice(0, 12)}`
    );
    expect(byParent.out).toContain('due=true\n');

    // Restored by the change itself, or by anything after it: reused.
    for (const by of [changed, later]) {
      const proven = run(later, { COPY_STAMP: young, COPY_RESTORED_BY: by });
      expect(proven.stderr).not.toContain('RIG CHANGED');
      expect(proven.out).toContain('due=false\n');
    }
    // A run on the older commit never undoes a newer restore.
    const older = run(good, { COPY_STAMP: young, COPY_RESTORED_BY: later });
    expect(older.stderr).not.toContain('RIG CHANGED');
    expect(older.out).toContain('due=false\n');
    // No record, a malformed record or an unknown commit changes nothing (10.86).
    for (const by of ['', 'not-a-commit', 'f'.repeat(40)]) {
      const unknown = run(changed, { COPY_STAMP: young, COPY_RESTORED_BY: by });
      expect(unknown.status, unknown.stderr).toBe(0);
      expect(unknown.stderr).not.toContain('RIG CHANGED');
      expect(unknown.out).toContain('due=false\n');
    }

    // It is decided before a standing success can hand the host back, once.
    const script = String(due.run);
    const call =
      'due=$(python3 -B scripts/release/copy-age.py rig "$due" "$stamp" "${FREEZE_BASELINE:-}" "$CONTROL" "${GITHUB_SHA:-}" "$restored_by" || echo "$due")';
    expect(script.split(call).length - 1).toBe(1);
    expect(script.indexOf(call)).toBeLessThan(
      script.indexOf('# O10/O37b/FM3/FM4: standing success matching')
    );
    expect(script.indexOf("'cat /var/lib/club-arena-standby/restored-by'")).toBeLessThan(
      script.indexOf(call)
    );
    // The restore step is the only writer of that record, after the restore, pinned to $CONTROL_SHA.
    const ship = refresh.steps.find((s: any) => s.name === 'Ship to the standby host and restore');
    const shipRun = String(ship.run);
    expect(shipRun.indexOf('standby-engine seed seed')).toBeGreaterThan(0);
    expect(shipRun.indexOf('/var/lib/club-arena-standby/restored-by')).toBeGreaterThan(
      shipRun.indexOf('standby-engine seed seed')
    );
    expect(shipRun).toContain(
      String.raw`$CONTROL_SHA > \"\$rb.tmp\" && mv -f \"\$rb.tmp\" \"\$rb\"`
    );
    expect(
      read('.github/workflows/backup-engine.yml').split('club-arena-standby/restored-by').length - 1
    ).toBe(2);
    const source = read('scripts/release/copy-age.py');
    expect(source).toContain(
      'RIG_PATHS = ("server/standby", ".github/workflows/backup-engine.yml")'
    );
    expect(source).toContain('git("merge-base", "--is-ancestor", change, restored_by)');
  }, 120_000);

  // 2026-12-01: runs 46305666542 and 46598193842 each refused a healthy build
  // with from_never_dealt. Both rehearsed on a copy of production taken hours
  // earlier (about 4 h and 15 h); the engine came up live and dealt no hand in
  // its 300 s. Every certification on a copy under 90 minutes old dealt in
  // seconds, and each refused build passed on the next run's fresh copy.
  it('a copy older than 90 minutes is restored before a build is rehearsed on it; a younger one, a freeze baseline or an unreadable age is not', () => {
    const f = fixturePrequal();
    const { good } = f.shas;
    const run = (env: Record<string, string> = {}) =>
      runDue(
        f,
        { SHA: good, CONTROL: good, GITHUB_SHA: good, ...env },
        { copyMatchesProduction: true, prequal: { [good]: 'passed' } }
      );

    const young = run({ COPY_STAMP: minutesAgo(80) });
    expect(young.status, young.stderr).toBe(0);
    expect(young.stderr).not.toContain('STALE COPY');
    expect(young.out).toContain('due=false\n');

    for (const minutes of [95, 4 * 60, 15 * 60]) {
      const stamp = minutesAgo(minutes);
      const stale = run({ COPY_STAMP: stamp });
      expect(stale.status, stale.stderr).toBe(0);
      expect(stale.stderr).toContain(
        `STALE COPY: this copy of production was restored at ${stamp}`
      );
      expect(stale.stderr).toContain('(limit 90)');
      expect(stale.summary).toContain(`STALE COPY (restored ${stamp})`);
      expect(stale.out).toContain('due=true\n');
      expect(stale.out).not.toContain('deferred=1');
      expect(stale.calls).not.toContain('LEASE_RELEASED');
    }

    // The 04:00 freeze baseline keeps its frozen copy.
    const frozen = run({ COPY_STAMP: minutesAgo(15 * 60), FREEZE_BASELINE: '1' });
    expect(frozen.stderr).not.toContain('STALE COPY');
    expect(frozen.out).toContain('due=false\n');

    // An unreadable restore time changes nothing (CLAUDE.md 10.86).
    const unreadable = run({ COPY_STAMP: 'not-a-time' });
    expect(unreadable.status, unreadable.stderr).toBe(0);
    expect(unreadable.stderr).not.toContain('STALE COPY');
    expect(unreadable.out).toContain('due=false\n');

    // It is decided only after a standing success has had its chance to hand
    // the host back, so a keep-serving run that certifies nothing never exports.
    // A missing or broken script never fails the step or changes the decision.
    const call =
      'due=$(python3 -B scripts/release/copy-age.py age "$due" "$stamp" "${FREEZE_BASELINE:-}" || echo "$due")';
    const script = String(due.run);
    expect(script.split(call).length - 1).toBe(1);
    // It is decided only after a standing success has had its chance to hand
    // the host back, so a keep-serving run that certifies nothing never exports.
    expect(script.indexOf(call)).toBeGreaterThan(
      script.indexOf('ALREADY CERTIFIED: $SHA already carries')
    );
    expect(script.indexOf(call)).toBeLessThan(
      script.indexOf('echo "due=$due" >> "$GITHUB_OUTPUT"')
    );
    const refreshCheckout = refresh.steps.find((s: any) =>
      String(s.with?.['sparse-checkout'] ?? '').includes(SCRIPT)
    );
    expect(String(refreshCheckout.with['sparse-checkout']).split('\n')).toContain(
      'scripts/release/copy-age.py'
    );
    const source = read('scripts/release/copy-age.py');
    expect(source).toContain('MAX_AGE_SECONDS = 5400');
    expect(source).not.toMatch(/environ\.get\(\s*["']COPY_|urllib|requests|http/);
  }, 120_000);

  it('defers cleanly and releases the host lease when target failed prequalification and no shippable commit remains below it', () => {
    const f = fixturePrequal();
    const { good, badPrequal } = f.shas;
    for (const extraEnv of [
      {},
      { EVENT: 'workflow_dispatch', MODE: 'force', AFTER_CYCLE: '2026-11-27T13' },
    ]) {
      const r = runDue(
        f,
        { SHA: badPrequal, CONTROL: badPrequal, GITHUB_SHA: badPrequal, ...extraEnv },
        { prequal: { [badPrequal]: 'failed', [good]: 'failed' } }
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(
        `DEFERRED: ${badPrequal} failed Engine release prequalification (failure, run 46052191027)`
      );
      expect(r.stdout).toContain('Host handed back cleanly, no status written.');
      expect(r.out).toContain('due=false\n');
      expect(r.out).toContain('deferred=1\n');
      expect(r.out).not.toMatch(/^sha=/m);
      expect(r.calls).toContain('LEASE_RELEASED');
      expect(r.calls).not.toContain('-f state=');
    }
  }, 120_000);

  it.each(['FAIL', 'pending', 'absent', 'passed'] as const)(
    'CLAUDE.md 10.86 fail-safe: prequal=%s never steps down or defers',
    (state) => {
      const f = fixturePrequal();
      const { badPrequal, good } = f.shas;
      const r = runDue(
        f,
        { SHA: badPrequal, CONTROL: badPrequal, GITHUB_SHA: badPrequal },
        { prequal: { [badPrequal]: state, [good]: 'passed' } }
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain('STEPPED DOWN');
      expect(r.stdout).not.toContain('DEFERRED:');
      expect(r.out).not.toMatch(/^sha=/m);
      expect(r.out).not.toContain('deferred=1');
      expect(r.calls).not.toContain('LEASE_RELEASED');
    },
    120_000
  );

  it('exempts freeze_baseline, booking, forced push, and explicit INPUT_SHA even when prequalification failed', () => {
    const f = fixturePrequal();
    const { badPrequal, good } = f.shas;
    for (const extraEnv of [
      { FREEZE_BASELINE: '1' },
      { PLAN_PRIORITY: 'booking' },
      { MODE: 'force' },
      {
        EVENT: 'workflow_dispatch',
        MODE: 'force',
        AFTER_CYCLE: '2026-11-27T13',
        INPUT_SHA: badPrequal,
      },
    ]) {
      const r = runDue(
        f,
        { SHA: badPrequal, CONTROL: badPrequal, GITHUB_SHA: badPrequal, ...extraEnv },
        { prequal: { [badPrequal]: 'failed', [good]: 'passed' } }
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain('STEPPED DOWN');
      expect(r.stdout).not.toContain('DEFERRED:');
      expect(r.out).not.toMatch(/^sha=/m);
      expect(r.out).not.toContain('deferred=1');
      expect(r.calls).not.toContain('LEASE_RELEASED');
    }
  }, 120_000);
});
