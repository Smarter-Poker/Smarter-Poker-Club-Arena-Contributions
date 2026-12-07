import { classifyHeldStall, type HeldTableStall } from './engine/heldTableStall.js';
import { onWakeCashTable } from './cluster/cashSeatCommittedSignal.js';
import {
  SPIN_MAX_TWO_OF_THREE,
  clampSpinRungWaitMs,
  feederOpeningMs,
  feederWaitMs,
  nextRungMs,
  spinTwoOfThreeDeferMs,
} from './config/seatFirstLadder.js';
import type { PlayerHudTableRecord } from './services/playerHud/PlayerHudTable.js';
import { secureRandomInt } from './engine/CryptoRandom.js';
import type { TournamentAbortClosureMode } from './tournament/TournamentAbortBoundary.js';
import { readDurableTerminalRequest } from './tournament/terminalDurableRequest.js';
import {
  ORIGINAL_RECOVERY_OPERATION,
  ORIGINAL_RECOVERY_TWENTY,
} from './handlers/tournamentOriginalRecovery.js';
import { mttGuaranteeEntryAmount } from './services/mttHorseArrivalPlan.js';
import { tournamentStallExposure } from './observability/tournamentStallExposure.js';
import {
  snapshotEventLoopDelay,
  startEventLoopMonitor,
  stopEventLoopMonitor,
} from './observability/eventLoopMonitor.js';
import {
  summarizeHorseActionClamped,
  summarizeHorseUpgradeAuthorities,
} from './observability/horseTelemetrySummary.js';
import { horseDecisionJournalHealth } from './services/HorseDecisionJournal.js';
import { playerExperienceTelemetry } from './observability/PlayerExperienceTelemetry.js';
import { fleetStallMaxMs } from './fleetStallMax.js';
import {
  completeF06Custody,
  createCompletedF06DiagnosticWindow,
  appendCompletedF06DiagnosticWindow,
  type CompletedF06DiagnosticWindow,
  inspectCompletedF06Custody,
  inspectCompletedF06OmittedHistory,
  inspectCompletedF06DiagnosticWindow,
  COMPLETED_F06_DIAGNOSTIC_LIMIT,
  type CompletedF06Custody,
} from './tournament/completedF06Custody.js';
import { LightningObserverProjection } from './lightning/LightningObserverProjection.js';
import {
  nearbyMaintenanceWindows,
  MAINTENANCE_FREQUENCY,
} from './maintenance/maintenanceSchedule.js';
import { spinSngBoardsOpen } from './maintenance/dailyWindow.js';
import { BulkClosureRefusedError, bulkClosureRefusal } from './maintenance/bulkClosureGuard.js';
import { horseRiverValueAlarmSnapshot } from './engine/HorseRiverValueAudit.js';
import { horseHandReceiptsSnapshot } from './services/HorseHandReceipts.js';
import {
  peekBrainWatchcounters,
  renderBrainWatchcountersPrometheus,
} from './engine/BrainTelemetry.js';
import { readPendingOperatorCashClose } from './services/operatorCashClose.js';
import { type OperatorCommand, acknowledgeMaintenance } from './maintenance/OperatorCommands.js';
import {
  findMixedF06Transfer,
  admitMixedF06Transfer,
  disposeDeadOriginMixedF06Originals,
  mixedF06PendingOriginals,
  type MixedF06Transfer,
} from './tournament/mixedF06Custody.js';
import { channelHub } from './hub/ChannelHub.js';
import { BoundedLeaseRenewalScope } from './services/BoundedLeaseRenewalScope.js';
import {
  TournamentRetirementCustody,
  type AbandonedRetirement,
  type RetirementBinding,
  type RetirementCustody,
} from './services/TournamentRetirementCustody.js';
import {
  EMPTY_PAST_START_CANCEL_RETRY_MS,
  EMPTY_PAST_START_LANE_BUSY_RETRY_MS,
  emptyEventAwaitsOnlyItsTopUp,
  isCancellationLaneBusy,
  laneBusyCancelAskedAt,
  shouldCancelEmptyPastStartEvent,
  type EmptyPastStartEvent,
} from './tournament/emptyPastStartEvent.js';
import { throughCancellationLane } from './tournament/cancellationLane.js';
import {
  cancelUnattendedGuaranteedMtt,
  GUARANTEED_MTT_HOLD_DEMAND_READ_MS,
  GUARANTEED_MTT_HOLD_UNKNOWN_READS,
  markStartsFreshAfterDemandHold,
  recordDemandHold,
  releaseDemandHold,
} from './tournament/guaranteedMttWaitsForPerson.js';
import {
  guaranteedMttHoldCloseMs,
  guaranteedMttStartVerdict,
  guaranteedMttWaitApplies,
  humanDemandSupplySettingsFrom,
} from './services/humanDemandHorseSupply.js';
import { readTournamentDemandNow, tournamentEntryState } from './services/tournamentHumanEntry.js';
import { engineRuntimeSettings } from './engine/runtimeSettings/index.js';
import { synchronizedBreakCallAt } from './tournament/cutoverHourBreak.js';
import { wakeCommitsASeat } from './tournament/committedSeatShow.js';
import { projectTournamentAdmission } from './tournament/tournamentAdmission.js';
import {
  isFixedSngSatellite,
  isPersistedUnlimitedMtt,
  isPersistedSeatFirst,
  readPersistedTournamentFormatContract,
} from './tournament/tournamentEntryCapacity.js';
import { horseAdaptiveJournalWorker } from './services/HorseAdaptiveJournalWorker.js';
import { bindToProcessRoot } from './services/supabase/dataActorContext.js';
import {
  eventDatabaseBulkhead,
  eventDbBulkheadPrometheusLines,
} from './services/supabase/eventDatabaseBulkhead.js';
import { gapBalancePrometheusLines } from './observability/gapBalanceMetrics.js';
import {
  F06DrainedCustodyUnprovenError,
  f06CustodyRefusalKey,
  f06RecoveryDispositionOwner,
  prepareF06SuccessorAdmission,
  type DrainedF06Custody,
  type F06CustodyRefusal,
  type F06RecoveryDispositionOwner,
} from './tournament/drainedF06Custody.js';
/**
 * GameServer — server-side game orchestration.
 *
 * Extracted from `server/src/index.ts` in Phase U3.4b (2026-04-23) — the
 * final step of the index-monolith split per platform plan 2.3. On 2026-07-28
 * TournamentManager moved out to `./tournament/` (engine audit D21); it is
 * re-exported here so existing importers keep working.
 */

import { randomUUID } from 'node:crypto';
import {
  tournamentEliminationScheduler,
  diagnosticTableIds,
} from './tournament/TournamentEliminationScheduler.js';
import type {
  TournamentDiagnosticSelection,
  TournamentManagerBase,
} from './tournament/TournamentManagerBase.js';
import {
  selectPublicTableLiveness,
  type PublicTableLivenessQuery,
} from './observability/PublicTableLiveness.js';
import { AsyncResource } from 'node:async_hooks';

import { markRetainedHandHold, clearRetainedHandHold } from './engine/retainedHandHolds.js';
import { ServerTableEngine } from './engine/ServerTableEngine.js';
import { TableRestartBackoff } from './engine/TableRestartBackoff.js';
import { equityGovernor } from './engine/EquityLoadGovernor.js';
import { stopBrainTelemetryFlush } from './services/BrainTelemetryFlush.js';
import { stopHorseErrorLog } from './services/HorseErrorLog.js';
import { stopHorseUpgradeEvidenceFlush } from './services/HorseUpgradeEvidenceFlush.js';
import { HorseDecisionAbortedError } from './engine/horseDecision/client.js';
import {
  liveHorseDecisionWorkerStatus,
  startLiveHorseDecisionWorker,
  stopLiveHorseDecisionWorker,
} from './engine/horseDecision/lane.js';
import { computeHorseUpgradeActivationManifest } from './engine/HorseUpgradeActivationManifest.js';
import {
  EquityWorkerPoolAbortedError,
  equityWorkerPoolPreservesDealerLiveness,
  equityWorkerPoolStatus,
  startEquityWorkerPool,
  stopEquityWorkerPool,
} from './engine/equity/EquityWorkerPool.js';
import { nextHandGap } from './engine/nextHandGapRecorder.js';
import { cashDealGap } from './engine/CashDealGap.js';
import { EngineTelemetry } from './engine/EngineTelemetry.js';
import { evaluateEngineLiveness } from './engine/EngineLivenessVerdict.js';
import { countHorseTablesByVariant } from './engine/HorsePolicyLedgerObserver.js';
import { countHorseSeats } from './engine/HorseSeatCounter.js';
import {
  settlementHealthSnapshot,
  settlementPrometheusLines,
} from './observability/SettlementHealth.js';
import {
  supabase,
  startHandProjectionWorker,
  stopHandProjectionWorker,
  RetainedHandSubmissionRefusedError,
} from './services/supabase.js';
import { HorseFleetManager } from './services/HorseFleetManager.js';
import { ClusterController } from './cluster/ClusterController.js';
import {
  LightningOperatorEvents,
  operatorEventsDatabaseFallbackFrom,
} from './lightning/LightningOperatorEvents.js';
import { EngineChangeFeed, type FeedRealtimeClient } from './services/supabase/engineChangeFeed.js';
import { LightningSupervisor } from './lightning/LightningSupervisor.js';
import type { PresenceTableReport } from './lightning/LightningPresence.js';
import { LightningHosting, LightningRegistry } from './lightning/LightningRegistry.js';
import { LightningPresenceReporter } from './lightning/LightningPresenceReporter.js';
import { setLightningEngineInputDeviceSink } from './lightning/LightningEngineInputDevice.js';
import { LightningAutoRebuyExecutor } from './lightning/LightningAutoRebuy.js';
import {
  LIGHTNING_PRESENCE_RECONCILE_DELAY_MS,
  reconcileLightningPresence,
} from './lightning/LightningPresenceReconciliation.js';
import { createSupabaseLightningHandBackend } from './lightning/LightningHandBackend.js';
import { lightningAnchorSeat } from './services/supabase/lightningAnchor.js';
import type { LightningLease } from './lightning/LightningHandHost.js';
import type { ActionEngine } from './handlers/action.js';
import type { LightningSeatProxy } from './lightning/LightningSeatProxy.js';
import { clusterMetrics } from './cluster/ClusterMetrics.js';
import {
  HorseTopUpPass,
  TournamentRecurringService,
  mttPrestartHorseTarget,
  mttHorsePrestartWindowMs,
  mttIsFreeEntry,
  MTT_PRESTART_TICK_MS,
  seatFirstStartStalled,
  SEAT_FIRST_START_STALL_MS,
  seatFirstHumanPartnerHoldUntilMs,
  seatFirstHumanPartnerHoldJitterMs,
  resolveHeadsUpWaitHoldOverride,
  type HeadsUpWaitHoldRow,
  type SeatFirstPartnerHoldOverride,
  firstHumanSeatedAtMs,
  HUMAN_SEAT_DEMAND_TTL_MS,
  SATELLITE_HU_TARGET_LEAD_MS,
} from './services/TournamentRecurringService.js';
import { ScheduledTournamentService } from './services/ScheduledTournamentService.js';
import { TournamentMetrics } from './services/TournamentMetrics.js';
import { HorseFleetMetrics } from './services/HorseFleetMetrics.js';
import { seatFirstPrecheckPrometheusLines } from './services/seatFirstPrecheckMetrics.js';
import { dbReplyPrometheusLines } from './services/supabase/dbReplyMetrics.js';
import { SpinMetrics } from './services/SpinMetrics.js';
import { ReplicationMetrics } from './services/ReplicationMetrics.js';
import { HandOutboxListener } from './services/supabase/handOutboxListener.js';
import {
  leaseHeartbeatSessionsToPrometheus,
  resolveLeaseHeartbeatSessionUrl,
  stopLeaseHeartbeatSessions,
} from './services/leaseHeartbeatSession.js';
import { HandOutboxMetrics } from './services/supabase/handOutboxMetrics.js';
import {
  startLightningFoldSession,
  stopLightningFoldSession,
  lightningFoldSessionToPrometheus,
} from './services/lightningFoldSession.js';
import {
  startLightningLaneSession,
  stopLightningLaneSession,
  lightningLaneToPrometheus,
} from './services/lightningLaneSession.js';
import { handProjectionWakesToPrometheus } from './services/supabase/handProjection.js';
import {
  wsAuthRefusalPrometheusLines,
  wsProtocolRefusalPrometheusLines,
  wsTrustLimitPrometheusLines,
} from './transport/wsHelpers.js';
import {
  alwaysOnPrometheusLines,
  bountyRecoveryPending,
  bountyRecoveryRealtimeConnected,
  bountyRecoverySweepInflight,
  bountyRecoverySweepMs,
  bountyRecoverySweepRunsTotal,
  tournamentManagerWakeRealtimeConnected,
  equityGovernorScale,
  equityGovernorSamplerLateMs,
  eventLoopDelayP50,
  eventLoopDelayP99,
  horseDecisionWorkerActiveJobAgeMs,
  horseDecisionWorkerEventLoopDelayP50,
  horseDecisionWorkerEventLoopDelayP99,
  horseDecisionWorkerLastCompletionAgeMs,
  horseDecisionWorkerLastComputeMs,
  horseDecisionWorkerOldestQueuedAgeMs,
  horseDecisionWorkerQueueDepth,
  horseDecisionWorkerExpiredJobs,
  horseDecisionWorkerRecoverableRequestErrors,
  horseDecisionWorkerReady,
  equityWorkerPoolReady,
  equityWorkerPoolConfiguredWorkers,
  equityWorkerPoolReadyWorkers,
  equityWorkerPoolBusyWorkers,
  equityWorkerPoolQueueDepth,
  equityWorkerPoolOldestQueuedAgeMs,
  equityWorkerPoolLastCompletionAgeMs,
  mainEventLoopGovernorSamplerLateMs,
  mainEventLoopGovernorScale,
  leaseRenewalPassesTotal,
  leaseRenewalOutstandingTotal,
  leaseRenewalLoopRunning,
  leaseRenewalLoopRelaunchesTotal,
} from './observability/engineInstruments.js';
import {
  buildMemoryHealthBreakdown,
  processMemoryHealth,
  sampleProcessMemory,
} from './observability/processMemory.js';
import { MemoryGovernor } from './observability/memoryGovernor.js';
import {
  pendingPostCommitObservation,
  pendingPostCommitPrometheusLines,
  readPendingPostCommitCount,
  recoverPendingPostCommitObligations,
} from './lightning/LightningPostCommitRecovery.js';
import { clientConnectionPrometheusLines } from './observability/ClientConnectionEvents.js';
import {
  planTableReopens,
  reopenSweepIdChunks,
  freshHumanWindowMs,
  type LiveTournamentRow,
  type TournamentTableRow,
} from './services/liveTournamentTableRecovery.js';
import { HorseLifecycleManager } from './services/HorseLifecycleManager.js';
import { DealRateVerifier } from './services/DealRateVerifier.js';
import {
  renewLeadership,
  LEADERSHIP_STALE_SECONDS,
  startLeadershipRenewal,
  requestLeadershipHandOff,
  stopLeadershipRenewal,
  releaseLeadership,
  isLeader,
  leadershipDiagnostics,
  markBootedAsStandby,
  claimLeadershipAsHandoffSuccessor,
} from './services/leadership.js';
import {
  claimTournamentLease,
  heartbeatTournaments,
  releaseTournaments,
  TOURNAMENT_LEASE_PROOF_WINDOW_MS,
  tournamentLeaseDiagnostics,
} from './services/tournamentLease.js';
import {
  bindTournamentDataAuthorityMethods,
  currentTournamentDataAuthority,
} from './services/supabase/dataActorContext.js';
// BUG 008 FIX: Periodic rakeback settler - flushes per-hand rake_records into rakeback_periods.
import { RakebackSettlerService } from './services/RakebackSettlerService.js';
import {
  reconcilePendingFees,
  auditBBJDrift,
  auditRakeAttributionDrift,
  auditSatelliteConservation,
  auditPrizeDisbursement,
  auditDoublePaidObligations,
  auditGuaranteesKept,
} from './services/FeeReconciler.js';
import { reportError } from './services/errorReporter.js';
import { IN_LIST_CHUNK } from './services/supabase/chunkedIn.js';
import { raiseFinancialAlert } from './services/financialAlerts.js';
import { startRakeSpecGuard, stopRakeSpecGuard } from './services/rakeSpecGuard.js';
import { rakeSpecDriftState } from './config/rakeSpec.js';
import {
  admitOwnedTableEngine,
  replaceOwnedTableEngine,
  stopOwnedTournamentManager,
  evictManagerAfterRepeatedStopFailure,
  unregisterOwnedTournamentTableEngine,
} from './tournament/TournamentManagerOwnership.js';
// Phase 1.1 PR-2: native WebSocket transport for authoritative state
import { tableStateHub } from './transport/TableStateHub.js';

// GameServer owns no tournament-cancellation path. It fills, resumes, or asks
// the database terminal authority to settle completed play; operator-managed
// cancellation enters through the authenticated database command authority.
import { recoverStuckCompletingTournaments } from './tournament/tournamentRecovery.js';
import { readCompletingBoard } from './tournament/completingBoard.js';
import { spinLaunchParks } from './tournament/spinLaunchParking.js';
import { managerHasOverstayed, selectCompletingDue } from './tournament/completingDwell.js';
import {
  DECIDED_RECOVERY_STAGGER_MS,
  decidedOwnerAction,
  type DecidedOwnerAction,
  decidedRunningVerdicts,
  readPlayingCounts,
  verdictFor,
} from './tournament/decidedRunningBoard.js';
import { fieldIsStillLive } from './tournament/recoveryFieldGuard.js';
import { resolvePayoutStructure } from './tournament/payoutStructure.js';
import { TournamentManager } from './tournament/TournamentManager.js';
import {
  chunkTournamentManagerWakeReceipts,
  type TournamentManagerWakeDatabaseState,
  type TournamentManagerWakeReceipt,
} from './tournament/TournamentManagerWakeProtocol.js';
import { isMaintenanceFrozen, setWeeklyPayoutFrozen } from './maintenance/freezeState.js';
import { WeeklyPayoutPause } from './maintenance/WeeklyPayoutPause.js';
import {
  createWeeklyPayoutPauseStore,
  type WeeklyPayoutLeaseClaim,
} from './maintenance/weeklyPayoutPauseStore.js';
import {
  raiseEngineAlert,
  resolveEngineAlert,
  engineAlertDeliveryHealth,
} from './services/engineAlerts.js';
import { MaintenanceBreak } from './maintenance/MaintenanceBreak.js';
import { createSupabaseMaintenanceBreakStore } from './maintenance/maintenanceBreakStore.js';
import { StatsHealthMonitor } from './observability/StatsHealthMonitor.js';
import {
  tournamentManagerQuarantineOldestSeconds,
  tournamentManagersQuarantined,
  tournamentsRunningWithoutOwner,
} from './observability/engineInstruments.js';
import { runMaintenanceThawV3 } from './maintenance/maintenanceThawV3.js';
import { ENGINE_START_BUDGET_MAX, nextEngineStartBudget } from './engineStartBudget.js';
import { BootPhaseTimeline } from './engine/bootPhases.js';
import { decisionPipelineDistress } from './decisionPipelinePressure.js';
import { isFleetWideStall, zombieProgressAge } from './fleetWideZombieVerdict.js';
import {
  REPEATED_RECOVERY_WINDOW_MS,
  RepeatedRecoveryLedger,
  stallSignature,
} from './tournament/repeatedRecoveryLedger.js';
import {
  RunningResumeCooldowns,
  awaitsFirstDeal,
  resumesHoldingASlot,
  exhaustedOrphans,
  ORPHAN_CLAIM_MAX_ATTEMPTS,
  selectOrphanClaims,
  selectRunningResumes,
} from './tournamentResumeBudget.js';
import {
  QuarantinedTournamentManagers,
  QUARANTINE_SELF_REPAIR_ATTEMPT,
} from './tournament/quarantinedTournamentManagers.js';

/** Error context for a re-offered stop of a manager that could not be stopped. */
const QUARANTINED_MANAGER_STOP_RETRY = 'GameServer.quarantined_tournament_manager_stop_retry';
import { isWakeableCashTable } from './services/onDemandTableWake.js';
import { assertCashTablePlayEnabled, type CashTablePlayRow } from './services/supabase/tables.js';
import { DiamondCashPolicyClosedError } from './services/cashTablePlayEligibility.js';
import { fetchAllRows } from './services/supabase/pagination.js';
import {
  StageResumeSchedule,
  readStageResumeBoard,
  type StageResumeDue,
} from './tournament/stageResumeSchedule.js';
import { ENGINE_RELEASE_IDENTITY } from './releaseIdentity.js';
import {
  closeTerminalFinishLanes,
  openTerminalFinishLanes,
} from './tournament/terminalSettlementRpc.js';
// 2026-08-16: single-owner table leases + per-process identity. See
// services/tableLease.ts for the dual-container incident that motivated them.
import {
  INSTANCE_ID,
  INSTANCE_VERSION,
  claimTableLease,
  heartbeatTables,
  releaseTables,
  leaseDiagnostics,
  TABLE_LEASE_PROOF_WINDOW_MS,
} from './services/tableLease.js';
// 2026-11-19: rolling engine handoff (docs/ENGINE-ROLLING-HANDOFF.md). Inert
// unless ENGINE_ROLLING_HANDOFF=on: the coordinator is never constructed.
import { rollingHandoffEnabled } from './handoff/rollingHandoffFlag.js';
import { bootsAsHandoffSuccessor, handoffPeerPort } from './handoff/handoffSuccessorRole.js';
import { HandoffRelay } from './handoff/handoffRelay.js';
import {
  RollingHandoffCoordinator,
  type HandoffEnginePort,
  type HandoffUnit,
} from './handoff/RollingHandoffCoordinator.js';
import { createLeaseHandoffStore } from './handoff/leaseHandoffStore.js';
import { supabase as rollingHandoffDatabase } from './services/supabase/client.js';
import {
  launchSeatingBudgetMs,
  launchWouldCrossLastHand,
  scheduledLaunchPreparationAt,
} from './tournament/launchBreakHold.js';

export { TournamentManager };

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

const TABLE_DISCOVERY_INTERVAL = 5000; // Check for new tables every 5 seconds
const TOURNAMENT_DISCOVERY_INTERVAL = 5000; // Check for tournaments every 5 seconds
/**
 * Discovery horse top-ups retained across passes at once. With
 * the fleet held once per pass (HorseTopUpPass) a top-up that seats nobody is
 * 3-7 short sequential reads (0.35-0.8 s at ~110 ms a round trip), so four
 * side by side walk the 150-200 boards that are due after a thaw in 13-40 s,
 * where one at a time took 8-10 minutes at 2.6 s apiece. The seat-first fast
 * lane already runs its fills side by side, one job per partial board
 * (fillPartialSeatFirstGame).
 *
 * FOUR, NOT EIGHT. Since 20260910173147 a horse seat or registration takes the
 * platform lane G shared and only its own tournament's lane T(id) exclusively,
 * and a hand settlement takes B and its own T shared, never G: seats on
 * different boards no longer queue behind each other, and no hand waits for a
 * seat on a board that has not started. What still waits is a terminal
 * authority, which takes G exclusively and so waits for the LONGEST seat in
 * flight while every later seat purchase queues behind it, and the :53 break
 * announcement, which waits for every entry door holding the maintenance
 * boundary. Each seat run beside another lengthens both waits, and each top-up
 * run beside another may claim from answers that one has just changed - the
 * cash-room reserve is enforced by nobody but pickFreeHorses. Eight would save
 * 7-20 s on a thaw pass; four halves that exposure.
 */
const PAST_START_TOP_UP_CONCURRENCY = 4;
/**
 * The longest a short past-start event waits between top-ups once they keep
 * coming back empty: what one pass took before 2026-09-11. See the past-start
 * branch of discoverTournaments for the backoff that reaches it.
 */
const PAST_START_TOP_UP_MAX_INTERVAL_MS = 10 * 60 * 1000;
/** How long a host pool's horse read stands for an empty event (2026-11-20). */
const EMPTY_EVENT_POOL_READ_TTL_MS = 5 * 60 * 1000;
/**
 * One past-start event's top-up clock. cancelAskedAt is when an event nobody
 * entered was last offered to atomic_cancel_tournament (2026-10-15, see
 * tournament/emptyPastStartEvent.ts); it rides this entry so it is pruned with
 * the event and the walk carries no state of its own for it.
 */
interface PastStartTopUpClock {
  at: number;
  misses: number;
  cancelAskedAt?: number;
}
/** C19's 40ms start stagger, applied to RUNNING re-adoption as well. */
const TOURNAMENT_RESUME_STAGGER_MS = 40;
/**
 * How often the multi-day stage-resume lane re-reads the BAGGED board. The
 * wake itself is a timer at the exact due time; this cadence only bounds how
 * late a bag made elsewhere or a reschedule is noticed.
 */
const STAGE_RESUME_DISCOVERY_INTERVAL_MS = 30_000;
/**
 * Ownership renewal is a primary lifecycle, not part of table discovery.
 * Start each pass at least four times inside the shorter conservative proof
 * window. A slow pass subtracts its own elapsed time before sleeping, so a 15s
 * PostgREST timeout is followed immediately rather than turning 15s + 5s into
 * an accidental expiry at the exact 20s local boundary.
 */
const OWNERSHIP_LEASE_RENEWAL_CADENCE_MS = Math.floor(
  Math.min(TABLE_LEASE_PROOF_WINDOW_MS, TOURNAMENT_LEASE_PROOF_WINDOW_MS) / 4
);

/**
 * A RENEWAL PASS THAT NEVER SETTLES MUST NOT POISON EVERY LATER PASS
 * (2026-09-12).
 *
 * `renewOwnedEngineLeaseProofs` serialises on `ownershipLeaseRenewalOperation`
 * and returns the in-flight promise to any later caller. That is correct while
 * a pass finishes. If one never settles, the slot is never cleared, every
 * subsequent tick returns the same hung promise, and the loop awaits it
 * forever - renewing nothing, throwing nothing, logging nothing.
 *
 * Measured on 2026-09-12: `heartbeat_table_leases_v4` and
 * `heartbeat_tournament_leases_v4` both sat at exactly 27,886 and 27,765 calls
 * across a 73-second window while `claim_table_lease_v2` took 283 calls in the
 * same window - 233 a minute. No lease was renewed at all. Every one of the 78
 * cash tables was being killed by its own 20-second proof watchdog and
 * re-claimed, 26,129 times in 2h10m, and three quarters of those engine lives
 * dealt no hands. `heartbeat_at` equalled `acquired_at` on all 78 rows, the
 * database function returned `kept` when called by hand, and the container log
 * carried not one `[lease]` line, because nothing was failing. Nothing was
 * running.
 *
 * Scope deadlines still bound dispatch/expiry work. Actual heartbeat transports
 * are retained per exact claim by the shared batch coordinator, with four workers
 * per lease scope. One unresolved batch cannot block other claims on the next
 * normal pass; expired authority is never extended by dispatch or late delivery.
 */
const OWNERSHIP_LEASE_RENEWAL_ABANDON_MS = Number(
  process.env.OWNERSHIP_LEASE_RENEWAL_ABANDON_MS ??
    Math.min(TABLE_LEASE_PROOF_WINDOW_MS, TOURNAMENT_LEASE_PROOF_WINDOW_MS)
);

/**
 * The distinct answers to a direct table admission attempt.
 * A boolean erased the distinction between "this table was closed", "another
 * live process owns it", and "the database/start path blipped". The first two
 * are classified admission outcomes; only retryable_failure retains the exact
 * causal recovery obligation. policy_closed is returned after any acquired
 * generation has completed its owned teardown and confirmed lease release.
 */
type DirectTableAdmission =
  | 'ready'
  | 'not_wakeable'
  | 'policy_closed'
  | 'retained_hand_refused'
  | 'owned_elsewhere'
  | 'retryable_failure';

/**
 * How long a cash table whose retained hand the door refused from durable
 * state is held before it is asked again. The answer changes only when a row
 * changes (a chair leaves, a migration lands, an operator disposes the hand),
 * and nothing announces that, so the table is asked again on this clock -
 * once per ten minutes instead of once per five seconds - and every hourly
 * engine restart asks afresh. 2026-09-29.
 */
const RETAINED_HAND_REFUSAL_RECHECK_MS = 10 * 60_000;
/**
 * `stage_resume` (multi-day, 2026-09-24): a BAGGED event whose next stage is
 * due. The manager claims the stage resume receipt, seats every entitlement,
 * completes the resume and then carries on as the running manager. Only
 * discoverStageResumes admits it.
 */
type TournamentManagerStartMode = 'start' | 'resume' | 'stage_resume';
type DealerPrerequisiteGate = {
  generation: number;
  promise: Promise<boolean>;
  resolve: (ready: boolean) => void;
  settled: boolean;
};
type ExternalShutdownOwnershipResult =
  | { status: 'fulfilled' }
  | { status: 'rejected'; reason: unknown };

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE SEAT-FIRST START LANE RUNS AT ONE SECOND (Dan 2026-08-30, round 16)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, verbatim: "THE MOMENT THE 3RD SEAT IS BOUGHT AND PAID FOR THE SPIN
 * ANIMATION MUST START 1 SECOND LATER!"
 *
 * That is a hard number, and on a 5-second sleep it is unreachable by
 * construction. Measured against production over six hours, 524 spins, from
 * the third paid seat to `started_at`:
 *
 *     p50 5.4s   p90 7.7s   max 73.8s   299 of 524 over five seconds
 *
 * Dan's own game on 2026-08-30 took 39.6s (paid 07:33:41.4, started
 * 07:34:21.0) because the engine happened to be restarting in that minute.
 *
 * A whole second of it was just this sleep. The lane is deliberately the
 * cheapest loop in the process — two bounded reads per pass, `tables` and
 * `table_seats`, both keyed by ids it already holds — and the per-game fill
 * throttle (12s) and the start's own synchronous engine-map check mean a
 * faster cadence adds no work per GAME, only the two reads per second. That
 * is a trivial load next to the ~200 hands a minute this database already
 * takes, and it buys the difference between Dan's rule and a shrug.
 *
 * It stays a POLL rather than a LISTEN on purpose: the engine holds no direct
 * Postgres connection (supabase-js only, see server/package.json), so
 * NOTIFY would mean a new dependency and a new failure mode on the one path
 * that must never silently stop. A one-second poll cannot miss an edge.
 */
const SEAT_FIRST_START_INTERVAL = 1000;

/**
 * Lease reaping. An hour is 120x the 30-second staleness window, so a row this
 * old has already lost every claim it could ever win and deleting it cannot
 * race a live engine. The server-side function refuses anything under 600s.
 */
const LEASE_REAP_STALE_SECONDS = 3600;
const LEASE_REAP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * ── PRE-SEAT LEAD (Dan 2026-08-30, binding) ──
 *
 * Dan, verbatim: "when a player is registered, they should be 'sat down' one
 * minute before the event starts (doesn't happen yet)."
 *
 * Until now a timed MTT was discovered at `start_time <= now` and everything —
 * building the tables, claiming the seats, stamping every roster row — happened
 * AFTER the advertised start. The 20K GTD on 2026-08-30 is the shape of it: it
 * was found at 17:00:00, the first table row appeared at 17:01:19 and the row
 * did not read RUNNING until 17:02:10. For 130 seconds every registered player
 * sat on a lobby card that said STARTS IN 0:00 and TABLES 0, with no seat to go
 * to and nothing to press. A real poker room seats the field BEFORE the clock
 * starts, and so does this one now.
 *
 * The lead is the discovery lead, not a new state: `TournamentManager.start()`
 * does exactly what it always did, in the same order, with the field setup
 * budget before the ready minute. It
 * HOLDS every table's dealing until the advertised `start_time` (the same
 * `holdDealingUntil` deadline the spin wheel uses) and arms the level clock at
 * that instant rather than at seating. So the cards still fly at the time on
 * the tin; only the seating moved.
 *
 * Seat-first formats (spin, heads-up) are untouched: their gate is bought
 * seats, never the clock, and this constant never reaches that branch.
 *
 * IDENTICAL FOR HORSES (section 10.5). Nothing here reads `is_horse` — a horse
 * is seated by the same createTablesAndSeatPlayers pass, at the same instant,
 * and watches the same held felt for the same minute a human does.
 */
const TOURNAMENT_PRESEAT_LEAD_MS = 60_000;
const scheduledPreparationAt = (startAt: number, fieldCount: number): number =>
  scheduledLaunchPreparationAt(startAt, fieldCount, TOURNAMENT_PRESEAT_LEAD_MS, {
    startMinute: MaintenanceBreak.BREAK_START_MINUTE,
    freezeStartsAt: nearbyMaintenanceWindows(startAt)
      .map((w) => w.startsAt)
      .reverse(),
    lastHandLeadMs: MaintenanceBreak.LAST_HAND_LEAD_MS,
    durationMs: MaintenanceBreak.BREAK_DURATION_MS,
  });
/* How far ahead of the pre-seat lead the discovery pass reads a
   registration-first event's roster, so a row whose lead opens while a long
   pass is still walking is decided from its roster too. */
const ROSTER_READ_HORIZON_MS = 10 * 60_000;
/**
 * How often a REGISTERING row with a finalized pool is offered to the launch
 * completion RPC (2026-09-11).
 *
 * The proof that decides it (fn_prove_played_launch_recovery) reads rows that
 * do not change between passes - hands dealt, entrant statuses, the receipt's
 * own moment - so a refusal is a stable answer. Five minutes is far more often
 * than any of those can plausibly change and far less often than the discovery
 * pass, which runs every few seconds.
 */
const FINALIZED_FINISH_RETRY_MS = 5 * 60_000;
/**
 * A table is worth naming individually in /metrics once it has gone this long
 * without observable progress.
 *
 * Thirty seconds is the floor `poker_blocked_settlements` already uses, so the
 * two read the same definition of "stuck", and it is far longer than any
 * healthy gap between hands.
 */
const STALL_SAMPLE_FLOOR_MS = 30_000;
/**
 * How many stalled (or undealable) tables keep a per-table sample.
 *
 * The point of a per-table line is to NAME a table for a human. Forty names is
 * already more than anyone reads, and the fleet gauges beside it carry the true
 * totals, so nothing is lost by stopping there.
 */
const PER_TABLE_LIVENESS_SAMPLE_CAP = 40;

// ═══════════════════════════════════════════════════════════════════════════════
// GAME SERVER — Main Orchestrator
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Consecutive short fills before a horse-only seat-first board is reported
 * stuck: 12 s, 24 s ... 384 s of backoff, about 12 minutes in all. See the
 * alarm in topUpPartialSeatFirst.
 */
export const SEAT_FIRST_STUCK_AFTER_MISSES = 6;

/** Who sits at a REGISTERING seat-first game, as the fast lane needs it. */
interface SeatFirstOccupancy {
  paid: number;
  hasHuman: boolean;
  /** Earliest live human seat, ms; NaN when no human sits. */
  firstHumanAtMs: number;
  /** Earliest live seat (horse or human), ms; NaN when unknown. */
  oldestSeatAtMs?: number;
  /** Live seated human user ids, used to ignore stale HU wait holds after a creator leaves. */
  humanUserIds?: ReadonlySet<string>;
}

/** What one engine process has said and asked about a guaranteed MTT with entrants and no person (rule C). */
interface GuaranteedMttWait {
  heldSaid?: boolean;
  askedAt?: number;
  gaveUp?: boolean;
  /** Value 2: when the hold closes; null = could not tell (the event starts as today). */
  holdCloseMs?: number | null;
  /** Value 2: the board carries this event's hold. */
  holdRecorded?: boolean;
  /** Value 2: when the roster was last read fresh, and how many reads in a row could not tell. */
  demandReadAt?: number;
  unknownReads?: number;
  /** Value 2: the hold's release has been asked of the board by this process. */
  releaseAsked?: boolean;
}

export class GameServer {
  private tableEngines: Map<string, ServerTableEngine> = new Map();
  /** One shared, classified readiness promise per on-demand engine start. */
  private tableEngineStartPromises: Map<string, Promise<DirectTableAdmission>> = new Map();
  /** Serialize lookup/claim/terminal release for one direct table. */
  private directTableAdmissionOperations = new Map<string, Promise<DirectTableAdmission>>();
  /**
   * Exact-generation teardown promises. A second signal for the same dead
   * object joins its teardown; a successor is a different WeakMap key and can
   * never be suppressed by an older continuation.
   */
  private directTableEngineRecoveries = new WeakMap<ServerTableEngine, Promise<void>>();
  /** Enumerable companions to the identity WeakMap so shutdown can join them. */
  private directTableEngineRecoveryJobs = new Set<Promise<void>>();
  /** One causal retry timer per table after a classified transient failure. */
  private directTableRecoveryTimers: Map<string, NodeJS.Timeout> = new Map();
  private directTableRecoveryAttempts: Map<string, number> = new Map();
  /**
   * Idle cash engine eviction (Phase 2 dormant zero-chatter): a non-tournament,
   * non-dealing cash engine with 0 seated players AND 0 WS subscribers
   * continuously for 180s is stopped and its DB lease released so it stops
   * renewing `heartbeat_table_leases_v4` every 5s. On-demand
   * `ensureCashTableEngine(tableId)` reloads it cleanly on reconnect.
   */
  static readonly IDLE_CASH_EVICTION_MS = 180_000;
  private idleCashTableSince = new Map<string, number>();
  private evictingIdleCashTables = new Set<string>();
  /**
   * Each cash table's failure streak, which - unlike the attempt count above -
   * survives the replacement reaching ready and ends only once a replacement
   * has stayed up. See engine/TableRestartBackoff.ts for the 2026-10-13 loop
   * that resetting on ready produced. Created on first use so a bare test
   * server needs no setup (the same reason retainedHandHolds is optional).
   */
  private directTableRestartBackoffStore?: TableRestartBackoff;
  private get directTableRestartBackoff(): TableRestartBackoff {
    return (this.directTableRestartBackoffStore ??= new TableRestartBackoff());
  }
  /**
   * Cash tables held because the retained-hand door refused their start from
   * durable state: the refusal code and when the table may be asked again.
   * Optional so a bare test server needs no setup; created on first hold.
   */
  private retainedHandHolds?: Map<string, { code: string; until: number }>;
  /** One caller-selected protocol-2 generation reused by one causal admission retry. */
  private directTableAdmissionLeaseGenerations = new Map<string, string>();
  /** Exact acquired generations whose local proof expired before admission. */
  private directTablePendingLeaseReleases = new Map<string, string>();
  /** Fences admissions that were awaiting I/O when this server generation stopped. */
  private lifecycleGeneration = 0;
  /**
   * A process can answer HTTP while leader election, worker hydration and stale
   * cleanup are still running. Direct WebSocket admission must wait for the
   * entire dealer boot contract instead of treating `running` as `ready`.
   */
  private dealerPrerequisitesReady = false;
  private dealerPrerequisiteGate: DealerPrerequisiteGate | null = null;
  /**
   * Infinite discovery loops and the exact asynchronous work they launch.
   * Shutdown drains this set to a fixed point before taking its final dealer
   * snapshot or releasing a distributed lease.
   */
  private discoveryJobs = new Set<Promise<void>>();
  /** Non-discovery async work launched by timers, subscriptions, or boot. */
  private serverLifecycleJobs = new Set<Promise<void>>();
  /** Keeps exact table/tournament authority alive only through shutdown drain. */
  private ownershipLeaseRenewalOperation: Promise<void> | null = null;
  private ownershipLeaseRenewalAbandoned = new WeakSet<Promise<void>>();
  private cashLeaseRenewalScope = new BoundedLeaseRenewalScope<Map<string, ServerTableEngine>>();
  private tournamentLeaseRenewalScope = new BoundedLeaseRenewalScope<
    Map<string, TournamentManager>
  >();
  /** When a renewal pass last SETTLED. Age past the proof window means the one
   *  lifecycle that keeps every lease alive has stopped. */
  private ownershipLeaseRenewalCompletedAtMs: number = Date.now();
  private ownershipLeaseRenewalOutstanding: { cash: boolean; tournament: boolean } | null = null;
  private shutdownOwnershipLeaseRenewalActive = false;
  private shutdownOwnershipLeaseRenewalOperation: Promise<void> | null = null;
  /** One distributed claim + manager publication operation per tournament id. */
  private tournamentManagerAdmissionOperations = new Map<string, Promise<void>>();
  /** Exact causal lease/start retries; never a tournament-board reconciliation scan. */
  private tournamentManagerAdmissionRetryTimers = new Map<string, NodeJS.Timeout>();
  private tournamentManagerAdmissionRetryAttempts = new Map<string, number>();
  /**
   * Each tournament manager's failure streak (engine/TableRestartBackoff.ts,
   * keyed by tournament id). The attempt count above is cleared the moment a
   * retry wins its lease - BEFORE the manager starts - so a manager whose
   * start kept throwing was always on attempt 1 and retried every 250 ms for
   * as long as it failed: the 2026-10-13 table loop, one level up. The wait
   * lives here and ends only once an admitted manager has stayed up.
   */
  private tournamentManagerRestartBackoffStore?: TableRestartBackoff;
  private get tournamentManagerRestartBackoff(): TableRestartBackoff {
    return (this.tournamentManagerRestartBackoffStore ??= new TableRestartBackoff());
  }
  /** One caller-selected database generation reused across this causal retry. */
  private tournamentManagerAdmissionLeaseGenerations = new Map<string, string>();
  /**
   * Exact release is part of retiring a protocol-2 manager. A successor waits
   * for this barrier before choosing a new generation, so a same-process
   * admission cannot race the old manager's final teardown/release.
   */
  private tournamentManagerLeaseReleaseOperations = new Map<string, Promise<boolean>>();
  /** Exact stopped-manager generations whose PostgREST release is still unproved. */
  private tournamentManagerPendingLeaseReleases = new Map<string, string>();
  /** Multiple failure signals join one exact manager retirement. */
  private tournamentManagerRetirementOperations = new WeakMap<
    TournamentManager,
    Promise<boolean>
  >();
  /** Read index only: lifetime is exactly the already-owned retirement operation. */
  private tournamentDiagnosticRetirements = new Map<string, Set<TournamentManager>>();
  /**
   * Events whose explicit equal-share closure met a playing manager that could
   * not present its original graph (or threw). Their next adoption is a
   * closure hold (TournamentManagerBase.holdForOperatorClosure), never a
   * resume. Written only by acknowledgeTournamentAbortBoundary. The same
   * handoff is recorded on the event's abort target row
   * (fn_ca_record_tournament_closure_hold), and a resume adoption with no
   * entry here reads it back (fn_ca_read_tournament_closure_hold), so the
   * daily 04:00 restart no longer costs a held event one more playing
   * generation before the hold is re-armed (2026-11-05).
   */
  private operatorClosureHolds?: Map<string, string>;
  private static readonly OPERATOR_CLOSURE_HANDOFF_REASONS: ReadonlySet<string> = new Set([
    'original_graph_not_ready',
    'physical_writer_not_drained',
    'original_table_coverage_incomplete',
  ]);
  /** Strong original references survive every claim, refusal and successor stop. */
  private drainedF06TournamentCustody = new Map<string, DrainedF06Custody>();
  private durableMixedF06Custody = new Map<string, MixedF06Transfer>();
  /** Same-process continuation of an admitted original, invoked by admission or a durable wake. */
  private mixedF06AdmissionContinuations = new Map<
    string,
    { manager: TournamentManager; run: () => Promise<void> }
  >();
  private completedF06TournamentCustody = new Map<string, Set<CompletedF06Custody>>();
  private completedF06DiagnosticWindows = new Map<string, Readonly<CompletedF06DiagnosticWindow>>();
  private tournamentDiagnosticIndexFailures = 0;
  private tournamentReleaseDiagnosticFailures = 0;

  private launchDiscoveryJob(
    operation: Promise<unknown>,
    errorContext: string,
    metadata?: Record<string, unknown>
  ): void {
    const tracked = operation
      .then(() => undefined)
      .catch((error) => reportError(error, errorContext, metadata))
      .finally(() => this.discoveryJobs.delete(tracked));
    this.discoveryJobs.add(tracked);
  }

  private launchServerLifecycleJob(
    operation: Promise<unknown>,
    errorContext: string,
    metadata?: Record<string, unknown>
  ): void {
    const tracked = operation
      .then(() => undefined)
      .catch((error) => reportError(error, errorContext, metadata))
      .finally(() => this.serverLifecycleJobs.delete(tracked));
    this.serverLifecycleJobs.add(tracked);
  }

  private async drainServerLifecycleJobs(): Promise<void> {
    while (this.serverLifecycleJobs.size > 0) {
      await Promise.allSettled([...this.serverLifecycleJobs]);
    }
  }

  /** A completed job can enqueue another exact job, so drain to a fixed point. */
  private async drainDiscoveryJobs(): Promise<void> {
    while (this.discoveryJobs.size > 0) {
      await Promise.allSettled([...this.discoveryJobs]);
    }
  }

  /** HTTP/WS admission is not necessarily launched by discovery, but owns leases too. */
  private async drainDirectTableAdmissions(): Promise<void> {
    while (
      this.directTableAdmissionOperations.size > 0 ||
      this.directTableEngineRecoveryJobs.size > 0
    ) {
      await Promise.allSettled([
        ...this.directTableAdmissionOperations.values(),
        ...this.directTableEngineRecoveryJobs,
      ]);
    }
  }

  private async drainTournamentManagerAdmissions(): Promise<void> {
    while (
      this.tournamentManagerAdmissionOperations.size > 0 ||
      this.tournamentManagerLeaseReleaseOperations.size > 0
    ) {
      await Promise.allSettled([
        ...this.tournamentManagerAdmissionOperations.values(),
        ...this.tournamentManagerLeaseReleaseOperations.values(),
      ]);
    }
  }

  /**
   * Observe every server-owned async registry together. Draining them one at a
   * time was not a shutdown barrier: a later tournament admission could enqueue
   * a direct recovery after that earlier registry had already looked empty.
   * Producer sources are stopped first, then this union is drained until one
   * stable microtask boundary sees no work anywhere.
   */
  private async drainOwnedLifecycleJobs(): Promise<void> {
    for (;;) {
      await Promise.resolve();
      const pending = [
        ...this.serverLifecycleJobs,
        ...this.discoveryJobs,
        ...this.directTableAdmissionOperations.values(),
        ...this.directTableEngineRecoveryJobs,
        ...this.tournamentManagerAdmissionOperations.values(),
        ...this.tournamentManagerLeaseReleaseOperations.values(),
      ];
      if (pending.length === 0) {
        // A settled promise's finally-handler may publish the next exact job.
        // Require the union to remain empty across a second microtask turn.
        await Promise.resolve();
        if (
          this.serverLifecycleJobs.size === 0 &&
          this.discoveryJobs.size === 0 &&
          this.directTableAdmissionOperations.size === 0 &&
          this.directTableEngineRecoveryJobs.size === 0 &&
          this.tournamentManagerAdmissionOperations.size === 0 &&
          this.tournamentManagerLeaseReleaseOperations.size === 0
        ) {
          return;
        }
        continue;
      }
      await Promise.allSettled(pending);
    }
  }
  /**
   * Table ids whose engine is owned and rebuilt by a TournamentManager rather
   * than by discoverCashTables. Discovery's RPC is cash-only, so without this
   * set the reaper treated every tournament table as "not supposed to be
   * dealing" and silently skipped its freeze recovery.
   */
  private tournamentOwnedTables: Set<string> = new Set();
  /**
   * IT ONLY EVER GREW (2026-09-01). `registerTableEngine` adds to the set above
   * and nothing has ever removed from it, so on a board creating roughly 7,000
   * tournament tables a day it grew without bound for the life of the process.
   * The memory is the least of it: a table id that is in this set is treated as
   * "should be dealing" by the zombie reaper and is skipped by
   * `tableStateHub.dropTable`, so every long-dead table kept a hub room alive
   * and kept lying to the reaper about what a healthy board looks like.
   *
   * Pruned once per discovery pass against what is genuinely still owned: the
   * engines this process holds, plus every table its live TournamentManagers
   * hold. Pruning against `tableEngines` alone would be wrong - the comment at
   * the hub-drop site says exactly why: a tournament table can be briefly
   * without an engine while its manager rebuilds it, and dropping the room
   * there costs the seated players a sequence reset.
   */
  private pruneTournamentOwnedTables(): void {
    if (this.tournamentOwnedTables.size === 0) return;
    const stillOwned = new Set<string>(this.tableEngines.keys());
    for (const tm of this.tournamentEngines.values()) {
      for (const id of tm.getTableIds()) stillOwned.add(id);
    }
    for (const id of [...this.tournamentOwnedTables]) {
      if (!stillOwned.has(id)) this.tournamentOwnedTables.delete(id);
    }
  }

  /**
   * Renew only cash dealers with a verified table lease. Tournament dealers
   * inherit the parent tournament generation and are renewed by that manager.
   */
  private async renewVerifiedCashTableLeaseProofs(
    candidateTableIds: Iterable<string> = this.tableEngines.keys(),
    isCurrent: () => boolean = () => true
  ): Promise<Map<string, ServerTableEngine>> {
    const candidates: Array<[string, ServerTableEngine]> = [];
    const generations = new Map<string, string>();
    if (!isCurrent()) return new Map();
    const lostEngines = new Map<string, ServerTableEngine>();
    for (const tableId of candidateTableIds) {
      const engine = this.tableEngines.get(tableId);
      if (!engine) continue;
      const authority = engine.getEngineLeaseAuthority();
      if (authority?.scope === 'cash' && authority.verified) {
        /* A paused callback must not resurrect authority after its conservative
           local proof already expired. Test the old proof before asking the DB
           to move heartbeat_at; expiry is a loss, never a renewal attempt. */
        if (!engine.hasCurrentEngineLeaseAuthority()) {
          lostEngines.set(tableId, engine);
          continue;
        }
        candidates.push([tableId, engine]);
        generations.set(tableId, authority.generation);
      }
    }

    // Batch transports outlive this dispatch pass. The outer bounded scope's
    // isCurrent is revoked on return; retain only this exact server lifecycle.
    const generation = this.lifecycleGeneration;
    const shutdown = this.shutdownOwnershipLeaseRenewalActive;
    const batchIsCurrent = () =>
      this.lifecycleGeneration === generation &&
      (shutdown
        ? this.shutdownOwnershipLeaseRenewalActive
        : this.directAdmissionIsCurrent(generation));
    let returned = false;
    const applyHeartbeat = (heartbeat: Awaited<ReturnType<typeof heartbeatTables>>): void => {
      if (!batchIsCurrent()) return;
      const alreadyLost = new Set(lostEngines.keys());
      if (heartbeat.status === 'answered') {
        for (const proof of heartbeat.proofs) {
          if (!batchIsCurrent()) return;
          const captured = candidates.find(([tableId]) => tableId === proof.tableId)?.[1];
          if (!captured || this.tableEngines.get(proof.tableId) !== captured) continue;
          const authority = captured.getEngineLeaseAuthority();
          if (authority?.generation !== generations.get(proof.tableId)) continue;
          if (
            !authority ||
            authority.scope !== 'cash' ||
            !authority.verified ||
            !captured.renewEngineLeaseProof({
              ...authority,
              proofDeadlineMonotonicMs: proof.proofDeadlineMonotonicMs,
            })
          ) {
            lostEngines.set(proof.tableId, captured);
          }
        }
        for (const tableId of heartbeat.lostTableIds) {
          const captured = candidates.find(([id]) => id === tableId)?.[1];
          if (
            captured &&
            this.tableEngines.get(tableId) === captured &&
            captured.getEngineLeaseAuthority()?.generation === generations.get(tableId)
          ) {
            // The database ANSWERED and named another holder, a stale row or
            // none: the only way a cash heartbeat can say "taken".
            (this.cashLeasesRefutedByDatabase ??= new WeakSet()).add(captured);
            lostEngines.set(tableId, captured);
          }
        }
      }

      // A negative answer delivered after dispatch must fence immediately;
      // the ordinary next pass owns physical retirement of that exact object.
      if (returned) {
        for (const [id, engine] of lostEngines) {
          if (!alreadyLost.has(id)) engine.fenceForEngineLeaseLoss('cash_table_lease_lost', false);
        }
      }
    };
    const heartbeat = await heartbeatTables(
      candidates.map(([tableId, engine]) => {
        const authority = engine.getEngineLeaseAuthority();
        if (!authority || authority.scope !== 'cash' || !authority.verified) {
          throw new Error(`Cash lease authority disappeared before heartbeat for ${tableId}`);
        }
        return { tableId, leaseGeneration: authority.generation };
      }),
      applyHeartbeat,
      batchIsCurrent,
      (claim) => {
        const captured = candidates.find(([id]) => id === claim.tableId)?.[1];
        return (
          !!captured &&
          this.tableEngines.get(claim.tableId) === captured &&
          captured.getEngineLeaseAuthority()?.generation === claim.leaseGeneration &&
          captured.hasCurrentEngineLeaseAuthority()
        );
      }
    );
    if (!isCurrent()) return new Map();
    applyHeartbeat(heartbeat);

    /* UNKNOWN extends nothing. Re-read every exact captured engine so an
       event-loop stall that crossed its deadline before the timer callback
       ran becomes a synchronous loss in this sweep. */
    for (const [tableId, engine] of candidates) {
      if (
        this.tableEngines.get(tableId) === engine &&
        engine.getEngineLeaseAuthority()?.generation === generations.get(tableId) &&
        !engine.hasCurrentEngineLeaseAuthority()
      ) {
        lostEngines.set(tableId, engine);
      }
    }
    returned = true;
    return lostEngines;
  }

  /**
   * Renew the exact manager generations captured at the start of this pass.
   * A manager admitted while the RPC is in flight is never judged using its
   * predecessor's answer.
   */
  private async renewVerifiedTournamentManagerLeaseProofs(
    isCurrent: () => boolean = () => true
  ): Promise<Map<string, TournamentManager>> {
    if (!isCurrent()) return new Map();
    const candidates = new Map<string, { manager: TournamentManager; leaseGeneration: string }>();
    const lostManagers = new Map<string, TournamentManager>();
    for (const [tournamentId, manager] of this.tournamentEngines) {
      const leaseGeneration = manager.getTournamentLeaseGeneration();
      if (leaseGeneration) {
        if (!manager.hasCurrentTournamentLeaseAuthority()) {
          lostManagers.set(tournamentId, manager);
          continue;
        }
        candidates.set(tournamentId, { manager, leaseGeneration });
      } else {
        // Production admission may never publish a generation-less manager.
        lostManagers.set(tournamentId, manager);
      }
    }

    // Batch transports outlive this dispatch pass. The outer bounded scope's
    // isCurrent is revoked on return; retain only this exact server lifecycle.
    const generation = this.lifecycleGeneration;
    const shutdown = this.shutdownOwnershipLeaseRenewalActive;
    const batchIsCurrent = () =>
      this.lifecycleGeneration === generation &&
      (shutdown
        ? this.shutdownOwnershipLeaseRenewalActive
        : this.directAdmissionIsCurrent(generation));
    let returned = false;
    const applyHeartbeat = (heartbeat: Awaited<ReturnType<typeof heartbeatTournaments>>): void => {
      if (!batchIsCurrent()) return;
      const alreadyLost = new Set(lostManagers.keys());
      if (heartbeat.status === 'answered') {
        for (const proof of heartbeat.proofs) {
          if (!batchIsCurrent()) return;
          const captured = candidates.get(proof.tournamentId);
          if (
            !captured ||
            this.tournamentEngines.get(proof.tournamentId) !== captured.manager ||
            captured.manager.getTournamentLeaseGeneration() !== captured.leaseGeneration
          ) {
            continue;
          }
          if (
            !captured.manager.renewTournamentLeaseProof(
              proof.leaseGeneration,
              proof.proofDeadlineMonotonicMs
            )
          ) {
            // Preserve the first local refusal before fencing changes state.
            const failures = (this.tournamentLeaseRenewalFailures ??= new WeakMap());
            if (!failures.has(captured.manager))
              failures.set(
                captured.manager,
                captured.manager.getTournamentLeaseRenewalRefusal?.() ?? {
                  reason: 'answered_renewal_refused',
                }
              );
            lostManagers.set(proof.tournamentId, captured.manager);
          }
        }
        for (const tournamentId of heartbeat.lostTournamentIds) {
          const captured = candidates.get(tournamentId);
          if (
            captured &&
            this.tournamentEngines.get(tournamentId) === captured.manager &&
            captured.manager.getTournamentLeaseGeneration() === captured.leaseGeneration
          ) {
            // The database ANSWERED and named another holder, a stale row or
            // none: this is the only way a heartbeat can say "lost".
            (this.tournamentLeasesRefutedByDatabase ??= new WeakSet()).add(captured.manager);
            lostManagers.set(tournamentId, captured.manager);
          }
        }
      }

      // A negative answer delivered after dispatch must fence immediately;
      // the ordinary next pass owns physical retirement of that exact object.
      if (returned) {
        for (const [id, manager] of lostManagers) {
          if (alreadyLost.has(id)) continue;
          // Preserve the ordinary pass's classify-once-before-fence ordering:
          // a completion while this request was pending is not lease distress.
          if (!this.tournamentManagersJudgedLost.has(manager)) {
            this.tournamentManagersJudgedLost.add(manager);
            if (!manager.stoodDownWithItsLeaseIntact()) {
              reportError(
                new Error(
                  this.tournamentLeasesRefutedByDatabase?.has(manager)
                    ? `Tournament ${id} no longer proves its current lease generation: the database named another holder, a stale row or none`
                    : this.tournamentLeaseRenewalFailures?.has(manager)
                      ? `Tournament ${id} heartbeat answered, but this manager or one of its dealers refused the renewal`
                      : `Tournament ${id} could not prove its lease generation inside its window: no answer arrived, and the database did not say it moved`
                ),
                'GameServer.tournament_lease_lost',
                {
                  tournamentId: id,
                  renewalFailure: this.tournamentLeaseRenewalFailures?.get(manager) ?? null,
                  verdict: this.tournamentLeasesRefutedByDatabase?.has(manager)
                    ? 'refuted'
                    : 'unproven',
                }
              );
              this.tournamentResumeDistress++;
            }
          }
          manager.fenceForTournamentLeaseLoss();
        }
      }
    };
    const heartbeat = await heartbeatTournaments(
      [...candidates].map(([tournamentId, candidate]) => ({
        tournamentId,
        leaseGeneration: candidate.leaseGeneration,
      })),
      applyHeartbeat,
      batchIsCurrent,
      (claim) => {
        const captured = candidates.get(claim.tournamentId);
        return (
          !!captured &&
          this.tournamentEngines.get(claim.tournamentId) === captured.manager &&
          captured.manager.getTournamentLeaseGeneration() === claim.leaseGeneration &&
          captured.manager.hasCurrentTournamentLeaseAuthority()
        );
      }
    );
    if (!isCurrent()) return new Map();
    applyHeartbeat(heartbeat);

    /* UNKNOWN extends nothing. Check only the exact objects captured before the
       RPC; a new manager may have been admitted with a fresh proof meanwhile. */
    for (const [tournamentId, captured] of candidates) {
      if (
        this.tournamentEngines.get(tournamentId) === captured.manager &&
        captured.manager.getTournamentLeaseGeneration() === captured.leaseGeneration &&
        !captured.manager.hasCurrentTournamentLeaseAuthority()
      ) {
        lostManagers.set(tournamentId, captured.manager);
      }
    }
    returned = true;
    return lostManagers;
  }

  /**
   * One serialized ownership pass for both lease scopes. Heartbeats run in
   * parallel so the cash RPC cannot consume the tournament proof window (or
   * vice versa). Every proven loss is fenced synchronously before any physical
   * teardown awaits; teardown/release remains in its exact causal registry so
   * this primary renewal lifecycle can begin its next pass on time.
   */
  private renewOwnedEngineLeaseProofs(): Promise<void> {
    const existing = this.ownershipLeaseRenewalOperation;
    if (existing) return existing;
    // Also supports the existing prototype-only lifecycle test harness.
    this.ownershipLeaseRenewalAbandoned ??= new WeakSet<Promise<void>>();
    let tracked!: Promise<void>;
    const abandoned = () => {
      if (this.ownershipLeaseRenewalAbandoned.has(tracked)) return;
      this.ownershipLeaseRenewalAbandoned.add(tracked);
      try {
        leaseRenewalPassesTotal.inc(1, { outcome: 'abandoned' });
        // A bounded caller may return before its transport does. Keep naming
        // that actual outstanding half across subsequent renewal passes.
        const out = this.ownershipLeaseRenewalOutstanding;
        const stuck: Array<'cash' | 'tournament'> = [];
        if (out?.cash) stuck.push('cash');
        if (out?.tournament) stuck.push('tournament');
        for (const half of stuck) leaseRenewalOutstandingTotal.inc(1, { half });
        reportError(
          new Error(
            `ownership lease renewal pass did not settle within ${OWNERSHIP_LEASE_RENEWAL_ABANDON_MS}ms; ` +
              `abandoning it so the next pass can run. Still outstanding: ${
                stuck.length > 0
                  ? stuck.join(' and ')
                  : 'neither half (the pass settled as this fired)'
              }`
          ),
          'GameServer.ownership_lease_renewal_pass_abandoned'
        );
      } catch {
        /* Reporting cannot interrupt renewal recovery. */
      }
    };
    const operation = this.performOwnedEngineLeaseProofRenewal(abandoned);
    tracked = operation
      .then((completed) => {
        if (completed === false) this.ownershipLeaseRenewalAbandoned.add(tracked);
      })
      .finally(() => {
        if (this.ownershipLeaseRenewalOperation === tracked) {
          this.ownershipLeaseRenewalOperation = null;
          if (!this.ownershipLeaseRenewalAbandoned.has(tracked)) {
            this.ownershipLeaseRenewalCompletedAtMs = Date.now();
          }
        }
      });
    this.ownershipLeaseRenewalOperation = tracked;
    // Preserve4444's outer deadline/slot fallback and its primary-loop race.
    // Normally the bounded scopes settle first. The shared marker ensures a
    // scope timeout and this fallback never count the same pass twice.
    const abandon = setTimeout(() => {
      if (this.ownershipLeaseRenewalOperation !== tracked) return;
      this.ownershipLeaseRenewalOperation = null;
      abandoned();
    }, OWNERSHIP_LEASE_RENEWAL_ABANDON_MS);
    abandon.unref?.();
    void tracked
      .then(
        () => clearTimeout(abandon),
        () => clearTimeout(abandon)
      )
      .catch(() => {
        // Observe cleanup callback failure without changing the caller's tracked result.
      });
    return tracked;
  }

  private async performOwnedEngineLeaseProofRenewal(abandoned: () => void): Promise<boolean> {
    const cashAtStart = new Map(
      [...this.tableEngines].map(
        ([id, engine]) =>
          [id, { engine, generation: engine.getEngineLeaseAuthority()?.generation }] as const
      )
    );
    const tournamentsAtStart = new Map(
      [...this.tournamentEngines].map(
        ([id, manager]) =>
          [id, { manager, generation: manager.getTournamentLeaseGeneration() }] as const
      )
    );
    const generation = this.lifecycleGeneration;
    const shutdown = this.shutdownOwnershipLeaseRenewalActive;
    const isCurrent = () =>
      this.lifecycleGeneration === generation &&
      (shutdown
        ? this.shutdownOwnershipLeaseRenewalActive
        : this.directAdmissionIsCurrent(generation));
    const proofWindow = Math.min(TABLE_LEASE_PROOF_WINDOW_MS, TOURNAMENT_LEASE_PROOF_WINDOW_MS);
    const deadline =
      Number.isFinite(OWNERSHIP_LEASE_RENEWAL_ABANDON_MS) && OWNERSHIP_LEASE_RENEWAL_ABANDON_MS > 0
        ? Math.min(OWNERSHIP_LEASE_RENEWAL_ABANDON_MS, proofWindow)
        : proofWindow;
    // These flags cover the dispatch/expiry operations, not completion of every
    // database transport. RetainedLeaseHeartbeatBatches owns actual requests.
    // A completed pass can contain pending/unknown claims; only validated
    // heartbeat outcomes extend authority. Rejection also clears its half.
    const outstanding = (this.ownershipLeaseRenewalOutstanding ??= {
      cash: false,
      tournament: false,
    });
    const [cashResult, tournamentResult] = await Promise.allSettled([
      this.cashLeaseRenewalScope.run(
        deadline,
        isCurrent,
        async (current) => {
          outstanding.cash = true;
          try {
            return await this.renewVerifiedCashTableLeaseProofs(this.tableEngines.keys(), current);
          } finally {
            outstanding.cash = false;
          }
        },
        abandoned
      ),
      this.tournamentLeaseRenewalScope.run(
        deadline,
        isCurrent,
        async (current) => {
          outstanding.tournament = true;
          try {
            return await this.renewVerifiedTournamentManagerLeaseProofs(current);
          } finally {
            outstanding.tournament = false;
          }
        },
        abandoned
      ),
    ]);
    if (!isCurrent()) return false;

    const lostTables =
      cashResult.status === 'fulfilled' && cashResult.value
        ? cashResult.value
        : new Map<string, ServerTableEngine>();
    if (cashResult.status === 'rejected') {
      reportError(cashResult.reason, 'GameServer.cash_lease_renewal_pass_failed');
    }
    const lostTournamentIds =
      tournamentResult.status === 'fulfilled' && tournamentResult.value
        ? tournamentResult.value
        : new Map<string, TournamentManager>();
    if (tournamentResult.status === 'rejected') {
      reportError(tournamentResult.reason, 'GameServer.tournament_lease_renewal_pass_failed');
    }

    for (const [id, engine] of lostTables) {
      const captured = cashAtStart.get(id);
      if (
        captured?.engine !== engine ||
        this.tableEngines.get(id) !== engine ||
        engine.getEngineLeaseAuthority()?.generation !== captured.generation
      )
        lostTables.delete(id);
    }
    for (const [id, manager] of lostTournamentIds) {
      const captured = tournamentsAtStart.get(id);
      if (
        captured?.manager !== manager ||
        this.tournamentEngines.get(id) !== manager ||
        manager.getTournamentLeaseGeneration() !== captured.generation
      )
        lostTournamentIds.delete(id);
    }

    // A retained transport does not suppress local expiration/retirement. These
    // current-object checks extend no proof and launch only existing causal cleanup.
    for (const [tableId, engine] of this.tableEngines) {
      const authority = engine.getEngineLeaseAuthority();
      if (
        authority?.scope === 'cash' &&
        authority.verified &&
        !engine.hasCurrentEngineLeaseAuthority()
      ) {
        lostTables.set(tableId, engine);
      }
    }
    for (const [tournamentId, manager] of this.tournamentEngines) {
      if (!manager.hasCurrentTournamentLeaseAuthority())
        lostTournamentIds.set(tournamentId, manager);
    }

    const lostCashEngines: Array<[string, ServerTableEngine]> = [];
    for (const [tableId, engine] of lostTables) {
      if (this.tableEngines.get(tableId) !== engine || this.tournamentOwnedTables.has(tableId)) {
        continue;
      }
      /* "I COULD NOT TELL" IS NOT "ANOTHER INSTANCE TOOK IT" (2026-10-02).
         The tournament half has said which since 2026-09-26; the cash half
         still blamed "another engine instance" for every loss. In the
         2026-10-02 22:27Z storm ~340 tables reported that while one instance
         existed and its rows still named it: the proof had simply run out
         while PostgREST's pool answered nobody. Both are fenced the same. */
      if (this.rollingHandoff?.isTransferring({ scope: 'table', key: tableId })) {
        // Rolling handoff moved this lease on purpose; the coordinator retires it.
        engine.fenceForEngineLeaseLoss('engine_handoff_yielded', false);
        continue;
      }
      const refuted = this.cashLeasesRefutedByDatabase?.has(engine) === true;
      reportError(
        new Error(
          refuted
            ? `Lost the deal-lease on table ${tableId}: the database named another holder, a stale row or none`
            : `Table ${tableId} could not prove its deal-lease inside its window: no heartbeat answer arrived, and the database did not say it moved`
        ),
        'GameServer.table_lease_lost',
        { tableId, verdict: refuted ? 'refuted' : 'unproven' }
      );
      engine.fenceForEngineLeaseLoss('cash_table_lease_lost', false);
      lostCashEngines.push([tableId, engine]);
    }

    /**
     * ONLY A LOST LEASE IS RE-ADOPTION DISTRESS (2026-09-11)
     *
     * A manager whose lease lapsed is the re-adoption storm's signature, so
     * #4212 told the RUNNING re-adoption budget about it, as a failed cash
     * start tells C20. But it charged every manager this pass retires, and a
     * tournament that finishes stops its own manager and leaves it in
     * tournamentEngines for this pass to retire; renewal refuses a stopped
     * manager, so every normal completion came through here as a lost lease.
     * Production's retained logs show it: each of three completions was
     * followed 4-7s later by "Lost the tournament lease ... to another engine
     * instance". At 400-700 completions an hour that is distress on half the
     * lane's passes or more, which held the budget between a half and a fifth
     * of its design with no lease trouble at all, and made /health's "pinned
     * at the floor" mean nothing.
     *
     * So each manager is judged BEFORE the fence below, because the fence sets
     * the expiry flag the judgment reads. One that stood down on its own with
     * its lease intact is fenced and retired without a report or a charge. An
     * expired proof, a database fence or a takeover while running is still
     * reported and charged. (A stand-down whose proof then lapsed before this
     * pass could read it - a stall of fifteen seconds or more - still counts:
     * that stall is itself the storm's signature.)
     *
     * And a manager is judged ONCE. A quarantined one whose stop() keeps
     * failing stays in tournamentEngines and comes back through here on every
     * pass; charging it each time would hold the budget at the floor for the
     * life of the process with no storm at all.
     */
    const lostManagers: Array<[string, TournamentManager]> = [];
    for (const [tournamentId, manager] of lostTournamentIds) {
      if (this.tournamentEngines.get(tournamentId) !== manager) continue;
      // Rolling handoff moved this lease on purpose: it is fenced below but
      // never judged, reported or charged, and the coordinator retires it.
      const movedOnPurpose =
        this.rollingHandoff?.isTransferring({ scope: 'tournament', key: tournamentId }) === true;
      if (movedOnPurpose) this.tournamentManagersJudgedLost.add(manager);
      if (!this.tournamentManagersJudgedLost.has(manager)) {
        this.tournamentManagersJudgedLost.add(manager);
        /* "I COULD NOT TELL" IS NOT "I LOST IT" (2026-09-26, CLAUDE.md 10.86).
           A manager is fenced either way - an unproven generation must not
           deal - but the report says which. Only a database answer naming
           another holder, a stale row or none is a refutation; a proof that
           simply ran out while no answer arrived is `unproven`. On
           2026-09-26 04:45:26 every one of 338 reports read "lost" while
           every lease row still named this instance and generation. */
        if (!manager.stoodDownWithItsLeaseIntact()) {
          reportError(
            new Error(
              this.tournamentLeasesRefutedByDatabase?.has(manager)
                ? `Tournament ${tournamentId} no longer proves its current lease generation: the database named another holder, a stale row or none`
                : this.tournamentLeaseRenewalFailures?.has(manager)
                  ? `Tournament ${tournamentId} heartbeat answered, but this manager or one of its dealers refused the renewal`
                  : `Tournament ${tournamentId} could not prove its lease generation inside its window: no answer arrived, and the database did not say it moved`
            ),
            'GameServer.tournament_lease_lost',
            {
              tournamentId,
              renewalFailure: this.tournamentLeaseRenewalFailures?.get(manager) ?? null,
              verdict: this.tournamentLeasesRefutedByDatabase?.has(manager)
                ? 'refuted'
                : 'unproven',
            }
          );
          this.tournamentResumeDistress++;
        }
      }
      manager.fenceForTournamentLeaseLoss();
      if (movedOnPurpose) continue;
      lostManagers.push([tournamentId, manager]);
    }

    for (const [tableId, engine] of lostCashEngines) {
      void this.recoverDirectTableEngine(tableId, engine, 'cash_table_lease_lost').catch((error) =>
        reportError(error, 'GameServer.table_lease_lost_recovery_failed', { tableId })
      );
    }
    for (const [tournamentId, manager] of lostManagers) {
      /* A LOST LEASE DOES NOT RETRY A QUARANTINED STOP (2026-09-27).
         The first lost-lease stop runs at once. If it fails, the manager
         stays in tournamentEngines, never proves lease authority again, and
         so is back in this set on every ~5s pass. Relaunching the stop here
         each time ignored the quarantine's 10s-to-60s backoff and, because
         each failure re-recorded the quarantine, pushed its due time forward
         so its own retry never fired: production /health on f2e484a3 showed
         six managers with ~16,000 attempts in ~84,000s, one every ~5.2s,
         every one a futile fenced request. #5317 closed the same hole in the
         discovery sweeps; this is the lease pass. The fence above still runs
         on every pass; only the stop is left to the quarantine. */
      if (this.tournamentManagerQuarantine?.heldBy(tournamentId) === manager) continue;
      this.launchServerLifecycleJob(
        this.stopTournamentManagerIfOwned(
          tournamentId,
          manager,
          'GameServer.tournament_lease_lost_stop_failed'
        ),
        'GameServer.tournament_lease_lost_retirement_failed',
        { tournamentId }
      );
    }
    return (
      (cashResult.status !== 'fulfilled' || cashResult.value !== null) &&
      (tournamentResult.status !== 'fulfilled' || tournamentResult.value !== null)
    );
  }

  /**
   * Primary, serialized lease lifecycle. Discovery may spend its full timeout
   * adopting or inspecting tables without delaying this loop. Cadence is based
   * on pass start, not pass completion, so slow RPC time is charged against the
   * next sleep rather than silently added to the authority gap.
   */
  private async runOwnershipLeaseRenewalLoop(generation: number): Promise<void> {
    /* THIS LOOP LEAVING IS AN EVENT, NOT A DETAIL (2026-09-12).
     *
     * It is the only thing that renews every cash lease and every tournament
     * lease in the process. `launchServerLifecycleJob` does not relaunch, so
     * both of its exits used to be permanent and silent: a clean return when
     * the admission generation moves on, and a wedge on a pass that never
     * settles. On 2026-09-12 one of them stopped every renewal in the platform
     * for at least two hours and nothing anywhere said so - no log line, no
     * `reportError`, no metric. The engine kept claiming leases 233 times a
     * minute and kept killing every table on its 20-second proof.
     *
     * The wedge is closed in `renewOwnedEngineLeaseProofs`. The clean exit is
     * closed here: leaving is recorded, and leaving while this generation is
     * still the live one is a fault, because nothing will start it again. */
    try {
      while (this.directAdmissionIsCurrent(generation)) {
        const passStartedAt = performance.now();
        /* AN ABANDONED PASS HAS TO RELEASE THE LOOP, NOT JUST THE SLOT
         * (2026-09-12, measured).
         *
         * The abandon timer added earlier today frees
         * `ownershipLeaseRenewalOperation` so a new pass CAN start. This loop
         * is the only thing that ever starts one, and it was still awaiting
         * the promise that timer had just given up on. So the slot opened and
         * nobody walked through it.
         *
         * Production, 2026-09-12, on the release carrying the abandon timer:
         *
         *   10:30   passes_total{abandoned} 0 -> 1
         *   10:30   passes_total{completed} frozen at 374
         *   10:31   cash_lease_proof_expired resumes at ~113 a minute
         *   10:45   frozen at 374 still, and only a restart cleared it
         *
         * `loop_running` read 1 for all fifteen minutes and `threw` stayed 0,
         * so the loop was alive and had simply stopped iterating: one await
         * that never returned. No further pass was abandoned either, which is
         * the proof that none was ever started.
         *
         * So the loop races the pass against the same deadline the pass itself
         * is held to, plus one cadence so the abandon timer always fires first
         * and the slot is free by the time the next iteration asks for it. An
         * abandoned pass keeps running and is still identity-guarded; it just
         * stops being something the platform's only renewal loop waits on.
         *
         * The outcome is recorded by whoever actually decided it: the timer
         * counts `abandoned`, and this counts `completed` or `threw` only when
         * the pass really settled, so one pass is never counted twice. */
        /* A holder rather than two `let`s: both are written only from the
           callbacks below, which the compiler cannot see happening, so a plain
           local would be narrowed to its initial value and the checks after
           the race would read as unreachable. */
        const settlement: { outcome: 'completed' | 'threw' | 'abandoned'; error: unknown } = {
          outcome: 'abandoned',
          error: null,
        };
        const renewal = this.renewOwnedEngineLeaseProofs();
        const pass = renewal.then(
          () => {
            settlement.outcome = this.ownershipLeaseRenewalAbandoned.has(renewal)
              ? 'abandoned'
              : 'completed';
          },
          (error: unknown) => {
            settlement.outcome = 'threw';
            settlement.error = error;
          }
        );
        /* Cancelled and unref'd on purpose: this runs every five seconds for
           the life of the process, so a wait that outlives its own pass would
           leave a handle per pass and hold the event loop open at shutdown. */
        let waitTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          pass,
          new Promise<void>((resolve) => {
            waitTimer = setTimeout(
              resolve,
              OWNERSHIP_LEASE_RENEWAL_ABANDON_MS + OWNERSHIP_LEASE_RENEWAL_CADENCE_MS
            );
            waitTimer.unref?.();
          }),
        ]);
        clearTimeout(waitTimer);
        try {
          if (settlement.outcome === 'completed') {
            leaseRenewalPassesTotal.inc(1, { outcome: 'completed' });
          } else if (settlement.outcome === 'threw') {
            throw settlement.error;
          }
        } catch (error) {
          // A programming or transport surprise cannot permanently remove the
          // platform's primary ownership lifecycle. Existing local deadlines stay
          // authoritative and the next serialized pass still runs.
          //
          // THE COUNT FIRST, THE REPORT SECOND, AND THE REPORT INSIDE ITS OWN
          // TRY (2026-09-12). `reportError` writes to stderr before it does
          // anything else, and on a saturated container pipe that write throws
          // EPIPE/EAGAIN. A throw HERE escapes this catch, escapes the `while`
          // above it, and ends the only loop that renews a lease in this
          // process - the handler written to keep the loop alive being the
          // thing that kills it. errorReporter now guards its own console
          // write; this guards the call, because a catch handler that can
          // throw is not a catch handler.
          leaseRenewalPassesTotal.inc(1, { outcome: 'threw' });
          try {
            reportError(error, 'GameServer.ownership_lease_renewal_pass_threw');
          } catch {
            /* Reporting is never worth the lifecycle. */
          }
        }
        if (!this.directAdmissionIsCurrent(generation)) return;
        const elapsedMs = Math.max(0, performance.now() - passStartedAt);
        await this.sleep(Math.max(0, OWNERSHIP_LEASE_RENEWAL_CADENCE_MS - elapsedMs));
      }
    } finally {
      leaseRenewalLoopRunning.set(0);
      if (this.directAdmissionIsCurrent(generation)) {
        /* The message used to end "nothing relaunches it, so every lease in
           this process will expire". Something does now -
           superviseOwnershipLeaseRenewal below - so the sentence that followed
           the fault was describing the world before the fix, which is the way
           a comment becomes a lie. The FAULT is unchanged and still worth a
           report: this loop must not leave while its generation is live.
           Guarded for the same reason the catch above is. */
        try {
          reportError(
            new Error(
              'ownership lease renewal loop left while its admission generation was still current; ' +
                'superviseOwnershipLeaseRenewal is relaunching it'
            ),
            'GameServer.ownership_lease_renewal_loop_left_early'
          );
        } catch {
          /* Reporting is never worth the lifecycle. */
        }
      }
    }
  }

  /**
   * THE ONE LOOP THAT RENEWS EVERY LEASE IS SUPERVISED (2026-09-12).
   *
   * `launchServerLifecycleJob` reports what a job throws and then forgets it.
   * For every other lifecycle here that is correct: discovery is re-entered on
   * the next sweep, an admission is retried by its own causal registry. This
   * one is different. It is launched exactly ONCE per admission generation and
   * it is the only thing in the process that renews a lease, so its exit is not
   * a fault that costs one pass - it is the end of ownership for every table
   * this process holds.
   *
   * What that cost, measured: every cash lease and every tournament lease
   * expired 20 seconds after the loop left, each engine killed itself on its
   * own proof, re-claimed, and died again - 26,129 engine lives in 2h10m, three
   * quarters of them dealing no hands, 1,483 hands abandoned mid-play, hand
   * volume down 61%. `claim_table_lease_v2` climbed 233 calls a minute while
   * `heartbeat_table_leases_v4` did not move once. It ran like that for at
   * least two hours and nothing said so, because nothing FAILED.
   *
   * `leaseRenewalPassesTotal` and the abandon timer closed the SILENCE. This
   * closes the PERMANENCE. Relaunching is cheap and safe: the loop holds no
   * lock of its own, `renewOwnedEngineLeaseProofs` serialises passes on
   * `ownershipLeaseRenewalOperation` so a relaunch cannot double-renew, and the
   * generation fence here is the same one the loop uses - a stopped or
   * superseded server ends the supervisor rather than resurrecting a dead
   * generation's renewals.
   *
   * The cadence sleep between relaunches is deliberate. A loop that throws the
   * instant it is entered must not become a hot spin, and one skipped cadence
   * is a quarter of the proof window rather than all of it.
   */
  private async superviseOwnershipLeaseRenewal(generation: number): Promise<void> {
    while (this.directAdmissionIsCurrent(generation)) {
      leaseRenewalLoopRunning.set(1);
      try {
        await this.runOwnershipLeaseRenewalLoop(generation);
      } catch (error) {
        /* The loop reports its own faults in its own finally. Reaching here
           means that report, or the finally around it, threw - so this one is
           guarded too. A supervisor that can die of a log line is not a
           supervisor. */
        try {
          reportError(error, 'GameServer.ownership_lease_renewal_loop_threw');
        } catch {
          /* Reporting is never worth the lifecycle. */
        }
      }
      if (!this.directAdmissionIsCurrent(generation)) return;
      /* A RELAUNCH IS AN EVENT, NOT A LOG DETAIL. Without this the cure hides
         the disease: passes keep completing, the gauge is back at 1 within a
         tick, and nobody ever learns the loop died. Zero is the normal reading
         for the life of a process. */
      leaseRenewalLoopRelaunchesTotal.inc(1);
      await this.sleep(OWNERSHIP_LEASE_RENEWAL_CADENCE_MS);
    }
  }

  private startShutdownOwnershipLeaseRenewal(): void {
    if (this.shutdownOwnershipLeaseRenewalOperation) return;
    this.shutdownOwnershipLeaseRenewalActive = true;
    let tracked!: Promise<void>;
    tracked = this.runShutdownOwnershipLeaseRenewalLoop().finally(() => {
      if (this.shutdownOwnershipLeaseRenewalOperation === tracked) {
        this.shutdownOwnershipLeaseRenewalOperation = null;
      }
    });
    this.shutdownOwnershipLeaseRenewalOperation = tracked;
  }

  private async runShutdownOwnershipLeaseRenewalLoop(): Promise<void> {
    while (this.shutdownOwnershipLeaseRenewalActive) {
      const passStartedAt = performance.now();
      await this.renewOwnedEngineLeaseProofs().catch((error) =>
        reportError(error, 'GameServer.shutdown_lease_renewal_pass_threw')
      );
      if (!this.shutdownOwnershipLeaseRenewalActive) return;
      const elapsedMs = Math.max(0, performance.now() - passStartedAt);
      await this.sleep(Math.max(0, OWNERSHIP_LEASE_RENEWAL_CADENCE_MS - elapsedMs));
    }
  }

  private async stopShutdownOwnershipLeaseRenewal(): Promise<void> {
    this.shutdownOwnershipLeaseRenewalActive = false;
    const operation = this.shutdownOwnershipLeaseRenewalOperation;
    if (operation) await operation;
  }
  /** Last orphaned-seat repair pass. See tournament/orphanedSeatRepair.ts. */
  private lastOrphanSeatSweepAt = 0;
  /**
   * First time each COMPLETING row was seen by this process. See
   * `tournament/completingDwell.ts`: the five-minute rule the scan has always
   * claimed cannot be read off the row, because nothing maintains
   * `tournaments.updated_at` on that path.
   */
  private completingFirstSeenAt: Map<string, number> = new Map();
  /**
   * Last time the cash-table discovery RPC completed successfully. Discovery is
   * the only thing that starts engines AND the only thing that reaps zombies —
   * if it stalls, the whole platform is frozen with nothing to notice.
   */
  private lastDiscoveryOkAt: number = Date.now();
  /**
   * When the discovery loop last RAN, as opposed to last succeeded.
   *
   * These are different questions and conflating them restarted healthy
   * engines. `lastDiscoveryOkAt` only advances when the RPC comes back clean,
   * so a minute of database trouble made it look like the loop had stopped —
   * when the loop was in fact running perfectly and being told "no" each time.
   */
  private lastDiscoveryAttemptAt: number = Date.now();

  /**
   * C20 FIX (2026-08-23): bound how many engines may be adopted per sweep, and
   * back off when the database says it is struggling.
   *
   * C19 staggered engine starts by 40ms, which spread the initiation of each
   * start but capped nothing: on a restart every table in the discovery result
   * still had its start() issued inside one sweep, and because those starts are
   * fired and not awaited, ~180 engines were loading seats and table config
   * concurrently against a database already absorbing the reconnect storm.
   *
   * Measured nine minutes after a restart: 686 statement timeouts in three
   * minutes, 35 hand-history insert failures, 21 lost table leases, discovery
   * stalled 108 seconds, and health reporting liveness dead while the process
   * was in fact fine. Hand throughput fell from ~250/min to 24/min. Zero lock
   * waits throughout - this was never contention, it was concurrency.
   *
   * The amplifier is that failure was free to repeat. A start that times out
   * deletes itself from tableEngines (see the .catch below), so the very next
   * sweep retried the same volume into the same overloaded database. Load
   * caused failure, failure recreated the load.
   *
   * The control law lives in engineStartBudget.ts, pure and tested there.
   */
  private engineStartBudget: number = ENGINE_START_BUDGET_MAX;
  /**
   * Set by the async .catch on engine.start(), read and cleared once per sweep.
   * A start failure is the earliest honest signal that adoption is outrunning
   * what the database can serve - earlier than the discovery RPC failing,
   * because that RPC is one cheap indexed read and a start is many.
   */
  private engineStartFailures: number = 0;
  /**
   * C20 for RUNNING re-adoption (2026-09-10). discoverTournaments used to resume
   * every managerless RUNNING tournament in one pass: ~740 claims and ~1000
   * table engines in three seconds, which starved the lease heartbeats, fenced
   * the managers, and handed the same ~740 back to the next pass. Same AIMD law
   * as the cash fleet (nextEngineStartBudget), its own instance so neither loop
   * adjusts the other's budget. See tournamentResumeBudget.ts.
   */
  private tournamentResumeBudget: number = ENGINE_START_BUDGET_MAX;
  /**
   * HOW LONG THE LAST HAND TOOK, PER BREAK (Dan 2026-11-06). From the :55
   * last-hand call to the moment a tournament's own five minutes started,
   * i.e. until every table of it had finished its hand on screen and parked.
   * `maxMs` is the slowest tournament of the most recent break, `lastMs` the
   * most recent tournament to start its countdown, `tournaments` how many
   * have started one in that break. Published on /health and /metrics so a
   * slow break start is a number, not a screenshot. Identification only.
   */
  private breakLastHandWait = {
    breakGeneration: 0,
    calledAt: 0,
    lastMs: -1,
    maxMs: -1,
    tournaments: 0,
  };
  /**
   * Live horse-decision expiries as of the previous re-adoption pass, so only
   * NEW ones count as distress (decisionPipelinePressure.ts). A recovery that
   * expires in-flight decisions is not a recovery, and before 2026-09-27 the
   * budget above could not see that happening: every resume on 2026-09-22
   * 13:24 SUCCEEDED while the pipeline went to 1,320 expiries and 9,274 ms of
   * queue age, so the pass was never distressed and the budget climbed.
   */
  private decisionPipelineExpiredBaseline: number = 0;
  /**
   * Distress since the last tournament pass, read and cleared once per pass:
   * a discovery resume that threw or had to schedule a retry, and each manager
   * the lease renewal pass found had lost its lease - once per manager, and
   * never one that stood down on its own (2026-09-11).
   */
  private tournamentResumeDistress: number = 0;
  /**
   * Every manager generation the renewal pass has already judged lost,
   * charged or not, so none is judged (or charged) twice. See
   * performOwnedEngineLeaseProofRenewal.
   */
  private readonly tournamentManagersJudgedLost = new WeakSet<TournamentManager>();
  /** Managers a heartbeat ANSWER refuted (taken, stale, missing, other generation). */
  private tournamentLeasesRefutedByDatabase?: WeakSet<TournamentManager>;
  private tournamentLeaseRenewalFailures?: WeakMap<
    TournamentManager,
    { reason: string; tableId?: string }
  >;
  /** Cash engines a heartbeat ANSWER refuted (taken, stale, missing, other generation). */
  private cashLeasesRefutedByDatabase?: WeakSet<ServerTableEngine>;
  /** Discovery-launched resume admissions not yet settled, by launch time. */
  private tournamentResumesInFlight = new Map<string, number>();
  /**
   * RUNNING ids whose last lane resume came back without a manager, each on a
   * doubling cooldown (2026-09-11, tournamentResumeBudget.ts), so a head of
   * events that cannot resume no longer takes every slot on every pass.
   */
  private readonly tournamentResumeCooldowns = new RunningResumeCooldowns();
  /**
   * Managers that could not be stopped and therefore still hold their slot.
   * stopOwnedTournamentManager keeps a failed teardown as the owner on purpose
   * and says so: "Keep it quarantined for the next cleanup pass." Until
   * 2026-09-21 there was no next cleanup pass, so six RUNNING tournaments sat
   * behind six corpses for as long as a week while every number on /health
   * read healthy. See tournament/quarantinedTournamentManagers.ts.
   */
  private tournamentManagerQuarantine?: QuarantinedTournamentManagers;
  /** Decided events a quarantined manager holds: the key last reported per event. */
  private decidedEventsHeldReported?: Map<string, string>;
  /** How many decided events the last sweep pass found held by a quarantined manager. */
  private decidedEventsHeldByQuarantine?: number;
  /** Bookkeeping that could not be recorded; never a reason to change a stop. */
  private tournamentQuarantineBookkeepingFailures?: number;
  /**
   * Why the last custody transfer for a manager was refused, by that exact
   * manager. Read by the quarantine record so /health can say it, and
   * compared by `noteF06CustodyRefusal` so a refusal that repeats every
   * five seconds is logged once and a refusal that CHANGES is logged again.
   * Before 2026-09-25 a refused transfer left no trace at all: seventeen
   * quarantined managers, thousands of attempts each, zero log lines.
   */
  private tournamentCustodyRefusals?: WeakMap<TournamentManager, F06CustodyRefusal>;
  private tournamentCustodyRefusalsReported?: WeakMap<TournamentManager, string>;

  /** Applies the C20 control law to this instance. Returns the new budget. */
  private adjustEngineStartBudget(distressed: boolean): number {
    this.engineStartBudget = nextEngineStartBudget(this.engineStartBudget, distressed);
    return this.engineStartBudget;
  }

  private clearDirectTableRecovery(tableId: string): void {
    const timer = this.directTableRecoveryTimers.get(tableId);
    if (timer) clearTimeout(timer);
    this.directTableRecoveryTimers.delete(tableId);
    this.directTableRecoveryAttempts.delete(tableId);
    this.directTableAdmissionLeaseGenerations.delete(tableId);
  }

  /**
   * A STANDING REFUSAL IS SAID ONCE AND HELD, NOT REBUILT EVERY FIVE SECONDS
   * (2026-09-29). The retained-hand door refused this cash table's start from
   * durable state. Record the hold, and report only when the refusal is new
   * or its code changed; an unchanged answer on recheck extends the hold in
   * silence.
   */
  private holdRetainedHandRefusal(tableId: string, code: string): void {
    const holds = (this.retainedHandHolds ??= new Map());
    const previous = holds.get(tableId);
    holds.set(tableId, { code, until: Date.now() + RETAINED_HAND_REFUSAL_RECHECK_MS });
    // The horse fleet reads this before it seats anyone (retainedHandHolds.ts).
    markRetainedHandHold(tableId);
    if (previous?.code === code) return;
    reportError(
      new Error(
        `Retained hand refused this cash table's start: ${code}. The table is held, ` +
          `not rebuilt, and asked again every ${RETAINED_HAND_REFUSAL_RECHECK_MS / 60_000} minutes.`
      ),
      'GameServer.retained_hand_refusal_holds_table',
      { tableId, code, previousCode: previous?.code ?? null }
    );
  }

  /** The table started: its hold ends, and if it had been reported, so does that. */
  private releaseRetainedHandHold(tableId: string): void {
    clearRetainedHandHold(tableId);
    const previous = this.retainedHandHolds?.get(tableId);
    if (!previous) return;
    this.retainedHandHolds!.delete(tableId);
    console.log(
      `[GameServer] Cash table ${tableId} started; its retained-hand hold (${previous.code}) is released.`
    );
  }

  private retainedHandHeld(tableId: string): boolean {
    const hold = this.retainedHandHolds?.get(tableId);
    return hold !== undefined && Date.now() < hold.until;
  }

  /** Read-only view for /health and tests. */
  getRetainedHandHolds(): ReadonlyMap<string, { code: string; until: number }> {
    return this.retainedHandHolds ?? new Map();
  }

  /**
   * Preserve one exact table's recovery obligation after a transient admission
   * failure. This is not a fleet scan: it is armed only by the failed causal
   * operation, names one durable table id, and disarms on success, closure, a
   * proven foreign owner, or process shutdown.
   */
  private scheduleDirectTableRecovery(tableId: string, reason: string): void {
    if (!this.running || this.tournamentOwnedTables.has(tableId)) {
      this.clearDirectTableRecovery(tableId);
      return;
    }
    if (this.directTableRecoveryTimers.has(tableId)) return;

    const attempt = (this.directTableRecoveryAttempts.get(tableId) ?? 0) + 1;
    this.directTableRecoveryAttempts.set(tableId, attempt);
    // The wait comes from the table's failure streak, not from `attempt`: the
    // attempt count is cleared when a replacement reaches ready, which made a
    // table that died after ready wait 250 ms every time, for ever.
    const { delayMs } = this.directTableRestartBackoff.recordFailure(tableId);
    const timer = setTimeout(() => {
      if (this.directTableRecoveryTimers.get(tableId) !== timer) return;
      this.directTableRecoveryTimers.delete(tableId);
      void this.ensureCashTableEngineAdmission(tableId)
        .then((outcome) => {
          if (outcome === 'retryable_failure') {
            this.scheduleDirectTableRecovery(tableId, reason);
            return;
          }
          this.clearDirectTableRecovery(tableId);
        })
        .catch((error) => {
          reportError(error, 'GameServer.direct_table_recovery_admission_threw', {
            tableId,
            reason,
            attempt,
          });
          this.scheduleDirectTableRecovery(tableId, reason);
        });
    }, delayMs);
    timer.unref?.();
    this.directTableRecoveryTimers.set(tableId, timer);
  }

  private finishDirectTableAdmission(
    tableId: string,
    reason: string,
    outcome: DirectTableAdmission
  ): void {
    if (outcome === 'retryable_failure') {
      this.scheduleDirectTableRecovery(tableId, reason);
      return;
    }
    this.clearDirectTableRecovery(tableId);
  }

  /**
   * Publish the readiness of every direct engine generation before start can
   * yield. Discovery used to publish only the engine map entry, so an arriving
   * viewer saw `running=true` and was admitted while table configuration and
   * the first authoritative snapshot were still loading.
   */
  private trackDirectTableEngineReadiness(
    tableId: string,
    engine: ServerTableEngine
  ): Promise<DirectTableAdmission> {
    const outcome = engine.ready.then<DirectTableAdmission>(async (ready) => {
      if (ready) {
        this.releaseRetainedHandHold(tableId);
        // Starts the stability clock; the streak ends only if this
        // generation is still up TableRestartBackoff.STABLE_MS from now.
        this.directTableRestartBackoff.recordReady(tableId);
        return 'ready';
      }
      if (engine.getStartupRetainedHandRefusal()) {
        try {
          // Exact teardown and lease release first, exactly as for a closed
          // policy; the hold was recorded when start() rejected.
          await this.recoverDirectTableEngine(
            tableId,
            engine,
            'startup_retained_hand_refused',
            true
          );
          return 'retained_hand_refused';
        } catch (cleanupError) {
          reportError(cleanupError, 'GameServer.retained_hand_refused_cleanup_unconfirmed', {
            tableId,
          });
          return 'retryable_failure';
        }
      }
      if (!engine.getStartupPolicyRefusal()) return 'retryable_failure';
      try {
        // Boolean readiness is already false. Keep the classified admission
        // pending until its exact engine/lease cleanup has actually finished;
        // an early policy_closed result could erase a failed cleanup's retry.
        await this.recoverDirectTableEngine(tableId, engine, 'startup_policy_closed', true);
        return 'policy_closed';
      } catch (cleanupError) {
        reportError(cleanupError, 'GameServer.policy_closed_table_cleanup_unconfirmed', {
          tableId,
        });
        return 'retryable_failure';
      }
    });
    const tracked = outcome.finally(() => {
      if (this.tableEngineStartPromises.get(tableId) === tracked) {
        this.tableEngineStartPromises.delete(tableId);
      }
    });
    this.tableEngineStartPromises.set(tableId, tracked);
    return tracked;
  }

  /**
   * A detached dealing-loop/watchdog failure cannot reject engine.start(): by
   * then start has already handed control to the loop. Bind that exact engine
   * generation back to this map owner so terminal state initiates teardown
   * immediately instead of waiting for the five-second discovery scanner.
   */
  private wireDirectTableEngineRecovery(tableId: string, engine: ServerTableEngine): void {
    engine.onRestartRequired((reason) => {
      void this.recoverDirectTableEngine(tableId, engine, reason).catch((error) => {
        reportError(error, 'GameServer.direct_table_engine_recovery_threw', {
          tableId,
          reason,
        });
        this.scheduleDirectTableRecovery(tableId, reason);
      });
    });
  }

  private async recoverDirectTableEngine(
    tableId: string,
    engine: ServerTableEngine,
    reason: string,
    deferReadmission = false
  ): Promise<void> {
    const existingRecovery = this.directTableEngineRecoveries.get(engine);
    if (existingRecovery) return existingRecovery;

    const operation = this.performDirectTableEngineRecovery(
      tableId,
      engine,
      reason,
      deferReadmission
    );
    const tracked = operation.finally(() => {
      // De-duplicate only while this exact recovery is live. Retaining a
      // rejected promise here made every later causal retry join the same old
      // rejection forever, so a transient teardown failure permanently
      // quarantined the table even though its per-table retry kept firing.
      if (this.directTableEngineRecoveries.get(engine) === tracked) {
        this.directTableEngineRecoveries.delete(engine);
      }
      this.directTableEngineRecoveryJobs.delete(tracked);
    });
    this.directTableEngineRecoveries.set(engine, tracked);
    this.directTableEngineRecoveryJobs.add(tracked);
    return tracked;
  }

  private async performDirectTableEngineRecovery(
    tableId: string,
    engine: ServerTableEngine,
    reason: string,
    deferReadmission: boolean
  ): Promise<void> {
    if (!this.running || this.tableEngines.get(tableId) !== engine) return;
    // TournamentManager owns tournament replacement and installs its own
    // generation callback. Never race that authority from the cash lane.
    if (this.tournamentOwnedTables.has(tableId)) return;
    if (this.evictingIdleCashTables?.has(tableId)) return;

    const leaseAuthority = engine.getEngineLeaseAuthority();
    try {
      await engine.stop();
    } catch (error) {
      reportError(error, 'GameServer.direct_table_engine_recovery_teardown_failed', {
        tableId,
        reason,
      });
      // Cleanup diagnostics may reject after process ownership was released;
      // that generation is safe to retire. An earlier teardown failure is
      // different: hiding the still-owning object from the final shutdown
      // snapshot would let GameServer release its distributed lease while a
      // scheduler/timer owner remained alive. Keep it quarantined and fail
      // closed so shutdown can prove (or refuse) ownership release.
      if (!engine.hasReleasedProcessOwnership()) throw error;
    }
    if (this.tableEngines.get(tableId) !== engine) return;

    /* Keep the terminal object published until its exact database generation
       is released. A concurrent admission therefore joins this recovery
       instead of choosing a new UUID while the old same-instance row is still
       live. Exact release cannot erase a later generation. */
    if (leaseAuthority?.scope === 'cash' && leaseAuthority.verified) {
      const release = await releaseTables([
        { tableId, leaseGeneration: leaseAuthority.generation },
      ]);
      if (release.status !== 'confirmed') {
        throw new Error(
          `Cash lease release was not confirmed for ${tableId}/${leaseAuthority.generation}: ` +
            `${release.reason} after ${release.attempts} attempt(s): ${release.detail}`
        );
      }
    }
    if (this.tableEngines.get(tableId) !== engine) return;

    this.tableEngines.delete(tableId);
    this.releaseWeeklyPayout(engine);
    tableStateHub.dropTable(tableId);
    if (!this.running) return;
    // Rolling handoff: a table that moved (or is moving) to another instance
    // is not re-admitted here; its new owner, or ordinary recovery, deals it.
    if (this.rollingHandoff?.suppressesReadmission({ scope: 'table', key: tableId })) return;

    if (engine.getStartupPolicyRefusal() || engine.getStartupRetainedHandRefusal()) {
      // Closure is not a crash, and neither is a standing retained-hand
      // refusal. Cleanup and exact lease release above still apply; an
      // unavailable cleanup result must never reach this branch.
      this.clearDirectTableRecovery(tableId);
      this.directTableRestartBackoff.forget(tableId);
      return;
    }

    // A start that exhausted its own transient retries gets a causal backoff.
    // A detached runtime death on a table that has been HEALTHY is replaced
    // immediately - the players are waiting. A death on a table whose last
    // replacement never proved itself is a repeat (2026-10-17): rebuilding it
    // on the spot is the loop that turned one sick table into hundreds of
    // kills, so it waits its streak's turn like a failed start does. Both
    // remain exact to this table; neither waits for the discovery scanner.
    if (deferReadmission || this.directTableRestartBackoff.isRepeating(tableId)) {
      this.scheduleDirectTableRecovery(tableId, reason);
      return;
    }
    this.directTableRestartBackoff.recordFailure(tableId);
    const outcome = await this.ensureCashTableEngineAdmission(tableId);
    this.finishDirectTableAdmission(tableId, reason, outcome);
  }

  /**
   * Evict non-tournament, non-dealing cash table engines that have had 0
   * seated players AND 0 WS subscribers continuously for IDLE_CASH_EVICTION_MS.
   * Stopping the engine and releasing its DB lease removes it from the 5s
   * `heartbeat_table_leases_v4` loop until a player or viewer reconnects via
   * `ensureCashTableEngine(tableId)`.
   */
  async sweepIdleCashTables(
    nowMs: number,
    seatedCounts: ReadonlyMap<string, number>
  ): Promise<string[]> {
    const evicted: string[] = [];
    for (const trackedId of this.idleCashTableSince.keys()) {
      if (!this.tableEngines.has(trackedId)) {
        this.idleCashTableSince.delete(trackedId);
      }
    }
    const candidates: Array<[string, ServerTableEngine]> = [];
    for (const [id, engine] of this.tableEngines) {
      if (
        this.tournamentOwnedTables.has(id) ||
        engine.isTournament() ||
        !engine.isRunning() ||
        this.evictingIdleCashTables.has(id) ||
        this.directTableAdmissionOperations.has(id)
      ) {
        this.idleCashTableSince.delete(id);
        continue;
      }
      const isIdle =
        (seatedCounts.get(id) ?? 0) === 0 &&
        engine.seatedCount() === 0 &&
        !engine.hasActiveHand() &&
        tableStateHub.subscriberCount(id) === 0;
      if (!isIdle) {
        this.idleCashTableSince.delete(id);
        continue;
      }
      const since = this.idleCashTableSince.get(id);
      if (since === undefined) {
        this.idleCashTableSince.set(id, nowMs);
        continue;
      }
      if (nowMs - since >= GameServer.IDLE_CASH_EVICTION_MS) {
        candidates.push([id, engine]);
      }
    }
    for (const [id, engine] of candidates) {
      try {
        if (await this.evictIdleCashTableEngine(id, engine)) {
          evicted.push(id);
        }
      } catch (err) {
        reportError(err, 'GameServer.idle_cash_engine_eviction_failed', { tableId: id });
      }
    }
    return evicted;
  }

  private async evictIdleCashTableEngine(
    tableId: string,
    engine: ServerTableEngine
  ): Promise<boolean> {
    if (
      !this.running ||
      this.evictingIdleCashTables.has(tableId) ||
      this.tableEngines.get(tableId) !== engine ||
      this.tournamentOwnedTables.has(tableId) ||
      engine.isTournament()
    ) {
      return false;
    }
    // Re-check live occupancy and subscribers right before tearing down.
    if (
      engine.seatedCount() > 0 ||
      engine.hasActiveHand() ||
      tableStateHub.subscriberCount(tableId) > 0
    ) {
      this.idleCashTableSince.delete(tableId);
      return false;
    }
    this.evictingIdleCashTables.add(tableId);
    try {
      const leaseAuthority = engine.getEngineLeaseAuthority();
      try {
        await engine.stop();
      } catch (error) {
        if (!engine.hasReleasedProcessOwnership()) throw error;
      }
      if (this.tableEngines.get(tableId) !== engine) return false;
      if (leaseAuthority?.scope === 'cash' && leaseAuthority.verified) {
        const release = await releaseTables([
          { tableId, leaseGeneration: leaseAuthority.generation },
        ]);
        if (release.status !== 'confirmed') {
          throw new Error(
            `Idle cash lease release was not confirmed for ${tableId}/${leaseAuthority.generation}: ` +
              `${release.reason} after ${release.attempts} attempt(s): ${release.detail}`
          );
        }
      }
      if (this.tableEngines.get(tableId) !== engine) return false;
      this.tableEngines.delete(tableId);
      this.idleCashTableSince.delete(tableId);
      this.releaseWeeklyPayout(engine);
      tableStateHub.dropTable(tableId);
      this.clearDirectTableRecovery(tableId);
      this.directTableRestartBackoff.forget(tableId);
      console.log(
        `[GameServer] Evicted idle cash table engine ${tableId} (0 seated, 0 subscribers for >=${GameServer.IDLE_CASH_EVICTION_MS / 1000}s; lease released)`
      );
      return true;
    } finally {
      this.evictingIdleCashTables.delete(tableId);
    }
  }

  /**
   * Close an acquired-but-never-published cash generation before any new claim.
   * This is a causal release barrier, not a delayed reconciliation scan: the
   * exact table admission that observes it must prove deletion or fail closed.
   */
  private async awaitDirectTableLeaseRelease(tableId: string): Promise<void> {
    for (;;) {
      const leaseGeneration = this.directTablePendingLeaseReleases.get(tableId);
      if (!leaseGeneration) return;
      const outcome = await releaseTables([{ tableId, leaseGeneration }]);
      if (outcome.status !== 'confirmed') {
        throw new Error(
          `Pending cash lease release remains unconfirmed for ${tableId}/${leaseGeneration}: ` +
            `${outcome.reason} after ${outcome.attempts} attempt(s): ${outcome.detail}`
        );
      }
      if (this.directTablePendingLeaseReleases.get(tableId) === leaseGeneration) {
        this.directTablePendingLeaseReleases.delete(tableId);
      }
      if (this.directTableAdmissionLeaseGenerations.get(tableId) === leaseGeneration) {
        this.directTableAdmissionLeaseGenerations.delete(tableId);
      }
    }
  }
  /**
   * When this process started. Used to keep boot from looking like death --
   * see the startup grace in getStatus().
   */
  private readonly processStartedAt: number = Date.now();
  /** Where boot time goes, phase by phase, published on /health as bootPhases. */
  private readonly bootTimeline = new BootPhaseTimeline();
  /**
   * MEMORY GOVERNOR (Phase 6, 2026-10-31). Over the soft RSS ceiling no NEW
   * cash table engine is admitted (running tables and tournaments continue)
   * and the Horse journal writers bound their archive ring; over the hard
   * ceiling for three samples the process requests ONE controlled drain and
   * leader hand-off instead of waiting for the kernel's SIGKILL. State is on
   * /health as memoryGovernor. See observability/memoryGovernor.ts.
   */
  private readonly memoryGovernor = new MemoryGovernor({
    sampleRssBytes: () => sampleProcessMemory().rssBytes,
    processStartedAt: this.processStartedAt,
    onHandOff: (reason) => {
      reportError(new Error(`Engine memory hard ceiling: ${reason}`), 'GameServer.memory_hand_off');
      requestLeadershipHandOff(reason);
    },
    // Detection only: observe mode, hardAction=alert, or the uptime guard.
    onHardCeilingWithheld: (reason) =>
      reportError(
        new Error(`Engine memory hard ceiling (no action): ${reason}`),
        'GameServer.memory_hard_ceiling_observed'
      ),
    onPressureChange: (level, rssMb, enforcing) =>
      console.warn(
        `[GameServer] memory governor -> ${level} (rss ${rssMb} MB); ` +
          (!enforcing
            ? 'observe mode: no action taken'
            : level === 'normal'
              ? 'admitting new tables again'
              : 'new cash tables held')
      ),
  });
  private tournamentEngines: Map<string, TournamentManager> = new Map();
  /** Cursor for the existing bounded never-dealt candidate pass; no new timer. */
  private neverDealtCandidateCursor: string | null = null;
  /**
   * When each installed manager was admitted. The never-dealt sweep measures a
   * manager's idleness from here, not from the event's started_at: an event
   * that started days ago and was just continued has a manager that is seconds
   * old (2026-09-26, e9c07fe8: every fresh manager retired inside its Spin
   * reveal hold, before its first deal).
   */
  private tournamentManagerAdmittedAtMs: WeakMap<TournamentManager, number> = new WeakMap();
  /** Startup and every restored hold must finish before a direct dealer handoff. */
  private tournamentManagersReadyForCapacityWake = new WeakSet<TournamentManager>();
  /** Re-entrancy guard for the event-driven managerless bounty-outbox drain. */
  private bountyRecoverySweepInFlight = false;
  /** A committed outbox event arrived while the current bounded drain was active. */
  private bountyRecoveryRequested = false;
  /** One causal timer for the database-reported relative retry delay, never a polling interval. */
  private bountyRecoveryDueTimer: NodeJS.Timeout | null = null;
  private bountyRecoveryDueAt = 0;
  private bountyRecoveryTransportBackoffMs = 1_000;
  private bountyRecoveryContentionBackoffMs = 50;
  /**
   * One process-wide durable browser-action bridge. Realtime is the primary
   * delivery path; rows are acknowledged only after a live manager accepts
   * the wake, so subscribe-then-drain also closes the boot/reconnect gap.
   */
  private tournamentManagerWakeChannel: ReturnType<typeof supabase.channel> | null = null;
  private tournamentManagerWakeDrainInFlight = false;
  /** A global drain signal arrived while the final snapshot page was in flight. */
  private tournamentManagerWakeDrainRequested = false;
  /** Retry only a failed durable-wake read; this is a causal backoff, never a scan interval. */
  private tournamentManagerWakeDrainRetryTimer: NodeJS.Timeout | null = null;
  private tournamentManagerWakeDrainRetryBackoffMs = 250;
  /** Invalidates a scheduled read retry across shutdown/restart lifecycle changes. */
  private tournamentManagerWakeDrainRetryGeneration = 0;
  private tournamentManagerWakeReconnectTimer: NodeJS.Timeout | null = null;
  private tournamentManagerWakeReconnectBackoffMs = 1_000;
  /** Subscribe-first delivery for durable bounty obligations. */
  private tournamentBountyObligationChannel: ReturnType<typeof supabase.channel> | null = null;
  private tournamentBountyReconnectTimer: NodeJS.Timeout | null = null;
  private tournamentBountyReconnectBackoffMs = 1_000;
  /**
   * Each recreated process channel gets its own topic (2026-10-15). realtime-js
   * keys its channel registry by TOPIC: `channel(topic)` returns an existing
   * channel of that topic, `_remove()` drops every channel of that topic, and
   * replies are routed to whichever channel holds the topic. A replacement on
   * the old topic could therefore be handed the dying channel, or be removed
   * from the registry by the old channel's late close, after which its join
   * replies reach nobody and it times out and silently rejoins for ever.
   */
  private tournamentRealtimeChannelGeneration = 0;

  /** Compare-and-delete: an old async continuation never owns a new slot. */
  private ownsTournamentManager(tournamentId: string, manager: TournamentManager): boolean {
    return this.tournamentEngines.get(tournamentId) === manager;
  }

  /** Terminal receipt adoption owns this synchronous archive transition. Unknown
   * custody remains in the original Set; only authentic physical seals enter
   * the bounded historical window. Never drop the drained owner on refusal. */
  private archiveCompletedF06Custody(original: DrainedF06Custody, terminalProof: unknown): void {
    const tournamentId = original.tournamentId;
    const entry = completeF06Custody(original, terminalProof);
    this.completedF06TournamentCustody ??= new Map();
    this.completedF06DiagnosticWindows ??= new Map();
    if (
      !(this.completedF06TournamentCustody instanceof Map) ||
      !(this.completedF06DiagnosticWindows instanceof Map)
    )
      throw Error('completed custody archive unavailable');
    if (entry.status === 'sealed') {
      const prior =
        this.completedF06DiagnosticWindows.get(tournamentId) ??
        createCompletedF06DiagnosticWindow(tournamentId);
      const next = appendCompletedF06DiagnosticWindow(prior, entry);
      this.completedF06DiagnosticWindows.set(tournamentId, next);
    } else {
      const unresolved = this.completedF06TournamentCustody.get(tournamentId) ?? new Set();
      unresolved.add(entry);
      this.completedF06TournamentCustody.set(tournamentId, unresolved);
    }
  }

  /** The verified terminal cleanup caller owns this exact manager. Retire only
   * detached historical data; unresolved or mismatched custody is untouched. */
  retireCompletedF06CustodyMetadata(
    tournamentId: string,
    manager: unknown,
    receiptTournamentId: string
  ): number {
    if (receiptTournamentId !== tournamentId || !(this.tournamentEngines instanceof Map)) return 0;
    const current = this.tournamentEngines.get(tournamentId);
    if (
      !current ||
      current !== manager ||
      current.isRunning() ||
      current.getTableIds().length > 0 ||
      current.isF06RecoveryOwner()
    )
      return 0;
    for (const active of [
      this.drainedF06TournamentCustody,
      this.durableMixedF06Custody,
      this.mixedF06AdmissionContinuations,
    ])
      if (!(active instanceof Map) || active.has(tournamentId)) return 0;
    if (!(this.completedF06TournamentCustody instanceof Map)) return 0;
    if (!(this.completedF06DiagnosticWindows instanceof Map)) return 0;
    const windowValue = this.completedF06DiagnosticWindows.get(tournamentId);
    const window = windowValue
      ? this.inspectCompletedF06DiagnosticWindow(windowValue, tournamentId)
      : null;
    if (windowValue && (!window || window.unsealed.length > 0)) return 0;
    const entries = this.completedF06TournamentCustody.get(tournamentId);
    if (entries !== undefined && !(entries instanceof Set)) return 0;
    let retired = 0;
    for (const entry of entries ?? []) {
      try {
        if (this.inspectCompletedF06Custody(entry)?.tournamentId !== tournamentId) continue;
      } catch {
        continue; /* unreadable evidence retains custody */
      }
      entries!.delete(entry);
      retired++;
    }
    if (entries?.size === 0) this.completedF06TournamentCustody.delete(tournamentId);
    if (window) {
      retired += window.sealed.length + (window.omitted?.count ?? 0);
      this.completedF06DiagnosticWindows.delete(tournamentId);
    }
    return retired;
  }

  inspectCompletedF06DiagnosticWindow(value: unknown, tournamentId: string) {
    return inspectCompletedF06DiagnosticWindow(value, tournamentId);
  }

  inspectCompletedF06OmittedHistory(value: unknown, tournamentId: string) {
    return inspectCompletedF06OmittedHistory(value, tournamentId);
  }

  /** Read the module-issued immutable terminal seal, never JSON supplied by a caller. */
  inspectCompletedF06Custody(entry: unknown) {
    return inspectCompletedF06Custody(entry);
  }

  /** Exact bounded object capture; no getStatus, authority callbacks or external reads. */
  getTournamentLifecycleDiagnostic(
    tournamentId: string,
    selection: TournamentDiagnosticSelection = {},
    expected: { managerInstanceId?: string; leaseGeneration?: string } = {}
  ) {
    const boundedSelection = { tableIds: diagnosticTableIds(selection) };
    type Snapshot = ReturnType<TournamentManagerBase['getLifecycleDiagnosticSnapshot']>;
    const current = this.tournamentEngines.get(tournamentId);
    const retiring = this.tournamentDiagnosticRetirements?.get(tournamentId);
    let retirementIndexComplete =
      this.tournamentDiagnosticRetirements instanceof Map &&
      (this.tournamentDiagnosticIndexFailures ?? 0) === 0;
    const scheduler = tournamentEliminationScheduler.diagnosticSnapshot(
      tournamentId,
      boundedSelection
    );
    const byInstance = new Map<string, { roles: string[]; snapshot: Snapshot }>();
    let unavailableOwners = 0;
    let currentSnapshot: Snapshot | null = null;
    const add = (snapshot: Snapshot | null, role: string): void => {
      if (!snapshot) {
        unavailableOwners++;
        return;
      }
      const prior = byInstance.get(snapshot.instanceId);
      if (prior) {
        if (!prior.roles.includes(role)) prior.roles.push(role);
      } else byInstance.set(snapshot.instanceId, { roles: [role], snapshot });
    };
    const read = (manager: TournamentManager): Snapshot | null => {
      try {
        return manager.getLifecycleDiagnosticSnapshot(boundedSelection);
      } catch {
        return null;
      }
    };
    if (current) {
      currentSnapshot = read(current);
      add(currentSnapshot, 'current');
    }
    let retirementEntriesScanned = 0;
    if (retiring) {
      const iterator = retiring.values();
      for (let i = 0; i < 32; i++) {
        const next = iterator.next();
        if (next.done) break;
        retirementEntriesScanned++;
        add(next.value === current ? currentSnapshot : read(next.value), 'retiring');
      }
    }
    const custodyIndexAvailable =
      this.drainedF06TournamentCustody instanceof Map &&
      this.completedF06TournamentCustody instanceof Map &&
      this.completedF06DiagnosticWindows instanceof Map;
    const activeCustody = this.drainedF06TournamentCustody?.get(tournamentId);
    const archivedCustody = this.completedF06TournamentCustody?.get(tournamentId);
    const windowValue = this.completedF06DiagnosticWindows?.get(tournamentId);
    const window = windowValue
      ? this.inspectCompletedF06DiagnosticWindow(windowValue, tournamentId)
      : null;
    const windowAvailable = !windowValue || !!window;
    const archivedEntryCount =
      (archivedCustody?.size ?? 0) + (window?.unsealed.length ?? 0) + (window?.sealed.length ?? 0);
    function* archivedEntries(): IterableIterator<CompletedF06Custody> {
      yield* archivedCustody ?? [];
      yield* window?.unsealed ?? [];
      yield* window?.sealed ?? [];
    }
    const omittedHistoryCount = windowAvailable ? (window?.omitted?.count ?? 0) : null;
    const custodyOriginals: unknown[] = [];
    let archivedCustodyScanned = 0;
    const addCustody = (packet: DrainedF06Custody, role: string): void => {
      add(read(packet.manager), role);
      const selected = boundedSelection.tableIds
        ? packet.engines.filter(([id]) => boundedSelection.tableIds?.includes(id))
        : packet.engines.slice(0, 8);
      const originals = selected.map(([tableId, engine]) => {
        let snapshot: ReturnType<ServerTableEngine['getLifecycleDiagnosticSnapshot']> | null = null;
        try {
          snapshot = engine.getLifecycleDiagnosticSnapshot();
        } catch {
          /* unavailable */
        }
        return Object.freeze({
          tableId,
          availability: snapshot ? 'observed' : 'unavailable',
          engine: snapshot,
        });
      });
      custodyOriginals.push(
        Object.freeze({
          role,
          originGeneration: packet.originGeneration,
          originalsCount: packet.engines.length,
          originalsReturned: selected.length,
          originalsOmitted: packet.engines.length - selected.length,
          originalsUnavailable: originals.filter((entry) => entry.availability === 'unavailable')
            .length,
          originals: Object.freeze(originals),
        })
      );
    };
    if (activeCustody) addCustody(activeCustody, 'drained-custody');
    if (archivedEntryCount > 0) {
      const iterator = archivedEntries();
      for (let i = 0; i < COMPLETED_F06_DIAGNOSTIC_LIMIT; i++) {
        const next = iterator.next();
        if (next.done) break;
        const entry = next.value;
        archivedCustodyScanned++;
        if (entry.status !== 'sealed') {
          addCustody(entry.original, 'completed-custody');
          continue;
        }
        const seal = this.inspectCompletedF06Custody(entry);
        if (!seal) {
          unavailableOwners++;
          retirementIndexComplete = false;
          continue;
        }
        add(seal.managerDiagnostic as Snapshot, 'completed-custody-historical');
        const selected = boundedSelection.tableIds
          ? seal.originals.filter((original) =>
              boundedSelection.tableIds?.includes(original.tableId)
            )
          : seal.originals.slice(0, 8);
        custodyOriginals.push(
          Object.freeze({
            role: 'completed-custody-historical',
            historical: true,
            capturedAtMs: seal.capturedAtMs,
            originGeneration: seal.originGeneration,
            originalsCount: seal.originals.length,
            originalsReturned: selected.length,
            originalsOmitted: seal.originals.length - selected.length,
            originalsUnavailable: 0,
            originals: Object.freeze(
              selected.map((original) =>
                Object.freeze({
                  tableId: original.tableId,
                  availability: 'observed',
                  engine: original.diagnostic,
                })
              )
            ),
          })
        );
      }
    }
    retirementIndexComplete &&=
      custodyIndexAvailable && windowAvailable && archivedEntryCount <= archivedCustodyScanned;
    for (const entry of scheduler.entries) {
      if (entry.owner) add(entry.owner, 'scheduler');
      else if (entry.managerInstanceId) unavailableOwners++;
    }
    const owners = [...byInstance.values()].slice(0, 4).map((entry) =>
      Object.freeze({
        roles: Object.freeze(entry.roles),
        snapshot: entry.snapshot,
      })
    );
    const expectedIdentityMatch =
      !expected.managerInstanceId && !expected.leaseGeneration
        ? ('not_requested' as const)
        : !currentSnapshot
          ? ('unavailable' as const)
          : (!expected.managerInstanceId ||
                currentSnapshot.instanceId === expected.managerInstanceId) &&
              (!expected.leaseGeneration ||
                currentSnapshot.leaseGeneration === expected.leaseGeneration)
            ? ('match' as const)
            : ('mismatch' as const);
    return Object.freeze({
      schema: 'tournament-lifecycle-diagnostic/v1' as const,
      diagnosticOnly: true as const,
      tournamentId,
      observedAtMs: Date.now(),
      observedMonotonicMs: performance.now(),
      pid: process.pid,
      gameServerInitializedAtMs: this.processStartedAt,
      hostIdentityCoverage: 'host_must_bind_container_start_image_release' as const,
      currentManagerPresent: !!current,
      expectedIdentityMatch,
      releaseBarrierPresent: this.tournamentManagerLeaseReleaseOperations.has(tournamentId),
      pendingLeaseGeneration: this.tournamentManagerPendingLeaseReleases.get(tournamentId) ?? null,
      retirementIndexCoverage: retirementIndexComplete
        ? ('complete' as const)
        : ('unavailable' as const),
      retirementOperationsCount: retirementIndexComplete ? (retiring?.size ?? 0) : null,
      custody: Object.freeze({
        coverage: custodyIndexAvailable && windowAvailable ? 'available' : 'unavailable',
        active: !!activeCustody,
        archivedCount: custodyIndexAvailable && windowAvailable ? archivedEntryCount : null,
        archivedHistoryOmittedCount: omittedHistoryCount,
        archivedHistoryTruncated: omittedHistoryCount === null ? null : omittedHistoryCount > 0,
        archivedScanned: archivedCustodyScanned,
        archivedTruncated:
          omittedHistoryCount === null
            ? null
            : omittedHistoryCount > 0 || archivedEntryCount > archivedCustodyScanned,
        packets: Object.freeze(custodyOriginals),
        missingMeans: 'unknown',
      }),
      retirementEntriesScanned,
      retirementScanTruncated: retirementIndexComplete
        ? (retiring?.size ?? 0) > retirementEntriesScanned
        : null,
      ownersObservedCountLowerBound: byInstance.size,
      ownersOmitted: byInstance.size - owners.length,
      unavailableOwners,
      diagnosticIndexFailures: this.tournamentDiagnosticIndexFailures ?? 0,
      releaseDiagnosticFailures: this.tournamentReleaseDiagnosticFailures ?? 0,
      owners: Object.freeze(owners),
      scheduler: Object.freeze({
        ...scheduler,
        entries: Object.freeze(
          scheduler.entries.map(({ owner: _owner, ...entry }) => Object.freeze(entry))
        ),
      }),
      missingMeans: 'unknown' as const,
    });
  }

  /**
   * A manager asks for this when one of its stopped tables holds a hand only a
   * different lease generation may resolve (tournament/unprovedHandSuccessor.ts).
   * The exact manager is stopped and its lease released through the same
   * identity-CAS owner a lost lease uses; the running-event discovery then
   * admits a manager under a fresh generation. A stop already in flight, or
   * one the quarantine is retrying, is left to its owner.
   */
  handTournamentToSuccessorGeneration(tournamentId: string, manager: unknown): void {
    const exact = this.tournamentEngines.get(tournamentId);
    if (!exact || exact !== manager) return;
    if (this.tournamentManagerRetirementOperations.has(exact)) return;
    if (this.tournamentManagerQuarantine?.heldBy(tournamentId) === exact) return;
    this.launchServerLifecycleJob(
      this.stopTournamentManagerIfOwned(
        tournamentId,
        exact,
        'GameServer.unproved_hand_successor_stop_failed'
      ),
      'GameServer.unproved_hand_successor_handoff_failed',
      { tournamentId }
    );
  }

  /**
   * Stop one exact manager generation and release its slot only after every
   * table engine has completed teardown. A replacement installed while the
   * await is in flight wins the CAS and is never deleted by this continuation.
   */
  private async stopTournamentManagerIfOwned(
    tournamentId: string,
    manager: TournamentManager,
    errorContext: string,
    releaseLease = true
  ): Promise<boolean> {
    const existing = this.tournamentManagerRetirementOperations.get(manager);
    if (existing) return existing;

    const leaseGeneration = releaseLease ? manager.getTournamentLeaseGeneration() : null;
    let observeLeaseRelease: ReturnType<
      TournamentManager['captureLeaseReleaseDiagnosticObserver']
    > = null;
    if (leaseGeneration) {
      try {
        observeLeaseRelease = manager.captureLeaseReleaseDiagnosticObserver(
          tournamentId,
          leaseGeneration
        );
      } catch {
        // Observation cannot prevent the original manager's physical stop.
        this.tournamentReleaseDiagnosticFailures =
          (this.tournamentReleaseDiagnosticFailures ?? 0) + 1;
      }
    }
    let resolveReleaseBarrier: (confirmed: boolean) => void = () => undefined;
    const releaseBarrier = leaseGeneration
      ? new Promise<boolean>((resolve) => {
          resolveReleaseBarrier = resolve;
        })
      : null;
    if (releaseBarrier) {
      /* Publish the barrier before stop() reaches its first await. The manager
         may disappear from the local map during teardown, but no successor is
         allowed to claim a distinct generation until exact release finishes. */
      this.tournamentManagerLeaseReleaseOperations.set(tournamentId, releaseBarrier);
    }

    // Index only an already-owned stop, after the existing release setup succeeds.
    let diagnosticRetirements: Set<TournamentManager> | null = null;
    try {
      this.tournamentDiagnosticRetirements ??= new Map();
      diagnosticRetirements =
        this.tournamentDiagnosticRetirements.get(tournamentId) ?? new Set<TournamentManager>();
      this.tournamentDiagnosticRetirements.set(tournamentId, diagnosticRetirements);
      diagnosticRetirements.add(manager);
    } catch {
      this.tournamentDiagnosticIndexFailures = (this.tournamentDiagnosticIndexFailures ?? 0) + 1;
    }
    const operation = (async (): Promise<boolean> => {
      let releaseConfirmed = leaseGeneration === null;
      try {
        let stopped = await stopOwnedTournamentManager(
          this.tournamentEngines,
          tournamentId,
          manager,
          (error) => reportError(error, errorContext)
        );
        let transferFailure: { error: unknown } | null = null;
        if (!stopped && releaseLease && this.tournamentEngines.get(tournamentId) === manager) {
          try {
            stopped = await this.transferDrainedF06Custody(tournamentId, manager);
          } catch (error) {
            transferFailure = { error };
          }
        }
        if (
          !stopped &&
          this.quarantinedStopIsDueForSelfRepair(tournamentId, manager, errorContext, releaseLease)
        ) {
          stopped = await this.selfRepairQuarantinedTournamentManager(tournamentId, manager);
        }
        if (!stopped && transferFailure) throw transferFailure.error;
        if (stopped && leaseGeneration) {
          this.tournamentManagerPendingLeaseReleases.set(tournamentId, leaseGeneration);
          const release = await releaseTournaments([{ tournamentId, leaseGeneration }]);
          try {
            const releaseDiagnostic = observeLeaseRelease?.(release);
            if (releaseDiagnostic) {
              // The host-owned Docker log supplies container/process custody.
              // This bounded record is an observation, never release authority.
              console.info('[tournament-manager-release]', JSON.stringify(releaseDiagnostic));
            }
          } catch {
            // Process the original lease result even when observation/logging
            // fails. The pending generation and barrier still follow that result.
            this.tournamentReleaseDiagnosticFailures =
              (this.tournamentReleaseDiagnosticFailures ?? 0) + 1;
          }
          if (release.status !== 'confirmed') {
            throw new Error(
              `Tournament lease release was not confirmed for ${tournamentId}/${leaseGeneration}: ` +
                `${release.reason} after ${release.attempts} attempt(s): ${release.detail}`
            );
          }
          releaseConfirmed = true;
          if (this.tournamentManagerPendingLeaseReleases.get(tournamentId) === leaseGeneration) {
            this.tournamentManagerPendingLeaseReleases.delete(tournamentId);
          }
        }
        return stopped;
      } finally {
        /* THE QUARANTINE IS RECORDED WHERE IT HAPPENS (2026-09-21). In the
           finally, not beside `return stopped`, because the two ways a stop
           leaves the slot occupied are a false return AND a throw - and on
           2026-09-21 it was the throw (`f06_drained_custody_unproven` out of
           transferDrainedF06Custody) that stranded six tournaments. The map
           is the authority: if this manager is still in it, the slot was not
           released, whatever route we took to get here. */
        try {
          const quarantine = (this.tournamentManagerQuarantine ??=
            new QuarantinedTournamentManagers());
          const custodyRefusal = this.tournamentCustodyRefusals?.get(manager);
          if (this.tournamentEngines.get(tournamentId) === manager) {
            const refusalKey = custodyRefusal ? f06CustodyRefusalKey(custodyRefusal) : undefined;
            /* The quarantine's own retry charged this attempt before it ran
               (settleQuarantinedTournamentManagers). Charging it again here
               counted every retry twice on /health and skipped the 20s step
               of the backoff, so only what the attempt learned is kept. */
            const alreadyCharged =
              errorContext === QUARANTINED_MANAGER_STOP_RETRY &&
              quarantine.amend(tournamentId, manager, refusalKey);
            if (!alreadyCharged) {
              quarantine.record(tournamentId, errorContext, Date.now(), manager, refusalKey);
            }
          } else {
            quarantine.forget(tournamentId);
          }
        } catch {
          // Same rule the diagnostic index above follows: a bookkeeping failure
          // must never replace the physical stop result a caller is awaiting.
          this.tournamentQuarantineBookkeepingFailures =
            (this.tournamentQuarantineBookkeepingFailures ?? 0) + 1;
        }
        if (
          releaseBarrier &&
          this.tournamentManagerLeaseReleaseOperations.get(tournamentId) === releaseBarrier
        ) {
          this.tournamentManagerLeaseReleaseOperations.delete(tournamentId);
        }
        if (releaseBarrier) resolveReleaseBarrier(releaseConfirmed);
        this.tournamentManagerRetirementOperations.delete(manager);
        try {
          diagnosticRetirements?.delete(manager);
          if (
            diagnosticRetirements?.size === 0 &&
            this.tournamentDiagnosticRetirements.get(tournamentId) === diagnosticRetirements
          ) {
            this.tournamentDiagnosticRetirements.delete(tournamentId);
          }
        } catch {
          this.tournamentDiagnosticIndexFailures =
            (this.tournamentDiagnosticIndexFailures ?? 0) + 1;
        }
      }
    })();
    this.tournamentManagerRetirementOperations.set(manager, operation);
    return operation;
  }

  /**
   * SELF-REPAIR OF A STOP THAT KEEPS FAILING (2026-11-05).
   *
   * Only the quarantine's own retry asks, only for the exact manager it holds,
   * and only once that quarantine has been charged
   * QUARANTINE_SELF_REPAIR_ATTEMPT attempts (the first failure plus three
   * re-offered stops, ~70 s). Every later retry - at most one a minute - may
   * ask again, so a refused self-repair is bounded by the quarantine's backoff.
   */
  private quarantinedStopIsDueForSelfRepair(
    tournamentId: string,
    manager: TournamentManager,
    errorContext: string,
    releaseLease: boolean
  ): boolean {
    if (!releaseLease || errorContext !== QUARANTINED_MANAGER_STOP_RETRY) return false;
    if (this.tournamentEngines.get(tournamentId) !== manager) return false;
    const quarantine = this.tournamentManagerQuarantine;
    if (!quarantine || quarantine.heldBy(tournamentId) !== manager) return false;
    if (quarantine.attemptsOf(tournamentId, manager) < QUARANTINE_SELF_REPAIR_ATTEMPT) return false;
    // Custody this process holds in memory is not on disk; a rebuild from
    // durable state would not see it.
    if (manager.isF06RecoveryOwner?.() || manager.retainsTournamentAbortBoundary()) return false;
    if (this.drainedF06TournamentCustody?.has(tournamentId)) return false;
    if (this.durableMixedF06Custody?.has(tournamentId)) return false;
    return true;
  }

  /**
   * Abandon one quarantined manager's in-memory table engines through the
   * same fenced, identity-exact eviction a stranded stop uses
   * (TournamentManagerOwnership.evictManagerAfterRepeatedStopFailure). True
   * only when the slot was freed; the caller then releases this manager's
   * EXACT lease generation and the RUNNING lane re-adopts the event under a
   * new generation through the resume path a fresh boot uses. Never touches
   * another tournament. A refusal leaves the quarantine exactly as it was and
   * is reported under its own context so it can be alerted on.
   */
  private async selfRepairQuarantinedTournamentManager(
    tournamentId: string,
    manager: TournamentManager
  ): Promise<boolean> {
    const attempts = this.tournamentManagerQuarantine?.attemptsOf(tournamentId, manager) ?? 0;
    const notes: unknown[] = [];
    let evicted = false;
    try {
      evicted = await evictManagerAfterRepeatedStopFailure(
        this.tournamentEngines,
        tournamentId,
        manager,
        (note) => notes.push(note)
      );
    } catch (error) {
      notes.push(error);
    }
    const context = evicted
      ? 'GameServer.quarantined_tournament_manager_self_repaired'
      : 'GameServer.quarantined_tournament_manager_self_repair_refused';
    for (const note of notes) reportError(note, context, { tournamentId, attempts });
    if (!evicted) return false;
    this.tournamentCustodyRefusals?.delete(manager);
    return this.tournamentEngines.get(tournamentId) !== manager;
  }

  /**
   * A refused custody transfer names its reason, once per distinct reason per
   * manager. The record is what the quarantine carries onto /health; the log
   * line is deliberately not repeated on every retry of the same refusal,
   * because the retry pass runs every five seconds and a line per attempt is
   * how thousands of identical lines bury the one that changed.
   */
  private noteF06CustodyRefusal(
    tournamentId: string,
    manager: TournamentManager,
    refusal: F06CustodyRefusal
  ): false {
    try {
      (this.tournamentCustodyRefusals ??= new WeakMap()).set(manager, refusal);
      const reported = (this.tournamentCustodyRefusalsReported ??= new WeakMap());
      const key = f06CustodyRefusalKey(refusal);
      if (reported.get(manager) !== key) {
        reported.set(manager, key);
        console.warn(
          '[tournament-custody-refused]',
          JSON.stringify({
            tournamentId,
            path: refusal.path,
            refused: refusal.refused,
            detail: refusal.detail ?? null,
            priorAttempts:
              this.tournamentManagerQuarantine
                ?.snapshot(Date.now())
                .find((row) => row.tournamentId === tournamentId)?.attempts ?? 0,
          })
        );
      }
    } catch {
      // Naming the refusal must never change the refusal.
      this.tournamentQuarantineBookkeepingFailures =
        (this.tournamentQuarantineBookkeepingFailures ?? 0) + 1;
    }
    return false;
  }

  /** All identities are checked before the first deletion; no await splits CAS. */
  private async transferDrainedF06Custody(
    tournamentId: string,
    manager: TournamentManager
  ): Promise<boolean> {
    this.drainedF06TournamentCustody ??= new Map();
    const transferRefusal = (refused: string): F06CustodyRefusal =>
      Object.freeze({ path: 'transfer', refused });
    if (this.drainedF06TournamentCustody.has(tournamentId))
      return this.noteF06CustodyRefusal(
        tournamentId,
        manager,
        transferRefusal('custody_already_held')
      );
    let packet = await manager.captureDrainedF06Custody();
    if (!packet) {
      const successor =
        this.tournamentManagerAdmissionLeaseGenerations.get(tournamentId) ?? randomUUID();
      // Retain this exact successor before a durable prepare can have an unknown reply.
      this.tournamentManagerAdmissionLeaseGenerations.set(tournamentId, successor);
      packet = await manager.captureMixedF06Custody(successor);
    }
    const completePhysicalMap = () => {
      if (!packet?.mixed) return true;
      const global = this.tournamentEnginesOnFleet(tournamentId);
      return (
        global.length === packet.engines.length &&
        global.every(([id, engine]) =>
          packet!.engines.some(([key, original]) => key === id && original === engine)
        )
      );
    };
    // Every identity check it always made, in the same order, each naming
    // itself; the gate is derived from the name so the two cannot disagree.
    if (!packet)
      return this.noteF06CustodyRefusal(
        tournamentId,
        manager,
        // A capture that returned null without naming why is itself a finding.
        manager.lastF06CustodyRefusal?.() ?? transferRefusal('capture_refusal_unnamed')
      );
    const refusal = ((): F06CustodyRefusal | null => {
      if (packet.manager !== manager) return transferRefusal('packet_manager_mismatch');
      if (packet.tournamentId !== tournamentId)
        return transferRefusal('packet_tournament_mismatch');
      if (this.tournamentEngines.get(tournamentId) !== manager)
        return transferRefusal('manager_not_registered');
      if (this.drainedF06TournamentCustody.has(tournamentId))
        return transferRefusal('custody_already_held');
      if (!packet.current()) return transferRefusal('packet_not_current');
      if (!completePhysicalMap()) return transferRefusal('physical_map_incomplete');
      if (packet.engines.some(([id, engine]) => this.tableEngines.get(id) !== engine))
        return transferRefusal('original_not_registered');
      if (
        packet.engines.some(
          ([id]) => !packet.mixed && !this.tournamentRetirementCustody.admissionAllowed(id)
        )
      )
        return transferRefusal('retirement_admission_refused');
      return null;
    })();
    if (refusal) return this.noteF06CustodyRefusal(tournamentId, manager, refusal);
    // Stage every original's exact bank acknowledgment before mutating any map.
    // The validated immutable receipt is already durable; a lost reply never
    // reaches this edge. The original capture remains available for successor CAS.
    const bankReceipts = packet.mixed
      ? packet.engines.map(([id, engine]) => {
          const proof = (
            packet!.mixed!.local.engines as Array<{
              table_id: string;
              bank_custody: { stopped_capture?: unknown };
            }>
          ).find((value) => value.table_id === id)?.bank_custody.stopped_capture;
          return engine.prepareStoppedTimeBankReceipt(
            packet!.mixed!.transferId,
            id,
            tournamentId,
            packet!.originGeneration,
            proof
          );
        })
      : [];
    if (bankReceipts.some((acknowledge) => acknowledge === null))
      return this.noteF06CustodyRefusal(
        tournamentId,
        manager,
        transferRefusal('bank_receipt_not_prepared')
      );
    this.tournamentCustodyRefusals?.delete(manager);
    // Publish custody before removing any activation slot. Original local maps
    // remain intact; this is a handoff, never successful business teardown.
    this.drainedF06TournamentCustody.set(tournamentId, packet);
    if (packet.mixed) {
      this.durableMixedF06Custody ??= new Map();
      this.durableMixedF06Custody.set(tournamentId, packet.mixed);
    }
    for (const acknowledge of bankReceipts) acknowledge!();
    for (const [id] of packet.engines) {
      this.tableEngines.delete(id);
      this.tournamentOwnedTables.delete(id);
    }
    this.tournamentEngines.delete(tournamentId);
    for (const [id] of packet.engines) {
      try {
        tableStateHub.dropTable(id);
      } catch (error) {
        reportError(error, 'GameServer.drained_custody_projection_failed', {
          tournamentId,
          tableId: id,
        });
      }
    }
    return true;
  }

  /**
   * EVERY ENGINE OF ONE TOURNAMENT, READ FROM THE PROCESS ROOT (2026-09-26).
   *
   * Each tournament ServerTableEngine has every method bound to ITS OWN
   * tournament's data authority (bindTournamentDataAuthorityMethods), and
   * entering one authority while another manager's is active throws
   * "Tournament data authority cannot be rebound inside another manager
   * context". A scan of the whole fleet calls `getEngineLeaseAuthority()` on
   * every engine, so from inside manager A it throws on the first engine that
   * belongs to tournament B.
   *
   * That is exactly where `hasCompleteMixedF06PhysicalMap` ran: inside a
   * TournamentManager's bound `staleness` check on the lease-lost retirement
   * path. At 04:45:56Z on 2026-09-26 a lease loss on engine f1d956c3 sent every
   * mixed-custody retirement into this throw, none of them could retire, and
   * the fleet collapsed from ~550 hands/min to ~0 with 338 managers
   * quarantined until the process was restarted.
   *
   * Reading which engines belong to a tournament is fleet-level bookkeeping,
   * not one manager's data access, so it runs at the process root - the same
   * boundary GameServer already uses for the maintenance thaw and the recovery
   * window contract. Each engine then enters only its own authority, the
   * caller's context is restored on return, and the predicate is unchanged.
   */
  private tournamentEnginesOnFleet(tournamentId: string): [string, ServerTableEngine][] {
    return bindToProcessRoot(() =>
      [...this.tableEngines].filter(([, engine]) => {
        const authority = engine.getEngineLeaseAuthority();
        return authority?.scope === 'tournament' && authority.tournamentId === tournamentId;
      })
    )();
  }

  /**
   * THE MIXED RECOVERY'S OWN FLEET CHECK READS AT THE PROCESS ROOT (2026-09-27).
   *
   * The mixed-custody admission's `current()` asked every table engine in the
   * process for its lease authority, inline. That closure is re-checked by
   * `reservation.assertCurrent` from inside `manager.recoverMixedF06Custody`,
   * i.e. inside that manager's bound data authority, so the first engine of
   * ANY other tournament threw "Tournament data authority cannot be rebound
   * inside another manager context" - the class `tournamentEnginesOnFleet`
   * closed for the physical-map check on 2026-09-26, left open here. On engine
   * e6b9dc5d every one of the 70 stranded mixed events voided by
   * 20260927145449 was retained on `GameServer.mixed_original_recovery_retained`
   * with that throw and none resumed. Same predicate, read at the root.
   */
  noTournamentEngineOnFleet(tournamentId: string): boolean {
    return this.tournamentEnginesOnFleet(tournamentId).length === 0;
  }

  /**
   * THE ORIGINAL MANAGER'S OWN CHECK IS READ AT THE PROCESS ROOT (2026-09-28).
   *
   * #5478 moved the fleet scan in the mixed admission's `current()` to the
   * process root and left the other cross-manager read in the same closure:
   * `packet.current()`, the in-process drained packet's staleness check. That
   * closure belongs to the ORIGINAL manager and calls its own methods, which
   * are bound to the original lease generation. The admission's `current()`
   * is re-checked by `reservation.assertCurrent` from inside
   * `manager.recoverMixedF06Custody`, i.e. inside the SUCCESSOR's bound
   * authority - same tournament, another generation - so the first bound call
   * threw "Tournament data authority cannot be rebound inside another manager
   * context" and the admission was retained on
   * `GameServer.mixed_original_recovery_retained`.
   *
   * Measured on engine 763e4cec: tournament 4e2de62d lost generation 9e2be701
   * at 13:49:49Z on 2026-09-28 with its four stopped engines still in this
   * process, the successor 658aba20 prepared transfer 2b5b36ff at 13:50:32Z,
   * and every re-admission after that (13:50:39Z, 14:04:58Z, 15:32Z, ...) threw
   * here at its first `assertCurrent()`. The event dealt nothing again.
   *
   * Asking whether the original's drained custody is still exactly what it
   * captured is custody bookkeeping, not the successor's data access, so it is
   * read at the root: the original enters only its own authority, the caller's
   * context is restored on return, and the predicate is unchanged. The durable
   * path (no in-process packet) never reached this read and is unaffected.
   */
  drainedOriginalIsCurrent(packet: DrainedF06Custody | null | undefined): boolean {
    if (!packet) return true;
    return bindToProcessRoot(() => packet.current())();
  }

  hasCompleteMixedF06PhysicalMap(
    tournamentId: string,
    manager: TournamentManager,
    originals: readonly (readonly [string, ServerTableEngine])[]
  ): boolean {
    const packet = this.drainedF06TournamentCustody?.get(tournamentId);
    const global = this.tournamentEnginesOnFleet(tournamentId);
    if (packet?.mixed && packet.manager === manager)
      return global.length === 0 && packet.engines === originals;
    return (
      this.tournamentEngines.get(tournamentId) === manager &&
      global.length === originals.length &&
      global.every(
        ([table, engine]) =>
          this.tournamentOwnedTables.has(table) &&
          originals.some(([id, exact]) => id === table && exact === engine)
      )
    );
  }

  hasMixedF06CustodyOriginal(
    tournamentId: string,
    manager: TournamentManager,
    tableId: string,
    engine: ServerTableEngine
  ): boolean {
    const packet = this.drainedF06TournamentCustody?.get(tournamentId);
    return (
      !!packet?.mixed &&
      packet.manager === manager &&
      !this.tableEngines.has(tableId) &&
      packet.engines.some(([id, original]) => id === tableId && original === engine)
    );
  }

  private terminalMixedF06Admissions = new Map<string, unknown>();

  /**
   * A TRANSFER READ FROM THE DATABASE IS RE-READ AFTER IT IS REFUSED (2026-09-28).
   *
   * `performTournamentManagerAdmission` keeps the transfer it discovered with
   * `fn_f06_find_mixed_manager_custody` in `durableMixedF06Custody` and, while
   * an entry exists, never asks the database again. Nothing removed that entry
   * except this process completing the transfer itself. So when another door
   * closed the transfer (20260928033651 closed 114e9349 and bc3628dd at
   * 03:37:39 UTC), engine 41b91390 kept re-admitting the closed transfer every
   * few minutes, refused `f06_mixed_successor_custody_unproven` each time, and
   * events 160eb0c9 and 5ce1a271 could never be resumed by this process. The
   * find door would have answered `receipt: null`.
   *
   * A discovered transfer is only a copy of an immutable row; the database is
   * the owner of whether it is still open. After a refused admission, once its
   * lease is confirmed released, the copy is dropped so the next attempt asks
   * again. A transfer this process prepared itself (a drained packet is still
   * held) is never dropped here: its original engine objects are the custody.
   */
  private forgetRefusedDiscoveredMixedF06Transfer(
    tournamentId: string,
    packet: unknown,
    transfer: MixedF06Transfer | null
  ): void {
    if (packet || !transfer) return;
    if (this.drainedF06TournamentCustody?.has(tournamentId)) return;
    if (this.tournamentEngines.has(tournamentId)) return;
    if (this.durableMixedF06Custody?.get(tournamentId) === transfer) {
      this.durableMixedF06Custody.delete(tournamentId);
    }
  }

  private mixedF06PreparationBlockers(): readonly string[] {
    const represented = new Set([...this.enginesIncludingMixedF06Custody()].map(([id]) => id));
    const pending = new Set<string>();
    for (const transfer of this.durableMixedF06Custody?.values() ?? []) {
      if (!this.terminalMixedF06Admissions?.has(transfer.transferId)) {
        for (const id of mixedF06PendingOriginals(transfer))
          if (!represented.has(id)) pending.add(id);
      }
      // Terminal hand adoption does not complete a pending source operation.
      // Keep its custody barrier until the durable recovery completion exists.
      for (const operation of (transfer.canonical as { operations: Array<Record<string, unknown>> })
        .operations) {
        const id = operation.source_table_id;
        if (
          typeof id === 'string' &&
          !represented.has(id) &&
          !['acknowledged', 'withdrawn_before_manifest'].includes(String(operation.state))
        )
          pending.add(id);
      }
    }
    return [...pending];
  }

  /** Custody-only originals must never disappear from preparation/drain gates. */
  private *enginesIncludingMixedF06Custody(): IterableIterator<[string, ServerTableEngine]> {
    yield* this.tableEngines;
    for (const packet of this.drainedF06TournamentCustody?.values() ?? []) {
      if (!packet.mixed || this.terminalMixedF06Admissions?.has(packet.mixed.transferId)) continue;
      for (const [id, engine] of packet.engines) {
        if (this.tableEngines.get(id) !== engine) yield [id, engine];
      }
    }
  }

  /**
   * Discovery must keep admitting unrelated events while an exact manager
   * drains its accepted work. Retain its slot and lease until physical stop
   * completes; coalesce repeated board passes into that one tracked drain.
   */
  /**
   * Whether a manager has itself had the never-dealt sweep's 15 minutes to
   * deal. A manager whose admission was never recorded keeps the old reading.
   */
  private neverDealtManagerHadItsWindow(manager: TournamentManager, nowMs: number): boolean {
    const admittedAt = this.tournamentManagerAdmittedAtMs?.get(manager);
    return admittedAt === undefined || nowMs - admittedAt >= 15 * 60 * 1000;
  }

  private retireTournamentManagerInDiscovery(
    tournamentId: string,
    manager: TournamentManager,
    errorContext: string
  ): void {
    if (
      manager.isF06RecoveryOwner?.() ||
      manager.retainsTournamentAbortBoundary() ||
      manager.heldForOperatorClosure?.() ||
      this.tournamentManagerRetirementOperations.has(manager)
    )
      return;
    /* A QUARANTINED STOP IS RETRIED ON ITS OWN SCHEDULE (2026-09-26).
       Once a stop has failed, the quarantine owns when it is tried again:
       10s, doubling, capped at 60s. Four discovery sweeps (completed cleanup,
       seat-first stall, overstayed COMPLETING, never-dealt RUNNING) called
       straight in here every ~5s pass with no regard for that schedule, so a
       stop that could not succeed was re-run on every pass. On engine
       209d1b45 that was 436 quarantined managers x one attempt every ~4.4s
       (964 attempts in 71 minutes each) - about 100 futile fenced requests a
       second, each throwing and logging a stack. It drove the main event loop
       to p50 225ms / p99 601ms, which made lease renewals late, which lost
       more leases, which quarantined more managers: a feedback loop that
       collapsed the fleet within an hour of every restart. The quarantine's
       own due-time retry still comes through here, and a manager the
       quarantine does not hold is untouched. */
    if (
      errorContext !== QUARANTINED_MANAGER_STOP_RETRY &&
      this.tournamentManagerQuarantine?.heldBy(tournamentId) === manager
    )
      return;
    this.launchDiscoveryJob(
      this.stopTournamentManagerIfOwned(tournamentId, manager, errorContext),
      errorContext,
      { tournamentId }
    );
  }

  private async awaitTournamentManagerLeaseRelease(
    tournamentId: string,
    expectedGeneration?: string
  ): Promise<void> {
    for (;;) {
      const release = this.tournamentManagerLeaseReleaseOperations.get(tournamentId);
      if (release) {
        if (
          expectedGeneration &&
          this.tournamentManagerPendingLeaseReleases.get(tournamentId) !== expectedGeneration
        )
          throw new Error('tournament_abort_pending_release_generation_unproven');
        await release;
        continue;
      }
      const leaseGeneration = this.tournamentManagerPendingLeaseReleases.get(tournamentId);
      if (!leaseGeneration) return;
      if (expectedGeneration && leaseGeneration !== expectedGeneration)
        throw new Error('tournament_abort_pending_release_generation_mismatch');
      const outcome = await releaseTournaments([{ tournamentId, leaseGeneration }]);
      if (outcome.status !== 'confirmed') {
        throw new Error(
          `Pending tournament lease release remains unconfirmed for ${tournamentId}/${leaseGeneration}: ` +
            `${outcome.reason} after ${outcome.attempts} attempt(s): ${outcome.detail}`
        );
      }
      if (this.tournamentManagerPendingLeaseReleases.get(tournamentId) === leaseGeneration) {
        this.tournamentManagerPendingLeaseReleases.delete(tournamentId);
      }
      if (this.tournamentManagerAdmissionLeaseGenerations.get(tournamentId) === leaseGeneration) {
        this.tournamentManagerAdmissionLeaseGenerations.delete(tournamentId);
      }
    }
  }

  private clearTournamentManagerAdmissionRetry(tournamentId: string): void {
    const timer = this.tournamentManagerAdmissionRetryTimers.get(tournamentId);
    if (timer) clearTimeout(timer);
    this.tournamentManagerAdmissionRetryTimers.delete(tournamentId);
    this.tournamentManagerAdmissionRetryAttempts.delete(tournamentId);
    this.tournamentManagerAdmissionLeaseGenerations.delete(tournamentId);
  }

  private scheduleTournamentManagerAdmissionRetry(
    tournamentId: string,
    mode: TournamentManagerStartMode,
    description: string,
    generation: number
  ): void {
    if (!this.directAdmissionIsCurrent(generation) || this.tournamentEngines.has(tournamentId)) {
      this.clearTournamentManagerAdmissionRetry(tournamentId);
      return;
    }
    if (this.tournamentManagerAdmissionRetryTimers.has(tournamentId)) return;

    const attempt = (this.tournamentManagerAdmissionRetryAttempts.get(tournamentId) ?? 0) + 1;
    this.tournamentManagerAdmissionRetryAttempts.set(tournamentId, attempt);
    // The streak, not `attempt`: the attempt count is cleared when a retry
    // wins its lease, before the start that may fail again.
    const { delayMs } = this.tournamentManagerRestartBackoff.recordFailure(tournamentId);
    const timer = setTimeout(() => {
      if (this.tournamentManagerAdmissionRetryTimers.get(tournamentId) !== timer) return;
      this.tournamentManagerAdmissionRetryTimers.delete(tournamentId);
      void this.ensureTournamentManagerAdmission(tournamentId, mode, description, generation).catch(
        (error) => {
          reportError(error, 'GameServer.tournament_admission_retry_failed', {
            tournamentId,
            attempt,
          });
          this.scheduleTournamentManagerAdmissionRetry(tournamentId, mode, description, generation);
        }
      );
    }, delayMs);
    timer.unref?.();
    this.tournamentManagerAdmissionRetryTimers.set(tournamentId, timer);
  }

  /**
   * Serialize the distributed claim, publication and initial lifecycle for one
   * tournament. REGISTERING and RUNNING discovery used to use different
   * admission paths; the seat-first path did not claim a lease at all, while a
   * RUNNING claim could resume after shutdown and publish a manager outside the
   * final snapshot. One primitive now owns every construction site.
   */
  private ensureTournamentManagerAdmission(
    tournamentId: string,
    mode: TournamentManagerStartMode,
    description: string,
    generation: number
  ): Promise<void> {
    if (!this.directAdmissionIsCurrent(generation)) {
      return Promise.resolve();
    }
    const existing = this.tournamentManagerAdmissionOperations.get(tournamentId);
    if (existing) return existing;
    const admitted = this.tournamentEngines.get(tournamentId);
    if (admitted && !admitted.isF06RecoveryOwner?.()) {
      this.clearTournamentManagerAdmissionRetry(tournamentId);
      return Promise.resolve();
    }
    /* The one front door every start passes through, so the park holds for
       the main discovery loop and the fully-paid stall watchdog as well as
       the fast lane. Only 'start' is gated: a RUNNING game being resumed was
       never parked by the draw path, and the registry only ever holds ids the
       draw path put there. */
    if (mode === 'start' && spinLaunchParks.isParked(tournamentId)) {
      return Promise.resolve();
    }
    // A top-up still owns this event's entry transaction. Unrelated events
    // may start, but this event is re-read only after its real outcome settles.
    /* AND THE START IS KEPT FOR THAT MOMENT, NOT DROPPED (2026-10-11).
       This returned and forgot the ask, so a full board waited for the next
       poll after the top-up settled. Measured 19:00-19:50 UTC 2026-10-11:
       61 Spins whose last seat was bought while another lane's top-up of the
       same board was in flight, 59 of them late (lag p50 826 ms), every one
       waiting 1.7 s for a fill that could only find the table full. The
       start now runs the instant that top-up settles, through this same
       door, so every gate above is asked again at that moment. */
    const fillInFlight =
      mode === 'start' ? this.tournamentTopUpsInFlight.get(tournamentId) : undefined;
    if (fillInFlight) {
      this.startWhenTopUpSettles(tournamentId, fillInFlight, description, generation);
      return Promise.resolve();
    }

    const operation = this.performTournamentManagerAdmission(
      tournamentId,
      mode,
      description,
      generation
    );
    const tracked = operation.finally(() => {
      if (this.tournamentManagerAdmissionOperations.get(tournamentId) === tracked) {
        this.tournamentManagerAdmissionOperations.delete(tournamentId);
      }
    });
    this.tournamentManagerAdmissionOperations.set(tournamentId, tracked);
    return tracked;
  }

  /** Starts asked for while a top-up owned the event, keyed by that top-up. */
  private startsAwaitingTopUp?: Map<string, Promise<void>>;

  /**
   * Run a refused start the moment the top-up that refused it settles. One
   * waiter per top-up: the fast lane asks every second, and a second ask for
   * the same settle is the same start. The waiter re-enters the front door,
   * so a stopped generation, a freeze, a park or an admitted manager still
   * refuses it there.
   */
  private startWhenTopUpSettles(
    tournamentId: string,
    topUp: Promise<void>,
    description: string,
    generation: number
  ): void {
    const waiting = (this.startsAwaitingTopUp ??= new Map());
    if (waiting.get(tournamentId) === topUp) return;
    waiting.set(tournamentId, topUp);
    void topUp
      .catch(() => undefined)
      .then(() => {
        if (waiting.get(tournamentId) !== topUp) return;
        waiting.delete(tournamentId);
        if (!this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen()) return;
        this.launchDiscoveryJob(
          this.ensureTournamentManagerAdmission(tournamentId, 'start', description, generation),
          'GameServer.seat_first_fast_start_failed',
          { tournamentId }
        );
      })
      .catch((error) =>
        reportError(error, 'GameServer.seat_first_fast_start_failed', { tournamentId })
      );
  }

  private async performTournamentManagerAdmission(
    tournamentId: string,
    mode: TournamentManagerStartMode,
    description: string,
    generation: number
  ): Promise<void> {
    await this.awaitTournamentManagerLeaseRelease(tournamentId);
    if (!this.directAdmissionIsCurrent(generation)) return;
    if (this.refusesHandoffAdmission({ scope: 'tournament', key: tournamentId })) return;
    const admitted = this.tournamentEngines.get(tournamentId);
    if (admitted) {
      const continuation = this.mixedF06AdmissionContinuations?.get(tournamentId);
      if (admitted.isF06RecoveryOwner?.() && continuation?.manager === admitted) {
        await continuation.run();
      }
      return;
    }

    this.durableMixedF06Custody ??= new Map();
    let durableMixed = this.durableMixedF06Custody.get(tournamentId) ?? null;
    if (!durableMixed && !this.drainedF06TournamentCustody?.has(tournamentId)) {
      durableMixed = await findMixedF06Transfer(tournamentId);
      if (durableMixed) this.durableMixedF06Custody.set(tournamentId, durableMixed);
      if (!this.directAdmissionIsCurrent(generation) || this.tournamentEngines.has(tournamentId))
        return;
    }
    const retainedGeneration = this.tournamentManagerAdmissionLeaseGenerations.get(tournamentId);
    if (
      durableMixed &&
      retainedGeneration &&
      retainedGeneration !== durableMixed.successorGeneration
    )
      throw new Error('f06_mixed_successor_generation_changed');
    const requestedLeaseGeneration =
      durableMixed?.successorGeneration ?? retainedGeneration ?? randomUUID();
    this.tournamentManagerAdmissionLeaseGenerations.set(tournamentId, requestedLeaseGeneration);
    const lease = await claimTournamentLease(tournamentId, requestedLeaseGeneration);
    const uncertainLeaseGeneration =
      lease.status === 'acquired_but_proof_expired'
        ? lease.leaseGeneration
        : lease.status === 'retryable_failure' && lease.mayHaveCommitted
          ? lease.requestedGeneration
          : null;
    if (uncertainLeaseGeneration) {
      /* An RPC error/throw is not proof the transaction rolled back. Publish
         the exact requested generation before any lifecycle test or retry, and
         synchronously attempt its CAS release. Shutdown drains this admission
         and retains the pending claim if the release remains uncertain. */
      this.tournamentManagerPendingLeaseReleases.set(tournamentId, uncertainLeaseGeneration);
      try {
        await this.awaitTournamentManagerLeaseRelease(tournamentId);
      } catch (releaseError) {
        reportError(releaseError, 'GameServer.uncertain_tournament_claim_release_unconfirmed', {
          tournamentId,
          leaseGeneration: uncertainLeaseGeneration,
        });
      }
      if (this.directAdmissionIsCurrent(generation)) {
        this.scheduleTournamentManagerAdmissionRetry(tournamentId, mode, description, generation);
      }
      return;
    }
    if (!this.directAdmissionIsCurrent(generation)) {
      // This exact operation acquired the lease after shutdown had fenced the
      // generation. Return it before the admission promise settles so a deploy
      // never leaves a post-snapshot ownership grant behind.
      if (lease.status === 'granted') {
        const staleGeneration = lease.leaseGeneration;
        this.tournamentManagerPendingLeaseReleases.set(tournamentId, staleGeneration);
        try {
          await this.awaitTournamentManagerLeaseRelease(tournamentId);
        } catch (releaseError) {
          reportError(releaseError, 'GameServer.stale_tournament_admission_release_unconfirmed', {
            tournamentId,
            leaseGeneration: staleGeneration,
          });
        }
      }
      return;
    }
    if (lease.status === 'retryable_failure') {
      this.scheduleTournamentManagerAdmissionRetry(tournamentId, mode, description, generation);
      return;
    }
    if (lease.status !== 'granted') {
      this.clearTournamentManagerAdmissionRetry(tournamentId);
      return;
    }
    if (this.tournamentEngines.has(tournamentId)) {
      this.clearTournamentManagerAdmissionRetry(tournamentId);
      return;
    }
    this.clearTournamentManagerAdmissionRetry(tournamentId);

    const packet = this.drainedF06TournamentCustody?.get(tournamentId) ?? null;
    let recoveryRequired = false;
    let dispositionOwner: F06RecoveryDispositionOwner = 'none_required';
    let mixedTerminalProof: unknown = null;
    if (mode === 'resume' || packet || durableMixed) {
      try {
        if (!packet && durableMixed && mixedF06PendingOriginals(durableMixed).length > 0) {
          // The process that held these originals is gone; only this
          // successor can give them a terminal disposition. See
          // disposeDeadOriginMixedF06Originals (2026-10-04).
          const disposed = await disposeDeadOriginMixedF06Originals(
            tournamentId,
            lease.leaseGeneration,
            durableMixed
          );
          if (disposed.absentReleased > 0 || disposed.handsVoided > 0)
            console.warn(
              `[GameServer] tournament ${tournamentId.slice(0, 8)}: dead origin of transfer ` +
                `${durableMixed.transferId.slice(0, 8)} disposed - ${disposed.handsVoided} reserved ` +
                `hand(s) voided as misdeals, ${disposed.absentReleased} never-begun permit(s) released`
            );
        }
        const state =
          !packet && durableMixed
            ? await admitMixedF06Transfer(tournamentId, lease.leaseGeneration, durableMixed)
            : await prepareF06SuccessorAdmission(
                tournamentId,
                lease.leaseGeneration,
                INSTANCE_ID,
                packet,
                () =>
                  this.directAdmissionIsCurrent(generation) &&
                  !this.tournamentEngines.has(tournamentId) &&
                  (this.drainedF06TournamentCustody?.get(tournamentId) ?? null) === packet
              );
        if (
          !this.directAdmissionIsCurrent(generation) ||
          this.tournamentEngines.has(tournamentId) ||
          (this.drainedF06TournamentCustody?.get(tournamentId) ?? null) !== packet ||
          (this.durableMixedF06Custody.get(tournamentId) ?? null) !== durableMixed
        )
          throw new Error('f06_successor_admission_changed');
        recoveryRequired = state.recoveryRequired;
        // Name who decides the reserved hand BEFORE anyone holds the event
        // (see f06RecoveryDispositionOwner). An admission with no owner at
        // all is refused here, inside this catch, so its lease is released.
        dispositionOwner = f06RecoveryDispositionOwner({
          recoveryRequired,
          hasDrainedPacket: !!packet,
          hasMixedTransfer: !!(durableMixed ?? packet?.mixed),
          mode,
        });
        if (dispositionOwner === 'no_owner')
          throw new Error('f06_recovery_disposition_owner_missing');
        if (dispositionOwner === 'abandoned_generation_door') {
          const pending = (state as { pendingTables?: readonly string[] }).pendingTables ?? [];
          console.warn(
            `[GameServer] tournament ${tournamentId.slice(0, 8)} is adopted with a reserved hand on ` +
              `${pending.length} table(s) and no drained or mixed custody - resume() asks the ` +
              `abandoned-generation door before any dealer is built`
          );
        }
        if (durableMixed || packet?.mixed) mixedTerminalProof = state.terminalProof;
        if (packet && !recoveryRequired) {
          // Terminal dispositions are monotonic. Preserve their evidence,
          // detaching original object graphs only when physical release is
          // proven. A later startup failure must not reapply the old roster.
          this.archiveCompletedF06Custody(packet, state.terminalProof);
          this.drainedF06TournamentCustody.delete(tournamentId);
        }
      } catch (error) {
        this.tournamentManagerPendingLeaseReleases.set(tournamentId, lease.leaseGeneration);
        await this.awaitTournamentManagerLeaseRelease(tournamentId);
        this.forgetRefusedDiscoveredMixedF06Transfer(tournamentId, packet, durableMixed);
        throw error;
      }
    }
    console.log(`[GameServer] ${description}`);
    const manager = new TournamentManager(
      tournamentId,
      this,
      lease.leaseGeneration,
      lease.proofDeadlineMonotonicMs
    );
    bindTournamentDataAuthorityMethods(
      { tournamentId, leaseGeneration: lease.leaseGeneration },
      manager
    );
    this.tournamentEngines.set(tournamentId, manager);
    this.tournamentManagerAdmittedAtMs?.set(manager, Date.now());
    try {
      if (dispositionOwner === 'drained_originals' || dispositionOwner === 'mixed_transfer') {
        manager.enterF06RecoveryOwnership();
        const transfer = durableMixed ?? packet?.mixed;
        // A drained in-process packet: its original engine objects hold the
        // live permits and are the only ones that can attest them.
        if (!transfer) return;
        if (!mixedTerminalProof) throw new Error('f06_mixed_terminal_admission_missing');
        const canonical = transfer.canonical as { tables: { id: string }[] };
        if (!Array.isArray(canonical.tables)) throw new Error('f06_mixed_complete_map_missing');
        const current = () =>
          this.directAdmissionIsCurrent(generation) &&
          this.tournamentEngines.get(tournamentId) === manager &&
          manager.isF06RecoveryOwner() &&
          this.durableMixedF06Custody.get(tournamentId) === transfer &&
          (this.drainedF06TournamentCustody?.get(tournamentId) ?? null) === packet &&
          this.drainedOriginalIsCurrent(packet) &&
          this.noTournamentEngineOnFleet(tournamentId);
        const reservation = this.tournamentRetirementCustody.reserveMixed(
          transfer.transferId,
          canonical.tables.map((table) => table.id),
          transfer.local.reservations as {
            table_id: string;
            revision: string;
            binding: string[];
          }[],
          !!packet,
          this.tableEngines,
          new Map(),
          current
        );
        // This is terminal receipt adoption. Preserve exact SQL outcomes;
        // a physical-release seal may detach quiescent original graphs while
        // any unproven owner remains in exact, unsealed object custody.
        this.terminalMixedF06Admissions ??= new Map();
        this.terminalMixedF06Admissions.set(transfer.transferId, mixedTerminalProof);
        this.mixedF06AdmissionContinuations ??= new Map();
        const continueAdmission = async (): Promise<void> => {
          let completion: Readonly<Record<string, unknown>>;
          try {
            completion = await manager.recoverMixedF06Custody(transfer, reservation.assertCurrent);
            reservation.assertCurrent();
          } catch (error) {
            reportError(error, 'GameServer.mixed_original_recovery_retained', {
              tournamentId,
              transferId: transfer.transferId,
            });
            return; // Unknown originals retain this admitted process and every reservation.
          }
          reservation.complete();
          if (packet) {
            this.archiveCompletedF06Custody(packet, completion);
            this.drainedF06TournamentCustody.delete(tournamentId);
          }
          this.durableMixedF06Custody.delete(tournamentId);
          this.terminalMixedF06Admissions.delete(transfer.transferId);
          manager.finishMixedF06RecoveryAdmission(completion);
          this.mixedF06AdmissionContinuations.delete(tournamentId);
          try {
            this.tournamentManagersReadyForCapacityWake?.delete(manager);
            await manager.resume();
            await this.finishTournamentManagerAdmission(tournamentId, manager, generation);
          } catch (error) {
            await this.stopTournamentManagerIfOwned(
              tournamentId,
              manager,
              'GameServer.mixed_completed_admission_cleanup_failed'
            );
            throw error;
          }
        };
        this.mixedF06AdmissionContinuations.set(tournamentId, {
          manager,
          run: continueAdmission,
        });
        await continueAdmission();
        return;
      }
      this.tournamentManagersReadyForCapacityWake?.delete(manager);
      let closureHold =
        mode === 'resume' ? this.operatorClosureHolds?.get(tournamentId) : undefined;
      if (closureHold === undefined && mode === 'resume') {
        // A fresh process has an empty Map. The durable record of the last
        // handoff, if its operation is still open, arms it exactly as the
        // in-memory path does. The same guards as that path still apply.
        const durable = await this.readDurableOperatorClosureHold(tournamentId);
        if (
          durable !== null &&
          this.directAdmissionIsCurrent(generation) &&
          this.tournamentEngines.get(tournamentId) === manager &&
          !manager.isF06RecoveryOwner?.() &&
          manager.hasCurrentTournamentLeaseAuthority()
        ) {
          (this.operatorClosureHolds ??= new Map()).set(tournamentId, durable);
          closureHold = durable;
        }
      }
      if (closureHold !== undefined) {
        // No dealer, door, timer or sweep: the closure certifies every table
        // absent from durable state and cancels the unfinished hand itself.
        manager.holdForOperatorClosure(closureHold);
        console.warn(
          `[GameServer] tournament ${tournamentId.slice(0, 8)} is adopted as a closure hold for ` +
            `operator operation ${closureHold.slice(0, 8)} - no dealer is built`
        );
        return;
      }
      if (mode === 'resume') await manager.resume();
      else if (mode === 'stage_resume') await manager.resumeStage();
      else await manager.start();

      if (!this.directAdmissionIsCurrent(generation)) {
        await this.stopTournamentManagerIfOwned(
          tournamentId,
          manager,
          'GameServer.stale_tournament_admission_cleanup_failed'
        );
        return;
      }
      await this.finishTournamentManagerAdmission(
        tournamentId,
        manager,
        generation,
        mode === 'start'
      );
    } catch (error) {
      await this.stopTournamentManagerIfOwned(
        tournamentId,
        manager,
        'GameServer.tournament_admission_cleanup_failed'
      );
      this.scheduleTournamentManagerAdmissionRetry(tournamentId, mode, description, generation);
      throw error;
    }
  }

  /** Only a still-owned, still-running generation may execute post-start work. */
  private async finishTournamentManagerAdmission(
    tournamentId: string,
    manager: TournamentManager,
    generation: number,
    freshStart = false
  ): Promise<void> {
    if (
      !this.directAdmissionIsCurrent(generation) ||
      !this.ownsTournamentManager(tournamentId, manager) ||
      !manager.isRunning()
    ) {
      await this.stopTournamentManagerIfOwned(
        tournamentId,
        manager,
        'GameServer.tournament_standdown_stop_failed'
      );
      return;
    }
    await this.holdIfBreakIsRunning(manager, freshStart);
    if (
      !this.directAdmissionIsCurrent(generation) ||
      !this.ownsTournamentManager(tournamentId, manager) ||
      !manager.isRunning()
    ) {
      await this.stopTournamentManagerIfOwned(
        tournamentId,
        manager,
        'GameServer.tournament_post_break_standdown_stop_failed'
      );
      return;
    }
    // Admitted and running: the streak's stability clock starts here, not at
    // the lease grant that cleared the attempt count.
    this.tournamentManagerRestartBackoff.recordReady(tournamentId);
    // running=true precedes start/resume I/O. This exact-owner edge follows
    // both that lifecycle and the post-start synchronized-break hold. An
    // earlier wake remains durable and is redelivered by the drain below;
    // never await the enclosing admission operation from inside that drain.
    (this.tournamentManagersReadyForCapacityWake ??= new WeakSet()).add(manager);
    await this.drainTournamentManagerWakes(tournamentId);
  }
  /**
   * Dan 2026-08-23: last time the MTT pre-start horse ramp ran per tournament.
   *
   * discoverTournaments runs every 5 seconds. The ramp costs several queries
   * per tournament, and with ~30 events on the board that is a needless six
   * queries a second forever to conclude that a quadratic curve has barely
   * moved. Once every 45s is far finer-grained than the curve, and the lobby
   * is polling on its own clock anyway.
   */
  private lastMttRampAt: Map<string, number> = new Map();
  /** Actual funding continuations, retained across discovery passes until settled. */
  private readonly tournamentTopUpsInFlight = new Map<string, Promise<void>>();

  private launchDiscoveryTopUp(
    tournamentId: string,
    generation: number,
    work: () => Promise<void>,
    context: string,
    kind: 'registration' | 'late-ticket' = 'registration'
  ): boolean {
    const canStart = () =>
      this.directAdmissionIsCurrent(generation) &&
      !isMaintenanceFrozen() &&
      // Late tickets enter an already RUNNING event; its manager remains live.
      (kind === 'late-ticket' || !this.tournamentEngines.has(tournamentId)) &&
      !this.tournamentManagerAdmissionOperations.has(tournamentId) &&
      !this.tournamentManagerAdmissionRetryTimers.has(tournamentId);
    if (
      !canStart() ||
      this.tournamentTopUpsInFlight.has(tournamentId) ||
      this.tournamentTopUpsInFlight.size >= PAST_START_TOP_UP_CONCURRENCY
    ) {
      return false;
    }

    // Reserve before yielding. If stop wins the microtask boundary, no new
    // funding starts and its callback does not spend the event's turn.
    const operation = Promise.resolve().then(async () => {
      if (!canStart()) return;
      await work();
    });
    const tracked = operation.finally(() => {
      if (this.tournamentTopUpsInFlight.get(tournamentId) === tracked) {
        this.tournamentTopUpsInFlight.delete(tournamentId);
      }
    });
    this.tournamentTopUpsInFlight.set(tournamentId, tracked);
    this.launchDiscoveryJob(tracked, context, { tournamentId });
    return true;
  }
  /**
   * AN EMPTY EVENT'S CANCELLATION DOES NOT QUEUE BEHIND HORSE TOP-UPS
   * (2026-10-26). The cancel of an event nobody entered used to ride
   * launchDiscoveryTopUp, so it competed for PAST_START_TOP_UP_CONCURRENCY
   * slots with every horse top-up on the platform - and after an engine
   * restart every past-start board asks at once (their backoff clocks are
   * gone too). "Daily 25 Chip Freezeout" 501008e1 was due to cancel at 19:30
   * UTC on 2026-10-25, the engine restarted at 19:30, and the cancel landed
   * at 19:52 while TournamentNeverStarted paged. A cancel is one RPC that
   * seats nobody and moves no chip; it has its own single-flight lane,
   * bounded by the number of empty events, which is small by construction.
   *
   * ONE AT A TIME ACROSS THE PROCESS (2026-11-07). The database admits one
   * cancellation at a time through its exclusive terminal-settlement lane, so
   * launching every empty event at once only produced refusals (~30 at
   * 20:05:12 UTC). A second event waits for the next pass; see
   * tournament/emptyPastStartEvent.ts (EMPTY_PAST_START_LANE_BUSY_RETRY_MS).
   */
  private readonly emptyEventCancelsInFlight = new Map<string, Promise<void>>();

  /**
   * Whether each empty past-start event's host pool holds a horse, read at most
   * every EMPTY_EVENT_POOL_READ_TTL_MS (2026-11-20). Only for events whose
   * cancel waits on nothing but the empty top-up, a small set by construction.
   * An unreadable pool is not cached, so it is asked again next pass.
   */
  private readonly emptyEventHostPoolHorse = new Map<string, { hasHorse: boolean; at: number }>();

  private async readEmptyEventHostPoolHorse(
    tournamentId: string,
    now: number
  ): Promise<boolean | undefined> {
    const cached = this.emptyEventHostPoolHorse.get(tournamentId);
    if (cached && now - cached.at < EMPTY_EVENT_POOL_READ_TTL_MS) return cached.hasHorse;
    try {
      const hasHorse = await this.tournamentRecurring.hostPoolHasHorse(tournamentId);
      if (hasHorse === null) return undefined;
      if (this.emptyEventHostPoolHorse.size > 1000) this.emptyEventHostPoolHorse.clear();
      this.emptyEventHostPoolHorse.set(tournamentId, { hasHorse, at: now });
      return hasHorse;
    } catch (error) {
      reportError(error, 'GameServer.empty_event_host_pool_unreadable', { tournamentId });
      return undefined;
    }
  }

  private launchEmptyEventCancel(
    tournamentId: string,
    generation: number,
    work: (canContinue: () => boolean) => Promise<void>
  ): boolean {
    const canStart = () =>
      this.directAdmissionIsCurrent(generation) &&
      !isMaintenanceFrozen() &&
      !this.tournamentEngines.has(tournamentId) &&
      !this.tournamentManagerAdmissionOperations.has(tournamentId) &&
      !this.tournamentManagerAdmissionRetryTimers.has(tournamentId);
    if (
      !canStart() ||
      this.tournamentTopUpsInFlight.has(tournamentId) ||
      this.emptyEventCancelsInFlight.size > 0
    ) {
      return false;
    }
    const operation = Promise.resolve().then(async () => {
      if (!canStart()) return;
      await work(canStart);
    });
    const tracked = operation.finally(() => {
      if (this.emptyEventCancelsInFlight.get(tournamentId) === tracked) {
        this.emptyEventCancelsInFlight.delete(tournamentId);
      }
    });
    this.emptyEventCancelsInFlight.set(tournamentId, tracked);
    this.launchDiscoveryJob(tracked, 'GameServer.empty_past_start_event_cancel_failed', {
      tournamentId,
    });
    return true;
  }

  /**
   * When each REGISTERING event was last topped up past its start, and how many
   * top-ups in a row came back empty (2026-09-11). The branch never had a
   * throttle of its own - the pass was the throttle - and the pass is now
   * seconds long. Pruned with lastMttRampAt.
   *
   * THE EMPTY COUNT IS ALSO DURABLE (2026-10-26). This map dies with the
   * process; public.tournament_past_start_top_ups (written when a top-up
   * settles, read beside the roster read) does not, so the empty-event cancel
   * does not have to wait for a fresh empty top-up after a restart. See
   * readDurableEmptyTopUps / recordPastStartTopUpOutcome.
   */
  private pastStartTopUpClock: Map<string, PastStartTopUpClock> = new Map();

  /**
   * Rule C of services/humanDemandHorseSupply.ts (2026-12-07, switched off by
   * default): what this process has said and asked about a guaranteed MTT it
   * found with entrants and no person at its start. `gaveUp` means the event is
   * started as it is today. Nothing here is needed after a restart: the
   * decision is read from the board each pass and the cancellation authority
   * answers a repeated ask with its stored receipt. Pruned with lastMttRampAt.
   */
  private guaranteedMttWaits?: Map<string, GuaranteedMttWait>;

  /**
   * Value 2 of rule C (held through late registration), for an event at or
   * past its advertised start: when its hold closes and whether a person is
   * entered. The close is read once per process from the event's own entry
   * terms (guaranteedMttHoldCloseMs; the recorded hold's close
   * replaces it once the board has one). The roster is read fresh at most
   * every GUARANTEED_MTT_HOLD_DEMAND_READ_MS; between reads the last answer,
   * which was "nobody", stands. A read that could not tell keeps the event
   * held for that pass (nothing is ever cancelled on it: the cancel does its
   * own fresh read) and after GUARANTEED_MTT_HOLD_UNKNOWN_READS in a row the
   * event is started as it is today.
   */
  private async readGuaranteedMttHoldState(
    tournamentId: string,
    startTimeMs: number,
    waits: Map<string, GuaranteedMttWait>
  ): Promise<{ holdCloseMs: number | null; humanEntered: boolean | null }> {
    if (waits.get(tournamentId)?.holdCloseMs === undefined) {
      let closeMs: number | null = null;
      try {
        const { data, error } = await supabase
          .from('tournaments')
          .select(
            'id, late_reg_levels, rebuy_levels, late_reg_mins, blind_structure, is_multi_day, total_days, synchronized_breaks, add_on_available, addon_break_minutes'
          )
          .eq('id', tournamentId)
          .maybeSingle();
        if (!error && data) closeMs = guaranteedMttHoldCloseMs(data, startTimeMs);
      } catch (err) {
        reportError(err, 'GameServer.guaranteed_mtt_hold_terms_unreadable', { tournamentId });
      }
      waits.set(tournamentId, { ...waits.get(tournamentId), holdCloseMs: closeMs });
    }
    const holdCloseMs = waits.get(tournamentId)?.holdCloseMs ?? null;
    if (holdCloseMs === null) return { holdCloseMs, humanEntered: null };
    const readAt = waits.get(tournamentId)?.demandReadAt;
    if (readAt !== undefined && Date.now() - readAt < GUARANTEED_MTT_HOLD_DEMAND_READ_MS)
      return { holdCloseMs, humanEntered: false };
    const demand = await readTournamentDemandNow(tournamentId);
    const wait = { ...waits.get(tournamentId), demandReadAt: Date.now() };
    if (demand === null) {
      const unknownReads = (wait.unknownReads ?? 0) + 1;
      waits.set(tournamentId, { ...wait, unknownReads });
      return {
        holdCloseMs,
        humanEntered: unknownReads >= GUARANTEED_MTT_HOLD_UNKNOWN_READS ? null : false,
      };
    }
    waits.set(tournamentId, { ...wait, unknownReads: 0 });
    return {
      holdCloseMs,
      humanEntered: demand.humanEntered || demand.satelliteEntry || demand.ticketPending,
    };
  }
  /**
   * REGISTERING rows whose prize pool is already finalized, reported once each
   * (2026-09-11). Such a row has left registration whatever its status says;
   * the ramp and the past-start top-up withhold from it. Pruned with
   * lastMttRampAt so it only ever holds rows still on the board.
   */
  private registeringButFinalizedReported: Set<string> = new Set();
  /**
   * When each REGISTERING-but-finalized row was last offered to the launch
   * completion RPC, and the last reason it refused (2026-09-11).
   *
   * A row that has already dealt is started by the gate below with the field
   * it has; the DATABASE is the authority on whether it really dealt
   * (fn_prove_played_launch_recovery), so the engine proposes and the proof
   * decides. Without a clock the proposal would be re-made every pass for a
   * row the proof refuses, so it is offered at most once every five minutes
   * and each distinct refusal is reported once. Pruned with lastMttRampAt.
   */
  private finalizedFinishAttempt: Map<string, number> = new Map();
  /** Starts held for the coming :53, keyed by id, valued by the hold's :53 instant (logged once). */
  private launchHeldForBreak: Map<string, number> = new Map();
  /**
   * When each seat-first game was FIRST seen holding every seat it sells.
   *
   * The clock for the fully-paid-but-never-started watchdog (2026-08-24 audit
   * P2-7). Held in memory on purpose: a restart re-arms it, so a fresh process
   * spends one stall window observing the board before it force-starts
   * anything on it.
   */
  private seatFirstFullSince: Map<string, number> = new Map();
  /** One seat-first finish sweep per minute - see the call site for why. */
  private lastSeatFirstFinishSweepAt = 0;
  /** One reopen sweep per minute for tables closed under a live tournament. */
  private lastClosedTableReopenSweepAt = 0;
  private lastDarkTournamentSweepAt = 0;
  /** When each dark tournament's manager was last retired for a rebuild. */
  private readonly darkTournamentRebuiltAtMs = new Map<string, number>();
  /**
   * The stall each tournament's last rebuild was curing, shared by every
   * rebuild path, so a rebuild that recreated the same stall is answered by
   * an incident instead of another identical rebuild (2026-11-05,
   * tournament/repeatedRecoveryLedger.ts).
   */
  private repeatedTournamentRecoveries?: RepeatedRecoveryLedger;
  private repeatedTournamentRecoveryAlertedAt?: Map<string, number>;

  /** The stall a tournament's tables say they are in right now (see stallSignature). */
  private tournamentStallSignature(manager: TournamentManager): string {
    const stalls: Array<{ tableId: string; stalledAt: string }> = [];
    for (const tableId of manager.getTableIds?.() ?? []) {
      const engine = this.tableEngines.get(tableId);
      let stalledAt = 'no_engine';
      if (engine) {
        try {
          stalledAt = engine.describeStallForRecovery?.() ?? 'unknown';
        } catch {
          // A diagnostic read must never block or alter a recovery decision.
          stalledAt = 'unknown';
        }
      }
      stalls.push({ tableId, stalledAt });
    }
    return stallSignature(stalls);
  }

  /**
   * Ask whether rebuilding this tournament may cure its stall. False means a
   * previous rebuild already returned to the very same stall and its backoff
   * (2, 4, then 8 minutes, repeatedRecoveryLedger.ts) has not run out: the
   * caller does not rebuild on this pass, and this raises one critical
   * incident per window naming both rebuilds. Once the backoff runs out the
   * answer is true again, so a stall no rebuild has cured is retried at a
   * falling rate and never left standing still (2026-11-06). The event, its
   * tables and every chip stay exactly as they are while it is held.
   */
  private mayRebuildTournamentForStall(
    tournamentId: string,
    signature: string,
    by: string,
    nowMs: number,
    lastProgressAtMs = 0
  ): boolean {
    const ledger = (this.repeatedTournamentRecoveries ??= new RepeatedRecoveryLedger());
    ledger.prune(nowMs);
    const alerted = (this.repeatedTournamentRecoveryAlertedAt ??= new Map());
    // The page cadence map is bounded like the ledger: an entry older than
    // the window can no longer suppress anything.
    for (const [id, at] of alerted)
      if (nowMs - at >= REPEATED_RECOVERY_WINDOW_MS) alerted.delete(id);
    const decision = ledger.decide(tournamentId, signature, by, nowMs, lastProgressAtMs);
    if (decision.kind === 'rebuild') {
      if (decision.repeatedRebuilds)
        reportError(
          new Error(
            `Tournament ${tournamentId} is still in the same stall (${signature}) after its ` +
              `backoff; ${by} rebuilds it again (repeat rebuild ${decision.repeatedRebuilds})`
          ),
          'GameServer.tournament_repeated_recovery_retried',
          { tournamentId, signature, repeatedRebuilds: decision.repeatedRebuilds }
        );
      return true;
    }
    const message =
      `Tournament ${tournamentId} was rebuilt by ${decision.previousBy} at ` +
      `${new Date(decision.previousAtMs).toISOString()} and is back in exactly the same stall ` +
      `(${signature}); ${by} holds the next rebuild until ` +
      `${new Date(decision.retryAtMs).toISOString()} instead of rebuilding into the same wait`;
    const last = alerted.get(tournamentId);
    // Named once per window, like the page: a refusal repeated on every sweep
    // is the same fact, and a line per pass is how the one that changed is buried.
    if (last === undefined || nowMs - last >= REPEATED_RECOVERY_WINDOW_MS) {
      alerted.set(tournamentId, nowMs);
      reportError(new Error(message), 'GameServer.tournament_repeated_recovery_refused', {
        tournamentId,
        signature,
        previousBy: decision.previousBy,
        repeats: decision.repeats,
        retryAtMs: decision.retryAtMs,
      });
      void raiseFinancialAlert(
        'critical',
        'GameServer.tournament_repeated_recovery_refused',
        message,
        { tournament_id: tournamentId, signature, previous_by: decision.previousBy },
        `tournament-repeated-recovery:${tournamentId}`,
        tournamentId
      ).catch((alertError) =>
        reportError(alertError, 'GameServer.tournament_repeated_recovery_alert_failed', {
          tournamentId,
        })
      );
    }
    return false;
  }
  /**
   * When this sweep first read each event as dark, kept while it stays a
   * candidate (2026-10-15). A manager the resume lane re-admits inside the
   * dark window used to reset the "admitted recently" skip on every
   * re-admission, so an event re-admitted more often than the window was never
   * rebuilt or paged again (Freeroll a38b88a9: 35 hours dark, silent after its
   * first six). The skip now yields once the event has been dark for the whole
   * window as this sweep has seen it, however often it was re-admitted.
   */
  private readonly darkTournamentFirstSeenAtMs = new Map<string, number>();
  /** When each long-failing resume / repeat-dark event was last paged. */
  private readonly failingResumePagedAtMs = new Map<string, number>();
  /** Orphans whose claim attempts ran out and have been alerted (once per streak). */
  private readonly orphanClaimExhaustedAlerted = new Set<string>();
  private readonly darkAfterRebuildPagedAtMs = new Map<string, number>();
  static readonly DARK_TOURNAMENT_LIVE_MINUTES = 15;
  static readonly DARK_TOURNAMENT_REBUILD_EVERY_MS = 30 * 60 * 1000;
  static readonly FAILING_RESUME_PAGE_AFTER_MS = 10 * 60 * 1000;
  static readonly FAILING_RESUME_PAGE_EVERY_MS = 30 * 60 * 1000;
  /** Last fn_tournament_money_conservation pass (2026-08-27 phase 3). */
  private lastConservationAt = 0;
  /** Last fn_detect_results_without_a_hand pass (2026-09-01 phase 7). */
  private lastNoHandResultCheckAt = 0;
  /** Last fn_spin_expire_unfilled pass (2026-08-31 phase 2 review). */
  private lastSpinExpireAt = 0;
  /** Last fn_daily_window_close_seat_first_lobbies pass (owner, 2026-11-03). */
  private lastLobbyCloseAt = 0;
  private running: boolean = false;
  /** One boot and one teardown per orchestrator instance; neither may outrun the other. */
  private startOperation: Promise<void> | null = null;
  private teardownPromise: Promise<void> | null = null;
  private leaderBootComplete = false;
  /**
   * Process-level writers started by index.ts are outside this orchestrator's
   * service graph, but they share the same distributed leadership. Their stop
   * fence is invoked synchronously with ours and its completion is part of the
   * same fail-closed ownership proof before any lease can be released.
   */
  private externalShutdownOwnershipBarrier: (() => Promise<void>) | null = null;
  private startTime: number = Date.now();

  // Server-side services (replaces browser-based DealerPage services)
  private horseFleet = new HorseFleetManager({
    /* Where a horse sits reads the button of the hand being dealt (HorseSeatChoice). */
    buttonSeatOf: (tableId) => this.getTableEngine(tableId)?.getCurrentButtonSeat() ?? null,
    wakeCashTable: (tableId) => this.getTableEngine(tableId)?.wakeWaitingForPlayers(),
  });
  /** Operation Table Stakes, Slice 6: the tables of a must-move game open,
   *  feed, break and sleep on their own. Leader-only, like the fleet. */
  private clusterController = new ClusterController({
    eligibleHorseCount: (tableId) => this.horseFleet.eligibleHorseCount(tableId),
    eligibleCounts: () => this.horseFleet.eligibleCounts(),
    ensureEngine: (tableId) => this.ensureCashTableEngine(tableId),
    hasEngine: (tableId) => this.tableEngines.has(tableId),
    seatedCount: async (tableId) => {
      const { count, error } = await supabase
        .from('table_seats')
        .select('id', { count: 'exact', head: true })
        .eq('table_id', tableId)
        .is('left_at', null);
      if (error) throw error;
      return count ?? 0;
    },
  });
  /**
   * Lightning 2.0 (2026-09-25): the shadow-mode matcher workers. Leader-only,
   * started and stopped beside the ClusterController, and DARK: it starts a
   * worker only for a Cluster that is `cluster_mode = 'lightning'`, has
   * Lightning enabled, and whose `fn_lightning_config` says worker_mode is not
   * 'off' - none today. A worker in 'form' mode refuses to run until a
   * dealing host exists. See src/lightning/LightningSupervisor.ts.
   */
  /**
   * Lightning Phase 6 (2026-09-27): the hands this process deals across
   * anchor tables, by room (pool_session_id), and the hosting that builds a
   * LightningHandHost for each hand a 'form' worker forms. Settlement fences
   * on the host table's lease, which is only ever this process's own engine
   * lease (lightningLeaseFor). Dark: no Cluster is Lightning-enabled and
   * worker_mode defaults to 'off'.
   */
  // Lightning Phase 9: presence TRANSITIONS are reported to the database
  // (fn_lightning_presence_report), batched per Cluster, never per pass. The
  // reporter is held here so shutdown can flush and stop it, and so the boot
  // reconciliation pass can feed it (Phase 9 remediation).
  private readonly lightningPresenceReporter = new LightningPresenceReporter();
  readonly lightningRooms = new LightningRegistry({
    presenceReport: this.lightningPresenceReporter,
    // A closed room is no absence while an anchor engine still sees the player.
    anchorPresence: () => this.lightningAnchorPresenceReports(),
  });
  /** The one post-boot presence reconciliation pass (Phase 9 remediation). */
  private lightningPresenceReconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private lightningHosting = new LightningHosting({
    registry: this.lightningRooms,
    backend: createSupabaseLightningHandBackend(),
    hub: tableStateHub,
    observers: new LightningObserverProjection(tableStateHub, (clusterId) =>
      [...this.tableEngines]
        .filter(
          ([, engine]) => engine.isRunning() && engine.lightningObserverCluster() === clusterId
        )
        .map(([tableId]) => tableId)
    ),
    leaseFor: (hostTableId) => this.lightningLeaseFor(hostTableId),
    // Lightning Phase 10: auto-rebuy is asked for between hands only, at the
    // settled boundary; the database validates and moves every chip.
    autoRebuy: new LightningAutoRebuyExecutor(),
  });
  /**
   * ENGINE-ONLY CHANGE FEED (2026-12-05). cash_cluster_events reaches this
   * process as a private Realtime broadcast (migration 20261205191347, topic
   * engine:change-feed) instead of through Realtime's WAL poller, skipping
   * retention deletes (~3,000/min) and redundant per-seat/tick sub-events.
   * postgres_changes is a fallback behind the runtime setting
   * lightning.operatorEventsDatabaseFallback (compiled off, 2026-12-07).
   */
  private engineChangeFeed = new EngineChangeFeed({
    client: supabase as unknown as FeedRealtimeClient,
    onError: (error, site) => reportError(error, `GameServer.${site}`),
  });
  private lightningOperatorEvents = new LightningOperatorEvents(
    undefined,
    undefined,
    (receipt) => {
      void this.getTableEngine(receipt.table_id)
        ?.reflectLightningTopUp(receipt)
        .catch((error) => reportError(error, 'LightningTopUp.reflect'));
      tableStateHub.emitEvent(receipt.pool_session_id, {
        type: 'lightning_top_up_completed',
        ...receipt,
      });
    },
    this.engineChangeFeed,
    undefined,
    () => operatorEventsDatabaseFallbackFrom(engineRuntimeSettings().current())
  );
  private lightningSupervisor = new LightningSupervisor({
    presenceSource: () => this.lightningPresenceReports(),
    hosting: this.lightningHosting,
    // Ended pool sessions: their rooms' sockets are closed (every 5 s).
    sweepRooms: () => this.lightningRooms.sweepEndedRooms(),
    // Lightning Phase 13: a drained, reverting or paused Cluster's rooms are
    // told so (lightning_cluster_status), once per change and on RESYNC.
    clusterStatus: (clusterId, status) => this.lightningRooms.setClusterStatus(clusterId, status),
  });
  /* Lightning Phase 12 (surge protection): a room's first socket is a player
     arriving in the pool, so their Cluster's worker forms within the admission
     window instead of up to a pass interval later. */
  private readonly lightningArrivalWired = this.lightningRooms.setArrivalListener((clusterId) =>
    this.lightningSupervisor.admit(clusterId)
  );
  private tournamentRecurring = new TournamentRecurringService();
  // Data-driven recurring schedules (tournament_schedules) - runs alongside the
  // hardcoded recurring blocks, acting only on rows written into the database.
  private scheduledTournaments = new ScheduledTournamentService();
  /**
   * TOURNAMENT OBSERVABILITY (2026-08-31). Until this existed, /metrics carried
   * 895 poker_* series and not one mentioned a tournament, so no tournament
   * alert rule could be written — which is why every tournament defect in the
   * 2026-08-30/31 audit was found by a human running SQL by hand.
   */
  private tournamentMetrics = new TournamentMetrics();
  private spinMetrics = new SpinMetrics();
  private horseFleetMetrics = new HorseFleetMetrics();
  private replicationMetrics = new ReplicationMetrics();
  /**
   * LISTEN hand_projection_outbox (2026-09-10). Wakes the projection worker
   * from the insert trigger's NOTIFY instead of Realtime WAL decoding. Disabled
   * (warns once) when ENGINE_PG_LISTEN_URL is unset; the worker's poll and the
   * local commit wakes still run. See services/supabase/handOutboxListener.ts.
   */
  private handOutboxListener = new HandOutboxListener();
  /**
   * Outbox depth and oldest-row age, one cheap query a minute, so the
   * projection backlog is on /metrics (2026-09-10: it was 100k rows deep and
   * nothing said so). See services/supabase/handOutboxMetrics.ts.
   */
  private handOutboxMetrics = new HandOutboxMetrics();
  private lifecycle = new HorseLifecycleManager();

  /**
   * Liveness the engine cannot fake — see services/DealRateVerifier.ts.
   *
   * Every other freeze detector in this process is this process judging
   * itself. This one asks the DATABASE whether the tables it claims should be
   * dealing are actually producing hands.
   */
  /**
   * The maintenance-break suppression lives INSIDE the verifier now (see
   * DealRateVerifier.check), not here. The first attempt fed it an empty
   * table list during the break, and an empty list IS the below-floor
   * condition - it primed the critical ClubArenaFleetFloorLost to fire on
   * the third minute of every break. The verifier skips the whole check and
   * resets its counters instead, which is the truthful statement: during a
   * freeze there is nothing to verify, not a fleet of zero.
   */
  private dealRateVerifier = new DealRateVerifier(
    () => [
      ...new Set([
        ...this.tableLivenessSnapshot()
          .filter((t) => t.dealable >= 2 && !t.paused)
          .map((t) => t.tableId),
        ...this.lightningSupervisor.expectedDealingTableIds(),
      ]),
    ],
    // The horse fleet's own pulse, so a seeding loop that stops while the
    // process lives is a page rather than a silence (Dan 2026-09-11).
    () => this.horseFleet.heartbeatAgeSeconds()
  );
  // BUG 008 FIX: settler reads rake_records (durable per-hand log) every 30 min and
  // upserts per-player rakeback_periods rows. Without this the in-memory accumulator
  // inside RakebackEngine never flushes (zero callers of settleRakeback before fix).
  private rakebackSettler = new RakebackSettlerService();

  // Synchronized break timer — last hand announced at :55, break runs 5 min after it lands
  private breakTimer: NodeJS.Timeout | null = null;
  /** A cutover hour's last-hand call, deferred from :55 to the maintenance last hand. */
  private cutoverHourBreakTimer: NodeJS.Timeout | null = null;
  /**
   * The maintenance break that hides the engine restart (Dan 2026-09-01).
   *
   * Distinct from the synchronized tournament break above and deliberately
   * layered on top of it. That one stops TOURNAMENTS at :55 and suspends their
   * blind clocks. This one stops EVERY table, cash included, at the same :55 -
   * announcing the last hand two minutes earlier - and persists the break so
   * the engine that replaces this one honours the rest of it.
   *
   * Both run hourly, which is what lets a restart land in any hour it is
   * needed (Dan 2026-09-01) instead of waiting for one of five daily windows
   * while merged fixes sit unshipped. See maintenance/MaintenanceBreak.ts.
   */
  /**
   * Engine-vs-database clock skew, ms, measured by startClockSkewMonitor.
   * Positive = the engine's clock is ahead of Postgres. Three clocks now
   * cooperate on the maintenance freeze (engine writes break_ends_at,
   * fn_platform_frozen compares it to the DB's NOW(), the browser counts
   * down), and drift between them must be VISIBLE before it is a bug: at
   * ~15s of skew, players get PLATFORM_FROZEN refusals after play has
   * visibly resumed, or money moves in the final seconds of the overlay.
   * null until the first successful measurement.
   */
  private lastDbSkewMs: number | null = null;

  public replayMaintenancePresentation(tableId: string): void {
    this.maintenanceBreak.replay(tableId);
  }

  private async resumePendingOperatorCashCloses(generation: number): Promise<void> {
    const { data, error } = await supabase
      .from('ca_operator_table_closes')
      .select('table_id')
      .eq('status', 'pending');
    if (error || !Array.isArray(data)) throw new Error('operator_cash_close_targets_unknown');
    for (const row of data) {
      if (!this.dealerAdmissionIsCurrent(generation)) return;
      if (!(await this.ensureCashTableEngine(row.table_id)))
        reportError(
          new Error('operator_cash_close_dealer_unconfirmed'),
          'GameServer.operator_cash_close_startup_refused',
          { tableId: row.table_id }
        );
    }
  }

  async applyOperatorFloorCommand(command: OperatorCommand) {
    // Persisted state was committed first; each original dealer reads its own
    // hold and closes only after its settlement barrier. No second dealer.
    const settled = await Promise.allSettled(
      [...this.tableEngines.values()].map((engine) => engine.refreshOperatorFloor())
    );
    if (command.action === 'close_cash') {
      const { data, error } = await supabase
        .from('ca_operator_table_closes')
        .select('table_id')
        .eq('operation_id', command.id)
        .eq('status', 'pending');
      if (error || !Array.isArray(data)) throw new Error('operator_close_targets_unknown');
      let unconfirmed = false;
      for (const row of data) {
        try {
          if (!(await this.ensureCashTableEngine(row.table_id))) unconfirmed = true;
        } catch (admissionError) {
          unconfirmed = true;
          reportError(admissionError, 'GameServer.operator_cash_close_admission_unknown', {
            tableId: row.table_id,
          });
        }
      }
      if (unconfirmed) throw new Error('operator_cash_close_dealer_unconfirmed');
    }
    return {
      observed: settled.filter((result) => result.status === 'fulfilled').length,
      unknown: settled.filter((result) => result.status === 'rejected').length,
      source: 'original_table_dealers',
    };
  }

  async endOperatorMaintenance(command: OperatorCommand) {
    const announcement = Date.parse(command.announced_at ?? '');
    if (!Number.isFinite(announcement) || Date.now() < announcement + 420_000)
      throw new Error('maintenance_original_deadline_not_reached');
    const state = this.maintenanceBreak.snapshot();
    if (state.active && state.breakEndsAt !== announcement + 420_000)
      throw new Error('maintenance_owner_identity_changed');
    if (state.active) await this.maintenanceBreak.end();
    return this.maintenanceBreak.snapshot();
  }

  requestMaintenanceRecoveryWindow(announcedAt: number, cause: 'urgent' | 'engine-degraded') {
    return this.maintenanceBreak.requestRecoveryWindow(announcedAt, cause);
  }

  private weeklyPayoutChannel: ReturnType<typeof supabase.channel> | null = null;
  private weeklyPayoutHeldToken: string | null = null;
  private weeklyPayoutRead: Promise<void> | null = null;
  private weeklyPayoutReadPending = false;
  private weeklyPayoutGeneration = 0;
  /**
   * Weekly-payout boundary subscriptions, keyed by the engine that owns them.
   *
   * This must never be a strong registry. Until 2026-10-29 it was a `Map`,
   * so every engine generation ever adopted (each tournament table, each
   * replacement after lease loss, each cash wake or zombie rebuild) stayed
   * reachable from GameServer for the life of the process together with its
   * hand controller, telemetry rings and, through its owner callbacks, its
   * whole TournamentManager. Nothing removed an entry before shutdown, and the
   * main isolate exhausted its V8 heap twice in one day on the first image to
   * carry it. A WeakMap keeps the subscription for exactly as long as the
   * engine is alive somewhere else; `releaseWeeklyPayout` drops it the moment
   * an engine leaves the process registry.
   */
  private readonly weeklyPayoutTableListeners = new WeakMap<ServerTableEngine, () => void>();
  private readonly weeklyPayoutStore = createWeeklyPayoutPauseStore(INSTANCE_ID, () => {
    const claims: WeeklyPayoutLeaseClaim[] = [];
    for (const [tableId, engine] of this.enginesIncludingMixedF06Custody()) {
      if (!engine.isRunning()) continue;
      const authority = engine.getEngineLeaseAuthority();
      if (!authority?.verified || !authority.generation)
        throw new Error('weekly_payout_table_lease_unread');
      if (authority.scope === 'cash')
        claims.push({
          table_id: tableId,
          scope: 'cash',
          lease_generation: authority.generation,
          tournament_id: null,
        });
    }
    for (const [tournamentId, manager] of this.tournamentEngines) {
      const generation = manager.getTournamentLeaseGeneration();
      if (!generation) throw new Error('weekly_payout_tournament_lease_unread');
      claims.push({
        table_id: null,
        scope: 'tournament',
        lease_generation: generation,
        tournament_id: tournamentId,
      });
    }
    return claims.sort((a, b) =>
      (a.scope + String(a.table_id ?? a.tournament_id)).localeCompare(
        b.scope + String(b.table_id ?? b.tournament_id)
      )
    );
  });
  private readonly weeklyPayoutPause: WeeklyPayoutPause = new WeeklyPayoutPause({
    engines: () => [...this.enginesIncludingMixedF06Custody()].map(([, engine]) => engine),
    drainReady: () => this.maintenanceBreak.financialDrainReady(),
    now: () => this.weeklyPayoutStore.clock.now(),
    onError: (error) => reportError(error, 'GameServer.weekly_payout_edge_admission_unknown'),
    admit: (expected) => this.weeklyPayoutStore.admit(expected),
    read: (expected) => this.weeklyPayoutStore.read(expected),
    onChanged: (boundary) => {
      if (boundary) {
        this.weeklyPayoutHeldToken = boundary.ownershipToken;
        setWeeklyPayoutFrozen(
          boundary.ownershipToken,
          boundary.phase === 'released' ? null : boundary.phase
        );
      } else if (this.weeklyPayoutHeldToken) {
        setWeeklyPayoutFrozen(this.weeklyPayoutHeldToken, null);
        this.weeklyPayoutHeldToken = null;
      }
    },
  });

  private adoptWeeklyPayout(engine: ServerTableEngine): void {
    // A retained lifecycle harness may attach tables before this owner exists.
    // No financial phase can be admitted without the initialized controller.
    if (!this.weeklyPayoutPause) return;
    if (!this.weeklyPayoutTableListeners.has(engine)) {
      this.weeklyPayoutTableListeners.set(
        engine,
        engine.onWeeklyPayoutBoundary(() => {
          void this.weeklyPayoutPause
            .handBoundary()
            .catch((error) => reportError(error, 'GameServer.weekly_payout_admission_unknown'));
        })
      );
    }
    this.weeklyPayoutPause.adopt(engine);
  }

  /**
   * An engine that has left the process registry owns no further hand
   * boundaries. Drop its weekly-payout subscription so neither the listener
   * set on the engine nor this registry keeps the retired generation alive.
   * Idempotent: an engine that was never adopted, or was already released, is
   * a no-op. A quarantined engine still in `tableEngines` is not released.
   */
  private releaseWeeklyPayout(engine: ServerTableEngine): void {
    // A retained lifecycle harness may release tables before this owner exists.
    if (!this.weeklyPayoutTableListeners) return;
    const unsubscribe = this.weeklyPayoutTableListeners.get(engine);
    if (!unsubscribe) return;
    this.weeklyPayoutTableListeners.delete(engine);
    unsubscribe();
  }

  private refreshWeeklyPayout(): Promise<void> {
    this.weeklyPayoutReadPending = true;
    if (this.weeklyPayoutRead) return this.weeklyPayoutRead;
    const generation = this.weeklyPayoutGeneration;
    const operation = bindToProcessRoot(async () => {
      do {
        this.weeklyPayoutReadPending = false;
        const existing = this.weeklyPayoutPause.snapshot();
        const boundary = await this.weeklyPayoutStore.readCurrent(existing ?? undefined);
        if (!this.running || generation !== this.weeklyPayoutGeneration) return;
        if (boundary) this.weeklyPayoutPause.accept(boundary);
        for (const [, engine] of this.enginesIncludingMixedF06Custody())
          this.adoptWeeklyPayout(engine);
        await this.weeklyPayoutPause.handBoundary();
      } while (
        this.weeklyPayoutReadPending &&
        this.running &&
        generation === this.weeklyPayoutGeneration
      );
    })();
    this.weeklyPayoutRead = operation.finally(() => {
      this.weeklyPayoutRead = null;
    });
    return this.weeklyPayoutRead;
  }

  private async startWeeklyPayout(): Promise<void> {
    if (this.weeklyPayoutChannel) return;
    const generation = this.weeklyPayoutGeneration;
    const wake = bindToProcessRoot(() => {
      if (!this.running || generation !== this.weeklyPayoutGeneration) return;
      void this.refreshWeeklyPayout().catch((error) =>
        reportError(error, 'GameServer.weekly_payout_state_unknown')
      );
    });
    const channel = supabase
      .channel(`weekly-payout-owned:${INSTANCE_ID}:${generation}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'weekly_accounting_payout_pauses' },
        wake
      );
    this.weeklyPayoutChannel = channel;
    channel.subscribe(
      bindToProcessRoot((status: string) => {
        if (this.weeklyPayoutChannel !== channel) return;
        if (status === 'SUBSCRIBED') wake();
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT')
          reportError(
            new Error('weekly_payout_notification_unread'),
            'GameServer.weekly_payout_channel'
          );
      })
    );
    await this.refreshWeeklyPayout();
  }

  private async stopWeeklyPayout(): Promise<void> {
    this.weeklyPayoutGeneration++;
    this.weeklyPayoutPause.stop();
    const channel = this.weeklyPayoutChannel;
    this.weeklyPayoutChannel = null;
    if (channel) await supabase.removeChannel(channel);
    // Engines that already left the registry released their subscription on
    // the way out; the ones still published (including retained mixed F06
    // custody) release here.
    for (const [, engine] of this.enginesIncludingMixedF06Custody())
      this.releaseWeeklyPayout(engine);
    await this.weeklyPayoutRead?.catch((error) =>
      reportError(error, 'GameServer.weekly_payout_stop_unknown')
    );
  }

  /**
   * Seed MaintenanceBreak.breaksSinceRestartCertified from the newest
   * engine_maintenance_break_log row, but only when that row was written by
   * this same engine build (a crash restart, not a certified cutover).
   * Best-effort: a failed read leaves the counter at zero, as before.
   */
  private async restoreBreaksSinceRestartCertified(): Promise<void> {
    try {
      const { data, error } = await supabase
        .from('engine_maintenance_break_log')
        .select('breaks_since_restart_certified, engine_version')
        .order('break_started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error || !data) return;
      const row = data as {
        breaks_since_restart_certified?: number | null;
        engine_version?: string;
      };
      if (row.engine_version !== ENGINE_RELEASE_IDENTITY.version) return;
      const n = Number(row.breaks_since_restart_certified ?? 0);
      this.maintenanceBreak.restoreBreaksSinceRestartCertified(n);
    } catch (error) {
      console.warn('[GameServer] could not restore breaksSinceRestartCertified', error);
    }
  }

  /**
   * PENDING POST-COMMIT OBLIGATIONS AT A BREAK ANNOUNCEMENT (Phase 6,
   * 2026-10-31). Detection only: count what is still pending, publish it, and
   * raise ClubArenaPostCommitObligationsPending when it is non-zero (resolve
   * it at zero). Never drains; an unreadable count changes nothing.
   */
  private async alertOnPendingPostCommitObligations(): Promise<void> {
    try {
      const seen = await readPendingPostCommitCount('break_announcement');
      if (seen.count === null) return;
      if (seen.count > 0) {
        const shown = `${seen.count}${seen.capped ? '+' : ''}`;
        await raiseEngineAlert({
          alertname: 'ClubArenaPostCommitObligationsPending',
          severity: 'critical',
          component: 'club-arena-engine',
          summary: `${shown} committed hand(s) have post-commit obligations still pending at the break announcement`,
          description:
            'hand_atomic_commits rows with a post_commit_payload and no post_commit_completed_at, ' +
            'committed more than 15 s ago. Nothing drains them on a timer (operator policy); the ' +
            'startup pass drains once per process. /health lightningPostCommitPending and ' +
            '/metrics poker_lightning_post_commit_pending carry the count.',
          labels: { pending: shown },
        });
      } else {
        await resolveEngineAlert(
          'ClubArenaPostCommitObligationsPending',
          'club-arena-engine',
          'No post-commit obligations pending at the break announcement'
        );
      }
    } catch (error) {
      reportError(error, 'GameServer.post_commit_pending_alert_failed');
    }
  }

  private readonly maintenanceBreak: MaintenanceBreak = new MaintenanceBreak({
    onFinancialDrainChanged: () => {
      void this.weeklyPayoutPause
        .handBoundary()
        .catch((error) =>
          reportError(error, 'GameServer.weekly_payout_durable_drain_admission_unknown')
        );
    },
    onAnnounced: () => {
      void this.refreshWeeklyPayout().catch((error) =>
        reportError(error, 'GameServer.weekly_payout_announcement_unknown')
      );
      // Phase 6: committed hands' post-commit envelopes still pending at the
      // announcement are COUNTED and alerted, not drained (operator policy:
      // no new recurring repair loop). The startup pass is the only drain.
      void this.alertOnPendingPostCommitObligations();
    },
    financialPayoutActive: () => this.weeklyPayoutPause.snapshot() !== null,
    lightningHandsInFlight: () => this.lightningHosting.totalHandsInFlight(),
    claimOperatorAnnouncement: async (announcedAt) => {
      const { data, error } = await supabase.rpc('fn_ca_engine_operator_claim_hourly', {
        p_announced_at: new Date(announcedAt).toISOString(),
      });
      if (error) throw new Error('operator_announcement_claim_unknown');
      return data;
    },
    observeOperatorAnnouncement: (operationId, announcedAt) =>
      acknowledgeMaintenance(operationId, announcedAt, 'active'),
    assertRecoveryWindowContract: bindToProcessRoot(async () => {
      const { data, error } = await supabase.rpc('fn_engine_recovery_window_contract');
      if (error || data !== 'engine-recovery-window-v1') {
        throw new Error('maintenance_recovery_database_contract_unavailable');
      }
    }),
    engines: () => this.enginesIncludingMixedF06Custody(),
    retainedPreparationBlockers: () => this.mixedF06PreparationBlockers(),
    isRunning: () => this.running,
    emit: (tableId, payload) => tableStateHub.emitEvent(tableId, payload),
    emitPresentation: (payload) =>
      channelHub.broadcastToLobby({ type: 'LOBBY_UPDATE', kind: 'maintenance', payload }),
    store: createSupabaseMaintenanceBreakStore(ENGINE_RELEASE_IDENTITY.version),
    // Whoever paused a table is responsible for resuming it. A tournament
    // add-on break runs up to ten minutes, so one starting near :55 outlives
    // the five-minute maintenance break - resuming its tables here would deal
    // that event back into play while its own clock still has it away.
    shouldStayPaused: (tableId) => {
      if (!this.tournamentOwnedTables.has(tableId)) return false;
      for (const tm of this.tournamentEngines.values()) {
        try {
          if (tm.isOnBreak() && tm.getTableIds().includes(tableId)) return true;
        } catch {
          /* a manager we cannot interrogate does not get to hold a table */
        }
      }
      return false;
    },
    // The thaw: before the first table resumes, every in-flight absolute
    // deadline (sit-out clocks, seat holds, add-on windows, Spin level
    // clocks, the cashier claim-back window) is shifted forward by the frozen
    // duration, so "picks back up exactly as it was" is true of the CLOCKS
    // and not only of the chips. fn_thaw_platform is idempotent per freeze -
    // two engines racing at :00 cannot shift the clocks twice.
    // PHASE 2 (2026-09-02): the break's own measurements, one row per break,
    // so ca_break_scorecards can show what the GATE saw (unparked at
    // countdown, peak, when readyForRestart first opened) and not only what
    // hand_history reveals from outside. Insert-only; a failure is reported
    // by MaintenanceBreak and never delays the resume.
    recordOutcome: async (o) => {
      if (o.thawOk) {
        playerExperienceTelemetry.observeThawStarted(o.breakEndedAtMs);
      }
      try {
        const { error } = await supabase.from('engine_maintenance_break_log').insert({
          break_started_at: new Date(o.breakStartedAtMs).toISOString(),
          break_ended_at: new Date(o.breakEndedAtMs).toISOString(),
          unparked_at_countdown: o.unparkedAtCountdown,
          peak_unparked: o.peakUnparked,
          ready_for_restart_at:
            o.readyForRestartAtMs === null ? null : new Date(o.readyForRestartAtMs).toISOString(),
          tables_resumed: o.tablesResumed,
          thaw_ok: o.thawOk,
          engine_version: ENGINE_RELEASE_IDENTITY.version,
          // Phase 6: the shut-gate count is in the database, not only /metrics.
          breaks_since_restart_certified: o.breaksSinceRestartCertified,
        });
        if (error) throw new Error(error.message);
      } finally {
        // A committed obligation received during the freeze deliberately did
        // not move money.  Thaw is the causal event that makes it runnable;
        // re-drive the durable queue now instead of polling throughout the
        // break or waiting for an unrelated tournament discovery pass.
        this.requestPendingTournamentBountyRecovery();
      }
    },
    /* THE SECOND BREAK (Phase 6, 2026-10-31). Detection only: operator policy
       forbids fencing live tables automatically, so the stragglers a second
       consecutive uncertified break still holds are reported by reason here
       and in engine_maintenance_break_faults, and the operator decides. */
    onRestartCertification: (breaks, stragglersByReason) => {
      if (breaks >= MaintenanceBreak.UNCERTIFIED_BREAKS_ALERT_AT) {
        const byReason =
          Object.entries(stragglersByReason)
            .map(([reason, n]) => `${reason}=${n}`)
            .join(',') || 'none';
        void raiseEngineAlert({
          alertname: 'ClubArenaRestartGateShut',
          severity: 'critical',
          component: 'club-arena-engine',
          summary: `${breaks} consecutive maintenance breaks ended with no restart certificate`,
          description:
            'The engine cannot be replaced: every release waits for a break whose restart gate ' +
            'opens, and the last ' +
            breaks +
            ' did not. Tables still unparked at this second consecutive break, by reason: ' +
            byReason +
            '. Nothing is fenced automatically; engine_maintenance_break_faults stage ' +
            "'restart_gate' names each one, and /health maintenance.secondBreak says why.",
          labels: {
            breaks_since_restart_certified: String(breaks),
            second_break_stragglers_by_reason: byReason,
          },
        }).catch(() => undefined);
      } else if (breaks === 0) {
        void resolveEngineAlert(
          'ClubArenaRestartGateShut',
          'club-arena-engine',
          'A maintenance break certified a restart'
        ).catch(() => undefined);
      }
    },
    // WHY A BREAK DID NOT RUN (2026-09-10): the 00:00 and 07:00 breaks were
    // cancelled by a :53 save that timed out, and the reason lived only in a
    // container log the next deploy deleted. One row per fault, read by
    // fn_ca_record_break_scorecard so the page names the cause. Best-effort:
    // MaintenanceBreak has already acted before this is called.
    recordFault: async (fault) => {
      const { error } = await supabase.from('engine_maintenance_break_faults').insert({
        announced_at: new Date(fault.announcedAtMs).toISOString(),
        stage: fault.stage,
        outcome: fault.outcome,
        error: fault.error,
        engine_version:
          process.env.GIT_COMMIT_SHA?.substring(0, 8) || process.env.ENGINE_VERSION || 'local',
      });
      if (error) throw new Error(error.message);
    },
    // PHASE 4 (2026-09-02): the thaw runs in INSTALLMENTS. fn_thaw_platform
    // checkpoints each completed step in engine_maintenance_thaws.shifted and
    // returns complete:false when it has used its own ~4s budget, so no single
    // call can hit PostgREST's 8s cap the way the one-statement thaw did
    // (19.9s before the #2703 indexes; a timeout still at 20:00 after them).
    // The v3 client retries the exact owner and freeze identity. A lost response
    // can recover its committed receipt. Completion schedules a future release;
    // MaintenanceBreak keeps the pause until that certified boundary.
    onReleased: (freezeStartedAt) => {
      this.weeklyPayoutPause.expire();
      for (const manager of this.tournamentEngines.values()) {
        try {
          manager.startBookedLevelAfterMaintenance(freezeStartedAt);
        } catch (error) {
          reportError(error, 'GameServer.booked_level_release_failed');
        }
      }
    },
    thaw: bindToProcessRoot(async (request, signal) => {
      const release = await runMaintenanceThawV3(
        {
          ...request,
          thawedBy: ENGINE_RELEASE_IDENTITY.version,
        },
        async (args) => {
          const { data, error } = await supabase.rpc('fn_thaw_platform', args);
          if (error) throw new Error(error.message);
          return data;
        },
        { signal, log: (line) => console.log(line) }
      );

      /* fn_thaw_platform has just moved every open add-on deadline. Managers
         armed their timers from the pre-break value and clients are counting
         down that same absolute instant, so both must adopt the committed row
         before any table resumes. Managers without an active window return
         without I/O; failures are isolated per event and their live timer
         keeps re-reading the durable deadline.

         It has also moved level_started_at for every running event that was
         not on the synchronized break, whose level wake was armed from the
         pre-freeze anchor and would otherwise fire the frozen minutes early.
         The same pass tells the Horse tournament context to reread the
         committed clock. A manager on the break, or with no armed level
         clock, makes no level-clock read. */
      await Promise.all(
        [...this.tournamentEngines.values()].map(async (manager) => {
          try {
            await manager.resyncAddOnPeriodAfterMaintenanceThaw();
          } catch (error) {
            reportError(error, 'GameServer.addon_period_thaw_resync_failed');
          }
          try {
            await manager.resyncLevelClockAfterMaintenanceThaw();
          } catch (error) {
            reportError(error, 'GameServer.level_clock_thaw_resync_failed');
          }
        })
      );
      return release;
    }),
  });

  /**
   * The stats pipeline's pulse (Stats Page Programme phase 1, 2026-09-04):
   * one ca_stats_health() read a minute, published on /health as `stats`
   * and on /metrics as poker_stats_*, raising through the same alert path as
   * clock skew when the hand index lags 30 minutes, the live stat trigger
   * misses a hand, or the witness audit finds the engine's recorded button or
   * showdown roster disagreeing with the action log. Declared after the
   * maintenance break because it asks it whether a break is on.
   */
  private readonly statsHealth = new StatsHealthMonitor({
    read: async () => {
      const { data, error } = await supabase.rpc('ca_stats_health');
      if (error) throw new Error(error.message);
      return data;
    },
    catchUpIndex: async () => {
      const { error } = await supabase.rpc('ca_refresh_hand_player_index', {
        p_max_hands: 60000,
      });
      if (error) throw new Error(error.message);
    },
    raise: (a) => raiseEngineAlert(a),
    resolve: (name, component, note) => resolveEngineAlert(name, component, note),
    paused: () => this.maintenanceBreak.isActive(),
  });
  /**
   * A5: completes the jackpot payout claims in `pending_fee_distributions` and
   * runs the hourly read-only money audits. Rake and the BBJ drop are the hand's
   * own post-commit envelope and are never re-driven here (2026-09-22).
   */
  private feeReconcileTimer: NodeJS.Timeout | null = null;
  private leaseReapTimer: NodeJS.Timeout | null = null;
  private clockSkewTimer: NodeJS.Timeout | null = null;
  /**
   * Each tournament's own break resume (Dan 2026-10-25: every tournament
   * starts and stops its five minutes at its own time), and the tournaments
   * of the current break that have not resumed yet. Lazily created through
   * tournamentBreakResumeTimers() / openTournamentBreaks().
   */
  private tournamentBreakResumeTimerMap?: Map<TournamentManager, NodeJS.Timeout>;
  private openTournamentBreakSet?: Set<TournamentManager>;
  /**
   * When the platform-wide break is expected to end, as epoch ms; 0 when no
   * break is running.
   *
   * A TOURNAMENT THAT STARTS DURING A BREAK USED TO DEAL STRAIGHT THROUGH IT
   * (2026-08-23). triggerSynchronizedBreak snapshots the running MTTs at :55
   * and pauses that list. A tournament that reached its start time at :56 was
   * not in the snapshot, so nothing paused it and nothing resumed it: it ran
   * its opening levels alone while every other event on the platform sat on
   * the break screen. MTTs start on a schedule, so this is not a rare corner —
   * any event scheduled in the last five minutes of an hour hit it every time.
   *
   * Kept as a deadline rather than a boolean so a late joiner is paused for
   * exactly the remainder rather than for a fresh five minutes.
   */
  private breakEndsAt = 0;
  private breakCountdownStarted = false;
  /**
   * True when the maintenance break fixed this break's end at the trigger
   * (2026-09-10), so `breakEndsAt` is the real end even before the countdown
   * starts. See triggerSynchronizedBreak and remainingBreakMs.
   */
  private breakEndsWithMaintenance = false;
  private synchronizedBreakGeneration = 0;
  private static readonly BREAK_DURATION_MS = 5 * 60 * 1000; // 5 minutes
  /**
   * Dan 2026-08-19: breaks start at the :55 mark of every hour and last five
   * minutes, so play resumes exactly on the hour.
   */
  private static readonly BREAK_START_MINUTE = 55;
  /**
   * Longest a table may sit paused ON PURPOSE before the reapers stop believing
   * it. Comfortably above the worst legitimate case (5 min break + 2 min
   * last-hand grace), so a real break is never disturbed, while a table wedged
   * in a pause still gets rebuilt instead of freezing forever.
   */
  static readonly MAX_HEALTHY_PAUSE_MS = 10 * 60 * 1000;

  /** Sweeps that refused to condemn a fleet-wide verdict, and the last one. */
  private fleetWideZombieRefusals = 0;
  private lastFleetWideZombieRefusalAtMs = 0;

  start(): Promise<void> {
    if (this.teardownPromise) {
      return Promise.reject(new Error('A stopped GameServer instance cannot be restarted'));
    }
    if (this.startOperation) return this.startOperation;
    const generation = this.lifecycleGeneration + 1;
    this.lifecycleGeneration = generation;
    this.running = true;
    this.leaderBootComplete = false;
    this.rollingHandoff?.startAdoptionLoop();
    this.startHandoffSuccessorWatchdog();
    this.resetDealerPrerequisiteGate(generation);
    openTerminalFinishLanes();
    const operation = this.performStart(generation);
    this.startOperation = operation;
    void operation
      .then(
        () => this.settleDealerPrerequisiteGate(generation, false),
        () => this.settleDealerPrerequisiteGate(generation, false)
      )
      .catch(() => undefined);
    return operation;
  }

  private async performStart(generation: number): Promise<void> {
    const maintenanceMode = process.env.MAINTENANCE_MODE === 'true';
    // The lease heartbeat's own login, read from Vault when the host sets no
    // ENGINE_PG_LISTEN_URL (migration 20261002223745). Not awaited: until it
    // answers, heartbeats use the shared client exactly as before.
    void resolveLeaseHeartbeatSessionUrl();
    void startLightningFoldSession();
    // Lightning's per-hand lane (matcher writer, dealing, settlement); until it
    // is ready those calls use PostgREST exactly as before.
    void startLightningLaneSession();
    // E2E test mode — when set, MAINTENANCE_MODE still applies (no auto-spawn,
    // no recurring tournaments, no horse fleet) but a single table engine is
    // booted for this exact tableId so a tester can sit down and play hands
    // without the rest of the platform churning. Discovery loops stay off so
    // no other tables get picked up. Lifecycle / auto-rebuy stay off.
    const testTableId = process.env.TEST_TABLE_ID || '';
    /* ROLLING HANDOFF (2026-11-19, docs/ENGINE-ROLLING-HANDOFF.md). Both are
       false unless ENGINE_ROLLING_HANDOFF=on. A handoff successor
       (ENGINE_ROLE=handoff-successor) boots its dealer lanes here but claims
       no leadership, cleans nothing and starts no leader job. A successor
       takeover is this same boot run again in place once the engine it
       succeeded has retired and released leadership: it skips only what the
       successor already has and the stale-data cleanup, which would cash out
       the seats it is dealing. */
    const handoffSuccessorBoot = this.handoffSuccessorPhase === true;
    const successorTakeover = this.handoffTakeoverInProgress === true;
    this.handoffTakeoverInProgress = false;

    /* THE CORE IS MEASURED FROM BOOT (2026-09-06). The governor used to take
       a reading only when a horse computed equity, so a loop saturated by
       anything else - settlement, broadcasts, a boot adopting 195 tables -
       was never sampled, which is exactly when it should be shedding load.
       Unref'd, so it can never hold the process open. */
    equityGovernor.startSampling();
    this.memoryGovernor?.start();

    console.log('═══════════════════════════════════════════════════════════════');
    console.log(' SMARTER POKER GAME SERVER - Starting...');
    if (testTableId) {
      console.log(` 🧪 E2E TEST MODE - single test table ${testTableId.slice(0, 8)} only`);
    } else if (maintenanceMode) {
      console.log(' ⚠️  MAINTENANCE MODE - No tables, tournaments, or horses will be created');
    } else {
      console.log(' All game logic runs HERE - no browser needed');
    }
    console.log('═══════════════════════════════════════════════════════════════');

    /**
     * LEADER OR STANDBY — RESOLVED FIRST, BEFORE ANYTHING ELSE.
     *
     * This was originally placed after cleanupStaleData(), and running it for
     * real showed why that is wrong. A standby booted, spent nine seconds
     * hydrating 20,000 HorseMind pairs, and -- far worse -- ran the cleanup:
     *
     *     [GameServer] Closed 10 orphaned tournament tables and released their seats
     *
     * A standby had mutated shared state while another instance was live. It
     * then discovered it was a standby and returned, having already done the
     * one thing it must never do. It also took so long to get there that it
     * failed its healthcheck and autoheal restarted it, which started the whole
     * sequence again.
     *
     * cleanupStaleData closes tables, releases seats and resets horses. It is
     * recovery work that belongs to exactly one process: the one that owns the
     * fleet. So leadership is now the FIRST thing start() decides, before any
     * read, any write and any hydration.
     *
     * Fail-open on error, and a standby retains standby -- see
     * services/leadership.ts for why that asymmetry matters.
     */
    if (handoffSuccessorBoot && (maintenanceMode || testTableId)) {
      console.log('[GameServer] HANDOFF SUCCESSOR in maintenance or test mode: staying inert.');
      return;
    }
    const endLeadershipPhase = this.bootTimeline.begin('leadership_claim');
    // A successor neither claims nor renews here (claimLeadershipAsHandoffSuccessor
    // decides that, strictly); a takeover was just granted the row.
    let role = handoffSuccessorBoot || successorTakeover ? 'leader' : await renewLeadership();
    if (!this.directAdmissionIsCurrent(generation)) {
      endLeadershipPhase('cancelled');
      return;
    }
    if (!handoffSuccessorBoot) startLeadershipRenewal();
    /**
     * THE BOOT CLAIM RETRIES THROUGH ONE STALENESS WINDOW (2026-08-30).
     *
     * A single boot-time claim decided leader-or-standby, and on 2026-08-30
     * that one answer was wrong five containers in a row: the claim either
     * timed out against a degraded database, or lost to the fresh lease the
     * process's own DEAD predecessor had written seconds before exiting.
     * Either way the process booted standby, was promoted a window later,
     * and exited to "restart as a real leader" — whose own boot claim then
     * met the lease ITS predecessor just wrote. A full container restart per
     * staleness window, dealing nothing, for as long as the trouble lasted.
     *
     * So the boot claim now retries for one staleness window plus margin.
     * A dead predecessor's lease goes stale INSIDE that window and the claim
     * is granted in-boot — no restart, no promotion dance. A REAL live
     * leader keeps its heartbeat fresh the whole way through, the deadline
     * expires, and this process stands down exactly as before. A database
     * that stays unreachable exhausts the deadline the same way, and the
     * PROMOTE_AFTER_UNKNOWN path in leadership.ts remains the fallback.
     */
    if (role === 'standby') {
      const bootClaimDeadline = Date.now() + (LEADERSHIP_STALE_SECONDS + 15) * 1000;
      while (role === 'standby' && Date.now() < bootClaimDeadline) {
        await new Promise((r) => setTimeout(r, 5000));
        if (!this.directAdmissionIsCurrent(generation)) return;
        role = await renewLeadership();
        if (!this.directAdmissionIsCurrent(generation)) return;
      }
      if (role === 'leader') {
        console.log(
          '[GameServer] Boot claim granted on retry - the previous lease went stale inside the window. Booting as leader.'
        );
      }
    }
    endLeadershipPhase(role === 'leader' ? 'ok' : 'cancelled');
    if (role === 'standby') {
      /**
       * Tell leadership.ts that this process never started the fleet, so that
       * if it is later promoted it restarts into the full leader boot instead
       * of becoming a leader that does nothing. See markBootedAsStandby().
       */
      markBootedAsStandby();
      startEventLoopMonitor({ reset: false });
      const d = leadershipDiagnostics();
      console.log(
        `[GameServer] STANDBY - ${d.holder} holds leadership. Claiming nothing, ` +
          'cleaning nothing, hydrating nothing. Will take the fleet if that lease goes stale.'
      );
      // Nothing below runs. The renewal interval is the only thing alive, and
      // /health answers 503 so Caddy keeps traffic on the leader.
      return;
    }

    /**
     * LIVE HORSE COMPUTE HAS ONE OWNER (2026-09-08).
     *
     * HorseLogic, its RNG, learned opponent memory and solver lookup stores
     * live together in one FIFO worker. READY is a boot prerequisite: table
     * discovery cannot admit a live horse turn until that authority exists.
     * A standby returns above and therefore never starts a competing copy.
     * Unexpected loss of one decision worker after boot replaces THAT shard
     * alone (lane.ts, SHARD_REPLACEMENT_LIMIT, 2026-11-06): its pending work
     * was already rejected to the seats' liveness fallback, the replacement
     * is counted and logged, never silent, and the other shards keep their
     * RNG and learned memory. A shard that keeps dying, a replacement that
     * cannot become ready or loads a different corpus, and any loss before
     * boot completes still reach onFatal below and end the process.
     *
     * All-in equity and insurance are worker-only realtime dependencies. Every
     * configured worker must author a READY handshake before table discovery
     * can route a hand here. After startup, callers fail closed at their own
     * SLA while an immediate bounded replacement remains visible without
     * taking an otherwise healthy dealer out of routing.
     *
     * THE LANES AND THE CLEANUP OVERLAP (2026-10-24). These four used to run
     * one after another: the horse lane (8 workers hydrating HorseMind and the
     * solver stores from the database), THEN the equity pool, THEN the stale
     * data cleanup (a fleet-wide `tables` status reset measured at 1.1 s mean
     * and 7.6 s max in pg_stat_statements), THEN the rake spec check. None of
     * them reads or writes anything another one owns, and none of them admits
     * a table: admission waits on the dealer gate published at the end of
     * this method. So they start together, and the boot waits for all of them
     * at the same point it waited for the last one before. What the old order
     * protected is unchanged: leadership is decided first (a standby returned
     * above and started none of them), cleanup still finishes before break
     * adoption and before any discovery loop exists, and both lanes are READY
     * before break adoption, discovery and the dealer gate. A lane failure is
     * still fatal to the boot exactly as before; a cleanup that ran beside a
     * lane that then failed did only the idempotent recovery the next leader
     * boot repeats.
     */
    const endHorseLanePhase = this.bootTimeline.begin('horse_decision_lane_ready');
    const horseLane = startLiveHorseDecisionWorker({
      onFatal: (error) => {
        this.revokeDealerPrerequisites(generation);
        throw error;
      },
    });
    const endEquityLanePhase = this.bootTimeline.begin('equity_worker_pool_ready');
    const equityLane = startEquityWorkerPool();
    // Both outcomes are observed here, at admission, so a lane that fails
    // while the cleanup below is still awaited is never an unhandled
    // rejection; the verdicts are read after the cleanup.
    const lanesSettled = Promise.allSettled([
      horseLane.then(
        (value) => {
          endHorseLanePhase('ok');
          return value;
        },
        (error: unknown) => {
          endHorseLanePhase(error instanceof HorseDecisionAbortedError ? 'cancelled' : 'failed');
          throw error;
        }
      ),
      equityLane.then(
        (value) => {
          endEquityLanePhase('ok');
          return value;
        },
        (error: unknown) => {
          endEquityLanePhase(
            error instanceof EquityWorkerPoolAbortedError ? 'cancelled' : 'failed'
          );
          throw error;
        }
      ),
    ]);

    // Step 1: Clean up stale data from previous runs.
    // Test mode passes the protected id so cleanup spares it.
    const endCleanupPhase = this.bootTimeline.begin('stale_data_cleanup');
    if (!handoffSuccessorBoot && !successorTakeover) await this.cleanupStaleData(testTableId);
    endCleanupPhase();

    /**
     * ONE RAKE SPEC (Chip Accounting Standard R7, 2026-09-02). Before any
     * table engine boots, compare the database's rake spec checksum with the
     * one this build was compiled with. A mismatch raises a CRITICAL
     * `RakeSpec.drift` alert (once per boot, both checksums and both
     * canonical texts) and is published on /health; dealing CONTINUES on the
     * compiled-in spec. Dan's risk ruling: nothing high risk for live play
     * is enforced, so this never holds a table, never throws and never stops
     * the boot. See services/rakeSpecGuard.ts.
     */
    if (this.directAdmissionIsCurrent(generation)) {
      const endRakeSpecPhase = this.bootTimeline.begin('rake_spec_check');
      await startRakeSpecGuard();
      endRakeSpecPhase();
    }

    // The lanes are joined even when shutdown fenced this generation above:
    // stop() has already begun cancelling a lane still starting, and the
    // join keeps that cancellation inside this boot's ownership proof.
    const [horseOutcome, equityOutcome] = await lanesSettled;
    if (horseOutcome.status === 'rejected') {
      // stop() can intentionally cancel a worker that has not reached READY.
      // That is a successful boot cancellation, not a fatal startup failure.
      const error = horseOutcome.reason;
      if (
        error instanceof HorseDecisionAbortedError &&
        !this.directAdmissionIsCurrent(generation)
      ) {
        return;
      }
      throw error;
    }
    if (equityOutcome.status === 'rejected') {
      const error = equityOutcome.reason;
      if (
        error instanceof EquityWorkerPoolAbortedError &&
        !this.directAdmissionIsCurrent(generation)
      ) {
        return;
      }
      throw error;
    }
    if (!this.directAdmissionIsCurrent(generation)) return;

    if (handoffSuccessorBoot) {
      await this.finishHandoffSuccessorBoot(generation);
      return;
    }

    if (!maintenanceMode && !testTableId) {
      /**
       * DISCOVERY GOES FIRST (2026-08-24). It used to be Step 6, behind
       * `await this.horseFleet.start()`.
       *
       * The discovery loops are the only thing that attaches an engine to a
       * table, which is to say they are the only reason the platform deals a
       * hand. Everything they used to sit behind is housekeeping: seeding the
       * horse fleet, scheduling recurring tournaments, lifecycle sweeps, rebuy
       * funding, rakeback settlement.
       *
       * ensureAllTablesExist() inside the fleet bootstrap reads the whole table
       * list, and under load that read times out and retries. While it did,
       * `await` held the boot at Step 2 and Step 6 was simply never reached, so
       * the process ran as a leader with no discovery loop at all:
       *
       *   [HorseFleet.table_lookup_failed] Error: supabase_timeout
       *     at HorseFleetManager.ensureAllTablesExist
       *     at HorseFleetManager.start
       *     at GameServer.start
       *
       * The observable signature is discoveryLoopStalledMs climbing in exact
       * lockstep with uptime, activeTables pinned at 0, and liveness flipping to
       * 'dead' once past the startup grace - at which point the healthcheck kills
       * a container that was, by its own lights, booting normally. That is the
       * restart loop that kept the fleet at zero tables on 2026-08-24, and it is
       * why neither the adoption budget nor the leadership fixes cured it: they
       * govern a loop that was never running.
       *
       * cleanupStaleData() above stays awaited and stays first. That one IS a
       * prerequisite - it deletes stale seats and resets table state, and
       * adopting a table before it runs would hand an engine a half-torn-down
       * table. Nothing from here on is a prerequisite for dealing.
       *
       * These are infinite while-loops: fire-and-forget with error handling.
       */
      /**
       * Step 0b - THE BREAK IS ADOPTED BEFORE ANYTHING THAT CAN SEAT A PLAYER
       * (THE FREEZE IS TOTAL (Dan 2026-09-03)). This used to be Step 7b, after discovery,
       * the horse fleet, the recurring launcher and the scheduler had all
       * started - and every one of those fires an immediate first pass on
       * start(). On the 23:55 restart the new engine booted at 23:55:23 and
       * adopted the break at 23:55:26; in between, and in the seconds after,
       * those first passes seated 68 horses at cash tables and registered
       * 160 into tournaments while every screen on the platform said the
       * break was on. The flag those services check (isMaintenanceFrozen) is
       * set HERE, by restoreFromStore, so this must run first. Engines
       * adopted later are parked by maintenanceBreak.adopt().
       */
      const endBreakAdoptionPhase = this.bootTimeline.begin('maintenance_break_adoption');
      await this.startWeeklyPayout();
      await this.maintenanceBreak.start();
      endBreakAdoptionPhase();
      // Phase 6: a crash restart on the SAME build has not been replaced, so
      // the shut-gate count carries over from the durable break log. Not
      // awaited: a slow read must not hold the boot.
      void this.restoreBreaksSinceRestartCertified();
      // Phase 6: whatever a previous process committed but never finished
      // (LightningHandHost gives up after its budget) is drained once now,
      // then counted for /health and /metrics. One-shot; never recurs.
      void recoverPendingPostCommitObligations('startup')
        .then(() => readPendingPostCommitCount('startup'))
        .catch((error) => reportError(error, 'GameServer.startup_post_commit_obligations_unread'));
      if (!this.directAdmissionIsCurrent(generation)) return;

      // Subscribe before tournament discovery starts. Any action committed
      // while managers are being adopted remains an unconsumed durable row;
      // each manager start/resume drains its own rows once it can accept work.
      this.startTournamentManagerWakeSubscription();
      // Bounty payout recovery follows the same subscribe-then-drain rule.
      // New eliminations normally settle in their own atomic path; this lane
      // exists only for a committed outbox row whose process/response died.
      this.startTournamentBountyObligationSubscription();

      /* Ownership renewal is a primary lifecycle, independent of the much
         heavier discovery/adoption/reaper loops. A blocked discovery RPC must
         never consume the 20-second local authority proof of a healthy dealer.
         It is launched through its SUPERVISOR, never bare - see
         superviseOwnershipLeaseRenewal, and 2026-09-12 for what a bare launch
         cost. */
      // A successor taking over already runs its own renewal supervisor.
      if (!successorTakeover)
        this.launchServerLifecycleJob(
          this.superviseOwnershipLeaseRenewal(generation),
          'GameServer.ownership_lease_renewal_fatal_err'
        );

      this.launchDiscoveryJob(
        this.discoverCashTables(),
        'GameServer.Cash_table_discovery_fatal_err'
      );
      this.launchDiscoveryJob(
        this.discoverTournaments(),
        'GameServer.Tournament_discovery_fatal_err'
      );
      /**
       * RUNNING re-adoption, on its own five-second lane (2026-09-11). The
       * big loop's pass takes minutes; see discoverRunningResumes.
       */
      this.launchDiscoveryJob(
        this.discoverRunningResumes(),
        'GameServer.Tournament_resume_lane_fatal_err'
      );
      /**
       * Multi-day (2026-09-24): a BAGGED event's next stage starts on its
       * published schedule. Beside the RUNNING lane, never inside it -
       * discoverRunningResumes reads RUNNING only and never sees BAGGED.
       */
      this.launchDiscoveryJob(
        this.discoverStageResumes(),
        'GameServer.Tournament_stage_resume_lane_fatal_err'
      );
      /**
       * The seat-first fast lane (Dan 2026-08-21: the wheel spins the MOMENT
       * the 3rd seat is paid). discoverTournaments still carries the same
       * start gate as a backstop; this loop just refuses to make a paid-up
       * spin wait out the big loop's pass time. See discoverSeatFirstStarts.
       */
      this.launchDiscoveryJob(
        this.discoverSeatFirstStarts(),
        'GameServer.seat_first_fast_start_fatal_err'
      );

      /**
       * The fleet bootstrap is no longer awaited, for the same reason it no
       * longer runs first: a housekeeping step that can retry a timing-out
       * query must not be able to hold up the rest of the boot. Everything
       * below is a `.start()` that returns immediately, so awaiting this was
       * the single point at which a slow database could stop the whole boot
       * sequence.
       *
       * Nothing below needs the fleet to be seeded already. The recurring
       * tournament service and the lifecycle sweeps are pollers; they pick the
       * fleet up on their next tick. Discovery likewise re-runs every
       * TABLE_DISCOVERY_INTERVAL, so tables the fleet creates late are adopted
       * on the next sweep rather than missed.
       */
      onWakeCashTable((tableId) => this.getTableEngine(tableId)?.wakeWaitingForPlayers());
      this.launchServerLifecycleJob(this.horseFleet.start(), 'GameServer.horse_fleet_start_failed');

      // Slice 6: the cluster lifecycle, beside the fleet, on the leader only.
      this.clusterController.start();
      // Lightning 2.0: the shadow matcher workers, beside the Cluster
      // controller, behind the same leader gate. Dark until a Cluster qualifies.
      this.lightningSupervisor.start();
      this.lightningOperatorEvents.start();
      this.lightningOperatorEvents.start();
      // Lightning Phase 9 remediation: a restart loses the registry's socket
      // counts, so a player who left BEFORE the restart would never be
      // reported disconnected and their open pool session would sit until
      // the anchor-seat backstop. One pass, shortly after boot (returning
      // sockets land first), reports every open session whose player holds
      // no connected anchor or room presence through the ordinary reporter path. The presence door
      // is idempotent, so over-reporting an already-stamped player is free.
      // NOT INSIDE THE FREEZE (2026-10-17): during the hourly break the anchor
      // engines are parked or not yet adopted, so presence read then is a
      // missing report, not an absence. The pass waits for the thaw and then
      // the same settling delay before it judges anyone.
      const scheduleLightningPresenceReconcile = (): void => {
        this.lightningPresenceReconcileTimer = setTimeout(() => {
          this.lightningPresenceReconcileTimer = null;
          if (isMaintenanceFrozen()) {
            scheduleLightningPresenceReconcile();
            return;
          }
          void reconcileLightningPresence({
            presenceSource: () => this.lightningPresenceReports(),
            report: this.lightningPresenceReporter,
          });
        }, LIGHTNING_PRESENCE_RECONCILE_DELAY_MS);
        (this.lightningPresenceReconcileTimer as { unref?: () => void }).unref?.();
      };
      scheduleLightningPresenceReconcile();
      // 2026-10-24: an anchor engine is the input device of the horses it
      // drives (CLAUDE.md 10.5 item 2), so its live heartbeat clears a
      // disconnect stamp through the same reporter a returning room socket
      // uses. The registry refuses a seat the account's own client controls.
      setLightningEngineInputDeviceSink((clusterId, playerId, poolSessionId) =>
        this.lightningRooms.engineInputDeviceLive(clusterId, playerId, poolSessionId)
      );

      // Step 3: Start tournament recurring service (creates MTTs, SNGs, Spins)
      this.tournamentRecurring.start();

      // Step 3b: Start the data-driven scheduler (tournament_schedules rows)
      this.scheduledTournaments.start();

      // Step 3c: Start the tournament metrics collector so /metrics can carry
      // tournament gauges. Refreshes once immediately, then every 60s, and a
      // failed read keeps the last good snapshot while
      // poker_tournament_metrics_stale_seconds climbs — a blind collector must
      // never read as a healthy platform.
      this.tournamentMetrics.start();

      // Step 3d: Spin gauges. Spin charges no rake — the 8% IS the multiplier
      // distribution — so E[multiplier] = 2.7638 is the only evidence the house
      // takes what it advertises, and until this collector shipped nothing had
      // ever checked it except a human typing SQL. Same fail-loud contract.
      this.spinMetrics.start();
      this.horseFleetMetrics.start();

      // Step 3e: Replication gauges. The realtime slot was 136 MB behind on
      // 2026-09-04 and nothing on the platform could see it - logical decoding
      // degrades as a spiral, not a cliff, because a slot that falls behind
      // must read WAL from disk rather than memory, which is slower. Its own
      // collector, deliberately: a catalog read must never be able to blind
      // the spin fairness gauges, or be blinded by them.
      this.replicationMetrics.start();

      // Step 4: Start lifecycle manager (stuck horse detection, cleanup)
      this.lifecycle.start();

      // Step 5: Start server-side auto-rebuy wallet funder

      // Step 5a: the only liveness check that does not ask this process
      // whether it is alive. See services/DealRateVerifier.ts.
      this.dealRateVerifier.start();

      // Step 5b (BUG 008 FIX): Start periodic rakeback settler (30-min interval).
      // Reads rake_records → upserts rakeback_periods so players see accumulated
      // rakeback in the UI and weekly settlement has rows to pay out.
      this.rakebackSettler.start();

      // Step 7: Start synchronized break timer (last hand at :55, then 5 min break)
      this.scheduleSynchronizedBreaks();
      // A process that starts inside :55-:00 takes this hour's break now.
      this.catchUpSynchronizedBreakAtBoot();

      // Step 7b (Dan 2026-09-01): the maintenance break that carries the
      // engine restart. Announces the last hand at :53 of a restart hour,
      // parks every table - cash and tournament - for :55 to :00, and re-adopts
      // a break the PREVIOUS engine declared before it was killed. That last
      // part is why it is awaited here, ahead of any dealing: this process is
      // usually booting *because* of the restart the break was declared for,
      // and it must not deal a hand into a break players are still watching.
      // (the break is adopted at Step 0b now - see above)

      // Step 8 (A5): Start the fee reconciler. It completes the jackpot payout
      // claims the live payout could not land (the maintenance freeze defers
      // them; a process death can orphan a write-ahead claim) and runs the
      // read-only money audits, among them the independent comparison of what
      // rake_records booked as BBJ contribution against what the jackpot pool
      // received. The rake and BBJ drop of an accepted hand are banked by the
      // hand's own post-commit envelope, so nothing here re-drives or re-queues
      // them (2026-09-22).
      this.startFeeReconciler();
      this.startLeaseReaper();
      this.startClockSkewMonitor();
      this.statsHealth.start();

      // Step 8b: accepted-hand settlement stores history and projection work in
      // one database transaction. The projection worker drains that durable
      // outbox; there is no process-local hand-history recovery owner.
      startHandProjectionWorker();
      this.handOutboxMetrics.start();
      // Step 8c: LISTEN hand_projection_outbox. Started after the worker so
      // its first (re)connect resync wake lands on a live worker. Disabled
      // (warns once) while ENGINE_PG_LISTEN_URL is unset on the engine host;
      // the local commit wake and the worker's 5 s poll carry every hand.
      this.handOutboxListener.start();

      // A successor taking over opened its dealer gate when it booted.
      if (
        successorTakeover
          ? !this.dealerAdmissionIsCurrent(generation)
          : !this.publishDealerPrerequisitesReady(generation)
      )
        return;
      // Finite startup recovery uses the original dealer, not a repair interval.
      this.launchServerLifecycleJob(
        this.resumePendingOperatorCashCloses(generation),
        'GameServer.operator_cash_close_startup_unknown'
      );
      this.leaderBootComplete = true;
      console.log('[GameServer] Running. All services started.');
    } else if (testTableId) {
      // E2E test mode: boot a single table engine for the designated test id.
      // No other services run — no horse seeding, no tournament expansion,
      // no discovery sweeps, no break timer. Just one table for hand testing.
      try {
        if (!this.publishDealerPrerequisitesReady(generation)) return;
        await this.startTableEngineForTesting(testTableId);
        if (!this.directAdmissionIsCurrent(generation)) return;
        console.log(`[GameServer] E2E test table ${testTableId.slice(0, 8)} engine started.`);
      } catch (err) {
        reportError(err, 'GameServer.E2E_test_table_start_failed');
      }
    } else {
      console.log(
        '[GameServer] Running in MAINTENANCE MODE - only /health and /action endpoints active.'
      );
    }
  }

  /**
   * E2E test mode boot path: starts an engine for one specific table id.
   * Mirrors the relevant portion of discoverCashTables but skips the loop +
   * filter logic. Caller (start()) ensures we only get here when TEST_TABLE_ID
   * is set so this stays out of the normal-operation hot path.
   */
  private async startTableEngineForTesting(tableId: string): Promise<void> {
    const outcome = await this.ensureCashTableEngineAdmission(tableId);
    this.finishDirectTableAdmission(tableId, 'test_table_admission_failed', outcome);
    if (outcome !== 'ready') {
      throw new Error(`E2E test table ${tableId} admission ended as ${outcome}`);
    }
  }

  /** A zero-length boot milestone owned by the bootstrap (e.g. the HTTP listener). */
  markBootPhase(name: string): void {
    this.bootTimeline.mark(name);
  }

  /** Index-owned mutators may start only after the leader boot is fully committed. */
  isLeaderBooted(): boolean {
    return this.running && this.leaderBootComplete && isLeader();
  }

  registerExternalShutdownOwnershipBarrier(barrier: () => Promise<void>): void {
    if (this.teardownPromise) {
      throw new Error('Cannot register a shutdown ownership barrier after teardown begins');
    }
    if (
      this.externalShutdownOwnershipBarrier &&
      this.externalShutdownOwnershipBarrier !== barrier
    ) {
      throw new Error('A shutdown ownership barrier is already registered');
    }
    this.externalShutdownOwnershipBarrier = barrier;
  }

  private beginExternalShutdownOwnershipBarrier(): Promise<ExternalShutdownOwnershipResult> {
    const barrier = this.externalShutdownOwnershipBarrier;
    if (!barrier) return Promise.resolve({ status: 'fulfilled' });
    try {
      // Calling the provider, rather than deferring it through Promise.then,
      // applies every external generation fence before stop() can yield.
      return Promise.resolve(barrier()).then(
        () => ({ status: 'fulfilled' }) as const,
        (reason) => ({ status: 'rejected', reason }) as const
      );
    } catch (reason) {
      return Promise.resolve({ status: 'rejected', reason });
    }
  }

  stop(): Promise<void> {
    if (this.teardownPromise) return this.teardownPromise;
    // The governor's sampler is unref'd, so this is tidiness rather than a
    // leak - but a stopped engine should not keep reading a loop it no
    // longer drives.
    equityGovernor.stopSampling();
    stopEventLoopMonitor();
    this.memoryGovernor?.stop();
    const stoppingGeneration = this.lifecycleGeneration;
    this.running = false;
    this.leaderBootComplete = false;
    this.rollingHandoff?.stopAdoptionLoop();
    this.stopHandoffTimers();
    this.revokeDealerPrerequisites(stoppingGeneration);
    this.lifecycleGeneration += 1;
    // Before the first await: no finish still queued in a club's finish lane
    // is sent once shutdown has begun, so the manager stops below wait for at
    // most the one finish each club has in the database, never for the whole
    // queue of decided events (2026-10-19; see closeTerminalFinishLanes).
    closeTerminalFinishLanes();
    console.log('[GameServer] Shutting down...');

    // Revoke every manager callback before the first shutdown await, but retain
    // and renew its exact lease generation for hands already in progress. The
    // final authority fence lands only after the bounded between-hands drain.
    const tournamentManagersAtFence = [...this.tournamentEngines.entries()];
    for (const [, manager] of tournamentManagersAtFence) manager.beginServerShutdownDrain();
    this.startShutdownOwnershipLeaseRenewal();
    const externalOwnership = this.beginExternalShutdownOwnershipBarrier();

    const teardown = this.performStop(tournamentManagersAtFence, externalOwnership).finally(() =>
      this.stopShutdownOwnershipLeaseRenewal()
    );
    this.teardownPromise = teardown;
    return teardown;
  }

  private async performStop(
    tournamentManagersAtFence: Array<[string, TournamentManager]>,
    externalOwnership?: Promise<ExternalShutdownOwnershipResult>
  ): Promise<void> {
    const ownershipFailures: unknown[] = [];
    /* EVERY SHUTDOWN STEP NAMES ITS OWN TIME (2026-10-19). On 2026-10-19 the
       graceful shutdown passed its 40-second deadline at four breaks running
       and the log said only that the deadline passed. Each step below now
       prints how long it took, and any owned service stop that takes over a
       second prints its name, so the next overrun names its step. */
    const shutdownStartedAt = Date.now();
    let shutdownStepStartedAt = shutdownStartedAt;
    const markShutdownStep = (step: string): void => {
      const now = Date.now();
      console.log(
        `[GameServer] shutdown step ${step} took ${now - shutdownStepStartedAt}ms (${now - shutdownStartedAt}ms since shutdown began)`
      );
      shutdownStepStartedAt = now;
    };
    type OwnedStopResult =
      | { service: string; status: 'fulfilled' }
      | { service: string; status: 'rejected'; reason: unknown };
    const beginOwnedStop = (
      service: string,
      stop: () => Promise<void> | void
    ): Promise<OwnedStopResult> => {
      const stopStartedAt = Date.now();
      const noteSlowStop = (): void => {
        const elapsed = Date.now() - stopStartedAt;
        if (elapsed >= 1_000) {
          console.log(`[GameServer] shutdown service ${service} took ${elapsed}ms to stop`);
        }
      };
      try {
        // Attach both outcomes immediately. A stop rejection must remain part
        // of the ownership certificate without becoming an unhandled
        // rejection while another producer or boot generation is draining.
        return Promise.resolve(stop()).then<OwnedStopResult, OwnedStopResult>(
          () => {
            noteSlowStop();
            return { service, status: 'fulfilled' };
          },
          (reason) => {
            noteSlowStop();
            return { service, status: 'rejected', reason };
          }
        );
      } catch (reason) {
        return Promise.resolve({ service, status: 'rejected', reason });
      }
    };
    const beginOwnedProducerStops = (): Array<Promise<OwnedStopResult>> => {
      onWakeCashTable(null);
      this.idleCashTableSince?.clear();
      const stops: Array<[service: string, stop: () => Promise<void>]> = [
        ['HorseFleetManager', () => this.horseFleet.stop()],
        ['ClusterController', () => this.clusterController.stop()],
        ['LightningSupervisor', () => this.lightningSupervisor.stop()],
        ['LightningOperatorEvents', () => this.lightningOperatorEvents.stop()],
        // Phase 9 remediation: the presence reporter is flushed and stopped
        // with the other producers, and a reconciliation pass that has not
        // run yet never runs into a shutdown.
        [
          'LightningPresenceReporter',
          () => {
            if (this.lightningPresenceReconcileTimer) {
              clearTimeout(this.lightningPresenceReconcileTimer);
              this.lightningPresenceReconcileTimer = null;
            }
            setLightningEngineInputDeviceSink(null);
            return this.lightningPresenceReporter.stop();
          },
        ],
        ['TournamentRecurringService', () => this.tournamentRecurring.stop()],
        ['ScheduledTournamentService', () => this.scheduledTournaments.stop()],
        ['HorseLifecycleManager', () => this.lifecycle.stop()],
        ['DealRateVerifier', () => this.dealRateVerifier.stop()],
        ['RakebackSettlerService', () => this.rakebackSettler.stop()],
        ['StatsHealthMonitor', () => this.statsHealth.stop()],
      ];
      return stops.map(([service, stop]) => beginOwnedStop(service, stop));
    };
    const externalOwnershipCompletion =
      externalOwnership ??
      Promise.resolve<ExternalShutdownOwnershipResult>({ status: 'fulfilled' });
    for (const timer of this.directTableRecoveryTimers.values()) clearTimeout(timer);
    this.directTableRecoveryTimers.clear();
    this.directTableRecoveryAttempts.clear();
    this.directTableRestartBackoff.clear();
    for (const timer of this.tournamentManagerAdmissionRetryTimers.values()) clearTimeout(timer);
    this.tournamentManagerAdmissionRetryTimers.clear();
    this.tournamentManagerAdmissionRetryAttempts.clear();
    this.tournamentManagerRestartBackoffStore?.clear();
    /* Admission UUIDs are potential committed authority, not disposable retry
       bookkeeping. Keep them through the fixed-point admission drain; each
       uncertain result publishes an exact pending release, and the final
       shutdown certificate includes both maps. */

    // Stop services. Every shared-state producer is invoked before the first
    // await, so all lifecycle generations are fenced as one boundary. Their
    // promises are retained and checked before distributed ownership release.
    const firstProducerStops = beginOwnedProducerStops();
    const firstSupportingStops = [
      beginOwnedStop('RakeSpecGuard', stopRakeSpecGuard),
      beginOwnedStop('MaintenanceBreak', () => this.maintenanceBreak.stop()),
      beginOwnedStop('WeeklyPayoutPause', () => this.stopWeeklyPayout()),
    ];
    // If shutdown lands while the worker is still hydrating, begin its
    // cancellation before joining performStart(). No dealer can have been
    // admitted before worker READY, so this cannot interrupt a live hand. A
    // ready worker remains alive until every admitted dealer has drained below.
    const startingHorseDecisionStop =
      liveHorseDecisionWorkerStatus().phase === 'starting'
        ? beginOwnedStop('LiveHorseDecisionWorker', stopLiveHorseDecisionWorker)
        : null;
    const startingEquityWorkerStop =
      equityWorkerPoolStatus().phase === 'starting'
        ? beginOwnedStop('EquityWorkerPool', stopEquityWorkerPool)
        : null;
    this.tournamentMetrics.stop();
    this.spinMetrics.stop();
    this.horseFleetMetrics.stop();
    this.replicationMetrics.stop();
    if (this.breakTimer) {
      clearTimeout(this.breakTimer);
      this.breakTimer = null;
    }
    if (this.cutoverHourBreakTimer) {
      clearTimeout(this.cutoverHourBreakTimer);
      this.cutoverHourBreakTimer = null;
    }
    /**
     * Drop the maintenance break's TIMERS but deliberately NOT its row.
     *
     * This shutdown is, on the intended path, the restart the break exists to
     * cover. Clearing the row here would delete the break on the way out and
     * the engine that replaces us would deal instantly into a countdown that
     * is still running on every screen - the precise failure the persistence
     * was added to prevent. The row is cleared by whoever ends the break:
     * either the next engine when it reaches :00, or fn_maintenance_break_state
     * expiring it if no engine ever comes back.
     */
    if (this.feeReconcileTimer) {
      clearInterval(this.feeReconcileTimer);
      this.feeReconcileTimer = null;
    }
    if (this.leaseReapTimer) {
      clearInterval(this.leaseReapTimer);
      this.leaseReapTimer = null;
    }
    if (this.clockSkewTimer) {
      clearInterval(this.clockSkewTimer);
      this.clockSkewTimer = null;
    }

    // A signal may arrive while boot is suspended in leadership, cleanup,
    // rake verification, break restoration, or test-table readiness. The boot
    // generation checks after each await and returns without publishing new
    // services; joining it here makes that fact part of the ownership proof.
    if (this.startOperation) {
      await this.startOperation.catch((error) =>
        reportError(error, 'GameServer.start_failed_during_shutdown')
      );
    }
    markShutdownStep('join-boot');
    // Async starters may have crossed their own final await immediately before
    // observing the generation fence. Stop their timers again after the joined
    // boot so no boot continuation can re-arm a source behind shutdown.
    const supportingStopResults = await Promise.all([
      ...firstSupportingStops,
      beginOwnedStop('MaintenanceBreak', () => this.maintenanceBreak.stop()),
      beginOwnedStop('WeeklyPayoutPause', () => this.stopWeeklyPayout()),
      beginOwnedStop('RakeSpecGuard', stopRakeSpecGuard),
    ]);
    for (const result of supportingStopResults) {
      if (result.status !== 'rejected') continue;
      const error = new AggregateError(
        [result.reason],
        `${result.service} did not certify shutdown ownership`
      );
      reportError(error, 'GameServer.supporting_shutdown_failed', { service: result.service });
      ownershipFailures.push(error);
    }

    // A starter may have reached its last synchronous start call immediately
    // before observing GameServer's generation fence. Re-fence after the boot
    // promise is joined, and require both stop rounds to settle successfully.
    markShutdownStep('supporting-services');
    const producerStopResults = await Promise.all([
      ...firstProducerStops,
      ...beginOwnedProducerStops(),
    ]);
    markShutdownStep('producer-services');
    for (const result of producerStopResults) {
      if (result.status !== 'rejected') continue;
      const error = new AggregateError(
        [result.reason],
        `${result.service} did not certify shutdown ownership`
      );
      reportError(error, 'GameServer.producer_shutdown_failed', { service: result.service });
      ownershipFailures.push(error);
    }
    const externalOwnershipResult = await externalOwnershipCompletion;
    markShutdownStep('external-ownership-barrier');
    if (externalOwnershipResult.status === 'rejected') {
      ownershipFailures.push(externalOwnershipResult.reason);
    }

    await this.engineChangeFeed
      .stop()
      .catch((err) => reportError(err, 'GameServer.engine_change_feed_stop_failed'));
    if (this.tournamentManagerWakeChannel) {
      const wakeChannel = this.tournamentManagerWakeChannel;
      this.tournamentManagerWakeChannel = null;
      await Promise.resolve(supabase.removeChannel(wakeChannel)).catch((err) =>
        reportError(err, 'GameServer.tournament_manager_wake_channel_remove_failed')
      );
    }
    tournamentManagerWakeRealtimeConnected.set(0);
    if (this.tournamentBountyObligationChannel) {
      const bountyChannel = this.tournamentBountyObligationChannel;
      this.tournamentBountyObligationChannel = null;
      await Promise.resolve(supabase.removeChannel(bountyChannel)).catch((err) =>
        reportError(err, 'GameServer.tournament_bounty_channel_remove_failed')
      );
    }
    bountyRecoveryRealtimeConnected.set(0);
    if (this.bountyRecoveryDueTimer) {
      clearTimeout(this.bountyRecoveryDueTimer);
      this.bountyRecoveryDueTimer = null;
    }
    if (this.tournamentBountyReconnectTimer) {
      clearTimeout(this.tournamentBountyReconnectTimer);
      this.tournamentBountyReconnectTimer = null;
    }
    if (this.tournamentManagerWakeReconnectTimer) {
      clearTimeout(this.tournamentManagerWakeReconnectTimer);
      this.tournamentManagerWakeReconnectTimer = null;
    }
    if (this.tournamentManagerWakeDrainRetryTimer) {
      clearTimeout(this.tournamentManagerWakeDrainRetryTimer);
      this.tournamentManagerWakeDrainRetryTimer = null;
    }
    if (this.tournamentCapacityWakeRecheckTimer) {
      clearTimeout(this.tournamentCapacityWakeRecheckTimer);
      this.tournamentCapacityWakeRecheckTimer = null;
    }
    this.tournamentManagerWakeDrainRetryGeneration++;
    this.tournamentManagerWakeDrainRetryBackoffMs = 250;
    this.bountyRecoveryDueAt = 0;
    this.bountyRecoveryRequested = false;
    this.tournamentManagerWakeDrainRequested = false;

    this.clearTournamentBreakResumeTimers();

    // The three infinite discovery loops and every detached admission/repair
    // they launched are joined before the final dealer snapshot. Direct
    // HTTP/WS admissions have their own registry because they need not begin
    // inside discovery. Only after both sets reach a fixed point can shutdown
    // prove that no lease or engine will appear behind its back.
    markShutdownStep('realtime-channels');
    await this.drainOwnedLifecycleJobs();
    markShutdownStep('discovery-and-admission-drain');

    // This should add nothing after the generation fence and fixed-point
    // drains. Keep the union defensive and fence it synchronously so a future
    // admission site cannot silently escape the protocol.
    const tournamentManagers = [
      ...new Map([...tournamentManagersAtFence, ...this.tournamentEngines.entries()]).entries(),
    ];
    for (const [, manager] of tournamentManagers) manager.beginServerShutdownDrain();

    /**
     * C19 FIX (2026-08-20): drain in-flight hands, then stop everything at once.
     *
     * This used to stop engines one at a time, each awaiting its own teardown
     * (which now includes a snapshot flush). With 40 tables that is 40 serial
     * round trips inside a 20s shutdown budget, so the tail of the list was
     * routinely SIGKILLed rather than stopped — and every table still mid-hand
     * had that hand abandoned outright: cards dealt, chips committed, no
     * settlement.
     *
     * Now: ask every table to park AFTER its current hand (pauseAfterHand is
     * exactly that primitive — the deal loop only reaches the gate between
     * hands), wait a bounded window for them to arrive, then tear down in
     * parallel. A table that does not drain in time is stopped anyway, so
     * shutdown is still strictly bounded; the drain converts the common case
     * from "abandon ~40 hands" into "abandon none".
     */
    const DRAIN_BUDGET_MS = 12_000;
    const DRAIN_POLL_MS = 250;
    const engineTableIds = [...this.tableEngines.keys()];
    const engines = [...this.tableEngines.values()];
    const cashLeaseClaimsByTable = new Map(this.directTablePendingLeaseReleases);
    for (let index = 0; index < engines.length; index++) {
      const engine = engines[index];
      const authority = engine.getEngineLeaseAuthority();
      if (authority?.scope === 'cash' && authority.verified) {
        cashLeaseClaimsByTable.set(engineTableIds[index], authority.generation);
      }
    }
    const cashLeaseClaims = [...cashLeaseClaimsByTable].map(([tableId, leaseGeneration]) => ({
      tableId,
      leaseGeneration,
    }));
    if (engines.length > 0) {
      // Refresh the distributed fence immediately before the bounded drain.
      // Leadership renewal remains active until every manager and dealer is
      // stopped, so a standby cannot overlap this outgoing generation.
      await this.renewOwnedEngineLeaseProofs();
      for (const engine of engines) {
        try {
          // A drain is stopping the process: do not start another hand.
          engine.pauseAfterHand(DRAIN_BUDGET_MS, { beforeNextHand: true });
        } catch {
          /* a table that cannot be asked to pause is stopped below regardless */
        }
      }
      const drainDeadline = Date.now() + DRAIN_BUDGET_MS;
      let pending = engines.filter((e) => !e.isDrained()).length;
      while (pending > 0 && Date.now() < drainDeadline) {
        await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
        pending = engines.filter((e) => !e.isDrained()).length;
      }
      console.log(
        pending === 0
          ? `[GameServer] Drained all ${engines.length} table(s) between hands`
          : `[GameServer] Drain window elapsed with ${pending}/${engines.length} table(s) still mid-hand - stopping anyway`
      );
      // The drain itself can consume most of the lease stale window. Renew at
      // its far edge so teardown still owns the database fence it relies on.
      await this.renewOwnedEngineLeaseProofs();
    }
    markShutdownStep(`between-hands-drain (${engines.length} table engine(s))`);

    /* No heartbeat may race the final fence or exact release. End and join the
       shutdown-only renewal owner, then drain any lease-loss retirement it
       launched before taking authority away from the parked tables. */
    await this.stopShutdownOwnershipLeaseRenewal();
    await this.drainOwnedLifecycleJobs();
    markShutdownStep('final-lifecycle-drain');
    for (const [, manager] of tournamentManagers) manager.fenceForServerShutdown();

    // Stop every dealer and manager in parallel. Manager stop is invoked
    // through the identity-CAS owner so a stale teardown can never remove a
    // successor. A cleanup error is tolerable only after the engine proves its
    // process scheduler ownership has already been released.
    const engineStops = engines.map((engine) => engine.stop());
    const managerStopDurations: Array<[tournamentId: string, ms: number]> = [];
    const managerStops = tournamentManagers.map(([id, manager]) => {
      const managerStopStartedAt = Date.now();
      return this.stopTournamentManagerIfOwned(
        id,
        manager,
        'GameServer.shutdown_manager_stop_failed',
        false
      ).finally(() => managerStopDurations.push([id, Date.now() - managerStopStartedAt]));
    });
    const [engineStopResults, managerStopResults] = await Promise.all([
      Promise.allSettled(engineStops),
      Promise.allSettled(managerStops),
    ]);
    {
      const slowest = managerStopDurations
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([id, ms]) => `${id.slice(0, 8)}=${ms}ms`)
        .join(', ');
      markShutdownStep(
        `dealer-and-manager-stops (${engines.length} table engine(s), ${tournamentManagers.length} manager(s)${slowest ? `; slowest managers ${slowest}` : ''})`
      );
    }
    for (let index = 0; index < engines.length; index++) {
      const engine = engines[index];
      const tableId = engineTableIds[index];
      const result = engineStopResults[index];
      if (result.status === 'rejected') {
        if (!engine.hasReleasedProcessOwnership()) {
          ownershipFailures.push(result.reason);
          continue;
        }
        reportError(result.reason, 'GameServer.table_engine_stop_cleanup_failed', { tableId });
      }
      if (engine.hasUnretiredStoppedTimeBankCustody()) {
        ownershipFailures.push(
          new Error(`Table ${tableId} retained unconfirmed time-bank custody`)
        );
        continue;
      }
      if (this.tableEngines.get(tableId) === engine) {
        this.tableEngines.delete(tableId);
        this.releaseWeeklyPayout(engine);
      }
    }
    for (let index = 0; index < managerStopResults.length; index++) {
      const result = managerStopResults[index];
      const [tournamentId, manager] = tournamentManagers[index];
      if (result.status === 'rejected') {
        ownershipFailures.push(result.reason);
      } else if (result.value !== true && this.tournamentEngines.get(tournamentId) === manager) {
        ownershipFailures.push(
          new Error(`Tournament manager ${tournamentId} retained shutdown ownership`)
        );
      }
    }

    // No table can enqueue new compute after the dealer/manager drain. Abort
    // and join every remaining equity operation before distributed ownership
    // is released to a successor process.
    const equityWorkerStop = await (startingEquityWorkerStop ??
      beginOwnedStop('EquityWorkerPool', stopEquityWorkerPool));
    markShutdownStep('equity-worker-pool');
    if (equityWorkerStop.status === 'rejected') {
      const error = new AggregateError(
        [equityWorkerStop.reason],
        'EquityWorkerPool did not certify shutdown'
      );
      reportError(error, 'GameServer.equity_worker_pool_shutdown_failed');
      ownershipFailures.push(error);
    }

    // The worker FIFO can contain the last completed-hand observation or a
    // decision already accepted before its table was fenced. Dealers and
    // managers must stop first; then this drain flushes the worker-owned mind,
    // telemetry and solver clocks before any distributed lease is released.
    // Main-process execution counters can still arrive while dealers finish
    // their hands. Both Horse telemetry streams now flush after that drain.
    // Join them concurrently so their bounded RPC waits do not add in series.
    const [horseDecisionStop, horseExecutionTelemetryStop] = await Promise.all([
      startingHorseDecisionStop ??
        beginOwnedStop('LiveHorseDecisionWorker', stopLiveHorseDecisionWorker),
      beginOwnedStop('HorseExecutionTelemetry', stopBrainTelemetryFlush),
      // Per-Horse upgrade evidence: its bounded final write (15,000 ms at most) runs in this same
      // parallel slot, so it adds no serial shutdown time. It never rejects and owns no lease, so it
      // is not an ownership stop: unwritten evidence is reported, never a reason to hold the leases.
      stopHorseUpgradeEvidenceFlush(),
    ]);
    // The Horse error log closes its open minutes AFTER the decision workers have drained, so a fallback
    // taken during the drain is still a row, then waits at most 5,000 ms for the last writes (usually
    // none in flight). It never rejects and owns no lease: an unwritten row is logged, never a reason to
    // hold the leases.
    await stopHorseErrorLog();
    if (horseDecisionStop.status === 'rejected') {
      const error = new AggregateError(
        [horseDecisionStop.reason],
        'LiveHorseDecisionWorker did not certify shutdown ownership'
      );
      reportError(error, 'GameServer.horse_decision_worker_shutdown_failed');
      ownershipFailures.push(error);
    }
    if (horseExecutionTelemetryStop.status === 'rejected') {
      const error = new AggregateError(
        [horseExecutionTelemetryStop.reason],
        'HorseExecutionTelemetry did not confirm its final batch'
      );
      reportError(error, 'GameServer.horse_execution_telemetry_shutdown_failed');
      ownershipFailures.push(error);
    }
    markShutdownStep('horse-workers-and-telemetry');
    await this.handOutboxListener.stop();
    this.handOutboxMetrics.stop();
    await stopHandProjectionWorker();
    markShutdownStep('hand-outbox-and-projection');

    /**
     * Distributed ownership is released only after all code that can deal or
     * mutate a tournament has stopped. Releasing first created a 12-27 second
     * cross-container split-brain window during every normal deploy: the
     * standby could claim the same table while the outgoing engine was still
     * finishing a hand. Explicit release here keeps fast handoff without ever
     * trading correctness for it.
     */
    if (ownershipFailures.length > 0) {
      const error = new AggregateError(
        ownershipFailures,
        `GameServer shutdown retained ${ownershipFailures.length} process owner(s); distributed leases were not released`
      );
      reportError(error, 'GameServer.shutdown_ownership_not_released');
      throw error;
    }

    const cashRelease = await releaseTables(cashLeaseClaims);
    const distributedReleaseFailures: Error[] = [];
    if (cashRelease.status !== 'confirmed') {
      const error = new Error(
        `Shutdown cash lease release was not confirmed: ${cashRelease.reason} after ` +
          `${cashRelease.attempts} attempt(s): ${cashRelease.detail}`
      );
      distributedReleaseFailures.push(error);
      reportError(error, 'GameServer.shutdown_cash_lease_release_unconfirmed');
    }
    const tournamentLeaseClaims = new Map(this.tournamentManagerPendingLeaseReleases);
    for (const [tournamentId, manager] of tournamentManagers) {
      const leaseGeneration = manager.getTournamentLeaseGeneration();
      if (leaseGeneration) tournamentLeaseClaims.set(tournamentId, leaseGeneration);
    }
    const tournamentRelease = await releaseTournaments(
      [...tournamentLeaseClaims].map(([tournamentId, leaseGeneration]) => ({
        tournamentId,
        leaseGeneration,
      }))
    );
    if (tournamentRelease.status !== 'confirmed') {
      const error = new Error(
        `Shutdown tournament lease release was not confirmed: ${tournamentRelease.reason} after ` +
          `${tournamentRelease.attempts} attempt(s): ${tournamentRelease.detail}`
      );
      distributedReleaseFailures.push(error);
      reportError(error, 'GameServer.shutdown_tournament_lease_release_unconfirmed');
    }
    markShutdownStep('cash-and-tournament-lease-release');
    if (distributedReleaseFailures.length > 0) {
      const error = new AggregateError(
        distributedReleaseFailures,
        `GameServer shutdown could not prove ${distributedReleaseFailures.length} exact distributed lease release(s)`
      );
      reportError(error, 'GameServer.shutdown_distributed_release_unproven');
      /* Leadership deliberately remains held and no success line is emitted.
         A supervisor may terminate this failed-stop process, after which the
         30-second DB lease boundary remains the conservative handoff gate. */
      throw error;
    }
    this.directTablePendingLeaseReleases.clear();
    this.tournamentManagerPendingLeaseReleases.clear();
    this.directTableAdmissionLeaseGenerations.clear();
    this.tournamentManagerAdmissionLeaseGenerations.clear();
    stopLeadershipRenewal();
    await releaseLeadership();
    // Renewal is over once the leases are released; close its sessions.
    await stopLeaseHeartbeatSessions();
    await stopLightningFoldSession();
    await stopLightningLaneSession();
    markShutdownStep('leadership-release');

    // Phase 1.1 PR-5: no Supabase Realtime channels to clean up — engine
    // WebSocket server (EngineWebSocketServer.close()) handles its own
    // shutdown; TableStateHub has no channels to close.

    console.log('[GameServer] Shutdown complete.');
  }

  /**
   * Lightweight O(1)-ish liveness verdict for the loopback-only `/livez`
   * Docker HEALTHCHECK listener (incidents b87d2b52 / 7bf7a01f). Uses the
   * exact same `evaluateEngineLiveness` contract as `getStatus()` without
   * building the 168 KB `/health` telemetry payload, cloning worker state, or
   * reading `/proc`.
   */
  getLiveness(): { running: boolean; liveness: 'ok' | 'standby' | 'dead' } {
    const now = Date.now();
    const tables: Array<{
      dealable: number;
      paused: boolean;
      liveDecisionClock: boolean;
      msSinceProgress: number;
    }> = [];
    for (const engine of this.tableEngines.values()) {
      tables.push({
        dealable: engine.dealableCount(),
        paused: engine.isPausedByDesign(),
        liveDecisionClock: engine.hasLiveDecisionClock?.() === true,
        msSinceProgress: engine.msSinceProgress(),
      });
    }
    const livenessVerdict = evaluateEngineLiveness({
      isLeader: isLeader(),
      processUptimeMs: now - this.processStartedAt,
      discoveryLoopStalledMs: now - this.lastDiscoveryAttemptAt,
      discoveryStaleMs: now - this.lastDiscoveryOkAt,
      dbConfirmedDead: this.dealRateVerifier.snapshot().dbConfirmedDead,
      tables,
      ...(this.handoffSuccessorPhase
        ? { handoffSuccessorDealerReady: this.dealerPrerequisitesReady }
        : {}),
    });
    return {
      running: this.running,
      liveness: livenessVerdict.status,
    };
  }

  getStatus(livenessQuery?: PublicTableLivenessQuery) {
    const now = Date.now();
    const liveHorseDecision = liveHorseDecisionWorkerStatus();
    const equityWorkers = equityWorkerPoolStatus();
    // Per-table liveness first — everything below is aggregate telemetry that
    // cannot distinguish a dealing table from a frozen one.
    const tableLiveness = this.tableLivenessSnapshot(
      livenessQuery?.kind === 'tables' ? new Set(livenessQuery.tableIds) : undefined
    );
    const liveStalledTables = tableLiveness
      .filter((t) => !t.liveDecisionClock)
      .filter((t) => t.dealable >= 2 && !t.paused && t.msSinceProgress > 120_000)
      .map((t) => ({
        tableId: t.tableId,
        dealable: t.dealable,
        secsIdle: Math.round(t.msSinceProgress / 1000),
      }));
    /* A tournament table its manager has been failing to admit for over two
       minutes is stalled too, though it has no engine to sample between
       retries (2026-10-03, b290375a: 6.5 hours RUNNING, 0 hands,
       stalledTableCount 0). Counted here and named in the list, kept out of
       the liveness verdict below: identification only, it restarts nothing. */
    const liveStalledIds = new Set(liveStalledTables.map((t) => t.tableId));
    /* A HELD TABLE THAT NEVER LIFTS IS A STALLED TABLE (2026-11-06). A table
       held past its bound by a boundary, a table move or a never-started
       retained original is stalled, and named with its holder. See
       engine/heldTableStall.ts. Identification only, like the admission list
       below: kept out of the liveness verdict, it restarts nothing. */
    const heldStalledTables = this.heldStalledTables(liveStalledIds);
    for (const t of heldStalledTables) liveStalledIds.add(t.tableId);
    const stalledTables = [
      ...liveStalledTables,
      ...heldStalledTables,
      ...this.tournamentTablesFailingAdmission(now)
        .filter((t) => !liveStalledIds.has(t.tableId))
        .map((t) => ({
          tableId: t.tableId,
          dealable: 0,
          secsIdle: Math.round(t.msFailing / 1000),
          admission: 'failing' as const,
          refusal: t.refusal,
          stuckOn: t.stuckOn,
        })),
    ];
    // LIVENESS RACE FIX (2026-08-22): the per-table recovery chain (watchdog
    // Tier 1-3 -> killForRestart -> 180s zombie reaper -> discovery rebuild)
    // needs up to ~3 minutes end to end. Flipping the whole process 'dead' at
    // 120s meant Docker restarted the container — voiding every in-flight
    // hand on every healthy table — BEFORE the single wedged table's own
    // recovery had a chance to finish. Report stalls at 120s (visibility),
    // but only declare the process dead once a table has out-stalled the
    // entire in-process recovery chain.
    /**
     * ── A MINORITY STALL IS NOT A DEAD PROCESS (2026-09-05) ────────────────
     *
     * The fix above went half way. It moved the death threshold from 120s to
     * 300s so a wedged table's own recovery chain gets to finish first — but
     * it kept the SHAPE: one table out of hundreds still condemns the whole
     * process, and sp-autoheal then voids the in-flight hand on every other
     * table to fix that one.
     *
     * MEASURED IN PRODUCTION, 763 consecutive minutes on 2026-09-05, from
     * Prometheus rather than from reasoning:
     *
     *   poker_engine_liveness == 0 for 139 of 763 minutes   (18% of the day)
     *   of those 139, stalled tables > 0 in 136             (98%)
     *   of the 624 healthy minutes, stalled tables > 0 in 0 (0%)
     *   the MODAL stalled count during a dead minute:  1
     *
     * So the fleet was declared dead for a fifth of the day, essentially
     * always by a single table, while ~312 tables dealt normally. sp-autoheal
     * acted on it five times that day — 16:06, 16:42, 17:49, 18:26, 19:04 UTC
     * — every one an unannounced restart outside the :55 break, which §13
     * exists precisely to abolish, and every one voiding live hands (§10.5:
     * a horse's hand counts).
     *
     * It also broke deploys, which is how it was found: each bounce reset
     * uptime, the deploy pipeline read uptime as "we just restarted", and
     * coalesced. Production sat 3 commits behind for hours.
     *
     * THE RULE THIS FILE ALREADY ESTABLISHED, APPLIED ONE MORE TIME. Every
     * correction above it says the same thing in a different costume: a
     * signal may only kill the process when killing it costs less than
     * leaving it. `barrenLeaderDead` states the test outright — "we own ZERO
     * tables, so a restart voids no hand and drops no player". A stalled
     * minority fails that test by definition, and it has its own, cheaper
     * remedy: the per-table recovery chain (watchdog Tier 1-3 ->
     * killForRestart -> zombie reaper -> discovery rebuild) rebuilds exactly
     * the broken table without touching the other 311.
     *
     * So the process is dead only when the stall is the WHOLE fleet: every
     * dealable, unpaused table has out-stalled the recovery chain. Then a
     * restart voids nothing that was working, and it is the right answer.
     *
     * The other death signals are untouched and still cover the cases this
     * one no longer reaches: a wedged discovery loop (discoveryLoopDead), a
     * barren leader (barrenLeaderDead), and the database's own verdict that
     * no hands are being dealt at all (dealRate.dbConfirmedDead) — that last
     * one is the fleet-wide detector, asked of Postgres rather than of this
     * process's opinion of itself, and it is the correct home for "nothing is
     * dealing" precisely because it cannot be fooled by our own bookkeeping.
     */
    const discoveryStaleMs = now - this.lastDiscoveryOkAt;
    /**
     * ── A SLOW DATABASE IS NOT A DEAD PROCESS (2026-08-23) ──────────────────
     *
     * liveness used `discoveryStaleMs > 60_000`, and `lastDiscoveryOkAt` only
     * advances on a SUCCESSFUL rpc. So one minute of database trouble flipped
     * the whole process to 'dead' -> Docker healthcheck fails -> sp-autoheal
     * kills the container -> every in-flight hand on every table it owned is
     * voided. The engine was fine. The database was slow.
     *
     * Verified: `club-arena-engine-2` was marked unhealthy four times between
     * 05:35 and 05:43 UTC while running a healthcheck that connects perfectly,
     * so the probe was reaching the engine and being TOLD 'dead'.
     *
     * This is the same mistake as the dealing-loop watchdog in #281, one level
     * up, and it takes the same shape of fix: ask whether the loop is RUNNING
     * (`lastDiscoveryAttemptAt`), not whether its last answer was good.
     * Sustained RPC failure is still reported — see discoveryStaleMs below and
     * the fleet alarms — it simply no longer restarts a healthy container.
     */
    const discoveryLoopStalledMs = now - this.lastDiscoveryAttemptAt;
    /**
     * ── BOOTING IS NOT DEAD (2026-08-23) ────────────────────────────────────
     *
     * discoveryLoopStalledMs is measured from lastDiscoveryAttemptAt, which is
     * seeded at construction and then stamped by the discovery loop. But the
     * loop does not START until start() has finished cleanupStaleData, the
     * horse fleet and HorseMind hydration -- and on a busy database that can
     * take longer than 60s. During that window the engine reports 'dead' while
     * doing exactly what it is supposed to.
     *
     * OBSERVED LIVE, not theorised: on the 2026-08-23 leader/standby rollout
     * /health returned liveness 'dead' at ~60s uptime on a container that was
     * booting perfectly and reported 'ok' thirty seconds later.
     *
     * Docker separately gives the container a five-minute health grace. This
     * in-process grace keeps both /health and /metrics truthful during their
     * first three minutes even when read outside Docker.
     *
     * A boot that never finishes is still caught: the process either fails to
     * answer /health at all, or finishes and starts being judged normally.
     */
    // The one liveness signal not derived from this process's own beliefs.
    // deadStalledCount above is computed from msSinceProgress(), which
    // markProgress() sets about our own work; on 2026-08-22 that belief was
    // wrong for six hours and every layer above /health inherited it. This
    // asks the database instead. See services/DealRateVerifier.ts.
    const dealRate = this.dealRateVerifier.snapshot();

    /**
     * ── TABLE PROGRESS VETOES A DISCOVERY-STALL DEATH (2026-08-24) ─────────
     *
     * OBSERVED LIVE tonight: discoveryLoopStalledMs read 87s (one discovery
     * CYCLE blocked inside a slow database call, so no new attempt was
     * stamped) while 123 tables were active, 0 were stalled, and hand_history
     * showed a hand completing every second. liveness said 'dead' anyway —
     * inviting sp-autoheal to restart a demonstrably dealing engine and void
     * every one of those tables. A blocked discovery cycle pauses NEW table
     * adoption; it does not stop play. If any table made progress inside the
     * last 2 minutes the process cannot be dead, so a discovery stall alone
     * must not kill it.
     *
     * BOUNDED, because the opposite failure is real too: a discovery loop
     * wedged forever on a hung await would otherwise never be restarted while
     * horses keep tables "progressing" indefinitely. Past 15 minutes of no
     * discovery attempts the restart is the correct answer regardless.
     */
    /**
     * ── A BARREN LEADER IS DEAD, HOWEVER BUSY ITS LOOP LOOKS (2026-08-30) ───
     *
     * Every fix above moved liveness from "did discovery SUCCEED" to "is the
     * loop RUNNING", each time for a good reason: a slow database must not
     * kill an engine that is dealing. Correct — but it left a hole with no
     * detector in it. A discovery loop that ATTEMPTS every few seconds and
     * FAILS every single time is, to `discoveryLoopStalledMs`, perfectly
     * healthy: the attempt clock keeps getting stamped. So the process owns no
     * tables, deals no hands, reports liveness 'ok', and — because it is the
     * leader — holds the lease that would let a working instance take over.
     *
     * OBSERVED IN PRODUCTION 2026-08-30, the whole fleet dark for 20 minutes:
     *   role=leader status=ok uptime=175s activeTables=0 totalHandsDealt=0
     *   discoveryLoopStalledMs=4496      <- loop ticking, so "alive"
     *   discoveryStaleMs=101563          <- not one success in 101s
     * Nineteen RUNNING tournaments with ~3,000 seated players, zero hands.
     * Docker saw 'ok' and left it alone; the lease stayed held; it could only
     * be cleared by hand. `discoveryStaleMs` was RIGHT there in the payload and
     * nothing was allowed to read it, because reading it used to be the bug.
     *
     * So read it again — but only in the one state where it cannot be confused
     * with a slow database, and where acting on it costs nothing:
     *
     *   - the loop has not SUCCEEDED once in ten minutes, so this is not a
     *     blip and not an idle fleet (an idle fleet's discovery still SUCCEEDS
     *     and finds nothing, which keeps this clock at zero); and
     *   - we own ZERO tables, so a restart voids no hand and drops no player.
     *
     * That second clause is what makes this safe where its predecessors were
     * not: every regression above was harmful because it killed an engine with
     * live tables. This one is unreachable unless there is nothing to lose.
     */
    const livenessVerdict = evaluateEngineLiveness({
      isLeader: isLeader(),
      processUptimeMs: now - this.processStartedAt,
      discoveryLoopStalledMs,
      discoveryStaleMs,
      dbConfirmedDead: dealRate.dbConfirmedDead,
      tables: tableLiveness,
      // A rolling handoff successor runs no discovery; absent otherwise.
      ...(this.handoffSuccessorPhase
        ? { handoffSuccessorDealerReady: this.dealerPrerequisitesReady }
        : {}),
    });
    const { deadStalledCount, dealableTableCount, wholeFleetStalled, barrenLeaderDead } =
      livenessVerdict;

    let totalHands = 0;
    // FIX 153: Aggregate telemetry from all table engines for health endpoint
    const tableMetrics: any[] = [];
    for (const engine of this.tableEngines.values()) {
      totalHands += engine.getHandCount();
      const snapshot = engine.getTelemetrySnapshot();
      if (snapshot.tables.length > 0) {
        tableMetrics.push(...snapshot.tables);
      }
    }
    const avgHandDurationMs =
      tableMetrics.length > 0
        ? Math.round(
            tableMetrics.reduce((s, t) => s + t.avgHandDurationMs, 0) / tableMetrics.length
          )
        : 0;
    const avgHandsPerHour =
      tableMetrics.length > 0
        ? Math.round(tableMetrics.reduce((s, t) => s + t.handsPerHour, 0) / tableMetrics.length)
        : 0;
    // Bible V8 §9.1: Aggregate monotonic fleet action performance metrics
    const liveTelemetries: EngineTelemetry[] = [];
    for (const engine of this.tableEngines.values()) {
      if (engine.telemetry) {
        liveTelemetries.push(engine.telemetry);
      }
    }
    const performance = EngineTelemetry.aggregateFleetPerformance(liveTelemetries);
    let journalCatalogBytes: number | null = null;
    try {
      journalCatalogBytes = horseDecisionJournalHealth()?.catalogBytes ?? null;
    } catch {
      journalCatalogBytes = null;
    }
    const status = {
      // ── Phase 5.1.4: spec-compliant top-level fields (master plan §8.1.4)
      //   status: 'ok' while the dealer loop is running, 'degraded' otherwise
      //   version: git SHA baked in at build time (GIT_COMMIT_SHA env var)
      //   uptime: seconds since process start
      //   activeTables: live count (also duplicated below for back-compat)
      // ── LIVENESS (2026-08-15) ────────────────────────────────────────────
      // `status` reflects only whether the process booted. A table freeze is
      // invisible to it, which is why the 2026-08-15 incident was reported by a
      // player rather than by monitoring. `liveness` is the hard signal: it goes
      // 'dead' only when the entire dealable fleet has out-stalled its
      // five-minute recovery chain, discovery itself has stopped, the leader
      // is barren behind a stale discovery result, or the independent database
      // verifier confirms that the fleet has stopped dealing.
      // The Docker HEALTHCHECK reads this field, so a wedged process restarts
      // itself with no human involved.
      /**
       * 'standby' is deliberately its own value, read by two different
       * consumers that need different answers:
       *
       *   Caddy  active health check expects 2xx; the handler returns 503 for a
       *          standby, so it is marked down and traffic goes to the leader.
       *   Docker healthcheck exits non-zero only on 'dead', so a standby is
       *          NOT restarted -- it must stay alive to be able to take over.
       */
      liveness: livenessVerdict.status,
      /**
       * Independent evidence, reported whether or not it has reached a
       * verdict, so a fleet going quiet is visible BEFORE anything restarts.
       * `handsInWindow: null` means the database could not be asked — which is
       * explicitly NOT counted as silence.
       */
      /**
       * Independent evidence, reported whether or not it has reached a verdict.
       * `belowFloorChecks` is the canary: the deal-rate check stands down on a
       * tiny fleet, so a failure that also empties the fleet would silence it —
       * losing the floor is its own alarm.
       */
      dealRate,
      /**
       * Time since discovery last SUCCEEDED. High means the database is
       * struggling; it is reported for visibility but no longer flips
       * liveness, because it cannot distinguish a slow database from a dead
       * engine. `discoveryLoopStalledMs` can.
       */
      discoveryLoopStalledMs,
      /**
       * True when this leader owns no tables and discovery has not succeeded
       * for ten minutes — the barren-leader verdict above. Surfaced so the
       * reason a container was restarted is readable after the fact.
       */
      barrenLeaderDead,
      /**
       * C20 adoption budget. At ENGINE_START_BUDGET_MAX the database is coping;
       * lower means engine starts have been failing and the loop has throttled
       * itself. Pinned at the floor across several polls is the signal that the
       * database tier, not the engine, is the constraint.
       */
      engineStartBudget: this.engineStartBudget,
      /**
       * The same law for RUNNING tournament re-adoption, and how many resumes
       * discovery has in flight. Pinned at the floor means managers keep
       * losing their leases or failing to resume.
       */
      breakLastHandWait: this.breakLastHandWait ? { ...this.breakLastHandWait } : null,
      tournamentResumeBudget: this.tournamentResumeBudget,
      tournamentResumesInFlight: this.tournamentResumesInFlight.size,
      /**
       * RUNNING tournaments whose last resume came back without a manager and
       * that have not been adopted since, each on its cooldown (2026-09-11).
       * High while the budget is full and nothing is in flight is a head of
       * events that cannot resume.
       */
      tournamentResumesFailing: this.tournamentResumeCooldowns.size,
      /* Phase 6: committed Lightning hands whose post-commit envelope is still
         pending, as of the last count (startup or break announcement). Null
         until the first count. Detection only. */
      lightningPostCommitPending: pendingPostCommitObservation(),
      /* Managers that could not be stopped and still hold their slot, and the
         RUNNING tournaments nobody is dealing as a result. Before 2026-09-21
         the only hint either existed was that activeTournaments (472) quietly
         exceeded the lease rows (465), and nothing compared those two. */
      tournamentManagersQuarantined: this.tournamentManagerQuarantine?.size ?? 0,
      /* Decided events (one player or none left) the last decided sweep found
         held by a quarantined manager: unpaid until that manager retires.
         2026-09-28 (decidedRunningBoard.ts decidedOwnerAction). */
      decidedEventsHeldByQuarantine: this.decidedEventsHeldByQuarantine ?? 0,
      tournamentManagerQuarantineOldestMs:
        this.tournamentManagerQuarantine?.oldestAgeMs(Date.now()) ?? 0,
      quarantinedTournamentManagers:
        this.tournamentManagerQuarantine?.snapshot(Date.now()).slice(0, 20) ?? [],
      tournamentLease: tournamentLeaseDiagnostics(),
      /* What the hourly reaper deliberately KEPT because its event still holds
         unresolved F06 custody. Null means the reaper did not publish the
         counts, which is UNKNOWN and not zero (CLAUDE.md 10.86 rule 1). */
      leaseCustodyRetained: this.leaseCustodyRetention,
      leadership: leadershipDiagnostics(),
      stalledTableCount: stalledTables.length,
      // A retrying settlement can keep process liveness fresh forever. Publish
      // its continuous wait separately; one blockage must not withdraw routing
      // or restart every healthy table via the HTTP health probe.
      ...settlementHealthSnapshot(tableLiveness),
      /**
       * The numerator and denominator of the liveness verdict, published so
       * the verdict can be argued with from outside the process (2026-09-05).
       *
       * Before this, `poker_engine_liveness` went to 0 and there was no way to
       * ask WHY without shelling into the box: the answer turned out to be
       * "one table out of 312" on 136 of the 139 minutes it happened. A death
       * signal whose reason is not published is a death signal nobody can
       * audit, and this one was killing production five times a day.
       */
      deadStalledCount,
      dealableTableCount,
      wholeFleetStalled,
      // Horse Monte Carlo executes in the worker, so this canonical governor
      // must come from that core. Publishing the main-thread singleton here
      // made healthy isolation look like an idle horse solver even while its
      // FIFO was saturated.
      equityGovernor: liveHorseDecision.governor,
      // Still useful, but a different question: can the realtime table loop
      // service sockets, clocks, leases and state broadcasts without delay?
      mainEventLoopGovernor: equityGovernor.snapshot(),
      // Whole-process RSS and main-isolate memory, rounded to decimal MB,
      // enriched with non-heap RAM attribution (arrayBuffersMb, nonHeapRssMb,
      // decision worker V8 heaps) plus informational on-disk Horse journal catalog size.
      memory: buildMemoryHealthBreakdown(
        processMemoryHealth(),
        liveHorseDecision.workers,
        journalCatalogBytes
      ),
      // Phase 6: what the process is DOING about that memory (soft: no new
      // cash tables + journal ring bounded; hard: controlled hand-off).
      memoryGovernor: this.memoryGovernor?.health() ?? null,
      // The one process-wide FIFO that owns live HorseLogic state. Queue depth
      // and phase distinguish worker pressure/failure from main-loop pressure;
      // solver store counts prove the worker reached an authoritative READY.
      liveHorseDecision,
      // Horse river value alarm (2026-10-23): proof the per-hand audit is
      // running (handsAudited, riverActionsAudited) and whether it is firing.
      horseRiverValueAlarm: horseRiverValueAlarmSnapshot(),
      horseWatchcounters: peekBrainWatchcounters(),
      // Per-hand option receipt writes (2026-11-26): attempted, written, failed
      // and the last failure class, so a lost receipt is visible without a shell.
      // Pure counter read; it cannot throw.
      horseHandReceipts: horseHandReceiptsSnapshot(),
      horseUpgradeManifest: computeHorseUpgradeActivationManifest(),
      engineStartedAt: new Date(this.startTime).toISOString(),
      adaptiveJournalWorker: horseAdaptiveJournalWorker.status(),
      // HTTP and WebSocket handlers are reachable before the leader boot has
      // finished. This is the exact admission gate they await before any table
      // lookup, lease claim or dealer construction is allowed to begin.
      dealerPrerequisitesReady: this.dealerPrerequisitesReady,
      // Where this process's boot time went, phase by phase, measured from
      // process start (engine/bootPhases.ts). dealerReadyMs is the instant the
      // gate above opened; a cutover reads its own breakdown here.
      bootPhases: this.bootTimeline.snapshot(),
      // THE REST, MEASURED (Dan 2026-09-07): completion -> next deal, fleet-wide,
      // last ten minutes. `over` is the number that means the bookkeeping did
      // not fit inside the rest. See engine/NextHandGap.ts.
      nextHandGap: nextHandGap.snapshot(),
      cashNextHandStart: cashDealGap.snapshot(),
      eventDbBulkhead: eventDatabaseBulkhead.snapshot(),
      // Deploy drain gate reads this. A restart voids in-flight hands, so a
      // routine server/ push waits (or is explicitly forced) while real people
      // are seated. Horses are excluded — they do not care.
      humansSeatedTotal: tableLiveness.reduce((n, t) => n + t.humans, 0),
      // HANDS, NOT PEOPLE (2026-08-27). humansSeatedTotal drove the deploy
      // drain gate and counted only humans, so a horse's hand could be voided
      // by a restart while a human's could not. This counts tables actually
      // mid-hand, whoever is sitting at them, and is what the gate reads now.
      handsInFlightTotal: tableLiveness.filter(
        (t) => t.dealable >= 2 && !t.paused && (t.liveDecisionClock || t.msSinceProgress < 120_000)
      ).length,
      /**
       * THE RESTART GATE (Dan 2026-09-01).
       *
       * `maintenance.readyForRestart` is what auto-deploy-hetzner.yml waits
       * for now, in place of the old handsInFlightTotal drain. The difference
       * matters: the drain gate asked "is anybody mid-hand right now", which
       * is a moving target that a busy fleet never holds still for, and it
       * restarted on live tables the moment it timed out. This asks "has the
       * platform been formally stopped, told the players, and is there enough
       * break left to finish inside it" - a state the engine DECLARES rather
       * than a race the workflow observes.
       */
      maintenance: { ...this.maintenanceBreak.snapshot(), dbClockSkewMs: this.lastDbSkewMs },
      playerExperience: playerExperienceTelemetry.snapshot(now),
      weeklyPayout: (() => {
        const state = this.weeklyPayoutPause.snapshot();
        if (!state) return null;
        const { ownershipToken: _privateOwner, ...publicState } = state;
        return publicState;
      })(),
      // The stats pipeline: index lag, trigger gaps, the money repair cursor
      // and the last witness audit. null until the first read completes.
      stats: this.statsHealth.publish(),
      // Delivery failures remain inspectable even when the receiver or error reporting is unavailable.
      alertDelivery: engineAlertDeliveryHealth(),
      // THE CLUSTER CONTROLLER'S LAST PASS (2026-09-05). On 2026-09-04 its
      // latch stalled for eleven minutes with no log line; the only witness
      // was cash_cluster_events read by hand. `lastPassAt` ageing while the
      // leader is up is that stall, visible from outside the process. null
      // on a standby: the controller runs on the leader only.
      cluster: this.clusterController.isRunning ? clusterMetrics.healthSnapshot() : null,
      // ONE RAKE SPEC (R7): both checksums and whether they last agreed.
      // Informational: a drift alerts, it never holds a table.
      rakeSpec: rakeSpecDriftState(),
      cashRakePolicyVersion: 3,
      /* INVITE TO GAME HOLDS A PRIVATE SEAT (2026-11-22). The serving engine
         seats no horse into a game whose seats are held for invited friends
         and does not count a private held game as a board. The client offers
         the private game only when the engine it plays on says so: a hold an
         older engine cannot see would be filled by its horses. */
      privateGameHolds: 1,
      /* A SIT & GO HOLDS ITS FRIENDS' SEATS (2026-11-23). This engine's horse
         fill registers no horse into a Sit & Go seat held for an invited
         friend (registerHorses, privateGameHolds.ts). The client offers the
         Sit & Go hold only when the engine serving the tables says so: an
         engine that has only the Spin and Heads Up half would fill it. */
      privateSitAndGoHolds: 1,
      // Public liveness comes from the worker-owned store. The main thread no
      // longer hydrates a second solver artifact whose status could look healthy
      // while the live action path was empty or failed.
      solverPolicyArtifact: liveHorseDecision.solverPolicyArtifact,
      equityWorkerPool: equityWorkers,
      stalledTables: stalledTables.slice(0, 20),
      discoveryStaleMs,
      /* ── /health IS RENDERED ON THE AUTHORITATIVE EVENT LOOP (2026-09-11) ──
       *
       * This used to carry the WHOLE `tableLiveness` array. Measured on
       * engine-01 that evening: the body was 341 KB, of which this one field
       * was 362 KB of JSON before compaction - 98% of it - and rendering it
       * cost 106-183 ms on the single thread that runs every turn timer,
       * broadcast and horse decision round trip. Docker polls this endpoint
       * every twenty seconds, and so do the deploy gate and the supervisor.
       *
       * Live-table certification does need per-table progress. Explicit
       * requests now select at most 32 exact table IDs, or 32 tournament
       * tables in a required format/club scope, from this same snapshot.
       * The ordinary Docker/Caddy/deploy probe retains only the counts and
       * capped stalled-table list; it never serializes the whole fleet.
       */
      /* A sweep that refused to rebuild the whole fleet at once. Zero is the
         healthy value; a rising count is the hourly break boundary condemning
         everything, which is the fault this refusal exists to survive. */
      fleetWideZombieRefusals: this.fleetWideZombieRefusals,
      lastFleetWideZombieRefusalAt:
        this.lastFleetWideZombieRefusalAtMs === 0
          ? null
          : new Date(this.lastFleetWideZombieRefusalAtMs).toISOString(),
      tableLivenessSummary: {
        tables: tableLiveness.length,
        stalled: stalledTables.length,
        undealable: tableLiveness.filter((t) => t.dealable <= 0).length,
        maxMsSinceProgress: fleetStallMaxMs(tableLiveness),
        dealableSeats: tableLiveness.reduce((sum, t) => sum + t.dealable, 0),
        /* `stalled` above cannot see these: a tournament table whose engine was
           registered and never started reports dealable 0, and every stall
           filter requires 2+ dealable seats. See the long note beside the
           matching Prometheus gauges. Identification only. */
        tournamentTablesNotRunning: tableLiveness.filter((t) => t.isTournament && !t.running)
          .length,
        tournamentTablesNeverStarted: tableLiveness.filter(
          (t) => t.isTournament && !t.running && t.neverStarted
        ).length,
        neverStartedOldestSeconds: Math.round(
          tableLiveness
            .filter((t) => t.isTournament && !t.running && t.neverStarted)
            .reduce((max, t) => Math.max(max, t.msSinceLoopPhase), 0) / 1000
        ),
      },
      eventLoopDelay: snapshotEventLoopDelay(),
      ...(livenessQuery
        ? { tableLiveness: selectPublicTableLiveness(tableLiveness, livenessQuery) }
        : {}),
      // Optional calculator capacity may recover after initial readiness
      // without taking a healthy dealer out of routing. Startup, exhausted
      // cooldown, and shutdown remain non-routing states.
      status:
        this.running &&
        this.dealerPrerequisitesReady &&
        liveHorseDecision.phase === 'ready' &&
        equityWorkerPoolPreservesDealerLiveness(equityWorkers)
          ? 'ok'
          : 'degraded',
      version: ENGINE_RELEASE_IDENTITY.version,
      releaseSha: ENGINE_RELEASE_IDENTITY.releaseSha,
      // ── PROCESS IDENTITY (2026-08-16) ───────────────────────────────
      // On 2026-08-16 two engine containers served this hostname at once and
      // every field below `version` was ambiguous between them: /health said 15
      // tables, / said 0, /metrics said 0, and the database said 91. There was
      // no way to tell whether that was one flapping process or several, which
      // is why the incident took an hour to characterise. `instanceId` is
      // regenerated on every boot, so two answers carrying different ids prove
      // two processes, immediately and without host access.
      instanceId: INSTANCE_ID,
      // Present only with ENGINE_ROLLING_HANDOFF=on, so the body is unchanged
      // with the flag off.
      ...(this.rollingHandoff
        ? {
            rollingHandoff: {
              role: this.handoffSuccessorPhase ? 'handoff-successor' : 'serving',
              mode: this.rollingHandoff.getMode(),
              relay: this.handoffRelay?.stats() ?? null,
            },
          }
        : {}),
      pid: process.pid,
      // Split-brain evidence: tables this instance was refused, and who holds
      // them. Empty is the healthy state.
      lease: leaseDiagnostics(),
      // Existing fields preserved — clients reading `running` / aggregate
      // metrics keep working without change.
      running: this.running,
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      activeTables: this.tableEngines.size,
      activeTournaments: this.tournamentEngines.size,
      // Spin launches the atomic authority refused and the engine parked
      // (2026-09-10, tournament/spinLaunchParking.ts). Same numbers as the
      // poker_spin_launches_parked* gauges, plus the ids and reasons so the
      // operator reading /health can go straight to the row.
      spinLaunchParks: (() => {
        const m = spinLaunchParks.metrics(now);
        return {
          count: m.parked,
          terminal: m.terminal,
          oldestAgeMs: m.oldestAgeMs,
          parked: spinLaunchParks
            .snapshot(now)
            .slice(0, 20)
            .map((p) => ({
              tournamentId: p.tournamentId,
              reason: p.reason,
              kind: p.kind,
              strikes: p.strikes,
              parkedUntil: new Date(p.until).toISOString(),
              ageMs: now - p.since,
            })),
        };
      })(),
      totalHandsDealt: totalHands,
      telemetry: {
        avgHandDurationMs,
        avgHandsPerHour,
        tablesWithMetrics: tableMetrics.length,
      },
      // Bible V8 §9.1 Performance Instrumentation
      performance,
    };
    return {
      ...status,
      horseActionClampedSummary: summarizeHorseActionClamped(
        status.horseWatchcounters.poker_horse_action_clamped_total
      ),
      horseAuthoritySummary: summarizeHorseUpgradeAuthorities(status.horseUpgradeManifest),
    };
  }

  /**
   * Bible V8 §10.4: Aggregate Prometheus metrics from all table engines.
   * Returns Prometheus text exposition format for /metrics endpoint.
   */
  getPrometheusMetrics(): string {
    // ── ONE SERIES PER NAME (2026-09-07) ────────────────────────────────────
    // This used to call `engine.getPrometheusMetrics()` on every table engine
    // and concatenate, stripping only the `#` comments. Each engine's block
    // carries fourteen UNLABELLED global gauges, so a 272-table fleet emitted
    // 272 samples of `poker_active_tables` in a single scrape and Prometheus
    // kept exactly one of them: it answered 1 while 272 tables were dealing.
    // Every fleet-level alert rule was reading one arbitrary table. The full
    // measurement and the two alarms it broke are in the long note on
    // `EngineTelemetry.getPrometheusTableLines`.
    const allLines: string[] = [
      EngineTelemetry.renderFleetMetrics(
        (function* (engines) {
          for (const [, engine] of engines) yield engine.telemetry;
        })(this.tableEngines)
      ),
    ];
    // ── FREEZE OBSERVABILITY (2026-08-15) ────────────────────────────────
    // Before this, /metrics carried throughput (hands dealt, hands/hour) but
    // NOTHING that distinguishes a dealing table from a frozen one — and the
    // only alert that claimed to cover it, EngineDown, queried a job label
    // (`engine_pm2`) that does not exist in any scrape config, so it could
    // never fire. A table could sit dead for 18 minutes with every dashboard
    // green. These four gauges are what make a freeze alertable from outside
    // the process, independent of whether the engine can still report itself.
    const now = Date.now();
    const liveness = this.tableLivenessSnapshot();
    /* The per-table liveness lines this exposition will carry: a table that has
       stalled, and a table that cannot deal. Both capped, because a fleet-wide
       fault must not put the old 1,363-sample bill back on the event loop at
       the very moment the loop is the thing that is wrong. Sorted worst-first,
       so a truncated list is still the list you wanted. */
    /* A table below its deal minimum is waiting, not stalled: since 2026-09-16
       a quiet tournament table reads its roster on a growing pause of up to a
       minute (ServerTableEngineBase.WAIT_FOR_PLAYERS_MAX_POLL_MS), so its
       progress clock is expected to show tens of seconds. Only a table that
       could deal and did not is a stall, which is the definition the liveness
       verdict and the alerts already use. */
    const stalledSamples = liveness
      .filter(
        (t) => t.dealable >= 2 && !t.liveDecisionClock && t.msSinceProgress >= STALL_SAMPLE_FLOOR_MS
      )
      .sort((a, b) => b.msSinceProgress - a.msSinceProgress)
      .slice(0, PER_TABLE_LIVENESS_SAMPLE_CAP);
    const undealableSamples = liveness
      .filter((t) => t.dealable <= 0)
      .slice(0, PER_TABLE_LIVENESS_SAMPLE_CAP);
    const livenessVerdict = evaluateEngineLiveness({
      isLeader: isLeader(),
      processUptimeMs: now - this.processStartedAt,
      discoveryLoopStalledMs: now - this.lastDiscoveryAttemptAt,
      discoveryStaleMs: now - this.lastDiscoveryOkAt,
      dbConfirmedDead: this.dealRateVerifier.snapshot().dbConfirmedDead,
      tables: liveness,
      // A rolling handoff successor runs no discovery; absent otherwise.
      ...(this.handoffSuccessorPhase
        ? { handoffSuccessorDealerReady: this.dealerPrerequisitesReady }
        : {}),
    });
    const stalled = liveness.filter(
      (t) => t.dealable >= 2 && !t.paused && !t.liveDecisionClock && t.msSinceProgress > 120_000
    );
    const pausedCount = liveness.filter((t) => t.paused).length;
    const failingAdmission = this.tournamentTablesFailingAdmission(now);
    /**
     * ── THE TABLES NOBODY WAS COUNTING (2026-09-18) ───────────────────────
     *
     * A tournament table's engine is registered before it starts. If its start
     * chain fails, the engine stays in this map with `running === false` and
     * `dealable: 0` - and both readers that could act on it stand down:
     *
     *   - the zombie reaper below skips a tournament-owned engine that is not
     *     running, on purpose, because only its TournamentManager may replace
     *     that slot (see the comment there);
     *   - every stall filter requires `dealable >= 2`, and an engine that
     *     never started never loaded a seat to count.
     *
     * So the condition produced NO number anywhere: not in poker_stalled_tables,
     * not in deadStalledCount, not in the liveness verdict, not on /health.
     *
     * MEASURED 2026-09-18 17:08Z: 391 of 554 RUNNING tournaments had dealt no
     * hand for over thirty minutes, 239 of them for over six hours, across 567
     * tables the database showed with two or more seated funded players. Of 64
     * sampled, 54 had no engine at all and 9 of the other 10 were `not_started`
     * aged 1.4 to 5.9 hours. /health reported `stalled: 2`, `liveness: ok`.
     *
     * These three gauges decide NOTHING - they are not in the liveness verdict
     * and they kill nothing. They exist so an alert rule can see the condition
     * at all, which for at least ten days it could not.
     */
    const notRunning = liveness.filter((t) => t.isTournament && !t.running);
    const neverStarted = notRunning.filter((t) => t.neverStarted);
    const neverStartedOldestSeconds = Math.round(
      neverStarted.reduce((max, t) => Math.max(max, t.msSinceLoopPhase), 0) / 1000
    );
    /* One walk of the live engines + Lightning pools for the two horse gauges
       below. Counted here rather than from `liveness` because the seat rows
       carry the flag and the liveness snapshot does not. Lightning pool horses
       are included cleanly via `countHorseSeats` (read-only identification
       only, deduplicated against anchor engines, never throws). */
    const horseSeatCounts = countHorseSeats(this.tableEngines.values(), this.lightningRooms);
    const horseTablesByVariant = countHorseTablesByVariant(this.tableEngines.values());
    /**
     * 2026-09-05: the gauge below used `stalled.length === 0` — the 120s
     * VISIBILITY list — while getStatus() killed on the 300s list. Two
     * thresholds, one name, and the metric Prometheus alerted on was not the
     * one Docker acted on. Both now read the same rule, computed here from the
     * same snapshot: dead only when the WHOLE dealable fleet has out-stalled
     * the recovery chain. See the long note on `wholeFleetStalled` above.
     */
    const freeze: string[] = [
      ...settlementPrometheusLines(liveness),
      '# HELP poker_stalled_tables Tables with 2+ dealable seats, not paused by design, and no progress for 2 minutes',
      '# TYPE poker_stalled_tables gauge',
      `poker_stalled_tables ${stalled.length}`,
      '# HELP poker_dead_stalled_tables Tables that have out-stalled the whole per-table recovery chain (5 minutes)',
      '# TYPE poker_dead_stalled_tables gauge',
      `poker_dead_stalled_tables ${livenessVerdict.deadStalledCount}`,
      '# HELP poker_dealable_tables Tables with 2+ dealable seats and not paused by design - the denominator of the liveness verdict',
      '# TYPE poker_dealable_tables gauge',
      `poker_dealable_tables ${livenessVerdict.dealableTableCount}`,
      /* ── THE HORSES, AS NUMBERS AN ALERT CAN READ (Dan 2026-09-11) ────────
         "I SHOULD GET PUSH NOTIFICATIONS OR TEXT IF ANYTHING INSIDE THE
         HORSES IS FAILING OR THEY CAN'T PLAY."

         /metrics carried 2,978 poker_ series and not one of them said how
         many horses were playing. The fleet's own record is a database table
         (`ca_horse_fleet_heartbeat`) and no alert rule reads tables, so on
         2026-09-10 the floor fell from 33,343 horse hands an hour to 546
         over five hours and the only rule that fired was the generic deal
         rate, twice, into email. These three are the series the horse-fleet
         alert group is written against.

         Identification only (CLAUDE.md 10.5): they count, they decide
         nothing, and the same line publishes the human count beside them. */
      '# HELP poker_horses_seated Horses seated with chips across every live table and Lightning pool',
      '# TYPE poker_horses_seated gauge',
      `poker_horses_seated ${horseSeatCounts.horses}`,
      '# HELP poker_fleet_floor_target_tables Active America/Chicago hour designed minimum tables from fn_cash_hourly_table_range (fail-closed fallback 2)',
      '# TYPE poker_fleet_floor_target_tables gauge',
      `poker_fleet_floor_target_tables ${this.dealRateVerifier.snapshot().fleetFloorTargetTables}`,
      '# HELP poker_tables_with_horses Live tables holding at least one horse with chips',
      '# TYPE poker_tables_with_horses gauge',
      `poker_tables_with_horses ${horseSeatCounts.tables}`,
      /* Per ledger variant, so HorseBrainVariantSilent can tell a variant
         whose last table closed from one whose decisions are failing
         (production alert 376529). Seeded at zero for every variant. */
      '# HELP poker_tables_with_horses_by_variant Live tables holding at least one horse with chips, by policy-ledger variant',
      '# TYPE poker_tables_with_horses_by_variant gauge',
      ...Object.entries(horseTablesByVariant).map(
        ([variant, n]) => `poker_tables_with_horses_by_variant{variant="${variant}"} ${n}`
      ),
      '# HELP poker_horse_fleet_heartbeat_age_seconds Seconds since the horse fleet completed and recorded a seeding cycle; -1 before its first',
      '# TYPE poker_horse_fleet_heartbeat_age_seconds gauge',
      `poker_horse_fleet_heartbeat_age_seconds ${this.horseFleet.heartbeatAgeSeconds()}`,
      '# HELP poker_tournament_break_last_hand_wait_seconds Slowest tournament of the most recent break: seconds from the last-hand call until its tables had all finished and its countdown started; -1 before the first',
      '# TYPE poker_tournament_break_last_hand_wait_seconds gauge',
      `poker_tournament_break_last_hand_wait_seconds ${
        (this.breakLastHandWait?.maxMs ?? -1) < 0
          ? -1
          : Math.round(this.breakLastHandWait.maxMs / 100) / 10
      }`,
      '# HELP poker_paused_tables Tables paused on purpose (hand-for-hand/break) - excluded from stall detection',
      '# TYPE poker_paused_tables gauge',
      `poker_paused_tables ${pausedCount}`,
      /* Rises once per sweep that declined to rebuild the whole fleet. Zero is
         healthy. Anything else says a systemic pause made every dealable table
         cross the 180s line together - see the note at the sweep. */
      '# HELP poker_fleet_wide_zombie_refusals_total Sweeps that refused to condemn every table at once',
      '# TYPE poker_fleet_wide_zombie_refusals_total counter',
      `poker_fleet_wide_zombie_refusals_total ${this.fleetWideZombieRefusals}`,
      /* See the note where these are computed. A tournament table whose engine
         is registered but not running is invisible to every other gauge here:
         the reaper defers to its manager and the stall filters need dealable
         seats it never loaded. Identification only - neither figure kills
         anything, and neither is in the liveness verdict. */
      '# HELP poker_tournament_tables_not_running Tournament tables whose engine is registered but not running',
      '# TYPE poker_tournament_tables_not_running gauge',
      `poker_tournament_tables_not_running ${notRunning.length}`,
      '# HELP poker_tournament_tables_never_started Tournament tables whose dealing loop has never run once',
      '# TYPE poker_tournament_tables_never_started gauge',
      `poker_tournament_tables_never_started ${neverStarted.length}`,
      '# HELP poker_tournament_table_never_started_oldest_seconds Age of the oldest never-started tournament table engine',
      '# TYPE poker_tournament_table_never_started_oldest_seconds gauge',
      `poker_tournament_table_never_started_oldest_seconds ${neverStartedOldestSeconds}`,
      /* A tournament table its manager has failed to admit for over 120 s.
         Between retries it has no engine, so none of the gauges above can see
         it (2026-10-03, b290375a). Identification only. */
      '# HELP poker_tournament_tables_failing_admission Tournament tables their manager has failed to admit for over 2 minutes',
      '# TYPE poker_tournament_tables_failing_admission gauge',
      `poker_tournament_tables_failing_admission ${failingAdmission.length}`,
      '# HELP poker_tournament_table_failing_admission_oldest_seconds How long the oldest such table has been failing admission',
      '# TYPE poker_tournament_table_failing_admission_oldest_seconds gauge',
      `poker_tournament_table_failing_admission_oldest_seconds ${Math.round((failingAdmission[0]?.msFailing ?? 0) / 1000)}`,
      // The maintenance break, as numbers an alert rule can silence itself
      // with. `active` exists first and foremost so every fleet-level alarm
      // (deal rate, hands/min, fleet floor) can carry `unless
      // poker_maintenance_break_active == 1` instead of firing hourly about a
      // stop we scheduled on purpose.
      '# HELP poker_maintenance_break_active 1 while the scheduled :55 maintenance break is running',
      '# TYPE poker_maintenance_break_active gauge',
      `poker_maintenance_break_active ${this.maintenanceBreak.isActive() ? 1 : 0}`,
      '# HELP poker_maintenance_break_remaining_ms Milliseconds of break left; 0 outside a break',
      '# TYPE poker_maintenance_break_remaining_ms gauge',
      `poker_maintenance_break_remaining_ms ${this.maintenanceBreak.remainingMs()}`,
      '# HELP poker_maintenance_break_ready_for_restart 1 when every table is parked and the deploy may restart the engine',
      '# TYPE poker_maintenance_break_ready_for_restart gauge',
      `poker_maintenance_break_ready_for_restart ${this.maintenanceBreak.readyForRestart() ? 1 : 0}`,
      // WHY THE GATE IS SHUT (2026-09-18). ready_for_restart is one boolean
      // and on the night of 2026-09-17 it stayed 0 through five consecutive
      // breaks. Each time the only published number was the unparked COUNT,
      // and finding out which of the four conditions held it took the
      // database, the container log and the source. The breakdown is
      // published so the next break answers that in one scrape. Labels are
      // the fixed reason set, zero-seeded, so a rule can read any of them
      // before it has ever been the reason.
      '# HELP poker_maintenance_unparked_tables Tables the restart gate refuses, by reason (cards_in_air, accounting_unconfirmed, accounting_pending, bank_park_write_incomplete, f06_preparation_unresolved, f06_preparation_stuck, stopped_bank_custody_unwritten, stopped_bank_custody_unreadable, stopped_bank_custody_stuck, unknown)',
      '# TYPE poker_maintenance_unparked_tables gauge',
      ...(() => {
        const counts = (this.maintenanceBreak.snapshot().unparkedReasons ?? {}) as Record<
          string,
          number
        >;
        const reasons = [
          'cards_in_air',
          'accounting_unconfirmed',
          'accounting_pending',
          'bank_park_write_incomplete',
          /* Zero-seeded like the rest: a rule that reads these must be able to
             fire the first time either becomes the reason, not only after it
             already has. `f06_preparation_stuck` is the bounded case - a
             permit that outlived the gate and stopped holding every other
             table's restart certificate shut. */
          'f06_preparation_unresolved',
          'f06_preparation_stuck',
          /* The stopped-custody class, split into its two REFUSING outcomes on
             2026-09-25. It used to publish one name, stopped_bank_custody_
             unconfirmed, and it was never in this seed list at all - it only
             ever reached /metrics through the dynamic extension below, so no
             rule could read it before it had already wedged the fleet, which
             is how 137 tables held 8 consecutive breaks shut unnoticed.
             `unwritten` is a real bank not yet on disk; `unreadable` is an
             accounting outcome this process cannot yet ask about. Both refuse.
             See ServerTableEngineBase.maintenanceDurabilityReason. */
          'stopped_bank_custody_unwritten',
          'stopped_bank_custody_unreadable',
          /* The bounded case for this class, exactly as `f06_preparation_stuck`
             is for the other: a terminal engine's stopped bank that outlived
             STOPPED_CUSTODY_GATE_MS and stopped holding every other table's
             restart certificate shut. Zero-seeded for the same reason as the
             rest - a rule must be able to fire the FIRST time this becomes the
             reason. The retired name `stopped_bank_custody_unconfirmed` is
             deliberately absent: the census no longer emits it (see
             MaintenanceBreak.unparkedTables). */
          'stopped_bank_custody_stuck',
          'unknown',
        ];
        for (const reason of Object.keys(counts)) {
          if (!reasons.includes(reason)) reasons.push(reason);
        }
        return reasons.map(
          (reason) => `poker_maintenance_unparked_tables{reason="${reason}"} ${counts[reason] ?? 0}`
        );
      })(),
      /* THE ALARM THAT WAS MISSING (2026-09-19). Whether the restart gate ever
         opened is recorded per break in engine_maintenance_break_log, which no
         alert rule reads. Six consecutive shut breaks left production four and
         a half hours behind main with no route forward, and /health said `ok`
         the whole time - because every table was dealing. It was the RESTART
         that was impossible, not the poker. Zero is healthy; two in a row
         means the engine cannot be replaced at all. */
      '# HELP poker_maintenance_breaks_since_restart_certified Consecutive breaks that ended with no restart certificate',
      '# TYPE poker_maintenance_breaks_since_restart_certified gauge',
      `poker_maintenance_breaks_since_restart_certified ${
        (this.maintenanceBreak.snapshot().breaksSinceRestartCertified as number) ?? 0
      }`,
      /* How many scheduled maintenance breaks this engine takes per day (1
         daily, 8 three-hourly, 24 Phase1 hourly). EngineCannotBeReplaced reads
         it so its threshold means the same TIME, about two days of uncertified
         scheduled breaks, whatever the schedule (owner order 2026-11-21). */
      '# HELP poker_maintenance_scheduled_breaks_per_day Scheduled maintenance breaks per day under the serving schedule',
      '# TYPE poker_maintenance_scheduled_breaks_per_day gauge',
      `poker_maintenance_scheduled_breaks_per_day ${
        MAINTENANCE_FREQUENCY === 'three-hourly'
          ? 8
          : MAINTENANCE_FREQUENCY === 'phase1-hourly'
            ? 24
            : 1
      }`,
      '# HELP poker_db_clock_skew_ms Engine clock minus database clock, ms; 0 when unmeasured',
      '# TYPE poker_db_clock_skew_ms gauge',
      `poker_db_clock_skew_ms ${this.lastDbSkewMs ?? 0}`,
      '# HELP poker_discovery_stale_ms Milliseconds since the cash-table discovery loop last completed',
      '# TYPE poker_discovery_stale_ms gauge',
      `poker_discovery_stale_ms ${now - this.lastDiscoveryOkAt}`,
      '# HELP poker_discovery_loop_stalled_ms Milliseconds since the discovery loop last RAN (not since it last succeeded)',
      '# TYPE poker_discovery_loop_stalled_ms gauge',
      `poker_discovery_loop_stalled_ms ${now - this.lastDiscoveryAttemptAt}`,
      '# HELP poker_engine_liveness 1 unless the shared health verdict marks the leader dead from fleet stall, discovery failure or independently confirmed deal-rate silence; standby remains 1',
      '# TYPE poker_engine_liveness gauge',
      // Must match getStatus(): a slow database is not a dead process, so this
      // keys on whether the loop RAN, not on whether its last answer was good.
      // Alerting on poker_discovery_stale_ms is still correct and still wired;
      // it just must not be what declares the engine dead.
      //
      // 2026-08-30: the ONE exception, mirroring `barrenLeaderDead` in
      // getStatus(). A loop that runs and fails forever keeps the RAN clock
      // fresh, so with zero tables adopted this gauge reported a healthy
      // engine through twenty minutes of a completely dark fleet. Owning no
      // tables makes the ok-clock safe to read here: there is no in-flight
      // hand for a restart to void, which is the only reason it was banned.
      // 2026-09-05: `stalled.length === 0` here meant ONE table out of 312
      // reported the whole engine dead — and Docker acted on it, five times on
      // the day this was measured, every one an unannounced restart outside
      // the §13 break. It reads the same fleet-wide rule as getStatus() now.
      `poker_engine_liveness ${livenessVerdict.prometheusValue}`,
      /* ── A SCRAPE IS NOT A STALL (2026-09-11) ──────────────────────────
       *
       * These two were emitted for every table this process owns. Measured on
       * engine-01 that evening: 1,363 samples each, 2,726 of the 7,005 in a
       * 590 KB exposition that took 136-502 ms to BUILD - on the
       * authoritative event loop, every fifteen seconds, while that same loop
       * was already at 309 ms p50 and every turn timer, broadcast and horse
       * decision round trip was queued behind it.
       *
       * Nothing read them per table. The only consumer anywhere was
       * slo-rules.yml's `max(poker_table_ms_since_progress)`, which is now the
       * always-present fleet gauge below, and `poker_table_dealable_seats` had
       * no consumer at all.
       *
       * What survives per table is the part that is worth naming: a table that
       * has actually stalled, and a table that cannot deal. A healthy fleet
       * emits a handful of lines here; an unhealthy one emits exactly the
       * tables you would have gone looking for. The cap keeps a pathological
       * fleet from paying the old price all over again, and the two counters
       * beside it mean the truncation is never silent (CLAUDE.md 10.86).
       */
      '# HELP poker_fleet_table_stall_max_ms Milliseconds since the least-recently-progressed table that should be dealing (two or more dealable seats, not paused by design inside its bound) made progress',
      '# TYPE poker_fleet_table_stall_max_ms gauge',
      `poker_fleet_table_stall_max_ms ${fleetStallMaxMs(liveness)}`,
      '# HELP poker_fleet_tables_stalled Dealable tables (two or more seats that can be dealt) that have made no observable progress for at least 30s; a table below its deal minimum is waiting, not stalled',
      '# TYPE poker_fleet_tables_stalled gauge',
      `poker_fleet_tables_stalled ${liveness.filter((t) => t.dealable >= 2 && !t.liveDecisionClock && t.msSinceProgress >= STALL_SAMPLE_FLOOR_MS).length}`,
      '# HELP poker_fleet_dealable_seats Seats able to be dealt into, summed across every table',
      '# TYPE poker_fleet_dealable_seats gauge',
      `poker_fleet_dealable_seats ${liveness.reduce((sum, t) => sum + t.dealable, 0)}`,
      '# HELP poker_fleet_tables_undealable Tables with no seat that can be dealt into',
      '# TYPE poker_fleet_tables_undealable gauge',
      `poker_fleet_tables_undealable ${liveness.filter((t) => t.dealable <= 0).length}`,
      '# HELP poker_fleet_per_table_liveness_samples Per-table liveness samples this exposition carries',
      '# TYPE poker_fleet_per_table_liveness_samples gauge',
      `poker_fleet_per_table_liveness_samples ${stalledSamples.length + undealableSamples.length}`,
      '# HELP poker_table_ms_since_progress Milliseconds since this table last made observable progress (stalled tables only); paused="1" marks a table stopped on purpose by a pause authority (hand-for-hand, break, deal hold)',
      '# TYPE poker_table_ms_since_progress gauge',
      ...stalledSamples.map(
        // 2026-10-31: the database stall watch reads this per-table line and
        // cannot otherwise tell a hand-for-hand or break pause from a stall.
        (t) =>
          `poker_table_ms_since_progress{table_id="${t.tableId}",paused="${t.paused ? 1 : 0}"} ${t.msSinceProgress}`
      ),
      '# HELP poker_table_dealable_seats Seats able to be dealt into on this table (undealable tables only)',
      '# TYPE poker_table_dealable_seats gauge',
      ...undealableSamples.map(
        (t) => `poker_table_dealable_seats{table_id="${t.tableId}"} ${t.dealable}`
      ),
      // ── SPLIT-BRAIN (2026-08-16) ─────────────────────────────────
      // Every gauge above is per-process, so with two containers behind one
      // hostname Prometheus scrapes whichever the proxy picks and silently
      // averages two different realities. The instance label makes the series
      // distinct: two live `instance_id` values on this job IS the alert.
      '# HELP poker_engine_info Always 1. Labels identify the process answering this scrape.',
      '# TYPE poker_engine_info gauge',
      `poker_engine_info{instance_id="${INSTANCE_ID}",pid="${process.pid}",version="${ENGINE_RELEASE_IDENTITY.version}"} 1`,
      '# HELP poker_lease_conflicts Tables this instance was refused because another engine holds them',
      '# TYPE poker_lease_conflicts gauge',
      `poker_lease_conflicts ${leaseDiagnostics().conflictCount}`,
      // ── TOURNAMENT OBSERVABILITY (2026-08-31) ────────────────────────
      // Every gauge above this line is about TABLES. A tournament that never
      // started owns no table, so nothing above can see it — and that is the
      // single most player-visible tournament failure there is. These come
      // from the database because the database is the only thing that knows
      // what SHOULD exist. See services/TournamentMetrics.ts.
      // `owned` is the half the database cannot see and this process is the only
      // thing that knows: how many of those RUNNING events actually have a
      // manager here. Leadership and boot state are passed for the same reason -
      // a standby owns nothing legitimately, and a rule reading these series
      // from outside cannot tell that apart from an outage.
      ...tournamentStallExposure(
        liveness,
        new Map(this.heldStalledTables(new Set()).map((t) => [t.tableId, t.secsIdle * 1000]))
      ),
      ...this.tournamentMetrics.toPrometheus({
        owned: this.tournamentEngines.size,
        isLeader: isLeader(),
        stillBooting: livenessVerdict.stillBooting,
      }),
      // ── SPIN OBSERVABILITY (2026-08-31) ──────────────────────────────
      // The tournament gauges above count events. These test the one
      // EQUALITY the Spin format is sold on, and watch the punctuality of
      // the wheel that sells it. See services/SpinMetrics.ts.
      ...this.spinMetrics.toPrometheus(),
      // ── THE FLEET REPORTS WHAT IT CANNOT FINISH (2026-09-17) ──────────
      // Decided-but-unfinished tournaments, the horses committed to them,
      // fees the accounting cannot reconcile, settlement lane waiters and
      // database deadlocks. See services/HorseFleetMetrics.ts.
      ...this.horseFleetMetrics.toPrometheus(now),
      // ── PARKED SPIN LAUNCHES (2026-09-10) ────────────────────────────
      // A Spin whose draw the atomic authority refused for a terminal
      // reason is parked instead of retried every second
      // (tournament/spinLaunchParking.ts). Three paid seats are waiting on
      // every one of these, so the count and the age of the oldest are on
      // the scrape: an operator sees a parked Spin without reading logs.
      ...(() => {
        const parks = spinLaunchParks.metrics(now);
        return [
          '# HELP poker_spin_launches_parked Spin launches inside a park window right now because fn_spin_draw_and_settle_atomic refused the draw; each one holds three paid seats',
          '# TYPE poker_spin_launches_parked gauge',
          `poker_spin_launches_parked ${parks.parked}`,
          '# HELP poker_spin_launches_parked_terminal Of the parked launches, those refused for a reason only a data change can lift',
          '# TYPE poker_spin_launches_parked_terminal gauge',
          `poker_spin_launches_parked_terminal ${parks.terminal}`,
          '# HELP poker_spin_launch_park_oldest_age_ms Milliseconds since the longest-parked launch was first refused; 0 when nothing is parked',
          '# TYPE poker_spin_launch_park_oldest_age_ms gauge',
          `poker_spin_launch_park_oldest_age_ms ${parks.oldestAgeMs}`,
        ];
      })(),
      // ── SEAT-FIRST FILL PRE-CHECK (2026-09-10) ───────────────────────
      // How many fn_seat_horse_in_seat_first_game calls the fill loop made,
      // and how many the seat rows made unnecessary. That RPC takes the
      // platform-wide exclusive lock every hand settlement waits on, so a
      // skipped call is time off the hand path. Counted in the process because
      // three services drive the same top-up. See services/seatFirstPrecheckMetrics.ts.
      ...seatFirstPrecheckPrometheusLines(),
      // ── LOST DATABASE REPLIES (2026-11-05) ───────────────────────────
      // Supabase attempts that ended with no database answer, and the
      // self-retrying writes that recovered or ran out of attempts. Read by
      // DatabaseRepliesLost / DatabaseWriteRetriesExhausted. See
      // services/supabase/dbReplyMetrics.ts.
      ...dbReplyPrometheusLines(),
      // ── EVENT DATABASE BULKHEAD ──────────────────────────────────────
      // Per-event & fleet database concurrency protection (PR #11926). Read by
      // EventDbBulkheadSaturated / EventDbBulkheadOpen in alert-rules.yml.
      ...eventDbBulkheadPrometheusLines(),
      // ── TOURNAMENT GAP-BALANCE PARK & BOUNDARY-PLAN TELEMETRY ────────
      ...(() => {
        let parked = 0;
        let oldestMs = 0;
        for (const tm of this.tournamentEngines.values()) {
          const s = tm.getGapBalanceParkedSummary?.(now);
          if (!s) continue;
          parked += s.parked;
          if (s.oldestMs > oldestMs) oldestMs = s.oldestMs;
        }
        return gapBalancePrometheusLines({ parked, oldestMs });
      })(),
      // ── REPLICATION OBSERVABILITY (2026-09-04) ───────────────────────
      // How far behind the realtime replication slot is, in bytes, per slot.
      // See services/ReplicationMetrics.ts.
      ...this.replicationMetrics.toPrometheus(),
      // ── HAND PROJECTION WAKES (2026-09-10) ───────────────────────────
      // Which signal wakes the outbox drain. During the Realtime -> LISTEN
      // cutover, {source="listen"} must be >= {source="realtime"} and
      // listener_connected must read 1 before the table leaves the
      // publication. See services/supabase/handOutboxListener.ts.
      ...handProjectionWakesToPrometheus(),
      ...this.handOutboxListener.toPrometheus(),
      ...this.engineChangeFeed.toPrometheus(),
      // Which transport renews leases (2026-09-24). transport="shared" climbing
      // while ENGINE_PG_LISTEN_URL is set means the dedicated session is down.
      // See services/leaseHeartbeatSession.ts.
      ...leaseHeartbeatSessionsToPrometheus(),
      ...lightningFoldSessionToPrometheus(),
      ...lightningLaneToPrometheus(),
      ...this.handOutboxMetrics.toPrometheus(),
      // ── IS ANYBODY ACTUALLY PLAYING? (2026-09-04) ────────────────────
      //
      // THE BLIND SPOT THESE FILL. On 2026-09-03 a cron revoked Dan's session
      // every 15 minutes and no human could hold a table socket for 22 hours.
      // Every alert stayed green, and all of them were telling the truth: the
      // engine dealt 5,700 hands per ten minutes, liveness was 1, no table was
      // stalled. The fleet is horse-heavy, so `poker_active_players` read 6-8
      // throughout - its normal value. Nothing distinguished "the fleet is
      // busy" from "the fleet is busy and not one human is in it".
      //
      // THESE ARE DIAGNOSTIC GAUGES, AND DELIBERATELY NOT ALERTS. Measured
      // before writing any rule: across 14 days only 15 distinct hours saw a
      // human take a seat, and multi-DAY gaps are ordinary. So "zero humans
      // seated" is this platform's NORMAL state, and an alert on it would page
      // almost continuously and be muted within a day - the failure mode that
      // makes a monitor worse than none. The alertable signal for this class is
      // a FAILED ATTEMPT, which does not depend on how many people are online:
      // one player retrying produces it. That is
      // `poker_ws_auth_refused_total` and EngineRefusingSessions, above.
      //
      // What these are for is the question every incident starts with - "is
      // anyone actually playing right now?" - answered on the dashboard in one
      // glance instead of by reading /health by hand, which is how the
      // 2026-09-03 outage was eventually found.
      //
      // Horses lose nothing here (CLAUDE.md 10.5). These do not change what a
      // horse gets; they measure whether the human-only path - sign in, hold a
      // socket, take a seat - still works, which is the one path a horse never
      // exercises.
      '# HELP poker_humans_seated Human (non-horse) players currently seated across the fleet',
      '# TYPE poker_humans_seated gauge',
      `poker_humans_seated ${liveness.reduce((n, t) => n + t.humans, 0)}`,
      '# HELP poker_tables_with_humans Tables with at least one human seated',
      '# TYPE poker_tables_with_humans gauge',
      `poker_tables_with_humans ${liveness.filter((t) => t.humans > 0).length}`,
      // Deliberately NOT a "human hands dealt" counter. That would need new
      // monotonic state surviving table churn, and the question it answers -
      // "is the table this human is at actually dealing?" - is already
      // answered by poker_table_ms_since_progress above, per table, with no
      // state at all. HumansSeatedButNotDealt joins the two.
      '# HELP poker_human_tables_ms_since_progress_max Worst time-since-progress among tables with a human seated',
      '# TYPE poker_human_tables_ms_since_progress_max gauge',
      `poker_human_tables_ms_since_progress_max ${liveness
        .filter((t) => t.humans > 0 && !t.liveDecisionClock)
        .reduce((m, t) => Math.max(m, t.msSinceProgress), 0)}`,
      // ── AUTH REFUSALS (2026-09-04) ───────────────────────────────────
      // Every socket Dan opened was refused for 22 hours and nothing paged,
      // because a refused upgrade was not a number anywhere. Now it is.
      // See transport/wsHelpers.ts and EngineRefusingSessions in
      // infra/monitoring/alert-rules.yml.
      ...wsAuthRefusalPrometheusLines(),
      ...wsProtocolRefusalPrometheusLines(),
      ...wsTrustLimitPrometheusLines(),
      // ── ACTION LATENCY, ALWAYS ON (Realtime programme Phase 1, 2026-09-04)
      // The number that defines how a table feels, scraped for the first
      // time. Two series (audience=human|horse), never per table. See
      // observability/engineInstruments.ts and ActionLatency* in
      // infra/monitoring/alert-rules.yml.
      // THE CORE, READ AT SCRAPE TIME (2026-09-06). The governor's own
      // one-second timer keeps these fresh; this only copies the current
      // reading onto the gauges the scrape renders, so /metrics can never
      // show a number older than the last sample.
      ...(() => {
        const main = equityGovernor.snapshot();
        const worker = liveHorseDecisionWorkerStatus();
        const equityWorkers = equityWorkerPoolStatus();
        const workerGovernor = worker.governor;

        // Existing event-loop series retain their realtime-main-thread
        // meaning. The explicitly named companion series makes that ownership
        // impossible to confuse with the worker core.
        eventLoopDelayP50.set(Number.isFinite(main.p50Ms) ? main.p50Ms : 0);
        eventLoopDelayP99.set(Number.isFinite(main.p99Ms) ? main.p99Ms : 0);
        mainEventLoopGovernorScale.set(Number.isFinite(main.scale) ? main.scale : 1);
        mainEventLoopGovernorSamplerLateMs.set(
          Number.isFinite(main.timerLateMs) ? main.timerLateMs : 0
        );

        // These are the authoritative HorseLogic/Monte Carlo readings. Never
        // substitute the main-thread module singleton when the worker has not
        // sampled yet: absence is represented by worker_ready=0, not a fake
        // healthy scale.
        horseDecisionWorkerReady.set(worker.phase === 'ready' ? 1 : 0);
        horseDecisionWorkerQueueDepth.set(worker.queueDepth);
        horseDecisionWorkerExpiredJobs.set(worker.expiredJobs);
        horseDecisionWorkerRecoverableRequestErrors.set(worker.recoverableRequestErrors);
        horseDecisionWorkerActiveJobAgeMs.set(worker.activeJobAgeMs ?? 0);
        horseDecisionWorkerOldestQueuedAgeMs.set(worker.oldestQueuedAgeMs ?? 0);
        horseDecisionWorkerLastCompletionAgeMs.set(
          worker.lastCompletedAt === null ? -1 : Math.max(0, Date.now() - worker.lastCompletedAt)
        );
        horseDecisionWorkerLastComputeMs.set(worker.lastComputeMs ?? 0);
        horseDecisionWorkerEventLoopDelayP50.set(
          workerGovernor && Number.isFinite(workerGovernor.p50Ms) ? workerGovernor.p50Ms : 0
        );
        horseDecisionWorkerEventLoopDelayP99.set(
          workerGovernor && Number.isFinite(workerGovernor.p99Ms) ? workerGovernor.p99Ms : 0
        );
        equityGovernorScale.set(
          workerGovernor && Number.isFinite(workerGovernor.scale) ? workerGovernor.scale : 0
        );
        equityGovernorSamplerLateMs.set(
          workerGovernor && Number.isFinite(workerGovernor.timerLateMs)
            ? workerGovernor.timerLateMs
            : 0
        );
        equityWorkerPoolReady.set(equityWorkers.phase === 'ready' ? 1 : 0);
        equityWorkerPoolConfiguredWorkers.set(equityWorkers.configuredWorkers);
        equityWorkerPoolReadyWorkers.set(equityWorkers.readyWorkers);
        equityWorkerPoolBusyWorkers.set(equityWorkers.busyWorkers);
        equityWorkerPoolQueueDepth.set(equityWorkers.queueDepth);
        equityWorkerPoolOldestQueuedAgeMs.set(equityWorkers.oldestQueuedAgeMs);
        equityWorkerPoolLastCompletionAgeMs.set(equityWorkers.lastCompletionAgeMs ?? -1);
        return [];
      })(),
      ...alwaysOnPrometheusLines(),
      ...(() => {
        const manifest = computeHorseUpgradeActivationManifest();
        const sha = (manifest.sourceRevision ?? 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_');
        return [
          '# HELP process_start_time_seconds Start time of the engine process since unix epoch in seconds.',
          '# TYPE process_start_time_seconds gauge',
          `process_start_time_seconds ${Math.floor(this.startTime / 1000)}`,
          '# HELP poker_horse_upgrade_manifest_info Horse realtime decision upgrade activation manifest identity.',
          '# TYPE poker_horse_upgrade_manifest_info gauge',
          `poker_horse_upgrade_manifest_info{version="${manifest.version}",manifest_digest="${manifest.manifestDigest}",release_sha="${sha}"} 1`,
        ];
      })(),
      ...renderBrainWatchcountersPrometheus(),
      // ── WHAT THE PLAYER'S BROWSER SAW (Phase 2, 2026-09-05) ──────────
      // The client-side twin of poker_ws_auth_refused_total: that counts
      // sockets the server refused, these count sockets the client lost.
      // Per-user counting happens in the module; only bounded numbers reach
      // Prometheus. See observability/ClientConnectionEvents.ts.
      ...clientConnectionPrometheusLines(),
    ];

    // ── STATS PIPELINE (2026-09-04) ─────────────────────────────────────
    // Fleet-independent, so it rides with the freeze block: an empty fleet
    // still has a hand index that can fall behind.
    freeze.push(...this.statsHealth.prometheusLines());
    // Phase 6: pending post-commit obligations at the last count.
    freeze.push(...pendingPostCommitPrometheusLines());

    if (allLines.length === 0) {
      // Still emit freeze metrics: "no engines at all" is itself the loudest
      // possible signal, and returning a bare comment hid it.
      return freeze.join('\n') + '\n';
    }
    return allLines.join('\n') + '\n' + freeze.join('\n') + '\n';
  }

  /** Per-table liveness, shared by /health and /metrics. */
  /**
   * ═══ DRAIN: FINISH THE HANDS, THEN GO ═══
   *
   * Dan 2026-08-27: "TABLES ARE DESIGNED TO BE USED BY EVERYONE, EVERY HORSE
   * OR HUMAN PLAYER NEEDS TO BE TREATED 100% EXACTLY THE SAME."
   *
   * Restarting the engine mid-hand voids that hand. The only thing that ever
   * protected against it was the deploy workflow's drain gate, and that gate
   * counted HUMANS — it waited for humans to leave the table, and let a
   * horse's hand be voided without a second thought. Two things were wrong
   * with it:
   *
   *   1. It protected people rather than hands, which is the exclusion Dan
   *      banned. A hand in flight is a hand in flight.
   *   2. It waited for the wrong event. Waiting for a table to EMPTY can take
   *      forever (and with horses seated it never happens), so the gate would
   *      defer a deploy for hours and then give up and restart anyway — under
   *      seated players. Waiting for the current HAND to end takes about a
   *      minute and protects everyone.
   *
   * So the engine now drains itself, on EVERY restart path — deploy,
   * healthcheck kill, supervisor bounce — instead of relying on one CI job to
   * ask nicely first. pauseAfterHand() is the same mechanism synchronized
   * breaks and hand-for-hand already use: the table finishes the hand it is
   * playing and parks at the boundary.
   *
   * Bounded by design. A table stuck mid-hand must not hold the process open,
   * so this returns when the budget expires and the caller proceeds to stop()
   * regardless — a bounded wait that saves most hands beats an unbounded one
   * that risks SIGKILL mid-flush.
   */
  async drainHands(
    maxWaitMs = 8000
  ): Promise<{ drained: number; total: number; timedOut: boolean }> {
    const engines = [...this.enginesIncludingMixedF06Custody()].map(([, engine]) => engine);
    const total = engines.length + this.mixedF06PreparationBlockers().length;
    if (total === 0) return { drained: 0, total: 0, timedOut: false };

    for (const engine of engines) {
      try {
        engine.pauseAfterHand();
      } catch {
        /* a table that refuses to pause must not stop the others draining */
      }
    }

    const deadline = Date.now() + Math.max(maxWaitMs, 0);
    const atBoundary = (e: (typeof engines)[number]): boolean => {
      try {
        /* A STOPPED ENGINE IS NOT A DRAINED ONE WHILE ITS MONEY IS STILL
           MOVING. The stopped-engine shortcut below stood alone until
           2026-09-06, so the
           moment the dealing loop exited the table counted as parked - even
           with postHandTasks (settlement, rake record, hand history) still
           writing. The drain then reported "N/N parked", the process exited,
           and whatever had not been written was not written. At :55 every
           hour. */
        if (e.hasUnresolvedF06Preparation?.()) return false;
        if (e.hasSettlementInFlight()) return false;
        return e.isWaitingForHandForHand() || e.isPausedByDesign() || !e.isRunning();
      } catch {
        return true; // unreadable: do not let it hold the drain open
      }
    };

    let drained = engines.filter(atBoundary).length;
    while (drained < total && Date.now() < deadline) {
      await this.sleep(250);
      drained = engines.filter(atBoundary).length;
    }

    const timedOut = drained < total;
    console.log(
      `[GameServer] Drain: ${drained}/${total} table(s) parked at a hand boundary` +
        (timedOut ? ' - budget expired, stopping anyway' : '')
    );
    return { drained, total, timedOut };
  }

  /**
   * True while any tournament manager is failing to admit this table: it has a
   * seated field and no engine, so a viewer is told the table is paused rather
   * than that it does not exist (A PAUSED TABLE SAYS SO, 2026-10-15). No
   * threshold: a table that is failing right now is paused right now.
   */
  isTournamentTablePaused(tableId: string): boolean {
    for (const manager of this.tournamentEngines.values()) {
      if ((manager.getTablesFailingAdmission?.() ?? []).some((t) => t.tableId === tableId)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Tournament tables a manager has been failing to admit for longer than the
   * 120 s stall threshold, oldest first. Between retries such a table has no
   * engine, so tableLivenessSnapshot() cannot see it.
   */
  /** Seated tables held past their bound by a non-scheduled owner. See engine/heldTableStall.ts. */
  private heldStalledTables(exclude: ReadonlySet<string>): Array<{
    tableId: string;
    dealable: number;
    secsIdle: number;
    reason: HeldTableStall['reason'];
    heldBy: string[];
    blockingPeers?: Array<{ tableId: string; loopPhase: string; secsSinceProgress: number }>;
  }> {
    const out: Array<{
      tableId: string;
      dealable: number;
      secsIdle: number;
      reason: HeldTableStall['reason'];
      heldBy: string[];
      blockingPeers?: Array<{ tableId: string; loopPhase: string; secsSinceProgress: number }>;
    }> = [];
    for (const [tableId, engine] of this.tableEngines) {
      if (exclude.has(tableId)) continue;
      try {
        const stall = classifyHeldStall({
          seated: engine.seatedCount(),
          paused: engine.isPausedByDesign(),
          msPaused: engine.msPaused(),
          msSinceProgress: engine.msSinceProgress(),
          owners: engine.describePauseOwners?.() ?? [],
          heldOriginal: engine.isPreparedOriginalHeldAtPauseGate?.() === true,
        });
        if (!stall) continue;
        const entry: {
          tableId: string;
          dealable: number;
          secsIdle: number;
          reason: HeldTableStall['reason'];
          heldBy: string[];
          blockingPeers?: Array<{ tableId: string; loopPhase: string; secsSinceProgress: number }>;
        } = {
          tableId,
          dealable: engine.dealableCount(),
          secsIdle: Math.round(stall.msHeld / 1000),
          reason: stall.reason,
          heldBy: stall.heldBy,
        };
        // Overlong boundary hold diagnostic (>= 90 s): name the active peer
        // tables in the same tournament so operators immediately see which
        // table is holding up hand_for_hand or tournament_move synchronization.
        const tournamentId = engine.getTournamentId?.();
        if (
          tournamentId &&
          stall.msHeld >= 90_000 &&
          (stall.heldBy.includes('hand_for_hand') || stall.heldBy.includes('tournament_move'))
        ) {
          const peers: Array<{ tableId: string; loopPhase: string; secsSinceProgress: number }> =
            [];
          for (const [peerId, peerEngine] of this.tableEngines) {
            if (peerId === tableId) continue;
            if (peerEngine.getTournamentId?.() !== tournamentId) continue;
            if (peerEngine.isPausedByDesign()) continue;
            peers.push({
              tableId: peerId,
              loopPhase: peerEngine.getLoopPhase?.() ?? 'unknown',
              secsSinceProgress: Math.round(peerEngine.msSinceProgress() / 1000),
            });
          }
          if (peers.length > 0) {
            entry.blockingPeers = peers
              .sort((a, b) => b.secsSinceProgress - a.secsSinceProgress)
              .slice(0, 3);
          }
        }
        out.push(entry);
      } catch {
        // An engine that cannot be read is not named here; the reapers own it.
      }
    }
    return out.sort((x, y) => y.secsIdle - x.secsIdle);
  }

  private tournamentTablesFailingAdmission(now: number): Array<{
    tableId: string;
    msFailing: number;
    refusal: string | null;
    stuckOn: { code: string; count: number } | null;
  }> {
    const failing: Array<{
      tableId: string;
      msFailing: number;
      refusal: string | null;
      stuckOn: { code: string; count: number } | null;
    }> = [];
    for (const manager of this.tournamentEngines.values()) {
      const refusals = new Map(
        (manager.getTableAdmissionRefusals?.() ?? []).map((r) => [r.tableId, r.refusal])
      );
      for (const table of manager.getTablesFailingAdmission?.(now) ?? []) {
        if (table.msFailing <= 120_000) continue;
        // The refusal this table is stuck on and how many times it was met
        // (A STALLED TABLE PAGES ITS REAL REFUSAL, 2026-10-25).
        const streak = manager.getTableAdmissionRefusalStreak?.(table.tableId) ?? null;
        failing.push({
          ...table,
          refusal: refusals.get(table.tableId) ?? null,
          stuckOn: streak ? { code: streak.code, count: streak.count } : null,
        });
      }
    }
    return failing.sort((x, y) => y.msFailing - x.msFailing);
  }

  private tableLivenessSnapshot(timingTableIds?: ReadonlySet<string>) {
    const tournamentDescriptorByTableId = new Map<
      string,
      { gameFormat: 'mtt' | 'spin' | 'sng'; clubId: string | null; satellite: boolean }
    >();
    for (const manager of this.tournamentEngines.values()) {
      const gameFormat = manager.getPublicLiveTableFormat();
      if (!gameFormat) continue;
      const clubId = manager.getPublicLiveTableClubId();
      const satellite = manager.hasSatelliteTarget();
      for (const tableId of manager.getTableIds()) {
        tournamentDescriptorByTableId.set(tableId, { gameFormat, clubId, satellite });
      }
    }

    return [...this.tableEngines].map(([id, engine]) => {
      const tournament = tournamentDescriptorByTableId.get(id);
      return {
        tableId: id,
        // Public category and club scope only. The manager's row and lease
        // generation never enter /health; null makes an incomplete tournament
        // admission visible instead of guessing and letting the certificate
        // select a table its isolated account cannot observe.
        gameFormat: tournament?.gameFormat ?? (engine.isTournament() ? null : ('cash' as const)),
        clubId: tournament?.clubId ?? null,
        satellite: tournament?.satellite ?? false,
        seated: engine.seatedCount(),
        dealable: engine.dealableCount(),
        humans: engine.humansSeated(),
        handCount: engine.getHandCount(),
        msSinceProgress: engine.msSinceProgress(),
        settlementAgeMs: engine.settlementAgeMs(),
        // 2026-08-22: where the dealing loop actually is, e.g. `load_seats+96s`.
        // /health could say a table had made no progress for 96 seconds but not
        // what it was doing for those 96 seconds, so a fleet-wide stall showed up
        // as ninety identical unexplained numbers. This is the missing half.
        loopPhase: engine.describeLoopPhase(),
        // Allocate a trace snapshot only for an explicitly requested table.
        ...(timingTableIds?.has(id)
          ? { postHandTiming: engine.postHandTimingSnapshot?.() ?? null }
          : {}),
        paused: engine.isPausedByDesign(),
        liveDecisionClock: engine.hasLiveDecisionClock?.() === true,
        // Registered, and never started once. See hasNeverStarted() on the
        // engine base for why this could not be inferred from the fields
        // above: such a table reports dealable 0, so it is outside every
        // stall filter rather than merely under a threshold.
        running: engine.isRunning(),
        neverStarted: engine.hasNeverStarted(),
        msSinceLoopPhase: engine.msSinceLoopPhase(),
        isTournament: engine.isTournament(),
      };
    });
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // SYNCHRONIZED BREAKS — All MTTs/XMTTs pause at the top of every hour
  // ═════════════════════════════════════════════════════════════════════════════

  private scheduleSynchronizedBreaks(): void {
    /**
     * Dan 2026-08-19: "BREAKS START AT THE 55 MINUTE MARK OF EVERY HOUR AND
     * LAST FOR 5 MINUTES." So the break window is :55 → :00, and play resumes
     * exactly on the hour. This previously fired at the TOP of the hour
     * (:00 → :05), which put the break at the wrong end of the hour.
     *
     * Verified broken on production before this change: with two MTTs running
     * and a stable engine, MTT hands ran straight through 04:00 (03:59=17,
     * 04:00=12, 04:01=1, 04:02=10) — and through 01:00, 02:00 and 03:00 too.
     */
    const now = new Date();
    const nextBreak = new Date(now);
    // The shared hourly boundary uses UTC, including repeated DST hours.
    nextBreak.setUTCMinutes(GameServer.BREAK_START_MINUTE, 0, 0);
    // Already past :55 this hour — go to :55 of the next hour.
    if (nextBreak.getTime() <= now.getTime()) {
      nextBreak.setUTCHours(nextBreak.getUTCHours() + 1);
    }
    const msUntilNextBreak = nextBreak.getTime() - now.getTime();

    console.log(
      `[GameServer] Synchronized break scheduled in ${Math.round(msUntilNextBreak / 60000)} minutes (:${GameServer.BREAK_START_MINUTE} of the hour, ${GameServer.BREAK_DURATION_MS / 60000} min long)`
    );

    /**
     * BREAKS STAY ON :55, THEY DO NOT DRIFT OFF IT (2026-08-23).
     *
     * This used to fire once at :55 and then hand the cadence to
     * `setInterval(..., 60 * 60 * 1000)`. A setInterval is not a clock: it
     * measures an hour from the moment the previous tick was DISPATCHED, and a
     * tick the event loop could not run on time is simply late — the lateness
     * is never given back. Every long GC pause, every synchronous Supabase
     * burst, every second the loop spent settling a hand pushed the next break
     * further past :55 than the last one, permanently, and the error
     * accumulated for as long as the process stayed up. On a box that had been
     * up for days the "synchronized" break was landing well off the mark for
     * every tournament at once — which is the whole complaint, because :55 is
     * the entire point of the rule.
     *
     * The break is a WALL-CLOCK event, so it is re-armed against the wall
     * clock after every firing: the next :55 is recomputed from Date.now()
     * each time. Drift cannot accumulate because nothing is measured relative
     * to the previous tick, and it self-corrects across a system clock change,
     * which an interval cannot do.
     *
     * triggerSynchronizedBreak is deliberately not awaited — it runs for the
     * length of the break (last-hand wait, then five minutes) and the next
     * arming must not wait on it.
     */
    this.breakTimer = setTimeout(() => {
      if (!this.running) return;
      this.callSynchronizedBreak('GameServer.synchronized_break_failed');
      // Re-arm from the wall clock, never from this moment.
      this.scheduleSynchronizedBreaks();
    }, msUntilNextBreak);
  }

  /**
   * ONE PAUSE IN A CUTOVER HOUR, NOT TWO (2026-12-06).
   *
   * In an hour whose scheduled maintenance break starts within one tournament
   * break of :55 (the three-hourly cutover at 01, 04, 07, 10, 13, 16, 19 and
   * 22 Chicago), the tournament's last hand is called WITH the maintenance
   * last hand, so its break is the maintenance window. Calling it at :55 made
   * the tournament break run :55 to :05 (tournamentBreakEndsAt ends it with
   * the maintenance break): measured 2026-12-06, every MTT dealt its last hand
   * by 12:58 Chicago and dealt again at 13:05:01, ten minutes of pause. Every
   * other hour still calls it at :55. See tournament/cutoverHourBreak.ts.
   */
  private callSynchronizedBreak(errorLabel: string): void {
    const now = Date.now();
    const callAt = synchronizedBreakCallAt(
      now,
      this.maintenanceBreak.msUntilNextLastHand(),
      GameServer.BREAK_DURATION_MS
    );
    if (callAt <= now) {
      this.launchServerLifecycleJob(this.triggerSynchronizedBreak(), errorLabel);
      return;
    }
    console.log(
      `[GameServer] Cutover hour: tournament last hand called with the maintenance last hand at ${new Date(
        callAt
      ).toISOString()} - one pause, not two`
    );
    if (this.cutoverHourBreakTimer) clearTimeout(this.cutoverHourBreakTimer);
    this.cutoverHourBreakTimer = setTimeout(() => {
      this.cutoverHourBreakTimer = null;
      if (!this.running) return;
      this.launchServerLifecycleJob(this.triggerSynchronizedBreak(), errorLabel);
    }, callAt - now);
  }

  /**
   * A5: every 5 minutes, complete any jackpot payout claim the live payout could
   * not land; every hour, run the read-only money audits.
   *
   * The payout RPC is idempotent on (pool, table, hand), so a cycle that overlaps
   * a claim which has since been paid resolves it as a no-op rather than paying
   * twice. `running` is re-checked inside the tick so a shutdown mid-cycle cannot
   * start new work.
   *
   * NOTHING HERE RE-DRIVES OR RE-QUEUES A FEE (2026-09-22). The rake and BBJ drop
   * of an accepted hand are carried by its post-commit envelope, which the only
   * hand door refuses to commit without, and banked in one transaction. The
   * hourly restart-orphan re-queue and the hourly BBJ self-heal that used to run
   * here compensated for the split write the envelope removed, and the re-queue
   * raced a late envelope with an equal-split claim. See FeeReconciler.ts.
   */
  private startFeeReconciler(): void {
    const FEE_RECONCILE_INTERVAL_MS = 5 * 60 * 1000;
    // Only alarm on drift once an hour; the reconciler runs 12x more often than
    // that and a standing drift would otherwise page twelve times per hour.
    const DRIFT_EVERY_N_CYCLES = 12;
    let cycle = 0;

    const tick = async () => {
      if (!this.running) return;
      // THE FREEZE (Dan 2026-09-01): re-driving failed fees is chip movement.
      // Every operation here is idempotent and durable-queued, so a skipped
      // cycle is picked up whole by the next one, five minutes after the thaw
      // at the latest.
      if (isMaintenanceFrozen()) return;
      try {
        const summary = await reconcilePendingFees();
        if (summary.scanned > 0) {
          console.log(
            `[FeeReconciler] scanned ${summary.scanned}, resolved ${summary.resolved}, ` +
              `still failing ${summary.stillFailing}, exhausted ${summary.exhausted}` +
              /* A jackpot deferred by the break is neither resolved nor still
                 failing, and a row that leaves no trace in this line reads as
                 a row that was never there. */
              (summary.deferredFrozen > 0
                ? `, deferred for the break ${summary.deferredFrozen}`
                : '')
          );
        }
      } catch (err) {
        reportError(err, 'GameServer.fee_reconcile_failed');
      }
      if (cycle % DRIFT_EVERY_N_CYCLES === 0) {
        try {
          // Read-only: reports BBJ ledger drift, never repairs it.
          await auditBBJDrift(1);
          // Weighted contributed rake (Dan 2026-08-29): invariant 4/9 watchdog
          // — every WEIGHTED_CONTRIBUTED hand's per-player rake_attributions
          // must sum exactly to the rake collected. Files a critical
          // financial_alert per drift window; never silently repairs.
          await auditRakeAttributionDrift(24);
          // Satellite conservation (2026-08-30 audit): every completed
          // satellite must have paid its winners (seat or cash, never
          // neither) and disbursed no more than max(pool, awardable seats).
          // Files a critical financial_alert per violating event.
          await auditSatelliteConservation(24);
          // Prize disbursement (2026-08-31): a completed event must not have
          // paid out more than its pool plus any acknowledged overlay. This
          // reads wallet_transactions, NOT tournament_players.prize — the
          // Sunday $200 double payment (18,201.60) was invisible to every
          // other check precisely because the outage reset overwrote that
          // snapshot while the wallet ledger kept the truth.
          await auditPrizeDisbursement(24);
          // One shortfall, one payment (2026-09-02): the check above says an
          // event over-paid; this one says WHY, by naming the obligation that
          // two different repair paths both settled. Their idempotency keys
          // are namespaced by the repairer rather than by the debt, so the
          // unique index cannot see them as the same payment.
          await auditDoublePaidObligations(24);
          // Guarantee kept (2026-08-31, phase 6): a COMPLETED event that
          // advertised a guaranteed prize must actually have PAID it. Nothing
          // in this estate asked that question - every other guarantee check
          // is pre-start affordability, or excludes freerolls via
          // `buy_in_amount > 0`, or (the phase 2 unpaid detector) filters
          // `prize_pool > 0`, the exact column an unfunded guarantee zeroes.
          // Nine freerolls ranked a full field, crowned a winner and paid
          // nobody, silently. Detects only; the finish path does the funding.
          await auditGuaranteesKept(24);
        } catch (err) {
          reportError(err, 'GameServer.bbj_drift_audit_failed');
        }
      }
      cycle++;
    };

    this.launchServerLifecycleJob(tick(), 'GameServer.fee_reconcile_tick_failed');
    this.feeReconcileTimer = setInterval(() => {
      this.launchServerLifecycleJob(tick(), 'GameServer.fee_reconcile_tick_failed');
    }, FEE_RECONCILE_INTERVAL_MS);
    console.log('[GameServer] Fee reconciler started (5-min cycle, hourly BBJ drift audit)');
  }

  /**
   * Delete lease rows nobody has renewed for an hour.
   *
   * BEST-EFFORT BY CONSTRUCTION. Housekeeping must never be the reason a boot
   * fails or a sweep stops, so every failure path here is a warn and a return.
   *
   * The cutoff is the server's, not ours: reap_dead_engine_leases refuses
   * anything under ten minutes, so a caller cannot delete the leases of a
   * briefly-stalled engine out from under it by passing a small number.
   */
  private async reapDeadLeases(): Promise<void> {
    try {
      const { data, error } = await supabase.rpc('reap_dead_engine_leases', {
        p_stale_seconds: LEASE_REAP_STALE_SECONDS,
      });
      if (error) {
        console.warn(`[GameServer] lease reap skipped: ${error.message}`);
        return;
      }
      const row = (Array.isArray(data) ? data[0] : data) as
        | {
            table_leases_deleted?: number;
            tournament_leases_deleted?: number;
            table_leases_retained?: number;
            tournament_leases_retained?: number;
            oldest_retained_seconds?: number;
          }
        | undefined;
      const tables = row?.table_leases_deleted ?? 0;
      const tourneys = row?.tournament_leases_deleted ?? 0;
      if (tables > 0 || tourneys > 0) {
        console.log(
          `[GameServer] Reaped dead leases: ${tables} table, ${tourneys} tournament (unrenewed for ${LEASE_REAP_STALE_SECONDS}s)`
        );
      }
      /* A LEASE KEPT ON PURPOSE IS NOT AN EMPTY SWEEP (2026-09-23).
         The reaper preserves a dead holder's lease while its event still has
         unresolved F06 custody (migration 20260919024039), which is correct.
         Until today it had no way to say so: both outcomes returned two zeroes
         and this method logs only a non-zero deletion, so 48 leases held for up
         to 47.6 hours looked exactly like a sweep with nothing to do. That is
         the conflation CLAUDE.md 10.86 rule 1 forbids, and it is why nobody
         noticed for two days. A predecessor reaper that does not publish the
         counts leaves this UNKNOWN, which is not zero and says so. */
      const retainedTables = row?.table_leases_retained;
      const retainedTournaments = row?.tournament_leases_retained;
      const oldestSeconds = row?.oldest_retained_seconds;
      this.leaseCustodyRetention =
        Number.isSafeInteger(retainedTables) &&
        Number.isSafeInteger(retainedTournaments) &&
        Number.isSafeInteger(oldestSeconds)
          ? Object.freeze({
              tables: retainedTables as number,
              tournaments: retainedTournaments as number,
              oldestSeconds: oldestSeconds as number,
              readAtMs: Date.now(),
            })
          : null;
      const retained = (retainedTables ?? 0) + (retainedTournaments ?? 0);
      if (this.leaseCustodyRetention && retained > 0) {
        console.log(
          `[GameServer] Retained ${retainedTournaments} tournament and ${retainedTables} table lease(s) ` +
            `whose event still holds unresolved F06 custody; oldest unrenewed for ${oldestSeconds}s. ` +
            `Expiry revokes authority, it does not certify retirement: a successor reclaims each one ` +
            `through claim_tournament_lease_v2's stale-takeover clause.`
        );
      }
    } catch (err) {
      console.warn('[GameServer] lease reap threw:', (err as Error)?.message);
    }
  }

  /**
   * What the last reaper pass deliberately KEPT, or null for "not published".
   *
   * Null is UNKNOWN and never zero: a reaper that does not return the counts
   * has not told this process that nothing was retained, and reporting that
   * silence as a clean board is the whole defect this field exists to end.
   */
  private leaseCustodyRetention: Readonly<{
    tables: number;
    tournaments: number;
    oldestSeconds: number;
    readAtMs: number;
  }> | null = null;

  /** Hourly reaper. Paired with the boot-time sweep, not a replacement for it. */
  /**
   * Measure engine-vs-database clock skew: one fn_db_now round trip, halved
   * RTT subtracted as the classic NTP-style estimate. Every 30 minutes and at
   * boot; published on /health (maintenance.dbClockSkewMs) and as
   * poker_db_clock_skew_ms. Past 5 seconds it raises a warning alert - that
   * is drift an order of magnitude beyond healthy NTP and one more order
   * short of breaking the freeze, which is exactly when a human should hear
   * about it. Failure to measure is not skew: the reading goes stale and
   * says so, it never guesses.
   */
  private startClockSkewMonitor(): void {
    if (this.clockSkewTimer) return;
    const measure = async () => {
      if (!this.running) return;
      try {
        const t0 = Date.now();
        const { data, error } = await supabase.rpc('fn_db_now');
        const t1 = Date.now();
        if (error) throw new Error(error.message);
        const dbMs = Date.parse(data as string);
        if (!Number.isFinite(dbMs)) throw new Error('unparseable fn_db_now: ' + String(data));
        // Engine clock at the midpoint of the round trip vs the DB's stamp.
        this.lastDbSkewMs = Math.round((t0 + t1) / 2 - dbMs);
        if (Math.abs(this.lastDbSkewMs) > 5000) {
          await raiseEngineAlert({
            alertname: 'ClubArenaClockSkew',
            severity: 'warning',
            component: 'club-arena-engine',
            summary: `Engine clock is ${this.lastDbSkewMs}ms from the database clock`,
            description:
              'The maintenance freeze compares engine-written deadlines against the ' +
              'database clock, and the break overlay counts down on a third. Past a few ' +
              'seconds of drift, players get PLATFORM_FROZEN refusals after play visibly ' +
              'resumes. Check NTP on the Hetzner host.',
            labels: { skew_ms: String(this.lastDbSkewMs) },
          });
        } else {
          await resolveEngineAlert(
            'ClubArenaClockSkew',
            'club-arena-engine',
            'Clock skew back within bounds'
          );
        }
      } catch (err) {
        console.warn('[GameServer] clock skew measurement failed:', (err as Error)?.message);
      }
    };
    this.launchServerLifecycleJob(measure(), 'GameServer.clock_skew_measurement_failed');
    this.clockSkewTimer = setInterval(
      () => this.launchServerLifecycleJob(measure(), 'GameServer.clock_skew_measurement_failed'),
      30 * 60 * 1000
    );
    this.clockSkewTimer.unref?.();
  }

  private startLeaseReaper(): void {
    if (this.leaseReapTimer) return;
    this.leaseReapTimer = setInterval(() => {
      this.launchServerLifecycleJob(this.reapDeadLeases(), 'GameServer.lease_reap_failed');
    }, LEASE_REAP_INTERVAL_MS);
    console.log('[GameServer] Lease reaper started (hourly)');
  }

  private async triggerSynchronizedBreak(): Promise<void> {
    const generation = this.lifecycleGeneration;
    if (!this.directAdmissionIsCurrent(generation)) return;

    /**
     * EVERY FORMAT, NOT JUST THE MTTs (Dan 2026-08-27).
     *
     * This used to be gated on a multi-table-format predicate whose entire
     * purpose is to return false for Spins and Sit-n-Gos — which is also how
     * Heads-Up is stored (variant 'sng', max_players 2). So the whole Spin
     * board and the whole Heads-Up board dealt through every break. Dan:
     * "EVERY MTT, SPIN AND HEADS UP... THEY SHOULD START AT THE :55 OF THE
     * HOUR EVERY HOUR."
     *
     * takesSynchronizedBreaks() is now the single gate, and the only opt-out
     * it honours is the explicit per-tournament `synchronized_breaks` column
     * (2026-08-22 parity) — never the format.     *
     * SUPERSEDED THE SAME DAY, AND STILL IN FORCE (checked 2026-11-07): a Spin,
     * a Sit & Go and a Heads-Up never take the :55 break. Their levels are
     * three minutes or less and the whole game is over inside ten, so the
     * break swallowed them (68 Spins stopped inside the window, measured
     * 2026-08-28). tournament/breakEligibility.ts is the binding rule, the
     * `tournaments_short_formats_never_break` trigger forces the column to
     * false, and takesSynchronizedBreaks() reads that predicate. At the 12:55
     * UTC break of 2026-11-07 every one of the 59 Spins and Heads-Ups dealt
     * straight through (median gap 4.5 s) and every MTT broke. That is the
     * design, not a missed break.
     */
    const breakEngines: TournamentManager[] = [];
    for (const tm of this.tournamentEngines.values()) {
      // A manager adopted mid-break already runs this hour's break to its own
      // end; a second one would stack five more minutes on it.
      if (tm.isRunning() && tm.takesSynchronizedBreaks() && !tm.hasOwnRunningBreak()) {
        breakEngines.push(tm);
      }
    }

    if (breakEngines.length === 0) {
      /**
       * NO TOURNAMENT YET IS NOT NO BREAK (2026-11-02).
       *
       * The engine restarted at 05:54:50 UTC on 2026-11-02. Its :55 timer
       * fired ten seconds later, before discovery had adopted a single
       * tournament, logged "no running tournaments to pause" and returned
       * without opening the window. Every tournament adopted seconds later
       * passed holdIfBreakIsRunning with nothing to hold it, and the whole
       * platform dealt straight through that hour's break.
       *
       * The window opens anyway, so every tournament adopted inside it is held
       * by holdIfBreakIsRunning exactly as one that starts mid-break is. With
       * no tournament to run it, it closes itself at the top of the hour.
       */
      this.openEmptySynchronizedBreakWindow();
      return;
    }

    /**
     * EACH TOURNAMENT STARTS ITS OWN FIVE MINUTES (Dan 2026-10-25, BINDING).
     *
     * Dan, verbatim: "THE 5 MINUTE BREAK FOR ALL TOURNAMENTS DOES NOT START FOR
     * THE TOURNAMENT UNTIL ALL HANDS FOR THAT SPECIFIC TOURNAMENT ARE
     * COMPLETED, 'LAST HAND BEFORE BREAK' THEN BREAK, NOT STARTING THE CLOCK
     * BEFORE THE LAST HAND INSIDE THAT TOURNAMENT IS COMPLETED. EVERY
     * TOURNAMENT WILL START AND STOP THERE 5 MINUTE BREAK AT DIFFERENT TIMES
     * WITH THIS SETTING. BUT THIS IS 100% HOW ITS SUPPOSED TO BE."
     *
     * So the break is still two phases, but per tournament:
     *   :55                           the LAST HAND is called on every table
     *   that tournament's last hand   THAT tournament's five minutes start
     *   five minutes later            THAT tournament resumes
     *
     * Until today the countdown waited for every table of EVERY tournament and
     * then stamped one shared end on all of them, so a quick tournament sat
     * waiting on a slow all-in somewhere else, and every event resumed at the
     * same instant. Now no tournament waits on another, and none is resumed
     * by another's timer.
     */
    console.log(
      `[GameServer] ═══ LAST HAND ═══ Announcing final hand on ${breakEngines.length} tournament(s) - each tournament's break starts when its own last hand finishes`
    );

    /**
     * THE TOURNAMENT BREAK ENDS WHEN THE PLATFORM'S BREAK ENDS (2026-09-10).
     *
     * While a maintenance break is on, its end IS this break's end, read once,
     * here, at the trigger, for every tournament. Without one (the ordinary
     * case since maintenance moved to 04:00 daily) each tournament runs five
     * minutes from the moment its own tables have parked.
     *
     * Ending at the maintenance end is safe for the level clocks only because
     * resumeFromBreak waits for the maintenance thaw before it takes a running
     * tournament off its break. See the comment there.
     */
    // One break, never a partial overlap (MaintenanceBreak.tournamentBreakEndsAt).
    const maintenanceEndsAt = this.maintenanceBreak.tournamentBreakEndsAt(
      TournamentManager.LAST_HAND_GRACE_MS + GameServer.BREAK_DURATION_MS
    );

    /**
     * The break window opens NOW, at :55. A tournament that begins during the
     * last-hand wait must be held too, so claim the window immediately - with
     * the platform's end when a maintenance break has fixed it, otherwise the
     * worst case (grace + break) - and tighten it once the first tournament's
     * countdown begins.
     */
    this.synchronizedBreakGeneration++;
    const breakGeneration = this.synchronizedBreakGeneration;
    this.clearTournamentBreakResumeTimers();
    const open = this.openTournamentBreaks();
    open.clear();
    for (const tm of breakEngines) open.add(tm);
    this.breakCountdownStarted = false;
    this.breakEndsWithMaintenance = maintenanceEndsAt > 0;
    this.breakEndsAt =
      maintenanceEndsAt > 0
        ? Math.max(maintenanceEndsAt, Date.now())
        : Date.now() + TournamentManager.LAST_HAND_GRACE_MS + GameServer.BREAK_DURATION_MS;

    /**
     * EVERY TOURNAMENT IS TOLD AT ONCE (2026-09-10). One after another, the
     * 47 pauses at 16:55 took 18.8s. Each manager fences its own continuations
     * on its own lifecycle, so this server's generation is checked once, after
     * every pause has settled, and a fenced server still goes no further.
     */
    await Promise.all(
      breakEngines.map(async (tm) => {
        try {
          await tm.pauseForBreak(GameServer.BREAK_DURATION_MS);
        } catch (err: any) {
          reportError(err, 'GameServer.Failed_to_pause_tournament');
        }
      })
    );
    if (!this.directAdmissionIsCurrent(generation)) {
      this.closeSynchronizedBreakWindow();
      return;
    }

    // Every tournament runs its own last hand and its own five minutes. None
    // of these waits on another.
    await Promise.all(
      breakEngines.map((tm) =>
        this.runTournamentBreak(tm, maintenanceEndsAt, generation, breakGeneration)
      )
    );
  }

  /**
   * One tournament's break, after the :55 pause: wait until every table of
   * THIS tournament has finished its last hand, then start THIS tournament's
   * five minutes and arm THIS tournament's resume. Another tournament's hand
   * still being played holds nothing here.
   */
  private async runTournamentBreak(
    tm: TournamentManager,
    maintenanceEndsAt: number,
    generation: number,
    breakGeneration: number
  ): Promise<void> {
    const waitStartedAt = Date.now();
    const parked = await this.waitForAllTablesParked([tm]);
    // Shutdown/fencing can end the drain wait. It cannot prove a hand ended,
    // and a newer break owns the tournament from here.
    if (
      !parked ||
      !this.directAdmissionIsCurrent(generation) ||
      this.synchronizedBreakGeneration !== breakGeneration
    )
      return;
    const countdownStartsAt = Date.now();
    const countdownEndsAt =
      maintenanceEndsAt > 0
        ? Math.max(maintenanceEndsAt, countdownStartsAt)
        : countdownStartsAt + GameServer.BREAK_DURATION_MS;
    this.recordBreakLastHandWait(breakGeneration, waitStartedAt, countdownStartsAt);
    console.log(
      `[GameServer] Last hand complete for tournament ${String(
        (tm as unknown as { tournamentId?: string }).tournamentId ?? '?'
      ).slice(0, 8)} after ${Math.round((countdownStartsAt - waitStartedAt) / 1000)}s - ` +
        `its break runs ${Math.round((countdownEndsAt - countdownStartsAt) / 1000)}s, to ${new Date(
          countdownEndsAt
        ).toISOString()}` +
        (maintenanceEndsAt > 0 ? ', the end of the maintenance break' : '')
    );
    await this.startTournamentBreakCountdown(
      tm,
      countdownStartsAt,
      countdownEndsAt,
      generation,
      breakGeneration
    );
  }

  /**
   * Stamp one tournament's real end time, tell its players, and arm its own
   * resume. The countdown players see begins NOW for this tournament, not at
   * :55 and not when some other tournament's last hand lands.
   */
  private async startTournamentBreakCountdown(
    tm: TournamentManager,
    countdownStartsAt: number,
    countdownEndsAt: number,
    generation: number,
    breakGeneration: number
  ): Promise<void> {
    // The window a newcomer is held for is the latest end any tournament of
    // this break has been given. The first countdown tightens the worst-case
    // claim made at :55; later ones can only extend it.
    this.breakEndsAt =
      this.breakCountdownStarted || this.breakEndsWithMaintenance
        ? Math.max(this.breakEndsAt, countdownEndsAt)
        : countdownEndsAt;
    this.breakCountdownStarted = true;
    try {
      tm.markBreakExtendedForDailyUpdate?.(this.breakEndsWithMaintenance);
      await tm.beginBreakCountdown(countdownEndsAt - countdownStartsAt, countdownEndsAt);
    } catch (err: any) {
      reportError(err, 'GameServer.Failed_to_begin_break_countdown');
    }
    if (
      !this.directAdmissionIsCurrent(generation) ||
      this.synchronizedBreakGeneration !== breakGeneration
    )
      return;
    this.scheduleTournamentBreakResume(tm, countdownEndsAt, generation, breakGeneration);
  }

  /**
   * One resume timer per tournament. A tournament is never resumed by another
   * tournament's timer, and never left with two pending.
   */
  private scheduleTournamentBreakResume(
    tm: TournamentManager,
    countdownEndsAt: number,
    generation: number,
    breakGeneration: number
  ): void {
    const timers = this.tournamentBreakResumeTimers();
    const previous = timers.get(tm);
    if (previous) clearTimeout(previous);
    const breakResumeTimer = setTimeout(
      () => {
        timers.delete(tm);
        this.launchServerLifecycleJob(
          this.resumeTournamentBreak(tm, generation, breakGeneration),
          'GameServer.synchronized_break_resume_failed'
        );
      },
      Math.max(0, countdownEndsAt - Date.now())
    );
    breakResumeTimer.unref?.();
    timers.set(tm, breakResumeTimer);
  }

  /**
   * This tournament's five minutes are up: resume it, and only it. The break
   * window closes when the last tournament of this break has resumed, so a
   * tournament starting while another is still on break is still held.
   */
  private async resumeTournamentBreak(
    tm: TournamentManager,
    generation: number,
    breakGeneration: number
  ): Promise<void> {
    if (
      !this.directAdmissionIsCurrent(generation) ||
      this.synchronizedBreakGeneration !== breakGeneration
    )
      return;
    const open = this.openTournamentBreaks();
    open.delete(tm);
    if (open.size === 0) this.closeSynchronizedBreakWindow();
    console.log(
      `[GameServer] ═══ BREAK ENDED ═══ Resuming tournament ${String(
        (tm as unknown as { tournamentId?: string }).tournamentId ?? '?'
      ).slice(0, 8)}`
    );
    await this.resumeSynchronizedBreak([tm], generation);
  }

  /**
   * Resume the tournaments named, all at once (2026-09-10): one still waiting
   * on the maintenance thaw holds nobody, a failure is reported for that
   * manager alone. Since 2026-10-25 this is handed exactly the tournaments
   * whose own five minutes have run out; it never sweeps every engine,
   * because another tournament may still be on its break.
   */
  private async resumeSynchronizedBreak(
    breakEngines: TournamentManager[],
    generation: number
  ): Promise<void> {
    if (!this.directAdmissionIsCurrent(generation)) return;
    await Promise.all(
      breakEngines.map(async (tm) => {
        try {
          await tm.resumeFromBreak();
        } catch (err: any) {
          reportError(err, 'GameServer.Failed_to_resume_tournament');
        }
      })
    );
  }

  /**
   * Open this hour's break window with no tournament in it yet (2026-11-02).
   * Tournaments adopted while it is open are held by holdIfBreakIsRunning.
   * It closes itself at the top of the hour unless a held tournament is still
   * on its break, in which case that tournament's resume closes it.
   */
  private openEmptySynchronizedBreakWindow(): void {
    const now = Date.now();
    // Epoch hours are UTC hours, the same boundary the :55 cadence uses.
    const topOfHour = Math.ceil((now + 1) / 3_600_000) * 3_600_000;
    if (topOfHour - now <= 1000) return;
    // One break, never a partial overlap (MaintenanceBreak.tournamentBreakEndsAt).
    const maintenanceEndsAt = this.maintenanceBreak.tournamentBreakEndsAt(
      TournamentManager.LAST_HAND_GRACE_MS + GameServer.BREAK_DURATION_MS
    );
    this.synchronizedBreakGeneration++;
    const breakGeneration = this.synchronizedBreakGeneration;
    this.clearTournamentBreakResumeTimers();
    this.openTournamentBreaks().clear();
    this.breakCountdownStarted = false;
    this.breakEndsWithMaintenance = maintenanceEndsAt > 0;
    this.breakEndsAt =
      maintenanceEndsAt > 0
        ? Math.max(maintenanceEndsAt, now)
        : now + TournamentManager.LAST_HAND_GRACE_MS + GameServer.BREAK_DURATION_MS;
    console.log(
      '[GameServer] Synchronized break: no tournament adopted yet - window open until the top of the hour; each one adopted inside it is held'
    );
    const timer = setTimeout(() => {
      if (
        this.synchronizedBreakGeneration === breakGeneration &&
        this.openTournamentBreaks().size === 0
      ) {
        this.closeSynchronizedBreakWindow();
      }
    }, topOfHour - now);
    if (typeof (timer as any)?.unref === 'function') (timer as any).unref();
  }

  /**
   * A PROCESS THAT STARTS INSIDE THE BREAK TAKES THE BREAK (2026-11-02).
   *
   * scheduleSynchronizedBreaks arms the NEXT :55. An engine that starts at
   * :55:01 or later would otherwise skip the current hour's break entirely
   * and deal through it. Called once at boot: inside :55-:00 it runs this
   * hour's trigger now; outside it does nothing.
   */
  private catchUpSynchronizedBreakAtBoot(): void {
    const minute = new Date().getUTCMinutes();
    if (minute < GameServer.BREAK_START_MINUTE) return;
    console.log(
      `[GameServer] Started inside the :${GameServer.BREAK_START_MINUTE} break window - taking this hour's break now`
    );
    this.callSynchronizedBreak('GameServer.synchronized_break_catch_up_failed');
  }

  /** Nothing starting from here on is in a break, and must not be held. */
  private closeSynchronizedBreakWindow(): void {
    this.breakEndsAt = 0;
    this.breakCountdownStarted = false;
    this.breakEndsWithMaintenance = false;
  }

  /** Tournaments of the current break that have not resumed yet. */
  private openTournamentBreaks(): Set<TournamentManager> {
    this.openTournamentBreakSet ??= new Set();
    return this.openTournamentBreakSet;
  }

  /** Each tournament's pending resume, keyed by its manager. */
  private tournamentBreakResumeTimers(): Map<TournamentManager, NodeJS.Timeout> {
    this.tournamentBreakResumeTimerMap ??= new Map();
    return this.tournamentBreakResumeTimerMap;
  }

  private clearTournamentBreakResumeTimers(): void {
    const timers = this.tournamentBreakResumeTimers();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  /**
   * How much of the break window is left, or 0 when none is running. See the
   * `breakEndsAt` field for why a tournament starting mid-break needs to know
   * this.
   *
   * Before any tournament's countdown the end is only known when a
   * maintenance break fixed it at the trigger (2026-09-10); otherwise the
   * worst case is claimed, as it always was.
   */
  remainingBreakMs(): number {
    if (this.breakEndsAt <= 0) return 0;
    if (!this.breakCountdownStarted && !this.breakEndsWithMaintenance) {
      return TournamentManager.LAST_HAND_GRACE_MS + GameServer.BREAK_DURATION_MS;
    }
    return Math.max(0, this.breakEndsAt - Date.now());
  }

  /**
   * Hold a tournament that has just started inside a live break. Without this
   * it deals its opening levels alone while every other event on the
   * platform sits on the break screen.
   *
   * Once some tournament of this break is counting down, the newcomer is held
   * to the latest end already given. Before that, it is a tournament like any
   * other: it has no hand in the air, so its own five minutes start as soon as
   * its tables are parked (Dan 2026-10-25: each tournament's break starts when
   * its own last hand is complete). Either way it gets its own resume timer.
   */
  private async holdIfBreakIsRunning(tm: TournamentManager, freshStart = false): Promise<void> {
    const remaining = this.remainingBreakMs();
    if (remaining <= 1000) return;
    // Adopted mid-break: it already holds its tables and resumes itself at the
    // end recorded on its row. Holding it again would restart its five minutes.
    if (tm.hasOwnRunningBreak()) return;
    /**
     * A TOURNAMENT THAT STARTS AT ITS ADVERTISED TIME STARTS ON THE DOT
     * (owner direction, 2026-11-11). Each running tournament takes its own
     * five minutes from the moment its own last hand parks (2026-10-25), so
     * the fleet break regularly spills past the top of the hour - and a 7:00
     * PM event held here opened on a paused break screen instead of dealing
     * level 1. A tournament being STARTED - first admission, no hand ever
     * dealt - has a fresh field with no play to rest from, so the ordinary
     * :55 break does not hold it. A maintenance-anchored break still does: a
     * frozen engine cannot deal for anyone. A resumed or adopted tournament
     * keeps the hold exactly as before - its players are mid-session.
     */
    if (freshStart && !this.breakEndsWithMaintenance) return;
    const generation = this.lifecycleGeneration;
    const breakGeneration = this.synchronizedBreakGeneration;
    // Same single gate as triggerSynchronizedBreak — a Spin or Heads-Up that
    // fills at :57 must sit on the break screen with everyone else, not open
    // its first level alone.
    if (!tm.isRunning() || !tm.takesSynchronizedBreaks()) return;
    try {
      console.log(
        `[GameServer] Tournament started during the break - holding it (up to ${Math.round(remaining / 1000)}s)`
      );
      await tm.pauseForBreak(remaining);
      // This pause may finish after its owner released the field. Reconcile
      // only that owner; an older completion cannot lift a newer break.
      if (this.synchronizedBreakGeneration !== breakGeneration) return;
      const remainingAfterPause = this.remainingBreakMs();
      if (remainingAfterPause <= 0) {
        await tm.resumeFromBreak();
        return;
      }
      this.openTournamentBreaks().add(tm);
      if (this.breakCountdownStarted || this.breakEndsWithMaintenance) {
        await this.startTournamentBreakCountdown(
          tm,
          Date.now(),
          this.breakEndsAt,
          generation,
          breakGeneration
        );
        return;
      }
      await this.runTournamentBreak(tm, 0, generation, breakGeneration);
    } catch (err: any) {
      reportError(err, 'GameServer.hold_new_tournament_for_break');
    }
  }

  /** One tournament's last hand landed; see `breakLastHandWait`. */
  private recordBreakLastHandWait(
    breakGeneration: number,
    calledAt: number,
    countdownStartsAt: number
  ): void {
    // Measurement only: it must never be able to throw into the break itself.
    this.breakLastHandWait ??= {
      breakGeneration: 0,
      calledAt: 0,
      lastMs: -1,
      maxMs: -1,
      tournaments: 0,
    };
    const w = this.breakLastHandWait;
    if (w.breakGeneration !== breakGeneration) {
      w.breakGeneration = breakGeneration;
      w.calledAt = calledAt;
      w.maxMs = -1;
      w.tournaments = 0;
    }
    const waited = Math.max(0, countdownStartsAt - calledAt);
    w.lastMs = waited;
    w.maxMs = Math.max(w.maxMs, waited);
    w.tournaments += 1;
  }

  /**
   * Wait until every hand of the tournaments named has finished. The old
   * grace estimate is not authority to start a break while an accepted hand
   * is still active. Return false only when this server generation stops
   * owning the drain.
   *
   * Since 2026-10-25 this is called once per tournament with that tournament
   * alone: a tournament's break never waits on another tournament's tables.
   */
  private async waitForAllTablesParked(managers: TournamentManager[]): Promise<boolean> {
    const generation = this.lifecycleGeneration;
    const breakGeneration = this.synchronizedBreakGeneration;
    const startedAt = Date.now();
    let nextReportAt = startedAt + GameServer.PARK_WAIT_REPORT_MS;
    while (
      this.running &&
      this.directAdmissionIsCurrent(generation) &&
      this.synchronizedBreakGeneration === breakGeneration
    ) {
      // A stopped manager cannot certify this break. Release its waiter
      // without claiming its original hand finished. A newer hourly break
      // likewise owns a different waiter, never an accumulated loop.
      if (managers.some((tm) => !tm.isRunning())) return false;
      const waitingOn = managers.filter((tm) => !tm.areAllTablesParked());
      if (waitingOn.length === 0) return true;
      for (const tm of waitingOn) {
        // Presentation only (Dan 2026-11-07): tells the finished tables how
        // many are still playing. Never awaited, never decides the countdown.
        void tm.publishBreakWaitProgress?.().catch(() => undefined);
      }
      const waitedMs = Date.now() - startedAt;
      const names = waitingOn
        .slice(0, 8)
        .map((tm) =>
          String((tm as unknown as { tournamentId?: string }).tournamentId ?? '?').slice(0, 8)
        )
        .join(', ');
      // Elapsed time cannot prove that an accepted hand completed. Keep the
      // existing diagnostic cadence while the hand's own authority resolves
      // it; shutdown returns false below and never begins a false countdown.
      if (Date.now() >= nextReportAt) {
        console.warn(
          `[GameServer] synchronized break still waiting on ${waitingOn.length} tournament(s) ` +
            `after ${Math.round(waitedMs / 1000)}s: ${names}`
        );
        nextReportAt = Date.now() + GameServer.PARK_WAIT_REPORT_MS;
      }
      await this.sleep(500);
    }
    return false;
  }

  /** How long the drain may run before it names who it is waiting on, and how often after. */
  private static readonly PARK_WAIT_REPORT_MS = 15_000;

  // ═════════════════════════════════════════════════════════════════════════════
  // STALE DATA CLEANUP — Run on startup
  // ═════════════════════════════════════════════════════════════════════════════

  private async cleanupStaleData(protectedTableId: string = ''): Promise<void> {
    console.log('[GameServer] Cleaning up stale data from previous runs...');
    if (protectedTableId) {
      console.log(
        `[GameServer] E2E test mode - table ${protectedTableId.slice(0, 8)} is PROTECTED from cleanup.`
      );
    }
    try {
      // 1. Batch-reset ALL stuck horses to available (fast single query)
      //    Any horse not at an active table will get re-seated by HorseFleetManager
      await supabase
        .from('profiles')
        .update({ horse_status: 'available', updated_at: new Date().toISOString() })
        .eq('is_horse', true)
        .neq('horse_status', 'available');
      console.log('[GameServer] Reset stuck horses to available');

      // 2. HORSES KEEP THEIR SEATS ACROSS A RESTART (Dan 2026-09-02, BINDING;
      //    CLAUDE.md 10.5 "horses are players").
      //
      //    This used to be "SAFE CLEANUP": cash out and vacate every HORSE seat
      //    at every cash table on every boot. It was written on 2026-08-18 to
      //    stop the sweep removing HUMANS mid-session, by exempting humans only
      //    - nine days before the horses-are-players law, and never revisited.
      //    Measured on the 20:55 break of 2026-09-02, the first restart on the
      //    fixed build: "Cashed out and vacated 383 seat(s) before cleanup
      //    (78,575.13 chips returned to club wallets)" at 20:58:03, across 223
      //    cash tables, every one a horse, and then the fleet re-seeded fresh
      //    horses into the holes. Dan watched every horse leave the table
      //    during the break and be snap-replaced after it. That is the
      //    opposite of "everything just freezes, then picks back up exactly as
      //    it was".
      //
      //    Nothing needs the sweep. A seat row IS the persisted state: the
      //    engine rebuilds every table from table_seats on boot (the very
      //    reason a human's seat was declared safe), and the fleet seeds only
      //    genuinely empty seats and refuses "Player already seated". A horse
      //    mid-hand at restart is resumed by crash recovery like any other
      //    seat. Genuinely orphaned seats - horse or human - still fall to
      //    HorseLifecycleManager's guarded 4-hour sweep.
      //
      //    Pinned by seatExitMoneyPaths.test.ts: the boot path must not cash
      //    out or vacate ANY seat, and must not tell horses apart from humans.

      // 3. FIX 202: Reset cash tables based on horse fleet mode.
      // E2E test mode (protectedTableId) ALWAYS closes everything-but-test
      // and skips the bots-resume path entirely so nothing else lights up.
      const disableHorsesOnCleanup = process.env.DISABLE_HORSE_FLEET === 'true';
      if (protectedTableId) {
        // Close every cash table EXCEPT the protected test table. The test
        // table's status is left untouched so its current state survives the
        // restart and the engine picks it up again immediately.
        await supabase
          .from('tables')
          .update({ current_players: 0, status: 'closed' })
          .is('tournament_id', null)
          .neq('id', protectedTableId)
          .in('status', ['waiting', 'running']);
        console.log(
          `[GameServer] E2E mode: closed all cash tables except ${protectedTableId.slice(0, 8)}`
        );
      } else if (disableHorsesOnCleanup) {
        // When horse fleet is disabled, CLOSE all old running/waiting tables
        // (they were horse-populated and shouldn't be resurrected).
        // Only manually-created tables with the right status will be picked up by discovery.
        await supabase
          .from('tables')
          .update({ current_players: 0, status: 'closed' })
          .is('tournament_id', null)
          .in('status', ['running']);
        console.log('[GameServer] Closed all running cash tables (horse fleet disabled)');
      } else {
        // Normal mode: reset to waiting so discovery resumes surviving seats.
        // The seat transactions own current_players. Restart preserves those
        // seats, so clearing their count makes occupied games look empty until
        // a later seat transition or hand happens to recount them. Do not read
        // and rewrite a count here either: a concurrent arrival owns its count.
        //
        // 2026-08-19: this used to include 'closed' in the status filter, so
        // every boot resurrected every closed cash table. Two things were
        // wrong with that:
        //
        //   1. A club admin closing a table (fn_admin_close_table) found it
        //      open again after the next deploy, with no record of why.
        //   2. Nothing could ever retire a cash table. 487 duplicate rows had
        //      accumulated from the ensureAllTablesExist bug (f73df9b2a), and
        //      closing them would have lasted exactly until the next restart.
        //
        // CLOSED IS A DECISION, NOT A STATE TO CLEAN UP. The fleet still
        // reopens the tables it owns: ensureAllTablesExist reactivates the
        // canonical row for each config when it finds it closed. What it will
        // not do any more is reopen 487 rows nobody asked for.
        const { error: cashResetError } = await supabase
          .from('tables')
          .update({ status: 'waiting' })
          .is('tournament_id', null)
          .in('status', ['waiting', 'running']);
        if (cashResetError) {
          reportError(
            new Error(`Cash table restart status reset failed: ${cashResetError.message}`),
            'GameServer.cash_table_restart_status_failed'
          );
        } else {
          console.log(
            '[GameServer] Reset cash table statuses to waiting; surviving player counts and closed tables preserved'
          );
        }
      }

      /**
       * 3b. Prune dead lease rows.
       *
       * `claim_table_lease` upserts on a unique id, so the tables never hold
       * more than one row per table/tournament — but nothing ever DELETES a row
       * whose table is long gone. `release_*` only runs on a graceful shutdown,
       * and a container that dies hard leaves its rows behind for good. Live
       * count when this was written: 2,054 rows, 1,348 of them untouched for
       * over a day, and growing.
       *
       * It is not a correctness problem — a lease stale by more than 30 SECONDS
       * is already ignored by every claim — but it is unbounded growth on a
       * table read on every discovery sweep, and this release adds a second one
       * exactly like it. Leaving a known leak while adding another would be
       * sloppy.
       *
       * Seven days is deliberately absurd next to a 30-second staleness window:
       * nothing this old can possibly be a live lease, so the delete cannot
       * race a running engine. Best-effort — housekeeping must never be the
       * reason a boot fails.
       */
      // 2026-08-29: SEVEN DAYS AT BOOT COULD NOT KEEP UP. Deploys land many
      // times a day and each hard-killed container abandons a full set of rows,
      // so the tables grew faster than a weekly cutoff shed them. Measured this
      // morning: 263 live table leases against 1,987 dead, and 39 live
      // tournament leases against 3,015 dead — 95% garbage on a table read on
      // every discovery sweep. The reaper now runs on a timer as well (see
      // startLeaseReaper) and the cutoff is an hour, which is still 120x the
      // 30-second staleness window and so cannot race a live engine.
      await this.reapDeadLeases();

      // 4. Cancel stale REGISTERING/ANNOUNCED tournaments whose start time is
      //    well past — with REFUNDS.
      // SWEEP #4 P1-2 FIX (2026-07-23): this previously (a) keyed on created_at,
      //    so a tournament created in the afternoon for an evening start was
      //    cancelled on any restart hours before it should even begin, and
      //    (b) issued NO refunds — every registered player's buy-in was
      //    swallowed. Now key on start_time (genuinely past-due) and refund each
      //    registered player buy_in_amount + buy_in_fee before cancelling.
      const oneHourAgo = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
      const { data: stalePreStart } = await supabase
        .from('tournaments')
        .select('id, name, buy_in_amount, buy_in_fee')
        .in('status', ['ANNOUNCED', 'REGISTERING'])
        .lt('start_time', oneHourAgo);
      /**
       * Dan 2026-08-19: TOURNAMENTS RUN. THEY DO NOT CANCEL.
       *
       * This sweep used to refund and CANCEL every REGISTERING/ANNOUNCED
       * tournament whose start time was more than an hour past — the boot-time
       * twin of the 30-minute auto-cancel in discoverTournaments(). Both
       * existed to tidy up games that never filled. Neither is acceptable in a
       * poker room: a player who registered and paid a buy-in is owed a game,
       * not a refund and an apology.
       *
       * Past-due tournaments are now left exactly where they are. The discovery
       * loop tops them up with horses and starts them, which is the same
       * outcome a real room reaches by having a dealer sit the game.
       */
      if ((stalePreStart?.length || 0) > 0) {
        console.log(
          `[GameServer] ${stalePreStart!.length} past-due REGISTERING/ANNOUNCED tournament(s) found - leaving them for the fill-and-start path (never cancelled)`
        );
      }

      // 5. Running SNG/Spin tournaments — NEVER cancelled on restart.
      //
      // Dan 2026-08-19: TOURNAMENTS RUN. THEY DO NOT CANCEL.
      //
      // This sweep used to cancel EVERY running SNG/Spin on boot, on the
      // premise that they "can't survive a server restart". That premise was
      // false: discoverTournaments() finds RUNNING tournaments with no engine
      // and calls TournamentManager.resume(), which rebuilds an engine per
      // surviving table, restores the blind level and resumes the level clock
      // mid-level. resume() now also REBUILDS the tables when none survived,
      // so there is no longer any state a restart cannot recover from.
      //
      // Because the engine redeploys on every push touching server/**, this
      // sweep fired constantly and destroyed live games. Dan registered for a
      // 9-max SNG that filled 9/9, started 03:14:13 and was cancelled at
      // 03:14:28 — alive for FIFTEEN SECONDS with its table open and all nine
      // seats occupied. The sweep is gone; the resume path owns this case.
      {
        const { count: runningSngSpins } = await supabase
          .from('tournaments')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'RUNNING');
        if ((runningSngSpins || 0) > 0) {
          console.log(
            `[GameServer] ${runningSngSpins} running tournament(s) preserved across restart — the resume path will rebuild them`
          );
        }
      }

      // Run slow background sweeps asynchronously so they don't block the
      // server boot sequence, but retain their ownership promise so shutdown
      // cannot release leadership while one is still changing shared rows.
      const cleanupGeneration = this.lifecycleGeneration;
      this.launchServerLifecycleJob(
        Promise.resolve().then(async () => {
          if (!this.directAdmissionIsCurrent(cleanupGeneration)) return;
          try {
            // 6. Cancel stale RUNNING MTT tournaments (BUG 019 FIX 2026-04-15):
            //    Prior threshold was 2 hours which killed every legitimate MTT - deep-stack
            //    tournaments routinely run 6+ hours. 133 MTTs were nuked before this fix.
            //    New policy:
            //      - bump threshold to 12 hours (truly crashed servers would mean tournaments
            //        stalled much longer than that)
            //      - set ended_at = NOW() so audit trail is preserved (was NULL before)
            //      - only target tournaments where last_activity is also stale
            //      - DO NOT touch MTTs that have recent hand_history activity (they're live)
            //    A separate scheduled cleanup should refund affected players; that's handled
            //    by TournamentManager.cancelTournament via normal refund path. This startup
            //    sweep is strictly a safety-net for server crashes and should rarely fire.
            const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
            const recentActivityCutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
            // Find stale RUNNING tournaments with no recent hand activity
            /**
             * TWELVE HOURS OF PLAYING, NOT TWELVE HOURS OF EXISTING
             * (2026-09-06). This asked `created_at`, which for a scheduled or
             * recurring event is when the ROW was written, not when the cards
             * went in the air. Measured on production the day this was fixed:
             * 94 RUNNING tournaments, 5 of them "stale" by `created_at` and
             * ZERO by `started_at` - all five created on 09-03 as scheduled
             * rows, started this morning, at level 4 and level 10 of 40, and
             * dealing 100+ hands an hour while this sweep sized them up for
             * settlement every time the engine booted.
             *
             * Only the hand-activity check below stood between five healthy
             * games (21-28 players, 405 to 600 in prize pools) and being
             * ranked by chipstack and paid out. One quiet hour - a stall, a
             * long break, a slow Postgres - and the wrong axis becomes an
             * outage. `started_at` is the question this sweep is actually
             * asking; `created_at` remains the fallback for a row that somehow
             * never recorded one.
             */
            const { data: staleTourneys, error: staleTourneysError } = await supabase
              .from('tournaments')
              // payout_structure / variant / tournament_type / spin_multiplier
              // joined the list on 2026-09-06: the sweep now asks the SAME
              // structural question the recovery will ask before it claims the
              // row. See the guard below.
              .select(
                'format_contract, id, name, started_at, created_at, payout_structure, variant, tournament_type, spin_multiplier, prize_pool'
              )
              .eq('status', 'RUNNING')
              .or(
                `started_at.lt.${twelveHoursAgo},and(started_at.is.null,created_at.lt.${twelveHoursAgo})`
              );
            if (staleTourneysError) {
              reportError(
                new Error(
                  `[GameServer] Stale-tournament sweep could not list RUNNING tournaments: ${staleTourneysError.message}`
                ),
                'GameServer.stale_tournament_list_failed'
              );
            }
            const staleTournamentCandidates = staleTourneysError ? [] : staleTourneys || [];
            for (const t of staleTournamentCandidates) {
              const { data: recentHands, error } = await supabase
                .from('hand_history')
                .select('id')
                .eq('tournament_id', t.id)
                .gte('created_at', recentActivityCutoff)
                .limit(1);

              if (error) {
                console.log(
                  `[GameServer] Skipping cancel of tournament ${t.id.slice(0, 8)} - error checking activity, assuming active.`
                );
                continue;
              }

              if (recentHands && recentHands.length > 0) {
                console.log(
                  `[GameServer] Skipping cancel of tournament ${t.id.slice(0, 8)} - found recent hands in last hour (still active)`
                );
                continue;
              }
              /**
               * Dan 2026-08-19: TOURNAMENTS RUN. THEY DO NOT CANCEL.
               *
               * This was the last cancel write on the server. A tournament wedged for
               * over 12 hours with no hands is genuinely stuck, but voiding it is
               * still the wrong ending: the players earned their chip positions. A
               * real room settles the game and pays the places out.
               *
               * So instead of CANCELLED, this now walks it through the normal
               * finish: flip to COMPLETING (CAS-guarded so a live engine that is
               * mid-finish always wins the race) and hand it to
               * recoverStuckCompletingTournaments, which ranks the remaining players
               * by chip count, assigns the top positions, pays the payout structure
               * and flips to COMPLETED. Money reaches the players who earned it and
               * the game shows a real result instead of vanishing.
               */
              /**
               * A SWEEP NEVER MAKES A ROW THE RECOVERY WILL REFUSE (2026-09-06).
               *
               * `recoverStuckCompletingTournaments` asks `fieldIsStillLive`
               * before it pays anything, and refuses a field with more players
               * left than the structure has places - correctly, since ranking a
               * live tournament by chipstack once paid an entire 20,880 pool to
               * nine of ninety players (see recoveryFieldGuard.ts).
               *
               * The sweep did not ask. It flipped the row to COMPLETING anyway
               * and handed it over, and the recovery then refused it - leaving
               * the event in a state NOTHING can finish: the discovery loop
               * resumes RUNNING tournaments only, so a COMPLETING row is
               * invisible to the one path that could have played it out. The
               * sweep took a stalled game that a manager could still adopt and
               * made it permanently stuck.
               *
               * PLO4 Heads-Up 25 (3e281f5c) was in exactly that state for three
               * days with two players still holding chips, and had to be settled
               * by hand on 2026-09-06 (migration 20260906153943).
               *
               * So ask first, with the same numbers and the same pure guard. A
               * field the recovery would refuse is LEFT RUNNING - the state it
               * can still be rescued from - and reported. `count: 'exact'` on
               * both reads, and an unreadable count skips the row rather than
               * guessing: a sweep that cannot tell must not act (10.86).
               */
              const [{ count: liveCount, error: liveErr }, { count: fieldCount, error: fieldErr }] =
                await Promise.all([
                  supabase
                    .from('tournament_players')
                    .select('id', { count: 'exact', head: true })
                    .eq('tournament_id', t.id)
                    .eq('status', 'playing'),
                  supabase
                    .from('tournament_players')
                    .select('id', { count: 'exact', head: true })
                    .eq('tournament_id', t.id),
                ]);
              if (liveErr || fieldErr || typeof liveCount !== 'number') {
                console.log(
                  `[GameServer] Skipping settlement of tournament ${t.id.slice(0, 8)} - could not read its field (${liveErr?.message ?? fieldErr?.message ?? 'no count'}); left RUNNING.`
                );
                continue;
              }
              const sweepPayouts =
                resolvePayoutStructure(
                  t as never,
                  typeof fieldCount === 'number' && fieldCount >= 1 ? fieldCount : undefined
                ) ?? [];
              if (fieldIsStillLive({ livePlayers: liveCount, paidPlaces: sweepPayouts.length })) {
                reportError(
                  new Error(
                    `[GameServer] ${t.name} (${t.id.slice(0, 8)}) has been RUNNING over 12h with no hand in the last hour, but ${liveCount} player(s) are still in it against ${sweepPayouts.length} paid place(s) - the recovery would refuse to settle that, and a COMPLETING row cannot be resumed by anything. LEFT RUNNING so a manager can adopt and play it out; it needs an operator if it does not deal.`
                  ),
                  'GameServer.stale_sweep_left_live_field_running'
                );
                continue;
              }

              // Silence is not a terminal result. Completion is now committed
              // only through fn_complete_tournament_terminal, which derives the
              // canonical survivor and stores the complete settlement receipt in
              // one transaction. Leave this contest RUNNING so normal lease-backed
              // discovery can resume its manager; never rank a live field by a
              // timeout and never manufacture a COMPLETING recovery row.
              reportError(
                new Error(
                  `[GameServer] ${t.name} (${t.id.slice(0, 8)}) has no recent hand after 12h; left RUNNING for lease-backed manager resumption because inactivity is not finish evidence.`
                ),
                'GameServer.stale_tournament_left_for_resume'
              );
            }
            if (!staleTourneysError) {
              console.log(
                `[GameServer] Stale-tournament sweep complete (${staleTourneys?.length || 0} reviewed)`
              );
            }

            // 7. Recover stuck COMPLETING tournaments (crashed during finishTournament flow)
            // TOURNEY-AUDIT 2026-07-24 [CRITICAL]: the old path blind-flipped
            // COMPLETING → COMPLETED. A crash between the COMPLETING claim and the
            // winner credit meant the winner (and any unpaid ITM places) were NEVER
            // paid - the tournament just "completed" with stranded 'playing' rows
            // (verified live: a COMPLETED bounty MTT with 8 players still 'playing'
            // and $60 of a $100 guaranteed pool never paid). Recovery now PAYS what
            // is owed (positions by chip count, prizes per normalized payout
            // structure) before completing.
            await recoverStuckCompletingTournaments('startup-cleanup');

            // Terminal table and seat closeout is now owned by the atomic
            // settlement/cancellation transaction. Migration 20260909014545
            // closes the exact historical backlog once under the same write
            // barrier, records every affected id, and arms the permanent
            // seat-exit guard. Process startup never repairs this state.
          } catch (bgErr) {
            reportError(bgErr, 'GameServer.background_stale_cleanup_error');
          }
        }),
        'GameServer.background_stale_cleanup_job_failed'
      );
    } catch (err) {
      reportError(err, 'GameServer.Stale_data_cleanup_error');
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // CASH TABLE DISCOVERY — Every 5 seconds, find tables needing engines
  // ═════════════════════════════════════════════════════════════════════════════

  private async discoverCashTables(): Promise<void> {
    const generation = this.lifecycleGeneration;
    while (this.directAdmissionIsCurrent(generation)) {
      /**
       * C20 FIX-UP (2026-08-24): the sweep verdict must be reached on EVERY
       * exit path, so it is captured here and applied in a finally.
       *
       * Shipped first with the verdict as an ordinary statement near the end
       * of the try. That is only reached when the sweep runs to completion,
       * and the sweep contains heartbeatTables(), claimTableLease() and the whole
       * adoption loop before it - any of which can throw when the database is
       * struggling, which is exactly when this control loop matters. Meanwhile
       * the discovery-RPC error path still halved the budget. So distress
       * lowered the budget and a throw denied it the clean sweep needed to
       * climb back: the budget ratcheted to the floor and stayed there.
       *
       * Observed in production at 6f994dce with budget pinned at 6 and only
       * 16 tables adopted after 472s, while Engine_start_failed was 0 - the
       * budget was starving adoption on its own, with nothing failing.
       *
       * A finally cannot be skipped by a throw, a continue or a return.
       */
      const failuresSinceLastSweep = this.engineStartFailures;
      this.engineStartFailures = 0;
      let sweepDistressed = failuresSinceLastSweep > 0;
      try {
        // Proof the loop is EXECUTING, independent of what the database says.
        this.lastDiscoveryAttemptAt = Date.now();
        // C17 FIX (2026-08-08): ONE grouped query, not an N+1.
        //
        // This used to read every waiting/running cash table and then issue a
        // separate count(*) on table_seats FOR EACH ONE. With 500-1,000 tables
        // that is 500-1,000 serial round trips every 5 seconds — and the worst
        // case is immediately after a restart, when no table has an engine yet
        // so every single one gets counted, at exactly the moment the database
        // is already absorbing the reconnect storm.
        //
        // cash_tables_with_players() does the GROUP BY ... HAVING server-side
        // (PostgREST cannot express it) and returns only tables that already
        // meet the threshold, which is the only thing the loop below cared about.
        //
        // 2026-08-22: `cash_tables_needing_engine` is `cash_tables_with_players`
        // plus "...OR at least one seated player". Below two occupants no engine
        // existed, so the FIRST person to sit at an empty table got WS close
        // 4404 from the engine transport and sat on "connecting" until somebody
        // else arrived — there was nothing to connect TO. The engine is what
        // publishes the idle snapshot (stage 'waiting', seats, stacks), so its
        // mere existence is the difference between a real table and an eternal
        // spinner.
        //
        // HORSES ARE PLAYERS (Dan 2026-08-27). This comment used to end "A
        // table of horses alone still does not get one." That was an exclusion
        // stated outright: a lone human was given a dealer and a lone horse was
        // denied one. Any occupied table gets an engine now — see CLAUDE.md
        // section 10.5, which forbids this class of rule entirely.
        //
        // It returns `human_count` so the two ideas below can stay separate:
        // "needs an engine" is NOT "should be dealing". See seatedCounts.
        const { data: ready, error } = await supabase.rpc('cash_tables_needing_engine', {
          p_min: 2,
        });

        // Discovery liveness stamp. If this stops advancing, no engine can be
        // started and no zombie can be reaped — a platform-wide freeze that
        // nothing else would notice. Surfaced as `discoveryStaleMs` on /health.
        if (!error) this.lastDiscoveryOkAt = Date.now();

        if (error) {
          const errMsg =
            error?.message || (typeof error === 'object' ? JSON.stringify(error) : String(error));
          reportError(new Error(errMsg), 'GameServer.Cash_table_discovery_error');
          /**
           * C20: the one cheap indexed read that drives discovery is failing,
           * so adopting a full budget the moment it recovers is the worst
           * possible next move. The finally below applies the retreat - this
           * only records that the sweep was distressed.
           */
          sweepDistressed = true;
          await this.sleep(TABLE_DISCOVERY_INTERVAL);
          continue;
        }

        /* Lease authority is renewed and loss-fenced by the dedicated primary
           lifecycle started in performStart. Discovery deliberately performs
           no ownership heartbeat: its heavier adoption/reaper work can consume
           a full database timeout without delaying the next proof pass. */

        /**
         * C19 FIX (2026-08-20): stagger the starts.
         *
         * After a restart NO table has an engine, so this loop used to construct
         * and start every one of them inside a single tick: hundreds of engines
         * each immediately loading seats, reading table config and arming timers,
         * against a database simultaneously absorbing the reconnect storm. It
         * also synchronised every table's hand cadence, so from then on they all
         * dealt, settled and wrote snapshots in lockstep — which is what turns
         * one table's all-in equity computation into a stall visible on all of
         * them.
         *
         * A few tens of milliseconds between starts costs nothing (this sweep
         * runs every 5s regardless) and spreads both the connection burst and
         * the steady-state cadence.
         */
        const ENGINE_START_STAGGER_MS = 40;
        let startedThisSweep = 0;
        const budgetThisSweep = this.engineStartBudget;
        for (const row of (ready || []) as Array<{
          table_id: string;
          player_count: number;
          human_count?: number;
        }>) {
          if (!this.directAdmissionIsCurrent(generation)) break;
          // C20: adoption budget spent. The remaining tables are picked up by
          // the next sweep in TABLE_DISCOVERY_INTERVAL - nothing is dropped, and
          // a table with no engine is by definition one nobody is dealing at.
          if (startedThisSweep >= budgetThisSweep) break;

          // Skip if already running
          if (this.tableEngines.has(row.table_id)) continue;
          // MEMORY GOVERNOR (Phase 6): over the soft RSS ceiling no NEW table
          // engine is built; running tables are untouched and the next sweep
          // adopts this one as soon as pressure lifts.
          if (this.memoryGovernor && !this.memoryGovernor.admitsNewTables()) break;
          // Held on a standing retained-hand refusal: not a start, not a
          // spent budget slot, not a log line (2026-09-29).
          if (this.retainedHandHeld(row.table_id)) continue;

          if (startedThisSweep > 0) await this.sleep(ENGINE_START_STAGGER_MS);
          startedThisSweep++;

          console.log(
            `[GameServer] Starting engine for cash table ${row.table_id} ` +
              `(${row.player_count} seated, ${row.human_count ?? 0} human)` +
              (row.player_count < 2
                ? ' - lone seat, engine exists so the table is not a spinner'
                : '')
          );
          // Discovery and an arriving viewer now share ONE serialized
          // lookup/claim/publication primitive. The old duplicate path could
          // finish an awaited claim after shutdown and publish an engine that
          // was absent from stop()'s snapshot. This operation is lifecycle
          // fenced after every await and retains its own causal retry.
          this.launchDiscoveryJob(
            this.ensureCashTableEngineAdmission(row.table_id)
              .then((outcome) =>
                this.finishDirectTableAdmission(row.table_id, 'discovery_admission_failed', outcome)
              )
              .catch((error) => {
                this.scheduleDirectTableRecovery(row.table_id, 'discovery_admission_threw');
                throw error;
              }),
            'GameServer.discovery_table_admission_threw',
            { tableId: row.table_id }
          );
        }

        // C20: the verdict is applied in the finally below, so that a throw
        // anywhere above cannot deny the loop its recovery.

        // Clean up engines for tables that stopped — AND engines that are
        // lying about being alive.
        //
        // 2026-08-15: isRunning() only reflects a boolean the dealing loop
        // never clears when it dies, so a crashed engine stays in this map
        // forever and the `if (this.tableEngines.has(...)) continue;` guard
        // above then prevents discovery from ever rebuilding the table. Ten
        // production tables sat dead for 18+ minutes this way. Cross-check
        // against observable progress: if the discovery RPC still lists the
        // table as ready to deal but its engine has done nothing for three
        // minutes, its loop is gone — drop it so the next cycle rebuilds it.
        /**
         * DELIBERATELY NARROWER THAN THE SPAWN LIST (2026-08-22).
         *
         * This set feeds `shouldBeDealing` below, which is the ZOMBIE test: a
         * table that should be dealing and has made no progress for 180s gets
         * its engine killed. A table with one seated human makes no progress
         * BY DESIGN — you cannot deal to one player — so including it here
         * would kill and rebuild that engine every three minutes, which is the
         * fleet-wide kill loop of PR #281 re-created in a new place.
         *
         * So: two or more occupants is what "should be dealing" means, exactly
         * as before. A lone seat gets an engine and is left alone in it.
         *
         * 2026-08-27: "two or more" was still not the whole truth. The
         * ENGINE'S definition of enough is max(2, auto_start_players) —
         * minPlayersToDeal, which ServerTableEngineDealing's header warns
         * "the watchdog reads too so the two cannot disagree". This reaper
         * was the one reader that disagreed: a table with AutoStart 5 and
         * 2-4 seats makes no progress by design, and a hard-coded >= 2 here
         * called that a zombie and rebuilt its engine every 180s forever.
         * The COUNTS are kept so each engine can be measured against its own
         * threshold below.
         */
        const seatedCounts = new Map<string, number>(
          ((ready || []) as Array<{ table_id: string; player_count: number }>).map((r) => [
            r.table_id,
            Number(r.player_count) || 0,
          ])
        );
        /* Collected, then judged as a whole - see the note below the loop. */
        const zombieVerdicts: Array<[string, ServerTableEngine]> = [];
        let zombieCandidates = 0;
        for (const [id, engine] of this.tableEngines) {
          if (!engine.isRunning()) {
            /* TournamentManager owns its child's causal restart callback and
               map replacement. Discovery must never delete that slot. A cash
               generation instead joins the one teardown that stops it, proves
               exact lease release, compare-deletes, and only then readmits. */
            if (!this.tournamentOwnedTables.has(id)) {
              void this.recoverDirectTableEngine(
                id,
                engine,
                'not_running_generation_seen_by_discovery'
              ).catch((recoveryError) =>
                reportError(recoveryError, 'GameServer.not_running_engine_recovery_failed', {
                  tableId: id,
                })
              );
            }
            continue;
          }
          // 2026-08-15: the seat counts come from a cash-only RPC (its WHERE
          // clause includes `t.tournament_id IS NULL`). Gating the rebuild
          // on it meant TOURNAMENT tables had no freeze recovery at all: when
          // one died, the `!isRunning()` branch above deleted it and nothing
          // anywhere recreated it, so every seated player was frozen
          // permanently. Tournament tables are rebuilt by their own
          // TournamentManager sweep, so here we only need to stop treating a
          // cash-only list as the definition of "should be dealing".
          //
          // 2026-08-27: a cash table "should be dealing" when it has reached
          // ITS OWN deal threshold — dealThreshold() is minPlayersToDeal, the
          // same number the dealing loop and the turn watchdog use.
          const shouldBeDealing =
            (seatedCounts.get(id) ?? 0) >= engine.dealThreshold() ||
            this.tournamentOwnedTables.has(id);
          /**
           * Dan 2026-08-19: PAUSED IS NOT DEAD — the other half of the break fix.
           *
           * TournamentManagerBase.reviveDeadTableEngines was guarded against
           * breaks, but THIS reaper never was, and it uses the same 180s
           * threshold. A synchronized break parks every tournament table for
           * five minutes, so three minutes in, this loop called a perfectly
           * healthy paused table a zombie, stopped its engine and dropped it —
           * mid-break, while the manager's own sweep was correctly standing
           * down. The table only returned after the break when the manager
           * rebuilt it, discarding engine state for no reason.
           *
           * isPausedByDesign() is the same signal the turn watchdog already
           * trusts (ServerTableEngineTurns) and /health already reports; it was
           * simply never consulted here.
           */
          // ...but paused is not a licence to sit there forever. A pause that
          // outlives any legitimate one (break + last-hand grace, with room to
          // spare) is a wedged table, and MUST still be reaped — otherwise this
          // guard would trade "breaks get dismantled" for "a stuck table never
          // recovers", which is the worse bug.
          //
          // ...and "parked" means the pause has TAKEN EFFECT (2026-09-11). The
          // maintenance break (:53) and the tournament break (:55) raise their
          // flags on tables still playing a hand; exempting that hand for ten
          // minutes hid a FROZEN hand from this reaper for the whole break, it
          // never parked, and readyForRestart stayed shut through three breaks
          // on 404948b3. isParkedByDesign() counts a next-hand fence once the
          // table is between hands, so a frozen hand is reaped on its usual
          // clock and its replacement arrives parked (maintenanceBreak.adopt,
          // prepareManagedTableEngineForPlay).
          // ...and not while the maintenance break still holds the table
          // (2026-10-02): see MaintenanceBreak.isHoldingTable.
          const heldByMaintenanceBreak =
            engine.isMaintenancePaused() && this.maintenanceBreak.isHoldingTable(id);
          const pausedTooLong =
            !heldByMaintenanceBreak && engine.msPaused() > GameServer.MAX_HEALTHY_PAUSE_MS;
          const parkedOnPurpose = engine.isParkedByDesign() && !pausedTooLong;
          if (shouldBeDealing && !parkedOnPurpose) zombieCandidates += 1;
          // A newly entered boot read is progress even after earlier admission
          // work made the engine object older than the zombie threshold.
          if (shouldBeDealing && !parkedOnPurpose && zombieProgressAge(engine) > 180_000) {
            zombieVerdicts.push([id, engine]);
          }
        }

        // Phase 2 dormant cash table zero-chatter: evict cash engines with
        // 0 seated players and 0 WS subscribers continuously for 180s and
        // release their DB lease.
        await this.sweepIdleCashTables(Date.now(), seatedCounts).catch((err) =>
          reportError(err, 'GameServer.idle_cash_eviction_sweep_failed')
        );

        /**
         * ═══════════════════════════════════════════════════════════════════
         *  A VERDICT AGAINST THE WHOLE FLEET IS A VERDICT AGAINST ITSELF
         *  (2026-09-18)
         * ═══════════════════════════════════════════════════════════════════
         *
         * The condemnations above used to be applied one at a time, inside the
         * loop, with nothing that could see how many there were. On a fleet
         * where every table stops for the same reason at the same moment, that
         * demolishes the entire estate in one pass.
         *
         * MEASURED OVER SEVEN DAYS, from `engine_recovery_events`, by MINUTE
         * OF THE HOUR. Zombie kills only:
         *
         *   minute :03   30,372 kills, in 45 separate hours, 6,618 tables
         *   minute :04   12,207 kills, in 12 separate hours, 3,530 tables
         *   :13             392        :55  260        :56  239
         *   every other minute of the hour: under 250
         *
         * 97% of every zombie kill on this platform lands in two minutes of
         * the hour. On 2026-09-18 at 03:03 that was 464 tables condemned
         * INSIDE ONE MINUTE, out of a fleet of about 500, followed by 249 more
         * at 03:13.
         *
         * The arithmetic is exact and self-inflicted. The maintenance break
         * parks every table at :55. The break runs five minutes. This test
         * fires at 180 seconds of no progress. So every parked table crosses
         * the line together and the sweep that closes the break window
         * destroys and rebuilds the fleet - every hour, all day, for as long
         * as `engine_recovery_events` retains. That churn is why a tournament
         * table cannot finish a hand, and why 391 of 554 RUNNING tournaments
         * had dealt nothing for over thirty minutes when this was written.
         *
         * THE RULE THIS FILE ALREADY ESTABLISHED, APPLIED ONE MORE TIME. The
         * liveness verdict says it outright: "a signal may only kill the
         * process when killing it costs less than leaving it", and
         * `wholeFleetStalled` exists so that one stalled table cannot condemn
         * the process. The same test was never applied to the tables. Four
         * hundred and sixty-four tables that stopped in the same minute are
         * not 464 independent failures; they are one systemic pause, and a
         * fleet-wide rebuild is the most expensive answer available to it -
         * it voids every hand in flight and then loads the database harder
         * than whatever caused the pause.
         *
         * So a fleet-wide verdict condemns nobody. It is reported, loudly and
         * by name, and the sweep stands down.
         *
         * THIS REMOVES NO RECOVERY. Each table keeps its OWN watchdog
         * (ServerTableEngineTurns: two trips at 90s and the engine kills
         * itself), which is per-table, independent of this sweep, and which
         * recovers a genuinely broken minority exactly as before. What stands
         * down here is only the mass rebuild. And if the fleet really is dead
         * rather than paused, the process-level verdict above
         * (`wholeFleetStalled`) still answers for it - which is the one place
         * a whole-fleet judgement belongs.
         */
        if (isFleetWideStall(zombieVerdicts.length, zombieCandidates)) {
          this.fleetWideZombieRefusals += 1;
          this.lastFleetWideZombieRefusalAtMs = Date.now();
          reportError(
            new Error(
              'Fleet-wide stall: ' +
                zombieVerdicts.length +
                ' of ' +
                zombieCandidates +
                ' tables that should be dealing have made no progress for 180s. ' +
                'That is one systemic pause, not ' +
                zombieVerdicts.length +
                ' broken tables - standing down rather than rebuilding the fleet. ' +
                "Each table's own watchdog still answers for it."
            ),
            'GameServer.fleet_wide_zombie_refusal'
          );
        } else {
          // A tournament's tables are judged as one stall: when the event's
          // previous rebuild returned to exactly this stall, none of its
          // tables is rebuilt again (repeatedRecoveryLedger.ts).
          const refusedTournaments = new Set<string>();
          const askedTournaments = new Set<string>();
          const sweepNow = Date.now();
          for (const [id, engine] of zombieVerdicts) {
            if (!this.tournamentOwnedTables.has(id)) continue;
            const authority = engine.getEngineLeaseAuthority();
            const tournamentId = authority?.scope === 'tournament' ? authority.tournamentId : null;
            if (!tournamentId || askedTournaments.has(tournamentId)) continue;
            askedTournaments.add(tournamentId);
            const manager = this.tournamentEngines.get(tournamentId);
            if (!manager) continue;
            if (
              !this.mayRebuildTournamentForStall(
                tournamentId,
                this.tournamentStallSignature(manager),
                'GameServer.zombie_engine_rebuilt',
                sweepNow,
                manager.lastHandCompletedAtMs?.() ?? 0
              )
            )
              refusedTournaments.add(tournamentId);
          }
          for (const [id, engine] of zombieVerdicts) {
            if (refusedTournaments.size > 0 && this.tournamentOwnedTables.has(id)) {
              const authority = engine.getEngineLeaseAuthority();
              if (
                authority?.scope === 'tournament' &&
                refusedTournaments.has(authority.tournamentId)
              )
                continue;
            }
            reportError(
              new Error(
                'Engine for ' +
                  id +
                  ' shows no progress for ' +
                  Math.round(engine.msSinceProgress() / 1000) +
                  's at ' +
                  engine.describeLoopPhase() +
                  ' (permit ' +
                  engine.f06PermitPhase() +
                  ') - rebuilding'
              ),
              'GameServer.zombie_engine_rebuilt'
            );
            /* THE KILL NAMES THE LINE IT INTERRUPTED (2026-10-15). The detail
               used to be the bare reason, so 76 zombie kills a day recorded
               nothing about where each table had stopped. It now carries the
               loop step and the held F06 permit's phase
               (describeStallForRecovery: `next_hand_rest:permit=reserved`),
               without seconds, so the rows still group by cause. */
            const stalledAt = engine.describeStallForRecovery();
            if (this.tournamentOwnedTables.has(id)) {
              /* Synchronously stop mutation and notify the exact owning manager;
                 its identity-CAS replacement preserves the tournament lease. */
              engine.fenceForEngineLeaseLoss('tournament_table_zombie:' + stalledAt, true);
            } else {
              // Stop mutation before the first teardown await, then retain the
              // old map generation until its exact DB lease is released.
              engine.fenceForEngineLeaseLoss('cash_table_zombie:' + stalledAt, false);
              void this.recoverDirectTableEngine(id, engine, 'zombie_engine').catch(
                (recoveryError) =>
                  reportError(recoveryError, 'GameServer.zombie_engine_recovery_failed', {
                    tableId: id,
                  })
              );
            }
          }
        }
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : (err as any)?.message ||
              (typeof err === 'object' ? JSON.stringify(err) : String(err));
        reportError(new Error(errMsg), 'GameServer.Cash_table_discovery_error');
        /**
         * A throw mid-sweep is a distress signal in its own right - it is what
         * a timeout inside heartbeatTables() or claimTableLease() looks like from
         * out here - and it must not be mistaken for a clean sweep.
         */
        sweepDistressed = true;
      } finally {
        /**
         * Exactly one verdict per sweep, on every path: clean, RPC error, or
         * throw. This is the whole reason the flag exists rather than the
         * adjust being called at each site.
         */
        this.adjustEngineStartBudget(sweepDistressed);
      }

      await this.sleep(TABLE_DISCOVERY_INTERVAL);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // TOURNAMENT DISCOVERY — Find and manage tournaments
  // ═════════════════════════════════════════════════════════════════════════════
  // NOTE for the C20 wiring guard in engineStartBudget.test.ts: it slices the
  // source from discoverCashTables to discoverTournaments, so nothing may sit
  // between those two methods. The seat-first helpers live AFTER
  // discoverTournaments for exactly that reason.

  private async discoverTournaments(): Promise<void> {
    const generation = this.lifecycleGeneration;
    while (this.directAdmissionIsCurrent(generation)) {
      try {
        // Find REGISTERING tournaments ready to start
        const registeringReadAt = Date.now();
        /* PAGED (2026-09-11). This was one unbounded `.eq('status',
           'REGISTERING')`, and PostgREST answers at most db-max-rows (1,000)
           without a word: the 1,001st REGISTERING row would never be started,
           ramped or topped up, and nothing would say so. 335 today, 353 after a
           thaw, and every activated club adds its own seat-first board, so the
           ceiling is a matter of when. Keyset on id; an incomplete read is the
           same unreadable board the branch below already refuses to act on. */
        const registeringPage = await fetchAllRows<{
          id: string;
          name: string;
          start_time: string | null;
          current_players: number;
          min_players: number | null;
          max_players: number | null;
          table_size: number | null;
          satellite_seats: number | null;
          satellite_target_id: string | null;
          satellite_target: string | null;
          format_contract: unknown;
          variant: string | null;
          tournament_type: string | null;
          buy_in_amount: number | null;
          bounty_amount: number | null;
          buy_in_fee: number | null;
          free_buy: boolean | null;
          guaranteed_prize: number | null;
          prize_pool: number | null;
          prize_pool_finalized: boolean | null;
          is_pinned: boolean | null;
        }>(
          (cursor, want) => {
            let q = supabase
              .from('tournaments')
              .select(
                'format_contract, id, name, start_time, current_players, min_players, max_players, variant, tournament_type, buy_in_amount, bounty_amount, buy_in_fee, free_buy, guaranteed_prize, prize_pool, prize_pool_finalized, table_size, satellite_seats, satellite_target_id, satellite_target, is_pinned'
              )
              .eq('status', 'REGISTERING')
              .order('id', { ascending: true })
              .limit(want);
            if (cursor) q = q.gt('id', cursor);
            return q;
          },
          { label: 'GameServer.registeringBoard', maxRows: 50_000 }
        );
        // Enumerate by id, then offer the oldest scheduled events first.
        // Invalid dates remain subject to the existing refusal below.
        const classified = registeringPage.rows.filter((row) => {
          try {
            readPersistedTournamentFormatContract(row);
            return true;
          } catch (error) {
            reportError(error, 'GameServer.tournament_format_unproven', { tournamentId: row.id });
            return false;
          }
        });
        const registering = registeringPage.complete
          ? await projectTournamentAdmission(classified)
          : [];
        registering.sort((a, b) => {
          const aStart = Date.parse(String(a.start_time));
          const bStart = Date.parse(String(b.start_time));
          return (
            (Number.isFinite(aStart) ? aStart : Infinity) -
              (Number.isFinite(bStart) ? bStart : Infinity) || a.id.localeCompare(b.id)
          );
        });
        const registeringErr = registeringPage.complete
          ? null
          : { message: 'the REGISTERING board read came back incomplete' };
        if (registeringErr) {
          /* An unreadable board is not an EMPTY board. Discarding this error
             let a failed read fall through as "nothing is registering", so
             every start, every ramp and every top-up on the platform stopped
             for as long as the failure lasted, and the logs said nothing at
             all. Skip the pass loudly and try again in five seconds. */
          reportError(
            new Error(`[GameServer] REGISTERING board read failed: ${registeringErr.message}`),
            'GameServer.registering_board_read_failed'
          );
          await this.sleep(TOURNAMENT_DISCOVERY_INTERVAL);
          continue;
        }

        /**
         * PAID SEATS FOR EVERY SEAT-FIRST GAME, IN TWO QUERIES (2026-08-23).
         *
         * A Spin starts when its seats are BOUGHT, so the start gate below has
         * to know the live seat count. Asking per tournament meant two round
         * trips each, and with ~33 Spins on the board and this loop running
         * every 5 seconds that is ~13 extra queries a second, forever, just to
         * decide that nothing has changed. Batched here instead: one read for
         * the live tables, one for their seats.
         */
        // SEAT-FIRST DEFINITION (2026-08-24 audit): spin, or a 2-seat SNG
        // (heads-up). This must match fn_take_seat_and_buy_in and
        // isSeatFirstFormat exactly. The old \`any sng\` reading made every
        // 3+ seat SNG a structural deadlock: the RPC refused its seat sales
        // (not_a_seat_first_game) while this gate waited for seats forever.
        const seatFirstRows = (registering || []).filter((t) => isPersistedSeatFirst(t));
        const paidSeatsByTournament = await this.readSeatFirstPaidSeats(seatFirstRows);

        /* THE FIELD IS THE ROSTER, NOT THE COUNTER (2026-09-24).
           A registration-first event (every format that is not seat-first)
           is started, and topped up, off the size of its field. That used to
           be tournaments.current_players, a denormalised counter. Two mtt-v2
           events sat REGISTERING for days past their start with 24 entrants
           on their roster and a counter of 1: the gate below called them
           short and sent them to the past-start top-up, the top-up counted
           the real roster, found nothing to add and returned 0, and the start
           branch that would have adopted their launch receipt never ran. The
           gate now reads the same count the top-up reads (registered/playing
           entrants, a horse counted exactly like a human), batched here for
           the rows whose decision depends on it. A row this read could not
           answer for keeps the counter, and the failed read is reported. */
        const rosterHorizon = registeringReadAt + ROSTER_READ_HORIZON_MS;
        const rosterRows = (registering || []).filter(
          (t) =>
            !isPersistedSeatFirst(t) &&
            (t.effective_max_players !== null ||
              // A stale counter must not postpone the roster read that sets
              // a large field's preparation budget. Read the next maintenance
              // cycle independently of that hint; later bookings stay bounded.
              Date.parse(String(t.start_time)) <= registeringReadAt + mttHorsePrestartWindowMs(t) ||
              scheduledPreparationAt(Date.parse(String(t.start_time)), t.current_players) <=
                rosterHorizon)
        );
        const rosterByTournament = await this.readEntrantRosterCounts(rosterRows);
        /* The durable empty-top-up count, for the events whose cancel could
           depend on it this pass: registration-first, roster read complete and
           empty, counter zero, past start. Usually none; one read when any. */
        const durableEmptyTopUps = await this.readDurableEmptyTopUps(
          (registering || [])
            .filter(
              (t) =>
                !isPersistedSeatFirst(t) &&
                rosterByTournament.get(t.id) === 0 &&
                (t.current_players ?? 0) === 0 &&
                Date.parse(String(t.start_time)) <= registeringReadAt
            )
            .map((t) => t.id)
        );

        /* ONE FLEET READ PER PASS, AND THE TOP-UPS BESIDE THE WALK (2026-09-11).
           Every top-up below re-read the fleet, its load, the cash-room reserve
           and a club's whole membership, then ran to completion before the next
           row: ~2.6 s apiece against ~200 short boards, so a pass took 8-10
           minutes and the start branch below waited for it on every row. The
           pass holds those reads once (HorseTopUpPass). Ramp and past-start
           top-ups share one retained PAST_START_TOP_UP_CONCURRENCY cap across
           passes. A pending event keeps its operation; unrelated funded events
           can reach admission without waiting for that funding to finish. */
        const topUpPass = new HorseTopUpPass();
        // One hint scan per pass, not one request per event. The hint never
        // authorizes entry; the existing atomic ticket-first horse door does.
        const ticketEligible = (t: (typeof registering)[number]) =>
          isPersistedUnlimitedMtt(t) &&
          t.prize_pool_finalized !== true &&
          Date.parse(String(t.start_time)) > registeringReadAt &&
          Date.parse(String(t.start_time)) - registeringReadAt <= mttHorsePrestartWindowMs(t);
        const ticketTargets =
          this.directAdmissionIsCurrent(generation) && !isMaintenanceFrozen()
            ? await this.readPendingSatelliteTicketTargets()
            : null;

        /* Rule C's switch, read once per pass. Off (the compiled default) makes
           every line of it below unreachable. */
        const demandSettings = humanDemandSupplySettingsFrom(engineRuntimeSettings().current());

        for (const tournament of registering || []) {
          if (!this.directAdmissionIsCurrent(generation)) break;
          if (
            this.tournamentEngines.has(tournament.id) ||
            this.tournamentTopUpsInFlight.has(tournament.id) ||
            this.emptyEventCancelsInFlight.has(tournament.id) ||
            this.tournamentManagerAdmissionOperations.has(tournament.id) ||
            this.tournamentManagerAdmissionRetryTimers.has(tournament.id)
          ) {
            continue;
          }
          // THE FREEZE IS TOTAL (Dan 2026-09-03): starting an event pre-seats its
          // field and topping it up buys horses in. Both are chip movement.
          // The event starts on the first pass after the thaw, exactly as a
          // human's buy-in would be accepted then and not before.
          if (isMaintenanceFrozen()) break;

          // Guard: skip tournaments with no start_time set
          if (!tournament.start_time) {
            console.warn(`[GameServer] Tournament ${tournament.name} has no start_time - skipping`);
            continue;
          }
          const startTime = new Date(tournament.start_time).getTime();
          if (isNaN(startTime)) {
            console.warn(
              `[GameServer] Tournament ${tournament.name} has invalid start_time - skipping`
            );
            continue;
          }
          const now = Date.now();
          const minPlayers = tournament.min_players || 3;

          /**
           * A FINALIZED POOL IS NOT A REGISTERING EVENT (2026-09-11).
           *
           * Thirty-nine seat-first games and one MTT dealt on 2026-09-08 (hands in
           * hand_history, entrants eliminated, prize_pool_finalized true) and
           * were still REGISTERING with started_at NULL three days later: the
           * engine that dealt them stopped at :53 before the launch commit,
           * and no lane looks at a REGISTERING row except this one, which read
           * "past start, short of min_players" and asked for a top-up every
           * backoff - 1,796 locked seat RPCs and 1,169 locked registration RPCs
           * in one hour that both doors refuse (the pool is finalized), and
           * 298 "CANNOT FILL" alarms an hour naming the wrong cause. Every
           * healthy REGISTERING row on the board reads finalized=false, so the
           * column is the exact separator. Such a row needs the finish path
           * (settle what it dealt), never a ramp or a fill. Only the RAMP and
           * the PAST-START TOP-UP are withheld: the start gate below still
           * runs, because a launch that finalized the pool and then lost its
           * engine before RUNNING committed is recovered by exactly that gate
           * (the launch receipt is adopted on the next 'start'). Said once per
           * row per process with the state recovery needs. topUpWithHorses
           * refuses it as well, for every other caller.
           *
           * CORRECTED 2026-09-11 (same day): this paragraph used to say the
           * start gate below "still runs, because a launch that finalized the
           * pool and then lost its engine before RUNNING committed is
           * recovered by exactly that gate". The gate is reached, and it
           * refuses every such row, because both its arms are counts of a
           * field that has since been played down - see the start gate for the
           * measurement. A sentence true of the code and false of the board is
           * the whole of CLAUDE.md 10.86; the gate now has an arm that is
           * about a dealt game, and this is where it was supposed to be all
           * along.
           */
          const poolFinalized = tournament.prize_pool_finalized === true;
          if (poolFinalized && !this.registeringButFinalizedReported.has(tournament.id)) {
            this.registeringButFinalizedReported.add(tournament.id);
            reportError(
              new Error(
                `[GameServer] ${tournament.name} (${String(tournament.id).slice(0, 8)}) is REGISTERING with a finalized prize pool - it has left registration (dealt, or launched) and will not be ramped or filled; it needs the finish path`
              ),
              'GameServer.registering_with_finalized_pool'
            );
          }

          const isPastStart = startTime <= now;

          // SNG / Spin: start ONLY when every seat is bought (not time-based)
          // MTT / Bounty / PKO / Mystery: start at scheduled time if min_players met
          // Seat-first = spin or heads-up (2-seat SNG). Must agree with
          // fn_take_seat_and_buy_in / isSeatFirstFormat — see 2026-08-24 audit.
          const isSngOrSpin = isPersistedSeatFirst(tournament);
          /* The size of the field for every count-based decision below. A
             seat-first game is unchanged: its start is paid seats, and this
             stays the counter it always read. */
          const fieldCount = isSngOrSpin
            ? tournament.current_players
            : (rosterByTournament.get(tournament.id) ?? tournament.current_players);

          /**
           * PAID SEATS, NOT REGISTRATIONS (Dan 2026-08-23, verbatim: "spins can
           * never ever start until 3 players have sat down, and paid for there
           * seat, only then does the spin feature start.")
           *
           * `current_players` is the registration counter. It is incremented by
           * fn_register_for_tournament and never decremented when somebody
           * leaves or busts, so it drifts badly: the live lobby was carrying
           * spins reading 3/3 with two seats actually sold, and others reading
           * 0/3 with three sold. Starting a spin off that number deals a game
           * to seats nobody bought.
           *
           * A seat-first game's truth is the seat rows on its live table.
           * Count those. Registrations do not open the door — money in a seat
           * does.
           */
          const paidSeats = paidSeatsByTournament.get(tournament.id) ?? 0;
          const seatFirstReady =
            isSngOrSpin &&
            tournament.effective_max_players !== null &&
            paidSeats >= tournament.effective_max_players;

          const maxReached =
            tournament.effective_max_players !== null &&
            fieldCount >= tournament.effective_max_players;
          /**
           * READY ONE MINUTE EARLY, WITH THE FIELD'S SETUP BUDGET.
           *
           * The comparison used to be `startTime <= now`, which meant the field
           * was seated after the advertised start rather than before it. The
           * lead moves the SEATING, not the game: start() holds every table's
           * dealing and its level clock to `start_time`, so a player who opens
           * the lobby at T-60 finds a seat waiting and a TAKE SEAT button, and
           * the first card is still dealt at the time the lobby advertised.
           *
           * The min-players requirement is unchanged and is still evaluated
           * against the last complete board read. An event short of a field
           * when preparation opens is not started early; funding below can make it eligible
           * on a later read after that operation actually settles.
           */
          const timeReached =
            scheduledPreparationAt(startTime, fieldCount) <= now && fieldCount >= minPlayers;

          // SNG/Spin: only start when every seat has been bought and paid for.
          // MTT variants: start at scheduled time with minimum players.
          /**
           * A GAME THAT HAS ALREADY DEALT STARTS WITH THE FIELD IT HAS
           * (2026-09-11).
           *
           * The comment above says the start gate still runs for a finalized
           * row, so a launch that lost its engine before the RUNNING commit is
           * recovered here. It does not, and it never did: `seatFirstReady`
           * wants every seat sold and `timeReached` wants current_players >=
           * min_players, and a game that has been PLAYED has neither, because
           * its field has shrunk to the survivor. Measured on the forty rows
           * dealt on 2026-09-08: seventeen at 1 seat of 2, twenty-two at 1-2
           * of 3, one MTT at 2 of 4. Not one of them satisfied either gate, so
           * the sentence was true of the code and false of the board, and the
           * games sat for three days with their winners unpaid.
           *
           * The engine proposes and the database decides. This gate offers the
           * row to the launch completion RPC; the proof inside it
           * (fn_prove_played_launch_recovery) requires a finalized pool, a
           * hand actually dealt, the receipt's own started_at equal to the
           * moment of that first hand, no entrant in a pre-deal status, a
           * dealt field that met the requirement, and every survivor seated.
           * A row that cannot show that is refused there, which is where the
           * evidence lives - never guessed here off a counter.
           *
           * Offered at most once every five minutes per row, because a refusal
           * is a stable answer and not something to re-ask sixty times a
           * minute.
           */
          const lastFinishAttempt = this.finalizedFinishAttempt.get(tournament.id) ?? 0;
          const finishingADealtGame =
            poolFinalized && isPastStart && now - lastFinishAttempt >= FINALIZED_FINISH_RETRY_MS;

          const shouldStart =
            (isSngOrSpin ? seatFirstReady : maxReached || timeReached) || finishingADealtGame;

          // Preserve the old past-start minimum-field gate, including a
          // malformed row whose maximum is below its minimum.
          const needsPastStartTopUp = !poolFinalized && isPastStart && fieldCount < minPlayers;

          /**
           * A GUARANTEED MTT NOBODY HAS ENTERED IS NOT DEALT (2026-12-07; rule C
           * of services/humanDemandHorseSupply.ts; SWITCHED OFF by default,
           * tournamentSupply.guaranteedMttWaitsForHuman).
           *
           * Before its start nothing changes: horses pre-register, the lobby
           * is today's, and a person who enters gets the normal event. Once
           * the event's preparation time has come, entrants are on its roster
           * and a complete read finds no person among them, the field is not
           * pre-seated ('hold'); at the advertised start it is offered to the
           * cancellation authority ('cancel'), which refunds every entry in
           * full and closes the event at zero. It never launched, so no hand
           * is dealt and no guarantee is owed. Every "could not tell", a
           * pending satellite ticket, and a refused cancel are 'start': the
           * lines below then run exactly as before this block existed.
           */
          if (
            demandSettings.guaranteedMttWaitsForHuman &&
            !isSngOrSpin &&
            !poolFinalized &&
            guaranteedMttWaitApplies(demandSettings, tournament) &&
            scheduledPreparationAt(startTime, fieldCount) <= now
          ) {
            const waits = (this.guaranteedMttWaits ??= new Map());
            const wait = waits.get(tournament.id);
            const rosterCount = rosterByTournament.get(tournament.id);
            const ticketPending = ticketTargets ? ticketTargets.has(tournament.id) : null;
            /* VALUE 2: at or past its advertised start the event is held
               open through its late registration period instead of being
               cancelled (readGuaranteedMttHoldState). Before the start, and
               with value 1, the read below is the 2026-12-07 one unchanged. */
            const holdsOpen =
              demandSettings.guaranteedMttHoldsThroughLateRegistration && startTime <= Date.now();
            const undecidable =
              wait?.gaveUp ||
              rosterCount === undefined ||
              rosterCount <= 0 ||
              ticketPending !== false;
            const entry =
              undecidable || holdsOpen ? null : await tournamentEntryState(tournament.id);
            const held =
              undecidable || !holdsOpen
                ? null
                : await this.readGuaranteedMttHoldState(String(tournament.id), startTime, waits);
            if (!this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen()) break;
            const verdict = guaranteedMttStartVerdict({
              settings: demandSettings,
              event: tournament,
              rosterCount,
              humanEntered: held ? held.humanEntered : entry ? entry.humanEntered : null,
              ticketPending,
              poolFinalized,
              gaveUp: wait?.gaveUp === true,
              startTimeMs: startTime,
              nowMs: Date.now(),
              holdCloseMs: held ? held.holdCloseMs : null,
            });
            if (verdict === 'hold_open') {
              const tournamentId = String(tournament.id);
              if (!waits.get(tournamentId)?.holdRecorded) {
                const closeMs = held?.holdCloseMs ?? startTime;
                const recorded = await recordDemandHold(() =>
                  supabase.rpc('fn_ca_tournament_demand_hold_record', {
                    p_tournament_id: tournamentId,
                    p_hold_until: new Date(closeMs).toISOString(),
                  })
                );
                if (!this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen()) break;
                const label = `"${tournament.name}" (${tournamentId.slice(0, 8)})`;
                if (recorded.outcome === 'held') {
                  waits.set(tournamentId, {
                    ...waits.get(tournamentId),
                    holdRecorded: true,
                    holdCloseMs: recorded.holdUntilMs,
                  });
                  console.log(
                    `[GameServer] ${label} is held, not dealt: ${rosterCount} entered and no person ` +
                      `among them. It stays open for registration until ` +
                      `${new Date(recorded.holdUntilMs).toISOString()} (its late registration period), ` +
                      `starts the moment a person enters, and is cancelled with every entry refunded otherwise`
                  );
                } else {
                  // A hold the board does not carry is not a hold: start it as today.
                  waits.set(tournamentId, { ...waits.get(tournamentId), gaveUp: true });
                  if (recorded.outcome === 'refused') {
                    reportError(
                      new Error(
                        `[GameServer] ${label} could not be held for a person (${recorded.message}); it starts as usual`
                      ),
                      'GameServer.guaranteed_mtt_hold_not_recorded',
                      { tournamentId }
                    );
                  }
                }
              }
              continue;
            }
            if (
              verdict === 'start' &&
              holdsOpen &&
              !waits.get(String(tournament.id))?.releaseAsked
            ) {
              /* The event is about to be started at or past its advertised
                 start. If the board holds a demand hold for it, release it
                 (the monitors then measure this start from now) and start it
                 fresh. Asked once per process; a restarted engine asks again
                 and the board gives the same answer. */
              const tournamentId = String(tournament.id);
              waits.set(tournamentId, { ...waits.get(tournamentId), releaseAsked: true });
              const wasHeld = await releaseDemandHold(() =>
                supabase.rpc('fn_ca_tournament_demand_hold_release', {
                  p_tournament_id: tournamentId,
                  p_reason: held?.humanEntered === true ? 'person_entered' : 'started',
                })
              );
              if (!this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen()) break;
              if (wasHeld === true) {
                markStartsFreshAfterDemandHold(tournamentId);
                console.log(
                  `[GameServer] "${tournament.name}" (${tournamentId.slice(0, 8)}) leaves its hold and ` +
                    `starts now, fresh at level 1 with ${rosterCount ?? fieldCount} entered`
                );
              } else if (wasHeld === null) {
                reportError(
                  new Error(
                    `[GameServer] "${tournament.name}" (${tournamentId.slice(0, 8)}): the demand hold could not be read at its start; it starts as any late start does`
                  ),
                  'GameServer.guaranteed_mtt_hold_release_unreadable',
                  { tournamentId }
                );
              }
            }
            if (verdict === 'hold') {
              if (!wait?.heldSaid) {
                waits.set(tournament.id, { ...wait, heldSaid: true });
                console.log(
                  `[GameServer] "${tournament.name}" (${String(tournament.id).slice(0, 8)}) is not ` +
                    `pre-seated yet: ${rosterCount} entered and no person among them; it starts the ` +
                    `moment a person enters and is cancelled with every entry refunded at its start otherwise`
                );
              }
              continue;
            }
            if (verdict === 'cancel') {
              const askedAt = wait?.askedAt ?? 0;
              if (Date.now() - askedAt < EMPTY_PAST_START_LANE_BUSY_RETRY_MS) continue;
              const tournamentId = String(tournament.id);
              this.launchEmptyEventCancel(tournamentId, generation, async (canContinue) => {
                waits.set(tournamentId, { ...waits.get(tournamentId), askedAt: Date.now() });
                const result = await cancelUnattendedGuaranteedMtt({
                  tournamentId,
                  readDemand: readTournamentDemandNow,
                  cancel: () =>
                    supabase.rpc('atomic_cancel_tournament', {
                      p_tournament_id: tournamentId,
                      p_admin_id: null,
                    }),
                  canContinue,
                });
                const label = `"${tournament.name}" (${tournamentId.slice(0, 8)})`;
                if (result.outcome === 'cancelled') {
                  console.log(
                    `[GameServer] Cancelled ${label} at its start: ${result.entrants} entered and no ` +
                      `person among them; ${result.refundedCount} entries refunded in full ` +
                      `(${result.totalRefunded}) by the cancellation receipt, no hand dealt`
                  );
                  return;
                }
                if (result.outcome === 'lane_busy') {
                  console.log(
                    `[GameServer] ${label} waits for the cancellation lane (${result.message}); asking again in a minute`
                  );
                  return;
                }
                if (result.outcome === 'unknown' || result.outcome === 'stopped') return;
                // Wanted, empty or refused: this event is started as it is today.
                waits.set(tournamentId, { ...waits.get(tournamentId), gaveUp: true });
                if (result.outcome === 'refused') {
                  reportError(
                    new Error(
                      `[GameServer] ${label} had no person entered at its start and was not cancelled: ` +
                        `${result.message}; it starts as usual`
                    ),
                    'GameServer.unattended_guaranteed_mtt_cancel_refused',
                    { tournamentId }
                  );
                } else {
                  console.log(
                    `[GameServer] ${label} is started after all: ${
                      result.outcome === 'wanted' ? result.why : 'its roster emptied'
                    }`
                  );
                }
              });
              continue;
            }
          }

          if (shouldStart && !needsPastStartTopUp) {
            const isScheduledMtt = isPersistedUnlimitedMtt(tournament);
            if (isScheduledMtt) {
              // A retained claim or retry still owns capacity. Do not count a
              // single id twice when its retry and current operation overlap.
              const ownedAdmissions = new Set([
                ...this.tournamentManagerAdmissionOperations.keys(),
                ...this.tournamentManagerAdmissionRetryTimers.keys(),
              ]);
              if (ownedAdmissions.size >= this.engineStartBudget) continue;
            }
            if (!finishingADealtGame) {
              const msUntilLastHand =
                this.maintenanceBreak?.msUntilNextLastHand?.() ?? Number.POSITIVE_INFINITY;
              if (launchWouldCrossLastHand(fieldCount, msUntilLastHand)) {
                const lastHandAt = Math.round((now + msUntilLastHand) / 60_000);
                this.launchHeldForBreak ??= new Map();
                if (this.launchHeldForBreak.get(tournament.id) !== lastHandAt) {
                  this.launchHeldForBreak.set(tournament.id, lastHandAt);
                  console.log(
                    `[GameServer] Start held for the maintenance break: ${tournament.name} ` +
                      `(${String(tournament.id).slice(0, 8)}) needs ~${Math.round(
                        launchSeatingBudgetMs(fieldCount) / 1000
                      )}s to seat ${fieldCount} and the break announces in ` +
                      `${Math.round(msUntilLastHand / 1000)}s; it starts after the thaw`
                  );
                }
                continue;
              }
              this.launchHeldForBreak?.delete(tournament.id);
            }
            if (finishingADealtGame) this.finalizedFinishAttempt.set(tournament.id, now);
            /* Report the number the decision was actually made on. A Spin is
               gated on SEATS, and current_players can disagree with those —
               logging it here is how a drifted counter reads as a healthy
               start in the logs. */
            const reason = finishingADealtGame
              ? `finalized pool, already dealt - finishing with the field it has (${fieldCount} on the board)`
              : isSngOrSpin
                ? `seats sold (${paidSeats}/${tournament.max_players})`
                : maxReached
                  ? `full (${fieldCount}/${tournament.max_players})`
                  : startTime > now
                    ? `pre-seating ${fieldCount} players, cards in ${Math.round((startTime - now) / 1000)}s`
                    : `${fieldCount} players`;
            /* Re-check in the same tick as the set: the seat-first fast lane
               (discoverSeatFirstStarts) may have started this game while this
               pass was busy with earlier rows. Both sites check-and-set with
               no await in between, so one manager per id is structural. */
            if (this.tournamentEngines.has(tournament.id)) continue;
            const tournamentId = String(tournament.id);
            this.launchDiscoveryJob(
              this.ensureTournamentManagerAdmission(
                tournamentId,
                'start',
                `Starting tournament: ${tournament.name} (${reason})`,
                generation
              ),
              'GameServer.Tournament_start_failed_for_to',
              { tournamentId }
            );
            // An eligible field goes to the existing admission authority;
            // it does not first launch an optional registration top-up.
            continue;
          }

          /**
           * Dan 2026-08-19: TOURNAMENTS RUN. THEY DO NOT CANCEL.
           *
           * This used to cancel any tournament still short of min_players 30
           * minutes after its start time. That single branch was responsible
           * for essentially every cancellation on the platform: over two days,
           * 557 of 562 cancelled tournaments were short by exactly ONE player
           * (363 at 2/3, 138 at 5/6, 56 at 8/9). Horses are seeded at creation
           * leaving a seat for a human, and when no human took it the game was
           * deleted instead of dealt.
           *
           * A real poker room fills the seat. Past its start time and still
           * short, we top the field up with horses and let the normal start
           * logic fire on the next pass — the buy-in stays in play, the prize
           * pool stands, and the player who registered gets the game they paid
           * for. If the horse pool cannot deliver right now we simply try
           * again next pass; waiting is always better than destroying a game.
           */
          /**
           * ── MTT PRE-START HORSE RAMP (Dan 2026-08-23, standard practice) ──
           *
           * "HORSES NEED TO BE REGISTERING FOR MTT TOURNAMENTS UP TO AN HOUR
           *  BEFORE THE TOURNAMENT STARTS. PLAYERS DON'T JUMP IN AND PLAY
           *  TOURNAMENTS THAT HAVE NO PLAYERS IN THEM."
           *
           * This is the ONLY place the rule lives, deliberately. Seeding used
           * to be spread across creation time (recurring service), spawn time
           * (scheduled service) and past-start rescue (below), and an event
           * that missed all three - which a day-ahead scheduled MTT always did
           * - simply sat at 0 until its clock ran out. Putting the ramp in the
           * discovery loop means every REGISTERING tournament gets it, however
           * it was created, without each creator having to remember.
           *
           * The target curve and its safety properties are documented on
           * mttPrestartHorseTarget. The two that matter here: it never exceeds
           * max_players - 1, so it cannot trip the `maxReached` gate below and
           * start an event early; and it returns 0 for seat-first games, whose
           * rule is bought seats, not registrations.
           */
          const msUntilStart = startTime - now;
          if (
            !poolFinalized &&
            msUntilStart > 0 &&
            msUntilStart <= mttHorsePrestartWindowMs(tournament)
          ) {
            const lastRamp = this.lastMttRampAt.get(tournament.id) ?? 0;
            if (now - lastRamp >= MTT_PRESTART_TICK_MS) {
              // The whole decision - window, curve, seat-first exclusion, pool
              // cap and per-tick step - is inside this pure function, so the
              // rule is tested without a database and this call site cannot
              // drift from it.
              const rampTarget = mttPrestartHorseTarget({
                tournamentId: tournament.id,
                isFree: mttIsFreeEntry(tournament),
                msUntilStart,
                maxPlayers: tournament.effective_max_players,
                format_contract: tournament.format_contract,
                variant: String(tournament.variant ?? ''),
                currentPlayers: tournament.current_players ?? 0,
                // Keep regular prestart fields small; the complete funded plan
                // continues through late registration instead of buying 100 up front.
                guaranteedPrize: Number(tournament.guaranteed_prize) || 0,
                prizePool: Number((tournament as { prize_pool?: unknown }).prize_pool) || 0,
                buyInPrizeShare: mttGuaranteeEntryAmount(tournament),
              });
              const redeemTickets =
                ticketEligible(tournament) && ticketTargets?.has(tournament.id) === true;
              /* The fleet's last ask for this event was declined because no
                 person is entered (humanDemandHorseSupply.ts): the answer is
                 known for the next minute, so the ask is not launched. Ticket
                 delivery keeps its own cadence. */
              const waitsOnDemand = this.tournamentRecurring.horseSupplyWaitsOnDemand(
                tournament.id,
                now
              );
              if ((rampTarget > 0 && !waitsOnDemand) || redeemTickets) {
                this.launchDiscoveryTopUp(
                  tournament.id,
                  generation,
                  async () => {
                    this.lastMttRampAt.set(tournament.id, now);
                    const rampAdded = await this.tournamentRecurring.topUpWithHorses(
                      tournament.id,
                      rampTarget,
                      { pass: topUpPass, redeemTickets }
                    );
                    if (rampAdded > 0) {
                      console.log(
                        `[GameServer] Pre-start ramp: +${rampAdded} into "${tournament.name}" ` +
                          `(${tournament.current_players} -> target ${rampTarget}, ` +
                          `${Math.round(msUntilStart / 60000)}m to start)`
                      );
                    }
                  },
                  'GameServer.Tournament_discovery_error'
                );
              }
            }
          }

          if (needsPastStartTopUp) {
            /* A REGULAR SEAT-FIRST BOARD NEVER BELONGS TO THE PAST-START FULL-FIELD
               WALK (2026-11-10 & Dan 2026-11-22):
                - Any seat-first board with a seat sold climbs its ladder one rung
                  at a time in the fast lane (fillPartialSeatFirstGame), or fills
                  within 3-7 minutes when a human sits.
                - Empty 0/3 Spins (spin-v1) and 0/2 Heads-Up SNGs (sng-v1, 2-max)
                  stay intentionally empty for humans to sit down and start (Dan
                  2026-11-22); TournamentRecurringService seeds a bounded subset
                  up to SPIN_BOARD_OPEN_TARGET / SNG_BOARD_OPEN_TARGET.
               Only an empty legacy seat-first-satellite-v1 feeder keeps this
               past-start path. */
            if (
              isSngOrSpin &&
              (rosterByTournament.get(tournament.id) !== 0 ||
                tournament.format_contract !== 'seat-first-satellite-v1')
            )
              continue;
            /**
             * Dan 2026-08-19: fill to a FULL FIELD, every format.
             *
             * "ALLOW HORSES TO FILL ALL SEATS FOR SIT N GO'S AND MTT AND SPINS"
             *
             * SNG/Spin only ever start when full, so max_players was always the
             * right target for them. MTTs used to be topped up to min_players
             * only — enough to start, but a 50-seat event running 6-handed.
             * They now aim for a full field too. topUpWithHorses can only seat
             * horses that are genuinely free (not in another tournament, not
             * sitting at an open table), so asking for max_players fills the
             * event as far as the pool allows and never starves cash games.
             */
            const target = tournament.effective_max_players ?? minPlayers;

            /* AN EVENT NOBODY ENTERED IS CANCELLED (2026-10-15). See
               tournament/emptyPastStartEvent.ts: no entrant on a complete
               roster read, thirty minutes past start, and a top-up that has
               already come back empty. Nothing is refunded because nothing was
               paid; atomic_cancel_tournament writes the receipt. A club whose
               horses can fill the event is filled by the top-up below first. */
            const emptyClock = this.pastStartTopUpClock.get(tournament.id);
            const emptyEvent: EmptyPastStartEvent = {
              seatFirst: isSngOrSpin,
              poolFinalized,
              rosterCount: rosterByTournament.get(tournament.id),
              currentPlayers: tournament.current_players,
              startTimeMs: startTime,
              nowMs: now,
              /* This process's count, or the one the previous process wrote
                 down (2026-10-26): a restart forgets the first, not the second. */
              emptyTopUps: Math.max(
                emptyClock?.misses ?? 0,
                durableEmptyTopUps.get(tournament.id) ?? 0
              ),
              /* A satellite the fleet is holding its horses out of until a
                 person enters (2026-12-07): cancelled a minute past its start,
                 not thirty, because no top-up is coming. */
              heldForDemand: this.tournamentRecurring.satelliteHeldForDemand(tournament.id, now),
            };
            /* A CANCEL DOES NOT WAIT FOR A TOP-UP THAT CANNOT ADD ANYONE
               (2026-11-20). Due on every count but the empty top-up: ask once
               whether the host pool holds any horse. None means no top-up can
               ever fill it, so the shared top-up queue (starved after every
               restart) no longer decides when it is cancelled. */
            if (emptyEventAwaitsOnlyItsTopUp(emptyEvent)) {
              emptyEvent.hostPoolHasHorse = await this.readEmptyEventHostPoolHorse(
                tournament.id,
                now
              );
            }
            if (shouldCancelEmptyPastStartEvent(emptyEvent)) {
              const fixedSatellite =
                tournament.format_contract === 'sng-v1' && isFixedSngSatellite(tournament);
              const askedAt = emptyClock?.cancelAskedAt ?? 0;
              if (now - askedAt >= EMPTY_PAST_START_CANCEL_RETRY_MS) {
                this.launchEmptyEventCancel(tournament.id, generation, async (canContinue) => {
                  const settled = this.pastStartTopUpClock.get(tournament.id);
                  this.pastStartTopUpClock.set(tournament.id, {
                    at: settled?.at ?? now,
                    misses: settled?.misses ?? 0,
                    cancelAskedAt: now,
                  });
                  // A fixed feeder's start_time opens its fill window. Only its target
                  // going away can expire the board. Recheck target and roster under lock.
                  // Admit this original cancellation through a hand-settlement gap,
                  // retaining its single-flight owner and stop/freeze boundary.
                  const { data: receipt, error: cancelError } = await throughCancellationLane(
                    () =>
                      fixedSatellite
                        ? supabase.rpc('fn_ca_expire_empty_fixed_sng_satellite', {
                            p_tournament_id: tournament.id,
                          })
                        : supabase.rpc('atomic_cancel_tournament', {
                            p_tournament_id: tournament.id,
                            p_admin_id: null,
                          }),
                    undefined,
                    canContinue
                  );
                  if (cancelError && isCancellationLaneBusy(cancelError)) {
                    // The lane's try-lock refused before any write: not a failure,
                    // just not now. Ask again in a minute, one event at a time.
                    const busy = this.pastStartTopUpClock.get(tournament.id);
                    this.pastStartTopUpClock.set(tournament.id, {
                      at: busy?.at ?? now,
                      misses: busy?.misses ?? 0,
                      cancelAskedAt: laneBusyCancelAskedAt(now),
                    });
                    console.log(
                      `[GameServer] empty past-start event ${String(tournament.id).slice(0, 8)} ` +
                        `waits for the cancellation lane (${cancelError.message}); asking again in a minute`
                    );
                    return;
                  }
                  if (cancelError) {
                    reportError(
                      new Error(
                        `[GameServer] empty past-start event ${tournament.name} (${String(
                          tournament.id
                        ).slice(0, 8)}) was not cancelled: ${cancelError.message}`
                      ),
                      'GameServer.empty_past_start_event_cancel_refused',
                      { tournamentId: tournament.id }
                    );
                    return;
                  }
                  if (fixedSatellite && receipt?.fully_settled !== true) return;
                  console.log(
                    `[GameServer] Cancelled "${tournament.name}" (${String(tournament.id).slice(
                      0,
                      8
                    )}): nobody entered it, it is ${Math.round(
                      (now - startTime) / 60_000
                    )} minute(s) past its start and ${
                      emptyEvent.heldForDemand === true
                        ? 'no horse enters a satellite before a person does'
                        : 'no horse could fill it'
                    }; nothing to refund`
                  );
                  await this.recordPastStartTopUpOutcome(tournament.id, null);
                });
                continue;
              }
              if (!fixedSatellite) continue;
            }

            /* At most every 45 s (the ramp's MTT_PRESTART_TICK_MS), and an event
               that keeps coming back empty is asked half as often each time, up
               to PAST_START_TOP_UP_MAX_INTERVAL_MS - the same backoff
               fillPartialSeatFirstGame applies, for the same reason: every ask
               is reads, and a seat RPC that is refused has still taken its
               tournament's lane, the horse's missions lock and the maintenance
               boundary. A pass of seconds would otherwise re-ask every board
               every few seconds. */
            const clock = this.pastStartTopUpClock.get(tournament.id);
            const misses = clock?.misses ?? 0;
            const every = Math.min(
              MTT_PRESTART_TICK_MS * 2 ** Math.min(misses, 4),
              PAST_START_TOP_UP_MAX_INTERVAL_MS
            );
            if (!clock || now - clock.at >= every) {
              this.launchDiscoveryTopUp(
                tournament.id,
                generation,
                async () => {
                  this.pastStartTopUpClock.set(tournament.id, { at: now, misses });
                  const added = await this.tournamentRecurring.topUpWithHorses(
                    tournament.id,
                    target,
                    { pass: topUpPass }
                  );
                  /* A partner hold refusing the ask is a deliberate wait,
                     not an empty pool: it does not back the event off. So is a
                     satellite the fleet holds its horses out of until a person
                     enters (2026-12-07): it is asked again every tick, which
                     keeps that answer current for the cancel above and serves
                     a person who enters within the tick. */
                  const held =
                    added === 0 &&
                    (this.tournamentRecurring.seatFirstPartnerHoldUntil(tournament.id) >
                      Date.now() ||
                      this.tournamentRecurring.satelliteHeldForDemand(tournament.id));
                  const settledMisses = added > 0 ? 0 : held ? misses : misses + 1;
                  this.pastStartTopUpClock.set(tournament.id, { at: now, misses: settledMisses });
                  /* Durable only where it decides anything: an event with no
                     entrant, whose cancellation reads it after a restart. */
                  if (rosterByTournament.get(tournament.id) === 0 && !held) {
                    await this.recordPastStartTopUpOutcome(
                      tournament.id,
                      added > 0
                        ? null
                        : Math.max(settledMisses, durableEmptyTopUps.get(tournament.id) ?? 0)
                    );
                  }
                  if (added > 0) {
                    console.log(
                      `[GameServer] Filled "${tournament.name}" with ${added} player(s) toward ${target} seats - running it instead of cancelling`
                    );
                  }
                  /* A SEAT-FIRST BOARD THIS TOP-UP COMPLETED STARTS NOW
                     (2026-10-11), exactly as the fast lane's fill does. It
                     waited for the next fast-lane poll: 237 Spins in 50
                     minutes, 71 late, the start 0.77 s behind the fill at
                     p50. Seats are never unsold on a REGISTERING board, so
                     the count this pass read plus what this top-up added is
                     a floor; a board this cannot prove full is left to the
                     fast lane. The ask is kept until this top-up settles. */
                  if (isSngOrSpin && added > 0 && paidSeats + added >= target) {
                    this.startFilledSeatFirstBoard(tournament.id, target);
                  }
                },
                'GameServer.past_start_top_up_failed'
              );
            }
            // Re-evaluate on the next discovery pass with the refreshed count.
            continue;
          }
        }

        // Pending funding remains owned by discoveryJobs and its per-id cap.
        // No later row or board read needs to await another event's funding.
        await this.recoverLateSatelliteTickets(ticketTargets, topUpPass, generation);

        /**
         * ── FULLY PAID BUT NEVER STARTED (2026-08-24 audit, P2-7) ──
         *
         * Every other watchdog on the platform proves a game is broken by
         * finding evidence it PLAYED: the played-but-REGISTERING sweep below
         * needs an eliminated/winner/finished row, the decided-but-RUNNING
         * sweep needs an elimination. A game that never dealt a card cannot
         * produce either, so a heads-up that sold both its seats and then sat
         * there was invisible to all of them — measured at 85 minutes on
         * 2026-08-24, with the money already taken.
         *
         * The evidence THIS one runs on is the only evidence such a game has:
         * every seat it sells is sold, and it is still REGISTERING. The
         * failure it catches is specifically a tournamentEngines slot held by
         * a manager that is no longer running — the top of this loop skips
         * every id in that map, so such a game is never looked at again by
         * anything.
         */
        {
          const stallNow = Date.now();
          const stillSeatFirst = new Set(seatFirstRows.map((t) => String(t.id)));
          for (const id of this.seatFirstFullSince.keys()) {
            if (!stillSeatFirst.has(id)) this.seatFirstFullSince.delete(id);
          }

          for (const t of seatFirstRows) {
            if (!this.directAdmissionIsCurrent(generation)) break;
            // THE FREEZE IS TOTAL (Dan 2026-09-03): a seat-first start seats its
            // players and a partial fill buys horses in.
            if (isMaintenanceFrozen()) break;
            const id = String(t.id);
            const seats = Number(t.max_players) || 0;
            const paid = paidSeatsByTournament.get(id) ?? 0;

            if (seats <= 0 || paid < seats) {
              // Still filling, or a seat opened up again. Not a stall.
              this.seatFirstFullSince.delete(id);
              continue;
            }
            const fullSince = this.seatFirstFullSince.get(id) ?? null;
            if (fullSince === null) {
              // First pass that saw it full — start the clock, judge nothing.
              this.seatFirstFullSince.set(id, stallNow);
              continue;
            }
            if (
              !seatFirstStartStalled({
                paidSeats: paid,
                maxPlayers: seats,
                fullSinceMs: fullSince,
                now: stallNow,
                stallMs: SEAT_FIRST_START_STALL_MS,
              })
            ) {
              continue;
            }
            /* A parked launch is not a stall this watchdog can cure: the
               front door would refuse the force-start anyway, and reporting
               "force-starting" every stall window for a game the authority
               has refused would be a lie in error reporting. The clock is left
               running, so the pass after the park ends acts at once. */
            if (spinLaunchParks.isParked(id, stallNow)) continue;

            const held = this.tournamentEngines.get(id);
            if (held && !held.isRunning()) {
              // A finished or dead manager still owning the map slot IS the
              // bug: the start gate at the top of this loop skips it forever.
              this.retireTournamentManagerInDiscovery(
                id,
                held,
                'GameServer.seat_first_stalled_manager_stop_failed'
              );
            }
            if (this.tournamentEngines.has(id)) continue;

            reportError(
              new Error(
                `[GameServer] ${t.name} (${id.slice(0, 8)}) fully paid ${paid}/${seats} and ` +
                  `still REGISTERING after ${Math.round((stallNow - fullSince) / 60000)}m - force-starting`
              ),
              'GameServer.seat_first_fully_paid_never_started'
            );

            this.launchDiscoveryJob(
              this.ensureTournamentManagerAdmission(
                id,
                'start',
                `Force-starting fully paid seat-first game ${t.name}`,
                generation
              ),
              'GameServer.seat_first_stall_start_failed',
              { tournamentId: id }
            );
            // Re-arm the clock rather than clearing it: if this start does not
            // take either, the next attempt is one stall window away and not
            // one five-second pass away.
            this.seatFirstFullSince.set(id, stallNow);
          }
        }

        /*
         * RUNNING re-adoption is not in this pass any more (2026-09-11). It has
         * its own lane, discoverRunningResumes() below: this pass walks every
         * REGISTERING tournament and awaits a horse top-up for each, which
         * after a thaw measured ~2.5s apiece against 353 of them - a pass of
         * ~15 minutes. With the re-adoption budget applied once per pass, 25
         * resumes per 15 minutes could never re-adopt 737 RUNNING tournaments
         * between two hourly restarts.
         */

        // Keep running-ticket timestamps through their existing throttle and
        // retain any unresolved owner. Other departed events can be forgotten.
        if (
          this.lastMttRampAt.size > 0 ||
          (this.guaranteedMttWaits?.size ?? 0) > 0 ||
          this.pastStartTopUpClock.size > 0 ||
          this.registeringButFinalizedReported.size > 0 ||
          spinLaunchParks.size > 0
        ) {
          const stillRegistering = new Set((registering || []).map((r) => String(r.id)));
          for (const [id, lastAttempt] of this.lastMttRampAt) {
            if (
              !stillRegistering.has(id) &&
              !this.tournamentTopUpsInFlight.has(id) &&
              Date.now() - lastAttempt >= MTT_PRESTART_TICK_MS
            )
              this.lastMttRampAt.delete(id);
          }
          for (const id of this.pastStartTopUpClock.keys()) {
            if (!stillRegistering.has(id)) this.pastStartTopUpClock.delete(id);
          }
          for (const id of this.guaranteedMttWaits?.keys() ?? []) {
            if (!stillRegistering.has(id) && !this.emptyEventCancelsInFlight.has(id))
              this.guaranteedMttWaits?.delete(id);
          }
          for (const id of this.registeringButFinalizedReported) {
            if (!stillRegistering.has(id)) this.registeringButFinalizedReported.delete(id);
          }
          for (const id of this.finalizedFinishAttempt.keys()) {
            if (!stillRegistering.has(id)) this.finalizedFinishAttempt.delete(id);
          }
          // The park registry is bounded the same way (2026-09-10): a park
          // gates a 'start', and a Spin that has left REGISTERING (RUNNING,
          // COMPLETED, CANCELLED) can never be started again. Only entries
          // older than this pass's board read are judged by it.
          spinLaunchParks.retain(stillRegistering, registeringReadAt);
        }

        // Clean up completed tournaments
        for (const [id, tm] of this.tournamentEngines) {
          if (!tm.isRunning()) {
            this.retireTournamentManagerInDiscovery(
              id,
              tm,
              'GameServer.tournament_completed_cleanup_failed'
            );
          }
        }

        // Bound the tournament-owned table set to what is still owned. See the
        // field's own comment for the three things its unbounded growth broke.
        this.pruneTournamentOwnedTables();

        // ── STUCK COMPLETING RECOVERY ──
        // A tournament that has been COMPLETING for more than five minutes is
        // recovered: paid what it still owes, then completed. The dwell is
        // measured by this process (tournament/completingDwell.ts) because
        // nothing maintains `updated_at` on this path, and it is what keeps the
        // recovery off the back of a finish that is still paying - the row is
        // flipped to COMPLETING BEFORE the money moves, and a manager leaves
        // `tournamentEngines` the moment it stops.
        const stuckTournaments = await readCompletingBoard<{
          id: string;
          name: string | null;
          status: string;
        }>('id, name, status', {
          shouldContinue: () => this.directAdmissionIsCurrent(generation),
        });
        if (!this.directAdmissionIsCurrent(generation)) break;

        // An unreadable scan is not an empty one: forgetting every dwell here
        // would restart all five-minute clocks on a transient error, which is
        // the one way this gate could hold a genuinely stuck row forever.
        if (!stuckTournaments) {
          reportError(
            new Error(
              '[GameServer] COMPLETING scan incomplete or unreadable - dwell clocks kept, nothing recovered this pass'
            ),
            'GameServer.completing_scan_failed'
          );
        } else {
          const dwell = selectCompletingDue(
            (stuckTournaments || []).map((t) => String(t.id)),
            this.completingFirstSeenAt,
            Date.now()
          );
          this.completingFirstSeenAt = dwell.seenAt;
          const dueIds = new Set(dwell.due);
          for (const stuck of stuckTournaments || []) {
            // Each recovery is several serial round trips. A pass over a large
            // COMPLETING board must not hold shutdown's discovery drain open
            // for the rest of the board: stop at the fence, as every other
            // per-event loop in this pass does.
            if (!this.directAdmissionIsCurrent(generation)) break;
            // A durable original request is a continuation, not a reconstructed
            // five-minute recovery. Use the same leased manager admission now.
            if (await this.admitOriginalTerminalContinuation(stuck.id, generation)) continue;
            if (!this.directAdmissionIsCurrent(generation)) break;
            if (!dueIds.has(String(stuck.id))) continue;
            /* A MANAGER THAT NEVER CAME BACK (2026-09-06). See
               managerHasOverstayed. Past the grace the registered manager is
               the thing that is stuck, not the thing that will fix it. */
            const lingering = this.tournamentEngines.get(String(stuck.id));
            if (lingering && managerHasOverstayed(dwell.seenAt.get(String(stuck.id)), Date.now())) {
              reportError(
                new Error(
                  `[GameServer] ${stuck.name} (${String(stuck.id).slice(0, 8)}) has been COMPLETING past the managed grace with its manager still registered - its finish never returned. Stopping the manager and recovering.`
                ),
                'GameServer.completing_manager_overstayed'
              );
              this.retireTournamentManagerInDiscovery(
                String(stuck.id),
                lingering,
                'GameServer.completing_manager_stop_failed'
              );
            }
            if (!this.tournamentEngines.has(stuck.id)) {
              // No active engine managing this tournament - it's truly stuck.
              // TOURNEY-AUDIT 2026-07-24: recovery now PAYS remaining players
              // (winner + unpaid ITM places) before completing - the old path
              // flipped straight to COMPLETED and the winner's prize vanished.
              console.warn(
                `[GameServer] Recovering stuck COMPLETING tournament: ${stuck.name} (${stuck.id.slice(0, 8)})`
              );
              await recoverStuckCompletingTournaments('discovery-watchdog', stuck.id);
            }
          }
        }

        /**
         * ═══════════════════════════════════════════════════════════════════
         *  A SPIN THAT IS OVER MUST END (round 18, 2026-08-30)
         * ═══════════════════════════════════════════════════════════════════
         *
         * Found by sweeping production rather than by reading code. EVERY
         * RUNNING spin older than five minutes was stuck — nine of nine:
         *
         *     live stacks <= 1 on all nine (a winner IS determinable)
         *     no hand dealt for 17 to 450 minutes
         *     1,093 chips of prize_pool unpaid
         *     average 147 minutes stuck, worst 7.7 hours
         *
         * A healthy spin never appears in that list; it finishes in minutes.
         * So the shape is unambiguous and had zero false positives across the
         * whole live board.
         *
         * WHY IT HAPPENS. Players LEAVE the felt — `table_seats.left_at` is
         * set — while `tournament_players.status` stays `playing`. The engine
         * therefore counts a player who is gone as still in the game, waits
         * for an action that is never coming, and never reaches the "one
         * player left" that would finish it. The chips sit on the table and
         * the prize sits unpaid.
         *
         * WHY THE EXISTING SWEEP DOES NOT CATCH IT. There is one, and it is
         * startup-only with a TWELVE HOUR threshold plus a no-hands-in-the-
         * last-hour test. Twelve hours is a reasonable floor for an MTT and
         * meaningless for a format designed to last minutes.
         *
         * WHAT THIS DOES. It never cancels — Dan 2026-08-19, "TOURNAMENTS
         * RUN. THEY DO NOT CANCEL." It claims the row with the same
         * CAS-guarded RUNNING -> COMPLETING flip the 12-hour path uses, so a
         * live engine mid-finish always wins the race, then hands it to
         * `recoverStuckCompletingTournaments`, which ranks the remaining
         * players by chips, assigns the places and pays the structure. The
         * money reaches whoever earned it.
         *
         * The thresholds are deliberately well clear of a healthy game: the
         * reveal alone holds dealing for 16.6s, so "no hand for three
         * minutes" cannot fire during a start, and `started_at` older than
         * five minutes puts another wall in front of it.
         */
        if (Date.now() - this.lastSeatFirstFinishSweepAt > 60 * 1000) {
          this.lastSeatFirstFinishSweepAt = Date.now();
          this.launchDiscoveryJob(
            this.finishSeatFirstGamesThatAreOver(),
            'GameServer.seat_first_finish_sweep_error'
          );
        }

        /**
         * ── PUT BACK THE FELT SOMETHING ELSE TOOK AWAY (2026-08-31) ─────────
         *
         * See liveTournamentTableRecovery.ts for the two production outages
         * this exists for. Same cadence and the same fire-and-forget shape as
         * the finish sweep above: a minute is far faster than the hours these
         * husks actually sat for, and the pass is three bounded reads on a
         * healthy board.
         */
        if (Date.now() - this.lastClosedTableReopenSweepAt > 60 * 1000) {
          this.lastClosedTableReopenSweepAt = Date.now();
          this.launchDiscoveryJob(
            this.reopenTablesClosedUnderLiveTournaments(),
            'GameServer.closed_table_reopen_sweep_error'
          );
        }

        /**
         * ── A DARK EVENT GETS ITS MANAGER REBUILT, AND A FAILING RESUME IS
         *    PAGED (2026-10-08) ────────────────────────────────────────────
         *
         * See rebuildManagersOfDarkTournaments() and
         * pageLongFailingResumes(). Same cadence and shape as the sweeps
         * above; one bounded RPC on a healthy board.
         */
        if (Date.now() - this.lastDarkTournamentSweepAt > 60 * 1000) {
          this.lastDarkTournamentSweepAt = Date.now();
          this.launchDiscoveryJob(
            this.rebuildManagersOfDarkTournaments(),
            'GameServer.dark_tournament_sweep_error'
          );
          this.launchDiscoveryJob(
            this.pageLongFailingResumes(),
            'GameServer.failing_resume_page_error'
          );
        }

        /**
         * ── A STRANDED PLAYER IS BROUGHT BACK TO THE FELT (2026-09-01) ──────
         *
         * The reopen sweep above declines when the tournament still owns an
         * open table, and it is right to: the repair for a player left on a
         * CLOSED table is to move them to the felt that is already open, not
         * to put a second felt under the game. Nothing did that, and the state
         * fell between all three existing sweeps, so "$100 Freeroll - 12:00 AM"
         * sat RUNNING and silent for 5h21m with two entrants, one on each side
         * of a closed table. See tournament/orphanedSeatRepair.ts.
         *
         * Same cadence and the same fire-and-forget shape as its neighbours.
         */
        if (Date.now() - this.lastOrphanSeatSweepAt > 60 * 1000) {
          this.lastOrphanSeatSweepAt = Date.now();
          this.launchDiscoveryJob(
            this.repairOrphanedTournamentSeats(),
            'GameServer.orphan_seat_repair_sweep_error'
          );
        }

        // Conservation: per-event money in vs money out (prizes + bounties +
        // refunds + booked rake + funded overlay). Every 6 hours; anything
        // beyond tolerance files a deduped financial_alert. This is the
        // invariant that would have caught both the minted overlays and the
        // HU shortfalls on day one.
        if (Date.now() - this.lastConservationAt > 6 * 60 * 60 * 1000) {
          this.lastConservationAt = Date.now();
          try {
            const { data: cons, error: consErr } = await supabase.rpc(
              'fn_tournament_money_conservation',
              { p_since_days: 7, p_tolerance: 1.0, p_limit: 500 }
            );
            if (consErr) {
              reportError(
                new Error(`[GameServer] conservation sweep failed: ${consErr.message}`),
                'GameServer.conservation_sweep_failed'
              );
            } else if (Number(cons?.flagged) > 0) {
              console.log(
                `[GameServer] Conservation sweep: ${cons.flagged} event(s) flagged (retained ${cons.retained_chips}, unfunded ${cons.unfunded_chips})`
              );
            }
          } catch (consEx) {
            reportError(consEx, 'GameServer.conservation_sweep_threw');
          }
        }

        // ── NO RESULT WITHOUT A HAND (2026-09-01) ──
        // Seven events in the fortnight to 2026-08-30 were COMPLETED with a
        // full set of finishing places, a stamped winner and 775.00 chips paid
        // between five of them, and hand_history holds not one hand for any of
        // them. The recovery had sorted a field in which every survivor held
        // exactly starting_chips. The guard in tournamentRecovery stops that
        // being invented again; this is what makes the CLASS visible, so a new
        // cause arriving by another route cannot be silent for a fortnight the
        // way that one was. It reports and moves no money.
        // Its OWN timer: a check gated on another job's clock runs once at
        // boot and then effectively never.
        if (Date.now() - this.lastNoHandResultCheckAt > 6 * 60 * 60 * 1000) {
          this.lastNoHandResultCheckAt = Date.now();
          try {
            const { data: nh, error: nhErr } = await supabase.rpc(
              'fn_detect_results_without_a_hand',
              {}
            );
            if (nhErr) {
              reportError(
                new Error(`[GameServer] no-hand result check failed: ${nhErr.message}`),
                'GameServer.no_hand_result_check_failed'
              );
            } else if (Number(nh?.flagged) > 0) {
              console.log(
                `[GameServer] No-hand result check: ${nh.flagged} event(s) ranked without a hand (${nh.chips_paid} chips paid, ${nh.alerts_raised} new alert(s), ${nh.parked_completing} held in COMPLETING)`
              );
            }
          } catch (nhEx) {
            reportError(nhEx, 'GameServer.no_hand_result_check_threw');
          }
        }

        /* ── UNFILLED-SPIN REFUND, ON THE ENGINE'S OWN CLOCK (2026-08-31) ──
         * A Spin is seat-first: you pay when you sit. Nothing bounded the
         * wait for the third seat, so a game that never filled held every
         * seated player's chips indefinitely - worst observed 76,648s, 21
         * hours. fn_spin_expire_unfilled cancels those through
         * atomic_cancel_tournament, which refunds; it never touches a
         * full-but-unstarted game, and the timeout is a config row
         * (spin_fill_policy, 0 disables).
         *
         * IT ALSO RUNS FROM THE WORLD HUB SWEEP, AND THAT IS DELIBERATE
         * DUPLICATION. The RPC is idempotent - it only ever acts on games
         * that are still open, unstarted and past the policy - so two callers
         * cost nothing and either one alone is sufficient. Verified on the
         * day this shipped: /api/cron/spin-sweep had not fired for 37 minutes
         * on a fifteen-minute schedule while the engine's own timers kept perfect time.
         * Money owed back to a player must not wait on the least reliable
         * clock available; this is the same reasoning as the back-pay above,
         * whose comment says a repair gated on another job's clock runs at
         * boot and then effectively never. */
        // THE FREEZE IS TOTAL (2026-11-21, H10): unfilled-spin expiry cancels
        // lobbies via atomic_cancel_tournament (writing table_seats.left_at and
        // refunding chips). Because lastSpinExpireAt starts at 0 on boot, an
        // unguarded pass fires immediately after adopting an active freeze.
        // Skipping while frozen leaves lastSpinExpireAt untouched so the first
        // pass after thaw runs immediately.
        if (!isMaintenanceFrozen() && Date.now() - this.lastSpinExpireAt > 10 * 60 * 1000) {
          this.lastSpinExpireAt = Date.now();
          try {
            const { data: exp, error: expErr } = await supabase.rpc('fn_spin_expire_unfilled', {
              p_limit: 50,
            });
            if (expErr) {
              reportError(
                new Error(`[GameServer] unfilled-spin expiry failed: ${expErr.message}`),
                'GameServer.spin_expire_unfilled_failed'
              );
            } else if (exp?.ok === false || Number(exp?.failed) > 0) {
              reportError(
                new Error(
                  `[GameServer] unfilled-spin expiry batch failed: ${Number(exp?.failed) || 0} ` +
                    `failure(s), ${Number(exp?.expired) || 0} expired`
                ),
                'GameServer.spin_expire_unfilled_failed'
              );
            } else if (Number(exp?.expired) > 0) {
              console.log(
                `[GameServer] Unfilled-spin expiry: ${exp.expired} game(s) cancelled and refunded, ` +
                  `${exp.chips_refunded} chips returned (timeout ${exp.timeout_minutes}m)`
              );
            }
          } catch (expEx) {
            reportError(expEx, 'GameServer.spin_expire_unfilled_threw');
          }
        }

        /* ── THE 3:00 AM LOBBY CLOSE (owner, 2026-11-03) ──
         * "ALL SPINS AND SIT N GO'S STOP AT 3AM TO INSURE THERE ARE NONE
         * RUNNING BEFORE THE GAMES ALL SHUT DOWN." From 3:00 the database
         * refuses every new Spin or Sit & Go entry and this engine opens no new
         * board (maintenance/dailyWindow.ts), but a lobby opened at 2:55 would
         * still hold its seated players' buy-ins through the 4:00 to 6:00
         * window. Every minute from 3:00 to 6:00 Chicago this asks
         * fn_daily_window_close_seat_first_lobbies to cancel each one that is
         * open, unstarted and not full, through atomic_cancel_tournament, which
         * refunds buy-in and fee and writes the receipt. A full game is left to
         * deal. It is the engine's call because only the engine (service_role)
         * may cancel a game somebody has entered; the database's own watchdog
         * (smarter_private.daily_window_lobby_watchdog) pages if any lobby is
         * still open at 4:00. The RPC only acts on open games, so a repeat or a
         * second engine costs nothing. */
        // THE FREEZE IS TOTAL (2026-11-21, H10): 3 AM lobby close cancels
        // open used Spin/SNG lobbies via atomic_cancel_tournament (vacating
        // table_seats and refunding chips). Without this gate, any break or
        // cutover crossing 03:00 America/Chicago (09:00 UTC) mutates seats
        // during the freeze (measured 2026-11-16 09:00:06Z and 2026-11-21
        // 09:00:04Z in run 44887083680). Leaving lastLobbyCloseAt untouched
        // ensures the first pass after thaw closes every open lobby at once.
        if (
          !isMaintenanceFrozen() &&
          !spinSngBoardsOpen(new Date()) &&
          Date.now() - this.lastLobbyCloseAt > 60 * 1000
        ) {
          this.lastLobbyCloseAt = Date.now();
          try {
            const { data: lc, error: lcErr } = await supabase.rpc(
              'fn_daily_window_close_seat_first_lobbies',
              { p_limit: 10 }
            );
            if (lcErr) {
              reportError(
                new Error(`[GameServer] 3 AM lobby close failed: ${lcErr.message}`),
                'GameServer.daily_window_lobby_close_failed'
              );
            } else if (lc?.ok === false || Number(lc?.failed) > 0) {
              reportError(
                new Error(
                  `[GameServer] 3 AM lobby close: ${Number(lc?.failed) || 0} failure(s), ` +
                    `${Number(lc?.closed) || 0} closed`
                ),
                'GameServer.daily_window_lobby_close_failed'
              );
            } else if (Number(lc?.closed) > 0) {
              console.log(
                `[GameServer] 3 AM lobby close: ${lc.closed} Spin/Sit & Go lobby(ies) cancelled and refunded`
              );
            }
          } catch (lcEx) {
            reportError(lcEx, 'GameServer.daily_window_lobby_close_threw');
          }
        }

        /* The former UNBANKED FEE RE-QUEUE (fn_requeue_unbanked_fees, every 30
           minutes) is intentionally gone (2026-09-22). It turned an unqueueable
           rake or BBJ-drop failure alert back into a queue row. The rake and
           BBJ drop of an accepted hand are carried by its post-commit envelope,
           which the only hand door refuses to commit without, and banked in one
           transaction, so that failure has no production writer left: the last
           such alert was raised on 2026-09-08. A re-queue here would put a
           second, timer-driven door back on money the hand already owns. */

        /* The former PLAYED-BUT-STILL-REGISTERING repair is intentionally
           gone. It was compensating for start() dealing before its lifecycle
           transition committed. Launch setup now completes through one
           immutable receipt transaction and dealer admission happens only
           afterwards, so that state is structurally impossible. Keeping a
           periodic direct relabel would create a second, receipt-free door to
           RUNNING and turn a fixed invariant back into reconciliation. A
           production pre-deploy proof on 2026-09-07 found zero legacy rows. */

        // ── STALLED DECIDED-BUT-RUNNING RECOVERY (2026-08-21) ──
        // A tournament whose LAST elimination was processed but whose finish
        // check never ran (engine restart in the gap) stays RUNNING forever:
        // the survivor sits in status='playing' with no position, no prize,
        // and an open table where no hand can ever be dealt again. Observed
        // live twice in the 23:00-00:25Z deploy-churn window (two Turbo SNGs,
        // ~2h stalled). Re-adoption does NOT self-heal: the finish check only
        // runs inside elimination processing, and with one player there are
        // no hands, no eliminations, no check. Detect the decided state here,
        // stop any idle engine, and route through the SAME recovery path that
        // rescues stuck-COMPLETING tournaments (ranks survivors, pays via
        // computePlacePrize, closes every player row).
        const decidedCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        const decidedPage = await fetchAllRows<{ id: string; name: string | null }>(
          (cursor, want) => {
            let query = supabase
              .from('tournaments')
              .select('id, name')
              .eq('status', 'RUNNING')
              .lt('started_at', decidedCutoff)
              .order('id', { ascending: true })
              .limit(want);
            if (cursor) query = query.gt('id', cursor);
            return query;
          },
          {
            label: 'GameServer.decidedBoard',
            pageAttempts: 1,
            shouldContinue: () => this.directAdmissionIsCurrent(generation),
          }
        );
        if (!this.directAdmissionIsCurrent(generation)) break;
        // A prefix is neither the whole recovery board nor evidence that a
        // previously held event disappeared. Preserve its held-state evidence.
        if (!decidedPage.complete) {
          reportError(
            new Error('Decided-event board incomplete; no finish owners woken'),
            'GameServer.decided_board_read_failed'
          );
        } else {
          /* EVERY COUNT IN ONE READ (2026-09-11). This loop used to await an
           exact count per tournament: 368 of them at ~110 ms, ~40 s of every
           pass. The counts now come from one keyset-paged read of the playing
           rows, a chunk of tournaments at a time, and the rule the old count
           carried is kept per chunk: a chunk that did not read to the end
           leaves every tournament in it UNKNOWN. See decidedRunningBoard.ts. */
          const decidedBoard = decidedPage.rows;
          const decidedVerdicts = decidedRunningVerdicts(
            await readPlayingCounts(
              decidedBoard.map((t) => String(t.id)),
              (chunk, cursor, want) => {
                let q = supabase
                  .from('tournament_players')
                  .select('id, tournament_id')
                  .eq('status', 'playing')
                  .in('tournament_id', chunk)
                  .order('id', { ascending: true })
                  .limit(want);
                if (cursor) q = q.gt('id', cursor);
                return q;
              }
            )
          );
          if (!this.directAdmissionIsCurrent(generation)) break;
          let decidedUnread = 0;
          let decidedRecoveries = 0;
          const decidedHeld = new Set<string>();
          for (const t of decidedBoard) {
            const verdict = verdictFor(decidedVerdicts, String(t.id));
            // PAYOUT-INTEGRITY: a count we could not read is UNKNOWN, not zero.
            if (verdict.kind === 'unknown') {
              decidedUnread++;
              continue;
            }
            if (verdict.kind === 'live') continue; // still a live contest
            const playingCount = verdict.playingCount;
            const decidedAction = this.decidedOwnerActionFor(String(t.id));
            if (decidedAction.kind === 'held') {
              decidedHeld.add(String(t.id));
              this.noteDecidedEventHeld(String(t.id), String(t.name), playingCount, decidedAction);
              continue;
            }
            /* A REFUSED FINISH IS NOT A STALLED ONE (2026-10-07). This recovery
             is for a finish that never ran. A manager whose finish the
             database refused already holds its own retry at the refusal's
             delay; waking it here (delay zero, earliest wake wins) re-asked
             four Spins every ~10.6 s for a day. Skip it before the stagger,
             so it costs this pass nothing. See awaitsItsOwnFinishRetry. */
            if (this.tournamentEngines.get(String(t.id))?.awaitsItsOwnFinishRetry?.()) continue;
            /* The per-tournament reads were this sweep's only brake: no two
             recoveries could land closer than one round trip apart. Keep that
             spacing, or a board of decided tournaments becomes one burst of
             resumes after a restart and one burst of urgent wakes on every
             pass (decidedRunningBoard.ts). The first recovery never waits. */
            if (decidedRecoveries++ > 0) {
              await this.sleep(DECIDED_RECOVERY_STAGGER_MS);
              if (!this.directAdmissionIsCurrent(generation)) break;
            }
            console.warn(
              `[GameServer] RUNNING tournament ${t.name} (${t.id.slice(0, 8)}) is decided (${playingCount} playing) - recovering the winner`
            );
            const idleTm = this.tournamentEngines.get(String(t.id));
            if (idleTm) {
              idleTm.requestDecidedEliminationSweep('stalled_decided_survivor');
            } else {
              this.launchDiscoveryJob(
                this.ensureTournamentManagerAdmission(
                  String(t.id),
                  'resume',
                  `Resuming decided tournament through its finish owner: ${t.name}`,
                  generation
                ),
                'GameServer.stalled_decided_resume_failed',
                { tournamentId: String(t.id) }
              );
            }
          }
          this.decidedEventsHeldByQuarantine = decidedHeld.size;
          const heldReported = (this.decidedEventsHeldReported ??= new Map());
          for (const id of [...heldReported.keys()]) {
            if (!decidedHeld.has(id)) heldReported.delete(id);
          }
          if (decidedUnread > 0) {
            console.warn(
              `[GameServer] Decided-but-RUNNING sweep could not read the playing count of ${decidedUnread} of ${decidedBoard.length} tournament(s) - skipped this pass, not treated as decided`
            );
          }
        }

        // ── STARTED-BUT-NEVER-DEALT RECOVERY (2026-08-24) ──
        //
        // Measured live during the 03:31-05:1x UTC deploy-churn window: 92
        // RUNNING seat-first games, every seat funded, 2+ players seated,
        // tables at 'waiting' - and not one hand ever dealt. 91 of 92 held no
        // engine lease, and the population did not drain while the engine was
        // healthy and dealing everything else: whatever incarnation started
        // them died before the first deal, and no later incarnation picked
        // them up (or a resumed manager wedged before dealing, which the
        // cleanup above cannot see because isRunning() is still true).
        //
        // No existing sweep covers this state. The played-but-registering
        // sweep demands finished player rows - a never-dealt game has none.
        // The decided-but-running sweep demands playingCount <= 1 - a
        // never-dealt game has a full field. So the paid players sit at a
        // dead felt forever, buy-ins committed.
        //
        // Recovery: preserve the durably completed RUNNING launch. Stop the
        // exact idle manager generation holding the map entry; the ordinary
        // RUNNING discovery path above then resumes it from its existing
        // tables and seats on the next pass. Rewinding to REGISTERING used to
        // erase the lifecycle truth. With an immutable completed launch
        // receipt it also creates an impossible state that no start or resume
        // path may legally adopt.
        //
        // Budgeted to 15 candidates a pass so a pathological backlog cannot
        // turn this sweep into its own outage; in steady state it is empty.
        /**
         * EVERY VARIANT, NOT THE TWO THE FIRST INCIDENT HAPPENED TO CONTAIN
         * (2026-08-25).
         *
         * This sweep shipped filtered to `['sng', 'spin']` because the outage
         * that prompted it was 92 seat-first games. "Started and never dealt"
         * is a property of a tournament, not of its variant, and MTTs were
         * left covered by no sweep at all - the comment above says so in its
         * own words and the filter then contradicted it.
         *
         * Found live: `Monday Grind PLO6 Turbo` (18 paid players, 2 tables,
         * 183 minutes, zero hands) and `Six-Card Late Night` (499 players,
         * 56 tables, 548 live seats, zero hands). Both sat at a dead felt
         * with buy-ins committed and nothing in the engine looking for them.
         *
         * The 15-minute cutoff holds for MTTs, measured rather than assumed:
         * of 187 non-seat-first tournaments started in 48h, 127 dealt their
         * first hand in under 5 minutes - INCLUDING a full 500-player field -
         * and 153 of 187 within 15. The slow tail is not big fields waiting
         * to seat (its average field is 31 against 42 for the sub-5m group);
         * it is this same stall, recovering by luck on a later re-adoption.
         */
        const neverDealtCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
        let neverDealtQuery = supabase
          .from('tournaments')
          .select('id, name, started_at')
          .eq('status', 'RUNNING')
          .lt('started_at', neverDealtCutoff)
          .order('id', { ascending: true })
          .limit(15);
        const candidateCursor = this.neverDealtCandidateCursor ?? null;
        if (candidateCursor) neverDealtQuery = neverDealtQuery.gt('id', candidateCursor);
        const { data: maybeNeverDealt, error: neverDealtError } = await neverDealtQuery;
        if (!this.directAdmissionIsCurrent(generation)) break;
        if (neverDealtError || !Array.isArray(maybeNeverDealt)) {
          throw neverDealtError ?? new Error('Never-dealt candidate board unavailable');
        }
        // Advance only a valid ordered page. Healthy early events must not
        // permanently hide the later candidates behind the per-pass budget.
        let previousCandidate = candidateCursor;
        for (const candidate of maybeNeverDealt) {
          if (
            typeof candidate.id !== 'string' ||
            !candidate.id ||
            (previousCandidate !== null && candidate.id <= previousCandidate)
          ) {
            throw new Error('Never-dealt candidate cursor unavailable');
          }
          previousCandidate = candidate.id;
        }
        this.neverDealtCandidateCursor = maybeNeverDealt.length < 15 ? null : previousCandidate;
        neverDealtCandidate: for (const t of maybeNeverDealt) {
          if (!this.directAdmissionIsCurrent(generation)) break;
          const tableRead = await fetchAllRows<{ id: string; status: string }>(
            (cursor, want) => {
              let query = supabase
                .from('tables')
                .select('id, status')
                .eq('tournament_id', t.id)
                .order('id', { ascending: true })
                .limit(want);
              if (cursor) query = query.gt('id', cursor);
              return query;
            },
            {
              label: 'GameServer.neverDealtTables',
              pageAttempts: 1,
              shouldContinue: () => this.directAdmissionIsCurrent(generation),
            }
          );
          if (!this.directAdmissionIsCurrent(generation)) break;
          if (!tableRead.complete) continue;
          const tRows = tableRead.rows;
          const tableIds = tRows.map((r) => r.id);
          if (tableIds.length === 0) continue; // creation path owns an event with no tables

          // Every table must prove zero completed hands. A truncated table
          // prefix cannot establish that the event never dealt. Bound each IN
          // request so a large field cannot exceed the gateway URL limit.
          for (let offset = 0; offset < tableIds.length; offset += 200) {
            const { count: dealt, error: dealtErr } = await supabase
              .from('hand_history')
              .select('id', { count: 'exact', head: true })
              .in('table_id', tableIds.slice(offset, offset + 200));
            if (!this.directAdmissionIsCurrent(generation)) break neverDealtCandidate;
            if (dealtErr || dealt === null || dealt === undefined || dealt !== 0)
              continue neverDealtCandidate;
          }

          const openTableIds = tRows.filter((r) => r.status !== 'closed').map((r) => r.id);
          if (openTableIds.length === 0) continue;
          let liveSeats = 0;
          for (let offset = 0; offset < openTableIds.length; offset += 200) {
            const { count, error } = await supabase
              .from('table_seats')
              .select('id', { count: 'exact', head: true })
              .in('table_id', openTableIds.slice(offset, offset + 200))
              .is('left_at', null);
            if (!this.directAdmissionIsCurrent(generation)) break neverDealtCandidate;
            if (error || count === null || count === undefined || count < 0)
              continue neverDealtCandidate;
            liveSeats += count;
          }
          if (liveSeats < 2) continue;

          /**
           * SEATING HAS TO BE FINISHED BEFORE "NEVER DEALT" MEANS "DEAD".
           *
           * A seat-first game seats everyone in one call, so it is settled the
           * moment it has two seats. A large MTT does not: it adopts tables and
           * fills them over several passes, and a game still mid-seating has
           * dealt nothing for a legitimate reason. Requeueing that one is
           * harmless but pointless churn, and at 56 tables it is not cheap.
           *
           * Every player still `playing` must hold a live seat. Only then is
           * there nothing left to wait for and no hand is an answer rather
           * than a delay. An unreadable count is UNKNOWN, never "settled" -
           * same rule the sweeps above hold themselves to.
           */
          const { count: stillPlaying, error: playingCountErr } = await supabase
            .from('tournament_players')
            .select('id', { count: 'exact', head: true })
            .eq('tournament_id', t.id)
            .eq('status', 'playing');
          if (!this.directAdmissionIsCurrent(generation)) break;
          if (playingCountErr || stillPlaying === null || stillPlaying === undefined) continue;
          if (liveSeats < stillPlaying) continue;

          const idleNeverDealtTm = this.tournamentEngines.get(t.id);
          // The cutoff above is measured from the EVENT's start. A manager
          // admitted inside the same window has not yet had its chance to deal
          // (a continued park, a Spin reveal hold); releasing it only admits
          // another that is released the same way, each leaving a reserved
          // permit behind.
          if (
            idleNeverDealtTm &&
            !this.neverDealtManagerHadItsWindow(idleNeverDealtTm, Date.now())
          ) {
            continue;
          }
          console.warn(
            `[GameServer] RUNNING ${t.name} (${t.id.slice(0, 8)}) has dealt nothing since ${t.started_at} - releasing its idle manager for RUNNING resume`
          );
          if (idleNeverDealtTm) {
            this.retireTournamentManagerInDiscovery(
              String(t.id),
              idleNeverDealtTm,
              'GameServer.never_dealt_stop_engine'
            );
          }
          // Do not mutate durable lifecycle state here. A tournament that
          // just dealt or completed is harmlessly left alone; a genuinely
          // never-dealt RUNNING tournament is visible to normal resume as
          // soon as the exact old manager has left the ownership map.
        }
      } catch (err) {
        reportError(err, 'GameServer.Tournament_discovery_error');
      }
      try {
        this.escalateStuckTournamentTables(Date.now());
      } catch (err) {
        reportError(err, 'GameServer.stuck_tournament_table_escalation_failed');
      }
      // A failed pass does not discard its admitted funding operations.
      // Existing lifecycle shutdown joins them through discoveryJobs.
      await this.sleep(TOURNAMENT_DISCOVERY_INTERVAL);
    }
  }

  /** How long a tournament table may have no running dealer before its event is handed on. */
  static readonly STUCK_TOURNAMENT_TABLE_MS = 5 * 60_000;
  /** At most this many hand-offs per table; past it the table only pages. */
  static readonly STUCK_TOURNAMENT_TABLE_MAX_HANDOFFS = 3;
  /** A tournament is handed on at most once in this window. */
  static readonly STUCK_TOURNAMENT_HANDOFF_SPACING_MS = 10 * 60_000;
  /**
   * An admitted elimination sweep normally settles inside its 5 s work budget
   * plus one 15 s Supabase attempt. Two minutes in flight means it is stalled
   * and no bust of that event can be recorded (see
   * TournamentManagerBase.requestSuccessorForStalledEliminationSweep).
   */
  static readonly STALLED_ELIMINATION_SWEEP_MS = 2 * 60_000;
  private stalledSweepLastHandoffAt?: Map<string, number>;
  private stuckTournamentTableSince?: Map<string, number>;
  private stuckTournamentTableHandoffs?: Map<string, number>;
  private stuckTournamentLastHandoffAt?: Map<string, number>;

  /**
   * A TOURNAMENT TABLE WITH NO DEALER IS HANDED ON, NOT LEFT (2026-10-22).
   *
   * 2026-10-22 02:48 UTC: the database stalled (a migration looping on
   * ACCESS EXCLUSIVE locks) and the zombie reaper killed Midweek Bounty table
   * 9ca9c3a8 "to rebuild it". Its manager's recovery never replaced the
   * stopped engine and never raised another error, so eight players sat at a
   * dead table for over half an hour while the rest of the field dealt. Every
   * existing recovery waited on that one silent path.
   *
   * Each tournament pass now looks at every table a manager owns. A table whose
   * engine is not running, or which its manager has been failing to admit, for
   * STUCK_TOURNAMENT_TABLE_MS is a defect the per-table recovery did not cure:
   * the manager parks its other tables at their next hand boundary and hands
   * the event to a successor generation, which reads every table back from the
   * database. Bounded per table and spaced per event, so a durable refusal
   * pages instead of looping.
   *
   * It also drops a stopped tournament engine no manager owns any more (a
   * closed table whose registration outlived it): such an engine still
   * reported its last roster as seated players, so a closed table read as a
   * stalled one and paged "Tables Have Stopped Dealing".
   */
  private async admitOriginalTerminalContinuation(
    id: string,
    generation: number
  ): Promise<boolean> {
    if (this.tournamentEngines.has(id)) return false;
    try {
      const original = await readDurableTerminalRequest(id);
      if (!this.directAdmissionIsCurrent(generation)) return true;
      if (!original) return false;
      await this.ensureTournamentManagerAdmission(
        id,
        'resume',
        'original terminal continuation',
        generation
      );
      return true;
    } catch (error) {
      // Unknown intent fences this event from legacy reconstruction, but must
      // not prevent independent events later in the discovery pass from resuming.
      reportError(error, 'GameServer.original_terminal_continuation_failed');
      return true;
    }
  }

  private escalateStuckTournamentTables(now: number): void {
    if (!this.tournamentEngines || !this.tableEngines) return;
    const since$ = (this.stuckTournamentTableSince ??= new Map());
    const handoffs$ = (this.stuckTournamentTableHandoffs ??= new Map());
    const lastAt$ = (this.stuckTournamentLastHandoffAt ??= new Map());
    const owned = new Set<string>();
    const seen = new Set<string>();
    for (const [tournamentId, manager] of this.tournamentEngines) {
      const failing = new Map(
        (manager.getTablesFailingAdmission?.(now) ?? []).map((t) => [t.tableId, t.msFailing])
      );
      const tableIds = new Set([...(manager.getTableIds?.() ?? []), ...failing.keys()]);
      for (const tableId of tableIds) {
        owned.add(tableId);
        const engine = this.tableEngines.get(tableId);
        const dealerless = !engine || !engine.isRunning() || failing.has(tableId);
        if (!dealerless) {
          // A dealer that is running again ends the table's hand-off budget.
          if (
            engine &&
            (engine.hasLiveDecisionClock?.() === true || engine.msSinceProgress() < 120_000)
          )
            handoffs$.delete(tableId);
          continue;
        }
        seen.add(tableId);
        const since = Math.min(since$.get(tableId) ?? now, now - (failing.get(tableId) ?? 0));
        since$.set(tableId, since);
        if (now - since < GameServer.STUCK_TOURNAMENT_TABLE_MS) continue;
        const handoffs = handoffs$.get(tableId) ?? 0;
        if (handoffs >= GameServer.STUCK_TOURNAMENT_TABLE_MAX_HANDOFFS) continue;
        const last = lastAt$.get(tournamentId);
        if (last !== undefined && now - last < GameServer.STUCK_TOURNAMENT_HANDOFF_SPACING_MS)
          continue;
        if (!manager.requestSuccessorForStuckTable?.(tableId)) continue;
        handoffs$.set(tableId, handoffs + 1);
        lastAt$.set(tournamentId, now);
        reportError(
          new Error(
            `Tournament ${tournamentId} table ${tableId} had no running dealer for ` +
              `${Math.round((now - since) / 1000)}s - requested a successor after its live hands drain ` +
              `(hand-off ${handoffs + 1} of ${GameServer.STUCK_TOURNAMENT_TABLE_MAX_HANDOFFS})`
          ),
          'GameServer.stuck_tournament_successor_drain_requested',
          { tournamentId, tableId }
        );
      }
    }
    // A SUCCESSOR DRAIN HELD ONLY BY PARKED TABLES IS REBUILT (2026-12-02).
    // Every table still holding the drain is parked with no decision clock,
    // so no hand boundary is coming: the manager is retired through the
    // dark-event door and RUNNING resume rebuilds it from durable state. See
    // tournament/unprovedHandSuccessor.ts.
    if (!isMaintenanceFrozen()) {
      const heldDrains: Array<[string, TournamentManager, string[], number]> = [];
      for (const [tournamentId, manager] of this.tournamentEngines) {
        const held = manager.getSuccessorDrainHeldAtAPark?.(now);
        if (!held) continue;
        if (this.tournamentManagerQuarantine?.heldBy(tournamentId) === manager) continue;
        heldDrains.push([tournamentId, manager, held.tableIds, held.msRequested]);
      }
      for (const [tournamentId, manager, tableIds, msRequested] of heldDrains) {
        if (
          !this.mayRebuildTournamentForStall(
            tournamentId,
            this.tournamentStallSignature(manager),
            'GameServer.successor_drain_held_at_a_park_rebuild',
            now,
            manager.lastHandCompletedAtMs?.() ?? 0
          )
        )
          continue;
        reportError(
          new Error(
            `Tournament ${tournamentId} asked for a successor ${Math.round(msRequested / 1000)}s ago ` +
              `and ${tableIds.length} parked table(s) with no hand in play still hold the drain - ` +
              `retiring its manager so RUNNING resume rebuilds it`
          ),
          'GameServer.successor_drain_held_at_a_park_rebuilt',
          { tournamentId, tableIds: tableIds.slice(0, 20) }
        );
        this.retireTournamentManagerInDiscovery(
          tournamentId,
          manager,
          'GameServer.successor_drain_held_at_a_park_rebuild'
        );
      }
    }
    // A stalled elimination sweep is handed on directly, before any table
    // has to die of it (Coffee Break Freeroll f5a98d7e, 2026-10-22).
    const sweepLastAt$ = (this.stalledSweepLastHandoffAt ??= new Map());
    for (const [tournamentId, manager] of this.tournamentEngines) {
      const stalled = manager.getStalledEliminationSweep?.(now);
      if (
        !stalled ||
        (stalled.msInFlight < GameServer.STALLED_ELIMINATION_SWEEP_MS &&
          stalled.msBustWaiting < GameServer.STALLED_ELIMINATION_SWEEP_MS)
      )
        continue;
      const last = sweepLastAt$.get(tournamentId) ?? lastAt$.get(tournamentId);
      if (last !== undefined && now - last < GameServer.STALLED_ELIMINATION_SWEEP_MS) continue;
      if (!manager.requestSuccessorForStalledEliminationSweep?.()) continue;
      sweepLastAt$.set(tournamentId, now);
      lastAt$.set(tournamentId, now);
      reportError(
        new Error(
          `Tournament ${tournamentId} bust stage stalled (sweep in flight ` +
            `${Math.round(stalled.msInFlight / 1000)}s, oldest bust waiting ` +
            `${Math.round(stalled.msBustWaiting / 1000)}s, stage ${stalled.stage}` +
            (stalled.step
              ? `, stuck in ${stalled.step} for ${Math.round(stalled.msInStep / 1000)}s`
              : '') +
            `) - no bust ` +
            `could be recorded; requested a successor after its live hands drain`
        ),
        'GameServer.stalled_elimination_successor_drain_requested',
        {
          tournamentId,
          stage: stalled.stage,
          msInFlight: stalled.msInFlight,
          msBustWaiting: stalled.msBustWaiting,
          step: stalled.step,
          msInStep: stalled.msInStep,
        }
      );
    }
    for (const tournamentId of [...sweepLastAt$.keys()]) {
      if (
        now - (sweepLastAt$.get(tournamentId) ?? 0) >
        GameServer.STUCK_TOURNAMENT_HANDOFF_SPACING_MS
      )
        sweepLastAt$.delete(tournamentId);
    }
    for (const tableId of [...since$.keys()]) {
      if (!seen.has(tableId)) since$.delete(tableId);
    }
    // Hand-off counts outlive manager replacement and gaps in discovery. Fleet
    // size cannot erase an exhausted budget: clearing all entries above 500
    // turns the next pass into another fleet-wide successor wave. Healthy
    // progress above and proven terminal retirement below release individual
    // entries; unknown or still-failing tables retain their original allowance.
    for (const tournamentId of [...lastAt$.keys()]) {
      if (
        !this.tournamentEngines.has(tournamentId) &&
        now - (lastAt$.get(tournamentId) ?? 0) > GameServer.STUCK_TOURNAMENT_HANDOFF_SPACING_MS
      )
        lastAt$.delete(tournamentId);
    }
    for (const [tableId, engine] of [...this.tableEngines]) {
      if (!this.tournamentOwnedTables?.has(tableId) && !engine.isTournament()) continue;
      if (owned.has(tableId) || engine.isRunning()) continue;
      if (this.unregisterTableEngine(tableId, engine)) {
        console.info(
          `[GameServer] Dropped stopped tournament table ${tableId.slice(0, 8)} that no manager owns`
        );
      }
    }
  }

  private async recoverLateSatelliteTickets(
    targets: Set<string> | null,
    pass: HorseTopUpPass,
    generation: number
  ): Promise<void> {
    if (!targets?.size || !this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen())
      return;
    type Target = {
      id: string;
      name: string;
      status: string;
      tournament_type: string;
      variant: string | null;
      max_players: number | null;
      format_contract: unknown;
      prize_pool_finalized: boolean;
    };
    try {
      const ids = [...targets].sort();
      const candidates: Target[] = [];
      // A bounded IN list never asks the gateway to carry the whole fleet.
      // Read every chunk before any eligibility or entry operation.
      for (let offset = 0; offset < ids.length; offset += 100) {
        const chunk = ids.slice(offset, offset + 100);
        const latePage = await fetchAllRows<Target>(
          (cursor, want) => {
            let query = supabase
              .from('tournaments')
              .select(
                'format_contract, id, name, status, tournament_type, variant, max_players, prize_pool_finalized'
              )
              .in('id', chunk)
              .eq('status', 'RUNNING')
              .eq('prize_pool_finalized', false)
              .order('id', { ascending: true })
              .limit(want);
            if (cursor) query = query.gt('id', cursor);
            return query.then((result) =>
              Array.isArray(result.data) || result.error
                ? result
                : { ...result, error: new Error('Late ticket target response has no row array') }
            );
          },
          // One sentinel row beyond the IN-list size proves a full 100-row
          // result is complete instead of reaching the pagination hard cap.
          { label: 'GameServer.lateTicketTargets', maxRows: chunk.length + 1 }
        );
        if (!this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen()) return;
        if (
          !latePage.complete ||
          latePage.rows.some(
            (row) =>
              typeof row?.id !== 'string' ||
              !chunk.includes(row.id) ||
              typeof row.status !== 'string' ||
              typeof row.prize_pool_finalized !== 'boolean' ||
              !(row.max_players === null || Number.isInteger(row.max_players))
          ) ||
          new Set(latePage.rows.map((row) => row.id)).size !== latePage.rows.length
        ) {
          throw new Error('Late-registration ticket targets are incomplete or malformed');
        }
        candidates.push(
          ...latePage.rows.filter(
            (row) =>
              row.status === 'RUNNING' &&
              row.prize_pool_finalized === false &&
              isPersistedUnlimitedMtt(row)
          )
        );
      }
      candidates.sort(
        (a, b) =>
          (this.lastMttRampAt.get(a.id) ?? 0) - (this.lastMttRampAt.get(b.id) ?? 0) ||
          a.id.localeCompare(b.id)
      );
      for (const target of candidates) {
        if (Date.now() - (this.lastMttRampAt.get(target.id) ?? 0) < MTT_PRESTART_TICK_MS) continue;
        if (!this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen()) break;
        this.launchDiscoveryTopUp(
          target.id,
          generation,
          async () => {
            this.lastMttRampAt.set(target.id, Date.now());
            // This read avoids a locked entry request after the window closes.
            // The unchanged atomic horse door rechecks eligibility before entry.
            const { data: open, error } = await supabase.rpc(
              'fn_tournament_late_registration_open',
              {
                p_tournament_id: target.id,
              }
            );
            if (error || typeof open !== 'boolean') {
              throw new Error('Late-registration ticket eligibility is unreadable');
            }
            if (!open || !this.directAdmissionIsCurrent(generation) || isMaintenanceFrozen())
              return;
            await this.tournamentRecurring.topUpWithHorses(target.id, 0, {
              pass,
              redeemTickets: true,
            });
          },
          'GameServer.late_ticket_entry_failed',
          'late-ticket'
        );
      }
    } catch (error) {
      reportError(error, 'GameServer.late_ticket_targets_unreadable');
    }
  }

  private async readPendingSatelliteTicketTargets(): Promise<Set<string> | null> {
    try {
      const ticketPage = await fetchAllRows<{ id: string; source_tournament_id: string }>(
        (cursor, want) => {
          let query = supabase
            .from('tournament_tickets')
            .select('id, source_tournament_id')
            .eq('status', 'issued')
            .eq('redemption_mode', 'tournament_entry_only')
            .is('source_refund_entitlement_id', null)
            .not('source_tournament_id', 'is', null)
            .order('id', { ascending: true })
            .limit(want);
          if (cursor) query = query.gt('id', cursor);
          return query.then((result) =>
            Array.isArray(result.data) || result.error
              ? result
              : { ...result, error: new Error('Satellite ticket hint response has no row array') }
          );
        },
        { label: 'GameServer.satelliteTicketTargets', maxRows: 50_000 }
      );
      if (
        !ticketPage.complete ||
        ticketPage.rows.some(
          (row) =>
            typeof row?.id !== 'string' ||
            !row.id.trim() ||
            typeof row.source_tournament_id !== 'string' ||
            !row.source_tournament_id.trim()
        )
      )
        throw new Error('Satellite ticket target hints are incomplete or malformed');
      return new Set(ticketPage.rows.map((row) => row.source_tournament_id));
    } catch (error) {
      reportError(error, 'GameServer.satellite_ticket_targets_unreadable');
      return null;
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  RUNNING RE-ADOPTION HAS ITS OWN LANE (2026-09-11)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * The budget below (2026-09-10, tournamentResumeBudget.ts) stopped the
   * re-adoption storm, and it was applied once per discoverTournaments pass
   * on the assumption that a pass takes about five seconds. Measured on the
   * first build that carried it: a pass takes MINUTES. It walks every
   * REGISTERING tournament and awaits a horse top-up for each (~2.5s apiece
   * after a thaw, 353 of them), so the RUNNING block ran twice in the first
   * five minutes after the 23:55 restart and then not again for as long as
   * the walk took. 50 of 737 RUNNING tournaments had a manager; the rest
   * waited on registration housekeeping they have nothing to do with.
   *
   * Same precedent as discoverSeatFirstStarts: work that must not wait out
   * the big loop gets a loop of its own. This one owns the whole RUNNING
   * re-adoption - the ordered board read, the budgeted selection, the
   * staggered launches and exactly one AIMD verdict per pass - on a
   * five-second cadence, so the budget bounds resumes IN FLIGHT the way it
   * was designed to, and a slow REGISTERING walk no longer throttles it to a
   * trickle.
   */
  /**
   * THE CLEANUP PASS stopOwnedTournamentManager WAS WRITTEN TO DEPEND ON
   * (2026-09-21).
   *
   * TournamentManagerOwnership.stopOwnedTournamentManager keeps a manager in
   * `tournamentEngines` when its stop fails, deliberately and with its reason
   * written down: "A failed teardown is still the owner. Releasing the slot
   * here would let a replacement start while the old generation may still have
   * live table engines or callbacks. Keep it quarantined for the next cleanup
   * pass." That is correct and is not changed here - a slot whose engines may
   * still be live is exactly the slot you do not hand to a replacement.
   *
   * There was no next cleanup pass. Nothing in the process ever came back for
   * a quarantined manager, so the only thing that ever cleared one was a
   * restart, and on 2026-09-21 six RUNNING tournaments - 49 live seats and
   * 4,908,000 tournament chips, the oldest stranded since 2026-09-14 - were
   * held by six of them in a process that had been up 58 hours. The RUNNING
   * re-adoption lane could not see any of it: it asks
   * `tournamentEngines.has(id)` and a corpse answers yes, so /health reported
   * tournamentResumesFailing: 0, tournamentResumesInFlight: 0 and a full
   * budget while activeTournaments (472) exceeded the lease rows (465).
   *
   * This pass is the missing half. It releases no slot, claims no lease and
   * repairs nothing a live path should have done (CLAUDE.md 10.12): it offers
   * the SAME physical stop again, on a backoff, so a manager whose blocker has
   * cleared leaves without waiting for a restart - and while it waits it is
   * COUNTED AND NAMED instead of being indistinguishable from a healthy one.
   *
   * Called only from the branch where the RUNNING board was actually read. An
   * unreadable board says nothing about who is still stuck, so it must not
   * settle anything - the same rule the resume cooldowns follow.
   */
  private settleQuarantinedTournamentManagers(
    running: readonly { id: string }[],
    generation: number
  ): void {
    const now = Date.now();
    const quarantine = (this.tournamentManagerQuarantine ??= new QuarantinedTournamentManagers());
    // Identity-exact. A released slot ends the quarantine, and so does a
    // replacement manager admitted for the same tournament: "some manager is
    // present" is the very conflation that hid this.
    quarantine.settle((id) => this.tournamentEngines.get(id) === quarantine.heldBy(id));
    /* The number nobody had. A RUNNING tournament this process has just read
       from the board and is not dealing, whether the slot is empty (normal for
       a pass or two after a restart or a thaw) or a quarantined manager holds
       it (never normal). This was 6 for 58 hours with nothing to show it. */
    let withoutOwner = 0;
    for (const row of running) {
      const id = String(row.id);
      if (!this.tournamentEngines.has(id) || quarantine.has(id)) {
        withoutOwner++;
      }
    }
    try {
      tournamentsRunningWithoutOwner.set(withoutOwner);
      tournamentManagersQuarantined.set(quarantine.size);
      tournamentManagerQuarantineOldestSeconds.set(Math.floor(quarantine.oldestAgeMs(now) / 1000));
    } catch {
      /* metrics must never affect a retirement decision */
    }
    for (const tournamentId of quarantine.due(now)) {
      if (!this.directAdmissionIsCurrent(generation)) return;
      const manager = this.tournamentEngines.get(tournamentId);
      // Only the exact manager this quarantine was recorded against.
      if (!manager || manager !== quarantine.heldBy(tournamentId)) continue;
      // Charge the attempt BEFORE the retry, so a stop that stays stuck backs
      // off on its own schedule instead of being re-offered every five seconds.
      quarantine.record(tournamentId, QUARANTINED_MANAGER_STOP_RETRY, now, manager);
      this.retireTournamentManagerInDiscovery(
        tournamentId,
        manager,
        QUARANTINED_MANAGER_STOP_RETRY
      );
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  THE NEXT DAY OF A MULTI-DAY EVENT (2026-09-24)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Pages every BAGGED row with a scheduled (or already resuming) next stage
   * and keeps one wake timer per due time (tournament/stageResumeSchedule).
   * The timer only wakes; `fn_begin_stage_resume`'s receipt is the state, and
   * the manager admitted in `stage_resume` mode drives begin, seat and
   * complete from it. The schedule is the product (CLAUDE.md 10.12): nothing
   * here repairs a row. Before the multi-day migrations exist no row can be
   * BAGGED, so a pass is one empty read of `tournaments`.
   *
   * The board is re-read every STAGE_RESUME_DISCOVERY_INTERVAL_MS so a bag
   * made by another process, a restart, or an operator's reschedule is
   * picked up; an incomplete read changes no timer.
   */
  private async discoverStageResumes(): Promise<void> {
    const generation = this.lifecycleGeneration;
    const schedule = new StageResumeSchedule((due) => this.admitDueStageResume(due, generation));
    try {
      while (this.directAdmissionIsCurrent(generation)) {
        try {
          const board = await readStageResumeBoard();
          if (!this.directAdmissionIsCurrent(generation)) break;
          if (board) schedule.reconcile(board);
          else {
            reportError(
              new Error('[GameServer] BAGGED board read failed: incomplete or malformed board'),
              'GameServer.stage_resume_board_read_failed'
            );
          }
        } catch (err) {
          reportError(err, 'GameServer.Tournament_stage_resume_pass_error');
        }
        // Slept in the RUNNING lane's slices, so a shutdown that drains this
        // job never waits longer for it than for its neighbours.
        for (
          let waited = 0;
          waited < STAGE_RESUME_DISCOVERY_INTERVAL_MS && this.directAdmissionIsCurrent(generation);
          waited += TOURNAMENT_DISCOVERY_INTERVAL
        ) {
          await this.sleep(TOURNAMENT_DISCOVERY_INTERVAL);
        }
      }
    } finally {
      schedule.clear();
    }
  }

  private admitDueStageResume(due: StageResumeDue, generation: number): void {
    if (!this.directAdmissionIsCurrent(generation)) return;
    if (this.tournamentEngines.has(due.tournamentId)) return;
    this.launchDiscoveryJob(
      this.ensureTournamentManagerAdmission(
        due.tournamentId,
        'stage_resume',
        `Resuming day ${due.stageNo} of tournament: ${due.name}`,
        generation
      ),
      'GameServer.Tournament_stage_resume_failed_for_t',
      { tournamentId: due.tournamentId }
    );
  }

  /**
   * Every tournament id holding an engine_tournament_leases row, any holder,
   * any heartbeat age. Null when the read is incomplete or fails: the orphan
   * claim then claims nothing, because an unknown lease is not a missing one.
   */
  private async readTournamentLeaseRowIds(): Promise<Set<string> | null> {
    try {
      const page = await fetchAllRows<{ tournament_id: string }>(
        (cursor, want) => {
          let query = supabase
            .from('engine_tournament_leases')
            .select('tournament_id')
            .order('tournament_id', { ascending: true })
            .limit(want);
          if (cursor) query = query.gt('tournament_id', cursor);
          return query;
        },
        { label: 'GameServer.tournamentLeaseRows', maxRows: 50_000, idKey: 'tournament_id' }
      );
      if (
        !page.complete ||
        page.rows.some((row) => typeof row?.tournament_id !== 'string' || !row.tournament_id)
      )
        return null;
      return new Set(page.rows.map((row) => row.tournament_id));
    } catch (error) {
      reportError(error, 'GameServer.tournament_lease_rows_unreadable');
      return null;
    }
  }

  private async discoverRunningResumes(): Promise<void> {
    const generation = this.lifecycleGeneration;
    while (this.directAdmissionIsCurrent(generation)) {
      // RUNNING re-adoption budget: exactly one verdict per pass, applied in
      // the finally below on every path, as C20 does for the cash fleet.
      const resumeDistressSinceLastPass = this.tournamentResumeDistress;
      this.tournamentResumeDistress = 0;
      // Horses are players: a table whose players cannot decide is not a
      // recovered table. The pipeline's own health is a distress input to the
      // same AIMD law, beside the resume outcomes (decisionPipelinePressure).
      const decisionPressure = decisionPipelineDistress(
        liveHorseDecisionWorkerStatus(),
        this.decisionPipelineExpiredBaseline
      );
      this.decisionPipelineExpiredBaseline = decisionPressure.expiredBaseline;
      let resumePassDistressed = resumeDistressSinceLastPass > 0 || decisionPressure.distressed;
      try {
        // The gateway silently caps a SELECT at 1,000 rows. On 2026-09-14
        // the exact RUNNING read returned 0-999/1283 and omitted an event whose
        // lease expired during its break. Read every id page before settling
        // cooldowns or spending admission capacity; partial is UNKNOWN.
        const board = await fetchAllRows<{
          id: string;
          name: string;
          started_at: string | null;
        }>(
          (cursor, want) => {
            let query = supabase
              .from('tournaments')
              .select('id, name, started_at')
              .eq('status', 'RUNNING')
              .order('id', { ascending: true })
              .limit(want);
            if (cursor) query = query.gt('id', cursor);
            return query;
          },
          { label: 'GameServer.runningResumes', maxRows: 50_000 }
        );
        if (!this.directAdmissionIsCurrent(generation)) break;
        const runningErr =
          !board.complete ||
          board.rows.some(
            (row) =>
              typeof row?.id !== 'string' ||
              !row.id.trim() ||
              (row.started_at !== null &&
                (typeof row.started_at !== 'string' ||
                  !Number.isFinite(Date.parse(row.started_at))))
          );
        // Keyset order is only for complete enumeration. Admission still goes
        // oldest first; a NULL start is not evidence of waiting longer.
        /* A FIELD STILL WAITING FOR ITS FIRST CARD GOES FIRST (2026-10-20).
           A scheduled event is seated before the :53 door and is RUNNING with
           started_at = its advertised start, so after the :55 restart it is
           the NEWEST row on this board and was re-adopted last. On a heavy
           hour (2026-10-19 18:57: 505 resume attempts over eleven minutes
           at this budget) the :00 field would wait behind every older event and deal
           late. The few rows whose first deal is still ahead, or just due,
           are re-adopted first, soonest first; the rest keep the
           longest-waiting order exactly. */
        const orderedAt = Date.now();
        const running = runningErr
          ? []
          : board.rows.sort((a, b) => {
              const aStarted = a.started_at === null ? Infinity : Date.parse(a.started_at);
              const bStarted = b.started_at === null ? Infinity : Date.parse(b.started_at);
              const aFirst = awaitsFirstDeal(aStarted, orderedAt) ? 0 : 1;
              const bFirst = awaitsFirstDeal(bStarted, orderedAt) ? 0 : 1;
              return aFirst - bFirst || aStarted - bStarted || a.id.localeCompare(b.id);
            });
        if (runningErr) {
          reportError(
            new Error('[GameServer] RUNNING board read failed: incomplete or malformed board'),
            'GameServer.running_board_read_failed'
          );
          resumePassDistressed = true;
        } else {
          this.tournamentResumeCooldowns.settle(running, (id) => this.tournamentEngines.has(id));
          this.settleQuarantinedTournamentManagers(running, generation);
        }

        /**
         * RUNNING RE-ADOPTION IS BUDGETED (2026-09-10). This loop used to
         * resume every managerless RUNNING tournament in one pass. The burst
         * starved the lease heartbeats, the fenced managers left
         * tournamentEngines, and the next pass resumed the same ~740 again.
         * The budget bounds how many resumes this loop has IN FLIGHT; the
         * board order (oldest started_at first) still decides which, and the
         * rest are read again next pass rather than dropped. An id already
         * being admitted (by a retry or another path) spends nothing.
         *
         * Nor does an id waiting on its admission retry timer, or one whose
         * last resume came back without a manager and is cooling down
         * (2026-09-11). Both used to be relaunched first on every pass, so a
         * head of events that cannot resume could hold every slot while no
         * younger event was ever adopted. See tournamentResumeBudget.ts.
         */
        /* ORPHANS FIRST (Phase 6, 2026-10-31). A RUNNING tournament with no
           engine_tournament_leases row is held by nobody anywhere; the leader
           claims it on this pass, ahead of the budget. The lease table is
           read whole; an unreadable read yields NO orphans (unknown is not
           "unleased"), so an outage cannot become a storm. A failed claim
           waits out the same per-tournament cooldown as any resume, and after
           ORPHAN_CLAIM_MAX_ATTEMPTS failures only this priority lane stops and
           raises a financial alert. Ordinary budgeted admission below remains
           eligible after cooldown; the alert never creates another retry lane. */
        const orphanClaims: typeof running = [];
        if (running.length > 0 && isLeader()) {
          const leased = await this.readTournamentLeaseRowIds();
          if (!this.directAdmissionIsCurrent(generation)) break;
          if (leased) {
            const orphanAt = Date.now();
            const orphanPass = {
              hasLeaseRow: (id: string) => leased.has(id),
              hasManager: (id: string) => this.tournamentEngines.has(id),
              admissionInFlight: (id: string) =>
                this.tournamentManagerAdmissionOperations.has(id) ||
                this.tournamentManagerAdmissionRetryTimers.has(id),
              coolingDown: (id: string) => this.tournamentResumeCooldowns.coolingDown(id, orphanAt),
              failedAttempts: (id: string) => this.tournamentResumeCooldowns.failures(id),
            };
            orphanClaims.push(...selectOrphanClaims(running, orphanPass));
            this.alertExhaustedOrphanClaims(exhaustedOrphans(running, orphanPass));
            if (orphanClaims.length > 0)
              console.warn(
                `[GameServer] claiming ${orphanClaims.length} RUNNING tournament(s) with no lease row: ` +
                  orphanClaims
                    .slice(0, 5)
                    .map((t) => String(t.id).slice(0, 8))
                    .join(', ')
              );
          }
        }
        const orphanIds = new Set(orphanClaims.map((t) => String(t.id)));
        const selectedAt = Date.now();
        const budgeted = selectRunningResumes(running, {
          hasManager: (id) => this.tournamentEngines.has(id),
          admissionInFlight: (id) =>
            this.tournamentManagerAdmissionOperations.has(id) ||
            this.tournamentManagerAdmissionRetryTimers.has(id),
          coolingDown: (id) => this.tournamentResumeCooldowns.coolingDown(id, selectedAt),
          /*
           * ...and an admission waiting on its retry timer HOLDS a slot while it
           * waits (2026-09-11). Skipping those ids without charging them would
           * let the lane launch a fresh budget every pass while the earlier
           * ones kept retrying: against a database that answers every claim
           * with a retryable failure, the retry population grows by a budget a
           * pass until every RUNNING event claims every 15s (~50 claims/s on
           * a 740-event board) - the re-adoption storm again, one layer down.
           * Charged, retries plus launches never exceed the budget. A head
           * that settles WITHOUT a retry (resume_failed, owned_elsewhere)
           * holds nothing: it cools down instead, which is what lets the tail
           * through.
           */
          resumesInFlight:
            resumesHoldingASlot(this.tournamentResumesInFlight.values(), selectedAt) +
            this.tournamentManagerAdmissionRetryTimers.size,
          budget: this.tournamentResumeBudget,
        });
        const resumes = [...orphanClaims, ...budgeted.filter((t) => !orphanIds.has(String(t.id)))];
        for (const [index, tournament] of resumes.entries()) {
          if (!this.directAdmissionIsCurrent(generation)) break;
          if (index > 0) await this.sleep(TOURNAMENT_RESUME_STAGGER_MS);
          if (!this.directAdmissionIsCurrent(generation)) break;
          // The stagger yields, so re-check: a retry may have admitted it.
          if (this.tournamentEngines.has(tournament.id)) continue;

          const tournamentId = String(tournament.id);
          if (
            this.tournamentManagerAdmissionOperations.has(tournamentId) ||
            this.tournamentManagerAdmissionRetryTimers.has(tournamentId)
          ) {
            continue;
          }

          const launchedAt = Date.now();
          this.tournamentResumesInFlight.set(tournamentId, launchedAt);
          this.launchDiscoveryJob(
            this.ensureTournamentManagerAdmission(
              tournamentId,
              'resume',
              `Resuming tournament: ${tournament.name}`,
              generation
            )
              .then(() => {
                // A claim that could not be settled returns normally after
                // scheduling its retry. That is still a failed resume.
                if (this.tournamentManagerAdmissionRetryTimers.has(tournamentId)) {
                  this.tournamentResumeDistress++;
                }
              })
              .catch((error) => {
                this.tournamentResumeDistress++;
                throw error;
              })
              .finally(() => {
                if (this.tournamentResumesInFlight.get(tournamentId) === launchedAt) {
                  this.tournamentResumesInFlight.delete(tournamentId);
                }
                // Settled without a manager, whatever the reason (resume_failed,
                // owned_elsewhere, a retry now pending, a throw): cool down
                // before this lane launches the id again.
                if (this.tournamentEngines.has(tournamentId)) {
                  this.tournamentResumeCooldowns.forget(tournamentId);
                } else {
                  this.tournamentResumeCooldowns.recordFailure(tournamentId, Date.now());
                }
              }),
            'GameServer.Tournament_resume_failed_for_t',
            { tournamentId }
          );
        }
      } catch (err) {
        reportError(err, 'GameServer.Tournament_resume_pass_error');
        resumePassDistressed = true;
      } finally {
        this.tournamentResumeBudget = nextEngineStartBudget(
          this.tournamentResumeBudget,
          resumePassDistressed
        );
      }

      await this.sleep(TOURNAMENT_DISCOVERY_INTERVAL);
    }
  }

  /**
   * Subscribe before taking the initial outbox snapshot.  New eliminations
   * normally pay in their own atomic manager path; this process-wide channel
   * exists for the one exceptional state that must survive a crash or a lost
   * response: a committed, exact-generation bounty obligation still pending.
   */
  private startTournamentBountyObligationSubscription(): void {
    if (this.tournamentBountyObligationChannel) return;
    if (currentTournamentDataAuthority() !== null) {
      throw new Error('Tournament recovery subscriptions must start outside tournament authority');
    }
    // The shared Realtime socket can reconnect inside any manager's async
    // chain. Capture this process-owned receiver at registration so incoming
    // notifications cannot inherit that unrelated tournament or lease.
    // Manager methods still establish and enforce their own exact authority.

    const onObligationChange = AsyncResource.bind(
      (payload: { new?: Record<string, unknown> }): void => {
        const row = payload.new;
        if (!this.running || !row) return;
        const state = String(row.state ?? '');
        if (state === 'pending') {
          // The database is the clock authority. Read the order-eligible,
          // DB-relative retry delay from the sweep response instead of comparing
          // a database timestamp with this host's wall clock.
          this.requestPendingTournamentBountyRecovery();
          return;
        }
        if (state === 'settled') {
          const tournamentId = String(row.tournament_id ?? '');
          this.tournamentEngines.get(tournamentId)?.requestEliminationSweep('bounty_settled');
        }
      },
      'GameServer.bountyObligations.notification'
    );

    const channel = supabase
      .channel(
        `tournament-bounty-obligations:${process.pid}:${++this.tournamentRealtimeChannelGeneration}`
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'tournament_bounty_obligations' },
        onObligationChange
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'tournament_bounty_obligations' },
        onObligationChange
      );
    this.tournamentBountyObligationChannel = channel;
    channel.subscribe(
      AsyncResource.bind((status: string) => {
        if (this.tournamentBountyObligationChannel !== channel) return;
        if (status === 'SUBSCRIBED') {
          bountyRecoveryRealtimeConnected.set(1);
          this.tournamentBountyReconnectBackoffMs = 1_000;
          // Subscription first, snapshot second closes the boot/reconnect
          // race.  The snapshot also reconstructs the exact due timer after a
          // process crash, so no periodic poll is needed.
          this.requestPendingTournamentBountyRecovery();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          bountyRecoveryRealtimeConnected.set(0);
          reportError(
            new Error(`Tournament bounty obligation channel entered ${status}`),
            'GameServer.tournament_bounty_channel_error'
          );
          /* THIS PROCESS OWNS ITS RECOVERY, NOT realtime-js (2026-10-15).
             This branch used to trust "Realtime will rejoin this channel".
             realtime-js only rejoins while its socket is connected and never
             reopens one (RealtimeChannel._rejoinUntilConnected), and a
             channel its registry has dropped keeps timing out and rejoining
             with no reply ever routed to it. On 2026-10-13 both process
             channels went down after a Realtime restart and stayed down for
             27 hours with no join refused server-side, until the next engine
             release restarted the process. An errored or timed-out channel
             is retired and recreated on a new topic through subscribe(),
             which also reopens the socket, on the same capped backoff as a
             closed one. The direct drain below still closes the gap. */
          this.tournamentBountyObligationChannel = null;
          this.launchServerLifecycleJob(
            Promise.resolve(supabase.removeChannel(channel)),
            'GameServer.tournament_bounty_errored_channel_remove_failed'
          );
          this.requestPendingTournamentBountyRecovery();
          this.scheduleTournamentBountySubscriptionReconnect();
        } else if (status === 'CLOSED') {
          bountyRecoveryRealtimeConnected.set(0);
          this.tournamentBountyObligationChannel = null;
          this.launchServerLifecycleJob(
            Promise.resolve(supabase.removeChannel(channel)),
            'GameServer.tournament_bounty_closed_channel_remove_failed'
          );
          this.requestPendingTournamentBountyRecovery();
          this.scheduleTournamentBountySubscriptionReconnect();
        }
      }, 'GameServer.bountyObligations.status')
    );
    // Boot is itself a causal recovery signal. Do not make durable settlement
    // depend on receiving SUBSCRIBED from the transport.
    this.requestPendingTournamentBountyRecovery();
  }

  /**
   * Recreate a channel only after it closes, errors or times out; never poll
   * a healthy (SUBSCRIBED) one.
   */
  private scheduleTournamentBountySubscriptionReconnect(): void {
    if (
      !this.running ||
      this.tournamentBountyObligationChannel ||
      this.tournamentBountyReconnectTimer
    ) {
      return;
    }
    const delayMs = this.tournamentBountyReconnectBackoffMs;
    this.tournamentBountyReconnectBackoffMs = Math.min(
      60_000,
      this.tournamentBountyReconnectBackoffMs * 2
    );
    this.tournamentBountyReconnectTimer = setTimeout(() => {
      this.tournamentBountyReconnectTimer = null;
      if (!this.running || this.tournamentBountyObligationChannel) return;
      this.startTournamentBountyObligationSubscription();
    }, delayMs);
    this.tournamentBountyReconnectTimer.unref?.();
  }

  /**
   * Admit one causal recovery signal. Future mystery-chest obligations arm a
   * single timer for their persisted due instant; immediate work drains now.
   * This is a durable work queue, not a cron or a discovery-loop watch list.
   */
  private requestPendingTournamentBountyRecovery(): void {
    if (!this.running) return;
    if (this.bountyRecoveryDueTimer) {
      clearTimeout(this.bountyRecoveryDueTimer);
      this.bountyRecoveryDueTimer = null;
      this.bountyRecoveryDueAt = 0;
    }
    this.bountyRecoveryRequested = true;
    if (this.bountyRecoverySweepInFlight) {
      bountyRecoverySweepRunsTotal.inc(1, { outcome: 'coalesced' });
      return;
    }
    this.launchServerLifecycleJob(
      this.sweepPendingTournamentBounties(),
      'GameServer.bounty_outbox_drain_unhandled'
    );
  }

  /** Keep only the earliest DB-relative retry delay on this process clock. */
  private armPendingTournamentBountyRecovery(retryAfterMs: number): void {
    if (!this.running || !Number.isFinite(retryAfterMs)) return;
    const dueAt = Date.now() + Math.max(0, Math.floor(retryAfterMs));
    if (this.bountyRecoveryDueTimer && this.bountyRecoveryDueAt <= dueAt) return;
    if (this.bountyRecoveryDueTimer) clearTimeout(this.bountyRecoveryDueTimer);
    this.bountyRecoveryDueAt = dueAt;
    this.bountyRecoveryDueTimer = setTimeout(
      () => {
        this.bountyRecoveryDueTimer = null;
        this.bountyRecoveryDueAt = 0;
        this.requestPendingTournamentBountyRecovery();
      },
      Math.max(0, dueAt - Date.now())
    );
    this.bountyRecoveryDueTimer.unref?.();
  }

  private startTournamentManagerWakeSubscription(): void {
    if (this.tournamentManagerWakeChannel) return;
    if (currentTournamentDataAuthority() !== null) {
      throw new Error('Tournament recovery subscriptions must start outside tournament authority');
    }
    // The shared Realtime socket can reconnect inside any manager's async
    // chain. Capture this process-owned receiver at registration so incoming
    // notifications cannot inherit that unrelated tournament or lease.
    // Manager methods still establish and enforce their own exact authority.

    const onManagerWake = AsyncResource.bind((payload: { new?: Record<string, unknown> }): void => {
      if (!this.running || this.tournamentManagerWakeChannel !== channel) return;
      const row = payload.new;
      // The acknowledgement UPDATE is also published. It is completion, not a
      // new signal, and must never re-admit the generation it just consumed.
      if (!row || row.consumed_at != null) return;
      const lifecycle = this.lifecycleGeneration;
      this.launchServerLifecycleJob(
        this.admitTournamentManagerWake(row).catch((error) => {
          // A failed notification still has its exact unconsumed database
          // receipt. Continue that cause through the existing bounded drain,
          // even while the channel stays healthy and sends no further frame.
          if (
            this.running &&
            this.lifecycleGeneration === lifecycle &&
            this.tournamentManagerWakeChannel === channel
          )
            this.scheduleTournamentManagerWakeDrainRetry();
          throw error;
        }),
        'GameServer.tournament_manager_realtime_wake_failed'
      );
    }, 'GameServer.managerWakes.notification');
    const channel = supabase
      .channel(
        `tournament-manager-wakes:${process.pid}:${++this.tournamentRealtimeChannelGeneration}`
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'tournament_manager_wakes',
        },
        onManagerWake
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'tournament_manager_wakes',
        },
        onManagerWake
      )
      // Rolling cutover: older web bundles insert directly into the vote
      // table and therefore cannot create the new durable wake row. The new
      // server still receives those committed votes immediately. New bundles
      // use fn_cast_tournament_deal_vote, whose wake survives a lost frame or
      // process crash; this compatibility listener can be removed only after
      // the old browser build is outside its cache lifetime.
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'tournament_deal_votes',
        },
        AsyncResource.bind((payload: { new?: Record<string, unknown> }) => {
          if (!this.running || this.tournamentManagerWakeChannel !== channel) return;
          const tournamentId = String(payload.new?.tournament_id ?? '');
          if (!tournamentId) return;
          this.tournamentEngines.get(tournamentId)?.requestEliminationSweep('deal_vote');
        }, 'GameServer.managerWakes.dealVote')
      );
    this.tournamentManagerWakeChannel = channel;
    channel.subscribe(
      AsyncResource.bind((status: string) => {
        if (this.tournamentManagerWakeChannel !== channel) return;
        if (status === 'SUBSCRIBED') {
          tournamentManagerWakeRealtimeConnected.set(1);
          this.tournamentManagerWakeReconnectBackoffMs = 1_000;
          // Subscription comes first, drain second: an INSERT cannot disappear
          // between the snapshot and the live frame. Duplicate delivery is
          // harmless because the scheduler coalesces by tournament.
          this.launchServerLifecycleJob(
            this.drainTournamentManagerWakes(),
            'GameServer.tournament_manager_wake_initial_drain_failed'
          );
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          tournamentManagerWakeRealtimeConnected.set(0);
          reportError(
            new Error(`Tournament manager wake channel entered ${status}`),
            'GameServer.tournament_manager_wake_channel_error'
          );
          // Retired and recreated on a new topic, exactly as the bounty
          // channel above: realtime-js's own rejoin can wedge for ever.
          this.tournamentManagerWakeChannel = null;
          this.launchServerLifecycleJob(
            Promise.resolve(supabase.removeChannel(channel)),
            'GameServer.tournament_manager_wake_errored_channel_remove_failed'
          );
          this.launchServerLifecycleJob(
            this.drainTournamentManagerWakes(),
            'GameServer.tournament_manager_wake_error_drain_failed'
          );
          this.scheduleTournamentManagerWakeSubscriptionReconnect();
        } else if (status === 'CLOSED') {
          tournamentManagerWakeRealtimeConnected.set(0);
          this.tournamentManagerWakeChannel = null;
          this.launchServerLifecycleJob(
            Promise.resolve(supabase.removeChannel(channel)),
            'GameServer.tournament_manager_wake_closed_channel_remove_failed'
          );
          this.launchServerLifecycleJob(
            this.drainTournamentManagerWakes(),
            'GameServer.tournament_manager_wake_closed_drain_failed'
          );
          this.scheduleTournamentManagerWakeSubscriptionReconnect();
        }
      }, 'GameServer.managerWakes.status')
    );
    // Boot is a causal recovery signal even if the transport never reports
    // SUBSCRIBED. This closes the process-start gap without a polling loop.
    this.launchServerLifecycleJob(
      this.drainTournamentManagerWakes(),
      'GameServer.tournament_manager_wake_boot_drain_failed'
    );
    // Safety net under Realtime: a lost late_registration frame never leaves a
    // seated capacity table waiting for a full elimination sweep.
    this.scheduleTournamentCapacityWakeRecheck();
  }

  /** Recreate the durable-wake channel only after a close, error or timeout. */
  private scheduleTournamentManagerWakeSubscriptionReconnect(): void {
    if (
      !this.running ||
      this.tournamentManagerWakeChannel ||
      this.tournamentManagerWakeReconnectTimer
    ) {
      return;
    }
    const delayMs = this.tournamentManagerWakeReconnectBackoffMs;
    this.tournamentManagerWakeReconnectBackoffMs = Math.min(
      60_000,
      this.tournamentManagerWakeReconnectBackoffMs * 2
    );
    this.tournamentManagerWakeReconnectTimer = setTimeout(() => {
      this.tournamentManagerWakeReconnectTimer = null;
      if (!this.running || this.tournamentManagerWakeChannel) return;
      this.startTournamentManagerWakeSubscription();
    }, delayMs);
    this.tournamentManagerWakeReconnectTimer.unref?.();
  }

  /**
   * Preserve one failed durable-read cause with bounded backoff. This timer is
   * armed only by that failure and is cancelled by shutdown or a newer direct
   * signal; it never scans a healthy queue periodically.
   */
  private scheduleTournamentManagerWakeDrainRetry(): void {
    if (!this.running) return;
    this.tournamentManagerWakeDrainRequested = true;
    if (this.tournamentManagerWakeDrainRetryTimer) return;

    const generation = ++this.tournamentManagerWakeDrainRetryGeneration;
    const delayMs = this.tournamentManagerWakeDrainRetryBackoffMs;
    this.tournamentManagerWakeDrainRetryBackoffMs = Math.min(
      30_000,
      this.tournamentManagerWakeDrainRetryBackoffMs * 2
    );
    this.tournamentManagerWakeDrainRetryTimer = setTimeout(() => {
      if (generation !== this.tournamentManagerWakeDrainRetryGeneration) return;
      this.tournamentManagerWakeDrainRetryTimer = null;
      if (!this.running) return;
      this.launchServerLifecycleJob(
        this.drainTournamentManagerWakes(),
        'GameServer.tournament_manager_wake_read_retry_failed'
      );
    }, delayMs);
    this.tournamentManagerWakeDrainRetryTimer.unref?.();
  }

  /** A clean global proof page retires the exact failed-read retry cause. */
  private resetTournamentManagerWakeDrainRetry(): void {
    this.tournamentManagerWakeDrainRetryBackoffMs = 250;
    if (!this.tournamentManagerWakeDrainRetryTimer) return;
    clearTimeout(this.tournamentManagerWakeDrainRetryTimer);
    this.tournamentManagerWakeDrainRetryTimer = null;
    this.tournamentManagerWakeDrainRetryGeneration++;
  }

  /**
   * Admit one durable browser-action wake and acknowledge it only after the
   * owning manager exists and its process-wide scheduler has accepted the
   * signal. A managerless row deliberately remains pending for adoption.
   */
  private async admitTournamentManagerWake(row: Record<string, unknown>): Promise<boolean> {
    const id = Number(row.id);
    const generation = Number(row.generation);
    const tournamentId = String(row.tournament_id ?? '');
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !Number.isSafeInteger(generation) ||
      generation <= 0 ||
      !tournamentId ||
      row.consumed_at != null
    ) {
      return false;
    }
    let manager = this.tournamentEngines.get(tournamentId);
    if (manager?.isF06RecoveryOwner?.()) {
      // The durable request is also the continuation signal for this exact
      // admitted owner. Keep it pending on refusal; no timer, replacement
      // generation, or ordinary dealer supplies recovery correctness.
      await this.ensureTournamentManagerAdmission(
        tournamentId,
        'resume',
        'Continuing original tournament admission',
        this.lifecycleGeneration
      );
      manager = this.tournamentEngines.get(tournamentId);
    }
    if (!manager || !manager.isRunning()) return false;

    // Queue admission is not completion. Leave the row pending until the
    // manager finishes a full reason-aware sweep; a crash, lifecycle abort or
    // cooperative budget yield must be replayed by the next manager.
    const accepted = manager.requestEliminationSweep(String(row.reason ?? ''), id, generation);
    // A chair or a stack the database committed is shown now, not at each
    // table's next hand boundary (committedSeatShow.ts). Display only.
    if (wakeCommitsASeat(row.reason)) manager.showCommittedSeats?.();
    if (row.reason === 'late_registration') {
      await this.admitCapacityTablesOnLateRegistrationWake(tournamentId, manager);
    }
    return accepted;
  }

  /**
   * Start the dealers of committed late-registration (capacity) tables for
   * one ready manager. Shared by every delivery of a `late_registration` wake:
   * the Realtime frame, the boot/reconnect drain and the capacity recheck.
   * A full sweep may already be awaiting an unrelated bust transaction; the
   * committed capacity receipt only needs its dealer, not another money/seat
   * writer or permission to release that existing operation.
   */
  private async admitCapacityTablesOnLateRegistrationWake(
    tournamentId: string,
    manager: TournamentManager
  ): Promise<void> {
    if (!this.tournamentManagersReadyForCapacityWake?.has(manager)) return;
    const owner = manager;
    const lifecycle = this.lifecycleGeneration;
    await owner.admitCommittedCapacityTablesForWake(
      () =>
        this.running &&
        this.lifecycleGeneration === lifecycle &&
        this.tournamentEngines.get(tournamentId) === owner &&
        this.tournamentManagersReadyForCapacityWake?.has(owner) === true
    );
  }

  /**
   * A SEATED LATE-REGISTRATION TABLE NEVER WAITS FOR A LOST FRAME (2026-11-06).
   *
   * Realtime is the primary delivery of a `late_registration` wake, but it is
   * not a delivery guarantee: postgres_changes frames can be dropped or
   * throttled while the channel still reports SUBSCRIBED, and the drain only
   * re-reads on boot, reconnect or a failed read. When a frame was lost the
   * table's dealer was started only by a later full elimination sweep, which
   * on a busy field (constant busts, rebuys, rebalances and consolidation)
   * arrived minutes later.
   *
   * Production 2026-11-06 03:07-03:18 UTC, engine 71087373: every capacity
   * table opened after the 03:00 maintenance break waited for that sweep -
   * Six-Card Feature 1817ecac 72 s and 716f92a0 304 s (3 seated, no hand),
   * 40 Chip Bounty Freezeout 4b7f39d4 164 s - against a median of about 1 s
   * for the 30 capacity tables opened earlier that night. In each case the
   * table was committed by a generation bump of an already-pending wake row
   * and was admitted only seconds before that row's full sweep consumed it.
   *
   * So the process re-reads its pending `late_registration` wakes on a short
   * bounded cadence and runs exactly the same direct admission a frame would
   * have run. It is a safety net under Realtime, not a second writer: it only
   * starts dealers for receipts the database already committed with seated
   * entrants (idempotent per receipt), never requests or acknowledges a sweep,
   * and every gate of the direct path (ready manager, lifecycle, freeze,
   * finished event) still applies.
   */
  static readonly CAPACITY_WAKE_RECHECK_MS = 5_000;
  private tournamentCapacityWakeRecheckTimer: NodeJS.Timeout | null = null;
  private tournamentCapacityWakeRecheckInFlight = false;

  private scheduleTournamentCapacityWakeRecheck(): void {
    if (!this.running || this.tournamentCapacityWakeRecheckTimer) return;
    const lifecycle = this.lifecycleGeneration;
    this.tournamentCapacityWakeRecheckTimer = setTimeout(() => {
      this.tournamentCapacityWakeRecheckTimer = null;
      if (!this.running || this.lifecycleGeneration !== lifecycle) return;
      this.launchServerLifecycleJob(
        this.recheckTournamentCapacityWakes().finally(() =>
          this.scheduleTournamentCapacityWakeRecheck()
        ),
        'GameServer.tournament_capacity_wake_recheck_failed'
      );
    }, GameServer.CAPACITY_WAKE_RECHECK_MS);
    this.tournamentCapacityWakeRecheckTimer.unref?.();
  }

  private async recheckTournamentCapacityWakes(): Promise<void> {
    if (this.tournamentCapacityWakeRecheckInFlight || isMaintenanceFrozen()) return;
    this.tournamentCapacityWakeRecheckInFlight = true;
    try {
      const lifecycle = this.lifecycleGeneration;
      const { data, error } = await supabase
        .from('tournament_manager_wakes')
        .select('tournament_id')
        .eq('reason', 'late_registration')
        .is('consumed_at', null)
        .order('id', { ascending: true })
        .limit(200);
      if (!this.running || this.lifecycleGeneration !== lifecycle) return;
      if (error || !Array.isArray(data)) {
        if (error) reportError(error, 'GameServer.tournament_capacity_wake_recheck_read_failed');
        return;
      }
      const tournamentIds = [
        ...new Set(
          data
            .map((row: { tournament_id?: string | null }) => String(row.tournament_id ?? ''))
            .filter((tournamentId) => tournamentId.length > 0)
        ),
      ];
      await Promise.all(
        tournamentIds.map(async (tournamentId) => {
          const manager = this.tournamentEngines.get(tournamentId);
          if (!manager || !manager.isRunning() || manager.isF06RecoveryOwner?.()) return;
          try {
            await this.admitCapacityTablesOnLateRegistrationWake(tournamentId, manager);
          } catch (error) {
            reportError(error, 'GameServer.tournament_capacity_wake_recheck_admission_failed', {
              tournamentId,
            });
          }
        })
      );
    } finally {
      this.tournamentCapacityWakeRecheckInFlight = false;
    }
  }

  /** Acknowledge durable action wakes only after their full sweep completed. */
  async acknowledgeTournamentManagerWakes(
    tournamentId: string,
    wakeReceipts: TournamentManagerWakeReceipt[]
  ): Promise<{ ok: boolean; current: TournamentManagerWakeDatabaseState[] }> {
    if (wakeReceipts.length === 0) return { ok: true, current: [] };
    const exactIds = new Set<number>();
    for (const wake of wakeReceipts) {
      if (
        !Number.isSafeInteger(wake.id) ||
        wake.id <= 0 ||
        !Number.isSafeInteger(wake.generation) ||
        wake.generation <= 0 ||
        exactIds.has(wake.id)
      ) {
        return { ok: false, current: [] };
      }
      exactIds.add(wake.id);
    }

    const current: TournamentManagerWakeDatabaseState[] = [];
    try {
      for (const chunk of chunkTournamentManagerWakeReceipts(wakeReceipts)) {
        const { data, error } = await supabase.rpc('fn_ack_tournament_manager_wakes', {
          p_tournament_id: tournamentId,
          p_wake_ids: chunk.map((wake) => wake.id),
          p_wake_generations: chunk.map((wake) => wake.generation),
        });
        const result = (data ?? {}) as {
          ok?: boolean;
          reason?: string;
          current_receipts?: unknown;
        };
        const rows = Array.isArray(result.current_receipts) ? result.current_receipts : [];
        const parsed = rows
          .map((value) => value as Record<string, unknown>)
          .map((value) => ({
            id: Number(value.id),
            generation: Number(value.generation),
            consumed: value.consumed === true,
          }));
        const expectedIds = new Set(chunk.map((wake) => wake.id));
        const validContract =
          parsed.length === chunk.length &&
          parsed.every(
            (wake) =>
              Number.isSafeInteger(wake.id) &&
              expectedIds.delete(wake.id) &&
              Number.isSafeInteger(wake.generation) &&
              wake.generation > 0
          ) &&
          expectedIds.size === 0;
        if (!error && result.ok === true && validContract) {
          current.push(...parsed);
          continue;
        }
        reportError(
          new Error(
            `[GameServer] exact tournament manager wake acknowledgement failed for ${tournamentId}: ${error?.message ?? result.reason ?? (validContract ? 'database refusal' : 'invalid acknowledgement contract')}`
          ),
          'GameServer.tournament_manager_wake_ack_failed'
        );
        return { ok: false, current };
      }
      return { ok: true, current };
    } catch (err) {
      reportError(err, 'GameServer.tournament_manager_wake_ack_threw');
      return { ok: false, current };
    }
  }

  /**
   * Crash/lost-frame defence for the Realtime-first bridge. Bounded globally,
   * and optionally narrowed to the manager that has just become runnable.
   */
  private async drainTournamentManagerWakes(tournamentId?: string): Promise<void> {
    if (tournamentId) {
      const drained = await this.drainTournamentManagerWakePages(tournamentId);
      if (!drained) this.scheduleTournamentManagerWakeDrainRetry();
      return;
    }

    // A fresh direct signal pre-empts an older failed-read delay. If this read
    // also fails, it re-arms the same backoff chain below.
    if (this.tournamentManagerWakeDrainRetryTimer) {
      clearTimeout(this.tournamentManagerWakeDrainRetryTimer);
      this.tournamentManagerWakeDrainRetryTimer = null;
      this.tournamentManagerWakeDrainRetryGeneration++;
    }
    // Every global cause latches, including one received after the current
    // pass issued its final SELECT but before it released ownership.
    this.tournamentManagerWakeDrainRequested = true;
    if (this.tournamentManagerWakeDrainInFlight) return;
    this.tournamentManagerWakeDrainInFlight = true;
    try {
      while (this.running && this.tournamentManagerWakeDrainRequested) {
        this.tournamentManagerWakeDrainRequested = false;
        const drained = await this.drainTournamentManagerWakePages();
        if (!drained) {
          this.scheduleTournamentManagerWakeDrainRetry();
          break;
        }
        this.resetTournamentManagerWakeDrainRetry();
      }
    } finally {
      this.tournamentManagerWakeDrainInFlight = false;
    }

    // Close the final-page edge: a signal that landed after the while check
    // but before ownership cleared must start the next pass itself.
    if (
      this.running &&
      this.tournamentManagerWakeDrainRequested &&
      !this.tournamentManagerWakeDrainRetryTimer
    ) {
      this.launchServerLifecycleJob(
        this.drainTournamentManagerWakes(),
        'GameServer.tournament_manager_wake_redrain_failed'
      );
    }
  }

  /** One bounded, keyset-paged snapshot of durable manager wake receipts. */
  private async drainTournamentManagerWakePages(tournamentId?: string): Promise<boolean> {
    const lifecycle = this.lifecycleGeneration;
    const ownsRead = () => this.running && this.lifecycleGeneration === lifecycle;
    const pageSize = tournamentId ? 50 : 200;
    let afterId = 0;
    let admissionFailed = false;
    for (;;) {
      if (!ownsRead()) return true;
      let query = supabase
        .from('tournament_manager_wakes')
        .select('id,tournament_id,reason,generation,created_at,consumed_at')
        .is('consumed_at', null)
        .gt('id', afterId)
        .order('id', { ascending: true })
        .limit(pageSize);
      if (tournamentId) query = query.eq('tournament_id', tournamentId);
      const response = await (async () => {
        try {
          return await query;
        } catch (err) {
          reportError(err, 'GameServer.tournament_manager_wake_drain_read_threw');
          return null;
        }
      })();
      if (!ownsRead()) return true;
      if (!response) return false;
      const { data, error } = response;
      if (error) {
        reportError(error, 'GameServer.tournament_manager_wake_drain_read_failed');
        return false;
      }
      if (!Array.isArray(data)) {
        reportError(
          new Error('Tournament wake inbox returned no readable page'),
          'GameServer.tournament_manager_wake_drain_read_failed'
        );
        return false;
      }
      const rows = data;
      for (const row of rows) {
        if (!ownsRead()) return true;
        try {
          await this.admitTournamentManagerWake(row as Record<string, unknown>);
        } catch (error) {
          if (!ownsRead()) return true;
          // The durable receipt still owns this request. Keep its failure for
          // the existing drain backoff, but let independent rows proceed. A
          // rejected admission must neither acknowledge work nor discard the
          // boot/reconnect signal that was responsible for reading it.
          admissionFailed = true;
          reportError(error, 'GameServer.tournament_manager_wake_drain_admission_failed', {
            tournamentId: row?.tournament_id,
            wakeId: row?.id,
          });
        }
      }
      if (rows.length < pageSize) return !admissionFailed;
      afterId = Number(rows[rows.length - 1]?.id ?? 0);
      if (!Number.isSafeInteger(afterId) || afterId <= 0) {
        reportError(
          new Error('Tournament wake drain received a non-monotonic page cursor'),
          'GameServer.tournament_manager_wake_drain_cursor_invalid'
        );
        return false;
      }
      // Yield between bounded pages. This continues the same work signal;
      // it is not a timer, poll, cron, or later reconciliation pass.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  /**
   * Drain durable bounty obligations from Realtime/startup/thaw signals. The
   * database claims at most twenty rows per statement; if more work is due we
   * yield once and continue the SAME signal. A future mystery reveal arms the
   * exact persisted due instant. Nothing here runs from table/tournament
   * discovery and there is no polling interval.
   */
  private async sweepPendingTournamentBounties(): Promise<void> {
    if (this.bountyRecoverySweepInFlight) return;

    this.bountyRecoverySweepInFlight = true;
    bountyRecoverySweepInflight.set(1);
    const startedAt = Date.now();
    try {
      while (this.running && this.bountyRecoveryRequested) {
        this.bountyRecoveryRequested = false;
        if (isMaintenanceFrozen()) {
          bountyRecoverySweepRunsTotal.inc(1, { outcome: 'frozen' });
          break;
        }

        const { data, error } = await supabase.rpc('fn_sweep_pending_tournament_bounties', {
          p_tournament_id: null,
          p_limit: 20,
        });
        if (error) {
          bountyRecoverySweepRunsTotal.inc(1, { outcome: 'error' });
          reportError(error, 'GameServer.bounty_outbox_recovery_failed');
          this.armPendingTournamentBountyRecovery(this.bountyRecoveryTransportBackoffMs);
          this.bountyRecoveryTransportBackoffMs = Math.min(
            60_000,
            this.bountyRecoveryTransportBackoffMs * 2
          );
          break;
        }
        const answer = (Array.isArray(data) ? data[0] : data) as {
          ok?: boolean;
          pending?: number;
          processed?: number;
          failed?: number;
          reason?: string;
          retry_after_ms?: number | string | null;
          settled_tournament_ids?: unknown;
        } | null;
        if (answer?.ok !== true) {
          bountyRecoverySweepRunsTotal.inc(1, { outcome: 'error' });
          reportError(
            new Error(
              `[GameServer] bounty outbox recovery refused: ${answer?.reason ?? 'empty response'}`
            ),
            'GameServer.bounty_outbox_recovery_refused'
          );
          this.armPendingTournamentBountyRecovery(this.bountyRecoveryTransportBackoffMs);
          this.bountyRecoveryTransportBackoffMs = Math.min(
            60_000,
            this.bountyRecoveryTransportBackoffMs * 2
          );
          break;
        }

        this.bountyRecoveryTransportBackoffMs = 1_000;
        const pending = Math.max(0, Number(answer.pending) || 0);
        const processed = Math.max(0, Number(answer.processed) || 0);
        const failed = Math.max(0, Number(answer.failed) || 0);
        if (pending === 0 || processed > 0) this.bountyRecoveryContentionBackoffMs = 50;
        bountyRecoveryPending.set(pending);
        bountyRecoverySweepRunsTotal.inc(1, { outcome: failed > 0 ? 'partial' : 'completed' });

        // A successful payout can unblock a different manager from the one
        // that owned the recovery RPC. Wake it directly as well as through
        // the durable Realtime UPDATE, so same-process progress is immediate.
        const settledTournamentIds = Array.isArray(answer.settled_tournament_ids)
          ? [...new Set(answer.settled_tournament_ids.map((id) => String(id)))].slice(0, 20)
          : [];
        for (const tournamentId of settledTournamentIds) {
          this.tournamentEngines.get(tournamentId)?.requestEliminationSweep('bounty_settled');
        }

        if (failed > 0) {
          reportError(
            new Error(
              `[GameServer] bounty outbox recovery left ${failed} failed attempt(s); ${pending} pending`
            ),
            'GameServer.bounty_outbox_recovery_partial'
          );
        }
        if (pending === 0) continue;

        const retryAfterMs = Number(answer.retry_after_ms);
        if (!Number.isFinite(retryAfterMs) || retryAfterMs < 0) {
          reportError(
            new Error('[GameServer] pending bounty outbox has no valid retry_after_ms'),
            'GameServer.bounty_outbox_due_time_missing'
          );
          this.armPendingTournamentBountyRecovery(1_000);
          break;
        }
        if (retryAfterMs > 25) {
          this.armPendingTournamentBountyRecovery(retryAfterMs);
          break;
        }

        if (processed === 0) {
          // SKIP LOCKED can prove that work exists while another engine or
          // manager still owns the exact row. Back off this causal signal with
          // jitter so competing processes do not synchronize into a new RPC
          // storm. Any committed UPDATE still pre-empts this with an immediate
          // Realtime signal.
          const contentionDelayMs = Math.max(
            25,
            Math.floor(this.bountyRecoveryContentionBackoffMs * (0.75 + Math.random() * 0.5))
          );
          this.bountyRecoveryContentionBackoffMs = Math.min(
            1_000,
            this.bountyRecoveryContentionBackoffMs * 2
          );
          this.armPendingTournamentBountyRecovery(contentionDelayMs);
          break;
        }

        // The bounded page filled or a PKO predecessor just became eligible.
        // Continue this exact work signal after yielding to table actions.
        this.bountyRecoveryRequested = true;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    } catch (err) {
      bountyRecoverySweepRunsTotal.inc(1, { outcome: 'error' });
      reportError(err, 'GameServer.bounty_outbox_recovery_threw');
      this.armPendingTournamentBountyRecovery(this.bountyRecoveryTransportBackoffMs);
      this.bountyRecoveryTransportBackoffMs = Math.min(
        60_000,
        this.bountyRecoveryTransportBackoffMs * 2
      );
    } finally {
      this.bountyRecoverySweepInFlight = false;
      bountyRecoverySweepInflight.set(0);
      bountyRecoverySweepMs.observe(Date.now() - startedAt);
    }

    // Close the narrow edge where a Realtime frame arrived after the loop's
    // condition but before the in-flight flag cleared.
    if (this.running && this.bountyRecoveryRequested && !isMaintenanceFrozen()) {
      this.requestPendingTournamentBountyRecovery();
    }
  }

  /**
   * PAID SEATS FOR EVERY SEAT-FIRST GAME, IN TWO QUERIES (2026-08-23).
   *
   * A Spin starts when its seats are BOUGHT, so both start gates have to know
   * the live seat count. Asking per tournament meant two round trips each, and
   * with ~33 Spins on the board this ran ~13 extra queries a second, forever,
   * just to decide that nothing had changed. Batched here instead: one read
   * for the live tables, one for their seats.
   *
   * Extracted from discoverTournaments on 2026-08-28 so the seat-first fast
   * start loop (discoverSeatFirstStarts below) counts seats with EXACTLY the
   * same rules — same primary-table election, same telemetry — and the two
   * loops cannot drift apart.
   *
   * THE TABLE THE GAME IS ON, WHICH IS NOT ALWAYS THE NEWEST ONE.
   *
   * This used to take the freshest non-closed table, on the reasoning that the
   * recycler leaves the newest open and an older sibling not yet stamped
   * closed is a corpse. That is true of a RECYCLED table and false of a
   * DUPLICATE one, and these games are created with two `waiting` tables
   * about 0.6s apart: the players sit on the FIRST, and the empty one is
   * NEWER.
   *
   * Measured 2026-08-24: of 31 seat-first games past their start time, 28
   * were blocked this way and in 12 an empty table had outranked a sibling
   * holding every player in the game. Grouped by hour the count of games with
   * a duplicate live table equalled the count of stuck games exactly - 2/2,
   * 2/2, 9/9, 1/1, 1/1. One game had been waiting 486 minutes to deal.
   *
   * Occupancy first, oldest to break the tie. Identical to
   * fn_tournament_primary_table in the database and to the ordering
   * fn_seat_late_registrant already used, so the engine, the counter and the
   * seating path cannot disagree about which table is the game. Seats are
   * read for every live table rather than for one guessed table, which is
   * what makes the choice possible at all.
   */
  /**
   * ENTRANTS ON THE ROSTER, FOR EVERY REGISTRATION-FIRST ROW, IN ONE PASS
   * (2026-09-24).
   *
   * The same count topUpWithHorses measures its shortfall in: rows in
   * tournament_players whose status is registered or playing. A horse is an
   * entrant like any other (CLAUDE.md 10.5). Keyset-paged per chunk of 100
   * ids, so a large board is a handful of reads rather than one per row, and
   * PostgREST's row ceiling cannot truncate it silently. A chunk that could
   * not be read completely is left out of the map (the caller keeps the
   * counter for those rows) and fetchAllRows has already reported it.
   */
  private async readEntrantRosterCounts(rows: Array<{ id: string }>): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (let offset = 0; offset < rows.length; offset += 100) {
      const ids = rows.slice(offset, offset + 100).map((row) => row.id);
      const page = await fetchAllRows<{ id: string; tournament_id: string }>(
        (cursor, want) => {
          let q = supabase
            .from('tournament_players')
            .select('id, tournament_id')
            .in('tournament_id', ids)
            .in('status', ['registered', 'playing'])
            .order('id', { ascending: true })
            .limit(want);
          if (cursor) q = q.gt('id', cursor);
          return q;
        },
        { label: 'GameServer.registeringRoster', maxRows: 100_000 }
      );
      if (!page.complete) continue;
      for (const id of ids) counts.set(id, 0);
      for (const row of page.rows) {
        const tid = String(row.tournament_id ?? '');
        if (counts.has(tid)) counts.set(tid, (counts.get(tid) ?? 0) + 1);
      }
    }
    return counts;
  }

  /**
   * The durable empty-top-up count for these events (2026-10-26). Read-only;
   * an unreadable table reads as no count, which only ever delays a cancel
   * until this process's own top-up has come back empty, as before.
   */
  private async readDurableEmptyTopUps(ids: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;
    try {
      for (let offset = 0; offset < ids.length; offset += IN_LIST_CHUNK) {
        const { data, error } = await supabase
          .from('tournament_past_start_top_ups')
          .select('tournament_id, empty_top_ups')
          .in('tournament_id', ids.slice(offset, offset + IN_LIST_CHUNK));
        if (error) {
          reportError(error, 'GameServer.durable_empty_top_ups_unreadable');
          return counts;
        }
        for (const row of (data ?? []) as Array<{
          tournament_id?: unknown;
          empty_top_ups?: unknown;
        }>) {
          const n = Number(row.empty_top_ups);
          if (row.tournament_id && Number.isFinite(n) && n > 0) {
            counts.set(String(row.tournament_id), n);
          }
        }
      }
    } catch (error) {
      reportError(error, 'GameServer.durable_empty_top_ups_unreadable');
    }
    return counts;
  }

  /**
   * Write what the past-start top-up found (2026-10-26): `emptyTopUps` empty
   * asks in a row, or null when somebody was added or the event was
   * cancelled, which deletes the row. Best effort; a failed write is reported
   * and costs only the restart-survival of the count.
   */
  private async recordPastStartTopUpOutcome(
    tournamentId: string,
    emptyTopUps: number | null
  ): Promise<void> {
    try {
      if (emptyTopUps === null) {
        const { error } = await supabase
          .from('tournament_past_start_top_ups')
          .delete()
          .eq('tournament_id', tournamentId);
        if (error)
          reportError(error, 'GameServer.durable_empty_top_ups_write_failed', { tournamentId });
        return;
      }
      const at = new Date().toISOString();
      const { error } = await supabase.from('tournament_past_start_top_ups').upsert(
        {
          tournament_id: tournamentId,
          empty_top_ups: emptyTopUps,
          last_asked_at: at,
          updated_at: at,
        },
        { onConflict: 'tournament_id' }
      );
      if (error)
        reportError(error, 'GameServer.durable_empty_top_ups_write_failed', { tournamentId });
    } catch (error) {
      reportError(error, 'GameServer.durable_empty_top_ups_write_failed', { tournamentId });
    }
  }

  private async readSeatFirstPaidSeats(
    seatFirstRows: Array<{ id: string }>
  ): Promise<Map<string, number>> {
    const paidSeatsByTournament = new Map<string, number>();
    if (seatFirstRows.length === 0) return paidSeatsByTournament;

    const { data: liveTables, error: liveTablesErr } = await supabase
      .from('tables')
      .select('id, tournament_id, created_at')
      .in(
        'tournament_id',
        seatFirstRows.map((t) => t.id)
      )
      .neq('status', 'closed');
    if (liveTablesErr) {
      // A silent failure here read as paidSeats=0 fleet-wide and no
      // seat-first game could start, with zero telemetry (2026-08-24).
      reportError(
        new Error(`[GameServer] seat-first live-table read failed: ${liveTablesErr.message}`),
        'GameServer.seat_first_table_read_failed'
      );
    }

    const liveTableIds = (liveTables || [])
      .map((row) => String((row as { id?: string }).id ?? ''))
      .filter((id) => id.length > 0);
    if (liveTableIds.length > 0) {
      const { data: seatRows, error: seatRowsErr } = await supabase
        .from('table_seats')
        .select('table_id')
        .in('table_id', liveTableIds)
        .is('left_at', null);
      if (seatRowsErr) {
        reportError(
          new Error(`[GameServer] seat-first seat-count read failed: ${seatRowsErr.message}`),
          'GameServer.seat_first_seat_read_failed'
        );
      }

      const seatsByTable = new Map<string, number>();
      for (const s of seatRows || []) {
        const tbl = String((s as { table_id: string }).table_id);
        seatsByTable.set(tbl, (seatsByTable.get(tbl) ?? 0) + 1);
      }
      /* Most live seats wins; the oldest table breaks a tie so the
         ORIGINAL survives a duplicate and the answer is stable between
         passes. */
      const primaryTable = new Map<string, { id: string; seats: number; createdAt: number }>();
      for (const row of liveTables || []) {
        const tid = String((row as { tournament_id?: string }).tournament_id ?? '');
        if (!tid) continue;
        const id = String((row as { id?: string }).id ?? '');
        if (!id) continue;
        const createdAt = new Date(
          String((row as { created_at?: string }).created_at ?? 0)
        ).getTime();
        const seats = seatsByTable.get(id) ?? 0;
        const seen = primaryTable.get(tid);
        if (!seen || seats > seen.seats || (seats === seen.seats && createdAt < seen.createdAt)) {
          primaryTable.set(tid, { id, seats, createdAt });
        }
      }
      /**
       * SEATS SPLIT ACROSS DUPLICATE TABLES STILL COUNT (2026-08-28).
       *
       * The election above answers "which table IS the game", and that is the
       * right question for seating. It was also being used as the paid-seat
       * COUNT, which is a different question — it takes the max and discards
       * every seat on a sibling live table. These games are created with two
       * `waiting` tables about 0.6s apart (see the note above), so a 3-seat
       * spin can land 2+1 across the pair. That yielded paidSeats = 2, and
       * then nothing in the platform could see it:
       *
       *   - the main start gate needs paid >= max_players: never opens;
       *   - the fast lane uses the same number: skips it;
       *   - the fully-paid stall watchdog is gated on `paid < seats`, so it
       *     stays silent too.
       *
       * Three paid seats, no game, no telemetry, indefinitely. The money is
       * taken either way, so the honest count is every live seat the
       * tournament holds. The primary table still decides WHERE to seat.
       */
      const seatsByTournament = new Map<string, number>();
      for (const row of liveTables || []) {
        const tid = String((row as { tournament_id?: string }).tournament_id ?? '');
        const id = String((row as { id?: string }).id ?? '');
        if (!tid || !id) continue;
        seatsByTournament.set(tid, (seatsByTournament.get(tid) ?? 0) + (seatsByTable.get(id) ?? 0));
      }
      for (const [tid, tbl] of primaryTable) {
        const total = seatsByTournament.get(tid) ?? tbl.seats;
        if (total > tbl.seats) {
          console.warn(
            `[GameServer] Seat-first game ${tid.slice(0, 8)} has ${total} paid seat(s) split across ` +
              `duplicate live tables (primary ${tbl.id.slice(0, 8)} holds ${tbl.seats}) - counting all of them`
          );
        }
        paidSeatsByTournament.set(tid, total);
      }
    }
    return paidSeatsByTournament;
  }

  /**
   * ── SEAT-FIRST FAST START (Dan 2026-08-21, verbatim: "THE WHEEL STARTS
   * SPINNING THE MOMENT THE 3RD PLAYER PAYS FOR HIS SEAT") ──────────────────
   *
   * discoverTournaments carries the whole board on every pass: the MTT horse
   * ramp, the past-start top-up, and an await per tournament in between. With
   * ~180 games REGISTERING a full pass takes on the order of a minute under
   * load, so a spin whose last seat was bought just after its row was read
   * waited a whole pass to deal. Measured live 2026-08-28 against production:
   * median 62 seconds from third paid seat to started_at across 684 spins in
   * 24 hours, p90 88s, worst 3.5 minutes (the fully-paid stall watchdog) —
   * and the shared wheel reveal, which is anchored to the third payment, had
   * often expired before any client heard the game existed.
   *
   * This loop does exactly one job so its pass is three cheap reads: find
   * REGISTERING seat-first games, count their paid seats through the same
   * readSeatFirstPaidSeats the main loop uses, start the full ones. Every
   * other duty deliberately stays in discoverTournaments.
   *
   * Double-start safety: both loops re-check tournamentEngines synchronously
   * in the same tick they set it (no await between check and set), so two
   * managers can never be created for one id. A held manager that is not
   * running is the standdown zombie the fully-paid watchdog exists for —
   * TournamentManager.start() sets running=true on entry synchronously, so a
   * held-but-not-running manager has genuinely stood down or finished, and
   * deleting it here just lets the retry happen in 5s instead of 3 minutes.
   * start() itself re-validates the field and the payments, so a retry
   * against a game that stood down for a real reason stands down again.
   */
  private async discoverSeatFirstStarts(): Promise<void> {
    const generation = this.lifecycleGeneration;
    while (this.directAdmissionIsCurrent(generation)) {
      try {
        const { data: registering, error: registeringErr } = await supabase
          // start_time is selected for the window rule below: for a seat-first
          // game the recycler sets it to "when the human window ends" (see
          // seatFirstHumanWindowMs in TournamentRecurringService).
          .from('tournaments')
          // prize_pool_finalized: a board whose pool is finalized has left
          // registration (see the fill gate below), whatever its status says.
          .select(
            'format_contract, id, name, max_players, variant, start_time, created_at, prize_pool_finalized'
          )
          .eq('status', 'REGISTERING')
          .in('variant', ['spin', 'sng']);
        if (registeringErr) {
          reportError(
            new Error(
              `[GameServer] seat-first fast-start board read failed: ${registeringErr.message}`
            ),
            'GameServer.seat_first_fast_board_read_failed'
          );
        } else {
          // Same seat-first definition as discoverTournaments and
          // fn_take_seat_and_buy_in: spin, or a 2-seat SNG (heads-up).
          const seatFirstRows = (registering || []).filter((t) => isPersistedSeatFirst(t));
          const paidSeats = await this.readSeatFirstPaidSeats(seatFirstRows);
          let spinTwoOfThreeCount = 0;
          for (const row of seatFirstRows) {
            if (row.variant === 'spin' && (Number(row.max_players) || 0) >= 3) {
              if ((paidSeats.get(String(row.id)) ?? 0) === 2) spinTwoOfThreeCount++;
            }
          }
          // Pass-scoped mutable tracker shared across every fire-and-forget
          // fillPartialSeatFirstGame job launched in this pass: when a job
          // succeeds in promoting a 1/3 Spin to 2/3, it increments `count`
          // BEFORE releasing its in-flight claim so sibling jobs from the same
          // pass never read a stale snapshot and overshoot SPIN_MAX_TWO_OF_THREE.
          const spinTwoOfThreeTracker = { count: spinTwoOfThreeCount };
          for (const t of seatFirstRows) {
            if (!this.directAdmissionIsCurrent(generation)) break;
            // THE FREEZE IS TOTAL (Dan 2026-09-03): a seat-first start seats its
            // players and a partial fill buys horses in.
            if (isMaintenanceFrozen()) break;
            const id = String(t.id);
            const seats = Number(t.max_players) || 0;
            const paid = paidSeats.get(id) ?? 0;

            /**
             * ── AND THE WINDOW IS A WINDOW, NOT A WAIT (round 15) ───────────
             *
             * A horse-opened board holds its LAST seat for a human for 60-150
             * randomised seconds (seatFirstHumanWindowMs), and `start_time` is
             * the instant that window closes. After it closes the board is
             * supposed to fill itself immediately. Measured over 6 hours it
             * did not: median partial dwell 296s, p90 1,608s, worst 115
             * MINUTES, with 222 of 330 spins (67%) overshooting the 180s
             * ceiling and 89 sitting longer than ten minutes.
             *
             * The reason is the same one round 13 found for humans: the only
             * steady-state filler for a partial board lived in
             * discoverTournaments' past-start branch, the loop most disturbed
             * by an engine restart. So a board whose window had closed simply
             * waited for that loop to come back.
             *
             * A stale 2/3 board is not harmless: it still COVERS its price
             * point for ensureBoardOpen, so no replacement is created, and the
             * lobby fills with games that look joinable and never deal.
             *
             * The rule is therefore: fill a partial seat-first board when a
             * human is in it (round 13) OR when its human window has closed.
             * The window itself is untouched - it is honoured exactly, and
             * only the lateness is removed.
             */
            /**
             * ── A HUMAN IS NEVER LEFT WAITING (2026-08-29, round 13) ────────
             *
             * Dan, live, 18:06Z today: bought a seat in a held-empty Spin,
             * sat alone for 24 seconds while nothing came, gave up — and the
             * horses filled that exact game six minutes after he left.
             * Production showed why the wait was so erratic: the fill lived
             * only in discoverTournaments' past-start branch, and today's
             * twenty engine deploys each opened a 3-13 minute window where
             * that loop was not running (29 such windows in 12 hours). A
             * human who sits during one waits it out with no fill at all.
             *
             * So the FAST lane — the lightest loop in the process, running
             * from the first seconds of boot — now owns the human case too:
             * a partially-paid seat-first game with a HUMAN in a seat is
             * topped up immediately, per Dan's 2026-08-26 rule ("the moment
             * one does, topUpWithHorses fills the remaining seats") - since
             * 2026-10-04 the moment that human's partner hold ends, so two
             * people can meet at one table (seatFirstHumanPartnerHoldUntilMs). A
             * partial game with only horses is left alone on purpose: that
             * is the horse-opened board holding its last seat for a human
             * (60-150s window), and the held-empty rotation — filling those
             * here would erase both designs.
             */
            /* A FINALIZED POOL IS NOT FILLED (2026-09-11). Thirty-nine seat-first
               games dealt on 2026-09-08 sat REGISTERING at 1/2 and 2/3 with
               their pools finalized, and this lane asked topUpWithHorses to
               fill each one every backoff and raised `seat_first_human_waiting`
               for it every minute - 298 alarms an hour saying "CANNOT FILL"
               about games that had already been played. The seat RPC answers
               tournament_full for a finalized seat-first row (every entry it
               sold is counted, busted or not), so the ask can only ever cost
               the lock. The main walk reports the row once; here it is simply
               not asked. The start gate below is untouched. */
            const finalized =
              (t as { prize_pool_finalized?: boolean | null }).prize_pool_finalized === true;
            if (!finalized && seats > 0 && paid > 0 && paid < seats) {
              /* Has the human window closed? A missing or unparseable
                 start_time is treated as NOT closed, so a malformed row can
                 never cause a board to be filled early - it simply waits for
                 the human, which is the safe direction. */
              const startMs = t.start_time ? Date.parse(String(t.start_time)) : NaN;
              const windowClosed = Number.isFinite(startMs) && startMs <= Date.now();
              this.launchDiscoveryJob(
                this.fillPartialSeatFirstGame(
                  id,
                  seats,
                  paid,
                  windowClosed,
                  startMs,
                  Date.parse(String((t as { created_at?: string | null }).created_at ?? '')),
                  t.variant === 'spin' ? spinTwoOfThreeTracker : undefined
                ),
                'GameServer.human_seat_first_fill_error',
                { tournamentId: id }
              );
            }

            if (seats <= 0 || paid < seats) continue;

            /**
             * A PARKED LAUNCH IS LEFT ALONE (2026-09-10). The "stop the dead
             * manager, start a fresh one" below is what turned one refused
             * draw into ~87 database calls a second across the board: the
             * manager stood down for a reason the database had just said was
             * deterministic, and this pass restarted it a second later. The
             * draw path (spinLaunchParking.ts) now parks the id with a
             * doubling window; until that window ends, nothing here touches
             * it, not even the stale-manager stop.
             */
            if (spinLaunchParks.isParked(id)) continue;

            const held = this.tournamentEngines.get(id);
            if (held && !held.isRunning()) {
              await this.stopTournamentManagerIfOwned(
                id,
                held,
                'GameServer.seat_first_fast_stale_manager_stop_failed'
              );
            }
            if (this.tournamentEngines.has(id)) continue;

            this.launchDiscoveryJob(
              this.ensureTournamentManagerAdmission(
                id,
                'start',
                `Fast-starting seat-first game: ${t.name} (${paid}/${seats} seats sold)`,
                generation
              ),
              'GameServer.seat_first_fast_start_failed',
              { tournamentId: id }
            );
          }
        }
      } catch (err) {
        reportError(err, 'GameServer.seat_first_fast_start_error');
      }
      /* ONE SECOND, not five. See SEAT_FIRST_START_INTERVAL: Dan's rule is a
         number, and four fifths of the old floor was this line. */
      await this.sleep(SEAT_FIRST_START_INTERVAL);
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  BRING A STRANDED PLAYER BACK TO THE FELT
   * ═══════════════════════════════════════════════════════════════════════
   *
   * The rules, and the tournament that sat silent for 5h21m holding them
   * apart, are in `tournament/orphanedSeatRepair.ts`. This method is the one
   * read that finds the shape and the hand-off to the manager that owns the
   * move; the move itself goes through `executePlayerMoves`, the only hardened
   * seat-move path on the platform, so this sweep writes no seat rows itself.
   *
   * A tournament with no live manager on this instance is left for the next
   * pass: discovery adopts it within a cycle and the repair runs then. Doing
   * the move without a manager would mean re-implementing the move, which is
   * how the duplicate-seat incidents of 2026-08-20 and 2026-08-25 happened.
   */
  /** Explicit operator operation only. The persisted request is read before
   * touching physical engines; no discovery pass or recurring repair invokes it.
   */
  prepareTournamentOriginalRecovery(
    operationId: string,
    tournamentId: string,
    nonce: string
  ): unknown {
    if (operationId !== ORIGINAL_RECOVERY_OPERATION || !ORIGINAL_RECOVERY_TWENTY.has(tournamentId))
      throw new Error('original_recovery_exact_owner_cohort_required');
    if (isMaintenanceFrozen() || this.maintenanceBreak.isActive())
      throw new Error('original_recovery_maintenance_not_released');
    const manager = this.tournamentEngines.get(tournamentId);
    if (!manager || !manager.hasCurrentTournamentLeaseAuthority())
      throw new Error('original_recovery_current_manager_unavailable');
    return {
      ...manager.prepareTournamentOriginalRecovery(operationId, nonce),
      instance_id: INSTANCE_ID,
      release_sha: ENGINE_RELEASE_IDENTITY.releaseSha,
    };
  }

  readTournamentOriginalRecoveryPreparation(
    operationId: string,
    tournamentId: string,
    nonce: string
  ): unknown {
    if (operationId !== ORIGINAL_RECOVERY_OPERATION || !ORIGINAL_RECOVERY_TWENTY.has(tournamentId))
      throw new Error('original_recovery_exact_owner_cohort_required');
    const manager = this.tournamentEngines.get(tournamentId);
    if (!manager) throw new Error('original_recovery_current_manager_unavailable');
    return {
      ...manager.readTournamentOriginalRecoveryPreparation(operationId, nonce),
      instance_id: INSTANCE_ID,
      release_sha: ENGINE_RELEASE_IDENTITY.releaseSha,
    };
  }

  async acknowledgeTournamentAbortBoundary(
    operationId: string,
    tournamentId: string,
    closureMode?: TournamentAbortClosureMode
  ): Promise<unknown> {
    const { data, error } = await supabase.rpc('fn_ca_tournament_abort_stop_state', {
      p_operation_id: operationId,
      p_tournament_id: tournamentId,
    });
    if (
      error ||
      data?.ok !== true ||
      data.operation_id !== operationId ||
      data.tournament_id !== tournamentId ||
      !Array.isArray(data.tables)
    )
      throw new Error('tournament_abort_original_request_unproven');
    const manager = this.tournamentEngines.get(tournamentId);
    if (data.state === 'recovery' || (manager && !manager.tournamentAbortActuationAllowed())) {
      // A withdrawn closure returns the event to ordinary play: a held
      // generation is retired so the RUNNING resume rebuilds it.
      if (data.state === 'recovery') {
        const held = this.operatorClosureHolds?.delete(tournamentId) ?? false;
        await this.clearDurableOperatorClosureHold(operationId, tournamentId);
        if (held && manager && manager.heldForOperatorClosure?.())
          await this.stopTournamentManagerIfOwned(
            tournamentId,
            manager,
            'GameServer.operator_closure_hold_withdrawn_stop_failed'
          );
      }
      throw new Error('operator_abort_withdrawn_for_original_recovery');
    }
    if (data.state === 'settled') {
      if (
        data.receipt?.fully_settled !== true ||
        data.tournament_status !== 'CANCELLED' ||
        data.receipt.operation_id !== operationId ||
        data.receipt.tournament_id !== tournamentId
      )
        throw new Error('tournament_abort_terminal_receipt_unproven');
      const originalGeneration = data.receipt.quiescence?.generation;
      if (
        typeof originalGeneration !== 'string' ||
        !originalGeneration ||
        (data.current_generation !== null && data.current_generation !== originalGeneration)
      )
        throw new Error('tournament_abort_terminal_generation_unproven');
      if (manager) {
        if (manager.getTournamentLeaseGeneration() !== originalGeneration)
          throw new Error('tournament_abort_terminal_owner_mismatch');
        // This checks the stable operation even after a prior release flag.
        manager.releaseTournamentAbortBoundary(operationId);
        const stopped = await this.stopTournamentManagerIfOwned(
          tournamentId,
          manager,
          'GameServer.tournament_abort_final_stop_failed'
        );
        if (!stopped) throw new Error('tournament_abort_final_retirement_unconfirmed');
      }
      // A lost lease-release response may outlive the manager map slot. Join
      // or resume only this original generation's existing release operation.
      await this.awaitTournamentManagerLeaseRelease(tournamentId, originalGeneration);
      if (this.tournamentEngines.has(tournamentId))
        throw new Error('tournament_abort_runtime_slot_retained');
      this.operatorClosureHolds?.delete(tournamentId);
      await this.clearDurableOperatorClosureHold(operationId, tournamentId);
      return { ...data, runtime_retired: true };
    }
    if (
      data.state === 'quiesced' &&
      data.current_boundary_valid === true &&
      data.quiescence_generation === data.current_generation
    )
      return data;
    if (
      !manager ||
      !data.current_generation ||
      manager.getTournamentLeaseGeneration() !== data.current_generation ||
      !manager.hasCurrentTournamentLeaseAuthority()
    )
      return {
        state: 'pending',
        operation_id: operationId,
        tournament_id: tournamentId,
        reason: 'current_original_manager_unavailable',
      };
    // BULK CLOSURE STAYS OUT OF LIVE PLAY (2026-11-05). Everything below is
    // physical: the manager parks, fences and retires the event's tables
    // while holding the cancellation lane, or the closure-hold handoff stops
    // the playing manager. Refuse it inside the break window, during
    // maintenance or its resume, and for a large event outside the daily
    // quiet hours. Read-only above this line; nothing to undo.
    await this.assertBulkClosureAdmitted(tournamentId);
    if (closureMode !== 'equal_share' || manager.heldForOperatorClosure?.())
      return manager.acknowledgeTournamentAbortBoundary({ ...data, closureMode });
    /* A PLAYING MANAGER THAT CANNOT CLOSE HANDS THE EVENT TO A CLOSURE HOLD
       (2026-11-05). See TournamentManagerBase.holdForOperatorClosure. A
       ready graph closes exactly as before. One that is not ready, or a
       closure that throws inside a playing generation, retires that
       generation; its successor is adopted as a hold, and this same durable
       request, repeated, closes it from database-certified absence. */
    let runtime: unknown;
    let failure: unknown = null;
    try {
      runtime = await manager.acknowledgeTournamentAbortBoundary({ ...data, closureMode });
    } catch (error) {
      failure = error;
    }
    // Only answers a playing generation cannot outgrow: its graph never
    // quiets, its retired dealers never certify a stopped hand, or its
    // tables never match the durable roster. Transient tails are retried.
    const notReady =
      failure === null &&
      (runtime as { state?: unknown } | null)?.state === 'pending' &&
      GameServer.OPERATOR_CLOSURE_HANDOFF_REASONS.has(
        String((runtime as { reason?: unknown } | null)?.reason)
      );
    const handOff =
      notReady ||
      (failure !== null &&
        !/operator_abort_withdrawn_for_original_recovery|tournament_abort_operation_already_owned/.test(
          String((failure as { message?: unknown } | null)?.message ?? failure)
        ));
    if (
      handOff &&
      (data.state === 'stop_requested' || data.state === 'quiesced') &&
      !manager.isF06RecoveryOwner?.() &&
      manager.tournamentAbortActuationAllowed() &&
      this.tournamentEngines.get(tournamentId) === manager
    ) {
      (this.operatorClosureHolds ??= new Map()).set(tournamentId, operationId);
      await this.recordDurableOperatorClosureHold(
        operationId,
        tournamentId,
        notReady
          ? String((runtime as { reason?: unknown }).reason)
          : String((failure as { message?: unknown } | null)?.message ?? failure),
        data.current_generation
      );
      const retired = await this.stopTournamentManagerIfOwned(
        tournamentId,
        manager,
        'GameServer.operator_closure_handoff_stop_failed'
      );
      if (retired)
        return {
          state: 'pending',
          operation_id: operationId,
          tournament_id: tournamentId,
          reason: 'original_manager_retired_for_closure_hold',
        };
    }
    if (failure !== null) throw failure;
    return runtime;
  }

  /**
   * THE HOLD IS RECORDED WHERE A RESTART CAN FIND IT (2026-11-05). The three
   * methods below are the durable twin of operatorClosureHolds. None of them
   * throws: the in-memory hold is the behaviour, the record is what lets the
   * next process repeat it without first resuming a playing copy. A refused
   * or failed write is logged once and the in-memory path carries on.
   */
  private async recordDurableOperatorClosureHold(
    operationId: string,
    tournamentId: string,
    reason: string,
    retiredGeneration: unknown
  ): Promise<void> {
    try {
      const { data, error } = await supabase.rpc('fn_ca_record_tournament_closure_hold', {
        p_operation_id: operationId,
        p_tournament_id: tournamentId,
        p_reason: reason,
        p_generation: typeof retiredGeneration === 'string' ? retiredGeneration : null,
      });
      if (error || data?.ok !== true)
        console.warn(
          `[GameServer] tournament ${tournamentId.slice(0, 8)}: closure hold for operation ` +
            `${operationId.slice(0, 8)} is armed in memory only - durable record refused ` +
            `(${error ? error.message : String(data?.reason ?? 'unknown')})`
        );
    } catch (error) {
      reportError(error, 'GameServer.operator_closure_hold_record_failed', {
        tournamentId,
        operationId,
      });
    }
  }

  private async clearDurableOperatorClosureHold(
    operationId: string,
    tournamentId: string
  ): Promise<void> {
    try {
      const { error } = await supabase.rpc('fn_ca_clear_tournament_closure_hold', {
        p_operation_id: operationId,
        p_tournament_id: tournamentId,
      });
      if (error)
        console.warn(
          `[GameServer] tournament ${tournamentId.slice(0, 8)}: durable closure hold for ` +
            `operation ${operationId.slice(0, 8)} not cleared (${error.message}); the reader ` +
            `ignores it once the target leaves stop_requested/quiesced`
        );
    } catch (error) {
      reportError(error, 'GameServer.operator_closure_hold_clear_failed', {
        tournamentId,
        operationId,
      });
    }
  }

  /** The open hold's operation id for this event, or null. Never throws. */
  private async readDurableOperatorClosureHold(tournamentId: string): Promise<string | null> {
    try {
      const { data, error } = await supabase.rpc('fn_ca_read_tournament_closure_hold', {
        p_tournament_id: tournamentId,
      });
      if (error || data?.ok !== true || data.tournament_id !== tournamentId) return null;
      const hold = data.closure_hold as { operation_id?: unknown } | null | undefined;
      const operationId = hold?.operation_id;
      if (typeof operationId !== 'string' || !operationId) return null;
      // Only a hold that names the target's own live operation is honoured.
      if (data.operation_id !== operationId) return null;
      if (data.state !== 'stop_requested' && data.state !== 'quiesced') return null;
      return operationId;
    } catch (error) {
      reportError(error, 'GameServer.operator_closure_hold_read_failed', { tournamentId });
      return null;
    }
  }

  /** See maintenance/bulkClosureGuard.ts. Throws BulkClosureRefusedError. */
  private async assertBulkClosureAdmitted(tournamentId: string): Promise<void> {
    const state = {
      maintenanceActive: isMaintenanceFrozen() || this.maintenanceBreak.isActive(),
      resuming: this.maintenanceBreak.isResuming(),
      entrants: null as number | null,
    };
    // The clock and maintenance rules need no read; refuse before one.
    const early = bulkClosureRefusal(new Date(), { ...state, entrants: 0 });
    if (early) throw new BulkClosureRefusedError(early);
    const { count, error } = await supabase
      .from('tournament_players')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId);
    state.entrants = error || typeof count !== 'number' ? null : count;
    const refusal = bulkClosureRefusal(new Date(), {
      ...state,
      maintenanceActive: isMaintenanceFrozen() || this.maintenanceBreak.isActive(),
      resuming: this.maintenanceBreak.isResuming(),
    });
    if (refusal) throw new BulkClosureRefusedError(refusal);
  }

  private async repairOrphanedTournamentSeats(): Promise<void> {
    if (isMaintenanceFrozen()) return;
    if (this.tournamentEngines.size === 0) return;

    for (const [tournamentId, tm] of this.tournamentEngines) {
      if (isMaintenanceFrozen()) return;
      if (!tm.isRunning()) continue;
      try {
        const moved = await tm.absorbOrphanedSeats();
        if (moved > 0) {
          console.warn(
            `[GameServer] Orphaned-seat repair: ${moved} stranded player(s) moved back onto open felt in tournament ${tournamentId.slice(0, 8)}`
          );
        }
      } catch (err) {
        reportError(err, 'GameServer.orphan_seat_repair_failed');
      }
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  REOPEN A TABLE THAT WAS CLOSED UNDER A LIVE TOURNAMENT
   * ═══════════════════════════════════════════════════════════════════════
   *
   * The rules, and the two outages that wrote them, are in
   * `services/liveTournamentTableRecovery.ts`. The planner there is pure; this
   * method is the three reads and the two writes around it.
   *
   * Every read fails CLOSED: an unreadable board is UNKNOWN, never "reopen
   * everything". The writes are per plan rather than batched so one bad row
   * cannot stop the rest, and the status filter on the UPDATE makes the
   * reopen a no-op if something opened the table in the meantime.
   */
  private async reopenTablesClosedUnderLiveTournaments(): Promise<void> {
    const generation = this.lifecycleGeneration;
    const current = () => this.directAdmissionIsCurrent(generation) && !isMaintenanceFrozen();
    if (!current()) return;
    const tournamentRead = await fetchAllRows<LiveTournamentRow & Record<string, unknown>>(
      (cursor, want) => {
        let query = supabase
          .from('tournaments')
          .select('id, status, start_time, max_players')
          .in('status', ['REGISTERING', 'RUNNING'])
          .order('id', { ascending: true })
          .limit(want);
        if (cursor) query = query.gt('id', cursor);
        return query;
      },
      { label: 'GameServer.reopenTournamentBoard', pageAttempts: 1, shouldContinue: current }
    );
    if (!current() || !tournamentRead.complete) return;
    const tournaments = tournamentRead.rows;
    if (tournaments.length === 0) return;

    // A bounded event list can still own more than one response of tables.
    // The planner must see every open sibling before it may reopen a closed one.
    const tables: TournamentTableRow[] = [];
    for (const chunk of reopenSweepIdChunks(tournaments.map((t) => String(t.id)))) {
      const tableRead = await fetchAllRows<TournamentTableRow & Record<string, unknown>>(
        (cursor, want) => {
          let query = supabase
            .from('tables')
            .select('id, tournament_id, status, is_deleted, created_at')
            .in('tournament_id', chunk)
            .order('id', { ascending: true })
            .limit(want);
          if (cursor) query = query.gt('id', cursor);
          return query;
        },
        { label: 'GameServer.reopenTableBoard', pageAttempts: 1, shouldContinue: current }
      );
      if (!current() || !tableRead.complete) return;
      tables.push(...tableRead.rows);
    }

    /* Seat counts for the CLOSED candidates only. A seat row survives its
       table being closed - that is exactly what stranded 411 of them on
       2026-08-30 - so this is the count the reopened table gets back. */
    const closedIds = tables
      .filter((t) => t.is_deleted !== true && String(t.status ?? '').toLowerCase() === 'closed')
      .map((t) => String(t.id));
    const openSeatsByTable = new Map<string, number>();
    for (const chunk of reopenSweepIdChunks(closedIds)) {
      const { data: seatRows, error: seatErr } = await supabase
        .from('table_seats')
        .select('table_id')
        .in('table_id', chunk)
        .is('left_at', null);
      if (!current()) return;
      if (seatErr || !Array.isArray(seatRows)) {
        reportError(
          new Error(
            `[GameServer] reopen sweep seat read failed: ${seatErr?.message ?? 'missing seat array'}`
          ),
          'GameServer.reopen_sweep_seat_read_failed'
        );
        return;
      }
      for (const row of seatRows ?? []) {
        const id = String((row as { table_id?: string }).table_id ?? '');
        if (!id) continue;
        openSeatsByTable.set(id, (openSeatsByTable.get(id) ?? 0) + 1);
      }
    }

    const plans = planTableReopens(tournaments, tables, openSeatsByTable);
    if (plans.length === 0) return;

    let reopened = 0;
    for (const plan of plans) {
      if (!current()) return;
      if (!this.tournamentRetirementCustody.admissionAllowed(plan.tableId)) continue;
      const { error: reopenErr } = await this.tournamentRetirementCustody.withAdmission(
        plan.tableId,
        current,
        async (assertCurrent) => {
          const result = await supabase
            .from('tables')
            .update({ status: plan.toStatus, current_players: plan.currentPlayers })
            .eq('id', plan.tableId)
            .eq('status', 'closed');
          assertCurrent();
          return result;
        }
      );
      if (reopenErr) {
        reportError(
          new Error(
            `[GameServer] reopen of ${plan.tableId.slice(0, 8)} failed: ${reopenErr.message}`
          ),
          'GameServer.reopen_sweep_update_failed'
        );
        continue;
      }
      reopened++;

      if (!current()) return;
      if (plan.refreshHumanWindow) {
        /* The window closed hours ago. Hand the board a fresh one rather than
           straight to the past-start filler, so a repaired game is a game that
           was open, not one that was filled the instant it came back. Same
           rule as fn_repair_seat_first_games. */
        const { error: windowErr } = await supabase
          .from('tournaments')
          .update({
            start_time: new Date(Date.now() + freshHumanWindowMs(plan.seats)).toISOString(),
          })
          .eq('id', plan.tournamentId)
          .eq('status', 'REGISTERING');
        if (windowErr) {
          reportError(
            new Error(
              `[GameServer] human window refresh for ${plan.tournamentId.slice(0, 8)} failed: ${windowErr.message}`
            ),
            'GameServer.reopen_sweep_window_refresh_failed'
          );
        }
      }
    }

    if (reopened > 0) {
      console.log(
        `[GameServer] Reopened ${reopened} table(s) that were closed under a live tournament`
      );
    }
  }

  /** What a decided-event sweep may truthfully do with this tournament's owner. */
  private decidedOwnerActionFor(tournamentId: string): DecidedOwnerAction {
    const manager = this.tournamentEngines.get(tournamentId);
    const quarantine = this.tournamentManagerQuarantine;
    const record =
      manager && quarantine && quarantine.heldBy(tournamentId) === manager
        ? (quarantine.snapshot(Date.now()).find((row) => row.tournamentId === tournamentId) ?? {
            reason: 'quarantined',
            custodyRefusal: null,
          })
        : null;
    return decidedOwnerAction({ managerRegistered: Boolean(manager), quarantine: record });
  }

  /**
   * A decided event its quarantined manager holds is said ONCE per distinct
   * reason, never "recovering the winner" on every pass (CLAUDE.md 10.86).
   */
  private noteDecidedEventHeld(
    tournamentId: string,
    name: string,
    playingCount: number,
    action: Extract<DecidedOwnerAction, { kind: 'held' }>
  ): void {
    const reported = (this.decidedEventsHeldReported ??= new Map());
    if (reported.get(tournamentId) === action.key) return;
    reported.set(tournamentId, action.key);
    const message =
      `[GameServer] RUNNING tournament ${name} (${tournamentId.slice(0, 8)}) is decided ` +
      `(${playingCount} playing) but cannot finish: ${action.because}. ` +
      `No finish runs until that manager retires.`;
    console.warn(message);
    reportError(new Error(message), 'GameServer.decided_event_held_by_quarantined_manager', {
      tournamentId,
    });
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  A DARK EVENT GETS ITS MANAGER REBUILT (2026-10-08)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Three unrelated causes left RUNNING events with two or more live players
   * dealing nothing for hours in the seven days to 2026-10-08: a lost lease
   * whose re-admission was refused (16 events, 14.4 h), live players marked
   * eliminated without a sequence by a foreign session (55 events, 8-23 h),
   * and a settlement refused by its own receipt (satellite 32190e8c, 17 h).
   * The never-dealt sweep above only knows an event that never dealt at
   * all, the decided sweep only one down to a single player, and the zombie
   * reaper rebuilds TABLE engines, never the manager whose state is wedged.
   *
   * The database already defines "dark" (fn_ca_tournament_dark_candidates:
   * RUNNING, not on its own break, 2+ players playing, no table write and no
   * bust for N LIVE minutes, maintenance breaks excluded). For each dark
   * event this process owns, the exact manager is retired the way the
   * never-dealt sweep retires one, and the RUNNING resume lane re-admits it
   * from durable state on its next pass: a brand-new manager, brand-new
   * table engines, every in-memory claim gone. Bounded to one rebuild per
   * tournament per DARK_TOURNAMENT_REBUILD_EVERY_MS. A manager still dark
   * after its rebuild is something a rebuild cannot cure (a refused
   * settlement, a custody refusal): that is paged as a CRITICAL financial
   * alert, once per tournament per rebuild window, on top of the database's
   * own page at twenty minutes.
   *
   * Never touches: a manager this process does not hold (the resume lane
   * owns it), a quarantined manager (its own retry schedule owns it), a
   * manager admitted inside the dark window (it has not had its chance), an
   * event on a break shorter than thirty minutes (the candidate read excludes
   * it), or an event a NAMED deliberate authority is holding inside its own
   * bound (darkEventHeldOnPurpose: the maintenance break, an operator floor
   * hold, the add-on break, an open final-table deal review).
   *
   * ── THE DARK CLOCK IS DEALING, NOT A PAUSE TIMER (2026-10-12) ──────────
   *
   * Until this date the last exemption read "every open table is parked on
   * purpose for less than MAX_HEALTHY_PAUSE_MS". Satellite 61961519 sat dark
   * from 23:52 to 05:00 UTC on 2026-10-11 under it, while the database paged
   * it dark at 00:18:
   *
   *   - its source table's dealer had been stopped by a break whose close
   *     timed out, and a stopped engine was not counted at all;
   *   - its one live table was parked by the satellite qualifier boundary
   *     (a terminal closeout fence). Past ten minutes the zombie reaper
   *     condemned it, the manager rebuilt the table engine, the boundary
   *     re-parked the replacement, and msPaused() started again from zero:
   *     25 zombie rebuilds in 4.7 hours, each one resetting the very timer
   *     this sweep was trusting;
   *   - so "every open table parked for under ten minutes" was true almost
   *     every minute, and the manager was never rebuilt. Only the 04:56
   *     engine release rebuilt it, and the event finished at 05:02.
   *
   * A park is what every wedge looks like from outside, and its timer is
   * reset by the recovery that is supposed to end it. The clock here is the
   * database's: no hand, no bust and no table write for the dark window in
   * LIVE minutes (maintenance breaks already excluded). Once that clock says
   * dark, only an authority that is deliberately holding the event, asked by
   * name and inside its own bound, stands this sweep down.
   */
  private async rebuildManagersOfDarkTournaments(): Promise<void> {
    if (!this.running || isMaintenanceFrozen()) return;
    const now = Date.now();
    const { data, error } = await supabase.rpc('fn_ca_tournament_dark_candidates', {
      p_minutes: GameServer.DARK_TOURNAMENT_LIVE_MINUTES,
    });
    if (error) {
      reportError(
        new Error(`[GameServer] dark tournament read failed: ${error.message}`),
        'GameServer.dark_tournament_read_failed'
      );
      return;
    }
    const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    const darkNow = new Set<string>();
    for (const row of rows) {
      const tournamentId = String(row.tournament_id ?? '');
      if (!tournamentId) continue;
      darkNow.add(tournamentId);
      if (!this.darkTournamentFirstSeenAtMs.has(tournamentId))
        this.darkTournamentFirstSeenAtMs.set(tournamentId, now);
      const manager = this.tournamentEngines.get(tournamentId);
      if (!manager) continue; // the RUNNING resume lane owns an unowned event
      if (this.tournamentManagerQuarantine?.heldBy(tournamentId) === manager) continue;
      const admittedAt = this.tournamentManagerAdmittedAtMs?.get(manager);
      const darkWindowMs = GameServer.DARK_TOURNAMENT_LIVE_MINUTES * 60 * 1000;
      const seenDarkSince = this.darkTournamentFirstSeenAtMs.get(tournamentId) ?? now;
      if (
        admittedAt !== undefined &&
        now - admittedAt < darkWindowMs &&
        now - seenDarkSince < darkWindowMs
      ) {
        continue;
      }
      /* NO BREAK SKIP HERE, ON PURPOSE (2026-10-08). The candidate read
         already excludes every healthy break: a RUNNING event is a candidate
         while on_break only once that break has run thirty minutes
         (20261008145619), against five plus a last-hand grace for a real one.
         Trusting the manager's own in-memory flag would protect exactly the
         break that never ended, which a rebuild cures: a resumed manager
         clears an expired break and deals. */
      if (this.darkEventHeldOnPurpose(manager, now)) continue;

      const rebuiltAt = this.darkTournamentRebuiltAtMs.get(tournamentId);
      const name = String(row.name ?? tournamentId.slice(0, 8));
      const liveMinutes = Number(row.live_minutes ?? 0);
      if (
        rebuiltAt !== undefined &&
        now - rebuiltAt < GameServer.DARK_TOURNAMENT_REBUILD_EVERY_MS
      ) {
        continue;
      }
      if (rebuiltAt !== undefined) {
        const pagedAt = this.darkAfterRebuildPagedAtMs.get(tournamentId) ?? 0;
        if (now - pagedAt >= GameServer.DARK_TOURNAMENT_REBUILD_EVERY_MS) {
          this.darkAfterRebuildPagedAtMs.set(tournamentId, now);
          try {
            await raiseFinancialAlert(
              'critical',
              'GameServer.tournament_dark_after_rebuild',
              `Tournament ${name} (${tournamentId}) is still dealing nothing ${Math.round(
                liveMinutes
              )} live minutes after its manager was rebuilt at ${new Date(
                rebuiltAt
              ).toISOString()}; a rebuild cannot cure it, read its engine log`,
              {
                tournament_id: tournamentId,
                alive: row.alive ?? null,
                live_minutes: liveMinutes,
                last_activity: row.last_activity ?? null,
                rebuilt_at: new Date(rebuiltAt).toISOString(),
              },
              `tournament-dark-after-rebuild:${tournamentId}`,
              tournamentId
            );
          } catch (alertError) {
            reportError(alertError, 'GameServer.tournament_dark_after_rebuild_alert_failed', {
              tournamentId,
            });
          }
        }
      }
      if (
        !this.mayRebuildTournamentForStall(
          tournamentId,
          this.tournamentStallSignature(manager),
          'GameServer.dark_tournament_manager_rebuild',
          now,
          manager.lastHandCompletedAtMs?.() ?? 0
        )
      )
        continue;
      this.darkTournamentRebuiltAtMs.set(tournamentId, now);
      const message =
        `[GameServer] RUNNING ${name} (${tournamentId.slice(0, 8)}) has ${String(
          row.alive ?? '?'
        )} live players and has dealt nothing for ${Math.round(liveMinutes)} live minute(s) - ` +
        `retiring its manager so RUNNING resume rebuilds it`;
      console.warn(message);
      reportError(new Error(message), 'GameServer.dark_tournament_manager_rebuilt', {
        tournamentId,
      });
      this.retireTournamentManagerInDiscovery(
        tournamentId,
        manager,
        'GameServer.dark_tournament_manager_rebuild'
      );
    }
    // An event that is still dark keeps its rebuild record, so the
    // "dark after rebuild" page keeps firing for as long as it stays dark.
    for (const [tournamentId, rebuiltAt] of this.darkTournamentRebuiltAtMs) {
      if (!darkNow.has(tournamentId) && now - rebuiltAt > 6 * 60 * 60 * 1000) {
        this.darkTournamentRebuiltAtMs.delete(tournamentId);
        this.darkAfterRebuildPagedAtMs.delete(tournamentId);
      }
    }
    for (const tournamentId of [...this.darkTournamentFirstSeenAtMs.keys()]) {
      if (!darkNow.has(tournamentId)) this.darkTournamentFirstSeenAtMs.delete(tournamentId);
    }
  }

  /**
   * The named authority deliberately holding a dark event, or null
   * (2026-10-12). See rebuildManagersOfDarkTournaments for why this asks
   * authorities by name and never "is a table parked": a park and its timer
   * are what a wedge looks like, and a zombie rebuild resets that timer.
   *
   *   - the manager's own: the add-on break and an open final-table deal
   *     review, each inside its own bound (TournamentManagerBase.
   *     deliberateDealingHold);
   *   - the maintenance break, while it is still holding the table (the
   *     freeze itself returns before this is asked);
   *   - an operator floor hold that was read, not one that could not be.
   *
   * A table with no running dealer holds nothing: it is counted as nothing,
   * never as a reason to wait.
   */
  private darkEventHeldOnPurpose(manager: TournamentManager, nowMs: number): string | null {
    const managerHold = manager.deliberateDealingHold(nowMs);
    if (managerHold) return managerHold;
    for (const tableId of manager.getTableIds()) {
      const engine = this.tableEngines.get(tableId);
      if (!engine || !engine.isRunning()) continue;
      if (engine.isMaintenancePaused() && this.maintenanceBreak.isHoldingTable(tableId)) {
        return 'maintenance_break';
      }
      if (engine.isHeldByOperatorFloor()) return 'operator_floor_hold';
    }
    return null;
  }

  /**
   * EXHAUSTED ORPHAN PRIORITY IS PAGED (Phase 6, 2026-10-31). Ordinary
   * budgeted admission remains eligible. One CRITICAL alert per RUNNING tournament
   * with no lease row whose claim failed ORPHAN_CLAIM_MAX_ATTEMPTS times in a
   * row; the set is pruned to the current exhausted ids, so a streak that ends
   * (a manager, or the id leaves the board) and comes back alerts again.
   */
  private alertExhaustedOrphanClaims(exhausted: ReadonlyArray<{ id: string | number }>): void {
    const live = new Set(exhausted.map((row) => String(row.id)));
    for (const tournamentId of [...this.orphanClaimExhaustedAlerted]) {
      if (!live.has(tournamentId)) this.orphanClaimExhaustedAlerted.delete(tournamentId);
    }
    for (const tournamentId of live) {
      if (this.orphanClaimExhaustedAlerted.has(tournamentId)) continue;
      this.orphanClaimExhaustedAlerted.add(tournamentId);
      const failures = this.tournamentResumeCooldowns.failures(tournamentId);
      void raiseFinancialAlert(
        'critical',
        'GameServer.tournament_orphan_claim_exhausted',
        `Tournament ${tournamentId} is RUNNING with no engine_tournament_leases row and the leader's ` +
          `orphan claim failed ${failures} time(s) (cap ${ORPHAN_CLAIM_MAX_ATTEMPTS}); priority claims ` +
          'have stopped, but ordinary budgeted admission remains eligible after its cooldown. ' +
          'Read the engine log for its admission refusal',
        { tournament_id: tournamentId, failures, max_attempts: ORPHAN_CLAIM_MAX_ATTEMPTS },
        `tournament-orphan-claim-exhausted:${tournamentId}`,
        tournamentId
      ).catch((alertError) =>
        reportError(alertError, 'GameServer.tournament_orphan_claim_alert_failed', { tournamentId })
      );
    }
  }

  /**
   * A RESUME THAT KEEPS FAILING IS PAGED (2026-10-08). See
   * RunningResumeCooldowns.longStreaks for the 14.4-hour outage this exists
   * for. One CRITICAL financial alert per tournament whose resume has been
   * failing for FAILING_RESUME_PAGE_AFTER_MS, refreshed every
   * FAILING_RESUME_PAGE_EVERY_MS while it goes on. The retry itself is
   * unchanged.
   */
  private async pageLongFailingResumes(): Promise<void> {
    if (!this.running) return;
    const now = Date.now();
    const streaks = this.tournamentResumeCooldowns.longStreaks(
      now,
      GameServer.FAILING_RESUME_PAGE_AFTER_MS
    );
    const live = new Set(streaks.map((streak) => streak.tournamentId));
    for (const tournamentId of [...this.failingResumePagedAtMs.keys()]) {
      if (!live.has(tournamentId)) this.failingResumePagedAtMs.delete(tournamentId);
    }
    for (const streak of streaks) {
      if (this.tournamentEngines.has(streak.tournamentId)) continue;
      const pagedAt = this.failingResumePagedAtMs.get(streak.tournamentId) ?? 0;
      if (now - pagedAt < GameServer.FAILING_RESUME_PAGE_EVERY_MS) continue;
      this.failingResumePagedAtMs.set(streak.tournamentId, now);
      const minutes = Math.round((now - streak.firstFailedAtMs) / 60_000);
      try {
        await raiseFinancialAlert(
          'critical',
          'GameServer.tournament_resume_failing_repeatedly',
          `Tournament ${streak.tournamentId} is RUNNING and this engine has failed to resume it ${streak.failures} time(s) over ${minutes} min; its players are seated with no dealer. Read the engine log for its admission refusal`,
          {
            tournament_id: streak.tournamentId,
            failures: streak.failures,
            first_failed_at: new Date(streak.firstFailedAtMs).toISOString(),
            failing_for_minutes: minutes,
          },
          `tournament-resume-failing:${streak.tournamentId}`,
          streak.tournamentId
        );
      } catch (alertError) {
        reportError(alertError, 'GameServer.tournament_resume_failing_alert_failed', {
          tournamentId: streak.tournamentId,
        });
      }
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  FINISH THE SEAT-FIRST GAMES THAT ARE ALREADY OVER (round 18)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * See the call site for the production evidence. The test is deliberately
   * three conditions that must ALL hold, each one wide of a healthy game:
   *
   *   1. RUNNING and started more than STUCK_MIN_AGE_MS ago — a start, with
   *      its 16.6s reveal hold, is nowhere near this;
   *   2. no hand dealt for STUCK_NO_HAND_MS — a live table deals constantly,
   *      and every stuck game in production had been silent for 17+ minutes;
   *   3. at most ONE seat still holds chips — which is the definition of the
   *      game being decided.
   *
   * Any one of them alone would be a guess. Together they described exactly
   * the nine broken games on the live board and none of the healthy ones.
   */
  private async finishSeatFirstGamesThatAreOver(): Promise<void> {
    /**
     * THE FREEZE (Dan 2026-09-01), and this one is not a courtesy skip.
     * This sweep decides a spin is OVER partly from "no hand recorded in the
     * last three minutes" - and during a five-minute freeze that is true of
     * every healthy spin on the platform. Unguarded, the first sweep after
     * :58 would force-finish LIVE games whose only crime was obeying the
     * break, paying them out mid-tournament. Frozen time is not silence.
     */
    if (isMaintenanceFrozen()) return;
    /** Old enough that a start, and its reveal hold, cannot be in progress. */
    const STUCK_MIN_AGE_MS = 5 * 60 * 1000;
    /** Silent long enough that the table has genuinely stopped dealing. */
    const STUCK_NO_HAND_MS = 3 * 60 * 1000;
    const now = Date.now();

    const { data: running, error: runningErr } = await supabase
      .from('tournaments')
      .select('format_contract, id, name, variant, max_players, started_at')
      .eq('status', 'RUNNING')
      .in('variant', ['spin', 'sng'])
      .lt('started_at', new Date(now - STUCK_MIN_AGE_MS).toISOString());
    if (runningErr) {
      reportError(
        new Error(`[GameServer] seat-first finish sweep board read failed: ${runningErr.message}`),
        'GameServer.seat_first_finish_board_read_failed'
      );
      return;
    }

    const candidates = (running || []).filter((t) => isPersistedSeatFirst(t));
    if (candidates.length === 0) return;

    for (const t of candidates) {
      const id = String(t.id);
      // Its own refused finish is already due again at the refusal's delay;
      // three reads and a zero-delay wake here would only pull it forward.
      if (this.tournamentEngines.get(id)?.awaitsItsOwnFinishRetry?.()) continue;
      try {
        const { data: tables, error: tablesErr } = await supabase
          .from('tables')
          .select('id')
          .eq('tournament_id', id);
        if (tablesErr) throw tablesErr;
        const tableIds = (tables || []).map((r) => String(r.id));
        if (tableIds.length === 0) continue;

        /* Is anything still being dealt? One row is enough to answer it. */
        const { data: recentHand, error: handErr } = await supabase
          .from('hand_history')
          .select('id')
          .in('table_id', tableIds)
          .gte('created_at', new Date(now - STUCK_NO_HAND_MS).toISOString())
          .limit(1);
        if (handErr) throw handErr;
        if (recentHand && recentHand.length > 0) continue; // still playing

        /* How many seats still hold chips? Two or more and the game is not
           decided, however quiet it is — leave it alone. */
        const { data: seats, error: seatsErr } = await supabase
          .from('table_seats')
          .select('user_id, stack')
          .in('table_id', tableIds)
          .is('left_at', null)
          .gt('stack', 0);
        if (seatsErr) throw seatsErr;
        const liveStacks = new Set((seats || []).map((s) => String(s.user_id))).size;
        if (liveStacks > 1) continue;

        // A zero stack is an elimination event, not permission for an external
        // watchdog to choose a winner. Wake (or adopt) the one manager whose
        // bounded elimination transaction owns standings and the immutable
        // RUNNING -> COMPLETING claim.
        const claimedManager = this.tournamentEngines.get(id);
        const seatFirstAction = this.decidedOwnerActionFor(id);
        if (seatFirstAction.kind === 'held') {
          this.noteDecidedEventHeld(id, String(t.name), liveStacks, seatFirstAction);
        } else if (claimedManager) {
          claimedManager.requestDecidedEliminationSweep('seat_first_terminal_stack');
        } else {
          await this.ensureTournamentManagerAdmission(
            id,
            'resume',
            `Resuming seat-first terminal state: ${t.name}`,
            this.lifecycleGeneration
          );
        }
      } catch (err) {
        /* ENDED WHILE WE LOOKED (2026-10-02). The custody read answers
           F06_DRAINED_CUSTODY_EVENT_CHANGED only when the event is no longer
           RUNNING: its own manager finished it between this pass's board read
           and here (22 of them in the first pass after the 12:02Z thaw). That
           is the outcome this sweep exists for, not a failure. */
        if (
          err instanceof F06DrainedCustodyUnprovenError &&
          err.outcome === 'refused' &&
          err.code === 'F06_DRAINED_CUSTODY_EVENT_CHANGED'
        ) {
          continue;
        }
        reportError(err, 'GameServer.seat_first_finish_sweep_failed', { tournamentId: id });
      }
    }
  }

  /** Per-game throttle for fillPartialSeatFirstGame - one attempt per 12s. */
  private lastHumanFillAt = new Map<string, number>();
  /**
   * Consecutive top-ups that came back short, per game. Drives the backoff in
   * fillPartialSeatFirstGame; cleared the moment a top-up fills the board.
   */
  private seatFirstFillMisses = new Map<string, number>();
  /** Per-game throttle for the human-waiting alarm - one report per 60s. */
  private lastHumanWaitReportAt = new Map<string, number>();
  /** Horse-only boards already reported stuck (once each; cleared when filled). */
  private seatFirstStuckReported = new Set<string>();
  /** In-flight horse-only Spin 1/3 -> 2/3 promotions so concurrent ticks respect SPIN_MAX_TWO_OF_THREE. */
  private spinTwoOfThreePromotionsInFlight = new Set<string>();

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  FILL A HUMAN'S GAME NOW (2026-08-29, round 13)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Called from the seat-first fast lane for any REGISTERING spin/heads-up
   * with SOME seats paid but not all. If one of those seats belongs to a
   * HUMAN, the game is committed (Dan 2026-08-26: "The moment one does,
   * topUpWithHorses fills the remaining seats") and the remaining seats are
   * filled the moment its partner hold ends (2026-10-04: the open seats are
   * kept for people until the board's window closes, and for at least 90 s
   * after the first human sat, so two players can meet at one table - see
   * seatFirstHumanPartnerHoldUntilMs). If every occupant is a horse, this does nothing -
   * that partial game is the horse-opened board deliberately holding its
   * last seat for a human, and taking it here would erase that design.
   *
   * Every read is error-bound, and a fill that comes back short of the
   * shortfall raises `seat_first_human_waiting` (throttled) - a human
   * sitting in an unfillable game is precisely the situation that must
   * never be silent again.
   */
  private async fillPartialSeatFirstGame(
    tournamentId: string,
    seats: number,
    paid: number,
    windowClosed: boolean,
    startMs: number = NaN,
    createdAtMs: number = NaN,
    spinTwoOfThreeTracker: { count: number } = { count: 0 }
  ): Promise<void> {
    /* BACK OFF A BOARD THAT WILL NOT FILL (2026-09-02).

       Measured on the live engine: 96 Deep Stack Society seat-first boards
       (heads-up and 3-max) with their human window closed 2.5 to 25 HOURS
       ago, each retried here every 12 s and each coming back "top-up added 0
       of 1 needed" - 400 refusals per five minutes. Every attempt is two
       RPCs, fn_sync_seat_first_player_count (160 ms) and
       fn_seat_horse_in_seat_first_game (849 ms): 278,970 and 21,781 calls
       since the 09-01 stats reset, ~7 calls a second, roughly a whole core of
       a two-core database spent re-asking a question whose answer had not
       changed since yesterday. That is the same database every hand, every
       buy-in and every socket handshake was queueing behind.

       So a board that keeps coming back short is asked less and less often:
       12 s, 24 s, 48 s ... up to ten minutes, and the counter resets the
       moment a top-up fills it. Only the WINDOW-CLOSED trigger backs off. A
       board with a HUMAN in a seat keeps the 12 s cadence - Dan 2026-08-29,
       a human is never left waiting - and if that board cannot fill either,
       seat_first_human_waiting still says so once a minute. */
    /* WHO IS SITTING IS KNOWN BEFORE THE CADENCE IS CHOSEN (2026-10-03).
       A human's board keeps the 12 s cadence and first claim on free horses
       whatever its window says; only a horse-only board backs off. The answer
       is cached per paid count (seatFirstHasHuman), so a board is asked "who
       is here" once per change in its seats, not once per attempt - which
       keeps the saving round 15 bought for the stuck-board case. */
    const occupancy = await this.seatFirstHasHuman(tournamentId, paid);
    if (occupancy === null) return;
    const hasHuman = occupancy.hasHuman;
    if (!hasHuman && !windowClosed) return;
    /* A HUMAN'S OPPONENT SEAT IS KEPT FOR PEOPLE FIRST (2026-10-04, Dan: "HEADS
       UP SIT N GO'S DID NOT WORK WHEN 2 HUMAN PLAYERS TRIED TO SIT DOWN AND
       PLAY TOGETHER"). See seatFirstHumanPartnerHoldUntilMs: a seated human's
       board keeps its open seats for people until its window closes, and for
       at least 90 s after the first human sat. topUpWithHorses refuses inside
       the hold too; asking it here would only count a "miss" and raise the
       CANNOT FILL alarm for a board that is waiting on purpose. In the hold's
       last HUMAN_SEAT_DEMAND_TTL_MS the seats are declared, so the horses
       this human will need are still free the moment the hold ends. */
    if (hasHuman) {
      /* A SEAT HELD FOR AN INVITED FRIEND (2026-11-22): any seat-first board,
         any seat count, for as long as the database says the hold is live
         (privateGameHolds.ts). Unreadable: wait for the next pass rather than
         seat a horse into a friend's seat - this board is retried in 12 s. */
      const privateUntil =
        await this.tournamentRecurring.privateGameHolds.holdUntilMs(tournamentId);
      if (privateUntil === null) return;
      const waitOverride =
        seats === 2
          ? await this.readHeadsUpWaitHoldOverride(tournamentId, occupancy.humanUserIds)
          : undefined;
      const holdUntil = Math.max(
        privateUntil,
        seatFirstHumanPartnerHoldUntilMs(
          startMs,
          occupancy.firstHumanAtMs,
          seatFirstHumanPartnerHoldJitterMs(tournamentId),
          createdAtMs,
          waitOverride
        )
      );
      const now = Date.now();
      if (holdUntil > now) {
        if (holdUntil - now <= HUMAN_SEAT_DEMAND_TTL_MS) {
          this.tournamentRecurring.noteHumanSeatDemand(tournamentId, seats - paid);
        }
        return;
      }
    }
    const misses = hasHuman ? 0 : (this.seatFirstFillMisses.get(tournamentId) ?? 0);
    const interval = Math.min(12_000 * 2 ** Math.min(misses, 6), 10 * 60_000);
    // Check and set with no await between, after the read: two passes that
    // both awaited the occupancy answer can never both ask for this board.
    const now = Date.now();
    /* ONE FILLER PER BOARD (2026-10-11). The discovery walk tops up the same
       window-closed board through launchDiscoveryTopUp, and the two lanes ran
       side by side: one bought the last seat, the other spent 1.5 s finding
       the table full, and the start the first one asked for was refused while
       the second was in flight (see ensureTournamentManagerAdmission). A
       board another lane is filling is left to it; that lane's start is kept
       for the moment it settles. This lane's own fill holds the same claim,
       so the walk leaves the board alone while it runs. */
    if (this.tournamentTopUpsInFlight.has(tournamentId)) return;
    if (now - (this.lastHumanFillAt.get(tournamentId) ?? 0) < interval) return;
    this.lastHumanFillAt.set(tournamentId, now);

    let settle!: () => void;
    const claim = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.tournamentTopUpsInFlight.set(tournamentId, claim);
    let claimedSpinTwoOfThree = false;
    let promotedSpinToTwoOfThree = false;
    try {
      /* CAP SIMULTANEOUS HORSE-ONLY 2/3 SPINS (Dan 2026-11-22). Keep a genuine
         mix of 1/3 and 2/3 among horse-seeded Spins instead of letting all 11
         sit at 2/3 together. A human sitting in a 1/3 Spin always overtakes
         this cap; a deferred horse-only 1/3 Spin updates start_time cleanly
         inside the SPIN_LADDER envelope so SpinUnfilledBacklog and
         SpinFleetProducingNothing never trip. */
      const effectiveTwoOfThree =
        spinTwoOfThreeTracker.count + this.spinTwoOfThreePromotionsInFlight.size;
      if (!hasHuman && seats >= 3 && paid === 1) {
        const deferMs = spinTwoOfThreeDeferMs({
          twoOfThreeCount: effectiveTwoOfThree,
          oldestSeatAtMs: occupancy.oldestSeatAtMs ?? NaN,
          nowMs: Date.now(),
          rand: (span) => secureRandomInt(span + 1),
        });
        if (deferMs !== null) {
          await this.deferSpinTwoOfThreeRung(tournamentId, deferMs, effectiveTwoOfThree);
          return;
        }
        this.spinTwoOfThreePromotionsInFlight.add(tournamentId);
        claimedSpinTwoOfThree = true;
      }
      /* ONE RUNG AT A TIME (Dan 2026-11-08). A horse-only board no longer
         fills to a full field the instant its window closes - it seats ONE
         more horse and then waits out the next rung of its ladder (a Spin:
         60-80 minutes for the second horse, another 30-60 for the third). A
         board with a person in it is unchanged: it fills completely, because
         somebody is waiting to play. See server/src/config/seatFirstLadder.ts. */
      const target = hasHuman ? seats : Math.min(seats, paid + 1);
      const reachedTarget = await this.topUpPartialSeatFirst(
        tournamentId,
        seats,
        paid,
        hasHuman ? 'a human is waiting' : 'ladder rung',
        hasHuman,
        target,
        occupancy.oldestSeatAtMs
      );
      if (claimedSpinTwoOfThree && reachedTarget && target === 2) {
        promotedSpinToTwoOfThree = true;
      }
    } finally {
      if (claimedSpinTwoOfThree) {
        if (promotedSpinToTwoOfThree) {
          spinTwoOfThreeTracker.count++;
        }
        this.spinTwoOfThreePromotionsInFlight.delete(tournamentId);
      }
      // Released before it settles, so a start waiting on it finds the door open.
      if (this.tournamentTopUpsInFlight.get(tournamentId) === claim) {
        this.tournamentTopUpsInFlight.delete(tournamentId);
      }
      settle();
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  THE NEXT RUNG (Dan 2026-11-08)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * A horse-only seat-first board that has just taken on one more horse goes
   * back to waiting. `start_time` carries that wait - it is the instant this
   * lane treats the board as fillable - so the next rung is written straight
   * into it: 30-60 minutes for a Spin's third seat, and nothing at all for a
   * board that is now full (its start is already in flight).
   *
   * Written with the service role through the same client every other engine
   * write uses. A failed write is reported and otherwise ignored: the board
   * keeps its old, already-passed window, so it is asked again on the next
   * backoff. Late is survivable; early is not.
   */
  /**
   * The next wait to write into this board's window.
   *
   * A SATELLITE FEEDER IS NOT A LADDER BOARD (2026-11-09). It is two seats, so
   * `nextRungMs` called it a regular Heads-Up and handed it 3 to 4 hours. A
   * feeder is excluded from the eleven and six that rung exists to pace, and a
   * feeder that waits hours lets its target start before it can award the seat
   * it sold - and once the ladder has seated a horse in it,
   * `fn_ca_expire_empty_fixed_sng_satellite` will not clean it up either,
   * because that authority only takes an EMPTY feeder. So a feeder gets the
   * short window bounded by its target's own clock, RE-READ here on every rung
   * so a rescheduled target moves the bound.
   *
   * `null` means do not rewrite the window: the board is full.
   *
   * A FEEDER THAT CAN NO LONGER DELIVER AND ALREADY HOLDS A PAID ENTRANT IS
   * NOT LEFT WAITING (2026-11-09). Refusing to extend its wait is right, but
   * returning `null` would leave its window in the past, so this lane would
   * re-ask it every twelve seconds for ever while somebody's entry sits in it.
   * `fn_ca_expire_empty_fixed_sng_satellite` cannot resolve that: it takes an
   * EMPTY feeder only, and the opening horse means a feeder is never empty
   * after creation. So it is dealt NOW (`0`) and the EXISTING satellite
   * lifecycle decides the rest - the game plays out and the settlement
   * authorities judge deliverability, which is what they are for. No new
   * cancellation, refund or repair path is introduced here (CLAUDE.md 10.12).
   * A feeder with nothing paid in it is left alone, which is the one case the
   * expiry authority does take.
   *
   * If the feeder check cannot be read, this falls back to the LADDER rung and
   * says so out loud. That is the deliberate direction: a mis-paced feeder is a
   * rare row (none created in the ten days to 2026-11-09), while a regular
   * board that loses its rung is asked again every twelve seconds and
   * re-inflates exactly the volume the ladder was built to cut.
   */
  private async seatFirstNextWaitMs(
    tournamentId: string,
    seats: number,
    paidNow: number
  ): Promise<number | null> {
    const rand = (span: number) => secureRandomInt(span + 1);
    const ladder = () => nextRungMs(seats, paidNow, rand);
    type SatelliteColumns = {
      satellite_target_id: string | null;
      satellite_target: string | null;
    };
    let row: SatelliteColumns | null = null;
    let readFailed = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, error } = await supabase
        .from('tournaments')
        .select('satellite_target_id, satellite_target')
        .eq('id', tournamentId)
        .maybeSingle();
      if (!error && data) {
        row = data as unknown as SatelliteColumns;
        readFailed = false;
        break;
      }
      readFailed = true;
    }
    if (readFailed || !row) {
      reportError(
        new Error('[GameServer] seat-first rung could not read the satellite target'),
        'GameServer.seat_first_rung_target_unreadable',
        { tournamentId }
      );
      return ladder();
    }
    const targetId = row.satellite_target_id ?? row.satellite_target;
    if (!targetId) return ladder();

    const { data: target, error: targetError } = await supabase
      .from('tournaments')
      .select('start_time')
      .eq('id', targetId)
      .maybeSingle();
    if (targetError || !target) {
      /* A target that cannot be read is not permission to wait hours. The
         feeder keeps the short window alone, which is survivable either way:
         too early only costs it a fast heads-up match. */
      return feederOpeningMs(rand);
    }
    const feederWait = feederWaitMs(
      Date.now(),
      Date.parse(String((target as { start_time: string | null }).start_time ?? '')),
      SATELLITE_HU_TARGET_LEAD_MS,
      rand
    );
    if (feederWait !== null) return feederWait;
    /* Undeliverable. Somebody's entry is already in it, so it is dealt now and
       the existing satellite settlement authorities resolve custody; an empty
       one is left for fn_ca_expire_empty_fixed_sng_satellite. */
    if (paidNow > 0) {
      console.log(
        `[GameServer] Feeder ${tournamentId.slice(0, 8)} can no longer reach its target; ` +
          `dealing now with ${paidNow}/${seats} so the satellite lifecycle settles it`
      );
      return 0;
    }
    return null;
  }

  private async deferSpinTwoOfThreeRung(
    tournamentId: string,
    deferMs: number,
    twoOfThreeCount: number
  ): Promise<void> {
    const { error } = await supabase
      .from('tournaments')
      .update({ start_time: new Date(Date.now() + deferMs).toISOString() })
      .eq('id', tournamentId)
      .eq('status', 'REGISTERING');
    if (error) {
      reportError(
        new Error(`[GameServer] seat-first 2/3 cap defer failed: ${error.message}`),
        'GameServer.seat_first_two_of_three_defer_failed',
        { tournamentId }
      );
      return;
    }
    console.log(
      `[GameServer] Seat-first 2/3 cap (${twoOfThreeCount}/${SPIN_MAX_TWO_OF_THREE}): ` +
        `keeping ${tournamentId.slice(0, 8)} at 1/3 for another ${Math.round(deferMs / 60000)} min`
    );
  }

  private async advanceSeatFirstRung(
    tournamentId: string,
    seats: number,
    paidNow: number,
    oldestSeatAtMs: number = NaN
  ): Promise<void> {
    const rawWaitMs = await this.seatFirstNextWaitMs(tournamentId, seats, paidNow);
    if (rawWaitMs === null) return;
    const waitMs =
      seats >= 3 ? clampSpinRungWaitMs(rawWaitMs, oldestSeatAtMs, Date.now()) : rawWaitMs;
    const { error } = await supabase
      .from('tournaments')
      .update({ start_time: new Date(Date.now() + waitMs).toISOString() })
      .eq('id', tournamentId)
      // Only a board still taking entries. A board that started, finished or
      // was cancelled between the top-up and this write keeps its own clock.
      .eq('status', 'REGISTERING');
    if (error) {
      reportError(
        new Error(`[GameServer] seat-first rung advance failed: ${error.message}`),
        'GameServer.seat_first_rung_advance_failed',
        { tournamentId }
      );
      return;
    }
    console.log(
      `[GameServer] Seat-first ladder: ${tournamentId.slice(0, 8)} now ${paidNow}/${seats}, ` +
        `next seat in ${Math.round(waitMs / 60000)} min`
    );
  }

  /** Last "is a human seated here" answer per seat-first game, keyed by its paid count. */
  private seatFirstOccupancy = new Map<string, SeatFirstOccupancy>();

  /**
   * Is a live seat on this seat-first game held by a human? Read once per
   * change in the game's paid-seat count: seats on a REGISTERING seat-first
   * game only change through a buy-in or an exit, both of which move the
   * count the fast lane already reads every second. null = could not tell
   * (reported); the caller then does nothing this pass rather than guess.
   * is_horse is used to IDENTIFY the occupant only (CLAUDE.md 10.5).
   */
  private seatFirstOccupancyReads = new Map<string, Promise<SeatFirstOccupancy | null>>();
  private headsUpWaitHoldCache = new Map<
    string,
    { at: number; override: SeatFirstPartnerHoldOverride | undefined }
  >();

  private async readHeadsUpWaitHoldOverride(
    tournamentId: string,
    humanUserIds?: ReadonlySet<string>
  ): Promise<SeatFirstPartnerHoldOverride | undefined> {
    const now = Date.now();
    const cached = this.headsUpWaitHoldCache.get(tournamentId);
    if (cached && now - cached.at < 2_000) {
      return cached.override;
    }
    const { data, error } = await supabase
      .from('heads_up_wait_holds')
      .select('tournament_id, creator_user_id, wait_mode, hold_expires_at')
      .eq('tournament_id', tournamentId)
      .maybeSingle();
    if (error) {
      return cached?.override;
    }
    const override = resolveHeadsUpWaitHoldOverride(
      data as HeadsUpWaitHoldRow | null,
      humanUserIds
    );
    if (this.headsUpWaitHoldCache.size > 500) this.headsUpWaitHoldCache.clear();
    this.headsUpWaitHoldCache.set(tournamentId, { at: now, override });
    return override;
  }

  private seatFirstHasHuman(
    tournamentId: string,
    paid: number
  ): Promise<SeatFirstOccupancy | null> {
    const cached = this.seatFirstOccupancy.get(tournamentId);
    if (cached && cached.paid === paid) return Promise.resolve(cached);
    // The fast lane asks every second; one read per board is in flight at a time.
    const inFlight = this.seatFirstOccupancyReads.get(tournamentId);
    if (inFlight) return inFlight;
    const read = this.readSeatFirstHasHuman(tournamentId, paid).finally(() =>
      this.seatFirstOccupancyReads.delete(tournamentId)
    );
    this.seatFirstOccupancyReads.set(tournamentId, read);
    return read;
  }

  private async readSeatFirstHasHuman(
    tournamentId: string,
    paid: number
  ): Promise<SeatFirstOccupancy | null> {
    const { data: primaryId, error: primErr } = await supabase.rpc('fn_tournament_primary_table', {
      p_tournament_id: tournamentId,
    });
    if (primErr || !primaryId) {
      if (primErr) {
        reportError(
          new Error(`[GameServer] human-fill primary-table read failed: ${primErr.message}`),
          'GameServer.human_fill_primary_table_read_failed'
        );
      }
      return null;
    }

    const { data: occupants, error: occErr } = await supabase
      .from('table_seats')
      .select('user_id, joined_at')
      .eq('table_id', String(primaryId))
      .is('left_at', null);
    if (occErr) {
      reportError(
        new Error(`[GameServer] human-fill occupant read failed: ${occErr.message}`),
        'GameServer.human_fill_occupant_read_failed'
      );
      return null;
    }
    const ids = (occupants || [])
      .map((o) => String((o as { user_id?: string }).user_id ?? ''))
      .filter((v) => v.length > 0);
    // Nobody on the primary table (seats split onto a duplicate): no human to
    // serve here, and a closed window still fills it, exactly as before.
    if (ids.length === 0) return { paid, hasHuman: false, firstHumanAtMs: NaN };

    const { data: profiles, error: profErr } = await supabase
      .from('profiles')
      .select('id, is_horse')
      .in('id', ids);
    if (profErr) {
      reportError(
        new Error(`[GameServer] human-fill profile read failed: ${profErr.message}`),
        'GameServer.human_fill_profile_read_failed'
      );
      return null;
    }
    const humans = new Set(
      (profiles || [])
        .filter((p) => !(p as { is_horse?: boolean }).is_horse)
        .map((p) => String((p as { id?: string }).id ?? ''))
    );
    let oldestSeatAtMs = NaN;
    for (const o of occupants || []) {
      const joinedMs = (o as { joined_at?: string | null }).joined_at
        ? Date.parse(String((o as { joined_at?: string | null }).joined_at))
        : NaN;
      if (
        Number.isFinite(joinedMs) &&
        (!Number.isFinite(oldestSeatAtMs) || joinedMs < oldestSeatAtMs)
      ) {
        oldestSeatAtMs = joinedMs;
      }
    }
    const answer: SeatFirstOccupancy = {
      paid,
      hasHuman: humans.size > 0,
      firstHumanAtMs: firstHumanSeatedAtMs(
        (occupants || []) as Array<{ user_id?: string | null; joined_at?: string | null }>,
        (id) => humans.has(id)
      ),
      oldestSeatAtMs,
      humanUserIds: humans,
    };
    this.seatFirstOccupancy.set(tournamentId, answer);
    return answer;
  }

  /**
   * The top-up itself, shared by both triggers (a human is seated, or the
   * human window has closed). A fill that comes back short raises
   * `seat_first_human_waiting`, throttled per game — a board that cannot be
   * filled is exactly the situation that must never be silent, whichever
   * trigger asked for it.
   */
  /**
   * A BOARD THE FILL JUST COMPLETED STARTS NOW (2026-10-09).
   *
   * Measured on production over 24 hours: all 17,636 Spins overran their own
   * reveal window (lag p50 838 ms, p90 2,020 ms, p99 6,018 ms), and every one
   * was a horse-filled board. The reveal is anchored to the last payment plus
   * SPIN_REVEAL.LEAD_IN_MS (one second then, two since 2026-10-09), and about 0.85 s of that is the start
   * work itself. The rest was detection: the last seat is bought by this
   * lane's fill job, and nothing told the start path, so the board waited for
   * the next discoverSeatFirstStarts pass (one second of sleep plus about
   * 0.37 s of reads, two passes when the read was stale; worst seen 3.1 s).
   *
   * So the fill that completes a board asks for its start itself, through the
   * same front door the fast lane uses. ensureTournamentManagerAdmission is
   * idempotent (one operation per id, an admitted manager is left alone) and
   * carries every start gate (a parked launch, a top-up still in flight), so a
   * pass that sees the same board a moment later does nothing.
   */
  private startFilledSeatFirstBoard(tournamentId: string, seats: number): void {
    const generation = this.lifecycleGeneration;
    if (!this.directAdmissionIsCurrent(generation)) return;
    // THE FREEZE IS TOTAL (Dan 2026-09-03), exactly as in the fast lane.
    if (isMaintenanceFrozen()) return;
    if (spinLaunchParks.isParked(tournamentId)) return;
    // A held manager, live or stale, is the fast lane's to judge.
    if (this.tournamentEngines.has(tournamentId)) return;
    this.launchDiscoveryJob(
      this.ensureTournamentManagerAdmission(
        tournamentId,
        'start',
        `Fast-starting seat-first game the fill just completed: ${tournamentId.slice(0, 8)} (${seats}/${seats} seats sold)`,
        generation
      ),
      'GameServer.seat_first_fast_start_failed',
      { tournamentId }
    );
  }

  private async topUpPartialSeatFirst(
    tournamentId: string,
    seats: number,
    paid: number,
    why: string,
    forHuman: boolean,
    /* How many seats this ask is for. A person's board asks for the full
       field; a horse-only board asks for one rung of the ladder and defers the
       rest (Dan 2026-11-08). Defaults to the full field so every other caller
       is unchanged. */
    target: number = seats,
    oldestSeatAtMs: number = NaN
  ): Promise<boolean> {
    /* A HUMAN'S BOARD FILLS FIRST (2026-10-03). The seats a waiting human
       still needs are declared before the ask, so every horse-only claim on
       the pool (board openers, window-closed fills, SNG and MTT top-ups)
       leaves them free; this ask may also draw on the cash lane and on the
       cash-room floor. See TournamentRecurringService.noteHumanSeatDemand. */
    if (forHuman) this.tournamentRecurring.noteHumanSeatDemand(tournamentId, seats - paid);
    const ask = Math.max(paid, Math.min(seats, Math.floor(target) || seats));
    const fillsTheBoard = ask >= seats;
    const added = await this.tournamentRecurring.topUpWithHorses(tournamentId, ask, {
      forHuman,
    });
    /* THE HOLD REFUSED IT, THE POOL DID NOT (2026-10-04 audit). This lane's
       "who is seated" answer is cached per paid count, so it can be stale -
       a human who left and another who sat at the same count, or a board
       first read as horse-only. topUpWithHorses always reads the seats fresh
       and refuses inside a running partner hold. That refusal is a
       deliberate wait: forget the cached answer so the next pass re-reads
       who is here, and neither count a miss (which backs the board off for
       minutes) nor raise CANNOT FILL. */
    if (
      added === 0 &&
      this.tournamentRecurring.seatFirstPartnerHoldUntil(tournamentId) > Date.now()
    ) {
      this.seatFirstOccupancy.delete(tournamentId);
      this.headsUpWaitHoldCache.delete(tournamentId);
      this.seatFirstFillMisses.delete(tournamentId);
      // Declared from a stale answer: the next pass re-declares it in the
      // hold's last stretch if the board still needs it.
      this.tournamentRecurring.clearHumanSeatDemand(tournamentId);
      return false;
    }
    let shortfall = ask - paid;
    /* THE ALARM IS JUDGED ON WHAT THE TOP-UP SAW, NOT ON THE COUNT THIS LANE
       READ A SECOND EARLIER (2026-09-11). `paid` is this lane's read; the
       top-up reads the seats again under the same five seconds, and the main
       walk's past-start top-up runs beside it. Measured 12:27-13:27 UTC: 64
       of 103 boards alarmed "CANNOT FILL ... top-up added 0 of 1 needed" were
       live boards the other lane had just filled (the fill pass logged
       `seated=3` seconds before the alarm); the top-up correctly found nothing
       to do and this line read that as a failure. A short result is re-read
       once before it is believed; an unreadable re-read keeps the alarm (an
       unknown is not "full"). */
    if (added < shortfall) {
      const fresh = (await this.readSeatFirstPaidSeats([{ id: tournamentId }])).get(tournamentId);
      if (fresh !== undefined && fresh >= ask) shortfall = 0;
    }
    // See the backoff in fillPartialSeatFirstGame: a filled board forgets its
    // misses, a short one counts another.
    if (added >= shortfall) {
      this.seatFirstFillMisses.delete(tournamentId);
      this.seatFirstStuckReported.delete(tournamentId);
      this.seatFirstOccupancy.delete(tournamentId);
      this.headsUpWaitHoldCache.delete(tournamentId);
      this.tournamentRecurring.clearHumanSeatDemand(tournamentId);
      if (fillsTheBoard) {
        // The board is full now: start it now, not on the next poll.
        this.startFilledSeatFirstBoard(tournamentId, seats);
      } else {
        /* A RUNG WAS CLIMBED, SO THE NEXT ONE STARTS NOW. `start_time` is what
           this lane reads as "the wait is over", so writing the next rung into
           it is what makes the board wait again rather than be re-asked every
           twelve seconds. A board that cannot be written simply keeps its old
           window and is asked again - the safe direction, never a board that
           deals early. */
        await this.advanceSeatFirstRung(tournamentId, seats, paid + added, oldestSeatAtMs);
      }
    } else
      this.seatFirstFillMisses.set(
        tournamentId,
        (this.seatFirstFillMisses.get(tournamentId) ?? 0) + 1
      );
    if (added > 0) {
      console.log(
        `[GameServer] Seat-first fill: +${added} horse(s) into ${tournamentId.slice(0, 8)} ` +
          `(${paid}/${seats} paid, ${why})`
      );
    }
    if (added < shortfall) {
      /* THE ALARM IS FOR A PERSON WHO IS WAITING (2026-10-05). It was raised
         for every short board, and almost all of them have nobody in them:
         measured after the 02:03 UTC break on 2026-10-05, 7-10 "CANNOT FILL"
         a minute, every one a horse-only board whose window had closed while
         the fleet was still re-seating ("the pool is thin"), not one with a
         human seated. Those boards are not failing - they wait, backed off,
         for the next free horse and fill within minutes. A human in a seat
         keeps the once-a-minute alarm. A horse-only board says so ONCE, and
         only when it has stayed short through the whole backoff ladder
         (SEAT_FIRST_STUCK_AFTER_MISSES, about 12 minutes) - the shape of the
         2026-09-02 boards stuck for hours, which is the case worth a line. */
      const now = Date.now();
      if (forHuman) {
        const lastReport = this.lastHumanWaitReportAt.get(tournamentId) ?? 0;
        if (now - lastReport >= 60_000) {
          this.lastHumanWaitReportAt.set(tournamentId, now);
          reportError(
            new Error(
              `[GameServer] SEAT-FIRST BOARD CANNOT FILL ${tournamentId.slice(0, 8)}: ` +
                `${paid}/${seats} paid, top-up added ${added} of ${shortfall} needed (${why})`
            ),
            'GameServer.seat_first_human_waiting'
          );
        }
      } else if (
        (this.seatFirstFillMisses.get(tournamentId) ?? 0) >= SEAT_FIRST_STUCK_AFTER_MISSES &&
        !this.seatFirstStuckReported.has(tournamentId)
      ) {
        if (this.seatFirstStuckReported.size > 1000) this.seatFirstStuckReported.clear();
        this.seatFirstStuckReported.add(tournamentId);
        reportError(
          new Error(
            `[GameServer] SEAT-FIRST BOARD STUCK ${tournamentId.slice(0, 8)}: ` +
              `${paid}/${seats} paid, still short after ${SEAT_FIRST_STUCK_AFTER_MISSES} backed-off fills (${why})`
          ),
          'GameServer.seat_first_board_stuck'
        );
      }
    }
    return added >= shortfall;
  }

  /**
   * Register a table engine (used by TournamentManager for tournament tables)
   */
  readonly tournamentRetirementCustody = new TournamentRetirementCustody<ServerTableEngine>();
  /** Caller short-circuits acknowledged operations. prepare validates durable
   * unacknowledged incarnation and claims DB custody before any engine stop.
   * current validates owner/incarnation, including our own successful ACK state. */
  withRetirementCustody<T>(
    binding: RetirementBinding,
    local: Map<string, ServerTableEngine>,
    current: () => boolean,
    work: (custody: RetirementCustody<ServerTableEngine>) => Promise<T>,
    prepare: () => Promise<void>
  ): Promise<T> {
    return this.tournamentRetirementCustody.withCustody(
      binding,
      this.tableEngines,
      local,
      current,
      work,
      prepare
    );
  }

  /**
   * A RETIREMENT RESERVATION OUTLIVES ITS GENERATION ONLY UNTIL THE NEXT ONE
   * ASKS (2026-09-29).
   *
   * `withCustody` keeps a reservation it could not acknowledge so the SAME
   * generation can replay it (a roster that does not fit yet, a lost close or
   * ACK reply). A lost lease retires that generation; nothing can present its
   * identity again, and `admissionAllowed` refused every successor's dealer on
   * that table forever. Production 2026-09-29 01:14Z: cb8f2dd1 generation
   * 83b3ec21 held break e487977d (table b6af1747, park_requested, custody
   * claimed at revision 1), lost its lease, was stopped and released; every
   * later admission (one every ~20-40 s) resumed, threw
   * `f06_retirement_custody_held` and was released again, with 171 players
   * seated and no hand dealt. 87a68e55, 6a18ddaa, 1f918c8c and 4ed38a9f were
   * in the same loop.
   *
   * The live manager asks here before it builds any dealer. A reservation is
   * yielded only when (a) the asking manager is the one registered for the
   * event and holds a different generation, (b) nothing of the reservation's
   * generation is left in this process: no registered, stopping or
   * quarantined manager, no unconfirmed lease release, and no drained or
   * mixed transfer (the explicit transfer contract owns those), (c) `confirm`
   * read the durable break row under the live lease (the receipt: the read is
   * lease-fenced and locks the row, so the dead generation can no longer
   * change it) and it names the same break, table and lifecycle, and (d) the
   * exact identity is still pending with no work running and no engine
   * registered on the table. Every other case keeps refusing admission.
   */
  async yieldAbandonedRetirementCustody(
    tournamentId: string,
    manager: TournamentManager,
    confirm: (reservation: AbandonedRetirement) => Promise<boolean>
  ): Promise<AbandonedRetirement[]> {
    const liveGeneration = manager.getTournamentLeaseGeneration();
    if (!liveGeneration) return [];
    const yielded: AbandonedRetirement[] = [];
    for (const reservation of this.tournamentRetirementCustody.abandonedReservations(
      tournamentId,
      liveGeneration
    )) {
      if (!this.retirementGenerationIsGone(tournamentId, manager, reservation.leaseGeneration))
        continue;
      let confirmed = false;
      try {
        confirmed = await confirm(reservation);
      } catch (error) {
        reportError(error, 'GameServer.abandoned_retirement_unconfirmed', {
          tournamentId,
          tableId: reservation.tableId,
          breakId: reservation.breakId,
          generation: reservation.leaseGeneration,
        });
        continue;
      }
      if (
        !confirmed ||
        manager.getTournamentLeaseGeneration() !== liveGeneration ||
        !this.retirementGenerationIsGone(tournamentId, manager, reservation.leaseGeneration)
      )
        continue;
      if (
        this.tournamentRetirementCustody.yieldAbandoned(
          reservation,
          liveGeneration,
          this.tableEngines
        )
      )
        yielded.push(reservation);
    }
    return yielded;
  }

  /** Nothing of `generation` remains in this process for this tournament. */
  private retirementGenerationIsGone(
    tournamentId: string,
    live: TournamentManager,
    generation: string
  ): boolean {
    if (!generation || this.tournamentEngines.get(tournamentId) !== live) return false;
    if (live.getTournamentLeaseGeneration() === generation) return false;
    if (this.tournamentManagerPendingLeaseReleases.get(tournamentId) === generation) return false;
    if (this.tournamentManagerLeaseReleaseOperations.has(tournamentId)) return false;
    if (
      this.drainedF06TournamentCustody?.has(tournamentId) ||
      this.durableMixedF06Custody?.has(tournamentId) ||
      this.mixedF06AdmissionContinuations?.has(tournamentId)
    )
      return false;
    for (const retiring of this.tournamentDiagnosticRetirements?.get(tournamentId) ?? [])
      if (retiring.getTournamentLeaseGeneration() === generation) return false;
    const quarantined = this.tournamentManagerQuarantine?.heldBy(tournamentId) as
      | TournamentManager
      | null
      | undefined;
    if (quarantined && quarantined.getTournamentLeaseGeneration?.() === generation) return false;
    return true;
  }

  registerTableEngine(tableId: string, engine: ServerTableEngine): boolean {
    if (!this.tournamentRetirementCustody.admissionAllowed(tableId)) return false;
    // A manager callback already awaiting I/O when shutdown began must not
    // publish a dealer after stop() has taken its engine snapshot.
    if (!this.running) return false;
    // Admission is synchronous and fail-closed. An independent manager may
    // discover the same table while the owning manager is still draining, but
    // it cannot evict that generation or start a second dealer. Intentional
    // replacement goes through replaceTableEngine(), which awaits teardown and
    // repeats the identity check after the await.
    if (!admitOwnedTableEngine(this.tableEngines, this.tournamentOwnedTables, tableId, engine)) {
      return false;
    }
    // Tournament tables get the same treatment as cash ones. The tournament
    // break suspends the blind clock; this keeps cards off the felt.
    this.maintenanceBreak.adopt(tableId, engine);
    this.adoptWeeklyPayout(engine);
    return true;
  }

  /**
   * Replace one exact tournament table-engine generation after its complete
   * teardown. The incumbent remains in the global map while stop is pending or
   * rejected, and a post-await identity CAS prevents a stale revival sweep from
   * overwriting a generation installed by another owner.
   */
  async replaceTableEngine(
    tableId: string,
    expected: ServerTableEngine,
    replacement: ServerTableEngine
  ): Promise<boolean> {
    if (!this.running) return false;
    // A lost transport response may follow a committed seat move. The old
    // source engine remains the physical fence until that exact UUID replays;
    // replacing it here would let the successor deal from an unknown roster.
    if (!this.tournamentRetirementCustody.admissionAllowed(tableId)) return false;
    if (expected.hasClaimedTournamentMoveBoundary()) return false;
    let replaced = false;
    try {
      replaced = await replaceOwnedTableEngine(
        this.tableEngines,
        this.tournamentOwnedTables,
        tableId,
        expected,
        replacement,
        () =>
          this.tournamentRetirementCustody.admissionAllowed(tableId) &&
          !expected.hasClaimedTournamentMoveBoundary(),
        () => replacement.adoptStoppedTimeBankCustody(expected)
      );
    } catch (error) {
      // ServerTableEngine reports cleanup failures only after releasing its
      // process-global scheduler ownership. When that exact fence is proven,
      // retaining the terminal object would turn a diagnostic into a permanent
      // outage. Any failure before the fence remains quarantined.
      if (
        !expected.hasReleasedProcessOwnership() ||
        this.tableEngines.get(tableId) !== expected ||
        !this.running ||
        !this.tournamentRetirementCustody.admissionAllowed(tableId) ||
        expected.hasClaimedTournamentMoveBoundary()
      ) {
        throw error;
      }
      if (!replacement.adoptStoppedTimeBankCustody(expected)) throw error;
      reportError(error, 'GameServer.tournament_table_teardown_cleanup_failed', { tableId });
      this.tableEngines.set(tableId, replacement);
      this.tournamentOwnedTables.add(tableId);
      replaced = true;
    }
    if (!replaced) return false;
    // The stopped generation has left the registry whichever branch follows.
    this.releaseWeeklyPayout(expected);
    if (!this.running) {
      await replacement.stop().catch(() => undefined);
      unregisterOwnedTournamentTableEngine(
        this.tableEngines,
        this.tournamentOwnedTables,
        tableId,
        replacement,
        () => {
          tableStateHub.dropTable(tableId);
          this.releaseWeeklyPayout(replacement);
        }
      );
      return false;
    }
    tableStateHub.dropTable(tableId);
    this.maintenanceBreak.adopt(tableId, replacement);
    this.adoptWeeklyPayout(replacement);
    return true;
  }

  /**
   * Drop one exact stopped tournament engine from the process-wide registry.
   * A retiring manager may finish after a successor has claimed the same table
   * id, so this is identity-CAS rather than a table-id-only delete.
   */
  unregisterTournamentTableEngine(tableId: string, engine: ServerTableEngine): boolean {
    return unregisterOwnedTournamentTableEngine(
      this.tableEngines,
      this.tournamentOwnedTables,
      tableId,
      engine,
      () => {
        tableStateHub.dropTable(tableId);
        this.releaseWeeklyPayout?.(engine);
      }
    );
  }

  /**
   * Release a terminal tournament manager's table engine after that exact
   * instance has stopped and the caller has durably closed the table. A stale
   * manager must never delete a replacement dealer that won the same map slot
   * while its shutdown was awaiting I/O.
   *
   * Returning false means a different live instance owns the slot. A missing
   * slot is already unregistered and is therefore an idempotent success.
   */
  unregisterTableEngine(tableId: string, engine: ServerTableEngine): boolean {
    const current = this.tableEngines.get(tableId);
    // Retained lifecycle harnesses borrow this method onto a bare registry
    // host (no weekly-payout owner), exactly as adoptWeeklyPayout tolerates.
    const release = this.releaseWeeklyPayout?.bind(this);
    if (current === undefined) {
      this.tournamentOwnedTables.delete(tableId);
      tableStateHub.dropTable(tableId);
      release?.(engine);
      return true;
    }
    if (current !== engine) return false;
    if (!engine.retireStoppedTimeBanksForClosedSession()) return false;
    this.tableEngines.delete(tableId);
    this.tournamentOwnedTables.delete(tableId);
    tableStateHub.dropTable(tableId);
    release?.(engine);
    return true;
  }

  /**
   * Stop whichever engine currently owns a tournament table, but only after a
   * fresh database read proves that table is terminal. This closes the narrow
   * race where a replacement takes GameServer's map slot while the tournament
   * manager is awaiting its old engine's stop. The post-await unregister is
   * still exact-instance guarded, so a second replacement can never be erased.
   */
  async stopClosedTournamentTableEngine(tableId: string): Promise<boolean> {
    const { data, error } = await supabase
      .from('tables')
      .select('status, tournament_id')
      .eq('id', tableId)
      .maybeSingle();
    const row = data as { status?: string | null; tournament_id?: string | null } | null;
    if (error || !row || row.status !== 'closed' || !row.tournament_id) {
      reportError(
        new Error(
          `[GameServer] refused terminal engine stop for ${tableId}: ${error?.message ?? `status=${row?.status ?? 'missing'}, tournament=${row?.tournament_id ?? 'missing'}`}`
        ),
        'GameServer.terminal_table_engine_stop_unproven'
      );
      return false;
    }

    const current = this.tableEngines.get(tableId);
    if (!current) {
      // The desired map state already holds. Finish the two terminal ownership
      // tails that no future engine-map reaper can discover once the slot is
      // absent.
      this.tournamentOwnedTables.delete(tableId);
      tableStateHub.dropTable(tableId);
      this.stuckTournamentTableHandoffs?.delete(tableId);
      this.stuckTournamentTableSince?.delete(tableId);
      return true;
    }

    try {
      await current.stop();
    } catch (stopError) {
      if (!current.hasReleasedProcessOwnership()) {
        reportError(stopError, 'GameServer.terminal_table_engine_stop_failed', { tableId });
        return false;
      }
      // Durable table closure makes the snapshot recovery-only. Preserve the
      // diagnostic while allowing only the exact, fully released generation
      // captured above to leave the process registry.
      reportError(stopError, 'GameServer.terminal_table_engine_stop_cleanup_failed', { tableId });
    }
    const retired = this.unregisterTableEngine(tableId, current);
    if (retired) {
      this.stuckTournamentTableHandoffs?.delete(tableId);
      this.stuckTournamentTableSince?.delete(tableId);
    }
    return retired;
  }

  /**
   * Every running engine's Lightning presence report, for the supervisor's
   * p_disconnected feed. Synchronous and read-only; an engine that throws is
   * skipped, which the feed treats as "nobody here can vouch" (unknown) for
   * the players the matcher names at that table - never as present.
   */
  private *lightningPresenceReports(): Iterable<PresenceTableReport> {
    yield* this.lightningAnchorPresenceReports();
    // Players watching from their own Lightning room (pool_session_id).
    yield* this.lightningRooms.presenceReports();
  }

  /** The anchor tables' engines only: what a room's own sockets cannot see. */
  private *lightningAnchorPresenceReports(): Iterable<PresenceTableReport> {
    for (const engine of this.tableEngines.values()) {
      try {
        if (!engine.isRunning()) continue;
        yield engine.lightningPresenceReport();
      } catch (err) {
        reportError(err, 'GameServer.lightning_presence_report_failed');
      }
    }
  }

  /**
   * The verified cash lease this process holds on a Lightning host table (the
   * Cluster's front table), or null. A hand is dealt and settled only under
   * it: its loss abandons the hand before any chip moves.
   */
  private lightningLeaseFor(hostTableId: string): LightningLease | null {
    const engine = this.tableEngines.get(hostTableId);
    if (!engine || !engine.isRunning() || !engine.hasCurrentEngineLeaseAuthority()) return null;
    const authority = engine.getEngineLeaseAuthority();
    if (!authority || authority.scope !== 'cash' || !authority.verified || !authority.generation)
      return null;
    return { instance: INSTANCE_ID, generation: authority.generation };
  }

  /**
   * Ensure one newly-created cash table has a live engine before an authorized
   * WebSocket viewer is admitted.
   *
   * Background discovery is intentionally occupancy-driven so thousands of
   * abandoned empty lobby rows do not consume an engine forever. That makes it
   * the wrong primitive for Create And Start: the client opens the table before
   * anybody has bought a seat. This on-demand path validates the durable table,
   * takes the same lease as discovery, installs the map entry synchronously to
   * collapse concurrent connects, and lets start() publish the waiting snapshot
   * as soon as its database reads complete.
   */
  async ensureCashTableEngine(tableId: string): Promise<boolean> {
    let outcome: DirectTableAdmission;
    try {
      outcome = await this.ensureCashTableEngineAdmission(tableId);
    } catch (error) {
      reportError(error, 'GameServer.on_demand_table_admission_threw', { tableId });
      this.scheduleDirectTableRecovery(tableId, 'on_demand_admission_threw');
      return false;
    }
    this.finishDirectTableAdmission(tableId, 'on_demand_admission_failed', outcome);
    return outcome === 'ready';
  }

  private async ensureCashTableEngineAdmission(tableId: string): Promise<DirectTableAdmission> {
    const existingAdmission = this.directTableAdmissionOperations.get(tableId);
    if (existingAdmission) return existingAdmission;

    const generation = this.lifecycleGeneration;
    const operation = this.awaitDealerPrerequisites(generation).then((ready) =>
      ready ? this.performCashTableEngineAdmission(tableId, generation) : 'not_wakeable'
    );
    const tracked = operation.finally(() => {
      if (this.directTableAdmissionOperations.get(tableId) === tracked) {
        this.directTableAdmissionOperations.delete(tableId);
      }
    });
    this.directTableAdmissionOperations.set(tableId, tracked);
    return tracked;
  }

  private directAdmissionIsCurrent(generation: number): boolean {
    return this.running && this.lifecycleGeneration === generation;
  }

  private resetDealerPrerequisiteGate(generation: number): void {
    let resolve!: (ready: boolean) => void;
    const promise = new Promise<boolean>((settle) => {
      resolve = settle;
    });
    this.dealerPrerequisitesReady = false;
    this.dealerPrerequisiteGate = { generation, promise, resolve, settled: false };
  }

  private settleDealerPrerequisiteGate(generation: number, ready: boolean): void {
    const gate = this.dealerPrerequisiteGate;
    if (!gate || gate.generation !== generation || gate.settled) return;
    gate.settled = true;
    gate.resolve(ready);
  }

  private publishDealerPrerequisitesReady(generation: number): boolean {
    if (!this.directAdmissionIsCurrent(generation)) return false;
    const gate = this.dealerPrerequisiteGate;
    if (!gate || gate.generation !== generation || gate.settled) return false;
    this.dealerPrerequisitesReady = true;
    this.settleDealerPrerequisiteGate(generation, true);
    this.bootTimeline.markDealerReady();
    startEventLoopMonitor({ reset: true });
    return true;
  }

  private revokeDealerPrerequisites(generation: number): void {
    const gate = this.dealerPrerequisiteGate;
    if (!gate || gate.generation !== generation) return;
    this.dealerPrerequisitesReady = false;
    this.settleDealerPrerequisiteGate(generation, false);
  }

  private dealerAdmissionIsCurrent(generation: number): boolean {
    return this.directAdmissionIsCurrent(generation) && this.dealerPrerequisitesReady;
  }

  private async awaitDealerPrerequisites(generation: number): Promise<boolean> {
    if (!this.directAdmissionIsCurrent(generation)) return false;
    if (this.dealerAdmissionIsCurrent(generation)) return true;
    const gate = this.dealerPrerequisiteGate;
    if (!gate || gate.generation !== generation) return false;
    const ready = await gate.promise;
    return ready && this.dealerAdmissionIsCurrent(generation);
  }

  private async performCashTableEngineAdmission(
    tableId: string,
    generation: number
  ): Promise<DirectTableAdmission> {
    if (!(await this.awaitDealerPrerequisites(generation))) return 'not_wakeable';
    const existingStart = this.tableEngineStartPromises.get(tableId);
    if (existingStart) return existingStart;
    const existingEngine = this.tableEngines.get(tableId);
    if (existingEngine) {
      if (existingEngine.isRunning()) return 'ready';
      void this.recoverDirectTableEngine(
        tableId,
        existingEngine,
        'dead_generation_seen_during_admission'
      ).catch((recoveryError) =>
        reportError(recoveryError, 'GameServer.dead_generation_admission_recovery_threw', {
          tableId,
        })
      );
      return 'retryable_failure';
    }

    await this.awaitDirectTableLeaseRelease(tableId);
    if (!this.dealerAdmissionIsCurrent(generation)) return 'not_wakeable';
    // MEMORY GOVERNOR (Phase 6): no new engine over the soft RSS ceiling.
    // Retryable, so the bounded direct-recovery backoff asks again later.
    // Optional: admission paths are also exercised on prototype-built servers
    // (tests) that never ran the field initialisers; no governor admits.
    if (this.memoryGovernor && !this.memoryGovernor.admitsNewTables()) return 'retryable_failure';
    // A table the retained-hand door refused is held, not rebuilt: no read,
    // no lease, no engine and no log until its recheck is due.
    if (this.retainedHandHeld(tableId)) return 'retained_hand_refused';

    let table: CashTablePlayRow | null;
    let error: { message: string } | null = null;
    try {
      const result = await supabase
        .from('tables')
        .select(
          'id, tournament_id, status, game_type, is_deleted, club_id, union_id, arena:clubs!fk_tables_club_id(id, asset, is_platform, union_id)'
        )
        .eq('id', tableId)
        .maybeSingle();
      table = result.data;
      error = result.error;
    } catch (lookupError) {
      reportError(lookupError, 'GameServer.on_demand_table_lookup_threw', { tableId });
      return 'retryable_failure';
    }

    if (!this.dealerAdmissionIsCurrent(generation)) return 'not_wakeable';

    if (error) {
      reportError(
        new Error(`On-demand table lookup failed for ${tableId}: ${error.message}`),
        'GameServer.on_demand_table_lookup_failed'
      );
      return 'retryable_failure';
    }
    if (!isWakeableCashTable(table)) {
      // No lease was acquired by this operation, so there is nothing it may
      // safely release. A table-id/instance-only release here can delete a
      // tournament manager's lease or a concurrent discovery grant.
      return 'not_wakeable';
    }

    let closureOperationId: string | undefined;
    try {
      // Both discovery and direct wake use this path. A disabled arena must
      // not acquire a lease or construct an engine merely to refuse its start.
      await assertCashTablePlayEnabled(tableId, table!);
    } catch (policyError) {
      if (!this.dealerAdmissionIsCurrent(generation)) return 'not_wakeable';
      if (policyError instanceof DiamondCashPolicyClosedError && policyError.tableId === tableId) {
        try {
          closureOperationId = (await readPendingOperatorCashClose(tableId)) ?? undefined;
        } catch (closeError) {
          reportError(closeError, 'GameServer.cash_close_authority_unknown', { tableId });
          return 'retryable_failure';
        }
        if (!closureOperationId) return 'policy_closed';
      } else {
        reportError(policyError, 'GameServer.cash_table_play_eligibility_unavailable', { tableId });
        return 'retryable_failure';
      }
    }
    if (!this.dealerAdmissionIsCurrent(generation)) return 'not_wakeable';
    if (this.refusesHandoffAdmission({ scope: 'table', key: tableId })) return 'owned_elsewhere';

    const requestedLeaseGeneration =
      this.directTableAdmissionLeaseGenerations.get(tableId) ?? randomUUID();
    this.directTableAdmissionLeaseGenerations.set(tableId, requestedLeaseGeneration);
    const lease = await claimTableLease(tableId, requestedLeaseGeneration);
    const uncertainLeaseGeneration =
      lease.status === 'acquired_but_proof_expired'
        ? lease.leaseGeneration
        : lease.status === 'retryable_failure' && lease.mayHaveCommitted
          ? lease.requestedGeneration
          : null;
    if (uncertainLeaseGeneration) {
      this.directTablePendingLeaseReleases.set(tableId, uncertainLeaseGeneration);
      try {
        await this.awaitDirectTableLeaseRelease(tableId);
      } catch (releaseError) {
        reportError(releaseError, 'GameServer.uncertain_cash_claim_release_unconfirmed', {
          tableId,
          leaseGeneration: uncertainLeaseGeneration,
        });
      }
      return 'retryable_failure';
    }
    if (lease.status === 'retryable_failure') return 'retryable_failure';
    if (lease.status === 'owned_elsewhere') return 'owned_elsewhere';
    if (lease.status !== 'granted') return 'retryable_failure';
    const grantedLeaseGeneration = lease.leaseGeneration;
    if (!this.dealerAdmissionIsCurrent(generation)) {
      // Shutdown won while the lease RPC was in flight. Hand the exact lease
      // back before resolving so no post-snapshot dealer can escape stop().
      const staleGeneration = lease.leaseGeneration;
      this.directTablePendingLeaseReleases.set(tableId, staleGeneration);
      try {
        await this.awaitDirectTableLeaseRelease(tableId);
      } catch (releaseError) {
        reportError(releaseError, 'GameServer.stale_cash_admission_release_unconfirmed', {
          tableId,
          leaseGeneration: staleGeneration,
        });
      }
      return 'not_wakeable';
    }
    // Another authorized connection may have completed the same wake while the
    // lease call was in flight. Never construct a second dealer, and hand back
    // the exact generation acquired by this losing admission before returning
    // the incumbent. Otherwise a tournament-table publication race leaves an
    // invisible protocol-2 row alive.
    const racedStart = this.tableEngineStartPromises.get(tableId);
    if (racedStart) {
      if (grantedLeaseGeneration) {
        this.directTablePendingLeaseReleases.set(tableId, grantedLeaseGeneration);
        try {
          await this.awaitDirectTableLeaseRelease(tableId);
        } catch (releaseError) {
          reportError(releaseError, 'GameServer.raced_cash_start_release_unconfirmed', {
            tableId,
            leaseGeneration: grantedLeaseGeneration,
          });
        }
      }
      return racedStart;
    }
    const racedEngine = this.tableEngines.get(tableId);
    if (racedEngine) {
      if (grantedLeaseGeneration) {
        this.directTablePendingLeaseReleases.set(tableId, grantedLeaseGeneration);
        try {
          await this.awaitDirectTableLeaseRelease(tableId);
        } catch (releaseError) {
          reportError(releaseError, 'GameServer.raced_cash_engine_release_unconfirmed', {
            tableId,
            leaseGeneration: grantedLeaseGeneration,
          });
        }
      }
      if (racedEngine.isRunning()) return 'ready';
      void this.recoverDirectTableEngine(
        tableId,
        racedEngine,
        'dead_generation_won_admission_race'
      ).catch((recoveryError) =>
        reportError(recoveryError, 'GameServer.dead_generation_race_recovery_threw', {
          tableId,
        })
      );
      return 'retryable_failure';
    }

    const engine = new ServerTableEngine(tableId, {
      closureOperationId,
      scope: 'cash',
      verified: true,
      generation: lease.leaseGeneration,
      proofDeadlineMonotonicMs: lease.proofDeadlineMonotonicMs,
    });
    engine.setHub(tableStateHub);
    this.wireDirectTableEngineRecovery(tableId, engine);
    this.tableEngines.set(tableId, engine);
    // Rolling handoff: an adopted table starts held until its boundary
    // fingerprint is proven identical, so it can still go back unsplit.
    if (this.rollingHandoff?.holdsArrival({ scope: 'table', key: tableId }))
      engine.setMaintenanceLock(true);
    /* The caller UUID is retryable only until one dealer object consumes it.
       A startup failure retires that object and its exact database generation;
       its successor must choose a new UUID so delayed work from the retired
       dealer can never become authoritative again after re-admission. */
    this.directTableAdmissionLeaseGenerations.delete(tableId);
    // On-demand wake during a break: the player gets the break screen, not a
    // table that deals to them alone.
    this.maintenanceBreak.adopt(tableId, engine);
    this.adoptWeeklyPayout(engine);
    const readyPromise = this.trackDirectTableEngineReadiness(tableId, engine);
    void engine
      .start()
      .catch(async (startError) => {
        const retainedRefusal =
          startError instanceof RetainedHandSubmissionRefusedError
            ? engine.getStartupRetainedHandRefusal()
            : null;
        if (retainedRefusal) {
          this.holdRetainedHandRefusal(tableId, retainedRefusal.code);
        } else if (
          !(startError instanceof DiamondCashPolicyClosedError && engine.getStartupPolicyRefusal())
        ) {
          this.engineStartFailures++;
          reportError(startError, 'GameServer.direct_table_start_failed');
        }
        await this.recoverDirectTableEngine(tableId, engine, 'direct_start_failed', true);
      })
      .catch((recoveryError) => {
        reportError(recoveryError, 'GameServer.direct_table_start_recovery_threw', {
          tableId,
        });
        this.scheduleDirectTableRecovery(tableId, 'direct_start_recovery_threw');
      });
    /* ═══ READY IS NOT DEALING (2026-09-05) ═══
       `start()` resolves when the dealing loop begins, i.e. once the table has
       its AutoStart figure of players. Returning THAT here meant every
       on-demand caller - GET /state, GET /actions, the WS ensureTable, the
       cluster wake (its BUG 4 of 2026-09-05: one lone-seated Main 1 parked
       the whole controller) - waited for a second player before it could
       serve the first. What they need is `engine.ready`: row loaded,
       sub-engines configured, waiting snapshot publishable. The start chain
       above keeps running for its failure handling; only the promise the
       caller gets has changed. `ready` settles false when start fails before
       `waiting`, and true means the engine is in the map and publishing. */
    const readiness = await readyPromise;
    return this.dealerAdmissionIsCurrent(generation) ? readiness : 'not_wakeable';
  }

  /** Current manager only; missing or retired authority is explicitly unknown. */
  getTournamentHandForHand(tournamentId: string): boolean | null {
    return this.tournamentEngines.get(tournamentId)?.getHandForHandPresentation() ?? null;
  }

  // ═══ ROLLING HANDOFF (2026-11-19, docs/ENGINE-ROLLING-HANDOFF.md) ═══════
  //
  // Owner order: "WE NEED TO STOP REQUIRING AN ENGINE CUT OVER FOR ANY AND ALL
  // UPGRADES AND IMPROVEMENTS AND FIXES." A certified new engine takes each
  // table (and each tournament) over at that unit's own hand boundary. Null
  // unless ENGINE_ROLLING_HANDOFF=on; every reader goes through `?.`, so with
  // the flag off nothing below runs and no existing path changes.

  /** How long one parked unit may wait for its hand to finish before it is kept. */
  private static readonly ROLLING_HANDOFF_PARK_MAX_WAIT_MS = 180_000;
  /** How long an adopted tournament manager may take to report running. */
  private static readonly ROLLING_HANDOFF_ADOPT_START_MS = 30_000;

  private readonly rollingHandoff: RollingHandoffCoordinator | null = rollingHandoffEnabled()
    ? new RollingHandoffCoordinator(
        this.createRollingHandoffPort(),
        createLeaseHandoffStore(rollingHandoffDatabase)
      )
    : null;

  /** The coordinator, or null with the flag off (the routes then do not exist). */
  getRollingHandoff(): RollingHandoffCoordinator | null {
    return this.rollingHandoff ?? null;
  }

  // ── Handoff successor role and client relay (2026-11-19) ─────────────────
  //
  // Both exist only with ENGINE_ROLLING_HANDOFF=on (handoff/handoffSuccessorRole.ts).

  /** Poll for leadership while a successor; the serving engine releases it on retirement. */
  private static readonly HANDOFF_LEADERSHIP_POLL_MS = 2_000;
  /** Probe the successor this often while yielding. */
  private static readonly HANDOFF_WATCHDOG_MS = 2_000;
  /** Consecutive failed probes (about 6 s) before the yield is aborted. */
  private static readonly HANDOFF_PEER_FAILURES_TO_ABORT = 3;
  /** One report per context per window, so a dead peer is loud once, not per request. */
  private static readonly HANDOFF_REPORT_WINDOW_MS = 10_000;

  /**
   * True while this process runs as a handoff successor that has not taken
   * leadership: it deals handed units only and runs no discovery or
   * singleton job. Always false with the flag off.
   */
  private handoffSuccessorPhase: boolean = rollingHandoffEnabled() && bootsAsHandoffSuccessor();
  /** Tables this engine handed on and does not serve; relayed to the peer. */
  private readonly handoffYieldedTables = new Set<string>();
  private handoffTransport: { closeTable(tableId: string): number; closeAll(): number } | null =
    null;
  private handoffLeaderTakeoverListener: (() => void) | null = null;
  private handoffLeadershipTimer: ReturnType<typeof setTimeout> | null = null;
  private handoffWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private handoffWatchdogProbe: Promise<void> | null = null;
  private handoffPeerFailures = 0;
  private handoffRetirement: Promise<void> | null = null;
  /** Set only by takeOverLeadershipAsSuccessor for the one performStart it runs. */
  private handoffTakeoverInProgress = false;
  private readonly handoffReportedAt = new Map<string, number>();
  private readonly handoffRelay: HandoffRelay | null = this.createHandoffRelay();

  private reportHandoff(error: unknown, context: string, extra?: Record<string, unknown>): void {
    const now = Date.now();
    const last = this.handoffReportedAt.get(context) ?? 0;
    if (now - last < GameServer.HANDOFF_REPORT_WINDOW_MS) return;
    this.handoffReportedAt.set(context, now);
    reportError(error, context, extra);
  }

  private createHandoffRelay(): HandoffRelay | null {
    if (!this.rollingHandoff) return null;
    const peerPort = handoffPeerPort();
    if (peerPort === null) return null;
    return new HandoffRelay({
      peerPort,
      relaysTable: (tableId) => this.handoffRelaysTable(tableId),
      relaysEverything: () => this.rollingHandoff?.getMode() === 'retired',
      active: () => {
        const mode = this.rollingHandoff?.getMode();
        return mode !== undefined && (mode !== 'serving' || this.handoffYieldedTables.size > 0);
      },
      report: (error, context, extra) => this.reportHandoff(error, context, extra),
    });
  }

  /**
   * The one admission question both dealer admissions ask (cash table and
   * tournament manager). False whenever ENGINE_ROLLING_HANDOFF is off (no
   * coordinator). Otherwise refused while this engine is yielding or retired
   * (the coordinator's rule), and, while it is a handoff successor, refused
   * for anything that was not handed to it.
   */
  private refusesHandoffAdmission(unit: HandoffUnit): boolean {
    const coordinator = this.rollingHandoff;
    if (!coordinator) return false;
    if (coordinator.refusesAdmission(unit)) return true;
    return this.handoffSuccessorPhase === true && !coordinator.admitsAsSuccessor(unit);
  }

  /** The relay, or null (flag off or no ENGINE_HANDOFF_PEER_PORT). */
  getHandoffRelay(): HandoffRelay | null {
    return this.handoffRelay ?? null;
  }

  /** The bootstrap's socket closers (index.ts). Only used with the flag on. */
  setHandoffTransport(transport: {
    closeTable(tableId: string): number;
    closeAll(): number;
  }): void {
    this.handoffTransport = transport;
  }

  /** The bootstrap starts its own leader services when a successor takes leadership. */
  onHandoffLeaderTakeover(listener: () => void): void {
    this.handoffLeaderTakeoverListener = listener;
  }

  /**
   * Does a request for this table belong to the other engine? Never for a
   * table or Lightning room dealt here: local state is the only state this
   * engine may serve. While yielding or retired, every table not dealt here
   * goes to the peer (that covers tournament tables the moved manager opened
   * there); after an aborted yield only the tables actually handed on do.
   */
  private handoffRelaysTable(tableId: string): boolean {
    const mode = this.rollingHandoff?.getMode();
    if (!mode) return false;
    if (this.hasTableOrLightningRoom(tableId)) return false;
    if (mode !== 'serving') return true;
    return (
      this.handoffYieldedTables.has(tableId) || this.handoffYieldedTables.has(tableId.toLowerCase())
    );
  }

  /** Moved tables: relay them from now on, and send their sockets to the new owner. */
  private noteHandoffTablesLeft(tableIds: string[]): void {
    for (const tableId of tableIds) {
      this.handoffYieldedTables.add(tableId);
      try {
        this.handoffTransport?.closeTable(tableId);
      } catch (error) {
        this.reportHandoff(error, 'RollingHandoff.close_moved_sockets_failed', { tableId });
      }
    }
  }

  /** Tables dealt here again: stop relaying them and bring relayed clients back. */
  private noteHandoffTablesArrived(tableIds: string[]): void {
    for (const tableId of tableIds) {
      const wasYielded = this.handoffYieldedTables.delete(tableId);
      if (wasYielded || this.rollingHandoff?.getMode() !== 'serving')
        this.handoffRelay?.closeRelayedSockets(tableId);
    }
  }

  /**
   * The coordinator retired this engine: it deals nothing and every move is
   * settled. Its own sockets reconnect through the relay (now relaying
   * everything) to the engine that owns it all, and the ordinary certified
   * stop runs: every leader job and index service stops, and only then is the
   * leadership row released, which is what lets the successor take it. The
   * HTTP listener and the relay stay up until the one Caddy change.
   */
  private retireAfterHandoff(): void {
    if (this.handoffRetirement) return;
    try {
      this.handoffTransport?.closeAll();
    } catch (error) {
      reportError(error, 'RollingHandoff.close_sockets_at_retirement_failed');
    }
    this.handoffRetirement = this.stop().catch((error) => {
      reportError(error, 'RollingHandoff.retired_engine_stop_failed');
    });
  }

  /** Serving engine: while yielding, abort when the successor stops answering. */
  private startHandoffSuccessorWatchdog(): void {
    if (!this.handoffRelay || this.handoffWatchdogTimer) return;
    this.handoffWatchdogTimer = setInterval(() => {
      if (this.handoffWatchdogProbe) return;
      this.handoffWatchdogProbe = this.handoffWatchdogTick()
        .catch((error) => this.reportHandoff(error, 'RollingHandoff.watchdog_failed'))
        .finally(() => {
          this.handoffWatchdogProbe = null;
        });
    }, GameServer.HANDOFF_WATCHDOG_MS);
    (this.handoffWatchdogTimer as { unref?: () => void }).unref?.();
  }

  /** One watchdog probe; exposed to the tests through the prototype. */
  private async handoffWatchdogTick(): Promise<void> {
    const coordinator = this.rollingHandoff;
    const relay = this.handoffRelay;
    if (!coordinator || !relay || coordinator.getMode() !== 'yielding') {
      this.handoffPeerFailures = 0;
      return;
    }
    const successor = coordinator.status().successor;
    const probe = await relay.probePeer(successor, process.env.INTERNAL_API_KEY || '');
    if (probe.alive || coordinator.getMode() !== 'yielding') {
      this.handoffPeerFailures = 0;
      return;
    }
    this.handoffPeerFailures += 1;
    if (this.handoffPeerFailures < GameServer.HANDOFF_PEER_FAILURES_TO_ABORT) return;
    this.handoffPeerFailures = 0;
    // Units it already adopted stay its until their leases go stale (30 s);
    // then this engine, serving again, re-admits them through discovery from
    // the database. Units still here simply deal on. Nothing is forced.
    reportError(
      new Error(
        `rolling handoff successor ${successor ?? 'unknown'} stopped answering (${probe.reason}); ` +
          'the yield is aborted and this engine keeps serving'
      ),
      'RollingHandoff.successor_unreachable'
    );
    coordinator.abortYield();
  }

  private stopHandoffTimers(): void {
    if (this.handoffWatchdogTimer) clearInterval(this.handoffWatchdogTimer);
    this.handoffWatchdogTimer = null;
    if (this.handoffLeadershipTimer) clearTimeout(this.handoffLeadershipTimer);
    this.handoffLeadershipTimer = null;
  }

  /**
   * HANDOFF SUCCESSOR BOOT, after performStart has made the horse and equity
   * lanes ready (a dealer's prerequisites) and skipped the leadership claim
   * and the stale-data cleanup. Ready to deal, owner of nothing: weekly payout
   * custody for the engines it will adopt and lease renewal for them, then the
   * dealer gate opens so the coordinator's adoption loop (already running) can
   * take handed units, and the leadership watch begins. No break adoption, no
   * discovery, no fleet, no sweep, no singleton job: the serving engine runs
   * all of those until it retires.
   */
  private async finishHandoffSuccessorBoot(generation: number): Promise<void> {
    console.log(
      `[GameServer] HANDOFF SUCCESSOR ${INSTANCE_ID}: dealing only tables handed to it; ` +
        'leadership waits for the serving engine to retire.'
    );
    await this.startWeeklyPayout();
    if (!this.directAdmissionIsCurrent(generation)) return;
    this.launchServerLifecycleJob(
      this.superviseOwnershipLeaseRenewal(generation),
      'GameServer.ownership_lease_renewal_fatal_err'
    );
    if (!this.publishDealerPrerequisitesReady(generation)) return;
    this.startHandoffSuccessorChannelMirror();
    this.watchForHandoffLeadership(generation);
  }

  /** Tournament channel events reach the clients still connected to the front door. */
  private startHandoffSuccessorChannelMirror(): void {
    const relay = this.handoffRelay;
    const key = process.env.INTERNAL_API_KEY || '';
    if (!relay || !key) return;
    channelHub.setTournamentMirror((tournamentId, msg) => {
      const event = (msg as { type?: unknown; event?: unknown }).event;
      if ((msg as { type?: unknown }).type !== 'TOURNAMENT_EVENT' || event === undefined) return;
      relay.mirrorTournamentEvent(tournamentId, event, key);
    });
  }

  /** The successor's claim: granted only when the serving engine released (or lost) the row. */
  protected claimHandoffLeadership(): Promise<boolean> {
    return claimLeadershipAsHandoffSuccessor();
  }

  private watchForHandoffLeadership(generation: number): void {
    const tick = (): void => {
      this.handoffLeadershipTimer = setTimeout(() => {
        this.handoffLeadershipTimer = null;
        if (!this.handoffSuccessorPhase || !this.directAdmissionIsCurrent(generation)) return;
        void this.claimHandoffLeadership()
          .then(async (granted) => {
            if (!this.handoffSuccessorPhase || !this.directAdmissionIsCurrent(generation)) return;
            if (granted) await this.takeOverLeadershipAsSuccessor(generation);
            else tick();
          })
          .catch((error) => {
            this.reportHandoff(error, 'RollingHandoff.successor_leadership_claim_failed');
            if (this.handoffSuccessorPhase && this.directAdmissionIsCurrent(generation)) tick();
          });
      }, GameServer.HANDOFF_LEADERSHIP_POLL_MS);
      (this.handoffLeadershipTimer as { unref?: () => void }).unref?.();
    };
    tick();
  }

  /**
   * The serving engine retired (its certified stop released the leadership
   * row only after every one of its jobs had stopped) or died (the row went
   * stale). This process now leads, in place: no restart, so every table it
   * adopted keeps dealing. It takes the leader duties with the same code as a
   * leader boot, minus the two things it already did (lease renewal, dealer
   * gate), and minus the stale-data cleanup, which would cash out the live
   * seats it is dealing.
   */
  private async takeOverLeadershipAsSuccessor(generation: number): Promise<void> {
    this.handoffSuccessorPhase = false;
    channelHub.setTournamentMirror(null);
    console.log(
      `[GameServer] HANDOFF SUCCESSOR ${INSTANCE_ID} took leadership; starting leader jobs.`
    );
    this.handoffTakeoverInProgress = true;
    try {
      await this.performStart(generation);
    } catch (error) {
      reportError(error, 'RollingHandoff.successor_takeover_failed');
      requestLeadershipHandOff('handoff successor could not start its leader jobs');
      return;
    } finally {
      this.handoffTakeoverInProgress = false;
    }
    if (!this.leaderBootComplete) return;
    try {
      this.handoffLeaderTakeoverListener?.();
    } catch (error) {
      reportError(error, 'RollingHandoff.successor_index_services_failed');
    }
  }

  /** Every park condition the maintenance restart census asks, for one engine. */
  private rollingHandoffTableBoundary(engine: ServerTableEngine): string | null {
    if (!engine.isRunning()) return 'not_running';
    if (!engine.isBetweenHands()) return 'cards_in_air';
    if (!engine.isParkedBetweenHands()) return 'not_parked';
    if (engine.hasUnresolvedF06Preparation()) return 'f06_preparation_unresolved';
    if (engine.hasUnretiredStoppedTimeBankCustody()) return 'stopped_bank_custody';
    if (engine.hasAccountingInFlight()) return 'accounting_in_flight';
    if (!engine.isMaintenanceStateDurable())
      return engine.maintenanceDurabilityReason() ?? 'not_durable';
    return null;
  }

  private createRollingHandoffPort(): HandoffEnginePort {
    const cashEngine = (unit: HandoffUnit): ServerTableEngine | undefined =>
      unit.scope === 'table' && !this.tournamentOwnedTables.has(unit.key)
        ? this.tableEngines.get(unit.key)
        : undefined;
    const manager = (unit: HandoffUnit): TournamentManager | undefined =>
      unit.scope === 'tournament' ? this.tournamentEngines.get(unit.key) : undefined;
    const managerTables = (m: TournamentManager): ServerTableEngine[] =>
      m
        .getTableIds()
        .map((id) => this.tableEngines.get(id))
        .filter((e): e is ServerTableEngine => e !== undefined);
    const maxWait = GameServer.ROLLING_HANDOFF_PARK_MAX_WAIT_MS;

    return {
      instanceId: INSTANCE_ID,
      version: INSTANCE_VERSION,

      ownedUnits: () => {
        const units: HandoffUnit[] = [];
        for (const [id, engine] of this.tableEngines) {
          if (!this.tournamentOwnedTables.has(id) && engine.isRunning())
            units.push({ scope: 'table', key: id });
        }
        for (const [id, m] of this.tournamentEngines) {
          if (m.isRunning()) units.push({ scope: 'tournament', key: id });
        }
        return units;
      },

      eligibility: (unit) => {
        // A move never races the platform break: its resume waves lift every
        // maintenance park, which is the park a move stands on.
        if (this.maintenanceBreak.isActive() || isMaintenanceFrozen())
          return 'maintenance_break_active';
        if (unit.scope === 'table') {
          const engine = cashEngine(unit);
          if (!engine || !engine.isRunning()) return 'not_running';
          const authority = engine.getEngineLeaseAuthority();
          if (
            !authority ||
            authority.scope !== 'cash' ||
            !authority.verified ||
            !engine.hasCurrentEngineLeaseAuthority()
          )
            return 'no_verified_cash_lease';
          if (engine.describeHandoffBoundary().lightning) return 'lightning_cluster_stays';
          return null;
        }
        const m = manager(unit);
        if (!m || !m.isRunning()) return 'not_running';
        if (!m.getTournamentLeaseGeneration() || !m.hasCurrentTournamentLeaseAuthority())
          return 'no_verified_tournament_lease';
        if (m.isF06RecoveryOwner()) return 'f06_recovery_owner';
        return null;
      },

      leaseGeneration: (unit) => {
        if (unit.scope === 'table') {
          const authority = cashEngine(unit)?.getEngineLeaseAuthority();
          return authority?.scope === 'cash' && authority.verified ? authority.generation : null;
        }
        return manager(unit)?.getTournamentLeaseGeneration() ?? null;
      },

      parkAtNextBoundary: (unit) => {
        if (unit.scope === 'table') {
          cashEngine(unit)?.pauseForMaintenance(maxWait);
          return;
        }
        const m = manager(unit);
        if (m) for (const engine of managerTables(m)) engine.pauseForMaintenance(maxWait);
      },

      releasePark: (unit) => {
        if (unit.scope === 'table') {
          cashEngine(unit)?.resumeFromMaintenance();
          return;
        }
        const m = manager(unit);
        if (m) for (const engine of managerTables(m)) engine.resumeFromMaintenance();
      },

      boundaryState: (unit) => {
        if (this.maintenanceBreak.isActive() || isMaintenanceFrozen())
          return { atBoundary: false, reason: 'maintenance_break_active' };
        if (unit.scope === 'table') {
          const engine = cashEngine(unit);
          if (!engine) return { atBoundary: false, reason: 'not_running' };
          const reason = this.rollingHandoffTableBoundary(engine);
          return reason === null ? { atBoundary: true } : { atBoundary: false, reason };
        }
        const m = manager(unit);
        if (!m || !m.isRunning()) return { atBoundary: false, reason: 'not_running' };
        for (const engine of managerTables(m)) {
          if (!engine.isRunning()) continue;
          // A table the manager opened after the park was asked is parked now
          // (idempotent for the rest), so every table of the event stops together.
          engine.pauseForMaintenance(maxWait);
          const reason = this.rollingHandoffTableBoundary(engine);
          if (reason !== null) return { atBoundary: false, reason: `table_${reason}` };
        }
        return { atBoundary: true };
      },

      fingerprint: (unit) => {
        if (unit.scope === 'table') {
          const engine = cashEngine(unit);
          return engine ? { seats: engine.describeHandoffBoundary().seats, clock: null } : null;
        }
        const m = manager(unit);
        // A tournament's seats are anchored in table_seats and the manager's
        // own durable custody; what a move must not touch is the clock.
        return m ? { seats: [], clock: m.describeHandoffClock() } : null;
      },

      retireYielded: async (unit) => {
        if (unit.scope === 'table') {
          const engine = cashEngine(unit);
          if (!engine) return;
          engine.fenceForEngineLeaseLoss('engine_handoff_yielded', false);
          await this.recoverDirectTableEngine(unit.key, engine, 'engine_handoff_yielded');
          this.noteHandoffTablesLeft([unit.key]);
        } else {
          const m = manager(unit);
          if (!m) return;
          const movedTables = m.getTableIds();
          m.fenceForTournamentLeaseLoss();
          const stopped = await this.stopTournamentManagerIfOwned(
            unit.key,
            m,
            'GameServer.rolling_handoff_retire_failed',
            false
          );
          if (!stopped) throw new Error(`rolling handoff could not stop manager ${unit.key}`);
          this.noteHandoffTablesLeft(movedTables);
        }
        this.rollingHandoff?.noteUnitLeft();
      },

      adopt: async (unit, generation) => {
        if (unit.scope === 'table') {
          for (let attempt = 0; attempt < 3; attempt++) {
            // A discovery admission already in flight claimed with its own
            // UUID and will be refused; let it settle, then ask with ours.
            const inFlight = this.directTableAdmissionOperations.get(unit.key);
            if (inFlight) await inFlight.catch(() => undefined);
            const current = this.tableEngines.get(unit.key);
            if (current) {
              return (
                current.isRunning() && current.getEngineLeaseAuthority()?.generation === generation
              );
            }
            this.directTableAdmissionLeaseGenerations.set(unit.key, generation);
            if (await this.ensureCashTableEngine(unit.key)) break;
          }
          const engine = this.tableEngines.get(unit.key);
          return (
            engine !== undefined &&
            engine.isRunning() &&
            engine.getEngineLeaseAuthority()?.generation === generation
          );
        }
        this.tournamentManagerAdmissionLeaseGenerations.set(unit.key, generation);
        await this.ensureTournamentManagerAdmission(
          unit.key,
          'resume',
          'rolling_handoff_adopt',
          this.lifecycleGeneration
        );
        const deadline = Date.now() + GameServer.ROLLING_HANDOFF_ADOPT_START_MS;
        for (;;) {
          const m = this.tournamentEngines.get(unit.key);
          if (m && m.isRunning() && m.getTournamentLeaseGeneration() === generation) return true;
          if (Date.now() >= deadline || !this.running) return false;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      },

      releaseArrivalHold: (unit) => {
        if (unit.scope === 'table') cashEngine(unit)?.setMaintenanceLock(false);
        // A unit dealt here again (a return) is served here again: clients a
        // relay had sent to the other engine reconnect to this one.
        const tables = unit.scope === 'table' ? [unit.key] : (manager(unit)?.getTableIds() ?? []);
        this.noteHandoffTablesArrived(tables);
      },

      holdsArrivalOf: (unit) => unit.scope === 'table',

      activeNonUnitWork: () => {
        const hosts = this.lightningRooms.activeHosts();
        return hosts > 0 ? `lightning_hosts:${hosts}` : null;
      },

      report: (error, context, extra) => reportError(error, context, extra),

      onRetired: (summary) => {
        console.log(
          `[RollingHandoff] instance ${summary.instanceId} owns nothing and is retired; ` +
            `successor ${summary.successor ?? 'none'}`
        );
        this.retireAfterHandoff();
      },
    };
  }

  /**
   * Get a table engine by ID (used by HTTP action endpoint)
   */
  getTableEngine(tableId: string): ServerTableEngine | undefined {
    return this.tableEngines.get(tableId);
  }

  /**
   * THE SMARTER HUD (2026-12-03, handlers/playerHud.ts): what the HUD read path may know about one live table,
   * from memory only: the ruleset in play, the tournament row's category fields, the user ids in the chairs and
   * this engine's hand count. A Lightning pool_session_id answers the hand that room is being shown now (lane
   * ENGINE-FIX): the ids of the players in that hand, its ruleset, and the hand's id to tell one hand from the
   * next. Null when this engine holds no such table, and for a Lightning room with no hand being dealt at this
   * moment.
   */
  playerHudTable(tableId: string): PlayerHudTableRecord | null {
    const engine = this.tableEngines.get(tableId);
    if (!engine) {
      const host = this.lightningRooms.hostForRoom(tableId);
      // the ruleset the hand is being dealt as: the host's own read-only answer (no card, stack or action is read)
      const variant = host?.handVariant;
      const handId = host?.currentHandId;
      if (!host || typeof variant !== 'string' || !variant || !handId) return null;
      return {
        variant,
        tournament: false,
        tournamentRow: null,
        seatedUserIds: host.participantIds(),
        handCount: 0,
        handId,
        // the club's HUD switch: a room is governed by its cluster's game (PlayerHudTableSwitch.ts)
        hudSwitchKey: host.clusterId || null,
        anonymous:
          host.isAnonymous === true ||
          (host as unknown as { rules?: { is_anonymous?: boolean } }).rules?.is_anonymous === true,
      };
    }
    const tournamentId = engine.getTournamentId();
    const manager = tournamentId ? this.tournamentEngines.get(tournamentId) : undefined;
    return {
      variant: engine.horseLedgerVariant(),
      tournament: engine.isTournament(),
      tournamentRow: manager?.getPlayerHudTournamentRow() ?? null,
      // the chairs that HOLD a seat: a busted tournament player not yet stood up is not one (ENGINE-GAMES)
      seatedUserIds: engine.playerHudSeatHolderIds(),
      handCount: engine.getHandCount(),
      // the club's HUD switch: the table's cash game or tournament when it has one, else the table (PlayerHudTableSwitch.ts)
      hudSwitchKey: engine.playerHudCashGameId() ?? engine.playerHudTournamentId() ?? tableId,
      anonymous: engine.playerHudIsAnonymous(),
    };
  }

  /**
   * THE SMARTER HUD: the category fields of a tournament this engine is running, by tournament id, from the
   * manager's loaded row (no IO). The HUD recorder classifies a tournament hand from it with the same function the
   * read path uses. Null when this engine holds no manager for it or its row is not loaded yet.
   */
  playerHudTournamentRow(tournamentId: string): PlayerHudTableRecord['tournamentRow'] {
    return this.tournamentEngines.get(tournamentId)?.getPlayerHudTournamentRow() ?? null;
  }

  /**
   * POST /action's engine: the table engine, or - when the id is a Lightning
   * pool_session_id - the seat proxy that routes to the hand being dealt in
   * that room (Lightning Phase 6). getTableEngine keeps its ServerTableEngine
   * type for its ~850 engine-only callers.
   */
  getActionEngine(tableId: string): ActionEngine | undefined {
    return this.tableEngines.get(tableId) ?? this.lightningRooms.actionEngineFor(tableId);
  }

  /** POST /preaction's engine: the table engine, or a Lightning room's seat proxy. */
  getPreActionEngine(tableId: string): ServerTableEngine | LightningSeatProxy | undefined {
    return this.tableEngines.get(tableId) ?? this.lightningRooms.actionEngineFor(tableId);
  }

  /** POST /timebank follows the same current-hand room authority as actions. */
  getTimeBankEngine(tableId: string): ServerTableEngine | LightningSeatProxy | undefined {
    return this.tableEngines.get(tableId) ?? this.lightningRooms.actionEngineFor(tableId);
  }

  /**
   * A Lightning room's anchor seat (Lightning Phase 6 remediation): leave and
   * add chips from a pool_session_id act on the seat the chips sit in. Null
   * for a real table id, for a room that is not the caller's, and when the
   * read fails (the caller then answers as for an unknown table).
   */
  async lightningAnchorFor(
    roomId: string,
    userId: string,
    opts?: { requireOpen?: boolean; requireCompletedHand?: boolean }
  ): Promise<{
    anchorTableId: string;
    seatNumber: number;
    occupancyId: string;
    completedHandOccupancyId?: string;
  } | null> {
    if (this.tableEngines.has(roomId)) return null;
    try {
      return await lightningAnchorSeat(roomId, userId, opts);
    } catch (err) {
      reportError(err, 'GameServer.lightning_anchor_lookup_failed');
      return null;
    }
  }

  /** Wake the existing matcher from the original acknowledged seat transition. */
  lightningSeatReady(clusterId: string): void {
    this.lightningSupervisor.admit(clusterId);
  }

  /** Is this id a table engine here, or a Lightning room this process serves? */
  hasTableOrLightningRoom(tableId: string): boolean {
    return this.tableEngines.has(tableId) || this.lightningRooms.isRoom(tableId);
  }

  /**
   * Synchronous identity proof for a TournamentManager about to mutate a
   * source table.  The engine object and the ownership classification must
   * agree; a recovery swaps the global object before it swaps the manager's
   * local map, and that post-await window may never authorize a seat move.
   */
  ownsTournamentTableEngine(tableId: string, engine: ServerTableEngine): boolean {
    return this.tableEngines.get(tableId) === engine && this.tournamentOwnedTables.has(tableId);
  }

  canCertifyTournamentTableAbsent(tournamentId: string, manager: object, tableId: string): boolean {
    return (
      this.tournamentEngines.get(tournamentId) === manager &&
      !this.tournamentManagerLeaseReleaseOperations.has(tournamentId) &&
      !this.tournamentManagerPendingLeaseReleases.has(tournamentId) &&
      (this.tournamentDiagnosticRetirements.get(tournamentId)?.size ?? 0) === 0 &&
      !this.tableEngines.has(tableId) &&
      !this.tournamentOwnedTables.has(tableId) &&
      !ServerTableEngine.hasProcessEngineForTable(tableId) &&
      this.tournamentRetirementCustody.admissionAllowed(tableId)
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
