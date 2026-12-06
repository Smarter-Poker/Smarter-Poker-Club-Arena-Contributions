// Synthetic transport identities explicitly retain a live durable session.
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auditInsert = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({ insert: auditInsert })),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/supabase/handFacts.js', () => ({
  captureAllInEquity: vi.fn(),
  captureRitEvent: vi.fn(),
}));

import jsonPatch from 'fast-json-patch';
import {
  CLOSE_BAD_REQUEST,
  CLOSE_ENGINE_HANDOFF,
  CLOSE_RATE_LIMITED,
  EngineWebSocketServer,
  type EngineWebSocketServerOptions,
} from './EngineWebSocketServer.js';
import { TableStateHub, type HubSubscriber } from './TableStateHub.js';

const { applyPatch } = jsonPatch;

const TABLE_1 = '11111111-1111-4111-8111-111111111111';
const allowed = {
  allowed: true,
  reason: 'club_member' as const,
  clubId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  banned: false,
  ipRestricted: false,
};

class FakeWs {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  handlers = new Map<string, (...args: unknown[]) => void>();
  close = vi.fn((_code?: number, _reason?: string) => {
    // Deliberately leave readyState = 2 (CLOSING) like a half-open peer to prove
    // retireConnection immediately cleans up and arms the terminate reaper.
    this.readyState = 2;
  });
  terminate = vi.fn(() => {
    this.readyState = 3;
    this.handlers.get('close')?.();
  });
  on(event: string, handler: (...args: unknown[]) => void) {
    this.handlers.set(event, handler);
  }
  send(data: string, complete?: (error?: Error) => void) {
    this.sent.push(data);
    complete?.();
  }
  receive(frame: unknown) {
    this.handlers.get('message')?.(Buffer.from(JSON.stringify(frame)));
  }
  receiveRaw(buf: Buffer) {
    this.handlers.get('message')?.(buf);
  }
  emitClose() {
    this.readyState = 3;
    this.handlers.get('close')?.();
  }
}

function makeSub(id: string) {
  const outbox: string[] = [];
  const sub: HubSubscriber & { outbox: string[]; _bufferedAmount: number } = {
    id,
    outbox,
    readyState: 1,
    _bufferedAmount: 0,
    get bufferedAmount() {
      return this._bufferedAmount;
    },
    send(data: string) {
      outbox.push(data);
    },
  };
  return sub;
}

interface ServerInternals {
  onUpgraded(ws: unknown, req: unknown, userId: string, tableId: string, ip: string | null): void;
  onUpgradedMux(ws: unknown, userId: string, ip: string | null): void;
  connections: Map<unknown, { subs?: Map<string, unknown> }>;
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe('Wave M — EngineWebSocketServer resource caps, validation, and cutover/reconnect resync', () => {
  let sockets: FakeWs[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
    sockets = [];
    auditInsert.mockClear();
  });

  afterEach(() => {
    for (const ws of sockets) ws.terminate();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(overrides: Partial<EngineWebSocketServerOptions> = {}) {
    const hub = new TableStateHub();
    const authorize = vi.fn(async () => allowed);
    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    const onResync = vi.fn();
    const onAlive = vi.fn();
    const server = new EngineWebSocketServer({
      hub,
      tableExists: () => true,
      authorizeConnection: authorize,
      onConnect,
      onDisconnect,
      onResync,
      onAlive,
      ...overrides,
    });
    const inner = server as unknown as ServerInternals;
    const openMux = (userId = 'hero') => {
      const ws = new FakeWs();
      sockets.push(ws);
      inner.onUpgradedMux(ws, userId, '198.51.100.1');
      return ws;
    };
    const openSingle = (tableId = TABLE_1, userId = 'hero') => {
      const ws = new FakeWs();
      sockets.push(ws);
      inner.onUpgraded(ws, {}, userId, tableId, '198.51.100.1');
      return ws;
    };
    return {
      server,
      inner,
      hub,
      authorize,
      onConnect,
      onDisconnect,
      onResync,
      onAlive,
      openMux,
      openSingle,
    };
  }

  it('rejects malformed or non-UUID mux SUBSCRIBE frames before authority lookup or map growth', async () => {
    const f = setup();
    const ws = f.openMux();

    for (const badId of ['', 'not-a-uuid', '../../admin', 'x'.repeat(200), 12345]) {
      ws.receive({ type: 'SUBSCRIBE', tableId: badId });
    }
    await flush();

    expect(f.authorize).not.toHaveBeenCalled();
    expect(f.hub.totalSubscribers()).toBe(0);
    expect(f.inner.connections.get(ws)?.subs?.size).toBe(0);
    const errors = ws.sent.map((raw) => JSON.parse(raw));
    expect(errors).toHaveLength(5);
    expect(errors.every((e) => e.type === 'ERROR' && e.code === 'INVALID_TABLE_ID')).toBe(true);
  });

  it('normalizes uppercase mux tableIds so mixed-case SUBSCRIBE/UNSUBSCRIBE/RESYNC are idempotent', async () => {
    const f = setup();
    f.hub.publish(TABLE_1, { pot: 42 });
    const ws = f.openMux();

    ws.receive({ type: 'SUBSCRIBE', tableId: TABLE_1.toUpperCase() });
    await flush();
    expect(f.authorize).toHaveBeenCalledTimes(1);
    expect(f.authorize).toHaveBeenCalledWith(TABLE_1, 'hero');
    expect(f.hub.subscriberCount(TABLE_1)).toBe(1);

    // Re-subscribing in lowercase is idempotent (no second authorize, refreshes onAlive + resync)
    f.onAlive.mockClear();
    f.onResync.mockClear();
    ws.receive({ type: 'SUBSCRIBE', tableId: TABLE_1 });
    await flush();
    expect(f.authorize).toHaveBeenCalledTimes(1);
    expect(f.hub.subscriberCount(TABLE_1)).toBe(1);
    expect(f.onAlive).toHaveBeenCalledWith(TABLE_1, 'hero');
    expect(f.onResync).toHaveBeenCalledWith(TABLE_1, 'hero');

    // Uppercase UNSUBSCRIBE tears down the normalized subscription cleanly
    ws.receive({ type: 'UNSUBSCRIBE', tableId: TABLE_1.toUpperCase() });
    expect(f.hub.subscriberCount(TABLE_1)).toBe(0);
    expect(f.onDisconnect).toHaveBeenCalledWith(TABLE_1, 'hero');
  });

  it.each(['single', 'mux'] as const)(
    'immediately retires %s sockets on rate-limit and oversized payload with terminate reaper',
    async (mode) => {
      const f = setup();
      f.hub.publish(TABLE_1, { pot: 10 });
      const ws = mode === 'mux' ? f.openMux() : f.openSingle(TABLE_1);
      if (mode === 'mux') ws.receive({ type: 'SUBSCRIBE', tableId: TABLE_1 });
      await flush();
      expect(f.hub.subscriberCount(TABLE_1)).toBe(1);

      // Exceed INBOUND_RATE_LIMIT (30 msgs/sec)
      for (let i = 0; i < 31; i++) ws.receive({ type: 'PONG', ts: i });
      expect(ws.close).toHaveBeenCalledWith(CLOSE_RATE_LIMITED, 'rate-limited');
      expect(f.server.connectionCount()).toBe(0);
      expect(f.hub.subscriberCount(TABLE_1)).toBe(0);
      expect(f.onDisconnect).toHaveBeenCalledWith(TABLE_1, 'hero');
      await vi.advanceTimersByTimeAsync(250);
      expect(ws.terminate).toHaveBeenCalledTimes(1);

      // Oversized payload (> 4 KiB) immediately retires too
      f.onDisconnect.mockClear();
      const ws2 = mode === 'mux' ? f.openMux() : f.openSingle(TABLE_1);
      if (mode === 'mux') ws2.receive({ type: 'SUBSCRIBE', tableId: TABLE_1 });
      await flush();
      ws2.receiveRaw(Buffer.alloc(4 * 1024 + 1, 'a'));
      expect(ws2.close).toHaveBeenCalledWith(CLOSE_BAD_REQUEST, 'payload too large');
      expect(f.server.connectionCount()).toBe(0);
      expect(f.hub.subscriberCount(TABLE_1)).toBe(0);
      expect(f.onDisconnect).toHaveBeenCalledWith(TABLE_1, 'hero');
      await vi.advanceTimersByTimeAsync(250);
      expect(ws2.terminate).toHaveBeenCalledTimes(1);
    }
  );

  it('mux UNSUBSCRIBE notifies disconnect only when no other settled socket carries that table, and pending closes never fire spurious disconnects', async () => {
    let finishPending!: (value: typeof allowed) => void;
    const authorize = vi
      .fn()
      .mockResolvedValueOnce(allowed)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishPending = resolve;
        })
      );
    const f = setup({ authorizeConnection: authorize });
    const ws1 = f.openMux('hero');
    const ws2 = f.openMux('hero');

    // ws1 settles on TABLE_1; ws2 has an unsettled pending SUBSCRIBE on TABLE_1
    ws1.receive({ type: 'SUBSCRIBE', tableId: TABLE_1 });
    await flush();
    ws2.receive({ type: 'SUBSCRIBE', tableId: TABLE_1 });
    await flush();

    // ws1 unsubscribes: ws2 is only pending (not settled), so onDisconnect MUST fire
    ws1.receive({ type: 'UNSUBSCRIBE', tableId: TABLE_1 });
    expect(f.onDisconnect).toHaveBeenCalledTimes(1);
    expect(f.onDisconnect).toHaveBeenCalledWith(TABLE_1, 'hero');

    // ws2 closes while still pending: must NOT emit a spurious second onDisconnect
    f.onDisconnect.mockClear();
    ws2.emitClose();
    expect(f.onDisconnect).not.toHaveBeenCalled();

    // Late resolution of ws2's cancelled check is ignored
    finishPending(allowed);
    await flush();
    expect(f.hub.subscriberCount(TABLE_1)).toBe(0);
  });

  it('refreshes stale server_time_ms on mid-hand reconnect/cutover snapshots without corrupting subsequent DELTA patches', async () => {
    const f = setup({
      onResync: (tableId, userId) => {
        f.hub.sendToUser(tableId, userId, { kind: 'hole_cards', cards: ['As', 'Kd'] });
        f.hub.sendToUser(tableId, userId, { kind: 'pre_action', action: 'check_fold' });
      },
    });
    const t0 = Date.now();
    const initialState = {
      pot: 100,
      stage: 'flop',
      current_player: 'hero',
      server_time_ms: t0,
      turn_start_time_ms: t0,
      turn_deadline_ms: t0 + 15_000,
      turn_duration_ms: 15_000,
    };
    const originalWs = f.openSingle(TABLE_1, 'hero');
    await flush();
    f.hub.publish(TABLE_1, initialState);

    // 10 seconds elapse mid-turn (only 5s left), then a rolling handoff closes with 1012
    vi.advanceTimersByTime(10_000);
    expect(f.server.closeTableForHandoff(TABLE_1)).toBe(1);
    expect(originalWs.close).toHaveBeenCalledWith(CLOSE_ENGINE_HANDOFF, 'engine_handoff');
    expect(f.hub.subscriberCount(TABLE_1)).toBe(0);

    // Player reconnects immediately on a fresh socket
    const reconnectedWs = f.openSingle(TABLE_1, 'hero');
    await flush();
    expect(f.hub.subscriberCount(TABLE_1)).toBe(1);

    const frames = reconnectedWs.sent.map((raw) => JSON.parse(raw));
    const snap = frames.find((m) => m.type === 'SNAPSHOT');
    expect(snap).toBeDefined();
    // Stale server_time_ms (t0) MUST be refreshed to current engine time (t0 + 10_000)
    expect(snap.state.server_time_ms).toBe(t0 + 10_000);
    // Authoritative deadline is untouched -> remaining time is exact (5_000 ms, not 15_000 ms)
    expect(snap.state.turn_deadline_ms - snap.state.server_time_ms).toBe(5_000);

    // Private hole cards and pre-action state are hydrated cleanly on reconnect
    const userEvents = frames.filter((m) => m.type === 'USER_EVENT').map((m) => m.payload);
    expect(userEvents).toEqual([
      { kind: 'hole_cards', cards: ['As', 'Kd'] },
      { kind: 'pre_action', action: 'check_fold' },
    ]);

    // Subsequent publish emits a valid RFC-6902 DELTA that applies cleanly onto the reconnected snapshot
    vi.advanceTimersByTime(2_000);
    const nextState = {
      ...initialState,
      pot: 250,
      server_time_ms: t0 + 12_000,
    };
    const beforeDelta = reconnectedWs.sent.length;
    f.hub.publish(TABLE_1, nextState);
    const delta = JSON.parse(reconnectedWs.sent[beforeDelta]);
    expect(delta.type).toBe('DELTA');
    const patched = applyPatch(structuredClone(snap.state), delta.patch).newDocument;
    expect(patched).toEqual(nextState);
  });

  it('refreshes server_time_ms on explicit RESYNC and prunes empty ghost rooms after dropTable + last unsubscribe', () => {
    const hub = new TableStateHub();
    const t0 = Date.now();
    const sub = makeSub('s1');
    hub.subscribe(TABLE_1, sub);
    hub.publish(TABLE_1, {
      pot: 50,
      server_time_ms: t0,
      turn_deadline_ms: t0 + 15_000,
    });
    sub.outbox.length = 0;

    vi.advanceTimersByTime(8_000);
    expect(hub.resync(TABLE_1, sub)).toBe(true);
    const resynced = JSON.parse(sub.outbox[0]);
    expect(resynced.type).toBe('SNAPSHOT');
    expect(resynced.state.server_time_ms).toBe(t0 + 8_000);
    expect(resynced.state.turn_deadline_ms - resynced.state.server_time_ms).toBe(7_000);

    // dropTable while subscriber is connected keeps the room alive; once the last subscriber
    // leaves the reset room, both rooms and eventSeqs are pruned cleanly.
    hub.emitEvent(TABLE_1, { type: 'hand_started', hand_number: 1 });
    hub.dropTable(TABLE_1);
    const internals = hub as unknown as {
      rooms: Map<string, unknown>;
      eventSeqs: Map<string, number>;
    };
    expect(internals.rooms.has(TABLE_1)).toBe(true);
    hub.unsubscribe(TABLE_1, sub);
    expect(internals.rooms.has(TABLE_1)).toBe(false);
    expect(internals.eventSeqs.has(TABLE_1)).toBe(false);
  });
});
