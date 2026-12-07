/**
 * THE SMARTER HUD: BY POSITION AND TODAY (2026-12-06, wave 3 lane D).
 *
 * Two more additive counter profiles, built exactly the way the format and versus profiles are
 * (PlayerHudFormatCounters.ts: a small bag of integer counters [opportunities, hits], a bounded ring of hand ids so a
 * hand counts once, and nothing that knows what kind of player a counter belongs to). They change nothing in the
 * lifetime profile (services/OpponentHudStore.ts), nothing in the format or versus profiles, and nothing here is an
 * input to any decision.
 *
 *   position  one profile per player and game family: VPIP, PFR and 3-Bet for each of six position groups.
 *   today     one profile per player and game family: VPIP, PFR, 3-Bet and Went To Showdown, and the hands, of the
 *             current America/Chicago calendar day. The day is stored on the profile (`day`, 'YYYY-MM-DD'); a hand
 *             of a later day starts the profile again from nothing, so there is ONE row per player and family,
 *             never one per day.
 *
 * THE SIX POSITION GROUPS. From the public hand record only: the button, the dealt seats and who posted the blinds.
 * The seats are taken in the order they act preflop: the seat after the button first, the button last.
 *   heads-up       the button is BTN, the other seat BB (the button posts the small blind, the lifetime profile's rule)
 *   three or more  BTN the button; SB the seat that posted the small blind (else the first seat after the button);
 *                  BB the seat that posted the big blind (else the second); of the r seats left, in acting order,
 *                  the last is CO, and of the r - 1 before it the later floor((r - 1) / 2) are MP and the rest EP.
 *   So six-max is EP, MP, CO, BTN, SB, BB; nine-handed is EP x3, MP x2, CO, BTN, SB, BB; a short-handed table loses
 *   MP first and then EP. A hand with no recorded button (or a button that is not a dealt seat) gives no position
 *   counts at all; its hand is still counted in `hands`.
 *
 * THE STATISTICS are the base statistics the format profile already reads (the lifetime extraction's 'pf.vpip',
 * 'pf.pfr', 'pf.3bet' and, for today, 'sd.wtsd'), so a player's six positions sum to his VPIP, PFR and 3-Bet of the
 * same hands. A format-only family (PlayerHudGames.ts) has the three preflop statistics and no showdown one.
 *
 * Counter keys: position `<stat>@<EP|MP|CO|BTN|SB|BB>` for vpip, pfr, threeBet; today `vpip`, `pfr`, `threeBet`,
 * `wtsd`. A stored profile with any other key is invalid and is never read.
 *
 * ONE FORMULA FOR EVERY SEAT. No input here says who a player is.
 */
import {
  extractHandDeltas,
  isHudFamily,
  type HudHandDelta,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { isPlayerHudFamily, type PlayerHudFamily } from './PlayerHudFamilies.js';
import { playerHudPreflopDeltas, type PlayerHudHandRecord } from './PlayerHudGames.js';
import {
  applyPlayerHudCounts,
  bumpPlayerHudCount,
  emptyPlayerHudCounters,
  playerHudCountRow,
  validPlayerHudCounters,
  type PlayerHudCount,
  type PlayerHudCountRow,
  type PlayerHudCounters,
} from './PlayerHudFormatCounters.js';

export const PLAYER_HUD_POSITIONS = ['EP', 'MP', 'CO', 'BTN', 'SB', 'BB'] as const;
export type PlayerHudPositionId = (typeof PLAYER_HUD_POSITIONS)[number];
export const PLAYER_HUD_POSITION_LABELS: Readonly<Record<PlayerHudPositionId, string>> =
  Object.freeze({
    EP: 'Early',
    MP: 'Middle',
    CO: 'Cutoff',
    BTN: 'Button',
    SB: 'Small Blind',
    BB: 'Big Blind',
  });

/** counter id -> [the lifetime extraction's statistic it is read from, its label] */
export const PLAYER_HUD_POSITION_STATS = ['vpip', 'pfr', 'threeBet'] as const;
export const PLAYER_HUD_TODAY_STATS = ['vpip', 'pfr', 'threeBet', 'wtsd'] as const;
export type PlayerHudTodayStat = (typeof PLAYER_HUD_TODAY_STATS)[number];
const SOURCE: Readonly<Record<PlayerHudTodayStat, string>> = Object.freeze({
  vpip: 'pf.vpip',
  pfr: 'pf.pfr',
  threeBet: 'pf.3bet',
  wtsd: 'sd.wtsd',
});
export const PLAYER_HUD_TODAY_LABELS: Readonly<Record<PlayerHudTodayStat, string>> = Object.freeze({
  vpip: 'VPIP',
  pfr: 'PFR',
  threeBet: '3-Bet',
  wtsd: 'WTSD',
});

export const PLAYER_HUD_POSITION_KEYS: readonly string[] = Object.freeze(
  PLAYER_HUD_POSITION_STATS.flatMap((s) => PLAYER_HUD_POSITIONS.map((p) => `${s}@${p}`))
);
const POSITION_KEY_SET: ReadonlySet<string> = new Set(PLAYER_HUD_POSITION_KEYS);
const TODAY_KEY_SET: ReadonlySet<string> = new Set(PLAYER_HUD_TODAY_STATS);

// ---------------------------------------------------------------------------------------------------------------
// The Chicago calendar day
// ---------------------------------------------------------------------------------------------------------------

export const PLAYER_HUD_TODAY_ZONE = 'America/Chicago';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: PLAYER_HUD_TODAY_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
/** the last minute asked for and its day: one formatting per minute, not one per hand */
let memoMinute = Number.NaN;
let memoDay = '';

/** The America/Chicago calendar day of an epoch-ms instant, 'YYYY-MM-DD' (daylight saving follows the zone rules). */
export function playerHudChicagoDay(ms: number): string {
  const minute = Math.floor(ms / 60_000);
  if (minute !== memoMinute) {
    const parts = DAY_FORMAT.formatToParts(new Date(minute * 60_000));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    memoDay = `${get('year')}-${get('month')}-${get('day')}`;
    memoMinute = minute;
  }
  return memoDay;
}

// ---------------------------------------------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------------------------------------------

export interface PlayerHudPositionProfile extends PlayerHudCounters {
  kind: 'position';
  user: string;
  family: PlayerHudFamily;
}
export interface PlayerHudTodayProfile extends PlayerHudCounters {
  kind: 'today';
  user: string;
  family: PlayerHudFamily;
  /** the America/Chicago day every hand in it was played on */
  day: string;
}

export const playerHudPositionKey = (family: PlayerHudFamily, user: string): string =>
  `position|${family}|${user}`;
export const playerHudTodayKey = (family: PlayerHudFamily, user: string): string =>
  `today|${family}|${user}`;

export function emptyPlayerHudPositionProfile(
  user: string,
  family: PlayerHudFamily
): PlayerHudPositionProfile {
  return { ...emptyPlayerHudCounters(), kind: 'position', user, family };
}
export function emptyPlayerHudTodayProfile(
  user: string,
  family: PlayerHudFamily,
  day: string
): PlayerHudTodayProfile {
  return { ...emptyPlayerHudCounters(), kind: 'today', user, family, day };
}

export function validPlayerHudPositionProfile(x: unknown): x is PlayerHudPositionProfile {
  const p = x as Partial<PlayerHudPositionProfile> | null;
  if (!p || typeof p !== 'object' || p.kind !== 'position') return false;
  if (typeof p.user !== 'string' || !p.user || !isPlayerHudFamily(p.family)) return false;
  return validPlayerHudCounters(p, POSITION_KEY_SET);
}
export function validPlayerHudTodayProfile(x: unknown): x is PlayerHudTodayProfile {
  const p = x as Partial<PlayerHudTodayProfile> | null;
  if (!p || typeof p !== 'object' || p.kind !== 'today') return false;
  if (typeof p.user !== 'string' || !p.user || !isPlayerHudFamily(p.family)) return false;
  if (typeof p.day !== 'string' || !DAY.test(p.day)) return false;
  return validPlayerHudCounters(p, TODAY_KEY_SET);
}

// ---------------------------------------------------------------------------------------------------------------
// Per-hand extraction
// ---------------------------------------------------------------------------------------------------------------

/** Each dealt player's position group (see the header); empty when the hand has no usable button. */
export function playerHudPositionsOf(rec: PlayerHudHandRecord): Map<string, PlayerHudPositionId> {
  const out = new Map<string, PlayerHudPositionId>();
  const seats = [...new Set(rec.seats.map((s) => s.seat))].sort((a, b) => a - b);
  const button = rec.button;
  if (seats.length < 2 || button === null || !seats.includes(button)) return out;
  const after = seats.findIndex((s) => s > button);
  const start = after < 0 ? 0 : after;
  // acting order preflop: the seat after the button first, the button last
  const order = [...seats.slice(start), ...seats.slice(0, start)];
  const bySeat = new Map<number, PlayerHudPositionId>();
  if (order.length === 2) {
    bySeat.set(button, 'BTN');
    for (const s of order) if (s !== button) bySeat.set(s, 'BB');
  } else {
    const posted = (word: string) =>
      rec.actions.find((a) => a.stage === 'preflop' && a.action === word && !a.dead)?.seat;
    const sbPost = posted('sb');
    const bbPost = posted('bb');
    const sb =
      sbPost !== undefined && sbPost !== button && seats.includes(sbPost) ? sbPost : order[0];
    let bb =
      bbPost !== undefined && bbPost !== button && bbPost !== sb && seats.includes(bbPost)
        ? bbPost
        : order[1];
    if (bb === sb) bb = order.find((s) => s !== sb && s !== button) ?? bb;
    bySeat.set(button, 'BTN');
    bySeat.set(sb, 'SB');
    bySeat.set(bb, 'BB');
    const rest = order.filter((s) => s !== button && s !== sb && s !== bb);
    if (rest.length) {
      bySeat.set(rest[rest.length - 1], 'CO');
      const before = rest.slice(0, -1);
      const mp = Math.floor(before.length / 2);
      before.forEach((s, i) => bySeat.set(s, i < before.length - mp ? 'EP' : 'MP'));
    }
  }
  for (const s of rec.seats) {
    const p = bySeat.get(s.seat);
    if (p) out.set(s.userId, p);
  }
  return out;
}

/** The base deltas of a hand: the caller's when it has them, otherwise this family's own extraction. */
function baseDeltas(
  rec: PlayerHudHandRecord,
  hand?: readonly HudHandDelta[]
): readonly HudHandDelta[] {
  return (
    hand ??
    (isHudFamily(rec.family)
      ? extractHandDeltas(rec as HudHandRecord)
      : playerHudPreflopDeltas(rec))
  );
}

export interface PlayerHudPositionTodayCounts {
  position: Map<string, Map<string, PlayerHudCount>>;
  today: Map<string, Map<string, PlayerHudCount>>;
}

/**
 * What one hand adds to each dealt player's position and today profiles. Pure and deterministic. Every dealt player
 * has an entry in both maps, possibly empty (his hand still counts in `hands`).
 */
export function extractPlayerHudPositionTodayCounts(
  rec: PlayerHudHandRecord,
  hand?: readonly HudHandDelta[]
): PlayerHudPositionTodayCounts {
  const position = new Map<string, Map<string, PlayerHudCount>>();
  const today = new Map<string, Map<string, PlayerHudCount>>();
  for (const s of rec.seats) {
    if (!position.has(s.userId)) position.set(s.userId, new Map());
    if (!today.has(s.userId)) today.set(s.userId, new Map());
  }
  const where = playerHudPositionsOf(rec);
  for (const d of baseDeltas(rec, hand)) {
    const t = today.get(d.user);
    const p = position.get(d.user);
    const at = where.get(d.user);
    for (const stat of PLAYER_HUD_TODAY_STATS) {
      const c = d.stats.get(SOURCE[stat]);
      if (!c || !(c[0] > 0)) continue;
      const n = Math.round(c[0]);
      const h = Math.min(n, Math.max(0, Math.round(c[1])));
      if (t) bumpPlayerHudCount(t, stat, h > 0, n, h);
      if (p && at && stat !== 'wtsd') bumpPlayerHudCount(p, `${stat}@${at}`, h > 0, n, h);
    }
  }
  return { position, today };
}

/** Apply one hand to a position profile, once. True when it changed the profile. */
export function applyPlayerHudPositionHand(
  p: PlayerHudPositionProfile,
  rec: PlayerHudHandRecord,
  counts: PlayerHudPositionTodayCounts
): boolean {
  return applyPlayerHudCounts(p, rec.id, rec.at, counts.position.get(p.user) ?? new Map());
}

/** Start a today profile again from nothing, on `day` (its save tokens are kept). */
function startDay(p: PlayerHudTodayProfile, day: string): void {
  p.day = day;
  p.hands = 0;
  p.wm = -1;
  p.ids = [];
  p.c = {};
}

/**
 * Apply one hand of Chicago day `day` to a today profile, once. A hand of an earlier day than the profile's is
 * refused (false); a hand of a later day starts the profile again from nothing on that day first.
 */
export function applyPlayerHudTodayHand(
  p: PlayerHudTodayProfile,
  rec: PlayerHudHandRecord,
  day: string,
  counts: PlayerHudPositionTodayCounts
): boolean {
  if (day < p.day) return false;
  if (day > p.day) startDay(p, day);
  return applyPlayerHudCounts(p, rec.id, rec.at, counts.today.get(p.user) ?? new Map());
}

// ---------------------------------------------------------------------------------------------------------------
// Readers: raw counts, never a rate
// ---------------------------------------------------------------------------------------------------------------

/** A position profile as rows, ids `<stat>@<position>`, every position and statistic present. */
export function playerHudPositionCountRows(p: PlayerHudPositionProfile): PlayerHudCountRow[] {
  const out: PlayerHudCountRow[] = [];
  for (const pos of PLAYER_HUD_POSITIONS)
    for (const stat of PLAYER_HUD_POSITION_STATS)
      out.push(
        playerHudCountRow(p, `${stat}@${pos}`, `${stat}@${pos}`, PLAYER_HUD_TODAY_LABELS[stat])
      );
  return out;
}

export interface PlayerHudTodayRows {
  hands: number;
  rows: PlayerHudCountRow[];
}

/** A today profile as rows for the day `day`: a profile of another day reads as nothing played today. */
export function playerHudTodayCountRows(p: PlayerHudTodayProfile, day: string): PlayerHudTodayRows {
  const current = p.day === day;
  return {
    hands: current ? Math.max(0, Math.round(p.hands)) : 0,
    rows: PLAYER_HUD_TODAY_STATS.map((stat) =>
      current
        ? playerHudCountRow(p, stat, stat, PLAYER_HUD_TODAY_LABELS[stat])
        : { id: stat, label: PLAYER_HUD_TODAY_LABELS[stat], n: 0, hits: 0 }
    ),
  };
}
