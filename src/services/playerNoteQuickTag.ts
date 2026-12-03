/**
 * ONE-TAP COLOUR TAG (2026-12-02)
 *
 * The opponent menu tags a player with a colour without opening the editor.
 * This is the one writer behind that row. It lives beside PlayerNotesService
 * rather than inside it so the menu's write path can change without touching
 * the service the seat marker reads.
 *
 * The rules it keeps:
 *  - no row yet: a colour creates one with empty text and that colour; "none"
 *    writes nothing, because a blank note must not exist (see "A BLANK SAVE IS
 *    A CLEAR" in PlayerNotesPanel);
 *  - a row exists: only `color_label` (and the row's `updated_at`) is written.
 *    The text and the tags are never part of the payload, so a tap here can
 *    never overwrite what the player typed in the editor;
 *  - "none" on a row with no text and no tags removes the row;
 *  - the read that decides between those is checked: a failed read throws, it
 *    is never treated as "no note yet";
 *  - subscribers are told only after the database has confirmed the write;
 *  - a failed read or write is reported here, once, before it is rethrown.
 *    The menu that calls this only shows a toast (a law keeps the reporter out
 *    of ThrowableSelector), so without this a failed tag left no record.
 */

import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import { NOTE_COLORS, playerNotesService } from './PlayerNotesService';

/** The six colours a player can tag with, in the order the menu prints them. */
export const QUICK_TAG_COLORS = NOTE_COLORS.filter((color) => color.value !== 'none');

const VALID_LABELS = new Set(NOTE_COLORS.map((color) => color.value));

export interface QuickTagResult {
  /** Whether a note on this opponent exists after the tap. */
  hasNote: boolean;
  /** The colour label the note now carries ('none' when it has no colour or no note). */
  colorLabel: string;
  /** The note's text, untouched by the tap ('' for a new or removed note). */
  text: string;
  /** The note's tags, untouched by the tap. */
  tags: string[];
}

export async function quickTagPlayerColor(
  userId: string,
  targetUserId: string,
  colorLabel: string
): Promise<QuickTagResult> {
  if (!userId || !targetUserId) throw new Error('quick tag: a viewer and an opponent are required');
  if (userId === targetUserId) throw new Error('quick tag: a player cannot tag their own seat');
  if (!VALID_LABELS.has(colorLabel)) throw new Error(`quick tag: unknown colour ${colorLabel}`);

  const { data: existing, error: readError } = await supabase
    .from('player_notes')
    .select('id, notes, tags')
    .eq('user_id', userId)
    .eq('target_user_id', targetUserId)
    .maybeSingle();
  // A failed read is not "no note yet": inserting on it could collide with a
  // note the player already holds, and deleting on it could remove one.
  if (readError) {
    reportError(readError, 'playerNoteQuickTag.read');
    throw readError;
  }

  const text = (existing?.notes as string | null) || '';
  const tags = ((existing?.tags as string[] | null) || []).slice();

  if (!existing) {
    if (colorLabel === 'none') {
      return { hasNote: false, colorLabel: 'none', text: '', tags: [] };
    }
    const { error } = await supabase.from('player_notes').insert({
      user_id: userId,
      target_user_id: targetUserId,
      notes: '',
      color_label: colorLabel,
      tags: [],
    });
    if (error) {
      reportError(error, 'playerNoteQuickTag.insert');
      throw error;
    }
    playerNotesService.clearCache();
    playerNotesService.notifyChanged({ userId, targetUserId, hasNote: true, colorLabel });
    return { hasNote: true, colorLabel, text: '', tags: [] };
  }

  if (colorLabel === 'none' && text.trim() === '' && tags.length === 0) {
    // deleteNote confirms with the database, then notifies hasNote: false.
    try {
      await playerNotesService.deleteNote(userId, targetUserId);
    } catch (error) {
      reportError(error, 'playerNoteQuickTag.delete');
      throw error;
    }
    playerNotesService.clearCache();
    return { hasNote: false, colorLabel: 'none', text: '', tags: [] };
  }

  const { error } = await supabase
    .from('player_notes')
    .update({ color_label: colorLabel, updated_at: new Date().toISOString() })
    .eq('id', existing.id as string)
    .eq('user_id', userId);
  if (error) {
    reportError(error, 'playerNoteQuickTag.update');
    throw error;
  }
  playerNotesService.clearCache();
  playerNotesService.notifyChanged({ userId, targetUserId, hasNote: true, colorLabel });
  return { hasNote: true, colorLabel, text, tags };
}
