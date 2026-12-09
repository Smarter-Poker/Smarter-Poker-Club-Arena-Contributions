/**
 * Tests for the telemetry handlers (Phase U3.5).
 */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { handleHealth, handleWsMetrics, handleMetrics } from './health.js';
import { mockRes, parseJson } from './_testHelpers.js';
import type { HorseJournalHealth } from '../services/HorseDecisionJournal.js';
import {
  horsePlo5DepartureEvidence,
  recordHorsePlo5Departure,
} from '../services/HorsePlo5DepartureEvidence.js';
import { horseWorkScheduleEvidence } from '../services/HorseWorkSchedule.js';
import { overlayCoverEvidence } from '../services/horseOverlayCover.js';
import {
  horseDecisionLatencyHealth,
  recordHorseDecisionLatencySample,
  resetHorseDecisionLatencyForTest,
} from '../observability/HorseDecisionLatencyHealth.js';

describe('handleHealth', () => {
  // 2026-09-26: the default journal source reports every state, including
  // `disabled` when no journal directory is configured, so a body read through
  // the default carries the section. The routing verdict never reads it.
  beforeEach(() => {
    vi.stubEnv('HORSE_DECISION_JOURNAL_DIR', '');
    resetHorseDecisionLatencyForTest();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetHorseDecisionLatencyForTest();
  });
  const longUptimeMemoryShape = expect.objectContaining({
    uptimeHours: expect.any(Number),
    sampleCount: expect.any(Number),
    baselineRssMb: expect.any(Number),
    baselineHeapUsedMb: expect.any(Number),
    peakRssMb: expect.any(Number),
    peakHeapUsedMb: expect.any(Number),
    rssDeltaMb: expect.any(Number),
    heapDeltaMb: expect.any(Number),
  });
  const withDisabledJournal = (status: Record<string, unknown>) => ({
    ...status,
    horseJournal: expect.objectContaining({ mode: 'disabled', lastFailureReason: null }),
    horseDiamondSpins: expect.objectContaining({ active: false, spins: 0, errors: 0 }),
    horsePlo5Departure: horsePlo5DepartureEvidence(),
    horseWorkSchedule: horseWorkScheduleEvidence(),
    overlayCover: overlayCoverEvidence(),
    horseDecisionLatency: horseDecisionLatencyHealth(),
    longUptimeMemory: longUptimeMemoryShape,
  });
  function statusCodeFor(status: Record<string, unknown>): number {
    const { res, captured } = mockRes();
    const gameServer = {
      getStatus: vi.fn().mockReturnValue(status),
      getPrometheusMetrics: vi.fn().mockReturnValue(''),
    };
    handleHealth(res, { gameServer });
    expect(parseJson(captured)).toEqual(withDisabledJournal(status));
    return captured.statusCode ?? 0;
  }

  it('returns 200 only for a dealer-ready leader with its worker ready', () => {
    const { res, captured } = mockRes();
    const status = {
      running: true,
      uptime: 42,
      liveness: 'ok',
      status: 'ok',
      dealerPrerequisitesReady: true,
      liveHorseDecision: { phase: 'ready' },
    };
    const gameServer = {
      getStatus: vi.fn().mockReturnValue(status),
      getPrometheusMetrics: vi.fn().mockReturnValue(''),
    };
    handleHealth(res, { gameServer });
    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual(withDisabledJournal(status));
    expect(captured.headers?.['Content-Type']).toBe('application/json');
  });

  it('keeps Caddy off booting, workerless, standby and dead processes', () => {
    const ready = {
      liveness: 'ok',
      status: 'ok',
      dealerPrerequisitesReady: true,
      liveHorseDecision: { phase: 'ready' },
    };
    expect(statusCodeFor({ ...ready, dealerPrerequisitesReady: false })).toBe(503);
    expect(statusCodeFor({ ...ready, liveHorseDecision: { phase: 'starting' } })).toBe(503);
    expect(statusCodeFor({ ...ready, liveness: 'standby' })).toBe(503);
    expect(statusCodeFor({ ...ready, liveness: 'dead' })).toBe(503);
  });

  it('rejects an invalid scope before rendering any fleet state', () => {
    const { res, captured } = mockRes();
    const gameServer = { getStatus: vi.fn(), getPrometheusMetrics: () => '' };
    handleHealth(res, { gameServer }, new URLSearchParams('liveness_format=mtt'));
    expect(captured.statusCode).toBe(400);
    expect(parseJson(captured)).toEqual({ error: 'invalid_liveness_scope' });
    expect(gameServer.getStatus).not.toHaveBeenCalled();
  });

  it('carries the Horse journal section without letting it move the routing verdict', () => {
    // 2026-09-21: a journal whose catalog filled stopped capturing with nothing
    // on /health to say so. The section is the publisher's cached view; the
    // handler never waits on the journal worker and a failed journal is a
    // diagnostics gap, not a reason to route traffic away from a dealer.
    const { res, captured } = mockRes();
    const status = {
      liveness: 'ok',
      status: 'ok',
      dealerPrerequisitesReady: true,
      liveHorseDecision: { phase: 'ready' },
    };
    const horseJournal: HorseJournalHealth = {
      mode: 'paused',
      lastFailureReason: null,
      pausedReason: 'archive_catalog_capacity',
      pausedSince: '2026-09-25T19:34:05.000Z',
      failedSince: null,
      queued: 16,
      appliedMaxCatalogBytes: 6 * 1024 * 1024 * 1024,
      maxCatalogBytes: 6 * 1024 * 1024 * 1024,
      catalogBytes: 6 * 1024 * 1024 * 1024,
      segments: 500_000,
      maxSegments: 500_000,
      publishedSegments: 499_999,
      pendingSegments: 1,
      retiredSegments: 0,
      retiredRecords: 0,
      heldSegments: 0,
      heldBytes: 0,
      holdBudgetBytes: 4 * 1024 * 1024 * 1024,
      holdTrimmedSegments: 0,
      minRetentionMs: 108_000_000,
      retentionBreaches: 0,
      compressedBytes: 6_476_021_020,
      maxBytes: 8 * 1024 * 1024 * 1024,
      records: 7_000_000,
      maxRecords: 8_000_000,
      maxRowid: 7_000_000,
      statsAgeMs: 900,
      reportAgeMs: 400,
      capture: 'not running: paused since 2026-09-25T19:34:05.000Z at archive_catalog_capacity',
    };
    const gameServer = {
      getStatus: vi.fn().mockReturnValue(status),
      getPrometheusMetrics: () => '',
    };
    const journal = vi.fn().mockReturnValue(horseJournal);
    handleHealth(res, { gameServer, horseJournal: journal, horseDiamondSpins: () => null });
    expect(journal).toHaveBeenCalledTimes(1);
    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({
      ...status,
      horseJournal,
      horsePlo5Departure: horsePlo5DepartureEvidence(),
      horseWorkSchedule: horseWorkScheduleEvidence(),
      overlayCover: overlayCoverEvidence(),
      horseDecisionLatency: horseDecisionLatencyHealth(),
      longUptimeMemory: longUptimeMemoryShape,
    });
  });

  it('leaves the body untouched when the journal source answers null', () => {
    const { res, captured } = mockRes();
    const status = { liveness: 'standby', status: 'ok' };
    const gameServer = {
      getStatus: vi.fn().mockReturnValue(status),
      getPrometheusMetrics: () => '',
    };
    handleHealth(res, { gameServer, horseJournal: () => null, horseDiamondSpins: () => null });
    expect(captured.statusCode).toBe(503);
    expect(parseJson(captured)).toEqual({
      ...status,
      horsePlo5Departure: horsePlo5DepartureEvidence(),
      horseWorkSchedule: horseWorkScheduleEvidence(),
      overlayCover: overlayCoverEvidence(),
      horseDecisionLatency: horseDecisionLatencyHealth(),
      longUptimeMemory: longUptimeMemoryShape,
    });
    expect(parseJson(captured)).not.toHaveProperty('horseJournal');
  });

  it('carries the Diamond Spins figures without letting them move the routing verdict', () => {
    // 2026-10-19: the service that spins a horse's Diamonds into chips had no
    // reader but a start-up log line. Its figures ride on /health; a service
    // full of refusals is still a diagnostics question, never a reason to
    // route traffic away from a dealer.
    const { res, captured } = mockRes();
    const status = {
      liveness: 'ok',
      status: 'ok',
      dealerPrerequisitesReady: true,
      liveHorseDecision: { phase: 'ready' },
    };
    const horseDiamondSpins = {
      active: true,
      lastPassAt: '2026-10-19T22:00:05.000Z',
      lastRosterAt: '2026-10-19T22:00:00.000Z',
      cheapestGame: { bigBlind: 0.1, minBuyIn: 4, maxBuyIn: 20 },
      cannotBeSeated: 3,
      cannotSpinNoDiamonds: 1,
      inSession: 2,
      spins: 40,
      bonusesStarted: 6,
      moves: 9,
      cardsPicked: 2,
      refusals: { 'One Moment Between Spins': 1 },
      errors: 0,
    };
    const gameServer = {
      getStatus: vi.fn().mockReturnValue(status),
      getPrometheusMetrics: () => '',
    };
    handleHealth(res, {
      gameServer,
      horseJournal: () => null,
      horseDiamondSpins: () => horseDiamondSpins,
    });
    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({
      ...status,
      horseDiamondSpins,
      horsePlo5Departure: horsePlo5DepartureEvidence(),
      horseWorkSchedule: horseWorkScheduleEvidence(),
      overlayCover: overlayCoverEvidence(),
      horseDecisionLatency: horseDecisionLatencyHealth(),
      longUptimeMemory: longUptimeMemoryShape,
    });
  });

  it('publishes bounded immutable departure counts without private events or snapshot mutation', () => {
    const before = horsePlo5DepartureEvidence();
    recordHorsePlo5Departure('below_profit_floor');
    const after = horsePlo5DepartureEvidence();
    expect(after.counts.below_profit_floor).toBe(before.counts.below_profit_floor + 1);
    expect(before.counts.below_profit_floor).toBe(after.counts.below_profit_floor - 1);
    expect(Object.isFrozen(after)).toBe(true);
    expect(Object.isFrozen(after.counts)).toBe(true);
    expect(Object.keys(after).sort()).toEqual([
      'counts',
      'minimumBuyIn',
      'profitBuyIns',
      'requiredStackBuyIns',
    ]);
    expect(Object.keys(after.counts).sort()).toEqual([
      'below_profit_floor',
      'eligible',
      'in_hand',
      'unknown_investment',
      'unverified_roster',
    ]);
    const status = Object.freeze({
      liveness: 'ok',
      status: 'ok',
      dealerPrerequisitesReady: true,
      liveHorseDecision: { phase: 'ready' },
    });
    const { res, captured } = mockRes();
    handleHealth(res, {
      gameServer: { getStatus: () => status, getPrometheusMetrics: () => '' },
      horseJournal: () => null,
      horseDiamondSpins: () => null,
    });
    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({
      ...status,
      horsePlo5Departure: after,
      horseWorkSchedule: horseWorkScheduleEvidence(),
      overlayCover: overlayCoverEvidence(),
      horseDecisionLatency: horseDecisionLatencyHealth(),
      longUptimeMemory: longUptimeMemoryShape,
    });
    expect(status).not.toHaveProperty('horsePlo5Departure');
    expect(status).not.toHaveProperty('horseWorkSchedule');
  });

  it('publishes horseDecisionLatency breakdown and starvationAlert without moving routing readiness', () => {
    const now = Date.now();
    for (let i = 0; i < 98; i++) {
      recordHorseDecisionLatencySample({
        workerIndex: 0,
        variant: 'nlh',
        computeMs: 12,
        nowMs: now,
      });
    }
    for (let i = 0; i < 2; i++) {
      recordHorseDecisionLatencySample({
        workerIndex: 0,
        variant: 'nlh',
        computeMs: 145,
        transitions: [
          { node: 'reference', elapsedMs: 6 },
          { node: 'tournament_utility', elapsedMs: 132 },
        ],
        nowMs: now,
      });
    }
    const status = Object.freeze({
      liveness: 'ok',
      status: 'ok',
      dealerPrerequisitesReady: true,
      liveHorseDecision: { phase: 'ready' },
    });
    const { res, captured } = mockRes();
    handleHealth(res, {
      gameServer: { getStatus: () => status, getPrometheusMetrics: () => '' },
      horseJournal: () => null,
      horseDiamondSpins: () => null,
    });
    expect(captured.statusCode).toBe(200);
    const body = parseJson(captured) as Record<string, unknown>;
    expect(body.horseDecisionLatency).toEqual(
      expect.objectContaining({
        totalDecisions: 100,
        over100msCount: 2,
        over100msPct: 2,
        maxMs: 145,
        topHotNode: 'phase15_node_tournament_utility',
        starvationAlert: true,
        alertedVariants: ['nlh'],
      })
    );
    expect(status).not.toHaveProperty('horseDecisionLatency');
  });

  it('requests the scoped table snapshot without weakening dealer routing readiness', () => {
    const { res, captured } = mockRes();
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const status = { liveness: 'standby', tableLiveness: [] };
    const gameServer = {
      getStatus: vi.fn().mockReturnValue(status),
      getPrometheusMetrics: () => '',
    };
    handleHealth(res, { gameServer }, new URLSearchParams({ liveness_table_ids: id }));
    expect(gameServer.getStatus).toHaveBeenCalledTimes(1);
    expect(gameServer.getStatus).toHaveBeenCalledWith({ kind: 'tables', tableIds: [id] });
    expect(captured.statusCode).toBe(503);
    expect(parseJson(captured)).toEqual(withDisabledJournal(status));
  });
});

describe('handleWsMetrics', () => {
  it('returns 200 with transport counters and the mux breakdown', () => {
    const { res, captured } = mockRes();
    const tableStateHub = { totalSubscribers: vi.fn().mockReturnValue(12) };
    const engineWs = {
      connectionCount: vi.fn().mockReturnValue(7),
      connectionAccessStats: () => ({
        completed: 6,
        failed: 1,
        pending: 2,
        oldestPendingMs: 120,
        maxDurationMs: 1500,
        over1200Ms: 1,
      }),
      muxStats: vi.fn().mockReturnValue({
        muxSockets: 2,
        singleSockets: 5,
        muxSubscriptions: 6,
        maxSubsOnOneSocket: 4,
      }),
    };
    // 2026-08-24: channel transport + backpressure counters are new — the
    // wallet/tournament/club/lobby socket had zero metrics visibility, which
    // is how the 60s heartbeat kill loop ran unmeasured in production.
    (tableStateHub as Record<string, unknown>).backpressureStats = vi
      .fn()
      .mockReturnValue({ softDropped: 9, hardDropped: 1 });
    const channelHub = {
      connectionCount: vi.fn().mockReturnValue(3),
      userCount: vi.fn().mockReturnValue(2),
      lobbySubscriberCount: vi.fn().mockReturnValue(1),
    };
    handleWsMetrics(res, { tableStateHub, engineWs, channelHub });
    expect(captured.statusCode).toBe(200);
    // 2026-08-23: the mux fields are new. The two original counters cannot
    // tell a client holding four per-table sockets from one holding a single
    // mux socket with four subscriptions, which is the only thing the
    // ca_ws_mux beta changes -- so the beta could never be soaked on evidence.
    expect(parseJson(captured)).toEqual({
      totalSubscribers: 12,
      activeConnections: 7,
      connectionAccess: {
        completed: 6,
        failed: 1,
        pending: 2,
        oldestPendingMs: 120,
        maxDurationMs: 1500,
        over1200Ms: 1,
      },
      muxSockets: 2,
      singleSockets: 5,
      muxSubscriptions: 6,
      maxSubsOnOneSocket: 4,
      softDropped: 9,
      hardDropped: 1,
      channelSockets: 3,
      channelUsers: 2,
      lobbySubscribers: 1,
    });
  });

  it('still answers when the transport has no muxStats at all', () => {
    // WsMetricsDeps keeps muxStats optional so the structural typing stays
    // minimal, per this handler's design note. A transport without it must
    // report zeroes, never crash the endpoint Prometheus scrapes.
    const { res, captured } = mockRes();
    const tableStateHub = { totalSubscribers: vi.fn().mockReturnValue(1) };
    const engineWs = { connectionCount: vi.fn().mockReturnValue(1) };
    handleWsMetrics(res, { tableStateHub, engineWs });
    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({
      totalSubscribers: 1,
      activeConnections: 1,
      connectionAccess: null,
      muxSockets: 0,
      singleSockets: 0,
      muxSubscriptions: 0,
      maxSubsOnOneSocket: 0,
      softDropped: 0,
      hardDropped: 0,
      channelSockets: 0,
      channelUsers: 0,
      lobbySubscribers: 0,
    });
  });

  it('includes hubMemory when tableStateHub exposes memoryStats()', () => {
    const { res, captured } = mockRes();
    const hubMemory = {
      rooms: 4,
      emptyZombieRooms: 0,
      eventSeqs: 4,
      projections: 1,
      retainedTables: 0,
      observedActive: 2,
      observedFinished: 1,
      pendingRailbirdFlushes: 1,
    };
    const tableStateHub = {
      totalSubscribers: vi.fn().mockReturnValue(6),
      memoryStats: vi.fn().mockReturnValue(hubMemory),
    };
    const engineWs = { connectionCount: vi.fn().mockReturnValue(3) };
    handleWsMetrics(res, { tableStateHub, engineWs });
    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual(
      expect.objectContaining({
        totalSubscribers: 6,
        activeConnections: 3,
        hubMemory,
      })
    );
  });
});

describe('handleMetrics', () => {
  it('returns 200 with Prometheus text content-type (NO CORS headers)', () => {
    const { res, captured } = mockRes();
    const body = '# HELP poker_engine_hand_tick_duration_seconds ...';
    const gameServer = {
      getStatus: vi.fn(),
      getPrometheusMetrics: vi.fn().mockReturnValue(body),
    };
    handleMetrics(res, { gameServer });
    expect(captured.statusCode).toBe(200);
    expect(captured.body).toBe(body);
    // Bible V8 §10.4 — Prometheus exposition format, no CORS.
    expect(captured.headers?.['Content-Type']).toBe('text/plain; version=0.0.4; charset=utf-8');
    expect(captured.headers).not.toHaveProperty('Access-Control-Allow-Origin');
  });
});

describe('what /health tells a stranger (review F4.10)', () => {
  const body = () => ({
    status: 'ok',
    liveness: 'ok',
    dealerPrerequisitesReady: true,
    liveHorseDecision: { phase: 'ready' },
    releaseSha: 'a'.repeat(40),
    humansSeatedTotal: 3,
    handsInFlightTotal: 5,
    stalledTableCount: 1,
    maintenance: { phase: 'idle', readyForRestart: false },
    stalledTables: [{ tableId: 't1', humans: 2, dealable: 6, msSinceProgress: 9 }],
    tableLivenessSummary: { tables: 4 },
  });
  const run = (withoutSeatMix: boolean) => {
    const { res, captured } = mockRes();
    handleHealth(
      res,
      {
        gameServer: { getStatus: () => body() } as never,
        horseJournal: () => null,
        horseDiamondSpins: () => null,
      },
      new URLSearchParams(),
      { withoutSeatMix }
    );
    return { captured, json: parseJson(captured) as Record<string, any>, text: captured.body! };
  };

  it('does not say how many seats are people, or how many horses a game is allotted', () => {
    const { json, text, captured } = run(true);
    expect(captured.statusCode).toBe(200);
    expect(json).not.toHaveProperty('humansSeatedTotal');
    expect(json).not.toHaveProperty('horseWorkSchedule');
    expect(json.stalledTables[0]).not.toHaveProperty('humans');
    expect(text).not.toMatch(/"humans/);
  });

  it('still gives a stranger every field the release route and the drain gate read', () => {
    const { json } = run(true);
    expect(json).toMatchObject({
      status: 'ok',
      liveness: 'ok',
      releaseSha: 'a'.repeat(40),
      handsInFlightTotal: 5,
      stalledTableCount: 1,
      maintenance: { phase: 'idle', readyForRestart: false },
      tableLivenessSummary: { tables: 4 },
    });
    expect(json.stalledTables[0]).toMatchObject({ tableId: 't1', dealable: 6 });
  });

  it('gives a caller on the host the whole body, as before', () => {
    const { json } = run(false);
    expect(json.humansSeatedTotal).toBe(3);
    expect(json.stalledTables[0].humans).toBe(2);
    expect(json).toHaveProperty('horseWorkSchedule');
  });
});
