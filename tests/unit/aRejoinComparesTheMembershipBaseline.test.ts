/**
 * A REJOIN COMPARES THE MEMBERSHIP BASELINE, IT NEVER FORGETS IT (2026-11-29)
 *
 * Measured cause, part of Dan's Player Management "KEEPS RESETTING": the
 * account channel rejoins on every tab return, and its SUBSCRIBED handler
 * cleared the club_members baseline. The next ordinary write to the viewer's
 * own row - a buy-in moving chip_balance - was then a "first sighting" and
 * went out as CLUB_UPDATED, which every open tab reads as "your access in this
 * club may have changed": the workspace re-verified, the cashier statement was
 * revoked, the operations figures re-read.
 *
 * Now the baseline outlives a reconnect of the same account, a rejoin reads
 * the account's own rows once and reports only what differs, and a
 * club_identity_changed that is a presentation edit is not a club removal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  channels: [] as any[],
  emit: vi.fn(),
  rows: [] as Array<Record<string, unknown>> | null,
  reads: 0,
  pending: null as null | { resolve: () => void },
  holdRead: false,
}));

vi.mock('../../src/lib/subscribeRealtime', () => ({
  subscribeRealtime: (channel: any, callback: any, signal: AbortSignal) => {
    if (!signal.aborted) channel.subscribe(callback);
  },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => {
      const channel = {
        bindings: [] as any[],
        status: (_status: string) => {},
        on: vi.fn((_type, config, callback) => {
          channel.bindings.push({ config, callback });
          return channel;
        }),
        subscribe: vi.fn((callback) => {
          channel.status = callback;
          return channel;
        }),
        unsubscribe: vi.fn(),
      };
      fixture.channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(),
    from: (table: string) => {
      if (table !== 'club_members') throw new Error(`unexpected table ${table}`);
      const query = {
        select: () => query,
        eq: () => query,
        abortSignal: () => {
          fixture.reads += 1;
          const answer = () =>
            fixture.rows === null
              ? { data: null, error: { code: '503', message: 'fetch failed' } }
              : { data: fixture.rows.map((row) => ({ ...row })), error: null };
          if (!fixture.holdRead) return Promise.resolve(answer());
          return new Promise((resolve) => {
            fixture.pending = { resolve: () => resolve(answer()) };
          });
        },
      };
      return query;
    },
  },
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: fixture.emit } }));
import { postgresSyncHooks } from '../../src/services/PostgresSyncHooks';

const live = (overrides: Record<string, unknown> = {}) => ({
  club_id: 'club-a',
  user_id: 'user-a',
  chip_balance: 100,
  promo_balance: 10,
  locked_chips: 20,
  role: 'member',
  status: 'active',
  is_active: true,
  credit_limit: 0,
  departed_at: null,
  ...overrides,
});
/* What PostgREST answers for the same row: numerics as strings, the time in
   another spelling. The comparison must not read that as a change. */
const read = (overrides: Record<string, unknown> = {}) => ({
  club_id: 'club-a',
  chip_balance: '100',
  promo_balance: '10.00',
  locked_chips: 20,
  role: 'member',
  status: 'active',
  is_active: true,
  credit_limit: '0',
  departed_at: null,
  ...overrides,
});
const channel = () => fixture.channels.at(-1);
const member = () =>
  channel().bindings.find((b: any) => b.config.table === 'club_members').callback;
const recipient = () =>
  channel().bindings.find((b: any) => b.config.table === 'game_management_events').callback;
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  vi.advanceTimersByTime(350);
};
const emitted = () => fixture.emit.mock.calls.map(([type, payload]) => [type, payload]);
const kinds = () => fixture.emit.mock.calls.map(([type]) => type);

beforeEach(async () => {
  vi.useFakeTimers();
  postgresSyncHooks.destroy();
  fixture.channels.length = 0;
  fixture.emit.mockClear();
  fixture.rows = [read()];
  fixture.reads = 0;
  fixture.holdRead = false;
  fixture.pending = null;
  postgresSyncHooks.init('user-a');
  channel().status('SUBSCRIBED');
  await settle();
  fixture.emit.mockClear();
});
afterEach(() => {
  postgresSyncHooks.destroy();
  vi.useRealTimers();
});

describe('a rejoin compares the membership baseline', () => {
  it('the first subscription seeds the baseline from one read, without a club change', async () => {
    postgresSyncHooks.destroy();
    fixture.channels.length = 0;
    fixture.emit.mockClear();
    postgresSyncHooks.init('user-a');
    channel().status('SUBSCRIBED');
    await settle();
    expect(fixture.reads).toBe(2);
    expect(kinds()).not.toContain('CLUB_UPDATED');
    // A first sighting still catches the balance up once.
    expect(kinds()).toContain('BALANCE_UPDATED');
  });

  it('a buy-in after a rejoin is a balance change, never a club change', async () => {
    channel().status('SUBSCRIBED');
    await settle();
    expect(emitted()).toEqual([['REALTIME_CONNECTED', expect.any(Object)]]);
    fixture.emit.mockClear();
    member()({ eventType: 'UPDATE', new: live({ chip_balance: 60 }) });
    await settle();
    expect(emitted()).toEqual([
      ['BALANCE_UPDATED', { source: 'postgres_sync_membership', userId: 'user-a' }],
    ]);
  });

  it('a reconnect of the same account (wake, backoff, token refresh) keeps the baseline', async () => {
    postgresSyncHooks.reconnect('user-a');
    channel().status('SUBSCRIBED');
    await settle();
    fixture.emit.mockClear();
    member()({ eventType: 'UPDATE', new: live({ chip_balance: 40 }) });
    await settle();
    expect(kinds()).toEqual(['BALANCE_UPDATED']);
  });

  it('reports a role changed while the channel was down, for that club only', async () => {
    fixture.rows = [read({ role: 'agent' }), read({ club_id: 'club-b' })];
    channel().status('SUBSCRIBED');
    await settle();
    expect(emitted()).toContainEqual(['CLUB_UPDATED', { clubId: 'club-a' }]);
    expect(emitted()).not.toContainEqual(['CLUB_UPDATED', { clubId: 'club-b' }]);
  });

  it('reports a balance that moved while the channel was down, and nothing when none did', async () => {
    channel().status('SUBSCRIBED');
    await settle();
    expect(kinds()).not.toContain('BALANCE_UPDATED');
    fixture.rows = [read({ chip_balance: '75' })];
    channel().status('SUBSCRIBED');
    await settle();
    expect(emitted()).toContainEqual([
      'BALANCE_UPDATED',
      { source: 'postgres_sync_connected', userId: 'user-a' },
    ]);
    expect(kinds()).not.toContain('CLUB_UPDATED');
  });

  it('a membership gone while the channel was down asks the club pages again', async () => {
    fixture.rows = [];
    channel().status('SUBSCRIBED');
    await settle();
    expect(emitted()).toContainEqual(['CLUB_UPDATED', { clubId: 'club-a' }]);
  });

  it('a read that fails keeps the baseline and sends only the balance catch-up', async () => {
    fixture.rows = null;
    channel().status('SUBSCRIBED');
    await settle();
    expect(kinds()).toContain('BALANCE_UPDATED');
    expect(kinds()).not.toContain('CLUB_UPDATED');
    fixture.emit.mockClear();
    member()({ eventType: 'UPDATE', new: live({ chip_balance: 90 }) });
    await settle();
    expect(kinds()).toEqual(['BALANCE_UPDATED']);
  });

  it('a live change that lands while the read is out is not undone by the read', async () => {
    fixture.holdRead = true;
    channel().status('SUBSCRIBED');
    member()({ eventType: 'UPDATE', new: live({ role: 'agent' }) });
    await settle();
    expect(emitted()).toContainEqual(['CLUB_UPDATED', { clubId: 'club-a' }]);
    fixture.emit.mockClear();
    // The read was taken before the change: it must not become the baseline.
    fixture.pending?.resolve();
    await settle();
    expect(kinds()).not.toContain('CLUB_UPDATED');
    member()({ eventType: 'UPDATE', new: live({ role: 'agent', chip_balance: 55 }) });
    await settle();
    expect(kinds()).toEqual(['BALANCE_UPDATED']);
  });

  it('a different account starts from nothing', async () => {
    postgresSyncHooks.init('user-b');
    fixture.rows = [read({ club_id: 'club-a' })];
    fixture.emit.mockClear();
    channel().status('SUBSCRIBED');
    await settle();
    expect(kinds()).not.toContain('CLUB_UPDATED');
  });
});

describe('club_identity_changed means what the database means by it', () => {
  it('a retirement addressed to this member removes the club from the page', () => {
    recipient()({
      new: {
        event_type: 'club_identity_changed',
        club_id: 'club-a',
        payload: { operation: 'retire', lifecycle_status: 'retired', records_retained: true },
      },
    });
    expect(kinds()).toContain('CLUB_LEFT');
    expect(kinds()).toContain('GAME_MANAGEMENT_ACCESS_CHANGED');
  });

  it('a presentation edit (tagline, lobby message, description) is a club update and nothing more', async () => {
    recipient()({
      new: {
        event_type: 'club_identity_changed',
        club_id: 'club-a',
        payload: { operation: 'update' },
      },
    });
    await settle();
    expect(emitted()).toEqual([['CLUB_UPDATED', { clubId: 'club-a' }]]);
    // The membership baseline is untouched: the next buy-in is a balance change.
    fixture.emit.mockClear();
    member()({ eventType: 'UPDATE', new: live({ chip_balance: 70 }) });
    await settle();
    expect(kinds()).toEqual(['BALANCE_UPDATED']);
  });
});
