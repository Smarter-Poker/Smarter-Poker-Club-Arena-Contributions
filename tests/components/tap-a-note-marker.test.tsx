/**
 * TAP A POST-IT TO OPEN THE NOTE (2026-12-02).
 *
 * The inline post-it beside a noted player's name can be a real button that
 * opens the viewer's note on that player in the app's one note dialog. This
 * pins:
 *  - the button: its name, its target, and that a tap never reaches the row;
 *  - without `onOpen` the post-it is still the non-interactive image;
 *  - NotedPlayerMark opens the store's dialog for its player only when asked;
 *  - the host renders the existing notes dialog for the target and closes;
 *  - the dialog opened above another dialog owns the keyboard;
 *  - surfaces whose row is itself a button or a link, or whose container
 *    would take the keyboard or make the note inert, never pass it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const notes = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock('../../src/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) =>
    viewerId ? notes.map : new Map<string, string>(),
}));

// The host's editor is the existing dialog; here it only reports its props.
const dialog = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
vi.mock('../../src/components/gameplay/PlayerNotesDialog', () => ({
  PlayerNotesDialog: (props: Record<string, unknown> & { onClose: () => void }) => {
    dialog.props.push(props);
    return (
      <div role="dialog" aria-label="Player Notes">
        <span data-testid="dialog-target">{String(props.targetUserId)}</span>
        <span data-testid="dialog-name">{String(props.targetName)}</span>
        <button type="button" onClick={props.onClose}>
          Close
        </button>
      </div>
    );
  },
}));

// The real dialog's panel is the editor; here it is three controls.
vi.mock('../../src/components/gameplay/PlayerNotesPanel', () => ({
  default: () => (
    <div>
      <textarea aria-label="Notes" />
      <button type="button">Save Note</button>
      <button type="button">Cancel</button>
    </div>
  ),
}));

import {
  NotedPlayerMark,
  PlayerNoteMarker,
  openNoteLabel,
} from '../../src/components/common/PlayerNoteMarker';
import { PlayerNoteDialogHost } from '../../src/components/common/PlayerNoteDialogHost';
import { usePlayerNoteDialogStore } from '../../src/stores/usePlayerNoteDialogStore';
import { useUserStore } from '../../src/stores/useUserStore';

const VIEWER = 'viewer-1';
const signIn = () => useUserStore.setState({ user: { id: VIEWER } } as never);

afterEach(() => {
  cleanup();
  notes.map = new Map();
  dialog.props.length = 0;
  usePlayerNoteDialogStore.setState({ target: null });
  useUserStore.setState({ user: null });
});

describe('the tappable post-it', () => {
  it('is a real button named for the player, over the unchanged glyph', () => {
    render(<PlayerNoteMarker color="red" playerName="Villain" onOpen={() => {}} />);
    const button = screen.getByRole('button', { name: 'Open Your Note On Villain' });
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'button');
    expect(button.className).toBe('player-note-marker__open');
    const marker = screen.getByTestId('player-note-marker');
    expect(marker.className).toBe(
      'player-note-marker player-note-marker--red player-note-marker--opens'
    );
    // An image may not hold a control: the button carries the name instead.
    expect(marker).not.toHaveAttribute('role');
    expect(marker).not.toHaveAttribute('aria-label');
    // The glyph is still the marker's own first child, unchanged.
    expect(marker.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  });

  it('names "This Player" when it has no name', () => {
    expect(openNoteLabel()).toBe('Open Your Note On This Player');
    expect(openNoteLabel('   ')).toBe('Open Your Note On This Player');
    expect(openNoteLabel(' Ace ')).toBe('Open Your Note On Ace');
    render(<PlayerNoteMarker onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Open Your Note On This Player' })).toBeTruthy();
  });

  it('opens once and never lets the tap reach the row', () => {
    const onOpen = vi.fn();
    const row = {
      click: vi.fn(),
      pointerDown: vi.fn(),
      mouseDown: vi.fn(),
      keyDown: vi.fn(),
    };
    render(
      <div
        onClick={row.click}
        onPointerDown={row.pointerDown}
        onMouseDown={row.mouseDown}
        onKeyDown={row.keyDown}
      >
        <PlayerNoteMarker playerName="Villain" onOpen={onOpen} />
      </div>
    );
    const button = screen.getByRole('button', { name: 'Open Your Note On Villain' });
    fireEvent.pointerDown(button);
    fireEvent.mouseDown(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(row.click).not.toHaveBeenCalled();
    expect(row.pointerDown).not.toHaveBeenCalled();
    expect(row.mouseDown).not.toHaveBeenCalled();
    expect(row.keyDown).not.toHaveBeenCalled();
  });

  it('without onOpen is the image it always was, with no button', () => {
    render(<PlayerNoteMarker color="blue" playerName="Villain" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('img', { name: 'You Have A Note On This Player' })).toBeTruthy();
  });

  it('adds no layout: the button is absolutely placed, 44 by 44, and paints nothing', () => {
    const css = readFileSync(
      join(process.cwd(), 'src/components/common/PlayerNoteMarker.css'),
      'utf8'
    );
    const at = css.indexOf('.player-note-marker__open {');
    const rule = css.slice(at, css.indexOf('}', at));
    expect(rule).toContain('position: absolute;');
    expect(rule).toContain('width: 44px;');
    expect(rule).toContain('height: 44px;');
    expect(rule).toContain('background: transparent !important;');
    expect(rule).toContain('box-shadow: none !important;');
    expect(rule).toContain('transform: none !important;');
    expect(rule).toContain('pointer-events: auto;');
    // The marker itself still takes no tap.
    expect(css).toMatch(/\.player-note-marker \{[^}]*pointer-events: none;/);
    expect(css).not.toContain(':hover');
  });
});

describe('the mark for one player', () => {
  it('opens the one dialog for its player when asked to', () => {
    signIn();
    notes.map = new Map([['villain', 'green']]);
    render(
      <NotedPlayerMark playerId="villain" opensNote playerName="Villain" playerAvatar="/v.png" />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Your Note On Villain' }));
    expect(usePlayerNoteDialogStore.getState().target).toEqual({
      targetUserId: 'villain',
      targetName: 'Villain',
      targetAvatar: '/v.png',
    });
  });

  it('stays a plain image unless asked', () => {
    signIn();
    notes.map = new Map([['villain', 'green']]);
    render(<NotedPlayerMark playerId="villain" playerName="Villain" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('img')).toBeTruthy();
  });

  it('is never drawn, so never tappable, for the viewer or at an anonymous table', () => {
    signIn();
    notes.map = new Map([
      [VIEWER, 'red'],
      ['villain', 'red'],
    ]);
    render(
      <>
        <NotedPlayerMark playerId={VIEWER} opensNote />
        <NotedPlayerMark playerId="villain" opensNote anonymous />
        <NotedPlayerMark playerId="nobody" opensNote />
      </>
    );
    expect(screen.queryByTestId('player-note-marker')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the one host', () => {
  it('renders the existing notes dialog for the target, above other dialogs, and closes', async () => {
    signIn();
    render(<PlayerNoteDialogHost />);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() =>
      usePlayerNoteDialogStore
        .getState()
        .open({ targetUserId: 'villain', targetName: 'Villain', targetAvatar: null })
    );
    expect(await screen.findByRole('dialog', { name: 'Player Notes' })).toBeTruthy();
    expect(screen.getByTestId('dialog-target')).toHaveTextContent('villain');
    expect(screen.getByTestId('dialog-name')).toHaveTextContent('Villain');
    const props = dialog.props[dialog.props.length - 1];
    expect(props.aboveDialogs).toBe(true);
    expect(props.targetAvatar).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(usePlayerNoteDialogStore.getState().target).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens nothing for a signed-out visitor, the viewer, or an empty id', async () => {
    render(<PlayerNoteDialogHost />);
    act(() => usePlayerNoteDialogStore.getState().open({ targetUserId: 'villain' }));
    // Signed out: closed again, nothing drawn.
    expect(usePlayerNoteDialogStore.getState().target).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    signIn();
    act(() => usePlayerNoteDialogStore.getState().open({ targetUserId: VIEWER }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => usePlayerNoteDialogStore.getState().open({ targetUserId: '' }));
    expect(usePlayerNoteDialogStore.getState().target).toEqual({ targetUserId: VIEWER });
  });

  it('is mounted once, beside the routes', () => {
    const app = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(app.match(/<PlayerNoteDialogHost \/>/g)?.length).toBe(1);
  });
});

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
/** A post-it element given the tap: `onOpen` or `opensNote` inside its tag. */
const TAPPABLE_MARK = /<(?:PlayerNoteMarker|NotedPlayerMark)\b[^>]*\b(?:onOpen|opensNote)\b/;

describe('the note opened above another dialog owns the keyboard', () => {
  const realDialog = async () =>
    (
      await vi.importActual<typeof import('../../src/components/gameplay/PlayerNotesDialog')>(
        '../../src/components/gameplay/PlayerNotesDialog'
      )
    ).PlayerNotesDialog;

  it('Escape closes the note and no key reaches the dialog underneath', async () => {
    const RealDialog = await realDialog();
    const underneath = vi.fn();
    document.addEventListener('keydown', underneath);
    const onClose = vi.fn();
    try {
      render(<RealDialog targetUserId="villain" onClose={onClose} aboveDialogs />);
      const notesBox = screen.getByRole('textbox', { name: 'Notes' });
      fireEvent.keyDown(notesBox, { key: 'a' });
      fireEvent.keyDown(notesBox, { key: 'Tab' });
      expect(underneath).not.toHaveBeenCalled();
      fireEvent.keyDown(notesBox, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(underneath).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', underneath);
    }
  });

  it('Tab cycles inside the note', async () => {
    const RealDialog = await realDialog();
    render(<RealDialog targetUserId="villain" onClose={() => {}} aboveDialogs />);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const notesBox = screen.getByRole('textbox', { name: 'Notes' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    expect(document.activeElement).toBe(notesBox);
    fireEvent.keyDown(notesBox, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });

  it('stacks above every dialog, and the table keeps its own layer', async () => {
    const RealDialog = await realDialog();
    const { unmount } = render(
      <RealDialog targetUserId="villain" onClose={() => {}} aboveDialogs />
    );
    const overlay = screen.getByRole('dialog').parentElement as HTMLElement;
    expect(overlay.className).toContain('overlayAboveDialogs');
    unmount();
    render(<RealDialog targetUserId="villain" onClose={() => {}} />);
    expect((screen.getByRole('dialog').parentElement as HTMLElement).className).not.toContain(
      'overlayAboveDialogs'
    );
    const css = read('src/components/gameplay/PlayerNotesPanel.module.css');
    expect(css).toMatch(/\.overlayAboveDialogs \{\s*z-index: 10200;/);
  });
});

describe('which surfaces may open a note from the post-it', () => {
  it.each([
    // The row is itself a button or a link: the tap belongs to the row.
    'src/components/modals/FindPlayerModal.tsx',
    'src/pages/SearchPage.tsx',
    'src/pages/FriendsPage.tsx',
    'src/components/stats/NemesisPanel.tsx',
    'src/pages/LeaderboardPage.tsx',
    // A stretched row button lies under the whole card.
    'src/pages/ClubMembersPage.tsx',
    // A native modal dialog makes everything outside it inert.
    'src/components/table/OnlineFriendInvitePicker.tsx',
    // The name cell's ellipsis clip cuts the square to about 28 by 22 px
    // (28 by 12 on the twelve-pixel rows), measured in the render spec.
    'src/components/tournament/details/EntriesTab.tsx',
    'src/components/tournament/details/UnionsTab.tsx',
    'src/components/tournament/details/RewardsTab.tsx',
    'src/components/tournament/details/MyPlayersCard.tsx',
    'src/components/handdetail/HandDetailView.tsx',
    'src/components/table/HandDetailModal.tsx',
    'src/components/social/FriendListPanel.tsx',
    // Rows shorter than 44 px: the square would overlap the next row's.
    'src/components/tournament/TournamentInfoPanel.tsx',
    // Its rows are both: the Watch rows are buttons, the rest clip.
    'src/components/tournament/details/RankingTab.tsx',
  ])('%s never makes the post-it a button', (path) => {
    const source = read(path);
    expect(source).not.toMatch(TAPPABLE_MARK);
    expect(source).not.toContain('useNoteMarkerOpener');
  });

  it('the lobby keeps its post-its images: seat tiles and short waiting-list rows', () => {
    const lobby = read('src/components/lobby/GameLobbyPanel.tsx');
    expect(lobby).not.toMatch(TAPPABLE_MARK);
    expect(lobby).not.toContain('useNoteMarkerOpener');
  });

  it.each([
    ['src/components/club/TableOperationsPanel.tsx', 'onOpen={openNoteFor(player.user_id, name)}'],
    ['src/pages/PublicProfilePage.tsx', 'opensNote'],
  ])('%s opens the note from its post-it', (path, wiring) => {
    expect(read(path)).toContain(wiring);
    // The same pattern the opt-out cases refuse does find a tappable post-it.
    expect(read(path)).toMatch(TAPPABLE_MARK);
  });

  it('the table seat post-it stays non-interactive', () => {
    const seat = read('src/components/table/SeatSlot.tsx');
    expect(seat).not.toContain('player-note-marker__open');
    expect(seat).not.toContain('useOpenPlayerNote');
  });
});
