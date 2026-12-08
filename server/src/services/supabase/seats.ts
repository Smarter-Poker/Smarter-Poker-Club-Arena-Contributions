/**
 * Supabase helpers — seat lifecycle: leaving, cashing out, the waitlist.
 *
 * Split out of the 1,474-line `src/services/supabase.ts` module on 2026-08-08
 * (deploy tooling caps a single file at ~50 KB). This is a pure move: function
 * bodies are byte-identical to the original — the only edits are module
 * boundaries and the import of the shared client from `./client.js`.
 * `src/services/supabase.ts` remains as a barrel re-exporting every submodule,
 * so no import anywhere else in the codebase changed.
 */

import { supabase } from './client.js';
import { pushFinancialUpdate } from '../financialPush.js';
import { pushWaitlistSeatOpen } from '../waitlistSeatPush.js';
import { reportError } from '../errorReporter.js';
import { tableCountChangedFilter } from './tables.js';
import type { LeavePendingOperation } from '../../observability/LeavePendingDiagnostic.js';
import { isLightningHandInProgress } from '../../lightning/rpcErrors.js';
import { RateLimitedLog } from '../../lightning/RateLimitedLog.js';

/** A deferred departure is said once a minute per seat, not on every retry pass. */
const lightningDeferralLog = new RateLimitedLog(60_000);

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CASHING A SEAT OUT LIVES IN THE DATABASE NOW (2026-08-27)
 * ═══════════════════════════════════════════════════════════════════════════
 * Both functions below share ONE occupancy-bound RPC, `fn_cashout_seat_occupancy`.
 *
 * THE BUG THAT MOVED IT. Cash-out used to be three PostgREST round-trips here:
 * read the stack, credit it, stamp `left_at`. Three round-trips are three
 * TRANSACTIONS, and the read took no lock, so `atomic_table_addon` could commit
 * `stack = stack + n` in the gap. The credit paid the PRE-add-on stack while
 * the seat-exit trigger recorded the POST-add-on one, and the difference was
 * destroyed. Three times in 30 days, 205.68 chips, each reconstructing to the
 * penny as `cash-out + add-on == stack`.
 *
 * WHY THE 2026-08-26 FIX MISSED IT. That pass added `FOR UPDATE` to
 * `atomic_table_addon` "so this serialises with atomic_table_cashout" - but the
 * engine never calls `atomic_table_cashout`; its only callers are client-side.
 * One side of a handshake is not a handshake, and the bug recurred the next
 * day. The RPC takes the same lock, so both orderings are now safe: an add-on
 * already in flight commits first and we refund the larger stack; an add-on
 * arriving second finds `left_at` set, its own zero-row guard raises, and its
 * debit rolls back.
 *
 * The database assigns each occupancy a UUID, renewed even if a physical
 * seat row and its timestamp are reused. Callers retain that original UUID.
 * The RPC binds authorization, locked credit, exit and durable receipt to it.
 * Repeating a committed request returns its original receipt, even after a
 * rejoin. An unknown identity fails before any financial mutation.
 * ═══════════════════════════════════════════════════════════════════════════
 */

/**
 * Mark a seat as left, cash it out atomically, and sync the table's player count.
 *
 * 2026-08-26: the first line used to read "Mark a HORSE as having left". It is
 * not horse-only and has not been for a long time - ServerTableEngineSeating
 * calls it as the last-resort fallback when atomicCashout fails for ANY player,
 * real ones included. Believing the old sentence would lead someone to assume a
 * failure here cannot touch a human's chips. It can.
 *
 * Departure is confirmed only for the original occupancy.
 */
type CashoutScope = { userId: string; tableId: string; seatNumber: number; occupancyId: string };

export interface SeatCashoutReceipt {
  asset?: 'chips' | 'diamonds';
  ok: true;
  stack: number;
  credited: boolean;
  seat_number: number;
  occupancy_id: string;
  user_id: string;
  table_id: string;
  idempotency_key: string;
  tournament_table: boolean;
}

/** A receipt must prove the exact occupancy this request was authorized for. */
export function confirmedCashout(data: unknown, scope: CashoutScope): SeatCashoutReceipt {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Cash-out receipt missing; departure unconfirmed');
  }
  const receipt = data as Record<string, unknown>;
  if (
    receipt.ok !== true ||
    receipt.reason !== undefined ||
    typeof receipt.stack !== 'number' ||
    !Number.isFinite(receipt.stack) ||
    receipt.stack < 0 ||
    Math.round(receipt.stack * 100) / 100 !== receipt.stack ||
    (receipt.asset === 'diamonds' && !Number.isSafeInteger(receipt.stack)) ||
    receipt.seat_number !== scope.seatNumber ||
    receipt.occupancy_id !== scope.occupancyId ||
    receipt.user_id !== scope.userId ||
    receipt.table_id !== scope.tableId ||
    receipt.idempotency_key !== 'cashout:occupancy:' + scope.occupancyId ||
    typeof receipt.credited !== 'boolean' ||
    typeof receipt.tournament_table !== 'boolean'
  ) {
    throw new Error('Cash-out receipt does not confirm the requested occupancy');
  }
  return receipt as unknown as SeatCashoutReceipt;
}

export async function getSeatCashoutReceipt(
  userId: string,
  tableId: string,
  seatNumber: number,
  occupancyId: string,
  poolSessionId?: string
): Promise<SeatCashoutReceipt | null> {
  const { data, error } = await supabase.rpc(
    poolSessionId ? 'fn_get_lightning_room_cashout_receipt' : 'fn_get_seat_cashout_receipt',
    {
      ...(poolSessionId ? { p_pool_session_id: poolSessionId } : {}),
      p_user_id: userId,
      p_table_id: tableId,
      p_seat_number: seatNumber,
      p_occupancy_id: occupancyId,
    }
  );
  if (error) throw new Error(String(error.message || 'Cashout outcome lookup failed'));
  return data === null
    ? null
    : confirmedCashout(data, { userId, tableId, seatNumber, occupancyId });
}

/** Only the original authenticated administrator may replay retained authority. */
export async function getAdminSeatCashoutReceipt(
  actorId: string,
  userId: string,
  tableId: string,
  seatNumber: number,
  occupancyId: string
): Promise<SeatCashoutReceipt | null> {
  const { data, error } = await supabase.rpc('fn_get_admin_seat_cashout_receipt', {
    p_actor_id: actorId,
    p_user_id: userId,
    p_table_id: tableId,
    p_seat_number: seatNumber,
    p_occupancy_id: occupancyId,
  });
  if (error) throw new Error(String(error.message || 'Admin cashout outcome lookup failed'));
  return data === null
    ? null
    : confirmedCashout(data, { userId, tableId, seatNumber, occupancyId });
}

export interface AdminDepartureAuthority {
  actorId: string;
  clubId: string;
  reason: string;
}

export async function legacyLightningLeaveRequiresReload(
  userId: string,
  tableId: string,
  occupancyId: string
): Promise<boolean> {
  const { data, error } = await supabase.rpc('fn_lightning_legacy_leave_requires_reload', {
    p_user_id: userId,
    p_table_id: tableId,
    p_occupancy_id: occupancyId,
  });
  if (error || typeof data !== 'boolean')
    throw new Error(error?.message ?? 'Could not verify original seat');
  return data;
}

/** Commit a human's Lightning-room decision before dispatching the anchor's leave. */
export async function requestLightningRoomDeparture(
  poolSessionId: string,
  userId: string,
  tableId: string,
  seatNumber: number,
  occupancyId: string,
  confirmed: boolean
): Promise<{ ok: boolean; reason?: string; blind_off?: boolean; hands_remaining?: number }> {
  const { data, error } = await supabase.rpc('fn_lightning_request_room_departure', {
    p_pool_session_id: poolSessionId,
    p_user_id: userId,
    p_table_id: tableId,
    p_seat_number: seatNumber,
    p_occupancy_id: occupancyId,
    p_confirm_hand_count: confirmed,
  });
  if (
    error ||
    !data ||
    typeof data.ok !== 'boolean' ||
    (data.ok ? typeof data.blind_off !== 'boolean' : typeof data.reason !== 'string')
  )
    throw new Error(error?.message ?? 'Lightning departure unconfirmed');
  return data;
}

export async function requestSeatDeparture(
  userId: string,
  tableId: string,
  seatNumber: number,
  occupancyId: string,
  leaveMode: 'voluntary' | 'forced',
  admin?: AdminDepartureAuthority
): Promise<void> {
  if (admin && leaveMode !== 'forced') throw new Error('Admin Departure Must Be Forced');
  const { data, error } = await supabase.rpc(
    admin ? 'fn_request_admin_seat_departure' : 'fn_request_seat_departure',
    {
      p_user_id: userId,
      p_table_id: tableId,
      p_seat_number: seatNumber,
      p_occupancy_id: occupancyId,
      ...(admin
        ? {
            p_actor_id: admin.actorId,
            p_club_id: admin.clubId,
            p_reason: admin.reason,
          }
        : { p_leave_mode: leaveMode }),
    }
  );
  if (error) throw new Error(error.message || 'Departure Request Failed');
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    data.accepted !== true ||
    data.user_id !== userId ||
    data.table_id !== tableId ||
    data.seat_number !== seatNumber ||
    data.occupancy_id !== occupancyId ||
    !['voluntary', 'forced'].includes(data.leave_mode) ||
    (leaveMode === 'forced' && data.leave_mode !== 'forced') ||
    typeof data.tournament_table !== 'boolean'
  ) {
    throw new Error('Departure Request Was Not Confirmed');
  }
  if (admin) {
    const authority = data.admin_authorization;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      !authority ||
      authority.occupancy_id !== occupancyId ||
      typeof authority.actor_id !== 'string' ||
      !uuid.test(authority.actor_id) ||
      authority.club_id !== admin.clubId ||
      typeof authority.reason !== 'string' ||
      authority.reason.trim().length === 0
    ) {
      throw new Error('Admin Departure Authority Was Not Confirmed');
    }
  }
}

export async function markSeatAsLeft(
  tableId: string,
  userId: string,
  seatNumber: number,
  occupancyId: string | undefined
): Promise<void> {
  await atomicCashout(userId, tableId, seatNumber, { occupancyId });
}

/**
 * Atomic cashout for the original occupancy. Returns its committed amount.
 * An unknown or stale occupancy rejects instead of claiming a zero cashout.
 */
/**
 * CHIP CONTINUITY (2026-09-04). `leaveMode` is what the database enforces the
 * stay clock on: `'voluntary'` is the player's own choice to leave (POST
 * /leave, a horse departure, a leave_pending seat at settlement) and may be
 * REFUSED while they are ahead of their buy-in with clock remaining; omitted
 * (NULL) or `'forced'` is a system exit - eviction, table close, bust, sweep -
 * which the clock never blocks. A refusal is reported through `onLocked` with
 * the remaining milliseconds and the function returns 0 with the seat exactly
 * as it was; any other failure goes to `onFailed`. Callbacks rather than a
 * richer return type so handled refusals keep the number contract. Without a
 * failure callback an unconfirmed departure rejects, so awaiting callers
 * cannot accidentally execute success cleanup.
 */
export interface CashoutOptions {
  /** Captured from the original roster/seat read, never refreshed on retry. */
  occupancyId: string | undefined;
  /** 'vpip_evicted' (Dan 2026-09-05): a nit-game eviction - a system exit
      that also bars the player from this game for the rejoin window. */
  leaveMode?: 'voluntary' | 'forced' | 'vpip_evicted';
  /** Lightning bust expiry: recheck zero stack and pending chips inside the seat lock. */
  requireUnfunded?: boolean;
  onLocked?: (stayRemainingMs: number) => void;
  onFailed?: (message: string) => void;
  /**
   * LIGHTNING (2026-09-25): the database refused because the player is in a
   * live Lightning hand (LIGHTNING_HAND_IN_PROGRESS). Nothing moved - the
   * refusing trigger rolls the whole cash-out back - and the same request
   * succeeds once that hand is over. With this callback the refusal is a
   * "not now": the callback runs and the function returns 0 with the seat
   * exactly as it was. Without it the refusal falls through to `onFailed`
   * (or a throw), which every caller already treats as "seat preserved,
   * retry" - so an unconverted caller is safe, merely louder.
   */
  onLightningHandInProgress?: () => void;
}

const LEAVE_LOCKED_RE = /LEAVE_LOCKED:(\d+)/;
const CLUB_CREDIT_DESTINATION_MISSING_RE = /CLUB_CREDIT_DESTINATION_MISSING/;

export const CASHOUT_DESTINATION_MISSING_INITIAL_BACKOFF_MS = 15_000;
export const CASHOUT_DESTINATION_MISSING_MAX_BACKOFF_MS = 300_000;

interface CashoutDestinationMissingBackoff {
  tableId: string;
  escalations: number;
  nextRetryAtMs: number;
}

const cashoutDestinationMissingBackoff = new Map<string, CashoutDestinationMissingBackoff>();

function isClubCreditDestinationMissingError(error: unknown): boolean {
  if (!error) return false;
  const message =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null && 'message' in error
        ? String((error as { message?: unknown }).message ?? '')
        : String(error);
  return CLUB_CREDIT_DESTINATION_MISSING_RE.test(message);
}

function isCashoutDestinationMissingCoolingDown(
  occupancyId: string,
  nowMs: number = Date.now()
): boolean {
  const entry = cashoutDestinationMissingBackoff.get(occupancyId);
  if (!entry) return false;
  return nowMs < entry.nextRetryAtMs;
}

function recordCashoutDestinationMissingBackoff(
  occupancyId: string,
  tableId: string,
  userId: string,
  seatNumber: number,
  error: unknown,
  nowMs: number = Date.now()
): void {
  const prev = cashoutDestinationMissingBackoff.get(occupancyId);
  const escalations = (prev?.escalations ?? 0) + 1;
  const backoffMs = Math.min(
    CASHOUT_DESTINATION_MISSING_MAX_BACKOFF_MS,
    CASHOUT_DESTINATION_MISSING_INITIAL_BACKOFF_MS * 2 ** Math.min(escalations - 1, 10)
  );
  const nextRetryAtMs = nowMs + backoffMs;
  cashoutDestinationMissingBackoff.set(occupancyId, {
    tableId,
    escalations,
    nextRetryAtMs,
  });
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? ((error as { code?: unknown }).code ?? null)
      : null;
  reportError(error, 'atomicCashout.club_credit_destination_missing', {
    userId,
    tableId,
    seatNumber,
    occupancyId,
    code,
    escalations,
    backoffMs,
    nextRetryAtMs,
  });
}

function clearCashoutDestinationMissingBackoff(occupancyId: string): void {
  cashoutDestinationMissingBackoff.delete(occupancyId);
}

function pruneAbsentDestinationMissingBackoffs(
  tableId: string,
  activePendingOccupancyIds: ReadonlySet<string>
): void {
  for (const [occupancyId, entry] of cashoutDestinationMissingBackoff) {
    if (entry.tableId === tableId && !activePendingOccupancyIds.has(occupancyId)) {
      cashoutDestinationMissingBackoff.delete(occupancyId);
    }
  }
}

export function __resetCashoutDestinationMissingBackoffForTest(): void {
  cashoutDestinationMissingBackoff.clear();
}

export async function atomicCashout(
  userId: string,
  tableId: string,
  seatNumber: number,
  opts: CashoutOptions
): Promise<number> {
  // 2026-08-27: read + credit + vacate now happen in ONE transaction, with the
  // seat row held under FOR UPDATE. See the block comment at the top of this
  // file: the old three-round-trip sequence let an add-on commit between the
  // read and the credit, and the difference was destroyed.
  //
  // The RPC verifies the captured occupancy before crediting or exiting.
  // Its durable receipt makes a lost-response retry independent of later seats.
  try {
    const occupancyId = opts.occupancyId;
    if (
      typeof occupancyId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(occupancyId) ||
      !Number.isInteger(seatNumber)
    ) {
      throw new Error('Cash-out requires the original seat occupancy');
    }
    if (opts?.onFailed && isCashoutDestinationMissingCoolingDown(occupancyId)) {
      opts.onFailed('CLUB_CREDIT_DESTINATION_MISSING backoff active');
      return 0;
    }
    const cashoutArgs = {
      p_user_id: userId,
      p_table_id: tableId,
      p_seat_number: seatNumber,
      p_occupancy_id: occupancyId,
      p_leave_mode: opts?.leaveMode ?? null,
    };
    const { data, error } = opts.requireUnfunded
      ? await supabase.rpc('fn_cashout_unfunded_seat_occupancy', cashoutArgs)
      : await supabase.rpc('fn_cashout_seat_occupancy', cashoutArgs);

    if (error) {
      const locked = LEAVE_LOCKED_RE.exec(String(error.message || ''));
      if (locked && opts?.onLocked) {
        // Refused by the stay clock. Not a failure: the player is still in
        // their chair and the caller shows them the countdown.
        opts?.onLocked?.(Number(locked[1]));
        return 0;
      }
      if (opts?.onLightningHandInProgress && isLightningHandInProgress(error)) {
        if (lightningDeferralLog.shouldLog(`${tableId}:${userId}`)) {
          console.log(
            `[atomicCashout] ${userId} at ${tableId} is in a live Lightning hand - ` +
              'departure deferred, seat untouched, retried on the next pass'
          );
        }
        opts.onLightningHandInProgress();
        return 0;
      }
      if (isClubCreditDestinationMissingError(error)) {
        recordCashoutDestinationMissingBackoff(occupancyId, tableId, userId, seatNumber, error);
      }
      throw new Error(String(error.message || 'cash-out failed'));
    }

    const receipt = confirmedCashout(data, { userId, tableId, seatNumber, occupancyId });
    clearCashoutDestinationMissingBackoff(occupancyId);
    void notifyWaitlistSeatOpen(tableId);
    pushFinancialUpdate(userId, {
      tableId,
      asset: receipt.asset,
      ledgerEntry:
        receipt.stack > 0 ? { direction: 'in', amount: receipt.stack, kind: 'cashout' } : null,
    });
    return receipt.stack;
  } catch (err: any) {
    console.warn(
      `[atomicCashout] Departure unconfirmed for ${userId} at ${tableId} - retain tracking for retry:`,
      err?.message
    );
    if (!opts?.onFailed) throw err;
    opts.onFailed(String(err?.message || 'transport failure'));
    return 0;
  }
}

/**
 * CASH-GAME SEAT OFFER. When a seat opens at a cash table the longest-waiting
 * HUMAN on that table's queue is offered it. Cash games only — tournament
 * entrants are engine-seated and never queued. Fire-and-forget; a failure here
 * must never block a table.
 *
 * ═══ THIS IS NOW ONE CALL, AND THAT IS THE POINT (2026-08-30) ═══════════════
 *
 * Everything below used to be six round trips of TypeScript: read the table,
 * expire lapsed offers, expire abandoned rows, retire rows for players already
 * seated, page the queue looking for a human, claim the head, write the
 * notification. It ran on EVERY cash-out at EVERY table.
 *
 * Cost was the smaller half. The real problem was a race the old code could
 * only SURVIVE, never avoid: between reading the queue head and claiming it,
 * a concurrent opener could pick the same row. The loser noticed (its claim
 * was scoped `.eq('status','waiting')` and updated nothing) and returned — so
 * the seat went UNOFFERED, silently, until another seat happened to turn over.
 *
 * `fn_offer_open_seat` does the whole thing in one transaction and takes the
 * queue head with `FOR UPDATE ... SKIP LOCKED`, which hands a concurrent caller
 * the NEXT person in line instead of a collision. It also notifies whoever just
 * lost an offer to the TTL, which nothing anywhere used to do.
 *
 * The TTLs live in the function signature as defaults rather than here, so the
 * rule and the code that enforces it cannot drift apart. They are:
 *   offer TTL  3 minutes  — an offer nobody acted on is dead; release the head
 *                           or one unclaimed offer jams the queue forever
 *   entry TTL  24 hours   — a place in line you walked away from is not a
 *                           person waiting for a seat (Dan 2026-08-29)
 */
export async function notifyWaitlistSeatOpen(tableId: string): Promise<void> {
  try {
    const { data, error } = await supabase.rpc('fn_offer_open_seat', {
      p_table_id: tableId,
    });

    if (error) {
      console.warn(`[Waitlist] seat offer failed for ${tableId.slice(0, 8)}: ${error.message}`);
      return;
    }

    const result = (data ?? {}) as {
      ok?: boolean;
      reason?: string;
      user_id?: string;
      table_name?: string;
      notification_id?: string;
      hold_expires_in_seconds?: number;
      offers_expired?: number;
    };

    if (result.offers_expired && result.offers_expired > 0) {
      console.log(
        `[Waitlist] reclaimed ${result.offers_expired} lapsed offer(s) at ${tableId.slice(0, 8)}`
      );
    }

    if (!result.ok) {
      // Every one of these is ordinary: the table filled again, it is a
      // tournament table, or nobody human is queued. Logged at debug volume
      // only for the reasons that are worth seeing.
      if (result.reason && result.reason !== 'nobody_waiting') {
        console.log(`[Waitlist] no offer at ${tableId.slice(0, 8)}: ${result.reason}`);
      }
      return;
    }

    if (result.user_id) {
      pushWaitlistSeatOpen(result.user_id, {
        tableId,
        tableName: result.table_name ?? null,
        holdSeconds: result.hold_expires_in_seconds ?? null,
        notificationId: result.notification_id ?? null,
      });
    }

    console.log(
      `[Waitlist] Notified ${String(result.user_id ?? '').slice(0, 8)} - seat open at ${tableId.slice(0, 8)}`
    );
  } catch (e) {
    console.warn(`[Waitlist] notify failed for table ${tableId}:`, e);
  }
}

/* Two short waits inside one hand boundary, the same budget the post-hand
   step retry uses (ServerTableEngineSettlement STEP_RETRY_BACKOFF_MS). */
const DEPARTURE_READ_RETRY_MS = [250, 1_000];
const PRE_EXECUTION_POSTGREST_CODES = new Set(['PGRST001', 'PGRST002', 'PGRST003']);

/**
 * A returned read error that the DATABASE did not give: no SQLSTATE and no
 * PostgREST answer code (a gateway 502/504 HTML page, an empty body), or
 * PostgREST's own "the statement never ran" 503 codes. Only for reads: a
 * write that met a gateway error may have committed, and is never asked
 * again on this basis.
 */
export function isGatewayReadFailure(error: { code?: unknown } | null | undefined): boolean {
  if (!error) return false;
  const code = error.code;
  if (code === null || code === undefined || code === '') return true;
  return typeof code === 'string' && PRE_EXECUTION_POSTGREST_CODES.has(code);
}

/**
 * Process leave-pending players after hand completion
 */
export async function processLeavePending(
  tableId: string,
  clubId: string,
  /**
   * CHIP CONTINUITY (2026-09-04): a leave_pending seat is the player's OWN
   * request, so it goes through the door the stay clock guards. When the
   * database refuses it (they won the hand they asked to leave during, and
   * are now ahead with clock remaining) the seat and durable pending request
   * remain. The caller can show the countdown; losing that in-memory display
   * must not lose an accepted departure after an engine restart.
   */
  onLocked?: (userId: string, stayRemainingMs: number, occupancyId: string) => void,
  /**
   * A SEAT THAT LEFT IS REPORTED THE MOMENT IT LEAVES (2026-09-11).
   *
   * The RETURN VALUE is the only record the caller has of who left, and the
   * engine tears down a leaver's disconnect FSM, time bank, straddle,
   * pre-action, stay clock and continuity entry from exactly that list. The
   * next sweep cannot repeat the news, because a seat that left is no longer
   * `leave_pending = true` - so anything that loses the return value loses the
   * teardown permanently, which is the ghost state Round 57 and Round 64 exist
   * to prevent.
   *
   * Two live ways to lose it, both at the caller and neither inside this loop:
   * the sibling seat-move read rejecting AFTER this sweep resolved (settlement
   * owns both rejections and rethrows - TheMoveIsNeverMidHand), and lifecycle
   * authority lost between the read and the teardown.
   *
   * This reports each departure the moment its own transaction commits, so the
   * news is already out before anything downstream can drop it. It carries no
   * money and makes no decision.
   *
   * Not, today, a partial-loop rescue: `atomicCashout` is given `onFailed`
   * here, so it swallows its own failure per seat and this loop continues. If
   * that ever changes, this callback already covers it.
   */
  onDeparted?: (userId: string, occupancyId: string) => void,
  diagnostic?: LeavePendingOperation,
  /**
   * LIGHTNING (2026-09-26): told of each seat deferred because its player is
   * in a live Lightning hand, so the caller can retry THOSE seats on its next
   * pass without re-sweeping seats the stay clock is holding.
   */
  onLightningDeferred?: (userId: string, occupancyId: string) => void,
  /**
   * A SEAT STAYS UNTIL ITS POT HAS BEEN PUSHED (2026-11-15). Settlement runs
   * while the hand is still being presented; a seat this answers true for is
   * left exactly as it is (still leave_pending, nothing paid, not reported
   * departed) and is cashed out by the next-hand sweep once the pot has
   * landed. Absent everywhere except settlement.
   */
  holdSeat?: (userId: string, occupancyId: string) => boolean
): Promise<Array<{ userId: string; occupancyId: string }>> {
  /* Deliberately does NOT select `stack`. This query only ENUMERATES which
     seats asked to leave; the amount comes from the locked read inside
     atomic_seat_cashout_locked. `stack` was selected here and never used, which
     is precisely the shape that invites someone to "save a round-trip" by
     passing it along - and an unlocked stack read handed to a credit is the
     2026-08-27 race. Do not add it back. */
  diagnostic?.phase('table_seats_query');
  /* A GATEWAY BLIP IS NOT THE DATABASE ANSWERING (2026-10-15).
     This enumeration is a plain GET, which PostgREST runs read-only, so asking
     again can never replay a write. A Cloudflare 502 page (2026-10-14 14:27
     and 2026-10-15 05:48 UTC, postHandTasks.leave_pending_failed) reached here
     as a RETURNED error with no SQLSTATE, so the step's retry budget read it
     as a decision (`non_transient`) and the boundary deferred every pending
     departure. A returned error that carries no database code, or PostgREST's
     own pre-execution 503 codes, is asked again inside this boundary; an
     error the database itself raised (a SQLSTATE, a PGRST answer) is still
     final and throws exactly as before. Thrown transport errors keep their
     existing step-level retry. */
  let pendingSeats: Array<{ user_id: string; seat_number: number; occupancy_id: string }> | null =
    null;
  let pendingReadError: { message?: string; code?: unknown } | null = null;
  for (let attempt = 0; ; attempt++) {
    ({ data: pendingSeats, error: pendingReadError } = await supabase
      .from('table_seats')
      .select('user_id, seat_number, occupancy_id')
      .eq('table_id', tableId)
      .eq('leave_pending', true)
      .is('left_at', null));
    if (
      !pendingReadError ||
      attempt >= DEPARTURE_READ_RETRY_MS.length ||
      !isGatewayReadFailure(pendingReadError)
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, DEPARTURE_READ_RETRY_MS[attempt]));
  }

  if (pendingReadError) {
    diagnostic?.fail(pendingReadError, 'returned_error');
    throw new Error(pendingReadError.message || 'Pending Departure Read Failed');
  }
  diagnostic?.phase('departure_processing');
  const activePendingOccupancies = new Set((pendingSeats ?? []).map((s) => s.occupancy_id));
  pruneAbsentDestinationMissingBackoffs(tableId, activePendingOccupancies);
  if (!pendingSeats || pendingSeats.length === 0) return [];

  const cashedOut: Array<{ userId: string; occupancyId: string }> = [];
  for (const seat of pendingSeats) {
    if (holdSeat?.(seat.user_id, seat.occupancy_id)) continue;
    if (isCashoutDestinationMissingCoolingDown(seat.occupancy_id)) continue;
    const out: { lockedMs: number | null; failed: boolean; lightning: boolean } = {
      lockedMs: null,
      failed: false,
      lightning: false,
    };
    await atomicCashout(seat.user_id, tableId, seat.seat_number, {
      occupancyId: seat.occupancy_id,
      // The database applies durable forced authority for this exact occupancy.
      leaveMode: 'voluntary',
      onLocked: (ms) => {
        out.lockedMs = ms;
      },
      onFailed: () => {
        out.failed = true;
      },
      onLightningHandInProgress: () => {
        out.lightning = true;
      },
    });
    // LIGHTNING (2026-09-25): the player is in a live Lightning hand. Not a
    // failure and not a refusal of the leave: `leave_pending` stays set, the
    // seat is untouched, and the next pass asks again. Never reported as
    // departed, so no teardown runs for a player who is still seated.
    if (out.lightning) {
      onLightningDeferred?.(seat.user_id, seat.occupancy_id);
      continue;
    }
    if (out.lockedMs !== null) {
      // Refusal does not cancel the accepted departure. Keep the durable
      // pending flag so a new engine process reads the same occupancy after
      // restart; the in-memory countdown callback is presentation only.
      diagnostic?.phase('departure_locked_callback');
      onLocked?.(seat.user_id, out.lockedMs, seat.occupancy_id);
      diagnostic?.phase('departure_processing');
      continue;
    }
    // Any other failure: the seat is untouched (one transaction) and the next
    // sweep retries it. Only a seat that actually left is reported as gone.
    if (out.failed) continue;
    cashedOut.push({ userId: seat.user_id, occupancyId: seat.occupancy_id });
    // Reported here, not at the return, so a later seat's failure cannot take
    // this departure down with it (see onDeparted above).
    diagnostic?.phase('departure_departed_callback');
    onDeparted?.(seat.user_id, seat.occupancy_id);
    diagnostic?.phase('departure_processing');
  }

  // Each confirmed atomicCashout already updates the player count in its
  // transaction and offers the seat. A second unlocked recount can overwrite
  // a concurrent join's count and must not be issued here.

  // Round 57: callers use this list to unregister disconnect tracking for
  // players who cashed out. Without this, DisconnectEngine.playerStates leaks.
  return cashedOut;
}
