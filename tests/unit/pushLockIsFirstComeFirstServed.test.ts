/**
 * The clone push lock serves its waiters in arrival order (2026-12-03).
 *
 * Before this, every waiter in `push-lock.mjs wait-acquire` polled the lock and whoever polled first after
 * a release took it. On 2026-12-02 one lane's push waited its whole 60-minute budget on the Ops Mac while
 * later arrivals went ahead of it, and agent-push.sh exited 4 with nothing pushed. A waiter now takes a
 * ticket in <git common dir>/ca-push-queue and only the head of the line may take a free lock. These tests
 * pin: the order is honoured, a dead or expired waiter is skipped, a lone waiter is never delayed, and a
 * push the lock is already held for (re-entrant) never queues. See scripts/ops/push-lock.mjs.
 */
import { describe, expect, it } from 'vitest';
import { formatLockOwner } from '../../scripts/ops/drive-loss-lib.mjs';
import {
  PUSH_QUEUE_NAME,
  parseTicketName,
  runPushLock,
  ticketName,
} from '../../scripts/ops/push-lock.mjs';

const CLONE_GIT = '/bootdisk/dev/club-arena/.git';
const LOCK = `${CLONE_GIT}/ca-push-lock`;
const QUEUE = `${CLONE_GIT}/${PUSH_QUEUE_NAME}`;
const BRANCH = 'agent/lane/fix/x';
const HEAD = 'a'.repeat(40);
const T0 = Date.parse('2026-12-03T06:00:00Z');

/** A fake machine with no old SSD1 lock: a path set, a file map, a clock every sleep advances. */
function world({
  alive = [] as number[],
  tree = {} as Record<number, number>,
  onSleep = (_n: number) => {},
} = {}) {
  const paths = new Set<string>(['/', CLONE_GIT]);
  const files = new Map<string, string>();
  const out: string[] = [];
  let clock = T0;
  let sleeps = 0;
  const deps = {
    gitCommonDir: () => CLONE_GIT,
    probe: { exists: (p: string) => paths.has(p), dev: () => 1, bootDev: 1 },
    mkdir: (d: string) => {
      if (paths.has(d)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      paths.add(d);
    },
    mkdirp: (d: string) => void paths.add(d),
    listDir: (d: string) =>
      [...files.keys()]
        .filter((f) => f.startsWith(`${d}/`) && !f.slice(d.length + 1).includes('/'))
        .map((f) => f.slice(d.length + 1)),
    removeFile: (f: string) => void files.delete(f),
    writeFile: (f: string, s: string) => void files.set(f, s),
    readFile: (f: string) => {
      if (!files.has(f)) throw new Error('ENOENT');
      return files.get(f) as string;
    },
    removeLock: (d: string) => {
      files.delete(`${d}/owner`);
      paths.delete(d);
    },
    pidAlive: (pid: number) => alive.includes(pid),
    now: () => new Date(clock),
    stdout: (s: string) => out.push(s),
    parentOf: (pid: number) => tree[pid] ?? null,
    sleep: (ms: number) => {
      sleeps += 1;
      clock += ms;
      onSleep(sleeps);
    },
    gateState: () => ({ state: 'clear', output: 'clear' }),
  };
  const hold = (pid: number, who = `lane-${pid} push of other/branch ${'c'.repeat(40)}`) => {
    paths.add(LOCK);
    files.set(
      `${LOCK}/owner`,
      formatLockOwner({ owner: who, pid, nowIso: '2026-12-03T05:59:00Z' })
    );
  };
  const enqueue = (pid: number, atMs: number, expiresAtMs = atMs + 3_600_000) =>
    files.set(
      `${QUEUE}/${ticketName(atMs, pid)}`,
      JSON.stringify({ pid, owner: `lane-${pid} push`, expiresAtMs })
    );
  const tickets = () => deps.listDir(QUEUE).sort();
  return {
    deps,
    out,
    hold,
    enqueue,
    tickets,
    sleeps: () => sleeps,
    owner: () => files.get(`${LOCK}/owner`) ?? null,
    held: () => paths.has(LOCK),
  };
}

const waitAcquire = (pid: number, waitSeconds = 600) => [
  'wait-acquire',
  '--owner',
  `agent-push.sh push of ${BRANCH} ${HEAD}`,
  '--pid',
  String(pid),
  '--branch',
  BRANCH,
  '--head',
  HEAD,
  '--wait-seconds',
  String(waitSeconds),
  '--poll-seconds',
  '10',
];

describe('push-lock.mjs wait-acquire is first come, first served', () => {
  it('ticket names sort in arrival order and parse back', () => {
    const a = ticketName(T0, 99999);
    const b = ticketName(T0 + 1, 2);
    expect(a < b).toBe(true);
    expect(parseTicketName(a)).toEqual({ ms: T0, pid: 99999 });
    expect(parseTicketName('owner')).toBeNull();
    expect(parseTicketName('.DS_Store')).toBeNull();
  });

  it('a lone waiter takes a free lock at once and leaves the line', () => {
    const w = world({ alive: [300] });
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    expect(w.sleeps()).toBe(0);
    expect(w.owner()).toContain('pid=300');
    expect(w.tickets()).toEqual([]);
  });

  it('honours arrival order: a free lock goes to the earlier waiter, never to a later poller', () => {
    // 400 arrived a second before 300; 999 holds the lock and releases it during 300's first sleep.
    let lockFreeWhile400Ahead = false;
    const w = world({
      alive: [300, 400, 999],
      onSleep: (n) => {
        if (n === 1) w.deps.removeLock(LOCK); // 999 releases
        if (n === 2) {
          // 300 polled once with the lock free and 400 ahead: it must not have taken it.
          lockFreeWhile400Ahead = !w.held();
          // 400 (head of the line) takes it on its own poll and leaves the line.
          w.hold(400, `agent-push.sh push of agent/lane-400/fix/y ${'d'.repeat(40)}`);
          w.deps.removeFile(`${QUEUE}/${ticketName(T0 - 1000, 400)}`);
        }
        if (n === 4) w.deps.removeLock(LOCK); // 400 releases
      },
    });
    w.hold(999);
    w.enqueue(400, T0 - 1000);
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    expect(lockFreeWhile400Ahead).toBe(true);
    expect(w.sleeps()).toBe(4);
    expect(w.owner()).toContain('pid=300');
    expect(w.out.join('\n')).toContain(
      'waiting in line behind 1 earlier push, next: lane-400 push'
    );
    expect(w.tickets()).toEqual([]);
  });

  it('a later arrival does not hold back the head of the line', () => {
    const w = world({ alive: [300, 500] });
    w.enqueue(500, T0 + 5000);
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    expect(w.sleeps()).toBe(0);
    expect(w.tickets()).toEqual([ticketName(T0 + 5000, 500)]);
  });

  it('a waiter whose pid is gone is skipped and its ticket removed: a crash never blocks the line', () => {
    const w = world({ alive: [300] });
    w.enqueue(400, T0 - 60_000); // 400 crashed while waiting
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    expect(w.sleeps()).toBe(0);
    expect(w.owner()).toContain('pid=300');
    expect(w.tickets()).toEqual([]);
  });

  it('a ticket that outlived its wait budget is skipped even when its pid is alive (pid reuse)', () => {
    const w = world({ alive: [300, 400] });
    w.enqueue(400, T0 - 7_200_000, T0 - 1);
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    expect(w.sleeps()).toBe(0);
    expect(w.tickets()).toEqual([]);
  });

  it('an unreadable ticket gets a short grace to be written, then is skipped', () => {
    const w = world({ alive: [300, 400] });
    w.deps.writeFile(`${QUEUE}/${ticketName(T0 - 1000, 400)}`, '{"pid":4');
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    // Inside the 30 s grace it still counts as ahead; after it, it is dropped and 300 proceeds.
    expect(w.sleeps()).toBe(3);
    expect(w.tickets()).toEqual([]);
  });

  it('a waiter that runs out of budget leaves the line and takes nothing', () => {
    const w = world({ alive: [300, 999] });
    w.hold(999);
    expect(runPushLock(waitAcquire(300, 30), w.deps)).toBe(1);
    expect(w.owner()).toContain('pid=999');
    expect(w.tickets()).toEqual([]);
    expect(w.out.join('\n')).toContain('Nothing was taken or stolen');
  });

  it('a push the lock is already held for never queues, even behind a live earlier ticket', () => {
    // wrapper 100 holds the lock; agent-push.sh 300 runs under it.
    const w = world({ alive: [100, 300, 400], tree: { 300: 100, 100: 1 } });
    w.hold(100);
    w.enqueue(400, T0 - 1000);
    expect(runPushLock(waitAcquire(300), w.deps)).toBe(0);
    expect(w.sleeps()).toBe(0);
    expect(w.owner()).toContain('pid=100');
    expect(w.out.join('\n')).toContain('already held for this push');
  });

  it('status lists the line in order', () => {
    const w = world({ alive: [400, 500, 999] });
    w.hold(999);
    w.enqueue(500, T0 - 500);
    w.enqueue(400, T0 - 1000);
    expect(runPushLock(['status'], w.deps)).toBe(1);
    const log = w.out.join('\n');
    expect(log.indexOf('line 1: lane-400 push')).toBeGreaterThan(-1);
    expect(log.indexOf('line 2: lane-500 push')).toBeGreaterThan(log.indexOf('line 1:'));
  });
});
