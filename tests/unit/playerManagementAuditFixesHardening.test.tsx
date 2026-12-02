/**
 * Player Management, Roster Export, Change History, Record/Stats & Access
 * Boundary audit hardening (2026-12-01).
 *
 * Every case below pins a concrete defect verified in the line-by-line audit
 * of production 47019cb: each fails on the pre-fix source and passes after.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  getMemberDetail: vi.fn(),
  getMembersWinLoss: vi.fn(),
  getRosterPage: vi.fn(),
  getSummary: vi.fn(),
  exportRoster: vi.fn(),
  getAgentPendingCashouts: vi.fn(),
  readPresence: vi.fn(),
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  actor: { user: { id: 'viewer-1' } },
  busHandlers: new Map<string, Set<(event: { payload?: unknown }) => void>>(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => h.actor }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => h.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async (club: string) =>
    club === 'fail-club'
      ? Promise.reject(new Error('transient resolve failure'))
      : '00000000-0000-0000-0000-000000000043',
  ClubNotFoundError: class ClubNotFoundError extends Error {},
}));
vi.mock('../../src/lib/export', () => ({ exportToCSV: vi.fn() }));
vi.mock('../../src/lib/ownProfile', () => ({ readPresence: h.readPresence }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../../src/services/CashoutService', () => ({
  cashoutService: { getAgentPendingCashouts: h.getAgentPendingCashouts },
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (event: string, fn: (e: { payload?: unknown }) => void) => {
      let set = h.busHandlers.get(event);
      if (!set) {
        set = new Set();
        h.busHandlers.set(event, set);
      }
      set.add(fn);
      return () => set?.delete(fn);
    },
  },
}));
vi.mock('../../src/services/ClubRosterService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/ClubRosterService')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      getMemberDetail: h.getMemberDetail,
      getMembersWinLoss: h.getMembersWinLoss,
      getRosterPage: h.getRosterPage,
      getSummary: h.getSummary,
      exportRoster: h.exportRoster,
    },
  };
});

import { isPrivateClubDataRoute } from '../../src/components/auth/ClubPrivateDataBoundary';
import { sanitizeRosterMemberForCache } from '../../src/lib/rosterCache';
import { hasUnsavedWork } from '../../src/lib/navigationGuard';
import { useRosterWalletUpdates } from '../../src/hooks/useRosterWalletUpdates';
import { useRosterWinLoss, WIN_LOSS_MAX_RETRIES } from '../../src/hooks/useRosterWinLoss';
import { useClubLiveSeats, useLoadedPresence } from '../../src/hooks/useRosterLiveOrder';
import { useCommittedRosterSearch } from '../../src/hooks/useCommittedRosterSearch';
import { useClubPendingCashoutsRead } from '../../src/hooks/useClubPendingCashouts';
import { resetClubLiveSeatsForTests } from '../../src/lib/clubLiveSeats';
import { resetProfilePresenceForTests } from '../../src/lib/profilePresence';
import ClubRosterExportPage from '../../src/pages/club/ClubRosterExportPage';
import type { RosterMember } from '../../src/services/ClubRosterService';

const ROOT = join(__dirname, '..', '..');
let visibility: DocumentVisibilityState = 'visible';

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

function makeMember(overrides: Partial<RosterMember> = {}): RosterMember {
  return {
    user_id: 'player-1',
    alias: 'Player One',
    username: 'player1',
    display_name: 'Player One',
    avatar_url: null,
    role: 'agent',
    status: 'active',
    is_online: false,
    is_seated: false,
    last_login: null,
    joined_at: '2026-10-01T00:00:00Z',
    effective_rakeback_rate: 0.25,
    chip_balance: 100,
    chip_balance_text: '100.50',
    player_wallet: 100,
    player_wallet_text: '100.50',
    agent_wallet: 200,
    agent_wallet_text: '200.75',
    promo_wallet: 50,
    promo_wallet_text: '50.25',
    total_fees: 99,
    total_fees_text: '99.10',
    downline_fees: 44,
    downline_fees_text: '44.20',
    total_hands: 120,
    downline_direct: 2,
    downline_total: 5,
    upline_user_id: 'upline-1',
    upline_name: 'Upline',
    nickname: 'Nick',
    remark: 'Remark',
    can_view_financials: true,
    can_view_notes: true,
    in_viewer_downline: true,
    ...overrides,
  } as RosterMember;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T18:00:00Z'));
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  vi.clearAllMocks();
  h.busHandlers.clear();
  h.actor.user = { id: 'viewer-1' };
  h.readPresence.mockImplementation(async (ids: readonly string[]) => {
    const map = new Map<string, boolean>();
    for (const id of ids) map.set(id, true);
    return map;
  });
  h.rpc.mockResolvedValue({ data: [], error: null });
  h.getAgentPendingCashouts.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  resetClubLiveSeatsForTests();
  resetProfilePresenceForTests();
  vi.useRealTimers();
});

describe('ClubPrivateDataBoundary covers Roster Export and Change History', () => {
  it('marks /roster-export and /change-history as private club data routes', () => {
    expect(isPrivateClubDataRoute('/clubs/kings-club/roster-export')).toBe(true);
    expect(isPrivateClubDataRoute('/clubs/kings-club/change-history')).toBe(true);
    expect(isPrivateClubDataRoute('/hub/club-arena/clubs/kings-club/roster-export')).toBe(true);
    expect(isPrivateClubDataRoute('/hub/club-arena/clubs/kings-club/change-history')).toBe(true);
  });
});

describe('rosterCache strips exact-decimal *_text financial twins', () => {
  it('never leaks plaintext *_text balances or fees into sessionStorage cache', () => {
    const sanitized = sanitizeRosterMemberForCache(makeMember());
    expect(sanitized.chip_balance).toBeNull();
    expect(sanitized.chip_balance_text).toBeUndefined();
    expect(sanitized.player_wallet).toBeNull();
    expect(sanitized.player_wallet_text).toBeUndefined();
    expect(sanitized.agent_wallet).toBeNull();
    expect(sanitized.agent_wallet_text).toBeUndefined();
    expect(sanitized.promo_wallet).toBeNull();
    expect(sanitized.promo_wallet_text).toBeUndefined();
    expect(sanitized.total_fees).toBeNull();
    expect(sanitized.total_fees_text).toBeUndefined();
    expect(sanitized.downline_fees).toBeNull();
    expect(sanitized.downline_fees_text).toBeUndefined();
  });
});

describe('useRosterWalletUpdates: *_text twins, per-field reconcile, and hidden-tab guard', () => {
  it('updates *_text twins on membership/refresh and preserves fresh agent_wallet during reconcile', async () => {
    const rowsRef = { current: [makeMember()] };
    const publish = vi.fn((next: RosterMember[]) => {
      rowsRef.current = next;
    });
    h.getMemberDetail.mockResolvedValue({
      capabilities: { can_view_financials: true },
      wallets: {
        chip_balance: 150,
        chip_balance_text: '150.25',
        player_wallet: 150,
        player_wallet_text: '150.25',
        agent_wallet: 400,
        agent_wallet_text: '400.00',
        promo_wallet: 75,
        promo_wallet_text: '75.00',
      },
    });
    const { result } = renderHook(() =>
      useRosterWalletUpdates('scope-1', 'club-1', rowsRef, publish, vi.fn())
    );

    // 1) refresh() updates *_text twins (case-insensitive userId match)
    act(() => result.current.refresh('PLAYER-1'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(rowsRef.current[0].player_wallet_text).toBe('150.25');
    expect(rowsRef.current[0].agent_wallet_text).toBe('400.00');

    // 2) Start a page read snapshot AFTER refresh, then receive a chip_balance tick
    const snap = result.current.snapshot();
    act(() => {
      result.current.membership({
        club_id: 'club-1',
        user_id: 'player-1',
        chip_balance: '188.50',
      });
    });
    expect(rowsRef.current[0].player_wallet_text).toBe('188.50');

    // Fresh page returns newer agent_wallet: 999 / '999.00'
    const reconciled = result.current.reconcile(
      [
        makeMember({
          player_wallet: 150,
          player_wallet_text: '150.25',
          agent_wallet: 999,
          agent_wallet_text: '999.00',
        }),
      ],
      snap
    );
    expect(reconciled[0].player_wallet).toBe(188.5);
    expect(reconciled[0].player_wallet_text).toBe('188.50');
    // Must NOT revert agent_wallet back to stale 400!
    expect(reconciled[0].agent_wallet).toBe(999);
    expect(reconciled[0].agent_wallet_text).toBe('999.00');
  });

  it('never fires ca_club_member_detail while the tab is hidden', () => {
    const rowsRef = { current: [makeMember()] };
    const { result } = renderHook(() =>
      useRosterWalletUpdates('scope-1', 'club-1', rowsRef, vi.fn(), vi.fn())
    );
    setVisibility('hidden');
    act(() => result.current.refresh('player-1'));
    expect(h.getMemberDetail).not.toHaveBeenCalled();
  });
});

describe('useRosterWinLoss: hidden-tab guard, failure-budget reset, and abort race', () => {
  it('defers reads while hidden and resets failure retries on refreshRevision change', async () => {
    setVisibility('hidden');
    h.getMembersWinLoss.mockResolvedValue(
      new Map([['player-1', { net: 10, fees: 1, downline_fees: 0 }]])
    );
    const members = [makeMember()];
    const { rerender } = renderHook(
      ({ rev }) => useRosterWinLoss('club-1', members, 'today', true, rev, 'viewer-1'),
      { initialProps: { rev: 1 } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(h.getMembersWinLoss).not.toHaveBeenCalled();

    // Visible return runs the deferred read
    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(h.getMembersWinLoss).toHaveBeenCalledTimes(1);

    // Exhaust retries, then bump refreshRevision -> must get fresh retry budget
    h.getMembersWinLoss.mockRejectedValue(new Error('outage'));
    rerender({ rev: 2 });
    for (let i = 0; i <= WIN_LOSS_MAX_RETRIES + 1; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
    }
    const callsAfterExhausted = h.getMembersWinLoss.mock.calls.length;
    rerender({ rev: 3 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    // Must have retried more than once (fresh budget, not capped at 1)
    expect(h.getMembersWinLoss.mock.calls.length).toBeGreaterThan(callsAfterExhausted + 1);
  });
});

describe('useRosterLiveOrder: club switch reset and Load More presence retention', () => {
  it('resets known: false when switching directly from Club A to Club B', async () => {
    let resolveB!: (v: unknown) => void;
    h.rpc
      .mockResolvedValueOnce({
        data: [
          {
            user_id: 'u1',
            table_id: 't1',
            tournament_id: null,
            name: 'Table A',
            stakes: '1/2',
            is_tournament: false,
            alias: 'U1',
            username: 'u1',
            avatar_url: null,
            joined_at: null,
          },
        ],
        error: null,
      })
      .mockImplementationOnce(() => new Promise((r) => (resolveB = r)));

    const { result, rerender } = renderHook(({ clubId }) => useClubLiveSeats(clubId, true), {
      initialProps: { clubId: 'club-a' },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.known).toBe(true);
    expect(result.current.seats).toHaveLength(1);

    rerender({ clubId: 'club-b' });
    expect(result.current.known).toBe(false);
    expect(result.current.seats).toHaveLength(0);

    resolveB({ data: [], error: null });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.known).toBe(true);
  });

  it('fetches only newly added userIds when Load More grows the list', async () => {
    const { rerender } = renderHook(({ ids }) => useLoadedPresence(ids), {
      initialProps: { ids: ['u1', 'u2'] },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.readPresence).toHaveBeenCalledTimes(1);
    expect(h.readPresence).toHaveBeenLastCalledWith(['u1', 'u2']);

    rerender({ ids: ['u1', 'u2', 'u3'] });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.readPresence).toHaveBeenCalledTimes(2);
    expect(h.readPresence).toHaveBeenLastCalledWith(['u3']);
  });
});

describe('useCommittedRosterSearch: preserves hydrated baseline within debounce window', () => {
  it('never reverts to an older club search when editing within 260ms of hydration', () => {
    const { result, rerender } = renderHook(
      ({ q, hydrated }) => useCommittedRosterSearch(q, hydrated),
      { initialProps: { q: 'alice', hydrated: null as string | null } }
    );
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.debouncedSearch).toBe('alice');

    // Hydrate Club B with 'bob', then edit immediately (< 260ms)
    rerender({ q: 'bob', hydrated: 'bob' });
    expect(result.current.debouncedSearch).toBe('bob');

    rerender({ q: 'bobs', hydrated: null });
    expect(result.current.debouncedSearch).toBe('bob');

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.debouncedSearch).toBe('bobs');
  });
});

describe('useClubPendingCashoutsRead: club filter and hidden-tab guard', () => {
  it('ignores other clubs and defers reads while hidden until visible', async () => {
    renderHook(() => useClubPendingCashoutsRead('club-1', true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.getAgentPendingCashouts).toHaveBeenCalledTimes(1);

    // Event for another club is ignored
    act(() => {
      for (const fn of h.busHandlers.get('BALANCE_UPDATED') ?? []) {
        fn({ payload: { clubId: 'club-other' } });
      }
      vi.advanceTimersByTime(1_000);
    });
    expect(h.getAgentPendingCashouts).toHaveBeenCalledTimes(1);

    // Event for this club while hidden defers until visible
    setVisibility('hidden');
    act(() => {
      for (const fn of h.busHandlers.get('BALANCE_UPDATED') ?? []) {
        fn({ payload: { clubId: 'club-1' } });
      }
      vi.advanceTimersByTime(1_000);
    });
    expect(h.getAgentPendingCashouts).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(h.getAgentPendingCashouts).toHaveBeenCalledTimes(2);
  });
});

describe('ClubRosterExportPage: summary caching, 200-row first page, hidden online, export hold, reachable retry', () => {
  const renderExport = (path = '/clubs/kings-club/roster-export') =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/clubs/:clubId/roster-export" element={<ClubRosterExportPage />} />
        </Routes>
      </MemoryRouter>
    );

  beforeEach(() => {
    h.getSummary.mockResolvedValue({
      viewer_role: 'owner',
      capabilities: {
        can_view_financials: true,
        can_export: true,
        can_manage_members: true,
        can_view_notes: true,
      },
      counts: { total: 10, online: 2, seated: 1, agents: 1, admins: 1 },
      data_version: null,
      page_size: 200,
    });
    h.getRosterPage.mockResolvedValue({
      items: [makeMember()],
      next_cursor: null,
      has_more: false,
      filtered_total: 1,
    });
  });

  it('reads 200 rows on first load and does not re-read getSummary on sort/filter/whitespace edits', async () => {
    renderExport();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.getSummary).toHaveBeenCalledTimes(1);
    expect(h.getRosterPage).toHaveBeenCalledTimes(1);
    expect(h.getRosterPage.mock.calls[0][1].limit).toBe(200);

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter Players' }), {
      target: { value: 'agents' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort Players' }), {
      target: { value: 'name' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // Summary still called ONLY once!
    expect(h.getSummary).toHaveBeenCalledTimes(1);

    // Trailing whitespace change does not re-read page or summary
    const pageCallsBeforeSpace = h.getRosterPage.mock.calls.length;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Club Members' }), {
      target: { value: '   ' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(h.getSummary).toHaveBeenCalledTimes(1);
    expect(h.getRosterPage).toHaveBeenCalledTimes(pageCallsBeforeSpace);
  });

  it('defers online refresh while hidden and holds unsaved work while exporting', async () => {
    let resolveExport!: (v: unknown) => void;
    h.exportRoster.mockImplementationOnce(() => new Promise((r) => (resolveExport = r)));
    renderExport();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.getSummary).toHaveBeenCalledTimes(1);

    // online while hidden does not read until visible
    setVisibility('hidden');
    act(() => window.dispatchEvent(new Event('online')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.getSummary).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.getSummary).toHaveBeenCalledTimes(2);

    // Export holds unsaved work until settled
    expect(hasUnsavedWork()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(hasUnsavedWork()).toBe(true);
    await act(async () => {
      resolveExport({ rows: [{ alias: 'A', role: 'player' }], row_count: 1, audit_id: 'a1' });
      await Promise.resolve();
    });
    expect(hasUnsavedWork()).toBe(false);
  });

  it('renders reachable error + Try Again when club resolution fails before summary loads', async () => {
    renderExport('/clubs/fail-club/roster-export');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Could Not Load The Roster.');
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });
});

describe('Source invariants for ClubWorkspaceContext, ClubMembersPage, and PlayerStatisticsPage', () => {
  it('ClubWorkspaceContext preserves verified isPlatformStaff on transient profiles error', () => {
    const src = readFileSync(join(ROOT, 'src/contexts/ClubWorkspaceContext.tsx'), 'utf8');
    expect(src).toContain('verifiedPlatformStaffRef');
    expect(src).toContain('alreadyVerified ? verifiedPlatformStaffRef.current : false');
  });

  it('ClubMembersPage resets realtime/offline refs on scope switch and uses routeClub for Applicants', () => {
    const src = readFileSync(join(ROOT, 'src/pages/ClubMembersPage.tsx'), 'utf8');
    expect(src).toContain('offlineInterruptedReadRef.current = false;');
    expect(src).toContain('member.can_view_financials &&');
    expect(src).toContain('/clubs/${routeClub}/applicants');
    expect(src).not.toContain('/clubs/${routeClubId}/applicants');
  });

  it('PlayerStatisticsPage lowercases resolvedClubId in private member-record topics', () => {
    const src = readFileSync(join(ROOT, 'src/pages/PlayerStatisticsPage.tsx'), 'utf8');
    expect(src).toContain('member-record:${resolvedClubId.toLowerCase()}:${userId.toLowerCase()}');
    expect(src).toContain('member-record:${resolvedClubId.toLowerCase()}:${user.id.toLowerCase()}');
  });
});
