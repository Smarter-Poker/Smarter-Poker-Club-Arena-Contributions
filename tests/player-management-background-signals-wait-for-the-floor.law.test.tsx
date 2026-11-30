/**
 * PLAYER MANAGEMENT: A BACKGROUND SIGNAL WAITS FOR THE FLOOR (Dan 2026-11-29)
 *
 * Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE
 * EVERY 180 SECONDS IS FINE, NOTHING SOONER." Dan, 2026-11-29: the page
 * "KEEPS RESETTING" and glitches over and over; fix it at the root.
 *
 * A background signal is anything the operator did not do on this page: a
 * balance announcement (from this tab or relayed from any other open tab), a
 * realtime channel erroring and rejoining, the network dropping and coming
 * back, a tab return, a live record signal, a timer. Every one of them, on
 * Player Management:
 *   - fans out into no per-row read (one balance signal used to send one
 *     member read per loaded player, 80 at a time);
 *   - re-reads the roster only through the 180-second floor, never at once;
 *   - reads nothing while the tab is hidden;
 *   - never marks the roster on screen stale, so it never puts "Live Sync
 *     Failed" above the list, unless a read actually failed;
 *   - never cancels a read that is already in flight (a wallet patch used to
 *     abort and resend every win / loss read).
 * Explicit operator actions (Refresh, Retry, search, filter, sort) still read
 * at once. The static half of this rule is in
 * tests/unit/playerManagementRefreshesAtMostEvery180Seconds.test.ts.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Feed = {
  channelName?: string;
  restartKey?: number;
  onPayload: (payload: unknown) => void;
  onSubscriptionError?: (status: string) => void;
  onSubscriptionStatus?: (status: string) => void;
};
const f = vi.hoisted(() => ({
  actor: { user: { id: '00000000-0000-0000-0000-000000000042' } },
  page: vi.fn(),
  summary: vi.fn(),
  detail: vi.fn(),
  winLoss: vi.fn(),
  balance: null as null | ((payload: unknown) => void),
  feeds: new Map<string, Feed>(),
}));
vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => f.actor }));
vi.mock('../src/hooks/useProfilePresence', () => ({ useOnlineNow: () => false }));
vi.mock('../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: (events: string[], callback: (payload: unknown) => void) => {
    if (events.length === 1 && events[0] === 'BALANCE_UPDATED') f.balance = callback;
  },
}));
// Each roster feed by its own channel name; the latest render's config wins,
// so restartKey reads what the page asked for last.
const feedName = (name?: string) =>
  name?.startsWith('club-roster-wallet:')
    ? 'wallet'
    : name?.startsWith('club-roster:')
      ? 'record'
      : name?.startsWith('club-members-sync-')
        ? 'members'
        : name?.startsWith('club-members-audit-')
          ? 'audit'
          : null;
vi.mock('../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (config: Feed) => {
    const name = feedName(config.channelName);
    if (name) f.feeds.set(name, config);
  },
}));
vi.mock('../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (config: Feed) => {
    const name = feedName(config.channelName);
    if (name) f.feeds.set(name, config);
  },
}));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async () => '00000000-0000-0000-0000-000000000043',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../src/services/ClubRosterService', () => ({
  default: {
    getRosterPage: f.page,
    getSummary: f.summary,
    getMemberDetail: f.detail,
    getMembersWinLoss: f.winLoss,
  },
  mapRosterRow: (row: unknown) => row,
  MemberAccessDeniedError: class MemberAccessDeniedError extends Error {},
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import ClubMembersPage, {
  REALTIME_INTERRUPTION_NOTICE_MS,
  liveRosterRefreshPolicy,
} from '../src/pages/ClubMembersPage';
import { writeRosterCache } from '../src/lib/rosterCache';

const CLUB = '00000000-0000-0000-0000-000000000043';
const FLOOR = 180_000;
const rows = [1, 2, 3, 4, 5].map((i) => ({
  user_id: `member-${i}`,
  alias: `Player ${i}`,
  username: `player${i}`,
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
}));

let visibility: DocumentVisibilityState = 'visible';
function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}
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
  expect(screen.getByRole('button', { name: /Open Player 1/ })).toBeInTheDocument();
}
function allFeedsLive() {
  act(() => {
    for (const feed of ['members', 'wallet', 'record', 'audit'])
      f.feeds.get(feed)?.onSubscriptionStatus?.('SUBSCRIBED');
  });
}
const connection = () =>
  document.querySelector('[data-roster-connection]')?.getAttribute('data-roster-connection');

beforeEach(() => {
  vi.useFakeTimers();
  liveRosterRefreshPolicy.minIntervalMs = FLOOR;
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  sessionStorage.clear();
  localStorage.clear();
  f.feeds.clear();
  f.balance = null;
  f.page.mockReset();
  f.summary.mockReset();
  f.detail.mockReset();
  f.winLoss.mockReset();
  f.page.mockResolvedValue({ items: rows, next_cursor: null, has_more: false, filtered_total: 5 });
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {
      can_view_financials: true,
      can_export: true,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 5, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  f.detail.mockResolvedValue({
    capabilities: { can_view_financials: true },
    wallets: { chip_balance: 150, player_wallet: 150, agent_wallet: 0, promo_wallet: 0 },
  });
  f.winLoss.mockImplementation(async (_club: string, ids: string[]) => {
    return new Map(ids.map((id) => [id, { cash: 1, mtt: 0, net: 1 }]));
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
  liveRosterRefreshPolicy.minIntervalMs = FLOOR;
});

describe('Player Management: a background signal waits for the floor', () => {
  it('a club-wide BALANCE_UPDATED reads no wallet and waits for one floored page read', async () => {
    await openRoster();
    const reads = f.page.mock.calls.length;
    // An agent claim-back and a marketplace purchase announce the club and no
    // player; the bus relays both from every other open tab.
    act(() => {
      f.balance?.({ clubId: CLUB, source: 'agent_wallet_claim_back' });
      f.balance?.({ clubId: CLUB, source: 'marketplace_purchase' });
      f.balance?.({ clubId: CLUB, userId: '', source: 'club_bank_cashier' });
    });
    await advance(5_000);
    expect(f.detail).not.toHaveBeenCalled();
    expect(f.page).toHaveBeenCalledTimes(reads);
    await advance(FLOOR);
    expect(f.detail).not.toHaveBeenCalled();
    expect(f.page).toHaveBeenCalledTimes(reads + 1);
  });

  it('a balance signal that names one player re-reads that one row and nothing else', async () => {
    await openRoster();
    const reads = f.page.mock.calls.length;
    act(() => f.balance?.({ clubId: CLUB, userId: 'member-2' }));
    await advance(0);
    expect(f.detail).toHaveBeenCalledTimes(1);
    expect(f.detail.mock.calls[0][1]).toBe('member-2');
    await advance(FLOOR + 5_000);
    expect(f.detail).toHaveBeenCalledTimes(1);
    expect(f.page).toHaveBeenCalledTimes(reads);
  });

  it('a channel error and its rejoin leave the roster live, with no Live Sync Failed banner', async () => {
    await openRoster();
    allFeedsLive();
    expect(connection()).toBe('live');
    // A tab return revives the socket: every channel errors, then rejoins.
    act(() => {
      for (const feed of ['record', 'wallet', 'members', 'audit'])
        f.feeds.get(feed)?.onSubscriptionError?.('CHANNEL_ERROR');
    });
    expect(screen.queryByText(/Live Sync Failed/)).not.toBeInTheDocument();
    expect(document.querySelector('.members-connection-status')).toBeNull();
    await advance(1_000);
    allFeedsLive();
    expect(connection()).toBe('live');
    expect(screen.queryByText(/Live Sync Failed/)).not.toBeInTheDocument();
    expect(document.querySelector('.members-connection-status')).toBeNull();
    await advance(REALTIME_INTERRUPTION_NOTICE_MS * 2);
    expect(document.querySelector('.members-connection-status')).toBeNull();
  });

  it('a channel that stays down is said once the notice period passes, and its rejoin clears it', async () => {
    await openRoster();
    allFeedsLive();
    act(() => f.feeds.get('wallet')?.onSubscriptionError?.('CHANNEL_ERROR'));
    expect(connection()).toBe('reconnecting');
    expect(document.querySelector('.members-connection-status')).toBeNull();
    await advance(REALTIME_INTERRUPTION_NOTICE_MS);
    expect(document.querySelector('.members-connection-status')).toHaveTextContent(
      /Live Updates Interrupted/
    );
    expect(screen.queryByText(/Live Sync Failed/)).not.toBeInTheDocument();
    act(() => f.feeds.get('wallet')?.onSubscriptionStatus?.('SUBSCRIBED'));
    expect(connection()).toBe('live');
    expect(document.querySelector('.members-connection-status')).toBeNull();
  });

  it('a wallet patch does not abort a win / loss read that is in flight', async () => {
    const signals: AbortSignal[] = [];
    const finish: Array<() => void> = [];
    f.winLoss.mockImplementation(
      (_club: string, ids: string[], _period: string, signal: AbortSignal) =>
        new Promise((resolve) => {
          signals.push(signal);
          finish.push(() => resolve(new Map(ids.map((id) => [id, { cash: 7, mtt: 0, net: 7 }]))));
        })
    );
    await openRoster();
    // The chosen window and the second net beside it: one read each.
    expect(f.winLoss).toHaveBeenCalledTimes(2);
    const members = f.feeds.get('members')!;
    for (const balance of [175, 180, 185]) {
      act(() =>
        members.onPayload({
          eventType: 'UPDATE',
          new: { club_id: CLUB, user_id: 'member-1', chip_balance: balance, role: 'player' },
          old: { user_id: 'member-1' },
        })
      );
    }
    expect(screen.getAllByText('Wallet Balance 185.00').length).toBeGreaterThan(0);
    expect(f.winLoss).toHaveBeenCalledTimes(2);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    await act(async () => finish.forEach((done) => done()));
    expect(screen.getAllByText('+7.00').length).toBeGreaterThan(0);
  });

  it('a network return with the roster verified restarts no healthy channel and waits for the floor', async () => {
    await openRoster();
    allFeedsLive();
    const reads = f.page.mock.calls.length;
    const keys = () => ['members', 'wallet', 'audit'].map((feed) => f.feeds.get(feed)?.restartKey);
    const before = keys();
    act(() => window.dispatchEvent(new Event('offline')));
    act(() => window.dispatchEvent(new Event('online')));
    await advance(5_000);
    expect(f.page).toHaveBeenCalledTimes(reads);
    expect(keys()).toEqual(before);
    expect(connection()).not.toBe('reconnecting');
    await advance(FLOOR);
    expect(f.page).toHaveBeenCalledTimes(reads + 1);
    expect(keys()).toEqual(before);
  });

  it('a network blip with no read in flight leaves no Live Sync Failed once the network is back', async () => {
    await openRoster();
    allFeedsLive();
    act(() => window.dispatchEvent(new Event('offline')));
    expect(connection()).toBe('offline');
    act(() => window.dispatchEvent(new Event('online')));
    expect(connection()).toBe('live');
    expect(screen.queryByText(/Live Sync Failed/)).not.toBeInTheDocument();
    expect(document.querySelector('.members-connection-status')).toBeNull();
  });

  it('a return to the page from the roster cache never flashes Live Sync Failed', async () => {
    writeRosterCache(f.actor.user.id, CLUB, rows as never, (await f.summary()) as never);
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) added.push(node.textContent ?? '');
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await openRoster();
      await advance(0);
    } finally {
      observer.disconnect();
    }
    expect(added.join(' ')).not.toMatch(/Live Sync Failed/);
  });

  it('a network return re-reads at once the read the offline event cut short', async () => {
    f.page.mockImplementationOnce(
      (_club: string, query: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          query.signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          );
        })
    );
    render(
      <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
        <Routes>
          <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
        </Routes>
      </MemoryRouter>
    );
    await advance(0);
    expect(f.page).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new Event('offline')));
    act(() => window.dispatchEvent(new Event('online')));
    await advance(0);
    expect(f.page).toHaveBeenCalledTimes(2);
    await advance(0);
    expect(screen.getByRole('button', { name: /Open Player 1/ })).toBeInTheDocument();
  });

  it('a hidden tab reads nothing, and the owed read lands once the tab is seen again', async () => {
    await openRoster();
    const reads = f.page.mock.calls.length;
    const record = f.feeds.get('record')!;
    act(() => setVisibility('hidden'));
    for (let minute = 0; minute < 8; minute++) {
      act(() => record.onPayload({ payload: {} }));
      await advance(60_000);
    }
    expect(f.page).toHaveBeenCalledTimes(reads);
    act(() => setVisibility('visible'));
    await advance(1_300);
    expect(f.page).toHaveBeenCalledTimes(reads + 1);
  });

  it('a floored signal that comes due while hidden is read on the next tab return', async () => {
    await openRoster();
    const reads = f.page.mock.calls.length;
    act(() => f.feeds.get('record')!.onPayload({ payload: {} }));
    act(() => setVisibility('hidden'));
    await advance(FLOOR * 3);
    expect(f.page).toHaveBeenCalledTimes(reads);
    act(() => setVisibility('visible'));
    await advance(1_300);
    expect(f.page).toHaveBeenCalledTimes(reads + 1);
  });
});
