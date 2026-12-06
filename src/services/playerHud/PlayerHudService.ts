/**
 * THE SMARTER HUD: the table client's reader (2026-12-03, lane CLIENT-UI).
 *
 * Three engine reads, each a JSON POST with the player's Supabase access token as a Bearer header, made
 * the way src/services/GameServerAPI.ts makes every engine call (same base URL rule, same token source):
 *
 *   POST /hud/table   { tableId }           -> PlayerHudTablePacket   the seat plates
 *   POST /hud/player  { tableId, userId }   -> PlayerHudPlayerPacket  one opponent in depth
 *   POST /hud/me      { format, family? }   -> PlayerHudPlayerPacket  the viewer's own numbers (free)
 *
 * GameServerAPI's own `engineFetch` is private to that module and files every non-2xx answer as a client
 * error. The HUD route answers 404 for everyone while the engine option `playerVipHud` is off, which is
 * the normal state until the owner turns it on, so this reader keeps its own small transport: a 404 is the
 * quiet answer "the HUD is not available" and is never reported, toasted or retried.
 *
 * Three outcomes, never folded together (CLAUDE.md 10.86):
 *   'ok'           the engine answered with a well-formed packet
 *   'unavailable'  the engine says the feature is not there (404), or nobody is signed in
 *   'unknown'      the answer could not be read (network, timeout, another status, a malformed body)
 * Nothing renders on either of the last two.
 *
 * LOAD. The table store below asks at most once per table per trigger (a seat change, a new hand), never
 * on a timer, never over a realtime subscription, and never closer together than
 * PLAYER_HUD_MIN_REQUEST_GAP_MS. After a 404 it stops asking for that table (one minute, doubling to ten
 * while the answer stays 404), so an engine with the option off is not asked once per hand.
 *
 * ENTITLEMENT is decided by the engine. `playerHudRenders` is presentation only: it reads the access the
 * engine sent and nothing else.
 */
import {
  PLAYER_HUD_PACKET_VERSION,
  type PlayerHudAccess,
  type PlayerHudFormat,
  type PlayerHudPlayerPacket,
  type PlayerHudTablePacket,
} from './playerHudTypes';

export type PlayerHudResult<T> =
  | { status: 'ok'; packet: T }
  | { status: 'unavailable' }
  | { status: 'unknown' };

export interface PlayerHudDeps {
  fetchImpl?: typeof fetch;
  getToken?: () => Promise<string | null>;
  baseUrl?: string;
  timeoutMs?: number;
  now?: () => number;
}

export const PLAYER_HUD_TIMEOUT_MS = 8_000;
/** Two table reads for one table are never closer together than this. */
export const PLAYER_HUD_MIN_REQUEST_GAP_MS = 3_000;
/** After a table read answers 404, that table is not asked again for this long, doubling to the ceiling. */
export const PLAYER_HUD_UNAVAILABLE_FIRST_BACKOFF_MS = 60_000;
export const PLAYER_HUD_UNAVAILABLE_BACKOFF_MS = 10 * 60_000;

/** The one presentation gate: HUD DOM exists only for these two answers. */
export function playerHudRenders(access: PlayerHudAccess | null | undefined): boolean {
  return access === 'vip' || access === 'trial';
}

function engineBaseUrl(): string {
  return (
    import.meta.env.VITE_GAME_SERVER_URL ||
    (import.meta.env.PROD ? 'https://engine.smarter.poker' : 'http://localhost:8080')
  );
}

async function freshToken(): Promise<string | null> {
  // Lazy, as GameServerAPI imports it: the token module stays out of first paint.
  const { getFreshAccessToken } = await import('../../lib/authToken');
  return getFreshAccessToken();
}

const ACCESS: readonly string[] = ['vip', 'trial', 'locked'];

function isStat(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const stat = value as Record<string, unknown>;
  return (
    typeof stat.id === 'string' &&
    typeof stat.label === 'string' &&
    (stat.pct === null || typeof stat.pct === 'number') &&
    typeof stat.n === 'number' &&
    (stat.mid === undefined || stat.mid === null || typeof stat.mid === 'number')
  );
}

export function isPlayerHudTablePacket(value: unknown): value is PlayerHudTablePacket {
  if (!value || typeof value !== 'object') return false;
  const packet = value as Partial<PlayerHudTablePacket>;
  if (
    packet.v !== PLAYER_HUD_PACKET_VERSION ||
    typeof packet.tableId !== 'string' ||
    typeof packet.family !== 'string' ||
    typeof packet.format !== 'string' ||
    !ACCESS.includes(packet.access as string) ||
    !packet.seats ||
    typeof packet.seats !== 'object' ||
    Array.isArray(packet.seats)
  ) {
    return false;
  }
  return Object.values(packet.seats).every(
    (seat) =>
      !!seat &&
      typeof seat.hands === 'number' &&
      typeof seat.confidence === 'number' &&
      Array.isArray(seat.plate) &&
      seat.plate.every(isStat)
  );
}

export function isPlayerHudPlayerPacket(value: unknown): value is PlayerHudPlayerPacket {
  if (!value || typeof value !== 'object') return false;
  const packet = value as Partial<PlayerHudPlayerPacket>;
  return (
    packet.v === PLAYER_HUD_PACKET_VERSION &&
    typeof packet.family === 'string' &&
    typeof packet.format === 'string' &&
    ACCESS.includes(packet.access as string) &&
    typeof packet.hands === 'number' &&
    typeof packet.confidence === 'number' &&
    Array.isArray(packet.groups) &&
    packet.groups.every(
      (group) =>
        !!group &&
        typeof group.id === 'string' &&
        typeof group.label === 'string' &&
        Array.isArray(group.stats) &&
        group.stats.every(isStat)
    )
  );
}

/* ── availability: a 404 for a table quiets that table's reads for a while ──── */

/**
 * The engine answers 404 for three things it deliberately does not tell apart: the option is off, it does
 * not hold that table (yet), or the named player has left. So a 404 is never taken as "off for good": the
 * table's own reads pause, one minute at first and doubling to ten while the answer stays 404, and the
 * first packet that arrives clears the pause.
 */
const backOff = new Map<string, { until: number; step: number }>();

export function playerHudIsBackedOff(tableId: string, now: number = Date.now()): boolean {
  return now < (backOff.get(tableId)?.until ?? 0);
}

export function clearPlayerHudBackoff(tableId: string | null | undefined): void {
  if (tableId) backOff.delete(tableId);
}

function noteTableAnswer(tableId: string, found: boolean, now: number): void {
  if (found) {
    backOff.delete(tableId);
    return;
  }
  const step = Math.min(
    (backOff.get(tableId)?.step ?? PLAYER_HUD_UNAVAILABLE_FIRST_BACKOFF_MS / 2) * 2,
    PLAYER_HUD_UNAVAILABLE_BACKOFF_MS
  );
  backOff.set(tableId, { until: now + step, step });
}

/** The engine's 403 bodies that mean this viewer has no HUD at this table (not a fault). */
export const PLAYER_HUD_NO_TABLE_403 = [
  'Only Seated Players Can See This',
  'HUD Is Off At This Table',
] as const;

/** Between Lightning hands the pool answers 404 with this transient phrase: never back off the pool session. */
export const PLAYER_HUD_TABLE_NOT_READY_404 = 'Table Not Ready';

/** A 400 is the engine refusing the body (in practice a plate choice it will not serve). */
type PostResult<T> = PlayerHudResult<T> | { status: 'refused' };

async function post<T>(
  path: string,
  body: Record<string, unknown>,
  accept: (value: unknown) => value is T,
  deps: PlayerHudDeps
): Promise<PostResult<T>> {
  const doFetch = deps.fetchImpl ?? fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await (deps.getToken ?? freshToken)();
    if (!token) return { status: 'unavailable' };
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? PLAYER_HUD_TIMEOUT_MS);
    const response = await doFetch(`${deps.baseUrl ?? engineBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (response.status === 404) {
      const text = await response.text().catch(() => '');
      return text.includes(PLAYER_HUD_TABLE_NOT_READY_404)
        ? { status: 'unknown' }
        : { status: 'unavailable' };
    }
    if (response.status === 403) {
      // Two refusals mean "no HUD for this viewer at this table": quiet, never a toast. Any other 403
      // is a could-not-tell.
      const text = await response.text().catch(() => '');
      return PLAYER_HUD_NO_TABLE_403.some((phrase) => text.includes(phrase))
        ? { status: 'unavailable' }
        : { status: 'unknown' };
    }
    if (response.status === 400) return { status: 'refused' };
    if (!response.ok) return { status: 'unknown' };
    const parsed: unknown = await response.json().catch(() => null);
    return accept(parsed) ? { status: 'ok', packet: parsed } : { status: 'unknown' };
  } catch {
    return { status: 'unknown' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface PlayerHudTableRequest {
  /** The viewer's chosen plate statistics, already checked against PLAYER_HUD_PLATE_ALLOWED. */
  plate?: string[];
  /** Called once when the engine refuses the plate choice (400), before the retry with the default. */
  onPlateRefused?: () => void;
}

export async function fetchPlayerHudTable(
  tableId: string,
  deps: PlayerHudDeps = {},
  request: PlayerHudTableRequest = {}
): Promise<PlayerHudResult<PlayerHudTablePacket>> {
  const now = deps.now ?? Date.now;
  if (playerHudIsBackedOff(tableId, now())) return { status: 'unavailable' };
  const plate = request.plate?.length ? request.plate : undefined;
  let result = await post(
    '/hud/table',
    plate ? { tableId, plate } : { tableId },
    isPlayerHudTablePacket,
    deps
  );
  if (result.status === 'refused' && plate) {
    // A stale or refused choice never costs the viewer the HUD: forget it and ask once for the default.
    request.onPlateRefused?.();
    result = await post('/hud/table', { tableId }, isPlayerHudTablePacket, deps);
  }
  if (result.status === 'refused') return { status: 'unknown' };
  if (result.status !== 'unknown') noteTableAnswer(tableId, result.status === 'ok', now());
  return result;
}

export function fetchPlayerHudPlayer(
  tableId: string,
  userId: string,
  deps: PlayerHudDeps = {}
): Promise<PlayerHudResult<PlayerHudPlayerPacket>> {
  return post('/hud/player', { tableId, userId }, isPlayerHudPlayerPacket, deps).then(settled);
}

/** A 400 on a read with no choice in it is a could-not-tell. */
function settled<T>(result: PostResult<T>): PlayerHudResult<T> {
  return result.status === 'refused' ? { status: 'unknown' } : result;
}

export function fetchPlayerHudMe(
  request: { format: PlayerHudFormat; family?: string },
  deps: PlayerHudDeps = {}
): Promise<PlayerHudResult<PlayerHudPlayerPacket>> {
  return post(
    '/hud/me',
    request.family
      ? { format: request.format, family: request.family }
      : { format: request.format },
    isPlayerHudPlayerPacket,
    deps
  ).then(settled);
}

/* ── the table store: one packet per viewer per table, in memory only ──────── */

export type PlayerHudTableStatus = 'idle' | 'loading' | 'ok' | 'unavailable' | 'unknown';

export interface PlayerHudTableState {
  status: PlayerHudTableStatus;
  /** The last packet the engine sent for this viewer at this table; null until one arrives. */
  packet: PlayerHudTablePacket | null;
}

const IDLE: PlayerHudTableState = Object.freeze({ status: 'idle', packet: null });

interface TableEntry {
  state: PlayerHudTableState;
  listeners: Set<() => void>;
  inFlight: boolean;
  lastStartedAt: number;
  trailing: ReturnType<typeof setTimeout> | null;
}

const tables = new Map<string, TableEntry>();
const players = new Map<string, PlayerHudPlayerPacket>();
const own = new Map<string, PlayerHudPlayerPacket>();
let storeDeps: PlayerHudDeps = {};

const tableKey = (viewerId: string, tableId: string) => `${viewerId}:${tableId}`;

function entryFor(key: string): TableEntry {
  let entry = tables.get(key);
  if (!entry) {
    entry = {
      state: IDLE,
      listeners: new Set(),
      inFlight: false,
      lastStartedAt: 0,
      trailing: null,
    };
    tables.set(key, entry);
  }
  return entry;
}

function publish(entry: TableEntry, state: PlayerHudTableState): void {
  entry.state = state;
  for (const listener of [...entry.listeners]) listener();
}

export function readPlayerHudTable(
  viewerId: string | null,
  tableId: string | null
): PlayerHudTableState {
  if (!viewerId || !tableId) return IDLE;
  return tables.get(tableKey(viewerId, tableId))?.state ?? IDLE;
}

export function subscribePlayerHudTable(
  viewerId: string | null,
  tableId: string | null,
  listener: () => void
): () => void {
  if (!viewerId || !tableId) return () => undefined;
  const entry = entryFor(tableKey(viewerId, tableId));
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0 && entry.trailing !== null) {
      clearTimeout(entry.trailing);
      entry.trailing = null;
    }
  };
}

/**
 * Ask the engine for this table's plates. Safe to call on every trigger: a call while one is in flight,
 * or inside the minimum gap, becomes ONE trailing request, never a queue.
 */
export function requestPlayerHudTable(viewerId: string | null, tableId: string | null): void {
  if (!viewerId || !tableId) return;
  const now = storeDeps.now ?? Date.now;
  const key = tableKey(viewerId, tableId);
  const entry = entryFor(key);
  if (playerHudIsBackedOff(tableId, now())) {
    if (entry.state.status !== 'unavailable')
      publish(entry, { status: 'unavailable', packet: null });
    return;
  }
  const wait = entry.lastStartedAt + PLAYER_HUD_MIN_REQUEST_GAP_MS - now();
  if (entry.inFlight || wait > 0) {
    if (entry.trailing === null) {
      entry.trailing = setTimeout(
        () => {
          entry.trailing = null;
          requestPlayerHudTable(viewerId, tableId);
        },
        Math.max(wait, 250)
      );
    }
    return;
  }
  entry.inFlight = true;
  entry.lastStartedAt = now();
  if (entry.state.status === 'idle') publish(entry, { status: 'loading', packet: null });
  // The plate choice needs the table's game, which the first packet names; until then, the default.
  const known = entry.state.packet;
  const wasFirstPacket = known === null;
  const group = known ? playerHudPlateGroup(known.format) : null;
  const plate = known ? playerHudPlatePayload(known.family, known.format) : undefined;
  void fetchPlayerHudTable(tableId, storeDeps, {
    plate,
    onPlateRefused: () => {
      if (group) writePlayerHudPlateChoice(group, []);
    },
  }).then((result) => {
    entry.inFlight = false;
    if (tables.get(key) !== entry) return; // the store was reset while this was in flight
    if (result.status === 'ok') {
      // A new table packet means a hand ended or a seat changed: the in-depth packets are stale.
      for (const cached of [...players.keys()]) {
        if (cached.startsWith(`${key}:`)) players.delete(cached);
      }
      publish(entry, { status: 'ok', packet: result.packet });
      if (
        wasFirstPacket &&
        (playerHudPlatePayload(result.packet.family, result.packet.format)?.length ?? 0) > 0
      ) {
        refreshPlayerHudTable(viewerId, tableId);
      }
    } else if (result.status === 'unavailable') {
      publish(entry, { status: 'unavailable', packet: null });
    } else {
      // Could not tell: keep whatever the last good answer drew, and say so in the status.
      publish(entry, { status: 'unknown', packet: entry.state.packet });
    }
  });
}

/** Ask again now (the plate choice changed): the minimum gap is waived once, nothing else is. */
export function refreshPlayerHudTable(viewerId: string | null, tableId: string | null): void {
  if (!viewerId || !tableId) return;
  const entry = tables.get(tableKey(viewerId, tableId));
  if (entry) entry.lastStartedAt = 0;
  requestPlayerHudTable(viewerId, tableId);
}

/** One opponent in depth; cached until the table's next packet. */
export async function loadPlayerHudPlayer(
  viewerId: string,
  tableId: string,
  userId: string
): Promise<PlayerHudResult<PlayerHudPlayerPacket>> {
  const key = `${tableKey(viewerId, tableId)}:${userId}`;
  const held = players.get(key);
  if (held) return { status: 'ok', packet: held };
  const result = await fetchPlayerHudPlayer(tableId, userId, storeDeps);
  if (result.status === 'ok') players.set(key, result.packet);
  return result;
}

/** The viewer's own numbers; cached for the session per format and family. */
export async function loadPlayerHudMe(
  viewerId: string,
  request: { format: PlayerHudFormat; family?: string }
): Promise<PlayerHudResult<PlayerHudPlayerPacket>> {
  const key = `${viewerId}:${request.format}:${request.family ?? ''}`;
  const held = own.get(key);
  if (held) return { status: 'ok', packet: held };
  const result = await fetchPlayerHudMe(request, storeDeps);
  if (result.status === 'ok') own.set(key, result.packet);
  return result;
}

/* ── the one on/off switch ─────────────────────────────────────────────────── */

/**
 * Where the viewer's HUD on/off choice is kept. Its own key on purpose: the retired table setting
 * `showHUD` is forced off by the October 28 law (src/hooks/useTableSettings.ts) and stays forced off.
 * Device-local, like the table settings' own offline cache. Default ON: an entitled viewer sees the
 * plates until they turn them off. It decides nothing about entitlement.
 */
export const PLAYER_HUD_SWITCH_STORAGE_KEY = 'club_arena_smarter_hud_on';

const switchListeners = new Set<() => void>();

export function readPlayerHudSwitch(): boolean {
  try {
    return localStorage.getItem(PLAYER_HUD_SWITCH_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writePlayerHudSwitch(on: boolean): void {
  try {
    localStorage.setItem(PLAYER_HUD_SWITCH_STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* A browser that refuses storage keeps the choice for this page only. */
  }
  for (const listener of [...switchListeners]) listener();
}

export function subscribePlayerHudSwitch(listener: () => void): () => void {
  switchListeners.add(listener);
  return () => {
    switchListeners.delete(listener);
  };
}

/* ── the plate choice: which statistics the seat plates print ─────────────── */

/**
 * The viewer may choose up to four statistics for the seat plates, one choice for cash games and one for
 * tournament formats (tournament, sit and go, spin, satellite). It is kept on this device only and sent
 * with each table read as `plate`; the engine validates it per game family and format and answers 400
 * to a list it will not serve. This allow-list mirrors the engine's, so a stale choice is trimmed here
 * and never causes a 400; if one still does, the choice is forgotten and the default is asked for once.
 * A phone plate prints the first two.
 */
export const PLAYER_HUD_PLATE_STORAGE_KEY = 'club_arena_smarter_hud_plate';
export const PLAYER_HUD_PLATE_MAX = 4;
export type PlayerHudPlateGroup = 'cash' | 'tournament';

const PLATE_FULL_CASH = [
  'vpip',
  'pfr',
  'threeBet',
  'foldTo3Bet',
  'fourBet',
  'open',
  'limp',
  'coldCall',
  'blindFoldToRaise',
  'af',
  'cbetFlop',
  'foldToCbetFlop',
  'wtsd',
  'wsd',
] as const;
const PLATE_SHORT_CASH = ['vpip', 'pfr', 'threeBet', 'foldTo3Bet'] as const;
const PLATE_SHORT_STACK = ['shove', 'callShove', 'restealShove', 'foldBbToRaise'] as const;
const PLATE_FULL_FAMILIES = new Set(['plo4', 'plo5', 'nlh']);
const PLATE_SHORT_FAMILIES = new Set(['plo6', 'plo8', 'flh', 'flo8', 'pineapple', 'short_deck']);

export function playerHudPlateGroup(format: PlayerHudFormat): PlayerHudPlateGroup {
  return format === 'cash' ? 'cash' : 'tournament';
}

/** The statistics the engine will put on a plate for this game; empty for a game it has no list for. */
export function playerHudPlateAllowed(family: string, format: PlayerHudFormat): string[] {
  const base = PLATE_FULL_FAMILIES.has(family)
    ? PLATE_FULL_CASH
    : PLATE_SHORT_FAMILIES.has(family)
      ? PLATE_SHORT_CASH
      : null;
  if (!base) return [];
  return playerHudPlateGroup(format) === 'tournament' ? [...base, ...PLATE_SHORT_STACK] : [...base];
}

const plateListeners = new Set<() => void>();

function readPlateStore(): Partial<Record<PlayerHudPlateGroup, string[]>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PLAYER_HUD_PLATE_STORAGE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

/** The stored choice for a group: distinct strings, at most four, in the order picked. */
export function readPlayerHudPlateChoice(group: PlayerHudPlateGroup): string[] {
  const list = readPlateStore()[group];
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((id): id is string => typeof id === 'string'))].slice(
    0,
    PLAYER_HUD_PLATE_MAX
  );
}

/** Store a group's choice; an empty list means the default plate. */
export function writePlayerHudPlateChoice(group: PlayerHudPlateGroup, ids: string[]): void {
  const store = readPlateStore();
  const clean = [...new Set(ids)].slice(0, PLAYER_HUD_PLATE_MAX);
  if (clean.length) store[group] = clean;
  else delete store[group];
  try {
    if (Object.keys(store).length)
      localStorage.setItem(PLAYER_HUD_PLATE_STORAGE_KEY, JSON.stringify(store));
    else localStorage.removeItem(PLAYER_HUD_PLATE_STORAGE_KEY);
  } catch {
    /* A browser that refuses storage keeps the default plate. */
  }
  for (const listener of [...plateListeners]) listener();
}

export function subscribePlayerHudPlateChoice(listener: () => void): () => void {
  plateListeners.add(listener);
  return () => {
    plateListeners.delete(listener);
  };
}

/** What a table read sends as `plate`: the stored choice trimmed to this game's list; none for the default. */
export function playerHudPlatePayload(
  family: string,
  format: PlayerHudFormat
): string[] | undefined {
  const allowed = new Set(playerHudPlateAllowed(family, format));
  const ids = readPlayerHudPlateChoice(playerHudPlateGroup(format)).filter((id) => allowed.has(id));
  return ids.length ? ids : undefined;
}

/* ── the one-time hint ─────────────────────────────────────────────────────── */

/**
 * "Tap A Player's Numbers For More" is shown once per device, the first time an entitled viewer sees
 * plates, and never again. This key records that it has been shown. It decides nothing else.
 */
export const PLAYER_HUD_HINT_STORAGE_KEY = 'club_arena_smarter_hud_hint_seen';

/** True when this device has not shown the hint yet. A browser that refuses storage never shows it. */
export function playerHudHintIsDue(): boolean {
  try {
    return localStorage.getItem(PLAYER_HUD_HINT_STORAGE_KEY) !== '1';
  } catch {
    return false;
  }
}

export function markPlayerHudHintShown(): void {
  try {
    localStorage.setItem(PLAYER_HUD_HINT_STORAGE_KEY, '1');
  } catch {
    /* Nothing to record it in: playerHudHintIsDue already answers false there. */
  }
}

/** Test seam: forget every packet, timer and back-off, and optionally stand in the transport. */
export function __resetPlayerHudForTests(deps: PlayerHudDeps = {}): void {
  for (const entry of tables.values()) {
    if (entry.trailing !== null) clearTimeout(entry.trailing);
  }
  tables.clear();
  players.clear();
  own.clear();
  backOff.clear();
  storeDeps = deps;
}
