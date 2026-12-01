import { MemoryRouter } from 'react-router-dom';
/**
 * THE /transactions PAGE READS THE CHIP JOURNAL (launch audit, 2026-10-06).
 *
 * The page used to list chip_transactions, a partial receipt log: for one busy
 * production player over 24 hours it held the 257 tournament entries and none
 * of the 121 prizes or 11 bounties chip_ledger recorded, so the page showed a
 * player paying in and never being paid. It now renders the player's chip
 * statement (fn_ca_chip_statement_page over chip_ledger, bound to auth.uid()).
 *
 * What this pins:
 *   1. the page asks the statement RPC for the caller's own player statement,
 *      and never reads chip_transactions (or any table) for a movement. The
 *      one table read it may make is the NAME of an event a prize-pool leg
 *      already points at (2026-11-23: "Refund, From A Prize Pool" named
 *      nothing); every amount, sign and line still comes from the journal;
 *   2. money in and money out both render, with signs and plain-word labels;
 *   3. a tab returning after a while, and a wallet change elsewhere in the app,
 *      both read the statement again rather than leaving it stale.
 */
import { act, cleanup, render as renderUI, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({
  refresh: () => {},
  bus: new Map<string, () => void>(),
  rpc: vi.fn(),
  from: vi.fn(),
  route: '/',
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'viewer' }, isHydrating: false }),
}));
// One stable guard, as the real hook returns: a fresh function per render
// would change the statement's load callback every render and loop it.
const scopeIsCurrent = () => true;
vi.mock('../../src/hooks/useCashoutScope', () => ({
  useCashoutScope: () => scopeIsCurrent,
  useCashoutScopeKey: (accountId: string | undefined, view: string) =>
    JSON.stringify([accountId, view]),
}));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: (fn: () => void) => {
    backend.refresh = fn;
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/rewards/RewardsSurfaceHeader', () => ({ default: () => null }));
// The week-so-far card reads its own RPC; this file pins the statement's reads.
vi.mock('../../src/components/wallet/RakebackWeekSoFar', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/TournamentPaymentStatus', () => ({
  default: () => null,
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribeDebounced: (event: string, fn: () => void) => {
      backend.bus.set(event, fn);
      return () => backend.bus.delete(event);
    },
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...a: unknown[]) => backend.rpc(...a),
    from: (...a: unknown[]) => backend.from(...a),
  },
}));

vi.mock('../../src/components/arena/DiamondArenaWallet', () => ({
  default: ({ initialOpen }: { initialOpen?: boolean }) => (
    <div>{initialOpen ? 'Own Diamond History' : 'Closed Diamond History'}</div>
  ),
}));
function render(ui: React.ReactNode) {
  return renderUI(<MemoryRouter initialEntries={[backend.route]}>{ui}</MemoryRouter>);
}

import TransactionHistoryPage, {
  TRANSACTION_PAGE_SIZE,
} from '../../src/pages/TransactionHistoryPage';

const ACCOUNT = 'player_wallet:viewer:club_members.chip_balance';

const leg = (over: Record<string, unknown>) => ({
  id: 'l1',
  at: '2026-10-06T12:00:00.000000+00:00',
  direction: 'in',
  amount: 40,
  category: 'tournament_prize',
  description: null,
  counterparty_type: 'prize_liability',
  counterparty_label: null,
  counterparty_id: 't',
  club_id: 'c',
  table_id: null,
  tournament_id: 't',
  hand_id: null,
  settlement_id: null,
  ...over,
});

const statement = (legs: ReturnType<typeof leg>[]) => ({
  scope: 'player',
  entity_id: 'viewer',
  account: ACCOUNT,
  club_filter: null,
  balance_now: 500,
  balance_exists: true,
  clubs: [{ club_id: 'c', club_name: 'Deep Stack', balance: 500 }],
  legs,
  has_more: false,
  next_before: null,
  next_cursor: null,
  audit: { status: 'no_reading_yet', balance_now: 500 },
  generated_at: '2026-10-06T12:05:00Z',
  ms: 12,
});

beforeEach(() => {
  backend.route = '/transactions';
  backend.rpc.mockReset();
  backend.from.mockReset();
  backend.bus.clear();
  backend.rpc.mockResolvedValue({
    data: statement([
      leg({ id: 'l2' }),
      leg({
        id: 'l1',
        at: '2026-10-06T11:00:00.000000+00:00',
        direction: 'out',
        amount: 25,
        category: 'tournament_buyin',
      }),
    ]),
    error: null,
  });
});
afterEach(cleanup);

it("reads the caller's own chip statement, never chip_transactions", async () => {
  render(<TransactionHistoryPage />);
  await screen.findByText('Tournament Prize');
  expect(backend.rpc).toHaveBeenCalledWith('fn_ca_chip_statement_page', {
    p_scope: 'player',
    p_club_id: null,
    p_cursor: null,
    p_limit: TRANSACTION_PAGE_SIZE,
  });
  await waitFor(() => expect(backend.from).toHaveBeenCalled());
  expect(backend.from.mock.calls.map(([table]) => table)).toEqual(['tournaments']);

  const source = readFileSync(
    join(__dirname, '..', '..', 'src', 'pages', 'TransactionHistoryPage.tsx'),
    'utf8'
  );
  expect(source).not.toMatch(/\.from\(\s*['"]chip_transactions['"]/);
  expect(source).not.toMatch(/table:\s*['"]chip_transactions['"]/);
  expect(source).toContain('<ChipStatement');
  expect(source).toMatch(/scope="player"/);
});

it('shows money in and money out with signs and plain-word labels', async () => {
  render(<TransactionHistoryPage />);
  expect(await screen.findByText('Tournament Prize')).toBeInTheDocument();
  expect(screen.getByText('Tournament Entry')).toBeInTheDocument();
  expect(screen.getByText('+40')).toBeInTheDocument();
  expect(screen.getByText('-25')).toBeInTheDocument();
});

/* 2026-11-29: a fresh read remounts the statement and drops every Load More
   page and the scroll. It ran on every tab return; it now runs only when the
   wallet is known to have moved, and a move while hidden is read once, on the
   way back. (This replaces "reads the statement again when the tab returns".) */
const visibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};

it('reads the statement again when the wallet changes, never merely because the tab returned', async () => {
  render(<TransactionHistoryPage />);
  await screen.findByText('Tournament Prize');
  expect(backend.rpc).toHaveBeenCalledTimes(1);

  await act(async () => {
    visibility('hidden');
    visibility('visible');
    backend.refresh();
  });
  expect(backend.rpc).toHaveBeenCalledTimes(1);

  for (const event of ['WALLET_REFRESHED', 'BALANCE_UPDATED', 'CHIPS_ADDED']) {
    expect(backend.bus.has(event), event).toBe(true);
  }
  await act(async () => backend.bus.get('BALANCE_UPDATED')?.());
  await waitFor(() => expect(backend.rpc).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('Tournament Prize')).toBeInTheDocument();
});

it('a wallet change while the tab is hidden is read once, when it is visible again', async () => {
  render(<TransactionHistoryPage />);
  await screen.findByText('Tournament Prize');
  expect(backend.rpc).toHaveBeenCalledTimes(1);
  try {
    await act(async () => {
      visibility('hidden');
      backend.bus.get('BALANCE_UPDATED')?.();
      backend.bus.get('WALLET_REFRESHED')?.();
    });
    expect(backend.rpc).toHaveBeenCalledTimes(1);
    await act(async () => visibility('visible'));
    await waitFor(() => expect(backend.rpc).toHaveBeenCalledTimes(2));
    await act(async () => {
      visibility('hidden');
      visibility('visible');
    });
    expect(backend.rpc).toHaveBeenCalledTimes(2);
  } finally {
    visibility('visible');
  }
});

it.each(['diamond-arena', '002c2d27-9584-4e52-835a-bb2be148fc81'])(
  'reads Diamond history instead of the chip journal for %s',
  async (club) => {
    backend.route = '/transactions?club=' + club;
    render(<TransactionHistoryPage />);
    expect(await screen.findByText('Own Diamond History')).toBeInTheDocument();
    expect(screen.queryByText('Your Chip Statement')).not.toBeInTheDocument();
    expect(backend.rpc).not.toHaveBeenCalled();
    act(() => backend.bus.get('BALANCE_UPDATED')?.());
    expect(screen.getByText('Own Diamond History')).toBeInTheDocument();
  }
);

const ledgerAt = (hour: number) => `2026-10-06T${String(hour).padStart(2, '0')}:00:00.000000+00:00`;
function ledgerPage(legs: ReturnType<typeof leg>[], next: { id: string; hour: number } | null) {
  return {
    ...statement(legs),
    has_more: next !== null,
    next_before: next ? ledgerAt(next.hour) : null,
    next_cursor: next
      ? {
          at: ledgerAt(next.hour),
          id: next.id,
          direction: 'in',
          account: ACCOUNT,
          club_filter: null,
        }
      : null,
  };
}
const ledgerLeg = (id: string, hour: number, category: string) =>
  leg({ id, at: ledgerAt(hour), category });

it('a wallet change adds the newest movements on top and keeps every page Load More brought', async () => {
  const at = (hour: number) => `2026-10-06T${String(hour).padStart(2, '0')}:00:00.000000+00:00`;
  const cursorAt = (id: string, hour: number) => ({
    at: at(hour),
    id,
    direction: 'in',
    account: ACCOUNT,
    club_filter: null,
  });
  const page = (legs: ReturnType<typeof leg>[], next: { id: string; hour: number } | null) => ({
    ...statement(legs),
    has_more: next !== null,
    next_before: next ? at(next.hour) : null,
    next_cursor: next ? cursorAt(next.id, next.hour) : null,
  });
  let headReads = 0;
  backend.rpc.mockImplementation((_name: string, args: { p_cursor: unknown }) => {
    if (args.p_cursor === null) {
      headReads += 1;
      return Promise.resolve({
        data:
          headReads === 1
            ? page(
                [
                  leg({ id: 'l4', at: at(12), category: 'alpha_one' }),
                  leg({ id: 'l3', at: at(11), category: 'beta_two' }),
                ],
                { id: 'l3', hour: 11 }
              )
            : page(
                [
                  leg({ id: 'l5', at: at(13), category: 'delta_four' }),
                  leg({ id: 'l4', at: at(12), category: 'alpha_one' }),
                ],
                { id: 'l4', hour: 12 }
              ),
        error: null,
      });
    }
    return Promise.resolve({
      data: page([leg({ id: 'l2', at: at(10), category: 'gamma_three' })], null),
      error: null,
    });
  });
  render(<TransactionHistoryPage />);
  await screen.findByText('Alpha One');
  await act(async () => {
    screen.getByRole('button', { name: 'Load Earlier Movements' }).click();
  });
  await screen.findByText('Gamma Three');
  // A buy-in elsewhere moves the wallet.
  await act(async () => backend.bus.get('BALANCE_UPDATED')?.());
  expect(await screen.findByText('Delta Four')).toBeInTheDocument();
  // Every page already loaded is still on screen: nothing was reset to page 1.
  for (const label of ['Alpha One', 'Beta Two', 'Gamma Three']) {
    expect(screen.getByText(label)).toBeInTheDocument();
  }
  expect(headReads).toBe(2);
  expect(backend.rpc).toHaveBeenCalledTimes(3);
});

it('a Load More tapped while the fresh read is on its way keeps both answers', async () => {
  let headReads = 0;
  let releaseHead: (() => void) | null = null;
  backend.rpc.mockImplementation((_name: string, args: { p_cursor: unknown }) => {
    if (args.p_cursor === null) {
      headReads += 1;
      if (headReads === 1) {
        return Promise.resolve({
          data: ledgerPage([ledgerLeg('l4', 12, 'alpha_one'), ledgerLeg('l3', 11, 'beta_two')], {
            id: 'l3',
            hour: 11,
          }),
          error: null,
        });
      }
      return new Promise((resolve) => {
        releaseHead = () =>
          resolve({
            data: ledgerPage(
              [ledgerLeg('l5', 13, 'delta_four'), ledgerLeg('l4', 12, 'alpha_one')],
              { id: 'l4', hour: 12 }
            ),
            error: null,
          });
      });
    }
    return Promise.resolve({
      data: ledgerPage([ledgerLeg('l2', 10, 'gamma_three')], null),
      error: null,
    });
  });
  render(<TransactionHistoryPage />);
  await screen.findByText('Alpha One');
  // The wallet moves; its fresh read is slow.
  await act(async () => backend.bus.get('BALANCE_UPDATED')?.());
  // The player taps Load More before it lands.
  await act(async () => {
    screen.getByRole('button', { name: 'Load Earlier Movements' }).click();
  });
  await screen.findByText('Gamma Three');
  await act(async () => releaseHead?.());
  expect(await screen.findByText('Delta Four')).toBeInTheDocument();
  for (const label of ['Alpha One', 'Beta Two', 'Gamma Three']) {
    expect(screen.getByText(label)).toBeInTheDocument();
  }
  // Each movement appears exactly once.
  expect(screen.getAllByText('Alpha One')).toHaveLength(1);
});

it('more new movements than one page reads the statement again from the top', async () => {
  let headReads = 0;
  backend.rpc.mockImplementation((_name: string, args: { p_cursor: unknown }) => {
    if (args.p_cursor !== null) {
      return Promise.resolve({ data: ledgerPage([], null), error: null });
    }
    headReads += 1;
    // First read: two old legs. Second: a full page of new ones that never
    // reaches what is on screen. Third: the read from the top.
    const data =
      headReads === 1
        ? ledgerPage([ledgerLeg('l2', 2, 'alpha_one'), ledgerLeg('l1', 1, 'beta_two')], null)
        : ledgerPage([ledgerLeg('n9', 20, 'delta_four'), ledgerLeg('n8', 19, 'epsilon_five')], {
            id: 'n8',
            hour: 19,
          });
    return Promise.resolve({ data, error: null });
  });
  render(<TransactionHistoryPage />);
  await screen.findByText('Alpha One');
  await act(async () => backend.bus.get('BALANCE_UPDATED')?.());
  expect(await screen.findByText('Delta Four')).toBeInTheDocument();
  // No gap is papered over: the old rows are not stitched under a page that
  // does not reach them; the statement restarts from the newest leg.
  await waitFor(() => expect(screen.queryByText('Alpha One')).not.toBeInTheDocument());
  expect(headReads).toBe(3);
});
