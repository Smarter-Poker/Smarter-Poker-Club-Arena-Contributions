import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const from = vi.fn();

vi.mock('./supabase.js', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (...args: unknown[]) => from(...args),
  },
}));

vi.mock('./supabase/pagination.js', () => ({
  fetchAllRows: vi.fn(async () => ({ complete: false, rows: [] })),
}));

vi.mock('./supabase/chunkedIn.js', () => ({
  selectInChunks: vi.fn(async () => ({ complete: true, rows: [] })),
}));

vi.mock('./HorseGameWaitlistYield.js', () => ({
  loadGameWaitersByTable: vi.fn(async () => ({ complete: true, byTable: new Map() })),
  servedKeys: vi.fn(() => new Set()),
}));

const { buildFloorSnapshot, clearPopulationCache, readDesignedMinTables } =
  await import('./StableHandSnapshot.js');

beforeEach(() => {
  rpc.mockReset();
  from.mockReset();
  clearPopulationCache();
});

describe('StableHandSnapshot.buildFloorSnapshot designedMinTables contract', () => {
  it('populates designedMinTables from public.fn_cash_hourly_table_range', async () => {
    rpc.mockResolvedValueOnce({
      data: [{ local_hour: 21, target_min: 6, table_cap: 7 }],
      error: null,
    });

    const snap = await buildFloorSnapshot();
    expect(rpc).toHaveBeenCalledWith('fn_cash_hourly_table_range');
    expect(snap.designedMinTables).toBe(6);
  });

  it('fails closed to designedMinTables = null on RPC error, exception, or invalid target_min', async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'db unavailable' },
    });
    expect((await buildFloorSnapshot()).designedMinTables).toBeNull();

    rpc.mockRejectedValueOnce(new Error('network timeout'));
    expect((await buildFloorSnapshot()).designedMinTables).toBeNull();

    rpc.mockResolvedValueOnce({
      data: [{ local_hour: 6, target_min: 0, table_cap: 2 }],
      error: null,
    });
    expect(await readDesignedMinTables()).toBeNull();

    rpc.mockResolvedValueOnce({
      data: [{ local_hour: 6, target_min: 1, table_cap: 2 }],
      error: null,
    });
    expect(await readDesignedMinTables()).toBe(1);
  });
});
