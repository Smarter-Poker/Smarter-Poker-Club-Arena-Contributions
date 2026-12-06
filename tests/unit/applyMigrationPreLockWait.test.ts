import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error plain ESM helper shared with scripts/ci/apply-recorded-migration.mjs
import {
  PRE_DDL_LOCK_MAX_CHECKS,
  PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS,
  PRE_DDL_LOCK_INTERVAL_MS,
  PRE_DDL_LOCK_CHECK_SQL,
  LOCK_TIMEOUT_RETRY_BACKOFFS_MS,
  LOCK_TIMEOUT_MAX_RETRIES,
  extractLockTargetTables,
  isAutovacuumMaintenanceBlocker,
  isRetryableLockTimeoutError,
  waitForPreDdlLocks,
  executeWithLockTimeoutRetry,
} from '../../scripts/ci/migration-pre-lock-wait.mjs';

const ROOT = resolve(__dirname, '../..');
const installer = readFileSync(resolve(ROOT, 'scripts/ci/apply-recorded-migration.mjs'), 'utf8');

const ENV_KEYS = [
  'APPLY_PRE_DDL_LOCK_MAX_CHECKS',
  'APPLY_PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS',
  'APPLY_PRE_DDL_LOCK_INTERVAL_MS',
  'APPLY_LOCK_TIMEOUT_RETRY_BACKOFFS_MS',
  'APPLY_LOCK_TIMEOUT_MAX_RETRIES',
] as const;

afterEach(() => {
  vi.useRealTimers();
  for (const k of ENV_KEYS) delete process.env[k];
});

describe('pre-DDL transient lock-contention backoff', () => {
  it('enforces bounded wait constants (3x5s = 15s fast, 36x5s = 180s autovacuum) and read-only lock inspection SQL', () => {
    expect(PRE_DDL_LOCK_MAX_CHECKS).toBe(3);
    expect(PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS).toBe(36);
    expect(PRE_DDL_LOCK_INTERVAL_MS).toBe(5_000);
    expect(PRE_DDL_LOCK_MAX_CHECKS * PRE_DDL_LOCK_INTERVAL_MS).toBe(15_000);
    expect(PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS * PRE_DDL_LOCK_INTERVAL_MS).toBe(180_000);
    expect(LOCK_TIMEOUT_RETRY_BACKOFFS_MS).toEqual([10_000, 20_000]);
    expect(LOCK_TIMEOUT_MAX_RETRIES).toBe(2);

    expect(PRE_DDL_LOCK_CHECK_SQL.trim()).toMatch(/^SELECT\b/i);
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('pg_catalog.pg_locks');
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('pg_catalog.pg_stat_activity');
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('AccessExclusiveLock');
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('ShareLock');
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('ExclusiveLock');
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('to prevent wraparound');
    expect(PRE_DDL_LOCK_CHECK_SQL).toContain('AS query');
    const sqlWithoutLiterals = PRE_DDL_LOCK_CHECK_SQL.replace(/'(?:[^']|'')*'/g, "''");
    expect(sqlWithoutLiterals).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|ALTER|DROP|LOCK\s+TABLE|pg_terminate_backend|pg_cancel_backend)\b/i
    );
  });

  it('classifies autovacuum and VACUUM/ANALYZE ShareUpdateExclusiveLock blockers accurately', () => {
    expect(
      isAutovacuumMaintenanceBlocker({
        mode: 'ShareUpdateExclusiveLock',
        backend_type: 'autovacuum worker',
        query: 'autovacuum: VACUUM public.chip_ledger',
      })
    ).toBe(true);
    expect(
      isAutovacuumMaintenanceBlocker({
        mode: 'ShareUpdateExclusiveLock',
        backend_type: 'client backend',
        query: '  VACUUM (ANALYZE) public.chip_ledger',
      })
    ).toBe(true);
    expect(
      isAutovacuumMaintenanceBlocker({
        mode: 'ShareUpdateExclusiveLock',
        backend_type: 'client backend',
        query: 'ANALYZE public.profiles',
      })
    ).toBe(true);
    // Stronger lock modes never qualify for expanded autovacuum wait
    expect(
      isAutovacuumMaintenanceBlocker({
        mode: 'AccessExclusiveLock',
        backend_type: 'autovacuum worker',
        query: 'autovacuum: VACUUM public.chip_ledger',
      })
    ).toBe(false);
    // Non-maintenance DDL / gameplay blockers never qualify
    expect(
      isAutovacuumMaintenanceBlocker({
        mode: 'ShareUpdateExclusiveLock',
        backend_type: 'client backend',
        query: 'ALTER TABLE public.chip_ledger ADD COLUMN x int',
      })
    ).toBe(false);
    expect(
      isAutovacuumMaintenanceBlocker({
        mode: 'ExclusiveLock',
        backend_type: 'client backend',
        query: 'SELECT * FROM public.chip_ledger FOR UPDATE',
      })
    ).toBe(false);
  });

  it('extracts target tables from table-altering/locking DDL while ignoring comments and function bodies', () => {
    const sql = `
-- ALTER TABLE public.commented_out ADD COLUMN x int;
BEGIN;
CREATE TABLE public.brand_new_tbl (id int);
CREATE OR REPLACE FUNCTION public.fn_demo() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE public.inside_function_body IN ACCESS EXCLUSIVE MODE;
END;
$$;
ALTER TABLE public.tables ADD COLUMN note text;
CREATE TRIGGER trg_x AFTER INSERT ON public.hand_history FOR EACH ROW EXECUTE FUNCTION public.fn_demo();
ALTER TABLE pg_temp.scratch ADD COLUMN y int;
COMMIT;
`;
    expect(extractLockTargetTables(sql)).toEqual(['public.tables', 'public.hand_history']);

    const fnOnly = `BEGIN;\nCREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;\nCOMMIT;\n`;
    expect(extractLockTargetTables(fnOnly)).toEqual([]);
  });

  it('skips querying when a migration has no table-locking DDL and returns immediately when uncontended', async () => {
    const query = vi.fn();
    const resNone = await waitForPreDdlLocks({ query }, 'BEGIN;\nSELECT 1;\nCOMMIT;\n');
    expect(resNone).toMatchObject({ checked: false, cleared: true, checks: 0, waitedMs: 0 });
    expect(query).not.toHaveBeenCalled();

    query.mockResolvedValueOnce({ rows: [] });
    const resFree = await waitForPreDdlLocks(
      { query },
      'BEGIN;\nALTER TABLE public.clubs ADD COLUMN x int;\nCOMMIT;\n'
    );
    expect(resFree).toMatchObject({
      checked: true,
      cleared: true,
      checks: 1,
      waitedMs: 0,
      targetTables: ['public.clubs'],
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('backs off cleanly when a conflicting lock is held, logs blocking PID/wait_event, and proceeds once cleared', async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const blocker = {
      pid: 4242,
      relation: 'public.clubs',
      mode: 'AccessExclusiveLock',
      wait_event_type: 'Lock',
      wait_event: 'relation',
      state: 'active',
      backend_type: 'client backend',
      application_name: 'other-ddl',
      query: 'ALTER TABLE public.clubs ADD COLUMN y int',
      age_seconds: 7,
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [blocker] })
      .mockResolvedValueOnce({ rows: [blocker] })
      .mockResolvedValueOnce({ rows: [] });

    const promise = waitForPreDdlLocks(
      { query },
      'BEGIN;\nALTER TABLE public.clubs ADD COLUMN z int;\nCOMMIT;\n',
      { log: (m: string) => logs.push(m) }
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await promise;

    expect(res).toMatchObject({
      checked: true,
      cleared: true,
      checks: 3,
      waitedMs: 10_000,
    });
    expect(query).toHaveBeenCalledTimes(3);
    expect(logs.join('\n')).toContain('pid=4242');
    expect(logs.join('\n')).toContain('AccessExclusiveLock');
    expect(logs.join('\n')).toContain('Lock:relation');
  });

  it('keeps strict 3 checks x 5s = 15s fast cap when any non-autovacuum/gameplay blocker is present', async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const gameplayBlocker = {
      pid: 7777,
      relation: 'public.chip_ledger',
      mode: 'ExclusiveLock',
      wait_event_type: 'Lock',
      wait_event: 'transactionid',
      state: 'active',
      backend_type: 'client backend',
      application_name: 'club-arena-engine',
      query: 'SELECT fn_ca_commit_hand_settlement(...)',
      age_seconds: 12,
    };
    const autovac = {
      pid: 9001,
      relation: 'public.chip_ledger',
      mode: 'ShareUpdateExclusiveLock',
      wait_event_type: 'IO',
      wait_event: 'DataFileRead',
      state: 'active',
      backend_type: 'autovacuum worker',
      application_name: '',
      query: 'autovacuum: VACUUM public.chip_ledger',
      age_seconds: 40,
    };
    // Mixed autovacuum + non-autovacuum blocker MUST keep the 15s fast cap
    const query = vi.fn().mockResolvedValue({ rows: [autovac, gameplayBlocker] });

    const promise = waitForPreDdlLocks(
      { query },
      'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN tag text;\nCOMMIT;\n',
      { log: (m: string) => logs.push(m) }
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const res = await promise;

    expect(res).toMatchObject({
      checked: true,
      cleared: false,
      checks: 3,
      waitedMs: 15_000,
      autovacuumOnly: false,
    });
    expect(query).toHaveBeenCalledTimes(3);
    expect(logs.join('\n')).toContain('pid=7777');
    expect(logs.join('\n')).toContain('pid=9001');
  });

  it('expands pre-BEGIN wait up to 180s when all blockers are autovacuum workers (run 47147540928 57s scenario)', async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const autovac = {
      pid: 9001,
      relation: 'public.chip_ledger',
      mode: 'ShareUpdateExclusiveLock',
      wait_event_type: 'IO',
      wait_event: 'DataFileRead',
      state: 'active',
      backend_type: 'autovacuum worker',
      application_name: '',
      query: 'autovacuum: VACUUM public.chip_ledger',
      age_seconds: 57,
    };
    // Autovacuum holds ShareUpdateExclusiveLock for 12 checks (60s) then clears on check 13
    const query = vi.fn();
    for (let i = 0; i < 12; i++) query.mockResolvedValueOnce({ rows: [autovac] });
    query.mockResolvedValueOnce({ rows: [] });

    const promise = waitForPreDdlLocks(
      { query },
      'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN note text;\nCOMMIT;\n',
      { log: (m: string) => logs.push(m) }
    );
    await vi.advanceTimersByTimeAsync(65_000);
    const res = await promise;

    expect(res).toMatchObject({
      checked: true,
      cleared: true,
      checks: 13,
      waitedMs: 60_000,
      autovacuumOnly: true,
    });
    expect(query).toHaveBeenCalledTimes(13);
    expect(logs.join('\n')).toContain('1/36 (autovacuum/maintenance)');
    expect(logs.join('\n')).toContain('pid=9001');
    expect(logs.join('\n')).toContain('IO:DataFileRead');
    expect(logs.join('\n')).toContain('cleared after 60000ms');
  });

  it('caps autovacuum-only wait strictly at 36 checks x 5s = 180s and stops immediately if a gameplay blocker appears mid-wait', async () => {
    vi.useFakeTimers();
    const autovac = {
      pid: 9002,
      relation: 'public.chip_ledger',
      mode: 'ShareUpdateExclusiveLock',
      wait_event_type: 'IO',
      wait_event: 'DataFileRead',
      state: 'active',
      backend_type: 'autovacuum worker',
      application_name: '',
      query: 'autovacuum: VACUUM public.chip_ledger',
      age_seconds: 320,
    };
    const endlessQuery = vi.fn().mockResolvedValue({ rows: [autovac] });
    const logs: string[] = [];

    const pCap = waitForPreDdlLocks(
      { query: endlessQuery },
      'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN tag text;\nCOMMIT;\n',
      { log: (m: string) => logs.push(m) }
    );
    await vi.advanceTimersByTimeAsync(200_000);
    const resCap = await pCap;

    expect(resCap).toMatchObject({
      checked: true,
      cleared: false,
      checks: 36,
      waitedMs: 180_000,
      autovacuumOnly: true,
    });
    expect(endlessQuery).toHaveBeenCalledTimes(36);

    // Mid-wait switch from autovacuum to gameplay blocker stops immediately after check 5 without sleeping again
    const gameplay = {
      pid: 8008,
      relation: 'public.chip_ledger',
      mode: 'AccessExclusiveLock',
      wait_event_type: 'Lock',
      wait_event: 'relation',
      state: 'active',
      backend_type: 'client backend',
      application_name: 'ddl',
      query: 'ALTER TABLE public.chip_ledger ...',
      age_seconds: 3,
    };
    const switchQuery = vi
      .fn()
      .mockResolvedValueOnce({ rows: [autovac] })
      .mockResolvedValueOnce({ rows: [autovac] })
      .mockResolvedValueOnce({ rows: [autovac] })
      .mockResolvedValueOnce({ rows: [autovac] })
      .mockResolvedValueOnce({ rows: [gameplay] });
    const sleeps: number[] = [];
    const resSwitch = await waitForPreDdlLocks(
      { query: switchQuery },
      'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN tag text;\nCOMMIT;\n',
      {
        intervalMs: 10,
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
        log: () => {},
      }
    );
    expect(resSwitch).toMatchObject({
      checked: true,
      cleared: false,
      checks: 5,
      waitedMs: 40,
      autovacuumOnly: false,
    });
    expect(sleeps).toEqual([10, 10, 10, 10]);
  });

  it('supports manual VACUUM/ANALYZE blockers and injectable env/options bounds', async () => {
    process.env.APPLY_PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS = '6';
    process.env.APPLY_PRE_DDL_LOCK_INTERVAL_MS = '5';
    const manualAnalyze = {
      pid: 5150,
      relation: 'public.profiles',
      mode: 'ShareUpdateExclusiveLock',
      wait_event_type: 'IO',
      wait_event: 'DataFileRead',
      state: 'active',
      backend_type: 'client backend',
      application_name: 'psql',
      query: 'ANALYZE public.profiles',
      age_seconds: 18,
    };
    const query = vi.fn().mockResolvedValue({ rows: [manualAnalyze] });
    const sleeps: number[] = [];

    const res = await waitForPreDdlLocks(
      { query },
      'BEGIN;\nALTER TABLE public.profiles ADD COLUMN flag boolean;\nCOMMIT;\n',
      {
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
        log: () => {},
      }
    );
    expect(res).toMatchObject({
      checked: true,
      cleared: false,
      checks: 6,
      waitedMs: 30,
      autovacuumOnly: true,
    });
    expect(sleeps).toEqual([5, 5, 5, 5, 5, 5]);
  });

  it('wires into apply-recorded-migration.mjs strictly before BEGIN and preserves bounded retry semantics', () => {
    expect(installer).toContain("from './migration-pre-lock-wait.mjs'");
    const preLockIdx = installer.indexOf('waitForPreDdlLocks(');
    const startedIdx = installer.indexOf('const started = Date.now()');
    const sendIdx = installer.indexOf('client.query(transactionSQL)');
    expect(preLockIdx).toBeGreaterThan(-1);
    expect(preLockIdx).toBeLessThan(startedIdx);
    expect(preLockIdx).toBeLessThan(sendIdx);
    // Exact send sites preserved: still exactly 2 occurrences of client.query(transactionSQL) (settlement vs normal).
    expect(installer.match(/client\.query\(transactionSQL\)/g)).toHaveLength(2);
    // Bounded 55P03 recovery only wraps ordinaryTransaction (excluding NOWAIT wheel wallet cutover).
    expect(installer).toContain('if (ordinaryTransaction && file !== WHEEL_WALLET_CUTOVER)');
    expect(installer).toContain('executeWithLockTimeoutRetry(');
  });
});

describe('bounded transient 55P03 lock-timeout recovery', () => {
  const lockTimeoutErr = (msg = 'canceling statement due to lock timeout') =>
    Object.assign(new Error(msg), { code: '55P03', severity: 'ERROR' });

  it('recognizes only SQLSTATE 55P03 as retryable', () => {
    expect(isRetryableLockTimeoutError({ code: '55P03' })).toBe(true);
    for (const code of [
      '57014',
      '55000',
      '42501',
      '42601',
      'P0001',
      '25P04',
      '08006',
      '57P01',
      '',
    ]) {
      expect(isRetryableLockTimeoutError({ code }), code).toBe(false);
    }
    expect(isRetryableLockTimeoutError(new Error('network reset'))).toBe(false);
    expect(isRetryableLockTimeoutError(null)).toBe(false);
  });

  it('recovers from transient 55P03 with ROLLBACK, bounded backoff (10s, 20s), and fresh pre-DDL lock wait', async () => {
    const events: string[] = [];
    const client = {
      query: vi.fn(async (arg: unknown) => {
        events.push(`client.query:${typeof arg === 'string' ? arg : 'lock-check'}`);
        return { rows: [] };
      }),
    };
    const send = vi
      .fn()
      .mockRejectedValueOnce(lockTimeoutErr())
      .mockRejectedValueOnce(lockTimeoutErr())
      .mockResolvedValueOnce({ command: 'COMMIT' });
    const waitFn = vi.fn(async () => {
      events.push('waitForPreDdlLocks');
      return { checked: true, cleared: true, checks: 1, waitedMs: 0 };
    });
    const sleeps: number[] = [];
    const logs: string[] = [];

    const out = await executeWithLockTimeoutRetry({
      client,
      sql: 'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN x int;\nCOMMIT;\n',
      send,
      waitFn,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        events.push(`sleep:${ms}`);
      },
      log: (m: string) => logs.push(m),
    });

    expect(out).toMatchObject({ attempts: 3, retries: 2 });
    expect(send).toHaveBeenCalledTimes(3);
    expect(waitFn).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([10_000, 20_000]);
    expect(events).toEqual([
      'client.query:ROLLBACK',
      'sleep:10000',
      'waitForPreDdlLocks',
      'client.query:ROLLBACK',
      'sleep:20000',
      'waitForPreDdlLocks',
    ]);
    expect(logs.join('\n')).toContain('retry 1/2');
    expect(logs.join('\n')).toContain('retry 2/2');
  });

  it('gives up strictly after 2 retries (3 total attempts) on persistent 55P03', async () => {
    const client = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const err = lockTimeoutErr();
    const send = vi.fn().mockRejectedValue(err);
    const waitFn = vi.fn().mockResolvedValue({ checked: true, cleared: false });
    const sleeps: number[] = [];

    await expect(
      executeWithLockTimeoutRetry({
        client,
        sql: 'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN x int;\nCOMMIT;\n',
        send,
        waitFn,
        backoffsMs: [5, 10],
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
        log: () => {},
      })
    ).rejects.toBe(err);

    expect(send).toHaveBeenCalledTimes(3);
    expect(waitFn).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([5, 10]);
  });

  it('NEVER retries non-55P03 errors (57014, 55000, syntax/guard refusals, transport drops)', async () => {
    for (const [label, err] of [
      ['57014 statement_timeout', Object.assign(new Error('statement timeout'), { code: '57014' })],
      [
        '55000 stale pin / guard',
        Object.assign(new Error('migration_left_a_stale_pin'), { code: '55000' }),
      ],
      ['42501 money rpc guard', Object.assign(new Error('REFUSED'), { code: '42501' })],
      ['42601 syntax error', Object.assign(new Error('syntax error'), { code: '42601' })],
      [
        '25P04 transaction timeout',
        Object.assign(new Error('transaction timeout'), { code: '25P04' }),
      ],
      ['08006 disconnect', Object.assign(new Error('connection failure'), { code: '08006' })],
    ] as const) {
      const client = { query: vi.fn() };
      const send = vi.fn().mockRejectedValueOnce(err);
      const waitFn = vi.fn();
      const sleep = vi.fn();

      await expect(
        executeWithLockTimeoutRetry({
          client,
          sql: 'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN x int;\nCOMMIT;\n',
          send,
          waitFn,
          sleep,
          log: () => {},
        }),
        label
      ).rejects.toBe(err);

      expect(send, label).toHaveBeenCalledTimes(1);
      expect(client.query, label).not.toHaveBeenCalled();
      expect(waitFn, label).not.toHaveBeenCalled();
      expect(sleep, label).not.toHaveBeenCalled();
    }
  });

  it('NEVER retries after committed work, when aborted, when frozen/refused, or when ROLLBACK fails', async () => {
    const sql = 'BEGIN;\nALTER TABLE public.chip_ledger ADD COLUMN x int;\nCOMMIT;\n';

    // 1. Committed work guard
    const client1 = { query: vi.fn() };
    const send1 = vi.fn().mockRejectedValueOnce(lockTimeoutErr());
    await expect(
      executeWithLockTimeoutRetry({
        client: client1,
        sql,
        send: send1,
        hasCommittedWork: () => true,
        sleep: vi.fn(),
        waitFn: vi.fn(),
        log: () => {},
      })
    ).rejects.toMatchObject({ code: '55P03' });
    expect(send1).toHaveBeenCalledTimes(1);
    expect(client1.query).not.toHaveBeenCalled();

    // 2. AbortSignal aborted
    const ac = new AbortController();
    ac.abort();
    const client2 = { query: vi.fn() };
    const send2 = vi.fn().mockRejectedValueOnce(lockTimeoutErr());
    await expect(
      executeWithLockTimeoutRetry({
        client: client2,
        sql,
        send: send2,
        signal: ac.signal,
        sleep: vi.fn(),
        waitFn: vi.fn(),
        log: () => {},
      })
    ).rejects.toMatchObject({ code: '55P03' });
    expect(send2).toHaveBeenCalledTimes(1);
    expect(client2.query).not.toHaveBeenCalled();

    // 3. Frozen / break-window refusal via canRetry
    const client3 = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const send3 = vi.fn().mockRejectedValueOnce(lockTimeoutErr());
    const sleep3 = vi.fn();
    await expect(
      executeWithLockTimeoutRetry({
        client: client3,
        sql,
        send: send3,
        canRetry: async () => ({ ok: false, reason: 'release schema freeze active' }),
        sleep: sleep3,
        waitFn: vi.fn(),
        log: () => {},
      })
    ).rejects.toMatchObject({ code: '55P03' });
    expect(send3).toHaveBeenCalledTimes(1);
    expect(client3.query).toHaveBeenCalledWith('ROLLBACK');
    expect(sleep3).not.toHaveBeenCalled();

    // 4. ROLLBACK fails (broken connection) -> surfaces rollback error without retrying
    const rollbackErr = new Error('Connection terminated unexpectedly');
    const client4 = { query: vi.fn().mockRejectedValueOnce(rollbackErr) };
    const send4 = vi.fn().mockRejectedValueOnce(lockTimeoutErr());
    const sleep4 = vi.fn();
    await expect(
      executeWithLockTimeoutRetry({
        client: client4,
        sql,
        send: send4,
        sleep: sleep4,
        waitFn: vi.fn(),
        log: () => {},
      })
    ).rejects.toBe(rollbackErr);
    expect(send4).toHaveBeenCalledTimes(1);
    expect(sleep4).not.toHaveBeenCalled();
  });
});
