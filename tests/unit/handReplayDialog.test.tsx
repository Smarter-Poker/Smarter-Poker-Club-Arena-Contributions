/**
 * THE HAND REPLAY SHEET IS A REAL DIALOG (Wave K).
 *
 * It was a bare div over the table: no dialog role, no name, a close button
 * with no type and only a glyph for a name, no Escape, and `100vh`, which on
 * iOS Safari is the height WITHOUT the browser chrome so the replay's bottom
 * sat under it. This renders the REAL TableModalsLayer with the sheet open.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TableModalsLayer } from '../../src/components/table/TableModalsLayer';
import { ToastProvider } from '../../src/components/common/Toast';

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
    showThrowableSelector: false,
    onThrowableSelect: () => {},
    onThrowableClose: () => {},
    selectedPlayerForNotes: null,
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

afterEach(() => cleanup());

describe('the Hand Replay sheet', () => {
  it('is a named modal dialog with a typed, named close button, sized in dvh', () => {
    const onCloseHandReplay = vi.fn();
    renderLayer({ showHandReplay: true, lastHandId: null, onCloseHandReplay });
    const dialog = screen.getByRole('dialog', { name: 'Hand Replay' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('style') ?? '').toMatch(/max-height:\s*100dvh/);
    expect(dialog.getAttribute('style') ?? '').not.toMatch(/100vh/);

    const close = screen.getByRole('button', { name: 'Close Hand Replay' });
    expect(close.getAttribute('type')).toBe('button');
    fireEvent.click(close);
    expect(onCloseHandReplay).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape, and only while it is open', () => {
    const onCloseHandReplay = vi.fn();
    const { rerender } = renderLayer({ showHandReplay: true, lastHandId: null, onCloseHandReplay });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseHandReplay).toHaveBeenCalledTimes(1);

    const props = {
      ...baseProps(),
      showHandReplay: false,
      lastHandId: null,
      onCloseHandReplay,
    } as unknown as React.ComponentProps<typeof TableModalsLayer>;
    rerender(
      <MemoryRouter>
        <ToastProvider>
          <TableModalsLayer {...props} />
        </ToastProvider>
      </MemoryRouter>
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseHandReplay).toHaveBeenCalledTimes(1);
  });
});
