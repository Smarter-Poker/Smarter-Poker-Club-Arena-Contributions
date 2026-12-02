/**
 * LAW: Backup Engine passes verified pre-staged GHCR digests, enables CoW
 * snapshot resets, and emits read-only culprit revert triage on consecutive
 * deterministic failures without ever mutating git or blocking certification.
 * ===========================================================================
 * Wave C Release-Control PR #2 (2026-11-28):
 *   1. GHCR pre-staged image digest pass-through (`PRESTAGED_IMAGE_REF`):
 *      certify resolves the exact candidate SHA's prequalification proof
 *      best-effort and fails open to "" whenever prequalification is pending,
 *      unreadable, or mismatched, passing only a strictly validated
 *      `ghcr.io/<repo>@sha256:<64-hex>` ref alongside `BACKUP_FALLBACK_SHA`.
 *   2. CoW snapshot reset flag (`BACKUP_COW_SNAPSHOT=1`):
 *      passed into both `refresh` (`standby-engine restore` & `seed`) and
 *      `certify` (`standby-engine certify`), safely ignored on older host
 *      scripts and activating <15s CoW snapshot capture/reset once present.
 *   3. Read-only culprit triage (`scripts/release/draft-revert-bad-commit.py`):
 *      runs ONLY after a deterministic `failure` verdict (never on `success`,
 *      `yielded`, `deferred`, or `error`), bounded (`timeout-minutes: 2`,
 *      `continue-on-error: true`), strictly `--dry-run` with `--min-failures 2`,
 *      appending culprit commit + safe revert commands to `$GITHUB_STEP_SUMMARY`.
 */
import { describe, expect, it, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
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
const DRAFT_REVERT_SCRIPT = join(ROOT, 'scripts/release/draft-revert-bad-commit.py');
const READ_PREQUAL_SCRIPT = join(ROOT, 'scripts/ci/read-engine-prequalification.py');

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
  const ioDir = makeTemp('backup-wire-io-');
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

describe('Backup Engine GHCR pre-staged digest, CoW snapshot flag, and read-only revert triage', () => {
  const refreshSteps: any[] = workflow.jobs.refresh.steps;
  const certifySteps: any[] = workflow.jobs.certify.steps;
  const shipStep = refreshSteps.find((s) => s.name === 'Ship to the standby host and restore');
  const checkoutStep = certifySteps.find(
    (s) => typeof s.uses === 'string' && s.uses.startsWith('actions/checkout@')
  );
  const prestagedStep = certifySteps.find((s) => s.id === 'prestaged');
  const certifyStep = certifySteps.find((s) => s.id === 'certify');
  const verdictStep = certifySteps.find((s) => s.id === 'verdict');
  const triageStep = certifySteps.find((s) => s.id === 'revert_triage');
  const releaseStep = certifySteps.find((s) => s.name === 'Release exclusive Backup host turn');

  describe('1. GHCR Pre-Staged Image Digest Pass-Through (PRESTAGED_IMAGE_REF)', () => {
    it('wires a bounded, fail-open prestaged resolution step before certify and passes validated PRESTAGED_IMAGE_REF to SSH', () => {
      expect(prestagedStep, 'certify job must define id: prestaged step').toBeDefined();
      expect(certifyStep, 'certify job must define id: certify step').toBeDefined();
      expect(certifySteps.indexOf(prestagedStep)).toBeLessThan(certifySteps.indexOf(certifyStep));
      expect(prestagedStep['continue-on-error']).toBe(true);
      expect(prestagedStep['timeout-minutes']).toBeLessThanOrEqual(2);
      expect(prestagedStep.if).toBe("needs.refresh.result == 'success'");
      expect(prestagedStep.env?.SHA).toBe(
        '${{ needs.refresh.outputs.sha || needs.plan.outputs.sha }}'
      );
      expect(prestagedStep.run).toContain('scripts/ci/read-engine-prequalification.py');

      expect(certifyStep.env?.PRESTAGED_IMAGE_REF).toBe('${{ steps.prestaged.outputs.ref }}');
      expect(certifyStep.run).toMatch(
        /BACKUP_FALLBACK_SHA='[^']*'\s+PRESTAGED_IMAGE_REF='\$\{PRESTAGED_IMAGE_REF:-\}'[^\n]*standby-engine certify \$SHA \\"\$\{SOAK_SECONDS:-900\}\\"/
      );
      expect(certifyStep.run).toContain('^ghcr\\.io/[a-zA-Z0-9._/-]+@sha256:[0-9a-f]{64}$');
    });

    function runPrestagedWithStub(stubPyBody: string, sha: string, controlSha: string) {
      const work = makeTemp('backup-prestaged-');
      const stubPath = join(work, 'scripts/ci/read-engine-prequalification.py');
      mkdirSync(dirname(stubPath), { recursive: true });
      writeFileSync(stubPath, stubPyBody, 'utf8');
      return runBash(
        prestagedStep.run,
        {
          SHA: sha,
          CONTROL_SHA: controlSha,
          GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
        },
        work
      );
    }

    it('emits an explicit immutable GHCR digest ref when prequalification proof matches exact SHA', () => {
      const sha = 'a'.repeat(40);
      const digest = 'sha256:' + '1'.repeat(64);
      const expectedRef = `ghcr.io/smarter-software-piq/club-arena-engine@${digest}`;
      const res = runPrestagedWithStub(
        `import json; print(json.dumps({"schema": 1, "targetSha": "${sha}", "prestagedImageRef": "${expectedRef}"}))\n`,
        sha,
        sha
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.output.trim()).toBe(`ref=${expectedRef}`);
    });

    it('derives the immutable GHCR digest ref from exact-SHA imageDigest/ghcrImageDigest and refuses local imageId', () => {
      const sha = 'b'.repeat(40);
      const digest = 'sha256:' + '2'.repeat(64);
      const expectedRef = `ghcr.io/smarter-software-piq/club-arena-engine@${digest}`;
      for (const key of ['ghcrImageDigest', 'imageDigest']) {
        const res = runPrestagedWithStub(
          `import json; print(json.dumps({"schema": 1, "targetSha": "${sha}", "${key}": "${digest}"}))\n`,
          sha,
          sha
        );
        expect(res.status, `${key}: ${res.stderr}`).toBe(0);
        expect(res.output.trim(), key).toBe(`ref=${expectedRef}`);
      }

      // Local Docker config imageId is NOT a GHCR manifest digest and must NEVER synthesize a GHCR ref.
      const imageIdOnly = runPrestagedWithStub(
        `import json; print(json.dumps({"schema": 1, "targetSha": "${sha}", "imageId": "${digest}"}))\n`,
        sha,
        sha
      );
      expect(imageIdOnly.status, imageIdOnly.stderr).toBe(0);
      expect(imageIdOnly.output.trim()).toBe('ref=');
    });

    it('fails open to empty string when prequalification is pending, unreadable, mismatched SHA, or malformed ref', () => {
      const sha = 'c'.repeat(40);
      const otherSha = 'd'.repeat(40);
      const digest = 'sha256:' + '3'.repeat(64);

      const cases: Array<[string, string]> = [
        [
          'pending (exit 3)',
          'import sys; sys.stderr.write("no exact qualification\\n"); sys.exit(3)\n',
        ],
        ['malformed json', 'print("{not-json")\n'],
        [
          'targetSha mismatch',
          `import json; print(json.dumps({"targetSha": "${otherSha}", "imageId": "${digest}"}))\n`,
        ],
        [
          'untrusted registry',
          `import json; print(json.dumps({"targetSha": "${sha}", "prestagedImageRef": "docker.io/evil/img@${digest}"}))\n`,
        ],
        [
          'shell injection attempt',
          `import json; print(json.dumps({"targetSha": "${sha}", "prestagedImageRef": "ghcr.io/o/img@${digest};id"}))\n`,
        ],
        [
          'short digest',
          `import json; print(json.dumps({"targetSha": "${sha}", "imageId": "sha256:deadbeef"}))\n`,
        ],
      ];

      for (const [label, stub] of cases) {
        const res = runPrestagedWithStub(stub, sha, sha);
        expect(res.status, `${label}: ${res.stderr}`).toBe(0);
        expect(res.output.trim(), label).toBe('ref=');
      }
    });
  });

  describe('2. CoW Snapshot Flag (BACKUP_COW_SNAPSHOT=1)', () => {
    it('passes BACKUP_COW_SNAPSHOT=1 into refresh restore/seed and certify SSH commands', () => {
      expect(
        shipStep,
        'refresh job must define Ship to the standby host and restore'
      ).toBeDefined();
      expect(shipStep.run).toMatch(/BACKUP_COW_SNAPSHOT=1\s+standby-engine restore schema\.dump/);
      expect(shipStep.run).toMatch(/BACKUP_COW_SNAPSHOT=1\s+standby-engine seed seed/);
      expect(certifyStep.run).toMatch(
        /BACKUP_FALLBACK_SHA='[^']*'[^\n]*BACKUP_COW_SNAPSHOT=1\s+standby-engine certify \$SHA \\"\$\{SOAK_SECONDS:-900\}\\"/
      );
    });
  });

  describe('3. Automatic Read-Only draft-revert-bad-commit.py Culprit Triage', () => {
    it('wires sparse checkout, verdict state output, and strict deterministic-failure-only read-only triage step', () => {
      expect(checkoutStep?.with?.['sparse-checkout']).toContain(
        'scripts/release/draft-revert-bad-commit.py'
      );

      expect(verdictStep, 'Publish the verdict step must have id: verdict').toBeDefined();
      expect(verdictStep.name).toBe('Publish the verdict on the exact commit');
      expect(verdictStep.run).toContain('echo "state=$state" >> "${GITHUB_OUTPUT:-/dev/null}"');

      expect(triageStep, 'certify job must define id: revert_triage step').toBeDefined();
      expect(
        releaseStep,
        'certify job must define Release exclusive Backup host turn'
      ).toBeDefined();
      expect(certifySteps.indexOf(verdictStep)).toBeLessThan(certifySteps.indexOf(triageStep));
      expect(certifySteps.indexOf(triageStep)).toBeLessThan(certifySteps.indexOf(releaseStep));

      expect(triageStep['continue-on-error']).toBe(true);
      expect(triageStep['timeout-minutes']).toBeLessThanOrEqual(2);
      expect(triageStep.if).toBe(
        "always() && steps.verdict.outputs.state == 'failure' && steps.certify.outputs.yielded != '1' && needs.refresh.outputs.deferred != '1'"
      );
      expect(triageStep.env?.SHA).toBe(
        '${{ needs.refresh.outputs.sha || needs.plan.outputs.sha }}'
      );
      expect(triageStep.run).toContain('python3 -B scripts/release/draft-revert-bad-commit.py');
      expect(triageStep.run).toContain('--min-failures 2');
      expect(triageStep.run).toContain('--dry-run');
      expect(triageStep.run).toContain('GITHUB_STEP_SUMMARY');

      // Strictly read-only: NEVER mutates git, pushes, or opens a PR.
      expect(triageStep.run).not.toMatch(/\bgh\s+pr\s+create\b/);
      expect(triageStep.run).not.toMatch(/\bgit\s+(?:push|commit|revert|checkout|reset)\b/);
    });

    function setupRepoForTriage(failureCount: number, failGhApi = false) {
      const work = makeTemp('backup-triage-');
      const repo = join(work, 'repo');
      const bin = join(work, 'bin');
      mkdirSync(join(repo, 'scripts/release'), { recursive: true });
      mkdirSync(join(repo, 'scripts/ci'), { recursive: true });
      mkdirSync(join(repo, 'server/src'), { recursive: true });
      mkdirSync(bin, { recursive: true });

      copyFileSync(DRAFT_REVERT_SCRIPT, join(repo, 'scripts/release/draft-revert-bad-commit.py'));
      copyFileSync(READ_PREQUAL_SCRIPT, join(repo, 'scripts/ci/read-engine-prequalification.py'));

      const env = cleanEnv();
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'triage-test@smarter.poker');
      git('config', 'user.name', 'Triage Test');

      writeFileSync(join(repo, 'server/src/base.ts'), 'export const v = 1;\n', 'utf8');
      git('add', '.');
      git('commit', '-q', '-m', 'chore: serving baseline');
      const servingSha = git('rev-parse', 'HEAD');

      writeFileSync(join(repo, 'server/src/culprit.ts'), 'export const broken = true;\n', 'utf8');
      git('add', '.');
      git('commit', '-q', '-m', 'feat: culprit server regression');
      const culpritSha = git('rev-parse', 'HEAD');

      writeFileSync(join(repo, 'server/src/healthy.ts'), 'export const healthy = true;\n', 'utf8');
      git('add', '.');
      git('commit', '-q', '-m', 'fix: healthy commit above culprit');
      const tipSha = git('rev-parse', 'HEAD');

      git('update-ref', 'refs/remotes/origin/main', tipSha);
      writeFileSync(
        join(repo, 'certificate.out'),
        'fatal_log_lines:3\n{"verdict":"fail","reasons":["fatal_log_lines:3"]}\n',
        'utf8'
      );

      const runs = Array.from({ length: failureCount }, (_, idx) => ({
        id: 770000 + idx,
        head_sha: culpritSha,
        head_branch: 'main',
        event: 'push',
        path: '.github/workflows/backup-engine.yml',
        status: 'completed',
        conclusion: 'failure',
        updated_at: `2026-11-28T1${idx}:00:00Z`,
        html_url: `https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/${770000 + idx}`,
      }));

      const ghStub = join(bin, 'gh');
      writeFileSync(
        ghStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [ "${failGhApi ? '1' : '0'}" = "1" ]; then
  echo "HTTP 502 Bad Gateway" >&2
  exit 1
fi
case "$*" in
  *engine-release-prequalification.yml/runs*)
    printf '%s\n' '{"workflow_runs":[]}'
    ;;
  *backup-engine.yml/runs*)
    printf '%s\n' '${JSON.stringify({ workflow_runs: runs })}'
    ;;
  *)
    echo "unexpected gh invocation: $*" >&2
    exit 1
    ;;
esac
`,
        'utf8'
      );
      chmodSync(ghStub, 0o755);

      const curlStub = join(bin, 'curl');
      writeFileSync(
        curlStub,
        `#!/usr/bin/env bash
printf '%s\n' '{"releaseSha":"${servingSha}"}'
`,
        'utf8'
      );
      chmodSync(curlStub, 0o755);

      return { repo, bin, servingSha, culpritSha, tipSha, git };
    }

    it('appends culprit commit and ready-to-run safe revert command to GITHUB_STEP_SUMMARY on >=2 confirmed failures without mutating git', () => {
      const fx = setupRepoForTriage(2, false);
      const res = runBash(
        triageStep.run,
        {
          PATH: `${fx.bin}:${process.env.PATH || ''}`,
          GH_TOKEN: 'stub-token',
          GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
          SHA: fx.culpritSha,
        },
        fx.repo
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.summary).toContain(fx.culpritSha);
      expect(res.summary).toContain(`git revert --no-edit ${fx.culpritSha}`);
      expect(res.summary).toContain('feat: culprit server regression');
      expect(res.summary).toContain('fix: healthy commit above culprit');

      // Strictly read-only: git HEAD and working tree (other than untracked certificate.out fixture) are untouched.
      expect(fx.git('rev-parse', 'HEAD')).toBe(fx.tipSha);
      const dirtyTracked = fx.git('status', '--porcelain', '--untracked-files=no');
      expect(dirtyTracked).toBe('');
    });

    it('does not emit a revert plan when fewer than 2 confirmed failures exist', () => {
      const fx = setupRepoForTriage(1, false);
      const res = runBash(
        triageStep.run,
        {
          PATH: `${fx.bin}:${process.env.PATH || ''}`,
          GH_TOKEN: 'stub-token',
          GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
          SHA: fx.culpritSha,
        },
        fx.repo
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.summary).not.toContain(`git revert --no-edit ${fx.culpritSha}`);
    });

    it('fails open cleanly (exit 0) when GitHub API is unreadable', () => {
      const fx = setupRepoForTriage(2, true);
      const res = runBash(
        triageStep.run,
        {
          PATH: `${fx.bin}:${process.env.PATH || ''}`,
          GH_TOKEN: 'stub-token',
          GITHUB_REPOSITORY: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
          SHA: fx.culpritSha,
        },
        fx.repo
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.summary).not.toContain('git revert --no-edit');
    });
  });

  describe('4. Workflow step size headroom', () => {
    it('keeps every run step in backup-engine.yml below the 18,900-char crowded threshold and 21,000-char GitHub ceiling', () => {
      const crowded: string[] = [];
      for (const [jobName, jobBody] of Object.entries<any>(workflow.jobs ?? {})) {
        for (const [idx, step] of (jobBody?.steps ?? []).entries()) {
          if (typeof step?.run !== 'string') continue;
          if (step.run.length > 18_900) {
            crowded.push(`${jobName} / ${step.name ?? `step ${idx}`}: ${step.run.length} chars`);
          }
        }
      }
      expect(crowded).toEqual([]);
    });
  });
});
