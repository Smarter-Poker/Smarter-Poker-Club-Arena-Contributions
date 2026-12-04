/**
 * THE SMARTER HUD: THE GAME FAMILIES IT SERVES (2026-12-03, lane ENGINE-GAMES). A list and three pure tests, no
 * parser and no store, so the pure adapter (PlayerHudFormatBuilder.ts) and the handler can name a family without
 * loading a hand parser. What each family is and how its hands are counted: PlayerHudGames.ts.
 */
import {
  HUD_FAMILIES,
  isHudFamily,
  type HudFamily,
} from '../../engine/opponentHud/OpponentHudProfile.js';

/** The rulesets served from the format profiles only (not kept in the lifetime profile). */
export const PLAYER_HUD_FORMAT_ONLY_FAMILIES = [
  'plo6',
  'plo8',
  'flh',
  'flo8',
  'pineapple',
  'short_deck',
] as const;
export type PlayerHudFormatOnlyFamily = (typeof PLAYER_HUD_FORMAT_ONLY_FAMILIES)[number];
export type PlayerHudFamily = HudFamily | PlayerHudFormatOnlyFamily;
/** every family the player HUD serves, lifetime families first */
export const PLAYER_HUD_FAMILIES: readonly PlayerHudFamily[] = Object.freeze([
  ...HUD_FAMILIES,
  ...PLAYER_HUD_FORMAT_ONLY_FAMILIES,
]);

export function isPlayerHudFormatOnlyFamily(x: unknown): x is PlayerHudFormatOnlyFamily {
  return (
    typeof x === 'string' && (PLAYER_HUD_FORMAT_ONLY_FAMILIES as readonly string[]).includes(x)
  );
}
export function isPlayerHudFamily(x: unknown): x is PlayerHudFamily {
  return isHudFamily(x) || isPlayerHudFormatOnlyFamily(x);
}

/** The family a table or hand variant is served under; null for a ruleset the HUD does not serve. */
export function playerHudFamilyForVariant(variant: unknown): PlayerHudFamily | null {
  if (typeof variant !== 'string') return null;
  const v = variant.trim().toLowerCase();
  return isPlayerHudFamily(v) ? v : null;
}
