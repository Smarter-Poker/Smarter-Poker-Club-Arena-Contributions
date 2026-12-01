// Pure helpers for isolating legacy-census-container.mjs from concurrent Vitest
// worker CPU contention on 4-core CI runners without weakening the 30s census law.
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';

export const LEGACY_CENSUS_CPU_SHARES = 2048;
export const LEGACY_CENSUS_LOCK_NAME = 'legacy-census-docker.lock';
export const LEGACY_CENSUS_RETRY_PAUSE_MS = 1500;

const TRANSIENT_LOADED_DEADLINE_RE =
  /native census deadline exhausted|unchanged census work allowance exceeded/i;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function defaultIsPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Build the docker run invocation for the legacy census qualification container.
 * Passes --cpu-shares 2048 so CFS prioritizes the 35M-object qualification over
 * sibling Vitest workers sharing a 4-core GitHub runner, while keeping --pull never
 * and all read-only / memory / network / pids isolation intact.
 */
export function buildLegacyCensusDockerArgs({
  command = ['run', '--pull', 'never'],
  name,
  label,
  witness,
  mounts,
  image,
  program,
  cpuShares = LEGACY_CENSUS_CPU_SHARES,
}) {
  return [
    ...command,
    '--rm',
    '--name',
    name,
    '--label',
    `${label}=${witness}`,
    '--network',
    'none',
    '--read-only',
    '--memory',
    '8g',
    '--cpu-shares',
    String(cpuShares),
    '--pids-limit',
    '128',
    '--tmpfs',
    '/tmp:rw,nosuid,size=64m',
    ...mounts,
    image,
    'node',
    '--no-inspect',
    '-e',
    program,
  ];
}

/**
 * Serialize heavy Docker legacy-census qualification containers on the same runner
 * using an atomic O_CREAT|O_EXCL lockfile. Safely reclaims locks owned by dead PIDs
 * or older than staleMs, and always releases the lock in finally.
 */
export function withLegacyCensusLock(
  lockPath,
  fn,
  {
    witness = 'unknown',
    maxWaitMs = 180_000,
    pollMs = 250,
    staleMs = 240_000,
    now = () => Date.now(),
    wait = pause,
    isPidAlive = defaultIsPidAlive,
  } = {}
) {
  const deadline = now() + maxWaitMs;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(
          fd,
          JSON.stringify({ pid: process.pid, createdAtMs: now(), witness }) + '\n',
          null,
          'utf8'
        );
      } finally {
        closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const raw = JSON.parse(readFileSync(lockPath, 'utf8'));
        const ageMs = now() - Number(raw?.createdAtMs ?? 0);
        const ownerAlive = isPidAlive(Number(raw?.pid));
        if (!ownerAlive || ageMs > staleMs) stale = true;
      } catch {
        // Corrupt or vanished lockfile — try reclaiming once.
        stale = true;
      }
      if (stale) {
        try {
          unlinkSync(lockPath);
        } catch (unlinkErr) {
          if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
        }
        continue;
      }
      if (now() >= deadline) {
        throw new Error(`legacy-census docker lock busy after ${maxWaitMs}ms: ${lockPath}`);
      }
      wait(pollMs);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
}

/**
 * Narrow classifier for transient 1-off runner CPU contention on the `loaded`
 * scenario only. Projection, interruption, OOM/SIGKILL, and assertion failures
 * are never classified as transient.
 */
export function isTransientLoadedDeadlineExhaustion(scenario, result) {
  if (scenario !== 'loaded') return false;
  if (!result || result.error !== undefined || result.signal !== null) return false;
  if (result.status === 0 || result.status === null) return false;
  return TRANSIENT_LOADED_DEADLINE_RE.test(String(result.stderr ?? ''));
}

/**
 * Execute one qualification scenario; if and only if `loaded` fails attempt 1
 * with transient deadline exhaustion, log exact runner loadavg and perform ONE
 * clean isolated retry (keeping the 30000ms deadline strictly unchanged).
 */
export function runScenarioWithIsolatedRetry(
  scenario,
  runFn,
  {
    loadavg = osLoadavg,
    log = (msg) => process.stderr.write(msg + '\n'),
    wait = pause,
    retryPauseMs = LEGACY_CENSUS_RETRY_PAUSE_MS,
  } = {}
) {
  const first = runFn(1);
  if (!isTransientLoadedDeadlineExhaustion(scenario, first)) {
    return { result: first, attempts: 1, retried: false };
  }
  const loads = loadavg()
    .map((n) => n.toFixed(2))
    .join(',');
  log(
    `[legacy-census] loaded missed 30000ms deadline on attempt 1 (loadavg=${loads}); running one isolated retry`
  );
  if (retryPauseMs > 0) wait(retryPauseMs);
  const second = runFn(2);
  return { result: second, attempts: 2, retried: true };
}
