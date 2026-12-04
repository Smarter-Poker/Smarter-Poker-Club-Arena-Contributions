/**
 * The seat's post-it, drawn small beside a note's words on the felt
 * (2026-12-03): the same three paths, outline and colours as the marker on
 * the seat (SeatSlot `.seat__note-marker`), so the preview and the decision
 * strip read as that post-it opened out. Decoration only: the words beside it
 * say whose note it is.
 */
import '../SeatSlot.css';
import './SeatNotes.css';

/** The labels SeatSlot.css tints. Anything else wears the default brass. */
const TINTED = new Set(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);

export function SeatNoteGlyph({ color }: { color?: string | null }) {
  // The seat marker's modifier: it carries the paint tokens and nothing else.
  const tint = color && TINTED.has(color) ? ` seat__note-marker--${color}` : '';
  return (
    <span className={`seat-note-glyph${tint}`} aria-hidden="true">
      <svg viewBox="0 0 16 16" focusable="false">
        <path
          d="M2.2 1.6h11.6c.6 0 1 .4 1 1v8.1L10.7 14.8H2.2c-.6 0-1-.4-1-1V2.6c0-.6.4-1 1-1z"
          fill="var(--sp-note-face, #d6ad52)"
          stroke="var(--sp-note-edge, #14110a)"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <path
          d="M14.8 10.7l-4.1 4.1v-3.1c0-.6.4-1 1-1h3.1z"
          fill="var(--sp-note-fold, #8a6d2a)"
          stroke="var(--sp-note-edge, #14110a)"
          strokeWidth="0.6"
          strokeLinejoin="round"
        />
        <path
          d="M3.8 5.2h7.4M3.8 7.6h7.4M3.8 10h4.6"
          stroke="var(--sp-note-ink, #2a2208)"
          strokeWidth="1.1"
          strokeLinecap="round"
          fill="none"
        />
      </svg>
    </span>
  );
}

export default SeatNoteGlyph;
