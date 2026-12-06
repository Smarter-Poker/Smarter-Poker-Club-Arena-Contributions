import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage } from 'node:http';
import { connect as tcpConnect } from 'node:net';
import { EventEmitter, once } from 'node:events';
import type { Duplex } from 'node:stream';
import { WebSocket } from 'ws';
import {
  PRIVATE_RECORD_MAX_PAYLOAD_BYTES,
  PRIVATE_RECORD_MAX_PEERS_PER_USER,
  PRIVATE_RECORD_RATE_LIMIT,
  PrivateRecordGateway,
} from './PrivateRecordGateway.js';
const topic = 'club-roster:11111111-1111-1111-1111-111111111111';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
  vi.useRealTimers();
});
async function fixture() {
  let allowed = true;
  let available = true;
  let changed!: (topic: string) => void;
  let readiness!: (ready: boolean, phase: 'connecting' | 'unavailable') => void;
  const source = {
    ready: true,
    phase: 'connecting' as 'connecting' | 'unavailable',
    start() {},
    probe() {},
    async stop() {},
  };
  const gateway = new PrivateRecordGateway({
    origins: new Set(['https://smarter.poker']),
    authenticate: async () =>
      available ? { userId: 'viewer' } : { denied: 'unavailable', code: 'auth_unavailable' },
    authorize: async (_token, user, requested) =>
      allowed && user === 'viewer' && requested === topic,
    source: (change, status) => {
      changed = change;
      readiness = status;
      return source;
    },
  });
  const server = createServer();
  gateway.attach(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as { port: number };
  const sockets: WebSocket[] = [];
  cleanups.push(async () => {
    sockets.forEach((s) => s.terminate());
    await gateway.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  function connect(origin = 'https://smarter.poker') {
    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/ws/channel`,
      ['bearer', 'test.payload.signature'],
      { origin }
    );
    socket.on('error', () => {});
    sockets.push(socket);
    return socket;
  }
  return {
    gateway,
    connect,
    changed,
    readiness,
    source,
    deny: () => {
      allowed = false;
    },
    outage: () => {
      available = false;
    },
  };
}
async function within<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      pending,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('expected gateway frame within 1s')), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}
const frame = async (ws: WebSocket) => JSON.parse(String((await once(ws, 'message'))[0]));
describe('independent private record gateway', () => {
  it('delivers authorized readiness and changes without an engine or ChannelHub', async () => {
    const f = await fixture();
    const ws = f.connect();
    await once(ws, 'open');
    const ready = frame(ws);
    ws.send(JSON.stringify({ type: 'JOIN_PRIVATE_RECORD', topic }));
    expect(await ready).toMatchObject({ type: 'PRIVATE_RECORD_STATUS', topic, ready: true });
    const update = frame(ws);
    f.changed(topic);
    expect(await update).toEqual({ type: 'PRIVATE_RECORD_CHANGED', topic });
  });
  it('announces listener loss and recovery so readers refresh missed commits', async () => {
    const f = await fixture();
    const ws = f.connect();
    await once(ws, 'open');
    const initial = frame(ws);
    ws.send(JSON.stringify({ type: 'JOIN_PRIVATE_RECORD', topic }));
    await initial;
    const lost = frame(ws);
    f.source.ready = false;
    f.readiness(false, 'unavailable');
    expect(await lost).toMatchObject({ ready: false });
    const recovered = frame(ws);
    f.source.ready = true;
    f.readiness(true, 'connecting');
    expect(await recovered).toMatchObject({ ready: true });
  });
  it('rechecks authority before an actual update and closes a revoked topic', async () => {
    const f = await fixture();
    const ws = f.connect();
    await once(ws, 'open');
    const initial = frame(ws);
    ws.send(JSON.stringify({ type: 'JOIN_PRIVATE_RECORD', topic }));
    await initial;
    const received: string[] = [];
    ws.on('message', (x) => received.push(String(x)));
    const closed = once(ws, 'close');
    f.deny();
    f.changed(topic);
    expect((await within(closed))[0]).toBe(4403);
    expect(received).toEqual([]);
  });
  it('sends an application heartbeat so the browser watchdog does not discard an idle healthy link', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const f = await fixture();
    const ws = f.connect();
    await once(ws, 'open');
    const heartbeat = frame(ws);
    vi.advanceTimersByTime(25_000);
    expect(await within(heartbeat)).toEqual({ type: 'CHANNEL_PING' });
  });
  it('refuses an unauthorized initial topic rather than leaving a connecting subscription forever', async () => {
    const f = await fixture();
    f.deny();
    const ws = f.connect();
    await once(ws, 'open');
    const closed = once(ws, 'close');
    ws.send(JSON.stringify({ type: 'JOIN_PRIVATE_RECORD', topic }));
    expect((await within(closed))[0]).toBe(4403);
  });
  it('drains existing peers without replacing their source, then retires on the final close', async () => {
    const f = await fixture();
    const ws = f.connect();
    await once(ws, 'open');
    const initial = frame(ws);
    ws.send(JSON.stringify({ type: 'JOIN_PRIVATE_RECORD', topic }));
    await initial;
    let drained = false;
    let finish!: () => void;
    const drainedDone = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.gateway.drain(() => {
      drained = true;
      finish();
    });
    expect(drained).toBe(false);
    const update = frame(ws);
    f.changed(topic);
    expect(await update).toEqual({ type: 'PRIVATE_RECORD_CHANGED', topic });
    const newcomer = f.connect();
    const rejected = once(newcomer, 'unexpected-response');
    expect((await rejected)[1].statusCode).toBe(503);
    newcomer.terminate();
    const closed = once(ws, 'close');
    ws.close();
    await closed;
    await within(drainedDone);
    expect(drained).toBe(true);
  });
  it('refuses other origins before accepting a socket', async () => {
    const f = await fixture();
    const ws = f.connect('https://stranger.invalid');
    const response = once(ws, 'unexpected-response');
    expect((await response)[1].statusCode).toBe(403);
    ws.terminate();
  });
  it('keeps an auth outage distinct from a revoked session', async () => {
    const f = await fixture();
    f.outage();
    const ws = f.connect();
    const response = once(ws, 'unexpected-response');
    expect((await response)[1].statusCode).toBe(503);
    ws.terminate();
  });
  it('never accepts gameplay or financial commands', async () => {
    const f = await fixture();
    const ws = f.connect();
    await once(ws, 'open');
    const closed = once(ws, 'close');
    ws.send(JSON.stringify({ type: 'JOIN_CLUB', clubId: 'anything' }));
    expect((await closed)[0]).toBe(4400);
  });

  it('survives mid-upgrade ECONNRESET during async authenticate without uncaughtException', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    cleanups.push(async () => {
      process.off('uncaughtException', onUncaught);
    });

    let reached!: () => void;
    let settle!: (verdict: { userId: string } | { denied: 'unavailable'; code: string }) => void;
    const authReached = new Promise<void>((r) => {
      reached = r;
    });
    const authGate = new Promise<{ userId: string } | { denied: 'unavailable'; code: string }>(
      (r) => {
        settle = r;
      }
    );
    let gateActive = true;

    const gateway = new PrivateRecordGateway({
      origins: new Set(['https://smarter.poker']),
      authenticate: async () => {
        if (gateActive) {
          gateActive = false;
          reached();
          return authGate;
        }
        return { userId: 'viewer' };
      },
      authorize: async () => true,
      source: () => ({
        ready: true,
        phase: 'connecting',
        start() {},
        probe() {},
        async stop() {},
      }),
    });
    const server = createServer();
    gateway.attach(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    cleanups.push(async () => {
      await gateway.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    // Send raw upgrade and RST mid-authenticate
    const raw = tcpConnect(port, '127.0.0.1');
    raw.on('error', () => {});
    await once(raw, 'connect');
    raw.write(
      `GET /ws/channel HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Origin: https://smarter.poker\r\n` +
        `Connection: Upgrade\r\n` +
        `Upgrade: websocket\r\n` +
        `Sec-WebSocket-Version: 13\r\n` +
        `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
        `Sec-WebSocket-Protocol: bearer, test.payload.signature\r\n\r\n`
    );
    await within(authReached);
    raw.resetAndDestroy();
    await new Promise((r) => setTimeout(r, 50));
    settle({ denied: 'unavailable', code: 'auth_unavailable' });
    await new Promise((r) => setTimeout(r, 50));
    expect(uncaught).toEqual([]);

    // Gateway still serves ordinary handshakes afterwards
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/ws/channel`,
      ['bearer', 'test.payload.signature'],
      { origin: 'https://smarter.poker' }
    );
    cleanups.push(async () => {
      ws.terminate();
    });
    await within(once(ws, 'open'));
    expect(uncaught).toEqual([]);
  });

  it('guards socket errors emitted during async authenticate and refuses non-writable sockets safely', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    cleanups.push(async () => {
      process.off('uncaughtException', onUncaught);
    });

    let resolveAuth!: (verdict: { denied: 'unavailable'; code: string }) => void;
    const authPromise = new Promise<{ denied: 'unavailable'; code: string }>((r) => {
      resolveAuth = r;
    });
    const gateway = new PrivateRecordGateway({
      origins: new Set(['https://smarter.poker']),
      authenticate: () => authPromise,
      authorize: async () => true,
      source: () => ({
        ready: true,
        phase: 'connecting',
        start() {},
        probe() {},
        async stop() {},
      }),
    });
    const server = createServer();
    gateway.attach(server);
    cleanups.push(async () => {
      await gateway.close();
    });

    const mkFakeSocket = (opts: { destroyed?: boolean; writable?: boolean }) => {
      const ee = new EventEmitter();
      const fake = Object.assign(ee, {
        destroyed: opts.destroyed ?? false,
        writable: opts.writable ?? true,
        writes: [] as string[],
        destroyCalls: 0,
        write(data: string) {
          this.writes.push(data);
          return true;
        },
        end(data?: string) {
          if (data) this.writes.push(data);
          return this;
        },
        destroy() {
          this.destroyCalls++;
          this.destroyed = true;
          this.writable = false;
          return this;
        },
      });
      return fake;
    };

    // Case 1: ECONNRESET emitted directly on socket while authenticate() is in flight
    const sockInFlight = mkFakeSocket({ destroyed: false, writable: true });
    const validReq = {
      url: '/ws/channel',
      headers: {
        origin: 'https://smarter.poker',
        'sec-websocket-protocol': 'bearer, test.payload.signature',
      },
    } as unknown as IncomingMessage;
    server.emit('upgrade', validReq, sockInFlight as unknown as Duplex, Buffer.alloc(0));
    // Must not throw (uncaught error event) when ECONNRESET arrives pre-handshake
    expect(() =>
      sockInFlight.emit(
        'error',
        Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      )
    ).not.toThrow();
    expect(sockInFlight.destroyed).toBe(true);
    resolveAuth({ denied: 'unavailable', code: 'auth_unavailable' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sockInFlight.writes).toEqual([]);

    // Case 2: synchronous refuse() on a non-writable (half-closed) or destroyed socket
    const nonWritableSock = mkFakeSocket({ destroyed: false, writable: false });
    const badOriginReq = {
      url: '/ws/channel',
      headers: { origin: 'https://stranger.invalid' },
    } as unknown as IncomingMessage;
    server.emit('upgrade', badOriginReq, nonWritableSock as unknown as Duplex, Buffer.alloc(0));
    expect(nonWritableSock.writes).toEqual([]);
    expect(nonWritableSock.destroyCalls).toBe(1);

    const destroyedSock = mkFakeSocket({ destroyed: true, writable: false });
    server.emit('upgrade', badOriginReq, destroyedSock as unknown as Duplex, Buffer.alloc(0));
    expect(destroyedSock.writes).toEqual([]);
    expect(destroyedSock.destroyCalls).toBe(1);
    expect(uncaught).toEqual([]);
  });

  it('enforces per-user socket cap via peersByUser and deletes empty sets on disconnect', async () => {
    const f = await fixture();
    const internal = f.gateway as unknown as {
      peers: Map<WebSocket, unknown>;
      peersByUser: Map<string, Set<WebSocket>>;
    };
    const openSockets: WebSocket[] = [];
    for (let i = 0; i < PRIVATE_RECORD_MAX_PEERS_PER_USER; i++) {
      const ws = f.connect();
      await within(once(ws, 'open'));
      openSockets.push(ws);
    }
    expect(internal.peers.size).toBe(PRIVATE_RECORD_MAX_PEERS_PER_USER);
    expect(internal.peersByUser.get('viewer')?.size).toBe(PRIVATE_RECORD_MAX_PEERS_PER_USER);

    // 7th connection for the same user is refused with 503
    const seventh = f.connect();
    const refused = once(seventh, 'unexpected-response');
    expect((await within(refused))[1].statusCode).toBe(503);
    seventh.terminate();

    // Closing all sockets leaves zero empty entries in peers and peersByUser
    for (const ws of openSockets) {
      const closed = once(ws, 'close');
      ws.close();
      await within(closed);
    }
    await vi.waitFor(() => {
      expect(internal.peers.size).toBe(0);
      expect(internal.peersByUser.size).toBe(0);
    });
  });

  it('immediately retires peers on rate-limit flood, binary frame, or maxPayload overflow', async () => {
    const f = await fixture();
    const internal = f.gateway as unknown as {
      peers: Map<WebSocket, unknown>;
      peersByUser: Map<string, Set<WebSocket>>;
    };

    // Rate-limit flood (>30 frames/sec) closes 4429 and cleans maps
    const flooder = f.connect();
    await within(once(flooder, 'open'));
    const floodClosed = once(flooder, 'close');
    for (let i = 0; i <= PRIVATE_RECORD_RATE_LIMIT; i++) {
      flooder.send(JSON.stringify({ type: 'PONG' }));
    }
    expect((await within(floodClosed))[0]).toBe(4429);
    expect(internal.peers.size).toBe(0);
    expect(internal.peersByUser.size).toBe(0);

    // Oversized payload (>8192 bytes) is refused by ws maxPayload (1009) and cleans maps
    const oversized = f.connect();
    await within(once(oversized, 'open'));
    const oversizedClosed = once(oversized, 'close');
    oversized.send('x'.repeat(PRIVATE_RECORD_MAX_PAYLOAD_BYTES + 1));
    expect((await within(oversizedClosed))[0]).toBe(1009);
    await vi.waitFor(() => {
      expect(internal.peers.size).toBe(0);
      expect(internal.peersByUser.size).toBe(0);
    });

    // Binary frame closes 4400 and cleans maps
    const bin = f.connect();
    await within(once(bin, 'open'));
    const binClosed = once(bin, 'close');
    bin.send(Buffer.from('binary-frame'));
    expect((await within(binClosed))[0]).toBe(4400);
    expect(internal.peers.size).toBe(0);
    expect(internal.peersByUser.size).toBe(0);
  });

  it('heartbeat safely retires peers whose send throws without uncaught exceptions', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const f = await fixture();
    const internal = f.gateway as unknown as {
      peers: Map<WebSocket, unknown>;
      peersByUser: Map<string, Set<WebSocket>>;
    };
    const ws = f.connect();
    await within(once(ws, 'open'));
    const serverWs = [...internal.peers.keys()][0];
    vi.spyOn(serverWs, 'send').mockImplementation(() => {
      throw new Error('broken pipe');
    });

    const closed = once(ws, 'close');
    expect(() => vi.advanceTimersByTime(25_000)).not.toThrow();
    await within(closed);
    expect(internal.peers.size).toBe(0);
    expect(internal.peersByUser.size).toBe(0);
  });
});
