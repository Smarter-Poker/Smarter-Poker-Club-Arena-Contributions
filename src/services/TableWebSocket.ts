/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WEBSOCKET CLIENT — Real-Time Game State Sync
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Supabase Realtime + fallback WebSocket client for table state synchronization.
 * Features:
 * - Auto-reconnection with exponential backoff
 * - Presence tracking (who's at the table)
 * - Optimistic updates with server reconciliation
 * - Event-based game state broadcasting
 */

import { RealtimeChannel, RealtimePresenceState } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import { roomService } from './RoomService';
import GameServerAPI from './GameServerAPI';
import { NATIVE_RESUME_EVENT } from '../lib/nativeResume';
import { randomPresenceKey } from '../lib/presenceKey';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type GameEventType =
  | 'PLAYER_JOIN'
  | 'PLAYER_LEAVE'
  | 'PLAYER_SIT'
  | 'PLAYER_STAND'
  | 'GAME_START'
  | 'DEAL_CARDS'
  | 'PLAYER_ACTION'
  | 'BETTING_ROUND'
  | 'SHOWDOWN'
  | 'POT_WIN'
  | 'HAND_COMPLETE'
  | 'CHAT_MESSAGE'
  | 'TABLE_SETTINGS'
  | 'TIMER_UPDATE';

export interface GameEvent {
  type: GameEventType;
  tableId: string;
  handId?: string;
  playerId?: string;
  data: Record<string, unknown>;
  timestamp: number;
  sequence: number;
}

/**
 * WHAT A VIEWER PUBLISHES ABOUT ITSELF ON THE TABLE CHANNEL (2026-12-08).
 *
 * `table:<id>` is a public Realtime channel: anyone holding the public key and
 * the table id can join it and read every presence entry. Presence used to
 * carry every viewer's account id and username, keyed on the account id, at
 * every table, so an anonymous table (`tables.is_anonymous`, where the engine
 * shows `Player <seat>` and aliases every other seat's id) handed each seat's
 * real account to anyone watching the channel, and any table told a listener
 * who was railing it.
 *
 * Presence now never carries identity for an observer, and carries it for a
 * seated viewer only once the engine has said the table is NOT anonymous
 * (`anonymity === false`): that is the one case in which the felt already
 * shows the same name to everyone at the table. Unknown anonymity (before the
 * first engine snapshot) publishes no identity. The presence key is a random
 * token per connection, never the account id. Security review F4.3 / F5.8.
 */
export interface PlayerPresence {
  userId?: string;
  username?: string;
  avatar?: string;
  seatNumber?: number;
  status: 'watching' | 'sitting' | 'away';
  joinedAt: number;
}

export interface TablePresenceState {
  players: PlayerPresence[];
  observers: PlayerPresence[];
  dealerPosition: number;
}

export type EventHandler = (event: GameEvent) => void;
export type PresenceHandler = (state: TablePresenceState) => void;
export type ConnectionHandler = (connected: boolean) => void;

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000]; // Exponential backoff
const WAKE_JITTER_MIN_MS = 50;
const WAKE_JITTER_MAX_MS = 300;

// ═══════════════════════════════════════════════════════════════════════════════
// WEBSOCKET CLIENT CLASS
// Uses the shared Supabase client to avoid "Multiple GoTrueClient instances"
// ═══════════════════════════════════════════════════════════════════════════════

export class TableWebSocket {
  private supabase = supabase;

  private channel: RealtimeChannel | null = null;
  private tableId: string;
  private userId: string;
  private username: string;
  /** false: the engine said this table is not anonymous. true or null: publish no identity. */
  private anonymity: boolean | null;
  /** Random per connection; never the account id (2026-12-08). */
  private readonly presenceKey: string = randomPresenceKey('viewer');
  private presenceSeat: number | undefined = undefined;
  private presenceStatus: PlayerPresence['status'] = 'watching';

  /** Resync attempts before we accept the gap. getTableState resolves null on failure. */
  private static readonly RESYNC_ATTEMPTS = 3;
  private static readonly RESYNC_BASE_DELAY_MS = 400;

  private eventHandlers: Set<EventHandler> = new Set();
  private presenceHandlers: Set<PresenceHandler> = new Set();
  private connectionHandlers: Set<ConnectionHandler> = new Set();

  private isConnected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 2026-08-22: terminal flag. The owning hook creates a fresh instance per
   * mount and calls disconnect() on cleanup — but connect() awaits
   * getSession() BEFORE assigning this.channel, so a disconnect() landing in
   * that window nulled a channel that didn't exist yet and connect() then
   * resumed, creating a subscribed zombie channel nothing could ever remove
   * (duplicate presence + duplicate game_event handlers). The hook's
   * userId/username props churn 2-3 times per table mount, so this raced
   * routinely, not rarely.
   */
  private destroyed = false;

  private lastSequence = -1;
  private pendingEvents: GameEvent[] = [];
  private cleanupWakeListeners: (() => void) | null = null;

  constructor(tableId: string, userId: string, username: string, anonymity: boolean | null = null) {
    this.tableId = tableId;
    this.userId = userId;
    this.username = username;
    this.anonymity = anonymity;
    this.attachWakeListeners();
  }

  /** True only when the engine has said this table is not anonymous. */
  private get identityMayBePublished(): boolean {
    return this.anonymity === false;
  }

  /**
   * The presence entry this viewer publishes. Identity only for a seated
   * viewer at a table the engine has declared not anonymous; never for an
   * observer, never while anonymity is unknown.
   */
  presencePayload(): PlayerPresence {
    const entry: PlayerPresence = {
      status: this.presenceStatus,
      joinedAt: Date.now(),
      ...(this.presenceSeat !== undefined ? { seatNumber: this.presenceSeat } : {}),
    };
    if (this.identityMayBePublished && this.presenceSeat !== undefined) {
      entry.userId = this.userId;
      entry.username = this.username;
    }
    return entry;
  }

  /**
   * The engine's word on whether this table is anonymous (null: not known
   * yet). A change re-publishes this viewer's presence so an entry that
   * carried identity is replaced at once when a table turns out anonymous.
   */
  setAnonymity(anonymity: boolean | null): void {
    if (this.anonymity === anonymity) return;
    this.anonymity = anonymity;
    if (this.isConnected && this.channel && !this.destroyed) {
      void this.updatePresence({}).catch((error: unknown) =>
        reportError(error, 'TableWS.presence.anonymity_retrack_failed')
      );
    }
  }

  private attachWakeListeners(): void {
    if (typeof window === 'undefined' || this.cleanupWakeListeners) return;
    const onWakeOrOnline = (event?: Event) => {
      if (this.destroyed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (!this.isConnected && !this.connectInFlight) {
        this.reconnectAttempt = 0;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (event?.type === 'online') {
          if (this.wakeReconnectTimer) return;
          // Small bounded jitter (50-300ms) avoids thundering-herd reconnect storms
          // across multi-table tabs when network connectivity returns.
          const jitterMs =
            WAKE_JITTER_MIN_MS + Math.random() * (WAKE_JITTER_MAX_MS - WAKE_JITTER_MIN_MS);
          this.wakeReconnectTimer = setTimeout(() => {
            this.wakeReconnectTimer = null;
            if (this.destroyed || this.isConnected || this.connectInFlight) return;
            void this.connect();
          }, jitterMs);
          return;
        }
        if (this.wakeReconnectTimer) {
          clearTimeout(this.wakeReconnectTimer);
          this.wakeReconnectTimer = null;
        }
        void this.connect();
      }
    };
    window.addEventListener('online', onWakeOrOnline);
    window.addEventListener('focus', onWakeOrOnline);
    window.addEventListener('pageshow', onWakeOrOnline);
    window.addEventListener(NATIVE_RESUME_EVENT, onWakeOrOnline);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        onWakeOrOnline();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    this.cleanupWakeListeners = () => {
      window.removeEventListener('online', onWakeOrOnline);
      window.removeEventListener('focus', onWakeOrOnline);
      window.removeEventListener('pageshow', onWakeOrOnline);
      window.removeEventListener(NATIVE_RESUME_EVENT, onWakeOrOnline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }

  /**
   * Update username in-place without tearing down or re-subscribing the live
   * table channel when profile identity hydrates after mount.
   */
  setUsername(username: string): void {
    if (!username || this.username === username) return;
    this.username = username;
    if (this.isConnected && this.channel && !this.destroyed) {
      void this.updatePresence({});
    }
  }

  /** The topic realtime-js registers `channel('table:<id>')` under. */
  static channelTopic(tableId: string): string {
    return `realtime:table:${tableId}`;
  }

  /** Channels the realtime client still holds under `topic` (none if it cannot say). */
  private registeredChannels(topic: string): RealtimeChannel[] {
    const list =
      typeof this.supabase?.getChannels === 'function' ? this.supabase.getChannels() : [];
    return (list || []).filter((c) => c && c.topic === topic);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // CONNECTION MANAGEMENT
  // ─────────────────────────────────────────────────────────────────────────────

  private connectInFlight: Promise<boolean> | null = null;
  private cancelPendingConnect: (() => void) | null = null;

  connect(): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);
    if (this.connectInFlight) return this.connectInFlight;
    if (this.isConnected && this.channel) return Promise.resolve(true);
    this.connectInFlight = this.connectOnce().finally(() => {
      this.connectInFlight = null;
    });
    return this.connectInFlight;
  }

  private async connectOnce(): Promise<boolean> {
    if (!this.supabase) {
      reportError('Supabase not configured, running in offline mode', 'TableWS.connect.noSupabase');
      return false;
    }

    try {
      // Ensure auth session is ready before subscribing to channel
      const {
        data: { session },
      } = await this.supabase.auth.getSession();
      if (this.destroyed) return false; // disconnect() fired during the await
      if (!session) {
        reportError('No auth session, scheduling reconnect', 'TableWS.connect.noAuth');
        this.scheduleReconnect();
        return false;
      }

      // 2026-08-22 review: remove any previous channel FIRST. Reconnects used
      // to stack a fresh `table:<id>` channel on top of the old one every
      // time (supabase-js does not dedupe topics), and with RoomService now
      // rebinding on reconnect, N stacked channels meant N duplicate
      // deliveries of every reaction/chat/presence event.
      if (this.channel) {
        const stale = this.channel;
        roomService.unregisterChannel(this.tableId, stale);
        this.channel = null;
        try {
          await this.supabase.removeChannel(stale);
        } catch {
          /* best effort — a dead channel object can throw on removal */
        }
        if (this.destroyed) return false;
      }

      // 2026-10-12 (chat line shown three times): the 08-22 note above says
      // supabase-js does not dedupe topics. The installed realtime-js
      // (2.90.x) DOES: `client.channel(topic)` returns the channel already
      // registered under that topic instead of a new one. A previous
      // instance's channel stays registered until its leave round-trip
      // finishes, and the hook's props churn 2-3 times per table mount, so
      // the next instance was handed THAT object and stacked its `.on()`
      // listeners onto it - one table_chat INSERT then emitted
      // TABLE_CHAT_INSERT once per stacked listener (Dan's "Good Luck",
      // one row in table_chat, drawn three times). A table channel is never
      // reused: anything still registered under our topic is removed first,
      // and if it will not go we retry later rather than stack onto it.
      const topic = TableWebSocket.channelTopic(this.tableId);
      for (const leftover of this.registeredChannels(topic)) {
        try {
          await this.supabase.removeChannel(leftover);
        } catch {
          /* best effort - checked again below */
        }
        if (this.destroyed) return false;
      }
      if (this.registeredChannels(topic).length > 0) {
        reportError('Table channel still registered, retrying', 'TableWS.connect.channelInUse');
        this.scheduleReconnect();
        return false;
      }

      // Create channel for this table
      this.channel = this.supabase.channel(`table:${this.tableId}`, {
        config: {
          presence: { key: this.presenceKey },
          broadcast: { self: false },
        },
      });

      // Set up event listeners
      this.channel
        .on('broadcast', { event: 'game_event' }, ({ payload }) => {
          this.handleGameEvent(payload as GameEvent);
        })
        .on('broadcast', { event: 'time_bank_activated' }, ({ payload }) => {
          // Fire MasterBus event so UI timers reload for opponents!
          import('../core/MasterBus').then(
            ({ masterBus }) => {
              masterBus.emit('TIME_BANK_ACTIVATED', {
                // At an anonymous table the engine sends the seat's per-table
                // alias (never an account id), the seat and `anonymous: true`
                // (review E2, 2026-12-09); the player's own client knows its
                // activation by that seat.
                playerId: typeof payload.player_id === 'string' ? payload.player_id : '',
                tableId: payload.table_id,
                secondsGranted: payload.additional_seconds,
                usesRemaining: payload.uses_remaining ?? 0,
                totalRemaining: payload.total_remaining ?? 0,
                ...(typeof payload.seat === 'number' ? { seat: payload.seat } : {}),
                ...(payload.anonymous === true ? { anonymous: true } : {}),
              });
            },
            (err) => console.warn('[TableWS] Failed to import MasterBus:', err)
          );
        })
        .on('presence', { event: 'sync' }, () => {
          this.handlePresenceSync();
        })
        .on('presence', { event: 'join' }, ({ newPresences }) => {})
        .on('presence', { event: 'leave' }, ({ leftPresences }) => {})
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'table_chat',
            filter: `table_id=eq.${this.tableId}`,
          },
          (payload) => {
            import('../core/MasterBus')
              .then(({ masterBus }) => {
                masterBus.emit('TABLE_CHAT_INSERT', { tableId: this.tableId, newRow: payload.new });
              })
              .catch(() => {});
          }
        );

      // Subscribe to channel - returns the channel, callback receives status
      // Only register with RoomService after SUBSCRIBED so RoomService never holds a dead channel.
      const subscribedChannel = this.channel;
      roomService.prepareChannel(this.tableId, subscribedChannel);
      await new Promise<void>((resolve) => {
        const settle = () => {
          if (this.cancelPendingConnect === settle) this.cancelPendingConnect = null;
          resolve();
        };
        this.cancelPendingConnect = settle;
        subscribedChannel.subscribe(async (status) => {
          if (this.destroyed || this.channel !== subscribedChannel) {
            settle();
            return;
          }
          if (status === 'SUBSCRIBED') {
            this.isConnected = true;
            this.reconnectAttempt = 0;
            if (this.reconnectTimer) {
              clearTimeout(this.reconnectTimer);
              this.reconnectTimer = null;
            }
            if (this.wakeReconnectTimer) {
              clearTimeout(this.wakeReconnectTimer);
              this.wakeReconnectTimer = null;
            }
            roomService.registerChannel(this.tableId, subscribedChannel);
            this.notifyConnection(true);
            try {
              await subscribedChannel.track(this.presencePayload());
            } catch (error) {
              reportError(error, 'TableWS.presence.track_failed');
            } finally {
              settle();
            }
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            roomService.unregisterChannel(this.tableId, subscribedChannel);
            this.isConnected = false;
            this.notifyConnection(false);
            this.scheduleReconnect();
            settle();
          }
        });
      });

      if (!this.isConnected) {
        this.scheduleReconnect();
      }
      return this.isConnected;
    } catch (error: unknown) {
      reportError(error, 'TableWS.connect.failed');
      this.scheduleReconnect();
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.destroyed = true;
    this.cleanupWakeListeners?.();
    this.cleanupWakeListeners = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.wakeReconnectTimer) {
      clearTimeout(this.wakeReconnectTimer);
      this.wakeReconnectTimer = null;
    }

    // Revoke ownership before awaiting network removal. Late channel callbacks
    // must not resurrect presence or report a successful connection.
    const channel = this.channel;
    this.channel = null;
    this.isConnected = false;
    this.cancelPendingConnect?.();
    if (channel) {
      roomService.unregisterChannel(this.tableId, channel);
      try {
        await this.supabase.removeChannel(channel);
      } catch (error) {
        reportError(error, 'TableWS.disconnect.remove_failed');
      }
    }

    // Clear pending events queue to prevent data bleed into subsequent game connections
    this.pendingEvents = [];
    this.lastSequence = -1;

    this.isConnected = false;
    this.notifyConnection(false);
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.destroyed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const base = RECONNECT_DELAYS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS.length - 1)];
    // 2026-08-22: jitter. Every client at a table drops at the same moment
    // when Supabase blips, and identical delays retried them in lockstep — a
    // thundering herd against the Realtime service at the worst time.
    const delay = base + Math.random() * base * 0.3;
    this.reconnectAttempt++;

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.destroyed) return;
      await this.connect();
    }, delay);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // EVENT HANDLING
  // ─────────────────────────────────────────────────────────────────────────────

  private handleGameEvent(event: GameEvent): void {
    // Chat events don't need sequence ordering
    if (event.type === 'CHAT_MESSAGE') {
      this.dispatchEvent(event);
      return;
    }

    // 2026-08-22: client-originated broadcasts share this channel/event name
    // (RoomService reactions/throwables/show-cards, peers' optimistic
    // actions) and carry no server sequence. They used to fall through the
    // ordering checks below and either corrupt lastSequence (assigned
    // `undefined`) or fake a forward gap at every peer, silently disabling
    // gap detection / triggering spurious resyncs. Anything without a
    // non-negative numeric sequence is dispatched as unordered instead
    // (server sequences start at 0; client-originated frames use -1).
    if (typeof event.sequence !== 'number' || event.sequence < 0) {
      this.dispatchEvent(event);
      return;
    }

    // Check sequence for ordering
    if (event.sequence <= this.lastSequence) {
      console.warn('[TableWS] Ignoring out-of-order event:', event.sequence);
      return;
    }

    // Handle missing events (gap in sequence) — queue and request resync
    if (event.sequence > this.lastSequence + 1) {
      console.warn(
        '[TableWS] Missing events (expected:',
        this.lastSequence + 1,
        'got:',
        event.sequence,
        ')'
      );
      this.pendingEvents.push(event);
      this.requestResync();
      return; // Don't process until resync fills the gap
    }

    this.lastSequence = event.sequence;
    this.dispatchEvent(event);

    // Process any queued events that are now in sequence
    this.processPendingEvents();
  }

  private dispatchEvent(event: GameEvent): void {
    this.eventHandlers.forEach((handler) => {
      try {
        handler(event);
      } catch (error: unknown) {
        reportError(error, 'TableWS.dispatchEvent');
      }
    });
  }

  private processPendingEvents(): void {
    // Sort pending by sequence
    this.pendingEvents.sort((a, b) => a.sequence - b.sequence);

    while (this.pendingEvents.length > 0) {
      const next = this.pendingEvents[0];
      if (next.sequence === this.lastSequence + 1) {
        this.pendingEvents.shift();
        this.lastSequence = next.sequence;
        this.dispatchEvent(next);
      } else {
        break; // Still have a gap
      }
    }
  }

  private handlePresenceSync(): void {
    if (!this.channel) return;

    const presenceState = this.channel.presenceState<PlayerPresence>();
    const state = this.transformPresenceState(presenceState);

    this.presenceHandlers.forEach((handler) => {
      try {
        handler(state);
      } catch (error: unknown) {
        reportError(error, 'TableWS.presenceHandler');
      }
    });
  }

  private transformPresenceState(raw: RealtimePresenceState<PlayerPresence>): TablePresenceState {
    const players: PlayerPresence[] = [];
    const observers: PlayerPresence[] = [];

    Object.values(raw).forEach((presences) => {
      presences.forEach((p) => {
        if (p.seatNumber !== undefined) {
          players.push(p);
        } else {
          observers.push(p);
        }
      });
    });

    return {
      players: players.sort((a, b) => (a.seatNumber || 0) - (b.seatNumber || 0)),
      observers,
      dealerPosition: 0, // This would come from game state
    };
  }

  private notifyConnection(connected: boolean): void {
    this.connectionHandlers.forEach((handler) => {
      try {
        handler(connected);
      } catch (error: unknown) {
        reportError(error, 'TableWS.connectionHandler');
      }
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // PUBLIC API: SENDING
  // ─────────────────────────────────────────────────────────────────────────────

  async sendAction(action: string, data: Record<string, unknown>): Promise<boolean> {
    if (!this.channel || !this.isConnected) {
      reportError('Cannot send: not connected', 'TableWS.sendAction.notConnected');
      return false;
    }

    const event: GameEvent = {
      type: 'PLAYER_ACTION',
      tableId: this.tableId,
      ...(this.identityMayBePublished ? { playerId: this.userId } : {}),
      data: { action, ...data },
      timestamp: Date.now(),
      // 2026-08-22: was `this.lastSequence + 1` — a GUESS that peers read as
      // either a duplicate (silently dropped) or a false forward gap that
      // queued the event and fired a resync round-trip. -1 = unordered; every
      // receiver dispatches it without touching sequence tracking.
      sequence: -1,
    };

    try {
      await this.channel.send({
        type: 'broadcast',
        event: 'game_event',
        payload: event,
      });
      return true;
    } catch (error: unknown) {
      reportError(error, 'TableWS.sendAction');
      return false;
    }
  }

  async sendChat(message: string): Promise<boolean> {
    if (!this.channel || !this.isConnected) return false;

    const event: GameEvent = {
      type: 'CHAT_MESSAGE',
      tableId: this.tableId,
      ...(this.identityMayBePublished ? { playerId: this.userId } : {}),
      data: { message, ...(this.identityMayBePublished ? { username: this.username } : {}) },
      timestamp: Date.now(),
      sequence: 0, // Chat doesn't need ordering
    };

    try {
      await this.channel.send({
        type: 'broadcast',
        event: 'game_event',
        payload: event,
      });
      return true;
    } catch (error: unknown) {
      reportError(error, 'TableWS.sendChat');
      return false;
    }
  }

  async updatePresence(updates: Partial<PlayerPresence>): Promise<void> {
    if (this.destroyed || !this.channel || !this.isConnected) return;

    if ('seatNumber' in updates) this.presenceSeat = updates.seatNumber;
    if (updates.status) this.presenceStatus = updates.status;
    await this.channel.track(this.presencePayload());
  }

  /**
   * Fill a gap in the event sequence by pulling authoritative state.
   *
   * ── WHY THIS WAS REWRITTEN (2026-08-20) ──────────────────────────────────
   * The previous version was `retryAsync(() => GameServerAPI.getTableState(id), 3)`
   * inside a try/catch, and it could wedge a table permanently and silently.
   *
   * `getTableState` NEVER throws: it resolves `null` on a non-OK status, on an
   * unreachable engine, and whenever GameServerAPI's circuit breaker is open.
   * `retryAsync` only retries a THROWN retryable error, so "3 retries" bought
   * exactly one attempt, and the surrounding `catch` was dead code.
   *
   * The failure mode that follows is the bad part. `handleGameEvent` queues the
   * gapped event, calls this, and returns WITHOUT advancing `lastSequence`. If
   * the resync resolved `null`, the `if (data)` block was skipped and nothing
   * repaired the sequence — so every subsequent event was also a gap, was also
   * queued, and `processPendingEvents` (which only drains strictly in order)
   * could never run. Pot, stacks, board and the turn indicator freeze at the
   * moment of the gap. No error, no banner, no reconnect. The only way out was
   * for the player to reload the page, mid-hand, with money committed.
   *
   * So: retry on the null, and if it still fails, ACCEPT THE GAP rather than
   * freeze. A client that is one event stale still tracks the hand and is
   * repaired by the engine's next full-state broadcast. A frozen one never
   * recovers.
   */
  private resyncInFlight: Promise<void> | null = null;

  private requestResync(): Promise<void> {
    // A burst of gapped events would otherwise fire a resync per event.
    if (this.resyncInFlight) return this.resyncInFlight;
    this.resyncInFlight = this.runResync().finally(() => {
      this.resyncInFlight = null;
    });
    return this.resyncInFlight;
  }

  private async runResync(): Promise<void> {
    if (!this.supabase) {
      reportError('Cannot resync: Supabase not configured', 'TableWS.resync.noSupabase');
      this.acceptGap('supabase not configured');
      return;
    }

    let data: Record<string, unknown> | null = null;
    for (let attempt = 0; attempt < TableWebSocket.RESYNC_ATTEMPTS; attempt++) {
      if (this.destroyed) return;
      data = await GameServerAPI.getTableState(this.tableId);
      if (this.destroyed) return;
      if (data) break;
      if (attempt < TableWebSocket.RESYNC_ATTEMPTS - 1) {
        await new Promise((r) => setTimeout(r, TableWebSocket.RESYNC_BASE_DELAY_MS * 2 ** attempt));
      }
    }

    if (this.destroyed) return;
    if (!data) {
      this.acceptGap(`getTableState returned null ${TableWebSocket.RESYNC_ATTEMPTS}x`);
      return;
    }

    // Broadcast the synced state to all handlers.
    // IMPORTANT: bypass handleGameEvent's sequence check — resync is authoritative.
    const syncEvent: GameEvent = {
      type: 'GAME_START', // Use as full state sync
      tableId: this.tableId,
      data: data,
      timestamp: Date.now(),
      sequence: (data.sequence as number) || this.lastSequence + 1,
    };
    this.dispatchEvent(syncEvent);
    this.lastSequence = syncEvent.sequence;
    // Resync supersedes anything queued behind the gap.
    this.pendingEvents = [];
  }

  /**
   * Resync could not be completed. Rather than sit on a queue that can never
   * drain, take the queued events at face value: dispatch them in sequence
   * order and move `lastSequence` to the newest one, so the live stream flows
   * again. We may have missed one event's worth of state; the engine's next
   * full broadcast repairs that. Freezing does not repair itself.
   */
  private acceptGap(reason: string): void {
    reportError(
      new Error(`resync failed (${reason}) - accepting the sequence gap to avoid a frozen table`),
      'TableWS.resync.acceptedGap'
    );
    if (this.pendingEvents.length === 0) return;

    const queued = [...this.pendingEvents].sort((a, b) => a.sequence - b.sequence);
    this.pendingEvents = [];
    for (const ev of queued) {
      this.lastSequence = ev.sequence;
      this.dispatchEvent(ev);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // PUBLIC API: SUBSCRIPTIONS
  // ─────────────────────────────────────────────────────────────────────────────

  onEvent(handler: EventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  onPresence(handler: PresenceHandler): () => void {
    this.presenceHandlers.add(handler);
    return () => this.presenceHandlers.delete(handler);
  }

  onConnection(handler: ConnectionHandler): () => void {
    this.connectionHandlers.add(handler);
    return () => this.connectionHandlers.delete(handler);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // GETTERS
  // ─────────────────────────────────────────────────────────────────────────────

  get connected(): boolean {
    return this.isConnected;
  }

  get table(): string {
    return this.tableId;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// REACT HOOK
// ═══════════════════════════════════════════════════════════════════════════════

import { useEffect, useState, useRef, useCallback } from 'react';

export interface UseTableWebSocketResult {
  isConnected: boolean;
  presence: TablePresenceState | null;
  lastEvent: GameEvent | null;
  sendAction: (action: string, data: Record<string, unknown>) => Promise<boolean>;
  sendChat: (message: string) => Promise<boolean>;
  updateSeat: (seatNumber: number | undefined) => Promise<void>;
}

export function useTableWebSocket(
  tableId: string,
  userId: string,
  username: string,
  /** The engine's word on `tables.is_anonymous`; null until it has spoken. */
  anonymity: boolean | null = null
): UseTableWebSocketResult {
  const wsRef = useRef<TableWebSocket | null>(null);
  const usernameRef = useRef(username);
  usernameRef.current = username;
  const anonymityRef = useRef(anonymity);
  anonymityRef.current = anonymity;
  const [isConnected, setIsConnected] = useState(false);
  const [presence, setPresence] = useState<TablePresenceState | null>(null);
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);

  useEffect(() => {
    const ws = new TableWebSocket(tableId, userId, usernameRef.current, anonymityRef.current);
    wsRef.current = ws;

    // Set up handlers
    const unsubEvent = ws.onEvent(setLastEvent);
    const unsubPresence = ws.onPresence(setPresence);
    const unsubConnection = ws.onConnection(setIsConnected);

    // Connect
    ws.connect();

    // Cleanup
    return () => {
      unsubEvent();
      unsubPresence();
      unsubConnection();
      ws.disconnect();
    };
  }, [tableId, userId]);

  useEffect(() => {
    wsRef.current?.setUsername(username);
  }, [username]);

  useEffect(() => {
    wsRef.current?.setAnonymity(anonymity);
  }, [anonymity]);

  const sendAction = useCallback((action: string, data: Record<string, unknown>) => {
    return wsRef.current?.sendAction(action, data) ?? Promise.resolve(false);
  }, []);

  const sendChat = useCallback((message: string) => {
    return wsRef.current?.sendChat(message) ?? Promise.resolve(false);
  }, []);

  const updateSeat = useCallback(async (seatNumber: number | undefined) => {
    await wsRef.current?.updatePresence({
      seatNumber,
      status: seatNumber !== undefined ? 'sitting' : 'watching',
    });
  }, []);

  return {
    isConnected,
    presence,
    lastEvent,
    sendAction,
    sendChat,
    updateSeat,
  };
}

export default TableWebSocket;
