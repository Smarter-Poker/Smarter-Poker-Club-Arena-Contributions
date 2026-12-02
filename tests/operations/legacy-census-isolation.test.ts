import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LEGACY_CENSUS_CPU_SHARES,
  LEGACY_CENSUS_DEFAULT_MAX_WAIT_MS,
  LEGACY_CENSUS_LOCK_NAME,
  buildLegacyCensusDockerArgs,
  isTransientLoadedDeadlineExhaustion,
  runScenarioWithIsolatedRetry,
  withLegacyCensusLock,
} from './legacy-census-isolation.mjs';

const ROOT = resolve(__dirname, '..', '..');
const TMP_BASE = join(ROOT, 'node_modules', '.tmp');
const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir() {
  mkdirSync(TMP_BASE, { recursive: true });
  const d = mkdtempSync(join(TMP_BASE, 'legacy-census-iso-'));
  dirs.push(d);
  return d;
}

describe('legacy-census container isolation (CPU priority, lockfile, single transient retry)', () => {
  it('passes --cpu-shares 2048 alongside all existing container isolation flags', () => {
    const args = buildLegacyCensusDockerArgs({
      name: 'legacy-census-qualification-test',
      label: 'smarter-poker.test.legacy-census',
      witness: 'w-123',
      mounts: ['--mount', 'type=bind,source=/a,target=/fixture/a,readonly'],
      image: `node:22-slim@sha256:${'a'.repeat(64)}`,
      program: 'console.log(1)',
    });
    const cpuIdx = args.indexOf('--cpu-shares');
    expect(cpuIdx).toBeGreaterThan(-1);
    expect(args[cpuIdx + 1]).toBe(String(LEGACY_CENSUS_CPU_SHARES));
    expect(LEGACY_CENSUS_CPU_SHARES).toBe(2048);
    expect(args).toContain('--pull');
    expect(args[args.indexOf('--pull') + 1]).toBe('never');
    expect(args).toContain('--network');
    expect(args[args.indexOf('--network') + 1]).toBe('none');
    expect(args).toContain('--read-only');
    expect(args).toContain('--memory');
    expect(args[args.indexOf('--memory') + 1]).toBe('8g');
  });

  it('acquires an exclusive lockfile, releases it on completion or error, and reclaims stale dead-PID locks', () => {
    const dir = tempDir();
    const lockPath = join(dir, LEGACY_CENSUS_LOCK_NAME);

    // Normal acquire & release
    let existedInside = false;
    const result = withLegacyCensusLock(lockPath, () => {
      existedInside = existsSync(lockPath);
      return 42;
    });
    expect(result).toBe(42);
    expect(existedInside).toBe(true);
    expect(existsSync(lockPath)).toBe(false);

    // Release on throw
    expect(() =>
      withLegacyCensusLock(lockPath, () => {
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(existsSync(lockPath)).toBe(false);

    // Reclaims stale lock from a dead PID
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_991, createdAtMs: Date.now() - 10_000, witness: 'dead' }),
      'utf8'
    );
    const reclaimed = withLegacyCensusLock(lockPath, () => 'reclaimed', {
      isPidAlive: () => false,
    });
    expect(reclaimed).toBe('reclaimed');
    expect(existsSync(lockPath)).toBe(false);

    // Fails closed if held by a live PID past maxWaitMs
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), witness: 'busy' }),
      'utf8'
    );
    const waits: number[] = [];
    expect(() =>
      withLegacyCensusLock(lockPath, () => 'never', {
        maxWaitMs: 40,
        pollMs: 20,
        staleMs: 60_000,
        isPidAlive: () => true,
        wait: (ms: number) => void waits.push(ms),
      })
    ).toThrow(/lock busy/i);
    expect(waits.length).toBeGreaterThanOrEqual(1);
  });

  it('classifies only loaded deadline exhaustion as transient, never projection/interruption/OOM/assertion errors', () => {
    expect(
      isTransientLoadedDeadlineExhaustion('loaded', {
        status: 1,
        signal: null,
        stderr: 'Error: native census deadline exhausted',
      })
    ).toBe(true);
    expect(
      isTransientLoadedDeadlineExhaustion('loaded', {
        status: 1,
        signal: null,
        stderr: 'AssertionError [ERR_ASSERTION]: unchanged census work allowance exceeded',
      })
    ).toBe(true);
    expect(
      isTransientLoadedDeadlineExhaustion('projection', {
        status: 1,
        signal: null,
        stderr: 'Error: native census deadline exhausted',
      })
    ).toBe(false);
    expect(
      isTransientLoadedDeadlineExhaustion('interruption', {
        status: 1,
        signal: null,
        stderr: 'Error: native census deadline exhausted',
      })
    ).toBe(false);
    expect(
      isTransientLoadedDeadlineExhaustion('loaded', {
        status: null,
        signal: 'SIGKILL',
        stderr: 'native census deadline exhausted',
      })
    ).toBe(false);
    expect(
      isTransientLoadedDeadlineExhaustion('loaded', {
        status: 1,
        signal: null,
        stderr: 'AssertionError: expected 2 to equal 1',
      })
    ).toBe(false);
  });

  it('retries loaded ONCE with loadavg logging on transient deadline exhaustion, and fails deterministically on real regressions', () => {
    const logs: string[] = [];
    const waits: number[] = [];
    let calls = 0;

    // Transient 1-off CPU spike -> passes on attempt 2
    const recovered = runScenarioWithIsolatedRetry(
      'loaded',
      () => {
        calls++;
        if (calls === 1)
          return {
            status: 1,
            signal: null,
            stderr: 'Error: native census deadline exhausted',
            stdout: '',
          };
        return { status: 0, signal: null, stderr: '', stdout: '{"ok":true}' };
      },
      {
        loadavg: () => [6.42, 4.11, 2.85],
        log: (msg: string) => void logs.push(msg),
        wait: (ms: number) => void waits.push(ms),
        retryPauseMs: 1500,
      }
    );
    expect(recovered.result.status).toBe(0);
    expect(recovered.attempts).toBe(2);
    expect(recovered.retried).toBe(true);
    expect(waits).toEqual([1500]);
    expect(logs.some((l) => l.includes('loadavg=6.42,4.11,2.85'))).toBe(true);

    // Real deterministic regression -> fails BOTH attempts (never loops, never weakens 30s law)
    let regCalls = 0;
    const regressed = runScenarioWithIsolatedRetry(
      'loaded',
      () => {
        regCalls++;
        return {
          status: 1,
          signal: null,
          stderr: 'Error: native census deadline exhausted',
          stdout: '',
        };
      },
      {
        loadavg: () => [0.5, 0.4, 0.3],
        log: () => {},
        wait: () => {},
        retryPauseMs: 1500,
      }
    );
    expect(regCalls).toBe(2);
    expect(regressed.result.status).toBe(1);
    expect(regressed.attempts).toBe(2);

    // Projection failure -> NEVER retries
    let projCalls = 0;
    const projFailed = runScenarioWithIsolatedRetry(
      'projection',
      () => {
        projCalls++;
        return {
          status: 1,
          signal: null,
          stderr: 'Error: native census deadline exhausted',
          stdout: '',
        };
      },
      { loadavg: () => [1, 1, 1], log: () => {}, wait: () => {} }
    );
    expect(projCalls).toBe(1);
    expect(projFailed.retried).toBe(false);
  });

  it('prevents concurrent stale-reclaim TOCTOU race and preserves newer holder witness in finally', () => {
    expect(LEGACY_CENSUS_DEFAULT_MAX_WAIT_MS).toBeGreaterThanOrEqual(210_000);

    // 1. Concurrent stale-reclaim race:
    // Waiter B observes a stale dead-PID lock. Right before Waiter B attempts reclaim,
    // Waiter A reclaims it and writes a live lock with witness 'waiter-A'.
    // Waiter B MUST NOT delete Waiter A's live lock; it must observe Waiter A's live PID and fail busy!
    const dir = tempDir();
    const lockPath = join(dir, LEGACY_CENSUS_LOCK_NAME);
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_991, createdAtMs: Date.now() - 500_000, witness: 'dead-0' }),
      'utf8'
    );

    let simulatedRaceOnce = false;
    expect(() =>
      withLegacyCensusLock(lockPath, () => 'waiter-B-should-not-enter', {
        witness: 'waiter-B',
        maxWaitMs: 30,
        pollMs: 15,
        staleMs: 240_000,
        isPidAlive: (pid: number) => pid === process.pid,
        beforeReclaim: () => {
          if (simulatedRaceOnce) return;
          simulatedRaceOnce = true;
          // Waiter A atomically replaced the stale lock with its own live lockfile (new inode + witness).
          unlinkSync(lockPath);
          writeFileSync(
            lockPath,
            JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), witness: 'waiter-A' }),
            'utf8'
          );
        },
        wait: () => {},
      })
    ).toThrow(/lock busy/i);

    // Waiter A's live lock MUST still exist untouched!
    expect(existsSync(lockPath)).toBe(true);
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).witness).toBe('waiter-A');
    unlinkSync(lockPath);

    // 2. Witness/inode preservation in finally:
    // Holder 1 acquires the lock, runs past staleMs, and Holder 2 replaces lockPath with a new inode & witness.
    // When Holder 1 exits (both return and throw), Holder 1's finally MUST NOT unlink Holder 2's live lock!
    withLegacyCensusLock(
      lockPath,
      () => {
        unlinkSync(lockPath);
        writeFileSync(
          lockPath,
          JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), witness: 'holder-2' }),
          'utf8'
        );
        return 'holder-1-done';
      },
      { witness: 'holder-1' }
    );
    expect(existsSync(lockPath)).toBe(true);
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).witness).toBe('holder-2');
    unlinkSync(lockPath);

    expect(() =>
      withLegacyCensusLock(
        lockPath,
        () => {
          unlinkSync(lockPath);
          writeFileSync(
            lockPath,
            JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), witness: 'holder-3' }),
            'utf8'
          );
          throw new Error('holder-1-failed');
        },
        { witness: 'holder-1-err' }
      )
    ).toThrow('holder-1-failed');
    expect(existsSync(lockPath)).toBe(true);
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).witness).toBe('holder-3');
  });

  it('never weakens legacy-census-loaded.mjs 30000ms law and wires container isolation directly without inline drift', () => {
    const loadedSrc = readFileSync(
      join(ROOT, 'tests', 'operations', 'legacy-census-loaded.mjs'),
      'utf8'
    );
    expect(loadedSrc).toContain('const deadline = Date.now() + 30000;');
    expect(loadedSrc).toContain(
      "assert.ok(elapsedMs < 30000, 'unchanged census work allowance exceeded');"
    );

    const containerSrc = readFileSync(
      join(ROOT, 'tests', 'operations', 'legacy-census-container.mjs'),
      'utf8'
    );
    expect(containerSrc).toContain('withLegacyCensusLock');
    expect(containerSrc).toContain('buildLegacyCensusDockerArgs');
    expect(containerSrc).toContain(
      "['legacy-census-isolation.mjs', 'legacy-census-isolation.mjs']"
    );
    expect(containerSrc).toContain("import('file:///fixture/legacy-census-isolation.mjs')");
    expect(containerSrc).toContain('runScenarioWithIsolatedRetry(scenario,runOnce)');
    expect(containerSrc).not.toContain('transientRe');
    expect(containerSrc).toContain('timeout: 190000');
    expect(containerSrc).toContain('const deadline=Date.now()+170000;');

    const isolationSrc = readFileSync(
      join(ROOT, 'tests', 'operations', 'legacy-census-isolation.mjs'),
      'utf8'
    );
    expect(isolationSrc).toContain('native census deadline exhausted');
    expect(isolationSrc).toContain('osLoadavg');
    expect(isolationSrc).toContain('renameSync');
    expect(isolationSrc).toContain('linkSync');
  });

  it('publishes lockfiles atomically via linkSync and enforces >=2000ms fresh-mtime grace before reclaiming corrupt lockfiles', () => {
    const dir = tempDir();
    const lockPath = join(dir, LEGACY_CENSUS_LOCK_NAME);
    // Write a fresh (0ms old) corrupt/partial lockfile.
    writeFileSync(lockPath, '{', 'utf8');

    // Within the 2000ms fresh-mtime grace window, waiter MUST NOT reclaim the corrupt lockfile!
    let clock = Date.now();
    expect(() =>
      withLegacyCensusLock(lockPath, () => 'should-not-steal', {
        witness: 'waiter-fresh',
        maxWaitMs: 500,
        pollMs: 100,
        now: () => {
          clock += 200;
          return clock;
        },
        wait: () => {},
      })
    ).toThrow(/lock busy/i);
    expect(existsSync(lockPath)).toBe(true);
    expect(readFileSync(lockPath, 'utf8')).toBe('{');

    // Once mtime age >= 2000ms, waiter reclaims the corrupt lockfile cleanly and acquires the lock!
    const afterGraceNow = Date.now() + 2500;
    const res = withLegacyCensusLock(lockPath, () => 'acquired-after-grace', {
      witness: 'waiter-aged',
      maxWaitMs: 500,
      pollMs: 50,
      now: () => afterGraceNow,
      wait: () => {},
    });
    expect(res).toBe('acquired-after-grace');
    expect(existsSync(lockPath)).toBe(false);
  });
});
