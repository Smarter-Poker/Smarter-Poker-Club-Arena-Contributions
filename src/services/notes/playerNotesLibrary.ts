/**
 * THE NOTES LIBRARY READS A PAGE, NOT THE WHOLE LIBRARY (2026-12-03)
 *
 * Until this date the library read every note the player holds in one query,
 * then searched and sorted the result in the browser. A player with a few
 * thousand notes downloaded all of their text to look at the first screen.
 *
 * The library now reads LIBRARY_PAGE_SIZE notes at a time, and the database
 * does the work:
 *
 *  - "Recently Updated" and "Recently Played Against" are an ORDER BY and a
 *    range on the player's own rows (never-played last, most recently updated
 *    first among equals, the note id as the final tie-break so a page never
 *    repeats or skips a row);
 *  - the search is a filter in the same query: the note's text (ILIKE), the
 *    note's tags (overlap with the known tags the words match), and the
 *    opponents whose table name matches;
 *  - the count the query returns is the number of notes that match, so the
 *    list knows whether there is more to show without reading it.
 *
 * THE ONE THING THE DATABASE CANNOT DO HERE IS A NAME. `player_notes` holds
 * an opponent's id, the name lives in `profiles`, and there is no relation
 * between the two that a browser query can order or filter through. So the
 * name sort and the name half of the search use a NAME INDEX: the ids of the
 * opponents the player holds a note on (ids only, the same 5,000 ceiling as
 * the seat markers' read) and their current table names, read in chunks.
 * That is a few kilobytes for a thousand notes. The note text itself is still
 * read one page at a time, for the ids that page names. No new SQL was added
 * for any of this.
 */

import { supabase } from '../../lib/supabase';
import {
  playerDisplayName,
  PLAYER_NAME_COLUMNS,
  type NameableProfile,
} from '../../utils/playerDisplayName';
import { LABEL_TO_HEX, PLAYER_TAGS } from '../PlayerNotesService';
import { HUD_QUICK_TAGS } from '../playerHud/hudNoteTags';

/**
 * Every tag a search can match: the note dialog's catalogue and the Smarter HUD's quick tags (wave 3,
 * 2026-12-06), which the HUD Notes tab writes to the same column, so My Notes finds "Calls Too Much".
 */
const SEARCHABLE_TAGS: readonly string[] = [
  ...new Set<string>([...PLAYER_TAGS, ...HUD_QUICK_TAGS]),
];

export const LIBRARY_PAGE_SIZE = 50;
/** The same ceiling as PlayerNotesService.getNotedTargets. */
export const NAME_INDEX_CEILING = 5000;
/** How many opponents matched by NAME one search sends to the database. */
export const NAME_MATCH_CEILING = 150;
/** The longest search the library sends. */
export const SEARCH_MAX = 64;
const PROFILE_CHUNK = 200;

export type LibrarySort = 'updated' | 'name' | 'played';

export interface LibraryNote {
  id: string;
  targetUserId: string;
  targetName: string;
  targetAvatar?: string;
  note: string;
  tags: string[];
  /** Hex, for the card's swatch. */
  color: string;
  colorLabel: string;
  lastUpdated: string;
  /** When the viewer last held a seat at a table with this player; null until then. */
  lastSeen: string | null;
}

export interface LibraryPage {
  notes: LibraryNote[];
  /** How many of the player's notes match the search (all of them without one). */
  matched: number;
}

/** Opponent id to current table name, for every opponent the player has noted. */
export type NameIndex = ReadonlyMap<string, string>;

type ProfileRow = NameableProfile & { id: string; avatar_url?: string | null };

const ROW_COLUMNS = 'id, target_user_id, notes, tags, color_label, updated_at, last_seen_at';

export function normaliseSearch(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, SEARCH_MAX);
}

/** One value of a PostgREST `or=(...)` list, quoted so no character can end it. */
function quoted(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** `%text%` with the player's own `%`, `_` and `\` matched literally. */
function containsPattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/**
 * The search as one `or=(...)` filter: text, tags, names. Exported for the
 * unit test that pins what is sent.
 */
export function searchFilter(search: string, names: NameIndex | null): string {
  const needle = search.toLowerCase();
  const parts = [`notes.ilike.${quoted(containsPattern(search))}`];
  const tags = SEARCHABLE_TAGS.filter((tag) => tag.toLowerCase().includes(needle));
  if (tags.length > 0) parts.push(`tags.ov.{${tags.map(quoted).join(',')}}`);
  if (names) {
    const ids: string[] = [];
    for (const [id, name] of names) {
      if (name.toLowerCase().includes(needle)) ids.push(id);
      if (ids.length >= NAME_MATCH_CEILING) break;
    }
    if (ids.length > 0) parts.push(`target_user_id.in.(${ids.join(',')})`);
  }
  return parts.join(',');
}

async function readProfiles(ids: readonly string[], columns: string): Promise<ProfileRow[]> {
  const rows: ProfileRow[] = [];
  for (let start = 0; start < ids.length; start += PROFILE_CHUNK) {
    const { data, error } = await supabase
      .from('profiles')
      .select(columns)
      .in('id', ids.slice(start, start + PROFILE_CHUNK));
    if (error) throw error;
    rows.push(...((data ?? []) as unknown as ProfileRow[]));
  }
  return rows;
}

/**
 * The name index: every opponent the player holds a note on, with the name
 * the viewer already sees at the table. A failed read throws.
 */
export async function readNameIndex(userId: string): Promise<NameIndex> {
  const { data, error } = await supabase
    .from('player_notes')
    .select('target_user_id')
    .eq('user_id', userId)
    .not('target_user_id', 'is', null)
    .order('target_user_id', { ascending: true })
    .limit(NAME_INDEX_CEILING);
  if (error) throw error;
  const ids = (data ?? []).map((row) => row.target_user_id as string).filter(Boolean);
  const profiles = await readProfiles(ids, `id, ${PLAYER_NAME_COLUMNS}`);
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const index = new Map<string, string>();
  for (const id of ids) index.set(id, playerDisplayName(byId.get(id)));
  return index;
}

/** How many notes on players the viewer holds, in all. */
export async function countPlayerNotes(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from('player_notes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .not('target_user_id', 'is', null);
  if (error) throw error;
  return count ?? 0;
}

type NoteRow = {
  id: string;
  target_user_id: string;
  notes: string | null;
  tags: string[] | null;
  color_label: string | null;
  updated_at: string;
  last_seen_at?: string | null;
};

async function dress(rows: NoteRow[]): Promise<LibraryNote[]> {
  const ids = [...new Set(rows.map((row) => row.target_user_id).filter(Boolean))];
  const profiles =
    ids.length > 0
      ? await readProfiles(ids, `id, ${PLAYER_NAME_COLUMNS}, avatar_url:arena_avatar_url`)
      : [];
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  return rows.map((row) => {
    const label = row.color_label || 'none';
    return {
      id: row.id,
      targetUserId: row.target_user_id,
      targetName: playerDisplayName(byId.get(row.target_user_id)),
      targetAvatar: byId.get(row.target_user_id)?.avatar_url || undefined,
      note: row.notes || '',
      tags: row.tags || [],
      color: LABEL_TO_HEX[label] || LABEL_TO_HEX.none,
      colorLabel: label,
      lastUpdated: row.updated_at,
      lastSeen: row.last_seen_at ?? null,
    };
  });
}

export interface LibraryPageRequest {
  sort: LibrarySort;
  /** Already normalised (normaliseSearch). */
  search: string;
  offset: number;
  limit: number;
  /** Required for the name sort and for a search; null otherwise. */
  names: NameIndex | null;
}

/** One page of the library. A failed read throws; it is never an empty page. */
export async function readLibraryPage(
  userId: string,
  request: LibraryPageRequest
): Promise<LibraryPage> {
  const { sort, search, offset, limit, names } = request;
  const filter = search ? searchFilter(search, names) : null;

  if (sort === 'name') {
    const index = names ?? new Map<string, string>();
    let ids = [...index.keys()];
    if (filter) {
      // Which of the player's notes match: ids only, then ordered by name.
      const { data, error } = await supabase
        .from('player_notes')
        .select('target_user_id')
        .eq('user_id', userId)
        .not('target_user_id', 'is', null)
        .or(filter)
        .limit(NAME_INDEX_CEILING);
      if (error) throw error;
      const matching = new Set((data ?? []).map((row) => row.target_user_id as string));
      ids = ids.filter((id) => matching.has(id));
    }
    ids.sort(
      (a, b) =>
        (index.get(a) ?? '').localeCompare(index.get(b) ?? '', undefined, {
          sensitivity: 'base',
        }) || a.localeCompare(b)
    );
    const pageIds = ids.slice(offset, offset + limit);
    if (pageIds.length === 0) return { notes: [], matched: ids.length };
    const { data, error } = await supabase
      .from('player_notes')
      .select(ROW_COLUMNS)
      .eq('user_id', userId)
      .in('target_user_id', pageIds);
    if (error) throw error;
    const place = new Map(pageIds.map((id, position) => [id, position]));
    const rows = ((data ?? []) as NoteRow[])
      .slice()
      .sort((a, b) => (place.get(a.target_user_id) ?? 0) - (place.get(b.target_user_id) ?? 0));
    return { notes: await dress(rows), matched: ids.length };
  }

  let query = supabase
    .from('player_notes')
    .select(ROW_COLUMNS, { count: 'exact' })
    .eq('user_id', userId)
    .not('target_user_id', 'is', null);
  if (filter) query = query.or(filter);
  if (sort === 'played') {
    query = query.order('last_seen_at', { ascending: false, nullsFirst: false });
  }
  const { data, error, count } = await query
    .order('updated_at', { ascending: false })
    .order('id', { ascending: true })
    .range(offset, offset + limit - 1);
  if (error) throw error;
  const rows = (data ?? []) as NoteRow[];
  return { notes: await dress(rows), matched: count ?? rows.length };
}
