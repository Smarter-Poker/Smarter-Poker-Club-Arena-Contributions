/**
 * HOME PAGE SHORTCUTS AND THE LEAVE-CLUB GUARD (Wave K, 2026-12-05)
 *
 * 1. The global keydown handler hijacked browser chords (Cmd/Ctrl/Alt + 1..5,
 *    J, C, F), typing in a <select> or a contenteditable field, and kept
 *    navigating underneath the open Keyboard Shortcuts sheet.
 * 2. "Yes, Leave Club" could be pressed twice (two ClubsService.leave calls),
 *    and the dialog could be dismissed by backdrop / X / Cancel / Escape while
 *    the request was in flight, hiding whether the leave happened.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  memberships: vi.fn(),
  ownedUnions: vi.fn(),
  leave: vi.fn(),
  navigate: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

vi.mock('../../src/lib/supabase', () => ({
  getAuthUser: async () => ({ data: { user: { id: 'viewer-a' } }, error: null }),
  supabase: {
    rpc: vi.fn(async () => ({ data: [], error: null })),
    from: vi.fn(() => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) })),
  },
}));
vi.mock('../../src/services/ClubsService', () => ({
  ClubsService: { getUserMemberships: h.memberships, leave: h.leave },
}));
vi.mock('../../src/services/UnionService', () => ({
  UnionService: { getOwnedUnions: h.ownedUnions },
}));
vi.mock('../../src/services/ClubJoinService', () => ({
  ClubJoinService: { resumePending: async () => null },
}));
vi.mock('../../src/services/ClubEntryTrustService', () => ({
  ClubEntryTrustService: {
    getFlags: async () => ({ create_club: true, find_player: true, join_club: true }),
    track: vi.fn(),
  },
}));
vi.mock('../../src/services/ClubCardBackfill', () => ({ backfillClubCards: vi.fn() }));
vi.mock('../../src/context/InTabLobbyContext', () => ({
  useAppNavigate: () => h.navigate,
  useInTabLobby: () => null,
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'viewer-a' }, isHydrating: false }),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { subscribe: () => () => {}, subscribeDebounced: () => () => {}, emit: vi.fn() },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => h.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/ChunkPreloader', () => ({ preloadRoute: vi.fn() }));
vi.mock('../../src/services/HapticService', () => ({
  default: { light: vi.fn(), medium: vi.fn() },
}));
vi.mock('../../src/utils/playPremiumSfx', () => ({ playPremiumSfx: vi.fn() }));
vi.mock('../../src/components/navigation/GlobalHeader', () => ({ default: () => null }));
vi.mock('../../src/components/home/FloatingOrbs', () => ({ default: () => null }));
vi.mock('../../src/components/home/CarouselSection', () => ({
  default: ({
    displayClubs,
    handleContextMenu,
  }: {
    displayClubs: Array<{ id: string; name: string }>;
    handleContextMenu: (e: unknown, club: unknown) => void;
  }) => (
    <div data-testid="carousel-stub">
      {displayClubs.map((c) => (
        <button
          key={c.id}
          type="button"
          onContextMenu={(e) => handleContextMenu(e, c)}
          data-testid={`club-${c.id}`}
        >
          {c.name}
        </button>
      ))}
    </div>
  ),
}));
vi.mock('../../src/components/home/ClubContextMenu', () => ({
  default: ({ onLeave }: { onLeave: () => void }) => (
    <button type="button" onClick={onLeave}>
      Open Leave Confirm
    </button>
  ),
}));
vi.mock('../../src/components/modals/CreateClubModal', () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div role="dialog" aria-label="Create A Club" /> : null,
}));
vi.mock('../../src/components/modals/FindPlayerModal', () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div role="dialog" aria-label="Find A Player" /> : null,
}));
vi.mock('../../src/components/modals/JoinClubModal', () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div role="dialog" aria-label="Join A Club" /> : null,
}));
vi.mock('../../src/components/daily-bonus/DailyBonusEntry', () => ({ default: () => null }));
vi.mock('../../src/components/home/PendingInviteForward', () => ({ default: () => null }));

import HomePage from '../../src/pages/HomePage';

const CLUB_ID = '11111111-1111-4111-8111-111111111111';

function mount() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>
  );
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.memberships.mockResolvedValue([
    {
      role: 'player',
      club: { id: CLUB_ID, slug: 'alpha-club', name: 'Alpha Club', member_count: 15 },
    },
  ]);
  h.ownedUnions.mockResolvedValue([]);
});

afterEach(cleanup);

describe('global shortcuts leave browser chords and typing alone', () => {
  it('a bare digit still navigates', async () => {
    mount();
    await screen.findByText('Alpha Club');
    fireEvent.keyDown(window, { key: '1' });
    expect(h.navigate).toHaveBeenCalledWith('/challenges');
  });

  it('Cmd, Ctrl and Alt chords are never hijacked', async () => {
    mount();
    await screen.findByText('Alpha Club');
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    fireEvent.keyDown(window, { key: '2', ctrlKey: true });
    fireEvent.keyDown(window, { key: '3', altKey: true });
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    expect(h.navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Join A Club' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Find A Player' })).toBeNull();
  });

  it('keys typed into a select or a contenteditable field are ignored', async () => {
    mount();
    await screen.findByText('Alpha Club');
    const select = document.createElement('select');
    document.body.appendChild(select);
    fireEvent.keyDown(select, { key: '1' });
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.appendChild(editable);
    // happy-dom may not compute isContentEditable from the attribute.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    fireEvent.keyDown(editable, { key: 'c' });
    expect(h.navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Create A Club' })).toBeNull();
    select.remove();
    editable.remove();
  });

  it('with the shortcut sheet open only ? and Escape act', async () => {
    mount();
    await screen.findByText('Alpha Club');
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeTruthy();

    fireEvent.keyDown(window, { key: '1' });
    fireEvent.keyDown(window, { key: 'j' });
    expect(h.navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Join A Club' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeNull();

    fireEvent.keyDown(window, { key: '?' });
    expect(screen.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeTruthy();
    fireEvent.keyDown(window, { key: '?' });
    expect(screen.queryByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeNull();
  });
});

describe('leaving a club is one request the player sees through', () => {
  async function openLeaveConfirm() {
    mount();
    await screen.findByText('Alpha Club');
    fireEvent.contextMenu(screen.getByTestId(`club-${CLUB_ID}`));
    fireEvent.click(screen.getByRole('button', { name: 'Open Leave Confirm' }));
    await settle();
    return screen.getByRole('alertdialog', { name: 'Leave Club?' });
  }

  it('locks every dismiss path and the plates while the leave is in flight, then rolls back on failure', async () => {
    const pending = deferred<void>();
    h.leave.mockReturnValueOnce(pending.promise);
    const dialog = await openLeaveConfirm();

    const confirm = screen.getByRole('button', { name: 'Yes, Leave Club' });
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    await settle();

    expect(h.leave).toHaveBeenCalledTimes(1);
    expect(h.leave).toHaveBeenCalledWith(CLUB_ID);
    const leaving = screen.getByRole('button', { name: 'Leaving...' });
    expect(leaving).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    // Optimistically removed from the list.
    expect(screen.queryByTestId(`club-${CLUB_ID}`)).toBeNull();

    // A second tap sends nothing.
    fireEvent.click(leaving);
    // Escape, backdrop, X and Cancel all keep the dialog up.
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(dialog.parentElement as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('alertdialog', { name: 'Leave Club?' })).toBeTruthy();
    expect(h.leave).toHaveBeenCalledTimes(1);

    await act(async () => pending.reject(new Error('Repay credit first.')));
    await settle();

    expect(h.toast.error).toHaveBeenCalledWith('Repay credit first.');
    // Rolled back, dialog still open with live controls so the player can retry or cancel.
    expect(screen.getByTestId(`club-${CLUB_ID}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Yes, Leave Club' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).not.toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog', { name: 'Leave Club?' })).toBeNull();
  });

  it('closes the dialog after a successful leave', async () => {
    h.leave.mockResolvedValueOnce(undefined);
    await openLeaveConfirm();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Leave Club' }));
    await settle();
    expect(h.toast.success).toHaveBeenCalledWith('Left the club');
    expect(screen.queryByRole('alertdialog', { name: 'Leave Club?' })).toBeNull();
  });
});
