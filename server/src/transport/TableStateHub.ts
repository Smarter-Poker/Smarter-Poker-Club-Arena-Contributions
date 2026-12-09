/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * TableStateHub — in-process pub/sub for authoritative game state
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Purpose
 * -------
 * Provides the single in-process fan-out from ServerTableEngine events to every
 * subscribed WebSocket connection for a given tableId. This is the replacement
 * for the Supabase Realtime "broadcast channel" path used today.
 *
 * Responsibilities
 *   1. Maintain a set of subscribers per tableId.
 *   2. Hand each new subscriber the latest SNAPSHOT immediately (no wait for
 *      the next engine event).
 *   3. Assign a monotonic `seq` number per tableId for every publish, so the
 *      client can detect gaps and request a RESYNC.
 *   4. Compute deltas via RFC-6902 JSON Patch against the last snapshot.
 *   5. Offer cheap metrics (subscriber count, last seq, last publish time).
 *   6. Hold a reveal-class EVENT for the few seconds it stays meaningful, so a
 *      client subscribing or resyncing inside that window still receives it
 *      (D3 — see HUB_MAX_EVENT_REPLAY_MS). Bounded and self-expiring; this is
 *      NOT an event log and nothing survives a restart.
 *
 * Non-goals
 *   - Does not know about WebSockets directly — accepts any object implementing
 *     the minimal `HubSubscriber` interface. Keeps this class trivially unit-
 *     testable without a ws server.
 *   - Does not persist. Server restart → seq resets to 0, forced RESYNC.
 *     (See Phase 1.1 spec §10 Q2.)
 *   - Does not authenticate. EngineWebSocketServer does JWT checks before
 *     calling .subscribe().
 *   - Does not scrub per-player data (hole cards). The state published to the
 *     Hub is already the public-scrubbed shape from ServerTableEngine.
 */

// fast-json-patch ships as CommonJS; Node-ESM can only import it as a
// default import, so destructure `compare` from the default export.
import jsonPatch from 'fast-json-patch';
import { ObservedHands } from './ObservedHands.js';
import { SeatAliasBook, withoutSeatNames } from './SeatAliasBook.js';
import type { ObservedHandReceipt } from './ObservedHands.js';
import { WEBSOCKET_HARD_BACKPRESSURE_BYTES as HUB_HARD_BACKPRESSURE_BYTES } from './webSocketBackpressure.js';
import type { Operation as JsonPatchOperation } from 'fast-json-patch';
import { captureAllInEquity, captureRitEvent } from '../services/supabase/handFacts.js';
import { playerExperienceTelemetry } from '../observability/PlayerExperienceTelemetry.js';
const { compare } = jsonPatch;

// ─── Types ────────────────────────────────────────────────────────────────────

export type GameStateSnapshot = Record<string, unknown>;

export interface SnapshotMessage {
  type: 'SNAPSHOT';
  tableId: string;
  seq: number;
  state: GameStateSnapshot;
}

export interface DeltaMessage {
  type: 'DELTA';
  tableId: string;
  seq: number;
  prev: number;
  patch: JsonPatchOperation[];
}

export interface EventMessage {
  type: 'EVENT';
  tableId: string;
  /**
   * SHOWDOWN POLISH 2026-08-25: monotonic per-table event sequence. Events
   * ride the same socket as snapshots but their client-side dispatch is
   * deliberately deferred a macrotask (see EngineStateClient), so relative
   * ordering between two EVENTs was observable only by arrival luck. The seq
   * makes it a fact: a consumer can order, de-duplicate, and detect a gap.
   * Optional so recorded fixtures and older payloads stay valid.
   */
  seq?: number;
  /**
   * BBJ build plan phase 1 (2026-09-05): the engine's clock at the moment
   * this frame was SENT - the live emission, or the replay. A client that
   * judges an event's freshness (a jackpot celebration must play only for a
   * hit that just happened, never for a replayed one hours old) used to
   * compare the event's `emitted_at` against the DEVICE clock, so a phone
   * running a few minutes fast silently refused every celebration, forever,
   * with nothing to report. With the engine's own "now" on the envelope the
   * comparison is engine-clock to engine-clock and the device clock is out
   * of the decision. Optional so recorded fixtures stay valid.
   */
  ts?: number;
  payload: Record<string, unknown>;
}

/**
 * 2026-09-04 (disconnect audit items 11 + 12): a frame for ONE player at a
 * table, outside the public seq chain. Hole cards and the armed pre-action
 * are per-player facts; the shared snapshot cannot carry them and the
 * Supabase Realtime + poll path they used to travel by is a second transport
 * for the one thing a seat cannot play without. Never retained, never
 * replayed: the engine re-sends on RESYNC.
 */
export interface UserEventMessage {
  type: 'USER_EVENT';
  tableId: string;
  payload: Record<string, unknown>;
}

export type HubMessage = SnapshotMessage | DeltaMessage | EventMessage | UserEventMessage;

export interface TableStateHubMemoryStats {
  rooms: number;
  emptyZombieRooms: number;
  eventSeqs: number;
  projections: number;
  retainedTables: number;
  observedActive: number;
  observedFinished: number;
  pendingRailbirdFlushes: number;
}

/**
 * Minimal interface a subscriber must satisfy.
 * The ws WebSocket class already has `.send` and `.readyState`, so a real
 * ws.WebSocket object is a valid HubSubscriber as-is.
 */
export interface HubSubscriber {
  readonly id: string;
  readonly readyState: number; // ws.OPEN === 1
  /** 2026-09-04: who is behind this socket, so sendToUser can find them. */
  readonly userId?: string;
  /**
   * B12: bytes queued in the socket's send buffer but not yet flushed to the
   * network. `ws.WebSocket` exposes this natively; it is optional here so test
   * doubles stay trivial (an absent value is read as 0, i.e. "not backed up").
   */
  readonly bufferedAmount?: number;
  send(data: string): void;
  sendPrivate?(data: string, delivered?: () => void): void;
  /**
   * 2026-08-24: optional transport-supplied eviction. When the hub hard-drops
   * a hopeless subscriber (bufferedAmount past HARD), it used to only remove
   * it from the room — the SOCKET STAYED OPEN, receiving nothing, and the
   * client sat blind until its own staleness watchdog fired up to 60s later.
   * The transport knows how to end its connection cleanly (close the single
   * socket / unsubscribe the mux table), which routes the client into its
   * reconnect ladder IMMEDIATELY and gets a fresh snapshot in seconds.
   */
  evict?(): void;
}

/**
 * B12 — WebSocket backpressure thresholds.
 *
 * There was no backpressure at all: every publish called `send` on every
 * subscriber regardless of how far behind they were, so one slow consumer grew
 * an unbounded send buffer full of full-state deltas until the process ran out
 * of memory. Nothing anywhere read `bufferedAmount`.
 *
 * SOFT: stop sending DELTA/EVENT to a socket this far behind. Dropping a DELTA
 * is caught by the next state seq gap and client RESYNC. Before a new decision,
 * the hub instead repairs a known state loss directly: a quiet turn may not
 * have another DELTA to expose the gap. SNAPSHOTs are
 * never dropped, because a snapshot is how a gapped client gets well again.
 *
 * HARD: the socket is hopeless. Evict it; the client reconnects and resubscribes
 * from a clean snapshot, which is cheaper than holding megabytes for it.
 */
const HUB_SOFT_BACKPRESSURE_BYTES = 256 * 1024;

/**
 * Phase 3 Stream 3: Coalescing interval for unseated spectators / railbirds.
 * Seated players and anonymous/pre-players rooms always receive immediate 0ms
 * delivery; unseated railbirds coalesce rapid non-critical DELTAs up to this
 * interval and receive the room's already-cached SNAPSHOT on flush so they
 * never observe a DELTA seq gap or trigger RESYNC storms.
 */
export const RAILBIRD_COALESCE_MS = 500;

/**
 * D3 (2026-08-25) — REVEAL RETENTION. A tiny, self-expiring hold for the
 * handful of events a client must not silently lose.
 *
 * THE DEFECT. `emitEvent` opened with `const room = this.rooms.get(tableId);
 * if (!room) return;` and nothing anywhere kept the message. An EVENT was
 * therefore a single un-replayed packet: a client whose socket was down for
 * the one instant the event was emitted — reconnecting, mid-upgrade, or
 * soft-dropped by the backpressure rule above — never saw it and never could.
 * `resync` did not close the hole either, because it re-sends only the
 * SNAPSHOT, and the snapshot carries no multiplier.
 *
 * For a Spin & Go that is not a cosmetic loss. The wheel is emitted ONCE, by
 * TournamentManagerBase.start(), inside a `catch { reportError }` — miss it
 * and the player never learns what the table is playing for.
 *
 * WHY THIS IS NOT AN EVENT LOG. Only an event that ASKS to be retained is
 * retained, by carrying a numeric `replay_until` (the instant after which it
 * is meaningless — for the Spin sequence, the moment the engine is allowed to
 * deal). Retention is capped three ways: per event by its own deadline, hard-
 * capped at HUB_MAX_EVENT_REPLAY_MS regardless of what the emitter asks for;
 * per table at HUB_MAX_RETAINED_EVENTS_PER_TABLE; and globally at
 * HUB_MAX_RETAINED_TABLES. Expired entries are dropped on every touch. There
 * is no history, no persistence, and nothing survives a restart.
 *
 * WHY NOT PUT IT IN THE SNAPSHOT. Law 1.16: a snapshot must never trigger an
 * animation. A replay is therefore the SAME discrete named EVENT, re-sent to
 * one subscriber, tagged `replayed: true` so the client can tell a catch-up
 * from a live beat and animate against `reveal_at` rather than its own clock.
 */
const HUB_MAX_EVENT_REPLAY_MS = 60_000;
/**
 * FOUR WAS TOO FEW THE MOMENT THE JACKPOT GREW A SECOND BEAT (2026-09-06).
 *
 * MEASURED, not guessed. Every emit on a cash table that asks to be retained
 * is a Bad Beat Jackpot beat, and one jackpot hand can now produce five:
 *
 *     bbj_hit                ServerTableEngineSettlement (detection)
 *     bbj_payout_pending     the money could not land now (BBJ phase 2.2)
 *     bbj_payout_complete    the celebration
 *     bbj_hit_global         the club-wide card
 *     bbj_payout_paid        FeeReconciler, when the drain lands it late
 *
 * Three of those existed when the cap was written, so four had a whole beat of
 * headroom. Phase 2 added two and did not revisit it, which made the splice
 * below drop the OLDEST - `bbj_hit`, the one carrying the hand names the
 * celebration is built from, and the one whose own retention comment says it
 * exists so a player reconnecting through the hit still gets them.
 *
 * Eight is five plus a beat of headroom for the next one, and it is still a
 * per-table bound on a map already capped at HUB_MAX_RETAINED_TABLES, so the
 * worst case is 512 * 8 short-lived entries that expire on their own deadline
 * within HUB_MAX_EVENT_REPLAY_MS. `aJackpotIsNeverLost` pins the arithmetic so
 * the NEXT retained event has to come and read this.
 *
 * AND THE NEXT ONE CAME (2026-09-09, must-move audit). `seat_moved` is now
 * retained too: it is the one packet that tells a hero's client their chair is
 * at another table now, and fired once it was lost by any client that happened
 * to be between reconnects at that instant. A BREAKING table emits one per
 * seat AT A SINGLE HAND BOUNDARY - nine on a 9-max - so the arithmetic is no
 * longer five:
 *
 *     5 jackpot beats + 9 seat_moved on a breaking 9-max = 14
 *
 * Sixteen is that plus a beat of headroom. Under the old eight the per-table
 * splice below would have dropped the OLDEST, which is `bbj_hit` - the beat
 * whose own comment above says it must survive. Still bounded: 512 * 16
 * entries that expire on their own deadline within HUB_MAX_EVENT_REPLAY_MS.
 */
const HUB_MAX_RETAINED_EVENTS_PER_TABLE = 16;
const HUB_MAX_RETAINED_TABLES = 512;

/**
 * One retained event. `delivered` is a WeakSet so a subscriber that already
 * received the event live is never handed it twice by a subsequent resync —
 * replaying a wheel a client is already animating would restart it.
 */
interface RetainedEvent {
  payload: Record<string, unknown>;
  replayUntil: number;
  delivered: WeakSet<HubSubscriber>;
}

/**
 * Per-tableId bookkeeping stored on the hub.
 */
interface TableRoom {
  tableId: string;
  subscribers: Set<HubSubscriber>;
  lastSnapshot: GameStateSnapshot | null;
  lastSnapshotJson: string | null;
  /**
   * Deferred snapshot builder registered by `publishLazy()` while a table has
   * zero WebSocket subscribers. Materialized on demand in `subscribe()` or
   * `resync()` so unwatched tables pay zero projection/clone/diff CPU per
   * action (incident 1e532243).
   */
  lazySnapshotProvider: (() => GameStateSnapshot | null) | null;
  lazySnapshotOwner?: object;
  lastSeq: number;
  lastPublishedAt: number;
  /** State loss belongs to this room, even on a socket shared by several tables. */
  missingState: WeakSet<HubSubscriber>;
  /** Seated user_ids from the latest wireState carrying a `players` array; null until seen. */
  seatedUserIds: Set<string> | null;
  /** True when at least one unseated railbird has skipped a DELTA and awaits a SNAPSHOT flush. */
  railbirdDirty: boolean;
  /** Subscribers that skipped at least one DELTA and must receive a cached SNAPSHOT next. */
  coalescedRailbirds: Set<HubSubscriber>;
  /** Subscribers that have received at least one state frame in this room. */
  railbirdInitialized: WeakSet<HubSubscriber>;
  /** Epoch ms of the last railbird flush, or null before the first flush. */
  lastRailbirdFlushAt: number | null;
  /** Single per-room coalescing timer for unseated railbirds. */
  railbirdTimer: ReturnType<typeof setTimeout> | null;
}

function extractSeatedUserIds(state: GameStateSnapshot): Set<string> | null {
  const players = (state as { players?: unknown }).players;
  if (!Array.isArray(players)) return null;
  const ids = new Set<string>();
  for (let i = 0; i < players.length; i++) {
    const uid = (players[i] as { user_id?: unknown } | null | undefined)?.user_id;
    if (typeof uid === 'string' && uid.length > 0) ids.add(uid);
  }
  return ids;
}

function seatSetsEqual(a: Set<string> | null, b: Set<string>): boolean {
  if (a === null || a.size !== b.size) return false;
  for (const id of b) {
    if (!a.has(id)) return false;
  }
  return true;
}

function isCriticalRailbirdStage(state: GameStateSnapshot): boolean {
  const stage = (state as { stage?: unknown }).stage;
  return stage === 'showdown' || stage === 'complete' || stage === 'idle' || stage === 'waiting';
}

/**
 * Normalize a value to the exact JSON wire shape that `JSON.parse(JSON.stringify(x))`
 * produces, in a single pass without encoding/parsing a multi-KB JSON string on
 * every publish (incident 1e532243).
 */
function cloneJsonWire(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') return undefined;
  const withToJson = value as { toJSON?: unknown };
  if (typeof withToJson.toJSON === 'function') {
    return cloneJsonWire((withToJson.toJSON as () => unknown).call(value));
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        out[i] = null;
      } else {
        const cloned = cloneJsonWire(item);
        out[i] = cloned === undefined ? null : cloned;
      }
    }
    return out;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const item = src[key];
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
    const cloned = cloneJsonWire(item);
    if (cloned !== undefined) out[key] = cloned;
  }
  return out;
}

/** Short-circuit structural equality on JSON-wire-normalized values (0 allocations). */
function wireStateEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!wireStateEquals(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
    if (!wireStateEquals(recA[key], recB[key])) return false;
  }
  return true;
}

// ─── Hub ──────────────────────────────────────────────────────────────────────

export class TableStateHub {
  private rooms: Map<string, TableRoom> = new Map();
  /** A virtual public hand temporarily owns a halted physical observer room. */
  private projections = new Map<string, { owner: object; active: () => boolean }>();
  /**
   * Anonymous tables (review F4.3, 2026-12-08): one alias book per room. Every
   * frame a room sends passes through its book at the send itself, so no seat's
   * account id reaches another viewer. See SeatAliasBook.ts.
   */
  private aliasBooks = new Map<string, SeatAliasBook>();

  /**
   * The owning dealer states whether its table is anonymous. `true` holds for
   * the life of the process (a retained event may still replay after the
   * engine is torn down); `false` ends it.
   */
  declareAnonymous(tableId: string, anonymous: boolean): void {
    if (!anonymous) {
      this.aliasBooks.delete(tableId);
      return;
    }
    this.aliasBook(tableId).declared = true;
  }

  /** The dealer's own roster, registered before any frame can name it. */
  registerSeatUsers(tableId: string, userIds: Iterable<unknown>, anonymousRoom = false): void {
    // `anonymousRoom` opens a book that lasts as long as its room (a Lightning
    // player room), for a dealer whose first frame of a hand is an event.
    const book = anonymousRoom ? this.aliasBook(tableId) : this.aliasBooks.get(tableId);
    if (!book) return;
    for (const id of userIds) book.register(id);
  }

  /**
   * The alias every other viewer of this anonymous room sees for an account
   * (registered now if the book did not know it yet), or null when the room is
   * not anonymous or the id is not an account id. For a frame the engine sends
   * outside the hub, on the public `table:<id>` channel (review E2).
   */
  publicAliasOf(tableId: string, userId: string): string | null {
    const book = this.aliasBooks.get(tableId);
    if (!book) return null;
    book.register(userId);
    return book.aliasOf(userId);
  }

  /** True when this room's frames are sent through an alias book. */
  isAnonymous(tableId: string): boolean {
    return this.aliasBooks.has(tableId);
  }

  /**
   * One viewer's copy of a JSON text about this table (GET /state uses it):
   * unchanged at an ordinary table, aliased at an anonymous one.
   */
  viewerText(
    tableId: string,
    json: string,
    viewerId: string | null | undefined,
    payload?: unknown
  ): string {
    if ((payload as { is_anonymous?: unknown } | null | undefined)?.is_anonymous === true) {
      this.aliasBook(tableId);
    }
    const book = this.aliasBooks.get(tableId);
    if (!book) return json;
    if (payload !== undefined) book.learn(payload);
    return book.viewerText(json, viewerId);
  }

  private aliasBook(tableId: string): SeatAliasBook {
    let book = this.aliasBooks.get(tableId);
    if (!book) {
      book = new SeatAliasBook();
      this.aliasBooks.set(tableId, book);
    }
    return book;
  }

  /** A published state that says it is anonymous makes its room anonymous, whoever dealt it. */
  private learnAliases(tableId: string, payload: unknown, isState: boolean): void {
    if (isState && (payload as { is_anonymous?: unknown } | null)?.is_anonymous === true) {
      this.aliasBook(tableId);
    }
    this.aliasBooks.get(tableId)?.learn(payload);
  }

  /** An inferred book goes with its room once nothing retained could still replay through it. */
  private dropInferredAliases(tableId: string): void {
    const book = this.aliasBooks.get(tableId);
    if (book && !book.declared && !this.retained.has(tableId)) this.aliasBooks.delete(tableId);
  }

  claimPublicProjection(tableId: string, owner: object, active: () => boolean): void {
    if (this.projections.get(tableId)?.owner !== owner) {
      this.retained.delete(tableId);
      const room = this.rooms.get(tableId);
      if (room) {
        room.lazySnapshotProvider = null;
        room.lazySnapshotOwner = undefined;
      }
    }
    this.projections.set(tableId, { owner, active });
  }

  private acceptsPublisher(tableId: string, owner?: object): boolean {
    const projection = this.projections.get(tableId);
    if (!projection) return owner === undefined;
    if (!projection.active()) {
      this.projections.delete(tableId);
      this.retained.delete(tableId);
      return owner === undefined;
    }
    return projection.owner === owner;
  }
  /** B12: messages skipped because a socket was backed up past the soft limit. */
  private observedHands = new ObservedHands<HubSubscriber>();

  /** Snapshot into the original immutable hand submission, without consuming. */
  completedObserverReceipts(table: string, number: number): ObservedHandReceipt[] {
    return this.observedHands.receipts(table, number);
  }
  private softDropped = 0;
  /** B12: subscribers evicted because a socket blew past the hard limit. */
  private hardDropped = 0;
  /** An evicted adapter stays retired until the transport creates a fresh one. */
  private hardEvicted = new WeakSet<HubSubscriber>();
  /** D3: reveal-class events still inside their own replay window, per table. */
  private retained: Map<string, RetainedEvent[]> = new Map();
  /** D3: how many retained events have been handed to a late/reconnecting sub. */
  private replayedEvents = 0;

  /**
   * Lazy publish for high-frequency table broadcasts: when zero subscribers are
   * watching `tableId`, store `buildState` without invoking it (avoiding full
   * hand-state projection, `cloneJsonWire`, and structural diffing on ~180
   * unwatched tables per action, incident 1e532243). When at least one
   * subscriber is attached, evaluate `buildState` immediately and run the
   * exact `publish()` SNAPSHOT/DELTA path.
   */
  publishLazy(tableId: string, buildState: () => GameStateSnapshot | null, owner?: object): number {
    if (!this.acceptsPublisher(tableId, owner)) return this.rooms.get(tableId)?.lastSeq ?? 0;
    const room = this.getOrCreateRoom(tableId);
    if (room.subscribers.size > 0) {
      const state = buildState();
      if (!state) return room.lastSeq;
      return this.publish(tableId, state, owner);
    }
    room.lazySnapshotProvider = buildState;
    room.lazySnapshotOwner = owner;
    room.lastSnapshot = null;
    room.lastSnapshotJson = null;
    room.lastPublishedAt = Date.now();
    return room.lastSeq;
  }

  /**
   * Publish a new authoritative state for the table.
   * First publish for a table → sends SNAPSHOT to all subscribers.
   * Subsequent publishes → computes JSON Patch diff, sends DELTA.
   * Messages go out to every OPEN subscriber; closed subscribers are evicted.
   */
  publish(tableId: string, state: GameStateSnapshot, owner?: object): number {
    if (!this.acceptsPublisher(tableId, owner)) return this.rooms.get(tableId)?.lastSeq ?? 0;
    // Diff the same JSON shape clients actually receive. structuredClone
    // retains undefined object keys which JSON omits, causing later DELTAs
    // to replace/remove paths absent from the client's SNAPSHOT. Normalize
    // in one pass (cloneJsonWire) before touching room state, avoiding a
    // full JSON.stringify + JSON.parse round trip on every publish.
    const wireState = cloneJsonWire(state) as GameStateSnapshot;
    this.learnAliases(tableId, wireState, true);
    const room = this.getOrCreateRoom(tableId);
    room.lazySnapshotProvider = null;
    room.lazySnapshotOwner = undefined;
    const prev = room.lastSeq;
    const next = prev + 1;
    const nextSeated = extractSeatedUserIds(wireState);
    const seatSetChanged = nextSeated !== null && !seatSetsEqual(room.seatedUserIds, nextSeated);
    if (nextSeated !== null) {
      room.seatedUserIds = nextSeated;
    }

    if (room.subscribers.size === 0) {
      // Unwatched table fast-path: preserve exact Round 25 no-op seq semantics
      // and late-join SNAPSHOT state without building RFC-6902 patch arrays or
      // stringifying a message nobody is subscribed to receive (1e532243).
      if (room.lastSnapshot && wireStateEquals(room.lastSnapshot, wireState)) {
        room.lastPublishedAt = Date.now();
        return prev;
      }
      room.lastSnapshot = wireState;
      room.lastSnapshotJson = null;
      room.lastSeq = next;
      room.lastPublishedAt = Date.now();
      return next;
    }

    let message: SnapshotMessage | DeltaMessage;
    if (!room.lastSnapshot) {
      message = { type: 'SNAPSHOT', tableId, seq: next, state: wireState };
    } else {
      // Phase 4 Stream 3: 0-allocation structural equality fast-path before
      // invoking fast-json-patch.compare() on identical no-op publishes.
      if (wireStateEquals(room.lastSnapshot, wireState)) {
        room.lastPublishedAt = Date.now();
        return prev;
      }
      const patch = compare(room.lastSnapshot, wireState) as JsonPatchOperation[];
      // ROUND 25 FIX (Bible V8 §6 reconnect FSM): no-op publishes (empty patch)
      // MUST NOT advance seq, otherwise the next real DELTA carries
      // prev=lastSeq+N which the client sees as a gap — triggering a spurious
      // resync (full snapshot resend) on every "engine ticked but state didn't
      // change" cycle. Liveness is signalled by lastPublishedAt + the next
      // real DELTA, not by seq numbers the client never sees. Just bump
      // the timestamp and bail.
      if (patch.length === 0) {
        room.lastPublishedAt = Date.now();
        return prev;
      }
      message = { type: 'DELTA', tableId, seq: next, prev, patch };
    }

    room.lastSnapshot = wireState;
    room.lastSnapshotJson = null;
    room.lastSeq = next;
    room.lastPublishedAt = Date.now();

    this.broadcastState(room, message, seatSetChanged);
    return next;
  }

  private snapshotPayload(room: TableRoom): string {
    if (room.lastSnapshotJson === null) {
      const snap: SnapshotMessage = {
        type: 'SNAPSHOT',
        tableId: room.tableId,
        seq: room.lastSeq,
        state: room.lastSnapshot!,
      };
      room.lastSnapshotJson = JSON.stringify(snap);
    }
    return room.lastSnapshotJson;
  }

  /**
   * Late-join / reconnect / RESYNC snapshots must carry a fresh `server_time_ms`
   * so a reconnecting client's clock estimator does not adopt a stale timestamp
   * from an earlier publish and miscalculate the remaining turn countdown.
   * Leaves `room.lastSnapshot` untouched so subsequent RFC-6902 DELTA diffs
   * stay consistent for all subscribers.
   */
  private resyncSnapshotPayload(room: TableRoom): string {
    const snap = room.lastSnapshot;
    if (snap && typeof snap.server_time_ms === 'number' && Number.isFinite(snap.server_time_ms)) {
      const now = Date.now();
      if (now > snap.server_time_ms) {
        const fresh: SnapshotMessage = {
          type: 'SNAPSHOT',
          tableId: room.tableId,
          seq: room.lastSeq,
          state: { ...snap, server_time_ms: now },
        };
        return JSON.stringify(fresh);
      }
    }
    return this.snapshotPayload(room);
  }

  private materializeLazySnapshot(room: TableRoom): GameStateSnapshot | null {
    if (room.lastSnapshot) return room.lastSnapshot;
    const provider = room.lazySnapshotProvider;
    if (!provider) return null;
    if (!this.acceptsPublisher(room.tableId, room.lazySnapshotOwner)) {
      room.lazySnapshotProvider = null;
      room.lazySnapshotOwner = undefined;
      return null;
    }
    let raw: GameStateSnapshot | null;
    try {
      raw = provider();
    } catch {
      return null;
    }
    if (!raw) return null;
    const wireState = cloneJsonWire(raw) as GameStateSnapshot;
    this.learnAliases(room.tableId, wireState, true);
    const nextSeated = extractSeatedUserIds(wireState);
    if (nextSeated !== null) {
      room.seatedUserIds = nextSeated;
    }
    room.lastSnapshot = wireState;
    room.lastSnapshotJson = null;
    room.lastSeq += 1;
    room.lastPublishedAt = Date.now();
    return wireState;
  }

  /**
   * Attach a subscriber to a table. The subscriber immediately receives a
   * SNAPSHOT of the current state if one exists. If the table has never
   * published, the subscriber is held and receives the next publish.
   */
  subscribe(tableId: string, sub: HubSubscriber): void {
    if (this.hardEvicted.has(sub)) return;
    const room = this.getOrCreateRoom(tableId);
    room.subscribers.add(sub);
    if (this.materializeLazySnapshot(room)) {
      this.sendSnapshot(room, sub, this.resyncSnapshotPayload(room));
    }
    // D3: a client that connects DURING the reveal window still gets the
    // reveal. The snapshot above cannot carry it (Law 1.16 — a snapshot must
    // never trigger an animation), so it arrives as the same discrete EVENT.
    this.replayRetained(tableId, sub);
  }

  /**
   * Remove a subscriber from a table. Safe to call with unknown ids.
   */
  unsubscribe(tableId: string, sub: HubSubscriber): void {
    const room = this.rooms.get(tableId);
    if (!room) return;
    room.subscribers.delete(sub);
    this.cleanupRailbirdSubscriber(room, sub);
    this.observedHands.leave(sub, tableId);
    this.pruneEmptyResetRoom(tableId, room);
  }

  /**
   * Remove a subscriber from every table it was attached to. Call on ws.close.
   */
  unsubscribeAll(sub: HubSubscriber): void {
    for (const [tableId, room] of this.rooms) {
      if (room.subscribers.delete(sub)) {
        this.cleanupRailbirdSubscriber(room, sub);
        this.pruneEmptyResetRoom(tableId, room);
      }
    }
    this.observedHands.leave(sub);
  }

  private pruneEmptyResetRoom(tableId: string, room: TableRoom): void {
    if (
      room.subscribers.size === 0 &&
      room.lastSnapshot === null &&
      room.lazySnapshotProvider === null
    ) {
      this.clearRailbirdTimer(room);
      room.railbirdDirty = false;
      room.coalescedRailbirds.clear();
      this.observedHands.clear(tableId);
      this.rooms.delete(tableId);
      this.eventSeqs.delete(tableId);
      this.dropInferredAliases(tableId);
    }
  }

  /**
   * Emit a transient event (e.g. time bank timeout, insurance offer) to all subscribers.
   */
  emitEvent(tableId: string, payload: Record<string, unknown>, owner?: object): void {
    if (!this.acceptsPublisher(tableId, owner)) return;
    // STATS FACT LAYER 2026-08-21 — capture all-in equity on its way past.
    //
    // ServerTableEngineRunout.broadcastAllInEquity() computes EXACT all-in
    // equity (every hand is known at an all-in, so it prices each holding
    // against the known others rather than a random range) and then discards
    // it: the number goes to clients and a Prometheus histogram, and nowhere
    // else. It is the whole basis of an EV-vs-actual "luck" graph and it was
    // being thrown away on every all-in.
    //
    // Runout.ts is above the deploy channel's per-file size ceiling, so we
    // intercept here instead of editing it. This MUST sit above the
    // `if (!room) return` below: that early return fires on tables with no
    // subscribers, and a hand nobody is watching still counts.
    if (!owner) captureAllInEquity(tableId, payload);
    // RIT/insurance lifecycle telemetry - see handFacts.captureRitEvent for
    // why this exists. Same placement rationale: above the `if (!room) return`,
    // because an offer nobody is subscribed to still happened.
    if (!owner) captureRitEvent(tableId, payload);

    // D3: retain BEFORE the `if (!room) return` below, for the same reason the
    // two captures above sit there — the early return fires while a table has
    // no room at all (nobody has ever subscribed, or every socket is currently
    // between reconnects), and that is precisely the case this exists for. An
    // event nobody could receive still happened, and for the reveal window it
    // is still worth receiving.
    // Anonymous table (review F4.3): learn who the event names, then drop every
    // name and picture from the copy that is retained and sent. The captures
    // above read the engine's own object and are unaffected.
    this.learnAliases(tableId, payload, false);
    if (this.aliasBooks.has(tableId)) payload = withoutSeatNames(payload);
    const retention = this.retainIfReplayable(tableId, payload);

    if (payload.type === 'hand_started') {
      playerExperienceTelemetry.recordHandDealt();
    }

    const room = this.rooms.get(tableId);
    if (!room) return;
    const handNumber = Number(payload.hand_number);
    if (payload.type === 'hand_started')
      this.observedHands.start(tableId, handNumber, room.subscribers);
    if (payload.type === 'hand_history_saved' && typeof payload.hand_id === 'string') {
      const viewers = this.observedHands.take(tableId, handNumber);
      // The archive ACK also proves the entitlement insert in that same
      // transaction. No fallible second write can lose a completed viewing.
      if (viewers.length)
        this.emitEvent(tableId, { ...payload, type: 'observed_hand_saved' }, owner);
    }
    // SHOWDOWN POLISH 2026-08-25: stamp the per-table event sequence.
    const seq = (this.eventSeqs.get(tableId) ?? 0) + 1;
    this.eventSeqs.set(tableId, seq);
    // The delivered set records who actually got it live, so a later resync
    // from the SAME socket does not replay a beat it already animated.
    this.broadcast(
      room,
      { type: 'EVENT', tableId, seq, ts: Date.now(), payload },
      retention?.delivered
    );
    if (payload.type === 'hand_complete') this.observedHands.finish(tableId, handNumber);
  }

  /** SHOWDOWN POLISH 2026-08-25: per-table monotonic EVENT sequence. */
  private eventSeqs = new Map<string, number>();

  /**
   * Deliver a private frame to every open socket ONE user holds on a table
   * (a player may have the table open in two tabs). Returns how many sockets
   * accepted it synchronously. Authorized asynchronous adapters return zero
   * and invoke onDelivered only after the socket send callback succeeds.
   * Recovery owners retain undelivered state until that acknowledgment.
   */
  sendToUser(
    tableId: string,
    userId: string,
    payload: Record<string, unknown>,
    onDelivered?: () => void
  ): number {
    // A physical observer projection never receives private cash-engine frames.
    if (!this.acceptsPublisher(tableId)) return 0;
    const room = this.rooms.get(tableId);
    if (!room || !userId || room.subscribers.size === 0) return 0;
    let data: string | undefined;
    let delivered = 0;
    for (const sub of room.subscribers) {
      if (sub.userId !== userId) continue;
      if (data === undefined) {
        const message: UserEventMessage = { type: 'USER_EVENT', tableId, payload };
        data = JSON.stringify(message);
        // A private frame can still name the other seats (an offer, a result).
        const book = this.aliasBooks.get(tableId);
        if (book) {
          book.learn(payload);
          const scrubbed: UserEventMessage = {
            type: 'USER_EVENT',
            tableId,
            payload: withoutSeatNames(payload),
          };
          data = book.viewerText(JSON.stringify(scrubbed), userId);
        }
      }
      // Private cards are recovery data, like snapshots: exempt from SOFT,
      // but never allowed to keep growing a socket that has crossed HARD.
      if (sub.sendPrivate) {
        sub.sendPrivate(data, onDelivered);
      } else if (this.safeSend(tableId, sub, data)) {
        delivered++;
        onDelivered?.();
      }
    }
    return delivered;
  }

  /**
   * Re-send the latest snapshot to a single subscriber. Used when the client
   * sends RESYNC after detecting a gap.
   */
  resync(tableId: string, sub: HubSubscriber): boolean {
    const room = this.rooms.get(tableId);
    const snapshot = room ? this.materializeLazySnapshot(room) : null;
    if (room && snapshot) {
      this.sendSnapshot(room, sub, this.resyncSnapshotPayload(room));
    }
    // D3: a RESYNC is the recovery path for a client that MISSED messages, and
    // until now it recovered only state. The snapshot carries no multiplier, so
    // a client that gapped across the reveal used to come back fully caught up
    // on the felt and permanently blind to the wheel. Replay runs whether or
    // not a snapshot existed to send; the return value still means "a snapshot
    // went out", so callers are unaffected.
    this.replayRetained(tableId, sub);
    return !!snapshot;
  }

  /**
   * Drop all state for a table. Call when the engine shuts down a table.
   */
  /**
   * 2026-08-15 CRITICAL FIX. This used to `rooms.delete(tableId)` outright.
   *
   * It is called on every engine teardown — watchdog kill, zombie rebuild,
   * failed start, tournament table break — all of which happen while players
   * are still connected. Deleting the room destroyed its subscriber Set, and
   * there is exactly ONE `hub.subscribe` call site in the server: a NEW
   * WebSocket upgrade. Nothing re-subscribes an existing socket. So the rebuilt
   * engine published into a fresh, empty room while every player's socket
   * stayed open and perfectly healthy — the server PINGs, the client PONGs, and
   * the client receives no SNAPSHOT, no DELTA and no EVENT ever again.
   *
   * That is why a table could look frozen to players even after the server had
   * fully recovered. Keep the room and its subscribers; reset only the sequence
   * state so the next publish is a full SNAPSHOT rather than a DELTA against a
   * pre-restart baseline, and tell the clients why they are about to see a
   * sequence reset.
   */
  dropTable(tableId: string): void {
    const projection = this.projections.get(tableId);
    if (projection && !projection.active()) {
      this.projections.delete(tableId);
    }
    this.observedHands.clear(tableId);
    const room = this.rooms.get(tableId);
    if (!room) return;
    this.clearRailbirdTimer(room);
    room.railbirdDirty = false;
    room.coalescedRailbirds.clear();
    room.seatedUserIds = null;
    room.lastRailbirdFlushAt = null;
    room.railbirdInitialized = new WeakSet();
    if (room.subscribers.size === 0) {
      this.rooms.delete(tableId);
      // Review fix 2026-08-25: the event-seq counter goes with the room, or
      // long-lived processes accumulate one entry per dead table forever.
      this.eventSeqs.delete(tableId);
      this.dropInferredAliases(tableId);
      return;
    }
    room.lastSnapshot = null;
    room.lastSnapshotJson = null;
    room.lazySnapshotProvider = null;
    room.lazySnapshotOwner = undefined;
    room.lastSeq = 0;
    try {
      this.broadcast(room, {
        type: 'EVENT',
        tableId,
        payload: { type: 'engine_restarting' },
      } as HubMessage);
    } catch {
      /* delivery is best-effort; the room reset is the point */
    }
  }

  // ─── Metrics helpers — used by /health and tests ───────────────────────────

  hasSubscribers(tableId: string): boolean {
    return (this.rooms.get(tableId)?.subscribers.size ?? 0) > 0;
  }

  subscriberCount(tableId: string): number {
    return this.rooms.get(tableId)?.subscribers.size ?? 0;
  }

  totalSubscribers(): number {
    let n = 0;
    for (const room of this.rooms.values()) n += room.subscribers.size;
    return n;
  }

  lastSeq(tableId: string): number {
    return this.rooms.get(tableId)?.lastSeq ?? 0;
  }

  hasSnapshot(tableId: string): boolean {
    const room = this.rooms.get(tableId);
    return !!(room && (room.lastSnapshot || room.lazySnapshotProvider));
  }

  /**
   * D3 counters. `retainedTables` above zero for longer than a reveal window
   * means something is asking for retention it does not need; `replayedEvents`
   * counts reveals that would have been lost outright before this existed.
   */
  replayStats(): { retainedTables: number; replayedEvents: number } {
    this.pruneRetained(Date.now());
    return { retainedTables: this.retained.size, replayedEvents: this.replayedEvents };
  }

  /**
   * Phase 4 Stream 3: read-only memory/cardinality snapshot for /ws-metrics
   * and long-uptime leak tracking.
   */
  memoryStats(): TableStateHubMemoryStats {
    this.pruneRetained(Date.now());
    let emptyZombieRooms = 0;
    let pendingRailbirdFlushes = 0;
    for (const room of this.rooms.values()) {
      if (
        room.subscribers.size === 0 &&
        room.lastSnapshot === null &&
        room.lazySnapshotProvider === null
      ) {
        emptyZombieRooms++;
      }
      if (room.railbirdTimer !== null) {
        pendingRailbirdFlushes++;
      }
    }
    const observed = this.observedHands.stats();
    return {
      rooms: this.rooms.size,
      emptyZombieRooms,
      eventSeqs: this.eventSeqs.size,
      projections: this.projections.size,
      retainedTables: this.retained.size,
      observedActive: observed.active,
      observedFinished: observed.finished,
      pendingRailbirdFlushes,
    };
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  /**
   * D3: hold an event only if it declares its own expiry, and only for as long
   * as it declares — never longer than HUB_MAX_EVENT_REPLAY_MS. An emitter that
   * says nothing gets the old behaviour exactly: fire once, keep nothing.
   */
  private retainIfReplayable(
    tableId: string,
    payload: Record<string, unknown>
  ): RetainedEvent | null {
    const asked = Number(payload?.replay_until);
    if (!Number.isFinite(asked)) return null;

    const now = Date.now();
    // The emitter's deadline is a ceiling request, not a grant. A bad or
    // far-future value must not be able to pin an event in memory.
    const replayUntil = Math.min(asked, now + HUB_MAX_EVENT_REPLAY_MS);
    if (replayUntil <= now) return null;

    this.pruneRetained(now);

    let list = this.retained.get(tableId);
    if (!list) {
      // Global ceiling. Retention is best-effort theatre insurance; it must
      // never become a memory commitment the hub cannot bound.
      if (this.retained.size >= HUB_MAX_RETAINED_TABLES) return null;
      list = [];
      this.retained.set(tableId, list);
    }

    const entry: RetainedEvent = { payload, replayUntil, delivered: new WeakSet() };
    list.push(entry);
    if (list.length > HUB_MAX_RETAINED_EVENTS_PER_TABLE) {
      list.splice(0, list.length - HUB_MAX_RETAINED_EVENTS_PER_TABLE);
    }
    return entry;
  }

  /**
   * D3: hand one subscriber every still-live retained event for its table, in
   * emission order, marked `replayed` so the client can distinguish a catch-up
   * from a live beat. Never sends an event that same subscriber already got.
   */
  private replayRetained(tableId: string, sub: HubSubscriber): void {
    if (this.retained.size === 0) return;
    this.pruneRetained(Date.now());
    const list = this.retained.get(tableId);
    if (!list || list.length === 0) return;

    for (const entry of list) {
      if (entry.delivered.has(sub)) continue;
      const message: EventMessage = {
        type: 'EVENT',
        tableId,
        // `ts` is the REPLAY instant, so a freshness check on the client sees
        // the event's true age rather than believing a retained hit is new.
        ts: Date.now(),
        payload: { ...entry.payload, replayed: true },
      };
      if (this.safeSend(tableId, sub, JSON.stringify(message))) {
        entry.delivered.add(sub);
        this.replayedEvents++;
      }
    }
  }

  /** Drop everything past its own deadline, and any table left with nothing. */
  private pruneRetained(now: number): void {
    if (this.retained.size === 0) return;
    for (const [tableId, list] of this.retained) {
      const live = list.filter((e) => e.replayUntil > now);
      if (live.length === 0) this.retained.delete(tableId);
      else if (live.length !== list.length) this.retained.set(tableId, live);
    }
  }

  private getOrCreateRoom(tableId: string): TableRoom {
    let room = this.rooms.get(tableId);
    if (!room) {
      room = {
        tableId,
        subscribers: new Set(),
        lastSnapshot: null,
        lastSnapshotJson: null,
        lazySnapshotProvider: null,
        lastSeq: 0,
        lastPublishedAt: 0,
        missingState: new WeakSet(),
        seatedUserIds: null,
        railbirdDirty: false,
        coalescedRailbirds: new Set(),
        railbirdInitialized: new WeakSet(),
        lastRailbirdFlushAt: null,
        railbirdTimer: null,
      };
      this.rooms.set(tableId, room);
    }
    return room;
  }

  /**
   * 2026-08-15: JSON.stringify is done ONCE for the whole room (C16 perf opt),
   * so a throw here took down delivery for every subscriber AND propagated
   * synchronously into broadcastCurrentState's ~16 mostly-unguarded call sites.
   * Delivery is best-effort; the engine is not.
   */
  private broadcast(
    room: TableRoom,
    message: HubMessage,
    /**
     * D3: when the message is being retained for replay, record who genuinely
     * received it. A subscriber that was soft-dropped here (or whose send
     * threw) is deliberately NOT recorded, so its resync replays the event.
     */
    delivered?: WeakSet<HubSubscriber>
  ): void {
    if (room.subscribers.size === 0) return;

    // C16: serialize ONCE for the whole room. This used to sit inside safeSend,
    // i.e. inside the per-subscriber loop, so a table with a dozen spectators
    // re-stringified the same full-state payload a dozen times per publish. The
    // message is identical for every subscriber — the Hub publishes the already
    // public-scrubbed shape — so there is nothing per-subscriber to serialize.
    const payload =
      message.type === 'SNAPSHOT' && room.lastSnapshot === message.state
        ? this.snapshotPayload(room)
        : JSON.stringify(message);

    // B12: a SNAPSHOT is the recovery path for a client that has missed
    // messages, so it is never dropped. DELTA and EVENT are catch-up-able.
    const droppable = message.type !== 'SNAPSHOT';

    let recoverySnapshot: string | undefined;
    for (const sub of room.subscribers) {
      // A later EVENT has no state-sequence dependency on the wire. After a
      // soft-dropped DELTA it could give an older client a new decision token
      // over the previous street's wagers, before another DELTA exposes a gap.
      // Queue the existing public SNAPSHOT first on the same ordered adapter.
      let repairedDecision = false;
      if (
        message.type === 'EVENT' &&
        message.payload.type === 'turn_change' &&
        room.missingState.has(sub)
      ) {
        if (!this.materializeLazySnapshot(room)) {
          this.canSend(room.tableId, sub);
          continue;
        }
        recoverySnapshot ??= this.resyncSnapshotPayload(room);
        // Like RESYNC, one current snapshot is recovery data, exempt from SOFT.
        // Its decision must follow even if that snapshot crosses SOFT. HARD is
        // still checked before each send and can evict instead of queueing it.
        if (!this.sendSnapshot(room, sub, recoverySnapshot)) continue;
        repairedDecision = true;
      }
      const sent = this.safeSend(room.tableId, sub, payload, droppable && !repairedDecision);
      if (message.type === 'SNAPSHOT') {
        if (sent) room.missingState.delete(sub);
        else room.missingState.add(sub);
      } else if (message.type === 'DELTA' && !sent) {
        room.missingState.add(sub);
      }
      if (!sent) this.observedHands.missed(room.tableId, sub);
      if (sent) delivered?.add(sub);
    }
  }

  private clearRailbirdTimer(room: TableRoom): void {
    if (room.railbirdTimer !== null) {
      clearTimeout(room.railbirdTimer);
      room.railbirdTimer = null;
    }
  }

  private cleanupRailbirdSubscriber(room: TableRoom, sub: HubSubscriber): void {
    room.coalescedRailbirds.delete(sub);
    if (room.subscribers.size === 0 || room.coalescedRailbirds.size === 0) {
      this.clearRailbirdTimer(room);
      room.railbirdDirty = false;
    }
  }

  private isUnseatedRailbird(room: TableRoom, sub: HubSubscriber): boolean {
    if (room.seatedUserIds === null) return false;
    if (typeof sub.userId !== 'string' || sub.userId.length === 0) return false;
    return !room.seatedUserIds.has(sub.userId);
  }

  private broadcastState(
    room: TableRoom,
    message: SnapshotMessage | DeltaMessage,
    seatSetChanged: boolean
  ): void {
    if (room.subscribers.size === 0) return;

    // Rooms where no `players` array has been seen yet keep the exact 0ms path.
    if (room.seatedUserIds === null) {
      this.broadcast(room, message);
      return;
    }

    const now = Date.now();
    const flushRailbirdsNow =
      message.type === 'SNAPSHOT' ||
      seatSetChanged ||
      (room.lastSnapshot !== null && isCriticalRailbirdStage(room.lastSnapshot)) ||
      room.lastRailbirdFlushAt === null ||
      now - room.lastRailbirdFlushAt >= RAILBIRD_COALESCE_MS;

    const droppable = message.type !== 'SNAPSHOT';
    let wirePayload: string | undefined;
    let snapPayload: string | undefined;
    let anyRailbirdDelivered = false;
    let anyRailbirdCoalesced = false;

    for (const sub of room.subscribers) {
      const railbird = this.isUnseatedRailbird(room, sub);
      const needsFirstFrame = railbird && !room.railbirdInitialized.has(sub);
      if (railbird && !flushRailbirdsNow && !needsFirstFrame) {
        room.coalescedRailbirds.add(sub);
        room.railbirdDirty = true;
        anyRailbirdCoalesced = true;
        continue;
      }

      if (message.type === 'DELTA' && room.coalescedRailbirds.has(sub)) {
        snapPayload ??= this.snapshotPayload(room);
        const sent = this.sendSnapshot(room, sub, snapPayload);
        if (sent && railbird) anyRailbirdDelivered = true;
        continue;
      }

      wirePayload ??=
        message.type === 'SNAPSHOT' && room.lastSnapshot === message.state
          ? this.snapshotPayload(room)
          : JSON.stringify(message);

      const sent = this.safeSend(room.tableId, sub, wirePayload, droppable);
      if (message.type === 'SNAPSHOT') {
        if (sent) {
          room.missingState.delete(sub);
          room.coalescedRailbirds.delete(sub);
        } else {
          room.missingState.add(sub);
        }
      } else if (!sent) {
        room.missingState.add(sub);
      }
      if (!sent) {
        this.observedHands.missed(room.tableId, sub);
      } else {
        room.railbirdInitialized.add(sub);
        if (railbird) anyRailbirdDelivered = true;
      }
    }

    if (flushRailbirdsNow) {
      this.clearRailbirdTimer(room);
      room.railbirdDirty = false;
      room.coalescedRailbirds.clear();
      if (anyRailbirdDelivered) {
        room.lastRailbirdFlushAt = now;
      }
    } else if (anyRailbirdCoalesced && room.railbirdTimer === null) {
      const elapsed =
        room.lastRailbirdFlushAt === null ? 0 : Math.max(0, now - room.lastRailbirdFlushAt);
      const delay = Math.max(0, RAILBIRD_COALESCE_MS - elapsed);
      room.railbirdTimer = setTimeout(() => this.flushRailbirds(room), delay);
      room.railbirdTimer.unref?.();
    }
  }

  private flushRailbirds(room: TableRoom): void {
    room.railbirdTimer = null;
    if (!room.railbirdDirty || room.coalescedRailbirds.size === 0 || !room.lastSnapshot) {
      room.railbirdDirty = false;
      room.coalescedRailbirds.clear();
      return;
    }
    const payload = this.snapshotPayload(room);
    const targets = Array.from(room.coalescedRailbirds);
    room.coalescedRailbirds.clear();
    room.railbirdDirty = false;
    room.lastRailbirdFlushAt = Date.now();
    for (const sub of targets) {
      if (!room.subscribers.has(sub)) continue;
      this.sendSnapshot(room, sub, payload);
    }
  }

  private sendSnapshot(room: TableRoom, sub: HubSubscriber, payload: string): boolean {
    const sent = this.safeSend(room.tableId, sub, payload);
    if (!sent) this.observedHands.missed(room.tableId, sub);
    if (sent) {
      room.missingState.delete(sub);
      room.coalescedRailbirds.delete(sub);
      room.railbirdInitialized.add(sub);
    } else {
      room.missingState.add(sub);
    }
    return sent;
  }

  /**
   * Every delivery path shares the hard guard. Direct snapshots, replay and
   * private cards used to bypass broadcast(), so a quiet table's repeated
   * RESYNCs could grow its socket indefinitely without triggering eviction.
   * Recovery frames remain exempt from SOFT. HARD still permits one frame to
   * cross the threshold, then retires the adapter before its next send.
   */
  private safeSend(
    tableId: string,
    sub: HubSubscriber,
    payload: string,
    droppable = false
  ): boolean {
    if (!this.canSend(tableId, sub)) return false;
    const buffered = sub.bufferedAmount ?? 0;
    if (droppable && buffered > HUB_SOFT_BACKPRESSURE_BYTES) {
      this.softDropped++;
      return false;
    }
    try {
      const book = this.aliasBooks.get(tableId);
      sub.send(book ? book.viewerText(payload, sub.userId) : payload);
      return true;
    } catch {
      // A failed replay remains undelivered and can retry if the socket lives.
      return false;
    }
  }

  private canSend(tableId: string, sub: HubSubscriber): boolean {
    if (this.hardEvicted.has(sub) || sub.readyState !== 1 /* ws.OPEN */) {
      const room = this.rooms.get(tableId);
      if (room) {
        room.subscribers.delete(sub);
        this.cleanupRailbirdSubscriber(room, sub);
        this.pruneEmptyResetRoom(tableId, room);
      }
      return false;
    }
    const buffered = sub.bufferedAmount ?? 0;
    if (buffered > HUB_HARD_BACKPRESSURE_BYTES) {
      this.hardDropped++;
      this.hardEvicted.add(sub);
      const room = this.rooms.get(tableId);
      if (room) {
        room.subscribers.delete(sub);
        this.cleanupRailbirdSubscriber(room, sub);
        this.pruneEmptyResetRoom(tableId, room);
      }
      try {
        sub.evict?.();
      } catch {
        /* The adapter is retired even if transport cleanup throws. */
      }
      return false;
    }
    return true;
  }

  /**
   * B12 counters, for the metrics endpoint. A steadily climbing softDropped is
   * the early warning that clients cannot keep up with the publish rate; any
   * hardDropped means a socket was evicted mid-session.
   */
  backpressureStats(): { softDropped: number; hardDropped: number } {
    return { softDropped: this.softDropped, hardDropped: this.hardDropped };
  }
}

// Singleton — the server uses one global hub. Tests construct fresh instances.
export const tableStateHub = new TableStateHub();
