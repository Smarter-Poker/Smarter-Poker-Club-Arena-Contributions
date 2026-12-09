/**
 * Review F4.8 (2026-12-08): the periodic re-auth also re-asks the viewer gate,
 * so a subscription that was allowed when it opened ends once club access is
 * withdrawn. The sweep itself is driven (reauthSweep), against a fake hub and
 * fake sockets, with the access answer changed underneath an open socket.
 */
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { EngineWebSocketServer, REAUTH_INTERVAL_MS } from './EngineWebSocketServer.js';

// The clock is pinned: this file reads no wall time (server test determinism law).
const NOW = Date.UTC(2026, 11, 8, 18, 0, 0);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Handler = (...args: unknown[]) => void;
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';

function fakeWs() {
  const handlers = new Map<string, Handler>();
  const sent: string[] = [];
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    send(data: string, complete?: (error?: Error) => void) {
      sent.push(data);
      complete?.();
    },
    close: vi.fn(),
    terminate: vi.fn(),
    on: (event: string, cb: Handler) => void handlers.set(event, cb),
    emitMessage: (obj: unknown) => handlers.get('message')?.(Buffer.from(JSON.stringify(obj))),
  };
}

const allowed = (reason: string) => ({
  allowed: true,
  reason,
  clubId: 'club-1',
  banned: false,
  ipRestricted: false,
});
const refused = (reason: string, banned = false) => ({
  allowed: false,
  reason,
  clubId: 'club-1',
  banned,
  ipRestricted: false,
});

let access: Record<string, ReturnType<typeof allowed>>;
let verdict: unknown;
let hub: { subscribe: any; unsubscribe: any; resync: any };
let server: EngineWebSocketServer;
const internals = () =>
  server as unknown as {
    onUpgraded: Handler;
    onUpgradedMux: Handler;
    reauthSweep(now: number): void;
    connections: Map<unknown, { token: string; nextReauthAt: number }>;
  };
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Run the sweep one whole period from now, when every socket is due. */
async function sweep() {
  internals().reauthSweep(NOW + REAUTH_INTERVAL_MS + 1);
  await flush();
}

beforeEach(() => {
  access = { [T1]: allowed('club_member'), [T2]: allowed('club_member') };
  verdict = { userId: USER };
  hub = { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() };
  server = new EngineWebSocketServer({
    hub: hub as never,
    tableExists: () => true,
    verifyToken: async () => verdict,
    authorizeConnection: async (tableId: string) => access[tableId],
  } as never);
  (server as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
});

async function openMux() {
  const ws = fakeWs();
  internals().onUpgradedMux(ws, USER, '1.2.3.4', 'token-1');
  ws.emitMessage({ type: 'SUBSCRIBE', tableId: T1 });
  ws.emitMessage({ type: 'SUBSCRIBE', tableId: T2 });
  await flush();
  expect(hub.subscribe).toHaveBeenCalledTimes(2);
  return ws;
}
const errorsOn = (ws: ReturnType<typeof fakeWs>) =>
  ws.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'ERROR');

describe('an open table subscription is re-checked when access is withdrawn (review F4.8)', () => {
  it('keeps every subscription of a viewer who may still watch', async () => {
    const ws = await openMux();
    await sweep();
    expect(hub.unsubscribe).not.toHaveBeenCalled();
    expect(errorsOn(ws)).toEqual([]);
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('keeps a seated player whatever else changed', async () => {
    const ws = await openMux();
    access[T1] = allowed('seated');
    await sweep();
    expect(hub.unsubscribe).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it.each([
    ['membership_required', 'CLUB_MEMBERSHIP_REQUIRED'],
    ['observers_restricted', 'OBSERVERS_RESTRICTED'],
  ])('drops only the table whose access became %s', async (reason, code) => {
    const ws = await openMux();
    access[T1] = refused(reason);
    await sweep();
    expect(hub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(hub.unsubscribe.mock.calls[0][0]).toBe(T1);
    expect(errorsOn(ws)).toMatchObject([{ tableId: T1, code }]);
    expect(ws.close).not.toHaveBeenCalled(); // the other table stays open
  });

  it('drops a viewer who was banned after subscribing', async () => {
    const ws = await openMux();
    access[T2] = { ...allowed('club_member'), banned: true };
    await sweep();
    expect(hub.unsubscribe.mock.calls.map((c: unknown[]) => c[0])).toEqual([T2]);
    expect(errorsOn(ws)).toMatchObject([{ tableId: T2, code: 'BANNED' }]);
  });

  it.each(['check_failed', 'table_not_found'])(
    'leaves the subscription alone when the answer is %s (could not tell)',
    async (reason) => {
      const ws = await openMux();
      access[T1] = refused(reason);
      await sweep();
      expect(hub.unsubscribe).not.toHaveBeenCalled();
      expect(errorsOn(ws)).toEqual([]);
    }
  );

  it('does not ask about access when the session could not be checked', async () => {
    await openMux();
    access[T1] = refused('membership_required');
    verdict = null; // auth unavailable: not a refusal, and not a licence to act
    await sweep();
    expect(hub.unsubscribe).not.toHaveBeenCalled();
  });

  it('closes a single-table socket whose access was withdrawn, and keeps one that is fine', async () => {
    const ws = fakeWs();
    internals().onUpgraded(ws, {}, USER, T1, '1.2.3.4', 'token-1');
    await flush();
    await sweep();
    expect(ws.close).not.toHaveBeenCalled();
    access[T1] = refused('membership_required');
    internals().reauthSweep(NOW + 3 * REAUTH_INTERVAL_MS);
    await flush();
    expect(ws.close).toHaveBeenCalledWith(1008, 'access:membership_required');
    expect(hub.unsubscribe).toHaveBeenCalled();
  });
});
