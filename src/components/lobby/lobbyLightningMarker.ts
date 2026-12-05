/**
 * THE LOBBY'S LIGHTNING ROW MARKER: ONE DEFINITION, READ BY THE LOBBY AND BY
 * EVERY PRODUCTION SPEC THAT LOOKS FOR A LIGHTNING GAME (2026-12-04).
 *
 * A cash row carries `data-lightning="on"` only while its game is in Lightning
 * mode with Join Lightning on offer (lobbyEntries sets `game.lightning` only
 * then). Three production specs typed their own copy of that selector. This
 * file is now the only place the attribute and its value are written:
 * LobbyTable spreads `lobbyLightningMarker(entry)` on both row renderers and
 * tests/e2e/support/lightningLobbyRows.ts builds its selector from the same
 * constants. Pinned by tests/a-lightning-lobby-row-is-marked-in-one-place.law.test.tsx.
 *
 * Pure data: no React, no browser API, so Playwright and Vitest import it.
 */

export const LOBBY_LIGHTNING_ATTRIBUTE = 'data-lightning';
export const LOBBY_LIGHTNING_ON = 'on';

/** The phone row test id and the desktop row class a Lightning marker sits on. */
export const LOBBY_GAME_ROW_TESTID = 'lobby-game-row';
export const LOBBY_DESKTOP_ROW_CLASS = 'lt-row';
export const LOBBY_GAMES_CONTAINER_CLASS = 'club-home__games';

/** Structural, so this file never imports the lobby's entry model. */
interface MarkableEntry {
  kind: string;
  game?: { lightning?: unknown } | null;
}

export function isLobbyLightningRow(entry: MarkableEntry): boolean {
  return entry.kind === 'cash' && Boolean(entry.game?.lightning);
}

/** Spread on a lobby row: the marker while Lightning is on offer, nothing otherwise. */
export function lobbyLightningMarker(entry: MarkableEntry): {
  [LOBBY_LIGHTNING_ATTRIBUTE]?: typeof LOBBY_LIGHTNING_ON;
} {
  return isLobbyLightningRow(entry) ? { [LOBBY_LIGHTNING_ATTRIBUTE]: LOBBY_LIGHTNING_ON } : {};
}
