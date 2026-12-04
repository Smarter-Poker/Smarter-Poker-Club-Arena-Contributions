/**
 * THE SMARTER HUD: "VERSUS YOU" (2026-12-03, lane FORMAT-VERSUS).
 *
 * One small profile per (viewer, opponent, game family): how the opponent has played in the hands the viewer was
 * also dealt into, at the points where the two met. It is the "versus you" group of the player sheet. Additive: the
 * lifetime profile and every decision input are untouched.
 *
 * INPUT. The public hand record (HudHandRecord, made by handRecordFromRow): the action log, the dealt seats, the
 * board, the showdown list and the winners. A dealt hand that was not shown is not in that record.
 *
 * ONE FORMULA FOR EVERY SEAT. Nothing here says what kind of player the viewer or the opponent is. The only input
 * beside the hand is `entitled`, a predicate over the VIEWER (does this viewer currently hold HUD access): a pair is
 * recorded only for an entitled viewer, which is what keeps the table small. The opponent is never asked about.
 *
 * COUNTERS, each [opportunities, hits], lifetime, integers:
 *
 *   hands           [hands both were dealt into, of those the hands both were still in when the flop came (neither
 *                   had folded preflop and a flop was dealt, a preflop all-in run-out included)]
 *   threeBet        the viewer made the hand's first preflop raise; the opponent's first action while that raise is
 *                   the only one standing is the opportunity; hit = the opponent raises (he 3-bet the viewer's open)
 *   foldTo3Bet      the opponent made the first preflop raise and the viewer the second; the opponent's next action
 *                   while exactly those two raises stand is the opportunity (a four-bet by a third player before he
 *                   acts removes it); hit = the opponent folds
 *   cbet            the opponent made the last preflop raise; his first flop action with no wager yet made on the
 *                   flop is the opportunity, when the viewer is still in the hand and not all-in at that moment;
 *                   hit = the opponent bets (he continuation-bet into the viewer)
 *   foldToCbet      the viewer made the last preflop raise and then the flop's first wager; the opponent's first
 *                   action facing it, while it is the only wager on the flop, is the opportunity; hit = he folds
 *   showdownWon     [showdowns between them, those the opponent won OUTRIGHT]. A showdown between them is a hand
 *                   whose showdown list has at least two entries and names both (shown or mucked). The hit is: the
 *                   opponent is among the hand's winners and the VIEWER IS NOT. The public record names the winners
 *                   of the hand, not who won which pot, so when BOTH are among the winners (a split pot, or one
 *                   took the main pot and the other a side pot) nobody can say one beat the other and neither row
 *                   counts a hit (lane ENGINE-FIX, review L8: it used to count a win for each). The two rates
 *                   therefore need not sum to 100%.
 *   showdownLost    [the same showdowns, those the VIEWER won outright: he is among the winners, the opponent not]
 *
 * IDEMPOTENT. A hand is applied to a pair once (the bounded id ring of PlayerHudFormatCounters.ts).
 */
import {
  isHudFamily,
  type HudFamily,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  applyPlayerHudCounts,
  emptyPlayerHudCounters,
  playerHudCountRow,
  validPlayerHudCounters,
  type PlayerHudCount,
  type PlayerHudCountRow,
  type PlayerHudCounters,
} from './PlayerHudFormatCounters.js';

export const PLAYER_HUD_VERSUS_KEYS = [
  'hands',
  'threeBet',
  'foldTo3Bet',
  'cbet',
  'foldToCbet',
  'showdownWon',
  'showdownLost',
] as const;
export type PlayerHudVersusKey = (typeof PLAYER_HUD_VERSUS_KEYS)[number];
const KEY_SET: ReadonlySet<string> = new Set(PLAYER_HUD_VERSUS_KEYS);

export interface PlayerHudVersusProfile extends PlayerHudCounters {
  viewer: string;
  opponent: string;
  family: HudFamily;
}

export function emptyPlayerHudVersusProfile(
  viewer: string,
  opponent: string,
  family: HudFamily
): PlayerHudVersusProfile {
  return { ...emptyPlayerHudCounters(), viewer, opponent, family };
}

export function validPlayerHudVersusProfile(x: unknown): x is PlayerHudVersusProfile {
  const p = x as Partial<PlayerHudVersusProfile> | null;
  if (!p || typeof p !== 'object') return false;
  if (typeof p.viewer !== 'string' || !p.viewer) return false;
  if (typeof p.opponent !== 'string' || !p.opponent || p.opponent === p.viewer) return false;
  if (!isHudFamily(p.family)) return false;
  return validPlayerHudCounters(p, KEY_SET);
}

/** One pair's counts from one hand. */
export interface PlayerHudVersusPair {
  viewer: string;
  opponent: string;
  counts: Map<string, PlayerHudCount>;
}

const FORCED = new Set(['sb', 'bb', 'blind', 'straddle', 'post', 'kill_blind']);

/** The public events of one hand that a pair's counters are read from. */
interface HandEvents {
  firstRaiser: string | null;
  /** user -> did he raise, at his first action while the first raise was the only one standing */
  facedOpen: Map<string, boolean>;
  /** the first raiser's answer to the second raise (by `by`), while exactly two raises stood */
  facedThreeBet: { user: string; by: string; fold: boolean } | null;
  /** the last preflop raiser's first flop action on an unopened flop: did he bet, and who was live and not all-in */
  cbetSpot: { user: string; bet: boolean; live: Set<string> } | null;
  /** user -> did he fold, at his first action facing the continuation bet while it was the only flop wager */
  facedCbet: Map<string, boolean>;
  /** not folded when the flop came */
  sawFlop: Set<string>;
}

function handEvents(rec: HudHandRecord): HandEvents {
  const seats = new Map<
    number,
    { user: string; committed: number; folded: boolean; allIn: boolean }
  >();
  for (const s of rec.seats)
    seats.set(s.seat, { user: s.userId, committed: 0, folded: false, allIn: false });
  const ev: HandEvents = {
    firstRaiser: null,
    facedOpen: new Map(),
    facedThreeBet: null,
    cbetSpot: null,
    facedCbet: new Map(),
    sawFlop: new Set(),
  };
  let street: 'preflop' | 'flop' | 'later' = 'preflop';
  let currentBet = 0;
  let level = 0;
  let lastRaiser: string | null = null;
  let secondRaiser: string | null = null;
  let pfLastRaiser: string | null = null;
  let flopWagers = 0;
  let cbetBy: string | null = null;
  const live = (): Set<string> => {
    const out = new Set<string>();
    for (const s of seats.values()) if (!s.folded) out.add(s.user);
    return out;
  };

  for (const a of rec.actions) {
    if (a.stage !== 'preflop' && street === 'preflop') {
      street = a.stage === 'flop' ? 'flop' : 'later';
      pfLastRaiser = lastRaiser;
      ev.sawFlop = live();
      currentBet = 0;
      for (const s of seats.values()) s.committed = 0;
    } else if (a.stage !== 'preflop' && a.stage !== 'flop' && street === 'flop') street = 'later';
    if (street === 'later') break;
    if (a.stage === 'preflop' && street !== 'preflop') continue; // out of order: ignored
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
    } else continue;

    if (street === 'preflop') {
      if (level === 1 && lastRaiser !== user && !ev.facedOpen.has(user))
        ev.facedOpen.set(user, code === 'r');
      if (
        level === 2 &&
        user === ev.firstRaiser &&
        secondRaiser !== null &&
        secondRaiser !== user &&
        ev.facedThreeBet === null
      )
        ev.facedThreeBet = { user, by: secondRaiser, fold: code === 'f' };
      if (code === 'r') {
        level += 1;
        if (level === 1) ev.firstRaiser = user;
        if (level === 2) secondRaiser = user;
        lastRaiser = user;
      }
    } else {
      if (flopWagers === 0 && user === pfLastRaiser && ev.cbetSpot === null) {
        const others = new Set<string>();
        for (const s of seats.values())
          if (!s.folded && !s.allIn && s.user !== user) others.add(s.user);
        ev.cbetSpot = { user, bet: code === 'r', live: others };
        if (code === 'r') cbetBy = user;
      } else if (flopWagers === 1 && cbetBy !== null && user !== cbetBy && !ev.facedCbet.has(user))
        ev.facedCbet.set(user, code === 'f');
      if (code === 'r') flopWagers += 1;
    }
    if (code === 'f') st.folded = true;
    const paid = Math.max(0, raiseTo - committedBefore);
    const behind = a.node ? a.node.stack : null;
    if (
      (code === 'c' || code === 'r') &&
      (a.action === 'all_in' || (behind !== null && behind > 0 && paid >= behind - 1e-9))
    )
      st.allIn = true;
    st.committed = raiseTo;
    currentBet = Math.max(currentBet, raiseTo, a.node ? a.node.currentBet : 0);
  }
  // everyone was all-in or had folded before the flop: the board was run out with no flop action
  if (street === 'preflop' && rec.board.length >= 3) ev.sawFlop = live();
  return ev;
}

/**
 * What one hand adds to every (viewer, opponent) pair whose viewer is entitled. Pure and deterministic given the
 * predicate. A predicate that throws counts as "not entitled".
 */
export function extractPlayerHudVersusCounts(
  rec: HudHandRecord,
  entitled: (viewerId: string) => boolean
): PlayerHudVersusPair[] {
  const users = [...new Set(rec.seats.map((s) => s.userId))];
  const viewers = users.filter((u) => {
    try {
      return entitled(u) === true;
    } catch {
      return false;
    }
  });
  if (!viewers.length || users.length < 2) return [];
  const ev = handEvents(rec);
  const listed = new Set(rec.showdown.map((e) => e.userId));
  const showdown = rec.showdown.length >= 2;
  const winners = new Set(rec.winners);
  const out: PlayerHudVersusPair[] = [];
  for (const viewer of viewers)
    for (const opponent of users) {
      if (opponent === viewer) continue;
      const counts = new Map<string, PlayerHudCount>();
      const set = (key: PlayerHudVersusKey, hit: boolean) => counts.set(key, [1, hit ? 1 : 0]);
      set('hands', ev.sawFlop.has(viewer) && ev.sawFlop.has(opponent));
      if (ev.firstRaiser === viewer && ev.facedOpen.has(opponent))
        set('threeBet', ev.facedOpen.get(opponent) === true);
      if (ev.facedThreeBet && ev.facedThreeBet.user === opponent && ev.facedThreeBet.by === viewer)
        set('foldTo3Bet', ev.facedThreeBet.fold);
      if (ev.cbetSpot && ev.cbetSpot.user === opponent && ev.cbetSpot.live.has(viewer))
        set('cbet', ev.cbetSpot.bet);
      if (
        ev.cbetSpot &&
        ev.cbetSpot.user === viewer &&
        ev.cbetSpot.bet &&
        ev.facedCbet.has(opponent)
      )
        set('foldToCbet', ev.facedCbet.get(opponent) === true);
      if (showdown && listed.has(viewer) && listed.has(opponent)) {
        // outright only: both among the winners (a split, or a main and a side pot) proves neither beat the other
        set('showdownWon', winners.has(opponent) && !winners.has(viewer));
        set('showdownLost', winners.has(viewer) && !winners.has(opponent));
      }
      out.push({ viewer, opponent, counts });
    }
  return out;
}

export type PlayerHudVersusRefusal = 'duplicate' | 'family' | 'pair';

/** Apply one hand's pair counts to the pair's profile, once. Null when applied, or why not (nothing changed). */
export function applyPlayerHudVersusHand(
  p: PlayerHudVersusProfile,
  rec: HudHandRecord,
  pair: PlayerHudVersusPair
): PlayerHudVersusRefusal | null {
  if (p.family !== rec.family) return 'family';
  if (p.viewer !== pair.viewer || p.opponent !== pair.opponent) return 'pair';
  return applyPlayerHudCounts(p, rec.id, rec.at, pair.counts) ? null : 'duplicate';
}

const LABEL: Record<PlayerHudVersusKey, string> = {
  hands: 'Hands Together',
  threeBet: '3-Bet Your Open',
  foldTo3Bet: 'Fold To Your 3-Bet',
  cbet: 'C-Bet Into You',
  foldToCbet: 'Fold To Your C-Bet',
  showdownWon: 'Showdowns Won Vs You',
  showdownLost: 'Showdowns Lost Vs You',
};

/** The pair as rows of raw counts, in display order (ids `vs.hands`, `vs.threeBet`, ...). */
export function playerHudVersusCountRows(p: PlayerHudVersusProfile): PlayerHudCountRow[] {
  return PLAYER_HUD_VERSUS_KEYS.map((k) => playerHudCountRow(p, k, `vs.${k}`, LABEL[k]));
}
