import { beforeEach, describe, expect, it, vi } from 'vitest';
const calls = vi.hoisted(() => ({ batch: vi.fn(), fund: vi.fn() }));
vi.mock('../services/supabase.js', async (original) => ({
  ...(await original<typeof import('../services/supabase.js')>()),
  readHorseTopUpBatch: (...args: unknown[]) => calls.batch(...args),
  autoRebuyHorse: (...args: unknown[]) => calls.fund(...args),
}));
import { ServerTableEngineSettlement } from './ServerTableEngineSettlement.js';
const run = (engine: any, players: any[], reloaded = new Set<string>()) =>
  (ServerTableEngineSettlement.prototype as any).topUpPlo5Horses.call(
    engine,
    players,
    91,
    reloaded
  );
function engine() {
  return {
    tableId: 'table',
    tableInfo: {
      game_variant: 'plo5',
      cluster_id: 'game',
      club_id: 'club',
      big_blind: 1,
      min_buy_in: 40,
      max_buy_in: 200,
    },
    isTournamentTable: () => false,
    isDiamondCashTable: () => false,
    lifecycleCanMutate: () => true,
    getMaxBuyIn: () => 200,
    clusterLightningEnabled: false,
    requestPendingAddOnSweep: vi.fn(),
    hub: { emitEvent: vi.fn() },
  };
}
function players() {
  return [0, 1].map((i) => ({
    user_id: `horse-${i}`,
    username: `horse-${i}`,
    stack: 100,
    seat_number: i + 1,
    is_horse: true,
  }));
}
const context = {
  autoTopUp: true,
  clubId: 'club',
  wallet: 100000,
  invested: 100,
  sittingOut: false,
  leaving: false,
};
describe('the real settlement top-up boundary', () => {
  beforeEach(() => {
    calls.batch.mockReset().mockResolvedValue(
      new Map([
        ['horse-0', { ...context }],
        ['horse-1', { ...context }],
      ])
    );
    calls.fund.mockReset().mockResolvedValue({ status: 'funded', stack: 200 });
  });
  it('does not read horse preferences or fund human-only 1/2 tables', async () => {
    const e = engine();
    Object.assign(e.tableInfo, { small_blind: 1, big_blind: 2, game_variant: 'nlh' });
    await run(
      e,
      players().map((player) => ({ ...player, is_horse: false }))
    );
    expect(calls.batch).not.toHaveBeenCalled();
    expect(calls.fund).not.toHaveBeenCalled();
    expect(e.hub.emitEvent).not.toHaveBeenCalled();
  });
  it.each(['flh', 'flo8'])(
    'keeps a finite refill target for uncapped %s 1/2 horses',
    async (variant) => {
      const e = engine();
      Object.assign(e.tableInfo, {
        game_variant: variant,
        small_blind: 1,
        big_blind: 2,
        min_buy_in: 80,
        max_buy_in: null,
      });
      e.getMaxBuyIn = () => null as any;
      calls.fund.mockResolvedValue({ status: 'funded', stack: 400 });
      const p = players();
      await run(e, p);
      expect(calls.batch).toHaveBeenCalledWith('table', expect.any(Function), 400, 'game', true);
      expect(calls.fund.mock.calls.map((c) => c.slice(0, 6))).toEqual([
        ['table', 'horse-0', 300, 'club', 91, 'topup'],
        ['table', 'horse-1', 300, 'club', 91, 'topup'],
      ]);
      expect(p.map((horse) => horse.stack)).toEqual([400, 400]);
      expect(e.tableInfo.max_buy_in).toBeNull();
    }
  );
  it('uses one shared context and emits both simultaneous purchases with authoritative stacks', async () => {
    const e = engine();
    const p = players();
    await run(e, p);
    expect(calls.batch).toHaveBeenCalledTimes(1);
    expect(calls.batch).toHaveBeenCalledWith('table', expect.any(Function), 200, 'game', false);
    expect(calls.fund.mock.calls.map((c) => c.slice(0, 6))).toEqual([
      ['table', 'horse-0', 100, 'club', 91, 'topup'],
      ['table', 'horse-1', 100, 'club', 91, 'topup'],
    ]);
    expect(p.map((x) => x.stack)).toEqual([200, 200]);
    expect(e.hub.emitEvent.mock.calls.map((c) => [c[1].seat, c[1].stack, c[1].amount])).toEqual([
      [1, 200, 100],
      [2, 200, 100],
    ]);
  });
  it('never invents an event or stack after an unknown funding response', async () => {
    calls.fund.mockResolvedValue({ status: 'unknown' });
    const e = engine();
    const p = players();
    await run(e, p);
    expect(e.hub.emitEvent).not.toHaveBeenCalled();
    expect(p.map((x) => x.stack)).toEqual([100, 100]);
  });
  it('does not add to a rebuy, a leaving seat, or an unread wallet', async () => {
    calls.batch.mockResolvedValue(
      new Map([
        ['horse-0', { ...context, leaving: true }],
        ['horse-1', { ...context, wallet: undefined }],
      ])
    );
    await run(engine(), players(), new Set(['horse-0']));
    expect(calls.fund).not.toHaveBeenCalled();
  });
  it('stops before the next purchase after lifecycle ownership changes', async () => {
    const e = engine();
    calls.fund.mockImplementation(async () => {
      e.lifecycleCanMutate = () => false;
      return { status: 'funded', stack: 200 };
    });
    await run(e, players());
    expect(calls.fund).toHaveBeenCalledTimes(1);
    expect(e.hub.emitEvent).not.toHaveBeenCalled();
  });
  it('never touches Lightning, tournaments, or a different variant', async () => {
    for (const alter of [
      (e: ReturnType<typeof engine>) => (e.clusterLightningEnabled = true),
      (e: ReturnType<typeof engine>) => (e.isTournamentTable = () => true),
      (e: ReturnType<typeof engine>) => (e.tableInfo.game_variant = 'plo6'),
    ]) {
      const e = engine();
      alter(e);
      await run(e, players());
    }
    expect(calls.batch).not.toHaveBeenCalled();
    expect(calls.fund).not.toHaveBeenCalled();
  });
});

describe('maximum 1/2 purchases use the existing hand boundary', () => {
  it.each(['nlh', 'plo4', 'plo5', 'plo6', 'plo8'])(
    '%s tops 250 to 400 once, then a full stack buys nothing',
    async (variant) => {
      const e = engine();
      Object.assign(e.tableInfo, {
        game_variant: variant,
        small_blind: 1,
        big_blind: 2,
        min_buy_in: 200,
        max_buy_in: 400,
      });
      e.getMaxBuyIn = () => 400;
      const p = players().slice(0, 1);
      p[0].stack = 250;
      calls.batch.mockResolvedValue(
        new Map([['horse-0', { ...context, wallet: 400, invested: 100000 }]])
      );
      calls.fund.mockClear().mockResolvedValue({ status: 'funded', stack: 400 });
      await run(e, p);
      await run(e, p);
      expect(calls.batch).toHaveBeenCalledWith('table', expect.any(Function), 400, 'game', true);
      expect(calls.fund).toHaveBeenCalledTimes(1);
      expect(calls.fund).toHaveBeenCalledWith('table', 'horse-0', 150, 'club', 91, 'topup');
      expect(p[0].stack).toBe(400);
      expect(e.hub.emitEvent).toHaveBeenCalledTimes(1);
    }
  );
  it('requests the pending add-on sweep and emits no fake credit when a top-up sees a pending rebuy/add-on', async () => {
    const e = engine();
    const p = players();
    calls.batch.mockResolvedValue(
      new Map([
        ['horse-0', { ...context }],
        ['horse-1', { ...context }],
      ])
    );
    calls.fund.mockClear().mockResolvedValue({ status: 'pending' });
    await run(e, p);
    expect(e.requestPendingAddOnSweep).toHaveBeenCalledTimes(2);
    expect(e.hub.emitEvent).not.toHaveBeenCalled();
    expect(p.map((horse) => horse.stack)).toEqual([100, 100]);
  });
});
