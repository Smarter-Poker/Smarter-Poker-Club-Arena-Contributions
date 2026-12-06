/**
 * A MIGRATION-WINDOW RELEASE VERIFIES ACCESS BEFORE THE WINDOW OPENS AND
 * RECORDS ITS STEPS ACTIONABLY (2026-12-05).
 *
 * Reproduces the December 4 7:10 p.m. Chicago missed-window failure (PR #12683,
 * head 72870eaf, 77 passing checks, 16 skipped, only Migration merge window
 * red before 19:10 CST) where a release session lacked merge/auto-merge write
 * permission and ended marked "requires user action" with no merge receipt and
 * no named failed step.
 *
 * Enforces:
 *   1. Session merge/auto-merge access is checked before the window opens,
 *      stripping shadowed shell GH_TOKEN/GITHUB_TOKEN without printing secrets.
 *   2. Existing checks on the unchanged PR head SHA are reused, and GitHub
 *      auto-merge is armed ahead of the window (`--auto --squash --match-head-commit`).
 *   3. An open window with green gates merges immediately (`--squash --match-head-commit`).
 *   4. Every blocked or permission-denied step emits a concrete `failedStep`,
 *      remaining window deadline, and exact command while time remains - never
 *      an unattributed "requires user action".
 *   5. The durable receipt records PR head, gate verdict, merge result,
 *      installer result, and first healthy probe (`not_run` is never `passed`),
 *      with zero timers, cron jobs, or background polling loops.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeWindowStatus,
  evaluateGateVerdict,
  executeWindowRelease,
  paginateCurlApi,
  sanitizedGhEnv,
  splitCurlHeaderAndBody,
  summarizeInstallerRuns,
} from '../scripts/ci/arm-migration-merge-window.mjs';
import { MERGE_WINDOW_CONTEXT } from '../scripts/ci/migration-merge-window.mjs';

const ROOT = resolve(__dirname, '..');
const SCRIPT_PATH = resolve(ROOT, 'scripts/ci/arm-migration-merge-window.mjs');
const REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
const HEAD_SHA = '72870eaf11112222333344445555666677778888';
const MIG_PATH = 'supabase/migrations/20261204172049_external_watcher_connect_budget.sql';

function makeCheckRuns(
  passedCount = 77,
  skippedCount = 16,
  extra: Array<Record<string, unknown>> = []
) {
  const runs: Array<Record<string, unknown>> = [];
  for (let i = 1; i <= passedCount; i += 1) {
    runs.push({ id: i, name: `check-pass-${i}`, status: 'completed', conclusion: 'success' });
  }
  for (let i = 1; i <= skippedCount; i += 1) {
    runs.push({
      id: 1000 + i,
      name: `check-skip-${i}`,
      status: 'completed',
      conclusion: 'skipped',
    });
  }
  runs.push(...extra);
  return runs;
}

function makeFakeRunner({
  viewerLogin = 'Smarter-Poker',
  viewerPermission = 'WRITE',
  allowAutoMerge = true,
  merged = false,
  mergedAt = null as string | null,
  mergeCommitSha = null as string | null,
  autoMergeEnabledAt = null as string | null,
  windowState = 'FAILURE',
  windowDescription = 'Migrations merge 10-27 min after a cycle; next 7:10 PM CST',
  checkRuns = makeCheckRuns(),
  dispatchRuns = [] as Array<Record<string, unknown>>,
  applyRuns = [] as Array<Record<string, unknown>>,
  shadowedEnvTokenCleared = true,
  failMergeCommandWith = null as string | null,
} = {}) {
  const calls: string[][] = [];
  let state = {
    merged,
    mergedAt,
    mergeCommitSha,
    autoMergeEnabledAt,
  };

  return {
    calls,
    shadowedEnvTokenCleared,
    gh(args: string[]) {
      calls.push(args);
      if (args[0] === 'api' && args[1] === 'graphql') {
        return JSON.stringify({
          data: {
            viewer: { login: viewerLogin },
            repository: {
              allowAutoMerge,
              viewerPermission,
              pullRequest: {
                number: 12683,
                title: 'fix(watch): keep full connection budget in external engine watcher',
                state: state.merged ? 'MERGED' : 'OPEN',
                merged: state.merged,
                mergedAt: state.mergedAt,
                mergeCommit: state.mergeCommitSha ? { oid: state.mergeCommitSha } : null,
                isDraft: false,
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'BLOCKED',
                headRefOid: HEAD_SHA,
                baseRefName: 'main',
                body: 'Lane: alarms-and-watches',
                viewerCanMergeAsAdmin: viewerPermission === 'ADMIN',
                viewerCanEnableAutoMerge: allowAutoMerge && viewerPermission !== 'READ',
                viewerCanUpdate: viewerPermission !== 'READ',
                autoMergeRequest: state.autoMergeEnabledAt
                  ? { enabledAt: state.autoMergeEnabledAt, mergeMethod: 'SQUASH' }
                  : null,
                labels: { nodes: [] },
                files: { nodes: [{ path: MIG_PATH, changeType: 'ADDED' }] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        status: {
                          contexts: [
                            {
                              context: MERGE_WINDOW_CONTEXT,
                              state: windowState,
                              description: windowDescription,
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      if (args[0] === 'api' && args.some((a) => a.includes('/check-runs'))) {
        return JSON.stringify([{ check_runs: checkRuns }]);
      }
      if (args[0] === 'api' && args.some((a) => a.includes(`/contents/${MIG_PATH}`))) {
        return 'BEGIN;\nSELECT 1;\nCOMMIT;\n';
      }
      if (
        args[0] === 'api' &&
        args.some((a) => a.includes('dispatch-merged-migrations.yml/runs'))
      ) {
        return JSON.stringify({ workflow_runs: dispatchRuns });
      }
      if (args[0] === 'api' && args.some((a) => a.includes('apply-merged-migration.yml/runs'))) {
        return JSON.stringify({ workflow_runs: applyRuns });
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        if (failMergeCommandWith) {
          const err = new Error(failMergeCommandWith);
          throw err;
        }
        if (args.includes('--auto')) {
          state = { ...state, autoMergeEnabledAt: '2026-12-05T00:50:05Z' };
        } else {
          state = {
            ...state,
            merged: true,
            mergedAt: '2026-12-05T01:10:15Z',
            mergeCommitSha: '9999888877776666555544443333222211110000',
          };
        }
        return '';
      }
      throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
    },
  };
}

describe('LAW: a migration-window release verifies access before the window opens and records its steps', () => {
  it('strips shadowed shell GH_TOKEN and GITHUB_TOKEN without exposing secret values', () => {
    const { env, shadowedEnvTokenCleared } = sanitizedGhEnv({
      PATH: '/usr/bin',
      GH_TOKEN: 'ghp_shadowed_fine_grained',
      GITHUB_TOKEN: 'ghs_shadowed_integration',
    });
    expect(shadowedEnvTokenCleared).toBe(true);
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
  });

  it('arms native squash auto-merge before the window opens while reusing existing checks on the unchanged head SHA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arm-win-'));
    try {
      const receiptFile = join(dir, 'receipt.json');
      // 6:50 PM CST = 00:50Z, 20 minutes before the 7:10 PM CST window opens.
      const nowMs = Date.parse('2026-12-05T00:50:00Z');
      const runner = makeFakeRunner();
      const receipt = executeWindowRelease({
        mode: 'arm',
        repo: REPO,
        prNumber: 12683,
        runner,
        nowMs,
        cadence: 'three-hourly',
        receiptPath: receiptFile,
      });

      expect(receipt.pr.headSha).toBe(HEAD_SHA);
      expect(receipt.pr.reusedChecksOnHead).toBe(true);
      expect(receipt.access.verifiedBeforeWindow).toBe(true);
      expect(receipt.access.shadowedEnvTokenCleared).toBe(true);
      expect(receipt.window.openNow).toBe(false);
      expect(receipt.window.minutesUntilOpen).toBe(20);
      expect(receipt.gateVerdict.state).toBe('ready_for_window');
      expect(receipt.gateVerdict.passedCount).toBe(77);
      expect(receipt.gateVerdict.skippedCount).toBe(16);
      expect(receipt.mergeResult.status).toBe('auto_merge_armed');
      expect(receipt.mergeResult.autoMergeEnabledAt).toBe('2026-12-05T00:50:05Z');
      expect(receipt.requiredAction.needed).toBe(false);
      expect(receipt.firstHealthyProbe.status).toBe('not_run');

      const mergeCall = runner.calls.find((c) => c[0] === 'pr' && c[1] === 'merge');
      expect(mergeCall).toEqual([
        'pr',
        'merge',
        '12683',
        '--repo',
        REPO,
        '--auto',
        '--squash',
        '--match-head-commit',
        HEAD_SHA,
      ]);

      const persisted = JSON.parse(readFileSync(receiptFile, 'utf8'));
      expect(persisted.mergeResult.status).toBe('auto_merge_armed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('surfaces the exact failed step, deadline and command before the window closes when merge access is missing', () => {
    // 7:11 PM CST = 01:11Z, inside the 7:10-7:27 PM CST window (16 minutes left).
    const nowMs = Date.parse('2026-12-05T01:11:00Z');
    const runner = makeFakeRunner({
      viewerLogin: 'cloud-readonly-bot',
      viewerPermission: 'READ',
      windowState: 'SUCCESS',
      windowDescription: 'Install window open: merge before 7:27 PM CST',
    });

    const receipt = executeWindowRelease({
      mode: 'arm',
      repo: REPO,
      prNumber: 12683,
      runner,
      nowMs,
      cadence: 'three-hourly',
    });

    expect(receipt.window.openNow).toBe(true);
    expect(receipt.window.minutesUntilClose).toBe(16);
    expect(receipt.mergeResult.status).toBe('requires_action');
    expect(receipt.requiredAction.needed).toBe(true);
    expect(receipt.requiredAction.failedStep).toBe('merge_access');
    expect(receipt.requiredAction.deadlineChicago).toBe('7:27 PM CST');
    expect(receipt.requiredAction.reusesExistingChecksOnHead).toBe(HEAD_SHA);
    expect(receipt.requiredAction.exactCommand).toBe(
      `env -u GH_TOKEN -u GITHUB_TOKEN gh pr merge 12683 --repo ${REPO} --squash --match-head-commit ${HEAD_SHA}`
    );
  });

  it('merges immediately when the window is open and all gates are green, then records installer and probe outcomes honestly', () => {
    const nowMs = Date.parse('2026-12-05T01:12:00Z');
    const runner = makeFakeRunner({
      windowState: 'SUCCESS',
      windowDescription: 'Install window open: merge before 7:27 PM CST',
    });
    const mergedReceipt = executeWindowRelease({
      mode: 'arm',
      repo: REPO,
      prNumber: 12683,
      runner,
      nowMs,
      cadence: 'three-hourly',
    });
    expect(mergedReceipt.mergeResult.status).toBe('merged');
    expect(mergedReceipt.mergeResult.mergeCommitSha).toBe(
      '9999888877776666555544443333222211110000'
    );

    // Verify after installer completion and first healthy probe.
    const verifyRunner = makeFakeRunner({
      merged: true,
      mergedAt: '2026-12-05T01:10:15Z',
      mergeCommitSha: '9999888877776666555544443333222211110000',
      dispatchRuns: [
        {
          id: 50001,
          head_sha: '9999888877776666555544443333222211110000',
          status: 'completed',
          conclusion: 'success',
        },
      ],
      applyRuns: [
        {
          id: 50002,
          display_title: `Apply Merged Migration ${MIG_PATH.replace('supabase/migrations/', '')}`,
          status: 'completed',
          conclusion: 'success',
          html_url:
            'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/50002',
        },
      ],
    });
    const verifiedReceipt = executeWindowRelease({
      mode: 'verify',
      repo: REPO,
      prNumber: 12683,
      runner: verifyRunner,
      nowMs: Date.parse('2026-12-05T01:14:00Z'),
      cadence: 'three-hourly',
      probeObservation: {
        passed: true,
        source: 'fn_ca_engine_crash_watch_step',
        observedAt: '2026-12-05T01:13:45Z',
        detail: 'elapsed_ms=214 status=200',
      },
    });
    expect(verifiedReceipt.installerResult.status).toBe('installed');
    expect(verifiedReceipt.installerResult.dispatchRunId).toBe(50001);
    expect(verifiedReceipt.installerResult.installedMigrations).toEqual([
      '20261204172049_external_watcher_connect_budget.sql',
    ]);
    expect(verifiedReceipt.firstHealthyProbe.status).toBe('passed');
    expect(verifiedReceipt.requiredAction.needed).toBe(false);
  });

  it('names apply_merged_migration when the installer fails and never adds timers or polling loops', () => {
    const failedInstaller = summarizeInstallerRuns({
      merged: true,
      mergeCommitSha: 'abcd',
      ordinaryMigrationPaths: [MIG_PATH],
      dispatchRuns: [{ id: 1, head_sha: 'abcd', status: 'completed', conclusion: 'success' }],
      applyRuns: [
        {
          id: 2,
          display_title:
            'Apply Merged Migration 20261204172049_external_watcher_connect_budget.sql',
          status: 'completed',
          conclusion: 'failure',
        },
      ],
    });
    expect(failedInstaller.status).toBe('failed');
    expect(failedInstaller.failedMigrations).toEqual([
      '20261204172049_external_watcher_connect_budget.sql',
    ]);

    // An unrelated closed-unmerged PR triggers a skipped dispatch run on main;
    // when the PR's own Apply Merged Migration run succeeded, status is installed.
    const installedDespiteSkippedUnrelatedDispatch = summarizeInstallerRuns({
      merged: true,
      mergedAt: '2026-12-05T22:10:31Z',
      prNumber: 12720,
      mergeCommitSha: 'd28b4e5b1dbd95baf47e3e05d04b08fba5a7902d',
      ordinaryMigrationPaths: [MIG_PATH],
      dispatchRuns: [
        { id: 47587804263, head_sha: 'other_main', status: 'completed', conclusion: 'skipped' },
      ],
      applyRuns: [
        {
          id: 47575425468,
          display_title:
            'Apply Merged Migration 20261204172049_external_watcher_connect_budget.sql',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    });
    expect(installedDespiteSkippedUnrelatedDispatch.status).toBe('installed');

    const verdictWithFailure = evaluateGateVerdict({
      checkRuns: makeCheckRuns(76, 16, [
        {
          id: 99,
          name: 'Window migrations install against production schema',
          status: 'completed',
          conclusion: 'failure',
        },
      ]),
      statusContexts: [{ context: MERGE_WINDOW_CONTEXT, state: 'FAILURE', description: 'held' }],
    });
    expect(verdictWithFailure.state).toBe('failed_checks');
    expect(verdictWithFailure.failingChecks).toEqual([
      'Window migrations install against production schema (failure)',
    ]);

    const w = computeWindowStatus(Date.parse('2026-12-05T00:50:00Z'), 'three-hourly');
    expect(w.openNow).toBe(false);
    expect(w.closesChicago).toBe('7:27 PM CST');

    const src = readFileSync(SCRIPT_PATH, 'utf8');
    expect(src).not.toMatch(/\b(setInterval|setTimeout)\b/);
    expect(src).not.toMatch(/cron\.(schedule|add)/);
  });

  it('paginates across Link rel=next pages on macOS curl fallback so check runs #101+ are never truncated', () => {
    const rawWithRedirect =
      'HTTP/1.1 302 Found\r\nLocation: https://api.github.com/page1\r\n\r\n' +
      'HTTP/2 200\r\nLink: <https://api.github.com/commits/abc/check-runs?per_page=100&page=2>; rel="next"\r\nContent-Type: application/json\r\n\r\n' +
      JSON.stringify({ check_runs: makeCheckRuns(100, 0) });
    const first = splitCurlHeaderAndBody(rawWithRedirect);
    expect(first.linkHeader).toContain('page=2');

    const secondBody = JSON.stringify({
      check_runs: [
        {
          id: 101,
          name: 'Client Unit Tests (shard 4/4)',
          status: 'completed',
          conclusion: 'failure',
        },
      ],
    });
    const seenUrls: string[] = [];
    const slurped = paginateCurlApi(
      (_method: string, url: string) => {
        seenUrls.push(url);
        if (url.includes('page=2')) return { linkHeader: '', body: secondBody };
        return first;
      },
      {
        url: 'https://api.github.com/commits/abc/check-runs?per_page=100',
        paginate: true,
        slurp: true,
      }
    );
    expect(seenUrls).toHaveLength(2);
    const pages = JSON.parse(slurped);
    const allRuns = pages.flatMap(
      (p: { check_runs: Array<Record<string, unknown>> }) => p.check_runs
    );
    expect(allRuns).toHaveLength(101);

    const verdict = evaluateGateVerdict({
      checkRuns: allRuns,
      statusContexts: [{ context: MERGE_WINDOW_CONTEXT, state: 'SUCCESS', description: 'open' }],
    });
    expect(verdict.state).toBe('failed_checks');
    expect(verdict.failingChecks).toEqual(['Client Unit Tests (shard 4/4) (failure)']);
  });

  it('returns ready_now for non-migration PRs without a window status, paginates PR files past 100, and strips shadowed tokens on failed probe remediation', () => {
    const nonMigrationVerdict = evaluateGateVerdict({
      checkRuns: makeCheckRuns(40, 5),
      statusContexts: [],
      requiresWindowGate: false,
    });
    expect(nonMigrationVerdict.state).toBe('ready_now');

    // PR with >100 changed files where the migration sits on page 2 (file #101).
    const baseRunner = makeFakeRunner({
      merged: true,
      mergedAt: '2026-12-05T01:10:15Z',
      mergeCommitSha: '9999888877776666555544443333222211110000',
    });
    const paginatedFilesRunner = {
      ...baseRunner,
      gh(args: string[]) {
        if (args[0] === 'api' && args[1] === 'graphql') {
          const parsed = JSON.parse(baseRunner.gh(args));
          parsed.data.repository.pullRequest.files = {
            pageInfo: { hasNextPage: true },
            nodes: Array.from({ length: 100 }, (_, i) => ({
              path: `src/file-${i}.ts`,
              changeType: 'MODIFIED',
            })),
          };
          return JSON.stringify(parsed);
        }
        if (args[0] === 'api' && args.some((a) => a.includes('/pulls/12683/files'))) {
          return JSON.stringify([
            Array.from({ length: 100 }, (_, i) => ({
              filename: `src/file-${i}.ts`,
              status: 'modified',
            })),
            [{ filename: MIG_PATH, status: 'added' }],
          ]);
        }
        return baseRunner.gh(args);
      },
    };

    const failedProbeReceipt = executeWindowRelease({
      mode: 'verify',
      repo: REPO,
      prNumber: 12683,
      runner: paginatedFilesRunner,
      nowMs: Date.parse('2026-12-05T01:14:00Z'),
      cadence: 'three-hourly',
      probeObservation: {
        passed: false,
        detail: 'HTTP 502 during post-install check',
      },
    });
    expect(failedProbeReceipt.pr.ordinaryMigrations).toEqual([MIG_PATH]);
    expect(failedProbeReceipt.requiredAction.needed).toBe(true);
    expect(failedProbeReceipt.requiredAction.failedStep).toBe('first_healthy_probe');
    expect(failedProbeReceipt.requiredAction.exactCommand).toMatch(
      /^env -u GH_TOKEN -u GITHUB_TOKEN gh workflow run apply-merged-migration\.yml/
    );
  });
});
