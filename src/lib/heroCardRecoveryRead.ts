/**
 * THE HOLE-CARD RECOVERY READ ASKS ONLY WHEN ITS ANSWER CAN BE PAINTED
 * (2026-12-05, Supabase cost programme round 2).
 *
 * The table page's bounded recovery poll (`fetchExistingHand` in
 * TablePage.tsx) reads the hero's own `table_hole_cards` row at 0 s, 0.6 s,
 * 1.2 s and 2 s after every HAND_STARTED, then every 5 s for up to two
 * minutes. Its answer is applied ONLY when the hero has a row in the player
 * list and that row holds no cards: the state updater refuses every other
 * case. But the request was sent regardless, so on a hand where the engine
 * socket had already delivered the cards (the normal case: the engine sends
 * them before it writes the row), every one of those reads was thrown away.
 * Measured on production 2026-12-05 18:35-18:45 UTC: 865 such reads from four
 * players in ten minutes, each one a PostgREST request and a pre-request hook
 * call.
 *
 * This predicate is that same apply rule, asked before the request instead of
 * after it. A hero who holds cards, or who is not seated in the list at all
 * (an observer, a sat-out row the engine dropped), gets nothing the read could
 * have given; a seated hero holding nothing is read exactly as before, on
 * exactly the same ladder, so the law that a player is never left blind
 * (tests/the-hero-always-holds-the-cards-they-were-dealt.law.test.ts) is
 * untouched.
 */
export interface HeroCardRecoveryPlayer {
  readonly id?: string | null;
  readonly holeCards?: ReadonlyArray<unknown> | null;
}

export function heroCardRecoveryReadCanApply(
  players: ReadonlyArray<HeroCardRecoveryPlayer | null | undefined>,
  userId: string
): boolean {
  const hero = players.find((p) => !!p && p.id === userId);
  if (!hero) return false;
  return !(hero.holeCards && hero.holeCards.length > 0);
}
