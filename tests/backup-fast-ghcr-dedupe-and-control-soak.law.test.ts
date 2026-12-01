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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
        "github.event_name == 'workflow_dispatch' && inputs.after_cycle != ''"
      );
      expect(dedupeStep.run).toContain('[ ! -f scripts/release/backup-dedupe-check.py ]');
      expect(dedupeStep.run).toContain('python3 -B scripts/release/backup-dedupe-check.py');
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

      // Active push duplicate: deferred=1
      const dupWork = makeTemp('backup-dedupe-hit-');
      const dupHelper = join(dupWork, 'scripts/release/backup-dedupe-check.py');
      mkdirSync(dirname(dupHelper), { recursive: true });
      writeFileSync(
        dupHelper,
        'print("duplicate=true")\nprint("active_run_id=888777666")\nprint("reason=active_push_same_sha")\n',
        'utf8'
      );
      const dupRes = runBash(dedupeStep.run, baseEnv, dupWork);
      expect(dupRes.status, dupRes.stderr).toBe(0);
      expect(dupRes.output.trim()).toBe('deferred=1');
      expect(dupRes.stdout).toContain('DEFERRED:');
      expect(dupRes.stdout).toContain('888777666');
      expect(dupRes.summary).toContain('888777666');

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
      expect(certifyStep.run).toContain('300|900) SOAK_SECONDS="$soak_cand" ;;');
      expect(certifyStep.run).toContain('*) SOAK_SECONDS=900 ;;');
      expect(certifyStep.run).toContain('standby-engine certify $SHA \\"${SOAK_SECONDS:-900}\\"');
    });

    it('strictly validates soak-duration-for-commit.py output (300|900 only, fail-closed to 900)', () => {
      const start = certifyStep.run.indexOf('LIVE_SERVING="$fb_serving"');
      const end = certifyStep.run.indexOf(': > certificate.out');
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const snippet = certifyStep.run.slice(start, end) + '\necho "SELECTED=$SOAK_SECONDS"\n';
      const sha = 'd'.repeat(40);
      const serving = 'e'.repeat(40);

      const cases: Array<[string, string | null, string, string]> = [
        ['absent helper (pre-PR #3)', null, serving, '900'],
        ['control-only 300s', 'print("300")\n', serving, '300'],
        ['runtime-changed 900s', 'print("900")\n', serving, '900'],
        ['invalid 60s fails closed', 'print("60")\n', serving, '900'],
        ['injection attempt fails closed', 'print("300;id")\n', serving, '900'],
        ['helper crash fails closed', 'import sys; sys.exit(1)\n', serving, '900'],
        ['invalid LIVE_SERVING fails closed', 'print("300")\n', 'not-a-sha', '900'],
      ];

      for (const [label, stub, liveServing, expected] of cases) {
        const work = makeTemp('backup-soak-size-');
        if (stub !== null) {
          const p = join(work, 'scripts/release/soak-duration-for-commit.py');
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, stub, 'utf8');
        }
        const res = runBash(snippet, { SHA: sha, fb_serving: liveServing }, work);
        expect(res.status, `${label}: ${res.stderr}`).toBe(0);
        expect(res.stdout, label).toContain(`SELECTED=${expected}`);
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

  describe('5. Workflow step character ceiling (<= 18,900 chars)', () => {
    it('keeps every run step in backup-engine.yml within the 18,900-char headroom limit', () => {
      const CROWDED = 18_900;
      const violations: string[] = [];
      for (const [jobName, jobBody] of Object.entries<any>(workflow.jobs ?? {})) {
        for (const [idx, step] of (jobBody?.steps ?? []).entries()) {
          if (typeof step?.run !== 'string') continue;
          if (step.run.length > CROWDED) {
            violations.push(`${jobName}/${step.id || step.name || idx}: ${step.run.length}`);
          }
        }
      }
      expect(violations).toEqual([]);
      expect(dueStep.run.length).toBeLessThanOrEqual(CROWDED);
    });
  });
});
