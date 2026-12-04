/**
 * The post-it marker exactly as src/components/table/SeatSlot.tsx renders it,
 * for browser specs that build a seat from the real stylesheets without
 * mounting React (tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts).
 *
 * tests/unit/seatNoteMarkerMarkup.test.tsx renders the real SeatSlot and
 * compares its marker with this string, so the copy cannot drift from the
 * component unnoticed: change the component and that test names this file.
 *
 * Since 2026-12-03 the post-it is a control wherever the table paints it
 * (TablePage always gives it `onNoteOpen`), so this is the marker WITH its
 * button, named for the player. `noteMarkerPictureMarkup` is the marker a
 * surface without a handler still renders: a picture, no button.
 */
const GLYPH =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' +
  '<path d="M2.2 1.6h11.6c.6 0 1 .4 1 1v8.1L10.7 14.8H2.2c-.6 0-1-.4-1-1V2.6c0-.6.4-1 1-1z" fill="var(--sp-note-face, #d6ad52)" stroke="var(--sp-note-edge, #14110a)" stroke-width="1" stroke-linejoin="round"></path>' +
  '<path d="M14.8 10.7l-4.1 4.1v-3.1c0-.6.4-1 1-1h3.1z" fill="var(--sp-note-fold, #8a6d2a)" stroke="var(--sp-note-edge, #14110a)" stroke-width="0.6" stroke-linejoin="round"></path>' +
  '<path d="M3.8 5.2h7.4M3.8 7.6h7.4M3.8 10h4.6" stroke="var(--sp-note-ink, #2a2208)" stroke-width="1.1" stroke-linecap="round" fill="none"></path>' +
  '</svg>';

const modifier = (colour?: string) =>
  colour && colour !== 'none' ? ` seat__note-marker--${colour}` : '';

export function noteMarkerMarkup(colour?: string, playerName = 'Mongo'): string {
  const label = `Open Your Note On ${playerName}`;
  return (
    `<span class="seat__note-marker${modifier(colour)} seat__note-marker--opens">` +
    GLYPH +
    `<button type="button" class="seat__note-open" data-testid="seat-note-open" aria-label="${label}" title="${label}" aria-expanded="false"></button>` +
    '</span>'
  );
}

export function noteMarkerPictureMarkup(colour?: string): string {
  return (
    `<span class="seat__note-marker${modifier(colour)}" role="img" aria-label="You Have A Note On This Player" title="You Have A Note On This Player">` +
    GLYPH +
    '</span>'
  );
}
