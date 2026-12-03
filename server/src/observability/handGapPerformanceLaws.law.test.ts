/**
 * PERMANENT ANTI-REGRESSION & CI-PARITY LAWS FOR HAND-GAP PERFORMANCE
 * (incident 1e532243, Phases 1–3).
 *
 * Pins every structural invariant that eliminated between-hands delay,
 * bulkhead queue starvation, sticky throttling, redundant brain-context /
 * pending-addon RTTs, lock-retry stampedes, and prequalification RNG flakes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EVENT_DB_HEALTHY_RECOVERY_MS,
  EVENT_DB_HIGH_PRIORITY_RPCS,
  EVENT_DB_IDLE_RESET_MS,
  EVENT_DB_MIDHAND_PRIORITY_RPCS,
  classifyEventDbPriority,
} from '../services/supabase/eventDatabaseBulkhead.js';
import {
  LIVE_COMMITTED_DECISION_MAX_ENTRIES,
  LIVE_COMMITTED_DECISION_TTL_MS,
} from '../engine/horseDecision/client.js';
import { sliceMethod } from '../testHelpers/sourceWindow.js';

const SERVER_ROOT = process.cwd();
const REPO_ROOT = join(SERVER_ROOT, '..');
const readServer = (rel: string): string => readFileSync(join(SERVER_ROOT, rel), 'utf8');
const readRepo = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8');

describe('hand-gap performance & anti-regression laws (1e532243)', () => {
  it('keeps EventDatabaseBulkhead recovery bounded, critical boundary RPCs high-priority, and client.ts wired to priority overrides', () => {
    expect(EVENT_DB_HEALTHY_RECOVERY_MS).toBeGreaterThan(0);
    expect(EVENT_DB_HEALTHY_RECOVERY_MS).toBeLessThanOrEqual(60_000);
    expect(EVENT_DB_IDLE_RESET_MS).toBeGreaterThanOrEqual(EVENT_DB_HEALTHY_RECOVERY_MS);
    expect(EVENT_DB_IDLE_RESET_MS).toBeLessThanOrEqual(180_000);

    for (const rpc of [
      'fn_f06_allocate_hand_number',
      'fn_f06_begin_hand',
      'fn_f06_retain_hand_continuation',
      'fn_f06_claim_hand_continuation',
      'fn_f06_finish_hand',
      'fn_next_hand_number',
      'fn_time_bank_allowance_v2',
      'fn_time_bank_allowance',
      'fn_consume_time_bank',
      'fn_ca_operator_floor_state',
      'fn_ca_resolve_unbound_pending_addons',
      'fn_ca_process_hand_post_commit_obligations',
      'fn_move_tournament_player',
    ]) {
      expect(EVENT_DB_HIGH_PRIORITY_RPCS.has(rpc), `${rpc} must stay high priority`).toBe(true);
    }

    const clientSrc = readServer('src/services/supabase/client.ts');
    expect(clientSrc).toContain(
      'getEventDbPriorityOverride() ?? classifyEventDbPriority(attemptInput)'
    );
  });

  it('keeps TournamentManager boundary plan recovery, high-priority parked door reads, and batched multi-destination door prefetch wired', () => {
    const tmSrc = readServer('src/tournament/TournamentManager.ts');
    const drain = sliceMethod(tmSrc, 'private drainBoundaryBalance(');
    const sweepSettled = sliceMethod(tmSrc, 'protected override onEliminationSweepSettled(');
    const parkedBalance = sliceMethod(tmSrc, 'private async balanceParkedGapSources(');
    const doorChair = sliceMethod(tmSrc, 'private async chairFreeAtTheDoor(');
    const execMoves = sliceMethod(tmSrc, 'private async executePlayerMovesOwned(');

    expect(drain).toContain('this.boundaryPlanAwaitingPark.size > 0');
    expect(drain).toContain('this.prepareBoundaryBalancePlan()');
    expect(sweepSettled).toContain('this.prepareBoundaryBalancePlan()');
    expect(parkedBalance).toContain("runWithEventDbPriority('high'");
    expect(doorChair).toContain("runWithEventDbPriority('high'");
    expect(execMoves).toContain("loadBalancerTables(uniqueDestIds, 'moveChairAtTheDoor')");
    expect(execMoves).toContain(
      "this.finishGapBalancePark(sourceTableId, sourceMoved ? 'moved' : 'released')"
    );
  });

  it('keeps TournamentBrainContext root-bound, format-cached for repeat refreshes, and fail-closed on count-drift retry', () => {
    const tbcSrc = readServer('src/services/TournamentBrainContext.ts');
    const readRows = sliceMethod(tbcSrc, 'async function readTournamentContextRows<T>(');
    const refreshFn = sliceMethod(tbcSrc, 'async function refresh(');

    expect(tbcSrc).toContain('const refreshAtRoot = bindToProcessRoot(refresh);');
    expect(readRows).toContain('for (let fullAttempt = 1; fullAttempt <= 2; fullAttempt++)');
    expect(readRows).toContain('pageAttempts: 1');
    expect(refreshFn).toContain('e.knownFormat');
    expect(refreshFn).toContain('tournamentNeedsChestInventory');
    expect(refreshFn).toContain('tournamentNeedsSatelliteEntitlements');
  });

  it('keeps empty attempt-1 pending add-on RTT skip and jittered post-commit retry backoff intact', () => {
    const seatingSrc = readServer('src/engine/ServerTableEngineSeating.ts');
    const settlementSrc = readServer('src/engine/ServerTableEngineSettlement.ts');
    const postHand = sliceMethod(settlementSrc, 'protected async postHandTasks(');

    expect(seatingSrc).toContain('if (completedAttempt === 1 && rows.length === 0)');
    expect(postHand).toMatch(/this\.markProgress\(\);\s*const backoffMs = Math\.min\(/);
    expect(postHand).toContain('Math.random()');
    expect(postHand).toContain('5_000');
  });

  it('enforces PR CI <-> prequalification test parity, seeded Lightning fake-timer RNG, and live /health hand-gap/bulkhead SLO checks', () => {
    const prequalYml = readRepo('.github/workflows/engine-release-prequalification.yml');
    const ciYml = readRepo('.github/workflows/ci.yml');
    const lightningTest = readServer('src/lightning/LightningPhase6Remediation.test.ts');
    const postCutoverLib = readRepo('scripts/ops/post-cutover-audit-lib.mjs');

    // Every server test command executed in engine-release-prequalification must
    // also execute in PR CI's server engine shards (no post-merge-only server gate).
    expect(prequalYml).toContain('RetainedHistoricalCheckpointQualification.test.ts');
    expect(ciYml).toContain('RetainedHistoricalCheckpointQualification.test.ts');
    expect(prequalYml).toContain('--shard="$RELEASE_TEST_SHARD/8"');
    expect(ciYml).toContain('working-directory: server');

    // Fake-timer Lightning horse-lane tests must seed Math.random deterministically
    // so unseeded tank rolls cannot flake 27-minute engine prequalification shards.
    expect(lightningTest).toContain(
      "vi.spyOn(Math, 'random').mockImplementation(mulberry32(8900))"
    );
    expect(lightningTest).toContain(
      "vi.spyOn(Math, 'random').mockImplementation(mulberry32(9000))"
    );

    // Post-cutover live health audit must evaluate both nextHandGap and eventDbBulkhead SLOs.
    expect(postCutoverLib).toContain('health.nextHandGap');
    expect(postCutoverLib).toContain('health.eventDbBulkhead');
    expect(postCutoverLib).toContain('idleThrottledEvents');
  });

  it('pins main-thread saturation, bulkhead REST priority, F06 clone elimination, lazy hub publish, and hold-fenced plan seeding laws (1e532243 Phase 4)', () => {
    const dealingSrc = readServer('src/engine/ServerTableEngineDealing.ts');
    const settlementSrc = readServer('src/engine/ServerTableEngineSettlement.ts');
    const baseSrc = readServer('src/engine/ServerTableEngineBase.ts');
    const engineSrc = readServer('src/engine/ServerTableEngine.ts');
    const laneContinuationSrc = readServer('src/engine/HandContinuationLane.ts');
    const protocolSrc = readServer('src/engine/horseDecision/protocol.ts');
    const budgetSrc = readServer('src/engine/horseDecision/requestRetentionBudget.ts');
    const hdClientSrc = readServer('src/engine/horseDecision/client.ts');
    const hdLaneSrc = readServer('src/engine/horseDecision/lane.ts');
    const hubSrc = readServer('src/transport/TableStateHub.ts');
    const tmSrc = readServer('src/tournament/TournamentManager.ts');

    // RC #1: Live between-hands REST calls run under high EventDb priority override.
    expect(sliceMethod(dealingSrc, 'protected async readNextHandInputs(')).toContain(
      "runWithEventDbPriority('high'"
    );
    expect(sliceMethod(dealingSrc, 'private async refreshBlindsOwned(')).toContain(
      "runWithEventDbPriority('high'"
    );
    expect(settlementSrc).toContain(
      "runWithEventDbPriority('high', () =>\n              supabase\n                .from('table_seats')"
    );
    expect(settlementSrc).toContain(
      "runWithEventDbPriority('high', () =>\n        reconcileTableSeatCount("
    );

    // RC #2: F06 continuation skips redundant clones and uses getLifecyclePhase() instead of JSON.parse(serializeRecoveryState()).
    expect(baseSrc).toContain('private static cloneContinuationValue(');
    expect(baseSrc).toContain('protected captureContinuationAccounting(');
    expect(laneContinuationSrc).toContain('engineCaptureDetached');
    expect(laneContinuationSrc).toContain('captureAccounting');
    expect(dealingSrc).toContain('engineCaptureDetached: true');
    expect(sliceMethod(dealingSrc, 'override isPreparedOriginalHeldAtPauseGate(')).toContain(
      'controller.getLifecyclePhase().handStarted === false'
    );
    expect(sliceMethod(dealingSrc, 'override isPreparedOriginalParkedForSuccessor(')).toContain(
      'controller.getLifecyclePhase().handStarted === false'
    );

    // RC #3: horseDecision chunked SHA-256, parallel-stack allowance, prevalidated commit & single-clone mirror fan-out.
    expect(protocolSrc).toContain('CANONICAL_HASH_CHUNK_CHARS');
    expect(budgetSrc).toContain('pendingValues');
    expect(budgetSrc).toContain('pendingDepths');
    expect(budgetSrc).toContain('combineHorseRequestAllowanceMetrics');
    expect(hdClientSrc).toContain('mirrorCompletedHandDetached(');
    expect(hdClientSrc).toContain('prevalidatedCommitMetrics');
    expect(hdLaneSrc).toContain('mirrorCompletedHandDetached(');

    // RC #4: Unwatched-table lazy publish defers payload projection until a subscriber attaches.
    expect(hubSrc).toContain('publishLazy(');
    expect(hubSrc).toContain('materializeLazySnapshot(');
    expect(sliceMethod(engineSrc, 'protected broadcastCurrentState(')).toContain('publishLazy(');
    expect(sliceMethod(engineSrc, 'protected publishIdleState(')).toContain('publishLazy(');

    // RC #5: Hold-fenced sources in boundaryPlanAwaitingPark receive seeded balanced boards.
    expect(tmSrc).toContain(
      'this.hasParkedGapBalanceSource() || this.boundaryPlanAwaitingPark.size > 0'
    );
  });

  it('pins Phase 5 seat-move parallelism, proactive miss_epoch re-prepare, F06 zero-JSON.parse retention, off-heap mainHistoryCache, cluster-halt gap isolation, and early event-loop lag alert (1e532243 Phase 5)', () => {
    const tmSrc = readServer('src/tournament/TournamentManager.ts');
    const hcSrc = readServer('src/engine/HandController.ts');
    const laneSrc = readServer('src/engine/HandContinuationLane.ts');
    const baseSrc = readServer('src/engine/ServerTableEngineBase.ts');
    const dealingSrc = readServer('src/engine/ServerTableEngineDealing.ts');
    const historySrc = readServer('src/engine/horseDecision/ownPublicHistory.ts');
    const gapSrc = readServer('src/engine/NextHandGap.ts');
    const alertsSrc = readRepo('infra/monitoring/alert-rules.yml');

    // 1. Distinct-destination seat-move wave parallelism & proactive miss_epoch re-prepare.
    const execMoves = sliceMethod(tmSrc, 'private async executePlayerMovesOwned(');
    expect(execMoves).toContain('distinctDestWaves');
    expect(execMoves).toContain('boundaryGuardEntered: true');
    expect(sliceMethod(tmSrc, 'protected override onManagedHandSettled(')).toContain(
      'this.scheduleBoundaryPlanReprepare()'
    );
    expect(sliceMethod(tmSrc, 'protected executePlayerMoves(')).toContain(
      'this.scheduleBoundaryPlanReprepare()'
    );

    // 2. F06 retainOriginalBatch skips JSON.parse via pre-captured controller metadata.
    expect(hcSrc).toContain('capturePublicContinuationMetadata()');
    expect(laneSrc).toContain('captureControllerMetadata');
    expect(sliceMethod(baseSrc, 'protected async retainOriginalBatch(')).toContain(
      'if (controllerMeta)'
    );
    expect(dealingSrc).toContain('capturePublicContinuationMetadata');

    // 3. Off-heap Buffer storage for mainHistoryCache entries (immediate on load + ACK fallback).
    expect(historySrc).toContain("Buffer.from(JSON.stringify(packet), 'utf8')");
    expect(historySrc).toContain("known.serialized.payload.toString('utf8')");
    expect(historySrc).not.toContain('known.serialized.json');

    // 4. Cluster/Lightning halt dwell excluded from live nextHandGap over/maxMs & early event-loop lag alert.
    expect(gapSrc).toContain('CLUSTER_HALT_GAP_PHASES');
    expect(gapSrc).toContain('withClusterHalt');
    expect(dealingSrc).toContain("'cluster_dealing_halted'");
    expect(dealingSrc).toContain("'recover_busted_horses_halted'");
    expect(alertsSrc).toContain('- alert: EngineCoreOutOfHeadroom');
    expect(alertsSrc).toContain('poker_event_loop_delay_p99_ms > 150');
    expect(alertsSrc).toContain('poker_main_event_loop_governor_scale < 1');
  });

  it('pins Phase 6 bounded /proc/self/maps read, persistent Supabase keep-alive pool, zero-clone per-decision queue check & detached observation enqueue, O(1) streamed ownPublicHistory, 3-tier midhand bulkhead isolation, and 3-way single-wave balancer prefetch (1e532243 Phase 6)', () => {
    const procMemSrc = readServer('src/observability/processMemory.ts');
    const supabaseClientSrc = readServer('src/services/supabase/client.ts');
    const turnsSrc = readServer('src/engine/ServerTableEngineTurns.ts');
    const dealingSrc = readServer('src/engine/ServerTableEngineDealing.ts');
    const baseSrc = readServer('src/engine/ServerTableEngineBase.ts');
    const hdClientSrc = readServer('src/engine/horseDecision/client.ts');
    const hdLaneSrc = readServer('src/engine/horseDecision/lane.ts');
    const historySrc = readServer('src/engine/horseDecision/ownPublicHistory.ts');
    const bulkheadSrc = readServer('src/services/supabase/eventDatabaseBulkhead.ts');
    const tmBaseSrc = readServer('src/tournament/TournamentManagerBase.ts');
    const tmSrc = readServer('src/tournament/TournamentManager.ts');
    const tmElimSrc = readServer('src/tournament/TournamentManagerEliminations.ts');

    // 1. Bounded chunked /proc/self/maps scan stopping at [heap] (never full readFileSync of 1.93 MB).
    expect(procMemSrc).toContain('readMainArenaBytesFromPath');
    expect(procMemSrc).toContain('PROC_MAPS_READ_CHUNK_BYTES');
    expect(procMemSrc).not.toContain("readFileSync('/proc/self/maps'");

    // 2. Persistent undici keep-alive Agent on Supabase fetch (30s/60s, 128 conns) preventing TIME_WAIT TLS churn.
    expect(supabaseClientSrc).toContain('SUPABASE_KEEP_ALIVE_TIMEOUT_MS = 30_000');
    expect(supabaseClientSrc).toContain('SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS = 60_000');
    expect(supabaseClientSrc).toContain('SUPABASE_MAX_CONNECTIONS = 128');
    expect(supabaseClientSrc).toContain('createSupabaseKeepAliveDispatcher');
    expect(supabaseClientSrc).toContain('resolveSupabaseKeepAliveDispatcher');

    // 3. Zero-allocation oldestQueuedAgeMs on per-decision hot path, no double-clone enqueue, no JSON.parse(serializeRecoveryState).
    expect(hdClientSrc).toContain('oldestQueuedAgeMs(now = Date.now()): number | null');
    expect(hdLaneSrc).toContain('export function liveHorseDecisionOldestQueuedAgeMs()');
    expect(turnsSrc).toContain('liveHorseDecisionOldestQueuedAgeMs()');
    expect(turnsSrc).not.toContain('liveHorseDecisionWorkerStatus()');
    expect(dealingSrc).not.toContain(
      'JSON.parse(preparedController.serializeRecoveryState()).handStarted'
    );

    // 4. Streamed chunked canonical SHA-256 and O(1) maintained status() counters in HorseOwnPublicHistoryCache.
    expect(historySrc).toContain('HISTORY_DIGEST_CHUNK_CHARS');
    expect(historySrc).not.toContain('function canonicalHistoryValue(');
    expect(sliceMethod(historySrc, 'status(): HorseOwnPublicHistoryCacheStatus')).not.toContain(
      'for (const entry of this.entries.values())'
    );

    // 5. 3-tier EventDatabaseBulkhead ('high' > 'midhand' > 'normal') isolating mid-hand continuation writes (seq >= 2) from between-hands gap RPCs.
    expect(bulkheadSrc).toContain("export type EventDbPriority = 'high' | 'midhand' | 'normal';");
    expect(bulkheadSrc).toContain('midhandQueue');
    expect(bulkheadSrc).toContain('priority="midhand"');
    expect(sliceMethod(baseSrc, 'protected async retainOriginalBatch(')).toContain(
      "batch.sequence >= 2 ? runWithEventDbPriority('midhand', retainCall) : retainCall()"
    );

    // 6. 3-way single-wave balancer prefetch (tables + table_seats + tournament_players), multi-table final-table count skip, and open-reg satellite count skip.
    expect(tmBaseSrc).toContain('includeRoster = false');
    expect(tmBaseSrc).toContain('prefetchRosterOnNextBoardRead');
    expect(tmSrc).toContain('this.liveTournamentTableIdsWithPlayers(true)');
    expect(tmSrc).toContain('prefetched?.roster');
    const prepFresh = sliceMethod(tmSrc, 'private async prepareFreshTableBalance(');
    expect(prepFresh).toContain('this.prefetchRosterOnNextBoardRead = true;');
    expect(tmBaseSrc).toContain(
      'this.prefetchRosterOnNextBoardRead && this.tableEngines.size >= 2'
    );
    expect(prepFresh.indexOf('this.liveTournamentTableIdsWithPlayers()')).toBeLessThan(
      prepFresh.indexOf("from('tournament_players')")
    );
    const h4h = tmElimSrc.slice(
      tmElimSrc.indexOf('handForHandStage:'),
      tmElimSrc.indexOf('if (completedStage(9))')
    );
    expect(
      h4h.indexOf('if (isSatellite && !this.prizePoolFinalized) break handForHandStage;')
    ).toBeLessThan(h4h.indexOf("from('tournament_players')"));
  });

  it('pins serving V8 heap/semi-space CLI flags on server/Dockerfile CMD and immediate off-heap Buffer serialization on load in HorseOwnPublicHistoryCache (5dce66d5)', () => {
    const dockerfileSrc = readServer('Dockerfile');
    const historySrc = readServer('src/engine/horseDecision/ownPublicHistory.ts');

    // 1. Serving CMD must pass V8 heap + semi-space + ipv4first flags directly on the node
    // command line so Docker --env-file NODE_OPTIONS cannot clobber the 12 GB Old Space ceiling
    // or revert Young Generation to the 16 MB default.
    const cmdLine = dockerfileSrc
      .split('\n')
      .find((line) => line.trimStart().startsWith('CMD ["node"'));
    expect(cmdLine, 'server/Dockerfile must declare serving node CMD').toBeDefined();
    expect(cmdLine).toContain('"--dns-result-order=ipv4first"');
    expect(cmdLine).toContain('"--max-old-space-size=12288"');
    expect(cmdLine).toContain('"--max-semi-space-size=64"');
    expect(cmdLine).toContain('"dist/index.js"');

    // 2. HorseOwnPublicHistoryCache must serialize loaded packets immediately into off-heap
    // Buffers rather than retaining decoded JS object graphs in V8 Old Space until ACK.
    const forSnapshotSrc = sliceMethod(historySrc, 'forSnapshot(');
    expect(forSnapshotSrc).toContain("Buffer.from(JSON.stringify(packet), 'utf8')");
    expect(forSnapshotSrc).not.toContain('entry.packet = packet;');
  });

  it('pins scoped hole-card batching across HandContinuationLane async dispatch, midhand snapshot isolation, zero-JSON.parse prepared original verification, indexed OpponentHudStore ring, bounded live witness retention, and sub-500ms GC observability (5dce66d5)', () => {
    const laneSrc = readServer('src/engine/HandContinuationLane.ts');
    const dealingSrc = readServer('src/engine/ServerTableEngineDealing.ts');
    const baseSrc = readServer('src/engine/ServerTableEngineBase.ts');
    const hudSrc = readServer('src/services/OpponentHudStore.ts');
    const clientSrc = readServer('src/engine/horseDecision/client.ts');
    const gcSrc = readServer('src/observability/gcPauseMonitor.ts');

    // 1. HandContinuationLane wraps batch.events dispatch so async `await this.dispatch(...)`
    // cannot split per-seat CARDS_DEALT writes into N separate insert_hole_cards RPCs.
    expect(laneSrc).toContain('wrapBatchDispatch?: (run: () => Promise<void>) => Promise<void>');
    expect(laneSrc).toContain('await this.options.wrapBatchDispatch(dispatchEvents)');
    expect(dealingSrc).toContain('wrapBatchDispatch: (run) => this.withHoleCardBatchScope(run)');
    expect(dealingSrc).toContain('await this.withHoleCardBatchScope(async () =>');
    expect(dealingSrc).toContain(
      "if (event.type !== 'CARDS_DEALT' && (event.type as string) !== 'HOLE_CARDS_DEALT')"
    );
    expect(dealingSrc).toContain('this.flushScopedHoleCardBatches();');
    expect(sliceMethod(dealingSrc, 'protected async persistHoleCardsWithRetry(')).toContain(
      'this.holeCardBatchScopeDepth'
    );

    // 2. Detached crash-recovery snapshot RPCs route to 'midhand' (never 'high') so they
    // cannot head-of-line block between-hands gap RPCs under EventDatabaseBulkhead pressure.
    for (const rpc of ['save_hand_state_snapshot', 'complete_hand_snapshot']) {
      expect(EVENT_DB_HIGH_PRIORITY_RPCS.has(rpc), `${rpc} must not occupy high priority`).toBe(
        false
      );
      expect(EVENT_DB_MIDHAND_PRIORITY_RPCS.has(rpc), `${rpc} must be midhand priority`).toBe(true);
      expect(classifyEventDbPriority(`https://example.supabase.co/rest/v1/rpc/${rpc}`)).toBe(
        'midhand'
      );
    }

    // 3. markRetainedPreparedOriginal uses O(1) getLifecyclePhase() instead of JSON.parse(batch.controller).
    const markRetained = sliceMethod(baseSrc, 'protected markRetainedPreparedOriginal(');
    expect(markRetained).toContain('controller.getLifecyclePhase().handStarted !== false');
    expect(markRetained).not.toContain('JSON.parse(batch.controller)');

    // 4. OpponentHudStore indexes its recent-hand ring per player and uses O(1) head eviction
    // instead of scanning all 20,000 ring hands per user in load()/reloadMerge() or shifting O(N).
    expect(hudSrc).toContain('private readonly ringByPlayer = new Map<string, HudHandRecord[]>()');
    expect(hudSrc).toContain('private ringHead = 0;');
    expect(sliceMethod(hudSrc, 'private async load(')).toContain('this.ringForPlayer(family, u)');
    expect(sliceMethod(hudSrc, 'private async load(')).not.toContain('for (const h of this.ring)');
    expect(sliceMethod(hudSrc, 'private async reloadMerge(')).toContain(
      'this.ringForPlayer(family, u)'
    );
    expect(sliceMethod(hudSrc, 'private async reloadMerge(')).not.toContain(
      'for (const h of this.ring)'
    );
    expect(hudSrc).not.toContain('this.ring.shift()');

    // 5. LiveHorseDecisionWorkerClient bounds per-shard committedDecisions witness retention so
    // 8 shards do not pin 65,536 deep frozen witness graphs in V8 Old Space.
    expect(LIVE_COMMITTED_DECISION_MAX_ENTRIES).toBeGreaterThan(0);
    expect(LIVE_COMMITTED_DECISION_MAX_ENTRIES).toBeLessThanOrEqual(2048);
    expect(LIVE_COMMITTED_DECISION_TTL_MS).toBeGreaterThan(0);
    expect(LIVE_COMMITTED_DECISION_TTL_MS).toBeLessThanOrEqual(600_000);
    expect(clientSrc).toContain('maxEntries: LIVE_COMMITTED_DECISION_MAX_ENTRIES');
    expect(clientSrc).toContain('ttlMs: LIVE_COMMITTED_DECISION_TTL_MS');

    // 6. gcPauseMonitor exposes all-duration GC pause observability alongside the 500ms alert series.
    expect(gcSrc).toContain('poker_engine_gc_pause_observed_total');
    expect(gcSrc).toContain('poker_engine_gc_pause_duration_ms_total');
    expect(gcSrc).toContain('poker_engine_gc_pause_max_observed_ms');
  });
});
