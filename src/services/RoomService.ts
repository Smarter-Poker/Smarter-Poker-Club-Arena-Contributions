/**
 * ♠ CLUB ARENA — Multiplayer Room Service
 * Real-time WebSocket synchronization for poker tables
 */

import { supabase } from '../lib/supabase';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { SeatPlayer, Card, ActionType, HandStage } from '../types/database.types';
import { reportError } from '../utils/errorReporter';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface TableRoomState {
  tableId: string;
  players: Map<number, SeatPlayer>; // seat -> player
  communityCards: Card[];
  pot: number;
  currentBet: number;
  stage: HandStage;
  currentPlayerSeat: number;
  dealerSeat: number;
  handNumber: number;
}

export interface RoomMessage {
  type:
    | 'PLAYER_JOINED'
    | 'PLAYER_LEFT'
    | 'PLAYER_ACTION'
    | 'HAND_START'
    | 'CARDS_DEALT'
    | 'COMMUNITY_CARDS'
    | 'TURN_CHANGE'
    | 'SHOWDOWN'
    | 'HAND_COMPLETE'
    | 'CHAT'
    | 'PRESENCE_SYNC';
  payload: unknown;
  sender: string;
  timestamp: number;
}

export interface PlayerPresence {
  userId: string;
  seat: number;
  username: string;
  stack: number;
  status: 'active' | 'away' | 'sitting_out';
}

// ═══════════════════════════════════════════════════════════════════════════════
// ROOM SERVICE
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The `sender` a browser puts on a table broadcast when it may not say who it
 * is (2026-12-08). `table:<id>` is a public Realtime channel; at an anonymous
 * table (`tables.is_anonymous`) the account id in `sender` named the seat to
 * anyone listening. The receiver resolves a sender only against the seat ids
 * the engine gave it, which at an anonymous table are aliases, so a real id
 * never resolved there anyway: this value resolves the same way (no seat) and
 * says nothing. Horses send their gestures from the engine through the same
 * wire; see docs/changelog/2026-12-08-anonymous-tables-sessions-and-channels.md.
 */
export const ANONYMOUS_SENDER = 'anonymous';

class RoomService {
  private channels: Map<string, RealtimeChannel> = new Map();
  /** false: the engine said the table is not anonymous. Anything else: no identity on the wire. */
  private anonymity: Map<string, boolean | null> = new Map();
  private presenceState: Map<string, Map<string, PlayerPresence>> = new Map();
  private messageHandlers: Map<string, ((msg: RoomMessage) => void)[]> = new Map();

  // ─────────────────────────────────────────────────────────────────────────────
  // Channel Management
  // ─────────────────────────────────────────────────────────────────────────────

  /** Bind once, before subscribe: realtime-js rejoins on late presence listeners. */
  prepareChannel(tableId: string, channel: RealtimeChannel): void {
    // Handle broadcasts
    channel.on('broadcast', { event: 'game_event' }, (payload) => {
      if (this.channels.get(tableId) !== channel) return;
      this.handleMessage(tableId, payload.payload as RoomMessage);
    });

    // Handle presence sync
    channel.on('presence', { event: 'sync' }, () => {
      if (this.channels.get(tableId) !== channel) return;
      const state = channel.presenceState();
      this.updatePresence(tableId, state);
    });

    // Handle joins
    channel.on('presence', { event: 'join' }, ({ key, newPresences }) => {
      if (this.channels.get(tableId) !== channel) return;
      this.notifyHandlers(tableId, {
        type: 'PLAYER_JOINED',
        payload: { userId: key, presences: newPresences },
        sender: 'system',
        timestamp: Date.now(),
      });
    });

    // Handle leaves
    channel.on('presence', { event: 'leave' }, ({ key, leftPresences }) => {
      if (this.channels.get(tableId) !== channel) return;
      this.notifyHandlers(tableId, {
        type: 'PLAYER_LEFT',
        payload: { userId: key, presences: leftPresences },
        sender: 'system',
        timestamp: Date.now(),
      });
    });
  }

  registerChannel(tableId: string, channel: RealtimeChannel): void {
    this.channels.set(tableId, channel);
  }

  unregisterChannel(tableId: string, channel: RealtimeChannel): void {
    if (this.channels.get(tableId) !== channel) return;
    this.channels.delete(tableId);
    this.presenceState.delete(tableId);
  }

  /** Record the engine's word on whether a table is anonymous (null: not known yet). */
  setTableAnonymity(tableId: string, anonymity: boolean | null): void {
    if (anonymity === null) this.anonymity.delete(tableId);
    else this.anonymity.set(tableId, anonymity);
  }

  /** The sender to put on the wire: the account id only at a table known not to be anonymous. */
  wireSender(tableId: string, senderId: string): string {
    return this.anonymity.get(tableId) === false ? senderId : ANONYMOUS_SENDER;
  }

  /**
   * Leave a table room
   */
  async leaveRoom(tableId: string): Promise<void> {
    // We do NOT call untrack() or removeChannel() here because TableWebSocket owns the channel.
    // We just clean up local RoomService references.
    this.channels.delete(tableId);
    this.presenceState.delete(tableId);
    this.messageHandlers.delete(tableId);
    this.anonymity.delete(tableId);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Broadcasting
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Broadcast a game event to all players at the table
   */
  async broadcast(tableId: string, message: Omit<RoomMessage, 'timestamp'>): Promise<void> {
    const channel = this.channels.get(tableId);
    if (!channel) {
      reportError(new Error('Not connected to room'), 'RoomService.send', { tableId });
      return;
    }

    await channel.send({
      type: 'broadcast',
      event: 'game_event',
      payload: {
        ...message,
        timestamp: Date.now(),
      },
    });
  }

  /**
   * Broadcast a player action
   */
  async broadcastAction(
    tableId: string,
    seat: number,
    action: ActionType,
    amount: number,
    sender: string
  ): Promise<void> {
    await this.broadcast(tableId, {
      type: 'PLAYER_ACTION',
      payload: { seat, action, amount },
      sender: this.wireSender(tableId, sender),
    });
  }

  /**
   * Broadcast hand start
   */
  async broadcastHandStart(
    tableId: string,
    handNumber: number,
    dealerSeat: number,
    players: SeatPlayer[]
  ): Promise<void> {
    await this.broadcast(tableId, {
      type: 'HAND_START',
      payload: { handNumber, dealerSeat, players },
      sender: 'dealer',
    });
  }

  /**
   * Broadcast community cards
   */
  async broadcastCommunityCards(tableId: string, stage: HandStage, cards: Card[]): Promise<void> {
    await this.broadcast(tableId, {
      type: 'COMMUNITY_CARDS',
      payload: { stage, cards },
      sender: 'dealer',
    });
  }

  /**
   * Send chat message
   */
  async sendChat(
    tableId: string,
    senderId: string,
    message: string,
    throwId?: string
  ): Promise<void> {
    await this.broadcast(tableId, {
      type: 'CHAT',
      payload: { message, ...(throwId ? { throwId } : {}) },
      sender: this.wireSender(tableId, senderId),
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Event Handling
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Subscribe to room messages
   */
  onMessage(tableId: string, handler: (msg: RoomMessage) => void): () => void {
    const handlers = this.messageHandlers.get(tableId) || [];
    handlers.push(handler);
    this.messageHandlers.set(tableId, handlers);

    // Return unsubscribe function
    return () => {
      const current = this.messageHandlers.get(tableId) || [];
      const remaining = current.filter((h) => h !== handler);
      if (remaining.length) this.messageHandlers.set(tableId, remaining);
      else this.messageHandlers.delete(tableId);
    };
  }

  private handleMessage(tableId: string, message: RoomMessage): void {
    this.notifyHandlers(tableId, message);
  }

  private notifyHandlers(tableId: string, message: RoomMessage): void {
    const handlers = this.messageHandlers.get(tableId) || [];
    for (const handler of handlers) {
      try {
        handler(message);
      } catch (error: unknown) {
        reportError(error, 'RoomService.handler');
      }
    }
  }

  private updatePresence(tableId: string, state: Record<string, unknown>): void {
    const presenceMap = new Map<string, PlayerPresence>();

    for (const [userId, presences] of Object.entries(state)) {
      const presence = (presences as PlayerPresence[])[0];
      if (presence) {
        presenceMap.set(userId, presence);
      }
    }

    this.presenceState.set(tableId, presenceMap);

    // Notify handlers
    this.notifyHandlers(tableId, {
      type: 'PRESENCE_SYNC',
      payload: Array.from(presenceMap.values()),
      sender: 'system',
      timestamp: Date.now(),
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Getters
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Get current presence for a table
   */
  getPresence(tableId: string): PlayerPresence[] {
    const presenceMap = this.presenceState.get(tableId);
    if (!presenceMap) return [];
    return Array.from(presenceMap.values());
  }

  /**
   * Check if connected to a room
   */
  isConnected(tableId: string): boolean {
    return this.channels.has(tableId);
  }
}

export const roomService = new RoomService();
