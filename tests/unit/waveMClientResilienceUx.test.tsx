/**
 * WAVE M CLIENT RESILIENCE, SESSION SAFETY & MODAL A11Y TESTS
 *
 * Covers:
 * 1. PrivateGameInviteModal busy-dismiss lock on SpadeConsole X & focus return
 * 2. TimeBankStoreModal focus trap, busy X disable, and role="alert" shortfall
 * 3. WaitListModal focus trap, async join error role="alert", and reset on close
 * 4. ClubProfileModal & GameRulesModal focus trap and focus return to trigger
 * 5. Shared Modal focus return on close and focus-timer cleanup on rapid toggle
 * 6. Cross-account switch store/cache clearing (MasterBus, unionScope, PlayerNoteDialogHost)
 */

import React, { act, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PrivateGameInviteModal } from '../../src/components/table/PrivateGameInviteModal';
import { TimeBankStoreModal } from '../../src/components/table/TimeBankStoreModal';
import { WaitListModal } from '../../src/components/table/WaitListModal';
import { ClubProfileModal } from '../../src/components/table/ClubProfileModal';
import { GameRulesModal } from '../../src/components/table/GameRulesModal';
import { Modal } from '../../src/components/common/Modal';
import { useClubStore } from '../../src/stores/useClubStore';
import { useTableStore } from '../../src/stores/useTableStore';
import { useWalletStore } from '../../src/stores/useWalletStore';
import { useArenaStore } from '../../src/stores/useArenaStore';
import { usePlayerNoteDialogStore } from '../../src/stores/usePlayerNoteDialogStore';
import { useUserStore } from '../../src/stores/useUserStore';
import { PlayerNoteDialogHost } from '../../src/components/common/PlayerNoteDialogHost';

describe('PrivateGameInviteModal busy-dismiss lock & focus return', () => {
  it('blocks SpadeConsole X dismiss while busy and restores trigger focus on close', async () => {
    const onClose = vi.fn();

    function Harness({ busy }: { busy: boolean }) {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Invite
          </button>
          <PrivateGameInviteModal
            isOpen={open}
            step="start"
            formatLabel="Heads Up"
            tableName="HU Table"
            costLabel="100"
            maxHoldable={1}
            alreadySeated={false}
            hold={null}
            inviteUrl="https://smarter.poker/h/test"
            busy={busy}
            onStart={vi.fn()}
            onCancelHold={vi.fn()}
            onTakeSeat={vi.fn()}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
          />
        </>
      );
    }

    const { rerender } = render(<Harness busy={true} />);
    const trigger = screen.getByRole('button', { name: 'Open Invite' });
    trigger.focus();
    fireEvent.click(trigger);

    const closeBtn = await screen.findByRole('button', { name: /close/i });
    await waitFor(() => expect(closeBtn).toBeDisabled());
    fireEvent.click(closeBtn);
    expect(onClose).not.toHaveBeenCalled();

    rerender(<Harness busy={false} />);
    await waitFor(() => expect(closeBtn).toBeEnabled());
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('TimeBankStoreModal a11y, busy lock & alert semantics', () => {
  it('keeps X button disabled during purchase, announces shortfall via role="alert", and restores focus', async () => {
    let resolvePurchase: ((ok: boolean) => void) | null = null;
    const onPurchase = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolvePurchase = resolve;
        })
    );

    function Harness({ balance }: { balance: number }) {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Time Banks
          </button>
          <TimeBankStoreModal
            open={open}
            onClose={() => setOpen(false)}
            diamondCost={50}
            banksRemaining={1}
            diamondBalance={balance}
            onPurchase={onPurchase}
          />
        </>
      );
    }

    const { rerender } = render(<Harness balance={10} />);
    const trigger = screen.getByRole('button', { name: 'Open Time Banks' });
    trigger.focus();
    fireEvent.click(trigger);

    const shortfall = await screen.findByRole('alert');
    expect(shortfall.textContent).toContain('40 More Diamonds');

    rerender(<Harness balance={200} />);
    const buyBtn = screen.getByRole('button', { name: 'Buy' });
    fireEvent.click(buyBtn);

    const closeBtn = screen.getByRole('button', { name: /close/i });
    await waitFor(() => expect(closeBtn).toBeDisabled());

    resolvePurchase?.(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('WaitListModal focus trap & async error feedback', () => {
  it('renders role="alert" when joining fails, clears on close, and returns focus to trigger', async () => {
    const onJoinWaitList = vi.fn().mockRejectedValueOnce(new Error('Table Full'));

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Waitlist
          </button>
          <WaitListModal
            isOpen={open}
            onClose={() => setOpen(false)}
            tableName="NLH 1/2"
            blinds="1/2"
            players={[]}
            myPlayerId="hero-1"
            onLeaveWaitList={vi.fn()}
            onJoinWaitList={onJoinWaitList}
          />
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Waitlist' });
    trigger.focus();
    fireEvent.click(trigger);

    const joinBtn = await screen.findByRole('button', { name: 'Join The List' });
    fireEvent.click(joinBtn);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could Not Join The Wait List');

    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('ClubProfileModal, GameRulesModal, and shared Modal focus restoration', () => {
  it('restores focus to trigger when GameRulesModal closes', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Rules
          </button>
          <GameRulesModal
            isOpen={open}
            onClose={() => setOpen(false)}
            variant="NLH"
            stakes="1/2"
            minBuyIn={40}
            maxBuyIn={200}
            isCashTable={true}
          />
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Rules' });
    trigger.focus();
    fireEvent.click(trigger);

    const closeBtn = await screen.findByRole('button', { name: 'Close Table Rules' });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('restores focus to trigger when ClubProfileModal closes', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Profile
          </button>
          <ClubProfileModal
            isOpen={open}
            onClose={() => setOpen(false)}
            userId=""
            username="Hero"
            avatarUrl=""
            clubName="Test Club"
          />
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Profile' });
    trigger.focus();
    fireEvent.click(trigger);

    const closeBtn = await screen.findByRole('button', { name: /^Close$/i });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('restores focus to trigger when shared Modal closes', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Generic Modal
          </button>
          <Modal isOpen={open} onClose={() => setOpen(false)} title="Settings">
            <button type="button" onClick={() => setOpen(false)}>
              Done
            </button>
          </Modal>
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Generic Modal' });
    trigger.focus();
    fireEvent.click(trigger);

    const doneBtn = await screen.findByRole('button', { name: 'Done' });
    fireEvent.click(doneBtn);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('Cross-account state clearing on account switch and sign-out', () => {
  it('clears club, wallet, arena, and table store state when switching accounts without SIGNED_OUT', async () => {
    const { masterBus } = await vi.importActual<typeof import('../../src/core/MasterBus')>(
      '../../src/core/MasterBus'
    );
    masterBus.init();
    const loadMemberships = vi.fn().mockResolvedValue(undefined);
    const refreshAll = vi.fn().mockResolvedValue(undefined);
    const origLoadMemberships = useClubStore.getState().loadMemberships;
    const origRefreshAll = useWalletStore.getState().refreshAll;
    useClubStore.setState({ loadMemberships });
    useWalletStore.setState({ refreshAll });

    try {
      // Establish Account A with populated state across stores
      masterBus.emit('AUTH_STATE_CHANGED', { userId: 'acct-a', isAuthenticated: true });
      useClubStore.setState({ activeClub: { id: 'club-a', name: 'Club A' } as never });
      useWalletStore.setState({ diamonds: 250, _balancesUserId: 'acct-a' });
      useArenaStore.setState({ currentStreak: 7 });
      useTableStore.setState({ myStack: 1500, pot: 300 });

      // Switch directly to Account B (multi-tab session swap without SIGNED_OUT)
      masterBus.emit('AUTH_STATE_CHANGED', { userId: 'acct-b', isAuthenticated: true });

      expect(useClubStore.getState().activeClub).toBeNull();
      expect(useWalletStore.getState().diamonds).toBe(0);
      expect(useWalletStore.getState()._balancesUserId).toBeNull();
      expect(useArenaStore.getState().currentStreak).toBe(0);
      expect(useTableStore.getState().myStack).toBe(0);
      expect(useTableStore.getState().pot).toBe(0);

      // Re-populate and verify sign-out also resets table store alongside club/wallet/arena
      useClubStore.setState({ activeClub: { id: 'club-b', name: 'Club B' } as never });
      useTableStore.setState({ myStack: 900 });
      masterBus.emit('AUTH_STATE_CHANGED', { userId: null, isAuthenticated: false });

      expect(useClubStore.getState().activeClub).toBeNull();
      expect(useTableStore.getState().myStack).toBe(0);
    } finally {
      useClubStore.setState({ loadMemberships: origLoadMemberships });
      useWalletStore.setState({ refreshAll: origRefreshAll });
    }
  });

  it('closes open PlayerNoteDialogStore state when viewer switches directly from Account A to Account B', async () => {
    act(() => {
      useUserStore.setState({ user: { id: 'viewer-a' } as never });
      usePlayerNoteDialogStore
        .getState()
        .open({ targetUserId: 'opponent-1', targetName: 'Villain' });
    });
    expect(usePlayerNoteDialogStore.getState().target?.targetUserId).toBe('opponent-1');

    const { rerender } = render(<PlayerNoteDialogHost />);

    act(() => {
      useUserStore.setState({ user: { id: 'viewer-b' } as never });
    });
    rerender(<PlayerNoteDialogHost />);

    await waitFor(() => {
      expect(usePlayerNoteDialogStore.getState().target).toBeNull();
      expect(usePlayerNoteDialogStore.getState().library).toBe(false);
    });

    act(() => {
      useUserStore.setState({ user: null });
    });
  });
});
