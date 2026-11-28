/**
 * LAW: CONTROL-PLANE FAULT-INJECTION, CORRUPT ARTIFACT, DST BOUNDARY & BLAST-RADIUS PARITY
 *
 * Exercises the cutover control-plane scripts under adverse conditions:
 *   - scripts/release/step-down-past-held-migration.py
 *   - scripts/release/next-candidate-after-cycle.py
 *   - scripts/ci/select-daily-engine.py
 *
 * Proves:
 *   1. HTTP 403 rate-limit, 502, 503, empty stdout, truncated JSON, and malformed
 *      schemas produce fail-safe 'unknown' / non-zero refusal (CLAUDE.md 10.86) --
 *      NEVER silently skipping, approving, or fabricating a passing verdict.
 *   2. Corrupt, truncated, expired, oversized, or tampered Backup certificate
 *      artifacts are rejected fail-closed by select-daily-engine.py.
 *   3. America/Chicago DST spring-forward (2026-03-08) and fall-back (2026-11-01,
 *      including the repeated 01:00 AM hour resolving deterministically to fold=0 CDT)
 *      agree across select-daily-engine.py and next-candidate-after-cycle.py.
 *   4. All Wave A-4 telemetry, host-posture, draft-revert, wire-protocol, and
 *      chaos-test files stay strictly outside CONTROL_INPUTS (zero certificate
 *      blast radius).
 *   5. Post-Window First Green Anchor (CONTROL_INPUTS PR at :12 with prequal=success
 *      and Backup status=none + immediate broken server/ PR at :18 failing Backup):
 *      step-down-past-held-migration.py steps down cleanly from failed c2 to c1
 *      (even with no prior Backup certificate on c1) and refuses to step below c1
 *      to c0 (whose CONTROL_INPUTS differ).
 *   6. draft-revert-bad-commit.py emits revertTreeClean: true (and restoresParentTree: true)
 *      via read-only git merge-tree for a clean single-commit revert.
 */
import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeWindowOpen } from '../scripts/ci/migration-merge-window.mjs';
import {
  controlLists,
  isReleaseControlPath,
  parseControlLists,
} from '../scripts/ci/release-control-paths.mjs';

const ROOT = resolve(__dirname, '..');
const TMP_BASE = join(ROOT, 'node_modules', '.tmp');
const STEP_DOWN = join(ROOT, 'scripts', 'release', 'step-down-past-held-migration.py');
const DRAFT_REVERT = join(ROOT, 'scripts', 'release', 'draft-revert-bad-commit.py');
const NEXT_CAND = join(ROOT, 'scripts', 'release', 'next-candidate-after-cycle.py');
const SELECT_DAILY = join(ROOT, 'scripts', 'ci', 'select-daily-engine.py');
const PREQUAL_PY = join(ROOT, 'scripts', 'ci', 'read-engine-prequalification.py');
const INSTALLED_TOOL = join(ROOT, 'server', 'scripts', 'engine-release-installed-migrations.py');
const SCHEMA_EVIDENCE = join(ROOT, 'server', 'standby', 'schema-evidence.py');

const SHA_A = 'a'.repeat(40);

const WAVE_A4_FILES = [
  'scripts/release/post-cutover-baseline-diff.py',
  'tests/operations/post-cutover-baseline-diff.test.py',
  'scripts/release/check-host-posture.sh',
  'tests/operations/check-host-posture.test.ts',
  'scripts/release/draft-revert-bad-commit.py',
  'tests/operations/draft-revert-bad-commit.test.py',
  'scripts/ci/check-wire-protocol-compat.mjs',
  'tests/unit/wireProtocolCompat.test.ts',
  'tests/cutover-control-plane-chaos.law.test.ts',
  'docs/laws.d/tests-cutover-control-plane-chaos.md',
  '.github/workflows/wire-protocol-compat.yml',
];

function makeGhStubDir(rc: number, stdoutText: string, stderrText = ''): string {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(join(TMP_BASE, 'chaos-gh-'));
  const ghPath = join(dir, 'gh');
  const outPath = join(dir, 'stdout.txt');
  const errPath = join(dir, 'stderr.txt');
  writeFileSync(outPath, stdoutText, 'utf8');
  writeFileSync(errPath, stderrText, 'utf8');
  writeFileSync(
    ghPath,
    `#!/usr/bin/env bash\ncat "${outPath}"\ncat "${errPath}" >&2\nexit ${rc}\n`,
    'utf8'
  );
  chmodSync(ghPath, 0o755);
  return dir;
}

describe('control-plane fault-injection & DST boundary chaos laws', () => {
  describe('1. GitHub API & /health fault injection (fail-safe unknown, never silent pass)', () => {
    const FAULT_MODES: Array<{ name: string; rc: number; stdout: string; stderr: string }> = [
      {
        name: 'HTTP 403 rate limit',
        rc: 1,
        stdout: '{"message":"API rate limit exceeded"}',
        stderr: 'gh: API rate limit exceeded (HTTP 403)',
      },
      {
        name: 'HTTP 502 Bad Gateway',
        rc: 1,
        stdout: '<html><body>502 Bad Gateway</body></html>',
        stderr: 'gh: 502 Bad Gateway (HTTP 502)',
      },
      {
        name: 'HTTP 503 Service Unavailable',
        rc: 1,
        stdout: '{"message":"Service Unavailable"}',
        stderr: 'gh: Service Unavailable (HTTP 503)',
      },
      {
        name: 'empty stdout with exit 0',
        rc: 0,
        stdout: '',
        stderr: '',
      },
      {
        name: 'truncated JSON with exit 0',
        rc: 0,
        stdout: '{"workflow_runs":[{"id":12345,"head_sha":"' + SHA_A,
        stderr: '',
      },
      {
        name: 'malformed schema (non-list workflow_runs)',
        rc: 0,
        stdout: '{"workflow_runs":"corrupt"}',
        stderr: '',
      },
    ];

    it('step-down-past-held-migration.py prequal_state and backup_status_state return unknown under every API fault', () => {
      for (const fault of FAULT_MODES) {
        const stubDir = makeGhStubDir(fault.rc, fault.stdout, fault.stderr);
        try {
          const env = {
            ...process.env,
            PATH: `${stubDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          };
          const cli = spawnSync(
            'python3',
            [
              '-B',
              STEP_DOWN,
              '--check-prequal-only',
              '--repo',
              'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
              '--sha',
              SHA_A,
            ],
            { encoding: 'utf8', env }
          );
          expect(cli.status, fault.name).toBe(0);
          expect(cli.stdout.trim(), fault.name).toBe('prequal=unknown');

          const pyBackup = spawnSync(
            'python3',
            [
              '-B',
              '-c',
              `import importlib.util, sys
spec = importlib.util.spec_from_file_location('sd', ${JSON.stringify(STEP_DOWN)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(mod.backup_status_state('Smarter-Software-PIQ/Smarter-Poker-Club-Arena', ${JSON.stringify(SHA_A)}))`,
            ],
            { encoding: 'utf8', env }
          );
          expect(pyBackup.status, fault.name).toBe(0);
          expect(pyBackup.stdout.trim(), fault.name).toBe('unknown');
        } finally {
          rmSync(stubDir, { recursive: true, force: true });
        }
      }
    });

    it('step-down-past-held-migration.py serving_release fails closed on HTTP 403/502/503/empty/truncated /health', () => {
      const py = `
import http.server, importlib.util, json, threading

spec = importlib.util.spec_from_file_location('sd', ${JSON.stringify(STEP_DOWN)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

MODES = [
    (403, '{"error":"forbidden"}'),
    (502, '<html>502</html>'),
    (503, '{"error":"unavailable"}'),
    (200, ''),
    (200, '{"releaseSha":"' + ${JSON.stringify(SHA_A)}),
    (200, '{"releaseSha":"not-a-sha"}'),
]
state = {'idx': 0}

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        code, body = MODES[state['idx']]
        data = body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def log_message(self, fmt, *args):
        pass

srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
port = srv.server_address[1]
t = threading.Thread(target=srv.serve_forever, daemon=True)
t.start()
try:
    results = []
    for i in range(len(MODES)):
        state['idx'] = i
        results.append(mod.serving_release(f'http://127.0.0.1:{port}/health'))
    print(json.dumps(results))
finally:
    srv.shutdown()
    srv.server_close()
`;
      const proc = spawnSync('python3', ['-B', '-c', py], { encoding: 'utf8' });
      expect(proc.status, proc.stderr).toBe(0);
      const results: string[] = JSON.parse(proc.stdout);
      expect(results).toEqual(['', '', '', '', '', '']);
    });

    it('select-daily-engine.py fails closed (raises, never selects) on API 403/502/503/empty/truncated responses', () => {
      for (const fault of FAULT_MODES) {
        const stubDir = makeGhStubDir(fault.rc, fault.stdout, fault.stderr);
        try {
          const env = {
            ...process.env,
            PATH: `${stubDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
          };
          const proc = spawnSync(
            'python3',
            [
              '-B',
              '-c',
              `import importlib.util
spec = importlib.util.spec_from_file_location('sel', ${JSON.stringify(SELECT_DAILY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
try:
    list(mod.statuses('Smarter-Software-PIQ/Smarter-Poker-Club-Arena', [${JSON.stringify(SHA_A)}]))
    print('UNEXPECTED_SUCCESS')
except Exception as exc:
    print('FAILED_CLOSED:' + type(exc).__name__)`,
            ],
            { encoding: 'utf8', env }
          );
          expect(proc.status, fault.name).toBe(0);
          expect(proc.stdout.trim(), fault.name).toMatch(/^FAILED_CLOSED:/);
        } finally {
          rmSync(stubDir, { recursive: true, force: true });
        }
      }
    });

    it('next-candidate-after-cycle.py decide refuses ambiguous dispatch when live /health is unreadable after selected=true', () => {
      for (const badLive of ['unknown', '', 'not-a-sha']) {
        const proc = spawnSync(
          'python3',
          [
            '-B',
            NEXT_CAND,
            'decide',
            '--selected',
            'true',
            '--selection-serving',
            SHA_A,
            '--live-serving',
            badLive,
          ],
          { encoding: 'utf8' }
        );
        expect(proc.status).toBe(0);
        expect(proc.stdout).toContain('dispatch=false');
        expect(proc.stdout).toContain('could not tell');
      }
    });
  });

  describe('2. Corrupt and expired Backup certificate artifacts in select-daily-engine.py', () => {
    it('rejects expired, corrupt-zip, malformed-JSON, oversized, and tampered certificates while accepting a valid bundle', () => {
      const harness = `
import importlib.util, io, json, zipfile

spec = importlib.util.spec_from_file_location('sel', ${JSON.stringify(SELECT_DAILY)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena'
SHA = ${JSON.stringify(SHA_A)}
LIMIT = 2000000000
STATUS = {
    'state': 'SUCCESS',
    'createdAt': '2026-11-28T03:00:00Z',
    'targetUrl': f'https://github.com/{REPO}/actions/runs/555',
}
GOOD_RUN = {
    'id': 555,
    'run_attempt': 1,
    'path': '.github/workflows/backup-engine.yml',
    'head_branch': 'main',
    'head_sha': SHA,
    'event': 'push',
    'conclusion': 'success',
    'updated_at': '2026-11-28T03:05:00Z',
}

def make_zip(cert_obj, compat_obj):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as zf:
        zf.writestr('certificate.json', json.dumps(cert_obj) if isinstance(cert_obj, dict) else cert_obj)
        zf.writestr('compatibility.json', json.dumps(compat_obj) if isinstance(compat_obj, dict) else compat_obj)
    return buf.getvalue()

GOOD_CERT = {
    'sha': SHA,
    'verdict': 'pass',
    'reasons': [],
    'fatalLogLines': 0,
    'soakSeconds': 1860,
    'certifiedAt': '2026-11-28T03:04:00Z',
    'database': {
        'restoreValidated': True,
        'restoreErrors': 0,
        'restoredAt': '2026-11-28T02:30:00Z',
        'dumpSha256': '1' * 64,
        'ownersSha256': '2' * 64,
    },
    'seed': {
        'tablesFailed': 0,
        'seededAt': '2026-11-28T02:35:00Z',
    },
}
GOOD_COMPAT = {'controlSha': SHA, 'targetSha': SHA}
ART_NAME = f'backup-certificate-{SHA}-1'

results = {}

# Case A: Expired artifact -> returns None + refusal reason
mod.api = lambda p: GOOD_RUN if p.endswith('/runs/555') else {'artifacts': [{'id': 9, 'name': ART_NAME, 'expired': True, 'size_in_bytes': 1024}]}
refused = []
res_expired = mod.backup(REPO, SHA, LIMIT, STATUS, refused)
results['expired'] = {'returnedNone': res_expired is None, 'refused': refused}

# Case B: Corrupt zip bytes -> raises BadZipFile
mod.api = lambda p: GOOD_RUN if p.endswith('/runs/555') else {'artifacts': [{'id': 9, 'name': ART_NAME, 'expired': False, 'size_in_bytes': 1024}]}
mod.command = lambda *a: b'NOT_A_VALID_ZIP_HEADER'
try:
    mod.backup(REPO, SHA, LIMIT, STATUS)
    results['corruptZip'] = 'UNEXPECTED_PASS'
except Exception as exc:
    results['corruptZip'] = type(exc).__name__

# Case C: Malformed JSON inside certificate.json -> raises JSONDecodeError
mod.command = lambda *a: make_zip('{"sha": "broken', GOOD_COMPAT)
try:
    mod.backup(REPO, SHA, LIMIT, STATUS)
    results['corruptJson'] = 'UNEXPECTED_PASS'
except Exception as exc:
    results['corruptJson'] = type(exc).__name__

# Case D: Oversized artifact -> raises ValueError
mod.api = lambda p: GOOD_RUN if p.endswith('/runs/555') else {'artifacts': [{'id': 9, 'name': ART_NAME, 'expired': False, 'size_in_bytes': mod.CONTENT_LIMIT + 1}]}
try:
    mod.backup(REPO, SHA, LIMIT, STATUS)
    results['oversized'] = 'UNEXPECTED_PASS'
except Exception as exc:
    results['oversized'] = f'{type(exc).__name__}:{exc}'

# Case E: Tampered certificate (soakSeconds < 1800) -> raises ValueError
mod.api = lambda p: GOOD_RUN if p.endswith('/runs/555') else {'artifacts': [{'id': 9, 'name': ART_NAME, 'expired': False, 'size_in_bytes': 1024}]}
short_soak = {**GOOD_CERT, 'soakSeconds': 600}
mod.command = lambda *a: make_zip(short_soak, GOOD_COMPAT)
try:
    mod.backup(REPO, SHA, LIMIT, STATUS)
    results['shortSoak'] = 'UNEXPECTED_PASS'
except Exception as exc:
    results['shortSoak'] = f'{type(exc).__name__}:{exc}'

# Case F: Valid bundle passes cleanly (proving harness tests the real validator)
mod.command = lambda *a: make_zip(GOOD_CERT, GOOD_COMPAT)
good = mod.backup(REPO, SHA, LIMIT, STATUS)
results['valid'] = {'runId': good['runId'], 'artifactId': good['artifactId']}

print(json.dumps(results))
`;
      const proc = spawnSync('python3', ['-B', '-c', harness], { encoding: 'utf8' });
      expect(proc.status, proc.stderr).toBe(0);
      const out = JSON.parse(proc.stdout);
      expect(out.expired.returnedNone).toBe(true);
      expect(out.expired.refused.length).toBeGreaterThan(0);
      expect(out.corruptZip).toBe('BadZipFile');
      expect(out.corruptJson).toBe('JSONDecodeError');
      expect(out.oversized).toContain('ValueError:unexpected Backup evidence bundle');
      expect(out.shortSoak).toContain(
        'ValueError:successful Backup run conflicts with certificate contents'
      );
      expect(out.valid).toEqual({ runId: 555, artifactId: 9 });
    });
  });

  describe('3. America/Chicago DST spring-forward (2026-03-08) and fall-back (2026-11-01) cycle boundaries', () => {
    it('maintains exact UTC cutoffs, fold=0 fall-back determinism, and cross-script parity across all 8 cycles', () => {
      const py = `
import importlib.util, json

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

sel = load('sel', ${JSON.stringify(SELECT_DAILY)})
nxt = load('nxt', ${JSON.stringify(NEXT_CAND)})

HOURS = ('01', '04', '07', '10', '13', '16', '19', '22')
out = {}
for day in ('2026-03-08', '2026-11-01'):
    cycles = []
    for hh in HOURS:
        cid = f'{day}T{hh}'
        start = nxt.cycle_start(cid)
        cut = sel.cycle_cutoff(cid)
        wait_at_cutoff, target = nxt.plan(cid, cut)
        cycles.append({
            'id': cid,
            'start': start,
            'cutoff': cut,
            'target': target,
            'waitAtCutoff': wait_at_cutoff,
            'label': nxt.cycle_label(start),
        })
    out[day] = {
        'plainCutoff': sel.cutoff(day),
        'plainStart': nxt.cycle_start(day),
        'cycles': cycles,
    }
print(json.dumps(out))
`;
      const proc = spawnSync('python3', ['-B', '-c', py], { encoding: 'utf8' });
      expect(proc.status, proc.stderr).toBe(0);
      const data = JSON.parse(proc.stdout);

      // Spring-forward: 2026-03-08 (02:00 CST jumps to 03:00 CDT)
      const spring = data['2026-03-08'];
      const sp01 = spring.cycles[0]; // 2026-03-08T01 -> 01:00 CST = 07:00Z
      const sp04 = spring.cycles[1]; // 2026-03-08T04 -> 04:00 CDT = 09:00Z
      expect(sp01.start).toBe(Date.parse('2026-03-08T07:00:00Z') / 1000);
      expect(sp01.cutoff).toBe(Date.parse('2026-03-08T06:30:00Z') / 1000);
      expect(sp01.label).toBe('1:00 AM CST');
      expect(sp04.start).toBe(Date.parse('2026-03-08T09:00:00Z') / 1000);
      expect(sp04.cutoff).toBe(Date.parse('2026-03-08T08:30:00Z') / 1000);
      expect(sp04.label).toBe('4:00 AM CDT');
      // Only 2 real wall-clock hours elapse between 01:00 CST and 04:00 CDT.
      expect(sp04.start - sp01.start).toBe(2 * 3600);
      expect(spring.plainCutoff).toBe(sp04.cutoff);
      expect(spring.plainStart).toBe(sp04.start);

      // Fall-back: 2026-11-01 (01:00 AM repeats: fold=0 is 01:00 CDT = 06:00Z, fold=1 is 01:00 CST = 07:00Z)
      const fall = data['2026-11-01'];
      const fb01 = fall.cycles[0]; // MUST resolve to first occurrence (fold=0, CDT = 06:00Z)
      const fb04 = fall.cycles[1]; // 04:00 CST = 10:00Z
      expect(fb01.start).toBe(Date.parse('2026-11-01T06:00:00Z') / 1000);
      expect(fb01.cutoff).toBe(Date.parse('2026-11-01T05:30:00Z') / 1000);
      expect(fb01.label).toBe('1:00 AM CDT');
      expect(fb04.start).toBe(Date.parse('2026-11-01T10:00:00Z') / 1000);
      expect(fb04.cutoff).toBe(Date.parse('2026-11-01T09:30:00Z') / 1000);
      expect(fb04.label).toBe('4:00 AM CST');
      // 4 real wall-clock hours elapse between 01:00 CDT (fold=0) and 04:00 CST.
      expect(fb04.start - fb01.start).toBe(4 * 3600);
      expect(fall.plainCutoff).toBe(fb04.cutoff);
      expect(fall.plainStart).toBe(fb04.start);

      // Universal invariants across all 8 cycles on both DST dates:
      for (const day of ['2026-03-08', '2026-11-01']) {
        const cycles = data[day].cycles;
        for (let i = 0; i < cycles.length; i += 1) {
          const c = cycles[i];
          expect(c.cutoff, c.id).toBe(c.start - 1800);
          expect(c.target, c.id).toBe(c.start + 25 * 60);
          expect(c.waitAtCutoff, c.id).toBe(55 * 60);
          if (i > 0) {
            expect(c.start, `${c.id} > prev`).toBeGreaterThan(cycles[i - 1].start);
          }
        }
      }
    });
  });

  describe('4. CONTROL_INPUTS blast-radius parity check', () => {
    it('proves every Wave A-4 deliverable stays strictly outside CONTROL_INPUTS in both JS and Python', () => {
      const pySource = readFileSync(PREQUAL_PY, 'utf8');
      const parsedLists = parseControlLists(pySource);
      const liveLists = controlLists();
      expect(liveLists.CONTROL_INPUTS).toEqual(parsedLists.CONTROL_INPUTS);

      for (const relPath of WAVE_A4_FILES) {
        expect(isReleaseControlPath(relPath, parsedLists), relPath).toBe(false);
        expect(isReleaseControlPath(relPath, liveLists), relPath).toBe(false);
        const directMatch = parsedLists.CONTROL_INPUTS.some(
          (inp) => relPath === inp || relPath.startsWith(`${inp}/`)
        );
        expect(directMatch, `${relPath} must not fall under CONTROL_INPUTS`).toBe(false);
      }

      // Sanity check: actual control files ARE still classified true (guard cannot be a no-op)
      expect(isReleaseControlPath('scripts/ci/select-daily-engine.py', parsedLists)).toBe(true);
      expect(isReleaseControlPath('.github/workflows/backup-engine.yml', parsedLists)).toBe(true);
    });
  });

  describe('5. Post-Window First Green Anchor (CONTROL_INPUTS at :12 + Immediate Broken Server PR at :18)', () => {
    it('steps down from failed c2 to uncertified prequalified c1 and refuses to cross CONTROL_INPUTS boundary to c0', () => {
      // Confirm :12 after a 3-hourly cycle (07:12 CST = 13:12Z on 2026-11-28) sits inside the open merge window.
      expect(mergeWindowOpen(Date.parse('2026-11-28T13:12:00Z'), 'three-hourly')).toBe(true);

      mkdirSync(TMP_BASE, { recursive: true });
      const workDir = mkdtempSync(join(TMP_BASE, 'chaos-post-window-anchor-'));
      try {
        const repoDir = join(workDir, 'repo');
        mkdirSync(repoDir, { recursive: true });

        const cleanEnv = Object.fromEntries(
          Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
        );

        const git = (args: string[]): string => {
          const r = spawnSync('git', ['-C', repoDir, ...args], {
            encoding: 'utf8',
            env: cleanEnv,
          });
          expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0);
          return r.stdout.trim();
        };

        const commitFiles = (message: string, files: Record<string, string>): string => {
          for (const [rel, content] of Object.entries(files)) {
            const full = join(repoDir, rel);
            mkdirSync(resolve(full, '..'), { recursive: true });
            writeFileSync(full, content, 'utf8');
          }
          git(['add', '-A']);
          git(['commit', '-q', '-m', message]);
          return git(['rev-parse', 'HEAD']);
        };

        git(['init', '-q', '-b', 'main']);
        git(['config', 'user.email', 'chaos@smarter.poker']);
        git(['config', 'user.name', 'Chaos Law Harness']);
        git(['config', 'commit.gpgsign', 'false']);

        // serving -> c0 (pre-window green server commit, old CONTROL_INPUTS)
        //         -> c1 (:12 post-seal CONTROL_INPUTS PR; prequal=success, Backup=none)
        //         -> c2 (:18 broken server/ PR; Backup=failure)
        const serving = commitFiles('chore: serving baseline', {
          'server/src/engine.ts': 'export const version = 0;\n',
          '.github/workflows/stage-engine-release.yml': 'name: stage-v0\n',
        });
        const c0 = commitFiles('feat: pre-window green server commit (c0)', {
          'server/src/engine.ts': 'export const version = 1;\n',
        });
        const c1 = commitFiles('ci: post-seal merge window CONTROL_INPUTS PR at :12 (c1)', {
          '.github/workflows/stage-engine-release.yml': 'name: stage-v1\n',
        });
        const c2 = commitFiles('feat: broken server PR at :18 (c2)', {
          'server/src/broken.ts': 'throw new Error("broken at :18");\n',
        });
        const HELD_MIG_VER = '20261128192000';
        const c3 = commitFiles('db: later held migration above failed c2 (c3)', {
          [`supabase/migrations/${HELD_MIG_VER}_held_after_c2.sql`]: 'SELECT 1;\n',
        });

        // Build real production.json fixture matching server/standby/schema-evidence.py SIGNATURES.
        const prodPath = join(workDir, 'production.json');
        const prodGen = spawnSync(
          'python3',
          [
            '-B',
            '-c',
            `import importlib.util, json
spec = importlib.util.spec_from_file_location('se', ${JSON.stringify(SCHEMA_EVIDENCE)})
se = importlib.util.module_from_spec(spec)
spec.loader.exec_module(se)
with open(${JSON.stringify(prodPath)}, 'w', encoding='utf-8') as f:
    json.dump({'migrations': [['20260101000000', 'fixture']], 'functions': {s: s for s in se.SIGNATURES}}, f)
`,
          ],
          { encoding: 'utf8', env: cleanEnv }
        );
        expect(prodGen.status, prodGen.stderr).toBe(0);

        const REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
        const makeRoutedGhDir = (
          prequalBySha: Record<string, string>,
          backupBySha: Record<string, string | null>
        ): string => {
          const dir = mkdtempSync(join(workDir, 'gh-router-'));
          const fixturePath = join(dir, 'fixture.json');
          writeFileSync(
            fixturePath,
            JSON.stringify({ repo: REPO, prequal: prequalBySha, backup: backupBySha }),
            'utf8'
          );
          const ghScript = join(dir, 'gh');
          writeFileSync(
            ghScript,
            `#!/usr/bin/env python3
import json, re, sys
with open(${JSON.stringify(fixturePath)}, encoding='utf-8') as f:
    data = json.load(f)
endpoint = sys.argv[2] if len(sys.argv) > 2 else ''
m_pq = re.search(r'head_sha=([0-9a-f]{40})', endpoint)
if 'engine-release-prequalification.yml/runs' in endpoint and m_pq:
    sha = m_pq.group(1)
    concl = data['prequal'].get(sha)
    if not concl:
        print(json.dumps({'workflow_runs': []}))
    else:
        print(json.dumps({'workflow_runs': [{
            'id': 123456,
            'head_sha': sha,
            'head_branch': 'main',
            'event': 'push',
            'path': '.github/workflows/engine-release-prequalification.yml',
            'status': 'completed',
            'conclusion': concl,
            'repository': {'full_name': data['repo']},
        }]}))
    sys.exit(0)
m_st = re.search(r'/commits/([0-9a-f]{40})/statuses', endpoint)
if m_st:
    sha = m_st.group(1)
    st = data['backup'].get(sha)
    if not st:
        print(json.dumps([]))
    else:
        print(json.dumps([{'context': 'backup-engine/certified', 'state': st}]))
    sys.exit(0)
sys.exit(1)
`,
            'utf8'
          );
          chmodSync(ghScript, 0o755);
          return dir;
        };

        const runStepDown = (ghDir: string, extraArgs: string[]) =>
          spawnSync(
            'python3',
            [
              '-B',
              STEP_DOWN,
              '--serving',
              serving,
              '--repo',
              REPO,
              '--prequal',
              PREQUAL_PY,
              '--installed-tool',
              INSTALLED_TOOL,
              '--production',
              prodPath,
              ...extraArgs,
            ],
            {
              cwd: repoDir,
              encoding: 'utf8',
              env: {
                ...cleanEnv,
                PATH: `${ghDir}:${cleanEnv.PATH ?? '/usr/bin:/bin'}`,
              },
            }
          );

        // Phase A: c0 (green+certified, OLD controls), c1 (prequal=success, Backup=none, NEW controls),
        //          c2 (prequal=success, Backup=failure, NEW controls).
        const ghPhaseA = makeRoutedGhDir(
          { [c0]: 'success', [c1]: 'success', [c2]: 'success', [c3]: 'success' },
          { [c0]: 'success', [c1]: null, [c2]: 'failure', [c3]: null }
        );

        // A1: Stepping down from failed c2 MUST select c1 (even though c1 has no Backup cert yet).
        const resA1 = runStepDown(ghPhaseA, [
          '--sha',
          c2,
          '--control',
          c2,
          '--producer',
          c2,
          '--skip-failed-prequal',
        ]);
        expect(resA1.status, resA1.stdout + resA1.stderr).toBe(0);
        expect(resA1.stdout.trim()).toBe(`fallback=${c1}`);

        // A2: Stepping down from held migration c3 above failed c2 MUST skip c2 (Backup=failure)
        //     and land on uncertified prequalified anchor c1.
        const resA2 = runStepDown(ghPhaseA, [
          '--sha',
          c3,
          '--control',
          c3,
          '--producer',
          c3,
          '--pending',
          HELD_MIG_VER,
        ]);
        expect(resA2.status, resA2.stdout + resA2.stderr).toBe(0);
        expect(resA2.stdout.trim()).toBe(`fallback=${c1}`);

        // Phase B1: If c1 ALSO fails (prequal=failure), step-down from c2 MUST refuse to step
        //           below c1 to c0 even though c0 is green and Backup-certified (CONTROL_INPUTS differ).
        const ghPhaseB = makeRoutedGhDir(
          { [c0]: 'success', [c1]: 'failure', [c2]: 'success' },
          { [c0]: 'success', [c1]: 'failure', [c2]: 'failure' }
        );
        const resB1 = runStepDown(ghPhaseB, [
          '--sha',
          c2,
          '--control',
          c2,
          '--producer',
          c2,
          '--skip-failed-prequal',
        ]);
        expect(resB1.status, resB1.stdout + resB1.stderr).toBe(1);
        expect(resB1.stdout.trim()).toMatch(/^reason=/);
        expect(resB1.stdout).toContain('different release controls');
        expect(resB1.stdout).not.toContain(`fallback=${c0}`);

        // Phase B2: Direct step-down below c1 MUST refuse c0 because CONTROL_INPUTS differ.
        const resB2 = runStepDown(ghPhaseA, [
          '--sha',
          c1,
          '--control',
          c1,
          '--producer',
          c1,
          '--skip-failed-prequal',
        ]);
        expect(resB2.status, resB2.stdout + resB2.stderr).toBe(1);
        expect(resB2.stdout.trim()).toMatch(/^reason=/);
        expect(resB2.stdout).toContain('release controls that differ');
        expect(resB2.stdout).not.toContain(`fallback=${c0}`);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    });
  });

  describe('6. draft-revert-bad-commit.py clean ancestor-tree fast-track verification', () => {
    it('emits revertTreeClean: true and restoresParentTree: true for a clean single-commit revert without mutating git', () => {
      mkdirSync(TMP_BASE, { recursive: true });
      const workDir = mkdtempSync(join(TMP_BASE, 'chaos-draft-revert-'));
      try {
        const repoDir = join(workDir, 'repo');
        mkdirSync(repoDir, { recursive: true });
        const cleanEnv = Object.fromEntries(
          Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
        );
        const git = (args: string[]): string => {
          const r = spawnSync('git', ['-C', repoDir, ...args], {
            encoding: 'utf8',
            env: cleanEnv,
          });
          expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0);
          return r.stdout.trim();
        };

        git(['init', '-q', '-b', 'main']);
        git(['config', 'user.email', 'chaos@smarter.poker']);
        git(['config', 'user.name', 'Chaos Law Harness']);
        git(['config', 'commit.gpgsign', 'false']);

        mkdirSync(join(repoDir, 'server', 'src'), { recursive: true });
        writeFileSync(join(repoDir, 'server', 'src', 'engine.ts'), 'export const ok = true;\n');
        git(['add', '-A']);
        git(['commit', '-q', '-m', 'chore: serving baseline']);
        const serving = git(['rev-parse', 'HEAD']);
        const servingTree = git(['rev-parse', `${serving}^{tree}`]);

        writeFileSync(join(repoDir, 'server', 'src', 'culprit.ts'), 'export const bad = 1;\n');
        git(['add', '-A']);
        git(['commit', '-q', '-m', 'feat: culprit broken commit']);
        const culprit = git(['rev-parse', 'HEAD']);

        const runsPath = join(workDir, 'backup-runs.json');
        writeFileSync(
          runsPath,
          JSON.stringify({
            workflow_runs: [
              {
                id: 901234,
                head_sha: culprit,
                head_branch: 'main',
                event: 'push',
                path: '.github/workflows/backup-engine.yml',
                status: 'completed',
                conclusion: 'failure',
                updated_at: '2026-11-28T18:18:00Z',
              },
            ],
          }),
          'utf8'
        );

        const proc = spawnSync(
          'python3',
          [
            '-B',
            DRAFT_REVERT,
            '--repo-root',
            repoDir,
            '--base-ref',
            'main',
            '--sha',
            culprit,
            '--serving',
            serving,
            '--backup-runs-json',
            runsPath,
          ],
          { encoding: 'utf8', env: cleanEnv }
        );
        expect(proc.status, proc.stdout + proc.stderr).toBe(0);
        const plan = JSON.parse(proc.stdout);
        expect(plan.ok).toBe(true);
        expect(plan.revertTreeClean).toBe(true);
        expect(plan.restoresParentTree).toBe(true);
        expect(plan.revertTreeVerification.parentTree).toBe(servingTree);
        expect(plan.revertTreeVerification.resultingTree).toBe(servingTree);
        expect(plan.revertTreeVerification.conflicts).toEqual([]);
        expect(git(['status', '--porcelain'])).toBe('');
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    });
  });
});
