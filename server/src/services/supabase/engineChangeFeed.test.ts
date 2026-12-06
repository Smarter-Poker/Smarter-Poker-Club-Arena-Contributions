import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ENGINE_CHANGE_FEED_CHANNELS,
  ENGINE_CHANGE_FEED_TOPIC,
  EngineChangeFeed,
  type FeedRealtimeChannel,
} from './engineChangeFeed.js';

type Handler = (message: { payload?: unknown }) => void;
class FakeChannel implements FeedRealtimeChannel {
  handlers = new Map<string, Handler>();
  status: ((status: string, err?: Error) => void) | null = null;
  constructor(
    public topic: string,
    public options: unknown
  ) {}
  on(_type: 'broadcast', filter: { event: string }, callback: Handler) {
    this.handlers.set(filter.event, callback);
    return this;
  }
  subscribe(callback: (status: string, err?: Error) => void) {
    this.status = callback;
    return this;
  }
  send(event: string, payload: unknown) {
    this.handlers.get(event)?.({ payload });
  }
}

function harness() {
  const channels: FakeChannel[] = [];
  const removed: FakeChannel[] = [];
  const errors: string[] = [];
  const client = {
    channel: vi.fn((topic: string, options: unknown) => {
      // The real client keys channels by topic: a second live one is a bug.
      expect(channels.filter((c) => !removed.includes(c))).toHaveLength(0);
      const channel = new FakeChannel(topic, options);
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(async (channel: FakeChannel) => {
      removed.push(channel);
      return 'ok';
    }),
  };
  const feed = new EngineChangeFeed({
    client: client as any,
    random: () => 0.5,
    onError: (_e, site) => errors.push(site),
  });
  const states: boolean[] = [];
  feed.onState((connected) => states.push(connected));
  return { feed, client, channels, removed, states, errors };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('engine change feed (private broadcast transport for cash_cluster_events)', () => {
  it('joins one PRIVATE channel on the engine topic for ca_cash_cluster_events only, and is connected only on SUBSCRIBED', async () => {
    const { feed, channels, states, removed } = harness();
    feed.start();
    await flush();
    expect(channels).toHaveLength(1);
    expect(channels[0].topic).toBe(ENGINE_CHANGE_FEED_TOPIC);
    expect(channels[0].options).toEqual({ config: { private: true } });
    expect([...channels[0].handlers.keys()]).toEqual(['ca_cash_cluster_events']);
    expect(feed.isConnected).toBe(false);
    channels[0].status!('SUBSCRIBED');
    expect(states).toEqual([true]);
    expect(feed.isConnected).toBe(true);
    await feed.stop();
    expect(states).toEqual([true, false]);
    expect(removed).toEqual([channels[0]]);
  });

  it('delivers each message synchronously, in arrival (commit) order', async () => {
    const { feed, channels } = harness();
    const events: Array<Record<string, unknown>> = [];
    feed.on(ENGINE_CHANGE_FEED_CHANNELS.cashClusterEvents, (row) => events.push(row));
    feed.start();
    await flush();
    channels[0].status!('SUBSCRIBED');
    const rows = [1, 2, 3].map((id) => ({
      id,
      game_id: 'cluster-1',
      kind: 'lightning_hand_formed',
      at: '2026-12-05T19:00:00+00:00',
    }));
    for (const row of rows) channels[0].send('ca_cash_cluster_events', row);
    // No await between send and assertion: zero added latency.
    expect(events).toEqual(rows);
    expect(feed.toPrometheus().join('\n')).toContain(
      'poker_engine_change_feed_messages_total{event="ca_cash_cluster_events"} 3'
    );
    await feed.stop();
  });

  it('discards malformed payloads and never delivers before SUBSCRIBED (the resync on subscribe covers that gap)', async () => {
    const { feed, channels } = harness();
    const seen: unknown[] = [];
    feed.on(ENGINE_CHANGE_FEED_CHANNELS.cashClusterEvents, (row) => seen.push(row));
    feed.start();
    await flush();
    channels[0].send('ca_cash_cluster_events', { id: 1 });
    expect(seen).toEqual([]);
    channels[0].status!('SUBSCRIBED');
    channels[0].send('ca_cash_cluster_events', 'not an object');
    channels[0].send('ca_cash_cluster_events', [1, 2]);
    channels[0].send('ca_cash_cluster_events', undefined);
    expect(seen).toEqual([]);
    expect(feed.toPrometheus().join('\n')).toContain('poker_engine_change_feed_malformed_total 3');
    await feed.stop();
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])(
    'a %s reports disconnected, removes the channel BEFORE recreating it, and reconnects (the resync cue)',
    async (status) => {
      vi.useFakeTimers();
      const { feed, channels, removed, states, errors } = harness();
      const seen: unknown[] = [];
      feed.on(ENGINE_CHANGE_FEED_CHANNELS.cashClusterEvents, (row) => seen.push(row));
      feed.start();
      await flush();
      channels[0].status!('SUBSCRIBED');
      channels[0].status!(status);
      expect(states).toEqual([true, false]);
      expect(errors).toEqual(['EngineChangeFeed.channel_lost']);
      await vi.advanceTimersByTimeAsync(1_000);
      await flush();
      expect(removed).toEqual([channels[0]]);
      expect(channels).toHaveLength(2);
      channels[1].status!('SUBSCRIBED');
      expect(states).toEqual([true, false, true]);
      // A late status or frame from the retired channel is ignored.
      channels[0].status!('CHANNEL_ERROR');
      channels[0].send('ca_cash_cluster_events', { id: 'a', kind: 'operator_pause' });
      expect(states).toEqual([true, false, true]);
      expect(seen).toEqual([]);
      channels[1].send('ca_cash_cluster_events', { id: 'b', kind: 'operator_pause' });
      expect(seen).toEqual([{ id: 'b', kind: 'operator_pause' }]);
      await feed.stop();
    }
  );

  it('a join that never succeeds keeps retrying with backoff and never claims to be connected', async () => {
    vi.useFakeTimers();
    const { feed, channels, states } = harness();
    feed.start();
    await flush();
    channels[0].status!('CHANNEL_ERROR', new Error('Unauthorized'));
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    channels[1].status!('CHANNEL_ERROR');
    await vi.advanceTimersByTimeAsync(2_000);
    await flush();
    expect(channels).toHaveLength(3);
    expect(states).toEqual([]);
    await feed.stop();
    // Nothing reopens after stop.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(channels).toHaveLength(3);
  });
});

describe('the broadcast trigger sends only cash_cluster_events rows the operator or top-up path needs', () => {
  it('pins the topic, event, payload fields, noisy-subrow filter and untouched tournament tables of migration 20261205191347', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const sql = readFileSync(
      join(
        process.cwd(),
        '..',
        'supabase/migrations/20261205191347_engine_change_feeds_broadcast_to_the_engine.sql'
      ),
      'utf8'
    );
    expect(sql).toContain(`'${ENGINE_CHANGE_FEED_CHANNELS.cashClusterEvents}'`);
    expect(sql.replace(/\s+/g, ' ')).toContain(
      "jsonb_build_object('id', v_row->'id', 'game_id', v_row->'game_id', 'kind', v_row->'kind', 'at', v_row->'at')"
    );
    // Skips redundant same-transaction per-seat/instance sub-events and no-op matcher retries.
    for (const skipped of [
      'pool_player_reserved',
      'pool_player_released',
      'instance_completed',
      'matcher_assignment',
      'matcher_pass',
      'lightning_matcher_retry',
      'hand_number_bound',
    ]) {
      expect(sql).toContain(`'${skipped}'`);
    }
    // Private broadcast on the fixed engine topic; never the notify lock.
    expect(sql).toContain(
      `PERFORM realtime.send(v_payload, 'ca_cash_cluster_events', '${ENGINE_CHANGE_FEED_TOPIC}', true);`
    );
    const code = sql.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/pg_notify|\bNOTIFY\s/i);
    // Tournaments stay completely untouched on postgres_changes.
    expect(code).not.toMatch(
      /tournament_manager_wakes|tournament_bounty_obligations|tournament_deal_votes/
    );
    // Every writing role reaches realtime.messages; nobody may call it directly.
    expect(code).toContain('SECURITY DEFINER');
    expect(code).toContain(
      'REVOKE ALL ON FUNCTION public.trg_notify_engine_change_feed() FROM PUBLIC, anon, authenticated, service_role;'
    );
    // Step 1 drops wallets now and keeps cash_cluster_events in the publication until the listener is live.
    expect(code).toContain('ALTER PUBLICATION supabase_realtime DROP TABLE public.wallets;');
    expect(sql).not.toMatch(/DROP TABLE public\.cash_cluster_events/);
  });
});
