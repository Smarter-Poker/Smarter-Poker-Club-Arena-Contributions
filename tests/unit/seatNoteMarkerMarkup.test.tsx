/**
 * THE POST-IT, FROM THE REAL SEAT (2026-12-02).
 *
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts measures the
 * marker in Chromium and WebKit on a seat built from the real stylesheets,
 * but it writes the seat's markup by hand. This renders the real SeatSlot and
 * holds that copy to it: where the marker lives, when it is painted, the
 * colour class it carries, and byte for byte what the browser spec draws.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import SeatSlot, { type SeatPlayer } from '../../src/components/table/SeatSlot';
import { noteMarkerMarkup } from '../e2e/support/noteMarkerMarkup';

const opponent: SeatPlayer = {
  id: 'opponent',
  name: 'Mongo',
  stack: 1000,
  status: 'away',
  isHero: false,
  showCards: false,
};

const seat = (props: Partial<React.ComponentProps<typeof SeatSlot>> = {}) =>
  render(<SeatSlot seatNumber={3} player={opponent} position="CO" isActive={false} {...props} />)
    .container;

afterEach(cleanup);

describe('the post-it marker on the real seat', () => {
  it('is painted for a noted opponent, inside the avatar wrap', () => {
    const container = seat({ hasNote: true });
    const markers = container.querySelectorAll('.seat__note-marker');
    expect(markers).toHaveLength(1);
    const marker = markers[0];
    expect(marker.parentElement?.classList.contains('seat__avatar-wrap')).toBe(true);
    expect(marker.getAttribute('aria-label')).toBe('You Have A Note On This Player');
    // An uncoloured note carries no colour modifier: the brass default.
    expect(marker.className).toBe('seat__note-marker');
  });

  it('shares the avatar wrap with the status dot and the position badge, as the browser spec seats them', () => {
    const wrap = seat({ hasNote: true }).querySelector('.seat__avatar-wrap')!;
    for (const selector of ['.seat__note-marker', '.seat__status-dot', '.seat__position-badge']) {
      expect(wrap.querySelector(`:scope > ${selector}`), selector).not.toBeNull();
    }
    // The name plate is the wrap's sibling, not its child.
    expect(wrap.querySelector('.seat__info')).toBeNull();
    expect(wrap.parentElement?.querySelector('.seat__info')).not.toBeNull();
  });

  it('is absent without a note, and with hasNote left out', () => {
    expect(seat({ hasNote: false }).querySelector('.seat__note-marker')).toBeNull();
    expect(seat().querySelector('.seat__note-marker')).toBeNull();
  });

  it("is never painted on the hero's own seat", () => {
    const container = seat({ hasNote: true, player: { ...opponent, id: 'hero', isHero: true } });
    expect(container.querySelector('.seat__note-marker')).toBeNull();
  });

  it.each(['red', 'orange', 'yellow', 'green', 'blue', 'purple'])(
    'carries the %s colour modifier',
    (colour) => {
      const marker = seat({ hasNote: true, noteColor: colour }).querySelector(
        '.seat__note-marker'
      )!;
      expect(marker.classList.contains(`seat__note-marker--${colour}`)).toBe(true);
    }
  );

  it("'none' is the brass default, with no modifier", () => {
    const marker = seat({ hasNote: true, noteColor: 'none' }).querySelector('.seat__note-marker')!;
    expect(marker.className).toBe('seat__note-marker');
  });

  it('is exactly the markup the browser spec measures (tests/e2e/support/noteMarkerMarkup.ts)', () => {
    expect(seat({ hasNote: true }).querySelector('.seat__note-marker')!.outerHTML).toBe(
      noteMarkerMarkup()
    );
    expect(
      seat({ hasNote: true, noteColor: 'red' }).querySelector('.seat__note-marker')!.outerHTML
    ).toBe(noteMarkerMarkup('red'));
  });
});
