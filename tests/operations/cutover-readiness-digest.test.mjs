import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildWeeklyCutoverScorecard,
  computePercentile,
  formatCutoverReadinessLine,
  parseHostPostureFromLog,
  readCutoverReadinessLine,
} from '../../.github/scripts/cutover-readiness-digest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('formatCutoverReadinessLine formats READY, IN_FLIGHT, BLOCKED, and CURRENT into one concise line without em dashes', () => {
  const ready = formatCutoverReadinessLine({
    verdict: 'READY',
    summary: 'candidate aabbccddeeff is certified and prequalified',
    schedule: { cycleId: '2026-11-28-1900' },
    health: { releaseSha: '1111222233334444555566667777888899990000' },
    selectableSha: 'aabbccddeeff00112233445566778899aabbccdd',
  });
  assert.doesNotMatch(ready, /\n|\u2014/);
  assert.match(ready, /^Next Cutover Readiness: READY\b/);
  assert.match(ready, /2026-11-28-1900/);
  assert.match(ready, /serving 111122223/);
  assert.match(ready, /selectable aabbccdde/);
  assert.match(ready, /certified and prequalified/);

  const blocked = formatCutoverReadinessLine({
    verdict: 'BLOCKED',
    summary: 'no selectable candidate before cutoff',
    schedule: { cycleId: '2026-11-28-2200' },
    health: { releaseSha: '1111222233334444555566667777888899990000' },
    selectableSha: null,
  });
  assert.doesNotMatch(blocked, /\n|\u2014/);
  assert.match(blocked, /^Next Cutover Readiness: BLOCKED\b/);
  assert.match(blocked, /no selectable candidate before cutoff/);
});

test('formatCutoverReadinessLine never fabricates READY on null, malformed, or missing-verdict input', () => {
  for (const bad of [null, undefined, '', {}, { verdict: '' }, { verdict: 42 }]) {
    const line = formatCutoverReadinessLine(bad);
    assert.doesNotMatch(line, /\n|\u2014/);
    assert.match(line, /^Next Cutover Readiness: UNKNOWN\b/);
    assert.doesNotMatch(line, /\bREADY\b/);
  }
});

test('readCutoverReadinessLine parses non-zero readiness exits (1/2/3) and fails open on unreadable/timeout errors', () => {
  // Exit code 1 (IN_FLIGHT) throws in execFileSync with stdout holding valid JSON.
  let capturedOpts = null;
  let capturedArgs = null;
  const inFlightLine = readCutoverReadinessLine({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    env: { GH_TOKEN_ISSUES: 'tok-issues', GH_TOKEN_CA: 'tok-ca' },
    execFileSyncFn: (_cmd, args, opts) => {
      capturedArgs = args;
      capturedOpts = opts;
      const err = new Error('exit 1');
      err.status = 1;
      err.stdout = JSON.stringify({
        verdict: 'IN_FLIGHT',
        summary: 'Backup run 999 certifies deadbeefcafe',
        schedule: { cycleId: '2026-11-28-1900' },
        health: { releaseSha: '1111222233334444555566667777888899990000' },
        selectableSha: null,
      });
      throw err;
    },
  });
  assert.match(inFlightLine, /^Next Cutover Readiness: IN_FLIGHT\b/);
  assert.match(inFlightLine, /Backup run 999/);
  assert.ok(capturedArgs.includes('--json'));
  assert.ok(capturedArgs.includes('--repo'));
  assert.equal(capturedOpts.env.GH_TOKEN, 'tok-issues');
  assert.ok(capturedOpts.timeout > 0 && capturedOpts.timeout <= 60_000);

  // Timeout / crash / non-JSON output must fail open and NEVER throw.
  const timedOut = readCutoverReadinessLine({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    env: {},
    execFileSyncFn: () => {
      const err = new Error('ETIMEDOUT');
      err.stdout = '';
      throw err;
    },
  });
  assert.match(timedOut, /^Next Cutover Readiness: UNKNOWN\b/);
  assert.match(timedOut, /ETIMEDOUT/);

  const badJson = readCutoverReadinessLine({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    env: {},
    execFileSyncFn: () => 'not-json-at-all',
  });
  assert.match(badJson, /^Next Cutover Readiness: UNKNOWN\b/);
});

test('estate-digest.mjs wires cutover readiness and weekly scorecard read-only inside tryStep and estate-digest.yml adds zero crons', () => {
  const script = readFileSync(`${root}.github/scripts/estate-digest.mjs`, 'utf8');
  assert.match(script, /readCutoverReadinessLine/);
  assert.match(script, /tryStep\('cutover readiness'/);
  assert.match(script, /buildWeeklyCutoverScorecard/);
  assert.match(script, /tryStep\('weekly cutover scorecard'/);

  const workflow = readFileSync(`${root}.github/workflows/estate-digest.yml`, 'utf8');
  const cronMatches = workflow.match(/^\s*-\s*cron:/gm) || [];
  assert.equal(cronMatches.length, 1);
  assert.match(workflow, /cron:\s*'7 11 \* \* \*'/);
  assert.match(workflow, /actions:\s*read/);
  assert.match(workflow, /statuses:\s*read/);
});

test('computePercentile and parseHostPostureFromLog compute exact percentiles and extract posture JSON fields', () => {
  assert.equal(computePercentile([], 50), null);
  assert.equal(computePercentile([120], 50), 120);
  assert.equal(computePercentile([10, 20, 30, 40, 50], 50), 30);
  assert.equal(computePercentile([10, 20, 30, 40, 100], 95), 100);

  const sampleLog = [
    '2026-12-01T09:36:28.5603052Z         "- **Disk free:** `" + ((.checks.disk.freeGiB // "unknown")|tostring) + " GiB"',
    '2026-12-01T09:36:29.4361391Z       "freeGiB": 66.49,',
    '2026-12-01T09:36:29.4365368Z       "inodeUsedPct": 72.5,',
  ].join('\n');
  assert.deepEqual(parseHostPostureFromLog(sampleLog), {
    freeGiB: 66.49,
    inodeUsedPct: 72.5,
  });
  assert.equal(parseHostPostureFromLog('no posture fields here'), null);
});

test('buildWeeklyCutoverScorecard emits 4 compact lines with seal rate, prequal/backup p50/p95, slowest shard, and headroom slope + inode warning', async () => {
  const nowMs = Date.parse('2026-12-01T12:00:00Z');
  const mkRun = (id, event, conclusion, startIso, endIso, displayTitle = null) => ({
    id,
    event,
    ...(displayTitle ? { name: displayTitle, display_title: displayTitle } : {}),
    status: 'completed',
    conclusion,
    created_at: startIso,
    run_started_at: startIso,
    updated_at: endIso,
  });

  const deployRuns = [
    mkRun(101, 'repository_dispatch', 'success', '2026-12-01T09:30:00Z', '2026-12-01T10:06:00Z', 'Engine Release 1111111111'),
    mkRun(102, 'repository_dispatch', 'success', '2026-11-30T09:30:00Z', '2026-11-30T10:05:00Z', 'Engine Release 2222222222'),
    mkRun(103, 'repository_dispatch', 'failure', '2026-11-29T09:30:00Z', '2026-11-29T09:42:00Z', 'Engine Release 3333333333'),
    mkRun(104, 'repository_dispatch', 'success', '2026-11-26T09:30:00Z', '2026-11-26T10:05:00Z', 'Engine Release 4444444444'),
    // Non-cutover manual run should not inflate repository_dispatch cycle denominator
    mkRun(105, 'workflow_dispatch', 'success', '2026-11-28T09:30:00Z', '2026-11-28T09:35:00Z', 'Engine Release 5555555555'),
  ];
  const prequalRuns = [
    mkRun(201, 'push', 'success', '2026-12-01T10:00:00Z', '2026-12-01T10:15:00Z'), // 15m
    mkRun(202, 'push', 'success', '2026-11-30T10:00:00Z', '2026-11-30T10:20:00Z'), // 20m
    mkRun(203, 'push', 'cancelled', '2026-11-30T09:00:00Z', '2026-11-30T09:02:00Z'),
  ];
  const backupRuns = [
    mkRun(301, 'push', 'success', '2026-12-01T08:00:00Z', '2026-12-01T08:40:00Z'), // 40m
    mkRun(302, 'push', 'success', '2026-11-30T08:00:00Z', '2026-11-30T08:50:00Z'), // 50m
    mkRun(303, 'push', 'failure', '2026-11-29T08:00:00Z', '2026-11-29T08:15:00Z'),
    mkRun(304, 'schedule', 'cancelled', '2026-11-28T08:00:00Z', '2026-11-28T08:01:00Z'),
  ];

  const ghFn = async (path) => {
    if (path.includes('/workflows/auto-deploy-hetzner.yml/runs')) {
      return { workflow_runs: deployRuns };
    }
    if (path.includes('/workflows/engine-release-prequalification.yml/runs')) {
      return { workflow_runs: prequalRuns };
    }
    if (path.includes('/workflows/backup-engine.yml/runs')) {
      return { workflow_runs: backupRuns };
    }
    if (path.includes('/runs/201/jobs')) {
      return {
        jobs: [
          {
            name: 'Qualify exact engine (1/8)',
            conclusion: 'success',
            started_at: '2026-12-01T10:00:00Z',
            completed_at: '2026-12-01T10:14:30Z',
          },
          {
            name: 'Qualify exact engine (2/8)',
            conclusion: 'success',
            started_at: '2026-12-01T10:00:00Z',
            completed_at: '2026-12-01T10:11:00Z',
          },
        ],
      };
    }
    if (path.includes('/runs/202/jobs')) {
      return {
        jobs: [
          {
            name: 'Qualify exact engine (1/8)',
            conclusion: 'success',
            started_at: '2026-11-30T10:00:00Z',
            completed_at: '2026-11-30T10:19:00Z',
          },
          {
            name: 'Qualify exact engine (2/8)',
            conclusion: 'success',
            started_at: '2026-11-30T10:00:00Z',
            completed_at: '2026-11-30T10:12:00Z',
          },
        ],
      };
    }
    if (path.includes('/runs/101/jobs')) {
      return {
        jobs: [{ id: 9101, name: 'Publish Through Hetzner Club Arena', conclusion: 'success' }],
      };
    }
    if (path.includes('/runs/104/jobs')) {
      return {
        jobs: [{ id: 9104, name: 'Publish Through Hetzner Club Arena', conclusion: 'success' }],
      };
    }
    throw new Error(`unexpected path: ${path}`);
  };

  const fetchLogFn = async (jobId) => {
    if (jobId === 9101) return '  "freeGiB": 65.0,\n  "inodeUsedPct": 72.0,\n';
    if (jobId === 9104) return '  "freeGiB": 70.0,\n  "inodeUsedPct": 67.0,\n';
    return '';
  };

  const lines = await buildWeeklyCutoverScorecard({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    ghFn,
    fetchLogFn,
    nowMs,
  });

  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.doesNotMatch(line, /\n|\u2014/);
  }
  // 1. Seal rate: 3/4 (75.0%)
  assert.match(lines[0], /Cutover 7d Seal Rate: 3\/4 \(75\.0%\)/);
  // 2. Prequalification p50 / p95 + slowest shard (1/8)
  assert.match(lines[1], /Prequalification 7d Latency:/);
  assert.match(lines[1], /p50 /);
  assert.match(lines[1], /p95 /);
  assert.match(lines[1], /Qualify exact engine \(1\/8\)/);
  // 3. Backup Engine p50 / p95 + failure/yield counts
  assert.match(lines[2], /Backup Engine 7d Latency:/);
  assert.match(lines[2], /1 failed/);
  assert.match(lines[2], /1 yielded/);
  // 4. Host posture headroom + inode >=70% warning + 7d slope (-1.0 GiB/d, +1.0% inodes/d over 5 days)
  assert.match(lines[3], /Host Posture Headroom: 65\.0 GiB free, 72\.0% inodes used/);
  assert.match(lines[3], /WARN >=70%/);
  assert.match(lines[3], /-1\.0 GiB\/d/);
  assert.match(lines[3], /\+1\.0% inodes\/d/);
});

test('buildWeeklyCutoverScorecard fails open on timeouts and API errors without throwing or fabricating healthy values', async () => {
  const timedOut = await buildWeeklyCutoverScorecard({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    timeoutMs: 30,
    ghFn: () => new Promise((resolve) => setTimeout(() => resolve({ workflow_runs: [] }), 500)),
    fetchLogFn: async () => '',
  });
  assert.equal(timedOut.length, 4);
  for (const line of timedOut) {
    assert.doesNotMatch(line, /\n|\u2014/);
    assert.match(line, /UNKNOWN/);
  }

  const partialError = await buildWeeklyCutoverScorecard({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    ghFn: async () => {
      throw new Error('HTTP 503');
    },
    fetchLogFn: async () => {
      throw new Error('HTTP 503');
    },
  });
  assert.equal(partialError.length, 4);
  for (const line of partialError) {
    assert.match(line, /UNKNOWN/);
  }
});

test('buildWeeklyCutoverScorecard paginates >100 workflow runs, filters auto-deploy by repository_dispatch, and walks inward when oldest run lacks posture telemetry', async () => {
  const nowMs = Date.parse('2026-12-01T12:00:00Z');
  const seenPaths = [];

  // Build 135 Backup Engine runs across 2 pages (100 on page 1, 35 on page 2 including 3 yielded/cancelled).
  const backupPage1 = Array.from({ length: 100 }, (_, i) => {
    const ts = new Date(nowMs - (i + 1) * 30 * 60_000).toISOString();
    const end = new Date(nowMs - (i + 1) * 30 * 60_000 + 2400_000).toISOString();
    return {
      id: 3000 + i,
      event: 'push',
      status: 'completed',
      conclusion: 'success',
      created_at: ts,
      run_started_at: ts,
      updated_at: end,
    };
  });
  const backupPage2 = Array.from({ length: 35 }, (_, i) => {
    const ts = new Date(nowMs - (101 + i) * 30 * 60_000).toISOString();
    const end = new Date(nowMs - (101 + i) * 30 * 60_000 + 1800_000).toISOString();
    return {
      id: 3100 + i,
      event: 'push',
      status: 'completed',
      conclusion: i < 3 ? 'cancelled' : 'success',
      created_at: ts,
      run_started_at: ts,
      updated_at: end,
    };
  });

  // 4 successful deploy runs: oldest (1004) has NO posture JSON in its log;
  // walking inward finds 1003 (4 days earlier than 1001) and computes the 7d slope!
  const deployRuns = [
    {
      id: 1001,
      name: 'Engine Release 1001aaaa',
      display_title: 'Engine Release 1001aaaa',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-01T09:30:00Z',
      run_started_at: '2026-12-01T09:30:00Z',
      updated_at: '2026-12-01T10:05:00Z',
    },
    {
      id: 1002,
      name: 'Engine Release 1002bbbb',
      display_title: 'Engine Release 1002bbbb',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-11-29T09:30:00Z',
      run_started_at: '2026-11-29T09:30:00Z',
      updated_at: '2026-11-29T10:05:00Z',
    },
    {
      id: 1003,
      name: 'Engine Release 1003cccc',
      display_title: 'Engine Release 1003cccc',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-11-27T09:30:00Z',
      run_started_at: '2026-11-27T09:30:00Z',
      updated_at: '2026-11-27T10:05:00Z',
    },
    {
      id: 1004,
      name: 'Engine Release 1004dddd',
      display_title: 'Engine Release 1004dddd',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-11-25T09:30:00Z',
      run_started_at: '2026-11-25T09:30:00Z',
      updated_at: '2026-11-25T10:05:00Z',
    },
  ];

  const ghFn = async (path) => {
    seenPaths.push(path);
    if (path.includes('/workflows/auto-deploy-hetzner.yml/runs')) {
      assert.match(path, /event=repository_dispatch/);
      return { workflow_runs: deployRuns };
    }
    if (path.includes('/workflows/engine-release-prequalification.yml/runs')) {
      return { workflow_runs: [] };
    }
    if (path.includes('/workflows/backup-engine.yml/runs')) {
      if (path.includes('page=2')) return { workflow_runs: backupPage2 };
      return { workflow_runs: backupPage1 };
    }
    if (path.includes('/runs/1001/jobs')) {
      return { jobs: [{ id: 8101, name: 'Publish Through Hetzner Club Arena' }] };
    }
    if (path.includes('/runs/1003/jobs')) {
      return { jobs: [{ id: 8103, name: 'Publish Through Hetzner Club Arena' }] };
    }
    if (path.includes('/runs/1004/jobs')) {
      return { jobs: [{ id: 8104, name: 'Publish Through Hetzner Club Arena' }] };
    }
    throw new Error(`unexpected path: ${path}`);
  };

  const fetchLogFn = async (jobId) => {
    if (jobId === 8101) return '  "freeGiB": 64.0,\n  "inodeUsedPct": 68.0,\n';
    if (jobId === 8104) return 'legacy run without host posture json\n';
    if (jobId === 8103) return '  "freeGiB": 68.0,\n  "inodeUsedPct": 60.0,\n';
    return '';
  };

  const lines = await buildWeeklyCutoverScorecard({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    ghFn,
    fetchLogFn,
    nowMs,
  });

  // Pagination must read page 2 and count all 132 successful + 3 yielded/cancelled runs!
  assert.ok(seenPaths.some((p) => p.includes('/backup-engine.yml/runs') && p.includes('page=2')));
  assert.match(lines[2], /across 132 runs \(0 failed, 3 yielded\/cancelled\)/);

  // Inward posture walk skipped 1004 (no posture) and used 1003 (4d earlier -> -1.0 GiB/d, +2.0% inodes/d).
  assert.match(lines[3], /Host Posture Headroom: 64\.0 GiB free, 68\.0% inodes used/);
  assert.match(lines[3], /\(7d slope: -1\.0 GiB\/d, \+2\.0% inodes\/d\)/);
});

test('buildWeeklyCutoverScorecard excludes Private Horse Fleet Observation and Engine Withdrawal dispatches from seal rate and posture probes', async () => {
  const nowMs = Date.parse('2026-12-01T12:00:00Z');
  const probedRunIds = [];
  // 5 newest repository_dispatch runs are non-release dispatches (would exhaust MAX_POSTURE_LATEST_PROBES=4
  // and corrupt 7d seal rate if not strictly filtered to /^Engine Release /).
  const deployRuns = [
    {
      id: 5001,
      name: 'Private Horse Fleet Observation aaaa1111',
      display_title: 'Private Horse Fleet Observation aaaa1111',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-01T11:50:00Z',
      run_started_at: '2026-12-01T11:50:00Z',
      updated_at: '2026-12-01T11:55:00Z',
    },
    {
      id: 5002,
      name: 'Private Horse Fleet Observation bbbb2222',
      display_title: 'Private Horse Fleet Observation bbbb2222',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-01T11:40:00Z',
      run_started_at: '2026-12-01T11:40:00Z',
      updated_at: '2026-12-01T11:45:00Z',
    },
    {
      id: 5003,
      name: 'Engine Withdrawal 2026-12-01-run-1',
      display_title: 'Engine Withdrawal 2026-12-01-run-1',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'failure',
      created_at: '2026-12-01T11:30:00Z',
      run_started_at: '2026-12-01T11:30:00Z',
      updated_at: '2026-12-01T11:35:00Z',
    },
    {
      id: 5004,
      name: 'Private Horse Fleet Observation cccc3333',
      display_title: 'Private Horse Fleet Observation cccc3333',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-01T11:20:00Z',
      run_started_at: '2026-12-01T11:20:00Z',
      updated_at: '2026-12-01T11:25:00Z',
    },
    {
      id: 5005,
      name: 'Engine Withdrawal 2026-12-01-run-2',
      display_title: 'Engine Withdrawal 2026-12-01-run-2',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-01T11:10:00Z',
      run_started_at: '2026-12-01T11:10:00Z',
      updated_at: '2026-12-01T11:15:00Z',
    },
    {
      id: 5010,
      name: 'Engine Release deadbeef1234',
      display_title: 'Engine Release deadbeef1234',
      event: 'repository_dispatch',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-12-01T09:30:00Z',
      run_started_at: '2026-12-01T09:30:00Z',
      updated_at: '2026-12-01T10:05:00Z',
    },
  ];

  const ghFn = async (path) => {
    if (path.includes('/workflows/auto-deploy-hetzner.yml/runs')) {
      return { workflow_runs: deployRuns };
    }
    if (path.includes('/workflows/')) {
      return { workflow_runs: [] };
    }
    const m = path.match(/\/runs\/(\d+)\/jobs/);
    if (m) {
      const rid = Number(m[1]);
      probedRunIds.push(rid);
      if (rid === 5010) {
        return { jobs: [{ id: 9510, name: 'Publish Through Hetzner Club Arena' }] };
      }
      return { jobs: [{ id: 9000 + rid, name: 'Observe One Private Natural Horse Cohort' }] };
    }
    throw new Error(`unexpected path: ${path}`);
  };

  const fetchLogFn = async (jobId) => {
    if (jobId === 9510) return '  "freeGiB": 77.5,\n  "inodeUsedPct": 41.2,\n';
    return '';
  };

  const lines = await buildWeeklyCutoverScorecard({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    ghFn,
    fetchLogFn,
    nowMs,
  });

  // Only the single Engine Release run counts: 1/1 (100.0%).
  assert.match(lines[0], /Cutover 7d Seal Rate: 1\/1 \(100\.0%\)/);
  // Posture probe MUST go straight to run 5010 without wasting probes on 5001..5005.
  assert.deepEqual(probedRunIds, [5010]);
  assert.match(lines[3], /Host Posture Headroom: 77\.5 GiB free, 41\.2% inodes used/);
});
