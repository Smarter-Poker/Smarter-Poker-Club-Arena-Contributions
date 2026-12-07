import {
  horseRequestAllowanceMetrics,
  type HorseRequestAllowanceMetrics,
} from './requestRetentionBudget.js';
import {
  armOpponentHudFromSwitch,
  armOpponentHudFromTrial,
  startOpponentHudStore,
} from '../../services/OpponentHudStore.js';
import { parseOptionTrialConfig } from '../HorseOptionTrial.js';
import { markHorseDecisionRejection } from './fallbackReason.js';
import type { V31ControlRequest, V31ControlAck } from './v31ReloadControl.js';
import {
  createStyleSwitchDelivery,
  readStyleSwitchFromDatabase,
  type StyleSwitchStateMessage,
} from './styleSwitchDelivery.js';
import {
  createOptionTrialDelivery,
  readOptionTrialFromDatabase,
  type OptionTrialStateMessage,
} from './optionTrialDelivery.js';
import { receiveHorseRunItTwiceSwitchMessage } from '../HorseRunItTwiceSwitch.js';
import { publishOptionRegistryToDatabase } from './optionRegistryPublisher.js';
import {
  startEngineRuntimeSettingsFromDatabase,
  stopEngineRuntimeSettings,
} from '../runtimeSettings/index.js';
import { mainHorseHistoryRetentionBudget } from './ownPublicHistoryBudget.js';
import { readHorseOwnPublicHistory } from '../../services/HorseOwnPublicHistory.js';
import { recordHorseError } from '../../services/HorseErrorLog.js';
import { HorseObserverParticipantRegistry } from './observerParticipants.js';
import { availableParallelism } from 'node:os';
import {
  isHorseSolverStoreIdentity,
  sameSolverStoreIdentity,
} from '../../gto/SolverStoreIdentity.js';
import {
  LiveHorseDecisionWorkerClient,
  type HorseDecisionJobOptions,
  type LiveHorseDecisionWorkerClientOptions,
  type LiveHorseDecisionWorkerPhase,
  type LiveHorseDecisionWorkerStatus,
} from './client.js';
import type {
  CompletedHandObservation,
  DeepHorseDecisionResult,
  FastHorseDecisionResult,
  HorseDecisionWorkerAck,
  HorseDecisionWorkerReadiness,
  LiveHorseDecisionSnapshot,
  PineappleDiscardResult,
  PineappleDiscardSnapshot,
} from './protocol.js';
import type { HorseDiscardExecutionObservation } from '../../services/horseDecisionJournal/discard.js';
import { decisionWorkersCanYield } from './workerPriority.js';
import { horseDecisionShard } from './shard.js';
import { recordHorseDecisionLatencySample } from '../../observability/HorseDecisionLatencyHealth.js';
import {
  horseJournalCapacityUnreadableReason,
  horseJournalShardCapacity,
  horseJournalShardCapacityMeasured,
} from '../../services/horseDecisionJournal/config.js';
import type { HorsePlanAcceptance } from '../HorsePlanEffectReceipt.js';

/**
 * THE DECISION LANE IS SHARDED BY TABLE (2026-09-26).
 *
 * One HorseLogic worker served every table. Its throughput is one core's
 * worth of `HorseLogic.decide` (13 ms a decision on engine-01 with the floor
 * idle, 26-50 ms with it full), which is about 25 decisions a second.
 *
 * Measured on engine-01 on 2026-09-26, once the stall fixes had put the fleet
 * back on the floor (85 dealing tables at 01:53 UTC, 450-790 from 02:08):
 *
 *     poker_horse_decision_worker_queue_depth            566 .. 986
 *     poker_horse_decision_worker_oldest_queued_age_ms   7,400 .. 13,500
 *     rate(poker_horse_decision_worker_expired_jobs)     40 .. 68 a second
 *     /health.liveHorseDecision   completedJobs 40,221  expiredJobs 53,652
 *                                 (the first 29 minutes of build b4ff9bb8)
 *
 * Fifty-seven percent of every decision the fleet asked for expired in the
 * queue before the worker reached it, and an expired decision is a seat
 * taking the legal check or fold without thinking. The eight days before
 * that, at 85 tables, the same series read 0. The hand-gap on one NLH cash
 * table went from a p50 of 30-45 s (p90 60-80 s) to 80-160 s (p90 180-570 s),
 * which is why the fleet could no longer finish its last hands inside the
 * two-minute announcement window and why the post-deploy live-table
 * certificate stopped observing a hand cycle inside its 90 s budget.
 *
 * So the lane is now N workers, and every job for one table goes to the same
 * worker. The shard key is the table id, which every fence in this protocol
 * begins with (ServerTableEngineTurns, ServerTableEngineRunout and
 * handHistory all build `fence` as `${tableId}:...`), so:
 *   - FIFO order per table is unchanged: a table's FAST, its COMMIT, its
 *     RETIRE and its completed-hand observation queue behind each other
 *     exactly as they did with one worker;
 *   - the RNG is per request (workerRuntime restores `rngBefore` from the
 *     canonical decision key before every decide), so a decision does not
 *     depend on which worker computes it;
 *   - plan ownership (client.planOwners) is per client, and a commit is routed
 *     by the result's own fence, which is the request's fence.
 *
 * WHAT CHANGED, AND IS STATED HERE RATHER THAN DISCOVERED LATER: HorseMind's
 * live opponent statistics are in-process and per worker. A worker only sees
 * the action streams of the tables it serves, so until 2026-10-16 each held
 * the lifetime counters hydrated from horse_mind_stats at boot plus what its
 * own tables taught it, and two horses facing the same player on different
 * shards held different reads of that player.
 *
 * ONE FLOOR, ONE READ (2026-10-16). Every completed hand now reaches every
 * shard: the owner observes and journals it as before, and each other shard
 * learns it from the same accepted action stream (client.mirrorCompletedHand,
 * mindMirror.ts). A shard learns another table's hand in an isolated HorseMind
 * sandbox and adds exactly that hand's counters to its live memory, so the
 * dedupe and hand flags of its own hands in flight are never displaced by the
 * rest of the floor's traffic. The mirror is bounded per client, and the
 * GREATEST-merged flush stays correct: every shard's counters now count the
 * same hands, so any shard's flush is the floor's.
 *
 * WHAT DOES NOT CHANGE: the dispatch barrier one table holds across its
 * synchronous performAction is held on every shard, so it can only be
 * stricter than before. (Until 2026-11-06 any worker's loss was also
 * process-fatal; a failed shard now replaces itself alone, see
 * SHARD_REPLACEMENT_LIMIT below.)
 *
 * THE COUNT IS A CAPACITY POLICY, MEASURED TWICE (2026-09-26).
 *
 * The first cut ran two workers on any host with four or more logical CPUs.
 * engine-01 reports four, but they are two EPYC Milan cores with SMT, and at
 * 780-880 dealing tables the second worker showed what that means:
 *
 *     poker_horse_decision_fallbacks_total     0.0 /s from 07:15Z (24-31 /s before)
 *     lane oldest queued job                   3-6 s        (12-13.5 s before)
 *     fleet                                    830-940 hands/min (680-945)
 *     poker_event_loop_delay_p50_ms            300-650      (20 before)
 *     host                                     95-100% busy
 *     poker_tournament_managers_quarantined    0 -> 27 in 30 minutes
 *
 * The horses thought, and the main thread paid for it: the tournament lease
 * renewal pass missed its 20 s proof window in the two storms it met (07:10
 * and 07:35Z, "lease generation expired before it was renewed"), 27 managers
 * were quarantined, their terminal engines answered stopped_bank_custody_
 * unwritten at the next break, and that held the restart certificate shut
 * for every release. A brain that thinks on a host that then drops leases is
 * not a better engine.
 *
 * So the default counts PHYSICAL cores, which Node cannot see, by the only
 * safe assumption for a cloud host: two threads per core. One worker until
 * the host has three physical cores (six logical), two from there, never
 * more than two by default where a worker cannot yield (where it can, see
 * 2026-10-12 below). HORSE_DECISION_WORKERS raises it explicitly for
 * an operator who knows the host, still capped by availableParallelism() - 2
 * (one context for the main loop, one for an equity worker).
 *
 * THE SECOND WORKER ON A TWO-CORE HOST IS ADMITTED ONLY WHERE IT YIELDS
 * (2026-09-26, later). What the 08:19Z storm measured was not the database
 * (heartbeat_tournament_leases_v4: 47 ms mean, 4.6 s max through it) but the
 * main thread losing the CPU to two best-effort threads. workerPriority.ts
 * now has every decision worker lower itself to nice 10 on Linux before it
 * loads a solver store, so the kernel hands the main loop the core whenever
 * both want it. On such a platform a two-core host runs two workers again:
 * the horses think, and the lease renewal pass is never the thread that
 * waits. Anywhere the worker cannot yield, the physical-core rule stands.
 *
 * WHERE THE WORKERS YIELD, THE DEFAULT FOLLOWS THE PHYSICAL CORES, BOUNDED BY
 * THE JOURNAL'S DISK (2026-10-12). The engine host is now a KVM guest with
 * eight logical CPUs on four EPYC Milan cores. Measured read-only
 * there (Prometheus 15-minute means, /health, top -H, the private journal):
 *
 *     both decision workers (nice 10)          99% CPU each at every peak
 *     host                                     4.5 of 8 logical CPUs idle
 *     lane oldest queued job, 1,500-1,700      2-4 s (Oct 11 21:00Z to
 *       horses seated                            Oct 12 04:00Z, before #6700)
 *     the same at 2,070 horses (Oct 12 05:22Z) 5.8-7.4 s, 450-510 queued
 *     at 600-950 horses (07:00-11:00Z)         under 0.2 s, 1-3 queued
 *
 * The queue followed the floor, not a release: it was 140-257 deep with the
 * oldest job 2-4 s before release 9d567463 at the same load, and per-decision
 * worker CPU did not rise with it (journal sample of 16,267 decisions,
 * 09:25-11:25Z: 18.7 ms a decision, of which the Phase 7 tournament utility
 * 60%, the reference brain 27%, the joint owner 8.6%; the October 11 daily
 * means were 20.4 ms, 63%, 26% and 9%). Two threads were the ceiling while
 * half the host idled. So where the workers yield, the default is one worker
 * per physical core but one (which the main loop, the equity pool and the
 * journal writers keep), never fewer than the two it has always run: three
 * on this host, still two on a two-core host and on six logical CPUs.
 *
 * ONE YIELDING WORKER PER PHYSICAL CORE (2026-10-16). Every horse decides
 * with the full brain now (workerRuntime.ts, "THE WORKER DECIDES WITH THE
 * QUALIFIED BRAIN"), so the lane must carry the qualified sample at the
 * floor's peak instead of shedding it. Measured read-only on the engine host
 * on 2026-10-16 (release 4c3509e5, 18:40-18:55Z, 379 tables, 200 tournaments):
 *
 *     three decision workers (nice 10)        81-95% CPU each
 *     main loop                                79% of a core, p50 delay 20 ms
 *     HorseLeagueComputeProcess (nice 19)      96% of a core (the 16:00 window)
 *     host                                     load 8.8 on 8 logical CPUs,
 *                                              17-21% idle
 *     decisions                                72 a second, 2.14 worker-seconds
 *                                              of compute a second
 *     request -> journal                       p50 371 ms, p90 2.4 s, p99 3.4 s
 *
 * The main loop needs most of one core and every other live thread is
 * small, so the default is one decision worker per physical core where they
 * yield (four on this host, eight on sixteen logical CPUs), still bounded by
 * logical CPUs less two and by the journal's disk below. Where they cannot
 * yield, the two-worker rule above stands. Nothing about this host's count
 * changes until the journal's disk admits the fourth shard: on the 80 GB disk
 * it reads three (see horseJournalShardCapacity), which is the measured
 * reason the engine host needs its disk upgraded with its plan.
 *
 * Shards 0/1 retain 8 GiB of segments; new shards 2+ default to 4 GiB
 * (runtimeHorseJournalArchiveOptions), each with a 6 GiB catalog ceiling. A default that added
 * shards the disk cannot hold would fill the host, so the default never
 * exceeds horseJournalShardCapacity: existing shards' remaining growth is
 * charged before new worst-case allocations, with a reserve left over. The
 * 2026-10-12 host reading (23,377,231,872 bytes free; existing archives
 * 13,881,448 and 13,479,580 KiB) admits the third 11 GiB shard after
 * charging 6,342,045,696 bytes of existing growth and a 4 GiB reserve. An explicit
 * HORSE_DECISION_WORKERS is the operator's call and is not bounded by it.
 */
export const HORSE_DECISION_WORKERS_ENV = 'HORSE_DECISION_WORKERS';
export const DEFAULT_HORSE_DECISION_WORKERS = 2;
export const MAX_HORSE_DECISION_WORKERS = 8;

/** Logical CPUs per physical core assumed when nothing says otherwise. */
export const ASSUMED_THREADS_PER_CORE = 2;

export function horseDecisionWorkerCount(input: {
  requested?: string | number | null | undefined;
  cores: number;
  /** Whether a worker can lower its own thread priority (workerPriority.ts). */
  canYield?: boolean;
  /** The most worker shards whose journal archives the journal's filesystem
   * can hold (horseJournalShardCapacity); absent when nothing is journaled.
   * Bounds the default only. */
  journalShards?: number;
}): number {
  const logical = Number.isSafeInteger(input.cores) && input.cores > 0 ? input.cores : 1;
  // An explicit request may use every logical CPU but the main loop's and one
  // equity worker's. Where the workers yield, the default is one per physical
  // core (2026-10-16), never fewer than two; where they cannot, it leaves a
  // whole physical core for the main loop and stays at two at most.
  const explicitCapacity = Math.max(1, logical - 2);
  const physical = Math.max(1, Math.floor(logical / ASSUMED_THREADS_PER_CORE));
  const cpuDefault = input.canYield
    ? Math.min(Math.max(DEFAULT_HORSE_DECISION_WORKERS, physical), explicitCapacity)
    : Math.min(DEFAULT_HORSE_DECISION_WORKERS, physical - 1);
  const journalShards =
    typeof input.journalShards === 'number' &&
    Number.isSafeInteger(input.journalShards) &&
    input.journalShards >= 1
      ? input.journalShards
      : MAX_HORSE_DECISION_WORKERS;
  const defaultCount = Math.max(1, Math.min(cpuDefault, journalShards, MAX_HORSE_DECISION_WORKERS));
  const raw =
    typeof input.requested === 'number'
      ? input.requested
      : typeof input.requested === 'string' && /^\d+$/.test(input.requested.trim())
        ? Number(input.requested.trim())
        : NaN;
  if (Number.isSafeInteger(raw) && raw >= 1 && raw <= MAX_HORSE_DECISION_WORKERS) {
    return Math.max(1, Math.min(explicitCapacity, raw));
  }
  return defaultCount;
}

export { horseDecisionShard };

export interface LiveHorseDecisionWorkerShardStatus {
  index: number;
  solverStores: LiveHorseDecisionWorkerStatus['solverStores'];
  solverPolicyArtifact: LiveHorseDecisionWorkerStatus['solverPolicyArtifact'];
  upgradeManifest?: LiveHorseDecisionWorkerStatus['upgradeManifest'];
  isolateMemory?: LiveHorseDecisionWorkerStatus['isolateMemory'];
  isolateMemoryAgeMs?: number | null;
  mainHistoryCache?: LiveHorseDecisionWorkerStatus['mainHistoryCache'];
  phase: LiveHorseDecisionWorkerPhase;
  retainedRequestBytes?: number | null;
  retainedRequestLimitBytes?: number | null;
  pendingPlanReservations?: number | null;
  requestCapacityRefusals?: number | null;
  queueDepth: number;
  inFlightJobs: number;
  completedJobs: number;
  expiredJobs: number;
  recoverableRequestErrors?: number;
  oldestQueuedAgeMs: number | null;
  oldestQueuedDecisionAgeMs: number | null;
  lastComputeMs: number | null;
  lastError: string | null;
}

export interface LiveHorseDecisionLaneStatus extends LiveHorseDecisionWorkerStatus {
  /** Number of main-owned client caches represented by the aggregate. */
  mainHistoryCacheClientCount?: number;
  mainHistoryRetentionBudget?: ReturnType<typeof mainHorseHistoryRetentionBudget.status>;
  workerCount: number;
  /** The journal shards the disk admitted at construction (null: no journal). */
  journalShardCapacity: number | null;
  /** Why that reading was refused (the two-worker ceiling), else null. */
  journalCapacityUnreadable: string | null;
  /** Shards replaced alone since boot (2026-11-06); optional for the sole-client surface. */
  shardReplacements?: number;
  workers: LiveHorseDecisionWorkerShardStatus[];
}

/** The public surface every caller uses; the sole client and the lane both offer it. */
export interface LiveHorseDecisionLane {
  requestV31Control?(
    request: V31ControlRequest
  ): Promise<Array<V31ControlAck & { worker: number }>>;
  ready(): Promise<HorseDecisionWorkerReadiness>;
  status(): LiveHorseDecisionLaneStatus;
  decideFast(
    snapshot: LiveHorseDecisionSnapshot,
    signal?: AbortSignal,
    options?: HorseDecisionJobOptions
  ): Promise<FastHorseDecisionResult>;
  decideDeep(
    snapshot: LiveHorseDecisionSnapshot & { rngBefore: number; deepEquity: number },
    signal?: AbortSignal,
    options?: HorseDecisionJobOptions
  ): Promise<DeepHorseDecisionResult>;
  observeCompletedHand(
    observation: CompletedHandObservation,
    signal?: AbortSignal
  ): Promise<HorseDecisionWorkerAck>;
  commitDecisionEffects(
    result: FastHorseDecisionResult,
    acceptance: HorsePlanAcceptance
  ): Promise<HorseDecisionWorkerAck>;
  decideDiscard(
    snapshot: PineappleDiscardSnapshot,
    signal?: AbortSignal
  ): Promise<PineappleDiscardResult>;
  observeDiscardExecution(execution: HorseDiscardExecutionObservation): void;
  runWithDispatchBarrier<T>(fn: () => T): T;
  stop(): Promise<void>;
}

export interface LiveHorseDecisionLaneOptions extends LiveHorseDecisionWorkerClientOptions {
  /** Tests pin the count; production derives it (horseDecisionWorkerCount). */
  workers?: number;
  /** The journal capacity measured before construction off the event loop
   * (horseJournalShardCapacityMeasured); absent, the constructor reads it. */
  journalCapacity?: { shards: number | undefined };
  /** Tests pin the clock the shard replacement window reads. */
  shardReplacementNow?: () => number;
  /**
   * 2026-11-13 STYLE READ LIVE SWITCH: how the main thread reads the per-option runtime states it delivers to
   * every worker (styleSwitchDelivery.ts). Absent: the production database read. false: no delivery, so every
   * option stays at its source default (off).
   */
  styleSwitchRead?: (() => Promise<unknown>) | false;
  /**
   * Publishes this release's option registry at every switch read (optionRegistryPublisher.ts: the database guard
   * against the reset trap). Absent: the production publish, but ONLY with the production read (a lane given its
   * own styleSwitchRead publishes nothing unless it passes one here). false: never publish.
   */
  optionRegistryPublish?: (() => Promise<unknown>) | false;
  /**
   * THE TRIAL'S OWN READ (2026-12-03, HorseOptionTrial.ts). Absent: the production read
   * (fn_ca_horse_option_trial_effective) when the switch read is the production one, none otherwise (a test that
   * injects its own switch read gets no trial unless it passes one). false: never read (no trial).
   */
  optionTrialRead?: (() => Promise<unknown>) | false;
  /**
   * 2026-11-19 ENGINE RUNTIME SETTINGS (runtimeSettings/index.ts): absent, the production database read starts
   * with the production switch read; false never starts it (every hand pins the compiled defaults).
   */
  runtimeSettings?: false;
}

const PHASE_RANK: Record<LiveHorseDecisionWorkerPhase, number> = {
  failed: 4,
  stopping: 3,
  starting: 2,
  stopped: 1,
  ready: 0,
};

const maxOf = (values: Array<number | null>): number | null =>
  values.reduce<number | null>(
    (max, v) => (v === null ? max : max === null || v > max ? v : max),
    null
  );
const minOf = (values: Array<number | null>): number | null =>
  values.reduce<number | null>(
    (min, v) => (v === null ? min : min === null || v < min ? v : min),
    null
  );
const sumOf = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/**
 * ONE SHARD'S LOSS IS ONE SHARD'S LOSS (2026-11-06).
 *
 * Until today any decision worker's unexpected loss was process-fatal: the
 * client's onFatal reached GameServer, which revoked every dealer and threw,
 * so one isolate's death restarted the whole engine - every table, every
 * live hand, and the learned memory of all eight shards - to replace one.
 * A shard now replaces itself. Its pending work was already rejected to its
 * own callers by fail(), whose existing liveness fallback checks or folds
 * those seats; plans the dead worker issued find no ownership on the new one
 * and retire. The replacement hydrates from the same durable reads every
 * worker boots from and must load the same solver corpus as the first ready
 * worker. It is NOT silent: the replacement is counted, logged and exposed
 * as `shardReplacements` on the lane status.
 *
 * It stays process-fatal exactly as before when: the pool has not finished
 * booting, the pool is stopping, the replacement fails to become ready or
 * loads a different corpus, or one shard has already been replaced
 * SHARD_REPLACEMENT_LIMIT times inside SHARD_REPLACEMENT_WINDOW_MS (a worker
 * that keeps dying is a defect a fresh process must surface).
 */
export const SHARD_REPLACEMENT_LIMIT = 3;
export const SHARD_REPLACEMENT_WINDOW_MS = 30 * 60_000;

export interface HorseDecisionShardReplacement {
  shard: number;
  at: number;
  error: string;
}

function readinessIdentity(r: HorseDecisionWorkerReadiness): string {
  return JSON.stringify([
    r.solverStores,
    r.solverPolicyArtifact.policyVersion,
    r.solverPolicyArtifact.schemaSha256,
    r.solverPolicyArtifact.totalPolicies,
    r.upgradeManifest?.manifestDigest ?? null,
  ]);
}

function sameReadinessCorpus(
  first: HorseDecisionWorkerReadiness,
  r: HorseDecisionWorkerReadiness
): boolean {
  const a = first.solverStoreIdentity;
  const b = r.solverStoreIdentity;
  // Preserve legacy handshakes without identity, but never equate a missing
  // or malformed identity to a genuinely loaded content-addressed corpus.
  if (a === undefined && b === undefined) return true;
  return (
    isHorseSolverStoreIdentity(a) &&
    isHorseSolverStoreIdentity(b) &&
    sameSolverStoreIdentity(a.charts, b.charts) &&
    sameSolverStoreIdentity(a.postflop, b.postflop)
  );
}

export class LiveHorseDecisionWorkerPool implements LiveHorseDecisionLane {
  private readonly observerParticipants = new HorseObserverParticipantRegistry();
  private readonly clients: LiveHorseDecisionWorkerClient[];
  private readonly readyPromise: Promise<HorseDecisionWorkerReadiness>;
  private readonly clientOptions: LiveHorseDecisionWorkerClientOptions;
  private readonly onFatal?: (error: Error) => void;
  private readonly now: () => number;
  private booted: HorseDecisionWorkerReadiness | null = null;
  private stopping = false;
  private readonly replacements: HorseDecisionShardReplacement[] = [];
  private replacementCount = 0;
  /** HA-10878-1 lifecycle: the last switch delivery broadcast, handed to every shard spawned after it. */
  private lastStyleSwitch: StyleSwitchStateMessage | null = null;
  /** The journal shards the disk can hold, read once at construction. */
  readonly journalShardCapacity: number | undefined;
  /** Why the capacity reading was refused, read once with it. */
  readonly journalCapacityUnreadable: string | null;

  constructor(options: LiveHorseDecisionLaneOptions = {}) {
    this.journalShardCapacity = options.journalCapacity
      ? options.journalCapacity.shards
      : horseJournalShardCapacity();
    this.journalCapacityUnreadable = horseJournalCapacityUnreadableReason();
    const count = horseDecisionWorkerCount({
      requested: options.workers ?? process.env[HORSE_DECISION_WORKERS_ENV],
      cores: availableParallelism(),
      canYield: decisionWorkersCanYield(),
      journalShards: this.journalShardCapacity,
    });
    const clientOptions: LiveHorseDecisionWorkerClientOptions = {
      ...options,
      ownPublicHistory:
        options.ownPublicHistory ?? (options.workerFactory ? undefined : readHorseOwnPublicHistory),
    };
    delete (clientOptions as LiveHorseDecisionLaneOptions).workers;
    delete (clientOptions as LiveHorseDecisionLaneOptions).journalCapacity;
    delete (clientOptions as LiveHorseDecisionLaneOptions).shardReplacementNow;
    this.onFatal = clientOptions.onFatal;
    delete clientOptions.onFatal;
    this.clientOptions = clientOptions;
    this.now = options.shardReplacementNow ?? Date.now;
    this.clients = Array.from({ length: count }, (_, index) => this.spawnShardClient(index, count));
    this.readyPromise = this.awaitAllReady().then((readiness) => {
      this.booted = readiness;
      return readiness;
    });
    void this.readyPromise.catch(() => undefined);
  }

  private spawnShardClient(index: number, count: number): LiveHorseDecisionWorkerClient {
    const client: LiveHorseDecisionWorkerClient = new LiveHorseDecisionWorkerClient({
      ...this.clientOptions,
      shard: { index, count },
      onFatal: (error) => this.shardFailed(index, client, error),
    });
    // HA-10878-1 LIFECYCLE: a shard spawned after a delivery (a replacement) is handed the delivery the running
    // shards hold, as its first message, before any request can reach it. Its age is measured from the database
    // read, so a reading the running shards would refuse as stale or unreadable is refused by it too.
    if (this.lastStyleSwitch) client.postStyleSwitch(this.lastStyleSwitch);
    return client;
  }

  private fatal(error: Error): void {
    // The production callback throws on purpose so the process's fatal
    // shutdown owns the exit (GameServer); the client already invoked us from
    // a microtask, so the throw surfaces exactly as it did before.
    this.onFatal?.(error);
  }

  private shardFailed(index: number, failed: LiveHorseDecisionWorkerClient, error: Error): void {
    if (this.clients[index] !== failed) return;
    const first = this.booted;
    // THE HORSE ERROR LOG (2026-11-24): a lost decision worker is a durable row whether it is replaced
    // alone or ends the process (GameServer's shutdown waits for the write). Never throws.
    const workerFailed = (outcome: string): void =>
      recordHorseError({ type: 'worker_failed', reason: outcome, error, extra: { shard: index } });
    if (first === null || this.stopping) {
      workerFailed(first === null ? 'failed_before_boot' : 'failed_while_stopping');
      return this.fatal(error);
    }
    const at = this.now();
    const recent = this.replacements.filter(
      (r) => r.shard === index && at - r.at < SHARD_REPLACEMENT_WINDOW_MS
    );
    workerFailed(
      recent.length >= SHARD_REPLACEMENT_LIMIT ? 'replacement_limit_fatal' : 'replaced_alone'
    );
    if (recent.length >= SHARD_REPLACEMENT_LIMIT) {
      return this.fatal(
        new Error(
          `horse decision shard ${index} failed ${recent.length + 1} times in ` +
            `${SHARD_REPLACEMENT_WINDOW_MS / 60_000} minutes; last: ${error.message}`
        )
      );
    }
    this.replacements.push({ shard: index, at, error: error.message });
    if (this.replacements.length > 64) this.replacements.splice(0, this.replacements.length - 64);
    this.replacementCount += 1;
    console.error(
      `[LiveHorseDecisionWorker] shard ${index} failed (${error.message}); replacing that shard ` +
        `alone (${recent.length + 1}/${SHARD_REPLACEMENT_LIMIT} in ` +
        `${SHARD_REPLACEMENT_WINDOW_MS / 60_000} min). The other ${this.clients.length - 1} keep dealing.`
    );
    const replacement = this.spawnShardClient(index, this.clients.length);
    this.clients[index] = replacement;
    replacement.ready().then(
      (readiness) => {
        if (this.clients[index] !== replacement) return;
        if (
          readinessIdentity(readiness) !== readinessIdentity(first) ||
          !sameReadinessCorpus(first, readiness)
        ) {
          this.fatal(
            new Error(`replacement horse decision shard ${index} loaded a different solver corpus`)
          );
          return;
        }
        console.log(`[LiveHorseDecisionWorker] shard ${index} replacement is ready`);
      },
      (readyError: unknown) => {
        if (this.clients[index] !== replacement || this.stopping) return;
        this.fatal(readyError instanceof Error ? readyError : new Error(String(readyError)));
      }
    );
  }

  /** Every shard replacement since boot, newest last (bounded to 64). */
  shardReplacements(): { total: number; recent: HorseDecisionShardReplacement[] } {
    return { total: this.replacementCount, recent: this.replacements.slice() };
  }

  get workerCount(): number {
    return this.clients.length;
  }

  async requestV31Control(
    request: V31ControlRequest
  ): Promise<Array<V31ControlAck & { worker: number }>> {
    const outcomes = await Promise.allSettled(
      this.clients.map((client) => client.requestV31Control(request))
    );
    return outcomes.map((outcome, worker) =>
      outcome.status === 'fulfilled'
        ? { ...outcome.value, worker }
        : {
            type: 'V31_STORE_CONTROL_ACK',
            operation: request.operation,
            requestId: request.requestId,
            ok: false,
            count: 0,
            dataset: null,
            error: 'worker_control_outcome_unknown',
            worker,
          }
    );
  }
  /** 2026-11-13 STYLE READ LIVE SWITCH: one configuration to every shard; a shard that misses it goes stale to off. */
  broadcastStyleSwitch(message: StyleSwitchStateMessage): void {
    this.lastStyleSwitch = message;
    // OPPONENT HUD (2026-11-20, lane OPPONENT-HUD): the engine attaches opponent profiles exactly while the reading the
    // workers get has omahaOpponentLifetimeHud on (an unreadable reading disarms; never throws).
    armOpponentHudFromSwitch(message);
    // horseRunItTwiceIsPriced is decided on the main thread (HorseRunItTwiceSwitch.ts): it reads the same message.
    receiveHorseRunItTwiceSwitchMessage(message);
    for (const client of this.clients) client.postStyleSwitch(message);
  }
  /** THE TRIAL'S OWN DELIVERY (2026-12-03): one trial reading to every shard. A shard that misses it (a replacement
   * included, until the next read within 30 s) has no trial, which is the safe side. */
  broadcastOptionTrial(message: OptionTrialStateMessage): void {
    const activeTrialOption =
      message.status === 'ok'
        ? (parseOptionTrialConfig(message.config, Date.now()).trial?.option ?? null)
        : null;
    armOpponentHudFromTrial(activeTrialOption);
    for (const client of this.clients) client.postOptionTrial(message);
  }
  private shard(fence: string): LiveHorseDecisionWorkerClient {
    return this.clients[horseDecisionShard(fence, this.clients.length)]!;
  }

  private async awaitAllReady(): Promise<HorseDecisionWorkerReadiness> {
    const readiness = await Promise.all(this.clients.map((client) => client.ready()));
    const first = readiness[0]!;
    const identity = readinessIdentity;
    const expected = identity(first);
    const divergent = readiness.findIndex(
      (r) => identity(r) !== expected || !sameReadinessCorpus(first, r)
    );
    if (divergent >= 0) {
      // Two brains with different corpora would make a table's play depend on
      // its shard. Refuse readiness; GameServer treats that as a boot failure
      // and stops the lane, which joins these already-started stops.
      void Promise.allSettled(this.clients.map((client) => client.stop()));
      throw new Error(
        `live horse decision worker ${divergent} loaded a different solver corpus than worker 0`
      );
    }
    return first;
  }

  ready(): Promise<HorseDecisionWorkerReadiness> {
    return this.readyPromise;
  }

  /** Zero-allocation max oldest queued age across all shards (incident 1e532243 Phase 6). */
  oldestQueuedAgeMs(now = Date.now()): number | null {
    let maxAge: number | null = null;
    for (let i = 0; i < this.clients.length; i++) {
      const age = this.clients[i]!.oldestQueuedAgeMs(now);
      if (age !== null && (maxAge === null || age > maxAge)) maxAge = age;
    }
    return maxAge;
  }

  status(): LiveHorseDecisionLaneStatus {
    const all = this.clients.map((client) => client.status());
    const caches = all.flatMap((s) => (s.mainHistoryCache ? [s.mainHistoryCache] : []));
    const mainHistoryCache = caches.length
      ? caches.reduce((sum, s) => ({
          owner: 'main' as const,
          entries: sum.entries + s.entries,
          maxEntries: sum.maxEntries + s.maxEntries,
          decodedPacketCount: sum.decodedPacketCount + s.decodedPacketCount,
          serializedPacketCount: sum.serializedPacketCount + s.serializedPacketCount,
          acknowledgedCount: sum.acknowledgedCount + s.acknowledgedCount,
          pendingCount: sum.pendingCount + s.pendingCount,
          retainedSerializedUtf8Bytes:
            sum.retainedSerializedUtf8Bytes + s.retainedSerializedUtf8Bytes,
        }))
      : null;
    const retentionSum = (
      key:
        | 'retainedRequestBytes'
        | 'retainedRequestLimitBytes'
        | 'pendingPlanReservations'
        | 'requestCapacityRefusals'
    ): number | null => {
      const values = all.map((s) => s[key]);
      return values.every(
        (value): value is number => typeof value === 'number' && Number.isFinite(value)
      )
        ? sumOf(values)
        : null;
    };
    const first = all[0]!;
    const phase = all.reduce<LiveHorseDecisionWorkerPhase>(
      (worst, s) => (PHASE_RANK[s.phase] > PHASE_RANK[worst] ? s.phase : worst),
      first.phase
    );
    const latest = all.reduce((best, s) =>
      s.lastCompletedAt !== null &&
      (best.lastCompletedAt === null || s.lastCompletedAt > best.lastCompletedAt)
        ? s
        : best
    );
    const lastExpired = all.reduce((best, s) =>
      s.lastExpiredAt !== null &&
      (best.lastExpiredAt === null || s.lastExpiredAt > best.lastExpiredAt)
        ? s
        : best
    );
    const lastRecoverable = all.reduce((best, s) =>
      s.lastRecoverableRequestErrorAt !== null &&
      (best.lastRecoverableRequestErrorAt === null ||
        s.lastRecoverableRequestErrorAt > best.lastRecoverableRequestErrorAt)
        ? s
        : best
    );
    const governors = all.map((s) => s.governor).filter((g) => g !== null);
    // The most throttled worker is the one the alerts must see.
    const governor =
      governors.length === 0
        ? null
        : governors.reduce((worst, g) => (g.scale < worst.scale ? g : worst));
    return {
      phase,
      startedAt: minOf(all.map((s) => s.startedAt)),
      readyAt: all.every((s) => s.readyAt !== null) ? maxOf(all.map((s) => s.readyAt)) : null,
      maxInFlight: sumOf(all.map((s) => s.maxInFlight)),
      retainedRequestBytes: retentionSum('retainedRequestBytes'),
      retainedRequestLimitBytes: retentionSum('retainedRequestLimitBytes'),
      pendingPlanReservations: retentionSum('pendingPlanReservations'),
      requestCapacityRefusals: retentionSum('requestCapacityRefusals'),
      queueDepth: sumOf(all.map((s) => s.queueDepth)),
      inFlightJobs: sumOf(all.map((s) => s.inFlightJobs)),
      activeRequestId: first.activeRequestId,
      activeJobAgeMs: maxOf(all.map((s) => s.activeJobAgeMs)),
      oldestQueuedAgeMs: maxOf(all.map((s) => s.oldestQueuedAgeMs)),
      oldestQueuedDecisionAgeMs: maxOf(all.map((s) => s.oldestQueuedDecisionAgeMs)),
      lastCompletedAt: latest.lastCompletedAt,
      lastComputeMs: latest.lastComputeMs,
      completedJobs: sumOf(all.map((s) => s.completedJobs)),
      expiredJobs: sumOf(all.map((s) => s.expiredJobs)),
      lastExpiredAt: lastExpired.lastExpiredAt,
      lastExpiredRequestType: lastExpired.lastExpiredRequestType,
      lastExpiredPhase: lastExpired.lastExpiredPhase,
      recoverableRequestErrors: sumOf(all.map((s) => s.recoverableRequestErrors)),
      lastRecoverableRequestErrorAt: lastRecoverable.lastRecoverableRequestErrorAt,
      lastRecoverableRequestErrorType: lastRecoverable.lastRecoverableRequestErrorType,
      lastRecoverableRequestError: lastRecoverable.lastRecoverableRequestError,
      lastError: all.find((s) => s.lastError !== null)?.lastError ?? null,
      solverStores: first.solverStores,
      solverPolicyArtifact: first.solverPolicyArtifact,
      upgradeManifest: first.upgradeManifest ?? null,
      governor: governor ? { ...governor } : null,
      statusSampledAt: minOf(all.map((s) => s.statusSampledAt)),
      isolateMemory: null,
      isolateMemoryAgeMs: null,
      mainHistoryCache,
      mainHistoryCacheClientCount: caches.length,
      mainHistoryRetentionBudget: mainHorseHistoryRetentionBudget.status(),
      workerCount: all.length,
      journalShardCapacity: this.journalShardCapacity ?? null,
      journalCapacityUnreadable: this.journalCapacityUnreadable,
      shardReplacements: this.replacementCount,
      workers: all.map((s, index) => ({
        index,
        solverStores: s.phase === 'ready' ? s.solverStores : null,
        solverPolicyArtifact: s.phase === 'ready' ? s.solverPolicyArtifact : null,
        upgradeManifest: s.phase === 'ready' ? (s.upgradeManifest ?? null) : null,
        isolateMemory: s.isolateMemory ?? null,
        isolateMemoryAgeMs: s.isolateMemoryAgeMs ?? null,
        mainHistoryCache: s.mainHistoryCache ?? null,
        phase: s.phase,
        retainedRequestBytes: s.retainedRequestBytes ?? null,
        retainedRequestLimitBytes: s.retainedRequestLimitBytes ?? null,
        pendingPlanReservations: s.pendingPlanReservations ?? null,
        requestCapacityRefusals: s.requestCapacityRefusals ?? null,
        queueDepth: s.queueDepth,
        inFlightJobs: s.inFlightJobs,
        completedJobs: s.completedJobs,
        expiredJobs: s.expiredJobs,
        recoverableRequestErrors: s.recoverableRequestErrors,
        oldestQueuedAgeMs: s.oldestQueuedAgeMs,
        oldestQueuedDecisionAgeMs: s.oldestQueuedDecisionAgeMs,
        lastComputeMs: s.lastComputeMs,
        lastError: s.lastError,
      })),
    };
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
    const original = structuredClone(snapshot);
    const shardIndex = horseDecisionShard(original.fence, this.clients.length);
    return this.clients[shardIndex]!.decideFastDetached(
      original,
      signal,
      options,
      snapshotMetrics
    ).then((result) => {
      // Only the validated original FAST can register this observer. A rejected
      // or never-delivered decision cannot enroll another horse in a hand.
      try {
        this.observerParticipants.capture(original);
      } catch (error) {
        throw markHorseDecisionRejection(error, 'post_result_failed');
      }
      // Pure read-only rolling latency telemetry for /health (bounded O(1) memory,
      // never mutates result, never throws).
      recordHorseDecisionLatencySample({
        workerIndex: shardIndex,
        variant: original.gameState.gameVariant,
        computeMs: result.computeMs,
        transitions: result.decision.policyGraph?.transitions,
      });
      return result;
    });
  }

  decideDeep(
    snapshot: LiveHorseDecisionSnapshot & { rngBefore: number; deepEquity: number },
    signal?: AbortSignal,
    options?: HorseDecisionJobOptions
  ): Promise<DeepHorseDecisionResult> {
    return this.shard(snapshot.fence).decideDeep(snapshot, signal, options);
  }

  observeCompletedHand(
    observation: CompletedHandObservation,
    signal?: AbortSignal
  ): Promise<HorseDecisionWorkerAck> {
    if (observation.terminalOnlySourceRelease !== undefined) {
      const owner = horseDecisionShard(observation.fence, this.clients.length);
      return this.clients[owner]!.observeCompletedHand(observation, signal);
    }
    // The owner journals the hand. Other shards receive public completion
    // only for the same original observer's already-existing private view;
    // the pool supplies admission from validated original FASTs.
    const original = {
      ...observation,
      observerParticipants: this.observerParticipants.take(observation),
    };
    const owner = horseDecisionShard(original.fence, this.clients.length);
    const ack = this.clients[owner]!.observeCompletedHand(original, signal);
    if (this.clients.length > 1) {
      const mirrorBase: CompletedHandObservation = { ...original };
      delete mirrorBase.acceptedActorRoster;
      delete mirrorBase.horseTurnClocks;
      let detachedMirror: CompletedHandObservation | null = null;
      let mirrorMetrics: HorseRequestAllowanceMetrics | null = null;
      try {
        mirrorMetrics = horseRequestAllowanceMetrics(mirrorBase);
        detachedMirror = structuredClone(mirrorBase);
      } catch {
        // Validation/clone failure falls back to per-client mirrorCompletedHand
        // so mirror unavailability telemetry fires identically without touching ack.
      }
      for (let index = 0; index < this.clients.length; index++) {
        if (index === owner) continue;
        if (detachedMirror && mirrorMetrics) {
          this.clients[index]!.mirrorCompletedHandDetached(detachedMirror, mirrorMetrics);
        } else {
          this.clients[index]!.mirrorCompletedHand(original);
        }
      }
    }
    return ack;
  }

  commitDecisionEffects(
    result: FastHorseDecisionResult,
    acceptance: HorsePlanAcceptance
  ): Promise<HorseDecisionWorkerAck> {
    // The result's fence is its request's fence, so this is the client that
    // issued the plan and holds its ownership.
    return this.shard(result.fence).commitDecisionEffects(result, acceptance);
  }

  decideDiscard(
    snapshot: PineappleDiscardSnapshot,
    signal?: AbortSignal
  ): Promise<PineappleDiscardResult> {
    return this.shard(snapshot.fence).decideDiscard(snapshot, signal);
  }

  observeDiscardExecution(execution: HorseDiscardExecutionObservation): void {
    this.shard(execution.request.fence).observeDiscardExecution(execution);
  }

  runWithDispatchBarrier<T>(fn: () => T): T {
    // Nested barriers are supported by each client (a depth counter), so the
    // callback runs inside every shard's barrier at once.
    const run = (index: number): T =>
      index >= this.clients.length
        ? fn()
        : this.clients[index]!.runWithDispatchBarrier(() => run(index + 1));
    return run(0);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const outcomes = await Promise.allSettled(this.clients.map((client) => client.stop()));
    const failed = outcomes.find(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
    );
    if (failed) throw failed.reason;
  }
}

let singleton: LiveHorseDecisionWorkerPool | null = null;
let stoppingPool: LiveHorseDecisionWorkerPool | null = null;
let styleSwitchDelivery: ReturnType<typeof createStyleSwitchDelivery> | null = null;
let optionTrialDelivery: ReturnType<typeof createOptionTrialDelivery> | null = null;
let lifecycleGeneration = 0;
/**
 * HA-10878-1 LIFECYCLE, THE RULE: a decision worker resolves the persisted, authorised switch state before it serves
 * a decision that reads a switched option.
 * - Process start or restart: startLiveHorseDecisionWorker does not resolve (and GameServer does not open its dealer
 *   gate) until the first database read has been posted to every shard, or has failed. The read is bounded by
 *   STYLE_SWITCH_READ_TIMEOUT_MS; a failed first read leaves every shard as a running shard is left by an unreadable
 *   one: every non-style option at its release default, every style option off.
 * - Shard replacement: the replacement is handed the pool's last delivery as its first message (spawnShardClient).
 * - Reconnect: the delivery holds no connection of its own; a database reconnect is the next read, and a worker
 *   keeps one port for its life.
 * In every case the worker's parser applies on its first read exactly as on later ones, so a row the engine refuses
 * (a refused or unregistered name, or on for an off-only option: an owner hold, a measured harm, a superseded
 * option; HorseOptionSwitch.ts OPTION_SWITCH_OFF_ONLY) is never revived by a restart: such a row makes the
 * configuration invalid and every non-style option runs at its release default.
 */
let styleSwitchFirstDelivery: Promise<void> | null = null;

export async function startLiveHorseDecisionWorker(
  options: LiveHorseDecisionLaneOptions = {}
): Promise<LiveHorseDecisionLane> {
  const generation = lifecycleGeneration;
  // ENGINE RUNTIME SETTINGS (2026-11-19 + Wave H): start the bounded database
  // runtime-settings RPC immediately alongside journal capacity probing and
  // decision worker hydration so it adds zero serial latency after READY while
  // still completing before startLiveHorseDecisionWorker resolves.
  const startedRuntimeSettings =
    options.styleSwitchRead === undefined && options.runtimeSettings !== false;
  const runtimeSettingsBoot = startedRuntimeSettings
    ? startEngineRuntimeSettingsFromDatabase()
    : null;

  let createdPool: LiveHorseDecisionWorkerPool | null = null;
  const assertCurrent = (): void => {
    if (lifecycleGeneration !== generation) {
      throw new Error('live horse decision worker was stopped during startup');
    }
  };

  try {
    if (!singleton) {
      // The archive walk runs as a child process the event loop does not wait
      // on (horseJournalShardCapacityMeasured, 2026-10-15).
      const journalCapacity = options.journalCapacity ?? {
        shards: await horseJournalShardCapacityMeasured(process.env, {
          sufficientShards: MAX_HORSE_DECISION_WORKERS,
        }),
      };
      assertCurrent();
      if (!singleton) {
        createdPool = new LiveHorseDecisionWorkerPool({ ...options, journalCapacity });
        singleton = createdPool;
        console.log(
          `[LiveHorseDecisionWorker] ${singleton.workerCount} decision worker(s) sharded by table ` +
            `on ${availableParallelism()} logical CPU(s)` +
            (singleton.journalShardCapacity === undefined
              ? ''
              : `, journal disk ceiling ${singleton.journalShardCapacity} shard(s)`) +
            (process.env[HORSE_DECISION_WORKERS_ENV]
              ? ` (${HORSE_DECISION_WORKERS_ENV}=${process.env[HORSE_DECISION_WORKERS_ENV]})`
              : '')
        );
      }
    }
    const activePool = singleton;
    if (!activePool || lifecycleGeneration !== generation) {
      throw new Error('live horse decision worker was stopped during startup');
    }
    await Promise.all([activePool.ready(), runtimeSettingsBoot ?? Promise.resolve()]);
    assertCurrent();
    if (singleton !== activePool) {
      throw new Error('live horse decision worker was stopped during startup');
    }
    // THE TRIAL'S OWN DELIVERY (2026-12-03): started beside the switch, never awaited (no reading = no trial).
    const trialRead =
      options.optionTrialRead === false
        ? null
        : (options.optionTrialRead ??
          (options.styleSwitchRead === undefined ? readOptionTrialFromDatabase : null));
    if (!optionTrialDelivery && trialRead) {
      optionTrialDelivery = createOptionTrialDelivery({
        read: trialRead,
        broadcast: (message) => singleton?.broadcastOptionTrial(message),
      });
      void optionTrialDelivery.start().catch(() => undefined);
    }
    if (!styleSwitchDelivery && options.styleSwitchRead !== false) {
      const switchRead = options.styleSwitchRead ?? readStyleSwitchFromDatabase;
      const publishRegistry =
        options.optionRegistryPublish === false
          ? null
          : (options.optionRegistryPublish ??
            (options.styleSwitchRead === undefined ? publishOptionRegistryToDatabase : null));
      styleSwitchDelivery = createStyleSwitchDelivery({
        // The registry publish rides the same tick and is never awaited by the read: a failed publish cannot delay,
        // fail or change a delivery (optionRegistryPublisher.ts).
        read: publishRegistry
          ? () => {
              void Promise.resolve()
                .then(publishRegistry)
                .catch(() => undefined);
              return switchRead();
            }
          : switchRead,
        // whichever pool is live now, never one captured at start (review 72615f60 L2)
        broadcast: (message) => singleton?.broadcastStyleSwitch(message),
      });
      // the production boot (no injected reader) starts the Horses' shared opponent memory
      if (options.styleSwitchRead === undefined) startOpponentHudStore();
      styleSwitchFirstDelivery = styleSwitchDelivery.start().catch(() => undefined);
    }
    if (styleSwitchFirstDelivery) await styleSwitchFirstDelivery;
    return singleton;
  } catch (error) {
    if (startedRuntimeSettings && lifecycleGeneration === generation) {
      stopEngineRuntimeSettings();
    }
    if (createdPool && singleton === createdPool) {
      singleton = null;
      await createdPool.stop().catch(() => undefined);
    }
    throw error;
  }
}

export function getLiveHorseDecisionWorker(): LiveHorseDecisionLane {
  if (!singleton) throw new Error('live horse decision worker has not been started');
  return singleton;
}

const stoppedLaneStatus = (): LiveHorseDecisionLaneStatus => ({
  phase: 'stopped',
  startedAt: null,
  readyAt: null,
  maxInFlight: 0,
  queueDepth: 0,
  inFlightJobs: 0,
  activeRequestId: null,
  activeJobAgeMs: null,
  oldestQueuedAgeMs: null,
  oldestQueuedDecisionAgeMs: null,
  lastCompletedAt: null,
  lastComputeMs: null,
  completedJobs: 0,
  expiredJobs: 0,
  lastExpiredAt: null,
  lastExpiredRequestType: null,
  lastExpiredPhase: null,
  recoverableRequestErrors: 0,
  lastRecoverableRequestErrorAt: null,
  lastRecoverableRequestErrorType: null,
  lastRecoverableRequestError: null,
  lastError: null,
  solverStores: null,
  solverPolicyArtifact: null,
  upgradeManifest: null,
  governor: null,
  statusSampledAt: null,
  workerCount: 0,
  journalShardCapacity: null,
  journalCapacityUnreadable: null,
  workers: [],
});

export function liveHorseDecisionWorkerStatus(): LiveHorseDecisionLaneStatus {
  return singleton?.status() ?? stoppingPool?.status() ?? stoppedLaneStatus();
}

export function liveHorseDecisionOldestQueuedAgeMs(): number | null {
  return singleton?.oldestQueuedAgeMs() ?? null;
}

export async function stopLiveHorseDecisionWorker(): Promise<void> {
  lifecycleGeneration += 1;
  const owned = singleton;
  singleton = null;
  styleSwitchDelivery?.stop();
  styleSwitchDelivery = null;
  optionTrialDelivery?.stop();
  optionTrialDelivery = null;
  styleSwitchFirstDelivery = null;
  stopEngineRuntimeSettings();
  if (!owned) return;
  stoppingPool = owned;
  try {
    await owned.stop();
  } finally {
    if (stoppingPool === owned) stoppingPool = null;
  }
}
