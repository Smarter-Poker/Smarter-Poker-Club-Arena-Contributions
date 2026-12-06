import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket, WebSocketServer } from 'ws';

/* ═══ AN UPGRADE SOCKET THAT RESETS IS NOT FATAL (Wave K / Wave L, 2026-12-06) ══════

   Node's http server removes its own `'error'` listener from a socket before
   it emits `'upgrade'`. From that moment until `ws` attaches its listeners
   inside `handleUpgrade`, the raw socket has NO error listener - and the table,
   channel, and private-record gateway paths await auth/access checks in
   exactly that window. A client that reset its connection during the await
   made the refusal written afterwards fail with ECONNRESET/EPIPE; the socket
   emitted `'error'` with nobody listening; that is an uncaughtException, and
   the process exits/restarts. Any stranger could do it at will.

   So every upgrade listener guards its socket first thing
   (`guardUpgradeSocket`), every refusal checks the socket is still open before
   writing (`refuseUpgradeWithStatus`), the handshake is only attempted on an
   open socket (`handOffUpgrade`), and the guard is released once `ws` owns the
   socket and its own `'error'` listener.

   Kept in a standalone type-only-import module so `PrivateRecordGateway`
   (compiled independently via `tsconfig.private-record-gateway.json`) shares
   the exact same guard without importing the game engine. Pinned by
   `upgradeSocketDisconnectIsNotFatal.law.test.ts`. */

export type UpgradeSocket = Duplex;

/** Attach the pre-handshake error listener. Returns its release. */
export function guardUpgradeSocket(socket: UpgradeSocket): () => void {
  const onError = (): void => {
    socket.destroy();
  };
  socket.on('error', onError);
  return () => {
    socket.removeListener('error', onError);
  };
}

/** False once the peer is gone or the socket was destroyed while we awaited. */
export function upgradeSocketOpen(socket: UpgradeSocket): boolean {
  return !socket.destroyed && socket.writable;
}

/** Refuse before the handshake with a raw HTTP status, if anyone is still there to read it. */
export function refuseUpgradeWithStatus(socket: UpgradeSocket, response: string): void {
  if (upgradeSocketOpen(socket)) {
    try {
      socket.write(response);
    } catch {
      /* the peer is gone; the destroy below is all that is left to do */
    }
  }
  socket.destroy();
}

/**
 * Complete the handshake only on a socket that is still open, and release the
 * pre-handshake guard once `ws` has attached its own `'error'` listener.
 */
export function handOffUpgrade(
  wss: WebSocketServer,
  req: IncomingMessage,
  socket: UpgradeSocket,
  head: Buffer,
  onUpgraded: (ws: WebSocket) => void,
  release?: () => void
): void {
  if (!upgradeSocketOpen(socket)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    release?.();
    onUpgraded(ws);
  });
}
