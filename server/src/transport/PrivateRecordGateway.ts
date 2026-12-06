import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { PrivateRecordSubscriptions, PRIVATE_RECORD_TOPIC } from './PrivateRecordSubscriptions.js';
import { WEBSOCKET_HARD_BACKPRESSURE_BYTES } from './webSocketBackpressure.js';
import {
  guardUpgradeSocket,
  handOffUpgrade,
  refuseUpgradeWithStatus,
  upgradeSocketOpen,
} from './upgradeSocketGuard.js';
import { extractBearerToken, type TokenVerdict } from './wsHelpers.js';

export const PRIVATE_RECORD_MAX_PAYLOAD_BYTES = 8_192;
export const PRIVATE_RECORD_RATE_LIMIT = 30;
export const PRIVATE_RECORD_MAX_PEERS = 256;
export const PRIVATE_RECORD_MAX_PEERS_PER_USER = 6;
const TERMINATE_GRACE_MS = 250;

interface RecordSource {
  ready: boolean;
  phase: 'connecting' | 'unavailable';
  start(): void;
  probe(): void;
  stop(): Promise<void>;
}
interface Peer {
  userId: string;
  lastSeen: number;
  windowStart: number;
  frames: number;
  records: PrivateRecordSubscriptions;
}
/** Standalone read-only transport. Its host/process must be independent of the engine. */
export class PrivateRecordGateway {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: PRIVATE_RECORD_MAX_PAYLOAD_BYTES,
  });
  private readonly peers = new Map<WebSocket, Peer>();
  private readonly peersByUser = new Map<string, Set<WebSocket>>();
  private readonly source: RecordSource;
  private closed = false;
  private draining = false;
  private onDrained: (() => void) | null = null;
  private pendingAuth = 0;
  private pendingAcl = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private server: Server | null = null;
  constructor(
    private readonly dependencies: {
      origins: ReadonlySet<string>;
      authenticate: (token: string) => Promise<TokenVerdict>;
      /** Verifies live session AND the original topic ACL with this socket's JWT. */
      authorize: (token: string, userId: string, topic: string) => Promise<boolean>;
      source: (
        changed: (topic: string) => void,
        readiness: (ready: boolean, phase: 'connecting' | 'unavailable') => void
      ) => RecordSource;
    }
  ) {
    this.source = dependencies.source(
      (topic) => {
        for (const peer of this.peers.values()) peer.records.notify(topic);
      },
      (ready, phase) => {
        for (const peer of this.peers.values()) peer.records.readiness(ready, phase);
      }
    );
  }
  attach(server: Server): void {
    if (this.server || this.closed) throw new Error('gateway already attached or closed');
    this.server = server;
    server.on('upgrade', this.upgrade);
    this.source.start();
    // Link/source liveness only. No row polling, replay worker or financial writes.
    this.heartbeat = setInterval(() => {
      this.source.probe();
      const now = Date.now();
      for (const [ws, peer] of [...this.peers]) {
        if (ws.readyState !== WebSocket.OPEN) {
          this.retirePeer(ws, 1001, 'connection closing');
          continue;
        }
        if ((ws.bufferedAmount ?? 0) > WEBSOCKET_HARD_BACKPRESSURE_BYTES) {
          this.retirePeer(ws, 1013, 'private record backpressure');
          continue;
        }
        if (now - peer.lastSeen > 60_000) {
          this.retirePeer(ws, 1001, 'heartbeat timeout');
          continue;
        }
        try {
          ws.ping();
          ws.send(JSON.stringify({ type: 'CHANNEL_PING' }));
        } catch {
          this.retirePeer(ws, 1001, 'transport send failed');
        }
      }
    }, 25_000);
    this.heartbeat.unref();
  }
  private upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    // First thing, before any write or await: Node removed http.Server's own
    // `'error'` listener before emitting `'upgrade'`, so a mid-upgrade TCP
    // reset/EPIPE would otherwise crash the gateway process.
    const release = guardUpgradeSocket(socket);
    const refuse = (status: number) => {
      refuseUpgradeWithStatus(
        socket,
        `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
      );
    };
    let path: string;
    try {
      path = new URL(req.url ?? '', 'http://gateway.invalid').pathname;
    } catch {
      refuse(400);
      return;
    }
    if (path !== '/ws/channel') {
      refuse(404);
      return;
    }
    if (this.closed || this.draining) {
      refuse(503);
      return;
    }
    if (!req.headers.origin || !this.dependencies.origins.has(req.headers.origin)) {
      refuse(403);
      return;
    }
    const token = extractBearerToken(req.headers['sec-websocket-protocol']);
    if (!token) {
      refuse(400);
      return;
    }
    if (this.pendingAuth >= 32 || this.peers.size >= PRIVATE_RECORD_MAX_PEERS) {
      refuse(503);
      return;
    }
    this.pendingAuth++;
    // An abandoned provider request remains charged until it actually settles.
    const deadline = setTimeout(() => socket.destroy(), 8_000);
    deadline.unref();
    void Promise.resolve()
      .then(() => this.dependencies.authenticate(token))
      .then((verdict) => {
        if (this.closed || !upgradeSocketOpen(socket)) {
          socket.destroy();
          return;
        }
        if (this.draining) {
          refuse(503);
          return;
        }
        if (!verdict.userId && verdict.denied === 'unavailable') {
          refuse(503);
          return;
        }
        if (
          this.peers.size >= PRIVATE_RECORD_MAX_PEERS ||
          (verdict.userId &&
            (this.peersByUser.get(verdict.userId)?.size ?? 0) >= PRIVATE_RECORD_MAX_PEERS_PER_USER)
        ) {
          refuse(503);
          return;
        }
        handOffUpgrade(
          this.wss,
          req,
          socket,
          head,
          (ws) => {
            ws.on('error', () => ws.terminate());
            if (!verdict.userId) {
              try {
                ws.close(4401, 'auth:invalid');
              } catch {
                ws.terminate();
              }
              return;
            }
            this.accept(ws, token, verdict.userId);
          },
          release
        );
      })
      .catch(() => refuse(503))
      .finally(() => {
        clearTimeout(deadline);
        this.pendingAuth--;
      });
  };
  private removePeer(ws: WebSocket): void {
    const peer = this.peers.get(ws);
    if (!peer) return;
    peer.records.clear();
    this.peers.delete(ws);
    const userPeers = this.peersByUser.get(peer.userId);
    if (userPeers) {
      userPeers.delete(ws);
      if (userPeers.size === 0) this.peersByUser.delete(peer.userId);
    }
    this.finishDrain();
  }
  private retirePeer(ws: WebSocket, code: number, reason: string): void {
    this.removePeer(ws);
    try {
      ws.close(code, reason);
    } catch {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      return;
    }
    if (ws.readyState === WebSocket.CLOSED) return;
    const reaper = setTimeout(() => {
      if (ws.readyState === WebSocket.CLOSED) return;
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }, TERMINATE_GRACE_MS);
    reaper.unref?.();
  }
  private accept(ws: WebSocket, token: string, userId: string): void {
    // Re-check caps synchronously on handoff to prevent concurrent upgrades from
    // slipping past the pre-handoff check in the same tick.
    if (
      this.closed ||
      this.draining ||
      this.peers.size >= PRIVATE_RECORD_MAX_PEERS ||
      (this.peersByUser.get(userId)?.size ?? 0) >= PRIVATE_RECORD_MAX_PEERS_PER_USER
    ) {
      try {
        ws.close(1013, 'private record capacity');
      } catch {
        ws.terminate();
      }
      return;
    }
    const peer: Peer = {
      userId,
      lastSeen: Date.now(),
      windowStart: Date.now(),
      frames: 0,
      records: new PrivateRecordSubscriptions({
        current: () =>
          !this.closed && this.peers.get(ws) === peer && ws.readyState === WebSocket.OPEN,
        authorize: async (topic) => {
          if (this.pendingAcl >= 64) throw new Error('record authorization capacity');
          this.pendingAcl++;
          try {
            const allowed = await this.dependencies.authorize(token, userId, topic);
            if (!allowed) this.retirePeer(ws, 4403, 'private record access refused');
            return allowed;
          } finally {
            this.pendingAcl--;
          }
        },
        send: (data, complete) => ws.send(data, complete),
        buffered: () => ws.bufferedAmount,
        retire: () => this.retirePeer(ws, 1013, 'private record backpressure'),
        error: () => this.retirePeer(ws, 1013, 'private record authorization unavailable'),
      }),
    };
    this.peers.set(ws, peer);
    let userPeers = this.peersByUser.get(userId);
    if (!userPeers) {
      userPeers = new Set();
      this.peersByUser.set(userId, userPeers);
    }
    userPeers.add(ws);
    ws.on('pong', () => {
      peer.lastSeen = Date.now();
    });
    ws.on('close', () => {
      this.removePeer(ws);
    });
    ws.on('message', (raw: RawData, binary: boolean) => {
      if (this.closed || this.peers.get(ws) !== peer || ws.readyState !== WebSocket.OPEN) return;
      if (binary) {
        this.retirePeer(ws, 4400, 'text frames required');
        return;
      }
      const size = Array.isArray(raw)
        ? raw.reduce((n, b) => n + b.length, 0)
        : raw instanceof ArrayBuffer
          ? raw.byteLength
          : (raw as Buffer).length;
      if (size > PRIVATE_RECORD_MAX_PAYLOAD_BYTES) {
        this.retirePeer(ws, 4400, 'payload too large');
        return;
      }
      const now = Date.now();
      if (now - peer.windowStart >= 1000) {
        peer.windowStart = now;
        peer.frames = 0;
      }
      if (++peer.frames > PRIVATE_RECORD_RATE_LIMIT) {
        this.retirePeer(ws, 4429, 'record frame limit');
        return;
      }
      let message: { type?: string; topic?: string };
      try {
        message = JSON.parse(String(raw));
        if (!message || typeof message !== 'object') throw new Error();
      } catch {
        this.retirePeer(ws, 4400, 'invalid record frame');
        return;
      }
      peer.lastSeen = now;
      if (message.type === 'CHANNEL_PONG' || message.type === 'PONG') return;
      if (message.type === 'CHANNEL_PING') {
        if ((ws.bufferedAmount ?? 0) > WEBSOCKET_HARD_BACKPRESSURE_BYTES) {
          this.retirePeer(ws, 1013, 'private record backpressure');
          return;
        }
        try {
          ws.send(JSON.stringify({ type: 'CHANNEL_PONG' }));
        } catch {
          this.retirePeer(ws, 1001, 'transport send failed');
        }
        return;
      }
      if (typeof message.topic !== 'string' || !PRIVATE_RECORD_TOPIC.test(message.topic)) {
        this.retirePeer(ws, 4400, 'invalid record topic');
        return;
      }
      if (message.type === 'LEAVE_PRIVATE_RECORD') {
        peer.records.leave(message.topic);
        return;
      }
      if (message.type !== 'JOIN_PRIVATE_RECORD') {
        this.retirePeer(ws, 4400, 'record commands only');
        return;
      }
      this.source.start();
      void peer.records
        .join(
          message.topic,
          () => this.source.ready,
          () => this.source.phase
        )
        .catch(() => this.retirePeer(ws, 1013, 'private record authorization unavailable'));
    });
  }
  /** Existing peers finish naturally; their final close owns process retirement. */
  drain(onDrained: () => void): void {
    this.draining = true;
    this.onDrained = onDrained;
    this.finishDrain();
  }
  private finishDrain(): void {
    if (!this.draining || this.peers.size !== 0) return;
    const done = this.onDrained;
    this.onDrained = null;
    done?.();
  }
  sourceState(): { sourceReady: boolean; sourcePhase: 'connecting' | 'unavailable' } {
    return { sourceReady: !this.closed && this.source.ready, sourcePhase: this.source.phase };
  }
  async close(): Promise<void> {
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.server?.off('upgrade', this.upgrade);
    for (const [ws, peer] of this.peers) {
      peer.records.clear();
      ws.terminate();
    }
    this.peers.clear();
    this.peersByUser.clear();
    await this.source.stop();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
