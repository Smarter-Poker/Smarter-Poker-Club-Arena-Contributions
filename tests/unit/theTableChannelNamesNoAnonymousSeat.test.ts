/**
 * THE PUBLIC TABLE CHANNEL NAMES NO ANONYMOUS SEAT (2026-12-08).
 *
 * `table:<id>` is a public Supabase Realtime channel: anyone with the public
 * key and the table id can join it and read every presence entry and every
 * broadcast. Presence was keyed on the account id and carried account id and
 * username for every viewer, and a reaction, throw or show-cards broadcast
 * carried the sender's account id, at anonymous tables too. Security review
 * F4.3 (paths the engine fix does not reach) and F5.8.
 *
 * These cases drive the real TableWebSocket and RoomService against a mock
 * channel and read what would go on the wire.
 */
import { beforeEach, afterEach, expect, it, vi, describe } from 'vitest';

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), removeChannel: vi.fn(), channel: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: mocks.getSession },
    channel: mocks.channel,
    removeChannel: mocks.removeChannel,
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/GameServerAPI', () => ({ default: {} }));

import { roomService, ANONYMOUS_SENDER } from '../../src/services/RoomService';
import { TableWebSocket } from '../../src/services/TableWebSocket';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';

function makeChannel() {
  let status: (s: string) => Promise<void>;
  const channel = {
    config: undefined as unknown,
    on: vi.fn(() => channel),
    track: vi.fn().mockResolvedValue('ok'),
    send: vi.fn().mockResolvedValue('ok'),
    subscribe: vi.fn((cb) => {
      status = cb;
      return channel;
    }),
    emit: (s: string) => status(s),
    presenceState: () => ({}),
  };
  return channel;
}

let channels: ReturnType<typeof makeChannel>[];
let configs: unknown[];
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  channels = [];
  configs = [];
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'test-only' } } });
  mocks.removeChannel.mockResolvedValue(undefined);
  mocks.channel.mockImplementation((_topic: string, opts: unknown) => {
    const c = makeChannel();
    configs.push(opts);
    channels.push(c);
    return c;
  });
});

async function connected(anonymity: boolean | null) {
  const client = new TableWebSocket('table-1', ACCOUNT, 'RealName', anonymity);
  const pending = client.connect();
  await flush();
  await channels[0].emit('SUBSCRIBED');
  await pending;
  return client;
}

function wireText(): string {
  return JSON.stringify({
    configs,
    tracks: channels.flatMap((c) => c.track.mock.calls),
    sends: channels.flatMap((c) => c.send.mock.calls),
  });
}

describe('presence on the public table channel', () => {
  let client: TableWebSocket | null = null;
  afterEach(async () => {
    await client?.disconnect();
    client = null;
  });

  it('an anonymous table publishes no account id or username, seated or watching', async () => {
    client = await connected(true);
    await client.updatePresence({ seatNumber: 3, status: 'sitting' });
    expect(channels[0].track).toHaveBeenCalledTimes(2);
    expect(wireText()).not.toContain(ACCOUNT);
    expect(wireText()).not.toContain('RealName');
    expect(channels[0].track.mock.calls[1][0]).toMatchObject({ seatNumber: 3, status: 'sitting' });
  });

  it('a table whose anonymity is not known yet publishes no identity', async () => {
    client = await connected(null);
    await client.updatePresence({ seatNumber: 2, status: 'sitting' });
    expect(wireText()).not.toContain(ACCOUNT);
    expect(wireText()).not.toContain('RealName');
  });

  it('the presence key is never the account id', async () => {
    client = await connected(false);
    const key = (configs[0] as { config: { presence: { key: string } } }).config.presence.key;
    expect(key).not.toBe(ACCOUNT);
    expect(key).toMatch(/^viewer-/);
  });

  it('an observer at an ordinary table publishes no identity', async () => {
    client = await connected(false);
    expect(channels[0].track.mock.calls[0][0]).not.toHaveProperty('userId');
    expect(wireText()).not.toContain(ACCOUNT);
  });

  it('a seated player at an ordinary table still publishes the name the felt shows', async () => {
    client = await connected(false);
    await client.updatePresence({ seatNumber: 4, status: 'sitting' });
    expect(channels[0].track.mock.calls[1][0]).toMatchObject({
      userId: ACCOUNT,
      username: 'RealName',
      seatNumber: 4,
      status: 'sitting',
    });
  });

  it('learning a table is anonymous replaces an identifying entry at once', async () => {
    client = await connected(false);
    await client.updatePresence({ seatNumber: 4, status: 'sitting' });
    client.setAnonymity(true);
    await flush();
    const last = channels[0].track.mock.calls.at(-1)![0];
    expect(last).toMatchObject({ seatNumber: 4, status: 'sitting' });
    expect(last).not.toHaveProperty('userId');
    expect(last).not.toHaveProperty('username');
  });

  it('chat and action frames carry no account id unless the table is known not anonymous', async () => {
    client = await connected(true);
    await client.sendChat('hi');
    await client.sendAction('fold', {});
    expect(wireText()).not.toContain(ACCOUNT);
    expect(wireText()).not.toContain('RealName');
  });
});

describe('the sender of a table broadcast', () => {
  function registered(tableId: string) {
    const c = makeChannel();
    roomService.registerChannel(tableId, c as never);
    return c;
  }

  it('at an anonymous table a throw, reaction or show-cards carries no account id', async () => {
    const c = registered('anon-table');
    roomService.setTableAnonymity('anon-table', true);
    await roomService.sendChat('anon-table', ACCOUNT, '[THROW:tomato:2]', 'evt');
    await roomService.sendChat('anon-table', ACCOUNT, '[REACTION:x:3]');
    await roomService.broadcastAction('anon-table', 3, 'fold' as never, 0, ACCOUNT);
    expect(JSON.stringify(c.send.mock.calls)).not.toContain(ACCOUNT);
    expect(c.send.mock.calls[0][0].payload.sender).toBe(ANONYMOUS_SENDER);
  });

  it('while anonymity is unknown the sender is withheld', async () => {
    const c = registered('unknown-table');
    await roomService.sendChat('unknown-table', ACCOUNT, '[SHOW_CARDS]');
    expect(c.send.mock.calls[0][0].payload.sender).toBe(ANONYMOUS_SENDER);
  });

  it('at a table known not to be anonymous the sender is the account, so the throw starts at its seat', async () => {
    const c = registered('open-table');
    roomService.setTableAnonymity('open-table', false);
    await roomService.sendChat('open-table', ACCOUNT, '[THROW:tomato:2]', 'evt');
    expect(c.send.mock.calls[0][0].payload.sender).toBe(ACCOUNT);
  });
});
