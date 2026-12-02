/**
 * LAW: Backup Engine resolves T+2m pre-staged GHCR images first, deduplicates
 * `after_cycle` dispatches against active `push` runs before acquiring the host
 * lease, sizes control-only zero-server-diff soaks fail-closed (`300s` vs `900s`)
 * in lockstep with `select-daily-engine.py`, syncs `check-host-posture.sh` to
 * `ca-backup`, and keeps every run step strictly inside GitHub's headroom ceiling.
 * ===============================================================================
 * Wave D Release-Control PR #1 (2026-12-01):
 *   1. T+2m GHCR prestage resolver (`scripts/release/resolve-prestaged-image.py`):
 *      guarded with `[ -f scripts/release/resolve-prestaged-image.py ]`, invoked
 *      first in `certify` / `prestaged` with `--format ref`, strictly validated
 *      against `^ghcr\.io/[a-zA-Z0-9._/-]+@sha256:[0-9a-f]{64}$`, falling back
 *      to `scripts/ci/read-engine-prequalification.py` on absent/empty/invalid.
 *   2. Backup `after_cycle` vs active `push` deduplication
 *      (`scripts/release/backup-dedupe-check.py`):
 *      dedicated step in `refresh` right before `turn` (zero bloat on `due`),
 *      only for `workflow_dispatch && inputs.after_cycle != ''`, guarded with
 *      `[ -f scripts/release/backup-dedupe-check.py ]`, emitting `deferred=1`
 *      on `duplicate=true` so `turn` and `certify` skip and `keep-serving-outcome`
 *      succeeds cleanly.
 *   3. Control-only zero-server-diff soak sizing (`900s` vs `300s`):
 *      `certify` defaults `SOAK_SECONDS=900`, invokes
 *      `scripts/release/soak-duration-for-commit.py` when present with a valid
 *      40-hex `LIVE_SERVING`, accepts ONLY `300` or `900` (fail-closed to `900`
 *      on any error or unexpected value), and passes `"$SOAK_SECONDS"` to
 *      `standby-engine certify`. `scripts/ci/select-daily-engine.py` admits
 *      `300 <= soak < 900` ONLY when `serving` is supplied, `memoryGrowthCheck`
 *      passed, `rehearsedServingSha == serving`, and zero runtime/build/migration
 *      files changed in `serving..sha`.
 *   4. `scripts/release/check-host-posture.sh` sync to `ca-backup`:
 *      atomic best-effort `git show $CONTROL_SHA:scripts/release/check-host-posture.sh`
 *      into `/usr/local/share/club-arena-standby/check-host-posture.sh` (`chmod +x`).
 *   5. Step ceiling: every `run` step in `.github/workflows/backup-engine.yml`
 *      remains `<= 18,900` characters (90% of GitHub's 21,000-char limit).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const WORKFLOW_PATH = join(ROOT, '.github/workflows/backup-engine.yml');
const SELECTOR_PATH = join(ROOT, 'scripts/ci/select-daily-engine.py');

const rawWorkflow = readFileSync(WORKFLOW_PATH, 'utf8');
const workflow = parse(rawWorkflow);
const temps: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}

function runBash(script: string, env: NodeJS.ProcessEnv, cwd: string) {
  const ioDir = makeTemp('backup-wave-d-io-');
  const outFile = join(ioDir, 'github-output');
  const summaryFile = join(ioDir, 'step-summary.md');
  const res = spawnSync('bash', ['-c', script], {
    cwd,
    encoding: 'utf8',
    env: {
      ...cleanEnv(),
      GITHUB_OUTPUT: outFile,
      GITHUB_STEP_SUMMARY: summaryFile,
      ...env,
    },
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    output: existsSync(outFile) ? readFileSync(outFile, 'utf8') : '',
    summary: existsSync(summaryFile) ? readFileSync(summaryFile, 'utf8') : '',
  };
}

describe('Wave D Backup Engine optimization & selector lockstep', () => {
  const refreshSteps: any[] = workflow.jobs.refresh.steps;
  const certifySteps: any[] = workflow.jobs.certify.steps;
  const keepServingSteps: any[] = workflow.jobs['keep-serving-outcome'].steps;

  const refreshCheckout = refreshSteps.find(
    (s) => typeof s.uses === 'string' && s.uses.startsWith('actions/checkout@')
  );
  const dedupeStep = refreshSteps.find((s) => s.id === 'dedupe');
  const turnStep = refreshSteps.find((s) => s.id === 'turn');
  const dueStep = refreshSteps.find((s) => s.id === 'due');

  const certifyCheckout = certifySteps.find(
    (s) => typeof s.uses === 'string' && s.uses.startsWith('actions/checkout@')
  );
  const prestagedStep = certifySteps.find((s) => s.id === 'prestaged');
  const prepullStep = certifySteps.find((s) => s.id === 'prepull');
  const certifyStep = certifySteps.find((s) => s.id === 'certify');
  const keepServingStep = keepServingSteps[0];

  describe('1. T+2m GHCR pre-staged image resolution (resolve-prestaged-image.py)', () => {
    it('wires sparse-checkout, PR-independence guard, and fast resolver ahead of prequalification fallback', () => {
      expect(certifyCheckout?.with?.['sparse-checkout']).toContain(
        'scripts/release/resolve-prestaged-image.py'
      );
      expect(prestagedStep.run).toContain('[ -f scripts/release/resolve-prestaged-image.py ]');
      expect(prestagedStep.run).toContain('python3 -B scripts/release/resolve-prestaged-image.py');
      expect(prestagedStep.run).toContain('--format ref');
      expect(prestagedStep.run.indexOf('scripts/release/resolve-prestaged-image.py')).toBeLessThan(
        prestagedStep.run.indexOf('scripts/ci/read-engine-prequalification.py')
      );
    });

    it('uses resolve-prestaged-image.py at T+2m without needing prequalification to finish', () => {
      const work = makeTemp('backup-fast-ghcr-hit-');
      const sha = 'a'.repeat(40);
      const digest = 'sha256:' + '9'.repeat(64);
      const expectedRef = `ghcr.io/smarter-software-piq/club-arena-engine@${digest}`;

      const fastPath = join(work, 'scripts/release/resolve-prestaged-image.py');
      const fallbackPath = join(work, 'scripts/ci/read-engine-prequalification.py');
      mkdirSync(dirname(fastPath), { recursive: true });
      mkdirSync(dirname(fallbackPath), { recursive: true });
      writeFileSync(fastPath, `print(${JSON.stringify(expectedRef)})\n`, 'utf8');
      writeFileSync(
        fallbackPath,
        'raise SystemExit("fallback should not be called when fast resolver succeeds")\n',
        'utf8'
      );

      const res = runBash(
        prestagedStep.run,
        {
          SHA: sha,
          CONTROL_SHA: sha,
          GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
        },
        work
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.output.trim()).toBe(`ref=${expectedRef}`);
    });

    it('falls back cleanly to read-engine-prequalification.py when resolve-prestaged-image.py is absent, empty, errored, or malformed', () => {
      const sha = 'b'.repeat(40);
      const digest = 'sha256:' + '8'.repeat(64);
      const fallbackRef = `ghcr.io/smarter-software-piq/club-arena-engine@${digest}`;

      const cases: Array<[string, string | null]> = [
        ['absent helper (pre-PR #3)', null],
        ['empty output', 'print("")\n'],
        ['non-zero exit', 'import sys; sys.exit(2)\n'],
        ['untrusted registry', `print("docker.io/evil/engine@${digest}")\n`],
        ['shell injection', `print("ghcr.io/o/e@${digest};id")\n`],
      ];

      for (const [label, fastStub] of cases) {
        const work = makeTemp('backup-fast-ghcr-fb-');
        if (fastStub !== null) {
          const fastPath = join(work, 'scripts/release/resolve-prestaged-image.py');
          mkdirSync(dirname(fastPath), { recursive: true });
          writeFileSync(fastPath, fastStub, 'utf8');
        }
        const fallbackPath = join(work, 'scripts/ci/read-engine-prequalification.py');
        mkdirSync(dirname(fallbackPath), { recursive: true });
        writeFileSync(
          fallbackPath,
          `import json; print(json.dumps({"schema": 1, "targetSha": "${sha}", "prestagedImageRef": "${fallbackRef}"}))\n`,
          'utf8'
        );

        const res = runBash(
          prestagedStep.run,
          {
            SHA: sha,
            CONTROL_SHA: sha,
            GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
          },
          work
        );
        expect(res.status, `${label}: ${res.stderr}`).toBe(0);
        expect(res.output.trim(), label).toBe(`ref=${fallbackRef}`);
      }
    });
  });

  describe('2. Backup after_cycle vs active push deduplication (backup-dedupe-check.py)', () => {
    it('wires a dedicated pre-lease dedupe step without bloating due and hands back cleanly to keep-serving-outcome', () => {
      expect(refreshCheckout?.with?.['sparse-checkout']).toContain(
        'scripts/release/backup-dedupe-check.py'
      );
      expect(dedupeStep, 'refresh job must define id: dedupe step').toBeDefined();
      expect(turnStep, 'refresh job must define id: turn step').toBeDefined();
      expect(refreshSteps.indexOf(refreshCheckout)).toBeLessThan(refreshSteps.indexOf(dedupeStep));
      expect(refreshSteps.indexOf(dedupeStep)).toBeLessThan(refreshSteps.indexOf(turnStep));
      expect(dedupeStep.if).toBe(
        "github.event_name == 'workflow_dispatch' && inputs.after_cycle != '' && inputs.sha == '' && inputs.refresh != true && inputs.refresh != 'true'"
      );
      expect(dedupeStep.env?.FREEZE_BASELINE).toBe('${{ needs.plan.outputs.freeze_baseline }}');
      expect(dedupeStep.run).toContain('[ ! -f scripts/release/backup-dedupe-check.py ]');
      expect(dedupeStep.run).toContain('python3 -B scripts/release/backup-dedupe-check.py');
      expect(dedupeStep.run).toContain('--freeze-baseline "${FREEZE_BASELINE:-}"');
      expect(dedupeStep.run).toContain('--format env');
      expect(turnStep.if).toBe("steps.dedupe.outputs.deferred != '1'");
      expect(workflow.jobs.refresh.outputs.deferred).toContain(
        "steps.dedupe.outputs.deferred == '1'"
      );
      expect(workflow.jobs.certify.if).toContain("needs.refresh.outputs.deferred != '1'");
      expect(dueStep.run).not.toContain('backup-dedupe-check.py');
    });

    it('emits deferred=1 on duplicate=true, no-ops when absent or non-duplicate, and keep-serving-outcome accepts deferred=1', () => {
      const sha = 'c'.repeat(40);
      const baseEnv = {
        SHA: sha,
        EVENT: 'workflow_dispatch',
        AFTER_CYCLE: '2026-12-01T13',
        RUN_ID: '999000111',
        GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
      };

      // Absent helper (pre-PR #3): clean no-op
      const absentWork = makeTemp('backup-dedupe-absent-');
      const absentRes = runBash(dedupeStep.run, baseEnv, absentWork);
      expect(absentRes.status, absentRes.stderr).toBe(0);
      expect(absentRes.output.trim()).toBe('');

      // Active push duplicate: deferred=1 (also forwards --freeze-baseline)
      const dupWork = makeTemp('backup-dedupe-hit-');
      const dupHelper = join(dupWork, 'scripts/release/backup-dedupe-check.py');
      mkdirSync(dirname(dupHelper), { recursive: true });
      writeFileSync(
        dupHelper,
        [
          'import sys',
          'assert "--freeze-baseline" in sys.argv, f"missing --freeze-baseline: {sys.argv}"',
          'fb = sys.argv[sys.argv.index("--freeze-baseline") + 1]',
          'if fb == "1":',
          '    print("duplicate=false")',
          '    print("active_run_id=")',
          '    print("reason=freeze_baseline_protected")',
          'else:',
          '    print("duplicate=true")',
          '    print("active_run_id=888777666")',
          '    print("reason=active_push_same_sha")',
          '',
        ].join('\n'),
        'utf8'
      );
      const dupRes = runBash(dedupeStep.run, { ...baseEnv, FREEZE_BASELINE: '' }, dupWork);
      expect(dupRes.status, dupRes.stderr).toBe(0);
      expect(dupRes.output.trim()).toBe('deferred=1');
      expect(dupRes.stdout).toContain('DEFERRED:');
      expect(dupRes.stdout).toContain('888777666');
      expect(dupRes.summary).toContain('888777666');

      // Freeze baseline is protected when FREEZE_BASELINE=1 is forwarded
      const fbRes = runBash(dedupeStep.run, { ...baseEnv, FREEZE_BASELINE: '1' }, dupWork);
      expect(fbRes.status, fbRes.stderr).toBe(0);
      expect(fbRes.output.trim()).toBe('');

      // Non-duplicate or helper error: fail-open (no deferred=1)
      for (const [label, body] of [
        ['duplicate=false', 'print("duplicate=false")\nprint("active_run_id=")\n'],
        ['helper crashes', 'import sys; sys.exit(1)\n'],
      ] as const) {
        const w = makeTemp('backup-dedupe-pass-');
        const p = join(w, 'scripts/release/backup-dedupe-check.py');
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, body, 'utf8');
        const r = runBash(dedupeStep.run, baseEnv, w);
        expect(r.status, `${label}: ${r.stderr}`).toBe(0);
        expect(r.output.trim(), label).toBe('');
      }

      // keep-serving-outcome accepts refresh=success + deferred=1 + certify=skipped cleanly
      const outcomeRes = runBash(
        keepServingStep.run,
        {
          CYCLE: '2026-12-01T13',
          PLAN: 'success',
          PLANNED: sha,
          REFRESH: 'success',
          DEFERRED: '1',
          CERTIFY: 'skipped',
          YIELDED: '',
        },
        absentWork
      );
      expect(outcomeRes.status, outcomeRes.stderr).toBe(0);
      expect(outcomeRes.stdout).toContain('deferred');
    });
  });

  describe('3. Control-only zero-server-diff soak sizing (900s vs 300s) + select-daily-engine.py lockstep', () => {
    it('wires sparse-checkout, fail-closed 300|900 validation, and passes $SOAK_SECONDS to standby-engine certify', () => {
      expect(certifyCheckout?.with?.['sparse-checkout']).toContain(
        'scripts/release/soak-duration-for-commit.py'
      );
      expect(certifyStep.run).toContain('SOAK_SECONDS=900');
      expect(certifyStep.run).toContain('[ -f scripts/release/soak-duration-for-commit.py ]');
      expect(certifyStep.run).toContain('python3 -B scripts/release/soak-duration-for-commit.py');
      expect(certifyStep.run).toContain('--format env');
      expect(certifyStep.run).toContain('300|900)');
      expect(certifyStep.run).toContain('SOAK_SECONDS="$soak_cand"');
      expect(certifyStep.run).toContain('SOAK_SECONDS=900');
      expect(certifyStep.run).toContain('reason=${SOAK_REASON}');
      expect(certifyStep.run).toContain('standby-engine certify $SHA \\"${SOAK_SECONDS:-900}\\"');
    });

    it('strictly validates soak-duration-for-commit.py --format env output (300|900 only, fail-closed to 900) and logs reason=', () => {
      const start = certifyStep.run.indexOf('LIVE_SERVING="$fb_serving"');
      const end = certifyStep.run.indexOf(': > certificate.out');
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const snippet = certifyStep.run.slice(start, end) + '\necho "SELECTED=$SOAK_SECONDS"\n';
      const sha = 'd'.repeat(40);
      const serving = 'e'.repeat(40);

      const cases: Array<[string, string | null, string, string, string]> = [
        ['absent helper (pre-PR #3)', null, serving, '900', 'reason=default'],
        [
          'control-only 300s',
          'print("soak_seconds=300\\nreason=zero_server_runtime_diff")\n',
          serving,
          '300',
          'reason=zero_server_runtime_diff',
        ],
        [
          'runtime-changed 900s',
          'print("soak_seconds=900\\nreason=server_runtime_changed")\n',
          serving,
          '900',
          'reason=server_runtime_changed',
        ],
        [
          'invalid 60s fails closed',
          'print("soak_seconds=60\\nreason=bogus")\n',
          serving,
          '900',
          'reason=fail_closed_invalid_output',
        ],
        [
          'injection attempt fails closed',
          'print("soak_seconds=300;id\\nreason=evil")\n',
          serving,
          '900',
          'reason=fail_closed_invalid_output',
        ],
        [
          'helper crash fails closed',
          'import sys; sys.exit(1)\n',
          serving,
          '900',
          'reason=fail_closed_invalid_output',
        ],
        [
          'invalid LIVE_SERVING fails closed',
          'print("soak_seconds=300\\nreason=zero_server_runtime_diff")\n',
          'not-a-sha',
          '900',
          'reason=default',
        ],
      ];

      for (const [label, stub, liveServing, expected, expectedReason] of cases) {
        const work = makeTemp('backup-soak-size-');
        if (stub !== null) {
          const p = join(work, 'scripts/release/soak-duration-for-commit.py');
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, stub, 'utf8');
        }
        const res = runBash(snippet, { SHA: sha, fb_serving: liveServing }, work);
        expect(res.status, `${label}: ${res.stderr}`).toBe(0);
        expect(res.stdout, label).toContain(`SELECTED=${expected}`);
        expect(res.stdout, label).toContain(expectedReason);
      }
    });

    it('select-daily-engine.py admits 300s ONLY for verified zero-server-runtime diffs against rehearsedServingSha', () => {
      const repo = makeTemp('selector-soak-repo-');
      const env = cleanEnv();
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'law-test@smarter.poker');
      git('config', 'user.name', 'Law Test');
      git('config', 'commit.gpgsign', 'false');

      const commitFile = (relPath: string, content: string, msg: string) => {
        const full = join(repo, relPath);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content, 'utf8');
        git('add', relPath);
        git('commit', '-q', '-m', msg);
        return git('rev-parse', 'HEAD');
      };

      const serving = commitFile('server/src/index.ts', 'export const v = 1;\n', 'base serving');
      const controlOnly = commitFile(
        '.github/workflows/backup-engine.yml',
        'name: control-only\n',
        'control only change'
      );

      const checkSufficient = (cert: Record<string, unknown>, servingArg?: string) => {
        const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('select_daily_engine', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
cert = json.loads(sys.argv[2])
serving = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
print(json.dumps(mod.soak_is_sufficient(cert) if serving is None else mod.soak_is_sufficient(cert, serving=serving)))
`;
        const res = spawnSync(
          'python3',
          ['-B', '-c', code, SELECTOR_PATH, JSON.stringify(cert), servingArg ?? ''],
          { cwd: repo, env, encoding: 'utf8' }
        );
        expect(res.status, res.stderr).toBe(0);
        return JSON.parse(res.stdout);
      };

      // Control-only zero-server-diff commit with 300s + passing memoryGrowthCheck + matching rehearsedServingSha -> TRUE
      expect(
        checkSufficient(
          {
            sha: controlOnly,
            soakSeconds: 300,
            rehearsedServingSha: serving,
            memoryGrowthCheck: { status: 'pass' },
          },
          serving
        )
      ).toBe(true);

      // 1-arg call without serving stays strictly >= 900s
      expect(
        checkSufficient({
          sha: controlOnly,
          soakSeconds: 300,
          rehearsedServingSha: serving,
          memoryGrowthCheck: { status: 'pass' },
        })
      ).toBe(false);

      // Below 300s, mismatched rehearsedServingSha, or non-passing memoryGrowthCheck -> FALSE
      expect(
        checkSufficient(
          {
            sha: controlOnly,
            soakSeconds: 299,
            rehearsedServingSha: serving,
            memoryGrowthCheck: { status: 'pass' },
          },
          serving
        )
      ).toBe(false);
      expect(
        checkSufficient(
          {
            sha: controlOnly,
            soakSeconds: 300,
            rehearsedServingSha: 'f'.repeat(40),
            memoryGrowthCheck: { status: 'pass' },
          },
          serving
        )
      ).toBe(false);
      expect(
        checkSufficient(
          {
            sha: controlOnly,
            soakSeconds: 300,
            rehearsedServingSha: serving,
            memoryGrowthCheck: { status: 'unreadable' },
          },
          serving
        )
      ).toBe(false);

      // Every single runtime/build/migration path MUST reject 300s and require 900s!
      const runtimePaths = [
        'server/src/engine.ts',
        'server/native/public_hist215_wtl.cc',
        'server/release-evidence/record.json',
        'server/Dockerfile',
        'server/.dockerignore',
        'server/package.json',
        'server/package-lock.json',
        'server/tsconfig.runtime.json',
        'server/scripts/native/legacy-census.cc',
        'server/scripts/build-public-hist215-native.mjs',
        'server/scripts/legacy-engine-checkpoint.mjs',
        'supabase/migrations/20261201000001_test.sql',
      ];
      for (const relPath of runtimePaths) {
        git('checkout', '-q', controlOnly);
        const branchHead = commitFile(relPath, 'changed\n', `touch ${relPath}`);
        expect(
          checkSufficient(
            {
              sha: branchHead,
              soakSeconds: 300,
              rehearsedServingSha: serving,
              memoryGrowthCheck: { status: 'pass' },
            },
            serving
          ),
          `${relPath} MUST require 900s soak`
        ).toBe(false);
        expect(
          checkSufficient(
            {
              sha: branchHead,
              soakSeconds: 900,
              rehearsedServingSha: serving,
              memoryGrowthCheck: { status: 'pass' },
            },
            serving
          ),
          `${relPath} passes with 900s soak`
        ).toBe(true);
      }
    });
  });

  describe('4. check-host-posture.sh sync to ca-backup', () => {
    it('atomically syncs scripts/release/check-host-posture.sh to /usr/local/share/club-arena-standby/check-host-posture.sh best-effort', () => {
      expect(certifyStep.run).toContain(
        'git -C /opt/club-arena show $CONTROL_SHA:scripts/release/check-host-posture.sh > /usr/local/share/club-arena-standby/check-host-posture.sh.tmp'
      );
      expect(certifyStep.run).toContain(
        'chmod +x /usr/local/share/club-arena-standby/check-host-posture.sh.tmp'
      );
      expect(certifyStep.run).toContain(
        'mv -f /usr/local/share/club-arena-standby/check-host-posture.sh.tmp /usr/local/share/club-arena-standby/check-host-posture.sh'
      );
      expect(certifyStep.run).toContain(
        '|| rm -f /usr/local/share/club-arena-standby/check-host-posture.sh.tmp'
      );
    });
  });

  describe('5. Workflow step character ceiling (<= 14,000 chars, >= 4,900 headroom under 18,900 limit)', () => {
    it('keeps every run step in backup-engine.yml within <= 14,000 chars (>= 4,900 headroom under 18,900 limit)', () => {
      const CROWDED = 18_900;
      const TARGET_CEILING = 14_000;
      const violations: string[] = [];
      const overTarget: string[] = [];
      for (const [jobName, jobBody] of Object.entries<any>(workflow.jobs ?? {})) {
        for (const [idx, step] of (jobBody?.steps ?? []).entries()) {
          if (typeof step?.run !== 'string') continue;
          if (step.run.length > CROWDED) {
            violations.push(`${jobName}/${step.id || step.name || idx}: ${step.run.length}`);
          }
          if (step.run.length > TARGET_CEILING) {
            overTarget.push(`${jobName}/${step.id || step.name || idx}: ${step.run.length}`);
          }
        }
      }
      expect(violations).toEqual([]);
      expect(overTarget).toEqual([]);
      expect(dueStep.run.length).toBeLessThanOrEqual(TARGET_CEILING);
      expect(certifyStep.run.length).toBeLessThanOrEqual(TARGET_CEILING);
    });
  });

  describe('5b. Wave G: refresh ship step pins standby installs and restored-by atomically to $CONTROL_SHA', () => {
    it('installs every standby asset from $CONTROL_SHA with atomic .tmp && mv -f and records $CONTROL_SHA in restored-by', () => {
      const shipStep = refreshSteps.find((s) => s.name === 'Ship to the standby host and restore');
      expect(
        shipStep,
        'refresh job must define Ship to the standby host and restore'
      ).toBeDefined();
      expect(shipStep.env?.CONTROL_SHA).toBe(
        '${{ steps.late_retarget.outputs.control_sha || needs.plan.outputs.control_sha }}'
      );
      const run = String(shipStep.run ?? '');
      expect(run).toContain('[[ "$CONTROL_SHA" =~ ^[0-9a-f]{40}$ ]]');
      expect(run).not.toContain('origin/main:');
      for (const src of [
        'server/standby/standby-engine.sh',
        'server/standby/schema-evidence.py',
        'server/standby/standby-owners.sql',
        'server/standby/standby-placeholders.sql',
        'server/standby/standby-trials.sh',
        'server/standby/qualify-tournament-freeze-fixes.py',
        'server/standby/player-reconnect.mjs',
        'scripts/release/check-host-posture.sh',
      ]) {
        expect(run, `ship step must install ${src} from $CONTROL_SHA`).toContain(src);
      }
      expect(run).toContain('$CONTROL_SHA:');
      expect(run).toContain('.tmp');
      expect(run).toContain('mv -f');
      expect(run).not.toContain('$GITHUB_SHA');
      expect(run).toContain('/var/lib/club-arena-standby/restored-by');
    });
  });

  describe('6. Least-privilege GHCR packages: read + separate stdin-only prepull step', () => {
    it('grants packages: read ONLY on certify (not top-level or plan) and wires a bounded fail-open prepull step before certify', () => {
      expect(workflow.permissions).toEqual({
        contents: 'read',
        statuses: 'write',
        actions: 'read',
      });
      expect(workflow.jobs.plan.permissions?.packages).toBeUndefined();
      expect(workflow.jobs.refresh.permissions?.packages).toBeUndefined();
      expect(workflow.jobs.certify.permissions).toEqual({
        contents: 'read',
        statuses: 'write',
        actions: 'read',
        packages: 'read',
      });

      expect(prepullStep, 'certify job must define id: prepull step').toBeDefined();
      expect(prepullStep.name).toBe('Pre-pull immutable candidate image from GHCR on Backup host');
      expect(certifySteps.indexOf(prestagedStep)).toBeLessThan(certifySteps.indexOf(prepullStep));
      expect(certifySteps.indexOf(prepullStep)).toBeLessThan(certifySteps.indexOf(certifyStep));
      expect(prepullStep.if).toBe(
        "needs.refresh.result == 'success' && steps.prestaged.outputs.ref != ''"
      );
      expect(prepullStep['continue-on-error']).toBe(true);
      expect(prepullStep['timeout-minutes']).toBeLessThanOrEqual(5);
      expect(prepullStep.env?.GH_TOKEN).toBe('${{ github.token }}');
      expect(prepullStep.env?.PRESTAGED_IMAGE_REF).toBe('${{ steps.prestaged.outputs.ref }}');

      // Atomic standby-engine sync + pull-prestaged capability check + stdin-only token streaming
      expect(prepullStep.run).toContain('/usr/local/sbin/standby-engine.tmp');
      expect(prepullStep.run).toContain('chmod +x /usr/local/sbin/standby-engine.tmp');
      expect(prepullStep.run).toContain(
        'mv -f /usr/local/sbin/standby-engine.tmp /usr/local/sbin/standby-engine'
      );
      expect(prepullStep.run).toContain("grep -q 'pull-prestaged)' /usr/local/sbin/standby-engine");
      expect(prepullStep.run).toContain('printf \'%s\\n\' "$GH_TOKEN" | ssh');
      expect(prepullStep.run).toContain(
        "standby-engine pull-prestaged '$SHA' '$PRESTAGED_IMAGE_REF'"
      );
      expect(prepullStep.run).not.toMatch(/pull-prestaged[^\n]*GH_TOKEN/);
      expect(prepullStep.run).not.toMatch(/echo[^\n]*GH_TOKEN/);
    });

    it('streams GH_TOKEN strictly via stdin (never argv or logs) and fails open on SSH errors', () => {
      const work = makeTemp('backup-prepull-');
      const bin = join(work, 'bin');
      const fakeHome = join(work, 'home');
      mkdirSync(bin, { recursive: true });
      mkdirSync(fakeHome, { recursive: true });

      const argvFile = join(work, 'ssh-argv.txt');
      const stdinFile = join(work, 'ssh-stdin.txt');
      const sshStub = join(bin, 'ssh');
      writeFileSync(
        sshStub,
        `#!/usr/bin/env bash
printf '%s\n' "$@" > ${JSON.stringify(argvFile)}
cat > ${JSON.stringify(stdinFile)}
exit "\${STUB_SSH_RC:-0}"
`,
        'utf8'
      );
      chmodSync(sshStub, 0o755);

      const sha = 'a'.repeat(40);
      const controlSha = 'b'.repeat(40);
      const ref = `ghcr.io/smarter-software-piq/club-arena-engine@sha256:${'3'.repeat(64)}`;
      const secretToken = 'ghs_superSecretTokenNeverInArgv12345';

      const okRes = runBash(
        prepullStep.run,
        {
          HOME: fakeHome,
          PATH: `${bin}:${process.env.PATH || ''}`,
          SSH_KEY: 'dummy-private-key',
          STANDBY_HOST: '5.161.236.0',
          STANDBY_HOST_KEY: '5.161.236.0 ssh-ed25519 AAAA',
          GH_TOKEN: secretToken,
          SHA: sha,
          CONTROL_SHA: controlSha,
          PRESTAGED_IMAGE_REF: ref,
        },
        work
      );
      expect(okRes.status, okRes.stderr).toBe(0);
      const capturedArgv = readFileSync(argvFile, 'utf8');
      const capturedStdin = readFileSync(stdinFile, 'utf8');
      expect(capturedStdin.trim()).toBe(secretToken);
      expect(capturedArgv).not.toContain(secretToken);
      expect(okRes.stdout).not.toContain(secretToken);
      expect(okRes.stderr).not.toContain(secretToken);
      expect(capturedArgv).toContain(`standby-engine pull-prestaged '${sha}' '${ref}'`);

      // SSH failure fails open cleanly (exit 0) and still never prints GH_TOKEN
      const failRes = runBash(
        prepullStep.run,
        {
          HOME: fakeHome,
          PATH: `${bin}:${process.env.PATH || ''}`,
          STUB_SSH_RC: '1',
          SSH_KEY: 'dummy-private-key',
          STANDBY_HOST: '5.161.236.0',
          STANDBY_HOST_KEY: '5.161.236.0 ssh-ed25519 AAAA',
          GH_TOKEN: secretToken,
          SHA: sha,
          CONTROL_SHA: controlSha,
          PRESTAGED_IMAGE_REF: ref,
        },
        work
      );
      expect(failRes.status, failRes.stderr).toBe(0);
      expect(failRes.stdout).not.toContain(secretToken);
      expect(failRes.stderr).not.toContain(secretToken);
    });
  });

  describe('7. Selector serving-drift deferral for 300s certs (never crashes to outcome=blocked)', () => {
    it('defers newer commit C holding a 300s cert against S1 after rollback to S0 and selects older commit B holding a 900s cert against S0', () => {
      const repo = makeTemp('selector-drift-repo-');
      const env = cleanEnv();
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'law-test@smarter.poker');
      git('config', 'user.name', 'Law Test');
      git('config', 'commit.gpgsign', 'false');

      const commitFile = (relPath: string, content: string, msg: string) => {
        const full = join(repo, relPath);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content, 'utf8');
        git('add', relPath);
        git('commit', '-q', '-m', msg);
        return git('rev-parse', 'HEAD');
      };

      const s0 = commitFile('server/src/index.ts', 'export const v = 0;\n', 'S0 serving');
      const b = commitFile('server/src/engine.ts', 'export const b = 1;\n', 'B runtime change');
      const s1 = commitFile('server/src/other.ts', 'export const s1 = 1;\n', 'S1 later runtime');
      const c = commitFile('docs/note.md', 'control-only note\n', 'C control-only on S1');

      const pyCode = `
import importlib.util, io, json, subprocess, sys, types, zipfile
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('select_daily_engine', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

s0, b, s1, c = sys.argv[2:6]
stamp = '2026-12-01T08:00:00Z'
limit = mod.cutoff('2026-12-01')

def make_zip(sha, soak, rehearsed_serving):
    db = {'restoreValidated': True, 'restoreErrors': 0, 'restoredAt': stamp,
          'dumpSha256': 'f' * 64, 'ownersSha256': 'e' * 64}
    cert = {
        'sha': sha, 'verdict': 'pass', 'reasons': [], 'fatalLogLines': 0,
        'soakSeconds': soak, 'memoryGrowthCheck': {'status': 'pass'},
        'rehearsedServingSha': rehearsed_serving,
        'playerReconnectedBothDirections': True,
        'rollbackAdoptionSeconds': 20, 'forwardAdoptionSeconds': 10,
        'certifiedAt': stamp, 'database': db, 'seed': {'tablesFailed': 0, 'seededAt': stamp},
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as zf:
        zf.writestr('certificate.json', json.dumps(cert))
        zf.writestr('compatibility.json', json.dumps({'controlSha': c, 'targetSha': sha}))
    return buf.getvalue()

zips = {
    '101': make_zip(c, 300, s1),
    '102': make_zip(b, 900, s0),
}

def fake_api(path):
    if path.endswith('/actions/runs/501'):
        return {'path': '.github/workflows/backup-engine.yml', 'head_branch': 'main',
                'head_sha': c, 'conclusion': 'success', 'id': 501, 'run_attempt': 1, 'updated_at': stamp}
    if path.endswith('/actions/runs/501/artifacts?per_page=100'):
        return {'artifacts': [{'id': 101, 'name': f'backup-certificate-{c}-1', 'expired': False, 'size_in_bytes': 1024}]}
    if path.endswith('/actions/runs/502'):
        return {'path': '.github/workflows/backup-engine.yml', 'head_branch': 'main',
                'head_sha': c, 'conclusion': 'success', 'id': 502, 'run_attempt': 1, 'updated_at': stamp}
    if path.endswith('/actions/runs/502/artifacts?per_page=100'):
        return {'artifacts': [{'id': 102, 'name': f'backup-certificate-{b}-1', 'expired': False, 'size_in_bytes': 1024}]}
    raise AssertionError(f'unexpected api: {path}')

orig_command = mod.command
def fake_command(*args):
    if args[:2] == ('gh', 'api') and '/actions/artifacts/' in args[2]:
        art_id = args[2].split('/actions/artifacts/')[1].split('/')[0]
        return zips[art_id]
    return orig_command(*args)

def fake_statuses(repo, shas):
    for sha in shas:
        if sha == c:
            yield sha, {'state': 'SUCCESS', 'createdAt': stamp, 'targetUrl': f'https://github.com/{repo}/actions/runs/501'}
        elif sha == b:
            yield sha, {'state': 'SUCCESS', 'createdAt': stamp, 'targetUrl': f'https://github.com/{repo}/actions/runs/502'}
        else:
            yield sha, None

orig_run = subprocess.run
def fake_run(cmd, *a, **kw):
    if any('read-engine-prequalification.py' in str(x) for x in cmd):
        return subprocess.CompletedProcess(cmd, 0, json.dumps({'targetSha': b, 'controlSha': c}).encode(), b'')
    if any('engine-release-activation-floor.py' in str(x) for x in cmd):
        return subprocess.CompletedProcess(cmd, 0, b'{}', b'')
    return orig_run(cmd, *a, **kw)

args = types.SimpleNamespace(repo='Smarter-Software-PIQ/Smarter-Poker-Club-Arena', control=c, serving=s0)
report = {'schema': 1, 'outcome': 'keep-serving', 'targetSha': None, 'deferredCandidates': [],
          'refusedCandidates': [], 'uncertifiedCommits': 0, 'servingSha': s0, 'controlSha': c, 'cutoffEpoch': limit}

with (patch.object(mod, 'api', side_effect=fake_api),
      patch.object(mod, 'command', side_effect=fake_command),
      patch.object(mod, 'statuses', side_effect=fake_statuses),
      patch.object(mod, 'current_schema', return_value=(True, '', {})),
      patch.object(mod.subprocess, 'run', side_effect=fake_run)):
    mod.select(args, report)

print(json.dumps({
    'outcome': report['outcome'],
    'targetSha': report['targetSha'],
    'deferredCandidates': report['deferredCandidates'],
}))
`;

      const res = spawnSync('python3', ['-B', '-c', pyCode, SELECTOR_PATH, s0, b, s1, c], {
        cwd: repo,
        env,
        encoding: 'utf8',
      });
      expect(res.status, res.stderr).toBe(0);
      const out = JSON.parse(res.stdout);
      expect(out.outcome).toBe('selected');
      expect(out.targetSha).toBe(b);
      expect(out.deferredCandidates).toEqual([
        {
          sha: c,
          reason: 'control-only 300s soak not reusable against current serving release',
        },
      ]);
    });
  });

  describe('8. Rename and quoted-path fail-closed diff detection (--no-renames -z)', () => {
    it('rejects 300s soak when a runtime file is renamed outside server/src or has non-ASCII/quoted path', () => {
      const repo = makeTemp('selector-rename-repo-');
      const env = cleanEnv();
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'law-test@smarter.poker');
      git('config', 'user.name', 'Law Test');
      git('config', 'commit.gpgsign', 'false');
      git('config', 'diff.renames', 'true');
      git('config', 'core.quotePath', 'true');

      const xPath = join(repo, 'server/src/x.ts');
      mkdirSync(dirname(xPath), { recursive: true });
      writeFileSync(
        xPath,
        'export const importantRuntimeLogic = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];\n',
        'utf8'
      );
      git('add', 'server/src/x.ts');
      git('commit', '-q', '-m', 'base serving with server/src/x.ts');
      const serving = git('rev-parse', 'HEAD');

      // Pure rename out of server/src/ -> docs/x.ts (under diff.renames=true, default git diff --name-only prints ONLY docs/x.ts!)
      mkdirSync(join(repo, 'docs'), { recursive: true });
      git('mv', 'server/src/x.ts', 'docs/x.ts');
      git('commit', '-q', '-m', 'rename server/src/x.ts -> docs/x.ts');
      const renamedHead = git('rev-parse', 'HEAD');

      // Non-ASCII quoted path under core.quotePath=true
      git('checkout', '-q', serving);
      const quotedPath = join(repo, 'server/src/café.ts');
      writeFileSync(quotedPath, 'export const cafe = true;\n', 'utf8');
      git('add', 'server/src/café.ts');
      git('commit', '-q', '-m', 'add non-ascii runtime file');
      const quotedHead = git('rev-parse', 'HEAD');

      const pyCode = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('select_daily_engine', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
serving, renamed_head, quoted_head = sys.argv[2:5]
results = {}
for label, head in [('rename', renamed_head), ('quoted', quoted_head)]:
    cert = {
        'sha': head,
        'soakSeconds': 300,
        'rehearsedServingSha': serving,
        'memoryGrowthCheck': {'status': 'pass'},
    }
    results[label] = {
        'zeroDiff': mod._zero_server_runtime_diff(serving, head),
        'soak300': mod.soak_is_sufficient(cert, serving=serving),
    }
print(json.dumps(results))
`;
      const res = spawnSync(
        'python3',
        ['-B', '-c', pyCode, SELECTOR_PATH, serving, renamedHead, quotedHead],
        { cwd: repo, env, encoding: 'utf8' }
      );
      expect(res.status, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.rename.zeroDiff).toBe(false);
      expect(parsed.rename.soak300).toBe(false);
      expect(parsed.quoted.zeroDiff).toBe(false);
      expect(parsed.quoted.soak300).toBe(false);
    });
  });

  describe('9. server/Dockerfile COPY lockstep with runtime path matchers', () => {
    it('matches every non---from= COPY source in server/Dockerfile in both soak-duration-for-commit.py and select-daily-engine.py', () => {
      const dockerfile = readFileSync(join(ROOT, 'server/Dockerfile'), 'utf8');
      const copySources: string[] = [];
      for (const rawLine of dockerfile.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (!/^COPY\s+/i.test(line)) continue;
        const tokens = line
          .replace(/^COPY\s+/i, '')
          .split(/\s+/)
          .filter(Boolean);
        if (tokens.some((t) => t.startsWith('--from='))) continue;
        const positional = tokens.filter((t) => !t.startsWith('--'));
        // All positional args except the final destination are COPY sources
        for (const src of positional.slice(0, -1)) {
          const normalized = 'server/' + src.replace(/^\.\//, '');
          copySources.push(normalized);
        }
      }
      expect(copySources.length).toBeGreaterThanOrEqual(10);

      const soakScript = join(ROOT, 'scripts/release/soak-duration-for-commit.py');
      const pyCode = `
import importlib.util, json, sys
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

soak_mod = load('soak_duration', sys.argv[1])
sel_mod = load('select_daily_engine', sys.argv[2])
sources = json.loads(sys.argv[3])
unmatched_soak = [s for s in sources if not soak_mod.is_runtime_build_or_migration_path(s)]
unmatched_sel = [s for s in sources if not sel_mod._is_runtime_build_or_migration_path(s)]
print(json.dumps({'unmatched_soak': unmatched_soak, 'unmatched_sel': unmatched_sel, 'count': len(sources)}))
`;
      const res = spawnSync(
        'python3',
        ['-B', '-c', pyCode, soakScript, SELECTOR_PATH, JSON.stringify(copySources)],
        { cwd: ROOT, env: cleanEnv(), encoding: 'utf8' }
      );
      expect(res.status, res.stderr).toBe(0);
      const out = JSON.parse(res.stdout);
      expect(out.count).toBe(copySources.length);
      expect(out.unmatched_soak).toEqual([]);
      expect(out.unmatched_sel).toEqual([]);
    });
  });
});
