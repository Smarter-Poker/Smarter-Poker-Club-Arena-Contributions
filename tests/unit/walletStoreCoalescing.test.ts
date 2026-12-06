/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WALLET STORE — concurrent loads must make ONE request, not N
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Pins the fix for the 2026-08-28 measurement: opening a single tournament
 * page fired 85 Supabase round trips, the last landing at 8.6 seconds, and
 * `wallet_transactions` alone was hit 20 times. The store's freshness stamp
 * could not prevent it, because the stamp is written only AFTER a request
 * returns — so components mounting in the same tick all read the same stale
 * stamp and all fetched.
 *
 * These tests describe the property that matters, not the implementation: if
 * several callers ask at once, the service is called ONCE and everybody gets
 * the same answer. They fail if the coalescing map is removed, and they also
 * fail if it is "optimised" into caching a rejected promise, which would leave
 * a wallet broken for the rest of the session after one flaky request.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const getBalance = vi.fn();
const getBalances = vi.fn();
const getTransactionHistory = vi.fn();

vi.mock('../../src/services/DiamondService', () => ({
  DiamondService: { getBalance: (...a: unknown[]) => getBalance(...a) },
}));
vi.mock('../../src/services/WalletService', () => ({
  WalletService: {
    getBalances: (...a: unknown[]) => getBalances(...a),
    getTransactionHistory: (...a: unknown[]) => getTransactionHistory(...a),
  },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { useWalletStore } from '../../src/stores/useWalletStore';

const USER = 'user-under-test';

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  vi.clearAllMocks();
  getBalance.mockReset();
  getBalances.mockReset();
  getTransactionHistory.mockReset();
  // Clear the freshness stamps so each test starts from a cold store; without
  // this the SECOND test would be served by the cache and prove nothing.
  useWalletStore.setState({
    _diamondsAt: 0,
    _diamondsUserId: null,
    _balancesAt: 0,
    _balancesUserId: null,
  } as never);
});

describe('the wallet store does not stampede', () => {
  it('collapses six concurrent loadDiamonds calls into one service call', async () => {
    const gate = deferred<{ balance: number; lifetimeEarned: number; lifetimeSpent: number }>();
    getBalance.mockReturnValue(gate.promise);

    const callers = Array.from({ length: 6 }, () => useWalletStore.getState().loadDiamonds(USER));

    // Every caller is now waiting. Exactly one request went out.
    expect(getBalance).toHaveBeenCalledTimes(1);

    gate.resolve({ balance: 42, lifetimeEarned: 0, lifetimeSpent: 0 });
    await Promise.all(callers);

    expect(getBalance).toHaveBeenCalledTimes(1);
    expect(useWalletStore.getState().diamonds).toBe(42);
  });

  it('collapses concurrent loadTransactions calls, which had no freshness guard at all', async () => {
    const gate = deferred<unknown[]>();
    getTransactionHistory.mockReturnValue(gate.promise);

    const callers = Array.from({ length: 5 }, () =>
      useWalletStore.getState().loadTransactions(USER)
    );
    expect(getTransactionHistory).toHaveBeenCalledTimes(1);

    gate.resolve([]);
    await Promise.all(callers);
    expect(getTransactionHistory).toHaveBeenCalledTimes(1);
  });

  it('collapses concurrent loadBalances calls', async () => {
    const gate = deferred<unknown[]>();
    getBalances.mockReturnValue(gate.promise);

    const callers = Array.from({ length: 4 }, () => useWalletStore.getState().loadBalances(USER));
    expect(getBalances).toHaveBeenCalledTimes(1);

    gate.resolve([]);
    await Promise.all(callers);
    expect(getBalances).toHaveBeenCalledTimes(1);
  });

  it('lets the NEXT caller retry after a failure, rather than inheriting it', async () => {
    // A rejected promise left in the map would cache the failure and every
    // later mount would inherit it. The wallet would stay broken for the whole
    // session because of one flaky request.
    getBalance.mockRejectedValueOnce(new Error('network blip'));
    await useWalletStore.getState().loadDiamonds(USER);
    expect(getBalance).toHaveBeenCalledTimes(1);

    getBalance.mockResolvedValueOnce({ balance: 7, lifetimeEarned: 0, lifetimeSpent: 0 });
    await useWalletStore.getState().loadDiamonds(USER, { force: true });

    expect(getBalance).toHaveBeenCalledTimes(2);
    expect(useWalletStore.getState().diamonds).toBe(7);
  });
});

describe('balance invalidations survive an in-flight snapshot', () => {
  const rows = (balance: number) => [
    { walletType: 'PLAYER', availableBalance: balance, lockedBalance: 0, balance },
  ];

  it('serves a fresh mount from cache but a confirmed change bypasses it', async () => {
    getBalances.mockResolvedValueOnce(rows(40)).mockResolvedValueOnce(rows(60));
    await useWalletStore.getState().loadBalances(USER);
    await useWalletStore.getState().loadBalances(USER);
    expect(getBalances).toHaveBeenCalledOnce();
    await useWalletStore.getState().loadBalances(USER, { force: true });
    expect(getBalances).toHaveBeenCalledTimes(2);
    expect(useWalletStore.getState().balances.PLAYER.total).toBe(60);
  });

  it('collapses invalidations into one trailing read and does not publish the superseded snapshot', async () => {
    const old = deferred<unknown[]>();
    const fresh = deferred<unknown[]>();
    getBalances.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const first = useWalletStore.getState().loadBalances(USER);
    const baseline = useWalletStore.getState().balances;
    const invalidations = Array.from({ length: 5 }, () =>
      useWalletStore.getState().loadBalances(USER, { force: true })
    );
    expect(getBalances).toHaveBeenCalledOnce();
    old.resolve(rows(10));
    await vi.waitFor(() => expect(getBalances).toHaveBeenCalledTimes(2));
    expect(useWalletStore.getState().balances).toBe(baseline);
    fresh.resolve(rows(80));
    await Promise.all([first, ...invalidations]);
    expect(getBalances).toHaveBeenCalledTimes(2);
    expect(useWalletStore.getState().balances.PLAYER.total).toBe(80);
    expect(useWalletStore.getState().isLoadingWallet).toBe(false);
  });

  it('still catches a change arriving during the trailing read', async () => {
    const first = deferred<unknown[]>();
    const second = deferred<unknown[]>();
    getBalances
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce(rows(90));
    const loading = useWalletStore.getState().loadBalances(USER);
    const change = useWalletStore.getState().loadBalances(USER, { force: true });
    first.resolve(rows(10));
    await vi.waitFor(() => expect(getBalances).toHaveBeenCalledTimes(2));
    const nextChange = useWalletStore.getState().loadBalances(USER, { force: true });
    second.resolve(rows(50));
    await Promise.all([loading, change, nextChange]);
    expect(getBalances).toHaveBeenCalledTimes(3);
    expect(useWalletStore.getState().balances.PLAYER.total).toBe(90);
  });

  it('retires a read and queued refresh when the store resets', async () => {
    const old = deferred<unknown[]>();
    getBalances.mockReturnValueOnce(old.promise);
    const loading = useWalletStore.getState().loadBalances(USER);
    const change = useWalletStore.getState().loadBalances(USER, { force: true });
    useWalletStore.getState().reset();
    old.resolve(rows(500));
    await Promise.all([loading, change]);
    expect(getBalances).toHaveBeenCalledOnce();
    expect(useWalletStore.getState()._balancesUserId).toBeNull();
    expect(useWalletStore.getState().balances.PLAYER.total).toBe(0);
  });

  it('does not publish a previous account read after the next account loads', async () => {
    const old = deferred<unknown[]>();
    getBalances.mockReturnValueOnce(old.promise).mockResolvedValueOnce(rows(30));
    const loading = useWalletStore.getState().loadBalances(USER);
    await useWalletStore.getState().loadBalances('another-user');
    old.resolve(rows(500));
    await loading;
    expect(useWalletStore.getState()._balancesUserId).toBe('another-user');
    expect(useWalletStore.getState().balances.PLAYER.total).toBe(30);
  });
});

it('Cashier does not subscribe to automatic balance reloads', () => {
  const source = readFileSync('src/pages/CashierPage.tsx', 'utf8');
  expect(source).not.toContain("['BALANCE_UPDATED', 'CHIPS_ADDED'");
  expect(source).not.toContain('useRealtimeFinancials();');
});

it('a failed trailing balance read preserves the display and allows the next retry', async () => {
  getBalances.mockResolvedValueOnce([
    { walletType: 'PLAYER', availableBalance: 70, lockedBalance: 0, balance: 70 },
  ]);
  await useWalletStore.getState().loadBalances(USER);
  const old = deferred<unknown[]>();
  getBalances.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('read failed'));
  const loading = useWalletStore.getState().loadBalances(USER, { force: true });
  const change = useWalletStore.getState().loadBalances(USER, { force: true });
  old.resolve([]);
  await Promise.all([loading, change]);
  expect(useWalletStore.getState().balances.PLAYER.total).toBe(70);
  expect(useWalletStore.getState().isLoadingWallet).toBe(false);
  getBalances.mockResolvedValueOnce([
    { walletType: 'PLAYER', availableBalance: 90, lockedBalance: 0, balance: 90 },
  ]);
  await useWalletStore.getState().loadBalances(USER, { force: true });
  expect(useWalletStore.getState().balances.PLAYER.total).toBe(90);
});

describe('Diamond and ledger reads are owned like the balance read', () => {
  const diamondsOf = (balance: number) => ({ balance, lifetimeEarned: 0, lifetimeSpent: 0 });
  const tx = (id: string) => ({
    id,
    walletType: 'PLAYER',
    amount: 1,
    type: 'credit',
    category: 'promo',
    description: id,
    createdAt: '2026-12-05T00:00:00Z',
  });

  beforeEach(() => {
    useWalletStore.getState().reset();
    localStorage.clear();
  });

  it('an in-flight loadDiamonds resolving after reset() writes nothing to the store or storage', async () => {
    const old = deferred<ReturnType<typeof diamondsOf>>();
    getBalance.mockReturnValueOnce(old.promise);
    const loading = useWalletStore.getState().loadDiamonds(USER);
    const change = useWalletStore.getState().loadDiamonds(USER, { force: true });
    useWalletStore.getState().reset(); // sign-out
    old.resolve(diamondsOf(900));
    await Promise.all([loading, change]);
    expect(getBalance).toHaveBeenCalledOnce();
    const st = useWalletStore.getState();
    expect(st.diamonds).toBe(0);
    expect(st._diamondsUserId).toBeNull();
    expect(st.isLoadingDiamonds).toBe(false);
    expect(localStorage.getItem('wallet-store') ?? '').not.toContain('900');
  });

  it("account A's late Diamond read never overwrites account B's", async () => {
    const old = deferred<ReturnType<typeof diamondsOf>>();
    getBalance.mockReturnValueOnce(old.promise).mockResolvedValueOnce(diamondsOf(30));
    const loading = useWalletStore.getState().loadDiamonds(USER);
    await useWalletStore.getState().loadDiamonds('another-user');
    old.resolve(diamondsOf(900));
    await loading;
    const st = useWalletStore.getState();
    expect(st._diamondsUserId).toBe('another-user');
    expect(st.diamonds).toBe(30);
    expect(st.isLoadingDiamonds).toBe(false);
  });

  it('a forced loadDiamonds during an in-flight read runs a trailing read and publishes the post-mutation balance', async () => {
    const before = deferred<ReturnType<typeof diamondsOf>>();
    const after = deferred<ReturnType<typeof diamondsOf>>();
    getBalance.mockReturnValueOnce(before.promise).mockReturnValueOnce(after.promise);
    const loading = useWalletStore.getState().loadDiamonds(USER);
    // A claim credited Diamonds after the first read left.
    const forced = Array.from({ length: 3 }, () =>
      useWalletStore.getState().loadDiamonds(USER, { force: true })
    );
    expect(getBalance).toHaveBeenCalledOnce();
    before.resolve(diamondsOf(100));
    await vi.waitFor(() => expect(getBalance).toHaveBeenCalledTimes(2));
    // The superseded pre-mutation snapshot is never painted.
    expect(useWalletStore.getState().diamonds).toBe(0);
    after.resolve(diamondsOf(125));
    await Promise.all([loading, ...forced]);
    expect(getBalance).toHaveBeenCalledTimes(2);
    expect(useWalletStore.getState().diamonds).toBe(125);
    expect(useWalletStore.getState().isLoadingDiamonds).toBe(false);
  });

  it('an in-flight loadTransactions resolving after reset() writes nothing', async () => {
    const old = deferred<unknown[]>();
    getTransactionHistory.mockReturnValueOnce(old.promise);
    const loading = useWalletStore.getState().loadTransactions(USER);
    useWalletStore.getState().reset();
    old.resolve([tx('a-1')]);
    await loading;
    expect(useWalletStore.getState().transactions).toEqual([]);
    expect(useWalletStore.getState().isLoadingTransactions).toBe(false);
  });

  it("account A's late ledger read never overwrites account B's", async () => {
    const old = deferred<unknown[]>();
    getTransactionHistory.mockReturnValueOnce(old.promise).mockResolvedValueOnce([tx('b-1')]);
    const loading = useWalletStore.getState().loadTransactions(USER);
    await useWalletStore.getState().loadTransactions('another-user');
    old.resolve([tx('a-1')]);
    await loading;
    expect(useWalletStore.getState().transactions.map((t) => t.id)).toEqual(['b-1']);
    expect(useWalletStore.getState().isLoadingTransactions).toBe(false);
  });

  it('a forced loadTransactions during an in-flight read runs one trailing read', async () => {
    const before = deferred<unknown[]>();
    getTransactionHistory
      .mockReturnValueOnce(before.promise)
      .mockResolvedValueOnce([tx('after-mutation')]);
    const loading = useWalletStore.getState().loadTransactions(USER);
    const forced = useWalletStore.getState().loadTransactions(USER, 25, { force: true });
    before.resolve([tx('before-mutation')]);
    await Promise.all([loading, forced]);
    expect(getTransactionHistory).toHaveBeenCalledTimes(2);
    expect(useWalletStore.getState().transactions.map((t) => t.id)).toEqual(['after-mutation']);
  });
});
