import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import {
  observe,
  fixtureAuthRequest,
  FIXTURE_AUTH_BUDGET_MS,
  FIXTURE_AUTH_RETRY_MS,
} from './player-reconnect.mjs';

test('the same bearer loses its old transport and observes its seat in a later successor hand', async () => {
  // Node 20 CI and the Node 22 Backup image both exercise a real TCP socket.
  globalThis.WebSocket ??= WebSocket;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const options = {
    table: 'table',
    user: 'player',
    seat: 3,
    token: 'fixture-session',
    deadline: Date.now() + 5000,
    url: 'ws://127.0.0.1:' + server.address().port,
  };
  let connections = 0;
  let peer;
  const snapshot = (hand, seat) =>
    JSON.stringify({
      type: 'SNAPSHOT',
      tableId: options.table,
      state: { hand_number: hand, players: [{ user_id: options.user, seat, stack: 100 }] },
    });
  server.on('connection', (socket, request) => {
    connections++;
    peer = socket;
    assert.equal(
      request.headers['sec-websocket-protocol'].replaceAll(' ', ''),
      'bearer,fixture-session'
    );
    socket.send(snapshot(12, 3));
    if (connections === 2) {
      socket.send(snapshot(13, 4));
      socket.send(JSON.stringify({ type: 'DELTA', tableId: options.table }));
      socket.on('message', (data) => {
        assert.equal(JSON.parse(data).type, 'RESYNC');
        socket.send(snapshot(13, 3));
      });
    }
  });
  try {
    await observe({ ...options, predecessor: true, connected: () => peer.close() });
    await observe({ ...options, predecessor: false });
    assert.equal(connections, 2);
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});

// 2026-11-29, run 46307999770: the copy's auth service answered 500 two minutes
// after a fresh restore and a dealing engine was refused in 14 seconds.
const fakeAuth = (answers) => {
  const state = { calls: 0, waits: 0, clock: 0 };
  const options = {
    fetchImpl: async (_url, init) => {
      state.calls++;
      assert.ok(init.signal, 'every attempt keeps its own timeout');
      const next = answers.length > 1 ? answers.shift() : answers[0];
      if (next === 'drop') throw new Error('connection refused');
      return { ok: next >= 200 && next < 300, status: next };
    },
    wait: async (ms) => {
      state.waits++;
      state.clock += ms;
    },
    now: () => state.clock,
  };
  return { state, options };
};

test('the fixture sign-in outlasts an auth service that is still warming', async () => {
  const { state, options } = fakeAuth([500, 'drop', 503, 200]);
  const response = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, options);
  assert.equal(response.status, 200);
  assert.equal(state.calls, 4);
  assert.equal(state.waits, 3);
});

test('a real refusal from the auth service is not asked twice', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const { state, options } = fakeAuth([status]);
    const response = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, options);
    assert.equal(response.status, status);
    assert.equal(state.calls, 1);
    assert.equal(state.waits, 0);
  }
});

test('an auth service that never warms is given up on inside the witness wait', async () => {
  const { state, options } = fakeAuth([500]);
  const response = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, options);
  assert.equal(response.status, 500);
  assert.equal(response.ok, false);
  assert.ok(state.clock < FIXTURE_AUTH_BUDGET_MS);
  assert.equal(state.calls, Math.floor(FIXTURE_AUTH_BUDGET_MS / FIXTURE_AUTH_RETRY_MS));
  // start_player_witness (standby-trials.sh) waits 45 seconds for the witness to connect.
  assert.ok(FIXTURE_AUTH_BUDGET_MS < 45000);
  const dropped = fakeAuth(['drop']);
  const none = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, dropped.options);
  assert.deepEqual(none, { ok: false, status: 0 });
});
