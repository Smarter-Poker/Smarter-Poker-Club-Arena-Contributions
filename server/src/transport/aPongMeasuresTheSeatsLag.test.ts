// Synthetic transport identities explicitly retain a live durable session.
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
/**
 * A PONG MEASURES THE SEAT'S LAG (2026-12-06).
 *
 * The engine sends PING { ts } on its own clock. A PONG that echoes the exact
 * ts the server is still waiting on is a round trip the SERVER measured; any
 * other ts (stale, invented, repeated) is ignored. The sample goes to the
 * engine as onLatency, which gives a slow seat its lag back as clock time
 * (server/src/engine/seatLatency.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const rpc = vi.hoisted(() => vi.fn());

// Unit test: no network, no error reporting. The supabase client module initializes
// @error-reporting/node at import time; mock it before importing the server class.
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc,
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
    },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { EngineWebSocketServer } from './EngineWebSocketServer.js';

type Handler = (...args: unknown[]) => void;

function makeFakeWs() {
  const handlers = new Map<string, Handler>();
  const sent: string[] = [];
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    send(data: string) {
      sent.push(data);
    },
    close: vi.fn(),
    on(event: string, cb: Handler) {
      handlers.set(event, cb);
    },
    emitMessage(obj: unknown) {
      handlers.get('message')?.(Buffer.from(JSON.stringify(obj)));
    },
    emitClose() {
      handlers.get('close')?.();
    },
  };
}

function makeHub() {
  return {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    resync: vi.fn(),
  };
}

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';

function makeServer(overrides: Partial<Record<string, unknown>> = {}) {
  const hub = makeHub();
  const server = new EngineWebSocketServer({
    hub: hub as never,
    tableExists: (id: string) => id === T1 || id === T2,
    verifyToken: async () => ({ userId: 'user-1' }),
    authorizeConnection: async () => ({
      allowed: true,
      reason: 'club_member',
      clubId: 'club-1',
      banned: false,
      ipRestricted: false,
    }),
    ...overrides,
  } as never);
  (server as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
  return { server, hub };
}

function pingsSent(ws: { sent: string[] }): number[] {
  return ws.sent
    .map((raw) => {
      try {
        return JSON.parse(raw) as { type?: string; ts?: number };
      } catch {
        return {};
      }
    })
    .filter((m) => m.type === 'PING' && typeof m.ts === 'number')
    .map((m) => m.ts as number);
}

describe("a PONG measures the seat's lag on the server's own clock", () => {
  let now = 1_800_000_000_000;
  beforeEach(() => {
    now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('single-table path: the answer to the outstanding PING reports one round trip', () => {
    const onLatency = vi.fn();
    const { server } = makeServer({ onLatency });
    const ws = makeFakeWs();
    (server as unknown as { onUpgraded: Handler }).onUpgraded(ws, {}, 'user-1', T1, '1.2.3.4');
    (server as unknown as { heartbeatSweep: () => void }).heartbeatSweep();
    const [ts] = pingsSent(ws);
    expect(typeof ts).toBe('number');
    now += 6_400;
    ws.emitMessage({ type: 'PONG', ts });
    expect(onLatency).toHaveBeenCalledTimes(1);
    expect(onLatency).toHaveBeenLastCalledWith(T1, 'user-1', 6_400);
    // The same PONG again is not a second sample.
    ws.emitMessage({ type: 'PONG', ts });
    expect(onLatency).toHaveBeenCalledTimes(1);
  });

  it('a PONG carrying a ts the server never sent is not a measurement', () => {
    const onLatency = vi.fn();
    const { server } = makeServer({ onLatency });
    const ws = makeFakeWs();
    (server as unknown as { onUpgraded: Handler }).onUpgraded(ws, {}, 'user-1', T1, '1.2.3.4');
    (server as unknown as { heartbeatSweep: () => void }).heartbeatSweep();
    now += 500;
    ws.emitMessage({ type: 'PONG', ts: 1 });
    ws.emitMessage({ type: 'PONG' });
    expect(onLatency).not.toHaveBeenCalled();
  });

  it('mux path: one measured round trip reports every admitted table', async () => {
    const onLatency = vi.fn();
    const { server } = makeServer({ onLatency });
    const ws = makeFakeWs();
    (server as unknown as { onUpgradedMux: Handler }).onUpgradedMux(ws, 'user-1', '1.2.3.4');
    ws.emitMessage({ type: 'SUBSCRIBE', tableId: T1 });
    ws.emitMessage({ type: 'SUBSCRIBE', tableId: T2 });
    await new Promise((r) => setTimeout(r, 0));
    (server as unknown as { heartbeatSweep: () => void }).heartbeatSweep();
    const [ts] = pingsSent(ws);
    now += 3_000;
    ws.emitMessage({ type: 'PONG', ts });
    expect(onLatency.mock.calls.map((c) => c[0]).sort()).toEqual([T1, T2].sort());
    expect(onLatency.mock.calls.every((c) => c[2] === 3_000)).toBe(true);
  });

  it('an engine that throws never takes the socket down', () => {
    const { server } = makeServer({
      onLatency: () => {
        throw new Error('boom');
      },
    });
    const ws = makeFakeWs();
    (server as unknown as { onUpgraded: Handler }).onUpgraded(ws, {}, 'user-1', T1, '1.2.3.4');
    (server as unknown as { heartbeatSweep: () => void }).heartbeatSweep();
    const [ts] = pingsSent(ws);
    expect(() => ws.emitMessage({ type: 'PONG', ts })).not.toThrow();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('index.ts hands each sample to the table engine', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const index = readFileSync(fileURLToPath(new URL('../index.ts', import.meta.url)), 'utf8');
    const i = index.indexOf('onLatency: (tableId, userId, rttMs) => {');
    expect(i).toBeGreaterThan(-1);
    expect(index.slice(i, index.indexOf('},', i))).toContain(
      'gameServer.getTableEngine(tableId)?.recordSeatLatency(userId, rttMs)'
    );
  });
});
