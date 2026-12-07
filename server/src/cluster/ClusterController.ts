/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE CLUSTER CONTROLLER (Operation Table Stakes, Slice 6 - OPORD 1.4
 *  section 18). 2026-09-05.
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * "How do tables open and close with no human?" This. Every 5 s on the
 * leader it makes ONE call, fn_cash_clusters_tick_all_uncapped(eligible_by_main1),
 * and the SQL runs the worklist itself: for every due game it calls
 * fn_cash_cluster_tick_uncapped(game_id, eligible_horses), which locks the game row and
 * derives every decision from rows - must-move plans, a feeder opening, a
 * feeder promoted, a table breaking, roles renumbered, live or dormant. The
 * SQL is the brain; this file is the clock and the two things only the engine
 * side knows:
 *
 *   1. how many HORSES could sit at each Main 1 this cycle (a horse is a
 *      buyer, Law 10.5) - the fleet's whole census, keyed by table id;
 *   2. that a Main 1 with a seat needs a DEALER - woken through
 *      ensureCashTableEngine, the same door the Start button uses.
 *
 * ONE RPC PER PASS (2026-09-05). The first cut made one worklist RPC and then
 * one tick RPC per game through an eight-wide pool: 149 games, 12 passes a
 * minute, ~86,000 PostgREST round trips an hour, nearly all of which read the
 * rows and changed nothing. The pass is now one call (~0.7 s server-side for
 * 120 games, measured before applying) and the worklist decides which games
 * are due: a live, disabled, occupied or horse-wanted game every pass, a
 * dormant empty game every 30 s.
 *
 * A WAKE (2026-09-05). The engine already runs every table, so it tells the
 * controller when a seat changes or a hand ends on a cluster table:
 * `wakeCluster(gameId)`, in-process, no LISTEN/NOTIFY. The controller then
 * ticks THAT game once, through the per-game RPC, debounced 500 ms and
 * coalesced, so a game reacts inside a second rather than at the next pass -
 * and a dormant game's 30 s rest never delays a seat that just filled. A wake
 * is a no-op on a non-leader (no controller running) and never throws into
 * the engine.
 *
 * Nothing is remembered between ticks that decides anything. A tick that
 * throws is reported and the next tick starts from rows. Two leaders cannot
 * both act: every mutation is inside the SQL row lock and idempotent. The
 * maintenance freeze is honoured twice - here before any I/O (CLAUDE.md 13.5)
 * and again inside the SQL.
 *
 * Pre-cutover scope: cash_games rows with must_move = true only. The fleet's
 * DEFAULT_TABLES and every hand-made table (R9 manual) are not touched.
 */

import { supabase } from '../services/supabase.js';
import { reportError } from '../services/errorReporter.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { clusterMetrics } from './ClusterMetrics.js';
import {
  noteMovesPlanned,
  tickPlannedSourceTableIds,
  tickReportsMovesPlanned,
} from './seatBoundarySignals.js';
import {
  isClusterGameDestinationRefused,
  isSeatMoveDestinationRefused,
} from './destinationRefusalCooldown.js';

export const CLUSTER_TICK_MS = 5000;

/**
 * A wake is held this long so a burst of seat changes on one game (a feeder
 * filling from the lobby, a break moving four players at one hand boundary)
 * becomes one tick, not four. Half a second is well under the 5 s pass and
 * still far quicker than a human notices.
 */
export const CLUSTER_WAKE_DEBOUNCE_MS = 500;

/**
 * How long a dormant, enabled, EMPTY game with no horse eligible may go
 * between ticks. The decision lives in the SQL worklist
 * (fn_cash_clusters_tick_all_uncapped); this constant is the documented value the law
 * test pins against the migration. Anything seated, any horse wanted, or a
 * wake bypasses it.
 */
export const CLUSTER_DORMANT_REST_S = 180;

/**
 * A pass still open after this long is reported and the latch released. A real
 * pass is one RPC, well under a second. The only honest way past two minutes
 * is a database outage where the RPC hangs past the client's 15 s deadline -
 * and that is worth a `tick_stalled` report too; the overlapping pass it
 * allows is safe because every game's tick locks its own row.
 */
export const CLUSTER_TICK_STALL_MS = 120_000;

export interface ClusterRow {
  game_id: string;
  club_id?: string;
  main1_table_id: string | null;
  state?: string;
  enabled: boolean;
}

export interface ClusterTickResult {
  ok: boolean;
  game_id?: string;
  skipped?: string;
  reason?: string;
  seated_total?: number;
  tables?: number;
  buyers?: number;
  actions?: unknown[];
}

/** One entry of fn_cash_clusters_tick_all_uncapped's `results`. */
export interface ClusterTickAllEntry {
  game_id: string;
  main1_table_id: string | null;
  enabled: boolean;
  /** The worklist's `cash_games.state` for this game; feeds the state gauge. */
  state?: string;
  result?: ClusterTickResult;
  error?: { sqlstate?: string; message?: string };
}

/**
 * One entry of `rested_games` (20260906011113): a game the pass skipped
 * because it was dormant, empty and unwanted. IDENTITY ONLY - it carries no
 * `result`, because it was not ticked, and nothing in a pass may treat it as
 * though it were.
 */
export interface ClusterTickAllRestedEntry {
  game_id: string;
  main1_table_id: string | null;
  enabled: boolean;
  state?: string;
}

export interface ClusterTickAllResult {
  ok: boolean;
  skipped?: string;
  games: number;
  ticked: number;
  errors: number;
  rested: number;
  /** Games that were due and NOT started because the pass reached its budget
   *  (20260906150956). They ride in `rested_games` as identity rows and are
   *  first in line next pass. Absent on the older function. */
  deferred?: number;
  /** The SQL's own wall clock for the pass, ms. Absent on the older function. */
  elapsed_ms?: number;
  results: ClusterTickAllEntry[];
  /** The games this pass let rest (and, since 20260906150956, deferred), so a
   *  wake on one can still find Main 1. */
  rested_games: ClusterTickAllRestedEntry[];
}

/** What the controller needs from the outside; injected so it can be tested. */
export interface ClusterControllerDeps {
  /** How many horses could sit at this table this cycle (fleet's last census). */
  eligibleHorseCount(tableId: string): number;
  /** The whole census, table id -> eligible horses. Sent with every pass. */
  eligibleCounts(): ReadonlyMap<string, number>;
  /** Give a table a dealer if it has none. Returns true when an engine exists. */
  ensureEngine(tableId: string): Promise<boolean>;
  /** Which tables already have an engine in this process. */
  hasEngine(tableId: string): boolean;
  /** Seated count at a table, from rows; the wake decision needs it. */
  seatedCount(tableId: string): Promise<number>;
  /** Optional: known destination (Main) table IDs for a game in multi-main clusters. */
  destinationTableIds?(gameId: string): ReadonlyArray<string>;
  /** Injected for tests. */
  frozen?: () => boolean;
  rpc?: typeof supabase.rpc;
}

export interface ClusterTickSummary {
  games: number;
  ticked: number;
  /** Games the worklist let rest this pass (dormant, empty, no horse wanted). */
  rested: number;
  /** Games due this pass that the SQL did not start, because the pass reached
   *  its 5.5 s budget under the role's 8 s statement_timeout. A pass commits
   *  what it did; these are first next pass. */
  deferred: number;
  woken: number;
  errors: number;
  skippedFrozen: boolean;
  /** PostgREST round trips this pass made. The law says one. */
  rpcs: number;
  /** Wall time of the pass, ms. Logged when it exceeds the cadence. */
  elapsedMs: number;
  actions: Array<{ game_id: string; actions: unknown[] }>;
}

/** Signal each game the pass reported `moves_planned` for. Never throws. */
function noteCommittedPlans(
  data: unknown,
  destinationTableIdsForGame?: (gameId: string) => ReadonlyArray<string> | undefined
): void {
  const results = (data as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return;
  for (const entry of results) {
    const game = (entry as { game_id?: unknown } | null)?.game_id;
    if (typeof game !== 'string') continue;
    const main1 = (entry as { main1_table_id?: unknown } | null)?.main1_table_id;
    const result = (entry as { result?: unknown }).result;
    const rawTables = (result as { tables?: unknown } | null | undefined)?.tables;
    const tableCount =
      typeof rawTables === 'number' && Number.isFinite(rawTables) ? rawTables : null;
    if (
      isClusterGameDestinationRefused(game, typeof main1 === 'string' ? main1 : null, {
        tableCount,
        destinationTableIds: destinationTableIdsForGame?.(game),
      })
    ) {
      continue;
    }
    if (tickReportsMovesPlanned(result)) {
      noteMovesPlanned(game, tickPlannedSourceTableIds(result));
    }
  }
}

/**
 * A VACANCY DOES NOT WAIT FOR THE DEBOUNCE (2026-10-24). The 500 ms hold
 * exists to coalesce bursts - a feeder filling from the lobby, a break moving
 * four players, every table's hand completing. A seat opening is the one wake
 * Dan's rule is about ("MAIN GAME MUST BE FED RIGHT AWAY WHEN A SEAT OPENS
 * UP ... NEXT HAND"): the plan it produces must reach a feeder before that
 * feeder deals, and the hold plus the planner call was the whole ~0.8 s window
 * in which a feeder could still deal the player one more hand (#7900). `now`
 * skips the hold and replaces a pending one; it still never overlaps an
 * in-flight tick for the same game, and a vacancy arriving during one keeps
 * its urgency for the tick that follows.
 */
export interface ClusterWakeOptions {
  now?: boolean;
  /**
   * Optional specific destination table targeted by this wake (e.g. a Main 2
   * vacancy or parked Main 2) so multi-main refusal gating evaluates the exact
   * destination instead of assuming Main 1.
   */
  targetTableId?: string;
}

/**
 * The controller this process is running, if it is the leader. `wakeCluster`
 * reaches it from the engine without the engine holding a reference.
 */
let activeController: ClusterController | null = null;

/**
 * Tell the running controller a game's seats changed (or a hand ended) so it
 * ticks that game now instead of at the next pass. A no-op when no controller
 * is running in this process (non-leader). NEVER throws: this is called from
 * inside the dealing loop and a controller fault must not become a table fault.
 */
export function wakeCluster(gameId: string, opts: ClusterWakeOptions = {}): void {
  try {
    activeController?.wake(gameId, opts);
  } catch (err) {
    reportError(err, 'ClusterController.wake_threw', { game_id: gameId });
  }
}

export class ClusterController {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  /**
   * A cleared interval does not join a pass already inside its RPC, and a
   * cleared debounce does not join a wake already moving seats. Keep every
   * admitted continuation here so stop can prove the old leader owns no
   * cluster mutation before its lease is released.
   */
  private readonly lifecycleJobs = new Set<Promise<unknown>>();
  private lifecycleGeneration = 0;
  private stopOperation: Promise<void> | null = null;
  private inTick = false;
  private tickStartedAt = 0;
  /**
   * WHICH PASS OWNS THE LATCH (2026-09-09, must-move audit). When a stalled
   * pass is released past CLUSTER_TICK_STALL_MS a fresh pass takes the latch;
   * the stalled one, if it ever returns, used to clear it in its `finally` -
   * the latch the FRESH pass was holding - so the pass after that overlapped a
   * live one with no report and no count. Each pass takes a serial and only
   * the holder releases.
   */
  private tickSerial = 0;
  private lastSummary: ClusterTickSummary | null = null;
  /** Debounce handles, one per game with a wake pending. */
  private wakeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** A debounce ending does not end the RPC it admitted. */
  private readonly wakeInFlight = new Set<string>();
  /** Changes arriving during that RPC need one later pass, not overlapping RPCs. */
  private readonly wakeAgain = new Set<string>();
  /** ...and a vacancy among them keeps its urgency for that later pass. */
  private readonly wakeAgainNow = new Set<string>();
  /** Optional targeted destination table associated with a queued wake. */
  private readonly wakeTargetTable = new Map<string, string | null>();
  /** Optional targeted destination table retained for a wakeAgain follow-up. */
  private readonly wakeAgainTargetTable = new Map<string, string | null>();
  /** Wakes that reached the RPC (for the summary line and tests). */
  private wakesFiredCount = 0;
  private wakesCoalescedCount = 0;
  /**
   * The Main 1 and enabled flag of each game as the LAST PASS reported them.
   * A hint, not a decision: the wake needs the game's Main 1 to look up its
   * horse demand and to wake its dealer, and the per-game RPC is keyed by
   * game. Missing (a game the controller has not seen yet) means the wake
   * ticks with zero horses and leaves the dealer to the next pass.
   *
   * BUILT FROM BOTH ROSTERS (2026-09-05): the games the pass ticked AND the
   * games it let rest. A rested game is the dormant one a wake is FOR, so
   * leaving it out of this map is what made the wake skip its dealer.
   */
  private rowByGame = new Map<
    string,
    { main1_table_id: string | null; enabled: boolean; tables: number | null; seenAtPass: number }
  >();
  /**
   * Passes completed, so a row can say how long it has been since the worklist
   * last vouched for it.
   *
   * THE MAP NEVER FORGOT (2026-09-06). Every pass wrote into `rowByGame` and
   * nothing ever removed from it, so a game that leaves the worklist - deleted,
   * or every table closed - kept its `main1_table_id` for the life of the
   * process. `tickGame` (the wake path) reads that id and asks the fleet how
   * many horses could sit at a table that may no longer exist. A stale answer
   * is worse than none: it is an answer nobody can tell is stale.
   *
   * Pruned by AGE rather than by absence from one pass, deliberately. A game
   * missing from a single worklist read is the transient that
   * `rested_games` was added to survive (2026-09-05); a game missing from
   * twenty consecutive passes - about a hundred seconds - is gone.
   */
  private passCount = 0;
  private static readonly ROW_STALE_PASSES = 20;

  constructor(private readonly deps: ClusterControllerDeps) {}

  private lifecycleIsCurrent(generation: number): boolean {
    return this.running && this.lifecycleGeneration === generation;
  }

  private trackLifecycleJob<T>(job: Promise<T>): Promise<T> {
    const tracked = job.finally(() => this.lifecycleJobs.delete(tracked));
    this.lifecycleJobs.add(tracked);
    return tracked;
  }

  private openLifecycleScope(): () => void {
    let release!: () => void;
    const completion = new Promise<void>((resolve) => {
      release = resolve;
    });
    void this.trackLifecycleJob(completion);
    return release;
  }

  private launchLifecycleJob<T>(
    generation: number | null,
    work: () => Promise<T>,
    context: string,
    detail?: Record<string, unknown>
  ): void {
    if (generation !== null && !this.lifecycleIsCurrent(generation)) return;
    void this.trackLifecycleJob(work()).catch((error) => reportError(error, context, detail));
  }

  private async drainLifecycleJobs(): Promise<void> {
    while (this.lifecycleJobs.size > 0) {
      await Promise.allSettled([...this.lifecycleJobs]);
    }
  }

  start(): void {
    if (this.stopOperation) {
      console.warn('[ClusterController] Start refused while the prior generation is stopping');
      return;
    }
    if (this.timer) return;
    this.running = true;
    const generation = ++this.lifecycleGeneration;
    activeController = this; // eslint-disable-line @typescript-eslint/no-this-alias -- module wake door
    this.timer = setInterval(() => {
      this.launchLifecycleJob(generation, () => this.tick(), 'ClusterController.tick_error');
    }, CLUSTER_TICK_MS);
    console.log(`[ClusterController] Running - every ${CLUSTER_TICK_MS / 1000}s on the leader`);
  }

  stop(): Promise<void> {
    if (this.stopOperation) return this.stopOperation;

    // Synchronous generation fence first; no old callback is admitted after it.
    this.running = false;
    this.lifecycleGeneration++;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const t of this.wakeTimers.values()) clearTimeout(t);
    this.wakeTimers.clear();
    this.wakeAgain.clear();
    this.wakeAgainNow.clear();
    this.wakeTargetTable.clear();
    this.wakeAgainTargetTable.clear();
    if (activeController === this) activeController = null;

    const drain = this.drainLifecycleJobs();
    const trackedStop = drain.finally(() => {
      if (this.stopOperation === trackedStop) this.stopOperation = null;
    });
    this.stopOperation = trackedStop;
    return trackedStop;
  }

  get summary(): ClusterTickSummary | null {
    return this.lastSummary;
  }

  get wakeStats(): { fired: number; coalesced: number; pending: number } {
    return {
      fired: this.wakesFiredCount,
      coalesced: this.wakesCoalescedCount,
      pending: this.wakeTimers.size + this.wakeAgain.size,
    };
  }

  private mergeWakeTarget(gameId: string, targetTableId: string | null): void {
    const existingTarget = this.wakeTargetTable.get(gameId) ?? null;
    this.wakeTargetTable.set(gameId, existingTarget === targetTableId ? targetTableId : null);
  }

  /**
   * A seat changed or a hand ended on one of this game's tables. Tick it
   * soon - once, however many times this is called inside the debounce
   * window. No-op unless the controller is running (leader only).
   */
  wake(gameId: string, opts: ClusterWakeOptions = {}): void {
    if (!this.running || !gameId) return;
    // A wake explicitly targeting a refused/parked destination (e.g. parked Main 2)
    // is skipped immediately without disturbing healthy sibling wakes.
    if (opts.targetTableId && isSeatMoveDestinationRefused(opts.targetTableId)) return;
    const targetTableId = opts.targetTableId ?? null;
    if (this.wakeInFlight.has(gameId)) {
      this.wakeAgain.add(gameId);
      if (opts.now) this.wakeAgainNow.add(gameId);
      if (!this.wakeAgainTargetTable.has(gameId) || targetTableId === null) {
        this.wakeAgainTargetTable.set(gameId, targetTableId);
      } else if (this.wakeAgainTargetTable.get(gameId) !== targetTableId) {
        this.wakeAgainTargetTable.set(gameId, null);
      }
      this.wakesCoalescedCount++;
      return;
    }
    if (this.wakeTimers.has(gameId)) {
      this.mergeWakeTarget(gameId, targetTableId);
    } else {
      this.wakeTargetTable.set(gameId, targetTableId);
    }
    const pending = this.wakeTimers.get(gameId);
    if (pending) {
      this.wakesCoalescedCount++;
      if (!opts.now) return;
      // A vacancy replaces the held wake rather than waiting it out.
      clearTimeout(pending);
      this.wakeTimers.delete(gameId);
    }
    const generation = this.lifecycleGeneration;
    const handle = setTimeout(
      () => {
        if (!this.lifecycleIsCurrent(generation)) return;
        this.wakeTimers.delete(gameId);
        this.wakeInFlight.add(gameId);
        this.launchLifecycleJob(
          generation,
          async () => {
            try {
              await this.tickGame(gameId);
            } finally {
              this.wakeInFlight.delete(gameId);
              const again = this.wakeAgain.delete(gameId);
              const now = this.wakeAgainNow.delete(gameId);
              const againTarget = this.wakeAgainTargetTable.get(gameId) ?? undefined;
              this.wakeAgainTargetTable.delete(gameId);
              if (again && this.lifecycleIsCurrent(generation)) {
                this.wake(gameId, {
                  now,
                  ...(againTarget ? { targetTableId: againTarget } : {}),
                });
              }
            }
          },
          'ClusterController.wake_tick_error',
          { game_id: gameId }
        );
      },
      opts.now ? 0 : CLUSTER_WAKE_DEBOUNCE_MS
    );
    this.wakeTimers.set(gameId, handle);
  }

  /**
   * One game, now, through the per-game RPC. The frozen check is the same as
   * the pass's; the SQL repeats it. Never overlaps itself for the same game
   * because wakeInFlight retains the game until its actual request settles.
   * Any changes received meanwhile become one new debounced wake afterwards.
   */
  private async tickGame(gameId: string): Promise<void> {
    const targetTableId = this.wakeTargetTable.get(gameId) ?? null;
    this.wakeTargetTable.delete(gameId);
    const generation = this.lifecycleGeneration;
    const frozen = this.deps.frozen ?? isMaintenanceFrozen;
    if (frozen() || !this.running) return;
    const rpc = this.deps.rpc ?? supabase.rpc.bind(supabase);
    const row = this.rowByGame.get(gameId);
    const refusalOpts = {
      targetTableId,
      tableCount: row?.tables ?? null,
      destinationTableIds: this.deps.destinationTableIds?.(gameId),
    };
    // Do not thrash doomed must-move plans every 2.5 s while the targeted
    // destination (or every destination in the game) is operator-floor parked
    // or inside a destination_refused cooldown.
    if (isClusterGameDestinationRefused(gameId, row?.main1_table_id, refusalOpts)) return;
    // A full pass may replace or retire this hint while the wake is waiting.
    // Its old Main 1 must not be started after the newer roster wins.
    const wakeIsCurrent = () =>
      this.lifecycleIsCurrent(generation) && this.rowByGame.get(gameId) === row;
    // A horse is a buyer. The fleet counted, this cycle, how many could sit
    // at the target destination (or Main 1 when healthy); that is the game's
    // horse demand. When Main 1 is refused and a healthy sibling target (e.g.
    // Main 2) woke the game, read demand for that healthy destination instead.
    const demandTableId =
      targetTableId && !isSeatMoveDestinationRefused(targetTableId)
        ? targetTableId
        : row?.main1_table_id && !isSeatMoveDestinationRefused(row.main1_table_id)
          ? row.main1_table_id
          : null;
    const eligible = demandTableId ? this.deps.eligibleHorseCount(demandTableId) : 0;
    this.wakesFiredCount++;
    const { data, error } = await rpc(uncappedTickRpcName, {
      p_game_id: gameId,
      p_eligible_horses: eligible,
    });
    if (!this.lifecycleIsCurrent(generation)) return;
    const postResultTables =
      typeof (data as { tables?: unknown } | null | undefined)?.tables === 'number' &&
      Number.isFinite((data as { tables: number }).tables)
        ? (data as { tables: number }).tables
        : (row?.tables ?? null);
    if (row && postResultTables !== null) {
      row.tables = postResultTables;
    }
    // Tell the game's feeders now, before anything below awaits
    // (seatBoundarySignals). Even if a periodic 5 s pass refreshed `rowByGame`
    // while this wake RPC was in flight, this controller generation still owns
    // leadership and the SQL already committed those planned moves. Only a
    // stopped/superseded controller generation signals nothing.
    if (
      !error &&
      !isClusterGameDestinationRefused(gameId, row?.main1_table_id, {
        ...refusalOpts,
        tableCount: postResultTables,
      }) &&
      tickReportsMovesPlanned(data)
    ) {
      noteMovesPlanned(gameId, tickPlannedSourceTableIds(data));
    }
    if (!wakeIsCurrent()) return;
    if (error) {
      reportError(error, 'ClusterController.wake_rpc_failed', { game_id: gameId });
      return;
    }
    const result = (data ?? {}) as ClusterTickResult;
    const summary = this.emptySummary();
    await this.afterGameTick(
      {
        game_id: gameId,
        main1_table_id: row?.main1_table_id ?? null,
        enabled: row?.enabled ?? false,
      },
      result,
      summary,
      'wake',
      generation,
      wakeIsCurrent
    );
  }

  private emptySummary(): ClusterTickSummary {
    return {
      games: 0,
      ticked: 0,
      rested: 0,
      deferred: 0,
      woken: 0,
      errors: 0,
      skippedFrozen: false,
      rpcs: 0,
      elapsedMs: 0,
      actions: [],
    };
  }

  /**
   * BOTH FREEZE EXITS, THROUGH ONE DOOR (2026-09-05). A pass can learn about
   * the break twice: here, before any I/O (CLAUDE.md 13), and from the SQL,
   * which checks again inside fn_cash_clusters_tick_all. They are the same
   * event and must be counted the same way - and keeping them on one call
   * site is also what lets theClusterPages.law.test.ts keep counting exactly
   * one `recordSkippedFrozen` in this file.
   *
   * A skip is NOT a pass: recordPass is deliberately not called, so
   * poker_cluster_last_pass_timestamp_seconds keeps ageing and the stall rule
   * would fire - which is exactly why that rule carries the
   * poker_maintenance_break_active guard.
   */
  private frozenSkip(summary: ClusterTickSummary, startedAt: number): ClusterTickSummary {
    summary.skippedFrozen = true;
    summary.elapsedMs = Date.now() - startedAt;
    clusterMetrics.recordSkippedFrozen();
    this.lastSummary = summary;
    return summary;
  }

  /**
   * One pass over every must-move game: ONE RPC. Public so a test (and the
   * acceptance probe) can drive it without the clock.
   */
  async tick(): Promise<ClusterTickSummary> {
    // Direct acceptance probes intentionally work while the controller is not
    // started. A leader-owned pass captures a generation and must not continue
    // after stop fences it; both shapes are still joined by the lifecycle set.
    const generation = this.running ? this.lifecycleGeneration : null;
    const releaseLifecycleScope = this.openLifecycleScope();
    try {
      const frozen = this.deps.frozen ?? isMaintenanceFrozen;
      const summary = this.emptySummary();
      const startedAt = Date.now();
      // THE FREEZE (CLAUDE.md 13): a tick moves seats and opens tables; not
      // during the break. Emitted as a summary so the log says it was skipped
      // rather than merely silent.
      if (frozen()) return this.frozenSkip(summary, startedAt);
      // A slow tick never overlaps the next one (the same guard the fleet uses)
      // - but a STUCK one is released, loudly. Every await inside a pass is
      // bounded (the Supabase client times out at 15 s and the wake is not
      // awaited), so a pass that is still open past the stall ceiling is a
      // defect, and the right response to a defect is to keep ticking and say
      // so, not to go silent forever. Each game's tick locks its own row, so an
      // overlapping pass is safe.
      if (this.inTick) {
        const heldMs = Date.now() - this.tickStartedAt;
        if (heldMs < CLUSTER_TICK_STALL_MS) return this.lastSummary ?? summary;
        reportError(
          new Error(`ClusterController pass still open after ${heldMs}ms; releasing the latch`),
          'ClusterController.tick_stalled'
        );
        clusterMetrics.recordStalled();
      }
      this.inTick = true;
      this.tickStartedAt = startedAt;
      const mySerial = ++this.tickSerial;
      // Releasing a stalled pass's latch does not cancel its asynchronous
      // work. Only the replacement pass may update hints or wake a dealer.
      const passIsCurrent = () =>
        this.tickSerial === mySerial &&
        (generation === null || this.lifecycleIsCurrent(generation));
      this.passCount++;
      try {
        const rpc = this.deps.rpc ?? supabase.rpc.bind(supabase);

        // The fleet's whole census, keyed by table id. Only the tables a horse
        // could actually sit at are sent; the SQL reads a missing key as 0.
        const eligible: Record<string, number> = {};
        for (const [tableId, n] of this.deps.eligibleCounts()) {
          if (n > 0 && !isSeatMoveDestinationRefused(tableId)) eligible[tableId] = n;
        }

        summary.rpcs++;
        const { data, error } = await rpc(uncappedTickAllRpcName, {
          p_eligible: eligible,
        });
        if (!passIsCurrent()) return summary;
        // Every plan this current pass committed reaches its game's feeders
        // now, before the per-game follow-up below awaits anything
        // (seatBoundarySignals). A fenced pass signals nothing; its committed
        // plans are still found by each feeder's next pending-move read.
        if (!error) noteCommittedPlans(data, this.deps.destinationTableIds);
        if (error) {
          reportError(error, 'ClusterController.pass_failed');
          summary.errors++;
          summary.elapsedMs = Date.now() - startedAt;
          clusterMetrics.recordPass(summary);
          this.lastSummary = summary;
          return summary;
        }
        const pass = (data ?? {}) as Partial<ClusterTickAllResult>;
        // The SQL saw the break start between our check and its own. Until
        // 2026-09-05 this path recorded NOTHING - same event, same summary
        // flag, no counter - so poker_cluster_pass_skipped_frozen_total
        // undercounted every break by however many passes began just before
        // :53. It goes through the same one door now.
        if (pass.skipped === 'frozen') return this.frozenSkip(summary, startedAt);
        summary.games = Number(pass.games ?? 0);
        summary.rested = Number(pass.rested ?? 0);
        summary.deferred = Number(pass.deferred ?? 0);
        if (summary.deferred > 0) {
          /* Not an error: the pass committed everything it started. But a
           pass that defers is a pass that is slow, and a pass that defers
           EVERY time is a controller running behind its cadence. The gauge
           below carries it; this line names the number. */
          console.warn(
            `[ClusterController] pass reached its budget after ${Number(pass.elapsed_ms ?? 0)}ms: ` +
              `${summary.deferred} due game(s) deferred to the next pass`
          );
        }
        const results = Array.isArray(pass.results) ? pass.results : [];
        /* THE STATE GAUGE IS FED BY THE PASS ITSELF (2026-09-05). Every game
         this pass SAW - ticked or rested - with the state the worklist read,
         handed to recordPass so poker_cluster_games{state} is set from the
         pass rather than left as a series nothing writes. */
        const seen: ClusterRow[] = [];

        for (const entry of results) {
          if (!passIsCurrent()) return summary;
          if (!entry || typeof entry.game_id !== 'string') continue;
          const row: ClusterRow = {
            game_id: entry.game_id,
            main1_table_id: entry.main1_table_id ?? null,
            state: typeof entry.state === 'string' ? entry.state : undefined,
            enabled: entry.enabled === true,
          };
          const entryTables =
            typeof entry.result?.tables === 'number' && Number.isFinite(entry.result.tables)
              ? entry.result.tables
              : null;
          this.rowByGame.set(row.game_id, {
            main1_table_id: row.main1_table_id,
            enabled: row.enabled,
            tables: entryTables,
            seenAtPass: this.passCount,
          });
          seen.push(row);
          if (entry.error) {
            // The SQL caught it, rolled that game back, wrote the
            // controller_tick_error row and carried on. Reported here too so
            // error reporting sees the same thing the table does.
            reportError(
              new Error(
                `fn_cash_cluster_tick failed for ${row.game_id.slice(0, 8)}: ${entry.error.sqlstate ?? '?'} ${entry.error.message ?? ''}`
              ),
              'ClusterController.tick_rpc_failed',
              { game_id: row.game_id, sqlstate: entry.error.sqlstate }
            );
            summary.errors++;
            continue;
          }
          summary.ticked++;
          await this.afterGameTick(
            row,
            (entry.result ?? {}) as ClusterTickResult,
            summary,
            'pass',
            generation,
            passIsCurrent
          );
          if (!passIsCurrent()) return summary;
        }

        /* A RESTED GAME ANSWERS THE WAKE (2026-09-05, 20260906011113). A game
         the SQL let rest appears in no `results` entry, so until this map was
         also built from `rested_games` a wake on one found no row, read
         `enabled` as false and skipped the 18.4 dealer wake - for exactly the
         dormant game a wake exists to serve.
         IDENTITY ONLY: no `afterGameTick`, no `summary.ticked`, and NOT added
         to `summary.rested` either, which the SQL has already counted once. */
        const restedRows = Array.isArray(pass.rested_games) ? pass.rested_games : [];
        for (const entry of restedRows) {
          if (!passIsCurrent()) return summary;
          if (!entry || typeof entry.game_id !== 'string') continue;
          const row: ClusterRow = {
            game_id: entry.game_id,
            main1_table_id: entry.main1_table_id ?? null,
            state: typeof entry.state === 'string' ? entry.state : undefined,
            enabled: entry.enabled === true,
          };
          const previousTables = this.rowByGame.get(row.game_id)?.tables ?? null;
          this.rowByGame.set(row.game_id, {
            main1_table_id: row.main1_table_id,
            enabled: row.enabled,
            tables: previousTables,
            seenAtPass: this.passCount,
          });
          seen.push(row);
        }

        /* A row the worklist has not vouched for in ROW_STALE_PASSES passes is
         dropped - see the note on rowByGame. `tickGame` then answers "I have
         no row for this game" instead of pointing the fleet at a table id that
         may have been closed an hour ago. */
        for (const [gameId, held] of this.rowByGame) {
          if (this.passCount - held.seenAtPass > ClusterController.ROW_STALE_PASSES) {
            this.rowByGame.delete(gameId);
          }
        }

        summary.elapsedMs = Date.now() - startedAt;
        if (summary.elapsedMs > CLUSTER_TICK_MS) {
          console.warn(
            `[ClusterController] pass over ${summary.games} games took ${summary.elapsedMs}ms (cadence ${CLUSTER_TICK_MS}ms)`
          );
        }
        clusterMetrics.recordPass(summary, seen);
        this.lastSummary = summary;
        return summary;
      } finally {
        // Only the pass that holds the latch releases it; a released stalled
        // pass returning late must not unlatch the one that replaced it.
        if (this.tickSerial === mySerial) this.inTick = false;
      }
    } finally {
      releaseLifecycleScope();
    }
  }

  /**
   * What happens after one game's tick has returned, whether it came back in
   * the pass or from a wake: log the actions, and 18.4 WAKE the dealer.
   */
  private async afterGameTick(
    g: ClusterRow,
    result: ClusterTickResult,
    summary: ClusterTickSummary,
    via: 'pass' | 'wake',
    generation: number | null = null,
    stillCurrent: () => boolean = () => generation === null || this.lifecycleIsCurrent(generation)
  ): Promise<void> {
    if (!stillCurrent()) return;
    try {
      if (Array.isArray(result.actions) && result.actions.length > 0) {
        summary.actions.push({ game_id: g.game_id, actions: result.actions });
        console.log(
          `[ClusterController] ${g.game_id.slice(0, 8)} ${via === 'wake' ? '(wake) ' : ''}${JSON.stringify(result.actions)}`
        );
      }

      // 18.4 WAKE: a Main 1 with anyone seated needs a dealer. The
      // discovery loop only adopts a table with a seat row, and only every
      // 5 s; the Start button wakes it from the browser. The controller
      // wakes it from here so a game that filled from the lobby never
      // sits engine-less. The tick already said whether anyone is seated
      // in the game at all, so an empty game costs no second query.
      if (
        g.enabled &&
        g.main1_table_id &&
        Number(result.seated_total ?? 0) > 0 &&
        !this.deps.hasEngine(g.main1_table_id)
      ) {
        const seated = await this.deps.seatedCount(g.main1_table_id);
        if (!stillCurrent()) return;
        if (seated > 0) {
          // NEVER AWAITED. ensureEngine resolves when engine.start()
          // resolves, and start() returns only once the table has enough
          // players to deal - a Main 1 with one player seated keeps that
          // promise open until a second one sits. Live 2026-09-04 22:10
          // UTC: one such wake parked a worker, the pass never ended, and
          // the inTick latch silenced every tick after it for 11 minutes
          // with no error and no log line. The engine is in the map from
          // the moment it is constructed, so hasEngine() is true on the
          // next pass and nothing is started twice.
          const tableId = g.main1_table_id;
          summary.woken++;
          this.launchLifecycleJob(
            generation,
            () =>
              this.deps.ensureEngine(tableId).then((ok) => {
                if (!ok)
                  console.warn(
                    `[ClusterController] ${g.game_id.slice(0, 8)} wake refused for ${tableId.slice(0, 8)}`
                  );
              }),
            'ClusterController.wake_failed',
            { game_id: g.game_id, table_id: tableId }
          );
        }
      }
    } catch (err) {
      reportError(err, 'ClusterController.game_tick_error', { game_id: g.game_id });
      summary.errors++;
    }
  }

  get isRunning(): boolean {
    return this.running;
  }
}

/**
 * ZERO RESTRICTIONS ON THE GAMES THAT CAN BE OPEN (Dan 2026-11-11).
 *
 * This engine seats horses at every secondary table of an allowed game
 * (HorseUnionCashPlan.horseCashPlanSecondTables), so it calls the uncapped
 * tick (migration 20261112154904: `<name>_uncapped`, no table count, the OPEN
 * rule alone decides). The capped originals were retired on 2026-11-23 so
 * every tick fix lands on the single live copy the engine calls; there is no
 * fallback to the retired originals.
 */
/** The two doors ClusterController opens, one per line so the release gate's
 *  door check (scripts/ci/check-engine-doors-exist.mjs, `...RpcName = '<name>'`)
 *  requires both before this engine can ship. */
export const uncappedTickRpcName = 'fn_cash_cluster_tick_uncapped';
export const uncappedTickAllRpcName = 'fn_cash_clusters_tick_all_uncapped';
