import { execFileSync } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 30_000;

function sanitizeInline(text, maxLen = 160) {
  const cleaned = String(text ?? '')
    .replace(/\u2014/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

/**
 * Format a parsed JSON report from `scripts/release/three-hourly-readiness.py --json`
 * into a single concise, strictly read-only summary line for Estate Digest.
 * Never fabricates READY or 0 when the report is missing or unreadable (CLAUDE.md 10.86).
 */
export function formatCutoverReadinessLine(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return 'Next Cutover Readiness: UNKNOWN (readiness report unreadable; see scripts/release/three-hourly-readiness.py).';
  }
  const verdict = typeof report.verdict === 'string' ? report.verdict.trim().toUpperCase() : '';
  if (!verdict) {
    return 'Next Cutover Readiness: UNKNOWN (readiness verdict missing; see scripts/release/three-hourly-readiness.py).';
  }

  const parts = [];
  const cycleId = report.schedule?.cycleId || report.nextOpenCycle?.cycleId;
  if (typeof cycleId === 'string' && cycleId.trim()) {
    parts.push(`cycle ${sanitizeInline(cycleId, 40)}`);
  }
  const serving = report.health?.releaseSha;
  if (typeof serving === 'string' && serving.trim()) {
    parts.push(`serving ${sanitizeInline(serving, 40).slice(0, 9)}`);
  }
  const selectable = report.selectableSha;
  if (typeof selectable === 'string' && selectable.trim()) {
    parts.push(`selectable ${sanitizeInline(selectable, 40).slice(0, 9)}`);
  }
  const summary = sanitizeInline(report.summary, 160);
  if (summary) {
    parts.push(summary);
  }

  return parts.length > 0
    ? `Next Cutover Readiness: ${verdict} (${parts.join('; ')}).`
    : `Next Cutover Readiness: ${verdict}.`;
}

/**
 * Run `scripts/release/three-hourly-readiness.py --json` with a bounded timeout and
 * fail-open behavior (never throws, never fails the digest run).
 */
export function readCutoverReadinessLine({
  repo = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
  env = process.env,
  execFileSyncFn = execFileSync,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const token = env.GH_TOKEN_ISSUES || env.GH_TOKEN_CA || env.GH_TOKEN || env.GITHUB_TOKEN || '';
  const childEnv = { ...env };
  if (token) {
    childEnv.GH_TOKEN = token;
  }

  let stdout = '';
  let errDetail = '';
  try {
    stdout = execFileSyncFn(
      'python3',
      [
        '-B',
        'scripts/release/three-hourly-readiness.py',
        '--repo',
        repo,
        '--repo-dir',
        '.',
        '--limit',
        '5',
        '--json',
      ],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
  } catch (err) {
    // three-hourly-readiness.py exits 1 (IN_FLIGHT), 2 (BLOCKED), or 3 (UNKNOWN)
    // while still printing a complete JSON report to stdout.
    stdout = typeof err?.stdout === 'string' ? err.stdout : String(err?.stdout || '');
    errDetail = sanitizeInline(err?.message || err, 100);
  }

  if (stdout.trim()) {
    try {
      const parsed = JSON.parse(stdout);
      return formatCutoverReadinessLine(parsed);
    } catch {
      return `Next Cutover Readiness: UNKNOWN (readiness output unparseable${errDetail ? `: ${errDetail}` : ''}).`;
    }
  }

  return `Next Cutover Readiness: UNKNOWN (readiness check unavailable${errDetail ? `: ${errDetail}` : ''}).`;
}

const SEVEN_DAYS_MS = 7 * 24 * 3600_000;
const DAY_MS = 24 * 3600_000;
const HOUR_MS = 3600_000;
const DEFAULT_SCORECARD_TIMEOUT_MS = 25_000;
const INODE_WARN_THRESHOLD_PCT = 70;
const DISK_WARN_FREE_GIB = 20;
const MAX_PREQUAL_JOB_SAMPLES = 5;
const MAX_WORKFLOW_RUN_PAGES = 5;
const WORKFLOW_RUN_PER_PAGE = 100;
const MAX_POSTURE_LATEST_PROBES = 4;
const MAX_POSTURE_OLDER_PROBES = 6;
const ENGINE_RELEASE_RUN_NAME_RE = /^Engine Release /;

function isEngineReleaseRun(run) {
  const title = String(run?.display_title || run?.name || '');
  return ENGINE_RELEASE_RUN_NAME_RE.test(title);
}

export function computePercentile(values, pct) {
  const nums = (values || [])
    .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  if (nums.length === 1) return nums[0];
  const idx = Math.min(nums.length - 1, Math.max(0, Math.ceil((pct / 100) * nums.length) - 1));
  return nums[idx];
}

function formatDurationSeconds(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return 'n/a';
  const rounded = Math.round(sec);
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const m = mins % 60;
    return `${hrs}h ${String(m).padStart(2, '0')}m`;
  }
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

function durationSecondsBetween(startIso, endIso) {
  const start = Date.parse(startIso || '');
  const end = Date.parse(endIso || '');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return (end - start) / 1000;
}

/**
 * Extract latest `freeGiB` and `inodeUsedPct` printed by `check-host-posture.sh`
 * in the `Publish Through Hetzner Club Arena` job log.
 */
export function parseHostPostureFromLog(logText) {
  if (typeof logText !== 'string' || !logText) return null;
  const freeMatches = [...logText.matchAll(/"freeGiB"\s*:\s*([0-9]+(?:\.[0-9]+)?)/g)];
  const inodeMatches = [...logText.matchAll(/"inodeUsedPct"\s*:\s*([0-9]+(?:\.[0-9]+)?)/g)];
  if (freeMatches.length === 0 && inodeMatches.length === 0) return null;
  const freeGiB = freeMatches.length > 0 ? Number(freeMatches[freeMatches.length - 1][1]) : null;
  const inodeUsedPct =
    inodeMatches.length > 0 ? Number(inodeMatches[inodeMatches.length - 1][1]) : null;
  if (!Number.isFinite(freeGiB) && !Number.isFinite(inodeUsedPct)) return null;
  return {
    freeGiB: Number.isFinite(freeGiB) ? freeGiB : null,
    inodeUsedPct: Number.isFinite(inodeUsedPct) ? inodeUsedPct : null,
  };
}

function formatSignedRate(val, decimals = 1) {
  const fixed = Math.abs(val).toFixed(decimals);
  return val >= 0 ? `+${fixed}` : `-${fixed}`;
}

async function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function createDefaultLogFetcher({ repo, token, timeoutMs }) {
  return async (jobId) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const headers = { accept: 'application/vnd.github+json' };
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${jobId}/logs`, {
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`job ${jobId} logs -> ${res.status}`);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Build the 4-line Rolling 7-Day Cutover Reliability Scorecard & Host Headroom Slope
 * for Estate Digest. Strictly read-only and fail-open (never throws, never fails the digest).
 */
export async function buildWeeklyCutoverScorecard({
  repo = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
  ghFn,
  fetchLogFn,
  token = '',
  nowMs = Date.now(),
  timeoutMs = DEFAULT_SCORECARD_TIMEOUT_MS,
} = {}) {
  const unknownAll = (reason) => {
    const detail = sanitizeInline(reason, 90) || 'unavailable';
    return [
      `Cutover 7d Seal Rate: UNKNOWN (${detail}).`,
      `Prequalification 7d Latency: UNKNOWN (${detail}).`,
      `Backup Engine 7d Latency: UNKNOWN (${detail}).`,
      `Host Posture Headroom: UNKNOWN (${detail}).`,
    ];
  };

  if (typeof ghFn !== 'function') {
    return unknownAll('GitHub API reader unavailable');
  }

  const sinceIso = new Date(nowMs - SEVEN_DAYS_MS).toISOString();
  const sinceDate = sinceIso.slice(0, 10);
  const createdQuery = encodeURIComponent(`>=${sinceDate}`);
  const logReader =
    typeof fetchLogFn === 'function'
      ? fetchLogFn
      : createDefaultLogFetcher({ repo, token, timeoutMs: Math.min(timeoutMs, 10_000) });

  const inWindow = (run) => {
    const ts = Date.parse(run?.created_at || '');
    return Number.isFinite(ts) && ts >= nowMs - SEVEN_DAYS_MS && ts <= nowMs + 60_000;
  };

  const cutoffMs = nowMs - SEVEN_DAYS_MS;

  const fetchWorkflowRunsPaginated = async (basePath) => {
    const allRuns = [];
    const seenIds = new Set();
    for (let page = 1; page <= MAX_WORKFLOW_RUN_PAGES; page += 1) {
      const payload = await ghFn(`${basePath}&per_page=${WORKFLOW_RUN_PER_PAGE}&page=${page}`);
      if (!Array.isArray(payload?.workflow_runs)) {
        if (page === 1) {
          throw new Error('unreadable response');
        }
        break;
      }
      const batch = payload.workflow_runs;
      let oldestTs = Number.POSITIVE_INFINITY;
      for (const run of batch) {
        const key = run?.id ?? `${run?.created_at}-${allRuns.length}`;
        if (!seenIds.has(key)) {
          seenIds.add(key);
          allRuns.push(run);
        }
        const ts = Date.parse(run?.created_at || '');
        if (Number.isFinite(ts) && ts < oldestTs) {
          oldestTs = ts;
        }
      }
      if (batch.length < WORKFLOW_RUN_PER_PAGE) break;
      if (Number.isFinite(oldestTs) && oldestTs < cutoffMs) break;
    }
    return { workflow_runs: allRuns };
  };

  const work = async () => {
    const [deployRes, prequalRes, backupRes] = await Promise.allSettled([
      fetchWorkflowRunsPaginated(
        `/repos/${repo}/actions/workflows/auto-deploy-hetzner.yml/runs?status=completed&event=repository_dispatch&created=${createdQuery}`
      ),
      fetchWorkflowRunsPaginated(
        `/repos/${repo}/actions/workflows/engine-release-prequalification.yml/runs?status=completed&created=${createdQuery}`
      ),
      fetchWorkflowRunsPaginated(
        `/repos/${repo}/actions/workflows/backup-engine.yml/runs?status=completed&created=${createdQuery}`
      ),
    ]);

    // 1. 7-day cutover seal rate
    let sealLine;
    let deployCutoverRuns = [];
    if (deployRes.status === 'fulfilled' && Array.isArray(deployRes.value?.workflow_runs)) {
      deployCutoverRuns = deployRes.value.workflow_runs.filter(
        (r) =>
          inWindow(r) &&
          r.event === 'repository_dispatch' &&
          isEngineReleaseRun(r) &&
          r.conclusion !== 'skipped' &&
          r.conclusion !== 'neutral'
      );
      const sealed = deployCutoverRuns.filter((r) => r.conclusion === 'success').length;
      const total = deployCutoverRuns.length;
      if (total === 0) {
        sealLine =
          'Cutover 7d Seal Rate: 0/0 (no auto-deploy cutover cycles attempted in last 7d).';
      } else {
        const pct = ((sealed / total) * 100).toFixed(1);
        const nonSealed = total - sealed;
        sealLine =
          nonSealed === 0
            ? `Cutover 7d Seal Rate: ${sealed}/${total} (${pct}%) auto-deploy cycles sealed.`
            : `Cutover 7d Seal Rate: ${sealed}/${total} (${pct}%) auto-deploy cycles sealed (${nonSealed} failed/cancelled).`;
      }
    } else {
      const msg =
        deployRes.status === 'rejected' ? deployRes.reason?.message : 'unreadable response';
      sealLine = `Cutover 7d Seal Rate: UNKNOWN (${sanitizeInline(msg, 80)}).`;
    }

    // 2. 7-day Prequalification p50 / p95 duration & slowest shard
    let prequalLine;
    if (prequalRes.status === 'fulfilled' && Array.isArray(prequalRes.value?.workflow_runs)) {
      const succRuns = prequalRes.value.workflow_runs.filter(
        (r) => inWindow(r) && r.conclusion === 'success'
      );
      const durations = succRuns
        .map((r) => durationSecondsBetween(r.run_started_at || r.created_at, r.updated_at))
        .filter((d) => d !== null);
      if (durations.length === 0) {
        prequalLine = 'Prequalification 7d Latency: no completed successful runs in last 7d.';
      } else {
        const p50 = computePercentile(durations, 50);
        const p95 = computePercentile(durations, 95);
        const shardSamples = new Map();
        const sampledRuns = succRuns.slice(0, MAX_PREQUAL_JOB_SAMPLES);
        const jobResults = await Promise.allSettled(
          sampledRuns.map((r) => ghFn(`/repos/${repo}/actions/runs/${r.id}/jobs?per_page=30`))
        );
        for (const jr of jobResults) {
          if (jr.status !== 'fulfilled' || !Array.isArray(jr.value?.jobs)) continue;
          for (const job of jr.value.jobs) {
            if (!/^Qualify exact engine\s*\(\d+\/\d+\)/.test(String(job.name || ''))) continue;
            const d = durationSecondsBetween(job.started_at, job.completed_at);
            if (d === null) continue;
            if (!shardSamples.has(job.name)) shardSamples.set(job.name, []);
            shardSamples.get(job.name).push(d);
          }
        }
        let slowestName = null;
        let slowestP95 = -1;
        for (const [name, vals] of shardSamples.entries()) {
          const sp95 = computePercentile(vals, 95);
          if (sp95 !== null && sp95 > slowestP95) {
            slowestP95 = sp95;
            slowestName = name;
          }
        }
        const slowestSuffix = slowestName
          ? `; slowest shard ${sanitizeInline(slowestName, 48)} (p95 ${formatDurationSeconds(slowestP95)})`
          : '';
        prequalLine = `Prequalification 7d Latency: p50 ${formatDurationSeconds(p50)}, p95 ${formatDurationSeconds(p95)} across ${durations.length} runs${slowestSuffix}.`;
      }
    } else {
      const msg =
        prequalRes.status === 'rejected' ? prequalRes.reason?.message : 'unreadable response';
      prequalLine = `Prequalification 7d Latency: UNKNOWN (${sanitizeInline(msg, 80)}).`;
    }

    // 3. 7-day Backup Engine p50 / p95 duration & failure/yield count
    let backupLine;
    if (backupRes.status === 'fulfilled' && Array.isArray(backupRes.value?.workflow_runs)) {
      const runs = backupRes.value.workflow_runs.filter(inWindow);
      const succDurations = runs
        .filter((r) => r.conclusion === 'success')
        .map((r) => durationSecondsBetween(r.run_started_at || r.created_at, r.updated_at))
        .filter((d) => d !== null);
      const failedCount = runs.filter(
        (r) => r.conclusion === 'failure' || r.conclusion === 'timed_out'
      ).length;
      const yieldedCount = runs.filter(
        (r) => r.conclusion === 'cancelled' || r.conclusion === 'skipped'
      ).length;
      if (runs.length === 0) {
        backupLine = 'Backup Engine 7d Latency: no completed runs in last 7d.';
      } else if (succDurations.length === 0) {
        backupLine = `Backup Engine 7d Latency: 0 successful runs (${failedCount} failed, ${yieldedCount} yielded/cancelled).`;
      } else {
        const p50 = computePercentile(succDurations, 50);
        const p95 = computePercentile(succDurations, 95);
        backupLine = `Backup Engine 7d Latency: p50 ${formatDurationSeconds(p50)}, p95 ${formatDurationSeconds(p95)} across ${succDurations.length} runs (${failedCount} failed, ${yieldedCount} yielded/cancelled).`;
      }
    } else {
      const msg =
        backupRes.status === 'rejected' ? backupRes.reason?.message : 'unreadable response';
      backupLine = `Backup Engine 7d Latency: UNKNOWN (${sanitizeInline(msg, 80)}).`;
    }

    // 4. Host posture headroom summary (free GiB + inode % + warning if >=70% + 7d slope)
    let postureLine;
    try {
      const candidateRuns = [...deployCutoverRuns]
        .filter((r) => r.conclusion === 'success')
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

      const readPostureForRun = async (run) => {
        try {
          const jobsPayload = await ghFn(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=20`);
          const deployJob = (jobsPayload?.jobs || []).find(
            (j) => String(j.name || '') === 'Publish Through Hetzner Club Arena'
          );
          if (!deployJob?.id) return null;
          const logText = await logReader(deployJob.id);
          const parsed = parseHostPostureFromLog(logText);
          if (!parsed) return null;
          return {
            tsMs: Date.parse(run.created_at),
            ...parsed,
          };
        } catch {
          // Skip unreadable individual sample; fail-open if none succeed.
          return null;
        }
      };

      let latest = null;
      let latestIdx = -1;
      for (let i = 0; i < candidateRuns.length && i < MAX_POSTURE_LATEST_PROBES; i += 1) {
        const sample = await readPostureForRun(candidateRuns[i]);
        if (sample) {
          latest = sample;
          latestIdx = i;
          break;
        }
      }

      let oldest = null;
      if (latest !== null) {
        // Walk inward from the oldest 7d run (bounded to MAX_POSTURE_OLDER_PROBES)
        // until a valid posture sample >= 1h older than `latest` is found.
        let olderProbes = 0;
        for (
          let idx = candidateRuns.length - 1;
          idx > latestIdx && olderProbes < MAX_POSTURE_OLDER_PROBES;
          idx -= 1
        ) {
          const candidateTs = Date.parse(candidateRuns[idx]?.created_at || '');
          if (!Number.isFinite(candidateTs) || latest.tsMs - candidateTs < HOUR_MS) {
            continue;
          }
          olderProbes += 1;
          const sample = await readPostureForRun(candidateRuns[idx]);
          if (sample) {
            oldest = sample;
            break;
          }
        }
      }

      if (latest === null) {
        postureLine = 'Host Posture Headroom: UNKNOWN (no recent host posture telemetry readable).';
      } else {
        const freeStr =
          latest.freeGiB !== null ? `${latest.freeGiB.toFixed(1)} GiB free` : 'disk n/a';
        const inodeStr =
          latest.inodeUsedPct !== null
            ? `${latest.inodeUsedPct.toFixed(1)}% inodes used`
            : 'inodes n/a';
        const flags = [];
        if (latest.inodeUsedPct !== null && latest.inodeUsedPct >= INODE_WARN_THRESHOLD_PCT) {
          flags.push(`WARN >=${INODE_WARN_THRESHOLD_PCT}%`);
        }
        if (latest.freeGiB !== null && latest.freeGiB < DISK_WARN_FREE_GIB) {
          flags.push(`WARN <${DISK_WARN_FREE_GIB} GiB`);
        }
        const warnStr = flags.length > 0 ? ` [${flags.join(', ')}]` : '';

        let slopeStr = '';
        if (oldest !== null) {
          const spanDays = (latest.tsMs - oldest.tsMs) / DAY_MS;
          if (spanDays >= 1 / 24) {
            const slopeParts = [];
            if (latest.freeGiB !== null && oldest.freeGiB !== null) {
              const diskSlope = (latest.freeGiB - oldest.freeGiB) / spanDays;
              slopeParts.push(`${formatSignedRate(diskSlope)} GiB/d`);
            }
            if (latest.inodeUsedPct !== null && oldest.inodeUsedPct !== null) {
              const inodeSlope = (latest.inodeUsedPct - oldest.inodeUsedPct) / spanDays;
              slopeParts.push(`${formatSignedRate(inodeSlope)}% inodes/d`);
            }
            if (slopeParts.length > 0) {
              slopeStr = ` (7d slope: ${slopeParts.join(', ')})`;
            }
          }
        }

        postureLine = `Host Posture Headroom: ${freeStr}, ${inodeStr}${warnStr}${slopeStr}.`;
      }
    } catch (err) {
      postureLine = `Host Posture Headroom: UNKNOWN (${sanitizeInline(err?.message || err, 80)}).`;
    }

    return [sealLine, prequalLine, backupLine, postureLine];
  };

  try {
    return await withTimeout(work(), timeoutMs, 'weekly cutover scorecard');
  } catch (err) {
    return unknownAll(err?.message || err);
  }
}
