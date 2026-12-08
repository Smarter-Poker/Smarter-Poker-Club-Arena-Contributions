/**
 * INTEGRATION TEST — DROPPED SOCKET -> NOTIFICATION WAKEUP -> AUTO-TAKE
 *
 * Mounts the real `GlobalWaitlistListener` inside `MemoryRouter`, simulates a
 * dropped `table_waitlist` channel where no postgres_changes frame arrives,
 * emits `NOTIFICATION_RECEIVED` (`waitlist_seat_open`) via `masterBus`, and
 * proves the player is auto-navigated to `/table/<id>?buyin=1` with
 * `warmTable`, sound/haptic cue, and `delivery_source: 'notification'`.
 */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' },
  rows: [] as Array<Record<string, unknown>>,
  warmTable: vi.fn(),
  playSeatTaken: vi.fn(),
  hapticMedium: vi.fn(),
  recordStage: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: state.user }) }));
vi.mock('../../src/services/tableWarmup', () => ({ warmTable: state.warmTable }));
vi.mock('../../src/services/SoundService', () => ({
  soundService: { playSeatTaken: state.playSeatTaken },
  haptic: { medium: state.hapticMedium },
}));
vi.mock('../../src/lib/cashSeatOfferTiming', () => ({
  recordCashSeatOfferStage: state.recordStage,
}));
vi.mock('../../src/lib/supabase', () => {
  const channelMock = () => {
    const ch = {
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn((cb?: (s: string) => void) => {
        // Simulate a dead/dropped table_waitlist socket that never delivers frames
        cb?.('CHANNEL_ERROR');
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

function LocationReadout() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe('GlobalWaitlistListener notification wakeup end-to-end', () => {
  afterEach(() => {
    cleanup();
    state.rows = [];
    vi.clearAllMocks();
  });

  it('auto-navigates to /table/<id>?buyin=1 with warmTable + chime + notification source when table_waitlist socket is down', async () => {
    render(
      <MemoryRouter initialEntries={['/clubs/midway']}>
        <GlobalWaitlistListener />
        <LocationReadout />
      </MemoryRouter>
    );

    expect(screen.getByTestId('loc').textContent).toBe('/clubs/midway');

    const now = Date.now();
    const tableId = '22222222-2222-4222-8222-222222222222';
    state.rows = [
      {
        id: '33333333-3333-4333-8333-333333333333',
        table_id: tableId,
        user_id: state.user.id,
        status: 'notified',
        notified_at: new Date(now).toISOString(),
        hold_expires_at: new Date(now + 60_000).toISOString(),
      },
    ];

    await act(async () => {
      masterBus.emit('NOTIFICATION_RECEIVED', {
        notification: { type: 'waitlist_seat_open', data: { table_id: tableId } },
      });
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(screen.getByTestId('loc').textContent).toBe(`/table/${tableId}?buyin=1`);
    expect(state.warmTable).toHaveBeenCalledWith(tableId);
    expect(state.playSeatTaken).toHaveBeenCalledTimes(1);
    expect(state.hapticMedium).toHaveBeenCalledTimes(1);
    expect(state.recordStage).toHaveBeenCalledWith(
      expect.objectContaining({ tableId }),
      'received',
      expect.any(Number),
      'notification'
    );
  });
});
