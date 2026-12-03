/**
 * Wave H PR #3 regression proof: live `/health.performance` producer & O(1) ring buffer.
 *
 * Before Wave H, `recordActionPerformance` was only called from the HTTP human
 * action handler (`handlers/action.ts`), leaving `/health.performance` stuck at
 * `totalActionsRecorded: 0, avgActionProcessingMs: 0` on live fleets while
 * thousands of Horse, pre-action, and forced actions ran, and always passing
 * `broadcastMs: null`.
 */
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineTelemetry, PERF_WARNING_COOLDOWN_MS } from './EngineTelemetry.js';
import { ServerTableEngine } from './ServerTableEngine.js';

beforeEach(() => {
  EngineTelemetry.__resetFleetCountersForTest();
});

afterEach(() => {
  vi.useRealTimers();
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

  it('rate-limits §9.1 PERF WARNING logs per table with 60s cooldown and logs suppressed count', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T06:00:00Z'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = new EngineTelemetry();
    try {
      // Burst of 5 violations on tbl-flood within 1 second -> only 1 console.warn
      for (let i = 0; i < 5; i++) {
        t.recordActionProcessingTime('tbl-flood', 'u1', 'call', 80, 150);
      }
      expect(warnSpy).toHaveBeenCalledTimes(1);
      // Violation counters still count every single violation
      const mid = t.getPerformanceSummary();
      expect(mid.processingViolations).toBe(5);
      expect(mid.broadcastViolations).toBe(5);

      // Different table has an independent cooldown
      t.recordActionProcessingTime('tbl-other', 'u2', 'raise', 90, null);
      expect(warnSpy).toHaveBeenCalledTimes(2);

      // Advance past 60s cooldown -> next warning on tbl-flood emits with suppressed=4
      vi.setSystemTime(Date.now() + PERF_WARNING_COOLDOWN_MS);
      t.recordActionProcessingTime('tbl-flood', 'u1', 'bet', 85, null);
      expect(warnSpy).toHaveBeenCalledTimes(3);
      expect(String(warnSpy.mock.calls[2]?.[0])).toContain('suppressed=4');
    } finally {
      t.dispose();
    }
  });

  it('weights avgBroadcastMs by broadcastCount (not actionCount) and banks monotonic fleet totals', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = new EngineTelemetry();
    const b = new EngineTelemetry();
    try {
      // Table A: 10 actions, only 1 has broadcastMs (100ms) -> broadcastCount=1, actionCount=10
      a.recordActionProcessingTime('tbl-a', 'u1', 'call', 10, 100);
      for (let i = 0; i < 9; i++) {
        a.recordActionProcessingTime('tbl-a', 'u1', 'check', 10, null);
      }
      // Table B: 1 action with broadcastMs (20ms) -> broadcastCount=1, actionCount=1
      b.recordActionProcessingTime('tbl-b', 'u2', 'fold', 20, 20);

      expect(a.getPerformanceSummary().broadcastCount).toBe(1);
      expect(b.getPerformanceSummary().broadcastCount).toBe(1);

      // True broadcast average across the 2 measured broadcasts is (100 + 20) / 2 = 60ms.
      // Weighting by actionCount would wrongly give (100*10 + 20*1) / 11 = 93ms!
      const fleetPerf = EngineTelemetry.aggregateFleetPerformance([a, b]);
      expect(fleetPerf.avgBroadcastMs).toBe(60);
      expect(fleetPerf.totalActionsRecorded).toBe(11);
      expect(fleetPerf.totalActionsRecorded).toBeGreaterThanOrEqual(
        fleetPerf.broadcastThresholdViolations
      );

      const prom = EngineTelemetry.renderFleetMetrics([a, b]);
      expect(prom).toContain('poker_broadcast_latency_ms 60');

      // Retiring & disposing Table A must NEVER drop banked totals or allow double-counting
      a.dispose();
      const afterClose = EngineTelemetry.aggregateFleetPerformance([b]);
      expect(afterClose.totalActionsRecorded).toBe(11);
      expect(afterClose.avgBroadcastMs).toBe(20);
      // Re-scanning disposed `a` with 0 local counters must NOT lower high-water marks
      const rescanDisposed = EngineTelemetry.aggregateFleetPerformance([a, b]);
      expect(rescanDisposed.totalActionsRecorded).toBe(11);
    } finally {
      a.dispose();
      b.dispose();
    }
  });

  it('deduplicates outer HTTP timing by monotonic actionTimingSeq across concurrent seats and >1s stalls', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T06:00:00Z'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = new EngineTelemetry();
    try {
      const seqA = t.recordActionProcessingTime('tbl-1', 'human-a', 'raise', 4, 8);
      // Concurrent seat acts while human-a awaits slow DB persistence (>1s)
      t.recordActionProcessingTime('tbl-1', 'horse-b', 'call', 6, 9);
      vi.setSystemTime(Date.now() + 2_500);

      expect(t.updateActionProcessingTimeBySeq(seqA, 'tbl-1', 'human-a', 35)).toBe(true);
      const summary = t.getPerformanceSummary();
      expect(summary.actionCount).toBe(2);
      expect(summary.totalActionsRecorded).toBe(2);
      // avgProcessingMs = round((35 + 6) / 2) = 21
      expect(summary.avgProcessingMs).toBe(21);
    } finally {
      t.dispose();
    }
  });
});

describe('ServerTableEngine -> GameServer /health.performance live producer wiring', () => {
  it('records live handlePlayerAction, forceResolveSeat, and foldLeaverNow timings with safe clock restoration', () => {
    const engine = Object.create(ServerTableEngine.prototype) as any;
    engine.tableId = 'tbl-perf-live';
    engine.engineTelemetry = new EngineTelemetry();
    engine.lastActionAcceptedAtMs = 0;
    engine.lastActionBroadcastMs = null;
    engine.actionPerformanceInFlight = false;
    engine.lastInternalActionRecordedAtMs = 0;
    engine.lastActionTimingSeq = null;
    engine.pendingOriginalContinuation = null;
    engine.horseDecisionAbortController = null;
    engine.leaveFoldControllers = new WeakMap();
    engine.preActionEngine = { setPreAction: vi.fn() };
    engine.lifecycleCanMutate = () => true;
    engine.cancelHorseDecisionWork = vi.fn();
    engine.noteHorseTurnResolvedWithoutDecision = vi.fn();
    engine.horseClockObserver = () => undefined;
    engine.handController = {
      getState: () => ({
        currentPlayerSeat: 1,
        players: [{ seat: 1, user_id: 'horse-42', is_folded: false, is_all_in: false }],
      }),
      performAction: vi.fn(() => {
        // Verify clock was armed before performAction ran
        expect(engine.lastActionAcceptedAtMs).toBeGreaterThan(0);
        // Simulate sync broadcast during performAction capturing 14 ms act->broadcast latency
        engine.lastActionBroadcastMs = 14;
        engine.lastActionAcceptedAtMs = 0;
        return true;
      }),
    };

    try {
      expect(engine.getPerformanceSummary().actionCount).toBe(0);

      // Forced/timeout action path (never touched handlers/action.ts!)
      expect(engine.forceResolveSeat(1, true, 'turn_timer_expired')).toBe(true);
      const afterForce = engine.getPerformanceSummary();
      expect(afterForce.actionCount).toBe(1);
      expect(afterForce.broadcastCount).toBe(1);
      expect(afterForce.avgBroadcastMs).toBe(14);
      expect(engine.lastActionBroadcastMs).toBeNull();

      // foldLeaverNow path in ServerTableEngineSeating.ts is also timed & clock-safe
      expect(engine.foldLeaverNow('horse-42')).toBe(false); // false = no longer live in hand (folded!)
      expect(engine.getPerformanceSummary().actionCount).toBe(2);

      // Rejected / throwing performAction restores prior lastActionAcceptedAtMs and clears lastActionBroadcastMs
      engine.lastActionAcceptedAtMs = 12345;
      engine.handController.performAction = vi.fn(() => {
        engine.lastActionBroadcastMs = 999;
        throw new Error('boom');
      });
      expect(() =>
        engine.runTimedPerformAction({
          userId: 'u-err',
          action: 'raise',
          run: () => engine.handController.performAction(),
        })
      ).toThrow('boom');
      expect(engine.lastActionAcceptedAtMs).toBe(12345);
      expect(engine.lastActionBroadcastMs).toBeNull();
      expect(engine.actionPerformanceInFlight).toBe(false);

      // Direct engine action timing + deduplicated outer recordActionPerformance call with seq
      const seq = engine.recordEngineActionTiming('human-7', 'call', 6, 9);
      engine.recordActionPerformance('human-7', 'call', 10, null, seq);
      const afterHuman = engine.getPerformanceSummary();
      expect(afterHuman.actionCount).toBe(3);
      expect(afterHuman.totalActionsRecorded).toBe(3);

      // Verify EngineTelemetry.aggregateFleetPerformance aggregates monotonically from tableEngines
      const fleet = EngineTelemetry.aggregateFleetPerformance([engine.telemetry]);
      expect(fleet.totalActionsRecorded).toBe(3);
      expect(fleet.avgBroadcastMs).toBe(12);
    } finally {
      engine.engineTelemetry.dispose();
    }
  });

  it('caches peekBrainWatchcounters and computeHorseUpgradeActivationManifest once per GameServer.getStatus() call', () => {
    const src = readFileSync(join(__dirname, '../GameServer.ts'), 'utf8');
    const start = src.indexOf('getStatus(');
    const end = src.indexOf('getPrometheusMetrics()', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body.match(/peekBrainWatchcounters\(/g)?.length).toBe(1);
    expect(body.match(/computeHorseUpgradeActivationManifest\(/g)?.length).toBe(1);
  });
});
