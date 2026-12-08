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
import { hudSeatBoxFor, hudSeatBoxIdsFrom } from './hudSeatBox';
import { __resetHudStreamHiddenForTests } from './hudStreamerHide';
import {
  PLAYER_HUD_PACKET_VERSION,
  type PlayerHudAccess,
  type PlayerHudFormat,
  type PlayerHudOpponentScope,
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

function hasSharedHandScope(packet: PlayerHudOpponentScope, expectedViewer?: string): boolean {
  return (
    packet.opponentSampleScope === 'shared_dealt_hands' &&
    typeof packet.viewerId === 'string' &&
    packet.viewerId.length > 0 &&
    (expectedViewer === undefined || packet.viewerId === expectedViewer)
  );
}

export interface PlayerHudTableRequest {
  /** Bind the authenticated response to the viewer whose store entry requested it. */
  viewerId?: string;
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
  if (result.status === 'ok') {
    const packet = result.packet;
    const validScope =
      packet.access === 'locked'
        ? Object.keys(packet.seats).length === 0
        : hasSharedHandScope(packet, request.viewerId);
    // An older engine can return a valid lifetime packet. Clear any held numbers immediately.
    if (packet.tableId !== tableId || !validScope) return { status: 'unavailable' };
  }
  if (result.status !== 'unknown') noteTableAnswer(tableId, result.status === 'ok', now());
  return result;
}

export function fetchPlayerHudPlayer(
  tableId: string,
  userId: string,
  deps: PlayerHudDeps = {},
  viewerId?: string
): Promise<PlayerHudResult<PlayerHudPlayerPacket>> {
  return post('/hud/player', { tableId, userId }, isPlayerHudPlayerPacket, deps).then((reply) => {
    const result = settled(reply);
    if (
      result.status === 'ok' &&
      (result.packet.userId !== userId ||
        result.packet.access === 'locked' ||
        !hasSharedHandScope(result.packet, viewerId))
    ) {
      return { status: 'unavailable' };
    }
    return result;
  });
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
  const seatBox = hudSeatBoxFor(viewerId);
  const plate = known ? playerHudTablePlate(viewerId, known.family, known.format) : undefined;
  void fetchPlayerHudTable(tableId, storeDeps, {
    viewerId,
    plate,
    onPlateRefused: () => {
      // The seat box's six are not the viewer's saved choice: an engine that refuses them (one released before
      // 2026-12-07) costs this read the box's extra numbers, never the viewer's own plate choice.
      if (group && !seatBox) writePlayerHudPlateChoice(group, []);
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
        (playerHudTablePlate(viewerId, result.packet.family, result.packet.format)?.length ?? 0) > 0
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
  const result = await fetchPlayerHudPlayer(tableId, userId, storeDeps, viewerId);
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
 * tournament formats (tournament, sit and go, spin, satellite). It is kept on this device (and, since wave
 * 3, on the signed-in player's account: syncPlayerHudPlatePrefs below) and sent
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

function writePlateStore(store: Partial<Record<PlayerHudPlateGroup, string[]>>): void {
  try {
    if (Object.keys(store).length)
      localStorage.setItem(PLAYER_HUD_PLATE_STORAGE_KEY, JSON.stringify(store));
    else localStorage.removeItem(PLAYER_HUD_PLATE_STORAGE_KEY);
  } catch {
    /* A browser that refuses storage keeps the default plate. */
  }
  for (const listener of [...plateListeners]) listener();
}

/** Store a group's choice; an empty list means the default plate. Saved to the account too (wave 3). */
export function writePlayerHudPlateChoice(group: PlayerHudPlateGroup, ids: string[]): void {
  const store = readPlateStore();
  const clean = [...new Set(ids)].slice(0, PLAYER_HUD_PLATE_MAX);
  if (clean.length) store[group] = clean;
  else delete store[group];
  writePlateStore(store);
  savePlateChoiceToAccount(store);
}

/* ── the plate choice on the account (wave 3, 2026-12-06) ───────────────────── */

/**
 * The choice used to live on this device only. A signed-in player's choice is now also saved to their
 * account (`fn_player_hud_prefs_set`, own row only) and read back once per session on the first table
 * they open (`fn_player_hud_prefs_get`). This device's copy stays as the offline copy and is what every
 * read above uses; when the account copy differs, the ACCOUNT COPY WINS and replaces it. A stale or
 * invalid id in either copy is dropped here and trimmed per game by playerHudPlatePayload, so it falls
 * back to the default plate exactly as before. Every failure is quiet: the device copy keeps working.
 */
export interface PlayerHudPrefsDeps {
  rpc?: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
}

/** Every statistic any game may put on a plate: the outer bound of a saved choice. */
const PLATE_ANY_ID = new Set<string>([...PLATE_FULL_CASH, ...PLATE_SHORT_STACK]);
const PLATE_GROUPS: readonly PlayerHudPlateGroup[] = ['cash', 'tournament'];

/** A saved choice as this client will hold it, or null when it is not a choice at all. */
export function cleanPlayerHudPlateStore(
  value: unknown
): Partial<Record<PlayerHudPlateGroup, string[]>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Partial<Record<PlayerHudPlateGroup, string[]>> = {};
  for (const group of PLATE_GROUPS) {
    const list = (value as Record<string, unknown>)[group];
    if (!Array.isArray(list)) continue;
    const ids = [
      ...new Set(list.filter((id): id is string => typeof id === 'string' && PLATE_ANY_ID.has(id))),
    ].slice(0, PLAYER_HUD_PLATE_MAX);
    if (ids.length) out[group] = ids;
  }
  return out;
}

let prefsDeps: PlayerHudPrefsDeps = {};
/** The signed-in viewer the account copy is read and written for; null means device only. */
let prefsViewer: string | null = null;
const prefsSynced = new Set<string>();

async function prefsRpc(
  fn: string,
  args?: Record<string, unknown>
): Promise<{ data: unknown; error: unknown }> {
  if (prefsDeps.rpc) return prefsDeps.rpc(fn, args);
  const { supabase } = await import('../../lib/supabase');
  const { data, error } = await supabase.rpc(fn, args);
  return { data, error };
}

const sameStore = (
  a: Partial<Record<PlayerHudPlateGroup, string[]>>,
  b: Partial<Record<PlayerHudPlateGroup, string[]>>
) => PLATE_GROUPS.every((group) => (a[group] ?? []).join(',') === (b[group] ?? []).join(','));

function savePlateChoiceToAccount(store: Partial<Record<PlayerHudPlateGroup, string[]>>): void {
  if (!prefsViewer) return;
  void prefsRpc('fn_player_hud_prefs_set', { p_plate_stats: store }).catch(() => undefined);
}

/**
 * Read the signed-in viewer's saved choice once per session and make it this device's choice when it
 * differs. Resolves to what happened: 'account' (the account copy replaced the device copy), 'same',
 * 'device' (the account holds none, so the device copy is saved up to it), or 'unknown' (could not tell;
 * the device copy stands).
 */
export async function syncPlayerHudPlatePrefs(
  viewerId: string | null
): Promise<'account' | 'same' | 'device' | 'unknown' | 'skipped'> {
  prefsViewer = viewerId && viewerId !== 'guest' ? viewerId : null;
  if (!prefsViewer || prefsSynced.has(prefsViewer)) return 'skipped';
  const viewer = prefsViewer;
  prefsSynced.add(viewer);
  try {
    const { data, error } = await prefsRpc('fn_player_hud_prefs_get');
    if (error || !data || typeof data !== 'object') throw new Error('unreadable');
    const answer = data as { ok?: unknown; plate_stats?: unknown };
    if (answer.ok !== true) throw new Error('refused');
    if (prefsViewer !== viewer) return 'skipped';
    const device = cleanPlayerHudPlateStore(readPlateStore()) ?? {};
    if (answer.plate_stats === null || answer.plate_stats === undefined) {
      if (Object.keys(device).length) savePlateChoiceToAccount(device);
      return 'device';
    }
    const account = cleanPlayerHudPlateStore(answer.plate_stats);
    if (!account) return 'unknown';
    if (sameStore(account, device)) return 'same';
    writePlateStore(account);
    return 'account';
  } catch {
    // Ask again on the next table: a failed read is not "the account holds nothing".
    prefsSynced.delete(viewer);
    return 'unknown';
  }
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

/**
 * The plate a table read asks for: the seat box's six for a viewer who sees the box (hudSeatBox.ts), the
 * viewer's own saved choice otherwise.
 */
export function playerHudTablePlate(
  viewerId: string | null | undefined,
  family: string,
  format: PlayerHudFormat
): string[] | undefined {
  return hudSeatBoxFor(viewerId)
    ? hudSeatBoxIdsFrom(playerHudPlateAllowed(family, format))
    : playerHudPlatePayload(family, format);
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
  __resetHudStreamHiddenForTests();
  prefsViewer = null;
  prefsSynced.clear();
}

/** Test seam: stand in the account read and write for the plate choice. */
export function __setPlayerHudPrefsDepsForTests(deps: PlayerHudPrefsDeps = {}): void {
  prefsDeps = deps;
  prefsViewer = null;
  prefsSynced.clear();
}
