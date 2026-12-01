/**
 * Player Management background-refresh hardening (Dan 2026-11-29, "KEEPS
 * RESETTING"): the per-defect cases. The class rule is
 * tests/player-management-background-signals-wait-for-the-floor.law.test.tsx.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Feed = {
  channelName?: string;
  onPayload: (payload: unknown) => void;
  onSubscriptionError?: (status: string) => void;
  onSubscriptionStatus?: (status: string) => void;
};
const f = vi.hoisted(() => ({
  actor: { user: { id: '00000000-0000-0000-0000-000000000042' } },
  page: vi.fn(),
  summary: vi.fn(),
  winLoss: vi.fn(),
  workspaceWrite: vi.fn(),
  rowRenders: 0,
  record: null as null | Feed,
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => f.actor }));
vi.mock('../../src/hooks/useProfilePresence', () => ({ useOnlineNow: () => false }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: () => {},
}));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({ useMasterBusChannel: () => {} }));
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (config: Feed) => {
    if (config.channelName?.startsWith('club-roster:')) f.record = config;
  },
}));
// Every MemberRow render reads the shared minute clock exactly once.
vi.mock('../../src/hooks/useSharedMinuteTick', () => ({
  useSharedMinuteTick: () => {
    f.rowRenders += 1;
    return Date.now();
  },
}));
// The toast context is one stable value, as in the app.
const toast = vi.hoisted(() => ({ success: () => {}, error: () => {} }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async () => '00000000-0000-0000-0000-000000000043',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../../src/services/ClubRosterService', () => ({
  default: { getRosterPage: f.page, getSummary: f.summary, getMembersWinLoss: f.winLoss },
  mapRosterRow: (row: Record<string, unknown>) => row,
  MemberAccessDeniedError: class MemberAccessDeniedError extends Error {},
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/rosterWorkspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/rosterWorkspace')>();
  return {
    ...actual,
    writeRosterWorkspace: (...args: Parameters<typeof actual.writeRosterWorkspace>) => {
      f.workspaceWrite(...args);
      return actual.writeRosterWorkspace(...args);
    },
  };
});

import ClubMembersPage from '../../src/pages/ClubMembersPage';
import RosterConnectionStatus from '../../src/components/club/RosterConnectionStatus';
import {
  useRosterWinLoss,
  WIN_LOSS_MAX_RETRIES,
  WIN_LOSS_RETRY_MAX_MS,
} from '../../src/hooks/useRosterWinLoss';
import type { RosterMember, RosterSummary } from '../../src/services/ClubRosterService';
import { writeRosterCache } from '../../src/lib/rosterCache';
import { LIVE_SEATS_RPC, resetClubLiveSeatsForTests } from '../../src/lib/clubLiveSeats';
import { supabase } from '../../src/lib/supabase';

const VIEWER = '00000000-0000-0000-0000-000000000042';
const CLUB = '00000000-0000-0000-0000-000000000043';
const row = (i: number) =>
  ({
    user_id: `member-${i}`,
    alias: `Player ${i}`,
    username: `player${i}`,
    display_name: `Player ${i}`,
    role: 'player',
    role_rank: 1,
    can_view_financials: true,
    can_view_notes: false,
    chip_balance: 100,
    player_wallet: 100,
    agent_wallet: 0,
    total_fees: 0,
    downline_total: 0,
    downline_fees: 0,
    is_online: false,
    is_seated: false,
  }) as unknown as RosterMember;
const rows = [1, 2, 3].map(row);
const summary: RosterSummary = {
  viewer_role: 'owner',
  capabilities: {
    can_view_financials: true,
    can_export: true,
    can_manage_members: false,
    can_view_notes: false,
  },
  counts: { total: 3, online: 0, seated: 0, agents: 0, admins: 0 },
  data_version: null,
  page_size: 80,
};

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function openRoster() {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await advance(0);
  await advance(0);
}
let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  /* Midday in Chicago. The win/loss retry budget belongs to one Chicago stats
     day, and these tests advance up to about 20 minutes of fake time. On the
     wall clock, a CI run in the last 20 minutes before Chicago midnight
     crossed into a new day mid-test, the new day correctly started a fresh
     budget, and L7 counted 10 reads instead of 6 (2026-11-30 23:4x CT, the
     publish of 0ecef33 and PR #12448). The day boundary is pinned on purpose
     by its own test below, never by when CI happens to run. */
  vi.setSystemTime(new Date('2026-11-30T18:00:00Z'));
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  sessionStorage.clear();
  localStorage.clear();
  resetClubLiveSeatsForTests();
  vi.mocked(supabase.rpc).mockClear();
  f.rowRenders = 0;
  f.record = null;
  f.workspaceWrite.mockClear();
  f.page.mockReset();
  f.summary.mockReset();
  f.winLoss.mockReset();
  f.page.mockResolvedValue({ items: rows, next_cursor: null, has_more: false, filtered_total: 3 });
  f.summary.mockResolvedValue(summary);
  f.winLoss.mockImplementation(
    async (_club: string, ids: string[]) =>
      new Map(ids.map((id) => [id, { cash: 1, mtt: 0, net: 1 }]))
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as { visibilityState?: unknown }).visibilityState;
  resetClubLiveSeatsForTests();
});

describe('win / loss reads (useRosterWinLoss)', () => {
  const useFigures = (props: { rows: RosterMember[] }) =>
    useRosterWinLoss('club', props.rows, 'week', true, 1, 'viewer');

  it('L4: a republished array with the same rows keeps the read in flight', async () => {
    const signals: AbortSignal[] = [];
    f.winLoss.mockImplementation(
      (_club: string, _ids: string[], _period: string, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise(() => {});
      }
    );
    const { rerender } = renderHook(useFigures, { initialProps: { rows } });
    await advance(0);
    expect(f.winLoss).toHaveBeenCalledTimes(1);
    // What a wallet patch does: every row object new, the same players.
    for (let i = 0; i < 5; i++) {
      rerender({ rows: rows.map((member) => ({ ...member, chip_balance: 100 + i })) });
      await advance(0);
    }
    expect(f.winLoss).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(false);
    // A real change of WHICH rows are loaded still asks again.
    rerender({ rows: [...rows, row(4)] });
    await advance(0);
    expect(f.winLoss).toHaveBeenCalledTimes(2);
  });

  it('L7: a read that keeps failing is retried a capped number of times, rows stay Unavailable', async () => {
    f.winLoss.mockRejectedValue(new Error('timed out'));
    const { result } = renderHook(useFigures, { initialProps: { rows } });
    await advance(0);
    // Long past every backoff (each at most the jittered maximum).
    for (let i = 0; i < WIN_LOSS_MAX_RETRIES + 10; i++) await advance(WIN_LOSS_RETRY_MAX_MS * 1.3);
    expect(f.winLoss).toHaveBeenCalledTimes(1 + WIN_LOSS_MAX_RETRIES);
    expect(result.current.unavailable.has('member-1')).toBe(true);
    expect(result.current.has('member-1')).toBe(false);
  });

  it('L7: a new Chicago day starts a fresh retry budget for the new window', async () => {
    // Five minutes before midnight in Chicago (CST, UTC-6).
    vi.setSystemTime(new Date('2026-12-01T05:55:00Z'));
    f.winLoss.mockRejectedValue(new Error('timed out'));
    const { result } = renderHook(useFigures, { initialProps: { rows } });
    await advance(0);
    for (let i = 0; i < WIN_LOSS_MAX_RETRIES + 10; i++) await advance(WIN_LOSS_RETRY_MAX_MS * 1.3);
    // The first day spent its whole budget; the new day is a new window and
    // gets one, capped again. Never an unbounded retry loop.
    const reads = f.winLoss.mock.calls.length;
    expect(reads).toBeGreaterThan(1 + WIN_LOSS_MAX_RETRIES);
    expect(reads).toBeLessThanOrEqual(2 * (1 + WIN_LOSS_MAX_RETRIES));
    for (let i = 0; i < WIN_LOSS_MAX_RETRIES + 10; i++) await advance(WIN_LOSS_RETRY_MAX_MS * 1.3);
    expect(f.winLoss).toHaveBeenCalledTimes(reads);
    expect(result.current.unavailable.has('member-1')).toBe(true);
  });

  it('L7: a retry that comes due while the tab is hidden waits until the tab is seen', async () => {
    f.winLoss.mockRejectedValueOnce(new Error('timed out'));
    const { result } = renderHook(useFigures, { initialProps: { rows } });
    await advance(0);
    expect(result.current.unavailable.has('member-1')).toBe(true);
    visibility = 'hidden';
    await advance(WIN_LOSS_RETRY_MAX_MS * 3);
    expect(f.winLoss).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await advance(0);
    expect(f.winLoss).toHaveBeenCalledTimes(2);
    expect(result.current.get('member-1')?.net).toBe(1);
  });
});

describe('Player Management page', () => {
  it('L8: a typed search is saved to the account once it settles, not once per keystroke', async () => {
    await openRoster();
    const search = screen.getByRole('searchbox', { name: 'Search Club Members' });
    f.workspaceWrite.mockClear();
    for (const typed of ['K', 'Ki', 'Kin', 'King']) {
      fireEvent.change(search, { target: { value: typed } });
      await advance(80);
    }
    expect(f.workspaceWrite).not.toHaveBeenCalled();
    await advance(260);
    expect(f.workspaceWrite).toHaveBeenCalledTimes(1);
    expect(f.workspaceWrite.mock.calls[0][2]).toMatchObject({ search: 'King' });
    // A filter choice still saves at once.
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter Players' }), {
      target: { value: 'agents' },
    });
    expect(f.workspaceWrite).toHaveBeenCalledTimes(2);
    expect(f.workspaceWrite.mock.calls[1][2]).toMatchObject({ search: 'King', filter: 'agents' });
  });

  it('L9: a cached open asks who is seated once, not twice', async () => {
    writeRosterCache(VIEWER, CLUB, rows, summary);
    await openRoster();
    await advance(0);
    const seatReads = () =>
      vi.mocked(supabase.rpc).mock.calls.filter(([name]) => name === LIVE_SEATS_RPC).length;
    expect(seatReads()).toBe(1);
  });

  it('L10: a page render that changes no row does not re-render the rows', async () => {
    await openRoster();
    await advance(0);
    const settled = f.rowRenders;
    expect(settled).toBeGreaterThan(0);
    // A page-only state change: the record channel reports an interruption.
    act(() => f.record?.onSubscriptionError?.('CHANNEL_ERROR'));
    act(() => f.record?.onSubscriptionStatus?.('SUBSCRIBED'));
    expect(f.rowRenders).toBe(settled);
  });

  it('L11: the last verified read prints on the Chicago clock in summer and winter', () => {
    const { rerender } = render(
      <RosterConnectionStatus
        state="stale"
        hasData
        lastSuccessfulSyncAt={Date.UTC(2026, 0, 15, 4, 30, 5)}
        onRetry={() => undefined}
      />
    );
    // 04:30:05 UTC on January 15 is 10:30:05 PM on January 14 in Chicago (CST).
    expect(screen.getByRole('status')).toHaveTextContent(
      'Last Verified Read Jan 14, 2026 10:30:05 PM Chicago Time.'
    );
    rerender(
      <RosterConnectionStatus
        state="live"
        hasData
        lastSuccessfulSyncAt={Date.UTC(2026, 6, 15, 4, 30, 5)}
        onRetry={() => undefined}
      />
    );
    // And 11:30:05 PM on July 14 under daylight time (CDT).
    expect(screen.getByRole('status')).toHaveTextContent(
      'Last Verified Read Jul 14, 2026 11:30:05 PM Chicago Time.'
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('UTC');
  });
});
