/**
 * WHICH GAMES HAVE A PLAYER I HAVE NOTED SEATED (2026-12-03).
 *
 * The lobby filter "Players I Have Noted" narrows the board to games where
 * one of the viewer's noted opponents is sitting right now. The lobby's rows
 * carry player counts, not player ids, so the filter makes ONE read of open
 * seats for the viewer's noted ids (useNotedPlayersLobbyFilter) and this file
 * turns its rows into "which lobby entry is that".
 *
 * IT MUST NEVER SAY WHO SITS AT AN ANONYMOUS TABLE OR IN A LIGHTNING POOL.
 * At both, the engine publishes every seat as "Player <seat>". A filter that
 * kept such a game on the board, or printed a post-it on its row, would tell
 * the viewer a named opponent is in it. Two independent gates, and a game
 * passes only with both:
 *
 *   1. THE SEAT ROW. The read carries the seat's own table's `is_anonymous`.
 *      A row counts only when that is exactly `false`: `true`, null, or a
 *      table row the viewer may not read (no embed) all drop the seat.
 *   2. THE LOBBY ENTRY. `entryNoteKey` answers null, which matches nothing,
 *      for a cash entry that carries the Anonymous rule or whose own row
 *      does not say `is_anonymous: false` (the lobby's first paint does not
 *      carry the column, and unknown is not "no"), and for a game running as
 *      Lightning or switching into or out of it.
 *
 * A seat is matched to an entry by one key: `tournament:<id>` for a seat at a
 * tournament's table, `cluster:<id>` for a seat anywhere in a must-move game
 * (the board shows such a game as ONE row, its Main 1: R10), `table:<id>`
 * otherwise. Seats are never told apart by who the player is: a horse is a
 * player (CLAUDE.md 10.5).
 */

import type { NoteFilterValue } from '../../hooks/useNoteFilter';
import { passesNoteFilter } from '../../hooks/useNoteFilter';
import type { LobbyEntry } from './lobbyEntries';

/** Ids per request. 150 uuids keep the request line near 5.6 KB. */
export const NOTED_SEATS_CHUNK = 150;

/**
 * What the read selects. Each of these columns is already read by a signed-in
 * client: `table_id` and the `tables!table_seats_table_id_fkey` embed by the
 * lobby's own-seats read, `user_id` by the game drawer's seat map,
 * `tables.cluster_id` and `tables.is_anonymous` by the lobby's table read.
 * Row security (`seat_read_with_table_or_own`, 20261007034527) returns a seat
 * only where the viewer may read its table, which is the lobby's own scope.
 */
export const NOTED_SEATS_SELECT =
  'table_id, user_id, tables!table_seats_table_id_fkey(tournament_id, cluster_id, is_anonymous)';

export interface NotedSeatTable {
  tournament_id?: string | null;
  cluster_id?: string | null;
  is_anonymous?: boolean | null;
}

export interface NotedSeatRow {
  table_id?: string | null;
  user_id?: string | null;
  /** PostgREST hands a to-one embed over as an object; older shapes as a list. */
  tables?: NotedSeatTable | NotedSeatTable[] | null;
}

/**
 * The noted opponents the filter asks about, sorted so the same set is the
 * same request. Never the viewer's own id. Empty for 'all'.
 */
export function notedIdsFor(
  noted: ReadonlyMap<string, string>,
  filter: NoteFilterValue,
  viewerId: string | null
): string[] {
  if (filter === 'all' || !viewerId) return [];
  const ids: string[] = [];
  for (const [id, color] of noted) {
    if (id && id !== viewerId && passesNoteFilter(filter, color)) ids.push(id);
  }
  return ids.sort();
}

export function chunkIds(ids: readonly string[], size = NOTED_SEATS_CHUNK): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** The key a seat row files under, or null when the seat must not be counted. */
export function seatNoteKey(row: NotedSeatRow): string | null {
  if (!row || !row.table_id || !row.user_id) return null;
  const table = Array.isArray(row.tables) ? row.tables[0] : row.tables;
  // Gate 1: only a table the read itself proves is not anonymous.
  if (!table || table.is_anonymous !== false) return null;
  if (table.tournament_id) return `tournament:${table.tournament_id}`;
  if (table.cluster_id) return `cluster:${table.cluster_id}`;
  return `table:${row.table_id}`;
}

/** The key a lobby entry is matched by, or null when it must never match. */
export function entryNoteKey(entry: LobbyEntry): string | null {
  // Gate 2. The Anonymous medallion is how every lobby surface reads it.
  if (entry.rules.some((rule) => rule.key === 'anonymous')) return null;
  if (entry.kind === 'cash') {
    const raw = entry.raw as { is_anonymous?: boolean | null };
    if (raw.is_anonymous !== false) return null;
    if (entry.game) {
      if (entry.game.lightning || entry.game.switching) return null;
      if (entry.rules.some((rule) => rule.key.startsWith('lightning_'))) return null;
      return `cluster:${entry.game.id}`;
    }
    return `table:${entry.id}`;
  }
  /* A tournament's tables are not lobby rows, so there is nothing on the
     entry to prove; gate 1 proved each seat's own table. */
  return `tournament:${entry.id}`;
}

/**
 * Entry key -> the note colours of the noted players seated there, one per
 * player, in a stable order. Only ids in `ids` count (the read may be a
 * superset of the current colour), and each player counts once per game.
 */
export function notedColoursByEntryKey(
  rows: readonly NotedSeatRow[],
  ids: readonly string[],
  noted: ReadonlyMap<string, string>
): Map<string, string[]> {
  const wanted = new Set(ids);
  const players = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = seatNoteKey(row);
    const userId = row.user_id;
    if (!key || !userId || !wanted.has(userId) || !noted.has(userId)) continue;
    let seated = players.get(key);
    if (!seated) players.set(key, (seated = new Set()));
    seated.add(userId);
  }
  const out = new Map<string, string[]>();
  for (const [key, seated] of players) {
    out.set(
      key,
      [...seated].sort().map((id) => noted.get(id) ?? 'none')
    );
  }
  return out;
}
