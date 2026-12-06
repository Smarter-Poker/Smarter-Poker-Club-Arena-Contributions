/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * EngineStateClient — native WebSocket client for authoritative game state
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Opens a WebSocket to the Hetzner game engine at /ws/table/:tableId, using
 * Sec-WebSocket-Protocol: bearer, <supabase-jwt> for authentication.
 * Receives SNAPSHOT / DELTA (RFC-6902 JSON Patch) messages and maintains a
 * local authoritative snapshot. Responds to server PING with PONG. Handles
 * reconnect with exponential backoff, seq-gap RESYNC requests, and token
 * refresh if the server closes with 4401.
 *
 * Phase 2 (2026-05-18): Extended with a second connection path at
 * /ws/channel for non-table channels (club presence, tournament events,
 * lobby, hand replay, financials, table meta). The EngineChannelClient
 * class below handles those. RealtimeChannelService uses EngineChannelClient
 * as its transport, eliminating all Supabase Realtime connections.
 *
 * This file does NOT depend on any React or Zustand code so it can be unit-
 * tested with jsdom. The React binding lives in hooks/useEngineTableState.
 */

import { noteServerTime, noteEngineMeasuredOneWayLag, serverNow } from '../utils/serverClock';
import jsonPatch from 'fast-json-patch';
import {
  engineSocketMux,
  MuxTableSocket,
  isMuxEnabled,
  CLOSE_MUX_SUPERSEDED,
  engineSocketUrl,
  accessRefusalFromClose,
  isTournamentTablePausedClose,
  type MuxAccessRefusalCode,
} from './EngineSocketMux';
import type { Operation } from 'fast-json-patch';
import { NATIVE_RESUME_EVENT } from '../lib/nativeResume';
import { withLightningDevice } from '../lightning/lightningDeviceReport';
import { noteLightningUserEvent } from '../lightning/lightningDecisionQueue';
const { applyPatch } = jsonPatch;

/** The socket watchdog cannot run until authentication has returned a token. */
async function tokenForConnection(
  getToken: () => Promise<string | null>,
  signal: AbortSignal
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string | null>((resolve, reject) => {
      onAbort = () => reject(new Error('Engine connection cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      timer = setTimeout(() => reject(new Error('Engine token request timed out')), 15_000);
      // Both outcomes stay observed if the deadline or disconnect wins first.
      Promise.resolve(getToken()).then(resolve, reject);
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

// ─── Protocol types — mirror server/src/transport/TableStateHub.ts ────────────

export type EngineSnapshot = Record<string, unknown> & {
  /** Public virtual hand projected onto a physical Lightning anchor. */
  lightning_observer?: boolean;
};

export interface ServerSnapshotMessage {
  type: 'SNAPSHOT';
  tableId: string;
  seq: number;
  state: EngineSnapshot;
}
export interface ServerDeltaMessage {
  type: 'DELTA';
  tableId: string;
  seq: number;
  prev: number;
  patch: Operation[];
}
export interface ServerPingMessage {
  type: 'PING';
  ts: number;
}
/**
 * Phase 1.1 PR-5: transient EVENT messages for insurance_offers, rit_*,
 * time_bank_*, bbj_*, all_in_equity, rabbit_hunt_available, etc. Emitted
 * by TableStateHub.emitEvent from the server. Payload shape matches the
 * old Supabase broadcast payload (drop-in for existing TablePage handlers).
 */
export interface ServerEventMessage {
  type: 'EVENT';
  tableId: string;
  /**
   * Review fix 2026-08-25: the hub's per-table monotonic event sequence,
   * consumed for same-connection de-duplication. Optional — legacy frames
   * and recorded fixtures omit it.
   */
  seq?: number;
  /** Engine clock at send time (live or replay). See utils/serverClock. */
  ts?: number;
  payload: Record<string, unknown>;
}
/**
 * 2026-09-04 (disconnect audit items 11 + 12): a frame for THIS player only,
 * outside the public sequence. Hole cards and the engine's copy of the armed
 * pre-action arrive this way; the engine re-sends both on RESYNC.
 */
export interface ServerUserEventMessage {
  type: 'USER_EVENT';
  tableId: string;
  payload: Record<string, unknown>;
}
export type ServerMessage =
  | ServerSnapshotMessage
  | ServerDeltaMessage
  | ServerPingMessage
  | ServerEventMessage
  | ServerUserEventMessage;

/**
 * A reconnect / EVENT-sequence gap may prove that HAND_STARTED was lost, but
 * it does not prove that the opening presentation is still timely. Recovery
 * is deliberately fail-closed: it is allowed only for an in-session hand
 * transition, close to the continuity boundary, while the authoritative
 * snapshot is still preflop with empty boards and no player action recorded.
 *
 * This is exported from the transport module because it is the transport-gap
 * contract, and because keeping the decision pure makes the two frame orders
 * testable: gap-before-snapshot and snapshot-before-gap.
 */
export const HAND_START_GAP_RECOVERY_WINDOW_MS = 10_000;

export interface MissedHandStartPresentationEvidence {
  previousHandNumber: number;
  handNumber: number;
  continuityReportedAt: number | null;
  transitionObservedAt: number;
  now: number;
  engineStage: unknown;
  communityCards: readonly unknown[] | null | undefined;
  communityCards2: readonly unknown[] | null | undefined;
  communityCards3: readonly unknown[] | null | undefined;
  lastActions: readonly unknown[] | null | undefined;
}

export function shouldRecoverMissedHandStartPresentation(
  evidence: MissedHandStartPresentationEvidence
): boolean {
  const {
    previousHandNumber,
    handNumber,
    continuityReportedAt,
    transitionObservedAt,
    now,
    engineStage,
    communityCards,
    communityCards2,
    communityCards3,
    lastActions,
  } = evidence;

  // Hydrating hand N with no prior in-session hand is never a missed deal.
  if (!(previousHandNumber > 0) || !(handNumber > 0) || handNumber === previousHandNumber) {
    return false;
  }
  if (typeof continuityReportedAt !== 'number' || !Number.isFinite(continuityReportedAt)) {
    return false;
  }
  const continuityAge = now - continuityReportedAt;
  const transitionAge = now - transitionObservedAt;
  if (
    continuityAge < 0 ||
    transitionAge < 0 ||
    continuityAge > HAND_START_GAP_RECOVERY_WINDOW_MS ||
    transitionAge > HAND_START_GAP_RECOVERY_WINDOW_MS
  ) {
    return false;
  }

  // A late reconnect must never rewind the felt into an opening deal.
  if (String(engineStage || '').toLowerCase() !== 'preflop') return false;
  const boards = [communityCards, communityCards2, communityCards3];
  if (!boards.every((board) => Array.isArray(board) && board.length === 0)) return false;

  // Empty boards alone are not enough: late preflop is already mid-hand.
  if (!Array.isArray(lastActions) || lastActions.some((action) => action != null)) return false;

  return true;
}

// WS close codes the server emits (mirrors CLOSE_* constants on server).
/**
 * Report a client-side connection failure to the engine.
 *
 * DYNAMICALLY IMPORTED ON PURPOSE (2026-09-05). A static import pulled the
 * beacon - and the auth-token module it needs - into the ENTRY CHUNK, which
 * every player downloads before first paint. CI caught it
 * ("2 module(s) entered the entry chunk"). Telemetry about a broken socket
 * must never be part of what a player waits for to see their first frame, so
 * it loads only when something has actually gone wrong.
 */
function beacon(reason: 'auth_failed' | 'stale' | 'handshake_timeout' | 'closed'): void {
  void import('./clientConnectionBeacon')
    .then((m) => m.reportConnectionEvent(reason))
    .catch(() => {
      /* telemetry never disturbs the table */
    });
}

export const CLOSE_AUTH_FAILED = 4401;

/**
 * Does this close frame say "auth", as opposed to "gone"?
 *
 * INLINED, NOT IMPORTED (2026-09-05). Importing it pulled all of
 * `lib/sessionRevoked` into the ENTRY CHUNK every player downloads before
 * first paint - CI caught it at +1kB, and the module is only ever needed
 * AFTER a socket has already failed. The predicate itself is two comparisons;
 * the module behind it loads lazily in `askWhetherTheSessionIsAlive` below.
 * Kept byte-identical to the exported version, which the law pins.
 */
function closeMeansAuth(code: number | undefined, reason: string | undefined): boolean {
  return code === 4401 || /^auth:/.test(String(reason || ''));
}

/**
 * Fetch a genuinely new bundle after a 4426 (Realtime Phase 4, 2026-09-05).
 *
 * `hardReload` rather than `location.reload()`, and REUSED rather than
 * re-written: Dan, 2026-08-19, "a plain window.location.reload() does NOT fix
 * a stale chunk" - the page is running an old index.html, and reloading
 * re-serves that same cached document from the service worker, the bfcache or
 * the edge, straight back into the same refusal. The one implementation lives
 * in `utils/lazyWithRetry`, which drops the service worker, purges Cache
 * Storage and navigates with a cache-busting query. A second copy of that
 * reasoning is how two mechanisms end up disagreeing.
 *
 * Loaded lazily like every other recovery module here: it is needed only once
 * a socket has already been refused, and a static import would put it in the
 * chunk every player downloads before first paint.
 */
/**
 * Single-flight (audit, 2026-09-05). The multiplexed socket carries every
 * table, so one 4426 closes every facade at once and each EngineStateClient
 * answers it - four tables, four concurrent service-worker unregistrations and
 * four Cache Storage purges racing each other on a page that is leaving
 * anyway. The first one wins the navigation; the rest are noise. Latched
 * rather than debounced: there is no second attempt to make.
 */
// Also gates new and in-flight handshakes while the shared reload is pending.
// Once the engine refuses this protocol, reconnecting the same bundle cannot help.
let reloadingForNewBundle = false;

function reloadForNewBundle(): Promise<void> {
  if (reloadingForNewBundle) return Promise.resolve();
  reloadingForNewBundle = true;
  return import('../utils/lazyWithRetry')
    .then((m) => m.hardReload())
    .catch(() => {
      // The recovery module itself could not be fetched, which is usually the
      // same staleness. A plain reload is worse but is better than nothing.
      try {
        window.location.reload();
      } catch {
        /* nothing left to try */
      }
    });
}

/**
 * Ask GoTrue whether the session is still alive, loading the prober lazily.
 * Resolves 'unknown' if the module cannot be loaded, so a chunk that fails to
 * arrive can never sign a player out.
 */
async function askWhetherTheSessionIsAlive(
  source: string
): Promise<'alive' | 'revoked' | 'unknown'> {
  // The auth service may be unreachable during the same outage that closed
  // the engine socket. A probe that never settles must not own the reconnect
  // ladder forever. This bounds only our wait, not the shared SDK operation.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let waiting = true;
  try {
    return await new Promise<'alive' | 'revoked' | 'unknown'>((resolve) => {
      deadline = setTimeout(() => resolve('unknown'), 15_000);
      void import('../lib/sessionRevoked')
        .then((m) => (waiting ? m.handleEngineAuthRejection(source) : ('unknown' as const)))
        .then(resolve, () => resolve('unknown'));
    });
  } finally {
    waiting = false;
    clearTimeout(deadline);
  }
}

/**
 * 2026-09-04 - A REVOKED SESSION IS NOT A RECONNECT (see lib/sessionRevoked).
 *
 * A pre-handshake HTTP refusal reaches JavaScript as close code 1006, the same
 * code as a dropped link, so an engine that still answers a dead token with a
 * bare 401 is indistinguishable from Wi-Fi going out - until it has done it
 * this many times in a row without ever opening. At that point we stop
 * assuming and ask GoTrue whether the session is alive. The engine itself now
 * closes an invalid token with 4401 + `auth:<code>`, which asks immediately.
 *
 * Three, not one: a single 1006 is a normal engine restart or a phone
 * changing networks, and asking GoTrue on every blip would be a reconnect
 * storm against auth. Three consecutive failed handshakes is ~7s on the
 * ladder - long enough to be sure, short enough that nobody waits.
 */
export const HANDSHAKE_FAILURES_BEFORE_SESSION_CHECK = 3;
export const CLOSE_TABLE_NOT_FOUND = 4404;
export const CLOSE_RATE_LIMITED = 4429;
export const CLOSE_SERVER_ERROR = 4500;
export const CLOSE_BAD_REQUEST = 4400;

/**
 * The engine cannot serve the protocol this bundle speaks. Distinct from every
 * other close code because it is the ONE case where reloading the page is the
 * correct answer rather than the lazy one: the fix is genuinely new bytes.
 */
export const CLOSE_UPGRADE_REQUIRED = 4426;

/**
 * How often to try while the engine is inside an ANNOUNCED restart window.
 *
 * The normal ladder doubles to a 30s cap, which is right for an outage of
 * unknown length and wrong for one whose end time the server has already told
 * us: a table that could have come back at :58:02 sits dead until :58:30 for
 * no reason. Five seconds is frequent enough that nobody notices the gap and
 * far too slow to be a storm - a few hundred sockets, once every five seconds,
 * against a box that is either up or not.
 */
export const RESTART_POLL_MS = 5_000;

/**
 * How long past the announced return to keep treating a dead socket as the
 * scheduled restart.
 *
 * The engine is back at ~:58 and the break ends at :00, but a slow boot, a
 * long drain or a wave-scheduled resume can run over. Past this, the window
 * has stopped being an explanation and the normal ladder - with its escalation
 * to 'failed' and everything that hangs off it - takes back over. It has to
 * expire, or one announcement would disable the failsafe forever.
 */
export const RESTART_WINDOW_GRACE_MS = 90_000;

/* The protocol version and the URL builder live in EngineSocketMux and are
   re-exported here, where a reader looks for them. Not because that is the
   tidier home - it is not - but because this module already imports that one,
   so defining them here would make the two import each other, and a cycle
   between a class and the singleton it acquires from breaks at module-init
   time rather than at a call site anyone would suspect. A third module would
   be cleaner still and costs an entry-chunk slot that every player downloads
   before first paint for two constants. */
export { PROTOCOL_VERSION, engineSocketUrl } from './EngineSocketMux';

export type EngineConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed'
  | 'auth_failed'
  /**
   * 2026-09-20: the engine has ruled that this viewer may not watch this
   * table (CLUB_MEMBERSHIP_REQUIRED / OBSERVERS_RESTRICTED). TERMINAL for the
   * ladder: no timer is armed from here, because retrying a verdict is not
   * recovery. Reached only from a mux access refusal; see the onclose branch.
   */
  | 'access_refused';

/**
 * ═══ A TABLE THAT HAS NEVER ANSWERED MAY SIMPLY BE WAKING (2026-09-20) ═════
 *
 * A 4404 sends the ladder straight to its slow end (~30s), which is right for
 * a table this client HAS been connected to: the engine is rehydrating after a
 * restart, or the table closed, and neither is improved by hammering it.
 *
 * It is wrong for a client that has never once connected. That is the host
 * who tapped Start on a table created two seconds ago: the engine builds it on
 * first demand (GameServer.ensureCashTableEngine) and a SUBSCRIBE that loses
 * that race is told TABLE_NOT_FOUND. Thirty seconds of blank felt for a table
 * that was ready after one is how "This Table Is No Longer Running" reached a
 * host looking at their own brand-new game.
 *
 * So the first few 4404s of a client that has NEVER opened stay on the fast
 * end of the same ladder (1s, then 2s steps, plus the usual jitter). After
 * this many, or the moment the client has ever opened, it is today's
 * behaviour exactly.
 */
export const NEVER_CONNECTED_FAST_NOT_FOUND_RETRIES = 3;

/**
 * Mirrors server/src/services/onDemandTableWake.ts (isWakeableCashTable), the
 * rule the engine applies before it will build a table on first demand: a
 * durable, non-deleted cash table whose lifecycle still says it is open.
 *
 * The felt reads the `tables` row with this before it tells anybody "This
 * Table Is No Longer Running" - a row that still passes is a table the engine
 * WILL wake, so the honest move is another attempt, not an obituary. Pure, so
 * the parity with the server's copy is pinned by a test rather than by hope.
 */
export interface WakeableTableRow {
  tournament_id?: string | null;
  status?: string | null;
  game_type?: string | null;
  is_deleted?: boolean | null;
}
export function isStillWakeableTableRow(table: WakeableTableRow | null | undefined): boolean {
  return Boolean(
    table &&
    table.tournament_id == null &&
    table.is_deleted !== true &&
    ['waiting', 'running', 'active'].includes(String(table.status).toLowerCase()) &&
    String(table.game_type ?? 'cash').toLowerCase() === 'cash'
  );
}

export { accessRefusalFromClose, isTournamentTablePausedClose };
export type { MuxAccessRefusalCode };

export interface EngineStateClientOptions {
  /** Base URL, e.g. https://engine.smarter.poker. Scheme is rewritten to ws(s). */
  baseUrl: string;
  tableId: string;
  /** Called every time fresh auth is needed — on initial connect and on 4401 close. */
  getToken: () => Promise<string | null>;
  /** Called whenever the local snapshot changes. */
  onSnapshot: (snap: EngineSnapshot, seq: number) => void;
  /** Called when connection status changes. */
  onStatus?: (status: EngineConnectionStatus) => void;
  /** Called on non-recoverable errors (invalid token, server close with 4500). */
  onError?: (err: { code?: number; reason?: string }) => void;
  /**
   * Called when a transient EVENT message arrives (insurance_offers,
   * rit_*, time_bank_*, bbj_*, etc). Payload is forwarded verbatim.
   */
  onEvent?: (payload: Record<string, unknown>) => void;
  /**
   * Called when a private USER_EVENT frame arrives (hole cards, pre-action).
   * Delivered immediately, never queued or de-duplicated: the payload is
   * idempotent by construction (a full statement of the player's cards or
   * armed action) and the recipient's own guards decide what to do with it.
   */
  onUserEvent?: (payload: Record<string, unknown>) => void;
  /** Maximum reconnect attempts. Default: 10. */
  maxRetries?: number;
  /** Initial backoff ms. Default: 1000. */
  initialDelay?: number;
  /** Max backoff ms. Default: 30000. */
  maxDelay?: number;
}

// ─── Client ───────────────────────────────────────────────────────────────────

export class EngineStateClient {
  private opts: Required<EngineStateClientOptions>;
  private ws: WebSocket | null = null;
  private status: EngineConnectionStatus = 'idle';
  private retryCount = 0;
  /** 2026-09-04: closes since the last successful open (see the constant above). */
  private handshakeFailures = 0;
  /**
   * 2026-09-04: the engine said 4404 for this table and we are on the slow
   * ladder. While this is true the ladder announces 'idle', not
   * 'reconnecting' - see scheduleReconnect and openOnceInner. Cleared on open.
   */
  private tableMissing = false;
  /** 2026-09-20: has THIS client ever reached OPEN? Never reset. */
  private everOpened = false;
  /** 2026-09-20: 4404s answered on the fast ladder (never-connected only). */
  private fastNotFoundRetries = 0;
  /**
   * 2026-09-20: the engine's access verdict, while status is
   * 'access_refused'. Cleared by a socket that opens.
   */
  private accessRefusal: MuxAccessRefusalCode | null = null;
  /**
   * 2026-09-05 (Phase 4): epoch ms until which a dead socket is EXPECTED,
   * because the engine announced a scheduled restart on the maintenance frame.
   * Zero means no window - which is what an engine that does not send
   * `resume_expected_at` leaves it at, so the ladder behaves exactly as it did
   * before against any engine that has not shipped this yet.
   */
  private restartWindowUntil = 0;
  private reconnectTimer: number | null = null;
  private intentionalClose = false;

  private snapshot: EngineSnapshot | null = null;
  private seq: number = 0;

  // ─── Dan 2026-08-15 — INBOUND STALENESS WATCHDOG (item 6) ────────────────
  //
  // "Games can never just freeze." Every recovery path in this client is
  // driven by `ws.onclose`. That covers a dropped connection, but it is blind
  // to the failure that actually strands players: the socket stays OPEN while
  // the server stops sending. readyState reads 1, status reads 'connected',
  // the UI looks healthy, and nothing ever fires — no close, no error, no
  // reconnect. The table sits dead indefinitely with no way back.
  //
  // The server pings every 25s unconditionally (EngineWebSocketServer
  // HEARTBEAT_INTERVAL_MS), so on a healthy link we hear *something* at least
  // that often. Prolonged silence means the far end is gone no matter what
  // readyState claims. Two tiers:
  //   SOFT — request a RESYNC. Cheap, and recovers the case where frames were
  //          lost but the socket is genuinely still alive.
  //   HARD — force the socket closed, routing into the existing
  //          onclose -> scheduleReconnect backoff ladder. This is the escape
  //          hatch that did not exist before.
  private lastInboundAt = 0;
  /** Heartbeats prove transport liveness, not delivery of a requested snapshot. */
  private pendingSnapshotSince: number | null = null;
  private foregroundProbeTimer: number | null = null;
  private static readonly FOREGROUND_STATE_BUDGET_MS = 5_000;
  /** Wake grace must not forgive resyncs that still have no snapshot reply. */
  private unansweredSnapshotResyncs = 0;
  private watchdogTimer: number | null = null;
  /**
   * 2026-08-22: consecutive watchdog RESYNCs sent with NO inbound frame in
   * between. A half-open socket answers nothing, so unanswered resyncs are
   * the reliable dead-link signal even when tab switching keeps resetting the
   * silence clock (the old hole: multi-tablers who alt-tabbed more than once
   * per 60s could keep a dead socket looking alive forever). Reset on every
   * inbound frame; at 3 unanswered we escalate to the HARD teardown.
   */
  private unansweredResyncs = 0;
  /** 2026-08-22: bounds the CONNECTING state — see openOnce. */
  private handshakeTimer: number | null = null;
  /**
   * 2026-08-22 review: single-flight guard for openOnce. openOnce awaits
   * getToken() BEFORE assigning this.ws, so during that window this.ws is
   * null and a late onclose from a detached socket could schedule a second
   * reconnect — two live sockets, one orphaned OPEN forever (which also
   * defeated the server's last-socket disconnect detection).
   */
  private connectionGeneration = 0;
  private openingGeneration: number | null = null;
  private tokenWait: AbortController | null = null;
  private onVisibility: (() => void) | null = null;
  /** Dan 2026-08-21: browser 'online' hook for instant post-outage reconnect. */
  private onOnline: (() => void) | null = null;
  private onOffline: (() => void) | null = null;
  private onResume: ((event: Event) => void) | null = null;

  /** How often the watchdog samples. */
  private static readonly WATCHDOG_TICK_MS = 5_000;
  /** Silence beyond this requests a RESYNC (server pings every 25s). */
  private static readonly STALE_SOFT_MS = 35_000;
  /** Silence beyond this tears the socket down and reconnects. */
  private static readonly STALE_HARD_MS = 60_000;
  /** Unanswered watchdog RESYNCs before escalating to HARD teardown. */
  private static readonly MAX_UNANSWERED_RESYNCS = 3;
  /** A socket stuck in CONNECTING longer than this is torn down. */
  private static readonly HANDSHAKE_TIMEOUT_MS = 15_000;

  constructor(opts: EngineStateClientOptions) {
    this.opts = {
      onStatus: () => undefined,
      onEvent: () => undefined,
      onUserEvent: () => undefined,
      onError: () => undefined,
      maxRetries: 10,
      initialDelay: 1000,
      maxDelay: 30_000,
      ...opts,
    };
  }

  /** Open the connection. Call once from the owning hook. */
  async connect(): Promise<void> {
    if (reloadingForNewBundle) return;
    // P2-1: guard against concurrent connects (React StrictMode double-invoke,
    // rapid re-mounts / tableId switches). If a socket is already OPEN or
    // CONNECTING, do nothing — otherwise we'd leak a second zombie socket.
    // Mirrors EngineChannelClient.connect().
    if (this.ws !== null && this.ws.readyState <= 1 /* OPEN or CONNECTING */) return;
    this.intentionalClose = false;
    this.retryCount = 0;
    // Dan 2026-08-21 (never-die failsafe): the instant the browser reports
    // the network is back, skip whatever backoff is pending and reconnect NOW.
    if (this.onOnline === null && typeof window !== 'undefined') {
      this.onOnline = () => {
        if (this.intentionalClose) return;
        // Mobile network changes can leave readyState OPEN on a dead link.
        if (this.ws !== null && this.ws.readyState === 1) {
          this.beginForegroundStateProbe();
          return;
        }
        // A CONNECTING socket without its handshake deadline is orphaned.
        // Retire that socket; otherwise let the original deadline expire.
        if (this.ws !== null && this.ws.readyState === 0) {
          // An active bounded handshake owns this attempt. Online, pageshow
          // and visibilitychange can arrive separately for the same wake.
          if (this.handshakeTimer !== null) return;
          try {
            this.ws.close();
          } catch {
            /* ignore */
          }
          this.ws = null;
        }
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.retryCount = 0;
        void this.openOnce();
      };
      window.addEventListener('online', this.onOnline);
    }
    if (this.onOffline === null && typeof window !== 'undefined') {
      this.onOffline = () => {
        if (this.intentionalClose) return;
        this.connectionGeneration++;
        this.tokenWait?.abort();
        this.tokenWait = null;
        this.stopWatchdog();
        this.clearHandshakeTimer();
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.clearInboxFrames();
        const dead = this.ws;
        this.ws = null;
        if (dead instanceof MuxTableSocket) {
          engineSocketMux.closeOfflineTransport();
        } else if (dead) {
          try {
            dead.close(4001, 'browser offline');
          } catch {
            // Already detached; a native close failure cannot retain ownership.
          }
        }
        this.setStatus('reconnecting');
      };
      window.addEventListener('offline', this.onOffline);
    }
    if (this.onResume === null && typeof window !== 'undefined') {
      this.onResume = (event) => {
        if (this.intentionalClose || document.visibilityState !== 'visible') return;
        // online already owns this bounded attempt. A delayed pageshow/visibility
        // event must not replace its CONNECTING facade while SUBSCRIBED is in flight.
        // The existing handshake deadline still tears down a genuinely stalled attempt.
        if (this.ws?.readyState === 0 && this.handshakeTimer !== null) return;
        if (this.status === 'connected') {
          // pageshow can be the only wake event after Home Screen/BFCache
          // restoration. A healthy link keeps its existing bounded resync.
          if (event.type === 'pageshow' || event.type === NATIVE_RESUME_EVENT)
            this.onVisibility?.();
          return;
        }
        // Browser wake does not necessarily produce an online event. Do not
        // leave a foreground table behind a 30-second retry scheduled asleep.
        // Reuse the existing single-flight, authenticated recovery path.
        this.onOnline?.();
      };
      window.addEventListener('pageshow', this.onResume);
      window.addEventListener(NATIVE_RESUME_EVENT, this.onResume);
      document.addEventListener('visibilitychange', this.onResume);
    }
    await this.openOnce();
  }

  /** Close the connection permanently. */
  disconnect(): void {
    this.connectionGeneration++;
    this.intentionalClose = true;
    this.tokenWait?.abort();
    this.tokenWait = null;
    // Review fix 2026-08-25: no queued frame may fire onSnapshot/onEvent
    // against a page that has moved on (the CA-22 class).
    this.resetInbox();
    if (this.onOnline !== null && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      this.onOnline = null;
    }
    if (this.onOffline !== null && typeof window !== 'undefined') {
      window.removeEventListener('offline', this.onOffline);
      this.onOffline = null;
    }
    if (this.onResume !== null && typeof window !== 'undefined') {
      window.removeEventListener('pageshow', this.onResume);
      window.removeEventListener(NATIVE_RESUME_EVENT, this.onResume);
      document.removeEventListener('visibilitychange', this.onResume);
      this.onResume = null;
    }
    // Dan 2026-08-15 (item 6): tear the watchdog down here or its interval and
    // visibilitychange listener outlive the client. In MultiTablePage, where
    // up to four of these exist and tabs open/close freely, that leaks a timer
    // per closed table and keeps firing against a dead socket.
    this.stopWatchdog();
    this.clearHandshakeTimer();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'intentional');
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.setStatus('idle');
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      window.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  /** Current snapshot, or null if no snapshot has arrived yet. */
  getSnapshot(): EngineSnapshot | null {
    return this.snapshot;
  }

  getSeq(): number {
    return this.seq;
  }

  // ─── Internal ─────────────────────────────────────────────────────────────

  private async openOnce(): Promise<void> {
    if (reloadingForNewBundle) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('reconnecting');
      return;
    }
    // Single-flight + live-socket guard (see `openingGeneration`). scheduleReconnect's
    // timer, the online handler and connect() can all race into here.
    const generation = this.connectionGeneration;
    if (this.openingGeneration === generation) return;
    if (this.ws !== null && this.ws.readyState <= 1 /* OPEN or CONNECTING */) return;
    this.openingGeneration = generation;
    try {
      await this.openOnceInner(generation);
    } finally {
      // A disconnected attempt must not release its replacement's guard.
      if (this.openingGeneration === generation) this.openingGeneration = null;
    }
  }

  private async openOnceInner(generation: number): Promise<void> {
    // An attempt made from 'access_refused' (a wake event, never a timer) says
    // nothing until it has an answer: the verdict stands until a socket opens.
    if (!this.tableMissing && this.accessRefusal === null) {
      this.setStatus(this.retryCount === 0 ? 'connecting' : 'reconnecting');
    }
    // 2026-08-22: getToken (supabase.auth.getSession) can REJECT — network
    // error, storage error, auth-js internal throw. This await used to be
    // unguarded, and because scheduleReconnect nulls its timer before calling
    // us, a single rejection ended the reconnect ladder PERMANENTLY with the
    // status stuck at 'connecting' — the single worst frozen-table path in
    // the client. A rejection is now just another retry.
    let token: string | null = null;
    const tokenWait = new AbortController();
    this.tokenWait = tokenWait;
    try {
      token = await tokenForConnection(() => this.opts.getToken(), tokenWait.signal);
    } catch {
      if (!this.intentionalClose && generation === this.connectionGeneration) {
        this.scheduleReconnect();
      }
      return;
    } finally {
      if (this.tokenWait === tokenWait) this.tokenWait = null;
    }
    // P2-1: disconnect() may have fired while getToken() was in flight
    // (tableId switch / unmount / StrictMode double-invoke). If so, abort before
    // creating the socket — opening one now would spawn a zombie WS the owning
    // hook's cleanup can never reach (clientRef already points at a new client),
    // leaking a server table-slot and flip-flopping cross-table snapshots.
    if (reloadingForNewBundle || this.intentionalClose || generation !== this.connectionGeneration)
      return;
    if (!token) {
      // No token available. Retry on backoff — the auth layer may be warming up.
      this.scheduleReconnect();
      return;
    }

    // LIGHTNING PHASE 8: a Lightning room says which device this is (?p=).
    const wsUrl = withLightningDevice(
      engineSocketUrl(this.opts.baseUrl, '/ws/table/' + this.opts.tableId),
      this.opts.tableId
    );
    // Subprotocol carries auth. Two entries: the literal "bearer", then the JWT.
    //
    // Roadmap batch 6 (2026-08-21), DEFAULT ON since 2026-08-24: all tables
    // share ONE physical socket to /ws/multi via a WebSocket-shaped facade
    // (see EngineSocketMux; kill switch localStorage ca_ws_mux='0').
    // Everything below — seq/RESYNC, watchdog, reconnect backoff — runs
    // unchanged on top of it.
    let ws: WebSocket;
    if (isMuxEnabled()) {
      ws = engineSocketMux.acquire(
        this.opts.baseUrl,
        this.opts.tableId,
        token
      ) as unknown as WebSocket;
    } else {
      try {
        ws = new WebSocket(wsUrl, ['bearer', token]);
      } catch {
        this.scheduleReconnect();
        return;
      }
    }
    this.ws = ws;

    // 2026-08-22: bound the CONNECTING state. A socket that never completes
    // the handshake (captive portal, TCP blackhole, mid-transition mobile
    // network) fires NEITHER onopen NOR onclose — no timer was pending, the
    // online-event guard refused to help, and the table wedged at
    // 'connecting' forever. If we are not OPEN within the timeout, tear the
    // attempt down and route into the normal backoff ladder.
    this.clearHandshakeTimer();
    this.handshakeTimer = window.setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws) return;
      if (ws.readyState === 0 /* CONNECTING */) {
        beacon('handshake_timeout');
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        this.ws = null;
        if (!this.intentionalClose) this.scheduleReconnect();
      }
    }, EngineStateClient.HANDSHAKE_TIMEOUT_MS);

    ws.onopen = () => {
      // Stale-socket guard: a superseded socket's late events must not touch
      // the live connection's state.
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      this.tableMissing = false;
      this.everOpened = true;
      this.accessRefusal = null;
      // 2026-09-04: read BEFORE resetInbox(), which zeroes `seq`. Read after
      // it, the `seq > 0` test below was always false and the RESYNC on
      // reconnect had been dead code since 2026-08-25 - harmless only
      // because the hub sends a SNAPSHOT on subscribe, and a hub that ever
      // stopped would have frozen every reconnected table silently.
      const hadState = this.seq > 0;
      // Review fix 2026-08-25: a fresh connection starts with an empty
      // inbound queue and a fresh event-seq epoch — the dead socket's
      // frames must not precede (or dedupe against) this connection's.
      this.resetInbox();
      this.retryCount = 0;
      this.handshakeFailures = 0;
      this.unansweredResyncs = 0;
      this.setStatus('connected');
      // Dan 2026-08-15 (item 6): arm the staleness watchdog for this socket.
      this.startWatchdog();
      // Server sends SNAPSHOT on subscribe — no explicit RESYNC needed on
      // first connect. On reconnect after a gap, we explicitly request one.
      if (hadState) {
        // A reconnect is an event-continuity boundary even when the first full
        // snapshot makes state look seamless. Tell the presentation layer
        // BEFORE that snapshot arrives so it can recover a HAND_STARTED that
        // happened while this socket was away without animating first-load
        // hydration.
        this.reportEventGap('reconnect');
        try {
          ws.send(JSON.stringify({ type: 'RESYNC' }));
        } catch {
          /* will be covered by next onclose → reconnect */
        }
      }
    };

    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      // Dan 2026-08-15 (item 6): stamp BEFORE parsing, and for every frame
      // including PING. Any byte from the server proves the link is alive;
      // gating this on a successful parse would let a malformed frame look
      // like silence and trip the watchdog on a healthy connection.
      this.lastInboundAt = Date.now();
      this.unansweredResyncs = 0;
      let msg: ServerMessage | null = null;
      try {
        msg = JSON.parse(e.data) as ServerMessage;
      } catch {
        return;
      }
      if (!msg || typeof (msg as { type?: string }).type !== 'string') return;
      this.handleMessage(msg);
    };

    ws.onclose = (e) => {
      // Stale-socket guard: only the CURRENT socket's close drives recovery.
      // Without this, a superseded socket's late close could schedule a
      // second reconnect against a live connection.
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      this.clearForegroundStateProbe();
      // Clean intentional close
      if (this.intentionalClose) return;

      // Auth failure — bubble up to the host; do not retry with the same token
      if (e.code === CLOSE_AUTH_FAILED || closeMeansAuth(e.code, e.reason)) {
        this.setStatus('auth_failed');
        // Phase 2 (2026-09-05): the server counts what the browser saw.
        // Throttled and fire-and-forget - it cannot delay the reconnect.
        beacon('auth_failed');
        this.opts.onError({ code: e.code, reason: e.reason });
        // 2026-09-04: ask GoTrue whether the session is alive. 'revoked'
        // ends in a redirect to sign in (the page is leaving); anything else
        // keeps the ladder running - getToken may return a refreshed token.
        this.checkSessionThenReconnect('table:4401');
        return;
      }

      /* 2026-09-20: THE ENGINE RULED ON ACCESS. People allowed to CREATE a
         table (union owners and admins) are not always allowed to WATCH it
         (server TableViewerAccess admits a seated player or an active member
         of a club in scope). The mux delivers that verdict as 4400 with the
         engine's code in the reason, and until today it fell through to the
         generic ladder: "Reconnecting To The Table", then "Connection Lost",
         for a refusal that no number of retries can change.

         Terminal for the LADDER: no timer is armed. The wake listeners stay
         attached, so coming back to the tab or regaining the network asks once
         more - a membership granted in another tab is honoured without a
         reload, and one question per foreground is not a storm. */
      const accessRefusal = accessRefusalFromClose(e.code, e.reason);
      if (accessRefusal) {
        this.accessRefusal = accessRefusal;
        this.tableMissing = false;
        this.stopWatchdog();
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.setStatus('access_refused');
        this.opts.onError({ code: e.code, reason: e.reason });
        return;
      }

      // 2026-08-22: 4404 used to be TERMINAL — but the engine returns it for
      // ~2 minutes after every restart while tables rehydrate, and for a
      // first player at an empty table. Giving up permanently turned every
      // engine deploy into a page of dead tables. Dan previously added a slow
      // retry ladder here, but announcing 'failed' triggered TablePage's
      // auto-reload, turning a missing table into a 5-second reload loop.
      // Announce 'idle' instead so the UI stays usable (e.g. for empty tables
      // or during engine restarts) while we keep retrying on the slow ladder.
      if (e.code === CLOSE_TABLE_NOT_FOUND) {
        /* 2026-09-04: the 'idle' below was stomped one line later - every
           scheduleReconnect() sets 'reconnecting', so a table the engine had
           closed sat under "Reconnecting To The Table" for as long as the tab
           was open (measured on production: a closed NLH Straddle table, the
           banner for the whole 40s it was watched, SUBSCRIBE answered
           TABLE_NOT_FOUND every time). The flag keeps the ladder honest:
           it is polling for a table that may come back, and says nothing. */
        this.tableMissing = true;
        this.setStatus('idle');
        this.opts.onError({ code: e.code, reason: e.reason });
        if (!this.everOpened && this.fastNotFoundRetries < NEVER_CONNECTED_FAST_NOT_FOUND_RETRIES) {
          // Never connected: this may be a brand-new table the engine is still
          // building. Stay on the fast end (1s, then 2s) for a few attempts -
          // see NEVER_CONNECTED_FAST_NOT_FOUND_RETRIES.
          this.fastNotFoundRetries++;
          this.retryCount = Math.min(this.retryCount, 1);
        } else {
          this.retryCount = Math.max(this.retryCount, 5); // start at ~16s+ delays
        }
        this.scheduleReconnect();
        return;
      }

      // 2026-08-22 (mux): a newer client instance claimed this table's
      // facade. Reconnecting would evict IT and ping-pong forever — the old
      // owner stands down for good. The newer instance carries the game.
      if (e.code === CLOSE_MUX_SUPERSEDED) {
        // Retire the entire lifecycle, including wake listeners and queued
        // events. An idle status alone lets online/pageshow reclaim the mux
        // and evict the newer owner. Facade release is identity-guarded.
        this.disconnect();
        return;
      }

      /* 2026-09-05 (Phase 4): this bundle is older than the engine will
         serve. The ONE close code where reloading is the right answer and
         not the lazy one - the fix is genuinely new bytes, and no amount of
         reconnecting will produce them. Stop the ladder and hand it to the
         host, which knows how to fetch a fresh bundle rather than a fresh
         copy of the same one. */
      if (e.code === CLOSE_UPGRADE_REQUIRED) {
        this.disconnect();
        void reloadForNewBundle();
        this.opts.onError({ code: e.code, reason: e.reason || 'upgrade_required' });
        return;
      }

      // 2026-08-22: the server told us to slow down — honour it instead of
      // rejoining the thundering herd at the fast end of the ladder.
      if (e.code === CLOSE_RATE_LIMITED) {
        this.retryCount = Math.max(this.retryCount, 4);
        // Capacity has an explicit verdict. It is not a failed auth handshake.
        this.scheduleReconnect();
        return;
      }

      // 2026-09-04: an engine that still writes a bare 401 before the
      // handshake shows up here as 1006, over and over, never opening.
      // After HANDSHAKE_FAILURES_BEFORE_SESSION_CHECK of those, stop
      // assuming the network and ask GoTrue. Sits below the coded branches
      // on purpose: 4404 / 4901 / 4429 each mean something specific and
      // keep their own handling.
      //
      // 2026-09-05 (Phase 4): NOT during an announced restart. Three failed
      // handshakes in a row is the shape of the 2026-09-03 outage, which is
      // why it asks GoTrue - but when the engine has told us it is restarting
      // we already know why the socket will not open, and asking anyway sends
      // every connected browser at auth in the same few seconds to be told
      // something we were told first.
      this.handshakeFailures++;
      if (
        this.handshakeFailures >= HANDSHAKE_FAILURES_BEFORE_SESSION_CHECK &&
        !this.inAnnouncedRestart()
      ) {
        this.checkSessionThenReconnect(`table:${e.code}x${this.handshakeFailures}`);
        return;
      }

      // Anything else (transient server/network issue) → reconnect
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // Errors are always followed by onclose; handle there.
    };
  }

  /**
   * ═══ THE UNIFIED INBOUND QUEUE (review fix 2026-08-25) ═══
   *
   * History, because three constraints meet here:
   *
   *  - Task 56 (2026-04-17): two EVENTs in one tick collapsed into one React
   *    render and pot_win vanished. Cure: each EVENT gets its own macrotask.
   *  - Showdown reveal (2026-08-25): the engine emits the showdown EVENT
   *    before the revealing snapshot, but state frames applied synchronously
   *    while events were deferred — the snapshot overtook the event and the
   *    reveal stagger died. First cure (requeue the state frame behind
   *    pending events) was reviewed and found wanting: no staleness guard, a
   *    starvation window, and it still inverted an EVENT emitted after a
   *    state frame.
   *  - This queue is the cure for all three at once. Every non-PING frame
   *    enters ONE FIFO in arrival order. The drain applies contiguous state
   *    frames synchronously, dispatches exactly ONE event per macrotask,
   *    then yields. Guarantees: server emit order IS client observation
   *    order in both directions; every event still gets its own render; a
   *    state frame is never observed before an event the server emitted
   *    first; drain always advances (no starvation); and connect/disconnect
   *    clear the queue, so a dead socket's frames can never reach a live
   *    page (the CA-22 class). A lone state frame with an empty queue keeps
   *    the old zero-latency fast path.
   */
  private inbox: ServerMessage[] = [];
  /** Arrival time (epoch ms) of each queued frame, index for index with `inbox`. */
  private inboxArrivedAt: number[] = [];
  private drainScheduled = false;
  /**
   * ═══ THE QUEUE NEVER SHOWS THE PAST (2026-11-14) ═══
   *
   * The FIFO above had an order and no clock. One EVENT per macrotask, each a
   * full synchronous render, is free on a fast device. On a device that
   * renders an event slower than the engine emits them the queue only grows,
   * and everything behind it, the state frames and the player's own
   * `turn_change` included, is shown later and later.
   *
   * Whytegold502, Android tablet, 2026-11-14: his answers took 4 seconds at
   * the start of a session, 26 seconds ten minutes in, and then his taps
   * reached the engine 5 to 22 seconds after his clock had already expired.
   * Twenty-four of his next 25 turns were folded or checked for him at 17 seconds
   * and he was sat out again and again, while he sat there pressing Fold on
   * a table that was showing him the past. A reload emptied the queue and it
   * began to fill again.
   *
   * Two bounds, both measured from when a frame ARRIVED:
   *
   *  - Past INBOX_CATCH_UP_MS the drain stops yielding between events. Each
   *    event still reaches its listener on its own, in order, so nothing is
   *    lost; what is saved is a paint and a timer wait per event.
   *  - Past INBOX_STALE_MS, on a visible page, the moments in the queue are
   *    history. `skipToPresent` applies every queued STATE frame, delivers
   *    what is still owed, and reports the hole once as `engine_event_gap`,
   *    the notice a reconnect raises and the table already recovers from.
   *
   * A device that keeps up never reaches either bound.
   */
  static readonly INBOX_CATCH_UP_MS = 400;
  static readonly INBOX_STALE_MS = 3_000;
  /**
   * THE PLAYER'S OWN TURN DOES NOT WAIT BEHIND THE PAST (2026-12-06).
   *
   * Coachtim68, older Android phone, 2026-12-06: fifteen times in one
   * satellite his table "fell behind the engine" by 3 to 7 seconds, and each
   * time his own turn sat in this queue behind chip slides and other seats'
   * actions while the engine's clock on that turn was already running. His
   * kings were checked twice and folded; one tap reached the engine 7.5
   * seconds after his clock had expired. INBOX_STALE_MS bounds the backlog
   * for the TABLE; a backlog that is holding back a decision the viewer owns
   * is spending the viewer's own clock, so it is cut at a third of that.
   * Everything the bound normally guarantees still holds: state frames are
   * applied, owed events are delivered, and only moments that have passed
   * are dropped (and reported as the gap a reconnect raises).
   */
  static readonly INBOX_OWN_TURN_STALE_MS = 1_000;
  /** The signed-in viewer, so the drain can recognise a turn that is theirs. */
  private ownUserId: string | null = null;

  setOwnUserId(userId: string | null | undefined): void {
    this.ownUserId = typeof userId === 'string' && userId.length > 0 ? userId : null;
  }

  /** True when a turn_change for the viewer's own seat is waiting in the queue. */
  private ownTurnQueued(): boolean {
    const own = this.ownUserId;
    if (!own) return false;
    for (const msg of this.inbox) {
      if (
        msg.type === 'EVENT' &&
        msg.payload?.type === 'turn_change' &&
        msg.payload?.user_id === own
      )
        return true;
    }
    return false;
  }
  /** Events one drain may dispatch back to back before it lets input in. */
  static readonly INBOX_CATCH_UP_BURST = 8;

  private headWaitMs(): number {
    const arrivedAt = this.inboxArrivedAt[0];
    return typeof arrivedAt === 'number' ? Date.now() - arrivedAt : 0;
  }

  private takeHead(): ServerMessage {
    this.inboxArrivedAt.shift();
    return this.inbox.shift()!;
  }

  /** Counts every emptying of the queue, so a walk over old frames can tell. */
  private inboxEpoch = 0;

  private clearInboxFrames(): void {
    this.inbox = [];
    this.inboxArrivedAt = [];
    this.inboxEpoch++;
  }

  /**
   * The head of the queue arrived more than INBOX_STALE_MS ago. Bring the
   * table to the present. Frames are walked in arrival order:
   *
   *  - every STATE frame is applied, so the table ends exactly current;
   *  - an event the ENGINE says is still owed is delivered. The hub's own
   *    rule decides that, not a list kept here: an event carrying a numeric
   *    `replay_until` is one the hub would hand again to a client that missed
   *    it, and it arrives tagged `replayed: true` as a hub replay does;
   *  - the newest `turn_change` is delivered, under the same rule as the live
   *    path (released only against the state it belongs to);
   *  - every other event is a moment that has passed. It is what a client
   *    that reconnected a second ago would never have been sent.
   */
  private skipToPresent(): void {
    const frames = this.inbox;
    const waitedMs = this.headWaitMs();
    this.clearInboxFrames();
    let newestTurnChange = -1;
    for (let i = 0; i < frames.length; i++) {
      const msg = frames[i];
      if (msg.type === 'EVENT' && msg.payload?.type === 'turn_change') newestTurnChange = i;
    }
    const expectedEventSeq = this.lastEventSeq + 1;
    let gapReported = false;
    let skipped = 0;
    this.eventGapReportedForSeq = 0;
    this.pendingTurnChange = null;
    const epoch = this.inboxEpoch;
    for (let i = 0; i < frames.length; i++) {
      // A listener closed or replaced the socket: these frames are a dead
      // connection's now, and must not reach the next one.
      if (this.inboxEpoch !== epoch) return;
      const msg = frames[i];
      if (msg.type === 'SNAPSHOT' || msg.type === 'DELTA') {
        this.applyStateFrame(msg);
        continue;
      }
      if (msg.type !== 'EVENT') continue;
      noteServerTime((msg as { ts?: number }).ts);
      const seq = (msg as { seq?: number }).seq;
      if (typeof seq === 'number' && seq > 0) {
        if (seq <= this.lastEventSeq) continue;
        this.lastEventSeq = seq;
      }
      const payload = msg.payload;
      const stillOwed = Number.isFinite(Number(payload?.replay_until ?? NaN));
      if (i !== newestTurnChange && !stillOwed) {
        skipped++;
        if (!gapReported) {
          gapReported = true;
          // Once, and before anything later: the table arms its recovery here.
          this.reportEventGap('event_sequence_gap', expectedEventSeq, this.lastEventSeq);
        }
        continue;
      }
      if (i === newestTurnChange) {
        const decision = payload?.action_context;
        if (
          typeof decision === 'string' &&
          decision.length > 0 &&
          decision !== this.snapshot?.action_context
        ) {
          this.pendingTurnChange = payload;
          this.requestResync();
          continue;
        }
      }
      try {
        this.opts.onEvent(i === newestTurnChange ? payload : { ...payload, replayed: true });
      } catch (err) {
        console.error('[EngineStateClient] onEvent listener threw', err);
      }
    }
    if (skipped > 0) this.noteSkippedToPresent(skipped, waitedMs);
  }

  private lastSkipReportedAt = 0;

  /** Somebody has to be told (CLAUDE.md 10.83). One report a minute, never awaited. */
  private noteSkippedToPresent(skippedEvents: number, waitedMs: number): void {
    const now = Date.now();
    if (now - this.lastSkipReportedAt < 60_000) return;
    this.lastSkipReportedAt = now;
    void import('../utils/errorReporter')
      .then((m) =>
        m.reportError(
          new Error('Table Display Fell Behind The Engine And Was Brought To The Present'),
          'EngineStateClient.inbox_skipped_to_present',
          { skippedEvents, waitedMs: Math.round(waitedMs) }
        )
      )
      .catch(() => {
        /* telemetry never disturbs the table */
      });
  }

  /**
   * SHOWDOWN POLISH review fix: consume the hub's per-table EVENT seq —
   * duplicates and out-of-order replays on the SAME connection are dropped.
   * Reset on every (re)connect: the hub's counter restarts with the engine,
   * and a fresh socket legitimately re-receives retained reveal events.
   */
  private lastEventSeq = 0;
  /**
   * The gapped EVENT is requeued for the next macrotask after the synthetic
   * continuity notice. Remember its sequence so that second pass dispatches
   * the real event instead of reporting the same gap forever.
   */
  private eventGapReportedForSeq = 0;
  /** A decision event cannot authorize controls using another street's wagers. */
  private pendingTurnChange: Record<string, unknown> | null = null;

  private releaseRecoveredTurn(): void {
    const pending = this.pendingTurnChange;
    if (!pending || pending.action_context !== this.snapshot?.action_context) return;
    this.pendingTurnChange = null;
    try {
      this.opts.onEvent(pending);
    } catch (err) {
      console.error('[EngineStateClient] onEvent listener threw', err);
    }
  }

  private reportEventGap(
    reason: 'reconnect' | 'event_sequence_gap',
    expectedEventSeq?: number,
    receivedEventSeq?: number
  ): void {
    try {
      this.opts.onEvent({
        type: 'engine_event_gap',
        reason,
        expected_event_seq: expectedEventSeq,
        received_event_seq: receivedEventSeq,
        timestamp: Date.now(),
      });
    } catch (err) {
      console.error('[EngineStateClient] onEvent listener threw', err);
    }
  }

  private handleMessage(msg: ServerMessage): void {
    /**
     * ENGINE RESTART EPOCH RESET — WIRED 2026-08-28.
     *
     * `resetInbox()` below carries the cure for the permanent freeze after an
     * engine rebuild, and its docblock claims "This fires on every dropTable
     * path". It did not. `resetInbox` is reachable only from `disconnect()`
     * and `ws.onopen`, and `TableStateHub.dropTable()` deliberately KEEPS the
     * socket open (it resets `room.lastSeq = 0` and broadcasts this notice
     * instead of dropping subscribers) — so no socket boundary occurred and
     * the epoch was never reset. The rebuilt engine's `SNAPSHOT seq:1` was
     * then discarded by the monotonicity belt, every following DELTA tripped
     * `msg.prev !== this.seq` into a resync whose reply was dropped the same
     * way, and because frames kept arriving the staleness watchdog and the
     * reconnect ladder both stayed asleep. The felt sat dead — no cards, no
     * clock, no chips — until the player reloaded the page.
     *
     * The hub sends the notice for exactly this purpose ("tell the clients
     * why they are about to see a sequence reset"), and nothing consumed it.
     * Consume it here, BEFORE the queue: the reset must land ahead of the
     * fresh snapshot that follows it, and the hub always re-sends a full
     * snapshot after a drop, so forgetting the old sequence loses nothing.
     *
     * This matters more from 2026-08-28 on, not less: the deploy pipeline's
     * drain-gate deadlock was fixed the same day, so the engine now actually
     * restarts on deploy instead of running hours-stale code — which means
     * this path runs often rather than rarely.
     */
    if (
      msg.type === 'EVENT' &&
      (msg.payload as { type?: string } | undefined)?.type === 'engine_restarting'
    ) {
      this.clearInboxFrames();
      this.lastEventSeq = 0;
      this.eventGapReportedForSeq = 0;
      this.pendingTurnChange = null;
      this.seq = 0;
      this.snapshot = null;
      this.pendingSnapshotSince ??= Date.now();
      // Still surface it: TablePage can show its reconnect chrome rather than
      // a silently frozen table while the rebuilt engine publishes.
      try {
        this.opts.onEvent(msg.payload);
      } catch (err) {
        console.error('[EngineStateClient] onEvent listener threw', err);
      }
      return;
    }
    /* ═══ THE RESTART HANDOFF (Realtime Phase 4, 2026-09-05) ════════════════
       The engine announces its scheduled break on this same event, and until
       today nothing on the TRANSPORT read it - the frame went straight past
       to TablePage, which drew a countdown while the ladder underneath
       treated the coming three-minute silence as a box that had died.

       What that cost, every hour: the ladder doubles 1s, 2s, 4s ... 30s,
       reaches maxRetries at about three minutes, announces 'failed', and
       TablePage's twenty-second failsafe reloads the page - under a player
       who had just been promised their seat would survive. On the way it
       asks GoTrue whether the session is still alive, because three failed
       handshakes in a row is the shape of the 2026-09-03 outage. Here it is
       not, and the server has already said so.

       Read it here, then fall through: TablePage still gets the frame. */
    if (
      msg.type === 'EVENT' &&
      (msg.payload as { type?: string } | undefined)?.type === 'maintenance_break'
    ) {
      const p = msg.payload as { resume_expected_at?: number | null };
      // An engine that has not learned to send it changes nothing - the frame
      // is additive, and noteScheduledRestart ignores a missing number.
      // Through the same door as the database reading, so the two cannot
      // disagree about which of them wins (it is the later one).
      this.noteScheduledRestart(p.resume_expected_at);
    }
    if (msg.type === 'USER_EVENT') {
      // LIGHTNING PHASE 8: a decision-queue frame feeds the shared queue and
      // stops here; it is not this table's private state.
      if (noteLightningUserEvent(msg.payload)) return;
      /* The engine's own measurement of this player's link (2026-12-06):
         the one-way delay it took from its PING round trips. It feeds the
         same clock correction the heartbeat does; serverNow() takes the
         larger. Private to this player, never a game event. */
      if (msg.payload?.type === 'seat_lag') {
        noteEngineMeasuredOneWayLag(Number(msg.payload.one_way_lag_ms));
        return;
      }
      // Private, unsequenced, idempotent: straight through, never queued.
      try {
        this.opts.onUserEvent(msg.payload);
      } catch (err) {
        console.error('[EngineStateClient] onUserEvent listener threw', err);
      }
      return;
    }
    if (msg.type === 'PING') {
      // The engine's clock rides the keepalive; see utils/serverClock.
      noteServerTime(msg.ts);
      // Keepalive never queues — answering late defeats its purpose.
      try {
        this.ws?.send(JSON.stringify({ type: 'PONG', ts: msg.ts }));
      } catch {
        /* onclose will reconnect */
      }
      return;
    }
    // Fast path: a state frame with nothing queued applies immediately,
    // exactly as it always has.
    if (this.inbox.length === 0 && (msg.type === 'SNAPSHOT' || msg.type === 'DELTA')) {
      this.applyStateFrame(msg);
      return;
    }
    this.inbox.push(msg);
    this.inboxArrivedAt.push(Date.now());
    this.scheduleDrain();
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    setTimeout(() => {
      this.drainScheduled = false;
      this.drainInbox();
    }, 0);
  }

  private drainInbox(): void {
    let dispatched = 0;
    while (this.inbox.length > 0) {
      // Only in front of somebody. A hidden tab's timers are throttled by the
      // browser, so its queue is late by design; it is brought to the present
      // on the first drain after it is shown again.
      const headWait = this.headWaitMs();
      if (
        (headWait >= EngineStateClient.INBOX_STALE_MS ||
          (headWait >= EngineStateClient.INBOX_OWN_TURN_STALE_MS && this.ownTurnQueued())) &&
        !(typeof document !== 'undefined' && document.visibilityState === 'hidden')
      ) {
        this.skipToPresent();
        return;
      }
      const arrivedAt = this.inboxArrivedAt[0];
      const msg = this.takeHead();
      if (msg.type === 'EVENT') {
        // BBJ build plan phase 1: every EVENT envelope carries the engine's
        // clock at send time. Noted BEFORE dispatch so a listener that
        // judges freshness (the jackpot gate) compares engine to engine.
        noteServerTime((msg as { ts?: number }).ts);
        // Seq-based de-duplication (0/absent = legacy frame, always passes).
        const seq = (msg as { seq?: number }).seq;
        if (typeof seq === 'number' && seq > 0) {
          if (seq <= this.lastEventSeq) continue;
          if (
            this.lastEventSeq > 0 &&
            seq > this.lastEventSeq + 1 &&
            this.eventGapReportedForSeq !== seq
          ) {
            // EVENTs are transient and are not restored by a state snapshot.
            // Surface the hole as its own render, request authoritative state,
            // then deliver the real event on the following macrotask. This
            // preserves the one-event-per-render contract above.
            this.eventGapReportedForSeq = seq;
            this.requestResync();
            this.inbox.unshift(msg);
            this.inboxArrivedAt.unshift(arrivedAt);
            this.reportEventGap('event_sequence_gap', this.lastEventSeq + 1, seq);
            this.scheduleDrain();
            return;
          }
          this.eventGapReportedForSeq = 0;
          this.lastEventSeq = seq;
        }
        const decision = msg.payload?.action_context;
        if (
          msg.payload?.type === 'turn_change' &&
          typeof decision === 'string' &&
          decision.length > 0 &&
          decision !== this.snapshot?.action_context
        ) {
          // A state frame can be soft-dropped independently of EVENT frames.
          // Never combine this new token with cached bets/action labels from
          // the previous street. The existing bounded RESYNC recovers the
          // whole decision; keep only its latest notification, never an input.
          this.pendingTurnChange = msg.payload;
          this.requestResync();
          if (this.inbox.length > 0) this.scheduleDrain();
          return;
        }
        if (msg.payload?.type === 'turn_change') this.pendingTurnChange = null;
        try {
          this.opts.onEvent(msg.payload);
        } catch (err) {
          // Never let a listener throw propagate back into the WS
          // message pump — it would kill the connection.
          console.error('[EngineStateClient] onEvent listener threw', err);
        }
        // One render per event: yield before anything else is observed,
        // unless the queue has fallen behind. Then the next event follows at
        // once, still on its own dispatch, for a bounded burst.
        dispatched++;
        if (
          dispatched < EngineStateClient.INBOX_CATCH_UP_BURST &&
          this.headWaitMs() >= EngineStateClient.INBOX_CATCH_UP_MS
        )
          continue;
        if (this.inbox.length > 0) this.scheduleDrain();
        return;
      }
      // SNAPSHOT / DELTA: apply in queue position, keep draining — state
      // may share a render with a LATER event (server order preserved),
      // never with an earlier one.
      this.applyStateFrame(msg);
    }
  }

  private applyStateFrame(msg: ServerMessage): void {
    if (msg.type === 'SNAPSHOT') {
      // Monotonicity belt: never roll state backwards. The hub's seq is
      // monotonic per table and an engine restart forces a reconnect (which
      // clears local seq via the fresh subscribe), so an older seq here can
      // only be a stale frame.
      if (this.snapshot && typeof msg.seq === 'number' && msg.seq < this.seq) return;
      this.snapshot = msg.state;
      this.seq = msg.seq;
      this.pendingSnapshotSince = null;
      this.clearForegroundStateProbe();
      this.unansweredSnapshotResyncs = 0;
      this.opts.onSnapshot(this.snapshot, this.seq);
      this.releaseRecoveredTurn();
      return;
    }
    if (msg.type !== 'DELTA') return;
    // If we don't have a snapshot yet, we can't apply a patch — request one.
    if (!this.snapshot) {
      this.requestResync();
      return;
    }
    // Gap detection: if msg.prev !== local seq, we're missing something.
    if (msg.prev !== this.seq) {
      this.requestResync();
      return;
    }
    try {
      // applyPatch mutates in place by default; pass a cloned target
      // for stable snapshot semantics downstream.
      const next = structuredClone(this.snapshot) as EngineSnapshot;
      applyPatch(next, msg.patch, /* validate */ false);
      this.snapshot = next;
      this.seq = msg.seq;
      this.opts.onSnapshot(this.snapshot, this.seq);
      this.releaseRecoveredTurn();
    } catch {
      // Patch failed — force a resync
      this.requestResync();
    }
  }

  /**
   * Review fix 2026-08-25: a socket boundary empties the queue. Frames from
   * a dead connection must never apply after reconnect, and a reconnect's
   * first snapshot must not sit behind a dead socket's events.
   */
  private resetInbox(): void {
    this.clearForegroundStateProbe();
    this.clearInboxFrames();
    this.lastEventSeq = 0;
    this.eventGapReportedForSeq = 0;
    this.pendingTurnChange = null;
    /**
     * EPOCH RESET 2026-08-27 (security/realtime audit): the table froze
     * permanently after ANY engine restart.
     *
     * TableStateHub.dropTable() deliberately keeps the room's subscribers and
     * their open sockets, and resets the room's sequence (`room.lastSeq = 0`).
     * The client never reset its counterpart, so with `this.seq` still at, say,
     * 4213 from before the restart, the monotonicity belt
     *     if (msg.seq < this.seq) return;
     * discarded the rebuilt engine's `SNAPSHOT seq:1`, and every following
     * DELTA tripped `msg.prev !== this.seq` -> requestResync(), whose reply is
     * another small-seq SNAPSHOT that was dropped again. An endless loop — and
     * because frames kept arriving, `lastInboundAt` and `unansweredResyncs`
     * were refreshed every time, so neither the staleness watchdog nor the
     * reconnect ladder ever escalated. The table sat frozen until the player
     * reloaded the page.
     *
     * The dropTable paths (zombie reaper, watchdog kill, tournament table
     * breaks) do NOT pass through here — dropTable keeps the socket open, so
     * no socket boundary occurs. They are handled by the `engine_restarting`
     * branch in handleMessage(), which performs the same reset for the same
     * reason. (Corrected 2026-08-28: this docblock previously claimed those
     * paths reached this function, and that claim was why the freeze survived
     * the fix meant to cure it.)
     *
     * Resetting the epoch here is safe: the hub always sends a FULL snapshot
     * on subscribe and on resync, so nothing is lost by forgetting the old
     * sequence.
     */
    this.seq = 0;
    this.snapshot = null;
    this.pendingSnapshotSince = null;
    this.unansweredSnapshotResyncs = 0;
  }

  private clearForegroundStateProbe(): void {
    if (this.foregroundProbeTimer !== null) {
      window.clearTimeout(this.foregroundProbeTimer);
      this.foregroundProbeTimer = null;
    }
  }

  /** Wake recovery must fit inside the player's existing reconnect allowance. */
  private beginForegroundStateProbe(): void {
    if (
      this.intentionalClose ||
      this.status !== 'connected' ||
      document.visibilityState !== 'visible' ||
      this.inAnnouncedRestart() ||
      this.foregroundProbeTimer !== null
    )
      return;
    const socket = this.ws;
    if (!socket || socket.readyState !== 1) return;
    const startedAt = Date.now();
    // Arm before sending: even a synchronous test/adapter response may cancel
    // it. Repeated wake events never move the first request's deadline.
    this.foregroundProbeTimer = window.setTimeout(() => {
      this.foregroundProbeTimer = null;
      if (
        this.ws !== socket ||
        this.intentionalClose ||
        this.status !== 'connected' ||
        document.visibilityState !== 'visible' ||
        this.inAnnouncedRestart()
      )
        return;
      this.opts.onError({ reason: 'table state did not answer the foreground recovery probe' });
      beacon('stale');
      this.setStatus('reconnecting');
      this.ws = null;
      try {
        if (socket instanceof MuxTableSocket) socket.recoverAfterUnansweredProbe(startedAt);
        else socket.close(4001, 'no table state after foreground probe');
      } catch {
        // The old generation is already detached; its close cannot own recovery.
      }
      this.retryCount = 0;
      this.scheduleReconnect();
    }, EngineStateClient.FOREGROUND_STATE_BUDGET_MS);
    this.requestResync();
  }

  /**
   * Ask a socket that reads OPEN to prove it (2026-10-04).
   *
   * For a caller holding evidence the transport cannot see: TablePage's
   * heartbeat is a second, independent path to the same engine, and when two
   * beats in a row get no answer the link is very likely gone even though
   * this socket has not closed. Left to itself the watchdog needs 35 seconds
   * of silence before its first question and about 50 before it gives up,
   * and for all of that the felt looks live and is not.
   *
   * This is the wake probe, unchanged: one RESYNC, five seconds to answer,
   * then the ordinary reconnect ladder. It is single-flight and does nothing
   * unless the socket is open, the page is visible and no announced restart
   * explains the silence - so a wrong guess costs one snapshot.
   */
  probeLink(): void {
    this.beginForegroundStateProbe();
  }

  /** Refresh authoritative state after a confirmed server purchase. */
  requestSnapshot(): void {
    this.requestResync();
  }

  /**
   * LIGHTNING PHASE 12: this room's hand reached the screen (RENDER_ACK). A
   * hand id and a bounded client delta only - never a card; the engine times
   * the leg on its own clock and ignores the delta. Sent only on an open
   * socket; a failure is silent (telemetry).
   */
  sendRenderAck(handId: string, deltaMs: number, resumed = false): void {
    if (!handId || this.ws?.readyState !== 1) return;
    const d = Number.isFinite(deltaMs) ? Math.max(0, Math.min(60_000, Math.round(deltaMs))) : 0;
    try {
      // `r: 1` (a hand painted only after a hidden tab came back) is a resume.
      // Built inline: lightningRenderAck stays out of the entry chunk.
      this.ws.send(
        JSON.stringify(
          resumed
            ? { type: 'RENDER_ACK', tableId: this.opts.tableId, hand_id: handId, d, r: 1 }
            : { type: 'RENDER_ACK', tableId: this.opts.tableId, hand_id: handId, d }
        )
      );
    } catch {
      /* onclose will reconnect; a lost ack is no sample */
    }
  }

  /**
   * Skip the backoff wait that is pending and make one attempt now
   * (2026-09-20).
   *
   * For a caller that knows something the ladder cannot: TablePage re-reads
   * the `tables` row after three 4404s, and when the engine's own wake rule
   * says the table comes up on first demand, it asks for the attempt now
   * rather than ~30s from now. Its own verb, not a mode of requestSnapshot():
   * that one asks a LIVE socket for a RESYNC after a purchase and never opens
   * anything, and a buy-in confirmation must not start reconnecting.
   *
   * Deliberately narrow:
   *   - it only ever SHORTENS a wait that is already pending. No timer, no
   *     effect: a live or opening socket, an access verdict (terminal, no
   *     timer), a disconnected client, an offline browser (the 'online'
   *     listener owns that). openOnce is single-flight on top of that, so
   *     calling this repeatedly cannot become a loop;
   *   - the ladder is not reset. retryCount and the missing-table flag stand,
   *     so an attempt answered 4404 again goes back to the step it was on.
   */
  reconnectNow(): void {
    if (this.intentionalClose || this.reconnectTimer === null) return;
    if (this.ws !== null && this.ws.readyState <= 1 /* OPEN or CONNECTING */) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    void this.openOnce();
  }

  /** The engine's access verdict while status is 'access_refused', else null. */
  getAccessRefusal(): MuxAccessRefusalCode | null {
    return this.accessRefusal;
  }

  private requestResync(): void {
    // Repeated gaps and PINGs must not extend the first request's deadline.
    if (this.ws?.readyState === 1) this.pendingSnapshotSince ??= Date.now();
    try {
      this.ws?.send(JSON.stringify({ type: 'RESYNC' }));
    } catch {
      /* onclose will reconnect */
    }
  }

  /**
   * Dan 2026-08-15 (item 6) — start the inbound staleness watchdog.
   * Idempotent; safe to call on every (re)open.
   */
  private startWatchdog(): void {
    this.lastInboundAt = Date.now();
    if (!this.snapshot) this.pendingSnapshotSince ??= Date.now();
    if (this.watchdogTimer !== null) return;

    this.watchdogTimer = window.setInterval(() => {
      if (this.intentionalClose) return;
      // Only meaningful while we believe we are connected. During
      // 'reconnecting' the backoff ladder already owns recovery.
      if (this.status !== 'connected') return;
      // A tab that was backgrounded has throttled timers, so the elapsed gap
      // says nothing about the link. The visibilitychange handler re-arms the
      // clock on wake; skip the check while hidden.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      const silentFor = Date.now() - this.lastInboundAt;
      const snapshotWait =
        this.pendingSnapshotSince === null ? 0 : Date.now() - this.pendingSnapshotSince;

      if (
        this.unansweredSnapshotResyncs >= EngineStateClient.MAX_UNANSWERED_RESYNCS ||
        snapshotWait >= EngineStateClient.STALE_HARD_MS ||
        silentFor >= EngineStateClient.STALE_HARD_MS ||
        // 2026-08-22: escalate on unanswered RESYNCs too. Tab switching used
        // to reset the silence clock on every wake, so a half-open socket
        // could dodge the HARD threshold forever while every soft RESYNC
        // vanished into the void. Three RESYNCs with zero inbound frames is a
        // dead link regardless of what the clock says.
        this.unansweredResyncs >= EngineStateClient.MAX_UNANSWERED_RESYNCS
      ) {
        // Recover both a silent transport and a live transport that cannot
        // deliver game state. PINGs cannot acknowledge a snapshot request.
        this.opts.onError({
          reason: `engine silent for ${Math.round(silentFor / 1000)}s, snapshot pending ${Math.round(snapshotWait / 1000)}s (${this.unansweredResyncs} unanswered transport resyncs, ${this.unansweredSnapshotResyncs} unanswered snapshot resyncs) - forcing reconnect`,
        });
        beacon('stale');
        const silenceStartedAt = this.lastInboundAt;
        this.lastInboundAt = Date.now(); // don't re-fire while the close lands
        this.unansweredResyncs = 0;
        this.unansweredSnapshotResyncs = 0;
        // 2026-08-22: announce the truth. This path used to leave status at
        // 'connected' (green dot on a dead table), and when close() left the
        // socket in CLOSING with onclose never firing, NO reconnect was ever
        // scheduled — another full silent cycle per repeat. Detach the socket
        // and drive the reconnect ourselves; the stale-socket guards make a
        // late onclose from the old socket harmless.
        this.setStatus('reconnecting');
        const dead = this.ws;
        this.ws = null;
        try {
          if (dead instanceof MuxTableSocket) {
            dead.recoverAfterUnansweredProbe(silenceStartedAt);
          } else {
            dead?.close(4001, 'client staleness watchdog');
          }
        } catch {
          /* ignore */
        }
        this.scheduleReconnect();
        return;
      }

      if (
        silentFor >= EngineStateClient.STALE_SOFT_MS ||
        snapshotWait >= EngineStateClient.STALE_SOFT_MS
      ) {
        // Might just be dropped frames on a live socket — ask for a full
        // snapshot. A reply refreshes lastInboundAt and clears the condition.
        this.unansweredResyncs++;
        if (snapshotWait >= EngineStateClient.STALE_SOFT_MS) this.unansweredSnapshotResyncs++;
        this.requestResync();
      }
    }, EngineStateClient.WATCHDOG_TICK_MS);

    // Coming back to a backgrounded tab: timers were throttled, so treat the
    // gap as unknown rather than as evidence of failure. Re-arm the clock and
    // pull a fresh snapshot immediately — the table may have moved on a lot.
    if (typeof document !== 'undefined' && this.onVisibility === null) {
      this.onVisibility = () => {
        if (document.visibilityState !== 'visible') return;
        // 2026-08-22: grant a BOUNDED grace on wake instead of a full clock
        // reset. The unconditional `lastInboundAt = Date.now()` here was the
        // hole that let a half-open socket survive forever under frequent tab
        // switching. The link now has one soft interval to prove itself (the
        // RESYNC below refreshes the clock for real when it is answered);
        // unanswered resyncs escalate regardless.
        this.lastInboundAt = Math.max(
          this.lastInboundAt,
          Date.now() - EngineStateClient.STALE_SOFT_MS
        );
        if (this.pendingSnapshotSince !== null) {
          this.pendingSnapshotSince = Math.max(
            this.pendingSnapshotSince,
            Date.now() - EngineStateClient.STALE_SOFT_MS
          );
        }
        if (this.status === 'connected') {
          if (this.inAnnouncedRestart()) this.requestResync();
          else this.beginForegroundStateProbe();
        }
      };
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  private stopWatchdog(): void {
    this.clearForegroundStateProbe();
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.onVisibility !== null && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.onVisibility = null;
    }
  }

  /**
   * 2026-09-04: probe the session, then keep reconnecting unless it is
   * revoked (in which case lib/sessionRevoked is already sending the player
   * to sign in and there is nothing left to reconnect with). The probe can
   * never reject - it resolves 'unknown' on any doubt - and 'unknown' keeps
   * the ladder alive, so "the games can never freeze or die" still holds for
   * a player whose session is fine and whose link is not.
   */
  private checkSessionThenReconnect(source: string): void {
    const generation = this.connectionGeneration;
    const socket = this.ws;
    void askWhetherTheSessionIsAlive(source)
      .catch(() => 'unknown' as const)
      .then((verdict) => {
        // A recovery that already replaced this socket owns its own status.
        if (this.intentionalClose || generation !== this.connectionGeneration || socket !== this.ws)
          return;
        if (verdict === 'revoked') {
          this.setStatus('auth_failed');
          return;
        }
        this.scheduleReconnect();
      });
  }

  /**
   * Tell the transport about a scheduled restart it did not hear about itself.
   *
   * THE FRAME REACHES ONLY THE SOCKETS THAT WERE THERE (audit, 2026-09-05).
   * The break broadcasts once at :53 and once at :55, and `TableStateHub`
   * delivers an event to CURRENT subscribers - it retains one for a late
   * joiner only if the event asks, and only for sixty seconds
   * (HUB_MAX_EVENT_REPLAY_MS), which does not span a seven-minute break.
   *
   * So a player who sits down at :54, every single hour, learned nothing:
   * their window stayed closed, their ladder escalated, and Phase 4 did
   * nothing for the one population most likely to need it.
   *
   * The database is the authority on the break (CLAUDE.md 13 rule 3 - it is
   * the single row in `engine_maintenance_break`), `useMaintenanceBreak`
   * already reads it on mount for exactly the reader a socket cannot reach,
   * and this is the wire from that reading to this ladder. One mechanism,
   * sourced from the row, rather than a second weaker copy of the frame.
   *
   * Idempotent and monotonic: the later of what we hold and what we are told,
   * so a frame and a database read cannot fight, and a stale read cannot
   * shorten a window the engine has already extended.
   */
  noteScheduledRestart(resumeExpectedAt: number | null | undefined): void {
    if (typeof resumeExpectedAt !== 'number' || !Number.isFinite(resumeExpectedAt)) return;
    if (resumeExpectedAt <= 0) return;
    const until = resumeExpectedAt + RESTART_WINDOW_GRACE_MS;
    if (until > this.restartWindowUntil) this.restartWindowUntil = until;
  }

  /**
   * Is the engine inside a restart it announced to us?
   *
   * Pure, and read from the clock every time rather than latched, so a window
   * that has passed stops explaining anything - `RESTART_WINDOW_GRACE_MS` is
   * what keeps one announcement from disabling the failsafe forever.
   */
  private inAnnouncedRestart(): boolean {
    /* serverNow(), not Date.now(). `restartWindowUntil` is derived from
       `resume_expected_at`, which the ENGINE stamped. A phone thirty seconds
       fast would leave this window thirty seconds early and escalate its
       ladder into the restart - the exact spin Phase 4 built this to end. */
    return this.restartWindowUntil > 0 && serverNow() < this.restartWindowUntil;
  }

  private scheduleReconnect(): void {
    if (reloadingForNewBundle) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('reconnecting');
      return;
    }
    if (this.reconnectTimer !== null) return;
    this.retryCount++;
    /* ═══ A SCHEDULED RESTART IS NOT A FAILURE (Phase 4, 2026-09-05) ═══════
       The engine told us it is going away and when it will be back, so for
       that window this is a WAIT, not an outage. Two things change and
       nothing else does:

         - the status never reaches 'failed', which is what TablePage's
           twenty-second failsafe watches. Without this the platform reloads
           every seated player's page once an hour, on a schedule, in the
           middle of a break they were promised their seat would survive.
         - the delay is a flat poll instead of a doubling ladder. The ladder
           is right for an outage of unknown length; here the server has
           already told us the length, and a table that could return at
           :58:02 should not sit dead until :58:30 because the ladder had
           reached its 30s step.

       The ladder underneath is untouched, and the moment the window lapses
       every escalation it owns comes back. */
    const waitingOutARestart = !this.tableMissing && this.inAnnouncedRestart();
    // ── Dan 2026-08-21 ("the games can never freeze or die"): NEVER stop
    // trying. The old code went terminally 'failed' after maxRetries and the
    // table sat dead until a manual refresh. Now maxRetries only marks the
    // moment we ANNOUNCE failure (status 'failed' → the host UI can escalate,
    // e.g. auto-refresh) — the backoff ladder keeps running at maxDelay
    // cadence forever underneath. A laptop waking from sleep or a phone
    // regaining signal reconnects on its own, however long it was gone.
    if (this.tableMissing) {
      // A closed table is not a lost connection. The overlay for a table that
      // stays 4404 (TableLoadFailureOverlay, "This Table Has Closed") is
      // driven by the error count, not by this status.
      this.setStatus('idle');
    } else if (waitingOutARestart) {
      this.setStatus('reconnecting');
    } else if (this.retryCount >= this.opts.maxRetries) {
      this.setStatus('failed');
      if (this.retryCount === this.opts.maxRetries) {
        this.opts.onError({ reason: 'max retries reached - still retrying in background' });
      }
    } else {
      this.setStatus('reconnecting');
    }
    const base = waitingOutARestart
      ? RESTART_POLL_MS
      : Math.min(
          this.opts.initialDelay * Math.pow(2, Math.min(this.retryCount, 10) - 1),
          this.opts.maxDelay
        );
    const jitter = Math.random() * base * 0.3;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.openOnce();
    }, base + jitter);
  }

  private setStatus(status: EngineConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.opts.onStatus(status);
  }
}

export default EngineStateClient;

// ═══════════════════════════════════════════════════════════════════════════════
// EngineChannelClient — general-purpose channel transport
// ═══════════════════════════════════════════════════════════════════════════════
//
// Connects to wss://engine.smarter.poker/ws/channel (new endpoint — see
// server-side requirements note at bottom). Carries all non-table real-time
// channels: club presence, tournament events, lobby, hand replay, financials,
// and table-meta updates.
//
// Same auth scheme as EngineStateClient: Sec-WebSocket-Protocol: bearer, <jwt>.
// Same PING/PONG heartbeat protocol.
//
// CLIENT → SERVER messages:
//   JOIN_CLUB            { type, clubId }
//   LEAVE_CLUB           { type, clubId }
//   UPDATE_PRESENCE      { type, clubId, status, currentTableId? }
//   JOIN_TOURNAMENT      { type, tournamentId }
//   LEAVE_TOURNAMENT     { type, tournamentId }
//   JOIN_LOBBY           { type }
//   LEAVE_LOBBY          { type }
//   REQUEST_HAND_REPLAY  { type, handId }
//
// SERVER → CLIENT messages:
//   CLUB_PRESENCE_UPDATE { type, clubId, members, event, changed? }
//   CLUB_EVENT           { type, clubId, event }
//   TOURNAMENT_EVENT     { type, tournamentId, event }
//   LOBBY_UPDATE         { type, type: 'club_activity'|'tournament_starting'|'jackpot_hit', payload }
//   HAND_REPLAY_EVENT    { type, handId, event }
//   TABLE_META_UPDATE    { type, tableId, table }
//   FINANCIAL_UPDATE     { type, userId, walletType, available, total, ledgerEntry? }
//   PING                 { type, ts }
// ═══════════════════════════════════════════════════════════════════════════════

import type { ClubPresence, ClubEvent, TournamentEvent, HandEvent } from './RealtimeChannelService';
import type { PokerTable } from '../types/database.types';

// ─── Server → Client message types ───────────────────────────────────────────

export interface ChannelPingMessage {
  type: 'PING';
  ts: number;
}
/**
 * 2026-08-24: the server's documented heartbeat frame. The server sweep sent
 * CHANNEL_PING and only accepted CHANNEL_PONG, while this client only answered
 * PING with PONG — so every /ws/channel connection was declared dead and
 * force-closed by the server 60s after it opened, forever. Both sides now
 * speak both dialects so either can deploy first.
 */
export interface ChannelChannelPingMessage {
  type: 'CHANNEL_PING';
  ts?: number;
}
export interface ClubPresenceUpdateMessage {
  type: 'CLUB_PRESENCE_UPDATE';
  clubId: string;
  members: ClubPresence[];
  event: 'sync' | 'join' | 'leave';
  changed?: ClubPresence;
}
export interface ClubEventMessage {
  type: 'CLUB_EVENT';
  clubId: string;
  event: ClubEvent;
}
export interface TournamentEventMessage {
  type: 'TOURNAMENT_EVENT';
  tournamentId: string;
  event: TournamentEvent;
}
export interface LobbyUpdateMessage {
  type: 'LOBBY_UPDATE';
  kind: 'club_activity' | 'tournament_starting' | 'jackpot_hit' | 'maintenance';
  payload: unknown;
}
export interface HandReplayEventMessage {
  type: 'HAND_REPLAY_EVENT';
  handId: string;
  event: HandEvent;
}
export interface TableMetaUpdateMessage {
  type: 'TABLE_META_UPDATE';
  tableId: string;
  table: Partial<PokerTable>;
}
export interface FinancialUpdateMessage {
  type: 'FINANCIAL_UPDATE';
  userId: string;
  walletType: string;
  available: number;
  total: number;
  ledgerEntry?: unknown;
}
/** The server refused a subscribe (ChannelHub ChannelErrorMsg). */
export interface ChannelErrorMessage {
  type: 'CHANNEL_ERROR';
  code: string;
  message: string;
}

export interface PrivateRecordMessage {
  type: 'PRIVATE_RECORD_CHANGED' | 'PRIVATE_RECORD_STATUS';
  topic: string;
  ready?: boolean;
  /** Additive: initial LISTEN startup differs from a failed transport. */
  phase?: 'connecting' | 'unavailable';
}
export type ChannelServerMessage =
  | PrivateRecordMessage
  | ChannelPingMessage
  | ChannelChannelPingMessage
  | ClubPresenceUpdateMessage
  | ClubEventMessage
  | TournamentEventMessage
  | LobbyUpdateMessage
  | HandReplayEventMessage
  | TableMetaUpdateMessage
  | FinancialUpdateMessage
  | ChannelErrorMessage;

// ─── Client → Server message types ───────────────────────────────────────────

export type ChannelClientMessage =
  | { type: 'JOIN_PRIVATE_RECORD'; topic: string }
  | { type: 'LEAVE_PRIVATE_RECORD'; topic: string }
  | { type: 'JOIN_CLUB'; clubId: string }
  | { type: 'LEAVE_CLUB'; clubId: string }
  | {
      type: 'UPDATE_PRESENCE';
      clubId: string;
      status: 'online' | 'at_table' | 'away';
      currentTableId?: string;
    }
  | { type: 'JOIN_TOURNAMENT'; tournamentId: string }
  | { type: 'LEAVE_TOURNAMENT'; tournamentId: string }
  | { type: 'JOIN_LOBBY' }
  | { type: 'LEAVE_LOBBY' }
  | { type: 'REQUEST_HAND_REPLAY'; handId: string }
  | { type: 'PONG'; ts: number }
  | { type: 'CHANNEL_PONG' };

// ─── Listener registrations ───────────────────────────────────────────────────

type Listener<T> = (msg: T) => void;

interface ChannelListeners {
  onClubPresence: Set<Listener<ClubPresenceUpdateMessage>>;
  onClubEvent: Set<Listener<ClubEventMessage>>;
  onTournamentEvent: Set<Listener<TournamentEventMessage>>;
  onLobbyUpdate: Set<Listener<LobbyUpdateMessage>>;
  onHandReplayEvent: Set<Listener<HandReplayEventMessage>>;
  onTableMetaUpdate: Set<Listener<TableMetaUpdateMessage>>;
  onFinancialUpdate: Set<Listener<FinancialUpdateMessage>>;
}

// ─── EngineChannelClient ──────────────────────────────────────────────────────

export interface EngineChannelClientOptions {
  /** Base URL, e.g. https://engine.smarter.poker. Scheme is rewritten to ws(s). */
  baseUrl: string;
  /** Called every time fresh auth is needed. */
  getToken: () => Promise<string | null>;
  /** Called when connection status changes. */
  onStatus?: (status: EngineConnectionStatus) => void;
  /** Maximum reconnect attempts. Default: 10. */
  maxRetries?: number;
  /** Initial backoff ms. Default: 1000. */
  initialDelay?: number;
  /** Max backoff ms. Default: 30000. */
  maxDelay?: number;
}

export class EngineChannelClient {
  private opts: Required<EngineChannelClientOptions>;
  private ws: WebSocket | null = null;
  private status: EngineConnectionStatus = 'idle';
  private retryCount = 0;
  /** 2026-09-04: closes since the last successful open (see the constant above). */
  private handshakeFailures = 0;
  private reconnectTimer: number | null = null;
  private intentionalClose = false;
  private sessionBlocked = false;
  private handshakeTimer: number | null = null;
  private static readonly HANDSHAKE_TIMEOUT_MS = 15_000;

  private listeners: ChannelListeners = {
    onClubPresence: new Set(),
    onClubEvent: new Set(),
    onTournamentEvent: new Set(),
    onLobbyUpdate: new Set(),
    onHandReplayEvent: new Set(),
    onTableMetaUpdate: new Set(),
    onFinancialUpdate: new Set(),
  };

  // Transient requests to send once connected; subscription intent is separate.
  private sendQueue: ChannelClientMessage[] = [];
  /** 2026-08-22: bound the offline queue — an hour offline must not flush a
   *  thousand stale messages into the server's rate limiter on reconnect. */
  private static readonly MAX_QUEUE = 100;

  // ── 2026-08-24: DESIRED SUBSCRIPTION STATE — survives reconnects ─────────
  //
  // Server-side subscriptions (ChannelHub clubSubs / tournamentSubs /
  // lobbySubscribers) live on the CONNECTION and die with it. The old client
  // sent each JOIN exactly once at subscribe time and never again, so ANY
  // reconnect — engine deploy, network blip, heartbeat teardown — left the
  // new connection subscribed to NOTHING. Tournament events, club events,
  // presence and lobby updates went silent until a full page reload, with no
  // error anywhere. (Supabase Realtime re-subscribed channels automatically;
  // this behaviour was lost in the migration to the engine WS.)
  //
  // send() records the net desired state below; every onopen replays it.
  // Stateful messages live only here while offline. Replaying both this state
  // and an old message queue duplicates JOINs and can trip the server rate cap.
  private sessionResetListeners = new Set<(allowReconnect: boolean) => void>();
  private privateRecordListeners = new Map<string, Set<Listener<PrivateRecordMessage>>>();
  private desiredClubs = new Set<string>();
  private desiredTournaments = new Set<string>();
  private desiredLobby = false;
  /** Latest UPDATE_PRESENCE per club, replayed after JOIN_CLUB on reconnect. */
  private lastPresence = new Map<string, ChannelClientMessage>();

  /** @internal Track the net effect of a client → server message. */
  private recordDesiredState(msg: ChannelClientMessage): boolean {
    switch (msg.type) {
      case 'JOIN_PRIVATE_RECORD':
      case 'LEAVE_PRIVATE_RECORD':
        return true;
      case 'JOIN_CLUB':
        this.desiredClubs.add(msg.clubId);
        return true;
      case 'LEAVE_CLUB':
        this.desiredClubs.delete(msg.clubId);
        this.lastPresence.delete(msg.clubId);
        return true;
      case 'UPDATE_PRESENCE':
        this.desiredClubs.add(msg.clubId);
        this.lastPresence.set(msg.clubId, msg);
        return true;
      case 'JOIN_TOURNAMENT':
        this.desiredTournaments.add(msg.tournamentId);
        return true;
      case 'LEAVE_TOURNAMENT':
        this.desiredTournaments.delete(msg.tournamentId);
        return true;
      case 'JOIN_LOBBY':
        this.desiredLobby = true;
        return true;
      case 'LEAVE_LOBBY':
        this.desiredLobby = false;
        return true;
      default:
        return false; // PONG / CHANNEL_PONG / REQUEST_HAND_REPLAY carry no state
    }
  }

  /** @internal Re-send the desired subscription state on a fresh socket. */
  private replayDesiredState(ws: WebSocket): void {
    const replay: ChannelClientMessage[] = [];
    for (const topic of this.privateRecordListeners.keys())
      replay.push({ type: 'JOIN_PRIVATE_RECORD', topic });
    for (const clubId of this.desiredClubs) replay.push({ type: 'JOIN_CLUB', clubId });
    for (const msg of this.lastPresence.values()) replay.push(msg);
    for (const tournamentId of this.desiredTournaments)
      replay.push({ type: 'JOIN_TOURNAMENT', tournamentId });
    if (this.desiredLobby) replay.push({ type: 'JOIN_LOBBY' });
    for (const msg of replay) {
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        /* onclose will drive the next reconnect */
      }
    }
  }

  // 2026-08-22: staleness watchdog + online-event recovery, mirroring
  // EngineStateClient. This client previously had NEITHER — plus a reconnect
  // ladder that gave up permanently after maxRetries — so one bad stretch of
  // network silently killed club presence, lobby, tournament events and
  // FINANCIAL_UPDATE (wallet!) for the rest of the page's life.
  private lastInboundAt = 0;
  private foregroundProbeTimer: number | null = null;
  private static readonly FOREGROUND_CHANNEL_BUDGET_MS = 5_000;
  private watchdogTimer: number | null = null;
  private onOnline: (() => void) | null = null;
  private onOffline: (() => void) | null = null;
  private onResume: ((event: Event) => void) | null = null;
  /** 2026-08-22: bounded wake grace — see startWatchdog. */
  private onVisibility: (() => void) | null = null;
  private static readonly WATCHDOG_TICK_MS = 10_000;
  private static readonly STALE_HARD_MS = 60_000;
  /**
   * 2026-08-24: periodic subscription RE-ASSERT. Two ways a subscription can
   * silently die on a healthy socket: (a) the server's JOIN_CLUB membership
   * check fails CLOSED on a transient DB error — the join is simply dropped,
   * no error frame, and the client believes it is subscribed; (b) any future
   * server-side state loss that does not close the socket. JOINs are
   * idempotent server-side (Set adds + alreadyJoined guard), so re-sending
   * the desired state every few minutes costs a handful of tiny frames and
   * guarantees a lost subscription heals within one interval instead of
   * never.
   */
  private static readonly REASSERT_INTERVAL_MS = 180_000;
  private lastReassertAt = 0;
  /**
   * How much of the staleness budget a backgrounded tab is forgiven on wake.
   *
   * The watchdog skips its check while the tab is hidden but did NOT reset the
   * clock on the way back, so the first tick after any background longer than
   * STALE_HARD_MS saw a full minute of "silence" and tore down a socket that
   * was very probably fine — dropping club presence, lobby, tournament events
   * and FINANCIAL_UPDATE for a reconnect nobody needed. Every phone user who
   * left the app for a minute paid that.
   *
   * A full reset would be the opposite error: that is exactly the hole that
   * let a half-open socket survive forever in EngineStateClient under frequent
   * tab switching. So the link is forgiven down to a bounded debt and gets one
   * watchdog interval to prove itself — a genuinely dead one is still caught
   * within WATCHDOG_TICK_MS of the wake.
   */
  private static readonly WAKE_GRACE_MS =
    EngineChannelClient.STALE_HARD_MS - EngineChannelClient.WATCHDOG_TICK_MS;

  constructor(opts: EngineChannelClientOptions) {
    this.opts = {
      onStatus: () => undefined,
      maxRetries: 10,
      initialDelay: 1000,
      maxDelay: 30_000,
      ...opts,
    };
  }

  /** Open the channel connection. Safe to call multiple times (no-op if already connected). */
  async connect(): Promise<void> {
    if (reloadingForNewBundle) return;
    if (this.sessionBlocked) return;
    if (this.ws !== null && this.ws.readyState <= 1 /* OPEN or CONNECTING */) return;
    this.intentionalClose = false;
    this.retryCount = 0;
    if (this.onOnline === null && typeof window !== 'undefined') {
      this.onOnline = () => {
        if (this.intentionalClose) return;
        if (this.ws !== null && this.ws.readyState === 1) {
          this.beginForegroundChannelProbe();
          return;
        }
        if (this.ws !== null && this.ws.readyState === 0) {
          // An active bounded handshake owns this attempt. Online, pageshow
          // and visibilitychange can arrive separately for the same wake.
          if (this.handshakeTimer !== null) return;
          try {
            this.ws.close();
          } catch {
            /* ignore */
          }
          this.ws = null;
        }
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.retryCount = 0;
        void this.openOnce();
      };
      window.addEventListener('online', this.onOnline);
    }
    if (this.onOffline === null && typeof window !== 'undefined') {
      this.onOffline = () => {
        if (this.intentionalClose) return;
        this.connectionGeneration++;
        this.tokenWait?.abort();
        this.tokenWait = null;
        this.stopWatchdog();
        this.clearHandshakeTimer();
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        const dead = this.ws;
        this.ws = null;
        if (dead) {
          try {
            dead.close(4001, 'browser offline');
          } catch {
            // Already detached; a native close failure cannot retain ownership.
          }
        }
        this.setStatus('reconnecting');
      };
      window.addEventListener('offline', this.onOffline);
    }
    if (this.onResume === null && typeof window !== 'undefined') {
      this.onResume = (event) => {
        if (this.intentionalClose || document.visibilityState !== 'visible') return;
        // online already owns this bounded attempt. A delayed pageshow/visibility
        // event must not replace its CONNECTING facade while SUBSCRIBED is in flight.
        // The existing handshake deadline still tears down a genuinely stalled attempt.
        if (this.ws?.readyState === 0 && this.handshakeTimer !== null) return;
        if (this.status === 'connected') {
          // pageshow can be the only wake event after Home Screen/BFCache
          // restoration. A healthy link keeps its existing bounded resync.
          if (event.type === 'pageshow' || event.type === NATIVE_RESUME_EVENT)
            this.onVisibility?.();
          return;
        }
        // Browser wake does not necessarily produce an online event. Do not
        // leave a foreground table behind a 30-second retry scheduled asleep.
        // Reuse the existing single-flight, authenticated recovery path.
        this.onOnline?.();
      };
      window.addEventListener('pageshow', this.onResume);
      window.addEventListener(NATIVE_RESUME_EVENT, this.onResume);
      document.addEventListener('visibilitychange', this.onResume);
    }
    await this.openOnce();
  }

  /** Close the channel connection permanently. */
  disconnect(): void {
    this.connectionGeneration++;
    this.intentionalClose = true;
    this.tokenWait?.abort();
    this.tokenWait = null;
    this.clearHandshakeTimer();
    this.stopWatchdog();
    if (this.onOnline !== null && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      this.onOnline = null;
    }
    if (this.onOffline !== null && typeof window !== 'undefined') {
      window.removeEventListener('offline', this.onOffline);
      this.onOffline = null;
    }
    if (this.onResume !== null && typeof window !== 'undefined') {
      window.removeEventListener('pageshow', this.onResume);
      window.removeEventListener(NATIVE_RESUME_EVENT, this.onResume);
      document.removeEventListener('visibilitychange', this.onResume);
      this.onResume = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'intentional');
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.setStatus('idle');
  }

  /** Independent record sockets retire synchronously at the same identity boundary. */
  onSessionReset(callback: (allowReconnect: boolean) => void): () => void {
    this.sessionResetListeners.add(callback);
    return () => this.sessionResetListeners.delete(callback);
  }

  /** Account changes discard intent; an ordinary disconnect retains it. */
  resetSession(allowReconnect: boolean): void {
    this.sessionBlocked = !allowReconnect;
    this.disconnect();
    this.sendQueue = [];
    this.privateRecordListeners.clear();
    this.desiredClubs.clear();
    this.desiredTournaments.clear();
    this.desiredLobby = false;
    this.lastPresence.clear();
    for (const listeners of Object.values(this.listeners)) listeners.clear();
    this.handshakeFailures = 0;
    for (const reset of this.sessionResetListeners) reset(allowReconnect);
  }

  /** Current connection status. */
  getStatus(): EngineConnectionStatus {
    return this.status;
  }

  // ─── Send helpers ─────────────────────────────────────────────────────────

  /**
   * Send a typed client → server message.
   * If the socket isn't open yet, the message is queued and sent on connect.
   */
  send(msg: ChannelClientMessage): void {
    if (this.sessionBlocked) return;
    // 2026-08-24: record the net desired subscription state FIRST, whether or
    // not the socket is currently open — this is what reconnect replays.
    const stateful = this.recordDesiredState(msg);
    const data = JSON.stringify(msg);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(data);
      } catch (err) {
        console.warn('[EngineChannelClient] send failed:', err);
      }
    } else {
      // Retain transient work in a bounded queue. Stateful messages are already
      // represented by current intent and must not be flushed a second time.
      if (!stateful) {
        if (this.sendQueue.length >= EngineChannelClient.MAX_QUEUE) {
          this.sendQueue.shift();
        }
        this.sendQueue.push(msg);
      }
      // Auto-connect on first send
      void this.connect();
    }
  }

  /** Per-topic refcounts share this existing socket; reconnect replays intent. */
  onPrivateRecord(topic: string, listener: Listener<PrivateRecordMessage>): () => void {
    let listeners = this.privateRecordListeners.get(topic);
    if (!listeners) {
      listeners = new Set();
      this.privateRecordListeners.set(topic, listeners);
    }
    listeners.add(listener);
    this.send({ type: 'JOIN_PRIVATE_RECORD', topic });
    return () => {
      listeners!.delete(listener);
      if (!listeners!.size && this.privateRecordListeners.get(topic) === listeners) {
        this.privateRecordListeners.delete(topic);
        this.send({ type: 'LEAVE_PRIVATE_RECORD', topic });
      }
    };
  }

  // ─── Listener registration ────────────────────────────────────────────────
  //
  // Each method follows the same pattern:
  //   onXxx(listener) → returns an unsubscribe function () => void
  //
  // Auto-connects the channel on first listener registration.

  onClubPresence(listener: Listener<ClubPresenceUpdateMessage>): () => void {
    this.listeners.onClubPresence.add(listener);
    void this.connect();
    return () => this.listeners.onClubPresence.delete(listener);
  }

  onClubEvent(listener: Listener<ClubEventMessage>): () => void {
    this.listeners.onClubEvent.add(listener);
    void this.connect();
    return () => this.listeners.onClubEvent.delete(listener);
  }

  onTournamentEvent(listener: Listener<TournamentEventMessage>): () => void {
    this.listeners.onTournamentEvent.add(listener);
    void this.connect();
    return () => this.listeners.onTournamentEvent.delete(listener);
  }

  onLobbyUpdate(listener: Listener<LobbyUpdateMessage>): () => void {
    this.listeners.onLobbyUpdate.add(listener);
    void this.connect();
    return () => this.listeners.onLobbyUpdate.delete(listener);
  }

  onHandReplayEvent(listener: Listener<HandReplayEventMessage>): () => void {
    this.listeners.onHandReplayEvent.add(listener);
    void this.connect();
    return () => this.listeners.onHandReplayEvent.delete(listener);
  }

  onTableMetaUpdate(listener: Listener<TableMetaUpdateMessage>): () => void {
    this.listeners.onTableMetaUpdate.add(listener);
    void this.connect();
    return () => this.listeners.onTableMetaUpdate.delete(listener);
  }

  onFinancialUpdate(listener: Listener<FinancialUpdateMessage>): () => void {
    this.listeners.onFinancialUpdate.add(listener);
    void this.connect();
    return () => this.listeners.onFinancialUpdate.delete(listener);
  }

  /**
   * 2026-08-24: status listeners. The constructor's onStatus option is owned
   * by whoever built the singleton; surfaces that need to react to a
   * reconnect (e.g. the wallet refetching balances it may have missed while
   * the socket was down) register here instead. Does NOT auto-connect: a
   * status observer is not a reason to open a network connection.
   */
  private statusListeners = new Set<(status: EngineConnectionStatus) => void>();

  onStatusChange(listener: (status: EngineConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  // ─── Internal ─────────────────────────────────────────────────────────────

  private connectionGeneration = 0;
  private openingGeneration: number | null = null;
  private tokenWait: AbortController | null = null;

  private async openOnce(): Promise<void> {
    if (reloadingForNewBundle) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('reconnecting');
      return;
    }
    // Single-flight + live-socket guard — same race as EngineStateClient:
    // openOnce awaits getToken before assigning this.ws, so overlapping
    // invocations would create a second socket and orphan one.
    const generation = this.connectionGeneration;
    if (this.openingGeneration === generation) return;
    if (this.ws !== null && this.ws.readyState <= 1 /* OPEN or CONNECTING */) return;
    this.openingGeneration = generation;
    try {
      await this.openOnceInner(generation);
    } finally {
      // A disconnected attempt must not release its replacement's guard.
      if (this.openingGeneration === generation) this.openingGeneration = null;
    }
  }

  private async openOnceInner(generation: number): Promise<void> {
    this.setStatus(this.retryCount === 0 ? 'connecting' : 'reconnecting');
    // 2026-08-22: a getToken rejection must be a retry, not the permanent end
    // of the reconnect ladder (same fix as EngineStateClient.openOnce).
    let token: string | null = null;
    const tokenWait = new AbortController();
    this.tokenWait = tokenWait;
    try {
      token = await tokenForConnection(() => this.opts.getToken(), tokenWait.signal);
    } catch {
      if (!this.intentionalClose && generation === this.connectionGeneration) {
        this.scheduleReconnect();
      }
      return;
    } finally {
      if (this.tokenWait === tokenWait) this.tokenWait = null;
    }
    // P2-1: disconnect() may have fired while getToken() was in flight. Abort
    // before creating the socket to avoid leaking a zombie channel connection.
    if (reloadingForNewBundle || this.intentionalClose || generation !== this.connectionGeneration)
      return;
    if (!token) {
      this.scheduleReconnect();
      return;
    }

    // Same builder as the two table sockets (Phase 4). This one carries club
    // presence, the lobby and financial updates rather than a hand, but its
    // frames can change shape just as theirs can, and a version on two of the
    // three sockets is the same "worse than none" this builder exists to stop.
    const wsUrl = engineSocketUrl(this.opts.baseUrl, '/ws/channel');
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl, ['bearer', token]);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    // The heartbeat watchdog starts only after OPEN. A stalled handshake
    // therefore needs its own deadline, even when close emits no event.
    this.clearHandshakeTimer();
    this.handshakeTimer = window.setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws || ws.readyState !== WebSocket.CONNECTING) return;
      this.ws = null;
      try {
        ws.close();
      } catch {
        // Recovery cannot depend on a broken socket acknowledging close.
      }
      if (!this.intentionalClose) this.scheduleReconnect();
    }, EngineChannelClient.HANDSHAKE_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      this.retryCount = 0;
      this.handshakeFailures = 0;
      // A fresh socket has no subscriptions, including on the first connect.
      // Send current desired state once; the queue contains only transient work.
      this.replayDesiredState(ws);
      // Fresh socket just (re)played its state — start the re-assert clock now.
      this.lastReassertAt = Date.now();
      this.setStatus('connected');
      this.startWatchdog();
      // Flush any queued messages
      const queued = this.sendQueue.splice(0);
      for (const msg of queued) {
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          /* ignore */
        }
      }
    };

    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      // Any byte proves the link is alive (see EngineStateClient.onmessage).
      this.lastInboundAt = Date.now();
      let msg: ChannelServerMessage | null = null;
      try {
        msg = JSON.parse(e.data as string) as ChannelServerMessage;
      } catch {
        return;
      }
      if (!msg || typeof (msg as { type?: string }).type !== 'string') return;
      this.clearForegroundChannelProbe();
      this.handleMessage(msg);
    };

    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.clearHandshakeTimer();
      this.clearForegroundChannelProbe();
      if (this.intentionalClose) return;
      if (e.code === CLOSE_AUTH_FAILED || closeMeansAuth(e.code, e.reason)) {
        this.setStatus('auth_failed');
        // 2026-09-04: see EngineStateClient.checkSessionThenReconnect.
        this.checkSessionThenReconnect('channel:4401');
        return;
      }
      if (e.code === CLOSE_UPGRADE_REQUIRED) {
        this.disconnect();
        void reloadForNewBundle();
        return;
      }
      if (e.code === CLOSE_RATE_LIMITED) {
        this.retryCount = Math.max(this.retryCount, 4);
        this.scheduleReconnect();
        return;
      }
      this.handshakeFailures++;
      if (this.handshakeFailures >= HANDSHAKE_FAILURES_BEFORE_SESSION_CHECK) {
        this.checkSessionThenReconnect(`channel:${e.code}x${this.handshakeFailures}`);
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // Errors are always followed by onclose; handle there.
    };
  }

  private handleMessage(msg: ChannelServerMessage): void {
    switch (msg.type) {
      case 'PRIVATE_RECORD_CHANGED':
      case 'PRIVATE_RECORD_STATUS':
        for (const listener of this.privateRecordListeners.get(msg.topic) ?? []) {
          try {
            listener(msg);
          } catch (err) {
            console.error('[EngineChannelClient] private record callback failed', err);
          }
        }
        return;
      case 'PING': {
        try {
          this.ws?.send(JSON.stringify({ type: 'PONG', ts: msg.ts }));
        } catch {
          /* ignore */
        }
        return;
      }
      case 'CHANNEL_PING': {
        // 2026-08-24: the server's heartbeat dialect. Not answering this is
        // what got every channel connection killed at the 60s mark — the
        // server sweep only counted CHANNEL_PONG as proof of life.
        try {
          this.ws?.send(JSON.stringify({ type: 'CHANNEL_PONG' }));
        } catch {
          /* ignore */
        }
        return;
      }
      case 'CLUB_PRESENCE_UPDATE': {
        this.emit('onClubPresence', msg);
        return;
      }
      case 'CLUB_EVENT': {
        this.emit('onClubEvent', msg);
        return;
      }
      case 'TOURNAMENT_EVENT': {
        this.emit('onTournamentEvent', msg);
        return;
      }
      case 'LOBBY_UPDATE': {
        this.emit('onLobbyUpdate', msg);
        return;
      }
      case 'HAND_REPLAY_EVENT': {
        this.emit('onHandReplayEvent', msg);
        return;
      }
      case 'TABLE_META_UPDATE': {
        this.emit('onTableMetaUpdate', msg);
        return;
      }
      case 'FINANCIAL_UPDATE': {
        this.emit('onFinancialUpdate', msg);
        return;
      }
      case 'CHANNEL_ERROR': {
        /* The server sends this when it refuses a subscribe. It fell through
           this switch unread (final sweep 2026-09-08): a subscribe rejection
           produced no log, no status change and no UI. It is at least on the
           record now. */
        console.warn(`[EngineChannelClient] CHANNEL_ERROR ${msg.code}: ${msg.message}`);
        return;
      }
    }
  }

  private emit<K extends keyof ChannelListeners>(
    key: K,
    msg: ChannelListeners[K] extends Set<Listener<infer M>> ? M : never
  ): void {
    // Use setTimeout(0) for same reason as EngineStateClient EVENT handler:
    // prevent React 18 batching from dropping rapid sequential messages
    // (e.g. FINANCIAL_UPDATE arriving back-to-back for wallet + ledger).
    const generation = this.connectionGeneration;
    const socket = this.ws;
    setTimeout(() => {
      if (generation !== this.connectionGeneration || socket !== this.ws || this.intentionalClose)
        return;
      (this.listeners[key] as Set<Listener<typeof msg>>).forEach((listener) => {
        try {
          listener(msg);
        } catch (err) {
          console.error(`[EngineChannelClient] ${key} listener threw:`, err);
        }
      });
    }, 0);
  }

  /**
   * 2026-08-22: dead-link detection. The channel server pings every 25s; a
   * minute of silence on an OPEN socket is a half-open link that will never
   * fire onclose on its own. Tear it down into the backoff ladder.
   */
  private clearForegroundChannelProbe(): void {
    if (this.foregroundProbeTimer !== null) {
      window.clearTimeout(this.foregroundProbeTimer);
      this.foregroundProbeTimer = null;
    }
  }

  private beginForegroundChannelProbe(): void {
    if (
      this.intentionalClose ||
      this.status !== 'connected' ||
      document.visibilityState !== 'visible' ||
      this.foregroundProbeTimer !== null
    )
      return;
    const socket = this.ws;
    if (!socket || socket.readyState !== 1) return;
    this.foregroundProbeTimer = window.setTimeout(() => {
      this.foregroundProbeTimer = null;
      if (
        this.ws !== socket ||
        this.intentionalClose ||
        this.status !== 'connected' ||
        document.visibilityState !== 'visible'
      )
        return;
      this.setStatus('reconnecting');
      this.ws = null;
      try {
        socket.close(4001, 'channel did not answer foreground probe');
      } catch {
        /* Detached generation cannot drive a second recovery. */
      }
      this.retryCount = 0;
      this.scheduleReconnect();
    }, EngineChannelClient.FOREGROUND_CHANNEL_BUDGET_MS);
    try {
      // Already implemented by the running channel server. A quiet lobby has
      // a deterministic response; it need not wait for the next 25-second ping.
      socket.send(JSON.stringify({ type: 'CHANNEL_PING' }));
      this.lastReassertAt = Date.now();
      this.replayDesiredState(socket);
    } catch {
      // The bounded probe owns recovery even if send does not emit onclose.
    }
  }

  private startWatchdog(): void {
    this.lastInboundAt = Date.now();
    if (this.watchdogTimer !== null) return;
    this.watchdogTimer = window.setInterval(() => {
      if (this.intentionalClose || this.status !== 'connected') return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // 2026-08-24: re-assert desired subscriptions on a live socket — see
      // REASSERT_INTERVAL_MS. Runs before the staleness check on purpose:
      // the replay frames also serve as outbound traffic on a quiet link.
      if (
        this.ws !== null &&
        this.ws.readyState === 1 &&
        Date.now() - this.lastReassertAt >= EngineChannelClient.REASSERT_INTERVAL_MS
      ) {
        this.lastReassertAt = Date.now();
        this.replayDesiredState(this.ws);
      }
      if (Date.now() - this.lastInboundAt < EngineChannelClient.STALE_HARD_MS) return;
      this.lastInboundAt = Date.now();
      this.setStatus('reconnecting');
      const dead = this.ws;
      this.ws = null;
      try {
        dead?.close(4001, 'client staleness watchdog');
      } catch {
        /* ignore */
      }
      this.scheduleReconnect();
    }, EngineChannelClient.WATCHDOG_TICK_MS);

    // 2026-08-22: the tick above returns early while the tab is hidden, so
    // without this the first tick after a long background reads the entire
    // background as silence and tears down a healthy socket. Grant a BOUNDED
    // grace on wake, never a full reset — the mirror of the game socket's
    // handler, which learned both halves of this the hard way.
    if (typeof document !== 'undefined' && this.onVisibility === null) {
      this.onVisibility = () => {
        if (document.visibilityState !== 'visible') return;
        this.lastInboundAt = Math.max(
          this.lastInboundAt,
          Date.now() - EngineChannelClient.WAKE_GRACE_MS
        );
        this.beginForegroundChannelProbe();
      };
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  private stopWatchdog(): void {
    this.clearForegroundChannelProbe();
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    // Must be removed with the timer: a listener that outlives the client keeps
    // firing against a dead socket, and on MultiTablePage several of these come
    // and go as tabs open and close.
    if (this.onVisibility !== null && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.onVisibility = null;
    }
  }

  /** 2026-09-04: see EngineStateClient.checkSessionThenReconnect. */
  private checkSessionThenReconnect(source: string): void {
    const generation = this.connectionGeneration;
    const socket = this.ws;
    void askWhetherTheSessionIsAlive(source)
      .catch(() => 'unknown' as const)
      .then((verdict) => {
        // A recovery that already replaced this socket owns its own status.
        if (this.intentionalClose || generation !== this.connectionGeneration || socket !== this.ws)
          return;
        if (verdict === 'revoked') {
          this.setStatus('auth_failed');
          return;
        }
        this.scheduleReconnect();
      });
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer === null) return;
    window.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private scheduleReconnect(): void {
    if (reloadingForNewBundle) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('reconnecting');
      return;
    }
    if (this.reconnectTimer !== null) return;
    this.retryCount++;
    // 2026-08-22: NEVER stop trying (same contract as EngineStateClient).
    // The old code returned here at maxRetries with a terminal 'failed', so
    // ~5 minutes of outage permanently killed presence/lobby/tournament/
    // financial updates until a full page reload. 'failed' is now an
    // announcement; the ladder keeps running at maxDelay cadence underneath.
    if (this.retryCount >= this.opts.maxRetries) {
      this.setStatus('failed');
    } else {
      this.setStatus('reconnecting');
    }
    const base = Math.min(
      this.opts.initialDelay * Math.pow(2, Math.min(this.retryCount, 10) - 1),
      this.opts.maxDelay
    );
    const jitter = Math.random() * base * 0.3;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.openOnce();
    }, base + jitter);
  }

  private setStatus(status: EngineConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    if (status !== 'connected') {
      for (const [topic, listeners] of this.privateRecordListeners) {
        for (const listener of listeners)
          listener({ type: 'PRIVATE_RECORD_STATUS', topic, ready: false });
      }
    }
    this.opts.onStatus(status);
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch (err) {
        console.error('[EngineChannelClient] status listener threw:', err);
      }
    }
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────
//
// A single EngineChannelClient is shared across the whole app, analogous to
// how the Supabase client is a singleton. Auth token is read lazily from
// localStorage (same key as the Supabase session) so it always uses the
// latest token without needing an explicit setter.

const ENGINE_BASE_URL =
  (import.meta as unknown as { env: Record<string, string> }).env?.VITE_ENGINE_URL ??
  'https://engine.smarter.poker';

const AUTH_STORAGE_KEY = 'smarter-poker-auth';

function readTokenFromStorage(): string | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(AUTH_STORAGE_KEY) : null;
    if (!raw) return null;
    const data = JSON.parse(raw) as { access_token?: string };
    return data?.access_token ?? null;
  } catch {
    return null;
  }
}

export const engineChannelClient = new EngineChannelClient({
  baseUrl: ENGINE_BASE_URL,
  // 2026-08-24: routed through the in-memory auth token cache
  // (src/lib/authToken.ts). Fast path is synchronous — no auth-js microtask
  // chain on the connect path. Slow path (cache empty / near expiry) still
  // calls supabase.auth.getSession(), which REFRESHES an expired token
  // (2026-08-22 fix preserved: the raw localStorage read never refreshed, so
  // a device that suspended past token expiry 4401-looped and died).
  // localStorage stays as the last-resort fallback. Dynamic import keeps this
  // module free of an eager supabase dependency (it is unit-tested under
  // jsdom without the app's env).
  getToken: async () => {
    try {
      const { getFreshAccessToken } = await import('../lib/authToken');
      const t = await getFreshAccessToken();
      if (t) return t;
    } catch {
      /* fall back to storage */
    }
    return readTokenFromStorage();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// SERVER-SIDE REQUIREMENTS (documentation — no code change needed here)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The Hetzner engine server (server/src/) needs the following additions to
// support the new /ws/channel endpoint:
//
// 1. New WS endpoint: /ws/channel
//    In server/src/transport/EngineWebSocketServer.ts (or a new
//    ChannelWebSocketServer.ts), add handling for upgrade requests whose
//    pathname is '/ws/channel'. Same auth scheme (bearer subprotocol + JWT).
//
// 2. New message router in the channel WS handler:
//    switch (msg.type) {
//      case 'JOIN_CLUB':           // track { userId, clubId } → send CLUB_PRESENCE_UPDATE sync
//      case 'LEAVE_CLUB':          // remove tracking, send CLUB_PRESENCE_UPDATE leave
//      case 'UPDATE_PRESENCE':     // update status in club presence map, broadcast to club
//      case 'JOIN_TOURNAMENT':     // subscribe this conn to tournament:tournamentId events
//      case 'LEAVE_TOURNAMENT':    // unsubscribe
//      case 'JOIN_LOBBY':          // subscribe this conn to lobby:global events
//      case 'LEAVE_LOBBY':         // unsubscribe
//      case 'REQUEST_HAND_REPLAY': // start streaming HandEvent sequence for handId
//      case 'PONG':                // update lastPongAt for heartbeat
//    }
//
// 3. Server-side club presence map:
//    Map<clubId, Map<userId, ClubPresence>>  — maintained in memory.
//    On JOIN_CLUB: add entry, broadcast CLUB_PRESENCE_UPDATE {event:'join', changed} to all
//    club subscribers.
//    On LEAVE_CLUB / connection close: remove entry, broadcast {event:'leave', changed}.
//    On UPDATE_PRESENCE: update entry, broadcast {event:'sync', members: [...]}.
//
// 4. Tournament event fan-out:
//    When the GameServer fires tournament events (eliminations, level_up, etc.),
//    it should call channelHub.broadcastToTournament(tournamentId, event) which
//    sends TOURNAMENT_EVENT to all subscribed channel connections.
//
// 5. Lobby fan-out:
//    Periodic or event-driven LOBBY_UPDATE messages broadcast to all
//    JOIN_LOBBY subscribers (club_activity counts, tournament_starting alerts).
//
// 6. Financial updates:
//    When atomic_credit_wallet_and_log or atomic_table_cashout runs,
//    the engine should broadcast FINANCIAL_UPDATE to the affected userId's
//    channel connection (if online).
//
// 7. Table meta updates:
//    When tables row changes (player count, status), broadcast TABLE_META_UPDATE
//    to connections that have joined the relevant club or are in the lobby.
//
// 8. Hand replay:
//    On REQUEST_HAND_REPLAY, fetch hand events from the DB and stream
//    HAND_REPLAY_EVENT messages to the requesting connection at the requested
//    speed (default 1 event/second).
