/**
 * ONE-TAP READS (2026-12-03)
 *
 * While the clock runs there is no time to open the editor and type. The
 * opponent menu prints a row of reads; one tap adds that read to the
 * viewer's note on the player as a dated line ("Dec 3: Folds To Pressure").
 *
 * The write is `playerNotesService.appendNoteLine`, part of the one writer:
 * it creates the note when none exists, adds the line under the text that is
 * already there, never touches the tags or the colour, and writes nothing
 * when the note's last line is already this read with today's date. The seat
 * post-it appears from the service's own announcement, after the database
 * has confirmed.
 *
 * A failed read or write is reported here, once, before it is rethrown: the
 * menu that calls this only shows a toast (a law keeps the reporter out of
 * ThrowableSelector).
 */

import { reportError } from '../../utils/errorReporter';
import {
  PlayerNoteRuleError,
  playerNoteFailureStage,
  playerNotesService,
  type PlayerNoteWriteResult,
} from '../PlayerNotesService';

/** The reads the menu offers, in the order it prints them. */
export const QUICK_READS = [
  'Three Bets Light',
  'Calls Down Light',
  'Folds To Pressure',
  'Bluffs Rivers',
  'Slow Plays Big Hands',
  'Overvalues Top Pair',
] as const;

export type QuickRead = (typeof QUICK_READS)[number];

const KNOWN_READS: ReadonlySet<string> = new Set(QUICK_READS);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 3: Folds To Pressure", dated in the player's own time zone. */
export function quickReadLine(read: QuickRead, now: Date = new Date()): string {
  return `${MONTHS[now.getMonth()]} ${now.getDate()}: ${read}`;
}

export type QuickReadResult = PlayerNoteWriteResult & {
  /** False when the read was already the note's last line today: nothing was written. */
  added: boolean;
};

export async function addQuickRead(
  userId: string,
  targetUserId: string,
  read: QuickRead,
  now: Date = new Date()
): Promise<QuickReadResult> {
  if (!KNOWN_READS.has(read)) {
    throw new PlayerNoteRuleError('bad_target', `quick read: unknown read ${String(read)}`);
  }
  try {
    return await playerNotesService.appendNoteLine(userId, targetUserId, quickReadLine(read, now));
  } catch (error) {
    // A full note or a refused argument is not a failed write.
    if (!(error instanceof PlayerNoteRuleError)) {
      reportError(error, `playerNoteQuickReads.${playerNoteFailureStage(error) ?? 'write'}`);
    }
    throw error;
  }
}
