import {
  startLightningBankTheWin,
  stopLightningBankTheWin,
} from './services/LightningBankTheWinDoor.js';
import {
  startLightningPoolVpipDoor,
  stopLightningPoolVpipDoor,
} from './services/LightningPoolVpipDoor.js';
import { subscribePlayerSessionRevocations } from './services/PlayerSessionAccess.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * SMARTER POKER GAME SERVER — 24/7 Server-Side Game Engine (bootstrap only)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This is the production game server entry point. It does five things:
 *   1. Instantiate `GameServer` (orchestrates all tables + tournaments)
 *   2. Attach the native WebSocket server at `/ws/table/:tableId`
 *   3. Attach the channel WebSocket server at `/ws/channel`
 *   4. Mount the HTTP router and `listen()` on PORT
 *   5. Register SIGINT/SIGTERM shutdown + uncaught-error handlers
 *
 * Phase U3 (2026-04-23): all routing logic lives in `./router.ts` + `./handlers/*`;
 * shared HTTP helpers in `./http/*`; game orchestration in `./GameServer.ts`.
 * This file is pure wiring — no business logic, no route handling.
 *
 * Phase U4 (2026-05-18): ChannelWebSocketServer added at /ws/channel to replace
 * Supabase Realtime for club presence, tournament events, lobby updates, and
 * hand replay streaming (Realtime migration).
 *
 * Deploy to: Hetzner VPS (primary), or any Node.js host.
 */

import { AsyncResource } from 'node:async_hooks';
import { horseAdaptiveJournalWorker } from './services/HorseAdaptiveJournalWorker.js';
import { createEngineHttpServer } from './http/createEngineHttpServer.js';
import {
  createInternalLivenessServer,
  HTTP_LISTEN_BACKLOG,
  INTERNAL_LIVENESS_HOST,
  resolveInternalLivenessPort,
} from './http/createInternalLivenessServer.js';
import { describeError, reportError } from './services/errorReporter.js';
import { installProcessFaultHandlers } from './engine/TableFaultBoundary.js';
import { startGcPauseMonitor } from './observability/gcPauseMonitor.js';
import {
  flushEngineLifecycleLogs,
  recordEngineLifecycleLog,
} from './services/engineLifecycleLog.js';
import { tableStateHub } from './transport/TableStateHub.js';
import { authorizeTableConnection } from './services/TableConnectionAccess.js';
import { EngineWebSocketServer } from './transport/EngineWebSocketServer.js';
import { ChannelWebSocketServer } from './transport/ChannelWebSocketServer.js';
import { channelHub } from './hub/ChannelHub.js';
import { GameServer } from './GameServer.js';
import { createRouter } from './router.js';
import { startHorseSelfTuner, stopHorseSelfTuner } from './services/HorseSelfTuner.js';
import { sweepIncompleteHorses } from './services/HorseOnboarding.js';
import { startHorseLeague, stopHorseLeague } from './benchmark/HorseLeague.js';
import { startHorseDailyAudit, stopHorseDailyAudit } from './services/HorseDailyAudit.js';
import {
  startHorseReferenceAgreementReport,
  stopHorseReferenceAgreementReport,
} from './services/HorseReferenceAgreementReport.js';
import {
  setBrainTelemetryGapSink,
  startBrainTelemetryFlush,
} from './services/BrainTelemetryFlush.js';
import { startHorseErrorLog } from './services/HorseErrorLog.js';
import { handleHorseTelemetryGapEvent } from './services/horseTelemetryGapAlert.js';
import { setHorseHandReceiptsAlertSink } from './services/HorseHandReceipts.js';
import { startHorseUpgradeEvidenceFlush } from './services/HorseUpgradeEvidenceFlush.js';
import { reportHorsePolicySourcesAtBoot } from './engine/HorsePolicySourceManifest.js';
import {
  startHorseDataLedgerSync,
  stopHorseDataLedgerSync,
} from './services/HorseDataLedgerSync.js';
import { startHorseLaneLoader, stopHorseLaneLoader } from './services/HorseLaneLoader.js';
import {
  startHorseDiamondSpins,
  stopHorseDiamondSpins,
} from './services/HorseDiamondSpinsDriver.js';
import {
  startCommerceRenewalConsumer,
  stopCommerceRenewalConsumer,
} from './services/CommerceRenewalConsumer.js';
import {
  startGtoAggregationDriver,
  stopGtoAggregationDriver,
} from './services/GtoAggregationDriver.js';
import {
  startGtoAggregationDriverV31,
  stopGtoAggregationDriverV31,
} from './services/GtoAggregationDriverV31.js';
import {
  startHorseOverlayGuard,
  type HorseOverlayGuardHandle,
} from './services/HorseOverlayGuard.js';
import { HorseSessionRotator } from './services/HorseSessionRotator.js';
import { StableHandExecutor } from './services/StableHandExecutor.js';
import { registerLeadershipShutdownHandler } from './services/leadership.js';
import {
  persistEngineAlertsBeforeExit,
  raiseEngineAlert,
  resolveEngineAlert,
} from './services/engineAlerts.js';
import {
  persistOpponentHudBeforeExit,
  setOpponentHudAlertSink,
} from './services/OpponentHudStore.js';
import { persistPlayerHudBeforeExit } from './services/playerHud/PlayerHudFormatStore.js';
import { eventDatabaseBulkhead } from './services/supabase/eventDatabaseBulkhead.js';

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

const PORT = parseInt(process.env.PORT || '8080', 10);
const INTERNAL_LIVENESS_PORT = resolveInternalLivenessPort(process.env, PORT);

// ═══════════════════════════════════════════════════════════════════════════════
// MEMBER FEE ROLLUP - RETIRED (2026-09-04)
// ═══════════════════════════════════════════════════════════════════════════════
// From 2026-08-23 this process folded every hand into public.member_fee_rollup
// on a 30 s tick (2 s while backfilling) for the club roster's Fees column,
// Member Management and Player Statistics. Those three surfaces were rebuilt
// on 2026-08-30 / 2026-09-01 to read ca_hand_facts directly, and by 2026-09-04
// the only functions on the database that mentioned the rollup were its own
// refresh and backfill (checked against pg_proc). The loop was therefore
// spending ~5.7 ms of database time per hand - ~21 minutes a day at 220k
// hands - to keep 80,705 rows current that nothing opened. The table and its
// three functions come down in the phase 6 DDL batch, after this engine
// build has deployed, so the old build never calls a function that is gone.
// MEMBER_FEE_ROLLUP_ENABLED no longer does anything.

// ═══════════════════════════════════════════════════════════════════════════════
// BOOTSTRAP
// ═══════════════════════════════════════════════════════════════════════════════

const gameServer = new GameServer();

// Phase 1.1 PR-2: Attach native WebSocket server at /ws/table/:tableId.
// Constructed BEFORE the HTTP server so the router closure can capture it.
const engineWs = new EngineWebSocketServer({
  hub: tableStateHub,
  // Lightning Phase 6: a pool_session_id the caller was admitted to is a room too.
  tableExists: (tableId) => gameServer.hasTableOrLightningRoom(tableId),
  authorizeConnection: async (tableId, userId) => {
    const verdict = await authorizeTableConnection(tableId, userId);
    if (verdict.allowed || verdict.reason !== 'table_not_found') return verdict;
    // Not a table: the caller's own Lightning room (fn_lightning_hand_view_access).
    return gameServer.lightningRooms.authorize(tableId, userId);
  },
  ensureTable: (tableId) => gameServer.ensureCashTableEngine(tableId),
  tablePaused: (tableId) => gameServer.isTournamentTablePaused(tableId),
  // FIX 2 (2026-07-24): on (re)connect / RESYNC, re-push the player's hole
  // cards for the current hand (public state alone leaves reconnecting players
  // blind and auto-folded).
  onResync: (tableId, userId) => {
    gameServer.replayMaintenancePresentation(tableId);
    const engine = gameServer.getTableEngine(tableId);
    void engine?.rePushHoleCards(userId);
    gameServer.lightningRooms.rePushHoleCards(tableId, userId);
    // 2026-09-04 (disconnect audit item 11): and the engine's copy of this
    // player's pre-action, so a reconnected bar shows what is actually armed.
    engine?.rePushPreAction(userId);
    // 2026-09-08: and the last add-on adjustment, if one was made while this
    // socket was down - the client de-duplicates on the ledger row id.
    engine?.rePushAddOnAdjusted(userId);
  },
  // CONNECTIVITY UPGRADE (2026-08-22): wire transport presence straight into
  // the engine's DisconnectEngine. The transport knows a player dropped within
  // milliseconds; before this the engine waited up to 30s for the HTTP
  // heartbeat to go stale, burning a full action clock on a player who was
  // already gone (and giving reconnects a laggy, frozen-feeling re-entry).
  onConnect: (tableId, userId, platform) => {
    // Socket admission proves transport life; foreground app presence clears explicit absence.
    gameServer.getTableEngine(tableId)?.heartbeat(userId, { transportOnly: true });
    // Lightning Phase 8: the device class rides along for the matcher's
    // per-platform Cluster limit (only a Lightning room records it).
    gameServer.lightningRooms.connect(tableId, userId, platform ?? null);
  },
  // A PONG or RESYNC refreshes ordinary transport presence, never strikes.
  // Explicit app absence is cleared only by a foreground app heartbeat.
  onAlive: (tableId, userId) => {
    gameServer.getTableEngine(tableId)?.heartbeat(userId, { transportOnly: true });
  },
  // A server-measured PING round trip: the seat's lag, given back as clock time
  // (server/src/engine/seatLatency.ts). Lightning rooms keep their own clocks.
  onLatency: (tableId, userId, rttMs) => {
    gameServer.getTableEngine(tableId)?.recordSeatLatency(userId, rttMs);
  },
  onDisconnect: (tableId, userId) => {
    gameServer.getTableEngine(tableId)?.notifyTransportDisconnect(userId);
    gameServer.lightningRooms.disconnect(tableId, userId);
  },
  // Lightning Phase 12: the client rendered its room's hand (hand_to_first_render).
  onRenderAck: (tableId, userId, handId, resumed) => {
    gameServer.lightningRooms.renderAck(tableId, userId, handId, resumed);
  },
});

// Lightning Phase 6 remediation: an ended pool session's room has its sockets closed.
gameServer.lightningRooms.setRoomCloser((roomId, reason) => {
  engineWs.closeRoom(roomId, reason);
});

// Phase U4: Channel WebSocket server at /ws/channel (Realtime migration).
const channelWs = new ChannelWebSocketServer((tournamentId) =>
  gameServer.getTournamentHandForHand(tournamentId)
);

const httpServer = createEngineHttpServer(
  // createRouter's listener awaits the route inside its own try/catch and
  // answers 500 on any error (router.ts, "ONE REQUEST CANNOT RESTART THE
  // ENGINE"), so http.createServer ignoring its promise drops nothing.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  createRouter({ gameServer, tableStateHub, engineWs, channelHub })
);
const internalLivenessServer =
  INTERNAL_LIVENESS_PORT > 0 ? createInternalLivenessServer(() => gameServer.getLiveness()) : null;
// ROLLING HANDOFF (2026-11-19, docs/ENGINE-ROLLING-HANDOFF.md): with
// ENGINE_ROLLING_HANDOFF=on and ENGINE_HANDOFF_PEER_PORT set, the relay takes
// the server's upgrades first and re-emits every upgrade that stays here, so a
// socket for a table this engine handed on is spliced to the engine that owns
// it. Without the relay (the flag off) both servers attach exactly as before.
const handoffRelay = gameServer.getHandoffRelay();
const upgradeHost = (
  handoffRelay ? handoffRelay.attachUpgrades(httpServer) : httpServer
) as typeof httpServer;
engineWs.attach(upgradeHost);
channelWs.attach(upgradeHost);
if (gameServer.getRollingHandoff()) {
  gameServer.setHandoffTransport({
    closeTable: (tableId) => engineWs.closeTableForHandoff(tableId),
    closeAll: () => engineWs.closeAllForHandoff() + channelWs.closeAllForHandoff(),
  });
}
const unsubscribePlayerRevocations = subscribePlayerSessionRevocations(
  (userId) => {
    void Promise.all([
      engineWs.revokePlayerSessions(userId),
      channelWs.revokePlayerSessions(userId),
    ]).catch((error) => reportError(error, 'PlayerSessions.revocation_delivery_unknown'));
  },
  (isCurrent) => {
    void Promise.all([
      engineWs.revalidatePlayerSessions(isCurrent),
      channelWs.revalidatePlayerSessions(isCurrent),
    ]).catch((error) => reportError(error, 'PlayerSessions.recovered_delivery_unknown'));
  }
);

let shuttingDown = false;
let leaderServicesActive = false;
let leaderLifecycleGeneration = 0;
let leaderStartOperation: Promise<void> | null = null;
let leaderStopOperation: Promise<void> | null = null;
const leaderBootMutations = new Set<Promise<void>>();
let horseOverlayGuard: HorseOverlayGuardHandle | null = null;
let horseSessionRotator: HorseSessionRotator | null = null;
let stableHandExecutor: StableHandExecutor | null = null;

const leaderLifecycleIsCurrent = (generation: number): boolean =>
  leaderServicesActive && leaderLifecycleGeneration === generation && gameServer.isLeaderBooted();

function trackLeaderBootMutation(operation: Promise<unknown>, context: string): void {
  let tracked!: Promise<void>;
  tracked = operation
    .then(() => undefined)
    .catch((err) => reportError(err, context))
    .finally(() => leaderBootMutations.delete(tracked));
  leaderBootMutations.add(tracked);
}

async function drainLeaderBootMutations(): Promise<void> {
  while (leaderBootMutations.size > 0) {
    await Promise.allSettled([...leaderBootMutations]);
  }
}

// 2026-11-14: a lost telemetry batch is an engine alert, and a later written day closes it. Wired here, in the
// main process, so nothing on the Horse decision path imports the alert module (HorseDecisionClosure.test.ts).
// The Horse decision worker threads post their events to this same sink (horseDecision/client.ts). Set at module
// load, before gameServer.start() starts those workers, so no worker event can arrive while no sink is set
// (independent review of 27a56324, finding 2).
setBrainTelemetryGapSink((event) => void handleHorseTelemetryGapEvent(event));
// 2026-11-26: a lost per-hand option receipt write reaches Production Alerts (warning, never a page) and the next
// written hand resolves it. Injected here so HorseHandReceipts.ts, which is on the Horse decision closure, never
// imports the alert module. The running tally is on /health as `horseHandReceipts`.
setHorseHandReceiptsAlertSink({
  raise: (alert) => void raiseEngineAlert(alert),
  resolve: (alertname, component, summary) =>
    void resolveEngineAlert(alertname, component, summary),
});
// OPPONENT HUD (2026-11-20): opponent-profile failures, late profiles and reconciliation drift reach Production Alerts
// (engine_alerts -> operational_alert_events; page false, never a phone) through this main-process sink.
setOpponentHudAlertSink((name, firing, summary) =>
  firing
    ? void raiseEngineAlert({
        alertname: name,
        severity: 'warning',
        component: 'opponent-hud',
        summary,
        page: false,
      })
    : void resolveEngineAlert(name, 'opponent-hud', summary)
);

/**
 * These services change shared horse, tournament, or table state and therefore
 * belong to the process that completed the distributed leader boot. A standby
 * never starts them merely because its HTTP socket happened to listen first.
 */
async function startLeaderOwnedServices(handoffTakeover = false): Promise<void> {
  // A rolling handoff successor that just took leadership in place ran
  // gameServer.start() when it booted (see the onHandoffLeaderTakeover hook).
  if (!handoffTakeover) await gameServer.start();
  if (shuttingDown || !gameServer.isLeaderBooted() || leaderServicesActive) {
    console.log('[GameServer] Index-owned mutators remain stopped on this standby process.');
    return;
  }

  leaderServicesActive = true;
  leaderLifecycleGeneration += 1;
  leaderStopOperation = null;
  const generation = leaderLifecycleGeneration;

  // The sole live horse-decision worker owns HorseMind hydration/persistence
  // and every solver lookup store. GameServer starts that worker before table
  // adoption and drains it after every dealer stops. Keeping a second copy in
  // this bootstrap would split learned state and publish stale health.
  // V12 (2026-08-22): nightly per-horse self-study — every horse reviews its
  // own week of play, diagnoses leaks vs winning benchmarks, and nudges its
  // own profile dials. See HorseSelfTuner.ts + horse_self_tune_log.
  // V14 (Dan 2026-08-23): every horse must be a complete person — real name,
  // poker alias, player number, lifetime VIP, wired brain, and the ability to
  // post. Six different seed paths each created a different subset, so 484 of
  // 584 had no alias, 276 no lifetime VIP, and 177 could not post at all.
  // Enforcing completeness at boot means a horse created by ANY path, now or
  // later, converges on being whole instead of depending on which script made
  // it. The operation is generation-fenced and retained so leadership cannot
  // be released while one last profile repair is still committing.
  trackLeaderBootMutation(
    sweepIncompleteHorses(1000, () => leaderLifecycleIsCurrent(generation)),
    'HorseOnboarding.boot_sweep'
  );
  startHorseSelfTuner();
  // V12 (2026-08-22): nightly duplicate-deal self-play league — measures
  // every strategy layer in bb/100 so tuning is evidence, not vibes. See
  // benchmark/HorseLeague.ts + horse_league_results.
  startHorseLeague();
  // Daily audit (Dan 2026-08-26): findings over yesterday's 20bb reviews +
  // league results, written to horse_daily_audit for the /horses admin panel.
  startHorseDailyAudit();
  // Phase 15 (2026-10-16): the daily reference-agreement report, written to
  // horse_reference_agreement_daily from yesterday's brain telemetry.
  startHorseReferenceAgreementReport();
  // Proof of receipt (Dan 2026-08-26): live layer-fire counters, flushed to
  // horse_brain_telemetry every minute for the daily audit + admin panel.
  startBrainTelemetryFlush();
  // Per-Horse upgrade evidence (2026-11-14): the host-side side-game and
  // pre-action purge events are counted in this process; the decision
  // workers run their own flush for the decisions they make.
  startHorseUpgradeEvidenceFlush();
  // The Horse error log (2026-11-24): decision fallbacks, legalizer corrections and worker failures
  // become durable horse_error_log rows from here on (rows recorded earlier in boot are sent now).
  startHorseErrorLog();
  // 2026-11-05: every file the Horse phase digests hash must be readable in
  // this image, or every phase sits in shadow with no forced authority (the
  // Nov 5 releases). The image build refuses that; this names it at boot
  // anyway (console, error reporter, horse_policy_source_unreadable).
  reportHorsePolicySourcesAtBoot();
  // Journal I/O and parsing have a separate background thread and durable leases.
  horseAdaptiveJournalWorker.start();
  // Phase 1 of the real-time build plan (Dan 2026-09-04): the Horse Data
  // Ledger - every input the brain consumes, with its source, cadence,
  // consumer and receipt - carried into horse_data_ledger so the daily
  // audit can judge yesterday's fires against the contract that shipped.
  startHorseDataLedgerSync();
  // Game lanes (Dan 2026-08-27): the exact 33/33/34 split lives in the
  // database; this hydrates it and re-balances when the fleet grows.
  startHorseLaneLoader();
  // Club and union diamond costs (2026-09-22): the durable owner of due
  // renewal authorizations and due trial reminders. Leased, generation
  // fenced, silent during the maintenance freeze. See
  // services/CommerceRenewalConsumer.ts and migration 20260922143541.
  startCommerceRenewalConsumer();
  // V30 (Dan 2026-08-29): the one-time turn/river aggregation, paced in
  // small batches off the deal path. Restart-safe (cursor in
  // gto_agg_progress); permanently silent once both streets are done.
  startGtoAggregationDriver();
  // V31 (2026-08-30): the SECOND solver export, strategy_matrix_v2, which is
  // DISJOINT from the one V30 reads - zero of 9,584 sampled turn rows carry
  // both - so this is the other 59% of the turn rather than a re-run. It
  // gates itself on V30 reporting every street done, because both walk the
  // same 79 GB table and V30 is the one with a consult already reading it.
  startGtoAggregationDriverV31();
  // Overlay guard (Dan 2026-08-27): Midway Union guaranteed events get topped
  // up with horses that are not already in them, so no overlay occurs.
  horseOverlayGuard = startHorseOverlayGuard();
  // V7 (2026-07-24): humanlike session rhythms — horses stand up after real
  // sessions via the SAME hand-boundary-safe leaveTable() path humans use;
  // the fleet manager reseeds fresh horses within its 30s cycle.
  horseSessionRotator = new HorseSessionRotator((tableId) => gameServer.getTableEngine(tableId));
  horseSessionRotator.start();
  /* BANK THE WIN ON LIGHTNING (owner 2026-11-10): a horse that books its win
     between pool hands stands up through its anchor seat's ordinary Leave door. */
  startLightningBankTheWin((tableId) => gameServer.getTableEngine(tableId));
  /* LIGHTNING POOL VPIP FLOOR JUDGE: humans and horses alike face the rolling
     30-hand / 10-grace VPIP floor; evictions run cleanly between hands through
     each participant's anchor seat atomicCashout door on leaveMode 'vpip_evicted'. */
  startLightningPoolVpipDoor(
    (tableId) => gameServer.getTableEngine(tableId),
    (roomId, payload) => tableStateHub.emitEvent(roomId, payload)
  );
  /* OPERATION STABLE HAND (Dan 2026-09-04): the floor planner's FIRST live
     order, and for now its only one. It stands a horse up when a human is on
     that table's waitlist, through the same hand-boundary-safe leaveTable()
     path above. Everything else planFloor decides - seat, open, close - is
     still reported by GET /stable-hand and executed by nobody. Set
     STABLE_HAND_CONTROLLER=false to go back to planning only. */
  stableHandExecutor = new StableHandExecutor((tableId) => gameServer.getTableEngine(tableId));
  stableHandExecutor.start();
  /* A HORSE WITH NO CHIPS SPINS ITS DIAMONDS INTO CHIPS (Dan 2026-10-18): the
     horse's hand on the Diamond Spins wheel, through the engine-only door
     fn_horse_diamond_spins that runs the person's own wheel and bonus games.
     Silent during the freeze. HORSE_DIAMOND_SPINS=false turns it off. */
  startHorseDiamondSpins();
}

/** Fence every leader-owned writer synchronously, then join its last mutation. */
function stopLeaderOwnedServices(): Promise<void> {
  if (leaderStopOperation) return leaderStopOperation;
  if (!leaderServicesActive) return Promise.resolve();

  leaderServicesActive = false;
  leaderLifecycleGeneration += 1;

  type LeaderStopResult =
    | { service: string; status: 'fulfilled' }
    | { service: string; status: 'rejected'; reason: unknown };
  const stopCalls: Array<[service: string, stop: () => Promise<unknown> | unknown]> = [
    ['HorseOverlayGuard', () => horseOverlayGuard?.stop()],
    ['HorseSessionRotator', () => horseSessionRotator?.stop()],
    ['LightningBankTheWin', stopLightningBankTheWin],
    ['LightningPoolVpipDoor', stopLightningPoolVpipDoor],
    ['StableHandExecutor', () => stableHandExecutor?.stop()],
    ['HorseDiamondSpins', stopHorseDiamondSpins],
    ['HorseSelfTuner', stopHorseSelfTuner],
    ['HorseLeague', stopHorseLeague],
    ['HorseDailyAudit', stopHorseDailyAudit],
    ['HorseReferenceAgreementReport', stopHorseReferenceAgreementReport],
    // GameServer stops Horse execution telemetry after its dealers drain;
    // stopping it at this early producer fence loses their final outcomes.
    ['HorseAdaptiveJournalWorker', () => horseAdaptiveJournalWorker.stop()],
    ['HorseDataLedgerSync', stopHorseDataLedgerSync],
    ['HorseLaneLoader', stopHorseLaneLoader],
    ['CommerceRenewalConsumer', stopCommerceRenewalConsumer],
    ['GtoAggregationDriver', stopGtoAggregationDriver],
    ['GtoAggregationDriverV31', stopGtoAggregationDriverV31],
    ['HorseOnboardingBootSweep', drainLeaderBootMutations],
  ];

  // Invoke every fence even if an earlier stop throws synchronously, and
  // attach both outcomes immediately so no rejection can escape while its
  // siblings are still draining.
  const stops = stopCalls.map(([service, stop]): Promise<LeaderStopResult> => {
    try {
      return Promise.resolve(stop()).then<LeaderStopResult, LeaderStopResult>(
        () => ({ service, status: 'fulfilled' }),
        (reason) => ({ service, status: 'rejected', reason })
      );
    } catch (reason) {
      return Promise.resolve({ service, status: 'rejected', reason });
    }
  });

  leaderStopOperation = (async () => {
    const results = await Promise.all(stops);
    horseOverlayGuard = null;
    horseSessionRotator = null;
    stableHandExecutor = null;
    const failures = results.filter(
      (result): result is Extract<LeaderStopResult, { status: 'rejected' }> =>
        result.status === 'rejected'
    );
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map(
          ({ service, reason }) =>
            new AggregateError([reason], `${service} did not certify shutdown ownership`)
        ),
        `${failures.length} index-owned service(s) did not certify shutdown ownership`
      );
    }
  })();
  return leaderStopOperation;
}

// The GameServer owns the only distributed-release path. Index-started
// writers participate in that same certificate rather than being stopped by
// a parallel signal path that could finish early.
gameServer.registerExternalShutdownOwnershipBarrier(stopLeaderOwnedServices);

/**
 * A rolling handoff successor (ENGINE_ROLE=handoff-successor, flag on) takes
 * leadership in place once the engine it succeeded has retired; the
 * index-owned leader services start then, exactly as after a leader boot.
 * Never fires with the flag off.
 */
gameServer.onHandoffLeaderTakeover(() => {
  void startLeaderOwnedServices(true).catch((err) =>
    fatal(err, 'GameServer.handoff_takeover_index_services_failed')
  );
});

if (internalLivenessServer) {
  internalLivenessServer.on('error', (error) => {
    reportError(error, 'InternalLivenessServer.listen_failed');
  });
  internalLivenessServer.listen(
    INTERNAL_LIVENESS_PORT,
    INTERNAL_LIVENESS_HOST,
    HTTP_LISTEN_BACKLOG,
    () => {
      console.log(
        `[HTTP] Internal loopback liveness server listening on ${INTERNAL_LIVENESS_HOST}:${INTERNAL_LIVENESS_PORT} (/livez)`
      );
    }
  );
}

httpServer.listen(PORT, undefined, HTTP_LISTEN_BACKLOG, () => {
  // Module load and construction end here; /health bootPhases measures from process start.
  gameServer.markBootPhase('http_listening');
  console.log(`[HTTP] Health check server listening on port ${PORT}`);
  console.log(`[WS]   Engine WebSocket server attached at /ws/table/:tableId`);
  console.log(`[WS]   Channel WebSocket server attached at /ws/channel`);
  void recordEngineLifecycleLog({
    level: 'info',
    event: 'boot',
    message: `Engine HTTP/WS server listening on port ${PORT}`,
    detail: { port: PORT },
  });
  leaderStartOperation = startLeaderOwnedServices();
  void leaderStartOperation.catch((err) => fatal(err, 'GameServer.Fatal_error'));
});

// ═══════════════════════════════════════════════════════════════════════════════
// GRACEFUL SHUTDOWN
// ═══════════════════════════════════════════════════════════════════════════════

const SHUTDOWN_DEADLINE_MS = 40_000;
let shutdownOperation: Promise<void> | null = null;
let shutdownMustFail = false;
let shutdownFailureExitScheduled = false;

type ShutdownStepResult =
  | { step: string; status: 'fulfilled' }
  | { step: string; status: 'rejected'; reason: unknown };

function beginShutdownStep(
  step: string,
  operation: () => Promise<unknown> | unknown
): Promise<ShutdownStepResult> {
  try {
    return Promise.resolve(operation()).then<ShutdownStepResult, ShutdownStepResult>(
      () => ({ step, status: 'fulfilled' }),
      (reason) => ({ step, status: 'rejected', reason })
    );
  } catch (reason) {
    return Promise.resolve({ step, status: 'rejected', reason });
  }
}

function scheduleFailedShutdownExit(error: unknown, kind: string): void {
  shutdownMustFail = true;
  reportError(error, kind);
  void recordEngineLifecycleLog({
    level: 'fatal',
    event: 'shutdown_failed',
    message: describeError(error),
    error,
    detail: { kind },
  });
  console.error(`[GameServer] ${kind} - ownership release was not certified`, error);
  if (shutdownFailureExitScheduled) return;
  shutdownFailureExitScheduled = true;
  // Keep this referenced. Once transports are closed, an unref'd failure
  // timer can let Node fall off the event loop with a misleading status 0.
  void flushEngineLifecycleLogs(1_500);
  setTimeout(() => process.exit(1), 2_000);
}

// THE TRANSPORTS CANNOT HOLD THE PROCESS AFTER OWNERSHIP IS RELEASED
// (2026-10-23). Production logged "Shutdown complete." 6.7 s after SIGTERM and
// then sat until the 40 s hard deadline (exit 1) on 13 of 14 drains on
// 2026-10-22/23: keep-alive HTTP sockets (130 s idle window behind Caddy) and
// WebSocket peers that never answer the close handshake (ws waits 30 s per
// socket) kept server.close()/wss.close() pending. That idle wait consumed the
// release transaction's 75 s cutover budget (runs 39728449445-1 and
// 39902613436-1). Once GameServer.stop() has certified ownership release the
// sockets carry nothing durable, so each transport gets a short grace and is
// then closed outright.
const LOCAL_TRANSPORT_GRACE_MS = 3_000;

function closeHttpServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      httpServer.close((error) => (error ? reject(error) : resolve()));
      httpServer.closeIdleConnections();
      setTimeout(() => httpServer.closeAllConnections(), LOCAL_TRANSPORT_GRACE_MS).unref();
    } catch (error) {
      reject(error);
    }
  });
}

function closeInternalLivenessServer(): Promise<void> {
  if (!internalLivenessServer || !internalLivenessServer.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    try {
      internalLivenessServer.close((error) => (error ? reject(error) : resolve()));
      internalLivenessServer.closeIdleConnections();
      setTimeout(
        () => internalLivenessServer.closeAllConnections(),
        LOCAL_TRANSPORT_GRACE_MS
      ).unref();
    } catch (error) {
      reject(error);
    }
  });
}

async function performShutdown(): Promise<void> {
  console.log('\n[GameServer] Received shutdown signal...');
  // A stopping engine's final writes are never parked behind an event's bound.
  eventDatabaseBulkhead.openForShutdown();

  // One deadline owns the entire shutdown. The old 18-second pre-drain raced
  // a second 30-second timer that unconditionally exited 0 even when
  // GameServer.stop() was still holding table/tournament ownership. This timer
  // is deliberately fatal: a missed deadline exits 1 and lets the supervisor
  // recover; only the completed ownership-release path may exit 0.
  const hardDeadline = setTimeout(() => {
    const error = new Error(
      `[GameServer] graceful shutdown exceeded ${SHUTDOWN_DEADLINE_MS}ms before ownership release`
    );
    reportError(error, 'GameServer.shutdown_deadline');
    void recordEngineLifecycleLog({
      level: 'fatal',
      event: 'shutdown_deadline',
      message: error.message,
      error,
      detail: { deadlineMs: SHUTDOWN_DEADLINE_MS },
    });
    console.error(error.message);
    void flushEngineLifecycleLogs(500).finally(() => process.exit(1));
  }, SHUTDOWN_DEADLINE_MS);

  // Attach both outcomes to every parallel operation at admission time. This
  // prevents a fast transport/startup rejection from surfacing as an
  // unhandledRejection while the authoritative ownership drain is still in
  // progress.
  const startupCompletion = leaderStartOperation
    ? beginShutdownStep('leader startup', () => leaderStartOperation)
    : Promise.resolve<ShutdownStepResult>({ step: 'leader startup', status: 'fulfilled' });
  const localStops = [
    beginShutdownStep('Player Session Revocations', () => unsubscribePlayerRevocations()),
    beginShutdownStep('HTTP server', closeHttpServer),
    beginShutdownStep('internal liveness server', closeInternalLivenessServer),
    beginShutdownStep('table WebSocket server', () => engineWs.close()),
    beginShutdownStep('channel WebSocket server', () => channelWs.close()),
  ];

  try {
    // stop() applies both the GameServer and registered index-service fences
    // synchronously, then joins a boot that may still be suspended. Calling it
    // before awaiting startup is what guarantees a rejected boot cannot skip
    // teardown and leave its distributed ownership behind.
    await gameServer.stop();
    const localResults = await Promise.all([startupCompletion, ...localStops]);
    const localFailures = localResults.filter(
      (result): result is Extract<ShutdownStepResult, { status: 'rejected' }> =>
        result.status === 'rejected'
    );
    if (localFailures.length > 0) {
      throw new AggregateError(
        localFailures.map(
          ({ step, reason }) => new AggregateError([reason], `${step} failed during shutdown`)
        ),
        `${localFailures.length} local shutdown step(s) failed after ownership release`
      );
    }
    // OPPONENT HUD (AUDIT-C item 3): every dealer has drained, so the last hand this process settled is in the store;
    // save the changed profiles before exit (bounded; never throws; nothing while the option is off). At a cutover
    // the successor's sync point is already past these hands, so this save is what keeps them.
    await persistOpponentHudBeforeExit();
    // THE SMARTER HUD (lane ENGINE-INTEGRATE): the player HUD's format and versus profiles and its batched usage and
    // trial counts are saved the same way (bounded by its own deadline; never throws; with the runtime setting
    // playerHud.rollout at 0, or the env PLAYER_VIP_HUD=off as a hard off, no store exists and this returns at once).
    await persistPlayerHudBeforeExit();
    await persistEngineAlertsBeforeExit();
    await flushEngineLifecycleLogs(2_000);
    clearTimeout(hardDeadline);
    process.exit(shutdownMustFail ? 1 : 0);
  } catch (error) {
    clearTimeout(hardDeadline);
    scheduleFailedShutdownExit(error, 'GameServer.shutdown_failed');
    throw error;
  }
}

// Capture bootstrap context once. A fatal callback may originate inside one
// tournament's authority, but process-wide teardown must drain every manager
// through its own bound authority. Preserve those guards and restore the
// process owner's context before entering the shared shutdown operation.
const shutdown = AsyncResource.bind((): Promise<void> => {
  if (shutdownOperation) return shutdownOperation;
  shuttingDown = true;
  shutdownOperation = performShutdown();
  return shutdownOperation;
}, 'GameServer.processShutdown');

// Leadership loss is the same ownership transition as SIGTERM.  The
// leadership module deliberately does not release its lease or terminate the
// process on its own: this callback first fences every index-owned writer,
// then lets GameServer stop and release all of its distributed ownership.
registerLeadershipShutdownHandler((reason) => {
  console.error(`[GameServer] Leadership requested shutdown: ${reason}`);
  void recordEngineLifecycleLog({
    level: 'warn',
    event: 'leadership_shutdown',
    message: String(reason || 'leadership lost'),
  });
  return shutdown();
});

process.on('SIGINT', () => {
  void recordEngineLifecycleLog({
    level: 'info',
    event: 'shutdown_signal',
    message: 'Received SIGINT',
    detail: { signal: 'SIGINT' },
  });
  void shutdown().catch(() => undefined);
});
process.on('SIGTERM', () => {
  void recordEngineLifecycleLog({
    level: 'info',
    event: 'shutdown_signal',
    message: 'Received SIGTERM',
    detail: { signal: 'SIGTERM' },
  });
  void shutdown().catch(() => undefined);
});
/**
 * 2026-08-15: these handlers used to swallow and keep running.
 *
 * After an uncaughtException V8 has unwound a stack mid-operation. In this
 * codebase that concretely means a hand where chips left stacks but the pot was
 * never awarded, a postHandTasksPromise that will never resolve (the dealing
 * loop awaits it forever), or an actionLock stuck true. The process then kept
 * serving /action and kept answering "running":true while every table under it
 * was dead — strictly worse than crashing, because the supervisor was already
 * there and unused.
 *
 * Exiting costs ONE hand: `docker run --restart always` is back in ~2s,
 * cleanupStaleData cashes seats out idempotently, and discovery rebuilds every
 * table within a 5s cycle. Staying up costs every table, indefinitely.
 */
let exiting = false;
const fatal = (err: unknown, kind: string) => {
  reportError(err, kind);
  void recordEngineLifecycleLog({
    level: 'fatal',
    event: 'fatal_error',
    message: describeError(err),
    error: err,
    detail: { kind },
  });
  shutdownMustFail = true;
  if (exiting) return;
  exiting = true;
  console.error(`[GameServer] FATAL (${kind}) - draining for supervisor restart`);
  void shutdown().catch(() => undefined);
};
/*
 * ONE TABLE'S ERROR IS NOT EVERY TABLE'S (2026-11-27). Both handlers used to
 * call fatal() for every error, so one stray throw or rejection inside one
 * table's timer or hand pipeline restarted every table and voided every hand
 * in play. Per-table entry points now run through engine/TableFaultBoundary,
 * which contains a table's own error by killing that one engine generation
 * (killForRestart -> owner rebuild -> crash recovery). What still reaches
 * these handlers is routed by routeProcessFault: only an error a table
 * wrapper already attributed stays with its table; everything unattributed
 * goes to fatal() exactly as before.
 */
installProcessFaultHandlers(process, fatal);

// A long V8 GC pause stops every table at once; name it when it happens
// (observability/gcPauseMonitor.ts). Observes only; changes no heap flag.
startGcPauseMonitor();
