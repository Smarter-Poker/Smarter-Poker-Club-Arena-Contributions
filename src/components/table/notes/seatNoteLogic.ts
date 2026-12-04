/**
 * THE NOTE ON THE FELT: the rules, free of React and I/O (2026-12-03).
 *
 * Three surfaces read a private note at the table without opening the editor:
 * the preview a tap on the seat's post-it opens, the one-line strip beside the
 * action buttons when a noted opponent has bet into the hero, and the toast
 * when a noted opponent sits down. The decisions each of them makes live
 * here, so they are tested as plain functions (tests/unit/seatNoteLogic.test.ts).
 */

/** The seat fields these rules read. A subset of SeatPlayer on purpose. */
export interface NoteSeat {
  id: string;
  name?: string | null;
  status?: string | null;
  isHero?: boolean;
}

export interface FacedAggressorInput {
  /** Seats in engine order: index 0 is seat 1. */
  players: readonly (NoteSeat | null | undefined)[];
  lastActions: readonly (string | null | undefined)[];
  lastBetAmounts: readonly (number | null | undefined)[];
  /** The bet every player must match this round. */
  currentBet: number;
  /** 1-based hero seat, 0 when the viewer has no seat. */
  heroSeat: number;
  /** The action is on the hero right now. */
  isHeroTurn: boolean;
}

/** The actions that put chips in as the aggressor. */
const AGGRESSIVE = new Set(['bet', 'raise', 'all_in']);

/**
 * The opponent whose bet or raise the hero is facing, or null.
 *
 * The engine's table state names no last aggressor, so it is read from what
 * the state does carry: the seat whose latest action this round was a bet, a
 * raise or a shove AND whose chips in front equal the bet to match. A later
 * raise replaces an earlier raiser's claim (the earlier seat is then short of
 * the current bet), a caller's latest action is a call, and a short all-in
 * that did not set the price is short of it too. A posted blind is not a bet:
 * its seat has no bet/raise action, so facing only the big blind names nobody.
 *
 * It answers only while the hero has a real decision against a bet: the
 * action is on the hero and the hero owes chips. Never the hero's own seat,
 * never a folded or absent seat. If two seats both qualify (two shoves of the
 * same size), nobody is named: a strip that might be about the wrong player
 * is worse than none.
 */
export function facedAggressorSeat(input: FacedAggressorInput): number | null {
  const { players, lastActions, lastBetAmounts, currentBet, heroSeat, isHeroTurn } = input;
  if (!isHeroTurn || heroSeat <= 0 || !(currentBet > 0)) return null;
  const heroIn = lastBetAmounts[heroSeat - 1] || 0;
  if (!(currentBet - heroIn > 0.005)) return null;
  let found: number | null = null;
  for (let i = 0; i < players.length; i++) {
    const seat = i + 1;
    const player = players[i];
    if (!player || seat === heroSeat || player.isHero) continue;
    if (player.status === 'folded') continue;
    const action = (lastActions[i] || '').toLowerCase();
    if (!AGGRESSIVE.has(action)) continue;
    if (Math.abs((lastBetAmounts[i] || 0) - currentBet) > 0.005) continue;
    if (found !== null) return null;
    found = seat;
  }
  return found;
}

/**
 * The first line of a note worth reading at a glance: the first line with
 * any text on it, trimmed. Empty for a note that is a colour or tags only.
 */
export function firstNoteLine(text: string | null | undefined): string {
  if (typeof text !== 'string') return '';
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export interface SatDownMemory {
  /** The table this memory belongs to. A new table starts a new memory. */
  tableId: string | null;
  /** False until the first roster of this table session has been seen. */
  primed: boolean;
  /** Everyone seated at the last look. */
  seated: Set<string>;
  /** Noted players already announced this table session. */
  announced: Set<string>;
}

export const newSatDownMemory = (tableId: string | null): SatDownMemory => ({
  tableId,
  primed: false,
  seated: new Set(),
  announced: new Set(),
});

export interface SatDownInput {
  /** Everyone seated now (hero included; the rule leaves the viewer out). */
  players: readonly (NoteSeat | null | undefined)[];
  /** The viewer's noted opponents: empty at an anonymous table. */
  noted: ReadonlyMap<string, string>;
  viewerId: string | null | undefined;
  /**
   * The roster on screen is this table's real roster (the first engine
   * snapshot has landed). Until then nothing is remembered and nobody is
   * announced, so the players already seated when the table opens are never
   * mistaken for arrivals.
   */
  rosterReady: boolean;
}

/**
 * Who to announce as "sat down" on this look, and the memory to carry.
 * Mutates and returns `memory` (it lives in a ref), and returns the players
 * to announce, each at most once per table session.
 *
 * - The first ready roster only primes the memory: the post-its already mark
 *   those players.
 * - A player is an arrival when they are seated now and were not at the last
 *   look. A re-render or a repeated engine frame changes nothing.
 * - A noted arrival is announced once per table session, however many times
 *   they stand up and sit back down, and never the viewer.
 * - A note written on a player who is already seated announces nobody: only
 *   an arrival does.
 */
export function noteSatDownArrivals(
  memory: SatDownMemory,
  input: SatDownInput
): { id: string; name: string }[] {
  if (!input.rosterReady) return [];
  const now = new Map<string, string>();
  for (const player of input.players) {
    if (player?.id) now.set(player.id, (player.name || '').trim());
  }
  const arrivals: { id: string; name: string }[] = [];
  if (memory.primed) {
    for (const [id, name] of now) {
      if (memory.seated.has(id)) continue;
      if (id === input.viewerId) continue;
      if (!input.noted.has(id)) continue;
      if (memory.announced.has(id)) continue;
      memory.announced.add(id);
      arrivals.push({ id, name });
    }
  }
  memory.primed = true;
  memory.seated = new Set(now.keys());
  return arrivals;
}

/** The toast's words. Title Case by construction; the name is the player's own. */
export function noteSatDownMessage(name: string): string {
  return `${name || 'A Player'} Sat Down. You Have A Note On This Player.`;
}
