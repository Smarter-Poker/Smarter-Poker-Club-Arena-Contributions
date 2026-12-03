#!/usr/bin/env node
// THE ONE PUSH LOCK, at a place no external drive can take away.
//
//   node scripts/ops/push-lock.mjs path
//   node scripts/ops/push-lock.mjs status
//   node scripts/ops/push-lock.mjs acquire --owner "<lane and session> push of <branch> <sha>" --pid <wrapper pid>
//   node scripts/ops/push-lock.mjs release --pid <wrapper pid>
//   node scripts/ops/push-lock.mjs wait-acquire --owner "<who> push of <branch> <sha>" --pid <pid> \
//        --branch <branch> --head <sha> [--wait-seconds 3600] [--poll-seconds 10] [--gate-script <py>]
//
// The lock is the directory <git common dir>/ca-push-lock of the shared clone: every worktree of the clone
// resolves the same path with `git rev-parse --git-common-dir`, and it is on the boot disk beside the object
// store every push already needs, so losing SSD1 or SSD2 cannot remove it or split the lanes onto two locks.
//
// acquire never waits: exit 0 = you hold it, exit 1 = somebody else does (the holder is printed), exit 2 =
// it could not be evaluated. A wrapper loops on exit 1 with its own load and gate checks, as before.
//
// Transition: while the old lock's drive is mounted, acquire also takes
// /Volumes/SmarterWork/agent-work/shared-capacity/hs-locks-01UxDLnM4/shepherd.lock (first), and treats one
// held by an old wrapper as held. So a lane on this helper and a lane on an old wrapper still exclude each
// other. When that drive is not mounted the old lock cannot be held by anyone and is ignored.
//
// A lock whose recorded wrapper pid no longer exists is taken over (only locks this helper wrote carry a
// pid). That is evaluated inside acquire, at the moment it matters; nothing watches or sweeps.
//
// RE-ENTRANT (2026-11-26). scripts/agent-push.sh now takes this lock itself for every push to GitHub, and
// most pushes run under a lane wrapper that already holds it (or holds only the old SSD1 lock). A lock held
// on behalf of this push is not taken twice and never waited for: its holder pid is --pid or an ancestor of
// --pid (walked with `ps -o ppid= -p`), or its owner line says it is pushing exactly --branch at --head (the
// hd-* wrappers record no pid). acquire then takes only what is free, so the clone lock is always held for
// the push, and release --pid drops only what this pid itself took.
//
// wait-acquire is acquire in a bounded loop for scripts/agent-push.sh: exit 0 = held for this push (taken
// or re-entrant), exit 1 = still busy after --wait-seconds (nothing taken, nothing stolen), exit 2 = could
// not be evaluated. With --gate-script it first asks scripts/ops/core-gate-running.py whether the PLO core
// gate is running; exit 0 (running) and anything but exit 1 (clear), an unreadable inbox included, are
// busy: an unreadable inbox is never read as clear.
//
// FIRST COME, FIRST SERVED (2026-12-03). wait-acquire used to be a free-for-all: every waiter polled, and
// whichever polled first after a release won, so on 2026-12-02 one push waited its whole 60-minute budget
// while later arrivals went ahead of it (exit 4). A waiter now enters a line first: one ticket file in
// <git common dir>/ca-push-queue, named by arrival time (ms, zero padded) and pid, so the names sort in
// arrival order. Only the waiter whose ticket heads the line may take a free lock; the others wait behind
// it. A ticket whose waiter pid is gone (crashed, killed) or that has outlived its own wait budget is
// skipped and removed at the moment the line is read, so a dead waiter never blocks the line and nothing
// watches or sweeps. A waiter alone in the line takes a free lock on its first attempt, with no delay, and
// a push the lock is already held for (re-entrant, above) never queues. The ticket is removed when
// wait-acquire returns, whatever it returns. The plain `acquire` (old wrappers that loop on it) does not
// queue and is unchanged.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  formatLockOwner,
  heldForThisPush,
  legacyPushLockDir,
  lockIsReclaimable,
  parseLockOwner,
  pushLockDir,
} from './drive-loss-lib.mjs';
import { fsDriveProbe } from './fs-drive-probe.mjs';

function readOwner(deps, dir) {
  try {
    return deps.readFile(join(dir, 'owner'));
  } catch {
    return null;
  }
}

/**
 * An ownerless lock directory (process killed between `mkdir` and `writeFile`)
 * older than this grace period is reclaimed instead of wedging all lanes forever.
 */
export const EMPTY_LOCK_GRACE_MS = 30_000;

/**
 * If a process crashes while holding the `.reclaim` sidecar directory during
 * stale-lock reclamation, another lane may clear `.reclaim` after this grace period.
 */
export const RECLAIM_LOCK_STALE_MS = 30_000;

/**
 * Check whether `pid` is alive and NOT a zombie awaiting parent reap.
 * `process.kill(pid, 0)` returns success on zombies; checking `ps -o stat=`
 * ensures a crashed/killed zombie wrapper never holds `ca-push-lock`.
 */
export function isLiveNonZombiePid(pid) {
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err.code !== 'EPERM') return false;
  }
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  if (r.status === 0) {
    const stat = String(r.stdout ?? '').trim();
    if (stat && stat.includes('Z')) return false;
  }
  return true;
}

function isOlderThan(deps, dir, graceMs) {
  if (typeof deps.statMtimeMs !== 'function') return false;
  const mtimeMs = deps.statMtimeMs(dir);
  return (
    typeof mtimeMs === 'number' &&
    Number.isFinite(mtimeMs) &&
    deps.now().getTime() - mtimeMs >= graceMs
  );
}

function safeRemoveLock(deps, dir) {
  try {
    deps.removeLock(dir);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

function tryAcquireReclaim(deps, reclaimDir) {
  for (let i = 0; i < 2; i += 1) {
    try {
      deps.mkdir(reclaimDir);
      return true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      if (i === 0 && isOlderThan(deps, reclaimDir, RECLAIM_LOCK_STALE_MS)) {
        safeRemoveLock(deps, reclaimDir);
        continue;
      }
      return false;
    }
  }
  return false;
}

/**
 * mkdir is the atomic test-and-set. Returns { state: 'taken' } when this call took it, { state: 'ours' }
 * when it is already held for this push (see heldForThisPush), else { state: 'held', holder }.
 */
function takeDir(deps, dir, ownerLine, self) {
  const reclaimDir = `${dir}.reclaim`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      deps.mkdir(dir);
      deps.writeFile(join(dir, 'owner'), ownerLine);
      return { state: 'taken' };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const holder = readOwner(deps, dir);
      if (holder !== null && heldForThisPush(holder, self)) return { state: 'ours', holder };
      const maybeReclaimable =
        (holder !== null && lockIsReclaimable(holder, deps.pidAlive)) ||
        (holder === null && isOlderThan(deps, dir, EMPTY_LOCK_GRACE_MS));

      if (attempt < 2 && maybeReclaimable) {
        if (!tryAcquireReclaim(deps, reclaimDir)) {
          const latest = readOwner(deps, dir);
          if (latest !== null && heldForThisPush(latest, self)) {
            return { state: 'ours', holder: latest };
          }
          return { state: 'held', holder: latest ?? holder ?? '(held; reclaim in progress)' };
        }
        let shouldRetry = false;
        try {
          // Re-check owner and mtime while holding `.reclaim` so two concurrent reclaimers
          // never delete a freshly acquired live lock (TOCTOU fix).
          const currentHolder = readOwner(deps, dir);
          if (currentHolder !== null && heldForThisPush(currentHolder, self)) {
            return { state: 'ours', holder: currentHolder };
          }
          const stillReclaimable =
            (currentHolder !== null && lockIsReclaimable(currentHolder, deps.pidAlive)) ||
            (currentHolder === null && isOlderThan(deps, dir, EMPTY_LOCK_GRACE_MS));
          if (stillReclaimable) {
            safeRemoveLock(deps, dir);
            try {
              deps.mkdir(dir);
              deps.writeFile(join(dir, 'owner'), ownerLine);
              return { state: 'taken' };
            } catch (mkdirErr) {
              if (mkdirErr?.code !== 'EEXIST') throw mkdirErr;
              shouldRetry = true;
            }
          } else if (
            currentHolder === null &&
            typeof deps.probe?.exists === 'function' &&
            !deps.probe.exists(dir)
          ) {
            shouldRetry = true;
          } else {
            return {
              state: 'held',
              holder: currentHolder ?? '(held; owner file not written yet)',
            };
          }
        } finally {
          safeRemoveLock(deps, reclaimDir);
        }
        if (shouldRetry) continue;
      }
      return { state: 'held', holder: holder ?? '(held; owner file not written yet)' };
    }
  }
  return { state: 'held', holder: '(held)' };
}

function dropDir(deps, dir, pid) {
  const holder = readOwner(deps, dir);
  if (holder === null || parseLockOwner(holder).pid !== pid) return false;
  return safeRemoveLock(deps, dir);
}

/** The line of waiters lives beside the lock, in the same git common directory. */
export const PUSH_QUEUE_NAME = 'ca-push-queue';

/** A ticket name: arrival ms (zero padded so names sort in arrival order), then the waiter pid. */
export function ticketName(nowMs, pid) {
  return `${String(Math.floor(nowMs)).padStart(15, '0')}-${pid}`;
}

/** { ms, pid } from a ticket name, or null for a file that is not a ticket. */
export function parseTicketName(name) {
  const m = /^(\d{15})-(\d+)$/.exec(String(name));
  return m ? { ms: Number(m[1]), pid: Number(m[2]) } : null;
}

/**
 * The line, oldest first, after removing every ticket that can no longer be served: its waiter pid is
 * gone, or it outlived the wait budget it recorded (an unreadable ticket gets EMPTY_LOCK_GRACE_MS after
 * its arrival to finish being written, then counts as expired). Returns [{ name, owner }].
 */
export function readQueue(deps, queueDir) {
  const now = deps.now().getTime();
  const live = [];
  const names = deps
    .listDir(queueDir)
    .map((name) => ({ name, t: parseTicketName(name) }))
    .filter(({ t }) => t !== null)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const { name, t } of names) {
    let body = null;
    try {
      body = JSON.parse(deps.readFile(join(queueDir, name)));
    } catch {
      body = null;
    }
    const expiresAt =
      body && Number.isFinite(body.expiresAtMs) ? body.expiresAtMs : t.ms + EMPTY_LOCK_GRACE_MS;
    if (!deps.pidAlive(t.pid) || now > expiresAt) {
      deps.removeFile(join(queueDir, name));
      continue;
    }
    live.push({
      name,
      owner: body && typeof body.owner === 'string' ? body.owner : `pid ${t.pid}`,
    });
  }
  return live;
}

export function runPushLock(argv, deps) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--') || rest[i + 1] === undefined) {
      throw new Error(`bad argument "${rest[i]}"`);
    }
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  const lock = pushLockDir(deps.gitCommonDir());
  const legacy = legacyPushLockDir(deps.probe);

  if (command === 'path') {
    deps.stdout(lock);
    return 0;
  }
  if (command === 'status') {
    const holders = [lock, legacy].filter(Boolean).map((d) => [d, readOwner(deps, d)]);
    const held = holders.filter(([d, o]) => o !== null || deps.probe.exists(d));
    if (held.length === 0) deps.stdout('push lock: free');
    for (const [d, o] of held) deps.stdout(`push lock HELD at ${d}: ${(o ?? '?').trim()}`);
    if (!legacy)
      deps.stdout('push lock: the old lock drive is not mounted; only the clone lock counts');
    if (deps.listDir) {
      const line = readQueue(deps, join(dirname(lock), PUSH_QUEUE_NAME));
      line.forEach((t, i) => deps.stdout(`push lock line ${i + 1}: ${t.owner} (${t.name})`));
    }
    return held.length === 0 ? 0 : 1;
  }
  const pid = Number(flags.pid);
  const self = {
    pid,
    parentOf: deps.parentOf ?? (() => null),
    branch: flags.branch,
    head: flags.head,
  };
  /** One attempt: { code: 0 | 1, message }. Takes only what is free; holds nothing when it reports 1. */
  const acquireOnce = () => {
    const ownerLine = formatLockOwner({
      owner: flags.owner,
      pid,
      nowIso: deps.now().toISOString(),
    });
    const old = legacy ? takeDir(deps, legacy, ownerLine, self) : null;
    if (old && old.state === 'held') {
      return { code: 1, message: `push lock held (old lock): ${old.holder.trim()}` };
    }
    const cur = takeDir(deps, lock, ownerLine, self);
    if (cur.state === 'held') {
      if (old && old.state === 'taken') dropDir(deps, legacy, pid);
      return { code: 1, message: `push lock held: ${cur.holder.trim()}` };
    }
    const states = [cur, old].filter(Boolean).map((r) => r.state);
    if (states.every((st) => st === 'ours')) {
      return {
        code: 0,
        message: `push lock already held for this push (${cur.holder.trim()}); not taken again`,
      };
    }
    const how =
      cur.state === 'ours' ? 'already held for this push' : `acquired at ${lock} for pid ${pid}`;
    const oldHow = !old
      ? ''
      : old.state === 'ours'
        ? '; old lock already held for this push'
        : ' (and the old lock)';
    return { code: 0, message: `push lock ${how}${oldHow}` };
  };
  if (command === 'acquire') {
    const r = acquireOnce();
    deps.stdout(r.message);
    return r.code;
  }
  if (command === 'wait-acquire') {
    if (!Number.isInteger(pid) || pid <= 1) throw new Error('wait-acquire needs --pid <pid>');
    const waitSeconds = Number(flags['wait-seconds'] ?? 3600);
    const pollSeconds = Number(flags['poll-seconds'] ?? 10);
    if (!(waitSeconds >= 0) || !(pollSeconds > 0))
      throw new Error('bad --wait-seconds/--poll-seconds');
    const started = deps.now().getTime();
    // Enter the line (see FIRST COME, FIRST SERVED above). A fake world without a directory listing
    // has no line; the real one always has.
    const queueDir = deps.listDir ? join(dirname(lock), PUSH_QUEUE_NAME) : null;
    let ticket = null;
    if (queueDir) {
      deps.mkdirp(queueDir);
      ticket = ticketName(started, pid);
      deps.writeFile(
        join(queueDir, ticket),
        JSON.stringify({
          pid,
          owner: String(flags.owner ?? '').trim(),
          enteredAt: new Date(started).toISOString(),
          // The budget plus two polls: past this the waiter has given up, whatever its pid says.
          expiresAtMs: started + (waitSeconds + 2 * pollSeconds) * 1000,
        })
      );
    }
    const leaveLine = () => {
      if (ticket) deps.removeFile(join(queueDir, ticket));
      ticket = null;
    };
    const alreadyOurs = () =>
      [lock, legacy].filter(Boolean).some((d) => {
        const holder = readOwner(deps, d);
        return holder !== null && heldForThisPush(holder, self);
      });
    const waitInLine = () => {
      let lastLog = null;
      for (;;) {
        let reason;
        const gate = flags['gate-script'] ? deps.gateState(flags['gate-script']) : null;
        const ahead =
          queueDir && !alreadyOurs()
            ? readQueue(deps, queueDir).filter((t) => t.name < ticket)
            : [];
        if (gate && gate.state === 'running') {
          reason = `the PLO core gate is running (${gate.output})`;
        } else if (gate && gate.state !== 'clear') {
          reason = `the core gate could not be confirmed clear, treated as busy (${gate.output})`;
        } else if (ahead.length > 0) {
          reason = `waiting in line behind ${ahead.length} earlier push${ahead.length === 1 ? '' : 'es'}, next: ${ahead[0].owner}`;
        } else {
          const r = acquireOnce();
          if (r.code === 0) {
            deps.stdout(r.message);
            return 0;
          }
          reason = r.message;
        }
        const waited = Math.floor((deps.now().getTime() - started) / 1000);
        if (waited >= waitSeconds) {
          deps.stdout(
            `push lock: still busy after ${waited}s (limit ${waitSeconds}s): ${reason}. Nothing was taken or stolen.`
          );
          return 1;
        }
        if (lastLog === null || waited - lastLog >= 60) {
          deps.stdout(`push lock: waiting (${waited}s of ${waitSeconds}s): ${reason}`);
          lastLog = waited;
        }
        deps.sleep(pollSeconds * 1000);
      }
    };
    try {
      return waitInLine();
    } finally {
      leaveLine();
    }
  }
  if (command === 'release') {
    if (!Number.isInteger(pid) || pid <= 1) throw new Error('release needs --pid <wrapper pid>');
    const a = dropDir(deps, lock, pid);
    const b = legacy ? dropDir(deps, legacy, pid) : false;
    deps.stdout(a || b ? 'push lock released' : 'push lock: nothing held by this pid');
    return 0;
  }
  throw new Error(
    `unknown subcommand "${command}". Expected: path, status, acquire, wait-acquire, release`
  );
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    process.exitCode = runPushLock(process.argv.slice(2), {
      gitCommonDir: () => {
        const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
          encoding: 'utf8',
        });
        if (r.status !== 0) throw new Error('not inside a git worktree of the shared clone');
        return r.stdout.trim();
      },
      probe: fsDriveProbe(),
      mkdir: (d) => mkdirSync(d),
      mkdirp: (d) => mkdirSync(d, { recursive: true }),
      listDir: (d) => {
        try {
          return readdirSync(d);
        } catch {
          return [];
        }
      },
      removeFile: (f) => rmSync(f, { force: true }),
      writeFile: (f, s) => writeFileSync(f, s),
      readFile: (f) => readFileSync(f, 'utf8'),
      removeLock: (d) => {
        rmSync(join(d, 'owner'), { force: true });
        try {
          rmdirSync(d);
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
        }
      },
      statMtimeMs: (d) => {
        try {
          return statSync(d).mtimeMs;
        } catch {
          return null;
        }
      },
      pidAlive: isLiveNonZombiePid,
      now: () => new Date(),
      stdout: (s) => console.log(s),
      // One `ps -o ppid= -p` per step up the tree; never a whole-table listing.
      parentOf: (p) => {
        const r = spawnSync('ps', ['-o', 'ppid=', '-p', String(p)], { encoding: 'utf8' });
        const n = Number(String(r.stdout ?? '').trim());
        return r.status === 0 && Number.isInteger(n) && n > 0 ? n : null;
      },
      sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
      gateState: (script) => {
        const r = spawnSync('python3', [script], { encoding: 'utf8' });
        const output = `${String(r.stdout ?? '').trim()} ${String(r.stderr ?? '').trim()}`.trim();
        if (r.status === 0) return { state: 'running', output };
        if (r.status === 1) return { state: 'clear', output };
        return {
          state: 'unreadable',
          output: output || `core-gate-running.py exited ${r.status ?? r.signal ?? r.error?.code}`,
        };
      },
    });
  } catch (err) {
    console.error(`[push-lock] ${err.message}`);
    process.exitCode = 2;
  }
}
