/**
 * THE SMARTER HUD: THE FORMAT PROFILE (2026-12-03, lane FORMAT-VERSUS).
 *
 * The lifetime public profile (engine/opponentHud/OpponentHudProfile.ts) is keyed by player and game family and
 * counts cash and tournament hands together, with stack-depth bands that stop at "under 60 big blinds". The player
 * HUD needs the same player split by FORMAT GROUP and, where stacks are short, by effective stack. This file is that
 * split. It is additive: it changes nothing in the lifetime profile and nothing reads it for a decision.
 *
 * One profile per player, game family (plo4, plo5, nlh, and since lane ENGINE-GAMES the format-only families of
 * PlayerHudGames.ts: plo6, plo8, flh, flo8, pineapple, short_deck) and format group:
 *   cash        ring games
 *   tournament  scheduled tournaments, sit and gos and satellites
 *   spin        spins
 *
 * INPUT. The same public hand record the lifetime profile is built from (HudHandRecord, made by handRecordFromRow):
 * the action log, the button, the dealt seats, the board, the showdown list and the winners. A dealt hand that was
 * not shown is not in that record, so it cannot enter a profile. The format group is NOT on the hand row; the caller
 * names it (PlayerHudFormatStore.ts reads it from the tournament's recorded format).
 *
 * ONE FORMULA FOR EVERY SEAT. There is no input here that says what kind of player a seat is, and no named player.
 *
 * EVERY STATISTIC is a counter [opportunities, hits]. Rates are a reader's business; this file never divides.
 *
 * A. The four base statistics, in every group. They are the lifetime profile's own events (extractHandDeltas), so a
 *    player's three groups sum to his lifetime count for hands applied to both:
 *
 *   vpip        one opportunity per hand in which he had a voluntary preflop decision (a walk in the big blind gives
 *               none); hit = he called or raised preflop at least once. Posting a blind or an ante is not a hit.
 *   pfr         the same opportunity; hit = he raised preflop at least once.
 *   threeBet    his first preflop action taken while exactly one raise stands and it is not his own; hit = he raises.
 *   foldTo3Bet  he made the first preflop raise and acts again while exactly two raises stand (a third player's
 *               four-bet before he acts removes the opportunity); hit = he folds.
 *
 * B. The four short-stack statistics, in the tournament and spin groups only. Each is kept as a total and, when his
 *    effective stack is known, once more under its band:
 *
 *   openShove      FIRST-IN ALL-IN. Opportunity: his preflop decision when nobody before him has put chips in
 *                  voluntarily (no call, no raise; the blinds and antes do not count), so a seat behind a limper has
 *                  none and a big blind who is walked has none. Hit: his action puts his whole stack in, whatever
 *                  its size against the big blind.
 *   callShove      CALLED AN ALL-IN. Opportunity: his first preflop decision of the hand at which the bet he has to
 *                  match was set by another player's all-in raise (an all-in for less than the standing bet sets
 *                  nothing; a later raise that is not all-in replaces it and removes the opportunity for those who
 *                  act after it). Once per hand. Hit: he does not fold: a call, a call for less, or a raise over it
 *                  (every one of those matches the all-in).
 *   restealShove   ALL-IN OVER AN OPEN. Opportunity: his first preflop action taken while exactly one raise stands,
 *                  that raise is another player's and was NOT itself all-in (the threeBet opportunity, less the
 *                  hands where the raise was a shove). Once per hand. Hit: he raises all-in over it (an all-in that
 *                  does not exceed the raise is a call, not a hit).
 *   foldBbToRaise  FOLD THE BIG BLIND TO A RAISE. Opportunity: he posted the big blind and his first preflop
 *                  decision comes while exactly one raise stands (an open, a raise over limpers or an open shove; a
 *                  limped pot or a pot already three-bet gives none). Hit: he folds.
 *
 *   EFFECTIVE STACK, in big blinds, at the decision: the smaller of his own starting stack and the largest starting
 *   stack among the other players who have not folded by then. A player's starting stack is what his first preflop
 *   action's recorded public node shows (chips behind plus chips already wagered on the street, so the blind he
 *   posted is included and an ante is not). A player who never acted preflop has no node, and the stack on the hand
 *   row is his stack at the END of the hand, which is not what he started with (lane ENGINE-FIX, review L8: it used
 *   to stand in for him unchanged). He stands in as an OPPONENT only, with a starting stack worked out from the
 *   public record: a big blind who was walked (the hand's only winner, no board, no showdown) started with his
 *   end-of-hand stack less the blinds and antes the OTHER seats posted, which is all he won (and less his own
 *   ante, which the figure never includes); any other seat that
 *   never acted was all-in from its forced bet, so it started with exactly what it posted. A seat neither rule can
 *   place (it posted nothing, or it acted on a row recorded before the node existed) is left out of the comparison. When a player's OWN starting stack has no node (hands recorded before the
 *   node existed), only the total is counted. Bands (lower edge inclusive):
 *     b10 under 10 | b15 10 to under 15 | b25 15 to under 25 | b40 25 to under 40 | b40p 40 and above
 *
 * C. In the spin group every counter above is kept a second time by players dealt in: 3h (three) and hu (two).
 *
 * COUNTER KEYS. `<stat>`, `<stat>@<band>`, and in spins also `<stat>#<3h|hu>` and `<stat>@<band>#<3h|hu>`
 * (playerHudFormatCounterKeys lists every key of a group; a stored profile with any other key is invalid).
 *
 * IDEMPOTENT. A hand is applied once: its id is kept in a bounded ring (PlayerHudFormatCounters.ts) and a hand whose
 * id is listed changes nothing.
 */
import {
  extractHandDeltas,
  isHudFamily,
  type HudHandDelta,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  isPlayerHudFamily,
  playerHudPreflopDeltas,
  type PlayerHudFamily,
  type PlayerHudHandRecord,
} from './PlayerHudGames.js';
import type { PlayerHudFormat } from './PlayerHudContract.js';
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

export const PLAYER_HUD_FORMAT_GROUPS = ['cash', 'tournament', 'spin'] as const;
export type PlayerHudFormatGroup = (typeof PLAYER_HUD_FORMAT_GROUPS)[number];

export function isPlayerHudFormatGroup(x: unknown): x is PlayerHudFormatGroup {
  return x === 'cash' || x === 'tournament' || x === 'spin';
}

/** The contract's five formats to the three groups a profile is kept for. */
export function playerHudFormatGroup(format: PlayerHudFormat): PlayerHudFormatGroup {
  return format === 'cash' ? 'cash' : format === 'spin' ? 'spin' : 'tournament';
}

export const PLAYER_HUD_BASE_STATS = ['vpip', 'pfr', 'threeBet', 'foldTo3Bet'] as const;
export const PLAYER_HUD_SHORT_STATS = [
  'openShove',
  'callShove',
  'restealShove',
  'foldBbToRaise',
] as const;
export type PlayerHudShortStat = (typeof PLAYER_HUD_SHORT_STATS)[number];
export const PLAYER_HUD_STACK_BANDS = ['b10', 'b15', 'b25', 'b40', 'b40p'] as const;
export type PlayerHudStackBand = (typeof PLAYER_HUD_STACK_BANDS)[number];
export const PLAYER_HUD_SPIN_SIZES = ['3h', 'hu'] as const;
export type PlayerHudSpinSize = (typeof PLAYER_HUD_SPIN_SIZES)[number];

/** Effective stack in big blinds to its band (lower edge inclusive). */
export function playerHudStackBand(bbs: number): PlayerHudStackBand {
  return bbs < 10 ? 'b10' : bbs < 15 ? 'b15' : bbs < 25 ? 'b25' : bbs < 40 ? 'b40' : 'b40p';
}

/** Players dealt in to the spin split: two is heads-up, three is three-handed; any other count has no split. */
export function playerHudSpinSize(dealt: number): PlayerHudSpinSize | null {
  return dealt === 2 ? 'hu' : dealt === 3 ? '3h' : null;
}

/** Every counter key a profile of this group may hold. */
export function playerHudFormatCounterKeys(group: PlayerHudFormatGroup): string[] {
  const out: string[] = [...PLAYER_HUD_BASE_STATS];
  if (group !== 'cash')
    for (const s of PLAYER_HUD_SHORT_STATS) {
      out.push(s);
      for (const b of PLAYER_HUD_STACK_BANDS) out.push(`${s}@${b}`);
    }
  if (group === 'spin')
    for (const k of [...out]) for (const z of PLAYER_HUD_SPIN_SIZES) out.push(`${k}#${z}`);
  return out;
}
const KEY_SETS: Record<PlayerHudFormatGroup, ReadonlySet<string>> = {
  cash: new Set(playerHudFormatCounterKeys('cash')),
  tournament: new Set(playerHudFormatCounterKeys('tournament')),
  spin: new Set(playerHudFormatCounterKeys('spin')),
};

export interface PlayerHudFormatProfile extends PlayerHudCounters {
  user: string;
  family: PlayerHudFamily;
  format: PlayerHudFormatGroup;
}

export function emptyPlayerHudFormatProfile(
  user: string,
  family: PlayerHudFamily,
  format: PlayerHudFormatGroup
): PlayerHudFormatProfile {
  return { ...emptyPlayerHudCounters(), user, family, format };
}

export function validPlayerHudFormatProfile(x: unknown): x is PlayerHudFormatProfile {
  const p = x as Partial<PlayerHudFormatProfile> | null;
  if (!p || typeof p !== 'object') return false;
  if (typeof p.user !== 'string' || !p.user) return false;
  if (!isPlayerHudFamily(p.family) || !isPlayerHudFormatGroup(p.format)) return false;
  return validPlayerHudCounters(p, KEY_SETS[p.format]);
}

// ---------------------------------------------------------------------------------------------------------------
// Per-hand extraction
// ---------------------------------------------------------------------------------------------------------------

const FORCED = new Set(['sb', 'bb', 'blind', 'straddle', 'post', 'kill_blind']);
const BASE_SOURCE: readonly (readonly [string, (typeof PLAYER_HUD_BASE_STATS)[number]])[] = [
  ['pf.vpip', 'vpip'],
  ['pf.pfr', 'pfr'],
  ['pf.3bet', 'threeBet'],
  ['pf.f3bet', 'foldTo3Bet'],
];

/** A dealt player's starting stack: `recorded` when his own preflop public node gave it, otherwise the hand row's. */
export interface PlayerHudStartStack {
  stack: number;
  recorded: boolean;
}

/** Each dealt player's starting stack (see EFFECTIVE STACK above); absent when nothing gives it. */
export function playerHudStartStacks(rec: PlayerHudHandRecord): Map<string, PlayerHudStartStack> {
  const out = new Map<string, PlayerHudStartStack>();
  const seen = new Set<number>();
  const userOf = new Map(rec.seats.map((s) => [s.seat, s.userId]));
  // a seat with no preflop node of its own: its starting stack from the public record (see EFFECTIVE STACK)
  const posted = new Map<number, number>(); // forced bets, a live part of the seat's stack
  const paidIn = new Map<number, number>(); // forced bets and antes, dead or live: what the seat put in the pot
  const acted = new Set<number>(); // seats with a preflop decision of their own
  const antes = new Map<number, number>(); // the seat's own antes (never part of the stack figure)
  for (const a of rec.actions) {
    if (a.stage !== 'preflop') break;
    const amount = Math.max(0, a.amount);
    const forced = FORCED.has(a.action);
    if (!forced && a.action !== 'ante' && a.action !== 'bomb_ante') {
      if (!a.dead && a.action !== 'return') acted.add(a.seat);
      continue;
    }
    paidIn.set(a.seat, (paidIn.get(a.seat) ?? 0) + amount);
    if (!forced) antes.set(a.seat, (antes.get(a.seat) ?? 0) + amount);
    if (forced && !a.dead) posted.set(a.seat, (posted.get(a.seat) ?? 0) + amount);
  }
  const walked =
    rec.winners.length === 1 && rec.showdown.length === 0 && rec.board.length === 0
      ? rec.winners[0]
      : null;
  for (const s of rec.seats) {
    // a seat that acted has its own node below; one that acted without a node (an old row) is left out
    if (acted.has(s.seat)) continue;
    if (s.userId === walked) {
      // he ended with what he started with plus everything the other seats put in; his own ante is left out of
      // the figure, as it is for a seat with a node
      let others = 0;
      for (const [seat, amount] of paidIn) if (seat !== s.seat) others += amount;
      const start = s.stack - others - (antes.get(s.seat) ?? 0);
      if (start > 0) out.set(s.userId, { stack: start, recorded: false });
    } else {
      const start = posted.get(s.seat) ?? 0;
      if (start > 0) out.set(s.userId, { stack: start, recorded: false });
    }
  }
  for (const a of rec.actions) {
    if (a.stage !== 'preflop') break;
    if (a.dead || FORCED.has(a.action) || a.action === 'ante' || a.action === 'bomb_ante') continue;
    if (seen.has(a.seat)) continue;
    const user = userOf.get(a.seat);
    if (!user || !a.node || a.node.stack === null) continue;
    seen.add(a.seat);
    out.set(user, { stack: a.node.stack + (a.node.streetCommitted ?? 0), recorded: true });
  }
  return out;
}

/**
 * What one hand adds to each dealt player's profile of `group`. Pure and deterministic. `hand` is the lifetime
 * profile's own extraction of the same record when the caller already has it (the base statistics are read from
 * it); absent, it is computed here: the lifetime extraction for plo4, plo5 and nlh, and for a format-only family
 * (PlayerHudGames.ts) that file's preflop extraction, which keeps the same four definitions. Every dealt player has
 * an entry, possibly empty.
 */
export function extractPlayerHudFormatCounts(
  rec: PlayerHudHandRecord,
  group: PlayerHudFormatGroup,
  hand?: readonly HudHandDelta[]
): Map<string, Map<string, PlayerHudCount>> {
  const out = new Map<string, Map<string, PlayerHudCount>>();
  for (const s of rec.seats) if (!out.has(s.userId)) out.set(s.userId, new Map());
  const size = group === 'spin' ? playerHudSpinSize(out.size) : null;
  const count = (user: string, key: string, hit: boolean, n = 1, h = hit ? 1 : 0) => {
    const m = out.get(user);
    if (!m || n <= 0) return;
    bumpPlayerHudCount(m, key, hit, n, h);
    if (size) bumpPlayerHudCount(m, `${key}#${size}`, hit, n, h);
  };

  // A. the base statistics: the lifetime profile's own events
  const base =
    hand ??
    (isHudFamily(rec.family)
      ? extractHandDeltas(rec as HudHandRecord)
      : playerHudPreflopDeltas(rec));
  for (const d of base)
    for (const [source, key] of BASE_SOURCE) {
      const c = d.stats.get(source);
      if (c && c[0] > 0) count(d.user, key, c[1] > 0, Math.round(c[0]), Math.round(c[1]));
    }
  if (group === 'cash') return out;

  // B. the short-stack statistics: one pass over the preflop actions
  const start = playerHudStartStacks(rec);
  const seats = new Map<
    number,
    { user: string; committed: number; folded: boolean; acted: boolean }
  >();
  for (const s of rec.seats)
    seats.set(s.seat, { user: s.userId, committed: 0, folded: false, acted: false });
  const bigBlindSeats = new Set(
    rec.actions.filter((a) => a.stage === 'preflop' && a.action === 'bb').map((a) => a.seat)
  );
  const bandOf = (user: string): PlayerHudStackBand | null => {
    const own = start.get(user);
    // his own stack must be the recorded one: the hand row's figure is from the end of the hand
    if (!own || !own.recorded) return null;
    let other = 0;
    for (const s of seats.values()) {
      if (s.user === user || s.folded) continue;
      const v = start.get(s.user);
      if (v && v.stack > other) other = v.stack;
    }
    return playerHudStackBand((other > 0 ? Math.min(own.stack, other) : own.stack) / rec.bb);
  };
  const short = (user: string, stat: PlayerHudShortStat, hit: boolean) => {
    count(user, stat, hit);
    const band = bandOf(user);
    if (band) count(user, `${stat}@${band}`, hit);
  };

  let currentBet = 0;
  let level = 0; // raises so far
  let lastRaiser: string | null = null;
  let lastRaiseAllIn = false;
  let voluntary = 0; // calls and raises so far
  const facedShove = new Set<string>();
  const facedOpen = new Set<string>();

  for (const a of rec.actions) {
    if (a.stage !== 'preflop') break;
    const st = seats.get(a.seat);
    const amt = Math.max(0, a.amount);
    if (a.dead || a.action === 'ante' || a.action === 'bomb_ante' || a.action === 'return')
      continue;
    if (FORCED.has(a.action)) {
      if (st) {
        st.committed += amt;
        currentBet = Math.max(currentBet, st.committed);
      }
      continue;
    }
    if (!st || st.folded) continue;
    const user = st.user;
    const betBefore = a.node ? a.node.currentBet : currentBet;
    const committedBefore =
      a.node && a.node.streetCommitted !== null ? a.node.streetCommitted : st.committed;
    const toCall = Math.max(0, betBefore - committedBefore);
    // amounts as the engine records them: a call is an increment; a bet, raise or all-in is the street total
    let raiseTo = committedBefore;
    let code: 'f' | 'k' | 'c' | 'r';
    if (a.action === 'fold') code = 'f';
    else if (a.action === 'check') code = 'k';
    else if (a.action === 'call') {
      code = 'c';
      raiseTo = committedBefore + amt;
    } else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      raiseTo = amt;
      code = raiseTo > betBefore + 1e-9 ? 'r' : 'c';
    } else continue; // an action word this file does not know: no evidence
    const paid = Math.max(0, raiseTo - committedBefore);
    const behind = a.node ? a.node.stack : null;
    const allIn =
      (code === 'c' || code === 'r') &&
      (a.action === 'all_in' || (behind !== null && behind > 0 && paid >= behind - 1e-9));
    const firstDecision = !st.acted;
    st.acted = true;

    if (voluntary === 0 && level === 0 && code !== 'k') short(user, 'openShove', allIn);
    if (lastRaiseAllIn && lastRaiser !== user && toCall > 0 && !facedShove.has(user)) {
      facedShove.add(user);
      short(user, 'callShove', code !== 'f');
    }
    if (level === 1 && lastRaiser !== user && !facedOpen.has(user)) {
      facedOpen.add(user);
      if (!lastRaiseAllIn) short(user, 'restealShove', allIn && code === 'r');
    }
    if (firstDecision && bigBlindSeats.has(a.seat) && level === 1 && lastRaiser !== user)
      short(user, 'foldBbToRaise', code === 'f');

    if (code === 'c' || code === 'r') voluntary += 1;
    if (code === 'r') {
      level += 1;
      lastRaiser = user;
      lastRaiseAllIn = allIn;
    }
    if (code === 'f') st.folded = true;
    st.committed = raiseTo;
    currentBet = Math.max(currentBet, raiseTo, a.node ? a.node.currentBet : 0);
  }
  return out;
}

export type PlayerHudFormatRefusal = 'duplicate' | 'family' | 'format' | 'not_dealt';

/**
 * Apply one hand to one player's profile, once. Returns null when applied, or why it was not (nothing changed).
 * `counts` is extractPlayerHudFormatCounts of the same record and group when the caller already has it.
 */
export function applyPlayerHudFormatHand(
  p: PlayerHudFormatProfile,
  rec: PlayerHudHandRecord,
  group: PlayerHudFormatGroup,
  counts?: ReadonlyMap<string, ReadonlyMap<string, PlayerHudCount>>
): PlayerHudFormatRefusal | null {
  if (p.family !== rec.family) return 'family';
  if (p.format !== group) return 'format';
  const mine = (counts ?? extractPlayerHudFormatCounts(rec, group)).get(p.user);
  if (!mine) return 'not_dealt';
  return applyPlayerHudCounts(p, rec.id, rec.at, mine) ? null : 'duplicate';
}

// ---------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------

const BASE_LABEL: Record<(typeof PLAYER_HUD_BASE_STATS)[number], string> = {
  vpip: 'VPIP',
  pfr: 'PFR',
  threeBet: '3-Bet',
  foldTo3Bet: 'Fold To 3-Bet',
};
const SHORT_LABEL: Record<PlayerHudShortStat, string> = {
  openShove: 'Open Shove',
  callShove: 'Call Shove',
  restealShove: 'Resteal Shove',
  foldBbToRaise: 'Fold BB To Raise',
};
const BAND_LABEL: Record<PlayerHudStackBand, string> = {
  b10: 'Under 10 BB',
  b15: '10-15 BB',
  b25: '15-25 BB',
  b40: '25-40 BB',
  b40p: '40+ BB',
};

/**
 * The profile as rows of raw counts, in display order: the four base statistics, then (tournament and spin) each
 * short-stack statistic as its total followed by its five bands (ids `openShove`, `openShove.b10`, ...). `size`
 * (spins only) reads the three-handed or the heads-up split instead of the whole.
 */
export function playerHudFormatCountRows(
  p: PlayerHudFormatProfile,
  size?: PlayerHudSpinSize
): PlayerHudCountRow[] {
  const suffix = p.format === 'spin' && size ? `#${size}` : '';
  const rows: PlayerHudCountRow[] = [];
  for (const s of PLAYER_HUD_BASE_STATS)
    rows.push(playerHudCountRow(p, `${s}${suffix}`, s, BASE_LABEL[s]));
  if (p.format === 'cash') return rows;
  for (const s of PLAYER_HUD_SHORT_STATS) {
    rows.push(playerHudCountRow(p, `${s}${suffix}`, s, SHORT_LABEL[s]));
    for (const b of PLAYER_HUD_STACK_BANDS)
      rows.push(
        playerHudCountRow(
          p,
          `${s}@${b}${suffix}`,
          `${s}.${b}`,
          `${SHORT_LABEL[s]} ${BAND_LABEL[b]}`
        )
      );
  }
  return rows;
}
