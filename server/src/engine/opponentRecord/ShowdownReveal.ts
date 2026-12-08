/**
 * THE SHOWDOWN REVEAL: the ONE card input of the one opponent record (option opponentRecordIsOnePerPlayer, default
 * OFF; lane SEATJOIN, bar SJ16, lead ruling (a) 2026-12-05).
 *
 * The record may learn what a player's wagers were shown to be, and nothing else about cards. The only holdings it
 * ever sees are the ones the hand itself made public at showdown, which every player at the table saw:
 *  - a player counts as shown only when the hand's showdown list names him with `mucked: false` (strictly; a missing
 *    flag, a mucked entry or no entry reveals nothing);
 *  - his holding is taken from the hand's stored reveal (the accepted hand's `hole_cards`, which the hand writer fills
 *    from the showdown results only; or the hands page's `showdown_reveal`, which the database restricts the same way);
 *  - nothing else is read: never the dealt roster's cards, never a Horse's private dealt cards, never a fold-win's
 *    hand (no showdown entry), never an uncalled bettor's hand.
 * The record then keeps only DERIVED counts (bar SJ17): no card leaves this function into a stored record.
 * Law: anOpponentRecordLearnsOnlyShownCards.law.test.ts (source scan, mutation-checked, and real hand shapes).
 */

/** Revealed holdings by lower-case user id; empty when the hand made nothing public. */
export type ShowdownReveal = ReadonlyMap<string, readonly unknown[]>;

const EMPTY: ShowdownReveal = new Map();

function record(x: unknown): Record<string, unknown> | null {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

/** The holdings the hand revealed at showdown, unmucked entries only. Pure; never throws. */
export function showdownRevealOf(row: unknown): ShowdownReveal {
  const r = record(row);
  if (!r || !Array.isArray(r.showdown)) return EMPTY;
  const shownBy = new Set<string>();
  for (const e of r.showdown) {
    const entry = record(e);
    if (entry && entry.mucked === false && typeof entry.user_id === 'string')
      shownBy.add(entry.user_id.toLowerCase());
  }
  if (shownBy.size === 0) return EMPTY;
  const stored = record(r.showdown_reveal) ?? record(r.hole_cards);
  if (!stored) return EMPTY;
  const out = new Map<string, readonly unknown[]>();
  for (const [uid, holding] of Object.entries(stored)) {
    const low = uid.toLowerCase();
    if (shownBy.has(low) && Array.isArray(holding) && holding.length > 0)
      out.set(low, Object.freeze([...holding]));
  }
  return out;
}
