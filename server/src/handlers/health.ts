/**
 * Read-only telemetry handlers — `GET /health`, `GET /`, `GET /metrics`, `GET /ws-metrics`.
 *
 * Extracted from `server/src/index.ts` in Phase U3.1 (2026-04-23) as the first
 * three routes of the index-monolith split. Byte-identical responses preserved.
 *
 * These handlers do not mutate engine state. They are safe to call at any time
 * and are the scraper targets for Prometheus + Hetzner uptime monitoring.
 */

import type { ServerResponse } from 'http';
import { sendJSON } from '../http/respond.js';
import { withoutSeatMix } from '../http/publicStranger.js';
import {
  parsePublicTableLivenessQuery,
  type PublicTableLivenessQuery,
} from '../observability/PublicTableLiveness.js';
// ── ADDITIVE (#5): shared engine metrics registry — appended to /metrics ONLY when
// ENGINE_METRICS === 'on'. With the flag unset the response is byte-identical to before.
import { metricsRegistry, ENGINE_METRICS_ENABLED } from '../observability/engineInstruments.js';
import {
  horseDecisionJournalHealth,
  type HorseJournalHealth,
} from '../services/HorseDecisionJournal.js';
import {
  horseDiamondSpinsStatus,
  type HorseSpinStatus,
} from '../services/HorseDiamondSpinsDriver.js';
import { horsePlo5DepartureEvidence } from '../services/HorsePlo5DepartureEvidence.js';
import { horseWorkScheduleEvidence } from '../services/HorseWorkSchedule.js';
import { overlayCoverEvidence } from '../services/horseOverlayCover.js';
import {
  horseDecisionLatencyHealth,
  type HorseDecisionLatencyHealthSnapshot,
} from '../observability/HorseDecisionLatencyHealth.js';
import {
  longUptimeMemoryHealth,
  type LongUptimeMemorySnapshot,
} from '../observability/LongUptimeMemoryTelemetry.js';
import type { TableStateHubMemoryStats } from '../transport/TableStateHub.js';

// Minimal structural typing so handlers don't need to import the GameServer
// class (which lives in `index.ts`) nor the transport classes. Anything that
// exposes the right methods satisfies the shape.

export interface HealthDeps {
  gameServer: {
    getStatus(query?: PublicTableLivenessQuery): unknown;
    getPrometheusMetrics(): string;
  };
  /**
   * 2026-09-21: the Horse decision journal's own view — mode, the last named
   * failure reason and the writer's catalog figures. Until now the journal
   * could stop capturing (a full catalog surfaced only as a counter) with
   * nothing on /health to say so. Synchronous and cached: the publisher
   * answers its last STATS reply and asks the writer for a fresh one, so this
   * handler never waits on the journal worker. Optional here so tests inject
   * it; the router's default reads horseDecisionJournalHealth(), which reports
   * `disabled` without a journal directory.
   *
   * 2026-09-26: the publisher lives in the Horse decision worker thread, not
   * in this one, so the default used to answer `starting` with every figure
   * null whatever the journal was doing. It now answers the worker's own
   * report, relayed by the worker's STATUS reply, with `reportAgeMs` saying
   * how old that report is. A null from an injected source still leaves the
   * body without the section.
   */
  horseJournal?: () => HorseJournalHealth | null;
  /**
   * 2026-10-19: the Diamond Spins service's own figures (Dan, 2026-10-18: a
   * horse with no chips spins its Diamonds into chips). How many horses the
   * fleet cannot seat at the cheapest open game, how many of those have no
   * Diamonds above the reserve, and every spin, bonus game, refusal and error
   * since start. Until now its only reader was one log line at start-up.
   * In-memory and synchronous; a null leaves the body without the section.
   */
  horseDiamondSpins?: () => HorseSpinStatus | null;
  /**
   * Per-worker >100 ms starvation latency breakdown over a bounded 5-minute
   * rolling window (read-only diagnostic; never moves routing readiness).
   */
  horseDecisionLatency?: () => HorseDecisionLatencyHealthSnapshot | null;
  /**
   * Phase 4 Stream 3: bounded O(1) long-uptime RSS/heap baseline, peak, and
   * delta telemetry (read-only diagnostic; never moves routing readiness).
   */
  longUptimeMemory?: () => LongUptimeMemorySnapshot | null;
}

export interface WsMetricsDeps {
  tableStateHub: {
    totalSubscribers(): number;
    /** Optional — B12 backpressure counters. Climbing softDropped = clients
     *  cannot keep up; any hardDropped = a socket was evicted mid-session. */
    backpressureStats?(): { softDropped: number; hardDropped: number };
    /** Optional — Phase 4 Stream 3 hub memory/cardinality counters. */
    memoryStats?(): TableStateHubMemoryStats;
  };
  engineWs: {
    connectionCount(): number;
    connectionAccessStats?(): {
      completed: number;
      failed: number;
      pending: number;
      oldestPendingMs: number;
      maxDurationMs: number;
      over1200Ms: number;
    };
    /** Optional so the structural typing above stays minimal, per this file's
     *  design note — a transport without it simply reports zeroes. */
    muxStats?(): {
      muxSockets: number;
      singleSockets: number;
      muxSubscriptions: number;
      maxSubsOnOneSocket: number;
    };
  };
  /**
   * 2026-08-24: the /ws/channel side — wallet FINANCIAL_UPDATEs, tournament
   * events, club events, lobby updates. This transport was completely
   * invisible in metrics, which is how "the server kills every channel
   * socket at 60s" (see ChannelWebSocketServer heartbeat fix) ran in
   * production with nothing measuring it. channelSockets counts live
   * sockets (a user with 2 tabs counts 2); channelUsers counts distinct
   * users; a healthy platform shows sockets >= users.
   */
  channelHub?: {
    connectionCount(): number;
    userCount(): number;
    lobbySubscriberCount(): number;
  };
}

/** `GET /health` and `GET /` — Hetzner VPS health probe + SHA/status report. */
export function handleHealth(
  res: ServerResponse,
  deps: HealthDeps,
  params = new URLSearchParams(),
  /** True for a caller from the public proxy with no internal key (review F4.10). */
  opts: { withoutSeatMix?: boolean } = {}
): void {
  const parsed = parsePublicTableLivenessQuery(params);
  if (!parsed.ok) {
    sendJSON(res, 400, { error: 'invalid_liveness_scope' });
    return;
  }
  const snapshot = (
    parsed.query ? deps.gameServer.getStatus(parsed.query) : deps.gameServer.getStatus()
  ) as {
    liveness?: string;
    status?: string;
    dealerPrerequisitesReady?: boolean;
    liveHorseDecision?: { phase?: string };
  };
  /**
   * ONLY A DEALER-READY LEADER ANSWERS 200 (2026-09-08).
   *
   * Caddy uses this HTTP code to choose the process that receives table and
   * socket traffic. The listener opens before leadership, worker hydration and
   * table discovery complete. Advertising 200 during that interval routed a
   * browser to a leader whose SUBSCRIBE was waiting on the unpublished dealer
   * gate, so the browser's handshake expired and displayed a reconnect loop.
   *
   * Docker reads the JSON body rather than the HTTP code and deliberately
   * keeps a standby alive. Its separate 300-second startup grace also keeps a
   * hydrating leader alive. This code therefore expresses routing readiness,
   * while `liveness` remains the process-survival verdict.
   *
   * The body is unchanged either way, so anything reading the payload (the
   * deploy verifier, /metrics scrapers, an operator) sees the same fields.
   */
  const dealerReady =
    snapshot?.liveness === 'ok' &&
    snapshot?.status === 'ok' &&
    snapshot?.dealerPrerequisitesReady === true &&
    snapshot?.liveHorseDecision?.phase === 'ready';
  // A journal that stopped capturing is a diagnostics gap, never a routing
  // verdict: it is added to a copy of the body and does not move the HTTP
  // code; the game server's snapshot object is never mutated, and the
  // certificate line below stays byte-identical to the 2026-09-08 form the
  // release transaction's law test pins.
  const horseJournal = (deps.horseJournal ?? horseDecisionJournalHealth)();
  // The same rule for the Diamond Spins figures: diagnostics on a copy of the
  // body, never a routing verdict.
  const horseDiamondSpins = (deps.horseDiamondSpins ?? horseDiamondSpinsStatus)();
  const horseDecisionLatency = (deps.horseDecisionLatency ?? horseDecisionLatencyHealth)();
  const longUptimeMemory = (deps.longUptimeMemory ?? longUptimeMemoryHealth)();
  const fullStatus = {
    ...snapshot,
    ...(horseJournal ? { horseJournal } : {}),
    ...(horseDiamondSpins ? { horseDiamondSpins } : {}),
    // Actual departure decisions only, with no seat identities or amounts.
    // A diagnostic count never changes dealer routing readiness.
    horsePlo5Departure: horsePlo5DepartureEvidence(),
    // The work schedule and days off being kept (owner 2026-11-12): counts
    // only, no identities. A diagnostic; never a routing verdict.
    horseWorkSchedule: horseWorkScheduleEvidence(),
    overlayCover: overlayCoverEvidence(),
    // Per-worker >100 ms starvation telemetry (5-minute rolling window, bounded O(1) memory).
    // Read-only diagnostic; never moves dealer routing readiness.
    ...(horseDecisionLatency ? { horseDecisionLatency } : {}),
    // Long-uptime RSS/heap baseline, peak, and delta tracker (bounded O(1) memory).
    // Read-only diagnostic; never moves dealer routing readiness.
    ...(longUptimeMemory ? { longUptimeMemory } : {}),
  };
  // One body for 200 and 503 (tests/a-degraded-engine-can-still-be-replaced):
  // the reduction depends only on who asked, never on the routing verdict.
  const status = opts.withoutSeatMix ? healthWithoutSeatMix(fullStatus) : fullStatus;
  sendJSON(res, dealerReady ? 200 : 503, status);
}

/**
 * WHAT A STRANGER IS NOT TOLD (review F4.10, 2026-12-08). `/health` is public
 * and unauthenticated, and its body said how many seats were people
 * (`humansSeatedTotal`, each table's `humans`) and how many horses each game
 * was allotted (`horseWorkSchedule`). At a quiet hour the fleet total is one
 * table's worth, which tells a seated player how many opponents are horses.
 * `/metrics` has dropped the same facts for a stranger since 2026-10-05.
 *
 * Only those fields go. Everything the release route, the drain gate and the
 * public liveness readers use (`status`, `liveness`, `releaseSha`,
 * `maintenance`, `handsInFlightTotal`, `stalledTableCount`, the liveness
 * summary) is untouched, and a caller on the host or with the internal key
 * still receives the whole body.
 */
const SEAT_MIX_HEALTH_KEYS = new Set(['humansSeatedTotal', 'humans', 'horseWorkSchedule']);

export function healthWithoutSeatMix(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || depth > 6) return value;
  if (Array.isArray(value)) return value.map((item) => healthWithoutSeatMix(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (SEAT_MIX_HEALTH_KEYS.has(key)) continue;
    out[key] = healthWithoutSeatMix(child, depth + 1);
  }
  return out;
}

/**
 * `GET /ws-metrics` — Phase 1.1 PR-2 observability.
 *
 * Public endpoint (no auth). Exposes counts only, no payloads. Used by
 * Prometheus + Grafana to track the authoritative WebSocket transport.
 */
export function handleWsMetrics(res: ServerResponse, deps: WsMetricsDeps): void {
  // 2026-08-23: the mux breakdown. Without it these two numbers cannot tell a
  // client holding four per-table sockets from one holding a single mux socket
  // with four subscriptions, which is the only thing the ca_ws_mux beta
  // changes — so the beta could never be soaked on evidence.
  const mux = deps.engineWs.muxStats?.() ?? {
    muxSockets: 0,
    singleSockets: 0,
    muxSubscriptions: 0,
    maxSubsOnOneSocket: 0,
  };
  const backpressure = deps.tableStateHub.backpressureStats?.() ?? {
    softDropped: 0,
    hardDropped: 0,
  };
  const hubMemory = deps.tableStateHub.memoryStats?.();
  sendJSON(res, 200, {
    totalSubscribers: deps.tableStateHub.totalSubscribers(),
    activeConnections: deps.engineWs.connectionCount(),
    connectionAccess: deps.engineWs.connectionAccessStats?.() ?? null,
    ...mux,
    ...backpressure,
    // 2026-08-24: channel transport visibility — see WsMetricsDeps.channelHub.
    channelSockets: deps.channelHub?.connectionCount() ?? 0,
    channelUsers: deps.channelHub?.userCount() ?? 0,
    lobbySubscribers: deps.channelHub?.lobbySubscriberCount() ?? 0,
    ...(hubMemory ? { hubMemory } : {}),
  });
}

/**
 * `GET /metrics` — Bible V8 §10.4: Prometheus text exposition format.
 *
 * Scraped by Prometheus → Grafana dashboards for engine observability.
 * NOT JSON — emits text/plain with the Prometheus exposition content-type.
 */
export function handleMetrics(
  res: ServerResponse,
  deps: HealthDeps,
  options: { withoutSeatMix?: boolean } = {}
): void {
  let body = deps.gameServer.getPrometheusMetrics();
  // ADDITIVE (#5): when ENGINE_METRICS is enabled, append the shared engine
  // registry's exposition text. Default OFF keeps the response byte-for-byte
  // identical to the pre-wiring behavior.
  if (ENGINE_METRICS_ENABLED) {
    /* Drop any family the always-on text already carries (2026-09-09). Some
       instruments moved to `alwaysOnRegistry` because an alert reads them,
       and the default registry still declares its own of the same name -
       emitting both would give Prometheus one metric name with two HELP/TYPE
       headers, which it rejects for the whole scrape. */
    const already = new Set(
      body
        .split('\n')
        .filter((l) => l.startsWith('# TYPE '))
        .map((l) => l.split(' ')[2])
    );
    const gated = metricsRegistry
      .renderPrometheus()
      .split('\n')
      .reduce<{ out: string[]; skip: boolean }>(
        (acc, line) => {
          if (line.startsWith('# HELP ') || line.startsWith('# TYPE ')) {
            acc.skip = already.has(line.split(' ')[2]);
          } else if (line && !line.startsWith('#')) {
            const name = line.split(/[{ ]/)[0];
            if (already.has(name)) acc.skip = true;
          }
          if (!acc.skip) acc.out.push(line);
          return acc;
        },
        { out: [], skip: false }
      ).out;
    body += '\n' + gated.join('\n');
  }
  /* Last, so it covers the always-on text and the gated registry alike. The
     on-box scrape never sets this and reads every family as before. */
  if (options.withoutSeatMix) body = withoutSeatMix(body);
  // Note: original index.ts does NOT attach CORS_HEADERS to /metrics — keep it
  // that way for byte-identical behavior. Prometheus scrapers don't need CORS.
  res.writeHead(200, {
    'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
  });
  res.end(body);
}
