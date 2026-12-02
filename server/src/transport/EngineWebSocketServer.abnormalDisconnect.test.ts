// Synthetic transport identities explicitly retain a live durable session.
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineWebSocketServer } from './EngineWebSocketServer.js';
import {
  __resetPlayerExperienceTelemetry,
  playerExperienceTelemetry,
} from '../observability/PlayerExperienceTelemetry.js';

type Handler = (...args: unknown[]) => void;

function fakeWs(opts: { throwOnSend?: boolean } = {}) {
  const handlers = new Map<string, Handler>();
  const sent: string[] = [];
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    send(data: string) {
      if (opts.throwOnSend) throw new Error('EPIPE');
      sent.push(data);
    },
    close: vi.fn(function (this: { readyState: number }) {
      this.readyState = 3;
    }),
    terminate: vi.fn(),
    on(event: string, cb: Handler) {
      handlers.set(event, cb);
    },
    emit(event: string, ...args: unknown[]) {
      handlers.get(event)?.(...args);
    },
  };
}

const TABLE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TABLE_ID = '22222222-2222-4222-8222-222222222222';

function buildServer() {
  const hub = { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() };
  const server = new EngineWebSocketServer({
    hub: hub as never,
    tableExists: () => true,
    verifyToken: async () => ({ userId: 'user-1' }),
    authorizeConnection: async () => ({
      allowed: true,
      reason: 'seated',
      clubId: null,
      banned: false,
      ipRestricted: false,
    }),
    onDisconnect: vi.fn(),
  } as never);
  (server as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
  return server;
}

describe('EngineWebSocketServer abnormal disconnect attribution', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));
    __resetPlayerExperienceTelemetry();
  });

  afterEach(() => {
    __resetPlayerExperienceTelemetry();
    vi.useRealTimers();
  });

  it('attributes heartbeat timeout (close code 1001) as abnormal in wsDisconnectRatePct', () => {
    const server = buildServer();
    const ws = fakeWs();
    const s = server as unknown as {
      onUpgraded: (...a: unknown[]) => void;
      heartbeatSweep: () => void;
      lastHeartbeatSweepAt: number;
    };
    s.onUpgraded(ws, {}, 'user-1', TABLE_ID);

    // Advance past HEARTBEAT_TIMEOUT_MS (60s) in fair sweep increments so schedulerDebtMs stays 0.
    s.lastHeartbeatSweepAt = Date.now();
    for (let i = 0; i < 3; i += 1) {
      vi.advanceTimersByTime(25_000);
      s.heartbeatSweep();
    }

    expect(ws.close).toHaveBeenCalledWith(1001, 'heartbeat timeout');
    const snap = playerExperienceTelemetry.snapshot(Date.now());
    expect(snap.samples.wsClosed).toBe(1);
    expect(snap.samples.wsAbnormalClosed).toBe(1);
    expect(snap.wsDisconnectRatePct).toBe(100);
  });

  it('attributes transport send failed (close code 1001) as abnormal in wsDisconnectRatePct', () => {
    const server = buildServer();
    const ws = fakeWs({ throwOnSend: true });
    const s = server as unknown as {
      onUpgraded: (...a: unknown[]) => void;
      connections: Map<unknown, unknown>;
      sendControl: (conn: unknown, msg: Record<string, unknown>) => boolean;
    };
    s.onUpgraded(ws, {}, 'user-1', TABLE_ID);
    const conn = s.connections.get(ws);

    expect(s.sendControl(conn, { type: 'PING', ts: Date.now() })).toBe(false);
    expect(ws.close).toHaveBeenCalledWith(1001, 'transport send failed');
    const snap = playerExperienceTelemetry.snapshot(Date.now());
    expect(snap.samples.wsClosed).toBe(1);
    expect(snap.samples.wsAbnormalClosed).toBe(1);
    expect(snap.wsDisconnectRatePct).toBe(100);
  });

  it('keeps intentional closeRoom (4404) and graceful shutdown drops non-abnormal', () => {
    const server = buildServer();
    const ws1 = fakeWs();
    const ws2 = fakeWs({ throwOnSend: true });
    const s = server as unknown as {
      onUpgraded: (...a: unknown[]) => void;
      connections: Map<unknown, unknown>;
      sendControl: (conn: unknown, msg: Record<string, unknown>) => boolean;
      closing: boolean;
    };
    s.onUpgraded(ws1, {}, 'user-1', TABLE_ID);
    s.onUpgraded(ws2, {}, 'user-2', OTHER_TABLE_ID);

    server.closeRoom(TABLE_ID, 'ended');
    s.closing = true;
    const conn2 = s.connections.get(ws2);
    s.sendControl(conn2, { type: 'PING', ts: Date.now() });

    const snap = playerExperienceTelemetry.snapshot(Date.now());
    expect(snap.samples.wsClosed).toBe(2);
    expect(snap.samples.wsAbnormalClosed).toBe(0);
    expect(snap.wsDisconnectRatePct).toBe(0);
  });
});
