/**
 * ONE-TAP COLOUR TAG (2026-12-02)
 *
 * The opponent menu tags a player with a colour without opening the editor.
 *
 * Since 2026-12-03 this file writes nothing itself. The write is
 * `playerNotesService.setNoteColor`, one of the five methods of the one
 * writer (see "THE ONE WRITER" in PlayerNotesService), which keeps the rules
 * this row has always had:
 *  - no row yet: a colour creates one with empty text and that colour; "none"
 *    writes nothing, because a blank note must not exist;
 *  - a row exists: only `color_label` (and the row's `updated_at`) is written.
 *    The text and the tags are never part of the payload, so a tap here can
 *    never overwrite what the player typed in the editor;
 *  - "none" on a row with no text and no tags removes the row;
 *  - the read that decides between those is checked: a failed read throws, it
 *    is never treated as "no note yet";
 *  - subscribers are told only after the database has confirmed the write.
 *
 * What stays here is the menu's side of it: the six colours it prints, and
 * the report. A failed tag is reported here, once, before it is rethrown. The
 * menu that calls this only shows a toast (a law keeps the reporter out of
 * ThrowableSelector), so without this a failed tag left no record.
 */

import { reportError } from '../utils/errorReporter';
import {
  NOTE_COLORS,
  PlayerNoteRuleError,
  playerNoteFailureStage,
  playerNotesService,
  type PlayerNoteWriteResult,
} from './PlayerNotesService';

/** The six colours a player can tag with, in the order the menu prints them. */
export const QUICK_TAG_COLORS = NOTE_COLORS.filter((color) => color.value !== 'none');

export type QuickTagResult = PlayerNoteWriteResult;

export async function quickTagPlayerColor(
  userId: string,
  targetUserId: string,
  colorLabel: string
): Promise<QuickTagResult> {
  try {
    return await playerNotesService.setNoteColor(userId, targetUserId, colorLabel);
  } catch (error) {
    // A refused argument is the caller's mistake, not a failed write.
    if (!(error instanceof PlayerNoteRuleError)) {
      reportError(error, `playerNoteQuickTag.${playerNoteFailureStage(error) ?? 'write'}`);
    }
    throw error;
  }
}
