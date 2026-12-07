/**
 * OPPONENT RECORD LONG WINDOW (2026-12-01, PLO-OWNER lead-12 lane INFRA): the decision frame, the settings and the
 * durable record's row shape for the long layer of the two per-opponent bet records the Horses read
 * (HorseOmahaBetRead for PLO4/PLO5 cash, HorseHoldemBetRead for NLH cash).
 *
 * WHY. Both records are memory only: at boot each worker rebuilds them from the last EXPLOIT_HYDRATION_WINDOW_HOURS
 * (72) of hands a person was dealt into (HorseExploitHydrator) and learns live hands after that. A person who makes a
 * given bet a few times a month never has an own record in them: the evidence order (own record -> people ->
 * equilibrium) stops at the people cell for him. Measured (lane INFRA, Nov 24-Dec 1, 3,418 Horse decisions facing a
 * person's first bet of a street): 134 a day read an empty own cell in a 72-hour window; a 30-day window fills 44 a
 * day of them (90 days: 46). Reading 30 days at boot instead of 72 hours would be about 580 MB of hand rows per
 * worker per boot (eight workers), so the long layer is kept as the learners' own per-hand INCREMENTS
 * (a few hundred bytes a hand) in a table (horse_own_record_hands), written by the worker that owns each hand and
 * read back by every worker after it is ready.
 *
 * SWITCHES (default = today's behaviour, so flag-off changes nothing):
 *  - horse.opponentRecordWindowDays (runtime setting, default 3 = the 72-hour boot read: nothing is written, loaded
 *    or read). Above 3, each worker writes the increments of the hands it owns and loads the long layer once.
 *  - horse.opponentRecordHalfLifeDays (default 30): the age weight 2^(-age / half-life) of a stored hand.
 *  - omahaOwnRecordReadsLongWindow / holdemOwnRecordReadsLongWindow (decision options, default OFF, read === true):
 *    a decision reads its game's record WITH the long layer (HorseOmahaBetRead.omahaBetReadWithLongWindow). The
 *    omaha one is game-scopable (horse.omahaGameScope.omahaOwnRecordReadsLongWindow).
 * A read made with the long layer states its window (field `window`); one made without states nothing (as before).
 */
import {
  omahaBetReadActiveWindow,
  omahaBetReadLongRowsTaken,
  omahaBetReadLongWindow,
  omahaBetReadWithLongWindow,
  type OmahaBetReadIncrement,
  type OmahaBetReadStoredHand,
} from './HorseOmahaBetRead.js';
import {
  holdemBetReadActiveWindow,
  holdemBetReadLongRowsTaken,
  holdemBetReadLongWindow,
  holdemBetReadWithLongWindow,
  type HoldemBetReadHandIncrements,
  type HoldemBetReadStoredHand,
} from './HorseHoldemBetRead.js';

export const OMAHA_OWN_RECORD_LONG_WINDOW = 'omahaOwnRecordReadsLongWindow';
export const HOLDEM_OWN_RECORD_LONG_WINDOW = 'holdemOwnRecordReadsLongWindow';
export const OPPONENT_RECORD_WINDOW_DAYS_SETTING = 'horse.opponentRecordWindowDays';
export const OPPONENT_RECORD_HALF_LIFE_DAYS_SETTING = 'horse.opponentRecordHalfLifeDays';
/** 3 days = the 72-hour boot read: no long layer (today's behaviour). */
export const OPPONENT_RECORD_WINDOW_DAYS_DEFAULT = 3;
export const OPPONENT_RECORD_WINDOW_DAYS_MAX = 120;
export const OPPONENT_RECORD_HALF_LIFE_DAYS_DEFAULT = 30;
export const OPPONENT_RECORD_HALF_LIFE_DAYS_MAX = 365;

/** The window a decision's options name: the setting's value when it is a long window, else null (no long layer). */
export function opponentRecordWindowOf(opts: {
  opponentRecordWindowDays?: unknown;
  opponentRecordHalfLifeDays?: unknown;
}): { longDays: number; halfLifeDays: number } | null {
  const d = Number(opts?.opponentRecordWindowDays);
  if (!Number.isInteger(d) || d <= OPPONENT_RECORD_WINDOW_DAYS_DEFAULT) return null;
  if (d > OPPONENT_RECORD_WINDOW_DAYS_MAX) return null;
  const hRaw = opts?.opponentRecordHalfLifeDays;
  const h = hRaw === undefined ? OPPONENT_RECORD_HALF_LIFE_DAYS_DEFAULT : Number(hRaw);
  if (!(h > 0) || h > OPPONENT_RECORD_HALF_LIFE_DAYS_MAX) return null;
  return { longDays: d, halfLifeDays: h };
}

/**
 * Whether a decision must be re-entered through the long-window frame: its option on (the omaha one after its game
 * scope) and that record's long layer loaded, and not already inside the frame. Off (every decision today): false.
 */
export function ownRecordLongWindowWanted(omahaOn: boolean, holdemOn: boolean): boolean {
  return (
    (omahaOn && omahaBetReadLongWindow() !== null && omahaBetReadActiveWindow() === null) ||
    (holdemOn && holdemBetReadLongWindow() !== null && holdemBetReadActiveWindow() === null)
  );
}

/** Runs `fn` with each record read through its long layer when its option is on (see ownRecordLongWindowWanted). */
export function withOwnRecordLongWindow<T>(omahaOn: boolean, holdemOn: boolean, fn: () => T): T {
  return omahaBetReadWithLongWindow(omahaOn, () => holdemBetReadWithLongWindow(holdemOn, fn));
}

/** The long-layer read counters before a decision (ownRecordLongWindowReceipts reads the change). */
export function ownRecordLongRowsMark(): { omaha: number; holdem: number } {
  return { omaha: omahaBetReadLongRowsTaken(), holdem: holdemBetReadLongRowsTaken() };
}
/** Whether a decision read long-layer counts of each record since `mark` (its receipts, fired by HorseLogic.decide). */
export function ownRecordLongWindowReceipts(mark: { omaha: number; holdem: number }): {
  omaha: boolean;
  holdem: boolean;
} {
  return {
    omaha: omahaBetReadLongRowsTaken() !== mark.omaha,
    holdem: holdemBetReadLongRowsTaken() !== mark.holdem,
  };
}

/**
 * The omaha option's game scope, read the way withOmahaOptionGameScope reads it: with horse.omahaGameScope.
 * omahaOwnRecordReadsLongWindow at 4 or 5 the option is on only in that game. No scope, or another value: on.
 */
export function ownRecordLongWindowInGameScope(scope: unknown, game: 4 | 5 | null): boolean {
  if (!scope || typeof scope !== 'object') return true;
  const only = (scope as Readonly<Record<string, unknown>>)[OMAHA_OWN_RECORD_LONG_WINDOW];
  if (only !== 4 && only !== 5) return true;
  return only === game;
}

// ---------------------------------------------------------------------------------------------------------------------
// THE DURABLE RECORD (table public.horse_own_record_hands): one row per hand a person was dealt into.
// ---------------------------------------------------------------------------------------------------------------------
export type OwnRecordFamily = 'plo4' | 'plo5' | 'nlh';
export const OWN_RECORD_ROW_VERSION = 1;
/** One row as written and read: the hand's key (the learners' handKey), its game, speed and increments. */
export interface OwnRecordRow {
  hand_key: string;
  family: OwnRecordFamily;
  /** epoch ms of the hand (accepted_at in the table) */
  at_ms: number;
  speed: 'table' | 'lightning' | null;
  version: number;
  increments: { o: readonly OmahaBetReadIncrement[] } | { h: HoldemBetReadHandIncrements };
}
const STREETS = new Set(['flop', 'turn', 'river']);
const BUCKETS = new Set(['small', 'mid', 'big']);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const isBool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';
function validOmahaIncrement(v: unknown): v is OmahaBetReadIncrement {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (!isStr(o.userId) || !STREETS.has(o.street as string)) return false;
  if (typeof o.horse !== 'boolean' || typeof o.barrelOpp !== 'boolean') return false;
  if (!isBool(o.checkedThrough) || !isBool(o.facedWager)) return false;
  if (o.bet != null) {
    const b = o.bet as Record<string, unknown>;
    if (typeof b !== 'object' || !BUCKETS.has(b.bucket as string)) return false;
    if (typeof b.shown !== 'boolean' || typeof b.value !== 'boolean' || !isBool(b.hidden))
      return false;
  }
  if (o.raise != null) {
    const r = o.raise as Record<string, unknown>;
    if (typeof r !== 'object' || typeof r.shown !== 'boolean' || typeof r.value !== 'boolean')
      return false;
  }
  return true;
}
const finiteNonNeg = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;
function validHoldemIncrements(v: unknown): v is HoldemBetReadHandIncrements {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  for (const k of ['river', 'turn', 'barrel'])
    if (!(k in o) || (o[k] !== null && typeof o[k] !== 'object')) return false;
  const r = o.river as Record<string, unknown> | null;
  if (
    r &&
    (!isStr(r.userId) ||
      !['b', 'c', 'x'].includes(r.line as string) ||
      !finiteNonNeg(r.size) ||
      !finiteNonNeg(r.region))
  )
    return false;
  const t = o.turn as Record<string, unknown> | null;
  if (t && (!isStr(t.userId) || !finiteNonNeg(t.size) || !finiteNonNeg(t.region))) return false;
  if (t?.spread !== undefined && (!Array.isArray(t.spread) || !t.spread.every(finiteNonNeg)))
    return false;
  const b = o.barrel as Record<string, unknown> | null;
  if (b && (!isStr(b.userId) || typeof b.barrel !== 'boolean')) return false;
  if (o.turnLine !== undefined && o.turnLine !== null) {
    if (typeof o.turnLine !== 'object') return false;
    const tl = o.turnLine as Record<string, unknown>;
    if (
      !isStr(tl.userId) ||
      (tl.line !== 'b' && tl.line !== 'c') ||
      !finiteNonNeg(tl.size) ||
      !finiteNonNeg(tl.region)
    )
      return false;
    if (tl.spread !== undefined && (!Array.isArray(tl.spread) || !tl.spread.every(finiteNonNeg)))
      return false;
  }
  if (o.raises !== undefined && o.raises !== null) {
    if (!Array.isArray(o.raises)) return false;
    for (const raw of o.raises) {
      if (!raw || typeof raw !== 'object') return false;
      const x = raw as Record<string, unknown>;
      if (!isStr(x.userId) || (x.street !== 0 && x.street !== 1) || !finiteNonNeg(x.region))
        return false;
      if (x.spread !== undefined && (!Array.isArray(x.spread) || !x.spread.every(finiteNonNeg)))
        return false;
    }
  }
  return true;
}

/** The row the writer stores for one learned hand (null when it adds nothing). */
export function ownRecordRowOf(
  handKey: string,
  family: OwnRecordFamily,
  atMs: number,
  speed: 'table' | 'lightning' | null,
  incs: readonly OmahaBetReadIncrement[] | HoldemBetReadHandIncrements
): OwnRecordRow | null {
  if (!isStr(handKey) || !Number.isFinite(atMs)) return null;
  if (family === 'nlh') {
    const h = incs as HoldemBetReadHandIncrements;
    if (!h.river && !h.turn && !h.barrel && !h.turnLine && !(h.raises && h.raises.length > 0))
      return null;
    return {
      hand_key: handKey,
      family,
      at_ms: atMs,
      speed,
      version: OWN_RECORD_ROW_VERSION,
      increments: { h },
    };
  }
  const o = incs as readonly OmahaBetReadIncrement[];
  if (!Array.isArray(o) || o.length === 0) return null;
  return {
    hand_key: handKey,
    family,
    at_ms: atMs,
    speed,
    version: OWN_RECORD_ROW_VERSION,
    increments: { o },
  };
}

/**
 * The stored hands of rows read back (any shape: a row that does not validate is refused and counted, never
 * applied). Public increments only: the learners compute them from public actions and showdown reveals.
 */
export function ownRecordStoredHandsOf(rows: readonly unknown[]): {
  omaha: OmahaBetReadStoredHand[];
  holdem: HoldemBetReadStoredHand[];
  refused: number;
} {
  const omaha: OmahaBetReadStoredHand[] = [];
  const holdem: HoldemBetReadStoredHand[] = [];
  let refused = 0;
  for (const raw of rows) {
    const r = raw as Partial<OwnRecordRow> | null;
    if (
      !r ||
      !isStr(r.hand_key) ||
      r.version !== OWN_RECORD_ROW_VERSION ||
      !Number.isFinite(r.at_ms) ||
      !r.increments ||
      typeof r.increments !== 'object'
    ) {
      refused++;
      continue;
    }
    const speed = r.speed === 'table' || r.speed === 'lightning' ? r.speed : null;
    if (r.family === 'nlh') {
      const h = (r.increments as { h?: unknown }).h;
      if (!validHoldemIncrements(h)) {
        refused++;
        continue;
      }
      holdem.push({ handKey: r.hand_key, atMs: r.at_ms as number, incs: h });
    } else if (r.family === 'plo4' || r.family === 'plo5') {
      const o = (r.increments as { o?: unknown }).o;
      if (!Array.isArray(o) || !o.every(validOmahaIncrement)) {
        refused++;
        continue;
      }
      omaha.push({
        handKey: r.hand_key,
        atMs: r.at_ms as number,
        variant: r.family,
        speed,
        incs: o,
      });
    } else refused++;
  }
  return { omaha, holdem, refused };
}
