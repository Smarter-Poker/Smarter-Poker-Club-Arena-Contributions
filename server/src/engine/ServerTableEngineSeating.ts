import { readCashAddonReceipt, readDiamondAddonReceipt } from './cashAddonReceipt.js';
import { horseCashGameAllowed } from '../services/HorseCashSchedule.js';
import { recordHorsePlo5Departure } from '../services/HorsePlo5DepartureEvidence.js';
import { requestLightningTopUp, type LightningTopUpReceipt } from '../lightning/LightningTopUp.js';
import { readCommittedSeatStacks } from './committedSeatStackRead.js';
import { loadSeatedPlayers } from '../services/supabase.js';
import { requestSeatDeparture, type AdminDepartureAuthority } from '../services/supabase/seats.js';
/**
 * ServerTableEngine, layer 2/8 — buy-ins, cash-outs, sit-out/leave, admin locks, BB entry.
 *
 * Split out of the 5,623-line `src/engine/ServerTableEngine.ts` monolith on
 * 2026-08-08 (every deploy tool in this pipeline caps a single file at ~50 KB).
 * Behavior is preserved line-for-line: the only edits are module boundaries,
 * `private` widened to `protected` across the split, and `abstract`
 * declarations for the hooks each layer calls on the layer below.
 */

import { supabase, atomicCashout, atomicCashoutVoluntary } from '../services/supabase.js';
import type { SeatedPlayer } from '../types.js';
import { reportError } from '../services/errorReporter.js';
import { pushFinancialUpdate } from '../services/financialPush.js';
import { randomUUID } from 'node:crypto';
import { v5 as uuidv5 } from 'uuid';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';
import { handsLeftLabel, leaveLabel } from './ChipContinuity.js';
import { setCashSessionBlindOff } from '../services/supabase/cashSessions.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { INSTANCE_ID } from '../services/tableLease.js';
import {
  isLightningHandInProgress,
  LIGHTNING_ADD_ON_REFUSED_MESSAGE,
} from '../lightning/rpcErrors.js';
import { RateLimitedLog } from '../lightning/RateLimitedLog.js';
import { lightningPlayerLiveHand } from '../services/supabase/lightningAnchor.js';

/** "Add-ons wait behind a Lightning hand" is said once a minute per table. */
const lightningAddOnWaitLog = new RateLimitedLog(60_000);

type ExactPendingAddOnReceipt = {
  ok?: boolean;
  reason?: string;
  table_id?: string;
  lease_generation?: string;
  resolved?: number;
  rows?: Array<{
    id?: string;
    user_id?: string;
    kind?: string;
    applied?: number | string;
    refunded?: number | string;
  }>;
};

type AddChipsResult = {
  success: boolean;
  error?: string;
  queued?: boolean;
  applied?: number;
  replayed?: boolean;
  charged?: boolean;
  requested?: number;
  request_id?: string;
  code?: string;
};

export abstract class ServerTableEngineSeating extends ServerTableEngineBase {
  /** A committed leave belongs to this controller, never to a later hand. */
  protected readonly leaveFoldControllers = new WeakMap<object, Set<string>>();
  protected fenceLeaveInput(userId: string): () => void {
    const controller = this.handController;
    const player = controller?.getState().players.find((p) => p.user_id === userId);
    if (!controller || !player || player.is_folded || player.is_all_in) return () => {};
    let users = this.leaveFoldControllers.get(controller);
    if (!users) {
      users = new Set<string>();
      this.leaveFoldControllers.set(controller, users);
    }
    const existed = users.has(userId);
    users.add(userId);
    return () => {
      if (!existed) users.delete(userId);
    };
  }
  protected hasCommittedLeaveFold(userId: string): boolean {
    return (
      !!this.handController &&
      this.leaveFoldControllers.get(this.handController)?.has(userId) === true
    );
  }

  private readonly addChipsInFlight = new Map<
    string,
    { amount: number; operation: Promise<AddChipsResult> }
  >();
  private readonly addChipsUserTail = new Map<string, Promise<AddChipsResult>>();
  protected readCashAddonReceipt = readCashAddonReceipt;
  protected readDiamondAddonReceipt = readDiamondAddonReceipt;

  public async addChips(userId: string, amount: number, opId?: string): Promise<AddChipsResult> {
    if (isMaintenanceFrozen())
      return { success: false, error: 'Scheduled maintenance is in progress' };
    if (!this.seatedPlayers.find((p) => p.user_id === userId))
      return { success: false, error: 'Player not seated' };
    if (!Number.isFinite(amount) || amount <= 0) return { success: false, error: 'Invalid amount' };
    const operationId = opId || randomUUID();
    const key = `${userId}:${operationId}`;
    const existing = this.addChipsInFlight.get(key);
    if (existing) {
      if (existing.amount !== amount)
        return {
          success: false,
          error: 'Top-Up Operation Was Reused With A Different Amount.',
          code: 'OPERATION_CONFLICT',
        };
      return existing.operation;
    }
    const previous = this.addChipsUserTail.get(userId);
    const operation = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(() =>
      this.addChipsOnce(userId, amount, operationId)
    );
    this.addChipsInFlight.set(key, { amount, operation });
    this.addChipsUserTail.set(userId, operation);
    try {
      return await operation;
    } finally {
      if (this.addChipsInFlight.get(key)?.operation === operation)
        this.addChipsInFlight.delete(key);
      if (this.addChipsUserTail.get(userId) === operation) this.addChipsUserTail.delete(userId);
    }
  }

  /**
   * AUDIT FIX 2026-07-19: `POST /addchips` previously credited the stack with
   * NO wallet debit and no buy-in cap — a seated player could mint chips. Now
   * the amount is capped to the table max buy-in BEFORE any money moves, and
   * the player's PLAYER wallet is debited atomically via `atomic_table_addon`;
   * the stack is only credited if that debit succeeds.
   *
   *  - Between hands: the RPC also bumps table_seats.stack (apply_to_seat=true)
   *    and we credit the in-memory stack immediately.
   *  - Mid-hand: the RPC debits the wallet only (the engine owns the live stack
   *    and persists it in postHandTasks) AND writes a durable row into
   *    `table_pending_addons` in the same transaction. The in-memory
   *    `pendingAddOns` map is now only a cache for the buy-in cap arithmetic
   *    below; the ledger row is the source of truth for delivery.
   *
   * A2 FIX (2026-08-08): before the ledger existed, mid-hand chips lived ONLY
   * in that in-memory map. A crash between the wallet debit and the end of the
   * hand meant the player was charged and the chips were never delivered and
   * never refunded — money simply gone, with nothing on disk to reconcile
   * against. The row now lands atomically with the debit, so the two can never
   * be separated by a crash.
   */
  private async addChipsOnce(
    userId: string,
    amount: number,
    /**
     * Cashier audit 2026-08-27 (P0-1): a CALLER-HELD attempt id. The stable
     * key below only ever de-duplicated the two attempts of one invocation —
     * a second HTTP request minted a fresh randomUUID and a fresh debit, so
     * the exact window the key exists for (commit, then lost response, then
     * the player retries) still double-charged. When the client supplies its
     * per-attempt opId, the key is stable across HTTP retries too; callers
     * without one (the horse rotator) keep the per-invocation key.
     */
    opId?: string
  ): Promise<AddChipsResult> {
    const weeklyMutation = this.weeklyHandPause.enterMutation();
    if (!weeklyMutation) return { success: false, error: 'Weekly Accounting Pause' };
    try {
      if (isMaintenanceFrozen()) {
        return { success: false, error: 'Scheduled maintenance is in progress' };
      }
      if (!this.lifecycleCanMutate())
        return {
          success: false,
          error: 'The Table State Changed. Check Your Stack Before Trying Again.',
          code: 'TRANSPORT',
        };
      const player = this.seatedPlayers.find((p) => p.user_id === userId);
      if (!player) return { success: false, error: 'Player not seated' };
      if (!(amount > 0)) return { success: false, error: 'Invalid amount' };

      // The anchor's physical controller is idle while a Lightning host owns
      // its chips. The database records an uncharged original intent and owns
      // its final hand boundary; no ordinary pending-addon ledger is involved.
      if (
        this.clusterLightningEnabled === true &&
        !this.isTournamentTable() &&
        this.tableInfo?.arena?.asset !== 'diamonds'
      ) {
        try {
          const receipt = await requestLightningTopUp(
            this.tableId,
            userId,
            opId || randomUUID(),
            amount
          );
          // The durable write has returned. Release its permit before the
          // reflection checkpoint, which may wait for this accounting hold.
          weeklyMutation();
          if ('status' in receipt) await this.reflectLightningTopUp(receipt);
          return receipt;
        } catch (error) {
          reportError(error, 'LightningTopUp.request_unknown');
          return {
            success: false,
            error: 'Unable To Verify This Top Up. Check Your Stack Before Trying Again.',
            code: 'TRANSPORT',
          };
        }
      }

      const maxBuyIn = this.getMaxBuyIn();
      const midHand = !!this.handController;

      // A Diamond CASH seat tops up through custody. A Diamond TOURNAMENT seat
      // has no top-up (seatCanAddFunds says so, the custody door refuses a
      // tournament table, and a tournament rebuy is the manager's own door), so
      // it takes the chip tournament path below and is refused there exactly as
      // a chip tournament seat is: a tournament table has no buy-in headroom.
      if (this.tableInfo?.arena?.asset === 'diamonds' && !this.isTournamentTable()) {
        /* A HAND IS NOT OVER UNTIL IT HAS SETTLED (Diamond Phase 11 line 5).
         The controller is cleared when a hand ends, but its settlement runs
         on after it (postHandTasks is not awaited; the dealing loop waits for
         it before the next deal). A direct top-up in that window raced the
         settlement of the same seat: measured on an isolated cluster with the
         live doors, the top-up door deadlocked against the hand settler, and a
         top-up that won the race left the settler an opening stack that no
         longer matched the seat, which it refuses. Until the settlement lands
         the top-up is an intent, exactly as mid hand, and it is applied after
         the settlement and before the next deal. */
        if (midHand || this.hasSettlementInFlight()) {
          return await this.addDiamonds(userId, amount, maxBuyIn, true, player, opId);
        }
        /* A DIAMOND SEAT CREDIT WAITS FOR THE HAND BEING PREPARED (2026-10-08).
         The chip lane below has taken the seat boundary since 2026-09-28; this
         branch returned above it and never did. dealHand() snapshots every
         stack under that boundary and only then sets `handController`, so a
         direct top-up that read "between hands" while the next hand was being
         prepared raised table_seats.stack under a roster that still held the
         old stack. fn_poker_diamond_settle_cash_hand then found the seat
         disagreeing with the hand's stack_before and refused the whole hand
         with diamond_hand_stale_seat. Production 2026-10-07: three Diamond
         cash hands (04:35, 08:44, 15:24 UTC), each with exactly one horse
         top-up committed 2-4 s after the previous hand's receipt, and each
         table stopped dealing. The decision is taken only once the boundary
         is owned: either it lands before the roster is snapshotted (and the
         dealt stack includes it), or the hand has started and it is an
         intent. */
        let releaseSeatBoundary: () => void;
        try {
          releaseSeatBoundary = await this.acquireSeatBoundary();
        } catch {
          return { success: false, error: 'Diamond Top Up Failed' };
        }
        try {
          const seated = this.seatedPlayers.find((p) => p.user_id === userId);
          if (!seated) return { success: false, error: 'Player not seated' };
          return await this.addDiamonds(
            userId,
            amount,
            this.getMaxBuyIn(),
            !!this.handController || this.hasSettlementInFlight(),
            seated,
            opId
          );
        } finally {
          releaseSeatBoundary();
        }
      }

      /* A SEAT CREDIT WAITS FOR THE HAND BEING PREPARED (2026-09-28).

       `midHand` above is read before any await, but dealHand() snapshots the
       roster's stacks under the seat boundary and only then sets
       `handController`, after the original cash manifest has been captured.
       An add-on that read "between hands" while a hand was being prepared
       applied its chips to table_seats.stack while the prepared roster still
       held the old stack, so fn_cash_capture_hand_manifest found the seat row
       disagreeing with the dealt stack and recorded
       original_seat_or_starting_stack_unproven. Production, book 2026-09-21:
       85 accepted Midway hands, each with exactly one direct add-on committed
       0.006-6.7s before the manifest, blocked the union's weekly close.

       The fix is ordering, not tolerance. A seat credit takes the same FIFO
       seat boundary that hand preparation and departures hold, and decides
       seat-versus-queue only once it owns it: either it lands before the
       roster is snapshotted (and the dealt stack includes it), or the hand has
       started and it is queued in table_pending_addons for settlement. A
       mid-hand request never touches the seat and does not wait. */
      if (!midHand) {
        let releaseSeatBoundary: () => void;
        try {
          releaseSeatBoundary = await this.acquireSeatBoundary();
        } catch {
          return { success: false, error: 'Add-on failed' };
        }
        try {
          return await this.addChipsDecided(userId, amount, opId);
        } finally {
          releaseSeatBoundary();
        }
      }
      return await this.addChipsDecided(userId, amount, opId);
    } finally {
      weeklyMutation();
    }
  }

  private lightningTopUpRefresh = new Map<string, symbol>();

  /** Historical receipts trigger a current custody read, never a stack write from history. */
  public async reflectLightningTopUp(receipt: LightningTopUpReceipt): Promise<void> {
    if (
      receipt.table_id !== this.tableId ||
      !this.lifecycleCanMutate() ||
      receipt.status !== 'applied'
    )
      return;
    const player = this.seatedPlayers.find(
      (p) => p.user_id === receipt.user_id && p.occupancy_id === receipt.occupancy_id
    );
    if (!player) return;
    const key = `${receipt.user_id}/${receipt.occupancy_id}`;
    const present = new Set(this.seatedPlayers.map((p) => `${p.user_id}/${p.occupancy_id}`));
    for (const prior of this.lightningTopUpRefresh.keys())
      if (!present.has(prior)) this.lightningTopUpRefresh.delete(prior);
    const generation = Symbol();
    this.lightningTopUpRefresh.set(key, generation);
    const stackAtIssue = player.stack;
    const { data, error } = await supabase
      .from('table_seats')
      .select('stack,occupancy_id')
      .eq('table_id', this.tableId)
      .eq('user_id', receipt.user_id)
      .eq('occupancy_id', receipt.occupancy_id)
      .is('left_at', null)
      .maybeSingle();
    if (!(await this.weeklyHandPause.checkpoint())) return;
    if (error) {
      reportError(error, 'LightningTopUp.current_stack_read');
      return;
    }
    if (
      !this.lifecycleCanMutate() ||
      this.lightningTopUpRefresh.get(key) !== generation ||
      !this.seatedPlayers.includes(player) ||
      player.occupancy_id !== receipt.occupancy_id ||
      player.stack !== stackAtIssue ||
      data?.occupancy_id !== receipt.occupancy_id
    )
      return;
    const stack = Number(data.stack);
    if (!Number.isFinite(stack) || stack < 0) return;
    player.stack = stack;
    this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
  }

  /** The chip add-on once the seat-versus-queue decision can no longer race hand preparation. */
  private async addChipsDecided(
    userId: string,
    amount: number,
    opId?: string
  ): Promise<AddChipsResult> {
    if (isMaintenanceFrozen()) {
      return { success: false, error: 'Scheduled maintenance is in progress' };
    }
    const player = this.seatedPlayers.find((p) => p.user_id === userId);
    if (!player) return { success: false, error: 'Player not seated' };
    const maxBuyIn = this.getMaxBuyIn();
    // HAND_COMPLETE clears the controller before the original hand commit.
    // Queue until that commit finishes, as the Diamond owner already does:
    // a direct credit here never played and must not join this hand's loss
    // or promo funding basis. The original pending owner applies it later.
    const midHand = !!this.handController || this.hasSettlementInFlight();
    const addOnKey = `addon:${this.tableId}:${userId}:${opId || randomUUID()}`;
    const recover = async (replayed: boolean): Promise<AddChipsResult | null> => {
      const receipt = await this.readCashAddonReceipt(this.tableId, userId, addOnKey);
      if (isMaintenanceFrozen() && !replayed) {
        if (!midHand) this.killForRestart('addon_direct_frozen_after_commit');
        else this.requestPendingAddOnSweep();
      }
      if (!this.lifecycleCanMutate() || isMaintenanceFrozen())
        return {
          success: false,
          error: 'The Table State Changed. Check Your Stack Before Trying Again.',
          code: 'TRANSPORT',
        };
      if (!receipt) return null;
      // A direct operation owns the seat boundary here. A live hand owns its
      // own stack, so a historical replay must never replace it with disk's opening stack.
      if (
        receipt.appliedToSeat &&
        !midHand &&
        !this.handController &&
        !this.hasSettlementInFlight()
      )
        player.stack = receipt.stack;
      this.pendingAddOns.set(userId, receipt.pending);
      if (receipt.pending > 0) this.requestPendingAddOnSweep();
      this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      return { success: true, applied: receipt.amount, queued: receipt.queued, replayed };
    };
    try {
      const existing = await recover(true);
      if (existing) return existing;
    } catch (error) {
      reportError(error, `ServerTableEngine.${this.tableId}.addon_receipt_read_failed`);
      return {
        success: false,
        error: 'Unable To Verify This Top Up. Check Your Stack Before Trying Again.',
        code: 'TRANSPORT',
      };
    }

    // Effective current chips for the cap: include already-queued (already-
    // debited) pending add-ons so we never exceed the ceiling.
    //
    // IN BOTH BRANCHES (Dan 2026-09-04, the add-on that must "auto adjust").
    // This used to add `pending` only while `midHand`, on the theory that a
    // pending row cannot exist between hands. It can: settlement fires with
    // `void this.handleHandEvent(...)` and `handController` is nulled at
    // once, so between that instant and settlement step 8e (which resolves
    // the ledger) the table is "between hands" with the mid-hand row still
    // unresolved. The client's auto top-up fires in exactly that window (its
    // gate is the early hand_complete broadcast), so it took this branch,
    // ignored the queued 49.95, applied straight to the seat, and the sweep
    // then found no headroom for the row that was queued FIRST and refunded
    // it - the wrong add-on adjusted, and the player told nothing. Counting
    // the queued chips here means the second request is sized to the real
    // remaining room from the start.
    const pending = this.pendingAddOns.get(userId) || 0;
    const effectiveStack = player.stack + pending;
    const headroom = maxBuyIn === null ? amount : Math.max(0, maxBuyIn - effectiveStack);
    /* TO THE CENT (2026-09-08 sweep). `maxBuyIn - stack` is a float
       subtraction (50 - 33.33 = 16.670000000000002), and this number was
       sent to atomic_table_addon verbatim, which stores it verbatim in
       table_pending_addons.amount - 49 such rows on production, ~2 a day.
       resolve_pending_addon returns ROUND(applied, 2) and ROUND(amount -
       applied, 2), and the post-commit obligation check (20260908175113)
       refuses a receipt where applied + refunded <> amount. An unrounded
       amount therefore fails that check DETERMINISTICALLY, the obligation
       transaction rolls back, settlement retries until the lease dies, and
       the table never deals again. A chip is two decimal places, everywhere
       it is stored (#3358); this is the one place a mid-hand add-on became
       one that was not. */
    const applied = Math.round(Math.min(amount, headroom) * 100) / 100;
    if (applied <= 0) {
      return { success: false, error: 'Already at the maximum buy-in for this table' };
    }

    /**
     * FIX 2026-08-20 [P1]: retry the debit under a STABLE idempotency key.
     *
     * The between-hands branch applies the chips to table_seats inside the RPC,
     * and the engine only mirrors that into `player.stack` on success. So a
     * transaction that COMMITTED but whose response never arrived left the
     * player charged, the seat credited, and the engine unaware — and the old
     * absolute hand writer erased the chips while the wallet stayed debited.
     * The mid-hand branch has been
     * covered by the table_pending_addons ledger since the A2 fix; this branch
     * had nothing.
     *
     * One key, generated once, used for every attempt: if the first attempt
     * actually committed, the second is a DB-side no-op that returns the
     * current balance, so we learn the chips landed instead of dropping them.
     */
    let lastError: { message?: string } | null = null;
    let debited = false;
    // A between-hands top-up writes table_seats.stack; settlement's committed
    // stack read beside the envelope must not miss it (directSeatCreditsInFlight).
    const seatCredit = !midHand;
    if (seatCredit) {
      this.directSeatCreditsInFlight = (this.directSeatCreditsInFlight ?? 0) + 1;
      this.directSeatCreditEpoch = (this.directSeatCreditEpoch ?? 0) + 1;
    }
    try {
      for (let attempt = 1; attempt <= 2 && !debited; attempt++) {
        if (isMaintenanceFrozen()) break;
        let error: { message?: string } | null;
        try {
          const result = await supabase.rpc('atomic_table_addon', {
            p_user_id: userId,
            p_table_id: this.tableId,
            p_amount: applied,
            p_apply_to_seat: !midHand,
            p_idempotency_key: addOnKey,
          });
          error = result.error;
        } catch (thrown) {
          error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
        }
        if (!error) {
          debited = true;
          break;
        }
        lastError = error;
        /* LIGHTNING (2026-09-25): the player's chips are in a live Lightning
         hand, and the database refuses any stack change until it is over.
         The refusal rolled the debit back with the seat write, so nothing
         was taken; it is a "not now", told to the player as one - not an
         error report, and not asked twice. */
        if (isLightningHandInProgress(error)) {
          return { success: false, error: LIGHTNING_ADD_ON_REFUSED_MESSAGE };
        }
        // "Insufficient balance" is a verdict, not a transport failure — retrying
        // it just asks the same question twice.
        if (/insufficient/i.test(String(error.message || ''))) break;
        if (attempt === 1) await new Promise((r) => setTimeout(r, 250));
      }
      if (!debited) {
        // A lost acknowledgement is recovered from the original durable operation,
        // while this direct call still owns the hand-preparation boundary.
        try {
          const committed = await recover(false);
          if (committed) return committed;
        } catch (error) {
          reportError(error, `ServerTableEngine.${this.tableId}.addon_outcome_unknown`);
          if (!midHand) this.killForRestart('addon_direct_outcome_unknown');
          else this.requestPendingAddOnSweep();
          return {
            success: false,
            error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
            code: 'TRANSPORT',
          };
        }
        const msg = String(lastError?.message || '');
        if (!/insufficient/i.test(msg)) {
          if (!midHand) this.killForRestart('addon_direct_outcome_unknown');
          else this.requestPendingAddOnSweep();
          return {
            success: false,
            error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
            code: 'TRANSPORT',
          };
        }
        const clean = /insufficient/i.test(msg) ? 'Insufficient wallet balance' : 'Add-on failed';
        reportError(lastError, `ServerTableEngine.${this.tableId}.addChips_debit_failed`, {
          userId,
          amount: applied,
          idempotencyKey: addOnKey,
        });
        return { success: false, error: clean };
      }

      if (isMaintenanceFrozen()) {
        if (!midHand) this.killForRestart('addon_direct_frozen_after_commit');
        else this.requestPendingAddOnSweep();
        return {
          success: false,
          error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
          code: 'TRANSPORT',
        };
      }
      if (!this.lifecycleCanMutate())
        return {
          success: false,
          error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
          code: 'TRANSPORT',
        };
      if (midHand) {
        // AUDIT M5: `pending` was captured before the `await atomic_table_addon`
        // above. On the single-threaded event loop another addChips for this same
        // user can interleave at that await and update pendingAddOns in between;
        // accumulating onto the stale snapshot would drop the concurrent add-on
        // from the buy-in-cap arithmetic (the durable table_pending_addons ledger
        // is unaffected and still delivers every debited chip — this map is only
        // the cap cache). Re-read the live value and accumulate onto that.
        const livePending = this.pendingAddOns.get(userId) || 0;
        this.pendingAddOns.set(userId, Math.round((livePending + applied) * 100) / 100);
        // A2: a durable ledger row now exists (written by the RPC in the same
        // transaction as the debit). Make sure the next sweep looks for it.
        this.requestPendingAddOnSweep();
        console.log(
          `[ServerTableEngine:${this.tableId}] Add-on debited + queued for ${userId}: +${applied} (pending ${livePending + applied}) - hand in progress`
        );
        this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
        return { success: true, queued: true, applied };
      }

      // Between hands — wallet debited AND table_seats bumped by the RPC.
      // Snap to cents (#3358): the queued branch above already rounds its
      // accumulation, and the resume path at the bottom of the file rounds the
      // same sum; this was the one add-on branch that did not, so a repeated
      // top-up drifted the in-memory stack away from the row the RPC wrote.
      player.stack = Math.round((player.stack + applied) * 100) / 100;
      // CHIP CONTINUITY (I3): the database raised the baseline with the chips;
      // refresh the mirror so the countdown and the leave lock agree with it.
      void this.chipContinuity
        .evaluate([
          { user_id: userId, stack: player.stack, active: this.isContinuityActive(userId) },
        ])
        .then(() => this.broadcastCurrentState())
        .catch((err) =>
          reportError(err, `ServerTableEngine.${this.tableId}.continuity_addon_failed`)
        );
      this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      return { success: true, applied };
    } finally {
      if (seatCredit)
        this.directSeatCreditsInFlight = Math.max(0, (this.directSeatCreditsInFlight ?? 1) - 1);
    }
  }

  /**
   * A Diamond seat tops up from the custody row it sat with.
   *
   * There is no chip wallet on this side of the arena and no pending add-on
   * ledger. A Diamond seat's stack and its custody balance are held equal by a
   * deferred constraint, so the two only ever move together, inside
   * `fn_poker_diamond_top_up`. That makes this a BETWEEN-HANDS operation: mid
   * hand the engine owns the live stack and the row on disk is the hand's
   * opening stack, which the accepted-hand settler checks before it pays
   * anyone. Raising that row under a dealt hand would stop the hand, so the
   * door refuses instead, and refuses again on its own side if the stack it was
   * handed is not the stack it finds.
   *
   * Whole units only. The request id is derived from the caller's attempt id,
   * so a lost response retries the same reservation rather than buying a second
   * one.
   */
  protected async addDiamonds(
    userId: string,
    amount: number,
    maxBuyIn: number | null,
    midHand: boolean,
    player: SeatedPlayer,
    opId?: string
  ): Promise<AddChipsResult> {
    const requestId = uuidv5(
      `diamond-top-up:${this.tableId}:${userId}:${opId || randomUUID()}`,
      uuidv5.URL
    );
    const recover = async (replayed: boolean): Promise<AddChipsResult | null> => {
      const receipt = await this.readDiamondAddonReceipt(this.tableId, userId, requestId);
      if (isMaintenanceFrozen() && !replayed && !midHand)
        this.killForRestart('diamond_direct_frozen_after_commit');
      if (!this.lifecycleCanMutate() || isMaintenanceFrozen())
        return {
          success: false,
          error: 'The Table State Changed. Check Your Stack Before Trying Again.',
          code: 'TRANSPORT',
        };
      if (!receipt) return null;
      if (!midHand && !this.handController && !this.hasSettlementInFlight())
        player.stack = receipt.stack;
      this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      return { success: true, applied: receipt.amount, replayed };
    };
    try {
      const existing = await recover(true);
      if (existing) return existing;
    } catch (error) {
      reportError(error, `ServerTableEngine.${this.tableId}.diamond_top_up_receipt_read_failed`);
      return {
        success: false,
        error: 'Unable To Verify This Top Up. Check Your Stack Before Trying Again.',
        code: 'TRANSPORT',
      };
    }
    if (midHand) {
      /* AN INTENT, NOT A DEBIT (2026-09-12). See `diamondTopUpIntents` on the
         base for why this arena cannot take the money now and land it later:
         the deferred seat-keeps-custody trigger requires a Diamond seat's
         stack to EQUAL its custody balance at every commit, so the chip lane's
         two steps have no ordering this arena permits. Nothing moves here. The
         whole top-up happens between hands, in the one transaction that is
         allowed, through the door that is already certified. */
      const requested = Math.floor(amount);
      if (!(requested >= 1)) {
        return { success: false, error: 'Diamond Top Ups Are Whole Diamonds' };
      }
      const stack = Number(player.stack || 0);
      if (!Number.isSafeInteger(stack) || stack < 0) {
        return { success: false, error: 'Diamond Top Ups Require A Whole Stack' };
      }
      /* The headroom is measured against the stack AND everything already
         intended for this seat, so three taps during one hand cannot promise
         more than the table can hold. It is measured again at landing, because
         the pot moves the stack in between. */
      const existingIntent = this.diamondTopUpIntents.get(requestId);
      if (existingIntent)
        return { success: true, queued: true, applied: existingIntent.amount, replayed: true };
      const intended = [...this.diamondTopUpIntents.values()]
        .filter((intent) => intent.userId === userId)
        .reduce((sum, intent) => sum + intent.amount, 0);
      const headroom =
        maxBuyIn === null ? amount : Math.max(0, Math.floor(maxBuyIn) - stack - intended);
      const applied = Math.min(requested, headroom);
      if (applied < 1) {
        return { success: false, error: 'Already at the maximum buy-in for this table' };
      }
      /* Keyed by request id: the same tap retried overwrites itself, two
         genuine taps both count, and the SQL door de-duplicates a replay of
         the landing on the same id. */
      this.diamondTopUpIntents.set(requestId, { userId, amount: applied });
      this.pendingAddOnSweepNeeded = true;
      return { success: true, queued: true, applied };
    }
    const stack = Number(player.stack || 0);
    if (!Number.isSafeInteger(stack) || stack < 0) {
      return { success: false, error: 'Diamond Top Ups Require A Whole Stack' };
    }
    const headroom = maxBuyIn === null ? amount : Math.max(0, Math.floor(maxBuyIn) - stack);
    const applied = Math.min(Math.floor(amount), headroom);
    if (applied < 1) {
      return { success: false, error: 'Already at the maximum buy-in for this table' };
    }
    let lastError: { message?: string } | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (isMaintenanceFrozen()) break;
      let result: { data: unknown; error: { message?: string } | null };
      try {
        const response = await supabase.rpc('fn_poker_diamond_top_up', {
          p_user_id: userId,
          p_table_id: this.tableId,
          p_amount: applied,
          p_expected_stack: stack,
          p_request_id: requestId,
        });
        result = { data: response.data, error: response.error };
      } catch (thrown) {
        result = {
          data: null,
          error: { message: thrown instanceof Error ? thrown.message : String(thrown) },
        };
      }
      const { data, error } = result;
      if (!error) {
        if (isMaintenanceFrozen()) {
          this.killForRestart('diamond_direct_frozen_after_commit');
          return {
            success: false,
            error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
            code: 'TRANSPORT',
          };
        }
        if (!this.lifecycleCanMutate())
          return {
            success: false,
            error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
            code: 'TRANSPORT',
          };
        /* The seat row and its custody moved together in that transaction, so
           the in-memory copy is the only one still behind. Take the number the
           database wrote rather than the one we asked for. */
        const rawStack = (data as { stack?: unknown } | null)?.stack;
        const written = typeof rawStack === 'number' ? rawStack : NaN;
        if (!Number.isSafeInteger(written) || written < 0) break;
        player.stack = written;
        this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
        return { success: true, applied };
      }
      lastError = error;
      // LIGHTNING (2026-09-25): see the chip add-on above. Nothing was taken.
      if (isLightningHandInProgress(error)) {
        return { success: false, error: LIGHTNING_ADD_ON_REFUSED_MESSAGE };
      }
      const message = String(error.message || '');
      /* A verdict is not a transport failure; asking twice only repeats it. */
      if (/insufficient|stale_seat|exceeds_max_buy_in|not_open|required|mismatch/i.test(message)) {
        break;
      }
      if (attempt === 1) await new Promise((r) => setTimeout(r, 250));
    }
    try {
      const committed = await recover(false);
      if (committed) return committed;
    } catch (error) {
      reportError(error, `ServerTableEngine.${this.tableId}.diamond_top_up_outcome_unknown`);
      this.killForRestart('diamond_top_up_outcome_unknown');
      return {
        success: false,
        error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
        code: 'TRANSPORT',
      };
    }
    const message = String(lastError?.message || '');
    reportError(lastError, `ServerTableEngine.${this.tableId}.diamond_top_up_failed`, {
      userId,
      amount: applied,
      requestId,
    });
    if (/insufficient_settled_diamonds/i.test(message)) {
      return { success: false, error: 'Not Enough Settled Diamonds' };
    }
    if (/diamond_top_up_exceeds_max_buy_in/i.test(message)) {
      return { success: false, error: 'Already at the maximum buy-in for this table' };
    }
    if (/diamond_top_up_stale_seat/i.test(message)) {
      return { success: false, error: 'The Seat Changed, Try Again' };
    }
    this.killForRestart('diamond_top_up_outcome_unknown');
    return {
      success: false,
      error: 'The Top Up Outcome Is Unknown. Check Your Stack Before Trying Again.',
      code: 'TRANSPORT',
    };
  }

  /**
   * Land every mid-hand Diamond intent, now that the hand is over.
   *
   * Each one goes through `fn_poker_diamond_top_up` on its own request id, so
   * the door's own idempotency covers a replay of this sweep, and each is
   * re-measured against the stack AS IT IS NOW - the pot moved it while the
   * intent waited, which is the whole reason the amount could not be fixed at
   * request time.
   *
   * An intent that can no longer be honoured is DROPPED rather than retried
   * forever: the seat is gone, the seat is full, or the player spent those
   * Diamonds elsewhere. Nothing was taken, so dropping it costs nobody
   * anything, and a queue that never empties is how a table stops dealing.
   * This is the opposite of the chip rule one method below, and deliberately
   * so: an unresolved chip row is money already taken and must be left open.
   */
  protected async applyDiamondTopUpIntents(players: SeatedPlayer[]): Promise<void> {
    if (isMaintenanceFrozen() || this.diamondTopUpIntents.size === 0) return;
    // Not while a hand is dealt, and not while the last one is still settling:
    // the settler checks the seat's opening stack, and a top-up landing under it
    // would make that stack wrong. The next sweep lands it.
    if (this.handController || this.hasSettlementInFlight()) return;
    /* And not while the next hand is being prepared (2026-10-08): the sweep
       runs under the dealing loop's step budget, which stops waiting without
       cancelling the RPC, so a landing still in flight could commit after
       dealHand() snapshotted the roster. Holding the seat boundary makes hand
       preparation wait for every landing, exactly as a direct top-up does. */
    let releaseSeatBoundary: () => void;
    try {
      releaseSeatBoundary = await this.acquireSeatBoundary();
    } catch {
      return;
    }
    try {
      if (this.handController || this.hasSettlementInFlight()) return;
      const limit = this.getMaxBuyIn();
      const maxBuyIn = limit === null ? null : Math.floor(limit);
      const complete = (requestId: string, userId: string, amount: number, status: string) => {
        this.diamondTopUpIntents.delete(requestId);
        this.hub?.sendToUser(this.tableId, userId, {
          kind: 'diamond_top_up_completed',
          table_id: this.tableId,
          user_id: userId,
          request_id: requestId,
          amount,
          status,
        });
      };
      for (const [requestId, intent] of [...this.diamondTopUpIntents]) {
        const player = players.find((p) => p.user_id === intent.userId);
        const stack = Number(player?.stack);
        if (!player || !Number.isSafeInteger(stack) || stack < 0) {
          this.diamondTopUpIntents.delete(requestId);
          continue;
        }
        try {
          const existing = await this.readDiamondAddonReceipt(
            this.tableId,
            intent.userId,
            requestId
          );
          if (!this.lifecycleCanMutate() || isMaintenanceFrozen()) return;
          if (existing) {
            player.stack = existing.stack;
            complete(requestId, intent.userId, existing.amount, 'applied');
            this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
            continue;
          }
        } catch (error) {
          reportError(
            error,
            `ServerTableEngine.${this.tableId}.diamond_intent_receipt_read_failed`
          );
          return;
        }
        const applied =
          maxBuyIn === null
            ? intent.amount
            : Math.min(intent.amount, Math.max(0, maxBuyIn - stack));
        if (applied < 1) {
          complete(requestId, intent.userId, 0, 'capped');
          continue;
        }
        let outcome: { data: unknown; error: { message?: string } | null } = {
          data: null,
          error: null,
        };
        for (let attempt = 0; attempt < 2; attempt++) {
          if (isMaintenanceFrozen()) break;
          try {
            const result = await supabase.rpc('fn_poker_diamond_top_up', {
              p_user_id: intent.userId,
              p_table_id: this.tableId,
              p_amount: applied,
              p_expected_stack: stack,
              p_request_id: requestId,
            });
            outcome = { data: result.data, error: result.error };
          } catch (thrown) {
            outcome = {
              data: null,
              error: { message: thrown instanceof Error ? thrown.message : String(thrown) },
            };
          }
          if (
            !outcome.error ||
            isLightningHandInProgress(outcome.error) ||
            /insufficient|stale_seat|exceeds_max_buy_in|not_open|required|mismatch/i.test(
              String(outcome.error.message || '')
            )
          )
            break;
        }
        if (!this.lifecycleCanMutate() || isMaintenanceFrozen()) return;
        if (outcome.error && isLightningHandInProgress(outcome.error)) continue;
        const rawStack = (outcome.data as { stack?: unknown } | null)?.stack;
        const written = typeof rawStack === 'number' ? rawStack : NaN;
        if (!outcome.error && Number.isSafeInteger(written) && written >= 0) {
          player.stack = written;
          complete(requestId, intent.userId, applied, 'applied');
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
          continue;
        }
        try {
          const committed = await this.readDiamondAddonReceipt(
            this.tableId,
            intent.userId,
            requestId
          );
          if (!this.lifecycleCanMutate() || isMaintenanceFrozen()) return;
          if (committed) {
            player.stack = committed.stack;
            complete(requestId, intent.userId, committed.amount, 'applied');
            this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
            continue;
          }
        } catch (error) {
          reportError(error, `ServerTableEngine.${this.tableId}.diamond_intent_outcome_unknown`);
          this.killForRestart('diamond_intent_outcome_unknown');
          return;
        }
        const message = String(outcome.error?.message || '');
        if (
          /insufficient|stale_seat|exceeds_max_buy_in|not_open|required|mismatch/i.test(message)
        ) {
          complete(requestId, intent.userId, 0, 'refused');
          reportError(outcome.error, `ServerTableEngine.${this.tableId}.diamond_intent_failed`);
          continue;
        }
        reportError(
          outcome.error || new Error('Diamond intent returned no stack'),
          `ServerTableEngine.${this.tableId}.diamond_intent_outcome_unknown`
        );
        this.killForRestart('diamond_intent_outcome_unknown');
        return;
      }
    } finally {
      releaseSeatBoundary();
    }
  }

  /*
   * CHIP CONTINUITY (Operation Table Stakes, Slice 0, 2026-09-04): there is
   * no partial cash-out. `withdrawChips`, `POST /withdrawchips` and the SQL
   * function `atomic_table_withdraw` are gone. Chips on a cash table stay on
   * the table until the player leaves (OPORD 1.3 invariant I1). A tournament
   * stack was never withdrawable. Do not add a path back under another name.
   */

  /**
   * A2 FIX (2026-08-08): deliver pending add-ons from the DURABLE ledger.
   *
   * This used to iterate the in-memory `pendingAddOns` map, apply the chips to
   * the stack in JS, write `table_seats` directly, and refund the excess with a
   * second unkeyed RPC. Three ways to lose money: the map died with the
   * process; the stack write and the refund were separate non-atomic steps; and
   * a retry of either could double-apply.
   *
   * Now every unresolved `table_pending_addons` row for this table is handed to
   * `resolve_pending_addon`, which — in ONE transaction, with the row and the
   * seat locked — caps the add-on at the max buy-in, bumps `table_seats.stack`,
   * refunds any excess through `atomic_credit_wallet_and_log` under the
   * idempotency key `addon_refund:<row id>`, and stamps the row resolved. A
   * second call on an already-resolved row is a no-op that echoes what the
   * first call did, so retries, concurrent engines and crash-recovery sweeps
   * all converge instead of compounding.
   *
   * A row we fail to resolve is deliberately LEFT OPEN — the next hand (or the
   * next engine start) picks it up. Nothing is dropped on the floor.
   */
  protected async processPendingAddOns(players: SeatedPlayer[]): Promise<void> {
    // Every path below can write table_seats.stack (resolve_pending_addon,
    // the unbound resolver, a Diamond top-up); see directSeatCreditsInFlight.
    this.directSeatCreditsInFlight = (this.directSeatCreditsInFlight ?? 0) + 1;
    this.directSeatCreditEpoch = (this.directSeatCreditEpoch ?? 0) + 1;
    try {
      await this.processPendingAddOnsCounted(players);
    } finally {
      this.directSeatCreditsInFlight = Math.max(0, (this.directSeatCreditsInFlight ?? 1) - 1);
    }
  }

  private async processPendingAddOnsCounted(players: SeatedPlayer[]): Promise<void> {
    if (this.tableInfo?.arena?.asset === 'diamonds' && !this.isTournamentTable()) {
      /* This used to return here and nothing else, because a Diamond seat had
         no mid-hand lane at all. It has one now, and it is an INTENT lane: no
         `table_pending_addons` row was ever written, so there is nothing for
         the chip resolver below to resolve and everything for this to do. */
      await this.applyDiamondTopUpIntents(players);
      return;
    }
    if (!this.pendingAddOnSweepNeeded && this.pendingAddOns.size === 0) return;

    const authority = this.getEngineLeaseAuthority();
    if (authority?.verified === true) {
      /* Protocol 2 freezes mid-hand rows into an accepted hand's immutable
         obligation envelope. A bust rebuy can also arrive while no hand is
         running, though, and waiting for a future envelope would deadlock the
         very hand its chips are needed to start.

         The exact-generation RPC resolves only rows that are NOT frozen in an
         accepted envelope. It shares that processor's per-table database
         mutex and serializes with hand acceptance at the tables-row boundary,
         so this is a disjoint pre-deal owner rather than a legacy second
         consumer. Tournament reloads have their own atomic lifecycle. */
      if (authority.scope !== 'cash') return;
      const genAtStart = this.pendingAddOnSweepGen;
      const beforeStack = new Map(players.map((player) => [player.user_id, Number(player.stack)]));
      let receipt: ExactPendingAddOnReceipt | null = null;
      let completedAttempt = 0;
      let lastError: unknown = null;

      for (let attempt = 1; attempt <= 2; attempt++) {
        if (!this.hasCurrentEngineLeaseAuthority()) return;
        const { data, error } = await supabase.rpc('fn_ca_resolve_unbound_pending_addons', {
          p_table_id: this.tableId,
          p_max_buy_in: this.getMaxBuyIn(),
          p_instance_id: INSTANCE_ID,
          p_lease_generation: authority.generation,
        });
        if (!this.lifecycleCanMutate()) return;
        /* LIGHTNING (2026-09-25). A row's player is in a live Lightning hand
           and the database refused the stack change. The resolver is one
           transaction, so it rolled back whole: no row resolved, no chip
           moved. That is a "not now", NOT an unreachable resolver - killing
           the engine here would turn one player's Lightning hand into a
           dead table. Keep the sweep requested and try on the next pass. */
        const lightning =
          (error && isLightningHandInProgress(error)) ||
          (!error &&
            (data as ExactPendingAddOnReceipt | null)?.ok !== true &&
            isLightningHandInProgress((data as ExactPendingAddOnReceipt | null)?.reason ?? ''));
        if (lightning) {
          this.requestPendingAddOnSweep();
          if (lightningAddOnWaitLog.shouldLog(this.tableId)) {
            console.log(
              `[ServerTableEngine:${this.tableId}] pending add-ons wait: a player's chips are in a ` +
                'live Lightning hand - retried on the next pass'
            );
          }
          return;
        }
        if (!error) {
          receipt = (data ?? null) as ExactPendingAddOnReceipt | null;
          completedAttempt = attempt;
          break;
        }
        lastError = error;
        if (attempt === 1) await this.sleep(100);
      }

      if (!receipt) {
        reportError(lastError, `ServerTableEngine.${this.tableId}.pending_addon_exact_failed`);
        this.killForRestart('pending_addon_exact_unreachable');
        throw lastError instanceof Error
          ? lastError
          : new Error('Exact pending add-on resolver did not return a receipt');
      }
      if (receipt.ok !== true) {
        const reason = receipt.reason ?? 'malformed_receipt';
        if (reason === 'lease_lost') {
          this.fenceForEngineLeaseLoss('pending_addon_lease_lost', true);
          return;
        }
        const error = new Error(`Exact pending add-on resolver refused (${reason})`);
        reportError(error, `ServerTableEngine.${this.tableId}.pending_addon_exact_refused`);
        this.killForRestart('pending_addon_exact_refused');
        throw error;
      }

      const rows = Array.isArray(receipt.rows) ? receipt.rows : null;
      if (
        !rows ||
        receipt.table_id !== this.tableId ||
        receipt.lease_generation?.toLowerCase() !== authority.generation.toLowerCase() ||
        !Number.isSafeInteger(Number(receipt.resolved)) ||
        Number(receipt.resolved) !== rows.length
      ) {
        const error = new Error('Exact pending add-on resolver returned a malformed receipt');
        reportError(error, `ServerTableEngine.${this.tableId}.pending_addon_exact_malformed`);
        this.killForRestart('pending_addon_exact_malformed');
        throw error;
      }

      /* First attempt succeeded cleanly with zero rows resolved: no lost-response
         retry happened and Postgres proved zero stacks changed, so skip the
         redundant serial table_seats RTT. Whenever rows were resolved OR a retry
         ran (completedAttempt > 1, where attempt 1 may have committed before its
         HTTP response was lost), re-read absolute seat truth from table_seats. */
      if (completedAttempt === 1 && rows.length === 0) {
        this.pendingAddOns.clear();
        if (this.pendingAddOnSweepGen === genAtStart) this.pendingAddOnSweepNeeded = false;
        return;
      }

      /* A committed response may have been lost before the identical retry.
         Re-read absolute seat truth even when the replay resolves zero rows;
         never infer a stack delta from which HTTP response happened to land. */
      let persistedSeats: Awaited<ReturnType<typeof readCommittedSeatStacks>> = null;
      let persistedSeatError: unknown = null;
      try {
        persistedSeats = await readCommittedSeatStacks({
          read: () =>
            supabase
              .from('table_seats')
              .select('user_id,stack')
              .eq('table_id', this.tableId)
              .is('left_at', null),
          canReflect: () => this.lifecycleCanMutate(),
          progress: () => this.markProgress(),
          sleep: (ms) => this.sleep(ms),
          report: (error, attempt) =>
            reportError(error, 'ServerTableEngine.pending_addon_stack_refresh_failed', {
              tableId: this.tableId,
              attempt,
            }),
        });
      } catch (error) {
        persistedSeatError = error;
      }
      if (!this.lifecycleCanMutate()) return;
      if (persistedSeatError) {
        reportError(
          persistedSeatError,
          `ServerTableEngine.${this.tableId}.pending_addon_stack_refresh_failed`
        );
        this.killForRestart('pending_addon_stack_refresh_failed');
        throw persistedSeatError;
      }

      const stackByUser = new Map(
        (persistedSeats ?? []).map((seat) => [seat.user_id as string, Number(seat.stack)])
      );
      for (const player of players) {
        const persisted = stackByUser.get(player.user_id);
        if (persisted !== undefined && Number.isFinite(persisted)) player.stack = persisted;
      }

      let delivered = 0;
      for (const row of rows ?? []) {
        const applied = Number(row.applied ?? 0);
        const refunded = Number(row.refunded ?? 0);
        if (typeof row.user_id === 'string') {
          this.tellPlayerAddOnAdjusted(
            row.user_id,
            row.kind ?? 'addon',
            applied,
            refunded,
            typeof row.id === 'string' ? row.id : null
          );
        }
        if (!(applied > 0) || !Number.isFinite(applied) || typeof row.user_id !== 'string') {
          continue;
        }
        delivered++;
        const player = players.find((candidate) => candidate.user_id === row.user_id);
        // The capped remainder went back to the wallet: tell the wallet screen.
        pushFinancialUpdate(row.user_id, {
          clubId: this.tableInfo?.club_id ?? null,
          tableId: this.tableId,
          ledgerEntry:
            refunded > 0 ? { direction: 'in', amount: refunded, kind: 'addon_refund' } : null,
        });
        this.hub?.emitEvent(this.tableId, {
          type: 'add_on_applied',
          table_id: this.tableId,
          seat: player?.seat_number ?? null,
          user_id: row.user_id,
          amount: applied,
          stack: stackByUser.get(row.user_id) ?? null,
          kind: row.kind ?? 'addon',
          timestamp: Date.now(),
        });
      }

      this.pendingAddOns.clear();
      if (this.pendingAddOnSweepGen === genAtStart) this.pendingAddOnSweepNeeded = false;
      if (delivered > 0 || [...beforeStack].some(([id, stack]) => stackByUser.get(id) !== stack)) {
        this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      }
      return;
    }

    /* CHIP STANDARD C3 (2026-09-02): rows now arrive from outside the engine
       (the browser's bust rebuy goes straight to atomic_table_rebuy). A sweep
       request that lands while THIS sweep's read is in flight must survive
       it, so the flag is only cleared below if the generation is unchanged.
       See pendingAddOnSweepGen on the base. */
    const genAtStart = this.pendingAddOnSweepGen;
    const maxBuyIn = this.getMaxBuyIn();

    const { data: rows, error: readErr } = await supabase
      .from('table_pending_addons')
      .select('id, user_id, amount, kind')
      .eq('table_id', this.tableId)
      .is('resolved_at', null);

    if (!this.lifecycleCanMutate()) return;

    if (readErr) {
      // Leave the map and the ledger alone; retry on the next hand.
      reportError(readErr, `ServerTableEngine.${this.tableId}.pending_addon_read_failed`);
      return;
    }
    if (!rows || rows.length === 0) {
      this.pendingAddOns.clear();
      if (this.pendingAddOnSweepGen === genAtStart) this.pendingAddOnSweepNeeded = false;
      return;
    }

    let delivered = 0;
    let unresolved = 0;
    for (const row of rows as Array<{
      id: string;
      user_id: string;
      amount: number;
      kind?: string | null;
    }>) {
      if (!this.lifecycleCanMutate()) return;
      const { data, error: resolveErr } = await supabase.rpc('resolve_pending_addon', {
        p_pending_id: row.id,
        p_max_buy_in: maxBuyIn,
      });

      if (!this.lifecycleCanMutate()) return;

      if (resolveErr) {
        // Row stays unresolved -> retried next hand / next start. No chips move.
        // LIGHTNING (2026-09-25): a player in a live Lightning hand is a "not
        // now", not a fault worth a report; the row is retried all the same.
        if (isLightningHandInProgress(resolveErr)) {
          unresolved++;
          continue;
        }
        reportError(resolveErr, `ServerTableEngine.${this.tableId}.pending_addon_resolve_failed`, {
          userId: row.user_id,
          pendingId: row.id,
          amount: row.amount,
        });
        unresolved++;
        continue;
      }

      const result = Array.isArray(data) ? data[0] : data;
      const applied = Number(result?.applied ?? 0);
      const refunded = Number(result?.refunded ?? 0);
      const wasResolvedByUs = result?.was_resolved !== false;
      if (wasResolvedByUs) {
        this.tellPlayerAddOnAdjusted(row.user_id, row.kind ?? 'addon', applied, refunded, row.id);
      }

      // Mirror the DB's decision into the live in-memory stack. The RPC has
      // already written table_seats, so this only keeps the engine's view in
      // step until the next loadSeatedPlayers re-reads it.
      if (wasResolvedByUs && applied > 0) {
        const player = players.find((p) => p.user_id === row.user_id);
        if (player) player.stack = Math.round((player.stack + applied) * 100) / 100;
        delivered++;
        /* Dan 2026-09-04: "IF A PLAYER ADDS ON AFTER A HAND, THEY SHOULD GET
           A LITTLE POP UP ABOVE THEIR HEAD. 'HAS ADDED ON FOR XX.XX'."

           This is the ONE place add-on chips land on a stack (the ledger row
           is resolved here and nowhere else), so it is the one place the
           table can be told. `applied`, not `row.amount`: the RPC caps at the
           max buy-in and refunds the rest, and the bubble must say what the
           stack actually gained. Every subscriber sees it — the pop-up is
           for the table, not just the player. */
        this.hub?.emitEvent(this.tableId, {
          type: 'add_on_applied',
          table_id: this.tableId,
          seat: player?.seat_number ?? null,
          user_id: row.user_id,
          amount: applied,
          stack: player?.stack ?? null,
          // 'addon' (topping up a live stack) or 'rebuy' (C3: the bust rebuy
          // rides the same ledger). Same bubble today; the client may differ
          // the wording later without another engine change.
          kind: row.kind ?? 'addon',
          timestamp: Date.now(),
        });
      }

      console.log(
        `[ServerTableEngine:${this.tableId}] Pending add-on ${row.id} for ${row.user_id}: ` +
          `debited ${row.amount}, applied ${applied}, refunded ${refunded}` +
          (wasResolvedByUs ? '' : ' (already resolved elsewhere - no-op)')
      );
    }

    // Only forget the in-memory cache once the ledger agrees it is empty. If a
    // row could not be resolved, keep the sweep flag set so the next hand — or
    // the next engine start — tries again rather than stranding the money.
    if (unresolved === 0) {
      this.pendingAddOns.clear();
      if (this.pendingAddOnSweepGen === genAtStart) this.pendingAddOnSweepNeeded = false;
    } else {
      this.requestPendingAddOnSweep();
    }
    if (delivered > 0) this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
  }

  /**
   * ═══ THE ADD-ON THAT ADJUSTED ITSELF IS SAID OUT LOUD (Dan 2026-09-04) ═════
   *
   * Dan: "IF YOU ADD ON DURING A HAND ... AND YOU WIN THE POT, THE ADD ON NEEDS
   * TO BE AUTO ADJUSTED. I ADDED ON FOR $49.95 BUT THEN WON THE VERY SMALL
   * POT, MY ADD ON NEEDS TO ADJUST TO ONLY ALLOW FOR $49.95 - REMAINING CHIPS.
   * THIS NEEDS TO BE A REAL TIME ADJUSTMENT."
   *
   * The money side already did this: resolve_pending_addon caps the landing
   * at the max buy-in less the stack AS IT STANDS AFTER THE POT, and refunds
   * the rest to the wallet (his 49.95 landed as 48.88 with 1.07 returned,
   * table_pending_addons row cd60239c). What never happened was TELLING HIM:
   * the client had debited its balance and its session figures by the full
   * 49.95 and the refund reached only a console.log on this box. So the
   * adjustment was real and invisible, which reads as no adjustment at all.
   *
   * A private frame, because it is about one player's wallet. The table-wide
   * `add_on_applied` bubble still says what the stack gained.
   */
  protected tellPlayerAddOnAdjusted(
    userId: string,
    kind: string,
    applied: number,
    refunded: number,
    pendingId: string | null = null
  ): void {
    if (!this.hub || typeof this.hub.sendToUser !== 'function' || !userId) return;
    if (!(refunded > 0) || !Number.isFinite(refunded)) return;
    const safeApplied = Number.isFinite(applied) && applied > 0 ? applied : 0;
    const frame = {
      kind: 'add_on_adjusted',
      addon_kind: kind,
      // The ledger row id: the client de-duplicates on it, so a RESYNC
      // re-send (below) or a replayed settlement can never apply the same
      // correction twice.
      pending_id: pendingId,
      requested: Math.round((safeApplied + refunded) * 100) / 100,
      applied: Math.round(safeApplied * 100) / 100,
      refunded: Math.round(refunded * 100) / 100,
      max_buy_in: this.getMaxBuyIn(),
      hand_number: this.handCount,
    };
    /* Retained for the player's next RESYNC. Settlement is a likely moment to
       be between reconnects, and sendToUser to a player with no open socket
       delivers to nobody; without this the correction is simply lost and the
       client's balance stays wrong until an absolute read. One frame per
       player is enough: it is the newest adjustment that matters. */
    this.lastAddOnAdjustedByUser.set(userId, frame);
    const delivered = () => {
      if (this.lastAddOnAdjustedByUser.get(userId) === frame)
        this.lastAddOnAdjustedByUser.delete(userId);
    };
    if (this.hub.sendToUser(this.tableId, userId, frame, delivered) > 0) delivered();
  }

  /** An add_on_adjusted frame that found no open socket, held for the
   *  player's next connect. Delivered frames are never kept. */
  protected lastAddOnAdjustedByUser = new Map<string, Record<string, unknown>>();

  /** RESYNC / reconnect: deliver a held add-on adjustment, once. */
  public rePushAddOnAdjusted(userId: string): void {
    const frame = this.lastAddOnAdjustedByUser.get(userId);
    if (!frame || !this.hub || typeof this.hub.sendToUser !== 'function') return;
    const delivered = () => {
      if (this.lastAddOnAdjustedByUser.get(userId) === frame)
        this.lastAddOnAdjustedByUser.delete(userId);
    };
    if (this.hub.sendToUser(this.tableId, userId, frame, delivered) > 0) delivered();
  }

  /**
   * ═══ THE ROWS THE HAND'S ENVELOPE RESOLVED ARE ANNOUNCED (2026-09-08) ══════
   *
   * On the verified lease path (every production cash engine) a mid-hand
   * add-on is FROZEN into the hand's post-commit envelope at commit time and
   * resolved inside `fn_ca_process_hand_post_commit_obligations`, which
   * returns only a COUNT. `processPendingAddOns` - the one place that emits
   * the table-wide `add_on_applied` bubble (Dan 2026-09-04, "HAS ADDED ON FOR
   * XX.XX") and the private `add_on_adjusted` frame - runs on that path only
   * for UNBOUND rows before the next deal. So for the very case those two
   * exist for, the mid-hand add-on that lands with the pot, neither fired.
   *
   * This reads back what the envelope resolved and says it: the bubble for
   * every row that landed chips, the private frame for every row that was
   * reduced. Then the in-memory cap cache is rebuilt from the rows still
   * unresolved, because the landed rows are now IN `player.stack` (settlement
   * refreshed it from the seat) and counting them a second time from the map
   * refused legitimate between-hands top-ups as "already at the maximum".
   *
   * Best effort and presentation only: the money moved in the RPC. A failed
   * read here is reported, never thrown - a bubble is not worth a restart.
   */
  protected async announceEnvelopeResolvedAddOns(
    handId: string,
    players: SeatedPlayer[],
    /** The obligation RPC's own count of rows it resolved (`pending_addons`
     *  in its receipt). 0 means nothing to read back; undefined (an older
     *  receipt shape) means read to find out. */
    resolvedCount?: number
  ): Promise<void> {
    // A tournament envelope carries `pending_addons: null` by construction;
    // and 99.6% of cash hands carry none. Do not spend a read on the
    // settlement critical path to learn what the receipt already said.
    if (this.isTournamentTable()) return;
    if (resolvedCount === 0 && this.pendingAddOns.size === 0) return;
    try {
      let ids: string[] = [];
      if (resolvedCount === undefined || resolvedCount > 0) {
        const { data: commit, error: commitErr } = await supabase
          .from('hand_atomic_commits')
          .select('ids:post_commit_payload->pending_addons->ids')
          .eq('hand_id', handId)
          .maybeSingle();
        if (!this.lifecycleCanMutate()) return;
        if (commitErr) throw commitErr;
        const rawIds = (commit as { ids?: unknown } | null)?.ids;
        ids = Array.isArray(rawIds)
          ? (rawIds.filter((v): v is string => typeof v === 'string') as string[])
          : [];
      }
      if (ids.length > 0) {
        const { data: rows, error: rowsErr } = await supabase
          .from('table_pending_addons')
          .select('id, user_id, kind, amount, applied_to_stack, refunded, resolved_at')
          .in('id', ids);
        if (!this.lifecycleCanMutate()) return;
        if (rowsErr) throw rowsErr;
        for (const row of (rows ?? []) as Array<{
          id: string;
          user_id: string;
          kind?: string | null;
          amount: number | string;
          applied_to_stack: number | string | null;
          refunded: number | string | null;
          resolved_at: string | null;
        }>) {
          if (!row.resolved_at) continue;
          const applied = Number(row.applied_to_stack ?? 0);
          const refunded = Number(row.refunded ?? 0);
          const kind = row.kind ?? 'addon';
          const player = players.find((p) => p.user_id === row.user_id);
          if (applied > 0 && Number.isFinite(applied)) {
            this.hub?.emitEvent(this.tableId, {
              type: 'add_on_applied',
              table_id: this.tableId,
              seat: player?.seat_number ?? null,
              user_id: row.user_id,
              amount: applied,
              stack: player?.stack ?? null,
              kind,
              timestamp: Date.now(),
            });
          }
          this.tellPlayerAddOnAdjusted(row.user_id, kind, applied, refunded, row.id);
        }
      }
      // Rebuild the cap cache from what is STILL owed: the frozen rows landed.
      if (ids.length > 0 || this.pendingAddOns.size > 0) {
        await this.rebuildPendingAddOnCache();
      }
    } catch (err) {
      reportError(err, `ServerTableEngine.${this.tableId}.envelope_addon_announce_failed`, {
        handId,
      });
    }
  }

  /**
   * The cap cache, from the ledger. Called after the envelope landed its rows
   * (they are in `player.stack` now) and on engine start (a restart with a
   * frozen-but-unresolved row otherwise sized the next between-hands top-up
   * as if the queued one did not exist - the wrong add-on adjusted, in the
   * restart window). A concurrent mid-hand addChips bumps the sweep
   * generation when it writes the map; if that happened under this read,
   * the read is stale and the sweep it asked for will rebuild instead.
   */
  protected async rebuildPendingAddOnCache(): Promise<void> {
    const genAtRead = this.pendingAddOnSweepGen;
    const { data: open, error: openErr } = await supabase
      .from('table_pending_addons')
      .select('user_id, amount')
      .eq('table_id', this.tableId)
      .is('resolved_at', null);
    if (!this.lifecycleCanMutate()) return;
    if (openErr) throw openErr;
    if (this.pendingAddOnSweepGen !== genAtRead) return;
    this.pendingAddOns.clear();
    for (const row of (open ?? []) as Array<{ user_id: string; amount: number | string }>) {
      const amt = Number(row.amount);
      if (!(amt > 0)) continue;
      this.pendingAddOns.set(
        row.user_id,
        Math.round(((this.pendingAddOns.get(row.user_id) || 0) + amt) * 100) / 100
      );
    }
    if (this.pendingAddOns.size > 0) this.requestPendingAddOnSweep();
  }

  /**
   * A2 FIX (2026-08-08): crash-recovery sweep, run on engine start.
   *
   * `processPendingAddOns` only runs at the end of a hand. If the process died
   * mid-hand and the table then sat idle, the debited-but-undelivered rows
   * would wait forever for a hand that never comes. This resolves them against
   * the seats as they currently stand — a player who is no longer seated simply
   * gets the whole amount refunded by the RPC.
   */
  protected async resolveOrphanedAddOns(): Promise<void> {
    try {
      await this.processPendingAddOns(this.seatedPlayers);
      // What the sweep could not resolve (rows frozen in a hand's envelope
      // that has not completed yet) must still count against the cap.
      await this.rebuildPendingAddOnCache();
    } catch (err) {
      reportError(err, `ServerTableEngine.${this.tableId}.orphaned_addon_sweep_failed`);
    }
  }

  private readonly explicitSitOutRequests = new Map<
    string,
    Promise<{ success: boolean; [key: string]: unknown }>
  >();

  /** The original database transaction commits before local eligibility changes. */
  public async sitOutAndWait(
    userId: string,
    sittingOut: boolean,
    proof?: { completedLightningOccupancyId?: string; requestedByClient?: boolean }
  ): Promise<{ success: boolean; [k: string]: unknown }> {
    const occupancy = this.seatedPlayers.find((p) => p.user_id === userId)?.occupancy_id;
    if (!occupancy) return { success: false, error: 'Original Seat Required' };
    const key = `${this.tableId}:${userId}:${occupancy}`;
    const prior = this.explicitSitOutRequests.get(key) ?? Promise.resolve();
    const current = prior
      .catch(() => undefined)
      .then(async () => {
        const ownsSeat = () =>
          this.seatedPlayers.some((p) => p.user_id === userId && p.occupancy_id === occupancy);
        if (!ownsSeat())
          return {
            success: false,
            error: 'Your Seat Changed. Refresh The Table Before Trying Again.',
          };
        const refusal = this.sitOutRefusal(userId, sittingOut, proof);
        if (refusal) return refusal;
        // Existing live-hand outbound requests remain deferred until settlement.
        if (sittingOut && this.handController !== null)
          return this.applySitOut(userId, sittingOut, proof);
        const state = this.disconnectEngine.getState(this.tableId, userId);
        const version = state ? (this.seatSitOutVersions.get(state) ?? 0) : 0;
        const currentIntent = () => {
          const currentState = this.disconnectEngine.getState(this.tableId, userId);
          return (
            currentState === state &&
            (!state || (this.seatSitOutVersions.get(state) ?? 0) === version)
          );
        };
        const receipt = await this.seatSitOutPersistence.persist(
          this.tableId,
          userId,
          occupancy,
          sittingOut,
          () => ownsSeat() && currentIntent()
        );
        if (!receipt || !ownsSeat())
          return {
            success: false,
            error: 'Could Not Confirm Your Seat. Refresh The Table Before Trying Again.',
          };
        if (!currentIntent())
          return {
            success: false,
            code: 'SITOUT_SUPERSEDED',
            error: 'Your Seat State Changed. Please Try Again.',
          };
        // A newer forced transition on this same chair must not be undone by
        // an earlier explicit ACK. Missing restart presence registers only now.
        if (!state) this.disconnectEngine.registerPlayer(this.tableId, userId);
        const committedState = this.disconnectEngine.getState(this.tableId, userId);
        if (committedState) this.seatSitOutVersions.set(committedState, version + 1);
        this.committedSeatSitOut.add(key);
        try {
          return {
            ...this.applySitOut(userId, sittingOut, proof),
            blindOff: receipt.blind_off,
            hands_remaining: receipt.hands_remaining,
            lightningClusterId: receipt.cluster_id,
          };
        } finally {
          this.committedSeatSitOut.delete(key);
        }
      });
    this.explicitSitOutRequests.set(key, current);
    const cleanup = () => {
      if (this.explicitSitOutRequests.get(key) === current) this.explicitSitOutRequests.delete(key);
    };
    void current.then(cleanup).catch(cleanup);
    return current;
  }

  /**
   * POST /sitout — Bible V8 §7.12: Player sits out or back in
   */
  public sitOut(
    userId: string,
    sitOut: boolean,
    proof?: { completedLightningOccupancyId?: string; requestedByClient?: boolean }
  ): { success: boolean; error?: string; code?: string; willFoldNextHand: boolean } {
    const refusal = this.sitOutRefusal(userId, sitOut, proof);
    if (refusal) return refusal;
    return this.applySitOut(userId, sitOut, proof);
  }

  private sitOutRefusal(
    userId: string,
    sitOut: boolean,
    proof?: { completedLightningOccupancyId?: string; requestedByClient?: boolean }
  ): { success: false; error: string; code?: string; willFoldNextHand: false } | null {
    if (this.weeklyHandPause.held())
      return { success: false, error: 'Weekly Accounting Pause', willFoldNextHand: false };
    const player = this.seatedPlayers.find((p) => p.user_id === userId);
    if (!player) {
      return { success: false, error: 'Player not found at this table', willFoldNextHand: false };
    }

    /* PLAY A HAND BEFORE YOU CAN SIT OUT (Dan 2026-08-28, binding):
     * "A PLAYER MUST ALSO PLAY AT LEAST ONE HAND, BEFORE THEY CAN SIT OUT."
     *
     * Without this, sitting down and immediately sitting out is a way to hold a
     * seat at a table you never intend to play — the seat counts toward the
     * table, blocks a paying player, and the only thing that ends it is the
     * five-minute eviction clock, which the player can reset by sitting back in
     * for one beat. The rule closes that door at the point of entry instead.
     *
     * `dealtInUserIds` is the right oracle and already exists for the button
     * rule ("NEW PLAYERS NEVER GET THE BUTTON WHEN SITTING DOWN"): it is
     * per-table, written at the deal, and pruned the moment a seat empties, so
     * a player who leaves and comes back correctly counts as new again. It is
     * also seeded on the engine's first loop pass from whoever is already
     * seated, because anyone seated through a restart was playing before it.
     *
     * Only the OUTBOUND direction is gated. Sitting back IN is always allowed —
     * a player must never be trapped in a sit-out they cannot leave.
     *
     * Tournaments are exempt: a tournament seat is bought and the player is
     * already committed, they are dealt in and blinded off whether they sit out
     * or not, and a late-registered entrant who has not yet been dealt a hand
     * has an obvious legitimate reason to sit out immediately. */
    const completedLightningHand =
      this.dealingHaltLock &&
      !!this.tableInfo?.cluster_id &&
      !!player.occupancy_id &&
      proof?.completedLightningOccupancyId === player.occupancy_id;
    if (
      sitOut &&
      !this.isTournamentTable() &&
      !this.dealtInUserIds.has(userId) &&
      !completedLightningHand
    ) {
      return {
        success: false,
        error: 'You Must Play At Least One Hand Before You Can Sit Out',
        code: 'SITOUT_HAND_REQUIRED',
        willFoldNextHand: false,
      };
    }

    return null;
  }

  private applySitOut(
    userId: string,
    sitOut: boolean,
    proof?: { completedLightningOccupancyId?: string; requestedByClient?: boolean }
  ): { success: boolean; willFoldNextHand: boolean } {
    if (sitOut) {
      // FIX 143: Bible V8 §7.12 — Can't fold mid-hand.
      // If a hand is in progress, defer the sit-out until after the hand completes.
      // The player continues playing the current hand normally.
      this.returnedFromSitOutAtMs.delete(userId);
      /* THE PLAYER'S OWN SIT OUT (2026-10-22). Marked before it is applied, so
         a deferred (mid-hand) request is already the player's when it lands.
         A horse controller reads isClientSitOut() and never sits this seat
         back in; only the client's own I'm Back (sitBack) clears it. */
      if (proof?.requestedByClient === true) {
        this.disconnectEngine.markClientSitOut(this.tableId, userId);
      }
      if (this.handController !== null) {
        this.pendingSitOut.add(userId);
      } else {
        this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
      }
    } else {
      // Cancel any pending sit-out
      this.pendingSitOut.delete(userId);
      // CHIP CONTINUITY: sitting back in withdraws a leave the clock was holding
      // (HIT AND RUN: and ends the blind-off; the player is playing again).
      this.withdrawBlindOff(userId);
      this.returnedFromSitOutAtMs.set(userId, Date.now());
      this.disconnectEngine.sitBack(this.tableId, userId);
      // Bible V8 §4.2: Mark player as returning — must post dead blind on next hand (cash tables only)
      if (this.owesMissedBlindsOnReturn(userId)) {
        if (!this.isTournamentTable()) {
          this.returningFromSitout.add(userId);
        }
      }
    }

    // FIX 143: willFoldNextHand is informational — player finishes current hand normally
    const willFoldNextHand = sitOut && this.handController !== null;

    // CHIP CONTINUITY: a sit-out freezes the stay clock, sitting back in
    // resumes it (remainder kept). Reported now rather than waiting for the
    // 10-second presence sweep so the countdown the player sees stops the
    // moment they stop. A pending (mid-hand) sit-out also counts as inactive:
    // isContinuityActive reads pendingSitOut.
    if (!this.isTournamentTable()) {
      void this.chipContinuity
        .evaluate([{ user_id: userId, active: this.isContinuityActive(userId) }])
        .then(() => this.broadcastCurrentState())
        .catch((err) =>
          reportError(err, `ServerTableEngine.${this.tableId}.continuity_sitout_failed`)
        );
    }

    return { success: true, willFoldNextHand };
  }

  /**
   * ONE ENTRY OBLIGATION PER SEAT (2026-11-15, hand #59634000).
   *
   * I'm Back used to mark EVERY cash seat as returning from sit-out, including
   * a seat that had never been dealt a hand here. Two things followed, and 24
   * new players paid for them between 2026-11-07 and 2026-11-15:
   *
   *   - Post Big Blind and I'm Back on the same arrival put the seat in both
   *     postingBBToEnter and returningFromSitout. It was billed a dead small
   *     blind, a live big blind and a second big blind (2.5 BB, 1 BB live).
   *   - I'm Back before the dealing loop had registered the arrival skipped
   *     the wait-for-big-blind registration altogether (the loop does not
   *     register a seat already marked returning) and the new player was
   *     dealt in for a dead small blind plus a big blind (1.5 BB).
   *
   * The published rule (Dan 2026-08-26, postBBToEnter above): a cash entrant
   * waits for the big blind or posts ONE live big blind. The dead small blind
   * belongs to a player who was playing here, sat out and MISSED blinds.
   *
   * `dealtInUserIds` is the oracle the sit-out and button rules already use:
   * per table, written at the deal, seeded for veterans at boot, pruned when
   * the occupancy ends. A seat not in it has missed nothing at this table.
   *
   * A MOVED arrival is deliberately left as it was. docs/LAWS.md "A moved
   * player never posts to enter" still lets a moved player owe blinds they sat
   * out and missed, and that seat carries no entry post that could overlap.
   */
  protected owesMissedBlindsOnReturn(userId: string): boolean {
    if (
      this.waitingForBB.has(userId) ||
      this.postBBWhenClear.has(userId) ||
      this.postingBBToEnter.has(userId) ||
      this.pendingPostToEnter.has(userId)
    ) {
      return false;
    }
    if (this.dealtInUserIds.has(userId)) return true;
    const seat = this.seatedPlayers.find((p) => p.user_id === userId);
    return (seat as { entry_hold?: string | null } | undefined)?.entry_hold === 'moved';
  }

  /** Leave prevents another deal now, but the hand folds only on this seat's turn. */
  protected foldLeaverNow(userId: string): boolean {
    const hc = this.handController;
    if (!hc) return false;
    const state = hc.getState();
    const seatPlayer = state.players.find((p) => p.user_id === userId);
    if (!seatPlayer || seatPlayer.is_folded) return false;
    if (seatPlayer.is_all_in) return true;
    let leavers = this.leaveFoldControllers.get(hc);
    if (!leavers) {
      leavers = new Set<string>();
      this.leaveFoldControllers.set(hc, leavers);
    }
    leavers.add(userId);
    let folded = false;
    if (seatPlayer.seat === state.currentPlayerSeat) {
      const { accepted } = this.runTimedPerformAction({
        userId,
        action: 'fold',
        run: () => hc.performAction(seatPlayer.seat, 'fold', undefined, 'forced') === true,
        onError: (err) => {
          console.warn(`[ServerTableEngine:${this.tableId}] Fold on leave threw: ${err}`);
        },
      });
      folded = accepted;
    }
    if (folded) {
      console.log(`[ServerTableEngine:${this.tableId}] Player ${userId} folded on leave`);
      return false;
    }
    this.preActionEngine.setPreAction(this.tableId, userId, 'auto_fold');
    console.log(
      `[ServerTableEngine:${this.tableId}] Player ${userId} could not fold yet - auto_fold queued`
    );
    return true;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  A SEAT STAYS UNTIL ITS POT HAS BEEN PUSHED (Dan 2026-11-15, binding)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Dan: "THE PREVIOUS HAND PLAYED, DID NOT AWARD THE POT, OR SHIP IT TO THE
   * WINNING PLAYER ANIMATION... GET TO THE ROOT CAUSE."
   *
   * Hand 59517030 (Kings Club, Madness PLO5 1/2, 2026-11-15 16:57 UTC): the
   * seat-4 winner's leave arrived 1.26 s after HAND_COMPLETE, while the
   * four-way showdown was still being read. The hand controller is nulled at
   * HAND_COMPLETE, so leaveTable took the between-hands branch and cashed the
   * seat out at once (ca_seat_stack_exits 16:57:06.55). Every client then
   * lost the winner's chair before pot_win, and the pot had nowhere to go.
   *
   * Dan's hand-completion law (2026-08-21) says the hand is NOT complete
   * until the pot has been pushed to the winner, and his leave ruling
   * (2026-10-25) says an avatar does not leave until its part is finished.
   * So from the deal until the completion hold ends, everybody who was dealt
   * into the hand is a participant of a hand still being presented. A leave
   * from one of them is handled exactly like a mid-hand leave of a folded
   * seat: the PLAYER leaves now (the durable departure request is written and
   * the reply is a success), the SEAT stays on the felt until the push has
   * landed, and the next-hand sweep cashes it out through the same
   * occupancy-keyed door. Horses and humans take the same door (CLAUDE.md
   * 10.5); nothing here reads a horse marker.
   */
  protected completionPresentation: {
    players: Set<string>;
    /** Set at HAND_COMPLETE. Before it, nothing is being presented. */
    completed: boolean;
    /** userId -> occupancy and whether its departure request is written. */
    deferred: Map<string, { occupancyId: string; written: boolean }>;
  } | null = null;

  /**
   * Called by the dealing loop as a hand is dealt: records who is in it. The
   * window itself opens only at HAND_COMPLETE (markHandCompletedForPresentation),
   * so a leave that lands before or during the deal takes its ordinary path.
   */
  protected beginCompletionPresentation(dealt: Array<{ user_id: string }>): void {
    // A held occupancy that is no longer seated has left by whatever path.
    for (const occupancyId of [...this.heldDepartures.keys()]) {
      if (!this.seatedPlayers.some((p) => p.occupancy_id === occupancyId))
        this.heldDepartures.delete(occupancyId);
    }
    this.completionPresentation = {
      players: new Set(dealt.map((p) => p.user_id)),
      completed: false,
      deferred: new Map(),
    };
  }

  /** HAND_COMPLETE: the hand is settled and its presentation begins. */
  protected markHandCompletedForPresentation(): void {
    if (this.completionPresentation) this.completionPresentation.completed = true;
  }

  /** True while the post-hand completion display is playing before the pause gate. */
  override isInCompletionPresentationHold(): boolean {
    return this.completionPresentation?.completed === true;
  }

  /** The hold reaches seat moves and the seat_left announcement through Base. */
  protected noteHeldDeparture(userId: string, occupancyId: string): void {
    const seat = this.seatedPlayers.find(
      (p) => p.user_id === userId && p.occupancy_id === occupancyId
    );
    if (seat) this.heldDepartures.set(occupancyId, { userId, seatNumber: seat.seat_number });
  }

  /**
   * Called when the completion hold ends (or the hand is abandoned). The
   * deferred leavers are taken out of the next deal now; their seats are
   * cashed out by the next-hand leave_pending sweep.
   */
  protected endCompletionPresentation(): void {
    const presentation = this.completionPresentation;
    this.completionPresentation = null;
    if (!presentation) return;
    for (const [userId, { occupancyId, written }] of presentation.deferred) {
      // An unwritten request is finished by its own leaveTable call, which
      // sits the player out only once the departure is durable.
      if (!written) continue;
      if (this.seatedPlayers.some((p) => p.user_id === userId && p.occupancy_id === occupancyId))
        this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
    }
  }

  /**
   * Settlement asks this for every leave_pending seat it is about to cash out.
   * True keeps the seat until the completion hold ends: a player whose leave
   * was deferred here, a pot recipient, or a player whose hand is tabled at
   * showdown. A player who folded out of the hand on a mid-hand leave has
   * already left the felt (seat_left) and is cashed out at settlement as
   * before. Decided from the engine's own hand record, never a client ack.
   */
  protected holdsSeatForPresentation(userId: string): boolean {
    const presentation = this.completionPresentation;
    if (
      !presentation ||
      !presentation.completed ||
      !this.running ||
      !presentation.players.has(userId)
    )
      return false;
    if (presentation.deferred.has(userId)) return true;
    return (
      this.currentHandPerPotAwards.some((a) => a.userId === userId && a.amount > 0) ||
      this.currentHandShowdownResults.some((r) => r.userId === userId)
    );
  }

  /** Bank-the-win exits deferred past the presentation (ServerTableEngineSettlement). */
  protected async runDeferredBankTheWinExits(): Promise<void> {}

  /** True while this player's last hand is still being presented on the felt. */
  protected inCompletionPresentation(userId: string): boolean {
    return (
      this.running === true &&
      this.handController === null &&
      this.completionPresentation?.completed === true &&
      this.completionPresentation.players.has(userId)
    );
  }

  /**
   * Takes a leaver out of the next deal. While their seat is still live in
   * the hand (`stillLive`), the sit-out waits for settlement (pendingSitOut,
   * drained there), so the seat keeps its cards and its status on every
   * screen until its part in the hand is finished.
   */
  protected sitOutLeaver(userId: string, stillLive: boolean): void {
    if (stillLive && this.handController !== null) {
      this.pendingSitOut.add(userId);
      return;
    }
    this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
  }

  /**
   * True while a Sit Out this account's own authenticated client requested
   * still stands (applied or deferred to the hand end). The horse rotator
   * asks this before any automatic sit-back-in (2026-10-22).
   */
  /**
   * HIT AND RUN (owner 2026-11-06): the player confirmed leaving with hands
   * still owed in profit - "YOU WILL BE BLINDED OFF FOR THE REMAINING HANDS".
   *
   * The seat and its chips stay. The leave is held (leaveHeldByClock) and the
   * seat is BLINDED OFF: it is still dealt every hand, posts its blinds when
   * they come round and is checked or folded on its turn, until the count
   * completes or the profit is gone; releaseLeavesHeldByClock then cashes it
   * out through the same voluntary door the database guards. At a classic
   * table that is the tournament sit-out treatment (sat out, dealt in); a
   * Lightning anchor is not sat out at all (a sat-out pool seat is never
   * matched): its hand host folds it instead (fn_lightning_blind_off_players).
   *
   * The reply is a SUCCESS: the player asked to go and may go. Their seat
   * finishes the obligation without them.
   */
  /** Adopt a blind-off already committed by the occupancy-scoped room door. */
  adoptLightningBlindOff(userId: string, occupancyId: string): void {
    if (!this.seatedPlayers.some((p) => p.user_id === userId && p.occupancy_id === occupancyId))
      return;
    this.leaveHeldByClock.set(userId, occupancyId);
    this.chipContinuity.markBlindOff(userId, true);
  }

  protected holdLockedLeave(userId: string, handsRemaining: number) {
    const seat = this.seatedPlayers.find((p) => p.user_id === userId);
    if (seat?.occupancy_id) this.leaveHeldByClock.set(userId, seat.occupancy_id);
    this.chipContinuity.markBlindOff(userId, true);
    this.detachTableWork(
      'setCashSessionBlindOff',
      setCashSessionBlindOff(this.tableId, userId, true)
    );
    if (!this.isLightningAnchorNow()) {
      this.disconnectEngine.markClientSitOut(this.tableId, userId);
      this.sitOutLeaver(userId, this.foldLeaverNow(userId));
    }
    console.log(
      `[ServerTableEngine:${this.tableId}] ${userId} leaves with ${handsRemaining} hands owed in profit - blinded off until they are played`
    );
    this.hub?.emitEvent(this.tableId, {
      type: 'leave_blind_off',
      table_id: this.tableId,
      user_id: userId,
      hands_remaining: handsRemaining,
      timestamp: Date.now(),
    });
    this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
    return {
      success: true,
      immediate: false,
      held: true,
      blindOff: true,
      sittingOut: !this.isLightningAnchorNow(),
      hands_remaining: handsRemaining,
      stay_remaining_ms: 0,
    };
  }

  /**
   * HIT AND RUN: the player asked to leave while hands are still owed and has
   * not yet confirmed. Nothing changes; the client shows the full-screen
   * "YOUR HAND COUNT IS NOT COMPLETED" confirmation and, on Leave, asks again
   * with `confirmHandCount`.
   */
  protected handCountConfirmationRequired(userId: string, handsRemaining: number) {
    this.hub?.emitEvent(this.tableId, {
      type: 'leave_blocked',
      table_id: this.tableId,
      user_id: userId,
      stay_remaining_ms: 0,
      hands_remaining: handsRemaining,
      timestamp: Date.now(),
    });
    return {
      success: false,
      immediate: false,
      code: 'LEAVE_LOCKED' as const,
      needs_confirmation: true,
      hands_remaining: handsRemaining,
      stay_remaining_ms: 0,
      error: handsLeftLabel(handsRemaining),
    };
  }

  /** A held leave whose seat this engine blinds off. */
  protected withdrawBlindOff(userId: string): void {
    const had = this.leaveHeldByClock.delete(userId);
    this.chipContinuity.markBlindOff(userId, false);
    // Lightning's same original sit-back transaction clears the durable flag.
    // A separate unawaited write could arrive after a later Sit Out.
    if (had && !this.isLightningAnchorNow())
      this.detachTableWork(
        'setCashSessionBlindOff',
        setCashSessionBlindOff(this.tableId, userId, false)
      );
  }

  public isClientSitOut(userId: string): boolean {
    return this.disconnectEngine.isClientSitOut(this.tableId, userId);
  }

  /**
   * POST /leave — Player leaves the table. If mid-hand, auto-fold then mark leave_pending.
   * If between hands, mark seat as left immediately.
   */
  public async leaveTable(
    userId: string,
    /**
     * CHIP CONTINUITY (2026-09-04): `forced` marks a SYSTEM exit - the admin
     * kick - which the stay clock never blocks. Everything else that reaches
     * this method (POST /leave, the horse rotator) is the player's own choice
     * and is judged by the clock, mirror first, database second.
     */
    opts: {
      forced?: boolean;
      occupancyId?: string;
      seatNumber?: number;
      admin?: AdminDepartureAuthority;
      /**
       * HIT AND RUN: the player saw "YOUR HAND COUNT IS NOT COMPLETED" and
       * chose to leave anyway; their seat is blinded off for the rest.
       */
      confirmHandCount?: boolean;
    } = {}
  ): Promise<{
    success: boolean;
    error?: string;
    immediate: boolean;
    tournament?: boolean;
    held?: boolean;
    blindOff?: boolean;
    sittingOut?: boolean;
    /** HIT AND RUN: hands still owed in profit, and whether to ask first. */
    hands_remaining?: number;
    needs_confirmation?: boolean;
    /**
     * CHIP CONTINUITY (2026-09-04): 'LEAVE_LOCKED' when the player is ahead
     * of their buy-in with stay clock remaining. `stay_remaining_ms` says how
     * long; `error` is the label the leave control shows. Nothing else.
     */
    /**
     * 'LIGHTNING_HAND_IN_PROGRESS' (2026-09-25) rides a SUCCESS with
     * `immediate: false`: the player is in a live Lightning hand, the leave
     * is recorded as a durable `leave_pending` request, and it completes on
     * the first pass after that hand is over. The same answer the mid-hand
     * leave has always given, for the same reason.
     */
    code?: 'LEAVE_LOCKED' | 'STALE_OCCUPANCY' | 'LIGHTNING_HAND_IN_PROGRESS';
    stay_remaining_ms?: number;
  }> {
    // A chair shown before the hand boundary is not left behind (SeatArrivalDisplay).
    if (this.seatArrivals.forget(userId)) {
      this.broadcastCurrentState().catch((err) =>
        reportError(err, `ServerTableEngine.${this.tableId}.seat_arrival_leave_broadcast_failed`)
      );
    }
    const weeklyMutation = this.weeklyHandPause.enterMutation();
    if (!weeklyMutation)
      return { success: false, error: 'Weekly Accounting Pause', immediate: false };
    try {
      // Capture legacy internal callers' target before joining the boundary.
      // A queued leave must not acquire the identity of a subsequent rejoin.
      const requestedPlayer = this.seatedPlayers.find((p) => p.user_id === userId);
      if (opts.occupancyId === undefined && requestedPlayer?.occupancy_id) {
        opts = {
          ...opts,
          occupancyId: requestedPlayer.occupancy_id,
          seatNumber: requestedPlayer.seat_number,
        };
      }
      const releaseSeatBoundary = await this.acquireSeatBoundary();
      try {
        // ═══════════════════════════════════════════════════════════════════════
        // LEAVE MEANS NOW, AND THE AVATAR FINISHES ITS ACTION FIRST
        // (Dan 2026-10-25, binding, replaces the 2026-08-26 all-in refusal).
        //
        // Dan: "IF A USER CLICKS LEAVE GAME, IT NEEDS TO LEAVE GAME RIGHT AWAY,
        // NOT THE NEXT HAND OR IN A COUPLE HANDS, LEAVE NOW, EVEN IF ITS IN THE
        // MIDDLE OF A HAND." And: "AVATARS SHOULD NOT LEAVE THE TABLE UNTIL
        // AFTER THEIR ACTION IS COMPLETED."
        //
        // The 2026-08-26 rule ("a player can never leave the table while they
        // are all in. they must wait for the hand to be finished") REFUSED the
        // leave, so the all-in player was sent to the lobby with the seat still
        // live and was dealt the next hand, and the hand after that. Both rules
        // are kept by splitting the player from the seat:
        //
        //   - the PLAYER leaves now: the leave is accepted and recorded as the
        //     durable departure request, every time, mid-hand included;
        //   - the SEAT finishes what it owes. A player who can still fold is
        //     folded at once (out of turn if need be, below). An all-in seat
        //     cannot fold, so it stays in the hand, is never shown as sitting
        //     out while the hand is live, and is cashed out by settlement the
        //     moment that hand is over. It is never dealt another hand.
        //
        // This sits before the roster lookup and the cash/tournament split
        // because `leaveTable` is the single chokepoint for HTTP /leave, the
        // admin kick and the horse rotator; horses and people get the same door.
        // ═══════════════════════════════════════════════════════════════════════
        const originalPlayer = this.seatedPlayers.find((p) => p.user_id === userId);
        const scoped = opts.occupancyId !== undefined || opts.seatNumber !== undefined;
        const stale = () => ({
          success: false,
          immediate: false,
          code: 'STALE_OCCUPANCY' as const,
          error: 'This Request Belongs To A Previous Seat.',
        });
        if (
          scoped &&
          (typeof opts.occupancyId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              opts.occupancyId
            ) ||
            !Number.isInteger(opts.seatNumber) ||
            (originalPlayer &&
              (originalPlayer.occupancy_id !== opts.occupancyId ||
                originalPlayer.seat_number !== opts.seatNumber)))
        )
          return stale();

        const liveHand = this.handController?.getState();
        const liveSelf = liveHand?.players.find((p) => p.user_id === userId);
        const leavingWhileAllIn = Boolean(liveSelf?.is_all_in && !liveSelf.is_folded);
        if (leavingWhileAllIn) {
          console.log(
            `[ServerTableEngine:${this.tableId}] ${userId} leaving while all-in - the seat finishes the hand, then cashes out`
          );
        }

        if (opts.admin) {
          if (!opts.forced || !scoped) return stale();
          try {
            await requestSeatDeparture(
              userId,
              this.tableId,
              opts.seatNumber!,
              opts.occupancyId!,
              'forced',
              opts.admin
            );
          } catch {
            return {
              success: false,
              immediate: false,
              error: 'Could Not Confirm The Administrative Request. Please Try Again.',
            };
          }
          if (
            this.seatedPlayers.some(
              (p) => p.user_id === userId && p.occupancy_id !== opts.occupancyId
            )
          )
            return stale();
        }

        const player = this.seatedPlayers.find((p) => p.user_id === userId);
        if (!player) {
          if (scoped) {
            if (liveSelf)
              return {
                success: false,
                immediate: false,
                error: 'Your Hand Must Finish Before Cashout.',
              };
            // A bound reserved-seat departure is completed by this engine.
            // Never refresh its identity from a newly occupied seat.
            while (this.postHandTasksPromise) {
              const pending = this.postHandTasksPromise;
              await pending;
              if (this.postHandTasksPromise === pending) break;
            }
            if (this.isTournamentTable()) return stale();
            // A reserved seat can be absent from the in-memory roster. Do
            // not let that fallback bypass the Horse profit floor. Wait for
            // its actual roster/session to be available before cashing it out.
            if (
              !opts.forced &&
              horseCashGameAllowed(this.tableInfo ?? {}, Date.now()) &&
              this.tableInfo?.game_variant === 'plo5' &&
              Number(this.tableInfo.small_blind) === 2 &&
              Number(this.tableInfo.big_blind) === 5
            ) {
              try {
                const { data: profile, error } = await supabase
                  .from('profiles')
                  .select('is_horse')
                  .eq('id', userId)
                  .maybeSingle();
                if (
                  error ||
                  !profile ||
                  (profile.is_horse !== null && typeof profile.is_horse !== 'boolean') ||
                  profile.is_horse === true
                ) {
                  recordHorsePlo5Departure('unverified_roster');
                  return {
                    success: false,
                    immediate: false,
                    error: 'The Session Could Not Be Verified. Please Retry.',
                  };
                }
              } catch {
                recordHorsePlo5Departure('unverified_roster');
                return {
                  success: false,
                  immediate: false,
                  error: 'The Session Could Not Be Verified. Please Retry.',
                };
              }
            }
            const replacement = this.seatedPlayers.find((p) => p.user_id === userId);
            if (
              replacement &&
              (replacement.occupancy_id !== opts.occupancyId ||
                replacement.seat_number !== opts.seatNumber)
            )
              return stale();
            const out: { locked: number | null; failed: string | null; lightning: boolean } = {
              locked: null,
              failed: null,
              lightning: false,
            };
            await atomicCashout(userId, this.tableId, opts.seatNumber!, {
              occupancyId: opts.occupancyId,
              leaveMode: opts.forced ? 'forced' : 'voluntary',
              onLocked: (ms) => {
                out.locked = ms;
              },
              onFailed: (message) => {
                out.failed = message;
              },
              onLightningHandInProgress: () => {
                out.lightning = true;
              },
            });
            if (out.lightning)
              return this.queueDepartureBehindLightningHand(
                userId,
                opts.seatNumber!,
                opts.occupancyId!,
                opts.forced ? 'forced' : 'voluntary',
                opts.admin
              );
            if (out.locked !== null) {
              // HIT AND RUN: the database still holds hands owed in profit.
              const hands = this.chipContinuity.leaveLock(userId, Infinity).handsRemaining;
              return {
                success: false,
                immediate: false,
                code: 'LEAVE_LOCKED',
                needs_confirmation: true,
                hands_remaining: hands,
                stay_remaining_ms: out.locked,
                error: hands > 0 ? handsLeftLabel(hands) : leaveLabel(out.locked),
              };
            }
            if (out.failed !== null)
              return {
                success: false,
                immediate: false,
                error: 'The Cashout Was Not Confirmed. Please Try Again.',
              };
            return { success: true, immediate: true };
          }

          // Without the original occupancy, a delayed internal request could
          // target a replacement seat. Neither a fresh lookup nor a browser
          // handoff can establish that the requested cashout committed.
          return {
            success: false,
            immediate: false,
            code: 'STALE_OCCUPANCY',
            error: 'Original Seat Identity Is Required. Please Refresh The Table.',
          };
        }

        if (this.isTournamentTable()) {
          // In tournaments, leaving the table NEVER cashes out or clears the seat.
          // The player is auto-folded if mid-hand, marked sitting_out in table_seats
          // and disconnectEngine, and continues to be dealt in / blinded out until
          // they return and sit down or run out of chips.
          if (!player.occupancy_id)
            return {
              success: false,
              immediate: false,
              error: 'Your Seat Identity Could Not Be Verified.',
            };
          const releaseInputFence = this.fenceLeaveInput(userId);
          try {
            if (!opts.admin)
              await requestSeatDeparture(
                userId,
                this.tableId,
                player.seat_number,
                player.occupancy_id,
                opts.forced ? 'forced' : 'voluntary'
              );
          } catch {
            releaseInputFence();
            return {
              success: false,
              immediate: false,
              error: 'Could Not Confirm Your Leave Request. Please Try Again.',
            };
          }
          if (
            this.seatedPlayers.some(
              (p) => p.user_id === userId && p.occupancy_id !== player.occupancy_id
            )
          )
            return stale();
          // Fold now (out of turn if need be); the sit-out is applied only once
          // this seat has nothing left to do in the live hand (see foldLeaverNow).
          this.sitOutLeaver(userId, this.foldLeaverNow(userId));
          /* The other devices have to be told here too (2026-09-05). The cash
         mid-hand branch below re-broadcasts and this one did not, so a
         tournament player who sat out from one device left every other client -
         including their own second screen - holding a snapshot in which they
         were still active. The seat legitimately stays theirs (a tournament
         sit-out is blinded off by design); what changes is that everyone can
         now see that it is sitting out. */
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
          return { success: true, immediate: true, tournament: true };
        }

        // Owner November 2: a forbidden cash game must release its Horses;
        // the older profit preference cannot keep them playing banned stakes.
        // Normal occupancy, settlement and atomic cashout checks still apply.
        // Owner 2026-10-29: a Horse in 2/5 PLO5 does not voluntarily
        // rack up below 3.5 buy-ins of PROFIT. This shared door covers the
        // rotator, Stable Hand yields and tournament-driven departures alike.
        // System eviction/closure remains available; no player money is locked
        // in the database. Reloads belong to the session cost, never profit.
        if (
          !opts.forced &&
          player.is_horse === true &&
          horseCashGameAllowed(this.tableInfo ?? {}, Date.now()) &&
          this.tableInfo?.game_variant === 'plo5' &&
          Number(this.tableInfo.small_blind) === 2 &&
          Number(this.tableInfo.big_blind) === 5
        ) {
          const held = {
            success: false,
            immediate: false,
            error: 'Continue Playing Until Session Profit Reaches 3.5 Buy-Ins.',
          };
          // The roster contains the previous settlement during a hand. Never
          // book that old win while the current pot can still change it.
          if (liveSelf) {
            recordHorsePlo5Departure('in_hand');
            return held;
          }
          try {
            const { data: session, error } = await supabase
              .from('cash_player_session')
              .select('baseline')
              .eq('player_id', userId)
              .eq('table_id', this.tableId)
              .is('closed_at', null)
              .maybeSingle();
            const invested = Number(session?.baseline);
            const stack = Number(player.stack);
            // Integer chip cents keep the exact threshold inclusive. Unknown
            // cost is a reason to stay, never permission to guess a profit.
            if (error || !Number.isFinite(invested) || invested <= 0 || !Number.isFinite(stack)) {
              recordHorsePlo5Departure('unknown_investment');
              return held;
            }
            // A hand can start during the investment read. Its hold is not
            // evidence of a settled below-profit decision.
            if (this.handController?.getState().players.some((p) => p.user_id === userId)) {
              recordHorsePlo5Departure('in_hand');
              return held;
            }
            if (Math.round(stack * 100) * 2 < Math.round(invested * 100) * 9) {
              recordHorsePlo5Departure('below_profit_floor');
              return held;
            }
          } catch (err) {
            recordHorsePlo5Departure('unknown_investment');
            reportError(err, 'HorseCashDeparture.sessionRead');
            return held;
          }
          if (this.seatedPlayers.find((p) => p.user_id === userId) !== player) return stale();
          if (this.handController?.getState().players.some((p) => p.user_id === userId)) {
            recordHorsePlo5Departure('in_hand');
            return held;
          }
          recordHorsePlo5Departure('eligible');
        }

        // ═══════════════════════════════════════════════════════════════════════
        // CHIP CONTINUITY (Operation Table Stakes, Slice 0 - OPORD 1.3 s6.4, I5).
        //
        // A cash player ahead of the money they put in stays seated until the
        // stay clock reaches zero. This is the synchronous answer from the
        // engine's mirror of cash_player_session; the database asks the same
        // question again under the seat lock inside atomic_seat_cashout_locked
        // (p_leave_mode = 'voluntary'), so a stale mirror cannot let anyone out
        // and a forged cash-out cannot get past the door either (A0.16).
        //
        // Mid-hand the mirror holds the state as of the last settlement - the
        // roster stack is the pre-hand stack - which is the only honest number
        // before the pot is awarded. The settlement re-check covers the rest.
        //
        // The label is the ONLY copy: "Leave Available In M:SS". No reason, no
        // essay, no forbidden words (section 6.1).
        // ═══════════════════════════════════════════════════════════════════════
        // HIT AND RUN (owner 2026-11-06): the mirror says hands are still
        // owed in profit. Ask first; a confirmed leave is blinded off. A
        // Lightning anchor's count moves at every Lightning settlement (a
        // database trigger), which this engine's mirror does not see, so it
        // is read fresh first.
        if (!opts.forced && this.isLightningAnchorNow()) {
          await this.chipContinuity.evaluate([
            { user_id: userId, active: this.isContinuityActive(userId) },
          ]);
        }
        if (!opts.forced) {
          const lock = this.chipContinuity.leaveLock(
            userId,
            this.handCountStack(userId, player.stack)
          );
          if (lock.locked) {
            if (this.leaveHeldByClock.has(userId))
              return this.holdLockedLeave(userId, lock.handsRemaining);
            if (opts.confirmHandCount !== true) {
              console.log(
                `[ServerTableEngine:${this.tableId}] leave for ${userId} needs confirmation - ${lock.handsRemaining} hands owed in profit`
              );
              return this.handCountConfirmationRequired(userId, lock.handsRemaining);
            }
            return this.holdLockedLeave(userId, lock.handsRemaining);
          }
        }

        // Phase X5 (2026-04-29) — Bible V8 §1.16 seat_left discrete event so
        // every connected client (including spectators) can re-render the
        // empty seat without diffing the next state snapshot.
        // CHIP CONTINUITY (2026-09-04): emitted only once the seat has actually
        // left - immediately on the mid-hand path (the player is folded out and
        // the seat is out of play), and AFTER the database has accepted the
        // cash-out on the between-hands path. It used to go out before the
        // cash-out, so a refusal at the door left every client showing an empty
        // chair with a player still in it.
        const emitSeatLeft = () =>
          this.hub?.emitEvent(this.tableId, {
            type: 'seat_left',
            table_id: this.tableId,
            seat: player.seat_number,
            user_id: userId,
            mid_hand: this.handController !== null,
            timestamp: Date.now(),
          });

        // Dan 2026-08-25, BINDING: "LEAVE TABLE SHOULD ALWAYS OVERRIDE ANYTHING
        // ELSE... LEAVE TABLE IS LIKE THE RESET BUTTON, CLEARS EVERYTHING FROM THAT
        // TABLE." And: "if you are SITTING OUT but click LEAVE TABLE, it doesn't
        // leave the table, it silently fails."
        //
        // THE BUG WAS THIS BRANCH. It asked "is a hand running AT THIS TABLE", not
        // "is THIS PLAYER in that hand". A sitting-out player is excluded from the
        // deal, so they took the mid-hand path anyway: the auto-fold was skipped
        // (there is no enginePlayer for them), and the seat was merely flagged
        // leave_pending. That flag is only ever processed by processLeavePending at
        // SETTLEMENT — so if no hand completed afterwards (the table dropped below
        // the minimum to deal, or the hand died on the safety timeout, which skips
        // settlement) the row was never touched again. The player was gone from the
        // UI, still in the seat, chips still on the table. It could sit like that
        // forever, and nothing swept it.
        //
        // Every participant in this live hand waits for settlement, including a
        // folded player. Folding removes winning eligibility, not the committed
        // contribution or the need to persist the final stack. A player who was
        // not dealt into this hand can still leave immediately.
        const handState = this.handController?.getState();
        const playerInLiveHand = handState?.players.find((p) => p.user_id === userId);

        if (this.handController !== null && playerInLiveHand) {
          // A deferred acknowledgement requires a durable request for this exact
          // occupancy. Database refusal must reach the caller before success events.
          if (!player.occupancy_id)
            return {
              success: false,
              immediate: false,
              error: 'Your Seat Identity Could Not Be Verified.',
            };
          const releaseInputFence = this.fenceLeaveInput(userId);
          try {
            if (!opts.admin)
              await requestSeatDeparture(
                userId,
                this.tableId,
                player.seat_number,
                player.occupancy_id,
                opts.forced ? 'forced' : 'voluntary'
              );
          } catch {
            releaseInputFence();
            return {
              success: false,
              immediate: false,
              error: 'Could Not Confirm Your Leave Request. Please Try Again.',
            };
          }
          if (
            this.seatedPlayers.some(
              (p) => p.user_id === userId && p.occupancy_id !== player.occupancy_id
            )
          )
            return stale();
          // The hand may finish while the database acknowledges the request.
          // foldLeaverNow reads the CURRENT controller, never the snapshot above.
          const stillLive = this.foldLeaverNow(userId);

          emitSeatLeft();
          // CHIP CONTINUITY: a forced (kick) exit must not be judged by the clock
          // when settlement processes the leave_pending seat.

          // Out of the next deal. Applied now only if this seat's part in the
          // live hand is over; an all-in seat is sat out at settlement instead,
          // so watchers never see it go grey while its hand is still running.
          this.sitOutLeaver(userId, stillLive);

          /* THE OTHER DEVICES HAVE TO BE TOLD (Dan 2026-09-05). This branch emitted
         `seat_left` and then stopped: no state re-broadcast, so every connected
         client kept the snapshot in which this player was still in the hand.
         Between-hands leaves have always re-broadcast (see both calls below);
         the deferred path is the one a player actually hits when they leave
         mid-hand, and it was the silent one. */
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());

          return { success: true, immediate: false };
        } else if (
          this.inCompletionPresentation(userId) &&
          player.occupancy_id &&
          !opts.forced &&
          !opts.admin
        ) {
          // A SEAT STAYS UNTIL ITS POT HAS BEEN PUSHED (2026-11-15): see
          // completionPresentation. The leave is accepted and durable now; the
          // chair, and the pot flying to it, stay until the hold ends. The hold
          // is recorded BEFORE the durable write, so a settlement sweep that
          // reads the new leave_pending row can never cash this seat out early.
          const presentation = this.completionPresentation;
          presentation?.deferred.set(userId, { occupancyId: player.occupancy_id, written: false });
          // And no seat move may carry it away while the request is in flight.
          // Undone below only if THIS call added it: settlement may hold it too.
          const addedHold = !this.heldDepartures.has(player.occupancy_id);
          this.noteHeldDeparture(userId, player.occupancy_id);
          try {
            await requestSeatDeparture(
              userId,
              this.tableId,
              player.seat_number,
              player.occupancy_id,
              'voluntary'
            );
          } catch {
            presentation?.deferred.delete(userId);
            if (addedHold) this.heldDepartures.delete(player.occupancy_id);
            return {
              success: false,
              immediate: false,
              error: 'Could Not Confirm Your Leave Request. Please Try Again.',
            };
          }
          if (
            this.seatedPlayers.some(
              (p) => p.user_id === userId && p.occupancy_id !== player.occupancy_id
            )
          ) {
            presentation?.deferred.delete(userId);
            if (addedHold) this.heldDepartures.delete(player.occupancy_id);
            return stale();
          }
          player.leave_pending = true;
          const entry = presentation?.deferred.get(userId);
          if (entry) entry.written = true;
          if (this.completionPresentation !== presentation || !presentation) {
            // The hold ended while the request was being written.
            this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
          }
          console.log(
            `[ServerTableEngine:${this.tableId}] ${userId} leaving while the hand they played is still being presented - the seat stays until the pot is pushed, then cashes out`
          );
          return { success: true, immediate: false };
        } else {
          // Between hands: remove immediately via atomic cashout.
          // AUDIT FIX 2026-07-19: the hand controller is nulled at HAND_COMPLETE
          // BEFORE postHandTasks (which commits the accepted hand) finishes. A leave arriving
          // in that window would take this branch and cash out the STALE pre-hand
          // seat stack — the pot won vanishes (or a bust is refunded). Wait for any
          // in-flight settlement to persist the final stack first.
          // CHIP CONTINUITY (2026-09-04): the answer to POST /leave IS the
          // database's answer. This used to reply `success: true` and cash out in
          // the background; when the door refused (mirror empty after a restart,
          // a settlement landing between the check and the cash-out) the client
          // had already navigated away from a seat still holding its chips. Now
          // the cash-out is awaited, a refusal is returned as a refusal, and the
          // seat_left event follows the money, not the request.
          //
          // Voluntary leaves go through atomicCashoutVoluntary (the clock-guarded
          // door). A forced exit (admin kick) goes through atomicCashout with
          // leaveMode 'forced': a system exit the clock never blocks, which still
          // closes the session and writes the rejoin floor.
          //
          // There is NO markSeatAsLeft fallback on either path any more - it is the
          // same RPC and would fail for the same reason, and the old fallback then
          // tore down the player's engine registrations while they were still in
          // the chair.
          while (this.postHandTasksPromise) {
            // Settlement can append its stack/bank tasks while this leave is
            // waiting. Re-read the barrier before spending the seat balance.
            const pending = this.postHandTasksPromise;
            await pending;
            if (this.postHandTasksPromise === pending) break;
          }

          /* A SEAT WHOSE CHIPS ARE IN A LIVE LIGHTNING HAND IS NOT CASHED OUT
           (Lightning Phase 6 remediation, 2026-10-01). Its stack is out at
           another table's hand until that hand settles, so the leave is
           recorded as the durable leave_pending request - exactly what the
           database's own refusal (LIGHTNING_HAND_IN_PROGRESS) leads to below -
           and the existing sweep cashes it out once the hand has settled.
           Asked first, rather than learned from a refused cash-out. If the
           question cannot be answered the cash-out is attempted as before
           and the database guard still decides. */
          if (player.occupancy_id && (await this.inLiveLightningHand(userId))) {
            return this.queueDepartureBehindLightningHand(
              userId,
              player.seat_number,
              player.occupancy_id,
              opts.forced ? 'forced' : 'voluntary',
              opts.admin
            );
          }

          const teardown = () => {
            if (
              this.seatedPlayers.some(
                (p) => p.user_id === userId && p.occupancy_id !== player.occupancy_id
              )
            )
              return false;
            this.disconnectEngine.unregisterPlayer(this.tableId, userId);
            this.forgetTimeBank(userId);
            this.straddleEngine.removePlayer(this.tableId, userId);
            this.preActionEngine.removePlayer(this.tableId, userId);
            this.leaveHeldByClock.delete(userId);
            this.chipContinuity.forget(userId);
            this.lastAddOnAdjustedByUser.delete(userId);
            this.seatedPlayers = this.seatedPlayers.filter(
              (p) => p.user_id !== userId || p.occupancy_id !== player.occupancy_id
            );
            return true;
          };

          if (opts.forced) {
            const out: { failed: string | null; lightning: boolean } = {
              failed: null,
              lightning: false,
            };
            await atomicCashout(userId, this.tableId, player.seat_number, {
              occupancyId: player.occupancy_id,
              leaveMode: 'forced',
              onFailed: (m) => {
                out.failed = m;
              },
              onLightningHandInProgress: () => {
                out.lightning = true;
              },
            });
            if (out.lightning) {
              // atomicCashout refuses before the RPC without an occupancy, so
              // this cannot be reached without one; the guard keeps a refused
              // exit from ever falling through to the success path below.
              if (!player.occupancy_id)
                return {
                  success: false,
                  error:
                    'Could Not Remove The Player Right Now. Their Chips Are Still In The Seat.',
                  immediate: false,
                };
              return this.queueDepartureBehindLightningHand(
                userId,
                player.seat_number,
                player.occupancy_id,
                'forced',
                opts.admin
              );
            }
            if (out.failed !== null) {
              console.warn(
                `[ServerTableEngine:${this.tableId}] forced cash-out failed for ${userId} - seat preserved: ${out.failed}`
              );
              return {
                success: false,
                error: 'Could Not Remove The Player Right Now. Their Chips Are Still In The Seat.',
                immediate: false,
              };
            }
            console.log(
              `[ServerTableEngine:${this.tableId}] Player ${userId} removed (forced, between hands)`
            );
            if (teardown()) {
              emitSeatLeft();
              this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
              this.wakeClusterGame('seat_left');
            }
            return { success: true, immediate: true };
          }

          const res = await atomicCashoutVoluntary(
            userId,
            this.tableId,
            player.seat_number,
            player.occupancy_id
          );
          if (res.ok) {
            console.log(
              `[ServerTableEngine:${this.tableId}] Player ${userId} left table immediately (between hands)`
            );
            if (teardown()) {
              emitSeatLeft();
              this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
              this.wakeClusterGame('seat_left');
            }
            return { success: true, immediate: true };
          }
          if (res.code === 'LIGHTNING_HAND_IN_PROGRESS' && player.occupancy_id) {
            return this.queueDepartureBehindLightningHand(
              userId,
              player.seat_number,
              player.occupancy_id,
              'voluntary'
            );
          }
          if (res.code === 'LEAVE_LOCKED') {
            // The mirror was behind the database (empty after a restart, or a
            // settlement landed between the check above and the door). The
            // player is still seated, still in; the mirror adopts the
            // database's count and the same hit-and-run choice applies.
            this.chipContinuity.noteRefusal(userId, res.stayRemainingMs);
            await this.chipContinuity.evaluate([
              { user_id: userId, active: this.isContinuityActive(userId) },
            ]);
            const hands = Math.max(
              1,
              this.chipContinuity.leaveLock(userId, this.handCountStack(userId, player.stack))
                .handsRemaining
            );
            console.log(
              `[ServerTableEngine:${this.tableId}] leave refused at the door for ${userId} - ${hands} hands owed in profit`
            );
            if (opts.confirmHandCount !== true)
              return this.handCountConfirmationRequired(userId, hands);
            return this.holdLockedLeave(userId, hands);
          }
          // Transport or database failure: the seat is untouched (one transaction)
          // and the player can try again. Nothing to tear down, because nothing left.
          console.warn(
            `[ServerTableEngine:${this.tableId}] voluntary cash-out failed for ${userId} - seat preserved: ${'message' in res ? res.message : res.code}`
          );
          return {
            success: false,
            error:
              'Could Not Leave The Table Right Now. Your Chips Are Still In Your Seat. Please Try Again.',
            immediate: false,
          };
        }
      } finally {
        releaseSeatBoundary();
      }
    } finally {
      weeklyMutation();
    }
  }

  /**
   * A LEAVE BEHIND A LIGHTNING HAND IS QUEUED, NEVER DROPPED AND NEVER FATAL
   * (Lightning 2.0 Phase 5 remediation, 2026-09-25).
   *
   * The database refuses any change to a seat's stack or `left_at` while the
   * player is in a live Lightning hand (LIGHTNING_HAND_IN_PROGRESS), and the
   * refusal rolled the whole cash-out back: nothing was paid, the seat is as
   * it was. The leave is not refused, only deferred - so it is recorded as the
   * durable `leave_pending` request the mid-hand path already writes, and the
   * client is told exactly what the mid-hand path tells it: accepted, not yet
   * immediate. The request outlives this process, and the next pass of
   * whichever loop the table is in completes it (`prepareNextHand`'s sweep,
   * or `sweepQueuedLeaves` for a quiet table), through the same
   * one-transaction, occupancy-keyed cash-out - which is what makes a retry
   * unable to pay twice.
   *
   * An administrator's departure was already recorded durably, with its
   * authority, before the cash-out was attempted, so it is not requested
   * again here.
   */
  /**
   * Is this player's seat anchoring a live Lightning hand right now
   * (fn_lightning_player_live_hand for this table's Cluster)? Only a cash
   * table in a Cluster can anchor one; a question that cannot be answered is
   * "no", which leaves the decision to the database guard on the cash-out.
   */
  protected async inLiveLightningHand(userId: string): Promise<boolean> {
    const clusterId = this.tableInfo?.cluster_id;
    if (this.isTournamentTable() || typeof clusterId !== 'string' || !clusterId) return false;
    try {
      return (await lightningPlayerLiveHand(userId, clusterId)) !== null;
    } catch {
      return false;
    }
  }

  /** HIT AND RUN: a held Lightning leave whose hands are played, behind its live hand. */
  protected async deferHeldLightningLeave(
    userId: string,
    seatNumber: number,
    occupancyId: string
  ): Promise<unknown> {
    return this.queueDepartureBehindLightningHand(userId, seatNumber, occupancyId, 'voluntary');
  }

  private async queueDepartureBehindLightningHand(
    userId: string,
    seatNumber: number,
    occupancyId: string,
    leaveMode: 'voluntary' | 'forced',
    admin?: AdminDepartureAuthority
  ): Promise<{
    success: boolean;
    error?: string;
    immediate: boolean;
    code?: 'LIGHTNING_HAND_IN_PROGRESS';
  }> {
    if (!admin) {
      try {
        await requestSeatDeparture(userId, this.tableId, seatNumber, occupancyId, leaveMode);
      } catch {
        return {
          success: false,
          immediate: false,
          error: 'Could Not Confirm Your Leave Request. Please Try Again.',
        };
      }
    }
    const seat = this.seatedPlayers.find(
      (p) => p.user_id === userId && p.occupancy_id === occupancyId
    );
    this.noteLightningDeferredLeave(userId, occupancyId);
    if (seat) {
      seat.leave_pending = true;
      // Out of this table's deal until the cash-out lands, as a mid-hand
      // leaver is.
      this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
    }
    console.log(
      `[ServerTableEngine:${this.tableId}] leave for ${userId} queued behind a live Lightning hand ` +
        '- completes on the first pass after it'
    );
    this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
    return { success: true, immediate: false, code: 'LIGHTNING_HAND_IN_PROGRESS' };
  }

  /**
   * LIGHTNING POOL VPIP FLOOR EVICTION (between hands only, 100% atomic).
   *
   * Called by LightningPoolVpipDoor once LightningPoolVpipJudge confirms that
   * a Lightning pool participant (human or Horse identically) exhausted their
   * post-warning grace while still below the pool's VPIP floor.
   *
   * Guarantees:
   *   - Never mutates during maintenance freeze or weekly accounting pause.
   *   - Never evicts mid-hand (checks physical live hand, inLiveLightningHand,
   *     and atomic_seat_cashout_locked's own LIGHTNING_HAND_IN_PROGRESS guard).
   *   - Scoped to the exact original occupancy so a replacement seat is never
   *     touched.
   *   - Uses the single atomicCashout door on leaveMode 'vpip_evicted',
   *     returning 100% of chips to the player's wallet and writing the
   *     standard nit_game_vpip seat_left event.
   */
  public async evictForLightningVpip(
    userId: string,
    opts: {
      occupancyId: string;
      seatNumber: number;
      vpip: number;
      required: number;
      hands: number;
    }
  ): Promise<'evicted' | 'deferred' | 'not_seated' | 'failed'> {
    if (this.isTournamentTable() || isMaintenanceFrozen() || !this.lifecycleCanMutate()) {
      return 'deferred';
    }
    const weeklyMutation = this.weeklyHandPause.enterMutation();
    if (!weeklyMutation) return 'deferred';
    try {
      const releaseSeatBoundary = await this.acquireSeatBoundary();
      try {
        while (this.postHandTasksPromise) {
          const pending = this.postHandTasksPromise;
          await pending;
          if (this.postHandTasksPromise === pending) break;
        }
        if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) {
          return 'deferred';
        }
        const seated = this.seatedPlayers.find(
          (p) =>
            p.user_id === userId &&
            p.occupancy_id === opts.occupancyId &&
            p.seat_number === opts.seatNumber
        );
        if (!seated) return 'not_seated';

        const liveSelf = this.handController?.getState().players.find((p) => p.user_id === userId);
        if (liveSelf) return 'deferred';
        if (await this.inLiveLightningHand(userId)) return 'deferred';

        const out: { failed: string | null; lightning: boolean } = {
          failed: null,
          lightning: false,
        };
        await atomicCashout(userId, this.tableId, seated.seat_number, {
          occupancyId: seated.occupancy_id,
          leaveMode: 'vpip_evicted' as const,
          onFailed: (m) => {
            out.failed = m;
          },
          onLightningHandInProgress: () => {
            out.lightning = true;
          },
        });
        if (out.lightning) return 'deferred';
        if (out.failed !== null) {
          console.warn(
            `[ServerTableEngine:${this.tableId}] Lightning VPIP cash-out failed for ${userId} - seat preserved: ${out.failed}`
          );
          return 'failed';
        }
        if (
          this.seatedPlayers.some(
            (p) => p.user_id === userId && p.occupancy_id !== seated.occupancy_id
          )
        ) {
          return 'evicted';
        }
        console.log(
          `[ServerTableEngine:${this.tableId}] Lightning VPIP floor: evicted ${userId} ` +
            `(${opts.vpip}% over ${opts.hands} hands < ${opts.required}% floor)`
        );
        this.hub?.emitEvent(this.tableId, {
          type: 'seat_left',
          table_id: this.tableId,
          seat: seated.seat_number,
          user_id: userId,
          mid_hand: false,
          reason: 'nit_game_vpip',
          timestamp: Date.now(),
        });
        this.disconnectEngine.unregisterPlayer(this.tableId, userId);
        this.forgetTimeBank(userId);
        this.straddleEngine.removePlayer(this.tableId, userId);
        this.preActionEngine.removePlayer(this.tableId, userId);
        this.leaveHeldByClock.delete(userId);
        this.chipContinuity.forget(userId);
        this.lastAddOnAdjustedByUser.delete(userId);
        this.seatedPlayers = this.seatedPlayers.filter(
          (p) => p.user_id !== userId || p.occupancy_id !== seated.occupancy_id
        );
        this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
        this.wakeClusterGame('seat_left');
        return 'evicted';
      } finally {
        releaseSeatBoundary();
      }
    } finally {
      weeklyMutation();
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // Bible V8 §6.17: ADMIN PAUSE / MAINTENANCE LOCK
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * POST /admin/pause — Bible V8 §6.17: Admin pause. Current hand finishes, then no new hands.
   */
  protected override async closeOperatorCashAtBoundary(): Promise<void> {
    const command = this.operatorCloseRequest;
    if (!command || this.isTournamentTable() || !this.isBetweenHands()) return;
    const roster = await loadSeatedPlayers(this.tableId);
    if (!this.lifecycleCanMutate() || !this.isBetweenHands()) return;
    this.adoptSeatRoster(roster);
    for (const seat of [...this.seatedPlayers]) {
      const answer = await this.leaveTable(seat.user_id, {
        forced: true,
        occupancyId: seat.occupancy_id,
        seatNumber: seat.seat_number,
        admin: {
          actorId: command.actor_id,
          clubId: this.tableInfo!.club_id,
          reason: command.reason,
        },
      });
      if (!answer.success || !answer.immediate) return;
    }
    const { data, error } = await supabase.rpc('fn_ca_operator_finish_cash_close', {
      p_table_id: this.tableId,
      p_operation_id: command.operation_id,
    });
    if (error) throw new Error('operator_cash_close_outcome_unknown');
    // stop() joins this dealer loop. Fence it now, then let this boundary
    // return so teardown can join the original loop without awaiting itself.
    if (data === true)
      void this.stop().catch((error) => reportError(error, 'operator_cash_close_stop_failed'));
  }

  public adminPause(reason?: string): { success: boolean } {
    this.adminPauseLock = true;
    console.log(
      `[ServerTableEngine:${this.tableId}] Admin pause activated${reason ? `: ${reason}` : ''}`
    );
    // Phase X5 (2026-04-29) — Bible V8 §1.16 table_paused discrete event so
    // clients can render the paused-overlay + suppress the action timer.
    this.hub?.emitEvent(this.tableId, {
      type: 'table_paused',
      table_id: this.tableId,
      reason: reason ?? null,
      timestamp: Date.now(),
    });
    return { success: true };
  }

  /**
   * POST /admin/resume — Bible V8 §6.17: Resume dealing after admin pause.
   */
  public adminResume(): { success: boolean } {
    this.adminPauseLock = false;
    // Clearing the operator's request cannot announce or transition a resume
    // while a different owner still holds this table.
    if (this.isNextHandPaused() || this.handForHandPaused) return { success: true };
    if (this.tableFSM.state === 'paused') {
      this.tableFSM.transition('running');
    }
    console.log(`[ServerTableEngine:${this.tableId}] Admin resume - dealing will continue`);
    // Phase X5 (2026-04-29) — Bible V8 §1.16 table_resumed discrete event.
    this.hub?.emitEvent(this.tableId, {
      type: 'table_resumed',
      table_id: this.tableId,
      timestamp: Date.now(),
    });
    return { success: true };
  }

  /**
   * POST /admin/maintenance — Bible V8 §6.17: Full maintenance lock. No hands, no new joins.
   */
  public setMaintenanceLock(locked: boolean): { success: boolean } {
    this.maintenanceLock = locked;
    if (locked && this.tableFSM.state === 'running') {
      this.tableFSM.transition('paused');
    } else if (
      !locked &&
      !this.isNextHandPaused() &&
      !this.handForHandPaused &&
      this.tableFSM.state === 'paused'
    ) {
      this.tableFSM.transition('running');
    }
    console.log(`[ServerTableEngine:${this.tableId}] Maintenance lock: ${locked}`);
    return { success: true };
  }

  /**
   * Bible V8 §4.2: Register a new player as waiting-for-BB.
   * Called when a player sits down at a table with wait_for_big_blind enabled.
   * The player cannot play until the BB position rotates to their seat.
   */
  public registerWaitForBB(userId: string, postWhenClear = false): void {
    // Dan 2026-08-26, binding: "Every single player needs to either wait for
    // the BB or post when entering a cash game... no free hands or coming in
    // behind the blinds."
    //
    // So this set means what its name says again. A player registered here is
    // NOT dealt in until either the big blind reaches their seat or they call
    // POST /post-bb and pay it. Between 2026-08-25 and 2026-08-26 it meant
    // almost nothing - the dealing loop released every waiter on the next tick,
    // free - and that is the behaviour being reversed.
    //
    // EVERY cash new-joiner is registered, whatever `wait_for_big_blind` says.
    // The flag used to gate this call, so a host who set it false skipped
    // registration entirely, which skipped the wait AND the hold-out that
    // enforces "CASH GAME PLAYERS CAN NEVER BE DEALT INTO THE SMALL BLIND". A
    // table setting must not be able to switch off a house rule.
    if (!this.isTournamentTable()) {
      this.waitingForBB.add(userId);
      // Dan 2026-08-30: and write it down. A Set on this process does not
      // survive the deploy that happens on every push to server/**, and a hold
      // that evaporates hands the player a free hand AND the button. See
      // persistEntryHold().
      if (postWhenClear) this.postBBWhenClear.add(userId);
      this.persistEntryHold(userId, {
        hold: 'waiting',
        ...(postWhenClear ? { agreed: true } : {}),
      });
    }
  }

  /**
   * Tournament arrivals never owe an entry post (owner correction 2026-10-27).
   * A moved or newly registered player pays only the natural blinds/antes.
   * In particular, receiving the button creates no big-blind debt. Heads-up
   * button/SB and legal SB arrivals still post through the normal rotation.
   * Drop any legacy marker instead of carrying it into a later hand.
   */
  protected noteTournamentArrival(_seatNumber: number, userId: string): void {
    if (!this.isTournamentTable()) return;
    this.mustPostBB.delete(userId);
  }

  /**
   * Bible V8 §4.2: Player opts to "Post BB" to enter immediately.
   *
   * Dan 2026-08-26, binding: a cash entrant either waits for the big blind or
   * posts. This is the POST half, and it is a real product path again - the
   * overlay on TablePage offers it. It bills a LIVE BIG BLIND ONLY, via
   * postingBBToEnter -> bbOnlyPosts. No dead small blind: that is owed by a
   * player returning from sit-out who MISSED blinds, which is a different debt
   * and a different set (returningFromSitout).
   *
   * Two refusals stay, and neither may be bought:
   *   - the seat the small blind is about to reach ("CASH GAME PLAYERS CAN
   *     NEVER BE DEALT INTO THE SMALL BLIND")
   *   - the seat the button is about to reach ("NEW PLAYERS NEVER GET THE
   *     BUTTON WHEN SITTING DOWN")
   * Posting is a way past the WAIT, not past a house rule.
   *
   * Dan 2026-08-29: a positional refusal is no longer the END of the answer.
   * It is DEFERRED — the agreement is held in `postBBWhenClear` and the
   * dealing loop replays it once the seat clears. See that field. The two
   * rules above are untouched: the post still does not happen from either
   * seat, on this call or any later one. `deferred` is how the caller tells
   * "held, nothing more to do" apart from "posted now".
   */
  public postBBToEnter(userId: string): {
    success: boolean;
    error?: string;
    deferred?: boolean;
  } {
    if (this.weeklyHandPause.held()) return { success: false, error: 'Weekly Accounting Pause' };
    if (!this.waitingForBB.has(userId)) {
      // RACE FIX 2026-08-27: mid-hand joiner not registered yet — see helper.
      if (this.queuePostToEnter(userId)) return { success: true };
      // A standing agreement outlives the moment the player is released to
      // post their own big blind, so it is dropped here rather than left to
      // fire against a player already in the rotation.
      this.postBBWhenClear.delete(userId);
      this.persistEntryHold(userId, { hold: null, agreed: false });
      return { success: false, error: 'Player is not waiting for BB' };
    }
    // This endpoint may NOT buy its way past either positional rule. Posting
    // skips the WAIT; it does not skip "CASH GAME PLAYERS CAN NEVER BE DEALT
    // INTO THE SMALL BLIND" or "NEW PLAYERS NEVER GET THE BUTTON WHEN SITTING
    // DOWN". A player refused here is not being charged and not being dealt in:
    // they stay in waitingForBB and the big blind will reach them shortly, at
    // which point they post it as their own blind.
    const seat = this.seatedPlayers.find((p) => p.user_id === userId);
    if (seat && !this.isTournamentTable()) {
      // Judged over the hand as it would be dealt with this player admitted:
      // everyone playing or already admitted to post, plus this player, and
      // no other waiting player (dealtIfAdmitted, HU-EXE-002 review R1).
      const sbSeatIndex = this.getSBSeatIndex(userId);
      const buttonSeatIndex = this.getButtonSeatIndex(userId);
      // Nor may this post push ANOTHER player, already admitted to post and
      // never dealt here, onto the small blind or the button. Checked only
      // when the next hand deals without this player (two others are playing),
      // so this hold always ends at that deal.
      const others = this.seatedPlayers.filter(
        (p) =>
          p.user_id !== userId &&
          p.stack > 0 &&
          !this.waitingForBB.has(p.user_id) &&
          (!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
            this.dealsInWhileSittingOut(p.user_id))
      );
      const displacesAnotherEntrant =
        others.length >= 2 &&
        others.some(
          (p) =>
            this.postingBBToEnter.has(p.user_id) &&
            !this.dealtInUserIds.has(p.user_id) &&
            ((sbSeatIndex > 0 && p.seat_number === sbSeatIndex) ||
              (buttonSeatIndex > 0 && p.seat_number === buttonSeatIndex))
        );
      // BOTH hold-outs, not just the small blind. Otherwise a player could post
      // their way into the button on their first hand, which is the rule the
      // button hold-out exists to enforce.
      if (
        (sbSeatIndex > 0 && seat.seat_number === sbSeatIndex) ||
        (buttonSeatIndex > 0 && seat.seat_number === buttonSeatIndex) ||
        displacesAnotherEntrant
      ) {
        // HELD, NOT REFUSED. The player has answered; the seat has not
        // cleared. The dealing loop replays this on every pass and it takes
        // effect the moment the small blind and the button are both past
        // them. Nothing is billed and nobody is dealt in from this seat.
        this.postBBWhenClear.add(userId);
        this.persistEntryHold(userId, { hold: 'waiting', agreed: true });
        return {
          success: true,
          deferred: true,
          error: 'You Are In Between The Blinds, And Will Be Dealt In When The Button Passes.',
        };
      }
    }
    this.waitingForBB.delete(userId);
    this.postBBWhenClear.delete(userId);
    // 'posting', not null: the live big blind is owed on the NEXT deal, and a
    // restart in that window would otherwise deal them in without billing it.
    this.persistEntryHold(userId, { hold: 'posting', agreed: false });
    // AUDIT FIX 2026-07-19: post ONLY a live BB to enter (no dead SB). Route
    // through postingBBToEnter, not returningFromSitout (which owes a dead SB
    // for a MISSED blind).
    this.postingBBToEnter.add(userId);
    return { success: true };
  }

  /**
   * POST-TO-ENTER RACE FIX 2026-08-27 (Dan: "the post to get dealt in
   * feature in cash games isn't working"): a brand-new joiner is only
   * registered as waiting by the dealing loop's next pass, which mid-hand
   * can be minutes away. A post tapped in that window used to come back
   * "Player is not waiting for BB" and die. The intent is queued here; the
   * dealing loop replays it through postBBToEnter the moment the joiner is
   * registered — positional hold-outs and the live-BB bill included. Anyone
   * the engine already knows and is not holding out is simply in the
   * rotation, and posting means nothing for them (returns false).
   */
  protected queuePostToEnter(userId: string): boolean {
    if (this.isTournamentTable() || this.knownPlayerIds.has(userId)) return false;
    this.pendingPostToEnter.add(userId);
    return true;
  }

  /**
   * Bible V8 §4.2: Check if a player is currently waiting for BB.
   */
  public isWaitingForBB(userId: string): boolean {
    return this.waitingForBB.has(userId);
  }

  /**
   * POST /straddle — Bible V8 §4.4: Toggle auto-straddle enrollment
   */
  public toggleStraddle(userId: string, enabled: boolean): { success: boolean; error?: string } {
    if (this.weeklyHandPause.held()) return { success: false, error: 'Weekly Accounting Pause' };
    if (!this.tableInfo?.straddle_enabled) {
      return { success: false, error: 'Straddles are not enabled at this table' };
    }
    this.straddleEngine.toggleAutoStraddle(this.tableId, userId, enabled);
    return { success: true };
  }

  /**
   * Bible V8 §4.21: Player chooses to show hand at showdown (even if not required).
   * Auto-muck: losing hands are hidden unless player explicitly shows.
   */
  public showHand(
    userId: string,
    cardIndexes?: readonly number[]
  ): { success: boolean; error?: string; shownCardIndexes?: number[] } {
    if (this.weeklyHandPause.held()) return { success: false, error: 'Weekly Accounting Pause' };
    if (!this.handController) {
      return { success: false, error: 'No active hand' };
    }

    // FIX-D3 2026-07-19 (Bible V8 §11): honor the table's show-hand toggle. The
    // column was loaded but never checked, so voluntary show-hand was always
    // allowed even when the host disabled it. Default allowed unless explicitly off.
    if ((this.tableInfo as { show_hand_enabled?: boolean })?.show_hand_enabled === false) {
      return { success: false, error: 'Showing hands is disabled at this table' };
    }

    const state = this.handController.getState();

    // ── Dan 2026-08-18: picking individual cards, any time in the hand ──
    //
    // The whole-hand form still requires showdown: revealing everything while
    // betting is live would leak information mid-hand.
    //
    // Picking SPECIFIC cards is different. The player clicks a card while they
    // are still holding it, and the promise is that it gets shown "after the
    // hand is over" - nothing is exposed at the moment of the click. So the
    // stage gate does not apply to that form; only the deferred reveal does.
    if (!cardIndexes && state.stage !== 'showdown') {
      return { success: false, error: 'Can only show hand during showdown' };
    }

    const player = state.players.find((p) => p.user_id === userId);
    if (!player) {
      return { success: false, error: 'Player not found at this table' };
    }

    if (player.is_folded) {
      return { success: false, error: 'Cannot show a folded hand' };
    }

    if (cardIndexes) {
      // Per-card selection. Validate every index against the hand this player
      // is actually holding, so a crafted request cannot name a card that does
      // not exist (or a negative/fractional index) and desync the reveal.
      const heldCount = player.cards?.length ?? 0;
      if (heldCount === 0) {
        return { success: false, error: 'No cards to show' };
      }
      const valid = cardIndexes.filter((i) => Number.isInteger(i) && i >= 0 && i < heldCount);

      /* ── AN EMPTY LIST IS A CLEAR, NOT AN ERROR (Dan 2026-09-05) ──────────
         "THE EYE BALL STAYS LOCKED, YOU CAN NEVER UNLOCK IT OR UNSHOW."

         There was no clear verb. The client sends its full current selection
         every time, so un-picking the LAST card means sending `[]` - and that
         landed here, found nothing valid, and returned 'No valid card
         indexes'. ShowCardsService then made the empty case a local no-op to
         avoid the error, which meant the client silently kept a selection the
         player had just taken back: the badge went out, the card still turned
         over at hand end, and there was no way to stop it.

         Distinguish the two cases. An empty list is a deliberate "show
         nothing"; a NON-empty list with nothing valid in it is a malformed
         request and still an error. */
      if (cardIndexes.length === 0) {
        this.showHandCards?.delete(userId);
        return { success: true, shownCardIndexes: [] };
      }
      if (valid.length === 0) {
        return { success: false, error: 'No valid card indexes' };
      }

      if (!this.showHandCards) {
        this.showHandCards = new Map<string, Set<number>>();
      }
      // Replace rather than merge: the client sends the player's full current
      // selection, so un-clicking a card has to be able to take it back off
      // the list. Selection is only additive at REVEAL time, never destructive
      // to what the showdown rules already expose.
      this.showHandCards.set(userId, new Set(valid));

      // Deliberately NOT broadcasting the picks. Telling the table which cards
      // someone intends to show, while betting is still live, is itself a tell.
      // The reveal happens at hand end through the normal state broadcast.
      return { success: true, shownCardIndexes: [...valid].sort((a, b) => a - b) };
    }

    // Mark this player as voluntarily showing their hand
    if (!this.showHandPlayers) {
      this.showHandPlayers = new Set<string>();
    }
    this.showHandPlayers.add(userId);

    // Broadcast updated state so this player's cards become visible
    this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());

    return { success: true };
  }
}
