/**
 * Phase 4 Stream 3 regression tests:
 * 1. TableStateHub zombie room, eventSeqs, ObservedHands, and inactive projections cleanup;
 *    zero-subscriber broadcast() stringify skip; identical publish() fast-path;
 *    cached SNAPSHOT payload reuse; and read-only memoryStats().
 * 2. ServerTableEngine clearing seatArrivalExpiryTimer on stop().
 * 3. LongUptimeMemoryTelemetry bounded O(1) baseline, peak, delta, and uptime tracking.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RAILBIRD_COALESCE_MS,
  TableStateHub,
  type HubSubscriber,
} from '../transport/TableStateHub.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { ServerTableEngineHandEvents } from './ServerTableEngineHandEvents.js';
import { LongUptimeMemoryTelemetry } from '../observability/LongUptimeMemoryTelemetry.js';

interface TestSub extends HubSubscriber {
  outbox: string[];
  readyState: number;
  bufferedAmount: number;
  evicted: boolean;
}

function makeSub(id: string, userId?: string): TestSub {
  const outbox: string[] = [];
  const sub: TestSub = {
    id,
    userId,
    readyState: 1,
    bufferedAmount: 0,
    evicted: false,
    outbox,
    send(data: string) {
      outbox.push(data);
    },
    evict() {
      sub.evicted = true;
    },
  };
  return sub;
}

describe('Phase 4 Stream 3 — TableStateHub memory hygiene & broadcast efficiency', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prunes zombie empty rooms, eventSeqs, and observedHands on unsubscribe, unsubscribeAll, and canSend eviction', () => {
    const hub = new TableStateHub();

    // Case 1: subscribe -> emitEvent (creates eventSeqs + observedHands) -> unsubscribe (never published)
    const s1 = makeSub('s1', 'u1');
    hub.subscribe('t-unsub', s1);
    hub.emitEvent('t-unsub', { type: 'hand_started', hand_number: 1 });
    expect(hub.memoryStats()).toEqual(
      expect.objectContaining({
        rooms: 1,
        emptyZombieRooms: 0,
        eventSeqs: 1,
        observedActive: 1,
      })
    );
    hub.unsubscribe('t-unsub', s1);
    expect(hub.memoryStats()).toEqual(
      expect.objectContaining({
        rooms: 0,
        emptyZombieRooms: 0,
        eventSeqs: 0,
        observedActive: 0,
        observedFinished: 0,
      })
    );

    // Case 2: subscribe -> dropTable (resets snapshot/seq, keeps sub) -> unsubscribeAll
    const s2 = makeSub('s2', 'u2');
    hub.subscribe('t-drop', s2);
    hub.publish('t-drop', { pot: 50 });
    hub.dropTable('t-drop');
    expect(hub.subscriberCount('t-drop')).toBe(1);
    hub.unsubscribeAll(s2);
    expect(hub.memoryStats().rooms).toBe(0);
    expect(hub.memoryStats().eventSeqs).toBe(0);

    // Case 3: canSend eviction on closed socket prunes empty reset room
    const s3 = makeSub('s3', 'u3');
    hub.subscribe('t-evict', s3);
    s3.readyState = 3; // CLOSED
    hub.emitEvent('t-evict', { type: 'ping' });
    expect(hub.memoryStats().rooms).toBe(0);
    expect(hub.memoryStats().eventSeqs).toBe(0);
  });

  it('preserves lastSnapshot when viewers leave temporarily on a live published table', () => {
    const hub = new TableStateHub();
    const s1 = makeSub('s1', 'u1');
    hub.subscribe('t-live', s1);
    hub.publish('t-live', { pot: 100 });
    hub.unsubscribe('t-live', s1);

    // Room is retained because lastSnapshot is non-null (late joiner still gets SNAPSHOT)
    expect(hub.hasSnapshot('t-live')).toBe(true);
    expect(hub.memoryStats().rooms).toBe(1);
    expect(hub.memoryStats().emptyZombieRooms).toBe(0);

    const late = makeSub('late', 'u2');
    hub.subscribe('t-live', late);
    expect(late.outbox).toHaveLength(1);
    expect(JSON.parse(late.outbox[0])).toEqual({
      type: 'SNAPSHOT',
      tableId: 't-live',
      seq: 1,
      state: { pot: 100 },
    });
  });

  it('prunes inactive projections in dropTable while keeping active projections', () => {
    const hub = new TableStateHub();
    let isActive = true;
    const owner = {};
    hub.claimPublicProjection('t-proj', owner, () => isActive);
    expect(hub.memoryStats().projections).toBe(1);

    // Active projection survives dropTable
    hub.dropTable('t-proj');
    expect(hub.memoryStats().projections).toBe(1);

    // Inactive projection is pruned by dropTable even when no room exists
    isActive = false;
    hub.dropTable('t-proj');
    expect(hub.memoryStats().projections).toBe(0);
  });

  it('skips JSON.stringify in broadcast() when a room has zero subscribers', () => {
    const hub = new TableStateHub();
    // Create a room with lastSnapshot so emitEvent reaches broadcast() with 0 subscribers
    hub.publish('t-unwatched', { pot: 10 });
    expect(hub.subscriberCount('t-unwatched')).toBe(0);

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    hub.emitEvent('t-unwatched', { type: 'turn_change', seat: 1 });
    expect(stringifySpy).not.toHaveBeenCalled();
  });

  it('fast-paths identical publish() without advancing seq or broadcasting, and reuses cached SNAPSHOT string', () => {
    const hub = new TableStateHub();
    const s1 = makeSub('s1', 'u1');
    hub.subscribe('t-fast', s1);

    const seq1 = hub.publish('t-fast', { pot: 25, stage: 'flop', board: ['As', 'Kd', '7c'] });
    expect(seq1).toBe(1);
    expect(s1.outbox).toHaveLength(1);

    // Identical publish: seq does not advance, no DELTA sent, no JSON.stringify called
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const seq2 = hub.publish('t-fast', { pot: 25, stage: 'flop', board: ['As', 'Kd', '7c'] });
    expect(seq2).toBe(1);
    expect(s1.outbox).toHaveLength(1);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Late joiner and resync reuse the cached SNAPSHOT string (0 extra JSON.stringify calls)
    const s2 = makeSub('s2', 'u2');
    hub.subscribe('t-fast', s2);
    hub.resync('t-fast', s2);
    expect(s2.outbox).toHaveLength(2);
    expect(s2.outbox[0]).toBe(s1.outbox[0]);
    expect(s2.outbox[1]).toBe(s1.outbox[0]);
    expect(stringifySpy).not.toHaveBeenCalled();
  });

  it('reports pendingRailbirdFlushes in memoryStats()', () => {
    const hub = new TableStateHub();
    const seated = makeSub('seated', 'p1');
    const railbird = makeSub('rail', 'r1');
    hub.subscribe('t-rail', seated);
    hub.subscribe('t-rail', railbird);

    hub.publish('t-rail', {
      stage: 'preflop',
      pot: 10,
      players: [{ user_id: 'p1', stack: 100 }],
    });
    vi.advanceTimersByTime(50);
    hub.publish('t-rail', {
      stage: 'flop',
      pot: 30,
      players: [{ user_id: 'p1', stack: 80 }],
    });

    expect(hub.memoryStats().pendingRailbirdFlushes).toBe(1);
    vi.advanceTimersByTime(RAILBIRD_COALESCE_MS);
    expect(hub.memoryStats().pendingRailbirdFlushes).toBe(0);
  });
});

describe('Phase 4 Stream 3 — ServerTableEngine seatArrivalExpiryTimer cleanup on stop()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('clears seatArrivalExpiryTimer and nulls it before super.stop()', async () => {
    const superStopSpy = vi
      .spyOn(ServerTableEngineHandEvents.prototype, 'stop')
      .mockResolvedValue(undefined);
    const engine = Object.create(ServerTableEngine.prototype) as any;
    let fired = false;
    engine.seatArrivalExpiryTimer = setTimeout(() => {
      fired = true;
    }, 30_000);

    expect(vi.getTimerCount()).toBe(1);
    await engine.stop();

    expect(engine.seatArrivalExpiryTimer).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(superStopSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    expect(fired).toBe(false);
  });
});

describe('Phase 4 Stream 3 — LongUptimeMemoryTelemetry', () => {
  it('tracks boot baseline, peaks, deltas, sampleCount, and uptimeHours in O(1)', () => {
    let nowMs = 1_700_000_000_000;
    const MB = 1024 * 1024;
    let mem = {
      rss: 200 * MB,
      heapUsed: 100 * MB,
      heapTotal: 150 * MB,
      external: 10 * MB,
    };

    const telemetry = new LongUptimeMemoryTelemetry({
      now: () => nowMs,
      readMemory: () => mem,
    });

    const boot = telemetry.snapshot();
    expect(boot).toEqual({
      bootAtMs: 1_700_000_000_000,
      sampledAtMs: 1_700_000_000_000,
      uptimeHours: 0,
      sampleCount: 1,
      baselineRssMb: 200,
      baselineHeapUsedMb: 100,
      currentRssMb: 200,
      currentHeapUsedMb: 100,
      currentHeapTotalMb: 150,
      currentExternalMb: 10,
      peakRssMb: 200,
      peakHeapUsedMb: 100,
      rssDeltaMb: 0,
      heapDeltaMb: 0,
    });
    expect(Object.isFrozen(boot)).toBe(true);

    // 2.5 hours later, memory peaks
    nowMs += 2.5 * 3_600_000;
    mem = {
      rss: 325.5 * MB,
      heapUsed: 180.25 * MB,
      heapTotal: 220 * MB,
      external: 15 * MB,
    };
    const peak = telemetry.sample();
    expect(peak.uptimeHours).toBe(2.5);
    expect(peak.sampleCount).toBe(2);
    expect(peak.peakRssMb).toBe(325.5);
    expect(peak.peakHeapUsedMb).toBe(180.25);
    expect(peak.rssDeltaMb).toBe(125.5);
    expect(peak.heapDeltaMb).toBe(80.25);

    // 1.5 hours later, GC reclaims heap — peaks remain high, deltas reflect current - baseline
    nowMs += 1.5 * 3_600_000;
    mem = {
      rss: 250 * MB,
      heapUsed: 110 * MB,
      heapTotal: 160 * MB,
      external: 12 * MB,
    };
    const afterGc = telemetry.sample();
    expect(afterGc.uptimeHours).toBe(4);
    expect(afterGc.sampleCount).toBe(3);
    expect(afterGc.baselineRssMb).toBe(200);
    expect(afterGc.baselineHeapUsedMb).toBe(100);
    expect(afterGc.currentRssMb).toBe(250);
    expect(afterGc.currentHeapUsedMb).toBe(110);
    expect(afterGc.peakRssMb).toBe(325.5);
    expect(afterGc.peakHeapUsedMb).toBe(180.25);
    expect(afterGc.rssDeltaMb).toBe(50);
    expect(afterGc.heapDeltaMb).toBe(10);
  });
});
