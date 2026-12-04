/**
 * THE NOTE AT THE DECISION (2026-12-03).
 *
 * When a noted opponent has bet or raised into the hero and the action is on
 * the hero, the first line of the hero's note on that opponent is printed in
 * one compact strip above the action buttons, for that decision only. The
 * note is most useful at exactly this moment, and it was two taps and a sheet
 * away.
 *
 * It is a reading, not a control: it takes no tap, so it can never steal one
 * from the buttons, the bet slider or the hero's cards, and it is laid out of
 * the flow so it moves and resizes nothing (measured at 375px in
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts). The table decides WHEN
 * (seatNoteLogic.facedAggressorSeat, never at an anonymous table, never the
 * hero's own seat); this prints what the viewer's own row says, and nothing
 * at all for a note with no text or a read that failed.
 */
import { SeatNoteGlyph } from './SeatNoteGlyph';
import { firstNoteLine } from './seatNoteLogic';
import { useSeatNoteText } from './useSeatNoteText';
import './SeatNotes.css';

export interface DecisionNoteStripProps {
  viewerId: string | null | undefined;
  /** The noted opponent the hero is facing, or null when there is none. */
  opponentId: string | null | undefined;
  opponentName: string;
  /** The note's colour label, from the table's marker feed. */
  color?: string | null;
}

export function DecisionNoteStrip({
  viewerId,
  opponentId,
  opponentName,
  color,
}: DecisionNoteStripProps) {
  const read = useSeatNoteText(viewerId, opponentId);
  if (!opponentId || read.status !== 'ready') return null;
  const line = firstNoteLine(read.note.note);
  if (!line) return null;
  return (
    <div
      className="decision-note-strip"
      role="note"
      aria-label={`Your Note On ${opponentName}: ${line}`}
      data-testid="decision-note-strip"
    >
      <SeatNoteGlyph color={color} />
      <span className="decision-note-strip__who">{opponentName}</span>
      <span className="decision-note-strip__line">{line}</span>
    </div>
  );
}

export default DecisionNoteStrip;
