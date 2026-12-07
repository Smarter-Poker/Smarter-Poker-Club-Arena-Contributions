import { describe, expect, it, vi } from 'vitest';
import {
  LightningOperatorEvents,
  OPERATOR_EVENTS_DATABASE_FALLBACK_SETTING,
  operatorEventsDatabaseFallbackFrom,
} from './LightningOperatorEvents.js';
vi.mock('../services/supabase.js', () => ({ supabase: {} }));
vi.mock('../hub/ChannelHub.js', () => ({ channelHub: {} }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
function fixture() {
  let insert: (row: any) => void = () => undefined;
  let status: (s: string) => void = () => undefined;
  const lookup = vi.fn().mockResolvedValue({ data: { club_id: 'club-a' }, error: null });
  const channel = {
    on: vi.fn((_type, _filter, cb) => {
      insert = cb;
      return channel;
    }),
    subscribe: vi.fn((cb) => {
      status = cb;
      return channel;
    }),
  };
  const db = {
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(),
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: lookup }) }) })),
  };
  const send = vi.fn();
  return {
    db,
    lookup,
    send,
    insert: (row: any) => insert({ new: row }),
    status: (s: string) => status(s),
  };
}
describe('operator transaction event bridge', () => {
  it('sends only identifiers to the owning club, never private ledger payloads', async () => {
    const f = fixture();
    const events = new LightningOperatorEvents(f.db as any, f.send);
    events.start();
    f.insert({
      game_id: 'cluster-a',
      kind: 'operator_pause',
      id: 'event-a',
      at: 'now',
      payload: { cards: ['As'], user_id: 'private' },
    });
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    expect(f.send).toHaveBeenCalledWith('club-a', {
      type: 'lightning_operator_changed',
      clusterId: 'cluster-a',
      kind: 'operator_pause',
      eventId: 'event-a',
      timestamp: 'now',
    });
    f.status('SUBSCRIBED');
    expect(f.send).toHaveBeenLastCalledWith('club-a', { type: 'lightning_operator_resync' });
    await events.stop();
    expect(f.db.removeChannel).toHaveBeenCalledOnce();
  });
  it('discards a lookup completed after stop', async () => {
    const f = fixture();
    let resolve!: (v: any) => void;
    f.lookup.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
    const events = new LightningOperatorEvents(f.db as any, f.send);
    events.start();
    f.insert({ game_id: 'cluster-a', kind: 'operator_drain' });
    await events.stop();
    resolve({ data: { club_id: 'club-a' }, error: null });
    await Promise.resolve();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('does not broadcast a failed or missing club lookup', async () => {
    const f = fixture();
    f.lookup.mockResolvedValue({ data: null, error: new Error('unavailable') } as any);
    const events = new LightningOperatorEvents(f.db as any, f.send);
    await events.publish({ game_id: 'cluster-a', kind: 'operator_pause' });
    expect(f.send).not.toHaveBeenCalled();
  });
});

describe('private original top-up completion delivery', () => {
  it('delivers a validated terminal receipt only to its own room callback', async () => {
    const f = fixture(),
      topUp = vi.fn();
    const events = new LightningOperatorEvents(f.db as any, f.send, topUp);
    const receipt = {
      success: true,
      status: 'applied',
      queued: false,
      charged: true,
      applied: 30,
      requested: 30,
      request_id: 'original01',
      table_id: 'anchor',
      user_id: 'user',
      pool_session_id: 'own-room',
      occupancy_id: 'occupancy',
      stack: 50,
    };
    await events.publish({ kind: 'lightning_top_up_completed', payload: receipt });
    expect(topUp).toHaveBeenCalledWith(receipt);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.lookup).not.toHaveBeenCalled();
    await events.publish({
      kind: 'lightning_top_up_completed',
      payload: { ...receipt, status: 'pending', queued: true, charged: false, applied: 0 },
    });
    expect(topUp).toHaveBeenCalledTimes(1);
  });
});

describe('cash_cluster_events over the engine change feed (2026-12-05)', () => {
  class FakeFeed {
    isConnected = false;
    start = vi.fn();
    rows: Array<(row: Record<string, unknown>) => void> = [];
    states: Array<(connected: boolean) => void> = [];
    on(_channel: string, listener: (row: Record<string, unknown>) => void) {
      this.rows.push(listener);
      return () => (this.rows = this.rows.filter((l) => l !== listener));
    }
    onState(listener: (connected: boolean) => void) {
      this.states.push(listener);
      return () => (this.states = this.states.filter((l) => l !== listener));
    }
    deliver(row: Record<string, unknown>) {
      for (const l of this.rows) l(row);
    }
    set(connected: boolean) {
      this.isConnected = connected;
      for (const l of this.states) l(connected);
    }
  }
  const receipt = {
    success: true,
    status: 'applied',
    queued: false,
    charged: true,
    applied: 30,
    requested: 30,
    request_id: 'original01',
    table_id: 'anchor',
    user_id: 'user',
    pool_session_id: 'own-room',
    occupancy_id: 'occupancy',
    stack: 50,
  };

  it('opens no Realtime channel when the feed is live, and delivers the same operator frame', async () => {
    const f = fixture();
    const feed = new FakeFeed();
    feed.isConnected = true;
    const events = new LightningOperatorEvents(f.db as any, f.send, undefined, feed as any, 10);
    events.start();
    expect(feed.start).toHaveBeenCalledOnce();
    expect(f.db.channel).not.toHaveBeenCalled();
    feed.deliver({ id: 7, game_id: 'cluster-a', kind: 'operator_pause', at: 'now' });
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    expect(f.send).toHaveBeenCalledWith('club-a', {
      type: 'lightning_operator_changed',
      clusterId: 'cluster-a',
      kind: 'operator_pause',
      eventId: 7,
      timestamp: 'now',
    });
    // The same event from a second transport during a hand-over is delivered once.
    await events.publish({ id: 7, game_id: 'cluster-a', kind: 'operator_pause', at: 'now' });
    expect(f.send).toHaveBeenCalledOnce();
    await events.stop();
    expect(feed.rows).toHaveLength(0);
    expect(feed.states).toHaveLength(0);
  });

  it('with the fallback switch off (the compiled default) a feed outage opens no database subscription, and the reconnect resyncs', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T18:00:00Z') });
    try {
      const f = fixture();
      const feed = new FakeFeed();
      feed.isConnected = true;
      const events = new LightningOperatorEvents(f.db as any, f.send, undefined, feed as any, 10);
      events.start();
      feed.deliver({ id: 1, game_id: 'cluster-a', kind: 'operator_drain', at: 'now' });
      await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
      feed.set(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.db.channel).not.toHaveBeenCalled();
      feed.set(true);
      expect(f.send).toHaveBeenLastCalledWith('club-a', { type: 'lightning_operator_resync' });
      expect(operatorEventsDatabaseFallbackFrom(undefined)).toBe(false);
      expect(operatorEventsDatabaseFallbackFrom({ values: {} })).toBe(false);
      expect(
        operatorEventsDatabaseFallbackFrom({
          values: { [OPERATOR_EVENTS_DATABASE_FALLBACK_SETTING]: 1 },
        })
      ).toBe(true);
      await events.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the switch is read when the grace ends, so publishing it needs no restart', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T18:00:00Z') });
    try {
      const f = fixture();
      const feed = new FakeFeed();
      let allowed = false;
      const events = new LightningOperatorEvents(
        f.db as any,
        f.send,
        undefined,
        feed as any,
        10,
        () => allowed
      );
      events.start();
      await vi.advanceTimersByTimeAsync(10);
      expect(f.db.channel).not.toHaveBeenCalled();
      feed.set(true);
      allowed = true;
      feed.set(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(f.db.channel).toHaveBeenCalledOnce();
      await events.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('with the switch on, falls back to Realtime only after the grace while the feed is down, and retires it on connect with a resync', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T18:00:00Z') });
    try {
      const f = fixture();
      const feed = new FakeFeed();
      const events = new LightningOperatorEvents(
        f.db as any,
        f.send,
        undefined,
        feed as any,
        10,
        () => true
      );
      events.start();
      expect(f.db.channel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10);
      expect(f.db.channel).toHaveBeenCalledOnce();
      // Learn one club through the fallback, then hand over.
      f.insert({ id: 1, game_id: 'cluster-a', kind: 'operator_drain', at: 'now' });
      await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
      feed.set(true);
      expect(f.db.removeChannel).toHaveBeenCalledOnce();
      expect(f.send).toHaveBeenLastCalledWith('club-a', { type: 'lightning_operator_resync' });
      // The retired channel's CLOSED is not reported as an outage.
      const { reportError } = await import('../services/errorReporter.js');
      vi.mocked(reportError).mockClear();
      f.status('CLOSED');
      expect(reportError).not.toHaveBeenCalled();
      // Feed lost: the fallback returns after the grace.
      feed.set(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(f.db.channel).toHaveBeenCalledTimes(2);
      await events.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a top-up receipt too large for the NOTIFY is read by its event id', async () => {
    const f = fixture();
    const feed = new FakeFeed();
    feed.isConnected = true;
    const topUp = vi.fn();
    const maybeSingle = vi.fn().mockResolvedValue({ data: { payload: receipt }, error: null });
    const eq = vi.fn(() => ({ maybeSingle }));
    f.db.from = vi.fn(() => ({ select: () => ({ eq }) })) as any;
    const events = new LightningOperatorEvents(f.db as any, f.send, topUp, feed as any, 10);
    events.start();
    feed.deliver({ id: 42, game_id: 'cluster-a', kind: 'lightning_top_up_completed', at: 'now' });
    await vi.waitFor(() => expect(topUp).toHaveBeenCalledWith(receipt));
    expect(f.db.from).toHaveBeenCalledWith('cash_cluster_events');
    expect(eq).toHaveBeenCalledWith('id', 42);
    await events.stop();
  });
});
