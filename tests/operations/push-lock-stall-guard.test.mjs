import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';

import {
  DEFAULT_TEARDOWN_TIMEOUT_MS,
  STALL_EXIT_CODE,
  createOutputTracker,
  injectVitestTimeouts,
  runWithStallGuard,
} from '../../scripts/ops/vitest-stall-guard.mjs';
import {
  EMPTY_LOCK_GRACE_MS,
  isLiveNonZombiePid,
  runPushLock,
} from '../../scripts/ops/push-lock.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function bufferStream() {
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += String(chunk);
      cb();
    },
  });
  return { stream, text: () => text };
}

function pidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

test('injectVitestTimeouts adds bounded --teardownTimeout for vitest binaries without overriding explicit caller flags', () => {
  assert.deepEqual(
    injectVitestTimeouts('/repo/node_modules/.bin/vitest', ['run', 'tests/a.test.ts'], { env: {} }),
    ['run', 'tests/a.test.ts', `--teardownTimeout=${DEFAULT_TEARDOWN_TIMEOUT_MS}`]
  );

  assert.deepEqual(
    injectVitestTimeouts(
      '/repo/node_modules/.bin/vitest',
      ['run', '--teardownTimeout=5000', 'tests/a.test.ts'],
      { env: {} }
    ),
    ['run', '--teardownTimeout=5000', 'tests/a.test.ts']
  );

  assert.deepEqual(
    injectVitestTimeouts('/repo/node_modules/.bin/vitest', ['run', 'tests/a.test.ts'], {
      env: { CA_VITEST_TEARDOWN_TIMEOUT_MS: '12000', CA_VITEST_TEST_TIMEOUT_MS: '45000' },
    }),
    ['run', 'tests/a.test.ts', '--teardownTimeout=12000', '--testTimeout=45000']
  );

  // Non-vitest binaries are left unmodified.
  assert.deepEqual(injectVitestTimeouts('/usr/bin/node', ['-e', '1'], { env: {} }), ['-e', '1']);
});

test('createOutputTracker tracks in-flight and completed test files across ANSI Vitest output', () => {
  const tracker = createOutputTracker();
  tracker.feed('\x1b[32m✓\x1b[39m tests/unit/fast.test.ts (3 tests) 12ms\n');
  tracker.feed(' ❯ tests/unit/horseTournamentPredicateWiring.test.ts (1 test)\n');
  const snap1 = tracker.snapshot();
  assert.deepEqual(snap1.inFlight, ['tests/unit/horseTournamentPredicateWiring.test.ts']);
  assert.ok(snap1.recentFiles.includes('tests/unit/fast.test.ts'));
  assert.ok(snap1.recentFiles.includes('tests/unit/horseTournamentPredicateWiring.test.ts'));

  tracker.feed(' ✓ tests/unit/horseTournamentPredicateWiring.test.ts (1 test) 90ms\n');
  const snap2 = tracker.snapshot();
  assert.deepEqual(snap2.inFlight, []);
});

test('runWithStallGuard terminates an idle hung Vitest fork tree cleanly and names the hung test file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vitest-stall-idle-'));
  const childPidFile = join(dir, 'grandchild.pid');
  try {
    const out = bufferStream();
    const err = bufferStream();
    const script = `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
      fs.writeFileSync(${JSON.stringify(childPidFile)}, String(grandchild.pid));
      console.log(' ❯ tests/unit/horseTournamentPredicateWiring.test.ts');
      setInterval(() => {}, 10000);
    `;
    const result = await runWithStallGuard({
      command: process.execPath,
      args: ['-e', script],
      idleTimeoutMs: 400,
      maxDurationMs: 5_000,
      killGraceMs: 500,
      stdout: out.stream,
      stderr: err.stream,
    });

    assert.equal(result.code, STALL_EXIT_CODE);
    assert.equal(result.stalled, true);
    assert.equal(result.reason, 'output-inactivity');
    assert.match(err.text(), /\[vitest-stall-guard\] STALLED \(output-inactivity/);
    assert.match(err.text(), /tests\/unit\/horseTournamentPredicateWiring\.test\.ts/);

    const grandchildPid = Number(readFileSync(childPidFile, 'utf8').trim());
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 1);
    // Allow OS a brief beat to reap the terminated grandchild.
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(pidExists(grandchildPid), false, 'hung grandchild worker must be terminated');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runWithStallGuard enforces max-duration ceiling even when a wedged child keeps emitting noise', async () => {
  const out = bufferStream();
  const err = bufferStream();
  const result = await runWithStallGuard({
    command: process.execPath,
    args: ['-e', 'setInterval(() => console.log("still spinning tests/unit/noisy.test.ts"), 80)'],
    idleTimeoutMs: 5_000,
    maxDurationMs: 450,
    killGraceMs: 500,
    stdout: out.stream,
    stderr: err.stream,
  });

  assert.equal(result.code, STALL_EXIT_CODE);
  assert.equal(result.stalled, true);
  assert.equal(result.reason, 'max-duration-exceeded');
  assert.match(err.text(), /\[vitest-stall-guard\] STALLED \(max-duration-exceeded/);
  assert.match(err.text(), /tests\/unit\/noisy\.test\.ts/);
});

test('runWithStallGuard passes normal exit codes and stdout through untouched', async () => {
  const out = bufferStream();
  const err = bufferStream();
  const ok = await runWithStallGuard({
    command: process.execPath,
    args: ['-e', 'console.log("all green")'],
    idleTimeoutMs: 3_000,
    maxDurationMs: 5_000,
    stdout: out.stream,
    stderr: err.stream,
  });
  assert.equal(ok.code, 0);
  assert.equal(ok.stalled, false);
  assert.match(out.text(), /all green/);

  const fail = await runWithStallGuard({
    command: process.execPath,
    args: ['-e', 'process.exit(3)'],
    idleTimeoutMs: 3_000,
    maxDurationMs: 5_000,
    stdout: out.stream,
    stderr: err.stream,
  });
  assert.equal(fail.code, 3);
  assert.equal(fail.stalled, false);
});

test('push-lock reclaims abandoned ownerless lock dirs past EMPTY_LOCK_GRACE_MS while preserving fresh ones', () => {
  const BOOT = 1;
  const CLONE_GIT = '/bootdisk/club-arena/.git';
  const LOCK = `${CLONE_GIT}/ca-push-lock`;
  let clock = Date.parse('2026-12-02T18:00:00Z');
  const paths = new Set(['/', '/Volumes', CLONE_GIT, LOCK]);
  const files = new Map();
  const mtimes = new Map([[LOCK, clock - 5_000]]); // only 5s old -> not reclaimable yet
  const out = [];

  const deps = {
    gitCommonDir: () => CLONE_GIT,
    probe: { exists: (p) => paths.has(p), dev: () => BOOT, bootDev: BOOT },
    mkdir: (d) => {
      if (paths.has(d)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      paths.add(d);
      mtimes.set(d, clock);
    },
    writeFile: (f, s) => void files.set(f, s),
    readFile: (f) => {
      if (!files.has(f)) throw new Error('ENOENT');
      return files.get(f);
    },
    removeLock: (d) => {
      files.delete(`${d}/owner`);
      paths.delete(d);
      mtimes.delete(d);
    },
    statMtimeMs: (d) => mtimes.get(d) ?? null,
    pidAlive: () => true,
    now: () => new Date(clock),
    stdout: (s) => out.push(s),
  };

  assert.equal(
    runPushLock(['acquire', '--owner', 'lane-b push', '--pid', '200'], deps),
    1,
    'fresh ownerless lock dir inside grace period must not be stolen'
  );

  // Advance clock past EMPTY_LOCK_GRACE_MS: crashed mkdir orphan is reclaimed.
  clock += EMPTY_LOCK_GRACE_MS + 1_000;
  assert.equal(
    runPushLock(['acquire', '--owner', 'lane-b push', '--pid', '200'], deps),
    0,
    'abandoned ownerless lock dir past grace period must be reclaimed'
  );
  assert.match(files.get(`${LOCK}/owner`) ?? '', /lane-b push pid=200/);
});

test('isLiveNonZombiePid detects live current process and dead PIDs accurately', () => {
  assert.equal(isLiveNonZombiePid(process.pid), true);
  assert.equal(isLiveNonZombiePid(999_999_999), false);
});

test('pre-push hook and agent-push.sh wire vitest-stall-guard, bounded push timeout, and lock release on abort/timeout/SIGKILL', () => {
  const prePush = readFileSync(join(ROOT, '.husky/pre-push'), 'utf8');
  const agentPush = readFileSync(join(ROOT, 'scripts/agent-push.sh'), 'utf8');

  assert.match(prePush, /CA_VITEST_GUARD_CMD=\(node "\$CA_TREE_TOP\/scripts\/ops\/vitest-stall-guard\.mjs" --\)/);
  assert.equal(
    (prePush.match(/\$\{CA_VITEST_GUARD_CMD\[@\].*?"\$(?:SERVER_)?VITEST"/g) ?? []).length,
    5,
    'all 5 client and server Vitest invocations in .husky/pre-push must run under vitest-stall-guard'
  );
  assert.match(
    prePush,
    /\$\{CA_VITEST_GUARD_CMD\[@\].*?\} node --test --test-concurrency=4 \$NODE_TESTS/,
    'pre-push node --test invocation must also run under vitest-stall-guard'
  );

  assert.match(agentPush, /AGENT_PUSH_PUSH_TIMEOUT_SECONDS=\$\{AGENT_PUSH_PUSH_TIMEOUT_SECONDS:-1800\}/);
  assert.match(agentPush, /trap 'request_stop "push step exceeded .*?" 124' USR2/);
  assert.match(agentPush, /on_stop\(\) \{[\s\S]*?release_push_lock/);
  assert.match(agentPush, /if \[ -n "\$gone" \]; then[\s\S]*?push-lock\.mjs|if \[ -n "\$gone" \]; then[\s\S]*?\$PUSH_LOCK_JS" release --pid "\$MAIN_PID"/);
});

/**
 * Create an isolated push-lock wrapper that executes the real `runPushLock`
 * against a lock dir inside `dir` (off `/Volumes` virtually) so harness tests
 * work under any external-SSD `TMPDIR` and never contend with the host's live
 * `ca-push-lock` or `shepherd.lock`.
 */
function writeIsolatedPushLockShim(dir) {
  const shimPath = join(dir, 'isolated-push-lock.mjs');
  const pushLockUrl = new URL('../../scripts/ops/push-lock.mjs', import.meta.url).href;
  const virtualGitDir = '/isolated-boot-clone/.git';
  const virtualLockDir = `${virtualGitDir}/ca-push-lock`;
  const realLockDir = join(dir, 'ca-push-lock');

  writeFileSync(
    shimPath,
    `import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPushLock } from ${JSON.stringify(pushLockUrl)};

const VIRTUAL_LOCK = ${JSON.stringify(virtualLockDir)};
const REAL_LOCK = ${JSON.stringify(realLockDir)};
const mapPath = (p) => (p === VIRTUAL_LOCK ? REAL_LOCK : p.startsWith(VIRTUAL_LOCK + '/') ? REAL_LOCK + p.slice(VIRTUAL_LOCK.length) : p);

process.exitCode = runPushLock(process.argv.slice(2), {
  gitCommonDir: () => ${JSON.stringify(virtualGitDir)},
  probe: { exists: (p) => existsSync(mapPath(p)), dev: () => 1, bootDev: 1 },
  mkdir: (d) => mkdirSync(mapPath(d)),
  writeFile: (f, s) => writeFileSync(mapPath(f), s),
  readFile: (f) => readFileSync(mapPath(f), 'utf8'),
  removeLock: (d) => {
    const rd = mapPath(d);
    rmSync(join(rd, 'owner'), { force: true });
    rmdirSync(rd);
  },
  statMtimeMs: (d) => {
    try { return statSync(mapPath(d)).mtimeMs; } catch { return null; }
  },
  pidAlive: (pid) => {
    try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
  },
  now: () => new Date(),
  stdout: (s) => console.log(s),
  parentOf: () => null,
  sleep: () => {},
  gateState: () => ({ state: 'clear', output: 'clear' }),
});
`
  );
  return { shimPath, lockDir: realLockDir };
}

test('agent-push.sh releases ca-push-lock and terminates child tree when PHASE=push exceeds AGENT_PUSH_PUSH_TIMEOUT_SECONDS', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-push-timeout-'));
  try {
    const { shimPath, lockDir } = writeIsolatedPushLockShim(dir);
    const childPidFile = join(dir, 'hung-child.pid');

    const agentPushSrc = readFileSync(join(ROOT, 'scripts/agent-push.sh'), 'utf8');
    const watcherEnd = agentPushSrc.indexOf('\nWATCHER=$!\n');
    assert.ok(watcherEnd > 0, 'WATCHER=$! marker must exist in scripts/agent-push.sh');
    const preamble = agentPushSrc.slice(0, watcherEnd + '\nWATCHER=$!\n'.length);

    const harness = join(dir, 'timeout-harness.sh');
    writeFileSync(
      harness,
      [
        preamble,
        `PUSH_LOCK_JS=${JSON.stringify(shimPath)}`,
        'PUSH_LOCK_TAKEN=1',
        'node "$PUSH_LOCK_JS" acquire --owner "test-timeout push of branch sha" --pid "$MAIN_PID" >/dev/null',
        'PHASE=push',
        `owned node -e 'require("node:fs").writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid)); setTimeout(() => process.exit(0), 60000);'`,
      ].join('\n'),
      { mode: 0o755 }
    );

    const run = spawnSync('bash', [harness], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        AGENT_PUSH_DETACHED: '1',
        AGENT_PUSH_PUSH_TIMEOUT_SECONDS: '2',
        TMPDIR: dir,
      },
    });

    assert.equal(run.status, 124, `expected timeout exit 124, got ${run.status}: ${run.stderr}`);
    assert.match(run.stderr, /STOPPED: push step exceeded 2s timeout/);
    assert.equal(existsSync(lockDir), false, `ca-push-lock must be released on push timeout: ${run.stderr}`);

    const childPid = Number(readFileSync(childPidFile, 'utf8').trim());
    assert.equal(pidExists(childPid), false, 'hung child process must be terminated on timeout');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('agent-push.sh releases ca-push-lock and terminates child tree immediately on SIGTERM abort', async () => {
  const { spawn } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'agent-push-sigterm-'));
  let proc;
  let childPid = null;
  try {
    const { shimPath, lockDir } = writeIsolatedPushLockShim(dir);
    const childPidFile = join(dir, 'child.pid');

    const agentPushSrc = readFileSync(join(ROOT, 'scripts/agent-push.sh'), 'utf8');
    const watcherEnd = agentPushSrc.indexOf('\nWATCHER=$!\n');
    const preamble = agentPushSrc.slice(0, watcherEnd + '\nWATCHER=$!\n'.length);

    const harness = join(dir, 'sigterm-harness.sh');
    writeFileSync(
      harness,
      [
        preamble,
        `PUSH_LOCK_JS=${JSON.stringify(shimPath)}`,
        'PUSH_LOCK_TAKEN=1',
        'node "$PUSH_LOCK_JS" acquire --owner "test-sigterm push of branch sha" --pid "$MAIN_PID" >/dev/null',
        'PHASE=push',
        `owned node -e 'require("node:fs").writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid)); setTimeout(() => process.exit(0), 60000);'`,
      ].join('\n'),
      { mode: 0o755 }
    );

    proc = spawn('bash', [harness], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AGENT_PUSH_DETACHED: '1',
        AGENT_PUSH_PUSH_TIMEOUT_SECONDS: '30',
        TMPDIR: dir,
      },
    });
    let stderr = '';
    proc.stderr.on('data', (c) => {
      stderr += String(c);
    });

    // Wait until the lock and child PID exist.
    const waitDeadline = Date.now() + 20_000;
    while (Date.now() < waitDeadline && (!existsSync(lockDir) || !existsSync(childPidFile))) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(existsSync(lockDir), true, `lock should be held while child runs (${stderr})`);
    assert.equal(existsSync(childPidFile), true, `child should have started (${stderr})`);

    childPid = Number(readFileSync(childPidFile, 'utf8').trim());
    proc.kill('SIGTERM');

    const code = await new Promise((resolveExit) => proc.on('close', (c) => resolveExit(c)));
    assert.equal(code, 143, `expected exit 143 on SIGTERM, got ${code}: ${stderr}`);
    assert.match(stderr, /STOPPED: received SIGTERM/);
    assert.equal(existsSync(lockDir), false, `ca-push-lock must be released on SIGTERM abort (${stderr})`);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(pidExists(childPid), false, 'child process must be terminated on SIGTERM abort');
  } finally {
    if (proc && proc.exitCode === null) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore
      }
    }
    if (childPid && pidExists(childPid)) {
      try {
        process.kill(childPid, 'SIGKILL');
      } catch {
        // Ignore
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
