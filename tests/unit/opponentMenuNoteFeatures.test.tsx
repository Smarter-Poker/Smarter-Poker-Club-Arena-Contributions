/**
 * THE OPPONENT MENU'S NOTE FEATURES (2026-12-02)
 *
 * The note text preview, the one-tap colour row and the first-use hint in
 * ThrowableSelector. The writer behind the colour row is covered on its own
 * in playerNoteQuickTag.test.ts; here it is a mock, and the cases pin what
 * the menu shows and does around it.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getNote: vi.fn(),
  getNotedTargets: vi.fn(),
  quickTag: vi.fn(),
  toastError: vi.fn(),
  listeners: new Set<(change: any) => void>(),
}));

vi.mock('../../src/services/ThrowableFavoritesService', () => ({
  getThrowableFavorites: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../src/services/ThrowableService', () => ({
  throwableService: {
    getThrowablesByCategory: () => ({
      reactions: [],
      throws: [],
      sports: [],
      cheers: [],
      premium: [],
    }),
    getThrowAllowance: vi.fn().mockResolvedValue({
      isVip: false,
      unlimited: false,
      freeThrowsRemaining: 3,
      packThrowsRemaining: 0,
      diamondCost: 1,
    }),
    useThrowable: vi.fn(),
  },
}));

vi.mock('../../src/components/table/ThrowableImage', () => ({
  ThrowableImage: () => null,
  preloadThrowableImages: vi.fn(),
}));

vi.mock('../../src/throwables/artwork', () => ({
  prepareThrowableArtwork: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ error: mocks.toastError }),
}));

vi.mock('../../src/components/common/DiamondTopUpToast', () => ({
  showDiamondTopUp: vi.fn(),
}));

vi.mock('../../src/services/SoundService', () => ({
  haptic: { light: vi.fn() },
}));

/* The first-use hint answers from the shared note feed since 2026-12-03
   (useHasAnyPlayerNote makes no read of its own), so the menu opens that
   feed: its one read goes through the mocked getNotedTargets below, and its
   realtime channel is a stub that never joins. */
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: vi.fn(() => () => {}),
    getOrCreateChannel: () => ({ on: () => {} }),
    removeRegisteredChannel: () => {},
    registerChannelFactory: () => {},
    removeChannelFactory: () => {},
  },
}));
vi.mock('../../src/lib/subscribeRealtime', () => ({
  subscribeRealtime: () => Promise.resolve(),
}));

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

vi.mock('../../src/lib/supabase', () => ({ supabase: { from: vi.fn() } }));

vi.mock('../../src/services/PlayerNotesService', () => ({
  NOTE_COLORS: [
    { id: 'none', value: 'none', hex: '#6b7280', name: 'Default' },
    { id: 'green', value: 'green', hex: '#22c55e', name: 'Green' },
    { id: 'yellow', value: 'yellow', hex: '#eab308', name: 'Yellow' },
    { id: 'orange', value: 'orange', hex: '#f97316', name: 'Orange' },
    { id: 'red', value: 'red', hex: '#ef4444', name: 'Red' },
    { id: 'blue', value: 'blue', hex: '#3b82f6', name: 'Blue' },
    { id: 'purple', value: 'purple', hex: '#a855f7', name: 'Purple' },
  ],
  playerNotesService: {
    getNote: (...args: unknown[]) => mocks.getNote(...args),
    getNotedTargets: (...args: unknown[]) => mocks.getNotedTargets(...args),
    subscribe: (listener: (change: any) => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
    notifyChanged: vi.fn(),
    clearCache: vi.fn(),
  },
}));

vi.mock('../../src/services/playerNoteQuickTag', () => ({
  QUICK_TAG_COLORS: [
    { id: 'green', value: 'green', hex: '#22c55e', name: 'Green' },
    { id: 'yellow', value: 'yellow', hex: '#eab308', name: 'Yellow' },
    { id: 'orange', value: 'orange', hex: '#f97316', name: 'Orange' },
    { id: 'red', value: 'red', hex: '#ef4444', name: 'Red' },
    { id: 'blue', value: 'blue', hex: '#3b82f6', name: 'Blue' },
    { id: 'purple', value: 'purple', hex: '#a855f7', name: 'Purple' },
  ],
  quickTagPlayerColor: (...args: unknown[]) => mocks.quickTag(...args),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-router-dom')>();
  return { ...original, useNavigate: () => vi.fn() };
});

import { ThrowableSelector } from '../../src/components/table/ThrowableSelector';
import { __closePlayerNoteFeedsForTests } from '../../src/hooks/usePlayerNoteMarkers';

const HINT = 'Tap Add Note To Keep A Private Read On This Player';
const LONG_READ =
  'Three Bets Light From The Blinds And Gives Up On The Turn When Called. ' +
  'Overbets The River With Air On Paired Boards. Showed A Bluff With Seven High ' +
  'After A Four Bet Pot And Tilted For An Orbit.';

function menu(props: Partial<React.ComponentProps<typeof ThrowableSelector>> = {}) {
  return (
    <ThrowableSelector
      userId="me"
      targetUserId="villain"
      targetName="Villain"
      throwsEnabled={false}
      onOpenNotes={vi.fn()}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      {...props}
    />
  );
}

afterEach(() => {
  cleanup();
  // The shared feed outlives its last reader; a test must not inherit one.
  __closePlayerNoteFeedsForTests();
  window.localStorage.clear();
  mocks.listeners.clear();
  vi.clearAllMocks();
});

describe('note text preview in the opponent menu', () => {
  it('prints the note text beside the colour and tags, in the two-line clamp', async () => {
    mocks.getNote.mockResolvedValue({ note: LONG_READ, color: '#ef4444', tags: ['Maniac'] });
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'red']]));
    render(menu({ hasNote: true }));
    const preview = await screen.findByTestId('note-text-preview');
    // The whole text is in the element; the stylesheet clamps what is painted.
    expect(preview).toHaveTextContent(LONG_READ);
    expect(preview).toHaveClass('throwable-selector__note-text');
    expect(screen.getByText('Red, Maniac')).toBeInTheDocument();
    expect(mocks.getNote).toHaveBeenCalledWith('me', 'villain');
  });

  it('the clamp is two lines with an ellipsis, in the stylesheet', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/table/ThrowableSelector.css'),
      'utf8'
    );
    const block = css.slice(css.indexOf('.throwable-selector__note-text {'));
    const rule = block.slice(0, block.indexOf('}'));
    expect(rule).toMatch(/-webkit-line-clamp: 2;/);
    expect(rule).toMatch(/display: -webkit-box;/);
    expect(rule).toMatch(/overflow: hidden;/);
  });

  it('prints no preview at all when the note cannot be read', async () => {
    mocks.getNote.mockRejectedValue(new Error('offline'));
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'red']]));
    render(menu({ hasNote: true }));
    await waitFor(() => expect(mocks.getNote).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId('note-text-preview')).toBeNull();
    expect(document.querySelector('.throwable-selector__note-preview')).toBeNull();
    // No colour is claimed as the current one either.
    for (const name of ['Red', 'Blue', 'Green']) {
      expect(screen.getByRole('button', { name: `Tag This Player ${name}` })).toHaveAttribute(
        'aria-pressed',
        'false'
      );
    }
  });

  it('prints no text line for a colour-only note and none without a note', async () => {
    mocks.getNote.mockResolvedValue({ note: '', color: '#3b82f6', tags: [] });
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'blue']]));
    const first = render(menu({ hasNote: true }));
    await screen.findByText('Blue');
    expect(screen.queryByTestId('note-text-preview')).toBeNull();
    first.unmount();
    mocks.getNote.mockClear();
    render(menu({ hasNote: false }));
    await act(async () => {});
    expect(mocks.getNote).not.toHaveBeenCalled();
    expect(screen.queryByTestId('note-text-preview')).toBeNull();
  });

  it('reads the note again when the menu is reopened after an edit or a delete', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'red']]));
    mocks.getNote.mockResolvedValueOnce({ note: 'First Read', color: '#ef4444', tags: [] });
    const first = render(menu({ hasNote: true }));
    expect(await screen.findByTestId('note-text-preview')).toHaveTextContent('First Read');
    first.unmount();
    mocks.getNote.mockResolvedValueOnce({ note: 'Edited Read', color: '#22c55e', tags: [] });
    const second = render(menu({ hasNote: true }));
    expect(await screen.findByTestId('note-text-preview')).toHaveTextContent('Edited Read');
    // Deleted while the menu is open: the table's marker read drops hasNote.
    second.rerender(menu({ hasNote: false }));
    await waitFor(() => expect(screen.queryByTestId('note-text-preview')).toBeNull());
    expect(screen.getByText('Add Note')).toBeInTheDocument();
  });
});

describe('one-tap colour tag', () => {
  it('names every colour control and the clear control', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map());
    render(menu());
    for (const name of ['Green', 'Yellow', 'Orange', 'Red', 'Blue', 'Purple']) {
      expect(screen.getByRole('button', { name: `Tag This Player ${name}` })).toBeEnabled();
    }
    // Nothing to clear on a player with no note.
    expect(screen.getByRole('button', { name: "Clear This Player's Color Tag" })).toBeDisabled();
  });

  it('is not offered where there is no opponent to tag', () => {
    render(menu({ targetUserId: undefined, onOpenNotes: undefined }));
    expect(screen.queryByRole('group', { name: 'Color Tag' })).toBeNull();
  });

  it('creates a tag in one tap, disables the row in flight and flips the door to Edit Note', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map());
    let finish!: (value: unknown) => void;
    mocks.quickTag.mockReturnValueOnce(
      new Promise((done) => {
        finish = done;
      })
    );
    render(menu());
    const red = screen.getByRole('button', { name: 'Tag This Player Red' });
    fireEvent.click(red);
    fireEvent.click(red);
    fireEvent.click(screen.getByRole('button', { name: 'Tag This Player Blue' }));
    expect(mocks.quickTag).toHaveBeenCalledTimes(1);
    expect(mocks.quickTag).toHaveBeenCalledWith('me', 'villain', 'red');
    expect(red).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Tag This Player Blue' })).toBeDisabled();
    await act(async () => finish({ hasNote: true, colorLabel: 'red', text: '', tags: [] }));
    expect(red).toBeEnabled();
    expect(red).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Edit Note')).toBeInTheDocument();
    expect(screen.getByText('Red')).toHaveClass('throwable-selector__note-preview');
    expect(screen.getByRole('button', { name: "Clear This Player's Color Tag" })).toBeEnabled();
  });

  it('changes the colour of an existing note and keeps its text and tags on show', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'red']]));
    mocks.getNote.mockResolvedValue({ note: 'Calls Too Wide', color: '#ef4444', tags: ['Fish'] });
    mocks.quickTag.mockResolvedValue({
      hasNote: true,
      colorLabel: 'green',
      text: 'Calls Too Wide',
      tags: ['Fish'],
    });
    render(menu({ hasNote: true }));
    await screen.findByText('Red, Fish');
    fireEvent.click(screen.getByRole('button', { name: 'Tag This Player Green' }));
    expect(await screen.findByText('Green, Fish')).toBeInTheDocument();
    expect(screen.getByTestId('note-text-preview')).toHaveTextContent('Calls Too Wide');
    expect(screen.getByRole('button', { name: 'Tag This Player Green' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Tag This Player Red' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('clearing a colour-only tag removes the note from the menu', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'blue']]));
    mocks.getNote.mockResolvedValue({ note: '', color: '#3b82f6', tags: [] });
    mocks.quickTag.mockResolvedValue({ hasNote: false, colorLabel: 'none', text: '', tags: [] });
    render(menu({ hasNote: true }));
    await screen.findByText('Blue');
    fireEvent.click(screen.getByRole('button', { name: "Clear This Player's Color Tag" }));
    expect(mocks.quickTag).toHaveBeenCalledWith('me', 'villain', 'none');
    expect(await screen.findByText('Add Note')).toBeInTheDocument();
    expect(document.querySelector('.throwable-selector__note-preview')).toBeNull();
    expect(screen.getByRole('button', { name: 'Tag This Player Blue' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('a failed tag toasts through the Toast layer and leaves the previous state', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map([['villain', 'red']]));
    mocks.getNote.mockResolvedValue({ note: 'Nit', color: '#ef4444', tags: [] });
    mocks.quickTag.mockRejectedValue(new Error('offline'));
    render(menu({ hasNote: true }));
    await screen.findByText('Red');
    fireEvent.click(screen.getByRole('button', { name: 'Tag This Player Purple' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('Could Not Tag This Player. Please Try Again.')
    );
    expect(screen.getByText('Red')).toBeInTheDocument();
    expect(screen.getByText('Edit Note')).toBeInTheDocument();
    expect(screen.getByTestId('note-text-preview')).toHaveTextContent('Nit');
    expect(screen.getByRole('button', { name: 'Tag This Player Red' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Tag This Player Purple' })).toBeEnabled();
  });

  it('every colour cell is a 44px tap target in the stylesheet', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/table/ThrowableSelector.css'),
      'utf8'
    );
    const block = css.slice(
      css.indexOf('.throwable-selector.sc .throwable-selector__quick-tag-btn {')
    );
    expect(block.slice(0, block.indexOf('}'))).toMatch(/min-height: 44px;/);
    expect(css).toMatch(/grid-template-columns: repeat\(6, minmax\(0, 1fr\)\);/);
  });
});

describe('first-use hint', () => {
  it('shows to a viewer with no notes, and stays dismissed across menus', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map());
    const first = render(menu());
    expect(await screen.findByText(HINT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss This Hint' }));
    expect(screen.queryByText(HINT)).toBeNull();
    first.unmount();
    mocks.getNotedTargets.mockClear();
    render(menu({ targetUserId: 'another-villain' }));
    await act(async () => {});
    expect(screen.queryByText(HINT)).toBeNull();
    // Once dismissed the menu does not even ask.
    expect(mocks.getNotedTargets).not.toHaveBeenCalled();
  });

  it('never shows to a viewer who already holds a note, and retires itself', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map([['somebody-else', 'none']]));
    const first = render(menu());
    await waitFor(() => expect(mocks.getNotedTargets).toHaveBeenCalledWith('me'));
    await act(async () => {});
    expect(screen.queryByText(HINT)).toBeNull();
    first.unmount();
    // Even if every note is later deleted, the hint does not come back.
    mocks.getNotedTargets.mockResolvedValue(new Map());
    render(menu());
    await act(async () => {});
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('asks for the noted set once, however many menus open (2026-12-03)', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map());
    const first = render(menu());
    expect(await screen.findByText(HINT)).toBeInTheDocument();
    first.unmount();
    render(menu({ targetUserId: 'another-villain' }));
    // Already known from the shared feed: the hint is there without a wait.
    expect(screen.getByText(HINT)).toBeInTheDocument();
    await act(async () => {});
    expect(mocks.getNotedTargets).toHaveBeenCalledTimes(1);
  });

  it('does not show when the notes could not be read', async () => {
    mocks.getNotedTargets.mockRejectedValue(new Error('offline'));
    render(menu());
    await waitFor(() => expect(mocks.getNotedTargets).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('goes for good once the viewer saves a note', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map());
    const first = render(menu());
    expect(await screen.findByText(HINT)).toBeInTheDocument();
    // A note saved anywhere on this device is announced through the service.
    act(() => {
      for (const listener of mocks.listeners) {
        listener({ userId: 'me', targetUserId: 'third-villain', hasNote: true });
      }
    });
    await waitFor(() => expect(screen.queryByText(HINT)).toBeNull());
    first.unmount();
    render(menu());
    await act(async () => {});
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('a one-tap tag is a saved note too', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map());
    mocks.quickTag.mockResolvedValue({ hasNote: true, colorLabel: 'red', text: '', tags: [] });
    const first = render(menu());
    expect(await screen.findByText(HINT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tag This Player Red' }));
    await waitFor(() => expect(screen.queryByText(HINT)).toBeNull());
    first.unmount();
    render(menu({ targetUserId: 'another-villain' }));
    await act(async () => {});
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
