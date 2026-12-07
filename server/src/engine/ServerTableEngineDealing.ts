import { confirmedHuman } from './HorseConfirmedSeatRole.js';
import { randomUUID } from 'node:crypto';
import {
  closeHourlyCashTable,
  hourlyCashCloseCannotApply,
} from '../services/supabase/cashHourlyTables.js';
import { horseSavedProfilePresence } from '../services/HorseSavedProfilePresence.js';
import { publicMemoryDomainFromRules } from './HorsePublicMemoryDomain.js';
/**
 * ServerTableEngine, layer 5/8 — the dealing loop, blinds refresh, hand deal, hole-card delivery.
 *
 * Split out of the 5,623-line `src/engine/ServerTableEngine.ts` monolith on
 * 2026-08-08 (every deploy tool in this pipeline caps a single file at ~50 KB).
 * Behavior is preserved line-for-line: the only edits are module boundaries,
 * `private` widened to `protected` across the split, and `abstract`
 * declarations for the hooks each layer calls on the layer below.
 */

import { noteFire } from './BrainTelemetry.js';
import { resolvePersona, wantsStraddle } from './HorsePersona.js';
import { HandController } from './HandController.js';
import { structureAllowsStraddle } from './BettingStructure.js';
import {
  HandContinuationLane,
  type ContinuationEvent,
  type ContinuationEventIdentity,
} from './HandContinuationLane.js';
import { continuationEventId } from './PrivateHandContinuation.js';
import {
  claimedContinuationChair,
  handContinuationWriteRefusal,
  refreshClaimedContinuationChairs,
} from '../services/supabase/handContinuation.js';
import { getTournamentBrainContextSnapshot } from '../services/TournamentBrainContext.js';
import { captureHandSeatGenerations } from './handSeatGeneration.js';
import {
  bindCashHandManifest,
  captureCashHandProvenance,
  type CashManifestParticipant,
} from '../services/supabase/cashHandProvenance.js';
import { INSTANCE_ID } from '../services/tableLease.js';
import { ShadowRecorder } from './eventlog/ShadowRecorder.js';
import * as EngineMetrics from '../observability/engineInstruments.js';
import { startHandSpan } from '../observability/Tracing.js';
import { getPlayerCountCaps } from '../config/RakeConfig.js';
import {
  loadTournamentBlinds,
  loadSeatedPlayers,
  supabase,
  autoRebuyHorse,
  markSeatAsLeft,
  atomicCashout,
  processLeavePending,
  readSeatWalletBalances,
} from '../services/supabase.js';
import { runWithEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';
import {
  BUST_REBUY_WINDOW_MS,
  bustRebuyRemainingMs,
  bustRebuyVerdict,
  bustRebuyWindowExpired,
  durableBustElapsedMs,
  rebuyRowInTime,
  type BustRebuyVerdict,
  type DurableHandCommit,
  type DurableThaw,
} from './BustRebuyWindow.js';
import { showdownSweepOwed } from './ShowdownSweepOwed.js';
import {
  atRebuyStopLoss,
  horseRebuyAmount,
  rebuyStopLossReached,
} from '../services/HorseRebuyPolicy.js';
import { buildArrivalInput, greetArrival } from '../services/HorseTableTalk.js';
import type { SeatPlayer, GameVariant, HandConfig, HandEvent, SeatedPlayer } from '../types.js';
import { reportError } from '../services/errorReporter.js';
import { readAutoTimeBankPreferences } from '../services/supabase/timeBankPreferences.js';
import { readDiamondCashRakeSchedule } from '../services/supabase/diamondCashRakeSettings.js';
import type { DiamondCashRakeSchedule } from '../domain/diamondCashRakeSchedule.js';
import { holeCardCount, deckSizeFor, maxSeatsFor } from './VariantRules.js';
// The VARIANT'S OWN seat ceiling, which is a house rule and not deck
// arithmetic — PLO6 is 6-max and PLO5 is 7-max by Dan's ruling, both tighter
// than the deck alone allows. maxSeatsFor above answers "what fits"; this
// answers "what is permitted", and a bomb-pot variant override must satisfy
// both. See the override block below.
import { maxSeatsForVariant } from '../config/tableSeating.js';
import {
  BOMB_POT_CLEAR_CHANGED_FILTER,
  bombPotSettingsFromTable,
  canonicalBombPotPersistKey,
  resolveBombPotVariant,
  type BombPotDecision,
} from './BombPotScheduler.js';

import { ServerTableEngineRunout } from './ServerTableEngineRunout.js';
import {
  ServerTableEngineBase,
  type EngineRecoveryEventClass,
  type F06OwnReservedReconcileOutcome,
} from './ServerTableEngineBase.js';
import { secureRandomInt } from './CryptoRandom.js';
import { drawFirstButtonSeat, headsUpButtonSeat } from './headsUpButton.js';
import type { BlindSeats } from './deadButton.js';
import {
  HAND_COMPLETION,
  handCompletionHoldMs,
  boardClearMs,
  ritRevealTimelineMs,
} from '../config/handCompletionSpec.js';
import { REBUY_PAUSE_MAX_MS } from './handCadenceSpec.js';
import { cashRebuyMinimum } from '../config/cashBuyIn.js';
import { maintenanceActiveNow, isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { presenceFromFsm } from '../lightning/LightningPresence.js';
import { lightningBustIdentity } from '../lightning/LightningBustIdentity.js';
import {
  lightningClusterModeOf,
  lightningSeatsSittingOut,
  lightningSeatsWhosePoolSessionEnded,
  lightningStampedPoolSessions,
} from '../services/supabase/lightningAnchor.js';
import { reportLightningEngineInputDeviceLive } from '../lightning/LightningEngineInputDevice.js';
import { nextHandGap } from './nextHandGapRecorder.js';
import {
  cashDealGap,
  CASH_NEXT_HAND_LIMIT_MS,
  CashNextHandSpan,
  reportCashNextHandBreach,
} from './CashDealGap.js';
import { PostHandStageTiming, type CompletionHoldStamp } from './PostHandStageTiming.js';
import { jitteredBackoffMs } from '../services/horseEntryRefusalBackoff.js';
import {
  bindToProcessRoot,
  currentTournamentDataAuthority,
} from '../services/supabase/dataActorContext.js';
import { subscribeSeatBoundaryChange } from '../cluster/seatBoundarySignals.js';

/**
 * The number of award groups the CLIENT will animate for this hand.
 *
 * Must stay in step with TablePage's `buildAwardGroups`, which groups the
 * pot_awards payload by (board, pot index, hi/lo half) and fires one chip fan
 * plus one "+N" float per group, POT_AWARD_STAGGER_MS apart. The engine needs
 * the COUNT (not the contents) so its post-hand hold covers the last group.
 */
function countAwardGroups(
  awards: Array<{ potIndex: number; low: boolean; board?: number; amount: number }>
): number {
  const keys = new Set<string>();
  for (const a of awards) {
    // A zero-amount entry animates nothing, so it must not lengthen the hold.
    if (!(a.amount > 0)) continue;
    keys.add(`${a.board ?? 1}:${a.potIndex}:${a.low ? 'lo' : 'hi'}`);
  }
  return Math.max(1, keys.size);
}
import { collectNitEvictions } from '../services/supabase/nitGame.js';
import { pinEngineRuntimeSettings } from './runtimeSettings/index.js';

/** One pre-allocation's settled outcome: a number, an F06 failure, or nothing. */
type PreparedHandNumberOutcome =
  | { n: number; at: number; epoch: string | null; issuerEpoch?: number }
  | { failure: unknown }
  | null;

export abstract class ServerTableEngineDealing extends ServerTableEngineRunout {
  private hourlyCashOperationId: string | null = null;
  private hourlyCashErrorAt = 0;

  /** Both the startup wait and ordinary dealer use the original boundary. */
  protected override async passOperatorFloorBoundary(): Promise<boolean> {
    if (await super.passOperatorFloorBoundary()) return true;
    return this.timeCashPrepareBranch('hourly_cash_boundary', this.passHourlyCashBoundary());
  }

  protected hasDeferredBankTheWin(): boolean {
    return false;
  }

  protected override timeCashNitBranch<T>(name: string, work: Promise<T>): Promise<T> {
    return this.timeCashPrepareBranch(name, work);
  }

  /**
   * Overlap read-only pre-deal checks (`refreshOperatorFloor`, and on cash
   * tables `pendingSeatMoves` and `fn_nit_status` when `nit_game` is enabled)
   * with `prepareNextHand()` so the dealing loop pays one parallel PostgREST
   * wave instead of serializing independent round trips under the 1,500 ms
   * rest (incident 1e532243).
   */
  protected startPreDealReadOverlap(): void {
    this.clearPreparedOperatorFloor();
    this.clearPreparedPendingSeatMoves();
    this.clearPreparedNitStatus();
    if (this.dealingHaltLock || !this.lifecycleCanMutate()) return;
    this.startPreparedOperatorFloor((work) =>
      this.timeCashPrepareBranch('refresh_operator_floor', work)
    );
    if (!this.isTournamentTable()) {
      if (!this.hasDeferredBankTheWin()) {
        this.startPreparedPendingSeatMoves((work) =>
          this.timeCashPrepareBranch('pending_seat_moves', work)
        );
      }
      if (this.tableInfo?.nit_game === true) {
        this.startPreparedNitStatus((work) => this.timeCashPrepareBranch('nit_status', work));
      }
    }
  }

  /** Cash only. Never called by a timer or from inside an active hand. */
  protected async passHourlyCashBoundary(): Promise<boolean> {
    const authority = this.getEngineLeaseAuthority();
    if (
      this.isTournamentTable() ||
      !this.lifecycleCanMutate() ||
      !this.isBetweenHands() ||
      this.postHandTasksPromise ||
      isMaintenanceFrozen() ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      !authority ||
      !authority.verified ||
      authority.scope !== 'cash'
    )
      return false;
    // An empty table is never closed by this RPC (its own fast path); once the
    // floor policy is proven enabled here, do not send the round trip. An
    // unknown earlier outcome still retries with its original operation id.
    if (!this.hourlyCashOperationId && hourlyCashCloseCannotApply(this.seatedPlayers.length))
      return false;
    const releaseBoundary = await this.acquireSeatBoundary();
    try {
      if (!this.lifecycleCanMutate() || !this.isBetweenHands() || isMaintenanceFrozen())
        return false;
      this.hourlyCashOperationId ??= randomUUID();
      const result = await closeHourlyCashTable(
        this.tableId,
        this.hourlyCashOperationId,
        INSTANCE_ID,
        authority.generation
      );
      if (!this.lifecycleCanMutate()) return true;
      this.hourlyCashOperationId = null;
      if (!result.closed) return false;
      const departed = result.departures.map((r) => ({
        userId: r.user_id,
        occupancyId: r.occupancy_id,
      }));
      this.releaseDepartedSeats(departed);
      for (const receipt of result.departures) {
        this.hub?.emitEvent(this.tableId, {
          type: 'seat_left',
          table_id: this.tableId,
          seat: receipt.seat_number,
          user_id: receipt.user_id,
          mid_hand: false,
          timestamp: Date.now(),
        });
      }
      this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      console.log(
        `[CashHourlyCap] Closed ${this.tableId} after its hand; ${departed.length} occupancy receipts`
      );
      // stop joins this original dealer; never await our own loop here.
      void this.stop().catch((error) => reportError(error, 'cash_hourly_close_stop_failed'));
      return true;
    } catch (error) {
      const e = error as { code?: string; message?: string };
      // Authoritative transaction refusals rolled back every exit. In
      // particular, a pooled Lightning hand completes before another attempt.
      if (e.code === '55P03' || e.message?.includes('LIGHTNING_HAND_IN_PROGRESS')) {
        this.hourlyCashOperationId = null;
        return false;
      }
      // Unknown acknowledgment retains its original id, and cannot deal a
      // new hand from seats that the original transaction may have cashed out.
      this.markProgress();
      if (Date.now() - this.hourlyCashErrorAt > 60_000) {
        this.hourlyCashErrorAt = Date.now();
        reportError(error, 'cash_hourly_close_outcome_pending', { table_id: this.tableId });
      }
      return true;
    } finally {
      releaseBoundary();
    }
  }
  protected abstract activateRetainedTurn(): Promise<void>;
  /** Measure before the original continuation queues this street behind retention. */
  protected captureStreetIntegrityEvent(event: HandEvent, controller: HandController): HandEvent {
    if (event.type !== 'COMMUNITY_CARDS') return event;
    try {
      const live = controller.getState();
      // Nothing has been raked until completeHandInner() / finalizeRunout(true)
      // has already returned the pot to stacks and transitioned to 'showdown'.
      // When a River COMMUNITY_CARDS event is measured after an instant runout
      // has already settled the pot into stacks, phase 'hand_complete' uses
      // the post-distribution conservation equation (Σ stacks === expected - rake).
      const postDistributionShowdown = live.stage === 'showdown';
      const deductions = postDistributionShowdown
        ? controller.priceDeductions(live.sawFlop, live.pot)
        : { rake: 0, bbjFee: 0 };
      const rakeTaken = deductions.rake + deductions.bbjFee;
      const expectedTotal = this.stateVerifier.getExpectedChipTotal(this.tableId);
      const result = this.stateVerifier.measure({
        tableId: this.tableId,
        handNumber: this.handCount,
        players: live.players,
        communityCards: live.communityCards,
        pot: live.pot,
        stage: postDistributionShowdown ? event.stage : live.stage,
        phase: postDistributionShowdown ? 'hand_complete' : 'in_hand',
        initialChipTotal:
          postDistributionShowdown && expectedTotal !== undefined
            ? expectedTotal - rakeTaken
            : undefined,
        rakeTaken: postDistributionShowdown ? 0 : rakeTaken,
      });
      return {
        ...event,
        integrityVerification: {
          handNumber: this.handCount,
          stage: postDistributionShowdown ? event.stage : live.stage,
          pot: live.pot,
          result: {
            ...result,
            // Retain the verdict, never private cards or mutable player references.
            violations: result.violations.map(({ type, message, severity }) => ({
              type,
              message: type === 'DUPLICATE_CARD' ? 'Duplicate card detected' : message,
              severity,
            })),
          },
        },
      };
    } catch (error) {
      reportError(error, `ServerTableEngine.${this.tableId}.street_integrity_threw`);
      return event;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // DEALING LOOP — Millisecond-level performance
  // ═══════════════════════════════════════════════════════════════════════════════

  protected async dealingLoop(): Promise<void> {
    let threw = false;
    try {
      await this.dealingLoopPasses();
    } catch (err) {
      threw = true;
      throw err;
    } finally {
      // No silent disappearance (2026-11-10): a cash wait still open when the
      // loop ends (stop, lease lost, engine replaced, loop threw) never dealt.
      this.settleCashBreachSpan(
        'aborted',
        threw ? 'dealing_loop_threw' : this.cashBreachExitReason()
      );
    }
  }

  private async dealingLoopPasses(): Promise<void> {
    // A roster read can retire mirrors before its arrival proof is available.
    // Keep the prior occupancies until that observation can be announced.
    let deferredRosterBeforeArrival: Map<string, SeatedPlayer['occupancy_id']> | null = null;
    while (this.running) {
      // A pass that comes round after the rest ended, with the wait still
      // open, abandoned that attempt without dealing (a pause, a changed seat
      // boundary, a stale lease, dealHand returning before the start).
      this.abandonCashBreachAttempt();
      try {
        if (this.handContinuation) {
          await this.handContinuation.join();
          this.handContinuation = null;
        }
        if (this.pendingOriginalContinuation) {
          await this.resumeOriginalController();
          continue;
        }
        // FIX 211: Await any pending postHandTasks before reloading players
        // This ensures DB stacks are synced before the next hand starts.
        // There is no time-based escape from settlement. Retry slices preserve
        // process liveness; settlementAgeMs independently exposes a blocked hand.
        /* THE BARRIER IS RE-READ AFTER EVERY WAIT (chip standard 2026-09-04).
           handleHandCompleteEvent assigns the barrier and settleCompletedHand
           later REASSIGNS it to include the postHandTasks chain (sync_stacks,
           rake, BBJ, pending add-ons, horse rebuys). This loop captured the
           field once, waited on that one promise, and nulled the field - so
           when the reassignment landed after the capture, the loop walked on
           while the chain was still running, reloaded seats from the database
           before step 8e had credited the pending add-ons, and the next hand
           dealt from the pre-credit stacks. The hand write then erased the
           credit. `while` instead of `if`, and the field is only cleared when
           it still holds the promise that was just awaited. */
        while (this.postHandTasksPromise) {
          this.setLoopPhase('await_post_hand_tasks');
          const pending = this.postHandTasksPromise;
          /* ═══ WAIT WITH LIVENESS, DO NOT WALK AWAY (2026-08-31) ═══════════
             This used to race the settlement against a single 45s timer and
             then PROCEED, with the settlement still running in the background
             against the per-hand capture fields the very next dealHand()
             blanks. Under a degraded database that is not a liveness save, it
             is record corruption on a schedule: hand N's history written from
             hand N+1's empty fields (the rake-law audit's board_not_recorded
             warnings are that corpse). The 45s cap existed only because this
             await never called markProgress() and the idle watchdog would
             kill the engine - so keep the engine provably alive in 15s
             slices instead, and simply do not deal the next hand until this
             hand's money and record are done. A table on a database too sick
             to settle for five full minutes has no business dealing anyway;
             keep waiting and expose its age in the settlement health signal. */
          const sliceMs = 15_000;
          let waited = 0;
          let settled = false;
          while (!settled && this.running) {
            settled = await Promise.race([
              pending.then(() => true),
              new Promise<boolean>((r) => {
                const t = setTimeout(() => r(false), sliceMs);
                (t as { unref?: () => void }).unref?.();
              }),
            ]);
            if (!settled) {
              waited += sliceMs;
              this.markProgress();
            }
          }
          /* There is no elapsed-time escape from an authoritative settlement.
             A slow database may park one table, but time cannot turn an
             uncommitted hand into permission to deal another one.  The only
             non-success exit is an explicit engine stop, whose drain owns the
             still-in-flight promise. */
          if (!settled && !this.running) {
            /* The engine is stopping with this hand's settlement still in
               flight. That is NOT this loop's problem to report - it is the
               drain's problem to WAIT for, and GameServer.drainHands() now
               refuses to call this table parked until the promise settles
               (hasSettlementInFlight). Say it once, at info, so the shutdown
               is legible in the log, and let the drain do its job. */
            console.log(
              `[ServerTableEngine ${this.tableId}] stopping with hand #${this.handCount} ` +
                `settlement in flight after ${waited / 1000}s - the drain owns it from here`
            );
            // Do not erase either ownership marker. stop() captured this loop
            // before publishing the terminal fence and will join the exact
            // settlement before releasing the table to another generation.
            return;
          }
          if (this.postHandTasksPromise === pending) this.postHandTasksPromise = null;
        }

        // ═══════════════════════════════════════════════════════════════════
        // THE PARK — no new hand starts while a deliberate pause is in force.
        //
        // This sits at the TOP of the iteration on purpose. Every guard below
        // exits with `continue` (short-handed, spin-reveal hold, bounty
        // reveal, admin lock), and the start-up wait loop enters the dealing
        // loop here — so a gate placed after `dealHand()` was unreachable for
        // any table that was not already mid-hand, and such a table dealt
        // straight through the break the moment it could. See awaitPauseGate
        // on the base class for the full account.
        //
        // A table WITH cards in the air is unaffected: the loop cannot return
        // to this line until dealHand() resolves, so the hand in progress at
        // :55 always finishes first. That is Dan's rule exactly — the break is
        // announced, every hand finishes, and each table stops as it lands.
        // ═══════════════════════════════════════════════════════════════════
        //
        // `holdBeforeNextHand` is what separates a break from hand-for-hand.
        // A break forbids the next hand outright; hand-for-hand means "deal
        // exactly one more, THEN park", and its sync deliberately re-pauses
        // 500ms after resuming every table. Honouring that re-pause here would
        // park the table before it dealt, the sync would see everyone parked
        // and resume again, and the bubble would never burst. See the field's
        // comment on ServerTableEngineBase.
        // PHASE 2 (2026-09-02): THE BREAK IS ITS OWN AUTHORITY HERE TOO.
        // #2537 split the break out of hand-for-hand: pauseForMaintenance sets
        // maintenancePaused + holdBeforeNextHand and deliberately NOT
        // handForHandPaused. It wired the new flag into the start-up wait loop
        // and into isPausedByDesign() (#2695), and into neither of the two
        // gates in THIS loop - so a table that was dealing never parked, and
        // only quiet tables did. Measured 21:53-21:57 on 34c6194b (which has
        // #2695): 722 / 738 / 663 / 423 hands a minute straight through the
        // last-hand call, against 161 / 5 / 0 on the last build that parked
        // via hand-for-hand. Same shape as the start-up loop gate on the base
        // class, on purpose.
        if (
          this.weeklyPayoutPauseOwners.size > 0 ||
          this.maintenancePaused ||
          this.finalTableDealPaused ||
          this.terminalCloseoutPaused ||
          this.tournamentMovePauseOwners.size > 0 ||
          (this.handForHandPaused && this.holdBeforeNextHand)
        ) {
          this.setLoopPhase('parked_for_pause');
          // 2026-09-04 (audit item 2): the last word on presence before the
          // process dies. Awaited, budgeted by the write itself (one upsert),
          // and never thrown - see persistPresenceForRestart.
          if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
          await this.awaitPauseGate();
          if (!this.running) break;
          // Fall through and re-evaluate the table from scratch: seats,
          // blinds and stacks may all have moved during a five-minute break.
        }

        // Reload players + refresh blinds before each hand.
        //
        // BUDGETED (2026-08-22): these are three Supabase round trips with
        // nothing bounding them and nothing marking progress while they run,
        // sitting directly under a 90s watchdog that kills the engine. On
        // 2026-08-22 that combination killed every cash table in the fleet
        // 22-30 times in six hours. Each step now stamps its own phase and
        // carries its own budget, so a slow database produces a NAMED, retried
        // step instead of an anonymous kill and a fleet-wide rebuild storm.
        const previousOccupancies: Map<string, SeatedPlayer['occupancy_id']> =
          deferredRosterBeforeArrival ??
          new Map(this.seatedPlayers.map((p) => [p.user_id, p.occupancy_id]));
        // Before the read: an arrival committed after this instant is caught by
        // the synchronous last look before dealHand (seatBoundarySignals).
        this.startPreDealReadOverlap();
        this.captureSeatArrivalGeneration();
        const nextRoster = await this.prepareNextHand();
        if (!this.lifecycleCanMutate()) return;
        // A leave and rejoin can both commit between reads. User identity is
        // unchanged, but entry debt, button eligibility and presence belonged
        // to the old stay. Retire those mirrors before adopting the new seat.
        this.adoptSeatRoster(nextRoster);
        // Restart fidelity: apply persisted is_sitting_out to seats the engine
        // has not seen yet. The start-up loop calls this too, but it breaks the
        // moment enough players are seated and never runs again — so a player
        // who was mid-buy-in at boot, or who joined during the wait, would be
        // dealt in despite the database saying they are sitting out.
        //
        // PRESENCE FOLLOWS THE PLAYER (2026-09-05): a mover's presence is
        // adopted BEFORE the sit-out restore, because that restore registers
        // the player and restoreFsmStates never clobbers a live entry. See
        // ServerTableEngineBase.adoptMovedPresence.
        if (!(await this.adoptMovedPresence())) {
          if (!this.lifecycleCanMutate()) return;
          deferredRosterBeforeArrival = previousOccupancies;
          await this.sleep(5000);
          continue;
        }
        if (!this.lifecycleCanMutate()) return;
        deferredRosterBeforeArrival = null;
        this.restoreSitOutsFromSeats();

        const previousSeatedIds = new Set(previousOccupancies.keys());
        if (!this.isTournamentTable()) {
          for (const p of this.seatedPlayers) {
            if (previousOccupancies.get(p.user_id) !== p.occupancy_id)
              previousSeatedIds.delete(p.user_id);
          }
        }

        // Phase X5 (2026-04-29) — Bible V8 §1.16 seat_taken event for any
        // player who appeared in seatedPlayers since the previous hand.
        // (seat_left is emitted from leaveTable() at the moment of leave;
        // here we only need to announce arrivals after the seat reload.)
        for (const p of this.seatedPlayers) {
          if (!previousSeatedIds.has(p.user_id)) {
            this.hub?.emitEvent(this.tableId, {
              type: 'seat_taken',
              table_id: this.tableId,
              seat: p.seat_number,
              user_id: p.user_id,
              username: p.username ?? null,
              starting_stack: p.stack ?? 0,
              timestamp: Date.now(),
            });
            // TABLE TALK (Phase 10, 2026-10-06): a horse seated ten hands or
            // more may greet the arrival, human or horse alike. The module
            // decides who and whether (gate, cadence, claim); the loop never
            // waits for it. handCount is the last hand this table dealt.
            this.detachTableWork(
              'greetArrival',
              greetArrival(
                buildArrivalInput(
                  p,
                  this.seatedPlayers,
                  this.tableInfo,
                  this.handCount,
                  this.isTournamentTable()
                )
              )
            );
          }
        }
        // Phase X5 (2026-04-29) — online_count broadcast every hand-start so
        // dashboards / spectator view can show current seated count without
        // diffing snapshots.
        this.hub?.emitEvent(this.tableId, {
          type: 'online_count',
          table_id: this.tableId,
          seated_count: this.seatedPlayers.length,
          timestamp: Date.now(),
        });

        // Bible V8 §4.2: Detect new joiners. Any userId that appears in
        // seatedPlayers but wasn't known before is a new player. After the
        // first dealingLoop iteration a cash entrant waits for the big blind
        // or posts to enter. Automatic moves carry their own paid-entry
        // marker. On boot, restore outstanding entry holds before seeding
        // button eligibility for players who were already playing.
        // A SEAT CHANGED (2026-09-05): an arrival or a departure seen in the
        // rows this iteration wakes the game's ClusterController tick.
        let rosterChanged = [...previousOccupancies.keys()].some(
          (id) => !this.seatedPlayers.some((p) => p.user_id === id)
        );
        if (this.dealingLoopFirstIteration) {
          // Dan 2026-08-30: BEFORE the veteran seeding below, because that
          // seeding is what used to destroy the hold. Both halves of the fix
          // live in these few lines — the hold comes back, and the player
          // holding it is excluded from `dealtInUserIds`.
          this.restoreEntryHoldsFromSeats();
          for (const p of this.seatedPlayers) {
            this.knownPlayerIds.add(p.user_id);
            // A HELD PLAYER IS NOT A VETERAN. They have never been dealt a
            // hand at this table — that is what the hold means — so seeding
            // them here made them button-eligible on what is really their
            // first hand, which is exactly the rule "a new player never gets
            // the button when sitting down" exists to prevent. The seeding
            // itself is right for everyone else: they were genuinely playing
            // before the restart, and without it buttonEligible() falls back
            // to the whole roster for a full orbit after every deploy.
            if (this.waitingForBB.has(p.user_id)) continue;
            /* A ROW HOLD THE RESTORE NEVER SAW (2026-09-09, must-move audit).
               restoreEntryHoldsFromSeats runs ONCE per process, and the
               start-up wait loop runs it first - so a chair that arrived
               while the table was still waiting for players (a must-move or a
               balance move landing `entry_hold = 'moved'`, a seat change
               landing `'waiting'` + agreed) was never restored and was then
               seeded here as a veteran with its row marker left standing. The
               marker is a lie the moment the deal includes them, and it is a
               lie that costs money at the next :55 restart: the restore reads
               'waiting' on a player who has been dealt for an hour and holds
               them for the big blind again. This first deal is the table's
               first hand, so the blinds post by position and nobody enters
               behind them - the marker is cleared, and the chair is NOT
               seeded as a veteran, because it has never been dealt a hand
               here ("a new player never gets the button"). A 'posting' hold
               the restore DID see is left alone: its billing clears it. */
            const rowHold = (p as { entry_hold?: string | null }).entry_hold ?? null;
            if (rowHold === 'moved') continue;
            if (rowHold !== null && !this.postingBBToEnter.has(p.user_id)) {
              this.persistEntryHold(p.user_id, { hold: null, agreed: false });
              continue;
            }
            // Dan 2026-08-25, BINDING (restart fidelity): anyone already seated
            // when this engine booted was PLAYING before the restart, so they
            // are a veteran for button purposes. Without this, dealtInUserIds is
            // empty on boot, buttonEligible() falls back to the whole roster,
            // and "a new player never gets the button" is unenforceable for a
            // full orbit after every deploy — the one moment the table is most
            // likely to look wrong to the people sitting at it.
            this.dealtInUserIds.add(p.user_id);
          }
          this.dealingLoopFirstIteration = false;
        } else {
          for (const p of this.seatedPlayers) {
            if (!this.knownPlayerIds.has(p.user_id)) {
              rosterChanged = true;
              // CHIP CONTINUITY: a fresh arrival is a fresh session, even if
              // the mirror wrote this player off a moment ago.
              this.chipContinuity.welcome(p.user_id);
              const entryHold = (p as { entry_hold?: string | null }).entry_hold ?? null;
              const entryAgreed =
                (p as { entry_post_agreed?: boolean | null }).entry_post_agreed === true;
              if (!this.isTournamentTable() && entryHold === 'moved') {
                // Preserve the move marker until the destination admits this seat.
              } else if (!this.returningFromSitout.has(p.user_id) && !this.isTournamentTable()) {
                // A funded fresh arrival is ready to play. The existing
                // position check admits a legal entry post after releasing
                // whoever is naturally due the big blind.
                this.registerWaitForBB(
                  p.user_id,
                  (entryHold === 'waiting' && entryAgreed) ||
                    (p.stack > 0 &&
                      !p.is_sitting_out &&
                      !this.disconnectEngine.isSittingOut(this.tableId, p.user_id))
                );
              } else if (this.isTournamentTable()) {
                // Tournament arrival: discard legacy entry debt; the natural
                // blind rotation alone determines the blinds owed.
                this.noteTournamentArrival(p.seat_number, p.user_id);
              }
              this.knownPlayerIds.add(p.user_id);
            }
          }
        }
        // Prune knownPlayerIds for truly-gone players (left_at set → filtered
        // out of loadSeatedPlayers). If they come back later they'll be treated
        // as a brand-new joiner again.
        const currentIds = new Set(this.seatedPlayers.map((p) => p.user_id));
        for (const id of this.knownPlayerIds) {
          if (!currentIds.has(id)) {
            rosterChanged = true;
            this.knownPlayerIds.delete(id);
            this.waitingForBB.delete(id);
            // A held swap side that is gone from the roster: the other table
            // landed the swap. Nothing to hold any more.
            this.heldForSwap.delete(id);
            // B2: a player who has left owes this table nothing. If they come
            // back they are a fresh arrival and get classified again.
            this.mustPostBB.delete(id);
            /* NO STALE PRESENCE ON THE OLD TABLE (2026-09-09, must-move
               audit). A cash player can leave a roster through a path this
               engine never ran: the OTHER table's transaction landing a swap
               (the partner never executes here), the tab-close beacon
               (player_leave_table), the controller cashing out a second chair
               on a breaking table. Every leave this engine DOES run tears the
               per-player mirrors down (settlement step 6, the idle sweep, the
               move executor); this one left them standing, so the departed
               player kept a presence entry the heartbeat checker marked
               disconnected on a chair nobody sat in, a time bank, a straddle
               and a pre-action - and getFsmStatesForTable wrote the phantom
               into every snapshot and into the :55 park. Same teardown as the
               other leave paths.

               CASH ONLY, and the reason changed at the 2026-09-10 merge. It
               used to be "a tournament chair has its own engine-side release";
               that watcher is GONE. Tournament seat release now has ONE
               transactional authority and it is in the database: the accepted
               hand closes the exact seat generation in the same transaction as
               the zero stack and the knockout evidence
               (20260909014534_non_satellite_terminal_settlement_commits_one_stored_receipt),
               and every elimination holds a scoped seat-exit capability
               (20260909014545_tournament_seat_exits_stay_inside_tournament_authority).
               An engine-side poll or repair here would be exactly the split
               transaction that removal closed, and
               TournamentGhostSeat.law pins this file against re-growing one.
               So: this teardown stays cash-only, and a tournament seat that
               closes is simply absent from the next loadSeatedPlayers. */
            if (!this.isTournamentTable()) {
              this.disconnectEngine.unregisterPlayer(this.tableId, id);
              this.forgetTimeBank(id);
              this.straddleEngine.removePlayer(this.tableId, id);
              this.preActionEngine.removePlayer(this.tableId, id);
              this.leaveHeldByClock.delete(id);
              /* `forcedLeaves` is deliberately absent: main retired that map
                 at the 2026-09-10 merge (the leave path is occupancy-keyed
                 now), and this list is exactly settlement step 6's teardown
                 minus it. `chipContinuity` is absent for a different reason -
                 its own reconcile drops any row whose player is no longer in
                 the roster, which is the very condition we are in here. */
            }
          }
        }
        if (rosterChanged) this.wakeClusterGame('seat_change');
        // POST-TO-ENTER RACE FIX 2026-08-27: a queued intent from someone no
        // longer seated (or never seated) is dead weight - drop it.
        for (const id of this.pendingPostToEnter) {
          if (!currentIds.has(id)) this.pendingPostToEnter.delete(id);
        }
        // Dan 2026-08-29: and the same for a standing agreement to post. It is
        // an answer about ONE seat at ONE table; a player who has left has
        // nothing to agree to, and coming back makes them a fresh arrival who
        // is asked again. The replay below prunes this too, but doing it here
        // as well keeps every "player is gone" rule in one place rather than
        // relying on the replay having run.
        for (const id of this.postBBWhenClear) {
          if (!currentIds.has(id)) this.postBBWhenClear.delete(id);
        }
        // Same pruning for button eligibility: a player who has left and comes
        // back is a new joiner again and re-earns the button by playing a hand.
        // This also keeps the set bounded by the table rather than by the
        // lifetime of the process.
        for (const id of this.dealtInUserIds) {
          if (!currentIds.has(id)) this.dealtInUserIds.delete(id);
        }

        // A restored horse's last beat belongs to the previous engine. The
        // scheduled heartbeat may still be seconds away, while this check
        // can disconnect the horse and expire its first turn immediately.
        // Observe the server-driven seats before classifying stale presence,
        // using the same heartbeat path as the periodic table tick. Human
        // presence, voluntary sit-outs and time-bank state remain untouched.
        /* A HORSE IS NEVER ABSENT (2026-09-23).

           This used to be a bare heartbeat, and it leaned on a side effect
           that heartbeat no longer has. Until today a reconnect edge cleared
           the consecutive-timeout ladder and the away-blind budget, so beating
           a restored horse silently reset both. It does not any more: a beat
           is proof of a SOCKET, and only a voluntary action proves a player -
           otherwise a frozen phone's once-per-orbit edge disarms every rule
           that could ever free its seat. See DisconnectEngine.heartbeat.

           A horse has no phone and no person. It runs inside this process, so
           when the engine restores one it is not observing a socket, it is
           asserting presence outright - and the strike ladder, whose entire
           job is to find a seat nobody is behind, means nothing on a seat the
           server itself is playing. Leaving stale strikes on a restored horse
           is what would force its turn and sit it out, which is the exact
           thing this block exists to prevent.

           So the horse says what it means. recordPlayerActed is the API for
           "this seat acted of its own accord", which is true of a horse every
           hand, and it clears the ladder, the away-blind budget and the stale
           protection deadline together. Human presence, voluntary sit-outs and
           time-bank state remain untouched, exactly as before. */
        for (const p of this.seatedPlayers) {
          /* Kept as an INCLUSION rather than `if (!p.is_horse) continue`, which
             reads as a fourth horse exclusion to check-horses-are-players and
             is not one: this block gives a horse MORE than a human gets, never
             less. Dan 2026-08-27, binding: horses are never excluded by design. */
          if (p.is_horse) {
            /* Only the seat that was actually AWAY is being restored. A horse
               already CONNECTED keeps its history, and a horse SAT_OUT keeps
               its sit-out, its eviction clock and its strikes - a restoration
               is not an excuse to erase either. */
            const wasDisconnected =
              this.disconnectEngine.getFsmState(this.tableId, p.user_id)?.state === 'DISCONNECTED';
            this.disconnectEngine.heartbeat(this.tableId, p.user_id);
            if (wasDisconnected) this.disconnectEngine.recordPlayerActed(this.tableId, p.user_id);
          }
        }
        // Bible V8 §6.3: Check for stale heartbeats before each hand
        this.disconnectEngine.checkStaleHeartbeats(this.tableId);

        /* ═══ THE CLUSTER'S HALT (Lightning 2.0 Phase 5, 2026-09-21) ══════
           `tables.dealing_halted_at` is set on every table of a Cluster while
           it converts MUST_MOVE -> LIGHTNING and cleared if that conversion
           aborts. It means one thing: finish the hand you are in and start no
           other. See `dealingHaltLock` on the base class for the contract, for
           why it is a polled lock rather than a pause-gate owner, and for the
           60-second worst case on both the halt and the resume.

           THE HAND IN THE AIR IS NEVER KILLED. This is the top of the
           iteration: the loop cannot reach this line until `dealHand()` has
           resolved and the settlement barrier above has drained. "Allow
           already-started hands to resolve normally" is not a second check -
           it is the position of this one.

           IT SITS ABOVE THE SIT-OUT EVICTION DELIBERATELY. Almost everything
           before this gate keeps the table's picture of itself current - the
           roster, the moved presence, the horse heartbeats, and the throttled
           row re-read inside prepareNextHand that is how the halt is lifted
           again. The ONE exception is deliberate and is argued at length in
           prepareNextHand: the `leave_pending` sweep, which is not a read. It
           is a departure the PLAYER asked for, it is already uncounted by
           every population query the conversion asks, and it stays above this
           gate on purpose. Everything after the gate changes somebody's seat
           or deals: the sit-out
           eviction cashes a player out, `announcePendingSeatMoves` and the
           idle sweeps move one between tables, and `dealHand` posts blinds. A
           halted table does none of that. The start-up wait loop learned the
           same lesson on 2026-09-01: a deliberately parked table that goes on
           standing players up is a table telling its players their seat is
           safe and then emptying it.

           AND IT HOLDS NOBODY FOR A BLIND IT COULD HAVE RELEASED. The idle
           branch's `releaseWaitersNoBlindCanReach` (see the law of that name)
           fires only when letting everyone in actually STARTS the game.
           Letting them in here starts nothing, because the table is halted -
           they would simply be in, and would come in behind the blinds when
           the halt lifts, which is the one thing Dan's entry rule forbids. The
           holds stand, unbilled, for the length of the conversion.

           `markProgress` because a pass of this branch has just re-read the
           roster and the row, exactly as the short-handed branch below has -
           and because a table halted while its FSM is still 'waiting' has no
           'paused' state to show GameServer's zombie reaper, which would
           otherwise condemn it at 180s and rebuild it into the same halt. */
        /* AND A TABLE MUST NOT STAY LABELLED PAUSED ONCE THE HALT LIFTS
           (2026-09-25). The gate below moves the FSM 'running' -> 'paused' so
           that a halted table reads as quiet on purpose. Nothing ever moved it
           back: `releasePauseGate()` is the only other writer of that edge,
           and no owner in this process will ever release a POLLED lock. So a
           Cluster whose conversion finished left its tables dealing normally
           while every reader that asks `isPausedByDesign()` - the zombie
           reaper, the turn watchdog, the drain's boundary test, /health - was
           told for the rest of the process's life that the table was parked on
           purpose. It dealt, so nobody would have seen it; the guards around
           it were simply switched off. The hourly maintenance break washes it
           away through `releasePauseGate`, which is getting lucky on a clock
           rather than a fix (CLAUDE.md 10.11/10.12).

           ABOVE the gate rather than in an `else` on it, so the gate itself
           stays the narrow park-and-poll branch its law slices and reads.
           Guarded on `isNextHandPaused()` rather than on the halt alone: that
           predicate names every owner which forbids the next hand, so this
           edge can only fire when nothing whatever is holding the table. */
        if (this.tableFSM.state === 'paused' && !this.isNextHandPaused()) {
          this.tableFSM.transition('running');
        }
        /* THREE THINGS A PARKED PASS NOW DOES (remediation, 2026-09-25), all
           inside passWhileDealingHalted and none of them a deal:
             - it takes the leave sweep prepareNextHand launched above, so a
               departure the database deferred (LIGHTNING_HAND_IN_PROGRESS) is
               retried on the next pass instead of once per halt;
             - it ACKNOWLEDGES the halt, once per `dealing_halted_at` value -
               the conversion commit refuses until every leased table has;
             - it lets an EMPTY table on a closed row end its engine. This
               branch `continue`s before the idle branch's call, so a halted
               table that emptied and closed used to keep its engine for ever.
           And `consecutiveErrors` is reset: a completed parked pass is a
           success. Without it the counter only ever climbed while halted -
           each transient read failure was one more strike and no dealt hand
           ever came to clear them - until hours into a conversion the table
           was killed as dealing_loop_10_consecutive_errors. */
        if (this.dealingHaltLock) {
          if (this.tableFSM.state === 'running') {
            this.tableFSM.transition('paused');
          }
          this.setLoopPhase('cluster_dealing_halted');
          // Lightning settles envelopes here while halted (see envelopeChainApplied).
          this.envelopeChainApplied = false;
          await this.passWhileDealingHalted();
          if (!this.lifecycleCanMutate()) return;
          this.consecutiveErrors = 0;
          this.markProgress();
          await this.sleep(3000);
          continue;
        }

        // ── Dan 2026-08-21, BINDING: sit-out eviction ──
        // "IF A PLAYER IS SITTING OUT THEY MUST BE REMOVED AFTER THE BUTTON
        //  PASSES THEM TWICE, OR AFTER 5 MINUTES, WHICHEVER HAPPENS FIRST."
        // Cash tables only (a tournament sit-out is blinded off, never
        // removed). The counter and clock live per (table, player), so this
        // never reaches across a player's other seats — "A PLAYER CAN SIT OUT
        // ON ONE TABLE BUT STILL PLAY TABLES ON SCREEN 2, 3 AND 4".
        // Extracted to evictExpiredSitOuts (ServerTableEngineBase) so the
        // start-up wait loop can run the same rule. It used to live only here,
        // and the dealing loop is not running in exactly the case Dan reported:
        // a table below the minimum to deal parks in the wait loop, so the last
        // player at the table could sit out and hold the seat forever.
        //
        // countOrbit false here: this tick happens once per loop iteration,
        // which is a hand only when one is actually dealt. The real orbit is
        // counted at the deal itself, below.
        await this.evictExpiredSitOuts({ countOrbit: false });

        this.setLoopPhase('operator_floor_boundary');
        if (await this.passOperatorFloorBoundary()) {
          await this.sleep(3000);
          continue;
        }

        // Bible V8 §6.17: Admin pause/maintenance lock — skip dealing
        if (this.adminPauseLock || this.maintenanceLock) {
          if (this.tableFSM.state === 'running') {
            this.tableFSM.transition('paused');
          }
          await this.waitOneAdminLockSlice();
          continue;
        }

        // Bible V8 §4.2: if the big blind is arriving at a waiting player's seat
        // this hand, release them here so they post it as their own blind rather
        // than being treated as a new joiner by the block below.
        if (this.waitingForBB.size > 0 && this.tableInfo) {
          const bbSeatIndex = this.getBBSeatIndex();
          for (const userId of this.waitingForBB) {
            const p = this.seatedPlayers.find((s) => s.user_id === userId);
            if (p && p.seat_number === bbSeatIndex) {
              this.waitingForBB.delete(userId);
              // Player will now post BB naturally this hand
              // Dan 2026-08-30: and the seat owes nothing from here on, so the
              // persisted hold goes with it. `agreed: false` clears any
              // standing post agreement in the same write — the big blind
              // reached them first, so there is nothing left to agree to and
              // billing it again would be a second blind.
              this.postBBWhenClear.delete(userId);
              this.persistEntryHold(userId, { hold: null, agreed: false });
            }
          }
        }

        // POST-TO-ENTER RACE FIX 2026-08-27: apply queued mid-hand posts NOW,
        // after registration (above) and after the natural-BB release (a
        // waiter whose seat just became the big blind posts it as their own -
        // billing them again through bbOnlyPosts would double-charge, and the
        // waitingForBB guard inside postBBToEnter makes that impossible
        // here). The call runs the same positional hold-outs as a live tap;
        // a refusal simply leaves the player waiting, exactly as if they had
        // tapped the button themselves at this moment.
        if (this.pendingPostToEnter.size > 0) {
          for (const userId of Array.from(this.pendingPostToEnter)) {
            this.pendingPostToEnter.delete(userId);
            if (this.waitingForBB.has(userId)) {
              this.postBBToEnter(userId);
            }
          }
        }

        // ═══════════════════════════════════════════════════════════════════
        // A STANDING AGREEMENT TO POST, REPLAYED UNTIL THE SEAT CLEARS
        // (Dan 2026-08-29 — see postBBWhenClear in ServerTableEngineBase)
        //
        // Unlike pendingPostToEnter above, membership is NOT consumed on the
        // attempt. A player put here tapped Post Big Blind from the seat the
        // small blind or the button was about to reach; that is refused, and
        // must stay refused, so consuming the intent on the first pass would
        // throw the answer away again and put us back at "it makes you hit
        // the button again". It is retried every pass instead and removed by
        // `postBBToEnter` itself, on exactly two outcomes:
        //
        //   - the seat cleared and the post went through (billed one live big
        //     blind through postingBBToEnter, same as a live tap);
        //   - the big blind reached them first, the release above took them
        //     out of waitingForBB, and they post it as their own blind. The
        //     agreement is dropped rather than charged a second time.
        //
        // Ordering matters and is deliberate: this sits AFTER the natural-BB
        // release for that second case, and after the registration pass so a
        // brand-new joiner is already in waitingForBB by the time it runs.
        //
        // Positions are read fresh inside postBBToEnter each pass, so this
        // grants nothing the player could not have got by tapping again at
        // this exact moment. It only spares them the tapping.
        if (this.postBBWhenClear.size > 0) {
          for (const userId of Array.from(this.postBBWhenClear)) {
            const stillSeated = this.seatedPlayers.some((s) => s.user_id === userId);
            if (!stillSeated || !this.waitingForBB.has(userId)) {
              /* Two ways out that are not a post, and both end the agreement
                 HERE rather than inside postBBToEnter, so this loop can never
                 re-add its own entry:

                 - LEFT THE TABLE. An agreement cannot outlive the seat it was
                   made from; the next occupant answers for themselves.
                 - ALREADY RELEASED. The big blind reached them (the block
                   above) and they post it as their own blind, so there is
                   nothing left to agree to. Routing this through
                   postBBToEnter instead would fall into queuePostToEnter,
                   which re-queues an unknown player and would leave this set
                   populated forever. */
              this.postBBWhenClear.delete(userId);
              continue;
            }
            this.postBBToEnter(userId);
          }
        }

        // ═══════════════════════════════════════════════════════════════════
        // A CASH ENTRANT WAITS FOR THE BIG BLIND, OR POSTS. THERE IS NO THIRD
        // OPTION.
        //
        // Dan 2026-08-26, binding, correcting himself:
        //
        //   "i also made a mistake the other night, when I said that a player
        //    doesn't have to post when they are new to a cash game table...
        //    Every single player needs to either wait for the BB or post when
        //    entering a cash game... no free hands or coming in behind the
        //    blinds."
        //
        // What used to be here released EVERY waiter on this tick, free. That
        // was the 2026-08-25 rule ("you don't have to post when you first come
        // to a table"), and it is the rule being reversed. A new joiner was
        // dealt in immediately, behind the blinds, having paid nothing - which
        // is a free hand, and free hands are worth real money at a raked table.
        //
        // So the release block is GONE, deliberately, rather than narrowed. A
        // player put into waitingForBB now stays there until one of exactly two
        // things happens:
        //
        //   1. THE BIG BLIND REACHES THEIR SEAT. Handled above, before this
        //      point: they are removed from the set and post the big blind
        //      because it is genuinely their blind. That is the "wait" half.
        //
        //   2. THEY POST. `postBBToEnter` (POST /post-bb) removes them and adds
        //      them to postingBBToEnter, which bills a live big blind through
        //      bbOnlyPosts. That is the "post" half, and it is a real product
        //      path again - TablePage offers the button.
        //
        // The two positional hold-outs that used to live in this block are not
        // reimplemented here because they no longer need to be: a waiter is
        // held out by default now, so "never dealt into the small blind" and
        // "a new player never gets the button" hold for free on the wait path.
        // They are still enforced on the POST path, in postBBToEnter, because
        // that is now the only way past the wait and neither rule may be bought.
        //
        // returningFromSitout is untouched and still owes a dead SB plus a live
        // BB. Missing blinds and never having posted them are different debts.
        // ═══════════════════════════════════════════════════════════════════

        // Dan 2026-08-19, bug list item 17: "when hero busts and adds chips
        // they're never dealt in - stuck on 'Seat Reserved, You'll Be Dealt In
        // Next Hand'."
        //
        // An add-on requested WHILE A HAND IS RUNNING is debited immediately
        // but only queued onto `table_pending_addons`; it is applied to the
        // seat by `processPendingAddOns`, which ran in exactly one place -
        // settlement step 8e, at the END of a hand. That is a deadlock for the
        // player who needs it most. Bust, and you are filtered out of the deal
        // by `stack > 0`. If the table then drops below two funded seats, the
        // loop parks in the idle branch below: no hand starts, so no
        // settlement runs, so the queued chips are never applied, so the
        // player never gets a stack - and the seat sits on "Seat Reserved,
        // you'll be dealt in next hand" forever. Their money is already
        // debited and sitting in the ledger the whole time.
        //
        // The same hole opens when a hand hits HAND_SAFETY_TIMEOUT: that path
        // nulls the controller and resolves WITHOUT running settlement, so any
        // add-on queued during that hand is left unresolved too.
        //
        // Sweeping every idle tick closes both. It is a cheap no-op unless a
        // sweep is actually outstanding (the method returns immediately when
        // nothing is pending), the RPC is idempotent per ledger row, and it
        // runs BEFORE the active-player filter below so a player whose chips
        // land this tick is dealt into THIS hand rather than the next one.
        // This is the human counterpart of recoverBustedSeatedHorses().
        if (!this.isTournamentTable()) {
          /* A rebuy that missed its window is not delivered and dealt: the
             expired seat is released first (releaseExpiredBustWindows). */
          await this.releaseExpiredBustWindows();
          await this.withStepBudget(
            'pending_addons',
            ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
            this.processPendingAddOns(this.seatedPlayers)
          );
          // LEAVE_PENDING SAFETY NET (Dan 2026-08-25: "leave table is like the
          // reset button"). processLeavePending's only other caller is
          // settlement step 6, so a seat flagged during a hand that never
          // COMPLETES — the table dropped below the minimum to deal, or the
          // hand died on the safety timeout, which skips settlement entirely —
          // stayed flagged forever. The player was gone from their screen,
          // still holding the seat, chips still on the table, and nothing in
          // the idle loop looked at it. This sweeps it on every tick, alongside
          // the add-on sweep that exists for exactly the same class of orphan.
          await this.withStepBudget(
            'leave_pending',
            ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
            (async () => {
              const cashedOutIds = await this.takePreparedLeavePending();
              // Same per-player teardown settlement does, or every leaver
              // strands an FSM entry, a time bank and a pre-action behind them.
              this.releaseDepartedSeats(cashedOutIds);
            })()
          );
        }

        /* DEFERRED SIT-OUTS ORPHANED BY A HAND THAT NEVER SETTLED (2026-08-28).
         *
         * Sitting out DURING a hand is deferred: ServerTableEngineSeating.sitOut()
         * puts the id in `pendingSitOut` and settlement step 5.9 drains it. That
         * set had exactly one drain, so it shared the orphan class the add-on and
         * leave_pending sweeps immediately above were built for: a hand killed by
         * HAND_SAFETY_TIMEOUT nulls the controller and resolves WITHOUT running
         * settlement, and a hand abandoned when the table drops below the minimum
         * never settles either.
         *
         * The player's request was then silently dropped. They believed they were
         * sitting out — the client had already switched to the sat-out UI on the
         * handler's `{ success: true }` — while the engine had no sit-out state,
         * no clock, and therefore no eviction. The seat was held indefinitely.
         * That is the same reported symptom as the registration gap in
         * DisconnectEngine.sitOut(), reached by a second route, which is why both
         * are closed in one change.
         *
         * Guarded on there being no live hand: draining mid-hand is precisely
         * what the deferral exists to prevent. Both cash and tournament — a
         * tournament sit-out is never evicted, but it still has to be TRUE, or
         * the player is dealt in and blinded off while their screen says
         * otherwise. */
        if (this.handController === null && this.pendingSitOut.size > 0) {
          for (const userId of this.pendingSitOut) {
            this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
            console.log(
              `[ServerTableEngine:${this.tableId}] Deferred sit-out applied by idle sweep ` +
                `(hand never settled): ${userId}`
            );
          }
          this.pendingSitOut.clear();
        }

        // FIX 143: Bible V8 §7.12 — Exclude sitting-out players from the deal.
        // Standard online poker: sitting-out players skip the hand entirely.
        // They miss their blind and owe a dead blind when they return (§4.2).
        // Bible V8 §4.2: Also exclude players waiting for BB.
        //
        // TOURNAMENT EXCEPTION (2026-08-21): a sat-out TOURNAMENT player is
        // still DEALT IN — they post blinds and are auto-folded when action
        // reaches them (onPlayerTurn handles that instantly). Excluding them
        // from the deal would freeze their stack: no blind-off, no
        // elimination, a tournament that can never end. This is how every
        // real poker site handles tournament sit-outs.
        //
        // HIT AND RUN (owner 2026-11-06): a cash seat whose player confirmed
        // leaving with hands still owed in profit is BLINDED OFF - dealt in
        // and auto-acted like a tournament sit-out - but only while somebody
        // who is actually playing is dealt in with it. Blinded-off seats alone
        // never deal a hand among themselves.
        const candidates = this.seatedPlayers.filter(
          (p) =>
            p.stack > 0 &&
            (!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
              this.dealsInWhileSittingOut(p.user_id)) &&
            !this.waitingForBB.has(p.user_id) &&
            // A swap side holding for its partner's table (Dan 2026-09-05).
            !this.isHeldForSwap(p.user_id)
        );
        const dealable = this.admitMovedSeats(candidates);
        const activePlayers = dealable.some((p) => !this.isBlindedOff(p.user_id))
          ? dealable
          : dealable.filter((p) => !this.isBlindedOff(p.user_id));

        // Clean up rebuy map (Garbage Collection for horses no longer sitting here)
        const currentHorseIds = new Set(
          this.seatedPlayers.filter((p) => p.is_horse).map((p) => p.user_id)
        );
        for (const [horseId] of this.horseRebuys.entries()) {
          if (!currentHorseIds.has(horseId)) {
            this.horseRebuys.delete(horseId);
          }
        }

        // DEAD-TABLE / ZOMBIE-SEAT RECOVERY (2026-08-15, live E2E finding):
        // after a mid-hand engine restart the table hydrates from table_seats
        // with horses whose stacks were already committed to the aborted
        // hand's pot (stack 0, left_at NULL). Settlement's auto-rebuy step
        // only scans the players OF A COMPLETED HAND, so hydrated 0-stack
        // horses are invisible to it forever: with fewer than 2 funded seats
        // the table slept in the branch below with every seat showing 0
        // chips (dead table), and with 2+ funded seats the zombies sat out
        // eternally while others played around them (live DB showed tables
        // running 2-handed with five 0-stack horses seated). Run the same
        // rebuy-or-remove routine every idle tick — it is a no-op when no
        // seated horse is busted, and per-horse attempts are throttled.
        if (!this.isTournamentTable()) {
          await this.withStepBudget(
            'recover_busted_horses',
            ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
            this.recoverBustedSeatedHorses()
          );
          /* THE HUMAN HALF OF THE SAME SWEEP (Dan 2026-08-28): "MAKE SURE THAT
             THE USER GETS REMOVED FROM THE TABLE AS SOON AS THEY HAVE NO CHIPS."
             Deliberately adjacent to the horse recovery above and running on the
             same tick, because CLAUDE.md 10.5 requires the two to be identical
             from the outside — a felt that clears a busted horse's seat promptly
             and leaves a busted human's sitting there is a tell either way round.

             HERE rather than beside the rebuy pause at the end of the hand, and
             the reason is worth writing down: settlement fires postHandTasks
             WITHOUT awaiting it, and postHandTasks commits the accepted hand. So
             at the end of a hand the busted stack may not have reached the
             database yet, and a check there would read a stale non-zero stack
             and skip the removal — permanently, because on the next pass the
             player is no longer in `activePlayers` to be noticed. The top of the
             loop is AFTER `await postHandTasksPromise` and after
             loadSeatedPlayers, so `this.seatedPlayers` is freshly authoritative.
             The rebuy decision window has already opened by then, at the
             end of the previous hand. */
          await this.withStepBudget(
            'stand_up_busted_players',
            ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
            this.standUpBustedCashPlayers()
          );
        }

        if (activePlayers.length < this.minPlayersToDeal()) {
          // Bible V8 §3.1: Table FSM — running → waiting (not enough players).
          // "Enough" is the host's AutoStart figure now, not a hard-coded 2 —
          // see minPlayersToDeal on the base class, which the watchdog reads
          // too so the two cannot disagree
          if (this.tableFSM.state === 'running') {
            this.tableFSM.transition('waiting');
          }
          this.setLoopPhase('idle_not_enough_players');
          /* NOBODY WAITS FOR A BLIND THAT CANNOT ARRIVE (2026-09-11).
             `activePlayers` above excludes a player waiting for the big
             blind, so a table whose seats are mostly waiters reads as short
             and sleeps here - and sleeping is what stops the big blind that
             would have released them. Seven live must-move tables were shut
             that way, one for an hour and a half with six funded seats on it.
             See releaseWaitersNoBlindCanReach: it fires only when letting
             everyone in actually starts the game, and the released seat is
             still not a veteran, so the button rule is untouched. */
          this.releaseWaitersNoBlindCanReach();
          // MUST-MOVE (Slice 2; moved here 2026-09-05): a table with no hand
          // to finish is at a hand boundary all the time, so every pending
          // move lands now, announced or not. This used to run in the
          // leave_pending sweep above, on EVERY iteration - which executed a
          // move milliseconds after the deal had announced "Moving After
          // This Hand", before the hand.
          await this.executeIdleSeatMoves();
          await this.withStepBudget(
            'idle_cluster_closed',
            ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
            this.stopIfClusterTableClosed()
          );
          if (!this.lifecycleCanMutate()) return;
          // The freshly adopted idle roster must also replace the hub's last
          // hand snapshot. Otherwise a late subscriber sees departed chairs
          // even though GET /state and the native roster are already empty.
          await this.broadcastCurrentState();
          // A completed short-handed sweep is real progress just like the
          // startup waiting sweep. Stamp after all awaited idle work so a
          // hung read or move remains visible to the existing watchdog.
          //
          // NOT WHEN THE GATE ITSELF IS THE REASON (#10741, 2026-11-13): if the
          // seats this pass judged dealable already reach the minimum and a
          // hold below the gate still left it short, the table is stuck, not
          // waiting. Leaving the clock alone lets the stall watch and /health
          // see it (it reported 0 stalled while four FLO8 tables sat for hours).
          if (
            !(
              candidates.length >= this.minPlayersToDeal() &&
              dealable.some((p) => !this.isBlindedOff(p.user_id))
            )
          ) {
            this.markProgress();
          }
          await this.waitForPlayersPause(3000);
          continue;
        }

        // SPIN REVEAL HOLD (2026-08-21): the table may not deal while the
        // shared wheel is still running. Re-checked in short slices so a
        // resume is responsive and the loop stays interruptible. Each slice
        // is liveness (2026-10-19): see waitOneDealHoldSlice.
        if (this.dealHoldUntilMs > Date.now()) {
          await this.waitOneDealHoldSlice();
          continue;
        }

        // MYSTERY BOUNTY REVEAL GATE (Dan sections 21-26, 61-65). The table
        // waits for the chest, and for EVERY chest behind it — the button may
        // not move until the queue is empty (sections 25 and 64). This sits
        // immediately before dealHand(), which is the single place the button
        // advances and the blinds are posted, so closing the gate here is what
        // makes "no button move, no next hand, no blinds, no action timers"
        // one condition rather than four.
        //
        // Deliberately a COUNT and not a deadline; see beginBountyReveal().
        // Entries expire on their own, so a settle path that dies mid-reveal
        // costs an animation, never a wedged table.
        if (this.hasOpenBountyReveal()) {
          this.setLoopPhase('mystery_bounty_hold');
          await this.sleep(250);
          continue;
        }

        // Bible V8 §3.1: Table FSM — waiting → seating → running (players returned)
        if (this.tableFSM.state === 'waiting') {
          this.tableFSM.transition('seating');
          this.tableFSM.transition('running');
        }

        // THE PARTICIPANT MANIFEST RIDES THE REST (Dan 2026-11-05: the next
        // cash hand starts within two seconds). The roster is final here, so
        // its one round trip starts now and overlaps the seat-move notice and
        // the rest instead of following them. dealHand uses it only when the
        // roster, stacks, hand number and lease it was asked for are exactly
        // the ones being dealt; anything else is captured fresh, as before.
        if (!this.isTournamentTable()) {
          await this.settlePreparedHandNumber();
          if (!this.lifecycleCanMutate()) return;
          this.prepareCashHandManifest(activePlayers);
        }
        // NEW-ARRIVAL TIME-BANK READS RIDE THE REST (2026-11-25, cash_bust &
        // tournament all_in_showdown hand-gap hardening). A player arriving via
        // a tournament seat move or fresh cash seat has no cached bank or
        // auto-activate preference on this table yet. Starting both read-only
        // queries here (only while an active rest is open and no pause blocks
        // the upcoming deal) overlaps announce_seat_moves, the rest, and F06
        // begin instead of blocking dealHand serially.
        if (
          this.nextHandNotBeforeMs !== null &&
          !this.terminalCloseoutPaused &&
          this.tournamentMovePauseOwners.size === 0
        ) {
          this.prepareTimeBankReads(activePlayers);
        }

        // MUST-MOVE (Slice 2): a player with a planned move is told now, once,
        // that they move after this hand - HERE, immediately before the deal,
        // so the notice only ever speaks of a hand that is about to be dealt
        // (2026-09-05: it used to run at load_seats, on idle iterations too).
        // Bounded like every other step.
        const movesKnown = await this.withStepBudget(
          'announce_seat_moves',
          ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
          this.announcePendingSeatMoves()
        );
        if (!movesKnown) {
          if (!this.lifecycleCanMutate()) return;
          await this.sleep(3000);
          continue;
        }
        if (this.terminalCloseoutPaused || this.tournamentMovePauseOwners.size > 0) {
          if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
          await this.awaitPauseGate();
          if (!this.running) break;
          continue;
        }

        // THE REST ENDS HERE (Dan 2026-09-07). Everything above this line
        // since the hand-free broadcast - the settlement barrier, the roster
        // read, the sweeps, the seat-move notice - ran under the armed rest;
        // this waits out whatever of it is left, records how long the felt
        // actually waited, and only then deals.
        // A tournament with F06 admission reserves its permit under the rest
        // (hand delay 2026-11-18): it stops F06_RESERVE_LEAD_MS short here and
        // dealHand finishes the rest after the reservation. Every other table
        // waits the whole rest here, as before.
        if (this.reservesPermitUnderTheRest()) await this.awaitNextHandRestLead();
        else await this.awaitNextHandRest();
        // A pause may arrive while the roster, rest or blind read is pending.
        // (2026-09-25) This is also where the Cluster halt read with the
        // roster, under the rest, is honoured - the freshest value this
        // engine holds, checked with nothing awaited between it and the deal.
        // No second read here on purpose: the two-second rest is law
        // (the-next-hand-deals-two-seconds-after-completion), and a halt
        // written inside it is made safe by the acknowledgement protocol - the
        // commit waits until this table parks after the one hand it dealt.
        // Return through the owner's gate before using the prepared hand.
        if (this.isNextHandPaused()) {
          if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
          // The four POLLED owners have no gate to wait on. awaitPauseGate
          // returns immediately when only one of them is raised, and this
          // branch then `continue`s - a hot spin. The gate is for the owners
          // that something in this process will release.
          if (
            !this.adminPauseLock &&
            !this.maintenanceLock &&
            !this.dealingHaltLock &&
            !this.operatorFloorPaused
          )
            await this.awaitPauseGate();
          if (!this.running) break;
          continue;
        }

        // THE LAST LOOK (2026-10-24): a Main seat planned, or a player arriving
        // here, after this iteration's reads goes round once more instead of
        // dealing a stale roster. Synchronous, so the rest stays two seconds.
        if (this.seatBoundaryChangedUnderRest()) continue;

        /* The event loop may have resumed after the local lease deadline but
           before its raw timeout callback got CPU. Re-prove authority at the
           sole new-hand edge; a stale dealer cannot allocate a hand number,
           move the button, post blinds, or deal one more card. */
        if (!this.lifecycleCanMutate()) return;
        if (this.terminalCloseoutPaused || this.tournamentMovePauseOwners.size > 0) {
          if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
          await this.awaitPauseGate();
          if (!this.running) break;
          continue;
        }

        // Deal hand (self-transition: running → running for next hand)
        this.setLoopPhase('dealing');
        this.beginCompletionPresentation(activePlayers);
        await this.dealHand(activePlayers);
        // completionPresentation (Seating): the chair stays until its pot is pushed.
        if (!this.running) this.endCompletionPresentation();
        this.consecutiveErrors = 0;
        // The last look after a rest finished inside dealHand refused the
        // deal; its reserved permit was released there. Nothing was dealt,
        // so there is no hand to present: go round. The next iteration's
        // pre-deal checks park the table through the owner's gate, so nothing
        // parks here, between dealHand and the hand-free broadcast (law:
        // a-break-never-starts-in-the-middle-of-a-hand).
        if (this.dealAbandonedAtRestEnd) {
          this.dealAbandonedAtRestEnd = false;
          this.endCompletionPresentation();
          if (!this.running) break;
          continue;
        }

        // Bible V8 §4.23: Formal cleanup timing between hands.
        //
        // ── Dan 2026-08-18: "stop rushing the showdowns" ──
        //
        // This was a flat 1.5s of result display for every hand. That is fine
        // for "everyone folded, one player wins", where there is nothing to
        // read - but nowhere near enough for a showdown, where a player is
        // trying to take in several opponents' hole cards, the winning hand
        // name and the pot shipping inside the same window. It got worse the
        // same day: showdowns now turn EVERY hand face up instead of only the
        // winner's, so there is strictly more to look at than when 1.5s was
        // chosen.
        //
        // The pause is now split by what actually happened. A showdown gets
        // time proportional to how many hands there are to read; a fold-win
        // keeps the original brisk pace, because stretching that one out only
        // slows the game for no benefit. Still fully deterministic - no
        // randomness - so hands-per-hour stays predictable.
        if (this.running) {
          // currentHandShowdownResults is populated on the SHOWDOWN event with
          // one entry per player who reached it. 2+ means a real showdown with
          // cards face up; 0 or 1 means the pot was never contested to the end.
          const showdownHands = this.currentHandShowdownResults.length;
          const wentToShowdown = showdownHands >= 2;

          // ── Dan 2026-08-20: "if a user wins a hand by raising and taking it,
          //    the pot animation must be shipped to the player who won — many
          //    steps and animations are being skipped." ──
          //
          // 1500ms could not physically contain the uncontested-win sequence.
          // The client plays it as two ORDERED beats now (bets sweep into the
          // pot, 700ms; then the pot travels to the winner, 700ms) plus a beat
          // to actually read who won. That is ~1400ms of motion before anything
          // can be read, so the old window cut the pot push off mid-flight and
          // the next hand was already dealing. Every fold win looked like the
          // pot teleported.
          //
          // 2600ms is the same base a heads-up showdown already gets: sweep
          // (700) + ship (700) + ~1200ms to register the winner. Hands/hour
          // drops slightly and that is the intended trade — Dan's rule is that
          // no beat is ever skipped.
          // ── Dan's hand-completion law (2026-08-21) ──────────────────────
          //
          // "A HAND IS NOT COMPLETED, UNTIL THE WINNING HAND IS SHOWN AT SHOW
          //  DOWN AND IDENTIFIED, THE PUSH POT ANIMATION, WITH THE POT TOTAL
          //  HAS RAN. AND ACTUALLY PUSHED THE POT TO THE WINNER, THAT THE
          //  CARDS ARE MUCKED."
          //
          // The hold is no longer three hand-written numbers that drift from
          // whatever the client actually animates. It is DERIVED from the
          // animation spec both sides share (src/config/handCompletionSpec.ts,
          // mirrored under server/src/config/), so the table always waits for
          // the real sequence: showdown read -> bets sweep -> pot push
          // carrying its total -> muck.
          //
          // This fixed a live truncation: the pot-win float runs 2200ms and
          // only starts after the 700ms sweep, so 2900ms of animation was
          // being cut off by a 2600ms hold and the next hand was dealt over
          // the number telling the player what they had just won.
          const ritStreetsPerRun = [3, 4, 5].filter(
            (n) => n > this.currentHandRitBaseBoardCount
          ).length;
          const ritRevealMs =
            this.currentHandRitBoards >= 2
              ? Math.round(
                  ritRevealTimelineMs({
                    runs: this.currentHandRitBoards,
                    streetsPerRun: ritStreetsPerRun,
                    speed: 1,
                  }).doneAt
                )
              : undefined;
          const resultDisplayMs = handCompletionHoldMs({
            wentToShowdown,
            showdownHands,
            bbjHit: !!this.currentHandBBJHit?.hit,
            // POKERBROS PARITY 2026-08-26: a run-it-twice hand's boards are
            // revealed street by street CLIENT-side after settlement — the
            // hold covers that whole timeline (spec RIT_* constants) so the
            // next hand can never deal over a board still turning its river.
            ritRuns: this.currentHandRitBoards,
            // Streets each board still deals: flop at 3 cards, turn at 4,
            // river at 5 — count the stops past the shared base board.
            ritStreetsPerRun,
            // MULTI-POT FIX 2026-08-28: how many award groups the client is
            // about to animate, counted the SAME way it groups them — one per
            // (board, pot, hi/lo half) that actually pays. Without this the
            // hold was flat and the last winner's "+N" float was cut off by
            // the board clear on every side pot and every hi-lo split.
            potAwardGroups: countAwardGroups(this.currentHandPerPotAwards),
            // Dan 2026-10-24: an all-in showdown keeps the tabled hands and
            // the announced winner up two seconds longer.
            allInShowdown: this.currentHandAllInShowdown,
            // Hand delay 2026-11-18: the 500 ms bets sweep is held only when
            // the felt plays it. A single-board showdown whose river carried
            // no chips (an all-in run out, a river checked through) has
            // nothing left to sweep, and TablePage ships its pot at once.
            betsSweepOwed: showdownSweepOwed({
              wentToShowdown,
              ritRuns: this.currentHandRitBoards,
              boardCardCount: this.currentHandCommunityCards.length,
              actions: this.currentHandActions,
            }),
          });

          // Phase 1: the completion sequence actually plays out. When this
          // sleep ends the hand IS completed in Dan's 2026-08-21 sense: the
          // winning hand shown, the pot pushed with its total, the cards
          // mucked.
          this.setLoopPhase('post_hand_hold');
          await this.awaitHandCompletionDisplay(resultDisplayMs);
          // The pot has been pushed: deferred leavers' chairs may go now.
          this.endCompletionPresentation();
          // Phase 2: the hand-free broadcast. Clients animate the board clear
          // from it, and it is what makes the Rabbit Hunt button visible.
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState()); // Sends clean state (no hand in progress)
          // Phase 3: THE REST (Dan 2026-09-07: "THE NEXT HAND 2 SECONDS AFTER
          // THE HAND IS COMPLETED"). One number, HAND_COMPLETION.NEXT_HAND_REST_MS,
          // between completion and the next deal. The board clear
          // (boardClearMs, ~0.4-0.6s), the Rabbit Hunt window (Dan 2026-09-05,
          // RABBIT_HUNT_WINDOW_MS, the same number) and every piece of
          // next-hand bookkeeping live INSIDE it.
          //
          // It is ARMED here and AWAITED immediately before dealHand
          // (awaitNextHandRest), not slept here. Before 2026-09-07 the engine
          // slept the clear and the window at this point and only THEN went to
          // the top of the loop to wait for settlement, reload the roster, run
          // the seat sweeps and allocate a hand number - a chain of PostgREST
          // round trips at the 250-700ms each really costs from the engine
          // box. Measured on production that evening: p50 11.2s, p90 20.6s
          // from one hand's end to the next hand's start, against a designed
          // 2.25-2.65s. Arming the deadline first lets all of that run under
          // the rest, and the felt waits for whichever finishes last.
          //
          // Unconditional, on every hand, with nothing to branch on between
          // the broadcast and the arming - a rest that varied with the deck
          // would tell the table what the deck still held (CLAUDE.md 10.5:
          // timing is part of the treatment). The per-user "hide the button"
          // setting does not shorten it. boardClearMs is the floor, so the
          // clear animation can never outlive the rest whatever the constants
          // are set to.
          this.armNextHandRest(
            Math.max(HAND_COMPLETION.NEXT_HAND_REST_MS, boardClearMs(wentToShowdown))
          );
          const restMs = Math.max(HAND_COMPLETION.NEXT_HAND_REST_MS, boardClearMs(wentToShowdown));

          // ── Dan's Rebuy Pause (2026-08-24) ──
          // Give busted players 5 seconds to process the UI modal and hit rebuy before the next hand starts.
          // activePlayers refers to the players DEALT into this hand (so they started > 0 chips).
          // If they now have 0, they just busted.
          //
          // EVERY PLAYER, HORSE OR HUMAN (Dan 2026-08-27). This filter used to
          // carry `&& p.is_horse === false`, so the table held for five seconds
          // when a human busted and snapped straight into the next hand when a
          // horse did. Dan: "YES IT STILL NEEDS TO THE SAME 5 SECOND PAUSE TO
          // REBUY. NOT EVERY HORSE ALWAYS REBUYS IN THE CASH GAMES, AND IF YOU
          // DIDN'T GIVE THEM THE SAME EXACT FEATURES AND FUNCTIONALITY, PEOPLE
          // WOULD NOTICE!"
          //
          // He is right, and the tell is the RHYTHM of the table rather than
          // any one hand: a seat whose bust never costs the table a beat is a
          // seat everybody can identify as a horse. The pause is also not
          // ceremonial for horses — the stop-loss (two rebuys) and an empty
          // club treasury both mean a horse genuinely may not come back, so
          // the window it is given to return has to be the same window.
          //
          // See CLAUDE.md section 10.5. There is no "equal outcome by a
          // different mechanism" exemption: timing is part of the outcome.
          let rebuyPauseMs = 0;
          const justBustedPlayers = activePlayers.filter((p) => p.stack === 0);
          if (justBustedPlayers.length > 0) {
            let needsRebuyPause = false;
            if (!this.isTournamentTable()) {
              /* THE TWENTY SECONDS START AT THE BUST (Dan 2026-11-09), not at
                 the first sweep that notices the empty stack: that sweep runs
                 after the pause below, which would hand out twenty-five. */
              this.noteCashBust(justBustedPlayers);
              /* THE OFFER LEAVES WITH THE BUST (2026-11-11). The wallet is
                 judged and the rebuy sheet told its deadline here, not at the
                 next boundary sweep: that sweep runs after the pause below and
                 the next hand's bookkeeping, which on a slow table outlasted
                 the twenty seconds, so the sheet opened without its clock. */
              const bustWallets = await this.offerCashBustWindows(justBustedPlayers);
              /* CAN THEY ACTUALLY COME BACK? (Dan 2026-08-28)
               *
               * "IN A CASH GAME, CHECK IF THEY HAVE ENOUGH CHIPS TO REBUY, (40
               * BB MINIMUM). IF THEY DO, YOU GIVE THEM THE 5 SECOND PERIOD TO
               * REBUY OR DECLINE."
               *
               * This was an unconditional `true`, so the felt stopped for five
               * seconds on every cash bust including the ones where the player
               * had nothing left to buy in with. That is a stall the table pays
               * for on behalf of a decision nobody can make — and, per the
               * rhythm argument in CLAUDE.md 10.5, a pause that happens when
               * nothing can come of it is as much of a tell as a missing one.
               *
               * An UNREADABLE balance counts as CAN afford. Erring toward the
               * pause costs five seconds; erring away from it takes the rebuy
               * window off somebody who had the money, and then
               * standUpBustedCashPlayers below removes them for it. Same
               * fail-open reasoning as the tournament branch underneath. */
              needsRebuyPause = await this.anyBustedPlayerCanAffordARebuy(
                justBustedPlayers,
                bustWallets
              );
              if (!needsRebuyPause) {
                console.log(
                  `[ServerTableEngine:${this.tableId}] No rebuy pause - none of ` +
                    `${justBustedPlayers.map((p) => p.username).join(', ')} can cover this ` +
                    `table's minimum buy-in`
                );
              }
            } else if (this.tableInfo?.tournament_id) {
              /**
               * Dan 2026-08-30: "REBUYS IN A TOURNAMENT SHOULD NOT PAUSE THE
               * ACTION." The 5-second rebuy pause is CASH-ONLY. A busted
               * tournament player's rebuy decision window lives in the
               * elimination sweep (REBUY_DECISION_GRACE_MS in
               * TournamentManagerEliminations).
               *
               * 2026-11-20: Removed the dead blocking `supabase.from('tournaments')`
               * round-trip that used to sit here purely to log that the table
               * does not pause. Because this runs immediately after
               * `armNextHandRest`, that unnecessary DB read burned 200-700ms+
               * of the 1500ms rest on every tournament bust (especially
               * all_in_showdown hands) before emitting `seat_left`, waking
               * TournamentManager, or entering `prepareNextHand()`.
               *
               * The hand-stack RPC commits stack=0, tournament_players=0,
               * the physical seat exit and the table count in one database
               * transaction. The engine only publishes that committed fact
               * and wakes the rebuy/elimination state machine; it never
               * performs a second compensating seat or roster write.
               */
              for (const player of justBustedPlayers) {
                if (!player.user_id) continue;
                this.hub?.emitEvent(this.tableId, {
                  type: 'seat_left',
                  table_id: this.tableId,
                  user_id: player.user_id,
                  reason: 'busted_awaiting_rebuy_decision',
                  timestamp: Date.now(),
                } as never);
              }

              // Avoid double-notifying TournamentManager when Settlement already
              // fired handCompleteCallback for this exact hand at HAND_COMPLETE
              // (2026-11-25, root cause #4: the duplicate post-hold wake fired
              // right at armNextHandRest t=0, launching a redundant elimination
              // sweep and duplicate seat-head/consolidation pressure). Keep the
              // fallback active whenever Settlement did not notify this hand.
              if (
                this.handCompleteCallback &&
                justBustedPlayers.length > 0 &&
                this.handCompleteCallbackNotifiedHandNumber !== this.handCount
              ) {
                try {
                  this.handCompleteCallback(
                    this.tableId,
                    justBustedPlayers
                      .filter((player) => !!player.user_id)
                      .map((player) => ({ user_id: player.user_id!, stack: 0 }))
                  );
                } catch (wakeErr) {
                  reportError(wakeErr, 'ServerTableEngine.busted_fallback_wake_failed', {
                    tableId: this.tableId,
                  });
                }
              }
            }

            if (needsRebuyPause) {
              console.log(
                `[ServerTableEngine:${this.tableId}] Rebuy pause (<=5s) for: ${justBustedPlayers.map((p) => p.username).join(', ')}`
              );
              this.setLoopPhase('rebuy_pause');
              // Overlap independent next-hand inputs with the rebuy pause so a
              // full 5s pause does not pay hand-number allocation or stale
              // table-config reads sequentially after the pause ends.
              this.ensurePreparedHandNumber();
              void this.refreshRakeConfig().catch(() => {});
              void this.refreshDealingHalt().catch(() => {});
              /* SNAP-CONTINUE 2026-08-27. Dan's rule has two halves and only
                 one of them was built: "...to allow the player to rebuy in,
                 without skipping the hand, OR SNAP CONTINUES IF THEY CLICK NO
                 TO THE REBUY."

                 This was `await this.sleep(5000)` — a bare setTimeout with no
                 handle. `rejectedRebuys` was a WRITE-ONLY Set: the entire
                 decline chain (TablePage -> POST /reject_rebuy ->
                 engine.rejectRebuy) ended in a `.add()` that nothing read, so
                 the table sat out all five seconds whatever the player clicked.
                 The handler's own docblock described the fast-forward it never
                 got.

                 waitForRebuyDecisions returns the instant every busted seat has
                 answered — declined, or rebought (stack positive again). It
                 covers horses by the same test, because the pause has to look
                 identical from the outside either way. */
              const rebuyPauseStart = Date.now();
              await this.waitForRebuyDecisions(
                justBustedPlayers
                  .filter((p) => !this.wasBustedSeatReleasedThisHand(p))
                  .map((p) => p.user_id)
                  .filter(Boolean),
                REBUY_PAUSE_MAX_MS
              );
              rebuyPauseMs = Math.max(0, Math.round(Date.now() - rebuyPauseStart));
            }
          }
          // Incident 075013fd lane 3 + incident 1e532243 parity hardening:
          // record actual pause times and bounded boolean shape facts so the
          // NEXT hand's hand_history.cadence lets fn_ca_hand_gap_unintended_delay
          // grade cash_bust, rit, all-in call/blind showdowns, and conservative
          // sweep holds with zero +500 ms discrepancy against handCompletionHoldMs.
          const priorBetsSweepOwed = showdownSweepOwed({
            wentToShowdown,
            ritRuns: this.currentHandRitBoards,
            boardCardCount: this.currentHandCommunityCards.length,
            actions: this.currentHandActions,
          });
          this.pendingPriorHandCadence = {
            hold_ms: Math.round(resultDisplayMs),
            rest_ms: Math.round(restMs),
            rebuy_pause_ms: rebuyPauseMs,
            ...(ritRevealMs !== undefined ? { rit_reveal_ms: ritRevealMs } : {}),
            all_in_showdown: this.currentHandAllInShowdown,
            bets_sweep_owed: priorBetsSweepOwed,
          };

          // ── A BREAK NEVER STARTS IN THE MIDDLE OF A HAND (Dan 2026-11-06) ──
          //
          // "ANY AND ALL SCHEDULED BREAKS OR MAINTENANCE BREAKS MUST FINISH THE
          //  CURRENT HAND THEY ARE ON, BEFORE THE BREAK STARTS. BREAKING IN THE
          //  MIDDLE OF THE HAND MAKES THE PLATFORM 'FEEL BROKEN'."
          //
          // Hand-for-hand, the synchronized tournament break, the maintenance
          // break and every other pause owner park HERE - after the hand is
          // completed in the 2026-08-21 sense (winner shown, pot pushed with its
          // total, cards mucked) AND after the hand-free broadcast above has
          // cleared the felt. This park used to sit immediately after
          // dealHand(), BEFORE both: settlement had run, but the completion
          // display and the clean-state broadcast were deferred until the break
          // ENDED. For the whole break every player and spectator looked at the
          // last action of the hand frozen on the felt - bets in front, ALL IN
          // badges, an unpushed pot, the winner's stack not yet credited -
          // under a "Break: Paused" clock (40 Chip Bounty Freezeout Table 4,
          // hand 56221104, 2026-11-07 03:55:25 UTC to 04:05). The table is
          // parked only once the hand is visibly over, which is also what
          // areAllTablesParked() waits for before a break's countdown begins.
          //
          // A player who busted on that hand is dealt with BEFORE the park too
          // (Dan 2026-11-06): the seat_left publication and the elimination /
          // rebuy wake above run first, and a cash bust gets its rebuy window,
          // so nobody sits through a break on an empty stack waiting to be told
          // they are out.
          if (
            (this.handForHandPaused ||
              this.weeklyPayoutPauseOwners.size > 0 ||
              this.maintenancePaused ||
              this.finalTableDealPaused ||
              this.terminalCloseoutPaused ||
              this.tournamentMovePauseOwners.size > 0) &&
            this.running
          ) {
            this.setLoopPhase('parked_for_pause');
            if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
            await this.awaitPauseGate();
          }
        }
      } catch (err) {
        // A hand that died never reaches its completion hold (completionPresentation).
        this.endCompletionPresentation();
        const errMsg =
          err instanceof Error
            ? err.message
            : (err as any)?.message ||
              (typeof err === 'object' ? JSON.stringify(err) : String(err));
        // BUG-error reporting-7463185461 FIX: 'fetch failed' is the Node.js wording for
        // a transient Supabase network blip — same as browser's 'Failed to fetch'.
        // Both must be listed or they increment consecutiveErrors and fire error reporting.
        // The list this used to carry inline now lives on the base, because
        // `start()` needs the same answer and a second copy is how the two
        // paths came to disagree — survivable here, fatal there.
        const isTransient = ServerTableEngineBase.isTransientDbError(err);

        // A blown step budget is the loop reporting that it is ALIVE and
        // waiting, so it must not read to the watchdog as a dead loop. This
        // is the same call the 45s postHandTasks bound above already makes,
        // for the same reason.
        if (errMsg.includes('deal_step_timeout')) {
          this.markProgress();
          /* AN IDLE TABLE'S SLOW READ IS NOT AN ERROR (2026-10-09). A step
             budget blown while the table waits on people (no hand in flight,
             nothing owed to anyone, the loop retries in seconds) is a slow
             database read, not a dealing failure: on 2026-10-09 every one of
             the day's deal_step_timeout reports was idle_cluster_closed. It
             still marks progress and is still logged; a budget blown while a
             hand is being dealt is still reported. */
          if (ServerTableEngineDealing.IDLE_LOOP_PHASES.has(this.loopPhase)) {
            console.warn(
              `[ServerTableEngine:${this.tableId}] idle step over budget (${this.loopPhase}): ${errMsg}`
            );
          } else {
            reportError(err, 'ServerTableEngine.' + this.tableId + '.deal_step_timeout', {
              phase: this.loopPhase,
              handCount: this.handCount,
            });
          }
        }

        // IN-LIFE ORPHANED RESERVED PERMIT (2026-11-12, issue #10564). A
        // `reserved` F06 permit this live generation left behind - its
        // in-memory owner lost across a break or balancing boundary - refuses
        // every allocation with f06_allocation_unproven. resolveUnstartedF06Permit
        // needs the live permit object (this dealer holds none), and the
        // abandoned-generation door only fires once this generation is dead,
        // so nothing in this process clears it short of a watchdog kill and
        // rebuild. Decide it here, in place, once per refusal, through the
        // evidence-guarded cancel door, gated to this dealer's own generation.
        if (!isTransient && errMsg.includes('f06_allocation_unproven')) {
          let reconciled: F06OwnReservedReconcileOutcome = 'skipped';
          try {
            reconciled = await this.reconcileOwnUnresolvedReservedPermit();
          } catch (reconcileErr) {
            reportError(
              reconcileErr,
              'ServerTableEngine.' + this.tableId + '.own_reserved_permit_reconcile_failed'
            );
          }
          if (reconciled === 'resolved') {
            if (this.noteOwnReservedResolveShouldFastRecover()) {
              this.recordRecoveryEvent(
                'in_life_reserved_permit_resolved',
                'allocation_unproven:own_generation'
              );
              this.consecutiveErrors = 0;
              this.markProgress();
              await this.sleep(250);
              continue;
            }
            // Repeated resolves with no hand dealt between them: a second fault
            // is re-orphaning a permit every pass. Stop masking - fall through
            // to the normal error count and backoff so the >=10 self-kill and
            // the zombie watchdog catch the table, and page it now.
            reportError(
              new Error(
                'own-reserved permit resolved repeatedly with no hand dealt; letting the stall surface'
              ),
              'ServerTableEngine.' + this.tableId + '.own_reserved_permit_resolves_unbounded'
            );
          }
        }

        if (!isTransient) {
          this.consecutiveErrors++;
        }

        const backoffMs = Math.min(3000 * Math.pow(2, this.consecutiveErrors - 1), 30000);

        if (!isTransient) {
          reportError(
            err,
            `ServerTableEngine.${this.tableId}.deal_error_attempt_${this.consecutiveErrors}`
          );
        } else {
          console.warn(
            `[ServerTableEngine:${this.tableId}] Transient network error during deal cycle:`,
            errMsg
          );
        }

        if (this.consecutiveErrors >= 10) {
          reportError(
            new Error(`[ServerTableEngine:${this.tableId}] Too many errors - stopping`),
            `ServerTableEngine.${this.tableId}.too_many_errors_stopping`
          );
          // FIX 2026-08-22: was `this.running = false` alone, which left a
          // half-dead engine — deadlines armed, hand safety timer live,
          // handController possibly non-null — that the reaper then deleted
          // WITHOUT ever cleaning up. killForRestart does the full teardown
          // (ownership-guarded) and lets discovery rebuild a fresh engine.
          this.killForRestart('dealing_loop_10_consecutive_errors');
        } else {
          await this.sleep(backoffMs);
        }
      }
    }
  }

  /**
   * ONE SLICE OF A DEAL HOLD, AND THE SLICE IS LIVENESS (2026-10-19).
   *
   * A deal hold (`holdDealingUntil`) stops the table ON PURPOSE: the Spin
   * reveal, the add-on break, a mystery-chest reveal, and - since #7367 - a
   * prepared tournament launch, whose tables are seated minutes before the
   * advertised start and held to that instant. The loop waits it out here in
   * slices of at most one second.
   *
   * This wait used to be the one waiting branch of the loop that never called
   * markProgress(); wait-for-players, the idle sweep and the settlement wait
   * all do. While the hold stood that did not matter, because
   * isPausedByDesign() reads `dealHoldUntilMs > Date.now()`. But the progress
   * clock went on ageing underneath it, and the moment the hold expired the
   * table stopped being paused and was judged on a clock that had last moved
   * before the hold began. Every table of a prepared launch was condemned at
   * its start instant: GameServer's 180 s sweep fenced them as
   * `tournament_table_zombie:load_next_hand_inputs` / `refresh_blinds` with
   * hand_count 0 - 85, 88 and 46 tables at 01:30, 03:30 and 05:30 UTC on
   * 2026-10-19 - delaying every first deal and paging the kill-storm alert.
   *
   * So each slice that comes back proves the loop is alive and says so, the
   * same way the settlement wait does. The stamp is written AFTER the awaited
   * sleep, so it is earned by the loop returning, not by entering the branch;
   * a loop wedged anywhere else never reaches it, and a table whose loop died
   * under a hold still carries an aged clock when the hold expires.
   *
   * This exempts nothing new. While the hold stands the table is already
   * paused by design; this only moves the start of the 180 s window from
   * "when the hold began" to "when it ended". Every hold is a finite wall
   * clock (launch start, booked start, spin `effectiveHold`, add-on break end,
   * chest deadline), and once it passes the table is judged exactly as before.
   */
  protected async waitOneDealHoldSlice(): Promise<void> {
    this.setLoopPhase('spin_reveal_hold');
    await this.sleep(Math.max(0, Math.min(this.dealHoldUntilMs - Date.now(), 1000)));
    if (!this.lifecycleCanMutate()) return;
    this.markProgress();
  }

  /**
   * ONE SLICE OF AN ADMIN OR MAINTENANCE LOCK, AND THE SLICE IS LIVENESS
   * TOO (2026-10-19).
   *
   * `adminPause()` and `setMaintenanceLock(true)` stop a table on purpose
   * (POST /admin/pause, /admin/maintenance). They are POLLED owners: nothing
   * releases a gate, the loop re-reads the flag every three seconds. This
   * wait was the last polled branch of the loop that never stamped progress
   * - the Cluster halt and the operator floor boundary both do - so the clock
   * kept ageing for the whole lock. The moment an operator resumed a table
   * paused for more than three minutes, `adminResume()` moved the FSM back to
   * 'running', the table stopped reading as parked, and GameServer's 180 s
   * sweep condemned it on a clock that had last moved before the pause:
   * a healthy table rebuilt the instant it was allowed to deal, which is the
   * same shape as the prepared-launch kills fixed by #7426.
   *
   * Stamped AFTER the awaited sleep, so it is earned by the loop returning
   * while the engine may still mutate; a loop wedged anywhere else never
   * reaches it. Once the lock lifts the table owes the 180 s clock from that
   * instant, exactly as before.
   */
  protected async waitOneAdminLockSlice(): Promise<void> {
    this.setLoopPhase(this.adminPauseLock ? 'admin_pause_lock' : 'maintenance_lock');
    await this.sleep(3000);
    if (!this.lifecycleCanMutate()) return;
    this.markProgress();
  }

  /** Read fresh hand inputs only after the settlement and pause gates. */
  /**
   * THE REST (Dan 2026-09-07). Armed at the hand-free broadcast, awaited
   * immediately before the next deal. See the note where it is armed.
   */
  protected armNextHandRest(restMs: number): void {
    const now = Date.now();
    // Absorb hold-timer overshoot into the rest deadline so two consecutive
    // setTimeout sleeps (post_hand_hold + next_hand_rest) cannot stack their
    // event-loop jitter past ENGINE_BETWEEN_HANDS_BUDGET_MS. Never shorten the
    // rest below the board-clear floor or by more than MAX_HOLD_OVERSHOOT_ABSORB_MS
    // so client board-clear and Rabbit Hunt visibility stay intact.
    const holdOvershootMs =
      this.lastHoldDeadlineMs !== null ? Math.max(0, now - this.lastHoldDeadlineMs) : 0;
    this.lastHoldDeadlineMs = null;
    const minVisibleRestMs = Math.min(restMs, HAND_COMPLETION.BOARD_CLEAR_SHOWDOWN_MS);
    const maxAbsorbMs = Math.min(
      ServerTableEngineBase.MAX_HOLD_OVERSHOOT_ABSORB_MS,
      Math.max(0, restMs - minVisibleRestMs)
    );
    const effectiveRestMs = restMs - Math.min(holdOvershootMs, maxAbsorbMs);
    this.nextHandNotBeforeMs = now + effectiveRestMs;
    this.lastCompletionAtMs = now;
    // Observation only. A failed clock leaves the exact-hand anchor unknown.
    try {
      const monotonicMs = performance.now();
      this.postHandCompletionStamp = {
        handNumber: this.handCount,
        atMs: now,
        monotonicMs,
      };
      // The breach span starts at this same completion stamp, on the
      // monotonic clock (cash only, like the metric).
      // dealHand can return without starting a hand and the loop re-arms
      // here; that wait ends now, like the metric's anchor.
      this.settleCashBreachSpan(
        'aborted',
        this.cashBreachSpan?.restEnded ? 'deal_not_started' : 'superseded'
      );
      this.cashBreachSpan = this.isTournamentTable()
        ? null
        : new CashNextHandSpan(this.tableId, this.handCount, this.loopPhase, monotonicMs);
    } catch {
      this.postHandCompletionStamp = null;
      this.cashBreachSpan = null;
    }
    this.gapPhaseMs = {};
    this.gapPhaseName = this.loopPhase;
    this.gapPhaseSinceMs = now;
    this.gapHadRebuyPause = false;
    this.gapSawIdle = false;
  }

  /**
   * THE BLIND READ RIDES THE END OF THE REST (Dan 2026-11-06, "I ONLY CARE HOW
   * LONG IT TAKES TO START THE NEXT HAND DEAL AFTER THE POT IS PUSHED TO THE
   * WINNER").
   *
   * The tournament stakes read is one PostgREST round trip (production
   * /health 2026-11-06: p50 119 ms, p90 173 ms, slowest 794 ms) and it used to
   * start only once the rest had fully elapsed, so every tournament hand paid
   * it on top of the rest. It now starts this long before the rest ends, and
   * the deal waits for whichever finishes last. A level that advances inside
   * that final slice is dealt one hand later, which is the same as its clock
   * firing a fraction of a second later; nothing reads a level mid-hand.
   */
  static readonly BLIND_READ_LEAD_MS = 600;

  /**
   * THE PERMIT IS RESERVED UNDER THE REST (hand delay, 2026-11-18).
   *
   * Dan 2026-11-17: the time to finish a hand, move the button and start the
   * next must be under a second, two at most. A tournament table spent about
   * 0.54 s AFTER the rest (production hand_history, 2026-11-18: tournament
   * fold p50 3.85 s against cash 3.35 s for the same beats) on round trips
   * that waited for nothing a player sees: dealHand's F06 hand-number state
   * read and `fn_f06_begin_hand` ran only once the rest had fully elapsed.
   *
   * A table with F06 hand admission now enters dealHand this long before the
   * rest ends. dealHand reserves the permit, then waits out what is left of
   * the rest (awaitNextHandRest), re-applies the last look the loop applies
   * after the rest (handRestStillAllowsTheDeal) and only then builds, retains
   * and starts the hand. A permit reserved and then not dealt - a pause, a
   * hand-for-hand round, a break, a balancing move, a final-table deal, a
   * terminal close-out, a stop - is released by dealHand's own finally through
   * the existing door (fn_f06_cancel_prepared_hand), exactly as a pause that
   * arrives between the reservation and the start always has been.
   *
   * 2026-11-19: the seq-0 save of the prepared original moved under the rest
   * too (restFinishesAfterRetention). A saved original that a hold meets
   * before it starts is no longer fenced (`retained_original_start_unproven`):
   * it is released exactly once through fn_f06_cancel_retained_prepared_hand.
   * 2026-11-25 (tournament all_in_showdown hand-gap root cause #3): widened
   * F06_RESERVE_LEAD_MS (1250 -> 1500 ms) and SEQ1_RETAIN_LEAD_MS (650 -> 900 ms)
   * after live production proof on 26b45e8d showed tables 968fff55 and f72c48d9
   * sleeping 126-232 ms idle between seq-0 and seq-1 before a 1,221 ms seq-1
   * blew past the 1,500 ms rest deadline. Keeping SEQ1_RETAIN_LEAD_MS at 900 ms
   * preserves a 600 ms post-hold cancellation window (1500 - 900) so breaks,
   * hand-for-hand barriers, and balancing moves still cancel a seq-0 prepared
   * hand cleanly before seq-1 starts it, while giving seq-1 +250 ms more rest
   * runway and preserving the exact nextHandNotBeforeMs (>= 1,500 ms) deadline.
   */
  static readonly F06_RESERVE_LEAD_MS = 1500;
  /**
   * THE OPENING CONTINUATION BATCH (SEQ-1) RIDES THE END OF THE REST TOO
   * (hand delay, 2026-11-22 / 2026-11-24, incident 1e532243; widened
   * 2026-11-25 from 650 -> 900 ms so seq-1 absorbs peak-load tail latency
   * while preserving a 600 ms pre-start pause/cancellation window under the
   * 1,500 ms rest).
   *
   * Even after F06_RESERVE_LEAD_MS moved fn_f06_begin_hand and seq-0 under
   * the 1,500 ms rest, runOriginalController waited until the rest expired
   * before calling controllerForHand.start(). HandContinuationLane then
   * blocked HAND_START and currentHandStartedAt behind a second PostgREST
   * round-trip (seq-1 fn_f06_retain_hand_continuation), adding ~130 ms median
   * (and 250-3,167 ms tail) to every tournament hand compared to cash (+1 ms).
   * Stopping SEQ1_RETAIN_LEAD_MS before the rest ends retains seq-1 under the
   * rest while holding event dispatch, publishedHandState and flushSnapshot
   * until awaitNextHandRest() finishes on the exact rest boundary.
   * 2026-11-24: widened F06_RESERVE_LEAD_MS (1000 -> 1250 ms) and
   * SEQ1_RETAIN_LEAD_MS (400 -> 650 ms) after live peak-load production
   * telemetry showed dealing p90 = 1,355 ms and seq-1 up to 562 ms while
   * next_hand_rest sat idle for 730 ms p50.
   */
  static readonly SEQ1_RETAIN_LEAD_MS = 900;
  private restFinishesInsideDeal = false;
  private restBlindRead: Promise<unknown> | null = null;
  /** Set by dealHand when its post-rest last look refused the deal. */
  protected dealAbandonedAtRestEnd = false;
  /**
   * THE PREPARED HAND IS SAVED UNDER THE REST (hand delay, 2026-11-19).
   * Set by dealHand after the reservation: the hand is built and its seq-0
   * original saved (retainOriginalBatch) while the rest still runs, and
   * runOriginalController finishes the rest after the save, re-applies the
   * last look and only then starts it. A last look that refuses - every
   * pause owner, hand-for-hand, a balancing move, a final-table deal, a
   * terminal close-out, a weekly payout, an admin pause, a Cluster halt, a
   * stop - releases the saved, never-started original exactly once through
   * fn_f06_cancel_retained_prepared_hand instead of fencing the engine.
   */
  private restFinishesAfterRetention = false;
  /** Non-zero while awaitNextHandRest stops SEQ1_RETAIN_LEAD_MS short so seq-1 rides the rest. */
  private seq1RestStopShortMs = 0;
  /** This rest's blind read was awaited before the build; never read twice. */
  private restBlindReadConsumed = false;
  /** A hold met this attempt's saved original past the last look. */
  private retainedOriginalMetAHold = false;

  /** Await the blind read the lead started: the hand is built at that level. */
  protected async awaitRestBlindRead(): Promise<void> {
    this.startRestBlindRead();
    const blindRead = this.restBlindRead;
    this.restBlindReadConsumed = true;
    if (!blindRead) return;
    try {
      await blindRead;
    } finally {
      if (this.restBlindRead === blindRead) this.restBlindRead = null;
    }
  }

  private startRestBlindRead(): void {
    if (this.restBlindRead || this.restBlindReadConsumed || !this.isTournamentTable()) return;
    const read = this.withStepBudget(
      'refresh_blinds',
      ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
      this.refreshBlinds()
    );
    // Observed by awaitNextHandRest; never an unhandled rejection meanwhile.
    read.catch(() => undefined);
    this.restBlindRead = read;
  }

  /** True when this deal reserves its F06 permit under the rest. */
  protected reservesPermitUnderTheRest(): boolean {
    return this.isTournamentTable() && this.hasF06HandAdmission();
  }

  /**
   * Sleep until F06_RESERVE_LEAD_MS of the rest is left, start the blind read,
   * and leave the rest armed: dealHand finishes it after the reservation.
   */
  protected async awaitNextHandRestLead(): Promise<void> {
    await this.settlePreparedHandNumber();
    if (this.nextHandNotBeforeMs !== null) {
      const remaining = this.nextHandNotBeforeMs - Date.now();
      const lead = ServerTableEngineDealing.F06_RESERVE_LEAD_MS;
      if (remaining > lead) {
        this.setLoopPhase('next_hand_rest');
        await this.sleep(remaining - lead);
      }
    }
    this.startRestBlindRead();
    this.restFinishesInsideDeal = true;
  }

  /**
   * The loop's post-rest last look, re-applied inside dealHand after a rest
   * that finished there. Synchronous: nothing may wait between it and the
   * deal. False sends the attempt back to the loop without a hand.
   */
  protected handRestStillAllowsTheDeal(): boolean {
    return (
      this.running &&
      this.lifecycleCanMutate() &&
      !this.isNextHandPaused() &&
      !this.isHandForHandReleaseBlocked() &&
      !this.terminalCloseoutPaused &&
      this.tournamentMovePauseOwners.size === 0
      // seatBoundaryChangedUnderRest is not repeated: it answers false for
      // every tournament table, and only tournament tables reserve under the
      // rest (reservesPermitUnderTheRest). The law in
      // aMainSeatTakesTheNextHand pins its single call site in the loop.
    );
  }

  /**
   * Sleep until `deadlineMs` on a cash table, waking immediately if a relevant
   * seat-boundary signal (arrival at this table, targeted move/swap, or — on
   * non-Main-1 tables — a game-wide move plan) commits during the rest.
   * Returns `true` when woken early for a boundary change so `awaitNextHandRest`
   * can return WITHOUT clearing `nextHandNotBeforeMs` and let the 2nd
   * `prepareNextHand()` pass run inside the remaining rest window.
   */
  private async sleepUntilWithSeatBoundaryWake(deadlineMs: number): Promise<boolean> {
    if (this.hasPendingSeatBoundaryChange()) return true;
    let wokeByBoundary = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolveCurrentSleep: (() => void) | null = null;
    const onBoundary = (): void => {
      if (wokeByBoundary) return;
      wokeByBoundary = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const resolve = resolveCurrentSleep;
      resolveCurrentSleep = null;
      resolve?.();
    };
    const unsubscribe = subscribeSeatBoundaryChange(
      {
        tableId: this.tableId,
        gameId: this.isPrimaryMainTable() ? null : (this.tableInfo?.cluster_id ?? null),
      },
      onBoundary
    );
    const sleepInterruptible = (ms: number): Promise<void> => {
      if (wokeByBoundary || !(ms > 0)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        resolveCurrentSleep = resolve;
        timer = this.tableTimeout(
          'interruptible_sleep',
          () => {
            timer = null;
            resolveCurrentSleep = null;
            resolve();
          },
          ms
        );
      });
    };
    try {
      if (this.hasPendingSeatBoundaryChange()) return true;
      const left = deadlineMs - Date.now();
      if (left > 0) {
        await sleepInterruptible(left);
        if (wokeByBoundary || this.hasPendingSeatBoundaryChange()) return true;
        const residue = deadlineMs - Date.now();
        if (residue > 0 && residue <= ServerTableEngineBase.NODE_TIMER_EARLY_WAKE_MAX_MS) {
          await sleepInterruptible(residue + ServerTableEngineBase.NODE_TIMER_EARLY_WAKE_MAX_MS);
        }
      }
      return wokeByBoundary || this.hasPendingSeatBoundaryChange();
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolveCurrentSleep = null;
      unsubscribe();
    }
  }

  protected async awaitNextHandRest(): Promise<void> {
    await this.settlePreparedHandNumber();
    if (this.seq1RestStopShortMs > 0) {
      const lead = this.seq1RestStopShortMs;
      this.seq1RestStopShortMs = 0;
      if (this.nextHandNotBeforeMs !== null) {
        const remaining = this.nextHandNotBeforeMs - Date.now();
        if (remaining > lead) {
          this.setLoopPhase('next_hand_rest');
          await this.sleep(remaining - lead);
        }
      }
      return;
    }
    const startBlindRead = (): void => this.startRestBlindRead();
    if (this.nextHandNotBeforeMs !== null) {
      const remaining = this.nextHandNotBeforeMs - Date.now();
      if (remaining > 0) {
        this.setLoopPhase('next_hand_rest');
        if (!this.isTournamentTable()) {
          const wokeForBoundary = await this.sleepUntilWithSeatBoundaryWake(
            this.nextHandNotBeforeMs
          );
          // Leave nextHandNotBeforeMs and the open gap/breach span intact so
          // the loop runs its 2nd prepareNextHand() inside the remaining rest
          // and deals on time at the original deadline.
          if (wokeForBoundary && this.hasPendingSeatBoundaryChange()) return;
        } else {
          const lead = Math.min(remaining, ServerTableEngineDealing.BLIND_READ_LEAD_MS);
          if (remaining > lead) await this.sleep(remaining - lead);
          startBlindRead();
          // withStepBudget names its own phase; the felt is still resting.
          this.setLoopPhase('next_hand_rest');
          // Not before the deadline: one timer can wake 1-2 ms short of it,
          // which started the next hand at rest - 1 ms (2026-11-23,
          // ServerTableEngineBase.NODE_TIMER_EARLY_WAKE_MAX_MS).
          if (this.nextHandNotBeforeMs !== null) await this.sleepUntil(this.nextHandNotBeforeMs);
        }
      }
      this.nextHandNotBeforeMs = null;
    }
    // A level may advance while the prepared roster waits under the rest.
    // Read the tournament stakes before the caller rechecks its lease and
    // pause gates; started inside the rest above when there was one.
    startBlindRead();
    const blindRead = this.restBlindRead;
    if (blindRead) {
      this.setLoopPhase('refresh_blinds');
      try {
        await blindRead;
      } finally {
        if (this.restBlindRead === blindRead) this.restBlindRead = null;
      }
    }
    if (this.lastCompletionAtMs !== null && !this.gapSawIdle) {
      const now = Date.now();
      this.accrueGapPhase(now);
      nextHandGap.record({
        tableId: this.tableId,
        gapMs: now - this.lastCompletionAtMs,
        phases: this.gapPhaseMs,
        rebuyPaused: this.gapHadRebuyPause,
        at: now,
      });
    }
    // Cash next-hand start (Dan 2026-11-05): the clock keeps running through
    // dealHand's own awaits and stops at the controller start. Preserve the
    // anchor across a re-prepare pass (e.g. seatBoundaryChangedUnderRest) that
    // did not idle or rebuy-pause, so a second dealing pass still records its
    // true total gap on /health instead of dropping the sample.
    if (this.lastCompletionAtMs !== null) {
      this.cashDealGapAnchorMs =
        !this.gapSawIdle && !this.gapHadRebuyPause && !this.isTournamentTable()
          ? this.lastCompletionAtMs
          : null;
    } else if (this.gapSawIdle || this.gapHadRebuyPause || this.isTournamentTable()) {
      this.cashDealGapAnchorMs = null;
    }
    // The breach span: from here to the controller start is the deal itself.
    if (this.cashBreachSpan) {
      this.cashBreachSpan.restEnded = true;
      this.cashBreachSpan.enter('deal');
    }
    // A table that idled between the two hands (short-handed, parked, held
    // for a spin reveal) is not a sample of the rest; it waited on people.
    this.lastCompletionAtMs = null;
    this.gapPhaseMs = {};
    this.restBlindReadConsumed = false;
  }

  /**
   * A groupable name for why a deal attempt ended without a hand: the error's
   * message with identifiers and numbers folded away, so recovery-event
   * details collapse to one row per cause rather than one per table.
   */
  protected static causeOf(error: unknown): string {
    const raw =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : String((error as { message?: unknown } | null)?.message ?? error);
    return (
      raw
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#')
        // Hand numbers, counts and ids; short codes such as f06 keep their name.
        .replace(/\d{3,}/g, '#')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120) || 'unknown'
    );
  }

  /** Loop phases that mean the table was waiting on something other than bookkeeping. */
  private static readonly IDLE_LOOP_PHASES = new Set([
    'idle_not_enough_players',
    'start_wait_for_players',
    'parked_for_pause',
    'spin_reveal_hold',
    'mystery_bounty_hold',
    'admin_pause_lock',
    'maintenance_lock',
    'idle_cluster_closed',
    'idle_seat_moves',
    'cluster_dealing_halted',
    'recover_busted_horses_halted',
  ]);

  /** Per-phase share of the current gap; called from setLoopPhase while a rest is armed. */
  protected accrueGapPhase(now: number): void {
    // `== null` on purpose: the base constructor sets a loop phase before this
    // class's field initialisers have run, and undefined must read as "no rest armed".
    if (this.lastCompletionAtMs == null) return;
    const dt = now - this.gapPhaseSinceMs;
    if (dt > 0) this.gapPhaseMs[this.gapPhaseName] = (this.gapPhaseMs[this.gapPhaseName] ?? 0) + dt;
    this.gapPhaseName = this.loopPhase;
    this.gapPhaseSinceMs = now;
    if (this.loopPhase === 'rebuy_pause') this.gapHadRebuyPause = true;
    if (ServerTableEngineDealing.IDLE_LOOP_PHASES.has(this.loopPhase)) this.gapSawIdle = true;
  }

  protected override setLoopPhase(phase: string): void {
    super.setLoopPhase(phase);
    this.accrueGapPhase(Date.now());
    // `?.` on purpose: the base constructor runs this before field initialisers.
    this.cashBreachSpan?.enter(phase, ServerTableEngineDealing.cashBreachExclusion(phase));
  }

  // One bounded current/last hand, released with this engine; no fleet history.
  protected postHandStageTiming: PostHandStageTiming | null = null;
  private postHandCompletionStamp: CompletionHoldStamp | null = null;

  /**
   * Ends the open breach span without a deal: one line if it is over the limit.
   * A wait the metric contract excludes says so in `excluded`.
   */
  private settleCashBreachSpan(outcome: 'aborted', reason: string): void {
    this.cashDealGapAnchorMs = null;
    const span = this.cashBreachSpan;
    if (!span) return;
    this.cashBreachSpan = null;
    try {
      const { gapMs, stages } = span.close();
      reportCashNextHandBreach({
        tableId: span.tableId,
        handNumber: span.handNumber,
        nextHandNumber: null,
        outcome,
        reason,
        counted: false,
        excluded: span.excluded,
        gapMs,
        at: Date.now(),
        stages,
        prepareSpansMs: span.subSpansMs(),
        settlement: this.cashBreachSettlement(span.handNumber),
      });
    } catch {
      /* Observation only. */
    }
  }

  /**
   * At the top of a pass: an attempt that passed the rest and came round
   * without dealing is abandoned. Over the limit it is reported now and the
   * span ends; under it the wait carries on, labelled, to the next check.
   */
  private abandonCashBreachAttempt(): void {
    const span = this.cashBreachSpan;
    if (!span?.restEnded) return;
    const reason = 'next_hand_not_started:' + String(this.loopPhase || 'unknown');
    if (span.elapsedMs() > CASH_NEXT_HAND_LIMIT_MS) this.settleCashBreachSpan('aborted', reason);
    else span.retried ??= reason;
  }

  /**
   * A table stopped or killed mid-wait reports it at once, even while the
   * loop is still parked on an await that may never return.
   */
  override stop(): Promise<void> {
    this.settleCashBreachSpan('aborted', 'table_stopped');
    this.clearPreparedTimeBankReads();
    this.clearPreparedNitStatus();
    return super.stop();
  }

  protected override discardPreparedHandForPause(): boolean {
    const discarded = super.discardPreparedHandForPause();
    if (discarded) {
      this.clearPreparedTimeBankReads();
      this.clearPreparedNitStatus();
    }
    return discarded;
  }

  protected override killForRestart(
    reason: string,
    notifyOwner = true,
    recoveryEventClass?: EngineRecoveryEventClass,
    recoveryDetail = reason
  ): void {
    this.settleCashBreachSpan(
      'aborted',
      'engine_killed:' +
        String(reason)
          .toLowerCase()
          .replace(/[^a-z0-9_:]/g, '_')
          .slice(0, 80)
    );
    this.clearPreparedTimeBankReads();
    this.clearPreparedNitStatus();
    super.killForRestart(reason, notifyOwner, recoveryEventClass, recoveryDetail);
  }

  /** Why the dealing loop ended, from raw state only (no lease re-evaluation). */
  private cashBreachExitReason(): string {
    const st = this.leavePendingLifecycleSnapshot();
    if (!st) return 'loop_exited';
    if (st.lease_expired) return 'lease_lost';
    if (st.terminal) return 'engine_terminal';
    if (!st.running) return 'table_stopped';
    if (!st.current_engine) return 'engine_replaced';
    return 'loop_exited';
  }

  /** The metric contract's excluded waits, named the way the breach line reports them. */
  private static cashBreachExclusion(phase: string): string | null {
    if (phase === 'idle_not_enough_players' || phase === 'start_wait_for_players')
      return 'waiting_for_players';
    if (phase === 'rebuy_pause') return 'rebuy_pause';
    return ServerTableEngineDealing.IDLE_LOOP_PHASES.has(phase) ? phase : null;
  }

  /** The completed hand's settlement spans for a breach line; in memory only. */
  private cashBreachSettlement(handNumber: number | null) {
    try {
      const snap = this.postHandTimingSnapshot();
      if (!snap || handNumber === null || snap.handNumber !== handNumber) return null;
      const spansMs: Record<string, number> = {};
      for (const st of snap.stages) if (st.elapsedMs !== null) spansMs[st.name] = st.elapsedMs;
      return {
        complete: snap.pipelineComplete,
        spansMs,
        threw: snap.stages.filter((st) => st.outcome === 'threw').map((st) => st.name),
      };
    } catch {
      return null;
    }
  }

  public postHandTimingSnapshot() {
    return this.postHandStageTiming?.snapshot(this.postHandCompletionStamp) ?? null;
  }

  private nextHandNotBeforeMs: number | null = null;
  private lastCompletionAtMs: number | null = null;
  private gapPhaseMs: Record<string, number> = {};
  private gapPhaseName = '';
  private gapPhaseSinceMs = 0;
  private gapHadRebuyPause = false;
  private cashDealGapAnchorMs: number | null = null;
  /** The open hand-end to next-deal wait on the monotonic clock (cash only). */
  private cashBreachSpan: CashNextHandSpan | null = null;
  private gapSawIdle = false;

  /**
   * EVERYTHING THE NEXT HAND NEEDS FROM THE DATABASE, IN ONE ROUND (2026-09-07).
   *
   * The independent reads and hand allocation used to run one after another
   * at the top of the iteration: the roster (itself two round trips), the
   * leave-pending sweep, and - inside dealHand - the global hand number. At
   * the 250-700ms a PostgREST call costs from the engine box that was two to
   * three seconds on the felt, every hand, AFTER the rest had already been
   * slept. They now start together, under the rest.
   *
   * Independence, stated so it can be checked:
   * - readNextHandInputs reads seats and rake; nothing here writes them.
   *   Tournament blinds are read after the rest, at the next-deal boundary.
   * - processLeavePending marks leaving seats left and cashes them out. It is
   *   raced with the roster read ONLY when no add-on is pending (an add-on
   *   must credit a seat before that seat can leave, so the serial order
   *   pending_addons -> leave_pending is kept whenever one exists). The
   *   roster is filtered by the sweep's result afterwards in either order, so
   *   a seat that left during the read never deals.
   * - allocateGlobalHandNumber takes the next value of a sequence. It is
   *   consumed by dealHand a few seconds later or discarded (see
   *   takePreparedHandNumber), never reused.
   * The roster read failing still throws exactly as before; the other two
   * settle on their own and are consumed where they always were.
   */
  /** Record one parallel prepare branch's elapsed duration onto the active cash breach span. */
  private timeCashPrepareBranch<T>(name: string, work: Promise<T>): Promise<T> {
    const span = this.cashBreachSpan;
    if (!span) return work;
    const startedAt = performance.now();
    const record = (): void => {
      span.recordSubSpan(name, Math.max(0, performance.now() - startedAt));
    };
    return work.then(
      (value) => {
        record();
        return value;
      },
      (err) => {
        record();
        throw err;
      }
    );
  }

  protected async prepareNextHand(): Promise<SeatedPlayer[]> {
    const releaseSeatBoundary = await this.acquireSeatBoundary();
    try {
      // A SEAT STAYS UNTIL ITS POT HAS BEEN PUSHED (2026-11-15): a horse that
      // banked the win in the hand just presented leaves now, before the roster
      // read, through the same door settlement would have used.
      if (!this.isTournamentTable()) await this.runDeferredBankTheWinExits();
      /* ═══ A LEAVE THE PLAYER ASKED FOR STILL HAPPENS UNDER A HALT ═════
         (Lightning 2.0 Phase 5 remediation, 2026-09-25. JUDGED, NOT MISSED.)

         `prepareNextHand` runs ABOVE the dealing loop's Cluster-halt gate, and
         the sweep below stands a `leave_pending` seat up and cashes it out. An
         audit called that a hole, and on the letter of the gate's own comment
         it was one: that comment justifies the gate's position by saying
         everything above it merely keeps the table's picture of itself
         current, and this is not that. It writes `table_seats.left_at` and it
         moves money.

         IT STAYS ABOVE THE GATE. The halt stops what the ENGINE decides to do
         to a seat. It does not stop what the PLAYER asked for.

         WHY THAT IS SAFE AGAINST THE ABORT-ON-POPULATION-CHANGE PATH, which is
         the only reason the population has to be stable at all. Every
         population query the conversion asks carries
         `coalesce(ts.leave_pending, false) = false`:
         `fn_cash_cluster_live_eligible` (the verdict that opens the
         conversion), the commit's re-ask of it, the pool-session INSERT, and
         the stranded-player check that asks the same question from the other
         side. The seat left the counted set the instant POST /leave wrote the
         flag - which happens outside this engine, on the player's own action,
         and which the halt neither does nor should gate. This sweep only turns
         `leave_pending = true` into `left_at IS NOT NULL`: uncounted before,
         uncounted after. It cannot move the number the commit re-asks, so it
         cannot be what makes a conversion fall back to MUST_MOVE. Nor can it
         trip LIGHTNING_CONVERSION_MOVED_MONEY: that assertion reads the chip
         total twice INSIDE the commit's own transaction, over `left_at IS
         NULL` seats only. "A mode change is a seating transition, not an
         economic transaction" is a statement about what the CONVERSION does -
         and it writes no `table_seats` row at all - not a freeze on players.

         WHAT REFUSING IT WOULD COST. The player has pressed Leave and their
         client is gone. Their seat is already uncounted, so holding it buys
         the conversion nothing; all it does is strand that player's money at a
         table for the length of a conversion with no bound on it, to protect a
         number that cannot change.

         THE CONTRAST, so the line is legible: the sit-out eviction BELOW the
         gate IS stopped, because a sitting-out player has asked for nothing.
         That cash-out is the engine's own decision, taken on a clock the halt
         is itself making tick - and a player told their seat was safe and then
         emptied is the exact failure the wait loop's gate was written for.

         UNDER A HALT, ONE SWEEP PER PASS WHILE SOMEBODY IS LEAVING
         (2026-09-25). This used to be one sweep per halt: the teardown that
         takes the prepared sweep sits below the gate, so while the halt stood
         the prepared sweep was never taken and no second one could start. That
         was harmless while a leave either completed or was refused by the stay
         clock. It stopped being harmless when the database learned to refuse a
         seat change with LIGHTNING_HAND_IN_PROGRESS: that leave is queued, and
         on a Lightning Cluster the halt stands for as long as the Cluster is
         Lightning, so "retry after the halt lifts" meant never. Now the halt
         branch takes the prepared sweep and does the teardown
         (passWhileDealingHalted -> completeQueuedLeavesWhileHalted), and a
         halted table sweeps again on the next pass - but only while a seated
         occupancy has a leave the database deferred for a Lightning hand
         (`shouldSweepQueuedLeaves`), plus one probe per halt when the roster
         shows any `leave_pending` seat. A leave the stay clock holds keeps its
         own release (releaseLeavesHeldByClock) and is not re-swept every pass,
         and a halted table with nobody leaving makes no extra request. The
         add-on precondition is not asked under a
         halt: the add-on sweep sits below the gate and cannot run, so waiting
         for it would hold the leave for the whole halt; and a leave settling
         before a pending add-on is the order settlement itself uses (step 6
         before step 8e). Pinned in
         AHaltedTableFinishesItsHandAndDealsNoOther.law.test.ts. */
      const leaveSweepCanRace =
        !this.isTournamentTable() &&
        this.preparedLeavePending === null &&
        (this.dealingHaltLock
          ? this.shouldSweepQueuedLeaves()
          : !this.pendingAddOnSweepNeeded && this.pendingAddOns.size === 0);
      let rawSweep: ReturnType<typeof processLeavePending> | null = null;
      let budgetedSweep: ReturnType<typeof processLeavePending> | null = null;
      if (leaveSweepCanRace) {
        if (this.dealingHaltLock) this.queuedLeaveProbeDone = true;
        rawSweep = processLeavePending(
          this.tableId,
          this.tableInfo?.club_id || '',
          (lockedUserId, stayRemainingMs, occupancyId) => {
            this.lightningDeferredLeaves?.delete(lockedUserId);
            this.onLeaveRefusedAtSettlement(lockedUserId, stayRemainingMs, occupancyId);
          },
          undefined,
          undefined,
          (userId, occupancyId) => this.noteLightningDeferredLeave(userId, occupancyId)
        );
        rawSweep = this.timeCashPrepareBranch('leave_pending', rawSweep);
        budgetedSweep = this.withStepBudget(
          'leave_pending',
          ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
          rawSweep
        );
        this.preparedLeavePending = budgetedSweep;
      }
      this.ensurePreparedHandNumber();
      // PREFETCH F06 HAND-NUMBER STATE IN PARALLEL WITH ROSTER READ (2026-11-25,
      // root cause #1): fn_f06_hand_number_state takes only (tournament, lease,
      // table) and does not depend on loadSeatedPlayers or handNumber. Starting
      // it here removes one full serial PostgREST RTT from reserveF06Hand().
      this.prefetchF06HandState();
      // Start the F06 tournament blind read in Wave 1 so it overlaps both
      // loadSeatedPlayers/fn_f06_hand_number_state AND fn_f06_begin_hand
      // (startRestBlindRead deduplicates against awaitNextHandRestLead; 1e532243).
      if (
        this.reservesPermitUnderTheRest() &&
        typeof this.nextHandNotBeforeMs === 'number' &&
        !this.terminalCloseoutPaused &&
        (this.tournamentMovePauseOwners?.size ?? 0) === 0 &&
        !this.isNextHandPaused()
      ) {
        this.startRestBlindRead();
      }
      // A failed sibling read or elapsed step budget does not cancel a
      // transaction. Join the raw cashout before releasing engine ownership.
      // Read and cashout still start together; no new polling is introduced.
      const [roster, departure, budget] = await Promise.allSettled([
        this.readNextHandInputs(),
        rawSweep ?? Promise.resolve([]),
        budgetedSweep ?? Promise.resolve([]),
      ]);
      if (departure.status === 'fulfilled' && departure.value.length > 0) {
        const stillSeated = (seat: SeatedPlayer) =>
          !departure.value.some(
            (left) => left.userId === seat.user_id && left.occupancyId === seat.occupancy_id
          );
        this.seatedPlayers = this.seatedPlayers.filter(stillSeated);
        if (roster.status === 'fulfilled') roster.value = roster.value.filter(stillSeated);
      }
      if (roster.status === 'rejected') throw roster.reason;
      if (departure.status === 'rejected') throw departure.reason;
      if (budget.status === 'rejected') throw budget.reason;
      return roster.value;
    } finally {
      releaseSeatBoundary();
    }
  }

  protected ensurePreparedHandNumber(): void {
    if (this.preparedHandNumber !== null) return;
    const issuerEpoch = this.allocatorMeasurement?.capture();
    const prepare = () => this.allocateGlobalHandNumber();
    const allocation = this.allocatorMeasurement
      ? this.allocatorMeasurement.job('preparation', issuerEpoch!, prepare)
      : prepare();
    /* A FAILED ALLOCATION IS ONE ATTEMPT (2026-09-26). The failure
       travels inside this preparation's own outcome and is taken by the
       one deal attempt it belongs to. It used to be written to a field
       that nothing but the Manager's retry sweep ever cleared, so a single
       statement timeout behind the tournament's settlement lane
       (production, 03:45 UTC, release 92d59cfb) was re-thrown on every
       later deal attempt while the allocator was answering again: table
       16de0024 sat 183 s until the zombie watchdog rebuilt it. An
       allocation claims no hand - custody begins at fn_f06_begin_hand -
       so the next preparation simply allocates fresh; a lost reply costs
       at most a burned number. */
    this.preparedHandNumber = allocation
      .then((n): PreparedHandNumberOutcome => {
        this.allocatorMeasurement?.assertAdmission(issuerEpoch!);
        return { n, at: Date.now(), epoch: this.f06AllocationEpoch, issuerEpoch };
      })
      .catch((err: unknown): PreparedHandNumberOutcome => {
        const f06 = this.hasF06Allocator();
        console.warn(
          f06
            ? `[ServerTableEngine:${this.tableId}] hand number pre-allocation failed; this deal attempt fails and the next one allocates fresh:`
            : `[ServerTableEngine:${this.tableId}] hand number pre-allocation failed; dealHand will retry:`,
          err instanceof Error ? err.message : err
        );
        return f06 ? { failure: err ?? new Error('f06_allocation_unproven') } : null;
      });
  }

  private preparedLeavePending: ReturnType<typeof processLeavePending> | null = null;
  private preparedHandNumber: Promise<PreparedHandNumberOutcome> | null = null;
  /** The failure of the last settled F06 preparation, taken by exactly one deal attempt. */
  private preparedF06AllocationError: unknown = null;
  private preparedHandNumberValue: {
    n: number;
    at: number;
    epoch: string | null;
    issuerEpoch?: number;
  } | null = null;
  /** A pre-allocated hand number older than this is discarded rather than dealt. */
  protected static readonly PREPARED_HAND_NUMBER_MAX_AGE_MS = 15_000;

  /**
   * Under a halt the sweep `prepareNextHand` launched is taken HERE, in the
   * halt branch, rather than by the safety net below the gate, so the next
   * parked pass may launch another (see the argument in prepareNextHand).
   * The sweep already ran and was awaited inside prepareNextHand; this only
   * collects its outcome and forgets what the departed players left behind.
   */
  protected override async completeQueuedLeavesWhileHalted(): Promise<void> {
    if (this.preparedLeavePending === null) return;
    let departed: Awaited<ReturnType<typeof processLeavePending>>;
    try {
      departed = await this.takePreparedLeavePending();
    } catch (err) {
      // The sweep ran past its step budget or its read failed. It is taken
      // either way, so the next parked pass may launch a fresh one, which
      // finds every seat still `leave_pending`. The same outcome the safety
      // net below the gate has for the same failure, reported the same way.
      reportError(err, 'ServerTableEngine.' + this.tableId + '.halted_leave_sweep_failed');
      return;
    }
    if (!this.lifecycleCanMutate()) return;
    this.releaseDepartedSeats(departed);
    if (departed.length > 0) this.wakeClusterGame('seat_left');
  }

  protected async takePreparedLeavePending(): ReturnType<typeof processLeavePending> {
    const prepared = this.preparedLeavePending;
    this.preparedLeavePending = null;
    if (prepared) return prepared;
    // Dormant 0-seat table: loadSeatedPlayers just returned zero rows with
    // left_at IS NULL, so no leave_pending seat can exist on this table.
    if (Array.isArray(this.seatedPlayers) && this.seatedPlayers.length === 0) return [];
    return processLeavePending(
      this.tableId,
      this.tableInfo?.club_id || '',
      (lockedUserId, stayRemainingMs, occupancyId) => {
        this.lightningDeferredLeaves?.delete(lockedUserId);
        this.onLeaveRefusedAtSettlement(lockedUserId, stayRemainingMs, occupancyId);
      },
      undefined,
      undefined,
      (userId, occupancyId) => this.noteLightningDeferredLeave(userId, occupancyId)
    );
  }

  /**
   * THE CASH PARTICIPANT MANIFEST, CAPTURED UNDER THE REST (2026-11-09).
   *
   * fn_cash_capture_hand_manifest is one PostgREST round trip that used to be
   * sent only after the rest had ended, the seat-move notice had answered and
   * dealHand had taken its number: production 2026-11-09 00:56-01:04 UTC, 174
   * cash transitions on 25 tables, the manifest committed a median 151 ms
   * after the rest and the next hand started a median 132 ms after that, so
   * the felt waited p50 2,117 ms against the 2,000 ms limit.
   *
   * It now starts as soon as the roster for the next hand is final, with the
   * prepared hand number, while the rest is still running. The deal consumes
   * it only on an exact match - the same hand number, lease generation and
   * participant request (user, seat, join time, occupancy, stack, horse flag),
   * compared as the canonical JSON the request was built from - and only once.
   * A mismatch, a failure, or no preparation at all falls back to the inline
   * capture at the deal boundary, unchanged. The function is idempotent for
   * an identical request (it returns the stored manifest), so the inline
   * fallback asking again after a lost reply is the same path it already had.
   * A preparation the deal does not use leaves one manifest row for a hand
   * number that is never dealt; nothing reads a manifest without its hand.
   */
  private preparedCashManifest: {
    n: number;
    key: string;
    id: Promise<string | null>;
  } | null = null;
  /**
   * The last hand number a manifest request was SENT for, and that request.
   * fn_cash_capture_hand_manifest refuses a second, different request for the
   * same (table, hand number) - "identity reused" - so a number whose request
   * no longer matches the roster about to be dealt is never dealt: it is
   * dropped and a fresh number allocated, the same way a stale prepared
   * number already is. Numbers never repeat, so this never needs clearing.
   */
  private cashManifestSent: { n: number; key: string } | null = null;

  private static cashManifestKey(
    handNumber: number,
    leaseGeneration: string,
    participants: readonly CashManifestParticipant[]
  ): string {
    return JSON.stringify([
      handNumber,
      leaseGeneration,
      participants.map((p) => [
        p.user_id,
        p.seat_id,
        p.seat_joined_at,
        p.occupancy_id,
        p.stack_before,
        p.is_horse,
      ]),
    ]);
  }

  /** The participants exactly as dealHand builds them for this roster. */
  private static cashManifestParticipants(
    players: readonly SeatedPlayer[]
  ): CashManifestParticipant[] | null {
    const out: CashManifestParticipant[] = [];
    for (const p of players) {
      if (
        !p.user_id ||
        typeof p.seat_id !== 'string' ||
        typeof p.seat_joined_at !== 'string' ||
        !p.occupancy_id
      )
        return null;
      out.push({
        user_id: p.user_id,
        seat_id: p.seat_id,
        seat_joined_at: p.seat_joined_at,
        occupancy_id: p.occupancy_id,
        stack_before: p.stack,
        is_horse: p.is_horse === true,
      });
    }
    return out;
  }

  /** The key this roster would be dealt under with the held number, or null. */
  private cashManifestKeyFor(players: readonly SeatedPlayer[], n: number): string | null {
    const lease = this.getEngineLeaseAuthority();
    if (!lease?.verified) return null;
    const participants = ServerTableEngineDealing.cashManifestParticipants(players);
    return participants
      ? ServerTableEngineDealing.cashManifestKey(n, lease.generation, participants)
      : null;
  }

  /** Called by the dealing loop once the next hand's roster is final, under the rest. */
  protected prepareCashHandManifest(players: readonly SeatedPlayer[]): void {
    this.preparedCashManifest = null;
    if (this.isTournamentTable()) return;
    const held = this.preparedHandNumberValue;
    const lease = this.getEngineLeaseAuthority();
    if (!held || !Number.isSafeInteger(held.n) || !lease?.verified) return;
    if (players.length < 2 || players.length > 10) return;
    const participants = ServerTableEngineDealing.cashManifestParticipants(players);
    if (!participants) return;
    const n = held.n;
    const key = ServerTableEngineDealing.cashManifestKey(n, lease.generation, participants);
    if (this.cashManifestSent?.n === n && this.cashManifestSent.key !== key) {
      // This number already carries a different request (an earlier pass of
      // the loop). It can never be certified for this roster: drop it.
      this.preparedHandNumberValue = null;
      return;
    }
    this.cashManifestSent = { n, key };
    const id = captureCashHandProvenance(
      this.tableId,
      n,
      participants,
      INSTANCE_ID,
      lease.generation
    ).catch(() => null);
    this.preparedCashManifest = { n, key, id };
  }

  /**
   * Synchronous, immediately before dealHand takes its number: a held number
   * whose sent manifest request differs from the roster actually being dealt
   * is dropped, so dealHand allocates a fresh one and captures inline.
   */
  protected retireHandNumberWithForeignManifest(players: readonly SeatedPlayer[]): void {
    const held = this.preparedHandNumberValue;
    const sent = this.cashManifestSent;
    if (!held || !sent || sent.n !== held.n) return;
    if (this.cashManifestKeyFor(players, held.n) === sent.key) return;
    this.preparedHandNumberValue = null;
    this.preparedCashManifest = null;
  }

  protected async takePreparedCashHandManifest(
    handNumber: number,
    participants: readonly CashManifestParticipant[],
    leaseGeneration: string
  ): Promise<string> {
    const prepared = this.preparedCashManifest;
    this.preparedCashManifest = null;
    if (
      prepared &&
      prepared.n === handNumber &&
      prepared.key ===
        ServerTableEngineDealing.cashManifestKey(handNumber, leaseGeneration, participants)
    ) {
      const id = await prepared.id;
      if (id !== null) return id;
      // The prepared call failed or lost its reply. The identical request is
      // answered with the stored manifest, so asking again is the same retry
      // captureCashHandProvenance already makes.
    }
    return captureCashHandProvenance(
      this.tableId,
      handNumber,
      participants,
      INSTANCE_ID,
      leaseGeneration
    );
  }

  /** Resolves the pre-allocation (if any) into a value dealHand can take synchronously. */
  protected async settlePreparedHandNumber(): Promise<void> {
    const pending = this.preparedHandNumber;
    this.preparedHandNumber = null;
    if (!pending) return;
    const outcome = await pending;
    // Each settled preparation replaces the last one whole: a newer success
    // is never vetoed by an older failure that no deal attempt took.
    if (outcome && 'failure' in outcome) {
      this.preparedHandNumberValue = null;
      this.preparedF06AllocationError = outcome.failure;
      return;
    }
    if (outcome) this.allocatorMeasurement?.assertAdmission(outcome.issuerEpoch!);
    this.preparedF06AllocationError = null;
    this.preparedHandNumberValue = outcome;
  }

  private preparedTimeBankExtras: {
    userIds: ReadonlySet<string>;
    at: number;
    result: Promise<Awaited<ReturnType<ServerTableEngineBase['fetchTimeBankExtras']>> | null>;
  } | null = null;
  private preparedAutoTimeBankPreferences: {
    userIds: ReadonlySet<string>;
    at: number;
    result: Promise<Map<string, boolean> | null>;
  } | null = null;

  protected clearPreparedTimeBankReads(): void {
    this.preparedTimeBankExtras = null;
    this.preparedAutoTimeBankPreferences = null;
  }

  /**
   * Pre-fetches time-bank allowances and auto-activate preferences for players
   * not yet cached on this table (for example, players arriving from a
   * tournament seat move or fresh cash seat) so those read-only queries
   * overlap the rest and F06 reservation instead of blocking dealHand serially.
   * Reuses a fresh matching in-flight prefetch when a second dealing pass runs
   * under an active rest.
   */
  protected prepareTimeBankReads(players: readonly SeatedPlayer[]): void {
    if (
      !this.timeBankEngine ||
      typeof this.timeBankEngine.getPlayerBank !== 'function' ||
      typeof this.timeBankEngine.hasAutoActivatePreference !== 'function' ||
      this.isNextHandPaused() ||
      this.terminalCloseoutPaused ||
      this.tournamentMovePauseOwners.size > 0 ||
      players.length === 0
    ) {
      this.clearPreparedTimeBankReads();
      return;
    }
    const tbNewIds: string[] = [];
    const prefIds: string[] = [];
    for (const p of players) {
      if (!p.user_id) continue;
      if (!this.timeBankEngine.getPlayerBank(this.tableId, p.user_id)) tbNewIds.push(p.user_id);
      if (!this.timeBankEngine.hasAutoActivatePreference(this.tableId, p.user_id)) {
        prefIds.push(p.user_id);
      }
    }
    const now = Date.now();
    const existingExtras = this.preparedTimeBankExtras;
    const reuseExtras =
      existingExtras !== null &&
      tbNewIds.length > 0 &&
      now - existingExtras.at <= ServerTableEngineDealing.PREPARED_HAND_NUMBER_MAX_AGE_MS &&
      tbNewIds.every((id) => existingExtras.userIds.has(id));
    if (!reuseExtras) {
      this.preparedTimeBankExtras = null;
      if (tbNewIds.length > 0) {
        let extrasCall: ReturnType<ServerTableEngineBase['fetchTimeBankExtras']> | null = null;
        try {
          extrasCall = this.fetchTimeBankExtras(tbNewIds);
        } catch {
          extrasCall = null;
        }
        if (extrasCall) {
          this.preparedTimeBankExtras = {
            userIds: new Set(tbNewIds),
            at: now,
            result: extrasCall.catch(() => null),
          };
        }
      }
    }
    const existingPrefs = this.preparedAutoTimeBankPreferences;
    const reusePrefs =
      existingPrefs !== null &&
      prefIds.length > 0 &&
      now - existingPrefs.at <= ServerTableEngineDealing.PREPARED_HAND_NUMBER_MAX_AGE_MS &&
      prefIds.every((id) => existingPrefs.userIds.has(id));
    if (!reusePrefs) {
      this.preparedAutoTimeBankPreferences = null;
      if (prefIds.length > 0) {
        this.preparedAutoTimeBankPreferences = {
          userIds: new Set(prefIds),
          at: now,
          result: readAutoTimeBankPreferences(prefIds).catch(() => null),
        };
      }
    }
  }

  protected async takePreparedTimeBankExtras(
    userIds: string[]
  ): ReturnType<ServerTableEngineBase['fetchTimeBankExtras']> {
    const prepared = this.preparedTimeBankExtras;
    this.preparedTimeBankExtras = null;
    if (userIds.length === 0) return this.fetchTimeBankExtras(userIds);
    if (
      prepared &&
      Date.now() - prepared.at <= ServerTableEngineDealing.PREPARED_HAND_NUMBER_MAX_AGE_MS &&
      userIds.every((id) => prepared.userIds.has(id))
    ) {
      const resolved = await prepared.result;
      if (resolved) return resolved;
    }
    return this.fetchTimeBankExtras(userIds);
  }

  protected async takePreparedAutoTimeBankPreferences(
    userIds: string[]
  ): Promise<Map<string, boolean>> {
    const prepared = this.preparedAutoTimeBankPreferences;
    this.preparedAutoTimeBankPreferences = null;
    if (userIds.length === 0) return new Map();
    if (
      prepared &&
      Date.now() - prepared.at <= ServerTableEngineDealing.PREPARED_HAND_NUMBER_MAX_AGE_MS &&
      userIds.every((id) => prepared.userIds.has(id))
    ) {
      const resolved = await prepared.result;
      if (resolved) return resolved;
    }
    return readAutoTimeBankPreferences(userIds).catch((error) => {
      reportError(error, 'ServerTableEngine.time_bank_preferences_unreadable');
      // Do not spend a paid bank on an unreadable opt-out. The player's
      // next foreground heartbeat supplies the actual choice.
      return new Map(userIds.map((id) => [id, false]));
    });
  }

  protected override invalidatePreparedAllocatorValue(): void {
    this.preparedHandNumberValue = null;
    this.preparedHandNumber = null; // Raw job/request remains in the issuer registry.
    this.clearPrefetchedF06HandState();
    this.preparedTimeBankExtras = null;
    this.preparedAutoTimeBankPreferences = null;
  }
  protected override countReusableAllocatorValues(): number {
    return this.preparedHandNumberValue ? 1 : 0;
  }
  protected takePreparedHandNumber(): number | null {
    // An F06 preparation that failed fails this one deal attempt, as it always
    // has (no inline second allocation on the F06 path), and is then gone.
    const failure = this.preparedF06AllocationError;
    if (failure) {
      this.preparedF06AllocationError = null;
      throw failure;
    }
    const prepared = this.preparedHandNumberValue;
    this.preparedHandNumberValue = null;
    if (!prepared) return null;
    if (!Number.isSafeInteger(prepared.n) || prepared.n < 1000000)
      throw new Error('allocator_cached_number_unsafe');
    this.allocatorMeasurement?.assertAdmission(prepared.issuerEpoch!);
    if (!this.preparedAllocationIsCurrent(prepared.epoch))
      throw new Error('f06_prepared_epoch_stale');
    if (Date.now() - prepared.at > ServerTableEngineDealing.PREPARED_HAND_NUMBER_MAX_AGE_MS) {
      return null;
    }
    return prepared.n;
  }

  /** A retained sequence-zero controller has no live hand to finish. The
   * successor drain may stop it only at its explicit owner park, after the
   * exact private write and every accepted mutation have returned. Its saved
   * original remains authoritative for the existing custody handoff. */
  override isPreparedOriginalParkedForSuccessor(): boolean {
    const controller = this.handController;
    if (
      !this.running ||
      !this.lifecycleCanMutate() ||
      !this.isCurrentEngine() ||
      !this.requiresExplicitPauseResume() ||
      !this.isParkedBetweenHands() ||
      !controller ||
      this.retainedPreparedOriginalController !== controller ||
      this.f06CurrentPermit?.recoveryState() !== 'attempted' ||
      this.f06CurrentPermit.binding.hand_number !== String(this.handCount) ||
      // A claimed sequence-zero original carries the same positive marker;
      // pendingOriginalContinuation is intentionally retained until actuation.
      this.handContinuation !== null ||
      this.hasWeeklyPayoutMutationInFlight()
    )
      return false;
    if (typeof controller.getLifecyclePhase === 'function') {
      return controller.getLifecyclePhase().handStarted === false;
    }
    return JSON.parse(controller.serializeRecoveryState()).handStarted === false;
  }

  /**
   * A RETAINED HAND THAT NEVER STARTED IS PARKED, NOT IN THE AIR (2026-11-05).
   *
   * Sunday Deep Stack Satellite 25 (fbb86b2a), 18:29Z: table aed78e3f
   * prepared hand 55430351 and retained its sequence-zero original (no card
   * dealt, no chip moved) a moment before a bust on another table raised the
   * satellite qualifier boundary. runOriginalController holds a prepared
   * original at the pause gate for exactly that boundary - and the boundary
   * asked parkForTerminalCloseout, which counts only an EMPTY controller as
   * parked. So the boundary waited for the original and the original waited
   * for the boundary: all five tables (40 players) dealt nothing, through two
   * successor generations that each replayed the same original into the same
   * wait.
   *
   * True only for that exact shape, every term proven from this engine:
   * running and current, physically at the gate under the terminal closeout
   * hold, the controller IS the retained prepared original, its permit is the
   * attempted one for this hand, no continuation batch past sequence zero,
   * the controller reports handStarted === false, and no writer of any kind
   * is in flight. It certifies nothing for a table closeout (which still
   * needs isBetweenHands); only the qualifier boundary reads it.
   */
  override isPreparedOriginalHeldAtTerminalCloseout(): boolean {
    return this.terminalCloseoutPaused && this.isPreparedOriginalHeldAtPauseGate();
  }

  /**
   * ONE RULE FOR EVERY PAUSE: A HELD HAND THAT NEVER STARTED IS PARKED (2026-11-06).
   *
   * Satellite 25 (fbb86b2a, 18:29Z) and Satellite 30 (a2a2c981, 01:05Z) each
   * froze for hours because a table had reserved its next hand a moment
   * before a pause rose (a qualifier boundary, the hourly break, a table
   * break), and every waiter asked only isBetweenHands(), which is false
   * while ANY controller exists. The pause held the hand, and the waiter
   * waited for the hand: a circular wait that a break landing a few seconds
   * earlier or later decided. #9560 and #9615 closed it for the qualifier
   * boundary and the hourly break one owner at a time; this is the single
   * predicate every waiter now asks, so the timing of a break against a
   * reservation can never decide whether a tournament deals again.
   *
   * True only for the exact shape, every term proven from this engine:
   * running and current, physically at the pause gate (for any owner), the
   * controller IS the retained prepared original, its permit is the attempted
   * one for this hand, no continuation batch past sequence zero, the
   * controller reports handStarted === false, and no writer of any kind is in
   * flight. No card has been dealt and no chip has moved: the hand starts, in
   * full, the moment the last pause owner lifts.
   */
  override isPreparedOriginalHeldAtPauseGate(): boolean {
    const controller = this.handController;
    if (
      !this.running ||
      !this.lifecycleCanMutate() ||
      !this.isCurrentEngine() ||
      !this.isParkedBetweenHands() ||
      !controller ||
      this.retainedPreparedOriginalController !== controller ||
      this.f06CurrentPermit?.recoveryState() !== 'attempted' ||
      this.f06CurrentPermit.binding.hand_number !== String(this.handCount) ||
      this.handContinuation !== null ||
      this.hasSettlementInFlight() ||
      this.postHandTasksPromise !== null ||
      this.terminalBoundaryPendingGenerations.size !== 0 ||
      this.hasWeeklyPayoutMutationInFlight()
    )
      return false;
    if (typeof controller.getLifecyclePhase === 'function') {
      return controller.getLifecyclePhase().handStarted === false;
    }
    return JSON.parse(controller.serializeRecoveryState()).handStarted === false;
  }

  /**
   * A RETAINED HAND THAT NEVER STARTED IS PARKED FOR THE BREAK (2026-11-05).
   *
   * Spin 9139b7d2 (tournament 3111798e), 23:20:01Z: hand 55574170 was
   * allocated and its sequence-zero original retained in the 64 ms between
   * the engine-recovery-window announcement and the break's pauseForMaintenance
   * fan-out. runOriginalController then held that prepared original at the
   * pause gate (it may never become never_started once retention is
   * attempted, and a break forbids starting it), which is the designed
   * outcome - the hand played intact after the thaw. But the restart census
   * asked only isBetweenHands(), which is false while any controller exists,
   * so it named the table `cards_in_air` for the whole break with no card
   * dealt and no chip committed, and release 42126015699-1 (and 42099609162-1
   * before it) backed out.
   *
   * True only for that exact shape, every term proven from this engine:
   * running and current, under the maintenance hold, physically at the gate,
   * the controller IS the retained prepared original, its permit is the
   * attempted one for this hand, no continuation batch past sequence zero,
   * handStarted === false, and no writer of any kind in flight. That is the
   * same durable custody a successor generation reclaims and replays
   * (isPreparedOriginalParkedForSuccessor), so a restart over it loses nothing.
   * It certifies only the census's hand-in-flight question; durability of the
   * table's time banks is still asked separately.
   */
  override isPreparedOriginalHeldForMaintenance(): boolean {
    return this.maintenancePaused && this.isPreparedOriginalHeldAtPauseGate();
  }

  override describeHeldOriginalAtPauseGate(): { permitId: string; handNumber: string } | null {
    if (!this.isPreparedOriginalHeldAtPauseGate() || !this.f06CurrentPermit) return null;
    const binding = this.f06CurrentPermit.binding;
    return { permitId: String(binding.permit_id), handNumber: String(binding.hand_number) };
  }

  protected async readNextHandInputs(): Promise<SeatedPlayer[]> {
    // Live table between-hands REST reads (`table_seats`, `tournaments`, rake/halt)
    // sit directly on the hand-gap boundary. Elevate them via bulkhead priority
    // override so they never queue behind multi-page background elimination sweep
    // or balance scans while keeping all pool caps intact (incident 1e532243).
    return runWithEventDbPriority('high', async () => {
      // Seats and cash rake can be prepared in parallel under the rest.
      // Tournament blinds must wait until that rest ends: a level may advance
      // after this prepared roster is ready but before its hand is created.
      const reads = [
        this.withStepBudget(
          'load_seats',
          ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
          this.timeCashPrepareBranch('load_seats', loadSeatedPlayers(this.tableId))
        ),
        this.withStepBudget(
          'refresh_rake',
          ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
          this.timeCashPrepareBranch('refresh_rake', this.refreshRakeConfig())
        ),
        /* THE HALT, READ ONCE PER HAND ON A CLUSTER TABLE (2026-09-25). In
           parallel with the roster, so it costs the deal no latency, and on
           DEALING_HALT_TTL_MS rather than the rule re-read's minute - the gap
           in which a busy table went on starting hands after its Cluster had
           halted it. A no-op for every table outside a Cluster. The result is
           honoured by the isNextHandPaused() check that follows the rest, the
           last thing before dealHand(), and again at the top of the next pass. */
        this.withStepBudget(
          'refresh_dealing_halt',
          ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
          this.timeCashPrepareBranch('refresh_dealing_halt', this.refreshDealingHalt())
        ),
      ] as const;
      this.setLoopPhase('load_next_hand_inputs');
      const haltedBeforeRead = this.dealingHaltLock;
      // Do not fail fast and start another iteration while a sibling read is
      // still in its budget. The old roster is retained if any input fails.
      const [seats, rake, halt] = await Promise.allSettled(reads);
      if (seats.status === 'rejected') throw seats.reason;
      if (rake.status === 'rejected') throw rake.reason;
      if (halt.status === 'rejected') throw halt.reason;
      /* A HALT THAT LIFTED IN THIS READ GETS A ROSTER READ AFTER IT (Lightning
         Phase 7, 2026-10-02). LIGHTNING -> MUST_MOVE clears the halt only after
         every Lightning hand has settled, and those settlements moved chips on
         this table's anchor seats while it stood halted. The roster and the
         halt are separate round trips sent side by side, so the halt can be
         answered cleared while the roster beside it was answered before the
         last settlement committed - and the first hand back would be dealt on
         stacks the database no longer holds. When this read is the one that
         saw the lift, the seats are read once more, sent after the lift was
         observed, so they include every settlement the lift waited for. Costs
         one extra read per lift and nothing on any other hand. */
      if (haltedBeforeRead && !this.dealingHaltLock) {
        return await this.withStepBudget(
          'load_seats_after_halt_lift',
          ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
          this.timeCashPrepareBranch('load_seats_after_halt_lift', loadSeatedPlayers(this.tableId))
        );
      }
      return seats.value;
    });
  }

  protected refreshBlinds(): Promise<void> {
    if (!this.tableInfo || !this.isTournamentTable() || !this.lifecycleCanMutate())
      return Promise.resolve();
    const originalTable = this.tableInfo;
    const lifecycle = originalTable.lifecycle;
    const tournamentId = originalTable.tournament_id;
    const current = () =>
      this.lifecycleCanMutate() &&
      this.tableInfo === originalTable &&
      this.tableInfo.lifecycle === lifecycle &&
      this.tableInfo.tournament_id === tournamentId;
    return this.runOwnedReadContinuation(() => this.refreshBlindsOwned(current, originalTable));
  }

  private async refreshBlindsOwned(
    current: () => boolean,
    table: NonNullable<typeof this.tableInfo>
  ): Promise<void> {
    // BUG-error reporting-7463185461 FIX: retry up to 3x on transient fetch failures.
    // A single Node.js 'TypeError: fetch failed' (Supabase network blip) was
    // bubbling through to dealingLoop, triggering the error reporting error reporter
    // and incrementing consecutiveErrors toward the 10-error shutdown threshold.
    // Retrying here absorbs one-off network hiccups before they reach the loop.
    const MAX_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        if (!current()) return;
        const data = await runWithEventDbPriority('high', () =>
          loadTournamentBlinds(this.tableId, table.tournament_id!)
        );
        if (!current()) return;
        if (data) {
          /* AND TELL THE FELT (2026-09-09). `TABLE_META_UPDATE` - the message
             `TableService.subscribeToTable` has consumed since the 2026-05-18
             migration off `postgres_changes` - is CONSTRUCTED NOWHERE in this
             engine, and `ChannelHub` has no table subscription to deliver it
             on, so live blind-level changes and table renames have been
             silent for every seated player since that migration. The table's
             own socket is already subscribed and already carries every other
             discrete fact about this table, so the meta change goes out the
             same way, as `table_meta_update`. (`useTableStore`'s copy of the
             subscription still goes through the channel client and is still
             dead; the FELT is the surface a player is looking at.) */
          const changed =
            Number(table.small_blind) !== Number(data.small_blind) ||
            Number(table.big_blind) !== Number(data.big_blind) ||
            Number(table.ante ?? 0) !== Number(data.ante ?? 0);
          table.small_blind = data.small_blind;
          table.big_blind = data.big_blind;
          table.ante = data.ante;
          if (changed) {
            this.hub?.emitEvent(this.tableId, {
              type: 'table_meta_update',
              table_id: this.tableId,
              name: table.name ?? null,
              game_variant: table.game_variant ?? null,
              small_blind: data.small_blind,
              big_blind: data.big_blind,
              ante: data.ante ?? 0,
              timestamp: Date.now(),
            });
          }
        }
        return; // success
      } catch (err: any) {
        if (!current()) return;
        // Third copy of the same list, now also on the base. This one was the
        // narrowest of the three — it never listed `supabase_timeout`, the
        // wording the DB_TIMEOUT_MS abort actually emits, so the retry it
        // exists to perform did not fire for the most common timeout.
        const isTransient = ServerTableEngineBase.isTransientDbError(err);
        if (!isTransient || attempt === MAX_ATTEMPTS) throw err;
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // DEAL HAND — Complete hand lifecycle
  // ═══════════════════════════════════════════════════════════════════════════════

  // A reserved/unknown permit belongs to its original preparation until that
  // continuation exits. Recovery must not mistake an ordinary awaited read for
  // failed admission and retire the table before its controller can start.
  private f06HandPreparation: object | null = null;

  protected override f06PreparationDrained(): boolean {
    return this.f06HandPreparation === null;
  }

  getF06RecoverablePermit(): ReturnType<ServerTableEngineDealing['getF06RetainedPermit']> {
    return this.f06HandPreparation || this.f06CurrentPermit?.hasPreparedCancellation()
      ? null
      : this.getF06RetainedPermit();
  }

  protected async dealHand(players: SeatedPlayer[]): Promise<void> {
    this.dealAbandonedAtRestEnd = false;
    if (this.operatorClosureOnlyId) throw new Error('operator_cash_close_dealing_forbidden');
    // Resume an already-owned cancellation with the same immutable identity.
    // A lost response never permits allocation of a different hand first.
    // 2026-10-15: and a permit an earlier attempt reserved but never started
    // (its release at that attempt's end did not complete) is released here,
    // before any new number is taken. See resolveUnstartedF06Permit.
    if (await this.resolveUnstartedF06Permit()) {
      // The number prepared under this rest was asked for while that permit
      // still stood, so SQL refused it (hand_permit_unresolved). It is not
      // this attempt's failure: forget it and allocate fresh below.
      this.preparedF06AllocationError = null;
      this.preparedHandNumberValue = null;
    }
    const releaseSeatBoundary = await this.acquireSeatBoundary();
    const preparation = {};
    this.f06HandPreparation = preparation;
    const completedHandNumber = this.handCount;
    let handStarted = false;
    let retainedPreparedOriginal = false;
    // Why this attempt ended without a hand, when it did (diagnostics only).
    let unstartedCause: string | null = null;
    try {
      // The roster was selected before the between-hand rest and may now contain
      // a cashed-out occupancy. Revalidate it while departures cannot run.
      players = players.filter(
        (p) =>
          this.seatedPlayers.some(
            (current) =>
              current.user_id === p.user_id &&
              current.seat_number === p.seat_number &&
              current.occupancy_id === p.occupancy_id
          ) &&
          (this.isTournamentTable() ||
            ((!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
              this.isBlindedOff(p.user_id)) &&
              !this.waitingForBB.has(p.user_id) &&
              !this.isHeldForSwap(p.user_id)))
      );
      if (players.length < this.minPlayersToDeal()) return;
      if (!this.tableInfo) return;

      /* ═══ THE DIAMOND CASH HAND IS PRICED BY ITS SETTINGS (2026-10-06) ═══
         Read ONCE, here, before a hand number is allocated, and frozen into
         this hand's config. The settler recomputes the rake from the owner's
         published economics and refuses a hand whose number differs, so the
         engine has to price from the same rows - and a hand must be priced by
         the schedule in force when it was DEALT, not by one the owner
         inserted while the hand was in the air. Nothing is cached across
         hands, so there is no window in which a superseded number could price
         money; the next deal at every Diamond table reads the new answer.

         A READ THAT FAILS DEALS NOTHING. A hand the engine cannot price is a
         hand the settler will refuse, and refusing it AFTER players' Diamonds
         are in a pot is the one outcome worse than not dealing. Declining
         here costs nobody a Diamond: no hand number is taken and no card is
         dealt. */
      let diamondRakeSchedule: DiamondCashRakeSchedule | null = null;
      if (this.tableInfo.arena?.asset === 'diamonds' && !this.isTournamentTable()) {
        try {
          diamondRakeSchedule = await readDiamondCashRakeSchedule(
            Number(this.tableInfo.big_blind),
            true
          );
        } catch (scheduleError) {
          reportError(
            scheduleError instanceof Error ? scheduleError : new Error(String(scheduleError)),
            'ServerTableEngineDealing.diamond_cash_rake_schedule_unreadable'
          );
          return;
        }
      }

      // GLOBAL HAND NUMBER (2026-08-18). Allocated from the database sequence at
      // the moment the hand is dealt, so numbers ascend in true deal order across
      // every table, club, union, cash game and tournament, and can never repeat.
      // Was `this.handCount++` — a per-table counter that reset on every engine
      // restart and produced the same "Hand #196" on dozens of tables at once.
      // ALLOCATED UNDER THE REST since 2026-09-07 (prepareNextHand) - the same
      // sequence, taken at most a few seconds earlier and only for a hand that is
      // about to be dealt; a number held for longer than that is discarded and a
      // fresh one taken here, so the ascending-by-deal-order property holds.
      // PRE-PERMIT PAUSE & HAND-FOR-HAND GATE (2026-11-02): if a pause or
      // hand-for-hand release block arrived while resolveUnstartedF06Permit(),
      // acquireSeatBoundary(), or readDiamondCashRakeSchedule() was awaited
      // above, abort before allocating a hand number or reserving an
      // f06_hand_permits row. This prevents `never_started` permit churn on
      // tables paused at the hand boundary while preserving the post-allocation
      // `discardPreparedHandForPause()` guard immediately below.
      if (this.isNextHandPaused() || this.isHandForHandReleaseBlocked()) {
        this.discardPreparedHandForPause();
        return;
      }
      if (!this.isTournamentTable()) this.retireHandNumberWithForeignManifest(players);
      this.cashBreachSpan?.enter('deal_allocate');
      this.handCount = this.takePreparedHandNumber() ?? (await this.allocateGlobalHandNumber());
      await this.reserveF06Hand(this.handCount);
      this.cashBreachSpan?.enter('dealing');
      if (this.discardPreparedHandForPause()) return;
      // THE REST GOES ON for a permit reserved under it (hand delay
      // 2026-11-18, F06_RESERVE_LEAD_MS; 2026-11-19, the save moved under it
      // too). The blind read the lead started is awaited, so the hand is
      // built at the level in force; the last look is applied once now, so a
      // hold already standing costs no build or save; and the rest itself is
      // finished in runOriginalController after the seq-0 save
      // (restFinishesAfterRetention), where the last look runs again. A
      // refusal here leaves through the finally below, which releases the
      // reserved permit exactly once.
      if (this.restFinishesInsideDeal) {
        this.restFinishesInsideDeal = false;
        await this.awaitRestBlindRead();
        if (!this.handRestStillAllowsTheDeal()) {
          this.dealAbandonedAtRestEnd = true;
          unstartedCause = 'last_look_after_reserved_rest';
          return;
        }
        this.restFinishesAfterRetention = true;
        this.handPreparedUnderTheRest = true;
      }
      this.handsDealtThisSession++;
      const handNumber = this.handCount;
      this.handCompleteCallbackNotifiedHandNumber = null;
      const handStartMs = Date.now(); // FIX 149: Capture hand start time for telemetry
      this.currentHandStartedAt = handStartMs;
      this.currentHandCadence = this.pendingPriorHandCadence;
      this.pendingPriorHandCadence = null;
      // ENGINE RUNTIME SETTINGS (2026-11-19): the hand boundary. This hand reads this version to its end.
      this.currentHandRuntimeSettings = pinEngineRuntimeSettings(
        `table:${this.tableId}`,
        String(handNumber)
      );
      this.currentHandHoleCards.clear();
      this.currentHandWentToFlop = false;
      this.currentHandPotSize = 0;
      this.currentHandWinnerIds = [];
      this.currentHandRake = 0;
      this.currentHandBBJFee = 0;
      this.currentHandCommunityCards = [];
      this.currentHandCommunityCards2 = [];
      // TRIPLE-BOARD BOMB POT 2026-08-27: board 3 + bomb metadata are per-hand.
      this.currentHandCommunityCards3 = [];
      this.currentHandBombPot = null;
      this.currentHandVariant = null;
      // KILL POTS: per-hand record and cancellation. The ledger itself
      // (killSchedule) persists across hands by design.
      this.currentHandKillRecord = null;
      this.currentHandKillCancellation = null;
      // PER-HAND OPTION RECEIPTS: the count belongs to one hand.
      this.currentHandOptionReceipts = new Map();
      // THE TRIAL: the receipts belong to one hand.
      this.currentHandTrialReceipts = [];
      // vpipFloorLimpFoldsToARaise: a floor limp is remembered for one hand.
      if (this.currentHandVpipFloorLimps.size > 0) this.currentHandVpipFloorLimps = new Set();
      this.currentHandWinnersByBoard = [];
      // SHOWDOWN POLISH 2026-08-25: per-pot award breakdown is per-hand.
      this.currentHandPerPotAwards = [];
      this.currentHandActions = [];
      this.currentHandWinners = [];
      // Dan section 29: a stale pot breakdown would attribute THIS hand's
      // knockout to the previous hand's side pots, so it is cleared with the
      // winners it belongs to and never independently of them.
      this.currentHandPots = [];
      this.currentHandContributions.clear(); // Weighted contributed rake (Dan 2026-08-29): reset per-hand eligible contributions
      this.currentHandSawFlopForMoney = false; // ... and the hand's own money-facing flop fact
      // ... and the published schedule this hand is priced by, read above.
      this.currentHandDiamondRakeSchedule = diamondRakeSchedule;
      this.currentHandCashRakePolicy = undefined;
      this.currentHandReturnedUncalled.clear(); // ... and the returned-uncalled audit map
      this.currentHandInsuranceSettlements = []; // Bible V8 §4.19: Reset insurance settlements
      this.currentHandInsuranceNet = 0; // chip standard 2026-09-04: declared to the stack write
      this.currentHandCashoutRedirects = new Map(); // EV CASHOUT 2026-08-28: reset per hand
      this.completedOriginalShowdownReadMs = 0;
      this.lastAcceptedHandEndedAtMs = null;
      this.lastHoldDeadlineMs = null;
      this.currentHandShowdownResults = []; // BBJ: Reset showdown results for new hand
      this.currentHandAllInShowdown = false; // Dan 2026-10-24: the all-in tail is per hand
      this.currentHandTimerLog = []; // Bible V8 §2.15: Reset timer log
      this.currentHandNotificationLog = []; // Bible V8 §2.16: Reset notification log
      this.currentHandBBJHit = null; // BBJ: Reset hit detection for new hand
      this.currentHandBBJPayoutConfig = null;
      this.currentHandMiniBBJHit = null;
      this.currentHandMiniBBJTierId = null;
      // NOTE: rabbitHuntInFlight is deliberately NOT cleared here. It looks like
      // per-hand state and is not — it is a concurrency LOCK, taken immediately
      // before the billing RPC and released in that call's `finally`. Clearing it
      // at the hand boundary drops the lock out from under an in-flight purchase,
      // so a second tap sails past the "already loading" check and the player is
      // billed twice: exactly the failure the lock was added to prevent. The
      // `finally` is what bounds this set, on every path including a throw.
      this.currentHandRitBoards = 0; // RIT VERIFIER FIX 2026-08-21: new hand, no boards
      this.currentHandRitBaseBoardCount = 0;
      this.currentHandRitExtraBoards = [];
      this.timeBankActivatedThisTurn = false; // Bible V8 §6.2: Reset time bank flag for new hand
      this.showHandPlayers = null; // Reset voluntary show-hand set for new hand
      // Dan 2026-08-18: per-card reveal picks are per-hand intent too. If this
      // were not cleared, a card clicked on hand 12 would keep being exposed
      // on every later hand that happened to deal the same index.
      this.showHandCards = null;

      console.log(
        `[ServerTableEngine:${this.tableId}] Hand #${handNumber} - ${players.length} players`
      );

      // Convert to SeatPlayer format
      // ── DECK CAPACITY GUARD (2026-08-15) ─────────────────────────────────
      // Deck.deal throws 'Not enough cards in deck' when hole cards exhaust the
      // deck. HAND_START is emitted BEFORE dealHoleCards, and HAND_START marks
      // watchdog progress — so a table that cannot physically be dealt looped
      // "deal -> throw -> sleep 2s -> deal" forever with a perfectly green
      // watchdog. Refuse the deal instead, loudly and slowly.
      // 2026-08-23: this was a local map, unexported and invisible to the only
      // other copy of the same fact in HandController.getCardsPerPlayer(). Both
      // fell back to 2, so `flo8` would have passed a capacity check computed for
      // a two-card game and then been dealt four. One table now: VariantRules.
      const variantKey = (this.tableInfo?.game_variant || 'nlh').toLowerCase();
      const cardsPerPlayer = holeCardCount(variantKey);
      const deckSize = deckSizeFor(variantKey);
      const maxSeatable = maxSeatsFor(variantKey);

      if (players.length > maxSeatable) {
        reportError(
          new Error(
            `Deck cannot serve ${players.length} seats of ${variantKey} ` +
              `(${cardsPerPlayer}/player, ${deckSize}-card deck, max ${maxSeatable})`
          ),
          'ServerTableEngine.' + this.tableId + '.deck_capacity_exceeded'
        );
        this.handCount--; // this hand never happened

        /**
         * MARK PROGRESS, BECAUSE THE LOOP IS ALIVE (2026-08-25).
         *
         * This refusal is correct - the deck genuinely cannot serve the table -
         * but returning without marking progress made the engine lie about
         * itself. `lastProgressAtMs` froze while the loop kept ticking, so the
         * watchdog read a table that is refusing on purpose as a WEDGED one and
         * called killForRestart. That restarts the WHOLE ENGINE - every table on
         * the instance, ~2 minutes of 4404 rehydration, every seated human
         * dropped - to cure one table that will refuse identically the moment
         * the engine comes back. It is the mass-disconnect workstream's own
         * failure mode, triggered by a guard.
         *
         * The loop is not stuck. It is running, and the answer it keeps
         * producing is "no". Say so honestly and let the alarm above be the
         * signal, rather than a restart nobody asked for.
         *
         * The real cure is upstream: tournament tables are now built through
         * clampSeatsForVariant, so this branch should be unreachable for
         * anything created after 2026-08-25. It stays as a backstop, and a
         * backstop must not be able to take the fleet down.
         */
        this.markProgress();
        await this.sleep(30000); // do NOT hot-loop
        return;
      }

      const hcPlayers: SeatPlayer[] = players.map((p) => ({
        seat: p.seat_number,
        user_id: p.user_id,
        username: p.username,
        stack: p.stack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        // 2026-08-21 (round 2 — Dan: "they just get blinded out, it should
        // never affect the actual tournament functionality"): this MUST stay
        // hardcoded false. HandController's is_sitting_out filters mean "deal
        // AROUND this seat" — no cards, NO BLINDS — which is the opposite of
        // blind-off. Every player in hcPlayers is a full hand participant:
        // cash sit-outs were excluded from the roster above; tournament
        // sit-outs are dealt in, post blinds, and are insta-folded by
        // DisconnectEngine.onPlayerTurn when action reaches them. The
        // sitting-out UI state lives on table_seats.is_sitting_out, persisted
        // by the PLAYER_SAT_OUT/PLAYER_SAT_BACK handler in
        // ServerTableEngineBase and streamed to clients via realtime.
        is_sitting_out: false,
        // Bible V8 §2.3: Carry through identity fields for broadcast
        is_horse: p.is_horse ?? false,
        avatar_url: p.avatar_url ?? '',
        equipped_frame: p.equipped_frame ?? '',
        equipped_aura: p.equipped_aura ?? '',
      }));

      // Rotate dealer — AUDIT FIX 2026-07-19: SEAT-based moving button. Advance to
      // the next occupied seat clockwise from the previous button seat. If that
      // seat's player busted/left, getNextSeat naturally lands on the next present
      // player (dead-button behavior) — the button never moves backward, skips a
      // seat, or lands twice.
      const sortedSeats = players.map((p) => p.seat_number).sort((a, b) => a - b);
      const prevButtonSeat = this.lastButtonSeat;
      // Dan 2026-08-25, BINDING: "NEW PLAYERS NEVER GET THE BUTTON WHEN SITTING
      // DOWN. It skips over them and moves to the correct person." The wait-for-BB
      // gate above already holds a joiner out when it can SEE the button coming,
      // but the roster can change between that prediction and this rotation (a
      // player busts, leaves, or is evicted mid-iteration), so the guarantee is
      // enforced here, where the button is actually chosen. buttonEligible falls
      // back to the whole roster when nobody has played yet, so a table dealing
      // its first ever hand still gets a button.
      const buttonRoster = this.buttonEligible(players);
      const buttonSeats = buttonRoster.map((p) => p.seat_number).sort((a, b) => a - b);
      // A DRAWN first button (Spins) wins over the default, once, and only if
      // that seat is still occupied. Everything after hand one rotates normally.
      const drawnButton = this.forcedFirstButtonSeat;
      this.forcedFirstButtonSeat = null;
      const drawnIsSeated = drawnButton !== null && sortedSeats.includes(drawnButton);
      /**
       * THE FIRST BUTTON AT A TWO-HANDED TABLE IS DRAWN (2026-08-31, Phase 2.1).
       *
       * A Spin draws its first button in TournamentManagerBase.scheduleSpinPostReveal
       * and hands it here through `forcedFirstButtonSeat`. A 2-max SNG -- the
       * Heads-Up duel, ~11k games a week -- never reaches that path, so it fell
       * through to `buttonSeats[0]`: the LOWEST occupied seat. Seating is
       * seat-first, so the low seat is whoever arrived first, and heads-up the
       * button IS the small blind: acts first preflop and last postflop, the
       * largest positional edge in poker, in a format frequently decided in a
       * handful of hands. Horse-vs-horse play cancels it out in aggregate
       * (measured 49.94 / 50.06 by seat), which is why the money it moves has
       * never shown up in a win-rate query.
       *
       * Same generator as the deck and as the Spin draw: crypto, never
       * Math.random, because this is a money game.
       */
      const drawsFirstButton = !drawnIsSeated && prevButtonSeat <= 0 && sortedSeats.length === 2;
      const headsUpFirstButton = drawsFirstButton
        ? drawFirstButtonSeat(sortedSeats, secureRandomInt)
        : null;
      // Cash, heads-up back to three or more: the button stays for the entry
      // hand (HU-EXE-002). A button that stayed has not completed an orbit; see
      // orbitComplete below.
      const buttonStays =
        !drawnIsSeated &&
        headsUpFirstButton === null &&
        prevButtonSeat > 0 &&
        this.cashButtonStaysAfterHeadsUp(players, buttonRoster);
      let dealerSeat = drawnIsSeated
        ? (drawnButton as number)
        : headsUpFirstButton !== null
          ? headsUpFirstButton
          : prevButtonSeat > 0
            ? buttonStays
              ? prevButtonSeat
              : this.getNextSeat(prevButtonSeat, buttonRoster)
            : buttonSeats[0];
      if (headsUpFirstButton !== null && this.isTournamentTable()) {
        /**
         * PERSISTED, OR A RESTART RE-DRAWS IT. `lastButtonSeat` is memory only
         * and there is no settled hand for restoreButtonFromHistory to read, so
         * a restart between this draw and the first settled hand would come back
         * with prevButtonSeat = 0 and draw a SECOND time -- a fresh coin flip on
         * a game that already flipped. tables.first_button_seat is the column the
         * Spin draw already uses for exactly this, and TournamentManagerBase
         * .restoreDrawnFirstButtons re-applies it on resume for any tournament
         * table that has not yet settled a hand. Fire-and-forget with a warning:
         * losing the persist costs a re-draw, refusing to deal costs the game.
         *
         * TOURNAMENT TABLES ONLY, because that manager is the only reader of
         * the column -- nothing else in the repo selects it. A cash table
         * restarting before its first hand re-draws instead, which is fair
         * (no hand has been played), and a column written by one path and read
         * by none is the "declared 37 times, read by var() exactly zero times"
         * shape this codebase has already been bitten by.
         */
        void Promise.resolve(
          supabase
            .from('tables')
            .update({ first_button_seat: headsUpFirstButton })
            .eq('id', this.tableId)
        )
          .then(({ error }: { error: { message?: string } | null }) => {
            if (error) {
              console.warn(
                `[ServerTableEngine:${this.tableId}] Drawn heads-up first button (seat ${headsUpFirstButton}) not persisted (${error.message}) -- a restart before the first settled hand would re-draw it`
              );
            }
          })
          .catch((err: unknown) => {
            console.warn(
              `[ServerTableEngine:${this.tableId}] Heads-up first button persist threw: ${(err as Error)?.message ?? err}`
            );
          });
      }
      // A sole eligible incumbent can keep the button for one entry hand.
      // Giving it to a newcomer breaks cash entry rules and disagrees with the
      // blind predictor. Once dealt, the newcomers join the eligible rotation.
      /**
       * THE DEAD BUTTON, AND THE BIG BLIND THAT WAS PAID TWICE
       * (2026-08-31, Phase 2.2. TDA Rule 33.)
       *
       * Rotating the BUTTON forward is right at 3+ handed and wrong the moment a
       * table drops to two. Worked example, the common one: seats 1/2/3, button
       * on 1, small blind 2, big blind 3. Seat 1 busts. The rotation above walks
       * the button from 1 to the next occupied seat, 2 -- and heads-up the button
       * IS the small blind, so seat 2 posts the small and seat 3 posts the big
       * AGAIN. A full big blind of EV, taken from one player and handed to the
       * other, on roughly one in three Spins that reach heads-up.
       *
       * The rule the rest of poker uses is that the BLINDS advance and the button
       * follows them: the big blind moves one live player forward every hand and
       * the other seat takes the button. A player may post the small blind twice
       * running (that is what makes the button "dead"); nobody ever posts the big
       * blind twice. Re-running the example: the last big blind was seat 3, the
       * next live seat after 3 wraps to 2, so seat 2 posts the big blind and seat
       * 3 takes the button. Seat 3 paid the big blind and now pays the small.
       * Correct for the other two bust cases too -- see the table-driven spec.
       *
       * GATED ON BOTH PLAYERS HAVING BEEN DEALT IN ALREADY, which keeps this away
       * from the case the "button must always move" comment above protects: a
       * newcomer sitting down opposite an incumbent must be given the big blind,
       * not the button, or the wait-for-BB hold-out refuses and the table never
       * deals again.
       */
      if (!drawnIsSeated && headsUpFirstButton === null && players.length === 2) {
        // Dan 2026-08-25, BINDING: a player sitting down never receives the
        // button. Both survivors of a 3-handed hand are veterans by definition,
        // so the rule below applies to every case it is meant for; a newcomer
        // opposite an incumbent keeps the existing rotation, which hands them
        // the big blind and gets them dealt in.
        const bothWereDealtIn = players.every((p) => this.dealtInUserIds.has(p.user_id));
        const headsUpSeat = bothWereDealtIn
          ? headsUpButtonSeat(sortedSeats, this.lastBigBlindSeat)
          : null;
        if (headsUpSeat !== null && headsUpSeat > 0) {
          dealerSeat = headsUpSeat;
        }
      }
      /**
       * THE DEAD BUTTON RULE HOLDS AT EVERY TABLE SIZE (2026-09-25, TDA Rule 30)
       *
       * The block above applied "the blinds advance and the button follows"
       * only when the table had dropped to two. At three or more the button
       * still walked to the next occupied seat, which is the moving-button
       * convention, and a tournament is not played that way. Seats 1..6,
       * button 2, small blind 3, big blind 4, seat 3 busts: the walk put the
       * button on 4, so seat 4 posted the big blind and then held the button
       * (no small blind), and seat 5 went from UTG straight to the big blind.
       * When the BIG blind busted, seat 5 went small blind, then button, and
       * never posted a big blind that orbit. When a balanced-in player took
       * the empty seat between the button and the small blind, the walk
       * handed them the button and seats 4 and 5 posted the small and the big
       * blind twice running.
       *
       * tournamentDeadButtonSeats is the ONE definition of the rule, shared
       * with every predictor in the base class: the big blind advances one
       * live seat, the small blind is the seat that posted it last hand (dead
       * if that seat emptied) and the button is the seat that held the small
       * blind last hand (dead if that seat emptied). It stands down on the
       * first hand, on a cash table (whose published rule IS the moving
       * button) and heads-up, where the block above already holds. A drawn
       * first button is hand one by definition, so the two never meet.
       */
      const deadButton: BlindSeats | null =
        !drawnIsSeated && headsUpFirstButton === null
          ? this.tournamentDeadButtonSeats(players)
          : null;
      if (deadButton) {
        dealerSeat = deadButton.button;
      }
      this.currentHandDealerSeat = dealerSeat;
      this.lastButtonSeat = dealerSeat;
      // Everyone dealt into THIS hand is a veteran from the NEXT one onward, so
      // the button reaches them on the following orbit. Recorded after the button
      // is chosen, never before, or a first-time player would qualify to receive
      // the very button this line exists to keep away from them.
      this.previousHandOccupants = new Map(players.map((p) => [p.seat_number, p.user_id]));
      for (const p of players) {
        this.dealtInUserIds.add(p.user_id);
      }
      // Keep the legacy index roughly in sync for any remaining reads (defensive).
      this.dealerSeatIndex = Math.max(0, sortedSeats.indexOf(dealerSeat)) + 1;

      // Bible V8 §6: Orbit complete (button wrapped past the top seat) → refill
      // time banks. With seat-based rotation, a wrap means the new button seat is
      // not strictly greater than the previous one.
      // The one hand where the cash button stays (heads-up back to three or
      // more, HU-EXE-002) is not a wrap: the button did not move, so no time
      // bank refills and no sit-out orbit is counted for it. The walk resumes
      // from the same seat on the next hand and wraps exactly when it would have.
      const orbitComplete = prevButtonSeat > 0 && dealerSeat <= prevButtonSeat && !buttonStays;
      if (orbitComplete) {
        this.timeBankEngine.onOrbitComplete(this.tableId);
      }

      /**
       * ── AN ORBIT IS A BUTTON ROTATION, NOT A HAND (Dan, 2026-08-29) ─────────
       *
       * The rule is "removed after the button passes them TWICE, or after 5
       * minutes, whichever happens first". This counter has been wrong twice, in
       * the same direction, each fix moving it closer without arriving:
       *
       *   originally  bumped by the dealing loop's own tick — once per hand while
       *               dealing and once per 3-SECOND IDLE TICK while not, so on a
       *               quiet table "two orbits" became about nine seconds;
       *   2026-08-28  moved here, to the deal, and the comment said "an orbit is
       *               a hand". It is not. At a 6-max table a real orbit is about
       *               six hands, so "2 orbits" was being enforced as 3 hands —
       *               a player booted roughly four times sooner than the rule
       *               they were told.
       *
       * The correct signal was already being computed one line above for time
       * banks: `orbitComplete` is a genuine button wrap. Counted there now, so
       * the two halves of the rule finally mean what they say, and the
       * five-minute half is usually the one that fires — which is the rule as
       * Dan states it.
       *
       * The five-minute half is still evaluated on EVERY tick, deal or not. That
       * is the half that has to work when the table has gone quiet, which is
       * exactly when a seat would otherwise be held forever.
       */
      if (orbitComplete && !this.isTournamentTable()) {
        /* THE RETURN IS DELIBERATELY DISCARDED. This call's job is to ADVANCE the
         orbit counter, not to act on it: a hand is being dealt right now, and
         standing a player up between the button moving and the cards going out
         is the mid-hand removal that `evictExpiredSitOuts` and `leaveTable`
         both refuse. Whoever this increment just pushed over the limit is
         collected on the next pass of `evictExpiredSitOuts({ countOrbit:
         false })` at the top of the loop, which runs between hands and takes
         the seat lock. Said out loud because a bare discarded `string[]` of
         evictable players reads like a dropped result (it is synchronous, so it
         is a plain statement: no promise is dropped here). */
        this.disconnectEngine.tickSitOutsAndCollectEvictions(
          this.tableId,
          this.seatedPlayers.map((p) => p.user_id),
          { countOrbit: true }
        );
      }

      // Who posts the blinds this hand. ONE computation, used by the straddle
      // block below and by the away-blind cap further down — they were two
      // copies of the same arithmetic, which is a correctness trap: the day
      // somebody fixes the heads-up rule in one of them, the other silently
      // starts billing the wrong seat.
      //
      // This mirrors HandController.postBlinds exactly (heads-up: the button IS
      // the small blind; otherwise the small blind is the next seat clockwise),
      // over the same `players` roster HandController is about to receive. Its
      // getNextActiveSeat filters `is_sitting_out`, and every player in this
      // roster is built with `is_sitting_out: false`, so the two walks agree.
      //
      // Under the tournament dead-button rule the seats are the rule's own
      // (see `deadButton` above): the small blind can be DEAD - null here, no
      // seat posts it - and the button can sit on an empty seat. HandController
      // cannot derive either from the button, so the hand is TOLD its blind
      // seats through `config.blindSeats` below rather than left to walk.
      const sbSeat: number | null = deadButton
        ? deadButton.smallBlind
        : players.length === 2
          ? dealerSeat
          : this.getNextSeat(dealerSeat, players);
      const sbSeatPosition = deadButton ? deadButton.smallBlindSeat : (sbSeat as number);
      const bbSeat = deadButton ? deadButton.bigBlind : this.getNextSeat(sbSeat as number, players);

      // Bible V8 §4.4: Process straddles before hand starts
      let straddleResults: { seat: number; amount: number }[] = [];
      // Fixed limit refuses a straddle (BettingStructure.structureAllowsStraddle):
      // it is not counted as a fixed-limit wager, so a straddled limit preflop
      // took five levels. None is collected for a fixed-limit hand, whatever
      // the table row says; a mixed table still straddles its other games.
      if (this.tableInfo.straddle_enabled && structureAllowsStraddle(this.dealtGameVariant())) {
        // Build seat order starting from UTG (left of BB)
        const utgSeat = this.getNextSeat(bbSeat, players);

        const seatOrder: Array<{ seat: number; playerId: string }> = [];
        let currentSeat = utgSeat;
        // Exclude the blinds: two seats, or one when the small blind is dead.
        const blindSeatCount = sbSeat === null ? 1 : 2;
        for (let i = 0; i < players.length - blindSeatCount; i++) {
          // Exclude SB and BB
          const p = players.find((pl) => pl.seat_number === currentSeat);
          if (p) seatOrder.push({ seat: p.seat_number, playerId: p.user_id });
          currentSeat = this.getNextSeat(currentSeat, players);
        }

        // ═══ V48 VOLUNTARY STRADDLE (2026-09-05) ═══════════════════════════
        // A horse has never posted a voluntary straddle. The layer that reads
        // a straddled pot correctly shipped on 2026-08-26 (V18) and the fleet
        // opened straddle tables on 2026-08-28, but nothing on the horse side
        // ever ENROLLED, so every straddle at every table came from a human or
        // from the host's mandatory setting. It is one of the most visible
        // absences at a live table: the seat that never straddles, ever.
        //
        // The rate is the horse's own persona (HorsePersona.straddleRate,
        // skewed the way real players are - most never, a few nearly always),
        // and the answer is deterministic in (horse, hand): a replayed hand
        // must straddle the same way twice, and a test must be able to assert
        // the distribution. Humans are untouched - this only ever enrolls or
        // unenrolls a horse, and the host's mandatory setting still overrides
        // everything.
        for (const entry of seatOrder) {
          const seated = this.seatedPlayers.find((sp) => sp.user_id === entry.playerId);
          if (!seated?.is_horse) continue;
          try {
            const persona = resolvePersona(seated.horse_profile, seated.user_id);
            const wants = wantsStraddle(seated.user_id, handNumber, persona.straddleRate);
            this.straddleEngine.toggleAutoStraddle(this.tableId, seated.user_id, wants);
            if (wants) noteFire('v48_straddle_enrolled');
          } catch {
            /* a persona must never be able to stop a hand being dealt */
          }
        }

        const stackMap = new Map(players.map((p) => [p.user_id, p.stack]));
        // FIX 114: UTG straddle only — no Mississippi
        const straddleConfig = {
          enabled: true,
          maxStraddles: 1, // FIX 114: UTG only — always 1
          straddleMultiplier: 2,
          // A6/A7: mandatory UTG straddle when the host chose "Auto UTG Straddle"
          mandatoryUtg: (this.tableInfo as any).auto_utg_straddle === true,
        };
        this.straddleEngine.configure(this.tableId, straddleConfig);
        const result = this.straddleEngine.processStraddles(
          this.tableId,
          this.tableInfo.big_blind,
          seatOrder,
          stackMap
        );
        if (result.posted) {
          straddleResults = result.straddles.map((s) => ({ seat: s.seatNumber, amount: s.amount }));
        }
      }

      // Bible V8 §1.9 / Appendix A: Get full rake + BBJ config for this stakes/variant
      // Single lookup — used for both rakeConfig and bbjConfig
      const fullRakeConfig = this.getFullRakeAndBBJConfig();

      // FIX-218: Bible V8 §4.22 — Bomb pot detection based on table settings.
      // ROUND 3 AUDIT FIX (2026-08-20): the modulo ran on handNumber, which is
      // the GLOBAL allocator — cadence was a coin flip, not a schedule.
      //
      // BOMB POT STANDARDIZATION 2026-08-27 (Dan's spec §4): the raw counter is
      // replaced by BombPotScheduler, which adds once_per_orbit, timed and
      // bomb_pot_only trigger modes, single pending-token semantics (a paused
      // table owes ONE bomb, never a backlog) and the minimum-players gate — a
      // due bomb stays pending until bomb_pot_min_players (default 3) are dealt
      // in. The decision is made HERE, once per hand, at the hand boundary; a
      // hand already in progress can never become a bomb pot (spec §4.1).
      let bombPotConfig: HandConfig['bombPot'];
      let bombHandVariant: string | null = null;
      {
        const schedulerSettings = bombPotSettingsFromTable(this.tableInfo);
        // FULL SCHEDULER PERSISTENCE (2026-08-28): restore the trigger state —
        // every-N counter, orbit anchor, pending token, timed clock, separate
        // bomb button — on the first hand after an engine restart. restoreState
        // fills a FRESH scheduler only, so this is a no-op ever after. The
        // legacy bomb_pot_next_due_at column stays as a timed-mode fallback for
        // rows written before the jsonb existed.
        if (schedulerSettings.enabled) {
          const persistedState = this.tableInfo.bomb_pot_sched_state;
          this.bombPotScheduler.restoreState(persistedState);
          if (
            this.bombButtonSeat == null &&
            persistedState &&
            typeof (persistedState as { b?: unknown }).b === 'number'
          ) {
            this.bombButtonSeat = (persistedState as { b: number }).b;
          }
          if (schedulerSettings.triggerMode === 'timed') {
            const persisted = Date.parse(this.tableInfo.bomb_pot_next_due_at ?? '');
            if (Number.isFinite(persisted)) this.bombPotScheduler.seedNextDueAt(persisted);
          }
        }

        // The scheduler decides FIRST. Two reasons, both learned here:
        //
        //  1. COST. The manual-pending flag needs a FRESH read (the throttled
        //     tableInfo re-read is far too slow for "next hand"), and that is
        //     one extra round trip per hand per bomb table. Asking the
        //     scheduler first means the read is skipped entirely on hands that
        //     are already bombs.
        //  2. THE HOST'S REQUEST IS NOT SWALLOWED. Reading first consumed and
        //     cleared the manual flag even when the scheduler was about to fire
        //     anyway — the host asked for an EXTRA bomb, got the one that was
        //     already coming, and their request vanished with nothing to show
        //     for it. Spec §4.3 collapses two SCHEDULED triggers into one; a
        //     manual request is a separate intent, so it is preserved for the
        //     next hand that is not already a bomb.
        let decision: BombPotDecision = this.bombPotScheduler.noteHandStart(
          schedulerSettings,
          dealerSeat,
          players.length,
          Date.now()
        );

        // MANUAL_NEXT_HAND (spec §2.1/§15.3): an authorized host can schedule
        // exactly one bomb for the next valid hand via
        // fn_request_manual_bomb_pot (role-gated + audited server-side). Only
        // consulted on a bomb-enabled table that is not ALREADY dealing a bomb.
        // Fail closed: if the flag cannot be cleared the bomb does not fire,
        // because a bomb that fires twice is worse than one that arrives a hand
        // late.
        if (
          !decision.isBombPot &&
          this.tableInfo.bomb_pot_enabled === true &&
          // A tournament never deals a bomb, manual or scheduled (P9.2).
          !this.isTournamentTable() &&
          // PUSHED, NOT POLLED (2026-08-29). This block used to run on EVERY
          // non-bomb hand of every bomb table — one round trip on the hand-start
          // critical path to learn a flag that is false essentially always.
          // fn_request_manual_bomb_pot now broadcasts on the table topic this
          // engine already holds open, and the throttled table refresh (which
          // was already happening) latches the column as the backstop for a
          // broadcast the engine was not alive to hear. Either way the database
          // is touched only when there is genuinely something to claim.
          this.manualBombPushed &&
          // Below the floor the request simply stays pending (spec §3.1), so
          // there is nothing to claim and no reason to touch the database.
          players.length >= schedulerSettings.minPlayers
        ) {
          try {
            /**
             * ONE ROUND TRIP, AND THE CLAIM IS ATOMIC (2026-08-29).
             *
             * This was SELECT-then-UPDATE: two sequential awaits on the
             * hand-start critical path of every bomb-enabled table, on every
             * hand that was not already a bomb. It was also a check-then-act
             * with no predicate on the write, so two engines overlapping during
             * a shard handoff or a restart could both read `true` and both fire
             * — precisely the "a bomb that fires twice" outcome the fail-closed
             * comment above says it exists to prevent.
             *
             * A conditional UPDATE ... WHERE bomb_pot_manual_pending = true is
             * both halves at once: exactly one caller gets a row back, and that
             * caller owns the bomb. No row back means somebody else claimed it
             * or it was never set. Still fails closed — an error claims nothing.
             *
             * The minPlayers gate moved OUT of this block and into the condition
             * above, because with an atomic claim the order matters: claiming
             * first and then discovering the table is short would consume the
             * host's request and fire nothing.
             */
            this.cashBreachSpan?.enter('deal_bomb_claim');
            const { data: claimed, error: claimErr } = await supabase
              .from('tables')
              .update({ bomb_pot_manual_pending: false })
              .eq('id', this.tableId)
              .eq('bomb_pot_manual_pending', true)
              .select('id')
              .maybeSingle();
            this.cashBreachSpan?.enter('dealing');
            if (claimErr) {
              // Fail closed and KEEP the armed flag, so the next hand tries
              // again rather than dropping the host's request on one blip.
              console.warn('[BombPot] manual claim failed - deferring:', claimErr.message);
            } else if (claimed) {
              this.manualBombPushed = false;
              decision = { isBombPot: true, triggerReason: 'manual_next_hand' };
            } else {
              // No row came back: somebody else claimed it, or the flag was
              // already false (a broadcast heard twice, or heard after another
              // engine consumed it). Disarm — there is nothing left to claim.
              this.manualBombPushed = false;
            }
          } catch (err) {
            console.warn('[BombPot] manual claim threw:', err);
          }
        }

        if (decision.isBombPot) {
          // SEPARATE BOMB BUTTON (spec §5.3, buttonPolicy SEPARATE_BOMB_BUTTON):
          // bomb hands keep their own button rotation and the REGULAR button
          // does not move — the next normal hand resumes exactly where it would
          // have been had the bomb hand not happened. That is the "intervening
          // hands" definition the spec demands be explicit: normal rotation is
          // simply blind to bomb hands. The bomb button starts on the current
          // regular button and advances clockwise among the seats dealt into
          // each bomb hand (getNextSeat skips vacated seats — dead-button
          // behaviour matches the regular rotation's own).
          if ((this.tableInfo.bomb_pot_button_policy ?? 'regular') === 'separate') {
            // 2026-08-29: rotate over buttonRoster, not the raw seat list.
            // buttonRoster is this.buttonEligible(players), built above for the
            // regular rotation precisely to honour Dan's binding rule — "NEW
            // PLAYERS NEVER GET THE BUTTON WHEN SITTING DOWN. It skips over them
            // and moves to the correct person." Rotating the BOMB button over
            // `players` let a player who had never been dealt a hand here
            // receive the button on their very first one, which sets postflop
            // action order and odd-chip allocation for that hand. The rule is
            // about the button, not about which kind of hand it is.
            const bombSeat =
              this.bombButtonSeat != null
                ? this.getNextSeat(this.bombButtonSeat, buttonRoster)
                : dealerSeat;
            this.bombButtonSeat = bombSeat;
            // Rewind the regular rotation: it advanced above for what is now a
            // bomb hand. prevButtonSeat is this function's pre-rotation state.
            this.lastButtonSeat = prevButtonSeat > 0 ? prevButtonSeat : this.lastButtonSeat;
            dealerSeat = bombSeat;
            this.currentHandDealerSeat = bombSeat;
          }
          // Board count: the canonical 1-3 column wins; the legacy double-board
          // boolean maps to 2. HandController still downgrades stepwise if the
          // deck cannot cover players × holeCards + 5 × boards (spec §3.1).
          const rawBoardCount =
            this.tableInfo.bomb_pot_board_count ??
            ((this.tableInfo.bomb_pot_double_board ?? false) ? 2 : 1);
          const boardCount = (rawBoardCount >= 3 ? 3 : rawBoardCount === 2 ? 2 : 1) as 1 | 2 | 3;
          const anteFixed = this.tableInfo.bomb_pot_ante_fixed ?? 0;
          bombPotConfig = {
            anteMultiplier: this.tableInfo.bomb_pot_ante_multiplier ?? 2,
            // Legacy flag kept in lockstep so older consumers keep working.
            doubleBoard: boardCount >= 2,
            boardCount,
            // FIXED ante mode (spec §3): a positive fixed amount overrides the
            // BB multiple. Zero/null means BB-multiple mode.
            anteFixed: anteFixed > 0 ? anteFixed : undefined,
            triggerReason: decision.triggerReason,
          };
          // VARIANT OVERRIDE (spec §10.1): an NLH table can deal PLO bomb
          // hands. resolveBombPotVariant whitelists the value — anything
          // unknown means "same as table", never a half-understood game.
          const tableVariant = this.dealtGameVariant();
          const resolved = resolveBombPotVariant(tableVariant, this.tableInfo.bomb_pot_variant);
          if (resolved !== tableVariant) {
            // Deck feasibility for the OVERRIDE variant: a 9-handed table
            // overridden to PLO6 would need 54 hole cards from a 52-card deck.
            // The multi-board downgrade in HandController assumes hole cards
            // fit; hole cards that do not fit mean the override — not the
            // boards — must yield, and the hand deals as the table's own game.
            const holeNeed = players.length * holeCardCount(resolved) + 5;
            /**
             * 2026-08-29: the deck test alone is not the seat law.
             *
             * maxSeatsFor('plo5') is (52-5)/5 = 9, so nine players passed this
             * check and were dealt a NINE-HANDED PLO5 bomb hand — a table this
             * same file (and ServerTableEngineRunout) states is illegal: "PLO6
             * is 6-max and PLO5 is 7-max (Dan)". maxSeatsForVariant is where
             * that rule lives, and it was not being asked.
             *
             * It was not only a rules violation. Nine PLO5 hands is 45 hole
             * cards, so 15 more for three boards does not fit and
             * postBombPotAntes silently downgraded the host's three boards to
             * one — the host lost the whole feature to a console.warn nobody
             * reads, on a hand that should not have used the override at all.
             *
             * Both tests must pass. Failing either means the OVERRIDE yields
             * and the hand deals the table's own game, which is exactly the
             * fallback the surrounding comment already describes.
             */
            const seatMax = maxSeatsForVariant(resolved);
            if (holeNeed <= deckSizeFor(resolved) && players.length <= seatMax) {
              bombHandVariant = resolved;
            } else if (players.length > seatMax) {
              console.warn(
                `[BombPot] variant override ${resolved} skipped: ${players.length} players exceeds ` +
                  `its ${seatMax}-seat limit - dealing ${tableVariant}`
              );
            } else {
              console.warn(
                `[BombPot] variant override ${resolved} skipped: ${players.length} players need ` +
                  `${holeNeed} cards > ${deckSizeFor(resolved)}-card deck - dealing ${tableVariant}`
              );
            }
          }
        }

        /**
         * PERSIST THE SCHEDULER — AFTER THE DECISION, NOT BEFORE (2026-08-29).
         *
         * Counter ticks, token set/consumed, clock reset, bomb button advanced.
         * One small row write per hand, bomb-enabled tables only.
         * Fire-and-forget: a lost write costs one cycle of drift after the NEXT
         * restart, the exact cost every restart carried before persistence
         * existed.
         *
         * Two changes here.
         *
         * ORDER. This block used to run BEFORE `if (decision.isBombPot)`, so on
         * a bomb hand the `b` it wrote was the PREVIOUS bomb hand's button seat
         * — the seat this hand is using had not been chosen yet. It self-healed
         * on the next hand in modes that write every hand, but a restart in that
         * window replayed a stale bomb button.
         *
         * THE OFF SWITCH. The write was gated on `schedulerSettings.enabled`,
         * while noteHandStart calls reset() when the schedule is disabled. So
         * turning bomb pots off dropped the in-memory token and left the
         * PERSISTED one — `{p: true}` — sitting in the row. Re-enable, restart,
         * and restoreState loaded that stale token and detonated a bomb on the
         * first valid hand, which is precisely what "re-enabling starts a fresh
         * schedule" exists to prevent. A disabled schedule now clears the row,
         * once, and the JSON-diff guard keeps it to a single write.
         */
        {
          const enabled = schedulerSettings.enabled;
          const dueAt = enabled ? this.bombPotScheduler.nextBombDueAt(schedulerSettings) : null;
          const dueAtIso = dueAt !== null ? new Date(dueAt).toISOString() : null;
          const snapObj = enabled
            ? { ...this.bombPotScheduler.exportState(), b: this.bombButtonSeat ?? null }
            : null;
          const snap = canonicalBombPotPersistKey(snapObj, dueAtIso);
          if (this.bombPotSchedPersistedJson === null) {
            // Seed from the loaded `tables` row so non-bomb tables (already
            // NULL/NULL) and restarted timed/bomb-pot-only tables whose state
            // did not move on Hand 1 skip no-op UPDATEs on `tables` (154 cols
            // in supabase_realtime).
            this.bombPotSchedPersistedJson = canonicalBombPotPersistKey(
              this.tableInfo.bomb_pot_sched_state ?? null,
              this.tableInfo.bomb_pot_next_due_at ?? null
            );
          }
          if (snap !== this.bombPotSchedPersistedJson) {
            this.bombPotSchedPersistedJson = snap;
            this.tableInfo.bomb_pot_sched_state = snapObj;
            this.tableInfo.bomb_pot_next_due_at = dueAtIso;
            // Promise.resolve turns the PostgrestBuilder thenable into a real
            // Promise so the house .catch rule (noUnhandledRejections.test.ts)
            // is satisfiable.
            let query = supabase
              .from('tables')
              .update({ bomb_pot_sched_state: snapObj, bomb_pot_next_due_at: dueAtIso })
              .eq('id', this.tableId);
            if (snapObj === null && dueAtIso === null) {
              query = query.or(BOMB_POT_CLEAR_CHANGED_FILTER);
            }
            void Promise.resolve(query)
              .then(({ error }) => {
                if (error) {
                  console.warn('[BombPot] scheduler persistence failed:', error.message);
                }
              })
              .catch((err: unknown) => {
                console.warn('[BombPot] scheduler persistence threw:', err);
              });
          }
        }
      }

      // ── Dan 2026-08-23: bill this hand's blinds against the away-blind cap ──
      //
      // Recorded here rather than inside HandController.postBlinds because the
      // cap is a property of the PLAYER's presence, and HandController knows
      // nothing about presence — it is a pure hand engine and should stay one.
      // `sbSeat` / `bbSeat` are the shared computation above, so this can never
      // disagree with the seats that actually get charged.
      //
      // Skipped for bomb pots (everyone antes, nobody posts a blind) and for
      // tournaments (a tournament player is blinded off by design — removing
      // them would break elimination and the tournament could never end).
      //
      // noteBlindChargedWhileAway is a no-op for a player who is present, so
      // every branch below is safe to call unconditionally.
      /**
       * THE BIG BLIND ANCHOR, RECORDED ONLY WHEN A BIG BLIND IS ACTUALLY POSTED
       * (2026-08-31, audit of my own Phase 2 commit).
       *
       * The heads-up dead-button rule reads `lastBigBlindSeat` on the NEXT hand
       * to decide who posts next. It was written beside the shared sb/bb
       * computation above, which runs on every hand -- including a bomb pot,
       * where HandController calls postBombPotAntes and returns BEFORE
       * postBlinds(), so nobody posts a blind at all. The very next block skips
       * its away-blind charge for exactly that reason and says so.
       *
       * Recording a big blind that was never posted walks the anchor one seat
       * too far, and on the following hand the rule would hand the big blind
       * back to the player who last really paid it -- reintroducing, at a
       * two-handed bomb-pot table, the bug this rule exists to remove.
       *
       * `bombPotConfig` is only decided further up, which is why this sits here
       * rather than beside the computation it copies.
       */
      if (!bombPotConfig) {
        this.lastBigBlindSeat = bbSeat;
        // The small blind SEAT, posted or dead: the next tournament button
        // (tournamentDeadButtonSeats). Recorded on exactly the hands the big
        // blind anchor is, for the same reason.
        this.lastSmallBlindSeat = sbSeatPosition;
      }

      if (!this.isTournamentTable() && !bombPotConfig && players.length >= 2) {
        const chargeBlind = (seatNumber: number, which: 'sb' | 'bb') => {
          const occupant = players.find((p) => p.seat_number === seatNumber);
          if (!occupant) return;
          this.disconnectEngine.noteBlindChargedWhileAway(this.tableId, occupant.user_id, which);
        };

        if (sbSeat !== null) chargeBlind(sbSeat, 'sb');
        chargeBlind(bbSeat, 'bb');

        // The posted blinds are not the only blinds. Two other paths take money
        // from a seat before a card is dealt, and an away player can be in
        // either — missing them would let somebody be ground down by exactly
        // the charges this cap exists to stop.
        //
        // Dead blinds (returning from sit-out) take a dead SB AND a live BB in
        // the SAME hand, so that player has spent the entire budget in one go
        // and is stood up before the next deal. That is the correct outcome:
        // they came back, immediately went away again, and paid a full blind
        // cycle for it.
        if (this.returningFromSitout.size > 0) {
          for (const p of players) {
            if (!this.returningFromSitout.has(p.user_id)) continue;
            if (this.postingBBToEnter.has(p.user_id)) continue;
            if (p.seat_number === sbSeat || p.seat_number === bbSeat) continue;
            this.disconnectEngine.noteBlindChargedWhileAway(this.tableId, p.user_id, 'sb');
            this.disconnectEngine.noteBlindChargedWhileAway(this.tableId, p.user_id, 'bb');
          }
        }
        // "Post BB to enter" takes a live big blind only.
        if (this.postingBBToEnter.size > 0) {
          for (const p of players) {
            if (!this.postingBBToEnter.has(p.user_id)) continue;
            if (p.seat_number === sbSeat || p.seat_number === bbSeat) continue;
            this.disconnectEngine.noteBlindChargedWhileAway(this.tableId, p.user_id, 'bb');
          }
        }
      }

      // Entry posting belongs exclusively to cash games. Tournament moves and
      // late registration never add a live BB outside the natural blind seats,
      // even if an old in-memory arrival marker remains.
      const entryCharges = this.entryChargeSeats(players);
      const bbOnlyPostSeats = entryCharges.bbOnlyPosts;

      /* ── KILL POT (rule manifest kill-v1) ────────────────────────────────
         Decided HERE, once, at the hand boundary, from the settings the table
         row holds now: a change of mode or threshold takes effect at the next
         hand, and a pending kill keeps the mode frozen into it. A kill is
         played only if its killer is in the roster this hand is dealt to;
         otherwise it is cancelled with the reason recorded on this hand's row.
         Pure - nothing is committed until the controller exists (below), so
         a deal that is prepared and then abandoned changes nothing. */
      const killSettings = this.killSettingsFromTable();
      const killDecision = this.killSchedule.decide({
        settings: killSettings,
        variant: bombHandVariant ?? this.dealtGameVariant(),
        isTournament: this.isTournamentTable(),
        isBombHand: Boolean(bombPotConfig),
        asset: this.tableInfo.arena?.asset === 'diamonds' ? 'diamonds' : 'chips',
        baseBigBlind: Number(this.tableInfo.big_blind),
        roster: players.map((p) => ({ userId: p.user_id, seat: p.seat_number })),
        sbSeat,
        bbSeat,
      });

      const config: HandConfig = {
        asset: this.tableInfo.arena?.asset ?? 'chips',
        tableId: this.tableId,
        handNumber,
        /* Dan 2026-08-28, binding: a tournament showdown is always face up, so
         applyShowdownRevealRules skips the cash-game muck courtesy entirely.
         Same predicate every other tournament branch in this file uses. */
        isTournament: this.isTournamentTable(),
        // VARIANT OVERRIDE (spec §10.1): a bomb hand may play a different
        // variant from the table. Everything downstream — evaluator, hole-card
        // count, betting structure, horse equity, hand history — reads the
        // HAND's variant, so this one assignment is the entire override.
        gameVariant: (bombHandVariant ?? this.dealtGameVariant()) as GameVariant,
        smallBlind: this.tableInfo.small_blind,
        bigBlind: this.tableInfo.big_blind,
        /* FIX-219: Bible V8 §4.3 — Respect ante_enabled toggle; if disabled, zero
         out ante. That is a CASH-TABLE toggle: CreateTableModal writes it
         (`ante_enabled: parseFloat(anteAmount) > 0`) and the lobby gates its
         ante badge on it.

         ── A TOURNAMENT ANTE IS NOT SUBJECT TO IT (2026-08-27) ──────────────
         Measured in production: `ante_enabled` is FALSE on ALL 93,416 table
         rows, so this expression yielded `undefined` every time and
         HandController's `if (this.config.ante)` never fired. NO ANTE HAS EVER
         BEEN POSTED, on any table, anywhere.

         For cash that is at worst a dormant feature. For tournaments it is
         wrong: the ante comes from the BLIND STRUCTURE, refreshed on every
         level change by refreshBlindsFromDb (which sets `this.tableInfo.ante =
         data.ante` and cannot set a toggle it does not own). 10,085 tournaments
         carry non-zero antes in their structure and 43 were live at the time of
         writing; every one of them advertised "Level N: x/y ante z" in the
         blinds tab and collected nothing. That materially changes tournament
         play, which is exactly what an ante is for.

         So: tournaments take the ante their level specifies; cash keeps the
         toggle. */
        ante: this.tableInfo.tournament_id
          ? this.tableInfo.ante
          : (this.tableInfo.ante_enabled ?? true)
            ? this.tableInfo.ante
            : undefined,
        bigBlindAnte: this.tableInfo.big_blind_ante_enabled ?? false,
        // 2026-08-22 parity: AoF tables restrict preflop to fold / all-in.
        allInOrFold: this.tableInfo.all_in_or_fold ?? false,
        bombPot: bombPotConfig,
        // KILL POT: the frozen kill state and the hand's effective limits.
        killPot: killDecision.kind === 'kill' ? killDecision.hand : undefined,
        /**
         * A BOMB HAND HAS NO STRADDLE (2026-08-29).
         *
         * The straddle block runs above, BEFORE the bomb decision, so on a
         * straddle-enabled table straddleResults was populated on every bomb
         * hand and handed straight into HandConfig. HandController reads
         * config.straddles in exactly two places — postBlinds, and the
         * preflop-first-action branch of setNextPlayer — and a bomb hand reaches
         * neither, because everyone antes and the hand opens on the flop.
         *
         * So no money moved and nothing was visibly wrong. What existed was a
         * HandConfig asserting straddles that were never posted: a loaded gun
         * for whoever next touches either of those branches, or adds a third
         * reader. Say plainly that a bomb hand has none.
         */
        straddles: bombPotConfig || straddleResults.length === 0 ? undefined : straddleResults,
        // Bible V8 §4.2: Dead blinds for players returning from sit-out
        deadBlinds:
          !this.isTournamentTable() &&
          this.returningFromSitout.size > 0 &&
          entryCharges.deadBlinds.length > 0
            ? entryCharges.deadBlinds
            : undefined,
        // AUDIT FIX 2026-07-19: "Post BB to enter" players post a live BB only.
        // Cash only: tournament arrivals never post to enter.
        bbOnlyPosts: bbOnlyPostSeats.length > 0 ? bbOnlyPostSeats : undefined,
        /**
         * THE HAND IS TOLD ITS BLIND SEATS (2026-09-25, the dead button at
         * every table size). Under the tournament rule the small blind can be
         * dead and the button can sit on an empty seat, neither of which
         * HandController's own walk from the button can express. On a cash
         * table this stays undefined and the controller walks as it always
         * has: the published cash rule is the moving button, and its entry
         * hold-outs are built on that walk.
         */
        blindSeats: this.isTournamentTable() ? { smallBlind: sbSeat, bigBlind: bbSeat } : undefined,
        // RAKE-AUDIT 2026-07-24: tournament pots are NEVER raked and never pay a
        // BBJ fee — the house take for tournaments/SNGs is the 10% entry fee at
        // buy-in. Pre-fix the cash schedule (10% + cap) was deducted from every
        // tournament pot and credited NOWHERE (postHandTasks skips all tournament
        // rake logging), silently destroying tournament chips on every raked hand
        // (verified live: 62,422 tournament chips deducted across 4,735 tournament
        // hands in the 7 days before this fix).
        rakeConfig: this.isTournamentTable()
          ? { percent: 0, cap: 0, noFlopNoDrop: true }
          : {
              cashPolicy: { version: 1, scope: this.getRakeOverride()?.scope ?? 'standard' },
              percent: fullRakeConfig.rakePercent,
              cap: fullRakeConfig.rakeCap,
              noFlopNoDrop: true,
              // FIX 166: Bible V8 §7.19 — player-count-based rake caps
              // (heads-up = 50% everywhere; 3-handed = 75% on a nine-max table
              // and the full cap on a 6/7/8-max one, Dan 2026-09-14).
              playerCountCaps: getPlayerCountCaps(fullRakeConfig.rakeCap, this.tableSeatCount()),
            },
        /* The owner's Diamond schedule, read above. Null on every chip hand
           and every tournament hand, which leaves `rakeConfig` above the only
           thing those hands are priced by - byte for byte as before. */
        diamondRakeSchedule,
        bbjConfig: {
          // FIX-A2 2026-07-19 gated the BBJ fee-drop on bbj_percent > 0.
          // RAKE-AUDIT 2026-07-24: that gate killed BBJ platform-wide — every live
          // table had bbj_percent at its 0.00 column default AND loadTable never
          // selected the column, so `?? 0` disabled the fee on all 878 active
          // tables (verified live: zero BBJ collected after 2026-07-19 16:29 UTC).
          // BBJ is now ON by default for eligible cash games per Dan's rake
          // schedule; an EXPLICIT bbj_percent = 0 on the table row still disables
          // it per-table (loadTable now selects bbj_percent; DB backfilled to 100).
          // Tournaments never collect the BBJ fee.
          enabled:
            !this.isTournamentTable() &&
            fullRakeConfig.bbjEnabled &&
            ((this.tableInfo as any)?.bbj_percent ?? 100) > 0,
          feeBB: fullRakeConfig.bbjFeeBB,
          minPotBB: fullRakeConfig.rules.minPotBB,
          minPlayersDealt: fullRakeConfig.rules.minPlayersDealt,
        },
      };

      // VARIANT OVERRIDE (spec §10.1): remember what THIS hand is being played
      // as — Settlement writes hand_history.game_variant from this, and it must
      // say plo4 on a PLO4 bomb hand even at an NLH table.
      this.currentHandVariant = config.gameVariant;

      this.currentHandSeatGenerations = captureHandSeatGenerations(players);
      // Capture the actual controller roster before a card is dealt, including
      // horses and players who will later contribute zero. During a rolling
      // migration, absent provenance stays uncertified under the existing hand
      // protocol. It must never become a new failure at hand completion.
      const fundingLease = this.getEngineLeaseAuthority();
      if (!config.isTournament && fundingLease?.verified) {
        try {
          const originalParticipants = hcPlayers.map((player) => {
            const original = players.find((seat) => seat.user_id === player.user_id);
            const generation = this.currentHandSeatGenerations.get(player.user_id);
            if (!original?.occupancy_id || !generation) {
              throw new Error('Original cash occupancy unavailable');
            }
            return {
              user_id: player.user_id,
              ...generation,
              occupancy_id: original.occupancy_id,
              stack_before: player.stack,
              is_horse: original.is_horse === true,
            };
          });
          this.cashBreachSpan?.enter('deal_manifest');
          const manifestId = await this.takePreparedCashHandManifest(
            handNumber,
            originalParticipants,
            fundingLease.generation
          );
          this.cashBreachSpan?.enter('dealing');
          this.currentHandSeatGenerations = bindCashHandManifest(
            this.currentHandSeatGenerations,
            manifestId,
            originalParticipants
          );
        } catch (error) {
          reportError(error, 'Accounting.original_cash_manifest');
        }
        if (!this.running || !this.isCurrentEngine() || this.discardPreparedHandForPause()) return;
        if (!this.hasCurrentEngineLeaseAuthority()) {
          throw new Error('hand deal refused (lease_proof_expired)');
        }
      }
      // Bind the tournament identity to this hand. Each accepted action reads
      // only the existing cache; later table reassignment cannot change it.
      const observationTournamentId = this.tableInfo?.tournament_id;
      this.handController = new HandController(
        config,
        hcPlayers,
        dealerSeat,
        config.isTournament && observationTournamentId
          ? () => getTournamentBrainContextSnapshot(observationTournamentId)
          : undefined
      );
      const preparedController = this.handController;
      // The upcoming roster can start a read. Only a later FAST with the same
      // actual dealt seats, original hand, lease and rules can use its result.
      if (
        players.some(confirmedHuman) &&
        players.some((p) => p.is_horse === true) &&
        players.every((p) => typeof p.is_horse === 'boolean')
      ) {
        const lease = this.getEngineLeaseAuthority();
        const blinds = preparedController.getBlindSnapshot();
        const domain =
          blinds && publicMemoryDomainFromRules('table', blinds.ante, blinds.bigBlindAnte);
        if (lease?.verified && lease.generation && domain) {
          horseSavedProfilePresence.prime({
            tableId: this.tableId,
            handNumber,
            lease: lease.generation,
            variant: config.gameVariant,
            mode: this.isTournamentTable() ? 'tournament' : 'cash',
            domain,
            roster: players.map((p) => ({
              seat: p.seat_number,
              id: p.user_id,
              human: confirmedHuman(p),
            })),
          });
        }
      }

      this.currentHandCashRakePolicy =
        !config.isTournament && config.asset !== 'diamonds'
          ? preparedController.getRakeConfigSnapshot()
          : undefined;
      // KILL POT: the hand exists, so the deal decision is committed. A
      // cancellation is final; a kill stays pending until this hand SETTLES.
      this.killSchedule.commitDeal(killDecision);
      this.currentHandKillSettings = killSettings;
      this.currentHandKillCancellation =
        killDecision.kind === 'cancel' ? killDecision.cancellation : null;
      // chip-std Lane F (2026-09-02): the stacks this hand was dealt from. The
      // tournament persist gate in postHandTasks holds the settled stacks of
      // these exact players to this exact total.
      // Chip standard 2026-09-04: ALSO what every seat's hand write is measured
      // against. Settlement sends (stack_before, stack) per seat and the
      // database applies the difference to the row, so a credit that landed
      // on the row while the engine's copy was stale (a pending add-on resolved
      // by step 8e after the loop had reloaded seats, a horse funding, a
      // between-hands add-on) is preserved instead of overwritten. Measured
      // 2026-09-04 before this: 64 add-ons / 7,685.70 chips erased in 3 hours.
      this.currentHandDealtStacks = new Map(
        hcPlayers.map((p) => [p.user_id, Number(p.stack) || 0] as [string, number])
      );
      this.releasedBustedSeatsThisHand.clear();

      // ── ADDITIVE observability (#5): hands-dealt counter (always) + hand span (flag-gated) ──
      try {
        EngineMetrics.handsTotal.inc(1, {
          table_id: this.tableId,
          variant: String(this.tableInfo?.game_variant ?? ''),
        });
        EngineMetrics.handsFleetTotal.inc(1, { format: this.tableFormat() });
      } catch {
        /* metrics must never affect gameplay */
      }
      if (this.engineMetricsEnabled) {
        try {
          this.handSpan = startHandSpan(EngineMetrics.engineTracer, {
            tableId: this.tableId,
            handNumber,
            variant: String(this.tableInfo?.game_variant ?? ''),
          });
        } catch {
          this.handSpan = null;
        }
      }

      // ── ADDITIVE event-sourcing shadow (#1): construct recorder + record HandStarted (observe-only) ──
      this.shadowHoleCardsRecorded = false;
      if (this.eventShadowEnabled) {
        try {
          this.shadowRecorder = new ShadowRecorder(`${this.tableId}#${handNumber}`, {
            onDivergence: (report) => {
              if (report.ok) return;
              reportError(
                new Error(
                  `[EVENT_SHADOW ${this.tableId}] hand #${handNumber} divergence: ` +
                    `${report.seatDivergences.length} seat(s); conservation ` +
                    `${report.conservation.ok ? 'ok' : report.conservation.violations.length + ' violation(s)'}`
                ),
                'ServerTableEngine.EVENT_SHADOW_DIVERGENCE'
              );
              try {
                EngineMetrics.metricsRegistry
                  .counter(
                    'poker_event_shadow_divergences_total',
                    'Event-shadow replay divergences'
                  )
                  .inc(1, { table_id: this.tableId });
              } catch {
                /* ignore */
              }
            },
          });
          this.shadowRecorder.recordHandStarted({
            seed: handNumber,
            handNumber,
            buttonSeat: dealerSeat,
            players: hcPlayers.map((p) => ({ seat: p.seat, userId: p.user_id, stack: p.stack })),
            stakes: {
              smallBlind: config.smallBlind,
              bigBlind: config.bigBlind,
              ante: config.ante,
            },
          });
        } catch {
          this.shadowRecorder = null;
        }
      }

      // Bible V8 §4.2: Clear returning-from-sitout after dead blinds are passed to config
      if (this.returningFromSitout.size > 0) {
        this.returningFromSitout.clear();
      }
      if (this.postingBBToEnter.size > 0) {
        // Dan 2026-08-30: the debt is settled, so the seat owes nothing and is
        // in the rotation. Clearing the persisted hold here — at the moment the
        // live big blind has actually been handed to the hand config — is what
        // stops a restart re-billing it, or worse, re-holding a player who has
        // already paid to come in.
        for (const userId of this.postingBBToEnter) {
          this.persistEntryHold(userId, { hold: null, agreed: false });
        }
        this.postingBBToEnter.clear();
      }
      for (const p of players) {
        if (p.entry_hold === 'moved')
          this.persistEntryHold(p.user_id, { hold: null, agreed: false });
      }
      // Retire legacy tournament arrival markers without billing them.
      if (this.mustPostBB.size > 0) {
        for (const p of players) {
          if (this.mustPostBB.has(p.user_id)) {
            this.mustPostBB.delete(p.user_id);
          }
        }
      }

      // Step 4: Record initial chip totals for state verification
      this.stateVerifier.recordInitialChipTotal(this.tableId, hcPlayers);

      // Step 5: Initialize atomic stacks, time banks, and disconnect tracking for each player
      // Bible V8 §6.2: clear the per-street time bank allowance for the new hand.
      // The same reset runs again on every flop/turn/river (see the
      // COMMUNITY_CARDS handler) because the limit is 2 per STREET, not per hand.
      this.timeBankEngine.resetStreetActivations(this.tableId);
      // VIP time banks 2026-08-17: new players get the free session base PLUS
      // their DB-backed extras (VIP monthly remaining + purchased extensions),
      // batch-fetched in one RPC. Before this, EVERY player got the table
      // default (120 uses = 1800s) in memory, VIP or not - the perk was
      // meaningless and the monthly quota never depleted.
      const tbNewPlayers = hcPlayers.filter(
        (p) => !this.timeBankEngine.getPlayerBank(this.tableId, p.user_id)
      );
      const preferenceIds = hcPlayers
        .filter((p) => !this.timeBankEngine.hasAutoActivatePreference(this.tableId, p.user_id))
        .map((p) => p.user_id);
      this.cashBreachSpan?.enter('deal_time_bank_reads');
      const [tbExtras, autoPreferences] = await Promise.all([
        this.takePreparedTimeBankExtras
          ? this.takePreparedTimeBankExtras(tbNewPlayers.map((p) => p.user_id))
          : this.fetchTimeBankExtras(tbNewPlayers.map((p) => p.user_id)),
        this.takePreparedAutoTimeBankPreferences
          ? this.takePreparedAutoTimeBankPreferences(preferenceIds)
          : readAutoTimeBankPreferences(preferenceIds).catch((error) => {
              reportError(error, 'ServerTableEngine.time_bank_preferences_unreadable');
              // Do not spend a paid bank on an unreadable opt-out. The player's
              // next foreground heartbeat supplies the actual choice.
              return new Map(preferenceIds.map((id) => [id, false]));
            }),
      ]);
      this.cashBreachSpan?.enter('dealing');
      /**
       * THE ENGINE MAY HAVE BEEN TORN DOWN DURING THAT AWAIT (2026-09-06).
       *
       * That RPC is an await between `new HandController(...)` above and
       * `this.handController!.onEvent(...)` below, and both `stop()` and
       * `killForRestart()` set `this.handController = null` - a table that broke
       * or closed under the cluster controller, an engine superseded by its
       * replacement, the :55 cut-over. The `!` then dereferenced null:
       *
       *     TypeError: Cannot read properties of null (reading 'onEvent')
       *       at ServerTableEngineDealing.js:2363  (dealHand)
       *
       * four times in three hours on 2026-09-06, every one a table the cluster
       * controller had just broken. Nothing was dealt (start() is inside the
       * promise, after the listener), so the only harm was a stack trace with a
       * misleading name and one wasted attempt on the dealing loop's retry
       * ladder - but a hand that was torn down is not a hand to deal, and a
       * stopped engine must not go on to arm timers and write a snapshot for a
       * controller its successor owns. Leave quietly; the loop sees `running`.
       */
      if (
        this.handController !== preparedController ||
        !this.running ||
        !this.isCurrentEngine() ||
        !this.lifecycleCanMutate()
      ) {
        console.log(
          `[ServerTableEngine:${this.tableId}] hand ${handNumber} not dealt - the engine was ` +
            `stopped while the time banks were being read`
        );
        return;
      }
      if (this.discardPreparedHandForPause()) return;
      for (const [userId, enabled] of autoPreferences) {
        // A live authenticated heartbeat during the read is newer evidence.
        if (!this.timeBankEngine.hasAutoActivatePreference(this.tableId, userId)) {
          this.timeBankEngine.setAutoActivate(this.tableId, userId, enabled);
        }
      }
      for (const p of hcPlayers) {
        this.atomicStackService.initializeStack(this.tableId, p.user_id, p.stack);
        // Only initialize time bank if player is NEW (don't reset existing pool per session)
        if (!this.timeBankEngine.getPlayerBank(this.tableId, p.user_id)) {
          const allowance = tbExtras.get(p.user_id);
          const tbTotal = this.timeBankBaseSeconds + (allowance?.extraSeconds ?? 0);
          // Unmarked legacy seat defaults cannot prove an initialized bank.
          // A current parked snapshot is restored earlier, by adoptSeatRoster,
          // only for its exact occupancy and completed-hand boundary. Missing
          // or unreadable markers retain this approved allowance fallback;
          // never infer VIP consumption from the old default-30 seat column.
          this.timeBankEngine.initializePlayer(this.tableId, p.user_id, {
            remainingSeconds: tbTotal,
            usesRemaining: Math.ceil(tbTotal / 20),
            unlimitedActivations: allowance?.unlimitedActivations === true,
          });
          this.timeBankMeta.set(p.user_id, {
            initialSeconds: tbTotal,
            baseSeconds: this.timeBankBaseSeconds,
            dbConsumedSeconds: 0,
            ...(allowance?.unlimitedActivations === true ? { unlimitedActivations: true } : {}),
          });
        }
        this.disconnectEngine.registerPlayer(
          this.tableId,
          p.user_id,
          this.seatedPlayers.find((seat) => seat.user_id === p.user_id)?.reconnect_membership
        );
      }

      this.applyTournamentLevelTimeBank(hcPlayers.map((p) => p.user_id));
      this.wireOriginalDisconnectAction();

      const attempt = { started: false, cause: null as string | null };
      const preparedPermit = this.f06CurrentPermit;
      const cashDealGapAnchor = this.cashDealGapAnchorMs;
      const breachSpan = this.cashBreachSpan;
      this.cashDealGapAnchorMs = null;
      this.cashBreachSpan = null;
      // Both clocks stop here, at the same instant: the metric on Date.now()
      // (its definition), the breach line on performance.now().
      const breachEnd = breachSpan?.close();
      const startAtMs = Date.now();
      if (cashDealGapAnchor !== null) {
        cashDealGap.record({
          tableId: this.tableId,
          gapMs: startAtMs - cashDealGapAnchor,
          at: startAtMs,
        });
      }
      if (breachSpan && breachEnd && breachEnd.gapMs > CASH_NEXT_HAND_LIMIT_MS) {
        reportCashNextHandBreach({
          tableId: this.tableId,
          handNumber: breachSpan.handNumber,
          nextHandNumber: handNumber,
          outcome: 'dealt',
          // The metric counted exactly this interval (same two stamps) unless
          // it excluded the wait or an earlier attempt went round.
          counted: cashDealGapAnchor !== null,
          reason: breachSpan.retried,
          excluded: breachSpan.excluded,
          gapMs: breachEnd.gapMs,
          at: startAtMs,
          stages: breachEnd.stages,
          prepareSpansMs: breachSpan.subSpansMs(),
          settlement: this.cashBreachSettlement(breachSpan.handNumber),
        });
      }
      try {
        await this.runOriginalController(
          players,
          preparedController,
          handNumber,
          handStartMs,
          attempt
        );
      } finally {
        handStarted = attempt.started;
        // A positively retained original already owns its hand number even
        // before actuation. Stop joins this finally before capturing bank
        // custody; rewinding here would label its banks with the prior hand.
        const permit = this.f06CurrentPermit;
        retainedPreparedOriginal =
          this.retainedPreparedOriginalController === preparedController &&
          !this.hasWeeklyPayoutMutationInFlight() &&
          permit !== null &&
          permit === preparedPermit &&
          permit.recoveryState() === 'attempted' &&
          permit.binding.table_id === this.tableId &&
          permit.binding.hand_number === String(handNumber) &&
          this.handCount === handNumber &&
          preparedController.getLifecyclePhase().handStarted === false;
        unstartedCause ??= attempt.cause;
      }
    } catch (error) {
      unstartedCause ??= 'threw:' + ServerTableEngineDealing.causeOf(error);
      throw error;
    } finally {
      // A SAVED ORIGINAL THIS ATTEMPT NEVER STARTED (hand delay 2026-11-19):
      // its last look refused it, a hold met it before the start, or the
      // engine stopped. Released exactly once, so the table is between hands
      // again and the loop goes round to its pause handling. A release that
      // cannot be proved keeps the existing custody: a running table is
      // fenced (as a hold on a saved original always was); a stopped one
      // leaves its capsule for the successor.
      const metAHold = this.retainedOriginalMetAHold;
      this.retainedOriginalMetAHold = false;
      if (
        !handStarted &&
        retainedPreparedOriginal &&
        (this.dealAbandonedAtRestEnd || metAHold || !this.running)
      ) {
        const saved = this.retainedPreparedOriginalController;
        if (saved && (await this.cancelF06RetainedPreparedHand(saved))) {
          retainedPreparedOriginal = false;
          this.dealAbandonedAtRestEnd = true;
        } else if (this.running) {
          this.killForRestart('retained_original_start_unproven');
        }
      }
      // A reserved number abandoned before start is not a completed boundary.
      // Keep parked banks bound to the last real hand, including every pause
      // that can arrive during asynchronous hand preparation.
      if (!handStarted && !retainedPreparedOriginal) this.handCount = completedHandNumber;
      // A rest this attempt was to finish but never reached (an early return
      // or a throw before the reservation) stays armed for the loop; its
      // blind read is dropped so the next rest reads the level fresh.
      if (this.restFinishesInsideDeal) {
        this.restFinishesInsideDeal = false;
        this.restBlindRead = null;
      }
      // A save-under-the-rest attempt that left before finishing the rest
      // leaves it armed for the loop, which reads the level fresh.
      if (this.restFinishesAfterRetention) {
        this.restFinishesAfterRetention = false;
        this.restBlindRead = null;
      }
      this.restBlindReadConsumed = false;
      this.handPreparedUnderTheRest = false;
      this.seq1RestStopShortMs = 0;
      if (!handStarted) {
        this.preparedTimeBankExtras = null;
        this.preparedAutoTimeBankPreferences = null;
      }
      releaseSeatBoundary();
      try {
        // The exact continuation has finished all preparation awaits and never
        // invoked permit.start. Fence that permit before durably releasing it;
        // a pause checkpoint alone cannot survive a process replacement.
        // A permit reserved under the rest whose last look refused the deal is
        // the same case: a planned stop, not a recovery event.
        if (
          !handStarted &&
          (this.isNextHandPaused() || !this.running || this.dealAbandonedAtRestEnd)
        ) {
          await this.cancelF06PreparedHand();
        } else if (!handStarted) {
          /* THE PAUSE WAS NEVER THE ONLY WAY TO END UNSTARTED (2026-10-15).
             A running, unpaused table that leaves here without a hand used to
             keep its permit `reserved`, and SQL then refused every later
             number for this table until the 180s zombie reaper rebuilt it -
             the tournament stalls of 2026-10-11..15. The same continuation
             releases it now, so a failed attempt costs one attempt. */
          const heldPhase = this.f06PermitPhase();
          try {
            if (await this.resolveUnstartedF06Permit()) {
              this.recordRecoveryEvent(
                'unstarted_hand_permit_released',
                (unstartedCause ?? 'returned_unstarted') + ':permit=' + heldPhase
              );
            }
          } catch (releaseError) {
            // The attempt's own outcome stays the one reported to the loop.
            // The permit is still held, and the next attempt's first step
            // (the top of dealHand) asks again before any new number.
            reportError(
              releaseError,
              'ServerTableEngine.' + this.tableId + '.unstarted_permit_release_failed',
              {
                cause: unstartedCause,
                permit: heldPhase,
              }
            );
          }
        }
      } finally {
        if (this.f06HandPreparation === preparation) this.f06HandPreparation = null;
      }
    }
  }

  /** One controller's existing event, publication and completion owner. */
  protected wireOriginalDisconnectAction(): void {
    this.disconnectEngine.onAutoAction(this.tableId, (disconnectAction) => {
      if (this.pendingOriginalContinuation || !this.handController) return;
      const state = this.handController.getState();
      const dcPlayer = state.players.find((p) => p.user_id === disconnectAction.playerId);
      if (!dcPlayer) return;
      // Stale deadline: the turn has already moved on. Acting here would be a
      // phantom action attributed to a player who is not in the decision.
      if (state.currentPlayerSeat !== dcPlayer.seat) return;

      // This callback is the ONLY resolution path for a disconnected or
      // sitting-out player's turn — handleTurnChange returns early for them
      // WITHOUT arming a clock. performAction returns false on an illegal
      // action (the countdown captures `canCheck` up to 30s earlier, so it goes
      // stale), and the old try/catch never saw that: no action, no clock, no
      // retry. Permanent freeze.
      // WHY THE ENGINE ACTED (2026-12-06): a sat-out seat's beat, or a
      // disconnected seat whose allowance ran out.
      const autoReason = disconnectAction.reason === 'sitting_out' ? 'sat_out' : 'disconnected';
      const { accepted: disconnectApplied } = this.runTimedPerformAction({
        userId: dcPlayer.user_id,
        action: disconnectAction.action,
        run: () =>
          this.handController!.performAction(
            dcPlayer.seat,
            disconnectAction.action as any,
            undefined,
            'forced',
            undefined,
            autoReason
          ),
        onError: (err) => {
          reportError(err, 'ServerTableEngine.' + this.tableId + '.disconnect_autoaction_threw');
        },
      });
      let applied = disconnectApplied;
      if (applied) this.noteServerResolvedTurn(dcPlayer.user_id, autoReason);
      else
        applied = this.forceResolveSeat(dcPlayer.seat, true, 'disconnect_auto_action', autoReason);
      if (applied) {
        this.markProgress();
        console.log(
          `[ServerTableEngine:${this.tableId}] Disconnect auto-${disconnectAction.action} for ${disconnectAction.playerId} (${disconnectAction.reason})`
        );
      } else {
        reportError(
          new Error('Disconnect auto-action rejected at seat ' + dcPlayer.seat),
          'ServerTableEngine.' + this.tableId + '.disconnect_autoaction_rejected'
        );
        this.forceArmTurnTimer(dcPlayer.seat, this.actionClockSeconds());
      }
    });
  }

  protected async resumeOriginalController(): Promise<void> {
    const original = this.pendingOriginalContinuation;
    if (!original) return;
    // A legitimate add-on can commit after initial admission while a pause
    // holds this original. Revalidate that exact tuple through its SQL owner;
    // an arbitrary larger stack is never accepted from the live row alone.
    if (
      original.seats.some((seat) => {
        const admitted = claimedContinuationChair(original, seat.user_id);
        const chair = this.seatedPlayers.find((p) => p.user_id === seat.user_id);
        return (
          admitted &&
          chair &&
          chair.seat_id === seat.seat_id &&
          chair.seat_joined_at === seat.seat_joined_at &&
          Number(chair.stack) !== admitted.authorized_stack
        );
      })
    ) {
      await refreshClaimedContinuationChairs(
        original,
        () =>
          this.pendingOriginalContinuation === original &&
          this.running &&
          this.isCurrentEngine() &&
          this.lifecycleCanMutate()
      );
    }
    const fields = original.batch.engine.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields))
      throw new Error('Original Hand Engine Capture Is Unproven');
    const self = this as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(fields)) {
      if (!key.startsWith('currentHand') || !Object.prototype.hasOwnProperty.call(self, key))
        throw new Error('Original Hand Capture Field Is Invalid');
      self[key] = structuredClone(value);
    }
    this.handCount = Number(original.original.hand_number);
    const controller = HandController.fromRecoveryState(
      original.batch.controller,
      this.tableId,
      this.handCount,
      () => getTournamentBrainContextSnapshot(original.original.tournament_id),
      () =>
        this.pendingOriginalContinuation === null &&
        this.running &&
        this.handController === controller &&
        this.lifecycleCanMutate() &&
        this.isCurrentEngine()
    );
    this.handController = controller;
    this.lastButtonSeat = controller.getState().dealerSeat;
    this.currentHandDealerSeat = this.lastButtonSeat;
    const originalSeats = controller
      .getState()
      .players.map((p) => p.seat)
      .sort((a, b) => a - b);
    this.dealerSeatIndex = Math.max(0, originalSeats.indexOf(this.lastButtonSeat)) + 1;
    this.previousHandOccupants = new Map(
      controller.getState().players.map((p) => [p.seat, p.user_id])
    );
    for (const p of controller.getState().players) this.dealtInUserIds.add(p.user_id);
    const blinds = controller.getBlindSeatsSnapshot();
    if (blinds) {
      this.lastBigBlindSeat = blinds.bigBlind;
      this.lastSmallBlindSeat = blinds.smallBlind ?? this.lastSmallBlindSeat;
    }
    const originalConfig = JSON.parse(original.batch.controller).config;
    if (this.tableInfo)
      this.tableInfo = {
        ...this.tableInfo,
        small_blind: originalConfig.smallBlind,
        big_blind: originalConfig.bigBlind,
        ante: originalConfig.ante,
      };
    const capture = original.batch.engine;
    this.waitingForButton.clear();
    if (Array.isArray(capture.waitingForButton)) {
      for (const entry of capture.waitingForButton) {
        if (Array.isArray(entry) && Number.isInteger(entry[0]) && typeof entry[1] === 'string') {
          this.waitingForButton.set(entry[0], entry[1]);
        }
      }
    }
    await this.restoreContinuationAccounting(capture);
    if (!this.running || !this.isCurrentEngine() || !this.lifecycleCanMutate()) return;
    if (capture.disconnectStates && typeof capture.disconnectStates === 'object')
      this.disconnectEngine.restoreFsmStates(
        this.tableId,
        capture.disconnectStates as Parameters<typeof this.disconnectEngine.restoreFsmStates>[1]
      );
    if (Array.isArray(capture.timeBanks))
      for (const entry of capture.timeBanks) {
        if (entry.bank)
          this.timeBankEngine.restorePlayerForRecovery(
            this.tableId,
            entry.userId,
            entry.bank,
            Number(capture.capturedAt)
          );
      }
    const players = this.seatedPlayers.filter((p) =>
      original.seats.some((s) => s.user_id === p.user_id)
    );
    if (players.length !== original.seats.length)
      throw new Error('Original Hand Roster Is Unproven');
    const statePlayers = controller.getState().players;
    const baselines = statePlayers.map((p) => {
      const seat = original.seats.find((s) => s.user_id === p.user_id)!;
      const chair = players.find((s) => s.user_id === p.user_id)!;
      const admission = claimedContinuationChair(original, p.user_id);
      if (
        !seat ||
        !chair ||
        chair.seat_id !== seat.seat_id ||
        chair.seat_joined_at !== seat.seat_joined_at ||
        Number(chair.stack) !== (admission?.authorized_stack ?? seat.stack_before)
      )
        throw new Error('Original Hand Chair Changed');
      // A funded post-anchor add-on stays outside this original hand. Keep
      // its old controller, prehand total and delta-settlement baseline intact.
      return { ...p, stack: seat.stack_before };
    });
    this.stateVerifier.recordInitialChipTotal(this.tableId, baselines);
    const newBanks = statePlayers.filter(
      (p) => !this.timeBankEngine.getPlayerBank(this.tableId, p.user_id)
    );
    const preferenceIds = statePlayers
      .filter((p) => !this.timeBankEngine.hasAutoActivatePreference(this.tableId, p.user_id))
      .map((p) => p.user_id);
    const [allowances, preferences] = await Promise.all([
      this.fetchTimeBankExtras(newBanks.map((p) => p.user_id)),
      readAutoTimeBankPreferences(preferenceIds).catch((error) => {
        reportError(error, 'ServerTableEngine.original_time_bank_preferences_unreadable');
        return new Map(preferenceIds.map((id) => [id, false]));
      }),
    ]);
    if (
      this.handController !== controller ||
      !this.running ||
      !this.isCurrentEngine() ||
      !this.lifecycleCanMutate()
    )
      return;
    for (const [id, enabled] of preferences)
      if (!this.timeBankEngine.hasAutoActivatePreference(this.tableId, id))
        this.timeBankEngine.setAutoActivate(this.tableId, id, enabled);
    for (const p of baselines) {
      this.atomicStackService.initializeStack(this.tableId, p.user_id, p.stack);
      if (!this.timeBankEngine.getPlayerBank(this.tableId, p.user_id)) {
        const allowance = allowances.get(p.user_id);
        const total = this.timeBankBaseSeconds + (allowance?.extraSeconds ?? 0);
        this.timeBankEngine.initializePlayer(this.tableId, p.user_id, {
          remainingSeconds: total,
          usesRemaining: Math.ceil(total / 20),
          unlimitedActivations: allowance?.unlimitedActivations === true,
        });
        this.timeBankMeta.set(p.user_id, {
          initialSeconds: total,
          baseSeconds: this.timeBankBaseSeconds,
          dbConsumedSeconds: 0,
          ...(allowance?.unlimitedActivations === true ? { unlimitedActivations: true } : {}),
        });
      }
      this.disconnectEngine.registerPlayer(
        this.tableId,
        p.user_id,
        players.find((s) => s.user_id === p.user_id)?.reconnect_membership
      );
    }
    this.applyTournamentLevelTimeBank(baselines.map((p) => p.user_id));
    this.wireOriginalDisconnectAction();
    await this.runOriginalController(
      players,
      controller,
      this.handCount,
      this.currentHandStartedAt || Date.now(),
      { started: true, cause: null }
    );
  }

  protected async runOriginalController(
    players: SeatedPlayer[],
    preparedController: HandController,
    handNumber: number,
    handStartMs: number,
    attempt: { started: boolean; cause: string | null }
  ): Promise<void> {
    const recovered = this.pendingOriginalContinuation;
    const resumesStartedOriginal =
      recovered !== null && JSON.parse(recovered.batch.controller).handStarted === true;
    const original = recovered?.original ?? this.f06CurrentPermit?.binding;
    const seats =
      recovered?.seats ??
      (original
        ? players
            .filter((p) =>
              preparedController.getState().players.some((h) => h.user_id === p.user_id)
            )
            .map((p) => {
              const generation = this.currentHandSeatGenerations.get(p.user_id);
              const stack = this.currentHandDealtStacks.get(p.user_id);
              if (!generation || stack === undefined)
                throw new Error('Original Hand Seat Is Unproven');
              return { user_id: p.user_id, ...generation, stack_before: stack };
            })
        : []);
    // A prepared controller's exact deck is durable BEFORE synchronous start.
    // The original permit must never be converted to never_started after this.
    if (original && !recovered) {
      try {
        this.f06CurrentPermit?.assertPreparedStartAllowed();
      } catch (error) {
        attempt.cause = 'start_failed:' + ServerTableEngineDealing.causeOf(error);
        return;
      }
      // From this point a database write may have retained the original even
      // without an acknowledgement. No local no-start proof may cancel it.
      this.f06CurrentPermit?.attemptOriginalRetention();
      const preparedBatch = {
        version: 1 as const,
        sequence: 0,
        controller: preparedController.serializeRecoveryState(),
        events: [],
        engine: this.captureContinuationEngine(),
      };
      try {
        await this.retainOriginalBatch(
          original,
          seats,
          preparedBatch,
          typeof preparedController?.capturePublicContinuationMetadata === 'function'
            ? preparedController.capturePublicContinuationMetadata()
            : undefined
        );
      } catch (error) {
        // A SEQUENCE-ZERO SAVE NOBODY ANSWERED FENCES THE TABLE NOW (2026-12-02).
        //
        // Incidents 153d749a / 816b36a9 / 84a55549 / 77e30480, 22:40 UTC: a
        // 38 s lock on smarter_private.hand_submission_dispositions cost
        // every table its fn_f06_retain_hand_continuation reply. Tables that
        // lost a mid-hand batch were fenced by HandContinuationLane and
        // rebuilt by a successor within two minutes. Six tables lost the
        // sequence-zero save of a hand that had not started instead: that
        // throw surfaced here as an ordinary deal error, and the engine kept
        // running with a permit already `attempted`, a controller it may not
        // start and a save it can neither prove nor cancel. A requested
        // successor drain then parked those tables, where the no-seat
        // watchdog (which would have fenced them a minute later) stands
        // down, and the drain waited for a hand boundary they could never
        // reach: 511, 35 and 26 players dealt nothing for twenty minutes
        // until the dark-event sweep rebuilt the three managers.
        //
        // The save's outcome is unknown to this generation and only a
        // successor generation can decide it, exactly as for a mid-hand
        // batch. So it takes the same door, at the moment of the refusal.
        const refusal = handContinuationWriteRefusal(error);
        if (
          refusal &&
          this.handController === preparedController &&
          this.running &&
          this.isCurrentEngine()
        ) {
          attempt.cause = 'prepared_original_retention_unproven';
          reportError(error, `ServerTableEngine.${this.tableId}.hand_continuation_unproven`);
          this.killForRestart(
            'hand_continuation_unproven',
            true,
            undefined,
            `hand_continuation_unproven:${refusal}`
          );
          return;
        }
        throw error;
      }
      if (
        this.handController !== preparedController ||
        !this.running ||
        !this.isCurrentEngine() ||
        !this.lifecycleCanMutate()
      )
        return;
      this.markRetainedPreparedOriginal(preparedController, original, preparedBatch);
    }
    // THE REST ENDS HERE when the hand was prepared and saved under it (hand
    // delay 2026-11-19): the seq-0 save above rode the rest. For a fresh
    // original we stop SEQ1_RETAIN_LEAD_MS short so seq-1 also rides the end
    // of the rest while HandContinuationLane holds HAND_START, published state
    // and flushSnapshot until awaitNextHandRest() completes on the rest edge.
    // The loop's last look runs again on the far side; a refusal releases the
    // saved, never-started original exactly once.
    // dealHand's finally releases it (it holds the attempt's proof of
    // non-start); nothing here waits on the release.
    let finishRestBeforeFirstDispatch = false;
    if (this.restFinishesAfterRetention) {
      this.restFinishesAfterRetention = false;
      const stopShort = Boolean(original) && !recovered && this.nextHandNotBeforeMs !== null;
      this.seq1RestStopShortMs = stopShort ? ServerTableEngineDealing.SEQ1_RETAIN_LEAD_MS : 0;
      await this.awaitNextHandRest();
      finishRestBeforeFirstDispatch = stopShort && this.nextHandNotBeforeMs !== null;
      if (
        this.handController !== preparedController ||
        !this.running ||
        !this.isCurrentEngine() ||
        !this.lifecycleCanMutate()
      )
        return;
      if (!this.handRestStillAllowsTheDeal()) {
        this.dealAbandonedAtRestEnd = true;
        attempt.cause = 'last_look_after_retained_rest';
        return;
      }
    }
    if (!finishRestBeforeFirstDispatch) {
      this.handPreparedUnderTheRest = false;
    }
    if (original) {
      if (recovered) {
        if (JSON.parse(recovered.batch.controller).handStarted === false)
          this.markRetainedPreparedOriginal(preparedController, original, recovered.batch);
        else this.weeklyPayoutStartedController = preparedController;
      }
      if (this.weeklyHandPause.held())
        for (const owner of this.weeklyPayoutPauseOwners)
          preparedController.pauseForWeeklyPayout(owner);
      if (!(await this.weeklyHandPause.checkpoint())) return;
    }
    // Wait for hand to complete
    // Existing seatBoundary owns preparation and synchronous start. This
    // phase/authority check does not acquire a second mutex.
    const publicationStart = await this.acquireFinancialControllerStart();
    try {
      if (original) {
        // A hold may arrive between a resolved async checkpoint and this
        // caller's continuation. Rejoin that same cooperative owner, then
        // check synchronously: no await may separate held=false from start.
        for (;;) {
          if (!(await this.weeklyHandPause.checkpoint())) return;
          if (this.weeklyHandPause.held()) continue;
          if (
            !resumesStartedOriginal &&
            (this.isHandForHandReleaseBlocked() || this.handForHandPaused) &&
            // An unclaimed move can never claim this table while the retained
            // original occupies it (it needs a between-hands boundary), so
            // parking here for it alone is a deadlock. Play the original; the
            // move claims at the boundary the hand produces.
            //
            // "Alone" includes hand-for-hand (2026-11-06). The predicate below
            // ignores a plain hand-for-hand pause (pauseAfterHand() without
            // beforeNextHand), so an unclaimed move used to let this original
            // start while the other tables waited for the round: a hand dealt
            // outside hand-for-hand. Such a table waits for the round's
            // release instead; resumeDealing() lifts it, because an unclaimed
            // move on a retained original never blocks that release
            // (tournamentMoveHoldsRelease), and the original then plays inside
            // the round.
            (this.handForHandPaused || !this.isNextHandPausedOnlyByUnclaimedTournamentMove())
          ) {
            // Keep the retained prepared controller at the same existing
            // physical owner gate. Polled floor/admin/Cluster locks are not
            // routed here: this gate does not own their read/wait protocol.
            // A break's last word on banks and presence is written at this
            // park as at the dealing loop's (2026-11-05). Not awaited: this
            // loop waits only on cooperative owners, the write serializes on
            // presenceSave, and readiness reads its own completion
            // (parkedBankSaveComplete / presenceSavePending).
            if (this.maintenancePaused)
              this.detachTableWork(
                'persistPresenceForRestart',
                this.persistPresenceForRestart('parked')
              );
            await this.awaitPauseGate();
            if (!this.running || !this.isCurrentEngine() || !this.lifecycleCanMutate()) return;
            continue;
          }
          break;
        }
      }
      if (
        this.handController !== preparedController ||
        !this.running ||
        !this.isCurrentEngine() ||
        !this.lifecycleCanMutate()
      ) {
        return;
      }
      // An already-started retained hand is the hand the next-hand owners
      // are waiting to finish. It must not acknowledge their boundary or
      // consume the hand-for-hand release before its own settlement. The
      // actual global freeze remains an independent hard refusal.
      if (resumesStartedOriginal && isMaintenanceFrozen()) {
        this.killForRestart('retained_original_start_unproven');
        return;
      }
      if (!original && this.discardPreparedHandForPause()) return;
      if (
        original &&
        preparedController.getLifecyclePhase().handStarted === false &&
        this.isNextHandPaused() &&
        !this.isNextHandPausedOnlyByUnclaimedTournamentMove()
      ) {
        // Polled holds keep their existing read/wait owner. A prepared
        // retained original cannot bypass them. The one this process saved
        // and never started is released exactly once (hand delay,
        // 2026-11-19); a claimed one, or a release that cannot be proved,
        // is fenced for canonical custody as before.
        attempt.cause = 'retained_original_met_a_hold';
        if (!recovered) {
          // Released by dealHand's finally; fenced there if it cannot be.
          this.retainedOriginalMetAHold = true;
          return;
        }
        this.killForRestart('retained_original_start_unproven');
        return;
      }
      return new Promise<void>((resolve) => {
        const controllerForHand = preparedController;
        let persistenceGeneration: number | undefined;
        // FIX 178: Bible V8 §6.1 — Hand safety timeout must accommodate full multi-player hands.
        // A 9-player hand with 15s action timers × 4 betting rounds = 540s worst case.
        // With time banks + insurance/RIT pauses, 10 minutes is a safe ceiling.
        // The old 60s timeout was killing hands prematurely mid-action.
        const HAND_SAFETY_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
        // Declared with `let` so the timeout callback can call it (see AUDIT FIX).
        let unsub: () => void = () => {};
        let handWaitReleased = false;
        const releaseHandWait = (reason: string, preserveController = false): void => {
          if (handWaitReleased) return;
          handWaitReleased = true;
          try {
            this.clearHandTimeout(handTimeout);
            if (this.handSafetyTimer === handTimeout) this.handSafetyTimer = null;
            unsub();
          } catch (error) {
            reportError(error, 'ServerTableEngine.' + this.tableId + '.hand_wait_release_failed', {
              reason,
              handNumber,
            });
          } finally {
            if (this.activeHandWaitRelease?.controller === controllerForHand) {
              this.activeHandWaitRelease = null;
            }
            if (!preserveController && this.handController === controllerForHand)
              this.handController = null;
            this.runoutRevealActive = false;
            resolve();
          }
        };
        const handTimeout = this.setHandTimeout(() => {
          // CROSS-INSTANCE GUARD (2026-08-22): if this engine has been stopped
          // or superseded while the void timer was armed, the shared timers now
          // belong to the replacement engine — clearing them here would wipe the
          // LIVE table's turn clock ten minutes after the handover. Detach and
          // get out without touching anything shared.
          if (!this.running || !this.isCurrentEngine()) {
            // (review fix) Even when superseded we must still drop OUR OWN
            // hand state: resolving with handController set would let
            // dealingLoop deal the next hand from a superseded instance — two
            // engines dealing one table. Local teardown only; never the shared
            // timers (they belong to the successor).
            releaseHandWait('engine_stopped_or_superseded');
            return;
          }
          console.warn(
            `[ServerTableEngine:${this.tableId}] Hand ${handNumber} timed out after 10 minutes`
          );
          if (this.handContinuation) {
            // Retained unfinished hands remain the original hand. A deadline
            // fences this owner; it cannot authorize a replacement deal.
            this.killForRestart('retained_hand_safety_timeout');
            return;
          }
          // AUDIT FIX 2026-07-19: previously the timeout nulled the controller but
          // left the HAND_COMPLETE listener attached and action timers running. A
          // late completion (e.g. a pending horse think-timer) could then fire the
          // HAND_COMPLETE branch and null the NEXT live hand's controller. Detach
          // the listener and cancel this table's action timers on timeout.
          this.preciseTimer.clearTable(this.tableId);
          this.actionValidator.clearTable(this.tableId);
          /**
           * THE BOMB OVERLAY MUST BE DISMISSED ON THIS PATH TOO (2026-08-29).
           *
           * BOMB_POT_COMPLETED is what tells the client's BombPotOverlay the
           * hand is over. HandController emits it after every HAND_COMPLETE —
           * the normal settlement, the skip-distribution path, the no-winner
           * path and the catch block, four places, all covered. This is the
           * fifth exit and it is the only one that does not go through
           * HandController at all: the safety timer tears the hand down from
           * outside, so nothing ever emits it.
           *
           * A voided bomb hand therefore left the overlay on screen with no
           * dismissal signal, on top of a table that had just started dealing
           * the next hand. Ten minutes is rare, but "rare" is exactly when a
           * player is already looking at a table that has misbehaved.
           *
           * Emitted through handleHandEvent so it takes the same route to the
           * hub as the four that already work.
           */
          if (this.currentHandBombPot) {
            void this.handleHandEvent(
              { type: 'BOMB_POT_COMPLETED', handNumber } as HandEvent,
              players
            ).catch((err) =>
              reportError(err, 'ServerTableEngine.' + this.tableId + '.bomb_completed_on_void')
            );
          }
          releaseHandWait('hand_safety_timeout');
        }, HAND_SAFETY_TIMEOUT_MS);
        // Track on the instance so stop()/killForRestart() can clear it.
        this.handSafetyTimer = handTimeout;

        const dispatchOriginalEvent = async (
          event: ContinuationEvent,
          identity?: ContinuationEventIdentity
        ): Promise<void> => {
          // Flush any coalesced CARDS_DEALT hole-card batch as soon as the
          // contiguous deal events (CARDS_DEALT / HOLE_CARDS_DEALT) finish
          // (before TURN_CHANGE / ALL_IN_RUNOUT / HAND_COMPLETE) so the single
          // batched insert_hole_cards RPC starts immediately without waiting
          // behind later events in the batch (incident 5dce66d5).
          if (event.type !== 'CARDS_DEALT' && (event.type as string) !== 'HOLE_CARDS_DEALT')
            this.flushScopedHoleCardBatches();
          if (event.type === 'CONTINUATION_TIME_BANK') {
            this.dispatchContinuationTimeBank(
              event.event,
              original && identity
                ? continuationEventId(original, identity.sequence, identity.index)
                : undefined
            );
            return;
          }
          // 2026-08-15: handleHandEvent is async and its promise was discarded,
          // so ANY rejection inside it (broadcast, hub publish, settlement DB
          // write) vanished into index.ts's unhandled-rejection swallow while the
          // hand silently stopped advancing. Catch it here so at minimum it is
          // reported and the watchdog can see the table stop making progress.
          if (event.type === 'HAND_COMPLETE' && original && identity) {
            await this.consumeRetainedCompletionTimeBanks((userId) =>
              continuationEventId(
                original,
                identity.sequence,
                identity.index,
                `hand_complete:time_bank_stop:${userId}`
              )
            );
            if (
              !this.running ||
              !this.isCurrentEngine() ||
              !this.lifecycleCanMutate() ||
              this.handController !== controllerForHand
            )
              throw new Error('Hand Continuation Is Fenced');
          }
          const dispatch = () =>
            this.handleHandEvent(event, players, persistenceGeneration, false, !!original);
          const handled =
            event.type === 'HAND_COMPLETE'
              ? this.dispatchFinancialHandComplete(dispatch)
              : dispatch();
          if (['CARDS_DEALT', 'PINEAPPLE_DISCARDED', 'HAND_COMPLETE'].includes(event.type))
            this.trackWeeklyPayoutOriginalWork(handled);
          // WINNERS sleeps showdownSettleMs (1400ms) after synchronously capturing
          // all winner/pot fields, specifically designed to overlap with HAND_COMPLETE
          // and handCompletionHoldMs (which already budgets SHOWDOWN_READ_BASE_MS = 1400ms).
          // Awaiting WINNERS here serialized that 1400ms BEFORE HAND_COMPLETE and
          // BEFORE post_hand_hold on every retained hand, doubling the showdown wait.
          // Likewise, CARDS_DEALT emits each seat's private `hole_cards` WS frame
          // synchronously and queues `persistHoleCardsWithRetry` into a microtask batch
          // (`scheduleHoleCardBatchFlush`) that is already tracked by
          // `trackWeeklyPayoutOriginalWork(handled)`. Awaiting `handled` on each seat's
          // CARDS_DEALT broke the microtask batch into N sequential DB round-trips and
          // delayed seats 2..N hole cards and TURN_CHANGE by 1-2s after the deal animation.
          if (original && event.type !== 'WINNERS' && event.type !== 'CARDS_DEALT') await handled;
          else
            void handled.catch((error) =>
              reportError(error, `ServerTableEngine.${this.tableId}.handleHandEvent_rejected`)
            );

          if (event.type === 'HAND_COMPLETE') {
            // GUARD (2026-08-22): everything between here and resolve() used to
            // run unprotected inside HandController.emit's listener loop. A
            // throw from recordHandTiming or clearTurnTimer escaped back into
            // completeHand AFTER the void timer was cleared — the dealHand
            // promise then hung forever and the table stopped dealing. Nothing
            // in this block may prevent resolve() from running.
            try {
              // FIX 149: Wire telemetry — record hand timing
              const handElapsedMs = Date.now() - handStartMs;
              this.engineTelemetry.recordHandTiming(this.tableId, 0, 0, handElapsedMs);

              // Clear the action clock here. Tournament hand-complete callbacks
              // intentionally do NOT fire here: handleHandEvent has only queued
              // postHandTasks at this point, so table_seats still carries the
              // pre-hand stacks and the knockout hand is not queryable yet.
              // ServerTableEngineSettlement fires it after both writes succeed.
              this.clearTurnTimer();
            } catch (e) {
              reportError(e, 'ServerTableEngine.' + this.tableId + '.hand_complete_listener_threw');
            }

            releaseHandWait('hand_complete');
          }
        };
        unsub = controllerForHand.onEvent((event: HandEvent) => {
          event = this.captureStreetIntegrityEvent(event, controllerForHand);
          if (this.handContinuation) this.handContinuation.enqueue(event);
          else
            void dispatchOriginalEvent(event).catch((error) =>
              reportError(error, `ServerTableEngine.${this.tableId}.handleHandEvent_rejected`)
            );
        });
        this.activeHandWaitRelease = {
          controller: controllerForHand,
          release: releaseHandWait,
        };

        const openHandContinuation = () => {
          if (!original || this.handContinuation) return;
          this.handContinuation = new HandContinuationLane(
            recovered?.batch.sequence ?? 0,
            () => controllerForHand.serializeRecoveryState(),
            () => this.captureContinuationEngine(),
            (batch, controllerMeta) =>
              this.retainOriginalBatch(original, seats, batch, controllerMeta),
            dispatchOriginalEvent,
            () =>
              this.running &&
              this.isCurrentEngine() &&
              this.lifecycleCanMutate() &&
              this.pendingOriginalContinuation === null,
            (error) => {
              const phase = this.handContinuation?.isReplayingOriginal()
                ? 'original_replay_failed'
                : 'hand_continuation_unproven';
              reportError(error, `ServerTableEngine.${this.tableId}.${phase}`);
              const refusal = handContinuationWriteRefusal(error);
              if (refusal) this.killForRestart(phase, true, undefined, `${phase}:${refusal}`);
              else this.killForRestart(phase);
            },
            recovered
              ? () =>
                  this.runOwnedReadContinuation(async () => {
                    const originalDecisionCount = controllerForHand.getState().actionHistory.length;
                    await this.withHoleCardBatchScope(async () => {
                      for (const [index, event] of recovered.batch.events.entries())
                        await dispatchOriginalEvent(event, {
                          sequence: recovered.batch.sequence,
                          index,
                        });
                    });
                    if (
                      controllerForHand.getState().actionHistory.length === originalDecisionCount &&
                      !this.ownsContinuationTimeBankClock() &&
                      !recovered.batch.events.some((event) =>
                        [
                          'TURN_CHANGE',
                          'ALL_IN_RUNOUT',
                          'PINEAPPLE_DISCARD_REQUIRED',
                          'HAND_COMPLETE',
                        ].includes(event.type)
                      )
                    )
                      controllerForHand.resumeRecoveredHand();
                  })
              : undefined,
            async () => {
              await this.activateRetainedTurn();
              await this.publishRetainedInputReadiness();
            },
            finishRestBeforeFirstDispatch
              ? async () => {
                  await this.awaitNextHandRest();
                  this.handPreparedUnderTheRest = false;
                  this.snapshotDirty = true;
                  this.detachTableWork('flushSnapshot', this.flushSnapshot());
                }
              : undefined,
            {
              ...(typeof this.captureContinuationAccounting === 'function' &&
              !Object.prototype.hasOwnProperty.call(this, 'captureContinuationEngine')
                ? {
                    captureAccounting: () => this.captureContinuationAccounting(),
                    engineCaptureDetached: true,
                  }
                : {}),
              ...(typeof controllerForHand.capturePublicContinuationMetadata === 'function'
                ? {
                    captureControllerMetadata: () =>
                      controllerForHand.capturePublicContinuationMetadata(),
                  }
                : {}),
              wrapBatchDispatch: (run) => this.withHoleCardBatchScope(run),
            }
          );
        };
        // Start the hand!
        try {
          // ANIMATION AUDIT 2026-08-19: defensive — a fresh hand must never
          // inherit a stale all-in reveal flag from an abnormal exit.
          this.runoutRevealActive = false;
          if (!original && this.discardPreparedHandForPause()) {
            releaseHandWait('terminal_closeout_before_start');
            return;
          }
          const startExactController = () => {
            persistenceGeneration = this.beginTerminalBoundaryPersistence();
            attempt.started = true;
            this.weeklyPayoutStartedController = controllerForHand;
            this.retainedPreparedOriginalController = null;
            openHandContinuation();
            controllerForHand.start();
          };
          const startWithPermit = () => {
            if (this.f06CurrentPermit) this.f06CurrentPermit.start(startExactController);
            else startExactController();
          };
          if (recovered) {
            const resumeExactOriginal = () => {
              persistenceGeneration = this.beginTerminalBoundaryPersistence();
              attempt.started = true;
              this.weeklyPayoutStartedController = controllerForHand;
              this.retainedPreparedOriginalController = null;
              this.pendingOriginalContinuation = null;
              openHandContinuation();
              // Replay the one retained pending event batch through the original
              // consumers. It contains no invented action or replacement deal.
              const lane = this.handContinuation!;
              this.detachTableWork(
                'runOwnedReadContinuation',
                this.runOwnedReadContinuation(async () => {
                  try {
                    await lane.join();
                    if (
                      this.handController === controllerForHand &&
                      this.running &&
                      this.isCurrentEngine() &&
                      this.lifecycleCanMutate()
                    )
                      await this.broadcastCurrentState();
                  } catch (error) {
                    if (this.running && this.isCurrentEngine())
                      reportError(
                        error,
                        `ServerTableEngine.${this.tableId}.original_ready_publication_failed`
                      );
                  }
                })
              );
            };
            if (publicationStart) publicationStart.start(resumeExactOriginal);
            else resumeExactOriginal();
          } else if (publicationStart) publicationStart.start(startWithPermit);
          else startWithPermit();

          // FIX 137: Bible V8 §7.17 — Snapshot initial hand state for crash recovery.
          // C15: deliberately NOT coalesced. The hand-start snapshot is the anchor
          // every later delta is read against, so it is worth one guaranteed write.
          if (!finishRestBeforeFirstDispatch) {
            this.snapshotDirty = true;
            this.detachTableWork('flushSnapshot', this.flushSnapshot());
          }
        } catch (err) {
          if (persistenceGeneration !== undefined) {
            this.finishTerminalBoundaryPersistence(persistenceGeneration, false);
          }
          reportError(err, `ServerTableEngine.${this.tableId}.failed_to_start_hand`);
          attempt.cause = 'start_failed:' + ServerTableEngineDealing.causeOf(err);
          if (original) {
            // A retained original is not a local no-start cancellation. If
            // another authority refuses actuation, fence this owner and leave
            // its exact private capsule for canonical successor admission.
            this.killForRestart('retained_original_start_unproven');
            return;
          }
          releaseHandWait('hand_start_failed');
        }
      });
    } finally {
      publicationStart?.release();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // EVENT HANDLING
  // ═══════════════════════════════════════════════════════════════════════════════

  /**
   * FIX 2 (2026-07-24): reliably persist a player's hole cards to the
   * RLS-protected `table_hole_cards` table (the secure per-player delivery
   * channel). The old path was fire-and-forget with only a console.warn, so a
   * transient RPC failure left the player with no cards while the
   * server-authoritative turn timer ticked toward an auto-fold. This awaits the
   * insert and retries up to 3× with backoff; on final failure it emits a
   * `hole_cards_unavailable` event so the client can force a re-fetch.
   */
  /**
   * PHASE 4 2026-09-01 - write one player's discarded card where only that
   * player can read it.
   *
   * Modelled on persistHoleCardsWithRetry below, including its hand-number
   * capture: `this.handCount` is reallocated when the next hand deals, and
   * this awaits, so re-reading it per attempt could stamp THIS hand's discard
   * with the NEXT hand's number.
   *
   * Deliberately NOT retried and NOT escalated the way hole cards are. A
   * missing hole card blinds a player in a live hand and has its own
   * `hole_cards_unavailable` recovery path; a missing discard row costs one
   * line of a REPLAY, after the hand is over. Retrying it three times with
   * backoff inside the hand's own event loop would spend live-hand latency on
   * a history record. One attempt, and a report if it fails.
   */
  protected async persistDiscardedCard(userId: string, seat: number, card: unknown): Promise<void> {
    const handNumberAtDiscard = this.handCount;
    const tableId = this.tableId;
    await bindToProcessRoot(async () => {
      try {
        const { error } = await supabase.from('hand_discards').upsert(
          {
            table_id: tableId,
            hand_number: handNumberAtDiscard,
            user_id: userId,
            seat_number: seat,
            discarded_card: card,
          },
          { onConflict: 'table_id,hand_number,user_id' }
        );
        if (error) {
          reportError(
            new Error(`hand_discards upsert failed: ${error.message}`),
            `ServerTableEngine.${tableId}.hand_discards_failed`,
            { userId, seat, handNumber: handNumberAtDiscard }
          );
        }
      } catch (err) {
        reportError(err, `ServerTableEngine.${tableId}.hand_discards_threw`, {
          userId,
          seat,
          handNumber: handNumberAtDiscard,
        });
      }
    })();
  }

  private holeCardWriteBatches?: Map<
    string,
    {
      rows: Array<{ userId: string; seat: number; json: string }>;
      promise: Promise<void>;
    }
  >;
  private holeCardBatchScopeDepth = 0;
  private scopedHoleCardFlushes?: Array<() => void>;

  /**
   * Hold microtask hole-card batch flushes across an async continuation batch
   * dispatch so `await this.dispatch(...)` between per-seat `CARDS_DEALT`
   * events coalesces all seats of a deal into one `insert_hole_cards` RPC
   * instead of N single-seat RPCs (incident 5dce66d5).
   */
  protected async withHoleCardBatchScope<T>(run: () => Promise<T>): Promise<T> {
    this.holeCardBatchScopeDepth = (this.holeCardBatchScopeDepth ?? 0) + 1;
    try {
      return await run();
    } finally {
      this.holeCardBatchScopeDepth = Math.max(0, (this.holeCardBatchScopeDepth ?? 0) - 1);
      if (this.holeCardBatchScopeDepth === 0) {
        this.flushScopedHoleCardBatches();
      }
    }
  }

  /** Trigger any scoped hole-card batches queued during continuation dispatch. */
  protected flushScopedHoleCardBatches(): void {
    const flushes = this.scopedHoleCardFlushes;
    if (!flushes || flushes.length === 0) return;
    this.scopedHoleCardFlushes = [];
    for (const flush of flushes) flush();
  }

  protected async persistHoleCardsWithRetry(
    userId: string,
    seat: number,
    cards: unknown
  ): Promise<void> {
    if (!this.lifecycleCanMutate()) return;
    // Freeze the payload now: a later draw may replace or mutate these cards.
    const row = {
      userId,
      seat,
      json: JSON.stringify({ user_id: userId, seat_number: seat, cards }),
    };
    const handNumberAtDeal = this.handCount;
    // Enqueue through the original private transport; dealing never awaits its session read.
    this.hub?.sendToUser(this.tableId, userId, {
      kind: 'hole_cards',
      row: {
        table_id: this.tableId,
        user_id: userId,
        seat_number: seat,
        hand_number: handNumberAtDeal,
        cards,
      },
    });

    // HandController emits the whole deal synchronously (cash), while
    // HandContinuationLane dispatches batch.events with `await this.dispatch(...)`
    // (tournaments). When inside `withHoleCardBatchScope`, hold the flush behind
    // a deferred gate Promise (which preserves this caller's AsyncLocalStorage
    // tournament authority) until the contiguous CARDS_DEALT events finish;
    // outside a scope (cash deals, reconnect rePush, Pineapple draws), flush on
    // the next microtask as before.
    const authority = currentTournamentDataAuthority();
    const key = JSON.stringify([
      handNumberAtDeal,
      authority?.tournamentId,
      authority?.leaseGeneration,
    ]);
    const batches = (this.holeCardWriteBatches ??= new Map());
    const pending = batches.get(key);
    if (pending) {
      pending.rows.push(row);
      return pending.promise;
    }
    if ((this.holeCardBatchScopeDepth ?? 0) > 0) {
      let releaseFlush!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseFlush = resolve;
      });
      let flushed = false;
      const batch = {
        rows: [row],
        promise: gate.then(async () => {
          // Retire the queue BEFORE awaiting HTTP. A later reconnect/draw must
          // get its own write, even while this batch is still in flight.
          if (batches.get(key) === batch) batches.delete(key);
          await this.persistHoleCardBatchWithRetry(handNumberAtDeal, batch.rows);
        }),
      };
      batches.set(key, batch);
      (this.scopedHoleCardFlushes ??= []).push(() => {
        if (flushed) return;
        flushed = true;
        if (batches.get(key) === batch) batches.delete(key);
        releaseFlush();
      });
      return batch.promise;
    }
    const batch = {
      rows: [row],
      promise: Promise.resolve().then(async () => {
        // Retire the queue BEFORE awaiting HTTP. A later reconnect/draw must
        // get its own write, even while this batch is still in flight.
        if (batches.get(key) === batch) batches.delete(key);
        await this.persistHoleCardBatchWithRetry(handNumberAtDeal, batch.rows);
      }),
    };
    batches.set(key, batch);
    return batch.promise;
  }

  private async persistHoleCardBatchWithRetry(
    handNumberAtDeal: number,
    rows: ReadonlyArray<{ userId: string; seat: number; json: string }>
  ): Promise<void> {
    const payload = '[' + rows.map((row) => row.json).join(',') + ']';
    const isCurrent = () => this.handCount === handNumberAtDeal && this.lifecycleCanMutate();
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!isCurrent()) return;
      try {
        const { error } = await supabase.rpc('insert_hole_cards', {
          p_table_id: this.tableId,
          p_hand_number: handNumberAtDeal,
          p_cards: payload,
        });
        if (!error) return;
        console.warn(
          `[ServerTableEngine:${this.tableId}] insert_hole_cards attempt ${attempt}/3 failed for ${rows.length} seats:`,
          error.message
        );
      } catch (err) {
        console.warn(
          `[ServerTableEngine:${this.tableId}] insert_hole_cards attempt ${attempt}/3 threw for ${rows.length} seats:`,
          err
        );
      }
      if (attempt < 3) {
        // Jittered (horseEntryRefusalBackoff.ts): every table of an event is
        // refused together when its lane is held, and must not return together.
        await new Promise((r) => setTimeout(r, jitteredBackoffMs(attempt, 200, 800)));
      }
    }
    if (!isCurrent()) return;
    reportError(
      new Error('insert_hole_cards failed after 3 attempts'),
      `ServerTableEngine.${this.tableId}.insert_hole_cards_failed`,
      { seats: rows.map((row) => row.seat), handNumber: handNumberAtDeal }
    );
    // The recovery event carries identities only, never another player's cards.
    for (const row of rows) {
      this.hub?.emitEvent(this.tableId, {
        type: 'hole_cards_unavailable',
        table_id: this.tableId,
        hand_number: handNumberAtDeal,
        user_id: row.userId,
        seat: row.seat,
        timestamp: Date.now(),
      });
    }
  }

  /**
   * FIX 2 (2026-07-24): re-deliver a player's hole cards for the current hand
   * on reconnect / RESYNC. Re-inserting (ON CONFLICT DO UPDATE) fires the
   * client's table_hole_cards Realtime subscription so it re-fetches the hero's
   * cards. No-op when there is no live hand or no cached cards for the player.
   */
  public async rePushHoleCards(userId: string): Promise<void> {
    if (!this.handController) return;
    const entry = this.currentHandHoleCards.get(userId);
    if (!entry) return;
    await this.persistHoleCardsWithRetry(userId, entry.seat, entry.cards);
  }

  /**
   * DEAD-TABLE RECOVERY (2026-08-15): rebuy-or-remove any SEATED horse whose
   * stack is 0 on a cash table. Mirrors Settlement step 5 ("Auto-rebuy busted
   * horses"), which only fires when a hand completes — this variant runs from
   * the dealing loop every iteration so tables that hydrated with busted
   * horses after a mid-hand restart come back to life instead of sleeping
   * forever, and zombie 0-stack seats on still-active tables get swept too.
   * Per-horse attempts are throttled to one per 30s so a drained club
   * treasury cannot turn the 3s idle loop into an RPC hammer.
   */
  private bustRecoveryLastAttempt: Map<string, number> = new Map();

  /**
   * Could ANY of these busted cash players cover this table's minimum buy-in?
   *
   * Decides whether the felt is worth holding for five seconds. See the call
   * site in the dealing loop for Dan's wording.
   *
   * HORSES ARE PLAYERS (CLAUDE.md 10.5), and this is one of the two places
   * where the horse's INPUT DEVICE legitimately differs: a horse has no member
   * wallet, it is funded from the club treasury by autoRebuyHorse, and its
   * stop-loss is its temperament's (HorseRebuyPolicy: a nit stops at two
   * buy-ins committed, standard at three, a gambler at four). So "can afford"
   * is asked of the treasury path for
   * a horse and of club_members.chip_balance for a human. What must not differ
   * — and does not — is the outcome: a seat that cannot fund a rebuy gets no
   * pause and is stood up, whichever kind of player is in it.
   *
   * Fails OPEN. An unreadable balance, an unknown minimum, or a thrown read all
   * return true, because the cost of a wrong `true` is five seconds and the
   * cost of a wrong `false` is taking a rebuy away from someone who could pay.
   */
  protected async anyBustedPlayerCanAffordARebuy(
    busted: SeatedPlayer[],
    alreadyRead?: Map<string, number>
  ): Promise<boolean> {
    if (this.tableInfo?.arena?.asset === 'diamonds') return false;
    const stillSeated = busted.filter((p) => !this.wasBustedSeatReleasedThisHand(p));
    if (stillSeated.length === 0) return false;

    // The minimum the purchase itself enforces (atomic_table_rebuy).
    const minBuyIn = cashRebuyMinimum(this.tableInfo);
    // A table we cannot price is not a table anyone is stood up from.
    if (!Number.isFinite(minBuyIn) || minBuyIn <= 0) return true;

    // A horse inside its stop-loss still has a funding route (the treasury),
    // so it is owed the window. Settlement step 5 does the actual attempt.
    // The stop-loss is the temperament's (HorseRebuyPolicy), the same figure
    // that decides the reload itself - this used to hard-code `< 2`, which
    // held the felt for a nit that was leaving and did not hold it for a
    // gambler that was reloading (2026-09-09).
    const horses = stillSeated.filter((p) => p.is_horse);
    for (const horse of horses) {
      if (
        !rebuyStopLossReached(
          horse.user_id,
          this.horseRebuys.get(horse.user_id) || 0,
          this.tableInfo
        )
      )
        return true;
    }

    const humans = stillSeated.filter((p) => !p.is_horse);
    if (humans.length === 0) return false; // Every horse present is at stop-loss.

    /* The wallet each SEAT was bought from, not the table's club: a union
       table's club row holds no member wallet, so every player there read as
       unknown and the felt paused for a player with nothing (2026-11-09). */
    const balances =
      alreadyRead ??
      (await readSeatWalletBalances(this.tableId, humans.map((p) => p.user_id).filter(Boolean)));

    for (const human of humans) {
      if (!balances.has(human.user_id)) return true; // Unread -> fail open.
      if ((balances.get(human.user_id) ?? 0) >= minBuyIn) return true;
    }
    return false;
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  A BUSTED CASH SEAT IS NOT A SEAT (2026-08-28)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Dan: "MAKE SURE THAT THE USER GETS REMOVED FROM THE TABLE AS SOON AS THEY
   * HAVE NO CHIPS."
   *
   * Called immediately after the rebuy window closes, so by the time it runs
   * every busted seat has either bought back in, declined, or run out of time.
   * Anyone STILL on zero is done, and the seat goes back to the table.
   *
   * CASH ONLY, and the guard is deliberate. A tournament player on zero chips
   * is NOT ours to remove: they are owed a finishing place and possibly a
   * prize, and both are computed by TournamentManager.eliminatePlayer against
   * the set of places still free. An engine that released the seat first would
   * strand exactly that — which is the shape of the 2026-08-20 incident where
   * a tournament disbursed 107% of its pool because two paths disagreed about
   * who owned a finishing place. Tournament settlement and elimination now
   * change the exact roster row and its exact seat generation in one database
   * transaction; this cash-only path must not become a second authority.
   *
   * Operates on `this.seatedPlayers`, which the caller has just reloaded from
   * the database — no second read, and no risk of acting on the pre-hand
   * snapshot. See the call site for why it lives at the top of the loop rather
   * than beside the rebuy pause.
   *
   * A SHORT GRACE, because a 0-chip seat is not always a busted seat. A player
   * who has just taken a seat but whose buy-in has not landed yet is legally at
   * 0 — that is the "Seat Reserved, you'll be dealt in next hand" state, and
   * their chips may be sitting in `table_pending_addons` waiting for the sweep
   * that runs a few lines above this one. Standing them up would take the seat
   * off somebody who had already paid for it. So a seat has to be seen at zero
   * for BUSTED_GRACE_MS before it is released, and a seat with money in flight
   * is skipped outright.
   */
  private bustedSince: Map<string, number> = new Map();
  private lightningBustedSince: Map<string, number> = new Map();

  /** How long a seat must sit at zero before it is released. */
  static readonly BUSTED_GRACE_MS = 10_000;
  /**
   * A heartbeat carrying `rebuyPromptOpen` within this window means the
   * player is at the bust-rebuy dialog; the seat is not released while they
   * are (2026-09-04 second sweep). Heartbeats run every few seconds, so this
   * is two missed beats, not one. The map itself lives on the base class,
   * because the heartbeat (Turns) writes it and this sweep (Dealing) reads it.
   */
  static readonly REBUY_PROMPT_HOLD_MS = 12_000;

  static readonly LIGHTNING_BUSTED_GRACE_MS = 20_000;

  /**
   * THE BUST REBUY WINDOW (Dan 2026-11-09), for an ordinary chip cash seat.
   * See BustRebuyWindow.ts for the rule. userId -> what the wallet said when
   * this bust was judged; the bust's own instant lives in `bustedSince`.
   * Judged once per bust, so a seat is not stood up and then held, or held
   * and then stood up, because a second read disagreed with the first.
   */
  static readonly BUST_REBUY_WINDOW_MS = BUST_REBUY_WINDOW_MS;
  private bustRebuyVerdictMap?: Map<string, BustRebuyVerdict>;
  private get bustRebuyVerdicts(): Map<string, BustRebuyVerdict> {
    return (this.bustRebuyVerdictMap ??= new Map());
  }
  /**
   * Players this engine WATCHED lose their last chip in a hand. Only they can
   * be released with no wait. A seat merely found at zero (just taken, moved
   * in, or read back after a restart) may have its first chips on the way by
   * a path the ledger read does not show, so it keeps BUSTED_GRACE_MS first.
   */
  private witnessedCashBustSet?: Set<string>;
  private get witnessedCashBusts(): Set<string> {
    return (this.witnessedCashBustSet ??= new Set());
  }

  /**
   * Tells the player's own rebuy sheet how long it really has. A notice only:
   * the deadline is this engine's, and a frame that cannot be sent changes
   * nothing about when the seat is released.
   */
  private announceBustRebuyWindow(userId: string, remainingMs: number): void {
    try {
      /* The bust is named by its deadline on this engine's wall clock: every
         resend of one bust carries the same instant, a later bust a later
         one, so the sheet can tell a resend from a new bust and ignore a
         frame of an earlier one (src/utils/bustRebuyDeadline.ts). */
      const seat = this.seatedPlayers.find((p) => p.user_id === userId);
      this.hub?.sendToUser(this.tableId, userId, {
        kind: 'bust_rebuy_window',
        table_id: this.tableId,
        user_id: userId,
        occupancy_id: seat?.occupancy_id ?? null,
        remaining_ms: remainingMs,
        deadline_at_ms: Date.now() + remainingMs,
        window_ms: BUST_REBUY_WINDOW_MS,
      });
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.bust_rebuy_window_notice');
    }
  }

  /**
   * occupancy -> the timer that ends its window. The window's end is a moment
   * the player can lose a seat at, so it is kept by a timer of its own and
   * not left to the next hand boundary: a late purchase cannot be made once
   * the seat is gone (atomic_table_rebuy requires a live seat), and Dan's
   * 2026-10-25 ruling already lets a player who is not in the hand leave at
   * once, mid-hand included. A busted seat is never in the hand.
   */
  private bustExpiryTimerMap?: Map<string, ReturnType<typeof setTimeout>>;
  private bustReleaseInFlightMap?: Map<string, Promise<boolean>>;
  /** userId -> when the open sheet was last told its time (wall clock). */
  private bustWindowResentAt?: Map<string, number>;

  private armBustRebuyExpiry(occupancyId: string, delayMs: number): void {
    const timers = (this.bustExpiryTimerMap ??= new Map());
    if (timers.has(occupancyId)) return;
    const timer = this.tableTimeout(
      'bust_rebuy_expiry',
      () => {
        timers.delete(occupancyId);
        void this.releaseExpiredBustWindows().catch((err) =>
          reportError(err, 'ServerTableEngine.' + this.tableId + '.bust_window_expiry')
        );
      },
      Math.max(0, delayMs) + 50
    );
    (timer as { unref?: () => void }).unref?.();
    timers.set(occupancyId, timer);
  }

  /**
   * Release every seat whose twenty seconds are over. Run by the window's own
   * timer, and at each hand boundary BEFORE pending add-ons are delivered, so
   * a rebuy that missed the window is never put on the felt and dealt.
   *
   * A rebuy row the database stamped inside the window is a paid rebuy and
   * keeps the seat. A row stamped after it does not: the seat is released and
   * `resolve_pending_addon` returns the whole debit, because the seat it was
   * for has been vacated (its idempotent `addon_refund:<id>` credit). An
   * unreadable row list keeps the seat and asks again a second later.
   */
  protected async releaseExpiredBustWindows(): Promise<void> {
    if (!this.bustRebuyWindowApplies() || !this.lifecycleCanMutate()) return;
    const expiredAt = (player: SeatedPlayer): number | null => {
      if (this.bustRebuyVerdicts.get(player.user_id) !== 'can_rebuy') return null;
      const bustedAt = this.bustedSince.get(player.user_id);
      if (bustedAt === undefined) return null;
      const remaining = bustRebuyRemainingMs(bustedAt, maintenanceActiveNow());
      if (remaining > 0) {
        if (player.occupancy_id) this.armBustRebuyExpiry(player.occupancy_id, remaining);
        return null;
      }
      return bustedAt;
    };
    if (isMaintenanceFrozen()) {
      for (const p of this.seatedPlayers)
        if (this.bustRebuyVerdicts.get(p.user_id) === 'can_rebuy' && p.occupancy_id)
          this.armBustRebuyExpiry(p.occupancy_id, 1_000);
      return;
    }
    const candidates = this.seatedPlayers.filter(
      (p) => p.user_id && p.occupancy_id && Number(p.stack) === 0 && expiredAt(p) !== null
    );
    if (candidates.length === 0) return;

    let releaseSeatBoundary: () => void;
    try {
      releaseSeatBoundary = await this.acquireSeatBoundary();
    } catch {
      return; // The engine is stopping.
    }
    try {
      while (this.postHandTasksPromise) {
        const settlement = this.postHandTasksPromise;
        await settlement;
        if (this.postHandTasksPromise === settlement) break;
      }
      if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;
      const live = this.handController?.getState()?.players ?? [];
      const due = candidates.filter((c) => {
        const now = this.seatedPlayers.find(
          (p) => p.user_id === c.user_id && p.occupancy_id === c.occupancy_id
        );
        const inHand = live.find((p) => p.user_id === c.user_id);
        return (
          now &&
          Number(now.stack) === 0 &&
          !this.pendingAddOns.has(c.user_id) &&
          !(inHand && !inHand.is_folded) &&
          expiredAt(now) !== null
        );
      });
      if (due.length === 0) return;
      const { data, error } = await supabase
        .from('table_pending_addons')
        .select('user_id, created_at')
        .eq('table_id', this.tableId)
        .in(
          'user_id',
          due.map((p) => p.user_id)
        )
        .is('resolved_at', null);
      if (error) {
        reportError(error, 'ServerTableEngine.' + this.tableId + '.bust_window_rows');
        for (const p of due) this.armBustRebuyExpiry(p.occupancy_id!, 1_000);
        return;
      }
      for (const player of due) {
        const bustedAt = this.bustedSince.get(player.user_id)!;
        // The wall-clock instant the window closed, freezes since excluded.
        const deadlineWall =
          Date.now() - (maintenanceActiveNow() - bustedAt - BUST_REBUY_WINDOW_MS);
        const paidInTime = ((data ?? []) as Array<{ user_id: string; created_at: string }>).some(
          (row) =>
            row.user_id === player.user_id &&
            rebuyRowInTime(Date.parse(row.created_at), deadlineWall)
        );
        if (paidInTime) {
          this.requestPendingAddOnSweep();
          continue;
        }
        const released = await this.releaseFixedWindowSeat(player, 'busted_no_rebuy');
        if (!released) continue;
        this.seatedPlayers = this.seatedPlayers.filter(
          (sp) => sp.occupancy_id !== player.occupancy_id
        );
        console.log(
          `[ServerTableEngine:${this.tableId}] ${player.username} busted, rebuy window over - seat ${player.seat_number} released`
        );
      }
    } finally {
      releaseSeatBoundary();
    }
  }

  /**
   * One release per occupancy however many paths reach it at once (the
   * window's timer and the boundary sweep), and the bookkeeping every fixed
   * window release shares. After it, any rebuy row that raced the release is
   * refunded by the next pending add-on pass, so that pass is requested.
   */
  private async releaseFixedWindowSeat(
    player: SeatedPlayer,
    reason: 'busted_no_rebuy' | 'busted_insufficient_chips'
  ): Promise<boolean> {
    const key = player.occupancy_id!;
    const inFlight = (this.bustReleaseInFlightMap ??= new Map());
    const existing = inFlight.get(key);
    if (existing) return existing;
    const attempt = this.releaseBustedSeat(player, reason);
    inFlight.set(key, attempt);
    try {
      const released = await attempt;
      if (released) {
        this.bustedSince.delete(player.user_id);
        this.bustRebuyVerdicts.delete(player.user_id);
        this.witnessedCashBusts.delete(player.user_id);
        this.rebuyPromptOpenAt.delete(player.user_id);
        this.bustWindowResentAt?.delete(player.user_id);
        const timer = this.bustExpiryTimerMap?.get(key);
        if (timer) clearTimeout(timer);
        this.bustExpiryTimerMap?.delete(key);
        this.requestPendingAddOnSweep();
      }
      return released;
    } finally {
      inFlight.delete(key);
    }
  }

  /**
   * Resume the windows of seats this engine found at zero without seeing the
   * hand that emptied them (a restart or a cutover), from the accepted-hand
   * record. A seat the record does not show busting keeps the first-sight
   * clock and the grace that protects a seat whose first chips are arriving.
   * An unreadable record changes nothing: the first-sight clock stands.
   */
  private async resumeBustWindowsFromRecord(unseen: SeatedPlayer[]): Promise<void> {
    try {
      const { data: commits, error } = await supabase
        .from('hand_atomic_commits')
        .select('committed_at, stacks:stack_result->request->stacks')
        .eq('table_id', this.tableId)
        .order('hand_number', { ascending: false })
        .limit(25);
      if (error || !Array.isArray(commits) || commits.length === 0) {
        if (error) reportError(error, 'ServerTableEngine.' + this.tableId + '.bust_record_read');
        return;
      }
      const record = commits as unknown as DurableHandCommit[];
      const oldest = record[record.length - 1]?.committed_at;
      const { data: thaws, error: thawError } = await supabase
        .from('engine_maintenance_thaws')
        .select('freeze_started_at, frozen_seconds')
        .gte('freeze_started_at', oldest);
      if (thawError) {
        reportError(thawError, 'ServerTableEngine.' + this.tableId + '.bust_record_thaws');
        return;
      }
      const wallNow = Date.now();
      const activeNow = maintenanceActiveNow();
      for (const player of unseen) {
        const elapsed = durableBustElapsedMs(
          record,
          (thaws ?? []) as DurableThaw[],
          player.user_id,
          wallNow
        );
        if (elapsed === null) continue;
        this.bustedSince.set(player.user_id, activeNow - elapsed);
        this.witnessedCashBusts.add(player.user_id);
      }
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.bust_record_threw');
    }
  }

  /**
   * The rebuy sheet's heartbeat. Its time is the engine's: a reopened sheet,
   * a reconnect or a reload is told what is LEFT, never a fresh twenty.
   */
  protected override noteRebuyPromptOpen(userId: string): void {
    super.noteRebuyPromptOpen(userId);
    if (!this.bustRebuyWindowApplies()) return;
    if (this.bustRebuyVerdicts.get(userId) !== 'can_rebuy') return;
    const bustedAt = this.bustedSince.get(userId);
    if (bustedAt === undefined) return;
    const sent = (this.bustWindowResentAt ??= new Map());
    const wallNow = Date.now();
    if (wallNow - (sent.get(userId) ?? 0) < 3_000) return;
    sent.set(userId, wallNow);
    this.announceBustRebuyWindow(userId, bustRebuyRemainingMs(bustedAt, maintenanceActiveNow()));
  }

  /** Does the fixed bust window govern this table? Chips, classic dealing. */
  private bustRebuyWindowApplies(): boolean {
    return (
      !this.isTournamentTable() &&
      this.tableInfo?.arena?.asset !== 'diamonds' &&
      this.clusterLightningEnabled !== true &&
      !this.dealingHaltLock
    );
  }

  /**
   * Start the clock for players who have just lost their last chip. Called at
   * the end of the hand that busted them; the verdict is read by the sweep,
   * which runs once the hand's own stack write has reached the database.
   */
  private noteCashBust(busted: SeatedPlayer[]): void {
    if (!this.bustRebuyWindowApplies()) return;
    /* The maintenance-excluding clock (freezeState.ts), the one Lightning's
       window already runs on: a freeze stops it, so a break neither burns the
       twenty seconds nor hands out new ones (CLAUDE.md 13.4). */
    const now = maintenanceActiveNow();
    for (const player of busted) {
      if (!player.user_id) continue;
      this.bustRebuyVerdicts.delete(player.user_id);
      this.bustedSince.set(player.user_id, now);
      this.witnessedCashBusts.add(player.user_id);
    }
  }

  /**
   * Judge each human who has just busted against the wallet their seat was
   * bought from, once, at the bust, and tell a player who can rebuy how long
   * they have. The deadline is the one noteCashBust just started; this only
   * arms its timer and delivers it. Returns the read so the table pause is
   * decided from the same answer, or undefined where the window does not
   * apply. An unread wallet is "can rebuy" (bustRebuyVerdict), never a reason
   * to stand a player up.
   */
  protected async offerCashBustWindows(
    busted: SeatedPlayer[]
  ): Promise<Map<string, number> | undefined> {
    if (!this.bustRebuyWindowApplies()) return undefined;
    const humans = busted.filter(
      (p) => p.user_id && !p.is_horse && !this.wasBustedSeatReleasedThisHand(p)
    );
    if (humans.length === 0) return undefined;
    const balances = await readSeatWalletBalances(
      this.tableId,
      humans.map((p) => p.user_id)
    );
    const minimum = cashRebuyMinimum(this.tableInfo);
    const activeNow = maintenanceActiveNow();
    for (const player of humans) {
      const bustedAt = this.bustedSince.get(player.user_id);
      if (bustedAt === undefined || this.bustRebuyVerdicts.has(player.user_id)) continue;
      const verdict = bustRebuyVerdict(balances.get(player.user_id), minimum);
      this.bustRebuyVerdicts.set(player.user_id, verdict);
      if (verdict !== 'can_rebuy') continue;
      const remaining = bustRebuyRemainingMs(bustedAt, activeNow);
      this.announceBustRebuyWindow(player.user_id, remaining);
      if (player.occupancy_id) this.armBustRebuyExpiry(player.occupancy_id, remaining);
    }
    return balances;
  }

  protected override async passWhileDealingHalted(): Promise<void> {
    await super.passWhileDealingHalted();
    if (!this.lifecycleCanMutate() || this.isTournamentTable() || isMaintenanceFrozen()) return;
    if (await this.passHourlyCashBoundary()) return;
    // Only a busted anchor can need this boundary. Funded parked tables keep
    // their existing halt contract; a paid bust rebuy must not await a deal.
    const busted = this.seatedPlayers.filter((p) => p.user_id && Number(p.stack) === 0);
    if (busted.length === 0) return;
    const owed = await this.usersWithPendingLedgerChips(busted.map((p) => p.user_id));
    if (owed === null) return;
    // The existing resolver owns lease checks, live-hand refusal and receipts.
    if (owed.size > 0) await this.processPendingAddOns(this.seatedPlayers);
    if (!this.lifecycleCanMutate() || isMaintenanceFrozen()) return;
    await this.standUpBustedCashPlayers();
  }

  protected async standUpBustedCashPlayers(): Promise<void> {
    if (this.isTournamentTable()) return;
    // THE FREEZE (CLAUDE.md 13.5): the horse twin below checks it twice; this
    // one stood humans up through the break. Same gate, same place.
    if (isMaintenanceFrozen()) return;

    // Horses have their own recovery pass with its own stop-loss and treasury
    // accounting; removing them here too would double-handle the same seat.
    //
    // EXCEPT AT A DIAMOND CASH TABLE (2026-10-06). That pass returns at once
    // there (`recoverBustedSeatedHorses`: no treasury funds a Diamond seat, and
    // settlement skips the horse rebuy too), so a horse that busted at the
    // Diamond Arena was neither rebought nor released and held its chair at
    // zero for ever - a seat no person could take and a table that could not
    // deal. A Diamond cash seat has no rebuy prompt for anybody, so a busted
    // person is stood up here after the grace; a busted horse now is too,
    // through the same door, the same grace and the same cash-out (10.5).
    const diamondCash = this.tableInfo?.arena?.asset === 'diamonds';
    const lightning = this.clusterLightningEnabled === true || Boolean(this.dealingHaltLock);
    const seated = this.seatedPlayers.filter(
      (p) => p.user_id && (!p.is_horse || lightning || diamondCash)
    );
    const broke = seated.filter(
      (p) => p.stack !== null && p.stack !== undefined && Number(p.stack) === 0
    );
    const clocks = lightning ? this.lightningBustedSince : this.bustedSince;
    const clockKey = (p: (typeof broke)[number]) => (lightning ? p.occupancy_id : p.user_id);

    // Anyone who is funded again stops being watched.
    const brokeIds = new Set(broke.map(clockKey));
    for (const [id] of clocks) {
      if (!brokeIds.has(id)) clocks.delete(id);
    }
    if (broke.length === 0) return;

    const now = lightning ? maintenanceActiveNow() : Date.now();
    const removed: string[] = [];
    const fixedWindow = this.bustRebuyWindowApplies();
    for (const [id] of this.bustRebuyVerdicts) {
      if (!brokeIds.has(id)) this.bustRebuyVerdicts.delete(id);
    }
    for (const id of this.witnessedCashBusts) {
      if (!brokeIds.has(id)) this.witnessedCashBusts.delete(id);
    }

    /* THE REALTIME WALLET CHECK (Dan 2026-11-09). Read for every busted seat
       not yet judged, and read BEFORE the ledger below on purpose: a rebuy
       commits its wallet debit and its `table_pending_addons` row together,
       so a purchase landing between the two reads is seen either as a wallet
       that still covers the minimum (held) or as a row (owed). The other
       order could read "no row", then a wallet the purchase had just emptied,
       and stand up a player who had paid. */
    let wallets: Map<string, number> | null = null;
    if (fixedWindow) {
      const unjudged = broke
        .filter((p) => !this.bustRebuyVerdicts.has(p.user_id))
        .map((p) => p.user_id);
      if (unjudged.length > 0) {
        wallets = await readSeatWalletBalances(this.tableId, unjudged);
        /* A SEAT FOUND AT ZERO IS NOT A NEW BUST (2026-11-10). After a
           restart or a cutover this engine never saw the hand that emptied
           the seat. The accepted-hand record did, so the window resumes from
           that hand rather than starting again from first sight. */
        const unseen = broke.filter(
          (p) => !this.bustRebuyVerdicts.has(p.user_id) && !this.witnessedCashBusts.has(p.user_id)
        );
        if (unseen.length > 0) await this.resumeBustWindowsFromRecord(unseen);
      }
    }

    /* CHIP STANDARD C3 (2026-09-02): the in-memory `pendingAddOns` map only
       knows about add-ons THIS engine debited. A bust rebuy is debited by the
       browser's atomic_table_rebuy call and lands only as an unresolved
       `table_pending_addons` row (kind 'rebuy'), so the map cannot see it.
       Ask the ledger for every broke seat before releasing any of them; a
       hit also requests the sweep that delivers the chips. An unreadable
       ledger (null) is "maybe owed", and nobody is stood up on a maybe - the
       grace timer keeps running and the next tick asks again. */
    const owed = await this.usersWithPendingLedgerChips(broke.map((p) => p.user_id));
    if (owed === null) return;

    for (const player of broke) {
      const key = clockKey(player);
      if (!key) continue; // Never time out an unidentified occupancy.
      /* Money already on its way to this seat. `pendingAddOns` is the queue
         processPendingAddOns drains a few lines above; a player in it has been
         DEBITED already and is owed their chips, not their seat taken away. */
      if (this.pendingAddOns.has(player.user_id) || owed.has(player.user_id)) {
        clocks.delete(key);
        this.bustRebuyVerdicts.delete(player.user_id);
        continue;
      }

      if (fixedWindow) {
        /* No chips to rebuy with: out at once. Chips to rebuy with: twenty
           seconds from the bust, and not a second more because the rebuy
           sheet is open. That hold (below, still Diamond's) let a seat sit at
           zero for as long as its owner left the sheet on screen. */
        const activeNow = maintenanceActiveNow();
        let bustedAt = clocks.get(key);
        if (bustedAt === undefined) {
          bustedAt = activeNow;
          clocks.set(key, bustedAt);
        }
        let verdict = this.bustRebuyVerdicts.get(player.user_id);
        if (verdict === undefined) {
          verdict = bustRebuyVerdict(
            wallets?.get(player.user_id),
            cashRebuyMinimum(this.tableInfo)
          );
          this.bustRebuyVerdicts.set(player.user_id, verdict);
          if (verdict === 'can_rebuy') {
            this.announceBustRebuyWindow(player.user_id, bustRebuyRemainingMs(bustedAt, activeNow));
          }
        }
        const due =
          verdict === 'cannot_rebuy' && !this.witnessedCashBusts.has(player.user_id)
            ? activeNow - bustedAt >= ServerTableEngineDealing.BUSTED_GRACE_MS
            : bustRebuyWindowExpired(verdict, bustedAt, activeNow);
        if (!due) {
          if (verdict === 'can_rebuy' && player.occupancy_id)
            this.armBustRebuyExpiry(player.occupancy_id, bustRebuyRemainingMs(bustedAt, activeNow));
          continue;
        }

        const liveSeat = this.handController
          ?.getState()
          ?.players.find((p) => p.user_id === player.user_id);
        if (liveSeat?.is_all_in && !liveSeat.is_folded) continue;

        const reason = verdict === 'cannot_rebuy' ? 'busted_insufficient_chips' : 'busted_no_rebuy';
        const released = await this.releaseFixedWindowSeat(player, reason);
        if (!released) continue;
        removed.push(player.occupancy_id!);
        console.log(
          `[ServerTableEngine:${this.tableId}] ${player.username} busted, ${reason} - seat ${player.seat_number} released`
        );
        continue;
      }

      /* The player is standing at the cashier. A fresh rebuy-prompt heartbeat
         restarts the grace: the clock measures how long a seat sat at zero
         with NOBODY minding it, not how long a human took to decide. */
      const promptSeen = this.rebuyPromptOpenAt.get(player.user_id) ?? 0;
      if (!lightning && now - promptSeen < ServerTableEngineDealing.REBUY_PROMPT_HOLD_MS) {
        clocks.set(key, now);
        continue;
      }

      const firstSeen = clocks.get(key);
      if (firstSeen === undefined) {
        clocks.set(key, now);
        continue;
      }
      const grace = lightning
        ? ServerTableEngineDealing.LIGHTNING_BUSTED_GRACE_MS
        : ServerTableEngineDealing.BUSTED_GRACE_MS;
      if (now - firstSeen < grace) continue;

      /* Never remove a player who is all-in in a live hand. Same rule the
         eviction sweep and leaveTable both enforce — a seat cannot leave the
         table mid-all-in (Dan 2026-08-26). Belt and braces: this runs between
         hands, so handController should already be null. */
      const liveHand = this.handController?.getState();
      const inHand = liveHand?.players.find((p) => p.user_id === player.user_id);
      if (inHand?.is_all_in && !inHand.is_folded) continue;

      /* One door out for a busted seat (releaseBustedSeat): the money path,
         then the event, then the trackers - and on a failed write nothing at
         all, so the roster and grace tracking wait for a later sweep to ask
         the same cashout again. An unknown outcome is not a leave. */
      const released = await this.releaseBustedSeat(player, 'busted_no_rebuy');
      if (!released) continue;
      clocks.delete(key);
      this.rebuyPromptOpenAt.delete(player.user_id);
      removed.push(player.occupancy_id!);
      console.log(
        `[ServerTableEngine:${this.tableId}] ${player.username} busted and did not rebuy - seat ${player.seat_number} released`
      );
    }

    if (removed.length > 0) {
      this.seatedPlayers = this.seatedPlayers.filter(
        (sp) => !sp.occupancy_id || !removed.includes(sp.occupancy_id)
      );
    }
  }

  /**
   * The parked anchor's half of the idle recovery below (2026-10-19). See
   * `recoverBustedHorsesWhileHalted` on the base for why a halted Cluster
   * table owes it. The decision, the stop-loss, the amount, the treasury door
   * and the exit door are all the shared routine's; the only thing a parked
   * anchor supplies is the bust's identity, because its own `handCount` never
   * moves (LightningBustIdentity). Step-budgeted exactly like the idle call,
   * so one hung read cannot stall a parked pass.
   */
  protected override async recoverBustedHorsesWhileHalted(): Promise<void> {
    if (this.isTournamentTable() || isMaintenanceFrozen()) return;
    const clusterId = this.tableInfo?.cluster_id ? String(this.tableInfo.cluster_id) : '';
    const before = this.bustRecoverySeatChanges;
    try {
      await this.withStepBudget(
        'recover_busted_horses_halted',
        ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
        this.recoverBustedSeatedHorses({
          bustHandNumber: async (horse) => {
            if (!clusterId) return this.handCount;
            const identity = await lightningBustIdentity(clusterId, horse.user_id);
            if (identity.status === 'lightning') return identity.handNumber;
            if (identity.status === 'none') return this.handCount;
            return null;
          },
        })
      );
    } catch (err) {
      // A budget overrun or a thrown read: the table stays parked and the
      // next pass asks again. Never a reason to leave the halt gate.
      reportError(err, 'ServerTableEngine.' + this.tableId + '.halted_horse_bust_recovery');
      return;
    }
    // A rebought anchor rejoins the pool and a released one leaves it: the
    // matcher is told now, not on its next timer.
    if (this.bustRecoverySeatChanges !== before) this.wakeClusterGame('horse_bust_recovered');
  }

  /** Seats this recovery rebought or released, ever (the parked pass's wake test). */
  protected bustRecoverySeatChanges = 0;

  private noteBustRecoverySeatChange(): void {
    this.bustRecoverySeatChanges = (this.bustRecoverySeatChanges || 0) + 1;
  }

  protected async recoverBustedSeatedHorses(
    recovery: {
      /**
       * The hand that busted this horse, keying its one treasury funding
       * operation. Absent: this table's `handCount`, right wherever this
       * table deals. Null means the identity could not be read: nothing is
       * funded or released for that horse on this pass.
       */
      bustHandNumber?: (horse: SeatedPlayer) => Promise<number | null>;
    } = {}
  ): Promise<void> {
    if (this.tableInfo?.arena?.asset === 'diamonds') return;
    if (isMaintenanceFrozen()) return;
    const bustHorses = this.seatedPlayers.filter((p) => p.is_horse && p.stack <= 0);
    if (bustHorses.length === 0) return;

    const now = Date.now();
    for (const horse of bustHorses) {
      if (isMaintenanceFrozen()) return;
      const lastAttempt = this.bustRecoveryLastAttempt.get(horse.user_id) || 0;
      if (now - lastAttempt < 30000) continue;
      this.bustRecoveryLastAttempt.set(horse.user_id, now);

      const currentRebuys = this.horseRebuys.get(horse.user_id) || 0;

      // Stop-loss: the SAME rule Settlement step 5 applies (HorseRebuyPolicy,
      // the temperament's own figure). This site used to hard-code `>= 2`
      // while Settlement had moved on, which is the "two sites reloading on
      // two different rules" the comment below warns about.
      if (atRebuyStopLoss(horse.user_id, currentRebuys, this.tableInfo)) {
        /* HORSES ARE PLAYERS (CLAUDE.md 10.5): the same door the busted human
           leaves through - money path, then `seat_left`, then the trackers -
           so a busted horse's seat clears on every client at the same moment
           a human's does. Timing is part of the treatment (Dan 2026-08-27). */
        const released = await this.releaseBustedSeat(horse, 'busted_stop_loss');
        if (!released) continue;
        this.noteBustRecoverySeatChange();
        this.horseRebuys.delete(horse.user_id);
        this.bustRecoveryLastAttempt.delete(horse.user_id);
        console.log(
          `[ServerTableEngine:${this.tableId}] Dead-table recovery: Horse ${horse.username} at stop-loss - removed.`
        );
        continue;
      }

      // Same decision as the settlement path, for the same reasons - see
      // HorseRebuyPolicy. Two sites reloading on two different rules is how a
      // horse ends up disciplined on one code path and not the other.
      const rebuyAmount = await horseRebuyAmount({
        clubId: this.tableInfo?.club_id || '',
        tableId: this.tableId,
        userId: horse.user_id,
        bigBlind: Number(this.tableInfo?.big_blind) || 0,
        smallBlind: Number(this.tableInfo?.small_blind) || 0,
        variant: this.tableInfo?.game_variant,
        minBuyIn: this.tableInfo?.min_buy_in as number | null | undefined,
        maxBuyIn: this.tableInfo?.max_buy_in as number | null | undefined,
        rebuysTaken: currentRebuys,
      });
      if (isMaintenanceFrozen()) return;
      // One bust is one funding key. An identity that could not be read funds
      // nothing and releases nothing; the next pass (30s throttle) asks again.
      let bustHand = this.handCount;
      if (rebuyAmount > 0 && recovery.bustHandNumber) {
        const identified = await recovery.bustHandNumber(horse);
        if (isMaintenanceFrozen()) return;
        if (identified === null) continue;
        bustHand = identified;
      }
      const funding =
        rebuyAmount > 0
          ? await autoRebuyHorse(
              this.tableId,
              horse.user_id,
              rebuyAmount,
              this.tableInfo?.club_id || '',
              bustHand
            )
          : { status: 'declined' as const };
      // An unreadable response may follow a committed transfer. Preserve the seat.
      if (funding.status === 'unknown') return;
      // A rebuy already pending on the ledger delivers through the sweep; the
      // seat is kept (2026-11-30, one rebuy per bust). Keep the 30s throttle
      // intact while awaiting the sweep so dead-table recovery never hammers
      // fn_horse_fund_from_treasury in a tight loop.
      if (funding.status === 'pending') {
        this.requestPendingAddOnSweep();
        continue;
      }
      if (funding.status === 'funded') {
        horse.stack = funding.stack;
        this.noteBustRecoverySeatChange();
        this.horseRebuys.set(horse.user_id, currentRebuys + 1);
        this.bustRecoveryLastAttempt.delete(horse.user_id);
        console.log(
          `[ServerTableEngine:${this.tableId}] Dead-table recovery: rebought ${horse.username} -> ${rebuyAmount} chips (Rebuy #${currentRebuys + 1})`
        );
      } else {
        const released = await this.releaseBustedSeat(horse, 'busted_unfunded');
        if (!released) continue;
        this.noteBustRecoverySeatChange();
        this.horseRebuys.delete(horse.user_id);
        this.bustRecoveryLastAttempt.delete(horse.user_id);
        console.log(
          `[ServerTableEngine:${this.tableId}] Dead-table recovery: Horse ${horse.username} left - insufficient treasury funds`
        );
      }
    }
  }

  /**
   * How often a parked anchor asks which of its players' pool sessions ended,
   * and how long one must stay ended before the player gets up. The second
   * observation is what stops a read racing a re-entry that is committing at
   * the same moment (a seat change re-enters through the seat trigger).
   */
  static readonly POOL_ENDED_CHECK_MS = 30_000;
  static readonly POOL_ENDED_CONFIRM_MS = 30_000;
  /** When the parked pass last asked (0 = never). */
  protected poolEndedCheckedAt = 0;
  /** occupancy id -> when its ended pool session was first observed. */
  protected poolEndedSince = new Map<string, number>();

  /**
   * How often a parked anchor asks whether a horse it is heartbeating carries
   * a disconnect stamp. Well inside the reaper's timeout (180 s on every
   * Lightning Cluster measured 2026-10-24), with the reporter's 2 s debounce
   * and bounded retry on top.
   */
  static readonly ENGINE_PRESENCE_CHECK_MS = 15_000;
  /** When the parked pass last asked (0 = never). */
  protected enginePresenceCheckedAt = 0;

  /**
   * The parked anchor's answer for a horse it drives whose pool session was
   * stamped disconnected (see the base hook for the measurement). The engine
   * is the horse's input device (10.5 item 2): when its heartbeat for the seat
   * is live (the presence FSM reads CONNECTED here) and the open pool session
   * carries a stamp, it reports `reconnected` through the presence door, the
   * same door a returning room socket uses. A seat the account's own client
   * controls is refused by the registry; a person is never reported from here.
   * Asked once per ENGINE_PRESENCE_CHECK_MS, never during the freeze, and
   * nothing at all when the pool cannot be read.
   */
  protected override async reportHorsesTheEngineHeartbeatKeepsHere(): Promise<void> {
    if (this.isTournamentTable() || isMaintenanceFrozen()) return;
    const clusterId = this.tableInfo?.cluster_id ? String(this.tableInfo.cluster_id) : '';
    if (!clusterId) return;
    const now = Date.now();
    if (
      now - (this.enginePresenceCheckedAt || 0) <
      ServerTableEngineDealing.ENGINE_PRESENCE_CHECK_MS
    )
      return;
    this.enginePresenceCheckedAt = now;

    // The horses whose input device is this engine and whose heartbeat is live.
    const driven = this.seatedPlayers.filter(
      (p) =>
        p.is_horse &&
        presenceFromFsm(
          this.disconnectEngine.getFsmState(this.tableId, p.user_id)?.state ?? null,
          this.disconnectEngine.isConnected(this.tableId, p.user_id)
        ) === 'connected'
    );
    if (driven.length === 0) return;
    let stamped: Map<string, string>;
    try {
      stamped = await this.withStepBudget(
        'horse_pool_session_stamped',
        ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
        lightningStampedPoolSessions(
          clusterId,
          driven.map((p) => p.user_id)
        )
      );
    } catch (err) {
      // Could not tell: nothing is reported on a guess; the next ask reads again.
      reportError(err, 'ServerTableEngine.' + this.tableId + '.horse_pool_session_stamped_read');
      return;
    }
    if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;
    for (const horse of driven) {
      const poolSessionId = stamped.get(horse.user_id);
      if (!poolSessionId) continue;
      // Re-read at report time: the heartbeat must still be live.
      const live =
        presenceFromFsm(
          this.disconnectEngine.getFsmState(this.tableId, horse.user_id)?.state ?? null,
          this.disconnectEngine.isConnected(this.tableId, horse.user_id)
        ) === 'connected';
      if (!live || !this.seatedPlayers.some((p) => p.user_id === horse.user_id)) continue;
      if (reportLightningEngineInputDeviceLive(clusterId, horse.user_id, poolSessionId)) {
        console.log(
          `[ServerTableEngine:${this.tableId}] ${horse.username}'s Lightning reconnect ` +
            `reported: this engine is its input device and its heartbeat is live`
        );
      }
    }
  }

  /**
   * The parked anchor's answer for a player whose pool session ended while
   * they kept the anchor seat (see the base hook for the measurement). One
   * rule for every player (10.5): they leave through the ordinary Leave door
   * (`leaveTable`, the voluntary cash-out with its stay clock and receipt into
   * the club wallet, then seat_left and the Cluster wake). Asked once per
   * POOL_ENDED_CHECK_MS, acted on only when the same occupancy reads ended on
   * two asks at least POOL_ENDED_CONFIRM_MS apart, never during the freeze,
   * never for a seat sitting out, already leaving or in a live hand, and
   * nothing at all when the pool cannot be read.
   */
  protected override async standUpPlayersWhosePoolSessionEnded(): Promise<void> {
    if (this.isTournamentTable() || isMaintenanceFrozen()) return;
    const clusterId = this.tableInfo?.cluster_id ? String(this.tableInfo.cluster_id) : '';
    if (!clusterId) return;
    if (!(this.poolEndedSince instanceof Map)) this.poolEndedSince = new Map();
    const now = Date.now();
    if (now - (this.poolEndedCheckedAt || 0) < ServerTableEngineDealing.POOL_ENDED_CHECK_MS) return;
    this.poolEndedCheckedAt = now;

    const inLiveHand = (userId: string): boolean =>
      this.handController?.getState()?.players?.some((h) => h.user_id === userId) === true;
    const players = this.seatedPlayers.filter(
      (p) =>
        Number(p.stack) > 0 &&
        p.is_sitting_out !== true &&
        p.leave_pending !== true &&
        !!p.seat_id &&
        !!p.seat_joined_at &&
        !!p.occupancy_id &&
        !inLiveHand(p.user_id)
    );
    if (players.length === 0) {
      this.poolEndedSince.clear();
      return;
    }
    let ended: Map<string, string>;
    try {
      ended = await this.withStepBudget(
        'pool_session_ended',
        ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
        lightningSeatsWhosePoolSessionEnded(
          clusterId,
          players.map((p) => ({
            seatId: p.seat_id!,
            userId: p.user_id,
            joinedAt: p.seat_joined_at!,
          }))
        )
      );
    } catch (err) {
      // Could not tell: nobody gets up on a guess, and the next ask reads again.
      reportError(err, 'ServerTableEngine.' + this.tableId + '.pool_session_ended_read');
      return;
    }
    if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;

    const stillEnded = new Set(
      players.filter((p) => ended.has(p.seat_id!)).map((p) => p.occupancy_id!)
    );
    for (const occupancy of [...this.poolEndedSince.keys()]) {
      if (!stillEnded.has(occupancy)) this.poolEndedSince.delete(occupancy);
    }
    for (const player of players) {
      const occupancy = player.occupancy_id!;
      if (!stillEnded.has(occupancy)) continue;
      const firstSeen = this.poolEndedSince.get(occupancy);
      if (firstSeen === undefined) {
        this.poolEndedSince.set(occupancy, now);
        continue;
      }
      if (now - firstSeen < ServerTableEngineDealing.POOL_ENDED_CONFIRM_MS) continue;
      if (isMaintenanceFrozen()) return;
      // Re-checked at the door: a hand that started since the read keeps them.
      if (inLiveHand(player.user_id)) continue;
      const result = await this.leaveTable(player.user_id, {
        occupancyId: occupancy,
        seatNumber: player.seat_number,
      });
      if (!this.lifecycleCanMutate()) return;
      if (result.success) {
        this.poolEndedSince.delete(occupancy);
        console.log(
          `[ServerTableEngine:${this.tableId}] ${player.username} left seat ${player.seat_number}: ` +
            `their Lightning pool session ended (${ended.get(player.seat_id!)}) and the seat had ` +
            `nothing left to play`
        );
      }
    }
  }

  /** How often a parked anchor may ask its Cluster's mode for the sit-out clock. */
  static readonly LIGHTNING_SITOUT_CHECK_MS = 15_000;
  /** When the parked sit-out clock last asked (0 = never). */
  protected lightningSitOutCheckedAt = 0;

  /**
   * The parked anchor's cash sit-out clock (see the base hook for the
   * measurement and the rule). Only at a table parked by an acknowledged
   * Lightning halt, only once somebody's five minutes are actually up (read in
   * memory, no orbit counted), and only after the Cluster's row is read as
   * 'lightning' - never on the way in, while a conversion is still counting
   * its population. Then the ordinary sweep runs, limited to the sit-out
   * clock, and stands the seat up exactly as at a cash table. Never during the
   * freeze, and nothing at all when the mode cannot be read.
   */
  protected override async standUpExpiredLightningSitOuts(): Promise<void> {
    if (this.isTournamentTable() || isMaintenanceFrozen()) return;
    const clusterId = this.tableInfo?.cluster_id ? String(this.tableInfo.cluster_id) : '';
    if (!clusterId || this.lightningObserverCluster() !== clusterId) return;
    const seatedIds = this.seatedPlayers.map((p) => p.user_id);
    if (seatedIds.length === 0) return;
    const expired = this.disconnectEngine.tickSitOutsAndCollectEvictions(this.tableId, seatedIds, {
      countOrbit: false,
    });
    if (expired.length === 0) return;
    const now = Date.now();
    if (
      now - (this.lightningSitOutCheckedAt || 0) <
      ServerTableEngineDealing.LIGHTNING_SITOUT_CHECK_MS
    )
      return;
    this.lightningSitOutCheckedAt = now;
    let mode: string | null;
    try {
      mode = await this.withStepBudget(
        'lightning_sitout_cluster_mode',
        ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
        lightningClusterModeOf(clusterId)
      );
    } catch (err) {
      // Could not tell: nobody is stood up on a guess; the next ask reads again.
      reportError(err, 'ServerTableEngine.' + this.tableId + '.lightning_sitout_mode_read');
      return;
    }
    if (mode !== 'lightning') return;
    // THE ROW AGREES (2026-10-26). Memory alone never cashes a Lightning
    // player out: only an occupant whose live seat row, read now, still says
    // is_sitting_out is stood up. A row that says playing, a different
    // occupancy, or a read that cannot answer stands nobody up.
    const occupants = this.seatedPlayers
      .filter((p) => expired.includes(p.user_id) && !!p.occupancy_id)
      .map((p) => ({ userId: p.user_id, occupancyId: p.occupancy_id! }));
    let confirmed: Set<string>;
    try {
      confirmed = await this.withStepBudget(
        'lightning_sitout_seat_rows',
        ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
        lightningSeatsSittingOut(this.tableId, occupants)
      );
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.lightning_sitout_seat_read');
      return;
    }
    if (confirmed.size === 0) return;
    if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;
    if (this.lightningObserverCluster() !== clusterId) return;
    await this.evictExpiredSitOuts({ countOrbit: false, sitOutOnly: true, onlyUsers: confirmed });
  }
  /**
   * THE ENTRY CHARGES OF ONE DEAL, AND A SEAT HOLDS AT MOST ONE OF THEM
   * (2026-11-15, hand #59634000).
   *
   * Two different debts are billed outside the blind seats on a cash table:
   *
   *   bbOnlyPosts  a new entrant who chose Post Big Blind: ONE live big blind.
   *   deadBlinds   a player back from sit-out who missed blinds: a dead small
   *                blind plus a live big blind.
   *
   * They were built from two unrelated sets with nothing keeping them apart,
   * and HandController billed a seat named in both for all of it. The entry
   * post wins: a seat posting to enter has never been dealt here, so it has
   * missed nothing. Tournaments bill neither.
   */
  protected entryChargeSeats(players: ReadonlyArray<{ user_id: string; seat_number: number }>): {
    deadBlinds: { seat: number }[];
    bbOnlyPosts: { seat: number }[];
  } {
    const deadBlinds: { seat: number }[] = [];
    const bbOnlyPosts: { seat: number }[] = [];
    if (!this.isTournamentTable() && this.postingBBToEnter.size > 0) {
      for (const p of players) {
        if (this.postingBBToEnter.has(p.user_id)) bbOnlyPosts.push({ seat: p.seat_number });
      }
    }
    if (!this.isTournamentTable() && this.returningFromSitout.size > 0) {
      for (const p of players) {
        if (this.returningFromSitout.has(p.user_id) && !this.postingBBToEnter.has(p.user_id)) {
          deadBlinds.push({ seat: p.seat_number });
        }
      }
    }
    return { deadBlinds, bbOnlyPosts };
  }
}
