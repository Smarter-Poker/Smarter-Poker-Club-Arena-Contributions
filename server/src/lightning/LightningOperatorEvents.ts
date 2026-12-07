import { parseLightningTopUpReceipt, type LightningTopUpReceipt } from './LightningTopUp.js';
/** Database transaction events reach operators through the engine channel.
 * Raw ledger payloads never leave the service; club membership and each read
 * door retain their existing authorization. No polling supplies updates. */
import type { SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../services/supabase.js';
import { channelHub } from '../hub/ChannelHub.js';
import { tableStateHub } from '../transport/TableStateHub.js';
import { alwaysOnRegistry } from '../observability/engineInstruments.js';
import { reportError } from '../services/errorReporter.js';
import { invalidateClusterMetadata } from '../engine/tableMetadataCache.js';
import {
  ENGINE_CHANGE_FEED_CHANNELS,
  type EngineChangeFeed,
} from '../services/supabase/engineChangeFeed.js';

/** The postgres_changes fallback opens only if the change feed is still down this long. */
export const LIGHTNING_OPERATOR_FALLBACK_GRACE_MS = 5_000;
const RECENT_EVENT_IDS = 512;

/**
 * THE DATABASE-CHANGES FALLBACK IS A SWITCH, COMPILED OFF (2026-12-07).
 * The fallback and the change feed ride the same Realtime socket, so it only
 * ever covered a failure of the broadcast channel alone. Once
 * cash_cluster_events leaves the supabase_realtime publication (migration
 * a_table_only_the_engine_read_leaves_the_realtime_publication) a
 * postgres_changes subscription to it can deliver nothing, and opening one
 * would set the subscription gauge to 1 while no event can arrive. Every feed
 * connect still resyncs the operator screens, and a table re-reads top-up
 * totals on reconnect and on each saved hand.
 * 1 restores the fallback without a release, for use only after the table has
 * been put back in the publication.
 */
export const OPERATOR_EVENTS_DATABASE_FALLBACK_SETTING =
  'lightning.operatorEventsDatabaseFallback' as const;
export const OPERATOR_EVENTS_DATABASE_FALLBACK_COMPILED = 0 as const;

/** Exactly 1 is on. A missing snapshot or key is off. */
export function operatorEventsDatabaseFallbackFrom(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): boolean {
  return snapshot?.values?.[OPERATOR_EVENTS_DATABASE_FALLBACK_SETTING] === 1;
}

const subscription = alwaysOnRegistry.gauge(
  'poker_lightning_operator_subscription',
  'Lightning operator event subscription is active'
);

export class LightningOperatorEvents {
  private channel: RealtimeChannel | null = null;
  private generation = 0;
  private channelGeneration = 0;
  private clubs = new Map<string, string>();
  private feedOff: Array<() => void> = [];
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private recentIds = new Set<string>();
  constructor(
    private db: SupabaseClient = supabase,
    private send = (clubId: string, event: Record<string, unknown>) =>
      channelHub.broadcastToClub(clubId, { type: 'CLUB_EVENT', clubId, event }),
    private topUp = (receipt: LightningTopUpReceipt) => {
      tableStateHub.emitEvent(receipt.pool_session_id, {
        type: 'lightning_top_up_completed',
        ...receipt,
      });
    },
    /**
     * cash_cluster_events over the engine change feed (a private Realtime
     * broadcast, 2026-12-05). When given, postgres_changes is opened only
     * while the feed is down and only if `fallbackAllowed` says so (compiled
     * off since 2026-12-07); every feed connect resyncs the operator screens
     * exactly as a Realtime SUBSCRIBED did.
     */
    private feed: EngineChangeFeed | null = null,
    private fallbackGraceMs = LIGHTNING_OPERATOR_FALLBACK_GRACE_MS,
    /** Read when the grace ends; false leaves the feed as the only transport. */
    private fallbackAllowed: () => boolean = () => false
  ) {}
  start(): void {
    if (!this.feed) {
      this.startRealtime();
      return;
    }
    if (this.feedOff.length) return;
    this.feedOff.push(
      this.feed.on(ENGINE_CHANGE_FEED_CHANNELS.cashClusterEvents, (row) => {
        void this.publish(row, this.generation);
      }),
      this.feed.onState((connected) => {
        if (!this.feedOff.length) return;
        if (connected) {
          this.clearFallbackTimer();
          void this.stopRealtime();
          subscription.set(1);
          this.resync();
        } else {
          subscription.set(0);
          this.armFallback();
        }
      })
    );
    this.feed.start();
    if (this.feed.isConnected) {
      subscription.set(1);
      this.resync();
    } else this.armFallback();
  }
  private armFallback(): void {
    if (this.fallbackTimer || this.channel) return;
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null;
      if (!this.feed?.isConnected && this.feedOff.length && this.fallbackAllowed())
        this.startRealtime();
    }, this.fallbackGraceMs);
    this.fallbackTimer.unref?.();
  }
  private clearFallbackTimer(): void {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
  }
  private resync(): void {
    for (const clubId of new Set(this.clubs.values()))
      this.send(clubId, { type: 'lightning_operator_resync' });
  }
  private async stopRealtime(): Promise<void> {
    ++this.channelGeneration; // the retired channel's CLOSED is not an outage
    const channel = this.channel;
    this.channel = null;
    if (channel) await this.db.removeChannel(channel);
  }
  private startRealtime(): void {
    if (this.channel) return;
    const generation = this.generation;
    const channelGeneration = ++this.channelGeneration;
    this.channel = this.db
      .channel('engine-lightning-operator-events')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'cash_cluster_events' },
        (row) => {
          void this.publish(row.new, generation);
        }
      )
      .subscribe((status) => {
        if (generation !== this.generation || channelGeneration !== this.channelGeneration) return;
        if (status === 'SUBSCRIBED') {
          subscription.set(1);
          this.resync();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          subscription.set(0);
          reportError(new Error(status), 'LightningOperatorEvents.subscription');
        }
      });
  }
  async stop(): Promise<void> {
    ++this.generation;
    subscription.set(0);
    this.clearFallbackTimer();
    for (const off of this.feedOff.splice(0)) off();
    const channel = this.channel;
    this.channel = null;
    this.clubs.clear();
    this.recentIds.clear();
    if (channel) await this.db.removeChannel(channel);
  }
  /** One event can arrive twice while the transports hand over; deliver it once. */
  private firstSighting(id: unknown): boolean {
    if (id === undefined || id === null) return true;
    const key = String(id);
    if (this.recentIds.has(key)) return false;
    this.recentIds.add(key);
    if (this.recentIds.size > RECENT_EVENT_IDS)
      this.recentIds.delete(this.recentIds.values().next().value!);
    return true;
  }
  async publish(row: Record<string, unknown>, generation = this.generation): Promise<void> {
    if (!this.firstSighting(row.id)) return;
    if (row.kind === 'lightning_top_up_completed') {
      try {
        let payload = row.payload;
        if (payload === undefined && row.id !== undefined && row.id !== null) {
          // A message without its receipt is answered from the row itself.
          const { data, error } = await this.db
            .from('cash_cluster_events')
            .select('payload')
            .eq('id', row.id as string | number)
            .maybeSingle();
          if (error) throw error;
          payload = (data as { payload?: unknown } | null)?.payload;
        }
        const receipt = parseLightningTopUpReceipt(payload);
        if (receipt.status === 'pending') throw new Error('Nonterminal Lightning Top Up Event');
        if (generation === this.generation) this.topUp(receipt);
      } catch (error) {
        reportError(error, 'LightningOperatorEvents.top_up');
      }
      return;
    }
    const clusterId = row.game_id;
    if (typeof clusterId !== 'string' || typeof row.kind !== 'string') return;
    try {
      let clubId = this.clubs.get(clusterId);
      if (!clubId) {
        const { data, error } = await this.db
          .from('cash_games')
          .select('club_id')
          .eq('id', clusterId)
          .maybeSingle();
        if (error) throw error;
        if (typeof data?.club_id !== 'string') return;
        clubId = data.club_id;
        if (generation !== this.generation) return;
        // The live fleet is bounded, and removed clusters cannot accumulate forever.
        if (this.clubs.size >= 10_000) this.clubs.delete(this.clubs.keys().next().value!);
        this.clubs.set(clusterId, clubId);
      }
      if (generation !== this.generation) return;
      invalidateClusterMetadata(clusterId);
      this.send(clubId, {
        type: 'lightning_operator_changed',
        clusterId,
        kind: row.kind,
        eventId: row.id,
        timestamp: row.at,
      });
    } catch (error) {
      reportError(error, 'LightningOperatorEvents.publish');
    }
  }
}
