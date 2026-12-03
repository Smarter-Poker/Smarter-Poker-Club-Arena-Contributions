#!/usr/bin/env node
/**
 * VITEST FORK-STALL WATCHDOG FOR PRE-PUSH (2026-12-02).
 *
 * Prevents a hung Vitest worker fork (e.g. a single test file deadlocking at
 * 0.0% CPU during teardown or import) from wedging `.husky/pre-push` and
 * holding the shared Mac `ca-push-lock` indefinitely.
 *
 * Guarantees:
 *   1. Injects an explicit bounded `--teardownTimeout=<ms>` (default 15000ms)
 *      when invoking Vitest without one already set (and optional
 *      `--testTimeout=<ms>` when `CA_VITEST_TEST_TIMEOUT_MS` is configured).
 *   2. Streams child stdout/stderr live while tracking in-flight and recently
 *      observed test files from Vitest's output.
 *   3. Enforces both a bounded output-inactivity ceiling (default 240s,
 *      `CA_VITEST_IDLE_TIMEOUT_SECONDS` / `--idle-ms`) and an overall hard
 *      wall-clock ceiling (default 1200s, `CA_VITEST_MAX_SECONDS` / `--max-ms`).
 *   4. On stall or parent signal, snapshots hung child processes, prints a
 *      diagnostic naming the hung test file(s) and live worker PIDs, terminates
 *      the entire child process group + descendant tree (SIGTERM -> SIGKILL),
 *      and exits 124 so `.husky/pre-push` fails cleanly and `agent-push.sh`
 *      releases `ca-push-lock` immediately.
 *
 * Zero tests or assertions are weakened or skipped.
 */
import { spawn, spawnSync } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_TEARDOWN_TIMEOUT_MS = 15_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 240_000;
export const DEFAULT_MAX_DURATION_MS = 1_200_000;
export const DEFAULT_KILL_GRACE_MS = 3_000;
export const STALL_EXIT_CODE = 124;

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const TEST_FILE_RE =
  /(?:^|[\s❯✓×↓·(\[|])((?:tests|server\/src|src)\/[^\s):\]"']+?\.(?:test|spec)\.[cm]?[jt]sx?)/g;

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_RE, '');
}

export function isVitestBinary(command) {
  const base = basename(String(command ?? ''));
  return base === 'vitest' || base === 'vitest.mjs' || base === 'vitest.js';
}

function hasFlag(args, names) {
  for (const arg of args) {
    for (const name of names) {
      if (arg === name || arg.startsWith(`${name}=`)) return true;
    }
  }
  return false;
}

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/**
 * Inject bounded `--teardownTimeout` (and optional `--testTimeout`) into Vitest
 * CLI invocations unless already explicitly supplied by the caller.
 */
export function injectVitestTimeouts(command, args, options = {}) {
  const out = [...args];
  if (!isVitestBinary(command)) return out;

  const env = options.env ?? process.env;
  const teardownMs =
    options.teardownTimeoutMs !== undefined
      ? parsePositiveInt(options.teardownTimeoutMs, DEFAULT_TEARDOWN_TIMEOUT_MS)
      : parsePositiveInt(env.CA_VITEST_TEARDOWN_TIMEOUT_MS, DEFAULT_TEARDOWN_TIMEOUT_MS);

  if (teardownMs > 0 && !hasFlag(out, ['--teardownTimeout', '--teardown-timeout'])) {
    out.push(`--teardownTimeout=${teardownMs}`);
  }

  const testTimeoutMs =
    options.testTimeoutMs !== undefined
      ? parsePositiveInt(options.testTimeoutMs, 0)
      : parsePositiveInt(env.CA_VITEST_TEST_TIMEOUT_MS, 0);

  if (testTimeoutMs > 0 && !hasFlag(out, ['--testTimeout', '--test-timeout'])) {
    out.push(`--testTimeout=${testTimeoutMs}`);
  }

  return out;
}

/**
 * Tracks Vitest test-file progress from streamed stdout/stderr lines so a stall
 * diagnostic can name the exact hung test file(s).
 */
export function createOutputTracker(maxRecent = 12) {
  const inFlight = new Set();
  const recentFiles = [];
  let partial = '';
  let lastLine = '';

  const recordRecent = (file) => {
    const idx = recentFiles.indexOf(file);
    if (idx !== -1) recentFiles.splice(idx, 1);
    recentFiles.push(file);
    while (recentFiles.length > maxRecent) recentFiles.shift();
  };

  const processLine = (rawLine) => {
    const line = stripAnsi(rawLine).trim();
    if (!line) return;
    lastLine = line.slice(0, 240);

    const isStart = /^(?:❯|RUN\b|⏳|\|->)/.test(line);
    const isDone = /^(?:✓|×|✗|↓|PASS\b|FAIL\b|SKIP\b)/.test(line);

    TEST_FILE_RE.lastIndex = 0;
    let m;
    while ((m = TEST_FILE_RE.exec(line)) !== null) {
      const file = m[1];
      recordRecent(file);
      if (isDone) {
        inFlight.delete(file);
      } else if (isStart) {
        inFlight.add(file);
      }
    }
  };

  return {
    feed(chunk) {
      const text = String(chunk ?? '').replace(/\r/g, '\n');
      const combined = partial + text;
      const lines = combined.split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) processLine(line);
    },
    flush() {
      if (partial) {
        processLine(partial);
        partial = '';
      }
    },
    snapshot() {
      return {
        inFlight: [...inFlight],
        recentFiles: [...recentFiles],
        lastLine,
      };
    },
  };
}

/**
 * Discover all descendant PIDs of `seedPids` (including `seedPids` themselves)
 * from a single `ps` snapshot. Safe on macOS and Linux.
 */
export function collectDescendantsOfPids(seedPids) {
  const seeds = [...new Set(seedPids)].filter((p) => Number.isInteger(p) && p > 1);
  if (seeds.length === 0) return [];
  const res = spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' });
  if (res.status !== 0) return seeds;

  const childrenOf = new Map();
  for (const raw of String(res.stdout ?? '').split('\n')) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    if (!childrenOf.has(ppid)) childrenOf.set(ppid, []);
    childrenOf.get(ppid).push(pid);
  }

  const found = [];
  const seen = new Set(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    const cur = queue.shift();
    found.push(cur);
    for (const child of childrenOf.get(cur) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return found;
}

/**
 * Discover all descendant PIDs of `rootPid` (including `rootPid` itself) from a
 * single `ps` snapshot. Safe on macOS and Linux.
 */
export function collectDescendantPids(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return [];
  return collectDescendantsOfPids([rootPid]);
}

export function snapshotProcesses(pids) {
  const valid = pids.filter((p) => Number.isInteger(p) && p > 1);
  if (valid.length === 0) return '';
  const res = spawnSync(
    'ps',
    ['-o', 'pid=,ppid=,pcpu=,etime=,stat=,command=', '-p', valid.join(',')],
    { encoding: 'utf8' }
  );
  return res.status === 0 ? String(res.stdout ?? '').trim() : '';
}

function pidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Return the subset of `pids` that are currently alive AND not zombies (`stat`
 * containing `Z`). Checking `ps -o stat=` avoids both premature exit on
 * reparented forks and false-alive loops on unreaped child zombies.
 */
export function filterLiveNonZombiePids(pids) {
  const valid = [...new Set(pids)].filter((p) => Number.isInteger(p) && p > 1);
  if (valid.length === 0) return [];
  const res = spawnSync('ps', ['-o', 'pid=,stat=', '-p', valid.join(',')], { encoding: 'utf8' });
  if (res.error) return valid.filter(pidExists);
  if (res.status !== 0) {
    const stdout = String(res.stdout ?? '').trim();
    const stderr = String(res.stderr ?? '').trim();
    if (!stdout && !stderr) return [];
    return valid.filter(pidExists);
  }
  const live = [];
  for (const raw of String(res.stdout ?? '').split('\n')) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const stat = parts[1];
    if (!Number.isInteger(pid) || pid <= 1) continue;
    if (stat.includes('Z')) continue;
    live.push(pid);
  }
  return live;
}

export async function terminateProcessTree(
  rootPid,
  graceMs = DEFAULT_KILL_GRACE_MS,
  options = {}
) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return;
  const useProcessGroup = options.useProcessGroup !== false;
  const tracked = new Set(collectDescendantPids(rootPid));

  // Signal the detached process group first (only when child leads its own
  // process group), then individual tracked descendants in case any worker
  // created its own process group or shares our group under agent-push.sh.
  if (useProcessGroup) {
    try {
      process.kill(-rootPid, 'SIGTERM');
    } catch {
      // Ignore ESRCH/EPERM
    }
  }
  for (const pid of tracked) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Ignore already exited
    }
  }

  const deadline = Date.now() + Math.max(0, graceMs);
  while (Date.now() < deadline) {
    // Poll the union of initially captured PIDs and any newly discovered
    // descendants (including forks reparented to PID 1 after rootPid exits).
    for (const pid of collectDescendantsOfPids([...tracked])) {
      if (!tracked.has(pid)) {
        tracked.add(pid);
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // Ignore already exited
        }
      }
    }
    const alive = filterLiveNonZombiePids([...tracked]);
    if (alive.length === 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }

  for (const pid of collectDescendantsOfPids([...tracked])) {
    tracked.add(pid);
  }
  const survivors = filterLiveNonZombiePids([...tracked]);
  if (useProcessGroup) {
    try {
      process.kill(-rootPid, 'SIGKILL');
    } catch {
      // Ignore
    }
  }
  for (const pid of survivors) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore
    }
  }

  // Wait briefly for the kernel to finish terminating SIGKILL'd survivors so
  // callers never observe a still-alive reparented fork right after resolution.
  const killDrainDeadline = Date.now() + 500;
  while (survivors.length > 0 && Date.now() < killDrainDeadline) {
    if (filterLiveNonZombiePids(survivors).length === 0) break;
    await new Promise((r) => setTimeout(r, 25));
  }
}

export function formatStallDiagnostic({
  reason,
  idleMs,
  elapsedMs,
  command,
  pid,
  snapshot,
  processList,
}) {
  const inFlight = snapshot.inFlight.length > 0 ? snapshot.inFlight.join(', ') : '(none detected)';
  const recent =
    snapshot.recentFiles.length > 0 ? snapshot.recentFiles.slice(-5).join(', ') : '(none observed)';
  const lines = [
    '',
    `[vitest-stall-guard] STALLED (${reason}: idle ${(idleMs / 1000).toFixed(1)}s, elapsed ${(elapsedMs / 1000).toFixed(1)}s).`,
    `[vitest-stall-guard] Terminating hung process tree for ${basename(command)} (pid=${pid}) so pre-push fails cleanly and releases ca-push-lock.`,
    `[vitest-stall-guard] In-flight test file(s): ${inFlight}`,
    `[vitest-stall-guard] Last observed test file(s): ${recent}`,
  ];
  if (snapshot.lastLine) {
    lines.push(`[vitest-stall-guard] Last output line: ${snapshot.lastLine}`);
  }
  if (processList) {
    lines.push('[vitest-stall-guard] Active child process snapshot:');
    for (const line of processList.split('\n')) {
      lines.push(`  ${line}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function runWithStallGuard({
  command,
  args = [],
  cwd = process.cwd(),
  env = process.env,
  detached,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  maxDurationMs = DEFAULT_MAX_DURATION_MS,
  killGraceMs = DEFAULT_KILL_GRACE_MS,
  teardownTimeoutMs,
  testTimeoutMs,
  stdout = process.stdout,
  stderr = process.stderr,
}) {
  const effectiveArgs = injectVitestTimeouts(command, args, {
    env,
    teardownTimeoutMs,
    testTimeoutMs,
  });
  // Keep child in agent-push.sh's single process group when AGENT_PUSH_ACTIVE=1
  // so a PGID SIGKILL of agent-push.sh takes Vitest and its workers with it.
  const useDetached = detached !== undefined ? Boolean(detached) : env?.AGENT_PUSH_ACTIVE !== '1';

  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    let lastOutputAt = startedAt;
    let settled = false;
    let stalling = false;
    let stallReason = null;
    let forwardedSignal = null;
    let forwardedExitCode = null;
    let terminationPromise = null;

    const tracker = createOutputTracker();
    const child = spawn(command, effectiveArgs, {
      cwd,
      env,
      detached: useDetached,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const onChunk = (stream, chunk) => {
      lastOutputAt = Date.now();
      tracker.feed(chunk);
      stream.write(chunk);
    };

    child.stdout.on('data', (chunk) => onChunk(stdout, chunk));
    child.stderr.on('data', (chunk) => onChunk(stderr, chunk));

    const pollIntervalMs = Math.max(
      25,
      Math.min(1000, Math.floor(Math.min(idleTimeoutMs || 1000, maxDurationMs || 1000) / 4))
    );

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanupSignals();
      resolvePromise(result);
    };

    const startTermination = () => {
      if (!terminationPromise) {
        terminationPromise = child.pid
          ? terminateProcessTree(child.pid, killGraceMs, { useProcessGroup: useDetached })
          : Promise.resolve();
      }
      return terminationPromise;
    };

    const resolveAfterTermination = (fallbackCode, fallbackSignal) => {
      if (settled) return;
      if (forwardedExitCode !== null) {
        finish({
          code: forwardedExitCode,
          stalled: false,
          signal: forwardedSignal,
          snapshot: tracker.snapshot(),
        });
        return;
      }
      if (stalling && stallReason) {
        finish({
          code: STALL_EXIT_CODE,
          stalled: true,
          reason: stallReason,
          snapshot: tracker.snapshot(),
        });
        return;
      }
      const sigNum = fallbackSignal ? (osConstants.signals[fallbackSignal] ?? 0) : 0;
      const exitCode = fallbackCode !== null ? fallbackCode : fallbackSignal ? 128 + sigNum : 1;
      finish({
        code: exitCode,
        stalled: false,
        signal: fallbackSignal,
        snapshot: tracker.snapshot(),
      });
    };

    const triggerStall = async (reason) => {
      if (stalling || forwardedSignal !== null || settled) return;
      stalling = true;
      stallReason = reason;
      clearInterval(timer);
      tracker.flush();
      const now = Date.now();
      const pids = child.pid ? collectDescendantPids(child.pid) : [];
      const processList = snapshotProcesses(pids);
      const diag = formatStallDiagnostic({
        reason,
        idleMs: now - lastOutputAt,
        elapsedMs: now - startedAt,
        command,
        pid: child.pid ?? 0,
        snapshot: tracker.snapshot(),
        processList,
      });
      stderr.write(diag);
      await startTermination();
      resolveAfterTermination(STALL_EXIT_CODE, null);
    };

    const timer = setInterval(() => {
      if (stalling || forwardedSignal !== null || settled) return;
      const now = Date.now();
      if (maxDurationMs > 0 && now - startedAt >= maxDurationMs) {
        void triggerStall('max-duration-exceeded');
        return;
      }
      if (idleTimeoutMs > 0 && now - lastOutputAt >= idleTimeoutMs) {
        void triggerStall('output-inactivity');
      }
    }, pollIntervalMs);
    timer.unref?.();

    const forwardSignal = (sig, exitCode) => {
      if (settled || forwardedSignal !== null) return;
      forwardedSignal = sig;
      forwardedExitCode = exitCode;
      stalling = true;
      clearInterval(timer);
      void (async () => {
        await startTermination();
        resolveAfterTermination(exitCode, sig);
      })();
    };

    const onInt = () => forwardSignal('SIGINT', 130);
    const onTerm = () => forwardSignal('SIGTERM', 143);
    const onHup = () => forwardSignal('SIGHUP', 129);
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    process.on('SIGHUP', onHup);

    const cleanupSignals = () => {
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
      process.off('SIGHUP', onHup);
    };

    child.on('error', (err) => {
      clearInterval(timer);
      if (!settled) {
        stderr.write(`[vitest-stall-guard] failed to spawn ${command}: ${err.message}\n`);
        finish({
          code: 127,
          stalled: false,
          error: err,
          snapshot: tracker.snapshot(),
        });
      }
    });

    child.on('close', (code, signal) => {
      clearInterval(timer);
      tracker.flush();
      if (settled) return;
      if (terminationPromise) {
        // Never resolve early before terminateProcessTree finishes SIGKILLing
        // reparented descendants or cleaning up after a forwarded signal.
        void terminationPromise.finally(() => resolveAfterTermination(code, signal));
        return;
      }
      resolveAfterTermination(code, signal);
    });
  });
}

export function parseCliArgs(argv, env = process.env) {
  let idleTimeoutMs =
    env.CA_VITEST_IDLE_TIMEOUT_MS !== undefined
      ? parsePositiveInt(env.CA_VITEST_IDLE_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS)
      : parsePositiveInt(env.CA_VITEST_IDLE_TIMEOUT_SECONDS, DEFAULT_IDLE_TIMEOUT_MS / 1000) * 1000;
  let maxDurationMs =
    env.CA_VITEST_MAX_MS !== undefined
      ? parsePositiveInt(env.CA_VITEST_MAX_MS, DEFAULT_MAX_DURATION_MS)
      : parsePositiveInt(env.CA_VITEST_MAX_SECONDS, DEFAULT_MAX_DURATION_MS / 1000) * 1000;
  let killGraceMs = DEFAULT_KILL_GRACE_MS;
  let teardownTimeoutMs;
  let testTimeoutMs;

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      i += 1;
      break;
    }
    if (arg === '--idle-ms' && argv[i + 1] !== undefined) {
      idleTimeoutMs = parsePositiveInt(argv[i + 1], idleTimeoutMs);
      i += 2;
      continue;
    }
    if (arg === '--max-ms' && argv[i + 1] !== undefined) {
      maxDurationMs = parsePositiveInt(argv[i + 1], maxDurationMs);
      i += 2;
      continue;
    }
    if (arg === '--kill-grace-ms' && argv[i + 1] !== undefined) {
      killGraceMs = parsePositiveInt(argv[i + 1], killGraceMs);
      i += 2;
      continue;
    }
    if (arg === '--teardown-timeout-ms' && argv[i + 1] !== undefined) {
      teardownTimeoutMs = parsePositiveInt(argv[i + 1], DEFAULT_TEARDOWN_TIMEOUT_MS);
      i += 2;
      continue;
    }
    if (arg === '--test-timeout-ms' && argv[i + 1] !== undefined) {
      testTimeoutMs = parsePositiveInt(argv[i + 1], 0);
      i += 2;
      continue;
    }
    break;
  }

  const [command, ...args] = argv.slice(i);
  if (!command) {
    throw new Error(
      'usage: vitest-stall-guard.mjs [--idle-ms N] [--max-ms N] [--kill-grace-ms N] -- <command> [args...]'
    );
  }
  return {
    command,
    args,
    idleTimeoutMs,
    maxDurationMs,
    killGraceMs,
    teardownTimeoutMs,
    testTimeoutMs,
  };
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = await runWithStallGuard(opts);
    process.exit(result.code);
  } catch (err) {
    process.stderr.write(`[vitest-stall-guard] ${err.message}\n`);
    process.exit(2);
  }
}
