/**
 * THE POST-IT, FROM THE REAL SEAT (2026-12-02).
 *
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts measures the
 * marker in Chromium and WebKit on a seat built from the real stylesheets,
 * but it writes the seat's markup by hand. This renders the real SeatSlot and
 * holds that copy to it: where the marker lives, when it is painted, the
 * colour class it carries, and byte for byte what the browser spec draws.
 *
 * TAP THE POST-IT (2026-12-03). The marker is a picture until the table gives
 * it `onNoteOpen`; with it, the marker carries a real button named for the
 * player. Both forms are held here, and so is what a tap does: it calls the
 * handler with the button, and it never reaches the avatar or the seat.
 */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SeatSlot, { type SeatPlayer } from '../../src/components/table/SeatSlot';
import { noteMarkerMarkup, noteMarkerPictureMarkup } from '../e2e/support/noteMarkerMarkup';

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

  it('without a handler it is a picture: exactly the markup of a seat that cannot open a note', () => {
    expect(seat({ hasNote: true }).querySelector('.seat__note-marker')!.outerHTML).toBe(
      noteMarkerPictureMarkup()
    );
    expect(
      seat({ hasNote: true, noteColor: 'red' }).querySelector('.seat__note-marker')!.outerHTML
    ).toBe(noteMarkerPictureMarkup('red'));
    expect(seat({ hasNote: true }).querySelector('button')).toBeNull();
  });

  it('with a handler it is exactly the markup the browser spec measures (tests/e2e/support/noteMarkerMarkup.ts)', () => {
    const onNoteOpen = () => undefined;
    expect(seat({ hasNote: true, onNoteOpen }).querySelector('.seat__note-marker')!.outerHTML).toBe(
      noteMarkerMarkup()
    );
    expect(
      seat({ hasNote: true, noteColor: 'red', onNoteOpen }).querySelector('.seat__note-marker')!
        .outerHTML
    ).toBe(noteMarkerMarkup('red'));
  });
});

describe('the post-it is a control when the table gives it somewhere to go', () => {
  const open = (props: Partial<React.ComponentProps<typeof SeatSlot>> = {}) => {
    const onNoteOpen = vi.fn();
    const onAvatarClick = vi.fn();
    const onAction = vi.fn();
    const container = seat({ hasNote: true, onNoteOpen, onAvatarClick, onAction, ...props });
    const button = container.querySelector<HTMLButtonElement>('button.seat__note-open');
    return { container, button, onNoteOpen, onAvatarClick, onAction };
  };

  it('is a real button, named for the player, inside the marker and outside the avatar', () => {
    const { button, container } = open();
    expect(button).not.toBeNull();
    expect(button!.type).toBe('button');
    expect(button!.getAttribute('aria-label')).toBe('Open Your Note On Mongo');
    expect(button!.parentElement?.classList.contains('seat__note-marker')).toBe(true);
    // Never a control inside another: the avatar is the marker's sibling.
    expect(button!.closest('[role="button"]')).toBeNull();
    expect(container.querySelector('.seat__avatar[role="button"]')).not.toBeNull();
    // Keyboard reachable in document order: no tabindex games.
    expect(button!.hasAttribute('tabindex')).toBe(false);
    expect(button!.disabled).toBe(false);
    // The marker stops being an image when it holds a control.
    expect(button!.parentElement!.getAttribute('role')).toBeNull();
    expect(button!.parentElement!.getAttribute('aria-label')).toBeNull();
  });

  it('a tap calls the handler with the button and never fires the avatar or the seat', () => {
    const { button, onNoteOpen, onAvatarClick, onAction } = open();
    fireEvent.pointerDown(button!);
    fireEvent.mouseDown(button!);
    fireEvent.click(button!);
    expect(onNoteOpen).toHaveBeenCalledTimes(1);
    expect(onNoteOpen).toHaveBeenCalledWith(button);
    expect(onAvatarClick).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
  });

  it('a key pressed on it never reaches the table hotkeys, which listen on the window', () => {
    // useTableKeyboard binds Space, Enter and the action letters on `window`.
    // Enter or Space on the focused post-it must open the note and nothing else.
    const { button } = open();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    try {
      fireEvent.keyDown(button!, { key: 'Enter' });
      fireEvent.keyDown(button!, { key: ' ' });
      fireEvent.keyDown(button!, { key: 'f' });
      expect(seen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', seen);
    }
  });

  it('the avatar tap still opens the player menu, and only that', () => {
    const { container, onNoteOpen, onAvatarClick } = open();
    fireEvent.click(container.querySelector('.seat__avatar[role="button"]')!);
    expect(onAvatarClick).toHaveBeenCalledTimes(1);
    expect(onNoteOpen).not.toHaveBeenCalled();
  });

  it('says whether its preview is open', () => {
    expect(open().button!.getAttribute('aria-expanded')).toBe('false');
    expect(open({ noteOpen: true }).button!.getAttribute('aria-expanded')).toBe('true');
  });

  it('a seat that gains or loses the handler, or whose preview opens, re-renders', () => {
    const onNoteOpen = vi.fn();
    const view = render(
      <SeatSlot seatNumber={3} player={opponent} position="CO" isActive={false} hasNote />
    );
    expect(view.container.querySelector('.seat__note-open')).toBeNull();
    view.rerender(
      <SeatSlot
        seatNumber={3}
        player={opponent}
        position="CO"
        isActive={false}
        hasNote
        onNoteOpen={onNoteOpen}
      />
    );
    const button = view.container.querySelector('.seat__note-open')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    view.rerender(
      <SeatSlot
        seatNumber={3}
        player={opponent}
        position="CO"
        isActive={false}
        hasNote
        onNoteOpen={onNoteOpen}
        noteOpen
      />
    );
    expect(view.container.querySelector('.seat__note-open')!.getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it("never on the hero's own seat, handler or not", () => {
    const { container } = open({ player: { ...opponent, id: 'hero', isHero: true } });
    expect(container.querySelector('.seat__note-marker')).toBeNull();
    expect(container.querySelector('.seat__note-open')).toBeNull();
  });
});
