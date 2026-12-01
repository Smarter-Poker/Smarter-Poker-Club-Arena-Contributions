import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  actor: { user: { id: 'viewer-a' } },
  toast: { success: vi.fn(), error: vi.fn() },
  page: vi.fn(),
  summary: vi.fn(),
  export: vi.fn(),
  detail: vi.fn(),
  promo: vi.fn(),
  csv: vi.fn(),
  report: vi.fn(),
  memberSignal: null as null | ((payload: unknown) => void),
  walletSignal: null as null | ((payload: unknown) => void),
  walletChannel: null as null | {
    onSubscriptionError?: (status: string) => void;
    onSubscriptionStatus?: (status: string) => void;
  },
  balanceSignal: null as null | ((payload: unknown) => void),
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => f.actor }));
vi.mock('../../src/hooks/useProfilePresence', () => ({ useOnlineNow: () => false }));
vi.mock('../../src/services/PromoPlayThroughService', () => ({
  readMemberPromoPlayThrough: f.promo,
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: (events: string[], callback: (p: unknown) => void) => {
    if (events.includes('BALANCE_UPDATED')) f.balanceSignal = callback;
  },
}));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (config: { table: string; onPayload: (p: unknown) => void }) => {
    if (config.table === 'club_members') f.memberSignal = config.onPayload;
  },
}));
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  // Only the roster's own wallet channel. PlayerChangeHistory renders inside
  // the page with a broadcast channel of its own, and capturing every caller
  // let any re-render of the page hand these cases the wrong handler.
  useMasterBusBroadcastChannel: (config: {
    event?: string;
    onPayload: (p: unknown) => void;
    onSubscriptionError?: (status: string) => void;
    onSubscriptionStatus?: (status: string) => void;
  }) => {
    if (config.event !== 'wallet_changed') return;
    f.walletSignal = config.onPayload;
    f.walletChannel = config;
  },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => f.toast }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async (club: string) =>
    club === 'club-a'
      ? '00000000-0000-0000-0000-000000000043'
      : '00000000-0000-0000-0000-000000000044',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../../src/services/ClubRosterService', () => ({
  default: {
    getRosterPage: f.page,
    getSummary: f.summary,
    exportRoster: f.export,
    getMemberDetail: f.detail,
    // The roster asks for win / loss on financially visible rows (2026-10-17).
    getMembersWinLoss: async () => new Map(),
  },
  mapRosterRow: (row: unknown) => row,
  MemberAccessDeniedError: class MemberAccessDeniedError extends Error {},
}));
vi.mock('../../src/lib/export', () => ({ exportToCSV: f.csv }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: f.report }));
import ClubMembersPage, { liveRosterRefreshPolicy } from '../../src/pages/ClubMembersPage';
import { MemberAccessDeniedError } from '../../src/services/ClubRosterService';

function Harness() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate('/clubs/club-a/members')}>Club A</button>
      <button onClick={() => navigate('/clubs/club-b/members')}>Club B</button>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </>
  );
}
const tree = () => (
  <MemoryRouter initialEntries={['/clubs/club-a/members']}>
    <Harness />
  </MemoryRouter>
);
const receipt = {
  capabilities: { can_view_financials: true },
  wallets: { chip_balance: 125, player_wallet: 125, agent_wallet: 350 },
};
const row = {
  user_id: 'member-a',
  alias: 'Alice',
  username: 'alice',
  role: 'player',
  downline_total: null,
  total_fees: null,
  downline_fees: null,
  can_view_financials: true,
  can_view_notes: false,
  chip_balance: 100,
  player_wallet: 100,
  agent_wallet: 200,
};
const club = '00000000-0000-0000-0000-000000000043';
const signal = () => f.walletSignal?.({ payload: { club_id: club, user_id: 'member-a' } });
const playerSignal = (balance: number) =>
  f.memberSignal?.({
    eventType: 'UPDATE',
    new: { club_id: club, user_id: 'member-a', chip_balance: balance, role: 'player' },
    old: { user_id: 'member-a', chip_balance: 100, role: 'player' },
  });
function deferred() {
  let resolve!: (value: typeof receipt) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<typeof receipt>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function ready() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole('searchbox', { name: 'Search Club Members' })).toBeEnabled();
}
beforeEach(() => {
  vi.useFakeTimers();
  // Wallet ordering cases use the bare 1200ms structural debounce; the live
  // refresh interval is pinned in clubRosterReadOwnership.
  liveRosterRefreshPolicy.minIntervalMs = 0;
  sessionStorage.clear();
  // Wallets are an opt-in column since fees lead Player Management
  // (2026-10-14); these cases are about wallet delivery, so opt in.
  for (const id of [
    '00000000-0000-0000-0000-000000000043',
    '00000000-0000-0000-0000-000000000044',
  ]) {
    sessionStorage.setItem(
      `roster_workspace_v1_viewer-a_${id}`,
      JSON.stringify({
        version: 1,
        search: '',
        filter: 'all',
        sort: 'hierarchy',
        columns: ['fees', 'downlines', 'activity', 'wallets'],
      })
    );
  }
  vi.clearAllMocks();
  f.actor.user = { id: 'viewer-a' };
  f.memberSignal = null;
  f.walletSignal = null;
  f.walletChannel = null;
  f.balanceSignal = null;
  f.detail.mockReset();
  f.detail.mockResolvedValue(receipt);
  f.page.mockResolvedValue({ items: [row], next_cursor: null, has_more: false, filtered_total: 1 });
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {
      can_view_financials: false,
      can_export: true,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  liveRosterRefreshPolicy.minIntervalMs = 180_000;
});

it('never offers or reads promo progress from the roster', async () => {
  // Dan, 2026-11-17: promo progress belongs to the cashier, when a player is
  // cashing out. Player Management carries no promo control and makes no read.
  const memberB = { ...row, user_id: 'member-b', alias: 'Bob', username: 'bob' };
  f.page.mockResolvedValue({
    items: [row, memberB],
    next_cursor: null,
    has_more: false,
    filtered_total: 2,
  });
  render(tree());
  await ready();
  expect(screen.queryByRole('button', { name: /Promo Progress/ })).toBeNull();
  expect(screen.queryByText(/Promo|Withdrawable Balance/)).toBeNull();
  expect(f.promo).not.toHaveBeenCalled();
});

it('a wallet channel reconnect waits for the 180-second floor instead of reading every wallet', async () => {
  // Dan 2026-11-29, Player Management "KEEPS RESETTING". Every tab return
  // revives the realtime socket, so every channel errors and rejoins. The
  // wallet channel's rejoin used to read every loaded player's wallet at once
  // (80 reads in one second, measured live); it now waits for the floor and
  // re-reads the window, wallets included, in one page read.
  liveRosterRefreshPolicy.minIntervalMs = 180_000;
  const others = [1, 2, 3, 4].map((i) => ({
    ...row,
    user_id: `member-${i}`,
    alias: `Player ${i}`,
    username: `player${i}`,
  }));
  f.page.mockResolvedValue({
    items: [row, ...others],
    next_cursor: null,
    has_more: false,
    filtered_total: 5,
  });
  render(tree());
  await ready();
  const reads = f.page.mock.calls.length;
  act(() => {
    f.walletChannel?.onSubscriptionError?.('CHANNEL_ERROR');
    f.walletChannel?.onSubscriptionStatus?.('SUBSCRIBED');
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(f.detail).not.toHaveBeenCalled();
  expect(f.page).toHaveBeenCalledTimes(reads);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(180_000);
  });
  expect(f.detail).not.toHaveBeenCalled();
  expect(f.page).toHaveBeenCalledTimes(reads + 1);
});

it('a wallet signal reads one day, never the all-history totals, to learn one balance', async () => {
  render(tree());
  await ready();
  act(() => signal());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(f.detail).toHaveBeenCalled();
  const range = f.detail.mock.calls[0][2] as { from: string | null; to: string | null };
  // RANGE_OVERALL is { from: null, to: null }: every signal used to compute
  // the member's lifetime totals only to read the wallet.
  expect(range?.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(range?.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

it('updates an authorized player wallet absolutely without starting another directory read', async () => {
  render(tree());
  await ready();
  const calls = f.page.mock.calls.length;
  act(() => playerSignal(175));
  expect(screen.getByText('Wallet Balance 175.00')).toBeInTheDocument();
  expect(f.page).toHaveBeenCalledTimes(calls);
});
it('rereads agent wallets from private signals and coalesces overlapping events', async () => {
  const first = deferred(),
    latest = deferred();
  f.detail.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
  render(tree());
  await ready();
  const calls = f.page.mock.calls.length;
  act(() => {
    signal();
    signal();
    signal();
  });
  expect(f.detail).toHaveBeenCalledTimes(1);
  await act(async () => {
    first.resolve(receipt);
  });
  expect(f.detail).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Agent Wallet 350.00')).toBeInTheDocument();
  await act(async () => {
    latest.resolve({ ...receipt, wallets: { ...receipt.wallets, agent_wallet: 450 } });
  });
  expect(screen.getByText('Agent Wallet 450.00')).toBeInTheDocument();
  expect(f.page).toHaveBeenCalledTimes(calls);
});
it('keeps a newer wallet event when a previously started directory read answers', async () => {
  const pending = new Promise<any>((resolve) => {
    f.export.mockImplementation(resolve);
  });
  render(tree());
  await ready();
  f.page.mockReturnValueOnce(pending);
  act(() => {
    f.memberSignal?.({ eventType: 'INSERT', new: {} });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(f.page).toHaveBeenCalledTimes(2);
  act(() => playerSignal(175));
  await act(async () => {
    f.export({ items: [row], next_cursor: null, has_more: false, filtered_total: 1 });
  });
  expect(screen.getByText('Wallet Balance 175.00')).toBeInTheDocument();
});
// 2026-12-01: balances do not depend on the query. Keyed on the typed text,
// every keystroke cancelled the pending wallet reads and dropped the newer
// balance; the answer for a player still on screen now lands.
it('keeps a wallet answer across a search edit: balances do not depend on the query', async () => {
  const old = deferred();
  f.detail.mockReturnValue(old.promise);
  render(tree());
  await ready();
  act(() => signal());
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search Club Members' }), {
    target: { value: 'Other' },
  });
  await act(async () => {
    old.resolve(receipt);
  });
  expect(screen.getByText('Agent Wallet 350.00')).toBeInTheDocument();
});
it('does not expose wallets for identity-only rows even if signals carry balances', async () => {
  f.page.mockResolvedValue({
    items: [{ ...row, can_view_financials: false }],
    next_cursor: null,
    has_more: false,
    filtered_total: 1,
  });
  render(tree());
  await ready();
  act(() => {
    playerSignal(175);
    signal();
  });
  expect(f.detail).not.toHaveBeenCalled();
  expect(screen.queryByText('Wallet Balance 175.00')).not.toBeInTheDocument();
});
it('preserves the last wallet on a failed authoritative read', async () => {
  f.detail.mockRejectedValue(new Error('Wallet Read Failed'));
  render(tree());
  await ready();
  await act(async () => {
    signal();
  });
  expect(screen.getByText('Agent Wallet 200.00')).toBeInTheDocument();
  expect(f.report).toHaveBeenCalledWith(expect.any(Error), 'ClubMembersPage.walletRefresh');
});

it('removes financial values when the authoritative read revokes financial access', async () => {
  f.detail.mockResolvedValue({ capabilities: { can_view_financials: false }, wallets: null });
  render(tree());
  await ready();
  await act(async () => {
    signal();
  });
  expect(screen.queryByText('Agent Wallet 200.00')).not.toBeInTheDocument();
  expect(screen.queryByText('Wallet Balance 100.00')).not.toBeInTheDocument();
});
it('rejects a previous viewer wallet response and its signal is aborted', async () => {
  const old = deferred();
  f.detail.mockReturnValue(old.promise);
  const view = render(tree());
  await ready();
  act(() => signal());
  const abortSignal = f.detail.mock.calls[0][3];
  f.actor.user = { id: 'viewer-b' };
  view.rerender(tree());
  await ready();
  expect(abortSignal.aborted).toBe(true);
  await act(async () => {
    old.resolve(receipt);
  });
  expect(screen.queryByText('Agent Wallet 350.00')).not.toBeInTheDocument();
});

it('accepts a numeric WAL string and rejects empty balance data', async () => {
  render(tree());
  await ready();
  act(() => {
    f.memberSignal?.({
      eventType: 'UPDATE',
      new: { club_id: club, user_id: 'member-a', chip_balance: '275' },
    });
  });
  expect(screen.getByText('Wallet Balance 275.00')).toBeInTheDocument();
  act(() => {
    f.memberSignal?.({
      eventType: 'UPDATE',
      new: { club_id: club, user_id: 'member-a', chip_balance: '' },
    });
  });
  expect(screen.getByText('Wallet Balance 275.00')).toBeInTheDocument();
});

it('clears its request deadline when the wallet owner unmounts', async () => {
  const pending = deferred();
  f.detail.mockReturnValue(pending.promise);
  const view = render(tree());
  await ready();
  act(() => signal());
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40_000);
    pending.resolve(receipt);
  });
  expect(f.report).not.toHaveBeenCalled();
});

it('redacts the wallet when the service confirms a full null access denial', async () => {
  f.detail.mockRejectedValue(new MemberAccessDeniedError());
  render(tree());
  await ready();
  await act(async () => {
    signal();
  });
  expect(screen.queryByText('Agent Wallet 200.00')).not.toBeInTheDocument();
  expect(screen.queryByText('Wallet Balance 100.00')).not.toBeInTheDocument();
  expect(f.report).not.toHaveBeenCalled();
});
