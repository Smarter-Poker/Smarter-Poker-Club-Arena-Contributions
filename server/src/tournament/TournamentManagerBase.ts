import { startsFreshAfterDemandHold } from './demandHoldStarts.js';
import { DiamondTournamentPolicyClosedError } from '../services/cashTablePlayEligibility.js';
import { ELIMINATION_SWEEP_STUCK_MS } from './eliminationLock.js';
import { TournamentAbortBoundary, type AbortBoundaryRequest } from './TournamentAbortBoundary.js';
import { noteTerminalFinishClub } from './terminalSettlementRpc.js';
import type { SatelliteQualifierState } from './satelliteQualifierRpc.js';
import {
  observeSatelliteBoundaryProgress,
  type SatelliteBoundaryProgress,
} from './satelliteBoundaryRecovery.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import {
  claimHandContinuation,
  HandContinuationClaimFrozenError,
  claimLegacyRiverContinuation,
} from '../services/supabase/handContinuation.js';
import type { PrivateHandContinuation } from '../engine/PrivateHandContinuation.js';
import { channelHub } from '../hub/ChannelHub.js';
import {
  LifecycleDiagnostics,
  type LifecycleDetail,
  type LifecycleTransition,
} from '../services/LifecycleDiagnostics.js';

export interface TournamentDiagnosticSelection {
  tableIds?: readonly string[];
}

/** No more than limit iterator.next calls, including on a large registry. */
function boundedDiagnosticEntries<T>(values: Iterable<T>, limit: number): T[] {
  const iterator = values[Symbol.iterator]();
  const entries: T[] = [];
  for (let i = 0; i < limit; i++) {
    const next = iterator.next();
    if (next.done) break;
    entries.push(next.value);
  }
  return entries;
}
import {
  isPersistedUnlimitedMtt,
  isPersistedSpin,
  isPersistedSeatFirst,
  isFixedSngSatellite,
  readPersistedTournamentFormatContract,
  type TournamentFormatContract,
} from './tournamentEntryCapacity.js';
import {
  continueBookedSpinBlinds,
  playableSpinBlinds,
  readFundedSpinDraw,
  spinRuleManifest,
  type FundedSpinDraw,
} from './SpinDrawReceipt.js';
/**
 * TournamentManager, layer 1/3 — state, lifecycle, blinds, breaks.
 *
 * Split out of the 4,096-line `src/GameServer.ts` monolith on 2026-07-28
 * (engine audit D21 — god-class decomposition). Behavior is preserved
 * line-for-line: the only edits are module boundaries, `private` widened to
 * `protected` where a member is reached across the split, and `abstract`
 * declarations for the hooks each layer calls on the layer below.
 */

import nodeCrypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import type { F06OwnReservedReconcileOutcome } from '../engine/ServerTableEngineBase.js';
import { TableRestartBackoff } from '../engine/TableRestartBackoff.js';
import { supabase, resumeRetainedHandSubmission } from '../services/supabase.js';
import { RetainedHandSubmissionFrozenError } from '../services/supabase/handHistory.js';
import { INSTANCE_ID } from '../services/tableLease.js';
import { ChipRaceEngine } from '../engine/ChipRaceEngine.js';
import { TableBalancer } from '../engine/TableBalancer.js';
import {
  SPIN_REVEAL,
  spinRevealToDealMs,
  spinRevealTotalMs,
  spinPostRevealMs,
  SPIN_SEATS as SPEC_SPIN_SEATS,
  spinRakeRate,
  spinBlindsForLevel,
} from '../config/spinSpec.js';
import { describeError, reportError } from '../services/errorReporter.js';
import { SeatHeadsRefresher, isSeatBountyEvent } from './seatBountyHeads.js';
import { noteDiamondTournamentTableSkipped } from '../services/cashTablePlayEligibility.js';
import { IN_LIST_CHUNK, selectInChunks } from '../services/supabase/chunkedIn.js';
import { fetchAllRows } from '../services/supabase/pagination.js';
/**
 * THE TOURNAMENT CEILING IS THE DECK, NOT THE CASH SEAT LAW (2026-08-31).
 *
 * This line used to import `clampSeatsForVariant` from
 * `../config/tableSeating.js`. That module's own header says CASH GAMES ONLY —
 * "Nothing here may be applied to a table with a tournament_id" — and the
 * client copy carries Dan verbatim: "WHAT I GAVE YOU WAS FOR CASH GAMES ONLY,
 * YOU CAN NOT RUN IT TWO OR THREE TIMES IN A TOURNAMENT". The cash cap is
 * deliberately TIGHTER than the deck so Run It Twice still has three boards to
 * come out of (PLO6 dies at 7 seats: 52 - 6n >= 15 means n <= 6). Run It Twice
 * is hard-disabled on a tournament table — ServerTableEngineBase, `ritIsTournament`
 * forces `ritEnabled` false — so a tournament was paying that seat for a board
 * it can never be dealt.
 *
 * REUSED, not copied. `maxSeatsFor` is floor((deck - 5) / holeCards), which
 * already exists in exactly two places: here, and `maxSeatsTheDeckAllows` in
 * src/config/tableSeating.ts, which the browser bundle needs because it cannot
 * import from server/. A third copy of the formula would be a third thing to
 * keep in step; importing the engine's own module keeps the number the deal
 * path uses and the number the seating path uses the same by construction.
 */
import { maxSeatsFor as maxSeatsTheDeckAllows } from '../engine/VariantRules.js';
import { tableStateHub } from '../transport/TableStateHub.js';
import { acceleratedLevelMs } from './acceleratedLevels.js';
import { spinRevealWouldSkipABeat, spinRevealLag } from './spinRevealWindow.js';
import { SpinOverrunReporter, describeOverrun } from './spinOverrunReporter.js';
import { mayTakeSynchronizedBreak } from './breakEligibility.js';
import {
  capLevelToChipsInPlay,
  enforcePlayableBlindLevel,
  escalatedBlindLevel,
  lastPlayableIndex,
} from './blindEscalation.js';
import { observedStepRatio } from './blindLadder.js';
import { parsePayoutStructure } from './payoutStructure.js';
import { readTournamentPrizePool } from './tournamentPrizeContract.js';
import { readPlayedMttLaunchProof } from './playedMttLaunchRecovery.js';
import { secureRandomInt } from '../engine/CryptoRandom.js';
import {
  DEFAULT_TOP_BOUNTY_PERCENT,
  resolveMysteryBountyProfile,
} from '../config/mysteryBountySpec.js';
import { buildInventoryAtUnit, poolCentsFromNumeric } from './mysteryBountyPool.js';
import { shuffleChests } from './mysteryBountyDraw.js';
import {
  mysteryBountyThresholdPlayers,
  mysteryBountyThresholdReached,
  mysteryPoolCents,
  mysteryBountyFieldTooSmall,
  shouldActivateMysteryBounty,
  totalEntriesFromRows,
  type MysteryBountyActivationMode,
  type MysteryBountyStage,
} from './mysteryBountyActivation.js';
import {
  DIAMOND_UNIT_CENTS,
  tournamentUnitCents,
  type TournamentUnitClubRow,
} from './tournamentUnit.js';
import { applySpinDrawPatch } from './spinDrawSync.js';
import { proveSpinDrawWithParking } from './spinLaunchParking.js';
import { diamondSpinSettlementProven } from './diamondSpinLaunchProof.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import {
  tournamentFinishRefusalAlertsSuppressedTotal,
  eliminationSweepStepMs,
  classifyFinishRefusal,
  finishRefusalIsTransient,
  finishRefusalRetryDelayMs,
  type FinishRefusalReason,
} from '../observability/engineInstruments.js';
import {
  parsePlayedSpinLaunchRecoveryProof,
  type PlayedSpinLaunchRecoveryProof,
} from './playedSpinLaunchRecovery.js';
import { assignTournamentPlayerSeatAtomically } from './tournamentSeatAssignmentRpc.js';
import type { GameServer } from '../GameServer.js';
import {
  tournamentEliminationScheduler,
  diagnosticTableIds,
} from './TournamentEliminationScheduler.js';
import {
  TournamentLifecycleAbortedError,
  TournamentLifecycleEpoch,
  type TournamentLifecycleToken,
} from './TournamentLifecycleEpoch.js';
import { isMaintenanceFrozen, onMaintenanceThaw } from '../maintenance/freezeState.js';
import {
  bagTournamentStage,
  beginStageEnd,
  beginStageResume,
  completeStageResume,
  drawStageSeats,
  mayCarryMultiDayPlan,
  readMultiDayStagePlan,
  readNextLevelIndex,
  readStageEntitlements,
  readTableWatermarks,
  resumeTargetStage,
  runningStage,
  seatStageEntitlement,
  stageEndingAtLevel,
  stageSeatsPerTable,
  type MultiDayPlanRead,
  type StageFirstLevel,
  type StageRpcOutcome,
} from './multiDayStages.js';
import { horseAddOnRateFor, horseTakesAddOn } from '../services/FreeBuy.js';
import { refreshTournamentBrainContextAfterClockCommit } from '../services/TournamentBrainContext.js';
import { tournamentLeaseMonotonicNow } from '../services/tournamentLease.js';
import { registerTournamentManagerFenceHandler } from '../services/supabase/tournamentManagerFence.js';
import {
  bindTournamentDataAuthority,
  bindTournamentDataAuthorityMethods,
} from '../services/supabase/dataActorContext.js';
import {
  publicTournamentTableFormat,
  type PublicLiveTableFormat,
} from '../observability/liveTableFormat.js';
import { launchStacksMeetFundingFloor } from './tournamentLaunchStackProof.js';
import { isUuidShape } from '../lib/uuidShape.js';
import {
  AbandonedGenerationRefusedError,
  abandonedPermitGeneration,
  closeAbandonedGeneration,
  countAbandonedGenerationOutcome,
} from './abandonedGenerationDoor.js';
import { levelResumeRemainingMs } from './levelClockOutage.js';
import {
  successorDrainHeldOnlyByParkedTables,
  unprovedHandNeedsSuccessorGeneration,
  unretainedOriginalStopNeedsSuccessorGeneration,
} from './unprovedHandSuccessor.js';
import { throughCancellationLane } from './cancellationLane.js';
import { publishTournamentLevel } from './tournamentLevelRegistry.js';
import {
  firstDealWaves,
  tableOpenGate,
  type TableOpenGate,
  type TableOpenSlot,
} from './tableOpenWaves.js';

/**
 * What one ask of the abandoned-generation door came to.
 *
 * `decided` - the door answered: the permit is closed (now, or by an earlier
 * receipt this one replayed), so the tables can be read again.
 * `refused`  - the door named a rule that asking again cannot pass. This
 * manager does not ask about that generation twice.
 * `undecided`- no answer reached the door or came back from it (the
 * maintenance freeze outlasted the wait, a lane it would not hold, an
 * unreadable reply). NOT the same as `refused`, and not the same as
 * `decided`: it is the third outcome CLAUDE.md 10.86 rule 1 requires, and
 * folding it into either of the others is what left 526 tables wedged
 * through the 2026-09-25 cutover.
 */
type AbandonedGenerationAsk = 'decided' | 'refused' | 'undecided';

/** How many places this payout structure pays, whichever shape it arrived in. */
function countPaidPlaces(structure: unknown): number {
  if (Array.isArray(structure)) return structure.length;
  if (typeof structure === 'string') {
    try {
      const parsed = JSON.parse(structure);
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

interface TournamentEntryWindowResult {
  ok?: boolean;
  reason?: string;
  entry_closed?: boolean;
  window_mode?: 'levels' | 'minutes' | 'immediate';
  close_mode?: 'levels' | 'minutes' | 'immediate' | 'addon';
  retry_after_ms?: number | string | null;
  finalized?: boolean;
  finalization_deferred?: boolean;
  prize_pool?: number | string;
  payout_structure?: unknown;
  reprice_pending?: boolean;
}

interface TournamentLaunchBeginResult {
  format_contract?: unknown;
  ok?: boolean;
  claimed?: boolean;
  launch_id?: string;
  started_at?: string;
  replay?: boolean;
  completed?: boolean;
  status?: string;
  reason?: string;
  lease_generation?: string;
  launch_player_ids?: unknown;
}

interface TournamentLaunchClaim {
  formatContract: TournamentFormatContract;
  launchId: string;
  startedAtIso: string;
  completed: boolean;
  /**
   * The entries the database captured, under the tournament row lock, when
   * this launch receipt was first claimed. NULL means the receipt predates the
   * capture (or the database has not been upgraded): the launch keeps the
   * original exact full-roster proof.
   */
  launchPlayerIds: string[] | null;
}

const LAUNCH_COHORT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Absent/NULL -> null (strict legacy proof). Anything malformed -> undefined. */
export function readLaunchCohort(value: unknown): string[] | null | undefined {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return undefined;
  if (value.some((id) => typeof id !== 'string' || !LAUNCH_COHORT_UUID.test(id))) return undefined;
  const ids = value.map((id) => String(id).toLowerCase());
  return new Set(ids).size === ids.length ? ids : undefined;
}

interface TournamentLaunchCompleteResult {
  format_contract?: unknown;
  ok?: boolean;
  completed?: boolean;
  status?: string;
  started_at?: string;
  completed_at?: string;
  replay?: boolean;
  reason?: string;
  lease_generation?: string;
}

/**
 * The clause `captureDrainedF06Originals` last refused on, per manager; absent
 * after a capture that returned the originals. Kept beside the class, not on
 * it, so the capture's body reads exactly the terms the release guard walks.
 */
const drainedF06OriginalsRefusals = new WeakMap<TournamentManagerBase, string>();

/**
 * The guard the last seat-move release certificate refused on, per manager;
 * absent after a certificate that passed. Kept beside the class for the same
 * reason as the map above: the certificate's body reads exactly the terms the
 * stop diagnostic reports, and nothing else may write this.
 *
 * It is a DIAGNOSTIC, never authority. `resolveTournamentSeatMoveQuarantine`
 * still returns the boolean that decides; this only says which clause produced
 * it, because on 2026-09-25 three different clauses all reported themselves as
 * `retained an unresolved seat-move UUID` and two of them are not a UUID.
 */
const seatMoveQuarantineRefusals = new WeakMap<TournamentManagerBase, string>();

export interface SatelliteBoundaryBlocker {
  tableId: string;
  engine?: ServerTableEngine;
  original?: { permit_id: string; hand_number: string };
  wake: 'table_admission' | 'dealer_admission' | 'hand_completion' | 'original_custody_proof';
}

export abstract class TournamentManagerBase {
  protected tournamentId: string;
  protected gameServer: GameServer;
  /** Opaque database authority generation held for this manager's lifetime. */
  protected readonly tournamentLeaseGeneration: string | null;
  private tournamentLeaseProofDeadlineMonotonicMs: number | null;
  private tournamentLeaseExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  private tournamentLeaseAuthorityExpired = false;
  /** Removes this generation's database-fence stand-down registration. */
  private unregisterDatabaseFenceHandler: (() => void) | null = null;
  protected running: boolean = false;
  /**
   * Exact ownership of asynchronous manager work.
   *
   * A boolean cannot distinguish a stopped generation from a replacement that
   * has since set the same boolean true. Every start/resume and every delayed
   * callback is bound to one token; stop aborts it synchronously before any
   * teardown await can yield.
   */
  private readonly lifecycleEpoch = new TournamentLifecycleEpoch();
  private lifecycleOperation: Promise<void> | null = null;
  private teardownPromise: Promise<void> | null = null;
  /** The synchronous half of stop may be applied before the graceful table drain. */
  private stopFenceApplied = false;
  private f06RecoveryOwnership = false;
  private drainedF06Originals: readonly (readonly [string, ServerTableEngine])[] | null = null;

  /** Ownership for an existing disposition only. No gameplay lifecycle starts. */
  enterF06RecoveryOwnership(): void {
    if (
      this.running ||
      this.stopFenceApplied ||
      this.teardownPromise ||
      this.lifecycleOperation ||
      this.lifecycleJobs.size ||
      this.tableEngineStartJobs.size ||
      this.tableEngineRunJobs.size ||
      this.eliminationSchedulerJobs.size ||
      this.tableEngines.size !== 0 ||
      !this.tournamentLeaseGeneration ||
      !this.hasCurrentTournamentLeaseAuthority()
    )
      throw new Error('f06_recovery_owner_invalid');
    this.f06RecoveryOwnership = true;
    this.armTournamentLeaseExpiryTimer();
  }

  isF06RecoveryOwner(): boolean {
    return (
      this.f06RecoveryOwnership &&
      !this.stopFenceApplied &&
      this.hasCurrentTournamentLeaseAuthority()
    );
  }

  protected leaveCompletedF06RecoveryOwnership(): void {
    if (!this.isF06RecoveryOwner() || this.tableEngines.size !== 0)
      throw new Error('f06_recovery_completion_owner_changed');
    this.f06RecoveryOwnership = false;
  }

  /**
   * WHY THE STOPPED ORIGINALS CANNOT BE OFFERED FOR CUSTODY, or null when they
   * can. Every condition is the one `captureDrainedF06Originals` always
   * applied, in the same order, named on the way out (2026-09-25, see
   * drainedF06Custody.ts F06CustodyRefusal). The walk lives in the capture
   * and this reads its verdict, so the packet a capture returns and the reason
   * an operator reads can never disagree.
   */
  protected drainedF06OriginalsRefusal(): string | null {
    this.captureDrainedF06Originals();
    return drainedF06OriginalsRefusals.get(this) ?? null;
  }

  /**
   * Positive completion of every exact stop, not merely loss of a registry slot.
   *
   * Every term this reads is walked by name in the release guard's
   * `drainWitness` (tests/a-race-that-touched-nothing-names-it-and-waits.law),
   * which is why the refusal is recorded beside the class rather than on it:
   * the body must read exactly the terms the guard diagnoses, no more.
   */
  protected captureDrainedF06Originals(): readonly (readonly [string, ServerTableEngine])[] | null {
    const refuse = (reason: string): null => {
      drainedF06OriginalsRefusals.set(this, reason);
      return null;
    };
    const originals = this.drainedF06Originals;
    if (!originals) return refuse('engine_stops_not_all_fulfilled');
    if (!this.stopFenceApplied) return refuse('stop_fence_not_applied');
    if (!this.tournamentLeaseAuthorityExpired) return refuse('lease_authority_not_expired');
    if (this.running) return refuse('manager_running');
    if (this.teardownPromise) return refuse('teardown_in_flight');
    if (this.lifecycleOperation) return refuse('lifecycle_operation_in_flight');
    if (this.lifecycleJobs.size) return refuse('lifecycle_jobs_pending');
    if (this.tableEngineStartJobs.size) return refuse('engine_start_jobs_pending');
    if (this.tableEngineRunJobs.size) return refuse('engine_run_jobs_pending');
    if (this.eliminationSchedulerJobs.size) return refuse('elimination_jobs_pending');
    if (this.lifecycleTimeouts.size) return refuse('lifecycle_timeouts_armed');
    if (this.lifecycleIntervals.size) return refuse('lifecycle_intervals_armed');
    if (this.tableEngines.size !== originals.length) return refuse('engine_registry_changed');
    for (const [id, engine] of originals) {
      if (this.tableEngines.get(id) !== engine) return refuse('original_not_registered');
      if (engine.isRunning()) return refuse('engine_running');
      if (!engine.hasReleasedProcessOwnership()) return refuse('engine_process_ownership_held');
      if (engine.hasSettlementInFlight()) return refuse('engine_settlement_in_flight');
    }
    drainedF06OriginalsRefusals.delete(this);
    return originals;
  }

  /** Detach only an exact, physically drained terminal original. This reads
   * the same ownership maps the native absence guard requires in full. */
  protected captureCompletedF06CustodyBaseIdentity(
    expected: readonly (readonly [string, ServerTableEngine])[]
  ) {
    const originals = this.captureDrainedF06Originals();
    if (
      !originals ||
      originals.length !== expected.length ||
      !originals.every(([id, engine], i) => expected[i]?.[0] === id && expected[i]?.[1] === engine)
    )
      return null;
    const generation = this.getTournamentLeaseGeneration();
    if (!generation) return null;
    const byId = new Map(originals);
    const sourceIds = new Set<string>();
    const source = (id: string, engine: ServerTableEngine): boolean => {
      if (byId.get(id) !== engine) return false;
      sourceIds.add(id);
      return true;
    };
    for (const map of [
      this.tableEngines,
      this.stoppedDiagnosticOriginals,
      this.satelliteQualifierEngines,
    ])
      for (const [id, engine] of map) if (!source(id, engine)) return null;
    for (const [id, engine] of originals) if (!source(id, engine)) return null;
    const identities = [];
    for (const [tableId, engine] of originals) {
      const physical = engine.captureDrainedF06Identity(tableId, this.tournamentId, generation);
      if (!physical) return null;
      identities.push({
        tableId,
        engineId: physical.engine_id,
        lifecycle: physical.lifecycle,
        allocationEpoch: physical.allocation_epoch,
        diagnostic: engine.getLifecycleDiagnosticSnapshot(),
      });
    }
    return {
      sourceTableIds: [...sourceIds].sort(),
      originals: identities,
      managerDiagnostic: this.getLifecycleDiagnosticSnapshot(),
    };
  }

  /** Manager callbacks are stopped while its lease remains live for hand drain. */
  private shutdownDrainFenceApplied = false;
  private readonly lifecycleTimeouts = new Set<ReturnType<typeof setTimeout>>();
  private readonly lifecycleIntervals = new Set<ReturnType<typeof setInterval>>();
  /** Async work launched by lifecycle timers or table-engine starts. */
  private readonly lifecycleJobs = new Set<Promise<unknown>>();
  /** Starts must settle before start/resume may advertise admission complete. */
  private readonly tableEngineStartJobs = new Set<Promise<void>>();
  /** Full start loops may wait for players; stop engines before draining these. */
  private readonly tableEngineRunJobs = new Set<Promise<void>>();
  /** One live teardown/replacement operation per exact dealer generation. */
  private readonly tableEngineRecoveries = new WeakMap<ServerTableEngine, Promise<void>>();
  /** One causally-triggered retry per durable table; healthy tables arm none. */
  private readonly tableEngineRecoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The exact dead generation each booked retry names (null: a missing table to re-admit). */
  private readonly tableEngineRecoveryExpected = new Map<string, ServerTableEngine | null>();
  private readonly tableEngineRecoveryAttempts = new Map<string, number>();
  /**
   * Each table's failure streak. NOT the attempt map above: that map's keys
   * mean "a replacement is in flight" to the hand-for-hand roster and the
   * stage-end gate, so it must empty when a replacement is ready - and its
   * emptying at ready is exactly what made a table that died after ready
   * retry every 250 ms for 37 minutes on 2026-10-13. The wait lives here and
   * ends only on proof (engine/TableRestartBackoff.ts). Created on first use
   * so a minimal test harness needs no setup.
   */
  private tableRestartBackoffStore?: TableRestartBackoff;
  private get tableRestartBackoff(): TableRestartBackoff {
    return (this.tableRestartBackoffStore ??= new TableRestartBackoff());
  }
  /**
   * A TABLE THE MANAGER CANNOT ADMIT IS A STALLED TABLE (2026-10-03).
   *
   * When each table whose engine this manager is still trying to bring back
   * first failed. Set by the first recovery a table needs, cleared only when
   * an engine for it reports ready (or the manager retires).
   *
   * /health counted stalls only from registered table engines. A table whose
   * F06 admission is refused gets an engine for about one second every 15 s
   * - created, refused, stopped, "Dealt 0 hands" - so between retries it has
   * no engine at all and is in no stall list, gauge or verdict. Heads-up SNG
   * b290375a sat RUNNING with two real players and 0 hands for 6.5 hours
   * (refused F06_ABANDONED_CARDS_WITHOUT_SNAPSHOT at every ask) while /health
   * reported stalledTableCount 0. GameServer reads this to count it.
   */
  private readonly tableAdmissionFailingSince = new Map<string, number>();
  /**
   * A TABLE THAT CANNOT START SAYS WHY, WHERE AN OPERATOR CAN READ IT
   * (2026-10-15). The 6:00 AM Freeroll a38b88a9 sat RUNNING with 58 seated
   * players and no hand for 35 hours. Every one of its 8 tables was refused
   * `retained_hand_submission_pending: successor_financial_claim_spent` every
   * fifteen seconds, and that sentence only ever reached this process's
   * console. /health named the tables as failing admission but not the reason,
   * and nothing paged. The last refusal is kept per table, and a table failing
   * for TABLE_ADMISSION_PAGE_AFTER_MS raises one critical financial alert per
   * table (deduplicated on the table id) carrying it, refreshed no more often
   * than TABLE_ADMISSION_PAGE_EVERY_MS. Identification only: nothing is
   * retried, rebuilt or restarted because of it.
   */
  private readonly tableAdmissionLastRefusal = new Map<string, string>();
  private tableAdmissionPolicyClosure = new Map<string, true>();
  private readonly tableAdmissionPagedAt = new Map<string, number>();
  /**
   * A STALLED TABLE PAGES ITS REAL REFUSAL, AND A REPEATED REFUSAL READS AS
   * STUCK (2026-10-25).
   *
   * Union PKO Afternoon 12135e5b, Table 13 (3e3d1587): every re-admission of
   * its park from 19:53 to 23:39 UTC was refused
   * F06_MOVEMENT_WHOLE_ROSTER_REQUIRED, but the one page (20:06) read "Last
   * refusal: F06 manager authority unavailable" - a transient retry that had
   * overwritten the real code - and its 30-minute refreshes changed nothing,
   * because the dedupe door returns the open row untouched. 30 of the 53 pages
   * of the previous seven days read "Last refusal: unknown": the table was
   * killed and rebuilt, and the kill reason was never named.
   *
   * So the coded refusal (an UPPER_SNAKE database code) is kept as the table's
   * streak, a refusal without a code never replaces it, identical refusals are
   * counted with their first and last time, the recovery reason is kept for a
   * table that met no refusal, and each refresh rewrites the one open alert
   * with the current streak. Identification only, like the rest of this.
   */
  private readonly tableAdmissionRefusalStreak = new Map<
    string,
    { code: string; coded: boolean; count: number; firstAt: number; lastAt: number }
  >();
  private readonly tableAdmissionRecoveryReason = new Map<string, string>();
  private readonly tableAdmissionPagedCode = new Map<string, string | null>();
  static readonly TABLE_ADMISSION_PAGE_AFTER_MS = 10 * 60_000;
  static readonly TABLE_ADMISSION_PAGE_EVERY_MS = 30 * 60_000;
  /** Scheduler runs are separate because a finish can initiate stop from inside one. */
  private readonly eliminationSchedulerJobs = new Set<Promise<void>>();
  private readonly managerLifecycleDiagnostics = new LifecycleDiagnostics();
  private readonly schedulerDiagnosticIds = new WeakMap<Promise<void>, string>();
  private readonly stoppedDiagnosticOriginals = new Map<string, ServerTableEngine>();
  private stoppedDiagnosticOriginalsCaptured = false;
  private stoppedDiagnosticOriginalCount = 0;
  private managerDiagnosticWriteFailures = 0;

  private recordManagerDiagnostic(event: LifecycleTransition, detail: LifecycleDetail = {}): void {
    try {
      this.managerLifecycleDiagnostics.record(event, detail);
    } catch {
      this.managerDiagnosticWriteFailures++;
    }
  }
  private leaseReleaseDiagnostic: Readonly<{
    diagnosticOnly: true;
    managerInstanceId: string;
    tournamentId: string;
    leaseGeneration: string;
    observedAtMs: number;
    status: 'confirmed' | 'uncertain' | 'unknown';
    attempts: number | null;
    releasedCount: number | null;
  }> | null = null;

  /** Retain this exact object before release awaits; never look up a replacement. */
  captureLeaseReleaseDiagnosticObserver(tournamentId: string, leaseGeneration: string) {
    if (tournamentId !== this.tournamentId || leaseGeneration !== this.tournamentLeaseGeneration) {
      return null;
    }
    const managerInstanceId = this.managerLifecycleDiagnostics.instanceId;
    return (outcome: unknown) => {
      if (leaseGeneration !== this.tournamentLeaseGeneration) return null;
      const result =
        outcome && typeof outcome === 'object' ? (outcome as Record<string, unknown>) : {};
      const attempts =
        typeof result.attempts === 'number' &&
        Number.isSafeInteger(result.attempts) &&
        result.attempts >= 0 &&
        result.attempts <= 2
          ? result.attempts
          : null;
      // This observer is for one exact claim. Never allocate a batch deletion
      // count to an individual manager or retain raw RPC details/errors.
      const releasedCount =
        result.releasedCount === 0 || result.releasedCount === 1 ? result.releasedCount : null;
      const status =
        attempts === null
          ? 'unknown'
          : result.status === 'confirmed' && releasedCount !== null && attempts > 0
            ? 'confirmed'
            : result.status === 'uncertain'
              ? 'uncertain'
              : 'unknown';
      this.leaseReleaseDiagnostic = Object.freeze({
        diagnosticOnly: true as const,
        managerInstanceId,
        tournamentId,
        leaseGeneration,
        observedAtMs: Date.now(),
        status,
        attempts,
        releasedCount: status === 'confirmed' ? releasedCount : null,
      });
      this.managerLifecycleDiagnostics.record('lease_release_observed', {
        attempt: attempts ?? undefined,
        leaseStatus: status,
        releasedCount: this.leaseReleaseDiagnostic.releasedCount,
      });
      return this.leaseReleaseDiagnostic;
    };
  }

  getLeaseReleaseDiagnosticSnapshot() {
    return Object.freeze({
      ...this.managerLifecycleDiagnostics.snapshot(),
      leaseRelease: this.leaseReleaseDiagnostic ?? ('unobserved-owner-boundary' as const),
    });
  }

  /** Synchronous local observation; unavailable originals are never replacements. */
  getLifecycleDiagnosticSnapshot(selection: TournamentDiagnosticSelection = {}) {
    const requestedTableIds = diagnosticTableIds(selection);
    const retained = this.stoppedDiagnosticOriginalsCaptured;
    const originals = retained ? this.stoppedDiagnosticOriginals : this.tableEngines;
    const count = retained ? this.stoppedDiagnosticOriginalCount : this.tableEngines.size;
    const tableIds = requestedTableIds
      ? [...requestedTableIds]
      : boundedDiagnosticEntries(originals.keys(), 8);
    const selected = tableIds.map((tableId) => {
      const engine = originals.get(tableId);
      let snapshot: ReturnType<ServerTableEngine['getLifecycleDiagnosticSnapshot']> | null = null;
      let physicalIdentityRefusal: string | null = 'unavailable';
      let claimedBoundary: boolean | null = null;
      let retainedPermit: Readonly<{
        status: 'retained' | 'none' | 'unavailable';
        phase: string | null;
      }> = Object.freeze({ status: 'unavailable', phase: null });
      if (engine) {
        try {
          snapshot = engine.getLifecycleDiagnosticSnapshot();
        } catch {
          /* unknown */
        }
        try {
          const generation = this.tournamentLeaseGeneration;
          physicalIdentityRefusal = generation
            ? engine.drainedF06IdentityRefusal(tableId, this.tournamentId, generation)
            : 'lease_generation_unknown';
        } catch {
          /* unknown remains unavailable; no physical proof is synthesized */
        }
        // These existing getters inspect only this exact local original.
        // Never invoke an authority check, RPC, recovery or release here.
        try {
          const claimed = engine.hasClaimedTournamentMoveBoundary();
          if (typeof claimed === 'boolean') claimedBoundary = claimed;
        } catch {
          /* unavailable is not an unclaimed boundary */
        }
        try {
          const permit = engine.getF06RetainedPermit();
          if (permit === null) {
            retainedPermit = Object.freeze({ status: 'none', phase: null });
          } else if (
            permit &&
            ['new', 'reserved', 'unknown', 'attempted', 'terminated', 'number_refused'].includes(
              permit.phase
            )
          ) {
            // The binding contains custody identifiers; the phase is enough
            // to distinguish this refusal and never exports that binding.
            retainedPermit = Object.freeze({ status: 'retained', phase: permit.phase });
          }
        } catch {
          /* unavailable is not an absent permit */
        }
      }
      return Object.freeze({
        tableId,
        availability: snapshot ? ('observed' as const) : ('unavailable' as const),
        engine: snapshot,
        physicalIdentityRefusal,
        movement: Object.freeze({ claimedBoundary, retainedPermit }),
        session: null,
        sessionCoverage: 'unavailable_on_selected_base' as const,
      });
    });
    const returned = selected.filter((entry) => entry.engine !== null).length;
    return Object.freeze({
      ...this.managerLifecycleDiagnostics.snapshot(),
      diagnosticWriteFailures: this.managerDiagnosticWriteFailures,
      tournamentId: this.tournamentId,
      leaseGeneration: this.tournamentLeaseGeneration,
      proofDeadlineMonotonicMs: this.tournamentLeaseProofDeadlineMonotonicMs,
      observedMonotonicMs: tournamentLeaseMonotonicNow(),
      authorityExpired: this.tournamentLeaseAuthorityExpired,
      stopPending: this.teardownPromise !== null,
      schedulerPendingCount: this.eliminationSchedulerJobs.size,
      seatMoveQuarantineRefusal: this.seatMoveQuarantineRefusal(),
      absentSeatMoveRefusalMeans: 'unobserved_or_cleared' as const,
      lifecyclePendingCount: this.lifecycleJobs.size,
      schedulerRecent: Object.freeze(
        boundedDiagnosticEntries(this.eliminationSchedulerJobs, 32).map((job) =>
          Object.freeze({ operationId: this.schedulerDiagnosticIds.get(job) ?? null })
        )
      ),
      schedulerListTruncated: this.eliminationSchedulerJobs.size > 32,
      originals: Object.freeze(selected),
      originalSelection: retained ? ('retained-stop' as const) : ('current-live' as const),
      originalsCount: count,
      retainedOriginalCount: originals.size,
      originalsReturned: returned,
      originalsOmitted: Math.max(0, count - returned),
      selectionMissingCount: selected.length - returned,
      originalsTruncated: count > returned,
      missingMeans: 'unknown' as const,
      leaseRelease: this.getLeaseReleaseDiagnosticSnapshot().leaseRelease,
    });
  }

  protected blindTimer: NodeJS.Timeout | null = null;
  /** Removes this manager from the one process-wide elimination scheduler. */
  protected eliminationSchedulerUnregister: (() => void) | null = null;
  /** Current admitted sweep signal, visible to long mutating helper loops. */
  protected eliminationSweepSignal: AbortSignal | null = null;
  /** Cooperative wall-clock deadline for one admitted unit of sweep work. */
  protected eliminationSweepDeadlineAt = 0;
  /** A durable unanimous-vote event bypasses the defensive 10s vote throttle. */
  protected forceFinalTableDealCheck = false;
  /**
   * Exact durable browser-action rows admitted but not yet fully executed.
   * PostgreSQL identity allocation is not commit ordered, so a scalar high
   * water mark can acknowledge an older id that committed after the snapshot.
   */
  protected readonly pendingManagerWakes = new Map<number, string>();
  protected tableEngines: Map<string, ServerTableEngine> = new Map();
  protected currentLevel: number = 0;
  // Add-on period
  protected addOnPeriodTriggered: boolean = false;
  /** Prevent two async level/hand edges from opening the same persisted window. */
  protected addOnPeriodOpening: boolean = false;
  /** Current hands drain before a paid event starts its full stopped offer minute. */
  private addOnDrainPending = false;
  private addOnClosingDrainOpening = false;
  /** One close check for the persisted window; re-arming replaces the old one. */
  private addOnPeriodEndTimer: NodeJS.Timeout | null = null;
  /** Bounded delivery retry for the shifted deadline after maintenance thaw. */
  private addOnResumeBroadcastRetryTimer: NodeJS.Timeout | null = null;
  private addOnResumeBroadcastRetryAttempts = 0;
  /** Durable add-on break timers are reconstructed from addon_period_ends_at. */
  private addOnBreakStartTimer: NodeJS.Timeout | null = null;
  private addOnBreakEndTimer: NodeJS.Timeout | null = null;
  private addOnBreakActive = false;
  /** Durable end inherited by replacement dealers while the add-on break is active. */
  private addOnBreakEndsAtMs = 0;
  /** The add-on may own the level clock even when hand-for-hand owns dealer pause. */
  private addOnBreakOwnsLevelClock = false;
  private addOnBreakOwnsPause = false;
  /** The add-on drain stopped the level clock before its break began. See holdLevelClockForAddOnDrain. */
  private addOnDrainHoldsLevelClock = false;
  /** Bounded, no-money replay of a committed add-on's operational tail. */
  private addOnFinalTailReplayTimer: NodeJS.Timeout | null = null;
  private addOnFinalTailReplayAttempts = 0;
  /** Prevent a level edge and the wall-clock timer from finalizing together. */
  private addOnPeriodFinalizing: boolean = false;
  /**
   * When the add-on was last offered to the field. The window is offered
   * REPEATEDLY, not once, so a player who was between seats at the moment it
   * opened still gets theirs -- see tryTournamentAddOns.
   */
  protected lastAddOnOfferAt: number = 0;
  /** What the last add-on offer pass did: offers answered, and whether horses
   * remain unoffered. Read by the head-of-admission loop (2026-10-25). */
  protected lastAddOnOfferPass: { offered: number; more: boolean } = { offered: 0, more: false };
  /** Preserve the pre-scheduler add-on retry cadence without per-manager timers. */
  static readonly ADD_ON_RETRY_MS = 20_000;
  /** Poll an enabled deal only after this manager has confirmed one final table. */
  static readonly FINAL_TABLE_DEAL_POLL_MS = 10_000;
  /** Preserve fast recovery while a known zero-stack player is unresolved. */
  static readonly UNRESOLVED_BUST_RETRY_MS = 5_000;
  /**
   * A field with an elimination that carries no durable sequence cannot name
   * its final bust, and it does not change by being asked again: only a
   * recovery that restores or sequences those rows changes it. Re-check it
   * once a minute rather than every UNRESOLVED_BUST_RETRY_MS.
   */
  static readonly UNSEQUENCED_WITNESS_RETRY_MS = 60_000;

  /**
   * WHY A REFUSED FINISH STOPPED ASKING EVERY FIVE SECONDS (2026-09-18)
   *
   * `releaseFinishGuard` hands a definitively refused finish back to the
   * scheduler after UNRESOLVED_BUST_RETRY_MS, which is five seconds. That is
   * right for a deadlock victim or a statement timeout, and it is what the
   * 2026-09-09 law meant by "a refused finish asks for another pass".
   *
   * It is wrong for a refusal that is a rule. Measured on production at 03:46
   * UTC on 2026-09-18: the elimination scheduler held 652 queued tournaments
   * against four slots with its oldest wait at 469 seconds, because 547
   * decided tournaments were asking, every five seconds, a question the
   * database had already answered 1,462 times with
   * tournament_fee_sources_require_reconciliation. Healthy tournaments waited
   * nearly eight minutes behind them for an elimination to be recorded. Every
   * one of those passes also raised its own critical money alert; 3,076 were
   * open and unread.
   *
   * These two fields are the whole correction. The refusal stays eligible for
   * a corrected retry. It stops re-asking on a five-second clock, and it tells
   * an operator the same thing once instead of once a pass.
   */
  private finishRefusalStreak = 0;
  private lastFinishRefusalReason: FinishRefusalReason | null = null;
  /**
   * When the retry this manager asked for after its last proven refusal is
   * due (epoch ms), or null when no refusal is outstanding. Read by
   * awaitsItsOwnFinishRetry; set beside the streak in noteFinishRefusal.
   */
  private finishRefusalRetryDueAtMs: number | null = null;

  /**
   * A TRANSIENT REFUSAL IS NEWS ONLY WHEN IT STOPS BEING TRANSIENT (2026-10-01).
   *
   * `TRANSIENT_FINISH_REFUSALS` (deadlock, timeout) are, by this file's own
   * definition, the database saying "not now": the same call succeeds on the
   * next pass. A critical money alert on the FIRST one therefore measures
   * finish-lane contention, not an unpaid finish. Measured 2026-09-26 to
   * 2026-10-01: 342 of 342 settled tournaments with an open
   * `Tournament.atomic_finish_refused` alert (333 timeout, 7 deadlock, 2 other)
   * are COMPLETED with an immutable terminal receipt; the lane refused each
   * one once (55P03 on the single platform finish lane, 8 s lock_timeout) and
   * the next admission paid it in full. 23 open drift incidents and 347 open
   * criticals were this, and not one named money that was owed.
   *
   * A transient refusal is alerted when this tournament has reported the
   * SAME transient reason this many times running - the lane is then wedged,
   * not busy - and the streak is written into the alert. A rule refusal
   * (fee reconciliation, prize set, attribution) is alerted on the first
   * report exactly as before: asking again cannot clear it, so the first one
   * is the news. Every refusal of every kind is still counted on
   * `poker_tournament_finish_refusals_total{reason}`.
   */
  static readonly TRANSIENT_FINISH_REFUSAL_ALERT_STREAK = 3;

  /**
   * Record a proven refusal and answer whether this is news: a reason this
   * tournament has not already reported. An unproven (unknown-outcome) failure
   * is always news, because it is never repeated on a clock.
   */
  protected noteFinishRefusal(provenRefusal: boolean, error: unknown): boolean {
    if (!provenRefusal) return true;
    const reason = classifyFinishRefusal(error instanceof Error ? error.message : String(error));
    if (reason === this.lastFinishRefusalReason) {
      this.finishRefusalStreak += 1;
    } else {
      this.lastFinishRefusalReason = reason;
      this.finishRefusalStreak = 1;
    }
    // The same delay releaseFinishGuard and the finish-stage re-arm hand the
    // scheduler, computed from the streak just recorded.
    this.finishRefusalRetryDueAtMs = Date.now() + this.finishRetryDelayMs();
    if (finishRefusalIsTransient(reason)) {
      // News exactly once: on the pass the streak reaches the threshold.
      return (
        this.finishRefusalStreak === TournamentManagerBase.TRANSIENT_FINISH_REFUSAL_ALERT_STREAK
      );
    }
    return this.finishRefusalStreak === 1;
  }

  /** How many times running this tournament has reported its current refusal reason. */
  protected get currentFinishRefusalStreak(): number {
    return this.finishRefusalStreak;
  }

  /** The delay releaseFinishGuard hands the scheduler for the next pass. */
  protected finishRetryDelayMs(): number {
    const base = TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS;
    const reason = this.lastFinishRefusalReason;
    if (!reason || this.finishRefusalStreak < 1) return base;
    return finishRefusalRetryDelayMs(reason, this.finishRefusalStreak, base);
  }

  /** A committed settlement ends the streak, so the next refusal is news. */
  protected clearFinishRefusalStreak(): void {
    this.finishRefusalStreak = 0;
    this.lastFinishRefusalReason = null;
    this.finishRefusalRetryDueAtMs = null;
  }

  /**
   * A REFUSED FINISH OWNS ITS OWN NEXT ASK (2026-10-07).
   *
   * True while this manager's last finish was definitively refused and the
   * retry it asked for after that refusal is not yet due. The finish is then
   * not stalled and not forgotten: it holds a pending wake on the scheduler at
   * the refusal's own delay (finishRetryDelayMs), and asking it sooner can
   * only return the same refusal.
   *
   * The decided-event recoveries in GameServer (STALLED DECIDED-BUT-RUNNING
   * every discovery pass, and the seat-first finish sweep) exist for a finish
   * that never ran. They woke these managers through the scheduler's wake(),
   * whose delay is zero, and the scheduler keeps the EARLIEST pending wake, so
   * every pass pulled the backed-off retry forward to now. Measured
   * 2026-10-07 13:15 UTC: four Spins (87f6d0ee, 9d4067ab, a19b10fe, a6ae23f9)
   * were each asked fn_complete_tournament_terminal every ~10.6 s, one
   * discovery pass, the four calls 110 ms apart (DECIDED_RECOVERY_STAGGER_MS),
   * while their own backoff stood at its 15-minute cap.
   *
   * Once the due time passes this answers false again, so a retry that was
   * somehow lost is still recovered by the next pass.
   */
  awaitsItsOwnFinishRetry(nowMs: number = Date.now()): boolean {
    if (this.lastFinishRefusalReason === null || this.finishRefusalStreak < 1) return false;
    const due = this.finishRefusalRetryDueAtMs;
    return due !== null && Number.isFinite(due) && nowMs < due;
  }

  /**
   * Raise a refusal's critical alert the first time this tournament reports
   * this reason, and count the repeats instead of sending them.
   */
  protected async alertFinishRefusalOnce(
    isNew: boolean,
    severity: Parameters<typeof raiseFinancialAlert>[0],
    source: string,
    message: string,
    context: Record<string, unknown> = {}
  ): Promise<void> {
    if (isNew) {
      // THE SUBJECT KEY, AND THE REASON, BOTH GO WITH IT (2026-09-25).
      //
      // `isNew` above is in-memory state on THIS manager: one slot holding the
      // last reason. It cannot survive a process restart, and two reasons that
      // alternate are each "new" every time they come round, so it throttles a
      // tight loop and nothing slower. That left 15,426 unresolved criticals on
      // 1,003 tournaments that had all since completed and paid in full.
      //
      // The durable guard is in the database and keys on the subject, so the
      // key names the tournament AND the reason: a genuinely different refusal
      // still gets its own open alert, and the same one stops re-reporting
      // whatever this process happens to remember.
      //
      // The reason also goes into the context. 14,388 of those 15,426 rows
      // carried no error and no error_name at all - a critical money alert
      // asserting `proven_refusal: true` while recording nothing about what
      // was refused. See CLAUDE.md 10.86 rule 1.
      const reasonForKey = this.lastFinishRefusalReason;
      const subject = context.tournament_id ?? this.tournamentId;
      await raiseFinancialAlert(
        severity,
        source,
        message,
        reasonForKey
          ? { ...context, refusal_reason: reasonForKey, refusal_streak: this.finishRefusalStreak }
          : context,
        `${String(subject)}:${reasonForKey ?? 'unknown'}`,
        String(subject)
      );
      return;
    }
    const reason = this.lastFinishRefusalReason;
    if (reason) tournamentFinishRefusalAlertsSuppressedTotal.inc(1, { reason });
  }
  /**
   * How many times in a row the knockout door may refuse the SAME player
   * before the bust pass records the rest of the field without them.
   *
   * Two refusals is a transient: a CAS miss or an evidence defer clears in
   * seconds and retrying in hand order costs nothing. A third is a standing
   * refusal, and waiting on it froze seven events for up to eighteen hours on
   * 2026-09-10, each holding escrow no player could be given. Three at the
   * five-second unresolved-bust cadence is about fifteen seconds of patience
   * before the event is allowed to carry on without that one bust.
   */
  static readonly BUST_REFUSAL_SKIP_AFTER = 3;
  /** Re-check only a tournament whose balancer proved work remains. */
  static readonly BALANCE_REDRIVE_MS = 5_000;
  /**
   * One admitted scheduler job may finish at most this many per-player/table
   * mutations before yielding its physical slot and urgently requeueing the
   * continuation. This is a work budget, not a timeout: the live promise is
   * never released while it is still mutating.
   */
  static readonly SWEEP_MUTATION_BATCH_SIZE = 20;
  /** Yield before one tournament can monopolize a physical scheduler slot. */
  static readonly SWEEP_WORK_BUDGET_MS = 5_000;
  /**
   * A SWEEP THAT CANNOT AFFORD ITS FIRST MUTATION NEVER MAKES ONE (2026-09-10).
   *
   * The work budget above is spent by the READS that prepare a bust batch -
   * the zero-stack roster read, two field counts, the chunked knockout-order
   * lookup, the taken-places list, the unplaced count - before the first
   * elimination is attempted. Every mutation then asks
   * `eliminationMutationAllowed()`, which is false once the budget is gone, so
   * `eliminatePlayer` refuses silently, the assignment pass aborts, the wake is
   * never acknowledged, and the next sweep repeats the same reads on the same
   * backlog. The bigger the backlog, the more certain the starvation - a
   * livelock that hits exactly the events that most need the sweep.
   *
   * Measured 2026-09-10, engine up 2h: 1,973 sweeps of 16,781 (11.8%) ran past
   * the 5s budget, ~16.4 per minute, against ~15 tournaments that had recorded
   * no elimination for up to 100 minutes while holding 249, 310 and 163 busted
   * players. The knockout door accepted those eliminations when probed
   * directly; nothing was ever asking it.
   *
   * The first answer (2026-09-10) was a grace: a sweep that reached its
   * mutation phase with nothing done could extend its deadline once, by one
   * budget, to buy at least one committed finish, and it yielded the moment
   * it had committed anything. That was measured to be one finish per
   * admission, and one finish per admission is not enough.
   *
   * THE BATCH THE SWEEP PREPARED IS THE BATCH IT RECORDS (2026-09-27). Read on
   * production at 22:44 UTC: the process-wide elimination scheduler had 317
   * managers registered, 275 queued, all four slots busy and an oldest wait of
   * 333 s, so a large MTT was admitted about every six minutes; inside each
   * admission the reads spent the budget, the grace bought exactly one
   * `Eliminated:` line, and three freerolls (341, 347 and 309 entrants)
   * accumulated 213, 96 and 100 busted players still `status='playing'` at 0
   * chips. Every one of those rows holds its roster chair, so the balancer
   * could place nobody, no table was ever consolidated, and all 110 open tables
   * of those events drained to one player each and stopped dealing.
   *
   * So the clock now decides only whether a pass may START recording. Once the
   * reads are paid for and the pass holds its prepared, ordered batch (bounded
   * by SWEEP_MUTATION_BATCH_SIZE), the batch is recorded whole: the deadline
   * cannot refuse a bust that is already in flight, nor the busts queued behind
   * it in the same batch. The yield to other tournaments happens after the
   * batch, which is what the batch size has always bounded. The batch window
   * is opened by the bust assignment pass alone (`openEliminationMutationBatch`),
   * closed with it, never carried between sweeps, and never widens any other
   * stage: a slow balance read or a finish attempt still answers to the budget.
   */
  private eliminationMutationBatchOpen = false;
  /** Horses already offered the current add-on window in this process. */
  protected addOnAttemptedHorseIds = new Set<string>();
  /** Round-robin cursor keeps one transient refusal from starving the field. */
  protected addOnBatchCursor: string | null = null;
  protected pendingAddOnPeriod: boolean = false;
  // Hand-for-hand bubble
  protected handForHandActive: boolean = false;
  protected handForHandAnnounced: boolean = false;
  /** Stable table membership for the active barrier, including a recovering id. */
  private readonly handForHandTableIds = new Set<string>();
  /**
   * Latch so an unusable payout_structure is reported once per tournament
   * rather than on every elimination sweep. The condition is a stored column,
   * not a transient read, so it is true on every pass until somebody fixes it.
   */
  protected payoutStructureUnreadableReported: boolean = false;
  // Final table detection
  protected isFinalTable: boolean = false;
  // Synchronized break state
  protected onBreak: boolean = false;
  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  MULTI-DAY: THE STAGE-END PAUSE IS A FOURTH, INDEPENDENT AUTHORITY
   *  (R5 engine, 2026-09-24; MULTI-DAY-DESIGN.md section 6)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * `multiDayPlan` is null until this manager has asked, `none` for every
   * event that is not a sealed multi-day plan with the capability available
   * (which is every event today, and the engine then behaves exactly as it
   * did before this existed), `unknown` when the question could not be
   * answered, and `active` with the stage rows it read.
   *
   * `stageEndPause` is set only AFTER fn_begin_stage_end committed the day-end
   * intent, so a restart always finds the intent it is holding for. It is
   * independent of `onBreak`, the add-on break and hand-for-hand (CLAUDE.md 13
   * invariant 2: whoever paused resumes): none of their resume paths may lift
   * it, and nothing lifts it at all - the bag ends the day and this manager.
   */
  protected multiDayPlan: MultiDayPlanRead | null = null;
  protected stageEndPause: { stageNo: number; endedLevel: number } | null = null;
  /** One bag attempt at a time; set until its answer is handled. */
  private stageBagInFlight = false;
  /** The bag committed: this manager's day is over. */
  private stageBagCommitted = false;
  /** A refusal this manager will not retry by itself (recovery required). */
  private stageBagHeldReason: string | null = null;
  /** Consecutive "the felt is not at rest yet" refusals, bounded. */
  private stageBagRedrives = 0;
  /** The one thaw subscription a frozen bag waits on. */
  private stageThawUnsubscribe: (() => void) | null = null;
  /** A frozen refusal answered after the local freeze already lifted. */
  private stageBagFrozenRetryUsed = false;
  /** Ask the barrier again the moment the attempt in flight has settled. */
  private stageBagAskAgainWhenSettled = false;
  /** True while resumeStage() seats the next stage; no break may start. */
  protected stageResumeInProgress = false;
  /** Latch so an unreadable plan is reported once per manager. */
  private multiDayPlanUnknownReported = false;
  /** Latch so a refused day-end intent is reported once per manager. */
  private stageEndRefusalReported = false;
  static readonly STAGE_BAG_MAX_REDRIVES = 5;
  /**
   * How long the last hand is allowed to take after :55 before the break
   * countdown starts regardless. Sized so a slow all-in-with-runouts hand still
   * finishes, while a genuinely wedged table cannot stall the break forever.
   */
  static readonly LAST_HAND_GRACE_MS = 2 * 60 * 1000;
  /**
   * Longest a table may sit paused ON PURPOSE before the liveness sweep stops
   * believing it. Comfortably above the worst legitimate case (5 min break +
   * 2 min last-hand grace), so a real break is never disturbed, while a table
   * wedged in a pause is still rebuilt instead of freezing forever.
   */
  static readonly MAX_HEALTHY_PAUSE_MS = 10 * 60 * 1000;
  /**
   * The platform-wide break, MIRRORED from GameServer.BREAK_DURATION_MS.
   *
   * It cannot be imported: GameServer imports TournamentManager, so a value
   * import here would close a module cycle (the existing GameServer import in
   * this file is deliberately `import type`). TournamentFixes.guard.test.ts
   * asserts the two literals still agree, so the mirror cannot drift.
   *
   * Used by resume() to reconstruct how much of a break is left when the row
   * carries no end time yet -- see the break-recovery block there.
   */
  static readonly BREAK_DURATION_MS = 5 * 60 * 1000;
  /**
   * How long a level that came due against a tournament dealing nothing waits
   * before it asks again. Purely local: no database request, no broadcast.
   * Short enough that the level goes up promptly once a hand lands, long
   * enough that a multi-day stall is not a per-second wake. See
   * A_LEVEL_IS_NOT_SPENT_ON_A_HAND_THAT_WAS_NEVER_DEALT in advanceBlindLevel.
   */
  static readonly STALLED_LEVEL_RECHECK_MS = 15 * 1000;
  /**
   * How long one table may fail admission before the level clock is held for
   * the whole field. Longer than one admission retry, so a refusal that heals
   * on its next attempt never holds an ordinary level; far shorter than any
   * level, so a stuck table cannot cost its players more than this much play.
   * See A_LEVEL_IS_NOT_SPENT_WHILE_PART_OF_THE_FIELD_HAS_NO_DEALER.
   */
  static readonly FIELD_WITHOUT_DEALER_HOLD_MS = 30 * 1000;
  /**
   * The longest one table without a dealer may hold the level clock for the
   * whole field. Past this the table has already been paged as critical
   * (TABLE_ADMISSION_PAGE_AFTER_MS, the same ten minutes) and the rest of the
   * field plays on: one stuck table never stops a tournament. See
   * A_STUCK_TABLE_DOES_NOT_STOP_THE_FIELD in advanceBlindLevel.
   */
  static readonly FIELD_WITHOUT_DEALER_HOLD_MAX_MS = 10 * 60_000;
  protected savedBlindTimerRemaining: number = 0;
  protected blindTimerStartedAt: number = 0;
  /**
   * Wall clock of the last hand this manager watched finish on any table it
   * owns. ZERO until it has watched one, deliberately.
   *
   * This is the witness advanceBlindLevel consults before spending a level.
   * It is an assignment inside a callback that already fires on every hand -
   * it adds no wake and no query, and deliberately does NOT go through
   * requestEliminationSweep, whose zero-stack gate exists to keep the
   * scheduler's fan-out small.
   *
   * Seeding it to `Date.now()` instead would be the trap one level up
   * (CLAUDE.md 10.86 rule 4): a replacement manager adopting a long-stalled
   * event would inherit a clean witness, find its overdue level due at once
   * and spend it on a table that has still dealt nothing - so the very first
   * thing a recovery did would be the burn this guard exists to stop. Zero
   * costs a healthy restart at most one recheck interval, because its tables
   * deal within seconds of adoption.
   */
  protected lastObservedHandCompletedAtMs = 0;

  /** When this manager last saw any of its tables complete a hand; 0 if never. */
  lastHandCompletedAtMs(): number {
    return this.lastObservedHandCompletedAtMs;
  }
  /** One line per held level, not one per recheck. */
  private readonly stalledLevelHoldAnnouncedFor = new Set<number>();
  /** One line per level held for a table with no dealer, not one per recheck. */
  private readonly fieldWithoutDealerHoldAnnouncedFor = new Set<number>();
  /** One line per stuck table the field stopped waiting for, not one per level. */
  private readonly fieldWithoutDealerReleaseAnnouncedFor = new Set<string>();
  /**
   * Levels whose escalation past the end of the authored structure was held
   * for an unproven chip supply. Announced once per level, for the same
   * reason the stalled hold is: a hold nobody can read is a tournament whose
   * blinds mysteriously stopped.
   */
  private readonly unprovenEscalationHoldAnnouncedFor = new Set<number>();
  /**
   * True once beginBreakCountdown has stamped an end time on THIS break.
   *
   * GameServer calls beginBreakCountdown from two places -- once per break in
   * triggerSynchronizedBreak, and again from holdIfBreakIsRunning for any
   * tournament that starts while a break is live. pauseForBreak already
   * no-ops for a tournament that is on break; this did not, so the second call
   * re-stamped break_ends_at further into the future and EXTENDED a break the
   * lobby had already told players would end. A countdown, once started, is
   * never restarted. Cleared by pauseForBreak (a new break) and by
   * resumeFromBreak (this one is over).
   */
  protected breakCountdownStarted: boolean = false;
  /**
   * When THIS :55 break's countdown ends, once it has started (0 otherwise).
   *
   * Dan, 2026-10-25: "ADD ON BREAK SHOULD ONLY BE 60 SECONDS, UNLESS IT
   * HAPPENS TO BE AT THE SAME TIME AS THE :55 BREAK, THEN ITS 5 MINUTES, THEY
   * ARE NOT THE SAME BREAK". An add-on that comes due while the field is
   * already away for the :55 break opens inside it and runs to this instant,
   * instead of waiting for the break to end and stopping every table again.
   * Set with breakCountdownStarted, cleared with it.
   */
  protected synchronizedBreakEndsAtMs = 0;
  private synchronizedBreakStartGeneration = 0;
  private breakResumePersisting = false;
  /** Retain the exact proposal if its database acknowledgement is lost. */
  private pendingBreakResumeClock: {
    lifecycle: TournamentLifecycleToken;
    level: number;
    startedAtMs: number;
    durationMs: number;
  } | null = null;
  private breakResumeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Consecutive empty results for the retained release proposal. */
  private breakReleaseRefusals = 0;
  // Hand-for-hand sync
  protected handForHandRePauseTimer: NodeJS.Timeout | null = null;
  // Late reg finalization
  protected prizePoolFinalized: boolean = false;
  /** Database-authoritative entry-window state; never inferred from host time. */
  protected tournamentEntryWindowClosed: boolean = false;
  /** One exact deadline timer for a minutes-only window in this lifecycle. */
  private tournamentEntryCloseTimer: ReturnType<typeof setTimeout> | null = null;
  /** Serialize timer, level-change, wake and resume attempts inside one manager. */
  private tournamentEntryCloseOperation: Promise<boolean> | null = null;
  /** A reconnect may replay the durable close receipt; announce the edge once. */
  private tournamentEntryCloseAnnounced: boolean = false;
  /** Local hint; the database receipt remains the crash-safe authority. */
  protected tournamentEntryRepricePending: boolean = false;
  /**
   * ── THE PRE-SEAT MINUTE (Dan 2026-08-30) ──
   *
   * How far ahead of the advertised `start_time` this start() ran, in ms, or 0
   * for a start at or past it. GameServer discovers a timed event
   * TOURNAMENT_PRESEAT_LEAD_MS early so the field is SEATED before the clock;
   * this number describes the launch lead. The immutable admitted timestamp
   * holds every dealer and the first level clock, including after a break or
   * manager replacement, so level 1 is a full level of cards rather than
   * waiting time plus a shortened level of poker.
   *
   * Read it as "time the felt owes the clock", not as a state — nothing outside
   * start() branches on it, and it is 0 for every seat-first game and for every
   * event started late.
   */
  protected preStartLeadMs: number = 0;
  /** One first-level wake, distinct from an already running level clock. */
  private blindStartTimer: ReturnType<typeof setTimeout> | null = null;
  private bookedLevelAwaitingMaintenance = false;
  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  THE SPIN REVEAL IS ANCHORED TO THE THIRD PAYMENT (2026-08-27)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Dan 2026-08-21: "THE WHEEL STARTS SPINNING THE MOMENT THE 3RD PLAYER PAYS
   * FOR HIS SEAT... ONE SECOND LATER, A 3...2...1... COUNT DOWN CLOCK MUST
   * BEGIN WITH A WHEEL SPIN."
   *
   * `revealAt` used to be `Date.now()` taken AFTER the draw RPC, the settle
   * RPC, the row write and `createTablesAndSeatPlayers` — four round trips and
   * a table build after the moment the rule names, with nothing measuring the
   * gap. The client scales its animation against a fixed `spinRevealToDealMs()`
   * hold, so every millisecond of that work was silently taken off the wheel.
   *
   * These two are stamped at the paid-seat gate instead, from the LAST
   * `tournament_buyin` debit, so the slow work happens INSIDE the hold rather
   * than in front of it. `spinRevealAt` is when the count begins;
   * `spinHoldUntil` is the first instant a card may legally be dealt. Both are
   * epoch ms. Zero means "not a Spin, or not stamped yet".
   */
  protected spinRevealAt: number = 0;
  protected spinHoldUntil: number = 0;
  /**
   * How late the reveal broadcast was against the anchor. Reported when it
   * eats into the animation, because "nothing measures the gap" is what let the
   * gap grow unnoticed in the first place.
   */
  protected spinRevealLagMs: number = 0;
  /**
   * Tables the paid seats are already sitting at, read for free alongside the
   * paid-entry roster. A seat-first player is on the felt before the game
   * starts, so this is where the wheel has to reach them (round 18).
   */
  protected seatFirstTableIds: string[] = [];
  /**
   * Has the reveal already gone out? Once it has, the moment is PUBLIC and
   * `resolveSpinReveal` must never re-anchor it — three players are already
   * animating against those numbers, and moving them would desynchronise the
   * one thing the whole anchor exists to keep in step.
   */
  protected spinRevealEmitted = false;
  /** Tables whose early reveal completed without an emitter exception. */
  protected spinRevealEmittedTableIds = new Set<string>();
  // Tournament metadata cache
  protected tournamentCache: any = null;

  /**
   * THE HEAD ON EVERY SEAT (Dan 2026-11-05). The ledger's bounty heads for
   * this event, handed to every table engine so they ride the table state
   * with the chips. See seatBountyHeads.ts. Off a bounty event nothing reads.
   */
  protected readonly seatHeads = new SeatHeadsRefresher({
    read: async () => {
      const { data, error } = await supabase
        .from('tournament_players')
        .select('user_id, current_bounty')
        .eq('tournament_id', this.tournamentId)
        .limit(5000);
      return error || !Array.isArray(data) ? null : data;
    },
    publish: (heads) => {
      for (const engine of this.tableEngines.values()) engine.setSeatBounties?.(heads);
    },
    now: () => Date.now(),
    later: (fn, delayMs) => {
      setTimeout(fn, delayMs).unref?.();
    },
    report: (error) =>
      reportError(error, 'Tournament.seat_bounty_heads_read_failed', {
        tournamentId: this.tournamentId,
      }),
  });

  /** Read the ledger heads again (coalesced) when this is a bounty event. */
  protected requestSeatHeads(): void {
    if (!isSeatBountyEvent(this.tournamentCache)) return;
    this.seatHeads.request();
  }
  /**
   * The three club columns the unit rule joins (`fn_ca_tournament_unit_cents`
   * on the SQL side, `tournamentUnitCents` here), read once alongside the
   * tournament row. Three states, each with its own name (CLAUDE.md 10.86):
   * `undefined` - not read yet, or the read failed; `null` - read, and the
   * tournament has no club; a row - read. See `tournamentUnit()`.
   */
  protected tournamentClub: TournamentUnitClubRow | null | undefined = undefined;
  // FIX 151: ChipRaceEngine for denomination removal on level-up
  protected chipRaceEngine: ChipRaceEngine = new ChipRaceEngine((event) => {
    console.log(`[Tournament:${this.tournamentId.slice(0, 8)}] ChipRace: ${event.type}`);
  });
  // FIX 154: TableBalancer for proper gap-1 rebalancing across tournament tables
  protected tableBalancer: TableBalancer = new TableBalancer((event) => {
    console.log(
      `[Tournament:${this.tournamentId.slice(0, 8)}] TableBalance: ${event.type} - ${(event as any).moveCount || 0} moves`
    );
  });
  // Reusable broadcast channel (prevents memory leak from creating per-event)
  protected broadcastChannel: any = null;
  protected broadcastReady: boolean = false;

  constructor(
    tournamentId: string,
    gameServer: GameServer,
    tournamentLeaseGeneration: string | null = null,
    tournamentLeaseProofDeadlineMonotonicMs: number | null = null
  ) {
    this.tournamentId = tournamentId;
    this.gameServer = gameServer;
    this.tournamentLeaseGeneration = tournamentLeaseGeneration;
    this.tournamentLeaseProofDeadlineMonotonicMs = tournamentLeaseProofDeadlineMonotonicMs;
    if (tournamentLeaseGeneration) {
      this.unregisterDatabaseFenceHandler = registerTournamentManagerFenceHandler(
        { tournamentId, leaseGeneration: tournamentLeaseGeneration },
        () => this.standDownForDatabaseFence()
      );
    }
  }

  /**
   * The database answered one of this generation's requests with
   * TOURNAMENT_MANAGER_FENCED: its lease generation is no longer current there,
   * whatever the in-process proof still says. That answer is final for this
   * generation. Fence every async continuation now and tear down; nothing is
   * re-armed, and no request is repeated. GameServer retires the manager on
   * its next lease pass because current authority is no longer reported.
   */
  standDownForDatabaseFence(): void {
    if (!this.tournamentLeaseGeneration || this.tournamentLeaseAuthorityExpired) return;
    this.recordManagerDiagnostic('engine_fenced', {
      reason: 'tournament_lease_proof_expired',
      proofDeadlineMonotonicMs: this.tournamentLeaseProofDeadlineMonotonicMs,
    });
    this.fenceForTournamentLeaseLoss();
    reportError(
      new Error(
        `Tournament ${this.tournamentId} manager generation ${this.tournamentLeaseGeneration} was fenced by the database and stood down`
      ),
      'Tournament.manager_fenced_by_database'
    );
    const teardown = this.stop();
    void teardown.catch((error) =>
      reportError(error, 'Tournament.database_fence_stop_failed', {
        tournamentId: this.tournamentId,
      })
    );
  }

  /** Every dealer owned by this manager carries the same tournament fence. */
  protected createManagedTableEngine(tableId: string): ServerTableEngine {
    if (!this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId))
      throw new Error('f06_retirement_custody_held');
    if (this.tournamentLeaseGeneration) {
      const deadline = this.tournamentLeaseProofDeadlineMonotonicMs;
      if (deadline === null || !Number.isFinite(deadline)) {
        throw new Error(
          `Tournament ${this.tournamentId} cannot create table ${tableId} without a current lease deadline`
        );
      }
      const engine = new ServerTableEngine(tableId, {
        scope: 'tournament',
        verified: true,
        generation: this.tournamentLeaseGeneration,
        tournamentId: this.tournamentId,
        proofDeadlineMonotonicMs: deadline,
      });
      return bindTournamentDataAuthorityMethods(
        {
          tournamentId: this.tournamentId,
          leaseGeneration: this.tournamentLeaseGeneration,
        },
        engine
      );
    }
    return new ServerTableEngine(tableId, {
      scope: 'tournament',
      verified: false,
      generation: null,
      tournamentId: this.tournamentId,
      proofDeadlineMonotonicMs: null,
    });
  }

  private tournamentLeaseAuthorityIsCurrent(): boolean {
    /* A null generation exists only in isolated dependency-injected harnesses.
       GameServer production admission requires an exact protocol-2 generation. */
    if (!this.tournamentLeaseGeneration) return true;
    return (
      !this.tournamentLeaseAuthorityExpired &&
      this.tournamentLeaseProofDeadlineMonotonicMs !== null &&
      Number.isFinite(this.tournamentLeaseProofDeadlineMonotonicMs) &&
      tournamentLeaseMonotonicNow() < this.tournamentLeaseProofDeadlineMonotonicMs
    );
  }

  private clearTournamentLeaseExpiryTimer(): void {
    if (!this.tournamentLeaseExpiryTimer) return;
    clearTimeout(this.tournamentLeaseExpiryTimer);
    this.tournamentLeaseExpiryTimer = null;
  }

  private armTournamentLeaseExpiryTimer(): void {
    this.clearTournamentLeaseExpiryTimer();
    if (!this.tournamentLeaseGeneration || this.tournamentLeaseAuthorityExpired) return;
    const deadline = this.tournamentLeaseProofDeadlineMonotonicMs;
    if (deadline === null || !Number.isFinite(deadline)) {
      this.expireTournamentLeaseAuthority();
      return;
    }
    const delayMs = deadline - tournamentLeaseMonotonicNow();
    if (delayMs <= 0) {
      this.expireTournamentLeaseAuthority();
      return;
    }
    this.tournamentLeaseExpiryTimer = setTimeout(() => {
      this.tournamentLeaseExpiryTimer = null;
      /* A timer may fire slightly early. Re-read the monotonic clock instead
         of converting an early wake into a false ownership loss. */
      if (this.tournamentLeaseAuthorityIsCurrent()) {
        this.armTournamentLeaseExpiryTimer();
        return;
      }
      this.expireTournamentLeaseAuthority();
    }, Math.ceil(delayMs));
    this.tournamentLeaseExpiryTimer.unref?.();
  }

  private expireTournamentLeaseAuthority(): void {
    if (!this.tournamentLeaseGeneration || this.tournamentLeaseAuthorityExpired) return;
    this.fenceForTournamentLeaseLoss();
    reportError(
      new Error(
        `Tournament ${this.tournamentId} lease generation ${this.tournamentLeaseGeneration} expired before it was renewed`
      ),
      'Tournament.lease_proof_expired'
    );
    const teardown = this.stop();
    void teardown.catch((error) =>
      reportError(error, 'Tournament.lease_expiry_stop_failed', {
        tournamentId: this.tournamentId,
      })
    );
  }

  private tournamentLeaseRenewalRefusal: {
    reason:
      | 'manager_authority_unavailable'
      | 'invalid_heartbeat_deadline'
      | 'heartbeat_deadline_elapsed'
      | 'dealer_not_owned'
      | 'dealer_refused';
    tableId?: string;
  } | null = null;

  /** Diagnostic only: the exact refused answer, never an extension of authority. */
  getTournamentLeaseRenewalRefusal() {
    return this.tournamentLeaseRenewalRefusal ? { ...this.tournamentLeaseRenewalRefusal } : null;
  }

  /**
   * Extend authority only for the same, still-live manager generation. A late
   * response cannot resurrect an expired lifecycle.
   */
  renewTournamentLeaseProof(leaseGeneration: string, proofDeadlineMonotonicMs: number): boolean {
    this.tournamentLeaseRenewalRefusal = null;
    if (
      !this.tournamentLeaseGeneration ||
      this.tournamentLeaseGeneration.toLowerCase() !== leaseGeneration.toLowerCase() ||
      this.tournamentLeaseAuthorityExpired ||
      this.stopFenceApplied ||
      (!this.running && !this.shutdownDrainFenceApplied && !this.f06RecoveryOwnership) ||
      !this.hasCurrentTournamentLeaseAuthority()
    ) {
      this.tournamentLeaseRenewalRefusal = { reason: 'manager_authority_unavailable' };
      return false;
    }
    if (!Number.isFinite(proofDeadlineMonotonicMs)) {
      this.tournamentLeaseRenewalRefusal = { reason: 'invalid_heartbeat_deadline' };
      return false;
    }
    if (tournamentLeaseMonotonicNow() >= proofDeadlineMonotonicMs) {
      this.tournamentLeaseRenewalRefusal = { reason: 'heartbeat_deadline_elapsed' };
      return false;
    }
    /* The primary and shutdown lifecycle can briefly join the same in-flight
       renewal. A late older response is still valid, but must never shorten a
       newer conservative proof already installed on this generation. */
    this.tournamentLeaseProofDeadlineMonotonicMs = Math.max(
      this.tournamentLeaseProofDeadlineMonotonicMs ?? Number.NEGATIVE_INFINITY,
      proofDeadlineMonotonicMs
    );
    const authority = {
      scope: 'tournament' as const,
      verified: true as const,
      generation: this.tournamentLeaseGeneration,
      tournamentId: this.tournamentId,
      proofDeadlineMonotonicMs: this.tournamentLeaseProofDeadlineMonotonicMs,
    };
    for (const [tableId, engine] of this.tableEngines) {
      // A retired original can retain or replay F06 custody in both registries.
      // The exact admitted replay keeps its own barrier and outcome checks;
      // neither it nor an idle original needs a renewed gameplay proof.
      //
      // ONE ZOMBIE TABLE DOES NOT FENCE ITS TOURNAMENT (2026-09-25, release
      // 778075b4). A dealer the zombie watchdog killed
      // (GameServer: `fenceForEngineLeaseLoss('tournament_table_zombie', true)`)
      // is fenced, stopped and cannot renew: its proof is expired by that
      // fence, and `renewEngineLeaseProof` refuses an expired proof by
      // design. Its stop was signalled to this manager by the same fence and
      // is in flight here, in `tableEngineRecoveries`, or booked for a retry
      // that names it (`tableEngineRecoveryExpected`). Until that stop
      // completes it is not yet drained, so it fell through to the renewal
      // below, refused, and this manager fenced EVERY sibling table for it.
      // Single-table zombie kills at 19:54:05 and 20:15:20 UTC quarantined
      // 17 managers with `tournament_lease_lost_stop_failed` and left 50
      // tables idle for hours, while GameServer's comment at the kill
      // promised the opposite ("its identity-CAS replacement preserves the
      // tournament lease").
      //
      // A fenced dealer this manager is replacing is treated like a drained
      // original: it needs no gameplay proof (it cannot mutate), ownership is
      // still checked, and the manager's own lease is not lost for it. A
      // fenced dealer NOBODY is replacing, and a live dealer that truly cannot
      // renew, still fence the tournament exactly as before.
      if (
        engine.isTerminalDrainedForTournamentLease?.(tableId, authority) ||
        engine.isTerminalF06MovementForTournamentLease?.(tableId, authority) ||
        (engine.isTerminalFencedForTournamentLease?.(tableId, authority) &&
          this.isReplacingManagedTableEngine(tableId, engine))
      ) {
        if (!this.gameServer.ownsTournamentTableEngine(tableId, engine)) {
          this.tournamentLeaseRenewalRefusal = { reason: 'dealer_not_owned', tableId };
          this.fenceForTournamentLeaseLoss();
          return false;
        }
        continue;
      }
      if (!engine.renewEngineLeaseProof(authority)) {
        this.tournamentLeaseRenewalRefusal = { reason: 'dealer_refused', tableId };
        this.fenceForTournamentLeaseLoss();
        return false;
      }
    }
    this.armTournamentLeaseExpiryTimer();
    return true;
  }

  /**
   * True while this manager holds a replacement operation for this exact
   * dealer generation (`tableEngineRecoveries`, one per object) or a booked
   * retry that names it (`tableEngineRecoveryTimers` with
   * `tableEngineRecoveryExpected`, armed by the failed attempt before the
   * operation is released). Read-only; it starts nothing.
   */
  private isReplacingManagedTableEngine(tableId: string, engine: ServerTableEngine): boolean {
    return (
      this.tableEngines.get(tableId) === engine &&
      (this.tableEngineRecoveries.has(engine) ||
        (this.tableEngineRecoveryTimers.has(tableId) &&
          this.tableEngineRecoveryExpected.get(tableId) === engine))
    );
  }

  /** Read-time fence used after every heartbeat, including UNKNOWN results. */
  hasCurrentTournamentLeaseAuthority(): boolean {
    if (this.tournamentLeaseAuthorityIsCurrent()) return true;
    this.expireTournamentLeaseAuthority();
    return false;
  }

  /**
   * True when this generation stood down on its own - it finished, its start
   * or resume failed, or it was stopped - while its lease was still its own.
   * GameServer's renewal pass still fences and retires such a manager, but it
   * is not a lost lease and must not be charged to the RUNNING re-adoption
   * budget (2026-09-11, performOwnedEngineLeaseProofRenewal).
   *
   * Read-only on purpose. isRunning() and hasCurrentTournamentLeaseAuthority()
   * expire a lapsed proof while they read it, and expiry fences the manager,
   * which sets the very flag read here. A manager in the between-hands
   * shutdown drain is not running but still depends on its lease, so it has
   * not stood down until the final shutdown fence.
   */
  stoodDownWithItsLeaseIntact(): boolean {
    return (
      !this.tournamentLeaseAuthorityExpired &&
      (this.stopFenceApplied ||
        (!this.running && !this.shutdownDrainFenceApplied && !this.f06RecoveryOwnership))
    );
  }

  /** Invalidate all async work synchronously before physical teardown awaits. */
  fenceForTournamentLeaseLoss(): void {
    if (this.tournamentLeaseGeneration) this.tournamentLeaseAuthorityExpired = true;
    this.clearTournamentLeaseExpiryTimer();
    for (const engine of this.tableEngines.values()) {
      engine.fenceForEngineLeaseLoss('tournament_lease_lost', false);
    }
    // The lifecycle operation this fence returns is awaited by whoever started it.
    void this.applyStopFence();
  }

  protected lifecycleIsCurrent(token = this.lifecycleEpoch.current()): boolean {
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      return false;
    }
    return this.running && this.lifecycleEpoch.isCurrent(token);
  }

  protected captureLifecycleToken(): TournamentLifecycleToken | null {
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      return null;
    }
    return this.lifecycleEpoch.current();
  }

  protected assertLifecycleCurrent(token: TournamentLifecycleToken): void {
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      throw new TournamentLifecycleAbortedError(token.generation);
    }
    this.lifecycleEpoch.assertCurrent(token);
    if (!this.running) throw new TournamentLifecycleAbortedError(token.generation);
  }

  protected trackLifecycleJob<T>(operation: Promise<T>): Promise<T> {
    let tracked!: Promise<T>;
    tracked = operation.finally(() => this.lifecycleJobs.delete(tracked));
    this.lifecycleJobs.add(tracked);
    return tracked;
  }

  /** Drain to a fixed point: a tracked callback may launch another tracked job. */
  private async drainLifecycleJobs(): Promise<void> {
    while (this.lifecycleJobs.size > 0) {
      await Promise.allSettled([...this.lifecycleJobs]);
    }
  }

  private async drainTableEngineStartJobs(): Promise<void> {
    while (this.tableEngineStartJobs.size > 0) {
      await Promise.allSettled([...this.tableEngineStartJobs]);
    }
  }

  private async drainTableEngineRunJobs(): Promise<void> {
    while (this.tableEngineRunJobs.size > 0) {
      await Promise.allSettled([...this.tableEngineRunJobs]);
    }
  }

  private async drainEliminationSchedulerJobs(): Promise<void> {
    while (this.eliminationSchedulerJobs.size > 0) {
      await Promise.allSettled([...this.eliminationSchedulerJobs]);
    }
  }

  private dispatchLifecycleCallback(
    callback: () => void | Promise<unknown>,
    errorContext: string
  ): void {
    try {
      const result = callback();
      if (result && typeof result.then === 'function') {
        void this.trackLifecycleJob(result).catch((error) => reportError(error, errorContext));
      }
    } catch (error) {
      reportError(error, errorContext);
    }
  }

  /**
   * Install one dealer without ever overwriting another manager's generation.
   * A collision is an ownership loss, not a cue to stop the incumbent: fence
   * this manager synchronously and let its shared teardown promise drain the
   * candidate and every engine it had already admitted.
   */
  protected admitManagedTableEngine(tableId: string, engine: ServerTableEngine): void {
    if (this.gameServer.registerTableEngine(tableId, engine)) return;

    const error = new Error(
      `Tournament ${this.tournamentId} cannot claim table ${tableId}: another engine generation owns it`
    );
    const teardown = this.stop();
    void teardown.catch((teardownError) =>
      reportError(teardownError, 'Tournament.table_engine_admission_cleanup_failed', { tableId })
    );
    throw error;
  }

  private tableIdForManagedEngine(engine: ServerTableEngine): string | null {
    for (const [tableId, candidate] of this.tableEngines) {
      if (candidate === engine) return tableId;
    }
    return null;
  }

  private clearManagedTableEngineRecovery(tableId: string, resetAttempts = true): void {
    const timer = this.tableEngineRecoveryTimers.get(tableId);
    if (timer) this.clearLifecycleTimeout(timer);
    this.tableEngineRecoveryTimers.delete(tableId);
    this.tableEngineRecoveryExpected.delete(tableId);
    if (resetAttempts) {
      this.tableEngineRecoveryAttempts.delete(tableId);
      this.tableAdmissionFailingSince.delete(tableId);
      this.tableAdmissionLastRefusal?.delete(tableId);
      TournamentManagerBase.forgetTableAdmissionStreak(this, tableId);
      this.fieldWithoutDealerReleaseAnnouncedFor?.delete(tableId);
    }
  }

  /** Static so a test probe without the method can be cleared the same way. */
  private static forgetTableAdmissionStreak(
    manager: TournamentManagerBase,
    tableId?: string
  ): void {
    for (const map of [
      manager.tableAdmissionRefusalStreak,
      manager.tableAdmissionRecoveryReason,
      manager.tableAdmissionPagedCode,
      manager.tableAdmissionPolicyClosure,
    ] as Array<Map<string, unknown> | undefined>) {
      if (tableId === undefined) map?.clear();
      else map?.delete(tableId);
    }
  }

  private clearManagedTableEngineRecoveries(): void {
    for (const timer of this.tableEngineRecoveryTimers.values()) {
      this.clearLifecycleTimeout(timer);
    }
    this.tableEngineRecoveryTimers.clear();
    this.tableEngineRecoveryExpected.clear();
    this.tableEngineRecoveryAttempts.clear();
    this.tableAdmissionFailingSince.clear();
    this.tableAdmissionLastRefusal?.clear();
    TournamentManagerBase.forgetTableAdmissionStreak(this);
    this.fieldWithoutDealerReleaseAnnouncedFor?.clear();
    this.tableRestartBackoffStore?.clear();
  }

  /**
   * A recovery that ends without leaving a retry scheduled is not a table
   * failing admission any more: it was admitted, replaced by a generation that
   * owns its own recovery, or removed (broken, closed). Only a pending retry
   * keeps the first-failure stamp.
   */
  private forgetAdmissionFailureUnlessRetrying(tableId: string): void {
    if (!this.tableEngineRecoveryTimers.has(tableId)) {
      this.tableAdmissionFailingSince.delete(tableId);
      this.tableAdmissionLastRefusal?.delete(tableId);
      TournamentManagerBase.forgetTableAdmissionStreak(this, tableId);
      this.fieldWithoutDealerReleaseAnnouncedFor?.delete(tableId);
    }
  }

  /** The database's own refusal code in a refusal, e.g. F06_MOVEMENT_WHOLE_ROSTER_REQUIRED. */
  static tableAdmissionRefusalCode(text: string): string | null {
    return /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}\b/.exec(text)?.[0] ?? null;
  }

  /** Keep the last refusal a failing table's admission met (bounded text). */
  private noteTableAdmissionRefusal(tableId: string, error: unknown, now = Date.now()): void {
    // Only the bound admission guard's explicit false is an intentional park.
    // Unknown reads and later non-policy failures keep normal recovery behavior.
    if (error instanceof DiamondTournamentPolicyClosedError && error.tableId === tableId)
      (this.tableAdmissionPolicyClosure ??= new Map()).set(tableId, true);
    else this.tableAdmissionPolicyClosure?.delete(tableId);
    const text = describeError(error).replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!text) return;
    this.tableAdmissionLastRefusal?.set(tableId, text);
    const streaks = this.tableAdmissionRefusalStreak;
    if (!streaks) return;
    const code = TournamentManagerBase.tableAdmissionRefusalCode(text);
    const key = code ?? text.slice(0, 120);
    const current = streaks.get(tableId);
    // A refusal with no code (a fenced or superseded retry) never hides the
    // coded refusal the table is actually stuck on.
    if (current?.coded && !code) return;
    if (current && current.code === key) {
      current.count += 1;
      current.lastAt = now;
      return;
    }
    streaks.set(tableId, { code: key, coded: code !== null, count: 1, firstAt: now, lastAt: now });
  }

  /** The refusal a failing table is stuck on, and how many times it was met. */
  getTableAdmissionRefusalStreak(
    tableId: string
  ): { code: string; count: number; firstAt: number; lastAt: number } | null {
    const streak = this.tableAdmissionRefusalStreak?.get(tableId);
    return streak
      ? { code: streak.code, count: streak.count, firstAt: streak.firstAt, lastAt: streak.lastAt }
      : null;
  }

  /** The last refusal recorded for each table still failing admission. */
  getTableAdmissionRefusals(): Array<{ tableId: string; refusal: string | null }> {
    return [...this.tableAdmissionFailingSince.keys()].map((tableId) => ({
      tableId,
      refusal: this.tableAdmissionLastRefusal?.get(tableId) ?? null,
    }));
  }

  /**
   * Page once a table has failed admission for TABLE_ADMISSION_PAGE_AFTER_MS,
   * naming its last refusal; refresh no sooner than
   * TABLE_ADMISSION_PAGE_EVERY_MS. The dedupe key names the table, so a
   * replacement manager re-raising it keeps one open alert.
   */
  private pageTableAdmissionFailingIfDue(tableId: string, now = Date.now()): void {
    const since = this.tableAdmissionFailingSince?.get(tableId);
    if (since === undefined || !this.tableAdmissionPagedAt) return;
    const failingMs = now - since;
    if (failingMs < TournamentManagerBase.TABLE_ADMISSION_PAGE_AFTER_MS) return;
    const pagedAt = this.tableAdmissionPagedAt.get(tableId);
    const streak = this.tableAdmissionRefusalStreak?.get(tableId) ?? null;
    const code = streak?.code ?? null;
    // A refusal that changed since the last page refreshes it at once.
    const codeChanged =
      pagedAt !== undefined &&
      this.tableAdmissionPagedCode !== undefined &&
      (this.tableAdmissionPagedCode.get(tableId) ?? null) !== code;
    if (
      pagedAt !== undefined &&
      !codeChanged &&
      now - pagedAt < TournamentManagerBase.TABLE_ADMISSION_PAGE_EVERY_MS
    )
      return;
    const firstPage = pagedAt === undefined;
    this.tableAdmissionPagedAt.set(tableId, now);
    this.tableAdmissionPagedCode?.set(tableId, code);
    const refusal = this.tableAdmissionLastRefusal?.get(tableId) ?? null;
    const recoveryReason = this.tableAdmissionRecoveryReason?.get(tableId) ?? null;
    const minutes = Math.round(failingMs / 60_000);
    const stuck =
      streak && streak.count > 1
        ? ` STUCK: refused ${streak.code} ${streak.count} times since ${new Date(streak.firstAt).toISOString()}.`
        : streak
          ? ` Refused ${streak.code}.`
          : '';
    const message =
      `Tournament ${this.tournamentId} table ${tableId} has failed to start for ${minutes} min; its seated players have no dealer.` +
      stuck +
      ` Last refusal: ${refusal ?? (recoveryReason ? `none recorded (recovery reason: ${recoveryReason})` : 'unknown')}`;
    const dedupeKey = `table-admission-failing:${tableId}`;
    const context = {
      tournament_id: this.tournamentId,
      table_id: tableId,
      failing_minutes: minutes,
      failing_since: new Date(since).toISOString(),
      last_refusal: refusal,
      refusal_code: code,
      identical_refusals: streak?.count ?? 0,
      refusal_first_at: streak ? new Date(streak.firstAt).toISOString() : null,
      refusal_last_at: streak ? new Date(streak.lastAt).toISOString() : null,
      stuck: (streak?.count ?? 0) > 1,
      recovery_reason: recoveryReason,
      attempts: this.tableEngineRecoveryAttempts?.get(tableId) ?? null,
    };
    void raiseFinancialAlert(
      'critical',
      'Tournament.table_admission_failing',
      message,
      context,
      dedupeKey,
      this.tournamentId
    )
      .then(async (raised) => {
        // The dedupe door returns the one open row unchanged, so a refresh
        // rewrites that row with the current streak; the keys the door and
        // the inbox read (channel, dedupe_key, entity_id) are kept.
        if (firstPage || !raised.alertId) return;
        const { error } = await supabase
          .from('financial_alerts')
          .update({
            message,
            context: {
              ...context,
              channel: 'server_rpc',
              dedupe_key: dedupeKey,
              entity_id: this.tournamentId,
            },
          })
          .eq('id', raised.alertId)
          .eq('source', 'Tournament.table_admission_failing')
          .eq('resolved', false);
        if (error) throw new Error(`table_admission_failing_refresh_failed: ${error.message}`);
      })
      .catch((alertError) =>
        reportError(alertError, 'Tournament.table_admission_failing_alert_failed', { tableId })
      );
  }

  /**
   * Tables this manager has been failing to bring back into play, and for how
   * long. Identification only: GameServer publishes it as a stall, and nothing
   * is restarted, retried or rebuilt because of it.
   */
  getTablesFailingAdmission(now = Date.now()): Array<{ tableId: string; msFailing: number }> {
    return [...this.tableAdmissionFailingSince].map(([tableId, since]) => ({
      tableId,
      msFailing: Math.max(0, now - since),
    }));
  }

  /** Only the recorded new format can complete with an unranked qualifier cohort. */
  protected isCohortSatellite(): boolean {
    return (
      (this.tournamentCache?.format_contract === 'mtt-v2' ||
        (this.tournamentCache?.format_contract === 'sng-v1' &&
          isFixedSngSatellite(this.tournamentCache))) &&
      Boolean(this.tournamentCache?.satellite_target_id || this.tournamentCache?.satellite_target)
    );
  }

  protected satelliteQualifierBoundaryPending = false;
  protected satelliteQualifierBoundaryGeneration = 0;

  /**
   * A BUST FAR FROM THE TICKETS DOES NOT FREEZE THE SATELLITE (Dan 2026-11-06).
   *
   * Dan, verbatim: "PLAYERS ARE ALSO COMPLAINING ABOUT THE AMOUNT OF TIME ITS
   * TAKING INBETWEEN HANDS DURING THE TOURNAMENTS ... HANDS NEED TO START A FEW
   * SECONDS AFTER THE LAST HAND IS OVER. FIX WHAT EVER IS BLOCKING".
   *
   * What was blocking: every zero-stack hand in a cohort satellite armed
   * holdSatelliteQualifierBoundary, which parks EVERY table in the event until
   * every table has finished its current hand, then asks the qualifier state
   * under the satellite answer lane, then releases. That is hand-for-hand on
   * every bust from the first level onward. Measured on production
   * 2026-11-06 (hand_history, 3 hours): the six-table "Satellite 5" events
   * logged 60-94 between-hand gaps each of 15 s or more, averaging 34-61 s,
   * against 4.6 s for an ordinary tournament hand.
   *
   * The database's own rule (fn_get_satellite_qualifier_state) is that the
   * field qualifies only once the live field is at or under the full-ticket
   * count. So the boundary only needs holding when this hand's busts could
   * bring it there. The watermark is either:
   *  - the last authoritative 'continuing' or 'unresolved' answer whose live
   *    field (qualifierIds, which already exclude 0-chip players in
   *    fn_get_satellite_qualifier_state) was more than SATELLITE_BUBBLE_MARGIN
   *    above fullTicketCount; every bust reported since before the read began is
   *    subtracted and a rebuy is never added back, so the estimate can only run
   *    LOW - holding the boundary sooner, never later; OR
   *  - the last authoritative 'entry_open' answer while the prize pool is
   *    still unfinalized on this manager, the blind level has not changed
   *    since the read, and the watermark is younger than
   *    SATELLITE_ENTRY_OPEN_WATERMARK_MAX_AGE_MS (no ticket can be decided
   *    before prize_pool_finalized flips true).
   * Inside that margin, on any level change or prize-pool finalization, on
   * 'qualifying' or an unreadable read, or with no fresh read, every bust
   * holds exactly as before, and the bubble keeps its hand-for-hand.
   */
  protected satelliteBustsReported = 0;
  protected satelliteFieldWatermark:
    | {
        kind: 'field';
        liveField: number;
        tickets: number;
        readAt: number;
        bustsAtRead: number;
      }
    | {
        kind: 'entry_open';
        readAt: number;
        levelAtRead: number;
      }
    | null = null;
  static readonly SATELLITE_FIELD_WATERMARK_MAX_AGE_MS = 5 * 60_000;
  static readonly SATELLITE_ENTRY_OPEN_WATERMARK_MAX_AGE_MS = 60_000;

  /** Whether this manager can prove the next bust cannot reach the satellite tickets. */
  protected satelliteFieldIsFarFromItsTickets(now: number = Date.now()): boolean {
    const w = this.satelliteFieldWatermark;
    if (!w || this.satelliteQualifierBoundaryPending) return false;
    if (w.kind === 'entry_open') {
      if (this.prizePoolFinalized || this.tournamentCache?.prize_pool_finalized === true)
        return false;
      if (this.currentLevel !== w.levelAtRead) return false;
      return now - w.readAt < TournamentManagerBase.SATELLITE_ENTRY_OPEN_WATERMARK_MAX_AGE_MS;
    }
    if (!(now - w.readAt < TournamentManagerBase.SATELLITE_FIELD_WATERMARK_MAX_AGE_MS))
      return false;
    const estimate = w.liveField - (this.satelliteBustsReported - w.bustsAtRead);
    return estimate > w.tickets + TournamentManagerBase.SATELLITE_BUBBLE_MARGIN;
  }
  private readonly satelliteQualifierEngines = new Map<string, ServerTableEngine>();

  private holdSatelliteQualifierEngine(tableId: string, engine: ServerTableEngine): void {
    this.satelliteQualifierEngines.set(tableId, engine);
    // This call arms the existing sticky next-hand fence synchronously. Zero
    // is a nonblocking probe, never a claim that physical parking succeeded.
    void engine
      .parkForTerminalCloseout(0)
      .catch((error) =>
        reportError(error, 'Tournament.satellite_qualifier_boundary_failed', { tableId })
      );
  }

  protected holdSatelliteQualifierBoundary(): void {
    if (!this.satelliteQualifierBoundaryPending) {
      this.satelliteQualifierBoundaryHeldSinceMs = Date.now();
      this.satelliteQualifierBoundaryPagedAt = 0;
      this.satelliteQualifierBoundaryPagedReason = null;
    }
    this.satelliteQualifierBoundaryPending = true;
    this.satelliteQualifierBoundaryGeneration++;
    for (const [tableId, engine] of this.tableEngines) {
      this.holdSatelliteQualifierEngine(tableId, engine);
    }
    // A parked field cannot deal, and only this manager's sweep can release
    // it. Serve that sweep from the consolidation lane, not behind the whole
    // platform (aDecidedOrHeldFieldIsNotWaitingBehindOneThatCanDeal).
    this.declareConsolidationOutstanding(true);
  }

  /**
   * A RELEASE IS NEVER REFUSED FOR A DEALER THE BOUNDARY NO LONGER OWNS
   * (2026-11-07).
   *
   * This used to answer false - and so keep every table parked - whenever one
   * recorded dealer was stopped or had been replaced since the hold. The
   * boundary forbids starting a hand, so nothing it waited for could happen:
   * a dealer that dies under a held boundary is replaced by a recovery that
   * re-holds (a new generation), and until that lands no bust can arrive to
   * move the generation either. Four production satellites froze this way or
   * its siblings between 2026-09-28 and 2026-11-06 (CHECKPOINT-satellite-
   * boundary-liveness). The identity test belonged to the SETTLEMENT - the
   * payer must see one parked, unchanged field - and the settlement still
   * runs it; a release to CONTINUE needs only to lift the fence from every
   * dealer this manager owns.
   *
   * Only this exact generation is released (a newer hold wins), and only a
   * running manager. The fence is lifted from every recorded dealer that is
   * still ours and running, and from every dealer this manager owns now
   * (a replacement or an expansion table that was fenced after the record);
   * a dealer we no longer own is left alone.
   */
  protected releaseSatelliteQualifierBoundary(generation: number): boolean {
    if (generation !== this.satelliteQualifierBoundaryGeneration || !this.isRunning()) return false;
    this.satelliteQualifierBoundaryPending = false;
    this.satelliteQualifierBoundaryHeldSinceMs = 0;
    this.satelliteBoundaryLastReleaseMs = Date.now();
    this.satelliteQualifierBoundaryPagedAt = 0;
    this.satelliteQualifierBoundaryPagedReason = null;
    const released = new Set<ServerTableEngine>();
    const lift = (tableId: string, engine: ServerTableEngine): void => {
      if (released.has(engine)) return;
      if (this.tableEngines.get(tableId) !== engine) return;
      if (this.gameServer.getTableEngine(tableId) !== engine) return;
      if (!engine.isRunning()) return;
      released.add(engine);
      try {
        engine.releaseTerminalCloseoutPause();
      } catch (error) {
        reportError(error, 'Tournament.satellite_qualifier_boundary_release_failed', {
          tournamentId: this.tournamentId,
          tableId,
        });
      }
    };
    for (const [tableId, engine] of this.satelliteQualifierEngines) lift(tableId, engine);
    for (const [tableId, engine] of this.tableEngines) lift(tableId, engine);
    this.satelliteQualifierEngines.clear();
    this.advanceHandForHandBarrier();
    return true;
  }

  /**
   * A BOUNDARY THE AUTHORITY DOES NOT NEED IS NOT HELD (2026-11-07).
   *
   * The qualifier boundary exists for one instant: the hand whose busts can
   * bring the live field down to the full-ticket count. fn_get_satellite_
   * qualifier_state is the authority on that. It answers entry_open while the
   * prize pool is not finalized - no ticket can be decided until it is - and
   * it answers continuing or unresolved with the live field and the ticket
   * count. When that live field is more than SATELLITE_BUBBLE_MARGIN above
   * the tickets, no single hand can reach them (the same margin the bust
   * watermark trusts: every bust of a hand is counted at its completion, so
   * a two-bust hand that lands on the tickets still holds). Nothing about
   * the field is decided by holding, so holding is only a way to freeze.
   *
   * Satellite 30 (cc250e58, 2026-11-07 02:34-04:05 UTC): 47 players, entry
   * open, every table parked for a boundary the authority answered
   * entry_open to on every sweep, held for ninety minutes by a retained hand
   * that the boundary itself forbade starting. The hourly break freed it.
   * That answer must free it, on the first read, before any table is asked
   * to park: see checkSatelliteQualifierCompletion.
   */
  static readonly SATELLITE_BUBBLE_MARGIN = 1;

  protected satelliteBoundaryIsUnneeded(state: SatelliteQualifierState): boolean {
    if (state.state === 'entry_open') return true;
    if (state.state === 'continuing' || state.state === 'unresolved') {
      return (
        state.qualifierIds.length >
        state.fullTicketCount + TournamentManagerBase.SATELLITE_BUBBLE_MARGIN
      );
    }
    return false;
  }

  /**
   * A HELD BOUNDARY THAT CANNOT DECIDE PAGES ITS REASON (2026-11-07).
   *
   * While the field is at its tickets the boundary is right to hold: the
   * payer needs one parked field, and a hand dealt past the bubble can cost
   * a player the ticket he has already won. A hold that lasts longer than
   * SATELLITE_BOUNDARY_PAGE_AFTER_MS without reaching a decision is a
   * stall with every table in the event parked behind it. Every 'pending'
   * answer names why, and the first one past the bound raises one critical
   * alert per event carrying that reason, refreshed when the reason changes
   * or every SATELLITE_BOUNDARY_PAGE_EVERY_MS, so the sentence that used to
   * reach only this process's console ("held original", "dealer missing",
   * "settlement refused") reaches the Production Alerts board within a
   * minute. A maintenance freeze is not a stall and is never paged.
   *
   * A hand still in flight at the bubble is the one wait the boundary is
   * built for (hand-for-hand), and a long all-in runout with time banks can
   * pass a minute; that reason pages only after
   * SATELLITE_BOUNDARY_HAND_IN_FLIGHT_PAGE_AFTER_MS. A hand that is itself
   * frozen is the turn watchdog's stall, named by the table, not this page.
   */
  static readonly SATELLITE_BOUNDARY_PAGE_AFTER_MS = 60_000;
  static readonly SATELLITE_BOUNDARY_HAND_IN_FLIGHT_PAGE_AFTER_MS = 5 * 60_000;
  static readonly SATELLITE_BOUNDARY_PAGE_EVERY_MS = 5 * 60_000;
  protected satelliteQualifierBoundaryHeldSinceMs = 0;
  protected satelliteQualifierBoundaryPagedAt = 0;
  private satelliteBoundaryLastReleaseMs = 0;
  // On adoption the predecessor may already have paged this tournament.
  private satelliteBoundaryMayHaveAlert = true;
  private satelliteBoundaryPageWrite?: Promise<void>;
  protected satelliteQualifierBoundaryPagedReason: string | null = null;
  protected satelliteQualifierBoundaryLastPendingReason: string | null = null;

  /** Ms the current qualifier boundary has been held; 0 when none is held. */
  protected satelliteBoundaryHeldMs(now: number = Date.now()): number {
    if (!this.satelliteQualifierBoundaryPending || this.satelliteQualifierBoundaryHeldSinceMs === 0)
      return 0;
    return Math.max(0, now - this.satelliteQualifierBoundaryHeldSinceMs);
  }

  protected noteSatelliteBoundaryPending(
    reason: string,
    now: number = Date.now(),
    blockedTable?: SatelliteBoundaryBlocker
  ): void {
    this.satelliteQualifierBoundaryLastPendingReason = reason;
    const heldMs = this.satelliteBoundaryHeldMs(now);
    const bound = reason.endsWith('_hand_in_flight')
      ? TournamentManagerBase.SATELLITE_BOUNDARY_HAND_IN_FLIGHT_PAGE_AFTER_MS
      : TournamentManagerBase.SATELLITE_BOUNDARY_PAGE_AFTER_MS;
    if (heldMs < bound) return;
    if (isMaintenanceFrozen()) return;
    const pagedAt = this.satelliteQualifierBoundaryPagedAt;
    const reasonChanged = pagedAt !== 0 && this.satelliteQualifierBoundaryPagedReason !== reason;
    if (
      pagedAt !== 0 &&
      !reasonChanged &&
      now - pagedAt < TournamentManagerBase.SATELLITE_BOUNDARY_PAGE_EVERY_MS
    )
      return;
    this.satelliteBoundaryMayHaveAlert = true;
    this.satelliteQualifierBoundaryPagedAt = now;
    this.satelliteQualifierBoundaryPagedReason = reason;
    const seconds = Math.round(heldMs / 1000);
    const message =
      `Satellite ${this.tournamentId} has every table parked behind its qualifier boundary for ${seconds} s ` +
      `and the sweep cannot decide the field: ${reason}. No hand deals until this is resolved.`;
    const dedupeKey = `satellite-boundary-held:${this.tournamentId}`;
    // The page samples its actual blocker. A replacement in GameServer cannot
    // supply a permit for the dealer observed during the park.
    const permit = blockedTable?.engine?.getF06RetainedPermit();
    const context = {
      tournament_id: this.tournamentId,
      engine_instance: INSTANCE_ID,
      manager_lease_generation: this.tournamentLeaseGeneration,
      blocked_table_id: blockedTable?.tableId ?? null,
      expected_wake: blockedTable?.wake ?? null,
      expected_original_permit_id: blockedTable?.original?.permit_id ?? null,
      expected_original_hand_number: blockedTable?.original?.hand_number ?? null,
      blocked_permit_id: permit?.binding.permit_id ?? null,
      blocked_hand_number: permit?.binding.hand_number ?? null,
      original_lease_generation: permit?.binding.lease_generation ?? null,
      held_seconds: seconds,
      held_since: new Date(this.satelliteQualifierBoundaryHeldSinceMs).toISOString(),
      pending_reason: reason,
      boundary_generation: this.satelliteQualifierBoundaryGeneration,
      tables: this.tableEngines.size,
    };
    // Detached from the sweep, but owned by its lifecycle: teardown drains it.
    this.satelliteBoundaryPageWrite = this.trackLifecycleJob(
      raiseFinancialAlert(
        'critical',
        'Tournament.satellite_boundary_held',
        message,
        context,
        dedupeKey,
        this.tournamentId
      ).then(async (raised) => {
        // The dedupe door returns the one open row unchanged, so a refresh
        // rewrites that row with the current reason; the keys the door and
        // the inbox read (channel, dedupe_key, entity_id) are kept.
        if (
          !raised.alertId ||
          !this.isRunning() ||
          (this.satelliteQualifierBoundaryPending &&
            context.boundary_generation !== this.satelliteQualifierBoundaryGeneration)
        )
          return;
        const { error } = await supabase
          .from('financial_alerts')
          .update({
            message,
            context: {
              ...context,
              channel: 'server_rpc',
              dedupe_key: dedupeKey,
              entity_id: this.tournamentId,
            },
          })
          .eq('id', raised.alertId)
          .eq('source', 'Tournament.satellite_boundary_held')
          .eq('resolved', false);
        if (error) throw new Error(`satellite_boundary_held_refresh_failed: ${error.message}`);
      })
    ).catch((error) =>
      reportError(error, 'Tournament.satellite_boundary_held_page_failed', {
        tournamentId: this.tournamentId,
      })
    );
  }

  protected observeSatelliteBoundary(
    progress: SatelliteBoundaryProgress,
    ownsHand = () => true
  ): void {
    if (
      !this.satelliteBoundaryMayHaveAlert ||
      (progress.kind === 'hand' && !this.isCohortSatellite())
    )
      return;
    const generation = this.satelliteQualifierBoundaryGeneration;
    const write = this.satelliteBoundaryPageWrite;
    const stillCurrent = () =>
      progress.kind === 'settlement' ||
      (this.isRunning() &&
        ownsHand() &&
        !this.satelliteQualifierBoundaryPending &&
        generation === this.satelliteQualifierBoundaryGeneration &&
        progress.startedAt > this.satelliteBoundaryLastReleaseMs);
    if (!stillCurrent()) return;
    void this.trackLifecycleJob(
      (async () => {
        await write;
        const finished = await observeSatelliteBoundaryProgress(
          this.tournamentId,
          progress,
          stillCurrent
        );
        if (finished && stillCurrent() && write === this.satelliteBoundaryPageWrite)
          this.satelliteBoundaryMayHaveAlert = false;
      })()
    ).catch((error) =>
      reportError(error, 'Tournament.satellite_boundary_held_close_failed', {
        tournamentId: this.tournamentId,
      })
    );
  }

  /**
   * A PAUSE THIS MANAGER ARMED IS THIS MANAGER'S TO GIVE BACK (2026-09-28).
   *
   * `prepareManagedTableEngineForPlay` arms an absolute `untilResumed` hold
   * from `onBreak`/`stageEndPause`, and the one thing that lifts it is the
   * loop in `resumeFromBreak()`. That loop runs ONCE, over `this.tableEngines`
   * as it stands at that instant, and the same call writes `onBreak = false` -
   * which makes `resumeFromBreak()` early-return for the rest of the event.
   * So the release is a single sweep at a single instant, and a dealer that is
   * not in the map at that instant is never offered it at all.
   *
   * There is a real window. `performManagedTableEngineRecovery` arms the
   * replacement BEFORE `await this.gameServer.replaceTableEngine(...)` - the
   * order `TournamentEngineRecovery.guard.test.ts` pins, because the dealer
   * must inherit the hold before it can be published - and joins it to
   * `tableEngines` only after that await returns. `resumeFromBreak()` has
   * awaits of its own (the durable clear, the `break_ended` broadcast), so it
   * can complete the whole release between the arm and the join and leave the
   * replacement holding a break that is over, with no caller left anywhere in
   * this manager that would look at it again.
   *
   * The release is therefore offered at the table's own park edge rather than
   * at the break's end instant: `onPauseReady` fires from inside
   * `awaitPauseGate()` the moment a dealer is physically parked waiting for
   * someone to lift its pause, it is wired on EVERY managed engine
   * (`wireEliminationWake`), and it is republished on every park. Not a timer
   * and not a sweep - the same causal edge `advanceHandForHandBarrier` and the
   * stage-end barrier already answer.
   *
   * `requiresExplicitPauseResume()` is the exact question, not an
   * approximation: the engine raises it only for the `untilResumed` shape only
   * this manager arms, and `resumeDealing()` lowers it on the way out, so it
   * reads true precisely while this manager still owes this table a release.
   */
  protected releaseManagedTablePauseIfUnowned(engine: ServerTableEngine): void {
    if (!this.running || !engine.requiresExplicitPauseResume()) return;
    if (this.successorDrainRequested) return;
    // Every authority that may still own this hold, in the order the arm
    // considered them. While one of these is true the pause has a living
    // owner and a release here would deal through it.
    if (this.onBreak || this.stageEndPause || this.handForHandActive) return;
    if (this.addOnDrainPending || (this.addOnBreakActive && this.addOnBreakOwnsPause)) return;
    if (this.mysteryActivationBoundaryPending) return;
    /**
     * THE CLOSE AT TWO IS A PAUSE AUTHORITY TOO (2026-11-07).
     *
     * closeBountyOnlyPkoAtTwo parks every table, then re-arms the park as an
     * untilResumed CLAIM once they are all parked, because a hand dealt after
     * the close would seat a player who has already finished second. Arming a
     * claim on an ALREADY PARKED dealer republishes its park edge
     * (pauseAfterHand -> notifyParkedPauseReadyIfDrained ->
     * offerExistingPauseReadyEdge), so this method was handed that claim in the
     * same tick it was armed, found none of the authorities above holding the
     * table - a bounty only PKO has no money bubble, so hand-for-hand is never
     * active on one - and released it. The table then dealt on through the
     * close and the runner-up lost the head Dan's rule says he keeps.
     *
     * The close is a living owner while it holds its park, exactly like a
     * break, and it gives the park back itself: on a rule refusal, or when its
     * bounded retries run out, it calls release() (bountyOnlyFinalTwo.ts), so
     * no claim is left here with nobody behind it.
     */
    if (this.bountyOnlyFinalTwoOwnsPause()) return;
    try {
      engine.resumeDealing();
    } catch (err) {
      reportError(err, 'TournamentManagerBase.managed_table_pause_release_failed', {
        tournamentId: this.tournamentId,
      });
    }
  }

  /** A replacement inherits every pause authority before it can deal. */
  protected prepareManagedTableEngineForPlay(engine: ServerTableEngine): void {
    this.holdManagedTableUntilBookedStart(engine);
    if (this.mysteryActivationBoundaryPending) {
      engine.pauseAfterHand(undefined, { beforeNextHand: true, untilResumed: true });
      this.mysteryActivationBoundaryEngines.add(engine);
    }
    if (this.successorDrainRequested) {
      engine.pauseAfterHand(undefined, { beforeNextHand: true, untilResumed: true });
      return;
    }
    // The day is ending: a replacement dealer inherits the stage-end pause
    // before it can deal, exactly as it inherits a synchronized break.
    if (this.stageEndPause || this.addOnDrainPending) {
      engine.pauseAfterHand(TournamentManagerBase.MAX_HEALTHY_PAUSE_MS, {
        beforeNextHand: true,
        untilResumed: true,
      });
      return;
    }
    if (this.addOnBreakActive && this.addOnBreakEndsAtMs > Date.now()) {
      // The absolute hold is independent of hand-for-hand's pause flag, so a
      // barrier resume cannot deal through an overlapping add-on break.
      engine.holdDealingUntil(this.addOnBreakEndsAtMs);
    }
    if (this.onBreak) {
      engine.pauseAfterHand(TournamentManagerBase.MAX_HEALTHY_PAUSE_MS, {
        beforeNextHand: true,
        untilResumed: true,
      });
      return;
    }
    if (this.addOnBreakActive && this.addOnBreakOwnsPause) {
      engine.pauseAfterHand(
        Math.max(
          1_000,
          this.addOnBreakEndsAtMs - Date.now() + TournamentManagerBase.LAST_HAND_GRACE_MS
        ),
        { beforeNextHand: true }
      );
      return;
    }
    if (this.handForHandActive) engine.pauseAfterHand();
  }

  /**
   * Retain one failed causal operation, not a fleet scanner. The timer names
   * both the durable table and (when present) the exact dead generation. A
   * healthy table has no timer and a superseded generation cannot touch its
   * successor.
   */
  private scheduleManagedTableEngineRecovery(
    tableId: string,
    expected: ServerTableEngine | null,
    lifecycle: TournamentLifecycleToken,
    reason: string
  ): void {
    if (!this.lifecycleIsCurrent(lifecycle)) {
      this.clearManagedTableEngineRecovery(tableId);
      return;
    }
    // What started this failure, for a page that met no refusal of its own.
    if (!this.tableAdmissionRecoveryReason?.has(tableId))
      this.tableAdmissionRecoveryReason?.set(tableId, String(reason).slice(0, 200));
    if (!this.tableAdmissionFailingSince.has(tableId)) {
      this.tableAdmissionFailingSince.set(tableId, Date.now());
    }
    if (this.tableEngineRecoveryTimers.has(tableId)) return;
    // Every retry that fails comes back here with no timer, so this is asked
    // once per retry: the table's own live path, not a sweep.
    this.pageTableAdmissionFailingIfDue(tableId);

    // A table whose dealer generation is being replaced is still a member of
    // the tournament.  Keep its durable id in an active hand-for-hand barrier
    // even when the dead engine has already left tableEngines.  Otherwise a
    // recovery that began just before the bubble was armed disappeared from
    // the expected roster and the remaining tables could deal an extra hand.
    if (this.handForHandActive) this.handForHandTableIds.add(tableId);

    const attempt = (this.tableEngineRecoveryAttempts.get(tableId) ?? 0) + 1;
    this.tableEngineRecoveryAttempts.set(tableId, attempt);
    // The wait comes from the table's failure streak, which outlives ready.
    const { delayMs } = this.tableRestartBackoff.recordFailure(tableId);
    let timer!: ReturnType<typeof setTimeout>;
    timer = this.setLifecycleTimeout(async () => {
      if (this.tableEngineRecoveryTimers.get(tableId) !== timer) return;
      this.tableEngineRecoveryTimers.delete(tableId);
      this.tableEngineRecoveryExpected.delete(tableId);
      if (!this.lifecycleIsCurrent(lifecycle)) {
        this.tableEngineRecoveryAttempts.delete(tableId);
        this.forgetAdmissionFailureUnlessRetrying(tableId);
        return;
      }

      try {
        if (expected) {
          if (this.tableEngines.get(tableId) !== expected) {
            this.tableEngineRecoveryAttempts.delete(tableId);
            this.forgetAdmissionFailureUnlessRetrying(tableId);
            return;
          }
          await this.recoverManagedTableEngine(
            tableId,
            expected,
            lifecycle,
            `${reason}:retry`,
            false
          );
          return;
        }

        if (this.tableEngines.has(tableId)) {
          this.tableEngineRecoveryAttempts.delete(tableId);
          this.forgetAdmissionFailureUnlessRetrying(tableId);
          return;
        }
        await this.admitMissingManagedTableEngine(tableId, lifecycle, `${reason}:retry`);
      } catch (error) {
        this.noteTableAdmissionRefusal(tableId, error);
        reportError(error, 'Tournament.table_engine_causal_retry_failed', {
          tournamentId: this.tournamentId,
          tableId,
          reason,
          attempt,
        });
        // A retry that ends here schedules no other: whoever replaced or
        // removed this generation owns the table now, so it no longer names
        // a failing admission (2026-10-03, 73834884: broken while its retry
        // failed, then reported "admission failing" on /health for hours).
        if (!this.lifecycleIsCurrent(lifecycle)) {
          this.forgetAdmissionFailureUnlessRetrying(tableId);
          return;
        }
        const incumbent = this.tableEngines.get(tableId);
        if (expected && incumbent !== expected) {
          this.forgetAdmissionFailureUnlessRetrying(tableId);
          return;
        }
        this.scheduleManagedTableEngineRecovery(tableId, incumbent ?? null, lifecycle, reason);
      }
    }, delayMs);
    this.tableEngineRecoveryTimers.set(tableId, timer);
    this.tableEngineRecoveryExpected.set(tableId, expected);
  }

  /** Admit a table retired after a failed start, after proving it is still live. */
  private async admitMissingManagedTableEngine(
    tableId: string,
    lifecycle: TournamentLifecycleToken,
    reason: string
  ): Promise<void> {
    if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.has(tableId)) return;

    const { data: table, error } = await supabase
      .from('tables')
      .select('id, tournament_id, status, is_deleted')
      .eq('id', tableId)
      .maybeSingle();
    this.assertLifecycleCurrent(lifecycle);
    if (error) throw new Error(`Tournament table recovery lookup failed: ${error.message}`);

    const wakeable =
      table &&
      table.tournament_id === this.tournamentId &&
      table.is_deleted !== true &&
      ['running', 'waiting', 'active'].includes(String(table.status ?? '').toLowerCase());
    if (!wakeable) {
      this.clearManagedTableEngineRecovery(tableId);
      this.tableRestartBackoff.forget(tableId);
      this.retireManagedTableFromHandForHand(tableId);
      return;
    }

    const fresh = this.createManagedTableEngine(tableId);
    fresh.setHub(tableStateHub);
    this.prepareManagedTableEngineForPlay(fresh);
    this.wireEliminationWake(fresh);
    try {
      this.admitManagedTableEngine(tableId, fresh);
      this.tableEngines.set(tableId, fresh);
      this.startManagedTableEngine(fresh, 'Tournament.table_engine_readmission_failed', {
        tableId,
        reason,
      });
    } catch (admissionError) {
      await fresh.stop().catch(() => undefined);
      this.gameServer.unregisterTournamentTableEngine(tableId, fresh);
      throw admissionError;
    }
  }

  private async recoverManagedTableEngine(
    tableId: string,
    engine: ServerTableEngine,
    lifecycle: TournamentLifecycleToken,
    reason: string,
    deferReadmission: boolean
  ): Promise<void> {
    const existing = this.tableEngineRecoveries.get(engine);
    if (existing) return existing;

    const operation = this.performManagedTableEngineRecovery(
      tableId,
      engine,
      lifecycle,
      reason,
      deferReadmission
    ).catch((error) => {
      if (this.lifecycleIsCurrent(lifecycle)) {
        const incumbent = this.tableEngines.get(tableId);
        if (incumbent === engine || !incumbent) {
          this.scheduleManagedTableEngineRecovery(tableId, incumbent ?? null, lifecycle, reason);
        }
      }
      throw error;
    });
    let tracked!: Promise<void>;
    tracked = operation.finally(() => {
      if (this.tableEngineRecoveries.get(engine) === tracked) {
        this.tableEngineRecoveries.delete(engine);
      }
    });
    this.tableEngineRecoveries.set(engine, tracked);
    return tracked;
  }

  /**
   * Name the clause one seat-move release certificate refused on, or clear the
   * name when it certified. Called by the certificate itself, immediately
   * before the clause it names is tested.
   */
  protected noteSeatMoveQuarantineRefusal(refusal: string | null): void {
    if (refusal === null) seatMoveQuarantineRefusals.delete(this);
    else seatMoveQuarantineRefusals.set(this, refusal);
  }

  /** Which clause the last seat-move release certificate refused on. */
  seatMoveQuarantineRefusal(): string | null {
    return seatMoveQuarantineRefusals.get(this) ?? null;
  }

  /**
   * Layer-three managers override this with exact UUID replay. Minimal test
   * harnesses have no seat-move ledger; they may proceed only when no concrete
   * engine reports a retained move boundary.
   */
  protected async resolveTournamentSeatMoveQuarantine(
    _tableId: string | null,
    engine: ServerTableEngine | null
  ): Promise<boolean> {
    const claimed = engine?.hasClaimedTournamentMoveBoundary() === true;
    this.noteSeatMoveQuarantineRefusal(claimed ? 'harness:claimed_move_boundary' : null);
    return !claimed;
  }

  /** Layer three owns the exact original permit's no-start/retirement receipt. */
  protected async recoverStoppedOriginalAdmission(
    _tableId: string,
    _engine: ServerTableEngine
  ): Promise<void> {}

  /**
   * A stopped original still holding an `attempted` permit of THIS lease
   * generation cannot be resolved by this generation (unprovedHandSuccessor.ts).
   * Let every other table finish the hand in front of its players, then hand
   * the event to a successor generation, whose admission replays the retained
   * hand or voids the unretained one through the platform's own doors.
   *
   * Returns true only when the hand-off was requested. While another table
   * still has cards in the air the ordinary causal retry asks again.
   */
  /**
   * A STUCK TABLE HANDS THE EVENT TO A FRESH GENERATION (2026-10-22).
   *
   * Midweek Bounty ec53ac10, table 9ca9c3a8: the 02:48 UTC database stall
   * (a migration looping on ACCESS EXCLUSIVE locks) killed the table with a
   * prepared hand whose cancellation it never heard back about. The database
   * did record the cancellation (permit never_started, cancellation row
   * present), but this generation's recovery never replaced the stopped
   * engine and never raised another error: eight players sat at a dead table
   * for over half an hour while the other tables dealt and the level held.
   *
   * GameServer asks for this when one of this manager's tables has had no
   * running dealer for several minutes. Every other table finishes the hand in
   * front of its players and parks; then the event is handed to a successor
   * generation, whose admission reads every table back from the database. It
   * is the same hand-off an unproved hand already uses.
   *
   * Returns true only when the hand-off was requested. Until every other table
   * is between hands, GameServer asks again on its next sweep.
   */
  /**
   * A STALLED BUST SWEEP HANDS THE EVENT TO A FRESH GENERATION (2026-10-22).
   *
   * Coffee Break Freeroll (PLO4) f5a98d7e, 16:17:04-16:40:33 UTC: one admitted
   * elimination sweep never settled. The scheduler deliberately keeps a live
   * sweep's slot (no concurrent writes), so for 23 minutes this manager
   * recorded no bust at all. 308 zero-chip players stayed `playing`, every
   * table break refused (source_roster_disagrees:bust_unrecorded) and every
   * re-admission refused (F06_MOVEMENT_ELIMINATION_UNPROVEN), six tables lost
   * their dealer and the SLO paged "Tables Have Stopped Dealing". Only the
   * stuck-table watchdog, ten minutes after the first table died, handed the
   * event on; the successor recorded the whole backlog within seconds.
   *
   * The stalled sweep is the defect, so it is now the trigger. GameServer asks
   * for this once a sweep has been in flight past
   * GameServer.STALLED_ELIMINATION_SWEEP_MS. Every table finishes the hand in
   * front of its players and parks, then the event goes to a successor
   * generation (fenced by lease generation, so the abandoned promise can never
   * write again), exactly as a stuck table does.
   *
   * Returns true only when the hand-off was requested.
   */
  getStalledEliminationSweep(now = Date.now()): {
    msInFlight: number;
    msBustWaiting: number;
    stage: number;
    step: string | null;
    msInStep: number;
  } | null {
    const msSweepInFlight =
      this.isProcessingEliminations && this.eliminationSweepStartedAt > 0
        ? now - this.eliminationSweepStartedAt
        : 0;
    // Every sweep yields to an in-flight boundary balance, so a hung one
    // holds the manager exactly as a hung sweep does (2026-11-06).
    const msBoundaryBalance =
      this.boundaryBalanceInFlight && this.boundaryBalanceStartedAt > 0
        ? now - this.boundaryBalanceStartedAt
        : 0;
    const msBustWaiting = this.bustAwaitingSinceMs > 0 ? now - this.bustAwaitingSinceMs : 0;
    if (msSweepInFlight <= 0 && msBoundaryBalance <= 0 && msBustWaiting <= 0) return null;
    if (msBoundaryBalance > msSweepInFlight) {
      return {
        msInFlight: msBoundaryBalance,
        msBustWaiting,
        stage: this.currentEliminationSweepStage(),
        step: 'boundary_balance',
        msInStep: msBoundaryBalance,
      };
    }
    const msInFlight = msSweepInFlight;
    const step = msInFlight > 0 ? (this.eliminationSweepStep ?? null) : null;
    return {
      msInFlight,
      msBustWaiting,
      stage: this.currentEliminationSweepStage(),
      step,
      msInStep:
        step && (this.eliminationSweepStepAt ?? 0) > 0 ? now - this.eliminationSweepStepAt : 0,
    };
  }

  /** The stage the in-flight sweep is in; the eliminations layer knows it. */
  protected currentEliminationSweepStage(): number {
    return -1;
  }

  // A successor request owns its pause until this exact manager retires.
  // Otherwise onPauseReady treats it as an abandoned tournament-break hold
  // and resumes each dealer before the rest of the field can finish draining.
  protected successorDrainRequested = false;
  private successorHandoffIssued = false;
  private successorDrainRequestedAtMs = 0;

  /**
   * The tables holding a requested successor drain that can never finish:
   * see successorDrainHeldOnlyByParkedTables. GameServer asks on its stuck
   * table sweep and rebuilds the manager from durable state, the same door
   * the dark-event sweep uses, minutes instead of a quarter of an hour later.
   */
  getSuccessorDrainHeldAtAPark(
    now = Date.now()
  ): { msRequested: number; tableIds: string[] } | null {
    if (!this.successorDrainRequested || this.successorHandoffIssued || !this.isRunning())
      return null;
    // A park edge that raced the last request is honoured before any verdict.
    if (this.completeSuccessorDrain()) return null;
    const tableIds = successorDrainHeldOnlyByParkedTables({
      requestedAtMs: this.successorDrainRequestedAtMs,
      handoffIssued: this.successorHandoffIssued,
      nowMs: now,
      tables: this.tableEngines,
    });
    return tableIds ? { msRequested: now - this.successorDrainRequestedAtMs, tableIds } : null;
  }

  private requestSuccessorDrain(): boolean {
    if (!this.isRunning()) return false;
    const alreadyRequested = this.successorDrainRequested;
    this.successorDrainRequested = true;
    if (!alreadyRequested) this.successorDrainRequestedAtMs = Date.now();
    for (const table of this.tableEngines.values()) {
      if (table.isRunning())
        table.pauseAfterHand(undefined, { beforeNextHand: true, untilResumed: true });
    }
    this.completeSuccessorDrain();
    // Acceptance reserves the caller's existing bounded handoff allowance.
    // The last park edge completes it; repeated requests spend no allowance.
    return !alreadyRequested;
  }

  private completeSuccessorDrain(): boolean {
    if (!this.successorDrainRequested || this.successorHandoffIssued || !this.isRunning())
      return false;
    for (const table of this.tableEngines.values()) {
      if (
        table.isRunning() &&
        !table.isBetweenHands() &&
        table.isPreparedOriginalParkedForSuccessor?.() !== true
      )
        return false;
    }
    // Mark before calling the owner: a synchronous callback or duplicate park
    // edge must never submit another handoff of this generation.
    this.successorHandoffIssued = true;
    console.info(
      `[Tournament:${this.tournamentId.slice(0, 8)}] Every live table drained; handing the event to a successor generation`
    );
    this.gameServer.handTournamentToSuccessorGeneration(this.tournamentId, this);
    return true;
  }

  requestSuccessorForStalledEliminationSweep(): boolean {
    if (
      !this.isProcessingEliminations &&
      !this.boundaryBalanceInFlight &&
      this.bustAwaitingSinceMs <= 0
    )
      return false;
    return this.requestSuccessorDrain();
  }

  requestSuccessorForStuckTable(tableId: string): boolean {
    // A successor sees the same closed policy. Keep the exact owner available
    // for an explicit close/drain request instead of cycling its generation.
    if (this.tableAdmissionPolicyClosure?.has(tableId)) return false;
    if (!this.tableEngines.has(tableId) && !this.tableAdmissionFailingSince.has(tableId))
      return false;
    const stuck = this.tableEngines.get(tableId);
    if (stuck?.isRunning()) return false;
    return this.requestSuccessorDrain();
  }

  private handUnprovedOriginalToSuccessorGeneration(engine: ServerTableEngine): boolean {
    if (
      !unprovedHandNeedsSuccessorGeneration({
        permit: engine.getF06RetainedPermit?.(),
        managerLeaseGeneration: this.tournamentLeaseGeneration,
        engineReleasedProcessOwnership: engine.hasReleasedProcessOwnership(),
      })
    )
      return false;
    // Not awaited: the manager's stop drains this very recovery job.
    this.requestSuccessorDrain();
    return this.successorDrainRequested;
  }

  private handUnretainedOriginalStopToSuccessorGeneration(engine: ServerTableEngine): boolean {
    if (
      !unretainedOriginalStopNeedsSuccessorGeneration({
        permit: engine.getF06RetainedPermit?.(),
        managerLeaseGeneration: this.tournamentLeaseGeneration,
        engineReleasedProcessOwnership: engine.hasReleasedProcessOwnership(),
        engineRetainsUnprovenOriginalHandCustody:
          engine.retainsUnprovenOriginalHandCustodyAfterStop?.() === true,
        engineHasClaimedTournamentMoveBoundary:
          engine.hasClaimedTournamentMoveBoundary?.() !== false,
        engineHasSettlementInFlight: engine.hasSettlementInFlight?.() !== false,
      })
    )
      return false;
    // Not awaited: the manager's stop drains this very recovery job.
    this.requestSuccessorDrain();
    return this.successorDrainRequested;
  }

  private async performManagedTableEngineRecovery(
    tableId: string,
    engine: ServerTableEngine,
    lifecycle: TournamentLifecycleToken,
    reason: string,
    deferReadmission: boolean
  ): Promise<void> {
    if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.get(tableId) !== engine) return;

    // Stop and join the exact generation before deciding whether it may be
    // replaced. A watchdog kill can race a lost seat-move response; teardown
    // must preserve that claimed owner while draining its accepted RPC, then
    // the manager replays the exact UUID against this stopped quarantine.
    try {
      await engine.stop();
    } catch (error) {
      if (!engine.hasReleasedProcessOwnership()) {
        if (
          this.lifecycleIsCurrent(lifecycle) &&
          this.tableEngines.get(tableId) === engine &&
          this.handUnretainedOriginalStopToSuccessorGeneration(engine)
        ) {
          reportError(error, 'Tournament.table_engine_unretained_original_successor_requested', {
            tournamentId: this.tournamentId,
            tableId,
            reason,
          });
          return;
        }
        throw error;
      }
      reportError(error, 'Tournament.table_engine_recovery_cleanup_failed', {
        tableId,
        reason,
      });
    }
    if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.get(tableId) !== engine) return;
    if (this.successorDrainRequested && this.completeSuccessorDrain()) return;
    // A retained unknown BEGIN belongs to this failed original. Resolve it
    // through its existing custody owner now, rather than waiting for this
    // table's turn in the ordinary balance pass. Retirement may remove or
    // continue the table, so the same exact-owner check follows the await.
    await this.recoverStoppedOriginalAdmission(tableId, engine);
    if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.get(tableId) !== engine) return;
    if (this.successorDrainRequested && this.completeSuccessorDrain()) return;
    if (!(await this.resolveTournamentSeatMoveQuarantine(tableId, engine))) {
      if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.get(tableId) !== engine) return;
      if (this.handUnprovedOriginalToSuccessorGeneration(engine)) return;
      this.requestEliminationSweep('seat_move_outcome_pending');
      this.scheduleManagedTableEngineRecovery(tableId, engine, lifecycle, reason);
      return;
    }
    if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.get(tableId) !== engine) return;
    if (this.successorDrainRequested && this.completeSuccessorDrain()) return;

    /* A REPEAT DEATH WAITS ITS TURN (2026-10-17). A runtime death on a table
       that has been healthy is replaced at once, below. A death on a table
       whose last replacement never stayed up is the same failure again, and
       rebuilding it on the spot is the loop TableRestartBackoff describes, so
       it takes the failed-start route: retire, then a backed-off re-admission.
       Stopped time-bank custody still needs its exact successor now. */
    const repeating = !deferReadmission && this.tableRestartBackoff.isRepeating(tableId);
    if ((deferReadmission || repeating) && !engine.hasUnretiredStoppedTimeBankCustody()) {
      if (!this.gameServer.unregisterTournamentTableEngine(tableId, engine)) {
        const ownershipError = new Error(
          `Tournament ${this.tournamentId} lost table ${tableId} while retiring a failed engine start`
        );
        void this.stop().catch((error) =>
          reportError(error, 'Tournament.table_engine_ownership_loss_cleanup_failed', { tableId })
        );
        throw ownershipError;
      }
      this.tableEngines.delete(tableId);
      this.scheduleManagedTableEngineRecovery(tableId, null, lifecycle, reason);
      return;
    }

    // Replaced at once, but the death still opens (or extends) the streak.
    this.tableRestartBackoff.recordFailure(tableId);
    const fresh = this.createManagedTableEngine(tableId);
    fresh.setHub(tableStateHub);
    this.prepareManagedTableEngineForPlay(fresh);
    this.wireEliminationWake(fresh);
    let replaced = false;
    try {
      replaced = await this.gameServer.replaceTableEngine(tableId, engine, fresh);
    } catch (error) {
      await fresh.stop().catch(() => undefined);
      throw error;
    }
    if (!replaced) {
      await fresh.stop().catch(() => undefined);
      // A false result can race any mutable boundary flag. If both registries
      // still name the exact incumbent, causally defer; ownership was not lost.
      if (
        this.tableEngines.get(tableId) === engine &&
        this.gameServer.ownsTournamentTableEngine(tableId, engine)
      ) {
        this.requestEliminationSweep('seat_move_outcome_pending');
        this.scheduleManagedTableEngineRecovery(tableId, engine, lifecycle, reason);
        return;
      }
      if (this.lifecycleIsCurrent(lifecycle) && this.tableEngines.get(tableId) === engine) {
        const ownershipError = new Error(
          `Tournament ${this.tournamentId} lost table ${tableId} during generation replacement`
        );
        void this.stop().catch((error) =>
          reportError(error, 'Tournament.table_engine_ownership_loss_cleanup_failed', { tableId })
        );
        throw ownershipError;
      }
      return;
    }

    if (!this.lifecycleIsCurrent(lifecycle) || this.tableEngines.get(tableId) !== engine) {
      await fresh.stop().catch(() => undefined);
      this.gameServer.unregisterTournamentTableEngine(tableId, fresh);
      return;
    }
    this.tableEngines.set(tableId, fresh);
    this.startManagedTableEngine(fresh, 'Tournament.table_engine_restart_failed', {
      tableId,
      reason,
    });
  }

  /** Layer three owns the exact terminal park/receipt contract. */
  protected async continueExcludedNoStartTable(
    _tableId: string,
    _engine: ServerTableEngine,
    _current: () => boolean
  ): Promise<boolean> {
    return false;
  }

  protected async readmitContinuedNoStartTable(
    tableId: string,
    engine: ServerTableEngine
  ): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (
      !lifecycle ||
      !this.lifecycleIsCurrent(lifecycle) ||
      this.tableEngines.get(tableId) !== engine ||
      !this.gameServer.ownsTournamentTableEngine(tableId, engine)
    )
      throw new Error('F06 continued source owner changed');
    // If this original's restart event requested the disposition, that
    // exact recovery will replace it after the receipt returns. Joining it
    // here would make the continuation await its own caller.
    if (this.tableEngineRecoveries.has(engine)) return;
    await this.recoverManagedTableEngine(
      tableId,
      engine,
      lifecycle,
      'f06_no_start_continued',
      false
    );
  }

  /**
   * The database refused this table a hand because a table break names it as
   * its source. Layer three owns the move boundary that break is waiting for;
   * the base manager has no break authority and does nothing.
   */
  protected holdSourceForItsBreak(_tableId: string, _engine: ServerTableEngine): void {}

  /**
   * Take over the process-local retirement reservations an earlier, retired
   * generation of this event left behind (2026-09-29). The base manager has
   * no F06 break door; TournamentManager proves each one against the durable
   * break row under this generation's lease and GameServer yields it.
   */
  protected async adoptAbandonedRetirementCustody(
    _lifecycle: TournamentLifecycleToken
  ): Promise<void> {}

  /** A manager is not torn down until every table start it launched has settled. */
  protected async startParkedMovementEngine(
    _engine: ServerTableEngine,
    _tableId: string,
    _tableLifecycle: string,
    _current: () => boolean
  ): Promise<void> {
    throw new Error('f06_movement_admission_unavailable');
  }

  protected startManagedTableEngine(
    engine: ServerTableEngine,
    errorContext: string,
    metadata?: Record<string, unknown>
  ): void {
    const lifecycle = this.lifecycleEpoch.current();
    const tableId = this.tableIdForManagedEngine(engine);
    this.holdManagedTableUntilBookedStart(engine);
    if (tableId && this.isCohortSatellite()) {
      // Adoption cannot infer that a previous manager left more players than
      // tickets. Read the serialized state before this generation deals.
      this.holdSatelliteQualifierBoundary();
    }
    // The opening slot is released when the dealer's start-up reads are done
    // (ready), or when the start ends without getting there; the gate's
    // horizon bounds both (awaitTableOpeningWave).
    const releaseOpeningSlot = () => this.releaseTableOpeningSlot(engine);
    const leaseGeneration = this.tournamentLeaseGeneration;
    const current = () =>
      !!lifecycle &&
      !!tableId &&
      this.lifecycleIsCurrent(lifecycle) &&
      this.tournamentLeaseGeneration === leaseGeneration &&
      this.tableEngines.get(tableId) === engine &&
      this.gameServer.ownsTournamentTableEngine(tableId, engine);
    let readingOriginal = true;
    let deferredOriginal = false;
    const start = async () => {
      if (!lifecycle || !tableId || !leaseGeneration)
        throw new Error('f06_engine_admission_identity_missing');
      if (!current() || !this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId))
        throw new Error('f06_engine_admission_fenced');
      /* THE OPENING BUDGET (Dan 2026-11-05, fix 4: wave starts for big
         tournaments). Every dealer start below is a burst of database reads
         and, soon after, the first hand's lock-sensitive writes. Two 60-table
         launches in the same minute used to put ~120 of those on the database
         at once; the reads queued past the 180 s zombie line and 115 tables
         were rebuilt (2026-10-27 13:33Z). One process-wide gate admits starts
         in waves (tableOpenWaves.ts) before the first read; every proof and
         fence below then runs exactly as before, rechecked after the wait. */
      await this.awaitTableOpeningWave(engine, tableId, current);
      if (!current() || !this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId))
        throw new Error('f06_engine_admission_fenced');
      // Retained originals must finish before the existing unresolved-permit
      // admission refusal. This never reconstructs or cancels a missing hand.
      await resumeRetainedHandSubmission(tableId, INSTANCE_ID, leaseGeneration);
      if (!current() || !this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId))
        throw new Error('f06_engine_admission_fenced');
      let { data, error } = await supabase.rpc('fn_f06_hand_number_state', {
        p_tournament_id: this.tournamentId,
        p_lease_generation: leaseGeneration,
        p_table_id: tableId,
      });
      let state = data as {
        ok?: boolean;
        table_id?: string;
        lifecycle?: string;
        can_reserve?: boolean;
        blocked_reason?: string | null;
        used_hand_number_max?: string;
        unresolved_permit?: unknown;
        next_hand_number_candidate?: string | null;
      } | null;
      let originalContinuation: PrivateHandContinuation | null = null;
      if (
        current() &&
        !error &&
        state?.ok === true &&
        state.table_id === tableId &&
        state.can_reserve === false &&
        state.blocked_reason === 'hand_permit_unresolved'
      ) {
        // Claim the exact private original before any abandoned-generation
        // disposition. A missing or unreadable acknowledgement stays held.
        originalContinuation = await bindTournamentDataAuthority(
          { tournamentId: this.tournamentId, leaseGeneration },
          async () =>
            (await claimHandContinuation(this.tournamentId, leaseGeneration, tableId, current)) ??
            (await claimLegacyRiverContinuation(
              this.tournamentId,
              leaseGeneration,
              tableId,
              current
            ))
        )();
        if (originalContinuation) {
          const permit = state.unresolved_permit as Record<string, unknown> | null;
          const original = originalContinuation.original;
          if (
            !current() ||
            !permit ||
            original.table_id !== tableId ||
            original.tournament_id !== this.tournamentId ||
            original.lifecycle !== state.lifecycle ||
            original.permit_id !== permit.permit_id ||
            original.hand_number !== String(permit.hand_number) ||
            original.custody_id !== permit.custody_id ||
            original.lease_generation !== permit.generation ||
            permit.state !== 'reserved' ||
            permit.evidence_id !== null
          )
            throw new Error('f06_recovered_original_projection_unproven');
        }
      }
      readingOriginal = false;
      if (
        current() &&
        !error &&
        state?.ok === true &&
        state.table_id === tableId &&
        state.can_reserve === false &&
        state.blocked_reason === 'source_excluded' &&
        state.unresolved_permit === null &&
        state.next_hand_number_candidate === null &&
        typeof state.lifecycle === 'string' &&
        /^[1-9][0-9]{0,18}$/.test(state.lifecycle) &&
        BigInt(state.lifecycle) <= 9223372036854775807n
      ) {
        if (await this.continueExcludedNoStartTable(tableId, engine, current)) {
          if (!current()) throw new Error('F06 continued startup owner changed');
          await this.readmitContinuedNoStartTable(tableId, engine);
          return;
        }
        // Ordinary multi-table custody remains reachable after explicit no-start noneligibility.
        await this.startParkedMovementEngine(engine, tableId, state.lifecycle, current);
        return;
      }
      /**
       * A DEAD GENERATION'S HAND IS DECIDED WHERE THE REFUSAL IS MET
       * (2026-09-25).
       *
       * This is the line that has been refusing every wedged table, every
       * fifteen seconds, for days: a reserved permit of a generation that is
       * no longer the lease holder makes `blocked_reason` read
       * `hand_permit_unresolved`, and `f06_engine_admission_unproven` is
       * correct - the projection is genuinely unproven and nothing may deal on
       * it. What was missing is that nothing here ever DECIDED the permit. The
       * abandoned-generation door was asked once, during adoption, and
       * `resumeLifecycle` runs exactly once per manager, so any adoption whose
       * single ask ended without a decision left the table blocked for the
       * whole life of that manager. On the 15:29 cutover that was 526 tables
       * in 388 events, holding 2,061 seated players, and the door was never
       * requested once.
       *
       * So ask it here, from the admission that is already being refused, and
       * after an acknowledged decision re-read the authoritative state once
       * and prove this same admission normally. Refused or unknown outcomes
       * retain the original admission refusal. This is not a sweep, a
       * healer or a repair job (CLAUDE.md 10.12) - it is this table's own live
       * path deciding the thing that blocks this table, at the moment it is
       * blocked, through the platform's own idempotent door. The receipt is
       * derived from (event, dead generation), so a second ask replays the
       * first rather than minting anything; a rule the door names is asked
       * once and never again by this manager; and an undecided answer is asked
       * again no sooner than the cooldown, because the admission's own
       * fifteen-second cadence must not become the door's.
       */
      if (
        current() &&
        !error &&
        state?.ok === true &&
        state.table_id === tableId &&
        state.can_reserve === false &&
        state.blocked_reason === 'hand_permit_unresolved' &&
        originalContinuation === null
      ) {
        const abandoned = abandonedPermitGeneration(
          state,
          this.tournamentId,
          tableId,
          leaseGeneration
        );
        if (abandoned) {
          const last = this.abandonedGenerationAskedAt.get(abandoned);
          const cooldown =
            last?.ask === 'refused'
              ? TournamentManagerBase.ABANDONED_GENERATION_REFUSED_COOLDOWN_MS
              : TournamentManagerBase.ABANDONED_GENERATION_ADMISSION_COOLDOWN_MS;
          if (last === undefined || Date.now() - last.at >= cooldown) {
            this.abandonedGenerationAskedAt.set(abandoned, { at: Date.now(), ask: 'undecided' });
            const ask = await this.decideAbandonedGeneration(
              lifecycle,
              abandoned,
              [tableId],
              leaseGeneration
            );
            this.abandonedGenerationAskedAt.set(abandoned, { at: Date.now(), ask });
            if (ask === 'decided') {
              // The receipt decides custody, not the next dealer's projection.
              // Re-read once under this same owner, then apply every ordinary
              // admission check below to the authoritative post-disposition state.
              if (
                !current() ||
                !this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId)
              )
                throw new Error('f06_engine_admission_fenced');
              const refreshed = await supabase.rpc('fn_f06_hand_number_state', {
                p_tournament_id: this.tournamentId,
                p_lease_generation: leaseGeneration,
                p_table_id: tableId,
              });
              data = refreshed.data;
              error = refreshed.error;
              state = data as typeof state;
              if (
                !current() ||
                !this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId)
              )
                throw new Error('f06_engine_admission_fenced');
            }
          }
        }
      }
      if (
        !current() ||
        error ||
        !state ||
        state.ok !== true ||
        state.table_id !== tableId ||
        (!originalContinuation && state.can_reserve !== true) ||
        (!originalContinuation && state.blocked_reason !== null) ||
        typeof state.lifecycle !== 'string' ||
        !/^[1-9][0-9]{0,18}$/.test(state.lifecycle) ||
        BigInt(state.lifecycle) > 9223372036854775807n
      )
        throw new Error('f06_engine_admission_unproven');
      // The singular projection is backed by f06_one_hand(table_id) WHERE
      // state='reserved', across every lifecycle and owner generation.
      if (
        (!originalContinuation && state.unresolved_permit !== null) ||
        typeof state.used_hand_number_max !== 'string' ||
        !/^(0|[1-9][0-9]{0,18})$/.test(state.used_hand_number_max) ||
        BigInt(state.used_hand_number_max) >= BigInt(Number.MAX_SAFE_INTEGER) ||
        (!originalContinuation &&
          (typeof state.next_hand_number_candidate !== 'string' ||
            !/^[1-9][0-9]{0,18}$/.test(state.next_hand_number_candidate) ||
            BigInt(state.next_hand_number_candidate) !==
              BigInt(state.used_hand_number_max) + 1n)) ||
        (originalContinuation !== null &&
          BigInt(originalContinuation.original.hand_number) > BigInt(state.used_hand_number_max))
      )
        throw new Error('f06_startup_permit_projection_unproven');
      const tableLifecycle = state.lifecycle;
      const handHighWater = BigInt(state.used_hand_number_max);
      const custodyId = nodeCrypto.randomUUID();
      const handAuthority = { tournamentId: this.tournamentId, leaseGeneration };
      engine.installF06Allocator(
        custodyId,
        bindTournamentDataAuthority(handAuthority, async () => {
          const { data: allocation, error: allocationError } = await supabase.rpc(
            'fn_f06_allocate_hand_number',
            {
              p_tournament_id: this.tournamentId,
              p_lease_generation: leaseGeneration,
              p_table_id: tableId,
            }
          );
          const a = allocation as {
            ok?: boolean;
            reason?: string | null;
            table_id?: string;
            lifecycle?: string;
            hand_number?: unknown;
            hand_number_high_water?: unknown;
          } | null;
          /**
           * A TABLE EXCLUDED BY ITS OWN BREAK WAITS FOR THE BREAK (2026-09-26).
           * `source_excluded` is not an unproven allocation: it is the
           * database saying a break row for this table exists and no hand may
           * start here until that break is acknowledged or withdrawn. Asking
           * again cannot change the answer. Name it, fence this dealer for
           * the break, and wake the Manager so the break is claimed.
           */
          if (current() && !allocationError && a?.ok === false && a.reason === 'source_excluded') {
            this.holdSourceForItsBreak(tableId, engine);
            throw new Error('f06_source_excluded_by_break');
          }
          if (
            !current() ||
            allocationError ||
            !a ||
            a.ok !== true ||
            a.table_id !== tableId ||
            a.lifecycle !== tableLifecycle ||
            typeof a.hand_number !== 'string' ||
            !/^[1-9][0-9]{0,18}$/.test(a.hand_number) ||
            BigInt(a.hand_number) > BigInt(Number.MAX_SAFE_INTEGER) ||
            typeof a.hand_number_high_water !== 'string' ||
            !/^(0|[1-9][0-9]{0,18})$/.test(a.hand_number_high_water) ||
            BigInt(a.hand_number) <= BigInt(a.hand_number_high_water)
          )
            throw new Error('f06_allocation_unproven');
          return Number(a.hand_number);
        }),
        () => current() && this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId),
        tableLifecycle
      );
      engine.installF06OwnReservedPermitReconciler(
        bindTournamentDataAuthority(
          handAuthority,
          async (): Promise<F06OwnReservedReconcileOutcome> => {
            if (!current()) return 'skipped';
            const probe = await supabase.rpc('fn_f06_hand_number_state', {
              p_tournament_id: this.tournamentId,
              p_lease_generation: leaseGeneration,
              p_table_id: tableId,
            });
            const st = probe.data as {
              ok?: boolean;
              table_id?: string;
              lifecycle?: string;
              can_reserve?: boolean;
              blocked_reason?: string | null;
              unresolved_permit?: Record<string, unknown> | null;
            } | null;
            if (
              !current() ||
              probe.error ||
              !st ||
              st.ok !== true ||
              st.table_id !== tableId ||
              st.lifecycle !== tableLifecycle ||
              st.can_reserve !== false ||
              st.blocked_reason !== 'hand_permit_unresolved'
            )
              return 'none';
            const permit = st.unresolved_permit;
            // CUSTODY GATE: resolve ONLY this dealer's own current generation's
            // never-started reserved row. Any other generation is the
            // abandoned-generation door's business, never this live dealer's.
            if (
              !permit ||
              permit.state !== 'reserved' ||
              permit.evidence_id !== null ||
              permit.generation !== leaseGeneration ||
              permit.tournament_id !== this.tournamentId ||
              permit.table_id !== tableId ||
              permit.lifecycle !== tableLifecycle ||
              typeof permit.permit_id !== 'string' ||
              typeof permit.hand_number !== 'string' ||
              typeof permit.custody_id !== 'string'
            )
              return 'foreign';
            const permitId = permit.permit_id as string;
            const handNumber = permit.hand_number as string;
            const custodyId = permit.custody_id as string;
            // Evidence-guarded cancel: fn_f06_cancel_prepared_hand refuses any
            // permit carrying start evidence (dispatch, atomic commit, history,
            // snapshot, private state, hole cards), so a started or committed
            // hand is never cancelled; it is idempotent on the permit_id.
            const cancelled = await supabase.rpc('fn_f06_cancel_prepared_hand', {
              p_tournament_id: this.tournamentId,
              p_lease_generation: leaseGeneration,
              p_table_id: tableId,
              p_lifecycle: tableLifecycle,
              p_permit_id: permitId,
              p_hand_number: handNumber,
              p_custody_id: custodyId,
            });
            if (!current()) return 'skipped';
            if (cancelled.error) return 'evidence';
            const done = cancelled.data as Record<string, unknown> | null;
            if (
              !done ||
              done.ok !== true ||
              done.state !== 'never_started' ||
              done.permit_id !== permitId ||
              done.generation !== leaseGeneration ||
              done.hand_number !== handNumber
            )
              return 'none';
            return 'resolved';
          }
        )
      );
      const PREPARED_F06_HAND_STATE_MAX_AGE_MS = 10_000;
      const readFreshHandState = () =>
        supabase.rpc('fn_f06_hand_number_state', {
          p_tournament_id: this.tournamentId,
          p_lease_generation: leaseGeneration,
          p_table_id: tableId,
        });
      let prefetchedHandState: {
        startedAtMs: number;
        promise: Promise<Awaited<ReturnType<typeof readFreshHandState>>>;
      } | null = null;
      engine.installF06HandStatePrefetch?.(
        bindTournamentDataAuthority(handAuthority, async () => {
          if (!current()) return;
          const startedAtMs = Date.now();
          const promise = Promise.resolve(readFreshHandState());
          // Observe errors so a discarded prefetch never becomes an unhandled rejection.
          promise.catch(() => undefined);
          prefetchedHandState = { startedAtMs, promise };
          await promise;
        }),
        () => {
          prefetchedHandState = null;
        }
      );
      engine.installF06HandAdmission(
        bindTournamentDataAuthority(handAuthority, async (handNumber: string) => {
          const pendingPrefetch = prefetchedHandState;
          prefetchedHandState = null;
          let refreshed: Awaited<ReturnType<typeof readFreshHandState>> | null = null;
          if (
            pendingPrefetch &&
            Date.now() - pendingPrefetch.startedAtMs <= PREPARED_F06_HAND_STATE_MAX_AGE_MS
          ) {
            try {
              const candidate = await pendingPrefetch.promise;
              const candidateData = candidate.data as typeof state;
              const usable =
                !candidate.error &&
                candidateData?.ok === true &&
                candidateData.table_id === tableId &&
                (candidateData.blocked_reason === 'source_excluded' ||
                  (candidateData.lifecycle === tableLifecycle &&
                    candidateData.can_reserve === true &&
                    candidateData.blocked_reason === null &&
                    candidateData.unresolved_permit === null));
              if (usable) refreshed = candidate;
            } catch {
              refreshed = null;
            }
          }
          if (!refreshed) {
            refreshed = await readFreshHandState();
          }
          const latest = refreshed.data as typeof state;
          if (
            current() &&
            !refreshed.error &&
            latest?.ok === true &&
            latest.table_id === tableId &&
            latest.blocked_reason === 'source_excluded'
          ) {
            this.holdSourceForItsBreak(tableId, engine);
            throw new Error('f06_source_excluded_by_break');
          }
          if (
            !current() ||
            refreshed.error ||
            !latest ||
            latest.ok !== true ||
            latest.table_id !== tableId ||
            latest.lifecycle !== tableLifecycle ||
            latest.can_reserve !== true ||
            latest.blocked_reason !== null ||
            latest.unresolved_permit !== null ||
            typeof latest.used_hand_number_max !== 'string' ||
            !/^(0|[1-9][0-9]{0,18})$/.test(latest.used_hand_number_max) ||
            BigInt(latest.used_hand_number_max) >= BigInt(Number.MAX_SAFE_INTEGER)
          )
            throw new Error('f06_fresh_hand_projection_unproven');
          if (BigInt(handNumber) <= BigInt(latest.used_hand_number_max))
            throw new Error('f06_allocator_below_durable_floor');
          if (BigInt(handNumber) <= handHighWater)
            throw new Error('f06_allocator_below_durable_floor');
          return new F06HandPermit(
            {
              tournament_id: this.tournamentId,
              lease_generation: leaseGeneration,
              table_id: tableId,
              lifecycle: tableLifecycle,
              permit_id: nodeCrypto.randomUUID(),
              hand_number: handNumber,
              custody_id: custodyId,
            },
            async (name, input) => {
              const result = await supabase.rpc(name, input);
              return { data: result.data, error: result.error };
            },
            current
          );
        })
      );
      if (!current() || !this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId))
        throw new Error('f06_engine_admission_fenced');
      if (originalContinuation) {
        engine.installOriginalHandContinuation(
          originalContinuation,
          new F06HandPermit(
            originalContinuation.original,
            async (name, input) => {
              const result = await supabase.rpc(name, input);
              return { data: result.data, error: result.error };
            },
            current,
            () => false,
            leaseGeneration
          )
        );
        // Another table of this dead generation may have met a conservative
        // refusal while this original was still unfinished. Its next normal
        // admission must observe the accepted hand without a stale cooldown.
        this.recoveredOriginalAdmissions.set(tableId, {
          engine,
          generation: originalContinuation.original.lease_generation,
        });
      }
      if (this.successorDrainRequested) this.prepareManagedTableEngineForPlay(engine);
      await engine.start();
    };
    const operation = (async () => {
      let deadline: number | undefined;
      for (;;) {
        try {
          return await start();
        } catch (error) {
          if (
            !readingOriginal ||
            !tableId ||
            !lifecycle ||
            !(
              error instanceof HandContinuationClaimFrozenError ||
              error instanceof RetainedHandSubmissionFrozenError
            ) ||
            error.tableId !== tableId
          )
            throw error;
          // Neither RPC admits a successor while frozen. Return its opening
          // slot now; the normal opening wave and every original proof run
          // again from the beginning before this unstarted wrapper can play.
          deferredOriginal = true;
          releaseOpeningSlot();
          deadline ??=
            performance.now() + TournamentManagerBase.ABANDONED_GENERATION_FREEZE_CEILING_MS;
          do {
            if (!current() || lifecycle.signal.aborted) return;
            if (!this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId))
              throw new Error('f06_engine_admission_fenced');
            const remaining = deadline - performance.now();
            if (remaining <= 0) throw error;
            await this.waitForStageThaw(lifecycle, Math.min(remaining, 5_000));
          } while (isMaintenanceFrozen());
          if (!current() || lifecycle.signal.aborted) return;
          if (performance.now() >= deadline) throw error;
          deferredOriginal = false;
        }
      }
    })().catch(async (error) => {
      /* DIAMOND ARENA IS CLOSED ON PURPOSE (owner, 2026-10-31). A Diamond
         tournament table whose arena has tournaments_enabled=false is not a
         failing admission: retire this generation quietly - no report, no
         recorded refusal, no retry timer, no table_admission_failing page -
         and say so once per table at info. */
      if (tableId && engine.getStartupTournamentPolicyRefusal?.()) {
        noteDiamondTournamentTableSkipped(tableId, this.tournamentId);
        if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return;
        await this.retireClosedDiamondTournamentTable(tableId, engine);
        return;
      }
      reportError(error, errorContext, metadata);
      if (tableId) this.noteTableAdmissionRefusal(tableId, error);
      if (!lifecycle || !tableId || !this.lifecycleIsCurrent(lifecycle)) return;
      await this.recoverManagedTableEngine(tableId, engine, lifecycle, 'engine_start_failed', true);
    });
    // runJob below reports a failed recovery; this copy only frees the slot.
    void operation.finally(releaseOpeningSlot).catch(() => {});
    let runJob!: Promise<void>;
    runJob = operation.finally(() => this.tableEngineRunJobs.delete(runJob));
    this.tableEngineRunJobs.add(runJob);
    void runJob.catch((error) =>
      reportError(error, 'Tournament.table_engine_start_recovery_failed', {
        ...metadata,
        tableId,
      })
    );

    // start() may intentionally wait for a second player for minutes. Manager
    // admission needs the earlier authoritative-ready edge: configuration and
    // the first waiting snapshot are loaded, so the table is connectable even
    // though it is not yet dealable.
    const readiness = engine.ready.then((ready) => {
      if (!ready) throw new Error(`Tournament table ${tableId ?? 'unknown'} was never ready`);
      if (tableId && this.tableEngines.get(tableId) === engine) {
        this.clearManagedTableEngineRecovery(tableId);
        // Ready is the early edge, not proof: start the stability clock.
        this.tableRestartBackoff.recordReady(tableId);
      }
    });
    void engine.ready.finally(releaseOpeningSlot).catch(() => {});
    let tableStart!: Promise<void>;
    tableStart = readiness.finally(() => this.tableEngineStartJobs.delete(tableStart));
    this.tableEngineStartJobs.add(tableStart);
    void tableStart.catch((error) => {
      if (deferredOriginal && (!current() || lifecycle?.signal.aborted)) return;
      // A closed Diamond arena is reported once, at info, by the start path.
      if (engine.getStartupTournamentPolicyRefusal?.()) return;
      reportError(error, 'Tournament.table_engine_never_ready', {
        ...metadata,
        tableId,
      });
    });
  }

  /**
   * Retire a generation refused by a closed Diamond arena: stop it, leave the
   * registries, clear any recovery bookkeeping. Nothing re-admits it: the
   * only re-admission path is the recovery timer, which is never armed here.
   */
  private async retireClosedDiamondTournamentTable(
    tableId: string,
    engine: ServerTableEngine
  ): Promise<void> {
    if (this.tableEngines.get(tableId) !== engine) return;
    try {
      await engine.stop();
    } catch (error) {
      if (!engine.hasReleasedProcessOwnership()) {
        reportError(error, 'Tournament.closed_diamond_table_stop_failed', { tableId });
        return;
      }
    }
    if (this.tableEngines.get(tableId) !== engine) return;
    if (this.gameServer.unregisterTournamentTableEngine(tableId, engine)) {
      this.tableEngines.delete(tableId);
    }
    this.clearManagedTableEngineRecovery(tableId);
    this.tableAdmissionFailingSince.delete(tableId);
    this.tableAdmissionLastRefusal?.delete(tableId);
    TournamentManagerBase.forgetTableAdmissionStreak(this, tableId);
    // Retirement clears retry bookkeeping, not the policy that deliberately
    // stopped this table. The whole-event dark-field reader must retain it.
    (this.tableAdmissionPolicyClosure ??= new Map()).set(tableId, true);
  }

  /** The completed launch receipt survives dealer and manager replacement. */
  /** The process-wide opening budget (tableOpenWaves.ts); one per process. */
  protected tableOpenGate(): TableOpenGate {
    return tableOpenGate;
  }

  /** Opening slots held by dealers of this manager still inside their start-up reads. */
  // Created on first use (`??=`): harnesses build managers from the
  // prototype, where field initializers never run.
  private tableOpeningSlots?: WeakMap<ServerTableEngine, TableOpenSlot>;

  /**
   * Wait for this dealer's turn in the process-wide opening wave
   * (tableOpenWaves.ts). A dealer whose manager, lease or registry slot has
   * gone by the time its turn comes is let go without spending the wave, and
   * the caller's own fence then refuses it exactly as before.
   */
  protected async awaitTableOpeningWave(
    engine: ServerTableEngine,
    tableId: string,
    current: () => boolean
  ): Promise<void> {
    const slot = await this.tableOpenGate().acquire(
      () => current() && this.gameServer.tournamentRetirementCustody.admissionAllowed(tableId)
    );
    const slots = (this.tableOpeningSlots ??= new WeakMap());
    slots.get(engine)?.release();
    slots.set(engine, slot);
  }

  /** Idempotent: give this dealer's opening slot back to the wave. */
  private releaseTableOpeningSlot(engine: ServerTableEngine): void {
    const slot = this.tableOpeningSlots?.get(engine);
    if (!slot) return;
    this.tableOpeningSlots?.delete(engine);
    slot.release();
  }

  private holdManagedTableUntilBookedStart(engine: ServerTableEngine): void {
    const bookedStartMs = Date.parse(String(this.tournamentCache?.started_at ?? ''));
    if (!(bookedStartMs > Date.now())) return;
    engine.holdDealingUntil(bookedStartMs);
    // The same first-deal wave the launch gave this table (idempotent per
    // table), so a resume inside the pre-seat minute keeps the waves too.
    const tableId = this.tableIdForManagedEngine(engine);
    const at = tableId ? firstDealWaves.assign(bookedStartMs, [tableId]).get(tableId) : undefined;
    if (at !== undefined && at > bookedStartMs) engine.holdDealingUntil(at);
  }

  /** Bind a delayed manager mutation to the exact lifecycle that scheduled it. */
  protected setLifecycleTimeout(
    callback: () => void | Promise<unknown>,
    delayMs: number
  ): ReturnType<typeof setTimeout> {
    const token = this.lifecycleEpoch.current();
    const timer = setTimeout(() => {
      this.lifecycleTimeouts.delete(timer);
      if (!this.lifecycleIsCurrent(token)) return;
      this.dispatchLifecycleCallback(callback, 'TournamentManagerBase.lifecycle_timeout_failed');
    }, delayMs);
    this.lifecycleTimeouts.add(timer);
    timer.unref?.();
    return timer;
  }

  /** Bind repeated manager work to the exact lifecycle that armed it. */
  protected setLifecycleInterval(
    callback: () => void | Promise<unknown>,
    delayMs: number
  ): ReturnType<typeof setInterval> {
    const token = this.lifecycleEpoch.current();
    const timer = setInterval(() => {
      if (!this.lifecycleIsCurrent(token)) {
        clearInterval(timer);
        this.lifecycleIntervals.delete(timer);
        return;
      }
      this.dispatchLifecycleCallback(callback, 'TournamentManagerBase.lifecycle_interval_failed');
    }, delayMs);
    this.lifecycleIntervals.add(timer);
    timer.unref?.();
    return timer;
  }

  protected clearLifecycleTimeout(timer: ReturnType<typeof setTimeout>): void {
    clearTimeout(timer);
    this.lifecycleTimeouts.delete(timer);
  }

  protected clearLifecycleInterval(timer: ReturnType<typeof setInterval>): void {
    clearInterval(timer);
    this.lifecycleIntervals.delete(timer);
  }

  private clearLifecycleTimers(): void {
    for (const timer of this.lifecycleTimeouts) clearTimeout(timer);
    for (const timer of this.lifecycleIntervals) clearInterval(timer);
    this.lifecycleTimeouts.clear();
    this.lifecycleIntervals.clear();
    this.blindStartTimer = null;
    this.bookedLevelAwaitingMaintenance = false;
    this.breakResumeRetryTimer = null;
    this.pendingBlindTransition = null;
  }

  /**
   * Install the process-wide sweep runner for this manager's CURRENT lifecycle.
   *
   * A REGISTRATION BOUND TO A DEAD LIFECYCLE SWEEPS NOTHING, SILENTLY
   * (2026-09-10). Both `run` and `isActive` close over the lifecycle token
   * taken here. `resume()` begins a NEW epoch, and it does not always pass
   * through the stop fence that clears this handle first - so returning early
   * because "a registration exists" left the manager wired to an epoch that is
   * no longer current: the scheduler then skips it in `pump()` (isActive false)
   * or dispatches a run that returns at its first line, for ever, with nothing
   * logged. Its blind clock keeps ticking on the new epoch, which is why the
   * event looks alive - `236d8826` reached level 989 of a 24-level structure
   * with ten busted players it could not record.
   *
   * So a re-registration replaces the old one instead of being ignored. The
   * scheduler's own `register()` already removes any previous entry for the
   * same tournament, and dropping our stale handle first keeps the two in step.
   */
  protected registerEliminationScheduler(run: (signal: AbortSignal) => Promise<void>): void {
    const lifecycle = this.lifecycleEpoch.current();
    if (!this.lifecycleIsCurrent(lifecycle)) return;
    if (this.eliminationSchedulerUnregister) this.unregisterEliminationScheduler();
    // A fresh scheduler entry starts in the general lanes; the next balance
    // stage declares consolidation again if the field still needs it, and the
    // next deciding hand or decided recovery declares the field decided again.
    this.consolidationDeclared = false;
    this.fieldDecidedDeclared = false;
    this.eliminationSchedulerUnregister = tournamentEliminationScheduler.register({
      tournamentId: this.tournamentId,
      diagnostics: Object.freeze({
        managerInstanceId: this.managerLifecycleDiagnostics.instanceId,
        leaseGeneration: this.tournamentLeaseGeneration,
        operationIdFor: (operation: Promise<void>) =>
          this.schedulerDiagnosticIds.get(operation) ?? null,
        snapshot: (selection: TournamentDiagnosticSelection) =>
          this.getLifecycleDiagnosticSnapshot(selection),
      }),
      run: (signal) => {
        // Defer entry by one microtask so the promise is registered as active
        // before user code can reach its first await (or initiate stop).
        const operation = Promise.resolve().then(async () => {
          if (!this.lifecycleIsCurrent(lifecycle)) return;
          // A failed admission read is UNKNOWN, not a permanent cache entry.
          // This existing sweep owns every place/reprice and mystery decision;
          // retry its missing input here before any of those consumers run.
          if (this.tournamentClub === undefined && this.tournamentCache) {
            await this.readTournamentClub(this.tournamentCache.club_id, lifecycle ?? undefined);
            if (!this.lifecycleIsCurrent(lifecycle)) return;
          }
          await run(signal);
        });
        let tracked!: Promise<void>;
        let operationId: string | undefined;
        try {
          operationId = nodeCrypto.randomUUID();
        } catch {
          this.managerDiagnosticWriteFailures++;
        }
        this.recordManagerDiagnostic('writer_pending', { operationId });
        tracked = operation.finally(() => {
          this.eliminationSchedulerJobs.delete(tracked);
          this.recordManagerDiagnostic('writer_settled', { operationId, outcome: 'unknown' });
        });
        if (operationId) this.schedulerDiagnosticIds.set(tracked, operationId);
        this.eliminationSchedulerJobs.add(tracked);
        return tracked;
      },
      isActive: () => this.lifecycleIsCurrent(lifecycle),
    });
    // An adopted cohort satellite holds its qualifier boundary before this
    // registration exists; the fresh entry starts in the general lanes.
    if (this.satelliteQualifierBoundaryPending) this.declareConsolidationOutstanding(true);
    // A resumed field may already have one player per dealer. Its first
    // balance admission must not wait for a blind level or the general queue.
    this.askForConsolidationIfSpread();
  }

  /** Remove only this manager's scheduler entry; safe from lifecycle catches. */
  protected unregisterEliminationScheduler(): void {
    if (!this.eliminationSchedulerUnregister) return;
    this.eliminationSchedulerUnregister();
    this.eliminationSchedulerUnregister = null;
  }

  /**
   * Cooperative lifecycle fence for helpers entered by the shared scheduler.
   * A helper may also run during initial setup, when no sweep signal exists;
   * in both cases manager stop is authoritative.
   */
  protected eliminationMutationAllowed(): boolean {
    return (
      this.running &&
      !this.eliminationSweepSignal?.aborted &&
      (this.eliminationSweepDeadlineAt === 0 ||
        this.eliminationMutationBatchOpen ||
        Date.now() < this.eliminationSweepDeadlineAt)
    );
  }

  protected eliminationWorkBudgetExpired(): boolean {
    return this.eliminationSweepDeadlineAt > 0 && Date.now() >= this.eliminationSweepDeadlineAt;
  }

  /**
   * The bust assignment pass holds a prepared, ordered, bounded batch. While
   * the window is open the work budget cannot refuse a mutation of that
   * batch; manager stop and the sweep's abort signal still can. Closed with
   * the pass, and reset at every sweep admission so it never carries over.
   * See the note above `eliminationMutationBatchOpen` for the measurement.
   */
  protected openEliminationMutationBatch(): void {
    this.eliminationMutationBatchOpen = true;
  }

  protected closeEliminationMutationBatch(): void {
    this.eliminationMutationBatchOpen = false;
  }

  protected eliminationMutationBatchIsOpen(): boolean {
    return this.eliminationMutationBatchOpen;
  }

  /**
   * A hand just left a player at zero. The elimination manager gives its bust
   * stage the next admission even if a later stage holds the continuation.
   */
  protected bustAwaitsItsStage(): void {}

  /**
   * A hand just left a player at zero, and in a bounty only PKO it may have
   * left exactly two players - which Dan's rule says is the end of the event,
   * both survivors keeping the bounty on their own head. The elimination
   * manager parks the table so no further hand can be dealt before the close
   * is recorded or refused; the base manager owns no close and holds nothing.
   * See holdBountyOnlyFinalTwoBoundary there.
   */
  protected holdBountyOnlyFinalTwoBoundary(
    _engine: ServerTableEngine,
    _finalStacks: readonly { user_id: string; stack: number }[]
  ): void {}

  /**
   * Whether the close of a bounty only PKO at two players is holding its park
   * right now. While it is, it owns every pause it armed on these tables and
   * releases them itself. The base manager owns no close, so it holds nothing.
   * See releaseManagedTablePauseIfUnowned.
   */
  protected bountyOnlyFinalTwoOwnsPause(): boolean {
    return false;
  }

  /**
   * A hand just left a player at zero, which opens that player's rebuy offer.
   * The elimination manager answers open horse offers at once (see
   * answerHorseRebuyOffersNow); the base manager has no rebuy input.
   */
  protected horseRebuyOfferMayHaveOpened(): void {}

  /** Wake this manager without exposing the process scheduler to GameServer. */
  requestEliminationSweep(reason?: string, durableWakeId?: number): boolean {
    if (reason === 'deal_vote') this.forceFinalTableDealCheck = true;
    // A decided field is served from the decided lane (requestDecidedEliminationSweep),
    // never the one-slot consolidation lane: 208 decided Spins marked consolidating
    // starved every real consolidation on 2026-10-01 (aDecidedFieldDoesNotHoldTheConsolidationLane).
    // A committed wake belongs to this manager even before its scheduler
    // registration can accept it. Registration admits its own first pass;
    // retaining the reason here lets that pass serve the original receipt.
    if (Number.isSafeInteger(durableWakeId) && Number(durableWakeId) > 0) {
      this.pendingManagerWakes.set(Number(durableWakeId), String(reason ?? ''));
    }
    return tournamentEliminationScheduler.wake(this.tournamentId);
  }

  /**
   * Re-drive one manager through the scheduler's shared timer. This preserves
   * narrow feature cadences without recreating one timer per tournament.
   */
  requestEliminationSweepAfter(delayMs: number): void {
    tournamentEliminationScheduler.wakeAfter(this.tournamentId, delayMs);
  }

  /** A delayed correctness retry that outranks the routine safety backlog. */
  protected requestUrgentEliminationSweepAfter(delayMs: number): void {
    this.urgentRedrivesRequested++;
    tournamentEliminationScheduler.wakeUrgentAfter(this.tournamentId, delayMs);
  }

  /**
   * Every delayed correctness retry this manager has asked for. The balance
   * stage compares it across its own work: a retry asked for there is a
   * table break or seat move that is not finished yet. See
   * DEFAULT_CONSOLIDATION_SLOTS in TournamentEliminationScheduler.ts.
   */
  protected urgentRedrivesRequested = 0;
  /** What this manager last told the scheduler about its consolidation work. */
  protected consolidationDeclared = false;

  /**
   * A HELD LEVEL ON A SPREAD FIELD ASKS FOR ITS BALANCE PASS (2026-09-29).
   *
   * The consolidation lane is declared by the balance stage, so a field has
   * to reach that stage once through the general queue before it is served
   * promptly. After the 06:06 UTC restart on 2026-09-29 that first pass was
   * the whole wait: general sweeps took about 20 s each against a contended
   * database, 471 managers were queued, and Morning Free Buy 6a18ddaa (10
   * players on 7 tables) and $100 Freeroll c65c414d (13 on 13) sat behind
   * the entire platform for their first balance pass after the thaw.
   *
   * The held level is the witness that this tournament deals nothing, and
   * the dealers it owns can say why without a database read: when two or
   * more of them hold fewer than two players, no table can deal until the
   * balancer merges them. That is consolidation work, so this manager moves
   * to the lane and asks for one pass; the balance stage then keeps or clears
   * the mark on what it reads. Checked on the held level's own 15 s recheck,
   * which already runs; it adds no timer and no query. Also asked at manager
   * registration and at the hand that removes the last playable pair, so the
   * first balance pass need not wait for that later clock observation.
   */
  protected askForConsolidationIfSpread(completed?: {
    engine: ServerTableEngine;
    finalStacks: readonly { user_id: string; stack: number }[];
  }): void {
    if (this.consolidationDeclared || !this.tableEngines || this.tableEngines.size < 2) return;
    // A late callback from a retired manager/dealer cannot promote the
    // successor's scheduler registration. Unknown rosters remain ordinary.
    if (completed) {
      try {
        const tableId = this.tableIdForManagedEngine(completed.engine);
        if (
          !tableId ||
          !this.isRunning() ||
          this.gameServer.getTableEngine(tableId) !== completed.engine
        )
          return;
      } catch {
        return; // A scheduling hint cannot prevent the original bust wake.
      }
    }
    let loneTables = 0;
    for (const engine of this.tableEngines.values()) {
      let seated: number;
      try {
        seated = engine.getOccupiedSeatNumbers().length;
        if (completed?.engine === engine) {
          // Zero-stack players still occupy chairs before elimination. The
          // complete final stacks say how many opponents can actually deal.
          const stacks = completed.finalStacks;
          if (
            stacks.length < seated ||
            new Set(stacks.map((player) => player.user_id)).size !== stacks.length ||
            stacks.some((player) => !Number.isFinite(player.stack) || player.stack < 0)
          )
            return;
          seated = stacks.filter((player) => player.stack > 0).length;
        }
      } catch {
        return;
      }
      if (seated >= 2) return;
      loneTables++;
    }
    if (loneTables < 2) return;
    this.declareConsolidationOutstanding(true);
    // The hand callback already owes exactly one bust wake immediately below.
    if (this.consolidationDeclared && !completed)
      this.requestEliminationSweep('spread_field_cannot_deal');
  }

  /** What this manager last told the scheduler about its field being decided. */
  private fieldDecidedDeclared = false;

  /**
   * A DECIDED GAME IS NOT WAITING BEHIND LIVE ONES (2026-10-01).
   *
   * One table and at most one stack left with chips: nothing can be dealt
   * again and the only work left is to record the busts and pay the winner.
   * Every sweep this manager is owed from now on comes from the scheduler's
   * decided lane (DECIDED_LANE_LEAVES_LIVE_SLOTS). Admission order only: the
   * sweep is still the authority on every bust and on the finish.
   */
  protected declareFieldDecided(): void {
    if (this.fieldDecidedDeclared) return;
    if (tournamentEliminationScheduler.setDecided(this.tournamentId)) {
      this.fieldDecidedDeclared = true;
    }
  }

  /** The deciding hand's own final stacks, read without a database call. */
  protected declareFieldDecidedIfOneStackRemains(
    finalStacks: readonly { user_id: string; stack: number }[]
  ): void {
    // A scheduling hint: nothing here may ever stop the wake that follows it.
    try {
      if (this.fieldDecidedDeclared || this.tableEngines?.size !== 1) return;
      const [engine] = this.tableEngines.values();
      // The stacks must describe the whole table, not a partial bust list.
      if (finalStacks.length < engine.getOccupiedSeatNumbers().length) return;
      const live = finalStacks.filter((player) => Number(player.stack) > 0).length;
      if (live <= 1) this.declareFieldDecided();
    } catch {
      /* unknown shape: the ordinary wake still runs */
    }
  }

  /**
   * Whether this manager has declared its field decided. The elimination
   * sweep reads it to carry a decided field from its last bust straight into
   * its finish in one admission (aDecidedGameIsPaidInTheAdmissionThatRecordsItsLastBust).
   */
  protected fieldIsDecided(): boolean {
    return this.fieldDecidedDeclared === true;
  }

  /**
   * A recovery that has read the field as decided wakes it through the decided
   * lane - unless this manager's own finish was refused and its retry is
   * already pending at the refusal's delay (awaitsItsOwnFinishRetry). Then the
   * recovery is answered by the wake that is already due, and false says
   * nothing new was asked for.
   */
  requestDecidedEliminationSweep(reason: string): boolean {
    this.declareFieldDecided();
    if (this.awaitsItsOwnFinishRetry()) return false;
    return this.requestEliminationSweep(reason);
  }

  /**
   * A field with a break or seat move outstanding is served from the
   * scheduler's consolidation lane until a balance stage finishes clean.
   */
  /**
   * A parked gap-balance source this manager will move itself, at once.
   * True means the edge is handled here and needs no queued sweep. The base
   * manager balances nothing, so it never claims one.
   */
  protected claimGapBalanceAtBoundary(_tableId: string): boolean {
    return false;
  }

  /**
   * True while a gap-balance move is being made at a source's own boundary.
   * A sweep admitted meanwhile yields at once and is owed again afterwards
   * (`boundaryBalanceOwesSweep`), so the two never plan seat moves at the
   * same time.
   */
  protected boundaryBalanceInFlight = false;
  protected boundaryBalanceOwesSweep = false;
  /** When the in-flight boundary balance began; 0 while none is in flight. */
  protected boundaryBalanceStartedAt = 0;
  /**
   * A boundary balance that has held the manager this long reports itself
   * (Tournament.boundary_balance_overran). Its whole work is one board read
   * and one batch of atomic moves; thirty seconds is many times that.
   */
  static readonly BOUNDARY_BALANCE_REPORT_MS = 30_000;

  /** Called as every admitted sweep settles; the balancing manager drains its edge work here. */
  protected onEliminationSweepSettled(): void {}

  /**
   * THE BOARD THIS MANAGER CAN STILL TRUST (2026-11-20, incident 1e532243).
   *
   * Bumped on every event this manager sees that can change the seat board:
   * every admitted sweep, every batch of seat moves, every newly observed
   * bust. A boundary plan prepared during a source's completion hold is used
   * at the park only when this has not moved since its reads began; anything
   * else falls back to reading the board fresh at the boundary.
   */
  protected balanceBoardEpoch = 0;
  /**
   * Single-use prefetch captured by `liveTournamentTableIdsWithPlayers()` so
   * the immediately following `loadBalancerTables()` call does not re-read
   * `tables` and `table_seats` from PostgREST on the same `balanceBoardEpoch`
   * (incident 1e532243).
   */
  protected lastLiveBoardPrefetch: {
    epoch: number;
    capturedAtMs: number;
    tablesById: Map<string, { id: string; max_players: number | null }>;
    seats: Array<{
      table_id: string;
      user_id: string;
      stack: number | null;
      seat_number: number | null;
    }>;
    roster?: Array<{
      table_id: string | null;
      seat_number: number | null;
    }>;
  } | null = null;

  /**
   * A managed table settled a hand (the hand-complete edge, which fires
   * before the completion hold plays). The balancing manager overrides this;
   * the base manager balances nothing.
   */
  protected onManagedHandSettled(
    _tableId: string,
    _engine: ServerTableEngine,
    _finalStacks: { user_id: string; stack: number }[]
  ): void {}

  protected declareConsolidationOutstanding(outstanding: boolean): void {
    if (this.consolidationDeclared === outstanding) return;
    if (tournamentEliminationScheduler.setConsolidating(this.tournamentId, outstanding)) {
      this.consolidationDeclared = outstanding;
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] ${
          outstanding
            ? 'consolidation outstanding - sweeps move to the consolidation lane'
            : 'consolidation finished - sweeps return to the general lanes'
        }`
      );
    }
  }

  /**
   * The add-on window is open for OFFERS: triggered, not finalized, no Free
   * Buy closing drain pending, and its persisted deadline still ahead. Closing
   * the window is a separate, later step (2026-10-25).
   */
  protected addOnOfferWindowOpen(nowMs: number): boolean {
    if (!this.addOnPeriodTriggered || this.prizePoolFinalized || this.addOnDrainPending) {
      return false;
    }
    const endMs = Date.parse(String(this.tournamentCache?.addon_period_ends_at ?? ''));
    return Number.isFinite(endMs) && nowMs < endMs;
  }

  /** Purchases in flight at once while the add-on break holds the field. */
  static readonly ADD_ON_BREAK_CONCURRENCY = 8;
  /** Eligibility reads must finish inside this bounded preparation budget. */
  static readonly ADD_ON_BREAK_PASS_MS = 20_000;

  /**
   * True while the add-on offer is open AND a break holds every table: the
   * add-on break itself, or the :55 break it opened inside. No hand is dealt,
   * so nothing else in this tournament is waiting on the sweep's budget.
   */
  protected addOnBreakHoldsTheField(nowMs: number): boolean {
    return (this.addOnBreakActive || this.onBreak) && this.addOnOfferWindowOpen(nowMs);
  }

  /**
   * Offer the add-on to every listed horse through a pool of
   * ADD_ON_BREAK_CONCURRENCY requests, until the list is done or the
   * persisted offer closes or the existing sweep lifetime ends. The captured
   * cohort stays on this owner: re-admission can lose most of a one-minute
   * window to the shared queue. Same RPC, same receipts, same retained identity on
   * an ambiguous reply as the ordinary batch; only the pacing differs. The
   * mutation batch keeps the sweep's work budget from cutting the field short;
   * manager stop, the sweep's abort signal and the freeze still end it.
   */
  protected async offerAddOnsWhileTheFieldIsHeld(
    horseRows: Array<{ id: string }>,
    passEndsAt = Math.min(
      Date.parse(String(this.tournamentCache?.addon_period_ends_at ?? '')),
      Date.now() + ELIMINATION_SWEEP_STUCK_MS
    )
  ): Promise<{ taken: number; completed: number; declined: Map<string, number> }> {
    const declined = new Map<string, number>();
    let taken = 0;
    let completed = 0;
    let nextIndex = 0;
    const batchWasOpen = this.eliminationMutationBatchIsOpen();
    if (!batchWasOpen) this.openEliminationMutationBatch();
    const mayContinue = () =>
      Date.now() < passEndsAt &&
      !isMaintenanceFrozen() &&
      this.eliminationMutationAllowed() &&
      this.addOnBreakHoldsTheField(Date.now());
    const worker = async () => {
      while (nextIndex < horseRows.length && mayContinue()) {
        const h = horseRows[nextIndex++];
        let message: string | null = null;
        let data: unknown = null;
        try {
          const reply = await supabase.rpc('process_tournament_rebuy', {
            p_tournament_id: this.tournamentId,
            p_user_id: h.id,
            p_rebuy_type: 'addon',
            p_cost: null,
            p_chips: null,
            p_current_level: this.currentLevel,
          });
          if (reply.error) message = reply.error.message;
          else data = reply.data;
        } catch (error) {
          message = String(error);
        }
        if (!this.running || this.eliminationSweepSignal?.aborted) return;
        this.addOnBatchCursor = h.id;
        if (message !== null) {
          // A lost response may follow a committed receipt. Retain this
          // identity for the same idempotent RPC on its next admission.
          declined.set(message, (declined.get(message) || 0) + 1);
          continue;
        }
        this.addOnAttemptedHorseIds.add(h.id);
        completed++;
        if ((data as { success?: boolean } | null)?.success === true) taken++;
      }
    };
    try {
      await Promise.all(
        Array.from(
          { length: Math.min(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY, horseRows.length) },
          () => worker()
        )
      );
    } finally {
      if (!batchWasOpen) this.closeEliminationMutationBatch();
    }
    return { taken, completed, declined };
  }

  /** Keep one add-on retry due while its persisted offer window is open. */
  protected scheduleAddOnRetry(): void {
    if (!this.running || !this.addOnPeriodTriggered || this.prizePoolFinalized) return;
    const dueIn = Math.max(
      0,
      this.lastAddOnOfferAt + TournamentManagerBase.ADD_ON_RETRY_MS - Date.now()
    );
    this.requestUrgentEliminationSweepAfter(dueIn);
  }

  /** Re-drive one failed close through the shared scheduler, never a manager-local poll. */
  private requestAddOnDeadlineRetry(delayMs: number): void {
    if (!this.running || !this.addOnPeriodTriggered || this.prizePoolFinalized) return;
    const delay = Math.max(0, delayMs);
    // The elimination stage admits add-on work on this cadence. Preserve the
    // requested delay without letting its ordinary retry overwrite it.
    this.lastAddOnOfferAt = Date.now() - TournamentManagerBase.ADD_ON_RETRY_MS + delay;
    this.requestUrgentEliminationSweepAfter(delay);
  }

  /**
   * A zero final stack is the event that can create an elimination. The engine
   * invokes this callback as a scheduling hint after its persistence attempts.
   * A failed mirror/history write must still wake because Dealing can durably
   * vacate the zero later and that player will not appear in another hand. The
   * sweep is the authority and fails closed until exact evidence is visible.
   * Wake only for the zero shape; waking on every ordinary hand would rebuild
   * the fan-out this scheduler removes. Registration, rebuy, add-on, bounty,
   * deal-vote and window transitions each carry their own durable wake or
   * exact deadline.
   */
  protected wireEliminationWake(engine: ServerTableEngine): void {
    // A table joining a bounty event starts with the heads already read and
    // asks for a fresh read; every hand it completes asks again (coalesced).
    if (isSeatBountyEvent(this.tournamentCache)) {
      engine.setSeatBounties?.(this.seatHeads.current());
      this.requestSeatHeads();
    }
    // Both registries can move while settlement or a physical park is in flight.
    // A late edge belongs to its original dealer, never its successor.
    const ownsEdge = (tableId: string) =>
      this.isRunning() &&
      this.tableEngines.get(tableId) === engine &&
      this.gameServer.getTableEngine(tableId) === engine;
    engine.onHandComplete((_tableId, finalStacks, acceptedHand) => {
      if (!ownsEdge(_tableId)) return;
      // The hand is settled and its completion hold is about to play. A
      // balancing manager prepares the boundary plan for a fenced source
      // now, under the hold, instead of after the table parks.
      this.onManagedHandSettled(_tableId, engine, finalStacks);
      if (acceptedHand)
        this.observeSatelliteBoundary({ kind: 'hand', tableId: _tableId, ...acceptedHand }, () =>
          ownsEdge(_tableId)
        );
      this.requestSeatHeads();
      const recovered = this.recoveredOriginalAdmissions.get(_tableId);
      if (
        recovered?.engine === engine &&
        this.tableEngines.get(_tableId) === engine &&
        engine.getF06RetainedPermit() === null
      ) {
        this.abandonedGenerationAskedAt.delete(recovered.generation);
        this.recoveredOriginalAdmissions.delete(_tableId);
      }
      // The blind clock's witness. Every hand, not just the zero-stack shape
      // below: a level is spent by play, and play is what this records.
      this.lastObservedHandCompletedAtMs = Date.now();
      if (finalStacks.some((player) => Number(player.stack) <= 0)) {
        if (this.isCohortSatellite()) {
          // Every zero stack is counted before the decision, so a bust on
          // another table that lands next sees this one already subtracted.
          this.satelliteBustsReported += finalStacks.filter(
            (player) => Number(player.stack) <= 0
          ).length;
          // Stop the next deal before asynchronous elimination and HfH can
          // release the boundary. Other hands may finish; none may start.
          // Unless this hand provably cannot reach the tickets (see
          // satelliteFieldWatermark): then the field keeps dealing.
          if (!this.satelliteFieldIsFarFromItsTickets()) this.holdSatelliteQualifierBoundary();
        }
        if (this.mysteryActivationMayOpenOnBust(finalStacks)) this.holdMysteryActivationBoundary();
        if (this.bustAwaitingSinceMs === 0) this.bustAwaitingSinceMs = Date.now();
        // A bounty only PKO is over at two players: stop the next deal here,
        // at the boundary, before any scheduled sweep can be late for it.
        this.holdBountyOnlyFinalTwoBoundary(engine, finalStacks);
        this.declareFieldDecidedIfOneStackRemains(finalStacks);
        this.askForConsolidationIfSpread({ engine, finalStacks });
        this.bustAwaitsItsStage();
        this.horseRebuyOfferMayHaveOpened();
        this.requestEliminationSweep();
      }
    });
    engine.onPauseReady((parkedTableId) => {
      if (!ownsEdge(parkedTableId)) return;
      // A dealer parked on a hold this manager armed and no longer owns is
      // released here, by the authority that armed it. See the method.
      this.releaseManagedTablePauseIfUnowned(engine);
      if (this.successorDrainRequested) {
        if (this.tableIdForManagedEngine(engine)) this.completeSuccessorDrain();
        return;
      }
      // The last parked dealer starts the actual paid add-on minute. This is
      // the original hand-boundary event, not a timer or repair poll.
      if (this.addOnDrainPending && !this.addOnPeriodOpening && !this.lifecycleOperation) {
        this.dispatchLifecycleCallback(
          () =>
            this.addOnPeriodTriggered
              ? this.continueFreeBuyClosingDrain()
              : this.triggerAddOnPeriod(),
          'TournamentManagerBase.addon_drain_open_failed'
        );
      }
      // A parked table is the edge a held mystery activation waits for.
      if (this.mysteryActivationBoundaryPending)
        this.requestEliminationSweep('mystery_activation_boundary');
      if (this.satelliteQualifierBoundaryPending) {
        this.requestEliminationSweep('satellite_qualifier_boundary');
      } else this.advanceHandForHandBarrier();
      // A seat move or table break whose one-second probe missed is waiting
      // for exactly this edge. Wake the sweep that claims it now, rather than
      // leaving the claim to whichever redrive the shared scheduler reaches.
      //
      // A GAP-BALANCE SOURCE IS MOVED AT ITS OWN EDGE (2026-10-26). A source
      // fenced to give a player to a short table is moved here, at the
      // boundary it just reached, instead of waiting in the shared queue for a
      // sweep that has to arrive inside the fence's 15 second window; see
      // TournamentManager.claimGapBalanceAtBoundary. A break source (durable)
      // still goes to the sweep, which owns its park record.
      if (engine.awaitsTournamentMoveClaim() && !this.claimGapBalanceAtBoundary(parkedTableId))
        this.requestEliminationSweep('tournament_move_parked');
      // A table parking is the edge the stage-end barrier waits for.
      if (this.stageEndPause) this.advanceStageEndBarrier();
    });
    engine.onRestartRequired((reason) => {
      const lifecycle = this.captureLifecycleToken();
      const tableId = this.tableIdForManagedEngine(engine);
      if (!lifecycle || !tableId || !this.lifecycleIsCurrent(lifecycle)) return;
      const recovery = this.recoverManagedTableEngine(tableId, engine, lifecycle, reason, false);
      void this.trackLifecycleJob(recovery).catch((error) =>
        reportError(error, 'Tournament.table_engine_runtime_recovery_failed', {
          tournamentId: this.tournamentId,
          tableId,
          reason,
        })
      );
    });
  }

  isRunning(): boolean {
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      return false;
    }
    return this.running;
  }

  /** Display-only observation. Reading it never renews, fences or advances play. */
  getHandForHandPresentation(): boolean | null {
    if (
      !this.running ||
      this.stopFenceApplied ||
      this.shutdownDrainFenceApplied ||
      !this.tournamentLeaseAuthorityIsCurrent()
    )
      return null;
    return this.handForHandActive;
  }

  private publishHandForHandPresentation(): void {
    try {
      channelHub.broadcastToTournament(this.tournamentId, {
        type: 'TOURNAMENT_EVENT',
        tournamentId: this.tournamentId,
        event: {
          type: 'tournament_presentation',
          // A retiring continuation must never overwrite its replacement's
          // presentation. Read the slot GameServer currently owns.
          payload: {
            handForHand: this.gameServer?.getTournamentHandForHand?.(this.tournamentId) ?? null,
          },
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      // Disclosure cannot delay a hand barrier or prevent terminal teardown.
      reportError(error, 'TournamentManager.hand_for_hand_presentation_failed');
    }
  }

  /** Generation GameServer must prove on every ownership heartbeat. */
  getTournamentLeaseGeneration(): string | null {
    return this.tournamentLeaseGeneration;
  }

  /**
   * Safe category for public table-liveness certification.
   *
   * Only the product lane leaves this manager. The tournament row, ownership
   * generation, players, money and cards remain private. A manager cannot own
   * table engines before start() has loaded tournamentCache, so null describes
   * an incomplete admission rather than guessing a format.
   */
  getPublicLiveTableFormat(): Exclude<PublicLiveTableFormat, 'cash'> | null {
    if (!this.tournamentCache) return null;
    try {
      return publicTournamentTableFormat(this.tournamentCache);
    } catch {
      return null;
    } // Public observation never grants admission for an unknown format.
  }

  hasSatelliteTarget(): boolean {
    return Boolean(
      this.tournamentCache?.satellite_target_id ||
      this.tournamentCache?.satellite_target ||
      this.tournamentCache?.tournament_type?.toUpperCase() === 'SATELLITE'
    );
  }

  /**
   * THE SMARTER HUD (2026-12-03, services/playerHud/PlayerHudTable.ts): the category fields of the loaded
   * tournament row, for the HUD's format label only. Null before start() has loaded the row.
   */
  getPlayerHudTournamentRow(): {
    format_contract: unknown;
    variant: unknown;
    tournament_type: unknown;
    satellite_target_id: unknown;
    satellite_target: unknown;
  } | null {
    const row = this.tournamentCache;
    if (!row) return null;
    return {
      format_contract: row.format_contract ?? null,
      variant: row.variant ?? null,
      tournament_type: row.tournament_type ?? null,
      satellite_target_id: row.satellite_target_id ?? null,
      satellite_target: row.satellite_target ?? null,
    };
  }

  /** Public club scope paired with the format label; never an ownership id. */
  getPublicLiveTableClubId(): string | null {
    const clubId = this.tournamentCache?.club_id;
    return typeof clubId === 'string' && clubId.trim() ? clubId : null;
  }

  /**
   * The tables this manager currently owns an engine for.
   *
   * Added 2026-09-01 so GameServer can bound `tournamentOwnedTables`, which
   * had only ever been added to. Pruning that set against GameServer's own
   * `tableEngines` alone would drop the hub room of a tournament table during
   * the window where its manager is rebuilding the engine, which is precisely
   * the case the set was created to protect.
   */
  getTableIds(): string[] {
    return [...this.tableEngines.keys()];
  }

  /**
   * ROLLING HANDOFF (2026-11-19, docs/ENGINE-ROLLING-HANDOFF.md): the level
   * clock a move between engine instances must preserve exactly. The clock is
   * the durable `tournaments.level_started_at` a resumed manager reads back, so
   * a move neither freezes nor restarts it. A pure read; with
   * ENGINE_ROLLING_HANDOFF off nothing calls it.
   */
  describeHandoffClock(): { level: number; levelStartedAtMs: number; onBreak: boolean } {
    return {
      level: this.currentLevel,
      levelStartedAtMs: this.blindTimerStartedAt,
      onBreak: this.isOnBreak(),
    };
  }

  /**
   * Is this tournament on a break of its own right now?
   *
   * Added 2026-09-01 for the maintenance break, which resumes EVERY table on
   * the platform when it ends. Without this it would also resume a tournament
   * that is still on a break of a different length - an add-on break runs up
   * to ten minutes (`addon_break_minutes`), so one starting near :55 outlives
   * the five-minute maintenance break and its tables would be dealt back into
   * play while the tournament clock still says they are away.
   *
   * Read-only, and deliberately the ONLY thing exposed: whoever paused a table
   * is responsible for resuming it, and this lets a second pause authority ask
   * "is somebody else still holding this" without being able to answer for
   * them.
   */
  isOnBreak(): boolean {
    // The stage-end pause holds tables exactly like a break of the event's
    // own: the maintenance resume, hand-for-hand and the bubble burst all ask
    // this before releasing a table, so none of them can deal a day-ending
    // event back into play.
    return this.onBreak || this.addOnDrainPending || this.addOnBreakActive || !!this.stageEndPause;
  }

  /**
   * A BREAK THIS MANAGER IS ALREADY RUNNING TO ITS OWN END (2026-11-02).
   *
   * A manager adopted mid-break (resume() with on_break true) re-pauses its
   * tables, fixes synchronizedBreakEndsAtMs from the row and arms its own
   * resume. The server must not hand it to a second break of the same hour:
   * runTournamentBreak would stamp a fresh five minutes on top and the event
   * would sit out longer than everyone else. A tournament merely announced
   * for the last hand has no end yet (synchronizedBreakEndsAtMs is 0), so it
   * still takes its break.
   */
  hasOwnRunningBreak(): boolean {
    return this.onBreak && this.synchronizedBreakEndsAtMs > Date.now();
  }

  /**
   * Which deliberate authority of this manager is holding dealing on purpose
   * right now, inside that authority's own bound, or null (2026-10-12).
   *
   * Asked ONLY by GameServer.rebuildManagersOfDarkTournaments, after the
   * database has already read the event as dark (no hand, no bust and no
   * table write for fifteen live minutes). It names an authority, never a
   * generic "a table is parked": a park is the symptom of every wedge, and a
   * generic park rule is what kept satellite 61961519 dark for three hours.
   *
   * The add-on break is the one authority held here: it is this manager's own
   * timer, and the event is legitimately not dealing until its durable end
   * plus the last-hand grace. Past that it is not a break, it is a wedge.
   * Subclasses add theirs (the final-table deal review).
   *
   * Deliberately NOT here: the scheduled break (the database read is its
   * authority, on_break for at most thirty minutes, and a break that never
   * ended is exactly what a rebuild cures), hand-for-hand (it deals hands, so
   * it is never fifteen minutes without one unless its barrier is wedged),
   * the stage-end pause (the read excludes a multi-day event before its last
   * day), and the satellite qualifier boundary or any terminal closeout (each
   * resolves in seconds; fifteen minutes of one is the wedge).
   */
  deliberateDealingHold(nowMs: number): string | null {
    if (this.heldForOperatorClosure()) return 'operator_closure_hold';
    // Whole-event rebuilds must observe the same positive policy as the
    // per-table successor path. A mixed or unknown field still needs recovery.
    if (this.tableAdmissionPolicyClosure?.size) {
      const knownTables = new Set([
        ...this.tableEngines.keys(),
        ...this.tableAdmissionFailingSince.keys(),
        ...this.tableAdmissionPolicyClosure.keys(),
      ]);
      if (
        knownTables.size > 0 &&
        [...knownTables].every((tableId) => this.tableAdmissionPolicyClosure.has(tableId))
      )
        return 'diamond_tournament_policy_closed';
    }
    if (
      this.addOnBreakActive &&
      this.addOnBreakEndsAtMs > 0 &&
      nowMs < this.addOnBreakEndsAtMs + TournamentManagerBase.LAST_HAND_GRACE_MS
    ) {
      return 'add_on_break';
    }
    return null;
  }

  /**
   * Broadcast a tournament event to the `t-break-<id>` topic the clients watch.
   *
   * ═══ THE ENGINE STOPPED JOINING 425 CHANNELS TO SPEAK ON THEM (2026-09-06) ══
   *
   * This used to `subscribe()` a channel per tournament and keep it for the
   * tournament's lifetime. One engine process holds ONE Realtime socket, and a
   * socket has a hard cap of 100 channels: with 425 live tournaments plus a
   * channel per bomb-pot table, the engine sat permanently over the cap and
   * Realtime refused the surplus joins — 123,219 `ChannelRateLimitReached:
   * Too many channels` in 24 hours, about 1.4 every second, for ever, because
   * each refusal was retried.
   *
   * That mattered beyond the noise. Supabase Realtime runs the channel layer
   * and the WAL replication poller in the SAME Elixir node, so a rejected-join
   * loop at 1.4/s is CPU taken from the poller that was already behind.
   *
   * THE ENGINE ONLY EVER SPEAKS HERE; it never listens. So it does not need a
   * channel at all. `httpSend` posts the broadcast to Realtime's REST endpoint
   * and reaches every subscribed client identically — this is the same
   * transport `send()` was silently falling back to (the "Sent 202" lines in
   * the Realtime log), now asked for explicitly rather than through a path the
   * library warns is deprecated.
   *
   * The client contract is UNCHANGED: clients still subscribe to
   * `t-break-<tournamentId>` and still receive `tournament_event`.
   */
  protected async broadcast(eventType: string, payload: any): Promise<boolean> {
    // Legacy announcements remain; the authenticated channel also carries the
    // exact manager observation used by join/reconnect snapshots.
    if (eventType === 'hand_for_hand' || eventType === 'bubble_burst') {
      this.publishHandForHandPresentation();
    }
    try {
      if (!this.broadcastChannel) {
        this.broadcastChannel = supabase.channel(`t-break-${this.tournamentId}`);
        this.broadcastReady = true;
      }
      const receipt = await this.broadcastChannel.httpSend('tournament_event', {
        type: eventType,
        payload,
      });
      if (receipt?.success !== true) {
        throw new Error(`Realtime REST broadcast returned no success receipt for ${eventType}`);
      }
      return true;
    } catch (e) {
      reportError(e, 'TournamentManager.broadcast_failed');
      // Drop the channel object so the next call rebuilds it. Nothing is
      // joined, so this costs one allocation rather than a re-join.
      //
      // It goes through removeChannel and not a bare `= null`, corrected
      // 2026-09-06. `supabase.channel(topic)` APPENDS to the client's channel
      // registry and does not de-duplicate by topic, so nulling the reference
      // leaves the object there and the next call adds a second entry under
      // `t-break-<id>`. A tournament whose broadcasts keep failing - the case
      // this branch exists for - would grow that registry once per event for
      // the life of the process, which is the accumulation this whole change
      // set removed from the JOIN path, reappearing on the error path.
      const stale = this.broadcastChannel;
      this.broadcastChannel = null;
      this.broadcastReady = false;
      if (stale) {
        try {
          await supabase.removeChannel(stale);
        } catch {
          /* a channel that will not release cannot fail a broadcast twice */
        }
      }
      return false;
    }
  }

  /**
   * Release the broadcast channel when the tournament ends.
   *
   * Nothing is joined any more (see broadcast above), so there is no
   * `unsubscribe()` to await. `removeChannel` drops the object from the
   * client's channel registry, which is what stops a finished tournament from
   * accumulating there for the life of the process.
   */
  protected async cleanupBroadcastChannel(): Promise<void> {
    if (this.broadcastChannel) {
      try {
        await supabase.removeChannel(this.broadcastChannel);
      } catch {
        /* a channel that will not release cannot hold up a tournament ending */
      }
      this.broadcastChannel = null;
      this.broadcastReady = false;
    }
  }

  /**
   * Stop the level clock and remember how much of the level was left, so
   * resumeFromBreak can give back exactly that much and no more.
   *
   * Shared by BOTH ways a tournament enters a break, because they used to
   * disagree:
   *
   *   - pauseForBreak, the :55 path, measured and cleared the timer here;
   *   - resume(), restarting INTO a live break, set onBreak = true and paused
   *     the tables but left the blind timer it had armed seconds earlier
   *     running. The level clock therefore ticked through the whole break, and
   *     when resumeFromBreak fired it found savedBlindTimerRemaining at 0 and
   *     handed out a FRESH FULL LEVEL. One restart during a break both burned
   *     a level's worth of clock and then reset it.
   *
   * Every entry into a break now goes through this.
   */
  protected suspendLevelClock(): void {
    // The add-on drain already stopped this clock and holds the time that was
    // really left (holdLevelClockForAddOnDrain). With nothing armed there is
    // nothing to measure, and measuring a null timer would replace that
    // remainder with a fresh full level. Every later pause inherits it.
    if (this.addOnDrainHoldsLevelClock && !this.blindTimer && !this.blindStartTimer) return;
    if (this.blindStartTimer) {
      this.clearLifecycleTimeout(this.blindStartTimer);
      this.blindStartTimer = null;
    }
    /**
     * DEAD LEVEL CLOCK (2026-08-23). This measurement used to live entirely
     * inside `if (this.blindTimer)`, so a break that landed while no timer was
     * armed left `savedBlindTimerRemaining` at whatever it happened to hold —
     * 0 on the first break of a tournament. resumeFromBreak read that 0 as
     * "arm nothing", and the tournament played out the rest of its life at one
     * blind level.
     *
     * blindTimer is legitimately null for seconds at a time: advanceBlindLevel
     * consumes it on fire and does not re-arm until it has awaited a blind
     * write per table, the current_level persist, the level_up broadcast and
     * possibly a prize-pool finalization. A :55 break inside that window is
     * exactly the case that killed the clock.
     *
     * Every path now leaves a usable remaining time, and resumeFromBreak arms
     * unconditionally.
     */
    if (this.pendingBlindTransition) {
      if (this.blindTimer) this.clearLifecycleTimeout(this.blindTimer);
      this.blindTimer = null;
      this.savedBlindTimerRemaining = 1000;
      return;
    }
    const structureAtPause = this.tournamentCache?.blind_structure || [];
    // resolveBlindLevel, not a clamped index: a tournament past the end of its
    // structure is playing a DERIVED level, and clamping here would measure the
    // remaining clock against the last persisted row's duration instead.
    const pausedLevelData = this.resolveBlindLevel(structureAtPause, this.currentLevel);
    const pausedLevelTotalMs = pausedLevelData ? this.levelDurationMs(pausedLevelData) : 0;
    if (this.blindTimer) {
      const elapsed = Date.now() - this.blindTimerStartedAt;
      this.clearLifecycleTimeout(this.blindTimer);
      this.blindTimer = null;
      this.savedBlindTimerRemaining =
        pausedLevelTotalMs > 0 ? Math.max(pausedLevelTotalMs - elapsed, 1000) : 0;
    } else {
      // No armed clock to measure — a level transition is most likely still in
      // flight. Hand resumeFromBreak a full level so it can never come back
      // from the break with no clock at all.
      this.savedBlindTimerRemaining = pausedLevelTotalMs;
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE LEVEL CLOCK STOPS WHEN THE ADD-ON DRAIN STARTS (Dan 2026-11-18)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * "WHEN THE ADD ON PERIOD STARTS AND HANDS ARE PAUSED, THE NEXT LEVEL STAYS
   * PAUSED UNTIL THE REBUY PERIOD IS OVER... IT CURRENTLY KEEPS RUNNING UNTIL
   * THE ADD ON STARTS."
   *
   * The add-on phase has two parts: the drain (every table finishes the hand
   * it is in and parks) and then the one paid minute. Only the minute stopped
   * the level clock (beginAddOnBreak). Through the whole drain the tables were
   * parking one by one while the level went on being spent, so on a minutes
   * window a big field could burn most of a level with nobody able to play
   * it, and a level that came due in the drain went up the instant the add-on
   * closed.
   *
   * The drain is the start of the pause. It stops the clock here, once, with
   * the time that was really left, and that same remainder is handed to the
   * add-on break (which must not measure the stopped clock again: a null
   * timer reads as a fresh full level) and given back when the break ends.
   */
  private holdLevelClockForAddOnDrain(): void {
    if (this.addOnDrainHoldsLevelClock || !this.running) return;
    // A synchronized break or a day ending already stopped this clock and
    // gives it back itself; so does an add-on break that owns it.
    if (this.onBreak || this.stageEndPause) return;
    if (this.addOnBreakActive && this.addOnBreakOwnsLevelClock) return;
    // A level being published right now has no armed clock to measure. Its
    // own completion saves the full new level because isOnBreak() is true.
    if (!this.blindTransitionInFlight) this.suspendLevelClock();
    this.addOnDrainHoldsLevelClock = true;
  }

  /**
   * A drain that stopped the clock and never reached its break (the window
   * was recovered already expired) must not leave the event with no level
   * clock. Called once the add-on is over for good.
   */
  private giveBackAddOnDrainLevelClock(): void {
    if (!this.addOnDrainHoldsLevelClock) return;
    if (this.addOnDrainPending || this.addOnBreakActive) return;
    this.addOnDrainHoldsLevelClock = false;
    if (
      !this.running ||
      this.onBreak ||
      this.stageEndPause ||
      this.blindTimer ||
      this.blindTransitionInFlight
    )
      return;
    const blindStructure = this.tournamentCache?.blind_structure || [];
    const remaining = this.savedBlindTimerRemaining;
    this.savedBlindTimerRemaining = 0;
    this.startBlindTimer(blindStructure, remaining > 0 ? remaining : undefined);
  }

  /** Synchronized break: pause blind timer and broadcast break event */
  async pauseForBreak(breakDurationMs: number): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle) || this.onBreak) return;
    /**
     * A DAY THAT IS ENDING TAKES NO BREAK (multi-day, 2026-09-24). The
     * stage-end pause already holds every table, the level clock is stopped,
     * and the bag closes any break in progress. Starting one here would write
     * on_break to a row the bag is about to close and hand the level clock to
     * resumeFromBreak. A stage still being seated has no tables to break.
     */
    if (this.stageEndPause || this.stageResumeInProgress) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Break refused - the stage is ending or resuming`
      );
      return;
    }
    /**
     * ═════════════════════════════════════════════════════════════════════
     *  A SPIN NEVER BREAKS — AND THE GATE LIVES HERE (2026-08-27)
     * ═════════════════════════════════════════════════════════════════════
     *
     * The eligibility rule used to live only in the CALLER: GameServer checked
     * `takesSynchronizedBreaks()` before pausing anything, and pauseForBreak
     * itself would break whatever it was handed. Production disagrees with
     * that arrangement — 68 Spin rows carried `break_started_at` stamped
     * inside the :55 window across 2026-08-27/28, several stopped before
     * finishing level 1 — and a 3-handed hyper whose levels are three minutes
     * cannot survive a five-minute stop plus two minutes of last-hand grace.
     *
     * A caller-side gate is one forgotten `&&`, one new call site, or one
     * unpopulated `tournamentCache` away from breaking a hyper, so the refusal
     * is stated where the break actually starts. `breakApplies()` re-reads the
     * row when the cache is not populated, which is the window a manager sits
     * in between `this.running = true` at the top of start() and the row
     * landing a query later.
     */
    const breakStartGeneration = this.synchronizedBreakStartGeneration;
    const applies = await this.breakApplies();
    // breakApplies may be waiting on the tournament row while shutdown fences
    // this manager. Never let that retired continuation begin a new break.
    if (!this.lifecycleIsCurrent(lifecycle)) return;
    // Eligibility can await the database while another request starts and
    // even finishes this break. The old request must not clear its countdown
    // or park the field again after release. onBreak alone misses that latter
    // case, so retain the accepted start generation across the release.
    if (
      this.onBreak ||
      this.synchronizedBreakStartGeneration !== breakStartGeneration ||
      this.stageEndPause ||
      this.stageResumeInProgress
    )
      return;
    if (!applies) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Break refused - this format does not take the :55 break`
      );
      return;
    }
    // A synchronized break is allowed to overlap the durable add-on break.
    // If the add-on already suspended the level clock, preserve that exact
    // remaining time instead of measuring a null timer as a fresh full level;
    // the synchronized break becomes the pause owner until one of them ends.
    const addOnBreakAlreadyOwnsLevelClock = this.addOnBreakActive && this.addOnBreakOwnsLevelClock;
    const acceptedBreakGeneration = ++this.synchronizedBreakStartGeneration;
    const proposedBreakStartedAt = new Date().toISOString();
    this.breakCountdownAnchor = {
      generation: acceptedBreakGeneration,
      startedAt: proposedBreakStartedAt,
    };
    this.onBreak = true;
    if (this.addOnBreakActive) this.addOnBreakOwnsPause = false;
    // A NEW break: its countdown has not started yet, so beginBreakCountdown
    // is allowed to stamp an end time exactly once. See breakCountdownStarted.
    this.breakCountdownStarted = false;
    this.synchronizedBreakEndsAtMs = 0;

    // Save remaining blind timer time
    // TOURNEY-AUDIT 2026-07-24 (sweep 4): the empty-structure guard used to
    // `return` AFTER setting onBreak=true but BEFORE clearing the timer —
    // leaving the level clock running through the "break" with onBreak stuck
    // true. The timer is now always cleared once the break begins.
    /**
     * DEAD LEVEL CLOCK (2026-08-23). This measurement used to live entirely
     * inside `if (this.blindTimer)`, so a break that landed while no timer was
     * armed left `savedBlindTimerRemaining` at whatever it happened to hold —
     * 0 on the first break of a tournament. resumeFromBreak read that 0 as
     * "arm nothing", and the tournament played out the rest of its life at one
     * blind level.
     *
     * blindTimer is legitimately null for seconds at a time: advanceBlindLevel
     * consumes it on fire and does not re-arm until it has awaited a blind
     * write per table, the current_level persist, the level_up broadcast and
     * possibly a prize-pool finalization. A :55 break inside that window is
     * exactly the case that killed the clock.
     *
     * Every path now leaves a usable remaining time, and resumeFromBreak arms
     * unconditionally.
     */
    if (!addOnBreakAlreadyOwnsLevelClock) this.suspendLevelClock();

    console.log(
      `[Tournament:${this.tournamentId.slice(0, 8)}] SYNCHRONIZED BREAK - ${Math.round(breakDurationMs / 60000)} minutes`
    );

    /**
     * Dan 2026-08-19: persist the break. It used to live only on this instance,
     * so a break was invisible to the database, unverifiable after the fact,
     * and lost entirely if the engine restarted mid-break.
     *
     * break_ends_at is deliberately NULL here. At :55 we only announce the LAST
     * HAND — the five minutes do not start until every table has finished it.
     * beginBreakCountdown() fills in the end time once that happens, which is
     * why a break runs a little over five minutes end to end.
     */
    try {
      const persisted = await supabase
        .from('tournaments')
        .update({
          on_break: true,
          break_started_at: proposedBreakStartedAt,
          break_ends_at: null,
        })
        .eq('id', this.tournamentId);
      // Supabase returns a failed write rather than throwing it; report it
      // through the same channel as a thrown one. Only a write that returned
      // without an error proves the row now says the level clock is paused,
      // and the Horse tournament context must not keep reporting a running
      // clock for the rest of its refresh interval.
      if (persisted.error)
        reportError(persisted.error, 'TournamentManagerBase.pauseForBreak_persist');
      else refreshTournamentBrainContextAfterClockCommit(this.tournamentId);
    } catch (err) {
      reportError(err, 'TournamentManagerBase.pauseForBreak_persist');
    }
    // Persistence was admitted by this generation, but its response may return
    // after the generation was fenced. The retired manager must not publish or
    // pause table engines behind shutdown's final ownership snapshot.
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== acceptedBreakGeneration
    )
      return;

    const blindStructure = this.tournamentCache?.blind_structure || [];
    // Derived past the end of the structure. The clamped index used to show the
    // last PERSISTED level on the break card while the felt played an escalated
    // one — the same "client shows 750/1500, table plays 12,000/24,000" split
    // that resolveBlindLevel exists to close.
    const nextLevel = this.resolveBlindLevel(blindStructure, this.currentLevel);
    /**
     * THE PAYLOAD MUST NOT INVENT AN END TIME (2026-08-27).
     *
     * This used to send `breakEndsAt: now + breakDurationMs`, i.e. :55 plus
     * five minutes, in the same breath as persisting `break_ends_at: null` for
     * exactly the reason documented above: at :55 only the LAST HAND is
     * announced, and the five minutes start when it lands. Every consumer of
     * this event counted down to that fabricated instant, so the break screen,
     * the tournament clock and the blinds tab all reached 0:00 up to
     * LAST_HAND_GRACE_MS (two minutes) before play actually resumed, and then
     * sat there under a full-screen opaque overlay.
     *
     * `phase` says which half of the break this is, and `breakEndsAt` is null
     * until beginBreakCountdown knows the real answer. A client that cannot
     * read a clock renders "Last Hand" rather than a wrong number.
     */
    // Gameplay custody precedes its announcement. A delayed transport must
    // not leave the field dealing behind the already-persisted break.
    // 2026-08-18: the break screen is a full-screen opaque overlay
    // (TournamentBreakScreen.css: position fixed, inset 0, z-index 700), and
    // until now NOTHING stopped the tables underneath it. Every player sat
    // behind the overlay while hands were dealt: they auto-folded every hand
    // and paid blinds and antes for the whole five minutes. In a turbo that is
    // roughly a level and a half, enough to blind a short stack out "during
    // the break". Worse, the overlay is minimizable, so a player who knew to
    // close it kept playing against players who did not.
    //
    // pauseAfterHand() is the same mechanism hand-for-hand already uses: the
    // current hand is played to the end and no new hand is dealt.
    for (const engine of this.tableEngines.values()) {
      if (!this.lifecycleIsCurrent(lifecycle)) return;
      try {
        // Budget the pause for the WHOLE break: the last hand still has to
        // finish, then five minutes run on top of that. The engine's default
        // 120s safety timeout would otherwise resume dealing mid-break.
        // beforeNextHand: a break means STOP. A table that was idle at :55
        // must park without dealing, and no table may open a new hand until
        // the break ends. (Hand-for-hand deliberately does NOT pass this.)
        engine.pauseAfterHand(breakDurationMs + TournamentManagerBase.LAST_HAND_GRACE_MS, {
          beforeNextHand: true,
          untilResumed: true,
        });
      } catch (err) {
        reportError(err, 'TournamentManagerBase.pauseForBreak_pause_engine');
      }
    }

    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== acceptedBreakGeneration
    )
      return;

    await this.broadcast('tournament_break', {
      level: this.currentLevel,
      phase: 'last_hand',
      breakDurationMinutes: Math.round(breakDurationMs / 60000),
      breakEndsAt: null,
      synchronized: true,
      nextLevel: nextLevel
        ? {
            smallBlind: nextLevel.smallBlind,
            bigBlind: nextLevel.bigBlind,
            ante: nextLevel.ante || 0,
          }
        : null,
    });
  }

  /**
   * Dan 2026-08-19: "ONCE THE LAST HAND ON EVERY TABLE IS COMPLETED, THE 5
   * MINUTE BREAK STARTS."
   *
   * True once every table of this tournament has finished the hand that was in
   * progress at :55 and is parked between hands. A tournament with no tables
   * counts as parked so it can never hold the whole platform's break hostage.
   *
   * PARKED MEANS NO CARDS IN THE AIR, WHOEVER IS HOLDING THE TABLE (2026-09-10).
   *
   * This asked `isWaitingForHandForHand()`, which is true only for a table
   * held at the gate by THIS pause with its loop sitting on it. The
   * maintenance break announces the last hand at :53, so by the time this runs
   * at :55 every table on the platform has already finished its hand and is
   * held by that break - and a table held by another authority, or an engine
   * that has already stopped, never answered true. At 12:55 on 2026-09-10 the
   * countdown waited out the whole 120 s grace ("Last hand did not land on
   * every table within 120s") and all 50 tournaments resumed at 13:02:30, two
   * and a half minutes after every cash table. Across that day tournament
   * tables took a median 136-176 s after :00 to deal again, cash tables 18-61 s.
   * #4105 removed the grace, so the same wait would now have no end at all.
   *
   * So a table counts when its loop is on the pause gate for ANY authority,
   * when its engine has stopped, or when the maintenance break is holding it
   * with no hand in flight (`handController === null`, the same proof the
   * maintenance restart gate trusts to replace the whole process). A table
   * with cards in the air still holds the countdown, and an inspection that
   * throws is still not proof.
   */
  /**
   * HOW MANY TABLES ARE STILL FINISHING (Dan 2026-11-07). While a break waits
   * on the last hand, every table that has already finished shows a waiting
   * card; it now says how many tables are still playing, so one slow decision
   * reads as "Waiting On 1 Table" rather than an unexplained wait.
   */
  breakWaitProgress(): { tablesFinishing: number; tablesTotal: number } {
    const engines = Array.from(this.tableEngines.values());
    let tablesFinishing = 0;
    for (const e of engines) {
      let parked = false;
      try {
        parked = e.isParkedBetweenHands() || (e.isMaintenancePaused() && e.isBetweenHands());
      } catch {
        parked = false;
      }
      if (!parked) tablesFinishing++;
    }
    return { tablesFinishing, tablesTotal: engines.length };
  }

  private lastPublishedBreakWait: string | null = null;

  /**
   * Publish the waiting progress to every table of this tournament, only when
   * it changed. Presentation only: it never decides when the countdown starts.
   */
  async publishBreakWaitProgress(): Promise<void> {
    if (!this.onBreak || this.breakCountdownStarted) return;
    const progress = this.breakWaitProgress();
    const key = `${this.synchronizedBreakStartGeneration}:${progress.tablesFinishing}/${progress.tablesTotal}`;
    if (key === this.lastPublishedBreakWait) return;
    this.lastPublishedBreakWait = key;
    await this.broadcast('break_wait', progress);
  }

  /**
   * THE 03:55 BREAK IS LONGER, AND SAYS WHY (Dan 2026-11-07). A tournament
   * break that overlaps the daily engine update ends when the update ends
   * (MaintenanceBreak.tournamentBreakEndsAt), so it runs about ten minutes.
   * GameServer marks it before the countdown starts and the countdown event
   * carries `extendedFor: 'daily_update'` so the break card can say so.
   */
  private breakExtendedForDailyUpdate = false;
  markBreakExtendedForDailyUpdate(extended: boolean): void {
    this.breakExtendedForDailyUpdate = extended;
  }

  areAllTablesParked(): boolean {
    const engines = Array.from(this.tableEngines.values());
    if (engines.length === 0) return true;
    return engines.every((e) => {
      try {
        if (e.isParkedBetweenHands()) return true;
        return e.isMaintenancePaused() && e.isBetweenHands();
      } catch {
        // A failed inspection is not proof that the active hand has settled.
        return false;
      }
    });
  }

  /**
   * Called once the last hand has landed on every table across every
   * tournament. Writes the real end time so the countdown players see reflects
   * when the break ACTUALLY started, not when the last hand was announced.
   */
  private breakCountdownAnchor: { generation: number; startedAt: string } | null = null;
  private breakCountdownOperation: { generation: number; promise: Promise<void> } | null = null;

  async beginBreakCountdown(
    breakDurationMs: number,
    deadlineMs = Date.now() + breakDurationMs
  ): Promise<void> {
    const generation = this.synchronizedBreakStartGeneration;
    if (this.breakCountdownOperation?.generation === generation)
      return this.breakCountdownOperation.promise;
    const operation = {
      generation,
      promise: Promise.resolve() as Promise<void>,
    };
    this.breakCountdownOperation = operation;
    operation.promise = this.persistBreakCountdown(breakDurationMs, deadlineMs).finally(() => {
      if (this.breakCountdownOperation === operation) this.breakCountdownOperation = null;
    });
    return operation.promise;
  }

  private async persistBreakCountdown(
    breakDurationMs: number,
    deadlineMs = Date.now() + breakDurationMs
  ): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle) || !this.onBreak) return;
    /**
     * ONCE STARTED, A COUNTDOWN IS NOT RESTARTED (2026-08-25).
     *
     * GameServer calls this twice for the same break whenever a tournament
     * starts while one is live: triggerSynchronizedBreak stamps every engine,
     * and holdIfBreakIsRunning then calls pauseForBreak + beginBreakCountdown
     * on the newcomer -- but its `toResume` sweep and the shared resume timer
     * mean an already-parked tournament can reach this a second time too.
     * pauseForBreak defends itself with `if (this.onBreak) return`; this had
     * no such guard, so the second call re-stamped break_ends_at further into
     * the future and quietly EXTENDED a break whose end time players had
     * already been shown.
     */
    if (this.breakCountdownStarted) return;
    const breakGeneration = this.synchronizedBreakStartGeneration;
    // A refused/unknown write keeps this same proposal; another caller must
    // never buy a later deadline by retrying the original break request.
    if (this.synchronizedBreakEndsAtMs === 0) this.synchronizedBreakEndsAtMs = deadlineMs;
    const endsAt = new Date(this.synchronizedBreakEndsAtMs).toISOString();
    const projection = 'id,on_break,break_started_at,break_ends_at';
    const anchorRead = await supabase
      .from('tournaments')
      .select(projection)
      .eq('id', this.tournamentId)
      .maybeSingle();
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== breakGeneration
    )
      return;
    const anchor = anchorRead.data;
    if (
      anchorRead.error ||
      anchor?.id !== this.tournamentId ||
      anchor.on_break !== true ||
      typeof anchor.break_started_at !== 'string' ||
      !Number.isFinite(Date.parse(anchor.break_started_at))
    )
      throw anchorRead.error ?? new Error('Tournament Break Anchor Is Unproven');
    if (
      this.breakCountdownAnchor?.generation !== breakGeneration ||
      Date.parse(this.breakCountdownAnchor.startedAt) !== Date.parse(anchor.break_started_at)
    )
      throw new Error('Tournament Break Anchor Changed');
    this.breakCountdownAnchor = { generation: breakGeneration, startedAt: anchor.break_started_at };
    let receipt: {
      id?: string;
      on_break?: boolean;
      break_started_at?: string;
      break_ends_at?: string | null;
    } | null = null;
    let writeError: unknown;
    if (
      anchor.break_ends_at !== null &&
      Date.parse(anchor.break_ends_at) !== this.synchronizedBreakEndsAtMs
    )
      throw new Error('Tournament Break Deadline Changed');
    if (Date.parse(anchor.break_ends_at ?? '') === this.synchronizedBreakEndsAtMs) receipt = anchor;
    try {
      if (!receipt) {
        const result = await supabase
          .from('tournaments')
          .update({ break_ends_at: endsAt })
          .eq('id', this.tournamentId)
          .eq('on_break', true)
          .eq('break_started_at', anchor.break_started_at)
          .is('break_ends_at', null)
          .select(projection)
          .maybeSingle();
        receipt = result.error ? null : result.data;
        writeError = result.error;
      }
    } catch (err) {
      writeError = err;
    }
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== breakGeneration
    )
      return;
    if (!receipt) {
      // A lost acknowledgement is not permission for another write. Read the
      // exact durable result once inside this original operation.
      const result = await supabase
        .from('tournaments')
        .select(projection)
        .eq('id', this.tournamentId)
        .maybeSingle();
      if (!result.error) receipt = result.data;
      else writeError = result.error;
    }
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== breakGeneration
    )
      return;
    if (
      receipt?.id !== this.tournamentId ||
      receipt.on_break !== true ||
      receipt.break_started_at !== anchor.break_started_at ||
      Date.parse(receipt.break_ends_at ?? '') !== this.synchronizedBreakEndsAtMs
    ) {
      const error = writeError ?? new Error('Tournament Break Countdown Is Not Durably Proven');
      reportError(error, 'TournamentManagerBase.beginBreakCountdown_persist');
      throw error;
    }
    this.breakCountdownStarted = true;
    // The database write began while this manager owned the generation. If its
    // response crosses the stop fence, do not announce a countdown from a
    // manager that no longer owns the tournament.
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== breakGeneration
    )
      return;
    await this.broadcast('tournament_break_started', {
      level: this.currentLevel,
      phase: 'counting_down',
      // The countdown seed every client needs. Without breakDurationMinutes
      // here, TournamentClock fell back to a hardcoded 300 seconds.
      breakDurationMinutes: Math.round(breakDurationMs / 60000),
      breakEndsAt: endsAt,
      synchronized: true,
      ...(this.breakExtendedForDailyUpdate ? { extendedFor: 'daily_update' } : {}),
    });
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      !this.onBreak ||
      this.synchronizedBreakStartGeneration !== breakGeneration
    )
      return;
    // An add-on that came due during the last hand of this break opens now,
    // inside the break, and runs to its end (see synchronizedBreakEndsAtMs).
    if (this.pendingAddOnPeriod && !this.addOnPeriodTriggered) {
      this.pendingAddOnPeriod = false;
      await this.triggerAddOnPeriod();
    }
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  WHAT UNIT DOES THIS TOURNAMENT PAY IN? (DIAMOND PHASE 8, 2026-09-14)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Read the tournament's club - the same three columns
   * `fn_ca_tournament_unit_cents` joins - so this manager can price a place in
   * the unit the database will settle it in. Best effort, and stated as such:
   * a read that fails leaves `tournamentClub` undefined and is reported, and
   * `tournamentUnit()` answers null rather than a guess. Nothing here blocks a
   * tournament from starting; the database ladder, not this cache, is the
   * authority on what is paid (`fn_settle_tournament_places` stamps
   * `tournament_players.prize` from its own unit-aware ladder).
   */
  protected async readTournamentClub(
    clubId: unknown,
    lifecycle?: TournamentLifecycleToken
  ): Promise<void> {
    const current = () =>
      !lifecycle ||
      (this.lifecycleIsCurrent(lifecycle) && this.tournamentCache?.club_id === clubId);
    if (!current()) return;
    if (clubId == null) {
      this.tournamentClub = null;
      return;
    }
    try {
      const { data, error } = await supabase
        .from('clubs')
        .select('asset,is_platform,union_id')
        .eq('id', clubId)
        .maybeSingle();
      if (error) throw error;
      if (!current()) return;
      this.tournamentClub = (data as TournamentUnitClubRow | null) ?? null;
    } catch (err) {
      if (!current()) return;
      this.tournamentClub = undefined;
      reportError(err, 'TournamentManagerBase.readTournamentClub');
    }
  }

  /**
   * The smallest amount this tournament can pay, in cents, or null when the
   * club could not be read. Null is a distinct answer, not a cent: a caller
   * that needs a number and gets null passes the named admission
   * `UNIT_CENTS_ASSET_NOT_READ` and says so where it does.
   */
  protected tournamentUnit(): number | null {
    return this.tournamentClub === undefined ? null : tournamentUnitCents(this.tournamentClub);
  }

  /**
   * Clear the persisted break flags together with any resumed active clock.
   * A tournament that ends on a break clears only its flags and resumes nothing.
   */
  protected async clearPersistedBreak(): Promise<void> {
    const lifecycle = this.running ? this.captureLifecycleToken() : null;
    if (
      this.pendingBreakResumeClock &&
      (!lifecycle ||
        !this.lifecycleIsCurrent(this.pendingBreakResumeClock.lifecycle) ||
        this.blindClockTerminalCommitted)
    )
      this.pendingBreakResumeClock = null;
    const structure = this.tournamentCache?.blind_structure || [];
    if (
      !this.pendingBreakResumeClock &&
      lifecycle &&
      !this.blindClockTerminalCommitted &&
      !this.pendingBlindTransition &&
      !this.addOnDrainPending &&
      !this.addOnBreakActive &&
      !(Date.parse(String(this.tournamentCache?.started_at ?? '')) > Date.now()) &&
      structure.length > 0
    ) {
      const level = this.resolveBlindLevel(structure, this.currentLevel) || structure[0];
      const durationMs = this.levelDurationMs(level);
      const remainingMs =
        this.savedBlindTimerRemaining > 0
          ? Math.min(Math.max(1000, this.savedBlindTimerRemaining), durationMs)
          : durationMs;
      this.pendingBreakResumeClock = {
        lifecycle,
        level: this.currentLevel,
        startedAtMs: Date.now() - (durationMs - remainingMs),
        durationMs,
      };
      this.breakReleaseRefusals = 0;
    }
    const clock = this.pendingBreakResumeClock;
    if (clock) {
      // One row version contains both the release and its credited clock. A
      // cold reader must never observe on_break=false with the old anchor.
      const { data, error } = await supabase
        .from('tournaments')
        .update({
          on_break: false,
          break_ends_at: null,
          level_started_at: new Date(clock.startedAtMs).toISOString(),
        })
        .eq('id', this.tournamentId)
        .eq('status', 'RUNNING')
        .eq('current_level', clock.level)
        .select('id,status,current_level,on_break,break_ends_at,level_started_at')
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        /**
         * A PROPOSAL THE ROW NO LONGER ACCEPTS IS RE-MEASURED, NOT REPLAYED
         * FOREVER (2026-09-20).
         *
         * An empty result is not proof of anything on its own. It is equally
         * a LOST ACKNOWLEDGEMENT - the row version committed and the response
         * did not arrive - and a filter that matched no row because
         * `current_level` moved between the read that measured this proposal
         * and this write. The first is why `pendingBreakResumeClock` is
         * retained and replayed byte-for-byte: the read-back recognises the
         * commit instead of crediting a second clock.
         *
         * Retained, it is also PINNED to the level it was measured at. When
         * the row really has moved on, every retry filters on a level that no
         * longer exists, matches nothing, and throws again - and the bounded
         * retry it arms can never land, however long it runs. Measured
         * 2026-09-18 23:12: 39 RUNNING tournaments, 794 players and
         * $11,198.75 adopted on a break that had expired 72 minutes earlier,
         * never released, still on_break 46 hours later.
         *
         * So the replay keeps its first, identical attempt - that is the lost
         * acknowledgement's whole recovery - and only a proposal refused
         * AGAIN asks the row what it actually committed. Nothing is released
         * here either way; an unproven result still throws.
         */
        this.breakReleaseRefusals += 1;
        if (this.breakReleaseRefusals >= TournamentManagerBase.BREAK_RELEASE_REMEASURE_AFTER) {
          const committed = await this.readCommittedBreakState();
          if (
            committed &&
            committed.status === 'RUNNING' &&
            committed.on_break === true &&
            committed.current_level !== clock.level
          ) {
            // The durable row is the authority on its own level, exactly as
            // it is at adoption. Drop the proposal it will never accept and
            // re-measure against what it committed.
            this.pendingBreakResumeClock = null;
            this.currentLevel = committed.current_level;
            publishTournamentLevel(this.tournamentId, this.currentLevel);
            this.breakReleaseRefusals = 0;
          }
        }
        throw new Error('Tournament break release did not acknowledge its exact level clock');
      }
      if (
        data.id !== this.tournamentId ||
        data.status !== 'RUNNING' ||
        data.current_level !== clock.level ||
        data.on_break !== false ||
        data.break_ends_at !== null ||
        Date.parse(String(data.level_started_at ?? '')) !== clock.startedAtMs
      ) {
        throw new Error('Tournament break release did not acknowledge its exact level clock');
      }
      this.breakReleaseRefusals = 0;
      // The row now says the level runs again from a new anchor. The Horse
      // tournament context must not keep reporting the paused clock.
      refreshTournamentBrainContextAfterClockCommit(this.tournamentId);
      return;
    }
    // A stopped event, an outstanding blind publication, an add-on pause or
    // a future booked start has no active level clock to credit here.
    const { error } = await supabase
      .from('tournaments')
      .update({ on_break: false, break_ends_at: null })
      .eq('id', this.tournamentId);
    // PostgREST reports rejected writes as a result, not a thrown exception.
    // The caller must retain its pause (or fail adoption) until acknowledged.
    if (error) throw error;
  }

  /**
   * What the row itself says about the break this manager is trying to
   * release. Read as its own statement, never merged with the cached
   * adoption row: the point of the read is that the cache is stale.
   */
  private async readCommittedBreakState(): Promise<{
    status: string;
    current_level: number;
    on_break: boolean;
  } | null> {
    const { data, error } = await supabase
      .from('tournaments')
      .select('id,status,current_level,on_break')
      .eq('id', this.tournamentId)
      .maybeSingle();
    if (error) throw error;
    if (!data || data.id !== this.tournamentId) return null;
    if (!Number.isSafeInteger(data.current_level)) return null;
    return {
      status: String(data.status),
      current_level: data.current_level as number,
      on_break: data.on_break === true,
    };
  }

  /** How long a release that could not finish waits before trying again. */
  static readonly BREAK_RESUME_RETRY_MS = 1_000;
  /**
   * How many empty results the retained proposal is replayed through before
   * the row is asked what it committed. One replay is the lost
   * acknowledgement's recovery and must stay exactly as it was.
   */
  static readonly BREAK_RELEASE_REMEASURE_AFTER = 2;

  /**
   * Arm the bounded, lifecycle-fenced retry that finishes a release which
   * could not finish in the pass that wanted it. One timer at a time; the
   * successful release clears it. A dead lifecycle arms nothing - a manager
   * that no longer owns the event leaves its flags for the one that does.
   */
  protected armBreakResumeRetry(lifecycle: TournamentLifecycleToken | null): void {
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle) || this.breakResumeRetryTimer) return;
    this.breakResumeRetryTimer = this.setLifecycleTimeout(() => {
      this.breakResumeRetryTimer = null;
      return this.resumeFromBreak();
    }, TournamentManagerBase.BREAK_RESUME_RETRY_MS);
  }

  /**
   * How often resumeFromBreak looks at the maintenance freeze again while it
   * waits for the thaw, and when a slow thaw becomes reportable. Elapsed
   * time cannot authorize releasing the break before the thaw commits.
   */
  static readonly MAINTENANCE_THAW_POLL_MS = 250;
  static readonly MAINTENANCE_THAW_WAIT_CEILING_MS = 90_000;

  /**
   * Wait until the platform freeze has lifted, which MaintenanceBreak.end()
   * does only once the thaw has finished. Returns early when this lifecycle
   * ends (stop() drains this very job, so a shutdown or a lost lease must not
   * sit here until the ceiling) or when another caller has already taken this
   * tournament off its break. Past the ceiling it reports once and retains
   * the paused clock until the freeze actually lifts.
   */
  protected async waitForMaintenanceThaw(lifecycle: TournamentLifecycleToken): Promise<void> {
    const startedAt = Date.now();
    let reportedSlowThaw = false;
    while (isMaintenanceFrozen() && this.onBreak && this.lifecycleIsCurrent(lifecycle)) {
      const waitedMs = Date.now() - startedAt;
      if (!reportedSlowThaw && waitedMs >= TournamentManagerBase.MAINTENANCE_THAW_WAIT_CEILING_MS) {
        reportedSlowThaw = true;
        reportError(
          new Error(
            `[Tournament:${this.tournamentId}] its break ended but the maintenance freeze was ` +
              `still on ${Math.round(waitedMs / 1000)}s later; retaining the paused clock ` +
              'until the maintenance thaw commits'
          ),
          'TournamentManagerBase.resumeFromBreak_thaw_wait_ceiling',
          { tournamentId: this.tournamentId }
        );
      }
      await new Promise<void>((resolve) => {
        const poll = setTimeout(resolve, TournamentManagerBase.MAINTENANCE_THAW_POLL_MS);
        poll.unref?.();
      });
    }
  }

  /** Resume from synchronized break: restart blind timer with remaining time */
  async resumeFromBreak(): Promise<void> {
    if (!this.onBreak) return;
    const lifecycle = this.running ? this.captureLifecycleToken() : null;
    if (this.running && !lifecycle) return;
    /**
     * A RUNNING TOURNAMENT COMES OFF ITS BREAK AFTER THE THAW (2026-09-10).
     *
     * fn_thaw_platform gives every in-flight deadline back the frozen
     * minutes, and its FIRST call snapshots whom to credit: every RUNNING
     * tournament with on_break = false has its level_started_at moved
     * forward. A tournament on this break is left out on purpose, because its
     * level clock was suspended here at :55 and has nothing to be given back.
     * Taking it off the break before that snapshot (on_break = false below,
     * then a freshly persisted level_started_at from startBlindTimer) would
     * credit a clock that never ran through the freeze: the database anchor
     * lands a whole break ahead, and the next engine to adopt the event
     * hands its level that much extra time.
     *
     * While the tournament countdown ended as long after the hour as its
     * pause loop had taken (18.8s at 16:55 on 2026-09-10; that hour's thaw
     * was done at 17:00:04.7), the resume landed after the snapshot by luck,
     * not by design. The countdown ends ON the hour now, with the maintenance
     * break (GameServer.triggerSynchronizedBreak), and so does a countdown a
     * replacement engine adopts, so a running tournament waits here until the
     * freeze lifts. MaintenanceBreak.end() lifts it only after the thaw, in
     * the same tick it starts waking tables, so the wait costs at most one
     * poll. Its tables are released by whichever of the two comes second:
     * this resume, or their maintenance resume wave.
     *
     * A lifecycle that ends during the wait leaves the break exactly as it is,
     * flags and all, for whoever owns the event next. A stopped tournament
     * does not wait at all: it only has flags to clear, exactly as before.
     */
    if (this.running && isMaintenanceFrozen()) {
      if (lifecycle) await this.waitForMaintenanceThaw(lifecycle);
      // Everything the wait may have changed is read again.
      if (!this.onBreak || !lifecycle || !this.lifecycleIsCurrent(lifecycle)) return;
    }
    /**
     * A TOURNAMENT THAT ENDS ON A BREAK STILL HAS TO COME OFF IT (2026-08-25).
     *
     * The guard here was `if (!this.running || !this.onBreak) return` — a
     * single early return that fired BEFORE the persisted flags were cleared.
     * stop() sets running = false, so a tournament whose final hand landed
     * during a break (or one torn down by a redeploy) left `on_break = true`
     * on its row with nothing left alive that would ever clear it. Measured
     * 2026-08-25: 7 tournaments carry on_break = true against no live break,
     * the oldest stamped 2026-08-22 09:55 and still true 70 hours later.
     *
     * The database is cleared unconditionally now; only the RESUMING half —
     * broadcasting, un-pausing engines, re-arming the level clock — is skipped
     * when the tournament is no longer running.
     */
    // Keep the hold throughout persistence. Concurrent deadline/adoption calls
    // must not release twice while the durable clear is still in flight.
    if (this.breakResumePersisting) {
      /**
       * A release is already in flight and owns this attempt - but an attempt
       * in flight is not an attempt that landed. Whoever wanted this one has
       * no other way back: on the adoption path this manager holds the
       * event's lease for the rest of its life and resumeLifecycle never runs
       * for it again. Leave the in-flight release alone and arm the bounded
       * retry, which no-ops the moment the release it is waiting on commits.
       */
      this.armBreakResumeRetry(lifecycle);
      return;
    }
    this.breakResumePersisting = true;
    try {
      await this.clearPersistedBreak();
    } catch (error) {
      reportError(error, 'TournamentManagerBase.resumeFromBreak_persist');
      this.armBreakResumeRetry(lifecycle);
      return;
    } finally {
      this.breakResumePersisting = false;
    }
    if (lifecycle && !this.lifecycleIsCurrent(lifecycle)) return;
    const resumedClock = this.pendingBreakResumeClock;
    this.pendingBreakResumeClock = null;
    if (this.breakResumeRetryTimer) {
      this.clearLifecycleTimeout(this.breakResumeRetryTimer);
      this.breakResumeRetryTimer = null;
    }
    this.onBreak = false;
    this.breakCountdownStarted = false;
    this.synchronizedBreakEndsAtMs = 0;
    if (!this.running) return;

    console.log(`[Tournament:${this.tournamentId.slice(0, 8)}] BREAK ENDED - resuming play`);

    // Announce in the same order, but transport acknowledgement cannot hold
    // gameplay after the durable break release has committed.
    const announcement = this.broadcast('break_ended', { level: this.currentLevel });
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return;

    /* Undo the pause taken in pauseForBreak only when no durable add-on break
       is still holding it. This is the exact Free Buy boundary: the :55
       synchronized break commonly overlaps the add-on break at start + 60m.
       Hand pause ownership to that break rather than dealing for the seconds
       between the two deadlines. Hand-for-hand independently owns its pause
       when active. */
    const addOnBreakStillActive = this.addOnDrainPending || this.addOnBreakActive;
    if (addOnBreakStillActive) {
      this.addOnBreakOwnsPause = true;
      this.addOnBreakOwnsLevelClock = true;
      // The clock stays stopped for a drain that has not reached its break;
      // the break takes this remainder over instead of measuring a null timer.
      if (this.addOnDrainPending) this.addOnDrainHoldsLevelClock = true;
    }
    // A day-ending event keeps its tables held: the break was never the
    // stage-end pause's owner and may not lift it.
    if (
      !this.successorDrainRequested &&
      !this.handForHandActive &&
      !addOnBreakStillActive &&
      !this.mysteryActivationBoundaryPending &&
      !this.stageEndPause
    ) {
      for (const engine of this.tableEngines.values()) {
        try {
          engine.resumeDealing();
        } catch (err) {
          reportError(err, 'TournamentManagerBase.resumeFromBreak_resume_engine');
        }
      }
    }

    // Restart blind timer with saved remaining time. AUDIT FIX 2026-07-19: on
    // fire, run the SAME full level transition as the normal timer (writes
    // blinds to tables, emits level_up, chip race, late-reg/add-on) instead of
    // a bare currentLevel++ that left table blinds unchanged and could freeze
    // escalation.
    /**
     * DRIFTING LEVEL CLOCK (2026-08-23). This used to hand-roll its own
     * setTimeout and set `blindTimerStartedAt = Date.now()` while the level's
     * nominal duration stayed the FULL level. pauseForBreak measures remaining
     * as `fullDuration - (now - blindTimerStartedAt)`, so a SECOND break in
     * the same level gave the level back every minute it had already played —
     * a level with one minute left returned from the break with ten. Across an
     * hourly break cadence that is how a level stops going up.
     *
     * The durable release uses the same clamp and back-dated anchor as
     * startBlindTimer, so the next pause measures the true remaining time.
     * Arm directly from that acknowledged anchor; another detached write
     * would expose an unpaused row with an obsolete clock to cold readers.
     *
     * Arming is unconditional. A zero here used to mean "no clock at all"
     * (see pauseForBreak); startBlindTimer with no override grants a fresh
     * full level, which is the safe direction to be wrong in.
     */
    if (!addOnBreakStillActive && !this.stageEndPause) {
      const blindStructure = this.tournamentCache?.blind_structure || [];
      const remaining = this.savedBlindTimerRemaining;
      // Cleared before arming: a stale value from a previous level must never
      // be readable by a later break that cannot measure the clock.
      this.savedBlindTimerRemaining = 0;
      if (resumedClock) {
        // Use the acknowledged anchor, including time spent awaiting its
        // response. Do not write a later anchor and grant that time twice.
        this.blindTimerStartedAt = resumedClock.startedAtMs;
        this.scheduleBlindLevelWake(
          blindStructure,
          Math.max(1000, resumedClock.startedAtMs + resumedClock.durationMs - Date.now())
        );
      } else {
        this.startBlindTimer(blindStructure, remaining > 0 ? remaining : undefined);
      }
    }

    // If add-on period was deferred due to break, trigger it now
    if (this.pendingAddOnPeriod && !this.addOnPeriodTriggered) {
      this.pendingAddOnPeriod = false;
      await this.triggerAddOnPeriod();
      if (!this.lifecycleIsCurrent(lifecycle)) return;
    }
    // Tables may all have parked during the break. Recheck after any deferred
    // add-on has acquired its own hold; no new table completion edge is due.
    this.advanceHandForHandBarrier();
    // Consolidation or elimination may have yielded while every table was
    // parked. A field split into single-player tables cannot deal the next
    // hand that would otherwise wake this work; the break end is that edge.
    this.requestEliminationSweep('break_ended');
    await announcement;
  }

  /**
   * synchronized_breaks=false (2026-08-22 parity): this tournament opts OUT of
   * the platform-wide :55 synchronized break and keeps dealing through it.
   *
   * Per-structure breaks are NOT implemented server-side — advanceBlindLevel
   * deliberately SKIPS `isBreak` rows in blind_structure (see the "Skip any
   * break entries" branch) — so for an opted-out tournament, skipping the
   * global break is the whole behavior; there is no per-structure break to
   * honor instead.
   */
  /**
   * FORMAT WINS OVER THE COLUMN (2026-08-27). `synchronized_breaks` defaults to
   * `true` in the schema and no Spin writer has ever set it otherwise: all
   * 28,788 Spin rows on the platform carry `true`. Reading the column alone
   * therefore says "break this hyper" for every Spin ever created, so the
   * format rule is applied first — see breakEligibility.ts.
   */
  synchronizedBreaksEnabled(): boolean {
    return mayTakeSynchronizedBreak(this.tournamentCache);
  }

  /**
   * The same question, asked where the break actually starts, and answered even
   * when `tournamentCache` has not been populated yet.
   *
   * A manager sits with `running = true` and `tournamentCache = null` from the
   * top of start() until the row lands one query later. Everything that reads
   * the cache alone treats that manager as an ordinary MTT, which is exactly
   * the wrong answer for the Spin it usually is. One extra SELECT on a path
   * that already writes to the row costs nothing and closes the window.
   */
  protected async breakApplies(): Promise<boolean> {
    if (this.tournamentCache) return mayTakeSynchronizedBreak(this.tournamentCache);
    const { data } = await supabase
      .from('tournaments')
      .select('tournament_type, variant, format_contract, synchronized_breaks')
      .eq('id', this.tournamentId)
      .maybeSingle();
    return mayTakeSynchronizedBreak(data);
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE FINAL TABLE IS ONE TABLE, NOT A HEADCOUNT (2026-08-27, P0)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * `final_table` was declared purely on `remaining <= table_size`, and the
   * deal poll gated on the same shape (`alive.length <= tableSize`). Neither
   * asks where those players are SITTING. A 9-max event that falls to nine
   * players spread three-three-three across three felts satisfies both — so
   * every one of them gets the final-table overlay while two thirds of the
   * field are at other tables, and `fn_settle_final_table_deal_atomic` will chop the pool
   * between nine players who never met.
   *
   * The count is a NECESSARY condition, never a sufficient one. The sufficient
   * one is this: exactly one live table still holds players. Consolidation is
   * the balancer's job (TableBalancer / checkTableBalance) — this is only the
   * gate, so a field that is short enough but not yet merged simply waits for
   * the balancer to finish, which is the correct behaviour and the reason the
   * two halves compose.
   *
   * Returns the number of live tables that still hold at least one seated
   * player, or `null` when it could not be read. A null is UNKNOWN, and every
   * caller treats unknown as "not yet" — the house rule already applied to the
   * elimination count. Declaring a final table one poll late costs nothing;
   * declaring one that is not there chops a tournament.
   */
  protected async countLiveTablesWithPlayers(): Promise<number | null> {
    const ids = await this.liveTournamentTableIdsWithPlayers();
    // A count plans nothing, so it leaves no board behind: the prefetch it
    // captured would otherwise be taken, up to 2 s later, by whichever board
    // read came next, after seats had moved (2026-11-27).
    this.lastLiveBoardPrefetch = null;
    return ids === null ? null : ids.length;
  }

  /**
   * The live tables of this tournament that still hold at least one seated
   * player, read from the DATABASE, or `null` when it could not be read.
   *
   * ─────────────────────────────────────────────────────────────────────────
   *  A TABLE WITH ONE PLAYER NEVER GETS AN ENGINE (2026-09-10)
   * ─────────────────────────────────────────────────────────────────────────
   *
   * `checkTableBalance` used to take its table list from `this.tableEngines`,
   * which holds only tables that are DEALING. A table cannot deal to one
   * player, so a table down to its last player has no engine, so the balancer
   * never saw it, so nobody ever moved that player to join anybody — and the
   * table stayed at one player for ever.
   *
   * Measured on production 2026-09-10: THIRTY-FIVE running events were in that
   * state, every live table holding exactly one funded player and no table
   * holding two. The worst was a $100 Freeroll with 36 players on 36 tables,
   * frozen since 10:04. They are not slow; they are structurally unable to
   * deal a hand, and every one of them holds prize money.
   *
   * So the balancer reads its tables from here instead. `loadBalancerTables`
   * already sources everything it needs from the database and only consults
   * `tableEngines` for a button seat, which defaults to 0 — an engineless
   * table has always been representable, it was simply never in the list.
   */
  protected prefetchRosterOnNextBoardRead = false;

  protected async liveTournamentTableIdsWithPlayers(
    includeRoster = false
  ): Promise<string[] | null> {
    const withRoster =
      includeRoster || (this.prefetchRosterOnNextBoardRead && this.tableEngines.size >= 2);
    this.prefetchRosterOnNextBoardRead = false;
    const lifecycle = this.captureLifecycleToken();
    const capturedEpoch = this.balanceBoardEpoch;
    const capturedAtMs = Date.now();
    this.lastLiveBoardPrefetch = null;
    const options = (label: string) => ({
      label,
      shouldContinue: () => this.lifecycleIsCurrent(lifecycle),
    });
    // Independent tournament-scoped reads run in parallel and project the
    // columns loadBalancerTables also needs so the follow-up board load skips
    // duplicate scans on the same epoch (incident 1e532243). When
    // includeRoster is true (Phase 6), tournament_players joins the same wave
    // so prepareFreshTableBalance / boundary planning completes in 1 RTT wave.
    const [
      { rows: liveTables, complete: tablesComplete },
      { rows: seats, complete: seatsComplete },
      rosterResult,
    ] = await Promise.all([
      fetchAllRows((cursor, limit) => {
        let query = supabase
          .from('tables')
          .select('id, max_players')
          .eq('tournament_id', this.tournamentId)
          .in('status', ['running', 'waiting'])
          .order('id', { ascending: true })
          .limit(limit);
        if (cursor) query = query.gt('id', cursor);
        return query;
      }, options('Tournament.balance_live_tables')),
      // Read every occupied table through its tournament relationship. Passing
      // the entire table inventory in a URL would itself cap large fields.
      fetchAllRows((cursor, limit) => {
        let query = supabase
          .from('table_seats')
          .select(
            'id, table_id, user_id, stack, seat_number, tables!table_seats_table_id_fkey!inner(tournament_id)'
          )
          .eq('tables.tournament_id', this.tournamentId)
          .is('left_at', null)
          .order('id', { ascending: true })
          .limit(limit);
        if (cursor) query = query.gt('id', cursor);
        return query;
      }, options('Tournament.balance_live_seats')),
      withRoster
        ? fetchAllRows((cursor, limit) => {
            let query = supabase
              .from('tournament_players')
              .select('id, table_id, seat_number')
              .eq('tournament_id', this.tournamentId)
              .in('status', ['registered', 'playing'])
              .order('id', { ascending: true })
              .limit(limit);
            if (cursor) query = query.gt('id', cursor);
            return query;
          }, options('Tournament.balance_live_roster'))
        : Promise.resolve(null),
    ]);
    if (!tablesComplete) return null;
    const ids = liveTables.map((t: { id: string }) => t.id).filter(Boolean);
    if (ids.length === 0) return [];
    if (!seatsComplete) return null;
    const holding = new Set(seats.map((s: { table_id: string }) => s.table_id));
    if (
      this.balanceBoardEpoch === capturedEpoch &&
      seats.every(
        (s: { user_id?: unknown }) => typeof s.user_id === 'string' && s.user_id.length > 0
      )
    ) {
      const tablesById = new Map<string, { id: string; max_players: number | null }>();
      for (const row of liveTables as Array<{ id: string; max_players?: number | null }>) {
        if (row.id) tablesById.set(row.id, { id: row.id, max_players: row.max_players ?? null });
      }
      this.lastLiveBoardPrefetch = {
        epoch: capturedEpoch,
        capturedAtMs,
        tablesById,
        seats: (
          seats as Array<{
            table_id: string;
            user_id: string;
            stack?: number | null;
            seat_number?: number | null;
          }>
        ).map((s) => ({
          table_id: s.table_id,
          user_id: s.user_id,
          stack: s.stack ?? null,
          seat_number: s.seat_number ?? null,
        })),
        ...(rosterResult?.complete
          ? {
              roster: (
                rosterResult.rows as Array<{
                  table_id?: string | null;
                  seat_number?: number | null;
                }>
              ).map((r) => ({
                table_id: r.table_id ?? null,
                seat_number: r.seat_number ?? null,
              })),
            }
          : {}),
      };
    }
    return ids.filter((id) => holding.has(id));
  }

  /** Late registration state is owned by fn_close_tournament_entry_window. */
  protected isLateRegClosed(): boolean {
    return this.prizePoolFinalized || this.tournamentEntryWindowClosed;
  }

  private clearTournamentEntryCloseTimer(): void {
    if (!this.tournamentEntryCloseTimer) return;
    this.clearLifecycleTimeout(this.tournamentEntryCloseTimer);
    this.tournamentEntryCloseTimer = null;
  }

  /**
   * Arm exactly one lifecycle-owned check from a DATABASE-RELATIVE delay.
   * No database timestamp is compared with Date.now(): clocks on different
   * hosts never decide whether a paid entry is still legal.
   */
  private armTournamentEntryCloseTimer(retryAfterMs: number): void {
    this.clearTournamentEntryCloseTimer();
    const delayMs = Math.min(Math.max(0, Math.ceil(retryAfterMs)), 2_147_483_647);
    this.tournamentEntryCloseTimer = this.setLifecycleTimeout(() => {
      this.tournamentEntryCloseTimer = null;
      return this.reconcileTournamentEntryWindow('engine.entry_window_deadline');
    }, delayMs);
  }

  /**
   * Start, resume, blind transitions, the exact minutes timer and the durable
   * manager wake all enter this one serialized operation. A committed close
   * leaves a database receipt plus wake; that wake cannot be acknowledged by
   * the elimination loop until this method proves the reprice complete.
   */
  protected async reconcileTournamentEntryWindow(source: string): Promise<boolean> {
    if (this.tournamentEntryCloseOperation) return this.tournamentEntryCloseOperation;
    let operation!: Promise<boolean>;
    operation = this.reconcileTournamentEntryWindowOnce(source).finally(() => {
      if (this.tournamentEntryCloseOperation === operation) {
        this.tournamentEntryCloseOperation = null;
      }
    });
    this.tournamentEntryCloseOperation = operation;
    return operation;
  }

  /** Implemented by the receipt owner; a status/refusal alone cannot stop a dealer. */
  /** Resolve the original terminal request before admitting any dealer. */
  protected async continueOriginalTerminalRequest(): Promise<boolean> {
    return false;
  }

  protected async adoptCommittedTerminalOutcome(): Promise<boolean> {
    return false;
  }

  private async reconcileTournamentEntryWindowOnce(source: string): Promise<boolean> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return false;

    let data: unknown;
    let error: { message?: string } | null = null;
    try {
      const response = await supabase.rpc('fn_close_tournament_entry_window', {
        p_tournament_id: this.tournamentId,
        p_source: source,
      });
      data = response.data;
      error = response.error;
    } catch (err) {
      error = { message: err instanceof Error ? err.message : String(err) };
    }
    if (!this.lifecycleIsCurrent(lifecycle)) return false;

    const result = (data ?? {}) as TournamentEntryWindowResult;
    if (!error && result.ok === false && result.reason === 'tournament_not_running') {
      // An external terminal transaction can commit while this manager still
      // owns a stale entry-reprice wake. Adopt its verified receipt before
      // that obsolete work prevents the ordinary finish stage from running.
      if (await this.adoptCommittedTerminalOutcome()) return false;
      if (!this.lifecycleIsCurrent(lifecycle)) return false;
    }
    if (error || result.ok !== true || typeof result.entry_closed !== 'boolean') {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] entry-window authority refused ${source}: ${error?.message ?? result.reason ?? 'invalid contract'}`
        ),
        'Tournament.entry_window_close_refused'
      );
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }

    if (!result.entry_closed) {
      this.tournamentEntryWindowClosed = false;
      this.tournamentEntryRepricePending = false;
      const retryAfterMs = Number(result.retry_after_ms);
      if (result.window_mode === 'minutes' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
        this.armTournamentEntryCloseTimer(retryAfterMs);
      } else {
        this.clearTournamentEntryCloseTimer();
      }
      return true;
    }

    this.clearTournamentEntryCloseTimer();
    this.tournamentEntryWindowClosed = true;

    if (!this.tournamentEntryCloseAnnounced) {
      this.tournamentEntryCloseAnnounced = true;
      try {
        await this.broadcast('late_reg_closed', {
          prizePool: Number(result.prize_pool ?? this.tournamentCache?.prize_pool) || 0,
        });
      } catch (err) {
        reportError(err, 'Tournament.entry_window_close_broadcast_failed');
      }
      if (!this.lifecycleIsCurrent(lifecycle)) return false;
    }

    // The entry boundary and add-on boundary are distinct. Entry closes now;
    // add-on chips keep the pool mutable until the persisted add-on deadline.
    if (result.finalization_deferred === true && result.reason === 'addon_required') {
      this.tournamentEntryRepricePending = false;
      if (
        this.addOnPeriodTriggered &&
        this.tournamentCache?.addon_from_start === true &&
        Date.parse(String(this.tournamentCache.addon_period_ends_at)) -
          Date.parse(String(this.tournamentCache.addon_period_started_at)) >
          this.addOnBreakDurationMs()
      ) {
        // The database's earliest entry boundary also ends FreeBuy's early
        // purchase phase. A thaw-shifted offer deadline must not leave play
        // running after registration has closed. The existing drain still
        // waits for every hand and owns the one full closing minute.
        await this.continueFreeBuyClosingDrain();
        if (!this.lifecycleIsCurrent(lifecycle)) return false;
      }
      if (this.tournamentCache?.add_on_available && !this.addOnPeriodTriggered) {
        // During the :55 break's last hand the break's end is not known yet:
        // beginBreakCountdown opens the add-on the moment it is. Once the
        // countdown is running the add-on opens now, inside the break.
        if (this.onBreak && !this.breakCountdownStarted) {
          this.pendingAddOnPeriod = true;
        } else {
          await this.triggerAddOnPeriod();
          if (!this.lifecycleIsCurrent(lifecycle)) return false;
        }
      }
      return true;
    }

    if (result.finalized !== true) {
      reportError(
        new Error('entry-window authority closed entry without finalizing or deferring the pool'),
        'Tournament.entry_window_close_contract_invalid'
      );
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }

    const finalPool = readTournamentPrizePool(result.prize_pool);
    if (
      finalPool === null ||
      !Array.isArray(result.payout_structure) ||
      !parsePayoutStructure(result.payout_structure)
    ) {
      reportError(
        new Error('entry-window authority returned an unreadable final pool or payout structure'),
        'Tournament.entry_window_close_result_unreadable'
      );
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }
    this.prizePoolFinalized = true;
    if (this.tournamentCache) {
      this.tournamentCache.prize_pool = finalPool;
      this.tournamentCache.prize_pool_finalized = true;
      this.tournamentCache.payout_structure = result.payout_structure;
    }

    this.tournamentEntryRepricePending = result.reprice_pending === true;
    if (!this.tournamentEntryRepricePending) return true;

    const repriced = await this.recalculateEliminatedPrizes(finalPool);
    if (!this.lifecycleIsCurrent(lifecycle)) return false;
    if (!repriced) {
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }

    const { data: completeData, error: completeError } = await supabase.rpc(
      'fn_complete_tournament_entry_reprice',
      { p_tournament_id: this.tournamentId }
    );
    if (!this.lifecycleIsCurrent(lifecycle)) return false;
    const completion = (completeData ?? {}) as {
      ok?: boolean;
      reason?: string;
      mismatches?: number;
    };
    if (completeError || completion.ok !== true) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] final-field reprice proof refused: ${completeError?.message ?? completion.reason ?? 'invalid contract'} (${Number(completion.mismatches) || 0} mismatches)`
        ),
        'Tournament.entry_window_reprice_unproven'
      );
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }
    this.tournamentEntryRepricePending = false;
    return true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  MYSTERY BOUNTY — ACTIVATION
  // ═══════════════════════════════════════════════════════════════════════════

  /** Local mirror of `tournaments.mystery_bounty_stage`, so the sweep below is
   *  free until the phase is genuinely eligible. Refreshed from the seed RPC's
   *  own answer, which is the only thing allowed to change it. */
  protected mysteryBountyStage: MysteryBountyStage = 'pending';
  /** Guard against two sweeps overlapping across an await. */
  private mysteryBountySeeding = false;
  /** The ladder has been sealed for the lobby (or the database says it was). */
  private mysteryLadderSealed = false;
  /** Earliest time the next seal attempt may run after one that failed. */
  private mysteryLadderSealRetryAt = 0;
  /**
   * Every entry this event took - one per registration plus one per rebuy or
   * re-entry, which both increment `tournament_players.rebuys` on the one row
   * a player holds. Read once, after entry closes, because it cannot change
   * after that. `null` until read. See readMysteryTotalEntries.
   */
  protected mysteryTotalEntries: number | null = null;

  /**
   * THE MYSTERY PHASE OPENS AT A HAND BOUNDARY THE ENGINE HOLDS (2026-10-01).
   *
   * Activation may only flip between hands, and the elimination sweep that
   * decides it runs AFTER the busting hand, asynchronously. Nothing held the
   * next deal for it: hand-for-hand parks only multi-table events and its
   * barrier resumes the instant the last table parks. So whenever the bubble
   * burst at a final table, the next hand was already dealt by the time the
   * sweep asked, the predicate answered `hand_in_progress`, nothing re-asked,
   * and the chests never opened. Production 2026-09-11..30: 13 at-the-money
   * mystery events with at least two paid places (6882feb8, 1d29ce9e,
   * ad2379b2, 3e7119e3, 57aed9fc ...) paid every in-the-money knockout the
   * flat bounty and never drew a single envelope.
   *
   * A bust that can cross the threshold now parks every table before its next
   * deal until the sweep has answered. A `hand_in_progress` answer keeps the
   * hold, and each table parking re-drives the sweep; any other answer
   * releases it. The hold belongs to the activation result, never an elapsed
   * timeout: an expired pause previously allowed a paid knockout to happen
   * before activation. Hand-for-hand cannot release this overlapping hold.
   */
  protected mysteryActivationBoundaryPending = false;
  /** Conservative survivor hint, reduced at every post-close hand completion. */
  protected mysteryPlayersRemainingHint: number | null = null;
  private readonly mysteryActivationBoundaryEngines = new Set<ServerTableEngine>();

  /** Record this hand's bust hint and decide whether to hold the next deal. */
  protected mysteryActivationMayOpenOnBust(
    finalStacks: ReadonlyArray<{ stack: unknown }>
  ): boolean {
    const t = this.tournamentCache;
    if (!t?.is_mystery_bounty || this.mysteryBountyStage !== 'pending') return false;
    if (this.isCohortSatellite()) return false;
    const busted = finalStacks.filter((player) => Number(player.stack) <= 0).length;
    const hint = this.mysteryPlayersRemainingHint;
    // Unknown is not "far away": hold, and let the verified count decide.
    if (hint == null) return true;
    const after = hint - busted;
    // Hand completions can outrun the asynchronous sweep. Carry every bust
    // forward once entry is closed, or two tables can cross the paid boundary
    // while both callbacks still subtract from the same old field count.
    if (this.prizePoolFinalized) this.mysteryPlayersRemainingHint = after;
    // The bust that leaves one player ends the event; there is nothing to open.
    if (after <= 1) return false;
    const mode = (t.mystery_bounty_activation || 'at_the_money') as MysteryBountyActivationMode;
    /* TOTAL ENTRIES, NOT `current_players` (2026-10-05). `current_players`
       drains to the players still in, so "the last 20% of the field" was
       measured against the survivors and could never be reached. The real
       entry count is read once entry closes (readMysteryTotalEntries); before
       that the phase cannot open at all, and an unread count after the close
       holds the boundary rather than guessing. */
    const totalEntries = this.mysteryTotalEntries;
    /* EVERY MODE NEEDS THE COUNT NOW (2026-10-05): a mystery bounty of 10 or
       fewer entries never opens chests (Dan, mysteryBountyFieldTooSmall), and
       its 50/30/20 ladder would otherwise read as "at the money" at three
       players left. Unread after the close holds and lets the sweep read it. */
    if (totalEntries == null) return this.prizePoolFinalized;
    // A chests-only event (Dan 2026-10-22: regular half 0, no bounty before the
    // money) opens its chests at the money whatever the field size; the same
    // test as isChestsOnlyMysteryRow, written inline so this method needs no
    // new collaborator.
    const chestsOnly =
      t.mystery_bounty_regular_pool_percent != null &&
      t.mystery_bounty_regular_pool_percent !== '' &&
      Number(t.mystery_bounty_regular_pool_percent) === 0;
    if (!chestsOnly && mysteryBountyFieldTooSmall(totalEntries)) return false;
    return mysteryBountyThresholdReached(
      mode,
      t.mystery_bounty_activation_value,
      after,
      totalEntries,
      countPaidPlaces(t.payout_structure)
    );
  }

  /** Park every table before its next deal until the activation sweep answers. */
  protected holdMysteryActivationBoundary(): void {
    if (!this.running) return;
    this.mysteryActivationBoundaryPending = true;
    // Mystery owns its pause even when hand-for-hand overlaps it. A clock
    // expiring must never authorize an ITM hand before the chests are sealed.
    for (const engine of this.tableEngines.values()) {
      engine.pauseAfterHand(undefined, { beforeNextHand: true, untilResumed: true });
      this.mysteryActivationBoundaryEngines.add(engine);
    }
  }

  /** Give back exactly the hold armed above, deferring to any other owner. */
  protected releaseMysteryActivationBoundary(): void {
    if (!this.mysteryActivationBoundaryPending) return;
    this.mysteryActivationBoundaryPending = false;
    const engines = [...this.mysteryActivationBoundaryEngines];
    this.mysteryActivationBoundaryEngines.clear();
    if (!this.running) return;
    if (this.handForHandActive) {
      this.advanceHandForHandBarrier();
      return;
    }
    if (
      this.onBreak ||
      this.stageEndPause ||
      this.addOnDrainPending ||
      (this.addOnBreakActive && this.addOnBreakOwnsPause) ||
      this.satelliteQualifierBoundaryPending
    )
      return;
    for (const engine of engines) {
      if (![...this.tableEngines.values()].includes(engine)) continue;
      try {
        if (!this.successorDrainRequested) engine.resumeDealing();
      } catch (err) {
        reportError(err, 'Tournament.mystery_activation_boundary_release_failed', {
          tournamentId: this.tournamentId,
        });
      }
    }
  }

  /**
   * True only when NO table in this event has a hand in progress.
   *
   * A table whose only controller is a retained original that never started,
   * held at the pause gate by the activation boundary itself, has no hand in
   * progress: no card is dealt and no decision made, and it starts after the
   * activation like any later hand. Counting it as a live hand made the
   * boundary wait for the hand and the hand wait for the boundary - the
   * circular wait that froze Satellites 25 and 30 on 2026-11-05, here on the
   * mystery activation boundary (isPreparedOriginalHeldAtPauseGate).
   */
  protected allTablesBetweenHands(): boolean {
    for (const engine of this.tableEngines.values()) {
      try {
        if (engine.isPreparedOriginalHeldAtPauseGate?.() === true) continue;
        if (!engine.isBetweenHands()) return false;
      } catch {
        // An engine that cannot answer is an engine we cannot vouch for.
        // Refusing to activate costs a few seconds; activating over a live
        // hand changes the value of a decision already made.
        return false;
      }
    }
    return true;
  }

  /**
   * Open the mystery phase, if this is the moment.
   *
   * Called from the elimination sweep, which already runs between hands and
   * already knows how many players are left. Everything expensive is behind
   * the cheap `stage !== 'pending'` test, so a non-mystery event pays one
   * boolean per sweep.
   *
   * The INVENTORY is built here, in TypeScript, from the one tier ladder in
   * `config/mysteryBountySpec.ts`, and shuffled with the CSPRNG before it goes
   * anywhere near the database. `fn_mystery_bounty_seed` refuses to invent
   * chests of its own precisely so a second ladder cannot come into existence
   * — three of them already had, and none agreed.
   */
  protected async maybeActivateMysteryBounty(playersRemaining: number): Promise<boolean | void> {
    if (this.mysteryBountyStage !== 'pending') return;
    const t = this.tournamentCache;
    if (!t?.is_mystery_bounty) return;
    if (this.mysteryBountySeeding) return true;

    // The bounty pool grows with every late entry, so read it fresh rather
    // than from the cache: the cached row was loaded at start().
    // `as any` on the row, not on the query: the generated Supabase types were
    // last regenerated before the mystery_bounty_* columns existed, so the
    // typed client resolves a select naming them to GenericStringError and
    // every field access below is an error. The columns are real — they are
    // created by 20260825410000 and CHECK 17 verifies that against the live
    // schema on every branch.
    const { data: freshRow } = await supabase
      .from('tournaments')
      .select(
        // mystery_bounty_top_percent 2026-08-29: it was READ fourteen lines
        // below and never selected, so `fresh.mystery_bounty_top_percent` was
        // always undefined, `undefined == null` is true, and EVERY event built
        // its chest at the 20% default. That is the exact defect
        // mysteryBountySpec.ts says it fixed -- "an event configured at 25%
        // would advertise 25% and pay 20%" -- fixed in the spec and never
        // wired to the query. On a 25,000 mystery pool configured at 30% the
        // lobby advertises 7,500 and the chest holds 5,000.
        'bounty_pool, bounty_pool_paid, prize_pool_finalized, mystery_bounty_stage, mystery_bounty_pool_percent, ' +
          'mystery_bounty_regular_pool_percent, mystery_bounty_profile, mystery_bounty_activation, ' +
          'mystery_bounty_activation_value, mystery_bounty_top_percent, payout_structure, current_players'
      )
      .eq('id', this.tournamentId)
      .maybeSingle();
    const fresh = freshRow as any;
    if (!fresh) return true;

    if (fresh.mystery_bounty_stage && fresh.mystery_bounty_stage !== 'pending') {
      // Another process (a previous incarnation of this manager, most likely)
      // already opened it. Adopt its answer rather than racing it.
      this.mysteryBountyStage = fresh.mystery_bounty_stage as MysteryBountyStage;
      return;
    }

    /* DIAMOND PHASE 9: the unit this event pays in - a cent for a chip
       event, a whole Diamond for a Diamond event - read from the club beside
       the tournament row at start (tournamentUnit). A club that could not be
       read is not a cent: an inventory built at the wrong unit would be
       refused by the seed (chest_not_on_unit / inventory_mismatch) and the
       chests would never open, so a manager that does not know its unit
       does not seed; the next sweep reads again. */
    const unitCents = this.tournamentUnit();
    if (unitCents == null) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] mystery bounty not seeded: the tournament's club was not read, so its unit is unknown`
        ),
        'Tournament.mystery_bounty_unit_unknown'
      );
      return true;
    }
    /* MYSTERY CHESTS ARE WHOLE CHIPS (Dan 2026-10-22: "MYSTERY BOUNTIES ARE
       ALWAYS FULL CHIP AMOUNTS, NEVER FRACTIONS"). A chip event's money unit is
       a cent, but its chests are built on whole chips (100 cents); a Diamond
       event's unit is already a whole Diamond. fn_mystery_bounty_seed floors
       the pool and checks every chest on the same grid. */
    const chestUnitCents = Math.max(100, unitCents);

    let poolCents = 0;
    try {
      poolCents = mysteryPoolCents(
        poolCentsFromNumeric(fresh.bounty_pool),
        fresh.mystery_bounty_pool_percent,
        fresh.mystery_bounty_regular_pool_percent,
        // What the REGULAR half has already paid out as flat pre-activation
        // knockouts. fn_mystery_bounty_seed subtracts this before checking
        // the inventory sum; not subtracting it here is what refused every
        // seed this platform has ever attempted. See mysteryPoolCents.
        poolCentsFromNumeric(fresh.bounty_pool_paid ?? 0),
        chestUnitCents
      );
    } catch (err) {
      // A bounty pool that is not a whole number of cents means something
      // upstream started writing fractions of a cent. Seeding an inventory
      // from it would put the event permanently out of balance.
      reportError(err, 'Tournament.mystery_bounty_pool_not_in_cents');
      return true;
    }

    // `payout_structure` is jsonb, and the client reads it back as an array in
    // most rows and as a JSON STRING in some — old rows written before the
    // column was jsonb. Reading only the array form would leave those events
    // with zero paid places, and the default activation mode (at the money)
    // would then never fire for them: the chests would sit unopened for the
    // whole tournament and every knockout would keep paying the flat bounty.
    // The finalized durable ladder outranks a nonempty start-time cache.
    // Refresh the boundary predicate too: it runs synchronously on hand end.
    const paidPlaces = countPaidPlaces(fresh.payout_structure);
    if (this.tournamentCache) this.tournamentCache.payout_structure = fresh.payout_structure;

    const entryClosed = Boolean(fresh.prize_pool_finalized) || this.prizePoolFinalized;
    const activationMode = (fresh.mystery_bounty_activation ||
      'at_the_money') as MysteryBountyActivationMode;
    /* THE FIELD IS THE ENTRIES, NOT THE SURVIVORS (2026-10-05). This passed
       `fresh.current_players`, which the engine drains to the players still
       in. "Open at the last N% of the field" then compared the survivors with
       N% of the survivors, which is never true for N < 100, so a
       percent_field event never opened a chest. The count is read from the
       entry rows once entry has closed (it cannot move after that); an
       unreadable count waits for the next sweep rather than guessing. */
    /* AND IT IS READ FOR EVERY MODE (2026-10-05). Dan: "MYSTERY BOUNTY OF 10
       OR FEWER DON'T GET CHESTS". Whether the event has chests at all is a
       question of its entries, whichever threshold the club chose, so the
       predicate is given the real count in every mode; `0` before the close
       is never consulted (entry_still_open answers first). */
    let totalEntries = 0;
    if (entryClosed) {
      if (this.mysteryTotalEntries == null) {
        this.mysteryTotalEntries = await this.readMysteryTotalEntries();
      }
      if (this.mysteryTotalEntries == null) return true;
      totalEntries = this.mysteryTotalEntries;
    }

    const decision = shouldActivateMysteryBounty({
      isMysteryBounty: true,
      stage: 'pending',
      entryClosed,
      allTablesBetweenHands: this.allTablesBetweenHands(),
      playersRemaining,
      totalEntries,
      paidPlaces,
      mode: activationMode,
      modeValue: fresh.mystery_bounty_activation_value,
      mysteryPoolCents: poolCents,
      // Chests only (Dan 2026-10-22): see isChestsOnlyMysteryRow.
      chestsOnly:
        fresh.mystery_bounty_regular_pool_percent != null &&
        String(fresh.mystery_bounty_regular_pool_percent) !== '' &&
        Number(fresh.mystery_bounty_regular_pool_percent) === 0,
    });
    // A fresh authoritative count can discover the boundary before a hand
    // callback did. Arm the same hold here, synchronously, before any funding
    // or seed await. Otherwise "wait for hands" never asks them to stop.
    if (decision.activate || decision.reason === 'hand_in_progress') {
      this.holdMysteryActivationBoundary();
    }
    if (!decision.activate && decision.reason === 'threshold_not_reached') {
      await this.maybeSealMysteryLadder(
        fresh,
        poolCents,
        chestUnitCents,
        playersRemaining,
        activationMode,
        totalEntries,
        paidPlaces
      );
    }
    if (!decision.activate) return decision.reason === 'hand_in_progress';

    /* A BUST BELONGS TO THE PHASE ITS HAND WAS PLAYED IN (2026-09-11,
       20260911094503). A head earned before this moment but not yet
       recorded is owed from the regular half, and fn_mystery_bounty_seed
       keeps it out of the chests: seeded without it, the inventory would be
       larger than the pool the seed accepts and it would refuse with
       inventory_mismatch until the claim backlog cleared. Read the same
       figure the seed reads, and build the inventory the seed will accept.
       Unknown is not zero - an unreadable figure waits for the next pass. */
    const { data: unrecordedRaw, error: unrecordedErr } = await supabase.rpc(
      'fn_mystery_bounty_unrecorded_head_cents',
      { p_tournament_id: this.tournamentId }
    );
    const unrecordedCents =
      unrecordedRaw === null || unrecordedRaw === undefined ? Number.NaN : Number(unrecordedRaw);
    if (unrecordedErr || !Number.isSafeInteger(unrecordedCents) || unrecordedCents < 0) {
      reportError(
        unrecordedErr ??
          new Error(`unrecorded head figure is not whole cents: ${String(unrecordedRaw)}`),
        'Tournament.mystery_bounty_unrecorded_heads_unreadable'
      );
      return true;
    }
    /* A BUST ALREADY PLAYED IS NOT A CHEST STILL OWED (2026-10-05). The
       heads above are paid flat from the regular half, so the players they
       belong to will never be knocked out for a chest. Counting them among
       the players remaining built one chest per such bust that no knockout
       could ever draw, and the terminal settle handed every one of them to
       the champion (b5102d84). The chests are drawn for the players who can
       still be knocked out, and the seed is told the same figure, because it
       derives its chest count from it (players - 1). */
    const unrecordedKnockouts = await this.readUnrecordedKnockoutCount();
    if (unrecordedKnockouts == null) return true;
    const chestPlayers = playersRemaining - unrecordedKnockouts;
    // Nobody left who can be knocked out for a chest: nothing to open.
    if (chestPlayers <= 1) return;
    const drawCount = chestPlayers - 1;

    if (unrecordedCents > 0) {
      try {
        poolCents = mysteryPoolCents(
          poolCentsFromNumeric(fresh.bounty_pool),
          fresh.mystery_bounty_pool_percent,
          fresh.mystery_bounty_regular_pool_percent,
          poolCentsFromNumeric(fresh.bounty_pool_paid ?? 0) + unrecordedCents,
          chestUnitCents
        );
      } catch (err) {
        reportError(err, 'Tournament.mystery_bounty_pool_not_in_cents');
        return true;
      }
    }

    this.mysteryBountySeeding = true;
    try {
      const profile = resolveMysteryBountyProfile(fresh.mystery_bounty_profile);
      /* The stored top-bounty percentage DECIDES the jackpot, it does not just
         describe it. The lobby advertises this number before a chest is
         opened, so the generator has to be built from the same figure or the
         advertisement is a guess. Defaults to 20 - spec section 10 - which is
         what CLASSIC already carries, so a default event is unchanged. */
      const topPercent =
        fresh.mystery_bounty_top_percent == null
          ? DEFAULT_TOP_BOUNTY_PERCENT
          : Number(fresh.mystery_bounty_top_percent);
      const chests = shuffleChests(
        buildInventoryAtUnit(poolCents, drawCount, profile, topPercent, chestUnitCents)
      ).map((c) => ({ tier: c.tier, amount_cents: c.amountCents, seq: c.seq }));

      const { data: seeded, error: seedErr } = await supabase.rpc('fn_mystery_bounty_seed', {
        p_tournament_id: this.tournamentId,
        /* PLAYERS REMAINING, not the chest count. The RPC derives the chest
           count from it (players - 1) and also records it as
           mystery_bounty_activated_players, which is the figure the audit
           trail prints as "Mystery Stage Activated: 150 Players Remaining".
           Sending drawCount here would log 149 for a 150-player field.
           Net of the busts already played (above), which have left. */
        p_players_remaining: chestPlayers,
        p_chests: chests,
      });

      if (seedErr) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] CRITICAL: mystery bounty seed FAILED (${seedErr.message}) - chests never opened, knockouts keep paying the flat bounty`
          ),
          'Tournament.mystery_bounty_seed_failed'
        );
        return true;
      }
      const res = (seeded ?? {}) as { ok?: boolean; reason?: string; pool_cents?: number };
      if (!res.ok) {
        // `entry_still_open` is the ordinary "not yet" and is not worth an
        // error report; anything else means the engine and the database
        // disagree about the event, which is.
        if (res.reason !== 'entry_still_open') {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] mystery bounty seed refused: ${res.reason}`
            ),
            'Tournament.mystery_bounty_seed_refused'
          );
        }
        return true;
      }

      this.mysteryBountyStage = 'active';
      await this.broadcast('mystery_bounty_activated', {
        poolCents: Number(res.pool_cents) || poolCents,
        chests: drawCount,
        profile,
      });
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] MYSTERY BOUNTY OPEN - ${drawCount} chests, ${poolCents}c, profile ${profile}`
      );
    } catch (err) {
      reportError(err, 'Tournament.mystery_bounty_activation_threw');
      return true;
    } finally {
      this.mysteryBountySeeding = false;
    }
  }

  /**
   * Seal the mystery ladder for the lobby as soon as entry has closed.
   *
   * Dan, 2026-11-13, verbatim: "ONCE THE PRIZE POOL IS 'FINALIZED' (AFTER THE
   * ADD ON PERIOD) ALL MYSTERY BOUNTY PRIZES SHOULD BE SHOWN... DO NOT WAIT
   * UNTIL PLAYERS ARE ITM TO REVEAL MYSTERY BOUNTY PRIZES."
   *
   * The pool cannot move once entry is closed, so the ladder is cut from the
   * actual total, for the players who will be left when the phase opens, by
   * the same builder the activation uses. `fn_mystery_bounty_seal` stores it
   * and `fn_mystery_bounty_inventory` lists it; nothing is paid from it. When
   * the phase opens, `fn_mystery_bounty_seed` puts these exact chests into
   * play if the count and the pool still match.
   */
  protected async maybeSealMysteryLadder(
    fresh: any,
    poolCents: number,
    chestUnitCents: number,
    playersRemaining: number,
    activationMode: MysteryBountyActivationMode,
    totalEntries: number,
    paidPlaces: number
  ): Promise<void> {
    if (this.mysteryLadderSealed) return;
    // The field the phase opens at; never more players than are left now.
    const playersAtOpen = Math.min(
      playersRemaining,
      mysteryBountyThresholdPlayers(
        activationMode,
        fresh.mystery_bounty_activation_value,
        totalEntries,
        paidPlaces
      )
    );
    if (Date.now() < this.mysteryLadderSealRetryAt) return;
    if (!Number.isSafeInteger(playersAtOpen) || playersAtOpen < 2 || !(poolCents > 0)) return;
    // One attempt a minute at most: a refusal is stable until something changes.
    this.mysteryLadderSealRetryAt = Date.now() + 60_000;
    try {
      const profile = resolveMysteryBountyProfile(fresh.mystery_bounty_profile);
      const topPercent =
        fresh.mystery_bounty_top_percent == null
          ? DEFAULT_TOP_BOUNTY_PERCENT
          : Number(fresh.mystery_bounty_top_percent);
      const chests = shuffleChests(
        buildInventoryAtUnit(poolCents, playersAtOpen - 1, profile, topPercent, chestUnitCents)
      ).map((c) => ({ tier: c.tier, amount_cents: c.amountCents, seq: c.seq }));
      const { data, error } = await supabase.rpc('fn_mystery_bounty_seal', {
        p_tournament_id: this.tournamentId,
        p_players_at_open: playersAtOpen,
        p_chests: chests,
      });
      if (error) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] mystery ladder seal failed (${error.message})`
          ),
          'Tournament.mystery_ladder_seal_failed'
        );
        return;
      }
      const res = (data ?? {}) as {
        ok?: boolean;
        reason?: string;
        already_sealed?: boolean;
        pool_cents?: number;
        chests?: number;
      };
      if (!res.ok) {
        if (res.reason === 'already_activated') this.mysteryLadderSealed = true;
        else if (res.reason !== 'entry_still_open') {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] mystery ladder seal refused: ${res.reason}`
            ),
            'Tournament.mystery_ladder_seal_refused'
          );
        }
        return;
      }
      this.mysteryLadderSealed = true;
      if (!res.already_sealed) {
        await this.broadcast('mystery_bounty_sealed', {
          poolCents: Number(res.pool_cents) || poolCents,
          chests: Number(res.chests) || playersAtOpen - 1,
        });
      }
    } catch (err) {
      reportError(err, 'Tournament.mystery_ladder_seal_threw');
    }
  }

  /**
   * How many entries this event took: one per entry row plus every rebuy and
   * re-entry, which the purchase door counts on that row's `rebuys`. Read in
   * pages so a field larger than PostgREST's row cap is counted whole, and
   * checked against the exact row count so a short read is refused rather
   * than taken as a smaller field. `null` means it could not be read.
   */
  protected async readMysteryTotalEntries(): Promise<number | null> {
    const PAGE = 1000;
    const rows: Array<{ rebuys: unknown }> = [];
    let expected: number | null = null;
    for (let from = 0; ; from += PAGE) {
      const { data, error, count } = await supabase
        .from('tournament_players')
        .select('id, rebuys', { count: 'exact' })
        .eq('tournament_id', this.tournamentId)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error || !data || count == null) {
        reportError(
          error ?? new Error('tournament entry rows unreadable'),
          'Tournament.mystery_total_entries_unreadable'
        );
        return null;
      }
      expected = count;
      rows.push(...(data as Array<{ rebuys: unknown }>));
      if (data.length < PAGE || rows.length >= count) break;
    }
    if (expected == null || rows.length !== expected) {
      reportError(
        new Error(`tournament entry rows read ${rows.length} of ${String(expected)}`),
        'Tournament.mystery_total_entries_unreadable'
      );
      return null;
    }
    return totalEntriesFromRows(rows);
  }

  /**
   * How many players have busted in a hand already committed (knockout
   * candidate 'pending') but are still recorded as playing - the same players
   * whose heads fn_mystery_bounty_unrecorded_head_cents reserves from the
   * regular half. `null` means it could not be read.
   */
  protected async readUnrecordedKnockoutCount(): Promise<number | null> {
    const lifecycle = this.captureLifecycleToken();
    const current = () => this.lifecycleIsCurrent(lifecycle);
    if (!current()) return null;
    try {
      const pending = await fetchAllRows<{ id: string; eliminated_user_id: unknown }>(
        (cursor, want) => {
          let query = supabase
            .from('tournament_knockout_candidates')
            .select('id, eliminated_user_id')
            .eq('tournament_id', this.tournamentId)
            .eq('state', 'pending')
            .order('id', { ascending: true })
            .limit(want);
          if (cursor !== null) query = query.gt('id', cursor);
          return query;
        },
        {
          label: 'Tournament.mystery_unrecorded_knockouts',
          pageAttempts: 1,
          shouldContinue: current,
        }
      );
      if (!pending.complete || !current()) return null;
      const userIds = new Set<string>();
      for (const row of pending.rows) {
        if (typeof row.eliminated_user_id !== 'string' || row.eliminated_user_id.length === 0) {
          throw new Error('Pending knockout player identity unreadable');
        }
        userIds.add(row.eliminated_user_id);
      }
      const ids = [...userIds];
      let total = 0;
      // Bound the URL independently of the result pages. One player can have
      // multiple pending generations, but contributes to this count only once.
      for (let at = 0; at < ids.length; at += IN_LIST_CHUNK) {
        if (!current()) return null;
        const batch = ids.slice(at, at + IN_LIST_CHUNK);
        const { count, error } = await supabase
          .from('tournament_players')
          .select('*', { count: 'exact', head: true })
          .eq('tournament_id', this.tournamentId)
          .eq('status', 'playing')
          .in('user_id', batch);
        if (!current()) return null;
        if (
          error ||
          typeof count !== 'number' ||
          !Number.isSafeInteger(count) ||
          count < 0 ||
          count > batch.length
        ) {
          throw error ?? new Error('Unrecorded knockout count unreadable');
        }
        total += count;
      }
      return total;
    } catch (error) {
      reportError(error, 'Tournament.mystery_unrecorded_knockouts_unreadable');
      return null;
    }
  }

  /**
   * Is this a multi-table event (MTT / XMTT) as opposed to a single-table
   * Spin or Heads-Up?
   *
   * NOT the synchronized-break gate any more — see takesSynchronizedBreaks()
   * below, and read that before wiring this into anything new.
   *
   * CASE-INSENSITIVE since 2026-08-27. It was the only format check in the
   * codebase comparing raw column values (every other one normalises first —
   * payoutStructure.ts, and lines 1361, 1915 and 2212 of this file). Migration
   * 20260820_spin_no_fee_constraint.sql records a real incident where a
   * creation path wrote `variant: 'SPIN'` uppercase and slipped past exactly
   * this shape of test.
   *
   * The hand-rolled comparison it used to carry now lives in
   * breakEligibility.ts, so the format rule is stated exactly once and this
   * predicate, synchronizedBreaksEnabled() and the pauseForBreak gate cannot
   * drift apart.
   */
  isMttOrXmtt(): boolean {
    return this.tournamentCache != null && isPersistedUnlimitedMtt(this.tournamentCache);
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  WHICH FORMATS TAKE THE :55 BREAK
   * ═════════════════════════════════════════════════════════════════════════
   *
   * GameServer's gate. It exists so a caller asks ONE question rather than
   * `isMttOrXmtt() && synchronizedBreaksEnabled()`, which is one forgotten
   * `&&` away from breaking a hyper.
   *
   * CORRECTED 2026-08-27. This method was introduced to admit Spins and
   * Heads-Up to the platform break — deliberately format-agnostic, on the
   * reasoning that "synchronized" is destroyed by any exception. Production
   * then showed what that costs: 68 Spin rows carried `break_started_at`
   * stamped inside the :55 window across 2026-08-27/28, several of them
   * stopped before finishing level 1. A Spin level is three minutes and the
   * whole game is over inside ten, so a five-minute stop plus up to two
   * minutes of last-hand grace does not interrupt the game, it IS the game.
   * The two guards that hold a level from advancing during a break then hold
   * the clock for the duration as well.
   *
   * So the format carve-out is back, and it is narrow and stated once:
   * `isShortFormat` (Spin, SNG/Heads-Up) in breakEligibility.ts, with the
   * per-tournament `synchronized_breaks` opt-out still honored on top of it
   * for everything else. Every MTT and XMTT still stops at :55 together, which
   * is the synchrony that was actually being asked for. The
   * `tournaments_short_formats_never_break` trigger (migration
   * `20260827_spin_never_breaks_and_drawn_button_survives_restart`) forces the
   * column off on every write of a short format as well, so the code gate and
   * the data agree.
   */
  takesSynchronizedBreaks(): boolean {
    return this.synchronizedBreaksEnabled();
  }

  /**
   * Advance hand-for-hand from the final table's actual between-hands edge.
   * Every engine publishes that edge only after its wait resolver and escape
   * deadline exist, so the synchronous resume below cannot be lost.
   */
  private advanceHandForHandBarrier(): void {
    // The tournament break owns this shared pause until its own end edge.
    if (
      !this.handForHandActive ||
      !this.running ||
      this.isOnBreak() ||
      this.satelliteQualifierBoundaryPending ||
      this.mysteryActivationBoundaryPending
    )
      return;
    const expectedIds = [...this.handForHandTableIds];
    if (expectedIds.length === 0) return;
    const engines = expectedIds.map((tableId) => this.tableEngines.get(tableId));
    if (
      engines.some((engine) => !engine) ||
      engines.some((engine) => engine!.isHandForHandReleaseBlocked()) ||
      !engines.every((engine) => engine!.isWaitingForHandForHand())
    ) {
      return;
    }

    console.log(
      `[Tournament:${this.tournamentId.slice(0, 8)}] Hand-for-hand: all ${engines.length} tables done - resuming for next hand`
    );
    if (this.successorDrainRequested) return;
    for (const engine of engines) engine!.resumeDealing();

    if (this.handForHandRePauseTimer) {
      this.clearLifecycleTimeout(this.handForHandRePauseTimer);
    }
    this.handForHandRePauseTimer = this.setLifecycleTimeout(() => {
      this.handForHandRePauseTimer = null;
      // Bubble burst and manager stop are terminal for this exact re-pause.
      // A break starting during this delay retains its longer pause budget.
      if (!this.running || !this.handForHandActive || this.isOnBreak()) return;
      for (const engine of this.tableEngines.values()) engine.pauseAfterHand();
    }, 500);
  }

  /**
   * Retire only a table whose durable closure has been confirmed.  A missing
   * or temporarily failed dealer remains in the barrier through recovery; a
   * successfully broken/closed table must not hold every survivor forever.
   */
  protected retireManagedTableFromHandForHand(tableId: string): void {
    this.satelliteQualifierEngines.delete(tableId);
    if (!this.handForHandTableIds.delete(tableId)) return;
    this.advanceHandForHandBarrier();
  }

  /**
   * HAND-FOR-HAND IS AN OWED WAIT, AND THE DATABASE MUST SEE IT (incident
   * 1e532243, 2026-11-19). The bubble barrier holds every table until all have
   * finished the hand, which the hand-gap watch graded as an unintended delay
   * because the interval lived only in this process. The start and end are
   * recorded in ca_tournament_hand_for_hand (fn_ca_note_hand_for_hand) so the
   * grader leaves them out exactly as it leaves out a tournament break.
   * Fire-and-forget: never awaited, never on the deal path; a failed write is
   * reported and costs only a graded window, never a hand.
   */
  private handForHandRecorded = false;
  private recordHandForHand(active: boolean): void {
    if (this.handForHandRecorded === active) return;
    this.handForHandRecorded = active;
    const report = (why: unknown) => {
      // Never throws: a reporting failure must not reach the bubble barrier.
      try {
        const text =
          why instanceof Error
            ? why.message
            : why && typeof why === 'object' && 'message' in why
              ? String((why as { message: unknown }).message)
              : String(why);
        reportError(
          new Error(
            `[Tournament:${String(this.tournamentId).slice(0, 8)}] hand-for-hand ${active ? 'start' : 'end'} not recorded: ${text}`
          ),
          'Tournament.hand_for_hand_record_failed'
        );
      } catch {
        /* reporting is best-effort */
      }
    };
    try {
      Promise.resolve(
        supabase.rpc('fn_ca_note_hand_for_hand', {
          p_tournament_id: this.tournamentId,
          p_active: active,
        })
      ).then((res) => {
        const error = (res as { error?: unknown } | undefined)?.error;
        if (error) report(error);
      }, report);
    } catch (error) {
      report(error);
    }
  }

  /** Arm the edge-driven barrier and cover an engine already parked. */
  protected startHandForHandSync(): void {
    this.recordHandForHand(true);
    if (this.handForHandTableIds.size === 0) {
      for (const tableId of this.tableEngines.keys()) this.handForHandTableIds.add(tableId);
      // Recovery attempts outlive their timer while the replacement lookup or
      // start is in flight.  Their keys therefore form the stable roster for
      // tables retired before hand-for-hand activation.
      for (const tableId of this.tableEngineRecoveryAttempts.keys()) {
        this.handForHandTableIds.add(tableId);
      }
    }
    this.advanceHandForHandBarrier();
  }

  /** Stop hand-for-hand and cancel the one causal next-hand re-pause. */
  protected stopHandForHandSync(): void {
    this.recordHandForHand(false);
    this.handForHandTableIds.clear();
    // Bubble burst calls this and then resumes
    // engines permanently; a surviving re-pause timer would immediately freeze
    // them again for a hand-for-hand cycle that is over.
    if (this.handForHandRePauseTimer) {
      this.clearLifecycleTimeout(this.handForHandRePauseTimer);
      this.handForHandRePauseTimer = null;
    }
  }

  private launchTimestampMatches(actual: unknown, expected: string): boolean {
    const actualMs = Date.parse(String(actual ?? ''));
    const expectedMs = Date.parse(expected);
    return Number.isFinite(actualMs) && actualMs === expectedMs;
  }

  private playableSpinPresentation(
    row: Record<string, unknown> | null
  ): Record<string, unknown> | null {
    if (!row) return row;
    try {
      const blinds =
        typeof row.blind_structure === 'string'
          ? JSON.parse(row.blind_structure)
          : row.blind_structure;
      if (!Array.isArray(blinds)) return row;
      // Before the clock migration, the booked-draw trigger still projects
      // legacy seconds. Compare the same playable clock projection, keeping
      // every other blind key, payout and reveal field exact.
      return { ...row, blind_structure: playableSpinBlinds(blinds, Number(row.buy_in_amount)) };
    } catch {
      return row;
    }
  }

  private launchRowMatchesPatch(
    row: Record<string, unknown> | null | undefined,
    patch: Record<string, unknown>
  ): boolean {
    if (!row) return false;
    return Object.entries(patch).every(([key, expected]) => {
      if (!Object.prototype.hasOwnProperty.call(row, key)) return false;
      const actual = row[key];
      if (expected === null) return actual === null;
      if (typeof expected === 'number') {
        if (typeof actual !== 'number' && (typeof actual !== 'string' || actual.trim() === ''))
          return false;
        return Number.isFinite(Number(actual)) && Number(actual) === expected;
      }
      if (key.endsWith('_at') && typeof expected === 'string') {
        return this.launchTimestampMatches(actual, expected);
      }
      if (typeof expected === 'object') {
        // The live blind/payout columns are TEXT; locked tiers are JSONB.
        // Compare their values after decoding, preserving array order and
        // every nested key. Storage encoding or JSONB key order is not a
        // different draw, but malformed or different content still refuses it.
        let decoded = actual;
        if (typeof decoded === 'string') {
          try {
            decoded = JSON.parse(decoded);
          } catch {
            return false;
          }
        }
        return isDeepStrictEqual(decoded, expected);
      }
      return actual === expected;
    });
  }

  /**
   * Claim the one durable launch receipt before the first launch mutation.
   *
   * The request id is minted once by startLifecycle and reused for every
   * ambiguous transport retry. The database may return a different launch id
   * only when it is adopting an incomplete receipt left by a crashed process;
   * that returned id becomes the owner for the rest of this invocation.
   */
  private async beginTournamentLaunch(
    lifecycle: TournamentLifecycleToken,
    requestedLaunchId: string,
    requestedStartedAtIso: string | null,
    expectedFormat: TournamentFormatContract
  ): Promise<TournamentLaunchClaim | null> {
    if (!this.tournamentLeaseGeneration) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Launch has no verified lease generation`
        ),
        'Tournament.launch_lease_generation_missing'
      );
      return null;
    }
    let lastFailure = 'the launch claim did not return a response';

    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error } = await supabase.rpc('fn_begin_tournament_launch_atomic', {
        p_tournament_id: this.tournamentId,
        p_launch_id: requestedLaunchId,
        p_started_at: requestedStartedAtIso,
        p_lease_generation: this.tournamentLeaseGeneration,
        p_expected_format: expectedFormat,
      });
      this.assertLifecycleCurrent(lifecycle);

      if (error) {
        lastFailure = error.message || 'launch claim RPC failed';
        if (/platform[_ ]frozen/i.test(lastFailure)) {
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Launch refused while the platform is frozen`
          );
          return null;
        }
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          this.assertLifecycleCurrent(lifecycle);
          continue;
        }
        break;
      }

      const result = (data ?? {}) as TournamentLaunchBeginResult;
      if (result.reason === 'platform_frozen') {
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Launch refused while the platform is frozen`
        );
        return null;
      }

      const returnedLaunchId = String(result.launch_id ?? '');
      const returnedStartedAtIso = String(result.started_at ?? '');
      const returnedStartedAtMs = Date.parse(returnedStartedAtIso);
      const adoptsExistingReceipt =
        result.replay === true &&
        returnedLaunchId.toLowerCase() !== requestedLaunchId.toLowerCase();
      const exactReceipt =
        result.format_contract === expectedFormat &&
        result.ok === true &&
        result.claimed === true &&
        typeof result.lease_generation === 'string' &&
        result.lease_generation.toLowerCase() === this.tournamentLeaseGeneration.toLowerCase() &&
        typeof result.replay === 'boolean' &&
        typeof result.completed === 'boolean' &&
        isUuidShape(returnedLaunchId) &&
        Number.isFinite(returnedStartedAtMs) &&
        (requestedStartedAtIso === null ||
          this.launchTimestampMatches(result.started_at, requestedStartedAtIso) ||
          adoptsExistingReceipt);
      const launchPlayerIds = readLaunchCohort(result.launch_player_ids);
      if (exactReceipt && launchPlayerIds === undefined) {
        lastFailure = 'the launch receipt carried a malformed entry cohort';
        break;
      }
      if (exactReceipt && result.completed === false) {
        return {
          formatContract: expectedFormat,
          launchId: returnedLaunchId,
          startedAtIso: new Date(returnedStartedAtMs).toISOString(),
          completed: false,
          launchPlayerIds: launchPlayerIds ?? null,
        };
      }
      if (exactReceipt && result.completed === true && result.status === 'RUNNING') {
        return {
          formatContract: expectedFormat,
          launchId: returnedLaunchId,
          startedAtIso: new Date(returnedStartedAtMs).toISOString(),
          completed: true,
          launchPlayerIds: launchPlayerIds ?? null,
        };
      }

      lastFailure = result.reason || 'launch claim response did not prove an exact receipt state';
      break;
    }

    reportError(
      new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Launch receipt was not proven - standing down before launch mutations (${lastFailure})`
      ),
      'Tournament.launch_claim_unproven'
    );
    return null;
  }

  /**
   * Commit RUNNING only after every durable launch step and before any local
   * dealer is admitted. A lost response is safe to retry because completion is
   * an exact replay against the launch receipt.
   */
  private async completeTournamentLaunch(
    lifecycle: TournamentLifecycleToken,
    launchId: string,
    startedAtIso: string,
    expectedFormat: TournamentFormatContract
  ): Promise<boolean> {
    if (!this.tournamentLeaseGeneration) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Launch completion has no verified lease generation`
        ),
        'Tournament.launch_lease_generation_missing'
      );
      return false;
    }
    let lastFailure = 'the launch completion did not return a response';

    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error } = await supabase.rpc('fn_complete_tournament_launch_atomic', {
        p_tournament_id: this.tournamentId,
        p_launch_id: launchId,
        p_lease_generation: this.tournamentLeaseGeneration,
        p_expected_format: expectedFormat,
      });
      this.assertLifecycleCurrent(lifecycle);

      if (error) {
        lastFailure = error.message || 'launch completion RPC failed';
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          this.assertLifecycleCurrent(lifecycle);
          continue;
        }
        break;
      }

      const result = (data ?? {}) as TournamentLaunchCompleteResult;
      const exactCompletion =
        result.format_contract === expectedFormat &&
        result.ok === true &&
        result.completed === true &&
        result.status === 'RUNNING' &&
        typeof result.lease_generation === 'string' &&
        result.lease_generation.toLowerCase() === this.tournamentLeaseGeneration.toLowerCase() &&
        this.launchTimestampMatches(result.started_at, startedAtIso) &&
        Number.isFinite(Date.parse(String(result.completed_at ?? '')));
      if (exactCompletion) return true;

      lastFailure = result.reason || 'launch completion response did not prove RUNNING';
      break;
    }

    reportError(
      new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Launch completion was not proven - no dealer will be admitted (${lastFailure})`
      ),
      'Tournament.launch_completion_unproven'
    );
    return false;
  }

  /**
   * Seat every accepted entry of a RUNNING unlimited MTT that holds no chair.
   *
   * Two honest states produce one: an entry that committed after the launch
   * cohort was captured (completion hands it off with a late_registration
   * wake), and a late entry for which every table was momentarily full. This
   * method only NOMINATES rows; fn_seat_late_registrant locks the tournament,
   * re-proves the entry is unseated, chooses or opens the table and writes the
   * chair, stack and roster coordinates in one transaction. It is idempotent:
   * an entry another path already seated answers already_seated_or_missing.
   *
   * Returns true when no seatable entry remains, false when work remains and
   * a re-drive was requested (frozen platform, transport failure, refusal).
   */
  protected async seatAcceptedEntrantsAwaitingChairs(
    source: string,
    allowed: () => boolean = () => this.eliminationMutationAllowed(),
    subject: any = this.tournamentCache
  ): Promise<boolean> {
    if (!subject || !isPersistedUnlimitedMtt(subject)) return true;
    const attempted = new Set<string>();
    // An entry that answered already_seated_or_missing can still match the
    // read (registered, no table) - the door decides from its own locked
    // view. Re-reading it would hand back the same first page, every id
    // already attempted, and "nothing left" while later entrants still wait.
    // So each page leaves out the entries that answered that way.
    const answeredMissing: string[] = [];
    for (let page = 0; page < 10; page++) {
      if (!allowed()) return false;
      let awaiting = supabase
        .from('tournament_players')
        .select('user_id')
        .eq('tournament_id', this.tournamentId)
        .eq('status', 'registered')
        .is('table_id', null);
      if (answeredMissing.length > 0) {
        awaiting = awaiting.not('user_id', 'in', `(${answeredMissing.join(',')})`);
      }
      const { data, error } = await awaiting
        .order('registered_at', { ascending: true })
        .limit(TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE);
      if (!allowed()) return false;
      if (error) {
        reportError(error, 'Tournament.accepted_entry_seating_read_failed', {
          tournamentId: this.tournamentId,
          source,
        });
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.BALANCE_REDRIVE_MS);
        return false;
      }
      const userIds = (data ?? [])
        .map((row: { user_id?: string | null }) => String(row.user_id ?? ''))
        .filter((id) => id.length > 0 && !attempted.has(id));
      if (userIds.length === 0) return true;
      for (const userId of userIds) {
        attempted.add(userId);
        if (!allowed()) return false;
        const { data: seat, error: seatError } = await supabase.rpc('fn_seat_late_registrant', {
          p_tournament_id: this.tournamentId,
          p_user_id: userId,
        });
        if (!allowed()) return false;
        const result = (seat ?? {}) as { ok?: boolean; reason?: string };
        if (!seatError && result.ok === true) {
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Accepted entry ${userId.slice(0, 8)} seated (${source})`
          );
          continue;
        }
        if (!seatError && result.reason === 'already_seated_or_missing') {
          answeredMissing.push(userId);
          continue;
        }
        if (!seatError && result.reason === 'not_running') return true;
        if (!seatError && result.reason !== 'platform_frozen') {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] accepted entry ${userId.slice(0, 8)} was not seated (${source}): ${result.reason ?? 'invalid contract'}`
            ),
            'Tournament.accepted_entry_seating_refused'
          );
        } else if (seatError) {
          reportError(seatError, 'Tournament.accepted_entry_seating_failed', {
            tournamentId: this.tournamentId,
            userId,
            source,
          });
        }
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.BALANCE_REDRIVE_MS);
        return false;
      }
    }
    // A very large backlog: keep the wake and continue on the next pass.
    this.requestUrgentEliminationSweepAfter(0);
    return false;
  }

  /**
   * Read the launch back as one coherent, dealable field. Individual write
   * calls are intentionally idempotent, so a failed proof leaves the receipt
   * incomplete and the next start invocation repairs only what is missing.
   */
  private async proveTournamentLaunchSetup(
    lifecycle: TournamentLifecycleToken,
    tournament: any,
    requiredField: number,
    expectedPlayerIds: string[],
    fundingFieldSize: number,
    playedSpinRecovery: PlayedSpinLaunchRecoveryProof | null,
    startedAtIso: string,
    launchPlayerIds: string[] | null
  ): Promise<boolean> {
    const refuse = (detail: string): false => {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Launch setup was not durably proven - standing down before RUNNING (${detail})`
        ),
        'Tournament.launch_setup_unproven'
      );
      return false;
    };

    const { data: tournamentProof, error: tournamentProofErr } = await supabase
      .from('tournaments')
      .select('status, started_at, spin_multiplier, prize_pool')
      .eq('id', this.tournamentId)
      .maybeSingle();
    this.assertLifecycleCurrent(lifecycle);
    if (tournamentProofErr || !tournamentProof) {
      return refuse(tournamentProofErr?.message || 'the tournament row could not be read');
    }
    if (tournamentProof.status !== 'REGISTERING') {
      return refuse(`the tournament status is ${String(tournamentProof.status ?? 'missing')}`);
    }

    const spinLaunch = isPersistedSpin(tournament);
    const seatFirstLaunch = isPersistedSeatFirst(tournament);
    const startingChips = Number(tournament.starting_chips);
    if (!Number.isInteger(startingChips) || startingChips <= 0) {
      return refuse('the tournament has no valid integer starting stack contract');
    }
    if (
      tournamentProof.started_at != null &&
      !this.launchTimestampMatches(tournamentProof.started_at, startedAtIso)
    ) {
      return refuse('the tournament start timestamp disagrees with the launch receipt');
    }

    // A complete launch proof must see every entrant, including fields larger
    // than PostgREST's per-response cap. A partial read cannot certify launch.
    const pageOptions = (label: string) => ({
      label,
      shouldContinue: () => {
        this.assertLifecycleCurrent(lifecycle);
        return true;
      },
    });
    const { rows: rosterRows, complete: rosterComplete } = await fetchAllRows((cursor, limit) => {
      let query = supabase
        .from('tournament_players')
        .select('id, user_id, status, table_id, seat_number, chips')
        .eq('tournament_id', this.tournamentId)
        .in('status', ['registered', 'playing'])
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    }, pageOptions('Tournament.launch_roster'));
    this.assertLifecycleCurrent(lifecycle);
    if (!rosterComplete) return refuse('the active roster could not be read completely');

    const activeRoster = (rosterRows ?? []) as Array<{
      id?: string | null;
      user_id?: string | null;
      status?: string | null;
      table_id?: string | null;
      seat_number?: number | null;
      chips?: number | null;
    }>;
    if (new Set(activeRoster.map((row) => row.user_id)).size !== activeRoster.length) {
      return refuse('the active roster contains a duplicate player');
    }
    let roster = activeRoster;
    let hasLockedLaunchCohort = false;
    if (isPersistedUnlimitedMtt(tournament) && launchPlayerIds !== null) {
      // A timestamp cannot identify commit order: an entry transaction may
      // begin before launch and commit after waiting on its tournament lock.
      // Begin captured these entry identities under that same lock instead,
      // and returned them with the receipt this launch owns.
      hasLockedLaunchCohort = true;
      {
        const cohortIds = new Set<string>(launchPlayerIds);
        const pending = activeRoster.filter(
          (row) =>
            row.id &&
            !cohortIds.has(String(row.id).toLowerCase()) &&
            row.status === 'registered' &&
            row.user_id &&
            row.table_id == null &&
            row.seat_number == null &&
            Number.isFinite(Number(row.chips)) &&
            Number(row.chips) >= 0
        );
        const pendingIds = new Set(pending.map((row) => row.id));
        const pendingUsers = new Set(pending.map((row) => row.user_id));
        roster = activeRoster.filter((row) => !pendingIds.has(row.id));
        expectedPlayerIds = expectedPlayerIds.filter((id) => !pendingUsers.has(id));
        // Every playing entrant, including one admitted after the captured
        // cohort, must still own its full funded floor and exact live chair.
        fundingFieldSize = roster.length;
      }
    }
    if (roster.length < requiredField) {
      return refuse(`only ${roster.length} of ${requiredField} required players remain active`);
    }
    if (roster.some((row) => row.status !== 'playing')) {
      return refuse('at least one registration was not migrated to playing');
    }
    if (
      roster.some(
        (row) =>
          !row.user_id ||
          !row.table_id ||
          !Number.isInteger(Number(row.seat_number)) ||
          Number(row.seat_number) <= 0 ||
          !Number.isFinite(Number(row.chips)) ||
          Number(row.chips) < 0
      )
    ) {
      return refuse('the playing roster does not have a finite stack and an exact table seat');
    }
    if (
      seatFirstLaunch &&
      playedSpinRecovery === null &&
      roster.some((row) => Number(row.chips) !== startingChips)
    ) {
      return refuse('an ordinary seat-first roster does not hold its exact starting stacks');
    }
    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A BUST IS NOT AN UNCREDITED STACK (2026-09-09)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * This used to demand `chips > 0` from EVERY roster row, and that cannot
     * tell the hazard it was written for - "the stacks were never credited, do
     * not launch a field with no money on it" - from its exact opposite: the
     * stacks WERE credited and then somebody lost them at the table.
     *
     * The second case is real and it wedged events permanently. Measured on
     * production 2026-09-09: eight Spins stuck in REGISTERING, one of them for
     * ten hours, each retrying the launch every thirty seconds - 478 refusals
     * in half an hour, all this one message. Every one was a 3-max Spin whose
     * roster summed to EXACTLY 3 x starting_chips with one seat holding zero,
     * because the table had already dealt (one of them 73 hands) before the
     * launch was proven. Sum right, distribution uneven: chips were credited
     * and then played for. There is no state that function can reach on its
     * own, so the retry could never converge.
     *
     * CONSERVATION IS THE TEST THAT ACTUALLY SEPARATES THEM, but redistribution
     * is legal only after the exact persisted-hand Spin recovery proof. A fresh
     * Spin or Heads-Up launch still requires every starting stack exactly. A
     * normal MTT may carry explicitly funded bonuses above the floor.
     *
     * There is no deferred stack-credit mode. The atomic launch authority has
     * already placed every stack before this proof runs, so conservation is
     * always asserted here and a short field always stands down.
     */
    const rosterChips = roster.reduce((sum, row) => sum + Number(row.chips), 0);
    const expectedFloor = fundingFieldSize * startingChips;
    if (
      startingChips > 0 &&
      !launchStacksMeetFundingFloor(
        roster.map((row) => row.chips),
        startingChips,
        fundingFieldSize,
        seatFirstLaunch
      )
    ) {
      return refuse(
        seatFirstLaunch
          ? `the playing roster holds ${rosterChips} chips instead of the exact ${expectedFloor} its ${fundingFieldSize} seats were bought for`
          : `the playing roster holds ${rosterChips} chips, short of the ${expectedFloor} its ${fundingFieldSize} seats were bought for - the stacks were not credited`
      );
    }
    if (rosterChips <= 0) {
      return refuse('the playing roster holds no chips at all - the stacks were not credited');
    }
    if (!roster.some((row) => Number(row.chips) > 0)) {
      return refuse('no seat on the playing roster holds a positive stack');
    }
    if (new Set(roster.map((row) => row.user_id)).size !== roster.length) {
      return refuse('the active roster contains a duplicate player');
    }
    const provenPlayerIds = roster.map((row) => String(row.user_id)).sort();
    const expectedIds = [...expectedPlayerIds].sort();
    if (
      hasLockedLaunchCohort
        ? expectedIds.some((userId) => !provenPlayerIds.includes(userId))
        : provenPlayerIds.length !== expectedIds.length ||
          provenPlayerIds.some((userId, index) => userId !== expectedIds[index])
    ) {
      return refuse('the active roster changed after launch migration began');
    }

    const { rows: durableTableRows, complete: tablesComplete } = await fetchAllRows(
      (cursor, limit) => {
        let query = supabase
          .from('tables')
          .select('id, status, current_players, max_players')
          .eq('tournament_id', this.tournamentId)
          .in('status', ['running', 'waiting'])
          .order('id', { ascending: true })
          .limit(limit);
        if (cursor) query = query.gt('id', cursor);
        return query;
      },
      pageOptions('Tournament.launch_tables')
    );
    this.assertLifecycleCurrent(lifecycle);
    if (!tablesComplete)
      return refuse('the tournament table inventory could not be read completely');
    const durableTables = (durableTableRows ?? []) as Array<{
      id?: string | null;
      status?: string | null;
      current_players?: number | null;
      max_players?: number | null;
    }>;
    const durableTablesById = new Map(
      durableTables.map((table) => [String(table.id ?? ''), table] as const)
    );
    if (
      durableTables.length === 0 ||
      durableTables.length !== this.tableEngines.size ||
      [...this.tableEngines.keys()].some((tableId) => !durableTablesById.has(tableId))
    ) {
      return refuse('the durable open tables and inert engine inventory do not match exactly');
    }

    const { rows: seatRows, complete: seatsComplete } = await fetchAllRows((cursor, limit) => {
      let query = supabase
        .from('table_seats')
        .select(
          'id, user_id, table_id, seat_number, stack, tables!table_seats_table_id_fkey!inner(id, tournament_id, status, current_players)'
        )
        .is('left_at', null)
        .eq('tables.tournament_id', this.tournamentId)
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    }, pageOptions('Tournament.launch_seats'));
    this.assertLifecycleCurrent(lifecycle);
    if (!seatsComplete) return refuse('the live seats could not be read completely');

    const seats = (seatRows ?? []) as Array<{
      user_id?: string | null;
      table_id?: string | null;
      seat_number?: number | null;
      stack?: number | null;
      tables?:
        | {
            id?: string | null;
            status?: string | null;
            current_players?: number | null;
          }
        | Array<{
            id?: string | null;
            status?: string | null;
            current_players?: number | null;
          }>
        | null;
    }>;
    if (seats.length !== roster.length) {
      return refuse(
        `the roster has ${roster.length} players but the felt has ${seats.length} seats`
      );
    }
    const seatsByUser = new Map<string, typeof seats>();
    const seatsByTable = new Map<string, number>();
    const occupiedCoordinates = new Set<string>();
    for (const seat of seats) {
      const userId = String(seat.user_id ?? '');
      const tableId = String(seat.table_id ?? '');
      if (userId) seatsByUser.set(userId, [...(seatsByUser.get(userId) ?? []), seat]);
      if (tableId) seatsByTable.set(tableId, (seatsByTable.get(tableId) ?? 0) + 1);
      const durableTable = durableTablesById.get(tableId);
      const seatNumber = Number(seat.seat_number);
      if (
        !durableTable ||
        !Number.isInteger(seatNumber) ||
        seatNumber <= 0 ||
        seatNumber > Number(durableTable.max_players)
      ) {
        return refuse(`${userId.slice(0, 8)} occupies an invalid tournament table coordinate`);
      }
      const coordinate = `${tableId}:${seatNumber}`;
      if (occupiedCoordinates.has(coordinate)) {
        return refuse(`more than one player occupies ${coordinate}`);
      }
      occupiedCoordinates.add(coordinate);
    }

    for (const player of roster) {
      const userId = String(player.user_id);
      const ownedSeats = seatsByUser.get(userId) ?? [];
      if (ownedSeats.length !== 1) {
        return refuse(`${userId.slice(0, 8)} owns ${ownedSeats.length} live seats`);
      }
      const seat = ownedSeats[0];
      if (
        seat.table_id !== player.table_id ||
        Number(seat.seat_number) !== Number(player.seat_number)
      ) {
        return refuse(`${userId.slice(0, 8)} has contradictory roster and seat coordinates`);
      }
      if (Number(seat.stack) !== Number(player.chips)) {
        return refuse(`${userId.slice(0, 8)} has contradictory roster and felt stacks`);
      }
      // Same rule as the roster conservation above: a seat that has been played
      // down to zero is funded, it is just busted. Only a stack that is missing
      // or impossible is a funding failure at this point; the seat TOTAL is
      // checked once, below, against what the field was bought for.
      if (!Number.isFinite(Number(seat.stack)) || Number(seat.stack) < 0) {
        return refuse(`${userId.slice(0, 8)} has no funded stack`);
      }
      if (seatFirstLaunch && playedSpinRecovery === null && Number(seat.stack) !== startingChips) {
        return refuse(`${userId.slice(0, 8)} does not hold the exact seat-first starting stack`);
      }
    }

    // The felt has to hold what the field paid for. One seat at zero is a bust;
    // every seat short of the floor is a credit that never landed, and that is
    // the case this proof exists to stop from ever dealing a hand.
    const seatChips = seats.reduce((sum, seat) => sum + Number(seat.stack ?? 0), 0);
    if (
      startingChips > 0 &&
      !launchStacksMeetFundingFloor(
        seats.map((seat) => seat.stack),
        startingChips,
        fundingFieldSize,
        seatFirstLaunch
      )
    ) {
      return refuse(
        seatFirstLaunch
          ? `the felt holds ${seatChips} chips instead of the exact ${expectedFloor} its ${fundingFieldSize} seats were bought for`
          : `the felt holds ${seatChips} chips, short of the ${expectedFloor} its ${fundingFieldSize} seats were bought for`
      );
    }

    for (const durableTable of durableTables) {
      const tableId = String(durableTable.id ?? '');
      const liveCount = seatsByTable.get(tableId) ?? 0;
      if (!tableId || !['running', 'waiting'].includes(String(durableTable.status ?? ''))) {
        return refuse(`table ${tableId.slice(0, 8)} is not durably open`);
      }
      if (Number(durableTable.current_players) !== liveCount) {
        return refuse(
          `table ${tableId.slice(0, 8)} says ${String(durableTable.current_players)} players but owns ${liveCount} live seats`
        );
      }
      if (!this.tableEngines.has(tableId)) {
        return refuse(`table ${tableId.slice(0, 8)} has no inert engine ready for admission`);
      }
    }

    /* A DIAMOND SPIN'S SETTLEMENT IS ITS OWN DRAW (DIAMOND PHASE 9, 2026-09-29).
       The chip read below finds a Spin's one jackpot_draw in its owner's
       reserve ledger; a Diamond Spin has no owner pool and writes none, so it
       refused every Diamond Spin here, fresh or recovered after a bust. Its
       settlement is its draw receipt, proved against the row, its ledger legs
       and the source's register rows by the same proof the launch completion
       reads (see diamondSpinLaunchProof.ts). The unit is the one read beside
       the row at start, as the paid gate reads it; a unit that could not be
       read asks the chip record, as it always did, and a Diamond Spin then
       stands down until the next pass reads it again. */
    if (
      spinLaunch &&
      Number(tournament.buy_in_amount) > 0 &&
      this.tournamentUnit() === DIAMOND_UNIT_CENTS
    ) {
      const { data: drawProof, error: drawProofErr } = await supabase.rpc(
        'fn_poker_diamond_spin_draw_proof',
        { p_tournament_id: this.tournamentId, p_launch_id: null }
      );
      this.assertLifecycleCurrent(lifecycle);
      if (drawProofErr) {
        return refuse(`the Diamond Spin draw could not be read: ${drawProofErr.message}`);
      }
      if (
        !diamondSpinSettlementProven({
          proof: drawProof,
          buyIn: Number(tournament.buy_in_amount),
          cachedMultiplier: tournament.spin_multiplier,
          cachedPrizePool: tournament.prize_pool,
          rowMultiplier: tournamentProof.spin_multiplier,
          rowPrizePool: tournamentProof.prize_pool,
        })
      ) {
        return refuse('the Spin row and its Diamond draw do not prove the same exact launch');
      }
      return true;
    }

    if (spinLaunch && Number(tournament.buy_in_amount) > 0) {
      const { data: bookedRows, error: bookedErr } = await supabase
        .from('spin_reserve_ledger')
        .select('multiplier, buy_in, seats, house_rake')
        .eq('tournament_id', this.tournamentId)
        .eq('kind', 'jackpot_draw');
      this.assertLifecycleCurrent(lifecycle);
      if (bookedErr) return refuse(`the Spin settlement could not be read: ${bookedErr.message}`);
      const bookedMultiplier = Number(bookedRows?.[0]?.multiplier);
      const rowMultiplier = Number(tournamentProof.spin_multiplier);
      const buyIn = Number(tournament.buy_in_amount);
      const expectedPrizePool = Math.round(buyIn * bookedMultiplier * 100) / 100;
      const expectedRake = Math.round(buyIn * SPEC_SPIN_SEATS * spinRakeRate(buyIn) * 100) / 100;
      if (
        bookedRows?.length !== 1 ||
        !Number.isFinite(bookedMultiplier) ||
        bookedMultiplier <= 0 ||
        bookedMultiplier !== Number(tournament.spin_multiplier) ||
        rowMultiplier !== bookedMultiplier ||
        Number(bookedRows[0].buy_in) !== buyIn ||
        Number(bookedRows[0].seats) !== SPEC_SPIN_SEATS ||
        Number(bookedRows[0].house_rake) !== expectedRake ||
        Number(tournamentProof.prize_pool) !== expectedPrizePool ||
        Number(tournament.prize_pool) !== expectedPrizePool
      ) {
        return refuse('the Spin row and reserve settlement do not prove the same exact launch');
      }
    }

    return true;
  }

  async start(): Promise<void> {
    if (this.f06RecoveryOwnership) throw new Error('f06_recovery_business_admission_held');
    if (this.teardownPromise) await this.teardownPromise;
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      return;
    }
    if (this.lifecycleOperation) return this.lifecycleOperation;
    this.stopFenceApplied = false;
    this.shutdownDrainFenceApplied = false;
    const lifecycle = this.lifecycleEpoch.begin();
    this.running = true;
    this.armTournamentLeaseExpiryTimer();
    const operation = this.startLifecycle(lifecycle);
    this.lifecycleOperation = operation;
    try {
      await operation;
    } finally {
      if (this.lifecycleOperation === operation) this.lifecycleOperation = null;
    }
  }

  /** Resume a dealt MTT whose original launch did not finish recording. */
  private async resumePlayedMttLaunch(
    lifecycle: TournamentLifecycleToken,
    tournament: any
  ): Promise<boolean> {
    if (
      tournament.status !== 'REGISTERING' ||
      tournament.prize_pool_finalized !== true ||
      !isPersistedUnlimitedMtt(tournament)
    )
      return false;

    // NULL asks the existing proof to report the precise first-hand anchor.
    // It remains a refusal until the same authority accepts that exact value.
    const { data: anchor, error: anchorError } = await supabase.rpc(
      'fn_prove_played_launch_recovery',
      { p_tournament_id: this.tournamentId, p_started_at: null }
    );
    this.assertLifecycleCurrent(lifecycle);
    if (anchorError) throw new Error(`Played MTT proof unreadable: ${anchorError.message}`);
    if (anchor?.ok === false && anchor.reason === 'no_hand_was_dealt') return false;
    const firstHandAt = anchor?.first_hand_at;
    if (
      anchor?.ok !== false ||
      anchor.reason !== 'the_receipt_is_not_the_deal_that_happened' ||
      typeof firstHandAt !== 'string' ||
      !Number.isFinite(Date.parse(firstHandAt))
    ) {
      throw new Error('Played MTT first-hand anchor was not proven');
    }
    const { data: proof, error: proofError } = await supabase.rpc(
      'fn_prove_played_launch_recovery',
      { p_tournament_id: this.tournamentId, p_started_at: firstHandAt }
    );
    this.assertLifecycleCurrent(lifecycle);
    if (proofError) throw new Error(`Played MTT proof unreadable: ${proofError.message}`);
    readPlayedMttLaunchProof(proof, firstHandAt);

    // Preserve PostgreSQL microseconds: converting this anchor through a JS
    // Date would make the receipt differ from the hand the SQL proof checks.
    const claim = await this.beginTournamentLaunch(
      lifecycle,
      nodeCrypto.randomUUID(),
      firstHandAt,
      readPersistedTournamentFormatContract(tournament)
    );
    this.assertLifecycleCurrent(lifecycle);
    if (!claim) throw new Error('Played MTT launch claim was not confirmed');
    if (
      !claim.completed &&
      !(await this.completeTournamentLaunch(
        lifecycle,
        claim.launchId,
        claim.startedAtIso,
        claim.formatContract
      ))
    ) {
      throw new Error('Played MTT launch completion was not confirmed');
    }
    this.assertLifecycleCurrent(lifecycle);
    // Join this lifecycle directly. Public resume() would join start()'s own
    // pending operation, and fresh setup would reset a field that already played.
    await this.resumeLifecycle(lifecycle);
    return true;
  }

  private async startLifecycle(lifecycle: TournamentLifecycleToken): Promise<void> {
    console.log(`[Tournament:${this.tournamentId.slice(0, 8)}] Starting...`);

    try {
      const { data: tournament } = await supabase
        .from('tournaments')
        .select('*')
        .eq('id', this.tournamentId)
        .maybeSingle(); // FIX 168: Bible safety rule — use maybeSingle over single
      this.assertLifecycleCurrent(lifecycle);

      if (!tournament) throw new Error('Tournament not found');
      if (await this.continueOriginalTerminalRequest()) return;
      this.assertLifecycleCurrent(lifecycle);
      // BAGGED (multi-day) has no manager, no lease and no tables between
      // stages. Only resumeStage() may take it back to RUNNING, through the
      // stage-resume receipt; a launch must never touch it.
      if (['COMPLETING', 'COMPLETED', 'CANCELLED', 'BAGGED'].includes(tournament.status)) {
        this.running = false;
        return;
      }
      const format = readPersistedTournamentFormatContract(tournament);

      if (typeof tournament.blind_structure === 'string') {
        try {
          tournament.blind_structure = JSON.parse(tournament.blind_structure);
        } catch {
          tournament.blind_structure = [];
        }
      }
      if (!Array.isArray(tournament.blind_structure)) {
        tournament.blind_structure = [];
      }

      this.tournamentCache = tournament;
      noteTerminalFinishClub(this.tournamentId, tournament.club_id);
      await this.readTournamentClub(tournament.club_id, lifecycle);
      this.assertLifecycleCurrent(lifecycle);

      // Establish the stage boundary before launch recovery, seating or dealers.
      // An unreadable plan cannot authorize play past a possibly sealed day end.
      await this.loadMultiDayPlan(tournament, lifecycle);
      if (this.multiDayPlan?.kind === 'unknown') {
        this.running = false;
        return;
      }

      this.prizePoolFinalized = tournament.prize_pool_finalized || false;
      this.tournamentEntryWindowClosed = this.prizePoolFinalized;
      this.tournamentEntryCloseAnnounced = false;
      this.tournamentEntryRepricePending = false;
      if (await this.resumePlayedMttLaunch(lifecycle, tournament)) return;
      this.assertLifecycleCurrent(lifecycle);
      // Adopt whatever the row says the mystery phase is. A redeploy
      // mid-tournament must not re-seed an inventory that already exists.
      this.mysteryBountyStage =
        (tournament.mystery_bounty_stage as typeof this.mysteryBountyStage) || 'pending';

      /**
       * Preserve the recorded MTT minimum, with a floor of two for existing
       * mtt-v1 contracts and three for new mtt-v2 contracts. Fixed formats
       * retain their actual seat requirement.
       *
       * FIX 2026-08-23 [P0]: the floor was the literal 3, which a HEADS-UP
       * game (max_players = 2) can never reach. It is not short of players --
       * it is FULL. Every heads-up game on the platform therefore stood down
       * on every discovery pass and never dealt a hand: 17 of them sat
       * REGISTERING for FIFTY HOURS with two paid entrants each and zero
       * tables ever created, while the top-up loop was asked, every five
       * seconds, to find a third player for a two-seat game.
       *
       * The rule Dan set is about a Spin ("spins can NEVER START until 3
       * players are registered AND HAVE PAID") and a Spin has three seats, so
       * capping the floor at max_players leaves that rule bit-for-bit intact
       * and changes behaviour ONLY for the fixed formats the literal broke --
       * the ones with fewer than three seats. MTT minima come from their
       * immutable funded parent contract, not the entry capacity.
       *
       * FIX 2026-08-20 [P0]: this counted `status = 'registered'` ONLY, which
       * made any tournament that got PART WAY through starting permanently
       * unstartable. start() migrates every registration registered -> playing
       * further down, then creates tables and seats players, and only then
       * flips the tournament to RUNNING. If anything throws between the
       * migration and that flip, the tournament stays REGISTERING with a field
       * full of 'playing' rows — and from then on this count reads 0, so every
       * retry stood down before reaching the migration. Nothing ever recovered
       * it, because the stand-down IS the thing preventing recovery.
       *
       * Seen in production: "Union Grand Championship" sat REGISTERING for over
       * nine hours with 182 players and their buy-ins committed, and "Night Owl
       * Special" for nearly six with 77, both looping through this branch every
       * few seconds. Once the rows were flipped back to 'registered' by hand
       * both started immediately and built 42 and 18 tables respectively — so
       * the seating path was never the problem, this count was.
       *
       * A player marked 'playing' is by definition IN the field, so both
       * statuses count. The migration below is already idempotent (it only
       * touches 'registered' rows), and createTablesAndSeatPlayers skips
       * players who are already seated.
       */
      /**
       * ═════════════════════════════════════════════════════════════════
       *  ONE READ, NOT TWO (2026-08-31 audit)
       * ═════════════════════════════════════════════════════════════════
       *
       * This head-count and the paid-entry roster below issued the SAME
       * query — `tournament_players` for this tournament with status in
       * ('registered','playing') — one asking for the count and one for the
       * rows, back to back, both on the critical path between the third
       * payment and the wheel.
       *
       * `spin_reveal_lag_ms` now measures that path (p50 4.2s, and 93% of
       * spins miss Dan's one-second rule outright), and five sequential
       * round trips sit inside it. This is the one that was free to remove:
       * a Spin holds three players, so the rows ARE the count.
       *
       * Only for a Spin with a buy-in — i.e. only where the paid gate below
       * is going to read them anyway. An MTT keeps the head count, because
       * reading 390 player rows to learn there are 390 would be the same
       * trade made backwards.
       */
      const spinPaidGateWillRun =
        isPersistedSpin(tournament) && Number(tournament.buy_in_amount || 0) > 0;

      let regCount: number | null = null;
      let spinRoster: Array<{ user_id?: string | null; table_id?: string | null }> | null = null;
      let playedSpinRecovery: PlayedSpinLaunchRecoveryProof | null = null;

      if (spinPaidGateWillRun) {
        /* THE GATE MUST NOT DISABLE ITSELF ON A FAILED READ (2026-08-28).
           Unreadable evidence is not evidence of an empty field: stand down
           and let the next pass retry, exactly as the paid gate below does
           with its own read. Hoisting the read must not weaken that. */
        const { data: roster, error: rosterErr } = await supabase
          .from('tournament_players')
          /* `table_id` costs nothing here — this read already happens — and
             it is what lets the wheel fire the INSTANT the draw resolves
             rather than after the settle, the row write, the per-player
             updates and the table build (round 18). */
          .select('user_id, table_id')
          .eq('tournament_id', this.tournamentId)
          .in('status', ['registered', 'playing']);
        this.assertLifecycleCurrent(lifecycle);
        if (rosterErr) {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Paid-entry roster unreadable (${rosterErr.message}) - standing down, will retry`
            ),
            'Tournament.spin_paid_roster_unreadable'
          );
          this.running = false;
          return;
        }
        spinRoster = roster ?? [];
        regCount = spinRoster.length;
      } else {
        const { count } = await supabase
          .from('tournament_players')
          .select('*', { count: 'exact', head: true })
          .eq('tournament_id', this.tournamentId)
          .in('status', ['registered', 'playing']);
        this.assertLifecycleCurrent(lifecycle);
        regCount = count ?? 0;
      }

      /**
       * Never more than the table holds, never fewer than two -- a game of
       * one is not a game. `max_players` is read defensively because a null
       * or 0 here must not silently lower the Spin floor.
       */
      const seatsAvailable = Number(tournament.max_players) || 0;
      let requiredField = isPersistedUnlimitedMtt(tournament)
        ? Math.max(format === 'mtt-v2' ? 3 : 2, Number(tournament.min_players) || 3)
        : seatsAvailable > 0
          ? Math.max(2, Math.min(3, seatsAvailable))
          : 3;

      /**
       * A PLAYED SPIN IS NOT A NEW TWO-PLAYER SPIN (2026-09-09).
       *
       * A crash-era Spin can still be REGISTERING after it dealt: its immutable
       * three-player draw exists, one player has busted and vacated, and the two
       * survivors still own the full three-stack chip total. Counting only the
       * active roster made that exact state stop above forever. Counting every
       * eliminated row would be worse because it would let a genuinely short
       * new field start.
       *
       * PostgreSQL therefore proves the one narrow historical boundary before
       * this process may lower the LIVE launch field to two. The proof requires
       * exactly three original paid identities, one eliminated zero-stack
       * identity, two matching live seats, a persisted hand, the committed draw
       * and both exact reserve journals. The RUNNING transaction invokes the
       * same proof again under the tournament lock, so this read is only an
       * admission hint and cannot create a proof-to-complete race. Heads-Up SNG
       * rows cannot enter: this call is inside the paid-Spin branch and the SQL
       * additionally refuses every SNG marker and every capacity other than 3.
       */
      if (spinPaidGateWillRun && requiredField === SPEC_SPIN_SEATS && regCount === 2) {
        const activePlayerIds = (spinRoster ?? [])
          .map((row) => String(row.user_id ?? ''))
          .filter(Boolean);
        const { data: rawRecovery, error: recoveryErr } = await supabase.rpc(
          'fn_prove_played_spin_launch_recovery',
          { p_tournament_id: this.tournamentId }
        );
        this.assertLifecycleCurrent(lifecycle);
        if (recoveryErr) {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Played Spin recovery proof was unreadable (${recoveryErr.message}) - standing down, will retry`
            ),
            'Tournament.played_spin_recovery_unreadable'
          );
          this.running = false;
          return;
        }
        if ((rawRecovery as { ok?: unknown } | null)?.ok === true) {
          try {
            playedSpinRecovery = parsePlayedSpinLaunchRecoveryProof(
              rawRecovery,
              this.tournamentId,
              activePlayerIds
            );
            requiredField = playedSpinRecovery.activePlayerIds.length;
          } catch (error) {
            reportError(error, 'Tournament.played_spin_recovery_malformed', {
              tournamentId: this.tournamentId,
            });
            this.running = false;
            return;
          }
        }
      }

      if ((regCount || 0) < requiredField) {
        /**
         * Dan 2026-08-19: TOURNAMENTS RUN. THEY DO NOT CANCEL.
         *
         * This used to CANCEL the tournament outright when fewer than three
         * players were registered at start time. It now stands down instead:
         * the tournament stays REGISTERING, the discovery loop tops the field
         * up with horses on its next pass, and start() is called again with a
         * full field. Nobody's buy-in is refunded out from under them and no
         * scheduled game disappears from the lobby.
         */
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Only ${regCount} of ${requiredField} player(s) - standing down so the field can be filled (NOT cancelling)`
        );
        this.running = false;
        return;
      }

      // ═══════════════════════════════════════════════════════════════
      // Dan 2026-08-20: "spins can NEVER START until 3 players are
      // registered AND HAVE PAID."
      //
      // Headcount alone is forgeable: the legacy 3-arg
      // register_for_tournament RPC created tournament_players rows WITHOUT
      // debiting anyone — proven the hard way when an agent-seated entry
      // played two full spins for free (kingfish, 2026-08-20; charged
      // retroactively, RPC since dropped). Every legitimate path
      // (fn_register_for_tournament for humans and
      // fn_register_horse_for_tournament for horses) commits an immutable
      // refund entitlement in the same transaction as its charge and roster.
      // That entitlement, not a denormalized wallet scan, is the evidence this
      // gate demands. A mismatch is quarantined for operator review. The
      // launch path never deletes a roster, vacates a seat or reconciles a
      // counter in separate requests.
      if (isPersistedSpin(tournament)) {
        const buyIn = Number(tournament.buy_in_amount || 0);
        if (buyIn > 0) {
          /* THE GATE MUST NOT DISABLE ITSELF ON A FAILED READ (2026-08-28).
             This discarded its `error`. On failure `regs` is null, so
             `regIds` is [], the entitlement query below falls to its sentinel
             UUID, its rows are empty, and `unpaid` is [] — the gate PASSES,
             having verified exactly zero payments. That is the precise hole
             this block exists to close (the free-spin incident recorded
             above), reopened by any transient failure. The very next read
             already treats unreadable evidence as a stand-down; these two
             adjacent reads had opposite failure policies. */
          /* ALREADY READ, ABOVE. The head-count gate issued this exact query
             and kept the rows (see "ONE READ, NOT TWO"). Its failure policy
             is identical — an unreadable roster stands the start down — so
             nothing this gate depends on has been weakened; the second round
             trip is simply gone from the path between the third payment and
             the wheel. `spinRoster` is non-null here by construction:
             spinPaidGateWillRun is the same condition as this block. */
          const regs = spinRoster ?? [];
          const regIds =
            playedSpinRecovery?.originalPlayerIds ??
            (regs ?? []).map((r: any) => r.user_id).filter(Boolean);
          /* The tables these paid seats are already sitting at. Distinct, and
             usually exactly one for a Spin. Used only by the early reveal. */
          this.seatFirstTableIds = Array.from(
            new Set((regs ?? []).map((r: any) => r.table_id).filter(Boolean) as string[])
          );

          /* A DIAMOND SPIN'S PAYMENT IS ITS CUSTODY ENTRY (DIAMOND PHASE 9,
             2026-09-29). A chip entry's evidence is the refund entitlement its
             wallet charge captures. A Diamond entry is paid into custody and
             writes the Diamond tournament ledger's entry row instead - no
             entitlement at all - so this gate would quarantine every Diamond
             Spin. It reads the record the event's own asset keeps (the unit
             read beside the tournament row at start says which) and the rest
             of the gate, and the reveal anchor, are unchanged. A unit that
             could not be read asks the chip record, as it always did: a
             Diamond Spin then finds nothing and stands down like any unproven
             field until the next pass reads its unit again. The draw proves
             the same three whole entries itself (fn_poker_diamond_spin_draw). */
          const paidEvidenceIsDiamond = this.tournamentUnit() === DIAMOND_UNIT_CENTS;
          const payerIds = regIds.length > 0 ? regIds : ['00000000-0000-0000-0000-000000000000'];
          const { data: paidEntitlements, error: entitlementErr } = paidEvidenceIsDiamond
            ? await supabase
                .from('poker_diamond_tournament_ledger')
                .select('user_id, gross:amount, created_at')
                .eq('tournament_id', this.tournamentId)
                .eq('kind', 'entry')
                .in('user_id', payerIds)
            : await supabase
                .from('tournament_refund_entitlements')
                // `created_at` is read for the REVEAL ANCHOR, not for the gate:
                // Dan 2026-08-21, "THE WHEEL STARTS SPINNING THE MOMENT THE 3RD
                // PLAYER PAYS FOR HIS SEAT", and the last of these rows IS that
                // moment. See stampSpinRevealAnchor below.
                .select('user_id, gross, created_at')
                .eq('tournament_id', this.tournamentId)
                .eq('entitlement_kind', 'wallet_charge')
                .eq('charge_category', 'tournament_buyin')
                .in('user_id', payerIds);
          this.assertLifecycleCurrent(lifecycle);

          if (entitlementErr) {
            // Evidence unreadable ≠ evidence of non-payment. Stand down and
            // try again next pass rather than kicking players over a blip.
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] Paid-entry entitlement check unreadable (${entitlementErr.message}) - standing down, will retry`
              ),
              'Tournament.spin_paid_check_unreadable'
            );
            this.running = false;
            return;
          }

          const paidBy = new Map<string, number>();
          for (const entitlement of paidEntitlements ?? []) {
            paidBy.set(
              entitlement.user_id,
              (paidBy.get(entitlement.user_id) || 0) + Number(entitlement.gross || 0)
            );
          }
          const unpaid = regIds.filter((id) => (paidBy.get(id) || 0) + 1e-9 < buyIn);

          if (unpaid.length > 0) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] SPIN PAID-GATE: ${unpaid.length} registration(s) without an exact ${buyIn}-${paidEvidenceIsDiamond ? 'Diamond funded entry' : 'chip funded entitlement'} (${unpaid
                  .map((u) => u.slice(0, 8))
                  .join(
                    ', '
                  )}). The field is quarantined; a Spin never starts until every seat has paid.`
              ),
              'Tournament.spin_unpaid_registration_quarantined'
            );
            this.running = false;
            return;
          }

          /**
           * THE WHEEL IS ANCHORED TO THE THIRD PAYMENT, NOT TO WHENEVER WE
           * FINISH WORKING (2026-08-27).
           *
           * Every paid seat has its `tournament_buyin` debit and the LAST of
           * them is the instant Dan's rule names. Stamp the reveal deadline
           * from it HERE, before the draw RPC, the settle RPC, the row write
           * and the seating — all of which used to run first, with
           * `revealAt = Date.now()` taken afterwards. Nothing measured that
           * gap, and the client scales its animation against a fixed
           * server hold, so any drift came straight off the wheel.
           */
          if (!playedSpinRecovery) {
            this.stampSpinRevealAnchor(
              (paidEntitlements ?? [])
                .map((entry: { created_at?: string }) =>
                  Date.parse(String(entry?.created_at ?? ''))
                )
                .filter((t: number) => Number.isFinite(t))
            );
          }
        }
      }

      /**
       * THE LAUNCH HAS ONE DURABLE ADMISSION POINT (2026-09-07).
       *
       * Every field and paid-entry precondition above is still read while the
       * tournament is merely REGISTERING. The receipt below is the first
       * launch write and holds the shared maintenance boundary for its whole
       * transaction. Settlement, registration migration, stack funding and
       * table construction are therefore recovery work owned by this exact
       * receipt, never work that can begin after maintenance has closed entry.
       *
       * `started_at` comes from an existing durable start first, then the
       * advertised start. If neither exists, NULL asks the database to stamp
       * its transaction time into the new receipt; an incomplete replay then
       * adopts that stored value instead of reconstructing it locally.
       */
      /* A SEAT-FIRST GAME STARTS WHEN IT STARTS (2026-10-02). Its
         start_time is the close of the human window, not an advertised
         start: a board that waited half an hour for its field was stamped
         started_at at that close and read as "RUNNING 30 minutes without a
         hand" though it dealt within seconds of launch. A window still open
         keeps its pre-seat hold; one already closed lets the database stamp
         the launch transaction's own instant. */
      /* A FULL SPIN OR HEADS-UP DEALS NOW, NOT AT THE WINDOW CLOSE
         (2026-10-02, later). A Spin or Heads-Up launches only when its last
         seat is paid, and fn_take_seat_and_buy_in tells that player
         starts_now. Holding the deal to the close of the human window then
         holds nothing for anyone: measured on production, a human took the
         third seat of Spin f92b0b22 at 18:40:43Z, the reveal ended at
         18:41:09Z, and the first hand waited for the window close at
         18:43:40Z - 170 s of a full table with no cards, which the table
         watchdog then reported as "stalled 166s with no current seat". Only
         the seat-first satellite keeps the old rule; its start is advertised. */
      const startsWhenFull =
        isFixedSngSatellite(tournament) ||
        (isPersistedSeatFirst(tournament) &&
          readPersistedTournamentFormatContract(tournament) !== 'seat-first-satellite-v1');
      const scheduledStartMs = Date.parse(String(tournament.start_time ?? ''));
      const existingStartMs = Date.parse(String(tournament.started_at ?? ''));
      /* AN EVENT HELD FOR A PERSON STARTS WHEN IT STARTS (2026-12-07,
         tournament/guaranteedMttWaitsForPerson.ts; switched off by default).
         A guaranteed MTT nobody had entered was held undealt past its
         advertised start; a person entered and its hold was released. It has
         not played a hand, so booking the advertised start as started_at
         would count its minutes of late registration from a start that never
         happened. The database stamps the launch transaction's own instant,
         as it does for a seat-first game whose window has closed. False for
         every event the hold never touched. */
      const scheduledStartIsAdvertised =
        Number.isFinite(scheduledStartMs) &&
        !startsWhenFull &&
        !startsFreshAfterDemandHold(this.tournamentId) &&
        (!isPersistedSeatFirst(tournament) || scheduledStartMs > Date.now());
      const requestedStartedAtIso = Number.isFinite(existingStartMs)
        ? new Date(existingStartMs).toISOString()
        : scheduledStartIsAdvertised
          ? new Date(scheduledStartMs).toISOString()
          : null;
      const requestedLaunchId = nodeCrypto.randomUUID();
      const launchClaim = await this.beginTournamentLaunch(
        lifecycle,
        requestedLaunchId,
        requestedStartedAtIso,
        readPersistedTournamentFormatContract(tournament)
      );
      this.assertLifecycleCurrent(lifecycle);
      if (!launchClaim || launchClaim.completed) {
        this.running = false;
        return;
      }
      // Only the parent-bound receipt authorizes the format used by launch setup.
      tournament.format_contract = launchClaim.formatContract;
      const { launchId, startedAtIso } = launchClaim;
      const launchStartMs = Date.parse(startedAtIso);
      this.preStartLeadMs = launchStartMs > Date.now() ? launchStartMs - Date.now() : 0;

      // ═══════════════════════════════════════════════════════════════
      // SPIN & GO — settle the money through the Reserve Pool
      // ═══════════════════════════════════════════════════════════════
      // This block used to carry TWO hardcoded multiplier tables (EV 2.2415
      // and 2.3288) which disagreed with the two other tables elsewhere in the
      // codebase, and it OVERWROTE prize_pool with buy_in x multiplier — so
      // whenever the multiplier was under 3.0 (~93% of games) the difference
      // between what players contributed and what the pool held simply stopped
      // existing. No debit, no credit, no row. Measured across 2,091 completed
      // spins: ~1,160 in no ledger at all.
      //
      // The tables are gone, and as of the second 2026-08-20 pass THIS is
      // where the draw itself lives. Creation used to draw and stamp the row
      // a minute early, which leaked the answer no matter how carefully the
      // labels were hidden — prize_pool = buy_in x multiplier IS the
      // multiplier, readable by any lobby client doing division. The only
      // draw a client cannot read early is one that has not happened yet, so
      // the multiplier is decided HERE, at start, and settled in the same
      // transaction by fn_spin_draw_and_settle_atomic:
      //   collected  = seats x buy_in      (no fee on top — a Spin is not 10+1)
      //   house_rake = rake_rate x collected, FIXED, to rake_records
      //   reserve_in = the remainder, into the pool
      //   prize_pool = buy_in x multiplier, drawn FROM the pool
      if (isPersistedSpin(tournament)) {
        const buyIn = Number(tournament.buy_in_amount) || 0;
        const ruleManifest = spinRuleManifest(buyIn, Number(tournament.starting_chips) || 0);

        /*
         * THE DRAW, ENTRY BOOKING, RESERVE DEBIT, JOURNAL AND TOURNAMENT
         * CONTRACT COMMIT TOGETHER (2026-09-08).
         *
         * The combined authority freezes the exact entrants and rule manifest,
         * owns the launch and reserve locks, and commits an immutable funded
         * receipt with the draw. A response loss replays that receipt instead
         * of drawing or settling again. Played-Spin recovery must receive the
         * same receipt, but it does not reveal or project the presentation a
         * second time.
         */
        /*
         * THE ANSWER IS READ BEFORE IT IS RETRIED (2026-09-10).
         *
         * Every refusal used to be three calls 250/500 ms apart and a stand
         * down, and the fast lane restarted the manager one second later. On
         * 2026-09-10 the authority refused every Spin on the board with
         * `projected_spin_draw_has_no_funding_proof`, an answer that could not
         * change until a migration changed it, and the engine asked it 87 times
         * a second for hours. spinLaunchParking.ts now classifies the reason:
         * a terminal one parks the tournament (30 s, doubling, 15-minute cap)
         * and raises ONE financial alert; a transient one keeps the three
         * attempts and then parks briefly (5 s, doubling) so that the restart
         * cadence is bounded too. An ok clears the park.
         */
        const proven = await proveSpinDrawWithParking<FundedSpinDraw>({
          tournamentId: this.tournamentId,
          launchId,
          callDraw: async () => {
            const { data, error } = await supabase.rpc('fn_spin_draw_and_settle_atomic', {
              p_tournament_id: this.tournamentId,
              p_launch_id: launchId,
              p_lease_generation: this.tournamentLeaseGeneration,
              p_rule_manifest: ruleManifest,
            });
            return { data, error };
          },
          readReceipt: (data) =>
            readFundedSpinDraw(data, {
              tournamentId: this.tournamentId,
              launchId,
              buyIn,
            }),
          assertLifecycleCurrent: () => this.assertLifecycleCurrent(lifecycle),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          raiseAlert: raiseFinancialAlert,
          warn: (message) => console.warn(message),
          reportError,
        });
        this.assertLifecycleCurrent(lifecycle);
        if (!proven.ok) {
          // Parked and reported by proveSpinDrawWithParking: once at warn for a
          // terminal reason, through reportError for a transient one. The
          // fast lane skips this id until the park ends.
          this.running = false;
          return;
        }
        const fundedSpin: FundedSpinDraw = proven.receipt;

        const spinMultiplier = fundedSpin.multiplier;
        const prizePool = fundedSpin.prizePool;
        const lockedTiers = fundedSpin.locked;
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] SPIN ${spinMultiplier}x immutable funded receipt proven (${fundedSpin.provenance}, ${fundedSpin.ruleHash.slice(0, 12)}) - pool ${prizePool}`
        );

        /**
         * ═══════════════════════════════════════════════════════════════════
         *  THE WHEEL FIRES HERE, NOT FOUR ROUND TRIPS LATER (round 18)
         * ═══════════════════════════════════════════════════════════════════
         *
         * Dan: "AS SOON AS THE 3RD SEAT IS PAID FOR THE ANIMATION SHOULD
         * START AS SOON AS POSSIBLE."
         *
         * The draw has just resolved, and the draw is the ONLY thing the
         * wheel is waiting on — every number the packet carries is already
         * known on this line: the multiplier, the buy-in, and `prizePool`,
         * computed immediately above from the two of them.
         *
         * The atomic receipt is the only precondition for revealing money.
         * Presentation decoration, table construction and engine admission
         * still happen beneath the deal hold, after the committed receipt.
         *
         * None of that work is a precondition for showing three players a
         * spinning wheel. It is a precondition for DEALING, and dealing is
         * already held for `spinRevealToDealMs` by the hold below, which is
         * far longer than the work takes. So the reveal goes out now and the
         * bookkeeping continues underneath it, inside a hold that was always
         * there.
         *
         * The later block still runs: it applies `holdDealingUntil` to each
         * engine once they exist, and re-emits for any table this early pass
         * could not name. `resolveSpinReveal` is frozen the moment this fires
         * (`spinRevealEmitted`), so the second emit carries the SAME instant
         * and cannot move a wheel that is already turning.
         */
        if (!playedSpinRecovery) {
          if (this.seatFirstTableIds.length > 0 && spinMultiplier > 0) {
            const { revealAt, holdUntil } = this.resolveSpinReveal();
            this.spinRevealEmitted = true;
            for (const tableId of this.seatFirstTableIds) {
              try {
                tableStateHub.emitEvent(tableId, {
                  type: 'spin_reveal',
                  table_id: tableId,
                  tournament_id: this.tournamentId,
                  multiplier: spinMultiplier,
                  buy_in: buyIn,
                  locked_tiers: lockedTiers,
                  reveal_at: revealAt,
                  hold_until: holdUntil,
                  reveal_lag_ms: this.spinRevealLagMs,
                  prize_pool: prizePool,
                  timestamp: revealAt,
                  /* THE REPLAY WINDOW COVERS THE HOLD THE ENGINE WILL ACTUALLY
                     KEEP, NOT THE ONE PLANNED HERE (fixed 2026-09-02).

                     This read `holdUntil`, but the pass further down extends the
                     hold to `Math.max(holdUntil, now + spinPostRevealMs())` so
                     the post-reveal beats always have room. The hub drops a
                     replay packet once `replay_until` passes, so on exactly the
                     bad day the extension exists for, a player reconnecting
                     between the planned hold and the real one got NO reveal at
                     all while the cards were still legally undealt. The later
                     admission pass refreshes this packet if its actual hold
                     extends beyond the deadline available here. */
                  replay_until: Math.max(holdUntil, Date.now() + spinPostRevealMs()),
                });
                this.spinRevealEmittedTableIds.add(tableId);
              } catch (err) {
                /* The reveal is theatre; it must never stop a game starting. */
                reportError(
                  err,
                  'Tournament.' + this.tournamentId.slice(0, 8) + '.spin_reveal_early_emit'
                );
              }
            }
            console.log(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Spin reveal broadcast from committed receipt - ${spinMultiplier}x to ${this.seatFirstTableIds.length} table(s), ${this.spinRevealLagMs}ms behind the third payment; presentation and table build remain inside the hold`
            );
          }
        }

        // Recovery takes tier-dependent stakes and payouts from the immutable
        // funded receipt. The owner clock floor is a playable projection only;
        // it never changes the booked receipt or its manifest/hash.
        // The board-owned stack was already funded and is independently
        // checked below against both the roster and every occupied seat.
        const spinBlinds = playableSpinBlinds(
          fundedSpin.blinds,
          Number(this.tournamentCache?.buy_in_amount)
        );

        // The atomic database authority already owns and stamped
        // prize_pool, spin_multiplier and spin_locked_tiers. This follow-up is
        // presentation/gameplay configuration only: it must never become a
        // second money-contract writer. Its playable projection is proved before
        // RUNNING because the blinds, payout display and reveal anchor are
        // required by every engine/client copy.
        const spinPresentationPatch = {
          // is_premium_spin belongs to the funded entry contract, not the
          // drawn multiplier. Changing it after a 100x draw is rejected by
          // the immutable economic-contract guard and prevents RUNNING.
          blind_structure: spinBlinds,
          payout_structure: fundedSpin.payouts,
          /* THE ONE NUMBER DAN ASKS ABOUT, WRITTEN DOWN (2026-08-31 audit).
             How far behind the third payment the wheel actually went out.
             It was computed on every spin, logged to the console and sent to
             the client — and persisted nowhere, so the only way to answer
             "is the wheel still opening on time?" was for an agent to
             hand-measure it, which is how a 3.0s p50 drifted to 13.7s over a
             day without anything noticing. It rides the write that already
             carries the draw, so it costs no extra round trip, and
             v_spin_reveal_latency reads it back. */
          spin_reveal_lag_ms: playedSpinRecovery
            ? tournament.spin_reveal_lag_ms
            : Math.round(this.spinRevealLagMs),
          /* THE OTHER HALF OF THE LAG NUMBER (Dan 2026-09-05): "THERE IS NO
             SOUND EFFECT OR COUNT DOWN FOR THE SPIN ANIMATION."

             `spin_reveal_lag_ms` above says HOW LATE the wheel went out; this
             says WHEN it was anchored, which is the number a client needs to
             animate it. Without it `buildSpinDrawFromRow` had to key on
             `started_at`, and the lag beside it measures exactly how wrong
             that is - a 4.2s p50 against a 1000ms lead-in and a 3000ms
             countdown, so every client on the DB fallback path skipped both
             and watched a silent spinner. See the migration
             20260905065304_the_wheel_is_anchored_to_the_instant_the_engine_chose.

             `spinRevealAt` is already frozen by here: resolveSpinReveal ran in
             the early-emit block above and set `spinRevealEmitted`, so this is
             the SAME instant the packet carries and the two can never
             disagree. Zero means the anchor was never stamped (no seat-first
             table to emit to); null then, and the client keeps its
             started_at fallback rather than being handed the epoch. */
          spin_reveal_at: playedSpinRecovery
            ? tournament.spin_reveal_at
            : this.spinRevealAt > 0
              ? new Date(this.spinRevealAt).toISOString()
              : null,
        };
        /* A played Spin already projected the exact receipt before its first
           hand. Recovery proves and adopts that immutable receipt in memory,
           but must not rewrite presentation timestamps or emit the wheel a
           second time. A fresh launch still proves the presentation write
           before it may complete. */
        let spinPresentationWritten = playedSpinRecovery !== null;
        let spinPresentationLastError = '';
        const spinPresentationProjection = Object.keys(spinPresentationPatch).join(',');
        for (let attempt = 1; attempt <= 3 && !spinPresentationWritten; attempt++) {
          const { error: spinPresentationErr } = await supabase
            .from('tournaments')
            .update(spinPresentationPatch)
            .eq('id', this.tournamentId);
          this.assertLifecycleCurrent(lifecycle);
          if (!spinPresentationErr) {
            const { data: spinPresentationProof, error: spinPresentationProofErr } = await supabase
              .from('tournaments')
              .select(spinPresentationProjection)
              .eq('id', this.tournamentId)
              .maybeSingle();
            this.assertLifecycleCurrent(lifecycle);
            if (
              !spinPresentationProofErr &&
              this.launchRowMatchesPatch(
                this.playableSpinPresentation(
                  spinPresentationProof as Record<string, unknown> | null
                ),
                spinPresentationPatch as unknown as Record<string, unknown>
              )
            ) {
              spinPresentationWritten = true;
              break;
            }
            spinPresentationLastError =
              spinPresentationProofErr?.message ||
              'the Spin presentation read-back did not match the exact patch';
          } else {
            spinPresentationLastError = spinPresentationErr.message;
          }
          if (attempt === 3) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] Spin presentation was not proven after 3 attempts (${spinPresentationLastError}) - standing down before RUNNING; the incomplete launch receipt will replay the committed draw`
              ),
              'Tournament.spin_presentation_write_failed'
            );
          } else {
            await new Promise((r) => setTimeout(r, 250 * attempt));
            this.assertLifecycleCurrent(lifecycle);
          }
        }
        if (!spinPresentationWritten) {
          this.running = false;
          return;
        }

        // The stack came from the board and is already on both durable seat
        // authorities; neither the draw nor its presentation patch changes it.
        /* THE WHOLE COMMITTED CONTRACT, ONTO BOTH COPIES (2026-09-08).
           The in-memory object drives table creation and the level timer, and
           tournamentCache is what the elimination and bubble paths read for
           the rest of the game. The database receipt supplies its three money
           fields and the presentation patch supplies the remaining drawn
           configuration; merging once prevents either copy drifting.

           This was a hand-written list of field names and it copied FOUR of
           the patch's five fields. `payout_structure` was the one it dropped,
           so a started Spin's cache kept the pre-draw winner-take-all
           placeholder for the life of the game, and
           `recalculateEliminatedPrizes` (which reads the cache) topped up
           eliminated players against a different structure than the one that
           had paid them. On a 10x that is 80/20 versus 100/0.

           applySpinDrawPatch copies EVERY key of the merged patch, so there is
           still one list and no per-field sync-back path. */
        const spinMemoryPatch = {
          prize_pool: prizePool,
          spin_multiplier: spinMultiplier,
          spin_locked_tiers: lockedTiers,
          ...spinPresentationPatch,
        };
        applySpinDrawPatch(
          spinMemoryPatch as unknown as Record<string, unknown>,
          tournament as unknown as Record<string, unknown>,
          this.tournamentCache as unknown as Record<string, unknown> | null
        );
      }

      // Snapshot the exact roster that this launch must put on the felt. Do not
      // promote registrations in a separate transaction: the atomic seat RPC
      // derives starting stack + early-bird bonus from the locked row and
      // commits registered -> playing with its seat and coordinates.
      let expectedLaunchPlayerIds: string[] = [];
      {
        const { rows: regRows, complete: regRowsComplete } = await fetchAllRows(
          (cursor, limit) => {
            let query = supabase
              .from('tournament_players')
              .select('id, user_id, chips, status')
              .eq('tournament_id', this.tournamentId)
              .in('status', ['registered', 'playing'])
              .order('id', { ascending: true })
              .limit(limit);
            if (cursor) query = query.gt('id', cursor);
            return query;
          },
          {
            label: 'Tournament.launch_expected_roster',
            shouldContinue: () => {
              this.assertLifecycleCurrent(lifecycle);
              return true;
            },
          }
        );
        this.assertLifecycleCurrent(lifecycle);
        if (!regRowsComplete) {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Registration migration roster was incomplete - standing down before table construction`
            ),
            'Tournament.launch_roster_migration_read_failed'
          );
          this.running = false;
          return;
        }
        expectedLaunchPlayerIds = (regRows ?? []).map((row) => String(row.user_id ?? ''));
        if (
          expectedLaunchPlayerIds.length < requiredField ||
          expectedLaunchPlayerIds.some((userId) => !userId) ||
          new Set(expectedLaunchPlayerIds).size !== expectedLaunchPlayerIds.length ||
          (playedSpinRecovery != null &&
            [...expectedLaunchPlayerIds]
              .sort()
              .some((userId, index) => userId !== playedSpinRecovery?.activePlayerIds[index]))
        ) {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Registration migration roster was not a complete unique field - standing down before table construction`
            ),
            'Tournament.launch_roster_migration_invalid'
          );
          this.running = false;
          return;
        }
      }

      // Create tables and seat players
      await this.createTablesAndSeatPlayers(tournament);
      this.assertLifecycleCurrent(lifecycle);

      // Owner 2026-10-31: seating never opens an add-on. The committed
      // late-entry boundary opens the same fully parked minute for every event.

      /**
       * ═══════════════════════════════════════════════════════════════════════
       *  THE PRE-SEAT MINUTE (Dan 2026-08-30, binding)
       * ═══════════════════════════════════════════════════════════════════════
       *
       * "When a player is registered, they should be 'sat down' one minute
       *  before the event starts."
       *
       * GameServer discovers a timed event TOURNAMENT_PRESEAT_LEAD_MS before its
       * `start_time`, so by this line the tables exist and every registered
       * player — human and horse alike — is in a seat with a stack, one minute
       * ahead of the clock. What must NOT move with them is the poker: the
       * lobby advertised a start time and that is when the first card is dealt.
       *
       * So the whole field is held to the advertised instant, using the same
       * `holdDealingUntil` deadline the spin wheel uses. `holdDealingUntil` is
       * monotonic (it only ever takes the later of the two), so a spin reveal
       * arming its own longer hold a few lines below cannot be shortened by
       * this one, and this cannot be shortened by it.
       *
       * The level clock uses this same absolute receipt timestamp after setup:
       * arming it here would spend the first minute of level 1 on an empty
       * felt, and a 10-minute level would be a 9-minute level for everybody.
       *
       * SECTION 10.5. There is no horse branch anywhere in this window. Every
       * seat is filled by the same pass and every seat waits out the same
       * minute — a felt that filled a horse seat and dealt to it while the
       * human seats were still held would announce which is which.
       */
      if (this.preStartLeadMs > 0) {
        for (const engine of this.tableEngines.values()) {
          engine.holdDealingUntil(launchStartMs);
        }
        /* THE FIRST DEAL GOES IN WAVES (Dan 2026-11-05, fix 4). Every held
           table used to deal its first hand in the same instant, so the first
           hands' permit, seat, funding and continuation writes of every event
           sharing the start all landed together. Wave 0 still deals AT the
           advertised start; the rest follow FIRST_DEAL_WAVE_GAP_MS apart,
           continuing the count of any other launch booked for the same
           instant (tableOpenWaves.ts). holdDealingUntil only ever lengthens a
           hold, so a longer Spin or add-on hold is never shortened by this,
           and the level clock still starts at the advertised instant. */
        const firstDealAt = firstDealWaves.assign(launchStartMs, this.tableEngines.keys());
        let lastWaveAt = launchStartMs;
        for (const [waveTableId, at] of firstDealAt) {
          if (at <= launchStartMs) continue;
          this.tableEngines.get(waveTableId)?.holdDealingUntil(at);
          if (at > lastWaveAt) lastWaveAt = at;
        }
        if (lastWaveAt > launchStartMs) {
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] First deal in waves: ${this.tableEngines.size} table(s) from ${startedAtIso}, last wave +${lastWaveAt - launchStartMs}ms`
          );
        }
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Pre-seated ${this.tableEngines.size} table(s) - holding the deal ${Math.round(this.preStartLeadMs / 1000)}s until the admitted start ${startedAtIso}`
        );
      }

      /**
       * THE SHARED REVEAL (Dan 2026-08-21).
       *
       * "THE WHEEL STARTS SPINNING THE MOMENT THE 3RD PLAYER PAYS FOR HIS
       *  SEAT... ONE SECOND LATER, A 3...2...1... COUNT DOWN CLOCK MUST BEGIN
       *  WITH A WHEEL SPIN."
       *
       * The engine names the moment ONCE, here, and every seat renders
       * against that same timestamp. Before this each client started its own
       * wheel whenever it finished loading, so three players watched three
       * different wheels and anyone arriving late missed the reveal for good.
       *
       * The tables are HELD for the whole sequence, so cards can never be
       * dealt underneath a spinning wheel. Until now nothing reserved the
       * moment — the wheel merely escaped being dealt over because engine
       * start-up happened to take about 22 seconds, which is luck, not a
       * contract.
       */
      let spinFirstDealHoldUntil = 0;
      const revealVariant = String(tournament.variant ?? '').toLowerCase();
      const revealIsSpin =
        revealVariant === 'spin' ||
        String(tournament.tournament_type ?? '').toUpperCase() === 'SPIN';
      // The draw wrote this onto the in-memory row above; it is the value the
      // wheel must land on.
      const revealMultiplier = Number(tournament.spin_multiplier) || 0;
      if (!playedSpinRecovery && revealIsSpin && revealMultiplier > 0) {
        /**
         * ANCHORED, NOT TAKEN NOW (2026-08-27).
         *
         * `revealAt` used to be `Date.now()` read on this line — after the
         * draw RPC, the settle RPC, the row write and the table build. Dan's
         * rule anchors the wheel to the third payment, so the anchor was
         * stamped at the paid-seat gate before any of that work started and
         * `resolveSpinReveal()` returns it here, re-stamping only if the work
         * overran the animation entirely. It also MEASURES the gap, which
         * nothing did before: the client scales its animation against a fixed
         * server hold, so an unmeasured gap comes straight off the wheel.
         *
         * `holdUntil` is still the first instant a CARD may legally be dealt,
         * which is later than the wheel stopping: it covers the chip drop and
         * the button draw too, or the engine is free to deal in the same
         * instant the stacks are still being written.
         */
        const { revealAt, holdUntil } = this.resolveSpinReveal();
        /**
         * ONE-SIDED SAFETY ON THE HOLD (round 18).
         *
         * Freezing the reveal at the early emit means `holdUntil` is now
         * decided BEFORE the settle, the row write and the table build,
         * rather than after them. In the normal case that work costs a second
         * or two out of a 16.6s hold and nothing changes. On a bad day — a
         * slow settle, a retry loop — it could in principle consume the whole
         * hold, and the re-anchor that used to catch exactly that is
         * deliberately disabled once the moment is public (three wheels are
         * already turning on those numbers; moving them is worse).
         *
         * So the HOLD is extended instead of the reveal being moved. Clients
         * clamp their animation to the `hold_until` they were given and are
         * allowed to finish EARLY — "faster than the budget is allowed: that
         * player's wheel lands early and the felt simply waits" — so a longer
         * server hold desynchronises nothing. It only ever guarantees the
         * post-reveal beats (chip drop, button draw) still have room, which
         * is the floor below which a card would land on a moving wheel.
         */
        const effectiveHold = Math.max(holdUntil, Date.now() + spinPostRevealMs());
        spinFirstDealHoldUntil = Math.max(launchStartMs, effectiveHold);
        for (const [tableId, engine] of this.tableEngines) {
          try {
            /* THE HOLD IS APPLIED EITHER WAY (round 18). The early emit above
               reached the players; it could not reach the ENGINE, which did
               not exist yet. This is where dealing is actually held, and it
               must happen for every table whether or not the wheel was
               already announced to it. */
            engine.holdDealingUntil(effectiveHold);
            /* Skip only a successful early delivery with the same hold. A slow
               table build extends dealing here, so the hub must also receive
               that exact deadline before its original replay expires. The
               reveal instant and funded result stay fixed; the client already
               guards a second wheel. An early emitter failure never counts as
               delivery, and the normal admission path delivers it here. */
            if (this.spinRevealEmittedTableIds.has(tableId) && effectiveHold === holdUntil) {
              continue;
            }
            tableStateHub.emitEvent(tableId, {
              type: 'spin_reveal',
              table_id: tableId,
              tournament_id: this.tournamentId,
              multiplier: revealMultiplier,
              buy_in: Number(tournament.buy_in_amount) || 0,
              locked_tiers: tournament.spin_locked_tiers ?? null,
              // Clients animate against THIS instant, not their own load time.
              reveal_at: revealAt,
              /**
               * THE HOLD, STATED EXPLICITLY (2026-08-27).
               *
               * Epoch milliseconds of the first instant a card may legally be
               * dealt on this table — the same number `holdDealingUntil` was
               * just given, so it is the contract and not a description of
               * one. The client used to derive it by adding a hardcoded
               * reveal length to `reveal_at`, which is right only while the
               * engine and the client agree on every beat in SPIN_REVEAL and
               * the server hold starts exactly at `reveal_at`. Neither held.
               *
               * Clients CLAMP their animation to this: whatever is left
               * between now and `hold_until` is the time the wheel actually
               * has, so a client that loads late shortens its own sequence
               * instead of being dealt over.
               */
              /* `effectiveHold`, not `holdUntil` (fixed 2026-09-02). The
                 comment above says this is "the same number
                 `holdDealingUntil` was just given, so it is the contract and
                 not a description of one" - and it was not: the engine was
                 held to `effectiveHold` while the client was told
                 `holdUntil`. On the overrun path, the only path where the two
                 differ, the client clamped against a deadline the engine had
                 already abandoned. */
              hold_until: effectiveHold,
              /** How far the broadcast slipped behind the third payment. */
              reveal_lag_ms: this.spinRevealLagMs,
              prize_pool: Number(tournament.prize_pool) || 0,
              timestamp: revealAt,
              /**
               * D3 (2026-08-25): ask the hub to HOLD this event until the
               * first card may legally be dealt, so a client that is
               * mid-reconnect at this exact instant still receives it when it
               * subscribes or resyncs. It used to be a single un-replayed
               * packet — miss the one emission and the reveal was gone for
               * good, because the SNAPSHOT a resync returns carries no
               * multiplier. Past `holdUntil` the wheel is meaningless (cards
               * are out), so the hub drops it on its own; there is no log.
               */
              replay_until: effectiveHold,
            });
          } catch (err) {
            // The reveal is theatre; it must never stop a game from starting.
            reportError(err, 'Tournament.' + this.tournamentId.slice(0, 8) + '.spin_reveal_emit');
          }
        }
        this.scheduleSpinPostReveal(tournament, revealAt);
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Spin reveal broadcast - ${revealMultiplier}x, holding the deal until ${new Date(holdUntil).toISOString()} (${Math.max(0, holdUntil - Date.now())}ms from now, ${this.spinRevealLagMs}ms behind the third payment)`
        );
      }

      /**
       * COMPLETE IS THE ONLY RUNNING TRANSITION.
       *
       * Every durable launch step above has finished while the receipt still
       * owns a REGISTERING tournament. Completion atomically verifies that
       * exact receipt, writes its advertised start, and flips RUNNING. A
       * missing or malformed receipt is a hard stand-down: the local engines
       * exist only as inert objects at this point and no card can be dealt.
       */
      const launchSetupProven = await this.proveTournamentLaunchSetup(
        lifecycle,
        tournament,
        requiredField,
        expectedLaunchPlayerIds,
        playedSpinRecovery?.fundingFieldSize ?? expectedLaunchPlayerIds.length,
        playedSpinRecovery,
        startedAtIso,
        launchClaim.launchPlayerIds
      );
      this.assertLifecycleCurrent(lifecycle);
      if (!launchSetupProven) {
        this.running = false;
        return;
      }
      const launchCompleted = await this.completeTournamentLaunch(
        lifecycle,
        launchId,
        startedAtIso,
        launchClaim.formatContract
      );
      this.assertLifecycleCurrent(lifecycle);
      if (!launchCompleted) {
        this.running = false;
        return;
      }

      tournament.status = 'RUNNING';
      tournament.started_at = startedAtIso;

      // An entry accepted after the launch cohort was captured holds a paid
      // place and no chair. Completion handed it off with a durable
      // late_registration wake; seat it now, before the advertised start, so
      // it is dealt in with the field. A refusal here is not a launch failure:
      // the retained wake re-drives the same seating from the sweep.
      if (launchClaim.launchPlayerIds !== null) {
        await this.seatAcceptedEntrantsAwaitingChairs(
          'launch_completion',
          () => this.lifecycleIsCurrent(lifecycle),
          tournament
        );
        this.assertLifecycleCurrent(lifecycle);
      }

      // The cache was captured while status was still REGISTERING. Keep the
      // committed lifecycle state aligned before any RUNNING-only manager
      // stage executes; the atomic launch receipt already owns every chair.
      if (this.tournamentCache) {
        this.tournamentCache.status = 'RUNNING';
        this.tournamentCache.started_at = startedAtIso;
      }

      /**
       * ═══════════════════════════════════════════════════════════════════════
       *  THE STRUCTURE IS NOT REWRITTEN AT START ANY MORE (2026-08-29)
       * ═══════════════════════════════════════════════════════════════════════
       *
       * What used to be here: if the configured percentages did not sum to
       * 100, it normalised them and PERMANENTLY OVERWROTE
       * `tournaments.payout_structure` with the result. Three things were
       * wrong with that, and the fourth is that it is no longer needed at all.
       *
       *   1. IT TRUNCATED IN BINARY FLOATS.
       *      `Math.trunc((p.percentage / totalPct) * 100 * 100) / 100` -- the
       *      same class of arithmetic that had the engine and the database
       *      disagreeing by a cent, except this one wrote its lossy answer
       *      back to the column every other payout site then reads.
       *
       *   2. IT DUMPED THE REMAINDER ON `payouts[0]`.
       *      That is the first ARRAY element, not place 1 -- a structure
       *      stored out of order landed the remainder on an arbitrary place.
       *      And on a well-ordered structure it landed on the HEADLINE prize,
       *      which is the exact opposite of the payout law: the adjustment
       *      goes on the smallest prize, never a first-place figure a player
       *      has been reading in the lobby all week.
       *
       *   3. THE WRITE ERROR WAS DISCARDED.
       *      On failure the in-memory cache held the normalised structure
       *      while the database column held the original, so
       *      recalculateEliminatedPrizes priced against one and
       *      eliminatePlayer/finishTournament (which re-read the row) priced
       *      against the other. A fifth independent structure, created by a
       *      failure nobody logged.
       *
       *   4. IT IS REDUNDANT. `computePlacePrize` divides by the structure's
       *      OWN total in integer basis points, so a structure summing to 95
       *      or 105 is already spread proportionally and exactly, by every
       *      payout site at once -- engine, client and SQL. Normalising the
       *      stored column buys nothing and costs the three problems above.
       *
       * The operator's configured structure is now left exactly as they wrote
       * it. A structure that does not sum to 100 is still worth saying out
       * loud, so the warning stays.
       */
      if (this.tournamentCache?.payout_structure) {
        let payouts = this.tournamentCache.payout_structure;
        if (typeof payouts === 'string') {
          try {
            payouts = JSON.parse(payouts);
          } catch {
            payouts = [];
          }
        }
        if (Array.isArray(payouts) && payouts.length > 0) {
          const totalPct = payouts.reduce((sum: number, p: any) => sum + (p.percentage || 0), 0);
          if (totalPct > 0 && Math.abs(totalPct - 100) > 0.01) {
            console.warn(
              `[Tournament:${this.tournamentId.slice(0, 8)}] payout percentages sum to ${totalPct}% (expected 100%). Every payout site normalises by the structure's own total, so the places still sum to the pool exactly - the structure itself is left as configured.`
            );
          }
        }
      }

      // Start table engines
      this.assertLifecycleCurrent(lifecycle);
      for (const [tableId, engine] of this.tableEngines) {
        this.admitManagedTableEngine(tableId, engine);
        this.startManagedTableEngine(
          engine,
          `Tournament.${this.tournamentId.slice(0, 8)}.table_engine_error`
        );
      }
      await this.drainTableEngineStartJobs();
      this.assertLifecycleCurrent(lifecycle);

      /**
       * Start blind timer — AT THE ADVERTISED START, not at seating.
       *
       * `startBlindTimer` clamps its override to at most one level's duration,
       * so the lead cannot be expressed as "level 1 plus a minute". It is
       * expressed as what it is: the clock is armed when the cards are, which
       * is the same instant `holdDealingUntil` releases the felt above. Arming
       * it here would hand level 1 to the pre-seat minute and every level after
       * it would run a minute out of step with the structure the lobby printed.
       *
       * Guarded on `this.running` because a stand-down between here and then
       * (see the start() stand-down paths) must not arm a clock on a tournament
       * that is no longer being managed by this process.
       */
      // A fresh Spin's first level belongs to the same hold as its first
      // hand. Setup can extend that hold, and completion can consume it: use
      // the admitted absolute deadline after those awaits, never a fresh full
      // reveal delay. Other formats keep their advertised pre-seat lead.
      const blindStartAtMs = spinFirstDealHoldUntil > 0 ? spinFirstDealHoldUntil : launchStartMs;
      if (blindStartAtMs > Date.now()) {
        this.scheduleBlindClockStart(tournament.blind_structure || [], blindStartAtMs);
      } else {
        this.startBlindTimer(tournament.blind_structure || []);
      }

      // Start elimination checker
      this.startEliminationChecker();
      await this.reconcileTournamentEntryWindow('engine.start');
      this.assertLifecycleCurrent(lifecycle);
      // A MANAGER SWEEPS ITSELF ONCE WHEN IT ADOPTS THE EVENT (2026-09-10).
      // Registering the scheduler only makes this manager wakeable; the
      // routine wake is `onHandComplete` with a zero stack, so an event whose
      // tables cannot deal never asks for the sweep that would fix that. See
      // the resume path, where it cost fifteen tournaments their evening.
      this.requestEliminationSweep('engine.start');
      if (this.addOnPeriodTriggered && !this.prizePoolFinalized) {
        // triggerAddOnPeriod can open before scheduler registration. Upgrade
        // the initial safety work to urgent so a large resume/start fleet
        // cannot consume the whole offer window before its first retry.
        this.requestEliminationSweep();
      }

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] RUNNING - ${this.tableEngines.size} tables`
      );
    } catch (err) {
      if (
        err instanceof TournamentLifecycleAbortedError ||
        !this.lifecycleEpoch.isCurrent(lifecycle)
      ) {
        return;
      }
      reportError(err, `Tournament.${this.tournamentId.slice(0, 8)}.start_failed`);
      this.running = false;
      this.unregisterEliminationScheduler();
    }
  }

  /**
   * The adoption that already asked the abandoned-generation door. Its own
   * second pass, which starts again from the event row, does not ask again.
   */
  private abandonedGenerationsAskedFor: TournamentLifecycleToken | null = null;
  /** Tables read at once while an adoption looks for dead generations. */
  static readonly ABANDONED_GENERATION_READ_CONCURRENCY = 4;
  /**
   * How often one adoption asks the door about one dead generation when the
   * answer says nothing about the hand (a lane it would not wait for, a lost
   * connection), and the pause before asking again. A rule the door names
   * is never asked twice.
   */
  static readonly ABANDONED_GENERATION_ATTEMPTS = 3;
  static readonly ABANDONED_GENERATION_RETRY_MS = 1_000;
  /**
   * How long an adoption inside the maintenance freeze waits for the thaw
   * before it gives up on a dead generation. The freeze runs from the :53
   * announcement to the :00 thaw, so seven minutes covers any adoption in it.
   */
  static readonly ABANDONED_GENERATION_FREEZE_CEILING_MS = 7 * 60_000;

  /**
   * Find every earlier generation of this event that left a reserved hand on
   * one of these tables, and ask the abandoned-generation door to decide it.
   * Returns true when the door answered with a decision (made now, replayed,
   * or made by another receipt since the tables were read): the event row
   * may have moved, and the caller must read it again before adopting it.
   */
  private async decideAbandonedGenerations(
    lifecycle: TournamentLifecycleToken,
    tableIds: readonly string[]
  ): Promise<boolean> {
    const leaseGeneration = this.tournamentLeaseGeneration;
    if (!leaseGeneration || tableIds.length === 0) return false;
    const blocked = new Map<string, string[]>();
    let next = 0;
    const readTables = async (): Promise<void> => {
      while (next < tableIds.length && this.lifecycleIsCurrent(lifecycle)) {
        const tableId = tableIds[next++];
        let state: unknown = null;
        try {
          const { data, error } = await supabase.rpc('fn_f06_hand_number_state', {
            p_tournament_id: this.tournamentId,
            p_lease_generation: leaseGeneration,
            p_table_id: tableId,
          });
          if (error) countAbandonedGenerationOutcome('unreadable');
          else state = data;
        } catch {
          // Unread is not decided, and it is not nothing either. The table's
          // own admission reads it again and now asks the door itself
          // (startManagedTableEngine), so this is no longer the last chance -
          // but it is still counted, because for three days a swallowed read
          // was indistinguishable from a healthy table.
          countAbandonedGenerationOutcome('unreadable');
        }
        const generation = abandonedPermitGeneration(
          state,
          this.tournamentId,
          tableId,
          leaseGeneration
        );
        if (generation) blocked.set(generation, [...(blocked.get(generation) ?? []), tableId]);
      }
    };
    await Promise.all(
      Array.from(
        {
          length: Math.min(
            TournamentManagerBase.ABANDONED_GENERATION_READ_CONCURRENCY,
            tableIds.length
          ),
        },
        readTables
      )
    );
    this.assertLifecycleCurrent(lifecycle);
    let decided = false;
    for (const [generation, tables] of blocked) {
      const ask = await this.decideAbandonedGeneration(
        lifecycle,
        generation,
        tables,
        leaseGeneration
      );
      if (ask === 'decided') decided = true;
    }
    return decided;
  }

  /**
   * When this manager last asked the door about each dead generation, and how
   * that ask ended. Read ONLY by the table admission: the adoption is the
   * door's caller of record and asks exactly as it always has.
   */
  private readonly recoveredOriginalAdmissions = new Map<
    string,
    { engine: ServerTableEngine; generation: string }
  >();
  private readonly abandonedGenerationAskedAt = new Map<
    string,
    { at: number; ask: AbandonedGenerationAsk }
  >();
  /**
   * The soonest a table admission asks the door about the same dead generation
   * again after an UNDECIDED answer. The admission itself retries every ~15 s
   * and must keep doing so; the door is the expensive half, and an undecided
   * answer is usually a freeze or a lane that a minute resolves.
   */
  static readonly ABANDONED_GENERATION_ADMISSION_COOLDOWN_MS = 60_000;
  /**
   * And after a rule the door NAMED. Longer, because asking again cannot pass
   * until something outside this table changes - but NOT never.
   *
   * A permanent memo was written here first, and it was wrong. Measured on
   * 2026-09-25, 44 of the 56 generations still wedged after the settlement are
   * refused F06_ABANDONED_ROSTER_CHANGED: a `playing` registration at that
   * table with no live chair. That is a defect somewhere else, and when it is
   * repaired the door will accept these hands - so a manager that had written
   * the generation off for the rest of its life would hold the table blocked
   * for no reason at all. A rule is not a blip, and it is not a life sentence.
   */
  static readonly ABANDONED_GENERATION_REFUSED_COOLDOWN_MS = 10 * 60_000;

  private async decideAbandonedGeneration(
    lifecycle: TournamentLifecycleToken,
    generation: string,
    tables: readonly string[],
    leaseGeneration: string
  ): Promise<AbandonedGenerationAsk> {
    let retainedFinished = false;
    let attempt = 0;
    for (;;) {
      this.assertLifecycleCurrent(lifecycle);
      // The door refuses while the platform is frozen, and every engine
      // release adopts its whole fleet inside the freeze (boot ~:58, thaw
      // :00). Skipping there left the release's own adoptions - the ones that
      // inherit every dead generation - unable to decide any of them. So an
      // adoption that found a dead generation waits for the thaw, fenced by
      // its lifecycle and bounded: nothing deals during the freeze, and past
      // the ceiling the table stays exactly as blocked as it was before this
      // door existed.
      if (isMaintenanceFrozen()) {
        const waitedFrom = Date.now();
        while (
          isMaintenanceFrozen() &&
          this.lifecycleIsCurrent(lifecycle) &&
          Date.now() - waitedFrom < TournamentManagerBase.ABANDONED_GENERATION_FREEZE_CEILING_MS
        ) {
          await new Promise<void>((resolve) => {
            const poll = setTimeout(resolve, TournamentManagerBase.MAINTENANCE_THAW_POLL_MS);
            poll.unref?.();
          });
        }
        this.assertLifecycleCurrent(lifecycle);
        if (isMaintenanceFrozen()) {
          // A FREEZE GIVE-UP IS A NUMBER (2026-09-25). This branch returned
          // in silence, and it is the only exit from an ask that never
          // reaches the door - so a fleet with 526 wedged tables read 0 on
          // every label of the closures counter, which is exactly what a
          // healthy fleet reads.
          countAbandonedGenerationOutcome('frozen');
          console.warn(
            `[Tournament:${this.tournamentId.slice(0, 8)}] generation ${generation.slice(0, 8)} ` +
              `left a reserved hand on ${tables.length} table(s) - the maintenance freeze outlasted the wait`
          );
          return 'undecided';
        }
      }
      attempt += 1;
      try {
        const outcome = await closeAbandonedGeneration(
          async (_door, args) => {
            const { data, error } = await supabase.rpc('fn_f06_abort_abandoned_generation', args);
            return { data, error };
          },
          this.tournamentId,
          generation,
          leaseGeneration
        );
        this.assertLifecycleCurrent(lifecycle);
        console.warn(
          `[Tournament:${this.tournamentId.slice(0, 8)}] generation ${generation.slice(0, 8)} ` +
            `left a reserved hand on ${tables.length} table(s) - ${outcome}`
        );
        return 'decided';
      } catch (error) {
        this.assertLifecycleCurrent(lifecycle);
        const refused = error instanceof AbandonedGenerationRefusedError ? error : null;
        if (refused?.refusal === 'retained_submission' && !retainedFinished) {
          // The hand has an original the table's admission finishes first.
          // Finish it the same way now, then ask once more.
          retainedFinished = true;
          for (const tableId of tables) {
            try {
              await resumeRetainedHandSubmission(tableId, INSTANCE_ID, leaseGeneration);
            } catch {
              // Pending or unreadable: the door refuses again and the
              // table's own admission handles it exactly as before.
            }
            this.assertLifecycleCurrent(lifecycle);
          }
          continue;
        }
        if (
          refused?.refusal === 'transient' &&
          attempt < TournamentManagerBase.ABANDONED_GENERATION_ATTEMPTS
        ) {
          await new Promise<void>((resolve) => {
            const pause = setTimeout(
              resolve,
              TournamentManagerBase.ABANDONED_GENERATION_RETRY_MS * attempt
            );
            pause.unref?.();
          });
          continue;
        }
        // Whatever went wrong, the caller goes on: this table stays exactly
        // as blocked as it was before this door existed. A rule the door
        // named is final for this manager; anything else is undecided, and
        // the table's own admission asks again.
        reportError(error, 'Tournament.abandoned_generation_refused', {
          tournamentId: this.tournamentId,
          generation,
          tables,
          code: refused?.code ?? 'unexpected',
          refusal: refused?.refusal ?? 'unexpected',
        });
        return refused?.refusal === 'definite' ? 'refused' : 'undecided';
      }
    }
  }

  async resume(): Promise<void> {
    if (this.f06RecoveryOwnership) throw new Error('f06_recovery_business_admission_held');
    if (this.teardownPromise) await this.teardownPromise;
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      return;
    }
    if (this.lifecycleOperation) return this.lifecycleOperation;
    this.stopFenceApplied = false;
    this.shutdownDrainFenceApplied = false;
    const lifecycle = this.lifecycleEpoch.begin();
    this.running = true;
    this.armTournamentLeaseExpiryTimer();
    const operation = this.resumeLifecycle(lifecycle);
    this.lifecycleOperation = operation;
    try {
      await operation;
    } finally {
      if (this.lifecycleOperation === operation) this.lifecycleOperation = null;
    }
  }

  private async resumeLifecycle(lifecycle: TournamentLifecycleToken): Promise<void> {
    console.log(`[Tournament:${this.tournamentId.slice(0, 8)}] Resuming...`);

    try {
      const { data: tournament, error: tournamentError } = await supabase
        .from('tournaments')
        .select('*')
        .eq('id', this.tournamentId)
        .maybeSingle(); // FIX 168: Bible safety rule — use maybeSingle over single
      this.assertLifecycleCurrent(lifecycle);

      if (tournamentError)
        throw new Error(`Tournament resume read failed: ${tournamentError.message}`);
      if (!tournament || tournament.id !== this.tournamentId)
        throw new Error('Tournament resume did not identify the admitted event');
      if (await this.continueOriginalTerminalRequest()) return;
      this.assertLifecycleCurrent(lifecycle);
      // Discovery may have read RUNNING before the previous manager committed
      // completion. The fresh row owns gameplay eligibility. Return through
      // GameServer's existing exact-manager teardown; never await our own
      // lifecycle operation or infer a payment receipt from this status.
      if (tournament.status !== 'RUNNING') {
        this.running = false;
        return;
      }
      readPersistedTournamentFormatContract(tournament);

      if (typeof tournament.blind_structure === 'string') {
        try {
          tournament.blind_structure = JSON.parse(tournament.blind_structure);
        } catch {
          tournament.blind_structure = [];
        }
      }
      if (!Array.isArray(tournament.blind_structure)) {
        tournament.blind_structure = [];
      }

      this.tournamentCache = tournament;
      noteTerminalFinishClub(this.tournamentId, tournament.club_id);
      // Restore the persisted closing drain before any dealer is admitted.
      this.addOnDrainPending =
        this.isFreeBuyClosingDrain(tournament) ||
        (tournament.addon_from_start === true &&
          tournament.addon_period_triggered === true &&
          tournament.prize_pool_finalized !== true &&
          tournament.add_on_available === true &&
          Date.parse(String(tournament.addon_period_ends_at)) -
            Date.parse(String(tournament.addon_period_started_at)) >
            this.addOnBreakDurationMs() &&
          this.addOnBreakStartMs(tournament.addon_period_ends_at) <= Date.now());
      // Restore the durable hold before admitting replacement dealers. Even
      // an expired countdown remains paused until its release is acknowledged.
      this.onBreak = tournament.on_break === true;
      await this.readTournamentClub(tournament.club_id, lifecycle);
      this.assertLifecycleCurrent(lifecycle);
      /**
       * A DAY THAT WAS ENDING IS STILL ENDING (multi-day, 2026-09-24).
       *
       * The day-end intent is durable (the stage row says `day_ending`), and
       * the pause that honours it lived only on the previous manager. Re-arm
       * it here, before a single replacement dealer exists, so every table
       * this adoption builds inherits it in prepareManagedTableEngineForPlay
       * and the level clock below is never armed.
       */
      await this.loadMultiDayPlan(tournament, lifecycle);
      if (this.multiDayPlan?.kind === 'unknown') {
        this.running = false;
        return;
      }
      this.rearmStageEndPauseFromPlan();
      this.prizePoolFinalized = tournament.prize_pool_finalized || false;
      this.tournamentEntryWindowClosed = this.prizePoolFinalized;
      this.tournamentEntryCloseAnnounced = false;
      this.tournamentEntryRepricePending = false;
      // Adopt whatever the row says the mystery phase is. A redeploy
      // mid-tournament must not re-seed an inventory that already exists.
      this.mysteryBountyStage =
        (tournament.mystery_bounty_stage as typeof this.mysteryBountyStage) || 'pending';

      // Find existing tables. `first_button_seat` comes along so a Spin whose
      // button was drawn but never dealt keeps the seat it drew — see
      // restoreDrawnFirstButtons.
      const { rows: tables, complete: tablesComplete } = await fetchAllRows(
        (cursor, limit) => {
          let query = supabase
            .from('tables')
            .select('id, first_button_seat, small_blind, big_blind, ante, stakes')
            .eq('tournament_id', this.tournamentId)
            .in('status', ['running', 'waiting'])
            .order('id', { ascending: true })
            .limit(limit);
          if (cursor) query = query.gt('id', cursor);
          return query;
        },
        {
          label: 'Tournament.resume_table_inventory',
          shouldContinue: () => {
            this.assertLifecycleCurrent(lifecycle);
            return true;
          },
        }
      );
      this.assertLifecycleCurrent(lifecycle);
      if (!tablesComplete)
        throw new Error('Tournament resume table inventory could not be read completely');

      /**
       * A DEAD GENERATION'S HAND IS DECIDED BEFORE THIS ONE ADOPTS THE CLOCK
       * (2026-09-22). A table where an earlier generation of this event left
       * a reserved hand refused every dealer this generation admitted, for
       * the rest of its life (tournament/abandonedGenerationDoor.ts). The
       * abandoned-generation door decides that hand, and in the same
       * transaction may return the event's blind level to where play
       * stopped and re-stake every table. So it is asked here, before any
       * dealer exists, and when it decided anything this adoption starts
       * again from the event row: the clock, the blinds and the inventory
       * are then the ones the door left, never the ones read before it.
       */
      if (this.abandonedGenerationsAskedFor !== lifecycle) {
        this.abandonedGenerationsAskedFor = lifecycle;
        if (
          await this.decideAbandonedGenerations(
            lifecycle,
            tables.map((table) => String(table.id))
          )
        ) {
          await this.resumeLifecycle(lifecycle);
          return;
        }
      }

      // A retirement reservation a retired generation of this event left in
      // this process is handed to this one before any dealer is built
      // (adoptAbandonedRetirementCustody). Without it, one such table refused
      // every successor's resume with f06_retirement_custody_held, forever.
      await this.adoptAbandonedRetirementCustody(lifecycle);
      this.assertLifecycleCurrent(lifecycle);

      /**
       * Dan 2026-08-19: TOURNAMENTS RUN. THEY DO NOT CANCEL.
       *
       * A RUNNING tournament whose tables had all been closed used to be the
       * one case with no way back, which is why the boot sweep cancelled it.
       * There IS a way back: the entrants are still on the roster, so rebuild
       * the tables and seat them — exactly what start() does. A room that lost
       * a table redeals it; it does not void the tournament.
       */
      if (tables.length === 0) {
        const { count: liveEntrants, error: entrantsError } = await supabase
          .from('tournament_players')
          .select('id', { count: 'exact', head: true })
          .eq('tournament_id', this.tournamentId)
          .in('status', ['registered', 'playing']);
        this.assertLifecycleCurrent(lifecycle);
        if (entrantsError)
          throw new Error(`Tournament resume entrant count failed: ${entrantsError.message}`);
        if (
          typeof liveEntrants !== 'number' ||
          !Number.isSafeInteger(liveEntrants) ||
          liveEntrants < 0
        )
          throw new Error('Tournament resume entrant count was unreadable');

        if (liveEntrants > 0) {
          console.warn(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Resuming with NO open tables - rebuilding for ${liveEntrants} entrant(s) instead of abandoning the tournament`
          );
          /**
           * NON-FATAL (2026-08-25). createTablesAndSeatPlayers throws
           * `No players` when nothing is in status 'playing' — which is exactly
           * the state a tournament is in when its whole roster is still
           * 'registered' (start() does that migration; resume() does not). The
           * throw escaped to resume()'s outer catch, so the level clock, the
           * elimination checker and the table-liveness sweep were ALL skipped
           * and `running` was set back to false. A tournament that merely could
           * not be re-seated was left RUNNING in the database with nothing
           * ticking above it, and no path back.
           *
           * The rebuild is best-effort now: it is reported and the rest of
           * resume() proceeds, so bounded scheduler passes get their chance to
           * seat the field and finish the event.
           */
          try {
            await this.createTablesAndSeatPlayers(tournament);
            this.assertLifecycleCurrent(lifecycle);
            // Table construction never starts a dealer implicitly. The resume
            // rebuild path has no start() launch loop, so explicitly launch
            // every recovered engine before this generation is admitted.
            for (const [tableId, engine] of this.tableEngines) {
              if (engine.isRunning()) continue;
              this.prepareManagedTableEngineForPlay(engine);
              this.admitManagedTableEngine(tableId, engine);
              this.startManagedTableEngine(
                engine,
                `Tournament.${this.tournamentId.slice(0, 8)}.resume_rebuilt_table_error`
              );
            }
          } catch (rebuildErr) {
            if (rebuildErr instanceof TournamentLifecycleAbortedError) throw rebuildErr;
            reportError(rebuildErr, 'Tournament.resume_table_rebuild_failed');
          }
        }
      } else {
        // An interrupted or failed level fan-out can leave tables on different
        // blinds. Restore every row from the durable tournament level before
        // admitting any dealer; a failed correction must not start a split field.
        const restoredLevel = this.resolveCommittedBlindLevel(
          tournament,
          tournament.current_level || 0
        );
        if (restoredLevel) {
          const smallBlind = Math.min(restoredLevel.smallBlind || 0, 10_000_000);
          const bigBlind = Math.min(restoredLevel.bigBlind || 0, 10_000_000);
          const ante = Math.min(restoredLevel.ante || 0, 10_000_000);
          const stakes = `${smallBlind}/${bigBlind}`;
          for (const table of tables) {
            if (
              Number(table.small_blind) === smallBlind &&
              Number(table.big_blind) === bigBlind &&
              Number(table.ante) === ante &&
              table.stakes === stakes
            )
              continue;
            const { error } = await supabase
              .from('tables')
              .update({ small_blind: smallBlind, big_blind: bigBlind, ante, stakes })
              .eq('id', table.id);
            this.assertLifecycleCurrent(lifecycle);
            if (error) {
              throw new Error(
                `Blind recovery failed for table ${table.id.slice(0, 8)}: ${error.message}`
              );
            }
          }
        }
        for (const table of tables) {
          const engine = this.createManagedTableEngine(table.id);
          engine.setHub(tableStateHub); // Phase 1.1 PR-2
          this.wireEliminationWake(engine);
          this.tableEngines.set(table.id, engine);
          this.prepareManagedTableEngineForPlay(engine);
        }
        // Restore the durable first button while every replacement is inert.
        // Starting a dealer before this read can race its first hand and apply
        // the original button to a later hand instead.
        await this.restoreDrawnFirstButtons(
          tables as Array<{ id: string; first_button_seat?: number | null }>
        );
        this.assertLifecycleCurrent(lifecycle);
        for (const table of tables) {
          const engine = this.tableEngines.get(table.id);
          if (!engine) throw new Error('Tournament resumed dealer disappeared before admission');
          this.admitManagedTableEngine(table.id, engine);
          this.startManagedTableEngine(
            engine,
            `Tournament.${this.tournamentId.slice(0, 8)}.resume_table_error`
          );
        }
      }

      // A resumed manager is not admitted until every table start it launched
      // (including rebuild/adoption starts) has reached a settled state.
      await this.drainTableEngineStartJobs();
      this.assertLifecycleCurrent(lifecycle);

      // Restore blind level
      this.currentLevel = tournament.current_level || 0;
      publishTournamentLevel(this.tournamentId, this.currentLevel);
      // Reset hand-for-hand state on resume so it can be triggered again
      this.handForHandActive = false;
      this.handForHandAnnounced = false;
      // TOURNEY-AUDIT 2026-07-24: restore add-on/finalization flags so a
      // restart mid-add-on doesn't re-broadcast ADDON_PERIOD_START or skip
      // finalizeAfterAddOn forever (they previously reset to defaults).
      this.addOnPeriodTriggered = !!tournament.addon_period_triggered;
      if (this.addOnPeriodTriggered && !this.prizePoolFinalized && !this.addOnDrainPending) {
        this.scheduleAddOnPeriodEnd(tournament.addon_period_ends_at);
      }
      // Initialize broadcast channel on resume
      this.broadcastChannel = null;
      this.broadcastReady = false;
      const breakStartedAt = tournament.break_started_at
        ? new Date(tournament.break_started_at).getTime()
        : 0;
      /* AN ADOPTED BREAK ENDS WITH THE MAINTENANCE BREAK (2026-09-10).
         A NULL break_ends_at means the previous engine died before it wrote
         the countdown, and the end was rebuilt as the worst case: :55 + the
         last-hand grace + the break. That grace is for a fleet still finishing
         hands. While the maintenance break holds the platform, every table
         has been finishing since :53 and was held with no cards in the air by
         :55, so the countdown started when the break was declared. Every
         deploy hour on 2026-09-10 brought the tournaments back two minutes
         late for exactly this reason: at 13:57 the replacement re-paused 48
         tournaments "for the remaining 290s" (to 14:02) while every cash
         table resumed at 14:00:04. The grace is kept for when nothing else is
         holding the fleet. */
      const breakEndsAt = tournament.break_ends_at
        ? new Date(tournament.break_ends_at).getTime()
        : breakStartedAt > 0
          ? isMaintenanceFrozen()
            ? breakStartedAt + TournamentManagerBase.BREAK_DURATION_MS
            : breakStartedAt +
              TournamentManagerBase.LAST_HAND_GRACE_MS +
              TournamentManagerBase.BREAK_DURATION_MS
          : 0;
      let restoredLevelClockSuspended = false;
      // TOURNEY-AUDIT 2026-07-24: resume the level clock MID-LEVEL using the
      // persisted level_started_at instead of granting a fresh full level on
      // every restart (which nearly froze blind escalation across restarts).
      {
        /**
         * THROUGH resolveBlindLevel, NOT AN INDEX (2026-08-31, Phase 2.3).
         *
         * This was the one caller that ignored resolveBlindLevel's own closing
         * instruction ("callers must read levels through THIS function rather
         * than indexing the array"). Past the end of a persisted structure --
         * which every deep Spin and every long duel reaches, the ladders are
         * 10-12 rows -- the index is undefined and this fell back to level 0,
         * so a restarted late-stage game timed its level off the FIRST row of
         * the ladder. Engine restarts are frequent (auto-deploy on server/**),
         * and the resumed clock is what decides when the next escalation
         * lands.
         */
        const levelData =
          this.resolveBlindLevel(tournament.blind_structure || [], this.currentLevel) ||
          (tournament.blind_structure || [])[0];
        const durationMs = this.levelDurationMs(levelData);
        let remainingMs: number | undefined;
        if (tournament.level_started_at) {
          const levelStartedAt = new Date(tournament.level_started_at).getTime();
          // This tournament was excluded from maintenance's clock credit while
          // on_break. Count only the overlap of its recorded break and level.
          const pausedMs =
            tournament.on_break && breakStartedAt > 0 && breakEndsAt >= breakStartedAt
              ? Math.max(
                  0,
                  Math.min(Date.now(), breakEndsAt) - Math.max(levelStartedAt, breakStartedAt)
                )
              : 0;
          /**
           * A LEVEL NOTHING WAS PLAYED IN WAS NEVER SPENT (2026-09-27).
           *
           * This used to read "a persisted overdue level stays due, including
           * after a long outage" and floor the remainder at one second. After
           * the 2026-09-18 lease-loss wave that meant a level four days
           * overdue came due the instant its manager armed the clock, and the
           * 13:24 recovery on 2026-09-22 escalated twenty-two events straight
           * past the end of their structures. The credit is now measured
           * against this event's own dealing (levelClockOutage.ts): an
           * ordinary restart resumes mid-level exactly as before, and an
           * outage resumes at the level play stopped at with a fresh full one.
           *
           * ONLY AN ALREADY-OVERDUE LEVEL IS WORTH A READ. A level still
           * inside its own duration cannot be an outage under that law - its
           * idle time is shorter than the level it is idle in - so it resumes
           * exactly as it always did and costs this adoption nothing. The
           * witness is fetched only for a level whose time has already run
           * out, which is precisely the shape that used to floor at one
           * second, and never for the ordinary restart this path serves.
           */
          if (Date.now() - levelStartedAt - pausedMs >= durationMs) {
            await this.seedDealingWitnessFromRows();
            this.assertLifecycleCurrent(lifecycle);
          }
          remainingMs = levelResumeRemainingMs({
            levelStartedAtMs: levelStartedAt,
            lastDealtAtMs: this.lastObservedHandCompletedAtMs || null,
            nowMs: Date.now(),
            durationMs,
            pausedMs,
          });
        }
        if (tournament.on_break) {
          // Arming would rewrite level_started_at. A second restart during
          // this same break would then count against a different anchor.
          this.savedBlindTimerRemaining = remainingMs ?? durationMs;
          this.onBreak = true;
          restoredLevelClockSuspended = true;
        } else if (!this.stageEndPause) {
          // A day-ending event's clock stays unarmed: its last level is over.
          this.startBlindTimer(tournament.blind_structure || [], remainingMs);
        }
      }
      this.startEliminationChecker();
      await this.reconcileTournamentEntryWindow('engine.resume');
      this.assertLifecycleCurrent(lifecycle);
      /**
       * A MANAGER SWEEPS ITSELF ONCE WHEN IT ADOPTS THE EVENT (2026-09-10).
       *
       * Registering the scheduler makes this manager wakeable; it does not ask
       * for anything. The routine wake is `onHandComplete` with a zero stack
       * (wireEliminationWake), so a manager that adopts an event whose tables
       * cannot deal has no way to ask for the sweep that would make them
       * dealable: table balancing is stage 5 of that very sweep.
       *
       * Measured 2026-09-10. Between 06:05 and 06:48 fifteen tournaments lost
       * and re-took their leases while the FOR SHARE / heartbeat conflict was
       * being fixed. Each resumed correctly - `Resumed - 34 tables, level 11` -
       * and then never swept again: 34 tables holding one player each, no hand
       * possible, no consolidation, no elimination, the blind clock ticking
       * over 249 busted players who could not be recorded out. Prime Time Free
       * Buy 7f521f47 sat that way for 97 minutes.
       *
       * One wake at adoption. Not a poll: the sweep re-arms itself while work
       * remains and costs one bounded scheduler slot when there is none.
       */
      this.requestEliminationSweep('engine.resume');
      if (this.addOnPeriodTriggered && !this.prizePoolFinalized) {
        // The persisted window may have less than a minute left. Do not leave
        // its first retry behind the full initial safety queue.
        this.requestEliminationSweep();
      }
      /**
       * Dan 2026-08-19: A RESTART MID-BREAK MUST NOT RESUME PLAY.
       *
       * The break pause lives on the engine instances. A redeploy throws those
       * away and resume() builds brand-new ones — which are NOT paused — while
       * `on_break` is still true in the database. The tournament then deals
       * straight through the rest of its own break. Observed live: the engine
       * restarted inside the 04:55 window (platform-wide hand volume dipped to
       * 89 and recovered the next minute) and both MTTs resumed dealing 13
       * seconds into a break the database still showed as running.
       *
       * Re-pause for whatever is left of the break and re-arm the resume, so
       * the break survives a deploy the same way its persisted state does.
       */
      /**
       * A BREAK WHOSE COUNTDOWN NEVER STARTED IS STILL A BREAK (2026-08-25).
       *
       * This block used to be gated on `tournament.on_break && break_ends_at`,
       * and pauseForBreak deliberately writes break_ends_at as NULL: at :55
       * only the LAST HAND is announced, and beginBreakCountdown fills the end
       * time in once every table on the platform has parked — up to
       * LAST_HAND_GRACE_MS (two minutes) later. So a restart anywhere inside
       * that window skipped the whole recovery:
       *
       *   - `this.onBreak` stayed FALSE while the row said true, so the brand
       *     new engines were never re-paused and the tournament dealt straight
       *     through the remainder of its own break. That is exactly the defect
       *     this block was added to prevent, on the two minutes it did not
       *     cover;
       *   - reviveDeadTableEngines lost its `onBreak` skip, so it was free to
       *     tear down and REPLACE paused tables mid-break — and a fresh engine
       *     is not paused;
       *   - resumeFromBreak() early-returns on `!this.onBreak`, so nothing
       *     ever cleared `on_break` again.
       *
       * Measured 2026-08-25: 7 tournaments carry `on_break = true` with no
       * live break; 5 of them have `break_ends_at` NULL — Daily Freeroll,
       * Sunday Freeroll Special, Sunday Kickoff and Blitz Bounty all stamped
       * within 2026-08-23 14:55:00–14:56:39 and still true 41 hours later.
       *
       * A NULL end time is now read for what it means — the countdown had not
       * started yet — and the outside edge of the break is reconstructed from
       * break_started_at: the last-hand grace plus the break itself, i.e. the
       * same worst case GameServer.triggerSynchronizedBreak claims at :55. A
       * row with neither timestamp yields a negative remainder and falls to
       * the clear branch below, which is how the stale flags above heal.
       */
      if (tournament.on_break) {
        const remainingMs = breakEndsAt - Date.now();
        if (remainingMs > 1000) {
          this.onBreak = true;
          // The end time is already fixed for this break — whether it came off
          // the row or was reconstructed above — so nothing may re-stamp it.
          this.breakCountdownStarted = true;
          this.synchronizedBreakEndsAtMs = breakEndsAt;
          // The persisted remainder was restored without arming a level
          // timer, so preserve it until resumeFromBreak releases this pause.
          if (!restoredLevelClockSuspended) this.suspendLevelClock();
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Resumed DURING a break - re-pausing for the remaining ${Math.round(remainingMs / 1000)}s`
          );
          for (const engine of this.tableEngines.values()) {
            try {
              engine.pauseAfterHand(remainingMs + TournamentManagerBase.LAST_HAND_GRACE_MS, {
                beforeNextHand: true,
                untilResumed: true,
              });
            } catch (err) {
              reportError(err, 'TournamentManagerBase.resume_rebreak_pause');
            }
          }
          const rebreakTimer = this.setLifecycleTimeout(() => {
            return this.resumeFromBreak();
          }, remainingMs);
          // Never hold the process open for the tail of a break, the same rule
          // every other timer in this file follows.
          if (typeof (rebreakTimer as any)?.unref === 'function') {
            (rebreakTimer as any).unref();
          }
        } else {
          // The break already expired while we were down — clear the flag so
          // the lobby does not show a phantom break. This is also what heals
          // a row stranded by the two defects described above.
          await this.resumeFromBreak();
          this.assertLifecycleCurrent(lifecycle);
          /**
           * ADOPTION IS NOT THE ONLY ATTEMPT (2026-09-20).
           *
           * resumeFromBreak has several honest reasons to decline: the
           * platform is still frozen, another release is in flight, the
           * durable write did not land. Every one of them is temporary, and
           * each leaves this event exactly as it was found — on a break that
           * expired while the engine was down, with every replacement dealer
           * held by prepareManagedTableEngineForPlay's `untilResumed` pause.
           *
           * Nothing else comes back for it. This manager keeps the lease and
           * heartbeats it for the life of the event, so discovery never
           * re-adopts and resumeLifecycle never runs again. Declining here
           * used to be permanent: measured 2026-09-18 23:12, 39 tournaments
           * and 794 players adopted on an expired break and still on it 46
           * hours later.
           *
           * So an adoption that did not get the break off keeps the bounded,
           * lifecycle-fenced retry that every other caller gets. The release
           * itself is unchanged — it still refuses while the platform is
           * frozen and still answers to its lifecycle — and a break that has
           * NOT expired never reaches this arm at all.
           */
          if (this.onBreak) this.armBreakResumeRetry(lifecycle);
        }
      }

      /* Rebuild the add-on's two non-money timers only after table engines and
         any overlapping synchronized break have been restored. Both phases
         come from the persisted window, so a deploy cannot move the break or
         grant another entitlement. A pool finalized just before the old
         process died receives a bounded, detached tail replay: no funding RPC
         is reachable from it and resume itself never waits. */
      if (this.addOnDrainPending) await this.continueFreeBuyClosingDrain(true);
      if (this.addOnPeriodTriggered && !this.addOnDrainPending) {
        const addOnStartedMs = Date.parse(String(tournament.addon_period_started_at ?? ''));
        const addOnEndsMs = Date.parse(String(tournament.addon_period_ends_at ?? ''));
        const validAddOnDeadline =
          Number.isFinite(addOnStartedMs) &&
          Number.isFinite(addOnEndsMs) &&
          addOnEndsMs > addOnStartedMs;
        if (
          !this.prizePoolFinalized &&
          tournament.add_on_available === true &&
          validAddOnDeadline
        ) {
          this.scheduleAddOnBreak(tournament.addon_period_ends_at);
        } else if (this.prizePoolFinalized && validAddOnDeadline) {
          const durablePool =
            tournament.prize_pool === null || tournament.prize_pool === undefined
              ? Number.NaN
              : Number(tournament.prize_pool);
          if (Number.isFinite(durablePool) && durablePool >= 0) {
            this.scheduleFinalizedAddOnTailReplay(durablePool);
          } else {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] Restart found a finalized add-on without a readable durable prize_pool`
              ),
              'TournamentManagerBase.addon_final_tail_resume_pool_unreadable'
            );
          }
        }
      }

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Resumed - ${this.tableEngines.size} tables, level ${this.currentLevel}`
      );
      // Tables that were already at rest publish no new pause edge; ask once.
      if (this.stageEndPause) this.advanceStageEndBarrier();
    } catch (err) {
      if (
        err instanceof TournamentLifecycleAbortedError ||
        !this.lifecycleEpoch.isCurrent(lifecycle)
      ) {
        return;
      }
      reportError(err, `Tournament.${this.tournamentId.slice(0, 8)}.resume_failed`);
      this.running = false;
      this.unregisterEliminationScheduler();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  MULTI-DAY (R5 engine, 2026-09-24). MULTI-DAY-DESIGN.md sections 3-6.
  //  Every method below is a no-op unless `multiDayPlan` is `active`.
  // ═══════════════════════════════════════════════════════════════════════

  /**
   * Ask once per adoption whether this event is a live multi-day plan. A
   * format the seal refuses costs nothing: no request is made.
   */
  protected async loadMultiDayPlan(
    tournament: unknown,
    lifecycle: TournamentLifecycleToken
  ): Promise<void> {
    if (!mayCarryMultiDayPlan(tournament)) {
      this.multiDayPlan = { kind: 'none' };
      return;
    }
    const plan = await readMultiDayStagePlan(this.tournamentId);
    this.assertLifecycleCurrent(lifecycle);
    this.multiDayPlan = plan;
    if (plan.kind === 'unknown') this.reportUnknownMultiDayPlan(plan.error);
  }

  private reportUnknownMultiDayPlan(error: unknown): void {
    if (this.multiDayPlanUnknownReported) return;
    this.multiDayPlanUnknownReported = true;
    reportError(error, 'Tournament.multi_day_plan_unreadable', { tournamentId: this.tournamentId });
  }

  /** Adoption: a stage the database already says is ending holds this manager. */
  private rearmStageEndPauseFromPlan(): void {
    const plan = this.multiDayPlan;
    if (!plan || plan.kind !== 'active') return;
    const stage = runningStage(plan.stages);
    if (!stage || stage.state !== 'day_ending' || stage.endAfterLevel === null) return;
    this.stageEndPause = { stageNo: stage.stageNo, endedLevel: stage.endAfterLevel };
    console.log(
      `[Tournament:${this.tournamentId.slice(0, 8)}] Adopted DURING day ${stage.stageNo}'s end - tables stay held for the bag`
    );
  }

  /**
   * Called by advanceBlindLevel before it builds a publication. `publish`
   * means carry on exactly as before; `ended` means the day-end intent is
   * committed and the stage-end pause holds the event; `hold` means the level
   * is owed but cannot be decided yet (recheck on the stalled-level cadence);
   * `blocked` means a refusal only a fix can clear (reported, nothing armed).
   */
  private async endStageInsteadOfPublishing(
    endingLevel: number,
    lifecycle: TournamentLifecycleToken | null
  ): Promise<'publish' | 'ended' | 'hold' | 'blocked'> {
    let plan = this.multiDayPlan;
    if (!plan || plan.kind === 'none') return 'publish';
    if (plan.kind === 'unknown') {
      plan = await readMultiDayStagePlan(this.tournamentId);
      if (!this.lifecycleIsCurrent(lifecycle)) return 'blocked';
      this.multiDayPlan = plan;
      if (plan.kind === 'none') return 'publish';
      if (plan.kind === 'unknown') {
        this.reportUnknownMultiDayPlan(plan.error);
        return 'hold';
      }
    }
    const current = runningStage(plan.stages);
    if (current?.state === 'day_ending' && current.endAfterLevel !== null) {
      // The intent is already durable; only the pause was missing.
      this.armStageEndPause(current.stageNo, current.endAfterLevel);
      return 'ended';
    }
    const stage = stageEndingAtLevel(plan.stages, endingLevel);
    if (!stage) return 'publish';
    const generation = this.getTournamentLeaseGeneration();
    if (!generation) return 'hold';

    const outcome = await beginStageEnd(this.tournamentId, generation, stage.stageNo, endingLevel);
    if (!this.lifecycleIsCurrent(lifecycle)) return 'blocked';
    if (outcome.kind === 'ok') {
      stage.state = 'day_ending';
      this.armStageEndPause(stage.stageNo, endingLevel);
      return 'ended';
    }
    if (outcome.kind === 'unknown') {
      // The intent may have committed. The same call replays its receipt.
      reportError(outcome.error, 'Tournament.multi_day_day_end_unacknowledged', {
        tournamentId: this.tournamentId,
        stageNo: stage.stageNo,
      });
      return 'hold';
    }
    if (outcome.kind === 'refused' && outcome.reason === 'capability_unavailable') {
      // The capability was withdrawn: the engine reads that as "no multi-day"
      // and the database refuses every stage door, so the event plays on.
      this.multiDayPlan = { kind: 'none' };
      return 'publish';
    }
    if (outcome.kind === 'refused' && outcome.reason === 'lease_lost') {
      this.standDownForDatabaseFence();
      return 'blocked';
    }
    this.reportStageRefusal('day_end', outcome, stage.stageNo);
    return 'blocked';
  }

  private reportStageRefusal(step: string, outcome: StageRpcOutcome, stageNo: number): void {
    if (step === 'day_end') {
      if (this.stageEndRefusalReported) return;
      this.stageEndRefusalReported = true;
    }
    const reason =
      outcome.kind === 'refused' ? outcome.reason : outcome.kind === 'ok' ? 'ok' : outcome.kind;
    reportError(
      new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] multi-day ${step} for stage ${stageNo} ` +
          `was refused (${reason}); holding until its cause is fixed`
      ),
      `Tournament.multi_day_${step}_refused`,
      {
        tournamentId: this.tournamentId,
        stageNo,
        reason,
        detail: outcome.kind === 'refused' ? outcome.data : undefined,
      }
    );
  }

  /** Take the pause: no table deals past the hand it is playing. */
  private armStageEndPause(stageNo: number, endedLevel: number): void {
    const alreadyArmed = !!this.stageEndPause;
    this.stageEndPause = { stageNo, endedLevel };
    if (this.blindTimer) {
      this.clearLifecycleTimeout(this.blindTimer);
      this.blindTimer = null;
    }
    if (this.blindStartTimer) {
      this.clearLifecycleTimeout(this.blindStartTimer);
      this.blindStartTimer = null;
    }
    for (const engine of this.tableEngines.values()) {
      try {
        engine.pauseAfterHand(TournamentManagerBase.MAX_HEALTHY_PAUSE_MS, {
          beforeNextHand: true,
          untilResumed: true,
        });
      } catch (err) {
        reportError(err, 'TournamentManagerBase.stage_end_pause_engine');
      }
    }
    if (!alreadyArmed) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] DAY ${stageNo} ENDING after level ${endedLevel} - the hands in play finish, then the field is bagged`
      );
      void this.broadcast('stage_day_ending', { stageNo, level: endedLevel });
    }
    this.advanceStageEndBarrier();
  }

  /**
   * The stage-end barrier. Driven by edges only: a table parking, the pause
   * being armed, an elimination sweep finishing, the maintenance thaw. Every
   * table must be at rest with no cards in the air and no recovery pending,
   * and the platform must not be frozen, before the bag is asked.
   */
  protected advanceStageEndBarrier(): void {
    const pause = this.stageEndPause;
    if (
      !pause ||
      !this.running ||
      this.stageBagInFlight ||
      this.stageBagCommitted ||
      this.stageBagHeldReason !== null ||
      this.isProcessingEliminations ||
      this.tableEngineRecoveryAttempts.size > 0 ||
      !this.areAllTablesParked()
    )
      return;
    if (isMaintenanceFrozen()) {
      this.waitForThawThenAdvanceStageEnd();
      return;
    }
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle) return;
    this.stageBagInFlight = true;
    void this.trackLifecycleJob(this.attemptStageBag(lifecycle, pause.stageNo))
      .catch((error) =>
        reportError(error, 'Tournament.multi_day_bag_attempt_failed', {
          tournamentId: this.tournamentId,
        })
      )
      .finally(() => {
        this.stageBagInFlight = false;
        if (this.stageBagAskAgainWhenSettled) {
          this.stageBagAskAgainWhenSettled = false;
          this.advanceStageEndBarrier();
        }
      });
  }

  /** One subscription; the thaw edge re-drives the barrier exactly once. */
  private waitForThawThenAdvanceStageEnd(): void {
    if (this.stageThawUnsubscribe) return;
    this.stageThawUnsubscribe = onMaintenanceThaw(() => {
      this.stageThawUnsubscribe?.();
      this.stageThawUnsubscribe = null;
      this.stageBagFrozenRetryUsed = false;
      if (this.running) this.advanceStageEndBarrier();
    });
  }

  private async attemptStageBag(
    lifecycle: TournamentLifecycleToken,
    stageNo: number
  ): Promise<void> {
    const generation = this.getTournamentLeaseGeneration();
    if (!generation) return;
    const watermarks = await readTableWatermarks(this.tournamentId, () =>
      this.lifecycleIsCurrent(lifecycle)
    );
    if (!this.lifecycleIsCurrent(lifecycle)) return;
    if (!watermarks) {
      // Unreadable is not "no hands". Re-drive through this manager's own
      // bounded scheduler; the sweep's completion asks the barrier again.
      this.redriveStageBag('watermarks_unreadable', stageNo);
      return;
    }
    const outcome = await bagTournamentStage(this.tournamentId, generation, stageNo, watermarks);
    if (!this.lifecycleIsCurrent(lifecycle)) return;

    if (outcome.kind === 'ok') {
      this.stageBagCommitted = true;
      const facts = outcome.data;
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] DAY ${stageNo} BAGGED - ${Number(facts.players ?? 0).toLocaleString()} players, ${Number(facts.total_chips ?? 0).toLocaleString()} chips; next stage ${String(facts.next_stage_start_utc ?? 'unscheduled')}`
      );
      await this.broadcast('stage_bagged', {
        stageNo,
        nextStageNo: facts.next_stage_no ?? stageNo + 1,
        nextStageStartUtc: facts.next_stage_start_utc ?? null,
        timeZone: facts.time_zone ?? null,
        players: facts.players ?? null,
        totalChips: facts.total_chips ?? null,
      });
      // The bag closed every table and vacated every seat. This manager's
      // event is over until the next stage resumes it: release the engines
      // through the existing close path. Not awaited - stop() drains this job.
      const teardown = this.stop();
      void teardown.catch((error) =>
        reportError(error, 'Tournament.multi_day_bag_stop_failed', {
          tournamentId: this.tournamentId,
        })
      );
      return;
    }
    if (outcome.kind === 'unknown') {
      // The bag may have committed. Nothing here can tell; the durable record
      // can. Stand down so the next owner re-reads it: a BAGGED row is left
      // alone by resume, a day_ending row re-arms this pause and replays the
      // bag, whose receipt answers a committed one.
      reportError(outcome.error, 'Tournament.multi_day_bag_unacknowledged', {
        tournamentId: this.tournamentId,
        stageNo,
      });
      this.stageBagHeldReason = 'unacknowledged';
      const teardown = this.stop();
      void teardown.catch((error) =>
        reportError(error, 'Tournament.multi_day_bag_stop_failed', {
          tournamentId: this.tournamentId,
        })
      );
      return;
    }
    if (outcome.kind === 'refused') {
      switch (outcome.reason) {
        case 'platform_frozen':
          // Nothing moved. Retry after the thaw notification, never on a timer.
          if (!isMaintenanceFrozen() && !this.stageBagFrozenRetryUsed) {
            // The local freeze lifted while the request was in flight: its
            // thaw edge has already passed, so ask once more now.
            this.stageBagFrozenRetryUsed = true;
            this.stageBagAskAgainWhenSettled = true;
          } else {
            this.waitForThawThenAdvanceStageEnd();
          }
          return;
        case 'lease_lost':
          this.standDownForDatabaseFence();
          return;
        case 'hand_in_flight':
        case 'watermark_mismatch':
        case 'watermark_tables_mismatch':
        case 'felt_differs_from_accepted_hand':
        case 'roster_seat_mismatch':
        case 'stack_invalid':
        case 'unseated_registrant':
          // The felt is not at rest yet: a bust to record, a table to close,
          // a hand whose commit is still landing. The elimination sweep owns
          // all of those; its completion asks the barrier again.
          this.redriveStageBag(outcome.reason, stageNo);
          return;
        case 'field_decided':
          // One player is left: the tournament is over, not bagged. The
          // terminal path finishes it; this pause stays so nothing is dealt.
          this.stageBagHeldReason = outcome.reason;
          this.requestEliminationSweep('multi_day_field_decided');
          return;
        default:
          break;
      }
    }
    this.stageBagHeldReason = outcome.kind === 'refused' ? outcome.reason : outcome.kind;
    this.reportStageRefusal('bag', outcome, stageNo);
  }

  private redriveStageBag(reason: string, stageNo: number): void {
    this.stageBagRedrives += 1;
    // Every table may legitimately park once ahead of the sweep that records
    // its last busts, so the budget grows with the field's tables.
    const budget = TournamentManagerBase.STAGE_BAG_MAX_REDRIVES + 2 * this.tableEngines.size;
    if (this.stageBagRedrives > budget) {
      this.stageBagHeldReason = reason;
      this.reportStageRefusal('bag', { kind: 'refused', reason, data: {} }, stageNo);
      return;
    }
    this.requestEliminationSweep('multi_day_stage_end');
    this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  THE NEXT STAGE STARTS (resumeStageLifecycle)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * GameServer.discoverStageResumes admits a manager in this mode when a
   * BAGGED event's next stage is due. It claims the resume receipt, seats
   * every entitlement exactly once, completes the resume, and then carries on
   * as the event's ordinary running manager. Every step is idempotent on its
   * receipt, so a successor adopting a half-finished resume (begun with no
   * seats, partly seated, completed with the answer lost) replays it from the
   * durable record rather than repairing anything afterwards.
   */
  async resumeStage(): Promise<void> {
    if (this.f06RecoveryOwnership) throw new Error('f06_recovery_business_admission_held');
    if (this.teardownPromise) await this.teardownPromise;
    if (!this.tournamentLeaseAuthorityIsCurrent()) {
      this.expireTournamentLeaseAuthority();
      return;
    }
    if (this.lifecycleOperation) return this.lifecycleOperation;
    this.stopFenceApplied = false;
    this.shutdownDrainFenceApplied = false;
    const lifecycle = this.lifecycleEpoch.begin();
    this.running = true;
    this.armTournamentLeaseExpiryTimer();
    const operation = this.resumeStageLifecycle(lifecycle);
    this.lifecycleOperation = operation;
    try {
      await operation;
    } finally {
      if (this.lifecycleOperation === operation) this.lifecycleOperation = null;
    }
  }

  private async resumeStageLifecycle(lifecycle: TournamentLifecycleToken): Promise<void> {
    this.stageResumeInProgress = true;
    let continueAsRunning = false;
    try {
      continueAsRunning = await this.driveStageResume(lifecycle);
    } catch (err) {
      if (
        err instanceof TournamentLifecycleAbortedError ||
        !this.lifecycleEpoch.isCurrent(lifecycle)
      ) {
        return;
      }
      reportError(err, `Tournament.${this.tournamentId.slice(0, 8)}.stage_resume_failed`);
    } finally {
      this.stageResumeInProgress = false;
    }
    if (!this.lifecycleEpoch.isCurrent(lifecycle)) return;
    if (!continueAsRunning) {
      // Stand down; the resume lane re-reads the durable record next pass.
      this.running = false;
      return;
    }
    await this.resumeLifecycle(lifecycle);
  }

  /** A database freeze can precede the local flag. A bounded read also wakes on timeout. */
  private waitForStageThaw(lifecycle: TournamentLifecycleToken, recheckMs?: number): Promise<void> {
    if (recheckMs === undefined && !isMaintenanceFrozen()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let unsubscribe: (() => void) | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        unsubscribe?.();
        unsubscribe = null;
        if (timer !== undefined) clearTimeout(timer);
        lifecycle.signal.removeEventListener('abort', done);
        resolve();
      };
      unsubscribe = onMaintenanceThaw(done);
      if (recheckMs !== undefined) {
        timer = setTimeout(done, recheckMs);
        timer.unref?.();
      }
      lifecycle.signal.addEventListener('abort', done, { once: true });
      if ((recheckMs === undefined && !isMaintenanceFrozen()) || lifecycle.signal.aborted) done();
    });
  }

  /** The first level of the next stage, from this engine's own resolver. */
  protected stageFirstLevel(blindStructure: any[], index: number): StageFirstLevel | null {
    let resolved = this.resolveBlindLevel(blindStructure, index);
    // A structure break row carries no blinds; the stage opens on the blinds
    // of the next playable row, exactly as advanceBlindLevel steps over one.
    let probe = index;
    while (resolved?.isBreak && probe < blindStructure.length) {
      probe += 1;
      resolved = this.resolveBlindLevel(blindStructure, probe);
    }
    if (!resolved) return null;
    const playable = enforcePlayableBlindLevel(resolved);
    const durationMs = Math.round(this.levelDurationMs(resolved));
    return {
      index,
      small_blind: playable.smallBlind,
      big_blind: playable.bigBlind,
      ante: playable.ante,
      duration_ms: durationMs,
    };
  }

  /** true: the event is RUNNING and this manager continues as its owner. */
  private async driveStageResume(lifecycle: TournamentLifecycleToken): Promise<boolean> {
    const { data: tournament, error } = await supabase
      .from('tournaments')
      .select('*')
      .eq('id', this.tournamentId)
      .maybeSingle();
    this.assertLifecycleCurrent(lifecycle);
    if (error) throw new Error(`Stage resume read failed: ${error.message}`);
    if (!tournament || tournament.id !== this.tournamentId)
      throw new Error('Stage resume did not identify the admitted event');
    // A predecessor completed the resume: continue as the running manager.
    if (tournament.status === 'RUNNING') return true;
    if (tournament.status !== 'BAGGED' || !mayCarryMultiDayPlan(tournament)) return false;

    if (typeof tournament.blind_structure === 'string') {
      try {
        tournament.blind_structure = JSON.parse(tournament.blind_structure);
      } catch {
        tournament.blind_structure = [];
      }
    }
    if (!Array.isArray(tournament.blind_structure)) tournament.blind_structure = [];
    this.tournamentCache = tournament;
    noteTerminalFinishClub(this.tournamentId, tournament.club_id);
    this.prizePoolFinalized = tournament.prize_pool_finalized || false;
    this.tournamentEntryWindowClosed = this.prizePoolFinalized;

    const plan = await readMultiDayStagePlan(this.tournamentId);
    this.assertLifecycleCurrent(lifecycle);
    this.multiDayPlan = plan;
    if (plan.kind !== 'active') {
      if (plan.kind === 'unknown') this.reportUnknownMultiDayPlan(plan.error);
      return false;
    }
    const target = resumeTargetStage(plan.stages);
    if (!target) return false;
    if (
      target.state === 'scheduled' &&
      target.scheduledStartUtc !== null &&
      Date.parse(target.scheduledStartUtc) > Date.now()
    )
      return false;

    const nextIndex = await readNextLevelIndex(this.tournamentId, target.stageNo - 1);
    this.assertLifecycleCurrent(lifecycle);
    if (nextIndex === null) {
      reportError(
        new Error(`[Tournament:${this.tournamentId.slice(0, 8)}] bagged clock snapshot unreadable`),
        'Tournament.multi_day_snapshot_unreadable',
        { tournamentId: this.tournamentId, stageNo: target.stageNo }
      );
      return false;
    }
    const firstLevel = this.stageFirstLevel(tournament.blind_structure, nextIndex);
    if (!firstLevel) throw new Error('The next stage has no first level to open with');
    const generation = this.getTournamentLeaseGeneration();
    if (!generation) throw new Error('Stage resume requires the active tournament lease');

    // RESUME BEGIN. Nothing moves inside the freeze: wait for its end, and
    // retry a frozen refusal only after the thaw notification.
    let begun: StageRpcOutcome;
    for (;;) {
      await this.waitForStageThaw(lifecycle);
      this.assertLifecycleCurrent(lifecycle);
      begun = await beginStageResume(
        this.tournamentId,
        target.stageNo,
        nodeCrypto.randomUUID(),
        target.scheduleGeneration,
        generation,
        firstLevel
      );
      this.assertLifecycleCurrent(lifecycle);
      if (begun.kind === 'refused' && begun.reason === 'platform_frozen' && isMaintenanceFrozen())
        continue;
      break;
    }
    if (begun.kind !== 'ok') {
      if (begun.kind === 'refused' && begun.reason === 'lease_lost') {
        this.standDownForDatabaseFence();
        return false;
      }
      // not_due and schedule_generation_stale are the schedule moving; the
      // resume lane re-reads it. Anything else needs its cause fixed.
      if (
        !(
          begun.kind === 'refused' &&
          (begun.reason === 'not_due' || begun.reason === 'schedule_generation_stale')
        )
      )
        this.reportStageRefusal('resume_begin', begun, target.stageNo);
      return false;
    }
    if (begun.data.completed === true) return true;
    const resumeId = begun.data.resume_id;
    if (typeof resumeId !== 'string') throw new Error('Stage resume receipt carried no resume id');

    // SEAT ONCE, then COMPLETE. One more seating pass answers a completion
    // that finds an entitlement still unseated (a seat whose answer was lost).
    for (let pass = 0; pass < 2; pass++) {
      const seated = await this.seatStageEntitlements(
        lifecycle,
        tournament,
        target.stageNo,
        resumeId,
        generation
      );
      if (!seated) return false;
      await this.waitForStageThaw(lifecycle);
      this.assertLifecycleCurrent(lifecycle);
      const completed = await completeStageResume(this.tournamentId, resumeId, generation);
      this.assertLifecycleCurrent(lifecycle);
      if (completed.kind === 'ok') {
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] DAY ${target.stageNo} RESUMED - ${Number(completed.data.players ?? 0).toLocaleString()} players at level ${String(completed.data.current_level ?? nextIndex)}`
        );
        return true;
      }
      if (completed.kind === 'refused' && completed.reason === 'unseated_entitlements') continue;
      if (completed.kind === 'refused' && completed.reason === 'lease_lost') {
        this.standDownForDatabaseFence();
        return false;
      }
      if (completed.kind !== 'unknown')
        this.reportStageRefusal('resume_complete', completed, target.stageNo);
      else
        reportError(completed.error, 'Tournament.multi_day_resume_complete_unacknowledged', {
          tournamentId: this.tournamentId,
        });
      return false;
    }
    return false;
  }

  /**
   * Seat every active entitlement of the stage exactly once. Tables are
   * created for the whole field (humans and horses alike, one random draw),
   * a predecessor's tables and seats are adopted, and the :55 freeze is
   * waited out before every seat write.
   */
  private async seatStageEntitlements(
    lifecycle: TournamentLifecycleToken,
    tournament: any,
    stageNo: number,
    resumeId: string,
    generation: string
  ): Promise<boolean> {
    const entitlements = await readStageEntitlements(this.tournamentId, stageNo, () =>
      this.lifecycleIsCurrent(lifecycle)
    );
    this.assertLifecycleCurrent(lifecycle);
    if (!entitlements) {
      reportError(
        new Error(`[Tournament:${this.tournamentId.slice(0, 8)}] stage entitlements unreadable`),
        'Tournament.multi_day_entitlements_unreadable',
        { tournamentId: this.tournamentId, stageNo }
      );
      return false;
    }
    const active = entitlements.filter((entitlement) => entitlement.state === 'active');
    if (active.length === 0) return true;
    // No table is built and no chair is taken inside the :55 freeze.
    await this.waitForStageThaw(lifecycle);
    this.assertLifecycleCurrent(lifecycle);

    const options = (label: string) => ({
      label,
      shouldContinue: () => this.lifecycleIsCurrent(lifecycle),
    });
    const { rows: existingTables, complete: tablesComplete } = await fetchAllRows(
      (cursor, limit) => {
        let query = supabase
          .from('tables')
          .select('id, max_players, created_at')
          .eq('tournament_id', this.tournamentId)
          .in('status', ['running', 'waiting'])
          .order('id', { ascending: true })
          .limit(limit);
        if (cursor) query = query.gt('id', cursor);
        return query;
      },
      options('Tournament.stage_seating_tables')
    );
    this.assertLifecycleCurrent(lifecycle);
    if (!tablesComplete) throw new Error('Stage table inventory read incomplete');
    existingTables.sort((a, b) =>
      String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
    );
    const { rows: liveSeats, complete: seatsComplete } = await fetchAllRows((cursor, limit) => {
      let query = supabase
        .from('table_seats')
        .select(
          'id, user_id, table_id, seat_number, tables!table_seats_table_id_fkey!inner(tournament_id)'
        )
        .is('left_at', null)
        .eq('tables.tournament_id', this.tournamentId)
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    }, options('Tournament.stage_seating_seats'));
    this.assertLifecycleCurrent(lifecycle);
    if (!seatsComplete) throw new Error('Stage live-seat read incomplete');
    const occupied = new Map<string, Set<number>>();
    for (const seat of liveSeats as Array<{ table_id: string; seat_number: number }>) {
      if (!occupied.has(seat.table_id)) occupied.set(seat.table_id, new Set());
      occupied.get(seat.table_id)!.add(seat.seat_number);
    }

    const perTable = stageSeatsPerTable(tournament.table_size, tournament.game_type);
    const drawTables = (existingTables as Array<{ id: string; max_players: number | null }>).map(
      (table) => ({
        id: table.id,
        capacity: Math.max(1, Math.min(10, Number(table.max_players) || perTable)),
        occupied: occupied.get(table.id) ?? new Set<number>(),
      })
    );
    const free = drawTables.reduce(
      (sum, table) => sum + Math.max(0, table.capacity - table.occupied.size),
      0
    );
    const tablesToCreate = Math.max(
      Math.ceil(entitlements.length / perTable) - drawTables.length,
      Math.ceil(Math.max(0, active.length - free) / perTable)
    );
    const opening = tournament.blind_level_state ?? {};
    for (let i = 0; i < tablesToCreate; i++) {
      const { data: table, error } = await supabase
        .from('tables')
        .insert({
          club_id: tournament.club_id,
          tournament_id: this.tournamentId,
          name: `${tournament.name} - Day ${stageNo} Table ${drawTables.length + 1}`,
          game_type: 'tournament',
          game_variant: tournament.game_type?.toLowerCase() || 'nlh',
          stakes: `${opening.small_blind ?? 0}/${opening.big_blind ?? 0}`,
          small_blind: opening.small_blind ?? 0,
          big_blind: opening.big_blind ?? 0,
          ante: opening.ante ?? 0,
          min_buy_in: 0,
          max_buy_in: 0,
          max_players: perTable,
          current_players: 0,
          status: 'running',
          action_time_seconds: tournament.action_time_seconds || 15,
          big_blind_ante_enabled: tournament.big_blind_ante === true,
          all_in_or_fold: tournament.all_in_or_fold === true,
          allow_rabbit_hunt: tournament.allow_rabbit_hunt !== false,
        })
        .select('id')
        .maybeSingle();
      this.assertLifecycleCurrent(lifecycle);
      if (error || !table) {
        throw new Error(
          `Stage table ${drawTables.length + 1} was not created: ${error?.message || 'insert returned no row'}`
        );
      }
      drawTables.push({ id: table.id, capacity: perTable, occupied: new Set() });
    }

    const draw = drawStageSeats(
      active.map((entitlement) => entitlement.id),
      drawTables,
      secureRandomInt
    );
    if (!draw) throw new Error('The stage tables cannot hold every entitlement');
    for (const assignment of draw) {
      await this.waitForStageThaw(lifecycle);
      this.assertLifecycleCurrent(lifecycle);
      const outcome = await seatStageEntitlement(
        this.tournamentId,
        resumeId,
        generation,
        assignment.entitlementId,
        assignment.tableId,
        assignment.seatNumber
      );
      this.assertLifecycleCurrent(lifecycle);
      if (outcome.kind === 'ok') continue;
      if (outcome.kind === 'refused' && outcome.reason === 'entitlement_already_consumed') continue;
      if (outcome.kind === 'refused' && outcome.reason === 'lease_lost') {
        this.standDownForDatabaseFence();
        return false;
      }
      // A seat that is taken, an unknown answer or a refusal: stop here. The
      // durable receipt lets the next pass re-draw from what is really seated.
      if (outcome.kind === 'unknown') {
        reportError(outcome.error, 'Tournament.multi_day_seat_unacknowledged', {
          tournamentId: this.tournamentId,
          entitlementId: assignment.entitlementId,
        });
      } else {
        this.reportStageRefusal('seat', outcome, stageNo);
      }
      return false;
    }
    return true;
  }

  private applyManagerMutationFence(clearLeaseExpiry: boolean): Promise<void> | null {
    const lifecycleOperation = this.lifecycleOperation;
    // The synchronous half is the ownership fence. No asynchronous boundary
    // may occur before the generation is invalidated and every delayed
    // callback is cancelled.
    this.running = false;
    this.lifecycleEpoch.abort();
    if (clearLeaseExpiry) this.clearTournamentLeaseExpiryTimer();
    this.clearManagedTableEngineRecoveries();
    this.clearLifecycleTimers();
    if (this.blindTimer) {
      this.clearLifecycleTimeout(this.blindTimer);
      this.blindTimer = null;
    }
    this.unregisterEliminationScheduler();
    // A retired generation must not be re-armed by the next thaw.
    if (this.stageThawUnsubscribe) {
      this.stageThawUnsubscribe();
      this.stageThawUnsubscribe = null;
    }
    for (const timer of [
      this.addOnPeriodEndTimer,
      this.addOnResumeBroadcastRetryTimer,
      this.addOnBreakStartTimer,
      this.addOnBreakEndTimer,
      this.addOnFinalTailReplayTimer,
    ]) {
      if (timer) clearTimeout(timer);
    }
    this.addOnPeriodEndTimer = null;
    this.addOnResumeBroadcastRetryTimer = null;
    this.addOnBreakStartTimer = null;
    this.addOnBreakEndTimer = null;
    this.addOnFinalTailReplayTimer = null;
    this.addOnPeriodOpening = false;
    this.addOnDrainPending = false;
    this.addOnPeriodFinalizing = false;
    this.addOnBreakActive = false;
    this.addOnBreakEndsAtMs = 0;
    this.addOnBreakOwnsLevelClock = false;
    this.addOnBreakOwnsPause = false;
    this.addOnDrainHoldsLevelClock = false;
    this.addOnResumeBroadcastRetryAttempts = 0;
    this.addOnFinalTailReplayAttempts = 0;
    // Cleanup hand-for-hand sync
    this.stopHandForHandSync();
    if (this.handForHandRePauseTimer) {
      this.clearLifecycleTimeout(this.handForHandRePauseTimer);
      this.handForHandRePauseTimer = null;
    }
    return lifecycleOperation;
  }

  /**
   * Revoke manager callbacks without revoking the exact tournament authority
   * still needed by hands already in progress. GameServer keeps heartbeating
   * this generation and its child engines until all tables park between hands.
   */
  beginServerShutdownDrain(): void {
    if (this.teardownPromise || this.stopFenceApplied || this.shutdownDrainFenceApplied) return;
    this.shutdownDrainFenceApplied = true;
    // The lifecycle operation this fence returns is awaited by whoever started it.
    void this.applyManagerMutationFence(false);
  }

  private tournamentAbortBoundary: TournamentAbortBoundary | null = null;

  /**
   * AN OPERATOR CLOSURE IS SERVED BY A MANAGER THAT DEALS NOTHING (2026-11-05).
   *
   * Nine events the owner ordered closed sat RUNNING for days because every
   * generation that adopted them rebuilt them as playing events: it replayed
   * an unfinished original hand that the stop request no longer lets finish,
   * asked the abandoned-generation door (refused, HAND_CONTINUATION_UNSETTLED),
   * retried admission on a backoff, was watchdog-killed after ten minutes and
   * handed the event to the next generation - and a closed Diamond arena
   * retired its tables outright. A manager in that loop never shows the
   * quiet, fully matched graph acknowledgeTournamentAbortBoundary insists on,
   * so the closure answered original_graph_not_ready (or threw, 503) forever.
   *
   * GameServer adopts such an event here instead of through resume(): no
   * dealer, timer, sweep, break or seat move is ever started, and the manager
   * is born behind the same shutdown-drain fence the closure applies, so it
   * keeps its heartbeated lease while every required table is certified
   * absent from durable state and the unfinished hand is cancelled through
   * the existing equal-share door. It is entered only on the operator's own
   * explicit closure request, never by a sweep.
   */
  private operatorClosureHoldOperation: string | null = null;

  holdForOperatorClosure(operationId: string): void {
    if (
      !operationId ||
      this.running ||
      this.lifecycleOperation !== null ||
      this.tableEngines.size !== 0 ||
      this.teardownPromise ||
      this.stopFenceApplied ||
      this.shutdownDrainFenceApplied ||
      this.f06RecoveryOwnership ||
      this.tournamentAbortBoundary !== null ||
      !this.tournamentLeaseAuthorityIsCurrent()
    )
      throw new Error('operator_closure_hold_refused');
    this.operatorClosureHoldOperation = operationId;
    this.armTournamentLeaseExpiryTimer();
    this.beginServerShutdownDrain();
  }

  /** The explicit closure operation this generation was adopted to serve, or null. */
  heldForOperatorClosure(): string | null {
    return this.teardownPromise ? null : this.operatorClosureHoldOperation;
  }
  private tournamentAbortRetirementReleased = false;
  private tournamentOriginalRecoveryPreparation: {
    operationId: string;
    nonce: string;
    generation: string;
  } | null = null;

  /** Explicit operator preflight only: fence abort actuation, never hand play.
   * A prepared receipt is NOT a custody, release or financial certificate.
   * No shutdown fence is lifted and no cached abort coordinator is resurrected.
   */
  prepareTournamentOriginalRecovery(operationId: string, nonce: string) {
    const generation = this.getTournamentLeaseGeneration();
    if (
      !generation ||
      !this.hasCurrentTournamentLeaseAuthority() ||
      this.tournamentAbortBoundary !== null ||
      this.tournamentAbortRetirementReleased ||
      this.stopFenceApplied ||
      this.shutdownDrainFenceApplied ||
      this.teardownPromise ||
      this.tableEngines.size === 0
    )
      throw new Error('original_recovery_current_unfenced_owner_required');
    const prior = this.tournamentOriginalRecoveryPreparation;
    if (
      prior &&
      (prior.operationId !== operationId ||
        prior.nonce !== nonce ||
        prior.generation !== generation)
    )
      throw new Error('original_recovery_preparation_identity_reused');
    this.tournamentOriginalRecoveryPreparation = prior ?? { operationId, nonce, generation };
    return {
      state: 'prepared',
      operation_id: operationId,
      tournament_id: this.tournamentId,
      nonce,
      current_generation: generation,
      abort_fenced: true,
      custody_certified: false,
      disposition_committed: false,
    };
  }

  readTournamentOriginalRecoveryPreparation(operationId: string, nonce: string) {
    const prior = this.tournamentOriginalRecoveryPreparation;
    if (
      !prior ||
      prior.operationId !== operationId ||
      prior.nonce !== nonce ||
      prior.generation !== this.getTournamentLeaseGeneration() ||
      !this.hasCurrentTournamentLeaseAuthority()
    )
      throw new Error('original_recovery_preparation_not_current');
    return {
      state: 'prepared',
      operation_id: operationId,
      tournament_id: this.tournamentId,
      nonce,
      current_generation: prior.generation,
      abort_fenced: true,
      custody_certified: false,
      disposition_committed: false,
    };
  }

  tournamentAbortActuationAllowed(): boolean {
    return this.tournamentOriginalRecoveryPreparation === null;
  }

  retainsTournamentAbortBoundary(): boolean {
    return (
      this.tournamentAbortBoundary !== null &&
      !this.tournamentAbortRetirementReleased &&
      this.hasCurrentTournamentLeaseAuthority() &&
      !this.stopFenceApplied
    );
  }

  releaseTournamentAbortBoundary(operationId: string): void {
    if (this.tournamentAbortBoundary?.request.operation_id !== operationId)
      throw new Error('tournament_abort_operation_mismatch');
    this.tournamentAbortRetirementReleased = true;
  }

  /** Every strong reference must name one exact original object, including
   * diagnostics and retained qualifier sources that may shadow a live UUID.
   * Child managers add their own source registries below this boundary.
   */
  protected tournamentAbortSourcesMatch(
    expected: readonly (readonly [string, ServerTableEngine])[],
    absent: ReadonlySet<string> = new Set()
  ): boolean {
    const byId = new Map(expected);
    for (const map of [
      this.tableEngines,
      this.stoppedDiagnosticOriginals,
      this.satelliteQualifierEngines,
    ])
      for (const [id, engine] of map) if (byId.get(id) !== engine) return false;
    if (this.drainedF06Originals)
      for (const [id, engine] of this.drainedF06Originals)
        if (byId.get(id) !== engine) return false;
    for (const [id, engine] of this.tableEngineRecoveryExpected)
      if (engine === null ? !absent.has(id) : byId.get(id) !== engine) return false;
    return true;
  }

  protected tournamentAbortBusinessTailsDrained(): boolean {
    return !this.isProcessingEliminations && !this.boundaryBalanceInFlight;
  }

  protected joinTournamentAbortOwnedTails(): Promise<void> {
    return Promise.resolve();
  }

  protected tournamentAbortOwnedTailIdentity(): unknown {
    return null;
  }

  /** Join only already owned promises, including writers admitted by another
   * accepted writer while it finishes. No timer, sweep or retry is started.
   */
  private async joinTournamentAbortManagerTails(includeStoppedRuns: boolean): Promise<void> {
    for (;;) {
      await this.joinTournamentAbortOwnedTails();
      if (this.lifecycleOperation) await this.lifecycleOperation;
      await this.drainTableEngineStartJobs();
      if (includeStoppedRuns) await this.drainTableEngineRunJobs();
      await this.drainLifecycleJobs();
      await this.drainEliminationSchedulerJobs();
      const owned = this.tournamentAbortOwnedTailIdentity();
      await this.joinTournamentAbortOwnedTails();
      if (
        owned === this.tournamentAbortOwnedTailIdentity() &&
        this.lifecycleOperation === null &&
        this.tableEngineStartJobs.size === 0 &&
        this.lifecycleJobs.size === 0 &&
        this.eliminationSchedulerJobs.size === 0 &&
        (!includeStoppedRuns || this.tableEngineRunJobs.size === 0)
      )
        return;
    }
  }

  /** Called only by the explicit, persisted operator request, outside any
   * dealer/manager callback. Retain this owner and its originals on UNKNOWN.
   */
  async acknowledgeTournamentAbortBoundary(request: AbortBoundaryRequest): Promise<unknown> {
    if (
      request.tournament_id !== this.tournamentId ||
      request.current_generation !== this.tournamentLeaseGeneration
    )
      throw new Error('tournament_abort_owner_mismatch');
    if (!this.tournamentAbortActuationAllowed())
      throw new Error('operator_abort_withdrawn_for_original_recovery');
    await this.joinTournamentAbortOwnedTails();
    if (!this.tournamentAbortActuationAllowed())
      throw new Error('operator_abort_withdrawn_for_original_recovery');
    const tailIdentity = this.tournamentAbortOwnedTailIdentity();
    const { data: fresh, error: readError } = await supabase.rpc(
      'fn_ca_tournament_abort_stop_state',
      {
        p_operation_id: request.operation_id,
        p_tournament_id: this.tournamentId,
      }
    );
    if (
      readError ||
      fresh?.ok !== true ||
      fresh.operation_id !== request.operation_id ||
      fresh.tournament_id !== this.tournamentId ||
      !Array.isArray(fresh.tables)
    )
      throw new Error('tournament_abort_request_read_unknown');
    // Read canonical disposition before even an old cached coordinator runs.
    if (fresh.state === 'recovery' || !this.tournamentAbortActuationAllowed())
      throw new Error('operator_abort_withdrawn_for_original_recovery');
    if (
      fresh.current_generation !== request.current_generation ||
      !isDeepStrictEqual(
        fresh.tables.map((table: AbortBoundaryRequest['tables'][number]) => [
          table.table_id,
          table.lifecycle,
          table.required,
        ]),
        request.tables.map((table) => [table.table_id, table.lifecycle, table.required])
      ) ||
      tailIdentity !== this.tournamentAbortOwnedTailIdentity()
    )
      return {
        state: 'pending',
        operation_id: request.operation_id,
        tournament_id: this.tournamentId,
        reason: 'original_graph_changed_before_capture',
      };
    // Concurrent requests may have joined the same physical preflight.
    const concurrent = this.tournamentAbortBoundary as TournamentAbortBoundary | null;
    if (concurrent) {
      if (
        concurrent.request.operation_id !== request.operation_id ||
        concurrent.request.closureMode !== request.closureMode
      )
        throw new Error('tournament_abort_operation_already_owned');
      return concurrent.run(true);
    }
    const originals = [...this.tableEngines.entries()];
    const required = request.tables.filter((table) => table.required);
    const absent = new Set(
      required
        .filter((table) => !this.tableEngines.has(table.table_id))
        .map((table) => table.table_id)
    );
    const absenceCurrent = () =>
      [...absent].every((id) =>
        this.gameServer.canCertifyTournamentTableAbsent(this.tournamentId, this, id)
      );
    // No physical side effect or original-roster capture precedes a complete
    // graph. An accepted table move/start may still publish its original
    // outcome; the same durable request can observe that outcome afterward.
    // Every refusing condition is named, so an operator reading a pending
    // answer is told which part of the graph is not ready.
    const blockedBy = [
      this.lifecycleOperation !== null && 'lifecycle_operation',
      this.tableEngineStartJobs.size !== 0 && 'table_start_jobs',
      !this.tournamentAbortBusinessTailsDrained() && 'business_tails',
      !this.tournamentAbortSourcesMatch(originals, absent) && 'source_registries',
      required.length === 0 && 'no_required_tables',
      (required.length !== originals.length + absent.size ||
        originals.some(([id]) => !required.some((table) => table.table_id === id))) &&
        'table_coverage',
      !absenceCurrent() && 'absence_uncertified',
      required.some(
        (table) =>
          absent.has(table.table_id) &&
          (!Number.isSafeInteger(table.durable_hand_number) || table.durable_hand_number! < 0)
      ) && 'absent_hand_number',
    ].filter((reason): reason is string => typeof reason === 'string');
    if (blockedBy.length > 0)
      return Promise.resolve({
        state: 'pending',
        operation_id: request.operation_id,
        tournament_id: this.tournamentId,
        reason: 'original_graph_not_ready',
        blocked_by: blockedBy,
      });
    const current = () =>
      this.hasCurrentTournamentLeaseAuthority() &&
      this.tournamentAbortActuationAllowed() &&
      !this.stopFenceApplied &&
      this.tournamentAbortSourcesMatch(originals, absent) &&
      absenceCurrent() &&
      this.tableEngines.size === originals.length &&
      originals.every(
        ([id, engine]) =>
          this.tableEngines.get(id) === engine && !this.tableEngineRecoveries.has(engine)
      );
    this.tournamentAbortBoundary = new TournamentAbortBoundary(request, originals, {
      current,
      joinManagerTails: () => this.joinTournamentAbortManagerTails(false),
      joinRetiredManagerTails: () => this.joinTournamentAbortManagerTails(true),
      managerReadyToFence: () => this.tournamentAbortBusinessTailsDrained(),
      captureAbsentTable: (table) => {
        if (
          !absent.has(table.table_id) ||
          !current() ||
          !this.shutdownDrainFenceApplied ||
          this.running ||
          this.lifecycleOperation !== null ||
          this.tableEngineStartJobs.size !== 0 ||
          this.tableEngineRunJobs.size !== 0 ||
          this.lifecycleJobs.size !== 0 ||
          this.eliminationSchedulerJobs.size !== 0 ||
          this.lifecycleTimeouts.size !== 0 ||
          this.lifecycleIntervals.size !== 0 ||
          !this.tournamentAbortBusinessTailsDrained() ||
          this.seatMoveQuarantineRefusal() !== null
        )
          return null;
        return {
          lifecycle: table.lifecycle,
          hand_number: table.durable_hand_number!,
          engine_id: null,
          allocation_epoch: null,
        };
      },
      fenceManager: () => this.beginServerShutdownDrain(),
      managerDrained: () =>
        this.tournamentAbortBusinessTailsDrained() &&
        this.shutdownDrainFenceApplied &&
        !this.running &&
        this.lifecycleOperation === null &&
        this.lifecycleJobs.size === 0 &&
        this.tableEngineStartJobs.size === 0 &&
        this.eliminationSchedulerJobs.size === 0 &&
        this.lifecycleTimeouts.size === 0 &&
        this.lifecycleIntervals.size === 0 &&
        this.seatMoveQuarantineRefusal() === null,
      prepareAcknowledgement: async (tableId, handNumber, evidence) => {
        if (request.closureMode === undefined) return;
        const stopped = await supabase.rpc('fn_ca_tournament_abort_stop_state', {
          p_operation_id: request.operation_id,
          p_tournament_id: this.tournamentId,
        });
        if (
          stopped.error ||
          stopped.data?.ok !== true ||
          stopped.data.operation_id !== request.operation_id ||
          stopped.data.tournament_id !== this.tournamentId ||
          stopped.data.current_generation !== request.current_generation ||
          stopped.data.state === 'recovery' ||
          stopped.data.state === 'settled' ||
          !Array.isArray(stopped.data.tables) ||
          !current()
        )
          throw new Error('tournament_abort_stopped_review_unknown');
        const table = (stopped.data.tables as AbortBoundaryRequest['tables']).find(
          (table) => table.table_id === tableId
        );
        if (
          !table ||
          table.lifecycle !== evidence.lifecycle ||
          table.durable_hand_number !== handNumber
        )
          throw new Error('tournament_abort_stopped_hand_changed');
        if (table.cancellable_permit_id) {
          if (!table.cancellable_hand_hash || !current())
            throw new Error('tournament_abort_hand_review_unknown');
          const cancelled = await throughCancellationLane(() =>
            supabase.rpc('fn_ca_cancel_tournament_abort_unsettled_hand', {
              p_operation_id: request.operation_id,
              p_tournament_id: this.tournamentId,
              p_table_id: tableId,
              p_generation: request.current_generation,
              p_permit_id: table.cancellable_permit_id,
              p_expected_hash: table.cancellable_hand_hash,
              p_evidence: evidence,
            })
          );
          if (
            cancelled.error ||
            cancelled.data?.ok !== true ||
            cancelled.data?.outcome !== 'aborted_unsettled'
          )
            throw new Error('tournament_abort_hand_disposition_unknown');
          if (!current()) throw new Error('tournament_abort_owner_changed_after_disposition');
        }
      },
      acknowledge: async (tableId, handNumber, evidence) => {
        const { data, error } = await throughCancellationLane(() =>
          supabase.rpc('fn_ca_ack_tournament_abort_boundary', {
            p_operation_id: request.operation_id,
            p_tournament_id: this.tournamentId,
            p_table_id: tableId,
            p_lease_generation: request.current_generation,
            p_hand_number: handNumber,
            p_evidence: evidence,
          })
        );
        if (error || data?.ok !== true) throw new Error('tournament_abort_ack_unknown_or_refused');
        return data;
      },
    });
    return this.tournamentAbortBoundary.run();
  }

  /** Final shutdown fence, applied only after the between-hands drain. */
  fenceForServerShutdown(): void {
    if (this.teardownPromise) return;
    // The lifecycle operation this fence returns is awaited by whoever started it.
    void this.applyStopFence();
  }

  private applyStopFence(): Promise<void> | null {
    const lifecycleOperation = this.lifecycleOperation;
    if (this.stopFenceApplied) return lifecycleOperation;
    this.stopFenceApplied = true;
    this.f06RecoveryOwnership = false;
    this.publishHandForHandPresentation();
    this.unregisterDatabaseFenceHandler?.();
    this.unregisterDatabaseFenceHandler = null;
    return this.applyManagerMutationFence(true);
  }

  /**
   * The stop fence is applied and no teardown of this generation is still
   * running: the last stop settled (and, when the manager is still registered,
   * it rejected). Every engine stop it awaited has settled with it. The
   * repeated-failure self-repair reads this so it never evicts a manager whose
   * writers might still be joining (TournamentManagerOwnership).
   */
  hasSettledStop(): boolean {
    return this.stopFenceApplied && this.teardownPromise === null;
  }

  stop(): Promise<void> {
    if (this.teardownPromise) return this.teardownPromise;

    this.recordManagerDiagnostic('stop_initiated', {
      proofDeadlineMonotonicMs: this.tournamentLeaseProofDeadlineMonotonicMs,
    });
    if (!this.stoppedDiagnosticOriginalsCaptured) {
      this.stoppedDiagnosticOriginalsCaptured = true;
      this.stoppedDiagnosticOriginalCount = this.tableEngines.size;
      for (const [tableId, engine] of boundedDiagnosticEntries(this.tableEngines.entries(), 32)) {
        this.stoppedDiagnosticOriginals.set(tableId, engine);
      }
    }
    const lifecycleOperation = this.applyStopFence();
    const teardown = (async () => {
      // Initiate every current engine stop before awaiting lifecycle startup.
      // A start may be waiting indefinitely for players (or still loading its
      // first row); stop synchronously settles ready=false and releases that
      // wait. Awaiting lifecycleOperation first formed a dependency cycle in
      // which neither side could ever complete.
      const enginesAtFence = [...this.tableEngines.values()];
      // Observe rejections NOW, before any scheduler/startup drain can wait.
      // A table may reject quickly after a failed settlement. Delaying this
      // attachment until after the drains raised a process-wide unhandled
      // rejection even though the manager later inspected that same failure.
      const initialEngineStops = Promise.allSettled(enginesAtFence.map((engine) => engine.stop()));

      // Unregister aborts the scheduler signal synchronously. Keep this manager
      // quarantined until the physical promise actually unwinds; otherwise a
      // replacement can mutate the same tournament while an old Supabase await
      // is still returning. Finishing code initiates stop without awaiting it
      // when it is itself inside this set, avoiding a self-deadlock.
      await this.drainEliminationSchedulerJobs();

      // The engine-ready edge above lets an in-flight start/resume observe the
      // aborted token and unwind. No late engine can survive the final snapshot
      // below: every lifecycle-owned continuation is drained first.
      if (lifecycleOperation) await lifecycleOperation.catch(() => undefined);

      // Timer callbacks and recovery operations already in flight are part of
      // this generation too. Drain them to a fixed point, then stop the final
      // engine snapshot (which also covers a candidate created before a stale
      // continuation observed the abort).
      await this.drainLifecycleJobs();
      this.clearLifecycleTimers();

      const engines = [...this.tableEngines.entries()];
      const stopResults = await Promise.allSettled(engines.map(([, engine]) => engine.stop()));
      await initialEngineStops;
      await this.drainTableEngineRunJobs();
      this.recordManagerDiagnostic('owned_work_joined');
      // A fulfilled engine stop is the positive terminal-teardown certificate.
      // Cleanup failures that merely released process ownership do not qualify.
      this.drainedF06Originals = stopResults.every((result) => result.status === 'fulfilled')
        ? Object.freeze(engines.map(([id, engine]) => Object.freeze([id, engine] as const)))
        : null;
      /* WRITE THE BANK DOWN BEFORE ASKING WHETHER IT IS RETAINED (2026-09-26).
         A stopped engine that holds a frozen time bank not yet on disk made
         this stop fail "retained time-bank custody" - 134,904 times in the
         sixteen minutes before the 08:55Z restart - and the only other place
         that bank gets written is the next break's announcement, up to an
         hour away. Each engine now writes its own custody first, at the
         process root and through the guarded database function, so the check
         below reads a bank that is on disk rather than one that is waiting.
         A refused or unknown write records nothing, and the check still
         refuses exactly as it did. */
      await Promise.allSettled(
        engines.map(([, engine]) =>
          Promise.resolve().then(() => engine.persistStoppedTimeBankCustody?.())
        )
      );
      const stopFailures: unknown[] = [];
      for (let i = 0; i < engines.length; i++) {
        const [tableId, engine] = engines[i];
        const result = stopResults[i];
        if (engine.hasUnretiredStoppedTimeBankCustody?.()) {
          stopFailures.push(new Error(`Tournament table ${tableId} retained time-bank custody`));
          continue;
        }
        if (result.status === 'rejected') {
          if (!engine.hasReleasedProcessOwnership()) {
            stopFailures.push(result.reason);
            continue;
          }
          reportError(result.reason, 'Tournament.table_engine_stop_cleanup_failed', { tableId });
        }
      }
      try {
        if (!(await this.resolveTournamentSeatMoveQuarantine(null, null))) {
          /* THE UUID THAT WAS NOT THERE (2026-09-25). This error read
             `retained an unresolved seat-move UUID` for every refusal of the
             manager-shutdown certificate, including the two that are not a
             UUID at all. On release 778075b4 it fired 5,678 times in
             twenty-five minutes across thirteen tournaments while
             `Tournament.atomic_move_refused_or_unknown` - the ONLY event that
             can put a UUID in the pending set - had not fired once in the
             whole retained log. Nobody could tell, from the log, that there
             was no move. The certificate names its clause now and this
             reports that name. */
          stopFailures.push(
            new Error(
              `Tournament ${this.tournamentId} refused its seat-move release certificate: ` +
                `${this.seatMoveQuarantineRefusal() ?? 'refusal_unnamed'}`
            )
          );
        }
      } catch (error) {
        stopFailures.push(error);
      }
      if (stopFailures.length > 0) {
        throw new AggregateError(
          stopFailures,
          `Tournament ${this.tournamentId} failed to stop ${stopFailures.length} table engine(s)`
        );
      }

      // Release both registries only after every accepted move has a verified
      // receipt. A failed shutdown remains the owner and keeps its DB lease.
      for (const [tableId, engine] of engines) {
        if (engine.hasUnretiredStoppedTimeBankCustody?.())
          throw new Error(`Tournament table ${tableId} retained time-bank custody`);
        this.gameServer.unregisterTournamentTableEngine(tableId, engine);
        if (this.tableEngines.get(tableId) === engine) this.tableEngines.delete(tableId);
      }

      if (this.broadcastChannel) {
        const channel = this.broadcastChannel;
        this.broadcastChannel = null;
        this.broadcastReady = false;
        try {
          await Promise.resolve(channel.unsubscribe());
        } catch {
          /* a failed channel release cannot resurrect a stopped manager */
        }
      }
    })();
    void teardown
      .then(
        () => this.recordManagerDiagnostic('stop_completed'),
        () => this.recordManagerDiagnostic('stop_failed')
      )
      .catch((error) => reportError(error, 'Tournament.stop_diagnostic_failed'));
    const trackedTeardown = teardown.finally(() => {
      if (this.teardownPromise === trackedTeardown) this.teardownPromise = null;
    });
    this.teardownPromise = trackedTeardown;
    return trackedTeardown;
  }

  /**
   * Apply the synchronous manager mutation fence and await every engine stop.
   * An unknown financial commit outcome must leave no dealer able to advance
   * state while operators or the durable resolver establish the result.
   */
  protected async stopAndWait(): Promise<void> {
    const enginesAtCall = [...this.tableEngines.entries()];
    try {
      await this.stop();
    } catch (error) {
      reportError(error, 'Tournament.manager_engine_stop_failed');

      // A released process scheduler is not enough when the manager still owns
      // an ambiguous seat-move UUID. Re-attempt exact receipt replay after the
      // stop drain; if it remains unresolved, retain both registries and let the
      // caller fail closed. This prevents terminal closeout from bypassing the
      // same quarantine enforced by ordinary engine recovery.
      let moveQuarantineResolved = false;
      try {
        moveQuarantineResolved = await this.resolveTournamentSeatMoveQuarantine(null, null);
      } catch (quarantineError) {
        reportError(quarantineError, 'Tournament.manager_seat_move_quarantine_unresolved');
      }
      if (!moveQuarantineResolved) throw error;

      // A partially initialized recovery harness or a failure in the manager
      // teardown prelude must not prevent physical engine stops. Retry the
      // exact snapshot independently and release only engines that stopped or
      // can prove they already surrendered process ownership.
      const results = await Promise.allSettled(
        enginesAtCall.map(([, engine]) => Promise.resolve().then(() => engine.stop()))
      );
      for (let index = 0; index < enginesAtCall.length; index++) {
        const [tableId, engine] = enginesAtCall[index];
        const result = results[index];
        if (engine.hasUnretiredStoppedTimeBankCustody?.()) throw error;
        const ownershipReleased =
          typeof engine.hasReleasedProcessOwnership !== 'function' ||
          engine.hasReleasedProcessOwnership();
        if (result.status === 'rejected' && !ownershipReleased) {
          reportError(result.reason, 'Tournament.manager_engine_stop_failed');
          continue;
        }
        if (result.status === 'rejected') {
          reportError(result.reason, 'Tournament.table_engine_stop_cleanup_failed', { tableId });
        }
        this.gameServer?.unregisterTournamentTableEngine?.(tableId, engine);
        if (this.tableEngines.get(tableId) === engine) this.tableEngines.delete(tableId);
      }
    }
  }

  /**
   * Fence an ambiguous terminal result from inside scheduler-owned work.
   *
   * `stop()` synchronously applies the manager mutation fence, unregisters the
   * scheduler, and starts every dealer stop before it reaches its first await.
   * The returned teardown deliberately is not awaited here: manager teardown
   * drains the very scheduler job that reports an ambiguous terminal result,
   * so awaiting it from that job would make each promise wait for the other.
   * The retained teardown promise remains the single observable owner and its
   * rejection is reported rather than detached silently.
   */
  protected fenceUnknownTerminalOutcome(errorContext: string): void {
    const teardown = this.stop();
    void teardown.catch((error) =>
      reportError(error, errorContext, { tournamentId: this.tournamentId })
    );
  }

  /**
   * IDEMPOTENT SEATING 2026-08-20.
   *
   * This used to INSERT a fresh set of tables every time it was called, and
   * seat the whole field into them, with no regard for tables the tournament
   * already had. start() calls it BEFORE the "only REGISTERING -> RUNNING"
   * status guard, so calling start() on a tournament that was already RUNNING
   * built a complete SECOND set of tables and re-seated everybody, leaving the
   * original tables live and seated.
   *
   * Measured in production 2026-08-20: "5 Chip Turbo SNG 6-Max NLH" held THREE
   * tables all named "Table 1" -- the real one from 20:20:53 (22 hands, dead
   * after the restart) plus duplicates at 20:33:58 and 20:34:04, each with six
   * live seats. Six players were seated twice, at tables dealing hands
   * concurrently with diverging stacks, so the field held 18,000 chips against
   * 9,000 issued. fn_tournament_chip_conservation_check flagged it at exactly
   * 2x.
   *
   * The duplicate seats also poison every "find this player's seat" lookup --
   * the chip sync and process_tournament_rebuy both have to choose one row.
   *
   * So the function now adopts what already exists:
   *   - tables the tournament already has are registered, not recreated;
   *   - only the SHORTFALL is created;
   *   - players who already hold a live seat are not re-seated;
   *   - new seats take the lowest free seat number on their table rather than
   *     a computed one that could collide with an occupied seat.
   *
   * Calling it twice is now a no-op, which is the property the boot path
   * needed all along.
   */
  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  STAMP THE WHEEL'S DEADLINE WHEN THE THIRD SEAT IS SOLD (2026-08-27)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Called from the paid-seat gate with the `created_at` of every
   * `tournament_buyin` debit on this tournament. The LAST of them is the
   * moment Dan's rule names — "THE WHEEL STARTS SPINNING THE MOMENT THE 3RD
   * PLAYER PAYS FOR HIS SEAT" — and the count begins `LEAD_IN_MS` after it.
   *
   * Stamping here rather than at broadcast time is the whole point: the draw
   * RPC, the settle RPC, the row write and the table build all happen between
   * this line and the reveal, and they used to happen in FRONT of the wheel
   * instead of inside its hold.
   *
   * Clamped so the anchor can never be more than one full reveal in the past.
   * A row that was paid for minutes ago (a stalled game force-started by the
   * fully-paid watchdog) would otherwise produce a hold that has already
   * expired, and a wheel nobody can see is worse than a wheel that starts a
   * few seconds late.
   */
  protected stampSpinRevealAnchor(paidAtMs: number[]): void {
    if (this.spinRevealAt > 0) return; // stamped once per start
    const now = Date.now();
    const lastPaidAt = paidAtMs.length > 0 ? Math.max(...paidAtMs) : now;
    const earliest = now - spinRevealToDealMs();
    const anchor = Math.min(Math.max(lastPaidAt, earliest), now);
    this.spinRevealAt = anchor + SPIN_REVEAL.LEAD_IN_MS;
    /* THE LEAD-IN IS COUNTED ONCE (2026-08-31 audit).
       This read `this.spinRevealAt + spinRevealToDealMs()`, and
       spinRevealToDealMs() ALREADY contains LEAD_IN_MS by way of
       spinRevealTotalMs - whose own doc calls itself "total wall time from
       the last buy-in". So the lead-in was added twice and the deal was held
       one full LEAD_IN_MS (1s) longer than the sequence it is waiting for.
       Harmless in direction - it never dealt early - but it is a second of
       dead air on every spin, and the drift meant the spec and the engine
       disagreed about what the hold means.
       The whole sequence is measured from the ANCHOR, because the lead-in is
       its first beat: anchor -> lead-in -> countdown -> spin -> flash -> hold
       -> post-reveal beats -> deal. The other two sites below are already
       correct: they set revealAt = now, so `now + spinRevealToDealMs()` is
       the same measurement taken from their own anchor. */
    this.spinHoldUntil = anchor + spinRevealToDealMs();
  }

  /**
   * The reveal instant and the hold deadline the broadcast actually uses.
   *
   * Normally these are the values stamped at the paid gate, so the wheel runs
   * its full sequence measured from the third payment. Two escape hatches:
   *
   *   - NO ANCHOR (a freeroll Spin, whose paid gate never runs because there is
   *     nothing to pay): fall back to the old behaviour, `Date.now()`.
   *   - THE WORK OVERRAN: the stamp is in the past by more than the lead-in,
   *     so honouring it would hand the client a sequence that has already
   *     partly run. The reveal is re-stamped from now, and the overrun is
   *     REPORTED.
   *
   * ─── WHY THE THRESHOLD IS NOT "A COUNTDOWN'S WORTH" (round 16) ────────────
   *
   * Dan, live 2026-08-30: "IT DID SPIN ABOUT 20 SECONDS LATER, NEVER FINISH
   * AND 'ANNOUNCE THE AMOUNT'."
   *
   * The old test was `spinHoldUntil - now < COUNTDOWN_MS` — re-anchor only
   * once fewer than 3 of the 14.8 seconds remained. Everything between those
   * two numbers was shipped to the client as a PARTIALLY ELAPSED reveal, and
   * the client honours it exactly as told:
   *
   *     const elapsed = Math.max(0, Date.now() - data.revealAtMs);
   *     const at = (offsetMs) => Math.max(0, offsetMs - elapsed);
   *
   * so every beat already behind `elapsed` fires at once. A start 10s late
   * put `revealAt` ~9s in the past: the countdown, the chase and the flash
   * all collapsed into the same instant and the player saw a blur and a
   * result card — a wheel that "spun" and never announced. It was worst
   * exactly when it mattered most, because a late start is the case a player
   * is already annoyed about.
   *
   * ANIMATION LAW (CLAUDE.md 10.6, binding): "Every animation and its sound
   * plays every time it is owed, FOR ITS FULL DURATION." A wheel shortened
   * because the SERVER was slow is the law's plainest violation — the player
   * is charged for the engine's lateness in the one moment the format sells.
   *
   * So the rule is now the honest one: if the hold cannot still cover the
   * WHOLE sequence, re-anchor to now. The catch-up arithmetic on the client
   * stays exactly as it is, and keeps doing the job it was written for — a
   * player who refreshes mid-spin rejoins the shared moment already in
   * progress. What it no longer has to absorb is the engine's own delay.
   */
  /**
   * Process-wide overrun aggregator. STATIC on purpose: the overrun is a
   * property of the ENGINE being late, not of any one tournament, so a
   * per-instance limiter would report once per spin exactly as before.
   */
  private static readonly spinOverruns = new SpinOverrunReporter();

  protected resolveSpinReveal(): { revealAt: number; holdUntil: number } {
    const now = Date.now();
    if (this.spinRevealAt <= 0) {
      this.spinRevealAt = now;
      this.spinHoldUntil = now + spinRevealToDealMs();
      this.spinRevealLagMs = 0;
      return { revealAt: this.spinRevealAt, holdUntil: this.spinHoldUntil };
    }
    this.spinRevealLagMs = spinRevealLag({ now, revealAt: this.spinRevealAt });
    /* ONCE IT IS PUBLIC, IT DOES NOT MOVE (round 18). The early emit puts
       these exact numbers on three screens; re-anchoring afterwards would
       leave the second broadcast disagreeing with the wheels already turning,
       which is the precise desynchronisation the anchor exists to prevent. */
    if (this.spinRevealEmitted) {
      return { revealAt: this.spinRevealAt, holdUntil: this.spinHoldUntil };
    }
    /* HAS THE WHEEL'S OWN START ALREADY PASSED? That is the only question,
       because the client skips exactly the beats behind `Date.now() -
       revealAt` and nothing else. Asked through spinRevealWindow rather than
       inline: this used to be `this.spinHoldUntil - now < spinRevealToDealMs()`,
       which meant the same thing only while the hold was stamped from
       `spinRevealAt`. When the double-counted lead-in was removed on
       2026-08-31 the hold became `anchor + toDeal` and the comparison
       collapsed to `anchor < now` — true for every spin ever run, so the
       anchor was discarded every time and the overrun was reported ~1,500
       times a day. See spinRevealWindow.ts for the full account. */
    const wouldSkipABeat = spinRevealWouldSkipABeat({ now, revealAt: this.spinRevealAt });
    if (wouldSkipABeat) {
      /* AGGREGATED, NOT SILENCED (2026-08-31). This fired once per spin, on
         88-97% of ~2,500 spins a day, which is over a thousand identical
         reports daily out of one call site - loud enough to bury every other
         error in the stream. The per-spin number now lives at full
         resolution on poker_spin_reveal_lag_p50_ms and
         poker_spin_reveal_past_lead_in; what survives here is one report per
         incident, opening immediately and then carrying the count. See
         spinOverrunReporter.ts. */
      const overrun = TournamentManagerBase.spinOverruns.record(this.spinRevealLagMs, now);
      if (overrun) {
        reportError(
          new Error(`[Tournament:${this.tournamentId.slice(0, 8)}] ${describeOverrun(overrun)}`),
          'Tournament.spin_reveal_window_overrun'
        );
      }
      this.spinRevealAt = now;
      this.spinHoldUntil = now + spinRevealToDealMs();
    }
    return { revealAt: this.spinRevealAt, holdUntil: this.spinHoldUntil };
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A DRAWN BUTTON SURVIVES A RESTART (2026-08-27)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * The Spin button is drawn at random once the chips land and handed to the
   * engine through `setFirstButtonSeat`, which stores it in memory and consumes
   * it on the first deal. A restart in between lost it, and the rotation then
   * fell back to `buttonSeats[0]` — the lowest occupied seat, i.e. exactly the
   * deterministic edge the draw exists to remove. `restoreButtonFromHistory`
   * cannot cover this case either: it reads the last SETTLED hand, and there
   * isn't one yet.
   *
   * So the draw is written to `tables.first_button_seat` and re-applied here.
   *
   * ONLY WHILE THE TABLE HAS NEVER DEALT. Past the first hand the forced seat
   * would WIN over the live rotation (see ServerTableEngineDealing: a drawn
   * button beats `prevButtonSeat`), throwing the button backwards to where the
   * game started and taking the blinds again from everyone it skipped. So a
   * table with any hand history is skipped, and its stale column is cleared so
   * the question is never asked twice.
   */
  protected async restoreDrawnFirstButtons(
    tables: Array<{ id: string; first_button_seat?: number | null }>
  ): Promise<void> {
    const drawn = tables.filter((t) => Number(t?.first_button_seat) > 0);
    if (drawn.length === 0) return;
    for (const table of drawn) {
      const seat = Number(table.first_button_seat);
      try {
        const { count, error } = await supabase
          .from('hand_history')
          .select('id', { count: 'exact', head: true })
          .eq('table_id', table.id);
        if (error || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
          // Unreadable history is UNKNOWN, and the safe unknown here is "it may
          // already have dealt" — re-forcing the button on a live table is the
          // damaging direction.
          console.warn(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Could not check hand history for table ${table.id.slice(0, 8)} (${error?.message ?? 'invalid hand count'}) - leaving the drawn button alone`
          );
          continue;
        }
        if (count > 0) {
          await supabase.from('tables').update({ first_button_seat: null }).eq('id', table.id);
          continue;
        }
        this.tableEngines.get(table.id)?.setFirstButtonSeat(seat);
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Re-applied the drawn first button (seat ${seat}) to table ${table.id.slice(0, 8)} after a restart`
        );
      } catch (err) {
        reportError(err, 'Tournament.' + this.tournamentId.slice(0, 8) + '.first_button_restore');
      }
    }
  }

  /**
   * THE ORDER AFTER THE WHEEL (Dan 2026-08-21).
   *
   *   "AFTER THE SPIN COMPLETES, CHIP STACKS GET ADDED, BUTTON RANDOMLY
   *    ASSIGNED AND THE SPIN STARTS!"
   *
   * Three beats, each with its own broadcast so the client can animate them
   * rather than discovering them in a state diff:
   *
   *   reveal ends  ->  spin_chips   reveal the stacks already on the felt
   *   +CHIP_DROP   ->  spin_button  the button is drawn, at random
   *   +BUTTON_DRAW ->  the hold expires and the engine deals
   *
   * The timers are fire-and-forget but every one of them re-checks that the
   * tournament is still live, because a cancelled or completed game must not
   * receive stale presentation events seconds later.
   */
  private scheduleSpinPostReveal(tournament: any, revealAt: number): void {
    const chipsAt = revealAt + spinRevealTotalMs();
    const buttonAt = chipsAt + SPIN_REVEAL.CHIP_DROP_MS;
    const stillLive = () => this.isRunning() && this.tableEngines.size > 0;
    /**
     * D3: the same instant start() holds dealing until. Beats 1 and 2 are part
     * of the reveal, so they get the same short hub retention the wheel does —
     * a client that reconnects between the chips and the button still sees the
     * sequence rather than discovering it in a state diff. After this instant
     * the felt itself tells the story and the hub drops both.
     */
    const replayUntil = revealAt + spinRevealToDealMs();

    const later = (whenMs: number, fn: () => Promise<void>) => {
      const delay = Math.max(0, whenMs - Date.now());
      const timer = this.setLifecycleTimeout(() => {
        if (!stillLive()) return;
        return fn().catch((err) =>
          reportError(err, 'Tournament.' + this.tournamentId.slice(0, 8) + '.spin_post_reveal')
        );
      }, delay);
      // Never hold the process open for theatre.
      if (typeof (timer as any)?.unref === 'function') (timer as any).unref();
    };

    // ── Beat 1: reveal the already-authoritative chips. ────────────────────
    later(chipsAt, async () => {
      const stack = Number(tournament?.starting_chips) || 0;
      for (const [tableId] of this.tableEngines) {
        try {
          tableStateHub.emitEvent(tableId, {
            type: 'spin_chips',
            table_id: tableId,
            tournament_id: this.tournamentId,
            starting_stack: stack,
            timestamp: Date.now(),
            replay_until: replayUntil, // D3
          });
        } catch (err) {
          /* Still never fatal - a lost beat must not stop a game. But it is
             REPORTED now (2026-09-02). This was a bare `catch { }`, so when
             beat 1 failed the player's chips simply appeared in the next state
             diff with no cue and no trace, which is the exact outcome the
             comment above says this scheduling exists to prevent. An animation
             that silently does not play is a bug by the animation law (10.6);
             one that silently does not play AND leaves no evidence cannot even
             be found. */
          reportError(err, 'Tournament.' + this.tournamentId.slice(0, 8) + '.spin_chips_emit');
        }
      }
    });

    // ── Beat 2: the button is DRAWN. ───────────────────────────────────────
    later(buttonAt, async () => {
      for (const [tableId, engine] of this.tableEngines) {
        try {
          const seats = engine.getOccupiedSeatNumbers();
          if (seats.length === 0) continue;
          /**
           * Random, not lowest-seat. The default first button was
           * `sortedSeats[0]`, which on a 3-handed Spin quietly hands a
           * positional edge to whoever took the low seat — and in a seat-first
           * format that is whoever clicked first.
           *
           * CRYPTO, NOT Math.random (2026-08-27). Every shuffle in this engine
           * already goes through CryptoRandom, for the reason stated in that
           * file: `Math.random()` is a predictable PRNG and this is a money
           * game. The first button on a 3-handed hyper is a real positional
           * edge, drawn once, in public, on a table where two of the three
           * players are horses — it belongs on the same generator as the deck.
           */
          const seat = seats[secureRandomInt(seats.length)];
          engine.setFirstButtonSeat(seat);
          /**
           * PERSISTED, BECAUSE A RESTART MUST NOT UNDO THE DRAW (2026-08-27).
           *
           * `setFirstButtonSeat` writes `forcedFirstButtonSeat`, which lives
           * only in engine memory and is consumed by the FIRST deal. A restart
           * between this draw and that deal threw it away, and the rotation
           * then fell back to `buttonSeats[0]` — the lowest occupied seat,
           * which is precisely the deterministic edge the comment above says
           * was removed. The window is real: the hold runs past this beat by
           * design, and a Spin that is restarted before its first hand has no
           * `hand_history` row for restoreButtonFromHistory to read either, so
           * nothing else could recover it.
           *
           * resume() reads this back and re-applies it, but ONLY while the
           * table has never settled a hand — see restoreDrawnFirstButtons.
           */
          void this.trackLifecycleJob(
            Promise.resolve(
              supabase.from('tables').update({ first_button_seat: seat }).eq('id', tableId)
            )
              .then(({ error }: { error: { message?: string } | null }) => {
                if (error) {
                  console.warn(
                    `[Tournament:${this.tournamentId.slice(0, 8)}] Drawn button seat ${seat} not persisted for table ${tableId.slice(0, 8)} (${error.message}) - a restart before the first hand would revert it to the lowest seat`
                  );
                }
              })
              .catch((err: unknown) => {
                // Detached from the reveal beat, but owned by its lifecycle.
                console.warn(
                  `[Tournament:${this.tournamentId.slice(0, 8)}] Drawn button persist threw: ${(err as Error)?.message ?? err}`
                );
              })
          );
          tableStateHub.emitEvent(tableId, {
            type: 'spin_button',
            table_id: tableId,
            tournament_id: this.tournamentId,
            dealer_seat: seat,
            timestamp: Date.now(),
            replay_until: replayUntil, // D3
          });
        } catch (err) {
          // A missing button draw is survivable: the engine falls back to its
          // normal rotation. A throw here is not.
          reportError(err, 'Tournament.' + this.tournamentId.slice(0, 8) + '.spin_button_draw');
        }
      }
    });
  }

  protected async createTablesAndSeatPlayers(tournament: any): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle) throw new Error('Tournament seating has no active lifecycle');
    const options = (label: string) => ({
      label,
      shouldContinue: () => {
        this.assertLifecycleCurrent(lifecycle);
        return true;
      },
    });
    const { rows: players, complete: playersComplete } = await fetchAllRows((cursor, limit) => {
      let query = supabase
        .from('tournament_players')
        .select('id, user_id, chips, status')
        .eq('tournament_id', this.tournamentId)
        .in('status', ['registered', 'playing'])
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    }, options('Tournament.seating_roster'));
    if (!playersComplete) throw new Error('Tournament roster read incomplete');
    if (players.length === 0) throw new Error('No players');

    // Page by immutable identity, then preserve oldest-table-first adoption.
    // Each adopted table keeps its own capacity, including the deck ceiling.
    const { rows: existingTables, complete: tablesComplete } = await fetchAllRows(
      (cursor, limit) => {
        let query = supabase
          .from('tables')
          .select('id, max_players, created_at')
          .eq('tournament_id', this.tournamentId)
          .in('status', ['running', 'waiting'])
          .order('id', { ascending: true })
          .limit(limit);
        if (cursor) query = query.gt('id', cursor);
        return query;
      },
      options('Tournament.seating_tables')
    );
    if (!tablesComplete) throw new Error('Tournament table inventory read incomplete');
    existingTables.sort(
      (a, b) =>
        String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) ||
        a.id.localeCompare(b.id)
    );

    const { rows: liveSeatRows, complete: seatsComplete } = await fetchAllRows((cursor, limit) => {
      let query = supabase
        .from('table_seats')
        .select(
          'id, user_id, table_id, seat_number, tables!table_seats_table_id_fkey!inner(tournament_id)'
        )
        .is('left_at', null)
        .eq('tables.tournament_id', this.tournamentId)
        .order('id', { ascending: true })
        .limit(limit);
      if (cursor) query = query.gt('id', cursor);
      return query;
    }, options('Tournament.seating_seats'));
    if (!seatsComplete) throw new Error('Tournament live-seat inventory read incomplete');

    const alreadySeated = new Set((liveSeatRows ?? []).map((r: any) => r.user_id));
    const occupiedSeats = new Map<string, Set<number>>();
    for (const r of liveSeatRows ?? []) {
      const row = r as any;
      if (!occupiedSeats.has(row.table_id)) occupiedSeats.set(row.table_id, new Set());
      occupiedSeats.get(row.table_id)!.add(row.seat_number);
    }

    for (const t of existingTables ?? []) {
      if (this.tableEngines.has(t.id)) continue;
      const engine = this.createManagedTableEngine(t.id);
      engine.setHub(tableStateHub);
      this.wireEliminationWake(engine);
      this.tableEngines.set(t.id, engine);
    }
    if ((existingTables ?? []).length > 0) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Adopted ${(existingTables ?? []).length} existing table(s) instead of creating duplicates`
      );
    }

    // Determine table size based on tournament type
    let maxPerTable: number;
    const format = readPersistedTournamentFormatContract(tournament);
    if (format === 'spin-v1') {
      maxPerTable = 3;
    } else if (format === 'sng-v1' || format === 'seat-first-satellite-v1') {
      maxPerTable = Math.min(tournament.max_players || 6, 9);
    } else {
      // table_size (2026-08-22 parity): seats per table INSIDE the MTT.
      // Clamped to the same 2-10 range fn_create_tournament enforces.
      maxPerTable = Math.min(10, Math.max(2, Number(tournament.table_size) || 9));
    }

    /**
     * THE DECK HAS TO BE ABLE TO SERVE THE TABLE (2026-08-25).
     *
     * Tournament tables took table_size verbatim, and table_size knows nothing
     * about how many hole cards the game deals.
     *
     * A 9-handed PLO6 table needs 9 x 6 = 54 hole cards plus a 5-card board
     * from a 52-card deck. It cannot be dealt, ever. ServerTableEngineDealing
     * refuses at deal time, sleeps 30s and returns WITHOUT dealing, so the
     * table sits at loopPhase 'dealing' having never dealt a card, the watchdog
     * eventually kills the engine, the reaper rebuilds it, and the new engine
     * refuses in exactly the same way. Permanent.
     *
     * Measured live 2026-08-25 before this fix: 58 of 70 PLO6 tournament tables
     * were seated beyond what their deck could serve (10 seated against a
     * ceiling of 7), and never-dealt rates were PLO6 36.5% / PLO5 35.9% against
     * NLH 22.3%. The whole 5-and-6-card excess is this one line.
     *
     * Clamped LAST so it wins over every branch above, including spin and sng.
     *
     * 2026-08-31: the ceiling used to be `clampSeatsForVariant`, which is the
     * CASH seat law — a house rule that keeps a table small enough to run it
     * twice, not an arithmetic limit. Applying it here made a tournament pay
     * for boards it can never deal (Run It Twice is hard-disabled on tournament
     * tables) and shrank real events: PLO4 8 -> 9, PLO5 7 -> 9, PLO6 6 -> 7,
     * PLO8 8 -> 9, and a table_size 10 NLH MTT lost its tenth seat to
     * DEFAULT_MAX_SEATS. The ceiling is now the deck and only the deck:
     * floor((52 - 5) / holeCards) — nlh/flh 23, short_deck 15, pineapple 15,
     * plo4/plo8/flo8 11, plo5 9, plo6 7. The cash cap is untouched.
     */
    const seatVariant = (tournament.game_type || '').toLowerCase();
    const deckSafe = Math.min(maxPerTable, maxSeatsTheDeckAllows(seatVariant));
    if (deckSafe !== maxPerTable) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] ${seatVariant || 'nlh'} seats ${maxPerTable} -> ${deckSafe} (the deck seats ${maxSeatsTheDeckAllows(seatVariant)} at this variant)`
      );
      maxPerTable = deckSafe;
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A TABLE COUNT THAT IGNORES HOW FULL THE TABLES ARE (2026-08-25)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * This was `ceil(players.length / maxPerTable) - existingTables.length`,
     * which assumes every adopted table is EMPTY. Adoption exists precisely
     * because they are not.
     *
     * Worked example, and it is the live one: a tournament with one adopted
     * table already holding 9 of its 9 seats and 10 entrants asks for
     * ceil(10 / 9) = 2 tables, already has 1, and creates 1. Two table ids.
     * The round-robin below then hands entrant #10 to index 0 — the FULL
     * table — and the old seat scan, `while (taken.has(n)) n++` with no
     * ceiling at all, dutifully returned seat 10.
     *
     * Measured live 2026-08-25 07:41-07:42: "Turbo Tuesday Graveyard" tables
     * 44 through 56 each carry a live seat at seat_number 10 on max_players 9,
     * one of them with 10 live seats; 54 such seats across 53 tournament
     * tables platform-wide. A seat past the table's own ceiling is not
     * cosmetic — it is the deck-exhaustion deadlock (#782) reopened through a
     * different door, because the deck ceiling clamps `max_players` and this
     * loop then walked straight past it.
     *
     * The shortfall is now measured in SEATS, against the real free capacity
     * of the tables the tournament already has.
     */
    const alreadyHave = (existingTables ?? []).length;
    const toSeatCount = players.filter((p: any) => !alreadySeated.has(p.user_id)).length;
    let freeSeatsNow = 0;
    for (const t of existingTables ?? []) {
      const cap = Math.max(0, Number((t as any).max_players) || maxPerTable);
      const used = occupiedSeats.get(t.id)?.size ?? 0;
      freeSeatsNow += Math.max(0, cap - used);
    }
    const seatShortfall = Math.max(0, toSeatCount - freeSeatsNow);
    const tablesToCreate = Math.ceil(seatShortfall / maxPerTable);

    for (let i = alreadyHave; i < alreadyHave + tablesToCreate; i++) {
      const blindStructure = tournament.blind_structure || [];
      // Recovery uses the committed snapshot when present. The insertion
      // trigger also serializes with a concurrent level publication and copies
      // its final blinds, even if this manager prepared the table earlier.
      const firstLevel = this.resolveCommittedBlindLevel(
        tournament,
        tournament.current_level ?? this.currentLevel
      ) ||
        blindStructure[0] || { smallBlind: 10, bigBlind: 20 };

      const { data: table, error } = await supabase
        .from('tables')
        .insert({
          club_id: tournament.club_id,
          tournament_id: this.tournamentId,
          name: `${tournament.name} - Table ${i + 1}`,
          game_type: 'tournament',
          game_variant: tournament.game_type?.toLowerCase() || 'nlh',
          stakes: `${firstLevel.smallBlind}/${firstLevel.bigBlind}`,
          small_blind: firstLevel.smallBlind,
          big_blind: firstLevel.bigBlind,
          ante: firstLevel.ante || 0,
          min_buy_in: 0,
          max_buy_in: 0,
          max_players: maxPerTable,
          current_players: 0,
          status: 'running',
          // 2026-08-22 parity: tournament tables inherit the tournament's
          // action clock, big-blind-ante mode and all-in-or-fold rule.
          // HandController already honors all three from the tables row.
          action_time_seconds: tournament.action_time_seconds || 15,
          big_blind_ante_enabled: tournament.big_blind_ante === true,
          all_in_or_fold: tournament.all_in_or_fold === true,
          // 2026-08-25: rabbit hunt is gated on tables.allow_rabbit_hunt, which
          // a cash host sets at table creation. Tournament tables never set it,
          // so every MTT, Spin and Heads Up table inherited the column default
          // and a tournament host had no way to turn the feature off — a
          // setting that cannot be changed is not a setting. Carried from the
          // tournament's own toggle, defaulting ON so nothing in flight changes.
          allow_rabbit_hunt: tournament.allow_rabbit_hunt !== false,
        })
        .select()
        .maybeSingle(); // FIX 168: Bible safety rule — use maybeSingle over single

      if (error || !table) {
        reportError(error, `Tournament.${this.tournamentId.slice(0, 8)}.failed_to_create_table`);
        throw new Error(
          `Tournament table ${i + 1} was not created: ${error?.message || 'insert returned no row'}`
        );
      }

      const engine = this.createManagedTableEngine(table.id);
      engine.setHub(tableStateHub); // Phase 1.1 PR-2
      this.wireEliminationWake(engine);
      this.tableEngines.set(table.id, engine);
    }

    // Round-robin seat ONLY the players who are not already sitting somewhere
    // in this tournament. Re-seating a seated player is what produced the
    // duplicate-seat rows described above.
    const tableIds = [...this.tableEngines.keys()];
    const toSeat = players.filter((p: any) => !alreadySeated.has(p.user_id));
    if (toSeat.length < players.length) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] ${players.length - toSeat.length} player(s) already seated - seating the remaining ${toSeat.length}`
      );
    }
    /**
     * Every table's own ceiling. An adopted table keeps the max_players it was
     * built with; a table created moments ago holds maxPerTable. Nothing below
     * may write a seat number above the value here — that is the whole point
     * (see the table-count note above for the 54 live seats that proves it).
     */
    const capacityOf = new Map<string, number>();
    for (const t of existingTables ?? []) {
      capacityOf.set(t.id, Math.max(1, Number((t as any).max_players) || maxPerTable));
    }
    for (const id of tableIds) {
      if (!capacityOf.has(id)) capacityOf.set(id, maxPerTable);
    }

    // Round-robin CURSOR rather than `i % tableIds.length`: the modulo hands a
    // player to a fixed table whether or not that table has a seat left, which
    // is how a full adopted table was handed an eleventh player.
    let cursor = 0;
    for (let i = 0; i < toSeat.length; i++) {
      // Next table, from the cursor, that has a genuinely free seat number
      // within its own capacity.
      let tableId: string | null = null;
      let seatNumber = 0;
      for (let probe = 0; probe < tableIds.length; probe++) {
        const candidate = tableIds[(cursor + probe) % tableIds.length];
        const cap = capacityOf.get(candidate) ?? maxPerTable;
        const taken = occupiedSeats.get(candidate) ?? new Set<number>();
        let n = 1;
        while (n <= cap && taken.has(n)) n++;
        if (n <= cap) {
          tableId = candidate;
          seatNumber = n;
          cursor = (cursor + probe + 1) % tableIds.length;
          break;
        }
      }

      if (!tableId) {
        /**
         * Every table is genuinely full. The seat sizing above is meant to make
         * this unreachable. A partially built launch remains REGISTERING and
         * its incomplete receipt re-enters this idempotent method; completing
         * now would admit a dealer with a paid player missing from the felt.
         */
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] No seat within capacity for ${toSeat.length - i} player(s) across ${tableIds.length} table(s) - refusing launch completion rather than writing past max_players`
          ),
          'Tournament.seating_capacity_exhausted'
        );
        throw new Error('Tournament launch seating capacity was exhausted');
      }

      /**
       * One database transaction owns duplicate detection, stack derivation,
       * vacated-seat reuse, registered -> playing, roster coordinates and the
       * exact table count. No raw INSERT/UPDATE fallback or compensation is
       * legal here. A refused/unknown result leaves the launch receipt
       * incomplete, so the next lifecycle admission rereads durable state.
       */
      try {
        const receipt = await assignTournamentPlayerSeatAtomically({
          tournamentId: this.tournamentId,
          userId: toSeat[i].user_id,
          tableId,
          seatNumber,
        });
        // The proposed chair can become stale between this snapshot and the
        // locked RPC. Track only the database-certified chair so the next
        // launch assignment never treats the wrong table as occupied.
        const taken = occupiedSeats.get(receipt.tableId) ?? new Set<number>();
        taken.add(receipt.seatNumber);
        occupiedSeats.set(receipt.tableId, taken);
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Atomic launch seat certified for ${receipt.userId.slice(0, 8)} at table ${receipt.tableId.slice(0, 8)} seat ${receipt.seatNumber} (${receipt.stack} chips, table count ${receipt.currentPlayers})`
        );
      } catch (seatError) {
        reportError(seatError, 'Tournament.atomic_launch_seat_refused_or_unknown', {
          tournamentId: this.tournamentId,
          playerId: toSeat[i].user_id,
          tableId,
          seatNumber,
        });
        throw new Error(
          `Tournament atomic seat assignment failed for ${toSeat[i].user_id}: ${(seatError as Error)?.message ?? seatError}`
        );
      }
    }
  }

  /**
   * TOURNEY-AUDIT 2026-07-24: `remainingOverrideMs` lets resume() arm the timer
   * with the level's REMAINING time (derived from the persisted
   * tournaments.level_started_at) instead of a fresh full duration. Previously
   * every crash/restart granted a brand-new full level at the current blinds —
   * restart-heavy windows nearly froze blind escalation.
   */
  /**
   * SPIN LEVELS 2026-08-21: level length in ms, format-normalized. Blind
   * structures carry their length as `durationMinutes` (MTT/SNG configs),
   * `duration_minutes` (snake-case writers), or `duration` in SECONDS (the
   * spin spec, mirrored client/server). The timer arms read ONLY
   * `durationMinutes || 10`, so every spin level silently became 10 minutes
   * - observed live: spins started 02:27Z levelled up at exactly +10:00
   * against Dan's 3-minute spec. The client masthead already normalizes all
   * three formats; this is the engine-side twin.
   */
  protected rawLevelDurationMs(levelData: any): number {
    const mins = Number(levelData?.durationMinutes ?? levelData?.duration_minutes);
    let baseMs = 10 * 60 * 1000;
    if (Number.isFinite(mins) && mins > 0) {
      baseMs = mins * 60 * 1000;
    } else {
      const secs = Number(levelData?.duration);
      if (Number.isFinite(secs) && secs > 0) baseMs = secs * 1000;
    }
    return Math.max(5 * 60_000, baseMs);
  }

  protected levelDurationMs(levelData: any): number {
    const baseMs = this.rawLevelDurationMs(levelData);
    // ACCELERATED MTT (2026-08-22 parity): once late registration has closed,
    // an accelerated tournament halves every remaining level - ceil(min/2).
    const playableMs =
      this.tournamentCache?.accelerated_mtt === true && this.isLateRegClosed()
        ? acceleratedLevelMs(baseMs)
        : baseMs;
    // Owner November 1: every playable level above a 25 buy-in is 7-10
    // minutes. Apply this LAST, including acceleration and Spin overflow.
    // Breaks retain their separate clock; a running level is never restarted.
    const buyIn = Number(this.tournamentCache?.buy_in_amount);
    return Number.isFinite(buyIn) && buyIn > 25 && levelData?.isBreak !== true
      ? Math.min(10 * 60_000, Math.max(7 * 60_000, playableMs))
      : playableMs;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE BLINDS PAST THE END OF THE STRUCTURE ARE DERIVED, NEVER STORED
   *  (2026-08-27, P0)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Every preset structure is 10-12 levels long and tournaments routinely run
   * past the last one, so `advanceBlindLevel` has always had to invent levels
   * beyond the end. It used to do it like this:
   *
   *     const escalationFactor = Math.pow(2, this.currentLevel - blindStructure.length + 1);
   *     ...
   *     blindStructure.push(autoLevel);   // mutates the cached array
   *
   * The factor is anchored to `blindStructure.length`, and the push MOVES that
   * anchor. In steady state the two stay in lockstep — every push happens with
   * `currentLevel === blindStructure.length`, so the factor is always 2 and the
   * blinds double once per level, correctly.
   *
   * A RESTART BREAKS THE LOCKSTEP. `resume()` re-reads `blind_structure` fresh
   * from the row (the pushed levels were never persisted — the column is TEXT
   * holding the ORIGINAL JSON, and it must stay that way) while `currentLevel`
   * comes back from `tournaments.current_level`. So a tournament that had
   * reached level 13 on a 10-row structure resumes with length 10 and level 13:
   *
   *   first overflow  factor 2^(14-10+1) = 32  -> base x 32   (correct)
   *   push            length becomes 11
   *   next overflow   factor 2^(15-11+1) = 32  -> base x 1024 (32 x 32)
   *   next            base x 1,048,576, then clamped at MAX_BLIND_VALUE
   *
   * Three levels from a restart to a 10,000,000 big blind. Measured shape:
   * 24,000 -> 48,000 -> 1,536,000. Every reader that clamps its display to the
   * last persisted row (the break card, the lobby, expansion-table `stakes`)
   * went on showing 750/1500 while the felt played 12,000/24,000.
   *
   * THE FIX IS TO STOP STORING THE ANSWER. `blindStructure.length` is the
   * PERSISTED length and nothing mutates it any more, so
   * `2^(index - length + 1)` applied to the last playable persisted level is
   * the same number on every call, in every process, before and after a
   * restart — deterministic and stateless, so there is nothing to persist and
   * nothing that can drift. (Persisting the generated levels was the other
   * option and it is the worse one: `tournaments.blind_structure` is TEXT
   * holding the structure the tournament was ADVERTISED with, every write
   * lengthens it, and a lengthening anchor is the bug itself.)
   *
   * Callers must therefore read levels through THIS function rather than
   * indexing the array, or a tournament past the end reads the last persisted
   * row instead of what it is actually playing.
   */
  protected resolveBlindLevel(blindStructure: any[], index: number): any {
    if (!Array.isArray(blindStructure) || blindStructure.length === 0) return null;
    const i = Number.isFinite(index) && index > 0 ? Math.floor(index) : 0;
    if (i < blindStructure.length) return blindStructure[i] ?? blindStructure[0];

    /* SPIN OVERFLOW STAYS ON THE SPIN LADDER (2026-08-30 audit). A spin's
       persisted structure is 12 rows of spinBlindsForLevel's ~1.4x cadence;
       the generic escalation below DOUBLES per level, so a deep 100x that
       outran the 12 rows used to jump from the gentle ladder to 2x every
       level. spinBlindsForLevel is deterministic and continues the same
       cadence indefinitely, so overflow levels are read from it instead -
       identical across restarts for the same reason the generic path is. */
    {
      const t = this.tournamentCache;
      const isSpin = t != null && isPersistedSpin(t);
      if (isSpin) {
        const lastRow = blindStructure[blindStructure.length - 1] ?? {};
        const b = continueBookedSpinBlinds(lastRow, i + 1) ?? spinBlindsForLevel(i + 1);
        return {
          ...lastRow,
          level: i + 1,
          smallBlind: b.small,
          bigBlind: b.big,
          ante: 0,
        };
      }
    }

    const lastLevel = blindStructure[lastPlayableIndex(blindStructure)];
    const cachedRatio = (this as any)?._cachedOverflowStepRatio as
      | { structure: any[]; length: number; bigBlinds: number[]; ratio: number }
      | undefined;
    let cacheMatches =
      cachedRatio != null &&
      cachedRatio.structure === blindStructure &&
      cachedRatio.length === blindStructure.length &&
      cachedRatio.bigBlinds.length === blindStructure.length;
    if (cacheMatches && cachedRatio) {
      for (let k = 0; k < blindStructure.length; k++) {
        if (!Object.is(cachedRatio.bigBlinds[k], Number(blindStructure[k]?.bigBlind))) {
          cacheMatches = false;
          break;
        }
      }
    }
    const stepRatio =
      cacheMatches && cachedRatio
        ? cachedRatio.ratio
        : (() => {
            /**
             * THE LADDER'S OWN CADENCE, NOT A DOUBLING (2026-08-31).
             *
             * This used to double per level, which on production meant 95.7% of MTTs
             * spent their late game on a curve faster than HYPER_TURBO. The ratio is
             * now measured from the structure the tournament was actually advertised
             * with, clamped to [1.15, 1.6] inside observedStepRatio. Derived from the
             * PERSISTED array, so it is the same number after a restart — the
             * anchoring contract in the note above is preserved exactly.
             */
            const bigBlinds = blindStructure.map((l: any) => Number(l?.bigBlind));
            const computed = observedStepRatio(bigBlinds);
            if (this && typeof this === 'object') {
              (this as any)._cachedOverflowStepRatio = {
                structure: blindStructure,
                length: blindStructure.length,
                bigBlinds,
                ratio: computed,
              };
            }
            return computed;
          })();
    const escalated = escalatedBlindLevel(
      lastLevel,
      i,
      // The PERSISTED length. Nothing mutates this array any more; that is what
      // makes the answer identical across a restart.
      blindStructure.length,
      // A derived row keeps the advertised duration. Timer readers apply
      // acceleration once, just as they do for a persisted row.
      this.rawLevelDurationMs(lastLevel) / 60000,
      stepRatio
    );

    return this.capLevelToTournamentChips(escalated);
  }

  /** Keep the committed field snapshot through recovery and later table births. */
  protected resolveCommittedBlindLevel(tournament: any, index: number): any {
    const derived = this.resolveBlindLevel(tournament.blind_structure || [], index);
    const state = tournament.blind_level_state;
    if (state == null) return derived; // Existing events are adopted on their next transition.
    const amounts = [state.small_blind, state.big_blind, state.ante];
    if (
      state.index !== index ||
      !amounts.every(
        (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 10_000_000
      ) ||
      state.big_blind <= 0 ||
      state.small_blind > state.big_blind
    ) {
      throw new Error('Committed tournament blind snapshot is invalid');
    }
    return {
      ...derived,
      smallBlind: state.small_blind,
      bigBlind: state.big_blind,
      ante: state.ante,
    };
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  NO BLIND MAY EXCEED THE CHIPS THAT EXIST (2026-08-31)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Deep ladders make the overflow path rare; this makes its failure mode
   * impossible. Chips are conserved, so the supply is `starting_chips ×
   * entrants` plus whatever rebuys and add-ons added — and a big blind larger
   * than that supply is not a blind, it is a coin flip on the button.
   *
   * `chipsInPlayEstimate` is deliberately an ESTIMATE that errs HIGH: the entry
   * count includes everyone who ever entered and each rebuy/add-on is counted
   * at a full starting stack. Erring high caps less aggressively, which is the
   * safe direction — this guard exists to stop the absurd case (a blind larger
   * than the tournament), not to fine-tune a healthy ladder. An unknown total
   * caps nothing at all.
   */
  protected capLevelToTournamentChips<T extends Record<string, unknown>>(level: T): T {
    const total = this.chipsInPlayEstimate();
    if (total === null) return level;

    const capped = capLevelToChipsInPlay(level as any, total);
    if (!capped.capped) return level;

    if (!this.blindCapReported) {
      this.blindCapReported = true;
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Blind cap engaged - level would have been ` +
          `${Number((level as any).smallBlind)}/${Number((level as any).bigBlind)} against ~${Math.round(total)} chips in play; ` +
          `capped to ${capped.smallBlind}/${capped.bigBlind} so the event keeps at least 20 big blinds on the felt`
      );
    }

    return {
      ...level,
      smallBlind: capped.smallBlind,
      bigBlind: capped.bigBlind,
      ante: capped.ante,
      blindCapped: true,
    } as unknown as T;
  }

  /** Logged once per manager so a long event does not spam the cap message. */
  protected blindCapReported = false;

  /**
   * Total chips the tournament has ever issued, or null when it cannot be
   * known. Never guessed: a null caps nothing.
   */
  /**
   * THE BLIND CLOCK'S WITNESS, READ FROM ROWS WHEN THE CLOCK IS ALREADY OVERDUE
   * (2026-09-27).
   *
   * `lastObservedHandCompletedAtMs` is written by onHandComplete, so on a
   * brand-new manager it is 0 until this event deals its next hand - which is
   * exactly what a frozen event cannot do. resume() therefore had to decide
   * "was this level spent on play?" with no knowledge of when this event last
   * played, and its answer was to credit the elapsed wall time whatever had
   * happened, which after a four-day freeze floors the remainder at one
   * second.
   *
   * The event's most recent dealt hand is the evidence, and it is one index
   * lookup on idx_hand_history_tournament_created. It is asked for only when
   * the level is already past its own duration - the ordinary mid-level
   * restart never pays for it - so a fleet-wide re-adoption adds at most one
   * bounded read per genuinely overdue event.
   *
   * Horse hands are retained for eight days (hand_history_retention_policy),
   * and this law's longest window is one level, so pruning can never make a
   * dealing event look idle. An event frozen past that retention reads as
   * never having dealt, which is the same answer by a different route.
   *
   * A high-water mark: a slower read never un-sees a hand this manager already
   * watched land. An unreadable answer leaves the value alone and is never
   * fatal to the adoption - it reads as "this event has not dealt", which
   * grants a fresh full level and holds the in-flight clock, both of which are
   * the safe direction.
   */
  protected async seedDealingWitnessFromRows(): Promise<void> {
    try {
      const { data, error } = await supabase
        .from('hand_history')
        .select('created_at')
        .eq('tournament_id', this.tournamentId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const dealtAt =
        !error && data && typeof data.created_at === 'string' ? Date.parse(data.created_at) : NaN;
      if (Number.isFinite(dealtAt) && dealtAt > this.lastObservedHandCompletedAtMs) {
        this.lastObservedHandCompletedAtMs = dealtAt;
      }
    } catch (err) {
      // Never let the clock's bookkeeping break an adoption that is otherwise
      // sound: the value it would have set fails safe on its own.
      reportError(err, 'Tournament.seed_dealing_witness');
    }
  }

  protected chipsInPlayEstimate(): number | null {
    const start = Number(this.tournamentCache?.starting_chips);
    if (!Number.isFinite(start) || start <= 0) return null;

    const entrants = Number(this.entrantCountForChipCap);
    if (!Number.isFinite(entrants) || entrants < 1) return null;

    const rebuyChips = Number(this.tournamentCache?.rebuy_chips) || start;
    const addonChips = Number(this.tournamentCache?.addon_chips) || start;
    const rebuys = Number(this.rebuysGrantedForChipCap) || 0;
    const addons = Number(this.addonsGrantedForChipCap) || 0;

    return start * entrants + rebuyChips * rebuys + addonChips * addons;
  }

  /**
   * Entrant count for the chip cap, refreshed by the elimination sweep at most
   * once a minute (`refreshChipCapInputs`).
   *
   * A HIGH-WATER MARK, never a live count. `tournaments.current_players` drains
   * as players bust — it read 2 on a 115-entrant event at the finish — and a
   * draining entrant count would shrink the chip supply the cap is measured
   * against, tightening the cap as the tournament progresses and throttling the
   * blinds exactly when they should be climbing. Same defect shape the payout
   * structure documents for its own field size: never a live seat count.
   */
  protected entrantCountForChipCap = 0;
  protected rebuysGrantedForChipCap = 0;
  protected addonsGrantedForChipCap = 0;

  private pendingBlindTransition: {
    previousLevel: number;
    nextLevel: number;
    level: any;
  } | null = null;
  private blindTransitionInFlight = false;
  private blindClockNeedsThawResync = false;
  /** The structure the armed level wake will hand to advanceBlindLevel. */
  private blindWakeStructure: any[] | null = null;
  private blindClockTerminalCommitted = false;

  /** Stop level work once a verified terminal receipt exists, even while
   * physical table cleanup still owns this manager and its lease. */
  protected retireBlindClockAfterCommittedTerminal(): void {
    this.blindClockTerminalCommitted = true;
    if (this.blindTimer) this.clearLifecycleTimeout(this.blindTimer);
    this.blindTimer = null;
    this.pendingBlindTransition = null;
    this.blindClockNeedsThawResync = false;
  }

  /** A local wake must never rewrite the durable level clock. */
  private scheduleBlindLevelWake(blindStructure: any[], delayMs: number): void {
    if (this.blindClockTerminalCommitted) return;
    if (this.blindTimer) this.clearLifecycleTimeout(this.blindTimer);
    this.blindWakeStructure = blindStructure;
    this.blindTimer = this.setLifecycleTimeout(() => {
      this.blindTimer = null;
      return this.advanceBlindLevel(blindStructure).catch((err: unknown) => {
        console.warn(
          `[Tournament:${this.tournamentId.slice(0, 8)}] advanceBlindLevel threw: ${(err as Error)?.message ?? err}`
        );
      });
    }, delayMs);
  }

  /** A waiting first level cannot spend time, persist an anchor or survive a newer arm. */
  private scheduleBlindClockStart(blindStructure: any[], notBeforeMs: number): void {
    if (this.blindStartTimer) this.clearLifecycleTimeout(this.blindStartTimer);
    const timer = this.setLifecycleTimeout(
      () => {
        if (this.blindStartTimer !== timer) return;
        this.blindStartTimer = null;
        // The pause owner will arm the full first level when it releases play.
        if (isMaintenanceFrozen()) {
          this.bookedLevelAwaitingMaintenance = true;
          return;
        }
        if (this.isOnBreak()) return;
        this.startBlindTimer(blindStructure);
      },
      Math.max(0, notBeforeMs - Date.now())
    );
    this.blindStartTimer = timer;
  }

  /** A prepared field's first level begins with actual play, even after a late thaw. */
  public startBookedLevelAfterMaintenance(freezeStartedAt: number): void {
    const booked = Date.parse(String(this.tournamentCache?.started_at ?? ''));
    if (
      !this.running ||
      this.currentLevel !== 0 ||
      this.isOnBreak() ||
      isMaintenanceFrozen() ||
      !Number.isFinite(booked) ||
      (!this.bookedLevelAwaitingMaintenance &&
        (!(freezeStartedAt > 0) || !(booked >= freezeStartedAt)))
    )
      return;
    this.startBlindTimer(this.tournamentCache?.blind_structure || []);
  }

  protected startBlindTimer(blindStructure: any[], remainingOverrideMs?: number): void {
    if (this.blindClockTerminalCommitted) return;
    if (blindStructure.length === 0) return;
    // RUNNING may mean prepared and seated before the immutable launch start.
    // Break release and replacement managers must honor the same receipt as
    // the first dealer. Waiting time never consumes the first blind level.
    const bookedStartMs = Date.parse(String(this.tournamentCache?.started_at ?? ''));
    if (bookedStartMs > Date.now()) {
      this.scheduleBlindClockStart(blindStructure, bookedStartMs);
      return;
    }
    // A replacement may adopt only the future release certificate after the
    // break row cleared. A NULL first anchor proves no level has been played;
    // its first local arm waits for the same actual release event.
    if (
      isMaintenanceFrozen() &&
      this.currentLevel === 0 &&
      this.blindTimerStartedAt === 0 &&
      !this.tournamentCache?.level_started_at
    ) {
      this.bookedLevelAwaitingMaintenance = true;
      return;
    }
    this.bookedLevelAwaitingMaintenance = false;
    if (this.blindStartTimer) {
      this.clearLifecycleTimeout(this.blindStartTimer);
      this.blindStartTimer = null;
    }
    // Never leave two level clocks running for the same tournament. Callers
    // normally arrive with blindTimer already null (it has just fired, or
    // pauseForBreak cleared it), but a double-arm doubles the escalation rate
    // for the rest of the tournament and is invisible until the blinds run
    // away, so it is worth one clearTimeout to make it impossible.
    if (this.blindTimer) {
      this.clearLifecycleTimeout(this.blindTimer);
      this.blindTimer = null;
    }
    // Past the end of the structure this synthesizes the level rather than
    // clamping to the last persisted row — see resolveBlindLevel.
    const currentLevelData =
      this.resolveBlindLevel(blindStructure, this.currentLevel) || blindStructure[0];
    const durationMs = this.levelDurationMs(currentLevelData);
    const pending = this.pendingBlindTransition;
    const armMs = pending
      ? 1000
      : remainingOverrideMs !== undefined
        ? Math.min(Math.max(1000, remainingOverrideMs), durationMs)
        : durationMs;
    // Back-date the in-memory start so break pause/resume math stays correct
    if (!pending) this.blindTimerStartedAt = Date.now() - (durationMs - armMs);
    this.scheduleBlindLevelWake(blindStructure, armMs);
    // A retry is still the previous published level. Never overwrite a possibly
    // committed new level's anchor with the old level's one-second retry clock.
    if (pending) return;
    // Persist the level clock (wall-clock start of THIS level's remaining
    // window) so a restart resumes the level mid-flight. Detached from the
    // caller, but still drained by this exact lifecycle before replacement.
    // Fenced like the break release and the publication RPC: the anchor
    // belongs to the level this process armed, on a RUNNING event, and can
    // never land on a level the row has since moved past.
    const armedLevel = this.currentLevel;
    void this.trackLifecycleJob(
      Promise.resolve(
        supabase
          .from('tournaments')
          .update({ level_started_at: new Date(this.blindTimerStartedAt).toISOString() })
          .eq('id', this.tournamentId)
          .eq('status', 'RUNNING')
          .eq('current_level', armedLevel)
      )
        .then(({ error }: { error: { message?: string } | null }) => {
          if (error && !/column|schema/i.test(error.message || '')) {
            console.warn(
              `[Tournament:${this.tournamentId.slice(0, 8)}] level_started_at persist failed: ${error.message}`
            );
          }
          // The level clock is durable now. A context read that started before
          // this write saw no anchor and reported `level_timing_missing`.
          if (!error) refreshTournamentBrainContextAfterClockCommit(this.tournamentId);
        })
        .catch((err: unknown) => {
          console.warn(
            `[Tournament:${this.tournamentId.slice(0, 8)}] level_started_at persist threw: ${(err as Error)?.message ?? err}`
          );
        })
    );
  }

  /**
   * AUDIT FIX 2026-07-19: the full level-transition (write blinds to every
   * table, persist current_level, emit level_up, chip race, late-reg / add-on
   * checks) extracted so BOTH the normal blind timer AND resumeFromBreak run it.
   * Previously resumeFromBreak hand-rolled a timer that only did currentLevel++
   * without touching table blinds — so the post-break level-up was swallowed and
   * escalation could freeze entirely.
   */
  protected async advanceBlindLevel(blindStructure: any[]): Promise<void> {
    const lifecycle = this.lifecycleEpoch.current();
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      this.blindTransitionInFlight ||
      this.blindClockTerminalCommitted
    )
      return;
    if (Date.parse(String(this.tournamentCache?.started_at ?? '')) > Date.now()) {
      this.startBlindTimer(blindStructure);
      return;
    }
    this.blindTransitionInFlight = true;
    let committed: { level: any; startedAt: number } | null = null;
    let deferredWakeMs: number | undefined;
    try {
      /**
       * ═══════════════════════════════════════════════════════════════════
       *  NO LEVEL ADVANCES DURING A BREAK (2026-08-25)
       * ═══════════════════════════════════════════════════════════════════
       *
       * A break is supposed to stop the level clock, and the only mechanism
       * that did so was pauseForBreak clearing `blindTimer`. That covers a
       * timer already armed. It does NOT cover a timer armed AFTER the break
       * began — and the tail of this very method arms one unconditionally.
       *
       * suspendLevelClock already documents the window: `blindTimer is
       * legitimately null for seconds at a time: advanceBlindLevel consumes
       * it on fire and does not re-arm until it has awaited a blind write per
       * table, the current_level persist, the level_up broadcast and possibly
       * a prize-pool finalization. A :55 break inside that window is exactly
       * the case that killed the clock.` That fix taught suspendLevelClock to
       * save a full level rather than 0. It left the other half open: the
       * in-flight transition then went on to arm a LIVE full-length timer,
       * which ran through the entire break.
       *
       * A break is five minutes plus up to two minutes of last-hand grace.
       * Every turbo, hyper-turbo and Spin level is shorter than that, so the
       * armed timer FIRES mid-break: the blinds jump while the field is
       * behind the break overlay, this method arms yet another timer, and the
       * level can advance TWICE inside one break. resumeFromBreak then hands
       * the level that just advanced the full duration saved at :55, so the
       * clock is reset on top of it.
       *
       * Two guards, one at each end:
       *
       *   HERE — a level that comes due during a break is not advanced. It is
       *   owed, so 1 s is handed to resumeFromBreak (startBlindTimer clamps
       *   the override to at least 1000 ms) and the level goes up the instant
       *   play resumes, rather than during the break or not at all.
       *
       *   AT THE TAIL — if a break began while this transition was in flight,
       *   the next level's full duration is handed to resumeFromBreak instead
       *   of being armed as a live timer.
       */
      if (this.isOnBreak()) {
        this.savedBlindTimerRemaining = 1000;
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Level was due during a break - holding it until play resumes`
        );
        return;
      }

      // Seat-first games can have on_break=false throughout the platform
      // maintenance hold. Sending their due level every second only reaches
      // the database's deliberate `paused` refusal. Keep one local wake and
      // no database request until thaw; the pending publication stays exact.
      if (isMaintenanceFrozen()) {
        this.blindClockNeedsThawResync = true;
        deferredWakeMs = 1000;
        return;
      }

      /**
       * ═══════════════════════════════════════════════════════════════════
       *  A LEVEL IS NOT SPENT ON A HAND THAT WAS NEVER DEALT (2026-09-23)
       * ═══════════════════════════════════════════════════════════════════
       *
       * The two guards above already say this twice: a level that comes due
       * during a break is owed, not spent, and a level that comes due inside
       * the maintenance freeze is owed, not spent. Both exist because a blind
       * level is a wall-clock deadline a PLAYER loses to, and CLAUDE.md 13
       * invariant 4 is explicit that such a deadline is thawed, never burned.
       *
       * There is a third way the field cannot play and it was not covered:
       * the tournament's own tables stop dealing. The level clock is a local
       * setTimeout chain and it keeps its own time perfectly well while every
       * table under it is dead, so the blinds climb against stacks that
       * cannot act. Measured on production 2026-09-23, on an engine that had
       * been unable to restart for five days:
       *
       *   Evening Mystery Bounty (PLO5) 95a31bb1 - last hand 09-22 13:28:45
       *     at 2,000/4,000, two players holding 30,000 each (7.5 BB). The
       *     level clock ran on unattended to 09-22 16:56 and stopped at
       *     500,000/1,000,000 with a 150,000 ante: 0.03 BB apiece, and less
       *     than a quarter of one ante. Resuming that would not have been the
       *     game they were playing - the first hand posts every chip either
       *     of them owns before a card is read.
       *   $100 Freeroll 12:00 AM 37f7d04b - four days of unattended levels,
       *     30 BB average down to 2.86 BB.
       *   $100 Freeroll 6:00 AM 6915596c - 12.83 BB down to 0.16 BB.
       *   Breakfast Turbo 019b6263 - 5.80 BB down to 0.15 BB.
       *
       * Twelve events in all. So: the level is owed, exactly as it is owed
       * across a break, and it goes up the instant a hand lands. This is the
       * hard-coded fix (10.11/10.12) - it prevents the outcome rather than
       * repairing stacks afterwards, and there is no sweep behind it.
       *
       * The hold is announced once per level so that a hold which never ends
       * is a line somebody can read, rather than a tournament whose blinds
       * mysteriously stopped (10.83, 10.86 rule 4).
       */
      if (this.lastObservedHandCompletedAtMs < this.blindTimerStartedAt) {
        if (!this.stalledLevelHoldAnnouncedFor.has(this.currentLevel)) {
          this.stalledLevelHoldAnnouncedFor.add(this.currentLevel);
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Level ${this.currentLevel} came due with no hand dealt since it began - holding it until this tournament deals again`
          );
        }
        this.askForConsolidationIfSpread();
        deferredWakeMs = TournamentManagerBase.STALLED_LEVEL_RECHECK_MS;
        return;
      }

      /**
       * ═══════════════════════════════════════════════════════════════════
       *  A LEVEL IS NOT SPENT WHILE PART OF THE FIELD HAS NO DEALER (2026-10-16)
       * ═══════════════════════════════════════════════════════════════════
       *
       * The guard above asks whether ANY table dealt since the level began.
       * One live table is enough to answer yes, so it does not see a field
       * that is mostly stopped. Measured on production 2026-10-16, Coffee
       * Break Freeroll (PLO4) 85313174: at 17:03 three tables (15 players)
       * parked and every re-admission was refused for a database defect
       * (fixed by 20261016183932). One heads-up table, 077044ee, dealt on
       * until 18:01, and every one of those hands spent a hyper-turbo level
       * for the whole field. The parked players came back at level 42
       * (71,850/143,700 with a 17,244 ante) and the last 16 were all-in out
       * inside two minutes.
       *
       * A table on this manager's admission-failure clock has seated players
       * and no dealer (scheduleManagedTableEngineRecovery stamps it; any
       * admission, replacement or removal clears it). Once one has been
       * failing for FIELD_WITHOUT_DEALER_HOLD_MS the level is owed, exactly
       * as it is across a break, and it goes up when every table deals again.
       * The grace keeps a refusal that recovers on its next retry from
       * holding an ordinary level. Announced once per level, like the hold
       * above, so a hold that never ends is a line somebody can read.
       */
      /*
       * ═══════════════════════════════════════════════════════════════════
       *  A STUCK TABLE DOES NOT STOP THE FIELD (2026-10-21)
       * ═══════════════════════════════════════════════════════════════════
       *
       * The hold below had no end. Turbo Tuesday PKO bc8e3d86, 2026-10-21:
       * table cc98f791 seated two players at 03:17 and never dealt (its
       * admission was refused F06_MOVEMENT_NEVER_DEALT_ENTRY_UNPROVEN, fixed
       * at the source by #7588). Every other table dealt all day, and the
       * hold kept about 170 players at one blind level for 19 hours: big
       * blind 150 from 03:20 to 11:00 and 250 from 11:00 to 22:14, until the
       * two were moved and the owed levels ran in the last hour. A turbo
       * scheduled to take a few hours finished at 23:12, and the brain read
       * every one of those decisions as a stale clock.
       *
       * Holding for a refusal that heals in minutes still protects the
       * parked seats (the 10-16 case). Past FIELD_WITHOUT_DEALER_HOLD_MAX_MS
       * the table is a defect that has already paged as critical, and its
       * repair belongs to admission, not to everyone else's clock: the field
       * plays on, announced once per table so the release is readable.
       */
      // Read inline from the table's own recovery record: no wake, no query.
      const fieldCheckedAt = Date.now();
      // The finite hold is an exception for the rest of a playing field.
      // A hand completed on a subsequently closed table remains a dealing
      // witness for this level, but cannot release every remaining dead table.
      const fieldHasAvailableDealer = [...(this.tableEngines?.keys() ?? [])].some(
        (tableId) => !this.tableAdmissionFailingSince?.has(tableId)
      );
      let stoppedTable: { tableId: string; failingMs: number } | null = null;
      for (const [tableId, since] of this.tableAdmissionFailingSince ?? []) {
        const failingMs = fieldCheckedAt - since;
        if (
          fieldHasAvailableDealer &&
          failingMs > TournamentManagerBase.FIELD_WITHOUT_DEALER_HOLD_MAX_MS
        ) {
          if (!this.fieldWithoutDealerReleaseAnnouncedFor?.has(tableId)) {
            this.fieldWithoutDealerReleaseAnnouncedFor?.add(tableId);
            console.log(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Table ${tableId.slice(0, 8)} has had no dealer for ${Math.round(failingMs / 60_000)} min - the field no longer waits for it; levels resume`
            );
          }
          continue;
        }
        if (
          (!fieldHasAvailableDealer ||
            failingMs >= TournamentManagerBase.FIELD_WITHOUT_DEALER_HOLD_MS) &&
          (!stoppedTable || failingMs > stoppedTable.failingMs)
        )
          stoppedTable = { tableId, failingMs };
      }
      if (stoppedTable) {
        if (!this.fieldWithoutDealerHoldAnnouncedFor.has(this.currentLevel)) {
          this.fieldWithoutDealerHoldAnnouncedFor.add(this.currentLevel);
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Level ${this.currentLevel} came due while table ${stoppedTable.tableId.slice(0, 8)} has had no dealer for ${Math.round(stoppedTable.failingMs / 1000)}s - holding it until every table deals again`
          );
        }
        deferredWakeMs = TournamentManagerBase.STALLED_LEVEL_RECHECK_MS;
        return;
      }
      if (this.blindClockNeedsThawResync) {
        const { data: clock, error: clockError } = await supabase
          .from('tournaments')
          .select('id,status,current_level,level_started_at')
          .eq('id', this.tournamentId)
          .maybeSingle();
        if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
        if (this.isOnBreak() || isMaintenanceFrozen()) return;
        const anchor =
          typeof clock?.level_started_at === 'string' ? Date.parse(clock.level_started_at) : NaN;
        const previous = this.pendingBlindTransition?.previousLevel ?? this.currentLevel;
        const pendingCommitted =
          this.pendingBlindTransition &&
          clock?.current_level === this.pendingBlindTransition.nextLevel;
        if (
          clockError ||
          clock?.id !== this.tournamentId ||
          clock.status !== 'RUNNING' ||
          !Number.isFinite(anchor) ||
          (clock.current_level !== previous && !pendingCommitted)
        ) {
          throw new Error('Blind clock after maintenance has no matching durable anchor');
        }
        this.blindClockNeedsThawResync = false;
        if (!pendingCommitted) {
          // The thaw owns the time credit. A level that expired while frozen
          // may still have playable time left; do not advance it immediately
          // or let startBlindTimer persist an invented replacement anchor.
          const current = this.resolveBlindLevel(blindStructure, previous) || blindStructure[0];
          const duration = this.levelDurationMs(current);
          const remaining = Math.min(duration, duration - (Date.now() - anchor));
          this.blindTimerStartedAt = anchor;
          if (this.tournamentCache) this.tournamentCache.level_started_at = clock.level_started_at;
          // The thaw moved the durable anchor this process now runs on. The
          // Horse tournament context must not keep the pre-thaw anchor, whose
          // elapsed time still counts the frozen minutes.
          refreshTournamentBrainContextAfterClockCommit(this.tournamentId);
          if (remaining > 1000) {
            deferredWakeMs = remaining;
            return;
          }
        }
        // A possible lost commit still goes through the unchanged fenced
        // publication RPC. The read never authorizes a level or announcement.
      }

      const prevLevel = this.pendingBlindTransition?.previousLevel ?? this.currentLevel;

      /**
       * ═══════════════════════════════════════════════════════════════════
       *  THE LAST LEVEL OF A DAY IS NOT FOLLOWED BY A LEVEL (multi-day)
       * ═══════════════════════════════════════════════════════════════════
       *
       * When a sealed plan says the level that just expired ends this stage
       * and a next stage exists, the day ends here instead of publishing:
       * fn_begin_stage_end records the intent, the stage-end pause holds
       * every table after the hand it is playing, and the level clock stays
       * unarmed. A pending (possibly committed) publication is replayed as
       * before; it was measured before the day could end. Inert (no read, no
       * request) for every event without an active plan.
       */
      if (this.multiDayPlan && this.multiDayPlan.kind !== 'none' && !this.pendingBlindTransition) {
        const stageEnd = await this.endStageInsteadOfPublishing(prevLevel, lifecycle);
        if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
        if (stageEnd === 'hold') {
          deferredWakeMs = TournamentManagerBase.STALLED_LEVEL_RECHECK_MS;
          return;
        }
        if (stageEnd !== 'publish') return;
      }
      let nextLevel = this.pendingBlindTransition?.nextLevel ?? this.currentLevel + 1;

      /**
       * ═══════════════════════════════════════════════════════════════════
       *  STRUCTURE BREAK ROWS ARE STEPPED OVER, NOT SAT ON (2026-08-23)
       * ═══════════════════════════════════════════════════════════════════
       *
       * Dan: breaks are the :55 of the hour and nothing else.
       *
       * Every default structure nonetheless carries isBreak rows — hyperTurbo
       * at indices 7, 13, 19 and 25, turbo and the rest on the same cadence —
       * and this used to be handled further down as:
       *
       *     if (level.isBreak) { this.startBlindTimer(blindStructure); return; }
       *
       * which was the worst of both worlds. It armed a timer for the break
       * row's five minutes and returned, so for those five minutes: no table
       * was paused and no break screen was shown (players simply kept
       * playing), the blinds stayed at the PREVIOUS level, `current_level`
       * was never persisted — so the SQL late-registration gate read a stale
       * level for the whole window — and the late-reg close and add-on
       * trigger below were skipped entirely. A break row sitting on the
       * cutoff level could swallow the add-on window for good.
       *
       * Break rows are now consumed with no time cost: step past them to the
       * next playable level and run one complete transition. This runs
       * BEFORE the auto-escalation check so that walking off the end through
       * trailing break rows escalates normally instead of clamping.
       */
      while (nextLevel < blindStructure.length && blindStructure[nextLevel]?.isBreak) {
        nextLevel++;
      }

      /**
       * ═══════════════════════════════════════════════════════════════════
       *  PAST THE END OF THE STRUCTURE, AN ESCALATION NEEDS A PROVEN STACK
       *  (2026-09-27)
       * ═══════════════════════════════════════════════════════════════════
       *
       * Every level from here on is INVENTED. The structure the tournament
       * was advertised with has run out, resolveBlindLevel derives the rest,
       * and capLevelToChipsInPlay is the only thing that keeps a derived
       * blind inside what the field can actually post. That cap has existed
       * since 2026-08-31 and it measures against chipsInPlayEstimate(), which
       * returns null - capping NOTHING - unless entrantCountForChipCap has
       * been raised, and the only thing that raises it is refreshChipCapInputs
       * inside the elimination sweep.
       *
       * THE CAP LOSES A RACE IT WAS NEVER TOLD IT WAS IN. A manager does wake
       * its own sweep once when it adopts (2026-09-10), so the cap is armed
       * shortly after adoption - asynchronously, through one bounded scheduler
       * slot. The level clock is not asynchronous: resume() armed it inline,
       * and an overdue level fired in a second. In a fleet-wide re-adoption
       * the scheduler is the thing that is backed up - after the 06:57 boot on
       * 2026-09-11 it held 553 of 597 managers, its oldest entry waiting up to
       * 24 minutes - so the escalation ran while the sweep that would have
       * armed the cap was still queued. 2026-09-22 13:24:
       * `Auto-escalated blinds (level 45, structure has 40):
       * 5000000/10000000 ante 4000000` on a $100 Freeroll whose players held
       * 3,000-15,000 chips. Not one of them could post the ante, let alone
       * the blind. The first hand at that level is every stack all-in before
       * a card is read, and the event's result is decided by the order the
       * cards happen to fall. That is not the tournament anybody entered.
       *
       * WHAT IT DOES INSTEAD: it holds the last level the structure actually
       * authored, and says so once, until the chip supply is known. The hold
       * releases itself - the adoption's own sweep arms the cap as soon as it
       * reaches a slot, and the next wake escalates normally against a supply
       * it can measure. Nothing new has to run for that to happen.
       * Refusing is available and guessing is not - this is the same choice
       * the abandoned-generation door makes when the rows do not prove the
       * shape. A held level is a slow tournament that still plays out and
       * still finishes on busts; an unpostable blind is a finished tournament
       * with an invented winner, and there is no repair afterwards that gives
       * the field back the event it was playing. Cost of holding wrongly: the
       * blinds stay put for fifteen seconds at a time while a count is
       * unreadable. Cost of escalating wrongly: measured above.
       *
       * An event still inside its authored structure is untouched: those
       * levels were authored by a human and are played as written, capped or
       * not. A pending publication is replayed rather than held - it may
       * already have committed, and the fenced RPC is what decides that. An
       * empty structure keeps its existing "Next blind level is missing"
       * throw, which is a different defect with its own handling.
       */
      if (
        blindStructure.length > 0 &&
        nextLevel >= blindStructure.length &&
        !this.pendingBlindTransition &&
        this.chipsInPlayEstimate() === null
      ) {
        if (!this.unprovenEscalationHoldAnnouncedFor.has(this.currentLevel)) {
          this.unprovenEscalationHoldAnnouncedFor.add(this.currentLevel);
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Level ${nextLevel} would be invented past the end of a ${blindStructure.length}-level structure, and this event's chips in play are unproven - holding level ${this.currentLevel} rather than escalating against an unknown stack`
          );
        }
        deferredWakeMs = TournamentManagerBase.STALLED_LEVEL_RECHECK_MS;
        return;
      }

      /**
       * PAST THE END OF THE STRUCTURE, THE LEVEL IS DERIVED (2026-08-27).
       *
       * This used to compute the escalated level here and then
       * `blindStructure.push(autoLevel)` it onto the cached array — which
       * moved the very anchor the escalation factor is measured from, so
       * after a restart the blinds went up 32x, then 1024x, then clamped at
       * ten million within three levels. resolveBlindLevel carries the whole
       * derivation and the full defect note; the array is never mutated
       * again, which is what makes the answer identical across restarts.
       */
      const resolved =
        this.pendingBlindTransition?.level ?? this.resolveBlindLevel(blindStructure, nextLevel);
      if (!resolved) throw new Error('Next blind level is missing');
      /* ONE CEILING, NOT THREE (2026-09-21). These three lines used to read
         `Math.min(resolved.<x> ?? 0, 10_000_000)`, a hard ceiling applied to
         the small blind, the big blind and the ante INDEPENDENTLY - the same
         shape repaired in fn_resolve_tournament_blinds for the ante and for
         the small blind. A Spin past level ~280 resolves blinds orders of
         magnitude above the ceiling, both saturate to 10,000,000, and
         fn_publish_tournament_blind_level accepts it because it refuses only
         sb > bb. On 2026-09-21, 25 RUNNING Spin events were publishing
         10,000,000/10,000,000 and table 494b1580 was dealing a small blind
         equal to its big blind. enforcePlayableBlindLevel applies the very
         same MAX_BLIND_VALUE ceiling, once, and holds the small blind to the
         share the resolved level asked for. */
      const playable = enforcePlayableBlindLevel(resolved);
      const level = {
        ...resolved,
        smallBlind: playable.smallBlind,
        bigBlind: playable.bigBlind,
        ante: playable.ante,
      };
      this.pendingBlindTransition ??= {
        previousLevel: prevLevel,
        nextLevel,
        level,
      };
      if (level.autoEscalated === true) {
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Auto-escalated blinds (level ${nextLevel}, structure has ${blindStructure.length}): ${level.smallBlind}/${level.bigBlind} ante ${level.ante}`
        );
      }

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Level ${nextLevel}: ${level.smallBlind}/${level.bigBlind} ante ${level.ante || 0}`
      );

      // One fenced transaction commits the entire field and its clock. The
      // returned anchor is authoritative on retry, including a maintenance
      // shift applied after a committed response was lost.
      const generation = this.getTournamentLeaseGeneration();
      if (!generation) throw new Error('Blind publication requires the active tournament lease');
      // The same one ceiling again, on the value actually being published -
      // `level` may have come from a pendingBlindTransition recovered from an
      // earlier process, which never passed through the block above.
      const { smallBlind, bigBlind, ante } = enforcePlayableBlindLevel(level);
      const { data: receipt, error: levelErr } = await supabase.rpc(
        'fn_publish_tournament_blind_level',
        {
          p_tournament_id: this.tournamentId,
          p_lease_generation: generation,
          p_previous_level: prevLevel,
          p_next_level: nextLevel,
          p_small_blind: smallBlind,
          p_big_blind: bigBlind,
          p_ante: ante,
        }
      );
      if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
      if (levelErr) throw new Error(`Blind publication failed: ${levelErr.message}`);
      const state = receipt?.blind_level_state;
      const levelStartedAt =
        typeof receipt?.level_started_at === 'string' ? Date.parse(receipt.level_started_at) : NaN;
      if (
        receipt?.ok !== true ||
        receipt.tournament_id !== this.tournamentId ||
        receipt.current_level !== nextLevel ||
        state?.index !== nextLevel ||
        state.small_blind !== smallBlind ||
        state.big_blind !== bigBlind ||
        state.ante !== ante ||
        !Number.isFinite(levelStartedAt)
      ) {
        const reason =
          receipt?.ok === false &&
          (receipt.reason === 'paused' || receipt.reason === 'tournament_not_running')
            ? receipt.reason
            : 'unverified_receipt';
        // Preserve a bounded cause and exact tournament in host logs. Arbitrary
        // response bodies are not diagnostic text and must never be copied here.
        throw new Error(
          `Blind publication did not return a matching committed level: ${reason}; ` +
            `tournament=${this.tournamentId}; attemptedLevel=${nextLevel}`
        );
      }
      this.currentLevel = nextLevel;
      publishTournamentLevel(this.tournamentId, this.currentLevel);
      this.blindTimerStartedAt = levelStartedAt;
      if (this.tournamentCache) {
        this.tournamentCache.current_level = nextLevel;
        this.tournamentCache.blind_level_state = state;
        this.tournamentCache.level_started_at = new Date(levelStartedAt).toISOString();
      }
      this.pendingBlindTransition = null;
      committed = { level, startedAt: levelStartedAt };
      // The new level is committed on the tournament and every table. The
      // Horse tournament context reads it now instead of up to one refresh
      // interval later, when new hands would already be dealt at these stakes.
      refreshTournamentBrainContextAfterClockCommit(this.tournamentId);
      // Announce only after every table and the tournament accepted this level.
      for (const tableId of this.tableEngines.keys()) {
        // Phase X5 (2026-04-28): emit level_up discrete event so clients
        // can trigger the level-up popup + sound + haptic per Bible V8 §5
        // (UI/Popup/Animation/Sound/Haptic Doctrine). Without this, clients
        // must infer level escalation from a state-snapshot diff, which
        // violates Law 1.16 Real-Time Delivery.
        try {
          tableStateHub.emitEvent(tableId, {
            type: 'level_up',
            table_id: tableId,
            tournament_id: this.tournamentId,
            new_level: this.currentLevel,
            previous_level: prevLevel,
            small_blind: level.smallBlind,
            big_blind: level.bigBlind,
            ante: level.ante || 0,
            duration_minutes: this.levelDurationMs(level) / 60000,
            timestamp: Date.now(),
          });
        } catch {
          /* hub broadcast failure is non-fatal */
        }
      }

      // FIX-B (chip race) 2026-07-19 — DISABLED. Two independent audits found
      // this block actively corrupts chip integrity and it has no purpose in a
      // digital engine (stacks are exact integers; there are no physical chips
      // to "color up"). The prior logic (a) triggered on `smallBlind >
      // prevSmallBlind`, i.e. almost EVERY level, treating the small blind as a
      // chip denomination (it is not) and running `stack % smallBlind` which
      // mints/destroys chips each level; and (b) wrote the raced stack back
      // scoped ONLY by user_id (not table_id), overwriting the SAME user's
      // stack at any other cash/tournament table — cross-table chip corruption.
      // Re-enable only behind a real denomination-removal schedule + a
      // table-scoped write-back + a chips-in-play conservation assertion.
      const CHIP_RACE_ENABLED = false;
      const prevLevelData = this.resolveBlindLevel(blindStructure, prevLevel) || blindStructure[0];
      const prevSmallBlind = prevLevelData?.smallBlind || level.smallBlind;
      if (CHIP_RACE_ENABLED && level.smallBlind > prevSmallBlind) {
        try {
          // Gather all tournament player stacks across all tables
          const playerStacks = new Map<string, number>();
          for (const tableId of this.tableEngines.keys()) {
            const { data: seats } = await supabase
              .from('table_seats')
              .select('user_id, stack')
              .eq('table_id', tableId)
              .is('left_at', null);
            if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
            for (const seat of seats || []) {
              if (seat.stack > 0) playerStacks.set(seat.user_id, seat.stack);
            }
          }
          if (playerStacks.size >= 2) {
            const result = this.chipRaceEngine.executeChipRace(
              this.tournamentId,
              playerStacks,
              prevSmallBlind,
              level.smallBlind
            );
            console.log(
              `[Tournament:${this.tournamentId.slice(0, 8)}] Chip race: removed ${prevSmallBlind} denomination, ${result.totalNewChipsDistributed} chips redistributed to ${result.players.filter((p) => p.chipsAwarded > 0).length} players`
            );
            // Update table_seats with new stacks after chip race
            for (const [userId, newStack] of playerStacks) {
              await supabase
                .from('table_seats')
                .update({ stack: newStack })
                .eq('user_id', userId)
                .is('left_at', null);
              if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
            }
            await this.broadcast('chip_race', {
              removedDenomination: prevSmallBlind,
              newSmallestDenomination: level.smallBlind,
              playersAffected: result.players.filter((p) => p.chipsAwarded > 0).length,
            });
            if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
          }
        } catch (crErr) {
          reportError(crErr, `Tournament.${this.tournamentId.slice(0, 8)}.chip_race_error`);
        }
      }

      // Broadcast level_up event to all table pages
      await this.broadcast('level_up', {
        level: this.currentLevel,
        blinds: `${level.smallBlind}/${level.bigBlind}`,
        smallBlind: level.smallBlind,
        bigBlind: level.bigBlind,
        ante: level.ante || 0,
      });
      if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;

      // Entry closure is one database decision for level and minute windows.
      // On a level event this call observes the current_level write above;
      // on a minutes-only event it simply confirms the still-open window and
      // leaves the one DB-relative lifecycle timer armed.
      await this.reconcileTournamentEntryWindow('engine.level_change');
      if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
    } catch (error) {
      if (!this.lifecycleIsCurrent(lifecycle) || this.blindClockTerminalCommitted) return;
      reportError(error, 'Tournament.blind_transition_failed', {
        tournamentId: this.tournamentId,
        pendingLevel: this.pendingBlindTransition?.nextLevel ?? null,
      });
      // Entry reconciliation normally owns its retries. If a later side effect
      // unexpectedly throws after publication, the durable wake still drives it.
      if (committed) this.requestUrgentEliminationSweepAfter(1000);
    } finally {
      this.blindTransitionInFlight = false;
      if (this.lifecycleIsCurrent(lifecycle) && !this.blindClockTerminalCommitted) {
        if (committed) {
          const { level, startedAt: levelStartedAt } = committed;
          // A notification failure cannot consume the only next-level wake.
          if (this.isOnBreak()) {
            this.savedBlindTimerRemaining = this.levelDurationMs(level);
          } else if (isMaintenanceFrozen()) {
            this.blindClockNeedsThawResync = true;
            this.scheduleBlindLevelWake(blindStructure, 1000);
          } else {
            this.startBlindTimer(
              blindStructure,
              this.levelDurationMs(level) - (Date.now() - levelStartedAt)
            );
          }
        } else if (deferredWakeMs !== undefined || this.blindClockNeedsThawResync) {
          if (this.isOnBreak()) this.savedBlindTimerRemaining = 1000;
          else this.scheduleBlindLevelWake(blindStructure, deferredWakeMs ?? 1000);
        } else if (this.pendingBlindTransition) {
          if (this.isOnBreak()) this.savedBlindTimerRemaining = 1000;
          else this.startBlindTimer(blindStructure, 1000);
        }
      }
    }
  }

  private addOnBreakDurationMs(): number {
    // Owner 2026-10-31: every add-on tournament owes one fully parked minute.
    // Historical creator settings cannot lengthen or shorten that minute.
    return 60_000;
  }

  /** The persisted window's final segment is its one add-on break. */
  private addOnBreakStartMs(endsAt: string | null | undefined): number {
    const endMs = Date.parse(String(endsAt ?? ''));
    return Number.isFinite(endMs) ? endMs - this.addOnBreakDurationMs() : Number.NaN;
  }

  private armAddOnBreakEnd(endMs: number): void {
    if (this.addOnBreakEndTimer) this.clearLifecycleTimeout(this.addOnBreakEndTimer);
    this.addOnBreakEndTimer = this.setLifecycleTimeout(
      () => {
        this.addOnBreakEndTimer = null;
        return this.finishAddOnBreak().catch((error) =>
          reportError(error, 'TournamentManagerBase.addon_break_finish_failed')
        );
      },
      Math.max(0, endMs - Date.now())
    );
  }

  /**
   * Reconstruct the add-on break from the durable window. No second flag or
   * entitlement is needed: breakStart = persisted end - 60 seconds.
   * Calling this after resume or thaw therefore restores the same phase rather
   * than granting a new one.
   */
  private scheduleAddOnBreak(endsAt: string | null | undefined): void {
    if (this.tournamentCache?.addon_from_start === true && !this.tournamentEntryWindowClosed)
      return;
    if (this.addOnBreakStartTimer) {
      this.clearLifecycleTimeout(this.addOnBreakStartTimer);
      this.addOnBreakStartTimer = null;
    }
    if (this.addOnBreakEndTimer) {
      this.clearLifecycleTimeout(this.addOnBreakEndTimer);
      this.addOnBreakEndTimer = null;
    }

    const endMs = Date.parse(String(endsAt ?? ''));
    const breakStartMs = this.addOnBreakStartMs(endsAt);
    if (!Number.isFinite(endMs) || !Number.isFinite(breakStartMs) || endMs <= breakStartMs) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Cannot schedule add-on break from deadline ${String(endsAt)}`
        ),
        'TournamentManagerBase.addon_break_deadline_invalid'
      );
      return;
    }

    if (endMs <= Date.now()) {
      if (
        this.tournamentCache?.addon_from_start === true &&
        !this.prizePoolFinalized &&
        endMs - Date.parse(String(this.tournamentCache.addon_period_started_at)) >
          this.addOnBreakDurationMs()
      ) {
        this.dispatchLifecycleCallback(
          () => this.continueFreeBuyClosingDrain(),
          'TournamentManagerBase.addon_closing_drain_failed'
        );
        return;
      }
      if (this.addOnBreakActive) {
        this.dispatchLifecycleCallback(
          () =>
            this.finishAddOnBreak().catch((error) =>
              reportError(error, 'TournamentManagerBase.addon_break_finish_failed')
            ),
          'TournamentManagerBase.addon_break_finish_failed'
        );
      }
      return;
    }
    if (breakStartMs <= Date.now()) {
      this.dispatchLifecycleCallback(
        () =>
          this.beginAddOnBreak(endMs).catch((error) =>
            reportError(error, 'TournamentManagerBase.addon_break_begin_failed')
          ),
        'TournamentManagerBase.addon_break_begin_failed'
      );
      return;
    }

    // The durable window says this break has not started yet. A break that is
    // already active here was begun from a deadline the window has since left
    // behind; see withdrawAddOnBreakBegunBeforeItsStart.
    if (this.addOnBreakActive) this.withdrawAddOnBreakBegunBeforeItsStart();

    this.addOnBreakStartTimer = this.setLifecycleTimeout(() => {
      this.addOnBreakStartTimer = null;
      return this.beginAddOnBreak(endMs).catch((error) =>
        reportError(error, 'TournamentManagerBase.addon_break_begin_failed')
      );
    }, breakStartMs - Date.now());
  }

  private isFreeBuyClosingDrain(
    row: {
      addon_from_start?: boolean;
      addon_period_triggered?: boolean;
      addon_period_started_at?: string | null;
      addon_period_ends_at?: string | null;
      add_on_available?: boolean;
      prize_pool_finalized?: boolean;
      status?: string;
    } | null
  ): boolean {
    return (
      row?.addon_from_start === true &&
      row.addon_period_triggered === true &&
      row.add_on_available === true &&
      row.prize_pool_finalized !== true &&
      row.status === 'RUNNING' &&
      row.addon_period_started_at === null &&
      row.addon_period_ends_at === null
    );
  }

  private async continueFreeBuyClosingDrain(admissionRestored = false): Promise<void> {
    if (this.tournamentCache?.addon_from_start === true && !this.tournamentEntryWindowClosed)
      return;
    if (this.addOnClosingDrainOpening || this.prizePoolFinalized) return;
    // A pause-ready edge from the first restored dealer is not the whole
    // field. resumeLifecycle explicitly continues after every admission and
    // overlapping break has settled; ordinary start callbacks retain their
    // existing scheduler edge until that lifecycle operation finishes.
    if (this.lifecycleOperation && !admissionRestored) {
      this.requestAddOnDeadlineRetry(TournamentManagerBase.ADD_ON_RETRY_MS);
      return;
    }
    if (isMaintenanceFrozen()) {
      this.scheduleAddOnResumeBroadcastRetry();
      return;
    }
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return;
    this.addOnClosingDrainOpening = true;
    this.addOnDrainPending = true;
    this.holdLevelClockForAddOnDrain();
    for (const engine of this.tableEngines.values()) {
      engine.pauseAfterHand(TournamentManagerBase.MAX_HEALTHY_PAUSE_MS, {
        beforeNextHand: true,
        untilResumed: true,
      });
    }
    if (this.addOnPeriodEndTimer) {
      this.clearLifecycleTimeout(this.addOnPeriodEndTimer);
      this.addOnPeriodEndTimer = null;
    }
    const projection =
      'addon_from_start, addon_period_triggered, addon_period_started_at, addon_period_ends_at, add_on_available, prize_pool_finalized, status';
    try {
      const oldStart = this.tournamentCache?.addon_period_started_at;
      const oldEnd = this.tournamentCache?.addon_period_ends_at;
      if (
        oldStart &&
        oldEnd &&
        Date.parse(oldEnd) - Date.parse(oldStart) > this.addOnBreakDurationMs()
      ) {
        const { error } = await supabase
          .from('tournaments')
          .update({ addon_period_started_at: null, addon_period_ends_at: null })
          .eq('id', this.tournamentId)
          .eq('addon_from_start', true)
          .eq('addon_period_triggered', true)
          .eq('prize_pool_finalized', false)
          .eq('status', 'RUNNING')
          .eq('addon_period_started_at', oldStart)
          .eq('addon_period_ends_at', oldEnd);
        if (error) reportError(error, 'TournamentManagerBase.addon_closing_drain_write');
      }
      // Always read back: neither a lost acknowledgement nor a CAS loser may
      // extend an already bounded minute or replay a purchase.
      const { data: state, error } = await supabase
        .from('tournaments')
        .select(projection)
        .eq('id', this.tournamentId)
        .maybeSingle();
      if (!this.lifecycleIsCurrent(lifecycle)) return;
      if (error || !state) throw new Error('Could not prove the FreeBuy closing drain');
      if (this.isFreeBuyClosingDrain(state)) {
        if (this.tournamentCache) {
          this.tournamentCache.addon_period_started_at = null;
          this.tournamentCache.addon_period_ends_at = null;
        }
        if (isMaintenanceFrozen()) {
          this.scheduleAddOnResumeBroadcastRetry();
          return;
        }
        if (!this.areAllTablesParked()) return;
        const start = new Date().toISOString();
        const end = new Date(Date.parse(start) + this.addOnBreakDurationMs()).toISOString();
        const { error: openError } = await supabase
          .from('tournaments')
          .update({ addon_period_started_at: start, addon_period_ends_at: end })
          .eq('id', this.tournamentId)
          .eq('addon_from_start', true)
          .eq('addon_period_triggered', true)
          .eq('prize_pool_finalized', false)
          .eq('add_on_available', true)
          .eq('status', 'RUNNING')
          .is('addon_period_started_at', null)
          .is('addon_period_ends_at', null);
        if (openError) reportError(openError, 'TournamentManagerBase.addon_closing_minute_write');
        const { data: proven, error: proofError } = await supabase
          .from('tournaments')
          .select(projection)
          .eq('id', this.tournamentId)
          .maybeSingle();
        if (!this.lifecycleIsCurrent(lifecycle)) return;
        if (proofError || !proven) throw new Error('Could not prove the FreeBuy closing minute');
        Object.assign(state, proven);
      }
      const startMs = Date.parse(String(state.addon_period_started_at ?? ''));
      const endMs = Date.parse(String(state.addon_period_ends_at ?? ''));
      if (
        state.addon_period_triggered !== true ||
        state.add_on_available !== true ||
        state.prize_pool_finalized === true ||
        state.status !== 'RUNNING' ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs <= startMs ||
        endMs - startMs > this.addOnBreakDurationMs()
      ) {
        throw new Error('FreeBuy closing minute is not durably bounded');
      }
      if (this.tournamentCache) {
        this.tournamentCache.addon_period_started_at = state.addon_period_started_at;
        this.tournamentCache.addon_period_ends_at = state.addon_period_ends_at;
      }
      this.addOnDrainPending = false;
      this.scheduleAddOnPeriodEnd(state.addon_period_ends_at);
      this.scheduleAddOnBreak(state.addon_period_ends_at);
    } catch (error) {
      reportError(error, 'TournamentManagerBase.addon_closing_drain_failed');
      this.requestAddOnDeadlineRetry(TournamentManagerBase.ADD_ON_RETRY_MS);
    } finally {
      this.addOnClosingDrainOpening = false;
    }
  }

  private async beginAddOnBreak(endMs: number): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (
      !lifecycle ||
      !this.lifecycleIsCurrent(lifecycle) ||
      this.prizePoolFinalized ||
      endMs <= Date.now()
    ) {
      return;
    }
    // FreeBuy keeps its early purchase entitlement, but its final minute is
    // still a fully parked minute. Retire the early deadline durably before
    // waiting on hands; the null pair refuses purchases/finalization and is
    // restored before dealers on restart. Never renew a closing minute.
    const startedMs = Date.parse(String(this.tournamentCache?.addon_period_started_at ?? ''));
    if (
      this.tournamentCache?.addon_from_start === true &&
      !this.addOnBreakActive &&
      endMs - startedMs > this.addOnBreakDurationMs()
    ) {
      await this.continueFreeBuyClosingDrain();
      return;
    }
    const maintenanceFrozen = isMaintenanceFrozen();
    this.addOnBreakEndsAtMs = endMs;
    for (const engine of this.tableEngines.values()) engine.holdDealingUntil(endMs);
    if (this.addOnBreakActive) {
      this.armAddOnBreakEnd(endMs);
      return;
    }
    this.addOnBreakActive = true;
    this.addOnBreakOwnsPause = !this.onBreak && !this.handForHandActive;
    // The drain already stopped this clock with the time that was really
    // left. Take that remainder over; measuring again would grant a full level.
    const drainHeldLevelClock = this.addOnDrainHoldsLevelClock;
    this.addOnDrainHoldsLevelClock = false;
    this.addOnBreakOwnsLevelClock = !this.onBreak;
    this.armAddOnBreakEnd(endMs);

    if (this.addOnBreakOwnsLevelClock && !drainHeldLevelClock) this.suspendLevelClock();
    if (this.addOnBreakOwnsPause) {
      const remainingMs = Math.max(1_000, endMs - Date.now());
      for (const engine of this.tableEngines.values()) {
        try {
          engine.pauseAfterHand(remainingMs + TournamentManagerBase.LAST_HAND_GRACE_MS, {
            beforeNextHand: true,
          });
        } catch (error) {
          reportError(error, 'TournamentManagerBase.addon_break_pause');
        }
      }
    }

    if (maintenanceFrozen) {
      // Adopt the durable pause while every dealer is already parked, but do
      // not announce or offer money during maintenance. The thaw callback
      // shifts the same deadline and re-enters this method to extend the hold.
      return;
    }

    if (this.tournamentCache?.addon_from_start === true) {
      await this.broadcast('ADDON_PERIOD_START', {
        message: 'The Add-On Period Has Begun',
        addOnCost: this.tournamentCache.addon_cost || this.tournamentCache.buy_in_amount || 0,
        // What the money core pays (addon_chips; equal to the starting stack on every
        // event created or corrected since Dan's 2026-11-01 ruling).
        addOnChips: this.tournamentCache.addon_chips || this.tournamentCache.starting_chips || 0,
        addOnFee: 0,
        durationSeconds: Math.max(0, Math.ceil((endMs - Date.now()) / 1000)),
        endsAt: new Date(endMs).toISOString(),
      });
      if (!this.lifecycleIsCurrent(lifecycle) || isMaintenanceFrozen()) return;
    }

    await this.broadcast('addon_break', {
      breakDurationMinutes: Math.max(1, Math.ceil((endMs - Date.now()) / 60_000)),
      breakEndsAt: new Date(endMs).toISOString(),
    });
    if (!this.lifecycleIsCurrent(lifecycle) || isMaintenanceFrozen()) return;

    // The same boolean entitlement is used at opening and at the break. The
    // query excludes horses who already took it, so this cannot grant a second
    // add-on; it only gives every still-playing horse its promised timing. The
    // field-sized offer remains admitted by the process-wide scheduler.
    this.lastAddOnOfferAt = Date.now() - TournamentManagerBase.ADD_ON_RETRY_MS;
    this.requestEliminationSweep();
    this.scheduleAddOnRetry();
  }

  private async finishAddOnBreak(): Promise<void> {
    if (!this.addOnBreakActive) {
      this.giveBackAddOnDrainLevelClock();
      return;
    }
    if (isMaintenanceFrozen()) {
      // Keep the pause authority until thaw has shifted and re-read the window;
      // otherwise MaintenanceBreak would resume these tables from under it.
      return;
    }

    const ownsLevelClock = this.addOnBreakOwnsLevelClock;
    this.addOnBreakActive = false;
    this.addOnBreakEndsAtMs = 0;
    this.addOnBreakOwnsLevelClock = false;
    this.addOnBreakOwnsPause = false;
    if (this.addOnBreakEndTimer) {
      this.clearLifecycleTimeout(this.addOnBreakEndTimer);
      this.addOnBreakEndTimer = null;
    }
    if (!this.running) return;

    // Hand-for-hand may have ended while the add-on owned this shared gate.
    // With neither tournament pause remaining, release it even when the
    // add-on originally inherited the parked table from hand-for-hand.
    if (
      !this.successorDrainRequested &&
      !this.onBreak &&
      !this.handForHandActive &&
      !this.mysteryActivationBoundaryPending &&
      !this.stageEndPause
    ) {
      for (const engine of this.tableEngines.values()) {
        try {
          engine.resumeDealing();
        } catch (error) {
          reportError(error, 'TournamentManagerBase.addon_break_resume');
        }
      }
    }

    if (ownsLevelClock && !this.onBreak && !this.stageEndPause) {
      const blindStructure = this.tournamentCache?.blind_structure || [];
      const remaining = this.savedBlindTimerRemaining;
      this.savedBlindTimerRemaining = 0;
      this.startBlindTimer(blindStructure, remaining > 0 ? remaining : undefined);
    }
    this.advanceHandForHandBarrier();
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A BREAK BEGUN INSIDE THE FREEZE HAS NOT BEGUN (2026-10-04)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * The add-on break is the last `addon_break_minutes` of the durable add-on
   * window, and its start is a wall-clock timer. The platform clock stops for
   * the maintenance freeze and fn_thaw_platform then moves
   * `addon_period_ends_at` forward by the frozen duration, so a break whose
   * pre-thaw start fell INSIDE the freeze starts, after the thaw, that same
   * duration later. The timer does not know that. It fired inside the freeze,
   * beginAddOnBreak adopted the pause, and the thaw re-read re-armed the START
   * timer for the shifted deadline but left the adopted break active. Nothing
   * lifted it until the shifted END, so the one-minute break held every table
   * from the thaw to the shifted end with no break announced.
   *
   * Measured 2026-10-04, $100 Freeroll e51546f6: the window opened 11:02:11
   * and runs 58 minutes (57 of entry plus the one-minute break), so its break
   * start fell at 11:59:11, inside the 11:55 freeze; the thawed row ends
   * 12:05:55. Last hand 11:54:07, next hand 12:06:12, on all 44 tables; every
   * other event resumed at 12:01. Same shape on 03ba4530, a7d24468, bfcbea31
   * (2026-10-04), afe0949c, da75d640 (2026-10-03) and 33a093ca (2026-10-02):
   * each dealt zero hands in the five minutes before its add-on break. The
   * hourly $100 Freeroll starts on the hour, so its break start lands in the
   * freeze whenever the window opened within about three minutes of the
   * start.
   *
   * The durable window is the only authority for this phase. When it says the
   * break starts in the future, an active break is given back exactly as
   * finishAddOnBreak gives one back, and the caller arms the start timer for
   * the real deadline. This runs from the thaw re-read while the maintenance
   * break still holds every dealer, so `resumeDealing` only lowers this
   * manager's own pause and the tables resume with the rest of the platform.
   * A break that began before the freeze is never withdrawn: its shifted start
   * is in the past and scheduleAddOnBreak re-enters beginAddOnBreak instead.
   */
  private withdrawAddOnBreakBegunBeforeItsStart(): void {
    if (!this.addOnBreakActive) return;
    const heldUntilMs = this.addOnBreakEndsAtMs;
    const ownsLevelClock = this.addOnBreakOwnsLevelClock;
    this.addOnBreakActive = false;
    this.addOnBreakEndsAtMs = 0;
    this.addOnBreakOwnsLevelClock = false;
    this.addOnBreakOwnsPause = false;
    if (!this.running) return;

    const releasePause =
      !this.successorDrainRequested &&
      !this.onBreak &&
      !this.handForHandActive &&
      !this.mysteryActivationBoundaryPending &&
      !this.stageEndPause;
    for (const engine of this.tableEngines.values()) {
      try {
        // The absolute hold was placed for the deadline that no longer exists.
        engine.releaseDealingHold(heldUntilMs);
        if (releasePause) engine.resumeDealing();
      } catch (error) {
        reportError(error, 'TournamentManagerBase.addon_break_withdraw_resume');
      }
    }

    if (ownsLevelClock && !this.onBreak && !this.stageEndPause) {
      const blindStructure = this.tournamentCache?.blind_structure || [];
      const measured = this.savedBlindTimerRemaining;
      this.savedBlindTimerRemaining = 0;
      this.rearmLevelClockFromThawedAnchor(blindStructure, measured);
    }
    this.advanceHandForHandBarrier();
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A WITHDRAWN BREAK GIVES THE LEVEL CLOCK BACK FROM THE THAWED ROW (2026-10-05)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * The add-on break that was withdrawn above suspended the level clock when it
   * began, INSIDE the freeze. suspendLevelClock measured the remaining time
   * against the pre-freeze anchor, so every minute from the freeze start to the
   * break start was counted as played. Re-arming from that measurement through
   * startBlindTimer burned those minutes, and startBlindTimer also persisted
   * the burned anchor with an unfenced, detached write. The thaw re-read in
   * GameServer runs resyncLevelClockAfterMaintenanceThaw straight after this:
   * when its read beat the detached write, memory followed the correctly
   * thawed anchor and the row was then overwritten with the burned one, so the
   * next restart resumed the level up to the whole freeze short.
   *
   * The add-on break never moved the durable anchor (suspendLevelClock is
   * memory only) and fn_thaw_platform has already shifted it by the frozen
   * duration, so the row IS the correct clock. Nothing is written here. The
   * measured remainder only arms a provisional local wake, and the thaw-resync
   * flag makes the clock follow the durable anchor: the thaw re-read re-arms
   * from it at once, and if that read does not land, the wake itself rereads
   * the anchor before it may publish a level (advanceBlindLevel).
   */
  private rearmLevelClockFromThawedAnchor(
    blindStructure: any[],
    measuredRemainingMs: number
  ): void {
    if (this.blindClockTerminalCommitted || blindStructure.length === 0) return;
    // A publication retry and a booked future start keep their own clocks and
    // never persist an anchor from startBlindTimer.
    if (
      this.pendingBlindTransition ||
      Date.parse(String(this.tournamentCache?.started_at ?? '')) > Date.now()
    ) {
      this.startBlindTimer(
        blindStructure,
        measuredRemainingMs > 0 ? measuredRemainingMs : undefined
      );
      return;
    }
    const current = this.resolveBlindLevel(blindStructure, this.currentLevel) || blindStructure[0];
    const durationMs = this.levelDurationMs(current);
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const armMs =
      measuredRemainingMs > 0
        ? Math.min(Math.max(1000, measuredRemainingMs), durationMs)
        : durationMs;
    this.blindTimerStartedAt = Date.now() - (durationMs - armMs);
    this.blindClockNeedsThawResync = true;
    this.scheduleBlindLevelWake(blindStructure, armMs);
  }

  /**
   * Horses take their add-on when the add-on period opens.
   *
   * Add-ons had NEVER executed in production before this was wired up - the
   * 'addon' wallet_transactions category had no rows in the entire life of the
   * platform - because process_tournament_rebuy's only caller was the SPA and
   * there are no human players yet. The window opened, ADDON_PERIOD_START
   * fired, and nothing ever bought one.
   *
   * Only players holding a LIVE SEAT are offered it. A player between seats
   * during table consolidation has none, and process_tournament_rebuy refuses
   * those outright - because charging them used to grant chips that the seat
   * sync immediately erased (103 add-ons charged on the first window ever run,
   * ~91 of them delivering nothing). Filtering here keeps the refusals out of
   * the log instead of generating one per player.
   *
   * Add-ons are NOT raked, per Dan's rule, so the call books no rake row and
   * the whole amount reaches the prize pool. Horses only; a real player's
   * add-on stays their own decision.
   *
   * NOTE TO ANYONE REWRITING THIS FILE: this method has now been dropped three
   * times by whole-file rewrites built from a stale working copy. It is pinned
   * by TournamentFixes.guard.test.ts, which runs in the deploy gate - if it
   * disappears again the deploy fails rather than the feature silently dying.
   */
  protected async tryTournamentAddOns(): Promise<void> {
    // The held-field pass includes its eligibility reads. A slow snapshot
    // must not spend the ordinary five-second budget before the pool starts.
    // Preparation retains its twenty-second bound. Once captured, purchases
    // stay on this owner until the earlier persisted deadline or existing
    // sweep lifetime. Lifecycle and maintenance remain authoritative.
    const heldOperationStartedAt = Date.now();
    const heldPassEndsAt = heldOperationStartedAt + TournamentManagerBase.ADD_ON_BREAK_PASS_MS;
    const heldPurchaseEndsAt = Math.min(
      Date.parse(String(this.tournamentCache?.addon_period_ends_at ?? '')),
      heldOperationStartedAt + ELIMINATION_SWEEP_STUCK_MS
    );
    const addOnWorkAllowed = () =>
      !isMaintenanceFrozen() &&
      this.running &&
      !this.eliminationSweepSignal?.aborted &&
      (this.eliminationMutationAllowed() ||
        (Date.now() < heldPassEndsAt && this.addOnBreakHoldsTheField(Date.now())));
    if (isMaintenanceFrozen() || !this.tournamentCache?.add_on_available || !addOnWorkAllowed()) {
      return;
    }
    let pendingHorseIds: string[] = [];
    let completedOffers = 0;
    try {
      if (
        this.addOnDrainPending &&
        this.addOnPeriodTriggered &&
        this.tournamentCache.addon_from_start === true
      ) {
        await this.continueFreeBuyClosingDrain();
        return;
      }
      const persistedEndMs = Date.parse(String(this.tournamentCache.addon_period_ends_at ?? ''));
      if (
        this.addOnPeriodTriggered &&
        Number.isFinite(persistedEndMs) &&
        persistedEndMs <= Date.now()
      ) {
        // The exact deadline timer is the normal edge. This scheduler path is
        // its bounded causal recovery when that read/RPC failed or thaw did.
        await this.drivePersistedAddOnDeadline(false);
        return;
      }

      const playerRead = await fetchAllRows<{
        id: string;
        user_id: string;
        add_on: boolean | null;
      }>(
        (cursor, pageSize) => {
          let query = supabase
            .from('tournament_players')
            .select('id, user_id, add_on')
            .eq('tournament_id', this.tournamentId)
            .eq('status', 'playing')
            // A zero stack is an unrecorded bust, not an add-on recipient.
            .gt('chips', 0)
            .order('id', { ascending: true })
            .limit(pageSize);
          if (cursor !== null) query = query.gt('id', cursor);
          return query;
        },
        { label: 'Tournament.addOnPlayers', shouldContinue: addOnWorkAllowed }
      );
      if (!addOnWorkAllowed()) return;
      if (!playerRead.complete) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.ADD_ON_RETRY_MS);
        return;
      }
      const rows = playerRead.rows;
      if (rows.length === 0) return;

      const withoutAddOn = rows
        .filter((r: { add_on?: boolean | null }) => !r.add_on)
        .map((r: { user_id: string }) => r.user_id);
      if (withoutAddOn.length === 0) return;

      const tableRead = await fetchAllRows<{ id: string }>(
        (cursor, pageSize) => {
          let query = supabase
            .from('tables')
            .select('id')
            .eq('tournament_id', this.tournamentId)
            .in('status', ['waiting', 'running', 'RUNNING', 'active'])
            .order('id', { ascending: true })
            .limit(pageSize);
          if (cursor !== null) query = query.gt('id', cursor);
          return query;
        },
        { label: 'Tournament.addOnTables', shouldContinue: addOnWorkAllowed }
      );
      if (!addOnWorkAllowed()) return;
      if (!tableRead.complete) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.ADD_ON_RETRY_MS);
        return;
      }
      const seatRead = await selectInChunks<{ id: string; user_id: string }>(
        tableRead.rows.map((row) => row.id),
        async (batch) => {
          // A bounded table-ID URL can still return more than 1,000 seats.
          const page = await fetchAllRows<{ id: string; user_id: string }>(
            (cursor, pageSize) => {
              let query = supabase
                .from('table_seats')
                .select('id, user_id')
                .in('table_id', batch)
                .is('left_at', null)
                .order('id', { ascending: true })
                .limit(pageSize);
              if (cursor !== null) query = query.gt('id', cursor);
              return query;
            },
            { label: 'Tournament.addOnSeats', shouldContinue: addOnWorkAllowed }
          );
          return {
            data: page.rows,
            error: page.complete ? null : { message: 'add-on seat snapshot incomplete' },
          };
        },
        `Tournament.addOnSeats(${this.tournamentId.slice(0, 8)})`
      );
      if (!addOnWorkAllowed()) return;
      if (!seatRead.complete) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.ADD_ON_RETRY_MS);
        return;
      }
      const seated = new Set(seatRead.rows.map((r) => r.user_id));
      const candidates = withoutAddOn.filter((id) => seated.has(id));
      if (candidates.length === 0) return;

      /* CHUNKED, AND AN UNREADABLE FIELD IS NOT AN EMPTY ONE (2026-09-03).
         At the add-on break of a 500-to-1,000 entrant MTT `candidates` is most
         of the field, past the ~675-id ceiling PostgREST accepts in a URL. The
         error was discarded and an empty result returned early - which is what
         "no horses qualify" looks like, so fleet add-ons silently stopped
         happening in exactly the big fields where they matter. This method has
         a deploy-gate pin precisely because it has silently died three times
         before. */
      const horseRead = await selectInChunks<{ id: string }>(
        candidates,
        (batch) => supabase.from('profiles').select('id').in('id', batch).eq('is_horse', true),
        `Tournament.addOnHorses(${this.tournamentId.slice(0, 8)})`
      );
      if (!addOnWorkAllowed()) return;
      if (!horseRead.complete) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.ADD_ON_RETRY_MS);
        return;
      }
      // Midway Free Buys take the add-on at 90% (2026-11-04); other rooms at 74%.
      const addOnRate = horseAddOnRateFor(this.tournamentCache);
      const eligibleHorseRows = horseRead.rows.filter((horse) =>
        horseTakesAddOn(horse.id, this.tournamentId, addOnRate)
      );
      // The same final minute serves every player. A historical long Free Buy
      // window is recoverable, but never authorizes an early purchase.
      if (!this.addOnBreakHoldsTheField(Date.now())) return;
      const pendingHorseRows = eligibleHorseRows
        .filter((horse) => !this.addOnAttemptedHorseIds.has(horse.id))
        .sort((a, b) => a.id.localeCompare(b.id));
      pendingHorseIds = pendingHorseRows.map((horse) => horse.id);
      // The pending list shrinks after every receipt. A numeric offset into
      // that new list skips players; retain the last identity instead.
      const next = this.addOnBatchCursor
        ? pendingHorseRows.findIndex((horse) => horse.id > this.addOnBatchCursor!)
        : 0;
      const start = Math.max(0, next);
      /* THE ADD-ON BREAK SERVES THE WHOLE FIELD (2026-10-26). Measured on the
         first 60-second break after every funded horse was told to add on:
         Sunrise Bounty, 104 of 186 seated horses bought before the deadline,
         every reply a success. Purchases went out twelve at a time, four in
         flight, then waited ~4.5 s for the next admission's four snapshot
         reads - 1.7 purchases a second against a field that needs three.
         While the break holds every table there is no hand, bust or seat move
         for the work budget to protect, so the whole remaining field is
         offered in this one pass through a bounded pool, until the persisted
         deadline. The canonical RPC still refuses anything it should. */
      if (this.addOnBreakHoldsTheField(Date.now())) {
        const rotated = pendingHorseRows.slice(start).concat(pendingHorseRows.slice(0, start));
        if (rotated.length === 0) return;
        const served = await this.offerAddOnsWhileTheFieldIsHeld(rotated, heldPurchaseEndsAt);
        completedOffers += served.completed;
        if (served.taken > 0 || served.declined.size > 0) {
          console.log(
            `[Tournament:${this.tournamentId.slice(0, 8)}] ADD-ON BREAK: ${served.taken} taken of ${rotated.length}` +
              (served.declined.size > 0
                ? ` - declined: ${[...served.declined.entries()].map(([m, n]) => `${m} x${n}`).join(', ')}`
                : '')
          );
        }
        return;
      }
      // If the pause ended between snapshot and admission, no purchase starts.
      return;
    } catch (err) {
      reportError(err, 'Tournament.tournament_addon_threw');
    } finally {
      const more = pendingHorseIds.some((id) => !this.addOnAttemptedHorseIds.has(id));
      this.lastAddOnOfferPass = { offered: completedOffers, more };
      if (more && this.running && !isMaintenanceFrozen() && !this.prizePoolFinalized) {
        // Twenty seconds is the retry cadence once the field has been served,
        // not a cooldown between pieces of its first offer. Yield each bounded
        // batch to the existing scheduler and continue the same offer now.
        // An entirely ambiguous batch retains the ordinary short retry.
        this.requestAddOnDeadlineRetry(
          completedOffers > 0 || this.eliminationWorkBudgetExpired()
            ? 0
            : TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
        );
      }
    }
  }

  protected async triggerAddOnPeriod(): Promise<void> {
    if (
      !this.tournamentEntryWindowClosed ||
      isMaintenanceFrozen() ||
      this.addOnPeriodTriggered ||
      this.addOnPeriodOpening ||
      this.prizePoolFinalized
    ) {
      return;
    }
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return;
    this.addOnPeriodOpening = true;
    let durableWindowProven = false;

    try {
      // TOURNEY-AUDIT 2026-07-24: persist the flag so a restart mid-add-on
      // restores it (resume() reads addon_period_triggered) instead of
      // re-broadcasting ADDON_PERIOD_START and losing finalizeAfterAddOn.
      // No early Free Buy exception: all offers follow the database-owned
      // entry boundary, then every current dealer must park before the clock.
      this.addOnDrainPending = true;
      this.holdLevelClockForAddOnDrain();
      for (const engine of this.tableEngines.values()) {
        engine.pauseAfterHand(TournamentManagerBase.MAX_HEALTHY_PAUSE_MS, {
          beforeNextHand: true,
          untilResumed: true,
        });
      }
      if (!this.areAllTablesParked()) return;
      if (this.onBreak && !this.breakCountdownStarted) {
        this.pendingAddOnPeriod = true;
        return;
      }
      const requestedStart = new Date().toISOString();
      const requestedStartMs = Date.parse(requestedStart);
      const requestedEndMs = requestedStartMs + this.addOnBreakDurationMs();
      if (!Number.isFinite(requestedEndMs) || requestedEndMs <= requestedStartMs) {
        throw new Error('the requested add-on window does not end after it starts');
      }
      const requestedEnd = new Date(requestedEndMs).toISOString();
      const projection =
        'addon_period_triggered, addon_period_started_at, addon_period_ends_at, add_on_available, prize_pool_finalized, status';

      /* The in-memory latch is deliberately still false. Two database facts
         must be proven first: this exact row accepted the bounded window, and
         a fresh read sees it. The false->true match also makes a lost response
         replayable without extending an already-open offer. */
      const { data: opened, error: openError } = await supabase
        .from('tournaments')
        .update({
          addon_period_triggered: true,
          addon_period_started_at: requestedStart,
          addon_period_ends_at: requestedEnd,
        })
        .eq('id', this.tournamentId)
        .eq('addon_period_triggered', false)
        .eq('prize_pool_finalized', false)
        .eq('add_on_available', true)
        .in('status', ['REGISTERING', 'RUNNING'])
        .select(projection)
        .maybeSingle();
      // Always read after the write attempt. A timeout can mean "the database
      // committed but the response was lost"; throwing here would leave the
      // in-memory latch false even though the durable window is already open.
      const { data: proven, error: proofError } = await supabase
        .from('tournaments')
        .select(projection)
        .eq('id', this.tournamentId)
        .maybeSingle();
      if (!this.lifecycleIsCurrent(lifecycle)) return;
      if (proofError || !proven) {
        throw new Error(
          `could not prove the persisted add-on window: ${proofError?.message ?? 'row not found'}` +
            (openError ? `; write response was also lost: ${openError.message}` : '')
        );
      }

      const startedAt = String(proven.addon_period_started_at ?? '');
      const endsAt = String(proven.addon_period_ends_at ?? '');
      const startMs = Date.parse(startedAt);
      const endMs = Date.parse(endsAt);
      if (
        proven.addon_period_triggered !== true ||
        proven.add_on_available !== true ||
        proven.prize_pool_finalized === true ||
        !['REGISTERING', 'RUNNING'].includes(String(proven.status)) ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs <= startMs ||
        (opened &&
          (Date.parse(String(opened.addon_period_started_at ?? '')) !== startMs ||
            Date.parse(String(opened.addon_period_ends_at ?? '')) !== endMs))
      ) {
        throw new Error('the persisted add-on window failed its exact read-back proof');
      }

      /* A transport error does not tell us whether the UPDATE committed. If
         the fresh row contains the exact timestamps this process proposed,
         this process still owns the one-shot effects. A real compare-and-set
         loser sees a different persisted window and adopts only its timer. */
      const openedByThisProcess =
        !!opened || (!!openError && startMs === requestedStartMs && endMs === requestedEndMs);

      this.addOnPeriodTriggered = true;
      durableWindowProven = true;
      this.addOnAttemptedHorseIds.clear();
      this.addOnBatchCursor = null;
      if (this.tournamentCache) {
        this.tournamentCache.addon_period_started_at = startedAt;
        this.tournamentCache.addon_period_ends_at = endsAt;
      }

      // Schedule the durable close before any notification or table-side
      // effect. A Realtime failure must not strand an open offer forever.
      this.scheduleAddOnPeriodEnd(endsAt);
      this.scheduleAddOnBreak(endsAt);
      this.addOnDrainPending = false;

      // A freeze that began while the CAS/read-back was in flight owns every
      // operational effect. The committed window is safe and thaw will adopt
      // its shifted deadline; do not announce or offer against the frozen one.
      if (isMaintenanceFrozen()) return;

      const addonCost =
        this.tournamentCache?.addon_cost || this.tournamentCache?.buy_in_amount || 0;
      // What the money core pays (addon_chips; equal to the starting stack on every
      // event created or corrected since Dan's 2026-11-01 ruling).
      const addonChips =
        this.tournamentCache?.addon_chips || this.tournamentCache?.starting_chips || 0;
      const rebuyLevelCap =
        this.tournamentCache?.late_reg_levels ?? this.tournamentCache?.rebuy_levels ?? 8;
      const durationSeconds = Math.max(0, Math.ceil((endMs - Date.now()) / 1000));

      // A delayed/lost write response can be recovered after the short window
      // has already elapsed. Adopt its durable state and let the zero-delay
      // close run; do not announce or offer an expired add-on.
      if (durationSeconds <= 0) return;

      // Only the process whose compare-and-set returned the changed row, or
      // whose lost response is proven by its exact proposed timestamps, owns
      // the one-shot announcement and table pause. A true concurrent loser
      // adopts the persisted window and close timer without duplicating them.
      if (!openedByThisProcess) return;

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] ADD-ON PERIOD START - ${durationSeconds} seconds remaining after level ${rebuyLevelCap}, cost: ${addonCost}, chips: ${addonChips}`
      );

      // The client receives the exact persisted offer, price and chip grant.
      // There is no rake on the purchase.
      try {
        await this.broadcast('ADDON_PERIOD_START', {
          message: 'The Add-On Period Has Begun',
          addOnCost: addonCost,
          addOnChips: addonChips,
          addOnFee: 0,
          durationSeconds,
          endsAt,
        });
      } catch (err) {
        // The offer exists independently of Realtime. Keep driving the
        // database-backed add-on path and its close timer.
        reportError(err, 'TournamentManagerBase.addon_period_broadcast');
      }
      if (!this.lifecycleIsCurrent(lifecycle) || isMaintenanceFrozen()) return;

      // Offer the add-on through the process-wide bounded scheduler. A large
      // field must never become an ungoverned loop on the engine event loop.
      this.lastAddOnOfferAt = Date.now() - TournamentManagerBase.ADD_ON_RETRY_MS;
      this.requestEliminationSweep();
      this.scheduleAddOnRetry();
    } catch (err) {
      /* Keep the latch false on any unproven write/read. A later level or hand
         edge can retry; if the write actually committed but its response was
         lost, the read-back branch adopts that existing window without moving
         its end time. */
      if (!durableWindowProven) {
        this.addOnPeriodTriggered = false;
        if (this.addOnDrainPending) {
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.ADD_ON_RETRY_MS);
        }
      }
      reportError(err, 'Tournament.addon_period_open_failed');
    } finally {
      this.addOnPeriodOpening = false;
    }
  }

  /** Close the offer at its exact persisted end time. The persisted clock can
   * be the normal minute or the longer Free Buy window, and makes a restart resume the same
   * clock instead of granting a new window or leaving it open for a level. */
  protected scheduleAddOnPeriodEnd(endsAt: string | null | undefined): void {
    const parsed = Date.parse(String(endsAt || ''));
    if (!Number.isFinite(parsed)) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Cannot schedule an add-on close without a valid persisted deadline`
        ),
        'TournamentManagerBase.addon_period_deadline_invalid'
      );
      return;
    }
    this.armAddOnPeriodEndCheck(Math.max(0, parsed - Date.now()));
  }

  private armAddOnPeriodEndCheck(delayMs: number): void {
    if (this.addOnPeriodEndTimer) this.clearLifecycleTimeout(this.addOnPeriodEndTimer);
    this.addOnPeriodEndTimer = this.setLifecycleTimeout(
      () => {
        this.addOnPeriodEndTimer = null;
        return this.drivePersistedAddOnDeadline(false).catch((err) =>
          reportError(err, 'TournamentManagerBase.addon_period_finalize')
        );
      },
      Math.max(0, delayMs)
    );
  }

  private scheduleAddOnResumeBroadcastRetry(): void {
    if (
      !this.running ||
      this.prizePoolFinalized ||
      this.addOnResumeBroadcastRetryTimer ||
      this.addOnResumeBroadcastRetryAttempts >= 3
    ) {
      return;
    }
    const attempt = ++this.addOnResumeBroadcastRetryAttempts;
    this.addOnResumeBroadcastRetryTimer = this.setLifecycleTimeout(() => {
      this.addOnResumeBroadcastRetryTimer = null;
      return this.drivePersistedAddOnDeadline(true).catch((error) =>
        reportError(error, 'TournamentManagerBase.addon_period_thaw_retry_failed')
      );
    }, attempt * 1_000);
  }

  /**
   * A restart can land after fn_apply_prize_guarantee committed but before the
   * process repriced and announced END. Replay only that idempotent, non-money
   * tail. It is deliberately detached from resume() and bounded to three local
   * attempts, so table-engine restoration never waits on presentation work.
   */
  private scheduleFinalizedAddOnTailReplay(finalPool: number): void {
    if (
      !this.running ||
      !Number.isFinite(finalPool) ||
      finalPool < 0 ||
      this.addOnFinalTailReplayTimer ||
      this.addOnFinalTailReplayAttempts >= 3
    ) {
      return;
    }

    const attempt = ++this.addOnFinalTailReplayAttempts;
    this.addOnFinalTailReplayTimer = this.setLifecycleTimeout(
      async () => {
        this.addOnFinalTailReplayTimer = null;
        if (!this.running || isMaintenanceFrozen()) return;
        if (this.addOnPeriodFinalizing) {
          this.scheduleFinalizedAddOnTailReplay(finalPool);
          return;
        }

        this.addOnPeriodFinalizing = true;
        let retry = false;
        try {
          await this.finishAddOnTail(finalPool);
          this.addOnFinalTailReplayAttempts = 0;
        } catch (error) {
          retry = true;
          reportError(error, 'TournamentManagerBase.addon_final_tail_replay_failed');
        } finally {
          this.addOnPeriodFinalizing = false;
        }
        if (retry) this.scheduleFinalizedAddOnTailReplay(finalPool);
      },
      attempt === 1 ? 0 : attempt * 1_000
    );
  }

  /**
   * Finish the non-money work that follows a durably finalized add-on pool.
   *
   * The guarantee RPC can commit and lose its HTTP response. In that case the
   * tournaments row is the receipt, and this tail must be safe to run from the
   * later read-back as well as from the ordinary success response. Repricing
   * writes the same deterministic entitlement, END is a state-setting client
   * event, and clearing an absent timer is harmless, so every step is
   * idempotent.
   */
  private async finishAddOnTail(finalPool: number, alreadyRepriced = false): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle) || isMaintenanceFrozen()) return;
    if (!Number.isFinite(finalPool) || finalPool < 0) {
      throw new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Cannot finish the add-on tail without a proven durable prize pool (${String(finalPool)})`
      );
    }

    // finalFieldSize(), used by the reprice, deliberately opens only after the
    // pool is final. The database flag was proven before this helper is called.
    this.prizePoolFinalized = true;
    if (this.tournamentCache) {
      this.tournamentCache.prize_pool = finalPool;
      this.tournamentCache.prize_pool_finalized = true;
    }

    if (!alreadyRepriced) {
      const repriced = await this.recalculateEliminatedPrizes(finalPool);
      if (!this.lifecycleIsCurrent(lifecycle) || isMaintenanceFrozen()) return;
      // A partial entitlement pass is not a completed tail. Preserve the
      // existing bounded continuation and its original finalized pool.
      if (!repriced) {
        throw new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Add-on entitlement reprice is incomplete`
        );
      }
    }
    const delivered = await this.broadcast('ADDON_PERIOD_END', {});
    if (!this.lifecycleIsCurrent(lifecycle) || isMaintenanceFrozen()) return;
    await this.finishAddOnBreak();
    if (!this.lifecycleIsCurrent(lifecycle)) return;

    if (this.addOnPeriodEndTimer) {
      this.clearLifecycleTimeout(this.addOnPeriodEndTimer);
      this.addOnPeriodEndTimer = null;
    }
    if (this.addOnResumeBroadcastRetryTimer) {
      this.clearLifecycleTimeout(this.addOnResumeBroadcastRetryTimer);
      this.addOnResumeBroadcastRetryTimer = null;
    }
    if (this.addOnBreakStartTimer) {
      this.clearLifecycleTimeout(this.addOnBreakStartTimer);
      this.addOnBreakStartTimer = null;
    }
    if (this.addOnFinalTailReplayTimer) {
      this.clearLifecycleTimeout(this.addOnFinalTailReplayTimer);
      this.addOnFinalTailReplayTimer = null;
    }
    this.addOnResumeBroadcastRetryAttempts = 0;

    // broadcast() deliberately catches transport failures and reports them as
    // a false receipt so normal game work can continue. END is presentation
    // state that a restart must replay, though: surface the failed receipt
    // only after releasing the break and clearing stale timers, then let the
    // bounded finalized-tail driver try the same idempotent tail again.
    if (!delivered) {
      throw new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] ADDON_PERIOD_END was not delivered`
      );
    }
  }

  /**
   * Re-read the deadline before acting on it. fn_thaw_platform moves an open
   * add-on window forward by the maintenance duration, so an in-memory timer
   * armed before :55 is evidence only that it is time to ask the database.
   * It is never authority to close the shifted offer.
   */
  private async drivePersistedAddOnDeadline(rebroadcastAfterThaw: boolean): Promise<void> {
    if (this.tournamentCache?.addon_from_start === true && !this.tournamentEntryWindowClosed)
      return;
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return;

    const { data: state, error } = await supabase
      .from('tournaments')
      .select(
        'addon_period_triggered, addon_period_started_at, addon_period_ends_at, add_on_available, prize_pool, prize_pool_finalized, status'
      )
      .eq('id', this.tournamentId)
      .maybeSingle();
    if (!this.lifecycleIsCurrent(lifecycle)) return;
    if (error || !state) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Could not re-read the persisted add-on deadline (${error?.message ?? 'row not found'})`
        ),
        'TournamentManagerBase.addon_period_deadline_read_failed'
      );
      // A transient read failure must not discard the only close edge. Keep
      // the retry inside the process-wide work budget rather than polling one
      // timer per tournament.
      this.requestAddOnDeadlineRetry(5_000);
      // The caller asked us to deliver the shifted thaw deadline. A failed
      // read must retain that intent rather than converting its retry into an
      // ordinary close-only check.
      if (rebroadcastAfterThaw) this.scheduleAddOnResumeBroadcastRetry();
      return;
    }

    if (state.prize_pool_finalized === true) {
      // A successful database transaction can outlive a lost RPC response.
      // Accept only the row's finalized flag plus its readable pool as the
      // receipt, then complete the same idempotent tail as the success path.
      const durablePool =
        state.prize_pool === null || state.prize_pool === undefined
          ? Number.NaN
          : Number(state.prize_pool);
      if (!Number.isFinite(durablePool) || durablePool < 0) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Add-on pool is finalized but its durable prize_pool is unreadable (${String(state.prize_pool)})`
          ),
          'TournamentManagerBase.addon_period_final_pool_unreadable'
        );
        if (rebroadcastAfterThaw) this.scheduleAddOnResumeBroadcastRetry();
        return;
      }
      if (isMaintenanceFrozen()) {
        // The thaw callback runs before MaintenanceBreak clears its in-process
        // gate. Defer this non-window tail to the next event-loop turn; the
        // callback itself still fails closed if the gate has not lifted.
        if (rebroadcastAfterThaw) this.scheduleFinalizedAddOnTailReplay(durablePool);
        return;
      }
      if (this.addOnPeriodFinalizing) return;
      this.addOnPeriodFinalizing = true;
      try {
        await this.finishAddOnTail(durablePool);
        if (!this.lifecycleIsCurrent(lifecycle)) return;
      } catch (tailError) {
        reportError(tailError, 'TournamentManagerBase.addon_period_final_tail_failed');
        this.scheduleFinalizedAddOnTailReplay(durablePool);
      } finally {
        this.addOnPeriodFinalizing = false;
      }
      return;
    }
    if (
      state.addon_period_triggered !== true ||
      state.add_on_available !== true ||
      !['REGISTERING', 'RUNNING'].includes(String(state.status))
    ) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Persisted add-on window is no longer an active tournament contract`
        ),
        'TournamentManagerBase.addon_period_contract_invalid'
      );
      return;
    }

    if (
      this.isFreeBuyClosingDrain({
        ...state,
        addon_from_start: this.tournamentCache?.addon_from_start,
      })
    ) {
      await this.continueFreeBuyClosingDrain();
      return;
    }

    const endsAt = String(state.addon_period_ends_at ?? '');
    const endMs = Date.parse(endsAt);
    const startMs = Date.parse(String(state.addon_period_started_at ?? ''));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Persisted add-on window has an invalid start/end pair`
        ),
        'TournamentManagerBase.addon_period_deadline_invalid'
      );
      return;
    }

    this.addOnPeriodTriggered = true;
    if (this.tournamentCache) {
      this.tournamentCache.addon_period_started_at = String(state.addon_period_started_at);
      this.tournamentCache.addon_period_ends_at = endsAt;
    }
    if (
      this.tournamentCache?.addon_from_start === true &&
      endMs - startMs > this.addOnBreakDurationMs() &&
      this.addOnBreakStartMs(endsAt) <= Date.now()
    ) {
      await this.continueFreeBuyClosingDrain();
      return;
    }
    this.scheduleAddOnBreak(endsAt);

    const remainingMs = endMs - Date.now();
    if (remainingMs > 0) {
      this.armAddOnPeriodEndCheck(remainingMs);
      if (rebroadcastAfterThaw) {
        const addOnCost =
          this.tournamentCache?.addon_cost || this.tournamentCache?.buy_in_amount || 0;
        // What the money core pays (addon_chips; equal to the starting stack on every
        // event created or corrected since Dan's 2026-11-01 ruling).
        const addOnChips =
          this.tournamentCache?.addon_chips || this.tournamentCache?.starting_chips || 0;
        const delivered = await this.broadcast('ADDON_PERIOD_START', {
          message: 'The Add-On Period Has Resumed',
          addOnCost,
          addOnChips,
          addOnFee: 0,
          durationSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
          endsAt,
          resumedAfterMaintenance: true,
        });
        if (!this.lifecycleIsCurrent(lifecycle)) return;
        if (delivered) {
          if (this.addOnResumeBroadcastRetryTimer) {
            this.clearLifecycleTimeout(this.addOnResumeBroadcastRetryTimer);
            this.addOnResumeBroadcastRetryTimer = null;
          }
          this.addOnResumeBroadcastRetryAttempts = 0;
        } else {
          this.scheduleAddOnResumeBroadcastRetry();
        }
        // MaintenanceBreak clears the freeze immediately after this thaw
        // callback returns. Queue the offer with the shared scheduler now; if
        // it is admitted before that edge, tryTournamentAddOns fails closed
        // and its ordinary bounded retry retains the work.
        this.lastAddOnOfferAt = Date.now() - TournamentManagerBase.ADD_ON_RETRY_MS;
        this.requestEliminationSweep();
        this.scheduleAddOnRetry();
      }
      return;
    }

    // The old timer can fire while the platform is parked, before the thaw
    // transaction has shifted this row. Never close or announce the end from
    // pre-thaw time; ask the same durable record again after the break.
    if (isMaintenanceFrozen()) {
      return;
    }
    await this.finalizeAfterAddOn();
    if (!this.lifecycleIsCurrent(lifecycle)) return;
    // The add-on is over for good. A drain that stopped the level clock and
    // never reached its break gives it back here; a break that did, already
    // has. Kept out of finalizeAfterAddOn: that method is the money close and
    // nothing about a clock may make it report a failure.
    if (this.prizePoolFinalized) this.giveBackAddOnDrainLevelClock();
  }

  /** Called by the platform thaw after fn_thaw_platform commits and before
   * the first table resumes. Active offers re-arm and every subscribed client
   * receives the new absolute deadline instead of counting down the old one. */
  public async resyncAddOnPeriodAfterMaintenanceThaw(): Promise<void> {
    if (!this.running || !this.addOnPeriodTriggered) return;
    await this.drivePersistedAddOnDeadline(true);
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A LEVEL THAT SPANS THE FREEZE ENDS WHERE THE THAW SAYS (2026-10-02)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * fn_thaw_platform moves `level_started_at` forward by the frozen duration
   * for every RUNNING event that is not on the synchronized break: Spins,
   * Sit-n-Gos, Heads-Up and every event that opts out of the :55 break. The
   * live level wake of such an event is a setTimeout armed from the pre-freeze
   * anchor, and nothing paused it across the freeze.
   *
   * A level that came due INSIDE the freeze was already handled: the wake is
   * held and `blindClockNeedsThawResync` makes it read the shifted anchor.
   * A level that did NOT come due inside the freeze was not. Its wake kept the
   * pre-freeze deadline and fired once the platform was back, the full length
   * of the freeze early, and advanceBlindLevel published the next level then.
   * With a 7-minute freeze (:53 to :00), a level with 9 minutes left at :53
   * went up at :02 against a durable clock that said :09. The publication
   * RPC does not check due time, so nothing downstream caught it.
   *
   * The thaw hook in GameServer calls this after fn_thaw_platform has
   * committed and before any table resumes. It reads the durable row and
   * re-arms the wake from the shifted anchor. The flag is raised before the
   * read, so a wake that fires before the read lands rereads the anchor
   * itself instead of publishing from pre-freeze time. Any read that does not
   * match this clock leaves that flag set; the wake then rereads the row and
   * holds the level on any mismatch, exactly as it does after a held level.
   *
   * The Horse tournament context caches this row for up to 20 s. The thaw has
   * just committed new clock facts to it (the level anchor, an add-on
   * deadline), so the context is told to reread now rather than describe the
   * pre-thaw clock until its TTL runs out.
   */
  public async resyncLevelClockAfterMaintenanceThaw(): Promise<void> {
    if (!this.running) return;
    refreshTournamentBrainContextAfterClockCommit(this.tournamentId);
    // A break suspended this clock and resumeFromBreak re-arms it; the thaw
    // did not shift that row. A transition in flight or a pending
    // publication already rereads the durable clock on its next wake.
    const armed = this.blindTimer;
    if (
      !armed ||
      this.onBreak ||
      this.blindClockTerminalCommitted ||
      this.blindTransitionInFlight ||
      this.pendingBlindTransition
    )
      return;
    const lifecycle = this.lifecycleEpoch.current();
    const level = this.currentLevel;
    this.blindClockNeedsThawResync = true;
    const { data: clock, error } = await supabase
      .from('tournaments')
      .select('id,status,current_level,on_break,level_started_at')
      .eq('id', this.tournamentId)
      .maybeSingle();
    if (
      !this.lifecycleIsCurrent(lifecycle) ||
      this.blindClockTerminalCommitted ||
      this.onBreak ||
      this.blindTimer !== armed ||
      this.blindTransitionInFlight ||
      this.pendingBlindTransition ||
      this.currentLevel !== level
    )
      return;
    const anchor =
      typeof clock?.level_started_at === 'string' ? Date.parse(clock.level_started_at) : NaN;
    if (
      error ||
      clock?.id !== this.tournamentId ||
      clock.status !== 'RUNNING' ||
      clock.on_break === true ||
      clock.current_level !== level ||
      !Number.isFinite(anchor)
    )
      return;
    // Re-arm with the structure the armed wake would have used, never one
    // read from elsewhere. Without it, without the row this manager runs on
    // (levelDurationMs reads its acceleration), or without a real duration,
    // nothing here is changed: the flag stays set and the armed wake rereads
    // the anchor itself. setTimeout(NaN) would fire at once.
    const blindStructure = this.blindWakeStructure;
    if (!this.tournamentCache || !Array.isArray(blindStructure) || blindStructure.length === 0)
      return;
    const current = this.resolveBlindLevel(blindStructure, level) || blindStructure[0];
    const duration = this.levelDurationMs(current);
    if (!Number.isFinite(duration) || duration <= 0) return;
    const remaining = Math.min(duration, duration - (Date.now() - anchor));
    if (!Number.isFinite(remaining)) return;
    this.blindClockNeedsThawResync = false;
    this.blindTimerStartedAt = anchor;
    this.tournamentCache.level_started_at = clock.level_started_at;
    this.scheduleBlindLevelWake(blindStructure, Math.max(1000, remaining));
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A GUARANTEE IS FUNDED, NOT DECLARED (2026-08-27, P0)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * All three sites that close a prize pool used to do this:
   *
   *     const finalPool = effectivePrizePool(freshT.prize_pool, freshT.guaranteed_prize);
   *     await supabase.from('tournaments').update({ prize_pool: finalPool, ... });
   *
   * `effectivePrizePool` is `Math.max`. Where the guarantee beat the entries,
   * the overlay was simply WRITTEN INTO `prize_pool` and then paid out to real
   * wallets. Nothing was debited from anything. The chips did not come from the
   * club treasury, from a reserve, or from any ledger row — they were created
   * by an assignment. Measured: 2,823 completed guaranteed events with no
   * overlay row at all, 1,492 of them accounting for 98,253.32 chips of
   * unfunded overlay, and Midway Union's treasury sitting at -4,346.80.
   *
   * `fn_apply_prize_guarantee` is the correct implementation. In one
   * transaction it takes the row lock, writes a `tournament_guarantee_overlays`
   * row, DEBITS `clubs.chip_treasury` by the overlay, raises a critical
   * `financial_alerts` row if that drives the treasury negative, and only then
   * sets `prize_pool` and `prize_pool_finalized`. It is idempotent twice over —
   * `already_finalized` short-circuits, and the overlay row has ON CONFLICT
   * (tournament_id) — so a retry, a double level-up or a restart cannot fund
   * the same overlay twice.
   *
   * THE POOL COMES BACK FROM THE RPC. Computing one locally and writing it is
   * how the two disagreed in the first place, so this returns the RPC's number
   * or NOTHING. Having ONE implementation is the other half of the fix: three
   * hand-rolled copies of this call is how one of them grew a local fallback.
   *
   * Returns the funded pool, or `null` when the call could not be completed —
   * in which case the caller must NOT invent a pool. A null is reported and
   * leaves the row un-finalized so a later idempotent guarantee attempt can
   * re-drive it; the tournament keeps playing either way, because tournaments
   * run.
   */
  protected async applyPrizeGuarantee(source: string): Promise<number | null> {
    try {
      const { data, error } = await supabase.rpc('fn_apply_prize_guarantee', {
        p_tournament_id: this.tournamentId,
        p_source: source,
      });
      const res = (data ?? {}) as {
        ok?: boolean;
        reason?: string;
        prize_pool?: number | string;
        overlay?: number | string;
        treasury_after?: number | string | null;
        /** 2026-08-29: which bank funded the overlay — 'union' or 'club'. */
        bank_type?: string;
        bank_entity_id?: string;
      };
      if (error || res.ok !== true) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Prize guarantee could not be funded (${error?.message ?? res.reason ?? 'unknown'}) - the pool is NOT being bumped locally; no chips are being created`
          ),
          'Tournament.prize_guarantee_unfunded'
        );
        return null;
      }
      const pool = readTournamentPrizePool(res.prize_pool);
      if (pool === null) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] fn_apply_prize_guarantee returned no readable prize_pool (${JSON.stringify(data ?? null).slice(0, 160)})`
          ),
          'Tournament.prize_guarantee_unreadable_pool'
        );
        return null;
      }
      this.prizePoolFinalized = true;
      if (this.tournamentCache) this.tournamentCache.prize_pool = pool;
      const overlay = Number(res.overlay) || 0;
      if (overlay > 0) {
        // 2026-08-29: overlays fund from the UNION bank for a union-affiliated
        // club and the club treasury only for a standalone club. The RPC says
        // which bank paid; naming the wrong one in a money log is how the next
        // reconciliation chases a debit in a wallet that never moved.
        const bank =
          res.bank_type === 'union' ? `union bank ${res.bank_entity_id ?? ''}` : 'club treasury';
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Guarantee FUNDED via ${source}: overlay ${overlay} debited from the ${bank} (now ${res.treasury_after ?? 'unknown'}), pool ${pool}`
        );
      }
      return pool;
    } catch (err) {
      reportError(err, 'Tournament.prize_guarantee_threw');
      return null;
    }
  }

  protected async finalizeAfterAddOn(): Promise<boolean> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return false;
    if (this.prizePoolFinalized) return true;
    if (this.addOnPeriodFinalizing) return false;
    if (isMaintenanceFrozen()) return false;
    this.addOnPeriodFinalizing = true;

    try {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] ADD-ON PERIOD ENDED at level ${this.currentLevel} - finalizing prize pool`
      );

      const { data, error } = await supabase.rpc('fn_close_tournament_addon_period', {
        p_tournament_id: this.tournamentId,
        p_source: 'engine.addon_period_end',
      });
      if (!this.lifecycleIsCurrent(lifecycle)) return false;
      const result = (data ?? {}) as {
        ok?: boolean;
        reason?: string;
        prize_pool?: number | string;
        ends_at?: string;
      };
      if (error || result.ok !== true) {
        this.prizePoolFinalized = false;
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Atomic add-on close refused: ${error?.message ?? result.reason ?? 'unknown'}`
          ),
          'Tournament.addon_period_close_refused'
        );
        // Re-read the same durable window after an ambiguous response. This
        // is a causal continuation of the live offer, never a second money
        // implementation or a periodic reconstruction sweep.
        if (result.reason === 'addon_period_open' && result.ends_at) {
          this.scheduleAddOnPeriodEnd(result.ends_at);
        } else {
          this.requestAddOnDeadlineRetry(5_000);
        }
        return false;
      }

      const finalPool = readTournamentPrizePool(result.prize_pool);
      if (finalPool === null) {
        this.prizePoolFinalized = false;
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] Atomic add-on close returned no readable prize pool`
          ),
          'Tournament.addon_period_close_unreadable_pool'
        );
        this.requestAddOnDeadlineRetry(5_000);
        return false;
      }
      this.prizePoolFinalized = true;
      if (this.tournamentCache) {
        this.tournamentCache.prize_pool = finalPool;
        this.tournamentCache.prize_pool_finalized = true;
        if (Array.isArray((result as TournamentEntryWindowResult).payout_structure)) {
          this.tournamentCache.payout_structure = (
            result as TournamentEntryWindowResult
          ).payout_structure;
        }
      }
      if (isMaintenanceFrozen()) return false;

      // The add-on RPC wrote the same durable close receipt as the ordinary
      // entry-window close. Re-enter the one receipt consumer so a lost add-on
      // response or a crash during early-finisher top-ups is replayable.
      const repriced = await this.reconcileTournamentEntryWindow('engine.addon_period_reprice');
      if (!this.lifecycleIsCurrent(lifecycle)) return false;
      if (!repriced) {
        this.scheduleFinalizedAddOnTailReplay(finalPool);
        return false;
      }

      await this.finishAddOnTail(finalPool, true);
      if (!this.lifecycleIsCurrent(lifecycle)) return false;
      return true;
    } catch (err) {
      reportError(err, 'TournamentManagerBase.addon_period_finalize_failed');
      const cachedPool = this.tournamentCache?.prize_pool;
      const durablePool =
        cachedPool === null || cachedPool === undefined ? Number.NaN : Number(cachedPool);
      if (this.prizePoolFinalized && Number.isFinite(durablePool) && durablePool >= 0) {
        this.scheduleFinalizedAddOnTailReplay(durablePool);
      } else {
        this.requestAddOnDeadlineRetry(5_000);
      }
      return false;
    } finally {
      this.addOnPeriodFinalizing = false;
    }
  }

  /** Local belt; process-wide admission guarantees no concurrent generation. */
  protected isProcessingEliminations = false;
  /** Wall clock the admitted elimination sweep began at; 0 while none is in flight. */
  protected eliminationSweepStartedAt = 0;
  /**
   * When the oldest bust the bust stage has not yet completed a pass over was
   * first seen (a hand ended with a zero stack); 0 when none is waiting. Reset
   * only by a COMPLETED bust stage, so a sweep that hangs, returns early on
   * every pass, or fails in a loop all leave it running.
   */
  protected bustAwaitingSinceMs = 0;
  /**
   * The awaited step the in-flight elimination sweep last entered, and when.
   * A sweep that stalls logs nothing on its own (Coffee Break Freeroll
   * f5a98d7e, 2026-10-22); the hand-off alert names this step so the stall is
   * attributable to one call.
   */
  protected eliminationSweepStep: string | null = null;
  protected eliminationSweepStepAt = 0;

  protected noteEliminationSweepStep(step: string): void {
    const now = Date.now();
    this.closeEliminationSweepStep(now);
    this.eliminationSweepStep = step;
    this.eliminationSweepStepAt = now;
  }

  /** Observe the step in flight (if any) as finished at `now`. */
  protected closeEliminationSweepStep(now = Date.now()): void {
    const previous = this.eliminationSweepStep;
    const startedAt = this.eliminationSweepStepAt;
    if (previous && typeof startedAt === 'number' && startedAt > 0 && now >= startedAt) {
      eliminationSweepStepMs.observe(now - startedAt, { step: previous });
    }
  }

  // ── Implemented by TournamentManagerEliminations (layer 2/3) ──
  protected abstract startEliminationChecker(): void;
  protected abstract recalculateEliminatedPrizes(finalPrizePool: number): Promise<boolean>;
}
