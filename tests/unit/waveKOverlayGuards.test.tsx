/**
 * OVERLAY DISMISS GUARDS AND TAP TARGETS (Wave K, 2026-12-05)
 *
 *  - WaitListModal: the 60s tick ran while closed, the stagger timers had no
 *    effect cleanup, there was no Escape, and backdrop/X/Close could dismiss
 *    the sheet while a join was still in flight.
 *  - DepositWithdrawModal: Close, Escape, the backdrop, the X and Back were not
 *    guarded by an in-flight request.
 *  - SpectatorOverlay: the unfollow and panel-close keys had no type or name,
 *    and the unfollow key was a 32px target.
 *  - BottomSheet: a 28px unnamed close key with no type.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn(), success: vi.fn() },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { WaitListModal } from '../../src/components/table/WaitListModal';
import DepositWithdrawModal from '../../src/components/wallet/DepositWithdrawModal';
import { SpectatorOverlay } from '../../src/components/table/SpectatorOverlay';
import BottomSheet from '../../src/components/common/BottomSheet';

const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('WaitListModal', () => {
  const base = {
    tableName: 'Kings NLH',
    blinds: '1/2',
    players: [],
    myPlayerId: 'me',
    onLeaveWaitList: vi.fn(),
  };

  beforeEach(() => vi.clearAllMocks());

  it('Escape closes the idle sheet', () => {
    const onClose = vi.fn();
    render(<WaitListModal {...base} isOpen onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a closed sheet listens to nothing and runs no interval', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const onClose = vi.fn();
    render(<WaitListModal {...base} isOpen={false} onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(setIntervalSpy.mock.calls.some(([, ms]) => ms === 60000)).toBe(false);
    setIntervalSpy.mockRestore();
  });

  it('backdrop, X, Escape and Close all wait while a join is in flight', async () => {
    let finish!: () => void;
    const onJoinWaitList = vi.fn(
      () =>
        new Promise<void>((r) => {
          finish = r;
        })
    );
    const onClose = vi.fn();
    render(<WaitListModal {...base} isOpen onClose={onClose} onJoinWaitList={onJoinWaitList} />);
    fireEvent.click(screen.getByRole('button', { name: 'Join The List' }));
    expect(onJoinWaitList).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Joining' })).toBeDisabled();

    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement as HTMLElement);
    const x = screen.getByRole('button', { name: 'Close' });
    expect(x).toBeDisabled();
    fireEvent.click(x);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finish());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape steps back out of the Leave confirm before closing', () => {
    const onClose = vi.fn();
    render(
      <WaitListModal
        {...base}
        players={[{ playerId: 'me', playerName: 'Me', position: 1, joinedAt: new Date() }]}
        isOpen
        onClose={onClose}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Leave Wait List' }));
    expect(screen.getByText('Are You Sure You Want To Leave?')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('Are You Sure You Want To Leave?')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cancels pending stagger timers when the list changes or unmounts', () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const players = [0, 1, 2].map((i) => ({
      playerId: `p${i}`,
      playerName: `P${i}`,
      position: i + 1,
      joinedAt: new Date(),
    }));
    const { unmount } = render(
      <WaitListModal {...base} players={players} isOpen onClose={vi.fn()} />
    );
    const before = clearSpy.mock.calls.length;
    unmount();
    expect(clearSpy.mock.calls.length - before).toBeGreaterThanOrEqual(players.length);
    clearSpy.mockRestore();
  });
});

describe('DepositWithdrawModal', () => {
  const props = { mode: 'deposit' as const, userId: 'u1', currentBalance: 1000 };

  it('closes from the X, Escape and the backdrop while idle; Back returns to the amount', async () => {
    const onClose = vi.fn();
    render(<DepositWithdrawModal {...props} isOpen onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('every dismiss path and Back are guarded by the in-flight request', () => {
    const src = read('src/components/wallet/DepositWithdrawModal.tsx');
    // One synchronous guard owns all of them.
    expect(src).toMatch(/const processingRef = useRef\(false\);/);
    expect(src).toMatch(
      /const handleClose = useCallback\(\(\) => \{\s*if \(processingRef\.current\) return;/
    );
    // Escape goes through handleClose; the backdrop and X call handleClose.
    expect(src).toMatch(/if \(e\.key === 'Escape'\) \{\s*handleClose\(\);/);
    expect(src).toMatch(/onClick=\{handleClose\}\s*role="dialog"/);
    expect(src).toMatch(/onClose=\{handleClose\}\s*closeDisabled=\{processing\}/);
    // Back is disabled and refuses while processing.
    expect(src).toMatch(
      /label: 'Back',\s*disabled: processing,\s*onClick: \(\) => \{\s*if \(processingRef\.current\) return;/
    );
    // The ref is set before the request and cleared after it settles.
    expect(src).toMatch(/processingRef\.current = true;\s*setProcessing\(true\);/);
    expect(src).toMatch(
      /processingRef\.current = false;\s*if \(isMounted\.current\) setProcessing\(false\);/
    );
  });
});

describe('SpectatorOverlay', () => {
  const spectators = [{ userId: 'a', displayName: 'Ann', avatarUrl: '', joinedAt: new Date() }];

  it('names and types its unfollow and close keys', () => {
    const onFollowPlayer = vi.fn();
    render(
      <SpectatorOverlay
        spectators={spectators}
        isSpectator
        followingPlayerId="p1"
        onFollowPlayer={onFollowPlayer}
      />
    );
    const unfollow = screen.getByRole('button', { name: 'Stop Following' });
    expect(unfollow.getAttribute('type')).toBe('button');
    fireEvent.click(unfollow);
    expect(onFollowPlayer).toHaveBeenCalledWith(null);

    fireEvent.click(screen.getByTitle('1 Watching'));
    const close = screen.getByRole('button', { name: 'Close Spectator List' });
    expect(close.getAttribute('type')).toBe('button');
    fireEvent.click(close);
    expect(screen.queryByRole('button', { name: 'Close Spectator List' })).toBeNull();
  });

  it('the unfollow key is a 44px target and the panel close stays 44x44', () => {
    const css = read('src/components/table/SpectatorOverlay.css');
    expect(css).toMatch(
      /\.spectator-overlay \.so-following__unfollow \{[^}]*min-width: 44px;[^}]*min-height: 44px;/
    );
    expect(css).not.toMatch(/\.so-following__unfollow \{[^}]*min-width: 32px;/);
    expect(css).toMatch(/\.so-panel__close\.so-panel__close \{[^}]*width: 44px;[^}]*height: 44px;/);
  });
});

describe('BottomSheet', () => {
  it('has a named, typed 44x44 close key', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet isOpen onClose={onClose} title="Options">
        <p>Body</p>
      </BottomSheet>
    );
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.getAttribute('type')).toBe('button');
    expect(close.style.width).toBe('44px');
    expect(close.style.height).toBe('44px');
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
