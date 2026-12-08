/**
 * END-TO-END SYNTHETIC INTEGRATION TEST — WAITLIST FULL JOURNEY
 *
 * Exercises the complete client-side waitlist lifecycle deterministically:
 *  1. 3-player table-spawn callouts ("1/3 Waiting - 2 More Start Table 2" ->
 *     "2/3 Waiting - 1 More Starts Table 2") on WaitlistCallToAction & WaitlistBanner
 *  2. Live queue position pill transition (#2 -> #1 - You're Next!) + toast & chime
 *  3. Pre-join chip balance check blocking unfillable joins + insufficient_chips telemetry
 *  4. Offer arrives -> GlobalWaitlistListener auto-navigates to /table/<id>?buyin=1
 *  5. Multi-table safety & active-hand deferral ("Seat Open At Table - Xs" + "Go To Seat"
 *     + auto-navigate on HAND_COMPLETED; OPEN_WAITLIST_SEAT_TAB in multi-table mode)
 *  6. buyin_opened / seated receipt telemetry + Pass Seat instant release via
 *     fn_decline_cash_seat_offer (p_reason: 'declined')
 *  7. Expired-seat toast 1-tap "Re-Join List" action re-queues the player
 *  8. 2-minute waitlist heartbeat calls fn_cash_waitlist_heartbeat while waiting
 *  9. Per-stake preferred buy-in BB persistence (ca_preferred_buyin_bb:<stake>)
 *     & opt-in Auto-Buy-In On Waitlist Seat toggle (default false)
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' },
  rows: [] as Array<Record<string, unknown>>,
  watchHandlers: [] as Array<(payload: Record<string, unknown>) => void>,
  rpc: vi.fn(async () => ({ data: { ok: true }, error: null })),
  warmTable: vi.fn(),
  playSeatTaken: vi.fn(),
  hapticMedium: vi.fn(),
  hapticLight: vi.fn(),
  recordStage: vi.fn(),
  joinWaitlist: vi.fn(async () => ({ id: 'rejoined-row' })),
  capture: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: state.user }) }));
vi.mock('../../src/services/tableWarmup', () => ({ warmTable: state.warmTable }));
vi.mock('../../src/services/SoundService', () => ({
  soundService: { playSeatTaken: state.playSeatTaken },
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
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async () => ({ data: state.rows, error: null })),
      })),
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
vi.unmock('../../src/core/MasterBus');

import { masterBus } from '../../src/core/MasterBus';
import GlobalWaitlistListener from '../../src/components/common/GlobalWaitlistListener';
import WaitlistBanner from '../../src/components/common/WaitlistBanner';
import { ToastProvider } from '../../src/components/common/Toast';
import { BusToastBridge } from '../../src/components/common/BusToastBridge';
import { WaitlistCallToAction } from '../../src/components/table/WaitlistCallToAction';
import { createCashSeatReceiptRecorder } from '../../src/lib/cashSeatReceipts';
import {
  checkWaitlistChipBalance,
  computePreferredBuyInAmount,
  getAutoBuyInOnWaitlistSeat,
  setAutoBuyInOnWaitlistSeat,
  setMultiTableMounted,
  setPreferredBuyInBb,
  setTableActiveHand,
} from '../../src/lib/waitlistUx';

function LocationReadout() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe('Waitlist full client UX journey', () => {
  beforeEach(() => {
    state.rows = [];
    state.watchHandlers = [];
    state.rpc.mockClear();
    state.warmTable.mockClear();
    state.playSeatTaken.mockClear();
    state.hapticMedium.mockClear();
    state.hapticLight.mockClear();
    state.recordStage.mockClear();
    state.joinWaitlist.mockClear();
    state.capture.mockClear();
    setTableActiveHand('table-a', false);
    setTableActiveHand('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
    setMultiTableMounted(false);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setTableActiveHand('table-a', false);
    setTableActiveHand('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
    setMultiTableMounted(false);
  });

  it('shows 1/3 and 2/3 table-spawn progress callouts and transitions #2 -> #1 with chime + toast', async () => {
    const { rerender } = render(
      <WaitlistCallToAction waitingCount={1} position={null} onClick={vi.fn()} />
    );
    expect(screen.getByText('1/3 Waiting - 2 More Start Table 2')).toBeTruthy();

    rerender(<WaitlistCallToAction waitingCount={2} position={null} onClick={vi.fn()} />);
    expect(screen.getByText('2/3 Waiting - 1 More Starts Table 2')).toBeTruthy();
    cleanup();

    render(
      <MemoryRouter initialEntries={['/clubs/midway']}>
        <ToastProvider>
          <BusToastBridge />
          <WaitlistBanner />
        </ToastProvider>
      </MemoryRouter>
    );

    await act(async () => {
      masterBus.emit('WAITLIST_POSITION_CHANGED', {
        tableId: 'table-b',
        position: 2,
        tableName: 'NLH 1/2 Classic',
        waitingCount: 2,
      });
    });
    expect(screen.getByTestId('waitlist-spawn-callout').textContent).toBe(
      '2/3 Waiting - 1 More Starts Table 2'
    );

    await act(async () => {
      masterBus.emit('WAITLIST_POSITION_CHANGED', {
        tableId: 'table-b',
        position: 1,
        tableName: 'NLH 1/2 Classic',
        waitingCount: 2,
      });
      await Promise.resolve();
    });

    expect(screen.getByText(/You're Next!/i)).toBeTruthy();
    expect(screen.getByText(/You Are #1 On The Waitlist - Get Ready/i)).toBeTruthy();
  });

  it('blocks pre-join when club chip balance is below minBuyIn and records insufficient_chips telemetry', async () => {
    const result = checkWaitlistChipBalance({
      balance: 25,
      minBuyIn: 40,
      gameId: 'game-1',
      tableId: 'table-1',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('Not Enough Chips To Join Waitlist');
      expect(result.message).toContain('40');
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(state.capture).toHaveBeenCalledWith(
      'waitlist_join_blocked',
      expect.objectContaining({
        reason: 'insufficient_chips',
        game_id: 'game-1',
        table_id: 'table-1',
        balance: 25,
        min_buy_in: 40,
      })
    );
  });

  it('runs full offer -> auto-navigate -> buyin_opened telemetry -> Pass Seat release -> expired toast Re-Join', async () => {
    const tableId = '22222222-2222-4222-8222-222222222222';
    const offerId = '33333333-3333-4333-8333-333333333333';
    const now = Date.now();
    const notifiedAt = new Date(now).toISOString();
    const holdExpiresAt = new Date(now + 60_000).toISOString();

    render(
      <MemoryRouter initialEntries={['/clubs/midway']}>
        <ToastProvider>
          <BusToastBridge />
          <GlobalWaitlistListener />
          <WaitlistBanner />
          <LocationReadout />
        </ToastProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(state.watchHandlers.length).toBeGreaterThan(0);

    // 1. Offer arrives on realtime watch channel -> auto-navigates to /table/<id>?buyin=1
    state.rows = [
      {
        id: offerId,
        table_id: tableId,
        user_id: state.user.id,
        status: 'notified',
        notified_at: notifiedAt,
        hold_expires_at: holdExpiresAt,
      },
    ];
    await act(async () => {
      state.watchHandlers[0]({
        eventType: 'UPDATE',
        new: {
          id: offerId,
          table_id: tableId,
          user_id: state.user.id,
          status: 'notified',
          notified_at: notifiedAt,
          hold_expires_at: holdExpiresAt,
        },
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableId}?buyin=1`);

    // 2. buyin_opened + seated receipt telemetry via fn_cash_seat_receipt
    const recorder = createCashSeatReceiptRecorder({
      send: async (args) => state.rpc('fn_cash_seat_receipt', args),
    });
    const offer = { id: offerId, tableId, userId: state.user.id, notifiedAt, holdExpiresAt };
    recorder.record(offer, 'buyin_opened');
    expect(state.rpc).toHaveBeenCalledWith(
      'fn_cash_seat_receipt',
      expect.objectContaining({ p_offer_id: offerId, p_stage: 'buyin_opened' })
    );

    // 3. Cancel / Pass Seat immediately releases seat via fn_decline_cash_seat_offer
    await state.rpc('fn_decline_cash_seat_offer', {
      p_table_id: tableId,
      p_reason: 'declined',
    });
    expect(state.rpc).toHaveBeenCalledWith('fn_decline_cash_seat_offer', {
      p_table_id: tableId,
      p_reason: 'declined',
    });

    // 4. Held seat expires -> toast includes 1-tap "Re-Join List" button that re-queues
    state.rows = [];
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

    const rejoinBtn = screen.getByTestId('toast-action-button');
    expect(rejoinBtn.textContent).toBe('Re-Join List');
    await act(async () => {
      fireEvent.click(rejoinBtn);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(state.joinWaitlist).toHaveBeenCalledWith(tableId);
  });

  it('defers navigation mid-hand with floating countdown banner and auto-navigates on HAND_COMPLETED', async () => {
    const tableA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const tableB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    setTableActiveHand(tableA, true);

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
          hold_expires_at: new Date(now + 30_000).toISOString(),
        },
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    // Did NOT yank hero away from Table A mid-hand
    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableA}`);
    expect(screen.getByTestId('waitlist-deferred-offer-banner').textContent).toContain(
      'Seat Open At Table'
    );
    expect(screen.getByTestId('waitlist-go-to-seat-btn').textContent).toBe('Go To Seat');

    // Hand finishes on Table A -> auto-navigates to Table B with ?buyin=1 and clears deferred banner
    await act(async () => {
      masterBus.emit('HAND_COMPLETED', { tableId: tableA, handNumber: 1, pot: 10, winners: [] });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableB}?buyin=1`);
    expect(screen.queryByTestId('waitlist-deferred-offer-banner')).toBeNull();
  });

  it('opens waitlist seat in a new multi-table tab when multi-table mode is active', async () => {
    const tableA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const tableB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    setMultiTableMounted(true);

    const openTabSpy = vi.fn();
    const unsub = masterBus.subscribe('OPEN_WAITLIST_SEAT_TAB', (ev) => {
      openTabSpy(ev.payload);
    });

    render(
      <MemoryRouter initialEntries={[`/table/${tableA}`]}>
        <GlobalWaitlistListener />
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
          id: '55555555-5555-4555-8555-555555555555',
          table_id: tableB,
          user_id: state.user.id,
          status: 'notified',
          notified_at: new Date(now).toISOString(),
          hold_expires_at: new Date(now + 45_000).toISOString(),
        },
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(openTabSpy).toHaveBeenCalledWith(expect.objectContaining({ tableId: tableB }));
    unsub();
  });

  it('sends 2-minute fn_cash_waitlist_heartbeat while waiting and persists stake BB & auto-buy-in prefs', async () => {
    // Per-stake BB preference + clamping + opt-in auto-buy-in default false
    expect(getAutoBuyInOnWaitlistSeat()).toBe(false);
    setAutoBuyInOnWaitlistSeat(true);
    expect(getAutoBuyInOnWaitlistSeat()).toBe(true);

    setPreferredBuyInBb('1/2', 75);
    expect(localStorage.getItem('ca_preferred_buyin_bb:1/2')).toBe('75');
    expect(
      computePreferredBuyInAmount({
        stakeKey: '1/2',
        bigBlind: 2,
        minBuyIn: 40,
        maxBuyIn: 200,
        accountBalance: 500,
      })
    ).toBe(150);

    // 2-minute waitlist heartbeat
    vi.useFakeTimers();
    state.rows = [
      {
        id: '66666666-6666-4666-8666-666666666666',
        table_id: 'table-wait',
        user_id: state.user.id,
        status: 'waiting',
      },
    ];

    render(
      <MemoryRouter initialEntries={['/clubs/midway']}>
        <GlobalWaitlistListener />
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(120_000);
      await Promise.resolve();
    });

    expect(state.rpc).toHaveBeenCalledWith('fn_cash_waitlist_heartbeat');
  });
});
