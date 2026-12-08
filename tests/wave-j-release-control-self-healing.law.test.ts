import { describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { OPERATIONS, RECEIVERS, proveIntent, writeIntent } from '../scripts/ci/dispatch-intent.mjs';
import { spectatorOutcome } from '../scripts/ci/correlate-cutover-spectator.mjs';

const ROOT = resolve(process.cwd());
const readYaml = (rel: string) => parse(readFileSync(join(ROOT, rel), 'utf8'));
const backup = readYaml('.github/workflows/backup-engine.yml');
const stage = readYaml('.github/workflows/stage-engine-release.yml');
const applyMigration = readYaml('.github/workflows/apply-merged-migration.yml');
const deploy = readYaml('.github/workflows/auto-deploy-hetzner.yml');

function withTmpDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runBash(
  script: string,
  env: Record<string, string>,
  cwd?: string
): { status: number; stdout: string; stderr: string; output: string; summary: string } {
  return withTmpDir('wave-j-bash-', (dir) => {
    const outFile = join(dir, 'github_output');
    const sumFile = join(dir, 'github_summary');
    const runnerTemp = join(dir, 'runner_temp');
    writeFileSync(outFile, '');
    writeFileSync(sumFile, '');
    execFileSync('mkdir', ['-p', runnerTemp]);
    const res = spawnSync('bash', ['-c', script], {
      cwd: cwd ?? dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: outFile,
        GITHUB_STEP_SUMMARY: sumFile,
        RUNNER_TEMP: runnerTemp,
        GH_RETRY_SLEEP: '0',
        ...env,
      },
    });
    return {
      status: res.status ?? 1,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      output: readFileSync(outFile, 'utf8'),
      summary: readFileSync(sumFile, 'utf8'),
    };
  });
}

async function runBashAsync(
  script: string,
  env: Record<string, string>,
  cwd?: string
): Promise<{ status: number; stdout: string; stderr: string; output: string; summary: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'wave-j-bash-async-'));
  try {
    const outFile = join(dir, 'github_output');
    const sumFile = join(dir, 'github_summary');
    const runnerTemp = join(dir, 'runner_temp');
    writeFileSync(outFile, '');
    writeFileSync(sumFile, '');
    execFileSync('mkdir', ['-p', runnerTemp]);
    const res = await new Promise<{ status: number; stdout: string; stderr: string }>(
      (resolveProc) => {
        const child = spawn('bash', ['-c', script], {
          cwd: cwd ?? dir,
          env: {
            ...process.env,
            GITHUB_OUTPUT: outFile,
            GITHUB_STEP_SUMMARY: sumFile,
            RUNNER_TEMP: runnerTemp,
            GH_RETRY_SLEEP: '0',
            ...env,
          },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += String(chunk)));
        child.stderr.on('data', (chunk) => (stderr += String(chunk)));
        child.on('close', (code) => resolveProc({ status: code ?? 1, stdout, stderr }));
      }
    );
    return {
      ...res,
      output: readFileSync(outFile, 'utf8'),
      summary: readFileSync(sumFile, 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeFakeApi(opts: {
  ownRun: Record<string, unknown>;
  senderRun: Record<string, unknown>;
  artifactName: string;
  receiverRuns: Array<Record<string, unknown>>;
}) {
  return async (path: string) => {
    if (path === `actions/runs/${opts.ownRun.id}`) {
      return opts.ownRun;
    }
    if (path.includes('/attempts/')) {
      return opts.senderRun;
    }
    if (path.startsWith('compare/')) {
      return { status: 'identical' };
    }
    if (path.includes('/artifacts?name=')) {
      const ok = path.includes(`name=${opts.artifactName}`);
      return {
        artifacts: ok
          ? [
              {
                id: 777,
                name: opts.artifactName,
                expired: false,
                workflow_run: {
                  id: opts.senderRun.id,
                  head_sha: opts.senderRun.head_sha,
                },
              },
            ]
          : [],
      };
    }
    if (path.includes('/workflows/backup-engine.yml/runs')) {
      return { workflow_runs: opts.receiverRuns };
    }
    throw new Error(`unexpected api path: ${path}`);
  };
}

describe('Wave J Release-Control PR D: self-healing & atomic spectator guarantees', () => {
  describe('1. dispatch-intent verified operations for migration wakeup & readiness rescue', () => {
    it('proves backup-after-migration and refuses wrong sender, invalid reason, or non-empty sha/after_cycle', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'wave-j-intent-mig-'));
      try {
        const senderSha = 'd'.repeat(40);
        const senderEnv = {
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/apply-merged-migration.yml@refs/heads/main',
          GITHUB_EVENT_NAME: 'repository_dispatch',
          GITHUB_RUN_ID: '5001',
          GITHUB_RUN_ATTEMPT: '1',
          GITHUB_SHA: senderSha,
        };
        const written = writeIntent({
          operation: 'backup-after-migration',
          inputs: { wakeup_reason: 'after-migration:20261205120000', refresh: 'false' },
          dir,
          env: senderEnv,
          nonce: 'a'.repeat(32),
        });
        expect(written.body.inputs).toMatchObject({
          wakeup_reason: 'after-migration:20261205120000',
          refresh: 'false',
          intent_run_id: '5001',
          intent_run_attempt: '1',
          intent_nonce: 'a'.repeat(32),
        });

        const title = RECEIVERS['backup-after-migration'].title(
          { wakeup_reason: 'after-migration:20261205120000' },
          'a'.repeat(32)
        );
        const senderRun = {
          id: 5001,
          run_attempt: 1,
          path: '.github/workflows/apply-merged-migration.yml',
          event: 'repository_dispatch',
          head_branch: 'main',
          head_sha: senderSha,
          created_at: '2026-12-05T12:00:00Z',
          repository: { full_name: 'o/r' },
          head_repository: { full_name: 'o/r' },
        };
        const makeReceiverEnv = (runId: string) => ({
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_EVENT_NAME: 'workflow_dispatch',
          GITHUB_RUN_ID: runId,
          GITHUB_RUN_ATTEMPT: '1',
        });
        const ownRun = {
          id: 9001,
          run_attempt: 1,
          path: '.github/workflows/backup-engine.yml',
          event: 'workflow_dispatch',
          display_title: title,
        };
        const api = makeFakeApi({
          ownRun,
          senderRun,
          artifactName: 'dispatch-intents-1',
          receiverRuns: [{ id: 9001, display_title: title }],
        });
        const readIntent = async () => JSON.stringify(written.intent);

        const proved = await proveIntent({
          receiverName: 'backup-after-migration',
          env: makeReceiverEnv('9001'),
          event: { inputs: written.body.inputs },
          api,
          readIntent,
        });
        expect(proved.intent.operation).toBe('backup-after-migration');

        // Replay by a later run must be refused.
        const replayApi = makeFakeApi({
          ownRun: { ...ownRun, id: 9002 },
          senderRun,
          artifactName: 'dispatch-intents-1',
          receiverRuns: [
            { id: 9001, display_title: title },
            { id: 9002, display_title: title },
          ],
        });
        await expect(
          proveIntent({
            receiverName: 'backup-after-migration',
            env: makeReceiverEnv('9002'),
            event: { inputs: written.body.inputs },
            api: replayApi,
            readIntent,
          })
        ).rejects.toThrow(/already consumed/);

        // Forged sha or after_cycle must be refused.
        await expect(
          proveIntent({
            receiverName: 'backup-after-migration',
            env: makeReceiverEnv('9001'),
            event: { inputs: { ...written.body.inputs, sha: 'b'.repeat(40) } },
            api,
            readIntent,
          })
        ).rejects.toThrow(/must be empty/);

        // Invalid wakeup_reason rejected at write time.
        expect(() =>
          writeIntent({
            operation: 'backup-after-migration',
            inputs: { wakeup_reason: 'after-migration:bad', refresh: 'false' },
            dir,
            env: senderEnv,
          })
        ).toThrow();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('proves backup-readiness-rescue using its isolated dispatch-intents-rescue-<attempt> artifact', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'wave-j-intent-rescue-'));
      try {
        expect(OPERATIONS['backup-readiness-rescue'].sender).toBe(
          '.github/workflows/stage-engine-release.yml'
        );
        expect(RECEIVERS['backup-readiness-rescue'].artifactPrefix).toBe('dispatch-intents-rescue');
        const senderSha = 'e'.repeat(40);
        const written = writeIntent({
          operation: 'backup-readiness-rescue',
          inputs: { wakeup_reason: 'readiness-rescue:2026-12-05T19', refresh: 'false' },
          dir,
          env: {
            GITHUB_REPOSITORY: 'o/r',
            GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/stage-engine-release.yml@refs/heads/main',
            GITHUB_EVENT_NAME: 'push',
            GITHUB_RUN_ID: '6001',
            GITHUB_RUN_ATTEMPT: '1',
            GITHUB_SHA: senderSha,
          },
          nonce: 'c'.repeat(32),
        });
        const title = RECEIVERS['backup-readiness-rescue'].title(
          { wakeup_reason: 'readiness-rescue:2026-12-05T19' },
          'c'.repeat(32)
        );
        const senderRun = {
          id: 6001,
          run_attempt: 1,
          path: '.github/workflows/stage-engine-release.yml',
          event: 'push',
          head_branch: 'main',
          head_sha: senderSha,
          created_at: '2026-12-05T18:00:00Z',
          repository: { full_name: 'o/r' },
          head_repository: { full_name: 'o/r' },
        };
        const ownRun = {
          id: 9101,
          run_attempt: 1,
          path: '.github/workflows/backup-engine.yml',
          event: 'workflow_dispatch',
          display_title: title,
        };
        const receiverEnv = {
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_EVENT_NAME: 'workflow_dispatch',
          GITHUB_RUN_ID: '9101',
          GITHUB_RUN_ATTEMPT: '1',
        };
        const readIntent = async () => JSON.stringify(written.intent);
        const api = makeFakeApi({
          ownRun,
          senderRun,
          artifactName: 'dispatch-intents-rescue-1',
          receiverRuns: [{ id: 9101, display_title: title }],
        });
        const proved = await proveIntent({
          receiverName: 'backup-readiness-rescue',
          env: receiverEnv,
          event: { inputs: written.body.inputs },
          api,
          readIntent,
        });
        expect(proved.intent.operation).toBe('backup-readiness-rescue');

        // Wrong artifact name (default dispatch-intents-1) fails closed.
        const wrongArtifactApi = makeFakeApi({
          ownRun,
          senderRun,
          artifactName: 'dispatch-intents-1',
          receiverRuns: [{ id: 9101, display_title: title }],
        });
        await expect(
          proveIntent({
            receiverName: 'backup-readiness-rescue',
            env: receiverEnv,
            event: { inputs: written.body.inputs },
            api: wrongArtifactApi,
            readIntent,
          })
        ).rejects.toThrow(/did not record exactly one intent artifact/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('2. Event-driven apply-merged-migration -> backup-engine wakeup', () => {
    it('wires prepare-backup-wakeup (no secrets) -> wakeup-backup-as-estate-app (github-app-main, non-blocking)', () => {
      expect(applyMigration.jobs.apply.outputs.applied_count).toBe(
        '${{ steps.apply.outputs.applied_count }}'
      );
      const applyRun = String(
        applyMigration.jobs.apply.steps.find((s: { id?: string }) => s.id === 'apply').run
      );
      expect(applyRun).toContain("grep -c '^\\[apply\\] APPLIED$'");
      expect(applyRun).toContain('echo "applied_count=$applied_count" >> "$GITHUB_OUTPUT"');

      const prep = applyMigration.jobs['prepare-backup-wakeup'];
      expect(prep.needs).toBe('apply');
      expect(prep['continue-on-error']).toBe(true);
      expect(prep.environment).toBeUndefined();
      expect(JSON.stringify(prep)).not.toContain('secrets.');
      expect(String(prep.if)).toContain("needs.apply.result == 'success'");
      expect(String(prep.if)).toContain("needs.apply.outputs.applied_count != '0'");
      expect(prep.permissions).toEqual({ contents: 'read', actions: 'read', statuses: 'read' });

      const wake = applyMigration.jobs['wakeup-backup-as-estate-app'];
      expect(wake.needs).toEqual(['apply', 'prepare-backup-wakeup']);
      expect(wake.environment).toBe('github-app-main');
      expect(wake['continue-on-error']).toBe(true);
      expect(wake.permissions).toEqual({ actions: 'write' });
      expect(wake.steps[0].name).toBe(
        'Prove a job-token dispatch is the exact intent its trusted sender recorded'
      );
      const mint = wake.steps.find((s: { id?: string }) => s.id === 'app-token');
      expect(mint.uses).toBe('actions/create-github-app-token@v3');
      expect(mint['continue-on-error']).toBe(true);
      expect(mint.with['permission-actions']).toBe('write');
      const send = wake.steps.find((s: { run?: string }) =>
        String(s.run ?? '').includes('backup-engine.yml/dispatches')
      );
      expect(send).toBeDefined();
      expect(String(send.run)).toContain('ESTATE APP DISPATCH FAILED, JOB TOKEN FALLBACK');
      expect(String(send.run)).toContain('NO ESTATE APP TOKEN, JOB TOKEN FALLBACK');
    });

    it('prepare-backup-wakeup triggers only when uncertified commit is ahead of serving and 0 Backup runs are active', () => {
      const checkStep = applyMigration.jobs['prepare-backup-wakeup'].steps.find(
        (s: { id?: string }) => s.id === 'check'
      );
      const serving = '1'.repeat(40);
      const head = '2'.repeat(40);
      const commonEnv = {
        GH_TOKEN: 'tok',
        REPO: 'o/r',
        GITHUB_RUN_ID: '8801',
        GITHUB_RUN_ATTEMPT: '1',
        APPLIED_COUNT: '1',
        MIGRATION_FILE: 'supabase/migrations/20261205120000_example.sql',
      };

      const runCheck = (opts: {
        activeRuns?: number;
        activeRunLines?: string;
        jobsCount?: string;
        statusState: string;
        candidateSha?: string;
      }) =>
        withTmpDir('wave-j-wake-bin-', (binDir) => {
          const fakeGh = join(binDir, 'gh');
          const lines =
            opts.activeRunLines !== undefined
              ? opts.activeRunLines
              : opts.activeRuns && opts.activeRuns > 0
                ? Array.from(
                    { length: opts.activeRuns },
                    (_, i) => `${9001 + i} in_progress 2026-12-07T20:00:00Z`
                  ).join('\n')
                : '';
          const jobsCount = opts.jobsCount ?? '1';
          writeFileSync(
            fakeGh,
            `#!/usr/bin/env bash
case "$*" in
  *workflows/backup-engine.yml/runs*) printf '%s' '${lines}' ;;
  */actions/runs/*/jobs*) echo "${jobsCount}" ;;
  */statuses*) echo "${opts.statusState}" ;;
  *) echo '{}' ;;
esac
`
          );
          chmodSync(fakeGh, 0o755);
          return runBash(
            `
            curl() { echo '{"running":true,"releaseSha":"${serving}"}'; }
            git() {
              case "$*" in
                *fetch*) return 0 ;;
                *rev-parse*) echo "${head}" ;;
                *merge-base\\ --is-ancestor*) return 0 ;;
                *log\\ -1*) echo "${opts.candidateSha ?? head}" ;;
                *) return 0 ;;
              esac
            }
            ${checkStep.run}
            `,
            {
              ...commonEnv,
              PATH: `${binDir}:${process.env.PATH ?? ''}`,
            },
            ROOT
          );
        });

      // Case A: uncertified commit ahead of serving + 0 active Backup runs -> wake=true.
      const resA = runCheck({ activeRuns: 0, statusState: 'failure' });
      expect(resA.status, resA.stderr).toBe(0);
      expect(resA.output).toContain('wake=true');
      expect(resA.output).toContain('wakeup_reason=after-migration:20261205120000');

      // Case B: active Backup run already targeting main -> skip.
      const resB = runCheck({ activeRuns: 1, statusState: 'failure' });
      expect(resB.status, resB.stderr).toBe(0);
      expect(resB.output).toContain('wake=false');
      expect(resB.stdout).toContain('already targeting main');

      // Case C: candidate already holds state=success -> skip.
      const resC = runCheck({ activeRuns: 0, statusState: 'success' });
      expect(resC.status, resC.stderr).toBe(0);
      expect(resC.output).toContain('wake=false');
      expect(resC.stdout).toContain('already holds');

      // Case D (incident 87465f61): ghost-queued Backup run (>10 min old, 0 jobs) is ignored -> wake=true.
      const resD = runCheck({
        activeRunLines:
          '47899596928 queued 2026-12-07T19:12:57Z\n47899635596 queued 2026-12-07T19:13:18Z\n',
        jobsCount: '0',
        statusState: 'failure',
      });
      expect(resD.status, resD.stderr).toBe(0);
      expect(resD.output).toContain('wake=true');
      expect(resD.stdout).toContain('Ignoring ghost-queued backup-engine.yml run 47899596928');

      // Case E: queued Backup run (>10 min old) with unreadable job count stays active (fail-closed) -> wake=false.
      const resE = runCheck({
        activeRunLines: '47899596928 queued 2026-12-07T19:12:57Z\n',
        jobsCount: 'unreadable',
        statusState: 'failure',
      });
      expect(resE.status, resE.stderr).toBe(0);
      expect(resE.output).toContain('wake=false');
      expect(resE.stdout).toContain('1 active backup-engine.yml run(s)');
    });
  });

  describe('3. Zero stale-pending guarantee in backup-engine.yml', () => {
    const reconcileStep = backup.jobs.certify.steps.find(
      (s: { id?: string }) => s.id === 'reconcile_pending'
    );

    it('wires reconcile_pending AFTER fallback_verdict as if: always() covering both primary and fallback SHAs', () => {
      expect(reconcileStep).toBeDefined();
      expect(String(reconcileStep.if)).toContain('always()');
      expect(String(reconcileStep.if)).toContain("steps.certify.outputs.yielded != '1'");
      expect(String(reconcileStep.if)).toContain("steps.verdict.outputs.terminal_written != '1'");
      expect(String(reconcileStep.if)).toContain(
        "steps.fallback_verdict.outputs.terminal_written != '1'"
      );
      const stepIds = backup.jobs.certify.steps.map((s: { id?: string }) => s.id);
      expect(stepIds.indexOf('reconcile_pending')).toBeGreaterThan(
        stepIds.indexOf('fallback_verdict')
      );
      expect(stepIds.indexOf('reconcile_pending')).toBeLessThan(stepIds.indexOf('enforce_verdict'));
    });

    it('reconciles a stranded pending FALLBACK_SHA to error (retryable) without touching terminal primary SHA', () => {
      const primary = 'a'.repeat(40);
      const fallback = 'b'.repeat(40);
      const res = runBash(
        `
        gh() {
          if [[ "$*" == *"/${fallback}/statuses"* ]]; then
            echo "pending"
            return 0
          fi
          echo "POST:$*" >> "$RUNNER_TEMP/calls"
          return 0
        }
        ${reconcileStep.run}
        cat "$RUNNER_TEMP/calls"
        `,
        {
          GH_TOKEN: 'tok',
          SHA: primary,
          PRIMARY_TERMINAL: '1',
          PRIMARY_PENDING: '1',
          FREEZE_BASELINE: '',
          FALLBACK_SHA: fallback,
          FALLBACK_TERMINAL: '',
          FALLBACK_PENDING: '1',
          STATUS_CONTEXT: 'backup-engine/certified',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_RUN_ID: '778',
        }
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain(`statuses/${fallback}`);
      expect(res.stdout).toContain('state=error');
      expect(res.stdout).not.toContain(`statuses/${primary}`);
    });

    it('updates pending -> error (retryable) on interrupted run and NEVER overwrites success or unreadable status', () => {
      const sha = 'a'.repeat(40);
      const baseEnv = {
        GH_TOKEN: 'tok',
        SHA: sha,
        STATUS_CONTEXT: 'backup-engine/certified',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '777',
      };

      // Pending -> updated to state=error.
      const pendingRes = runBash(
        `
        gh() {
          if [[ "$*" == *"/status"* && "$*" != *"-f state="* ]]; then
            echo "pending"
            return 0
          fi
          echo "POST:$*" >> "$RUNNER_TEMP/calls"
          return 0
        }
        ${reconcileStep.run}
        cat "$RUNNER_TEMP/calls"
        `,
        baseEnv
      );
      expect(pendingRes.status, pendingRes.stderr).toBe(0);
      expect(pendingRes.stdout).toContain('state=error');
      expect(pendingRes.stdout).toContain('Backup Engine interrupted before verdict (retryable)');

      // Already success -> NEVER overwritten.
      const successRes = runBash(
        `
        gh() {
          if [[ "$*" == *"/status"* && "$*" != *"-f state="* ]]; then
            echo "success"
            return 0
          fi
          echo "UNEXPECTED_WRITE:$*" >&2
          return 99
        }
        ${reconcileStep.run}
        `,
        baseEnv
      );
      expect(successRes.status, successRes.stderr).toBe(0);
      expect(successRes.stdout).toContain('already holds backup-engine/certified = success');
      expect(successRes.stderr).not.toContain('UNEXPECTED_WRITE');

      // Unreadable status (HTTP 502) -> never blindly overwrites.
      const unreadableRes = runBash(
        `
        gh() {
          if [[ "$*" == *"/status"* && "$*" != *"-f state="* ]]; then
            echo "HTTP 502" >&2
            return 1
          fi
          echo "UNEXPECTED_WRITE:$*" >&2
          return 99
        }
        ${reconcileStep.run}
        `,
        baseEnv
      );
      expect(unreadableRes.status, unreadableRes.stderr).toBe(0);
      expect(unreadableRes.stderr).not.toContain('UNEXPECTED_WRITE');
    });
  });

  describe('4. Clean-ancestor fallback certification in backup-engine.yml', () => {
    const fallbackPlanStep = backup.jobs.certify.steps.find(
      (s: { id?: string }) => s.id === 'fallback_plan'
    );
    const enforceStep = backup.jobs.certify.steps.find(
      (s: { id?: string }) => s.id === 'enforce_verdict'
    );

    it('is bounded to max 1 fallback per run, uses separate FALLBACK_SHA env, enforces honest conclusion, and includes wakeup_reason in KEEP_SERVING', () => {
      expect(fallbackPlanStep).toBeDefined();
      expect(String(fallbackPlanStep.if)).toContain("needs.refresh.outputs.stepped_down != '1'");
      expect(String(fallbackPlanStep.if)).toContain("steps.certify.outputs.yielded != '1'");
      expect(fallbackPlanStep.env.SHA).toBeUndefined();
      expect(fallbackPlanStep.env.PRIMARY_SHA).toBe(
        '${{ needs.refresh.outputs.sha || needs.plan.outputs.sha }}'
      );
      expect(enforceStep).toBeDefined();
      const turnStep = backup.jobs.refresh.steps.find((s: { id?: string }) => s.id === 'turn');
      const certifyStep = backup.jobs.certify.steps.find(
        (s: { id?: string }) => s.id === 'certify'
      );
      expect(turnStep.env.KEEP_SERVING).toContain("inputs.wakeup_reason != ''");
      expect(certifyStep.env.KEEP_SERVING).toContain("inputs.wakeup_reason != ''");
    });

    it('verifies schema.dump + seed/manifest.json, passes both to restore-snapshot, re-checks database.json == valid, and skips cleanly without poisoning on failure', () => {
      const fbCertStep = backup.jobs.certify.steps.find(
        (s: { id?: string }) => s.id === 'fallback_certify'
      );
      const fbVerdictStep = backup.jobs.certify.steps.find(
        (s: { id?: string }) => s.id === 'fallback_verdict'
      );
      const fallback = '3'.repeat(40);
      const primary = '1'.repeat(40);
      const baseEnv = {
        GH_TOKEN: 'tok',
        SSH_KEY: 'fake-key',
        STANDBY_HOST: '127.0.0.1',
        STANDBY_HOST_KEY: '127.0.0.1 ssh-ed25519 AAAA',
        FALLBACK_SHA: fallback,
        PRIMARY_SHA: primary,
        STATUS_CONTEXT: 'backup-engine/certified',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '779',
      };

      expect(String(fbCertStep.run)).toContain(
        'standby-engine restore-snapshot /var/lib/club-arena-standby/schema.dump /var/lib/club-arena-standby/seed'
      );
      expect(String(fbCertStep.run)).toContain(
        'test -s /var/lib/club-arena-standby/schema.dump && test -f /var/lib/club-arena-standby/seed/manifest.json'
      );

      // Case A0: spent DB copy and schema.dump or seed/manifest.json missing -> skipped=1, wrote_pending=0, ZERO restore-snapshot or status POSTs.
      const resMissingArt = runBash(
        `
        gh() {
          if [[ "$*" == *"/statuses?per_page=100"* ]]; then echo "missing"; return 0; fi
          echo "UNEXPECTED_GH_WRITE:$*" >&2
          return 99
        }
        ssh() {
          if [[ "$*" == *"database.json"* ]]; then echo "spent"; return 0; fi
          if [[ "$*" == *"schema.dump && test -f"* ]]; then return 1; fi
          echo "UNEXPECTED_SSH:$*" >&2
          return 99
        }
        ${fbCertStep.run}
        `,
        baseEnv
      );
      expect(resMissingArt.status, resMissingArt.stderr).toBe(0);
      expect(resMissingArt.stdout).toContain('schema.dump or seed/manifest.json is missing');
      expect(resMissingArt.output).toContain('skipped=1');
      expect(resMissingArt.output).toContain('wrote_pending=0');
      expect(resMissingArt.stderr).not.toContain('UNEXPECTED_GH_WRITE');
      expect(resMissingArt.stderr).not.toContain('UNEXPECTED_SSH');

      // Case A: spent DB copy and 2-arg restore-snapshot fails -> skipped=1, wrote_pending=0, ZERO status POSTs.
      const resSkip = runBash(
        `
        gh() {
          if [[ "$*" == *"/statuses?per_page=100"* ]]; then echo "missing"; return 0; fi
          echo "UNEXPECTED_GH_WRITE:$*" >&2
          return 99
        }
        ssh() {
          if [[ "$*" == *"database.json"* ]]; then echo "spent"; return 0; fi
          if [[ "$*" == *"schema.dump && test -f"* ]]; then echo "preflight_checked" >> "$RUNNER_TEMP/ssh_calls"; return 0; fi
          if [[ "$*" == *"restore-snapshot /var/lib/club-arena-standby/schema.dump /var/lib/club-arena-standby/seed"* ]]; then
            echo "restore_2arg_attempted" >> "$RUNNER_TEMP/ssh_calls"
            return 1
          fi
          echo "UNEXPECTED_SSH:$*" >&2
          return 99
        }
        ${fbCertStep.run}
        cat "$RUNNER_TEMP/ssh_calls"
        `,
        baseEnv
      );
      expect(resSkip.status, resSkip.stderr).toBe(0);
      expect(resSkip.stdout).toContain('resetting via standby-engine restore-snapshot');
      expect(resSkip.stdout).toContain('Could not reset spent Backup DB copy');
      expect(resSkip.output).toContain('skipped=1');
      expect(resSkip.output).toContain('wrote_pending=0');
      expect(resSkip.stderr).not.toContain('UNEXPECTED_GH_WRITE');
      expect(resSkip.stderr).not.toContain('UNEXPECTED_SSH');

      // Case A2: 2-arg restore-snapshot exits 0 but re-read database.json is still spent -> skipped=1, wrote_pending=0, NEVER writes pending or runs certify.
      const resStillSpent = runBash(
        `
        gh() {
          if [[ "$*" == *"/statuses?per_page=100"* ]]; then echo "missing"; return 0; fi
          echo "UNEXPECTED_GH_WRITE:$*" >&2
          return 99
        }
        ssh() {
          if [[ "$*" == *"database.json"* ]]; then echo "spent"; return 0; fi
          if [[ "$*" == *"schema.dump && test -f"* ]]; then return 0; fi
          if [[ "$*" == *"restore-snapshot /var/lib/club-arena-standby/schema.dump /var/lib/club-arena-standby/seed"* ]]; then return 0; fi
          echo "UNEXPECTED_SSH:$*" >&2
          return 99
        }
        ${fbCertStep.run}
        `,
        baseEnv
      );
      expect(resStillSpent.status, resStillSpent.stderr).toBe(0);
      expect(resStillSpent.stdout).toContain('is not valid after restore-snapshot (spent)');
      expect(resStillSpent.output).toContain('skipped=1');
      expect(resStillSpent.output).toContain('wrote_pending=0');
      expect(resStillSpent.stderr).not.toContain('UNEXPECTED_GH_WRITE');
      expect(resStillSpent.stderr).not.toContain('UNEXPECTED_SSH');

      // Case A3: 2-arg restore-snapshot succeeds AND re-read database.json returns valid -> writes pending and invokes certify $FALLBACK_SHA.
      const resValid = runBash(
        `
        trap 'cat "$RUNNER_TEMP/calls" 2>/dev/null || true' EXIT
        echo 0 > "$RUNNER_TEMP/db_reads"
        gh() {
          if [[ "$*" == *"/statuses?per_page=100"* ]]; then echo "missing"; return 0; fi
          echo "GH:$*" >> "$RUNNER_TEMP/calls"
          return 0
        }
        curl() { echo '{"releaseSha":"${'9'.repeat(40)}"}'; }
        scp() { return 0; }
        ssh() {
          if [[ "$*" == *"database.json"* ]]; then
            n=$(cat "$RUNNER_TEMP/db_reads"); n=$((n + 1)); echo "$n" > "$RUNNER_TEMP/db_reads"
            if [ "$n" -eq 1 ]; then echo "spent"; else echo "valid"; fi
            return 0
          fi
          if [[ "$*" == *"schema.dump && test -f"* ]]; then echo "SSH_PREFLIGHT" >> "$RUNNER_TEMP/calls"; return 0; fi
          if [[ "$*" == *"restore-snapshot /var/lib/club-arena-standby/schema.dump /var/lib/club-arena-standby/seed"* ]]; then
            echo "SSH_RESTORE_2ARG" >> "$RUNNER_TEMP/calls"
            return 0
          fi
          if [[ "$*" == *"standby-engine certify ${fallback}"* ]]; then
            echo "SSH_CERTIFY" >> "$RUNNER_TEMP/calls"
            echo '{"schema": "club-arena-standby-certificate/v1", "ok": false, "reasons": ["test"]}'
            return 1
          fi
          echo "UNEXPECTED_SSH:$*" >&2
          return 99
        }
        ${fbCertStep.run}
        `,
        baseEnv
      );
      expect(resValid.status, resValid.stderr).toBe(0);
      expect(resValid.output).toContain('wrote_pending=1');
      expect(resValid.output).not.toContain('skipped=1');
      expect(resValid.stdout).toContain('SSH_PREFLIGHT');
      expect(resValid.stdout).toContain('SSH_RESTORE_2ARG');
      expect(resValid.stdout).toContain('SSH_CERTIFY');
      expect(resValid.stderr).not.toContain('UNEXPECTED_SSH');

      // Case B: fallback_verdict writes state=error (retryable) rather than failure when no valid certificate JSON exists.
      const resErr = runBash(
        `
        gh() {
          if [[ "$*" == *"/statuses?per_page=100"* ]]; then echo "pending"; return 0; fi
          echo "POST:$*" >> "$RUNNER_TEMP/calls"
          return 0
        }
        ${fbVerdictStep.run}
        cat "$RUNNER_TEMP/calls"
        `,
        {
          GH_TOKEN: 'tok',
          FALLBACK_SHA: fallback,
          PRIMARY_SHA: primary,
          RC: '1',
          INSTALLED: '',
          UPLOAD_OUTCOME: 'skipped',
          WROTE_PENDING: '1',
          SKIPPED: '',
          STATUS_CONTEXT: 'backup-engine/certified',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_RUN_ID: '780',
        }
      );
      expect(resErr.status, resErr.stderr).toBe(0);
      expect(resErr.stdout).toContain('state=error');
      expect(resErr.stdout).not.toContain('state=failure');
      expect(resErr.output).toContain('state=error');
      expect(resErr.output).toContain('terminal_written=1');

      // Case C: fallback_verdict writes nothing when SKIPPED=1.
      const resSkippedVerdict = runBash(
        `
        gh() { echo "UNEXPECTED_WRITE:$*" >&2; return 99; }
        ${fbVerdictStep.run}
        `,
        {
          GH_TOKEN: 'tok',
          FALLBACK_SHA: fallback,
          PRIMARY_SHA: primary,
          RC: '',
          INSTALLED: '',
          UPLOAD_OUTCOME: 'skipped',
          WROTE_PENDING: '0',
          SKIPPED: '1',
          STATUS_CONTEXT: 'backup-engine/certified',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_RUN_ID: '781',
        }
      );
      expect(resSkippedVerdict.status, resSkippedVerdict.stderr).toBe(0);
      expect(resSkippedVerdict.stderr).not.toContain('UNEXPECTED_WRITE');
    });

    it('walks down to the newest unblocked ancestor ahead of servingSha and skips already-certified commits', () => {
      const primary = '1'.repeat(40);
      const cleanAnc = '3'.repeat(40);
      const control = '5'.repeat(40);

      const res = runBash(
        `
        python3() {
          case "$*" in
            *step-down-past-held-migration.py*)
              printf 'fallback=%s\n' "${cleanAnc}"
              return 0
              ;;
            *engine-release-activation-floor.py*)
              echo '{"compatible":true}'
              return 0
              ;;
            *) command python3 "$@" ;;
          esac
        }
        git() {
          case "$*" in
            *merge-base\\ --is-ancestor*) return 0 ;;
            *) return 0 ;;
          esac
        }
        gh() {
          case "$*" in
            *${cleanAnc}/statuses*) echo "missing" ;;
            *) echo "missing" ;;
          esac
        }
        ${fallbackPlanStep.run}
        `,
        {
          GH_TOKEN: 'tok',
          PRIMARY_SHA: primary,
          CONTROL_SHA: control,
          GITHUB_SHA: control,
          STATUS_CONTEXT: 'backup-engine/certified',
          GITHUB_REPOSITORY: 'o/r',
        }
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.output).toContain(`sha=${cleanAnc}`);
    });

    it('does not re-certify when the newest unblocked ancestor already holds state=success', () => {
      const primary = '1'.repeat(40);
      const alreadyCertified = '2'.repeat(40);
      const control = '5'.repeat(40);

      const res = runBash(
        `
        python3() {
          case "$*" in
            *step-down-past-held-migration.py*)
              printf 'fallback=%s\n' "${alreadyCertified}"
              return 0
              ;;
            *) command python3 "$@" ;;
          esac
        }
        gh() {
          case "$*" in
            *${alreadyCertified}/statuses*) echo "success" ;;
            *) echo "missing" ;;
          esac
        }
        ${fallbackPlanStep.run}
        `,
        {
          GH_TOKEN: 'tok',
          PRIMARY_SHA: primary,
          CONTROL_SHA: control,
          GITHUB_SHA: control,
          STATUS_CONTEXT: 'backup-engine/certified',
          GITHUB_REPOSITORY: 'o/r',
        }
      );
      expect(res.status, res.stderr).toBe(0);
      expect(res.output).toBe('');
      expect(res.stdout).toContain('already carries backup-engine/certified = success');
    });

    it('enforce_verdict concludes 0 when fallback succeeds and 1 when neither primary nor fallback certifies', () => {
      const okPrimary = runBash(enforceStep.run, {
        PRIMARY_STATE: 'success',
        FALLBACK_STATE: '',
        YIELDED: '',
      });
      expect(okPrimary.status).toBe(0);

      const okFallback = runBash(enforceStep.run, {
        PRIMARY_STATE: 'failure',
        FALLBACK_STATE: 'success',
        YIELDED: '',
      });
      expect(okFallback.status).toBe(0);

      const failBoth = runBash(enforceStep.run, {
        PRIMARY_STATE: 'failure',
        FALLBACK_STATE: 'failure',
        YIELDED: '',
      });
      expect(failBoth.status).toBe(1);

      const failNoFallback = runBash(enforceStep.run, {
        PRIMARY_STATE: 'failure',
        FALLBACK_STATE: '',
        YIELDED: '',
      });
      expect(failNoFallback.status).toBe(1);
    });
  });

  describe('5. T-82m / T-45m bounded active self-healing in stage-engine-release.yml', () => {
    const evalJob = stage.jobs['readiness-rescue-evaluate'];
    const dispatchJob = stage.jobs['readiness-rescue-dispatch'];
    const evalStep = evalJob.steps.find((s: { id?: string }) => s.id === 'evaluate');

    it('splits read-only evaluation (no secrets, persist-credentials: true, standby-owners.sql) from tiny github-app-main dispatch job', () => {
      expect(stage.jobs['readiness-rescue-backup']).toBeUndefined();
      expect(evalJob).toBeDefined();
      expect(evalJob.environment).toBeUndefined();
      expect(evalJob['continue-on-error']).toBe(true);
      expect(evalJob.permissions).toEqual({
        actions: 'read',
        contents: 'read',
        statuses: 'read',
      });
      const checkout = evalJob.steps.find((s: { uses?: string }) =>
        String(s.uses ?? '').startsWith('actions/checkout@')
      );
      expect(checkout.with['persist-credentials']).toBe(true);
      expect(String(checkout.with['sparse-checkout'])).toContain(
        '/server/standby/standby-owners.sql'
      );

      expect(dispatchJob).toBeDefined();
      expect(dispatchJob.needs).toEqual(['readiness-rescue-evaluate']);
      expect(String(dispatchJob.if)).toContain(
        "needs.readiness-rescue-evaluate.outputs.rescue == 'true'"
      );
      expect(dispatchJob.environment).toBe('github-app-main');
      expect(dispatchJob['timeout-minutes']).toBeLessThanOrEqual(10);
      expect(dispatchJob['continue-on-error']).toBe(true);
      expect(dispatchJob.permissions).toEqual({
        actions: 'write',
      });
      const mint = dispatchJob.steps.find((s: { id?: string }) => s.id === 'app-token');
      expect(mint.uses).toBe('actions/create-github-app-token@v3');
      expect(mint['continue-on-error']).toBe(true);
      expect(mint.with['permission-actions']).toBe('write');
      const send = dispatchJob.steps.find((s: { run?: string }) =>
        String(s.run ?? '').includes('backup-engine.yml/dispatches')
      );
      expect(send).toBeDefined();
      expect(String(send.run)).toContain('ESTATE APP DISPATCH FAILED, JOB TOKEN FALLBACK');
      expect(String(send.run)).toContain('NO ESTATE APP TOKEN, JOB TOKEN FALLBACK');
    });

    it('law: no release-control workflow combines persist-credentials: false with git fetch or blob:none + three-hourly-readiness.py, and every readiness job checks out standby-owners.sql', () => {
      const releaseWorkflows = [
        ['backup-engine.yml', backup],
        ['stage-engine-release.yml', stage],
        ['apply-merged-migration.yml', applyMigration],
        ['auto-deploy-hetzner.yml', deploy],
      ] as const;

      for (const [file, wf] of releaseWorkflows) {
        for (const [jobName, job] of Object.entries(
          (wf.jobs ?? {}) as Record<
            string,
            { steps?: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }> }
          >
        )) {
          const steps = job.steps ?? [];
          const checkouts = steps.filter((s) =>
            String(s.uses ?? '').startsWith('actions/checkout@')
          );
          const allRuns = steps.map((s) => String(s.run ?? '')).join('\n');
          const hasPersistFalse = checkouts.some((c) => c.with?.['persist-credentials'] === false);
          const hasBlobNone = checkouts.some((c) => c.with?.filter === 'blob:none');
          const runsGitFetch = /\bgit\s+fetch\b/.test(allRuns);
          const runsReadiness = allRuns.includes('three-hourly-readiness.py');

          if (runsGitFetch) {
            expect(
              hasPersistFalse,
              `${file}:${jobName} runs git fetch on a private repo with persist-credentials: false`
            ).toBe(false);
          }
          if (runsReadiness) {
            expect(
              hasPersistFalse && hasBlobNone,
              `${file}:${jobName} combines filter: blob:none + persist-credentials: false with three-hourly-readiness.py`
            ).toBe(false);
            const sparseList = checkouts
              .map((c) => String(c.with?.['sparse-checkout'] ?? ''))
              .join('\n');
            if (sparseList.trim().length > 0) {
              expect(
                sparseList.includes('server/standby/standby-owners.sql') ||
                  /(?:^|\n)\s*\/?server\/standby\s*(?:\n|$)/.test(sparseList),
                `${file}:${jobName} runs three-hourly-readiness.py without checking out server/standby/standby-owners.sql`
              ).toBe(true);
            }
          }
        }
      }

      // Specifically verify apply-merged-migration.yml prepare-backup-wakeup uses persist-credentials: true.
      const wakeupCheckout = applyMigration.jobs['prepare-backup-wakeup'].steps.find(
        (s: { uses?: string }) => String(s.uses ?? '').startsWith('actions/checkout@')
      );
      expect(wakeupCheckout.with['persist-credentials']).toBe(true);
    });

    it('dispatches ONE bounded rescue only when AT RISK with zero candidate, 0 active Backup runs, >= 40m left, and 0 prior rescue for that cycle', async () => {
      const nowEpoch = Math.floor(Date.now() / 1000);
      const cutoffPlenty = nowEpoch + 3600; // 60m remaining (>= 40m)
      const cutoffTooLate = nowEpoch + 1200; // 20m remaining (< 40m)
      const cycle = '2026-12-05T19';

      const server = createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: 7001, head_sha: 'f'.repeat(40) }));
      });
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
      const { port } = server.address() as { port: number };
      const apiUrl = `http://127.0.0.1:${port}`;
      try {
        const makeRunner = async (opts: {
          cutoff: number;
          readiness: string;
          activeBackup: number;
          priorRescue: boolean;
        }) => {
          const binDir = mkdtempSync(join(tmpdir(), 'wave-j-rescue-bin-'));
          try {
            const fakeGh = join(binDir, 'gh');
            writeFileSync(
              fakeGh,
              `#!/usr/bin/env bash
case "$*" in
  *runs/7001/jobs*)
    echo '{"jobs":[{"name":"Prove Whether The Server Tree Changed","status":"in_progress","conclusion":null,"steps":[{"name":"Wait once for the reserved cutoff and bind protected source","status":"in_progress","conclusion":null}]}]}'
    ;;
  *workflows/backup-engine.yml/runs?branch=main*)
    echo "${opts.activeBackup}"
    ;;
  *workflows/backup-engine.yml/runs?event=workflow_dispatch*)
    if [ "${opts.priorRescue ? '1' : '0'}" = "1" ]; then
      echo '{"workflow_runs":[{"id":88,"display_title":"Backup wakeup readiness-rescue:${cycle} deadbeef"}]}'
    else
      echo '{"workflow_runs":[]}'
    fi
    ;;
  *) echo '{}' ;;
esac
`
            );
            chmodSync(fakeGh, 0o755);
            return await runBashAsync(
              `
          sleep() { return 0; }
          timeout() { shift; "$@"; }
          git() { return 0; }
          python3() {
            case "$*" in
              *three-hourly-readiness.py*)
                if [ "${opts.readiness}" = "AT_RISK" ]; then
                  echo '{"schedule":{"preparationCutoffEpoch":${opts.cutoff}},"verdict":"AT_RISK","selectableSha":"","git":{"totalCommitsSinceServing":2}}'
                else
                  echo '{"schedule":{"preparationCutoffEpoch":${opts.cutoff}},"verdict":"READY","selectableSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","git":{"totalCommitsSinceServing":2}}'
                fi
                ;;
              *cycle_identity*)
                echo "${cycle}"
                ;;
              *) command python3 "$@" ;;
            esac
          }
          ${evalStep.run}
          `,
              {
                GH_TOKEN: 'tok',
                REPO: 'o/r',
                GITHUB_API_URL: apiUrl,
                GITHUB_REPOSITORY: 'o/r',
                GITHUB_WORKFLOW_REF:
                  'o/r/.github/workflows/stage-engine-release.yml@refs/heads/main',
                GITHUB_EVENT_NAME: 'push',
                GITHUB_SHA: 'f'.repeat(40),
                THIS_RUN_ID: '7001',
                GITHUB_RUN_ID: '7001',
                GITHUB_RUN_ATTEMPT: '1',
                PATH: `${binDir}:${process.env.PATH ?? ''}`,
              },
              ROOT
            );
          } finally {
            rmSync(binDir, { recursive: true, force: true });
          }
        };

        // AT RISK + 60m left + 0 active + 0 prior rescue -> rescue=true
        const fire = await makeRunner({
          cutoff: cutoffPlenty,
          readiness: 'AT_RISK',
          activeBackup: 0,
          priorRescue: false,
        });
        expect(fire.status, fire.stderr).toBe(0);
        expect(fire.output).toContain('rescue=true');
        expect(fire.output).toContain(`wakeup_reason=readiness-rescue:${cycle}`);
        expect(fire.output).toMatch(/nonce=[0-9a-f]{32}/);

        // READY -> rescue=false
        const ready = await makeRunner({
          cutoff: cutoffPlenty,
          readiness: 'READY',
          activeBackup: 0,
          priorRescue: false,
        });
        expect(ready.status, ready.stderr).toBe(0);
        expect(ready.output).toContain('rescue=false');

        // Active Backup already running -> rescue=false
        const active = await makeRunner({
          cutoff: cutoffPlenty,
          readiness: 'AT_RISK',
          activeBackup: 1,
          priorRescue: false,
        });
        expect(active.status, active.stderr).toBe(0);
        expect(active.output).toContain('rescue=false');

        // Prior rescue already dispatched for this cycle -> deduplicated (rescue=false)
        const dedup = await makeRunner({
          cutoff: cutoffPlenty,
          readiness: 'AT_RISK',
          activeBackup: 0,
          priorRescue: true,
        });
        expect(dedup.status, dedup.stderr).toBe(0);
        expect(dedup.output).toContain('rescue=false');

        // Less than 40m before cutoff -> rescue=false
        const tooLate = await makeRunner({
          cutoff: cutoffTooLate,
          readiness: 'AT_RISK',
          activeBackup: 0,
          priorRescue: false,
        });
        expect(tooLate.status, tooLate.stderr).toBe(0);
        expect(tooLate.output).toContain('rescue=false');
      } finally {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      }
    });
  });

  describe('6. Atomic spectator not-observed trap in auto-deploy-hetzner.yml', () => {
    const spectatorJob = deploy.jobs['cutover-spectator'];
    const trapStep = spectatorJob.steps.find((s: { id?: string }) => s.id === 'not_observed_trap');
    const runId = '46915578056-1';
    const targetSha = 'a'.repeat(40);
    const receipt = JSON.stringify({
      runId,
      result: 'sealed',
      sha: targetSha,
      instanceId: '1-abcd1234',
      completionRuntime: { instanceId: '1-abcd1234' },
      startedAt: '2026-12-05T10:00:15Z',
    });

    it('wires not_observed_trap as if: always() and exposes it in job outputs.not_observed', () => {
      expect(trapStep).toBeDefined();
      expect(trapStep.if).toBe('always()');
      expect(spectatorJob.outputs.not_observed).toContain(
        'steps.not_observed_trap.outputs.not_observed'
      );
    });

    it('writes a valid atomic not-observed-interrupted record via correlate-cutover-spectator --write-interrupted-fallback (exit 3) when cancelled with neither file', () => {
      withTmpDir('wave-j-spectator-cancel-', (dir) => {
        execFileSync('mkdir', ['-p', join(dir, 'scripts/ci')]);
        execFileSync('cp', [
          join(ROOT, 'scripts/ci/correlate-cutover-spectator.mjs'),
          join(ROOT, 'scripts/ci/cutover-spectator-admission.mjs'),
          join(dir, 'scripts/ci/'),
        ]);
        const res = runBash(
          trapStep.run,
          {
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            CUTOVER_SPECTATOR_TARGET: targetSha,
            PREDECESSOR_NOT_OBSERVED: '',
            RETIRED_NOT_OBSERVED: '',
            PREDECESSOR_OUTCOME: 'success',
            NPM_CI_OUTCOME: 'success',
            PLAYWRIGHT_DEPS_OUTCOME: 'success',
            ACCOUNT_OUTCOME: 'success',
            PREPARE_OUTCOME: 'success',
            OBSERVE_OUTCOME: 'cancelled',
            RETIRED_OUTCOME: 'success',
            JOB_STATUS: 'cancelled',
          },
          dir
        );
        expect(res.status, res.stderr).toBe(0);
        const file = join(dir, 'cutover-spectator-not-observed.json');
        expect(existsSync(file)).toBe(true);
        const raw = readFileSync(file, 'utf8').trim();
        const parsed = JSON.parse(raw);
        expect(parsed).toMatchObject({
          runId,
          outcome: 'not-observed-interrupted',
          target: targetSha,
          reason: 'spectator_cancelled_observe',
        });
        expect(res.output).toContain(`not_observed=${raw}`);

        // Real correlate-cutover-spectator accepts this as named NOT OBSERVED (never sealed, never throw).
        const outcome = spectatorOutcome({
          receipt,
          witness: '',
          notObserved: raw,
          runId,
        });
        expect(outcome.outcome).toBe('not-observed');
        expect(outcome).not.toHaveProperty('sealed');

        const cli = spawnSync('node', [join(ROOT, 'scripts/ci/correlate-cutover-spectator.mjs')], {
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            SEALED_RECEIPT: receipt,
            SPECTATOR: '',
            SPECTATOR_NOT_OBSERVED: raw,
          },
        });
        expect(cli.status).toBe(3);
      });
    });

    it('F12 guard: REFUSES to emit any not-observed record when observe failed AFTER globalSetup completed', () => {
      withTmpDir('wave-j-spectator-f12-', (dir) => {
        writeFileSync(join(dir, 'cutover-spectator-setup-complete.json'), '{"completed":true}');
        const res = runBash(
          trapStep.run,
          {
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            CUTOVER_SPECTATOR_TARGET: targetSha,
            PREDECESSOR_NOT_OBSERVED: '',
            RETIRED_NOT_OBSERVED: '',
            PREDECESSOR_OUTCOME: 'success',
            NPM_CI_OUTCOME: 'success',
            PLAYWRIGHT_DEPS_OUTCOME: 'success',
            ACCOUNT_OUTCOME: 'success',
            PREPARE_OUTCOME: 'success',
            OBSERVE_OUTCOME: 'failure',
            RETIRED_OUTCOME: 'success',
            JOB_STATUS: 'failure',
          },
          dir
        );
        expect(res.status, res.stderr).toBe(0);
        expect(existsSync(join(dir, 'cutover-spectator-not-observed.json'))).toBe(false);
        expect(res.output).toBe('');
        expect(res.stdout).toContain('F12 guard');
      });
    });

    it('never writes a not-observed record when cutover-spectator.json witness exists', () => {
      withTmpDir('wave-j-spectator-witness-', (dir) => {
        writeFileSync(
          join(dir, 'cutover-spectator.json'),
          JSON.stringify({ runId, witness: true })
        );
        const res = runBash(
          trapStep.run,
          {
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            CUTOVER_SPECTATOR_TARGET: targetSha,
            PREDECESSOR_NOT_OBSERVED: '',
            RETIRED_NOT_OBSERVED: '',
            JOB_STATUS: 'success',
          },
          dir
        );
        expect(res.status, res.stderr).toBe(0);
        expect(existsSync(join(dir, 'cutover-spectator-not-observed.json'))).toBe(false);
        expect(res.output).toBe('');
      });
    });

    it('forwards an existing cutover-spectator-not-observed.json to GITHUB_OUTPUT if retired did not emit it', () => {
      withTmpDir('wave-j-spectator-existing-', (dir) => {
        const existing = JSON.stringify({
          runId,
          outcome: 'not-observed-setup',
          target: targetSha,
          reason: 'spectator_boot_http_502',
          httpStatus: 502,
          setupStage: 'login',
          servingSha: null,
          maintenancePhase: 'unknown',
          at: Date.now(),
        });
        writeFileSync(join(dir, 'cutover-spectator-not-observed.json'), existing);
        const res = runBash(
          trapStep.run,
          {
            GITHUB_RUN_ID: '46915578056',
            GITHUB_RUN_ATTEMPT: '1',
            CUTOVER_SPECTATOR_TARGET: targetSha,
            PREDECESSOR_NOT_OBSERVED: '',
            RETIRED_NOT_OBSERVED: '',
            RETIRED_OUTCOME: 'failure',
            JOB_STATUS: 'failure',
          },
          dir
        );
        expect(res.status, res.stderr).toBe(0);
        expect(res.output.trim()).toBe(`not_observed=${existing}`);
      });
    });
  });

  describe('7. Resilient gh_api_retry wrapper (502/503/504 retry, fail-fast on 4xx, honest exit code)', () => {
    const sealRun = String(
      backup.jobs.plan.steps.find((s: { id?: string }) => s.id === 'seal').run
    );
    const fnMatch = sealRun.match(/gh_api_retry\(\) \{[\s\S]*?\n\}/);
    expect(fnMatch).not.toBeNull();
    const ghApiRetryFn = fnMatch![0];

    it('retries transient HTTP 502/503 and succeeds on attempt 3', () => {
      withTmpDir('wave-j-retry-ok-', (dir) => {
        const counter = join(dir, 'count');
        writeFileSync(counter, '0');
        const res = runBash(
          `
          set -euo pipefail
          ${ghApiRetryFn}
          gh() {
            n=$(cat "${counter}")
            n=$((n + 1))
            echo "$n" > "${counter}"
            if [ "$n" -lt 3 ]; then
              echo "gh: HTTP 502 Bad Gateway" >&2
              return 1
            fi
            echo '{"ok":true}'
            return 0
          }
          gh_api_retry "repos/o/r/status"
          `,
          {},
          dir
        );
        expect(res.status, res.stderr).toBe(0);
        expect(res.stdout.trim()).toBe('{"ok":true}');
        expect(readFileSync(counter, 'utf8').trim()).toBe('3');
      });
    });

    it('fails immediately on HTTP 403 without retrying and returns non-zero after 4 permanent 502s', () => {
      withTmpDir('wave-j-retry-fail-', (dir) => {
        const c403 = join(dir, 'c403');
        writeFileSync(c403, '0');
        const res403 = runBash(
          `
          set -euo pipefail
          ${ghApiRetryFn}
          gh() {
            n=$(cat "${c403}")
            n=$((n + 1))
            echo "$n" > "${c403}"
            echo "gh: HTTP 403 Forbidden" >&2
            return 1
          }
          gh_api_retry "repos/o/r/status"
          `,
          {},
          dir
        );
        expect(res403.status).toBe(1);
        expect(readFileSync(c403, 'utf8').trim()).toBe('1');

        const c502 = join(dir, 'c502');
        writeFileSync(c502, '0');
        const res502 = runBash(
          `
          set -euo pipefail
          ${ghApiRetryFn}
          gh() {
            n=$(cat "${c502}")
            n=$((n + 1))
            echo "$n" > "${c502}"
            echo "gh: HTTP 503 Service Unavailable" >&2
            return 1
          }
          gh_api_retry "repos/o/r/status"
          `,
          {},
          dir
        );
        expect(res502.status).toBe(1);
        expect(readFileSync(c502, 'utf8').trim()).toBe('4');
      });
    });

    it('delegates to scripts/release/gh-retry.sh with -- separator and --idempotent on status writes, and checks out gh-retry.sh in sparse-checkouts', () => {
      withTmpDir('wave-j-retry-helper-', (dir) => {
        execFileSync('mkdir', ['-p', join(dir, 'scripts/release')]);
        const helperPath = join(dir, 'scripts/release/gh-retry.sh');
        writeFileSync(helperPath, '#!/usr/bin/env bash\necho "HELPER_USED:$*"\n');
        chmodSync(helperPath, 0o755);
        const resGet = runBash(
          `
          set -euo pipefail
          ${ghApiRetryFn}
          gh_api_retry "repos/o/r/ping"
          `,
          {},
          dir
        );
        expect(resGet.status, resGet.stderr).toBe(0);
        expect(resGet.stdout.trim()).toBe('HELPER_USED:-- gh api repos/o/r/ping');

        const resIdem = runBash(
          `
          set -euo pipefail
          ${ghApiRetryFn}
          gh_api_retry --idempotent "repos/o/r/statuses/abc" -f state=pending
          `,
          {},
          dir
        );
        expect(resIdem.status, resIdem.stderr).toBe(0);
        expect(resIdem.stdout.trim()).toBe(
          'HELPER_USED:--idempotent -- gh api repos/o/r/statuses/abc -f state=pending'
        );
      });

      // Verify sparse-checkouts include scripts/release/gh-retry.sh (or scripts/release).
      const applyText = readFileSync(
        join(ROOT, '.github/workflows/apply-merged-migration.yml'),
        'utf8'
      );
      const backupText = readFileSync(join(ROOT, '.github/workflows/backup-engine.yml'), 'utf8');
      const stageText = readFileSync(
        join(ROOT, '.github/workflows/stage-engine-release.yml'),
        'utf8'
      );
      expect(applyText).toContain('scripts/release/gh-retry.sh');
      expect(backupText).toContain('scripts/release/gh-retry.sh');
      expect(stageText).toContain('/scripts/release/gh-retry.sh');
      // Verify commit-status writes in backup-engine.yml pass --idempotent.
      expect(backupText).toContain('gh_api_retry --idempotent "repos/$GITHUB_REPOSITORY/statuses/');
    });
  });

  describe('8. Wave J #12740 helper wiring into live workflows', () => {
    it('wires scripts/release/next-candidate-after-cycle.py detail into stage-engine-release.yml selection summary', () => {
      const summaryStep = stage.jobs.selection.steps.find(
        (s: { id?: string }) => s.id === 'readiness_summary'
      );
      expect(summaryStep).toBeDefined();
      expect(String(summaryStep.run)).toContain(
        'scripts/release/next-candidate-after-cycle.py detail --selection daily-selection.json'
      );
    });

    it('wires scripts/ci/backup-candidate-priority.py --check-stale-pending into backup-engine.yml refresh job', () => {
      const refreshCheckout = backup.jobs.refresh.steps.find((s: { uses?: string }) =>
        String(s.uses ?? '').startsWith('actions/checkout@')
      );
      expect(String(refreshCheckout.with['sparse-checkout'])).toContain(
        'scripts/ci/backup-candidate-priority.py'
      );
      const staleStep = backup.jobs.refresh.steps.find(
        (s: { id?: string }) => s.id === 'check_stale_pending'
      );
      expect(staleStep).toBeDefined();
      expect(String(staleStep.run)).toContain(
        'scripts/ci/backup-candidate-priority.py --check-stale-pending'
      );
    });
  });
});
