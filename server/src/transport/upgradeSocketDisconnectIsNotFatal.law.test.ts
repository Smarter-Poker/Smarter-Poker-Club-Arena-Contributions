/**
 * LAW: A CLIENT THAT DISCONNECTS MID-UPGRADE CANNOT RESTART THE ENGINE
 *
 * Wave K, 2026-12-06. Node's http server removes its own `'error'` listener
 * from a socket before it emits `'upgrade'`. Both WebSocket servers then
 * awaited verifyToken / authorizeConnection / ensureTable before
 * `wss.handleUpgrade`, with no `'error'` listener on the raw socket, and wrote
 * their refusals (`socket.write(...)`) without asking whether anyone was still
 * there. A client that reset its connection during the await made that write
 * fail with ECONNRESET/EPIPE; the socket emitted `'error'` with nobody
 * listening; index.ts treats the resulting uncaughtException as fatal - the
 * engine drains and restarts and every hand in flight on every table is
 * voided. Any stranger with a TCP socket could repeat it at will.
 *
 * THE PINS
 *   1. A peer that RESETS while auth, the access check or the table wake is
 *      held, on /ws/table, /ws/multi and /ws/channel, through every refusal
 *      and the hand-off itself, throws nothing out of either listener.
 *   2. The same for a peer that CLOSES politely (write-after-close refusal).
 *   3. The server still completes an ordinary handshake afterwards.
 *   4. Each upgrade listener guards its socket, and no raw `socket.write(`
 *      exists outside the one guarded refusal helper.
 *
 * IF THIS FILE GOES RED, YOUR CHANGE IS THE BUG. Do not move the guard below
 * the first await, and do not write to an upgrade socket directly.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';

interface Gate<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  reached: Promise<void>;
  enter: () => Promise<T>;
}

function gate<T>(): Gate<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  let markReached!: () => void;
  const reached = new Promise<void>((r) => {
    markReached = r;
  });
  return {
    promise,
    resolve,
    reject,
    reached,
    enter: () => {
      markReached();
      return promise;
    },
  };
}

const held = vi.hoisted(
  () => ({}) as Record<string, { enter: () => Promise<unknown> } | undefined>
);

function take(name: string): { enter: () => Promise<unknown> } | undefined {
  const g = held[name];
  held[name] = undefined;
  return g;
}

vi.mock('../services/supabase.js', () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => {
        const g = held.getUser;
        held.getUser = undefined;
        if (g) return g.enter();
        return { data: { user: { id: 'u1' } }, error: null };
      }),
    },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
  },
}));
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../hub/ChannelHub.js', () => ({
  channelHub: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    unsubscribeAll: vi.fn(),
    join: vi.fn(),
    leave: vi.fn(),
    leaveAll: vi.fn(),
    handleMessage: vi.fn(),
    removeConnection: vi.fn(),
  },
}));

import { EngineWebSocketServer } from './EngineWebSocketServer.js';
import { ChannelWebSocketServer } from './ChannelWebSocketServer.js';
import { PrivateRecordGateway } from './PrivateRecordGateway.js';

const TABLE = '11111111-1111-4111-8111-111111111111';
const COLD_TABLE = '22222222-2222-4222-8222-222222222222';
const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2ln';
const GATEWAY_ORIGIN = 'https://smarter.poker';
const ALLOWED = {
  allowed: true,
  reason: 'club_member',
  clubId: 'c1',
  banned: false,
  ipRestricted: false,
};

let http: Server;
let port: number;
let engineWs: EngineWebSocketServer;
let channelWs: ChannelWebSocketServer;
let gatewayHttp: Server;
let gatewayPort: number;
let privateRecordGateway: PrivateRecordGateway;
const uncaught: unknown[] = [];
const onUncaught = (err: unknown) => uncaught.push(err);
const unhandled: unknown[] = [];
const onUnhandled = (err: unknown) => unhandled.push(err);

beforeAll(async () => {
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onUnhandled);
  engineWs = new EngineWebSocketServer({
    hub: { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() } as never,
    tableExists: (id: string) => id === TABLE,
    verifyToken: async () => take('verify')?.enter() ?? { userId: 'u1' },
    authorizeConnection: async () => take('authorize')?.enter() ?? ALLOWED,
    ensureTable: async () => take('ensure')?.enter() ?? false,
  } as never);
  (engineWs as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
  channelWs = new ChannelWebSocketServer();
  http = createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  // The production order (index.ts): the table server first, then the channel server.
  engineWs.attach(http);
  channelWs.attach(http);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  port = (http.address() as AddressInfo).port;

  privateRecordGateway = new PrivateRecordGateway({
    origins: new Set([GATEWAY_ORIGIN]),
    authenticate: async () => (take('gatewayAuth')?.enter() as never) ?? { userId: 'u1' },
    authorize: async () => true,
    source: () => ({
      ready: true,
      phase: 'connecting',
      start() {},
      probe() {},
      async stop() {},
    }),
  });
  gatewayHttp = createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  privateRecordGateway.attach(gatewayHttp);
  await new Promise<void>((resolve) => gatewayHttp.listen(0, '127.0.0.1', resolve));
  gatewayPort = (gatewayHttp.address() as AddressInfo).port;
});

afterAll(async () => {
  process.off('uncaughtException', onUncaught);
  process.off('unhandledRejection', onUnhandled);
  await engineWs.close();
  await privateRecordGateway.close();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  await new Promise<void>((resolve) => gatewayHttp.close(() => resolve()));
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open a raw TCP socket and send a WebSocket upgrade for `path` carrying a bearer token. */
function rawUpgrade(path: string, targetPort = port, origin?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(targetPort, '127.0.0.1');
    socket.on('error', () => {
      /* the reset is the point of the test */
    });
    socket.once('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${targetPort}\r\n` +
          (origin ? `Origin: ${origin}\r\n` : '') +
          'Connection: Upgrade\r\n' +
          'Upgrade: websocket\r\n' +
          'Sec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          `Sec-WebSocket-Protocol: bearer, ${JWT}\r\n\r\n`
      );
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

type Leave = 'reset' | 'close';

async function leaveMidUpgrade(
  path: string,
  gateName: string,
  leave: Leave,
  settle: (g: Gate<unknown>) => void,
  targetPort = port,
  origin?: string
): Promise<void> {
  const g = gate<unknown>();
  held[gateName] = g;
  const client = await rawUpgrade(path, targetPort, origin);
  await g.reached;
  if (leave === 'reset') {
    client.resetAndDestroy();
  } else {
    await new Promise<void>((resolve) => {
      client.once('close', () => resolve());
      client.end();
      client.destroy();
    });
  }
  // Let the RST / FIN reach the server's kernel socket before it writes.
  await pause(60);
  settle(g);
  await pause(120);
}

const unavailable = { denied: 'unavailable', code: 'session_check_unavailable' };
const invalid = { denied: 'invalid', code: 'session_not_found' };

const CASES: Array<[string, string, string, (g: Gate<unknown>) => void]> = [
  ['table: auth outage 503', `/ws/table/${TABLE}`, 'verify', (g) => g.resolve(unavailable)],
  ['table: revoked 4401 hand-off', `/ws/table/${TABLE}`, 'verify', (g) => g.resolve(invalid)],
  ['table: verify throws 500', `/ws/table/${TABLE}`, 'verify', (g) => g.reject(new Error('boom'))],
  [
    'table: access refused 403',
    `/ws/table/${TABLE}`,
    'authorize',
    (g) => g.resolve({ ...ALLOWED, allowed: false, reason: 'not_member' }),
  ],
  [
    'table: access check failed 503',
    `/ws/table/${TABLE}`,
    'authorize',
    (g) => g.resolve({ ...ALLOWED, allowed: false, reason: 'check_failed' }),
  ],
  [
    'table: banned 403',
    `/ws/table/${TABLE}`,
    'authorize',
    (g) => g.resolve({ ...ALLOWED, banned: true }),
  ],
  ['table: cold table 404', `/ws/table/${COLD_TABLE}`, 'ensure', (g) => g.resolve(false)],
  ['table: woken table hand-off', `/ws/table/${COLD_TABLE}`, 'ensure', (g) => g.resolve(true)],
  ['multi: auth outage 503', '/ws/multi', 'verify', (g) => g.resolve(unavailable)],
  ['multi: hand-off', '/ws/multi', 'verify', (g) => g.resolve({ userId: 'u1' })],
  ['multi: verify throws 500', '/ws/multi', 'verify', (g) => g.reject(new Error('boom'))],
  [
    'channel: auth outage 503',
    '/ws/channel',
    'getUser',
    (g) => g.resolve({ data: null, error: { status: 503, message: 'down' } }),
  ],
  [
    'channel: revoked 4401 hand-off',
    '/ws/channel',
    'getUser',
    (g) => g.resolve({ data: null, error: { status: 403, code: 'session_not_found' } }),
  ],
  [
    'channel: hand-off',
    '/ws/channel',
    'getUser',
    (g) => g.resolve({ data: { user: { id: 'u1' } }, error: null }),
  ],
];

const GATEWAY_CASES: Array<[string, (g: Gate<unknown>) => void]> = [
  ['private-record gateway: auth outage 503', (g) => g.resolve(unavailable)],
  ['private-record gateway: revoked 4401 hand-off', (g) => g.resolve(invalid)],
  ['private-record gateway: authenticate throws 503', (g) => g.reject(new Error('boom'))],
  ['private-record gateway: hand-off', (g) => g.resolve({ userId: 'u1' })],
];

describe('LAW 1 - a peer that resets mid-upgrade throws nothing', () => {
  it.each(CASES)('%s', async (_name, path, gateName, settle) => {
    await leaveMidUpgrade(path, gateName, 'reset', settle);
    expect(uncaught).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it.each(GATEWAY_CASES)('%s', async (_name, settle) => {
    await leaveMidUpgrade(
      '/ws/channel',
      'gatewayAuth',
      'reset',
      settle,
      gatewayPort,
      GATEWAY_ORIGIN
    );
    expect(uncaught).toEqual([]);
    expect(unhandled).toEqual([]);
  });
});

describe('LAW 2 - a peer that closes mid-upgrade throws nothing', () => {
  it.each(CASES)('%s', async (_name, path, gateName, settle) => {
    await leaveMidUpgrade(path, gateName, 'close', settle);
    expect(uncaught).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it.each(GATEWAY_CASES)('%s', async (_name, settle) => {
    await leaveMidUpgrade(
      '/ws/channel',
      'gatewayAuth',
      'close',
      settle,
      gatewayPort,
      GATEWAY_ORIGIN
    );
    expect(uncaught).toEqual([]);
    expect(unhandled).toEqual([]);
  });
});

describe('LAW 3 - the server is still serving afterwards', () => {
  it.each([`/ws/table/${TABLE}`, '/ws/multi', '/ws/channel'])(
    '%s still completes an ordinary handshake',
    async (path) => {
      const opened = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, ['bearer', JWT]);
        const timer = setTimeout(() => {
          ws.terminate();
          resolve(false);
        }, 4_000);
        ws.on('open', () => {
          clearTimeout(timer);
          ws.close();
          resolve(true);
        });
        ws.on('error', () => {
          clearTimeout(timer);
          resolve(false);
        });
      });
      expect(opened).toBe(true);
      expect(uncaught).toEqual([]);
    }
  );

  it('private-record gateway still completes an ordinary handshake', async () => {
    const opened = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${gatewayPort}/ws/channel`, ['bearer', JWT], {
        origin: GATEWAY_ORIGIN,
      });
      const timer = setTimeout(() => {
        ws.terminate();
        resolve(false);
      }, 4_000);
      ws.on('open', () => {
        clearTimeout(timer);
        ws.close();
        resolve(true);
      });
      ws.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    expect(opened).toBe(true);
    expect(uncaught).toEqual([]);
  });
});

describe('LAW 4 - the source keeps the guard', () => {
  const source = (file: string) => readFileSync(join(__dirname, file), 'utf8');

  it('upgradeSocketGuard owns the single guarded refusal write and guarded hand-off', () => {
    const text = source('upgradeSocketGuard.ts');
    expect(text.match(/socket\.write\(/g)?.length).toBe(1);
    expect(text).toMatch(
      /if \(upgradeSocketOpen\(socket\)\) \{\s*try \{\s*socket\.write\(response\)/
    );
    expect(text.match(/\.handleUpgrade\(/g)?.length).toBe(1);
    const handOff = text.slice(text.indexOf('export function handOffUpgrade('));
    expect(handOff.slice(0, handOff.indexOf('\n}\n'))).toMatch(
      /if \(!upgradeSocketOpen\(socket\)\) \{\s*socket\.destroy\(\);\s*return;\s*\}\s*wss\.handleUpgrade\(/
    );
  });

  it('EngineWebSocketServer guards first and writes only through the shared guarded helper', () => {
    const text = source('EngineWebSocketServer.ts');
    expect(text).toContain('const release = guardUpgradeSocket(socket);');
    expect(text).not.toMatch(/socket\.write\(/);
    expect(text).not.toMatch(/socket\.end\(/);
    // Only refuseProtocol (synchronous from the listener, pinned to call
    // handleUpgrade itself by theEngineSaysWhichProtocolItSpeaks.law.test.ts) -
    // every path that awaited goes through handOffUpgrade.
    expect(text.match(/\.handleUpgrade\(/g)?.length).toBe(1);
  });

  it('ChannelWebSocketServer guards its socket and never writes to it directly', () => {
    const text = source('ChannelWebSocketServer.ts');
    expect(text).toContain('const release = guardUpgradeSocket(socket);');
    expect(text).not.toMatch(/socket\.write\(/);
    expect(text).not.toMatch(/socket\.end\(/);
    expect(text).not.toMatch(/\.handleUpgrade\(/);
  });

  it('PrivateRecordGateway guards its socket first and never writes or hands off unguarded', () => {
    const text = source('PrivateRecordGateway.ts');
    expect(text).toContain('const release = guardUpgradeSocket(socket);');
    expect(text).not.toMatch(/socket\.write\(/);
    expect(text).not.toMatch(/socket\.end\(/);
    expect(text).not.toMatch(/\.handleUpgrade\(/);
    expect(text).toContain('refuseUpgradeWithStatus(');
    expect(text).toContain('handOffUpgrade(');
    const upgradeBody = text.slice(text.indexOf('private upgrade ='));
    expect(upgradeBody.indexOf('const release = guardUpgradeSocket(socket);')).toBeLessThan(
      upgradeBody.indexOf('authenticate(token)')
    );
  });
});
