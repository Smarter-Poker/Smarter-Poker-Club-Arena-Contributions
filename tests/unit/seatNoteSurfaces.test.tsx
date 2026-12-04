/**
 * THE NOTE ON THE FELT: the surfaces (2026-12-03).
 *
 * The preview a seat's post-it opens, the strip at the decision and the
 * sat-down toast, rendered from the real components with the notes service
 * answering from memory. The browser spec
 * (tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts) holds where
 * they sit and what they cover; this holds what they say and when:
 *
 *  - the text is the viewer's own row, a failed read prints no note text and
 *    is reported once, never toasted;
 *  - the preview never closes itself, closes on Escape and on an outside
 *    tap, and Edit Note opens the one app-level editor for that player;
 *  - the strip prints the first line and nothing for a wordless note;
 *  - the sat-down toast is spoken once, through useToast.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getNote, reportError, toast } = vi.hoisted(() => ({
  getNote: vi.fn(),
  reportError: vi.fn(),
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), clock: vi.fn() },
}));
const listeners = new Set<(change: Record<string, unknown>) => void>();

vi.mock('../../src/services/PlayerNotesService', () => ({
  playerNotesService: {
    getNote,
    subscribe: (listener: (change: Record<string, unknown>) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));

import { DecisionNoteStrip } from '../../src/components/table/notes/DecisionNoteStrip';
import { SeatNotePreview } from '../../src/components/table/notes/SeatNotePreview';
import { useNotedPlayerSatDown } from '../../src/components/table/notes/useNotedPlayerSatDown';
import { useSeatNotePreview } from '../../src/components/table/notes/useSeatNotePreview';
import { usePlayerNoteDialogStore } from '../../src/stores/usePlayerNoteDialogStore';

const note = (text: string, tags: string[] = []) => ({
  note: text,
  color: '#ef4444',
  tags,
  handsPlayed: 0,
  lastSeen: null,
});
// jsdom lays nothing out, so the card is never placed and stays hidden from
// the accessibility tree: the queries below ask for hidden elements too.
const settle = () => act(async () => void (await Promise.resolve()));

let anchor: HTMLButtonElement;
beforeEach(() => {
  anchor = document.createElement('button');
  document.body.append(anchor);
  getNote.mockReset();
  reportError.mockReset();
  for (const fn of Object.values(toast)) fn.mockReset();
  listeners.clear();
  usePlayerNoteDialogStore.setState({ target: null, library: false });
});
afterEach(() => {
  cleanup();
  anchor.remove();
  vi.useRealTimers();
});

const target = () => ({
  playerId: 'villain',
  playerName: 'Mongo',
  playerAvatar: 'https://smarter.poker/a.webp',
  anchor,
});

describe('the note preview', () => {
  it("prints the viewer's own note: the name, the tags and the text as written", async () => {
    getNote.mockResolvedValue(note('Calls light.\nNever bluff the river.', ['Station', 'Loose']));
    const onClose = vi.fn();
    render(<SeatNotePreview viewerId="me" target={target()} color="red" onClose={onClose} />);
    await settle();
    expect(getNote).toHaveBeenCalledWith('me', 'villain');
    const card = screen.getByTestId('seat-note-preview');
    expect(card.getAttribute('role')).toBe('dialog');
    expect(card.getAttribute('aria-label')).toBe('Your Note On Mongo');
    expect(card.getAttribute('data-note-read')).toBe('ready');
    expect(card.querySelector('.seat-note-preview__name')!.textContent).toBe('Mongo');
    expect(card.querySelector('.seat__note-marker--red')).not.toBeNull();
    expect(
      Array.from(card.querySelectorAll('.seat-note-preview__tag')).map((el) => el.textContent)
    ).toEqual(['Station', 'Loose']);
    expect(screen.getByTestId('seat-note-preview-text').textContent).toBe(
      'Calls light.\nNever bluff the river.'
    );
    expect(card.textContent).toContain('Only You Can See Your Notes');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a failed read prints no note text and no tags, is reported once and never toasted', async () => {
    getNote.mockRejectedValue(new Error('permission denied'));
    const view = render(
      <SeatNotePreview viewerId="me" target={target()} color="red" onClose={() => undefined} />
    );
    await settle();
    const card = screen.getByTestId('seat-note-preview');
    expect(card.getAttribute('data-note-read')).toBe('failed');
    expect(screen.queryByTestId('seat-note-preview-text')).toBeNull();
    expect(card.querySelector('.seat-note-preview__tag')).toBeNull();
    expect(card.textContent).toContain('This Note Could Not Be Read Right Now');
    // The editor is still one tap away: it reads the row itself.
    expect(screen.getByTestId('seat-note-preview-edit')).not.toBeNull();
    // Reported once for this player, however often the read is repeated.
    view.unmount();
    render(
      <SeatNotePreview viewerId="me" target={target()} color="red" onClose={() => undefined} />
    );
    await settle();
    expect(
      reportError.mock.calls.filter(([, where]) => where === 'useSeatNoteText.getNote')
    ).toHaveLength(1);
    for (const fn of Object.values(toast)) expect(fn).not.toHaveBeenCalled();
  });

  it('a note with a colour and no words says so, and prints no default text', async () => {
    getNote.mockResolvedValue(note('   '));
    render(
      <SeatNotePreview viewerId="me" target={target()} color="green" onClose={() => undefined} />
    );
    await settle();
    expect(screen.queryByTestId('seat-note-preview-text')).toBeNull();
    expect(screen.getByTestId('seat-note-preview').textContent).toContain(
      'No Text On This Note Yet'
    );
  });

  it('nothing is printed while the read is in flight', () => {
    getNote.mockReturnValue(new Promise(() => undefined));
    render(
      <SeatNotePreview viewerId="me" target={target()} color="red" onClose={() => undefined} />
    );
    const card = screen.getByTestId('seat-note-preview');
    expect(card.getAttribute('data-note-read')).toBe('loading');
    expect(screen.queryByTestId('seat-note-preview-text')).toBeNull();
    expect(card.textContent).not.toContain('No Text On This Note Yet');
  });

  it('never closes itself: ten minutes pass and it is still open', async () => {
    vi.useFakeTimers();
    getNote.mockResolvedValue(note('Calls light.'));
    const onClose = vi.fn();
    render(<SeatNotePreview viewerId="me" target={target()} color="red" onClose={onClose} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('seat-note-preview')).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes on Escape (and the key goes no further), on its X and on an outside tap', async () => {
    getNote.mockResolvedValue(note('Calls light.'));
    const onClose = vi.fn();
    render(<SeatNotePreview viewerId="me" target={target()} color="red" onClose={onClose} />);
    await settle();
    const seenByTable = vi.fn();
    window.addEventListener('keydown', seenByTable);
    fireEvent.keyDown(screen.getByTestId('seat-note-preview'), { key: 'Escape' });
    window.removeEventListener('keydown', seenByTable);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(seenByTable).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(anchor);

    fireEvent.click(document.querySelector('button[aria-label="Close Note Preview"]')!);
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('a tap inside the card, or on the post-it that toggles it, is not an outside tap', async () => {
    getNote.mockResolvedValue(note('Calls light.'));
    const onClose = vi.fn();
    render(<SeatNotePreview viewerId="me" target={target()} color="red" onClose={onClose} />);
    await settle();
    fireEvent.pointerDown(screen.getByTestId('seat-note-preview-text'));
    fireEvent.pointerDown(anchor);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Edit Note opens the one app-level editor for that player, then closes the card', async () => {
    getNote.mockResolvedValue(note('Calls light.'));
    const onClose = vi.fn();
    render(<SeatNotePreview viewerId="me" target={target()} color="red" onClose={onClose} />);
    await settle();
    fireEvent.click(screen.getByTestId('seat-note-preview-edit'));
    expect(usePlayerNoteDialogStore.getState().target).toEqual({
      targetUserId: 'villain',
      targetName: 'Mongo',
      targetAvatar: 'https://smarter.poker/a.webp',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reads the row again when the note is saved on this device', async () => {
    getNote.mockResolvedValueOnce(note('Old words.'));
    render(
      <SeatNotePreview viewerId="me" target={target()} color="red" onClose={() => undefined} />
    );
    await settle();
    expect(screen.getByTestId('seat-note-preview-text').textContent).toBe('Old words.');
    getNote.mockResolvedValueOnce(note('New words.'));
    act(() => {
      for (const listener of listeners)
        listener({ userId: 'me', targetUserId: 'someone-else', hasNote: true });
    });
    await settle();
    expect(getNote).toHaveBeenCalledTimes(1);
    act(() => {
      for (const listener of listeners)
        listener({ userId: 'me', targetUserId: 'villain', hasNote: true });
    });
    await settle();
    expect(screen.getByTestId('seat-note-preview-text').textContent).toBe('New words.');
  });
});

describe('which preview is open', () => {
  function Probe({ enabled }: { enabled: boolean }) {
    const control = useSeatNotePreview(enabled);
    return (
      <div>
        <output>{control.target?.playerId ?? 'none'}</output>
        <button onClick={() => control.toggle({ id: 'a', name: 'A' }, anchor)}>a</button>
        <button onClick={() => control.toggle({ id: 'b', name: 'B', avatar: 'x' }, anchor)}>
          b
        </button>
      </div>
    );
  }

  it('the post-it toggles its own card, and another post-it moves it', () => {
    render(<Probe enabled />);
    const shown = () => document.querySelector('output')!.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'a' }));
    expect(shown()).toBe('a');
    fireEvent.click(screen.getByRole('button', { name: 'b' }));
    expect(shown()).toBe('b');
    fireEvent.click(screen.getByRole('button', { name: 'b' }));
    expect(shown()).toBe('none');
  });

  it('an anonymous table reports no target, even for a card opened before the flag arrived', () => {
    const view = render(<Probe enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'a' }));
    expect(document.querySelector('output')!.textContent).toBe('a');
    view.rerender(<Probe enabled={false} />);
    expect(document.querySelector('output')!.textContent).toBe('none');
    fireEvent.click(screen.getByRole('button', { name: 'b' }));
    expect(document.querySelector('output')!.textContent).toBe('none');
  });
});

describe('the note at the decision', () => {
  it('prints the opponent and the first line with any text on it', async () => {
    getNote.mockResolvedValue(note('\n  Calls light.  \nNever bluff the river.'));
    render(
      <DecisionNoteStrip viewerId="me" opponentId="villain" opponentName="Mongo" color="blue" />
    );
    await settle();
    const strip = screen.getByTestId('decision-note-strip');
    expect(strip.getAttribute('aria-label')).toBe('Your Note On Mongo: Calls light.');
    expect(strip.querySelector('.decision-note-strip__who')!.textContent).toBe('Mongo');
    expect(strip.querySelector('.decision-note-strip__line')!.textContent).toBe('Calls light.');
    expect(strip.querySelector('.seat__note-marker--blue')).not.toBeNull();
    // A reading, not a control.
    expect(strip.querySelector('button, a, [role="button"], [tabindex]')).toBeNull();
  });

  it.each([
    ['a note with no words', () => getNote.mockResolvedValue(note('  \n ', ['Fish']))],
    ['a read that failed', () => getNote.mockRejectedValue(new Error('offline'))],
    ['a read still in flight', () => getNote.mockReturnValue(new Promise(() => undefined))],
  ])('prints nothing for %s', async (_label, arrange) => {
    arrange();
    const { container } = render(
      <DecisionNoteStrip viewerId="me" opponentId="other-villain" opponentName="Mongo" />
    );
    await settle();
    expect(container.innerHTML).toBe('');
    for (const fn of Object.values(toast)) expect(fn).not.toHaveBeenCalled();
  });

  it('reads nothing when there is no opponent or no signed-in viewer', async () => {
    render(<DecisionNoteStrip viewerId="me" opponentId={null} opponentName="" />);
    render(<DecisionNoteStrip viewerId={null} opponentId="villain" opponentName="Mongo" />);
    render(<DecisionNoteStrip viewerId="guest" opponentId="villain" opponentName="Mongo" />);
    await settle();
    expect(getNote).not.toHaveBeenCalled();
    expect(screen.queryByTestId('decision-note-strip')).toBeNull();
  });
});

describe('a noted player sat down: the toast', () => {
  type Props = Parameters<typeof useNotedPlayerSatDown>[0];
  function Table(props: Props) {
    useNotedPlayerSatDown(props);
    return null;
  }
  const noted = new Map([['a', 'red']]);
  const roster = (...ids: (string | null)[]) =>
    ids.map((id) => (id ? { id, name: id === 'a' ? 'Ace' : id } : null));
  const base = { tableId: 't1', viewerId: 'me', noted, engineReady: true };

  it('is spoken once when a noted player arrives, through useToast', () => {
    const view = render(<Table {...base} players={roster('me', 'b', null)} />);
    // The first roster after the engine answered may be the seed: skipped.
    view.rerender(<Table {...base} players={roster('me', 'b', null)} />);
    expect(toast.info).not.toHaveBeenCalled();
    view.rerender(<Table {...base} players={roster('me', 'b', 'a')} />);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith('Ace Sat Down. You Have A Note On This Player.');
    // Engine frames and re-renders: the same roster in new arrays.
    for (let i = 0; i < 5; i++) view.rerender(<Table {...base} players={roster('me', 'b', 'a')} />);
    view.rerender(<Table {...base} players={roster('me', 'b', null)} />);
    view.rerender(<Table {...base} players={roster('me', 'b', 'a')} />);
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it('says nothing for the players seated when the table opens, however the roster fills in', () => {
    // Before the engine answers: an empty seed, then a partial one.
    const view = render(<Table {...base} engineReady={false} players={roster(null, null, null)} />);
    view.rerender(<Table {...base} engineReady={false} players={roster('me', null, null)} />);
    // The engine answers; this render still shows the seed.
    const seed = roster('me', null, null);
    view.rerender(<Table {...base} players={seed} />);
    // Its roster lands one render later, with the noted player on it.
    view.rerender(<Table {...base} players={roster('me', 'b', 'a')} />);
    view.rerender(<Table {...base} players={roster('me', 'b', 'a')} />);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('never at an anonymous table: the gated map is empty', () => {
    const anonymous = { ...base, noted: new Map<string, string>() };
    const view = render(<Table {...anonymous} players={roster('me', null)} />);
    view.rerender(<Table {...anonymous} players={roster('me', null)} />);
    view.rerender(<Table {...anonymous} players={roster('me', 'a')} />);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('a new table starts over: the same player is announced there too', () => {
    const view = render(<Table {...base} players={roster('me', null)} />);
    view.rerender(<Table {...base} players={roster('me', null)} />);
    view.rerender(<Table {...base} players={roster('me', 'a')} />);
    expect(toast.info).toHaveBeenCalledTimes(1);
    // The next table opens with him already seated: nothing.
    view.rerender(<Table {...base} tableId="t2" players={roster('me', 'a')} />);
    view.rerender(<Table {...base} tableId="t2" players={roster('me', 'a')} />);
    expect(toast.info).toHaveBeenCalledTimes(1);
    // He leaves and comes back at the new table: announced once there.
    view.rerender(<Table {...base} tableId="t2" players={roster('me', null)} />);
    view.rerender(<Table {...base} tableId="t2" players={roster('me', 'a')} />);
    expect(toast.info).toHaveBeenCalledTimes(2);
  });
});
