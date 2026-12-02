/**
 * BOUNDED PER-DESTINATION REFUSAL COOLDOWN (2026-12-01, Backup certification
 * blocker on 47019cb9eb: runs 46757274137 and 46772538476).
 *
 * When a cash cluster destination table is operator-floor parked (for example
 * `ca_operator_table_closes` or `ca_operator_floor_hold` with `mode = 'park'`),
 * `fn_ca_operator_floor_entry_guard` refuses seat entry with
 * `OPERATOR_FLOOR_PARKED`, and `fn_cash_seat_move_execute` terminally cancels
 * the `cash_seat_moves` row returning `{ ok: false, reason: 'destination_refused' }`.
 *
 * Because the SQL tick (`fn_cash_cluster_tick_uncapped`) plans moves solely
 * from table seat counts and open `cash_seat_moves` rows, cancelling that row
 * immediately let the next `ClusterController.wake(gameId)` (~500 ms after hand
 * completion) or 5 s pass plan another doomed `must_move` row to the same
 * parked destination, thrashing both the planner and every feeder table every
 * ~2.5 s.
 *
 * This module tracks two orthogonal in-process signals (zero extra DB I/O):
 *   1. `destination_refused` TTL cooldown (`DESTINATION_REFUSED_COOLDOWN_MS`):
 *      armed when `fn_cash_seat_move_execute` returns `destination_refused`;
 *      cleared on TTL expiry or the instant any move actually lands at that
 *      destination.
 *   2. Operator-floor entry park (`refreshOperatorFloor()`):
 *      set when this process's own engine on that table reads an active entry
 *      park (`hold.mode === 'park'`, pending `close`, or `operatorClosureOnlyId`);
 *      cleared when that engine later confirms the entry park lifted (never
 *      clearing an independent `destination_refused` TTL, because a `closed`
 *      `ca_operator_table_closes` row still triggers the entry guard even when
 *      `fn_ca_operator_floor_state` reports `close: null`).
 *
 * Ordinary seat-taken races (`destination_full`) never arm this cooldown: a
 * Main seat can open again two seconds later.
 */

export const DESTINATION_REFUSED_COOLDOWN_MS = 30_000;

interface RefusalEntry {
  untilMs: number;
  gameId: string | null;
}

const destinationRefusedUntil = new Map<string, RefusalEntry>();
const operatorFloorParkedTables = new Map<string, string | null>();

function pruneExpired(tableId: string, nowMs: number): RefusalEntry | null {
  const entry = destinationRefusedUntil.get(tableId);
  if (!entry) return null;
  if (nowMs >= entry.untilMs) {
    destinationRefusedUntil.delete(tableId);
    return null;
  }
  return entry;
}

/**
 * Record a terminal `destination_refused` outcome for `toTableId`. Non-refusal
 * reasons (e.g. `destination_full`) are ignored so normal seat-taken races
 * continue feeding on the very next hand.
 */
export function noteSeatMoveDestinationRefused(
  toTableId: string | null | undefined,
  gameId?: string | null,
  reason: string = 'destination_refused',
  nowMs: number = Date.now()
): void {
  if (!toTableId || reason !== 'destination_refused') return;
  const existing = pruneExpired(toTableId, nowMs);
  destinationRefusedUntil.set(toTableId, {
    untilMs: nowMs + DESTINATION_REFUSED_COOLDOWN_MS,
    gameId: gameId ?? existing?.gameId ?? null,
  });
}

/**
 * Record or clear an operator-floor entry park observed directly by this
 * process's engine on `tableId` via `fn_ca_operator_floor_state`.
 */
export function setOperatorFloorParkedDestination(
  tableId: string | null | undefined,
  parked: boolean,
  gameId?: string | null
): void {
  if (!tableId) return;
  if (parked) {
    operatorFloorParkedTables.set(
      tableId,
      gameId ?? operatorFloorParkedTables.get(tableId) ?? null
    );
  } else {
    operatorFloorParkedTables.delete(tableId);
  }
}

/**
 * Clear any refusal cooldown / park record for `toTableId` once a seat move
 * actually lands there.
 */
export function clearSeatMoveDestinationRefusal(toTableId: string | null | undefined): void {
  if (!toTableId) return;
  destinationRefusedUntil.delete(toTableId);
  operatorFloorParkedTables.delete(toTableId);
}

/** True while `toTableId` is operator-floor parked or inside a `destination_refused` cooldown. */
export function isSeatMoveDestinationRefused(
  toTableId: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!toTableId) return false;
  if (operatorFloorParkedTables.has(toTableId)) return true;
  return pruneExpired(toTableId, nowMs) !== null;
}

export interface ClusterDestinationRefusalOptions {
  /**
   * Specific destination table targeted by this wake or check (for example a
   * Main 2 vacancy or parked Main 2). Checked directly so a parked Main 2 is
   * skipped even while Main 1 is healthy, and a healthy Main 2 is never
   * suppressed by a parked Main 1.
   */
  targetTableId?: string | null;
  /**
   * Known destination (Main) table IDs for this game. When multiple
   * destinations exist, a game-wide check suppresses work only when EVERY
   * known destination is refused.
   */
  destinationTableIds?: ReadonlyArray<string> | null;
  /**
   * Total active table count reported by the cluster tick (`result.tables`).
   * A cluster with `tableCount >= 3` has at least two destination tables
   * (e.g. Main 1 + Main 2 + Feeder), so a single refused destination does not
   * suppress wakes for the healthy destination(s).
   */
  tableCount?: number | null;
  /** Explicit wall-clock override for deterministic tests. */
  nowMs?: number;
}

function countRefusedDestinationsForGame(
  gameId: string | null | undefined,
  main1TableId: string | null | undefined,
  nowMs: number
): number {
  const refused = new Set<string>();
  if (main1TableId && isSeatMoveDestinationRefused(main1TableId, nowMs)) {
    refused.add(main1TableId);
  }
  if (gameId) {
    for (const [tableId, parkedGameId] of operatorFloorParkedTables) {
      if (parkedGameId === gameId) refused.add(tableId);
    }
    for (const [tableId, entry] of destinationRefusedUntil) {
      if (nowMs >= entry.untilMs) {
        destinationRefusedUntil.delete(tableId);
        continue;
      }
      if (entry.gameId === gameId) refused.add(tableId);
    }
  }
  return refused.size;
}

/**
 * True while `ClusterController` should hold back wake ticks / plan signals
 * for `gameId` because its targeted destination (or every destination of the
 * game) is actively refusing entries.
 *
 * - When `targetTableId` is supplied (e.g. Main 2), evaluates that destination
 *   directly so a parked Main 2 is skipped while a healthy Main 2 is never
 *   suppressed by a parked Main 1.
 * - When `destinationTableIds` is supplied, suppresses only when every listed
 *   destination is refused.
 * - When `tableCount >= 3` (multi-main game), suppresses game-wide wakes only
 *   when every destination table (`Math.max(2, tableCount - 1)`) is refused.
 * - Otherwise, checks `main1TableId` when known, or falls back to any refused
 *   destination recorded for `gameId` before the first 5 s pass.
 */
export function isClusterGameDestinationRefused(
  gameId: string | null | undefined,
  main1TableId?: string | null,
  nowMsOrOpts?: number | ClusterDestinationRefusalOptions
): boolean {
  const nowMs = typeof nowMsOrOpts === 'number' ? nowMsOrOpts : (nowMsOrOpts?.nowMs ?? Date.now());
  const opts = typeof nowMsOrOpts === 'object' && nowMsOrOpts !== null ? nowMsOrOpts : undefined;

  if (opts?.targetTableId) {
    return isSeatMoveDestinationRefused(opts.targetTableId, nowMs);
  }

  if (opts?.destinationTableIds && opts.destinationTableIds.length > 0) {
    return opts.destinationTableIds.every((id) => isSeatMoveDestinationRefused(id, nowMs));
  }

  const refusedCount = countRefusedDestinationsForGame(gameId, main1TableId, nowMs);
  if (refusedCount === 0) return false;

  if (
    typeof opts?.tableCount === 'number' &&
    Number.isFinite(opts.tableCount) &&
    opts.tableCount >= 3
  ) {
    const minDestinations = Math.max(2, opts.tableCount - 1);
    return refusedCount >= minDestinations;
  }

  if (main1TableId) return isSeatMoveDestinationRefused(main1TableId, nowMs);
  return refusedCount > 0;
}

/** Test seam only: production state expires by TTL or clears on landed moves. */
export function resetDestinationRefusalCooldownForTest(): void {
  destinationRefusedUntil.clear();
  operatorFloorParkedTables.clear();
}
