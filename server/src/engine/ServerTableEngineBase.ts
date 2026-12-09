import type { HorseVpipDecisionInputs } from './HorsePublicActionNode.js';
import { warmOpponentHudSeats } from '../services/OpponentHudStore.js';
import {
  raiseEngineAlert,
  resolveEngineAlert,
  firingFingerprints,
} from '../services/engineAlerts.js';
import { orbitHandsOwed } from '../services/HorseBankTheWin.js';
import { broadcastTimeBankActivation } from '../services/timeBankBroadcast.js';
import {
  tableMayHideIdentity,
  timeBankActivationForPublicChannel,
} from './presentation/publicChannelIdentity.js';
import { signalPlayerTimeout } from '../services/playerTimeoutSignal.js';
import { cashRakeScope } from '../config/cashRakePolicy.js';
import { noteFire } from './BrainTelemetry.js';
import { isPreExecutionDbUnavailable } from './committedSeatStackRead.js';
import { SeatSitOutPersistence } from './SeatSitOutPersistence.js';
import { randomUUID } from 'node:crypto';
import { positionLabelsFor } from './presentation/projectHandState.js';
import { custodyJSON } from '../tournament/mixedF06Custody.js';
import { tournamentLevelFor } from '../tournament/tournamentLevelRegistry.js';
import type { RetirementCustody } from '../services/TournamentRetirementCustody.js';
import { AllocatorIssuerMeasurement } from '../services/AllocatorIssuerMeasurement.js';
import { FinancialPublicationBoundary } from '../services/FinancialPublicationBoundary.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import type { F06MovementAdmission } from '../tournament/f06MovementAdmission.js';
import { SETTLEMENT_BLOCKED_MS } from '../observability/SettlementHealth.js';
/**
 * ServerTableEngine, layer 1/8 — fields, construction, lifecycle, seat/rake helpers, crash recovery.
 *
 * Split out of the 5,623-line `src/engine/ServerTableEngine.ts` monolith on
 * 2026-08-08 (every deploy tool in this pipeline caps a single file at ~50 KB).
 * Behavior is preserved line-for-line: the only edits are module boundaries,
 * `private` widened to `protected` across the split, and `abstract`
 * declarations for the hooks each layer calls on the layer below.
 */

import { HandController } from './HandController.js';
import {
  HandContinuationLane,
  type HandContinuationControllerMetadata,
} from './HandContinuationLane.js';
import type { PrivateHandContinuation } from './PrivateHandContinuation.js';
import { retainHandContinuation } from '../services/supabase/handContinuation.js';
import { runWithEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';
import { CooperativeHandPause } from './CooperativeHandPause.js';
import { CooperativeHandTimers } from './CooperativeHandTimers.js';
import {
  LifecycleDiagnostics,
  type LifecycleDetail,
  type LifecycleTransition,
} from '../services/LifecycleDiagnostics.js';
import {
  leavePendingTerminalReason,
  type LeavePendingAttempt,
  type LeavePendingGuardSite,
  type LeavePendingLifecycle,
} from '../observability/LeavePendingDiagnostic.js';
import type { HandSeatGeneration } from './handSeatGeneration.js';
import { playerActionContext } from './PlayerActionContext.js';
import { PreciseActionTimer } from './PreciseActionTimer.js';
import { ServerActionValidator } from './ServerActionValidator.js';
import { StateVerifier } from './StateVerifier.js';
import { TimeBankEngine, type TimeBankEvent } from './TimeBankEngine.js';
import { DisconnectEngine, type DisconnectFsmEntry } from './DisconnectEngine.js';
import { RECONNECT_BASE_SECONDS, RECONNECT_VIP_MULTIPLIER } from './reconnectProtection.js';
import { PreActionEngine } from './PreActionEngine.js';
import { AtomicStackService } from './AtomicStackService.js';
import { StraddleEngine } from './StraddleEngine.js';
import { BombPotScheduler, bombPotSettingsFromTable } from './BombPotScheduler.js';
import { RunItTwiceEngine } from './RunItTwiceEngine.js';
import { InsuranceEngine, type InsuranceSettlement } from './InsuranceEngine.js';
import { ShadowRecorder } from './eventlog/ShadowRecorder.js';
import type { BlindKind } from './eventlog/events.js';
import * as EngineMetrics from '../observability/engineInstruments.js';
import type { Span as EngineSpan } from '../observability/Tracing.js';
import { ChipRaceEngine } from './ChipRaceEngine.js';
import { TableBalancer } from './TableBalancer.js';
import { TableBreakEngine } from './TableBreakEngine.js';
import { EngineTelemetry } from './EngineTelemetry.js';
import {
  peekTournamentBrainContext,
  refreshTournamentBrainContext,
} from '../services/TournamentBrainContext.js';
import {
  getFullRakeConfig,
  getPlayerCountCaps,
  type BBJDetectionResult,
  type RakeOverride,
  type ServerRakeConfigResult,
} from '../config/RakeConfig.js';
import {
  getClubDefaults,
  getClusterLightningEnabled,
  setClubDefaults,
  setClusterLightningEnabled,
} from './tableMetadataCache.js';

/**
 * How long a table's resolved rake settings are trusted before re-reading.
 * An owner changing the rake sees it apply within a minute; the engine does
 * not pay for two extra row reads on every hand at every table.
 */
const RAKE_CONFIG_TTL_MS = 60_000;

/**
 * THE HALT FIELDS ALONE, RE-READ EVERY FIVE SECONDS ON A CASH CLUSTER TABLE
 * (Lightning 2.0 Phase 5 remediation, 2026-09-25).
 *
 * The conversion commit now refuses until every leased table of the Cluster
 * has ACKNOWLEDGED its halt (`fn_cash_table_observe_dealing_halt`), so the
 * time between the halt being written and each table reading it is time the
 * whole Cluster stands in PENDING_ON. Riding RAKE_CONFIG_TTL_MS, that was up
 * to a minute per table - and a busy table went on starting hands for that
 * minute too.
 *
 * WHY FIVE SECONDS IS AFFORDABLE, against the database's CPU budget:
 *   - WHO: only a cash table with a `cluster_id`, the only population the
 *     column is ever written for, and at this rate only while that table is
 *     halted or its Cluster has `lightning_enabled` (only such a Cluster can
 *     be halted). Any other Cluster table polls once a minute
 *     (DEALING_HALT_SLOW_TTL_MS); tournament tables and cash tables outside a
 *     Cluster make no extra request at all.
 *   - WHAT: one select of two columns by primary key. No join, no second
 *     statement, and the SAME single writer (`applyDealingHaltFromRow`) as
 *     the rule re-read, so the two can never disagree.
 *   - HOW OFTEN: never more than once per five seconds per table, and less
 *     when a fresher read already exists (the rule re-read and `start()` both
 *     stamp the clock). A DEALING table asks at most once per hand, inside
 *     the prepared-hand inputs and in parallel with the roster read, so it
 *     adds no latency to the deal; a parked or quiet table asks once per pass.
 *   - AGAINST WHAT IS ALREADY THERE: every pass of both loops already reads
 *     the full roster with an embedded profile. This is a strictly smaller
 *     request, on a strictly smaller population, at no higher a rate.
 * Five seconds also matches the ClusterController's own pass (CLUSTER_TICK_MS),
 * so a halt written by one pass is observed, at worst, one pass later.
 */
const DEALING_HALT_TTL_MS = 5_000;

/**
 * The halt poll's cadence for a Cluster table that is NOT halted and whose
 * Cluster does not have Lightning enabled - which cannot be halted at all.
 * The rule re-read's minute; see refreshDealingHalt.
 */
const DEALING_HALT_SLOW_TTL_MS = RAKE_CONFIG_TTL_MS;

/** A failing halt read or acknowledgement is said once a minute per table, not every pass. */
const DEALING_HALT_FAILURE_LOG_INTERVAL_MS = 60_000;
import {
  loadTable,
  loadKillSettings,
  isUndefinedColumnError,
  type KillSettingsRow,
  loadSeatedPlayers,
  logHandHistory,
  saveHandStateSnapshot,
  completeHandSnapshot,
  getActiveHandSnapshotFull,
  resumeRetainedHandSubmission,
  RetainedHandSubmissionRefusedError,
  RetainedHandSubmissionFrozenError,
  savePresenceAtPark,
  parkStoppedTimeBankCustody,
  reaskTimeBankDebit,
  loadPresenceFromPark,
  loadTimeBanksFromPark,
  type ParkedTimeBank,
  type StoppedCustodyParkOutcome,
  type UnstartedPermitAttestation,
  supabase,
  atomicCashout,
  processLeavePending,
} from '../services/supabase.js';
import {
  collectNitEnforce,
  collectNitStatus,
  type NitSeatStatus,
} from '../services/supabase/nitGame.js';
import { INSTANCE_ID } from '../services/tableLease.js';
import {
  evaluateCashSessions,
  atomicCashoutVoluntary,
  owedLeavePlaysOnInGame,
  returnOwedLightningLeaveToPool,
  setCashSessionBlindOff,
} from '../services/supabase/cashSessions.js';
import {
  announceSeatMoves,
  executePendingSeatMoves,
  pendingSeatMoves,
  seatMoveCancelledNotice,
  seatMoveNotice,
  seatMoveIsDue,
  type ExecuteSeatMovesOptions,
  SeatMoveBatchError,
  type PendingSeatMove,
  type SeatMoveOutcome,
} from '../services/supabase/seatMoves.js';
import { isMaintenanceFrozen, onMaintenanceThaw } from '../maintenance/freezeState.js';
import { feederStartWaitsForVariety } from '../services/HorseVarietyFirst.js';
import { wakeCluster } from '../cluster/ClusterController.js';
import {
  gameWideMovesPlannedGeneration,
  movesPlannedGeneration,
  noteSeatArrival,
  seatArrivalGeneration,
  tableMovesPlannedGeneration,
} from '../cluster/seatBoundarySignals.js';
import { noteCashSeatCommitted } from '../cluster/cashSeatCommittedSignal.js';
import {
  clearSeatMoveDestinationRefusal,
  isSeatMoveDestinationRefused,
  noteSeatMoveDestinationRefused,
  setOperatorFloorParkedDestination,
} from '../cluster/destinationRefusalCooldown.js';
import { ChipContinuityTracker } from './ChipContinuity.js';
import { SeatArrivalDisplay } from './SeatArrivalDisplay.js';
import {
  claimMovedPresence,
  claimTournamentMovePresence,
  depositMovedPresence,
  hasMovedPresence,
  hasTournamentMovePresence,
} from './SeatMovePresence.js';
import {
  readCashMoveArrivals,
  type CashMoveArrival,
} from '../services/supabase/cashMovePresence.js';
import { deadlineScheduler } from './DeadlineScheduler.js';
import {
  detachTableWork,
  registerTableFaultSink,
  tableCallback,
  type TableFaultSink,
} from './TableFaultBoundary.js';
import type {
  SeatPlayer,
  GameVariant,
  HandConfig,
  HandEvent,
  SeatedPlayer,
  TableInfo,
  RakeConfig,
  GameState,
} from '../types.js';
import { reportError } from '../services/errorReporter.js';
import { isMissingFunctionError } from '../lightning/rpcErrors.js';
import { RateLimitedLog } from '../lightning/RateLimitedLog.js';
import {
  ENGINE_INPUT_DEVICE_PLATFORM,
  presenceFromFsm,
  type PresenceTableReport,
} from '../lightning/LightningPresence.js';
import { subscribeBombRequests, unsubscribeBombRequests } from '../services/BombRequestBus.js';
import { logInsuranceOfferEvent } from '../services/supabase/insuranceOfferLog.js';
import type { TableStateHub } from '../transport/TableStateHub.js';
import {
  createTableStateMachine,
  createTurnStateMachine,
  type TurnFSMState,
} from './StateMachine.js';
import { headsUpButtonSeat } from './headsUpButton.js';
import { deadButtonPositions, type BlindSeats } from './deadButton.js';
import { isFixedLimitVariant } from './BettingStructure.js';
import {
  KILL_OFF,
  KillPotSchedule,
  killStakes,
  pendingKillFromHistoryRow,
  readKillSettings,
  type KillCancellation,
  type KillPotRecord,
  type KillSettings,
} from './KillPot.js';
import { HEADS_UP_SEATS } from '../config/headsUpSpec.js';
import type { StateMachine } from './StateMachine.js';
import type { TableStatus } from '../types.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  type RuntimeSettingsSnapshot,
} from './runtimeSettings/snapshot.js';
import { assertDiamondTable } from '../domain/DiamondCashBoundary.js';
import {
  DiamondCashPolicyClosedError,
  DiamondTournamentPolicyClosedError,
  type CashTablePolicyRefusal,
  type TournamentTablePolicyRefusal,
} from '../services/cashTablePlayEligibility.js';

export type EngineLeaseAuthority =
  | {
      scope: 'cash';
      closureOperationId?: string;
      verified: true;
      generation: string;
      proofDeadlineMonotonicMs: number;
    }
  | {
      scope: 'tournament';
      verified: true;
      generation: string;
      tournamentId: string;
      proofDeadlineMonotonicMs: number;
    }
  | {
      scope: 'cash';
      verified: false;
      generation: null;
      proofDeadlineMonotonicMs: null;
    }
  | {
      scope: 'tournament';
      verified: false;
      generation: null;
      tournamentId: string;
      proofDeadlineMonotonicMs: null;
    };

/**
 * Why an engine recovery event exists.  This is deliberately independent of
 * the recovery action (`event`): an injected stall can exercise the same
 * watchdog action as a real failure, but it must never become production
 * kill-rate evidence.
 */
export type EngineRecoveryEventClass = 'automatic_recovery' | 'fault_injection';

export type F06OwnReservedReconcileOutcome =
  | 'resolved'
  | 'none'
  | 'foreign'
  | 'evidence'
  | 'skipped'
  | 'unavailable';

export const AUTOMATIC_RECOVERY_EVENT_CLASS: EngineRecoveryEventClass = 'automatic_recovery';
export const FAULT_INJECTION_EVENT_CLASS: EngineRecoveryEventClass = 'fault_injection';

let leaseMonotonicNow: () => number = () => performance.now();

/** Test seam for a timer callback delayed beyond its monotonic authority. */
export function _setEngineLeaseMonotonicNowForTests(now?: () => number): void {
  leaseMonotonicNow = now ?? (() => performance.now());
}

interface TimeBankAllowance {
  extraSeconds: number;
  /** Undefined means the legacy v1 RPC did not report this entitlement. */
  unlimitedActivations?: boolean;
}

async function awaitTimeBankRpc<T>(operation: PromiseLike<T>, timeoutMs?: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return Promise.resolve(operation);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(operation),
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Time Bank Entitlement Revalidation Timed Out')),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export abstract class ServerTableEngineBase {
  private withheldInputPublication: string | null = null;
  private retainedDecisionContext: string | null = null;
  private retainedDecisionLane: HandContinuationLane | null = null;

  /** Remember only a real decision whose public capability was withheld. */
  protected publishedActionContext(allViewers = false): string | null {
    const context = this.getActionContext();
    if (context !== null && !this.handContinuation?.isUnretained()) {
      this.retainedDecisionContext = context;
      this.retainedDecisionLane = this.handContinuation ?? null;
    }
    const controller = this.handController;
    const decision = controller ? playerActionContext(controller) : null;
    if (context === null && controller && decision) this.withheldInputPublication = decision;
    else if (allViewers || !decision) this.withheldInputPublication = null;
    return context;
  }

  /** Called by this original lane's completed retention, never a timer/retry. */
  protected async publishRetainedInputReadiness(): Promise<void> {
    const withheld = this.withheldInputPublication;
    if (!withheld) return;
    if (
      !this.handController ||
      !this.running ||
      !this.isCurrentEngine() ||
      !this.lifecycleCanMutate() ||
      playerActionContext(this.handController) !== withheld
    ) {
      this.withheldInputPublication = null;
      return;
    }
    if (this.getActionContext() !== withheld) return;
    try {
      await this.broadcastCurrentState();
    } catch (error) {
      // Already retained state stays retained. A publication failure cannot
      // fail the financial lane or acknowledge an unretained action.
      reportError(error, `ServerTableEngine.${this.tableId}.input_ready_publication_failed`);
    }
  }

  public getActionContext(): string | null {
    if (this.isOriginalInputPending()) {
      this.retainedDecisionContext = null;
      this.retainedDecisionLane = null;
      return null;
    }
    const decision = this.handController ? playerActionContext(this.handController) : null;
    if (!decision) {
      this.retainedDecisionContext = null;
      this.retainedDecisionLane = null;
      return null;
    }
    const lane = this.handContinuation;
    if (lane && !lane.canAwaitRetention()) {
      this.retainedDecisionContext = null;
      this.retainedDecisionLane = null;
      return null;
    }
    if (lane?.isUnretained()) {
      // A bank/presence checkpoint does not create another betting decision.
      // Keep only a capability already observed after retention. A new actor,
      // wager, decision count or controller incarnation still has no input.
      return lane === this.retainedDecisionLane && decision === this.retainedDecisionContext
        ? decision
        : null;
    }
    return decision;
  }

  protected handContinuation: HandContinuationLane | null = null;
  private retainedCompletionBankConsumer: ((event: TimeBankEvent) => void) | null = null;
  protected pendingOriginalContinuation: PrivateHandContinuation | null = null;
  protected retainedPreparedOriginalController: HandController | null = null;
  private preparedOriginalRetentionUnconfirmed = false;
  protected retainedPublicHandState: GameState | null = null;

  protected isOriginalInputPending(): boolean {
    return (
      this.pendingOriginalContinuation !== null ||
      this.handContinuation?.isReplayingOriginal() === true
    );
  }

  /** HTTP success cannot precede the original accepted mutation's retention. */
  public async awaitActionPersistence(): Promise<void> {
    if (this.isOriginalInputPending()) throw new Error('Original Hand Is Not Actuated');
    await this.handContinuation?.awaitRetention();
  }

  /**
   * A hand built and saved under the between-hands rest is not on the felt
   * until the rest ends and it starts (hand delay, 2026-11-19): until then
   * every reader sees the rest, exactly as when the hand was built after it.
   */
  protected handPreparedUnderTheRest = false;

  protected publishedHandState(): GameState | null {
    if (this.handPreparedUnderTheRest) return null;
    return this.isOriginalInputPending() || this.handContinuation?.isUnretained()
      ? this.retainedPublicHandState
      : (this.handController?.getState() ?? null);
  }

  /**
   * Clone a continuation field without invoking structuredClone on primitives
   * (numbers, strings, booleans, null, undefined). Every object/array/Map/Set
   * still receives a full detached structuredClone (incident 1e532243).
   */
  private static cloneContinuationValue(value: unknown): unknown {
    return value !== null && typeof value === 'object' ? structuredClone(value) : value;
  }

  /**
   * Capture only the three post-dispatch accounting fields needed by
   * HandContinuationLane's second snapshot, avoiding redundant
   * disconnectStates/timeBanks/waitingForButton copies on every tournament
   * action batch (incident 1e532243).
   */
  protected captureContinuationAccounting(): {
    fields: Record<string, unknown>;
    timeBankMeta: unknown;
    timeBankDebits: unknown;
  } {
    const self = this as unknown as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    for (const k of Object.keys(self)) {
      if (k.startsWith('currentHand')) {
        fields[k] = ServerTableEngineBase.cloneContinuationValue(self[k]);
      }
    }
    return {
      fields,
      timeBankMeta: ServerTableEngineBase.cloneContinuationValue(this.timeBankMeta),
      timeBankDebits: ServerTableEngineBase.cloneContinuationValue(this.unresolvedTimeBankDebits),
    };
  }

  /** All hand-owned capture fields survive together, including future additions. */
  protected captureContinuationEngine(): Record<string, unknown> {
    const accounting = this.captureContinuationAccounting();
    const capturedAt = Date.now();
    return {
      fields: accounting.fields,
      waitingForButton: Array.from(this.waitingForButton),
      capturedAt,
      disconnectStates: this.disconnectEngine.getFsmStatesForTable(this.tableId),
      timeBankMeta: accounting.timeBankMeta,
      timeBankDebits: accounting.timeBankDebits,
      timeBanks:
        this.handController?.getState().players.map((p) => {
          const bank = this.timeBankEngine.capturePlayerForRecovery(
            this.tableId,
            p.user_id,
            capturedAt
          );
          return { userId: p.user_id, bank };
        }) ?? [],
    };
  }

  protected async retainOriginalBatch(
    original: PrivateHandContinuation['original'],
    seats: PrivateHandContinuation['seats'],
    batch: PrivateHandContinuation['batch'],
    controllerMeta?: Readonly<HandContinuationControllerMetadata>
  ): Promise<void> {
    const authority = this.getEngineLeaseAuthority();
    if (authority?.scope !== 'tournament' || !authority.verified || !authority.generation)
      throw new Error('Hand Continuation Lease Is Unproven');
    // Use pre-captured detached metadata from the synchronous capture turn so
    // live tournament action batches skip JSON.parse(batch.controller) on the
    // main thread; fall back to JSON.parse for legacy callers and recovered
    // batches (incident 1e532243 Phase 5).
    let handStarted: boolean | undefined;
    let publicState: GameState;
    if (controllerMeta) {
      handStarted = controllerMeta.handStarted;
      publicState = controllerMeta.publicState as GameState;
    } else {
      const parsedController = JSON.parse(batch.controller) as {
        handStarted?: boolean;
        state: GameState;
      };
      handStarted = parsedController.handStarted;
      publicState = { ...parsedController.state, deck: [] } as GameState;
    }
    const prepared = batch.sequence === 0 && batch.events.length === 0 && handStarted === false;
    if (prepared) this.preparedOriginalRetentionUnconfirmed = true;
    const retainCall = () =>
      retainHandContinuation(
        original,
        authority.generation,
        seats,
        batch,
        () =>
          this.lifecycleCanMutate() &&
          this.isCurrentEngine() &&
          this.handCount === Number(original.hand_number)
      );
    // Mid-hand action continuation batches (sequence >= 2) do not sit on the
    // between-hands gap critical path: route them to the 'midhand' bulkhead
    // tier so between-hands dealing/settlement/seat-move ('high') calls never
    // queue behind ~35/sec mid-hand action writes, while still beating 'normal'
    // background sweep scans (incident 1e532243 Phase 6).
    const retained =
      batch.sequence >= 2 ? runWithEventDbPriority('midhand', retainCall) : retainCall();
    this.trackWeeklyPayoutOriginalWork(retained);
    await retained;
    // State copied from these exact retained bytes, never a later controller
    // mutation still waiting behind this batch. The future deck stays private.
    this.retainedPublicHandState = publicState;
  }

  /** Positive retained bytes or a canonical claimed seq0 own this capability. */
  protected markRetainedPreparedOriginal(
    controller: HandController | null,
    original: PrivateHandContinuation['original'],
    batch: PrivateHandContinuation['batch']
  ): void {
    const permit = this.f06CurrentPermit;
    if (
      !controller ||
      this.handController !== controller ||
      !this.running ||
      !this.lifecycleCanMutate() ||
      !this.isCurrentEngine() ||
      this.handCount !== Number(original.hand_number) ||
      batch.sequence !== 0 ||
      batch.events.length !== 0 ||
      controller.getLifecyclePhase().handStarted !== false ||
      controller.serializeRecoveryState() !== batch.controller ||
      !permit ||
      permit.recoveryState() !== 'attempted' ||
      Object.entries(original).some(
        ([key, value]) => permit.binding[key as keyof typeof permit.binding] !== value
      )
    )
      throw new Error('Retained Prepared Original Is Unproven');
    this.preparedOriginalRetentionUnconfirmed = false;
    this.retainedPreparedOriginalController = controller;
    if (this.weeklyHandPause.held()) this.observeWeeklyPayoutDrain();
  }

  protected async restoreContinuationAccounting(capture: Record<string, unknown>): Promise<void> {
    if (capture.timeBankMeta instanceof Map)
      this.timeBankMeta = structuredClone(capture.timeBankMeta);
    if (capture.timeBankDebits instanceof Map) {
      for (const [id, value] of capture.timeBankDebits)
        this.unresolvedTimeBankDebits.set(id, structuredClone(value));
      if (this.unresolvedTimeBankDebits.size) {
        this.timeBankAccountingUnconfirmed = true;
        await this.resolveUnconfirmedTimeBankDebits();
        if (this.unresolvedTimeBankDebits.size)
          throw new Error('Original Time Bank Accounting Is Unproven');
      }
    }
  }

  /** Admission already proved SQL custody; this does not allocate or deal. */
  public installOriginalHandContinuation(
    original: PrivateHandContinuation,
    permit: F06HandPermit
  ): void {
    if (
      this.running ||
      this.pendingOriginalContinuation ||
      this.handController ||
      this.f06CurrentPermit ||
      original.original.table_id !== this.tableId ||
      original.original.tournament_id !== this.engineLeaseTournamentId ||
      Object.entries(original.original).some(
        ([key, value]) => permit.binding[key as keyof typeof permit.binding] !== value
      ) ||
      permit.recoveryState() !== 'attempted'
    )
      throw new Error('Hand Continuation Admission Is Unproven');
    HandController.fromRecoveryState(
      original.batch.controller,
      this.tableId,
      Number(original.original.hand_number)
    );
    this.pendingOriginalContinuation = original;
    this.f06CurrentPermit = permit;
  }

  protected tableId: string;
  protected running: boolean = false;
  /** A table-engine object is one lifecycle generation and is never restarted. */
  private terminal: boolean = false;
  private startupPolicyRefusal: Readonly<CashTablePolicyRefusal> | null = null;

  getStartupPolicyRefusal(): Readonly<CashTablePolicyRefusal> | null {
    return this.startupPolicyRefusal;
  }
  private startupTournamentPolicyRefusal: Readonly<TournamentTablePolicyRefusal> | null = null;
  /**
   * A Diamond tournament table whose arena's tournaments are closed (owner
   * decision, 2026-10-31). Published before ready=false so the manager retires
   * the table quietly instead of retrying it into the same answer.
   */
  getStartupTournamentPolicyRefusal(): Readonly<TournamentTablePolicyRefusal> | null {
    return this.startupTournamentPolicyRefusal;
  }
  /**
   * The retained-hand door refused this cash table's start from durable
   * state (RETAINED_HAND_STANDING_REFUSALS). Published before ready=false so
   * the owner holds the table instead of rebuilding it into the same answer.
   */
  private startupRetainedHandRefusal: Readonly<{ code: string; tableId: string }> | null = null;

  getStartupRetainedHandRefusal(): Readonly<{ code: string; tableId: string }> | null {
    return this.startupRetainedHandRefusal;
  }
  /** Passive first fence only; never used to authorize or schedule work. */
  private firstTerminalObservation: ReturnType<typeof leavePendingTerminalReason> | null = null;
  /**
   * The one durable teardown result for this generation. Kept after both
   * fulfillment and rejection so a late caller cannot mistake `running ===
   * false` for a teardown that never happened (or hide a teardown failure).
   */
  private teardownPromise: Promise<void> | null = null;
  /** Successful physical teardown, never inferred from the terminal fence alone. */
  private terminalTeardownComplete = false;
  /**
   * performStop reached its end: every owned writer it captured was joined
   * (resolved or rejected), the bank capture ran and process resources were
   * released. Unlike terminalTeardownComplete it does not claim that nothing
   * failed, so a transient read or snapshot write that rejected during the
   * stop does not make the stopped custody untransferable (2026-10-01).
   */
  private terminalTeardownDrained = false;
  /**
   * True only after performStop() has joined every owned writer and rejected
   * with "Stopped Original Hand Custody Is Unproven" before releasing process
   * ownership. Because teardownPromise is memoized, no same-generation retry
   * of stop() can ever resolve or release process ownership.
   */
  private stoppedWithUnprovenOriginalHandCustody = false;
  /** True only after this object has owned the process-global table resources. */
  private claimedProcessOwnership: boolean = false;
  /** One causal hand-off from an asynchronously failed dealer to its owner. */
  private restartRequiredCallback: ((reason: string) => void) | null = null;
  private restartRequiredSignalled: boolean = false;
  /**
   * Distributed ownership proof carried by this exact dealer generation.
   * `null` is reserved for isolated tests/legacy non-leased workers. Production
   * cash and tournament admission always pass an explicit authority object.
   */
  private readonly engineLeaseScope: 'cash' | 'tournament' | null;
  private readonly engineLeaseVerified: boolean;
  private readonly engineLeaseGeneration: string | null;
  private readonly engineLeaseTournamentId: string | null;
  private engineLeaseProofDeadlineMonotonicMs: number | null;
  private engineLeaseAuthorityExpired = false;
  private engineLeaseExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * ═══ READY IS NOT DEALING (2026-09-05) ═══
   *
   * `start()` resolves when the DEALING LOOP starts, which is after the table
   * has its AutoStart figure of players seated - for a one-player table that
   * is "when a second player arrives", possibly never. Every on-demand caller
   * (`ensureCashTableEngine`: GET /state, GET /actions, the WS `ensureTable`,
   * the cluster wake) wants something earlier: the engine exists, has loaded
   * its row, is configured, and can publish the waiting snapshot. That moment
   * is the FSM's `waiting` transition, and this promise settles there.
   *
   * `true`  - the engine reached `waiting` (it may still be waiting for players).
   * `false` - start() failed, or the engine was stopped/killed before it got there.
   *
   * Settled at most once; later settles are no-ops. Never rejects.
   */
  readonly ready: Promise<boolean>;
  private settleReady: (ok: boolean) => void = () => {};
  /** Bible V8 §3.1: Formal Table State Machine with entry/exit/fail conditions */
  protected tableFSM: StateMachine<TableStatus> = createTableStateMachine('empty');
  /** Bible V8 §3.2: Formal Turn State Machine — unifies timer/timebank/preaction/disconnect */
  protected turnFSM: StateMachine<TurnFSMState> = createTurnStateMachine('waiting');
  /**
   * GLOBAL HAND NUMBER of the hand currently being dealt (2026-08-18).
   *
   * This used to be a per-table counter starting at 0, which is why "Hand #196"
   * existed simultaneously on many tables — across the most recent 20,000 hands
   * there were only 7,468 distinct numbers. It now holds a value allocated from
   * the database sequence `global_hand_number_seq`, so a hand number identifies
   * exactly one hand platform-wide, forever.
   *
   * The name is kept because ~30 call sites use it to mean "which hand is
   * this"; those are all correct unchanged. Anywhere that genuinely means
   * "how many hands" uses `handsDealtThisSession` instead.
   */
  protected handCount: number = 0;

  /** How many hands this engine has dealt since it started (a COUNT, not an id). */
  protected handsDealtThisSession: number = 0;
  protected handController: HandController | null = null;

  // ── ADDITIVE (flag-gated, default OFF) — event-sourcing shadow / observability / integrity ──
  /** Cached once at construction: emit shadow events + replay-verify at hand end. Default OFF. */
  protected readonly eventShadowEnabled: boolean = process.env.EVENT_SHADOW === 'on';
  /** Cached once at construction: start/export tracing spans (endpoint gated in health.ts). Default OFF. */
  protected readonly engineMetricsEnabled: boolean = process.env.ENGINE_METRICS === 'on';
  /** Cached once at construction: feed completed hands to the anti-cheat detectors. Default OFF. */
  protected readonly integrityFeedEnabled: boolean = process.env.INTEGRITY_FEED === 'on';
  /** Per-hand shadow recorder (only constructed when eventShadowEnabled). */
  protected shadowRecorder: ShadowRecorder | null = null;
  /** Guard so HoleCardsDealt is recorded once per hand despite per-seat CARDS_DEALT events. */
  protected shadowHoleCardsRecorded: boolean = false;
  /** Per-hand tracing span (only started when engineMetricsEnabled). */
  protected handSpan: EngineSpan | null = null;
  /** Epoch ms an action was accepted — used for the act→broadcast latency histogram. */
  protected lastActionAcceptedAtMs: number = 0;
  /** Most recent sync broadcast latency captured during an action's performAction() call. */
  protected lastActionBroadcastMs: number | null = null;
  /** True while performAction() is executing synchronously so sync broadcasts don't attach to a prior action. */
  protected actionPerformanceInFlight: boolean = false;
  /** Epoch ms of the most recent internal action timing recorded directly on the engine. */
  protected lastInternalActionRecordedAtMs: number = 0;
  /** Monotonic per-table telemetry sequence number of the most recently recorded internal action. */
  protected lastActionTimingSeq: number | null = null;
  /**
   * Phase 1.1 PR-2: Authoritative state hub for native-WS delivery to clients.
   * When set, every broadcastCurrentState() publishes to the hub in parallel
   * with the legacy Supabase Realtime broadcast. Injected by the GameServer
   * at engine construction. null in unit tests / until PR-2 wiring lands.
   */
  protected hub: TableStateHub | null = null;
  protected readonly committedSeatSitOut = new Set<string>();
  protected readonly seatSitOutVersions = new WeakMap<object, number>();
  protected readonly seatSitOutPersistence = new SeatSitOutPersistence((room, event) => {
    if (
      !this.seatedPlayers.some(
        (p) => p.user_id === event.player_id && p.occupancy_id === event.occupancy_id
      )
    )
      return;
    // The committed original transition, including forced sit-outs, owns the
    // held departure. The anchor remains dealable; the hand host folds it.
    if (event.blind_off === true) {
      this.leaveHeldByClock.set(event.player_id, event.occupancy_id);
      this.chipContinuity.markBlindOff(event.player_id, true);
    } else if (!event.sitting_out) {
      this.leaveHeldByClock.delete(event.player_id);
      this.chipContinuity.markBlindOff(event.player_id, false);
    }
    this.hub?.emitEvent(room, { ...event });
  });
  protected tableInfo: TableInfo | null = null;
  protected seatedPlayers: SeatedPlayer[] = [];

  /**
   * ANONYMOUS TABLE, ON THE WIRE (review F4.3, 2026-12-08). Tell the hub whether
   * this table is anonymous and hand it the roster, so every frame it sends
   * carries a per-table alias in place of each other seat's account id
   * (transport/SeatAliasBook.ts). Called when the table row is loaded, when a
   * roster is adopted and before every state publish. Every seat alike: nothing
   * here reads whether a seat is a horse.
   */
  protected syncSeatAliases(): void {
    const hub = this.hub;
    if (!hub || !this.tableInfo || typeof hub.declareAnonymous !== 'function') return;
    const anonymous = this.tableInfo.is_anonymous === true;
    if (!anonymous && !hub.isAnonymous(this.tableId)) return;
    hub.declareAnonymous(this.tableId, anonymous);
    if (anonymous) {
      hub.registerSeatUsers(
        this.tableId,
        this.seatedPlayers.map((p) => p.user_id)
      );
    }
  }
  /**
   * The `time_bank_activated` payload as the PUBLIC `table:<id>` channel may
   * carry it (review E2, 2026-12-09). That broadcast bypasses the hub and its
   * alias book, so at an anonymous table (or before the table row is known) it
   * carries the seat's per-table alias and seat number instead of the account
   * id. Unchanged at an ordinary table. Every seat alike; never reads horse status.
   */
  protected timeBankActivationForPublicChannel<T extends { player_id?: unknown }>(
    payload: T,
    userId: string,
    seat: number | null | undefined
  ) {
    const anonymous =
      tableMayHideIdentity(this.tableInfo) || this.hub?.isAnonymous?.(this.tableId) === true;
    if (anonymous) this.syncSeatAliases();
    const alias = anonymous ? (this.hub?.publicAliasOf?.(this.tableId, userId) ?? null) : null;
    return timeBankActivationForPublicChannel(payload, { anonymous, alias, seat });
  }
  /** Taps and committed buy-ins shown before the hand boundary adopts them (SeatArrivalDisplay). */
  protected readonly seatArrivals = new SeatArrivalDisplay();
  /** Tracks busted users who explicitly rejected a rebuy in the current hand (Dan 2026-08-24). */
  protected rejectedRebuys = new Set<string>();
  /**
   * Wakes an in-flight rebuy pause the instant a busted player answers.
   *
   * REBUY-PAUSE 2026-08-27: `rejectedRebuys` shipped as a WRITE-ONLY set. The
   * whole decline chain — TablePage -> POST /reject_rebuy -> rejectRebuy() —
   * terminated in a `.add()` that nothing ever read, and the pause itself was
   * a bare `await this.sleep(5000)` with no handle. So "snap continues if they
   * click no", which is half of Dan's rule, did not exist: the table sat out
   * the full five seconds either way. This resolver is what makes the pause
   * interruptible.
   */
  private rebuyPauseWake: (() => void) | null = null;

  public async rejectRebuy(userId: string): Promise<void> {
    const tournamentId = this.tableInfo?.tournament_id;
    if (tournamentId) {
      const { data, error } = await supabase.rpc('fn_decline_tournament_rebuy', {
        p_tournament_id: tournamentId,
        p_user_id: userId,
      });
      const result = (data ?? {}) as { ok?: boolean };
      if (error || result.ok !== true) {
        throw new Error(
          `Tournament rebuy decline was not persisted: ${error?.message ?? 'database refused the decision'}`
        );
      }
    }
    this.rejectedRebuys.add(userId);
    // Snap-continue: wake the pause loop now rather than at the next poll tick.
    this.rebuyPauseWake?.();
  }

  /**
   * Dan's Rebuy Pause, waited out properly.
   *
   * Holds the deal for up to `totalMs` after a bust, and returns EARLY the
   * moment every busted seat has answered — declined (`rejectRebuy`) or
   * rebought (a seat whose stack is positive again). Both halves of Dan's rule
   * are here: the pause happens, and it ends the instant it is no longer doing
   * anything for anybody.
   *
   * HORSES ARE PLAYERS. The caller passes EVERY busted seat, horse or human.
   * The horse answers through its own input device (HorseLogic / autoRebuyHorse
   * / tryTournamentRebuys) instead of through a modal, and that landing is
   * detected here by the same stack read that detects a human's. What must not
   * differ — and what did differ until this shipped — is the table's RHYTHM:
   * a felt that stops for one seat and rolls straight on for another tells
   * every watching player which seats are horses.
   */
  protected async waitForRebuyDecisions(userIds: string[], totalMs: number): Promise<void> {
    const pending = new Set(userIds.filter(Boolean));
    if (pending.size === 0) return;
    // A decision from a PREVIOUS hand must not fast-forward this pause.
    for (const id of pending) this.rejectedRebuys.delete(id);

    const deadline = Date.now() + totalMs;
    const POLL_MS = 250;

    const drainAnswered = async (): Promise<void> => {
      for (const id of Array.from(pending)) {
        if (this.rejectedRebuys.has(id)) pending.delete(id);
      }
      if (pending.size === 0) return;
      try {
        const { data, error } = await supabase
          .from('table_seats')
          .select('user_id, stack')
          .eq('table_id', this.tableId)
          .in('user_id', Array.from(pending))
          .is('left_at', null);
        if (!error && Array.isArray(data)) {
          const stillSeatedBusted = new Set<string>();
          for (const row of data as Array<{ user_id: string; stack: number | null }>) {
            if (Number(row.stack ?? 0) <= 0) stillSeatedBusted.add(String(row.user_id));
          }
          // A seat that rebought (stack > 0) or already left the table (absent
          // from left_at IS NULL rows) has answered; never stall the felt for
          // an empty chair. On a read error, fail open and keep waiting.
          for (const id of Array.from(pending)) {
            if (!stillSeatedBusted.has(id)) pending.delete(id);
          }
        }
      } catch {
        /* A failed read must never SHORTEN the pause — fall through and wait. */
      }
      if (pending.size === 0) return;
      /* CHIP STANDARD C3 (2026-09-02): a rebuy no longer raises the seat's
         stack in the RPC - it lands as an unresolved `table_pending_addons`
         row (kind 'rebuy') that only the engine's sweep delivers, so the stack
         read above would never see a human's answer. A row for a busted seat
         IS the answer: the wallet is debited and the chips are owed to this
         seat. Count it as answered and (inside the helper) request the sweep
         that puts the chips on the felt before the next deal. An unreadable
         ledger (null) leaves the pause exactly as long as it was. */
      const inFlight = await this.usersWithPendingLedgerChips(Array.from(pending));
      if (inFlight) for (const id of inFlight) pending.delete(id);
    };

    let deadlineHit = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    const deadlineReached = new Promise<void>((resolve) => {
      deadlineTimer = this.tableTimeout(
        'rebuy_pause_deadline',
        () => {
          deadlineHit = true;
          this.rebuyPauseWake?.();
          resolve();
        },
        Math.max(0, totalMs)
      );
      (deadlineTimer as { unref?: () => void }).unref?.();
    });

    try {
      while (!deadlineHit && Date.now() < deadline) {
        await Promise.race([drainAnswered().catch(() => {}), deadlineReached]);
        if (deadlineHit || pending.size === 0) return;
        const slice = Math.min(POLL_MS, Math.max(0, deadline - Date.now()));
        if (slice <= 0) return;
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            this.rebuyPauseWake = null;
            resolve();
          };
          const timer = this.tableTimeout('rebuy_pause_poll', finish, slice);
          this.rebuyPauseWake = finish;
        });
      }
    } finally {
      if (deadlineTimer !== null) clearTimeout(deadlineTimer);
      this.rebuyPauseWake = null;
      for (const id of userIds) this.rejectedRebuys.delete(id);
    }
  }
  protected dealerSeatIndex: number = 0;
  /**
   * A button seat drawn for the FIRST hand and consumed by it.
   *
   * The first hand's button used to be `sortedSeats[0]` — the lowest occupied
   * seat. Deterministic, and on a 3-handed Spin that is a real positional edge
   * handed to whoever happened to take the low seat. Dan 2026-08-21: "BUTTON
   * RANDOMLY ASSIGNED". Null once used; rotation is unchanged from hand two on.
   */
  protected forcedFirstButtonSeat: number | null = null;
  // AUDIT FIX 2026-07-19: the button is tracked by SEAT NUMBER (not an array
  // index) so roster changes (bust/leave/join) can't move it backward, skip a
  // seat, or double-post a blind. 0 = no hand dealt yet.
  protected lastButtonSeat: number = 0;
  /**
   * The seat that posted the big blind on the last hand dealt here. Heads-up,
   * the button is derived from THIS rather than from the previous button, so
   * that no player posts the big blind twice running when a 3-handed table
   * drops to two (TDA Rule 33 -- see the dealing loop). Restored from
   * hand_history on restart alongside the button, for the same reason.
   */
  protected lastBigBlindSeat: number = 0;
  /**
   * The small blind SEAT of the last hand dealt here: the seat that posted it,
   * or the seat it was dead at, or the button itself heads-up. On a tournament
   * table of three or more the next button is THIS seat (TDA Rule 30, the dead
   * button, see deadButton.ts), so it is carried the same way lastBigBlindSeat
   * is and restored from hand_history beside it.
   */
  protected lastSmallBlindSeat: number = 0;
  protected consecutiveErrors: number = 0;

  // Bankroll Management: Track how many times a horse has re-bought at this table.
  // Max is 2 rebuys (meaning 3 total buy-ins). If they bust a 3rd time, they leave.
  protected horseRebuys: Map<string, number> = new Map();
  /**
   * BANK THE WIN (owner 2026-11-10): hands this table has completed since a
   * horse's last big pot. Absent means no big pot is being held for.
   */
  protected horseHandsSinceBigPot: Map<string, number> = new Map();

  // Bible V8 §4.2: Track players returning from sit-out who must post dead blind
  protected returningFromSitout: Set<string> = new Set();
  // AUDIT FIX 2026-07-19: new players who chose "Post BB to enter" — they post
  // only a live BB (no dead SB), unlike returningFromSitout (missed blinds).
  protected postingBBToEnter: Set<string> = new Set();

  // Bible V8 §4.2: Players waiting for BB position before they can play
  protected waitingForBB: Set<string> = new Set();

  // B2 2026-08-27 — TOURNAMENT ARRIVALS OWE A BIG BLIND, AND NOTHING COLLECTED IT.
  //
  // Every entry mechanism this engine has was switched off for tournament
  // tables: registerWaitForBB is a no-op for them, `deadBlinds` and
  // `bbOnlyPosts` were both gated on `!isTournamentTable()`. So a late
  // registrant, or a player the balancer moved in, was dealt in wherever they
  // happened to land and paid NOTHING until the blinds reached them — up to a
  // full free orbit if they landed on the seat the big blind had just passed,
  // which the seat-number-order placement in TableBalancer handed out at random.
  //
  // This set is the tournament counterpart of `postingBBToEnter`: a live big
  // blind (chip-conserving — it goes into the pot as a real bet), charged once,
  // on the arrival's first dealt hand. HandController's bbOnlyPosts handler
  // skips anyone sitting in the small or big blind that hand, so this can never
  // produce two big blinds inside one orbit. Membership survives the hand a
  // player spends in the small blind seat and is settled on the next one, which
  // is the ordinary blind cycle run backwards (SB then BB) rather than an extra
  // charge.
  protected mustPostBB: Set<string> = new Set();

  // POST-TO-ENTER RACE FIX 2026-08-27 (Dan: "the post to get dealt in
  // feature in cash games isn't working"): a brand-new joiner is only
  // REGISTERED as waiting by the dealing loop's next pass - which, mid-hand,
  // can be minutes away. Tapping Post Big Blind in that window came back
  // "Player is not waiting for BB" and the client gave up. The intent is
  // recorded HERE instead; the dealing loop applies it the moment the joiner
  // is registered, through the same postBBToEnter path (positional hold-outs
  // and the live-BB bill included). Pruned with knownPlayerIds when a seat
  // empties.
  protected pendingPostToEnter: Set<string> = new Set();

  // ═══════════════════════════════════════════════════════════════════════
  // AGREEING TO POST IS ANSWERED ONCE (Dan 2026-08-29, binding)
  //
  //   "in cash games when you click POST BB but you are IN BETWEEN THE
  //    BLINDS you get this pop up... that shouldn't happen because you
  //    already agreed to post bb... and auto post the blind then. it
  //    currently makes you hit the button again, or it simply won't deal
  //    you in at all."
  //
  // `postBBToEnter` refuses from two seats and must keep refusing them: a
  // cash player is never dealt into the small blind, and a new player never
  // takes the button. Neither may be bought, and this set does not buy them.
  //
  // What it fixes is what the refusal did to the PLAYER. The refusal threw
  // the answer away — the player stayed in `waitingForBB`, TablePage put the
  // same "Post Big Blind To Enter" button straight back on the felt, and
  // nothing anywhere remembered that they had already said yes. Tapping it
  // again from the same seat was refused again, so the only way through was
  // to keep tapping until the button happened to have moved, which is why it
  // reads as "it simply won't deal you in at all".
  //
  // A player in here has ALREADY AGREED to post. The dealing loop replays
  // that agreement, unchanged, on every pass, and it takes effect on the
  // first pass where the seat is no longer the one the small blind or the
  // button is about to reach. They are then billed one live big blind
  // through `postingBBToEnter` exactly as if they had tapped at that moment.
  //
  // Nothing here shortens the wait. It only stops the wait from costing the
  // player their answer.
  protected postBBWhenClear: Set<string> = new Set();

  // Guards restoreEntryHoldsFromSeats() to once per process. See that method
  // for why it must not run on every pass the way the sit-out restore does.
  protected entryHoldsRestored = false;

  // Bible V8 §4.2: Track every userId we've ever seen seated at this table.
  // Used by the dealing loop to detect new joiners after the engine has started
  // dealing hands. Since 2026-08-25 a new joiner does NOT wait and does not
  // post: they are released free on the same loop tick. The registration exists
  // so the two positional hold-outs can inspect the seat first — a cash player
  // is never dealt into the small blind, and never gets the button on their
  // first hand.
  protected knownPlayerIds: Set<string> = new Set();

  // Dan 2026-08-25, BINDING: "NEW PLAYERS NEVER GET THE BUTTON WHEN SITTING
  // DOWN — it skips over them and moves to the correct person." Every userId
  // that has actually been dealt at least one hand at this table. A player who
  // is not in here has never played, so the button rotation passes over them;
  // they pick it up on the following orbit like everyone else.
  protected dealtInUserIds: Set<string> = new Set();
  protected previousHandOccupants = new Map<number, string>();

  // Snapshot reason for the current deal. The button anchors advance once a hand starts.
  protected waitingForButton = new Map<number, string>();

  /**
   * THE FREE HAND (Dan 2026-11-11, binding): "IN TOURNAMENTS A PLAYER DOESN'T
   * 'WAIT FOR THE BB' - THEY ARE DEALT IN AS SOON AS THE BUTTON PASSES WITHOUT
   * POSTING. IT'S A FREE HAND."
   *
   * TOURNAMENT: the hold is read from the upcoming hand's own prediction
   * (predictBlindSeats, the ONE definition the deal uses). Exactly one seat
   * can be held: the seat the button is about to land on. The predicted
   * button is the nearest occupied seat (or last hand's small blind seat)
   * counter-clockwise of the small blind seat, so no other occupied seat lies
   * between it and the small blind, and an empty seat holds nobody. Every
   * other arrival is dealt in on this hand with no entry post and no
   * missed-blind charge (noteTournamentArrival drops any legacy debt). An
   * arrival on a naturally due blind seat posts that blind and plays.
   * Defect replaced (Nightly 20K, table 5, hand #58703578): the hold used the
   * previous hand's anchors and held a seat the button had already passed.
   *
   * CASH is unchanged (owner, 2026-11-11: "Cash entry rules remain
   * unchanged"): a moved cash seat is held from just after the previous
   * button through the previous big blind, exactly as before. A cash new
   * arrival is never button-eligible, so the cash button can skip such a seat;
   * the previous-anchor arc keeps holding it, which the prediction would not.
   */
  protected admitMovedSeats(candidates: SeatedPlayer[]): SeatedPlayer[] {
    this.waitingForButton.clear();
    if (candidates.length <= 2) return candidates;
    let inHold: (seat: number) => boolean;
    if (this.isTournamentTable()) {
      const predicted = this.predictBlindSeats(candidates);
      const button = predicted?.button ?? 0;
      if (button <= 0 || button === predicted?.smallBlindSeat) return candidates;
      inHold = (seat) => seat === button;
    } else {
      const button = this.lastButtonSeat;
      const bb = this.lastBigBlindSeat;
      if (button <= 0 || bb <= 0 || button === bb) return candidates;
      inHold = (seat) => (button < bb ? seat > button && seat <= bb : seat > button || seat <= bb);
    }
    const admitted = candidates.filter((p) => {
      const seat = p.seat_number;
      if (!inHold(seat)) return true;
      const held = this.isTournamentTable()
        ? this.previousHandOccupants.size > 0 && this.previousHandOccupants.get(seat) !== p.user_id
        : p.entry_hold === 'moved';
      if (held) this.waitingForButton.set(seat, p.user_id);
      return !held;
    });
    /* A HOLD THAT STOPS THE TABLE RELEASES ITSELF (#10741, 2026-11-13).
       The moved-seat hold keeps a seat out until the button passes it, so it
       never comes in behind blinds already posted. But the button only moves
       when a hand is dealt. A cash table whose deal minimum is its full ring
       (FLO8 .25/.50 Madness: six of six) cannot deal while any seat is held,
       so the hold could never end: Main 1 sat with six funded, sat-in horses
       from 00:55 to past 18:00 Chicago, Mains 3 and 4 from 04:21 and 04:11.
       When the hold is the only reason the table falls below its minimum,
       nothing is being dealt and there is no blind to come in behind: every
       seat enters the same hand and that hand posts by position, exactly as
       releaseWaitersNoBlindCanReach does for a big-blind wait. A tournament
       table's minimum is two, which this hold never stops. */
    if (
      !this.isTournamentTable() &&
      admitted.length < this.minPlayersToDeal() &&
      candidates.length >= this.minPlayersToDeal()
    ) {
      this.waitingForButton.clear();
      return candidates;
    }
    return admitted;
  }

  // Guard for the dealing loop's first iteration. On the first pass — whether
  // this is a cold start or a crash-recovery resume — every currently-seated
  // player is treated as an initial/existing player and is NOT flagged as
  // waiting-for-BB. Flagging only begins on iteration two and onward.
  protected dealingLoopFirstIteration: boolean = true;

  // Bible V8 §6.17: Admin pause/maintenance lock — prevents new hands from starting
  protected adminPauseLock: boolean = false;
  protected operatorFloorPaused = false;
  /**
   * True only when the last floor read SUCCEEDED and named an operator hold
   * (2026-10-12). operatorFloorPaused is also raised when the read fails,
   * which is "could not tell", never an operator's decision (CLAUDE.md 10.86).
   */
  private operatorFloorHoldRead = false;
  protected readonly operatorClosureOnlyId: string | null;
  private operatorFloorReadSequence = 0;
  private preparedOperatorFloor: Promise<void> | null = null;
  protected operatorCloseRequest: {
    operation_id: string;
    actor_id: string;
    reason: string;
  } | null = null;

  /**
   * Overlap the pure read-only `fn_ca_operator_floor_state` RPC with
   * `prepareNextHand()` so it never adds a serial PostgREST round trip to
   * every hand (incident 1e532243). Consumed once by
   * `passOperatorFloorBoundary()`.
   */
  protected startPreparedOperatorFloor(wrap?: <T>(work: Promise<T>) => Promise<T>): void {
    const raw = this.refreshOperatorFloor();
    const work = wrap ? wrap(raw) : raw;
    // Observed by passOperatorFloorBoundary(); prevent unhandled rejection if
    // an earlier guard exits the iteration before the boundary is reached.
    work.catch(() => undefined);
    this.preparedOperatorFloor = work;
  }

  protected clearPreparedOperatorFloor(): void {
    this.preparedOperatorFloor = null;
  }

  protected consumePreparedOperatorFloor(): Promise<void> | null {
    const prepared = this.preparedOperatorFloor;
    this.preparedOperatorFloor = null;
    return prepared;
  }

  /** Called by this table's existing boundary, never a second floor sweeper. */
  public async refreshOperatorFloor(): Promise<void> {
    const sequence = (this.operatorFloorReadSequence = (this.operatorFloorReadSequence ?? 0) + 1);
    const { data, error } = await supabase.rpc('fn_ca_operator_floor_state', {
      p_table_id: this.tableId,
    });
    if (sequence !== this.operatorFloorReadSequence) return;
    if (error || !data || typeof data !== 'object') {
      this.operatorFloorPaused = true;
      this.operatorFloorHoldRead = false;
      throw new Error('operator_floor_state_unknown');
    }
    this.operatorFloorHoldRead = Boolean(data.hold);
    this.operatorCloseRequest = data.close ?? null;
    const paused = Boolean(this.operatorClosureOnlyId || data.hold || this.operatorCloseRequest);
    const entryParked = Boolean(
      this.operatorClosureOnlyId || this.operatorCloseRequest || data.hold?.mode === 'park'
    );
    if (!this.isTournamentTable()) {
      setOperatorFloorParkedDestination(this.tableId, entryParked, this.tableInfo?.cluster_id);
    }
    const wasPaused = this.operatorFloorPaused;
    this.operatorFloorPaused = paused;
    if (paused !== wasPaused && (paused || (!this.isNextHandPaused() && !this.handForHandPaused))) {
      this.hub?.emitEvent(this.tableId, {
        type: paused ? 'table_paused' : 'table_resumed',
        table_id: this.tableId,
        reason: data.close?.reason ?? data.hold?.reason ?? null,
        timestamp: Date.now(),
      });
    }
  }

  protected async closeOperatorCashAtBoundary(): Promise<void> {
    if (!this.operatorCloseRequest) return;
    throw new Error('operator_cash_close_owner_unavailable');
  }

  protected async passOperatorFloorBoundary(): Promise<boolean> {
    const prepared = this.consumePreparedOperatorFloor();
    await (prepared ?? this.refreshOperatorFloor());
    if (!this.operatorFloorPaused) return false;
    this.markProgress();
    if (
      this.operatorClosureOnlyId &&
      this.operatorCloseRequest?.operation_id !== this.operatorClosureOnlyId
    )
      throw new Error('operator_cash_close_authority_changed');
    if (
      this.operatorCloseRequest &&
      this.weeklyPayoutPauseOwners.size === 0 &&
      !this.maintenancePaused &&
      this.isBetweenHands()
    ) {
      await this.closeOperatorCashAtBoundary();
    }
    return true;
  }

  /**
   * Wall-clock instant before which this table must not deal (2026-08-21).
   *
   * pauseAfterHand() pauses AFTER the current hand, which is right for
   * hand-for-hand and breaks but cannot protect the FIRST deal — and the
   * first deal is exactly what the Spin reveal needs held, or cards land
   * underneath a spinning wheel.
   */
  protected dealHoldUntilMs: number = 0;

  /** Hold dealing until `atMs`. Only ever extends the hold, never shortens it. */
  /**
   * Seed the first hand's button. Ignored if that seat is not occupied when
   * the hand actually starts, so a player leaving between the draw and the
   * deal degrades to normal rotation rather than stranding the button on an
   * empty seat.
   */
  /**
   * The seat numbers currently holding a player, ascending.
   *
   * Exposed so the tournament layer can DRAW a button without reaching into
   * engine internals — the alternative was re-querying table_seats, which
   * would have been a second source of truth for who is sitting where.
   */
  public getOccupiedSeatNumbers(): number[] {
    return (this.seatedPlayers ?? [])
      .map((p) => Number(p.seat_number))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);
  }

  public setFirstButtonSeat(seat: number): void {
    this.forcedFirstButtonSeat = Number.isFinite(seat) && seat > 0 ? Math.floor(seat) : null;
  }

  public holdDealingUntil(atMs: number): void {
    if (atMs > this.dealHoldUntilMs) this.dealHoldUntilMs = atMs;
  }

  /**
   * Give back a hold placed for exactly `atMs` (2026-10-04).
   *
   * The hold only ever extends, which is right while its deadline stands. An
   * add-on break begun inside the maintenance freeze holds for a deadline the
   * thaw then moves; the manager withdraws that break and must take its hold
   * with it, or the table waits out a break that is not running. Only the
   * deadline still in force is released, so a later hold placed by another
   * authority is never shortened.
   */
  public releaseDealingHold(atMs: number): void {
    if (atMs > 0 && this.dealHoldUntilMs === atMs) this.dealHoldUntilMs = 0;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  MYSTERY BOUNTY REVEAL GATE (Dan sections 21-26, 61-65)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * "When an award is reserved, the affected table enters a reveal state.
   * During it: no dealer button move, no next hand, no blinds or antes
   * posted, no player action timers. Only the reveal timeout runs."
   *
   * WHY THIS IS NOT `holdDealingUntil()`. The hold is a DEADLINE — a wall
   * clock the loop compares itself against. That is right for the spin
   * wheel, which is one fixed-length animation. It is wrong here, because
   * section 25/64 is a COUNT, not a duration: the button may not move until
   * the QUEUE IS EMPTY, and three knockouts in one hand are three reveals
   * one after another. Timer arithmetic that tried to express "however long
   * three chests take" would be wrong the first time a reveal ran slow, and
   * a table that deals underneath a live chest has moved the button during
   * a reveal — the exact thing sections 25 and 64 forbid.
   *
   * So this is a SET of open awards, and dealing resumes when it empties.
   *
   * EVERY ENTRY STILL CARRIES A DEADLINE, because a set that only empties on
   * a call is a set that a crashed settle path leaves full forever, and a
   * wedged table is worse than a missed animation. `hasOpenBountyReveal()`
   * prunes expired entries on every read, so the gate is self-healing: the
   * worst case is that the table resumes on its own a few seconds after the
   * reveal should have ended.
   *
   * ONLY THIS TABLE STOPS (sections 22 and 61). This state lives on one
   * engine instance. The tournament clock, the blind-level clock and every
   * other table run from the TournamentManager and never consult it.
   *
   * ACTION TIMERS: there is nothing to cancel. The gate is checked in the
   * dealing loop BEFORE `dealHand()`, so no hand exists while it is closed
   * and therefore no player is on the clock. A knockout detected while the
   * next hand is already in progress holds from the next hand boundary —
   * which is also section 23's end-of-hand order (settle, THEN reveal).
   */
  private bountyRevealHolds: Map<string, number> = new Map();

  /** Open a reveal gate. `deadlineMs` is an absolute epoch-ms failsafe. */
  public beginBountyReveal(awardId: string, deadlineMs: number): void {
    const id = String(awardId ?? '').trim();
    if (!id) return;
    const prev = this.bountyRevealHolds.get(id) ?? 0;
    // Monotonic, like holdDealingUntil: a second reserve of the same award
    // (an idempotent re-sweep) may extend the gate but never shorten it.
    this.bountyRevealHolds.set(id, Math.max(prev, deadlineMs));
  }

  /** Close one award's gate. Safe to call for an award that never opened. */
  public endBountyReveal(awardId: string): void {
    this.bountyRevealHolds.delete(String(awardId ?? '').trim());
  }

  /** How many reveals are still holding this table. Prunes expired entries. */
  public openBountyRevealCount(): number {
    const now = Date.now();
    for (const [id, deadline] of this.bountyRevealHolds) {
      if (deadline <= now) this.bountyRevealHolds.delete(id);
    }
    return this.bountyRevealHolds.size;
  }

  /** True while this table must not deal, post blinds, or move the button. */
  public hasOpenBountyReveal(): boolean {
    return this.openBountyRevealCount() > 0;
  }
  protected maintenanceLock: boolean = false;

  // FIX 143: Bible V8 §7.12: Deferred sit-out — can't fold mid-hand
  // Players who request sit-out during an active hand are queued here.
  // The sit-out is applied AFTER the current hand completes in postHandTasks().
  protected pendingSitOut: Set<string> = new Set();

  // Pending add-on chips: queued during active hand, processed in postHandTasks.
  // If a player wins a pot and their stack + add-on exceeds max buy-in,
  // the add-on is reduced or canceled. Map<userId, requestedAmount>.
  protected pendingAddOns: Map<string, number> = new Map();
  /**
   * Between-hands direct top-ups that write table_seats.stack (2026-11-09).
   * Settlement reads the committed stacks beside the post-commit envelope and
   * uses that read only when no such top-up overlapped it (one in flight when
   * it was sent, or one started after); otherwise it reads again after the
   * envelope, as before. Process-local; no money or row depends on it.
   */
  protected directSeatCreditsInFlight = 0;
  protected directSeatCreditEpoch = 0;
  /** This engine applied the table's last post-commit envelope itself. */
  protected envelopeChainApplied = false;
  /** A cash hand's recount, still running after the next deal (Settlement step 15). */
  protected tableUnlockTail: Promise<void> | null = null;
  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  MID-HAND DIAMOND TOP-UPS ARE AN INTENT, NOT A DEBIT
   * ═══════════════════════════════════════════════════════════════════════
   *
   * The chip lane takes the money at request time and lands the chips at the
   * end of the hand, through the durable `table_pending_addons` ledger. A
   * Diamond seat cannot do that, and the reason is a constraint rather than a
   * preference: the deferred trigger `zzz_diamond_seat_keeps_custody` requires
   * a Diamond seat's `stack` to EQUAL its custody balance at every COMMIT. A
   * reservation made now and applied later is a committed state where the two
   * disagree, so there is no ordering of the chip lane's two steps that this
   * arena permits.
   *
   * The alternative to a debit is an INTENT: nothing moves until the hand
   * ends, and then the whole top-up happens in the one transaction the
   * constraint does allow, through `fn_poker_diamond_top_up` - the door that
   * already exists and is already certified.
   *
   * WHAT THE PLAYER GIVES UP, stated plainly because they are told it too: the
   * chip lane guarantees the money is committed the moment they tap. This
   * guarantees only that it will be attempted the moment the hand ends, so a
   * player who spends those Diamonds elsewhere in the intervening thirty
   * seconds gets an honest refusal instead. That is a narrower promise, and it
   * is the widest one this constraint leaves; the chip lane's promise is not
   * as wide as it looks either, since it re-sizes at landing and refunds the
   * difference when the pot has moved the stack.
   *
   * KEYED BY REQUEST ID, not by user, so a retry of the same tap overwrites
   * itself and two genuine taps both count. The id is the same uuidv5 the
   * between-hands path derives, so the SQL door de-duplicates a replay of the
   * landing itself.
   *
   * MEMORY ONLY, deliberately. An intent lost to an engine restart costs the
   * player nothing, because nothing was taken; a DEBIT lost to a restart is
   * the failure mode the durable chip ledger exists to prevent. There is
   * nothing here worth making durable.
   */
  protected diamondTopUpIntents: Map<string, { userId: string; amount: number }> = new Map();
  /**
   * A2: does the durable `table_pending_addons` ledger need a sweep?
   *
   * Starts true so a freshly started engine always checks once for rows a dead
   * predecessor left behind. Set true again whenever a mid-hand add-on is
   * debited or a resolve fails; cleared only after a sweep that leaves zero
   * unresolved rows. This keeps the steady-state cost at zero extra queries per
   * hand while making it impossible for an open row to be forgotten.
   */
  protected pendingAddOnSweepNeeded = true;
  /**
   * When this engine last took each player back from a sit-out. Read by
   * `restoreSitOutsFromSeats` so a roster row from before that moment cannot
   * sit them out again. Cleared when the engine itself sits the player out.
   */
  protected returnedFromSitOutAtMs: Map<string, number> = new Map();
  /**
   * CHIP STANDARD C3 (2026-09-02): a sweep request counter beside the flag.
   *
   * The flag alone had a losing race once rows could arrive from OUTSIDE the
   * engine. `atomic_table_rebuy` no longer touches `table_seats.stack`; the
   * browser's bust rebuy lands as a `table_pending_addons` row (kind 'rebuy')
   * that only `processPendingAddOns` delivers. Settlement step 8e and the
   * rebuy pause run concurrently: if 8e read the ledger BEFORE the row
   * committed and the pause read it after, the pause set the flag true and
   * 8e's late continuation set it false again - the row was forgotten until
   * the next engine start, and standUpBustedCashPlayers released the seat
   * meanwhile (resolve_pending_addon then refunds the wallet, so the player
   * paid, was stood up, and got a refund instead of a seat).
   *
   * A sweep now captures this counter when it starts and clears the flag only
   * if nobody asked for another sweep while it was running.
   */
  protected pendingAddOnSweepGen = 0;

  /** Ask for a ledger sweep before the next deal. Safe from any concurrent path. */
  protected requestPendingAddOnSweep(): void {
    this.pendingAddOnSweepNeeded = true;
    this.pendingAddOnSweepGen++;
  }

  /**
   * AN IDLE TABLE FINDS THE CHIPS IT OWES (launch audit 2026-10-05).
   *
   * A browser rebuy is only a `table_pending_addons` row; the wallet is
   * already debited. The engine reads that ledger only when the sweep flag is
   * up, and nothing raised it for a row written from outside this process
   * unless the seat was BROKE (the rebuy pause and the stand-up sweep ask
   * about broke seats only). A row for a seat with chips was therefore found
   * at the next hand commit, and a table that is not dealing has none:
   * production row 8ba60255 sat 36 minutes with the wallet debited and
   * nothing on the felt, until the hourly restart's first pass.
   *
   * The wait loop is where a table that is not dealing lives, so that is
   * where the question is asked: one indexed read per pass for the seated
   * roster, skipped when a sweep is already requested. A hit raises the flag
   * (inside the helper) and `processPendingAddOns`, called right after,
   * delivers or refunds in this same pass. An unreadable ledger changes
   * nothing; the next pass asks again.
   */
  protected async findLedgerChipsOwedWhileWaiting(): Promise<void> {
    if (this.pendingAddOnSweepNeeded) return;
    const seated = (this.seatedPlayers ?? []).map((p) => p.user_id);
    if (seated.length === 0) return;
    await this.usersWithPendingLedgerChips(seated);
  }

  /**
   * Which of `userIds` have money in flight on the durable ledger for this
   * table - an unresolved `table_pending_addons` row of ANY kind (a mid-hand
   * add-on or a bust rebuy). A hit also requests a sweep so the chips are on
   * the felt before the next deal. Returns null when the ledger could not be
   * read, so callers decide their own fail-open direction (the rebuy pause
   * must not shorten on an unreadable ledger; the stand-up must not release a
   * seat on one).
   */
  protected async usersWithPendingLedgerChips(userIds: string[]): Promise<Set<string> | null> {
    const ids = userIds.filter(Boolean);
    if (ids.length === 0) return new Set();
    try {
      const { data, error } = await supabase
        .from('table_pending_addons')
        .select('user_id')
        .eq('table_id', this.tableId)
        .in('user_id', ids)
        .is('resolved_at', null);
      if (error) return null;
      const hit = new Set<string>();
      for (const row of (data ?? []) as Array<{ user_id: string }>) hit.add(String(row.user_id));
      if (hit.size > 0) this.requestPendingAddOnSweep();
      return hit;
    } catch {
      return null;
    }
  }
  /** C15: minimum gap between persisted hand snapshots, per table. */
  protected static readonly SNAPSHOT_MIN_INTERVAL_MS = 1000;
  protected lastSnapshotAtMs = 0;
  protected snapshotDirty = false;
  protected snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  /** The exact snapshot writer currently owned by this engine generation. */
  protected snapshotFlushPromise: Promise<void> | null = null;

  /**
   * CROSS-INSTANCE OWNERSHIP (2026-08-22).
   * tableId -> the engine instance currently authoritative for that table.
   * DeadlineScheduler and PreciseActionTimer are process-global and keyed by
   * tableId ONLY, while GameServer routinely lets an old engine's async stop()
   * overlap construction of its replacement (zombie reaper and lease-lost
   * paths both do `void engine.stop()` then rebuild within one 5s sweep).
   * Without ownership checks the OLD instance's teardown cancels the NEW
   * instance's heartbeat and turn deadlines on the shared scheduler — the
   * table then permanently loses its watchdog and every stall lasts forever.
   * Every teardown path that touches a shared resource must check ownership.
   */
  private static liveEngines = new Map<string, ServerTableEngineBase>();
  /** Read-only absence proof; a manager must separately join all accepted writers. */
  static hasProcessEngineForTable(tableId: string): boolean {
    return ServerTableEngineBase.liveEngines.has(tableId);
  }

  private static claimCurrentEngine(tableId: string, engine: ServerTableEngineBase): boolean {
    const incumbent = ServerTableEngineBase.liveEngines.get(tableId);
    if (incumbent && incumbent !== engine) return false;
    ServerTableEngineBase.liveEngines.set(tableId, engine);
    return true;
  }

  protected static isCurrentEngineFor(tableId: string, engine: ServerTableEngineBase): boolean {
    return ServerTableEngineBase.liveEngines.get(tableId) === engine;
  }

  private static releaseCurrentEngine(tableId: string, engine: ServerTableEngineBase): void {
    if (ServerTableEngineBase.liveEngines.get(tableId) === engine) {
      ServerTableEngineBase.liveEngines.delete(tableId);
    }
  }

  /** Is this instance still the authoritative engine for its table? */
  protected isCurrentEngine(): boolean {
    return ServerTableEngineBase.isCurrentEngineFor(this.tableId, this);
  }

  /** Claim shared scheduler identity without ever evicting a live generation. */
  private claimProcessOwnership(): boolean {
    const claimed = ServerTableEngineBase.claimCurrentEngine(this.tableId, this);
    if (claimed) {
      this.claimedProcessOwnership = true;
      // Shared-scheduler callbacks for this tableId (turn clocks, heartbeat,
      // insurance, run it twice, breaks) are contained to this generation.
      this.releaseTableFaultSink ??= registerTableFaultSink(this.tableFaultSink);
    }
    return claimed;
  }

  private engineLeaseAuthorityIsCurrent(): boolean {
    /* An absent/unverified authority exists only for isolated dependency-
       injected unit/E2E harnesses. GameServer and TournamentManager never
       construct this shape in production. */
    if (!this.engineLeaseScope || !this.engineLeaseVerified) return true;
    return (
      !this.engineLeaseAuthorityExpired &&
      this.engineLeaseProofDeadlineMonotonicMs !== null &&
      Number.isFinite(this.engineLeaseProofDeadlineMonotonicMs) &&
      leaseMonotonicNow() < this.engineLeaseProofDeadlineMonotonicMs
    );
  }

  private clearEngineLeaseExpiryTimer(): void {
    if (!this.engineLeaseExpiryTimer) return;
    clearTimeout(this.engineLeaseExpiryTimer);
    this.engineLeaseExpiryTimer = null;
  }

  private armEngineLeaseExpiryTimer(): void {
    this.clearEngineLeaseExpiryTimer();
    if (!this.engineLeaseScope || !this.engineLeaseVerified || this.engineLeaseAuthorityExpired) {
      return;
    }
    const deadline = this.engineLeaseProofDeadlineMonotonicMs;
    if (deadline === null || !Number.isFinite(deadline)) {
      this.expireEngineLeaseAuthority();
      return;
    }
    const delayMs = deadline - leaseMonotonicNow();
    if (delayMs <= 0) {
      this.expireEngineLeaseAuthority();
      return;
    }
    this.engineLeaseExpiryTimer = this.tableTimeout(
      'engine_lease_expiry',
      () => {
        this.engineLeaseExpiryTimer = null;
        /* Timers may wake early. Re-read the monotonic deadline rather than
         converting scheduler jitter into a false ownership loss. */
        if (this.engineLeaseAuthorityIsCurrent()) {
          this.armEngineLeaseExpiryTimer();
          return;
        }
        this.expireEngineLeaseAuthority();
      },
      Math.ceil(delayMs)
    );
    this.engineLeaseExpiryTimer.unref?.();
  }

  private expireEngineLeaseAuthority(): void {
    if (!this.engineLeaseScope || !this.engineLeaseVerified || this.engineLeaseAuthorityExpired) {
      return;
    }
    this.engineLeaseAuthorityExpired = true;
    this.clearEngineLeaseExpiryTimer();
    this.killForRestart(`${this.engineLeaseScope}_lease_proof_expired`);
  }

  /**
   * Extend this exact dealer's proof. Scope and generation are immutable;
   * heartbeat success may move only the conservative monotonic deadline.
   */
  renewEngineLeaseProof(authority: EngineLeaseAuthority): boolean {
    if (
      !this.engineLeaseScope ||
      !this.engineLeaseVerified ||
      !authority.verified ||
      this.engineLeaseScope !== authority.scope ||
      (this.engineLeaseGeneration ?? '').toLowerCase() !==
        (authority.generation ?? '').toLowerCase() ||
      (this.engineLeaseTournamentId ?? '').toLowerCase() !==
        (authority.scope === 'tournament' ? authority.tournamentId : '').toLowerCase() ||
      this.engineLeaseAuthorityExpired ||
      !this.hasCurrentEngineLeaseAuthority() ||
      !Number.isFinite(authority.proofDeadlineMonotonicMs) ||
      leaseMonotonicNow() >= authority.proofDeadlineMonotonicMs
    ) {
      return false;
    }
    /* Concurrent renewal callers can complete out of order during a shutdown
       handoff. Every accepted deadline is independently conservative, so keep
       the greatest one and never let an older response shorten current proof. */
    this.engineLeaseProofDeadlineMonotonicMs = Math.max(
      this.engineLeaseProofDeadlineMonotonicMs ?? Number.NEGATIVE_INFINITY,
      authority.proofDeadlineMonotonicMs
    );
    if (this.running) this.armEngineLeaseExpiryTimer();
    return true;
  }

  /**
   * A retained F06/seat-move source may outlive its dealer proof. It needs no
   * renewal after successful physical teardown, but remains the same retired
   * object: this proof authorizes neither dealing nor financial disposition.
   * Recheck owned work because stopped custody can accept an exact move replay.
   */
  isTerminalDrainedForTournamentLease(tableId: string, authority: EngineLeaseAuthority): boolean {
    return (
      this.hasTerminalTournamentLeaseIdentity(tableId, authority) &&
      this.tournamentMoveOperations.size === 0
    );
  }

  /**
   * An accepted F06 replay belongs to the current manager, not the retired
   * dealer's expired gameplay proof. Keep renewing the manager while this
   * exact barrier drains. This does not renew the dealer, certify a drained
   * stop, admit another operation, or change the replay's own custody checks.
   */
  isTerminalF06MovementForTournamentLease(
    tableId: string,
    authority: EngineLeaseAuthority
  ): boolean {
    return (
      this.hasTerminalTournamentLeaseIdentity(tableId, authority) &&
      this.tournamentMoveOperations.size > 0 &&
      this.tournamentMoveOperations.size === this.f06StoppedMoveOperations.size &&
      [...this.tournamentMoveOperations].every((operation) =>
        this.f06StoppedMoveOperations.has(operation)
      )
    );
  }

  /**
   * A FENCED DEALER ITS MANAGER IS REPLACING NEEDS NO RENEWED PROOF
   * (2026-09-25, release 778075b4).
   *
   * The zombie watchdog kills a tournament table with
   * `fenceForEngineLeaseLoss('tournament_table_zombie', true)`: the fence
   * expires this dealer's proof, marks it terminal, and signals the owning
   * manager, whose identity-CAS replacement then stops it and installs a
   * fresh generation. Between the fence and the end of that stop this object
   * is terminal, not running, cannot mutate (`lifecycleCanMutate` is false on
   * both counts) and cannot renew (`renewEngineLeaseProof` refuses an expired
   * proof by design). The manager's renewal pass used to ask it to renew
   * anyway, take the refusal as a lost tournament lease, and fence every
   * sibling table: one zombie kill at 19:54:05 UTC and one at 20:15:20 UTC
   * quarantined 17 managers. This is the read-only identity the manager
   * consults instead: the same table, the same tournament lease generation,
   * fenced and stopped, with no claim about teardown completion (that is
   * `isTerminalDrainedForTournamentLease`), no claim about custody, and no
   * authority to deal. The manager combines it with its own replacement
   * bookkeeping; an engine nobody is replacing still fences the tournament.
   */
  isTerminalFencedForTournamentLease(tableId: string, authority: EngineLeaseAuthority): boolean {
    return this.terminal && !this.running && this.hasTournamentLeaseIdentity(tableId, authority);
  }

  private hasTerminalTournamentLeaseIdentity(
    tableId: string,
    authority: EngineLeaseAuthority
  ): boolean {
    return (
      this.terminalTeardownComplete &&
      this.terminal &&
      !this.running &&
      !ServerTableEngineBase.liveEngines.has(this.tableId) &&
      this.dealingLoopPromise === null &&
      this.settlementInFlight.size === 0 &&
      this.postHandTasksPromise === null &&
      this.readContinuationTasks.size === 0 &&
      this.snapshotFlushPromise === null &&
      this.handController === null &&
      this.hasTournamentLeaseIdentity(tableId, authority)
    );
  }

  /** The same table under the same live tournament lease generation, nothing more. */
  private hasTournamentLeaseIdentity(tableId: string, authority: EngineLeaseAuthority): boolean {
    return (
      this.tableId === tableId &&
      this.engineLeaseScope === 'tournament' &&
      this.engineLeaseVerified &&
      authority.scope === 'tournament' &&
      authority.verified &&
      (this.engineLeaseGeneration ?? '').toLowerCase() === authority.generation.toLowerCase() &&
      (this.engineLeaseTournamentId ?? '').toLowerCase() === authority.tournamentId.toLowerCase() &&
      Number.isFinite(authority.proofDeadlineMonotonicMs) &&
      leaseMonotonicNow() < authority.proofDeadlineMonotonicMs
    );
  }

  /** The exact positive-proof predicate, shared with read-only refusal diagnostics. */
  drainedF06IdentityRefusal(tableId: string, tournamentId: string, generation: string) {
    const lifecycle = this.f06TableLifecycle ?? this.f06MovementAdmission?.receipt.lifecycle;
    if (!lifecycle) return 'lifecycle_missing' as const;
    if (!/^[1-9][0-9]{0,18}$/.test(lifecycle)) return 'lifecycle_invalid' as const;
    if (!this.terminalTeardownComplete) return 'teardown_incomplete' as const;
    if (!this.terminal) return 'not_terminal' as const;
    if (this.running) return 'running' as const;
    if (this.tableId !== tableId) return 'table_id_mismatch' as const;
    if (ServerTableEngineBase.liveEngines.has(tableId)) return 'live_engine_registered' as const;
    if (this.dealingLoopPromise !== null) return 'dealing_loop_pending' as const;
    if (this.settlementInFlight.size !== 0) return 'settlement_pending' as const;
    if (this.postHandTasksPromise !== null) return 'post_hand_tasks_pending' as const;
    if (this.tournamentMoveOperations.size !== 0) return 'tournament_move_pending' as const;
    if (this.tournamentMoveOperationByOwner.size !== 0)
      return 'tournament_move_owner_pending' as const;
    if (this.readContinuationTasks.size !== 0) return 'read_continuation_pending' as const;
    if (this.snapshotFlushPromise !== null) return 'snapshot_flush_pending' as const;
    if (this.handController !== null) return 'hand_controller_retained' as const;
    if (this.terminalBoundaryPendingGenerations.size !== 0)
      return 'terminal_boundary_pending' as const;
    if (this.f06RecoveryInFlight) return 'recovery_pending' as const;
    if (this.presenceSavePending !== 0) return 'presence_save_pending' as const;
    if (this.timeBankAccountingPending.size !== 0) return 'time_bank_accounting_pending' as const;
    if (this.entryHoldWriteChains.size !== 0) return 'entry_hold_write_pending' as const;
    if (this.timeBankAccountingUnconfirmed) return 'time_bank_accounting_unconfirmed' as const;
    if (this.timeBankEngine.hasPlayerBanksForTable(tableId))
      return 'live_time_banks_retained' as const;
    if (Object.keys(this.disconnectEngine.getFsmStatesForTable(tableId)).length !== 0)
      return 'disconnect_states_retained' as const;
    if (this.engineLeaseScope !== 'tournament') return 'lease_scope_mismatch' as const;
    if (!this.engineLeaseVerified) return 'lease_unverified' as const;
    if (this.engineLeaseTournamentId !== tournamentId) return 'tournament_id_mismatch' as const;
    if (this.engineLeaseGeneration !== generation) return 'generation_mismatch' as const;
    if (!this.f06PreparationDrained()) return 'hand_preparation_pending' as const;
    return null;
  }

  /** Positive physical custody proof. It grants no lease or hand outcome. */
  captureDrainedF06Identity(tableId: string, tournamentId: string, generation: string) {
    if (this.drainedF06IdentityRefusal(tableId, tournamentId, generation) !== null) return null;
    const lifecycle = (this.f06TableLifecycle ?? this.f06MovementAdmission?.receipt.lifecycle)!;
    return Object.freeze({
      table_id: tableId,
      engine_id: this.lifecycleDiagnostics.instanceId,
      allocation_epoch: this.f06AllocationEpoch,
      lifecycle,
      permit: this.getF06RetainedPermit(),
      bank_custody: {
        hand_number: this.handCount,
        ...(this.stoppedTimeBankCustody && !this.stoppedTimeBankCustodyTransferred
          ? {
              stopped_capture: {
                kind: 'mtt_pre_disposal_bank_v1',
                table_id: tableId,
                engine_id: this.lifecycleDiagnostics.instanceId,
                tournament_id: tournamentId,
                generation,
                lifecycle,
                accounting: 'acknowledged',
                ...(this.stoppedTimeBankCustody.cancelledPreparation
                  ? {
                      [this.stoppedTimeBankCustody.cancellationPending
                        ? 'pending_preparation_cancellation'
                        : 'cancelled_preparation']:
                        this.stoppedTimeBankCustody.cancelledPreparation,
                    }
                  : {}),
                snapshot: {
                  table_id: tableId,
                  parked_at: this.stoppedTimeBankCustody.capturedAt,
                  disconnect_states: structuredClone(this.stoppedTimeBankCustody.disconnectStates),
                  time_bank_snapshot: {
                    version: 1,
                    parkedAt: this.stoppedTimeBankCustody.capturedAt,
                    handNumber: this.stoppedTimeBankCustody.handNumber,
                    players: structuredClone(this.stoppedTimeBankCustody.banks),
                  },
                },
              },
            }
          : {}),
        roster: this.seatedPlayers.map((seat) => [
          seat.user_id,
          seat.occupancy_id,
          seat.seat_number,
          seat.stack,
        ]),
        time_bank_metadata: [...this.timeBankMeta].sort(([a], [b]) => a.localeCompare(b)),
        parked_time_banks: this.parkedTimeBanks,
        live_time_banks: [],
        disconnect_states: this.disconnectEngine.getFsmStatesForTable(tableId),
      },
    });
  }

  /** Subclasses must positively cover their own preparation continuation. */
  protected f06PreparationDrained(): boolean {
    return false;
  }

  /** Subclasses override to attest a durably prepared sequence-zero original parked at the pause gate. */
  isPreparedOriginalParkedForSuccessor(): boolean {
    return false;
  }

  /** See ServerTableEngineDealing: a retained, never-started original held at the pause gate by ANY owner. */
  isPreparedOriginalHeldAtPauseGate(): boolean {
    return false;
  }

  /**
   * The permit and hand number of a retained, never-started original held at
   * the pause gate, or null. See ServerTableEngineDealing. Identification only:
   * /health names the table so the release gate can prove it per table.
   */
  describeHeldOriginalAtPauseGate(): { permitId: string; handNumber: string } | null {
    return null;
  }

  /** See ServerTableEngineDealing: a retained, never-started original held at the closeout gate. */
  isPreparedOriginalHeldAtTerminalCloseout(): boolean {
    return false;
  }

  /** See ServerTableEngineDealing: a retained, never-started original held by the maintenance break. */
  isPreparedOriginalHeldForMaintenance(): boolean {
    return false;
  }

  /** Read-time fence catches an event loop that resumes before its timer runs. */
  hasCurrentEngineLeaseAuthority(): boolean {
    if (this.engineLeaseAuthorityIsCurrent()) return true;
    this.expireEngineLeaseAuthority();
    return false;
  }

  /** Diagnostics and future atomic-settlement fencing carry this exact scope. */
  getEngineLeaseAuthority(): EngineLeaseAuthority | null {
    if (!this.engineLeaseScope) return null;
    if (!this.engineLeaseVerified) {
      return this.engineLeaseScope === 'tournament' && this.engineLeaseTournamentId
        ? {
            scope: 'tournament',
            verified: false,
            generation: null,
            tournamentId: this.engineLeaseTournamentId,
            proofDeadlineMonotonicMs: null,
          }
        : {
            scope: 'cash',
            verified: false,
            generation: null,
            proofDeadlineMonotonicMs: null,
          };
    }
    if (this.engineLeaseScope === 'tournament') {
      if (
        !this.engineLeaseGeneration ||
        !this.engineLeaseTournamentId ||
        this.engineLeaseProofDeadlineMonotonicMs === null
      ) {
        return null;
      }
      return {
        scope: 'tournament',
        verified: true,
        generation: this.engineLeaseGeneration,
        tournamentId: this.engineLeaseTournamentId,
        proofDeadlineMonotonicMs: this.engineLeaseProofDeadlineMonotonicMs,
      };
    }
    if (!this.engineLeaseGeneration || this.engineLeaseProofDeadlineMonotonicMs === null) {
      return null;
    }
    return {
      scope: 'cash',
      verified: true,
      generation: this.engineLeaseGeneration,
      proofDeadlineMonotonicMs: this.engineLeaseProofDeadlineMonotonicMs,
    };
  }

  /** Synchronous distributed fence; physical teardown remains owner-managed. */
  fenceForEngineLeaseLoss(reason = 'distributed_lease_lost', notifyOwner = false): void {
    if (this.engineLeaseVerified) this.engineLeaseAuthorityExpired = true;
    this.clearEngineLeaseExpiryTimer();
    if (this.terminal) return;
    this.killForRestart(reason, notifyOwner);
  }

  /** Re-check process and distributed generation identity after every await. */
  protected lifecycleCanMutate(): boolean {
    if (!this.engineLeaseAuthorityIsCurrent()) {
      this.expireEngineLeaseAuthority();
      return false;
    }
    return this.running && !this.terminal && this.isCurrentEngine();
  }

  /** Observe raw state without expiring, renewing or re-evaluating a lease. */
  protected leavePendingLifecycleSnapshot(): LeavePendingLifecycle | null {
    try {
      const observed = leaseMonotonicNow();
      return {
        running: this.running,
        terminal: this.terminal,
        current_engine: ServerTableEngineBase.isCurrentEngineFor(this.tableId, this),
        lease_scope: this.engineLeaseScope,
        lease_verified: this.engineLeaseVerified,
        lease_generation: this.engineLeaseGeneration,
        lease_expired: this.engineLeaseAuthorityExpired,
        proof_deadline_monotonic_ms: this.engineLeaseProofDeadlineMonotonicMs,
        observed_monotonic_ms: Number.isFinite(observed) ? observed : null,
        first_terminal: this.firstTerminalObservation ? { ...this.firstTerminalObservation } : null,
      };
    } catch {
      return null;
    }
  }

  protected recordLeavePendingGuard(
    diagnostic: LeavePendingAttempt | undefined,
    site: LeavePendingGuardSite,
    allowed: boolean
  ): void {
    if (diagnostic) diagnostic.guard(site, allowed, this.leavePendingLifecycleSnapshot());
  }

  /**
   * BBJ AUDIT 2026-09-05: every live CASH table whose club is in `clubIds`,
   * other than `excludeTableId`.
   *
   * A Bad Beat Jackpot hit is announced to "everyone currently playing in the
   * club or union" (Dan). The client used to learn about a hit at another
   * table only through a Supabase Realtime subscription on the pool row - a
   * stream this platform has measured a minute or more behind at peak - and
   * then refused anything older than 90 seconds as a replay. So at other
   * tables the announcement raced its own freshness gate and could lose.
   *
   * The engine already holds a socket to every one of those tables. This is
   * the fan-out list for `bbj_hit_global`, read from the same registry that
   * decides which engine instance is authoritative, so a zombie engine mid
   * teardown is never on it. Tournament tables are excluded: a jackpot is a
   * cash-game feature and a tournament table's players are not in the pool.
   */
  protected static liveCashTableIdsInClubs(
    clubIds: ReadonlySet<string>,
    excludeTableId: string
  ): string[] {
    const out: string[] = [];
    for (const [tableId, engine] of ServerTableEngineBase.liveEngines) {
      if (tableId === excludeTableId) continue;
      const info = engine.tableInfo;
      if (!info?.club_id || !clubIds.has(info.club_id)) continue;
      if (info.tournament_id) continue;
      out.push(tableId);
    }
    return out;
  }

  /**
   * FIX 2026-08-22: the 10-minute hand-void timer is a raw setTimeout held per
   * hand. It was never cleared by stop()/killForRestart(), so it could fire
   * up to 10 minutes later — against a SUCCESSOR engine happily dealing on the
   * same table — and wipe that live engine's turn deadlines (clearTable on the
   * shared timer). Held here so both teardown paths can clear it.
   */
  protected handSafetyTimer: ReturnType<typeof setTimeout> | null = null;

  protected clearHandSafetyTimer(): void {
    if (this.handSafetyTimer) {
      this.clearHandTimeout(this.handSafetyTimer);
      this.handSafetyTimer = null;
    }
  }

  /**
   * 2026-08-22: raw setTimeout handles that live on the instance and were
   * never cleared by stop()/killForRestart(). A leaked horse think-timer or
   * pineapple discard timer holds a reference to a dead engine and fires its
   * callback against it later (the callbacks carry controller-identity
   * guards, so this is a leak/noise issue rather than a corruption one — but
   * teardown should still be complete).
   */
  /**
   * Fold the seats whose OWN discard deadline has passed, then re-arm for the
   * next one still outstanding.
   *
   * One re-arming sweep rather than one timer per seat: a time bank moves a
   * single seat's deadline, and a fixed table-wide timeout could not express
   * that. Deadlines are absolute, so a sweep that runs late is still correct —
   * it folds exactly the seats that are genuinely out of time.
   */
  protected armPineappleDiscardSweep(controllerRef: unknown): void {
    if (this.pineappleDiscardTimer) {
      this.clearHandTimeout(this.pineappleDiscardTimer);
      this.pineappleDiscardTimer = null;
    }
    this.pruneSettledPineappleDeadlines();
    if (this.pineappleDiscardDeadlines.size === 0) return;

    const next = Math.min(...this.pineappleDiscardDeadlines.values());
    const wait = Math.max(0, next - Date.now());

    this.pineappleDiscardTimer = this.setHandTimeout(() => {
      this.pineappleDiscardTimer = null;
      if (!this.handController || this.handController !== controllerRef) return;

      /* Reconcile before folding anybody. A horse discards through
         performDiscard and an all-in seat through
         resolvePendingPineappleDiscards, neither of which passes through
         submitDiscard - so without this the sweep would reach a seat that
         settled its round minutes ago. foldForMissedDiscard would refuse it,
         but "the guard downstream happens to say no" is not a reason to ask. */
      this.pruneSettledPineappleDeadlines();

      const now = Date.now();
      for (const [seat, at] of [...this.pineappleDiscardDeadlines]) {
        if (at > now) continue; // this seat bought itself more time
        this.pineappleDiscardDeadlines.delete(seat);
        /* An early press ARMS a bank; it does not spend it. The ordinary turn
           clock redeems that intent at expiry through onPrimaryTimerExpired,
           and the simultaneous discard round must do the same. Removing the
           deadline before the bounded Lifetime revalidation also lets a real
           discard land while the read is in flight; the resolver re-checks the
           HandController before it can extend or fold anything. */
        void this.resolvePineappleDiscardExpiry(seat, at, controllerRef).catch((err: unknown) => {
          reportError(
            err,
            'ServerTableEngine.' + this.tableId + '.pineapple_discard_expiry_resolution',
            { seat }
          );
        });
      }
      this.markProgress();
      // Seats with an extended deadline are still owed their round.
      this.armPineappleDiscardSweep(controllerRef);
    }, wait);
  }

  /**
   * Resolve one expired discard clock. An armed Time Bank gets the same exact
   * 20-second activation used on an ordinary turn; otherwise the missed
   * discard folds. Lifetime is revalidated before another unlimited use is
   * manufactured, and every identity/stage check is repeated after that await.
   */
  private async resolvePineappleDiscardExpiry(
    seat: number,
    expiredAt: number,
    controllerRef: unknown
  ): Promise<void> {
    const controller = this.handController;
    if (!controller || controller !== controllerRef) return;
    if (controller.getState().stage !== 'pineapple_discard') return;
    if (!controller.owesPineappleDiscard(seat)) return;

    const player = this.seatedPlayers.find((candidate) => candidate.seat_number === seat);
    const userId = player?.user_id;
    if (userId && this.timeBankEngine.isArmed(this.tableId, userId)) {
      if (this.timeBankEngine.isUnlimited(this.tableId, userId)) {
        try {
          await this.revalidateUnlimitedTimeBank(userId);
        } catch (err) {
          // A failed entitlement read cannot leave the round suspended behind
          // a cached Lifetime flag. Fall back to the player's real finite pool.
          this.timeBankEngine.setUnlimitedActivations(this.tableId, userId, false);
          reportError(
            err,
            'ServerTableEngine.' + this.tableId + '.pineapple_timebank_revalidation_failed',
            { seat }
          );
        }
      }

      const currentController = this.handController;
      if (!currentController || currentController !== controllerRef) return;
      if (currentController.getState().stage !== 'pineapple_discard') return;
      if (!currentController.owesPineappleDiscard(seat)) return;
      // A replacement round/extension may have installed a newer deadline
      // while Lifetime was being revalidated. Never overwrite it.
      const replacementDeadline = this.pineappleDiscardDeadlines.get(seat);
      if (replacementDeadline !== undefined && replacementDeadline !== expiredAt) return;

      const activated = this.timeBankEngine.onPrimaryTimerExpired(this.tableId, userId, () => {});
      if (activated) {
        const bank = this.timeBankEngine.getPlayerBank(this.tableId, userId);
        const seconds = Math.max(0, bank?.currentUseSeconds ?? 0);
        if (seconds > 0) {
          const extended = Date.now() + seconds * 1000;
          this.pineappleDiscardDeadlines.set(seat, extended);
          this.markProgress();
          this.armPineappleDiscardSweep(controllerRef);
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
          return;
        }
      }
    }

    const currentController = this.handController;
    if (!currentController || currentController !== controllerRef) return;
    if (currentController.getState().stage !== 'pineapple_discard') return;
    if (!currentController.owesPineappleDiscard(seat)) return;
    try {
      // Dan 2026-08-21: a missed discard FOLDS the hand. It used to
      // auto-discard the last card - a random discard the player never chose,
      // which then kept playing for them.
      currentController.foldForMissedDiscard(seat);
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.pineapple_discard_fold_threw', {
        seat,
      });
      // One bad seat must not strand the whole table.
    }
    this.markProgress();
    this.armPineappleDiscardSweep(controllerRef);
    this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
  }

  /**
   * Spend a time bank on a DISCARD (2026-08-31).
   *
   * Every other decision on this table can buy time; the discard could not,
   * because the whole time-bank path is written against `currentPlayerSeat`
   * and the discard round has no turn — every seat decides at once. So the one
   * action where a player is most likely to hesitate was the one action with no
   * way to think, and missing it folds the hand outright.
   *
   * Same rules as a turn, deliberately: the ordinary clock must be genuinely
   * exhausted first (TimeBankEngine enforces it from the remaining seconds we
   * pass in), the pool and the per-street cap are the engine's, and the grant
   * lands on THIS seat's deadline only.
   */
  public extendPineappleDiscard(userId: string): {
    success: boolean;
    error?: string;
    armed?: boolean;
    message?: string;
    deadlineMs?: number;
  } {
    if (!this.handController) return { success: false, error: 'No Active Hand At This Table' };
    if (this.handController.getState().stage !== 'pineapple_discard') {
      return { success: false, error: 'Not In The Discard Round' };
    }
    const player = this.seatedPlayers.find((p) => p.user_id === userId);
    if (!player) return { success: false, error: 'You Are Not Seated At This Table' };

    const seat = player.seat_number;
    const at = this.pineappleDiscardDeadlines.get(seat);
    if (at === undefined) return { success: false, error: 'You Have Already Discarded' };

    const remaining = Math.max(0, (at - Date.now()) / 1000);
    if (remaining > TimeBankEngine.CLOCK_EXHAUSTED_EPSILON_SECONDS) {
      if (!this.timeBankEngine.arm(this.tableId, userId)) {
        return { success: false, error: 'No Time Bank Uses Remaining' };
      }
      return {
        success: true,
        armed: true,
        message: 'Time Bank Armed. It Starts When Your Clock Runs Out',
      };
    }

    const before = this.timeBankEngine.getRemainingSeconds(this.tableId, userId);
    /* The expiry callback is EMPTY ON PURPOSE, and this comment is why: do not
       "fix" it later by folding here. On a turn, TimeBankEngine's countdown is
       the enforcement deadline, so its onExpire has to act. In the discard
       round the enforcement deadline is the per-seat map below, swept by
       armPineappleDiscardSweep - and that sweep is re-armed to the very
       deadline this grant produces. Folding from both would be two deadlines
       under different keys racing on one decision, which is precisely the bug
       TimeBankEngine's own history records ("two deadlines under different
       keys on the same PreciseActionTimer, both live, and the shorter one
       folded the player while the clock on screen was still counting down").
       One enforcer: the sweep. */
    const result = this.timeBankEngine.tryActivate(this.tableId, userId, () => {}, remaining);
    if (result !== 'activated') {
      return {
        success: false,
        error:
          result === 'depleted' || result === 'not_initialized'
            ? 'No Time Bank Uses Remaining'
            : result === 'street_limit'
              ? 'No Time Bank Uses Left On This Street'
              : 'Your Time Bank Is Already Running',
      };
    }

    /* The grant is what the bank actually released, not a hard-coded 20 — a
       player down to 6 seconds of pool gets 6, and the deadline we publish is
       the deadline we enforce. */
    const granted = Math.max(
      0,
      before - this.timeBankEngine.getRemainingSeconds(this.tableId, userId)
    );
    const activeBank = this.timeBankEngine.getPlayerBank(this.tableId, userId);
    const seconds = activeBank?.unlimitedActivations
      ? activeBank.currentUseSeconds
      : granted > 0
        ? granted
        : before;
    const extended = Date.now() + seconds * 1000;
    this.pineappleDiscardDeadlines.set(seat, extended);
    this.noteActiveClockProgress();
    this.armPineappleDiscardSweep(this.handController);
    this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
    return { success: true, deadlineMs: extended };
  }

  /**
   * Drop deadline entries for seats that no longer owe a discard, and drop the
   * whole map once the round is over. The HandController's own set is the
   * authority; this map is a cache of it that exists only to carry the extra
   * time a time bank bought for one seat.
   */
  protected pruneSettledPineappleDeadlines(): void {
    const hc = this.handController;
    if (!hc || hc.getState().stage !== 'pineapple_discard') {
      this.pineappleDiscardDeadlines.clear();
      this.pineappleDiscardBaseDeadlineMs = null;
      this.pineappleDiscardDurationMs = 0;
      return;
    }
    for (const seat of [...this.pineappleDiscardDeadlines.keys()]) {
      if (!hc.owesPineappleDiscard(seat)) this.pineappleDiscardDeadlines.delete(seat);
    }
  }

  protected clearLooseHandTimers(): void {
    /* PHASE 3 2026-08-31: the discard settle beat is a timer on the hand
       controller, and this is the one place that knows a hand is being torn
       down. Without it a superseded hand's beat could advance a stage on a
       controller nobody is reading any more. */
    this.handController?.cancelPineappleSettle?.();
    this.cancelHorseDecisionWork();
    if (this.pineappleDiscardTimer) {
      this.clearHandTimeout(this.pineappleDiscardTimer);
      this.pineappleDiscardTimer = null;
    }
    this.pineappleDiscardDeadlines.clear();
    this.pineappleDiscardBaseDeadlineMs = null;
    this.pineappleDiscardDurationMs = 0;
  }

  // FIX 2 (2026-07-24): per-hand hole cards kept in memory so we can (a) retry
  // the RLS insert and (b) re-push a player's cards on reconnect/RESYNC. The
  // public snapshot is re-sent by the hub, but hole cards ride a separate
  // (table_hole_cards) transport that was never re-delivered. Map<userId,...>.
  protected currentHandHoleCards: Map<string, { seat: number; cards: unknown }> = new Map();

  // Per-hand tracking
  protected currentHandWentToFlop: boolean = false;
  protected currentHandPotSize: number = 0;
  protected currentHandDealerSeat: number = 0;
  protected currentHandWinnerIds: string[] = [];
  protected currentHandRake: number = 0;
  protected currentHandBBJFee: number = 0;
  protected currentHandCommunityCards: string[] = [];
  /** DOUBLE-BOARD BOMB POT 2026-08-20: board 2 accumulator (empty unless active). */
  protected currentHandCommunityCards2: string[] = [];
  /** TRIPLE-BOARD BOMB POT 2026-08-27: board 3 accumulator (empty unless active). */
  protected currentHandCommunityCards3: string[] = [];
  /**
   * BOMB POT STANDARDIZATION 2026-08-27 (spec §20): the bomb-pot facts of the
   * current hand, frozen at trigger time for hand_history.bomb_pot. Null on
   * normal hands. Reset per hand alongside the accumulators above.
   */
  protected currentHandBombPot: {
    trigger_reason: string;
    ante_amount: number;
    board_count: number;
    /** VARIANT OVERRIDE 2026-08-28: the variant the bomb hand was dealt as. */
    variant?: string;
  } | null = null;
  /**
   * THE DECISION CLOCK (Dan 2026-10-17): "DURING BOMB POTS ONLY, EXTEND THE
   * USERS DECISION CLOCK TO 25 SECONDS INSTEAD OF 15 SECONDS ... DURING ANY AND
   * ALL BOMB POTS."
   *
   * Every place that arms a seat's turn reads its length from here, never from
   * `tableInfo.action_time_seconds` directly: the TURN_CHANGE handler, the
   * reconnect and recovery re-arms, the watchdog, the Pineapple discard round
   * and the horse budget (horses are players, section 10.5 - they get the same
   * clock). The deadline that clock produces is the one the snapshot publishes
   * as turn_deadline_ms, and the countdown ring around a player's name is drawn
   * as deadline minus start, so the ring takes 25 seconds to empty on a bomb pot
   * with no separate client constant to keep in step.
   *
   * A bomb pot never SHORTENS a table's clock: a table configured above 25s
   * keeps its own number.
   */
  static readonly BOMB_POT_ACTION_SECONDS = 25;

  protected actionClockSeconds(): number {
    const configured = this.tableInfo?.action_time_seconds || 15;
    // `?.()` because test doubles of the controller predate the method.
    const bombHand =
      this.currentHandBombPot != null || this.handController?.isBombPotHand?.() === true;
    return bombHand
      ? Math.max(configured, ServerTableEngineBase.BOMB_POT_ACTION_SECONDS)
      : configured;
  }

  /**
   * VARIANT OVERRIDE 2026-08-28 (spec §10.1): the variant the CURRENT hand
   * was dealt as, captured at hand start. Settlement writes hand_history from
   * this rather than from tableInfo.game_variant, which lies on every
   * variant-override bomb hand. Null between hands.
   */
  protected currentHandVariant: string | null = null;
  /**
   * Round 2: per-board winner breakdown from the WINNERS event (double board
   * only). Amounts are PRE-rake shares — clients use board + handName for
   * labeling; the shipped amounts come from the merged winners list.
   *
   * POKERBROS PARITY 2026-08-26: `board` widened from 1|2 to number — a
   * run-it-twice/three-times hand populates this with the RUN index (1..3),
   * the same axis the double-board bomb pot uses for its two boards.
   */
  /**
   * userId -> the last heartbeat that said the bust-rebuy dialog was open for
   * this player (2026-09-04). Written by heartbeat() in Turns, read by
   * standUpBustedCashPlayers() in Dealing, which will not release a seat
   * whose owner is at the cashier.
   */
  protected rebuyPromptOpenAt: Map<string, number> = new Map();

  protected currentHandWinnersByBoard: Array<{
    board: number;
    userId: string;
    amount: number;
    handName?: string;
    /** HI-LO: the low half's entry (2026-09-04). */
    low?: boolean;
    /** Exact post-deduction shares, main pot first, summing to amount. */
    pots?: Array<{ index: number; amount: number }>;
  }> = [];
  /**
   * SHOWDOWN POLISH 2026-08-25 (spec 16/19/33): the unmerged per-pot(-half)
   * award breakdown from the WINNERS event — one entry per (board, pot,
   * hi/lo half, winner) with that pot's exact post-rake display share.
   * Feeds pot_win's pot_awards groups. Reset per hand in dealHand.
   */
  protected currentHandPerPotAwards: Array<{
    userId: string;
    potIndex: number;
    low: boolean;
    amount: number;
    hand?: { name?: string; ranking?: number; cards?: Array<{ rank?: string; suit?: string }> };
    /** 1|2 on double-board bomb pots; RUN index 1..3 on run-it-twice hands. */
    board?: number;
    /** Review fix 2026-08-25: this entry's own engine-generated description. */
    handDescription?: string;
  }> = [];
  // Round 38: track wall-clock start so logHandHistory can write started_at +
  // ended_at (was missing — every completed hand_history row had null
  // ended_at, breaking replay timestamps and audit reconciliation).
  protected currentHandStartedAt: number = 0;
  // Incident 075013fd lane 3: actual between-hand pause times measured after the
  // prior hand (hold, rest, cash-bust rebuy pause, RIT reveal) and stamped onto
  // the NEXT hand's hand_history.cadence so cash_bust and rit hands are graded.
  protected pendingPriorHandCadence: import('./handCadenceSpec.js').HandCadenceRecord | null = null;
  protected currentHandCadence: import('./handCadenceSpec.js').HandCadenceRecord | null = null;
  // ENGINE RUNTIME SETTINGS (2026-11-19, runtimeSettings/store.ts): the settings version this hand pinned when it
  // was dealt. Every read during the hand uses it, so a published change lands at the next hand, never mid-hand.
  protected currentHandRuntimeSettings: RuntimeSettingsSnapshot = COMPILED_RUNTIME_SETTINGS;
  // chip-std Lane F (2026-09-02): what every dealt player held when the cards
  // went out, keyed by user id. On a tournament table the settled stacks of
  // exactly these players must sum to exactly this - see
  // tournamentChipConservation.ts and the persist gate in postHandTasks.
  protected currentHandDealtStacks: Map<string, number> = new Map();
  protected currentHandSeatGenerations: Map<string, HandSeatGeneration> = new Map();
  /**
   * Busted seats already cashed out and released during this hand's settlement
   * (e.g. horse stop-loss or unfunded departure during post_hand_hold). Cleared
   * at each new deal so post-hold rebuy eligibility never pauses 5s for a chair
   * that is already empty.
   */
  protected releasedBustedSeatsThisHand: Set<string> = new Set();

  protected recordBustedSeatReleasedThisHand(player: {
    user_id: string;
    occupancy_id?: string;
  }): void {
    const released = (this.releasedBustedSeatsThisHand ??= new Set());
    released.add(player.occupancy_id ? `occ:${player.occupancy_id}` : `user:${player.user_id}`);
  }

  protected wasBustedSeatReleasedThisHand(player: {
    user_id: string;
    occupancy_id?: string;
  }): boolean {
    const released = this.releasedBustedSeatsThisHand;
    if (!released || released.size === 0) return false;
    return player.occupancy_id
      ? released.has(`occ:${player.occupancy_id}`) || released.has(`user:${player.user_id}`)
      : released.has(`user:${player.user_id}`);
  }
  // Bible V8 §2.5: Action Record requires seat, userId, action, amount, timestamp, stage
  protected currentHandActions: {
    seat: number;
    userId: string;
    action: string;
    amount?: number;
    timestamp: number;
    stage: string;
    origin?: import('../types.js').AcceptedActionOrigin;
    /**
     * A SERVER-MADE ACTION SAYS WHY (2026-12-06): on a forced fold or check,
     * timeout | disconnected | sat_out | recovery. Never on a player's action.
     */
    autoReason?: string;
    /** Authored only by the uncalled-return event handler, never by a player. */
    historyEvent?: 'uncalled_bet_returned';
    /** V12.3: a short all-in is not a raise (TDA 44). Persisting this makes
     *  hand_history replayable by HorseMind, which requires it to count an
     *  all-in as aggression at all. */
    isFullRaise?: boolean;
    /** 2026-08-27: set on forced-money rows that are DEAD — an ante, or the
     *  small-blind half of a dead blind. Dead money is in the pot but is not
     *  part of the live bet level, so it never counts toward a call and must
     *  not be differenced against a raise-TO level. */
    dead?: boolean;
  }[] = [];
  protected currentHandWinners: {
    userId: string;
    amount: number;
    potIndex?: number;
    /**
     * `cards` added 2026-08-21: the exact five cards the evaluator chose for
     * this winner. It was always present on the Winner the engine receives
     * (EvaluatedHand.cards) and was being narrowed away here, which is why
     * the board could name a winning hand but never light the cards that
     * made it. pot_win now carries the board indices.
     */
    hand?: { name: string; ranking: number; cards?: Array<{ rank?: string; suit?: string }> };
  }[] = [];
  /**
   * POT-LEVEL SETTLEMENT (Dan section 29, 2026-08-25).
   *
   * The pots as `calculatePots()` returned them at the moment the hand was
   * scored — before distribution, so `eligible` still names everyone who had
   * a claim on each pot. Persisted to `hand_history.pots`.
   *
   * It is captured rather than recomputed because after settlement the answer
   * is gone: `HandController.getPots()` recalculates from the live players,
   * and by then the winners' stacks have already moved. This is the only
   * moment the true breakdown exists.
   *
   * Read back by `attributeKnockout()` to credit a knockout to the winner(s)
   * of the pot that held the busted player's LAST chips rather than to
   * whoever won the most money in the hand. Without it, a short stack busting
   * against a large side pot paid its bounty to the side-pot winner.
   */
  protected currentHandPots: { index: number; amount: number; eligible: string[] }[] = [];
  /**
   * userId → ELIGIBLE contribution (engine totalInvested, which is net of any
   * returned uncalled bet). This is the authoritative basis for WEIGHTED
   * CONTRIBUTED rake attribution (Dan 2026-08-29).
   */
  protected currentHandContributions: Map<string, number> = new Map();
  /**
   * DID THIS HAND SEE A FLOP, FOR MONEY (2026-10-05). Captured at WINNERS from
   * `HandController.handSawFlopForMoney()` — the exact expression
   * `priceDeductions` prices the rake with — beside the contributions above,
   * because by the time postHandTasks builds the settlement payload the
   * controller may already be gone. Sent to the database as `hand_saw_flop` on
   * every element of a Diamond cash hand's stacks payload, where the owner's
   * `cash_rake_no_flop_no_drop` answer reads it. See diamondCashRakeFacts.ts.
   */
  protected currentHandSawFlopForMoney: boolean = false;
  protected currentHandCashRakePolicy: RakeConfig | undefined;
  /**
   * The owner's Diamond cash rake schedule this hand was DEALT under, read
   * once at the deal from `ca_diamond_economics`. Carried to settlement so
   * the accepted-hand guard re-prices the hand against the same rows the
   * settler will, rather than against whatever is published by the time the
   * hand finishes. Null on every chip hand and every tournament hand.
   */
  protected currentHandDiamondRakeSchedule:
    | import('../domain/diamondCashRakeSchedule.js').DiamondCashRakeSchedule
    | null = null;
  /**
   * userId → uncalled amount returned to the player this hand. Persisted for
   * audit alongside contributions (gross = eligible + returned). Zero-entry
   * players are omitted.
   */
  protected currentHandReturnedUncalled: Map<string, number> = new Map();
  protected currentHandInsuranceSettlements: InsuranceSettlement[] = [];
  /**
   * Chip standard 2026-09-04: the net the insurance bank moved onto (+) or off
   * (-) the seats of THIS hand - payouts and EV cash-outs in, premiums and EV
   * redirects out - as actually applied after clamping. The hand's stack write
   * declares it as `inflow`, because the database asserts
   * sum(delta) = inflow - rake - bbj on every hand and an insured hand would
   * otherwise be refused as a conservation violation.
   */
  protected currentHandInsuranceNet: number = 0;
  /**
   * EV CASHOUT 2026-08-28: pot winnings clawed back to the bank for each
   * cashed-out player this hand (what the bank actually collected, post-
   * clamp). Feeds the insurance ledger's bank-in side.
   */
  protected currentHandCashoutRedirects: Map<string, number> = new Map();
  protected currentHandBBJHit: BBJDetectionResult | null = null;
  protected currentHandBBJPayoutConfig: ServerRakeConfigResult | null = null;
  /**
   * The MINI jackpot (BBJ phase 6): a flat amount out of the backup reserve
   * for a hand that came close to the main bar. Held separately from
   * currentHandBBJHit on purpose - the two pay from different banks through
   * different RPCs, and merging them into one field is how a mini would come
   * to be paid at main-jackpot size.
   */
  protected currentHandMiniBBJHit: BBJDetectionResult | null = null;
  protected currentHandMiniBBJTierId: string | null = null;
  /**
   * Rabbit hunt purchases currently mid-flight, by userId. Two taps that race
   * the RPC both pass the `revealed` check (that set is written only after the
   * charge returns), so without this they would both succeed and bill twice.
   */
  protected rabbitHuntInFlight: Set<string> = new Set();
  /** Diamond price of a rabbit hunt, read once from `feature_pricing`. */
  protected rabbitHuntCostCache: number | null = null;
  /**
   * Rabbit hunt offers, keyed by hand number. Dan 2026-08-25.
   *
   * These cards are NEVER broadcast. They are held server-side and released to
   * one authenticated player at a time by revealRabbitHunt(), after
   * fn_consume_rabbit_hunt has actually taken payment.
   *
   * Keyed by hand rather than kept in a single field because a player has a few
   * seconds to click and the next hand may already be dealing by the time they
   * do — a single field is wiped at the next deal and the purchase would return
   * either nothing or, worse, the NEXT hand's undealt cards. Trimmed to the
   * last two hands at capture, so it stays bounded on a table running for days.
   *
   * `eligible` is who was dealt into that hand: a spectator cannot buy a look
   * at a hand they were never part of, and `revealed` makes a paid reveal
   * repeatable for the buyer without charging them twice. The settlement layer
   * derives one durable request UUID from the table, hand, and player identity,
   * so retries and replacement engine instances reuse the same receipt key.
   */
  protected rabbitHuntOffers: Map<
    number,
    {
      cards: import('../types.js').Card[];
      boardLength: number;
      eligible: Set<string>;
      revealed: Set<string>;
      offeredAt: number;
    }
  > = new Map();
  /**
   * RIT VERIFIER FIX 2026-08-21: number of boards dealt by Run It Twice this
   * hand (0 = normal hand). Every RIT-resolved hand tripped the state
   * verifier's COMMUNITY_CARD_COUNT warning at showdown — the multi-board
   * runout deals its boards in dealAndResolveRIT's own arrays, so the main
   * communityCards keeps only the shared pre-all-in prefix (0 cards for a
   * preflop all-in, 4 for a turn all-in) while the stage reads 'showdown'.
   * Three false WARNINGs in 30 minutes of live traffic — noise that would
   * bury a REAL missing-board violation. The count is passed to the verifier
   * so it can skip the board-behind-stage check for multi-board hands (each
   * RIT board is independently guaranteed 5 cards by the 2026-08-18 rake
   * fix invariant).
   */
  protected currentHandRitBoards = 0;
  /**
   * POKERBROS PARITY 2026-08-26: community cards already on the felt when the
   * RIT all-in locked (0 preflop, 3 flop, 4 turn). The hand-completion hold
   * derives the reveal-timeline length from it (streets per board = the
   * streets still to deal), so the next hand waits for the client's
   * street-by-street reveal to finish. Reset with currentHandRitBoards.
   */
  protected currentHandRitBaseBoardCount = 0;
  /**
   * COMPLETENESS PASS 2026-08-26: boards 2..N of a run-it-twice hand, engine
   * card strings ('Ahearts'), in run order. Persisted first-class to
   * hand_history.rit_boards at settlement — the changelog's long-standing
   * "persist the extra board(s)" item. The `rit_board_N:` pseudo-actions
   * remain for older readers; this column is the canonical record now.
   */
  protected currentHandRitExtraBoards: string[][] = [];
  protected currentHandShowdownResults: Array<{
    userId: string;
    handRanking: number;
    handName: string;
    kickers: number[];
    holeCards: Array<{ rank: string; suit: string }>;
    /**
     * SHOWDOWN SYSTEM 2026-08-25: engine-decided reveal metadata. seat +
     * revealOrder drive the client's staggered flip; mucked withholds the
     * hole cards from every public surface (snapshot, resync,
     * showdown_cards_revealed) unless the player voluntarily shows;
     * handDescription is the secondary line ("Kings Full Of Nines").
     */
    seat?: number;
    revealOrder?: number;
    mucked?: boolean;
    handDescription?: string;
  }> = [];

  /**
   * Dan 2026-10-24: two or more hands reached showdown and at least one of
   * them is an all-in player's. Read once, at SHOWDOWN (or when a run-it-
   * multiple hand records its results), while the hand's players are still
   * live, and handed to handCompletionHoldMs so the felt keeps the tabled
   * hands and the winner up for HAND_COMPLETION.ALL_IN_SHOWDOWN_EXTRA_MS
   * longer. Reset with the showdown results at every deal.
   */
  protected currentHandAllInShowdown = false;
  protected completedOriginalShowdownReadMs = 0;
  /**
   * HOLD JITTER DOES NOT STACK ONTO REST (incident 1e532243, 2026-11-21).
   *
   * `acceptedHandEndedAt` is stamped synchronously at HAND_COMPLETE (the same
   * instant written to `hand_history.ended_at` and broadcast to clients). Two
   * consecutive uncompensated `setTimeout` sleeps (`awaitHandCompletionDisplay`
   * followed by `armNextHandRest`) stacked entry lag + hold timer overshoot +
   * rest timer overshoot past `ENGINE_BETWEEN_HANDS_BUDGET_MS` (250 ms) under
   * event-loop load.
   *
   * 1. `lastAcceptedHandEndedAtMs` anchors the completion hold to the actual
   *    HAND_COMPLETE instant so real elapsed time before entering
   *    `awaitHandCompletionDisplay` is absorbed without shortening the visible
   *    client display below `targetHoldMs`.
   * 2. `lastHoldDeadlineMs` records the hold's target end instant so
   *    `armNextHandRest` can absorb hold overshoot up to
   *    `MAX_HOLD_OVERSHOOT_ABSORB_MS` (never below the board-clear floor).
   */
  static readonly MAX_HOLD_OVERSHOOT_ABSORB_MS = 500;
  protected lastAcceptedHandEndedAtMs: number | null = null;
  protected lastHoldDeadlineMs: number | null = null;

  protected async awaitHandCompletionDisplay(totalMs: number): Promise<void> {
    // Multi-board and BBJ hold formulas do not contain this showdown-read
    // term. Their complete presentation must remain untouched.
    const completedRead =
      this.currentHandRitBoards < 2 && !this.currentHandBBJHit?.hit
        ? this.completedOriginalShowdownReadMs
        : 0;
    this.completedOriginalShowdownReadMs = 0;
    const targetHoldMs = Math.max(0, totalMs - completedRead);
    const enteredAt = Date.now();
    const handEndedAt = this.lastAcceptedHandEndedAtMs;
    this.lastAcceptedHandEndedAtMs = null;
    // Anchor only to a valid real-elapsed timestamp at or before entry; a
    // backward clock step or absent stamp (direct unit-test call) anchors now.
    const holdAnchorMs = handEndedAt !== null && handEndedAt <= enteredAt ? handEndedAt : enteredAt;
    const holdDeadlineMs = holdAnchorMs + targetHoldMs;
    this.lastHoldDeadlineMs = holdDeadlineMs;
    // Not before its deadline: one timer can wake 1-2 ms short of it.
    await this.sleepUntil(holdDeadlineMs);
  }

  /**
   * SHOWDOWN SYSTEM 2026-08-25: true when the player mucked at showdown and
   * has not voluntarily shown the WHOLE hand — the one question every reveal
   * gate asks. A whole-hand voluntary show (showHandPlayers) overrides the
   * muck: mucking hides by default, showing is consent.
   *
   * AUDIT NOTE 2026-08-25 (doc/code drift fixed): per-card picks
   * (showHandCards) deliberately do NOT clear the muck. A mucked player who
   * marked one card gets exactly that card exposed through the snapshot's
   * partialReveal branch while the REST of the hand — and its identity
   * (hand_name / ranking / description) — stays private. That is the whole
   * point of a per-card pick: show the bluff card, keep the hand mucked.
   */
  protected isMuckedAtShowdown(userId: string): boolean {
    if (this.showHandPlayers?.has(userId)) return false;
    return this.currentHandShowdownResults.some((r) => r.userId === userId && r.mucked === true);
  }
  /** Bible V8 §2.15: Timer log — every timer start/expiry/action event */
  protected currentHandTimerLog: Array<{
    playerId: string;
    event:
      | 'timer_start'
      | 'timer_expired'
      | 'action_received'
      | 'time_bank_activated'
      | 'time_bank_expired';
    timestamp: number;
    durationMs?: number;
    timeBankUsed?: boolean;
  }> = [];
  /** Bible V8 §2.16: Notification log — every notification sent during hand */
  protected currentHandNotificationLog: Array<{
    playerId: string;
    type: string;
    channel: 'push' | 'in_app' | 'sound' | 'haptic';
    timestamp: number;
    delivered: boolean;
  }> = [];
  // Post-hand scheduling callback. Settlement invokes it synchronously for
  // every accepted hand (including a zero final stack whose persistence
  // mirror failed); consumers must stay fire-and-forget, gate their own work
  // on the stacks they are handed, and independently verify durable authority.
  protected handCompleteCallback:
    | ((
        tableId: string,
        players: { user_id: string; stack: number }[],
        acceptedHand?: { handId: string; startedAt: number }
      ) => void)
    | null = null;
  /** Hand number for which Settlement already invoked handCompleteCallback (prevents duplicate post-hold bust wake). */
  protected handCompleteCallbackNotifiedHandNumber: number | null = null;
  /**
   * Exact hand-for-hand barrier signal. The tournament coordinator used to
   * rediscover this state by polling every table twice a second. Emitting at
   * the transition that creates the wait makes the engine state itself the
   * authority and removes that periodic correctness dependency.
   */
  private pauseReadyCallback: ((tableId: string) => void) | null = null;
  // Hand-for-hand pause: set by tournament manager, checked between hands
  protected handForHandPaused: boolean = false;
  /** Wall-clock when the current by-design pause began; 0 when not paused. */
  protected pausedSinceMs: number = 0;
  /** Last time the paused-too-long alarm fired, so it reports once per window. */
  protected lastPauseAlarmAtMs: number = 0;
  protected handForHandResolve: (() => void) | null = null;
  /** Escape deadline for the current pause wait; cleared on every real release. */
  private pauseGateTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Safety-timeout budget for the current pause, in ms. null = the default
   * hand-for-hand budget. Set by pauseAfterHand() so a synchronized break can
   * outlast the short hand-for-hand window without self-resuming.
   */
  protected pauseMaxWaitMs: number | null = null;
  protected pauseRequiresExplicitResume = false;
  /**
   * DOES THIS PAUSE FORBID THE NEXT HAND, OR ONLY THE ONE AFTER IT?
   *
   * The two callers of pauseAfterHand want opposite things, and conflating
   * them deadlocks one of them:
   *
   *   - A SYNCHRONIZED BREAK (and the add-on break, and a drain) means STOP.
   *     The hand in flight finishes, and no further hand is dealt until the
   *     break ends. A table that was idle at :55 must park without dealing.
   *     -> beforeNextHand: true.
   *
   *   - HAND-FOR-HAND means DEAL EXACTLY ONE MORE HAND, THEN STOP. The bubble
   *     sync resumes every table together and re-pauses them 500ms later,
   *     deliberately, "to let dealing start" — it is arming the park for the
   *     hand that is about to be dealt. If the top-of-loop gate honoured that
   *     re-pause, the table would park BEFORE dealing, the sync would see
   *     everyone parked, resume, re-pause, and park again — the bubble would
   *     never burst and the tournament would freeze on the money.
   *     -> beforeNextHand stays false, and only the post-deal gate parks.
   *
   * Cleared by resumeDealing along with the rest of the pause state.
   */
  protected holdBeforeNextHand: boolean = false;

  /**
   * THE MAINTENANCE BREAK IS A SECOND, INDEPENDENT PAUSE AUTHORITY.
   * (Dan 2026-09-01)
   *
   * It cannot share `handForHandPaused`, and the audit that found this is
   * worth writing down. Hand-for-hand runs a 500ms sync loop
   * (TournamentManagerBase, "all tables waiting -> resumeDealing -> re-pause
   * in 500ms"). With a single flag, a bubble tournament at :55 did this:
   *
   *   1. the maintenance break parks its tables;
   *   2. the sync loop sees every table waiting, concludes the hand-for-hand
   *      round is over, and calls resumeDealing - DEALING A FULL HAND
   *      INSIDE THE BREAK;
   *   3. resumeDealing clears pauseMaxWaitMs and holdBeforeNextHand, and the
   *      500ms re-park is a bare pauseAfterHand() with no budget - so the
   *      safety timeout falls back to 120s and the table SELF-RESUMES two
   *      minutes into a five minute break.
   *
   * That last step is the exact 2026-08-19 bug PARK_BUDGET_MS was sized to
   * prevent, reintroduced through a different door.
   *
   * So: whoever paused a table is the only one who may resume it.
   * `resumeDealing` lifts hand-for-hand and leaves this alone;
   * `resumeFromMaintenance` does the reverse. The gate holds while EITHER
   * is set.
   */
  protected maintenancePaused: boolean = false;
  /** Weekly payout is an independent pause owner, never a deployment gate. */
  private weeklyPayoutOwnerSet?: Set<string>;
  protected get weeklyPayoutPauseOwners(): Set<string> {
    return (this.weeklyPayoutOwnerSet ??= new Set());
  }
  private weeklyHandPauseValue?: CooperativeHandPause;
  protected get weeklyHandPause(): CooperativeHandPause {
    if (!this.weeklyHandPauseValue) {
      this.weeklyHandPauseValue = new CooperativeHandPause();
      this.weeklyHandPauseValue.onStable(() => this.observeWeeklyPayoutDrain());
    }
    return this.weeklyHandPauseValue;
  }
  private weeklyHandTimersValue?: CooperativeHandTimers;
  private get weeklyHandTimers(): CooperativeHandTimers {
    return (this.weeklyHandTimersValue ??= new CooperativeHandTimers());
  }
  private weeklyHandPausedAt = 0;
  private weeklyHandPausedTotalMs = 0;
  private weeklyPayoutOriginalWorkSet?: Set<Promise<unknown>>;
  private get weeklyPayoutOriginalWork(): Set<Promise<unknown>> {
    return (this.weeklyPayoutOriginalWorkSet ??= new Set());
  }
  private weeklyPayoutDrain: Promise<void> | null = null;
  private deferredWeeklyPayoutReleaseSet?: Set<string>;
  private get deferredWeeklyPayoutReleases(): Set<string> {
    return (this.deferredWeeklyPayoutReleaseSet ??= new Set());
  }
  protected weeklyPayoutStartedController: HandController | null = null;
  private weeklyPayoutDeferredInputs?: Map<
    string,
    { controller: HandController | null; work: () => void }
  >;
  private weeklyPayoutBoundaryListenerSet?: Set<() => void>;
  private get weeklyPayoutBoundaryListeners(): Set<() => void> {
    return (this.weeklyPayoutBoundaryListenerSet ??= new Set());
  }

  /**
   * A unanimous final-table deal owns its own between-hands pause.
   *
   * This cannot reuse `handForHandPaused`: the bubble synchronizer is allowed
   * to lift that flag every round. It cannot reuse `maintenancePaused`
   * either: the platform break is allowed to lift only the pause it created.
   * Keeping a third authority means a slow guarantee read or atomic deal call
   * cannot race a new hand, and one resume path can never cancel another.
   */
  protected finalTableDealPaused: boolean = false;

  /**
   * Terminal tournament closeout owns a stricter gate than an ordinary pause.
   *
   * Once armed, elapsed time may make the closeout caller stand down, but it
   * may never make the table deal again.  Only the caller that received a
   * proven pre-commit refusal may explicitly release this authority.  The
   * waiters are event-driven so settlement completion, the physical pause
   * edge, or an engine stop wakes the closeout without a polling reconciler.
   */
  protected terminalCloseoutPaused: boolean = false;
  /**
   * A tournament seat move owns the source felt until its one atomic receipt
   * returns.  The owner is the exact TournamentManager generation, not a
   * boolean: overlapping pause authorities cannot release one another.
   *
   * An unclaimed owner is deliberately retained while the current hand lands.
   * Once the loop reaches the physical pause gate it gets a short expiry, so a
   * planner that no longer wants the move cannot strand an otherwise healthy
   * table.  A claimed owner has no elapsed-time escape; the bounded RPC's
   * finally block is the only release authority.
   */
  protected tournamentMovePauseOwners: Set<string> = new Set();
  protected claimedTournamentMovePauseOwners: Set<string> = new Set();
  /**
   * A TABLE EXCLUDED BY ITS OWN BREAK WAITS FOR THE BREAK (2026-09-26).
   *
   * Owners whose pause is backed by a durable table-break row for THIS table
   * (`smarter_private.f06_operations`, `park_requested` or later). The
   * unclaimed-park expiry above exists for a planner that stopped wanting a
   * move; a durable break is not that planner. While its row exists the
   * database refuses every hand on this table (`fn_f06_hand_number_state`
   * answers `source_excluded`), so releasing the pause can only make the
   * dealer ask for hand numbers it will never get. On 2026-09-26 table
   * 715aee14 parked 51 s after its break was requested, no sweep slot came
   * within 15 s, the expiry released it, and it failed nine allocations until
   * the zombie watchdog killed it with four players seated. Only the break's
   * own end (acknowledgement, withdrawal, or engine teardown) releases these.
   */
  private readonly breakHeldTournamentMovePauseOwners: Set<string> = new Set();
  private f06MovementAdmission: {
    ownerId: string;
    receipt: F06MovementAdmission;
    current: () => boolean;
    revalidate: () => Promise<void>;
  } | null = null;

  /** Permanent for this fresh object: only its existing break may move seats. */
  installF06MovementAdmission(
    ownerId: string,
    receipt: F06MovementAdmission,
    current: () => boolean,
    revalidate: () => Promise<void>
  ): void {
    if (
      !ownerId ||
      this.running ||
      this.terminal ||
      this.f06MovementAdmission ||
      this.f06Allocator ||
      this.f06PermitFactory ||
      this.f06CurrentPermit ||
      this.engineLeaseScope !== 'tournament' ||
      !this.engineLeaseVerified ||
      receipt.table_id !== this.tableId ||
      receipt.tournament_id !== this.engineLeaseTournamentId ||
      receipt.lease_generation !== this.engineLeaseGeneration ||
      (this.f06TableLifecycle !== null && receipt.lifecycle !== this.f06TableLifecycle) ||
      !current() ||
      !this.engineLeaseAuthorityIsCurrent()
    )
      throw new Error('f06_movement_engine_identity_unproven');
    this.f06MovementAdmission = Object.freeze({ ownerId, receipt, current, revalidate });
    this.tournamentMovePauseOwners.add(ownerId);
    this.holdBeforeNextHand = true;
  }

  private assertF06MovementOwner(stoppedQuarantine = false): void {
    const admission = this.f06MovementAdmission;
    // A drained original deliberately stops renewing its dealer deadline.
    // Its captured Manager and the repeated SQL custody proof own replay;
    // this predicate never restores process ownership or permits a new hand.
    const physicalOwner = stoppedQuarantine
      ? this.terminalTeardownComplete &&
        this.terminal &&
        !this.running &&
        !ServerTableEngineBase.liveEngines.has(this.tableId) &&
        this.dealingLoopPromise === null &&
        this.handController === null &&
        !this.hasSettlementInFlight() &&
        this.postHandTasksPromise === null &&
        this.readContinuationTasks.size === 0 &&
        this.snapshotFlushPromise === null &&
        this.terminalBoundaryPendingGenerations.size === 0
      : this.engineLeaseAuthorityIsCurrent() && this.isCurrentEngine();
    if (admission && (!admission.current() || !physicalOwner))
      throw new Error('f06_movement_owner_changed');
  }

  private f06Allocator: (() => Promise<number>) | null = null;
  private f06AllocationCurrent: (() => boolean) | null = null;
  protected f06AllocationEpoch: string | null = null;
  private f06TableLifecycle: string | null = null;
  installF06Allocator(
    epoch: string,
    allocate: () => Promise<number>,
    current: () => boolean,
    lifecycle?: string
  ): void {
    if (
      this.running ||
      this.f06Allocator ||
      this.f06MovementAdmission ||
      !epoch ||
      (lifecycle !== undefined &&
        this.f06TableLifecycle !== null &&
        lifecycle !== this.f06TableLifecycle)
    )
      throw new Error('f06_allocator_install_invalid');
    this.f06TableLifecycle = lifecycle ?? this.f06TableLifecycle;
    this.f06AllocationEpoch = epoch;
    this.f06Allocator = allocate;
    this.f06AllocationCurrent = current;
  }
  /**
   * IN-LIFE ORPHANED RESERVED PERMIT RECONCILER (2026-11-12, issue #10564).
   * Installed by the owning tournament manager beside the allocator. The
   * dealing loop calls it only when this dealer holds NO live permit yet
   * allocation is refused by an unresolved `reserved` row. The closure
   * resolves ONLY a row of this dealer's own current generation, through the
   * evidence-guarded cancel door (which refuses any started or committed
   * hand); a row of any other generation is left to the abandoned-generation
   * door. This is the dealing path deciding the exact row that blocks this
   * exact table, synchronously and once per refusal - not a background sweep,
   * watcher or repair loop.
   */
  private f06OwnReservedPermitReconciler: (() => Promise<F06OwnReservedReconcileOutcome>) | null =
    null;
  installF06OwnReservedPermitReconciler(
    reconcile: () => Promise<F06OwnReservedReconcileOutcome>
  ): void {
    if (this.running || !this.f06Allocator || this.f06OwnReservedPermitReconciler)
      throw new Error('f06_own_reserved_reconciler_install_invalid');
    this.f06OwnReservedPermitReconciler = reconcile;
  }
  /**
   * Resolve this dealer's own current-generation `reserved` permit that it no
   * longer holds in memory, so a table orphaned across a break or balancing
   * boundary recovers in place instead of stalling until a watchdog kill. A
   * held permit is resolveUnstartedF06Permit's job; this covers only the
   * unheld row, and never touches another generation's permit.
   */
  protected async reconcileOwnUnresolvedReservedPermit(): Promise<F06OwnReservedReconcileOutcome> {
    if (!this.running || this.f06CurrentPermit || !this.f06OwnReservedPermitReconciler)
      return 'skipped';
    return this.f06OwnReservedPermitReconciler();
  }
  /**
   * BOUND THE IN-PLACE RECOVERY (2026-11-12, issue #10564, independent review).
   * One orphaned reserved row resolves in a single refusal and the next hand
   * deals, resetting this counter. But a table that re-orphaned a row on EVERY
   * pass would resolve repeatedly, and each fast recovery in the dealing loop
   * resets both liveness signals - consecutiveErrors and markProgress (which
   * also clears the zombie watchdog's trips). Left unbounded, such a table
   * would deal nothing yet stay invisible to the >=10-error self-kill AND the
   * external zombie watchdog, with no page. After a few consecutive resolves
   * with no hand actually dealt between them, stop masking and let both
   * watchdogs see the table, loudly. The counter resets the moment a real hand
   * deals (resetOwnReservedResolveProgress), so normal one-shot recovery never
   * trips it.
   */
  protected static readonly MAX_OWN_RESERVED_RESOLVES_WITHOUT_PROGRESS = 3;
  private f06OwnReservedResolvesSinceProgress = 0;
  /**
   * Record one own-reserved resolve and say whether to fast-recover in place.
   * True for the first few; false once they repeat with no hand dealt between,
   * so the caller falls through to the normal error count and backoff instead
   * of resetting the self-kill and zombie-watchdog liveness signals forever.
   */
  protected noteOwnReservedResolveShouldFastRecover(): boolean {
    this.f06OwnReservedResolvesSinceProgress++;
    if (
      this.f06OwnReservedResolvesSinceProgress ===
      ServerTableEngineBase.MAX_OWN_RESERVED_RESOLVES_WITHOUT_PROGRESS + 1
    ) {
      this.detachTableWork(
        'raiseEngineAlert',
        raiseEngineAlert({
          alertname: 'F06OwnReservedRecoveryStalled',
          severity: 'critical',
          component: this.ownReservedRecoveryAlertComponent(),
          summary: 'Tournament permit recovery repeated without a started hand',
          description:
            'Four Own-Generation Reserved Permits Resolved Without HAND_START; Normal Stall Safeguards Remain Active.',
          labels: { table_id: this.tableId },
          page: true,
        })
      );
    }
    return (
      this.f06OwnReservedResolvesSinceProgress <=
      ServerTableEngineBase.MAX_OWN_RESERVED_RESOLVES_WITHOUT_PROGRESS
    );
  }
  /** A hand actually dealt: the in-place recovery made real forward progress. */
  protected resetOwnReservedResolveProgress(): void {
    const component = this.ownReservedRecoveryAlertComponent();
    if (
      this.f06OwnReservedResolvesSinceProgress >
        ServerTableEngineBase.MAX_OWN_RESERVED_RESOLVES_WITHOUT_PROGRESS ||
      firingFingerprints().includes(`F06OwnReservedRecoveryStalled:${component}`)
    ) {
      // A replacement generation can clear the same durable table alert, but
      // teardown alone must not claim the stalled table recovered.
      this.detachTableWork(
        'resolveEngineAlert',
        resolveEngineAlert('F06OwnReservedRecoveryStalled', component, 'A hand started')
      );
    }
    this.f06OwnReservedResolvesSinceProgress = 0;
  }
  private ownReservedRecoveryAlertComponent(): string {
    return `tournament-permit:${this.tableId}`;
  }
  protected hasF06Allocator(): boolean {
    return this.f06Allocator !== null;
  }
  protected preparedAllocationIsCurrent(epoch: string | null): boolean {
    return (
      epoch === this.f06AllocationEpoch &&
      (!this.f06Allocator || this.f06AllocationCurrent?.() === true)
    );
  }
  private f06PermitFactory:
    | ((handNumber: string) => F06HandPermit | Promise<F06HandPermit>)
    | null = null;
  private f06HandStatePrefetch: (() => Promise<void>) | null = null;
  private f06HandStateClear: (() => void) | null = null;
  protected f06CurrentPermit: F06HandPermit | null = null;
  // Positive original-process acknowledgement, not a reconstructed no-start.
  // Captured with the banks only after stop has joined the dealing writer.
  private f06CancelledPreparation: Readonly<F06HandPermit['binding']> | null = null;
  /** Must be installed by admitted lifecycle custody before the dealer starts. */
  installF06HandAdmission(
    factory: (handNumber: string) => F06HandPermit | Promise<F06HandPermit>
  ): void {
    if (this.running || this.f06PermitFactory || this.f06MovementAdmission)
      throw new Error('f06_admission_install_too_late');
    this.f06PermitFactory = factory;
  }
  /**
   * Optional pre-start F06 state prefetcher installed alongside `installF06HandAdmission`.
   * Starts `fn_f06_hand_number_state` in parallel with `loadSeatedPlayers` inside
   * `prepareNextHand()` so `reserveF06Hand()` does not pay an extra serial PostgREST
   * round trip before `fn_f06_begin_hand`. Cleared on pause, abandon, allocator
   * invalidation, or unstarted permit release.
   */
  installF06HandStatePrefetch(prefetch: () => Promise<void>, clear?: () => void): void {
    if (this.running || this.f06MovementAdmission)
      throw new Error('f06_admission_install_too_late');
    this.f06HandStatePrefetch = prefetch;
    this.f06HandStateClear = clear ?? null;
  }
  protected prefetchF06HandState(): void {
    if (
      !this.f06HandStatePrefetch ||
      this.f06CurrentPermit ||
      this.f06MovementAdmission ||
      !this.running ||
      this.isNextHandPaused() ||
      this.isHandForHandReleaseBlocked() ||
      this.dealHoldUntilMs > Date.now() ||
      this.hasOpenBountyReveal()
    )
      return;
    void this.f06HandStatePrefetch().catch(() => {});
  }
  protected clearPrefetchedF06HandState(): void {
    this.f06HandStateClear?.();
  }
  /** This table reserves an F06 hand permit before every deal (tournament custody). */
  protected hasF06HandAdmission(): boolean {
    return this.f06PermitFactory !== null;
  }
  protected async reserveF06Hand(handNumber: number): Promise<void> {
    if (this.f06MovementAdmission) throw new Error('f06_movement_only_no_hand');
    if (!this.f06PermitFactory) return; // Unactivated overlay; SQL activation must require installation.
    if (this.f06CurrentPermit) throw new Error('f06_prior_hand_unresolved');
    if (!Number.isSafeInteger(handNumber) || handNumber < 0)
      throw new Error('f06_hand_number_precision');
    const permit = await this.f06PermitFactory(String(handNumber));
    if (!this.running) throw new Error('f06_dealer_fenced');
    this.f06ParkReleasedPermit = null;
    this.f06CurrentPermit = permit;
    try {
      await permit.reserve();
    } catch (error) {
      // Only the authoritative explicit no-reservation refusal frees this
      // local attempt. RPC loss, malformed replies and other refusal stay held.
      if (permit.knownNumberRefusal() && this.f06CurrentPermit === permit)
        this.f06CurrentPermit = null;
      throw error;
    }
    if (!this.running || this.f06CurrentPermit !== permit) throw new Error('f06_dealer_fenced');
  }
  /** Only the original live permit object can attest local non-actuation. */
  /** Original-process recovery only. The caller retains Manager lifecycle,
   * lease, table lifecycle and both map identities in ownerCurrent. The permit
   * independently validates its captured original owner before/after its RPC.
   * This returns no allocation authorization and never creates a new permit. */
  getF06RetainedPermit(): { binding: Readonly<F06HandPermit['binding']>; phase: string } | null {
    const permit = this.f06CurrentPermit;
    return permit
      ? { binding: Object.freeze({ ...permit.binding }), phase: permit.recoveryState() }
      : null;
  }
  /** Unresolved original preparation blocks maintenance even after a stop. */
  hasUnresolvedF06Preparation(): boolean {
    const phase = this.f06CurrentPermit?.recoveryState();
    return phase === 'unknown' || phase === 'reserved' || phase === 'terminated';
  }
  protected async cancelF06PreparedHand(): Promise<void> {
    const permit = this.f06CurrentPermit;
    if (!permit || (permit.recoveryState() !== 'reserved' && !permit.hasPreparedCancellation()))
      return;
    await permit.cancelPreparedHand();
    if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
    this.f06CancelledPreparation = Object.freeze({ ...permit.binding });
    this.f06CurrentPermit = null;
  }
  /**
   * Release the unstarted original this process saved (seq 0) and never
   * started (hand delay, 2026-11-19): its capsule is deleted and its permit
   * closed never_started in one SQL transaction, exactly once. The table is
   * then between hands again, so every owner waiting for that boundary (a
   * balancing move, a weekly payout, hand-for-hand) is woken.
   * True when released; false when the release could not be proved, and the
   * caller keeps the existing custody of the saved original.
   */
  protected async cancelF06RetainedPreparedHand(controller: HandController): Promise<boolean> {
    const permit = this.f06CurrentPermit;
    if (
      !permit ||
      permit.recoveryState() !== 'attempted' ||
      this.retainedPreparedOriginalController !== controller
    )
      return false;
    // One exact replay (same identity, same receipt) covers a lost reply.
    let released = false;
    for (let attempt = 0; attempt < 2 && !released; attempt++) {
      try {
        await permit.cancelRetainedPreparedHand();
        released = true;
      } catch (error) {
        if (attempt === 1 || !permit.hasRetainedCancellation()) {
          reportError(
            error,
            'ServerTableEngine.' + this.tableId + '.retained_prepared_cancel_failed'
          );
          return false;
        }
      }
    }
    if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
    this.f06CancelledPreparation = Object.freeze({ ...permit.binding });
    this.f06CurrentPermit = null;
    this.retainedPreparedOriginalController = null;
    this.retainedPublicHandState = null;
    this.preparedOriginalRetentionUnconfirmed = false;
    if (this.handController === controller) this.handController = null;
    this.currentHandDealtStacks.clear();
    if (this.handSpan) {
      try {
        this.handSpan.end();
      } catch {
        // Tracing can never keep a released hand open.
      }
      this.handSpan = null;
    }
    this.shadowRecorder = null;
    this.notifyParkedPauseReadyIfDrained();
    if (this.weeklyHandPause.held()) this.observeWeeklyPayoutDrain();
    return true;
  }
  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  A PERMIT NO HAND WAS STARTED ON IS RELEASED BY THE DEALER THAT TOOK IT
   *  (2026-10-15, Dan: "FIX THE STALLING TOURNAMENT TABLES AT THEIR ROOT
   *  CAUSE.")
   * ═══════════════════════════════════════════════════════════════════════
   *
   * dealHand reserves the next hand's F06 permit (fn_f06_begin_hand) before it
   * builds and starts the controller. Until this method existed the only path
   * that released a permit no hand had started on was a pause or a stop
   * (#4858, written for the maintenance restart). Every other way an attempt
   * could end unstarted - the begin reply lost or refused after SQL committed
   * it (local phase `unknown`), a throw between the reservation and the
   * start, `permit.start` refusing, an early return - left the permit
   * `reserved` in SQL and held in `f06CurrentPermit` while the table kept
   * running. From then on every deal attempt was refused:
   * fn_f06_allocate_hand_number answers `hand_permit_unresolved` (surfaced as
   * f06_allocation_unproven), and a number that did get through met
   * `f06_prior_hand_unresolved` in reserveF06Hand. The dealing loop backs off
   * 3, 6, 12, 24, 30, 30 ... seconds, which takes longer than 180 seconds to
   * reach its tenth error, so the table dealt nothing until GameServer's
   * zombie reaper killed and rebuilt it.
   *
   * Measured on production: every tournament_table_zombie of 2026-10-11 to
   * 2026-10-15 whose table had dealt at all carries exactly one permit above
   * its last committed hand, `reserved` until the rebuild's
   * f06_no_start_continuations receipt turned it `never_started`
   * (ef900c4d / 34605918 and 9aca69d4 / 34605926 at 06:07, released
   * 06:10:48 after the 06:10:25 kills). No hand evidence exists for any of
   * them: the hand never started.
   *
   * Released here, by the same continuation that holds positive local proof
   * of non-actuation (`permit.start` never ran, so the phase is still
   * `reserved`), through the same durable door the maintenance path uses
   * (fn_f06_cancel_prepared_hand), whose SQL refuses any permit with start
   * evidence. A permit whose start was attempted is never touched. A permit
   * in phase `unknown` first replays its exact begin (fn_f06_begin_hand is an
   * idempotent replay for one permit_id) so the cancellation acts on the row
   * SQL actually holds. Returns true when it released a permit.
   */
  protected async resolveUnstartedF06Permit(): Promise<boolean> {
    const permit = this.f06CurrentPermit;
    if (!permit) return false;
    if (permit.recoveryState() === 'unknown') {
      // A stopping dealer cannot prove current ownership for a replay; the
      // existing stop/maintenance custody owns that permit.
      if (!this.running) return false;
      try {
        await permit.reserve();
      } catch (error) {
        // The exact refusal that proves no reservation exists frees the slot.
        if (permit.knownNumberRefusal() && this.f06CurrentPermit === permit) {
          this.f06CurrentPermit = null;
          return true;
        }
        throw error;
      }
      if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
    }
    if (permit.recoveryState() !== 'reserved' && !permit.hasPreparedCancellation()) return false;
    await this.cancelF06PreparedHand();
    this.clearPrefetchedF06HandState();
    return true;
  }
  /** The held F06 permit's local phase, or `none` (diagnostics only). */
  f06PermitPhase(): string {
    return this.f06CurrentPermit?.recoveryState() ?? 'none';
  }
  private f06RecoveryInFlight = false;
  async replayF06OriginalPermit(
    expected: F06HandPermit['binding'],
    ownerCurrent: () => boolean
  ): Promise<void> {
    const permit = this.f06CurrentPermit;
    const assertOriginal = () => {
      if (
        !permit ||
        this.f06CurrentPermit !== permit ||
        !ownerCurrent() ||
        Object.entries(permit.binding).some(
          ([key, value]) => expected[key as keyof typeof expected] !== value
        )
      )
        throw new Error('f06_recovery_owner_changed');
    };
    assertOriginal();
    if (this.f06RecoveryInFlight) throw new Error('f06_recovery_in_flight');
    if (!this.running || !permit || !['unknown', 'reserved'].includes(permit.recoveryState()))
      throw new Error('f06_original_begin_not_replayable');
    this.f06RecoveryInFlight = true;
    try {
      await permit.reserve();
      assertOriginal();
      if (!this.running) throw new Error('f06_dealer_fenced');
    } finally {
      this.f06RecoveryInFlight = false;
    }
  }

  /**
   * The binding of the never-started permit this engine's stopped-custody park
   * released (2026-10-01). The database closed that permit in the park's own
   * transaction, so the permit object is gone, but a break that already holds
   * this table as its stopped original still needs to know which permit the
   * original held. Set only when the park names the permit back; never a
   * source of hand authority.
   */
  private f06ParkReleasedPermit: Readonly<F06HandPermit['binding']> | null = null;
  private f06StoppedMovementProof: string | null = null;
  private f06StoppedMovementGuards = new Map<string, () => void>();
  /** Admit only this positively drained original object under a live, exact
   * two-map retirement reservation. Run movement before that callback returns. */
  async admitF06StoppedOriginalMovement(
    ownerId: string,
    custody: RetirementCustody<ServerTableEngineBase>,
    readExactParkClaim: () => Promise<unknown>
  ): Promise<void> {
    const b = custody.binding;
    const proof = JSON.stringify([
      b.breakId,
      b.tableId,
      b.tableIncarnation,
      b.tournamentId,
      b.custodyId,
      b.durableRevision,
      b.leaseGeneration,
      ownerId,
    ]);
    const assertSource = () => {
      custody.assertCurrent();
      if (
        !ownerId ||
        custody.engine !== this ||
        b.tableId !== this.tableId ||
        this.running ||
        !this.terminal ||
        !this.hasReleasedProcessOwnership() ||
        this.hasSettlementInFlight() ||
        this.postHandTasksPromise !== null ||
        this.tournamentMoveOperations.size !== 0
      )
        throw new Error('f06_stopped_original_custody_unproven');
    };
    assertSource();
    if (this.f06StoppedMovementProof !== proof) {
      if (this.f06StoppedMovementProof) throw new Error('f06_stopped_original_binding_changed');
      /*
       * THE PARK THAT RELEASED THE PERMIT ALREADY PROVED THE NO-START
       * (2026-10-01).
       *
       * Table a2d8a54e ($100 Freeroll 6:00 AM): a lost fn_f06_begin_hand left
       * its permit `unknown`, the zombie watchdog stopped the engine at
       * 11:49:22Z, and the Manager parked the table as this break's stopped
       * original (c0b625dd). The first custody claim missed, and before the
       * retry the :53 maintenance announcement ran the stopped-custody park,
       * which released that never-started permit `never_started` in its own
       * transaction and dropped the permit object. Every later retirement of
       * the break then refused here with `f06_stopped_original_permit_mismatch`
       * because the permit it asked for no longer existed - 426 refusals and a
       * table of nine players that dealt nothing for over an hour.
       *
       * The park's release is the same fact `finishF06OriginalNoStart` writes:
       * the original's hand never started and never can. So a permit the park
       * named back stands in for the live one; the exact park claim is still
       * read and checked before movement is admitted.
       */
      const permit = this.f06CurrentPermit;
      const identity = permit ? permit.binding : this.f06ParkReleasedPermit;
      if (
        !identity ||
        identity.table_id !== b.tableId ||
        identity.lifecycle !== b.tableIncarnation ||
        identity.tournament_id !== b.tournamentId ||
        identity.lease_generation !== b.leaseGeneration
      )
        throw new Error('f06_stopped_original_permit_mismatch');
      if (permit) {
        await this.drainF06NeverStarted();
        assertSource();
        await this.finishF06OriginalNoStart(
          { break_id: b.breakId, custody_id: b.custodyId, revision: b.durableRevision },
          async () => {
            assertSource();
            const row = await readExactParkClaim();
            assertSource();
            return row;
          }
        );
      } else {
        const row = (await readExactParkClaim()) as Record<string, unknown> | null;
        assertSource();
        if (
          this.f06CurrentPermit !== null ||
          !row ||
          row.ok !== true ||
          row.state !== 'park_requested' ||
          row.break_id !== b.breakId ||
          row.custody_id !== b.custodyId ||
          row.revision !== b.durableRevision ||
          row.custody_generation !== identity.lease_generation ||
          row.tournament_id !== identity.tournament_id ||
          row.source_table_id !== identity.table_id ||
          row.lifecycle !== identity.lifecycle
        )
          throw new Error('f06_original_custody_unproven');
      }
      // Retain exact positive evidence even if the post-await map assertion
      // fails. A different binding cannot turn it into new movement authority.
      this.f06StoppedMovementProof = proof;
      assertSource();
    }
    if (
      this.claimedTournamentMovePauseOwners.size > 0 &&
      !this.claimedTournamentMovePauseOwners.has(ownerId)
    )
      throw new Error('f06_foreign_movement_owner');
    this.tournamentMovePauseOwners.add(ownerId);
    this.claimedTournamentMovePauseOwners.add(ownerId);
    this.f06StoppedMovementGuards.set(ownerId, () => {
      custody.assertCurrent();
      if (custody.engine !== this || this.f06StoppedMovementProof !== proof)
        throw new Error('f06_stopped_original_custody_changed');
    });
  }

  async drainF06NeverStarted(): Promise<void> {
    const permit = this.f06CurrentPermit;
    if (!permit) throw new Error('f06_original_permit_missing');
    await permit.drainNeverStarted(
      () => this.stop(),
      () => this.hasReleasedProcessOwnership()
    );
    if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
  }
  async finishF06OriginalNoStart(
    expected: { break_id: string; custody_id: string; revision: string },
    claim: () => Promise<unknown>
  ): Promise<void> {
    const permit = this.f06CurrentPermit;
    if (!permit) throw new Error('f06_original_permit_missing');
    await permit.finishOriginalNeverStartedWithCustody(expected, claim);
    if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
    this.f06CurrentPermit = null;
  }
  async finishF06NeverStarted(
    expected: { break_id: string; custody_id: string; revision: string },
    claim: () => Promise<unknown>
  ): Promise<void> {
    const permit = this.f06CurrentPermit;
    if (!permit) throw new Error('f06_original_permit_missing');
    await permit.finishNeverStartedWithCustody(expected, claim);
    if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
    this.f06CurrentPermit = null;
  }
  /** Existing accepted settlement calls this with its exact committed hand UUID.
   * The SQL evidence check is authoritative; local completion is insufficient. */
  async finishF06AcceptedHand(handNumber: string, evidenceId: string): Promise<void> {
    const permit = this.f06CurrentPermit;
    if (!permit || permit.binding.hand_number !== handNumber)
      throw new Error('f06_hand_identity_mismatch');
    await permit.finish('accepted', evidenceId);
    if (this.f06CurrentPermit !== permit) throw new Error('f06_permit_replaced');
    this.f06CurrentPermit = null;
  }

  private tournamentMovePauseExpiryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private tournamentMoveOperations: Set<Promise<void>> = new Set();
  /** Exact barriers admitted through F06 custody after positive dealer teardown. */
  private readonly f06StoppedMoveOperations = new Set<Promise<void>>();
  private tournamentMoveOperationByOwner: Map<string, Promise<void>> = new Map();
  protected boundaryPauseWaiters: Set<() => void> = new Set();
  protected terminalBoundaryPersistenceGeneration = 0;
  protected terminalBoundaryPendingGenerations: Set<number> = new Set();
  /**
   * The THIRD outcome. A generation this engine's own fence orphaned: not
   * pending, not failed, ABANDONED - with the reason it was abandoned and the
   * instant it happened. See abandonTerminalBoundaryPersistence.
   */
  protected terminalBoundaryAbandonedGenerations: Map<
    number,
    { reason: string; atMs: number; handNumber: number }
  > = new Map();
  protected terminalBoundaryPersistenceFailed = false;
  protected terminalCloseoutDiscardedPreparedHand = false;

  // Bible V8 §1.1.4: Action serialization lock — prevents parallel action processing
  protected actionLock: boolean = false;

  // FIX 211: Bible V8 §1.9 — Track postHandTasks promise to prevent next hand
  // starting before DB stacks are synced (was fire-and-forget, risked stale stacks)
  protected postHandTasksPromise: Promise<void> | null = null;
  private financialPublicationBoundary: FinancialPublicationBoundary | null = null;
  /** Install with the exact lease/engine/maps/incarnation assertion before start.
   * The consumer must also capture/recheck original occupancy per ingress. */
  private authorizeFinancialControllerStart: (() => void) | null = null;
  installFinancialPublicationBoundary(
    ownerCurrent: () => boolean,
    authorizeStart: () => void
  ): void {
    if (this.running || this.financialPublicationBoundary)
      throw new Error('financial_boundary_install_too_late');
    this.financialPublicationBoundary = new FinancialPublicationBoundary(
      ownerCurrent,
      async (work) => {
        const release = await this.acquireSeatBoundary();
        try {
          return await work();
        } finally {
          release();
        }
      }
    );
    this.authorizeFinancialControllerStart = authorizeStart;
  }
  protected async acquireFinancialControllerStart() {
    return this.financialPublicationBoundary
      ? this.financialPublicationBoundary.acquireControllerStart(() =>
          this.authorizeFinancialControllerStart!()
        )
      : null;
  }
  protected dispatchFinancialHandComplete(dispatch: () => Promise<void>): Promise<void> {
    // Canonical handler installs/chains postHandTasksPromise synchronously and
    // captures the original controller before releaseHandWait clears it.
    return this.financialPublicationBoundary
      ? this.financialPublicationBoundary.handComplete(dispatch)
      : dispatch();
  }
  getFinancialPublicationBoundary(): FinancialPublicationBoundary {
    if (!this.financialPublicationBoundary) throw new Error('financial_boundary_not_installed');
    return this.financialPublicationBoundary;
  }

  // Serialize financial departure against asynchronous hand preparation.
  // Release after controller start, not after the hand finishes.
  protected seatBoundaryTail: Promise<void> = Promise.resolve();
  protected async acquireSeatBoundary(): Promise<() => void> {
    if (this.terminal) throw new Error('Table Engine Is Stopping');
    const previous = this.seatBoundaryTail;
    let release!: () => void;
    this.seatBoundaryTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    if (this.terminal) {
      release();
      throw new Error('Table Engine Is Stopping');
    }
    return release;
  }

  // 2026-09-06: the drain's view of the same fact, cleared by the promise
  // rather than by the next hand. See trackSettlementInFlight().
  protected settlementInFlight: Set<Promise<void>> = new Set();
  private settlementStartedAtMs: number | null = null;
  private settlementBlockedNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The one dealing-loop generation owned by this engine instance.
   *
   * This promise is deliberately retained until stop() has joined it.  A
   * detached loop can still finish a hand and create its settlement after the
   * terminal fence is published; releasing process ownership before that
   * continuation exits lets a replacement engine write beside it.
   */
  private dealingLoopPromise: Promise<void> | null = null;

  // FIX 147: Bible V8 §6.3 — Periodic heartbeat check to detect disconnects mid-hand
  // Without this, disconnects are only detected between hands in dealingLoop().
  // Phase 1.2 PR-G-real: rescheduled every 10s through DeadlineScheduler instead
  // of setInterval. The eventId is a constant per table; the callback re-arms
  // itself for the next tick. `heartbeatActive` lets stop() short-circuit any
  // in-flight callback that fires after cancel().
  protected static readonly HEARTBEAT_EVENT_ID = 'heartbeat_check';
  protected static readonly HEARTBEAT_INTERVAL_MS = 10_000;
  protected heartbeatActive: boolean = false;

  /**
   * 2026-08-15 FREEZE FIX (Dan: "the game keeps freezing and not auto playing
   * after a while — get to the root cause and prevent it").
   *
   * Epoch ms of the last OBSERVABLE progress on this table: an accepted action,
   * a turn change, a street dealt, a hand started or settled. `running` cannot
   * serve this purpose — it is a boolean the dealing loop never clears when it
   * dies, so a table whose loop has crashed still reports isRunning() === true
   * forever. That is why ten production tables sat dead for 18+ minutes on
   * 2026-08-15 while discoverCashTables refused to rebuild them: the engines
   * were zombies claiming to be alive.
   */
  protected lastProgressAtMs: number = Date.now();

  /** Consecutive watchdog trips without intervening progress. Escalation tier. */
  protected watchdogTrips: number = 0;

  /**
   * Provenance for the recovery chain after an injected stall. A re-arm can
   * fail and escalate to a kill, so the class survives intermediate records
   * until genuine progress or terminal teardown ends that exact chain.
   */
  protected pendingRecoveryEventClass: EngineRecoveryEventClass | null = null;

  /** 15s clock + 15s time bank + 2s grace + slack. */
  protected static readonly WATCHDOG_STALL_MS = 45_000;

  /** No hand started while the table is dealable. */
  protected static readonly WATCHDOG_IDLE_MS = 90_000;

  /**
   * The longer horizon for a dealing loop that is CYCLING but never dealing.
   *
   * WATCHDOG_IDLE_MS answers "has a hand started lately", which a table
   * waiting on a slow database answers wrongly — and on 2026-08-22 that wrong
   * answer killed every cash table in the fleet 22-30 times in six hours. A
   * loop that is still moving between steps is alive; if it is alive and STILL
   * has not dealt after five minutes with two funded seats, that is a real
   * fault, but it is a different one and it gets its own name.
   */
  protected static readonly WATCHDOG_LOOP_ALIVE_IDLE_MS = 5 * 60_000;

  /**
   * Per-step budget for the between-hands Supabase round trips. Deliberately
   * well under WATCHDOG_IDLE_MS: each step re-stamps the loop phase, so five
   * budgeted steps can outlast the idle window without ever looking wedged.
   */
  protected static readonly DEAL_STEP_BUDGET_MS = 20_000;
  /** Time a physically parked but unclaimed balancer fence may wait for its next sweep. */
  private static readonly TOURNAMENT_MOVE_UNCLAIMED_PARK_MS = 15_000;

  /**
   * Attempts at the opening `loadTable` before start() gives up and lets the
   * engine be rebuilt. Five attempts with exponential backoff span roughly
   * eight seconds — longer than any blip, far shorter than the 180s reaper.
   */
  protected static readonly START_LOAD_ATTEMPTS = 5;
  /**
   * How long one boot read may ride out a database that cannot answer yet
   * (the API has no pool, no schema cache, or is cancelling statements on
   * its timeout) before start() gives the table back to its owner.
   */
  protected static readonly START_READ_OUTAGE_BUDGET_MS = 60_000;
  /**
   * A by-design pause older than this is reported (never killed): 15 min
   * exceeds any plausible hand-for-hand or break coordination window.
   */
  protected static readonly PAUSE_ALARM_MS = 15 * 60_000;

  // Real Player Turn Management
  // Phase 1.2: playerTurnTimer deleted — DeadlineScheduler via PreciseActionTimer is sole timer authority.
  protected playerTurnStartTime: number = 0;
  protected playerTurnDuration: number = 0;
  protected timeBankActivatedThisTurn: boolean = false;
  /**
   * WHICH TURN THE ARMED CLOCK BELONGS TO (2026-11-05).
   *
   * `street:actions:seat` of the controller state at the moment the clock was
   * armed (startTurnTimer). A clock expiry, and a deferred time-bank
   * activation born from one, may only touch the turn they were armed for.
   * Seat identity alone is not enough: the same seat is first to act on the
   * next street, and on 2026-11-05 two horse bank burns landed in the same
   * tick as their clock expiry, so the expiry's automatic bank was published
   * onto the NEXT street's turn, nothing released it, and its countdown fired
   * 20 s later over the brain's decision on a third turn (hands 039c0140 and
   * 8d98aeb8, docs/changelog/2026-11-05-a-clock-expiry-belongs-to-its-turn.md).
   */
  protected turnClockIdentity: string | null = null;
  /**
   * Set when the player whose turn it is drops out of reconnect grace.
   *
   * A time bank is a use-it-or-lose-it asset the player PAYS for. Auto-
   * activating one for somebody whose socket is gone spends it on a decision
   * they cannot make. Cleared by handleTurnChange, so a reconnect inside the
   * same turn restores the normal behaviour, and by every genuinely new turn.
   *
   * This deliberately does NOT touch any deadline. See
   * handlePlayerDisconnectedMidTurn (ServerTableEngineTurns) for why.
   */
  protected timeBankSuppressedThisTurn: boolean = false;
  protected showHandPlayers: Set<string> | null = null; // Bible V8 §4.21: players who voluntarily show hand

  /**
   * ── Dan 2026-08-18: per-CARD voluntary reveal ──
   * "a user should be able to click on any card in their hand, and when
   *  clicked that card or cards always get shown after the hand is over."
   *
   * showHandPlayers is all-or-nothing and only accepts input during showdown.
   * This map holds the finer-grained intent: userId -> the set of hole-card
   * INDEXES that player elected to expose. It is deliberately writable at any
   * point in the hand, because the click happens while the player is still
   * holding the cards - only the reveal is deferred to hand end.
   *
   * It never hides anything that would otherwise be shown; it only adds. A
   * player already revealed by the showdown rule shows everything regardless,
   * and a folded player is still never exposed.
   *
   * Reset per hand alongside showHandPlayers.
   */
  protected showHandCards: Map<string, Set<number>> | null = null;

  // ── Step 4: Ported Core Modules ──
  protected preciseTimer: PreciseActionTimer;
  protected actionValidator: ServerActionValidator;
  protected stateVerifier: StateVerifier;

  // ── Step 5: Ported Supporting Modules ──
  protected timeBankEngine: TimeBankEngine;
  /**
   * VIP time banks 2026-08-17: per-player session accounting. Every player
   * gets a free session base (Bible V8 6.2: 30s); VIP monthly quota
   * (120s/month) and diamond-purchased extensions come from the DB via
   * fn_time_bank_allowance and are consumed via fn_consume_time_bank.
   * initialSeconds/baseSeconds/dbConsumedSeconds let the accounting hook
   * compute exactly how much of each use is DB-backed.
   */
  protected timeBankMeta: Map<
    string,
    {
      initialSeconds: number;
      baseSeconds: number;
      dbConsumedSeconds: number;
      unlimitedActivations?: boolean;
    }
  > = new Map();
  /**
   * Free time-bank seconds every player starts a session with, before any VIP
   * allowance or purchased extension. 2 banks × 20s (Dan 2026-08-18). Was 30
   * (2 × the old 15s grant); it moves with secondsPerUse so a player keeps
   * getting two WHOLE extensions rather than one and a stub.
   */
  protected readonly timeBankBaseSeconds = 40;
  private parkedTimeBanks: Record<string, ParkedTimeBank> = {};
  // The stopped original remains the owner until a same-process identity CAS
  // adopts these actual balances or the matching native park was acknowledged.
  private stoppedTimeBankCustody: {
    handNumber: number;
    cancelledPreparation?: Readonly<F06HandPermit['binding']>;
    cancellationPending?: boolean;
    capturedAt: string;
    disconnectStates: ReturnType<DisconnectEngine['getFsmStatesForTable']>;
    occupancies: Readonly<Record<string, string>>;
    banks: Record<string, ParkedTimeBank>;
  } | null = null;
  private inheritedStoppedTimeBankCustody: ServerTableEngineBase['stoppedTimeBankCustody'] = null;
  private stoppedTimeBankCustodyTransferred = false;
  private stoppedTimeBankDurableReceipt: { transferId: string; capture: unknown } | null = null;
  private acknowledgedTimeBankPark: { handNumber: number; banks: string } | null = null;

  private presenceSave: Promise<void> = Promise.resolve();
  private presenceSavePending = 0;
  private parkedBankSaveComplete = false;
  private maintenanceCheckpointGeneration = 0;
  private readonly timeBankAccountingPending = new Set<Promise<void>>();
  /* AN UNKNOWN TIME-BANK DEBIT IS ASKED AGAIN, BY ITS OWN ID (2026-09-28).
     Every debit now carries a request id to fn_consume_time_bank, which
     (20260928144831) records a receipt in the same transaction as the debit
     and answers a repeated id from that receipt. So an
     answer lost to a timeout is no longer a permanent mystery: asking again
     with the same id returns the receipt if the debit committed and applies it
     exactly once if it did not. This flag is true exactly while such a debit
     is still unanswered, and it clears when every one of them has an answer.
     Before this it could never clear, and on 2026-09-28 one timeout at
     12:17:06Z froze a 335-player freeroll (its manager could not finish its
     stop) and held the restart gate shut for 55 tables. */
  private timeBankAccountingUnconfirmed = false;
  private readonly unresolvedTimeBankDebits = new Map<
    string,
    { userId: string; seconds: number }
  >();
  private timeBankDebitResolution: Promise<void> | null = null;
  /** See persistPresenceForRestart: the delay before the one retry a refused park write gets. */
  protected parkWriteRetryMs = 5_000;
  /**
   * CHIP CONTINUITY (Operation Table Stakes, Slice 0). The engine-side mirror
   * of cash_player_session: the stay clock a player ahead of their buy-in
   * serves before they can leave. The database owns it; this reports
   * transitions and renders the answer. See ChipContinuity.ts.
   */
  protected chipContinuity: ChipContinuityTracker;
  /**
   * CHIP CONTINUITY: players whose leave was REFUSED at settlement (they won
   * the hand they asked to leave during and are now ahead with clock left).
   * They asked to go, so the clock counts for them even though they are sat
   * out, and the heartbeat tick opens the door the moment it reaches zero.
   * Sitting back in withdraws the request. Not persisted: after a restart the
   * seat is an ordinary sat-out seat and the sit-out eviction handles it.
   */
  protected leaveHeldByClock: Map<string, string> = new Map();

  /**
   * HIT AND RUN (owner 2026-11-06): the Seating layer's hold for a leave that
   * still owes hands in profit. The seat is blinded off until they are played.
   */
  protected abstract holdLockedLeave(userId: string, handsRemaining: number): unknown;

  /**
   * HIT AND RUN: hand a held leave on a Lightning anchor to the Lightning
   * departure queue (the seat is in a live Lightning hand). Seating owns it.
   */
  protected abstract deferHeldLightningLeave(
    userId: string,
    seatNumber: number,
    occupancyId: string
  ): Promise<unknown>;

  /**
   * HIT AND RUN: hands this seat still owes in profit before it may leave,
   * read from the mirror at its current stack (0: free to go). The horse
   * rotator asks before choosing who stands up.
   */
  public hitRunHandsOwed(userId: string): number {
    const seat = this.seatedPlayers.find((p) => p.user_id === userId);
    if (!seat) return 0;
    return (
      this.chipContinuity?.leaveLock(userId, this.handCountStack(userId, seat.stack))
        ?.handsRemaining ?? 0
    );
  }

  /**
   * BANK THE WIN (owner 2026-11-10): hands a horse still plays after a big
   * pot before it may leave (one full orbit). The horse rotator asks before
   * choosing who stands up, so no horse leaves the hand after a big pot.
   */
  /**
   * A DRAINING HORSE IS NEVER FOLDED OUT OF A LIVE HAND (2026-11-25): this seat
   * holds unfolded cards in the hand being played, read exactly as leaveTable
   * reads it (the hand controller's state; none between hands). The horse
   * rotator's variety drain asks before choosing which Horse stands up.
   */
  public liveInHand(userId: string): boolean {
    const self = this.handController?.getState()?.players.find((p) => p.user_id === userId);
    return Boolean(self && !self.is_folded);
  }

  public bigPotOrbitHandsOwed(userId: string): number {
    // Durable first (the session row, 20261111174148); memory only before it exists.
    const row = this.chipContinuity?.row(userId);
    const since =
      row && row.hands_since_big_pot !== undefined
        ? (row.hands_since_big_pot ?? undefined)
        : this.horseHandsSinceBigPot.get(userId);
    return orbitHandsOwed(since, this.seatedPlayers.length);
  }

  /** This cash table is a Lightning anchor right now (hands are dealt in its pool). */
  protected isLightningAnchorNow(): boolean {
    return (
      !this.isTournamentTable() &&
      !!this.tableInfo?.cluster_id &&
      this.dealingHaltLock === true &&
      this.dealingHaltReason === 'lightning'
    );
  }

  /**
   * THE STACK THE HAND COUNT IS JUDGED AT (#10740, 2026-11-13). At a classic
   * table the roster stack is this engine's own, settled by its own hands. At
   * a Lightning anchor the chips are played in the pool and settled by the
   * Lightning settlement, which this engine's roster never sees: its stack can
   * read at or below the buy-in while the seat is well in profit, so "owes no
   * hands" was answered from a number hours old. The database's answer (the
   * mirror row, refreshed before every anchor decision) is the seat's real
   * stack; a mirror that has never answered keeps the roster's.
   */
  protected handCountStack(userId: string, rosterStack: number): number {
    if (!this.isLightningAnchorNow()) return rosterStack;
    const fresh = Number(this.chipContinuity?.row(userId)?.stack);
    return Number.isFinite(fresh) ? fresh : rosterStack;
  }

  /**
   * A HELD LEAVE ALONE AT ITS TABLE PLAYS ON IN ITS GAME (2026-11-14).
   *
   * Measured 2026-11-14: when Lightning NLH .25/.50 switched off at 03:33
   * Chicago, nine held leaves each sat alone at a former anchor and were
   * released as "nobody else left to play the owed hands" with 0-3 of 10
   * played, while the same game dealt 23 hands at another table in the next
   * 45 minutes. Hit and run is owed to the game. Before the waiver, the
   * database is asked (fn_owed_leave_plays_on_in_game) whether another table
   * of the same game is dealing; if so the seat stops pending, stays sat out as
   * its blind off and stays held, and the game's consolidation moves it to a table that
   * deals, where the restored hold plays the count out. The database bounds the
   * wait and records every answer. A null answer releases as before. The same
   * question for a person and a horse.
   */
  protected async owedLeavePlaysOnInGame(
    userId: string,
    seated: { seat_number: number; occupancy_id?: string | null; leave_pending?: boolean | null }
  ): Promise<boolean> {
    // The caller asks only at a non-anchor table; a table outside any game has
    // no other table to play on, so it is not asked at all.
    if (!seated.occupancy_id || !this.tableInfo?.cluster_id) return false;
    if (isMaintenanceFrozen()) return true;
    const answer = await owedLeavePlaysOnInGame(
      userId,
      this.tableId,
      seated.seat_number,
      seated.occupancy_id
    );
    if (!answer?.keep) return false;
    if (answer.returned) {
      // Pending is withdrawn so the game may move the seat; the sit-out stays,
      // because at a Classic table the blind off IS the sit-out (holdLockedLeave).
      seated.leave_pending = false;
      console.log(
        `[ServerTableEngine:${this.tableId}] held leave for ${userId} plays on in its game - ${answer.handsRemaining} hands owed`
      );
    }
    return true;
  }

  /** When this anchor last re-read every seat's hand count. */
  private lastAnchorContinuityRefreshAt = 0;
  static readonly ANCHOR_CONTINUITY_REFRESH_MS = 30_000;

  /**
   * AN ANCHOR'S HAND COUNT IS READ, NOT REMEMBERED (2026-11-13).
   *
   * At a Lightning anchor every hand is settled in the pool, so the mirror the
   * horse rotator asks ("does this seat owe hands?", "does it owe a big-pot
   * orbit?") was refreshed only when presence changed - which, for a horse
   * that plays on, is never. A snapshot taken just after a big pot or a win
   * kept answering "owes" for hours, so the off-duty exit kept deferring:
   * 24 horse departures at Lightning anchors on 2026-11-13 against 891 at
   * Classic tables, and a horse an hour past its daily cap with nothing owed
   * in the database. Every seat is re-read here at most every 30 seconds, on
   * the halted loop that already serves the anchor, through the same evaluate
   * the leave door uses. Never during the freeze (evaluate stands down too).
   */
  protected async refreshAnchorContinuity(): Promise<void> {
    if (!this.isLightningAnchorNow() || isMaintenanceFrozen()) return;
    const now = Date.now();
    if (
      now - this.lastAnchorContinuityRefreshAt <
      ServerTableEngineBase.ANCHOR_CONTINUITY_REFRESH_MS
    )
      return;
    const seats = this.seatedPlayers ?? [];
    if (seats.length === 0) return;
    this.lastAnchorContinuityRefreshAt = now;
    await this.chipContinuity.evaluate(
      seats.map((p) => ({ user_id: p.user_id, active: this.isContinuityActive(p.user_id) }))
    );
  }

  /**
   * A QUEUED LIGHTNING LEAVE THAT OWES HANDS GOES BACK TO THE POOL (#10740).
   *
   * A leave asked while the player's chips were in a live Lightning hand is
   * queued: the seat is sat out and pending (fn_request_seat_departure). If
   * that hand left the seat in profit, the cash-out is refused for the hands
   * owed and the leave is held - but the pool never deals a sat-out, pending
   * seat, so the owed hands could never be played and the seat stayed for
   * ever (fifteen seats, the oldest 60 hours, 2026-11-13). The owner's rule
   * for a leave with hands owed is the blind off ("YOU WILL BE BLINDED OFF FOR
   * THE REMAINING HANDS"), which a between-hands leave already gets. This
   * turns the queued leave into exactly that: the database withdraws the
   * voluntary request and returns the seat to the pool
   * (fn_lightning_owed_leave_returns_to_pool, which asks the leave door
   * itself whether hands are owed), and the seat is held as a blind off; the
   * hand host folds or checks it, the settlement counts each hand, and the
   * held leave cashes out through the voluntary door when nothing is owed.
   * People and horses alike. A refusal or a failed call changes nothing and is
   * asked again on the next pass.
   */
  protected async returnOwedLightningLeaveToPool(
    userId: string,
    seated: { seat_number: number; occupancy_id?: string | null; leave_pending?: boolean | null }
  ): Promise<boolean> {
    if (!this.isLightningAnchorNow() || seated.leave_pending !== true || !seated.occupancy_id)
      return false;
    if (isMaintenanceFrozen()) return false;
    const answer = await returnOwedLightningLeaveToPool(
      userId,
      this.tableId,
      seated.seat_number,
      seated.occupancy_id
    );
    if (!answer?.returned) return false;
    seated.leave_pending = false;
    this.lightningDeferredLeaves?.delete(userId);
    this.disconnectEngine.sitBack(this.tableId, userId);
    console.log(
      `[ServerTableEngine:${this.tableId}] queued Lightning leave for ${userId} owes ${answer.handsRemaining} hands - back in the pool as a blind off`
    );
    this.holdLockedLeave(userId, answer.handsRemaining);
    return true;
  }

  /**
   * HIT AND RUN: a held leave whose seat still owes hands in profit. The seat
   * is sat out but BLINDED OFF: dealt in every hand, posting its blinds, and
   * auto-acted (checked or folded) on its turn by the sit-out beat - the
   * tournament sit-out treatment - until the count completes or the profit is
   * gone. A Lightning anchor's held seat is folded by its hand host instead.
   */
  protected isBlindedOff(userId: string): boolean {
    if (this.isTournamentTable() || !this.leaveHeldByClock.has(userId)) return false;
    const seat = this.seatedPlayers.find((p) => p.user_id === userId);
    return (
      !!seat &&
      this.chipContinuity.leaveLock(userId, this.handCountStack(userId, seat.stack)).locked
    );
  }

  /**
   * Dealt in even while sat out: every tournament seat, and a blinded-off cash
   * seat while at least one seat that is actually playing is there to be dealt
   * with it (blinded-off seats never deal a hand among themselves). The deal,
   * the blind and button predictions, dealableCount and the watchdog all read
   * this one predicate, so they cannot disagree about who is in the hand.
   */
  protected dealsInWhileSittingOut(userId: string): boolean {
    return this.isTournamentTable() || (this.isBlindedOff(userId) && this.hasPlayingSeat());
  }

  /** A funded cash seat that is neither sat out nor a held leave. */
  protected hasPlayingSeat(): boolean {
    return this.seatedPlayers.some(
      (p) =>
        p.stack > 0 &&
        !this.leaveHeldByClock.has(p.user_id) &&
        !this.disconnectEngine.isSittingOut(this.tableId, p.user_id)
    );
  }
  /** CHIP CONTINUITY: mid-hand leaves that are system exits (admin kick). */
  protected disconnectEngine: DisconnectEngine;
  protected preActionEngine: PreActionEngine;
  protected atomicStackService: AtomicStackService;

  // ── Step 6: Ported Advanced Modules ──
  protected straddleEngine: StraddleEngine;
  protected runItTwiceEngine: RunItTwiceEngine;
  protected insuranceEngine: InsuranceEngine;

  // ── Step 7: Ported Tournament & Extras Modules ──
  protected chipRaceEngine: ChipRaceEngine;
  protected tableBalancer: TableBalancer;
  protected tableBreakEngine: TableBreakEngine;
  protected engineTelemetry: EngineTelemetry;

  constructor(tableId: string, leaseAuthority: EngineLeaseAuthority | null = null) {
    this.operatorClosureOnlyId =
      leaseAuthority?.scope === 'cash' && leaseAuthority.verified
        ? (leaseAuthority.closureOperationId ?? null)
        : null;
    this.tableId = tableId;
    this.engineLeaseScope = leaseAuthority?.scope ?? null;
    this.engineLeaseVerified = leaseAuthority?.verified ?? false;
    this.engineLeaseGeneration = leaseAuthority?.generation ?? null;
    this.engineLeaseTournamentId =
      leaseAuthority?.scope === 'tournament' ? leaseAuthority.tournamentId : null;
    this.engineLeaseProofDeadlineMonotonicMs = leaseAuthority?.proofDeadlineMonotonicMs ?? null;
    this.ready = new Promise<boolean>((resolve) => {
      this.settleReady = resolve;
    });
    // Construction does not confer table ownership. GameServer first admits
    // this exact generation into its table map; start() then claims the shared
    // scheduler slot with compare-and-swap semantics. A merely constructed
    // contender therefore cannot supersede the dealer it is racing.

    this.chipContinuity = new ChipContinuityTracker({
      tableId,
      isCash: () =>
        !!this.tableInfo && this.tableInfo.arena?.asset !== 'diamonds' && !this.isTournamentTable(),
      isFrozen: () => isMaintenanceFrozen(),
      canMutate: () => this.lifecycleCanMutate(),
      evaluate: evaluateCashSessions,
      report: reportError,
    });

    // Initialize ported core modules
    // Routine start/cancel/expiry events need no console observer. The
    // timer still owns its expiry callbacks and reports callback failures.
    // Live sample 2026-09-08: 855 log writes per 10 seconds across the fleet.
    this.preciseTimer = new PreciseActionTimer();
    this.actionValidator = new ServerActionValidator((event) => {
      console.warn(
        `[ServerTableEngine:${tableId}] Action rejected: ${event.code} - ${event.reason}`
      );
    });
    this.stateVerifier = new StateVerifier((event) => {
      // 2026-08-17: SAY WHICH CHECK FIRED.
      //
      // This used to report only the COUNT — "1 issue(s) in hand #58" — and
      // discard event.violations entirely. Production is emitting these on 236
      // distinct hands per hour, and from the message alone it was impossible
      // to tell whether that was a benign COMMUNITY_CARD_COUNT blip or a
      // CHIP_CONSERVATION / DUPLICATE_CARD event, which are money- and
      // dealing-integrity failures. A verifier that fires but will not say what
      // it found cannot be triaged, so in practice it was ignored.
      //
      // The error reporting fingerprint is now per violation TYPE rather than one bucket
      // for everything, so a rare DUPLICATE_CARD cannot stay buried under
      // thousands of routine events. It is also greppable per class:
      //   grep 'STATE INTEGRITY' | grep CHIP_CONSERVATION
      const detail = event.violations
        .map((v) => `${v.severity.toUpperCase()} ${v.type}: ${v.message}`)
        .join(' | ');
      const types = [...new Set(event.violations.map((v) => v.type))].sort().join(',');
      reportError(
        new Error(
          `[ServerTableEngine:${tableId}] STATE INTEGRITY VIOLATION in hand #${event.handNumber} ` +
            `(${event.violationCount} issue(s)) [${types}] ${detail}`
        ),
        `ServerTableEngine.STATE_INTEGRITY_VIOLATION.${types || 'UNKNOWN'}`
      );
    });

    /* THE HUB LEG OF THE SWEEP BELOW, HOISTED (2026-09-20).
       `bridgeToHub` in Step 6 is the helper the 2026-09-08 sweep wrote for
       engines whose ONLY consumer was a console line. Two engines built in
       Step 5 below were not in that sweep because they were not silent: the
       time bank feeds DB accounting and the pre-action engine feeds the
       player's own private frame. Each already had a consumer, so neither
       read as lost - and neither was reaching THE TABLE. Same transport, so
       the same helper, split here into the emit half that Step 5 needs
       without Step 6's console line (those two callbacks log the player id,
       which `bridgeToHub` does not). One hub broadcast shape, one place. */
    const emitToHub = (event: { type: string } & Record<string, unknown>) =>
      this.emitSubEngineEvent(event);

    // Step 5: Initialize supporting modules
    this.timeBankEngine = new TimeBankEngine(this.preciseTimer, (event) => {
      if (this.retainedCompletionBankConsumer) {
        this.retainedCompletionBankConsumer(event);
        return;
      }
      if (this.handContinuation)
        this.handContinuation.enqueue({
          type: 'CONTINUATION_TIME_BANK',
          event:
            event.type === 'TIME_BANK_ACTIVATED'
              ? {
                  ...event,
                  seat: this.handController
                    ?.getState()
                    .players.find((p) => p.user_id === event.playerId)?.seat,
                  // The turn whose clock spent this bank. Publication is
                  // refused for any other turn (resumeContinuationTimeBankActivation).
                  turnIdentity: this.turnClockIdentity,
                }
              : event,
        });
      else this.dispatchContinuationTimeBank(event);
    });
    this.disconnectEngine = new DisconnectEngine(this.preciseTimer, (event) => {
      console.log(
        `[ServerTableEngine:${tableId}] Disconnect: ${event.type} player=${event.playerId}`
      );
      // AUDIT FIX 2026-07-19: when a player reconnects DURING their own turn,
      // the disconnect countdown is cancelled but no action timer was ever
      // armed (onPlayerTurn returned false and handleTurnChange bailed). The
      // hand then stalls until the 10-minute void — a griefing / stack-reclaim
      // exploit. Re-arm the normal turn timer for the reconnecting player.
      // SIT-OUT VISIBILITY 2026-08-21: DisconnectEngine state was in-memory
      // only — nothing ever wrote table_seats.is_sitting_out, yet that column
      // is the client's source of truth (initial seat load AND the realtime
      // table_seats subscription both map it to the greyed seat state). A
      // sat-out player — voluntary or forced after 3 timeouts — looked fully
      // active to everyone, including themselves. Persist both transitions;
      // Gameplay stays synchronous. The original explicit persistence owns
      // ordered, exact-occupancy Lightning publication after the database ACK.
      if (event.type === 'PLAYER_SAT_OUT' || event.type === 'PLAYER_SAT_BACK') {
        const sittingOut = event.type === 'PLAYER_SAT_OUT';
        const satPlayer = this.seatedPlayers.find((p) => p.user_id === event.playerId);
        const occupancyId = satPlayer?.occupancy_id;
        /* A horse the strike ladder sat out has lost its seat: nothing on the
           platform sits a horse back in (sitBack is POST /sitout only), so a
           cash seat is evicted after 2 orbits / 5 minutes and a tournament
           seat is blinded off. Counted fleet-wide so it can page (Dan
           2026-09-11). Twelve were parked this way at 14:55 UTC that day. */
        if (sittingOut && event.reason === 'forced') {
          try {
            EngineMetrics.forcedSitOutsTotal.inc(1, {
              audience: satPlayer?.is_horse ? 'horse' : 'human',
              format: this.tableFormat(),
            });
          } catch {
            /* metrics must never affect gameplay */
          }
        }
        /* A CONNECTED PLAYER FORCE-SAT-OUT IS AN INCIDENT THE MOMENT IT
           HAPPENS (Dan 2026-12-06, Coachtim68's satellite): their app was
           still there and the ladder took the seat anyway. Sitting back in
           resolves it. Fire-and-forget; reads no horse flag (10.5). */
        if (sittingOut && event.reason === 'forced') {
          if (this.disconnectEngine.isConnected(this.tableId, event.playerId)) {
            signalPlayerTimeout({
              kind: 'forced_sit_out',
              failing: true,
              userId: event.playerId,
              tableId: this.tableId,
              tournamentId: this.tableInfo?.tournament_id ?? null,
              handNumber: this.handCount,
              detail: { consecutiveTimeouts: event.consecutiveTimeouts ?? null },
            });
          }
        } else if (!sittingOut) {
          signalPlayerTimeout({
            kind: 'forced_sit_out',
            failing: false,
            userId: event.playerId,
            tableId: this.tableId,
            tournamentId: this.tableInfo?.tournament_id ?? null,
            handNumber: this.handCount,
          });
        }
        if (sittingOut && event.reason === 'forced' && satPlayer?.is_horse) {
          try {
            EngineMetrics.horseForcedSitOutsTotal.inc(1, { format: this.tableFormat() });
          } catch {
            /* metrics must never affect gameplay */
          }
        }
        if (!occupancyId) return;
        const key = `${this.tableId}:${event.playerId}:${occupancyId}`;
        if (this.committedSeatSitOut.has(key)) return;
        const state = this.disconnectEngine.getState(this.tableId, event.playerId);
        const version = state ? (this.seatSitOutVersions.get(state) ?? 0) + 1 : 0;
        if (state) this.seatSitOutVersions.set(state, version);
        void this.seatSitOutPersistence
          .persist(this.tableId, event.playerId, occupancyId, sittingOut, () => {
            const current = this.disconnectEngine.getState(this.tableId, event.playerId);
            return (
              (current === state && (!state || this.seatSitOutVersions.get(state) === version)) ||
              current?.isSittingOut === sittingOut
            );
          })
          .catch((err) => {
            reportError(err, 'ServerTableEngine.' + this.tableId + '.sitout_persist_threw');
          });
      }
      if (event.type === 'PLAYER_DISCONNECTED') {
        this.handlePlayerDisconnectedMidTurn(event.playerId);
      }
      if (event.type === 'PLAYER_RECONNECTED') {
        // ── ADDITIVE observability (#5): WS reconnect counter ──
        try {
          EngineMetrics.wsReconnectsTotal.inc(1);
        } catch {
          /* metrics must never affect gameplay */
        }
        this.rearmTurnTimerIfCurrent(event.playerId);
        // FIX 2 (2026-07-24): re-deliver hole cards for the current hand. The
        // public snapshot is re-sent by the hub on reconnect, but hole cards
        // are not — without this a reconnecting player sees a live action
        // clock but a blank hand and gets auto-folded at the deadline.
        this.detachTableWork('rePushHoleCards', this.rePushHoleCards(event.playerId));
      }
    });
    this.preActionEngine = new PreActionEngine((event) => {
      console.log(
        `[ServerTableEngine:${tableId}] PreAction: ${event.type} player=${event.playerId}`
      );
      /* 2026-09-04 (disconnect audit item 11): THE ENGINE'S COPY IS THE ONE
         THE BAR SHOWS. Pre-actions were one-way - the client pushed them and
         nothing ever read the armed state back - so a reconnect could leave
         the bar dark while the engine was armed, or lit while the engine had
         invalidated it. Every change to the engine's copy now goes to the
         player's own sockets as a private frame; the client reconciles its
         bar to it, and asks for it again on RESYNC (rePushPreAction).

         EXCEPT THE EXECUTION ITSELF (2026-09-08 sweep). executePreAction
         deletes the entry and emits PRE_ACTION_EXECUTED synchronously, at
         the top of handleTurnChange, BEFORE the visible beat, the snapshot
         and the turn_change. Pushing "nothing armed" here reached the hero
         ahead of the snapshot that put them on the clock, so the client's
         bar disarmed, its suppression of every "your turn" surface
         (heroPromptedToAct) had nothing to key on, and the bell, the ring,
         the clock and the panel all fired for a turn the engine was already
         taking - Dan's "it still prompts you" glitch, alive underneath two
         fixes that were correct on paper. The executed action lands ~250ms
         later and the client clears its own arm when it sees it
         (heroLastAction); a REJECTED pre-action is pushed explicitly from
         handleTurnChange's fallthrough, with a reason, so the bar clears and
         the player is prompted at once. RESYNC still re-sends the engine's
         copy, so a reconnect converges either way. */
      if (event.type === 'PRE_ACTION_EXECUTED') {
        /* THE EXECUTION IS A PUBLIC FACT (2026-09-20). The paragraph above is
           about the player's OWN bar and stands unchanged: nothing is pushed
           to the hero here. What was missing is the other audience. The table
           chat has built "Player 1a2b auto-folded" from this event since
           useTableChat was written (src/hooks/useTableChat.ts), and the event
           never left the process, so a pre-action was the one way to act at
           this table without the table being told.

           ONLY THIS TYPE. PRE_ACTION_SET / _INVALIDATED / _CLEARED say what a
           player has ARMED but not yet played - live information about a
           future decision, which is why they go to that player's sockets
           alone via pushPreActionToPlayer. Broadcasting them would hand every
           opponent a read on an unmade decision. Narrowed to the four fields
           the chat line reads; `action` and `amount` describe the move the
           engine is about to apply in the open anyway. */
        emitToHub({
          type: event.type,
          tableId: event.tableId,
          playerId: event.playerId,
          action: event.action,
          amount: event.amount,
        });
        return;
      }
      this.pushPreActionToPlayer(
        event.playerId,
        event.type === 'PRE_ACTION_INVALIDATED'
          ? { reason: 'invalidated' }
          : event.type === 'PRE_ACTION_CLEARED'
            ? { reason: 'cleared' }
            : undefined
      );
    });
    this.atomicStackService = new AtomicStackService((event) => {
      console.log(`[ServerTableEngine:${tableId}] Stack: ${event.type}`);
    });

    // Step 6: Initialize advanced modules
    /* ONTO THE HUB, NOT INTO A CONSOLE.LOG (final sweep 2026-09-08). Three
       engines here still reported their events to a console line and nowhere
       else, the same defect class InsuranceEngine (above) and TableBalancer
       (below) were repaired for on 2026-08-28. A straddle is real chips
       posted, a chip race is a chip transfer, a table break is a seat path:
       each now goes out on the table's hub in the snake_case the wire uses,
       so a client - and the shadow recorder - can see it. Unknown types are
       ignored by the client, so nothing changes on screen until a handler
       exists; what changes is that the fact is no longer lost. */
    const bridgeToHub = (label: string, event: { type: string }) => {
      console.log(`[ServerTableEngine:${tableId}] ${label}: ${event.type}`);
      emitToHub(event as { type: string } & Record<string, unknown>);
    };
    this.straddleEngine = new StraddleEngine((event) => bridgeToHub('Straddle', event));
    this.runItTwiceEngine = new RunItTwiceEngine((event) => {
      console.log(`[ServerTableEngine:${tableId}] RIT: ${event.type}`);
    });
    this.insuranceEngine = new InsuranceEngine((event) => {
      console.log(`[ServerTableEngine:${tableId}] Insurance: ${event.type}`);
      // POKERBROS PARITY 2026-08-26: accept/decline/settle used to die in this
      // console.log (same defect class as the rakeback events below). The
      // reference flow shows every seat a "waiting" bar while the leader
      // decides and a table-wide notice when they answer - none of which can
      // exist if the decision never leaves the process. INSURANCE_OFFERED is
      // NOT forwarded here: broadcastInsuranceOffers already emits the
      // context-rich 'insurance_offers' event for it.
      if (
        event.type === 'INSURANCE_ACCEPTED' ||
        event.type === 'INSURANCE_DECLINED' ||
        event.type === 'INSURANCE_SETTLED' ||
        // EV CASHOUT 2026-08-28: the third decision, table-wide like the others.
        event.type === 'INSURANCE_CASHED_OUT'
      ) {
        try {
          const playerId = String((event as Record<string, unknown>).playerId ?? '');
          const username =
            this.seatedPlayers.find((p) => p.user_id === playerId)?.username || 'Player';
          this.hub?.emitEvent(this.tableId, {
            ...(event as unknown as Record<string, unknown>),
            type: event.type.toLowerCase(), // insurance_accepted / _declined / _settled / _cashed_out
            username,
            table_id: this.tableId,
          });
        } catch {
          /* broadcast failure is non-fatal */
        }
        // OBSERVABILITY 2026-08-28: the decision funnel, durable. 'offered'
        // rows come from broadcastInsuranceOffers; these are the outcomes.
        // Fire-and-forget — the log must never touch gameplay.
        try {
          const ev = event as unknown as Record<string, unknown>;
          logInsuranceOfferEvent({
            tableId: this.tableId,
            clubId: this.tableInfo?.club_id ?? null,
            handNumber: this.handCount,
            playerId: String(ev.playerId ?? ''),
            event:
              event.type === 'INSURANCE_ACCEPTED'
                ? 'accepted'
                : event.type === 'INSURANCE_DECLINED'
                  ? ev.source === 'timeout'
                    ? 'timeout'
                    : 'declined'
                  : event.type === 'INSURANCE_CASHED_OUT'
                    ? 'cashed_out'
                    : 'settled',
            equityPercent: typeof ev.equity === 'number' ? ev.equity : null,
            premium: typeof ev.premium === 'number' ? ev.premium : null,
            insuredAmount:
              typeof ev.insuredAmount === 'number'
                ? ev.insuredAmount
                : typeof ev.cashoutAmount === 'number'
                  ? ev.cashoutAmount
                  : null,
            pot: null,
            street: null,
          });
        } catch {
          /* observability failure is non-fatal */
        }
      }
    });
    /**
     * WEIGHTED CONTRIBUTED RAKE (Dan 2026-08-29): RakebackEngine is DELETED,
     * not just disabled. It was the FIX 144 equal-share accumulator — inert
     * since RAKE-AUDIT 2026-07-24 (its in-memory totals were never flushed,
     * its tiers disagreed with the authoritative RakebackSettlerService), and
     * equal-share attribution itself is retired. Durable rakeback runs
     * exclusively through rake_records -> RakebackSettlerService, which now
     * allocates via services/rakeAllocation.ts (weighted contributed). The
     * TABLE_BALANCE_EXECUTED hub bridge below (Dan 2026-08-23) is untouched;
     * the client's `rakeback_distributed` listener stays as a no-op — this
     * engine never emitted it while disabled either.
     */

    // Step 7: Initialize tournament & extras modules
    this.chipRaceEngine = new ChipRaceEngine((event) => bridgeToHub('ChipRace', event));
    this.tableBalancer = new TableBalancer((event) => {
      console.log(`[ServerTableEngine:${tableId}] TableBalancer: ${event.type}`);
      if (event.type === 'TABLE_BALANCE_EXECUTED') {
        try {
          this.hub?.emitEvent(this.tableId, {
            ...(event as unknown as Record<string, unknown>),
            type: 'table_balance_executed',
            table_id: this.tableId,
          });
        } catch {
          /* broadcast failure is non-fatal */
        }
      }
    });
    this.tableBreakEngine = new TableBreakEngine((event) => bridgeToHub('TableBreak', event));
    this.engineTelemetry = new EngineTelemetry((event) => {
      console.log(
        `[ServerTableEngine:${tableId}] Telemetry: activeTables=${(event as any).activeTables}`
      );
    });

    console.log(`[ServerTableEngine] Created for table ${tableId}`);
  }

  /**
   * Phase 1.1 PR-2: Inject the authoritative state hub. Call this right after
   * construction (before start). Once set, every broadcastCurrentState() also
   * publishes to the hub so connected WebSocket clients receive the payload
   * directly, in addition to the legacy Supabase Realtime broadcast. The
   * Supabase path is removed in PR-5 once WS is verified in production.
   */
  public setHub(hub: TableStateHub): void {
    this.hub = hub;
  }

  /**
   * The button (dealer) seat of the most recently dealt hand. Used by the
   * TournamentEngine's table balancer to pick the correct player to move
   * (B6: the player who is big blind due next). Returns 0 before the first
   * hand is dealt, in which case the balancer falls back to its stack-based
   * heuristic.
   */
  public getCurrentButtonSeat(): number {
    return this.currentHandDealerSeat;
  }

  /** ADDITIVE (#1): map an engine blind-posting `type` string to a typed BlindKind. */
  protected shadowBlindKind(t: string): BlindKind {
    if (
      t === 'small_blind' ||
      t === 'big_blind' ||
      t === 'ante' ||
      t === 'straddle' ||
      t === 'kill_blind'
    )
      return t;
    if (t === 'sb') return 'small_blind';
    if (t === 'bb') return 'big_blind';
    return 'small_blind';
  }

  /**
   * Start the dealing pipeline
   */

  /**
   * HOW MANY SEATS BEFORE A HAND IS DEALT (Dan 2026-08-25).
   *
   * `auto_start_players` has been a slider on the creation screen since
   * February and was read by nothing: the dealing loop, the start-up wait and
   * the stall watchdog each hard-coded 2. A host could set AutoStart to 5, and
   * the table dealt three-handed anyway.
   *
   * It lives here, on the base, because THREE call sites have to agree about
   * it. They already had to agree about the old constant — the watchdog's own
   * comment says "mirror dealingLoop's predicate exactly, so the watchdog's
   * idea of 'this table should be dealing' cannot disagree with the loop's" —
   * and a table whose loop waits for 5 while the watchdog wants 2 is a table
   * the watchdog kills and rebuilds every ninety seconds.
   *
   * Clamped at 2 because the column carries no CHECK constraint and a hand of
   * one is not a hand. A tournament table ignores the setting entirely: its
   * field size is decided by the tournament, not by a cash-table slider.
   */
  /**
   * ── THE VARIANT THIS TABLE ACTUALLY DEALS (Dan 2026-08-25) ──────────────
   *
   * Pineapple is a fully built variant: three hole cards, its own discard
   * street, its own timer, `pineapple_discard` wired through BettingStructure
   * and HandController. The toggle on the creation screen was simply never
   * connected to it — `pineapple_holdem` is a boolean column with no reader,
   * sitting beside a `game_variant` the engine reads for everything.
   *
   * So this is mapping, not building. A Hold'em table with the switch on is
   * dealt as pineapple; every other variant is left exactly as it is, because
   * "Pineapple PLO" is not a game and a stray flag must not silently turn a
   * PLO table into one.
   */
  /**
   * VARIANT OVERRIDE 2026-08-28 (spec §10.1): the variant of the hand that is
   * LIVE right now — the HandController's own config when a hand is running
   * (which carries the bomb-pot override variant on override hands), the
   * table's dealt variant otherwise. This is the ONE seam every "what game is
   * this hand" consumer reads: bettingStructureFields (the snapshot the
   * client's bet slider obeys), the legal-action clamps in Turns, the horse
   * evaluator's variant, and the hand-history write. Reading
   * tableInfo.game_variant directly at any of those sites would deal a PLO
   * bomb hand and then price it like Hold'em.
   */
  protected activeHandVariant(): string {
    return this.handController?.getGameVariant?.() ?? this.dealtGameVariant();
  }

  protected dealtGameVariant(): string {
    const variant = String(this.tableInfo?.game_variant || 'nlh').toLowerCase();
    if (variant === 'pineapple') return 'pineapple';
    const wantsPineapple = (this.tableInfo as { pineapple_holdem?: boolean } | null)
      ?.pineapple_holdem;
    if (wantsPineapple === true && (variant === 'nlh' || variant === 'nlhe')) return 'pineapple';
    return variant;
  }

  protected minPlayersToDeal(): number {
    if (this.isTournamentTable()) return 2;
    const configured = Number(this.tableInfo?.auto_start_players);
    return Number.isFinite(configured) && configured > 2 ? Math.floor(configured) : 2;
  }

  /**
   * The deal threshold, for callers OUTSIDE the engine (2026-08-27).
   *
   * GameServer's zombie reaper decides "should this table be dealing?" and
   * until now answered with a hard-coded `player_count >= 2` — the same
   * disagreement the header above warns about, in the one caller that could
   * not see this method because it was protected. A table with
   * auto_start_players = 5 and 2-4 seats makes no progress BY DESIGN, and the
   * reaper called that a zombie and rebuilt its engine every 180 seconds,
   * forever. One definition of "enough players", visible to everyone who
   * needs it.
   */
  public dealThreshold(): number {
    return this.minPlayersToDeal();
  }

  /**
   * ── RIT CONFIG IS RE-READ, NOT REMEMBERED (2026-08-27) ──────────────────
   *
   * This block used to live inline in start(), which runs ONCE per engine
   * process. So `run_it_twice`, `allow_run_it_twice`, `run_it_twice_enabled`,
   * `insurance_enabled` and `run_it_mode` were sampled at boot and never
   * looked at again: an owner turning insurance on, or run-it-twice off,
   * changed nothing at all until the table's engine happened to restart.
   *
   * Production hand #3046089 is that defect: cash table d9d3c3b3 dealt three
   * boards and split a 1470 pot without one player at the table being shown a
   * prompt, off configuration the engine had been holding since it booted.
   *
   * ── WHAT THIS METHOD DOES *NOT* DO ANY MORE (merge note, 2026-08-27) ────
   *
   * The extraction was written when FIX 92 ended `ritEffective = ritEnabled &&
   * !insuranceEnabled` — "insurance takes priority, RIT is disabled". That
   * force-disable was RETIRED on 2026-08-26 by Dan's leader-seat ruling and
   * the body below is the retired-it version, not the extracted one: when both
   * features are on, the run-it-multi-times question comes FIRST and insurance
   * engages only if the hand resolves to a single run ("THE INSURANCE PART
   * PICKED UP ON THE TURN. AFTER THE RUN IT TWICE WAS DECLINED").
   *
   * Per-HAND exclusivity still holds absolutely — a hand that deals extra
   * boards never carries an insurance contract, and an insured hand always
   * runs exactly once — but it is enforced by the runout dispatch
   * (`ritFirst` in handleAllInRunout), not by switching the feature off here.
   * So do not restore the `&& !insuranceEnabled` term: hand #3046089 needed
   * the configuration RE-READ, which is what this method is for, and did not
   * need the table's RIT switch overridden.
   *
   * It is called from start() AND from ServerTableEngineRunout at the top of
   * handleAllInRunout — the last instant before an offer can be made, and the
   * only place in the hand where the answer matters. That is deliberately
   * tighter than "hand start": there is no window between the re-read and the
   * decision for the two to disagree, and no code path can reach the offer
   * without passing through it.
   *
   * THE CAVEAT THAT USED TO BE HERE IS GONE (2026-09-09, lane E). It read:
   * "`this.tableInfo` is itself a cached snapshot ... this method re-reads the
   * freshest values the PROCESS has; it does not re-read the DATABASE. Adding
   * a per-hand `loadTable` for these five columns is a separate decision ...
   * and is deliberately NOT taken here."
   *
   * That was the correct call while a table's rules were set once by a host.
   * It stopped being correct at Gate 5, when `fn_cash_apply_ruleset` began
   * rewriting the four run-it columns from the game's template on every
   * cluster tick - and it showed up as `NLH 0.50/1 Classic` offering Run It
   * Twice on four of its five tables and not on the fifth, with a must-move
   * carrying players between them mid-session.
   *
   * `refreshRakeConfig` now re-reads those columns (throttled, one row, at the
   * hand boundary) and calls this method afterwards, so the RIT engine is
   * compiled from the fresh row rather than the boot one. This method itself
   * is unchanged: it still reads `this.tableInfo`, which is now kept current.
   *
   * Returns `insuranceEnabled` so start() can keep configuring the insurance
   * engine from the same computation. The insurance engine is deliberately NOT
   * re-configured per hand: start() sets only `enabled` on it, while other call
   * sites set `houseMargin` and `offerTimeoutSeconds` too, so a partial
   * re-configure mid-flow would silently drop them. The runout dispatch reads
   * the RIT engine's own `isEnabled` for its sequencing, so the two cannot
   * drift apart.
   */
  protected applyRunItTwiceConfig(): { ritEffective: boolean; insuranceEnabled: boolean } {
    // No table row loaded yet: leave whatever configuration is already in
    // place rather than reconfiguring from nothing.
    if (!this.tableInfo) return { ritEffective: false, insuranceEnabled: false };

    // ═══════════════════════════════════════════════════════════════════════
    // FIX 92 (HISTORY): RIT and Insurance used to be mutually exclusive at
    // CONFIGURE time — "RUN IT TWICE AND INSURANCE ARE NOT ALLOWED ON THE
    // SAME TABLE", insurance taking priority and RIT being switched off. See
    // the SEQUENCING note below for what replaced it on 2026-08-26.
    // ═══════════════════════════════════════════════════════════════════════
    // RIT INTENT FIX 2026-08-18: the engine read `run_it_twice_enabled`,
    // a column NOTHING in the product ever writes (39 of 710 open tables
    // true, likely a one-off script). The creation surfaces write
    // `run_it_twice` (CreateTableModal) and `allow_run_it_twice`
    // (TableCreationPage) - each defaulting the OTHER to true - and the
    // lobby advertises the feature off `run_it_twice`. So the lobby said
    // "run it twice" on ~every table while the engine had it off on 94%
    // of them, and no offer ever fired in live traffic. Owner intent:
    // OFF means at least one user-written column is false; the legacy
    // engine column is honored as an additional ON override.
    // TOURNAMENT GATE 2026-08-18 — CONFIRMED CASH-ONLY BY DAN 2026-08-26:
    // "run it twice or 3 times is a cash game only area. it should never
    // be in MTT, SPINS OR HEADS UP." The gate was briefly lifted the same
    // day and reinstated within the hour on that ruling — RIT is a product
    // decision, cash tables only, not merely a numeric limitation.
    //
    // (The original numeric reason still stands as history: per-board
    // splits produce fractional amounts while tournament_players.chips is
    // INTEGER — the sync floors, destroying chips; live 3-run tournament
    // hand 41627f9a split 1760.88 into 586.96/1173.92 before the gate went
    // in. dealAndResolveRIT now carries an integer-exact tournament branch
    // as DEFENSE IN DEPTH: unreachable while this gate holds, but if the
    // gate ever regresses, that branch makes the 41627f9a chip destruction
    // impossible rather than merely unlikely.)
    const ritIsTournament =
      !!this.tableInfo.tournament_id || this.tableInfo.game_type === 'tournament';
    /**
     * HEADS-UP TABLE GATE (2026-09-13). The ruling quoted above names three
     * places run-it-twice never goes - MTT, Spins, HEADS UP - and for eighteen
     * days the code enforced two of them. Every heads-up TABLE on the platform
     * happens to be a tournament (the 2-seat heads-up SNG shapes in
     * TournamentRecurringService), so the tournament gate covered it by
     * accident; the first 2-seat cash table would have offered the question.
     *
     * A heads-up table is a table FORMAT: two seats. It is not a two-way
     * all-in on a full ring - that is the ordinary run-it-twice hand, and the
     * reference recordings that shaped this feature are exactly that.
     */
    const ritIsHeadsUpTable =
      Number(this.tableInfo.max_players) > 0 &&
      Number(this.tableInfo.max_players) <= HEADS_UP_SEATS;
    const ritEnabled =
      !ritIsTournament &&
      !ritIsHeadsUpTable &&
      (((this.tableInfo.run_it_twice ?? true) && (this.tableInfo.allow_run_it_twice ?? true)) ||
        (this.tableInfo.run_it_twice_enabled ?? false));
    // ALL-CASH INSURANCE 2026-08-26 (Dan): insurance is a CASH feature.
    // The ledger step was already cash-only (ServerTableEngineSettlement
    // gates on !isTournamentTable), but the engine itself never refused a
    // stray insurance_enabled flag on a tournament row - which would have
    // moved seat chips with NO bank ledger behind them. Same gate as RIT.
    const insuranceEnabled = (this.tableInfo.insurance_enabled ?? false) && !ritIsTournament;
    // SEQUENCING 2026-08-26 (Dan's leader-seat recording): FIX 92 used to
    // force-disable RIT here whenever insurance was on ("insurance takes
    // priority"). The reference table runs BOTH: the run-it-multi-times
    // question comes FIRST, and insurance engages only when the hand
    // resolves to a single run ("THE INSURANCE PART PICKED UP ON THE TURN.
    // AFTER THE RUN IT TWICE WAS DECLINED"). Per-HAND exclusivity still
    // holds - a hand that deals extra boards never carries an insurance
    // contract, and an insured hand always runs exactly once - it is now
    // enforced by the runout dispatch (handleAllInRunout), not by turning
    // the feature off.
    const ritEffective = ritEnabled;

    // Bible V8 §4.20 + FIX 98: Configure Run It Twice engine
    /**
     * Dan 2026-08-25: run_it_mode reaches the engine at last. Read
     * DEFENSIVELY and additively — see RITConfig.mode. The column is the
     * string 'none' on all 46 live tables while run-it-twice is genuinely on
     * via the three boolean columns, so a mode that gated `enabled` would
     * have switched the feature off across the whole platform. It can only
     * ever REMOVE the question, never the feature.
     */
    const ritMode = String(this.tableInfo.run_it_mode || '').toLowerCase();
    this.runItTwiceEngine.configure(this.tableId, {
      enabled: ritEffective,
      mode:
        ritMode === 'mandatory_three'
          ? 'mandatory_three'
          : ritMode === 'mandatory_twice'
            ? 'mandatory_twice'
            : ritMode === 'player_choice'
              ? 'player_choice'
              : 'none',
      // POKERBROS PARITY 2026-08-26 (Dan's reference recordings): one shared
      // 25-second countdown covers the chooser AND every responder — the
      // reference panel shows "Countdown: 25s" ticking for the whole
      // decision, not 5s + 10s phases. The engine's DeadlineScheduler
      // auto-declines at this same deadline, and the wire events now carry
      // it (deadline_ts) so every client renders the same clock.
      autoDeclineTimeout: 25,
      maxRuns: 3, // Support up to 3 boards (Dan's rules: player can choose 1/2/3)
      chooserTimeout: 25,
      responderTimeout: 25,
    });

    return { ritEffective, insuranceEnabled };
  }

  async start(): Promise<void> {
    /* A REFUSAL TO START SETTLES `ready` (final sweep, 2026-09-08). These three
       throws sit BEFORE the try whose catch settles `ready` false, so an engine
       refused here left `ready` pending for ever - and GameServer's readiness
       tracker, `GET /state`, `GET /actions`, the tournament manager and the
       cluster controller's wake job all await that promise with no deadline.
       The refusal is still a throw for the caller; it is just no longer a
       promise nobody can collect. `stop()` and `killForRestart()` settle it
       too, so a second settle is a no-op. */
    if (this.terminal || this.teardownPromise) {
      this.settleReady(false);
      throw new Error(`Table engine ${this.tableId} is terminal and cannot be restarted`);
    }
    if (this.running) return;
    if (!this.engineLeaseAuthorityIsCurrent()) {
      this.expireEngineLeaseAuthority();
      this.settleReady(false);
      throw new Error(`Table engine ${this.tableId} has no current distributed lease proof`);
    }
    if (!this.claimProcessOwnership()) {
      this.settleReady(false);
      throw new Error(`Table engine ${this.tableId} already has another process-local generation`);
    }
    this.running = true;
    this.armEngineLeaseExpiryTimer();
    console.log(`[ServerTableEngine:${this.tableId}] Starting...`);

    try {
      this.setLoopPhase('start_load_table');
      /**
       * ── The 5-second respawn loop (2026-08-22) ──
       *
       * This is the FIRST statement of start(), it is a database read, and a
       * throw from it used to land in the catch below as `start_failed` ->
       * killForRestart -> GameServer rebuilds the engine within 5s -> the same
       * read -> the same throw. A transient blip became a permanent respawn
       * loop, and each turn of it costs MORE database work than a retry would:
       * a rebuilt engine re-runs seedHandCountFromHistory, checkCrashRecovery
       * and resolveOrphanedAddOns as well.
       *
       * dealingLoop has always treated exactly these errors as transient and
       * backed off. start() treated them as fatal. Same database, same error,
       * opposite response — and the fatal one was the expensive one.
       *
       * Retried HERE rather than in the catch on purpose: nothing has been
       * configured and no timer has been armed yet, so a retry is a clean
       * re-attempt. `refreshBlinds` already retries this very call three
       * times for this very reason; this is the same treatment at the one
       * place every table passes through on every start.
       */
      let haltReadSeq = 0;
      const tableData = await this.retryStartRead('start_load_table', () => {
        // Sequenced BEFORE the request goes out (see beginDealingHaltRead).
        haltReadSeq = this.beginDealingHaltRead();
        return this.operatorClosureOnlyId
          ? loadTable(this.tableId, this.operatorClosureOnlyId)
          : loadTable(this.tableId);
      });
      if (!this.lifecycleCanMutate()) return;
      this.tableInfo = tableData as TableInfo;
      this.syncSeatAliases();
      /* Lightning 2.0 Phase 5: a halted table must come back HALTED. The
         engine is new, the row is not - this is the read that makes a reaped
         and rebuilt engine honour a conversion that started before it existed,
         and it is why `dealing_halted_at` is in the loadTable select. */
      this.applyDealingHaltFromRow(this.tableInfo, haltReadSeq);

      // V22 (2026-08-27, Phase 2): pre-warm the tournament ICM context the
      // moment the engine knows which tournament it serves. The cache used to
      // warm on the FIRST HORSE DECISION — with 7,000+ spins a day, the
      // opening hands of every event lacked real context while the fetch was
      // still in flight. The call is synchronous-cheap: it only kicks the
      // background refresh; Phase 6 labels any remaining warm-up explicitly.
      if (this.tableInfo?.tournament_id) {
        try {
          refreshTournamentBrainContext(String(this.tableInfo.tournament_id));
        } catch {
          /* warming is best-effort */
        }
      }

      // FIX 123: Bible V8 §6.2 + Dan's directive — Time bank auto-extend ONLY if:
      //   1. Table has time_bank_enabled = true
      //   2. Player has time banks available (checked in TimeBankEngine.activate())
      // If disabled or depleted → player gets folded on timeout, then client shows buy-more popup.
      const timeBankEnabled = this.tableInfo.time_bank_enabled ?? true;
      // Bible V8 §6.2: each time bank adds exactly 20 seconds. The standard
      // decision clock is 15s (action_time_seconds) — these are two different
      // numbers and conflating them is what produced FIX 200, which set the
      // grant to 15 "was incorrectly 20". 20 is correct: 15 to decide, +20 if
      // you spend a bank. Owner ruling, 2026-08-18; §6.2 updated to match.
      // TimeBankEngine DEFAULT_CONFIG has secondsPerUse: 20 — keep in step.
      this.timeBankEngine.configure(this.tableId, {
        totalBankSeconds: (this.tableInfo.time_bank_max_uses ?? 120) * 20, // uses × 20s each
        maxUses: this.tableInfo.time_bank_max_uses ?? 120,
        secondsPerUse: 20, // Bible V8 §6.2: each time bank adds exactly 20 seconds
        autoActivate: timeBankEnabled, // FIX 123: Respect table setting — false means no auto-extend
      });

      // Bible V8 §6.3: Configure disconnect engine with table-specific settings
      this.disconnectEngine.configure(this.tableId, {
        disconnectTimeoutSeconds: this.tableInfo.disconnect_timeout_seconds ?? 30,
        maxConsecutiveTimeouts: this.tableInfo.max_consecutive_timeouts ?? 3,
        preferCheckOverFold: this.tableInfo.prefer_check_over_fold ?? true,
        reconnectGraceSeconds: 5,
      });

      // Run It Twice — see applyRunItTwiceConfig(). Extracted 2026-08-27 so it
      // can be re-evaluated per hand instead of once per process lifetime.
      const { insuranceEnabled } = this.applyRunItTwiceConfig();

      // Bible V8 §4.19: Configure Insurance engine
      this.insuranceEngine.configure(this.tableId, {
        enabled: insuranceEnabled,
      });

      // Bible V8 §4.4 / FIX 114: Configure Straddle engine — UTG only
      if (this.tableInfo.straddle_enabled) {
        this.straddleEngine.configure(this.tableId, {
          enabled: true,
          maxStraddles: 1, // FIX 114: UTG straddle only — always 1
          straddleMultiplier: 2, // Standard 2x BB
          // A6/A7: mandatory UTG straddle when the host chose "Auto UTG Straddle"
          mandatoryUtg: (this.tableInfo as any).auto_utg_straddle === true,
        });
      }

      // RakebackEngine (FIX 144 equal-share, inert since RAKE-AUDIT
      // 2026-07-24) was DELETED on 2026-08-29 under the weighted contributed
      // rake law. Rakeback runs exclusively through rake_records ->
      // RakebackSettlerService, allocated by services/rakeAllocation.ts.

      // ── Dan 2026-08-16 — SEED handCount FROM PERSISTED HISTORY ──
      //
      // handCount is declared `= 0` and was previously only ever restored by
      // checkCrashRecovery(), which requires an incomplete-hand snapshot. On
      // any clean restart (deploy, reboot, table reactivation) there is no
      // snapshot, so the counter silently restarted at 1 and a long-lived
      // table accumulated several distinct hands all numbered #1, #2, #3 ...
      //
      // Money was never affected: settlement keys off rake_records.hand_id and
      // Replay keys off hand_history.id, both unique. But
      // (table_id, hand_number) was NOT unique, so every hand-number lookup,
      // support query, and "hand #N" reference on a restarted table was
      // ambiguous.
      //
      // Restore the last completed hand's identity before reading its parked
      // time banks. New deals still allocate from the global sequence.
      // Deliberately runs BEFORE checkCrashRecovery() so an in-flight crash
      // snapshot can restore its own exact hand number instead.
      await this.seedHandCountFromHistory();
      if (!this.lifecycleCanMutate()) return;

      // Every start step names itself, so a start_failed kill names the step
      // that failed rather than the last read that set a phase (2026-11-21).
      this.setLoopPhase('start_restore_button');
      // Dan 2026-08-25, BINDING: "IN THE EVENT OF AN ENGINE RESTART, WHILE PLAY
      // IS RUNNING, IT MUST ALWAYS RESTART IN THE SAME POSITION."
      await this.restoreButtonFromHistory();
      if (!this.lifecycleCanMutate()) return;
      this.setLoopPhase('start_restore_kill');
      // KILL POTS (kill-v1): the pending kill comes back with the button.
      await this.restoreKillFromHistory();
      if (!this.lifecycleCanMutate()) return;

      // FIX 137: Bible V8 §7.17 — Check for interrupted hand from a server crash
      // Movement-only custody is based on a completed canonical predecessor.
      // Revalidate it after claiming the process owner. Never invoke the legacy
      // crash path, which can complete an unresolved snapshot as a side effect.
      if (this.f06MovementAdmission) {
        this.assertF06MovementOwner();
        await this.f06MovementAdmission.revalidate();
        this.assertF06MovementOwner();
      }
      this.setLoopPhase('start_crash_recovery');
      const recovered = this.f06MovementAdmission ? false : await this.checkCrashRecovery();
      if (!this.lifecycleCanMutate()) return;
      if (recovered) {
        console.log(
          `[ServerTableEngine:${this.tableId}] Crash recovery complete - resuming from hand #${this.handCount}`
        );
      }

      /* ═══ PRESENCE SURVIVES THE SCHEDULED RESTART (2026-09-04, audit item 2) ═══
         checkCrashRecovery restores the presence FSM only from an INCOMPLETE
         hand snapshot, and the :55 park guarantees there is none: every table
         finishes its hand before the cut-over. So on the one restart that
         happens every hour, every seat booted CONNECTED with its strikes,
         away-blind budget, sit-out reason and /away stamp wiped. The park
         writes the FSM to engine_presence_parked (see the dealing loop) and
         this reads it back, once, while it is fresh. restoreFsmStates never
         clobbers a seat that has already re-registered, so a player who is
         genuinely back loses nothing to a stale row. */
      if (!recovered || this.inheritedStoppedTimeBankCustody) {
        try {
          // An inherited original restores presence only after the authoritative
          // roster confirms the same occupancies. Do not read an older park over it.
          const parked = this.inheritedStoppedTimeBankCustody
            ? null
            : await loadPresenceFromPark(this.tableId);
          if (!this.lifecycleCanMutate()) return;
          if (parked && Object.keys(parked).length > 0) {
            const restored = this.disconnectEngine.restoreFsmStates(this.tableId, parked);
            console.log(
              `[ServerTableEngine:${this.tableId}] presence restored from the park: ${restored}/${Object.keys(parked).length} seats`
            );
          }
        } catch (err) {
          reportError(err, 'ServerTableEngine.' + this.tableId + '.presence_restore');
        }
        await this.readParkedTimeBanks();
        if (!this.lifecycleCanMutate()) return;
      }

      // Bible V8 §3.1: Table FSM — empty → waiting (engine started, waiting for players)
      this.tableFSM.transition('waiting');
      // READY IS NOT DEALING: the row is loaded, every sub-engine is configured
      // and the waiting snapshot can be published. On-demand callers may
      // return now; the wait for players below is this engine's business.
      this.settleReady(true);

      if (this.f06MovementAdmission) {
        this.assertF06MovementOwner();
        this.setLoopPhase('parked_for_pause');
        if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
        await this.awaitPauseGate();
        // Only teardown releases this gate. No resume, retry or arrival can
        // turn this object into a dealer, including after the break completes.
        if (this.running) throw new Error('f06_movement_only_gate_released');
        return;
      }

      // 2026-08-29: open the manual-bomb listener once the table row is loaded
      // (bomb_pot_enabled is known by now) and before any hand is dealt, so a
      // host clicking during the wait-for-players phase is not missed. Only
      // bomb-enabled tables pay for a subscription; the throttled refresh
      // opens it later if the owner enables bomb pots mid-session.
      if (this.tableInfo?.bomb_pot_enabled === true) this.subscribeManualBomb();

      // Wait for the host's AutoStart figure (2 unless they raised it)
      this.setLoopPhase('start_wait_for_players');
      // The first sweep is the boot read, not a change: nothing was known
      // before it, and a game with anyone seated is on every pass already.
      let firstWaitSweep = true;
      while (this.running) {
        /**
         * THE QUIET TABLE PARKS TOO (Dan 2026-09-01).
         *
         * This loop is where a table below minPlayersToDeal waits, possibly
         * for hours, and it never reaches the dealing loop — so before this
         * gate it was the one place on the platform that ignored a pause
         * entirely. Two things followed from that, both bad:
         *
         *   1. `evictExpiredSitOuts` below kept running every five seconds
         *      THROUGH the maintenance break, standing players up and cashing
         *      them out during a break they had just been told their seat was
         *      safe in.
         *
         *   2. The table never reached the pause gate, so it never counted as
         *      parked — and the restart gate, which requires EVERY table to be
         *      parked, could never open on any fleet with a quiet table on it.
         *      The deploy would have waited 14 minutes and given up, every
         *      hour, forever.
         *
         * At the top of the iteration on purpose, matching the dealing loop:
         * every branch below exits with `continue` or `break`, so a gate
         * placed lower would be unreachable for exactly the tables that need
         * it most.
         */
        if (
          !this.pendingOriginalContinuation &&
          (this.weeklyPayoutPauseOwners.size > 0 ||
            this.maintenancePaused ||
            this.finalTableDealPaused ||
            this.terminalCloseoutPaused ||
            this.tournamentMovePauseOwners.size > 0 ||
            (this.handForHandPaused && this.holdBeforeNextHand))
        ) {
          this.setLoopPhase('parked_for_pause');
          if (this.maintenancePaused) await this.persistPresenceForRestart('parked');
          await this.awaitPauseGate();
          if (!this.running) break;
          this.setLoopPhase('start_wait_for_players');
        }
        if (!this.pendingOriginalContinuation && (await this.passOperatorFloorBoundary())) {
          await this.waitForPlayersPause(ServerTableEngineBase.WAIT_FOR_PLAYERS_POLL_MS);
          continue;
        }
        const idsBeforeSweep = new Set(this.seatedPlayers.map((p) => p.user_id));
        try {
          const nextRoster = await loadSeatedPlayers(this.tableId);
          if (!this.lifecycleCanMutate()) return;
          for (const userId of this.adoptSeatRoster(nextRoster)) idsBeforeSweep.delete(userId);
        } catch (err) {
          // This is a POLL. It already runs every 5s, so a failed sweep costs
          // one sweep — while letting it escape aborted start() entirely and
          // killed the engine, which is how a table with players waiting on it
          // ended up in a respawn loop. broadcastCurrentState below has been
          // guarded like this since it was added; the read above never was.
          reportError(err, 'ServerTableEngine.' + this.tableId + '.start_seat_sweep_failed');
          await this.sleep(5000);
          continue;
        }
        // These chairs already have an unfinished original hand. They are
        // not between hands: do not execute leaves, moves, add-ons or eviction
        // before restoring that controller and its original financial baseline.
        if (this.pendingOriginalContinuation) break;
        // A SEAT CHANGED WHILE WAITING (2026-09-09, must-move audit). The
        // dealing loop's roster diff wakes the game's ClusterController; this
        // loop, where a one-player Main 1 or a fresh feeder spends its life,
        // did not - so the second chair that takes a feeder live, or the seat
        // that opens on a waiting Main 1, reached the controller at the next
        // pass instead of inside a second. Same wake, same debounce.
        const rosterChanged =
          this.seatedPlayers.length !== idsBeforeSweep.size ||
          this.seatedPlayers.some((p) => !idsBeforeSweep.has(p.user_id));
        if (!firstWaitSweep && rosterChanged) {
          this.wakeClusterGame('seat_change');
        }
        firstWaitSweep = false;

        /* A QUEUED LEAVE IS COMPLETED HERE TOO (2026-09-25). A leave the
           database refused with LIGHTNING_HAND_IN_PROGRESS is written as a
           durable `leave_pending` request and retried on every pass until
           the Lightning hand is over. Above the halt gate on purpose, for the
           reason `prepareNextHand` gives for its own sweep: it is a departure
           the PLAYER asked for, not a decision the engine takes about a seat.
           Asked only when the roster shows a `leave_pending` seat. */
        try {
          await this.sweepQueuedLeaves();
        } catch (err) {
          reportError(err, 'ServerTableEngine.' + this.tableId + '.wait_loop_queued_leaves');
        }
        if (!this.lifecycleCanMutate()) return;

        /* ═══ THE QUIET TABLE HEARS THE CLUSTER'S HALT TOO ════════════════
           (Lightning 2.0 Phase 5 remediation, 2026-09-25)

           WHAT WAS WRONG. Phase 5 gave the DEALING loop a halt gate and left
           this one alone, deliberately and with a stated reason: this loop's
           only database read was `loadSeatedPlayers`, so it could never see
           `dealing_halted_at` be set OR cleared, and gating it on a flag it
           could never watch lift would have wedged a quiet table for ever.
           The reasoning was sound; the conclusion was not, because the same
           sentence also says this loop never observes the halt AT ALL - and
           it goes on running `evictExpiredSitOuts`, which stands a player up
           and CASHES THEM OUT, plus `executeIdleSeatMoves`,
           `processPendingAddOns` and `restoreEntryHoldsFromSeats`.

           THE CASE. A feeder holding one seated player who is sitting out,
           four minutes into the five-minute eviction clock. The Cluster halts
           every table; this engine is reaped and rebuilt; `start()` reads the
           row and sets the lock correctly; the engine enters THIS loop - and
           sixty seconds later cashes that player out, in the middle of a
           transition whose whole promise is that it unseats nobody and moves
           no chip. The stated "worst case 60 s" was only ever true of a table
           that was already dealing; a table that went quiet before the halt
           was raised had no worst case at all.

           THE ANSWER TO THE WEDGE IS TO GIVE THE LOOP THE ROW, THEN GATE IT.
           The read is `refreshRakeConfig` - the SAME throttled re-read the
           dealing loop already uses, sharing RAKE_CONFIG_TTL_MS and the same
           single writer `applyDealingHaltFromRow`, so there is no second
           polling mechanism that could disagree with the first. It is asked
           only of a CASH table that belongs to a Cluster, which is the only
           population `dealing_halted_at` is ever written for and the same
           guard `stopIfClusterTableClosed` already uses: a quiet TOURNAMENT
           table makes no extra request whatsoever and its backoff is
           untouched (theQuietTournamentTableBacksOff.law.test.ts), and a cash
           table outside a Cluster makes none either. For a quiet Cluster
           table the cost is one throttled rule read a minute beside a roster
           read every five seconds.

           AND THE GATE IS NOT `awaitPauseGate`, for the dealing loop's
           reason: the writer is a transaction that committed and went home,
           so nothing in this process will ever release that gate. This branch
           POLLS - it re-reads on the next pass and leaves the moment the row
           says it may, which is what makes the halt safe to honour here. */
        if (!this.isTournamentTable() && this.tableInfo?.cluster_id) {
          await this.refreshRakeConfig();
          if (!this.lifecycleCanMutate()) return;
          /* And the halt columns alone, on DEALING_HALT_TTL_MS: a new halt
             (or its clearing) is seen within five seconds, not sixty. The
             rule re-read above stamps the same clock, so this is a no-op on
             a pass where that read just ran. */
          await this.refreshDealingHalt();
          if (!this.lifecycleCanMutate()) return;
        }
        if (this.dealingHaltLock) {
          this.setLoopPhase('cluster_dealing_halted');
          /* Acknowledge the halt (the conversion waits for it), and let an
             EMPTY table on a closed Cluster row end its engine: this branch
             `continue`s before the line below that used to be the only
             place a quiet table could do that. */
          await this.passWhileDealingHalted();
          if (!this.lifecycleCanMutate()) return;
          /* Read-only, and the one thing a halted quiet table still owes a
             client: someone opening it sees seats and stacks, not a spinner. */
          try {
            await this.broadcastCurrentState();
          } catch {
            /* an idle publish must never stall this loop */
          }
          if (!this.lifecycleCanMutate()) return;
          /* A pass that re-read the row and the roster is as much progress as
             an unchanged waiting sweep - and a table halted while its FSM is
             still 'waiting' needs it, because GameServer's zombie reaper
             would otherwise condemn it at 180s and rebuild it into the same
             halt. (isPausedByDesign() now names the halt as well, so the
             reaper stands down on the fact rather than on the stamp.) */
          this.markProgress();
          await this.waitForPlayersPause(ServerTableEngineBase.WAIT_FOR_PLAYERS_POLL_MS);
          continue;
        }
        /* A cash table below its deal minimum never reaches dealingLoop(). A
           bust rebuy can still be committed from the player's cashier while
           the table waits here, so this boundary must run the same exact,
           envelope-aware pending-row consumer before it decides there are too
           few funded seats. The sweep flag starts true once per engine and is
           raised again by every in-process add-on / observed bust rebuy. */
        if (!this.isTournamentTable()) {
          await this.findLedgerChipsOwedWhileWaiting();
          if (!this.lifecycleCanMutate()) return;
          await this.processPendingAddOns(this.seatedPlayers);
          if (!this.lifecycleCanMutate()) return;
        }
        // BEFORE the sit-out restore, always: registering a player first would
        // block the adoption (restoreFsmStates never clobbers a live entry).
        if (!(await this.adoptMovedPresence())) {
          if (!this.lifecycleCanMutate()) return;
          await this.sleep(5000);
          continue;
        }
        if (!this.lifecycleCanMutate()) return;
        this.restoreSitOutsFromSeats();
        // Dan 2026-08-30: and the cash entry holds, for the same reason the
        // sit-out restore is here rather than only in the dealing loop — a
        // table below the minimum to deal never reaches that loop, so a player
        // held for the big blind on a table that went quiet would have their
        // hold restored only if and when the table filled again. Guarded to
        // once per process, so the two call sites cannot double-restore.
        this.restoreEntryHoldsFromSeats();
        // Presence is judged here too, before the eviction that reads it.
        await this.judgePresenceWhileWaiting();
        if (!this.lifecycleCanMutate()) return;
        // THE CASE DAN REPORTED. This loop is where a table below the minimum
        // to deal waits — possibly forever — and the sit-out rule used to live
        // only in the dealing loop, which is never reached from here. So the
        // last player at a table could sit out and hold the seat indefinitely,
        // with the five-minute clock never once being asked the time.
        // countOrbit false: nothing is being dealt, so no orbit has passed.
        await this.evictExpiredSitOuts({ countOrbit: false }).catch((err) =>
          reportError(err, 'ServerTableEngine.' + this.tableId + '.wait_loop_sitout_evict')
        );
        if (!this.lifecycleCanMutate()) return;
        // MUST-MOVE (2026-09-05). The same shape, the same reason: a lone
        // player on a feeder waits HERE, and the move the controller planned
        // for them was executed only from the dealing loop, which this table
        // never reaches. Production 00:28-00:45 UTC: seventeen must-move rows
        // for one horse, one a minute, every one expired, while Main 1 sat one
        // short beside it. A table below the minimum is at a hand boundary
        // all the time; every pending move lands now.
        await this.executeIdleSeatMoves().catch((err) =>
          reportError(err, 'ServerTableEngine.' + this.tableId + '.wait_loop_seat_moves')
        );
        if (!this.lifecycleCanMutate()) return;
        await this.stopIfClusterTableClosed().catch((err) =>
          reportError(err, 'ServerTableEngine.' + this.tableId + '.wait_loop_cluster_closed')
        );
        if (!this.lifecycleCanMutate()) return;
        // IDLE BROADCAST (2026-08-22): publish the waiting-state snapshot so
        // a client joining an idle table gets a real SNAPSHOT (seats, stacks,
        // 'waiting' stage) instead of an eternal spinner. The hub drops
        // empty-patch publishes, so repeating this every sweep costs nothing
        // when nothing changed.
        try {
          await this.broadcastCurrentState();
        } catch {
          /* idle publish must never stall the wait loop */
        }
        if (!this.lifecycleCanMutate()) return;
        if (this.seatedPlayers.length >= this.minPlayersToDeal()) break;
        // A completed waiting sweep proves this loop is alive even when one
        // player cannot start a hand. Discovery also watches tournament-owned
        // tables, so an unchanged clock rebuilt healthy lone-seat tables every
        // 180 seconds. Stamp only after the fresh read and awaited wait work:
        // a rejected read or hung sweep must still age into recovery.
        this.markProgress();
        const pollMs = this.nextWaitForPlayersPollMs(rosterChanged);
        console.log(
          `[ServerTableEngine:${this.tableId}] Waiting for players... (${this.seatedPlayers.length}/${this.minPlayersToDeal()}) next look in ${Math.round(pollMs / 1000)}s`
        );
        await this.waitForPlayersPause(pollMs);
      }

      if (!this.lifecycleCanMutate()) return;

      // Bible V8 §3.1: Table FSM — waiting → seating → running (players seated, ready to deal)
      this.tableFSM.transition('seating');
      this.tableFSM.transition('running');

      // FIX 147 + Phase 1.2 PR-G-real: heartbeat check via DeadlineScheduler.
      // Recurring schedule pattern — the callback re-arms itself so a single
      // process-global tick loop drives every table's heartbeat check.
      // FIX: Horses are server-side bots — send simulated heartbeats so they don't time out.
      this.heartbeatActive = true;
      this.scheduleHeartbeatCheck();

      // A2 FIX (2026-08-08): sweep up any add-on that was durably debited but
      // never delivered — e.g. this engine (or its predecessor) died between
      // the wallet debit and the end of the hand. The ledger rows outlive the
      // process, so recovery is just "resolve whatever is still open". Doing it
      // here as well as in postHandTasks matters for a table that goes idle:
      // otherwise an orphaned row would wait for a next hand that never comes.
      if (!this.pendingOriginalContinuation) await this.resolveOrphanedAddOns();
      if (!this.lifecycleCanMutate()) return;

      // Start dealing loop.
      //
      // 2026-08-15 ROOT-CAUSE FIX. This promise used to be discarded. The loop
      // is async and its own catch block contains awaits and a JSON.stringify
      // over a possibly-circular error, so a throw from INSIDE the catch
      // escapes the `while (this.running)` loop entirely. index.ts swallows the
      // unhandled rejection ("don't crash — keep running"), `running` stays
      // true, isRunning() keeps lying, GameServer never reaps the engine and
      // discovery never replaces it. Result: a table that is permanently dead
      // with funded seats. Attaching a catch that marks the engine dead turns
      // that permanent freeze into a <5s automatic rebuild.
      const dealingLoop = this.dealingLoop().catch((err) => {
        reportError(err, 'ServerTableEngine.' + this.tableId + '.dealingLoop_died');
        this.killForRestart('dealing_loop_threw');
        throw err;
      });
      this.dealingLoopPromise = dealingLoop;
      // Observe immediately so a loop failure can never become an unhandled
      // rejection while its owner is arranging the terminal teardown.  The
      // rejected promise itself remains retained for performStop() to include
      // in the ownership-failure certificate.
      void dealingLoop.catch(() => undefined);
    } catch (err) {
      if (
        err instanceof DiamondCashPolicyClosedError &&
        err.tableId === this.tableId &&
        this.engineLeaseScope === 'cash' &&
        this.loopPhase === 'start_load_table'
      ) {
        // Publish the decision before ready=false can trigger a recovery retry.
        // The exact owner still has to join stop() and release this generation.
        this.startupPolicyRefusal = Object.freeze({
          code: err.code,
          tableId: err.tableId,
          arenaId: err.arenaId,
        });
        this.fenceTerminalEngine('startup_policy_closed', false);
        throw err;
      }
      if (
        err instanceof DiamondTournamentPolicyClosedError &&
        err.tableId === this.tableId &&
        this.loopPhase === 'start_load_table'
      ) {
        // A closed Diamond arena is a decision, not a crash: no failed_to_start
        // report, no watchdog kill. Published before ready=false.
        this.startupTournamentPolicyRefusal = Object.freeze({
          code: err.code,
          tableId: err.tableId,
          arenaId: err.arenaId,
        });
        this.fenceTerminalEngine('startup_policy_closed', false);
        throw err;
      }
      if (
        err instanceof RetainedHandSubmissionRefusedError &&
        err.tableId === this.tableId &&
        this.engineLeaseScope === 'cash'
      ) {
        // A STANDING REFUSAL IS NOT A CRASH (2026-09-29). The door answered
        // from rows a rebuilt engine would read again; a watchdog kill here
        // was a rebuild every five seconds into the same answer. Fence this
        // generation without a watchdog record and let the owner hold the
        // table and say so once (GameServer.holdRetainedHandRefusal).
        this.startupRetainedHandRefusal = Object.freeze({ code: err.code, tableId: err.tableId });
        this.fenceTerminalEngine('startup_retained_hand_refused', false);
        throw err;
      }
      this.settleReady(false);
      reportError(err, `ServerTableEngine.${this.tableId}.failed_to_start`);
      // 2026-08-22: was a bare `running = false`, which could leak an armed
      // heartbeat scheduler entry (scheduleHeartbeatCheck runs before the
      // awaits later in start()) and left partial state for the reaper to
      // delete uncleaned. killForRestart is the one true teardown-for-rebuild.
      // Name the stage, exactly as the dealing-loop kills now do. A kill
      // reason that is the same string for every possible cause is how 1,603
      // dealing_loop_dead rows produced no diagnosis at all.
      this.killForRestart('start_failed:' + this.loopPhase, false);
      // The owner installed this generation in its map before awaiting start.
      // Resolving here made every GameServer cleanup handler unreachable: the
      // dead generation stayed addressable until a later discovery scan found
      // running=false, and an on-demand reconnect could therefore be admitted
      // to an engine that had already failed. Reject the same causal attempt so
      // its owner tears down, releases the map/lease, and may retry immediately.
      throw err;
    }
  }

  /**
   * Stop the engine
   */
  private readonly lifecycleDiagnostics = new LifecycleDiagnostics();
  private lifecycleDiagnosticWriteFailures = 0;

  private recordLifecycleDiagnostic(
    event: LifecycleTransition,
    detail: LifecycleDetail = {}
  ): void {
    try {
      this.lifecycleDiagnostics.record(event, detail);
    } catch {
      // Diagnostics cannot replace the owned operation's return or rejection.
      this.lifecycleDiagnosticWriteFailures++;
    }
  }

  /** Higher layers own the exact controller's local completion wait. */
  protected releaseStoppedHandWait(): void {}

  stop(): Promise<void> {
    if (this.teardownPromise) return this.teardownPromise;
    this.recordLifecycleDiagnostic('stop_initiated', {
      proofDeadlineMonotonicMs: this.engineLeaseProofDeadlineMonotonicMs,
    });

    // Capture the exact writers BEFORE changing `running`. The dealing loop
    // reacts to that fence and may return in the same microtask turn; neither
    // it nor its current settlement may disappear from the ownership proof.
    const dealingLoopAtFence = this.dealingLoopPromise;
    const continuationAtFence = this.handContinuation;
    const controllerAtFence = this.handController;
    const settlementsAtFence = [...(this.settlementInFlight ?? new Set<Promise<void>>())];
    if (this.postHandTasksPromise) settlementsAtFence.push(this.postHandTasksPromise);
    settlementsAtFence.push(...this.tournamentMoveOperations, ...this.readContinuationTasks);

    // Publish the terminal fence synchronously. Any start/restart attempt in
    // the same turn observes it before teardown reaches its first await.
    this.firstTerminalObservation ??= leavePendingTerminalReason('stop_requested');
    this.terminal = true;
    this.running = false;
    // This controller owns a separate pineapple settle clock. Quiesce its
    // existing callback at the fence, including when custody later refuses
    // retirement or a retained physical write keeps teardown pending.
    controllerAtFence?.cancelPineappleSettle?.();
    this.clearEngineLeaseExpiryTimer();
    this.clearUnclaimedTournamentMovePauses();
    this.releasePendingPauseWait();
    this.notifyBoundaryPauseWaiters();
    // A backed-off wait-for-players pause ends now, so the loop sees the fence.
    this.waitForPlayersWake?.();
    // A stop before `waiting` is a "never got there"; after it, a no-op.
    this.settleReady(false);

    // Stop already fenced all further actions. Resolve only the local hand
    // wait before its timer is cancelled, retaining the controller for the
    // recovery snapshot. This does not settle a hand or release its permit.
    this.releaseStoppedHandWait();

    if (continuationAtFence) {
      const drain = continuationAtFence.drainOwnedWork();
      // Its physical write may fail before the dealing-loop join returns.
      // Observe now, but preserve the same rejection for the teardown proof.
      void drain.catch(() => undefined);
      settlementsAtFence.push(drain);
    }

    const teardown = this.performStop(
      dealingLoopAtFence,
      settlementsAtFence,
      continuationAtFence,
      controllerAtFence
    );
    this.teardownPromise = teardown;
    void teardown
      .then(
        () => this.recordLifecycleDiagnostic('stop_completed'),
        () => this.recordLifecycleDiagnostic('stop_failed')
      )
      .catch((error) => reportError(error, 'ServerTableEngine.stop_diagnostic_failed'));
    return teardown;
  }

  private async performStop(
    dealingLoopAtFence: Promise<void> | null = this.dealingLoopPromise,
    settlementsAtFence: readonly Promise<void>[] = [
      ...(this.settlementInFlight ?? new Set<Promise<void>>()),
      ...(this.postHandTasksPromise ? [this.postHandTasksPromise] : []),
      ...this.tournamentMoveOperations,
      ...this.readContinuationTasks,
    ],
    continuationAtFence: HandContinuationLane | null = this.handContinuation,
    controllerAtFence: HandController | null = this.handController
  ): Promise<void> {
    this.weeklyHandPause.stop();
    this.weeklyHandTimers.stop();
    const failures: unknown[] = [];

    // FIX 147 + Phase 1.2 PR-G-real: set the flag first so any heartbeat
    // callback already mid-flight bails before re-arming.
    this.heartbeatActive = false;

    // Bible V8 §3.1: Table FSM — running/waiting → closing → closed
    this.tableFSM.transition('closing');

    // OWNERSHIP BARRIER: `running = false` prevents new work, but it does not
    // cancel a hand or a transaction that was already accepted. Join the exact
    // dealing-loop generation captured at the fence, then drain settlement to
    // a fixed point. A hand that was in the air at the fence can install its
    // settlement while the loop unwinds, which is why a one-time field read is
    // insufficient. No timeout is allowed here: elapsed wall time cannot make
    // it safe for a replacement engine to acquire this table while the prior
    // owner is still writing money/history.
    const joined = new Set<Promise<void>>();
    const joinOwnedWriter = async (writer: Promise<void> | null): Promise<void> => {
      if (!writer || joined.has(writer)) return;
      joined.add(writer);
      const result = await Promise.allSettled([writer]);
      if (result[0].status === 'rejected') failures.push(result[0].reason);
    };

    if (dealingLoopAtFence) await joinOwnedWriter(dealingLoopAtFence);
    for (const settlementAtFence of settlementsAtFence) {
      await joinOwnedWriter(settlementAtFence);
    }
    while (
      (this.settlementInFlight?.size ?? 0) > 0 ||
      this.postHandTasksPromise ||
      this.tournamentMoveOperations.size > 0 ||
      this.readContinuationTasks.size > 0
    ) {
      const settlements = [...(this.settlementInFlight ?? new Set<Promise<void>>())];
      const postHandTasks = this.postHandTasksPromise;
      const tournamentMoves = [...this.tournamentMoveOperations];
      for (const settlement of settlements) await joinOwnedWriter(settlement);
      await joinOwnedWriter(postHandTasks);
      for (const tournamentMove of tournamentMoves) await joinOwnedWriter(tournamentMove);
      for (const read of [...this.readContinuationTasks]) await joinOwnedWriter(read);
      if (this.postHandTasksPromise === postHandTasks) this.postHandTasksPromise = null;
    }
    if (this.dealingLoopPromise === dealingLoopAtFence) this.dealingLoopPromise = null;
    // A cashout accepted before the terminal fence remains an owned writer.
    // Do not release this engine's resources until its transaction returns.
    await this.seatBoundaryTail;

    // A bank debit or a previously accepted park remains owned work. Cancel
    // the active allocation through its normal accounting event before capture;
    // a lost debit acknowledgement remains unknown and is never retried here.
    let banksCaptured = false;
    if (this.isTournamentTable() || this.engineLeaseScope === 'tournament') {
      try {
        this.timeBankEngine.cancelActiveForTable(this.tableId);
        if (this.presenceSavePending > 0) await this.presenceSave;
        if (this.timeBankAccountingPending.size > 0)
          await Promise.all(this.timeBankAccountingPending);
        const banks = this.captureParkedTimeBanks();
        for (const [userId] of this.timeBankMeta) {
          if (!banks[userId]) throw new Error('Stopped time bank metadata has no original balance');
        }
        for (const bank of this.timeBankEngine.getBanksForTable(this.tableId)) {
          if (!banks[bank.playerId]) throw new Error('Stopped time bank has no original occupancy');
        }
        this.parkedTimeBanks = structuredClone(banks);
        // cancelPreparedHand irreversibly excludes start before its RPC. A lost
        // reply retains that original object, not a successful disposition.
        // SQL must find its exact immutable receipt before admitting this proof.
        const pendingCancellation = this.f06CurrentPermit?.hasPreparedCancellation()
          ? this.f06CurrentPermit
          : null;
        const cancelledPreparation = pendingCancellation
          ? Object.freeze({ ...pendingCancellation.binding })
          : this.f06CancelledPreparation;
        this.stoppedTimeBankCustody = Object.freeze({
          handNumber: this.handCount,
          ...(cancelledPreparation &&
          BigInt(cancelledPreparation.hand_number) > BigInt(this.handCount) &&
          cancelledPreparation.table_id === this.tableId &&
          cancelledPreparation.tournament_id === this.engineLeaseTournamentId &&
          cancelledPreparation.lease_generation === this.engineLeaseGeneration &&
          cancelledPreparation.lifecycle === this.f06TableLifecycle &&
          cancelledPreparation.custody_id === this.f06AllocationEpoch
            ? { cancelledPreparation, cancellationPending: pendingCancellation !== null }
            : {}),
          capturedAt: new Date().toISOString(),
          disconnectStates: structuredClone(this.captureRetainedPresence()),
          occupancies: Object.freeze({
            ...this.inheritedStoppedTimeBankCustody?.occupancies,
            ...Object.fromEntries(
              this.seatedPlayers
                .filter((seat) => seat.occupancy_id)
                .map((seat) => [seat.user_id, seat.occupancy_id!])
            ),
          }),
          banks: Object.freeze(
            Object.fromEntries(
              Object.entries(banks).map(([userId, bank]) => [userId, Object.freeze({ ...bank })])
            )
          ),
        });
        banksCaptured = true;
      } catch (error) {
        failures.push(error);
        // Do not dispose a value that could not be captured. The original
        // object stays quarantined and all retirement paths consult custody.
      }
    } else {
      banksCaptured = true;
    }

    // A generic snapshot excludes the private deck and cannot replace an
    // unretained original continuation. All accepted physical writers above
    // have returned, but refusal must preserve the exact original custody.
    // The memoized rejected teardown also prevents a retry certifying this
    // same quarantined generation as successfully retired.
    let originalCustodyUnproven = continuationAtFence?.isUnretained() ?? false;
    if (controllerAtFence && !continuationAtFence) {
      try {
        const phase = controllerAtFence.getLifecyclePhase();
        if (
          typeof phase?.handStarted !== 'boolean' ||
          typeof phase?.handCompleted !== 'boolean' ||
          (phase.handCompleted && !phase.handStarted)
        )
          throw new Error('Stopped Original Hand Phase Is Unproven');
        // Legacy cash snapshots abandon an unfinished hand; they cannot
        // preserve its private deck. A prepared original has not actuated,
        // and a completed original has already joined its accepted writers.
        originalCustodyUnproven = phase.handStarted && !phase.handCompleted;
      } catch (error) {
        failures.push(error);
        originalCustodyUnproven = true;
      }
    }
    if (originalCustodyUnproven) {
      this.stoppedWithUnprovenOriginalHandCustody = true;
      throw new AggregateError(
        [...failures, new Error('Stopped Original Hand Custody Is Unproven')],
        `Table engine ${this.tableId} retains unproven original hand custody`
      );
    }

    this.recordLifecycleDiagnostic('owned_work_joined');

    // CROSS-INSTANCE GUARD (2026-08-22): if a replacement engine for this
    // tableId has already been constructed, every shared resource (scheduler
    // entries, precise timers, module deadline keys, the snapshot row) now
    // belongs to IT. A superseded instance cancelling "its" entries would
    // actually cancel the live engine's heartbeat + turn clocks — the exact
    // bug that made tables permanently lose their watchdog. Superseded
    // instances drop in-memory state only.
    this.clearHandSafetyTimer();
    this.clearLooseHandTimers();
    // 2026-08-29: drop the manual-bomb listener with the engine that opened
    // it. Local state only, so this is safe on a superseded instance too — a
    // channel belongs to one instance and closing ours cannot disturb the
    // successor's, which is the trap the guard below exists for.
    this.unsubscribeManualBomb();
    if (
      !this.claimedProcessOwnership ||
      ServerTableEngineBase.isCurrentEngineFor(this.tableId, this)
    ) {
      this.clearTurnTimer();
      // C15: flush any coalesced snapshot BEFORE dropping the controller — after
      // handController is null saveSnapshot() early-returns, so a pending write
      // would be silently lost on every shutdown.
      try {
        await this.flushSnapshot(true);
      } catch (error) {
        // stop() is shared by cash tables and tournament tables that do not
        // necessarily have a durable terminal receipt. Keep the failure in the
        // teardown certificate while still completing physical cleanup below;
        // committed-terminal callers may retire this exact generation only
        // after hasReleasedProcessOwnership() proves that cleanup completed.
        failures.push(error);
        reportError(error, 'ServerTableEngine.terminal_snapshot_flush_failed', {
          tableId: this.tableId,
        });
      }
    }
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    this.handController = null;

    // TOCTOU FIX (2026-08-22 review): ownership MUST be re-read AFTER the
    // flushSnapshot await. That Supabase write can take up to 15s on a
    // degraded DB - exactly when engines get reaped - and the owner now
    // rebuilds a replacement directly from the terminal-generation signal. A
    // pre-await ownership snapshot would
    // resume `true` here and cancel the NEW engine's heartbeat/turn deadlines
    // on the shared scheduler, silently recreating the permanent-freeze bug
    // this guard exists to prevent.
    if (
      !this.claimedProcessOwnership ||
      ServerTableEngineBase.isCurrentEngineFor(this.tableId, this)
    ) {
      // FIX 147 + Phase 1.2 PR-G-real: tear down heartbeat scheduler entry.
      deadlineScheduler.cancel(this.tableId, ServerTableEngineBase.HEARTBEAT_EVENT_ID);

      // Step 4: Dispose ported core modules
      for (const dispose of [
        () => {
          for (const threshold of [10000, 5000, 3000, 2000, 1000])
            deadlineScheduler.cancel(this.tableId, `timer_countdown:${threshold}`);
          for (const owner of this.weeklyPayoutPauseOwners)
            deadlineScheduler.resumeFromWeeklyPayout(this.tableId, owner, 'timer_countdown:');
        },
        () => this.preciseTimer.dispose(),
        () => this.actionValidator.dispose(),
        () => this.stateVerifier.dispose(),

        // Step 5: Dispose supporting modules
        () => {
          if (banksCaptured) this.timeBankEngine.disposeAll();
        },
        () => this.disconnectEngine.disposeAll(),
        () => this.preActionEngine.disposeAll(),
        () => this.atomicStackService.dispose(),

        // Step 6: Dispose advanced modules
        () => this.straddleEngine.disposeAll(),
        () => this.runItTwiceEngine.disposeAll(),
        () => this.insuranceEngine.disposeAll(),

        // Step 7: Dispose tournament & extras modules
        () => this.engineTelemetry.dispose(),
      ]) {
        try {
          dispose();
        } catch (error) {
          failures.push(error);
        }
      }

      ServerTableEngineBase.releaseCurrentEngine(this.tableId, this);
      this.releaseTableFaultSink?.();
      this.releaseTableFaultSink = null;
    }
    // Note: chipRaceEngine, tableBalancer, tableBreakEngine are stateless per-call — no dispose needed

    // Phase 1.1 PR-5: no Supabase channel to clean up — engine WS is now the
    // only game-state transport. TableStateHub.dropTable is called by the
    // discovery / tournament-break paths elsewhere.
    // Bible V8 §3.1: Table FSM — closing → closed (cleanup complete)
    this.tableFSM.transition('closed');

    console.log(
      `[ServerTableEngine:${this.tableId}] Stopped. Dealt ${this.handsDealtThisSession} hands.`
    );
    this.terminalTeardownDrained = true;
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Table engine ${this.tableId} teardown failed in ${failures.length} operation(s)`
      );
    }
    this.terminalTeardownComplete = true;
  }

  /**
   * Releases transient per-hand arrays/maps ONLY when a table session is
   * terminally closed (`terminalTeardownComplete === true`, `tableFSM === 'closed'`,
   * process ownership released, no retained/unretained hand continuation, no
   * snapshot flush/timer pending, and no unretired stopped time-bank custody).
   *
   * Temporarily stopped engines (stopped for engine release drain, F06 hand
   * recovery, time-bank custody handoff, or quarantine) NEVER call this during
   * `performStop()`, preserving `captureContinuationEngine()`,
   * `retainedPublicHandState`, `retainedPreparedOriginalController`,
   * `stoppedTimeBankCustody`, and `parkedTimeBanks`.
   */
  public releaseClosedTableHandMemory(): boolean {
    if (
      !this.terminal ||
      !this.terminalTeardownDrained ||
      !this.terminalTeardownComplete ||
      this.tableFSM.state !== 'closed' ||
      !this.hasReleasedProcessOwnership() ||
      this.handController !== null ||
      this.isOriginalInputPending() ||
      (this.handContinuation?.isUnretained() ?? false) ||
      this.retainedPublicHandState !== null ||
      this.retainedPreparedOriginalController !== null ||
      this.hasUnresolvedF06Preparation() ||
      this.hasClaimedTournamentMoveBoundary() ||
      this.snapshotTimer !== null ||
      this.snapshotFlushPromise !== null ||
      this.hasSettlementInFlight() ||
      this.postHandTasksPromise !== null ||
      this.hasUnretiredStoppedTimeBankCustody() ||
      this.timeBankAccountingUnconfirmed ||
      this.timeBankAccountingPending.size > 0 ||
      this.presenceSavePending > 0
    ) {
      return false;
    }
    this.currentHandHoleCards.clear();
    this.currentHandDealtStacks.clear();
    this.currentHandSeatGenerations.clear();
    this.currentHandContributions.clear();
    this.currentHandReturnedUncalled.clear();
    this.currentHandCashoutRedirects.clear();
    this.currentHandActions.length = 0;
    this.currentHandWinners.length = 0;
    this.currentHandWinnersByBoard.length = 0;
    this.currentHandPerPotAwards.length = 0;
    this.currentHandPots.length = 0;
    this.currentHandCommunityCards.length = 0;
    this.currentHandCommunityCards2.length = 0;
    this.currentHandCommunityCards3.length = 0;
    this.currentHandRitExtraBoards.length = 0;
    this.currentHandShowdownResults.length = 0;
    this.currentHandInsuranceSettlements.length = 0;
    this.currentHandTimerLog.length = 0;
    this.currentHandNotificationLog.length = 0;
    // Receipt (#9351): a closed table released its per-hand memory.
    noteFire('closed_table_hand_memory_released');
    return true;
  }

  /**
   * FIX 147 + Phase 1.2 PR-G-real: heartbeat check loop, scheduled through
   * DeadlineScheduler instead of setInterval. The callback re-arms itself
   * for the next tick so a single process-global tick loop drives every
   * table's heartbeat. heartbeatActive guards against races: stop() flips
   * it to false and cancels the pending entry; any callback that fires
   * between flag flip and cancel sees `running === false || heartbeatActive === false`
   * and bails without re-arming.
   *
   * IMPORTANT: horses are server-side bots without real WS clients sending
   * heartbeats, so the loop synthesises one for every seated horse before
   * sweeping for stale heartbeats. Removing this would cause every horse
   * at the table to time out every 10s and fold their hand. (Dan flagged
   * this explicitly during the PR-G-real refactor.)
   */
  /**
   * CHIP CONTINUITY: open the door for every held leave whose clock has run
   * out. Runs after each presence sweep (10 s). The database is asked through
   * the same guarded call as any other voluntary leave, so a mirror that is
   * ahead of the truth is simply refused again and the mirror re-adopts the
   * database's remaining time.
   */
  /**
   * HIT AND RUN: a confirmed early leave survives an engine restart. The
   * database keeps it on the session (hr_blind_off); the first presence sweep
   * after a restart reads every seat's session back, and any seat whose
   * session is still blinded off and still owes hands is held again here.
   */
  protected restoreBlindOffFromSessions(): void {
    if (this.isTournamentTable()) return;
    for (const p of this.seatedPlayers ?? []) {
      if (this.leaveHeldByClock.has(p.user_id) || !p.occupancy_id) continue;
      const row = this.chipContinuity.row(p.user_id);
      if (!row?.blind_off) continue;
      if (this.isLightningAnchorNow()) {
        // A restart after the final owed deal must still restore the original
        // departure intention. The normal release door checks the count and
        // live hand before cashing out; zero owed must not lose that intention.
        this.leaveHeldByClock.set(p.user_id, p.occupancy_id);
        this.chipContinuity.markBlindOff(p.user_id, true);
        continue;
      }
      const lock = this.chipContinuity.leaveLock(
        p.user_id,
        this.handCountStack(p.user_id, p.stack)
      );
      if (!lock.locked) continue;
      this.holdLockedLeave(p.user_id, lock.handsRemaining);
    }
  }

  protected async releaseLeavesHeldByClock(): Promise<void> {
    if (this.leaveHeldByClock.size === 0 || this.isTournamentTable()) return;
    if (isMaintenanceFrozen()) return;
    const releaseSeatBoundary = await this.acquireSeatBoundary();
    try {
      while (this.postHandTasksPromise) {
        const pending = this.postHandTasksPromise;
        await pending;
        if (this.postHandTasksPromise === pending) break;
      }
      // A LIGHTNING ANCHOR'S COUNT MOVES WHERE THIS ENGINE CANNOT SEE IT
      // (2026-11-09, BUG-7C1347FF). The owed hands of a held leave are played
      // in the pool and counted by the Lightning settlement trigger, and a
      // responsible-gaming end waives them in the database. The mirror is
      // refreshed only by this table's own settlements and presence changes,
      // neither of which a blinded-off anchor seat has, so it went on reading
      // "hands owed" after the count completed and the seat was never cashed
      // out. Read every held seat fresh before deciding (the same read POST
      // /leave makes for an anchor); a read that fails keeps the old row and
      // the seat is simply asked again on the next pass.
      if (this.isLightningAnchorNow()) {
        const held = [...this.leaveHeldByClock.keys()].filter((userId) =>
          this.seatedPlayers.some((p) => p.user_id === userId)
        );
        if (held.length > 0) {
          await this.chipContinuity.evaluate(
            held.map((userId) => ({ user_id: userId, active: this.isContinuityActive(userId) }))
          );
        }
      }
      for (const [userId, occupancyId] of [...this.leaveHeldByClock]) {
        const seated = this.seatedPlayers.find((p) => p.user_id === userId);
        if (!seated || seated.occupancy_id !== occupancyId) {
          // Gone by another path (eviction, kick): nothing to release.
          this.leaveHeldByClock.delete(userId);
          continue;
        }
        if (this.handController) {
          const live = this.handController.getState().players.find((p) => p.user_id === userId);
          if (live) continue; // dealt in after all: wait for the boundary
        }
        // HIT AND RUN: still owing hands, the seat goes on being blinded off -
        // unless nobody else is left to deal with, which leaves nobody to have
        // hit and run from: the hold ends as a system exit.
        const owes = this.chipContinuity.leaveLock(
          userId,
          this.handCountStack(userId, seated.stack)
        ).locked;
        const nobodyElse =
          owes &&
          !this.isLightningAnchorNow() &&
          !this.seatedPlayers.some(
            (p) =>
              p.user_id !== userId &&
              p.stack > 0 &&
              !this.leaveHeldByClock.has(p.user_id) &&
              !this.disconnectEngine.isSittingOut(this.tableId, p.user_id)
          );
        if (owes && !nobodyElse) {
          // #10740: a queued Lightning leave still owing hands is sat out and
          // pending, which the pool never deals; send it back as a blind off.
          await this.returnOwedLightningLeaveToPool(userId, seated);
          continue;
        }
        // THE GAME, NOT THE TABLE (2026-11-14): alone here is not alone in the
        // game. While another table of the same game deals, the seat keeps its
        // obligation and the game moves it there; the database bounds the wait.
        if (nobodyElse && (await this.owedLeavePlaysOnInGame(userId, seated))) continue;
        if (nobodyElse) {
          await atomicCashout(userId, this.tableId, seated.seat_number, {
            occupancyId: seated.occupancy_id,
          });
          if (
            this.seatedPlayers.some((p) => p.user_id === userId && p.occupancy_id === occupancyId)
          ) {
            this.seatedPlayers = this.seatedPlayers.filter(
              (p) => p.user_id !== userId || p.occupancy_id !== occupancyId
            );
          }
          this.leaveHeldByClock.delete(userId);
          this.disconnectEngine.unregisterPlayer(this.tableId, userId);
          this.forgetTimeBank(userId);
          this.straddleEngine.removePlayer(this.tableId, userId);
          this.preActionEngine.removePlayer(this.tableId, userId);
          this.chipContinuity.forget(userId);
          this.hub?.emitEvent(this.tableId, {
            type: 'seat_left',
            table_id: this.tableId,
            seat: seated.seat_number,
            user_id: userId,
            mid_hand: false,
            timestamp: Date.now(),
          });
          console.log(
            `[ServerTableEngine:${this.tableId}] held leave released for ${userId} - nobody else left to play the owed hands`
          );
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
          continue;
        }
        const res = await atomicCashoutVoluntary(
          userId,
          this.tableId,
          seated.seat_number,
          seated.occupancy_id
        );
        if (this.seatedPlayers.some((p) => p.user_id === userId && p.occupancy_id !== occupancyId))
          continue;
        if (res.ok) {
          this.seatedPlayers = this.seatedPlayers.filter(
            (p) => p.user_id !== userId || p.occupancy_id !== occupancyId
          );
          this.leaveHeldByClock.delete(userId);
          this.disconnectEngine.unregisterPlayer(this.tableId, userId);
          this.forgetTimeBank(userId);
          this.straddleEngine.removePlayer(this.tableId, userId);
          this.preActionEngine.removePlayer(this.tableId, userId);
          this.chipContinuity.forget(userId);
          this.hub?.emitEvent(this.tableId, {
            type: 'seat_left',
            table_id: this.tableId,
            seat: seated.seat_number,
            user_id: userId,
            mid_hand: false,
            timestamp: Date.now(),
          });
          console.log(
            `[ServerTableEngine:${this.tableId}] held leave released for ${userId} - the owed hands are played`
          );
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
        } else if (res.code === 'LEAVE_LOCKED') {
          this.chipContinuity.noteRefusal(userId, res.stayRemainingMs);
          await this.returnOwedLightningLeaveToPool(userId, seated);
        } else if (res.code === 'LIGHTNING_HAND_IN_PROGRESS') {
          // The seat is in a live Lightning hand: queue the departure behind
          // it (the pool stops matching a seat with a pending cash-out), and
          // the Lightning deferred-leave pass completes it after that hand.
          this.leaveHeldByClock.delete(userId);
          this.chipContinuity.markBlindOff(userId, false);
          await this.deferHeldLightningLeave(userId, seated.seat_number, occupancyId);
        }
      }
    } finally {
      releaseSeatBoundary();
    }
  }

  /**
   * CHIP CONTINUITY (OPORD 1.3 section 6.3): the stay clock ticks only while
   * the player is seated, in, and here. Sitting out (or asked to after this
   * hand), disconnected, or away (page hidden, AFK strikes) all freeze it -
   * the remainder is kept, never reset.
   */
  /**
   * CHIP CONTINUITY: a leave_pending seat was refused at the door (the player
   * won the hand they asked to leave during and is now ahead with clock
   * left). They are still seated - sat out by their own request - and are
   * told the countdown. Nothing is torn down.
   */
  protected onLeaveRefusedAtSettlement(
    userId: string,
    stayRemainingMs: number,
    occupancyId: string
  ): void {
    const current = this.seatedPlayers.find((p) => p.user_id === userId);
    const original = occupancyId;
    // The stay clock holds this leave now; its own release retries it, not
    // the every-pass Lightning retry.
    this.lightningDeferredLeaves?.delete(userId);
    if (!original || current?.occupancy_id !== original) return;
    this.leaveHeldByClock.set(userId, original);
    // HIT AND RUN: the hand they asked to leave during left them owing hands
    // in profit; the seat (already sat out) is blinded off for them.
    if (!this.isLightningAnchorNow()) {
      this.chipContinuity.markBlindOff(userId, true);
      this.detachTableWork(
        'setCashSessionBlindOff',
        setCashSessionBlindOff(this.tableId, userId, true)
      );
    }
    this.chipContinuity.noteRefusal(userId, stayRemainingMs);
    console.log(
      `[ServerTableEngine:${this.tableId}] leave_pending refused at settlement for ${userId} - stay clock ${stayRemainingMs}ms remaining`
    );
    this.hub?.emitEvent(this.tableId, {
      type: 'leave_blocked',
      table_id: this.tableId,
      user_id: userId,
      stay_remaining_ms: stayRemainingMs,
      timestamp: Date.now(),
    });
  }

  /** Moves already announced to their player (once per move id). */
  protected announcedSeatMoves: Set<string> = new Set();

  /**
   * A SWAP SIDE HOLDING FOR ITS PARTNER (Dan 2026-09-05). Two seat-change
   * requests that would take each other's table are swapped: both chairs are
   * occupied, so the first side to reach its hand boundary cannot land and is
   * held OUT OF THE DEAL here (not sat out: the sit-out clock and its
   * eviction are for a player who chose to leave the action) until the other
   * table's boundary lands both chairs in one transaction. Cleared when the
   * player vanishes from this table's roster (the swap landed), or when the
   * pending list no longer carries their move (it was cancelled or expired).
   */
  protected heldForSwap: Set<string> = new Set();
  /**
   * SEAT-BOUNDARY GENERATIONS (2026-10-24), captured before this table's
   * pending-move read and roster read; compared, synchronously, immediately
   * before dealHand. See server/src/cluster/seatBoundarySignals.ts.
   */
  protected seatMovePlanGenerationAtRead = 0;
  protected seatMoveGamePlanGenerationAtRead: number | undefined = undefined;
  protected seatMoveTablePlanGenerationAtRead = 0;
  protected seatArrivalGenerationAtRoster = 0;

  /**
   * WHAT THIS ENGINE STILL HOLDS FOR A MOVE, AGAINST WHAT IS STILL PENDING
   * (2026-09-09, must-move audit).
   *
   * Both prunes used to live inside `announcePendingSeatMoves`, which runs
   * IMMEDIATELY BEFORE `dealHand` and therefore never runs on a table that
   * cannot deal. A held swap side is filtered out of `activePlayers`, so on a
   * two-handed table one hold drops the table below the minimum, it takes the
   * idle branch, and it never announces again: if that swap then died in a way
   * the executor is never asked about - the planner cancelling the request, or
   * plain expiry - the player stayed out of the deal for ever and the table
   * never dealt another hand. Called from the announce AND from every execute,
   * so both loops reach it (idle: every 3 s, waiting: every 5 s).
   *
   * NEVER CALLED WITH A FAILED READ. `pendingSeatMoves` returns null for that,
   * and pruning against a list that is empty only because PostgREST hiccuped
   * would release a hold whose entire job is to keep a player out of a hand
   * the other table is about to move them out of.
   */
  protected reconcileSeatMoveHolds(pending: readonly PendingSeatMove[]): void {
    const live = new Set(pending.map((m) => m.move_id));
    for (const id of this.announcedSeatMoves) {
      if (!live.has(id)) this.announcedSeatMoves.delete(id);
    }
    // A held swap side whose move is no longer pending (cancelled, expired,
    // or landed from the other table) is released; if they are still seated
    // here they are simply back in the deal.
    const liveHeld = new Set(pending.filter((m) => m.ready_at != null).map((m) => m.player_id));
    for (const uid of this.heldForSwap) {
      if (!liveHeld.has(uid)) this.heldForSwap.delete(uid);
    }
    // The database keeps ready_at through a restart or a lost executor reply.
    // Rebuild the hold for the original stay before the partner can move it.
    for (const m of pending) {
      if (m.ready_at == null) continue;
      const current = this.seatedPlayers.find((p) => p.user_id === m.player_id);
      if (current?.occupancy_id === m.source_occupancy_id) {
        this.heldForSwap.add(m.player_id);
      } else {
        this.heldForSwap.delete(m.player_id);
      }
    }
  }

  /**
   * MUST-MOVE, the engine's half (OPORD 1.3 s9.5, OPORD 1.4 s18.3). At the
   * START of a hand every player with a planned move is told, once:
   * "Seat Open On Main 2. Moving After This Hand." Nothing is asked.
   *
   * THE PROMISE IS WRITTEN DOWN (2026-09-05): the row is stamped announced_at
   * and its expiry extended to cover the hand, so settlement executes exactly
   * the moves the deal promised, and a slow hand cannot expire one from under
   * the player who was told. Called immediately before dealHand, so it only
   * ever speaks of a hand that is about to be dealt.
   */
  /**
   * The pending list, or `null` when the read FAILED.
   *
   * `pendingSeatMoves` THROWS on an unreadable answer (#3974, and see the long
   * note on that function). That is the right contract for the service: an
   * enumeration nobody could read must never be mistaken for an empty one, and
   * a throw cannot be ignored by accident the way a value can.
   *
   * At these two call sites "I could not tell" must CHANGE NOTHING: do not
   * prune, release a swap hold, or announce. The pre-deal caller also defers
   * the deal: after restart or a lost executor reply a durable ready_at can
   * exist without a local hold. An unread list is never an empty one. So
   * the throw is translated here, once, and reported: everything above this
   * line keeps main's contract, everything below it keeps this lane's
   * invariant.
   */
  private preparedPendingSeatMoves: {
    tableGen: number;
    gameGen: number;
    planGen: number;
    promise: Promise<PendingSeatMove[] | null>;
  } | null = null;

  /**
   * Overlap the read-only `pendingSeatMoves` query with `prepareNextHand()`
   * on clustered cash tables (incident 1e532243). `announcePendingSeatMoves()`
   * consumes this result only when all three move-plan generations are still
   * unchanged; any plan committed in the meantime forces a fresh inline read.
   */
  protected startPreparedPendingSeatMoves(wrap?: <T>(work: Promise<T>) => Promise<T>): void {
    this.preparedPendingSeatMoves = null;
    if (this.isTournamentTable() || !this.tableInfo?.cluster_id || !this.lifecycleCanMutate())
      return;
    const tableGen = tableMovesPlannedGeneration(this.tableId);
    const gameGen = gameWideMovesPlannedGeneration(this.tableInfo.cluster_id);
    const planGen = movesPlannedGeneration(this.tableInfo.cluster_id);
    const raw = this.fetchPendingSeatMoves();
    const promise = wrap ? wrap(raw) : raw;
    promise.catch(() => undefined);
    this.preparedPendingSeatMoves = { tableGen, gameGen, planGen, promise };
  }

  protected clearPreparedPendingSeatMoves(): void {
    this.preparedPendingSeatMoves = null;
  }

  private async fetchPendingSeatMoves(): Promise<PendingSeatMove[] | null> {
    try {
      return await pendingSeatMoves(this.tableId);
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.pending_seat_moves_unreadable');
      return null;
    }
  }

  private async readPendingSeatMoves(): Promise<PendingSeatMove[] | null> {
    const prepared = this.preparedPendingSeatMoves;
    this.preparedPendingSeatMoves = null;
    if (
      prepared &&
      this.seatMoveTablePlanGenerationAtRead === prepared.tableGen &&
      this.seatMoveGamePlanGenerationAtRead === prepared.gameGen &&
      this.seatMovePlanGenerationAtRead === prepared.planGen
    ) {
      return prepared.promise;
    }
    return this.fetchPendingSeatMoves();
  }

  protected async announcePendingSeatMoves(): Promise<boolean> {
    if (this.isTournamentTable() || !this.tableInfo?.cluster_id) {
      this.clearPreparedPendingSeatMoves();
      return true;
    }
    if (!this.lifecycleCanMutate()) {
      this.clearPreparedPendingSeatMoves();
      return false;
    }
    // Captured BEFORE the read: a plan committed after this instant reaches
    // the synchronous check before dealHand even if this read missed it.
    this.seatMoveTablePlanGenerationAtRead = tableMovesPlannedGeneration(this.tableId);
    this.seatMoveGamePlanGenerationAtRead = gameWideMovesPlannedGeneration(
      this.tableInfo?.cluster_id
    );
    this.seatMovePlanGenerationAtRead = movesPlannedGeneration(this.tableInfo?.cluster_id);
    const pending = await this.readPendingSeatMoves();
    // A fresh engine has no local swap holds. Unknown durable readiness must
    // defer its next deal too, rather than move a player out of a live hand.
    if (!this.lifecycleCanMutate() || pending === null) return false;
    this.reconcileSeatMoveHolds(pending);
    // A vacancy may be planned during the between-hand rest, after settlement
    // already read its moves. Feed it here before another feeder hand starts.
    // Use the single shared runnability predicate (`isSeatMoveRunnableNow`)
    // across mainMoves, post-exec defer checks, skipAnnounce, and
    // executePendingSeatMoves so heldDepartures, variety/drain holds, and
    // cooling-down destinations never defer deals behind the 3-second sleep.
    const mainMoves = pending.filter(
      (move) =>
        seatMoveIsDue(move, { announcedOnly: true, mustMoveOnly: true }) &&
        this.isSeatMoveRunnableNow(move) &&
        this.seatedPlayers.some(
          (seat) =>
            seat.user_id === move.player_id && seat.occupancy_id === move.source_occupancy_id
        )
    );
    const refusedMoveIds = new Set<string>();
    if (mainMoves.length > 0) {
      // The outer read/deal budget cannot cancel an issued transfer. Keep this
      // boundary until its actual result settles, including after a timeout.
      const release = await this.acquireSeatBoundary();
      try {
        if (!this.lifecycleCanMutate()) return false;
        await this.executePendingSeatMoves(
          { announcedOnly: true, mustMoveOnly: true },
          pending,
          undefined,
          refusedMoveIds
        );
        if (!this.lifecycleCanMutate()) return false;
      } finally {
        release();
      }
      // A frozen, held, or transiently unresolved transfer must not be sent
      // into another hand. Terminally refused moves where the executor already
      // cancelled the row and the player keeps their chair — or sibling moves
      // that are no longer runnable after this batch — do not defer the next
      // deal behind the 3-second sleep.
      if (
        mainMoves.some(
          (move) =>
            !refusedMoveIds.has(move.move_id) &&
            this.isSeatMoveRunnableNow(move) &&
            this.seatedPlayers.some(
              (seat) =>
                seat.user_id === move.player_id && seat.occupancy_id === move.source_occupancy_id
            )
        )
      )
        return false;
    }
    const skipAnnounce = (m: PendingSeatMove) =>
      refusedMoveIds.has(m.move_id) || !this.isSeatMoveRunnableNow(m);
    const fresh: string[] = [];
    for (const m of pending) {
      if (
        skipAnnounce(m) ||
        !this.seatedPlayers.some(
          (p) => p.user_id === m.player_id && p.occupancy_id === m.source_occupancy_id
        )
      )
        continue;
      /* PRESENCE FOLLOWS THE PLAYER (2026-09-05). Stamped here, once per
         hand, for EVERY pending move rather than only for the ones this
         engine executes - because a SWAP is landed by the OTHER table's
         transaction, so the partner's own engine never runs an executor and
         this is its only chance to hand its player's presence over. Harmless
         for a move that never lands: an unclaimed deposit expires. */
      this.depositPresenceForMove(m.player_id, m.to_table_id, m.move_id, m.source_occupancy_id);
      if (m.announced_at == null) fresh.push(m.move_id);
      if (this.announcedSeatMoves.has(m.move_id)) continue;
      this.announcedSeatMoves.add(m.move_id);
      this.hub?.emitEvent(this.tableId, {
        type: 'seat_move_pending',
        table_id: this.tableId,
        user_id: m.player_id,
        to_table_id: m.to_table_id,
        to_role: m.to_role,
        to_main_index: m.to_main_index,
        reason: m.reason,
        swap: m.swap_move_id != null,
        message: seatMoveNotice(m),
        timestamp: Date.now(),
      });
    }
    if (fresh.length > 0) await announceSeatMoves(fresh);
    return this.lifecycleCanMutate();
  }

  /** Captured immediately before the roster read of each loop iteration. */
  protected captureSeatArrivalGeneration(): void {
    this.seatArrivalGenerationAtRoster = seatArrivalGeneration(this.tableId);
  }

  /** True for Main 1 of a cash must-move cluster (has no outgoing must-move plans). */
  protected isPrimaryMainTable(): boolean {
    return this.tableInfo?.role === 'main' && Number(this.tableInfo?.main_index) === 1;
  }

  /**
   * Read-only synchronous predicate used by awaitNextHandRest() to wake early
   * inside the rest window without mutating loopPhase or duplicating the sole
   * seatBoundaryChangedUnderRest() call site in the loop.
   */
  protected hasPendingSeatBoundaryChange(): boolean {
    if (this.isTournamentTable()) return false;
    if (seatArrivalGeneration(this.tableId) !== this.seatArrivalGenerationAtRoster) return true;
    if (tableMovesPlannedGeneration(this.tableId) !== (this.seatMoveTablePlanGenerationAtRead ?? 0))
      return true;
    if (this.isPrimaryMainTable()) return false;
    const baseline = this.seatMoveGamePlanGenerationAtRead ?? this.seatMovePlanGenerationAtRead;
    return gameWideMovesPlannedGeneration(this.tableInfo?.cluster_id) !== baseline;
  }

  /**
   * THE LAST LOOK BEFORE THE DEAL (2026-10-24). Synchronous by design: it
   * sits between the two-second rest and dealHand, where nothing may wait
   * (the-next-hand-deals-two-seconds-after-completion). True only when a
   * must-move plan for this table's game, or a seat arriving at this table,
   * committed after this iteration read them; the loop then goes round once
   * more so the plan is executed before another feeder hand and the arrival
   * is dealt into Main's next hand. Every ordinary deal returns false here.
   *
   * Main 1 (`role === 'main' && main_index === 1`) has zero outgoing must-move
   * plans, so it ignores game-wide feeder->Main plan signals while always
   * honoring table-targeted plans (e.g. swaps) and `seatArrivalGeneration`.
   */
  protected seatBoundaryChangedUnderRest(): boolean {
    if (this.isTournamentTable()) return false;
    const tablePlanned =
      tableMovesPlannedGeneration(this.tableId) !== (this.seatMoveTablePlanGenerationAtRead ?? 0);
    const gamePlanned =
      !this.isPrimaryMainTable() &&
      gameWideMovesPlannedGeneration(this.tableInfo?.cluster_id) !==
        (this.seatMoveGamePlanGenerationAtRead ?? this.seatMovePlanGenerationAtRead);
    const planned = tablePlanned || gamePlanned;
    const arrived = seatArrivalGeneration(this.tableId) !== this.seatArrivalGenerationAtRoster;
    if (!planned && !arrived) return false;
    this.setLoopPhase(planned ? 'seat_move_planned_under_rest' : 'seat_arrived_under_rest');
    return true;
  }

  /**
   * A HELD PLAYER IS NOT IN THE DEAL. Read wherever the table counts who is
   * playing the next hand (activePlayers, the liveness count).
   */
  protected isHeldForSwap(userId: string): boolean {
    return this.heldForSwap.has(userId);
  }

  /**
   * A SEAT CHANGED (or a hand ended) on this table. If the table belongs to a
   * must-move game, tell the ClusterController so the game is ticked now,
   * debounced, instead of at the next 5 s pass - and instead of the 30 s rest
   * a dormant game takes. In-process, leader-only, and a no-op everywhere
   * else; `wakeCluster` never throws, and this wrapper makes sure of it, so a
   * controller fault can never become a table fault. 2026-09-05.
   */
  protected wakeClusterGame(reason: string): void {
    const gameId = this.tableInfo?.cluster_id;
    if (!gameId || this.isTournamentTable()) return;
    try {
      // A seat that opened (departure or upward seat move vacating a Main) is
      // planned now, not after the 500 ms burst hold: see ClusterWakeOptions.
      wakeCluster(String(gameId), { now: reason === 'seat_left' || reason === 'seat_move' });
    } catch {
      /* wakeCluster reports its own errors; nothing reaches the loop */
    }
  }

  /**
   * At the END of a hand (announced moves and ordinary must-moves) and whenever the table is
   * below the minimum to deal (every pending move - there is no hand to
   * finish) the planned moves are executed: chair, chips and session go to
   * the other table in one SQL transaction; this engine forgets the player
   * the way it forgets a leaver, except that nothing is cashed out and no
   * clock is closed. The destination engine sees the new seat on its next
   * deal (loadSeatedPlayers) and the controller wakes a dealer for a table
   * that has none.
   */
  protected async cashoutVoluntaryStay(
    player: SeatedPlayer
  ): Promise<Awaited<ReturnType<typeof atomicCashoutVoluntary>> | null> {
    // Snapshot before awaiting: callers may retain a mutable roster object.
    const { user_id, seat_number, occupancy_id } = player;
    const mayReflect = () => {
      if (!this.lifecycleCanMutate()) return false;
      const current = this.seatedPlayers.find((seat) => seat.user_id === user_id);
      return (
        !current || (current.occupancy_id === occupancy_id && current.seat_number === seat_number)
      );
    };
    if (!mayReflect()) return null;
    // HIT AND RUN: the mirror already knows the door would refuse a seat that
    // owes hands in profit; do not ask the database every hand to hear it.
    if (this.chipContinuity?.leaveLock(user_id, player.stack)?.locked === true)
      return { ok: false, code: 'LEAVE_LOCKED', stayRemainingMs: 0 };
    const result = await atomicCashoutVoluntary(user_id, this.tableId, seat_number, occupancy_id);
    // The durable outcome is still retained, but a later stay must not inherit
    // either its refusal clock or the cleanup of its local presence trackers.
    return mayReflect() ? result : null;
  }

  protected async executeIdleSeatMoves(): Promise<string[]> {
    const release = await this.acquireSeatBoundary();
    try {
      if (!this.lifecycleCanMutate()) return [];
      const raw = this.executePendingSeatMoves();
      const budgeted = this.withStepBudget(
        'idle_seat_moves',
        ServerTableEngineBase.DEAL_STEP_BUDGET_MS,
        raw
      );
      // A time budget cannot cancel a committed or in-flight transfer.
      // Keep the boundary until the original operation has actually settled.
      const [outcome, budget] = await Promise.allSettled([raw, budgeted]);
      if (outcome.status === 'rejected') throw outcome.reason;
      if (budget.status === 'rejected') throw budget.reason;
      return outcome.value;
    } finally {
      release();
    }
  }

  private isMustMoveDestinationCoolingDown(move: PendingSeatMove): boolean {
    return (
      move.swap_move_id == null &&
      move.reason === 'must_move' &&
      isSeatMoveDestinationRefused(move.to_table_id)
    );
  }

  /**
   * Single shared runnability predicate for pending seat moves, used by both
   * `announcePendingSeatMoves()` and `executePendingSeatMoves()` so the two
   * phases can never disagree on whether a move is eligible to run right now.
   */
  private isSeatMoveRunnableNow(move: PendingSeatMove): boolean {
    return (
      !this.heldDepartures?.has(move.source_occupancy_id) &&
      !feederStartWaitsForVariety(move) &&
      !this.isMustMoveDestinationCoolingDown(move)
    );
  }

  protected async executePendingSeatMoves(
    opts: ExecuteSeatMovesOptions = { announcedOnly: false },
    /** Read at this boundary by the caller; `null` is a read that FAILED. */
    prefetched?: readonly PendingSeatMove[] | null,
    diagnostic?: LeavePendingAttempt,
    refusedMoveIds?: Set<string>
  ): Promise<string[]> {
    if (this.isTournamentTable() || !this.tableInfo?.cluster_id) return [];
    // 2026-11-18: a Horse's feeder-start move onto an EMPTY extra table waits
    // while a plan game has no table at all (HorseVarietyFirst). It is simply
    // not due at this boundary: it stays pending and expires by its own clock.
    opts = { ...opts, waits: feederStartWaitsForVariety };
    /* ONE READ, USED TWICE (2026-09-09). The list is what the service would
       have fetched anyway, so this costs the same single round trip - and
       having it HERE is what lets a table that cannot deal still release a
       swap hold whose move has died (see reconcileSeatMoveHolds). */
    const pending = prefetched === undefined ? await this.readPendingSeatMoves() : prefetched;
    const beforeMoves = this.lifecycleCanMutate();
    this.recordLeavePendingGuard(diagnostic, 'before_move_execution', beforeMoves);
    if (!beforeMoves) return [];
    if (pending === null) return [];
    diagnostic?.phase('move_hold_reconciliation');
    this.reconcileSeatMoveHolds(pending);
    // 2026-11-15: a seat held back for its pot push asked to leave; it is
    // cashed out by the next-hand sweep and is never moved to another table.
    // Hold reconciliation above still sees the complete list.
    const movable = pending.filter((m) => !this.heldDepartures?.has(m.source_occupancy_id));
    // Enforce the single shared runnability predicate (`isSeatMoveRunnableNow`)
    // across both `announcePendingSeatMoves()` and `executePendingSeatMoves()`.
    const runOpts: ExecuteSeatMovesOptions = {
      ...opts,
      waits: (move) => !this.isSeatMoveRunnableNow(move),
    };
    // Stage the hand-boundary state BEFORE the transaction. The destination
    // may observe its committed seat before this RPC response returns, including
    // idle moves that never passed through a hand-start announcement.
    for (const m of movable) {
      if (!seatMoveIsDue(m, runOpts)) continue;
      this.depositPresenceForMove(m.player_id, m.to_table_id, m.move_id, m.source_occupancy_id);
    }
    let outcome: SeatMoveOutcome;
    let incomplete: SeatMoveBatchError | null = null;
    try {
      outcome = await executePendingSeatMoves(
        this.tableId,
        {
          ...runOpts,
          shouldContinue: () => this.lifecycleCanMutate(),
        },
        movable,
        diagnostic?.move_execution
      );
      diagnostic?.move_execution.finish();
    } catch (error) {
      diagnostic?.move_execution.fail(error);
      diagnostic?.selectFailure('move_execution');
      if (!(error instanceof SeatMoveBatchError)) throw error;
      outcome = error.outcome;
      incomplete = error;
    }
    const { done, held, refused } = outcome;
    // Each landed move is a committed seat at its destination: tell that table
    // now, before any lifecycle check, so its next deal adopts the arrival
    // instead of dealing the roster it read under the rest. A swap partner
    // arrived HERE. See seatBoundarySignals.
    for (const landed of done) {
      clearSeatMoveDestinationRefusal(landed.to_table_id);
      noteSeatArrival(landed.to_table_id);
      if (landed.partner) noteSeatArrival(this.tableId);
    }
    // The SQL move is durable and idempotent, but this process's mirrors and
    // broadcasts belong only to the exact engine generation that requested it.
    const afterMoves = this.lifecycleCanMutate();
    this.recordLeavePendingGuard(diagnostic, 'after_move_execution', afterMoves);
    if (!afterMoves) return [];
    diagnostic?.phase('move_mirrors');
    // A MOVE THAT DID NOT HAPPEN IS SAID OUT LOUD (2026-09-09, must-move
    // audit). The deal promised "Moving After This Hand"; the executor then
    // found the seat taken, the table closed, or the swap partner gone, and
    // cancelled the row with a note. The row said so and the player was told
    // nothing - the corner notice simply vanished on the next lobby poll. They
    // keep the chair they are in; this says so, once, for the one player it
    // is about. The row is already terminal, so it cannot repeat.
    for (const r of refused) {
      refusedMoveIds?.add(r.move_id);
      if (r.reason === 'destination_refused') {
        const refusedMove = movable.find((m) => m.move_id === r.move_id);
        // Only one-way moves attribute destination_refused unambiguously to
        // `to_table_id`; a two-table swap can be refused at `this.tableId`.
        if (refusedMove && refusedMove.swap_move_id == null) {
          noteSeatMoveDestinationRefused(
            refusedMove.to_table_id,
            this.tableInfo?.cluster_id,
            r.reason
          );
        }
      }
      this.announcedSeatMoves.delete(r.move_id);
      this.heldForSwap.delete(r.player_id);
      this.hub?.emitEvent(this.tableId, {
        type: 'seat_move_cancelled',
        table_id: this.tableId,
        user_id: r.player_id,
        move_id: r.move_id,
        reason: r.reason,
        message: seatMoveCancelledNotice(r.reason),
        timestamp: Date.now(),
      });
      console.log(
        `[ServerTableEngine:${this.tableId}] move ${r.move_id} for ${r.player_id} refused (${r.reason}) - the player keeps their chair`
      );
    }
    // The first side of a swap to reach its boundary: held out of the deal
    // until the other table lands both chairs. Told once.
    for (const h of held) {
      const current = this.seatedPlayers.find((sp) => sp.user_id === h.player_id);
      if (!current || current.occupancy_id !== h.source_occupancy_id) continue;
      // A held side is still seated HERE and will be moved by the other
      // table's transaction: refresh its deposit while this engine still has
      // its presence to give.
      this.depositPresenceForMove(h.player_id, h.to_table_id, h.move_id, h.source_occupancy_id);
      if (this.heldForSwap.has(h.player_id)) continue;
      this.heldForSwap.add(h.player_id);
      this.hub?.emitEvent(this.tableId, {
        type: 'seat_move_held',
        table_id: this.tableId,
        user_id: h.player_id,
        to_table_id: h.to_table_id,
        message: 'Seat Change: Waiting For The Other Table To Finish Its Hand.',
        timestamp: Date.now(),
      });
    }
    const movedIds: string[] = [];
    for (const m of done) {
      const current = this.seatedPlayers.find((sp) => sp.user_id === m.player_id);
      if (current && current.occupancy_id !== m.source_occupancy_id) continue;
      movedIds.push(m.player_id);
      this.announcedSeatMoves.delete(m.move_id);
      this.heldForSwap.delete(m.player_id);
      const seated = this.seatedPlayers.find((sp) => sp.user_id === m.player_id);
      /* PRESENCE FOLLOWS THE PLAYER. The freshest possible stamp: taken
         immediately before this engine forgets them, so the destination
         adopts what they were half a second ago rather than what they were at
         the start of the hand. */
      this.depositPresenceForMove(m.player_id, m.to_table_id, m.move_id, m.source_occupancy_id);
      this.disconnectEngine.unregisterPlayer(this.tableId, m.player_id);
      this.forgetTimeBank(m.player_id);
      this.straddleEngine.removePlayer(this.tableId, m.player_id);
      this.preActionEngine.removePlayer(this.tableId, m.player_id);
      this.leaveHeldByClock.delete(m.player_id);
      // The session row followed the player; only this engine's mirror of
      // it is dropped. The destination engine rebuilds its mirror from rows.
      this.chipContinuity.forget(m.player_id);
      /* THE TAB FOLLOWS THE CHAIR, EVEN THROUGH A DROPPED SOCKET (2026-09-09,
         must-move audit). `seat_moved` is the one packet that tells the
         hero's client their chair is now at another table. It was fire-once:
         a hero whose socket was between reconnects for the instant the move
         landed came back to a table they no longer sit at, with nothing to
         tell them where they went. `replay_until` asks the hub to hand it to
         a subscriber that (re)joins this room inside a minute (D3 retention:
         once per subscriber, never to one that already got it live). */
      this.hub?.emitEvent(this.tableId, {
        type: 'seat_moved',
        table_id: this.tableId,
        seat: seated?.seat_number ?? null,
        user_id: m.player_id,
        to_table_id: m.to_table_id,
        to_seat: m.to_seat_number,
        stack: m.stack,
        reason: m.reason,
        timestamp: Date.now(),
        replay_until: Date.now() + 60_000,
      });
      console.log(
        `[ServerTableEngine:${this.tableId}] ${m.player_id} moved to ${m.to_table_id} seat ${m.to_seat_number} with ${m.stack} (${m.reason})`
      );
      // A SWAP LANDED FROM THIS SIDE: the partner left the OTHER table in the
      // same transaction, and that table's engine will only see an empty
      // chair. Tell that table now, so the partner's client follows them the
      // way every mover's does; that engine drops its own mirrors the moment
      // its roster no longer carries them (the gone-player prune).
      if (m.partner) {
        this.hub?.emitEvent(m.partner.from_table_id, {
          type: 'seat_moved',
          table_id: m.partner.from_table_id,
          seat: null,
          user_id: m.partner.player_id,
          to_table_id: m.partner.to_table_id,
          to_seat: m.partner.to_seat_number,
          stack: m.partner.stack,
          reason: 'seat_change',
          timestamp: Date.now(),
          replay_until: Date.now() + 60_000,
        });
        console.log(
          `[ServerTableEngine:${this.tableId}] swap: ${m.partner.player_id} arrived from ${m.partner.from_table_id} into seat ${m.partner.to_seat_number}`
        );
      }
    }
    if (movedIds.length > 0) {
      this.seatedPlayers = this.seatedPlayers.filter((sp) => !movedIds.includes(sp.user_id));
      this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      // The game's seats changed at two tables at once; one wake covers both.
      this.wakeClusterGame('seat_move');
    }
    // Keep the original failure visible after reflecting only confirmed outcomes.
    // The uncertain move and every unattempted move remain outside this cleanup.
    if (incomplete) throw incomplete;
    return movedIds;
  }

  /**
   * Hand this player's presence to the table they are moving to.
   *
   * The FSM entry is exactly what a restart persists to
   * `engine_presence_parked` - `getFsmState` is the one function that answers
   * "what is this seat's presence right now", so the move and the restart
   * carry the same thing and can never drift apart. A player this engine has
   * never registered (a chair created mid-buy-in, or a move planned before the
   * first deal) has no entry and nothing is deposited: the destination then
   * registers them the ordinary way, which is what happened before any of
   * this existed.
   */
  protected depositPresenceForMove(
    playerId: string,
    toTableId: string,
    moveId: string,
    sourceOccupancyId: string
  ): void {
    if (!playerId || !toTableId || toTableId === this.tableId) return;
    if (!moveId || !sourceOccupancyId) return;
    const seated = this.seatedPlayers.find((p) => p.user_id === playerId);
    if (!seated || seated.occupancy_id !== sourceOccupancyId) return;
    const fsm = this.disconnectEngine.getFsmState(this.tableId, playerId);
    if (!fsm) return;
    const bank = this.timeBankEngine.getPlayerBank(this.tableId, playerId);
    const meta = this.timeBankMeta.get(playerId);
    depositMovedPresence(playerId, toTableId, {
      moveId,
      sourceOccupancyId,
      fsm,
      fromTableId: this.tableId,
      timeBank: bank
        ? {
            remainingSeconds: bank.remainingSeconds,
            usesRemaining: bank.usesRemaining,
            initialSeconds: meta?.initialSeconds ?? bank.remainingSeconds,
            baseSeconds: meta?.baseSeconds ?? this.timeBankBaseSeconds,
            dbConsumedSeconds: meta?.dbConsumedSeconds ?? 0,
            unlimitedActivations: bank.unlimitedActivations || meta?.unlimitedActivations === true,
          }
        : null,
    });
  }

  /**
   * The source half of a tournament move's presence handoff (2026-10-05).
   * Read by the tournament manager while the source is parked at the hand
   * boundary, before the move RPC. See SeatMovePresence.ts.
   */
  presenceForTournamentMove(playerId: string): DisconnectFsmEntry | null {
    if (!this.isTournamentTable()) return null;
    return this.disconnectEngine.getFsmState(this.tableId, playerId);
  }

  /**
   * The destination half: a player the roster now seats here, with presence
   * deposited by the move that brought them, keeps it. Runs ahead of every
   * registration (see adoptMovedPresence), so the arriving entry is never
   * pre-empted by a fresh CONNECTED one. A carried sit-out is written back to
   * the new chair, which the move RPC opened with is_sitting_out=false, so the
   * felt and the engine agree.
   */
  protected adoptTournamentMovePresence(): void {
    for (const p of this.seatedPlayers) {
      if (this.disconnectEngine.getFsmState(this.tableId, p.user_id)) continue;
      const carried = claimTournamentMovePresence(p.user_id, this.tableId);
      if (!carried) continue;
      this.disconnectEngine.restoreFsmStates(this.tableId, { [p.user_id]: carried.fsm });
      console.log(
        `[ServerTableEngine:${this.tableId}] presence followed ${p.user_id} from ` +
          `${carried.fromTableId} (tournament move): ${carried.fsm.state}`
      );
      if (carried.fsm.state !== 'SAT_OUT' || p.is_sitting_out === true || !p.occupancy_id) continue;
      // THE TABLE BEFORE THE SEAT (2026-11-26). A direct PATCH of
      // is_sitting_out locked the chair first and then, through the
      // zz_note_human_seat_seen trigger, the tables row, while the f06 table
      // lane (fn_ca_f06_share_table_lane) takes the tables row and then every
      // chair: deadlock 2026-11-26 16:22:05 UTC. fn_cash_seat_sitout takes the
      // table first, like every other sit-out write.
      void this.seatSitOutPersistence
        .persist(this.tableId, p.user_id, p.occupancy_id, true)
        .catch((err) => {
          reportError(err, 'ServerTableEngine.' + this.tableId + '.moved_sitout_persist_threw');
        });
    }
  }

  /**
   * ADOPT WHAT ARRIVED WITH THE PLAYER (2026-09-05).
   *
   * Called on every seat sweep, from BOTH the start-up wait loop and the
   * dealing loop, for the same reason `restoreSitOutsFromSeats` is called from
   * both: a table below the minimum to deal never reaches the dealing loop,
   * and a feeder's mover often lands on exactly such a table.
   *
   * IT MUST RUN BEFORE `restoreSitOutsFromSeats`, and the order is load-
   * bearing rather than tidy. `restoreSitOutsFromSeats` calls
   * `registerPlayer`, and `restoreFsmStates` refuses - correctly - to clobber
   * a live entry, so registering first would leave the arriving player with a
   * fresh CONNECTED state and throw the strikes, the away-blind budget and the
   * sit-out clock away, which is the whole bug this closes.
   *
   * The time bank is seeded here too, and only here: the dealing loop's own
   * seeding is guarded on `!getPlayerBank(...)`, so a bank adopted now is the
   * one the player keeps and the free refill never happens for a mover.
   */
  protected async adoptMovedPresence(): Promise<boolean> {
    if (!this.lifecycleCanMutate()) return false;
    if (this.isTournamentTable()) this.adoptTournamentMovePresence();
    const candidates = this.seatedPlayers
      .filter((p) => hasMovedPresence(p.user_id, this.tableId))
      .map((p) => ({ userId: p.user_id, occupancyId: p.occupancy_id }));
    if (candidates.length === 0) return true;
    let arrivals: CashMoveArrival[];
    try {
      arrivals = await readCashMoveArrivals(
        this.tableId,
        candidates.map((p) => p.occupancyId ?? '')
      );
    } catch (error) {
      reportError(error, 'ServerTableEngine.seat_move_arrival_unreadable', {
        tableId: this.tableId,
      });
      return false;
    }
    if (!this.lifecycleCanMutate()) return false;
    for (const arrival of arrivals) {
      if (
        !candidates.some(
          (candidate) =>
            candidate.userId === arrival.player_id &&
            candidate.occupancyId === arrival.destination_occupancy_id
        )
      )
        continue;
      const p = this.seatedPlayers.find(
        (seat) =>
          seat.user_id === arrival.player_id &&
          seat.occupancy_id === arrival.destination_occupancy_id
      );
      if (!p) continue;
      const carried = claimMovedPresence(p.user_id, this.tableId, {
        moveId: arrival.move_id,
        fromTableId: arrival.from_table_id,
        sourceOccupancyId: arrival.source_occupancy_id,
        destinationOccupancyId: arrival.destination_occupancy_id,
      });
      if (!carried) continue;
      const restored = this.disconnectEngine.restoreFsmStates(this.tableId, {
        [p.user_id]: carried.fsm,
      });
      if (carried.timeBank && !this.timeBankEngine.getPlayerBank(this.tableId, p.user_id)) {
        this.timeBankEngine.initializePlayer(this.tableId, p.user_id, {
          remainingSeconds: carried.timeBank.remainingSeconds,
          usesRemaining: carried.timeBank.usesRemaining,
          unlimitedActivations: carried.timeBank.unlimitedActivations,
        });
        this.timeBankMeta.set(p.user_id, {
          initialSeconds: carried.timeBank.initialSeconds,
          baseSeconds: carried.timeBank.baseSeconds,
          dbConsumedSeconds: carried.timeBank.dbConsumedSeconds,
          ...(carried.timeBank.unlimitedActivations ? { unlimitedActivations: true } : {}),
        });
      }
      console.log(
        `[ServerTableEngine:${this.tableId}] presence followed ${p.user_id} from ` +
          `${carried.fromTableId}: ${carried.fsm.state}` +
          (restored ? '' : ' (a live observation already won)')
      );
    }
    return true;
  }

  /**
   * A DEPARTED PLAYER LEAVES NO TIME-BANK METADATA BEHIND (2026-09-25,
   * release 778075b4).
   *
   * The invariant: `timeBankMeta` may name only a user who either has a live
   * bank in `timeBankEngine` or is covered by `stoppedTimeBankCustody`. The
   * deal creates the bank and its metadata together
   * (ServerTableEngineDealing, "Only initialize time bank if player is NEW"),
   * `captureParkedTimeBanks` reads them together, and `performStop` refuses
   * custody when metadata names a user with no bank ("Stopped time bank
   * metadata has no original balance"). Until this helper, every departure
   * removed the bank and kept the metadata: the cash branch of
   * `adoptSeatRoster` was the one place that deleted it, and the tournament
   * branch deleted nothing. So on a tournament table every player who was
   * ever moved to another table or eliminated left a metadata entry behind,
   * the stop-time check refused, the refusal happened before the custody
   * object was assigned, `hasUnretiredStoppedTimeBankCustody()` answered true
   * for ever through its `timeBankMeta.size > 0` branch, `unregisterTableEngine`
   * refused, and the manager's stop failed every five seconds. Production
   * measured 31,061 such refusals over 24 engines in 1.6 hours; 17 managers
   * quarantined with `tournament_lease_lost_stop_failed`, 50 tables idle.
   *
   * The stop-time check is right and is not weakened. The departures agree
   * with it: a player who leaves this engine loses the bank and the metadata
   * in one call. A cash seat-move deposits the player's presence (with the
   * bank and its metadata) for the destination BEFORE it calls this, in the
   * same synchronous block; a tournament move carries nothing engine-side
   * (the destination deals a fresh allowance), so nothing is deposited after
   * it is forgotten.
   */
  protected forgetTimeBank(userId: string): void {
    this.timeBankEngine.removePlayer(this.tableId, userId);
    this.timeBankMeta.delete(userId);
  }

  /** Retire departed/replaced cash stays; return only replacements for arrival detection. */
  protected adoptSeatRoster(nextRoster: SeatedPlayer[]): string[] {
    if (!this.lifecycleCanMutate()) return [];
    const previous = new Map(this.seatedPlayers.map((p) => [p.user_id, p.occupancy_id]));
    this.seatedPlayers = nextRoster;
    this.syncSeatAliases();
    // OPPONENT HUD (2026-11-20, lane OPPONENT-HUD; owner 3:20 PM: "AS SOON AS A PLAYER JOINS A TABLE ... AS WELL AS
    // WHEN THEY MOVE TABLES"): every seated player's lifetime profile is warmed now, ahead of his first hand. Fire and
    // forget; PLO4/PLO5 cash and tournaments; never throws. A player arriving by a table move (a cash seat-move or a
    // tournament balance move deposited for this table, read before this engine claims it) is the 'move' trigger
    // (AUDIT-C item 5: opponent_hud_ready_move_ms_*); everyone else is 'sit'.
    const tournamentTable = this.isTournamentTable();
    const moved: string[] = [];
    const seated: string[] = [];
    for (const p of nextRoster)
      (!previous.has(p.user_id) &&
      (tournamentTable
        ? hasTournamentMovePresence(p.user_id, this.tableId)
        : hasMovedPresence(p.user_id, this.tableId))
        ? moved
        : seated
      ).push(p.user_id);
    const variant = this.activeHandVariant();
    if (moved.length) warmOpponentHudSeats(moved, variant, tournamentTable, 'move');
    warmOpponentHudSeats(seated, variant, tournamentTable, 'sit');
    /* A GAME THAT FILLS ASKS FOR ITS LINE WHEN IT FILLS (Dan 2026-11-22): a
       roster that gained a player and fills this cash table tells the fleet
       at this boundary (services/HorseLineOnArrival). */
    if (
      !tournamentTable &&
      nextRoster.length >= (Number(this.tableInfo?.max_players) || Infinity) &&
      nextRoster.some((p) => !previous.has(p.user_id))
    )
      noteCashSeatCommitted(this.tableId);
    // The roster now speaks for every committed arrival (SeatArrivalDisplay).
    this.seatArrivals.adoptRoster(nextRoster);
    /* PRESENCE DOES NOT OUTLIVE THE SEAT (2026-10-04). The roster is the one
       authority on who sits here, and the presence FSM is the engine's mirror
       of those seats. Two paths filled the mirror with players the roster no
       longer holds: a tournament departure (the seat closes in the database
       and this engine runs no leave path for it) and a restart (the park
       restores every entry it was written with, seated or not). Forgetting a
       mirror entry is not a seat release: no row is read or written, and
       TournamentGhostSeat's single database authority is untouched. A cash
       stay that ended is torn down whole by the loop below, so on that path
       this runs after it and finds only what the loop could not know about.
       See DisconnectEngine.retainOnly for what a stale entry costs. */
    const forgetUnseatedPresence = (): void => {
      this.disconnectEngine.retainOnly(
        this.tableId,
        nextRoster.map((p) => p.user_id)
      );
    };
    if (this.isTournamentTable()) {
      forgetUnseatedPresence();
      // A tournament seat closes in the database (a balancing move or an
      // accepted elimination) and is simply absent from the next roster; the
      // engine runs no leave path of its own for it (TournamentGhostSeat.law).
      // This is therefore the one place a tournament departure is observed,
      // and the bank and its metadata are forgotten here, together. The
      // seat's parked balance, if any, is dropped with `parkedTimeBanks` by
      // `applyParkedTimeBanks` below exactly as before.
      for (const userId of previous.keys()) {
        if (nextRoster.some((p) => p.user_id === userId)) continue;
        this.forgetTimeBank(userId);
      }
      this.applyParkedTimeBanks(nextRoster);
      return [];
    }
    const replaced: string[] = [];
    for (const [userId, occupancyId] of previous) {
      const current = nextRoster.find((p) => p.user_id === userId);
      if (current && current.occupancy_id === occupancyId) continue;
      if (current) replaced.push(userId);
      this.knownPlayerIds.delete(userId);
      this.waitingForBB.delete(userId);
      this.postingBBToEnter.delete(userId);
      this.postBBWhenClear.delete(userId);
      this.pendingPostToEnter.delete(userId);
      this.mustPostBB.delete(userId);
      this.returningFromSitout.delete(userId);
      this.heldForSwap.delete(userId);
      this.dealtInUserIds.delete(userId);
      this.pendingSitOut.delete(userId);
      this.leaveHeldByClock.delete(userId);
      this.horseRebuys.delete(userId);
      this.disconnectEngine.unregisterPlayer(this.tableId, userId);
      this.timeBankEngine.removePlayer(this.tableId, userId);
      this.timeBankMeta.delete(userId);
      this.straddleEngine.removePlayer(this.tableId, userId);
      this.preActionEngine.removePlayer(this.tableId, userId);
      this.chipContinuity.forget(userId);
    }
    forgetUnseatedPresence();
    this.applyParkedTimeBanks(nextRoster);
    return replaced;
  }

  private applyParkedTimeBanks(nextRoster: SeatedPlayer[]): void {
    // The first authoritative roster binds restored banks to the same stays.
    // Legacy rows and later seat occupants keep ordinary allowance seeding.
    for (const seat of nextRoster) {
      const bank = this.parkedTimeBanks?.[seat.user_id];
      if (
        !bank ||
        bank.occupancyId !== seat.occupancy_id ||
        this.timeBankEngine.getPlayerBank(this.tableId, seat.user_id)
      )
        continue;
      this.timeBankEngine.initializePlayer(this.tableId, seat.user_id, bank);
      this.timeBankMeta.set(seat.user_id, {
        initialSeconds: bank.initialSeconds,
        baseSeconds: bank.baseSeconds,
        dbConsumedSeconds: bank.dbConsumedSeconds,
        ...(bank.unlimitedActivations === true ? { unlimitedActivations: true } : {}),
      });
    }
    const original = this.inheritedStoppedTimeBankCustody;
    if (original) {
      const states = Object.fromEntries(
        nextRoster
          .filter(
            (seat) =>
              original.occupancies[seat.user_id] === seat.occupancy_id &&
              original.disconnectStates[seat.user_id]
          )
          .map((seat) => [seat.user_id, original.disconnectStates[seat.user_id]])
      );
      this.disconnectEngine.restoreFsmStates(this.tableId, states);
    }
    this.parkedTimeBanks = {};
    this.inheritedStoppedTimeBankCustody = null;
  }

  /**
   * ════════════════════════════════════════════════════════════════════════
   *  A CLUSTER MAY STOP ITS TABLES DEALING WITHOUT CLOSING ONE OF THEM
   *  (Lightning 2.0 Phase 5, 2026-09-21)
   * ════════════════════════════════════════════════════════════════════════
   *
   * The conversion MUST_MOVE -> LIGHTNING sets `tables.dealing_halted_at` on
   * every table of the Cluster as it enters PENDING_ON, clears it again if the
   * conversion aborts back to MUST_MOVE, and leaves it set while the Cluster
   * is `lightning`. Nothing else about the table changes: the seats, the
   * stacks, the custody bindings and the `cash_player_session` rows all stay
   * exactly where they are. Chips never move.
   *
   * THE CONTRACT IS NARROW, AND THIS IS THE WHOLE OF IT.
   * `dealing_halted_at IS NOT NULL` means FINISH THE HAND YOU ARE IN AND DO
   * NOT START ANOTHER. It does NOT mean close the table, drop the engine,
   * unseat anybody or touch a stack. `stopIfClusterTableClosed` below remains
   * the only member that ends an engine over Cluster state, and it still
   * demands a closed row AND an empty table.
   *
   * WHY A POLLED LOCK AND NOT A PAUSE GATE. The five gate owners
   * (`maintenancePaused`, `finalTableDealPaused`, `terminalCloseoutPaused`,
   * the tournament-move owners and hand-for-hand) are raised and released by
   * something that is still in the room: `awaitPauseGate` parks the loop
   * outright and somebody in this process must call `releasePauseGate` to wake
   * it. This owner is a ROW, written by a transaction that has since committed
   * and gone home, and the row is also how the halt survives an engine being
   * reaped and rebuilt. So it belongs with `adminPauseLock` and
   * `maintenanceLock`: polled by the dealing loop, released by nobody.
   *
   * ONE OWNER, NOT A SET. `tournamentMovePauseOwners` is a Set because several
   * planners may fence one table at once. A table has exactly one Cluster and
   * that Cluster's row is the single writer here, so a Set could only ever
   * hold nought or one.
   *
   * THE LATENCY, STATED PLAINLY. The value is re-read by `refreshRakeConfig`,
   * throttled to RAKE_CONFIG_TTL_MS (60s) and called once per pass of the
   * dealing loop through `prepareNextHand`. On its own that made a halt take
   * effect at the end of the hand in progress PLUS AT MOST 60 SECONDS.
   *
   * THE TIGHTER BOUND (2026-09-25). The conversion commit now waits for every
   * leased table to ACKNOWLEDGE the halt, so that minute became a minute the
   * whole Cluster stood in PENDING_ON. The honest fix this comment always
   * named has been taken: a dedicated poll on the halt columns alone,
   * `refreshDealingHalt`, throttled to DEALING_HALT_TTL_MS (5s) for a cash
   * table whose Cluster has Lightning enabled or which is halted, and feeding
   * the SAME single writer below. Such a table asks inside the prepared-hand
   * inputs, so a halt costs the hand in progress plus AT MOST 5 SECONDS plus
   * the rest before the next deal; a parked one asks every pass, so the
   * resume after an abort is bounded by the same 5 seconds. A Cluster table
   * whose Cluster cannot be halted polls once a minute (it also learns
   * `lightning_enabled` that way), and every other table keeps the 60-second
   * rule re-read and nothing more. A rebuilt engine is immediate: it reads
   * the row in `start()`. Every read is numbered before it is sent, and an
   * answer older than one already applied, or sent before the acknowledgement,
   * can never release the halt.
   *
   * THE ACKNOWLEDGEMENT. A table PARKED at either halt gate with no hand in
   * progress calls `fn_cash_table_observe_dealing_halt` once per distinct
   * `dealing_halted_at` value (`observeDealingHalt`). Parked is the whole
   * promise: the loop leaves the gate only on a read that shows the column
   * cleared, so a table that has acknowledged deals nothing more until the
   * database itself says it may.
   */
  protected dealingHaltLock: boolean = false;
  /** Why the row says this table may not deal. Log copy; never a gate. */
  protected dealingHaltReason: string | null = null;
  /**
   * The row's `dealing_halted_at`, verbatim, while halted. The acknowledgement
   * is owed once per distinct value: an abort clears it and a new begin writes
   * a new one, and the new one must be acknowledged afresh.
   */
  protected dealingHaltedAt: string | null = null;
  /** The `dealing_halted_at` value this engine has acknowledged, if any. */
  protected dealingHaltObservedFor: string | null = null;
  /** When the halt columns were last read by ANY path (start, rule re-read, halt poll). */
  protected lastDealingHaltReadAtMs = 0;
  /**
   * ORDERING THE READS (verifier P1, 2026-09-26). Three reads carry the halt
   * columns - `start()`'s loadTable, the rule re-read and the halt poll - and
   * a step budget abandons a slow one without cancelling it, so answers can
   * land out of order. Each read takes a number from `beginDealingHaltRead()`
   * BEFORE its request is sent; an answer is applied only if its number is
   * newer than the last one applied.
   */
  private dealingHaltReadSeq = 0;
  private dealingHaltAppliedSeq = 0;
  /**
   * The newest read number issued when the acknowledgement was SENT. A read
   * issued at or before it may have been answered before the halt was
   * written, so it may never release a halt: after acknowledging, only a read
   * the database answered afterwards can say the halt has lifted.
   */
  private dealingHaltAckBarrierSeq = 0;
  /**
   * `cash_games.lightning_enabled` of this table's Cluster, as the halt poll
   * last read it; null until read (or when the read cannot embed it). Only a
   * Lightning-enabled Cluster can be halted, so it is what earns the fast poll.
   */
  protected clusterLightningEnabled: boolean | null = null;
  /** When the halt poll itself last ran; its slow cadence is kept on its own clock. */
  private lastDealingHaltPollAtMs = 0;
  /** The poll's embedded Cluster read failed once; fall back to the two columns. */
  private dealingHaltEmbedUnavailable = false;
  /** Rate limit for the halt poll's and the acknowledgement's failure lines. */
  private readonly dealingHaltFailureLog = new RateLimitedLog(
    DEALING_HALT_FAILURE_LOG_INTERVAL_MS,
    8
  );

  /**
   * Apply `tables.dealing_halted_at` from a freshly read row. The ONLY writer
   * of the two fields above, with exactly two callers: `start()`, so an engine
   * that was reaped and rebuilt comes back halted, and the throttled re-read
   * in `refreshRakeConfig`, so a halt raised or cleared under a running engine
   * is honoured without a restart.
   *
   * A row that could not be read leaves the lock exactly as it was. Failing
   * open would resume a halted table on a database blip, which is the one
   * outcome the conversion cannot survive; failing closed costs a table
   * nothing but the next 60-second pass.
   */
  /** Number a read that carries the halt columns. Call BEFORE sending it. */
  protected beginDealingHaltRead(): number {
    return ++this.dealingHaltReadSeq;
  }

  protected applyDealingHaltFromRow(
    row: unknown,
    readSeq: number = this.beginDealingHaltRead()
  ): void {
    const fresh = (row ?? null) as {
      dealing_halted_at?: unknown;
      dealing_halted_reason?: unknown;
    } | null;
    if (!fresh) return;
    // An answer older than one already applied says nothing new.
    if (readSeq <= this.dealingHaltAppliedSeq) return;
    const halted = fresh.dealing_halted_at != null;
    // A read sent before the acknowledgement may predate the halt itself;
    // it can never be the one that lets an acknowledged table deal again.
    if (!halted && this.dealingHaltLock && readSeq <= this.dealingHaltAckBarrierSeq) return;
    this.dealingHaltAppliedSeq = readSeq;
    const reason =
      halted && typeof fresh.dealing_halted_reason === 'string'
        ? fresh.dealing_halted_reason
        : null;
    const haltedAt = halted ? String(fresh.dealing_halted_at) : null;
    // Any successful read of the columns is as fresh as the halt poll's own.
    this.lastDealingHaltReadAtMs = Date.now();
    const haltedAtChanged = haltedAt !== this.dealingHaltedAt;
    this.dealingHaltedAt = haltedAt;
    // A cleared halt owes no acknowledgement, and the next halt owes its own.
    if (haltedAt === null) this.dealingHaltObservedFor = null;
    if (this.tableInfo) {
      // Keep the cached row honest too: `tableInfo` is what every other reader
      // of these two columns will reach for, and a boot-time snapshot of a
      // value the database rewrites mid-session is exactly the trap lane E of
      // the must-move audit found in the templated rules (see refreshRakeConfig).
      this.tableInfo.dealing_halted_at = halted ? String(fresh.dealing_halted_at) : null;
      this.tableInfo.dealing_halted_reason = reason;
    }
    if (halted === this.dealingHaltLock && reason === this.dealingHaltReason && !haltedAtChanged)
      return;
    // A new halt gets its own first leave sweep (see shouldSweepQueuedLeaves).
    if (halted && !this.dealingHaltLock) this.queuedLeaveProbeDone = false;
    this.dealingHaltLock = halted;
    this.dealingHaltReason = reason;
    console.log(
      `[ServerTableEngine:${this.tableId}] cluster halt ` +
        (halted
          ? `raised (${reason ?? 'no reason given'}) - this hand finishes, no other starts`
          : 'cleared - the table may deal again')
    );
  }

  /** Last time the empty-cluster-table check read the row. See below. */
  private lastClusterClosedCheckAt = 0;

  /**
   * AN ENGINE ON A CLOSED CLUSTER TABLE STOPS (2026-09-05). The controller
   * closes a breaking table the moment its last chair empties, and nothing
   * on the engine side read that: the engine sat in the idle branch for ever,
   * asking for seats, add-ons, leavers and moves every three seconds on a
   * table no one can join. Asked once a minute, only while the table is
   * empty; a closed row ends this engine, the reaper drops it from the map,
   * and discovery would rebuild it if a seat ever appeared (it cannot: the
   * door refuses a closed table).
   */
  protected async stopIfClusterTableClosed(): Promise<void> {
    if (this.isTournamentTable() || !this.tableInfo?.cluster_id) return;
    if (this.seatedPlayers.length > 0) return;
    const now = Date.now();
    if (now - this.lastClusterClosedCheckAt < 60_000) return;
    this.lastClusterClosedCheckAt = now;
    const { data, error } = await supabase
      .from('tables')
      .select('lifecycle, status')
      .eq('id', this.tableId)
      .maybeSingle();
    if (error) {
      // Once a minute and harmless to miss once - but a read that keeps
      // failing keeps an engine on a closed table for ever, and a swallowed
      // error is how nobody finds out (CLAUDE.md 10.86).
      reportError(error, 'ServerTableEngine.' + this.tableId + '.cluster_closed_read_failed');
      return;
    }
    if (!data) return;
    const row = data as { lifecycle?: string | null; status?: string | null };
    if (row.lifecycle === 'closed' || row.status === 'closed') {
      console.log(
        `[ServerTableEngine:${this.tableId}] cluster table is ${row.lifecycle ?? row.status} and empty - stopping the engine`
      );
      await this.stop();
    }
  }

  /**
   * The halt columns ALONE, on DEALING_HALT_TTL_MS (5s), for a cash table
   * that belongs to a Cluster. See that constant for why the interval is
   * affordable and `dealingHaltLock` for the contract.
   *
   * One select of two columns by primary key, applied through the one writer.
   * A read that fails or finds no row leaves the lock exactly as it was, for
   * the reason `applyDealingHaltFromRow` gives: failing open would resume a
   * converting table on a database blip.
   */
  protected async refreshDealingHalt(): Promise<void> {
    if (!this.tableInfo || this.isTournamentTable() || !this.tableInfo.cluster_id) return;
    const now = Date.now();
    /* THE FAST POLL IS EARNED (verifier P2, 2026-09-26). Only a Cluster with
       Lightning enabled can be halted, so a table polls every
       DEALING_HALT_TTL_MS only while it IS halted (to see the lift, and a new
       halt value, quickly) or while its Cluster has `lightning_enabled`. Every
       other Cluster table asks on DEALING_HALT_SLOW_TTL_MS - the rule
       re-read's minute - on its own clock, because this read is also the one
       that learns `lightning_enabled`. With every Cluster must_move and
       Lightning off, that is one small select per table per minute instead of
       twelve. */
    const clusterId = this.tableInfo.cluster_id;
    const cachedLightning = getClusterLightningEnabled(clusterId, now);
    if (cachedLightning !== null) {
      this.clusterLightningEnabled = cachedLightning;
    }
    const fast = this.dealingHaltLock || this.clusterLightningEnabled === true;
    if (fast) {
      if (now - this.lastDealingHaltReadAtMs < DEALING_HALT_TTL_MS) return;
    } else if (now - this.lastDealingHaltPollAtMs < DEALING_HALT_SLOW_TTL_MS) {
      return;
    }
    this.lastDealingHaltPollAtMs = now;
    this.lastDealingHaltReadAtMs = now;
    try {
      const readSeq = this.beginDealingHaltRead();
      let row: Record<string, unknown> | null = null;
      if (!this.dealingHaltEmbedUnavailable && cachedLightning === null) {
        // One select: the two halt columns and the Cluster's Lightning switch,
        // embedded through tables.cluster_id (hinted by column, so the
        // constraint's name does not matter).
        const embedded = await supabase
          .from('tables')
          .select(
            'dealing_halted_at, dealing_halted_reason, cluster:cash_games!cluster_id(lightning_enabled)'
          )
          .eq('id', this.tableId)
          .maybeSingle();
        if (embedded.error) {
          // Only a relationship PostgREST cannot resolve (PGRST200-series)
          // retires the embed; anything else is a failed read, retried.
          const code = String((embedded.error as { code?: unknown }).code ?? '');
          if (!code.startsWith('PGRST20')) throw embedded.error;
          this.dealingHaltEmbedUnavailable = true;
          console.warn(
            `[ServerTableEngine:${this.tableId}] halt poll cannot embed cash_games.lightning_enabled ` +
              `(${String((embedded.error as { message?: unknown }).message ?? embedded.error)}); ` +
              'reading the halt columns alone on the slow cadence'
          );
        } else {
          row = (embedded.data ?? null) as Record<string, unknown> | null;
          const cluster = Array.isArray(row?.cluster) ? row?.cluster[0] : row?.cluster;
          const enabled = (cluster as { lightning_enabled?: unknown } | null | undefined)
            ?.lightning_enabled;
          if (typeof enabled === 'boolean') {
            this.clusterLightningEnabled = enabled;
            setClusterLightningEnabled(clusterId, enabled, now);
          } else {
            this.clusterLightningEnabled = null;
          }
        }
      }
      if (this.dealingHaltEmbedUnavailable || cachedLightning !== null) {
        const { data, error } = await supabase
          .from('tables')
          .select('dealing_halted_at, dealing_halted_reason')
          .eq('id', this.tableId)
          .maybeSingle();
        if (error) throw error;
        row = (data ?? null) as Record<string, unknown> | null;
      }
      this.applyDealingHaltFromRow(row, readSeq);
    } catch (err) {
      if (this.dealingHaltFailureLog.shouldLog('read')) {
        reportError(err, 'ServerTableEngine.' + this.tableId + '.dealing_halt_read_failed');
      }
    }
  }

  /**
   * ACKNOWLEDGE THE HALT (Lightning 2.0 Phase 5 remediation, 2026-09-25).
   *
   * The conversion commit refuses until every leased member table has
   * acknowledged, through `fn_cash_table_observe_dealing_halt`, that it is
   * parked at a halt gate with no hand in progress. Called ONLY from the two
   * halt gates (the dealing loop's and the quiet loop's), so "parked" is true
   * by construction, and re-checked here for the hand and the settlement,
   * so a future caller cannot acknowledge from the middle of one.
   *
   * ONCE PER DISTINCT `dealing_halted_at`. A value already acknowledged is not
   * sent again; a new value (an abort followed by a new begin) is.
   *
   * WHY THE ANSWER IS SAFE TO GIVE. After this call the loop leaves the gate
   * only on a read that shows the column cleared. That read happens after
   * this call returned, so the database's clearing of the halt came before
   * it, and any LATER halt carries a later `dealing_halted_at` than the
   * acknowledgement this call recorded - it can never be mistaken for one.
   *
   * NEVER A FAULT. A failure - including PGRST202 while the migration is not
   * yet live - is logged at most once a minute and retried on the next park
   * pass. The table stays parked either way: an acknowledgement is the one
   * thing a halted table owes, and not being able to give it is no reason to
   * deal. A null answer means the database holds no halt for this table (it
   * was cleared between our read and this call); nothing is recorded, and the
   * next read will release the gate.
   */
  protected async observeDealingHalt(): Promise<void> {
    if (!this.dealingHaltLock || this.dealingHaltedAt === null) return;
    if (this.dealingHaltObservedFor === this.dealingHaltedAt) return;
    if (this.handController !== null || this.hasSettlementInFlight()) return;
    const haltedAt = this.dealingHaltedAt;
    // Every read already sent is older than this acknowledgement: none of
    // them may release the halt it acknowledges (applyDealingHaltFromRow).
    this.dealingHaltAckBarrierSeq = this.dealingHaltReadSeq;
    try {
      const { data, error } = await supabase.rpc('fn_cash_table_observe_dealing_halt', {
        p_table_id: this.tableId,
      });
      if (error) throw error;
      if (data === null || data === undefined) {
        if (this.dealingHaltFailureLog.shouldLog('observe_null')) {
          console.log(
            `[ServerTableEngine:${this.tableId}] halt acknowledgement found no halt to acknowledge - ` +
              'waiting for the next read'
          );
        }
        return;
      }
      if (!this.dealingHaltLock || this.dealingHaltedAt !== haltedAt) return;
      this.dealingHaltObservedFor = haltedAt;
      this.dealingHaltFailureLog.forget('observe');
      console.log(
        `[ServerTableEngine:${this.tableId}] cluster halt acknowledged (halted at ${haltedAt}, ` +
          `observed at ${String(data)}) - parked with no hand in progress`
      );
    } catch (err) {
      if (!this.dealingHaltFailureLog.shouldLog('observe')) return;
      if (isMissingFunctionError(err)) {
        console.warn(
          `[ServerTableEngine:${this.tableId}] fn_cash_table_observe_dealing_halt is not available ` +
            'yet - the table stays parked and retries on its next pass'
        );
        return;
      }
      reportError(err, 'ServerTableEngine.' + this.tableId + '.dealing_halt_observe_failed');
    }
  }

  /**
   * One pass of a table parked at a halt gate: finish any departure the
   * player asked for, give a busted horse its input device, acknowledge the
   * halt, and let an EMPTY table on a closed Cluster row end its engine.
   * Nothing here deals or moves a seat the player did not ask to move. The
   * one stack this pass may touch is a busted horse's own: its treasury
   * rebuy or its exit, the decision a person at the same anchor makes with
   * the top-up and Stop Playing buttons (see recoverBustedHorsesWhileHalted).
   *
   * `stopIfClusterTableClosed` belongs here because both halt branches
   * `continue` before the line that used to reach it, so a halted table that
   * emptied and was closed kept an engine for ever. It is safe under a halt:
   * it demands a closed row AND zero seated players, and moves no chip.
   */
  protected async passWhileDealingHalted(): Promise<void> {
    // A restarted Lightning anchor reaches this gate before the ordinary
    // waiting loop restores presence or starts its heartbeat tick. The halt
    // stops ordinary deals, not the seated players' input devices. Without
    // this local observation every restored seat stays unknown to matching.
    // Adopt carried state before registering. The halt stops dealing, not
    // the original cash clock or a voluntary departure it is holding.
    // Seat moves and add-ons remain outside this boundary, and so does the
    // sit-out eviction - except the cash sit-out clock of a Cluster that IS
    // Lightning (standUpExpiredLightningSitOuts, never during a conversion).
    if (!this.isTournamentTable() && !isMaintenanceFrozen()) {
      if (!(await this.adoptMovedPresence())) return;
      if (!this.lifecycleCanMutate()) return;
      this.restoreSitOutsFromSeats();
      for (const player of this.seatedPlayers) {
        this.disconnectEngine.registerPlayer(this.tableId, player.user_id);
        if (player.is_horse) this.disconnectEngine.heartbeat(this.tableId, player.user_id);
      }
      this.disconnectEngine.checkStaleHeartbeats(this.tableId);
    }
    await this.completeQueuedLeavesWhileHalted();
    if (!this.lifecycleCanMutate()) return;
    if (!this.isTournamentTable()) {
      // The existing tracker observes changed presence only. Calling it while
      // frozen performs no RPC and records that thaw must refresh its mirror.
      // Run after queued leaves: their native refusal establishes clock holds.
      await this.chipContinuity.sweepPresence(this.seatedPlayers ?? [], (uid) =>
        this.isContinuityActive(uid)
      );
      if (!this.lifecycleCanMutate()) return;
      await this.refreshAnchorContinuity();
      if (!this.lifecycleCanMutate()) return;
      this.restoreBlindOffFromSessions();
      await this.releaseLeavesHeldByClock();
      if (!this.lifecycleCanMutate()) return;
    }
    await this.recoverBustedHorsesWhileHalted();
    if (!this.lifecycleCanMutate()) return;
    await this.reportHorsesTheEngineHeartbeatKeepsHere();
    if (!this.lifecycleCanMutate()) return;
    await this.standUpPlayersWhosePoolSessionEnded();
    if (!this.lifecycleCanMutate()) return;
    await this.standUpExpiredLightningSitOuts();
    if (!this.lifecycleCanMutate()) return;
    await this.observeDealingHalt();
    if (!this.lifecycleCanMutate()) return;
    await this.stopIfClusterTableClosed().catch((err) =>
      reportError(err, 'ServerTableEngine.' + this.tableId + '.halted_cluster_closed')
    );
  }

  /**
   * The quiet loop's queued-leave retry; the dealing loop overrides this to
   * take the sweep `prepareNextHand` already launched. See sweepQueuedLeaves.
   */
  protected async completeQueuedLeavesWhileHalted(): Promise<void> {
    /* The quiet loop runs its own sweep above its gate; nothing to take here. */
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  A LIGHTNING ANCHOR'S BUSTED HORSE IS STILL A HORSE (2026-10-19, 10.5)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * A Cluster's halt parks every anchor table for as long as the Cluster is
   * Lightning, and the parked pass is the only loop such a table runs. At an
   * ordinary cash table a busted horse is rebought from the club treasury or
   * stood up - Settlement step 5, and `recoverBustedSeatedHorses` on every
   * idle pass. Neither ever ran at a parked anchor, so a horse that busted in
   * a Lightning hand sat in the pool on a zero stack for good: never dealt,
   * never rebought, never released, still counted in the pool. Measured
   * 2026-10-19 on the private Action pilot: 33 of 37 open pool sessions,
   * every one a horse, none rebought, the oldest stuck since 21:21Z.
   *
   * A person at the same anchor has the top-up and Stop Playing buttons. A
   * horse has no browser, so the engine is its input device (10.5, the one
   * legitimate horse branch) and it makes the SAME decision the ordinary
   * table makes for it: inside the temperament's stop-loss, a treasury rebuy;
   * otherwise, or when the treasury cannot pay, the one busted-seat door out,
   * whose departure exits the pool session (the anchor-seat trigger).
   *
   * ServerTableEngineDealing overrides this with that shared recovery, so it
   * runs from both halt gates (the dealing loop's and the start-up wait
   * loop's): they are one engine object. The base holds no horse recovery.
   */
  protected async recoverBustedHorsesWhileHalted(): Promise<void> {
    /* ServerTableEngineDealing owns horse bust recovery; see its override. */
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  THE ENGINE'S HEARTBEAT IS A HORSE'S RETURNING SOCKET (2026-10-24)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * A pool session is stamped `disconnected_at` on a presence transition, and
   * the reaper exits it once the stamp is older than the Cluster's
   * `disconnect_timeout_ms`. Until now only a Lightning ROOM socket ever
   * reported `reconnected` (LightningRegistry.connect), so a horse - whose
   * input device is this engine's heartbeat, never a room socket (10.5 item
   * 2) - could be stamped and never un-stamped. Measured 2026-10-24 on "FLH
   * 0.25/0.50 Lightning Games": one batch stamped seven horses at 15:49:46 UTC
   * right after an engine restart, a room socket cleared three within 40 s,
   * and the reaper exited the other four at 15:52:50 'disconnect_expired'
   * while this engine was heartbeating every one of them.
   *
   * So the engine says what a person's returning socket says, through the
   * same door: a horse seated here whose heartbeat is live (the presence FSM
   * reads CONNECTED) and whose open pool session carries a stamp is reported
   * `reconnected` to the presence reporter, which calls
   * fn_lightning_presence_report exactly as a room's first socket does. Never
   * for a seat the horse account's own client controls (that client's room is
   * the witness), and never for a person: a person is cleared only by their
   * own socket.
   *
   * ServerTableEngineDealing overrides this; the base holds nothing.
   */
  protected async reportHorsesTheEngineHeartbeatKeepsHere(): Promise<void> {
    /* ServerTableEngineDealing owns it; see its override. */
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  A PLAYER WHOSE POOL SESSION ENDED LEAVES THEIR ANCHOR SEAT (2026-10-24)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * A pool session can end while its player keeps the anchor seat: the
   * disconnect reaper (`fn_lightning_reap_expired_disconnects`) closes the
   * session and never stands the seat up. Measured 2026-10-24 on "FLH
   * 0.25/0.50 Lightning Games": two horses' sessions closed
   * 'disconnect_expired' at 15:52:50 UTC while both kept funded anchor seats
   * (38.74 and 51.77); eight hours later neither had been re-entered or cashed
   * out, the chips sat idle, the chairs were held and each seat counted
   * against its player's four-game limit. Nothing in the live path could ever
   * move them: the seat-follows-pool trigger only re-enters on a seat change,
   * the rotator's departure pass skips a three-seat anchor, and this parked
   * pass (the only loop an anchor runs) had nothing to say about them.
   *
   * A PERSON IN THE SAME PLACE IS IN THE SAME PLACE (10.5, Dan 2026-10-24).
   * The anchor does not deal while its Cluster is Lightning, so a person whose
   * session ended and who never comes back kept the seat and the chips for as
   * long as the Cluster stayed Lightning. The rule is one rule for every
   * player: once the same occupancy reads ended on two looks at least 30 s
   * apart, the player leaves through the ordinary Leave door (`leaveTable`:
   * the stay clock, the voluntary cash-out into the club wallet with its
   * receipt, the seat_left event and the Cluster wake). A returning person
   * reads `fn_lightning_my_session`, finds no open session and is offered
   * Join Lightning again, with their chips in their club wallet.
   *
   * ServerTableEngineDealing overrides this; the base holds nothing.
   */
  protected async standUpPlayersWhosePoolSessionEnded(): Promise<void> {
    /* ServerTableEngineDealing owns it; see its override. */
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  A SAT-OUT LIGHTNING PLAYER IS ON THE CASH SIT-OUT CLOCK (2026-10-26)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * A cash seat sat out past the limit (DisconnectEngine.SITOUT_MAX_MS, five
   * minutes, or two button passes) is stood up by `evictExpiredSitOuts`: the
   * ordinary system cash-out into the club wallet, with seat_left
   * 'sit_out_timeout'. A Lightning player sits out at their ANCHOR seat (the
   * sit-out door routes there), but the anchor is parked by the dealing halt
   * for as long as the Cluster is Lightning, and this parked pass was the only
   * loop it ran - so the sweep never came. Measured in production: one player
   * sat SITTING_OUT for 7 h 45 min, holding the seat and the chips, never
   * dealt.
   *
   * So the parked anchor of a Cluster that IS Lightning runs the same clock
   * and the same eviction: the five-minute half (no button passes at a parked
   * table, as at any quiet cash table), the same thaw (the frozen interval is
   * credited by fn_thaw_platform on `sit_out_at` and by the presence-clock
   * thaw in memory), the same isMaintenanceFrozen() gates and the same
   * cash-out. The seat's departure exits the pool session (the anchor-seat
   * trigger) and the room is closed with "Your Lightning Session Has Ended".
   * Only the sit-out clock: the away and abandoned-seat rules read this
   * table's sockets, and a Lightning player plays in their room, not here.
   *
   * NEVER DURING A CONVERSION. The halt law (AHaltedTableFinishesItsHand...)
   * keeps a halted table from cashing anyone out while a conversion re-asks
   * its population. This runs only while the Cluster's row says 'lightning'
   * (read when somebody's clock has actually run out), never on the way in.
   * Every player alike, horse or human (CLAUDE.md 10.5).
   *
   * ServerTableEngineDealing overrides this; the base holds nothing.
   */
  protected async standUpExpiredLightningSitOuts(): Promise<void> {
    /* ServerTableEngineDealing owns it; see its override. */
  }

  /**
   * Leaves the database deferred with LIGHTNING_HAND_IN_PROGRESS, by user,
   * holding the occupancy that asked (verifier P3, 2026-09-26). THESE are
   * retried every pass; a leave the stay clock is holding is not - it has its
   * own release (`releaseLeavesHeldByClock`), and sweeping it every pass would
   * only ask the database a question whose answer is already known.
   */
  protected lightningDeferredLeaves = new Map<string, string>();
  /**
   * Whether this halt (or, outside a halt, this engine) has already swept the
   * `leave_pending` seats once. The one probe is what finds a Lightning
   * deferral after a restart, when the map above is empty; after it, only
   * deferred seats earn a retry.
   */
  protected queuedLeaveProbeDone = false;

  protected noteLightningDeferredLeave(userId: string, occupancyId: string): void {
    // Tolerates an engine built with `Object.create(ServerTableEngine.prototype)`,
    // the harness several tests use, where no field initialiser has run.
    if (!(this.lightningDeferredLeaves instanceof Map)) this.lightningDeferredLeaves = new Map();
    this.lightningDeferredLeaves.set(userId, occupancyId);
  }

  /**
   * Should a pass sweep `leave_pending` seats? Yes while a seated occupancy
   * has a Lightning-deferred leave; otherwise once (per halt, and once per
   * engine outside one) if the roster shows any `leave_pending` seat at all.
   * Deferrals for occupancies no longer seated are forgotten here.
   */
  protected shouldSweepQueuedLeaves(): boolean {
    if (!(this.lightningDeferredLeaves instanceof Map)) this.lightningDeferredLeaves = new Map();
    for (const [userId, occupancyId] of [...this.lightningDeferredLeaves]) {
      const seat = this.seatedPlayers.find((p) => p.user_id === userId);
      if (!seat || seat.occupancy_id !== occupancyId) this.lightningDeferredLeaves?.delete(userId);
    }
    if (this.lightningDeferredLeaves.size > 0) return true;
    return !this.queuedLeaveProbeDone && this.seatedPlayers.some((p) => p.leave_pending === true);
  }

  /**
   * Everything the engine holds for a player who has left, forgotten in one
   * place - the disconnect FSM, the time bank, the straddle, the pre-action,
   * the stay-clock hold and the continuity mirror - and the seat dropped from
   * the roster. Keyed by occupancy, so a player who has already rejoined in a
   * new seat keeps the new seat's state.
   */
  /**
   * A SEAT STAYS UNTIL ITS POT HAS BEEN PUSHED (2026-11-15). Occupancies whose
   * departure was held back for the end-of-hand presentation (see
   * ServerTableEngineSeating.completionPresentation), keyed by occupancy id.
   * While an occupancy is here no seat move may carry it to another table:
   * its player asked to leave, and the next-hand sweep is about to cash it
   * out. When that cash-out lands, releaseDepartedSeats announces it.
   */
  protected heldDepartures: Map<string, { userId: string; seatNumber: number }> = new Map();

  protected releaseDepartedSeats(departed: Array<{ userId: string; occupancyId: string }>): void {
    let announced = false;
    for (const { userId: leftUserId, occupancyId } of departed) {
      const held = this.heldDepartures?.get(occupancyId);
      if (held && held.userId === leftUserId) {
        this.heldDepartures.delete(occupancyId);
        this.hub?.emitEvent(this.tableId, {
          type: 'seat_left',
          table_id: this.tableId,
          seat: held.seatNumber,
          user_id: leftUserId,
          mid_hand: false,
          timestamp: Date.now(),
        });
        announced = true;
      }
    }
    if (announced) this.wakeClusterGame('seat_left');
    for (const { userId: leftUserId, occupancyId } of departed) {
      const current = this.seatedPlayers.find((sp) => sp.user_id === leftUserId);
      if (current && current.occupancy_id !== occupancyId) continue;
      this.disconnectEngine.unregisterPlayer(this.tableId, leftUserId);
      this.forgetTimeBank(leftUserId);
      this.straddleEngine.removePlayer(this.tableId, leftUserId);
      this.preActionEngine.removePlayer(this.tableId, leftUserId);
      this.leaveHeldByClock.delete(leftUserId);
      this.chipContinuity.forget(leftUserId);
      this.lightningDeferredLeaves?.delete(leftUserId);
    }
    if (departed.length > 0) {
      this.seatedPlayers = this.seatedPlayers.filter(
        (sp) =>
          !departed.some(
            (left) => left.userId === sp.user_id && left.occupancyId === sp.occupancy_id
          )
      );
    }
  }

  /**
   * A LEAVE THE DATABASE SAID "NOT NOW" TO IS RETRIED ON THE NEXT PASS
   * (Lightning 2.0 Phase 5 remediation, 2026-09-25).
   *
   * A player in a live Lightning hand cannot have their seat's stack or
   * `left_at` changed: the database refuses with LIGHTNING_HAND_IN_PROGRESS.
   * `leaveTable` answers that by writing the durable `leave_pending` request
   * and telling the client the leave is queued, so the request survives this
   * process. This is what completes it.
   *
   * The dealing loop's `prepareNextHand` sweep already covers a DEALING table.
   * A table below the minimum to deal lives in `start()`'s wait loop, which
   * had no sweep at all (every leave there used to be immediate), so a queued
   * leave on a quiet table would have waited for a hand that might never come.
   *
   * Asked only when `shouldSweepQueuedLeaves()` says so: every pass while a
   * seated occupancy has a Lightning-deferred leave, and otherwise once per
   * engine when the roster shows a `leave_pending` seat (the probe that finds
   * a deferral after a restart). A leave the stay clock holds is released by
   * `releaseLeavesHeldByClock`, not by retrying here, and a quiet table with
   * nobody leaving makes no extra request. `processLeavePending` keeps a
   * refused seat pending (stay clock or Lightning hand) and reports only the
   * seats that actually left, each through its own one-transaction cash-out,
   * so a retry can neither drop the leave nor pay it twice.
   */
  protected async sweepQueuedLeaves(): Promise<void> {
    if (this.isTournamentTable() || !this.shouldSweepQueuedLeaves()) return;
    // CLAUDE.md 13 rule 5: a sweep that moves money checks the freeze first.
    if (isMaintenanceFrozen()) return;
    const releaseSeatBoundary = await this.acquireSeatBoundary();
    try {
      if (!this.lifecycleCanMutate()) return;
      this.queuedLeaveProbeDone = true;
      const departed = await processLeavePending(
        this.tableId,
        this.tableInfo?.club_id || '',
        (lockedUserId, stayRemainingMs, occupancyId) => {
          // Now the stay clock's to release, not this sweep's.
          this.lightningDeferredLeaves?.delete(lockedUserId);
          this.onLeaveRefusedAtSettlement(lockedUserId, stayRemainingMs, occupancyId);
        },
        undefined,
        undefined,
        (userId, occupancyId) => this.noteLightningDeferredLeave(userId, occupancyId)
      );
      if (!this.lifecycleCanMutate()) return;
      this.releaseDepartedSeats(departed);
      if (departed.length > 0) {
        this.wakeClusterGame('seat_left');
        this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      }
    } finally {
      releaseSeatBoundary();
    }
  }

  /**
   * A WAITING TABLE STILL ASKS WHO IS THERE (launch audit 2026-10-05).
   *
   * Presence was judged only by the heartbeat tick, and the tick is armed
   * after the start-up wait loop breaks, which a cash table below its deal
   * minimum never does. Every engine starts in that loop, including after
   * each hourly restart, where presence comes back from the park snapshot as
   * CONNECTED and was never asked again. Production 2026-10-04, table
   * 58b2c844: a human whose last action was 19:53 held the seat and the stack
   * for about 1h45m with nobody behind it, then was dealt in and blinded
   * when others arrived. The five-minute rule ran within seven minutes once
   * the dealing loop started.
   *
   * This is the presence half of the tick, run from the wait loop's own
   * pass: every seated player is known to the presence FSM (a fresh entry
   * starts connected with a full timeout ahead of it), horses get the same
   * synthetic beat the tick gives them BEFORE staleness is judged, and the
   * stay clocks are told. `evictExpiredSitOuts` right after it then finds an
   * absent seat by the same rule the dealing loop uses. The table watchdog
   * stays out: a short table is idle by design.
   *
   * Cash only, like the eviction it feeds. Called after adoptMovedPresence
   * and the sit-out restore, which must see the FSM before anything
   * registers into it.
   */
  protected async judgePresenceWhileWaiting(): Promise<void> {
    if (this.isTournamentTable() || this.heartbeatActive) return;
    if (isMaintenanceFrozen()) return;
    try {
      for (const p of this.seatedPlayers ?? []) {
        this.disconnectEngine.registerPlayer(this.tableId, p.user_id);
        if (p.is_horse) this.disconnectEngine.heartbeat(this.tableId, p.user_id);
      }
      this.disconnectEngine.checkStaleHeartbeats(this.tableId);
      await this.chipContinuity.sweepPresence(this.seatedPlayers ?? [], (uid) =>
        this.isContinuityActive(uid)
      );
      this.restoreBlindOffFromSessions();
      await this.releaseLeavesHeldByClock();
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.wait_loop_presence_threw');
    }
  }

  protected isContinuityActive(userId: string): boolean {
    // A leave the clock is holding serves the clock: the player asked to go,
    // and the sit-out that keeps them out of the deal is the engine's, not
    // their choice.
    if (this.leaveHeldByClock.has(userId)) return true;
    if (this.pendingSitOut.has(userId)) return false;
    if (this.disconnectEngine.isSittingOut(this.tableId, userId)) return false;
    if (!this.disconnectEngine.isConnected(this.tableId, userId)) return false;
    if (this.disconnectEngine.isAway(this.tableId, userId)) return false;
    return true;
  }

  protected scheduleHeartbeatCheck(): void {
    deadlineScheduler.schedule({
      tableId: this.tableId,
      eventId: ServerTableEngineBase.HEARTBEAT_EVENT_ID,
      deadlineMs: Date.now() + ServerTableEngineBase.HEARTBEAT_INTERVAL_MS,
      callback: () => {
        if (!this.running || !this.heartbeatActive) return;
        // 2026-08-15: this callback is the ONLY thing that re-arms the
        // heartbeat, and the heartbeat is what drives horse liveness, stale
        // disconnect detection AND the table watchdog. Previously only
        // runTableWatchdog() was wrapped, so a throw from the horse heartbeat
        // loop or checkStaleHeartbeats permanently killed all three for that
        // table — including the freeze recovery. Everything is inside the try,
        // and the re-arm is in a finally so it survives any of them throwing.
        try {
          // Keep horses alive — server-driven seats have no real client to
          // heartbeat, so the engine synthesises one for each.
          for (const p of this.seatedPlayers ?? []) {
            if (p.is_horse) {
              this.disconnectEngine.heartbeat(this.tableId, p.user_id);
            }
          }
          this.disconnectEngine.checkStaleHeartbeats(this.tableId);
          this.runTableWatchdog();
          // Phase 6: refresh cached tournament facts from a lifecycle-owned
          // tick, never while a horse's action clock is being constructed.
          if (this.tableInfo?.tournament_id) {
            refreshTournamentBrainContext(String(this.tableInfo.tournament_id));
          }
          // CHIP CONTINUITY: presence just got re-evaluated above (stale
          // heartbeats -> disconnected), so this is the moment to tell the
          // database which stay clocks pause and which resume. Only
          // transitions cross the wire; a quiet table costs nothing.
          void this.chipContinuity
            .sweepPresence(this.seatedPlayers ?? [], (uid) => this.isContinuityActive(uid))
            .then(() => {
              this.restoreBlindOffFromSessions();
              return this.releaseLeavesHeldByClock();
            })
            .catch((err) =>
              reportError(err, 'ServerTableEngine.' + this.tableId + '.continuity_sweep_threw')
            );
        } catch (err) {
          reportError(err, 'ServerTableEngine.' + this.tableId + '.heartbeat_tick_threw');
        } finally {
          // cancel() in stop() will purge any entry queued here if a stop
          // happens between scheduling and tick.
          if (this.running && this.heartbeatActive) {
            this.scheduleHeartbeatCheck();
          }
        }
      },
    });
  }

  /**
   * True only after an externally-computed runout payout may have touched the
   * HandController and before that controller has emitted HAND_COMPLETE.
   *
   * The no-seat watchdog normally calls continueRunout as a recovery. That is
   * safe while a runout is only parked, but it would distribute the pot again
   * after Run It Twice has already credited its winners. The runout layer owns
   * this fence; base and turn layers read it so neither live-clock shielding
   * nor the watchdog can bypass the runout error boundary.
   */
  protected runoutPayoutMutationUnsafe = false;

  /**
   * Hard absolute upper bound (ms) for any single server-owned mid-hand
   * decision clock. A corrupted far-future deadline beyond this bound is
   * rejected so it can never mask a genuine stall.
   */
  protected static readonly MAX_LIVE_DECISION_DEADLINE_MS = 150_000;

  /**
   * Called from every path that PROVES the table is alive. Cheap by design —
   * it is on the hot path of every action.
   */
  protected markProgress(): void {
    this.lastProgressAtMs = Date.now();
    this.watchdogTrips = 0;
    this.pendingRecoveryEventClass = null;
  }

  /**
   * Advance `lastProgressAtMs` when a live hand legitimately steps into a new,
   * bounded, server-owned clock phase (primary -> time bank, time bank ->
   * disconnect protection, RIT -> insurance offer, manual pineapple extension)
   * WITHOUT zeroing `watchdogTrips`, so watchdog escalation can never be disarmed.
   */
  protected noteActiveClockProgress(): void {
    this.lastProgressAtMs = Date.now();
  }

  /** Ms since this table last did anything observable. */
  msSinceProgress(): number {
    return Date.now() - this.lastProgressAtMs;
  }

  /**
   * Authoritative, fail-closed lookup of the active bounded server-owned
   * decision deadline for the live hand (or null when no valid future deadline
   * is armed).
   *
   * Single source of truth shared by `runTableWatchdog()` AND every liveness /
   * Prometheus / `ca-stall-watch` reader (`GameServer.ts`). Covers all six
   * server-owned mid-hand decision clocks:
   *   1. Primary turn clock (`preciseTimer` key `userId`)
   *   2. Active time bank (`preciseTimer` key `timebank:${userId}`)
   *   3. Reconnect/disconnect protection (`disconnectEngine.armedAutoActionDeadlineMs`)
   *   4. Crazy Pineapple simultaneous discard sweep (`pineappleDiscardTimer` + per-seat deadlines)
   *   5. Run It Twice offer (`runItTwiceEngine.activeOfferDeadlineMs`)
   *   6. All-In Insurance / EV Cashout offer (`insuranceEngine.activeOfferDeadlineMs`)
   *
   * Fail-closed: returns null the exact millisecond any deadline passes
   * (`deadlineMs <= now`), when a deadline exceeds its tight per-clock ceiling,
   * when `runoutPayoutMutationUnsafe` is set, or when the current seat is
   * missing/folded/all-in.
   */
  public activeDecisionDeadlineMs(now: number = Date.now()): number | null {
    if (!this.running || !this.handController) return null;
    if (this.runoutPayoutMutationUnsafe) return null;

    const state = this.handController.getState();
    const isBoundedFuture = (deadlineMs: number, maxAheadMs: number): boolean =>
      Number.isFinite(deadlineMs) &&
      deadlineMs > now &&
      deadlineMs <= now + Math.min(ServerTableEngineBase.MAX_LIVE_DECISION_DEADLINE_MS, maxAheadMs);

    const configuredActionMs = Math.min(120, Math.max(15, this.actionClockSeconds())) * 1000;
    const vipReconnectMaxMs = RECONNECT_BASE_SECONDS * RECONNECT_VIP_MULTIPLIER * 1000;

    if (state.currentPlayerSeat >= 0) {
      const actor = state.players.find((p) => p.seat === state.currentPlayerSeat);
      if (!actor || actor.is_folded || actor.is_all_in) return null;

      const bank =
        typeof this.timeBankEngine?.getPlayerBank === 'function'
          ? this.timeBankEngine.getPlayerBank(this.tableId, actor.user_id)
          : undefined;
      const bankUseMs = Math.min(60, Math.max(20, Number(bank?.currentUseSeconds) || 20)) * 1000;

      const primaryDeadline =
        typeof this.preciseTimer?.getDeadline === 'function'
          ? this.preciseTimer.getDeadline(this.tableId, actor.user_id)
          : 0;
      const primaryCeilingMs = Math.max(configuredActionMs, vipReconnectMaxMs, bankUseMs) + 10_000;
      if (isBoundedFuture(primaryDeadline, primaryCeilingMs)) return primaryDeadline;

      const timeBankDeadline =
        typeof this.preciseTimer?.getDeadline === 'function'
          ? this.preciseTimer.getDeadline(this.tableId, `timebank:${actor.user_id}`)
          : 0;
      const timeBankCeilingMs = Math.max(60_000, bankUseMs + 10_000);
      if (isBoundedFuture(timeBankDeadline, timeBankCeilingMs)) return timeBankDeadline;

      const disconnectDeadline =
        typeof this.disconnectEngine?.armedAutoActionDeadlineMs === 'function'
          ? this.disconnectEngine.armedAutoActionDeadlineMs(this.tableId, actor.user_id)
          : 0;
      const disconnectCeilingMs = vipReconnectMaxMs + 10_000;
      if (isBoundedFuture(disconnectDeadline, disconnectCeilingMs)) return disconnectDeadline;

      return null;
    }

    if (
      state.stage === 'pineapple_discard' &&
      this.pineappleDiscardTimer !== null &&
      this.pineappleDiscardDeadlines.size > 0
    ) {
      const discardCeilingMs = configuredActionMs + 30_000;
      let latest = 0;
      for (const [seat, deadline] of this.pineappleDiscardDeadlines) {
        const owes =
          typeof this.handController.owesPineappleDiscard === 'function'
            ? this.handController.owesPineappleDiscard(seat)
            : true;
        if (!owes) continue;
        if (isBoundedFuture(deadline, discardCeilingMs) && deadline > latest) {
          latest = deadline;
        }
      }
      if (latest > 0) return latest;
    }

    if (
      typeof this.runItTwiceEngine?.activeOfferDeadlineMs === 'function' &&
      typeof this.runItTwiceEngine?.offerTimeoutSeconds === 'function'
    ) {
      const ritDeadline = this.runItTwiceEngine.activeOfferDeadlineMs(this.tableId);
      const ritCeilingMs =
        Math.min(60, Math.max(10, this.runItTwiceEngine.offerTimeoutSeconds(this.tableId))) * 1000 +
        10_000;
      if (isBoundedFuture(ritDeadline, ritCeilingMs)) return ritDeadline;
    }

    if (
      typeof this.insuranceEngine?.activeOfferDeadlineMs === 'function' &&
      typeof this.insuranceEngine?.offerTimeoutSeconds === 'function'
    ) {
      const insuranceDeadline = this.insuranceEngine.activeOfferDeadlineMs(this.tableId);
      const insuranceCeilingMs =
        Math.min(60, Math.max(25, this.insuranceEngine.offerTimeoutSeconds(this.tableId))) * 1000 +
        10_000;
      if (isBoundedFuture(insuranceDeadline, insuranceCeilingMs)) return insuranceDeadline;
    }

    return null;
  }

  /** True when the live hand holds a bounded, future server-owned decision clock. */
  public hasLiveDecisionClock(now: number = Date.now()): boolean {
    return this.activeDecisionDeadlineMs(now) !== null;
  }

  /**
   * Did this engine stop without tearing itself down? Cancel what it left, and
   * say what that was.
   *
   * Every path that clears `running` today — stop(), killForRestart() — does
   * full teardown at source, so this is expected to return null forever. But
   * GameServer's reaper deletes a not-running engine on TRUST that this is so,
   * and the cost of that trust being wrong once is a heartbeat entry and armed
   * turn deadlines belonging to a table nothing owns any more: the table stops
   * being watched, and every stall on it becomes permanent.
   *
   * The ownership guard is what makes the cleanup safe. If a replacement engine
   * has already claimed this tableId then the scheduler entries are ITS entries
   * and cancelling them would cause the exact freeze this is guarding against —
   * so a superseded instance reports and cancels nothing.
   */
  public reconcileTeardown(): string | null {
    if (this.running) return null;
    if (!ServerTableEngineBase.isCurrentEngineFor(this.tableId, this)) return null;
    // persistPending is the scheduler's read-only view of one table's entries
    // (it serializes them, it does not remove them). listTable lives on the
    // inner heap and is not public.
    const stranded = deadlineScheduler.persistPending(this.tableId);
    if (stranded.length === 0) return null;
    const ids = stranded
      .map((d) => d.eventId)
      .sort()
      .join(', ');
    deadlineScheduler.cancelAll(this.tableId);
    return ids;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // DEALING-LOOP PHASE — Dan 2026-08-22: "find every reason games freeze"
  //
  // On 2026-08-22 the live fleet logged 1,603 `dealing_loop_dead` kills in six
  // hours. EVERY running cash table was killed 22-30 times, each one after an
  // average of THREE hands, and hand_history showed the shape exactly: normal
  // 8-45s hand spacing, then a gap of 107s, 107s, 114s, 87s — the two 90s
  // watchdog trips plus the rebuild, over and over, on fully funded tables
  // that nothing was actually wrong with.
  //
  // The kills carried no cause. `dealing_loop_dead` is inferred from the
  // OUTSIDE: no handController, two dealable seats, no progress for 90s. That
  // is the symptom of every possible stall in the between-hands path and it
  // names none of them, so six hours of fleet-wide breakage produced 1,603
  // identical rows and not one clue.
  //
  // The loop now says where it is. Every step stamps a phase, so a stall is
  // reported as the thing it is (`load_seats+96s`) rather than as an
  // anonymous death, and `msSinceLoopPhase()` gives the watchdog a way to ask
  // "is this loop WEDGED" instead of only "has a hand started lately" — a
  // question a table waiting on a slow database answers wrongly.
  // ═════════════════════════════════════════════════════════════════════════

  /** Where dealingLoop is right now. See the block above. */
  protected loopPhase: string = 'not_started';
  /** When the loop entered `loopPhase`. */
  protected loopPhaseSinceMs: number = Date.now();

  /**
   * Stamp the loop's current step. Re-stamping the SAME phase still refreshes
   * the clock: a loop cycling load_seats -> deal -> load_seats is alive, and
   * the second visit is new evidence of that, not a continuation of the first.
   */
  protected setLoopPhase(phase: string): void {
    this.loopPhase = phase;
    this.loopPhaseSinceMs = Date.now();
  }

  /** Ms the dealing loop has been sitting in its current step. */
  msSinceLoopPhase(): number {
    return Date.now() - this.loopPhaseSinceMs;
  }

  /**
   * Did the database blink, as opposed to the code being wrong?
   *
   * This list already existed, inline, inside dealingLoop's catch — and
   * `start()` had no equivalent, so THE SAME transient error was survivable in
   * one and fatal in the other. On 2026-08-22, after the dealing-loop kills
   * were fixed, `start_failed` became the fleet's dominant fault: 117 in
   * fifteen minutes, in bursts (86 across 43 tables in a single minute). Two
   * places that must agree cannot agree while only one of them has the list.
   */
  protected static isTransientDbError(err: unknown): boolean {
    if (isPreExecutionDbUnavailable(err)) return true;
    const msg =
      err instanceof Error
        ? err.message
        : (err as { message?: string })?.message ||
          (typeof err === 'object' && err !== null ? JSON.stringify(err) : String(err));
    return (
      msg.includes('Project not specified') ||
      msg.includes('ECONNRESET') ||
      msg.includes('ETIMEDOUT') ||
      msg.includes('Failed to fetch') ||
      msg.includes('fetch failed') ||
      msg.includes('ENOTFOUND') ||
      msg.includes('socket hang up') ||
      msg.includes('supabase_timeout') ||
      msg.includes('This operation was aborted') ||
      msg.includes('The operation was aborted') ||
      msg.includes('deal_step_timeout') ||
      /* A SERIALIZATION FAILURE IS THE DATABASE BLINKING, BY DEFINITION
         (2026-09-12).
         Every entry above is a TRANSPORT failure. The one error Postgres
         itself defines as "this conflicted, run it again" was missing, so the
         question in this method's own title was answered "the code is wrong"
         for the textbook case of the database blinking.
         `smarter_private.f06_try_lane` raises exactly this when it cannot take
         the shared `ca:tournament-terminal-settlement:v1` lock, and it spells
         the remedy into the message:
             RAISE EXCEPTION 'F06_RETRY_CANONICAL_LANE' USING ERRCODE='40001'
         Nothing has been written when it fires - the lock is taken before the
         work - and the caller sees `atomic_hand_rolled_back`, so a retry
         re-runs a transaction that committed nothing.
         Measured on production 2026-09-12: 412 hands in two hours whose
         history was never written, 820 alerts in all, because the engine
         treated an explicit request to retry as a terminal refusal. */
      msg.includes('F06_RETRY_CANONICAL_LANE') ||
      /^40001$/.test(String((err as { code?: unknown })?.code ?? '')) ||
      msg.includes('could not serialize access') ||
      msg.includes('deadlock detected') ||
      /* A LOCK TIMEOUT IS A ROLLBACK, NOT A DECISION (2026-10-01).
         55P03 aborts the statement before it commits anything, exactly as
         a deadlock does: Postgres gave up waiting for a lock, it did not
         refuse the work. The list above carried the deadlock and left out
         its twin, so a post-hand step whose budget exists for "the
         database blinked" (leave_pending, 2 retries) threw on the first
         lock timeout as if the database had meant it - 8 of the 14
         leave_pending_failed criticals on the board between 09-28 and
         09-30 were this, every one a read that had written nothing. */
      /^55P03$/.test(String((err as { code?: unknown })?.code ?? '')) ||
      msg.includes('canceling statement due to lock timeout') ||
      /* A STATEMENT TIMEOUT IS A ROLLBACK TOO (2026-10-17).
         57014 is Postgres cancelling the statement: the PostgREST request is
         one transaction and it rolls back whole, so nothing was written - the
         same footing as 55P03 above. It was the one cancellation the list
         left out, and on 2026-10-17 12:57:31-58Z it cost 74 engine kills on
         42 tables in 27 seconds: the crash-recovery read of
         hand_state_snapshots (0.1 ms on its unique index) was held past the
         8 s service_role timeout 57 times, start() took the cancellation for
         a code defect, and every table that hit it was killed and rebuilt
         instead of reading again. transientStackReadError
         (committedSeatStackRead.ts) has carried 57014 since it was written;
         this is the engine-wide definition catching up with it. */
      /^57014$/.test(String((err as { code?: unknown })?.code ?? '')) ||
      msg.includes('canceling statement due to statement timeout')
    );
  }

  /**
   * Is the database UNABLE to answer yet, rather than one request blinking?
   *
   * A transport blip clears in a second, so five quick attempts are plenty.
   * These do not: the API has no connection or schema cache, or Postgres is
   * cancelling statements on its timeout because the database is saturated
   * or a lock is held. Every table on the platform sees the same condition at
   * the same moment, so giving up after eight seconds hands every one of them
   * to its owner for a rebuild in the same second - which is how a slow
   * minute becomes a kill storm. They ride it out in place instead.
   */
  protected static isStartReadOutage(err: unknown): boolean {
    if (isPreExecutionDbUnavailable(err)) return true;
    const value = err as { code?: unknown; message?: unknown } | null;
    if (String(value?.code ?? '') === '57014') return true;
    return /canceling statement due to statement timeout/.test(
      String(err instanceof Error ? err.message : (value?.message ?? ''))
    );
  }

  /**
   * ONE BOOT READ, RETRIED WHERE IT STANDS (2026-10-17).
   *
   * start() makes six reads before a table can wait for players: the table
   * row, the last hand number, the button, the pending kill, the crash
   * snapshot and the parked time banks. Only the first was retried. Three of
   * the rest THROW on a failed read (the hand number, the crash snapshot and
   * the time banks - each refuses to guess, correctly), and all of them ran
   * under the phase name `start_load_table`. So a database blink on any of
   * them killed the engine, the owner rebuilt it, and the rebuilt engine
   * re-ran every read from the top into the same slow database.
   *
   * Measured on production, 2026-10-17 12:57:31-58Z: 74 kills on 42 tables
   * in 27 seconds, every one `start_failed:start_load_table`, while the row
   * read had succeeded - the read that failed was the crash snapshot, 57
   * times, on the statement timeout.
   *
   * Every caller here is a READ: nothing has been written, no timer armed, so
   * running it again is a clean re-attempt. Ordinary transient errors get
   * START_LOAD_ATTEMPTS quick tries; an outage (isStartReadOutage) keeps
   * trying until START_READ_OUTAGE_BUDGET_MS. Each read stamps its own loop
   * phase, so a kill that still happens names the read that caused it.
   *
   * Returns undefined only when this generation stopped owning the table
   * mid-retry; the caller's `lifecycleCanMutate()` check right after the call
   * is what turns that into a quiet return rather than a recorded kill.
   */
  protected async retryStartRead<T>(phase: string, read: () => Promise<T>): Promise<T> {
    this.setLoopPhase(phase);
    const deadline = Date.now() + ServerTableEngineBase.START_READ_OUTAGE_BUDGET_MS;
    for (let attempt = 1; ; attempt++) {
      if (!this.lifecycleCanMutate()) return undefined as T;
      try {
        return await read();
      } catch (err) {
        if (
          !ServerTableEngineBase.isTransientDbError(err) ||
          Date.now() >= deadline ||
          (attempt >= ServerTableEngineBase.START_LOAD_ATTEMPTS &&
            !ServerTableEngineBase.isStartReadOutage(err))
        ) {
          throw err;
        }
        if (!this.lifecycleCanMutate()) return undefined as T;
        const left = Math.max(0, deadline - Date.now());
        const backoff = Math.min(500 * 2 ** Math.min(attempt - 1, 4), 8_000, left);
        console.warn(
          `[ServerTableEngine:${this.tableId}] ${phase} blipped on start (attempt ${attempt}, ${left}ms budget left) - retrying in ${backoff}ms`
        );
        await this.sleep(backoff);
      }
    }
  }

  /**
   * Did the database roll the WHOLE hand back and ask to be run again?
   *
   * `fn_ca_commit_hand_settlement` answers a refusal with a reason, and two of
   * those reasons mean "this transaction wrote nothing":
   * `atomic_hand_rolled_back` (the accepted-hand core's own
   * `EXCEPTION WHEN OTHERS`) and `rolled_back` (the stack core's). They reach
   * the engine as `atomic hand commit refused (<reason>): <sqlerrm>`, and
   * `insertHandHistoryRow` throws them without a retry because every string
   * containing "atomic hand commit refused" is treated as deterministic.
   *
   * Most of them ARE deterministic and must stay terminal - a conservation
   * violation, a negative stack, a constraint, a missing column. What
   * separates the rest is the SQLERRM the reason carries, so this asks BOTH
   * questions: the database said it rolled back, AND the cause is the one
   * Postgres defines as "this conflicted, run it again". Only then is another
   * attempt a re-run of a transaction that committed nothing.
   *
   * Measured on production 2026-09-12, 10:00-11:35 UTC: 1,021 of 1,023
   * semantic refusals were exactly this pair - `atomic_hand_rolled_back` or
   * `rolled_back`, carrying `F06_RETRY_CANONICAL_LANE`. Not one carried a
   * rounding, denomination, pot-total or seat-set reason.
   */
  protected static isRolledBackSerializationRefusal(err: unknown): boolean {
    const msg =
      err instanceof Error
        ? err.message
        : (err as { message?: string })?.message ||
          (typeof err === 'object' && err !== null ? JSON.stringify(err) : String(err));
    return (
      /atomic hand commit refused \((?:atomic_hand_)?rolled_back\)/.test(msg) &&
      ServerTableEngineBase.isTransientDbError(err)
    );
  }

  /** `load_seats+96s` — for recovery-event details and /health. */
  describeLoopPhase(): string {
    return this.loopPhase + '+' + Math.round(this.msSinceLoopPhase() / 1000) + 's';
  }

  /**
   * What a reaper writes into `engine_recovery_events.detail` when it kills
   * this table (2026-10-15): the loop step it was sitting in and the phase of
   * any F06 permit it was holding, e.g. `next_hand_rest:permit=reserved`.
   * Seconds are left out on purpose (the turn watchdog's rule): a detail that
   * is unique per row cannot be grouped. Until this existed every zombie kill
   * recorded only `tournament_table_zombie`, so a stall could not name its
   * own line.
   */
  describeStallForRecovery(): string {
    return this.loopPhase + ':permit=' + this.f06PermitPhase();
  }

  /**
   * REGISTERED, AND NEVER STARTED ONCE (2026-09-18).
   *
   * `start()` stamps `start_load_table` as the first statement inside its try,
   * so `not_started` means the dealing loop has not run at all: either start()
   * was never called, or it was refused by one of the four guards above that
   * line (terminal, already running, no current lease proof, process ownership
   * lost). The engine is in GameServer's map either way, it answers /health,
   * and it reports `dealable: 0` because it never loaded its seats.
   *
   * That last part is why this needed a name. Every stall filter in this
   * engine requires `dealable >= 2`, so a table whose engine never started
   * CANNOT be counted as stalled, however long it sits. It is not hidden by a
   * threshold; it is outside the question being asked.
   *
   * MEASURED IN PRODUCTION, 2026-09-18 17:08Z. 64 tables were sampled from the
   * 567 that the database showed with two or more seated, funded players in a
   * RUNNING tournament that had dealt nothing for over thirty minutes:
   *
   *   54 of 64 were not in the engine at all - no engine, no liveness row
   *   9 of the remaining 10 were `not_started`, aged 4,971s to 21,357s
   *     (1.4 to 5.9 hours), every one reporting `dealable: 0`
   *   1 was a genuine mid-hand freeze
   *
   * Platform-wide at that moment: 391 of 554 RUNNING tournaments had dealt no
   * hand in thirty minutes, 239 of them for over six hours, and /health
   * reported `status: ok`, `liveness: ok`, `stalled: 2`.
   *
   * This is read-only and decides nothing. It exists so the condition has a
   * number an operator and an alert rule can both read, because until now it
   * produced no signal of any kind.
   */
  hasNeverStarted(): boolean {
    return this.loopPhase === 'not_started';
  }

  /** Physical read continuations, separate from financial/canonical writers.
   * A deadline may reject its caller, but cannot release this ownership. */
  private readonly readContinuationTasks = new Set<Promise<void>>();
  protected runOwnedReadContinuation(work: () => Promise<void>): Promise<void> {
    let settle!: () => void;
    const physical = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.readContinuationTasks.add(physical);
    return (async () => {
      try {
        await work();
      } finally {
        this.readContinuationTasks.delete(physical);
        this.notifyParkedPauseReadyIfDrained();
        settle();
      }
    })();
  }

  /**
   * Await `work`, but never for longer than `budgetMs`.
   *
   * Every await in the between-hands path is a Supabase round trip, and the
   * sum of them was unbounded while the watchdog that judges them was not.
   * Database slowness is CORRELATED across tables, so one slow minute did not
   * stall one table — it stalled the whole fleet at once, got every engine
   * killed at once, and the rebuild storm that followed put the database
   * under more load than the slowness that started it. A self-feeding spiral
   * is how 1,603 kills happen in six hours.
   *
   * On timeout this REJECTS rather than returning a partial result: a hand
   * dealt from a half-loaded seat list is worse than a hand not dealt. The
   * message is in the dealing loop's existing transient list, so the loop
   * backs off and retries the step instead of counting it toward the 10-error
   * shutdown.
   */
  protected async withStepBudget<T>(phase: string, budgetMs: number, work: Promise<T>): Promise<T> {
    this.setLoopPhase(phase);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = this.tableTimeout(
            'deal_step_budget',
            () =>
              reject(
                new Error(
                  'deal_step_timeout: ' + phase + ' exceeded ' + Math.round(budgetMs / 1000) + 's'
                )
              ),
            budgetMs
          );
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Overridden in ServerTableEngineTurns, which is the first subclass with
   * access to the turn timer and the hand controller. No-op here so Base can
   * drive it from the heartbeat without a circular dependency.
   */
  protected runTableWatchdog(): void {}

  /**
   * Mark the engine dead and signal its exact map owner to tear it down and
   * install a fresh generation (crash recovery rehydrates from
   * hand_state_snapshots). The slower liveness scanners remain diagnostic
   * defense; they are no longer the primary recovery mechanism. Leaving
   * `running` true is what turned every transient stall into a permanent one.
   */
  protected killForRestart(
    reason: string,
    notifyOwner = true,
    recoveryEventClass?: EngineRecoveryEventClass,
    recoveryDetail = reason
  ): void {
    // Nested settlement catches and late watchdog callbacks describe the same
    // dead generation. Preserve its first cause and emit exactly one kill.
    if (this.terminal) return;
    const diagnosticReason: LifecycleDetail['reason'] =
      reason === 'cash_lease_proof_expired' ||
      reason === 'tournament_lease_proof_expired' ||
      reason === 'dealing_loop_threw'
        ? reason
        : reason.startsWith('start_failed:')
          ? 'start_failed'
          : 'other';
    this.recordLifecycleDiagnostic('engine_fenced', {
      reason: diagnosticReason,
      proofDeadlineMonotonicMs: this.engineLeaseProofDeadlineMonotonicMs,
    });
    reportError(
      new Error('Engine self-terminating for restart: ' + reason),
      'ServerTableEngine.' + this.tableId + '.watchdog_kill',
      { handCount: this.handsDealtThisSession, currentHandNumber: this.handCount }
    );
    this.recordRecoveryEvent(
      'watchdog_kill_rebuild',
      recoveryDetail,
      recoveryEventClass ?? this.pendingRecoveryEventClass ?? AUTOMATIC_RECOVERY_EVENT_CLASS
    );
    this.fenceTerminalEngine(reason, notifyOwner);
  }

  /*
   * ── ONE TABLE'S ERROR STAYS ON ITS TABLE (2026-11-27) ──────────────────────
   *
   * Every timer this engine arms and every promise it starts without awaiting
   * goes through the four helpers below (tests/one-tables-error-stays-on-its-
   * table.law.test.ts refuses a raw setTimeout/setInterval/setImmediate/
   * queueMicrotask or a bare `void promise` in the ServerTableEngine files).
   * A throw or rejection there used to reach index.ts as an uncaughtException
   * or unhandledRejection, and fatal() then restarted every table on the box.
   * Now it is contained to this generation: containTableFault fences it with
   * killForRestart, the owner rebuilds the one table, and the rebuilt engine's
   * crash recovery replays or refunds the in-flight hand from its snapshot,
   * exactly as for every other watchdog kill. Chips still move only at
   * settlement: stop() joins any settlement already in flight before the
   * owner releases the table, and the fence clears the controller so no new
   * hand event can dispatch from the dead generation.
   */

  /** This generation's fault sink (TableFaultBoundary). */
  private tableFaultSinkInstance: TableFaultSink | null = null;
  protected get tableFaultSink(): TableFaultSink {
    this.tableFaultSinkInstance ??= {
      tableId: this.tableId,
      containTableFault: (label: string, error: unknown) => this.containTableFault(label, error),
    };
    return this.tableFaultSinkInstance;
  }
  /** Unregisters this generation from the shared-scheduler sink registry. */
  private releaseTableFaultSink: (() => void) | null = null;

  /**
   * Contain an error that came out of this table's own work. Never throws for
   * an ordinary engine: a generation that is already terminal (killed or
   * stopped) only records it, because killForRestart preserves the first
   * cause and a stopped engine must not be rebuilt by a late callback.
   */
  protected containTableFault(label: string, error: unknown): void {
    reportError(error, 'ServerTableEngine.' + this.tableId + '.contained_fault', {
      label,
      terminal: this.terminal,
      currentHandNumber: this.handCount,
    });
    this.killForRestart('contained_fault:' + label);
  }

  /** setTimeout whose callback errors are contained to this table. */
  protected tableTimeout(
    label: string,
    work: () => unknown,
    ms: number
  ): ReturnType<typeof setTimeout> {
    return setTimeout(tableCallback(this.tableFaultSink, label, work), ms);
  }

  /** setInterval whose callback errors are contained to this table. */
  protected tableInterval(
    label: string,
    work: () => unknown,
    ms: number
  ): ReturnType<typeof setInterval> {
    return setInterval(tableCallback(this.tableFaultSink, label, work), ms);
  }

  /** setImmediate / queueMicrotask equivalents with the same containment. */
  protected tableImmediate(label: string, work: () => unknown): ReturnType<typeof setImmediate> {
    return setImmediate(tableCallback(this.tableFaultSink, label, work));
  }
  protected tableMicrotask(label: string, work: () => unknown): void {
    queueMicrotask(tableCallback(this.tableFaultSink, label, work));
  }

  /** A promise this table starts and nobody awaits: a rejection kills this table only. */
  protected detachTableWork(label: string, work: PromiseLike<unknown>): void {
    detachTableWork(this.tableFaultSink, label, work);
  }

  /** Local fence only. Process ownership remains retained until stop completes. */
  private fenceTerminalEngine(reason: string, notifyOwner: boolean): void {
    // A terminal kill is the end of the recovery chain. Non-terminal recovery
    // records deliberately leave drill provenance armed until real progress
    // proves the injected fault has ended.
    this.pendingRecoveryEventClass = null;
    this.firstTerminalObservation ??= leavePendingTerminalReason(reason);
    this.terminal = true;
    this.running = false;
    this.clearEngineLeaseExpiryTimer();
    this.clearUnclaimedTournamentMovePauses();
    this.releasePendingPauseWait();
    this.waitForPlayersWake?.();
    this.settleReady(false);
    this.heartbeatActive = false;
    this.clearHandSafetyTimer();
    this.clearLooseHandTimers();
    // CROSS-INSTANCE GUARD (2026-08-22): only the authoritative instance may
    // touch the shared scheduler — see stop() for the full rationale.
    if (ServerTableEngineBase.isCurrentEngineFor(this.tableId, this)) {
      deadlineScheduler.cancel(this.tableId, ServerTableEngineBase.HEARTBEAT_EVENT_ID);
      this.preciseTimer.clearTable(this.tableId);
      // preciseTimer.clearTable only covers `turn:*`. insurance_offer:*, rit_offer
      // and table_break:* live on the same shared scheduler under this tableId and
      // would otherwise fire callbacks bound to this dead engine instance forever.
      deadlineScheduler.cancelAll(this.tableId);
      // Keep process ownership until stop() completes. The map and this
      // registry now agree that a killed generation is quarantined, so a
      // replacement cannot claim the shared scheduler while module teardown
      // is still pending.
    }
    this.handContinuation?.close();
    this.handController = null;
    // The line above is what makes an open terminal boundary unreachable: no
    // HAND_COMPLETE can dispatch without a controller, and every resolver is
    // downstream of it. Name that outcome here, immediately, rather than
    // leaving a count that reads "pending" for the rest of the process's life.
    this.abandonTerminalBoundaryPersistence(`engine_fenced:${reason}`);
    if (notifyOwner) this.signalRestartRequired(reason);
  }

  /**
   * Subscribe the exact map owner to this generation's terminal signal.
   * Runtime dealing/watchdog failures are detached from start(), so rejection
   * cannot reach the owner. This one-shot callback is their causal replacement
   * for waiting on a later discovery scan. Start failures still reject start()
   * directly and deliberately do not emit a second cleanup signal.
   */
  onRestartRequired(callback: (reason: string) => void): () => void {
    this.restartRequiredCallback = callback;
    return () => {
      if (this.restartRequiredCallback === callback) this.restartRequiredCallback = null;
    };
  }

  private signalRestartRequired(reason: string): void {
    if (this.restartRequiredSignalled) return;
    this.restartRequiredSignalled = true;
    const callback = this.restartRequiredCallback;
    if (!callback) return;
    this.tableMicrotask('restart_required_signal', () => {
      if (this.restartRequiredCallback !== callback) return;
      try {
        callback(reason);
      } catch (error) {
        reportError(error, 'ServerTableEngine.restart_required_callback_failed', {
          tableId: this.tableId,
          reason,
        });
      }
    });
  }

  isRunning(): boolean {
    if (!this.engineLeaseAuthorityIsCurrent()) {
      this.expireEngineLeaseAuthority();
      return false;
    }
    return this.running;
  }

  /**
   * Whether this generation can no longer own any process-global deadline or
   * timer slot. performStop deliberately completes that release before it
   * reports aggregated cleanup diagnostics; owners use this narrow proof to
   * distinguish "teardown failed before the fence" from "teardown completed
   * but a non-ownership cleanup also failed".
   */
  hasReleasedProcessOwnership(): boolean {
    return (
      !this.claimedProcessOwnership || !ServerTableEngineBase.isCurrentEngineFor(this.tableId, this)
    );
  }

  /**
   * True only after performStop() has joined all owned writers and rejected
   * with unproven original hand custody before releasing process ownership.
   */
  retainsUnprovenOriginalHandCustodyAfterStop(): boolean {
    return (
      this.stoppedWithUnprovenOriginalHandCustody &&
      this.terminal &&
      !this.running &&
      !this.hasReleasedProcessOwnership()
    );
  }

  /**
   * Is this hand's money still being written?
   *
   * postHandTasks is the settlement, the rake record and the hand history.
   * `running` going false does not stop it - it is a promise already in
   * flight, and it keeps writing until it resolves or the process dies.
   *
   * GameServer.drainHands() reads this. Before 2026-09-06 the drain counted
   * a table as "parked at a hand boundary" the moment !isRunning(), so a
   * SIGTERM at :55 - which arrives EVERY HOUR - could report a clean drain
   * and exit with a settlement half-written. Postgres protects the atomicity
   * of the settlement transaction itself; what it cannot protect is the rest
   * of postHandTasks, which is exactly where the unbanked-rake and
   * board_not_recorded detectors have been finding their work.
   */
  hasSettlementInFlight(): boolean {
    return (this.settlementInFlight?.size ?? 0) > 0;
  }

  /**
   * Accounting genuinely in flight: a settlement write, or a time-bank debit
   * pending or of unknown outcome. The second-break restart gate (Phase 6)
   * records a table for which this is true as refusing_accounting_pending.
   */
  hasAccountingInFlight(): boolean {
    return (
      this.hasSettlementInFlight() ||
      this.timeBankAccountingUnconfirmed ||
      (this.timeBankAccountingPending?.size ?? 0) > 0
    );
  }

  /** Continuous age of the owned settlement; null after completion. */
  settlementAgeMs(): number | null {
    if (!this.hasSettlementInFlight() || this.settlementStartedAtMs === null) return null;
    return Math.max(0, Date.now() - this.settlementStartedAtMs);
  }

  /**
   * Follow one settlement promise to its end.
   *
   * `postHandTasksPromise` is cleared by the DEALING loop, at the top of the
   * next hand - which is the wrong clock for a drain, because a table that
   * stops between hands never runs that line again and would hold the drain
   * open for its whole 18-second budget on every single restart. This field
   * is cleared by the promise itself, so it answers "is money still moving"
   * rather than "has the next hand started".
   *
   * Identity-checked on both settle paths: a later hand's barrier replaces
   * this field, and a stale promise resolving afterwards must not clear a
   * newer one.
   */
  protected trackSettlementInFlight(p: Promise<void> | null): void {
    // Some recovery/test harnesses are deliberately constructed without the
    // class field initializers. Re-establish the same empty-set invariant at
    // the ownership boundary instead of throwing while trying to record the
    // very writer teardown must wait for.
    const settlements =
      this.settlementInFlight ?? (this.settlementInFlight = new Set<Promise<void>>());
    const clearBlockedNoticeTimer = (): void => {
      if (this.settlementBlockedNoticeTimer) {
        clearTimeout(this.settlementBlockedNoticeTimer);
        this.settlementBlockedNoticeTimer = null;
      }
    };
    if (!p) {
      settlements.clear();
      this.settlementStartedAtMs = null;
      clearBlockedNoticeTimer();
      this.notifyParkedPauseReadyIfDrained();
      return;
    }
    // Extending a hand's barrier must retain its original age. Retry
    // heartbeats prove the process runs, not that this settlement completed.
    if (settlements.size === 0) {
      this.settlementStartedAtMs = Date.now();
      clearBlockedNoticeTimer();
      const handNo = this.handCount;
      const timer = this.tableTimeout(
        'settlement_blocked_notice',
        () => {
          this.settlementBlockedNoticeTimer = null;
          if (!this.hasSettlementInFlight()) return;
          this.hub?.emitEvent(this.tableId, {
            type: 'settlement_status',
            table_id: this.tableId,
            hand_number: handNo,
            reason: 'settlement_delayed',
            timestamp: Date.now(),
          });
        },
        SETTLEMENT_BLOCKED_MS
      );
      timer.unref?.();
      this.settlementBlockedNoticeTimer = timer;
    }
    settlements.add(p);
    const tracked = p;
    const clear = (failed: boolean): void => {
      settlements.delete(tracked);
      if (failed) this.terminalBoundaryPersistenceFailed = true;
      if (settlements.size === 0) {
        this.settlementStartedAtMs = null;
        clearBlockedNoticeTimer();
      }
      if (this.postHandTasksPromise === tracked) this.postHandTasksPromise = null;
      this.notifyParkedPauseReadyIfDrained();
    };
    /* .then(clear).catch(clear) rather than .then(clear, clear): the two-arg
       form handles rejection just as well, but noUnhandledRejections.law reads
       `void ....then(` and asks for a visible .catch, and a reader scanning for
       one deserves the same answer the linter gets. */
    void tracked.then(() => clear(false)).catch(() => clear(true));
  }
  /**
   * Allocate this hand's GLOBAL hand number (2026-08-18).
   *
   * One `nextval` per hand, at deal time. Deliberately NOT batched into
   * per-table blocks: a block would let table A hold 1,000,100-1,000,199 while
   * table B deals 1,000,200, so the numbers would no longer ascend in the order
   * hands were actually dealt — which is the property that makes them useful
   * for investigating "what happened next".
   *
   * ON FAILURE IT REFUSES TO DEAL, by design. A hand that cannot be numbered
   * also cannot be settled, raked, recorded to history, or paid a jackpot —
   * every one of those needs the same database. Dealing an unnumbered ghost
   * hand would produce real money movement that no number can ever identify,
   * which is precisely the situation this work exists to end. Failing here
   * stalls one hand; dealing anyway corrupts the audit trail permanently.
   */
  protected allocatorMeasurement: AllocatorIssuerMeasurement | null = null;
  installAllocatorMeasurement(measurement: AllocatorIssuerMeasurement): void {
    if (this.running || this.allocatorMeasurement)
      throw new Error('allocator_measurement_install_too_late');
    this.allocatorMeasurement = measurement;
    measurement.onFence(
      () => this.invalidatePreparedAllocatorValue(),
      () => this.countReusableAllocatorValues()
    );
  }
  protected invalidatePreparedAllocatorValue(): void {}
  protected countReusableAllocatorValues(): number {
    return 0;
  }
  protected async allocateGlobalHandNumber(): Promise<number> {
    if (this.f06MovementAdmission) throw new Error('f06_movement_only_no_hand');
    const measurement = this.allocatorMeasurement;
    const epoch = measurement?.capture();
    return measurement
      ? measurement.job('producer', epoch!, () => this.allocateMeasuredHandNumber(epoch))
      : this.allocateMeasuredHandNumber(undefined);
  }
  private async allocateMeasuredHandNumber(epoch: number | undefined): Promise<number> {
    const request = <T>(work: () => Promise<T>): Promise<T> =>
      this.allocatorMeasurement ? this.allocatorMeasurement.request(epoch!, work) : work();
    if (this.f06Allocator) {
      if (!this.f06AllocationCurrent?.()) throw new Error('f06_allocator_owner_changed');
      const allocated = await request(() => this.f06Allocator!());
      if (!this.f06AllocationCurrent?.() || !Number.isSafeInteger(allocated) || allocated < 1000000)
        throw new Error('f06_allocation_unproven');
      return allocated; // No legacy fallback or internal retry on this path.
    }
    const MAX_ATTEMPTS = 3;
    let lastErr: unknown = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        this.allocatorMeasurement?.assertAdmission(epoch!);
        const { data, error } = await request(
          async () => await supabase.rpc('fn_next_hand_number')
        );
        if (error) throw error;
        const canonical =
          typeof data === 'number' || (typeof data === 'string' && /^[1-9][0-9]*$/.test(data));
        const n = canonical ? Number(data) : NaN;
        if (Number.isSafeInteger(n) && n >= 1000000) return n;
        // Old nextval-only bodies can return beyond JS's safe range even
        // after relation-barrier qualification. Never round or retry a known
        // unusable response into a different hand allocation.
        throw new Error('allocator_unsafe_or_invalid_integer');
      } catch (err) {
        if (err instanceof Error && err.message === 'allocator_unsafe_or_invalid_integer')
          throw err;
        lastErr = err;
        if (attempt < MAX_ATTEMPTS) {
          const backoff = () => new Promise<void>((r) => setTimeout(r, 100 * attempt));
          if (this.allocatorMeasurement)
            await this.allocatorMeasurement.job('retry', epoch!, backoff);
          else await backoff();
        }
      }
    }

    reportError(
      new Error(
        `[HandNumber] Could not allocate a global hand number for table ${this.tableId} ` +
          `after ${MAX_ATTEMPTS} attempts - refusing to deal. A hand that cannot be numbered ` +
          `cannot be settled or audited. Underlying error: ${String(
            (lastErr as { message?: string })?.message ?? lastErr
          )}`
      ),
      'ServerTableEngine.hand_number_allocation_failed'
    );
    throw new Error('hand number allocation failed');
  }

  /** Hands dealt by this engine (a count). NOT the global hand number. */
  getHandCount(): number {
    return this.handCount;
  }

  /**
   * 2026-08-15 observability. `/health` previously reported process-up only, so
   * a process where every table was frozen still answered
   * {"status":"ok","running":true} — which is also exactly what the deploy
   * gate grepped for. These three accessors are what make a freeze detectable
   * from outside without a human noticing.
   */
  seatedCount(): number {
    return this.seatedPlayers.length;
  }

  dealableCount(): number {
    // Tournament sit-outs are still dealt in (blind-off) — count them, or a
    // table of sat-out players would read idle-by-design and never finish.
    return this.seatedPlayers.filter(
      (p) =>
        p.stack > 0 &&
        (!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
          this.dealsInWhileSittingOut(p.user_id)) &&
        !this.waitingForBB.has(p.user_id) &&
        !this.heldForSwap.has(p.user_id)
    ).length;
  }

  isTournament(): boolean {
    return this.isTournamentTable();
  }

  hasActiveHand(): boolean {
    return this.handController !== null || this.hasSettlementInFlight();
  }

  /**
   * Humans (not horses) currently seated with chips. Drives the deploy drain
   * gate: restarting the engine voids whatever hand is in flight, which is
   * invisible in aggregate metrics but very visible to the person it happens
   * to. A deploy consults this so a routine server/ push can't blow up a live
   * pot at a table with real people at it.
   */
  humansSeated(): number {
    return this.seatedPlayers.filter((p) => !p.is_horse && p.stack > 0).length;
  }

  /**
   * Horses currently seated with chips, the twin of humansSeated() for the
   * fleet gauges (`poker_horses_seated`, `poker_tables_with_horses` in
   * GameServer.getPrometheusMetrics). Identification only (CLAUDE.md 10.5):
   * it counts, it decides nothing. Dan 2026-09-11: the page for "the horses
   * can't play" needs the number of horses playing to exist as a series.
   */
  horsesSeated(): number {
    return this.seatedPlayers.filter((p) => p.is_horse === true && p.stack > 0).length;
  }

  /**
   * Read-only identification of horse user IDs counted by `horsesSeated()` when
   * this engine is a Lightning anchor table, so `poker_horses_seated` can count
   * Lightning pool horses without double-counting seats already present here.
   * Identification only (CLAUDE.md 10.5): decides nothing.
   */
  lightningAnchorHorseIds(): { clusterId: string; userIds: string[] } | null {
    if (!this.isLightningAnchorNow()) return null;
    const clusterId = this.tableInfo?.cluster_id;
    if (!clusterId) return null;
    return {
      clusterId,
      userIds: this.seatedPlayers
        .filter((p) => p.is_horse === true && p.stack > 0)
        .map((p) => p.user_id),
    };
  }

  /**
   * The variant this table's horse decisions are counted under in the policy
   * ledger (the same activeHandVariant() the turn path puts in gameState), for
   * `poker_tables_with_horses_by_variant`. Identification only.
   */
  horseLedgerVariant(): string {
    return this.activeHandVariant();
  }

  /**
   * Drill-only public wrapper over the protected killForRestart path.  The
   * classification is structural rather than inferred from the reason text:
   * a drill may deliberately use a real-looking reason while exercising the
   * exact production path, but it still cannot become kill-storm evidence.
   */
  killForRestartPublic(reason: string): void {
    this.killForRestart(reason, true, FAULT_INJECTION_EVENT_CLASS);
  }

  /**
   * Seated roster, used by the fault-injection safety gate to refuse a drill on
   * any table where a real person is sitting.
   */
  seatedRoster(): Array<{ user_id: string; seat_number: number; is_horse: boolean }> {
    return this.seatedPlayers.map((p) => ({
      user_id: p.user_id,
      seat_number: p.seat_number,
      is_horse: !!p.is_horse,
    }));
  }

  /**
   * THE SMARTER HUD (2026-12-03, lane CLUB-SWITCH): the cash game this table belongs to (`tables.cluster_id`, which
   * is `cash_games.id`), from memory, or null for a tournament table and a table with no cluster. The club's HUD off
   * switch is stored under it (services/playerHud/PlayerHudTableSwitch.ts). Read-only.
   */
  playerHudCashGameId(): string | null {
    if (this.isTournamentTable()) return null;
    return this.tableInfo?.cluster_id || null;
  }

  /**
   * THE SMARTER HUD (2026-12-05, lane HUD-OPS): the tournament this table belongs to (`tables.tournament_id`, which
   * is `tournaments.id`), from memory, or null for a cash table and a table with no tournament. Read-only.
   */
  playerHudTournamentId(): string | null {
    if (!this.isTournamentTable()) return null;
    return this.tableInfo?.tournament_id || null;
  }

  /**
   * THE SMARTER HUD (2026-12-06, lane HUD-OPS): whether this table hides player identities (`tables.is_anonymous === true`),
   * from memory. Anonymous tables never serve `/hud/table` or `/hud/player` so lifetime counts and user IDs cannot
   * deanonymize a masked seat. Read-only.
   */
  playerHudIsAnonymous(): boolean {
    return this.tableInfo?.is_anonymous === true;
  }

  /**
   * THE SMARTER HUD (2026-12-03, lane ENGINE-GAMES): the user ids that HOLD A SEAT at this table right now, for
   * the HUD's seated-players-only rule (services/playerHud/PlayerHudSeated.ts). Every chair of the roster,
   * sitting out included, EXCEPT a tournament chair with no chips that is not in the hand being dealt: that is a
   * player who has busted and not been stood up yet. An all-in tournament player still in the hand keeps his
   * seat. Read-only, synchronous, no I/O; ids only.
   */
  playerHudSeatHolderIds(): string[] {
    if (!this.isTournamentTable()) return this.seatedPlayers.map((p) => p.user_id);
    const inHand = new Set(
      (this.handController?.getState().players ?? []).map((p: { user_id: string }) => p.user_id)
    );
    return this.seatedPlayers
      .filter((p) => (Number.isFinite(p.stack) && p.stack > 0) || inHand.has(p.user_id))
      .map((p) => p.user_id);
  }

  /** Only an acknowledged Lightning halt may replace the physical public view. */
  lightningObserverCluster(): string | null {
    return !this.isTournamentTable() &&
      this.dealingHaltObservedFor !== null &&
      this.dealingHaltObservedFor === this.dealingHaltedAt &&
      this.tableInfo?.dealing_halted_reason === 'lightning' &&
      this.clusterLightningEnabled === true
      ? (this.tableInfo?.cluster_id ?? null)
      : null;
  }

  /**
   * LIGHTNING PRESENCE (2026-09-25): what this engine knows about the clients
   * of the players seated at it, for the Lightning worker's p_disconnected
   * feed. Read-only, synchronous, no I/O. Every seated player is reported -
   * horses exactly as humans (CLAUDE.md 10.5) - and a player this engine has
   * no presence entry for is `unknown`, never assumed present. See
   * src/lightning/LightningPresence.ts for how the feed uses it.
   *
   * A horse's input device is this engine (it heartbeats the seat), so the
   * engine also says what a browser's `?p=` would: the desktop device class
   * (ENGINE_INPUT_DEVICE_PLATFORM, Dan 2026-10-24 "4 GAMES MAX"). A human's
   * class comes from their own client's room, never from here.
   *
   * WHICH DEVICE PLAYS THE LIGHTNING SEAT (2026-10-26). A Lightning hand is
   * played in the player's pool-session room. For a horse that is still this
   * engine (its input device drives the seat wherever the hand is dealt), so
   * its observation here is its seat's device. A person's socket on this
   * anchor table is not: they play Lightning in their room, and this socket
   * cannot see or act in that hand. So each observation says which it is
   * (`inputDevice`), and the matcher's feed counts only the seat's device
   * (LightningPresence: "present in the room"). Same presence, same rule for
   * every player; only the input device differs, as 10.5 item 2 allows.
   */
  lightningPresenceReport(): PresenceTableReport {
    return {
      tableId: this.tableId,
      clusterId: this.isTournamentTable() ? null : (this.tableInfo?.cluster_id ?? null),
      players: this.seatedPlayers.map((p) => {
        // HIT AND RUN: a blinded-off seat is this engine's to play (its hand
        // host folds it), so it is present through this device, as a horse is.
        const engineDevice = !!p.is_horse || this.isBlindedOff(p.user_id);
        return {
          userId: p.user_id,
          presence: this.isBlindedOff(p.user_id)
            ? ('connected' as const)
            : presenceFromFsm(
                this.disconnectEngine.getFsmState(this.tableId, p.user_id)?.state ?? null,
                this.disconnectEngine.isConnected(this.tableId, p.user_id)
              ),
          inputDevice: engineDevice,
          ...(engineDevice ? { platform: ENGINE_INPUT_DEVICE_PLATFORM } : {}),
        };
      }),
    };
  }

  /** Local fields only. No writer join, authority check, RPC or cleanup. */
  getLifecycleDiagnosticSnapshot() {
    return Object.freeze({
      ...this.lifecycleDiagnostics.snapshot(),
      diagnosticWriteFailures: this.lifecycleDiagnosticWriteFailures,
      tableId: this.tableId,
      tournamentId: this.engineLeaseTournamentId,
      leaseGeneration: this.engineLeaseGeneration,
      proofDeadlineMonotonicMs: this.engineLeaseProofDeadlineMonotonicMs,
      leaseAuthorityExpired: this.engineLeaseAuthorityExpired,
      terminal: this.terminal,
      running: this.running,
      stopInitiated: this.teardownPromise !== null,
      retainedWork: Object.freeze({
        dealingLoop: this.dealingLoopPromise !== null,
        settlements: this.settlementInFlight?.size ?? 0,
        postHandTasks: this.postHandTasksPromise !== null,
        tournamentMoves: this.tournamentMoveOperations.size,
        readContinuations: null,
      }),
      readContinuationCoverage: 'unavailable_on_selected_base' as const,
      leaseReleaseAck: 'unobserved-owner-boundary' as const,
    });
  }

  // FIX 153: Expose telemetry snapshot for health endpoint
  getTelemetrySnapshot() {
    return this.engineTelemetry.getSnapshot();
  }

  /** Monotonic telemetry seq of the last internal action recorded on this table engine. */
  getLastActionTimingSeq(): number | null {
    return typeof this.lastActionTimingSeq === 'number' ? this.lastActionTimingSeq : null;
  }

  // FIX-224: Bible V8 §9.1.1/§9.1.2 — Record action processing performance
  recordActionPerformance(
    userId: string,
    action: string,
    processingMs: number,
    broadcastMs: number | null = null,
    actionTimingSeq: number | null = null
  ): void {
    // When the outer HTTP handler captured an exact monotonic actionTimingSeq
    // from handlePlayerAction(), update that exact entry (bounded scan) and
    // NEVER fall through to record a duplicate action even if concurrent seats
    // acted or durability persistence stalled > 1s.
    if (typeof actionTimingSeq === 'number' && actionTimingSeq > 0) {
      this.engineTelemetry.updateActionProcessingTimeBySeq(
        actionTimingSeq,
        this.tableId,
        userId,
        processingMs
      );
      if (this.lastActionTimingSeq === actionTimingSeq) {
        this.lastActionTimingSeq = null;
        this.lastInternalActionRecordedAtMs = 0;
      }
      return;
    }
    // Legacy/direct fallback deduplication when no explicit actionTimingSeq was passed.
    if (
      broadcastMs === null &&
      typeof this.lastActionTimingSeq === 'number' &&
      this.engineTelemetry.updateActionProcessingTimeBySeq(
        this.lastActionTimingSeq,
        this.tableId,
        userId,
        processingMs
      )
    ) {
      this.lastActionTimingSeq = null;
      this.lastInternalActionRecordedAtMs = 0;
      return;
    }
    if (
      broadcastMs === null &&
      this.lastInternalActionRecordedAtMs > 0 &&
      Date.now() - this.lastInternalActionRecordedAtMs <= 1_000 &&
      this.engineTelemetry.updateLatestActionProcessingTime(
        this.tableId,
        userId,
        action,
        processingMs,
        1_000
      )
    ) {
      this.lastInternalActionRecordedAtMs = 0;
      return;
    }
    this.engineTelemetry.recordActionProcessingTime(
      this.tableId,
      userId,
      action,
      processingMs,
      broadcastMs
    );
  }

  /**
   * Authoritative engine-level action timing recorder called on every accepted
   * live action (human, horse, pre-action, forced/timeout, leave-fold) so
   * `/health.performance` tracks real fleet action latency and broadcast
   * duration with O(1) overhead. Returns the monotonic per-table seq.
   */
  protected recordEngineActionTiming(
    userId: string,
    action: string,
    processingMs: number,
    broadcastMs: number | null = null
  ): number | null {
    try {
      const seq = this.engineTelemetry.recordActionProcessingTime(
        this.tableId,
        userId,
        action,
        processingMs,
        broadcastMs
      );
      this.lastActionTimingSeq = seq;
      this.lastInternalActionRecordedAtMs = Date.now();
      return seq;
    } catch {
      /* metrics must never affect gameplay */
      return null;
    }
  }

  /**
   * Centralized timing and act->broadcast clock wrapper for every
   * `HandController.performAction(...)` call site on the engine.
   *
   * Saves and arms `lastActionAcceptedAtMs`, marks `actionPerformanceInFlight`,
   * always clears/restores `lastActionBroadcastMs` and `actionPerformanceInFlight`
   * in `finally`, and restores `lastActionAcceptedAtMs` whenever `performAction`
   * rejects or throws before acceptance.
   */
  protected runTimedPerformAction<T = boolean>(params: {
    userId: string;
    action: string;
    run: () => T;
    armClock?: boolean;
    isAccepted?: (outcome: T) => boolean;
    resolveRecorded?: (outcome: T) => { userId?: string; action?: string } | void;
    onError?: (err: unknown) => void;
  }): { outcome: T | undefined; accepted: boolean; threw: boolean; timingSeq: number | null } {
    const manageClock = params.armClock !== false;
    const prevClock = this.lastActionAcceptedAtMs ?? 0;
    const prevInFlight = this.actionPerformanceInFlight ?? false;
    const prevBroadcastMs = this.lastActionBroadcastMs ?? null;
    if (manageClock) {
      this.lastActionAcceptedAtMs = Date.now();
    }
    this.lastActionBroadcastMs = null;
    this.actionPerformanceInFlight = true;
    const perfStart = performance.now();
    let outcome: T | undefined;
    let accepted = false;
    let threw = false;
    let capturedBroadcastMs: number | null = null;
    let timingSeq: number | null = null;
    try {
      outcome = params.run();
      accepted = params.isAccepted ? params.isAccepted(outcome) : outcome === true;
    } catch (err) {
      threw = true;
      accepted = params.isAccepted ? params.isAccepted(outcome as T) : false;
      if (params.onError) {
        params.onError(err);
      } else {
        throw err;
      }
    } finally {
      capturedBroadcastMs = this.lastActionBroadcastMs;
      this.actionPerformanceInFlight = prevInFlight;
      this.lastActionBroadcastMs = prevBroadcastMs;
      if (manageClock && !accepted) {
        this.lastActionAcceptedAtMs = prevClock;
      }
    }
    if (accepted) {
      const resolved = params.resolveRecorded?.(outcome as T);
      timingSeq = this.recordEngineActionTiming(
        resolved?.userId ?? params.userId,
        resolved?.action ?? params.action,
        Math.max(0, Math.round(performance.now() - perfStart)),
        capturedBroadcastMs
      );
    }
    return { outcome, accepted, threw, timingSeq };
  }

  /** Attach an async broadcast duration to the latest recorded action. */
  protected attachActionBroadcastLatency(broadcastMs: number): void {
    try {
      this.engineTelemetry.attachBroadcastLatencyToLatestAction(broadcastMs);
    } catch {
      /* metrics must never affect gameplay */
    }
  }

  // FIX-224: Bible V8 §9.1 — Expose performance summary for health endpoint
  getPerformanceSummary() {
    return this.engineTelemetry.getPerformanceSummary();
  }

  // Bible V8 §10.4 — Prometheus text exposition format.
  // Correct for ONE engine in isolation. The fleet endpoint must NOT
  // concatenate these: every global gauge in here is unlabelled, so N engines
  // produce N samples of the same series. Use `telemetry` with
  // `EngineTelemetry.renderFleetMetrics` instead — see the note there.
  getPrometheusMetrics(): string {
    return this.engineTelemetry.getPrometheusMetrics();
  }

  /** The telemetry instance, so the fleet renderer can aggregate globals once. */
  get telemetry(): EngineTelemetry {
    return this.engineTelemetry;
  }

  onHandComplete(
    callback: (
      tableId: string,
      players: { user_id: string; stack: number }[],
      acceptedHand?: { handId: string; startedAt: number }
    ) => void
  ): void {
    this.handCompleteCallback = callback;
  }

  /** Subscribe this exact engine generation to its between-hands pause edge. */
  onPauseReady(callback: (tableId: string) => void): () => void {
    this.pauseReadyCallback = callback;
    return () => {
      if (this.pauseReadyCallback === callback) this.pauseReadyCallback = null;
    };
  }

  /**
   * Pause dealing after the current hand finishes.
   *
   * Used by hand-for-hand (pauses measured in seconds) and by synchronized
   * breaks (pauses measured in minutes).
   *
   * Dan 2026-08-19: the park inside the deal loop carries a safety timeout so a
   * table can never wedge forever. It was hard-coded to 120 SECONDS — right for
   * hand-for-hand, fatally short for a break, which runs five minutes AFTER the
   * last hand lands. Every table would silently resume dealing two minutes into
   * the break no matter what the manager wanted. Callers that need a longer
   * pause now say so; the safety net still exists, it is just sized to the
   * pause being requested.
   */
  pauseAfterHand(
    maxWaitMs?: number,
    opts?: { beforeNextHand?: boolean; untilResumed?: boolean }
  ): void {
    const raisedExplicitResume = Boolean(opts?.untilResumed) && !this.pauseRequiresExplicitResume;
    this.handForHandPaused = true;
    this.pauseMaxWaitMs = maxWaitMs && maxWaitMs > 0 ? maxWaitMs : null;
    // See holdBeforeNextHand. Sticky within one pause: a break already holding
    // the table must not be downgraded by a later ordinary pause request.
    if (opts?.beforeNextHand) this.holdBeforeNextHand = true;
    if (opts?.untilResumed) this.pauseRequiresExplicitResume = true;
    if (this.pausedSinceMs === 0) this.pausedSinceMs = Date.now();
    if (raisedExplicitResume && this.handForHandResolve !== null) {
      this.notifyParkedPauseReadyIfDrained();
    }
  }

  /**
   * Pause for the scheduled maintenance break (Dan 2026-09-01).
   *
   * Separate from pauseAfterHand so that hand-for-hand's resume cannot lift
   * it — see the `maintenancePaused` field for the incident this prevents.
   * Same guarantee otherwise: the hand in front of the player finishes, and
   * the loop parks at the TOP of its next iteration so an idle table stops
   * too rather than dealing the moment a seat fills mid-break.
   */
  pauseForMaintenance(maxWaitMs: number): void {
    const firstMaintenanceRequest = !this.maintenancePaused;
    if (firstMaintenanceRequest) {
      this.parkedBankSaveComplete = false;
      this.maintenanceCheckpointGeneration++;
    }
    this.maintenancePaused = true;
    this.holdBeforeNextHand = true;
    if (firstMaintenanceRequest) {
      // An existing pause will not re-enter the loop's checkpoint before
      // awaiting its gate. Capture that already parked boundary here. Later
      // maintenance fan-outs must not replace a final snapshot with an
      // announcement; readiness still waits for this serialized write.
      // A retained never-started original held at the gate is parked too
      // (2026-11-05): its loop is already inside the gate and will not pass
      // the checkpoint again, so the parked write has to be taken here.
      const alreadyParked =
        this.handForHandResolve !== null &&
        (this.isBetweenHands() || this.isPreparedOriginalHeldForMaintenance());
      this.detachTableWork(
        'persistPresenceForRestart',
        this.persistPresenceForRestart(alreadyParked ? 'parked' : 'announced')
      );
    }
    if (maxWaitMs > 0) {
      // Take the LONGER of the two budgets. A hand-for-hand pause armed a
      // moment ago must not shorten the break's safety window.
      this.pauseMaxWaitMs = Math.max(this.pauseMaxWaitMs ?? 0, maxWaitMs);
    }
    if (this.pausedSinceMs === 0) this.pausedSinceMs = Date.now();
  }

  /**
   * Stop before the next hand so a unanimous final-table deal is priced from
   * a fully settled stack snapshot. The caller must wait for
   * `isParkedForFinalTableDeal()` before moving money.
   */
  pauseForFinalTableDeal(maxWaitMs: number): void {
    this.finalTableDealPaused = true;
    this.holdBeforeNextHand = true;
    if (maxWaitMs > 0) {
      this.pauseMaxWaitMs = Math.max(this.pauseMaxWaitMs ?? 0, maxWaitMs);
    }
    if (this.pausedSinceMs === 0) this.pausedSinceMs = Date.now();
  }

  /** Register the one hand whose durable stack boundary is about to begin. */
  protected beginTerminalBoundaryPersistence(): number {
    if (
      !this.terminalCloseoutPaused &&
      this.terminalBoundaryPendingGenerations.size === 0 &&
      !this.hasSettlementInFlight()
    ) {
      this.terminalBoundaryPersistenceFailed = false;
    }
    const generation = ++this.terminalBoundaryPersistenceGeneration;
    this.terminalBoundaryPendingGenerations.add(generation);
    this.notifyBoundaryPauseWaiters();
    return generation;
  }

  /** Resolve exactly the generation opened immediately before HandController.start. */
  protected finishTerminalBoundaryPersistence(generation: number, succeeded: boolean): void {
    const pending = this.terminalBoundaryPendingGenerations.delete(generation);
    // A fence can land while postHandTasks is still writing, so a generation
    // this engine already abandoned may still be resolved afterwards by work
    // that was in flight at the fence. A LATE FAILURE IS STILL A FAILURE:
    // abandoning a generation drops the deadlock, never the signal. A late
    // SUCCESS retires the abandonment record, because it did resolve.
    const abandoned = !pending && this.terminalBoundaryAbandonedGenerations.delete(generation);
    if (!pending && !abandoned) return;
    if (!succeeded) this.terminalBoundaryPersistenceFailed = true;
    this.notifyBoundaryPauseWaiters();
  }

  /**
   * A THIRD named outcome: abandoned. Neither success nor failure.
   *
   * `beginTerminalBoundaryPersistence` opens a generation immediately before
   * `HandController.start()`, and all three call sites that resolve one -
   * ServerTableEngineDealing (the hand never started),
   * ServerTableEngineSettlement (post-hand tasks rejected, and the
   * authoritative commit succeeded) - are DOWNSTREAM OF `HAND_COMPLETE`.
   * `fenceTerminalEngine` sets `this.handController = null` synchronously, so
   * after a fence no `HAND_COMPLETE` can ever dispatch on this engine and no
   * resolver can ever run. The generation is then unreachable: the count says
   * "pending" for ever while the truth is "abandoned, and nothing will ever
   * resolve me". That is the CLAUDE.md 10.86 shape - a signal that answers
   * confidently when it cannot tell - and it is what held the 2026-09-18
   * cutover shut through 70 consecutive breaks.
   *
   * DELIBERATELY NOT `finishTerminalBoundaryPersistence(generation, false)`.
   * `false` sets `terminalBoundaryPersistenceFailed`, which asserts the
   * boundary did NOT succeed - a fact not in evidence here, and one every
   * reader checks one step earlier, so the deadlock would move up a line
   * rather than end. Whether that hand settled is answered from the database
   * (`hand_state_snapshots`, `f06_hand_permits`), never from the memory of a
   * process that is already dead.
   */
  private abandonTerminalBoundaryPersistence(reason: string): void {
    if (this.terminalBoundaryPendingGenerations.size === 0) return;
    const atMs = Date.now();
    for (const generation of [...this.terminalBoundaryPendingGenerations]) {
      this.terminalBoundaryPendingGenerations.delete(generation);
      if (this.terminalBoundaryAbandonedGenerations.has(generation)) continue;
      this.terminalBoundaryAbandonedGenerations.set(generation, {
        reason,
        atMs,
        handNumber: this.handCount,
      });
    }
    this.notifyBoundaryPauseWaiters();
  }

  /** Read-only: what this engine's fence orphaned, and why. */
  abandonedTerminalBoundaries(): { generation: number; reason: string; atMs: number }[] {
    return [...this.terminalBoundaryAbandonedGenerations]
      .map(([generation, detail]) => ({ generation, reason: detail.reason, atMs: detail.atMs }))
      .sort((a, b) => a.generation - b.generation);
  }

  /** Wake every closeout waiter after a relevant lifecycle edge. */
  private notifyBoundaryPauseWaiters(): void {
    const registered = this.boundaryPauseWaiters;
    if (!registered || registered.size === 0) return;
    const waiters = [...registered];
    registered.clear();
    for (const wake of waiters) wake();
  }

  /**
   * Install an irreversible-until-explicit-release next-hand fence and wait
   * until the table is physically inside that fence with every accepted hand
   * writer drained.  Timeout returns false but deliberately leaves the fence
   * armed; elapsed wall time is never authority to start another hand.
   */
  async parkForTerminalCloseout(maxWaitMs: number): Promise<boolean> {
    this.terminalCloseoutPaused = true;
    this.holdBeforeNextHand = true;
    if (this.pausedSinceMs === 0) this.pausedSinceMs = Date.now();
    this.notifyBoundaryPauseWaiters();

    const deadline = Date.now() + Math.max(0, maxWaitMs);
    for (;;) {
      if (!this.running || this.terminalBoundaryPersistenceFailed) return false;
      if (
        this.handForHandResolve !== null &&
        (this.isBetweenHands() || this.isPreparedOriginalParkedForSuccessor()) &&
        this.terminalBoundaryPendingGenerations.size === 0 &&
        !this.hasSettlementInFlight() &&
        this.postHandTasksPromise === null
      ) {
        return true;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await new Promise<void>((resolve) => {
        let finished = false;
        const wake = (): void => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          this.boundaryPauseWaiters.delete(wake);
          resolve();
        };
        const timer = this.tableTimeout('boundary_pause_wait', wake, remaining);
        (timer as { unref?: () => void }).unref?.();
        this.boundaryPauseWaiters.add(wake);
      });
    }
  }

  /** Startup restores an accepted original after its early pause gate. Do
   * not put that original behind a new closeout gate before it can actuate.
   * The durable abort request already refuses fresh hand admission.
   */
  parkForTournamentAbort(maxWaitMs: number): Promise<boolean> {
    if (
      this.handController === null &&
      (this.isOriginalInputPending() ||
        this.retainedPreparedOriginalController !== null ||
        !this.f06PreparationDrained() ||
        this.hasUnresolvedF06Preparation())
    )
      return Promise.resolve(false);
    return this.parkForTerminalCloseout(maxWaitMs);
  }

  /** The explicit abort owner joins the actual bank/snapshot writers. A
   * completed teardown diagnostic or a settled F06 permit is not this proof.
   * This runs only after the dealer is inside its irreversible closeout gate.
   */
  async prepareTournamentAbortBoundary(): Promise<void> {
    if (!this.terminalCloseoutPaused || this.handForHandResolve === null || !this.isBetweenHands())
      throw new Error('tournament_abort_boundary_not_parked');
    await this.presenceSave;
    await Promise.all([...this.timeBankAccountingPending]);
    await this.flushSnapshot(true);
    await this.persistPresenceForRestart('parked');
    await this.presenceSave;
  }

  /** Positive physical proof from private writer state, with no fallback for
   * absent coverage. The manager keeps this exact live generation heartbeating
   * while its callbacks and every next-hand admission remain fenced.
   */
  captureParkedTournamentAbortIdentity(tableId: string, tournamentId: string, generation: string) {
    const lifecycle = this.f06TableLifecycle ?? this.f06MovementAdmission?.receipt.lifecycle;
    if (
      !lifecycle ||
      !/^[1-9][0-9]{0,18}$/.test(lifecycle) ||
      this.tableId !== tableId ||
      !this.running ||
      this.terminal ||
      !this.terminalCloseoutPaused ||
      this.handForHandResolve === null ||
      !this.isBetweenHands() ||
      !this.isCurrentEngine() ||
      !this.engineLeaseAuthorityIsCurrent() ||
      this.engineLeaseScope !== 'tournament' ||
      !this.engineLeaseVerified ||
      this.engineLeaseTournamentId !== tournamentId ||
      this.engineLeaseGeneration !== generation ||
      this.settlementInFlight.size !== 0 ||
      this.postHandTasksPromise !== null ||
      this.tournamentMoveOperations.size !== 0 ||
      this.tournamentMoveOperationByOwner.size !== 0 ||
      this.readContinuationTasks.size !== 0 ||
      this.snapshotFlushPromise !== null ||
      this.snapshotDirty ||
      this.terminalBoundaryPendingGenerations.size !== 0 ||
      this.terminalBoundaryPersistenceFailed ||
      this.f06RecoveryInFlight ||
      this.presenceSavePending !== 0 ||
      this.timeBankAccountingPending.size !== 0 ||
      this.unresolvedTimeBankDebits.size !== 0 ||
      this.timeBankAccountingUnconfirmed ||
      this.entryHoldWriteChains.size !== 0 ||
      !this.parkedBankSaveComplete ||
      !this.f06PreparationDrained() ||
      this.hasUnresolvedF06Preparation() ||
      this.pendingOriginalContinuation !== null ||
      this.isOriginalInputPending() ||
      this.handContinuation?.isUnretained() === true ||
      this.weeklyPayoutOriginalWork.size !== 0
    )
      return null;
    return Object.freeze({
      lifecycle,
      hand_number: this.handCount,
      engine_id: this.lifecycleDiagnostics.instanceId,
      allocation_epoch: this.f06AllocationEpoch,
    });
  }

  /** Persist the original stopped custody before cancellation seals tables.
   * stop() retains its actual promise; a repeated request never recaptures a
   * new timestamp or discards an unknown original write.
   */
  async retireTournamentAbortBoundary(): Promise<void> {
    await this.stop();
    await this.persistStoppedTimeBankCustody();
    await this.presenceSave;
  }

  captureStoppedTournamentAbortIdentity(tableId: string, tournamentId: string, generation: string) {
    if (
      this.snapshotDirty ||
      this.unresolvedTimeBankDebits.size !== 0 ||
      this.hasUnretiredStoppedTimeBankCustody()
    )
      return null;
    const original = this.captureDrainedF06Identity(tableId, tournamentId, generation);
    if (!original) return null;
    return Object.freeze({
      lifecycle: original.lifecycle,
      hand_number: original.bank_custody.hand_number,
      engine_id: original.engine_id,
      allocation_epoch: original.allocation_epoch,
    });
  }

  /**
   * Fence this exact source engine before a tournament player is moved.
   *
   * A caller may wait only a small slice of its shared scheduler budget.  If
   * the current hand needs longer, the owner remains armed and the next
   * deterministic tournament sweep claims the already-parked boundary.  The
   * fence becomes time-bounded only AFTER the engine is physically parked;
   * this guarantees a long legitimate hand cannot outrun the request while a
   * stale planner can never leave a healthy table parked forever.
   */
  async parkForTournamentMove(
    ownerId: string,
    maxWaitMs: number,
    heldByDurableBreak = false
  ): Promise<boolean> {
    if (!ownerId) return false;
    if (this.f06MovementAdmission) {
      if (ownerId !== this.f06MovementAdmission.ownerId) return false;
      if (this.running) this.assertF06MovementOwner();
    }
    // Recovery may have stopped and fully drained this exact generation while
    // an earlier lost response remains unresolved. Its claimed owner survives
    // teardown, and the stopped object is then a safe quarantine for replay:
    // it cannot deal, owns no process scheduler, and still proves the UUID's
    // source generation. No new owner may be created on a stopped engine.
    if (!this.running) {
      this.f06StoppedMovementGuards.get(ownerId)?.();
      return (
        this.claimedTournamentMovePauseOwners.has(ownerId) &&
        this.terminal &&
        this.hasReleasedProcessOwnership() &&
        this.tournamentMoveOperations.size === 0 &&
        !this.hasSettlementInFlight() &&
        this.postHandTasksPromise === null
      );
    }
    this.tournamentMovePauseOwners.add(ownerId);
    if (heldByDurableBreak) {
      // A durable break never expires into a dealer; see the field comment.
      this.breakHeldTournamentMovePauseOwners.add(ownerId);
      const expiry = this.tournamentMovePauseExpiryTimers.get(ownerId);
      if (expiry) clearTimeout(expiry);
      this.tournamentMovePauseExpiryTimers.delete(ownerId);
    }
    this.holdBeforeNextHand = true;
    if (this.pausedSinceMs === 0) this.pausedSinceMs = Date.now();
    // A quiet source may be sleeping for its next roster read. Wake that
    // existing loop so it reaches the physical pause gate within this probe;
    // only the gate and drained writers below can authorize the move.
    this.wakeWaitingForPlayers();
    this.notifyBoundaryPauseWaiters();

    const deadline = Date.now() + Math.max(0, maxWaitMs);
    for (;;) {
      if (!this.running || this.terminalBoundaryPersistenceFailed) {
        this.releaseTournamentMovePause(ownerId);
        return false;
      }
      if (
        this.tournamentMovePauseOwners.has(ownerId) &&
        this.handForHandResolve !== null &&
        this.isBetweenHands() &&
        this.terminalBoundaryPendingGenerations.size === 0 &&
        !this.hasSettlementInFlight() &&
        this.postHandTasksPromise === null
      ) {
        this.claimedTournamentMovePauseOwners.add(ownerId);
        const expiry = this.tournamentMovePauseExpiryTimers.get(ownerId);
        if (expiry) clearTimeout(expiry);
        this.tournamentMovePauseExpiryTimers.delete(ownerId);
        return true;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await new Promise<void>((resolve) => {
        let finished = false;
        const wake = (): void => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          this.boundaryPauseWaiters.delete(wake);
          resolve();
        };
        const timer = this.tableTimeout('boundary_pause_wait', wake, remaining);
        (timer as { unref?: () => void }).unref?.();
        this.boundaryPauseWaiters.add(wake);
      });
    }
  }

  /** Release only the tournament-move owner named by the caller. */
  releaseTournamentMovePause(ownerId: string): void {
    if (this.running && this.f06MovementAdmission?.ownerId === ownerId) return;
    // An early or duplicate release may not erase the physical fence beneath
    // an RPC that still owns this source. The awaited caller must release again
    // after executeTournamentMoveAtBoundary has removed its exact barrier.
    if (this.tournamentMoveOperationByOwner.has(ownerId)) return;
    this.tournamentMovePauseOwners.delete(ownerId);
    this.claimedTournamentMovePauseOwners.delete(ownerId);
    this.breakHeldTournamentMovePauseOwners.delete(ownerId);
    const expiry = this.tournamentMovePauseExpiryTimers.get(ownerId);
    if (expiry) clearTimeout(expiry);
    this.tournamentMovePauseExpiryTimers.delete(ownerId);
    this.notifyBoundaryPauseWaiters();
    if (
      this.tournamentMovePauseOwners.size > 0 ||
      this.handForHandPaused ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.finalTableDealPaused ||
      this.terminalCloseoutPaused
    ) {
      this.offerExistingPauseReadyEdge();
      return;
    }
    this.releasePauseGate();
  }

  /** Start the stale-planner deadline only after the source is truly parked. */
  private armUnclaimedTournamentMovePauseExpiry(): void {
    for (const ownerId of this.tournamentMovePauseOwners) {
      if (
        this.claimedTournamentMovePauseOwners.has(ownerId) ||
        this.breakHeldTournamentMovePauseOwners.has(ownerId) ||
        this.tournamentMovePauseExpiryTimers.has(ownerId)
      )
        continue;
      const timer = this.tableTimeout(
        'tournament_move_pause_expiry',
        () => {
          if (
            !this.claimedTournamentMovePauseOwners.has(ownerId) &&
            !this.breakHeldTournamentMovePauseOwners.has(ownerId)
          ) {
            this.releaseTournamentMovePause(ownerId);
          }
        },
        ServerTableEngineBase.TOURNAMENT_MOVE_UNCLAIMED_PARK_MS
      );
      (timer as { unref?: () => void }).unref?.();
      this.tournamentMovePauseExpiryTimers.set(ownerId, timer);
    }
  }

  /** Engine teardown owns every local pause timer and waiter. */
  private clearUnclaimedTournamentMovePauses(): void {
    for (const timer of this.tournamentMovePauseExpiryTimers.values()) clearTimeout(timer);
    this.tournamentMovePauseExpiryTimers.clear();
    for (const ownerId of [...this.tournamentMovePauseOwners]) {
      if (!this.claimedTournamentMovePauseOwners.has(ownerId)) {
        this.tournamentMovePauseOwners.delete(ownerId);
        this.breakHeldTournamentMovePauseOwners.delete(ownerId);
      }
    }
  }

  /**
   * Run the one source-seat RPC inside a claimed physical boundary.  The
   * non-rejecting barrier is process ownership: engine replacement and stop()
   * must join it before another dealer generation can start on this table.
   */
  async executeTournamentMoveAtBoundary<T>(
    ownerId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const stoppedQuarantine =
      !this.running &&
      this.terminal &&
      this.hasReleasedProcessOwnership() &&
      this.tournamentMoveOperations.size === 0 &&
      !this.hasSettlementInFlight() &&
      this.postHandTasksPromise === null;
    if (this.f06MovementAdmission) {
      if (ownerId !== this.f06MovementAdmission.ownerId)
        throw new Error('f06_movement_owner_changed');
      this.assertF06MovementOwner(stoppedQuarantine);
    }
    const livePhysicalBoundary =
      this.running &&
      this.handForHandResolve !== null &&
      this.isBetweenHands() &&
      this.terminalBoundaryPendingGenerations.size === 0 &&
      !this.hasSettlementInFlight() &&
      this.postHandTasksPromise === null;
    if (
      !this.claimedTournamentMovePauseOwners.has(ownerId) ||
      (!livePhysicalBoundary && !stoppedQuarantine)
    ) {
      throw new Error('tournament move source boundary is not physically owned');
    }

    if (this.tournamentMoveOperationByOwner.has(ownerId)) {
      throw new Error('tournament move source owner already has an operation in flight');
    }

    const f06Guard = this.f06StoppedMovementGuards.get(ownerId);
    f06Guard?.();
    const result = (async () => {
      if (this.f06MovementAdmission && stoppedQuarantine) {
        // This await belongs to the same tracked move barrier as the original
        // mover. Unknown custody leaves its UUID pending and performs no move.
        await this.f06MovementAdmission.revalidate();
        this.assertF06MovementOwner(true);
      }
      return operation();
    })();
    const barrier = result.then(
      () => undefined,
      () => undefined
    );
    this.tournamentMoveOperations.add(barrier);
    this.tournamentMoveOperationByOwner.set(ownerId, barrier);
    if (stoppedQuarantine && (this.f06MovementAdmission || f06Guard)) {
      this.f06StoppedMoveOperations.add(barrier);
    }
    this.notifyBoundaryPauseWaiters();
    try {
      const value = await result;
      if (this.f06MovementAdmission) this.assertF06MovementOwner(stoppedQuarantine);
      f06Guard?.();
      return value;
    } finally {
      this.tournamentMoveOperations.delete(barrier);
      this.f06StoppedMoveOperations.delete(barrier);
      if (this.tournamentMoveOperationByOwner.get(ownerId) === barrier) {
        this.tournamentMoveOperationByOwner.delete(ownerId);
      }
      this.notifyParkedPauseReadyIfDrained();
    }
  }

  /**
   * Parked at the physical gate with a tournament-move owner that no sweep has
   * claimed yet. The Manager reads this on the park edge and wakes its own
   * sweep, so the claim follows the park as an event instead of waiting for
   * whichever redrive the shared scheduler reaches next.
   */
  awaitsTournamentMoveClaim(): boolean {
    return (
      this.running &&
      this.handForHandResolve !== null &&
      [...this.tournamentMovePauseOwners].some(
        (owner) => !this.claimedTournamentMovePauseOwners.has(owner)
      )
    );
  }

  /** A replacement dealer may not cross an unresolved move outcome. */
  hasClaimedTournamentMoveBoundary(): boolean {
    return this.claimedTournamentMovePauseOwners.size > 0 || this.tournamentMoveOperations.size > 0;
  }

  /** True while this exact owner holds a tournament-move pause on this engine. */
  hasTournamentMovePauseOwner(ownerId: string): boolean {
    return this.tournamentMovePauseOwners.has(ownerId);
  }

  /**
   * True while the post-hand completion display is still playing on the felt
   * before the dealing loop reaches `awaitPauseGate()`. Overridden in Seating.
   */
  isInCompletionPresentationHold(): boolean {
    return false;
  }

  /** Read-only identity check for a physically completed owner handoff. */
  hasOnlyDrainedTournamentMoveOwner(ownerId: string): boolean {
    return (
      this.terminalTeardownComplete &&
      !this.running &&
      this.tournamentMoveOperations.size === 0 &&
      this.tournamentMoveOperationByOwner.size === 0 &&
      [...this.claimedTournamentMovePauseOwners].every((owner) => owner === ownerId) &&
      [...this.tournamentMovePauseOwners].every((owner) => owner === ownerId)
    );
  }

  /** Only a proven pre-commit refusal may call this terminal release. */
  releaseTerminalCloseoutPause(): void {
    this.terminalCloseoutPaused = false;
    this.notifyBoundaryPauseWaiters();
    if (
      this.tournamentMoveHoldsRelease() ||
      this.handForHandPaused ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.finalTableDealPaused
    ) {
      this.offerExistingPauseReadyEdge();
      return;
    }
    this.releasePauseGate();
  }

  /** Owners that forbid opening the next hand, including an operator hold. */
  protected isNextHandPaused(): boolean {
    return (
      this.adminPauseLock ||
      this.operatorFloorPaused ||
      this.maintenanceLock ||
      // Lightning 2.0 Phase 5: the Cluster's row says finish this hand and
      // start no other. Sits with the two locks above because it is polled
      // like them and, like them, no gate in this process releases it.
      this.dealingHaltLock ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.finalTableDealPaused ||
      this.terminalCloseoutPaused ||
      this.tournamentMovePauseOwners.size > 0 ||
      (this.handForHandPaused && this.holdBeforeNextHand)
    );
  }

  /**
   * A retained unstarted original may still start while the ONLY next-hand
   * owner is an unclaimed tournament move probe (2026-11-05, Sunday Deep
   * Stack Satellite 25). The probe can claim only at a between-hands boundary,
   * and a table carrying a retained original reaches that boundary only by
   * playing the original. Fencing the original for that probe killed the
   * table, the successor reclaimed the same original, the balancer probed
   * again, and the table never dealt. Every other owner, and any CLAIMED move
   * (whose seats may already be moving), still refuses the start.
   */
  protected isNextHandPausedOnlyByUnclaimedTournamentMove(): boolean {
    return (
      this.tournamentMovePauseOwners.size > 0 &&
      this.claimedTournamentMovePauseOwners.size === 0 &&
      !(
        this.adminPauseLock ||
        this.operatorFloorPaused ||
        this.maintenanceLock ||
        this.dealingHaltLock ||
        this.weeklyPayoutPauseOwners.size > 0 ||
        this.maintenancePaused ||
        this.finalTableDealPaused ||
        this.terminalCloseoutPaused ||
        (this.handForHandPaused && this.holdBeforeNextHand)
      )
    );
  }

  /** Drop an unstarted controller without a table, seat, stack or wallet write. */
  protected discardPreparedHandForPause(): boolean {
    if (!this.isNextHandPaused()) return false;
    this.f06HandStateClear?.();
    this.handController = null;
    this.currentHandDealtStacks.clear();
    if (this.handSpan) {
      try {
        this.handSpan.end();
      } catch {
        // Tracing can never keep a terminal boundary open.
      }
      this.handSpan = null;
    }
    this.shadowRecorder = null;
    this.terminalCloseoutDiscardedPreparedHand = true;
    this.notifyBoundaryPauseWaiters();
    return true;
  }

  /**
   * Write this table's presence FSM to engine_presence_parked so the next
   * boot (loadPresenceFromPark in start()) continues it rather than
   * resetting it. Called when the break is announced and when the loop
   * parks. Never throws; a miss costs exactly what every boot cost before.
   */
  private captureRetainedPresence(): ReturnType<DisconnectEngine['getFsmStatesForTable']> {
    // Before the first authoritative roster, another park/stop must retain the
    // exact inherited FSM. A newer live observation wins; the roster subsequently
    // filters inherited states by the captured original occupancy.
    return {
      ...this.inheritedStoppedTimeBankCustody?.disconnectStates,
      ...this.disconnectEngine.getFsmStatesForTable(this.tableId),
    };
  }

  protected captureParkedTimeBanks(): Record<string, ParkedTimeBank> {
    const saved: Record<string, ParkedTimeBank> = { ...this.parkedTimeBanks };
    for (const seat of this.seatedPlayers) {
      const bank = this.timeBankEngine.getPlayerBank(this.tableId, seat.user_id);
      const meta = this.timeBankMeta.get(seat.user_id);
      if (!bank) continue;
      if (!seat.occupancy_id || !meta || bank.isActive) {
        throw new Error('Initialized time bank cannot be checkpointed');
      }
      saved[seat.user_id] = {
        occupancyId: seat.occupancy_id,
        remainingSeconds: bank.remainingSeconds,
        usesRemaining: bank.usesRemaining,
        ...meta,
        // TimeBankEngine owns the live entitlement; metadata is only its accounting mirror.
        unlimitedActivations: bank.unlimitedActivations,
      };
    }
    return saved;
  }

  protected async readParkedTimeBanks(): Promise<void> {
    if (this.inheritedStoppedTimeBankCustody) {
      const original = this.inheritedStoppedTimeBankCustody;
      if (this.handCount > original.handNumber)
        throw new Error('Stopped time bank hand was superseded before adoption');
      this.handCount = original.handNumber;
      this.parkedTimeBanks = structuredClone(original.banks);
      return;
    }
    try {
      const banks = await this.retryStartRead('start_time_bank_restore', () =>
        loadTimeBanksFromPark(this.tableId, this.handCount)
      );
      if (this.lifecycleCanMutate()) this.parkedTimeBanks = banks;
    } catch (error) {
      reportError(error, 'ServerTableEngine.' + this.tableId + '.time_bank_restore');
      // Unknown is not an empty bank: do not seed another allowance after a failed read.
      throw error;
    }
  }

  /**
   * WHY THE RESTART GATE WOULD REFUSE THIS TABLE, or null when it would not.
   *
   * The gate itself is one boolean, and on 2026-09-18 that cost an hour. The
   * 02:55 break held with seventeen cash tables unparked; every one had
   * logged "Parked between hands", none had a presence-persist error, none
   * had a refused park write, and nothing anywhere said which of the three
   * durability conditions was false. The answer had to be reconstructed from
   * the database, the container log and the source at three in the morning.
   *
   * A gate that can refuse for four different reasons must say which one.
   * `isMaintenanceStateDurable` is now derived from this, so the number the
   * gate reads and the reason an operator reads can never disagree.
   */
  maintenanceDurabilityReason(): string | null {
    /* THE STOPPED-CUSTODY REFUSAL HAS THREE OUTCOMES, NOT TWO (2026-09-25).
       ────────────────────────────────────────────────────────────────────
       This used to answer one string, `stopped_bank_custody_unconfirmed`, for
       every terminal engine still holding a stopped time bank - and on
       2026-09-25 that was 137 of ~324 tables, holding the platform's restart
       certificate shut for 8 consecutive breaks.

       "Unconfirmed" conflated two different facts:

         · the bank is genuinely NOT on disk, so a restart would lose a
           player's time bank - which must refuse, exactly as
           `bank_park_write_incomplete` refuses; and
         · the bank IS on disk and what is unconfirmed is only this PROCESS's
           in-memory handoff to a replacement engine - a handoff that, for a
           terminal engine, no code path in this process can ever complete
           (see hasUnretiredStoppedTimeBankCustody). Answering "not yet" to a
           question whose true answer is "never" is CLAUDE.md 10.86 rule 1, and
           it is the same shape MaintenanceBreak bounded for the F06 class in
           #4909 after it held engine 8825af51 shut for 70 breaks.

       The cause is fixed in persistPresenceForRestart rather than papered over
       here: a terminal engine now WRITES the frozen custody it already holds,
       so `hasUnretiredStoppedTimeBankCustody` clears on its own arithmetic and
       its own evidence. No allow-list, no relaxed threshold, no gate passed
       over. What is left is naming the residue, and all three still refuse:
       `unwritten` is a real bank at stake, `unreadable` is "I could not tell",
       and the durable case returns no reason at all because there is nothing
       left to report. */
    // The census asks about unknown debits again (by id, exactly once each);
    // the answer lands before the next census reads this table.
    if (this.unresolvedTimeBankDebits.size > 0)
      this.detachTableWork(
        'resolveUnconfirmedTimeBankDebits',
        this.resolveUnconfirmedTimeBankDebits()
      );
    if (this.hasUnretiredStoppedTimeBankCustody()) {
      // Accounting still in flight is the one case we cannot even ASK about:
      // a debit whose outcome is unknown must not be frozen into a snapshot.
      if (
        this.timeBankAccountingUnconfirmed ||
        this.timeBankAccountingPending.size > 0 ||
        this.presenceSavePending > 0
      )
        return 'stopped_bank_custody_unreadable';
      return 'stopped_bank_custody_unwritten';
    }
    if (!this.maintenancePaused) return null;
    if (this.timeBankAccountingUnconfirmed) return 'accounting_unconfirmed';
    if (this.timeBankAccountingPending.size > 0) return 'accounting_pending';
    const hasBanks =
      Object.keys(this.parkedTimeBanks ?? {}).length > 0 ||
      this.seatedPlayers.some((seat) =>
        this.timeBankEngine.getPlayerBank(this.tableId, seat.user_id)
      );
    if (hasBanks && !this.parkedBankSaveComplete) return 'bank_park_write_incomplete';
    return null;
  }

  private timeBankCustodyFingerprint(banks: Record<string, ParkedTimeBank>): string {
    return JSON.stringify(Object.entries(banks).sort(([a], [b]) => a.localeCompare(b)));
  }

  /** Physical timer release is not authority to discard a stopped bank. */
  hasUnretiredStoppedTimeBankCustody(): boolean {
    if (
      !this.terminal ||
      this.stoppedTimeBankCustodyTransferred ||
      !(this.isTournamentTable() || this.engineLeaseScope === 'tournament')
    )
      return false;
    if (
      this.timeBankAccountingUnconfirmed ||
      this.timeBankAccountingPending.size > 0 ||
      this.presenceSavePending > 0
    )
      return true;
    const original = this.stoppedTimeBankCustody;
    if (original && this.stoppedTimeBankDurableReceipt?.capture === original) return false;
    if (!original)
      return (
        this.timeBankMeta.size > 0 ||
        Object.keys(this.parkedTimeBanks).length > 0 ||
        this.timeBankEngine.hasPlayerBanksForTable(this.tableId)
      );
    if (Object.keys(original.banks).length === 0) return false;
    return (
      this.acknowledgedTimeBankPark?.handNumber !== original.handNumber ||
      this.acknowledgedTimeBankPark.banks !== this.timeBankCustodyFingerprint(original.banks)
    );
  }

  /** Called only inside the owning manager CAS after exact durable receipt validation. */
  prepareStoppedTimeBankReceipt(
    transferId: string,
    tableId: string,
    tournamentId: string,
    generation: string,
    originalProof: unknown
  ): (() => void) | null {
    if (!this.hasUnretiredStoppedTimeBankCustody()) return () => undefined;
    const capture = this.stoppedTimeBankCustody;
    const physical = this.captureDrainedF06Identity(tableId, tournamentId, generation);
    if (
      !capture ||
      !transferId ||
      !physical?.bank_custody.stopped_capture ||
      custodyJSON(physical.bank_custody.stopped_capture) !== custodyJSON(originalProof)
    )
      return null;
    return () => {
      if (this.stoppedTimeBankCustody !== capture) throw new Error('Stopped bank custody changed');
      this.stoppedTimeBankDurableReceipt = Object.freeze({ transferId, capture });
    };
  }

  /** Synchronous, called only inside the owning map's replacement CAS. The
   * actual original object supplies balances; metadata never supplies defaults. */
  adoptStoppedTimeBankCustody(original: ServerTableEngineBase): boolean {
    const custody = original.stoppedTimeBankCustody;
    if (!custody) return !original.hasUnretiredStoppedTimeBankCustody();
    const originalLifecycle =
      original.f06TableLifecycle ?? original.f06MovementAdmission?.receipt.lifecycle ?? null;
    const lifecycle =
      this.f06TableLifecycle ?? this.f06MovementAdmission?.receipt.lifecycle ?? null;
    /*
     * A TEARDOWN THAT REPORTED A FAILURE STILL HANDS ITS BANKS ON (2026-10-01).
     *
     * GameServer.replaceTableEngine accepts a stop that rejected once the
     * original has released process ownership - "retaining the terminal
     * object would turn a diagnostic into a permanent outage" - and then asks
     * this method to carry the banks across. Requiring terminalTeardownComplete
     * here refused exactly that case: a stop can only reject with failures, and
     * a stop with failures never sets it. At 12:27Z a ten-second connect
     * timeout to the database failed one post-commit stack read and one
     * terminal snapshot flush on fifteen tournament tables at once; every
     * replacement was refused here and each table stalled until the next
     * process restart. What custody transfer needs is that the stop has
     * drained (no writer of the original can still run) and that the banks
     * were captured, which the guards below already prove; an unproven hand
     * outcome stays fenced by the F06 permit rows and the unresolved-
     * preparation check, not by this flag.
     */
    if (
      original.stoppedTimeBankCustodyTransferred ||
      !original.terminalTeardownDrained ||
      !original.hasReleasedProcessOwnership() ||
      original.timeBankAccountingUnconfirmed ||
      original.timeBankAccountingPending.size > 0 ||
      original.presenceSavePending > 0 ||
      original.hasUnresolvedF06Preparation() ||
      original.hasClaimedTournamentMoveBoundary() ||
      this.running ||
      this.terminal ||
      this.inheritedStoppedTimeBankCustody ||
      this.timeBankMeta.size > 0 ||
      this.timeBankEngine.hasPlayerBanksForTable(this.tableId) ||
      Object.keys(this.parkedTimeBanks).length > 0 ||
      this.tableId !== original.tableId ||
      this.engineLeaseScope !== original.engineLeaseScope ||
      this.engineLeaseGeneration !== original.engineLeaseGeneration ||
      this.engineLeaseTournamentId !== original.engineLeaseTournamentId ||
      (originalLifecycle !== null &&
        (!/^[1-9][0-9]{0,18}$/.test(originalLifecycle) ||
          (lifecycle !== null && lifecycle !== originalLifecycle))) ||
      (this.tableInfo !== null &&
        this.tableInfo.tournament_id !== original.tableInfo?.tournament_id) ||
      !this.engineLeaseAuthorityIsCurrent()
    )
      return false;
    // The replacement owns these exact banks before its first admission read.
    // Carry their original lifecycle inside the same CAS so an interrupted
    // startup cannot leave a stopped bank owner with an unreadable identity.
    if (originalLifecycle !== null) this.f06TableLifecycle = originalLifecycle;
    this.inheritedStoppedTimeBankCustody = custody;
    this.parkedTimeBanks = structuredClone(custody.banks);
    this.handCount = custody.handNumber;
    original.stoppedTimeBankCustodyTransferred = true;
    return true;
  }

  /** Only the existing confirmed-terminal table cleanup caller may end a
   * table session. An unknown debit remains held even when the game ended. */
  retireStoppedTimeBanksForClosedSession(): boolean {
    if (!this.hasUnretiredStoppedTimeBankCustody()) {
      this.releaseClosedTableHandMemory();
      return true;
    }
    if (
      !this.terminalTeardownComplete ||
      !this.stoppedTimeBankCustody ||
      this.timeBankAccountingUnconfirmed ||
      this.timeBankAccountingPending.size > 0 ||
      this.presenceSavePending > 0
    )
      return false;
    this.stoppedTimeBankCustodyTransferred = true;
    this.releaseClosedTableHandMemory();
    return true;
  }

  /** Existing restart gate must not discard initialized banks before their park write. */
  isMaintenanceStateDurable(): boolean {
    return this.maintenanceDurabilityReason() === null;
  }

  /**
   * MAKE A TERMINAL ENGINE'S STOPPED TIME BANK DURABLE (2026-09-25).
   *
   * A tournament table that breaks goes terminal, and at that fence
   * `stoppedTimeBankCustody` freezes every seated player's bank - already
   * past `cancelActiveForTable`, already past every pending accounting event,
   * already refused by `captureParkedTimeBanks` if any bank were active or
   * unrestorable. It is final, immutable, and exactly what a `'parked'`
   * capture would have produced.
   *
   * It was never written down. Every `persistPresenceForRestart('parked')`
   * call site is inside the dealing loop (`if (this.maintenancePaused) await
   * ...`), and a terminal engine has no dealing loop, so when the break's
   * fan-out calls `pauseForMaintenance` on it the only path it can take is
   * `'announced'` - and `'announced'` passes `timeBanks: undefined`, writes
   * `time_bank_snapshot: null`, and records no acknowledgement, because line
   * 6284 only sets `acknowledgedTimeBankPark` when `when === 'parked'`.
   *
   * So `hasUnretiredStoppedTimeBankCustody()` compared a null acknowledgement
   * against a real custody hand number and answered "unconfirmed" for ever.
   * On 2026-09-25 that was 137 tables, every one of them holding the restart
   * certificate shut, and it is why an engine 6 commits behind main could not
   * be replaced by the release that carried its own fix.
   *
   * The fix is the write, not an exemption. This persists the custody the
   * engine is already holding, at the custody's OWN hand number, in the shape
   * `loadTimeBanksFromPark(tableId, handCount)` reads back - so the bank is
   * genuinely recoverable by the next process, and the existing arithmetic in
   * `hasUnretiredStoppedTimeBankCustody()` then clears by itself. If the write
   * is refused the acknowledgement is not recorded and the gate stays shut:
   * a bank we could not persist is still a bank at stake (CLAUDE.md 10.86,
   * fail closed).
   *
   * Called from the `'announced'` path, which is the only park path a
   * terminal engine can reach, and (2026-09-26) from the owning manager's
   * stop through `persistStoppedTimeBankCustody`, on the same serialized
   * presence-save chain. A decline here (no custody, an unknown debit, a
   * live engine for this table) falls through to the behaviour this file
   * already had. Once the write is attempted it owns this park: only a
   * confirmed write records the acknowledgement, and a refused or unknown one
   * leaves the restart gate shut - a bank we could not persist is still a
   * bank at stake (10.86). See persistStoppedCustodyForRestart for why it no
   * longer falls through after an attempt.
   */
  private shouldPersistStoppedCustody(): boolean {
    const custody = this.stoppedTimeBankCustody;
    if (
      !this.terminal ||
      !custody ||
      this.stoppedTimeBankCustodyTransferred ||
      !this.hasUnretiredStoppedTimeBankCustody()
    )
      return false;
    // Never freeze an unknown debit into a snapshot, and never write while
    // another presence save for this table is still in flight.
    if (
      this.timeBankAccountingUnconfirmed ||
      this.timeBankAccountingPending.size > 0 ||
      this.presenceSavePending > 1
    )
      return false;
    // A live engine for this table is the authority on its park row; the
    // upsert is keyed on table_id and must never clobber a newer snapshot.
    // Same predicate captureDrainedF06Identity already uses for "I am alone".
    if (ServerTableEngineBase.liveEngines.has(this.tableId)) return false;
    return Number.isSafeInteger(custody.handNumber) && custody.handNumber >= 0;
  }

  /**
   * THE WRITE GOES OUT AS THE PROCESS, AND IT CANNOT CLOBBER (2026-09-26).
   *
   * This used to be `savePresenceAtPark` - an unconditional upsert sent with
   * this engine's own data authority, which is its tournament manager's lease
   * generation. The engines that hold stopped custody are exactly the ones
   * whose manager has just lost that lease, and the database fences every
   * request of a lease that is no longer current. On 2026-09-26 all 698 of
   * these writes in the sixteen minutes before the 08:55Z restart came back
   * `TOURNAMENT_MANAGER_FENCED`, `/health` showed 572 unwritten and 27 stuck,
   * the certificate stayed shut, and every stop of those managers failed
   * "retained time-bank custody" until the engine was restarted by hand.
   *
   * `parkStoppedTimeBankCustody` runs at the process root and calls
   * `fn_park_stopped_time_bank_custody`, which writes the custody only when
   * it cannot overwrite newer state and otherwise names its refusal. The
   * acknowledgement is recorded only for `parked`. Neither a refusal nor an
   * unknown answer falls through to the ordinary announcement: that upsert
   * writes `time_bank_snapshot: null` over whatever the row holds, so after a
   * refusal it would erase exactly the newer state the database just
   * protected, and after an unknown answer it could erase this very custody.
   * The custody already carries this table's presence, so a terminal engine
   * has nothing else to announce.
   */
  private async persistStoppedCustodyForRestart(generation: number): Promise<boolean> {
    const custody = this.stoppedTimeBankCustody;
    if (!custody) return false;
    const tournamentId = this.engineLeaseTournamentId ?? this.tableInfo?.tournament_id ?? null;
    if (!tournamentId) return false;
    const permit = this.f06CurrentPermit;
    const unstartedPermit = this.unstartedPermitAttestation(custody.handNumber);
    const outcome = await parkStoppedTimeBankCustody({
      tableId: this.tableId,
      tournamentId,
      generation: this.engineLeaseGeneration,
      handNumber: custody.handNumber,
      parkedAt: new Date().toISOString(),
      disconnectStates: structuredClone(custody.disconnectStates),
      timeBanks: structuredClone(custody.banks) as Record<string, ParkedTimeBank>,
      engineInstance: `${INSTANCE_ID}:stopped_custody`,
      unstartedPermit,
    });
    this.stoppedCustodyParkOutcome = outcome;
    // The database closed the never-started permit in the park's own
    // transaction; this engine's preparation is resolved exactly as it is
    // after cancelF06PreparedHand, and no longer holds the restart gate.
    if (
      outcome.status === 'parked' &&
      unstartedPermit !== null &&
      outcome.unstartedPermitReleased === unstartedPermit.permitId &&
      permit !== null &&
      this.f06CurrentPermit === permit
    ) {
      // A break holding this table as its stopped original reads which
      // permit was released (admitF06StoppedOriginalMovement).
      this.f06ParkReleasedPermit = Object.freeze({ ...permit.binding });
      this.f06CurrentPermit = null;
    }
    if (generation !== this.maintenanceCheckpointGeneration) return true;
    if (this.stoppedTimeBankCustody !== custody) return true;
    if (outcome.status !== 'parked') return true;
    this.acknowledgedTimeBankPark = {
      handNumber: custody.handNumber,
      banks: this.timeBankCustodyFingerprint(custody.banks),
    };
    return true;
  }

  /** The last answer a stopped-custody write got; diagnostics and tests only. */
  private stoppedCustodyParkOutcome: StoppedCustodyParkOutcome | null = null;

  /**
   * The one F06 permit this engine reserved above its custody and never
   * started, attested by id and hand number for the park to release. A
   * permit whose `start` ran (`attempted`) is never attested: that hand may
   * have been dealt, and the park must keep refusing over it. A permit that
   * never reached the database (`new`, `number_refused`) has no row to
   * release. Everything is checked against this engine's own lease identity
   * so a permit of another table or generation is never named.
   */
  private unstartedPermitAttestation(custodyHandNumber: number): UnstartedPermitAttestation | null {
    const permit = this.f06CurrentPermit;
    if (!permit) return null;
    const phase = permit.recoveryState();
    if (phase !== 'reserved' && phase !== 'unknown' && phase !== 'terminated') return null;
    const { binding } = permit;
    if (binding.table_id !== this.tableId) return null;
    if (
      this.engineLeaseGeneration === null ||
      binding.lease_generation.toLowerCase() !== this.engineLeaseGeneration.toLowerCase()
    )
      return null;
    if (
      this.engineLeaseTournamentId === null ||
      binding.tournament_id.toLowerCase() !== this.engineLeaseTournamentId.toLowerCase()
    )
      return null;
    const handNumber = Number(binding.hand_number);
    if (!Number.isSafeInteger(handNumber) || handNumber <= custodyHandNumber) return null;
    return { permitId: binding.permit_id, handNumber };
  }

  /**
   * A MANAGER'S STOP WRITES THE BANK DOWN BEFORE IT ASKS WHETHER IT IS
   * RETAINED (2026-09-26).
   *
   * The announcement is the only other place a terminal engine writes its
   * custody, and it comes once an hour. A tournament manager whose lease was
   * lost at :56 used to fail its stop "retained time-bank custody" every
   * retry for the next hour - quarantined, its tables stalled - even though
   * the one thing that stop was waiting for was a write this engine could
   * make at once. The owning manager's stop calls this after every engine has
   * stopped and before it reads `hasUnretiredStoppedTimeBankCustody()`.
   *
   * It is the announcement's write, serialized on the same presence-save
   * chain and gated by the same `shouldPersistStoppedCustody()`, so it never
   * runs beside another presence save for this table, never with an unknown
   * debit, never over a live engine for this table, and records its
   * acknowledgement only when the database confirms the custody is on disk.
   */
  async persistStoppedTimeBankCustody(): Promise<void> {
    // A debit whose answer was lost is asked again first, by its own id, so
    // the custody below is written once every debit it depends on is known.
    // Without this a single timeout kept this stop refused for ever.
    if (this.unresolvedTimeBankDebits.size > 0) await this.resolveUnconfirmedTimeBankDebits();
    if (!this.shouldPersistStoppedCustody()) return;
    this.presenceSavePending++;
    const generation = this.maintenanceCheckpointGeneration;
    const previous = this.presenceSave ?? Promise.resolve();
    let finish!: () => void;
    this.presenceSave = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await previous;
    try {
      if (generation !== this.maintenanceCheckpointGeneration) return;
      if (!this.shouldPersistStoppedCustody()) return;
      await this.persistStoppedCustodyForRestart(generation);
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.stopped_custody_persist');
    } finally {
      this.presenceSavePending--;
      finish();
    }
  }

  protected async persistPresenceForRestart(when: 'announced' | 'parked'): Promise<void> {
    this.presenceSavePending++;
    const generation = this.maintenanceCheckpointGeneration;
    const previous = this.presenceSave ?? Promise.resolve();
    let finish!: () => void;
    this.presenceSave = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // A slow announcement must not land after the final parked snapshot.
    await previous;
    try {
      if (generation !== this.maintenanceCheckpointGeneration) return;
      // ONLY the announcement path. A terminal engine can reach no other (every
      // 'parked' call site is inside the dealing loop it no longer has), and
      // this must never stand in for the 'parked' path's accounting work.
      //
      // The decision is SYNCHRONOUS on purpose. An `await` here, taken even
      // when this engine has no stopped custody, adds a microtask before the
      // ordinary write and changes the interleaving of a concurrent
      // announcement and park - which is pinned by ParkedTimeBank's "orders a
      // slow announcement before the final bank snapshot". A fix has no
      // business shifting the timing of the paths it is not fixing.
      if (when === 'announced' && this.shouldPersistStoppedCustody()) {
        if (await this.persistStoppedCustodyForRestart(generation)) return;
      }
      if (when === 'parked') {
        this.parkedBankSaveComplete = false;
        // Complete the real hand-boundary transition, including its accounting
        // event, before copying balances. Subtracting only in the snapshot lets
        // the old timer debit once and the restored engine debit it again.
        this.timeBankEngine.cancelActiveForTable(this.tableId);
        if (this.timeBankAccountingPending.size > 0) {
          await Promise.all(this.timeBankAccountingPending);
        }
        if (generation !== this.maintenanceCheckpointGeneration) return;
        /* ASK A LOST DEBIT AGAIN BEFORE REFUSING THE PARK (2026-10-02).
           At 07:53Z a debit's answer was lost in a database lock storm, this
           write threw, the census re-asked the debit by its id 400 ms later
           ("it had committed") - and nothing ever wrote the park again, so
           the table held the 07:55 restart certificate shut until the pause
           safety timeout. The stopped-custody writer already re-asks first
           (persistStoppedTimeBankCustody); the parked writer does the same.
           The same id answers from its receipt, so this never charges twice;
           a debit that is still unknown keeps the refusal below. */
        if (this.timeBankAccountingUnconfirmed && this.unresolvedTimeBankDebits.size > 0) {
          await this.resolveUnconfirmedTimeBankDebits();
          if (generation !== this.maintenanceCheckpointGeneration) return;
        }
        if (this.timeBankAccountingUnconfirmed) {
          throw new Error('Time bank accounting outcome is unconfirmed');
        }
      }
      const states = this.captureRetainedPresence();
      const timeBanks = when === 'parked' ? this.captureParkedTimeBanks() : undefined;
      const bankHandNumber = this.handCount;
      if (Object.keys(states).length === 0 && !Object.keys(timeBanks ?? {}).length) {
        // captureParkedTimeBanks refuses an initialized but unrestorable bank.
        // Only a genuinely empty checkpoint can be complete without a write.
        if (when === 'parked') this.parkedBankSaveComplete = true;
        return;
      }
      const write = () =>
        savePresenceAtPark({
          tableId: this.tableId,
          disconnectStates: states,
          engineInstance: `${INSTANCE_ID}:${when}`,
          handNumber: bankHandNumber,
          timeBanks,
        });
      let saved = await write();
      if (
        !saved &&
        when === 'parked' &&
        this.maintenancePaused &&
        generation === this.maintenanceCheckpointGeneration
      ) {
        // One more try, five seconds on. A single refused write during the
        // break's own burst of parks must not decide the restart for the
        // whole platform; a second refusal leaves the gate shut, as it did.
        await new Promise<void>((resolve) => setTimeout(resolve, this.parkWriteRetryMs));
        if (this.maintenancePaused && generation === this.maintenanceCheckpointGeneration)
          saved = await write();
      }
      if (when === 'parked' && generation === this.maintenanceCheckpointGeneration) {
        this.parkedBankSaveComplete = saved;
        this.acknowledgedTimeBankPark = saved
          ? {
              handNumber: bankHandNumber,
              banks: this.timeBankCustodyFingerprint(timeBanks ?? {}),
            }
          : null;
      }
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.presence_persist');
    } finally {
      this.presenceSavePending--;
      finish();
    }
  }

  /**
   * Send this player the engine's current pre-action (or its absence) as a
   * private frame. Called on every PreActionEngine event and on RESYNC.
   */
  protected pushPreActionToPlayer(userId: string, extra?: { reason: string }): void {
    if (!this.hub || !userId) return;
    const entry = this.preActionEngine.getPreAction(this.tableId, userId);
    this.hub.sendToUser(this.tableId, userId, {
      kind: 'pre_action',
      hand_number: this.handCount,
      action: entry?.action ?? null,
      to_call_at_set: entry?.toCallAtSet ?? null,
      ...(extra ?? {}),
    });
  }

  /** RESYNC / reconnect: re-send the engine's pre-action for this player. */
  public rePushPreAction(userId: string): void {
    // Authoritative: a reconnecting bar takes the engine's copy as it stands,
    // armed or not. The reason lets the client tell this "nothing armed" from
    // one it should hold through an execution beat.
    this.pushPreActionToPlayer(userId, { reason: 'resync' });
  }

  pauseForWeeklyPayout(owner: string): void {
    if (!owner || owner.length > 512) throw new Error('weekly_payout_owner_invalid');
    this.weeklyPayoutPauseOwners.add(owner);
    this.holdBeforeNextHand = true;
    if (this.pausedSinceMs === 0) this.pausedSinceMs = Date.now();
    // Wake the original idle sleeper so a late-adopted empty table reaches
    // its real pause gate without spending the financial admission reserve.
    this.waitForPlayersWake?.();
  }

  /** The DB-relative 04:00 edge freezes the current hand without replacing it. */
  engageWeeklyPayoutHandPause(owner: string): void {
    if (!this.weeklyPayoutPauseOwners.has(owner))
      throw new Error('weekly_payout_owner_unannounced');
    if (!this.weeklyHandPause.held()) this.weeklyHandPausedAt = Date.now();
    this.weeklyHandPause.hold(owner);
    this.weeklyHandTimers.hold(owner);
    this.preciseTimer.pauseForWeeklyPayout(this.tableId, owner);
    deadlineScheduler.pauseForWeeklyPayout(this.tableId, owner, 'timer_countdown:');
    this.timeBankEngine.pauseForWeeklyPayout(this.tableId, owner);
    this.disconnectEngine.pauseForWeeklyPayout(this.tableId, owner);
    this.insuranceEngine.pauseForWeeklyPayout(this.tableId, owner);
    this.runItTwiceEngine.pauseForWeeklyPayout(this.tableId, owner);
    this.handController?.pauseForWeeklyPayout(owner);
    this.observeWeeklyPayoutDrain();
  }

  resumeFromWeeklyPayout(owner: string): void {
    if (!this.weeklyPayoutPauseOwners.has(owner)) return;
    if (this.maintenancePaused && this.weeklyHandPause.held()) {
      this.deferredWeeklyPayoutReleases.add(owner);
      return;
    }
    this.deferredWeeklyPayoutReleases.delete(owner);
    if (!this.weeklyPayoutPauseOwners.delete(owner)) return;
    this.handController?.resumeFromWeeklyPayout(owner);
    this.insuranceEngine.resumeFromWeeklyPayout(this.tableId, owner);
    this.runItTwiceEngine.resumeFromWeeklyPayout(this.tableId, owner);
    this.timeBankEngine.resumeFromWeeklyPayout(this.tableId, owner);
    this.disconnectEngine.resumeFromWeeklyPayout(this.tableId, owner);
    this.preciseTimer.resumeFromWeeklyPayout(this.tableId, owner);
    if (this.weeklyPayoutPauseOwners.size === 0 && this.weeklyHandPause.held()) {
      const elapsed = Math.max(0, Date.now() - this.weeklyHandPausedAt);
      this.weeklyHandPausedTotalMs = (this.weeklyHandPausedTotalMs ?? 0) + elapsed;
      if (this.playerTurnStartTime > 0) this.playerTurnStartTime += elapsed;
      for (const [seat, deadline] of this.pineappleDiscardDeadlines)
        this.pineappleDiscardDeadlines.set(seat, deadline + elapsed);
      this.weeklyHandPausedAt = 0;
      this.markProgress();
    }
    this.weeklyHandTimers.release(owner);
    this.weeklyHandPause.release(owner);
    deadlineScheduler.resumeFromWeeklyPayout(this.tableId, owner, 'timer_countdown:');
    if (this.weeklyPayoutPauseOwners.size === 0 && this.running)
      void this.broadcastCurrentState().catch((error) =>
        reportError(error, 'ServerTableEngine.weekly_payout_resume_state_failed')
      );
    if (
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.handForHandPaused ||
      this.finalTableDealPaused ||
      this.terminalCloseoutPaused ||
      this.tournamentMoveHoldsRelease()
    ) {
      // The remaining independent authority starts its own pause-age budget.
      if (this.pausedSinceMs !== 0) this.pausedSinceMs = Date.now();
      this.offerExistingPauseReadyEdge();
      return;
    }
    this.releasePauseGate();
  }

  isParkedForWeeklyPayout(owner: string): boolean {
    return (
      this.running &&
      !this.terminal &&
      this.engineLeaseAuthorityIsCurrent() &&
      this.weeklyPayoutPauseOwners.has(owner) &&
      this.weeklyHandPause.stable(owner) &&
      !this.hasWeeklyPayoutMutationInFlight() &&
      !this.hasUnresolvedF06Preparation() &&
      this.preciseTimer.isParkedForWeeklyPayout(this.tableId, owner) &&
      deadlineScheduler.isParkedForWeeklyPayout(this.tableId, owner, 'timer_countdown:') &&
      this.timeBankEngine.isParkedForWeeklyPayout(this.tableId, owner) &&
      this.disconnectEngine.isParkedForWeeklyPayout(this.tableId, owner) &&
      this.insuranceEngine.isParkedForWeeklyPayout(this.tableId, owner) &&
      this.runItTwiceEngine.isParkedForWeeklyPayout(this.tableId, owner) &&
      ((this.handForHandResolve !== null && this.isBetweenHands()) ||
        (this.handController !== null &&
          (this.weeklyPayoutStartedController === this.handController ||
            this.retainedPreparedOriginalController === this.handController) &&
          this.handController.isParkedForWeeklyPayout(owner)))
    );
  }

  hasWeeklyPayoutMutationInFlight(): boolean {
    return (
      this.weeklyHandPause.pending() ||
      this.preparedOriginalRetentionUnconfirmed ||
      (this.handContinuation?.isUnretained() ?? false) ||
      this.terminalBoundaryPersistenceFailed ||
      this.hasSettlementInFlight() ||
      this.postHandTasksPromise !== null ||
      this.weeklyPayoutOriginalWork.size > 0 ||
      this.timeBankAccountingPending.size > 0 ||
      this.timeBankAccountingUnconfirmed ||
      this.entryHoldWriteChains.size > 0 ||
      this.readContinuationTasks.size > 0 ||
      this.tournamentMoveOperations.size > 0 ||
      this.snapshotFlushPromise !== null
    );
  }

  protected notifyParkedPauseReadyIfDrained(): void {
    this.notifyBoundaryPauseWaiters();
    if (
      this.running &&
      this.handForHandResolve !== null &&
      !this.hasWeeklyPayoutMutationInFlight()
    ) {
      this.offerExistingPauseReadyEdge();
    }
  }

  protected trackWeeklyPayoutOriginalWork(work: Promise<unknown>): void {
    const release = this.weeklyHandPause.enterMutation();
    this.weeklyPayoutOriginalWork.add(work);
    const finish = () => {
      this.weeklyPayoutOriginalWork.delete(work);
      release?.();
      this.notifyParkedPauseReadyIfDrained();
      if (this.weeklyHandPause.held()) this.observeWeeklyPayoutDrain();
    };
    void work.then(finish).catch(finish);
  }

  /** Join the already admitted writers once, to a fixed point. No payer,
   * replay, polling timer or new side effect runs from this observer.
   */
  private observeWeeklyPayoutDrain(): void {
    if (this.weeklyPayoutDrain || !this.weeklyHandPause.held()) return;
    const run = async () => {
      let previous = new Set<Promise<unknown>>();
      for (;;) {
        const pending = new Set<Promise<unknown>>([
          ...this.weeklyPayoutOriginalWork,
          ...this.settlementInFlight,
          ...this.timeBankAccountingPending,
          ...this.entryHoldWriteChains.values(),
          ...this.readContinuationTasks,
          ...this.tournamentMoveOperations,
          ...(this.postHandTasksPromise ? [this.postHandTasksPromise] : []),
          ...(this.snapshotFlushPromise ? [this.snapshotFlushPromise] : []),
        ]);
        if (pending.size === 0 || [...pending].every((work) => previous.has(work))) break;
        previous = pending;
        await Promise.allSettled(pending);
      }
    };
    const original = run().finally(() => {
      if (this.weeklyPayoutDrain === original) this.weeklyPayoutDrain = null;
      if (this.weeklyHandPause.held())
        for (const listener of this.weeklyPayoutBoundaryListeners) listener();
    });
    this.weeklyPayoutDrain = original;
  }

  onWeeklyPayoutBoundary(listener: () => void): () => void {
    this.weeklyPayoutBoundaryListeners.add(listener);
    return () => this.weeklyPayoutBoundaryListeners.delete(listener);
  }

  /** Keep original async call stacks parked on both success and failure.
   * A rejected worker/read must not enter a catch-path fallback during money.
   */
  protected async weeklyPayoutContinuation<T>(work: T | PromiseLike<T>): Promise<T> {
    let result: T;
    try {
      result = await work;
    } catch (error) {
      if (!(await this.weeklyHandPause.checkpoint()))
        throw new Error('weekly_payout_original_hand_stopped');
      throw error;
    }
    if (!(await this.weeklyHandPause.checkpoint()))
      throw new Error('weekly_payout_original_hand_stopped');
    return result;
  }

  protected setHandTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout> {
    return this.weeklyHandTimers.set(callback, ms);
  }

  protected sleepHand(ms: number): Promise<void> {
    return this.weeklyHandTimers.sleep(ms);
  }

  /** One pending current intent per input/seat, released by the same barrier.
   * Presence remains observable while reconnect/horse ownership cannot re-arm
   * or replace an in-hand decision during the money phase.
   */
  protected deferWeeklyPayoutInput(
    key: string,
    controller: HandController | null,
    work: () => void
  ): boolean {
    if (!this.weeklyHandPause.held()) return false;
    const pending = (this.weeklyPayoutDeferredInputs ??= new Map());
    const existing = pending.has(key);
    pending.set(key, { controller, work });
    if (!existing)
      void this.weeklyHandPause
        .checkpoint()
        .then((current) => {
          const input = pending.get(key);
          pending.delete(key);
          if (
            current &&
            input &&
            this.handController === input.controller &&
            this.lifecycleCanMutate()
          )
            input.work();
        })
        .catch((error) =>
          reportError(error, 'ServerTableEngine.weekly_payout_input_resume_failed')
        );
    return true;
  }

  /** Captured async decision clocks exclude only this hand owner's held time. */
  protected weeklyPayoutAppliedPauseMilliseconds(): number {
    return this.weeklyHandPausedTotalMs;
  }

  protected weeklyPayoutPausedMilliseconds(): number {
    return (
      (this.weeklyHandPausedTotalMs ?? 0) +
      (this.weeklyHandPause.held() ? Math.max(0, Date.now() - this.weeklyHandPausedAt) : 0)
    );
  }

  protected clearHandTimeout(timer: ReturnType<typeof setTimeout> | null | undefined): void {
    this.weeklyHandTimers.clear(timer);
  }

  /** Lift the maintenance break. Leaves any hand-for-hand pause in place. */
  resumeFromMaintenance(): void {
    this.maintenanceCheckpointGeneration++;
    this.maintenancePaused = false;
    for (const owner of [...this.deferredWeeklyPayoutReleases]) this.resumeFromWeeklyPayout(owner);
    if (
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.tournamentMoveHoldsRelease() ||
      this.handForHandPaused ||
      this.finalTableDealPaused ||
      this.terminalCloseoutPaused
    ) {
      /**
       * THE BREAK'S MINUTES ARE NOT CHARGED TO WHOEVER HOLDS THE TABLE NEXT
       * (2026-10-02). `pausedSinceMs` was stamped at the :53 announcement and
       * survives this early return, so the authority still holding the table -
       * a tournament break waiting on the thaw, hand-for-hand - inherited the
       * whole maintenance hold against GameServer.MAX_HEALTHY_PAUSE_MS. At
       * 16:03 on 2026-10-02 that hold was already ten minutes, so a tournament
       * table resumed by the break and still parked by its own event read as
       * "paused too long" the moment the break let go. Its own pause is judged
       * from here, on its own budget.
       */
      if (this.pausedSinceMs !== 0) this.pausedSinceMs = Date.now();
      // The original waiter does not re-enter its gate when this owner exits.
      this.offerExistingPauseReadyEdge();
      return;
    }
    this.releasePauseGate();
  }

  /** Lift only the final-table-deal authority. Other pause owners remain. */
  resumeFromFinalTableDeal(): void {
    this.finalTableDealPaused = false;
    if (
      this.tournamentMoveHoldsRelease() ||
      this.handForHandPaused ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.terminalCloseoutPaused
    ) {
      this.offerExistingPauseReadyEdge();
      return;
    }
    this.releasePauseGate();
  }

  /**
   * True only after the deal authority has actually parked this running
   * engine between hands. Merely observing `handController === null` is not
   * enough because the dealing loop may already be opening the next hand.
   */
  isParkedForFinalTableDeal(): boolean {
    return (
      this.running &&
      this.finalTableDealPaused &&
      this.handForHandResolve !== null &&
      !this.hasSettlementInFlight() &&
      this.isBetweenHands()
    );
  }

  /** True while the scheduled maintenance break is holding this table. */
  isMaintenancePaused(): boolean {
    return this.maintenancePaused;
  }

  /**
   * True while an operator's floor hold (ca_operator_floor_hold), read
   * successfully, is holding this table (2026-10-12). Asked by the dark
   * tournament rebuild, which must respect a hold an operator placed and must
   * not mistake an unreadable floor for one.
   */
  isHeldByOperatorFloor(): boolean {
    return this.operatorFloorPaused && this.operatorFloorHoldRead;
  }

  /**
   * Is this table stopped where stopping it is safe — between hands?
   *
   * `isWaitingForHandForHand()` is nearly this, and was the first thing the
   * maintenance break's restart gate used, but it is true only for a table
   * that reached the gate from the DEALING loop. A table below
   * minPlayersToDeal sits in the start-up wait loop instead and now parks
   * there too, so the gate needs a test that accepts both. Without this the
   * restart gate never opened at all on a fleet with any quiet table on it.
   */
  isParkedBetweenHands(): boolean {
    return this.handForHandResolve !== null || !this.running;
  }

  /** Shared by both resume paths: wake the loop sitting on the gate. */
  private releasePauseGate(): void {
    if (this.running && this.f06MovementAdmission) return;
    /**
     * ── THE PROGRESS CLOCK IS THAWED, NOT BURNED (2026-09-05) ──────────────
     *
     * CLAUDE.md §13 rule 4: "Deadlines are thawed, not burned. If you add a
     * wall-clock deadline a player can lose to, add it to fn_thaw_platform in
     * the same PR, or a five-minute break silently eats it."
     *
     * `lastProgressAtMs` is exactly such a deadline and it was never thawed.
     * It keeps running while a table is deliberately parked, so at :00 every
     * table on the fleet stops being `paused` — which is what excludes it from
     * the stall predicate — and reappears already carrying the whole break as
     * "no progress". Not a climb; a jump, from invisible to five minutes stale
     * in one tick.
     *
     * MEASURED over 24 hours on 2026-09-05, from Prometheus:
     *
     *   the twelve largest stall spikes ALL fell between HH:00:07 and HH:00:37
     *   peak 120 tables at 18:00:22, the instant poker_paused_tables went 343 -> 0
     *   49.5% of ALL stalled table-seconds in the day sat in minute :00
     *   55.4% in :00-:03
     *   first-observed stall values cluster hard at 433-446s - one break plus
     *     the in-break restart, arriving whole
     *
     * Downstream that lie was expensive: it fed `poker_stalled_tables`, and
     * through it `liveness`, and sp-autoheal restarted production five times
     * in one day on the strength of it. Fixing the liveness rule stopped the
     * restarts (see engineLiveness.test.ts); this stops the false reading that
     * caused them.
     *
     * It belongs HERE rather than in either caller because both resume paths -
     * `resumeFromMaintenance()` and `resumeDealing()` - funnel through this
     * gate, so one line covers the maintenance break and hand-for-hand alike,
     * and any third pause authority added later inherits it for free.
     *
     * This is not "hiding" a stall. The table has been parked ON PURPOSE and
     * every second of that is already published as `poker_paused_tables`. The
     * clock measures time a table should have been dealing and was not; time
     * it was told not to deal is not that.
     *
     * ── ...BUT ONLY FOR A TABLE THAT ACTUALLY PARKED (2026-09-18) ──────────
     *
     * The credit above was unconditional, and a resume reaches EVERY engine:
     * MaintenanceBreak.resumeEveryEngine() calls resumeFromMaintenance() on
     * the whole fleet by design (skipping one strands it), and a tournament
     * break calls resumeDealing() on every table of its event. So a table
     * whose loop never reached this gate - one frozen mid-hand, or frozen on
     * a database round trip between hands - was handed the same credit as one
     * that stopped when it was told to. Its stall clock was reset to zero, and
     * `markProgress()` zeroes `watchdogTrips` with it, so the turn watchdog's
     * two-trip escalation restarted from nothing at the same moment.
     *
     * Once an hour, every hour, a frozen table was vouched for by a break it
     * had never joined.
     *
     * MEASURED IN PRODUCTION, 2026-09-18 16:25:03Z, from /health:
     *
     *   20 stalled tables sampled, 2-5 dealable seats each, none `paused`
     *   loop phases frozen 1,000s - 21,606s (to 6 hours) in ONE phase
     *   phases whose measured p90 is 0.1-0.6s: load_next_hand_inputs,
     *     refresh_blinds, settlement_post_commit_obligations
     *   msSinceProgress on all twenty: 1,420-1,430s - i.e. every one of them
     *     reset within the same second, 16:01-16:02, the break's resume
     *   re-polled 45s later: zero hands, zero phase change, msSinceProgress
     *     +45.3s - nothing else on the platform marks these tables alive
     *
     * The distinction this restores is the one this file already makes twice
     * over: `isPausedByDesign()` is a raised flag, `isParkedByDesign()` is a
     * pause that has TAKEN EFFECT, and the readers that decide whether to
     * intervene ask the second question (see the field comment on
     * isParkedByDesign, and the zombie reaper in GameServer). The clock credit
     * was the one intervention-shaped reader still asking the first.
     *
     * `handForHandResolve` is that fact and nothing weaker: it is non-null
     * only while the dealing loop is suspended inside awaitPauseGate's
     * promise, which the loop can only reach between hands and only because a
     * pause authority told it to stop. Being merely `isBetweenHands()` is not
     * enough - three of the twenty frozen tables above were between hands,
     * stuck on the database call that loads the next one.
     *
     * A healthy table loses nothing. Mid-hand it is marking progress on every
     * action and its clock is already fresh; parked, it takes the credit
     * exactly as before. The one uncovered case is the microtask between the
     * pause safety timeout resolving and the loop re-entering the gate: a
     * resume landing in that gap costs the table one cycle of reading its
     * true stall time. Against a 480s timer and an hourly resume that is a
     * price worth paying to stop vouching for the dead.
     */
    if (this.handForHandResolve !== null) this.markProgress();
    this.pausedSinceMs = 0;
    this.lastPauseAlarmAtMs = 0;
    this.pauseMaxWaitMs = null;
    this.pauseRequiresExplicitResume = false;
    this.holdBeforeNextHand = false;
    // Bible V8 §3.1: Table FSM, paused to running, and only when NOTHING
    // forbids the next hand. This used to name two of the polled owners
    // (admin pause, maintenance lock) and miss the third: a maintenance break
    // lifting over a Cluster-halted table relabelled it 'running' while it was
    // still parked at the halt gate. isNextHandPaused() is the one list of
    // every owner; the owner being released has already cleared its own flag
    // and `holdBeforeNextHand` above, so it cannot hold the edge closed itself.
    if (this.tableFSM.state === 'paused' && !this.isNextHandPaused()) {
      this.tableFSM.transition('running');
    }
    this.releasePendingPauseWait();
  }

  /** Resolve one parked dealing loop and retire its now-obsolete timeout. */
  private releasePendingPauseWait(): void {
    if (this.pauseGateTimer) {
      clearTimeout(this.pauseGateTimer);
      this.pauseGateTimer = null;
    }
    if (!this.handForHandResolve) return;
    const resolve = this.handForHandResolve;
    this.handForHandResolve = null;
    resolve();
  }

  /**
   * True while an `untilResumed` pause is still unreleased by the authority
   * that armed it.
   *
   * `pauseRequiresExplicitResume` is raised by `pauseAfterHand(..., {
   * untilResumed: true })` and by nothing else, and every caller of that shape
   * is a tournament manager arming its own break or day-end hold. So this is
   * exactly the question "does that manager still owe this table a release?" -
   * raised by the arm, lowered by `resumeDealing()`, and readable by the
   * manager at the table's own park edge.
   */
  requiresExplicitPauseResume(): boolean {
    return this.handForHandPaused && this.pauseRequiresExplicitResume;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A MOVE THAT CAN NEVER CLAIM DOES NOT OUTLAST THE LAST REAL PAUSE (2026-11-05)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Does a tournament-move owner still hold this table against a release?
   *
   * A move owner holds the gate so its sweep can CLAIM the table at a
   * between-hands boundary. A table carrying a retained, never-started
   * original (`retainedPreparedOriginalController`) is not between hands and
   * reaches that boundary only by playing the original, so an UNCLAIMED owner
   * on it can never claim. #9562 already lets the original start past such an
   * owner - but only when the pre-start loop re-evaluates, and that loop is
   * suspended inside awaitPauseGate. Every release path (`resumeDealing`,
   * `resumeFromMaintenance`, ...) treated the unclaimable owner as a live
   * co-authority and deferred to it, so the gate never opened and nothing
   * re-evaluated. The move waited for the hand; the hand waited for the move.
   *
   * Measured 2026-11-05, Union Mystery Bounty (PLO5) 7576aeb1, table
   * 41d47e9d: hand #55561914 was prepared and retained at 22:52:04 as the
   * add-on drain armed its hold (its hand_history row is 23:12:34). The gap
   * balancer saw the table as "still in-hand" (`isBetweenHands()` is false
   * with a prepared controller) and re-fenced it every ~7s from 22:53 to
   * 23:08. The add-on minute, the :55 break, the freeze and the break end at
   * 23:05:00 each let go and each deferred to that fence. The four sibling
   * tables dealt at 23:05; this one sat until the 600s pause safety timeout
   * fired for the second time at 23:12:05, the gate re-entered, armed the 15s
   * unclaimed-move expiry, and the original finally played.
   *
   * So an unclaimed owner on a retained original does not count here; a
   * CLAIMED owner (its seats may already be moving) and every other authority
   * still do. Whichever pause is the last to let go now opens the gate, the
   * loop re-evaluates, the original plays, and the move claims the boundary
   * that hand produces.
   */
  private tournamentMoveHoldsRelease(): boolean {
    if (this.tournamentMovePauseOwners.size === 0) return false;
    if (this.claimedTournamentMovePauseOwners.size > 0) return true;
    return this.retainedPreparedOriginalController === null;
  }

  /** Hand-for-hand cannot consume another authority's existing park. */
  isHandForHandReleaseBlocked(): boolean {
    return (
      this.tournamentMoveHoldsRelease() ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.finalTableDealPaused ||
      this.terminalCloseoutPaused
    );
  }

  private offerExistingPauseReadyEdge(): void {
    if (!this.running || this.handForHandResolve === null) return;
    try {
      this.pauseReadyCallback?.(this.tableId);
    } catch (error) {
      reportError(error, 'ServerTableEngine.pause_ready_callback_failed', {
        tableId: this.tableId,
      });
    }
  }

  /** Resume dealing (all tables finished their hand-for-hand hand) */
  resumeDealing(): void {
    this.handForHandPaused = false;
    /**
     * THE CLAIM DIES WITH THE RELEASE (2026-09-28).
     *
     * `untilResumed` is not a pause, it is a CLAIM: "only the authority that
     * armed this may lift it", and awaitPauseGate's safety timeout honours it
     * by refusing to self-resume - ONCE, after which it nulls its own timer
     * and nothing re-arms it. The claim is load-bearing for the rest of the
     * engine's life, and it had exactly one writer able to lower it:
     * `releasePauseGate()` below, which the deferral underneath skips.
     *
     * So a break that released while ANY other authority co-held the table
     * dropped its own flag and walked away leaving the claim raised. Nothing
     * could lower it afterwards: `resumeFromBreak()` had already written
     * `onBreak = false` and early-returns on every later call, for the rest of
     * that event's life. The engine was left asserting that a manager would
     * come back for it when no manager ever would, with its last-resort
     * self-resume disabled on the strength of that assertion.
     *
     * Measured in production 2026-09-28: satellites b165b22f, 0e1d340e and
     * e8cc6c78 came off an expired break onto brand-new dealers (engine
     * restart 15:59:24Z, a fresh process), each table co-held by the qualifier
     * boundary `admitManagedTableEngine` arms for a cohort satellite.
     * `resumeDealing()` took this deferral on every one of them and the events
     * sat on "Parked between hands - waiting for the pause to lift..." for 14
     * to 18 hours with 2-4 dealable seats and `status = 'running'`.
     *
     * The claim is surrendered here, on the deferral path as well as on the
     * release path. What still holds the table is the co-authority's OWN flag,
     * checked immediately below, published by `isNextHandPaused()`, and
     * released by that authority through `releasePauseGate()` exactly as
     * before. The break gives back what the break took; it no longer speaks
     * for whoever is left holding the table.
     */
    this.pauseRequiresExplicitResume = false;
    // THE MAINTENANCE BREAK OUTRANKS HAND-FOR-HAND HERE. Hand-for-hand's
    // 500ms sync loop calls this the moment every table is waiting, which
    // during a break is immediately — and without this line it would deal a
    // hand inside the break and destroy the break's pause budget on the way
    // through. See the `maintenancePaused` field.
    if (this.isHandForHandReleaseBlocked()) {
      this.pausedSinceMs = this.pausedSinceMs || Date.now();
      return;
    }
    // Drops the extended pause budget granted for a break, so the next
    // hand-for-hand pause gets its own short safety window rather than
    // inheriting a multi-minute one.
    this.releasePauseGate();
  }

  /** Check if engine is currently waiting for hand-for-hand resume */
  isWaitingForHandForHand(): boolean {
    return this.handForHandPaused && this.handForHandResolve !== null;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE PARK. A PAUSED TABLE STOPS, WHATEVER IT WAS DOING (2026-08-27)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Dan: "AT THE :55 BREAK HAS STARTED, AND ALL HANDS FINISH. ONCE A TABLE HAS
   * FINISHED THE HAND, THEY STOP, AND DON'T RESTART UNTIL THE BREAK IS OVER."
   *
   * This block used to live INLINE in the dealing loop, immediately after
   * `await this.dealHand(...)`. That is the one place in the loop a table only
   * reaches when it actually dealt a hand, and every branch above it exits the
   * iteration with `continue`:
   *
   *   - `activePlayers.length < minPlayersToDeal()`  (sleep 3s, continue)
   *   - the spin-reveal hold                          (sleep <=1s, continue)
   *   - the mystery-bounty reveal gate                (sleep 250ms, continue)
   *   - the admin-pause / maintenance lock            (sleep 3s, continue)
   *
   * and the start-up wait loop hands control to the dealing loop without
   * passing it at all. So a table that was NOT mid-hand at :55 — one short a
   * player while the balancer moves somebody in, one holding for a spin wheel,
   * one that just filled — never parked. Two things followed, both wrong:
   *
   *   1. `isWaitingForHandForHand()` stayed false, so `areAllTablesParked()`
   *      was false, so the platform burned the whole LAST_HAND_GRACE_MS every
   *      single hour and logged "last hand did not land within 120s" for a
   *      table that had no hand in the air at all. Every break started two
   *      minutes late and ran two minutes past the hour.
   *
   *   2. Far worse: the instant that table got its players back — a balanced
   *      seat arriving, a wheel finishing — it went straight to `dealHand()`
   *      and played a full hand IN THE MIDDLE OF THE BREAK, only parking
   *      afterwards. That is precisely the thing the break exists to prevent.
   *
   * The gate is now a method and the loop awaits it at the TOP of every
   * iteration, before any of those branches and before the deal. A table with
   * cards in the air still finishes its hand first, because the loop cannot
   * come back around until `dealHand()` resolves — "all hands finish" and "no
   * new hand starts" are the same single check from here.
   *
   * The post-hand call site parks a table that just played a hand only AFTER
   * the hand-completion display and the hand-free broadcast (Dan 2026-11-06:
   * a break never starts in the middle of a hand). Parking the instant the
   * hand settled froze the felt on the hand's last action for the whole break.
   */
  protected async awaitPauseGate(): Promise<void> {
    // Either authority holds the gate; see the `maintenancePaused` field.
    if (
      (!this.handForHandPaused &&
        this.weeklyPayoutPauseOwners.size === 0 &&
        !this.maintenancePaused &&
        !this.finalTableDealPaused &&
        !this.terminalCloseoutPaused &&
        this.tournamentMovePauseOwners.size === 0) ||
      !this.running
    )
      return;
    // Mark the deliberate pause phase at the gate itself so no caller (such as
    // a break arriving right after startRestBlindRead) can leave loopPhase on
    // 'refresh_blinds' and pollute nextHandGap with a 5-minute break duration.
    this.setLoopPhase('parked_for_pause');
    // Bible V8 §3.1: Table FSM — running → paused. GUARDED: the FSM has no
    // waiting → paused edge, and this gate is now reachable from the idle
    // branches where the table sits in 'waiting'. An unguarded transition
    // logged a false "Invalid transition" to error reporting on every idle park.
    if (this.tableFSM.state === 'running') {
      this.tableFSM.transition('paused');
    }
    console.log(
      `[ServerTableEngine:${this.tableId}] Parked between hands - waiting for the pause to lift...`
    );
    await new Promise<void>((resolve) => {
      this.handForHandResolve = resolve;
      if (this.weeklyPayoutPauseOwners.size > 0) {
        for (const listener of this.weeklyPayoutBoundaryListeners) {
          try {
            listener();
          } catch (error) {
            reportError(error, 'ServerTableEngine.weekly_payout_boundary');
          }
        }
      }
      this.armUnclaimedTournamentMovePauseExpiry();
      this.notifyBoundaryPauseWaiters();
      /**
       * Safety timeout so a table can never wedge forever.
       *
       * Dan 2026-08-19: this was hard-coded to 120 seconds. A synchronized
       * break is five minutes measured from AFTER the last hand completes, so
       * every table silently self-resumed two minutes in and dealt through the
       * rest of the break. The budget now comes from whoever requested the
       * pause (pauseAfterHand), defaulting to the original two minutes for
       * hand-for-hand.
       */
      const maxWaitMs = this.pauseMaxWaitMs ?? 120000;
      const onSafetyTimeout = (): void => {
        if (this.handForHandResolve === resolve) {
          /**
           * THE BREAK IS NOT TIMED OUT FROM UNDER ITSELF (2026-10-06).
           *
           * A self-resume while the maintenance break still holds this table
           * cannot deal: every gate in both loops checks `maintenancePaused`
           * and parks again. All it can do is walk the loop out of the gate
           * and back - and that walk is what was condemning tables.
           *
           * An engine adopted after a release cutover is parked with
           * MaintenanceBreak.remainingParkBudgetMs(): the SCHEDULED end
           * (:00:00) plus 30s. After a cutover the break does not end on
           * schedule - it ends on the certified release (`break_ended_at`
           * 23:00:28.17 and 00:00:28.07 on 2026-10-05/06) and its resume waves
           * then run another 10.5s, to :00:38.5. So at :00:30 this timer let
           * every table still waiting for wave 2-7 out into a pass of the
           * start-up wait loop (roster read, Cluster halt read, add-ons,
           * sit-out eviction, idle seat moves - inside the freeze) on its way
           * back to the gate. A wave that landed during that pass found
           * `handForHandResolve === null`, so releasePauseGate() gave no
           * progress credit, and the table came off the break with its clock
           * still anchored at process boot (:55:4x), 280s+ "without
           * progress". The next zombie sweep killed and rebuilt it: 51 tables
           * at 23:00, 24 at 00:00, 30 at 02:00 - and none in any hour whose
           * break ended at or after :00:31, or had no cutover (tables parked
           * at :53 carry PARK_BUDGET_MS, which runs to :01).
           *
           * So while the break holds the table the timer re-arms instead of
           * firing. The break's own resume reaches every engine
           * (MaintenanceBreak.resumeEveryEngine) and credits a parked one.
           * Re-arming rather than retiring keeps the safety net in place for
           * whichever authority still holds the table after the break lets
           * go (resumeFromMaintenance defers to hand-for-hand and friends).
           */
          if ((this.maintenancePaused || this.weeklyPayoutPauseOwners.size > 0) && this.running) {
            this.pauseGateTimer = this.tableTimeout(
              'pause_gate_safety',
              onSafetyTimeout,
              maxWaitMs
            );
            (this.pauseGateTimer as { unref?: () => void }).unref?.();
            return;
          }
          if (
            this.f06MovementAdmission !== null ||
            this.pauseRequiresExplicitResume ||
            this.terminalCloseoutPaused ||
            this.claimedTournamentMovePauseOwners.size > 0 ||
            this.breakHeldTournamentMovePauseOwners.size > 0
          ) {
            // A synchronized break can outlast its initial drain estimate.
            // Only its manager can release that pause after all hands finish.
            // Terminal closeout is fail-closed. Its caller has its own bounded
            // wait, but this table stays fenced until that caller explicitly
            // proves the transaction did not commit and releases it.
            this.pauseGateTimer = null;
            return;
          }
          console.warn(
            `[ServerTableEngine:${this.tableId}] Pause safety timeout after ${Math.round(
              maxWaitMs / 1000
            )}s - resuming to avoid a wedged table`
          );
          this.pauseGateTimer = null;
          this.handForHandResolve = null;
          resolve();
        }
      };
      this.pauseGateTimer = this.tableTimeout('pause_gate_safety', onSafetyTimeout, maxWaitMs);
      // The break is minutes long and this timer is the only thing keeping a
      // reference; unref so a shutdown inside a break is not held open by it.
      (this.pauseGateTimer as { unref?: () => void }).unref?.();

      // Notify only after the wait authority and its escape deadline exist.
      // The manager may synchronously release the barrier when this is the
      // final table to park, so publishing before either line above would
      // create a lost-resume race.
      try {
        this.pauseReadyCallback?.(this.tableId);
      } catch (error) {
        reportError(error, 'ServerTableEngine.pause_ready_callback_failed', {
          tableId: this.tableId,
        });
      }
    });
    /**
     * THE CLOCK STARTS WHEN THE PARK ENDS, WHOEVER ENDED IT (2026-10-19).
     *
     * releasePauseGate() credits a parked table when an authority lifts the
     * gate. The gate has a second exit that never went through it: the safety
     * timeout above resolves the promise itself, and the loop came back
     * carrying a clock that had last moved before the park began - a table
     * told to stop for a five-minute break re-entered the loop reading five
     * minutes stale, the same instant-condemnation shape as the deal hold
     * (#7426) and the admin lock (waitOneAdminLockSlice).
     *
     * Stamped here, after the await, so it is earned by THIS loop returning
     * from the gate - never by a resume reaching a table that was frozen
     * somewhere else (the 2026-09-18 rule in releasePauseGate still holds:
     * a loop that never awaited the gate never reaches this line). From here
     * the table owes the 180 s clock exactly like any other.
     */
    if (this.lifecycleCanMutate()) this.markProgress();
  }

  /**
   * C19: is this table at a point where stopping it destroys nothing?
   *
   * True when the engine is already stopped, or when it has parked at the
   * hand-for-hand gate — which the deal loop only reaches BETWEEN hands. A
   * table that is drained has no cards in the air, no pot mid-settlement and
   * no player owed an action, so a shutdown can take it without abandoning a
   * hand.
   *
   * Deliberately public and deliberately narrow: `handController === null` is
   * nearly the same test, but it is briefly true during setup as well, and a
   * drain must not mistake "not started yet" for "finished cleanly".
   */
  isDrained(): boolean {
    return (
      !this.hasSettlementInFlight() &&
      this.postHandTasksPromise === null &&
      (!this.running || this.isWaitingForHandForHand())
    );
  }

  /**
   * Are there no cards in the air at this table right now?
   *
   * The mystery bounty phase may only open BETWEEN hands (Dan's sections 1-3):
   * a player who committed his stack while a knockout was worth a flat bounty
   * must not find, when the hand is scored, that it was worth a chest. That is
   * the information changing under a decision already made.
   *
   * `handController === null` is the whole test. It is also briefly true during
   * setup, before the first hand — which is harmless here and deliberately not
   * excluded: seeding a chest inventory before any hand has been dealt is the
   * safest moment there is, whereas `isDrained()` (which does exclude it) would
   * report a running table as busy forever and the phase would never open.
   */
  isBetweenHands(): boolean {
    return this.handController === null && !this.pendingOriginalContinuation;
  }

  /**
   * True while this table is stopped ON PURPOSE (hand-for-hand pause, or the
   * table FSM parked in 'paused'). The watchdog and the /health stall
   * detector must treat this as healthy: before this existed, a hand-for-hand
   * pause longer than the stall window read as a frozen table — the engine
   * killed and rebuilt it (losing the pause, so it dealt into hand-for-hand),
   * and /health flipped liveness to 'dead', which after three failed Docker
   * health probes restarted the ENTIRE engine over one legitimately paused
   * final-table bubble.
   */
  isPausedByDesign(): boolean {
    // THE MAINTENANCE BREAK IS A PAUSE BY DESIGN, AND FORGETTING THAT DEALT
    // 1204 HANDS INSIDE ONE (2026-09-02).
    //
    // #2537 split the break out of `pauseAfterHand` into its own authority so
    // hand-for-hand could not lift it. `pauseAfterHand` sets
    // `handForHandPaused`, which is what this predicate reads;
    // `pauseForMaintenance` deliberately does not. So the new authority was
    // wired into the new gate in the start-up loop and into nothing else, and
    // this predicate - the one the TURN loop actually consults
    // (ServerTableEngineTurns) - kept answering false all the way through a
    // break.
    //
    // Measured on the first armed break, 18:55-19:00: 1204 hands dealt,
    // against 0 in each of the two breaks on the build before it and 1299 in a
    // normal five minutes. The break had stopped stopping play.
    //
    // It also explains the hourly `watchdog_kill_rebuild` wave (#2651):
    // GameServer's `parkedOnPurpose` is this same predicate, so every table
    // held by a break looked like a stalled table to the watchdog, which
    // killed and rebuilt it.
    //
    // A table the maintenance break is holding is paused on purpose. That is
    // the whole meaning of this function, so it belongs here rather than at
    // each of the four call sites.
    //
    // ── A DEAL HOLD IS A PAUSE BY DESIGN TOO (2026-09-05) ────────────────
    //
    // `dealHoldUntilMs` is the third authority that stops a table on purpose,
    // and it was the only one this predicate did not know about. It is what
    // holds the first deal under a Spin reveal, and what holds a seat-first
    // tournament table between its seats selling and its advertised start.
    //
    // MEASURED on the live fleet, table row created -> tournament start_time:
    //   96e2d84f (5 Chip Spin PLO5)        2287s
    //   eadb2242 (NLH Heads-Up 50)         2212s
    //   d3b1c215 (50 Chip Deep Stack Spin) 3078s
    //
    // Through every one of those windows the table has two or more dealable
    // seats, is not `paused`, and its progress clock is running - so it reads
    // as stalled for up to fifty-one minutes while doing exactly what it was
    // told. A live poll of two such tables caught 56 stalled samples, and all
    // 56 had a dealing loop that had moved within the last two seconds. Not
    // one was wedged. That population is the whole of the long tail behind
    // "modal stalled count of 1", and it is the reason a third of the fleet's
    // tables logged at least one stall in twelve hours.
    //
    // Held, not broken - the same distinction the rest of this function
    // exists to make. The hold has a published deadline; when it expires the
    // table deals or it becomes a genuine stall, and either way the answer
    // arrives on its own.
    //
    // ── AND SO IS A CLUSTER'S HALT (Lightning 2.0 Phase 5, 2026-09-25) ──
    //
    // `dealingHaltLock` is a table stopped on purpose by an authority outside
    // this process, which is the whole meaning of this predicate. It was the
    // one next-hand owner missing from it.
    //
    // WHAT THE AUDIT CLAIMED AND WHAT IS ACTUALLY TRUE. The claim was that the
    // deploy-restart gate "requires every table parked" and so could not open
    // during a conversion. It is not so: MaintenanceBreak.unparkedTables()
    // asks `isBetweenHands()` - are there cards in the air - precisely because
    // `isPausedByDesign()` was once too loose for it (see the three-times-wrong
    // note there). A halted table between hands never held that gate shut.
    //
    // The gap it does close is the readers that DO ask this: GameServer's
    // zombie reaper via isParkedByDesign(), the drain's `atBoundary`, the turn
    // watchdog and /health. A table halted while its FSM is still 'waiting' -
    // the start-up wait loop, which now honours the halt - has no 'paused'
    // state to show them, so without this line it reads as a table that ought
    // to be dealing and is not. `pausedSinceMs` is deliberately NOT stamped
    // for a polled lock, so `msPaused()` stays 0 and MAX_HEALTHY_PAUSE_MS
    // cannot condemn a long conversion; the halt's own authority is the row,
    // and a table that keeps re-reading it is not wedged.
    //
    // It changes nothing mid-hand: isParkedByDesign()'s mid-hand branch names
    // only the fences a rebuild would lose, and the halt is not one of those -
    // `start()` re-reads the row, so a replacement comes up halted. A hand
    // that froze under a halt is still worked by the watchdog and still
    // reaped, exactly as the 2026-09-11 note below demands.
    return (
      this.handForHandPaused ||
      this.weeklyPayoutPauseOwners.size > 0 ||
      this.maintenancePaused ||
      this.finalTableDealPaused ||
      this.terminalCloseoutPaused ||
      this.dealingHaltLock ||
      this.operatorFloorPaused ||
      (this.tournamentMovePauseOwners.size > 0 && this.handForHandResolve !== null) ||
      this.dealHoldUntilMs > Date.now() ||
      this.tableFSM.state === 'paused'
    );
  }

  /**
   * A by-design pause that has TAKEN EFFECT - the question the table watchdog
   * and GameServer's zombie reaper ask before they stand down (2026-09-11).
   *
   * isPausedByDesign() goes true the moment an authority raises its flag, and
   * for what it was written for that is right: a parked table is not a stall.
   * But almost every authority is a "stop at the next hand boundary" fence,
   * raised on tables still playing a hand: the maintenance break at :53
   * (maintenancePaused, on EVERY table), the tournament's own synchronized
   * break at :55 and hand-for-hand (pauseAfterHand -> handForHandPaused, on
   * every table of the event), and a deal hold. None of them stops the turn
   * clock. Until the hand lands the table is PLAYING, and a hand that froze is
   * exactly as dead under one of those flags as without it.
   *
   * Both readers took the flag for the fact. The watchdog stood down for every
   * table still mid-hand when a flag went up, so a hand that lost its clock in
   * the last-hand window could not be rescued; the reaper exempted it for
   * MAX_HEALTHY_PAUSE_MS - ten minutes, longer than the whole break - so it
   * could not be reaped either. It never parked, and one table that never
   * parks keeps readyForRestart shut. On 2026-09-11 build 404948b3 froze
   * tournament tables mid-hand (#4225) and held 514, 526 and 523 of them
   * unparked through three countdowns: no certificate, no restart, and no way
   * for the fix to ship without an owner-approved exception.
   *
   * So: between hands every authority means what it says. Mid-hand, only a
   * fence a REBUILD WOULD LOSE still holds the table - the final-table deal,
   * the terminal closeout and an FSM 'paused' lock live on this engine alone.
   * The others survive a rebuild: MaintenanceBreak.adopt() parks every engine
   * created during the break, and TournamentManagerBase.
   * prepareManagedTableEngineForPlay() re-applies the tournament break, the
   * add-on break and hand-for-hand to a replacement before admitting it. So a
   * frozen hand under them is worked by the watchdog and reaped on its usual
   * clock, and its replacement arrives parked - the certificate is earned,
   * not waived.
   *
   * (First draft counted every non-maintenance authority at once, mid-hand
   * too. Review caught it: the :55 tournament break raises handForHandPaused
   * on every MTT table, so from :55 - the only minutes readyForRestart can
   * open - the draft shielded a frozen MTT hand again.)
   */
  isParkedByDesign(): boolean {
    if (this.weeklyHandPause.held()) return true;
    if (this.isBetweenHands()) return this.isPausedByDesign();
    return (
      this.finalTableDealPaused || this.terminalCloseoutPaused || this.tableFSM.state === 'paused'
    );
  }

  /**
   * WHO IS HOLDING THIS TABLE, BY NAME (2026-11-06). isPausedByDesign() is one
   * boolean, so /health could not tell a table held by its scheduled break
   * from one held for nine hours by a qualifier boundary that will never lift:
   * Satellite 25 had five such tables while stalledTableCount read 0. Every
   * raised authority is named here, in the same terms isPausedByDesign() reads.
   * Identification only; nothing decides on it except the /health stall census.
   */
  describePauseOwners(): string[] {
    const owners: string[] = [];
    if (this.maintenancePaused) owners.push('maintenance');
    if (this.finalTableDealPaused) owners.push('final_table_deal');
    if (this.weeklyPayoutPauseOwners.size > 0) owners.push('weekly_payout');
    if (this.dealingHaltLock) owners.push('dealing_halt');
    if (this.operatorFloorPaused) owners.push('operator_floor');
    if (this.dealHoldUntilMs > Date.now()) owners.push('deal_hold');
    if (this.tableFSM.state === 'paused') owners.push('fsm_paused');
    if (this.handForHandPaused) owners.push('hand_for_hand');
    if (this.terminalCloseoutPaused) owners.push('terminal_closeout');
    if (this.tournamentMovePauseOwners.size > 0) owners.push('tournament_move');
    return owners;
  }

  /** Ms spent in the current by-design pause; 0 when not paused. */
  msPaused(): number {
    return this.pausedSinceMs === 0 ? 0 : Date.now() - this.pausedSinceMs;
  }

  /** Tournament id for tournament tables, or null for cash tables. */
  getTournamentId(): string | null {
    return this.tableInfo?.tournament_id ?? null;
  }

  /** Current dealing loop phase (read-only diagnostic accessor). */
  getLoopPhase(): string {
    return this.loopPhase;
  }

  /**
   * VIP time banks 2026-08-17: batch-fetch each player's EXTRA seconds
   * (VIP monthly remaining + purchased extensions) on top of the free
   * session base. Fail-open to base-only: an allowance outage must never
   * block dealing.
   */
  protected async fetchTimeBankExtras(
    userIds: string[],
    timeoutMs?: number
  ): Promise<Map<string, TimeBankAllowance>> {
    const extras = new Map<string, TimeBankAllowance>();
    if (userIds.length === 0) return extras;
    const deadline = timeoutMs && timeoutMs > 0 ? Date.now() + timeoutMs : undefined;
    const remainingTimeout = () =>
      deadline === undefined ? undefined : Math.max(1, deadline - Date.now());
    try {
      const { data, error } = await awaitTimeBankRpc(
        supabase.rpc('fn_time_bank_allowance_v2', {
          p_user_ids: userIds,
        }),
        remainingTimeout()
      );
      if (!error) {
        for (const row of (data as Array<{
          user_id: string;
          is_lifetime?: boolean;
          unlimited_activations?: boolean;
          extra_seconds: number;
        }>) ?? []) {
          extras.set(row.user_id, {
            extraSeconds: Math.max(0, Number(row.extra_seconds) || 0),
            unlimitedActivations: row.is_lifetime === true && row.unlimited_activations === true,
          });
        }
        return extras;
      }

      const code = String((error as { code?: string }).code ?? '');
      const message = String(error.message ?? '');
      const v2Unavailable =
        code === 'PGRST202' ||
        code === '42883' ||
        /fn_time_bank_allowance_v2[\s\S]*(not found|does not exist|schema cache)/i.test(message) ||
        /(not found|does not exist|schema cache)[\s\S]*fn_time_bank_allowance_v2/i.test(message);
      if (!v2Unavailable) {
        throw Object.assign(new Error(message || 'Time Bank Allowance V2 Failed'), { code });
      }

      // Rolling deployment compatibility. V1 has no Lifetime entitlement, so
      // it supplies only the finite allowance until V2 is present.
      const legacy = await awaitTimeBankRpc(
        supabase.rpc('fn_time_bank_allowance', {
          p_user_ids: userIds,
        }),
        remainingTimeout()
      );
      if (legacy.error) throw new Error(legacy.error.message);
      for (const row of (legacy.data as Array<{ user_id: string; extra_seconds: number }>) ?? []) {
        extras.set(row.user_id, {
          extraSeconds: Math.max(0, Number(row.extra_seconds) || 0),
          unlimitedActivations: undefined,
        });
      }
    } catch (err) {
      reportError(err, 'TimeBank.allowance_fetch_failed');
    }
    return extras;
  }

  /**
   * VIP time banks 2026-08-17: commit DB-backed consumption when a time
   * bank use finishes (player acted, expired, or depleted). The free
   * session base is spent first; only the excess hits the DB. Best-effort:
   * accounting must never break gameplay.
   */
  protected emitSubEngineEvent(event: { type: string } & Record<string, unknown>): void {
    try {
      this.hub?.emitEvent(this.tableId, {
        ...event,
        type: event.type.toLowerCase(),
        table_id: this.tableId,
        timestamp: Date.now(),
      });
    } catch {
      /* broadcast failure is non-fatal */
    }
  }

  /** A terminal bank stop is a deterministic consumer of the retained completion. */
  protected async consumeRetainedCompletionTimeBanks(
    receiptId: (userId: string) => string
  ): Promise<void> {
    if (this.retainedCompletionBankConsumer) throw new Error('Original Completion Is Reentrant');
    const childReceipts = new Set<string>();
    let failure: unknown;
    this.retainedCompletionBankConsumer = (event) => {
      try {
        if (event.type !== 'TIME_BANK_STOPPED' || event.tableId !== this.tableId)
          throw new Error('Original Completion Bank Event Is Unproven');
        const id = receiptId(event.playerId);
        childReceipts.add(id);
        this.dispatchContinuationTimeBank(event, id);
      } catch (error) {
        failure = error;
        throw error;
      }
    };
    try {
      // No await in this scope: all other bank mutations retain their existing
      // lane. The saved terminal event and bank allocation already own this stop.
      this.timeBankEngine.cancelActiveForTable(this.tableId);
      if (failure) throw failure;
    } finally {
      this.retainedCompletionBankConsumer = null;
    }
    // Acceptance deletes the private original. Its deterministic child debit
    // must have an answer first, so a crash can never lose its only replay source.
    while (this.timeBankAccountingPending.size > 0) {
      await Promise.all(this.timeBankAccountingPending);
    }
    // ASK A LOST MID-HAND DEBIT AGAIN BEFORE FAILING HAND COMPLETION (2026-12-02).
    // Incident 153d749a (table 6d0887b5, Hand #61733053): a mid-hand TIME_BANK_STOPPED
    // debit hit supabase_timeout 21s before HAND_COMPLETE even though Postgres had
    // committed it. Unlike persistPresenceForRestart('parked'),
    // persistStoppedTimeBankCustody, and restoreContinuationAccounting, this gate
    // never re-asked unresolvedTimeBankDebits by its idempotent request id, so it
    // immediately threw Completion Bank Debit Is Unproven and froze the table.
    // Freshly issued completion debits (childReceipts) that just failed are not
    // re-asked here so original retention still preserves their replay proof.
    if (
      this.unresolvedTimeBankDebits.size > 0 &&
      ![...childReceipts].some((id) => this.unresolvedTimeBankDebits.has(id))
    ) {
      const hadInFlightResolution = this.timeBankDebitResolution !== null;
      await this.resolveUnconfirmedTimeBankDebits();
      // If a resolution pass was already in flight when a newer mid-hand debit
      // timed out, that earlier pass did not iterate the newer entry. Run one
      // fresh bounded pass over any remaining prior unresolved debits.
      if (
        hadInFlightResolution &&
        this.unresolvedTimeBankDebits.size > 0 &&
        ![...childReceipts].some((id) => this.unresolvedTimeBankDebits.has(id))
      ) {
        await this.resolveUnconfirmedTimeBankDebits();
      }
    }
    if (
      this.timeBankAccountingUnconfirmed ||
      [...childReceipts].some((id) => this.unresolvedTimeBankDebits.has(id))
    )
      throw new Error('Completion Bank Debit Is Unproven');
  }

  protected dispatchContinuationTimeBank(event: TimeBankEvent, debitId?: string): void {
    console.log(
      `[ServerTableEngine:${this.tableId}] TimeBank: ${event.type} player=${event.playerId}`
    );
    this.onTimeBankAccounting(event, debitId);
    // Original activations publish only from the retained event consumer. The
    // cash path retains its existing caller-owned publication below Turns.
    if (
      event.type === 'TIME_BANK_ACTIVATED' &&
      event.publicationDeferred === true &&
      this.handContinuation
    ) {
      this.resumeContinuationTimeBankActivation(event);
      const automatic = event.activationCause === 'automatic';
      this.detachTableWork(
        'broadcastTimeBankActivation',
        broadcastTimeBankActivation(
          this.tableId,
          this.timeBankActivationForPublicChannel(
            {
              player_id: event.playerId,
              table_id: this.tableId,
              additional_seconds: event.secondsGranted,
              auto_activated: automatic,
              uses_remaining: event.usesRemaining,
              ...(automatic ? {} : { total_remaining: event.totalRemaining }),
              unlimited_activations: event.unlimitedActivations === true,
            },
            event.playerId,
            event.seat as number | undefined
          )
        )
      );
      if (
        event.unlimitedActivations !== true &&
        Number(event.usesRemaining) >= 0 &&
        Number(event.usesRemaining) <= 1
      ) {
        try {
          this.hub?.emitEvent(this.tableId, {
            type: 'time_bank_low',
            table_id: this.tableId,
            player_id: event.playerId,
            uses_remaining: event.usesRemaining,
          });
        } catch {
          /* publication is best effort */
        }
      }
      // Preserve the existing manual activation hub shape for seat badges.
      if (!automatic) {
        try {
          this.hub?.emitEvent(this.tableId, {
            type: 'time_bank_activated',
            table_id: this.tableId,
            player_id: event.playerId,
            seat: event.seat,
            uses_remaining: event.usesRemaining,
            secondsGranted: event.secondsGranted,
            usesRemaining: event.usesRemaining,
            unlimitedActivations: event.unlimitedActivations === true,
            timestamp: Date.now(),
          });
        } catch {
          /* publication is best effort */
        }
      }
    }
    // Only named public terminal-bank fields cross the public boundary.
    if (
      event.type === 'TIME_BANK_STOPPED' ||
      event.type === 'TIME_BANK_EXPIRED' ||
      event.type === 'TIME_BANK_DEPLETED'
    ) {
      this.emitSubEngineEvent({
        type: event.type,
        tableId: event.tableId,
        playerId: event.playerId,
        secondsUsed: event.secondsUsed,
        remainingSeconds: event.remainingSeconds,
        usesRemaining: event.usesRemaining,
      });
    }
  }

  private onTimeBankAccounting(event: TimeBankEvent, debitId?: string): void {
    if (
      event.type !== 'TIME_BANK_STOPPED' &&
      event.type !== 'TIME_BANK_EXPIRED' &&
      event.type !== 'TIME_BANK_DEPLETED'
    ) {
      return;
    }
    try {
      const meta = this.timeBankMeta.get(event.playerId);
      const unlimited =
        event.unlimitedActivations === true ||
        meta?.unlimitedActivations === true ||
        this.timeBankEngine.isUnlimited(this.tableId, event.playerId);
      // The free bank for the tournament level costs the player nothing
      // (Dan 2026-12-06), Lifetime VIP or not.
      if (event.fromLevelBank === true) return;
      if (unlimited) {
        const secondsUsed = Math.max(0, Number(event.secondsUsed) || 0);
        if (secondsUsed > 0) this.submitTimeBankDebit(event.playerId, secondsUsed, debitId);
        return;
      }
      if (!meta) return;
      const remaining = Number.isFinite(event.remainingSeconds)
        ? Number(event.remainingSeconds)
        : this.timeBankEngine.getRemainingSeconds(this.tableId, event.playerId);
      const usedTotal = Math.max(0, meta.initialSeconds - remaining);
      const owed = Math.max(0, usedTotal - meta.baseSeconds) - meta.dbConsumedSeconds;
      if (owed <= 0) return;
      meta.dbConsumedSeconds += owed;
      // Keep the issued amount reserved against duplicate terminal events.
      // The park must also wait for its acknowledgment: issued is not durable.
      this.submitTimeBankDebit(event.playerId, owed, debitId);
    } catch (err) {
      this.timeBankAccountingUnconfirmed = true;
      console.warn('[TimeBank] consume could not start:', (err as Error)?.message ?? err);
    }
  }

  /**
   * ONE FREE TIME BANK PER TOURNAMENT LEVEL (Dan 2026-12-06). Called as each
   * hand is dealt, after the dealt players' banks exist, so a player who has
   * just sat down, been moved here or re-entered gets the level's bank too,
   * and a level that changed since the last hand replaces an unused one. Cash
   * tables have no level and get nothing. Every seat is treated the same,
   * horse or human (CLAUDE.md 10.5).
   */
  protected applyTournamentLevelTimeBank(userIds: Iterable<string>): void {
    const tournamentId = this.tableInfo?.tournament_id;
    if (!tournamentId || this.tableInfo?.time_bank_enabled === false) return;
    const level = tournamentLevelFor(tournamentId);
    if (level === null) return;
    this.timeBankEngine.applyLevelBank(this.tableId, tournamentId, level, userIds);
  }

  /** Best-effort ledger/audit write. Gameplay never waits for this call. */
  private consumeTimeBankSeconds(userId: string, seconds: number): void {
    this.submitTimeBankDebit(userId, seconds);
  }

  /**
   * The function ran to its end and answered: applied (success true, or a
   * receipt replayed) or refused (success false: an unknown user or a
   * non-positive amount, which moves nothing and never will). A transport
   * error or an unreadable body is not an answer.
   */
  private static timeBankDebitAnswered(data: unknown): boolean {
    if (!data || typeof data !== 'object') return false;
    return typeof (data as { success?: unknown }).success === 'boolean';
  }

  /**
   * Send one debit under its own id. A lost or failed answer leaves the debit
   * in `unresolvedTimeBankDebits` with that id, so the question can be asked
   * again (resolveUnconfirmedTimeBankDebits) without any risk of charging the
   * player twice: fn_consume_time_bank writes the request id's receipt in the
   * debit's own transaction and answers a repeat from it.
   */
  private submitTimeBankDebit(
    userId: string,
    seconds: number,
    debitId: string = randomUUID()
  ): void {
    const unanswered = (reason: string) => {
      this.unresolvedTimeBankDebits.set(debitId, { userId, seconds });
      this.timeBankAccountingUnconfirmed = true;
      console.warn(
        '[TimeBank] consume unconfirmed:',
        reason,
        `(debit ${debitId}, table ${this.tableId})`
      );
    };
    this.unresolvedTimeBankDebits.set(debitId, { userId, seconds });
    try {
      const pending = Promise.resolve(
        supabase.rpc('fn_consume_time_bank', {
          p_user_id: userId,
          p_seconds: seconds,
          p_request_id: debitId,
        })
      )
        .then(({ data, error }) => {
          if (error || !ServerTableEngineBase.timeBankDebitAnswered(data)) {
            unanswered(
              String(error?.message ?? (data as { error?: unknown })?.error ?? 'missing receipt')
            );
          } else this.unresolvedTimeBankDebits.delete(debitId);
        })
        .catch((err: unknown) => unanswered(String((err as Error)?.message ?? err)))
        .finally(() => {
          this.timeBankAccountingPending.delete(pending);
          this.notifyParkedPauseReadyIfDrained();
        });
      this.timeBankAccountingPending.add(pending);
    } catch (err) {
      unanswered('could not start: ' + String((err as Error)?.message ?? err));
    }
  }

  /**
   * Ask the database again, by id, about every debit whose answer was lost.
   * The same id returns the committed receipt or applies the debit exactly
   * once, so this is the debit completing, not a second charge. Callers are
   * the two places the answer matters: the restart gate's census
   * (maintenanceDurabilityReason) and the owning manager's stop
   * (persistStoppedTimeBankCustody). One resolution runs at a time. It is
   * asked at the process root (reaskTimeBankDebit), because the engines that
   * need the answer are the ones whose tournament lease is already gone.
   */
  resolveUnconfirmedTimeBankDebits(): Promise<void> {
    // A retained receipt ID may still belong to its physical first request.
    // Only an unknown completed request needs the existing explicit re-ask.
    if (this.timeBankAccountingPending.size > 0) return Promise.resolve();
    if (this.timeBankDebitResolution) return this.timeBankDebitResolution;
    if (this.unresolvedTimeBankDebits.size === 0) return Promise.resolve();
    const run = (async () => {
      for (const [debitId, debit] of [...this.unresolvedTimeBankDebits]) {
        try {
          // As the process, not as this engine's lease: a terminal engine's
          // lease is gone, and the database fences every request sent with it
          // (reaskTimeBankDebit). Same id, so this is never a second charge.
          const { data, error } = await reaskTimeBankDebit({
            userId: debit.userId,
            seconds: debit.seconds,
            debitId,
          });
          if (error || !ServerTableEngineBase.timeBankDebitAnswered(data)) continue;
          this.unresolvedTimeBankDebits.delete(debitId);
          const reply = data as { success?: unknown; idempotent_replay?: unknown; error?: unknown };
          console.warn(
            `[TimeBank] debit ${debitId} (table ${this.tableId}) answered on re-ask: ` +
              (reply.success === true
                ? reply.idempotent_replay === true
                  ? 'it had committed'
                  : 'applied now, once'
                : `refused (${String(reply.error ?? 'no reason')}), never applied`)
          );
        } catch {
          /* still unknown: the id stays, and the next ask uses it again */
        }
      }
      if (this.unresolvedTimeBankDebits.size === 0) {
        this.timeBankAccountingUnconfirmed = false;
        this.notifyParkedPauseReadyIfDrained();
      }
    })().finally(() => {
      this.timeBankDebitResolution = null;
    });
    this.timeBankDebitResolution = run;
    return run;
  }

  /**
   * VIP time banks 2026-08-17: mid-session refresh. A diamond top-up (or
   * VIP renewal) after session init lives only in the DB - rebase the
   * in-memory bank to base-residue + fresh DB extras so the purchase is
   * usable without re-seating. Returns false if nothing could be refreshed.
   */
  protected async refreshTimeBankFromDb(
    userId: string,
    options?: { timeoutMs?: number; requireExplicitUnlimitedState?: boolean }
  ): Promise<boolean> {
    const meta = this.timeBankMeta.get(userId);
    const bank = this.timeBankEngine.getPlayerBank(this.tableId, userId);
    if (!meta || !bank || bank.isActive) return false;
    const extras = await this.weeklyPayoutContinuation(
      this.fetchTimeBankExtras([userId], options?.timeoutMs)
    );
    if (!extras.has(userId)) return false;
    const usedTotal = Math.max(0, meta.initialSeconds - bank.remainingSeconds);
    const baseLeft = Math.max(0, meta.baseSeconds - Math.min(usedTotal, meta.baseSeconds));
    const allowance = extras.get(userId);
    if (!allowance) return false;
    const newRemaining = baseLeft + allowance.extraSeconds;
    const unlimitedActivations = options?.requireExplicitUnlimitedState
      ? allowance.unlimitedActivations === true
      : allowance.unlimitedActivations;
    if (!this.timeBankEngine.rebase(this.tableId, userId, newRemaining, unlimitedActivations)) {
      return false;
    }
    this.timeBankMeta.set(userId, {
      initialSeconds: newRemaining,
      baseSeconds: baseLeft,
      dbConsumedSeconds: 0,
      ...(unlimitedActivations === true ? { unlimitedActivations: true } : {}),
    });
    return true;
  }

  /**
   * Lifetime is revalidated before every cached unlimited activation. A failed
   * or timed-out read removes only the unlimited flag; any real finite base or
   * purchased balance remains available under the ordinary rules.
   */
  protected async revalidateUnlimitedTimeBank(userId: string): Promise<void> {
    if (!this.timeBankEngine.isUnlimited(this.tableId, userId)) return;

    const refreshed = await this.weeklyPayoutContinuation(
      this.refreshTimeBankFromDb(userId, {
        timeoutMs: 1_500,
        requireExplicitUnlimitedState: true,
      })
    );
    if (refreshed) return;

    this.timeBankEngine.setUnlimitedActivations(this.tableId, userId, false);
    const meta = this.timeBankMeta.get(userId);
    if (meta) delete meta.unlimitedActivations;
  }

  /**
   * Durable, DB-visible record of an automatic recovery action. Best-effort
   * by design: recovery must never depend on the insert succeeding.
   *
   * 2026-08-18 — WHY THE .catch() BELOW IS LOAD-BEARING
   * `try { void p.then(...) } catch {}` does NOT make a promise safe. The
   * try/catch guards only the synchronous call that builds the chain; once the
   * statement returns, a rejection has nowhere to go and becomes an unhandled
   * rejection on the process.
   *
   * `.then(({ error }) => ...)` handles the RESOLVED-with-error case, which is
   * what supabase-js returns for most failures — that is why this looked
   * covered. It is not: a transport-level failure (DNS, socket reset, abort)
   * rejects instead, and under the test runner such a rejection is attributed
   * to whichever test happens to be executing when it lands. That is exactly
   * what made `CryptoRandom > is uniform over a range that does not divide
   * 2^32` fail intermittently in full-suite runs while passing in isolation.
   * The generator was never at fault: 160 trials / 11.2M draws produced a max
   * chi-square of 15.07 against a 22.46 threshold, with zero exceedances.
   */
  protected recordRecoveryEvent(
    event: string,
    detail: string,
    recoveryEventClass?: EngineRecoveryEventClass
  ): void {
    const eventClass =
      recoveryEventClass ?? this.pendingRecoveryEventClass ?? AUTOMATIC_RECOVERY_EVENT_CLASS;
    // Unit and law probes may run in shells that carry production credentials.
    // A test process is not an engine and must never write production
    // telemetry. This source fence is stronger than relying on every test to
    // remember to mock a shared service-role client.
    if (process.env.VITEST) return;

    try {
      void Promise.resolve(
        supabase.from('engine_recovery_events').insert({
          table_id: this.tableId,
          event,
          detail: detail.slice(0, 500),
          hand_count: this.handsDealtThisSession,
          event_class: eventClass,
        })
      )
        .then(({ error }) => {
          if (error) console.warn('[RecoveryEvent] insert failed:', error.message);
        })
        .catch((err: unknown) => {
          console.warn('[RecoveryEvent] insert threw:', (err as Error)?.message ?? err);
        });
    } catch {
      /* never let telemetry break recovery */
    }
  }

  /**
   * Which FORMAT this table is, for metrics. Dan, 2026-09-05: "you need to fix
   * the real time connection to the spins, heads up and mtt's as well. not
   * just the cash game tables."
   *
   * Every format already shares one ServerTableEngine and one table socket, so
   * the act-to-broadcast instrument covered them from the start - but it was
   * labelled only by audience, so a Spin's latency, an MTT final table's and a
   * cash table's were one indistinguishable number and nobody could answer
   * "are Spins slow?". This is the label that makes each answerable.
   *
   * Derived from the tournament brain context, which is a SYNCHRONOUS cached
   * read and already warmed for every tournament table this engine owns, so
   * this is safe on the broadcast path. A tournament whose context has not
   * landed yet reports 'mtt' rather than guessing - it is the majority shape
   * and it never silently becomes 'cash'.
   *
   * Four values, so at most eight series with the audience label. Never a
   * table_id: that is the cardinality the gated registry exists to avoid.
   */
  protected tableFormat(): 'cash' | 'spin' | 'hu_sng' | 'mtt' {
    if (!this.isTournamentTable()) return 'cash';
    try {
      const id = this.tableInfo?.tournament_id;
      const ctx = id ? peekTournamentBrainContext(String(id)) : null;
      // Phase 7 distinguishes multi-seat SNG utility from MTT utility inside
      // the horse snapshot. The table-feel metric deliberately keeps its
      // established four-value cardinality, so those SNG tables share the MTT
      // transport series rather than creating an unbounded label change.
      return ctx?.format === 'sng' ? 'mtt' : (ctx?.format ?? 'mtt');
    } catch {
      return 'mtt';
    }
  }

  protected isTournamentTable(): boolean {
    return !!(this.tableInfo?.tournament_id || this.tableInfo?.game_type === 'tournament');
  }

  /**
   * POST /addchips — Player bought chips (added to their stack).
   *
   * If a hand is in progress, chips are QUEUED and applied after the hand
   * completes in postHandTasks(). This prevents a scenario where a player
   * wins a large pot mid-hand and the add-on pushes them over the table's
   * max buy-in. The queued add-on is reduced or canceled as needed.
   *
   * If no hand is in progress, chips are applied immediately (no cap concern
   * because no pot can change the player's stack before next hand).
   */
  /** Table max buy-in (DB value or 200×BB fallback), TO THE CENT.
   *  Fixed-limit returns NULL: no maximum, including pending add-on settlement.
   *
   *  This number is the ceiling every add-on is sized against and is passed
   *  to `resolve_pending_addon` as `p_max_buy_in`, whose receipt must satisfy
   *  `applied + refunded = amount` exactly or the post-commit obligation
   *  refuses and the table stops dealing. `bb * 200` is a float product
   *  (0.07 * 200 = 14.000000000000002), and a `tables.max_buy_in` carrying a
   *  half-cent would be worse. */
  protected getMaxBuyIn(): number | null {
    if (isFixedLimitVariant(this.tableInfo?.game_variant)) return null;
    const raw = this.tableInfo?.max_buy_in
      ? Number(this.tableInfo.max_buy_in)
      : (this.tableInfo?.big_blind || 2) * 200;
    return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : 0;
  }
  protected pineappleDiscardTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * PINEAPPLE DISCARD DEADLINES, PER SEAT, ABSOLUTE (2026-08-31).
   *
   * The discard round used to be one flat `setTimeout` for the whole table and
   * nothing published about it, so the client counted down from its OWN copy of
   * action_time_seconds anchored to the moment it first saw the stage. Three
   * ways that lied: a table configured with a different action time showed the
   * wrong number; a reconnect restarted the countdown from full while the
   * server clock was half spent; and switching to the table from another tab
   * re-anchored it again. Dan was folded on a clock that read twelve seconds.
   *
   * Absolute epoch ms, per seat, published in the snapshot and enforced from
   * the same map, so what the player sees and what folds them are one number.
   * Per SEAT rather than per table because a time bank extends one player's
   * deadline without touching anybody else's.
   */
  protected pineappleDiscardDeadlines: Map<number, number> = new Map();
  /** The unextended deadline every seat started the round with. */
  protected pineappleDiscardBaseDeadlineMs: number | null = null;
  /** Round duration in ms, for the client's ring geometry. */
  protected pineappleDiscardDurationMs: number = 0;
  /**
   * Pending horse think-time timer. Tracked so it can be cancelled — a stray
   * horse action scheduled for a hand that has since ended is a real hazard
   * (the callback's identity guards catch it, but an untracked timer cannot be
   * cleared on teardown), and freeze drills need to suppress the horse action
   * to reproduce a genuine stall rather than one the horse papers over.
   */
  protected horseActionTimer: ReturnType<typeof setTimeout> | null = null;
  /** Worker request for the current horse turn, including any V44 replay. */
  protected horseDecisionAbortController: AbortController | null = null;
  /** Delay before the current turn submits its V44 replay to the worker FIFO. */
  protected horseSecondLookTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Monotonic local fence for asynchronous horse work. A hand number and seat
   * can repeat after an engine replacement; this token cannot repeat within
   * the engine instance and is checked before any result can touch the table.
   */
  protected horseTurnToken = 0;

  /** Cancel every asynchronous unit owned by the current horse turn. */
  protected cancelHorseDecisionWork(): void {
    this.horseTurnToken += 1;
    this.horseDecisionAbortController?.abort();
    this.horseDecisionAbortController = null;
    if (this.horseSecondLookTimer) {
      this.clearHandTimeout(this.horseSecondLookTimer);
      this.horseSecondLookTimer = null;
    }
    if (this.horseActionTimer) {
      this.clearHandTimeout(this.horseActionTimer);
      this.horseActionTimer = null;
    }
  }

  /**
   * Bible V8 §2.3 — Calculate position labels for each seat (BTN, SB, BB, UTG, MP, CO, etc.)
   * Uses Appendix B position naming convention.
   */
  protected getPositionLabels(dealerSeat: number, players: SeatPlayer[]): Map<number, string> {
    // Part of the shared presentation (Lightning Phase 6, 2026-09-27): one
    // implementation for every dealer. See src/engine/presentation/projectHandState.ts.
    return positionLabelsFor(dealerSeat, players);
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // SEAT HELPERS
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * Bible V8 §4.2: Get the BB seat for the current deal.
   * Used by wait-for-BB logic to know when a waiting player can enter.
   */
  /**
   * Predict the BB seat for the hand ABOUT to be dealt (called before dealHand
   * rotates the button). AUDIT FIX 2026-07-19: seat-based, computed from the
   * previous button seat over the same roster the deal will use — including
   * players waiting for the BB, so a waiting player's seat can be recognised as
   * the BB and they can be released. (Index-based version used the stale
   * dealerSeatIndex over a differently-filtered roster and released players on
   * the wrong hand.)
   */
  /**
   * Dan 2026-08-21, BINDING: "CASH GAME PLAYERS CAN NEVER BE DEALT INTO THE
   * SMALL BLIND. THEY MUST WAIT FOR THE BUTTON TO PASS." Same roster and
   * rotation as getBBSeatIndex, stopping one seat earlier.
   */
  protected getSBSeatIndex(admitting?: string): number {
    const roster = this.seatedPlayers.filter(
      (p) =>
        p.stack > 0 &&
        (!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
          this.dealsInWhileSittingOut(p.user_id)) &&
        this.dealtIfAdmitted(p.user_id, admitting)
    );
    if (roster.length < 2) return -1;
    return this.predictBlindSeats(roster)?.smallBlindSeat ?? -1;
  }

  /**
   * THE HAND AS IT WOULD BE DEALT WITH ONE WAITING PLAYER ADMITTED
   * (2026-11-13, HU-EXE-002 review R1).
   *
   * The post-to-enter gate asks "would THIS player be the small blind or the
   * button". Answered over every seated player it counted other waiting
   * players, who will not be dealt: with two newcomers side by side the first
   * "held" the predicted small blind seat, the second was let through, and at
   * the deal the second one WAS the small blind while an incumbent posted a
   * blind twice running. With `admitting` set, getSBSeatIndex and
   * getButtonSeatIndex leave out every waiting player except that one, which
   * is the roster the deal will use. Without it they keep the whole roster.
   */
  protected dealtIfAdmitted(userId: string, admitting?: string): boolean {
    return admitting === undefined || userId === admitting || !this.waitingForBB.has(userId);
  }

  /**
   * THE DEAD BUTTON, AT EVERY TABLE SIZE (2026-09-25, TDA Rule 30).
   *
   * On a tournament table of three or more the blinds advance and the button
   * follows: the big blind moves one live seat, the small blind is the seat
   * that posted the big blind last hand (dead if it has emptied) and the
   * button is the seat that held the small blind last hand (dead if it has
   * emptied). See deadButton.ts for the worked examples. Returns null when the
   * rule does not apply and the caller keeps the moving-button rotation:
   *
   *   - a CASH table. GameRulesModal publishes the moving-button convention
   *     for cash ("The Button Moves Clockwise Among Eligible Players, Skipping
   *     Empty Seats") and its entry rules (wait for the big blind or post,
   *     never enter on the button or the small blind) are built on it;
   *   - heads-up, which headsUpButtonSeat already handles;
   *   - a table with no previous blinds to advance from (its first hand, or a
   *     restart whose history could not be read).
   */
  protected tournamentDeadButtonSeats(roster: SeatedPlayer[]): BlindSeats | null {
    if (!this.isTournamentTable() || roster.length < 3) return null;
    return deadButtonPositions(
      roster.map((p) => p.seat_number),
      { smallBlind: this.lastSmallBlindSeat, bigBlind: this.lastBigBlindSeat }
    );
  }

  /**
   * The button and both blind seats for the hand about to be dealt, over the
   * roster it will be dealt to. ONE definition: the wait-for-BB gate, the
   * cash hold-outs, the tournament arrival rule and the deal itself all read
   * this, so no two of them can disagree about who is about to post.
   *
   * `smallBlindSeat` is the SEAT the small blind position is at, occupied or
   * not; `smallBlind` is the seat that actually posts it, null when it is
   * dead. Outside the tournament dead-button rule the two are always the same
   * occupied seat.
   */
  protected predictBlindSeats(roster: SeatedPlayer[]): BlindSeats | null {
    if (roster.length < 2) return null;
    const dead = this.tournamentDeadButtonSeats(roster);
    if (dead) return dead;
    const button = this.predictButtonSeat(roster);
    if (button <= 0) return null;
    const smallBlind = roster.length === 2 ? button : this.getNextSeat(button, roster);
    return {
      button,
      smallBlindSeat: smallBlind,
      smallBlind,
      bigBlind: this.getNextSeat(smallBlind, roster),
    };
  }

  /**
   * Dan 2026-08-25, BINDING: "NEW PLAYERS NEVER GET THE BUTTON WHEN SITTING
   * DOWN. It skips over them and moves to the correct person."
   *
   * The subset of a roster that may hold the button on the next hand: players
   * who have already been dealt at least one hand here. Returns the roster
   * UNCHANGED when nobody has played yet — a table dealing its very first hand
   * has none but new players and somebody has to take the button — so this can
   * never empty the rotation or make the caller spin.
   */
  protected buttonEligible(roster: SeatedPlayer[]): SeatedPlayer[] {
    // CASH ONLY. Dan's rule is about sitting down at a cash game. In a
    // tournament nobody "sits down": the seating sweep places late registrants
    // and TableBalancer moves players between tables deliberately, positioning
    // them relative to the big blind so the rotation stays honest. Filtering
    // those players out of the button rotation would silently override that
    // placement, and a table that has just been balanced into is mostly players
    // this set has never seen.
    if (this.isTournamentTable()) return roster;
    const veterans = roster.filter((p) => this.dealtInUserIds.has(p.user_id));
    return veterans.length > 0 ? veterans : roster;
  }

  /**
   * HEADS-UP BACK TO THREE OR MORE, CASH: THE BUTTON STAYS ONE HAND.
   *
   * Heads-up the button IS the small blind. Walking the button forward when a
   * third player is dealt in puts it on the previous big blind, so that player
   * skips the small blind and the previous button posts the small blind twice
   * running (HU-EXE-002). Keeping the button where it was for the entry hand
   * makes the previous big blind post the small blind and lets the big blind
   * advance one seat, which is what the tournament rule (deadButton.ts) and
   * the three-handed-to-heads-up rule (headsUpButton.ts) already do.
   *
   * True only when the last recorded hand was heads-up (its small blind seat
   * was its button), both of those players are still button-eligible, and no
   * other eligible player sits between them. Anything else keeps the walk.
   */
  protected cashButtonStaysAfterHeadsUp(roster: SeatedPlayer[], eligible: SeatedPlayer[]): boolean {
    return (
      !this.isTournamentTable() &&
      roster.length >= 3 &&
      this.lastButtonSeat > 0 &&
      this.lastBigBlindSeat > 0 &&
      this.lastSmallBlindSeat === this.lastButtonSeat &&
      this.lastBigBlindSeat !== this.lastButtonSeat &&
      eligible.some((p) => p.seat_number === this.lastButtonSeat) &&
      this.getNextSeat(this.lastButtonSeat, eligible) === this.lastBigBlindSeat
    );
  }

  /**
   * Where the button lands on the hand about to be dealt. ONE definition,
   * shared by the SB/BB predictors, the wait-for-BB gate and the rotation
   * itself — if these were separate walks they could disagree about who is on
   * the button, which is exactly the class of bug the shared sbSeat/bbSeat
   * computation in the dealing loop was introduced to kill.
   */
  protected predictButtonSeat(roster: SeatedPlayer[]): number {
    // Tournament, three or more: the button follows the blinds (TDA Rule 30,
    // tournamentDeadButtonSeats). Everything below is the moving button.
    const dead = this.tournamentDeadButtonSeats(roster);
    if (dead) return dead.button;
    const eligible = this.buttonEligible(roster);
    const sortedSeats = eligible.map((p) => p.seat_number).sort((a, b) => a - b);
    if (sortedSeats.length === 0) return -1;
    if (this.lastButtonSeat > 0) {
      /**
       * HEADS-UP, THE BLINDS ADVANCE AND THE BUTTON FOLLOWS (2026-08-31,
       * Phase 3, carried from the Phase 2 audit).
       *
       * The dealing loop stopped rotating the button at two players and started
       * deriving it from the last big blind (TDA Rule 33 -- see
       * headsUpButton.ts). This predictor kept walking the old rotation, so for
       * every heads-up hand the wait-for-BB gate and the deal disagreed about
       * which seat was about to hold the button. Nothing broke, because at two
       * players there is no joiner to hold out, but two walks that disagree are
       * how the ORIGINAL bug got in: the dealing loop's comment says the shared
       * sb/bb computation exists precisely so "the day somebody fixes the
       * heads-up rule in one of them" the other cannot silently keep billing
       * the wrong seat. Same argument, one layer up.
       */
      if (roster.length === 2 && sortedSeats.length === 2 && this.lastBigBlindSeat > 0) {
        const headsUp = headsUpButtonSeat(sortedSeats, this.lastBigBlindSeat);
        if (headsUp !== null && headsUp > 0) return headsUp;
      }
      if (this.cashButtonStaysAfterHeadsUp(roster, eligible)) return this.lastButtonSeat;
      return this.getNextSeat(this.lastButtonSeat, eligible);
    }
    return sortedSeats[0];
  }

  /**
   * The button seat for the next hand, over the same roster the blinds use.
   * Used by the dealing loop to hold a brand-new joiner out for one hand when
   * they have sat down in the seat the button is about to reach.
   */
  protected getButtonSeatIndex(admitting?: string): number {
    const roster = this.seatedPlayers.filter(
      (p) =>
        p.stack > 0 &&
        (!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
          this.dealsInWhileSittingOut(p.user_id)) &&
        this.dealtIfAdmitted(p.user_id, admitting)
    );
    if (roster.length < 2) return -1;
    return this.predictButtonSeat(roster);
  }

  protected getBBSeatIndex(): number {
    // Roster that CAN hold the button/blinds this hand: has chips and isn't
    // sitting out. Waiting-for-BB players are included so the moving BB can
    // reach their seat and trigger release.
    const roster = this.seatedPlayers.filter(
      (p) =>
        p.stack > 0 &&
        // Tournament sit-outs stay in the blind rotation — they are dealt in
        // and blinded off, so the button/blinds must be able to reach them.
        (!this.disconnectEngine.isSittingOut(this.tableId, p.user_id) ||
          this.dealsInWhileSittingOut(p.user_id))
    );
    if (roster.length < 2) return -1;
    if (!this.isTournamentTable() && this.waitingForBB.size > 0) {
      const playing = roster.filter((p) => !this.waitingForBB.has(p.user_id));
      if (playing.length >= 2) {
        // A waiter cannot occupy the small blind. Counting every waiter in
        // that position can skip alternating waiting seats forever, or admit
        // an entrant who actually posts the SB once the other waiters are
        // removed. Predict the real hand with only the first seat after the
        // playing small blind eligible to enter at BB.
        const button = this.predictButtonSeat(roster);
        const smallBlind = this.getNextSeat(button, playing);
        const nextBigBlind = this.getNextSeat(smallBlind, roster);
        const entering = roster.find(
          (p) => p.seat_number === nextBigBlind && this.waitingForBB.has(p.user_id)
        );
        if (entering) {
          // A waiter is not released onto a hand where their arrival would put
          // a player who is already admitted to post, and has never been dealt
          // here, on the small blind or the button (2026-11-13, HU-EXE-002
          // review R1). They wait one more hand; that player is a veteran then.
          const withEntrant = this.predictBlindSeats([...playing, entering]);
          const displaced =
            withEntrant !== null &&
            playing.some(
              (p) =>
                this.postingBBToEnter.has(p.user_id) &&
                !this.dealtInUserIds.has(p.user_id) &&
                (p.seat_number === withEntrant.smallBlindSeat ||
                  p.seat_number === withEntrant.button)
            );
          if (!displaced) return withEntrant?.bigBlind ?? -1;
        }
        return this.predictBlindSeats(playing)?.bigBlind ?? -1;
      }
    }
    return this.predictBlindSeats(roster)?.bigBlind ?? -1;
  }

  protected getNextSeat(fromSeat: number, players: SeatedPlayer[]): number {
    const seats = players.map((p) => p.seat_number).sort((a, b) => a - b);
    if (seats.length === 0) return -1;
    for (const seat of seats) {
      if (seat > fromSeat) return seat;
    }
    return seats[0];
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // RAKE CONFIG
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * Get rake config from the AUTHORITATIVE rake schedule (server/src/config/RakeConfig.ts).
   * Uses Dan's official schedule with exact SB/BB match, tier fallback, and BBJ support.
   */
  /**
   * The table's SEAT COUNT, as the rake ladder means it: `tables.max_players`.
   *
   * Dan 2026-09-14: "3 HANDED GAMES 75% MAX RAKE (ON 75% RAKE REDUCTION ON
   * 9HANDED GAMES ONLY). ONCE ANY 6-8 HANDED GAME REACHES 3+ PLAYERS FULL
   * RAKE + BBJ IS APPLIED." The three-handed discount therefore depends on
   * how many seats the table HAS, not on how many are sitting - the latter is
   * `playersDealt`, which `calculateRake` already receives.
   *
   * Returns null when the column is missing or not a positive number rather
   * than guessing a size: `capsByPlayersDealt` reads null as "no table in
   * hand" and gives the nine-max ladder, which is the published one and the
   * behaviour every table had before this rule. A short-handed table whose
   * row failed to load is then priced as it always was, never higher.
   */
  protected tableSeatCount(): number | null {
    const seats = Number(this.tableInfo?.max_players);
    return Number.isFinite(seats) && seats > 0 ? seats : null;
  }

  protected getRakeConfig(sb: number, bb: number): RakeConfig {
    const variant = this.tableInfo?.game_variant || 'nlh';
    const fullConfig = getFullRakeConfig(sb, bb, variant, this.getRakeOverride());
    return {
      cashPolicy: { version: 1, scope: this.getRakeOverride()?.scope ?? 'standard' },
      percent: fullConfig.rakePercent,
      cap: fullConfig.rakeCap,
      noFlopNoDrop: true,
      // FIX 166: Bible V8 §7.19 — player-count-based rake caps. The seat
      // count gates the three-handed rung (Dan 2026-09-14, nine-max only).
      playerCountCaps: getPlayerCountCaps(fullConfig.rakeCap, this.tableSeatCount()),
    };
  }

  /**
   * Get full rake + BBJ config for the current table.
   * Used by postHandTasks for BBJ fee calculation and logging.
   */
  protected getFullRakeAndBBJConfig() {
    const sb = this.tableInfo?.small_blind ?? 1;
    const bb = this.tableInfo?.big_blind ?? 2;
    const variant = this.tableInfo?.game_variant || 'nlh';
    return getFullRakeConfig(sb, bb, variant, this.getRakeOverride());
  }

  /**
   * Resolve the rake override for this table: table setting first, then the
   * club default, then nothing (which means the published schedule).
   *
   * 2026-08-18 — the four owner-facing rake controls used to write columns the
   * engine never read. This is the only place the precedence is decided, and
   * both hand-config construction sites go through getFullRakeAndBBJConfig(),
   * so there is exactly one path. The clamping lives in getFullRakeConfig
   * because it must apply to the club values too.
   *
   * Note clubs.rake_cap is in BIG BLINDS despite its name — the label on the
   * club settings screen is literally "Rake Cap (BB)".
   */
  protected getRakeOverride(): RakeOverride | undefined {
    const pick = (a: number | null | undefined, b: number | null | undefined) => {
      const na = a === null || a === undefined ? NaN : Number(a);
      if (Number.isFinite(na) && na >= 0) return na;
      const nb = b === null || b === undefined ? NaN : Number(b);
      if (Number.isFinite(nb) && nb >= 0) return nb;
      return undefined;
    };
    const rakePercent = pick(this.tableInfo?.rake_percent, this.clubRakeDefaults?.rakePercent);
    const rakeCapBB = pick(this.tableInfo?.rake_cap_bb, this.clubRakeDefaults?.rakeCapBB);
    return {
      rakePercent,
      rakeCapBB,
      scope: cashRakeScope(this.tableInfo?.union_id, this.clubRakeDefaults?.unionId),
    };
  }

  /**
   * Club-level rake defaults, refreshed on the same cadence as the table's own
   * rake columns (see refreshRakeConfig). Undefined until the first load, which
   * simply means "no club override yet" — the schedule still applies, so a slow
   * or failed read can never stop a table dealing or change what is taken.
   */
  protected clubRakeDefaults: {
    rakePercent: number | null;
    rakeCapBB: number | null;
    unionId?: string | null;
  } | null = null;

  /** Wall-clock of the last rake-config refresh; 0 = never. */
  protected lastRakeRefreshAtMs = 0;

  /**
   * BOMB POT STANDARDIZATION 2026-08-27 (Dan's spec §4): the per-table trigger
   * scheduler — every_n_hands, once_per_orbit, timed and bomb_pot_only modes,
   * single pending-token semantics, and the minimum-players gate. Replaces the
   * raw `handsSinceBombPot` counter (ROUND 3 AUDIT FIX 2026-08-20), whose
   * history matters: the trigger before it was `handCount % frequency === 0`
   * on the GLOBAL hand-number allocator, which made cadence a coin flip. The
   * scheduler keeps the per-table counter as internal state. Same restart
   * caveat as before: in-memory, resets on deploy, worst case the first bomb
   * after a restart arrives one full cycle later.
   */
  protected bombPotScheduler = new BombPotScheduler();

  /* ═══ KILL POTS (rule manifest kill-v1) ════════════════════════════════════
     The table's one pending kill lives in `killSchedule`. It is created from a
     hand's authoritative settlement (settleKillPot), frozen into the next
     hand's HandConfig at the deal (ServerTableEngineDealing), spent when that
     kill hand SETTLES, and restored at engine start from the table's last
     settled hand_history row (restoreKillFromHistory). */
  protected killSchedule = new KillPotSchedule();
  /** The kill settings frozen at THIS hand's deal; its trigger uses these. */
  protected currentHandKillSettings: KillSettings = KILL_OFF;
  /** A pending kill this hand's deal cancelled, recorded on this hand's row. */
  protected currentHandKillCancellation: KillCancellation | null = null;
  /** hand_history.kill_pot for this hand, set at settlement. */
  protected currentHandKillRecord: KillPotRecord | null = null;

  /**
   * PER-HAND OPTION RECEIPTS (2026-11-25, HorseHandOptionReceipts): how many executed Horse decisions of THIS hand
   * each listed option changed, by receipt text (`<option>:<before>><after>`, action kinds only, never a card).
   * Counted in memory when a Horse's action is accepted (ServerTableEngineTurns), cleared at the deal, copied
   * into the settlement snapshot and written after the hand's own commit (services/HorseHandReceipts.ts).
   * Nothing reads it to decide or to act.
   */
  protected currentHandOptionReceipts: Map<string, number> = new Map();
  /**
   * THE TRIAL (2026-12-03, HorseTrialHandReceipts): this hand's trial receipts, each with its accepted action's
   * ordinal and the chips the Horses had put in before it. Cleared at the deal, copied into the settlement snapshot,
   * written after the hand's own commit (services/HorseTrialReceipts.ts). Nothing reads it to decide or to act.
   */
  protected currentHandTrialReceipts: import('./HorseTrialHandReceipts.js').HandTrialReceipt[] = [];

  /**
   * vpipFloorLimpFoldsToARaise (default OFF): the Horses whose accepted limp THIS hand was the VPIP floor's one
   * action. Filled when a Horse's accepted call carries the decision's own private mark `vpipFloorLimp` (set by
   * the worker only with the option on), cleared at the deal, handed back to that Horse's later decisions of the
   * hand as gs.ownVpipFloorLimpThisHand. With the option off it stays empty and nothing reads it.
   */
  protected currentHandVpipFloorLimps: Set<string> = new Set();

  /** The table row's kill configuration; `off` on any row without it. */
  protected killSettingsFromTable(): KillSettings {
    return readKillSettings(this.tableInfo as never);
  }

  /**
   * KILL POT, EVALUATED ONCE FROM THE AUTHORITATIVE SETTLEMENT (kill-v1).
   *
   * Called from settleCompletedHand after HAND_COMPLETE, before the post-hand
   * record is captured. The inputs are the settlement's own captures: the pots
   * after uncalled bets were returned and before any deduction (their sum is
   * the contested total), and the unmerged per-pot award breakdown, which on a
   * Run It Twice hand carries one board per run. The ledger is keyed by the
   * hand number, so a duplicate settlement event returns the same record and
   * schedules nothing new. Never throws: a kill must not endanger settlement.
   */
  protected settleKillPot(): void {
    try {
      const hc = this.handController;
      const killHand = hc?.getKillHandState?.() ?? null;
      const pots = this.currentHandPots.map((p) => ({ index: p.index, amount: p.amount }));
      const contestedTotal =
        pots.length > 0
          ? Math.round(pots.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) * 100) / 100
          : this.currentHandPotSize;
      const players = hc?.getState?.()?.players ?? [];
      const result = this.killSchedule.settle({
        handNumber: this.handCount,
        settings: this.currentHandKillSettings,
        variant: this.currentHandVariant ?? this.tableInfo?.game_variant ?? null,
        isTournament: this.isTournamentTable(),
        isBombHand: this.currentHandBombPot != null,
        asset: this.tableInfo?.arena?.asset === 'diamonds' ? 'diamonds' : 'chips',
        // The dealt BASE big blind; the threshold is always in base big blinds.
        baseBigBlind: hc?.getBlindSnapshot?.()?.bigBlind ?? Number(this.tableInfo?.big_blind),
        killHand,
        pots,
        awards: this.currentHandPerPotAwards.map((a) => ({
          userId: a.userId,
          potIndex: a.potIndex,
          low: a.low,
          board: a.board ?? null,
        })),
        contestedTotal,
        seatOf: (userId) => players.find((p) => p.user_id === userId)?.seat ?? null,
        cancellation: this.currentHandKillCancellation,
      });
      this.currentHandKillRecord = result.record;
    } catch (error) {
      reportError(error, 'ServerTableEngine.kill_pot_settle_failed');
    }
  }

  /**
   * RESTORE THE PENDING KILL (kill-v1), the restoreButtonFromHistory pattern.
   *
   * The pending kill is written into the triggering hand's own hand_history
   * row (`kill_pot.next_kill`), atomically with that hand. A kill hand writes
   * its row only when it settles, so a kill hand abandoned by a crash leaves
   * the trigger row as the table's last hand and the re-dealt hand is still
   * the kill hand. Read only at a fixed-limit cash table - the only kind that
   * can have set a kill - including one switched 'off' since, so the next deal
   * records that kill as cancelled rather than silently forgetting it. Never
   * fatal: a table that cannot read its history deals base-limit hands.
   */
  protected async restoreKillFromHistory(): Promise<void> {
    if (!this.tableInfo || this.isTournamentTable()) return;
    if (!isFixedLimitVariant(this.tableInfo.game_variant)) return;
    try {
      const { data, error } = await supabase
        .from('hand_history')
        .select('id, hand_number, kill_pot')
        .eq('table_id', this.tableId)
        .order('hand_number', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        // A database without hand_history.kill_pot (20260924034010 not yet
        // installed) cannot have recorded a kill, so there is none to restore;
        // loadKillSettings already said once that kill is off. Anything else
        // is a read that could not answer, and says so.
        if (isUndefinedColumnError(error)) return;
        console.warn(
          `[ServerTableEngine:${this.tableId}] Could not restore a pending kill (${error.message}).`
        );
        return;
      }
      const pending = pendingKillFromHistoryRow(data as never);
      this.killSchedule.restore(pending);
      if (pending) {
        console.log(
          `[ServerTableEngine:${this.tableId}] Pending ${pending.mode} kill restored for seat ` +
            `${pending.killerSeat} from hand #${pending.triggerHandNumber}`
        );
      }
    } catch (err) {
      console.warn(
        `[ServerTableEngine:${this.tableId}] Kill restore threw (${(err as Error)?.message}).`
      );
    }
  }

  /**
   * Snapshot fields for the felt's kill indicators, shared by every broadcast
   * payload (like bombPotSnapshotFields).
   *
   *  - `kill_hand`: THIS hand's frozen kill, straight from the controller that
   *    sizes it, or null on a base-limit hand.
   *  - `kill_next`: the kill scheduled for the NEXT hand, or null. A pending
   *    kill that the current hand is already playing is not "next".
   */
  protected killPotSnapshotFields(): {
    kill_hand: {
      mode: 'half' | 'full';
      small_bet: number;
      big_bet: number;
      kill_blind: number;
      killer_seat: number;
      killer_user_id: string;
      killer_blind_slot: 'none' | 'sb' | 'bb';
      chained: boolean;
    } | null;
    kill_next: {
      mode: 'half' | 'full';
      small_bet: number | null;
      big_bet: number | null;
      kill_blind: number | null;
      killer_seat: number;
      killer_user_id: string;
    } | null;
  } {
    const k = this.handController?.getKillHandState?.() ?? null;
    const pending = this.killSchedule.getPending();
    const next = pending && pending.triggerHandNumber !== k?.triggerHandNumber ? pending : null;
    const stakes = next
      ? killStakes({
          baseBigBlind: Number(this.tableInfo?.big_blind),
          mode: next.mode,
          asset: this.tableInfo?.arena?.asset === 'diamonds' ? 'diamonds' : 'chips',
        })
      : null;
    return {
      kill_hand: k
        ? {
            mode: k.mode,
            small_bet: k.smallBet,
            big_bet: k.bigBet,
            kill_blind: k.killBlind,
            killer_seat: k.killerSeat,
            killer_user_id: k.killerUserId,
            killer_blind_slot: k.killerBlindSlot,
            chained: k.chained,
          }
        : null,
      kill_next: next
        ? {
            mode: next.mode,
            small_bet: stakes?.ok ? stakes.smallBet : null,
            big_bet: stakes?.ok ? stakes.bigBet : null,
            kill_blind: stakes?.ok ? stakes.killBlind : null,
            killer_seat: next.killerSeat,
            killer_user_id: next.killerUserId,
          }
        : null,
    };
  }

  /**
   * THE JUDGED VPIP OF EVERY SEAT (Dan 2026-09-04), refreshed at each hand
   * boundary on a table that runs the floor. Read by the horse brain for its
   * OWN row, so a horse at an Action / Madness table widens toward the floor
   * instead of being stood up every ten hands (10.5: a horse obeys the floor
   * identically, and obeying it means staying above it). Empty on a table
   * with no rule, and after a failed read - the brain then plays its prior.
   */
  protected nitStatus: Map<string, NitSeatStatus> = new Map();
  private preparedNitStatus: Promise<Map<string, NitSeatStatus>> | null = null;

  /** Optional timing wrapper overridden by ServerTableEngineDealing for cash breach spans. */
  protected timeCashNitBranch<T>(_name: string, work: Promise<T>): Promise<T> {
    return work;
  }

  /**
   * Overlap the pure read-only `fn_nit_status` RPC with `prepareNextHand()` on
   * `nit_game = true` cash tables so it never adds a serial PostgREST round
   * trip after the seat reload (incident 1e532243). Consumed once by
   * `evictExpiredSitOuts()`.
   */
  protected startPreparedNitStatus(wrap?: <T>(work: Promise<T>) => Promise<T>): void {
    const raw = collectNitStatus(this.tableId);
    const work = wrap ? wrap(raw) : raw;
    // Observed by evictExpiredSitOuts(); prevent unhandled rejection if an
    // earlier guard exits the iteration before eviction runs.
    work.catch(() => new Map<string, NitSeatStatus>());
    this.preparedNitStatus = work;
  }

  protected clearPreparedNitStatus(): void {
    this.preparedNitStatus = null;
  }

  protected consumePreparedNitStatus(): Promise<Map<string, NitSeatStatus>> | null {
    const prepared = this.preparedNitStatus;
    this.preparedNitStatus = null;
    return prepared;
  }

  /**
   * `fn_nit_enforce` only mutates `ca_nit_warnings` or returns evictions when
   * (a) the table's floor is off (`required <= 0`, clearing stale warnings),
   * (b) a seated player is under the floor (`evict === true`), or (c) a seated
   * player has an open warning (`warned === true`). When `fn_nit_status`
   * already returned a clean row for every currently seated player, calling
   * `fn_nit_enforce` is a guaranteed no-op round trip. Any missing seat,
   * failed/empty read, zero floor, under-floor flag, or open warning falls
   * through to `collectNitEnforce(this.tableId)`.
   */
  protected canSkipNitEnforce(
    status: Map<string, NitSeatStatus>,
    seatedIds: readonly string[]
  ): boolean {
    if (!(status instanceof Map) || status.size === 0 || seatedIds.length === 0) return false;
    for (const userId of seatedIds) {
      if (!status.has(userId)) return false;
    }
    for (const row of status.values()) {
      if (row.required <= 0 || row.evict || row.warned) return false;
    }
    return true;
  }

  /** The three floor inputs handed to a Horse decision for `userId`, and
   * written beside that decision's stored public node. One source for both,
   * so what a replay reads is what the decision read. `nitStatus` only
   * changes at a hand boundary, so the values are the same when the action is
   * accepted as when it was decided. */
  protected horseVpipDecisionInputs(userId: string): HorseVpipDecisionInputs {
    const row = this.nitStatus.get(userId);
    return {
      vpipFloor: this.vpipFloor(),
      vpipWindowHands: row?.window ?? Number(this.tableInfo?.maintain_hands ?? 10),
      ownVpip: row ? { hands: row.hands, vpip: row.vpip } : undefined,
    };
  }

  /** The floor a seat at this table must keep, percent; 0 when there is none. */
  protected vpipFloor(): number {
    if (this.tableInfo?.nit_game !== true) return 0;
    const min = Number(this.tableInfo?.maintain_percent_min ?? 0);
    return Number.isFinite(min) && min > 0 ? min : 0;
  }

  /**
   * FULL SCHEDULER PERSISTENCE (2026-08-28): last serialized scheduler state
   * written to tables.bomb_pot_sched_state — the change detector that keeps
   * the per-hand write down to one row only when something actually moved.
   */
  protected bombPotSchedPersistedJson: string | null = null;

  /**
   * SEPARATE BOMB BUTTON (spec §5.3): the bomb hands' own button seat when
   * bomb_pot_button_policy = 'separate'. Advances clockwise per bomb hand;
   * the regular rotation never sees bomb hands. Persisted in the scheduler
   * state jsonb (key `b`) so it survives restarts like everything else.
   */
  protected bombButtonSeat: number | null = null;

  /**
   * MANUAL BOMB: PUSHED, NOT POLLED (2026-08-29).
   *
   * MANUAL_NEXT_HAND must reach the engine before the next hand is dealt, and
   * the only mechanism it had was the engine ASKING — one round trip at the
   * top of every hand, on every bomb-enabled table, forever, for a flag that
   * is false essentially always, sitting on the hand-start critical path.
   *
   * `fn_request_manual_bomb_pot` now broadcasts on the `table:<id>` topic this
   * engine already opens for its own sends. This flag is what the broadcast
   * sets. The claim it triggers is unchanged and still atomic, so hearing the
   * broadcast twice — or hearing it in the same hand the throttled column read
   * also reports it — still fires exactly one bomb.
   *
   * A broadcast is best-effort by nature: an engine that restarted between the
   * click and the hand never hears it. That is what the throttled read is for
   * (see refreshRakeConfig, which now carries the column). The poll is demoted
   * from once per hand to once per refresh that was already happening; it is
   * not deleted, because a request must never be lost.
   */
  protected manualBombPushed = false;

  /**
   * Open the manual-bomb listener. Idempotent, and a failure to subscribe is
   * survivable — the throttled column read still finds the request.
   *
   * 2026-09-06: this used to open a Realtime channel named `table:<id>` PER
   * TABLE. One engine holds one Realtime socket and a socket caps at 100
   * channels, so 76 bomb-pot tables plus a channel per live tournament put the
   * engine permanently over the cap — 123,219 `ChannelRateLimitReached` errors
   * in 24 hours, and an unknown share of tables not listening at all. Every
   * table now registers on ONE shared channel (`engine:bomb-requests`) and the
   * bus dispatches by `table_id`. See server/src/services/BombRequestBus.ts.
   */
  protected subscribeManualBomb(): void {
    subscribeBombRequests(this.tableId, () => {
      this.manualBombPushed = true;
    });
  }

  /** Stop listening. Called from stop(); safe when never subscribed. */
  protected unsubscribeManualBomb(): void {
    unsubscribeBombRequests(this.tableId);
  }

  /**
   * Snapshot fields for the felt's bomb-pot indicators, shared by every
   * broadcast payload in ServerTableEngine. `bomb_pot_in` keeps its legacy
   * contract (hands until the bomb, 1 = next hand, null = no countdown);
   * `bomb_pot_next_at` is the timed mode's due timestamp (epoch ms) so the
   * client can render a clock instead of a hand counter (spec §15.2).
   */
  protected bombPotSnapshotFields(): {
    bomb_pot_in: number | null;
    bomb_pot_next_at: number | null;
    /**
     * WHY THE PROMISED BOMB HAS NOT ARRIVED (2026-08-29).
     *
     * A due bomb waits for `minPlayers` and the engine said nothing about it —
     * `isPending()` existed and had no production caller, so the felt showed
     * "BOMB POT NEXT HAND" and then dealt a normal hand, and another, and
     * another, with no way for anyone at the table to find out why.
     *
     * Null unless a bomb is genuinely waiting on the count; when it is, this
     * is how many players it is waiting for, so the pill can say so.
     */
    bomb_pot_waiting_for: number | null;
  } {
    if (!this.tableInfo) {
      return { bomb_pot_in: null, bomb_pot_next_at: null, bomb_pot_waiting_for: null };
    }
    const s = bombPotSettingsFromTable(this.tableInfo);
    const dueAt = this.bombPotScheduler.nextBombDueAt(s);
    /**
     * THE ANNOUNCE WINDOW IS ENFORCED HERE, NOT ON THE CLIENT (2026-08-29).
     *
     * `bomb_pot_announce_seconds` lets a host keep the timed clock quiet until
     * the bomb is close. It was read into tableInfo and then never used by the
     * engine: the snapshot published the exact due timestamp to every player,
     * every broadcast, and the ONLY thing honouring the setting was a
     * `remainMs > announce * 1000` test in the client's render.
     *
     * A host who sets a five-minute window is asking for the detonation time
     * to be secret until then. Shipping it in every snapshot and asking the
     * browser not to draw it is not a secret — anyone reading the websocket
     * has the number, which on a table with a forced ante is an edge over the
     * players who cannot. A rule about what players may know has to be
     * enforced where the knowledge is handed out.
     *
     * The client check stays: it is what makes the pill disappear mid-session
     * without waiting for the next snapshot, and it is now a presentation
     * detail rather than the whole enforcement.
     */
    const announceSec = Number(this.tableInfo.bomb_pot_announce_seconds ?? 0);
    const withheld = dueAt !== null && announceSec > 0 && dueAt - Date.now() > announceSec * 1000;
    // Seats dealt into the CURRENT hand is the number the scheduler gates on.
    // Falling back to the seated roster keeps the pill honest between hands.
    const dealtIn = this.seatedPlayers.filter((p) => !p.is_sitting_out).length;
    const waitingFor =
      s.enabled && this.bombPotScheduler.isPending() && dealtIn < s.minPlayers
        ? s.minPlayers
        : null;
    return {
      bomb_pot_in: this.bombPotScheduler.handsUntilDue(s),
      bomb_pot_next_at: withheld ? null : dueAt,
      bomb_pot_waiting_for: waitingFor,
    };
  }

  /**
   * Re-read the table's and club's rake settings so an owner's change takes
   * effect without restarting the engine. Called at the top of each hand and
   * throttled — tableInfo is otherwise loaded once per engine lifetime, and at
   * 500+ live tables a per-hand read of two rows is real load for a value that
   * changes perhaps twice a year.
   *
   * Deliberately best-effort: on any error the previous values stand.
   *
   * ── IT IS NOT ONLY RAKE ANY MORE (2026-09-09, lane E of the must-move audit)
   *
   * "A value that changes perhaps twice a year" was true of every column this
   * read, and stopped being true at Gate 5. A cluster table's rules are now
   * written by `fn_cash_apply_ruleset` on EVERY tick from the template its
   * players chose the game by, so the ante, the VPIP floor, run-it-N-times,
   * seven-deuce, the straddle switches, the buy-in band and the action clock
   * are all values the database can change under a running engine.
   *
   * They were not in this read. `this.tableInfo` has exactly three writers -
   * `start()` (once per process), `refreshBlinds()` (tournaments only) and
   * this method - so every one of them was a boot-time snapshot held until the
   * engine restarted.
   *
   * MEASURED: on 2026-09-09 the realignment turned antes off on 19 live
   * Classic tables and bombs off on 24. The bomb half followed within this
   * method's 60-second throttle because those columns were already here. The
   * ante half would have gone on being collected until each table's next
   * restart, on a game sold as "No Antes".
   *
   * The hourly :55 restart caps the damage at an hour. That is luck, not a
   * fix (10.11/10.12), so the whole templated rule set is read here now.
   * A rule the player was sold under the game's name follows the row.
   */
  private rakeClubEmbedUnavailable = false;

  protected async refreshRakeConfig(force = false): Promise<void> {
    if (!this.tableInfo || this.isTournamentTable()) return;
    const now = Date.now();
    if (!force && now - this.lastRakeRefreshAtMs < RAKE_CONFIG_TTL_MS) return;
    this.lastRakeRefreshAtMs = now;
    try {
      // Sequenced BEFORE the request goes out: this read carries the halt
      // columns too, and a late answer must not overrule a newer one.
      const haltReadSeq = this.beginDealingHaltRead();
      const baseColumns =
        'union_id, rake_percent, rake_cap_bb, bomb_pot_enabled, bomb_pot_frequency, bomb_pot_ante_multiplier, bomb_pot_double_board, bomb_pot_board_count, bomb_pot_trigger_mode, bomb_pot_interval_seconds, bomb_pot_min_players, bomb_pot_ante_fixed, bomb_pot_variant, bomb_pot_button_policy, bomb_pot_announce_seconds, bomb_pot_manual_pending, dealing_halted_at, dealing_halted_reason, ante_enabled, ante, big_blind_ante_enabled, nit_game, maintain_percent_min, maintain_hands, career_percent_min, run_it_mode, run_it_twice, allow_run_it_twice, run_it_twice_enabled, insurance_enabled, seven_deuce_enabled, seven_deuce_amount, straddle_enabled, auto_utg_straddle, voluntary_straddle, min_buy_in, max_buy_in, action_time_seconds, game_variant, game_type, tournament_id, cluster_id, role, main_index, lifecycle, status, is_template, all_in_or_fold, pineapple_holdem, cap_enabled, bbj_percent, small_blind, big_blind';
      // 2026-11-20: Embed club rake defaults through fk_tables_club_id so the
      // throttled refresh pays ONE PostgREST round-trip instead of two serial
      // trips on load_next_hand_inputs at 150+ concurrent tables. Falls back to
      // the two-step read if PostgREST reports PGRST200 (schema-cache reload).
      const ruleRead = supabase
        .from('tables')
        .select(
          this.rakeClubEmbedUnavailable
            ? baseColumns
            : `${baseColumns}, club:clubs!fk_tables_club_id(default_rake_percent, rake_cap, union_id)`
        )
        .eq('id', this.tableId)
        .maybeSingle();
      // KILL POTS (kill-v1): read beside the rule set, never inside it. A
      // database without the kill columns would otherwise fail the read above
      // and silently stop every rule below from following the row. Both reads
      // are in flight together, so this adds no latency; the kill read never
      // rejects (see readKillSettingsForRefresh).
      const killRead = this.readKillSettingsForRefresh();
      const ruleRes = await ruleRead;
      let tableRow: Record<string, any> | null = (ruleRes.data ?? null) as Record<
        string,
        any
      > | null;
      let ruleErr = ruleRes.error;
      if (ruleErr && !this.rakeClubEmbedUnavailable) {
        const code = String((ruleErr as { code?: unknown }).code ?? '');
        if (code.startsWith('PGRST20')) {
          this.rakeClubEmbedUnavailable = true;
          const fallback = await supabase
            .from('tables')
            .select(baseColumns)
            .eq('id', this.tableId)
            .maybeSingle();
          tableRow = (fallback.data ?? null) as Record<string, any> | null;
          ruleErr = fallback.error;
        }
      }
      /* Lightning 2.0 Phase 5. Applied HERE - before the Diamond refusal below
         and before the `tableRow && this.tableInfo` block - on purpose. A halt
         is not a rule a boundary can refuse: it is an operational stop, and a
         Diamond table whose rules were rewritten to something the arena will
         not admit must still stop dealing when its Cluster says so. It is also
         the only assignment in this method that is not a "rule the player was
         sold under the game's name". */
      this.applyDealingHaltFromRow(tableRow, haltReadSeq);
      /* A DIAMOND TABLE'S RULES DO NOT LEAVE THE BOUNDARY UNDER IT (2026-09-11,
         restated 2026-09-12 when straddles and run it twice were admitted).

         Everything below re-reads the row roughly once a minute and applies
         it, which is right for a chip club: the rules follow the row. For an
         arena table it was a hole, because admission is the only OTHER place
         the Diamond boundary is checked, so a column flipped afterwards was
         honoured here whatever it said.

         The fix is not to freeze an arena table. A staff door may legitimately
         turn straddles or run it twice on for a table that is already running,
         and both are inside the boundary now, so the refreshed row SHOULD be
         applied and the table picks the change up without a restart. What must
         never be applied is a row the boundary would no longer admit - rake, a
         jackpot percentage, insurance, a bomb pot, a variant, or a run-it
         column that has gone unset. Those are refused here and the table keeps
         dealing under the rules its players sat down to, with the refusal
         recorded rather than silently swallowed. */
      if (tableRow && this.tableInfo && (this.tableInfo as any).arena?.asset === 'diamonds') {
        try {
          // The boundary of the table's own kind: a tournament table is held
          // to the tournament boundary, a cash table to the cash one.
          assertDiamondTable(tableRow as unknown as Record<string, unknown>);
        } catch (error) {
          console.error(
            `[refreshRakeConfig] Diamond table ${this.tableId} rules changed to something the ` +
              `arena boundary refuses; keeping the admitted rules. ${String(error)}`
          );
          return;
        }
      }
      if (tableRow && this.tableInfo) {
        // Adoption keeps live chairs; cached cluster identity must follow it.
        this.tableInfo.cluster_id = tableRow.cluster_id ?? undefined;
        this.tableInfo.role = tableRow.role ?? undefined;
        this.tableInfo.main_index = tableRow.main_index ?? undefined;
        this.tableInfo.lifecycle = tableRow.lifecycle ?? undefined;
        this.tableInfo.rake_percent = tableRow.rake_percent ?? undefined;
        this.tableInfo.rake_cap_bb = tableRow.rake_cap_bb ?? undefined;
        this.tableInfo.union_id = tableRow.union_id;
        this.tableInfo.bomb_pot_enabled = (tableRow as any).bomb_pot_enabled ?? false;
        this.tableInfo.bomb_pot_frequency = (tableRow as any).bomb_pot_frequency ?? 0;
        this.tableInfo.bomb_pot_ante_multiplier = (tableRow as any).bomb_pot_ante_multiplier ?? 2;
        this.tableInfo.bomb_pot_double_board = (tableRow as any).bomb_pot_double_board ?? false;
        this.tableInfo.bomb_pot_board_count = (tableRow as any).bomb_pot_board_count ?? undefined;
        this.tableInfo.bomb_pot_trigger_mode = (tableRow as any).bomb_pot_trigger_mode ?? null;
        this.tableInfo.bomb_pot_interval_seconds =
          (tableRow as any).bomb_pot_interval_seconds ?? null;
        this.tableInfo.bomb_pot_min_players = (tableRow as any).bomb_pot_min_players ?? undefined;
        this.tableInfo.bomb_pot_ante_fixed = (tableRow as any).bomb_pot_ante_fixed ?? null;
        this.tableInfo.bomb_pot_variant = (tableRow as any).bomb_pot_variant ?? null;
        this.tableInfo.bomb_pot_button_policy = (tableRow as any).bomb_pot_button_policy ?? null;
        this.tableInfo.bomb_pot_announce_seconds =
          (tableRow as any).bomb_pot_announce_seconds ?? null;
        // 2026-08-29: THE BACKSTOP FOR THE PUSH. fn_request_manual_bomb_pot
        // broadcasts, and manualBombPushed is normally how the engine hears
        // about a request. A broadcast is best-effort, so an engine that
        // restarted between the click and the hand would never hear it — this
        // read, which was already happening on its own throttle, catches that.
        // Latching rather than assigning: the flag is cleared only by a
        // successful claim, so a stale `false` here cannot un-arm a push that
        // arrived a moment ago.
        if ((tableRow as any).bomb_pot_manual_pending === true) {
          this.manualBombPushed = true;
        }
        // An owner who turns bomb pots ON mid-session gets the listener here,
        // rather than having to wait for an engine restart to be able to fire
        // a manual bomb at all.
        if (this.tableInfo.bomb_pot_enabled === true) this.subscribeManualBomb();

        /* ── THE TEMPLATED RULES, RE-READ (2026-09-09, lane E) ──────────────
           Everything below is a rule the PLAYER was sold under the game's
           name - Classic "No Antes, No Bombs, No VPIP Floor", Action "Small
           Blind Ante ...", Madness "Big Blind Ante ...". Until today only the
           bomb half of that promise was re-read; the rest was sampled once in
           start() and held for the life of the process.

           On 2026-09-09 the realignment migration turned the ante off on 19
           live Classic tables and the bombs off on 24. The bombs stopped
           inside a minute. THE ANTES WOULD HAVE KEPT BEING COLLECTED until
           each engine's next restart, in a game whose own card says it has
           none. Forced money out of a stack is not a cosmetic mismatch.

           The hourly :55 restart bounded that at one hour, which is why it
           never showed up as a flood. A defect that a restart happens to wash
           away is not fixed (CLAUDE.md 10.11/10.12); it is the platform
           getting lucky on a clock. So the rules follow the row. */
        // KILL POTS (kill-v1): the next hand boundary reads these. A pending
        // kill keeps the mode frozen into it; a hand in flight keeps its own.
        // An unreadable kill row (null) leaves the current values standing:
        // a read that could not answer never turns a kill on or off.
        const killRow = await killRead;
        if (killRow) {
          this.tableInfo.kill_mode = killRow.kill_mode ?? undefined;
          this.tableInfo.kill_threshold_bb = killRow.kill_threshold_bb ?? undefined;
        }
        this.tableInfo.ante_enabled = (tableRow as any).ante_enabled ?? undefined;
        this.tableInfo.ante = (tableRow as any).ante ?? undefined;
        this.tableInfo.big_blind_ante_enabled =
          (tableRow as any).big_blind_ante_enabled ?? undefined;
        this.tableInfo.nit_game = (tableRow as any).nit_game ?? undefined;
        this.tableInfo.maintain_percent_min = (tableRow as any).maintain_percent_min ?? undefined;
        this.tableInfo.maintain_hands = (tableRow as any).maintain_hands ?? undefined;
        this.tableInfo.career_percent_min = (tableRow as any).career_percent_min ?? undefined;
        this.tableInfo.run_it_mode = (tableRow as any).run_it_mode ?? undefined;
        this.tableInfo.run_it_twice = (tableRow as any).run_it_twice ?? undefined;
        this.tableInfo.allow_run_it_twice = (tableRow as any).allow_run_it_twice ?? undefined;
        this.tableInfo.run_it_twice_enabled = (tableRow as any).run_it_twice_enabled ?? undefined;
        this.tableInfo.insurance_enabled = (tableRow as any).insurance_enabled ?? undefined;
        (this.tableInfo as any).seven_deuce_enabled =
          (tableRow as any).seven_deuce_enabled ?? undefined;
        (this.tableInfo as any).seven_deuce_amount =
          (tableRow as any).seven_deuce_amount ?? undefined;
        this.tableInfo.straddle_enabled = (tableRow as any).straddle_enabled ?? undefined;
        (this.tableInfo as any).auto_utg_straddle =
          (tableRow as any).auto_utg_straddle ?? undefined;
        (this.tableInfo as any).voluntary_straddle =
          (tableRow as any).voluntary_straddle ?? undefined;
        this.tableInfo.min_buy_in = (tableRow as any).min_buy_in ?? undefined;
        this.tableInfo.max_buy_in = (tableRow as any).max_buy_in ?? undefined;
        this.tableInfo.action_time_seconds = (tableRow as any).action_time_seconds ?? undefined;

        /* The four run-it columns are not read directly at the offer; they are
           COMPILED into the RIT engine by applyRunItTwiceConfig. Refreshing
           the row without re-running it would leave the engine configured from
           the boot row, so the re-read would be silently ineffective for the
           one rule most likely to differ between two tables of one game.

           Insurance is deliberately NOT re-configured here: start() sets only
           `enabled` on that engine while other call sites also set houseMargin
           and offerTimeoutSeconds, so a partial re-configure mid-flow would
           drop them. applyRunItTwiceConfig only READS insurance_enabled (it
           returns it), so this is safe. The straddle and seven-deuce columns
           are read straight off tableInfo at the moment they matter, so the
           assignment above is the whole of their fix. */
        this.applyRunItTwiceConfig();
      }
      const rawEmbeddedClub = (tableRow as { club?: unknown } | null | undefined)?.club;
      const embeddedClub = (
        Array.isArray(rawEmbeddedClub) ? rawEmbeddedClub[0] : rawEmbeddedClub
      ) as {
        default_rake_percent?: number | null;
        rake_cap?: number | null;
        union_id?: string | null;
      } | null;
      if (embeddedClub && typeof embeddedClub === 'object') {
        const rakePercent = embeddedClub.default_rake_percent ?? null;
        const rakeCapBB = embeddedClub.rake_cap ?? null;
        const unionId = embeddedClub.union_id ?? null;
        this.clubRakeDefaults = {
          rakePercent,
          rakeCapBB,
          unionId,
        };
        const clubId = this.tableInfo?.club_id;
        if (clubId) {
          setClubDefaults(
            clubId,
            {
              default_rake_percent: rakePercent,
              rake_cap: rakeCapBB,
              union_id: unionId,
            },
            now
          );
        }
      } else {
        const clubId = this.tableInfo?.club_id;
        if (clubId) {
          const cachedClub = !force ? getClubDefaults(clubId, now) : null;
          if (cachedClub) {
            this.clubRakeDefaults = {
              rakePercent: cachedClub.default_rake_percent ?? null,
              rakeCapBB: cachedClub.rake_cap ?? null,
              unionId: cachedClub.union_id ?? null,
            };
          } else {
            const { data: clubRow } = await supabase
              .from('clubs')
              .select('default_rake_percent, rake_cap, union_id')
              .eq('id', clubId)
              .maybeSingle();
            if (clubRow) {
              const rakePercent = clubRow.default_rake_percent ?? null;
              const rakeCapBB = clubRow.rake_cap ?? null;
              const unionId = clubRow.union_id ?? null;
              this.clubRakeDefaults = {
                rakePercent,
                rakeCapBB,
                unionId: clubRow.union_id,
              };
              setClubDefaults(
                clubId,
                {
                  default_rake_percent: rakePercent,
                  rake_cap: rakeCapBB,
                  union_id: unionId,
                },
                now
              );
            }
          }
        }
      }
    } catch (err) {
      reportError(err, `ServerTableEngine.${this.tableId}.refreshRakeConfig_failed`);
    }
  }

  /**
   * KILL POTS (kill-v1): the kill columns for the throttled re-read.
   * loadKillSettings answers `off` for a database that does not have them yet
   * (logged once) and throws for anything else. Here a thrown read is REPORTED
   * and answered with null, which refreshRakeConfig treats as "keep what the
   * table already has": the rest of the rule set still follows the row, and a
   * blip never flips a kill setting. Never rejects.
   */
  protected async readKillSettingsForRefresh(): Promise<KillSettingsRow | null> {
    try {
      return await loadKillSettings(this.tableId);
    } catch (error) {
      reportError(error, `ServerTableEngine.${this.tableId}.kill_settings_read_failed`);
      return null;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // UTILITY
  // ═════════════════════════════════════════════════════════════════════════════

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * A NODE TIMER CAN WAKE BEFORE THE WALL CLOCK READS ITS DEADLINE (2026-11-23).
   *
   * The two between-hands beats are deadlines on Date.now(): the completion
   * hold ends at `lastHoldDeadlineMs` and the rest at `nextHandNotBeforeMs`.
   * Each was waited out with one `setTimeout(deadline - Date.now())`, and that
   * is not the same thing. Node counts a timer in whole milliseconds of
   * libuv's loop clock - a monotonic clock floored to the millisecond, and on
   * Linux the 1 ms CLOCK_MONOTONIC_COARSE whenever its resolution allows -
   * while Date.now() floors the wall clock, whose sub-millisecond phase is
   * unrelated to it. A timer of n ms is therefore only guaranteed more than
   * n - 2 ms of real time, and it can wake while Date.now() still reads the
   * deadline minus 1 or 2. Measured 2026-11-23 (Node 22): 29 of 600 deals in
   * the noUnintendedDelayBetweenHands fixture started at the rest deadline
   * minus 1 ms, and CI read `expected 1499 to be >= 1500` on PR #11817.
   *
   * A beat is "not before" its deadline, so after the timer a residue of at
   * most NODE_TIMER_EARLY_WAKE_MAX_MS is waited out with one more timer padded
   * by the same bound; by the same arithmetic that timer cannot wake before
   * the deadline. A larger residue is not a timer waking early - the wall
   * clock stepped back, or a test's sleep did not advance it - and is not
   * waited: the timer already served the beat on the monotonic clock, and a
   * clock step must never stretch a beat.
   */
  static readonly NODE_TIMER_EARLY_WAKE_MAX_MS = 2;

  /** Sleep until Date.now() reads `deadlineMs`, never before it (see NODE_TIMER_EARLY_WAKE_MAX_MS). */
  protected async sleepUntil(deadlineMs: number): Promise<void> {
    const left = deadlineMs - Date.now();
    if (!(left > 0)) return;
    await this.sleep(left);
    const residue = deadlineMs - Date.now();
    if (residue > 0 && residue <= ServerTableEngineBase.NODE_TIMER_EARLY_WAKE_MAX_MS)
      await this.sleep(residue + ServerTableEngineBase.NODE_TIMER_EARLY_WAKE_MAX_MS);
  }

  /**
   * THE QUIET TOURNAMENT TABLE BACKS OFF (2026-09-16).
   *
   * The wait-for-players loop above read `table_seats` every five seconds for
   * every table below its deal minimum, for as long as it stayed there. On a
   * tournament table that is where a decided event's last player sits until
   * the event is finished, and on 2026-09-16 there were 2,069 of them: 18,205
   * of the 22,018 database requests the engine made in one 45-second sample
   * were this one read, 128 of 128 connections in the process's HTTPS pool
   * were busy with 250 to 720 requests queued behind them, a one-row read
   * measured 350 to 1,400 ms from inside the process, the elimination sweeps
   * that would have finished those events waited in that same queue, and the
   * event-loop delay sat at 274 ms. The poll that waits for a table to fill
   * was the reason the platform could not finish the events that would have
   * emptied it.
   *
   * A cash table keeps its five seconds: anyone may sit down from the lobby
   * at any moment. A tournament table's roster changes only when its manager
   * moves someone in, seats a late registrant, or closes it, so an unchanged
   * roster doubles the pause each look (5, 10, 20, 40, then 60 seconds), any
   * change resets it, and `wakeWaitingForPlayers` lets the manager end a
   * pause the instant it has seated someone. The cap stays far below the
   * 180-second zombie rebuild, and `markProgress()` still runs every look.
   */
  static readonly WAIT_FOR_PLAYERS_POLL_MS = 5_000;
  static readonly WAIT_FOR_PLAYERS_MAX_POLL_MS = 60_000;
  static readonly WAIT_FOR_PLAYERS_EMPTY_CASH_MAX_POLL_MS = 30_000;
  private waitForPlayersPollMs = ServerTableEngineBase.WAIT_FOR_PLAYERS_POLL_MS;
  private waitForPlayersWake: (() => void) | null = null;

  /**
   * The pause before the next roster read.
   * - Tournament tables: doubles on an unchanged roster (5 -> 10 -> 20 -> 40 -> 60s),
   *   resets to 5s on any roster change or wake.
   * - Cash tables with 0 seated players: backs off (5 -> 10 -> 20 -> 30s) while
   *   dormant; resets immediately to 5s on any roster change, seated player, or wake.
   */
  protected nextWaitForPlayersPollMs(rosterChanged: boolean): number {
    const base = ServerTableEngineBase.WAIT_FOR_PLAYERS_POLL_MS;
    if (this.isTournamentTable()) {
      if (rosterChanged) {
        this.waitForPlayersPollMs = base;
        return base;
      }
      const current = this.waitForPlayersPollMs;
      this.waitForPlayersPollMs = Math.min(
        current * 2,
        ServerTableEngineBase.WAIT_FOR_PLAYERS_MAX_POLL_MS
      );
      return current;
    }
    if (rosterChanged || (this.seatedPlayers?.length ?? 0) > 0) {
      this.waitForPlayersPollMs = base;
      return base;
    }
    const current = this.waitForPlayersPollMs;
    this.waitForPlayersPollMs = Math.min(
      current * 2,
      ServerTableEngineBase.WAIT_FOR_PLAYERS_EMPTY_CASH_MAX_POLL_MS
    );
    return current;
  }

  /** The wait loop's pause: this engine's sleep, which a seat arrival or a stop ends early. */
  protected waitForPlayersPause(ms: number): Promise<void> {
    // A move can arrive during the awaited roster work, when no sleeper
    // exists to wake. Its recorded owner must send the loop back to the real
    // pause gate instead of admitting another sleep. Keep this check and
    // sleeper registration synchronous so a new wake cannot fall between them.
    if (this.tournamentMovePauseOwners.size > 0) return Promise.resolve();
    let wake!: () => void;
    const woken = new Promise<void>((resolve) => {
      wake = resolve;
    });
    this.waitForPlayersWake = wake;
    return Promise.race([this.sleep(ms), woken]).finally(() => {
      if (this.waitForPlayersWake === wake) this.waitForPlayersWake = null;
    });
  }

  /**
   * Someone was seated here by a path this engine's own reads did not see (a
   * tournament move, a late registration): look now, and look every five
   * seconds again until the roster settles.
   */
  wakeWaitingForPlayers(): void {
    this.waitForPlayersPollMs = ServerTableEngineBase.WAIT_FOR_PLAYERS_POLL_MS;
    this.waitForPlayersWake?.();
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // FIX 137: Bible V8 §7.17 — CRASH RECOVERY HELPERS
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * Save a snapshot of the current hand state to the database.
   * Called after every successful action and after hand start.
   * The snapshot excludes the `deck` field (not JSON-serializable).
   */
  /**
   * C15 FIX (2026-08-09): coalesce snapshot writes instead of paying one per action.
   *
   * saveSnapshot() serializes the whole hand state and does one upsert.
   * It was fired after EVERY accepted action — 20 to 80 writes per hand per
   * table — which at 500+ tables is enough on its own to saturate the connection
   * pool. And it buys very little today: rehydrate() is never called and
   * checkCrashRecovery() abandons in-flight hands (see B10), so the snapshot's
   * only live consumers are forensics and getActiveHandSnapshotFull.
   *
   * Rather than drop it (which would foreclose resume-after-restart) this
   * coalesces: write immediately if the last write is old enough, otherwise mark
   * dirty and let one trailing timer do it. Bursty streets collapse to ~1 write
   * per second per table while the LAST state of any burst is still persisted —
   * which is the state a crash would actually need.
   */
  protected requestSnapshot(): void {
    this.snapshotDirty = true;
    const since = Date.now() - this.lastSnapshotAtMs;
    if (since >= ServerTableEngineBase.SNAPSHOT_MIN_INTERVAL_MS) {
      this.detachTableWork('flushSnapshot', this.flushSnapshot());
      return;
    }
    if (this.snapshotTimer) return; // a trailing write is already queued
    this.snapshotTimer = this.tableTimeout(
      'snapshot_trailing_write',
      () => {
        this.snapshotTimer = null;
        this.detachTableWork('flushSnapshot', this.flushSnapshot());
      },
      ServerTableEngineBase.SNAPSHOT_MIN_INTERVAL_MS - since
    );
    // Never hold the process open for a snapshot.
    this.snapshotTimer.unref?.();
  }

  /**
   * Write now if anything changed since the last write. Safe to call spuriously.
   * Gameplay-triggered snapshots stay best-effort; terminal teardown opts into a
   * rejection so its owner receives an honest cleanup certificate.
   */
  protected async flushSnapshot(rejectOnFailure = false): Promise<void> {
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }

    for (;;) {
      let write = this.snapshotFlushPromise;
      if (!write) {
        if (!this.snapshotDirty) return;
        this.snapshotDirty = false;
        this.lastSnapshotAtMs = Date.now();
        write = this.saveSnapshot();
        this.snapshotFlushPromise = write;
      }

      try {
        await write;
      } catch (error) {
        /* Gameplay remains best-effort; teardown observes the same writer. */
        if (rejectOnFailure) throw error;
        return;
      } finally {
        if (this.snapshotFlushPromise === write) {
          this.snapshotFlushPromise = null;
          this.notifyParkedPauseReadyIfDrained();
        }
      }

      // An action may have dirtied the snapshot while the prior write was in
      // flight. A teardown caller has already fenced actions and therefore
      // drains this loop to a stable point without letting a writer outlive it.
      if (this.snapshotFlushPromise && this.snapshotFlushPromise !== write) continue;
      if (!this.snapshotDirty) return;
    }
  }

  private cachedSnapshotHandConfig: {
    controller: HandController;
    handNumber: number;
    gameVariant: GameVariant;
    smallBlind: number;
    bigBlind: number;
    ante: number | undefined;
    isTournament: boolean;
    seatCount: number | null;
    bbjPercent: number | null | undefined;
    rakePercent: number | null | undefined;
    rakeCapBB: number | null | undefined;
    unionId: string | null | undefined;
    clubRakeDefaults: {
      rakePercent: number | null;
      rakeCapBB: number | null;
      unionId?: string | null;
    } | null;
    diamondRakeSchedule: ReturnType<HandController['getDiamondRakeScheduleSnapshot']>;
    config: HandConfig;
  } | null = null;

  protected resolveSnapshotHandConfig(): HandConfig {
    const controller = this.handController!;
    const info = this.tableInfo!;
    const gameVariant = this.dealtGameVariant() as GameVariant;
    const isTournament = this.isTournamentTable();
    const seatCount = this.tableSeatCount();
    const bbjPercent = (info as any)?.bbj_percent as number | null | undefined;
    const rakePercent = info.rake_percent;
    const rakeCapBB = info.rake_cap_bb;
    const unionId = info.union_id;
    const clubRakeDefaults = this.clubRakeDefaults;
    const diamondRakeSchedule = controller.getDiamondRakeScheduleSnapshot();

    const cached = this.cachedSnapshotHandConfig;
    if (
      cached &&
      cached.controller === controller &&
      cached.handNumber === this.handCount &&
      cached.gameVariant === gameVariant &&
      cached.smallBlind === info.small_blind &&
      cached.bigBlind === info.big_blind &&
      cached.ante === info.ante &&
      cached.isTournament === isTournament &&
      cached.seatCount === seatCount &&
      cached.bbjPercent === bbjPercent &&
      cached.rakePercent === rakePercent &&
      cached.rakeCapBB === rakeCapBB &&
      cached.unionId === unionId &&
      cached.clubRakeDefaults === clubRakeDefaults &&
      cached.diamondRakeSchedule === diamondRakeSchedule
    ) {
      return cached.config;
    }

    const fullRakeConfig = this.getFullRakeAndBBJConfig();

    const config: HandConfig = {
      tableId: this.tableId,
      handNumber: this.handCount,
      gameVariant: this.dealtGameVariant() as GameVariant,
      smallBlind: info.small_blind,
      bigBlind: info.big_blind,
      ante: info.ante,
      // RAKE-AUDIT 2026-07-24: same tournament guard + BBJ default-enabled as
      // the primary hand-config site — see buildHandConfig comments there.
      rakeConfig: isTournament
        ? { percent: 0, cap: 0, noFlopNoDrop: true }
        : {
            cashPolicy: { version: 1, scope: this.getRakeOverride()?.scope ?? 'standard' },
            percent: fullRakeConfig.rakePercent,
            cap: fullRakeConfig.rakeCap,
            noFlopNoDrop: true,
            // FIX 166: Bible V8 §7.19 — player-count-based rake caps
            // (heads-up = 50% everywhere; 3-handed = 75% on a nine-max table
            // and the full cap on a 6/7/8-max one, Dan 2026-09-14).
            playerCountCaps: getPlayerCountCaps(fullRakeConfig.rakeCap, seatCount),
          },
      /* The snapshot records how this hand WAS priced, so it carries the
         Diamond schedule the live controller is holding rather than a fresh
         read that could differ from it. Null on every chip hand. */
      diamondRakeSchedule,
      bbjConfig: {
        enabled: !isTournament && fullRakeConfig.bbjEnabled && (bbjPercent ?? 100) > 0,
        feeBB: fullRakeConfig.bbjFeeBB,
        minPotBB: fullRakeConfig.rules.minPotBB,
        minPlayersDealt: fullRakeConfig.rules.minPlayersDealt,
      },
    };

    this.cachedSnapshotHandConfig = {
      controller,
      handNumber: this.handCount,
      gameVariant,
      smallBlind: info.small_blind,
      bigBlind: info.big_blind,
      ante: info.ante,
      isTournament,
      seatCount,
      bbjPercent,
      rakePercent,
      rakeCapBB,
      unionId,
      clubRakeDefaults,
      diamondRakeSchedule,
      config,
    };

    return config;
  }

  protected async saveSnapshot(): Promise<void> {
    if (!this.handController || !this.tableInfo) return;

    const state = this.handController.getState();

    // Serialize state — exclude `deck` (internal Deck instance, not JSON-safe)
    const { deck, ...serializableState } = state as any;

    const config = this.resolveSnapshotHandConfig();

    await saveHandStateSnapshot({
      tableId: this.tableId,
      handNumber: this.handCount,
      stateJson: serializableState,
      configJson: config as unknown as Record<string, unknown>,
      dealerSeat: this.currentHandDealerSeat,
      playersJson: state.players.map((p) => ({
        seat: p.seat,
        user_id: p.user_id,
        username: p.username,
        stack: p.stack,
        is_horse: p.is_horse ?? false,
      })),
      stage: state.stage,
      // Phase 1.2 PR-D: pending deadlines.
      // Phase 1.2 PR-E: disconnect FSM states.
      //
      // These used to be a SECOND statement against the row the line above had
      // just inserted. Measured 2026-09-04: 1,210,782 such updates in one stats
      // window against 1,209,476 inserts, on the largest table in the database,
      // and only 16.5% of them HOT - so ~83% rewrote a ~1.7 KB tuple and all
      // three indexes to fill in two columns we already had in hand. Folded
      // into the insert. The row that lands is identical.
      pendingDeadlines: deadlineScheduler.persistPending(this.tableId),
      disconnectStates: this.disconnectEngine.getFsmStatesForTable(this.tableId),
    });
  }

  /**
   * Restore the completed hand identity used to validate parked time banks.
   * New deals allocate globally; this value identifies the previous boundary.
   * Unknown history must reject startup before a zero-hand checkpoint can
   * replace a saved bank. The existing startup owner handles the failure.
   */
  private async seedHandCountFromHistory(): Promise<void> {
    try {
      // ── 2026-08-17: why this query, and what it survived ──
      //
      // The first version ordered by hand_number DESC LIMIT 1 with NO index on
      // (table_id, hand_number) — only (table_id) and (table_id, created_at).
      // Postgres index-scanned the whole partition and SORTED it (cost 14218)
      // against a 10 GB / ~1.58M-row table, so it blew the statement timeout on
      // exactly the tables this seed matters most for. Seen in production:
      //
      //   [ServerTableEngine:87fc21ed-...] Could not seed hand counter
      //   (canceling statement due to statement timeout) - continuing from #0
      //
      // That table had 12,919 prior hands and restarted at #1 regardless. A
      // bounded 500-row read through the created_at index shipped as a stopgap
      // (113 ms, an approximation of MAX rather than MAX).
      //
      // 2026-08-17, later the same day: THE INDEX NOW EXISTS, so this is the
      // exact MAX again rather than the bounded approximation described above.
      //   idx_hand_history_table_handnum (table_id, hand_number DESC), 55 MB
      // Re-measured on 87fc21ed, the table that used to time out:
      //   Index Only Scan, Heap Fetches: 1, Execution Time 3.481 ms
      // (previously: index scan of the whole partition + Sort, cost 14218,
      // cancelled by the statement timeout).
      // .maybeSingle() not .single(): a table that has never dealt a hand
      // returns zero rows, and .single() raises PGRST116 on zero rows.
      const data = await this.retryStartRead('start_seed_hand_count', async () => {
        const { data, error } = await supabase
          .from('hand_history')
          .select('hand_number')
          .eq('table_id', this.tableId)
          .order('hand_number', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error) throw error;
        return data;
      });
      if (!this.lifecycleCanMutate()) return;

      const last = data ? Number((data as { hand_number?: number }).hand_number ?? NaN) : 0;
      if (!Number.isSafeInteger(last) || last < 0) {
        throw new Error('Invalid persisted hand number');
      }
      if (!this.lifecycleCanMutate()) return;
      this.handCount = last;
      if (last > 0) {
        console.log(
          `[ServerTableEngine:${this.tableId}] Last persisted hand on this table: #${last}`
        );
      }
    } catch (err) {
      console.error(
        `[ServerTableEngine:${this.tableId}] Cannot restore hand identity (${(err as Error)?.message})`
      );
      throw err;
    }
  }

  /**
   * EVICT SEATS THAT HAVE OUTSTAYED THE SIT-OUT RULE.
   *
   * Dan 2026-08-25: "IF YOU ARE SITTING OUT IT NEVER KICKS YOU OFF THE TABLE.
   * YOU CAN LITERALLY HOLD THAT SEAT FOREVER. IT SHOULD BE 2 ORBITS OR 5
   * MINUTES, WHICHEVER IS FIRST AND YOU GET AUTO BOOTED."
   *
   * The rule was implemented and lived in ONE place: the dealing loop. And the
   * dealing loop is not running in precisely the situation the player is
   * describing — `start()` parks in a wait-for-players loop until the table has
   * enough seats to deal, and only then launches it. A table with one seated
   * player (which GameServer deliberately keeps an engine alive for), or one
   * that fell below AutoStart, never reaches the sweep at all. The last person
   * at the table sits out and holds the seat indefinitely, and the five-minute
   * clock never runs because nothing ever asks it the time.
   *
   * Extracted here so both the wait loop and the dealing loop can call it.
   * `countOrbit` is true only when a hand is actually being dealt — an idle tick
   * is not an orbit.
   *
   * Cash tables only: a tournament sit-out is blinded off by design and must
   * never be stood up.
   */
  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  ONE DOOR OUT FOR A BUSTED SEAT (final sweep, 2026-09-08)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * A busted player who is not coming back leaves through THIS, whether they
   * are a human who let the rebuy prompt lapse or a horse at its stop-loss or
   * with no treasury behind it. Before this helper there were five copies of
   * the exit and they disagreed in three ways the felt can see:
   *
   *   - the human copy went through atomicCashout (the money path, so the exit
   *     is on the ledger's books) and emitted `seat_left` AFTER the write
   *     confirmed; the four horse copies called markSeatAsLeft by hand;
   *   - three of the four horse copies emitted no `seat_left` at all, so a
   *     busted horse's seat cleared on every client only when a snapshot
   *     happened to be diffed - the exact tell the 10.5 comment on the fourth
   *     copy was written to remove;
   *   - the fourth emitted `seat_left` BEFORE the write, so a failed write
   *     left every client showing an empty chair with the row still occupied.
   *
   * Same door, same order, same event, same reason, for everyone (CLAUDE.md
   * 10.5). Returns true when the seat is confirmed released. On any failure it
   * reports, leaves the roster and every tracker exactly as they were, and
   * returns false: an unknown outcome is not a leave, and the next sweep asks
   * the same cashout again under the same idempotency key.
   */
  protected async releaseBustedSeat(
    player: { user_id: string; seat_number: number; username?: string; occupancy_id?: string },
    reason: 'busted_no_rebuy' | 'busted_insufficient_chips' | 'busted_stop_loss' | 'busted_unfunded'
  ): Promise<boolean> {
    try {
      /* atomicCashout, not markSeatAsLeft-by-hand: it takes the seat lock,
         credits any residual stack through atomic_credit_wallet_and_log under
         an idempotency key, and stamps left_at - all in one RPC. The stack is
         zero here by definition, so no chips move, but the exit is on the
         money path's books either way (CLAUDE.md 11.5). */
      await atomicCashout(player.user_id, this.tableId, player.seat_number, {
        leaveMode: 'forced',
        ...(this.clusterLightningEnabled === true || this.dealingHaltLock
          ? { requireUnfunded: true }
          : {}),
        occupancyId: player.occupancy_id,
      });
    } catch (err) {
      reportError(err, 'ServerTableEngine.' + this.tableId + '.busted_release_cashout', {
        userId: player.user_id,
        seat: player.seat_number,
        reason,
      });
      return false;
    }
    if (
      this.seatedPlayers.some(
        (p) => p.user_id === player.user_id && p.occupancy_id !== player.occupancy_id
      )
    )
      return false;
    // The event goes out only once the row says the chair is empty.
    this.hub?.emitEvent(this.tableId, {
      type: 'seat_left',
      table_id: this.tableId,
      seat: player.seat_number,
      user_id: player.user_id,
      mid_hand: false,
      reason,
      timestamp: Date.now(),
    });
    this.chipContinuity.forget(player.user_id);
    this.disconnectEngine.unregisterPlayer(this.tableId, player.user_id);
    this.forgetTimeBank(player.user_id);
    this.straddleEngine.removePlayer(this.tableId, player.user_id);
    this.preActionEngine.removePlayer(this.tableId, player.user_id);
    this.recordBustedSeatReleasedThisHand(player);
    this.rebuyPauseWake?.();
    return true;
  }

  protected async evictExpiredSitOuts(opts: {
    countOrbit: boolean;
    /**
     * The sit-out clock alone (a parked Lightning anchor, 2026-10-26): the
     * away-blind, nit and abandoned-seat rules judge this table's sockets and
     * hands, and a Lightning player plays in their room, not here.
     */
    sitOutOnly?: boolean;
    /** Judge only these players (the parked anchor's row-confirmed sit-outs). */
    onlyUsers?: ReadonlySet<string>;
  }): Promise<void> {
    if (this.isTournamentTable()) return;
    // THE FREEZE (CLAUDE.md 13.5): this sweep stands players up and cashes
    // them out. The wait loop and the dealing loop both park on
    // `maintenancePaused` before reaching it, but that flag is this engine's
    // memory and the freeze is the platform's; an engine booted mid-break has
    // the one and not the other. The gate the law names, here, so it holds
    // from every call site.
    if (isMaintenanceFrozen()) return;
    const releaseSeatBoundary = await this.acquireSeatBoundary();
    try {
      while (this.postHandTasksPromise) {
        const settlement = this.postHandTasksPromise;
        await settlement;
        if (this.postHandTasksPromise === settlement) break;
      }
      if (this.terminal || isMaintenanceFrozen()) return;
      const originalOccupancies = new Map(
        this.seatedPlayers
          .filter((p) => !opts.onlyUsers || opts.onlyUsers.has(p.user_id))
          .map((p) => [p.user_id, { ...p }])
      );
      const seatedIds = [...originalOccupancies.keys()];
      if (seatedIds.length === 0) return;

      const sitOutEvictable = this.disconnectEngine.tickSitOutsAndCollectEvictions(
        this.tableId,
        seatedIds,
        { countOrbit: opts.countOrbit }
      );
      // Dan 2026-08-23, BINDING: away-blind cap. "IF A PLAYER IS AWAY FROM THE
      // CASH GAME TABLE, ONCE THEY LOSE ONE BB AND ONE SB THEY MUST BE AUTO
      // REMOVED." Collected together so one pass removes the seat once.
      const blindEvictable = opts.sitOutOnly
        ? []
        : this.disconnectEngine.collectAwayBlindEvictions(this.tableId, seatedIds);

      // Dan 2026-08-25, table-creation parity: NIT GAME. `nit_game` and its three
      // numbers were columns the creation page wrote and nothing read, while the
      // toggle's own tooltip promised a "Penalty for tight play".
      //
      // The rule is a QUERY (fn_nit_evictions) rather than engine state, because
      // ca_hand_facts already stores VPIP per player per hand from the same
      // derivation the player's own HUD shows. A second counter here would be a
      // second answer, and the two would part company the first time this process
      // restarted mid-session.
      //
      // GATED ON THE COLUMN so the round trip never happens on a table without the
      // rule — which is every table today. A failure returns an empty list: a
      // stats query that cannot answer must not throw anyone out of a hand they
      // were entitled to play.
      //
      // Merged into this shared method 2026-08-25: it arrived on main inside the
      // inline block this method replaced, and it belongs wherever the other two
      // eviction reasons live — including the start-up wait loop.
      const nitEvictable: string[] = [];
      if (!opts.sitOutOnly && this.tableInfo?.nit_game === true) {
        // The board every seat is judged on, kept for the brain (Dan
        // 2026-09-04). Read beside the eviction, at the same boundary, from the
        // same rows, so what a horse steers by is what it is stood up on.
        // Overlapped with prepareNextHand() on the dealing path (incident
        // 1e532243); falls back to an inline read whenever no prepared read is
        // pending (startup wait loop, retry, direct call).
        const preparedNit = this.consumePreparedNitStatus();
        this.nitStatus = await (preparedNit ??
          this.timeCashNitBranch('nit_status', collectNitStatus(this.tableId)));
        const nits = this.canSkipNitEnforce(this.nitStatus, seatedIds)
          ? []
          : await this.timeCashNitBranch('nit_enforce', collectNitEnforce(this.tableId));
        for (const n of nits) {
          console.log(
            `[ServerTableEngine:${this.tableId}] nit game: ${n.userId} is at ` +
              `${n.vpip}% VPIP over ${n.hands} hands, table requires ${n.required}%`
          );
          nitEvictable.push(n.userId);
        }
      } else {
        this.clearPreparedNitStatus();
      }

      // 2026-09-04: a seat nobody is behind for five minutes, never sat out and
      // never charged a blind (a quiet table), is released on the same clock
      // as a sit-out. See DisconnectEngine.collectAbandonedSeatEvictions.
      const abandonedEvictable = opts.sitOutOnly
        ? []
        : this.disconnectEngine.collectAbandonedSeatEvictions(this.tableId, seatedIds);

      const blindEvictSet = new Set(blindEvictable);
      const nitEvictSet = new Set(nitEvictable);
      const abandonedEvictSet = new Set(abandonedEvictable);
      // HIT AND RUN: a blinded-off seat is not evicted by any clock; it is
      // released by releaseLeavesHeldByClock once its owed hands are played.
      const evictable = Array.from(
        new Set([...sitOutEvictable, ...blindEvictable, ...nitEvictable, ...abandonedEvictable])
      ).filter((id) => !this.isBlindedOff(id));
      if (evictable.length === 0) return;

      // Dan 2026-08-26, binding: "a player can never leave the table while they
      // are all in. they must wait for the hand to be finished." An eviction is
      // still a departure, and this one cashes the seat out. Both call sites are
      // between hands today, so this should never fire - which is the point: the
      // safety was call-site placement rather than a check, and a future caller
      // would not know that. leaveTable() refuses the same case explicitly.
      const evictHand = this.handController?.getState();

      const departed = new Set<string>();
      let evicted = 0;
      for (const userId of evictable) {
        if (this.terminal || isMaintenanceFrozen()) break;
        const seated = originalOccupancies.get(userId);
        if (
          !seated ||
          !this.seatedPlayers.some(
            (p) =>
              p.user_id === userId &&
              p.occupancy_id === seated.occupancy_id &&
              p.seat_number === seated.seat_number
          )
        )
          continue;
        const evictSelf = evictHand?.players.find((p) => p.user_id === userId);
        if (evictSelf?.is_all_in && !evictSelf.is_folded) {
          console.log(
            `[ServerTableEngine:${this.tableId}] NOT evicting ${userId} - all-in in a live hand`
          );
          continue;
        }
        // Folding removes winning eligibility, not a participant's unsettled
        // contribution. Every live-hand participant waits for settlement.
        if (evictSelf) continue;
        // Presence can change while an eligibility read or an earlier
        // player's cashout is awaited. Recheck this original occupant now,
        // without charging another orbit.
        const stillTimedOut = this.disconnectEngine
          .tickSitOutsAndCollectEvictions(this.tableId, [userId], { countOrbit: false })
          .includes(userId);
        const stillAway =
          !opts.sitOutOnly &&
          this.disconnectEngine.collectAwayBlindEvictions(this.tableId, [userId]).includes(userId);
        const stillAbandoned =
          !opts.sitOutOnly &&
          this.disconnectEngine
            .collectAbandonedSeatEvictions(this.tableId, [userId])
            .includes(userId);
        if (!stillTimedOut && !stillAway && !stillAbandoned && !nitEvictSet.has(userId)) continue;
        const awayBlindEvict = blindEvictSet.has(userId) && stillAway;
        const nitEvict = !awayBlindEvict && nitEvictSet.has(userId);
        const abandonedEvict =
          !awayBlindEvict &&
          !nitEvict &&
          !stillTimedOut &&
          abandonedEvictSet.has(userId) &&
          stillAbandoned;
        // HIT AND RUN (owner 2026-11-06): a sit-out, away or abandoned seat
        // that still owes hands in profit is not cashed out by the clock - that
        // would be the hit and run itself. It is blinded off for the hands it
        // owes, exactly as a confirmed early leave is. The VPIP boot (Dan
        // 2026-09-05) stays a system exit with its two-hour bar.
        // ENGINE REPLACEMENT (2026-11-11): an empty mirror is not an answer.
        // Ask the database for this seat's session before a clock cashes out
        // a seat that may still owe hands; if it cannot answer, the system
        // exit proceeds as before, so no seat is ever held on a guess.
        if (!nitEvict && !this.chipContinuity.row(userId)) {
          await this.chipContinuity.evaluate([{ user_id: userId, active: false }]);
          if (!this.lifecycleCanMutate()) return;
        }
        if (!nitEvict && this.chipContinuity.leaveLock(userId, seated.stack).locked) {
          const hands = this.chipContinuity.leaveLock(userId, seated.stack).handsRemaining;
          console.log(
            `[ServerTableEngine:${this.tableId}] not evicting ${userId} - ${hands} hands owed in profit; blinded off instead`
          );
          this.holdLockedLeave(userId, hands);
          continue;
        }
        console.log(
          awayBlindEvict
            ? `[ServerTableEngine:${this.tableId}] evicting ${userId} - away, already charged one SB and one BB`
            : nitEvict
              ? `[ServerTableEngine:${this.tableId}] evicting ${userId} - below this nit game's VPIP floor`
              : abandonedEvict
                ? `[ServerTableEngine:${this.tableId}] evicting ${userId} - gone for 5 minutes with nobody behind the seat`
                : `[ServerTableEngine:${this.tableId}] evicting ${userId} - sat out past the 2-orbit / 5-minute limit`
        );
        try {
          // BOOTED FOR LOW VPIP = BARRED FOR TWO HOURS (Dan 2026-09-05): the
          // database writes the bar from this leave mode; every other eviction
          // stays a plain system exit.
          await atomicCashout(userId, this.tableId, seated.seat_number, {
            occupancyId: seated.occupancy_id,
            ...(nitEvict ? { leaveMode: 'vpip_evicted' as const } : {}),
          });
          if (
            this.seatedPlayers.some(
              (p) => p.user_id === userId && p.occupancy_id !== seated.occupancy_id
            )
          )
            continue;
          departed.add(seated.occupancy_id!);
          evicted++;
          this.hub?.emitEvent(this.tableId, {
            type: 'seat_left',
            table_id: this.tableId,
            seat: seated.seat_number,
            user_id: userId,
            mid_hand: false,
            reason: awayBlindEvict
              ? 'away_blind_cap'
              : nitEvict
                ? 'nit_game_vpip'
                : abandonedEvict
                  ? 'abandoned_seat'
                  : 'sit_out_timeout',
            timestamp: Date.now(),
          });
          this.disconnectEngine.unregisterPlayer(this.tableId, userId);
          this.forgetTimeBank(userId);
          this.straddleEngine.removePlayer(this.tableId, userId);
          this.preActionEngine.removePlayer(this.tableId, userId);
          this.leaveHeldByClock.delete(userId);
          this.chipContinuity.forget(userId);
        } catch (err) {
          reportError(err, 'ServerTableEngine.' + this.tableId + '.sitout_evict_cashout');
          // Keep the roster and tracking until the next pass confirms departure.
          // Retrying through a different helper would discard the eviction mode.
        }
      }
      this.seatedPlayers = this.seatedPlayers.filter(
        (p) => !p.occupancy_id || !departed.has(p.occupancy_id)
      );
      if (evicted > 0) this.wakeClusterGame('seat_left');
    } finally {
      releaseSeatBoundary();
    }
  }

  /**
   * PUT SITTING-OUT PLAYERS BACK IN THE CHAIR THEY LEFT.
   *
   * Restart fidelity, Dan 2026-08-25. The engine writes `table_seats
   * .is_sitting_out` on every PLAYER_SAT_OUT / PLAYER_SAT_BACK and, until now,
   * never read it back — `loadSeatedPlayers` did not even select the column.
   * DisconnectEngine's sit-out set is in memory, so a restart between hands
   * emptied it and the very next deal dealt cards, and took blinds, from
   * players who had sat out. Every client meanwhile read the column and
   * correctly showed them as out: the felt and the database disagreed, and the
   * felt was the one taking money.
   *
   * REGISTER FIRST. This is the whole reason the first version of this method
   * did nothing at all: `DisconnectEngine.sitOut()` opens with
   * `const state = this.playerStates.get(key); if (!state) return;`, and that
   * Map is only ever populated by `registerPlayer`, which runs inside dealHand.
   * At boot it is empty, so every sitOut() here returned at the guard — while
   * the console.log below still announced a restore that had not happened. A
   * log that lies is worse than no log: it makes the bug unfindable.
   *
   * `registerPlayer` is idempotent (it returns early when the key exists), so
   * calling it here cannot disturb a player the dealing loop has already set up.
   *
   * Called from BOTH the start-up wait loop and the dealing loop's seat sweep,
   * so a seat that appears later — someone mid-buy-in when the engine booted —
   * still gets its state applied. Never un-sits anyone: sitting back in is a
   * player action, and a stale `false` must not override a live sit-out.
   */
  protected restoreSitOutsFromSeats(): void {
    for (const p of this.seatedPlayers) {
      if (p.is_sitting_out !== true) continue;
      if (this.disconnectEngine.isSittingOut(this.tableId, p.user_id)) continue;
      /* "I'M BACK" IS NOT UNDONE BY A ROW READ BEFORE IT LANDED (launch audit
         2026-10-05). Sitting back in clears the sit-out in memory at once and writes
         `is_sitting_out = false` without waiting. This method runs on every
         pass, and a roster read already in flight still says `true`, with the
         ORIGINAL `sit_out_at`. Restoring from it sat the player out again
         seconds after they were told they were back, on the old clock: a
         player who returned at 4:50 could be evicted and cashed out at 5:00.

         A sit-out row whose stamp is not later than the moment this engine
         took the player back describes the sit-out that just ended. It is
         skipped. A row stamped AFTER the return is a new sit-out the database
         knows about, and is restored as before. */
      const backAtMs = this.returnedFromSitOutAtMs.get(p.user_id);
      if (backAtMs !== undefined) {
        const rowStampMs = p.sit_out_at ? Date.parse(p.sit_out_at) : NaN;
        if (!Number.isFinite(rowStampMs) || rowStampMs <= backAtMs) continue;
        this.returnedFromSitOutAtMs.delete(p.user_id);
      }
      this.disconnectEngine.registerPlayer(this.tableId, p.user_id);
      /* THE CLOCK COMES FROM THE DATABASE, NOT FROM now() (2026-08-28).
       *
       * This call used to omit the fourth argument, so sitOut() stamped
       * `sitOutSince = Date.now()`. That single line is why the five-minute
       * cash eviction never fired in production: this method runs on every
       * pass of BOTH the start-up wait loop and the dealing loop, so every
       * engine restart — deploy, lease change, killForRestart, watchdog —
       * silently handed every sat-out seat a fresh five minutes. A table whose
       * engine recycled more often than that could never evict anyone, and the
       * player kept the seat indefinitely.
       *
       * `sit_out_at` is written by a database trigger on the transition into
       * sitting out and cleared on the way out, so it is the only stamp in the
       * system that a restart cannot move. Falling back to now() when it is
       * absent keeps a pre-migration row working rather than pinning it at
       * epoch 0 and evicting it instantly. */
      const stampedAt = p.sit_out_at ? Date.parse(p.sit_out_at) : NaN;
      this.disconnectEngine.sitOut(
        this.tableId,
        p.user_id,
        'voluntary',
        Number.isFinite(stampedAt) ? stampedAt : undefined
      );
      // Report the OUTCOME, not the attempt.
      if (this.disconnectEngine.isSittingOut(this.tableId, p.user_id)) {
        console.log(
          `[ServerTableEngine:${this.tableId}] Restored sit-out for ${p.user_id} from table_seats`
        );
      } else {
        reportError(
          new Error(`sit-out restore had no effect for ${p.user_id}`),
          'ServerTableEngine.sit_out_restore_no_effect'
        );
      }
    }
  }

  /**
   * WRITE THE CASH ENTRY HOLD DOWN, SO A DEPLOY CANNOT CANCEL IT.
   *
   * Dan 2026-08-30. `waitingForBB`, `postBBWhenClear` and `postingBBToEnter`
   * are Sets on this process and every push to `server/**` redeploys it. The
   * dealing loop's first-iteration block then adds every seated player to
   * `knownPlayerIds` AND `dealtInUserIds` — right for someone who really was
   * playing before the restart, wrong for someone who was being HELD, who came
   * back released, unbilled and button-eligible. One deploy, three house rules
   * switched off: the wait, "no free hands", and "a new player never gets the
   * button".
   *
   * Fire-and-forget on purpose, in the house style of the other seat-state
   * writes. This is a DURABILITY improvement over a Set in memory; awaiting it
   * inside the dealing loop would put a network round trip between a player
   * tapping a button and the engine acting on it, to protect against a restart
   * landing inside a few hundred milliseconds. The in-memory set stays
   * authoritative for the running process; this column is only ever read by
   * `restoreEntryHoldsFromSeats()` on boot.
   *
   * Scoped to the original occupancy and the live seat (`left_at IS NULL`),
   * so neither a historical row nor a replacement stay can receive it.
   */
  /**
   * WRITE ORDER IS THE STATE (2026-08-30). persistEntryHold is fire-and-forget
   * by design, but two forgotten fires can land out of order — and did, in
   * production: a player who sat down in the very seat the big blind was
   * arriving at was registered ('waiting') and released (null) in the same
   * loop iteration, the two HTTP writes raced, and the CLEAR lost. The row
   * then said 'waiting' for a player the engine was actively dealing — which
   * is harmless right up until the next restart, when
   * restoreEntryHoldsFromSeats would re-hold a player who had already paid
   * their way in. Seat 7, table 08746c1a, 2026-08-31 00:27 UTC: entry_hold
   * was still 'waiting' when the seat was evicted ten minutes after the
   * player posted a live big blind. One chain per user, so a user's writes
   * apply in the order the engine decided them; different users still write
   * concurrently. Entries are removed when their chain drains, so the map
   * stays bounded by in-flight writers, not by table lifetime.
   */
  private entryHoldWriteChains: Map<string, Promise<void>> = new Map();

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  A TABLE THAT CANNOT DEAL HOLDS NOBODY FOR A BLIND
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Waiting for the big blind exists so a newcomer cannot enter behind the
   * blinds and take the button for free. It is a rule about a hand that is
   * being dealt. On a table that is NOT dealing it is a deadlock, and on
   * 2026-09-11 it was holding seven live must-move tables shut:
   *
   *   tbl      | seated | waiting | active | oldest | hands in 30m
   *   2755c54c |      6 |       5 |      1 |  94min |            0
   *   1c45cada |      6 |       5 |      1 |  94min |            0
   *   9e851fff |      6 |       5 |      1 |  94min |            0
   *   1dc09e13 |      4 |       3 |      1 |  94min |            0
   *   e670d636 |      4 |       3 |      1 |  34min |            0
   *   5fceabfd |      2 |       1 |      1 |   7min |            0
   *   140532e7 |      2 |       1 |      1 |   6min |            0
   *
   * Every one of the 129 open cluster tables that was seated-but-not-dealing
   * was a table with a waiter on it, and no other table was stuck: the
   * correlation was exact. The cycle is closed and cannot break itself -
   * `activePlayers` excludes a waiter, so the deal gate sees one player and
   * sleeps; no deal means the big blind never moves; the big blind never
   * moving means the natural release at the top of the loop never fires. The
   * only other way out is the player tapping "post to enter", and these were
   * horses, which never tap. Six funded seats sat at a dead table for an hour
   * and a half while the floor showed the game as running.
   *
   * So: while the table cannot deal, nobody waits. There is no blind in
   * flight to dodge, the next deal is the table's first hand and its blinds
   * post by position - which is exactly what the dealing loop already says
   * about its own first iteration. The released seat is NOT seeded into
   * `dealtInUserIds`: it has never been dealt a hand here, so "a new player
   * never gets the button" still holds on the hand it enters.
   *
   * THIS IS NOT THE FREE RELEASE DAN REVERSED, and the difference is the
   * whole point. Dan 2026-08-26, binding: "Every single player needs to
   * either wait for the BB or post when entering a cash game... no free hands
   * or coming in behind the blinds" - which killed a release that let a
   * waiter in on the NEXT TICK of a running table, behind blinds that had
   * already been posted. Nothing here runs at a running table. The gate above
   * this call has already decided the table cannot deal, so there are no
   * blinds to come in behind and no hand to come in behind it: every seat
   * enters on the same hand and that hand posts its blinds by position,
   * identical to six players opening a brand-new table, which this engine
   * already deals without making anyone wait. `EntryPostingAndButton` still
   * owns the running-table rule and is untouched.
   *
   * Only when the release actually starts the game. If the table would still
   * be short with everyone let in, the hold costs nothing and stays - it is
   * still a real hold for whenever the table fills.
   *
   * @returns how many seats were released, for the caller to log.
   */
  protected releaseWaitersNoBlindCanReach(): number {
    if (this.isTournamentTable()) return 0;
    if (this.waitingForBB.size === 0) return 0;

    // The deal gate's own predicate, minus the one exclusion under test.
    const dealableIgnoringTheWait = this.seatedPlayers.filter(
      (p) =>
        p.stack > 0 &&
        !this.disconnectEngine.isSittingOut(this.tableId, p.user_id) &&
        !this.isHeldForSwap(p.user_id)
    );
    if (dealableIgnoringTheWait.length < this.minPlayersToDeal()) return 0;

    let released = 0;
    for (const p of dealableIgnoringTheWait) {
      if (!this.waitingForBB.has(p.user_id)) continue;
      this.waitingForBB.delete(p.user_id);
      // Same write as the natural big-blind release: the seat owes nothing
      // from here, so a standing post agreement goes with the hold rather
      // than surviving to bill a second blind.
      this.postBBWhenClear.delete(p.user_id);
      this.postingBBToEnter.delete(p.user_id);
      this.persistEntryHold(p.user_id, { hold: null, agreed: false });
      released += 1;
    }
    if (released > 0) {
      console.log(
        `[ServerTableEngine:${this.tableId}] released ${released} seat(s) held for a big blind that could not arrive: ` +
          `${dealableIgnoringTheWait.length} funded seat(s) and nothing being dealt`
      );
    }
    return released;
  }

  protected persistEntryHold(
    userId: string,
    state: { hold: 'waiting' | 'posting' | null; agreed?: boolean }
  ): void {
    if (this.isTournamentTable()) return;
    // Bind before joining the queue: a later roster/table is not this target.
    const tableId = this.tableId;
    const matches = this.seatedPlayers.filter((seat) => seat.user_id === userId);
    const seatId = matches[0]?.seat_id;
    const occupancyId = matches[0]?.occupancy_id;
    if (
      matches.length !== 1 ||
      typeof seatId !== 'string' ||
      seatId.length === 0 ||
      typeof occupancyId !== 'string' ||
      occupancyId.length === 0
    ) {
      console.warn(
        `[ServerTableEngine:${tableId}] entry hold write skipped for ${userId.slice(0, 8)}: original seat occupancy unavailable or ambiguous`
      );
      return;
    }
    const patch: Record<string, unknown> = { entry_hold: state.hold };
    if (state.agreed !== undefined) patch.entry_post_agreed = state.agreed;
    /* Promise.resolve() around the builder, deliberately. A PostgREST query
       builder is a THENABLE, not a Promise: it has `.then` and no `.catch`, so
       `void builder.then(...).catch(...)` does not compile — and without the
       `.catch` an unhandled rejection takes the engine down (that is what
       noUnhandledRejections.test.ts pins). Promise.resolve turns the thenable
       into a real Promise, which is the only shape that has both. */
    const prevWrite = this.entryHoldWriteChains.get(userId) ?? Promise.resolve();
    const thisWrite: Promise<void> = prevWrite
      .then(() =>
        Promise.resolve(
          supabase
            .from('table_seats')
            .update(patch)
            .eq('table_id', tableId)
            .eq('id', seatId)
            .eq('occupancy_id', occupancyId)
            .eq('user_id', userId)
            .is('left_at', null)
        )
      )
      .then(({ error }) => {
        if (error) {
          console.warn(
            `[ServerTableEngine:${tableId}] entry hold write failed for ${userId.slice(0, 8)}: ${error.message}`
          );
        }
      })
      // A fire-and-forget promise without a .catch() takes the process down on
      // an unhandled rejection, which for THIS write would mean a transient
      // network blip killing the engine to protect a durability nicety. The
      // in-memory set is still authoritative for the running process, so a
      // lost write costs only restart fidelity.
      .catch((err: unknown) => {
        console.warn(
          `[ServerTableEngine:${tableId}] entry hold write threw for ${userId.slice(0, 8)}:`,
          err
        );
      })
      // Drop the chain entry once it drains, IF this write is still the tail —
      // a later write may have chained past it already, and deleting that one
      // would let the write after it start unordered. Runs after the .catch,
      // so this promise can never reject.
      .then(() => {
        if (this.entryHoldWriteChains.get(userId) === thisWrite) {
          this.entryHoldWriteChains.delete(userId);
          this.notifyParkedPauseReadyIfDrained();
        }
      });
    this.entryHoldWriteChains.set(userId, thisWrite);
  }

  /**
   * PUT THE HOLD BACK, ONCE, ON BOOT.
   *
   * The counterpart of persistEntryHold. Runs exactly once per process — NOT
   * on every pass like `restoreSitOutsFromSeats`, and the difference matters:
   * sit-out state is a fact the database owns continuously, whereas an entry
   * hold is released by the engine itself mid-orbit. Re-reading it every pass
   * would race the fire-and-forget write that clears it and re-hold a player
   * the engine had just let in.
   *
   * A restored waiter is deliberately NOT added to `dealtInUserIds` by the
   * caller. They have never been dealt a hand here, so they must not be
   * button-eligible; that is half the hole this closes.
   */
  protected restoreEntryHoldsFromSeats(): void {
    if (this.entryHoldsRestored) return;
    this.entryHoldsRestored = true;
    if (this.isTournamentTable()) return;

    let restored = 0;
    for (const p of this.seatedPlayers) {
      const hold = (p as { entry_hold?: string | null }).entry_hold ?? null;
      const agreed = (p as { entry_post_agreed?: boolean | null }).entry_post_agreed === true;
      if (hold === 'waiting') {
        this.waitingForBB.add(p.user_id);
        if (agreed) this.postBBWhenClear.add(p.user_id);
        restored += 1;
      } else if (hold === 'posting') {
        // They paid to come in and the restart landed before the deal that
        // bills it. Put the debt back rather than the hold: they are entitled
        // to the next hand, and they owe the live big blind for it.
        this.postingBBToEnter.add(p.user_id);
        restored += 1;
      }
    }

    if (restored > 0) {
      console.log(
        `[ServerTableEngine:${this.tableId}] Restored ${restored} cash entry hold(s) from table_seats`
      );
    }
  }

  /**
   * PUT THE BUTTON BACK WHERE IT WAS.
   *
   * Dan 2026-08-25, BINDING: "IN THE EVENT OF AN ENGINE RESTART, WHILE PLAY IS
   * RUNNING, IT MUST ALWAYS RESTART IN THE SAME POSITION... EVERYTHING RESTARTS
   * EXACTLY AS IT WAS BEFORE THE RESTART."
   *
   * `lastButtonSeat` is declared `= 0` and nothing ever restored it. The
   * rotation reads that as "no hand dealt yet" and falls back to
   * `buttonSeats[0]` — THE LOWEST OCCUPIED SEAT NUMBER. So every engine restart
   * threw the button backwards to seat 1 regardless of where it actually was,
   * and the blinds were taken again from whoever sat in the seats behind it.
   * A player could pay the big blind, watch the engine restart, and pay it
   * again on the next hand. On a busy table that is real money, silently, every
   * deploy.
   *
   * The seat was already being written to `hand_history.button_seat` on every
   * settled hand and read by nobody (100% populated in production). Reading it
   * back costs one indexed row and closes the hole with no schema change.
   *
   * Deliberately NOT fatal: a table that cannot read its history still deals.
   * Losing the button costs one orbit of position; refusing to start costs the
   * whole table.
   */
  private async restoreButtonFromHistory(): Promise<void> {
    try {
      // Same (table_id, hand_number DESC) index seedHandCountFromHistory uses.
      /**
       * TWO ROWS, NOT ONE (2026-09-25, the dead button at every table size).
       * The last hand's small blind can be DEAD - nobody posted it because the
       * seat had just emptied - and then the only record of WHICH seat it was
       * at is the big blind post of the hand before. One extra row on the same
       * index is what keeps the next button honest across a restart in that
       * window.
       */
      const { data, error } = await supabase
        .from('hand_history')
        .select('button_seat, players, actions')
        .eq('table_id', this.tableId)
        .order('hand_number', { ascending: false })
        .limit(2);

      if (error) {
        console.warn(
          `[ServerTableEngine:${this.tableId}] Could not restore button seat (${error.message}) - ` +
            `it will start at the lowest occupied seat and blinds may be re-taken for one orbit.`
        );
        return;
      }

      type HistoryRow = {
        button_seat?: number;
        players?: Array<{ seat?: number; userId?: string }>;
        actions?: Array<{ seat?: number; action?: string; origin?: string }>;
      };
      const rows = (Array.isArray(data) ? data : data ? [data] : []) as HistoryRow[];
      const row = rows[0] ?? null;
      this.previousHandOccupants.clear();
      for (const player of row?.players ?? []) {
        if (player.seat && player.userId)
          this.previousHandOccupants.set(player.seat, player.userId);
      }
      const seat = Number(row?.button_seat ?? 0);
      /**
       * The big blind seat comes back with the button, derived from the same
       * row rather than stored separately: `players` carries the seats that
       * were dealt in and `button_seat` says where the button was, which is
       * all the blind walk needs. Without it a restart between two heads-up
       * hands leaves lastBigBlindSeat at 0, the dead-button rule stands down,
       * and the very bug it fixes reappears for one hand on every deploy.
       */
      const seats = Array.isArray(row?.players)
        ? row.players
            .map((p) => Number(p?.seat))
            .filter((s) => Number.isFinite(s) && s > 0)
            .sort((a, b) => a - b)
        : [];
      /**
       * The blind POSTS are the exact witness. `actions` carries every forced
       * post as {seat, action: 'sb' | 'bb', origin: 'forced'} (HandEvents,
       * FORCED_BETS_POSTED), so the seat that posted each blind is read
       * rather than re-walked, and a dead small blind shows up as a hand with
       * a big blind post and no small blind post. The walk stays as the
       * fallback for a row written before the posts were recorded.
       */
      const postedSeat = (r: HistoryRow | null | undefined, kind: 'sb' | 'bb'): number => {
        if (!Array.isArray(r?.actions)) return 0;
        for (const a of r.actions) {
          if (a && a.origin === 'forced' && a.action === kind) {
            const s = Number(a.seat);
            if (Number.isFinite(s) && s > 0) return s;
          }
        }
        return 0;
      };
      if (seats.length >= 2 && Number.isFinite(seat) && seat > 0) {
        const nextOf = (from: number) => seats.find((s) => s > from) ?? seats[0];
        const walkedSb = seats.length === 2 ? seat : nextOf(seat);
        const bbPosted = postedSeat(row, 'bb');
        const sbPosted = postedSeat(row, 'sb');
        this.lastBigBlindSeat = bbPosted > 0 ? bbPosted : nextOf(walkedSb);
        // A dead small blind sat where the hand before posted its big blind.
        const deadSbSeat = bbPosted > 0 && sbPosted === 0 ? postedSeat(rows[1], 'bb') : 0;
        this.lastSmallBlindSeat = sbPosted > 0 ? sbPosted : deadSbSeat > 0 ? deadSbSeat : walkedSb;
      }
      if (Number.isFinite(seat) && seat > 0) {
        this.lastButtonSeat = seat;
        console.log(
          `[ServerTableEngine:${this.tableId}] Button restored to seat ${seat} from the last settled hand`
        );
      }
    } catch (err) {
      console.warn(
        `[ServerTableEngine:${this.tableId}] Button restore threw (${(err as Error)?.message}) - ` +
          `starting from the lowest occupied seat.`
      );
    }
  }

  /** Longest pause between two asks of a frozen retained-hand door. */
  static readonly RETAINED_HAND_THAW_POLL_MAX_MS = 5_000;

  /**
   * THE FREEZE IS A WAIT, NOT A CRASH (2026-10-15).
   *
   * fn_ca_resume_hand_submission keeps a retained hand behind the platform
   * freeze: HAND_SUBMISSION_PLATFORM_FROZEN while fn_platform_frozen() holds,
   * HAND_SUBMISSION_MAINTENANCE_BUSY while the cutover holds its lock. This
   * used to throw out of start() as `start_failed:start_load_table`, so on
   * every engine-replacing break each cash table with a retained hand was
   * killed, written to engine_recovery_events and rebuilt into the same
   * answer every few seconds until the thaw (2026-10-07 to 2026-10-09: three
   * tables, 130 to 480 kills per break; ClubArenaEngineKillStorm).
   *
   * Nothing about the hand is wrong and nothing a rebuild does can change the
   * answer, so this generation keeps its lease and asks the same door again
   * when the freeze lifts: at the engine's own thaw edge or after a short
   * pause, whichever comes first. Each answer is a fresh read from the
   * database, so it stamps progress; the reaper is not asked to condemn a
   * table that is waiting on the break exactly as a parked table does. The
   * wait ends the moment this generation stops being the current owner, and
   * the caller's existing fence then returns without dealing.
   */
  private async resumeRetainedHandAcrossTheFreeze(
    leaseGeneration: string
  ): Promise<{ handNumber: number; submissionId: string } | null> {
    let waitingOn: string | null = null;
    let waitingSinceMs = 0;
    for (let attempt = 1; ; attempt++) {
      try {
        const retained = await resumeRetainedHandSubmission(
          this.tableId,
          INSTANCE_ID,
          leaseGeneration
        );
        if (waitingOn) {
          console.log(
            `[ServerTableEngine:${this.tableId}] Retained hand door reopened after ` +
              `${Math.round((Date.now() - waitingSinceMs) / 1000)}s (${waitingOn})`
          );
        }
        return retained;
      } catch (err) {
        if (!(err instanceof RetainedHandSubmissionFrozenError) || err.tableId !== this.tableId) {
          throw err;
        }
        if (!this.lifecycleCanMutate() || !this.hasCurrentEngineLeaseAuthority()) return null;
        if (waitingOn !== err.code) {
          if (!waitingOn) waitingSinceMs = Date.now();
          waitingOn = err.code;
          this.setLoopPhase('start_retained_hand_awaiting_thaw');
          console.log(
            `[ServerTableEngine:${this.tableId}] Retained hand waits for the thaw (${err.code}); ` +
              `holding this generation instead of rebuilding it`
          );
        }
        this.markProgress();
        await this.waitForRetainedHandThaw(
          Math.min(
            500 * 2 ** Math.min(attempt - 1, 4),
            ServerTableEngineBase.RETAINED_HAND_THAW_POLL_MAX_MS
          )
        );
        if (!this.lifecycleCanMutate() || !this.hasCurrentEngineLeaseAuthority()) return null;
      }
    }
  }

  /** Resolves at the engine's thaw edge or after `ms`, whichever is first. */
  private waitForRetainedHandThaw(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        unsubscribe();
        resolve();
      };
      const unsubscribe = onMaintenanceThaw(finish);
      void this.sleep(ms).then(finish).catch(finish);
    });
  }

  /**
   * Check for an incomplete hand snapshot on server startup.
   * Tournament admission installs a claimed original before startup. Legacy
   * snapshots without that private original retain their existing disposition
   * rules; they cannot manufacture a missing deck.
   */
  async checkCrashRecovery(): Promise<boolean> {
    if (this.f06MovementAdmission) throw new Error('f06_movement_only_no_snapshot_disposition');
    if (this.pendingOriginalContinuation) {
      this.handCount = Number(this.pendingOriginalContinuation.original.hand_number);
      return true;
    }
    const authority = this.getEngineLeaseAuthority();
    // Tournament managers perform this before F06 admission. Cash enters here
    // before legacy snapshot cleanup, under the current table generation.
    if (authority?.scope === 'cash' && authority.verified && authority.generation) {
      if (!this.hasCurrentEngineLeaseAuthority()) return false;
      // Name this step: a refusal here used to be reported under the last
      // retryStartRead phase (start_seed_hand_count), which sent the
      // 2026-11-21 dbbc148e kill storm to the wrong read for six hours.
      this.setLoopPhase('start_retained_hand_resume');
      const retained = await this.resumeRetainedHandAcrossTheFreeze(authority.generation);
      if (!this.lifecycleCanMutate() || !this.hasCurrentEngineLeaseAuthority()) return false;
      if (retained) {
        this.handCount = Math.max(this.handCount, retained.handNumber);
        await this.restoreButtonFromHistory();
        if (!this.lifecycleCanMutate() || !this.hasCurrentEngineLeaseAuthority()) return false;
        // The resumed hand is now the last settled one; so is its kill record.
        await this.restoreKillFromHistory();
        if (!this.lifecycleCanMutate() || !this.hasCurrentEngineLeaseAuthority()) return false;
      }
    }
    // Phase 1.2 PR-D: use the extended snapshot reader so pending deadlines
    // and disconnect states come back with the hand state. Full HandController
    // reconstruction still waits for a later PR; for now we log visibility
    // into what would rehydrate + mark the orphaned hand complete.
    // The read that failed 57 times on 2026-10-17 (see retryStartRead).
    const snapshot = await this.retryStartRead('start_crash_recovery', () =>
      getActiveHandSnapshotFull(this.tableId)
    );
    if (!this.lifecycleCanMutate()) return false;
    if (!snapshot) return false;

    /**
     * B10 FIX (2026-08-20): actually USE the persisted disconnect states.
     *
     * They were written on every snapshot and read back only to be counted in
     * this log line. The engine then restarted believing every seated player
     * was connected, so anyone who had dropped before the crash was handed a
     * full turn clock on every orbit until the heartbeat checker re-detected
     * them — the table paying that player's entire think-time, every hand, for
     * no reason.
     *
     * The HAND is still not resumed, and that remains the right call: players
     * keep their last-known stacks and a fresh hand is dealt. But connectivity
     * is a property of the PLAYER, not of the abandoned hand, so it survives.
     *
     * pending_deadlines is deliberately NOT rehydrated: every one of those
     * deadlines belongs to the hand we are about to abandon, so reinstating
     * them would fire turn timers for a hand that no longer exists. It is kept
     * in the snapshot for forensics (and for the full-resume work in PR-E),
     * which is why it is counted here rather than dropped from the write.
     */
    const restoredFsm = this.disconnectEngine.restoreFsmStates(
      this.tableId,
      snapshot.disconnectStates
    );

    console.warn(
      `[ServerTableEngine:${this.tableId}] CRASH RECOVERY: Found incomplete hand #${snapshot.handNumber} ` +
        `(stage: ${snapshot.stage}, last updated: ${snapshot.updatedAt}). ` +
        `${snapshot.pendingDeadlines.length} pending deadlines (not rehydrated - they belong to the abandoned hand), ` +
        `${Object.keys(snapshot.disconnectStates).length} disconnect-FSM entries, ${restoredFsm} restored. ` +
        `Marking hand complete and starting fresh - players retain their last-known stacks.`
    );

    // For now: mark the orphaned hand as complete so we don't get stuck.
    // Full state reconstruction (rebuilding HandController from snapshot) is
    // tracked in Phase 1.2 PR-E. The snapshot data IS preserved in the DB
    // for manual recovery/auditing if needed.
    await completeHandSnapshot(this.tableId, snapshot.handNumber);

    // Set handCount to continue from where we left off
    this.handCount = snapshot.handNumber;

    return true;
  }

  // ── Implemented by ServerTableEngineSeating (layer 2/8) ──
  protected abstract resolveOrphanedAddOns(): Promise<void>;
  protected abstract processPendingAddOns(players: SeatedPlayer[]): Promise<void>;

  // ── Implemented by ServerTableEngineTurns (layer 3/8) ──
  protected abstract resumeContinuationTimeBankActivation(event: TimeBankEvent): void;
  protected abstract clearTurnTimer(): void;
  protected abstract rearmTurnTimerIfCurrent(userId: string): void;
  protected abstract handlePlayerDisconnectedMidTurn(userId: string): void;

  // ── Implemented by ServerTableEngineDealing (layer 5/8) ──
  protected abstract dealingLoop(): Promise<void>;
  abstract rePushHoleCards(userId: string): Promise<void>;

  // ── Implemented by ServerTableEngineHandEvents (layer 7/8) ──
  protected abstract handleHandEvent(
    event: HandEvent,
    players: SeatedPlayer[],
    persistenceGeneration?: number,
    turnAlreadySettled?: boolean,
    orderedOriginal?: boolean
  ): Promise<void>;

  // ── Implemented by ServerTableEngine (layer 8/8) ──
  protected abstract broadcastCurrentState(): Promise<void>;
}
