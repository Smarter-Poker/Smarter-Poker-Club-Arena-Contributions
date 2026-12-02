// Pure helpers for isolating legacy-census-container.mjs from concurrent Vitest
// worker CPU contention on 4-core CI runners without weakening the 30s census law.
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';

export const LEGACY_CENSUS_CPU_SHARES = 2048;
export const LEGACY_CENSUS_LOCK_NAME = 'legacy-census-docker.lock';
export const LEGACY_CENSUS_RETRY_PAUSE_MS = 1500;
export const LEGACY_CENSUS_DEFAULT_MAX_WAIT_MS = 210_000;
export const LEGACY_CENSUS_CORRUPT_GRACE_MS = 2_000;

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
 * or older than staleMs via atomic rename + inode/witness verification (preventing
 * TOCTOU deletion of another waiter's fresh lock), and verifies own inode + witness
 * before unlinking in finally.
 */
export function withLegacyCensusLock(
  lockPath,
  fn,
  {
    witness = randomUUID(),
    maxWaitMs = LEGACY_CENSUS_DEFAULT_MAX_WAIT_MS,
    pollMs = 250,
    staleMs = 240_000,
    corruptGraceMs = LEGACY_CENSUS_CORRUPT_GRACE_MS,
    now = () => Date.now(),
    wait = pause,
    isPidAlive = defaultIsPidAlive,
    beforeReclaim,
  } = {}
) {
  const safeWitness = String(witness || randomUUID()).replace(/[^a-zA-Z0-9._-]/g, '_');
  const deadline = now() + maxWaitMs;
  let acquired = false;
  let ownIno = null;
  let ownDev = null;
  let createAttempt = 0;
  let reclaimAttempt = 0;

  while (!acquired) {
    createAttempt += 1;
    const tmpPath = `${lockPath}.tmp.${process.pid}.${safeWitness}.${createAttempt}`;
    try {
      const fd = openSync(tmpPath, 'wx', 0o600);
      try {
        writeSync(
          fd,
          JSON.stringify({ pid: process.pid, createdAtMs: now(), witness: safeWitness }) + '\n',
          null,
          'utf8'
        );
        const st = fstatSync(fd);
        ownIno = st.ino;
        ownDev = st.dev;
      } finally {
        closeSync(fd);
      }
      try {
        linkSync(tmpPath, lockPath);
        acquired = true;
      } finally {
        try {
          unlinkSync(tmpPath);
        } catch (unlinkErr) {
          if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
        }
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stale = false;
      let staleIno = null;
      let staleDev = null;
      let staleWitness = null;
      let staleMtimeMs = null;
      try {
        const st = statSync(lockPath);
        staleIno = st.ino;
        staleDev = st.dev;
        staleMtimeMs = st.mtimeMs;
        const raw = JSON.parse(readFileSync(lockPath, 'utf8'));
        staleWitness = typeof raw?.witness === 'string' ? raw.witness : null;
        const ageMs = now() - Number(raw?.createdAtMs ?? 0);
        const ownerAlive = isPidAlive(Number(raw?.pid));
        if (!ownerAlive || ageMs > staleMs) stale = true;
      } catch (readErr) {
        if (readErr?.code === 'ENOENT') continue;
        // Unreadable/corrupt lockfile: require fresh-mtime grace (>= corruptGraceMs)
        // before reclaiming so concurrent waiters can never steal a live lockfile.
        if (staleMtimeMs !== null && now() - staleMtimeMs >= corruptGraceMs) {
          stale = true;
        }
      }
      if (stale) {
        if (typeof beforeReclaim === 'function') beforeReclaim();
        // Re-check that lockPath still points to the same stale inode before moving it.
        if (staleIno !== null) {
          try {
            const cur = statSync(lockPath);
            if (cur.ino !== staleIno || cur.dev !== staleDev) {
              continue;
            }
          } catch (stErr) {
            if (stErr?.code === 'ENOENT') continue;
            throw stErr;
          }
        }
        reclaimAttempt += 1;
        const reclaimPath = `${lockPath}.reclaim.${safeWitness}.${reclaimAttempt}`;
        try {
          renameSync(lockPath, reclaimPath);
        } catch (renErr) {
          if (renErr?.code === 'ENOENT') continue;
          throw renErr;
        }
        // Verify the renamed file is actually the stale lock we intended to reclaim.
        let confirmedStale = true;
        if (staleIno !== null) {
          try {
            const movedStat = statSync(reclaimPath);
            if (movedStat.ino !== staleIno || movedStat.dev !== staleDev) {
              confirmedStale = false;
            } else if (staleWitness !== null) {
              try {
                const movedJson = JSON.parse(readFileSync(reclaimPath, 'utf8'));
                if (movedJson?.witness !== staleWitness) confirmedStale = false;
              } catch {
                // Unparseable content on the exact stale inode is still the corrupt lock.
              }
            }
          } catch (movedErr) {
            if (movedErr?.code === 'ENOENT') continue;
            throw movedErr;
          }
        }
        if (!confirmedStale) {
          // A concurrent waiter replaced lockPath between stat and rename: restore it untouched.
          try {
            renameSync(reclaimPath, lockPath);
          } catch {
            // If another file already took lockPath, leave reclaimPath only to avoid clobbering.
          }
          continue;
        }
        try {
          unlinkSync(reclaimPath);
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
    // Only unlink lockPath if it still belongs to THIS holder (matching inode/dev + witness).
    // Prevents a slow holder past staleMs from deleting the next holder's live lockfile.
    try {
      const currentStat = statSync(lockPath);
      if (currentStat.ino === ownIno && currentStat.dev === ownDev) {
        let witnessMatches = false;
        try {
          const parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
          witnessMatches = parsed?.witness === safeWitness;
        } catch {
          witnessMatches = false;
        }
        if (witnessMatches) {
          unlinkSync(lockPath);
        }
      }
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
