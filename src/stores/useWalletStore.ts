/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE — Wallet Store (Zustand)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Global state for the Triple-Wallet system (Business, Player, Promo)
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { supabase } from '../lib/supabase';
import { WalletService } from '../services/WalletService';
import { DiamondService } from '../services/DiamondService';
import { reportError } from '../utils/errorReporter';

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE-LEVEL CIRCUIT BREAKERS — prevent repeated error reporting floods on persistent RLS errors
// Each breaker trips after 3 failures and resets after 5 min cooldown.
// ═══════════════════════════════════════════════════════════════════════════════
function makeCircuitBreaker(cooldownMs = 5 * 60_000) {
  let failures = 0,
    trippedAt = 0;
  return {
    isOpen(): boolean {
      if (failures < 3) return false;
      if (Date.now() - trippedAt > cooldownMs) {
        failures = 0;
        trippedAt = 0;
        return false;
      }
      return true;
    },
    trip(): void {
      failures++;
      if (failures >= 3 && trippedAt === 0) trippedAt = Date.now();
    },
  };
}
const _txBreaker = makeCircuitBreaker();
const _balanceBreaker = makeCircuitBreaker();
const _diamondBreaker = makeCircuitBreaker();

// ═══════════════════════════════════════════════════════════════════════════════
// 📦 TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type WalletType = 'BUSINESS' | 'PLAYER' | 'PROMO';

export interface WalletBalance {
  type: WalletType;
  available: number;
  locked: number;
  pending: number;
  total: number;
}

export interface WalletTransaction {
  id: string;
  walletType: WalletType;
  amount: number;
  direction: 'credit' | 'debit';
  category: 'buy_in' | 'cash_out' | 'transfer' | 'mint' | 'commission' | 'rakeback' | 'promo';
  description: string;
  timestamp: string;
  reference?: string;
}

interface WalletState {
  // Wallet balances
  balances: {
    BUSINESS: WalletBalance;
    PLAYER: WalletBalance;
    PROMO: WalletBalance;
  };
  isLoadingWallet: boolean;

  // Diamond balance
  diamonds: number;
  isLoadingDiamonds: boolean;

  // Transaction history
  transactions: WalletTransaction[];
  isLoadingTransactions: boolean;

  // Pending operations
  pendingBuyIn: number | null;
  pendingTableId: string | null;
  // Mutex flag: prevents concurrent lock/unlock/transfer from racing
  _operationInFlight: boolean;

  // Actions
  loadBalances: (userId: string, opts?: { force?: boolean }) => Promise<void>;
  loadDiamonds: (userId: string, opts?: { force?: boolean }) => Promise<void>;
  /** Whose balances these are. Guards cross-user bleed on a shared device. */
  _balancesUserId: string | null;
  /**
   * DIAMONDS GET THEIR OWN CLOCK 2026-08-28. `loadDiamonds` was gated on
   * `_balancesAt`, a stamp only `loadBalances` ever writes — and `refreshAll`
   * fires both concurrently, so diamonds permanently inherited the balances'
   * freshness window and any non-forced refresh inside it was a silent no-op.
   * The header's diamond count could then sit stale indefinitely while chips
   * updated beside it.
   */
  _diamondsUserId: string | null;
  _diamondsAt: number;
  /** When the balances were last successfully loaded (ms epoch). */
  _balancesAt: number;
  loadTransactions: (userId: string, limit?: number, opts?: { force?: boolean }) => Promise<void>;
  refreshAll: (userId: string) => Promise<void>;

  // Wallet operations
  /**
   * `idempotencyKey` is minted by the CALLER once per intent and held across
   * a failed attempt, so a retry replays server-side instead of minting twice
   * (launch audit 2026-10-09, S-03).
   */
  mintChips: (
    clubId: string,
    chips: number,
    idempotencyKey: string
  ) => Promise<{ chips: number; success: boolean; error?: string }>;

  reset: () => void;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 📐 CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════════

const createEmptyBalance = (type: WalletType): WalletBalance => ({
  type,
  available: 0,
  locked: 0,
  pending: 0,
  total: 0,
});

const initialState = {
  balances: {
    BUSINESS: createEmptyBalance('BUSINESS'),
    PLAYER: createEmptyBalance('PLAYER'),
    PROMO: createEmptyBalance('PROMO'),
  },
  isLoadingWallet: false,
  diamonds: 0,
  isLoadingDiamonds: false,
  transactions: [] as WalletTransaction[],
  isLoadingTransactions: false,
  pendingBuyIn: null as number | null,
  pendingTableId: null as string | null,
  _operationInFlight: false,
  _balancesUserId: null as string | null,
  _balancesAt: 0,
  _diamondsUserId: null as string | null,
  _diamondsAt: 0,
};

/**
 * ALWAYS-ON WALLET (Dan 2026-08-24, top priority): "I NEVER WANT ANY WALLETS,
 * TABLES, OR ANYTHING TO HAVE TO RELOAD OR RE-SYNC ANY TIME YOU CHANGE PAGES."
 *
 * A balance that was correct 20 seconds ago is still correct now, and every
 * real change already arrives by other means: the atomic_* RPCs emit
 * BALANCE_UPDATED on the MasterBus, PostgresSyncHooks pushes wallet row changes,
 * and useGlobalBalanceSync (mounted in App.tsx) refetches on both. So a mount is
 * NOT evidence that the number is stale - it is just a component appearing.
 *
 * Within this window a mount-time load is a no-op and the store serves what it
 * already has, so navigating between Home, Cashier and Wallet never re-fetches
 * and never shows a skeleton. `force: true` is available for the paths that
 * genuinely need to re-read (an explicit refresh, a completed transfer).
 */
const BALANCE_FRESH_MS = 30_000;

/**
 * ───────────────────────────────────────────────────────────────────────────
 * IN-FLIGHT COALESCING — one network round trip per (action, user), not N
 * ───────────────────────────────────────────────────────────────────────────
 * BALANCE_FRESH_MS above is a freshness check on a stamp that is only written
 * AFTER the request comes back. That makes it useless in the case that
 * actually hurts: several components mounting in the same tick. Every one of
 * them reads the same stale stamp, every one decides it must fetch, and they
 * all fetch. The guard only ever caught the SECOND page view.
 *
 * Measured on production 2026-08-28, opening one tournament page:
 *
 *     wallet_transactions   20 calls   slowest 2,879 ms
 *     profiles              11 calls   slowest 1,976 ms
 *     club_members           8 calls   slowest 2,298 ms
 *     agents                 6 calls   slowest 2,607 ms
 *     /auth/v1/user          7 calls
 *     ------------------------------------------------
 *     85 Supabase round trips, last one landing at 8.6 s
 *
 * The wallet numbers are this bug almost exactly: `DiamondService.getBalance`
 * issues one `profiles` read and TWO `wallet_transactions` reads per call, so
 * seven concurrent callers produce 7 profiles + 14 wallet_transactions, and
 * `loadTransactions` — which had no freshness guard at all — adds the rest.
 * The per-request timings say the same thing from the other side: each group
 * ran `130, 129, 1680, 1773, 1872, 1988` ms, a fast pair and then a ladder
 * climbing ~100 ms a step, which is queueing behind saturation rather than
 * slow SQL. Nothing was polling: ten idle seconds afterwards fired zero
 * requests. It is all mount cost.
 *
 * So the fix is not caching harder, it is not starting the duplicate request.
 * The first caller runs; everyone arriving while it is still in the air gets
 * the SAME promise and the same answer.
 *
 * `finally` clears the entry on both paths deliberately. Leaving a rejected
 * promise in the map would cache the failure and every later caller would
 * inherit it — the wallet would then stay broken for the whole session
 * instead of retrying on the next mount.
 */
// Balance invalidations need a trailing snapshot if an older read is already
// running. The record also owns publication, so reset or another account can
// retire it without letting a late response repopulate the store.
type OwnedLoad = {
  userId: string;
  refreshAgain: boolean;
  promise: Promise<void>;
};

let _balanceLoad: OwnedLoad | null = null;

// Diamonds and the ledger use the same ownership record (Wave K 2026-12-05).
// A bare coalescing map keyed by user let a read started for account A land
// after sign-out or a switch to B and repaint A's figure (and persist it to
// localStorage), and a forced post-mutation refresh joining an older read
// returned that older read's pre-mutation answer instead of a trailing one.
let _diamondLoad: OwnedLoad | null = null;
let _txLoad: (OwnedLoad & { limit: number }) | null = null;

// ═══════════════════════════════════════════════════════════════════════════════
// 🏪 STORE IMPLEMENTATION
// ═══════════════════════════════════════════════════════════════════════════════

export const useWalletStore = create<WalletState>()(
  persist(
    (set, get) => ({
      ...initialState,

      loadBalances: async (userId: string, opts?: { force?: boolean }) => {
        const st = get();
        if (_balanceLoad?.userId === userId) {
          if (opts?.force) _balanceLoad.refreshAgain = true;
          return _balanceLoad.promise;
        }
        // This store displays one account. Any other account's pending read
        // loses ownership even when this account can be served from cache.
        _balanceLoad = null;
        if (
          !opts?.force &&
          st._balancesUserId === userId &&
          Date.now() - st._balancesAt < BALANCE_FRESH_MS
        ) {
          if (st.isLoadingWallet) set({ isLoadingWallet: false });
          return;
        }

        const load = { userId, refreshAgain: false, promise: Promise.resolve() };
        _balanceLoad = load;
        const haveBalancesForThisUser = st._balancesUserId === userId && st._balancesAt > 0;
        if (!haveBalancesForThisUser) set({ isLoadingWallet: true });
        load.promise = (async () => {
          try {
            do {
              load.refreshAgain = false;
              try {
                const walletBalances = await WalletService.getBalances(userId);
                if (_balanceLoad !== load) return;
                if (load.refreshAgain) continue;
                const balances = {
                  BUSINESS: createEmptyBalance('BUSINESS'),
                  PLAYER: createEmptyBalance('PLAYER'),
                  PROMO: createEmptyBalance('PROMO'),
                };

                for (const wallet of walletBalances) {
                  const type = wallet.walletType as WalletType;
                  if (type in balances) {
                    balances[type] = {
                      type,
                      available: wallet.availableBalance,
                      locked: wallet.lockedBalance,
                      pending: 0,
                      total: wallet.balance,
                    };
                  }
                }
                set({ balances, _balancesUserId: userId, _balancesAt: Date.now() });
              } catch (error) {
                if (!_balanceBreaker.isOpen()) {
                  _balanceBreaker.trip();
                  reportError(error, 'useWalletStore.Load_balances_failed');
                }
                // An unreadable snapshot leaves the last known balance intact.
              }
            } while (_balanceLoad === load && load.refreshAgain);
          } finally {
            if (_balanceLoad === load) {
              _balanceLoad = null;
              set({ isLoadingWallet: false });
            }
          }
        })();
        return load.promise;
      },

      loadDiamonds: async (userId: string, opts?: { force?: boolean }) => {
        const st = get();
        // Diamonds' OWN freshness stamp — see the _diamondsAt note on the
        // state shape for why reading the balances' stamp made this a no-op.
        if (_diamondLoad?.userId === userId) {
          // A forced caller knows the balance changed after the in-flight read
          // began: queue one trailing read rather than inheriting the old one.
          if (opts?.force) _diamondLoad.refreshAgain = true;
          return _diamondLoad.promise;
        }
        // Another account's pending read loses ownership even when this
        // account can be served from cache.
        _diamondLoad = null;
        if (
          !opts?.force &&
          st._diamondsUserId === userId &&
          Date.now() - st._diamondsAt < BALANCE_FRESH_MS
        ) {
          if (st.isLoadingDiamonds) set({ isLoadingDiamonds: false });
          return;
        }

        const load: OwnedLoad = { userId, refreshAgain: false, promise: Promise.resolve() };
        _diamondLoad = load;
        if (!(st._diamondsUserId === userId && st._diamondsAt > 0)) {
          /* Phase 11 line 7: a figure this account does not own - another
             account's on a shared device, or one an older build saved with
             no owner - is never painted as this player's balance, not while
             the read is in flight and not after it fails. */
          set(
            st._diamondsUserId === userId
              ? { isLoadingDiamonds: true }
              : { isLoadingDiamonds: true, diamonds: 0, _diamondsUserId: null, _diamondsAt: 0 }
          );
        }
        load.promise = (async () => {
          try {
            do {
              load.refreshAgain = false;
              try {
                // Load diamonds via centralized DiamondService (profiles.diamonds source-of-truth)
                const wallet = await DiamondService.getBalance(userId);
                if (_diamondLoad !== load) return;
                if (load.refreshAgain) continue;
                set({
                  diamonds: wallet.balance || 0,
                  _diamondsUserId: userId,
                  _diamondsAt: Date.now(),
                });
              } catch (error) {
                if (!_diamondBreaker.isOpen()) {
                  _diamondBreaker.trip();
                  reportError(error, 'useWalletStore.Load_diamonds_failed');
                }
                // 2026-08-24: this used to `set({ diamonds: 0 })`. A failed fetch is
                // not evidence the player has no diamonds - it wiped a perfectly good
                // cached value and showed zero, which reads as "your diamonds are
                // gone". Keep the last known value; the next successful load or a
                // BALANCE_UPDATED will correct it.
              }
            } while (_diamondLoad === load && load.refreshAgain);
          } finally {
            if (_diamondLoad === load) {
              _diamondLoad = null;
              set({ isLoadingDiamonds: false });
            }
          }
        })();
        return load.promise;
      },

      loadTransactions: async (userId: string, limit = 25, opts?: { force?: boolean }) => {
        if (_txLoad?.userId === userId && _txLoad.limit === limit) {
          if (opts?.force) _txLoad.refreshAgain = true;
          return _txLoad.promise;
        }
        // The store shows one ledger; a newer request (another account or a
        // different page size) retires the older read's right to publish.
        const load = { userId, limit, refreshAgain: false, promise: Promise.resolve() };
        _txLoad = load;
        set({ isLoadingTransactions: true });
        load.promise = (async () => {
          try {
            do {
              load.refreshAgain = false;
              try {
                const txHistory = await WalletService.getTransactionHistory(userId, { limit });
                if (_txLoad !== load) return;
                if (load.refreshAgain) continue;
                const transactions: WalletTransaction[] = txHistory.map((tx) => ({
                  id: tx.id,
                  walletType: tx.walletType as WalletType,
                  amount: tx.amount,
                  direction: tx.type as 'credit' | 'debit',
                  category: tx.category as WalletTransaction['category'],
                  description: tx.description,
                  timestamp: tx.createdAt,
                  reference: tx.relatedEntityId,
                }));
                set({ transactions });
              } catch (error) {
                if (!_txBreaker.isOpen()) {
                  _txBreaker.trip();
                  reportError(error, 'useWalletStore.Load_transactions_failed');
                }
              }
            } while (_txLoad === load && load.refreshAgain);
          } finally {
            if (_txLoad === load) {
              _txLoad = null;
              set({ isLoadingTransactions: false });
            }
          }
        })();
        return load.promise;
      },

      refreshAll: async (userId: string) => {
        await Promise.all([
          get().loadBalances(userId),
          get().loadDiamonds(userId),
          get().loadTransactions(userId),
        ]);
      },

      mintChips: async (clubId: string, chips: number, idempotencyKey: string) => {
        try {
          const result = await WalletService.mintChips(clubId, chips, idempotencyKey);
          if (result.success) {
            // Refresh balances after minting
            return { chips: result.chipsAdded, success: true };
          }
          return { chips: 0, success: false, error: result.error };
        } catch (error) {
          reportError(error, 'useWalletStore.Mint_chips_failed');
          // Surface the reason to the caller. Swallowing it turned
          // "Minting is locked for clubs in a union" into "please try again",
          // which is advice that can never succeed.
          return {
            chips: 0,
            success: false,
            error: error instanceof Error ? error.message : undefined,
          };
        }
      },

      reset: () => {
        // Retire every in-flight read so none can repaint (or persist) the
        // signed-out account's figures after this.
        _balanceLoad = null;
        _diamondLoad = null;
        _txLoad = null;
        set(initialState);
      },
    }),
    {
      name: 'wallet-store',
      /**
       * ALWAYS-ON (Dan, 2026-08-24). This was `() => ({})` - nothing at all was
       * persisted - so every hard reload, PWA cold start and iOS tab reclaim put
       * the wallet back to 0 and made the player watch it re-populate.
       *
       * This DOES reverse the previous note ("Don't persist wallet data for
       * security"), so the reasoning is spelled out rather than assumed:
       *
       *   - What is stored is the player's OWN balance, which is rendered to
       *     them on the next frame anyway, and the Supabase session JWT already
       *     lives in this same localStorage under `smarter-poker-auth`. The
       *     integer is strictly less sensitive than the token beside it.
       *   - The real risk is CROSS-USER BLEED on a shared device, and that is
       *     handled rather than avoided: `_balancesUserId` is persisted with the
       *     numbers and every read path treats a mismatch as stale and refetches,
       *     `_balancesAt` bounds how long a rehydrated value is trusted, and
       *     `reset()` runs on sign-out via MasterBus and clears all of it.
       *
       * `transactions` stays UNPERSISTED on purpose: a ledger is genuinely
       * sensitive, it is large, and no surface needs it instantly on boot.
       */
      /* STALE STORAGE (Diamond Phase 11, line 7). Until 2026-09-30 the Diamond
         figure was saved WITHOUT its owner and time (the two fields below), so
         after a sign-out the app never saw - another app on this origin, a
         closed tab - the next account booted painting the last account's
         Diamonds as its own, and kept them if its first read failed. A figure
         an older build saved (version 0) is discarded, not shown; the chip
         balances always carried their owner and are kept as they were. */
      version: 1,
      migrate: (persisted, version) => {
        const saved = (persisted ?? {}) as Partial<WalletState>;
        return (
          version < 1 ? { ...saved, diamonds: 0, _diamondsUserId: null, _diamondsAt: 0 } : saved
        ) as WalletState;
      },
      partialize: (state) => ({
        balances: state.balances,
        diamonds: state.diamonds,
        _balancesUserId: state._balancesUserId,
        _balancesAt: state._balancesAt,
        _diamondsUserId: state._diamondsUserId,
        _diamondsAt: state._diamondsAt,
      }),
    }
  )
);

// ═══════════════════════════════════════════════════════════════════════════════
// 📐 HELPER HOOKS
// ═══════════════════════════════════════════════════════════════════════════════

/* useTotalBalance REMOVED (launch audit 2026-10-09, S-11): it summed
   BUSINESS + PLAYER + PROMO into one figure, the exact conflation
   WalletService forbids ("Anyone who needs a total should say what it is a
   total OF"), and nothing called it. */

export function useAvailableChips() {
  const balances = useWalletStore((s) => s.balances);
  return balances.PLAYER.available;
}

export function useCanBuyIn(amount: number) {
  const balances = useWalletStore((s) => s.balances);
  return balances.PLAYER.available >= amount;
}
