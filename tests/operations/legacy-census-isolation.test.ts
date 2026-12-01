import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LEGACY_CENSUS_CPU_SHARES,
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

  it('never weakens legacy-census-loaded.mjs 30000ms law and wires container isolation cleanly', () => {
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
    expect(containerSrc).toContain('native census deadline exhausted');
    expect(containerSrc).toContain('os.loadavg()');
    expect(containerSrc).toContain('timeout: 190000');
    expect(containerSrc).toContain('const deadline=Date.now()+170000;');
  });
});
