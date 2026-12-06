# server/src/transport/upgradeSocketDisconnectIsNotFatal.law.test.ts

Wave K, 2026-12-06. Node's http server removes its own `'error'` listener from a
socket before it emits `'upgrade'`, and both WebSocket servers then awaited
verifyToken / authorizeConnection / ensureTable before `wss.handleUpgrade`
with no listener on the raw socket and wrote their refusals without checking
that the peer was still there. A client that reset its connection mid-upgrade
raised an unheard `read ECONNRESET` (or EPIPE on the refusal write), which is an
uncaughtException that `index.ts` treats as fatal: one stranger could restart
the engine and void every hand in flight. The law holds auth, the access check
and the table wake open on `/ws/table`, `/ws/multi` and `/ws/channel`, resets or
closes the client, settles every refusal and the hand-off, and pins that nothing
escapes as an uncaught exception or unhandled rejection, that each path still
completes an ordinary handshake afterwards, that each upgrade listener guards
its socket first (`guardUpgradeSocket`), and that no raw `socket.write(` exists
outside the one guarded refusal helper.
