import { reconnectDelayMs } from './enginePgSession.js';

/**
 * ENGINE-ONLY CHANGE FEED AS PRIVATE REALTIME BROADCAST (2026-12-05).
 *
 * `cash_cluster_events` in `supabase_realtime` had only one subscriber: this
 * engine (`LightningOperatorEvents`). Realtime's WAL poller decoded and
 * RLS-checked every change to it (104.8M of the 116M published changes between
 * 2026-10-04 and 2026-12-05, including ~3,000/min retention deletes and ~22
 * per-seat/tick inserts per Lightning hand). Migration
 * 20261205191347_engine_change_feeds_broadcast_to_the_engine adds an AFTER
 * INSERT trigger on `cash_cluster_events` (filtered to exclude duplicate
 * same-transaction per-seat/instance sub-events and no-op matcher retries) that
 * calls `realtime.send` onto the private topic `engine:change-feed` with
 * exactly the fields `LightningOperatorEvents` reads. Realtime streams
 * committed messages in commit order over its pgoutput slot: no wal2json, no
 * apply_rls, no retention-delete decoding, and fewer Realtime messages per
 * Lightning hand than `postgres_changes` delivered.
 *
 * Low-volume tournament engine feeds (`tournament_manager_wakes`,
 * `tournament_bounty_obligations`, `tournament_deal_votes`, ~90/min combined)
 * deliberately remain on `postgres_changes` so tournaments stay untouched and
 * their billed Realtime message count is not doubled (1 sent + 1 received vs 1
 * postgres_changes delivery).
 *
 * This is a SIGNAL transport, as postgres_changes was. Neither replays: a
 * message sent while nobody listened is gone. `LightningOperatorEvents`
 * therefore keeps its operator resync on every `connected` transition here. Its
 * `postgres_changes` fallback is behind the runtime setting
 * lightning.operatorEventsDatabaseFallback, compiled off since 2026-12-07, when
 * `cash_cluster_events` left the publication (migration 20261207164003).
 */

export const ENGINE_CHANGE_FEED_TOPIC = 'engine:change-feed';

export const ENGINE_CHANGE_FEED_CHANNELS = {
  cashClusterEvents: 'ca_cash_cluster_events',
} as const;

export type EngineChangeFeedChannel =
  (typeof ENGINE_CHANGE_FEED_CHANNELS)[keyof typeof ENGINE_CHANGE_FEED_CHANNELS];

const CHANNELS = Object.values(ENGINE_CHANGE_FEED_CHANNELS) as EngineChangeFeedChannel[];

export type EngineChangeFeedListener = (row: Record<string, unknown>) => void;
export type EngineChangeFeedStateListener = (connected: boolean) => void;

/** The slice of a realtime-js channel this feed uses. */
export interface FeedRealtimeChannel {
  on(
    type: 'broadcast',
    filter: { event: string },
    callback: (message: { payload?: unknown }) => void
  ): FeedRealtimeChannel;
  subscribe(callback: (status: string, err?: Error) => void): unknown;
}

/** The slice of a Supabase client this feed uses. */
export interface FeedRealtimeClient {
  channel(topic: string, options: { config: { private: boolean } }): FeedRealtimeChannel;
  removeChannel(channel: never): Promise<unknown> | unknown;
}

export type EngineChangeFeedOptions = {
  client: FeedRealtimeClient;
  random?: () => number;
  onError?: (error: Error, site: string) => void;
};

export class EngineChangeFeed {
  private channel: FeedRealtimeChannel | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempt = 0;
  private connected = false;
  /** Serialises remove-then-recreate: the client keys channels by topic. */
  private releasing: Promise<unknown> = Promise.resolve();
  private readonly rowListeners = new Map<string, Set<EngineChangeFeedListener>>();
  private readonly stateListeners = new Set<EngineChangeFeedStateListener>();
  private readonly messages = new Map<string, number>();
  private connectsTotal = 0;
  private disconnectsTotal = 0;
  private malformedTotal = 0;

  constructor(private readonly options: EngineChangeFeedOptions) {}

  get isConnected(): boolean {
    return this.connected;
  }

  /** Register a row handler for one event. Returns an unsubscribe function. */
  on(channel: EngineChangeFeedChannel, listener: EngineChangeFeedListener): () => void {
    let set = this.rowListeners.get(channel);
    if (!set) this.rowListeners.set(channel, (set = new Set()));
    set.add(listener);
    return () => set!.delete(listener);
  }

  /**
   * Observe connected/disconnected transitions. `true` is the moment to run a
   * durable catch-up: messages are only delivered from here on.
   */
  onState(listener: EngineChangeFeedStateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.open();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.setConnected(false);
    await this.release();
  }

  private async open(): Promise<void> {
    await this.releasing;
    if (this.stopped || this.channel) return;
    const { client } = this.options;
    let channel: FeedRealtimeChannel;
    try {
      channel = client.channel(ENGINE_CHANGE_FEED_TOPIC, { config: { private: true } });
      for (const event of CHANNELS)
        channel = channel.on('broadcast', { event }, (message) =>
          this.deliver(channel, event, message?.payload)
        );
    } catch (error) {
      this.options.onError?.(error as Error, 'EngineChangeFeed.open_failed');
      this.schedule();
      return;
    }
    this.channel = channel;
    channel.subscribe((status, err) => {
      if (this.channel !== channel) return; // a retired channel's late status
      if (status === 'SUBSCRIBED') {
        this.attempt = 0;
        this.connectsTotal++;
        // Listening from here on: consumers resync their durable state now.
        this.setConnected(true);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (status !== 'CLOSED' || this.connected)
          this.options.onError?.(
            new Error(`engine change feed ${status}${err ? `: ${err.message}` : ''}`),
            'EngineChangeFeed.channel_lost'
          );
        // Retire and recreate on the same topic after the old one is removed:
        // realtime-js only rejoins on a live socket and can wedge for ever
        // (GameServer, 2026-10-15), and subscribe() reopens the socket.
        this.setConnected(false);
        void this.release();
        this.schedule();
      }
    });
  }

  private deliver(channel: FeedRealtimeChannel, event: string, payload: unknown): void {
    if (this.channel !== channel || !this.connected) return;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      this.malformedTotal++;
      return;
    }
    this.messages.set(event, (this.messages.get(event) ?? 0) + 1);
    for (const listener of this.rowListeners.get(event) ?? []) {
      try {
        listener(payload as Record<string, unknown>);
      } catch {
        /* A handler's own failure is reported by the handler. */
      }
    }
  }

  private release(): Promise<unknown> {
    const channel = this.channel;
    this.channel = null;
    if (!channel) return this.releasing;
    this.releasing = this.releasing
      .then(() => this.options.client.removeChannel(channel as never))
      .catch((error) => this.options.onError?.(error as Error, 'EngineChangeFeed.remove_failed'));
    return this.releasing;
  }

  private setConnected(next: boolean): void {
    if (this.connected === next) return;
    this.connected = next;
    if (!next) this.disconnectsTotal++;
    for (const listener of this.stateListeners) {
      try {
        listener(next);
      } catch {
        /* A consumer's own failure is reported by the consumer. */
      }
    }
  }

  private schedule(): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(
      () => {
        this.retry = null;
        void this.open();
      },
      reconnectDelayMs(this.attempt++, this.options.random)
    );
    this.retry.unref?.();
  }

  toPrometheus(): string[] {
    const lines = [
      '# HELP poker_engine_change_feed_connected 1 while the engine:change-feed broadcast channel is SUBSCRIBED.',
      '# TYPE poker_engine_change_feed_connected gauge',
      `poker_engine_change_feed_connected ${this.connected ? 1 : 0}`,
      '# HELP poker_engine_change_feed_connects_total Times the change feed channel reached SUBSCRIBED since process start.',
      '# TYPE poker_engine_change_feed_connects_total counter',
      `poker_engine_change_feed_connects_total ${this.connectsTotal}`,
      '# HELP poker_engine_change_feed_disconnects_total Times the change feed channel was lost since process start.',
      '# TYPE poker_engine_change_feed_disconnects_total counter',
      `poker_engine_change_feed_disconnects_total ${this.disconnectsTotal}`,
      '# HELP poker_engine_change_feed_malformed_total Messages discarded as malformed.',
      '# TYPE poker_engine_change_feed_malformed_total counter',
      `poker_engine_change_feed_malformed_total ${this.malformedTotal}`,
      '# HELP poker_engine_change_feed_messages_total Messages received per event.',
      '# TYPE poker_engine_change_feed_messages_total counter',
    ];
    for (const event of CHANNELS)
      lines.push(
        `poker_engine_change_feed_messages_total{event="${event}"} ${this.messages.get(event) ?? 0}`
      );
    return lines;
  }
}
