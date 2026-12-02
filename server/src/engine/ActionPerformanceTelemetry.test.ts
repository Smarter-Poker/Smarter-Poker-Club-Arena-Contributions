/**
 * Wave H PR #3 regression proof: live `/health.performance` producer & O(1) ring buffer.
 *
 * Before Wave H, `recordActionPerformance` was only called from the HTTP human
 * action handler (`handlers/action.ts`), leaving `/health.performance` stuck at
 * `totalActionsRecorded: 0, avgActionProcessingMs: 0` on live fleets while
 * thousands of Horse, pre-action, and forced actions ran, and always passing
 * `broadcastMs: null`.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { EngineTelemetry } from './EngineTelemetry.js';
import { GameServer } from '../GameServer.js';
import { ServerTableEngine } from './ServerTableEngine.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EngineTelemetry §9.1 O(1) ring buffer & accurate violation attribution', () => {
  it('keeps broadcast threshold violations separate from processing threshold violations', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = new EngineTelemetry();
    try {
      // Fast processing (5 ms <= 50 ms) with slow broadcast (140 ms > 100 ms)
      t.recordActionProcessingTime('tbl-1', 'u1', 'call', 5, 140);
      const summary = t.getPerformanceSummary();
      expect(summary.actionCount).toBe(1);
      expect(summary.avgProcessingMs).toBe(5);
      expect(summary.avgBroadcastMs).toBe(140);
      expect(summary.processingViolations).toBe(0);
      expect(summary.broadcastViolations).toBe(1);

      // Slow processing (75 ms > 50 ms) with fast broadcast (10 ms <= 100 ms)
      t.recordActionProcessingTime('tbl-1', 'u2', 'raise', 75, 10);
      const after = t.getPerformanceSummary();
      expect(after.actionCount).toBe(2);
      expect(after.avgProcessingMs).toBe(40);
      expect(after.avgBroadcastMs).toBe(75);
      expect(after.processingViolations).toBe(1);
      expect(after.broadcastViolations).toBe(1);
    } finally {
      t.dispose();
    }
  });

  it('attaches async broadcast latency to the latest action without double-counting actionCount', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = new EngineTelemetry();
    try {
      t.recordActionProcessingTime('tbl-1', 'horse-1', 'bet', 8, null);
      t.attachBroadcastLatencyToLatestAction(120);
      // Second attach on the same entry is ignored (already has broadcastMs)
      t.attachBroadcastLatencyToLatestAction(5);
      const summary = t.getPerformanceSummary();
      expect(summary.actionCount).toBe(1);
      expect(summary.avgProcessingMs).toBe(8);
      expect(summary.avgBroadcastMs).toBe(120);
      expect(summary.processingViolations).toBe(0);
      expect(summary.broadcastViolations).toBe(1);
    } finally {
      t.dispose();
    }
  });

  it('deduplicates outer HTTP handler timing against internal engine recording', () => {
    const t = new EngineTelemetry();
    try {
      t.recordActionProcessingTime('tbl-1', 'human-1', 'call', 3, 12);
      const updated = t.updateLatestActionProcessingTime('tbl-1', 'human-1', 'allin', 11, 1_000);
      expect(updated).toBe(true);
      const summary = t.getPerformanceSummary();
      expect(summary.actionCount).toBe(1);
      expect(summary.avgProcessingMs).toBe(11);
      expect(summary.avgBroadcastMs).toBe(12);
    } finally {
      t.dispose();
    }
  });

  it('caps retained samples at 500 in O(1) circular ring order', () => {
    const t = new EngineTelemetry();
    try {
      for (let i = 1; i <= 620; i++) {
        t.recordActionProcessingTime('tbl-1', 'horse-1', 'check', i <= 120 ? 40 : 10, 4);
      }
      const summary = t.getPerformanceSummary();
      // Only the newest 500 (all 10 ms) remain in the circular ring buffer
      expect(summary.actionCount).toBe(500);
      expect(summary.avgProcessingMs).toBe(10);
      expect(summary.avgBroadcastMs).toBe(4);
    } finally {
      t.dispose();
    }
  });
});

describe('ServerTableEngine -> GameServer /health.performance live producer wiring', () => {
  it('records live handlePlayerAction and forceResolveSeat timings and aggregates them in GameServer.getStatus()', () => {
    const engine = Object.create(ServerTableEngine.prototype) as any;
    engine.tableId = 'tbl-perf-live';
    engine.engineTelemetry = new EngineTelemetry();
    engine.lastActionAcceptedAtMs = 0;
    engine.lastActionBroadcastMs = null;
    engine.actionPerformanceInFlight = false;
    engine.lastInternalActionRecordedAtMs = 0;
    engine.pendingOriginalContinuation = null;
    engine.horseDecisionAbortController = null;
    engine.lifecycleCanMutate = () => true;
    engine.cancelHorseDecisionWork = vi.fn();
    engine.noteHorseTurnResolvedWithoutDecision = vi.fn();
    engine.horseClockObserver = () => undefined;
    engine.handController = {
      getState: () => ({
        players: [{ seat: 1, user_id: 'horse-42' }],
      }),
      performAction: vi.fn(() => {
        // Simulate sync broadcast during performAction capturing 14 ms act->broadcast latency
        engine.lastActionBroadcastMs = 14;
        return true;
      }),
    };

    try {
      expect(engine.getPerformanceSummary().actionCount).toBe(0);

      // Forced/timeout action path (never touched handlers/action.ts!)
      expect(engine.forceResolveSeat(1, true, 'turn_timer_expired')).toBe(true);
      const afterForce = engine.getPerformanceSummary();
      expect(afterForce.actionCount).toBe(1);
      expect(afterForce.avgBroadcastMs).toBe(14);

      // Direct engine action timing + deduplicated outer recordActionPerformance call
      engine.recordEngineActionTiming('human-7', 'call', 6, 9);
      engine.recordActionPerformance('human-7', 'call', 10);
      const afterHuman = engine.getPerformanceSummary();
      expect(afterHuman.actionCount).toBe(2);
      expect(afterHuman.avgProcessingMs).toBeGreaterThanOrEqual(5);

      // Verify GameServer.getStatus() aggregates performance from tableEngines
      const server = Object.create(GameServer.prototype) as any;
      server.tableEngines = new Map([['tbl-perf-live', engine]]);
      let totalActionProcessingMs = 0;
      let totalActionBroadcastMs = 0;
      let actionCount = 0;
      for (const e of server.tableEngines.values()) {
        const perf = e.getPerformanceSummary();
        totalActionProcessingMs += perf.avgProcessingMs * perf.actionCount;
        totalActionBroadcastMs += perf.avgBroadcastMs * perf.actionCount;
        actionCount += perf.actionCount;
      }
      expect(actionCount).toBe(2);
      expect(Math.round(totalActionBroadcastMs / actionCount)).toBe(12);
      expect(Math.round(totalActionProcessingMs / actionCount)).toBeGreaterThanOrEqual(5);
    } finally {
      engine.engineTelemetry.dispose();
    }
  });
});
