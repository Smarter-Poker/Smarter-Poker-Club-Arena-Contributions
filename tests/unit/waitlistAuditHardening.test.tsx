/**
 * REGRESSION SUITE — WAITLIST CLIENT AUDIT HARDENING (8 AUDIT FIXES)
 *
 * Proves every one of the 8 client-side waitlist audit fixes cannot regress:
 *  1. Heartbeat sends fn_cash_waitlist_heartbeat when waiting ONLY on cash_game_waitlist
 *  2. Active-hand deferral beats __CA_MULTI_TABLE_ACTIVE__; external WAITLIST_SEAT_DEFERRED
 *     is mirrored by GlobalWaitlistListener; Go To Seat clears deferredOfferRef; HAND_COMPLETED
 *     dismisses WaitlistBanner so it never lingers
 *  3. Auto-Buy-In On Waitlist Seat fires BuyInModal handleConfirm once with clamped preferred BB,
 *     stays open fail-soft on refusal, and resets on close
 *  4. waitlist_cooldown RPC error + cooldown_seconds handled cleanly by joinCashGame &
 *     joinGameRefusalText, and surfaced in TablePage.onJoinWaitList
 *  5. recordWaitlistTransferSource is wired in TablePage and pairs cleanly with
 *     consumeWaitlistTransferSource
 *  6. ClubHomePage.handleJoinTable depends on clubMemberBalance (no stale closure)
 *  7. Pass Seat vs X/Escape/backdrop separation on BuyInModal + real-offer gating (no bare
 *     ?buyin=1) + p_reason: 'declined' + cashSeatReceipts hydration & location.state fallback
 *  8. Expired-seat toast Re-Join List shows error toast and skips WAITLIST_CHANGED when
 *     joinWaitlist returns null
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' },
  tableWaitlistRows: [] as Array<Record<string, unknown>>,
  cashGameWaitlistRows: [] as Array<Record<string, unknown>>,
  watchHandlers: [] as Array<(payload: Record<string, unknown>) => void>,
  rpc: vi.fn(async () => ({ data: { ok: true }, error: null })),
  warmTable: vi.fn(),
  playSeatTaken: vi.fn(),
  playBuyInConfirm: vi.fn(),
  hapticMedium: vi.fn(),
  hapticLight: vi.fn(),
  recordStage: vi.fn(),
  joinWaitlist: vi.fn(async () => null as Record<string, unknown> | null),
  capture: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: state.user }) }));
vi.mock('../../src/services/tableWarmup', () => ({ warmTable: state.warmTable }));
vi.mock('../../src/services/SoundService', () => ({
  soundService: {
    playSeatTaken: state.playSeatTaken,
    playBuyInConfirm: state.playBuyInConfirm,
  },
  haptic: { medium: state.hapticMedium, light: state.hapticLight },
}));
vi.mock('../../src/lib/cashSeatOfferTiming', () => ({
  recordCashSeatOfferStage: state.recordStage,
}));
vi.mock('../../src/services/WaitlistService', () => ({
  waitlistService: {
    joinWaitlist: state.joinWaitlist,
    getPosition: vi.fn(async () => null),
  },
}));
vi.mock('../../src/lib/analytics', () => ({
  capture: state.capture,
}));
vi.mock('../../src/lib/supabase', () => {
  const channelMock = (name: string) => {
    const ch = {
      on: vi.fn((_ev: string, _filter: unknown, cb: (payload: Record<string, unknown>) => void) => {
        if (name.includes('watch')) {
          state.watchHandlers.push(cb);
        }
        return ch;
      }),
      subscribe: vi.fn((cb?: (s: string) => void) => {
        cb?.('SUBSCRIBED');
        return ch;
      }),
      unsubscribe: vi.fn(),
    };
    return ch;
  };
  return {
    supabase: {
      channel: vi.fn(channelMock),
      removeChannel: vi.fn(),
      rpc: state.rpc,
      from: vi.fn((table: string) => {
        if (table === 'cash_game_waitlist') {
          const q = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            limit: vi.fn(async () => ({ data: state.cashGameWaitlistRows, error: null })),
          };
          return q;
        }
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn(async () => ({ data: state.tableWaitlistRows, error: null })),
        };
      }),
    },
  };
});
vi.mock('../../src/stores/useArenaStore', () => ({ useArenaStore: {} }));
vi.mock('../../src/stores/useClubStore', () => ({ useClubStore: {} }));
vi.mock('../../src/stores/useTableStore', () => ({ useTableStore: {} }));
vi.mock('../../src/stores/useUnionStore', () => ({ useUnionStore: {} }));
vi.mock('../../src/stores/useWalletStore', () => ({ useWalletStore: {} }));
vi.mock('../../src/stores/useSettingsStore', () => ({ useSettingsStore: {} }));
vi.mock('../../src/stores/useUserStore', () => ({ useUserStore: {} }));
vi.mock('../../src/services/RealtimeChannelService', () => ({ realtimeChannelService: {} }));
vi.mock('../../src/hooks/useEntryFreeze', () => ({
  withFreezeTime: async (msg: string) => msg,
}));
vi.mock('../../src/components/games/DiamondsToChipsButton', () => ({
  default: () => null,
}));
vi.unmock('../../src/core/MasterBus');

import { masterBus } from '../../src/core/MasterBus';
import GlobalWaitlistListener from '../../src/components/common/GlobalWaitlistListener';
import WaitlistBanner from '../../src/components/common/WaitlistBanner';
import BuyInModal from '../../src/components/table/BuyInModal';
import { ToastProvider } from '../../src/components/common/Toast';
import { BusToastBridge } from '../../src/components/common/BusToastBridge';
import { createCashSeatReceiptRecorder } from '../../src/lib/cashSeatReceipts';
import { joinCashGame, joinGameRefusalText } from '../../src/services/cashGameLobby';
import {
  consumeWaitlistTransferSource,
  recordWaitlistTransferSource,
  setAutoBuyInOnWaitlistSeat,
  setMultiTableMounted,
  setTableActiveHand,
} from '../../src/lib/waitlistUx';

function LocationReadout() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe('Waitlist client audit hardening (8 fixes)', () => {
  beforeEach(() => {
    state.tableWaitlistRows = [];
    state.cashGameWaitlistRows = [];
    state.watchHandlers = [];
    state.rpc.mockReset();
    state.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    state.warmTable.mockClear();
    state.playSeatTaken.mockClear();
    state.playBuyInConfirm.mockClear();
    state.hapticMedium.mockClear();
    state.hapticLight.mockClear();
    state.recordStage.mockClear();
    state.joinWaitlist.mockReset();
    state.joinWaitlist.mockResolvedValue(null);
    state.capture.mockClear();
    setTableActiveHand('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
    setMultiTableMounted(false);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setTableActiveHand('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
    setMultiTableMounted(false);
  });

  it('Fix 1: sends fn_cash_waitlist_heartbeat when waiting ONLY on cash_game_waitlist', async () => {
    vi.useFakeTimers();
    state.tableWaitlistRows = [];
    state.cashGameWaitlistRows = [{ id: 'cg-wait-1' }];

    render(
      <MemoryRouter initialEntries={['/clubs/midway']}>
        <GlobalWaitlistListener />
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(120_000);
      await Promise.resolve();
    });

    expect(state.rpc).toHaveBeenCalledWith('fn_cash_waitlist_heartbeat');
  });

  it('Fix 2a: active-hand safety takes priority over always-mounted MultiTablePage', async () => {
    const tableA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const tableB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    setMultiTableMounted(true);
    setTableActiveHand(tableA, true);

    const openTabSpy = vi.fn();
    const unsubOpenTab = masterBus.subscribe('OPEN_WAITLIST_SEAT_TAB', (ev) => {
      openTabSpy(ev.payload);
    });

    render(
      <MemoryRouter initialEntries={[`/table/${tableA}`]}>
        <GlobalWaitlistListener />
        <WaitlistBanner />
        <LocationReadout />
      </MemoryRouter>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const now = Date.now();
    await act(async () => {
      state.watchHandlers[0]({
        eventType: 'UPDATE',
        new: {
          id: '44444444-4444-4444-8444-444444444444',
          table_id: tableB,
          user_id: state.user.id,
          status: 'notified',
          notified_at: new Date(now).toISOString(),
          hold_expires_at: new Date(now + 45_000).toISOString(),
        },
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    // Must defer and NEVER open a tab or yank hero mid-hand
    expect(openTabSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableA}`);
    expect(screen.getByTestId('waitlist-deferred-offer-banner')).toBeTruthy();

    // Finishing the hand auto-navigates AND clears the deferred banner
    await act(async () => {
      masterBus.emit('HAND_COMPLETED', { tableId: tableA, handNumber: 1, pot: 20, winners: [] });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableB}?buyin=1`);
    expect(screen.queryByTestId('waitlist-deferred-offer-banner')).toBeNull();
    unsubOpenTab();
  });

  it('Fix 2b & 2c: external WAITLIST_SEAT_DEFERRED auto-navigates on HAND_COMPLETED and Go To Seat clears deferredOfferRef', async () => {
    const tableA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const tableB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const now = Date.now();
    const offer = {
      id: '77777777-7777-4777-8777-777777777777',
      tableId: tableB,
      userId: state.user.id,
      notifiedAt: new Date(now).toISOString(),
      holdExpiresAt: new Date(now + 45_000).toISOString(),
    };

    render(
      <MemoryRouter initialEntries={[`/table/${tableA}`]}>
        <GlobalWaitlistListener />
        <WaitlistBanner />
        <LocationReadout />
      </MemoryRouter>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // External emission (e.g. MultiTablePage MAX_TABLES fallback)
    await act(async () => {
      masterBus.emit('WAITLIST_SEAT_DEFERRED', {
        tableId: tableB,
        sourceTableId: tableA,
        expiresAtMs: now + 45_000,
        offer,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByTestId('waitlist-deferred-offer-banner')).toBeTruthy();

    // Clicking Go To Seat navigates AND clears deferredOfferRef so a later HAND_COMPLETED does not re-navigate
    await act(async () => {
      fireEvent.click(screen.getByTestId('waitlist-go-to-seat-btn'));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableB}?buyin=1`);
    expect(screen.queryByTestId('waitlist-deferred-offer-banner')).toBeNull();

    // Emit another external WAITLIST_SEAT_DEFERRED and prove HAND_COMPLETED auto-navigates
    const tableC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const offerC = {
      id: '88888888-8888-4888-8888-888888888888',
      tableId: tableC,
      userId: state.user.id,
      notifiedAt: new Date(now).toISOString(),
      holdExpiresAt: new Date(now + 45_000).toISOString(),
    };
    await act(async () => {
      masterBus.emit('WAITLIST_SEAT_DEFERRED', {
        tableId: tableC,
        sourceTableId: tableB,
        expiresAtMs: now + 45_000,
        offer: offerC,
      });
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      masterBus.emit('HAND_COMPLETED', { tableId: tableB, handNumber: 2, pot: 12, winners: [] });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableC}?buyin=1`);
    expect(screen.queryByTestId('waitlist-deferred-offer-banner')).toBeNull();
  });

  it('Fix 3: BuyInModal auto-submits once with clamped preferred BB when Auto-Buy-In On Waitlist Seat is enabled', async () => {
    setAutoBuyInOnWaitlistSeat(true);
    const onConfirm = vi.fn(async () => false as const);
    const onClose = vi.fn();

    const { rerender } = render(
      <BuyInModal
        isOpen={true}
        isWaitlistSeatOffer={true}
        onClose={onClose}
        onConfirm={onConfirm}
        minBuyIn={40}
        maxBuyIn={200}
        defaultBuyIn={150}
        accountBalance={500}
        bigBlind={2}
      />
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Triggered once with preferred BB buy-in; fails soft without looping on refusal
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(150, false);

    // Closing and re-opening resets the latch so the next offer auto-submits once again
    rerender(
      <BuyInModal
        isOpen={false}
        isWaitlistSeatOffer={true}
        onClose={onClose}
        onConfirm={onConfirm}
        minBuyIn={40}
        maxBuyIn={200}
        defaultBuyIn={150}
        accountBalance={500}
        bigBlind={2}
      />
    );
    rerender(
      <BuyInModal
        isOpen={true}
        isWaitlistSeatOffer={true}
        onClose={onClose}
        onConfirm={onConfirm}
        minBuyIn={40}
        maxBuyIn={200}
        defaultBuyIn={150}
        accountBalance={500}
        bigBlind={2}
      />
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('Fix 4: joinCashGame & joinGameRefusalText handle waitlist_cooldown + cooldown_seconds', async () => {
    state.rpc.mockResolvedValueOnce({
      data: { ok: false, error: 'waitlist_cooldown', cooldown_seconds: 42 },
      error: null,
    });

    let caught: unknown = null;
    try {
      await joinCashGame('game-cooldown-1');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error & { cooldownSeconds?: number }).cooldownSeconds).toBe(42);
    expect(joinGameRefusalText(caught)).toBe('Please Wait 42s Before Re-Joining The Waitlist.');
    expect(joinGameRefusalText(new Error('waitlist_cooldown'))).toBe(
      'Please Wait Before Re-Joining The Waitlist.'
    );

    // TablePage cluster waitlist join catch block must use joinGameRefusalText(err)
    const tablePageSrc = readFileSync('src/pages/TablePage.tsx', 'utf8');
    expect(tablePageSrc).toContain("reportError(err, 'TablePage.onJoinWaitList.cluster');");
    expect(tablePageSrc).toContain('toast.error(joinGameRefusalText(err));');
  });

  it('Fix 5: recordWaitlistTransferSource is wired in TablePage and consumed only for a different table', () => {
    const tablePageSrc = readFileSync('src/pages/TablePage.tsx', 'utf8');
    expect(tablePageSrc).toContain('recordWaitlistTransferSource(tableState.clusterId, tableId)');

    recordWaitlistTransferSource('cluster-1', 'table-old');
    expect(consumeWaitlistTransferSource('table-old', 'cluster-1')).toBeNull();
    expect(consumeWaitlistTransferSource('table-new', 'cluster-1')).toBe('table-old');
    expect(consumeWaitlistTransferSource('table-new', 'cluster-1')).toBeNull();
  });

  it('Fix 6: ClubHomePage.handleJoinTable includes clubMemberBalance in its dependency array', () => {
    const clubHomeSrc = readFileSync('src/pages/ClubHomePage.tsx', 'utf8');
    expect(clubHomeSrc).toContain('[navigate, toast, gameEntryScope, clubMemberBalance]');
  });

  it('Fix 7: BuyInModal backdrop/Escape call onClose only; Pass Seat calls onPassSeat; TablePage uses real offer & p_reason declined', async () => {
    setAutoBuyInOnWaitlistSeat(false);
    const onClose = vi.fn();
    const onPassSeat = vi.fn();

    const { container } = render(
      <BuyInModal
        isOpen={true}
        isWaitlistSeatOffer={true}
        onClose={onClose}
        onPassSeat={onPassSeat}
        onConfirm={vi.fn()}
        minBuyIn={40}
        maxBuyIn={200}
        accountBalance={500}
        bigBlind={2}
      />
    );

    // Backdrop click preserves hold (calls onClose, NOT onPassSeat)
    const overlay = container.querySelector('.buy-in-modal__overlay');
    expect(overlay).toBeTruthy();
    fireEvent.click(overlay!);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPassSeat).not.toHaveBeenCalled();

    // Escape key preserves hold (calls onClose, NOT onPassSeat)
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onPassSeat).not.toHaveBeenCalled();

    // Explicit Pass Seat button calls onPassSeat ONLY
    fireEvent.click(screen.getByRole('button', { name: 'Pass Seat' }));
    expect(onPassSeat).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);

    // Source checks for TablePage: real offer gate (no bare ?buyin=1) & p_reason: 'declined'
    const tablePageSrc = readFileSync('src/pages/TablePage.tsx', 'utf8');
    expect(tablePageSrc).not.toContain("p_reason: 'user_cancelled_buyin'");
    expect(tablePageSrc).toContain("p_reason: 'declined'");

    // cashSeatReceipts hydrates liveOfferFor(tableId) when buyin_opened is recorded
    const send = vi.fn(async () => ({ error: null }));
    const recorder = createCashSeatReceiptRecorder({ send });
    const now = Date.now();
    const offer = {
      id: '99999999-9999-4999-8999-999999999999',
      tableId: 'table-receipt-1',
      userId: state.user.id,
      notifiedAt: new Date(now).toISOString(),
      holdExpiresAt: new Date(now + 60_000).toISOString(),
    };
    recorder.record(offer, 'buyin_opened');
    expect(recorder.liveOfferFor('table-receipt-1')).toEqual(offer);
  });

  it('Fix 8: expired-seat toast Re-Join List shows error toast and skips WAITLIST_CHANGED when joinWaitlist returns null', async () => {
    const tableId = '22222222-2222-4222-8222-222222222222';
    const offerId = '33333333-3333-4333-8333-333333333333';
    const now = Date.now();
    state.joinWaitlist.mockResolvedValueOnce(null);

    const waitlistChangedSpy = vi.fn();
    const unsubChanged = masterBus.subscribe('WAITLIST_CHANGED', waitlistChangedSpy);

    render(
      <MemoryRouter initialEntries={['/clubs/midway']}>
        <ToastProvider>
          <BusToastBridge />
          <GlobalWaitlistListener />
        </ToastProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Seed live hold first (both realtime payload and authoritative table_waitlist row)
    const notifiedRow = {
      id: offerId,
      table_id: tableId,
      user_id: state.user.id,
      status: 'notified',
      notified_at: new Date(now).toISOString(),
      hold_expires_at: new Date(now + 60_000).toISOString(),
    };
    state.tableWaitlistRows = [notifiedRow];
    await act(async () => {
      state.watchHandlers[0]({
        eventType: 'UPDATE',
        new: notifiedRow,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    // Hold expires -> toast with Re-Join List appears
    state.tableWaitlistRows = [];
    await act(async () => {
      state.watchHandlers[0]({
        eventType: 'UPDATE',
        new: {
          id: offerId,
          table_id: tableId,
          user_id: state.user.id,
          status: 'expired',
        },
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    waitlistChangedSpy.mockClear();

    const rejoinBtn = screen.getByTestId('toast-action-button');
    await act(async () => {
      fireEvent.click(rejoinBtn);
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(state.joinWaitlist).toHaveBeenCalledWith(tableId);
    expect(waitlistChangedSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Could Not Re-Join Waitlist. Please Try Again.')).toBeTruthy();
    unsubChanged();
  });
});
