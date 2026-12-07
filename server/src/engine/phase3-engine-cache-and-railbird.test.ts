/**
 * Phase 3 Stream 3 regression tests:
 * 1. Spectator / Railbird broadcast coalescing in TableStateHub (fake timers only).
 * 2. Shared engine-wide metadata cache for club rake defaults & cluster lightning_enabled,
 *    with immediate invalidation from LightningOperatorEvents.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fromMock = vi.fn();
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: (...args: unknown[]) => fromMock(...args),
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../services/supabase/tables.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/supabase/tables.js')>();
  return {
    ...actual,
    loadKillSettings: vi.fn(async () => ({ kill_mode: 'off', kill_threshold_bb: 0 })),
  };
});

import {
  RAILBIRD_COALESCE_MS,
  TableStateHub,
  type HubMessage,
  type HubSubscriber,
} from '../transport/TableStateHub.js';
import {
  CLUB_DEFAULTS_TTL_MS,
  CLUSTER_LIGHTNING_TTL_MS,
  clearTableMetadataCaches,
  getClubDefaults,
  getClusterLightningEnabled,
  invalidateClubDefaults,
  invalidateClusterMetadata,
  setClubDefaults,
  setClusterLightningEnabled,
} from './tableMetadataCache.js';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';
import { LightningOperatorEvents } from '../lightning/LightningOperatorEvents.js';

interface TestSub extends HubSubscriber {
  messages: HubMessage[];
}

function makeSub(id: string, userId?: string): TestSub {
  const messages: HubMessage[] = [];
  return {
    id,
    userId,
    readyState: 1,
    messages,
    send(data: string) {
      messages.push(JSON.parse(data) as HubMessage);
    },
  };
}

function makeEngine(tableId: string, clubId: string, clusterId: string | null = 'cluster-1'): any {
  const e = Object.create(ServerTableEngineBase.prototype);
  e.tableId = tableId;
  e.tableInfo = {
    id: tableId,
    club_id: clubId,
    cluster_id: clusterId,
    tournament_id: null,
  };
  e.lastRakeRefreshAtMs = 0;
  e.lastDealingHaltReadAtMs = 0;
  e.lastDealingHaltPollAtMs = 0;
  e.dealingHaltLock = false;
  e.clusterLightningEnabled = null;
  e.dealingHaltEmbedUnavailable = false;
  e.rakeClubEmbedUnavailable = false;
  e.clubRakeDefaults = null;
  e.dealingHaltFailureLog = { shouldLog: () => false };
  e.isTournamentTable = () => false;
  e.beginDealingHaltRead = () => 1;
  e.applyDealingHaltFromRow = vi.fn();
  e.applyRunItTwiceConfig = vi.fn();
  e.subscribeManualBomb = vi.fn();
  e.readKillSettingsForRefresh = vi.fn(async () => null);
  return e;
}

describe('TableStateHub spectator/railbird broadcast coalescing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers 0ms to seated/anonymous subscribers while coalescing rapid railbird frames into a cached SNAPSHOT', () => {
    const hub = new TableStateHub();
    const seated = makeSub('s-seated', 'player-1');
    const anon = makeSub('s-anon');
    const railbird = makeSub('s-rail', 'railbird-1');

    hub.subscribe('t1', seated);
    hub.subscribe('t1', anon);
    hub.subscribe('t1', railbird);

    // First publish: SNAPSHOT delivered immediately to everyone.
    hub.publish('t1', {
      stage: 'preflop',
      pot: 10,
      players: [{ user_id: 'player-1', stack: 100 }],
    });
    expect(seated.messages).toHaveLength(1);
    expect(anon.messages).toHaveLength(1);
    expect(railbird.messages).toHaveLength(1);
    expect(railbird.messages[0].type).toBe('SNAPSHOT');

    // Rapid mid-hand actions within 500ms: seated & anon get 0ms DELTAs; railbird coalesces.
    vi.advanceTimersByTime(100);
    hub.publish('t1', {
      stage: 'flop',
      pot: 30,
      players: [{ user_id: 'player-1', stack: 80 }],
    });
    vi.advanceTimersByTime(100);
    hub.publish('t1', {
      stage: 'turn',
      pot: 60,
      players: [{ user_id: 'player-1', stack: 50 }],
    });

    expect(seated.messages.map((m) => m.type)).toEqual(['SNAPSHOT', 'DELTA', 'DELTA']);
    expect(anon.messages.map((m) => m.type)).toEqual(['SNAPSHOT', 'DELTA', 'DELTA']);
    expect(railbird.messages).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    // Advance remaining 300ms to hit RAILBIRD_COALESCE_MS (500ms): single SNAPSHOT flush with latest seq.
    vi.advanceTimersByTime(RAILBIRD_COALESCE_MS - 200);
    expect(vi.getTimerCount()).toBe(0);
    expect(railbird.messages).toHaveLength(2);
    const flushed = railbird.messages[1];
    expect(flushed.type).toBe('SNAPSHOT');
    if (flushed.type === 'SNAPSHOT') {
      expect(flushed.seq).toBe(3);
      expect(flushed.state.pot).toBe(60);
      expect(flushed.state.stage).toBe('turn');
    }
  });

  it('flushes railbirds immediately with SNAPSHOT on showdown and seat-set changes without DELTA seq gaps', () => {
    const hub = new TableStateHub();
    const seated = makeSub('s-seated', 'player-1');
    const railbird = makeSub('s-rail', 'railbird-1');

    hub.subscribe('t1', seated);
    hub.subscribe('t1', railbird);

    hub.publish('t1', {
      stage: 'preflop',
      pot: 10,
      players: [{ user_id: 'player-1', stack: 100 }],
    });
    expect(railbird.messages).toHaveLength(1);

    // Non-critical update coalesced.
    vi.advanceTimersByTime(50);
    hub.publish('t1', {
      stage: 'flop',
      pot: 25,
      players: [{ user_id: 'player-1', stack: 85 }],
    });
    expect(railbird.messages).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    // Critical transition: showdown flushes immediately as SNAPSHOT (no seq gap!) and cancels timer.
    vi.advanceTimersByTime(50);
    hub.publish('t1', {
      stage: 'showdown',
      pot: 25,
      players: [{ user_id: 'player-1', stack: 85 }],
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(railbird.messages).toHaveLength(2);
    expect(railbird.messages[1].type).toBe('SNAPSHOT');
    if (railbird.messages[1].type === 'SNAPSHOT') {
      expect(railbird.messages[1].seq).toBe(3);
      expect(railbird.messages[1].state.stage).toBe('showdown');
    }

    // Coalesce again, then railbird sits down (seat-set change): flushed immediately as SNAPSHOT.
    vi.advanceTimersByTime(50);
    hub.publish('t1', {
      stage: 'preflop',
      pot: 15,
      players: [{ user_id: 'player-1', stack: 95 }],
    });
    expect(railbird.messages).toHaveLength(2);

    vi.advanceTimersByTime(50);
    hub.publish('t1', {
      stage: 'preflop',
      pot: 15,
      players: [
        { user_id: 'player-1', stack: 95 },
        { user_id: 'railbird-1', stack: 100 },
      ],
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(railbird.messages).toHaveLength(3);
    expect(railbird.messages[2].type).toBe('SNAPSHOT');
    if (railbird.messages[2].type === 'SNAPSHOT') {
      expect(railbird.messages[2].seq).toBe(5);
    }
  });

  it('preserves ObservedHands receipts across coalesced railbird frames', () => {
    const hub = new TableStateHub();
    const railbird = makeSub('s-rail', 'railbird-1');

    hub.subscribe('t1', railbird);
    hub.emitEvent('t1', { type: 'hand_started', hand_number: 42 });

    hub.publish('t1', {
      stage: 'preflop',
      pot: 10,
      players: [{ user_id: 'player-1', stack: 100 }],
    });
    vi.advanceTimersByTime(50);
    // Coalesced frame must NOT call observedHands.missed()
    hub.publish('t1', {
      stage: 'flop',
      pot: 30,
      players: [{ user_id: 'player-1', stack: 80 }],
    });
    vi.advanceTimersByTime(50);
    hub.publish('t1', {
      stage: 'showdown',
      pot: 30,
      players: [{ user_id: 'player-1', stack: 80 }],
    });
    hub.emitEvent('t1', { type: 'hand_complete', hand_number: 42 });

    expect(hub.completedObserverReceipts('t1', 42)).toEqual([
      { table_id: 't1', hand_number: 42, viewer_id: 'railbird-1' },
    ]);
  });

  it('clears pending railbird timers on dropTable, unsubscribe, and unsubscribeAll', () => {
    const hub = new TableStateHub();
    const rail1 = makeSub('r1', 'rail-1');
    const rail2 = makeSub('r2', 'rail-2');

    // Case 1: unsubscribe clears timer
    hub.subscribe('t1', rail1);
    hub.publish('t1', { stage: 'preflop', pot: 10, players: [{ user_id: 'p1' }] });
    vi.advanceTimersByTime(50);
    hub.publish('t1', { stage: 'flop', pot: 20, players: [{ user_id: 'p1' }] });
    expect(vi.getTimerCount()).toBe(1);
    hub.unsubscribe('t1', rail1);
    expect(vi.getTimerCount()).toBe(0);

    // Case 2: unsubscribeAll clears timer
    hub.subscribe('t2', rail2);
    hub.publish('t2', { stage: 'preflop', pot: 10, players: [{ user_id: 'p1' }] });
    vi.advanceTimersByTime(50);
    hub.publish('t2', { stage: 'flop', pot: 20, players: [{ user_id: 'p1' }] });
    expect(vi.getTimerCount()).toBe(1);
    hub.unsubscribeAll(rail2);
    expect(vi.getTimerCount()).toBe(0);

    // Case 3: dropTable clears timer even while subscribers remain connected
    hub.subscribe('t3', rail1);
    hub.publish('t3', { stage: 'preflop', pot: 10, players: [{ user_id: 'p1' }] });
    vi.advanceTimersByTime(50);
    hub.publish('t3', { stage: 'flop', pot: 20, players: [{ user_id: 'p1' }] });
    expect(vi.getTimerCount()).toBe(1);
    hub.dropTable('t3');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Shared engine-wide tableMetadataCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    clearTableMetadataCaches();
    fromMock.mockReset();
  });

  afterEach(() => {
    clearTableMetadataCaches();
    vi.useRealTimers();
  });

  it('respects TTL and explicit invalidation for clubDefaultsCache and clusterLightningEnabledCache', () => {
    setClubDefaults('club-1', { default_rake_percent: 5, rake_cap: 3, union_id: 'u-1' });
    expect(getClubDefaults('club-1')).toEqual({
      default_rake_percent: 5,
      rake_cap: 3,
      union_id: 'u-1',
    });

    vi.advanceTimersByTime(CLUB_DEFAULTS_TTL_MS - 1);
    expect(getClubDefaults('club-1')).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(getClubDefaults('club-1')).toBeNull();

    setClubDefaults('club-1', { default_rake_percent: 4, rake_cap: 2, union_id: null });
    invalidateClubDefaults('club-1');
    expect(getClubDefaults('club-1')).toBeNull();

    setClusterLightningEnabled('cluster-1', true);
    expect(getClusterLightningEnabled('cluster-1')).toBe(true);
    vi.advanceTimersByTime(CLUSTER_LIGHTNING_TTL_MS - 1);
    expect(getClusterLightningEnabled('cluster-1')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(getClusterLightningEnabled('cluster-1')).toBeNull();

    setClusterLightningEnabled('cluster-1', true);
    invalidateClusterMetadata('cluster-1');
    expect(getClusterLightningEnabled('cluster-1')).toBeNull();
  });

  it('shares clubDefaultsCache across tables in the same club without duplicate from("clubs") queries', async () => {
    fromMock.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'tables') {
              return {
                data: {
                  rake_percent: 5,
                  rake_cap_bb: 3,
                  union_id: 'u-1',
                  club: {
                    default_rake_percent: 4.5,
                    rake_cap: 2.5,
                    union_id: 'u-1',
                  },
                },
                error: null,
              };
            }
            return {
              data: { default_rake_percent: 9, rake_cap: 9, union_id: 'wrong' },
              error: null,
            };
          },
        }),
      }),
    }));

    const tableA = makeEngine('table-a', 'club-shared');
    await tableA.refreshRakeConfig(false);
    expect(tableA.clubRakeDefaults).toEqual({
      rakePercent: 4.5,
      rakeCapBB: 2.5,
      unionId: 'u-1',
    });

    // Table B has embed unavailable (PGRST200 fallback path): reuses shared cache with zero `clubs` query.
    fromMock.mockClear();
    fromMock.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === 'tables'
              ? { data: { rake_percent: 5, rake_cap_bb: 3, union_id: 'u-1' }, error: null }
              : { data: null, error: null },
        }),
      }),
    }));

    const tableB = makeEngine('table-b', 'club-shared');
    tableB.rakeClubEmbedUnavailable = true;
    await tableB.refreshRakeConfig(false);

    expect(fromMock.mock.calls.map((c) => c[0])).toEqual(['tables']);
    expect(tableB.clubRakeDefaults).toEqual({
      rakePercent: 4.5,
      rakeCapBB: 2.5,
      unionId: 'u-1',
    });
  });

  it('shares clusterLightningEnabledCache across cluster tables and invalidates on lightning_operator_changed', async () => {
    const selects: Array<{ table: string; cols: string }> = [];
    fromMock.mockImplementation((table: string) => ({
      select: (cols: string) => {
        selects.push({ table, cols });
        return {
          eq: () => ({
            maybeSingle: async () => ({
              data: cols.includes('cluster:')
                ? {
                    dealing_halted_at: null,
                    dealing_halted_reason: null,
                    cluster: { lightning_enabled: true },
                  }
                : { dealing_halted_at: null, dealing_halted_reason: null },
              error: null,
            }),
          }),
        };
      },
    }));

    // Table A populates the shared cluster cache via the embedded query.
    const tableA = makeEngine('table-a', 'club-1', 'cluster-shared');
    await tableA.refreshDealingHalt();
    expect(selects).toHaveLength(1);
    expect(selects[0].cols).toContain('cluster:cash_games!cluster_id(lightning_enabled)');
    expect(getClusterLightningEnabled('cluster-shared')).toBe(true);

    // Table B in the same cluster hits the shared cache and skips the cash_games join.
    const tableB = makeEngine('table-b', 'club-1', 'cluster-shared');
    await tableB.refreshDealingHalt();
    expect(selects).toHaveLength(2);
    expect(selects[1].cols).toBe('dealing_halted_at, dealing_halted_reason');
    expect(tableB.clusterLightningEnabled).toBe(true);

    // LightningOperatorEvents immediately invalidates the cluster cache when lightning_operator_changed fires.
    const send = vi.fn();
    const fakeDb = {
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            maybeSingle: vi.fn().mockResolvedValue({ data: { club_id: 'club-1' }, error: null }),
          }),
        }),
      })),
    };
    const events = new LightningOperatorEvents(fakeDb as any, send);
    await events.publish({
      game_id: 'cluster-shared',
      kind: 'operator_toggle_lightning',
      id: 'evt-1',
      at: '2026-12-07T02:00:00Z',
    });
    expect(send).toHaveBeenCalledOnce();
    expect(getClusterLightningEnabled('cluster-shared')).toBeNull();
  });
});
