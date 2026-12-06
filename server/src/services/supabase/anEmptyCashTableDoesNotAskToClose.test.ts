import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from './client.js';
import {
  closeHourlyCashTable,
  hourlyCashCloseCannotApply,
  hourlyCashFloorPolicyEnabledHere,
  resetHourlyCashFloorPolicyProofForTests,
} from './cashHourlyTables.js';
import {
  __resetLeadership,
  registerLeadershipShutdownHandler,
  releaseLeadership,
  renewLeadership,
} from '../leadership.js';

/* 2026-12-05 (Supabase cost programme round 2). An empty waiting cash table
   sent fn_cash_hourly_table_close on every five-second wait-loop pass, though
   the function can never close a table with no live seat. The engine now skips
   that round trip for an empty roster once an answer has proven the floor
   policy enabled for this instance, because the same function is the policy's
   only enabler. */
const id = '11111111-1111-4111-8111-111111111111';
const repo = join(__dirname, '../../../..');

beforeEach(() => resetHourlyCashFloorPolicyProofForTests());
afterEach(() => {
  vi.restoreAllMocks();
  resetHourlyCashFloorPolicyProofForTests();
});

describe('an empty cash table does not ask to close', () => {
  it('asks until an answer proves the floor policy enabled here', async () => {
    expect(hourlyCashCloseCannotApply(0)).toBe(false);
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { closed: false, reason: 'within_cap_or_human' },
      error: null,
    } as any);
    await closeHourlyCashTable(id, id, 'engine', id);
    expect(hourlyCashFloorPolicyEnabledHere()).toBe(true);
    expect(hourlyCashCloseCannotApply(0)).toBe(true);
    // A seated table always asks.
    expect(hourlyCashCloseCannotApply(1)).toBe(false);
    expect(hourlyCashCloseCannotApply(6)).toBe(false);
  });

  it.each(['human_departure_dwell', 'closure_paced'])('%s proves it too', async (reason) => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { closed: false, reason },
      error: null,
    } as any);
    await closeHourlyCashTable(id, id, 'engine', id);
    expect(hourlyCashFloorPolicyEnabledHere()).toBe(true);
  });

  it.each(['not_cash', 'frozen'])(
    '%s returns before the enable step and proves nothing',
    async (reason) => {
      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: { closed: false, reason },
        error: null,
      } as any);
      await closeHourlyCashTable(id, id, 'engine', id);
      expect(hourlyCashCloseCannotApply(0)).toBe(false);
    }
  );

  it('losing leadership clears the proof, so empty tables ask again', async () => {
    const rpc = vi.spyOn(supabase, 'rpc');
    rpc.mockResolvedValueOnce({
      data: { closed: false, reason: 'within_cap_or_human' },
      error: null,
    } as any);
    await closeHourlyCashTable(id, id, 'engine', id);
    expect(hourlyCashCloseCannotApply(0)).toBe(true);
    rpc.mockResolvedValueOnce({
      data: { closed: false, reason: 'not_serving_leader' },
      error: null,
    } as any);
    await closeHourlyCashTable(id, id, 'engine', id);
    expect(hourlyCashCloseCannotApply(0)).toBe(false);
  });

  it('an error proves nothing', async () => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null,
      error: { message: 'cash_hourly_table_capacity_busy', code: '55P03' },
    } as any);
    await expect(closeHourlyCashTable(id, id, 'engine', id)).rejects.toThrow();
    expect(hourlyCashCloseCannotApply(0)).toBe(false);
  });

  it('the newest SQL enables the policy before its answers, and refuses an empty table before any close', () => {
    const dir = join(repo, 'supabase/migrations');
    const newest = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) =>
        /CREATE OR REPLACE FUNCTION public\.fn_cash_hourly_table_close\(/.test(
          readFileSync(join(dir, f), 'utf8')
        )
      )
      .pop();
    expect(newest).toBeTruthy();
    const sql = readFileSync(join(dir, newest!), 'utf8');
    const body = sql.slice(sql.indexOf('FUNCTION public.fn_cash_hourly_table_close('));
    const leader = body.indexOf("'not_serving_leader'");
    const enable = body.indexOf('enabled_instance_id=p_instance_id');
    const dwell = body.indexOf("'human_departure_dwell'");
    const empty = body.search(
      /NOT EXISTS\(SELECT 1 FROM public\.table_seats WHERE table_id=p_table_id AND left_at IS NULL\)/
    );
    const fast = body.indexOf("'within_cap_or_human'");
    const cashout = body.indexOf('fn_cashout_seat_occupancy');
    for (const at of [leader, enable, dwell, empty, fast, cashout]) expect(at).toBeGreaterThan(0);
    expect(leader).toBeLessThan(enable);
    expect(enable).toBeLessThan(dwell);
    expect(dwell).toBeLessThan(empty);
    expect(empty).toBeLessThan(fast);
    expect(fast).toBeLessThan(cashout);
  });

  it('the engine boundary skips only an empty roster, and never an unknown outcome retry', () => {
    const src = readFileSync(join(repo, 'server/src/engine/ServerTableEngineDealing.ts'), 'utf8');
    const start = src.indexOf('protected async passHourlyCashBoundary()');
    const gate = src.indexOf(
      'if (!this.hourlyCashOperationId && hourlyCashCloseCannotApply(this.seatedPlayers.length))',
      start
    );
    const call = src.indexOf('await closeHourlyCashTable(', start);
    expect(gate).toBeGreaterThan(start);
    expect(gate).toBeLessThan(call);
  });

  it('leadership bounce or release clears the proof even when no close RPC fired meanwhile', async () => {
    __resetLeadership();
    const unreg = registerLeadershipShutdownHandler(async () => {});
    try {
      const rpc = vi.spyOn(supabase, 'rpc');
      rpc.mockResolvedValueOnce({
        data: { closed: false, reason: 'within_cap_or_human' },
        error: null,
      } as any);
      await closeHourlyCashTable(id, id, 'engine', id);
      expect(hourlyCashCloseCannotApply(0)).toBe(true);

      // Clean release clears the proof immediately.
      rpc.mockResolvedValueOnce({ data: null, error: null } as any);
      await releaseLeadership();
      expect(hourlyCashFloorPolicyEnabledHere()).toBe(false);
      expect(hourlyCashCloseCannotApply(0)).toBe(false);

      // Re-prove, then lose leadership on renewal without calling closeHourlyCashTable.
      rpc.mockResolvedValueOnce({
        data: { closed: false, reason: 'within_cap_or_human' },
        error: null,
      } as any);
      await closeHourlyCashTable(id, id, 'engine', id);
      expect(hourlyCashCloseCannotApply(0)).toBe(true);

      rpc.mockResolvedValueOnce({
        data: [{ granted: false, holder: 'other-engine', holder_age_seconds: 1 }],
        error: null,
      } as any);
      await renewLeadership();
      expect(hourlyCashFloorPolicyEnabledHere()).toBe(false);
      expect(hourlyCashCloseCannotApply(0)).toBe(false);
    } finally {
      unreg();
      __resetLeadership();
    }
  });
});
