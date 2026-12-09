import { horseSavedProfilePresence } from '../../services/HorseSavedProfilePresence.js';
import { noteOmahaMathCoreSwitchDelivered } from '../omahaMathCore/OmahaMathCoreSwitchState.js';
import {
  HorseRequestRetentionBudget,
  combineHorseRequestAllowanceMetrics,
  horseRequestAllowanceMetrics,
  type HorseRequestAllowanceMetrics,
} from './requestRetentionBudget.js';
import { markHorseDecisionRejection } from './fallbackReason.js';
import type { HorseOwnPublicHistoryLoader } from './ownPublicHistoryProvenance.js';
import {
  V31ControlClient,
  type V31ControlRequest,
  type V31ControlAck,
} from './v31ReloadControl.js';
import type { StyleSwitchStateMessage } from './styleSwitchDelivery.js';
import type { OptionTrialStateMessage } from './optionTrialDelivery.js';
import {
  isolateMemoryIsValid,
  type IsolateMemorySample,
} from '../../observability/isolateMemory.js';
import {
  recordHorseDecisionWorkerMemory,
  seedHorseDecisionWorkerMemory,
} from '../../observability/engineInstruments.js';
import type { HorseOwnPublicHistoryCacheStatus } from './ownPublicHistory.js';
import {
  liveHorseFeatureAuthority,
  horseFeatureAcceptanceUsable,
} from '../HorseFeatureAuthority.js';
import { liveHorsePhase8GuardAuthority } from '../HorseTournamentCatastropheGuardAuthority.js';
import { HorseOwnPublicHistoryCache } from './ownPublicHistory.js';
import {
  CORRECTIVE_DOMAINS,
  correctiveDomainKey,
} from '../../services/horseCorrectiveReview/domain.js';
import {
  evidenceDigest,
  sha256 as correctiveSha256,
} from '../../services/horseCorrectiveReview/authority.js';
import {
  HORSE_PHASE14_DOMAINS,
  liveHorsePhase14Authorities,
  horsePhase14AuthorityVerdict,
} from '../HorsePhase14Authority.js';
import {
  horseObserverReadContextFromRequest,
  type HorseObserverReadContext,
} from '../HorseObserverReadContext.js';
import type { DecisionOpponentProfilePacket } from '../../services/HorseOpponentMemory.js';
import {
  horsePlanBatchBindingIsValid,
  horsePlanBatchBindingMatchesRequest,
  horsePlanContextFromDecision,
  horsePlanContextMatchesRequest,
  HORSE_PLAN_ISSUE_DISPOSITIONS,
  type HorsePlanBatchBinding,
  type HorsePlanRetirementReason,
} from '../HorsePlanHandIdentity.js';
import {
  horsePlanAcceptanceIsValid,
  horsePlanIssuedBatchDigest,
  type HorsePlanAcceptance,
} from '../HorsePlanEffectReceipt.js';
import { horsePhase6AttributionMismatch } from '../HorsePhase6Attribution.js';
import { horseDecisionRefusalError } from './refusalContext.js';
import { Worker } from 'node:worker_threads';
import { HorseCommittedDecisionTracker } from '../HorseCommittedDecisionTracker.js';
import {
  computeHorseUpgradeActivationManifest,
  isValidHorseUpgradeActivationManifest,
  verifyWorkerUpgradeManifestCompatibility,
  type HorseUpgradeActivationManifest,
} from '../HorseUpgradeActivationManifest.js';
import {
  mergeBrainWatchcounterDeltas,
  noteFire,
  type HorseWatchcounterEntry,
} from '../BrainTelemetry.js';
import { horseDecisionShard } from './shard.js';
import { observeHorsePolicyDecision } from '../HorsePolicyLedgerObserver.js';
import {
  horseDecisionJournalConfigured,
  relayHorseDecisionJournalHealth,
} from '../../services/HorseDecisionJournal.js';
import { horseJournalJson } from '../../services/horseDecisionJournal/record.js';
import { relayBrainTelemetryGapEvent } from '../../services/BrainTelemetryFlush.js';
import { isHorseLifecycleRequest } from '../../services/horseDecisionJournal/lifecycle.js';
import type { HorseDiscardExecutionObservation } from '../../services/horseDecisionJournal/discard.js';
import {
  horseDecisionEffectsMatchRequest,
  horseReferenceWagerWasRetained,
} from '../HorseDecisionEffects.js';

import {
  createHorseExecutionWitness,
  retireHorseExecutionWitness,
  onHorseExecutionFinalized,
} from '../HorseExecutionWitness.js';
import {
  liveHorsePhase8Authority,
  horseAuthorityReceiptIsWellFormed,
} from '../HorseQualifiedAuthority.js';
import { liveHorsePhase10Authority } from '../HorsePhase10Authority.js';
import { HORSE_PHASE11_VARIANTS, liveHorsePhase11Authorities } from '../HorsePhase11Authority.js';
import { isOmahaPolicyVariant } from '../omaha/OmahaVariantPolicyPack.js';
import { HORSE_PHASE12_VARIANTS, liveHorsePhase12Authorities } from '../HorsePhase12Authority.js';
import { isRemainingPolicyVariant } from '../remainingVariants/RemainingVariantPolicyPack.js';
import { HORSE_PHASE13_VARIANTS, liveHorsePhase13Authorities } from '../HorsePhase13Authority.js';
import { isJointVariant } from '../multiway/JointInputBinding.js';
import { plo4LiveReceiptBindingIsValid } from '../plo4/Plo4LivePolicy.js';
import { omahaVariantReceiptBindingIsValid } from '../omaha/OmahaVariantLivePolicy.js';
import { remainingVariantReceiptBindingIsValid } from '../remainingVariants/RemainingVariantLivePolicy.js';
import { jointReceiptBindingIsValid } from '../multiway/JointLivePolicy.js';
import type {
  CommitDecisionEffectsRequest,
  CompletedHandObservation,
  DecidePineappleDiscardRequest,
  DeepHorseDecisionRequest,
  DeepHorseDecisionResult,
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionJobRequest,
  HorseDecisionWorkerAck,
  HorseDecisionWorkerReadiness,
  HorseDecisionWorkerReady,
  HorseDecisionWorkerRequest,
  HorseDecisionWorkerResponse,
  LiveHorseDecisionSnapshot,
  PineappleDiscardResult,
  PineappleDiscardSnapshot,
  HorseDecisionWorkerStatusResult,
} from './protocol.js';
import { horseDecisionSolverStoresAreValid } from './protocol.js';
import {
  DELIVERED_SWITCH_CONFIGS_NONE,
  type DeliveredSwitchConfigs,
  deliveredSwitchConfigsNote,
  deliveredSwitchConfigsPrevious,
  horseDecisionReceiptRefusalForGates,
  omahaMathCoreGate,
  oopReraiseRangeHoldsGate,
  omahaNonNutRaiseInLightningGate,
  omahaPricedRaiseGateCandidates,
  omahaPricedInLightningGateCandidates,
  omahaSlowplayMixInLightningGateCandidates,
  omahaBluffPricedAgainstTheTargetGateCandidates,
  omahaMultiwayIsPricedInTournamentsGateCandidates,
  plo6FacingBetIsPricedGateCandidates,
  plo6FacingBetIsPricedV2GateCandidates,
  plo6FacingBetIsLinePricedGateCandidates,
  omahaStrategyInPlo6GateCandidates,
  horseGovernorSnapshotIsValid,
  horseComputeMetadataIsValid,
  horseSamplingStateIsValid,
  horsePhase7EvidenceMismatch,
} from './responseValidation.js';

export interface WorkerLike {
  postMessage(
    message:
      | HorseDecisionWorkerRequest
      | V31ControlRequest
      | StyleSwitchStateMessage
      | OptionTrialStateMessage
  ): void;
  on(event: 'message', listener: (message: HorseDecisionWorkerResponse) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  terminate(): Promise<number>;
  unref?(): void;
}

/**
 * Per-job options a caller may pass with a decision request.
 *
 * `deadlineMs`: how long this job may spend in queue plus compute before it
 * expires into the caller's fallback, measured from enqueue. A turn-bound
 * caller derives it from the action clock (`decisionDeadline.ts`); absent or
 * invalid, the client's fixed `jobTimeoutMs` applies. The worker-integrity
 * (execution) deadline armed at dispatch is separate and unaffected.
 */
export interface HorseDecisionJobOptions {
  deadlineMs?: number;
}

export interface LiveHorseDecisionWorkerClientOptions {
  ownPublicHistory?: HorseOwnPublicHistoryLoader;
  workerFactory?: () => WorkerLike;
  /** Legacy injection retained for source compatibility; pooled reads are never fetched. */
  opponentProfiles?: (
    snapshot: LiveHorseDecisionSnapshot,
    signal?: AbortSignal
  ) => Promise<
    | import('../HorseOpponentMemory.js').DurableOpponentProfile[]
    | DecisionOpponentProfilePacket
    | undefined
  >;
  /** This client's position among its decision-lane peers (LiveHorseDecisionWorkerPool
   * passes it); reaches the spawned worker so its journal writer opens its own
   * archive instead of sharing one with every other shard. Absent is shard 0,
   * unchanged from before sharding existed. */
  shard?: { index: number; count?: number };
  readyTimeoutMs?: number;
  /** Caller deadline from enqueue and worker-integrity deadline from dispatch. */
  jobTimeoutMs?: number;
  /**
   * How many jobs may be posted to the worker before the one it is running
   * answers. The worker still runs them one at a time, oldest first; see the
   * class comment for why the order does not depend on this being one.
   */
  maxInFlight?: number;
  /**
   * How long an observation or private-capture job may wait, from enqueue,
   * before it expires. Decisions keep `jobTimeoutMs` (the turn clock); see
   * `HORSE_OBSERVATION_DEADLINE_MS` for why the two must not share one.
   */
  observationDeadlineMs?: number;
  /**
   * Sole-worker failure is process-fatal in production. Invoked once, after
   * pending work is rejected and termination has been initiated.
   */
  onFatal?: (error: Error) => void;
}

export type LiveHorseDecisionWorkerPhase = 'starting' | 'ready' | 'stopping' | 'stopped' | 'failed';

export interface LiveHorseDecisionWorkerStatus {
  phase: LiveHorseDecisionWorkerPhase;
  startedAt: number | null;
  readyAt: number | null;
  /**
   * How many jobs this lane will keep posted to the worker at once.
   *
   * Reported because the lane's throughput is `maxInFlight / round trip` and
   * that arithmetic was invisible while the queue drowned: an operator could
   * see 520 queued and 49 expiring a second with no way to tell what the lane
   * was configured to sustain.
   */
  maxInFlight: number;
  retainedRequestBytes?: number | null;
  retainedRequestLimitBytes?: number | null;
  pendingPlanReservations?: number | null;
  requestCapacityRefusals?: number | null;
  queueDepth: number;
  /** Of `queueDepth`, the jobs already posted and waiting on the worker's own port. */
  inFlightJobs: number;
  activeRequestId: number | null;
  activeJobAgeMs: number | null;
  oldestQueuedAgeMs: number | null;
  /**
   * The same age over DECISION jobs only (DECIDE_FAST, DECIDE_DEEP,
   * DECIDE_DISCARD): how long a horse has been waiting for an answer.
   * Observation, effect and mirrored-hand jobs are left out, so a burst of
   * mirror traffic (mirrorCompletedHand) is not read as a horse waiting
   * (HorseLeague's decisionLaneHasHeadroom reads this).
   */
  oldestQueuedDecisionAgeMs: number | null;
  lastCompletedAt: number | null;
  lastComputeMs: number | null;
  completedJobs: number;
  /** Accepted operations whose queue-plus-compute caller deadline elapsed. */
  expiredJobs: number;
  lastExpiredAt: number | null;
  lastExpiredRequestType: HorseDecisionJobRequest['type'] | null;
  lastExpiredPhase: 'queued' | 'active' | null;
  /** Requests rejected at worker validation while its FIFO and runtime stayed healthy. */
  recoverableRequestErrors: number;
  lastRecoverableRequestErrorAt: number | null;
  lastRecoverableRequestErrorType: HorseDecisionJobRequest['type'] | null;
  lastRecoverableRequestError: string | null;
  lastError: string | null;
  solverStores: HorseDecisionWorkerReady['solverStores'] | null;
  solverPolicyArtifact: HorseDecisionWorkerReady['solverPolicyArtifact'] | null;
  governor: HorseDecisionWorkerReady['governor'] | null;
  upgradeManifest?: HorseUpgradeActivationManifest | null;
  statusSampledAt: number | null;
  isolateMemory?: IsolateMemorySample | null;
  isolateMemoryAgeMs?: number | null;
  mainHistoryCache?: HorseOwnPublicHistoryCacheStatus | null;
}

export class HorseDecisionAbortedError extends Error {
  override readonly name = 'AbortError';

  constructor(message = 'horse decision was aborted') {
    super(message);
  }
}

/**
 * The request used its complete queue-plus-compute action budget. This is not
 * an authority cancellation: the turn may still be current and must take the
 * caller's fail-safe action instead of being silently abandoned. A separately
 * measured execution deadline still terminal-fails a genuinely wedged worker.
 */
export class HorseDecisionExpiredError extends Error {
  override readonly name = 'TimeoutError';

  constructor(message = 'horse decision expired before worker dispatch') {
    super(message);
    markHorseDecisionRejection(this, 'expired');
  }
}

type JobResult =
  | FastHorseDecisionResult
  | DeepHorseDecisionResult
  | HorseDecisionWorkerAck
  | HorseDecisionWorkerStatusResult
  | PineappleDiscardResult;

interface QueuedJob {
  request: HorseDecisionJobRequest;
  expected: JobResult['type'];
  resolve: (result: JobResult) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
  settled: boolean;
  enqueuedAt: number;
  /** How long this job may live from enqueue: the caller's turn-clock deadline, or the client's fixed window. */
  callerDeadlineMs: number;
  /** Caller/action-clock deadline measured from enqueue. */
  deadlineTimer: ReturnType<typeof setTimeout> | null;
  /** Worker-integrity deadline measured only after this job is posted. */
  executionTimer: ReturnType<typeof setTimeout> | null;
  /** One poll-turn grace for a worker response already waiting on its port. */
  executionDeadlineCheck: ReturnType<typeof setImmediate> | null;
  /** Queued in the capture lane, ahead of every unposted decision (see HORSE_CAPTURE_LANE_TYPES). */
  captureLane?: boolean;
  /** Queued in the effect lane, ahead of every unposted decision (see HORSE_EFFECT_LANE_TYPES). */
  effectLane?: boolean;
  /** Real-time turn action (`DECIDE_FAST` / `DECIDE_DISCARD`), ahead of background work. */
  turnLane?: boolean;
  /** Background/speculative work (`DECIDE_DEEP`, mirrored completed hands, status refresh). */
  backgroundLane?: boolean;
  keepIssuedPlan?: boolean;
  terminalEffect?: boolean;
}

export interface HorseStreetPrewarmInput {
  fence: string;
  street: 'flop' | 'turn' | 'river';
  board: ReadonlyArray<{ rank: string; suit: string }>;
  variant?: string;
  mode?: 'cash' | 'tournament';
  effectiveStackBB?: number;
}

const activeShardRegistry = {
  count: 0,
  clients: new Map<number, LiveHorseDecisionWorkerClient>(),
};

/** Idle-only street board/solver prewarm routed to the table's decision shard. */
export function prewarmHorseDecisionStreet(input: HorseStreetPrewarmInput): boolean {
  if (!input?.fence || activeShardRegistry.clients.size === 0) return false;
  const count = Math.max(1, activeShardRegistry.count);
  const shardIdx = horseDecisionShard(input.fence, count);
  const client = activeShardRegistry.clients.get(shardIdx) ?? activeShardRegistry.clients.get(0);
  return client ? client.prewarmStreet(input) : false;
}

/** True when the table's decision shard already has queued or active real-time turn jobs. */
export function isHorseDecisionShardBusy(fence: string): boolean {
  if (!fence || activeShardRegistry.clients.size === 0) return false;
  const count = Math.max(1, activeShardRegistry.count);
  const shardIdx = horseDecisionShard(fence, count);
  const client = activeShardRegistry.clients.get(shardIdx) ?? activeShardRegistry.clients.get(0);
  return client ? client.hasPendingTurnJobs() : false;
}

const HORSE_TURN_LANE_TYPES: ReadonlySet<string> = new Set(['DECIDE_FAST', 'DECIDE_DISCARD']);
const HORSE_BACKGROUND_LANE_TYPES: ReadonlySet<string> = new Set(['DECIDE_DEEP', 'STATUS']);
const tablePrefixOfFence = (fence: string): string => {
  const colon = fence.indexOf(':');
  return colon >= 0 ? fence.slice(0, colon) : fence;
};

/**
 * THE JOURNAL'S EVIDENCE DOES NOT WAIT BEHIND THE DECISIONS IT DESCRIBES
 * (2026-09-29, engine c0c986ad).
 *
 * Every job this client posts shares one FIFO and one 8-second caller
 * deadline: a decision, and also the private record of a decision that has
 * ALREADY BEEN MADE (`OBSERVE_EXECUTION`, `OBSERVE_DISCARD_EXECUTION`,
 * `OBSERVE_REQUEST_RETIREMENT`) and the completed-hand observation
 * (`OBSERVE_COMPLETED_HAND`). The decision deadline exists so that an
 * overdue decision becomes the caller's legal fallback. It has no meaning for
 * a record of something that has already happened, and nobody is waiting on
 * one: the caller's only response to its rejection is to count it.
 *
 * Measured on engine-01 (4 vCPU, two physical cores, 1% idle) at 05:15Z to
 * 05:45Z, release c0c986ad, read from `horse_brain_flush_receipts`, the
 * engine's /health and Prometheus:
 *
 *     poker_horse_decision_worker_queue_depth            500 .. 830
 *     poker_horse_decision_worker_oldest_queued_age_ms   6,500 .. 13,700
 *     rate(poker_horse_decision_worker_expired_jobs)     23 .. 48 a second
 *     phase15_journal_capture_unavailable                ~1,900 a minute
 *     phase15_journal_queue_capacity, lock_retry         0, 0
 *
 * The journal itself was healthy (`ready`, 2 of 2 publishers, nothing shed at
 * its own queue). The records never reached it: each one was a job at the
 * tail of a 700-deep FIFO whose head was 8 to 14 seconds old, so it expired
 * unposted and its `.catch` counted `capture_unavailable`. A DECIDE job that
 * expires undispatched makes it worse, because `observeUndispatchedRetirement`
 * enqueues its retirement record at the same tail with the same 8 seconds,
 * at the exact moment the queue is proven to be more than 8 seconds deep, so
 * that record is lost by construction. The calm half hours read 0 and the
 * saturated ones lost 20% of the offered records (15-minute bin 05:15Z:
 * 21,304 capture_unavailable against 106,646 enqueued), so a chain could hold
 * its request and calculation and lack the execution witness or the accepted
 * hand.
 *
 * THE CAPTURE LANE. A job that only writes private evidence is queued ahead of
 * every unposted decision, behind other capture jobs (order among them is
 * unchanged), so it waits only for the jobs already posted to the worker
 * (at most `maxInFlight`, about three seconds at the measured rate) and never
 * for the backlog. It costs the worker well under a millisecond and never
 * touches decision state, so it cannot slow a decision measurably; the lane is
 * bounded, and a job beyond the bound simply queues at the tail like any other
 * rather than being refused.
 *
 * `OBSERVE_COMPLETED_HAND` keeps its place in the FIFO, because the learner it
 * runs reads and writes state that decisions and effect commits also touch and
 * this change does not re-order that. It gets the observation deadline instead
 * of the decision's. It is a few jobs a second, so the longer wait is bounded
 * by volume as well as by time.
 *
 * NOT CLAIMED: this does not create CPU that is not there. engine-01 running at
 * 1% idle with its niced workers at 25 to 30% of a core is a capacity
 * condition and stays one; decisions still expire into their fallbacks
 * (poker_horse_decision_fallbacks_total 137 to 165 a minute in the same
 * window). What changes is that the evidence of what the horses did no longer
 * disappears when they are slow.
 */
const HORSE_CAPTURE_LANE_TYPES: ReadonlySet<string> = new Set([
  'OBSERVE_EXECUTION',
  'OBSERVE_DISCARD_EXECUTION',
  'OBSERVE_REQUEST_RETIREMENT',
]);
/** Mirrored completed hands one client holds at once (mirrorCompletedHand). */
export const HORSE_MIND_MIRROR_MAX_PENDING = 1024;
/** Jobs the capture lane holds at once; past it a job queues at the tail. */
export const HORSE_CAPTURE_LANE_MAX_QUEUED = 1024;
/** Deadline, from enqueue, for observation and capture jobs (never below `jobTimeoutMs`). */
export const HORSE_OBSERVATION_DEADLINE_MS = 60_000;
/**
 * THE ACCEPTED PLAN DOES NOT WAIT BEHIND THE DECISION BACKLOG EITHER
 * (2026-10-16, engine 4c3509e5 / 5780828e).
 *
 * An effect commit is posted only after the table controller accepted the
 * exact wager that issued it, and its retirement only after the decision is
 * finished with. Until today both took the decision FIFO's tail: the commit
 * at the dispatch-barrier index, which is `queue.length` when the barrier
 * opens (after EVERY unposted job, not only the ones it must follow), and the
 * retirement at the plain tail; both carried the 8-second decision deadline.
 *
 * Measured the same day (`horse_brain_telemetry`, 2026-10-16, and engine
 * /health on 4c3509e5):
 *
 *     phase15_plan_commit_posted          262,544
 *     phase15_plan_receipt_applied        262,080   (464 commits never reached the worker)
 *     phase15_plan_refused_*              0         (the worker refused none)
 *     phase15_plan_retirement_unconfirmed 154       (the retirement expired as well)
 *     /health lastExpiredRequestType      COMMIT_DECISION_EFFECTS, phase queued
 *     worker FIFO                         ~100 .. 491 deep, oldest 1.7 .. 6.8 s
 *
 * The worker refused nothing and failed nothing: every posted commit without a
 * receipt is a commit that expired in the queue before dispatch, and its
 * `commit_unconfirmed` retirement then queued at the tail of the same backlog
 * with the same deadline. An accepted wager's plan was lost (the horse plays
 * its later streets without the intent it bet with) and, past the retirement's
 * own expiry, its issue slot stayed open.
 *
 * THE EFFECT LANE. Commit and retirement queue ahead of every unposted job,
 * in arrival order among the front-lane jobs (capture and effect), so they wait
 * only for the jobs already posted to the worker. The ordering the dispatch
 * barrier exists for is kept and strengthened: a commit still precedes the
 * TURN_CHANGE work its own action enqueues (it now also precedes older
 * unposted work). Moving it ahead of older unposted work moves nothing those
 * jobs read: an effect is keyed by its own `plan-hand-v1:<table>:<hand>`, no
 * older job can be a decision of the same horse in the same hand (that seat
 * acted only now), and a second look reads the FAST view it retained, never
 * live plan state. A commit and its own retirement keep their relative order
 * (the retirement is enqueued only after the commit fails). The lane is
 * naturally bounded by the worker's issued-batch bound (128 per shard), so it
 * has no separate cap. Both kinds get the observation deadline: nobody waits
 * on their answer, and FIFO order, not the deadline, is what keeps a commit
 * ahead of the next decision.
 */
const HORSE_EFFECT_LANE_TYPES: ReadonlySet<string> = new Set([
  'COMMIT_DECISION_EFFECTS',
  'RETIRE_DECISION_EFFECTS',
]);
/** The jobs a horse is waiting on for its action (status().oldestQueuedDecisionAgeMs). */
export const HORSE_DECISION_JOB_TYPES: ReadonlySet<HorseDecisionJobRequest['type']> = new Set<
  HorseDecisionJobRequest['type']
>(['DECIDE_FAST', 'DECIDE_DEEP', 'DECIDE_DISCARD']);
const HORSE_OBSERVATION_TYPES: ReadonlySet<string> = new Set([
  ...HORSE_CAPTURE_LANE_TYPES,
  ...HORSE_EFFECT_LANE_TYPES,
  'OBSERVE_COMPLETED_HAND',
]);

/** `shard` reaches the spawned thread as `workerData.shardIndex`, which
 * worker.ts reads so its journal writer opens its own archive/catalog
 * instead of the one every shard shared until 2026-09-28 (see
 * runtimeHorseJournalArchiveOptions and HORSE_DECISION_WORKERS in lane.ts). */
function defaultWorkerFactory(shard?: { index: number; count?: number }): WorkerLike {
  // Production executes compiled JS; `npm run dev` executes this source via
  // tsx and workers inherit that loader. Point each runtime at an entry it can
  // actually open rather than making the development engine fail at boot.
  const entry = import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js';
  return new Worker(new URL(entry, import.meta.url), {
    workerData: shard
      ? {
          shardIndex: shard.index,
          ...(shard.count === undefined ? {} : { shardCount: shard.count }),
        }
      : undefined,
    env: horseDecisionWorkerEnv(process.env),
    resourceLimits: HORSE_DECISION_WORKER_RESOURCE_LIMITS,
  }) as WorkerLike;
}

/**
 * EACH DECISION WORKER OWNS THREE GIGABYTES (2026-11-05, Dan: "give the
 * engine 2-3x more memory than it will ever need"). A worker inherited the
 * process default (about 4 GB on this host) with nothing written down, so
 * nobody could say what a worker was allowed to hold or when it was in
 * trouble. The bounded observer bank (observerReads.ts) keeps a worker under
 * 450 MB of old space; 3 GB is six times that and three times the 940 MB
 * worst case measured before the bound, and eight of them plus the 12 GB main
 * isolate (server/Dockerfile) fit in the 47 GB the host had free at that
 * worst case. Young generation: 64 MB semi-spaces so the floor's short-lived
 * decision objects rarely promote.
 */
export const HORSE_DECISION_WORKER_RESOURCE_LIMITS = Object.freeze({
  maxOldGenerationSizeMb: 3072,
  maxYoungGenerationSizeMb: 64,
});

/**
 * THE DECISION WORKER RUNS THE QUALIFIED BRAIN (2026-10-16).
 *
 * The worker thread's EquityLoadGovernor sampled the worker's OWN event loop,
 * and a decision worker's loop is nothing but the decisions it is running, so
 * any busy worker read its own work as saturation and cut every Monte Carlo
 * read: on 2026-10-16 (release 5780828e) 87.6% of 36,758 live decisions ran
 * at 0.6 and 3.2% at 0.35, while every Phase 10-13 strength league qualified
 * the packs with `EQUITY_GOVERNOR off, scale 1`. The live brain was not the
 * qualified brain. The cut bought almost nothing: in the same journal, at the
 * same hour, a fast decision cost 30.4 ms mean at scale 1 and 28.9 ms at 0.6.
 *
 * So the worker thread starts with the governor off, exactly like the league
 * process and the strength contracts, and every decision journals scale 1.
 * The main thread's own governor is untouched (it governs nothing horse-side
 * since the 2026-09-08 worker move). Capacity is the lane's job: worker count
 * (lane.ts) and keeping analysis off the live CPU (HorseLeague.ts).
 */
export function horseDecisionWorkerEnv(
  parent: NodeJS.ProcessEnv
): Record<string, string | undefined> {
  return { ...parent, EQUITY_GOVERNOR: 'off' };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Main-thread owner of the process-wide single FIFO.
 *
 * ── ONE LANE, NOT ONE MESSAGE AT A TIME (2026-09-11) ────────────────────────
 *
 * This used to post exactly one job and wait for its answer before posting the
 * next, "so worker scheduling cannot reorder RNG-consuming decisions". The
 * order never depended on that. A MessagePort delivers in post order, the
 * worker chains what it receives onto one promise, oldest first, and it answers
 * in that same order. What one-at-a-time really bought was an idle worker:
 * every job paid a full round trip through the MAIN event loop, where the
 * answer waited its turn behind table timers, broadcasts and settlement before
 * the next job could even be posted, and that gap was charged to every
 * decision queued behind it.
 *
 * Production, 2026-09-11 ~11:50 UTC, ~185 tables dealing: 126-156 decisions
 * queued, the oldest 2.6-3.8 s old, the lane finishing about 40 jobs a second
 * at 2-38 ms of compute each, while no engine thread was busier than 60% of a
 * core. Since the 10:55 build the queue had averaged 98-130 deep (it was
 * 2-7 all morning) and horses acted seconds after the think time they chose,
 * so hands dragged for every seat at those tables.
 *
 * Now up to `maxInFlight` jobs are posted ahead, so the worker always has its
 * next job waiting on its own port. Everything else is unchanged:
 *   - FIFO is still enforced: every answer must be for the oldest posted job,
 *     and anything else is terminal protocol corruption, as before.
 *   - An abort or expiry of a posted job sends CANCEL (the worker skips a job
 *     it has not started) and the job stays a FIFO owner until its terminal
 *     answer arrives, exactly as the single active job always did.
 *   - The integrity (execution) clock starts when a job reaches the HEAD of
 *     the posted FIFO, never when it is posted. A job waiting behind a slow
 *     predecessor is not charged that predecessor's compute; charging it would
 *     fail a healthy worker, and a failed worker restarts the whole fleet (see
 *     onJobDeadline).
 *   - The dispatch barrier still holds every post, so an effect commit still
 *     lands before the TURN_CHANGE work it must precede (since 2026-10-16 it
 *     queues in the effect lane, ahead of older unposted work as well; see
 *     HORSE_EFFECT_LANE_TYPES).
 * The worker turns its event loop between jobs (HorseDecisionWorkerRuntime
 * .receive), so a full window can never starve its timers, its CANCEL handling
 * or its governor's sampler.
 */
/**
 * Bounded per-shard witness retention on live engine workers (incident 5dce66d5).
 * 8 shards × 1,024 = 8,192 live/recent decision receipts fleet-wide with a 5-minute
 * TTL (>5× longest hand), preserving in-flight hand binding and duplicate/conflict
 * detection without pinning 65,536 deep frozen witness graphs in V8 Old Space.
 */
export const LIVE_COMMITTED_DECISION_MAX_ENTRIES = 1024;
export const LIVE_COMMITTED_DECISION_TTL_MS = 300_000;

let journalRelaySources = 0;
export class LiveHorseDecisionWorkerClient {
  private readonly journalConfigured = horseDecisionJournalConfigured();
  /** Mirrored completed hands enqueued and not yet answered (mirrorCompletedHand). */
  private pendingMirrors = 0;
  /** Each shard's journal report keeps its own /health slot (HorseDecisionJournal.ts). */
  private readonly journalRelaySource = `shard-${++journalRelaySources}`;
  private retirementCaptureCount = 0;
  private retirementCaptureBytes = 0;
  private readonly committedDecisions = new HorseCommittedDecisionTracker({
    maxEntries: LIVE_COMMITTED_DECISION_MAX_ENTRIES,
    ttlMs: LIVE_COMMITTED_DECISION_TTL_MS,
  });
  private static readonly DEFAULT_READY_TIMEOUT_MS = 90_000;
  private static readonly DEFAULT_JOB_TIMEOUT_MS = 8_000;
  /**
   * Covers a slow main-loop round trip several times over at 2-40 ms of compute
   * per job, and stays small enough that an abort or expiry usually reaches the
   * worker before the job it cancels has started.
   */
  /**
   * ── WHY 4 BECAME 32 (2026-09-11, evening) ─────────────────────────────────
   *
   * The pipeline exists because every job pays a round trip through the MAIN
   * event loop (see the note above this class). Its throughput is therefore
   * `maxInFlight / mainLoopRoundTrip`, and 4 was derived when that round trip
   * was small and ~185 tables were dealing.
   *
   * Measured on engine-01 at 20:2x UTC, 470 tables dealing and 2,646 horses
   * seated after the day's fixes put them back on the floor:
   *
   *     poker_event_loop_delay_p50_ms                     309
   *     poker_main_event_loop_governor_scale              0.2   (already shedding)
   *     poker_horse_decision_worker_event_loop_delay_p50    22   (the worker is NOT busy)
   *     poker_horse_decision_worker_last_compute_ms       0.07 .. 337
   *     poker_horse_decision_worker_queue_depth           ~520
   *     poker_horse_decision_worker_oldest_queued_age_ms  ~8,200 (pinned at the deadline)
   *     poker_horse_decision_worker_expired_jobs          +49 per second
   *     poker_horse_decision_fallbacks_total              13,973
   *
   * Four in flight against a 309 ms round trip is about 13 jobs a second. The
   * queue sat 520 deep with its head at the 8-second caller deadline, so ~49
   * decisions a second EXPIRED, and an expired decision is a seat taking the
   * legal check or fold without thinking. Fourteen thousand hands were played
   * that way. The worker meanwhile ran a 22 ms loop: it was never the
   * constraint, the serialisation was.
   *
   * 32 gives about 100 jobs a second at the same round trip, which is roughly
   * twice the measured shortfall, and it is still bounded: the worker holds at
   * most 32 posted jobs, most of them costing well under a millisecond.
   *
   * NOTHING ELSE MOVES. FIFO ownership, CANCEL on abort or expiry, the
   * integrity clock starting at the HEAD of the posted FIFO, and the dispatch
   * barrier are all independent of the depth - they are pinned in
   * client.test.ts and none of those pins changes here. The one real cost of a
   * deeper pipeline is that a cancel more often arrives after the job it
   * cancels has started, which wastes a sub-millisecond computation.
   *
   * THIS IS NOT A CAPACITY FIX. The main loop is genuinely saturated at 309 ms
   * with its own governor at 0.2, and that is engine-01's three cores against a
   * floor that doubled today. This stops the decision lane being serialised
   * behind that saturation; it does not create headroom that is not there.
   */
  private static readonly DEFAULT_MAX_IN_FLIGHT = 32;
  private static readonly STATUS_INTERVAL_MS = 1_000;
  private readonly worker: WorkerLike;
  private readonly onFatal?: (error: Error) => void;
  private readonly jobTimeoutMs: number;
  private readonly observationDeadlineMs: number;
  private readonly maxInFlight: number;
  private phase: LiveHorseDecisionWorkerPhase = 'starting';
  private readonly startedAt = Date.now();
  private readyAt: number | null = null;
  private solverStores: HorseDecisionWorkerReady['solverStores'] | null = null;
  private solverPolicyArtifact: HorseDecisionWorkerReady['solverPolicyArtifact'] | null = null;
  private governor: HorseDecisionWorkerReady['governor'] | null = null;
  private upgradeManifest: HorseUpgradeActivationManifest | null = null;
  private statusSampledAt: number | null = null;
  private lastError: string | null = null;
  private lastCompletedAt: number | null = null;
  private lastComputeMs: number | null = null;
  private completedJobs = 0;
  private expiredJobs = 0;
  private lastExpiredAt: number | null = null;
  private lastExpiredRequestType: HorseDecisionJobRequest['type'] | null = null;
  private lastExpiredPhase: 'queued' | 'active' | null = null;
  private recoverableRequestErrors = 0;
  private lastRecoverableRequestErrorAt: number | null = null;
  private lastRecoverableRequestErrorType: HorseDecisionJobRequest['type'] | null = null;
  private lastRecoverableRequestError: string | null = null;
  private readonly requestRetention = new HorseRequestRetentionBudget();
  private nextRequestId = 1;
  /** Accepted jobs not yet posted to the worker. */
  private readonly queue: QueuedJob[] = [];
  /**
   * Posted jobs, oldest first. The worker answers them in this order; the head
   * is the job it is running (or about to run).
   */
  private readonly inFlight: QueuedJob[] = [];
  /** Owned by the delivered FAST object; does not retain abandoned results. */
  private readonly planOwners = new WeakMap<
    FastHorseDecisionResult,
    {
      binding: HorsePlanBatchBinding;
      state: 'available' | 'committing' | 'retired';
      confirmedCommit?: { fingerprint: string; ack: HorseDecisionWorkerAck };
    }
  >();
  /** When the current head of `inFlight` became the worker's running job. */
  private activeStartedAt: number | null = null;
  private dispatchHoldDepth = 0;
  /** Insert commits after work queued before the barrier, before causal successors. */
  private priorityInsertIndex: number | null = null;
  private readyPromise: Promise<HorseDecisionWorkerReadiness>;
  private resolveReady!: (readiness: HorseDecisionWorkerReadiness) => void;
  private rejectReady!: (error: Error) => void;
  private stopPromise: Promise<void> | null = null;
  private resolveStop: (() => void) | null = null;
  private rejectStop: ((error: Error) => void) | null = null;
  private shutdownPosted = false;
  private shutdownAcknowledged = false;
  private startupCancellationInProgress = false;
  private fatalNotified = false;
  private terminationPromise: Promise<void> | null = null;
  private readonly ownPublicHistory: HorseOwnPublicHistoryCache | null;
  private readonly readyTimer: ReturnType<typeof setTimeout>;
  private statusTimer: ReturnType<typeof setInterval> | null = null;

  /** Epoch of this client's worker Phase 8 authority, once it has reported. */
  private phase8WorkerEpoch: string | null = null;
  private phase8GuardWorkerEpoch: string | null = null;
  /** P10.3: epoch of this client's worker Phase 10 authority. */
  private phase10WorkerEpoch: string | null = null;
  private featureWorkerEpoch: string | null = null;
  /** P11.3: epoch of this client's worker Phase 11 holders (one per worker). */
  private phase11WorkerEpoch: string | null = null;
  /** P12.3: epoch of this client's worker Phase 12 holders (one per worker). */
  private phase12WorkerEpoch: string | null = null;
  /** P13.3: epoch of this client's worker Phase 13 holders (one per worker). */
  private phase13WorkerEpoch: string | null = null;
  private phase14WorkerEpoch: string | null = null;
  private readonly phase14FastBindings = new Map<
    string,
    { inputDigest: string; readFrameDigest: string }
  >();

  private isolateMemory: IsolateMemorySample | null = null;
  private readonly shardIndex: number | undefined;
  private readonly registeredInPool: boolean;
  private readonly requiresUpgradeManifest: boolean;
  constructor(options: LiveHorseDecisionWorkerClientOptions = {}) {
    this.shardIndex = options.shard?.index ?? 0;
    this.registeredInPool = options.shard !== undefined;
    this.requiresUpgradeManifest = options.workerFactory === undefined;
    if (options.shard) {
      activeShardRegistry.count = Math.max(activeShardRegistry.count, options.shard.count ?? 1);
      activeShardRegistry.clients.set(options.shard.index, this);
    }
    seedHorseDecisionWorkerMemory(this.shardIndex ?? 0);
    this.onFatal = options.onFatal;
    this.ownPublicHistory = options.ownPublicHistory
      ? new HorseOwnPublicHistoryCache(options.ownPublicHistory)
      : null;
    // A lane start (re)admits the main scheduler's copy of the committed
    // release selection. A transient read failure here is a refresh failure,
    // never a withdrawal and never a renewal.
    liveHorsePhase8Authority.refresh();
    liveHorsePhase10Authority.refresh();
    liveHorseFeatureAuthority.refresh();
    for (const variant of HORSE_PHASE11_VARIANTS) liveHorsePhase11Authorities[variant].refresh();
    for (const variant of HORSE_PHASE12_VARIANTS) liveHorsePhase12Authorities[variant].refresh();
    for (const variant of HORSE_PHASE13_VARIANTS) liveHorsePhase13Authorities[variant].refresh();
    for (const domain of HORSE_PHASE14_DOMAINS) liveHorsePhase14Authorities[domain].refresh();
    this.jobTimeoutMs = Math.max(
      1,
      Math.floor(options.jobTimeoutMs ?? LiveHorseDecisionWorkerClient.DEFAULT_JOB_TIMEOUT_MS)
    );
    const observationDeadlineMs = Math.floor(
      options.observationDeadlineMs ?? HORSE_OBSERVATION_DEADLINE_MS
    );
    this.observationDeadlineMs = Math.max(
      this.jobTimeoutMs,
      Number.isSafeInteger(observationDeadlineMs)
        ? observationDeadlineMs
        : HORSE_OBSERVATION_DEADLINE_MS
    );
    const maxInFlight = Math.floor(
      options.maxInFlight ?? LiveHorseDecisionWorkerClient.DEFAULT_MAX_IN_FLIGHT
    );
    this.maxInFlight = Number.isSafeInteger(maxInFlight)
      ? Math.max(1, maxInFlight)
      : LiveHorseDecisionWorkerClient.DEFAULT_MAX_IN_FLIGHT;
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // A caller may queue immediately and await the job rather than ready().
    // Keep the readiness rejection observed without altering its semantics.
    void this.readyPromise.catch(() => undefined);
    this.worker = options.workerFactory
      ? options.workerFactory()
      : defaultWorkerFactory(options.shard);
    this.worker.on('message', (message) => {
      if (!this.startupCancellationInProgress) this.onMessage(message);
    });
    this.worker.on('error', (error) => {
      if (!this.startupCancellationInProgress) this.fail(error);
    });
    this.worker.on('exit', (code) => {
      if (!this.shutdownAcknowledged && this.phase !== 'stopped' && this.phase !== 'failed') {
        this.fail(new Error(`live horse decision worker exited with code ${code}`));
      }
    });
    this.worker.unref?.();
    this.readyTimer = setTimeout(
      () => this.fail(new Error('live horse decision worker READY timed out')),
      options.readyTimeoutMs ?? LiveHorseDecisionWorkerClient.DEFAULT_READY_TIMEOUT_MS
    );
    this.readyTimer.unref?.();
  }

  ready(): Promise<HorseDecisionWorkerReadiness> {
    return this.readyPromise;
  }

  /**
   * Zero-allocation hot-path read of oldest waiting job age (incident 1e532243
   * Phase 6). Avoids status()'s 8x structuredClone(upgradeManifest/solverStores)
   * and O(N) history-cache scans on every horse decision.
   */
  oldestQueuedAgeMs(now = Date.now()): number | null {
    let oldestEnqueuedAt = Infinity;
    for (let i = 1; i < this.inFlight.length; i++) {
      const job = this.inFlight[i]!;
      if (!job.settled && job.enqueuedAt < oldestEnqueuedAt) oldestEnqueuedAt = job.enqueuedAt;
    }
    for (let i = 0; i < this.queue.length; i++) {
      const job = this.queue[i]!;
      if (!job.settled && job.enqueuedAt < oldestEnqueuedAt) oldestEnqueuedAt = job.enqueuedAt;
    }
    return oldestEnqueuedAt === Infinity ? null : Math.max(0, now - oldestEnqueuedAt);
  }

  status(): LiveHorseDecisionWorkerStatus {
    const now = Date.now();
    const active = this.inFlight[0] ?? null;
    // Everything still waiting for its turn: posted jobs behind the head, and
    // jobs not yet posted. The head is running and is reported as active.
    const waiting = [...this.inFlight.slice(1), ...this.queue];
    const oldestOf = (jobs: QueuedJob[]): QueuedJob | null =>
      jobs.reduce<QueuedJob | null>(
        (oldest, job) =>
          job.settled || (oldest && oldest.enqueuedAt <= job.enqueuedAt) ? oldest : job,
        null
      );
    const oldestQueued = oldestOf(waiting);
    const oldestQueuedDecision = oldestOf(
      waiting.filter((job) => HORSE_DECISION_JOB_TYPES.has(job.request.type))
    );
    return {
      phase: this.phase,
      startedAt: this.startedAt,
      readyAt: this.readyAt,
      maxInFlight: this.maxInFlight,
      ...this.requestRetention.status(),
      queueDepth: this.queue.length + this.inFlight.length,
      inFlightJobs: this.inFlight.length,
      activeRequestId: active?.request.requestId ?? null,
      activeJobAgeMs:
        active && this.activeStartedAt !== null ? Math.max(0, now - this.activeStartedAt) : null,
      oldestQueuedAgeMs: oldestQueued ? Math.max(0, now - oldestQueued.enqueuedAt) : null,
      oldestQueuedDecisionAgeMs: oldestQueuedDecision
        ? Math.max(0, now - oldestQueuedDecision.enqueuedAt)
        : null,
      lastCompletedAt: this.lastCompletedAt,
      lastComputeMs: this.lastComputeMs,
      completedJobs: this.completedJobs,
      expiredJobs: this.expiredJobs,
      lastExpiredAt: this.lastExpiredAt,
      lastExpiredRequestType: this.lastExpiredRequestType,
      lastExpiredPhase: this.lastExpiredPhase,
      recoverableRequestErrors: this.recoverableRequestErrors,
      lastRecoverableRequestErrorAt: this.lastRecoverableRequestErrorAt,
      lastRecoverableRequestErrorType: this.lastRecoverableRequestErrorType,
      lastRecoverableRequestError: this.lastRecoverableRequestError,
      lastError: this.lastError,
      solverStores: this.solverStores ? structuredClone(this.solverStores) : null,
      solverPolicyArtifact: this.solverPolicyArtifact
        ? structuredClone(this.solverPolicyArtifact)
        : null,
      governor: this.governor ? { ...this.governor } : null,
      upgradeManifest: this.upgradeManifest ? structuredClone(this.upgradeManifest) : null,
      statusSampledAt: this.statusSampledAt,
      isolateMemory: this.isolateMemory ? { ...this.isolateMemory } : null,
      isolateMemoryAgeMs: this.isolateMemory
        ? Math.max(0, now - this.isolateMemory.sampledAtMs)
        : null,
      mainHistoryCache: this.ownPublicHistory?.status() ?? null,
    };
  }

  /**
   * Hold worker dispatch across one synchronous authoritative table mutation.
   * Requests may still enqueue. A priority effect commit inserted by the
   * callback is therefore guaranteed to run before TURN_CHANGE work emitted
   * synchronously by HandController.performAction.
   */
  runWithDispatchBarrier<T>(fn: () => T): T {
    const outermost = this.dispatchHoldDepth === 0;
    if (outermost) this.priorityInsertIndex = this.queue.length;
    this.dispatchHoldDepth += 1;
    try {
      return fn();
    } finally {
      this.dispatchHoldDepth = Math.max(0, this.dispatchHoldDepth - 1);
      if (outermost) {
        this.priorityInsertIndex = null;
        this.maybeDispatch();
      }
    }
  }

  decideFast(
    snapshot: LiveHorseDecisionSnapshot,
    signal?: AbortSignal,
    options?: HorseDecisionJobOptions
  ): Promise<FastHorseDecisionResult> {
    let snapshotMetrics: HorseRequestAllowanceMetrics;
    try {
      snapshotMetrics = horseRequestAllowanceMetrics(snapshot);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.decideFastInternal(
      structuredClone(snapshot),
      signal,
      options,
      false,
      snapshotMetrics
    );
  }

  /**
   * Internal entry point for `HorseDecisionWorkerLane`, which has already
   * validated `horseRequestAllowanceMetrics(snapshot)` and detached `captured`
   * via `structuredClone`. Eliminates redundant full-tree clones and redundant
   * property-descriptor walks per horse decision (incident 1e532243).
   */
  decideFastDetached(
    captured: LiveHorseDecisionSnapshot,
    signal?: AbortSignal,
    options?: HorseDecisionJobOptions,
    snapshotMetrics?: HorseRequestAllowanceMetrics
  ): Promise<FastHorseDecisionResult> {
    return this.decideFastInternal(captured, signal, options, true, snapshotMetrics);
  }

  private decideFastInternal(
    captured: LiveHorseDecisionSnapshot,
    signal: AbortSignal | undefined,
    options: HorseDecisionJobOptions | undefined,
    alreadyDetached: boolean,
    snapshotMetrics?: HorseRequestAllowanceMetrics
  ): Promise<FastHorseDecisionResult> {
    const startedAt = Date.now();
    const context = horseObserverReadContextFromRequest(captured);
    const callerBudget =
      typeof options?.deadlineMs === 'number' &&
      Number.isFinite(options.deadlineMs) &&
      options.deadlineMs > 0
        ? options.deadlineMs
        : this.jobTimeoutMs;
    const requestId = this.nextRequestId++;
    // The original host owns this private saving-store diagnostic.
    const savedProfilePresence = horseSavedProfilePresence.forSnapshot(captured);
    // Never accept a caller-authored history packet through the snapshot.
    const ownPublicHistory = context
      ? this.ownPublicHistory?.forSnapshot(context, captured.decisionTimeMs)
      : undefined;
    const ownPublicHistoryState = context ? this.ownPublicHistory?.state(context) : undefined;
    const ownPublicHistoryProvenance = context
      ? this.ownPublicHistory?.provenance(context, captured.decisionTimeMs)
      : undefined;
    // The individual worker owns its public reads. A pooled service result
    // cannot establish which horse observed it or its original public cutoff.
    const request: FastHorseDecisionRequest = {
      ...captured,
      type: 'DECIDE_FAST',
      requestId,
      savedProfilePresence,
      ownPublicHistory,
      ownPublicHistoryState,
      ownPublicHistoryProvenance,
    };
    let prevalidated: HorseRequestAllowanceMetrics | undefined;
    if (snapshotMetrics) {
      try {
        const extraMetrics = horseRequestAllowanceMetrics({
          type: 'DECIDE_FAST',
          requestId,
          savedProfilePresence,
          ownPublicHistory,
          ownPublicHistoryState,
          ownPublicHistoryProvenance,
        });
        prevalidated = combineHorseRequestAllowanceMetrics(snapshotMetrics, extraMetrics);
      } catch {
        // Defer refusal to enqueue/reserve so requestCapacityRefusals increments identically.
        prevalidated = undefined;
      }
    }
    return this.enqueue<FastHorseDecisionResult>(
      request,
      'FAST_RESULT',
      signal,
      false,
      Math.max(1, callerBudget - (Date.now() - startedAt)),
      false,
      alreadyDetached,
      prevalidated
    ).then((result) => {
      try {
        if (context)
          this.ownPublicHistory?.acknowledge(context, result.observerHistoryAckDigest ?? null);
      } catch (error) {
        throw markHorseDecisionRejection(error, 'post_result_failed');
      }
      return result;
    });
  }

  decideDeep(
    snapshot: LiveHorseDecisionSnapshot & { rngBefore: number; deepEquity: number },
    signal?: AbortSignal,
    options?: HorseDecisionJobOptions
  ): Promise<DeepHorseDecisionResult> {
    const request: DeepHorseDecisionRequest = {
      ...snapshot,
      type: 'DECIDE_DEEP',
      requestId: this.nextRequestId++,
    };
    return this.enqueue<DeepHorseDecisionResult>(
      request,
      'DEEP_RESULT',
      signal,
      false,
      options?.deadlineMs
    );
  }

  observeCompletedHand(
    observation: CompletedHandObservation,
    signal?: AbortSignal
  ): Promise<HorseDecisionWorkerAck> {
    // The accepted producer calls here only after its authoritative commit.
    // This local reconciliation does not await I/O or delay worker dispatch.
    try {
      if (observation.terminalOnlySourceRelease === undefined)
        this.committedDecisions.observe(observation);
    } catch {
      // Incomplete audit evidence cannot suppress the committed-hand learner.
      noteFire('phase15_hand_binding_internal_error');
    }
    const request = {
      ...observation,
      type: 'OBSERVE_COMPLETED_HAND' as const,
      requestId: this.nextRequestId++,
    };
    return this.enqueue<HorseDecisionWorkerAck>(request, 'ACK', signal);
  }

  /**
   * ONE FLOOR, ONE READ (2026-10-16). The same completed hand, sent to a
   * worker that does NOT own its table so that worker's opponent memory
   * learns it too (lane.ts, "WHAT CHANGES"). The worker recognises a hand it
   * does not own by the shard hash of its fence and only learns from it: no
   * journal record, no accepted-roster transport, no plan or decision state
   * (workerRuntime.ts executeObservation, mindMirror.ts). So none of the
   * owner's audit bookkeeping runs here either, and the private P14.2 roster
   * never leaves its owner.
   *
   * Bounded: at most HORSE_MIND_MIRROR_MAX_PENDING mirrored hands wait in this
   * client at once (about 50 seconds of the whole floor's hands at the
   * measured 19.4 a second). Past that the shard is far behind and the hand
   * is not queued; `horse_mind_mirror_shed` counts it. Never throws, never
   * rejects into the caller: the owner's acknowledgement is the hand's.
   */
  mirrorCompletedHand(observation: CompletedHandObservation): void {
    if (this.pendingMirrors >= HORSE_MIND_MIRROR_MAX_PENDING) {
      noteFire('horse_mind_mirror_shed');
      return;
    }
    const mirror: CompletedHandObservation = { ...observation };
    delete mirror.acceptedActorRoster;
    delete mirror.horseTurnClocks;
    this.mirrorCompletedHandInternal(mirror, false);
  }

  /**
   * Internal fan-out entry point for `HorseDecisionWorkerLane`, which validates
   * and detaches the shared read-only mirror observation ONCE across all
   * non-owner shards instead of repeating `horseRequestAllowance` +
   * `structuredClone` 7 times per completed hand (incident 1e532243).
   */
  mirrorCompletedHandDetached(
    detachedMirror: CompletedHandObservation,
    mirrorMetrics: HorseRequestAllowanceMetrics
  ): void {
    if (this.pendingMirrors >= HORSE_MIND_MIRROR_MAX_PENDING) {
      noteFire('horse_mind_mirror_shed');
      return;
    }
    this.mirrorCompletedHandInternal(detachedMirror, true, mirrorMetrics);
  }

  private mirrorCompletedHandInternal(
    mirror: CompletedHandObservation,
    alreadyDetached: boolean,
    mirrorMetrics?: HorseRequestAllowanceMetrics
  ): void {
    const requestId = this.nextRequestId++;
    const request = {
      ...mirror,
      type: 'OBSERVE_COMPLETED_HAND' as const,
      requestId,
    };
    let prevalidated: HorseRequestAllowanceMetrics | undefined;
    if (mirrorMetrics) {
      try {
        const headerMetrics = horseRequestAllowanceMetrics({
          type: 'OBSERVE_COMPLETED_HAND',
          requestId,
        });
        prevalidated = combineHorseRequestAllowanceMetrics(mirrorMetrics, headerMetrics);
      } catch {
        prevalidated = undefined;
      }
    }
    this.pendingMirrors++;
    let settled: Promise<HorseDecisionWorkerAck>;
    try {
      settled = this.enqueue<HorseDecisionWorkerAck>(
        request,
        'ACK',
        undefined,
        false,
        undefined,
        true,
        alreadyDetached,
        prevalidated
      );
    } catch {
      settled = Promise.reject(new Error('mirror enqueue failed'));
    }
    void settled
      .catch(() => noteFire('horse_mind_mirror_unavailable'))
      .finally(() => {
        this.pendingMirrors--;
      });
  }

  /** Mirrored completed hands this client holds that have not been answered. */
  get pendingMirrorCount(): number {
    return this.pendingMirrors;
  }

  async commitDecisionEffects(
    result: FastHorseDecisionResult,
    acceptance: HorsePlanAcceptance
  ): Promise<HorseDecisionWorkerAck> {
    if (
      !horsePlanBatchBindingIsValid(result.planBinding) ||
      result.planBinding.fastRequestId !== result.requestId ||
      result.planBinding.generation !== result.generation ||
      result.planBinding.fence !== result.fence
    ) {
      return Promise.reject(new Error('Horse plan commit lacks its original FAST binding'));
    }
    // Phase 15.1: the exact controller-accepted wager becomes part of the
    // durable receipt. Without it nothing is posted; the finalizer retires.
    if (!horsePlanAcceptanceIsValid(acceptance, result.planBinding))
      return Promise.reject(new Error('Horse plan commit lacks its exact acceptance'));
    const owner = this.planOwners.get(result);
    // Bound fingerprint work before hashing caller-owned data. A confirmed
    // duplicate reuses its actual worker ACK; it never posts another effect.
    const effectPayloadMetrics = horseRequestAllowanceMetrics({
      planBinding: result.planBinding,
      effects: result.effects,
      acceptance,
    });
    const batchDigest = horsePlanIssuedBatchDigest(result.planBinding, result.effects);
    const fingerprint = JSON.stringify([
      batchDigest,
      acceptance.version,
      acceptance.action,
      acceptance.amount,
      acceptance.witness?.requestId ?? null,
      acceptance.witness?.decisionKey ?? null,
    ]);
    if (
      owner?.confirmedCommit &&
      batchDigest !== null &&
      owner.confirmedCommit.fingerprint === fingerprint &&
      result.planIssueDisposition === 'issued'
    ) {
      return { ...owner.confirmedCommit.ack, planDisposition: 'already_applied_volatile' };
    }
    if (!owner || owner.state !== 'available' || result.planIssueDisposition !== 'issued')
      return Promise.reject(new Error('Horse plan commit has no available client ownership'));
    // Effect acceptance rechecks authority for a selected Phase 8 candidate.
    // Effects issued beside a withdrawn selection retire instead of applying.
    if (!horseFeatureAcceptanceUsable(result.decision)) {
      this.retireDecisionEffects(result, 'decision_finalized');
      return Promise.reject(new Error('Horse plan commit refused: feature authority'));
    }
    const guard = result.decision.tournamentCatastropheGuard;
    if (guard?.applied && liveHorsePhase8GuardAuthority.check(guard.authority) !== 'usable') {
      this.retireDecisionEffects(result, 'decision_finalized');
      return Promise.reject(new Error('Horse plan commit refused: guard authority'));
    }
    const phase8 = result.decision.tournamentPostflop;
    if (phase8?.applied) {
      const verdict = liveHorsePhase8Authority.check(phase8.authority);
      if (verdict !== 'usable') {
        noteFire(`phase8_authority_effects_${verdict}`);
        this.retireDecisionEffects(result, 'decision_finalized');
        return Promise.reject(new Error(`Horse plan commit refused: Phase 8 authority ${verdict}`));
      }
    }
    // P10.3: the same effect law for a selected PLO4 candidate.
    const phase10 = result.decision.plo4Policy;
    if (phase10?.applied) {
      const verdict = liveHorsePhase10Authority.check(phase10.authority);
      if (verdict !== 'usable') {
        noteFire(`phase10_authority_effects_${verdict}`);
        this.retireDecisionEffects(result, 'decision_finalized');
        return Promise.reject(
          new Error(`Horse plan commit refused: Phase 10 authority ${verdict}`)
        );
      }
    }
    // P11.3: the same effect law for a selected PLO5/PLO6/PLO8 candidate,
    // checked at that pack's own gate.
    const phase11 = result.decision.omahaVariantPolicy;
    if (phase11?.applied) {
      const verdict = isOmahaPolicyVariant(phase11.variant)
        ? liveHorsePhase11Authorities[phase11.variant].check(phase11.authority)
        : 'mismatched';
      if (verdict !== 'usable') {
        noteFire(`phase11_authority_effects_${verdict}`);
        this.retireDecisionEffects(result, 'decision_finalized');
        return Promise.reject(
          new Error(`Horse plan commit refused: Phase 11 authority ${verdict}`)
        );
      }
    }
    // P12.3: the same effect law for a selected Short Deck, Pineapple, FLH or
    // FLO8 candidate, checked at that pack's own gate.
    const phase12 = result.decision.remainingVariantPolicy;
    if (phase12?.applied) {
      const verdict = isRemainingPolicyVariant(phase12.variant)
        ? liveHorsePhase12Authorities[phase12.variant].check(phase12.authority)
        : 'mismatched';
      if (verdict !== 'usable') {
        noteFire(`phase12_authority_effects_${verdict}`);
        this.retireDecisionEffects(result, 'decision_finalized');
        return Promise.reject(
          new Error(`Horse plan commit refused: Phase 12 authority ${verdict}`)
        );
      }
    }
    // P13.3: the same effect law for a selected joint candidate, checked at
    // its own variant's gate.
    const phase13 = result.decision.jointPolicy;
    if (phase13?.applied) {
      const verdict = isJointVariant(phase13.variant)
        ? liveHorsePhase13Authorities[phase13.variant].check(phase13.authority)
        : 'mismatched';
      if (verdict !== 'usable') {
        noteFire(`phase13_authority_effects_${verdict}`);
        this.retireDecisionEffects(result, 'decision_finalized');
        return Promise.reject(
          new Error(`Horse plan commit refused: Phase 13 authority ${verdict}`)
        );
      }
    }
    const phase14 = result.decision.correctivePolicy;
    if (phase14?.applied) {
      const verdict = horsePhase14AuthorityVerdict(phase14);
      if (verdict !== 'usable') {
        noteFire(`phase14_authority_effects_${verdict}`);
        this.retireDecisionEffects(result, 'decision_finalized');
        return Promise.reject(
          new Error(`Horse plan commit refused: Phase 14 authority ${verdict}`)
        );
      }
    }
    const requestId = this.nextRequestId++;
    const request: CommitDecisionEffectsRequest = {
      generation: result.generation,
      fence: result.fence,
      type: 'COMMIT_DECISION_EFFECTS',
      requestId,
      planBinding: structuredClone(result.planBinding),
      effects: structuredClone(result.effects),
      acceptance: structuredClone(acceptance),
    };
    const commitHeaderMetrics = horseRequestAllowanceMetrics({
      generation: request.generation,
      fence: request.fence,
      type: request.type,
      requestId: request.requestId,
    });
    const prevalidatedCommitMetrics = combineHorseRequestAllowanceMetrics(
      effectPayloadMetrics,
      commitHeaderMetrics
    );
    // Transfer only after the detached request exists and before enqueue.
    // A caller timeout cannot prove whether the accepted plan applied.
    owner.state = 'committing';
    noteFire('phase15_plan_commit_posted');
    // Worker issue ownership is checked separately. This transport method does
    // not certify table acceptance; Turns retains its exact accepted-wager gate.
    // The three nested fields above are already freshly structuredClone'd, so
    // alreadyDetached=true + prevalidatedCommitMetrics eliminates a redundant
    // full-tree walk and 4th structuredClone on every horse decision commit
    // (incident 1e532243).
    return this.enqueue<HorseDecisionWorkerAck>(
      request,
      'ACK',
      undefined,
      true,
      undefined,
      false,
      true,
      prevalidatedCommitMetrics
    )
      .then((ack) => {
        if (
          batchDigest !== null &&
          (ack.planDisposition === 'applied_volatile' ||
            ack.planDisposition === 'already_applied_volatile')
        ) {
          owner.confirmedCommit = { fingerprint, ack: { ...ack } };
        }
        return ack;
      })
      .catch((error) => {
        // Retirement is ordered after a posted commit, never a blind replay.
        // If that commit applied, the worker preserves its applied terminal state.
        this.retireDecisionEffects(result, 'commit_unconfirmed', true);
        throw error;
      });
  }

  private retireDecisionEffects(
    result: FastHorseDecisionResult,
    reason: HorsePlanRetirementReason = 'decision_finalized',
    afterCommitFailure = false
  ): void {
    const owner = this.planOwners.get(result);
    if (
      !owner ||
      owner.state === 'retired' ||
      (owner.state === 'committing' && !afterCommitFailure)
    )
      return;
    owner.state = 'retired';
    void this.enqueue<HorseDecisionWorkerAck>(
      {
        type: 'RETIRE_DECISION_EFFECTS',
        requestId: this.nextRequestId++,
        generation: owner.binding.generation,
        fence: owner.binding.fence,
        planBinding: structuredClone(owner.binding),
        reason,
      },
      'ACK',
      undefined,
      false,
      undefined,
      false,
      true
    ).catch(() => noteFire('phase15_plan_retirement_unconfirmed'));
  }

  decideDiscard(
    snapshot: PineappleDiscardSnapshot,
    signal?: AbortSignal
  ): Promise<PineappleDiscardResult> {
    const request: DecidePineappleDiscardRequest = {
      ...snapshot,
      type: 'DECIDE_DISCARD',
      requestId: this.nextRequestId++,
    };
    return this.enqueue<PineappleDiscardResult>(request, 'DISCARD_RESULT', signal);
  }

  /** Private audit evidence from the controller's actual accepted discard. */
  observeDiscardExecution(execution: HorseDiscardExecutionObservation): void {
    if (!this.journalConfigured) return;
    try {
      void this.enqueue<HorseDecisionWorkerAck>(
        {
          type: 'OBSERVE_DISCARD_EXECUTION',
          requestId: this.nextRequestId++,
          generation: execution.request.generation,
          fence: execution.request.fence,
          execution: structuredClone(execution),
        },
        'ACK',
        undefined,
        true,
        undefined,
        false,
        true
      ).catch(() => noteFire('phase15_discard_capture_unavailable'));
    } catch {
      noteFire('phase15_discard_capture_unavailable');
    }
  }

  /**
   * Stop accepting new work, drain every already-accepted FIFO entry, then ask
   * the worker to flush and stop its owned services. No abrupt normal path.
   */
  stop(): Promise<void> {
    if (
      this.registeredInPool &&
      this.shardIndex !== undefined &&
      activeShardRegistry.clients.get(this.shardIndex) === this
    ) {
      activeShardRegistry.clients.delete(this.shardIndex);
    }
    this.v31Control?.close(Error('v31_control_worker_stopping'));
    if (this.stopPromise) return this.stopPromise;
    if (this.phase === 'stopped') return Promise.resolve();
    if (this.phase === 'failed') {
      this.stopPromise = this.terminateWorker();
      return this.stopPromise;
    }
    if (this.phase === 'starting') {
      // No live dealer can exist before READY, so there is no accepted hand
      // work to drain. Cancel startup immediately instead of making the
      // process shutdown wait for the 90-second READY fault deadline. This is
      // an intentional termination, not a worker crash, and lets GameServer
      // release leadership inside the process-wide 40-second shutdown bound.
      const error = new HorseDecisionAbortedError(
        'live horse decision worker startup was cancelled by shutdown'
      );
      this.phase = 'stopping';
      clearTimeout(this.readyTimer);
      this.stopStatusTimer();
      this.rejectReady(error);
      for (const job of this.queue.splice(0)) {
        this.requestRetention.release(job.request.requestId);
        this.clearJobDeadline(job);
        this.detachAbort(job);
        if (!job.settled) {
          job.settled = true;
          job.reject(error);
        }
      }
      // Worker events already queued by Node may arrive between terminate()
      // admission and its promise settling. They belong to this intentional
      // cancellation and must not be reclassified as a production crash.
      this.startupCancellationInProgress = true;
      this.shutdownAcknowledged = true;
      this.stopPromise = this.terminateWorker().then(
        () => {
          this.phase = 'stopped';
        },
        (terminationError) => {
          const failure =
            terminationError instanceof Error
              ? terminationError
              : new Error(String(terminationError));
          this.lastError = failure.message;
          this.phase = 'failed';
          throw failure;
        }
      );
      return this.stopPromise;
    }
    this.phase = 'stopping';
    this.stopStatusTimer();
    this.stopPromise = new Promise<void>((resolve, reject) => {
      this.resolveStop = resolve;
      this.rejectStop = reject;
    });
    this.maybeDispatch();
    return this.stopPromise;
  }

  /** True when real-time turn jobs (`DECIDE_FAST` / `DECIDE_DISCARD`) are active or queued. */
  hasPendingTurnJobs(): boolean {
    return (
      this.inFlight.some((j) => !j.settled && HORSE_TURN_LANE_TYPES.has(j.request.type)) ||
      this.queue.some((j) => !j.settled && HORSE_TURN_LANE_TYPES.has(j.request.type))
    );
  }

  /**
   * Idle-only street prewarm: fires only when this shard has zero in-flight
   * and zero queued jobs so it can never delay a live turn decision.
   */
  prewarmStreet(input: HorseStreetPrewarmInput): boolean {
    if (
      this.phase !== 'ready' ||
      this.dispatchHoldDepth > 0 ||
      this.inFlight.length > 0 ||
      this.queue.length > 0 ||
      !Array.isArray(input?.board) ||
      input.board.length < 3 ||
      input.board.length > 5
    ) {
      // Evidence only: a prewarm asked for and not posted. Beside the
      // worker's poker_horse_street_prewarm_total it shows how often the
      // idle-only rule leaves a street unwarmed.
      noteFire('upgrade05_prewarm_refused_seen');
      return false;
    }
    return this.safePost({
      type: 'PREWARM_STREET',
      fence: input.fence,
      street: input.street,
      board: structuredClone(input.board),
      variant: input.variant,
      mode: input.mode,
      effectiveStackBB: input.effectiveStackBB,
    });
  }

  private enqueue<T extends JobResult>(
    request: HorseDecisionJobRequest,
    expected: T['type'],
    signal?: AbortSignal,
    priority = false,
    deadlineMs?: number,
    background = false,
    alreadyDetached = false,
    prevalidatedMetrics?: HorseRequestAllowanceMetrics
  ): Promise<T> {
    if (this.phase === 'stopping' || this.phase === 'stopped') {
      return Promise.reject(
        markHorseDecisionRejection(
          new Error('live horse decision worker is stopping'),
          'shard_stopping'
        )
      );
    }
    if (this.phase === 'failed') {
      return Promise.reject(
        markHorseDecisionRejection(
          new Error(this.lastError ?? 'live horse decision worker failed'),
          'shard_failed'
        )
      );
    }
    if (signal?.aborted) return Promise.reject(new HorseDecisionAbortedError());

    let reserved = false;
    try {
      this.requestRetention.reserve(request, prevalidatedMetrics);
      reserved = true;
      // The allowance owns detached data; later caller mutation cannot enlarge it.
      if (!alreadyDetached) request = structuredClone(request);
    } catch (error) {
      if (reserved) this.requestRetention.release(request.requestId);
      return Promise.reject(markHorseDecisionRejection(error, 'enqueue_failed'));
    }
    return new Promise<T>((resolve, reject) => {
      const enqueuedAt = Date.now();
      // THE DECISION DEADLINE IS THE TURN CLOCK (2026-09-17): a caller that
      // knows how much of the turn is left passes it (decisionDeadline.ts);
      // everything else keeps the fixed window. The execution (worker-
      // integrity) deadline armed at dispatch is still `jobTimeoutMs` and
      // does not move with this number.
      const callerDeadlineMs =
        typeof deadlineMs === 'number' && Number.isFinite(deadlineMs) && deadlineMs > 0
          ? Math.floor(deadlineMs)
          : HORSE_OBSERVATION_TYPES.has(request.type)
            ? this.observationDeadlineMs
            : this.jobTimeoutMs;
      const isTurn = HORSE_TURN_LANE_TYPES.has(request.type);
      const isBackground = background || HORSE_BACKGROUND_LANE_TYPES.has(request.type);
      const job: QueuedJob = {
        request,
        expected,
        resolve: (result) => resolve(result as T),
        reject,
        signal,
        settled: false,
        enqueuedAt,
        callerDeadlineMs,
        deadlineTimer: null,
        executionTimer: null,
        executionDeadlineCheck: null,
        ...(isTurn ? { turnLane: true } : {}),
        ...(isBackground ? { backgroundLane: true } : {}),
      };
      job.deadlineTimer = setTimeout(() => this.onJobDeadline(job), callerDeadlineMs);
      job.deadlineTimer.unref?.();
      if (signal) {
        job.abortListener = () => this.abort(job);
        signal.addEventListener('abort', job.abortListener, { once: true });
      }
      const capture = HORSE_CAPTURE_LANE_TYPES.has(request.type);
      const frontIndex =
        capture || HORSE_EFFECT_LANE_TYPES.has(request.type)
          ? this.frontLaneInsertIndex(capture)
          : null;
      if (frontIndex !== null) {
        if (capture) job.captureLane = true;
        else job.effectLane = true;
        this.queue.splice(frontIndex, 0, job);
        // Keep the barrier pointing at the same job it pointed at.
        if (this.priorityInsertIndex !== null && frontIndex <= this.priorityInsertIndex)
          this.priorityInsertIndex += 1;
      } else if (priority && this.priorityInsertIndex !== null) {
        this.queue.splice(this.priorityInsertIndex, 0, job);
        this.priorityInsertIndex += 1;
      } else if (isTurn && this.priorityInsertIndex === null) {
        const turnIndex = this.turnLaneInsertIndex(request.fence);
        this.queue.splice(turnIndex, 0, job);
      } else {
        this.queue.push(job);
      }
      this.maybeDispatch();
    });
  }

  /**
   * Real-time turn priority: `DECIDE_FAST` and `DECIDE_DISCARD` queue behind
   * front-lane (`capture`/`effect`), earlier turn-lane jobs, and same-table
   * causal `OBSERVE_COMPLETED_HAND` jobs, but ahead of background jobs
   * (`DECIDE_DEEP`, mirrored completed hands, status polls, and other-table
   * observations).
   */
  private turnLaneInsertIndex(fence: string): number {
    const tablePrefix = tablePrefixOfFence(fence);
    let index = 0;
    while (index < this.queue.length) {
      const existing = this.queue[index]!;
      if (existing.backgroundLane) break;
      if (
        existing.request.type === 'OBSERVE_COMPLETED_HAND' &&
        tablePrefixOfFence(existing.request.fence) !== tablePrefix
      ) {
        break;
      }
      index++;
    }
    return index;
  }

  /** After the capture and effect jobs already waiting, in arrival order; null
   * for a capture job once the capture lane holds its bound. */
  private frontLaneInsertIndex(capture: boolean): number | null {
    let index = 0;
    let captures = 0;
    while (
      index < this.queue.length &&
      (this.queue[index].captureLane || this.queue[index].effectLane)
    ) {
      if (this.queue[index].captureLane) captures++;
      index++;
    }
    return capture && captures >= HORSE_CAPTURE_LANE_MAX_QUEUED ? null : index;
  }

  private abort(job: QueuedJob): void {
    if (job.settled) return;
    job.settled = true;
    this.detachAbort(job);
    job.reject(new HorseDecisionAbortedError());

    if (this.inFlight.includes(job)) {
      // HorseLogic is synchronous and cannot be interrupted mid-instruction.
      // A posted job's response is therefore stale-discarded; CANCEL still
      // lets the worker skip the request when it has not started yet.
      this.safePost({ type: 'CANCEL', requestId: job.request.requestId });
      return;
    }

    const index = this.queue.indexOf(job);
    if (index >= 0) {
      this.queue.splice(index, 1);
      this.requestRetention.release(job.request.requestId);
    }
    this.clearJobDeadline(job);
    this.observeUndispatchedRetirement(job, 'cancelled');
    this.maybeDispatch();
  }

  /** Only an actual admitted client job can enter this route. It reports the
   * observed queue retirement and never asks the worker to decide expired work.
   * Admission and terminal evidence remain best effort within explicit bounds. */
  private observeUndispatchedRetirement(job: QueuedJob, outcome: 'cancelled' | 'expired'): void {
    if (!this.journalConfigured || !isHorseLifecycleRequest(job.request)) return;
    try {
      const encoded = horseJournalJson(job.request);
      const bytes = Buffer.byteLength(encoded);
      if (
        this.retirementCaptureCount >= 64 ||
        this.retirementCaptureBytes + bytes > 4 * 1024 * 1024
      ) {
        noteFire('phase15_journal_queue_capacity');
        return;
      }
      const retiredRequest = JSON.parse(encoded);
      this.retirementCaptureCount++;
      this.retirementCaptureBytes += bytes;
      void this.enqueue<HorseDecisionWorkerAck>(
        {
          type: 'OBSERVE_REQUEST_RETIREMENT',
          requestId: this.nextRequestId++,
          generation: retiredRequest.generation,
          fence: retiredRequest.fence,
          retiredRequest,
          outcome,
        },
        'ACK'
      )
        .catch(() => noteFire('phase15_journal_capture_unavailable'))
        .finally(() => {
          this.retirementCaptureCount--;
          this.retirementCaptureBytes -= bytes;
        });
    } catch {
      noteFire('phase15_journal_capture_unavailable');
    }
  }

  private maybeDispatch(): void {
    const canDispatch =
      this.phase === 'ready' || (this.phase === 'stopping' && this.readyAt !== null);
    if (this.dispatchHoldDepth > 0 || !canDispatch) return;
    const backgroundCeiling = this.maxInFlight >= 16 ? this.maxInFlight - 8 : this.maxInFlight;
    while (this.queue.length > 0 && this.inFlight.length < this.maxInFlight) {
      const head = this.queue[0]!;
      if (head.settled) {
        this.queue.shift();
        continue;
      }
      if (
        head.backgroundLane &&
        this.phase !== 'stopping' &&
        this.inFlight.length >= backgroundCeiling
      ) {
        break;
      }
      const job = this.queue.shift()!;
      this.inFlight.push(job);
      if (this.inFlight.length === 1) this.startExecutionClock(job);
      if (!this.safePost(job.request)) return;
    }
    if (
      this.phase === 'stopping' &&
      !this.shutdownPosted &&
      this.inFlight.length === 0 &&
      this.queue.length === 0
    ) {
      this.shutdownPosted = true;
      this.safePost({ type: 'SHUTDOWN' });
    }
  }

  /**
   * The enqueue timer is the table/action-clock budget. A separate timer starts
   * when a job becomes the worker's running job - the head of the posted FIFO -
   * so a request that spent most of that budget waiting, in either queue,
   * cannot be mistaken for a wedged worker after only a few milliseconds of
   * actual execution. A real wedge is still terminal after a full worker
   * execution budget.
   */
  private startExecutionClock(job: QueuedJob): void {
    this.activeStartedAt = Date.now();
    job.executionTimer = setTimeout(() => this.onExecutionDeadline(job), this.jobTimeoutMs);
    job.executionTimer.unref?.();
  }

  /** The head's terminal answer arrived: retire it and start its successor's clock. */
  /**
   * ONE REFUSED DECISION NEVER TAKES DOWN THE ENGINE (2026-10-22).
   *
   * Every engine crash on record - 18 on 2026-10-18 (reference_shape) and 13
   * on 2026-10-22 (route_gate), across every archived log since 2026-10-07 -
   * was this client refusing ONE decision's receipt and escalating it through
   * fail() to onFatal, which drains and restarts the whole process: every
   * table, every live hand, for one horse's one turn. The worker that
   * answered is alive and its FIFO and lifecycle fence are intact (those
   * transport checks still run, and stay fatal, above); only the content of
   * this answer is refused.
   *
   * So a refused decision is isolated exactly as a recoverable request error
   * already is: the job is retired and rejected to its own caller, whose
   * existing liveness fallback checks or folds that seat
   * (ServerTableEngineTurns, horse_decision_worker_failed is reported there),
   * and the queue keeps dispatching. A plan the worker issued for the refused
   * decision is retired with its own binding when that binding is valid, so
   * no staged effect outlives the decision. Nothing refused is ever applied.
   */
  private refuseDecision(
    active: QueuedJob,
    message: HorseDecisionWorkerResponse,
    error: Error
  ): void {
    if (active.request.type === 'DECIDE_FAST' || active.request.type === 'DECIDE_DEEP')
      this.phase14FastBindings.delete(
        JSON.stringify([
          active.request.generation,
          active.request.fence,
          active.request.decisionKey,
        ])
      );
    active.keepIssuedPlan =
      message.type === 'FAST_RESULT' &&
      active.request.type === 'DECIDE_FAST' &&
      message.planIssueDisposition === 'issued' &&
      horsePlanBatchBindingMatchesRequest(message.planBinding, active.request);
    this.retireHead(active);
    this.lastCompletedAt = Date.now();
    this.recoverableRequestErrors += 1;
    this.lastRecoverableRequestErrorAt = this.lastCompletedAt;
    this.lastRecoverableRequestErrorType = active.request.type;
    this.lastRecoverableRequestError = error.message;
    markHorseDecisionRejection(error, 'result_refused');
    noteFire('horse_decision_refused_isolated');
    if (
      message.type === 'FAST_RESULT' &&
      active.request.type === 'DECIDE_FAST' &&
      message.planIssueDisposition === 'issued' &&
      horsePlanBatchBindingMatchesRequest(message.planBinding, active.request)
    ) {
      void this.enqueue<HorseDecisionWorkerAck>(
        {
          type: 'RETIRE_DECISION_EFFECTS',
          requestId: this.nextRequestId++,
          generation: message.planBinding.generation,
          fence: message.planBinding.fence,
          planBinding: structuredClone(message.planBinding),
          reason: 'decision_finalized',
        },
        'ACK'
      ).catch(() => noteFire('phase15_plan_retirement_unconfirmed'));
    }
    if (!active.settled) {
      active.settled = true;
      active.reject(error);
    }
    this.maybeDispatch();
  }

  private retireHead(job: QueuedJob): void {
    this.requestRetention.release(job.request.requestId, job.keepIssuedPlan, job.terminalEffect);
    if (this.inFlight[0] === job) this.inFlight.shift();
    this.clearActiveDeadline();
    this.clearJobDeadline(job);
    this.detachAbort(job);
    const next = this.inFlight[0];
    if (next) this.startExecutionClock(next);
  }

  /**
   * 2026-11-13 STYLE READ LIVE SWITCH: hands this worker the current configuration. Never fails the client: a
   * worker that did not get it ages its last configuration out and turns every option off (HorseStyleSwitch).
   */
  /** THE TRIAL'S OWN DELIVERY (2026-12-03, HorseOptionTrial.ts). Never fails the client: a missed one ages to no trial. */
  postOptionTrial(message: OptionTrialStateMessage): boolean {
    try {
      this.worker.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }

  postStyleSwitch(message: StyleSwitchStateMessage): boolean {
    try {
      this.worker.postMessage(message);
      // What this worker was last handed (null: an unreadable answer). The
      // receipt validation reads the PLO6 gate's row from it.
      // The configuration it held before a change is kept for one poll
      // interval: the worker may still be deciding under it.
      this.deliveredSwitchConfigs = deliveredSwitchConfigsNote(
        this.deliveredSwitchConfigs,
        message.status === 'ok' ? message.config : null,
        Date.now()
      );
      // COREGUARD: the worker-failure doors read whether the core owned a failed decision.
      noteOmahaMathCoreSwitchDelivered(message.status === 'ok' ? message.config : null);
      return true;
    } catch {
      return false;
    }
  }
  private deliveredSwitchConfigs: DeliveredSwitchConfigs = DELIVERED_SWITCH_CONFIGS_NONE;
  private v31Control?: V31ControlClient;
  requestV31Control(request: V31ControlRequest): Promise<V31ControlAck> {
    if (this.phase !== 'ready') return Promise.reject(Error('v31_control_worker_not_ready'));
    this.v31Control ??= new V31ControlClient((message) => this.worker.postMessage(message));
    return this.v31Control.request(request).then((ack) => {
      // Each acknowledgment comes from this exact worker; never infer sibling readiness.
      if (ack.ok && this.solverStores)
        this.solverStores = {
          ...this.solverStores,
          postflopV31: ack.count,
          postflopV31Dataset: ack.dataset,
        };
      return ack;
    });
  }
  private onMessage(
    message:
      | HorseDecisionWorkerResponse
      | V31ControlAck
      | { type: 'HORSE_TELEMETRY_GAP'; gap: unknown }
  ): void {
    if (message?.type === 'V31_STORE_CONTROL_ACK') {
      this.v31Control?.receive(message);
      return;
    }
    if (message?.type === 'WATCHCOUNTER_DELTA') {
      mergeBrainWatchcounterDeltas(message.watchcounterDeltas);
      return;
    }
    if (message?.type === 'HORSE_TELEMETRY_GAP') {
      // A worker thread's telemetry gap event. What is done with it is wired by the main process (index.ts),
      // never imported here: this file is in the decision closure and the alert files must stay out of it.
      relayBrainTelemetryGapEvent(message.gap);
      return;
    }
    const piggybackedDeltas = (message as { watchcounterDeltas?: HorseWatchcounterEntry[] })
      ?.watchcounterDeltas;
    if (piggybackedDeltas) {
      mergeBrainWatchcounterDeltas(piggybackedDeltas);
    }

    if (
      !message ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      typeof message.type !== 'string'
    ) {
      this.fail(new Error('horse decision worker returned an invalid response envelope'));
      return;
    }
    if (message.type === 'READY') {
      if (this.phase !== 'starting' && this.phase !== 'stopping') {
        this.fail(new Error(`unexpected READY while worker is ${this.phase}`));
        return;
      }
      if (!horseDecisionSolverStoresAreValid(message.solverStores)) {
        this.fail(new Error('live horse decision worker returned invalid solver-store identity'));
        return;
      }
      if (!horseGovernorSnapshotIsValid(message.governor)) {
        this.fail(new Error('live horse decision worker returned invalid governor'));
        return;
      }
      if (this.requiresUpgradeManifest || message.upgradeManifest !== undefined) {
        const compat = verifyWorkerUpgradeManifestCompatibility(
          computeHorseUpgradeActivationManifest(),
          message.upgradeManifest
        );
        if (!compat.compatible) {
          this.fail(
            new Error(
              `live horse decision worker returned incompatible upgrade activation manifest (${compat.reason})`
            )
          );
          return;
        }
      }
      if (message.phase8GuardAuthority) {
        this.phase8GuardWorkerEpoch = message.phase8GuardAuthority.epoch;
        liveHorsePhase8GuardAuthority.observeWorker(message.phase8GuardAuthority);
      }
      this.readyAt = Date.now();
      clearTimeout(this.readyTimer);
      this.solverStores = structuredClone(message.solverStores);
      this.solverPolicyArtifact = structuredClone(message.solverPolicyArtifact);
      this.governor = { ...message.governor };
      this.upgradeManifest = message.upgradeManifest
        ? structuredClone(message.upgradeManifest)
        : null;
      this.statusSampledAt = Date.now();
      this.resolveReady({
        ...(message.solverStoreIdentity === undefined
          ? {}
          : { solverStoreIdentity: structuredClone(message.solverStoreIdentity) }),
        ...(this.upgradeManifest ? { upgradeManifest: structuredClone(this.upgradeManifest) } : {}),
        solverStores: this.solverStores,
        solverPolicyArtifact: this.solverPolicyArtifact,
        governor: this.governor,
      });
      if (this.phase === 'starting') this.phase = 'ready';
      this.startStatusTimer();
      this.maybeDispatch();
      return;
    }

    if (message.type === 'STOPPED') {
      if (this.phase !== 'stopping' || this.inFlight.length > 0 || this.queue.length > 0) {
        this.fail(new Error('live horse decision worker stopped before its FIFO drained'));
        return;
      }
      // STOPPED means the worker already drained its owned durable services.
      // Acknowledge before terminate(): Node may emit `exit` before the
      // terminate promise resolves, and that normal exit is not fatal.
      this.shutdownAcknowledged = true;
      void this.terminateWorker()
        .then(
          () => {
            this.phase = 'stopped';
            this.resolveStop?.();
            this.clearStopResolvers();
          },
          (error) => this.fail(error instanceof Error ? error : new Error(String(error)))
        )
        .catch((error) => this.fail(error instanceof Error ? error : new Error(String(error))));
      return;
    }

    if (message.type === 'ERROR' && message.requestId === null) {
      this.fail(new Error(message.message));
      return;
    }

    const active = this.inFlight[0];
    if (!active) {
      this.fail(new Error(`unexpected horse decision worker message ${message.type}`));
      return;
    }

    if (message.requestId !== active.request.requestId) {
      this.fail(
        new Error(
          `horse decision worker broke FIFO: expected ${active.request.requestId}, received ${message.requestId}`
        )
      );
      return;
    }
    if (
      message.generation !== active.request.generation ||
      message.fence !== active.request.fence
    ) {
      this.fail(
        new Error(
          `horse decision worker returned a mismatched lifecycle fence for ${message.requestId}`
        )
      );
      return;
    }
    if (message.type === 'ERROR') {
      // Only the runtime's explicit structured-clone validation rejection is
      // safe to isolate to one caller. A plain typed ERROR can represent Horse
      // execution, durable-effect, or worker-runtime corruption and remains
      // process-fatal. This distinction prevents one malformed Pineapple
      // snapshot from restarting the fleet without hiding real worker faults.
      if (message.recoverable !== true) {
        this.fail(new Error(message.message));
        return;
      }
      const error = markHorseDecisionRejection(new Error(message.message), 'validation_failed');
      this.retireHead(active);
      this.lastCompletedAt = Date.now();
      this.recoverableRequestErrors += 1;
      this.lastRecoverableRequestErrorAt = this.lastCompletedAt;
      this.lastRecoverableRequestErrorType = active.request.type;
      this.lastRecoverableRequestError = error.message;
      if (!active.settled) {
        active.settled = true;
        active.reject(error);
      }
      this.maybeDispatch();
      return;
    }
    if (message.type !== 'CANCELLED' && message.type !== active.expected) {
      this.fail(
        new Error(`horse decision worker returned ${message.type}; expected ${active.expected}`)
      );
      return;
    }
    if (message.type === 'ACK') {
      const expectedOperation =
        active.request.type === 'OBSERVE_REQUEST_RETIREMENT'
          ? 'OBSERVE_REQUEST_RETIREMENT'
          : active.request.type === 'OBSERVE_COMPLETED_HAND'
            ? 'OBSERVE_COMPLETED_HAND'
            : active.request.type === 'OBSERVE_EXECUTION'
              ? 'OBSERVE_EXECUTION'
              : active.request.type === 'OBSERVE_DISCARD_EXECUTION'
                ? 'OBSERVE_DISCARD_EXECUTION'
                : active.request.type === 'COMMIT_DECISION_EFFECTS'
                  ? 'COMMIT_DECISION_EFFECTS'
                  : active.request.type === 'RETIRE_DECISION_EFFECTS'
                    ? 'RETIRE_DECISION_EFFECTS'
                    : null;
      if (message.operation !== expectedOperation) {
        this.fail(
          new Error(
            `horse decision worker ACK operation mismatch: expected ${String(expectedOperation)}, received ${message.operation}`
          )
        );
        return;
      }
      if (
        (expectedOperation === 'COMMIT_DECISION_EFFECTS' &&
          !['applied_volatile', 'already_applied_volatile'].includes(
            message.planDisposition ?? ''
          )) ||
        (expectedOperation === 'RETIRE_DECISION_EFFECTS' &&
          ![
            'retired',
            'already_retired',
            'already_applied_volatile',
            'issue_absent',
            'issue_failed',
          ].includes(message.planDisposition ?? ''))
      ) {
        this.fail(new Error('horse decision worker ACK has no valid plan disposition'));
        return;
      }
    }

    // Validate while the active promise is still owned by the FIFO. Removing
    // STATUS before validation stranded that promise when fail() drained only
    // its successors. No malformed result may count as completed work.
    if (message.type === 'STATUS_RESULT') {
      if (!horseDecisionSolverStoresAreValid(message.solverStores)) {
        this.fail(new Error('live horse decision worker status lost solver-store identity'));
        return;
      }
      if (!horseGovernorSnapshotIsValid(message.governor)) {
        this.fail(new Error('live horse decision worker status returned invalid governor'));
        return;
      }
    }
    if (
      message.type === 'FAST_RESULT' ||
      message.type === 'DEEP_RESULT' ||
      message.type === 'DISCARD_RESULT'
    ) {
      if (!horseComputeMetadataIsValid(message)) {
        this.fail(new Error('horse decision worker returned invalid compute metadata'));
        return;
      }
    }
    if (
      message.type === 'FAST_RESULT' &&
      (!horseSamplingStateIsValid(message.rngBefore) ||
        !horseSamplingStateIsValid(message.rngAfter))
    ) {
      this.fail(new Error('horse decision worker returned invalid sampling state'));
      return;
    }
    if (
      message.type === 'DISCARD_RESULT' &&
      (!Number.isInteger(message.cardIndex) || message.cardIndex < 0 || message.cardIndex > 2)
    ) {
      this.fail(new Error('horse decision worker returned invalid discard index'));
      return;
    }

    if (
      message.type === 'FAST_RESULT' &&
      active.request.type === 'DECIDE_FAST' &&
      (typeof message.planIssueDisposition !== 'string' ||
        !HORSE_PLAN_ISSUE_DISPOSITIONS.includes(message.planIssueDisposition) ||
        (message.planIssueDisposition === 'issued' && message.effects?.length === 0) ||
        (message.planIssueDisposition === 'no_effects' && message.effects?.length !== 0) ||
        !horsePlanBatchBindingMatchesRequest(message.planBinding, active.request) ||
        !horseDecisionEffectsMatchRequest(message.effects, {
          userId: active.request.player.user_id,
          history: active.request.gameState.actionHistory,
          street: active.request.gameState.stage,
          brainFallback: message.decision?.policyFallback === 'brain_exception',
          planContext: horsePlanContextFromDecision(active.request),
        }) ||
        (message.effects.length > 0 &&
          (!message.decision || !horseReferenceWagerWasRetained(message.decision))))
    ) {
      this.refuseDecision(
        active,
        message,
        new Error('horse decision worker returned invalid decision effects')
      );
      return;
    }

    if (
      message.type === 'DEEP_RESULT' &&
      active.request.type === 'DECIDE_DEEP' &&
      !horsePlanContextMatchesRequest(message.planContext, active.request)
    ) {
      this.refuseDecision(
        active,
        message,
        new Error('horse decision worker returned invalid plan context')
      );
      return;
    }

    if (
      (message.type === 'FAST_RESULT' && active.request.type === 'DECIDE_FAST') ||
      (message.type === 'DEEP_RESULT' && active.request.type === 'DECIDE_DEEP')
    ) {
      if (
        !message.decision ||
        typeof message.decision !== 'object' ||
        Array.isArray(message.decision) ||
        (message.decision.policyFallback !== undefined &&
          message.decision.policyFallback !== 'brain_exception')
      ) {
        this.refuseDecision(
          active,
          message,
          new Error('horse decision worker returned invalid fallback provenance')
        );
        return;
      }
      const mirroredCorrective = message.phase14Authority;
      if (
        mirroredCorrective !== undefined &&
        (!mirroredCorrective ||
          typeof mirroredCorrective !== 'object' ||
          Array.isArray(mirroredCorrective) ||
          Object.keys(mirroredCorrective).length > 1 ||
          Object.entries(mirroredCorrective).some(
            ([domain, receipt]) =>
              !HORSE_PHASE14_DOMAINS.includes(domain) || !horseAuthorityReceiptIsWellFormed(receipt)
          ))
      ) {
        this.refuseDecision(
          active,
          message,
          new Error('horse corrective worker authority mirror invalid')
        );
        return;
      }
      const claimedCorrective = message.decision.correctivePolicy;
      if (
        claimedCorrective &&
        (!mirroredCorrective?.[claimedCorrective.domain] ||
          horseJournalJson(mirroredCorrective[claimedCorrective.domain]) !==
            horseJournalJson(claimedCorrective.authority))
      ) {
        this.refuseDecision(
          active,
          message,
          new Error('horse corrective authority was not mirrored by its worker')
        );
        return;
      }
      const correctiveBindingKey = JSON.stringify([
        active.request.generation,
        active.request.fence,
        active.request.decisionKey,
      ]);
      let originalCorrectiveBinding = this.phase14FastBindings.get(correctiveBindingKey);
      if (message.type === 'FAST_RESULT') {
        this.phase14FastBindings.delete(correctiveBindingKey);
        const binding = message.phase14OriginalBinding;
        if (binding !== undefined) {
          if (
            !binding ||
            typeof binding !== 'object' ||
            Object.keys(binding).sort().join(',') !== 'inputDigest,readFrameDigest' ||
            !correctiveSha256(binding.inputDigest) ||
            !correctiveSha256(binding.readFrameDigest) ||
            binding.inputDigest !== evidenceDigest(active.request)
          ) {
            this.refuseDecision(
              active,
              message,
              new Error('horse corrective original input binding invalid')
            );
            return;
          }
          originalCorrectiveBinding = { ...binding };
          while (this.phase14FastBindings.size >= 128)
            this.phase14FastBindings.delete(this.phase14FastBindings.keys().next().value!);
          this.phase14FastBindings.set(correctiveBindingKey, originalCorrectiveBinding);
        }
      } else this.phase14FastBindings.delete(correctiveBindingKey);
      const corrective = message.decision.correctivePolicy;
      if (
        corrective &&
        (!originalCorrectiveBinding ||
          corrective.inputDigest !== originalCorrectiveBinding.inputDigest ||
          corrective.readFrameDigest !== originalCorrectiveBinding.readFrameDigest)
      ) {
        this.refuseDecision(
          active,
          message,
          new Error('horse corrective decision did not use the FAST original input and reads')
        );
        return;
      }
      // P10 audit F8: a shadow-only PLO4 receipt (shadow mode, not applied,
      // not selected) never owned the action, so a strict input-binding
      // rejection drops it instead of taking the worker down. The ownership
      // record reconciled from that receipt goes with it; the decision keeps
      // its actual action and every other check below still applies. Any other
      // PLO4 receipt that fails the binding still fails closed below.
      // Whether a dropped shadow receipt took the decision's ownership record
      // with it: the Phase 15 ledger counts that as its own outcome, never as
      // a decision with no owner (HorsePolicyLedgerObserver).
      let ownershipDroppedWithShadowReceipt = false;
      const plo4Shadow = message.decision.plo4Policy;
      if (
        plo4Shadow &&
        typeof plo4Shadow === 'object' &&
        plo4Shadow.mode === 'shadow' &&
        plo4Shadow.applied === false &&
        plo4Shadow.selection !== 'selected' &&
        !plo4LiveReceiptBindingIsValid(plo4Shadow)
      ) {
        delete message.decision.plo4Policy;
        if (message.decision.policyOwnership?.owner === 'phase10') {
          delete message.decision.policyOwnership;
          ownershipDroppedWithShadowReceipt = true;
        }
        noteFire('phase10_shadow_receipt_binding_dropped');
      }
      // P11.1, the same rule: a shadow-only PLO5/PLO6/PLO8 receipt (shadow,
      // not applied) whose input binding fails the strict validator never
      // owned the action, so it is dropped with its ownership record instead of
      // taking the worker down. An applied one still fails closed below.
      const phase11Shadow = message.decision.omahaVariantPolicy;
      if (
        phase11Shadow &&
        typeof phase11Shadow === 'object' &&
        phase11Shadow.mode === 'shadow' &&
        phase11Shadow.applied === false &&
        !omahaVariantReceiptBindingIsValid(phase11Shadow)
      ) {
        delete message.decision.omahaVariantPolicy;
        if (message.decision.policyOwnership?.owner === 'phase11') {
          delete message.decision.policyOwnership;
          ownershipDroppedWithShadowReceipt = true;
        }
        noteFire('phase11_shadow_receipt_binding_dropped');
      }
      // P12.1, the same rule for Short Deck, Pineapple, FLH and FLO8: a
      // shadow-only receipt (shadow, not applied) whose binding (inputs, or the
      // P12-B net-action economics) fails the strict validator never owned the
      // action, so it is dropped with its ownership record instead of taking
      // the worker down. An applied one still fails closed below.
      const phase12Shadow = message.decision.remainingVariantPolicy;
      if (
        phase12Shadow &&
        typeof phase12Shadow === 'object' &&
        phase12Shadow.mode === 'shadow' &&
        phase12Shadow.applied === false &&
        !remainingVariantReceiptBindingIsValid(phase12Shadow)
      ) {
        delete message.decision.remainingVariantPolicy;
        if (message.decision.policyOwnership?.owner === 'phase12') {
          delete message.decision.policyOwnership;
          ownershipDroppedWithShadowReceipt = true;
        }
        noteFire('phase12_shadow_receipt_binding_dropped');
      }
      // P13.1, the same rule for the joint owner: a shadow-only Phase 13
      // receipt (shadow, not applied) whose binding fails the strict validator
      // never owned the action, so it is dropped instead of taking the worker
      // down. An applied one still fails closed below.
      const phase13Shadow = message.decision.jointPolicy;
      if (
        phase13Shadow &&
        typeof phase13Shadow === 'object' &&
        phase13Shadow.mode === 'shadow' &&
        phase13Shadow.applied === false &&
        !jointReceiptBindingIsValid(phase13Shadow)
      ) {
        delete message.decision.jointPolicy;
        noteFire('phase13_shadow_receipt_binding_dropped');
      }
      // PLO6 lane: the validator admits PLO6 to the Omaha strategy admissions
      // only under the gate the worker may have run: the live switch row this
      // client last delivered to it, else the request's own option
      // (omahaStrategyInPlo6GateCandidates). The Omaha priced raise -> call
      // is admitted the same way, only under the priced-raise options the
      // worker may have run (omahaPricedRaiseGateCandidates).
      const previous = deliveredSwitchConfigsPrevious(this.deliveredSwitchConfigs, Date.now());
      const receiptRefusal = horseDecisionReceiptRefusalForGates(
        message.decision,
        active.request.gameState.gameVariant,
        {
          player: active.request.player,
          gameState: active.request.gameState,
          omahaMathCore: omahaMathCoreGate(
            active.request.opts as Readonly<Record<string, unknown>> | undefined,
            this.deliveredSwitchConfigs.current,
            previous
          ),
          oopReraiseRangeHolds: oopReraiseRangeHoldsGate(
            active.request.opts as Readonly<Record<string, unknown>> | undefined,
            this.deliveredSwitchConfigs.current,
            previous
          ),
          omahaNonNutRaiseInLightning: omahaNonNutRaiseInLightningGate(
            active.request.opts as Readonly<Record<string, unknown>> | undefined,
            this.deliveredSwitchConfigs.current,
            previous
          ),
        },
        omahaStrategyInPlo6GateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        omahaPricedRaiseGateCandidates(
          active.request.opts as Readonly<Record<string, unknown>> | undefined,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        omahaPricedInLightningGateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        omahaSlowplayMixInLightningGateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        omahaBluffPricedAgainstTheTargetGateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        plo6FacingBetIsPricedGateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        omahaMultiwayIsPricedInTournamentsGateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        plo6FacingBetIsPricedV2GateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        ),
        plo6FacingBetIsLinePricedGateCandidates(
          active.request.opts,
          this.deliveredSwitchConfigs.current,
          previous
        )
      );
      if (receiptRefusal !== null) {
        this.refuseDecision(
          active,
          message,
          horseDecisionRefusalError(receiptRefusal, active.request, message.decision, false)
        );
        return;
      }
      // A Phase 6 receipt whose declared coordinate disagrees with the
      // coordinate recomputed from the request is refused by name, never
      // silently accepted or silently dropped.
      const phase6Mismatch = horsePhase6AttributionMismatch(message.decision, active.request);
      if (phase6Mismatch !== null) {
        this.refuseDecision(
          active,
          message,
          horseDecisionRefusalError(phase6Mismatch, active.request, message.decision, true)
        );
        return;
      }
      // The Phase 7 receipt's sampler and opponents are bound to this request
      // the same way, before the execution witness commits to its evidence.
      const phase7Mismatch = horsePhase7EvidenceMismatch(message.decision, active.request);
      if (phase7Mismatch !== null) {
        this.refuseDecision(
          active,
          message,
          horseDecisionRefusalError(phase7Mismatch, active.request, message.decision, false)
        );
        return;
      }
      const feature = message.decision.featureAuthority;
      if (
        feature &&
        (!message.featureAuthority ||
          horseJournalJson(feature.authority) !== horseJournalJson(message.featureAuthority))
      ) {
        this.refuseDecision(active, message, new Error('horse feature authority was not mirrored'));
        return;
      }
      if (message.featureAuthority) {
        this.featureWorkerEpoch = message.featureAuthority.epoch;
        liveHorseFeatureAuthority.observeWorker(message.featureAuthority);
      }
      if (feature) feature.authority = liveHorseFeatureAuthority.stamp(feature.authority);
      // FIFO order makes worker receipts monotonic. Observe before the
      // witness so a withdrawal reported here already binds this decision.
      if (message.phase8Authority) {
        this.phase8WorkerEpoch = message.phase8Authority.epoch;
        liveHorsePhase8Authority.observeWorker(message.phase8Authority);
      }
      const returnedGuard = message.decision.tournamentCatastropheGuard;
      if (
        returnedGuard &&
        (!message.phase8GuardAuthority ||
          horseJournalJson(returnedGuard.authority) !==
            horseJournalJson(message.phase8GuardAuthority))
      ) {
        this.refuseDecision(active, message, new Error('horse guard authority was not mirrored'));
        return;
      }
      if (message.phase8GuardAuthority) {
        this.phase8GuardWorkerEpoch = message.phase8GuardAuthority.epoch;
        liveHorsePhase8GuardAuthority.observeWorker(message.phase8GuardAuthority);
      }
      const guardLedger = message.decision.tournamentCatastropheGuard;
      if (guardLedger?.authority)
        guardLedger.authority = liveHorsePhase8GuardAuthority.stamp(guardLedger.authority);
      const phase8Ledger = message.decision.tournamentPostflop;
      if (phase8Ledger?.authority)
        phase8Ledger.authority = liveHorsePhase8Authority.stamp(phase8Ledger.authority);
      // P10.3: mirror and stamp the Phase 10 receipt by the same law.
      if (message.phase10Authority) {
        this.phase10WorkerEpoch = message.phase10Authority.epoch;
        liveHorsePhase10Authority.observeWorker(message.phase10Authority);
      }
      const plo4Receipt = message.decision.plo4Policy;
      if (plo4Receipt?.authority)
        plo4Receipt.authority = liveHorsePhase10Authority.stamp(plo4Receipt.authority);
      // P11.3: mirror every pack's receipt at its own gate, then stamp the
      // decision's receipt at the gate of the pack that decided it.
      if (message.phase11Authority) {
        for (const variant of HORSE_PHASE11_VARIANTS) {
          const receipt = message.phase11Authority[variant];
          if (!receipt) continue;
          this.phase11WorkerEpoch = receipt.epoch;
          liveHorsePhase11Authorities[variant].observeWorker(receipt);
        }
      }
      const omahaReceipt = message.decision.omahaVariantPolicy;
      if (omahaReceipt?.authority && isOmahaPolicyVariant(omahaReceipt.variant))
        omahaReceipt.authority = liveHorsePhase11Authorities[omahaReceipt.variant].stamp(
          omahaReceipt.authority
        );
      // P12.3: the same mirror and stamp, per Phase 12 pack.
      if (message.phase12Authority) {
        for (const variant of HORSE_PHASE12_VARIANTS) {
          const receipt = message.phase12Authority[variant];
          if (!receipt) continue;
          this.phase12WorkerEpoch = receipt.epoch;
          liveHorsePhase12Authorities[variant].observeWorker(receipt);
        }
      }
      const remainingReceipt = message.decision.remainingVariantPolicy;
      if (remainingReceipt?.authority && isRemainingPolicyVariant(remainingReceipt.variant))
        remainingReceipt.authority = liveHorsePhase12Authorities[remainingReceipt.variant].stamp(
          remainingReceipt.authority
        );
      // P13.3: the same mirror and stamp, per joint variant.
      if (message.phase13Authority) {
        for (const variant of HORSE_PHASE13_VARIANTS) {
          const receipt = message.phase13Authority[variant];
          if (!receipt) continue;
          this.phase13WorkerEpoch = receipt.epoch;
          liveHorsePhase13Authorities[variant].observeWorker(receipt);
        }
      }
      const jointReceipt = message.decision.jointPolicy;
      if (jointReceipt?.authority && isJointVariant(jointReceipt.variant))
        jointReceipt.authority = liveHorsePhase13Authorities[jointReceipt.variant].stamp(
          jointReceipt.authority
        );
      if (message.phase14Authority) {
        for (const [domain, receipt] of Object.entries(message.phase14Authority)) {
          if (!HORSE_PHASE14_DOMAINS.includes(domain)) continue;
          this.phase14WorkerEpoch = receipt.epoch;
          liveHorsePhase14Authorities[domain].observeWorker(receipt);
        }
      }
      const correctiveReceipt = message.decision.correctivePolicy;
      if (correctiveReceipt?.baselineAuthorities) {
        const correctiveDomain = CORRECTIVE_DOMAINS.find(
          (d) => correctiveDomainKey(d) === correctiveReceipt.domain
        );
        if (!correctiveDomain) {
          this.refuseDecision(
            active,
            message,
            new Error('horse corrective baseline domain invalid')
          );
          return;
        }
        const variant = correctiveDomain.variant;
        const mirrors = {
          phase8: message.phase8Authority,
          phase8_guard: message.phase8GuardAuthority,
          phase10: message.phase10Authority,
          phase11:
            message.phase11Authority?.[
              variant as keyof NonNullable<typeof message.phase11Authority>
            ],
          phase12:
            message.phase12Authority?.[
              variant as keyof NonNullable<typeof message.phase12Authority>
            ],
          phase13:
            message.phase13Authority?.[
              variant as keyof NonNullable<typeof message.phase13Authority>
            ],
        };
        for (const [owner, proof] of Object.entries(correctiveReceipt.baselineAuthorities)) {
          if (
            horseJournalJson(proof) !== horseJournalJson(mirrors[owner as keyof typeof mirrors])
          ) {
            this.refuseDecision(
              active,
              message,
              new Error('horse corrective baseline authority was not mirrored')
            );
            return;
          }
          const gate =
            owner === 'phase8_guard'
              ? liveHorsePhase8GuardAuthority
              : owner === 'phase8'
                ? liveHorsePhase8Authority
                : owner === 'phase10'
                  ? liveHorsePhase10Authority
                  : owner === 'phase11'
                    ? liveHorsePhase11Authorities[
                        variant as keyof typeof liveHorsePhase11Authorities
                      ]
                    : owner === 'phase12'
                      ? liveHorsePhase12Authorities[
                          variant as keyof typeof liveHorsePhase12Authorities
                        ]
                      : liveHorsePhase13Authorities[
                          variant as keyof typeof liveHorsePhase13Authorities
                        ];
          if (!gate) {
            this.refuseDecision(
              active,
              message,
              new Error('horse corrective baseline domain invalid')
            );
            return;
          }
          correctiveReceipt.baselineAuthorities[
            owner as keyof typeof correctiveReceipt.baselineAuthorities
          ] = gate.stamp(proof);
        }
      }

      if (correctiveReceipt?.authority && HORSE_PHASE14_DOMAINS.includes(correctiveReceipt.domain))
        correctiveReceipt.authority = liveHorsePhase14Authorities[correctiveReceipt.domain].stamp(
          correctiveReceipt.authority
        );
      const witness = createHorseExecutionWitness(active.request, message.decision, {
        requestId: message.requestId,
        lane: message.type === 'FAST_RESULT' ? 'fast' : 'deep',
        computeMs: message.computeMs,
        governorScale: message.governorScale,
      });
      message.decision.executionWitness = witness;
      this.committedDecisions.track(witness);
      // Phase 15 policy ledger: the OOD/silence alarms and the live reference
      // agreement read every validated FAST decision once (a DEEP second look
      // re-decides the same turn). Read-only; it never changes the decision.
      if (message.type === 'FAST_RESULT')
        observeHorsePolicyDecision(active.request.gameState, message.decision, {
          ownershipDroppedWithShadowReceipt,
        });
      const ownedFast =
        message.type === 'FAST_RESULT' && message.planIssueDisposition === 'issued'
          ? message
          : null;
      active.keepIssuedPlan = ownedFast !== null;
      if (ownedFast)
        this.planOwners.set(ownedFast, {
          binding: structuredClone(ownedFast.planBinding),
          state: 'available',
        });
      // The witness has one finalizer. Retirement and optional journal capture
      // share it so enabling the journal cannot overwrite application ownership.
      if (ownedFast || this.journalConfigured)
        onHorseExecutionFinalized(witness, (record) => {
          if (ownedFast)
            this.retireDecisionEffects(
              ownedFast,
              record.retirementReason === 'caller_settled' ? 'caller_settled' : 'decision_finalized'
            );
          if (this.journalConfigured)
            void this.enqueue<HorseDecisionWorkerAck>(
              {
                type: 'OBSERVE_EXECUTION',
                requestId: this.nextRequestId++,
                generation: record.identity.generation,
                fence: record.identity.fence,
                witness: structuredClone(record),
              },
              'ACK',
              undefined,
              true,
              undefined,
              false,
              true
            ).catch(() => noteFire('phase15_journal_capture_unavailable'));
        });
      // A result received after abort/expiry is never delivered to the table.
      // Retire it here; an executor callback cannot account for this response.
      if (active.settled) retireHorseExecutionWitness(witness, 'caller_settled');
    }

    active.terminalEffect =
      message.type === 'ACK' &&
      (message.operation === 'RETIRE_DECISION_EFFECTS' ||
        (message.operation === 'COMMIT_DECISION_EFFECTS' && !active.settled));
    this.retireHead(active);
    this.lastCompletedAt = Date.now();
    this.completedJobs += 1;
    if (
      message.type === 'FAST_RESULT' ||
      message.type === 'DEEP_RESULT' ||
      message.type === 'DISCARD_RESULT'
    ) {
      this.lastComputeMs = message.computeMs;
      if (this.governor) this.governor = { ...this.governor, scale: message.governorScale };
    } else if (message.type === 'STATUS_RESULT') {
      this.isolateMemory =
        isolateMemoryIsValid(message.isolateMemory, this.shardIndex) &&
        message.isolateMemory.sampledAtMs <= Date.now()
          ? { ...message.isolateMemory }
          : null;
      recordHorseDecisionWorkerMemory(this.shardIndex ?? 0, this.isolateMemory);
      this.solverStores = structuredClone(message.solverStores);
      this.solverPolicyArtifact = structuredClone(message.solverPolicyArtifact);
      this.governor = { ...message.governor };
      this.statusSampledAt = this.lastCompletedAt;
      // The journal publisher runs in this worker; /health runs here. Without
      // this relay /health answered `starting` for a journal that had failed.
      relayHorseDecisionJournalHealth(message.horseJournal, this.journalRelaySource);
    }
    if (!active.settled) {
      active.settled = true;
      if (message.type === 'CANCELLED') active.reject(new HorseDecisionAbortedError());
      else active.resolve(message as JobResult);
    }
    this.maybeDispatch();
  }

  private detachAbort(job: QueuedJob): void {
    if (job.signal && job.abortListener) {
      job.signal.removeEventListener('abort', job.abortListener);
      job.abortListener = undefined;
    }
  }

  private fail(error: Error): void {
    this.v31Control?.close(error);
    if (this.phase === 'failed' || this.phase === 'stopped') return;
    markHorseDecisionRejection(error, 'shard_failed');
    // Work returned by a dead worker is restarted authority from here on.
    liveHorsePhase8Authority.forgetWorker(this.phase8WorkerEpoch);
    liveHorsePhase8GuardAuthority.forgetWorker(this.phase8GuardWorkerEpoch);
    liveHorsePhase10Authority.forgetWorker(this.phase10WorkerEpoch);
    liveHorseFeatureAuthority.forgetWorker(this.featureWorkerEpoch);
    for (const variant of HORSE_PHASE11_VARIANTS)
      liveHorsePhase11Authorities[variant].forgetWorker(this.phase11WorkerEpoch);
    for (const variant of HORSE_PHASE12_VARIANTS)
      liveHorsePhase12Authorities[variant].forgetWorker(this.phase12WorkerEpoch);
    for (const variant of HORSE_PHASE13_VARIANTS)
      liveHorsePhase13Authorities[variant].forgetWorker(this.phase13WorkerEpoch);
    for (const domain of HORSE_PHASE14_DOMAINS)
      liveHorsePhase14Authorities[domain].forgetWorker(this.phase14WorkerEpoch);
    this.phase14FastBindings.clear();
    this.lastError = errorMessage(error);
    this.phase = 'failed';
    clearTimeout(this.readyTimer);
    this.stopStatusTimer();
    this.clearActiveDeadline();
    this.rejectReady(error);
    for (const job of this.inFlight.splice(0)) {
      this.requestRetention.release(job.request.requestId, true);
      this.clearJobDeadline(job);
      this.detachAbort(job);
      if (!job.settled) job.reject(error);
    }
    for (const job of this.queue.splice(0)) {
      this.requestRetention.release(job.request.requestId);
      this.clearJobDeadline(job);
      this.detachAbort(job);
      if (!job.settled) job.reject(error);
    }
    this.rejectStop?.(error);
    this.clearStopResolvers();
    // Failure is terminal for THIS client; it never constructs its own
    // replacement. The pool decides whether the shard is replaced (lane.ts).
    void this.terminateWorker().catch(() => undefined);
    if (!this.fatalNotified) {
      this.fatalNotified = true;
      // Production deliberately throws from this callback so index's fatal
      // shutdown owns the exit. Run it after this failure transition is fully
      // observable and let callback exceptions surface as uncaught failures.
      queueMicrotask(() => this.onFatal?.(error));
    }
  }

  private clearStopResolvers(): void {
    this.resolveStop = null;
    this.rejectStop = null;
  }

  private safePost(message: HorseDecisionWorkerRequest): boolean {
    try {
      this.worker.postMessage(message);
      return true;
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  private onJobDeadline(job: QueuedJob): void {
    if (job.settled) return;
    // This callback owns the elapsed enqueue timer. Keep the independently
    // armed execution timer intact when the job is already running.
    job.deadlineTimer = null;
    const posted = this.inFlight.includes(job);
    this.noteExpiredJob(job, this.inFlight[0] === job ? 'active' : 'queued');
    job.settled = true;
    this.detachAbort(job);
    job.reject(
      new HorseDecisionExpiredError(
        posted
          ? `horse decision expired after ${job.callerDeadlineMs}ms of queue-plus-compute time`
          : `horse decision expired after ${job.callerDeadlineMs}ms before worker dispatch`
      )
    );
    if (posted) {
      // HorseLogic is synchronous. Keep this request as a FIFO owner until
      // its terminal response arrives, then stale-discard that response just
      // like an active authority abort. Killing the sole worker here caused a
      // full-fleet restart when a 7.8-second queue wait left a healthy request
      // only milliseconds of the enqueue deadline to compute. CANCEL lets the
      // worker skip it if it is still waiting behind older posted work.
      this.safePost({ type: 'CANCEL', requestId: job.request.requestId, reason: 'expired' });
      return;
    }
    const index = this.queue.indexOf(job);
    if (index >= 0) {
      this.queue.splice(index, 1);
      this.requestRetention.release(job.request.requestId);
    }
    this.observeUndispatchedRetirement(job, 'expired');
    this.maybeDispatch();
  }

  private onExecutionDeadline(job: QueuedJob): void {
    if (this.inFlight[0] !== job || this.phase === 'failed' || this.phase === 'stopped') return;
    job.executionTimer = null;
    // A worker may have posted its response before this timer became runnable
    // while the main loop was busy. Timers run before MessagePort's poll work,
    // so give that already-completed response one poll turn to retire the head.
    // A genuinely wedged worker still fails in this same event-loop cycle.
    job.executionDeadlineCheck = setImmediate(() => {
      job.executionDeadlineCheck = null;
      if (this.inFlight[0] !== job || this.phase === 'failed' || this.phase === 'stopped') return;
      this.fail(
        new Error(
          `live horse decision worker job ${job.request.requestId} (${job.request.type}) exceeded its ${this.jobTimeoutMs}ms execution deadline after dispatch`
        )
      );
    });
    job.executionDeadlineCheck.unref?.();
  }

  private noteExpiredJob(job: QueuedJob, phase: 'queued' | 'active'): void {
    this.expiredJobs += 1;
    this.lastExpiredAt = Date.now();
    this.lastExpiredRequestType = job.request.type;
    this.lastExpiredPhase = phase;
  }

  private clearJobDeadline(job: QueuedJob): void {
    if (job.deadlineTimer) clearTimeout(job.deadlineTimer);
    job.deadlineTimer = null;
    if (job.executionTimer) clearTimeout(job.executionTimer);
    job.executionTimer = null;
    if (job.executionDeadlineCheck) clearImmediate(job.executionDeadlineCheck);
    job.executionDeadlineCheck = null;
  }

  private clearActiveDeadline(): void {
    this.activeStartedAt = null;
  }

  private startStatusTimer(): void {
    if (this.statusTimer || this.phase !== 'ready') return;
    this.statusTimer = setInterval(
      () => this.queueStatusRefresh(),
      LiveHorseDecisionWorkerClient.STATUS_INTERVAL_MS
    );
    this.statusTimer.unref?.();
  }

  private stopStatusTimer(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
  }

  private queueStatusRefresh(): void {
    if (this.phase !== 'ready') return;
    if (this.inFlight.some((job) => job.request.type === 'STATUS')) return;
    if (this.queue.some((job) => !job.settled && job.request.type === 'STATUS')) return;
    const request = {
      type: 'STATUS' as const,
      requestId: this.nextRequestId++,
      generation: 0,
      fence: 'worker:status',
    };
    void this.enqueue<HorseDecisionWorkerStatusResult>(request, 'STATUS_RESULT').catch(() => {
      /* stop/failure already owns the terminal state */
    });
  }

  private terminateWorker(): Promise<void> {
    if (
      this.registeredInPool &&
      this.shardIndex !== undefined &&
      activeShardRegistry.clients.get(this.shardIndex) === this
    ) {
      activeShardRegistry.clients.delete(this.shardIndex);
    }
    // Only terminal STOPPED/startup cancellation/failure reaches this owner.
    // Ordinary null ACK recovery keeps this same cache and exact originals.
    this.ownPublicHistory?.dispose();
    liveHorsePhase8Authority.forgetWorker(this.phase8WorkerEpoch);
    liveHorsePhase8GuardAuthority.forgetWorker(this.phase8GuardWorkerEpoch);
    liveHorsePhase10Authority.forgetWorker(this.phase10WorkerEpoch);
    liveHorseFeatureAuthority.forgetWorker(this.featureWorkerEpoch);
    for (const variant of HORSE_PHASE11_VARIANTS)
      liveHorsePhase11Authorities[variant].forgetWorker(this.phase11WorkerEpoch);
    for (const variant of HORSE_PHASE12_VARIANTS)
      liveHorsePhase12Authorities[variant].forgetWorker(this.phase12WorkerEpoch);
    for (const variant of HORSE_PHASE13_VARIANTS)
      liveHorsePhase13Authorities[variant].forgetWorker(this.phase13WorkerEpoch);
    for (const domain of HORSE_PHASE14_DOMAINS)
      liveHorsePhase14Authorities[domain].forgetWorker(this.phase14WorkerEpoch);
    this.phase14FastBindings.clear();
    if (!this.terminationPromise) {
      this.terminationPromise = this.worker.terminate().then(() => {
        this.requestRetention.releaseTerminatedWorker();
      });
    }
    return this.terminationPromise;
  }
}
