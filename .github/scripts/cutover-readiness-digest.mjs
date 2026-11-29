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
      ['-B', 'scripts/release/three-hourly-readiness.py', '--repo', repo, '--repo-dir', '.', '--limit', '5', '--json'],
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
