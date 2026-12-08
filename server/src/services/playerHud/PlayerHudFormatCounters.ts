/**
 * THE SMARTER HUD: THE COUNTER PROFILE (2026-12-03, lane FORMAT-VERSUS).
 *
 * The shape shared by the two additive player-HUD profiles (PlayerHudFormatProfile.ts: one player in one format
 * group; PlayerHudVersusProfile.ts: one opponent against one viewer). A profile is a small bag of plain integer
 * counters, each `[opportunities, hits]`, with the bookkeeping that makes a hand count exactly once:
 *
 *   hands  hands applied
 *   wm     time of the newest applied hand (epoch ms); -1 before the first
 *   ids    the last PLAYER_HUD_RECENT_IDS applied hand ids (their last 12 hex digits), newest last: a hand whose id
 *          is listed is refused, so a replayed or retried hand changes nothing
 *   c      the counters, sparse (an absent key is [0, 0])
 *   sv     the last PLAYER_HUD_SAVE_TOKENS save tokens written into the stored row (PlayerHudFormatStore.ts): how a
 *          writer whose save had an unknown outcome learns, from the stored row itself, whether it landed
 *
 * Counters are integers and only ever added, so two profiles add and subtract exactly: the store keeps what it has
 * not saved yet as a profile of the same shape (a delta) and merges it onto whatever row the database holds.
 *
 * Nothing in this file knows what kind of player a counter belongs to: there is one formula for every seat, and no
 * input that could select another.
 */
export const PLAYER_HUD_COUNTER_VERSION = 1 as const;
/** the bounded ring of recent hand ids (the same length the lifetime profile keeps) */
export const PLAYER_HUD_RECENT_IDS = 128;
export const PLAYER_HUD_SAVE_TOKENS = 8;

/** [opportunities, hits] */
export type PlayerHudCount = [number, number];

export interface PlayerHudCounters {
  v: typeof PLAYER_HUD_COUNTER_VERSION;
  hands: number;
  wm: number;
  ids: string[];
  c: Record<string, PlayerHudCount>;
  sv?: string[];
}

/** One row a reader can turn into a PlayerHudStat (PlayerHudContract.ts): raw lifetime counts, never a rate. */
export interface PlayerHudCountRow {
  /** stable id, e.g. 'vpip', 'openShove.b10', 'vs.threeBet' */
  id: string;
  /** short label for the plate or the sheet */
  label: string;
  /** opportunities */
  n: number;
  /** times it happened; always 0 <= hits <= n */
  hits: number;
}

/** The id key the ring keeps: the last 12 hex digits of the hand id (48 random bits of a v4 uuid). */
export const playerHudHandKey = (id: string): string =>
  id.replace(/-/g, '').slice(-12).toLowerCase();

export function emptyPlayerHudCounters(): PlayerHudCounters {
  return { v: PLAYER_HUD_COUNTER_VERSION, hands: 0, wm: -1, ids: [], c: {} };
}

/** Add one observation to a counter map. */
export function bumpPlayerHudCount(
  into: Map<string, PlayerHudCount>,
  key: string,
  hit: boolean,
  opportunities = 1,
  hits = hit ? 1 : 0
): void {
  const c = into.get(key);
  if (c) {
    c[0] += opportunities;
    c[1] += hits;
  } else into.set(key, [opportunities, hits]);
}

/** Has this hand already been applied to the profile? */
export function playerHudHandSeen(p: PlayerHudCounters, handId: string): boolean {
  return p.ids.includes(playerHudHandKey(handId));
}

/**
 * Apply one hand's counters to a profile, once: refused (false, nothing changed) when the hand id is in the ring.
 */
export function applyPlayerHudCounts(
  p: PlayerHudCounters,
  handId: string,
  at: number,
  counts: ReadonlyMap<string, PlayerHudCount>
): boolean {
  const key = playerHudHandKey(handId);
  if (p.ids.includes(key)) return false;
  p.hands += 1;
  if (at > p.wm) p.wm = at;
  p.ids.push(key);
  if (p.ids.length > PLAYER_HUD_RECENT_IDS) p.ids.splice(0, p.ids.length - PLAYER_HUD_RECENT_IDS);
  addPlayerHudCountValues(p, counts);
  return true;
}

export function addPlayerHudCountValues(
  p: PlayerHudCounters,
  counts: ReadonlyMap<string, PlayerHudCount>
): void {
  for (const [k, [n, h]] of counts) {
    if (n <= 0) continue;
    const c = p.c[k];
    if (c) {
      c[0] += n;
      c[1] += h;
    } else p.c[k] = [n, h];
  }
}

/** into += delta (counters, hands, the newest time, the id ring). `delta` is not changed. */
export function addPlayerHudCounters(into: PlayerHudCounters, delta: PlayerHudCounters): void {
  into.hands += delta.hands;
  if (delta.wm > into.wm) into.wm = delta.wm;
  for (const id of delta.ids) if (!into.ids.includes(id)) into.ids.push(id);
  if (into.ids.length > PLAYER_HUD_RECENT_IDS)
    into.ids.splice(0, into.ids.length - PLAYER_HUD_RECENT_IDS);
  for (const [k, [n, h]] of Object.entries(delta.c)) {
    const c = into.c[k];
    if (c) {
      c[0] += n;
      c[1] += h;
    } else into.c[k] = [n, h];
  }
}

/**
 * into -= delta, exactly (the store removes what a save carried from what is still unsaved). A counter that reaches
 * zero is dropped; nothing goes below zero.
 */
export function subtractPlayerHudCounters(into: PlayerHudCounters, delta: PlayerHudCounters): void {
  into.hands = Math.max(0, into.hands - delta.hands);
  if (delta.ids.length) {
    const gone = new Set(delta.ids);
    into.ids = into.ids.filter((id) => !gone.has(id));
  }
  for (const [k, [n, h]] of Object.entries(delta.c)) {
    const c = into.c[k];
    if (!c) continue;
    c[0] = Math.max(0, c[0] - n);
    c[1] = Math.max(0, Math.min(c[0], c[1] - h));
    if (c[0] === 0) delete into.c[k];
  }
}

/** Nothing counted (a delta with no hands and no counters has nothing to save). */
export function playerHudCountersEmpty(p: PlayerHudCounters): boolean {
  return p.hands === 0 && Object.keys(p.c).length === 0;
}

/** Record a save token on the profile (newest last, at most PLAYER_HUD_SAVE_TOKENS). */
export function notePlayerHudSaveToken(p: PlayerHudCounters, token: string): void {
  const sv = (p.sv ??= []);
  sv.push(token);
  if (sv.length > PLAYER_HUD_SAVE_TOKENS) sv.splice(0, sv.length - PLAYER_HUD_SAVE_TOKENS);
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);

/**
 * Structural validity of the counter part of a stored profile. A row of another version, or with a counter this
 * build does not register (`keys`), is invalid and is never read into memory.
 */
export function validPlayerHudCounters(
  x: unknown,
  keys: ReadonlySet<string>
): x is PlayerHudCounters {
  if (!isObject(x)) return false;
  if (x.v !== PLAYER_HUD_COUNTER_VERSION) return false;
  if (!Number.isSafeInteger(x.hands) || (x.hands as number) < 0) return false;
  if (typeof x.wm !== 'number' || !Number.isFinite(x.wm)) return false;
  if (!Array.isArray(x.ids) || x.ids.length > PLAYER_HUD_RECENT_IDS) return false;
  if (x.ids.some((i) => typeof i !== 'string')) return false;
  if (x.sv !== undefined && (!Array.isArray(x.sv) || x.sv.some((t) => typeof t !== 'string')))
    return false;
  if (!isObject(x.c)) return false;
  for (const [k, v] of Object.entries(x.c)) {
    if (!keys.has(k)) return false;
    if (!Array.isArray(v) || v.length !== 2) return false;
    if (!Number.isSafeInteger(v[0]) || !Number.isSafeInteger(v[1])) return false;
    if (v[0] < 0 || v[1] < 0 || v[1] > v[0]) return false;
  }
  return true;
}

/** A counter as a row, [0, 0] when absent. */
export function playerHudCountRow(
  p: PlayerHudCounters,
  key: string,
  id: string,
  label: string
): PlayerHudCountRow {
  const c = p.c[key];
  return { id, label, n: c ? c[0] : 0, hits: c ? c[1] : 0 };
}
