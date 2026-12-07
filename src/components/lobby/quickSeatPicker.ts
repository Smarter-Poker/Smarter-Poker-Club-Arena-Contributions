import { cashBoardVisible } from './cashBoardVisibility';
import { cashEntry, type LobbyTableRow } from './lobbyEntries';

/**
 * Picks the best cash table for one-tap Quick Seat from the visible lobby list.
 *
 * Excludes tables the player is already seated at and any closed, deleted, or
 * join-locked rows. Prefers active cash tables (players > 0) with an open seat
 * (or a cluster/Lightning game with live players), breaking ties by highest
 * player count then input order. Falls back to the first available table in the
 * list for instant-open.
 */
export function pickQuickSeatTable<T extends LobbyTableRow>(
  tables: readonly T[],
  seatedTableIds?: ReadonlySet<string> | null
): T | null {
  let bestActive: T | null = null;
  let bestActivePlayers = -1;
  let firstAvailable: T | null = null;

  for (const table of tables) {
    if (seatedTableIds?.has(table.id)) continue;
    if (table.cluster_id && seatedTableIds?.has(table.cluster_id)) continue;
    if (!cashBoardVisible(table, true)) continue;

    const entry = cashEntry(table);
    if (entry.game?.switching || entry.game?.lightning?.joinsClosed) continue;

    if (!firstAvailable) {
      firstAvailable = table;
    }

    const players = Number(entry.players) || 0;
    const isClusterOrLightning = Boolean(entry.game);
    const maxPlayers = Number(entry.capacity || table.max_players) || 0;
    const hasOpenSeat = isClusterOrLightning || (maxPlayers > 0 && players < maxPlayers);

    if (players > 0 && hasOpenSeat && players > bestActivePlayers) {
      bestActive = table;
      bestActivePlayers = players;
    }
  }

  return bestActive ?? firstAvailable;
}
