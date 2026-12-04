/**
 * EXPORT AND IMPORT A PLAYER'S NOTES (2026-12-03)
 *
 * EXPORT writes every note the viewer holds on another player to one JSON
 * file: the note (text, tags, colour, its dates) and, so the file can be
 * read by a person, the opponent's current table name. The name is the one
 * the viewer already sees at every table; nothing else about another player
 * is read or written.
 *
 * IMPORT reads such a file back. The rules, in order:
 *
 *  1. THE FILE is refused whole when it is not this format: not JSON, not
 *     our `format` and `version`, no `notes` list, or more rows than a
 *     library can hold. Nothing is written.
 *  2. EACH ROW is validated on its own: the opponent id is a uuid and is not
 *     the viewer, the colour is one of the seven labels, every tag is one of
 *     the known tags, the text is within the cap, and the row is not blank.
 *     A row that fails is skipped and counted; nothing is written for it.
 *     A second row for the same opponent in one file is skipped too.
 *  3. THE OPPONENT MUST STILL EXIST. Rows for players who no longer have a
 *     profile are skipped and counted.
 *  4. THE MERGE never overwrites. With no note on that opponent the row is
 *     created as it stands. With one already there:
 *       - text: kept as it is when the imported text is empty or is already
 *         part of it; otherwise the imported text is ADDED on a new line
 *         under the existing text. When the two together would pass the cap
 *         the row is skipped and counted, never trimmed;
 *       - tags: the existing tags, then any imported tag not already there;
 *       - colour: the existing colour, unless the note has none, in which
 *         case the imported colour is taken.
 *     A row that would change nothing is counted as unchanged and not sent.
 *  5. EVERY WRITE goes through `playerNotesService.saveNote`, the one
 *     writer, one row at a time. A row whose write fails is counted as
 *     failed and the import goes on; the rows before it stay written.
 */

import { supabase } from '../../lib/supabase';
import { downloadBlob } from '../../utils/downloadCsv';
import { reportError } from '../../utils/errorReporter';
import { NOTE_COLORS, NOTE_TEXT_MAX, PLAYER_TAGS, playerNotesService } from '../PlayerNotesService';
import { readNameIndex } from './playerNotesLibrary';

export const NOTES_FILE_FORMAT = 'smarter-poker-player-notes';
export const NOTES_FILE_VERSION = 1;
/** The same ceiling as the library's name index. */
export const NOTES_FILE_MAX_ROWS = 5000;
/** A file larger than this is refused before it is parsed. */
export const NOTES_FILE_MAX_BYTES = 12 * 1024 * 1024;
const READ_CHUNK = 1000;
const LOOKUP_CHUNK = 200;

export interface ExportedNote {
  targetUserId: string;
  /** The opponent's current table name, for reading. Ignored on import. */
  name: string;
  text: string;
  tags: string[];
  colorLabel: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastPlayedAt: string | null;
}

export interface NotesFile {
  format: typeof NOTES_FILE_FORMAT;
  version: typeof NOTES_FILE_VERSION;
  exportedAt: string;
  notes: ExportedNote[];
}

/** Every note the viewer holds, read in pages by id. A failed read throws. */
export async function buildNotesExport(userId: string, now: Date = new Date()): Promise<NotesFile> {
  const names = await readNameIndex(userId);
  const notes: ExportedNote[] = [];
  let after: string | null = null;
  for (;;) {
    let query = supabase
      .from('player_notes')
      .select('id, target_user_id, notes, tags, color_label, created_at, updated_at, last_seen_at')
      .eq('user_id', userId)
      .not('target_user_id', 'is', null);
    if (after) query = query.gt('id', after);
    const { data, error } = await query.order('id', { ascending: true }).limit(READ_CHUNK);
    if (error) throw error;
    const rows = data ?? [];
    for (const row of rows) {
      const targetUserId = row.target_user_id as string;
      notes.push({
        targetUserId,
        name: names.get(targetUserId) ?? 'Player',
        text: (row.notes as string | null) || '',
        tags: ((row.tags as string[] | null) || []).slice(),
        colorLabel: (row.color_label as string | null) || 'none',
        createdAt: (row.created_at as string | null) ?? null,
        updatedAt: (row.updated_at as string | null) ?? null,
        lastPlayedAt: (row.last_seen_at as string | null) ?? null,
      });
    }
    if (rows.length < READ_CHUNK) break;
    after = rows[rows.length - 1].id as string;
  }
  return {
    format: NOTES_FILE_FORMAT,
    version: NOTES_FILE_VERSION,
    exportedAt: now.toISOString(),
    notes,
  };
}

/** "smarter-poker-player-notes-2026-12-03.json" */
export function notesExportFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${NOTES_FILE_FORMAT}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/**
 * Hands the file to the player through the app's one door for files
 * (utils/downloadCsv): a download on the web, the share sheet inside the
 * native app, where a download attribute does nothing. False when the file
 * could not be handed over.
 */
export function downloadNotesFile(file: NotesFile, name: string = notesExportFileName()): boolean {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  return downloadBlob(name, blob);
}

export type RowRefusal =
  | 'not_an_object'
  | 'bad_player_id'
  | 'own_seat'
  | 'bad_colour'
  | 'bad_tags'
  | 'text_too_long'
  | 'blank'
  | 'repeated_player';

export interface ImportRow {
  targetUserId: string;
  text: string;
  tags: string[];
  colorLabel: string;
}

export type ParsedNotesFile =
  | { ok: false; reason: 'not_json' | 'wrong_format' | 'too_many_rows' }
  | { ok: true; rows: ImportRow[]; refused: Array<{ index: number; reason: RowRefusal }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOUR_LABELS = new Set(NOTE_COLORS.map((color) => color.value));
const KNOWN_TAGS = new Set(PLAYER_TAGS);

function validateRow(raw: unknown, viewerId: string): ImportRow | RowRefusal {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not_an_object';
  const row = raw as Record<string, unknown>;
  const id = row.targetUserId;
  if (typeof id !== 'string' || !UUID.test(id)) return 'bad_player_id';
  const targetUserId = id.toLowerCase();
  if (targetUserId === viewerId.toLowerCase()) return 'own_seat';
  const colorLabel =
    row.colorLabel === undefined || row.colorLabel === null ? 'none' : row.colorLabel;
  if (typeof colorLabel !== 'string' || !COLOUR_LABELS.has(colorLabel)) return 'bad_colour';
  const rawTags = row.tags === undefined || row.tags === null ? [] : row.tags;
  if (!Array.isArray(rawTags)) return 'bad_tags';
  const tags: string[] = [];
  for (const tag of rawTags) {
    if (typeof tag !== 'string' || !KNOWN_TAGS.has(tag)) return 'bad_tags';
    if (!tags.includes(tag)) tags.push(tag);
  }
  const rawText = row.text === undefined || row.text === null ? '' : row.text;
  if (typeof rawText !== 'string') return 'text_too_long';
  const text = rawText.trim();
  if (text.length > NOTE_TEXT_MAX) return 'text_too_long';
  if (text === '' && tags.length === 0 && colorLabel === 'none') return 'blank';
  return { targetUserId, text, tags, colorLabel };
}

/** Rules 1 and 2. Pure: reads nothing and writes nothing. */
export function parseNotesFile(contents: string, viewerId: string): ParsedNotesFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'wrong_format' };
  }
  const file = parsed as Record<string, unknown>;
  if (
    file.format !== NOTES_FILE_FORMAT ||
    file.version !== NOTES_FILE_VERSION ||
    !Array.isArray(file.notes)
  ) {
    return { ok: false, reason: 'wrong_format' };
  }
  if (file.notes.length > NOTES_FILE_MAX_ROWS) return { ok: false, reason: 'too_many_rows' };
  const rows: ImportRow[] = [];
  const refused: Array<{ index: number; reason: RowRefusal }> = [];
  const seen = new Set<string>();
  file.notes.forEach((raw, index) => {
    const row = validateRow(raw, viewerId);
    if (typeof row === 'string') {
      refused.push({ index, reason: row });
      return;
    }
    if (seen.has(row.targetUserId)) {
      refused.push({ index, reason: 'repeated_player' });
      return;
    }
    seen.add(row.targetUserId);
    rows.push(row);
  });
  return { ok: true, rows, refused };
}

export type MergeOutcome =
  | { action: 'create' | 'merge'; text: string; tags: string[]; colorLabel: string }
  | { action: 'unchanged' }
  | { action: 'too_long' };

/** Rule 4. Pure. `existing` is null when the viewer holds no note on the player. */
export function mergeImportedNote(
  existing: { text: string; tags: string[]; colorLabel: string } | null,
  incoming: ImportRow
): MergeOutcome {
  if (!existing) {
    return {
      action: 'create',
      text: incoming.text,
      tags: incoming.tags,
      colorLabel: incoming.colorLabel,
    };
  }
  const kept = existing.text.trim();
  const text =
    incoming.text === '' || kept.includes(incoming.text)
      ? kept
      : kept
        ? `${kept}\n${incoming.text}`
        : incoming.text;
  if (text.length > NOTE_TEXT_MAX) return { action: 'too_long' };
  const tags = [...existing.tags, ...incoming.tags.filter((tag) => !existing.tags.includes(tag))];
  const colorLabel = existing.colorLabel === 'none' ? incoming.colorLabel : existing.colorLabel;
  if (text === kept && tags.length === existing.tags.length && colorLabel === existing.colorLabel) {
    return { action: 'unchanged' };
  }
  return { action: 'merge', text, tags, colorLabel };
}

export interface ImportSummary {
  created: number;
  merged: number;
  unchanged: number;
  /** Rows the file's own validation refused. */
  invalid: number;
  /** Rows for a player who no longer has a profile. */
  missingPlayer: number;
  /** Rows whose text, added to the existing note, would pass the cap. */
  tooLong: number;
  /** Rows whose write the database refused. */
  failed: number;
}

/**
 * Rules 3 to 5. The two lookups (who still exists, what the viewer already
 * holds) are checked: a failed lookup throws before anything is written.
 */
export async function importNotes(
  userId: string,
  parsed: Extract<ParsedNotesFile, { ok: true }>
): Promise<ImportSummary> {
  const summary: ImportSummary = {
    created: 0,
    merged: 0,
    unchanged: 0,
    invalid: parsed.refused.length,
    missingPlayer: 0,
    tooLong: 0,
    failed: 0,
  };
  const ids = parsed.rows.map((row) => row.targetUserId);
  const living = new Set<string>();
  const held = new Map<string, { text: string; tags: string[]; colorLabel: string }>();
  for (let start = 0; start < ids.length; start += LOOKUP_CHUNK) {
    const chunk = ids.slice(start, start + LOOKUP_CHUNK);
    const profiles = await supabase.from('profiles').select('id').in('id', chunk);
    if (profiles.error) throw profiles.error;
    for (const row of profiles.data ?? []) living.add(String(row.id).toLowerCase());
    const notes = await supabase
      .from('player_notes')
      .select('target_user_id, notes, tags, color_label')
      .eq('user_id', userId)
      .in('target_user_id', chunk);
    if (notes.error) throw notes.error;
    for (const row of notes.data ?? []) {
      held.set(String(row.target_user_id).toLowerCase(), {
        text: (row.notes as string | null) || '',
        tags: ((row.tags as string[] | null) || []).slice(),
        colorLabel: (row.color_label as string | null) || 'none',
      });
    }
  }

  for (const row of parsed.rows) {
    if (!living.has(row.targetUserId)) {
      summary.missingPlayer += 1;
      continue;
    }
    const outcome = mergeImportedNote(held.get(row.targetUserId) ?? null, row);
    if (outcome.action === 'unchanged') {
      summary.unchanged += 1;
      continue;
    }
    if (outcome.action === 'too_long') {
      summary.tooLong += 1;
      continue;
    }
    try {
      await playerNotesService.saveNote(userId, row.targetUserId, {
        text: outcome.text,
        tags: outcome.tags,
        colorLabel: outcome.colorLabel,
      });
      if (outcome.action === 'create') summary.created += 1;
      else summary.merged += 1;
    } catch (error) {
      // Reported once per import: the first refusal names the cause.
      if (summary.failed === 0) reportError(error, 'playerNotesTransfer.write');
      summary.failed += 1;
    }
  }
  return summary;
}

/** One sentence for the toast, Title Case, no dash. */
export function describeImport(summary: ImportSummary): string {
  const written = summary.created + summary.merged;
  const skipped = summary.invalid + summary.missingPlayer + summary.tooLong + summary.failed;
  const parts = [`${written.toLocaleString()} ${written === 1 ? 'Note' : 'Notes'} Imported`];
  if (summary.unchanged > 0) parts.push(`${summary.unchanged.toLocaleString()} Already Up To Date`);
  if (skipped > 0) parts.push(`${skipped.toLocaleString()} Skipped`);
  return `${parts.join(', ')}.`;
}
