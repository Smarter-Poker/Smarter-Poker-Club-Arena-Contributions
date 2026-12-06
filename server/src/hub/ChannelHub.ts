/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ChannelHub — in-memory pub/sub for the /ws/channel endpoint
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Replaces Supabase Realtime for club presence, tournament events, lobby
 * updates, hand replays, and financial notifications. All routing for the
 * /ws/channel endpoint is managed here — ChannelWebSocketServer is the thin
 * transport layer that calls into this hub.
 *
 * Data model
 * ----------
 *   connections:    Map<userId, WebSocket>
 *   clubSubs:       Map<clubId, Set<userId>>
 *   tournamentSubs: Map<tournamentId, Set<userId>>
 *   lobbySubscribers: Set<userId>
 *   presence:       Map<clubId, Map<userId, ClubPresence>>
 *
 * Every 30 s broadcastLobbyUpdate() fires via setInterval and sends current
 * online counts for all clubs to lobby subscribers.
 *
 * Thread safety: Node.js is single-threaded, so all Map/Set operations are
 * inherently safe. No locking needed.
 *
 * @version 1.1.0 — 2026-05-18
 */

import { WebSocket } from 'ws';
import { WEBSOCKET_HARD_BACKPRESSURE_BYTES } from '../transport/webSocketBackpressure.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function normalizeChannelId(id: string): string {
  return UUID_RE.test(id) ? id.toLowerCase() : id;
}

// ─── Domain types ─────────────────────────────────────────────────────────────

export interface ClubPresence {
  userId: string;
  status: 'online' | 'at_table' | 'away';
  currentTableId?: string;
  /** ISO timestamp of last status change. */
  updatedAt: string;
}

export type ClubEvent = Record<string, unknown>;
export type TournamentEvent = Record<string, unknown>;
export type HandEvent = Record<string, unknown>;

// ─── Server → Client message shapes ─────────────────────────────────────────

interface ClubPresenceUpdateMsg {
  type: 'CLUB_PRESENCE_UPDATE';
  clubId: string;
  members: ClubPresence[];
  event: 'sync' | 'join' | 'leave';
  changed?: ClubPresence;
}

interface ClubEventMsg {
  type: 'CLUB_EVENT';
  clubId: string;
  event: ClubEvent;
}

interface TournamentEventMsg {
  type: 'TOURNAMENT_EVENT';
  tournamentId: string;
  event: TournamentEvent;
}

interface LobbyUpdateMsg {
  type: 'LOBBY_UPDATE';
  kind?: 'maintenance';
  payload: unknown;
}

interface HandReplayEventMsg {
  type: 'HAND_REPLAY_EVENT';
  handId: string;
  event: HandEvent;
}

interface ChannelErrorMsg {
  type: 'CHANNEL_ERROR';
  code: string;
  message: string;
}

type OutboundMessage =
  | ClubPresenceUpdateMsg
  | ClubEventMsg
  | TournamentEventMsg
  | LobbyUpdateMsg
  | HandReplayEventMsg
  | ChannelErrorMsg
  | { type: 'CHANNEL_PONG' }
  | { type: 'TABLE_META_UPDATE'; tableId: string; table: unknown }
  | {
      type: 'FINANCIAL_UPDATE';
      userId: string;
      walletType: string;
      available: number;
      total: number;
      ledgerEntry?: unknown;
    };

// ─── ChannelHub ───────────────────────────────────────────────────────────────

export class ChannelHub {
  // userId → live sockets for that user (one per tab / device).
  //
  // 2026-08-24 MULTI-TAB FIX: this was Map<userId, WebSocket> and
  // addConnection() closed the user's existing socket on every new one —
  // "one socket per userId". With TWO tabs open (lobby + table, or
  // multi-table play, or phone + desktop) the tabs EVICTED EACH OTHER in an
  // endless loop: A connects → B connects, kills A → A auto-reconnects,
  // kills B → forever. Every cycle dropped subscriptions and burned an auth
  // round-trip, and the user saw wallet/tournament/lobby feeds flap
  // permanently. A user is now allowed several sockets; subscriptions are
  // torn down only when the LAST one closes.
  private connections: Map<string, Set<WebSocket>> = new Map();
  private privateSenders = new WeakMap<WebSocket, (data: string) => void>();
  private backpressureEvictors = new WeakMap<WebSocket, () => void>();

  // clubId → Set<userId>
  private clubSubs: Map<string, Set<string>> = new Map();

  // Reverse index: userId → Set<clubId> so disconnect cleanup is O(user_clubs)
  private userClubSubs: Map<string, Set<string>> = new Map();

  // tournamentId → Set<userId>
  private tournamentSubs: Map<string, Set<string>> = new Map();

  // Reverse index: userId → Set<tournamentId> so disconnect cleanup is O(user_subs)
  private userTournamentSubs: Map<string, Set<string>> = new Map();

  // Set of userIds subscribed to the lobby
  private lobbySubscribers: Set<string> = new Set();

  // clubId → Map<userId, ClubPresence>
  private presence: Map<string, Map<string, ClubPresence>> = new Map();

  // Lobby broadcast interval handle
  private lobbyInterval: NodeJS.Timeout | null = null;

  constructor() {
    this.lobbyInterval = setInterval(() => this.broadcastLobbyUpdate(), 30_000);
  }

  /**
   * Stop the lobby interval on server shutdown.
   */
  close(): void {
    if (this.lobbyInterval) {
      clearInterval(this.lobbyInterval);
      this.lobbyInterval = null;
    }
  }

  // ─── Connection lifecycle ───────────────────────────────────────────────────

  /**
   * Register a new authenticated connection. A user may hold several live
   * sockets (tabs/devices). ChannelWebSocketServer owns bounded admission and
   * refuses excess arrivals before registration; the hub never evicts a live tab.
   */
  addConnection(
    userId: string,
    ws: WebSocket,
    sendPrivate?: (data: string) => void,
    onBackpressure?: () => void
  ): void {
    if (sendPrivate) this.privateSenders.set(ws, sendPrivate);
    if (onBackpressure) this.backpressureEvictors.set(ws, onBackpressure);
    let set = this.connections.get(userId);
    if (!set) {
      set = new Set();
      this.connections.set(userId, set);
    }
    set.add(ws);
  }

  /**
   * Tear down all subscriptions for a user and remove their connection entry.
   * Called from ChannelWebSocketServer on ws.close / ws.error.
   *
   * `closingWs` guards the reconnect race: an OLD socket can close after a
   * replacement socket is already registered. Without the guard we would tear down the
   * NEW connection's subscriptions and delete its entry, blinding the just-
   * reconnected user. Only tear down when the closing socket is still the current
   * one (or when no socket is provided, for legacy/explicit removal).
   */
  removeConnection(userId: string, closingWs?: WebSocket): void {
    const set = this.connections.get(userId);
    if (closingWs) {
      this.privateSenders.delete(closingWs);
      this.backpressureEvictors.delete(closingWs);
      // Late close of a socket that is no longer registered (already removed,
      // or torn down by a previous full removal) — nothing to do. This is the
      // same reconnect-race guard as before, generalised to the multi-socket
      // model.
      if (!set || !set.has(closingWs)) return;
      set.delete(closingWs);
      // Other tabs/devices still live: keep every subscription. Presence and
      // club/tournament/lobby feeds belong to the USER, not to one socket.
      if (set.size > 0) return;
    }
    // Last socket (or legacy full removal): tear the user down.
    // Fan out leave events for every club the user was subscribed to in O(user_clubs).
    const userClubs = this.userClubSubs.get(userId);
    if (userClubs) {
      for (const clubId of userClubs) {
        const members = this.clubSubs.get(clubId);
        if (members && members.delete(userId)) {
          if (members.size === 0) {
            this.clubSubs.delete(clubId);
          }
          // Clean up presence
          const presenceMap = this.presence.get(clubId);
          if (presenceMap) {
            presenceMap.delete(userId);
            if (presenceMap.size === 0) {
              this.presence.delete(clubId);
            }
          }
          // Fan out leave event to remaining club members
          this._broadcastLeaveEvent(userId, clubId);
        }
      }
      this.userClubSubs.delete(userId);
    }

    const userTournaments = this.userTournamentSubs.get(userId);
    if (userTournaments) {
      for (const tournamentId of userTournaments) {
        const members = this.tournamentSubs.get(tournamentId);
        if (members) {
          members.delete(userId);
          if (members.size === 0) {
            this.tournamentSubs.delete(tournamentId);
          }
        }
      }
      this.userTournamentSubs.delete(userId);
    }

    this.lobbySubscribers.delete(userId);
    this.connections.delete(userId);
  }

  // ─── Club subscriptions ─────────────────────────────────────────────────────

  /**
   * Subscribe a user to a club channel.
   * Immediately sends a CLUB_PRESENCE_UPDATE sync to the new subscriber,
   * then fans out a join event to all existing subscribers.
   */
  joinClub(userId: string, clubId: string): void {
    const normalizedClubId = normalizeChannelId(clubId);
    const members = this._getOrCreateSet(this.clubSubs, normalizedClubId);
    const alreadyJoined = members.has(userId);
    members.add(userId);
    this._getOrCreateSet(this.userClubSubs, userId).add(normalizedClubId);

    // Seed presence if not already tracked
    this._ensurePresence(userId, normalizedClubId);

    if (!alreadyJoined) {
      // Send full sync to the new subscriber
      const presenceMap = this.presence.get(normalizedClubId)!;
      const allMembers = Array.from(presenceMap.values());
      const userPresence = presenceMap.get(userId)!;

      const syncMsg: ClubPresenceUpdateMsg = {
        type: 'CLUB_PRESENCE_UPDATE',
        clubId: normalizedClubId,
        members: allMembers,
        event: 'sync',
      };
      this.sendToUserSockets(userId, syncMsg);

      // Fan out join event to everyone else in the club
      const joinMsg: ClubPresenceUpdateMsg = {
        type: 'CLUB_PRESENCE_UPDATE',
        clubId: normalizedClubId,
        members: allMembers,
        event: 'join',
        changed: userPresence,
      };
      this.fanOut(members, joinMsg, userId);
    }
  }

  /**
   * Unsubscribe a user from a club channel and fan out the leave event.
   */
  leaveClub(userId: string, clubId: string): void {
    const normalizedClubId = normalizeChannelId(clubId);
    const members = this.clubSubs.get(normalizedClubId);
    const userClubs = this.userClubSubs.get(userId);
    if (userClubs) {
      userClubs.delete(normalizedClubId);
      if (userClubs.size === 0) {
        this.userClubSubs.delete(userId);
      }
    }
    if (!members) return;

    const wasMember = members.delete(userId);
    if (members.size === 0) {
      this.clubSubs.delete(normalizedClubId);
    }

    const presenceMap = this.presence.get(normalizedClubId);
    const leavingPresence = presenceMap?.get(userId);
    if (presenceMap) {
      presenceMap.delete(userId);
      if (presenceMap.size === 0) {
        this.presence.delete(normalizedClubId);
      }
    }

    // Never broadcast a leave event to a club the user was not subscribed to.
    if (!wasMember || members.size === 0) return;

    // Fan out leave event to remaining members
    const remaining = Array.from(presenceMap?.values() ?? []);
    const leaveMsg: ClubPresenceUpdateMsg = {
      type: 'CLUB_PRESENCE_UPDATE',
      clubId: normalizedClubId,
      members: remaining,
      event: 'leave',
      changed: leavingPresence,
    };
    this.fanOut(members, leaveMsg);
  }

  /**
   * Update the presence status for a user in a club and fan out a sync.
   */
  updatePresence(
    userId: string,
    clubId: string,
    status: 'online' | 'at_table' | 'away',
    currentTableId?: string
  ): void {
    const normalizedClubId = normalizeChannelId(clubId);
    // Ensure subscribed
    const members = this._getOrCreateSet(this.clubSubs, normalizedClubId);
    members.add(userId);
    this._getOrCreateSet(this.userClubSubs, userId).add(normalizedClubId);

    const presenceMap = this._getOrCreatePresenceMap(normalizedClubId);
    const entry: ClubPresence = {
      userId,
      status,
      currentTableId,
      updatedAt: new Date().toISOString(),
    };
    presenceMap.set(userId, entry);

    const allMembers = Array.from(presenceMap.values());
    const syncMsg: ClubPresenceUpdateMsg = {
      type: 'CLUB_PRESENCE_UPDATE',
      clubId: normalizedClubId,
      members: allMembers,
      event: 'sync',
      changed: entry,
    };
    this.broadcastToClub(normalizedClubId, syncMsg);
  }

  // ─── Tournament subscriptions ───────────────────────────────────────────────

  /** B13: is this user currently subscribed to that club's channel? */
  isInClub(userId: string, clubId: string): boolean {
    const normalizedClubId = normalizeChannelId(clubId);
    return this.userClubSubs.get(userId)?.has(normalizedClubId) ?? false;
  }

  userClubSubscriptionCount(userId: string): number {
    return this.userClubSubs.get(userId)?.size ?? 0;
  }

  joinTournament(userId: string, tournamentId: string): void {
    const normalizedId = normalizeChannelId(tournamentId);
    this._getOrCreateSet(this.tournamentSubs, normalizedId).add(userId);
    this._getOrCreateSet(this.userTournamentSubs, userId).add(normalizedId);
  }

  leaveTournament(userId: string, tournamentId: string): void {
    const normalizedId = normalizeChannelId(tournamentId);
    const members = this.tournamentSubs.get(normalizedId);
    if (members) {
      members.delete(userId);
      if (members.size === 0) {
        this.tournamentSubs.delete(normalizedId);
      }
    }
    const userTournaments = this.userTournamentSubs.get(userId);
    if (userTournaments) {
      userTournaments.delete(normalizedId);
      if (userTournaments.size === 0) {
        this.userTournamentSubs.delete(userId);
      }
    }
  }

  isInTournament(userId: string, tournamentId: string): boolean {
    return this.userTournamentSubs.get(userId)?.has(normalizeChannelId(tournamentId)) ?? false;
  }

  userTournamentSubscriptionCount(userId: string): number {
    return this.userTournamentSubs.get(userId)?.size ?? 0;
  }

  // ─── Lobby subscriptions ────────────────────────────────────────────────────

  joinLobby(userId: string): void {
    this.lobbySubscribers.add(userId);
  }

  leaveLobby(userId: string): void {
    this.lobbySubscribers.delete(userId);
  }

  // ─── Broadcast helpers ──────────────────────────────────────────────────────

  /**
   * Send a message to all subscribers of a club.
   */
  broadcastToClub(clubId: string, msg: OutboundMessage): void {
    const members = this.clubSubs.get(clubId);
    if (!members) return;
    this.fanOut(members, msg);
  }

  private tournamentMirror: ((tournamentId: string, msg: OutboundMessage) => void) | null = null;

  /** Rolling handoff successor only: mirror tournament broadcasts to the front-door engine. */
  setTournamentMirror(mirror: ((tournamentId: string, msg: OutboundMessage) => void) | null): void {
    this.tournamentMirror = mirror;
  }

  /**
   * Send a message to all subscribers of a tournament.
   */
  broadcastToTournament(tournamentId: string, msg: OutboundMessage): void {
    // Rolling handoff (2026-11-19): a successor engine mirrors its tournament
    // events to the engine that is still the front door. Null unless set, and
    // only ever set with ENGINE_ROLLING_HANDOFF=on (GameServer).
    if (this.tournamentMirror) {
      try {
        this.tournamentMirror(tournamentId, msg);
      } catch {
        /* a mirror can never cost the local fan-out */
      }
    }
    const members = this.tournamentSubs.get(tournamentId);
    if (!members) return;
    this.fanOut(members, msg);
  }

  /**
   * Send a message to all lobby subscribers.
   */
  broadcastToLobby(msg: OutboundMessage): void {
    this.fanOut(this.lobbySubscribers, msg);
  }

  /**
   * Send a message to a specific user by userId — every tab/device they hold.
   */
  sendToUser(userId: string, msg: OutboundMessage): void {
    this.sendToUserSockets(userId, msg);
  }

  /**
   * Build and send a LOBBY_UPDATE with current online counts per club.
   * Called every 30 s by the internal interval, and can be called directly
   * when club state changes.
   */
  broadcastLobbyUpdate(): void {
    if (this.lobbySubscribers.size === 0) return;
    this.broadcastToLobby(this.lobbyUpdateMessage());
  }

  /**
   * The same LOBBY_UPDATE, to ONE user (every tab they hold). This is what a
   * JOIN_LOBBY answers with: the joiner needs the current counts, and nobody
   * else learns anything from a lobby join - it changes no club's online
   * count. Answering a join with broadcastLobbyUpdate() sent N messages per
   * join, so N clients arriving together (a reconnect storm after every
   * engine restart) cost N(N+1)/2 sends on the main loop. Measured
   * 2026-09-30, Diamond Phase 11 line 5 (docs/evidence/diamond-phase-11/
   * operating-envelope.md).
   */
  sendLobbyUpdateTo(userId: string): void {
    if (!this.lobbySubscribers.has(userId)) return;
    this.sendToUserSockets(userId, this.lobbyUpdateMessage());
  }

  private lobbyUpdateMessage(): LobbyUpdateMsg {
    const clubCounts: Record<string, number> = {};
    for (const [clubId, members] of this.clubSubs) {
      clubCounts[clubId] = members.size;
    }
    return {
      type: 'LOBBY_UPDATE',
      payload: { clubOnlineCounts: clubCounts, ts: Date.now() },
    };
  }

  /**
   * Safe JSON.stringify + ws.send. Swallows errors — a dead socket will be
   * evicted on the next removeConnection() call.
   */
  sendWs(ws: WebSocket, msg: OutboundMessage): void {
    if (ws.readyState !== 1 /* ws.OPEN */) return;
    try {
      const privateSend = this.privateSenders.get(ws);
      if (privateSend && (msg.type === 'FINANCIAL_UPDATE' || msg.type === 'HAND_REPLAY_EVENT')) {
        privateSend(JSON.stringify(msg));
        return;
      }
      if ((ws.bufferedAmount ?? 0) > WEBSOCKET_HARD_BACKPRESSURE_BYTES) {
        this.evictBackedUpSocket(ws);
        return;
      }
      ws.send(JSON.stringify(msg));
    } catch {
      /* swallow — transport error handled by ws.on('error') */
    }
  }

  private evictBackedUpSocket(ws: WebSocket): void {
    const evict = this.backpressureEvictors.get(ws);
    if (evict) {
      try {
        evict();
      } catch {
        /* transport retirement must never break fan-out */
      }
    }
  }

  /** Send to EVERY live socket a user holds (all tabs / devices). */
  private sendToUserSockets(userId: string, msg: OutboundMessage): void {
    this.fanOut([userId], msg);
  }

  /**
   * Every fan-out serializes ONCE (the TableStateHub C16 rule, 2026-08-15).
   * sendWs stringified inside the per-socket loop, so a message to N
   * subscribers was serialized N times - and a club presence event carries the
   * whole member list, so each join or leave cost N serializations of an
   * N-entry list. The payload is identical for every recipient; nothing here
   * is per-subscriber. Lazily built, so a fan-out with no open socket
   * serializes nothing. A failed send is swallowed exactly as sendWs does.
   */
  private fanOut(userIds: Iterable<string>, msg: OutboundMessage, skip?: string): void {
    let data: string | null = null;
    for (const userId of userIds) {
      if (userId === skip) continue;
      const set = this.connections.get(userId);
      if (!set) continue;
      for (const ws of [...set]) {
        if (ws.readyState !== 1 /* ws.OPEN */) continue;
        try {
          data ??= JSON.stringify(msg);
          const privateSend = this.privateSenders.get(ws);
          if (
            privateSend &&
            (msg.type === 'FINANCIAL_UPDATE' || msg.type === 'HAND_REPLAY_EVENT')
          ) {
            privateSend(data);
          } else if ((ws.bufferedAmount ?? 0) > WEBSOCKET_HARD_BACKPRESSURE_BYTES) {
            this.evictBackedUpSocket(ws);
          } else {
            ws.send(data);
          }
        } catch {
          /* swallow - transport error handled by ws.on('error') */
        }
      }
    }
  }

  // ─── Metrics (used by /ws-metrics and tests) ────────────────────────────────

  connectionCount(): number {
    // Total live sockets across all users (a user with 2 tabs counts as 2).
    let n = 0;
    for (const set of this.connections.values()) n += set.size;
    return n;
  }

  /** Distinct users with at least one live socket. */
  userCount(): number {
    return this.connections.size;
  }

  clubSubscriberCount(clubId: string): number {
    return this.clubSubs.get(clubId)?.size ?? 0;
  }

  tournamentSubscriberCount(tournamentId: string): number {
    return this.tournamentSubs.get(tournamentId)?.size ?? 0;
  }

  lobbySubscriberCount(): number {
    return this.lobbySubscribers.size;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private _getOrCreateSet<K>(map: Map<K, Set<string>>, key: K): Set<string> {
    let s = map.get(key);
    if (!s) {
      s = new Set();
      map.set(key, s);
    }
    return s;
  }

  private _getOrCreatePresenceMap(clubId: string): Map<string, ClubPresence> {
    let m = this.presence.get(clubId);
    if (!m) {
      m = new Map();
      this.presence.set(clubId, m);
    }
    return m;
  }

  private _ensurePresence(userId: string, clubId: string): void {
    const presenceMap = this._getOrCreatePresenceMap(clubId);
    if (!presenceMap.has(userId)) {
      presenceMap.set(userId, {
        userId,
        status: 'online',
        updatedAt: new Date().toISOString(),
      });
    }
  }

  private _broadcastLeaveEvent(userId: string, clubId: string): void {
    const members = this.clubSubs.get(clubId);
    if (!members || members.size === 0) return;

    const presenceMap = this.presence.get(clubId);
    const remaining = Array.from(presenceMap?.values() ?? []);

    const leaveMsg: ClubPresenceUpdateMsg = {
      type: 'CLUB_PRESENCE_UPDATE',
      clubId,
      members: remaining,
      event: 'leave',
      changed: { userId, status: 'away', updatedAt: new Date().toISOString() },
    };
    this.fanOut(members, leaveMsg);
  }
}

// Singleton — the server uses one global hub. Tests construct fresh instances.
export const channelHub = new ChannelHub();
