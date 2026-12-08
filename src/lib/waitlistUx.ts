/**
 * Shared client-side waitlist UX helpers:
 * - 3-player table-spawn progress callout ("2/3 Waiting - 1 More Starts Table 2")
 * - Pre-join club chip balance check + insufficient_chips telemetry
 * - Per-stake preferred buy-in BB multiplier persistence (`ca_preferred_buyin_bb:<stake>`)
 * - Opt-in auto-buy-in on waitlist seat preference (default false)
 * - Active-hand / multi-table coordination flags (mirrored on window so
 *   entry-chunk GlobalWaitlistListener reads them with zero static imports)
 * - Seamless table-to-table transfer intent tracking
 */

export const PREFERRED_BUYIN_BB_PREFIX = 'ca_preferred_buyin_bb:';
export const AUTO_BUYIN_ON_WAITLIST_KEY = 'ca_waitlist_auto_buyin';

interface WaitlistWindowGlobals {
  __CA_ACTIVE_HAND_TABLES__?: Set<string>;
  __CA_MULTI_TABLE_ACTIVE__?: boolean;
  __CA_WAITLIST_TRANSFER_SOURCES__?: Map<string, string>;
}

function getWindowGlobals(): WaitlistWindowGlobals | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as WaitlistWindowGlobals;
}

/**
 * Title-Cased progress callout for full cash tables approaching the 3-player
 * automatic second-table threshold. Returns null for counts outside 1..2.
 */
export function formatWaitlistTableSpawnCallout(waitingCount: number): string | null {
  if (waitingCount === 1) return '1/3 Waiting - 2 More Start Table 2';
  if (waitingCount === 2) return '2/3 Waiting - 1 More Starts Table 2';
  return null;
}

export type WaitlistChipBalanceCheck =
  | { ok: true }
  | { ok: false; needed: number; message: string };

/**
 * Checks the player's known club chip balance against the table's minimum
 * buy-in before queuing a waitlist spot. Unknown balances (null/undefined)
 * are allowed through so the server remains authoritative when balance has
 * not loaded yet.
 */
export function checkWaitlistChipBalance(opts: {
  balance: number | null | undefined;
  minBuyIn: number | null | undefined;
  gameId?: string | null;
  tableId?: string | null;
}): WaitlistChipBalanceCheck {
  const { balance, minBuyIn, gameId, tableId } = opts;
  if (
    typeof balance !== 'number' ||
    !Number.isFinite(balance) ||
    typeof minBuyIn !== 'number' ||
    !Number.isFinite(minBuyIn) ||
    minBuyIn <= 0
  ) {
    return { ok: true };
  }
  if (balance >= minBuyIn) {
    return { ok: true };
  }
  void import('./analytics')
    .then(({ capture }) =>
      capture('waitlist_join_blocked', {
        reason: 'insufficient_chips',
        game_id: gameId ?? null,
        table_id: tableId ?? null,
        balance,
        min_buy_in: minBuyIn,
      })
    )
    .catch(() => {
      /* Optional telemetry never blocks user feedback. */
    });
  const formattedMin = minBuyIn.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return {
    ok: false,
    needed: minBuyIn,
    message: `Not Enough Chips To Join Waitlist. Need At Least ${formattedMin} Chips - Reload Chips First.`,
  };
}

export function normalizeStakeKey(stake: string | null | undefined): string {
  return String(stake ?? '')
    .trim()
    .replace(/\s+/g, '');
}

export function getPreferredBuyInBb(stakeKey: string | null | undefined): number | null {
  const normalized = normalizeStakeKey(stakeKey);
  if (!normalized || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PREFERRED_BUYIN_BB_PREFIX}${normalized}`);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function setPreferredBuyInBb(
  stakeKey: string | null | undefined,
  bbMultiplier: number
): void {
  const normalized = normalizeStakeKey(stakeKey);
  if (!normalized || !Number.isFinite(bbMultiplier) || bbMultiplier <= 0) return;
  if (typeof localStorage === 'undefined') return;
  try {
    const rounded = Math.round(bbMultiplier * 100) / 100;
    localStorage.setItem(`${PREFERRED_BUYIN_BB_PREFIX}${normalized}`, String(rounded));
  } catch {
    /* Storage quota or private mode errors are non-fatal. */
  }
}

export function computePreferredBuyInAmount(opts: {
  stakeKey?: string | null;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
  accountBalance: number | null;
}): number | null {
  const { stakeKey, bigBlind, minBuyIn, maxBuyIn, accountBalance } = opts;
  if (!Number.isFinite(bigBlind) || bigBlind <= 0) return null;
  const preferredBb = getPreferredBuyInBb(stakeKey);
  if (preferredBb === null) return null;
  const raw = preferredBb * bigBlind;
  const upperBound =
    accountBalance !== null && Number.isFinite(accountBalance)
      ? Math.min(maxBuyIn, accountBalance)
      : maxBuyIn;
  const effectiveUpper = Math.max(minBuyIn, upperBound);
  const clamped = Math.max(minBuyIn, Math.min(effectiveUpper, raw));
  return Number.isFinite(clamped) && clamped > 0 ? Math.round(clamped * 100) / 100 : null;
}

export function getAutoBuyInOnWaitlistSeat(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(AUTO_BUYIN_ON_WAITLIST_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setAutoBuyInOnWaitlistSeat(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(AUTO_BUYIN_ON_WAITLIST_KEY, enabled ? 'true' : 'false');
  } catch {
    /* Storage quota or private mode errors are non-fatal. */
  }
}

export function setTableActiveHand(tableId: string | undefined, inHand: boolean): void {
  if (!tableId) return;
  const g = getWindowGlobals();
  if (!g) return;
  if (!g.__CA_ACTIVE_HAND_TABLES__) {
    g.__CA_ACTIVE_HAND_TABLES__ = new Set<string>();
  }
  if (inHand) {
    g.__CA_ACTIVE_HAND_TABLES__.add(tableId);
  } else {
    g.__CA_ACTIVE_HAND_TABLES__.delete(tableId);
  }
}

export function isTableInActiveHand(tableId: string | undefined): boolean {
  if (!tableId) return false;
  const g = getWindowGlobals();
  return Boolean(g?.__CA_ACTIVE_HAND_TABLES__?.has(tableId));
}

export function setMultiTableMounted(mounted: boolean): void {
  const g = getWindowGlobals();
  if (!g) return;
  g.__CA_MULTI_TABLE_ACTIVE__ = mounted;
}

export function isMultiTableMounted(): boolean {
  const g = getWindowGlobals();
  return g?.__CA_MULTI_TABLE_ACTIVE__ === true;
}

export function recordWaitlistTransferSource(
  targetKey: string | undefined | null,
  sourceTableId: string | undefined | null
): void {
  if (!targetKey || !sourceTableId || targetKey === sourceTableId) return;
  const g = getWindowGlobals();
  if (!g) return;
  if (!g.__CA_WAITLIST_TRANSFER_SOURCES__) {
    g.__CA_WAITLIST_TRANSFER_SOURCES__ = new Map<string, string>();
  }
  g.__CA_WAITLIST_TRANSFER_SOURCES__.set(targetKey, sourceTableId);
}

export function consumeWaitlistTransferSource(
  tableId: string | undefined,
  clusterId?: string | null
): string | null {
  const g = getWindowGlobals();
  const map = g?.__CA_WAITLIST_TRANSFER_SOURCES__;
  if (!map || map.size === 0) return null;
  const keys = [tableId, clusterId].filter((k): k is string => Boolean(k));
  for (const key of keys) {
    const source = map.get(key);
    if (source && source !== tableId) {
      map.delete(key);
      return source;
    }
  }
  return null;
}

/**
 * Starts a lightweight 2-minute waitlist liveness heartbeat (`fn_cash_waitlist_heartbeat`)
 * while `shouldSend()` returns true. Returns a stop function.
 */
export function startWaitlistHeartbeat(
  shouldSend: () => boolean,
  send: () => unknown,
  intervalMs = 120_000
): () => void {
  if (typeof setInterval === 'undefined') return () => {};
  const id = setInterval(() => {
    if (!shouldSend()) return;
    try {
      void Promise.resolve(send()).catch(() => {
        /* Fail-soft when heartbeat RPC is unavailable. */
      });
    } catch {
      /* Fail-soft when heartbeat RPC throws synchronously. */
    }
  }, intervalMs);
  return () => clearInterval(id);
}
