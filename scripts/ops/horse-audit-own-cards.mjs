/**
 * A HORSE'S OWN DEALT CARDS FOR THE AUDIT OF ITS OWN DECISIONS (opt-in; read-only; Horses only).
 *
 * Why: a Horse that folds preflop leaves no shown cards (hand_history.hole_cards keeps showdown hands) and no fact row
 * cards (ca_hand_facts.hole_cards is null unless chips went in), so the PLO and Hold'em hand audits could not grade any
 * Horse preflop fold: 4,402 of them in the 96-hour WooWoo audit of 2026-12-01. The cards were recorded all along,
 * since 2026-11-20 19:12Z, in smarter_private.horse_dealt_hole_cards (migration 20261120014240, #11511): every Horse's
 * dealt cards for every hand, written after the hand is accepted (never on the decision path), Horses only, service
 * role only. The audits simply never read it. This module is the one place they do.
 *
 * Rules (pinned by tests/horse-dealt-hole-cards-stay-private.law.test.ts and
 * tests/horse-audit-own-cards-are-horses-only.law.test.ts):
 *   1. The SQL joins profiles.is_horse IS TRUE again: a non-Horse row could never leave the database.
 *   2. It is read only through the audits' read-only route (supabase db query behind SET TRANSACTION READ ONLY).
 *   3. In the audit a Horse's own cards are used ONLY as the hero's cards in the grade of that Horse's own decision.
 *      They never enter another seat's price, range or hindsight (that would be grading with unshown cards).
 *   4. ownCardsOf keeps an entry only for a seat the hand's own player list marks as a Horse (second lock).
 */

/** The SQL expression (a jsonb object user id -> card strings) for one hand row aliased `handAlias`. */
export function horseOwnCardsSql(handAlias = 'h') {
  if (!/^[a-z]+$/.test(handAlias)) throw new Error('handAlias must be a plain alias');
  return `(select jsonb_object_agg(c.user_id::text, to_jsonb(c.hole_cards))
    from smarter_private.horse_dealt_hole_cards c
    join public.profiles hp on hp.id = c.user_id and hp.is_horse is true
   where c.hand_id = ${handAlias}.id)`;
}

/**
 * user id -> parsed cards, ONLY for user ids in `horseUids` (the hand's seats flagged as Horses) whose every card
 * parses to a distinct card; `want` lists the allowed hole-card counts (Hold'em [2], Omaha [4, 5]).
 */
export function ownCardsOf(raw, horseUids, parse, want) {
  const out = new Map();
  if (!raw || typeof raw !== 'object') return out;
  for (const [uid, cs] of Object.entries(raw)) {
    if (!horseUids.has(uid) || !Array.isArray(cs) || !want.includes(cs.length)) continue;
    const cards = cs.map(parse);
    if (cards.every((c) => typeof c === 'number' && c >= 0) && new Set(cards).size === cards.length)
      out.set(uid, cards);
  }
  return out;
}
