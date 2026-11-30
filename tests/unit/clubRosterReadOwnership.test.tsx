import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  actor: { user: { id: '00000000-0000-0000-0000-000000000042' } },
  toast: vi.fn(),
  page: vi.fn(),
  summary: vi.fn(),
  channel: null as null | { onPayload: (payload: unknown) => void },
  audit: null as null | { onPayload: (payload: unknown) => void },
  bus: null as null | ((payload: { clubId: string }) => void),
  broadcasts: new Map<
    string,
    { onPayload: (payload: unknown) => void; onSubscriptionStatus?: (status: string) => void }
  >(),
  winLoss: vi.fn(async () => new Map()),
  aborts: 0,
  searches: [] as string[],
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => f.actor }));
vi.mock('../../src/hooks/useProfilePresence', () => ({ useOnlineNow: () => new Set() }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: (events: string[], callback: typeof f.bus) => {
    if (!events.includes('BALANCE_UPDATED')) f.bus = callback;
  },
}));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (config: NonNullable<typeof f.channel> & { table: string }) => {
    if (config.table === 'audit_trail') f.audit = config;
    else f.channel = config;
  },
}));
// Private wallet delivery is covered by the dedicated wallet-update cases.
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (config: {
    channelName?: string;
    onPayload: (payload: unknown) => void;
    onSubscriptionStatus?: (status: string) => void;
  }) => {
    if (config.channelName) f.broadcasts.set(config.channelName, config);
  },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => f.toast }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async () => '00000000-0000-0000-0000-000000000043',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../../src/services/ClubRosterService', () => ({
  default: { getRosterPage: f.page, getSummary: f.summary, getMembersWinLoss: f.winLoss },
}));
import ClubMembersPage, { liveRosterRefreshPolicy } from '../../src/pages/ClubMembersPage';

beforeEach(() => {
  vi.useFakeTimers();
  // These cases pin read ownership and coalescing, not the live-refresh
  // interval, so they keep the bare 1200ms debounce. The interval has its own case.
  liveRosterRefreshPolicy.minIntervalMs = 0;
  f.broadcasts.clear();
  f.aborts = 0;
  f.searches = [];
  f.page.mockReset();
  f.summary.mockReset();
  sessionStorage.clear();
  // Each case is a fresh device: an unsent roster choice kept on this device
  // (src/lib/preferenceSync.ts) must not carry into the next case.
  localStorage.clear();
  f.summary.mockResolvedValue({
    viewer_role: 'player',
    capabilities: {
      can_view_financials: false,
      can_export: false,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  f.page.mockImplementation((_club: string, query: { search: string; signal: AbortSignal }) => {
    f.searches.push(query.search);
    return new Promise((resolve, reject) => {
      const aborted = () => {
        clearTimeout(timer);
        f.aborts++;
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        query.signal.removeEventListener('abort', aborted);
        resolve({ items: [], next_cursor: null, has_more: false, filtered_total: 0 });
      }, 100);
      query.signal.addEventListener('abort', aborted, { once: true });
    });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  liveRosterRefreshPolicy.minIntervalMs = 30_000;
});

it('lets a healthy current page finish before consuming a coalesced structural invalidation', async () => {
  const finish: Array<() => void> = [];
  f.page.mockImplementation((_club: string, query: { search: string; signal: AbortSignal }) => {
    f.searches.push(query.search);
    return new Promise((resolve, reject) => {
      const aborted = () => {
        f.aborts++;
        reject(new DOMException('Aborted', 'AbortError'));
      };
      query.signal.addEventListener('abort', aborted, { once: true });
      finish.push(() => {
        query.signal.removeEventListener('abort', aborted);
        resolve({ items: [], next_cursor: null, has_more: false, filtered_total: 0 });
      });
    });
  });
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  act(() => {
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.aborts).toBe(0);
  expect(f.searches).toEqual(['']);
  // Reverting an uncommitted search still belongs to the current healthy
  // request; it must not turn the queued event into an immediate replacement.
  const search = screen.getByRole('searchbox', { name: 'Search Club Members' });
  fireEvent.change(search, { target: { value: 'A' } });
  fireEvent.change(search, { target: { value: '' } });
  expect(f.aborts).toBe(0);
  expect(f.searches).toEqual(['']);
  await act(async () => {
    finish[0]();
  });
  // The owed read waits on the floor timer since the read that just answered
  // (bare 1200ms debounce here), never re-reading the moment it publishes.
  expect(f.searches).toEqual(['']);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.searches).toEqual(['', '']);
  expect(f.summary).toHaveBeenCalledTimes(2);
  await act(async () => {
    finish[1]();
  });
  expect(f.aborts).toBe(0);
  expect(f.searches).toEqual(['', '']);
});

it('cancels an obsolete query and consumes its queued structural invalidation in the new query', async () => {
  const finish: Array<() => void> = [];
  f.page.mockImplementation((_club: string, query: { search: string; signal: AbortSignal }) => {
    f.searches.push(query.search);
    return new Promise((resolve, reject) => {
      const aborted = () => {
        f.aborts++;
        reject(new DOMException('Aborted', 'AbortError'));
      };
      query.signal.addEventListener('abort', aborted, { once: true });
      finish.push(() => {
        query.signal.removeEventListener('abort', aborted);
        resolve({ items: [], next_cursor: null, has_more: false, filtered_total: 0 });
      });
    });
  });
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  act(() => {
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search Club Members' }), {
    target: { value: 'A' },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(260);
  });
  expect(f.aborts).toBe(1);
  expect(f.searches).toEqual(['', 'A']);
  await act(async () => {
    finish[0]();
    finish[1]();
  });
  expect(f.searches).toEqual(['', 'A']);
  expect(f.summary).toHaveBeenCalledTimes(2);
});

it('does not automatically retry a failed page to consume a queued structural invalidation', async () => {
  let fail!: (error: Error) => void;
  f.page.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      })
  );
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  act(() => {
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  await act(async () => {
    fail(new Error('Read deadline expired'));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(f.page).toHaveBeenCalledTimes(1);
});

it('does not start an obsolete structural read just before a pending search debounce completes', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search Club Members' }), {
    target: { value: 'A' },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(360);
  });
  // A real membership event schedules the original 1200ms structural refresh.
  act(() => {
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(950);
  });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search Club Members' }), {
    target: { value: '' },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(f.aborts).toBe(0);
  expect(f.searches).toEqual(['', 'A', '']);
  expect(f.summary).toHaveBeenCalledTimes(2);
});

it('does not lose a structural invalidation when the pending search is reverted', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  const search = screen.getByRole('searchbox', { name: 'Search Club Members' });
  fireEvent.change(search, { target: { value: 'A' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(360);
  });
  act(() => {
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(950);
  });
  fireEvent.change(search, { target: { value: '' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
  fireEvent.change(search, { target: { value: 'A' } });
  // The owed structural read goes through the floor timer like every other.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.aborts).toBe(0);
  expect(f.searches).toEqual(['', 'A', 'A']);
  expect(f.summary).toHaveBeenCalledTimes(2);
});

it('still refreshes the unchanged directory and summary for a structural event', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  act(() => {
    f.channel!.onPayload({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.aborts).toBe(0);
  expect(f.searches).toEqual(['', '']);
  expect(f.summary).toHaveBeenCalledTimes(2);
});

it('refreshes changed membership authority but ignores unrelated club and wallet-only events', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  const count = f.page.mock.calls.length;
  act(() => {
    f.channel!.onPayload({
      eventType: 'UPDATE',
      old: { role: 'player', chip_balance: 10 },
      new: { role: 'player', chip_balance: 20 },
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.page).toHaveBeenCalledTimes(count);
  act(() => {
    f.bus!({ clubId: 'another-club' });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.page).toHaveBeenCalledTimes(count);
  act(() => {
    f.channel!.onPayload({ eventType: 'UPDATE', old: { role: 'player' }, new: { role: 'agent' } });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.page).toHaveBeenCalledTimes(count + 1);
});

it('refreshes off-page role changes from the authorized audit lane without reacting to wallet audits', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  const clubId = '00000000-0000-0000-0000-000000000043';
  act(() => {
    f.audit!.onPayload({
      new: { club_id: clubId, target_type: 'club_member', action: 'wallet_transfer' },
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.searches).toEqual(['']);
  act(() => {
    f.audit!.onPayload({
      new: {
        club_id: clubId,
        target_type: 'club_member',
        action: 'set_member_role',
        target_id: 'unloaded-player',
      },
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.searches).toEqual(['', '']);
});

const club = '00000000-0000-0000-0000-000000000043';
const rosterTopic = `club-roster:${club}`;
function mountDirectory() {
  return render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
}
const row = (id: string, alias: string) => ({
  user_id: id,
  alias,
  username: alias,
  role: 'player',
  role_rank: 1,
  can_view_financials: true,
  can_view_notes: true,
  total_fees: 10,
  downline_total: 0,
  downline_fees: 0,
  player_wallet: 20,
  agent_wallet: 0,
  is_online: false,
  is_seated: false,
  home_club_name: 'Shark',
});

it('reconciles private roster changes before TTL while retaining loaded pages and selection', async () => {
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: { can_export: true, can_view_financials: true },
    counts: { total: 2, online: 0, seated: 0, agents: 0, admins: 0 },
    page_size: 80,
  });
  let changed = false;
  f.page.mockImplementation(async (_club, query) =>
    query.cursor
      ? {
          items: [row('b', changed ? 'Changed Second' : 'Second')],
          next_cursor: null,
          has_more: false,
          filtered_total: 2,
        }
      : {
          items: [row('a', changed ? 'Changed First' : 'First')],
          next_cursor: { next: 'b' },
          has_more: true,
          filtered_total: 2,
        }
  );
  mountDirectory();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {});
  expect(screen.getByRole('status', { name: 'Roster Operations' })).toHaveTextContent(
    '2 Loaded Of 2'
  );
  const reads = f.page.mock.calls.length;
  const summaries = f.summary.mock.calls.length;
  changed = true;
  act(() => f.broadcasts.get(rosterTopic)!.onPayload({ payload: {} }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.page.mock.calls.length).toBe(reads + 2);
  expect(f.summary).toHaveBeenCalledTimes(summaries + 1);
  expect(screen.getByRole('button', { name: /Open Changed Second/ })).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Roster Operations' })).toHaveTextContent(
    '2 Loaded Of 2'
  );
});

it('coalesces private roster bursts behind one active read without aborting it', async () => {
  const finish: Array<() => void> = [];
  f.page.mockImplementation(
    (_club, query) =>
      new Promise((resolve, reject) => {
        const abort = () => {
          f.aborts++;
          reject(new DOMException('Aborted', 'AbortError'));
        };
        query.signal.addEventListener('abort', abort, { once: true });
        finish.push(() => {
          query.signal.removeEventListener('abort', abort);
          resolve({ items: [], has_more: false, next_cursor: null, filtered_total: 0 });
        });
      })
  );
  mountDirectory();
  await act(async () => {});
  act(() => {
    for (let i = 0; i < 5; i++) f.broadcasts.get(rosterTopic)!.onPayload({ payload: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.page).toHaveBeenCalledTimes(1);
  expect(f.aborts).toBe(0);
  await act(async () => finish[0]());
  // The coalesced burst is owed one read, on the floor since the read that
  // just answered (bare 1200ms debounce here), not the instant it answers.
  expect(f.page).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.page).toHaveBeenCalledTimes(2);
  act(() => {
    for (let i = 0; i < 5; i++) f.broadcasts.get(rosterTopic)!.onPayload({ payload: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.page).toHaveBeenCalledTimes(2);
  expect(f.aborts).toBe(0);
  await act(async () => finish[1]());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.page).toHaveBeenCalledTimes(3);
  await act(async () => finish[2]());
  expect(f.aborts).toBe(0);
});

it('reconciles roster and summary after focus and private rejoin, and never on a UTC midnight', async () => {
  // 23:59:50 UTC is 6:59 PM Chicago. The club's day turns at 12 AM Chicago,
  // and the roster page holds no day-bounded figure (the period figures are
  // rotated by useRosterWinLoss), so UTC midnight re-reads nothing.
  vi.setSystemTime(new Date('2026-10-18T23:59:50.000Z'));
  mountDirectory();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  const initialReads = f.page.mock.calls.length;
  act(() => window.dispatchEvent(new Event('focus')));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.page).toHaveBeenCalledTimes(initialReads + 1);
  act(() => f.broadcasts.get(rosterTopic)!.onSubscriptionStatus!('SUBSCRIBED'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(f.page).toHaveBeenCalledTimes(initialReads + 2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(8600);
  });
  expect(f.page).toHaveBeenCalledTimes(initialReads + 2);
  expect(f.summary).toHaveBeenCalledTimes(initialReads + 2);
});

it('waits the live refresh interval after a roster read instead of re-reading on every live signal', async () => {
  liveRosterRefreshPolicy.minIntervalMs = 30_000;
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(f.searches).toEqual(['']);
  const record = f.broadcasts.get('club-roster:00000000-0000-0000-0000-000000000043');
  expect(record).toBeTruthy();
  // The private channel joining and a burst of live record signals right after
  // the page opened do not re-read the roster a second later.
  act(() => {
    record!.onSubscriptionStatus?.('SUBSCRIBED');
    record!.onPayload({});
    record!.onPayload({});
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  act(() => {
    record!.onPayload({});
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(f.searches).toEqual(['']);
  expect(f.aborts).toBe(0);
  // One coalesced reconciliation once the interval since the last read has passed.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(9_000);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(f.searches).toEqual(['', '']);
  // Continuous signals afterwards are again held for the interval, not ~1.2s.
  act(() => {
    record!.onPayload({});
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(f.searches).toEqual(['', '']);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(25_000);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(f.searches).toEqual(['', '', '']);
  expect(f.aborts).toBe(0);
});
