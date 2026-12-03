/**
 * AN ANONYMOUS TABLE OFFERS NO NOTE, RENDERED (2026-12-02, round two)
 *
 * A note is keyed on the user id the engine keeps behind a scrubbed seat, so
 * at an anonymous table a note opened or offered from a seat would say who
 * sits there. Until now that was pinned only by reading source strings. These
 * cases render the REAL TableModalsLayer with the REAL ThrowableSelector
 * (the opponent menu) inside it, once with `seatNotesHidden` and once without,
 * and look at what a player would see.
 *
 * What is real: TableModalsLayer, ThrowableSelector, SpadeConsole, the hint
 * and preference hooks. What is a stand-in: the data services (throwables,
 * notes, the quick tag writer), the cash stats strip, and PlayerNotesDialog,
 * which records the seat target the layer hands it so the case can read it.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getNote: vi.fn(),
  getNotedTargets: vi.fn(),
  quickTag: vi.fn(),
  dialogProps: [] as Array<{ targetUserId?: string; targetName?: string }>,
}));

vi.mock('../../src/services/ThrowableFavoritesService', () => ({
  getThrowableFavorites: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../src/services/ThrowableService', () => ({
  throwableService: {
    getThrowablesByCategory: () => ({
      reactions: [{ id: 'tomato', name: 'Tomato', category: 'reactions' }],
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

vi.mock('../../src/components/table/PlayerCashStats', () => ({
  PlayerCashStats: () => null,
}));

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
    subscribe: () => () => {},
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

vi.mock('../../src/components/gameplay/PlayerNotesDialog', () => ({
  PlayerNotesDialog: (props: { targetUserId?: string; targetName?: string }) => {
    mocks.dialogProps.push({ targetUserId: props.targetUserId, targetName: props.targetName });
    return (
      <div
        role="dialog"
        aria-label="Player Notes"
        data-target-user-id={props.targetUserId ?? ''}
        data-target-name={props.targetName ?? ''}
      />
    );
  },
}));

import { TableModalsLayer } from '../../src/components/table/TableModalsLayer';
import { ToastProvider } from '../../src/components/common/Toast';

const HINT = 'Tap Add Note To Keep A Private Read On This Player';
const READ = 'Three Bets Light From The Blinds And Gives Up On The Turn';
const SEAT = { id: 'villain-behind-the-seat', name: 'Player 4' };

/** The props a seated cash table hands the layer with nothing open. */
function baseProps(): Record<string, unknown> {
  return {
    showRIT: false,
    ritIsChooser: false,
    ritOpponent: 'Opponent',
    ritTimer: 10,
    ritChosenRuns: 2,
    ritMaxRuns: 2,
    ritPlayerCount: 2,
    onRITChooserDecide: async () => {},
    onRITAccept: async () => {},
    onRITDecline: async () => {},
    ritResult: null,
    onRitResultClose: () => {},
    ritResolveName: (uid: string) => uid,
    showBBJ: false,
    bbjAmount: 0,
    showBBJCelebration: false,
    bbjCelebrationData: {
      totalPayout: 0,
      loser: { userId: '', username: '', share: 0, handName: '' },
      winner: { userId: '', username: '', share: 0, handName: '' },
      tableSharePerPlayer: 0,
      tablePlayers: [],
    },
    onBBJCelebrationComplete: () => {},
    blinds: '1/2',
    tableId: 'test-table',
    tableName: 'Test Table',
    isTournament: false,
    currentBet: 0,
    heroSeat: 1,
    players: [],
    waitListPlayers: [],
    handHistory: [],
    showHandHistory: false,
    onCloseHandHistory: () => {},
    safeBB: () => 2,
    winnerParticle: { active: false, origin: { x: 0, y: 0 }, intensity: 1 },
    userSettings: {
      autoMuck: true,
      autoMuckWinners: false,
      autoPostBlinds: true,
      fourColorDeck: false,
    },
    v8Settings: { show_stack_in_bb: false, emoji_enabled: true },
    onUpdateSettings: () => {},
    showSettings: false,
    onCloseSettings: () => {},
    showGameRules: false,
    onCloseGameRules: () => {},
    showClubProfile: false,
    onCloseClubProfile: () => {},
    showSitOut: false,
    onSitOutOption: () => {},
    onCloseSitOut: () => {},
    showWaitlist: false,
    onCloseWaitlist: () => {},
    onJoinWaitlist: () => {},
    onLeaveWaitlist: () => {},
    waitlistEntries: [],
    waitlistCount: 0,
    isUserOnWaitlist: false,
    userWaitlistPosition: null,
    showInsurance: false,
    insuranceOffers: [],
    onInsuranceAccept: async () => {},
    onInsuranceDecline: () => {},
    insuranceTimer: 10,
    showDiamondWallet: false,
    onCloseDiamondWallet: () => {},
    diamondBalance: 100,
    showCashier: false,
    onCloseCashier: () => {},
    showBuyIn: false,
    onCloseBuyIn: () => {},
    onConfirmBuyIn: async () => {},
    minBuyIn: 40,
    maxBuyIn: 200,
    defaultBuyIn: 100,
    showRabbitHunt: false,
    rabbitCards: [],
    onCloseRabbitHunt: () => {},
    showLeaveConfirm: false,
    onConfirmLeave: () => {},
    onCancelLeave: () => {},
    heroCurrentBet: 0,
    showLeaderboard: false,
    onCloseLeaderboard: () => {},
    leaderboardEntries: [],
    showTimeBankStore: false,
    onCloseTimeBankStore: () => {},
    timeBankInventory: 5,
    onPurchaseTimeBanks: async () => {},
    chipAnimations: [],
    floatingBets: [],
    potWinFloats: [],
    soundService: {},
    // The opponent menu, open on a tapped seat.
    userId: 'me',
    showThrowableSelector: true,
    onThrowableSelect: () => {},
    onThrowableClose: () => {},
    selectedPlayerForNotes: SEAT,
    selectedPlayerHasNote: false,
    showPlayerNotes: false,
    onClosePlayerNotes: () => {},
    onOpenPlayerNotes: () => {},
  };
}

function renderLayer(over: Record<string, unknown>) {
  const props = { ...baseProps(), ...over } as unknown as React.ComponentProps<
    typeof TableModalsLayer
  >;
  return render(
    <MemoryRouter>
      <ToastProvider>
        <TableModalsLayer {...props} />
      </ToastProvider>
    </MemoryRouter>
  );
}

/** The opponent menu is up and its throwables can be reached. */
async function menuIsOpenWithThrowables() {
  const overlay = document.querySelector('.throwable-selector-overlay');
  expect(overlay).not.toBeNull();
  // The picker's category tabs are there, and a category shows its items.
  const tab = overlay!.querySelector('.throwable-selector__tabs [data-cat="reactions"]');
  expect(tab).not.toBeNull();
  fireEvent.click(tab!);
  await waitFor(() =>
    expect(overlay!.querySelector('[data-throwable-id="tomato"]')).not.toBeNull()
  );
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.dialogProps.length = 0;
  // A viewer with no notes at all: the first-use hint is owed wherever a note
  // door is offered.
  mocks.getNotedTargets.mockResolvedValue(new Map());
  mocks.getNote.mockResolvedValue({ note: READ, color: '#ef4444', tags: ['Maniac'] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('an anonymous table (seatNotesHidden) offers no note from a seat', () => {
  it('the opponent menu opens with throwables and nothing about notes', async () => {
    renderLayer({ seatNotesHidden: true });
    await menuIsOpenWithThrowables();
    // Give the hint's read every chance to arrive before saying it is absent.
    await waitFor(() => expect(screen.queryByText('Tomato')).not.toBeNull());

    expect(screen.queryByText('Add Note')).toBeNull();
    expect(screen.queryByText('Edit Note')).toBeNull();
    expect(screen.queryByRole('button', { name: /Note On This Player/ })).toBeNull();
    expect(document.querySelector('.throwable-selector__note-door')).toBeNull();
    // No colour tag row: not the group, not one swatch, not Clear.
    expect(screen.queryByRole('group', { name: 'Color Tag' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Tag This Player/ })).toBeNull();
    expect(screen.queryByText('Color Tag')).toBeNull();
    // No note text and no first-use hint.
    expect(screen.queryByTestId('note-text-preview')).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    // The hint's own read is never made for a seat that cannot be noted.
    expect(mocks.getNotedTargets).not.toHaveBeenCalled();
  });

  it('a seat the viewer does hold a note on still shows none of it, and its text is never read', async () => {
    renderLayer({ seatNotesHidden: true, selectedPlayerHasNote: true });
    await menuIsOpenWithThrowables();

    expect(screen.queryByText('Edit Note')).toBeNull();
    expect(screen.queryByText('Add Note')).toBeNull();
    expect(screen.queryByTestId('note-text-preview')).toBeNull();
    expect(screen.queryByText(READ)).toBeNull();
    expect(screen.queryByText(/Maniac/)).toBeNull();
    expect(screen.queryByRole('group', { name: 'Color Tag' })).toBeNull();
    expect(mocks.getNote).not.toHaveBeenCalled();
    expect(mocks.quickTag).not.toHaveBeenCalled();
  });

  it('the notes dialog, if it opens, carries no seat target', () => {
    renderLayer({ seatNotesHidden: true, showPlayerNotes: true, selectedPlayerHasNote: true });
    const dialog = screen.getByRole('dialog', { name: 'Player Notes' });
    expect(dialog.getAttribute('data-target-user-id')).toBe('');
    expect(dialog.getAttribute('data-target-name')).toBe('');
    expect(mocks.dialogProps.length).toBeGreaterThan(0);
    for (const seen of mocks.dialogProps) {
      expect(seen.targetUserId).toBeUndefined();
      expect(seen.targetName).toBeUndefined();
    }
  });
});

describe('a named table (seatNotesHidden false) offers the note from the seat', () => {
  it('the opponent menu shows the Add Note door, the colour tag row and the first-use hint', async () => {
    const onOpenPlayerNotes = vi.fn();
    renderLayer({ seatNotesHidden: false, onOpenPlayerNotes });
    await menuIsOpenWithThrowables();

    const door = screen.getByRole('button', { name: 'Add A Note On This Player' });
    expect(door.textContent).toContain('Add Note');
    expect(screen.getByRole('group', { name: 'Color Tag' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Tag This Player/ })).toHaveLength(6);
    expect(await screen.findByText(HINT)).toBeTruthy();
    expect(mocks.getNotedTargets).toHaveBeenCalledWith('me');

    fireEvent.click(door);
    expect(onOpenPlayerNotes).toHaveBeenCalledTimes(1);
  });

  it('a noted seat shows Edit Note and the note text, read for that seat', async () => {
    mocks.getNotedTargets.mockResolvedValue(new Map([[SEAT.id, 'red']]));
    renderLayer({ seatNotesHidden: false, selectedPlayerHasNote: true });
    await menuIsOpenWithThrowables();

    expect(screen.getByRole('button', { name: 'Edit Your Note On This Player' })).toBeTruthy();
    const preview = await screen.findByTestId('note-text-preview');
    expect(preview.textContent).toBe(READ);
    expect(mocks.getNote).toHaveBeenCalledWith('me', SEAT.id);
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('seatNotesHidden left out behaves as a named table', async () => {
    renderLayer({});
    await menuIsOpenWithThrowables();
    expect(screen.getByRole('button', { name: 'Add A Note On This Player' })).toBeTruthy();
  });

  it('the notes dialog carries the tapped seat', () => {
    renderLayer({ seatNotesHidden: false, showPlayerNotes: true });
    const dialog = screen.getByRole('dialog', { name: 'Player Notes' });
    expect(dialog.getAttribute('data-target-user-id')).toBe(SEAT.id);
    expect(dialog.getAttribute('data-target-name')).toBe(SEAT.name);
  });
});
