import { recoveryCanonical } from '../../src/services/CashierDurableRecovery';
/**
 * Club Arena Cashier launch audit (2026-10-09), Trade Cashier fixes.
 *
 * Source-only candidate: the mounted CashierTradePage against synthetic
 * Supabase replies. Each case pins one audit finding so the regression fails
 * before it can ship: P-03 stale Claim Back list, P-04 decimal keypad, P-10
 * exact confirmation figures, P-12 picker ARIA, P-15 Title Case, P-16 cents
 * sums, P-17 badge truth, P-18 one reload, P-20 comma amounts, P-24 wallet
 * cents, S-06 deterministic batch reason, L-03 document titles.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const CLUB_A = '11111111-1111-4111-8111-111111111111';
const CLUB_B = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const TOURNEY_ID = '99999999-9999-4999-8999-999999999999';
const PLAYER_IDS = [
  '44444444-4444-4444-8444-444444444441',
  '44444444-4444-4444-8444-444444444442',
  '44444444-4444-4444-8444-444444444443',
  '44444444-4444-4444-8444-444444444444',
  '44444444-4444-4444-8444-444444444445',
];

// Model the durable server journal, including exact intent and compare-and-ack.
const durableRows = new Map<string, Record<string, any>>();
function recoveryReply(name: string, args: Record<string, any>) {
  if (!name.startsWith('fn_cashier_browser_recovery_')) return undefined;
  const scope = `${args.p_actor_id}:${args.p_club_id}:${args.p_kind}:`;
  const key = scope + args.p_intent_key;
  const row = durableRows.get(key);
  const identity = (value: Record<string, any>) => value.operationId ?? value.submissionId;
  const intent = (value: Record<string, any>, identifiers = false) => {
    const {
      failures: _failures,
      createdAt: _created,
      operationId,
      submissionId,
      opIds,
      ...rest
    } = value;
    return recoveryCanonical(identifiers ? { ...rest, operationId, submissionId, opIds } : rest);
  };
  let data: unknown;
  switch (name.split('_').at(-1)) {
    case 'read':
      data = [...durableRows]
        .filter(([key]) => key.startsWith(scope))
        .map(([, value]) => structuredClone(value));
      break;
    case 'reserve':
      if (row && intent(row) !== intent(args.p_envelope))
        throw new Error('Recovery Intent Mismatch');
      if (!row) durableRows.set(key, structuredClone(args.p_envelope));
      data = structuredClone(durableRows.get(key));
      break;
    case 'update':
      data =
        !!row &&
        identity(row) === args.p_identity &&
        intent(row, true) === intent(args.p_envelope, true) &&
        args.p_envelope.failures.every((failure: any) =>
          row.failures.some((original: any) => original.userId === failure.userId)
        );
      if (data) durableRows.set(key, structuredClone(args.p_envelope));
      break;
    case 'ack':
      data = !!row && identity(row) === args.p_identity;
      if (data) durableRows.delete(key);
      break;
    default:
      throw new Error('Unexpected Recovery RPC');
  }
  return Promise.resolve({ data, error: null });
}

type TableCall = {
  table: string;
  columns: string;
  head: boolean;
  filters: Array<[string, unknown]>;
  cap: number;
};

const state = vi.hoisted(() => ({
  resolveClub: null as null | ((id: string) => Promise<string>),
  frozen: false,
  agentWallet: 500,
  myRole: 'owner',
  myBalance: 250,
  promoFloat: 300,
  promoRemaining: null as null | number,
  /** Per player overrides of promoRemaining, by user id. */
  promoRemainingBy: {} as Record<string, number>,
  tickets: [] as Array<Record<string, unknown>>,
  roster: [] as Array<Record<string, unknown>>,
  chipRequests: [] as Array<Record<string, unknown>>,
  recentMoves: [] as Array<Record<string, unknown>>,
  lastTransactionAt: {} as Record<string, string>,
  pendingHead: 0,
  reversible: null as null | ((clubId: string) => Promise<unknown>),
  batch: null as null | ((args: Record<string, unknown>) => Promise<unknown>),
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  tableCalls: [] as TableCall[],
}));
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));

vi.mock('../../src/hooks/useMasterBusChannel', () => ({ useMasterBusChannel: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: USER_ID }, isHydrating: false }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => toastMocks,
  useOptionalToast: () => toastMocks,
}));
vi.mock('../../src/components/wallet/WalletCashierModal', () => ({ default: () => null }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
/**
 * A live bus, not the setup file's inert one: P-18 is about the reload the
 * BALANCE_UPDATED event already performs, so the event has to reach the page.
 */
const bus = vi.hoisted(() => {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  return {
    handlers,
    subscribe: (event: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    },
    emit: (event: string, payload: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
  };
});
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: vi.fn(bus.subscribe),
    subscribeDebounced: vi.fn(bus.subscribe),
    emit: vi.fn(bus.emit),
  },
  useMasterBusSubscription: vi.fn(),
}));
vi.mock('../../src/services/cashierBalanceRead', async (original) => ({
  ...(await original<typeof import('../../src/services/cashierBalanceRead')>()),
  readCashierBalances: vi.fn(async () => ({
    bank: state.agentWallet,
    clubBank: 1000,
    promoFloat: state.promoFloat,
    promoPot: 400,
    credit: 0,
    hasFloat: true,
    clubId: CLUB_A,
    name: 'Alpha Club',
    inUnion: false,
  })),
}));
vi.mock('../../src/services/UnionService', () => ({
  UnionService: { getOwnedUnions: vi.fn(async () => []) },
}));
vi.mock('../../src/utils/clubIdResolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUID: vi.fn(async (id: string) => (state.resolveClub ? state.resolveClub(id) : id)),
}));

import { supabase } from '../../src/lib/supabase';
import * as cashierJournal from '../../src/services/CashierResilience';
import { engineChannelClient } from '../../src/services/EngineStateClient';
import * as GameServerAPI from '../../src/services/GameServerAPI';
import { UnionService } from '../../src/services/UnionService';
import { useMasterBusChannel } from '../../src/hooks/useMasterBusChannel';
import {
  restoreDurableCashierTransfers,
  writeCashierTransferRecovery,
  readCashierTransferRecovery,
  readCashierTransferRecoveries,
} from '../../src/services/CashierResilience';
import CashierTradePage from '../../src/pages/CashierTradePage';
import { exactChipFigure, parseTradeAmount, sumChips } from '../../src/utils/cashierAmount';
import { WalletPlate } from '../../src/pages/PlayerWalletPage';
import { figureDigits } from '../../src/utils/format';

const read = (path: string) => readFileSync(path, 'utf8');
const TRADE = read('src/pages/CashierTradePage.tsx');
const WALLET = read('src/pages/PlayerWalletPage.tsx');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function player(index: number, chipBalance: number, name = `Player ${index + 1}`) {
  return {
    user_id: PLAYER_IDS[index],
    name,
    username: `player_${index + 1}`,
    avatar_url: null,
    role: 'player',
    role_rank: 0,
    chip_balance: chipBalance,
    is_horse: false,
    depth: 1,
    player_number: `P-${index + 1}`,
  };
}

function NavigateClub() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate(`/clubs/${CLUB_B}/cashier`)}>Switch Fixture Club</button>
      <button onClick={() => navigate('/clubs/resolving-club/cashier')}>
        Switch Unresolved Club
      </button>
    </>
  );
}

function mountCashier() {
  return render(
    <MemoryRouter initialEntries={[`/clubs/${CLUB_A}/cashier`]}>
      <Routes>
        <Route
          path="/clubs/:clubId/cashier"
          element={
            <>
              <CashierTradePage />
              <NavigateClub />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

async function synchronized() {
  const advanced = screen.queryByRole('button', {
    name: /^Requests, Tickets And Tools(?: \([\d,]+\))?$/,
  });
  if (advanced && advanced.getAttribute('aria-expanded') === 'false') fireEvent.click(advanced);
  await waitFor(() => expect(screen.getByText('Balances Synchronized')).toBeInTheDocument());
}

/** Send Ticket is bought into one tournament (Dan 2026-10-15). */
async function chooseTournament(dialog: HTMLElement) {
  await within(dialog).findByRole('option', { name: /10 Ticket/ });
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Ticket Value' }), {
    target: { value: '10' },
  });
}

async function openSendOut(amount: string, picks: number) {
  for (let index = 0; index < picks; index += 1) {
    fireEvent.click(
      await screen.findByRole('checkbox', { name: new RegExp(`Player ${index + 1}`) })
    );
  }
  fireEvent.click(screen.getByRole('button', { name: 'Send Out' }));
  const dialog = await screen.findByRole('dialog', { name: /Send Out/ });
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), {
    target: { value: amount },
  });
  return dialog;
}

beforeEach(async () => {
  durableRows.clear();
  state.frozen = false;
  vi.clearAllMocks();
  // The real maintenance hook retains its subscriptions, but this mounted
  // cashier fixture must not open a live engine transport. Otherwise its
  // singleton reconnect can outlive jsdom and reject after all assertions pass.
  vi.spyOn(engineChannelClient, 'connect').mockResolvedValue(undefined);
  vi.spyOn(GameServerAPI, 'getServerStatus').mockResolvedValue(null);
  localStorage.clear();
  document.title = 'Poker Arena | Smarter Poker';
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  state.resolveClub = null;
  state.agentWallet = 500;
  state.myRole = 'owner';
  state.myBalance = 250;
  state.promoFloat = 300;
  state.promoRemaining = null;
  state.promoRemainingBy = {};
  state.tickets = [];
  state.roster = [player(0, 75)];
  state.chipRequests = [];
  state.recentMoves = [];
  state.lastTransactionAt = {};
  state.pendingHead = 0;
  state.reversible = null;
  state.batch = null;
  state.rpcCalls = [];
  state.tableCalls = [];

  vi.mocked(supabase.from).mockImplementation((table: string) => {
    const call: TableCall = { table, columns: '', head: false, filters: [], cap: Infinity };
    state.tableCalls.push(call);
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    for (const method of ['in', 'or', 'order', 'range', 'gte', 'lte'])
      builder[method] = vi.fn(chain);
    builder.select = vi.fn((columns: string, opts?: { head?: boolean }) => {
      call.columns = columns;
      call.head = Boolean(opts?.head);
      return builder;
    });
    builder.eq = vi.fn((key: string, value: unknown) => {
      call.filters.push([key, value]);
      return builder;
    });
    builder.limit = vi.fn((cap: number) => {
      call.cap = cap;
      return builder;
    });
    builder.maybeSingle = vi.fn(async () =>
      table === 'club_members'
        ? { data: { role: state.myRole, chip_balance: state.myBalance }, error: null }
        : table === 'agents'
          ? {
              data: { agent_wallet_balance: state.agentWallet, promo_wallet_balance: 300 },
              error: null,
            }
          : { data: null, error: null }
    );
    builder.then = (done: (value: unknown) => unknown, fail: (reason: unknown) => unknown) => {
      let value: unknown = { data: [], error: null, count: 0 };
      if (table === 'club_members' && call.columns.includes('clubs:club_id')) {
        value = {
          data: [CLUB_A, CLUB_B].map((clubId, index) => ({
            club_id: clubId,
            role: 'owner',
            chip_balance: state.myBalance,
            clubs: {
              name: index === 0 ? 'Alpha Club' : 'Bravo Club',
              club_id: 100 + index,
              slug: index === 0 ? 'alpha' : 'bravo',
              logo_url: null,
              is_union: false,
              owner_id: USER_ID,
            },
          })),
          error: null,
        };
      } else if (table === 'club_members' && call.columns === 'user_id, chip_balance') {
        value = { data: state.roster, error: null };
      } else if (table === 'agents' && call.columns.includes('user_id,')) {
        value = {
          data: state.roster
            .filter((row) => row.role !== 'player')
            .map((row) => ({
              user_id: row.user_id,
              agent_wallet_balance: 340,
              promo_wallet_balance: 80,
            })),
          error: null,
        };
      } else if (table === 'chip_requests' && call.head) {
        value = { data: null, error: null, count: state.pendingHead };
      } else if (table === 'chip_requests') {
        value = { data: state.chipRequests.slice(0, call.cap), error: null };
      } else if (table === 'tournament_tickets') {
        value = { data: state.tickets, error: null };
      } else if (table === 'chip_transactions') {
        value = { data: state.recentMoves, error: null };
      } else if (table === 'profiles') {
        value = {
          data: PLAYER_IDS.map((id, index) => ({ id, display_name: `Player ${index + 1}` })),
          error: null,
        };
      }
      return Promise.resolve(value).then(done, fail);
    };
    return builder as never;
  });

  vi.mocked(supabase.rpc).mockImplementation((name: string, args?: unknown) => {
    const params = (args ?? {}) as Record<string, unknown>;
    state.rpcCalls.push({ name, args: params });
    const recovery = recoveryReply(name, params);
    if (recovery) return recovery as never;
    if (name === 'fn_platform_frozen') return Promise.resolve({ data: state.frozen, error: null });
    if (name === 'fn_cashier_recipient_wallet_balances')
      return Promise.resolve({
        data: state.roster.map((row) => ({
          user_id: row.user_id,
          player_wallet: row.chip_balance,
          member_promo_wallet: 14.5,
          agent_wallet: row.role !== 'player' ? 340 : null,
          promo_wallet: row.role !== 'player' ? 80 : null,
        })),
        error: null,
      }) as never;
    if (name === 'fn_cashier_conservation_report') {
      return Promise.resolve({
        data: {
          schema_version: 1,
          club_id: params.p_club_id,
          scope: 'bank_and_player_baselines',
          as_of: '2026-10-11T12:00:00Z',
          bank: {
            status: 'verified',
            actual: '500',
            expected: '500',
            drift: '0',
            baseline_at: '2026-01-01T00:00:00Z',
          },
          players: {
            status: 'incomplete',
            positions: 2,
            checked: 1,
            missing: 1,
            mismatches: 0,
            actual: '75',
            expected: '75',
            net_drift: '0',
            absolute_drift: '0',
          },
          inventory: {
            agent_wallets: '500',
            promo_wallets: '0',
            held_chips: '0',
            cash_stacks: '0',
          },
        },
        error: null,
      }) as never;
    }
    if (name === 'fn_cashier_roster_sort_keys')
      return Promise.resolve({
        data: state.roster.map((row) => ({
          user_id: row.user_id,
          player_wallet: row.chip_balance,
          agent_wallet: row.role !== 'player' ? 340 : null,
          last_transaction_at: state.lastTransactionAt[row.user_id] ?? null,
        })),
        error: null,
      }) as never;
    if (name === 'fn_club_cashier_members_page_v3') {
      const after = params.p_after_user_id
        ? state.roster.findIndex((row) => row.user_id === params.p_after_user_id) + 1
        : 0;
      return Promise.resolve({
        data: state.roster.slice(after, after + Number(params.p_limit)),
        error: null,
      }) as never;
    }
    if (name === 'fn_agent_wallet_reversible' && state.reversible) {
      return state.reversible(params.p_club_id as string) as never;
    }
    if (name === 'fn_cashier_ticketable_tournaments') {
      return Promise.resolve({
        data: {
          success: true,
          club_id: params.p_club_id,
          count: 1,
          tournaments: [
            {
              tournament_id: TOURNEY_ID,
              name: 'Test Event',
              start_time: '2026-12-01T00:00:00Z',
              status: 'REGISTERING',
              late_registration: false,
              price: 10,
              entry_prize: 9,
              entry_bounty: 0,
              entry_fee: 1,
              is_union_event: false,
              current_players: 0,
              max_players: 100,
            },
          ],
        },
        error: null,
      }) as never;
    }
    if (name === 'fn_respond_chip_request') {
      return Promise.resolve({ data: { success: true }, error: null }) as never;
    }
    if (name === 'fn_cashier_batch_transfer' || name === 'fn_cashier_agent_ticket_batch') {
      if (state.batch) return state.batch(params) as never;
      const items = params.p_items as Array<{ user_id: string }>;
      return Promise.resolve({
        data: {
          success: true,
          results: items.map((item) => ({ user_id: item.user_id, success: true })),
        },
        error: null,
      }) as never;
    }
    if (name === 'fn_cashier_promo_allowance' && state.promoRemaining !== null) {
      return Promise.resolve({
        data: {
          success: true,
          capped: true,
          allowances: (params.p_user_ids as string[]).map((id) => ({
            user_id: id,
            remaining_chips: state.promoRemainingBy[id] ?? state.promoRemaining,
          })),
        },
        error: null,
      }) as never;
    }
    if (name === 'fn_cashier_promo_ticket_batch') {
      const items = params.p_items as Array<{ user_id: string }>;
      return Promise.resolve({
        data: {
          success: true,
          batch_id: params.p_batch_id,
          results: items.map((item, index) => ({
            user_id: item.user_id,
            success: true,
            ticket_id: `55555555-5555-4555-8555-55555555555${index}`,
          })),
        },
        error: null,
      }) as never;
    }
    return Promise.resolve({ data: [], error: null }) as never;
  });
  await restoreDurableCashierTransfers(USER_ID, CLUB_A);
  await restoreDurableCashierTransfers(USER_ID, CLUB_B);
});

describe('large cashier roster stays complete and progressively rendered', () => {
  it('keeps every exact recipient and receipt across the 25-item server boundary', async () => {
    state.roster = Array.from({ length: 26 }, (_, index) => ({
      ...player(0, 100 - index, `Batch Player ${index}`),
      user_id: `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`,
    }));
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Load More (1 Hidden)' }));
    for (const checkbox of screen.getAllByRole('checkbox', { name: /^Include / }))
      fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Send Out' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send Out' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount' }), {
      target: { value: '0.20' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Send Out' })).toBeNull());
    const calls = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer');
    expect(calls).toHaveLength(2);
    expect(calls[0].args.p_items as unknown[]).toHaveLength(25);
    expect(calls[1].args.p_items as unknown[]).toHaveLength(1);
    expect(calls[1].args.p_batch_id).toBe(calls[0].args.p_batch_id);
    const items = calls.flatMap(
      (call) => call.args.p_items as Array<{ user_id: string; amount: number; op_id: string }>
    );
    expect(items.map((item) => item.user_id)).toEqual(state.roster.map((row) => row.user_id));
    expect(items.every((item) => item.amount === 0.2)).toBe(true);
    expect(new Set(items.map((item) => item.op_id)).size).toBe(26);
    expect(screen.queryByRole('region', { name: 'Batch Transfer Receipt' })).toBeNull();
    expect(
      screen
        .getAllByRole('checkbox', { name: /^Include / })
        .every((box) => !(box as HTMLInputElement).checked)
    ).toBe(true);
  });

  it('finds the last member across four server pages while initially mounting only 25 rows', async () => {
    state.roster = Array.from({ length: 2000 }, (_, index) => ({
      ...player(0, 2000 - index, `Roster Player ${index}`),
      user_id: `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`,
      player_number: `940${index}`,
      username: `roster_member_${index}`,
    }));
    mountCashier();
    await synchronized();
    await screen.findByRole('searchbox', { name: 'Search 2000 Members' });
    expect(screen.getAllByRole('checkbox', { name: /^Include / })).toHaveLength(25);
    expect(screen.getByRole('button', { name: 'Load More (1975 Hidden)' })).toBeEnabled();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '9401999' } });
    const member = await screen.findByRole('link', { name: 'Manage Roster Player 1999' });
    expect(member).toHaveAttribute(
      'href',
      `/clubs/${CLUB_A}/members/44444444-4444-4444-8444-000000001999`
    );
    expect(screen.getAllByRole('checkbox', { name: /^Include / })).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Roster Player 1999' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send Out', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Send Out' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount' }), {
      target: { value: '0.20' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(
        state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')
      ).toHaveLength(1)
    );
    expect(
      state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')?.args.p_items
    ).toEqual([
      expect.objectContaining({
        user_id: state.roster[1999].user_id,
        amount: 0.2,
        destination: 'player_wallet',
      }),
    ]);
  });
});

describe('the deployed reconciliation witness belongs to the real cashier region', () => {
  it('resolves the maintained browser locator against the mounted Trade page', async () => {
    mountCashier();
    await synchronized();
    // Exercise the actual E2E locator against the real page, rather than
    // asserting that a string exists in two source files. The directory
    // layout moved this status out of the retired painted-console region.
    const spec = read('tests/e2e/routes/cashier-deep.spec.ts');
    const regionName = spec.match(
      /const cashierStatus = page\.getByRole\('region', \{ name: '([^']+)' \}\)/
    )?.[1];
    expect(regionName).toBeTruthy();
    const region = screen.getByRole('region', { name: regionName });
    const status = within(region).getByRole('status');
    expect(status).toHaveTextContent(/^Balances Synchronized$/);
    expect(region).toContainElement(status);
    const reconciliation = screen.getByRole('region', { name: 'Reconciliation Console' });
    expect(within(reconciliation).queryByText('Not Yet Refreshed', { exact: true })).toBeNull();
  });
});

describe('P-03: the Claim Back list belongs to the club it was read from', () => {
  it("drops club A's late reply after switching to club B, rows and loading flag alike", async () => {
    const replies = new Map<string, ReturnType<typeof deferred<unknown>>>();
    state.reversible = (clubId) => {
      const gate = deferred<unknown>();
      replies.set(clubId, gate);
      return gate.promise;
    };
    mountCashier();
    await synchronized();

    fireEvent.click(screen.getByRole('button', { name: 'Claim Back' }));
    await screen.findByRole('dialog', { name: /Claim Back/ });
    await waitFor(() => expect(replies.has(CLUB_A)).toBe(true));

    fireEvent.click(screen.getByText('Switch Fixture Club'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Current Club: Bravo Club/ })).toBeInTheDocument()
    );
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back' }));
    const dialog = await screen.findByRole('dialog', { name: /Claim Back/ });
    await waitFor(() => expect(replies.has(CLUB_B)).toBe(true));
    expect(within(dialog).getByText('Reading Your Recent Sends...')).toBeInTheDocument();

    // A's reply lands first: it must neither paint A's send nor hide B's read.
    await act(async () => {
      replies.get(CLUB_A)!.resolve({
        data: [
          {
            transaction_id: 'a1',
            to_user_id: PLAYER_IDS[0],
            to_name: 'Alpha Recipient',
            amount: 100,
            claimed_back: 0,
            remaining: 100,
            destination: 'player_wallet',
            created_at: '2026-10-09T00:00:00Z',
            reversible_until: '2026-10-09T00:10:00Z',
            seconds_left: 500,
          },
        ],
        error: null,
      });
    });
    expect(screen.queryByText('Alpha Recipient')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Reading Your Recent Sends...')).toBeInTheDocument();

    await act(async () => {
      replies.get(CLUB_B)!.resolve({
        data: [
          {
            transaction_id: 'b1',
            to_user_id: PLAYER_IDS[1],
            to_name: 'Bravo Recipient',
            amount: 40,
            claimed_back: 0,
            remaining: 40,
            destination: 'player_wallet',
            created_at: '2026-10-09T00:00:00Z',
            reversible_until: '2026-10-09T00:10:00Z',
            seconds_left: 500,
          },
        ],
        error: null,
      });
    });
    expect(await within(dialog).findByText('Bravo Recipient')).toBeInTheDocument();
    expect(screen.queryByText('Alpha Recipient')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Reading Your Recent Sends...')).not.toBeInTheDocument();
    expect(TRADE).toContain('++reversibleSeqRef.current;');
    expect(TRADE).toContain('if (!isMounted.current || seq !== reversibleSeqRef.current) return;');
  });
});

describe('P-10: the figure a user confirms is the figure that moves', () => {
  it('prints the exact two-decimal total and per-target amounts in the Send Out confirmation', async () => {
    state.roster = PLAYER_IDS.map((_, index) => player(index, 10));
    state.agentWallet = 20000;
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('1999.99', 5);
    // The head zone keeps the console's compact reading; the confirmation
    // body prints the figure that moves.
    const total = within(dialog).getByText(/Total: 9,999\.95/);
    expect(total.textContent).not.toContain('9.9K');
    expect(within(dialog).getAllByRole('textbox', { name: /^Amount For/ })).toHaveLength(5);
    for (const field of within(dialog).getAllByRole('textbox', { name: /^Amount For/ }))
      expect(field).toHaveValue('1,999.99');
  });

  it('names the exact holding on an Insufficient Chips refusal', async () => {
    state.roster = PLAYER_IDS.map((_, index) => player(index, 10));
    state.agentWallet = 1234.5;
    mountCashier();
    await synchronized();
    await openSendOut('1999.99', 5);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        'Insufficient Chips: Sending 9,999.95 Needs More Than Your Agent Wallet Holds, 1,234.50'
      )
    );
    expect(
      vi.mocked(supabase.rpc).mock.calls.some(([name]) => name === 'fn_cashier_batch_transfer')
    ).toBe(false);
  });

  it('counts the recipients in the verdict the wallet funding each action owes', async () => {
    // Send Out spends the agent wallet; Send Ticket spends the caller's own
    // chips (250 in this fixture). The production canary's identity holds
    // neither, so the deterministic proof of both verdicts lives here.
    state.roster = [player(0, 75), player(1, 50)];
    state.agentWallet = 0;
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('10', 2);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' }), {
      target: { value: '0.20' },
    });
    expect(within(dialog).getByText(/Total: 10\.20/)).toBeInTheDocument();
    expect(within(dialog).getByText('Insufficient Chips In The Funding Wallet')).toHaveAttribute(
      'role',
      'status'
    );
    expect(within(dialog).queryByText(/Recipients Ready For Server Verification/)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket' }));
    const ticket = await screen.findByRole('dialog', { name: /Send Ticket/ });
    // A ticket's value is the tournament's price, the same for everyone.
    expect(within(ticket).getByText(/Total: 20/)).toBeInTheDocument();
    await chooseTournament(ticket);
    expect(within(ticket).getByText(/Total: 20/)).toBeInTheDocument();
    expect(within(ticket).getByRole('button', { name: 'Confirm' })).toBeEnabled();
  });

  it('reads a covered Send Out batch as ready for server verification', async () => {
    state.roster = [player(0, 75), player(1, 50)];
    state.agentWallet = 20000;
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('10', 2);
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeEnabled();
    expect(within(dialog).queryByText('Insufficient Chips In The Funding Wallet')).toBeNull();
  });

  it('formats exact chip figures with grouped thousands and two places only when cents are held', () => {
    expect(exactChipFigure(9999.95)).toBe('9,999.95');
    expect(exactChipFigure(1234.5)).toBe('1,234.50');
    expect(exactChipFigure(1000000)).toBe('1,000,000');
    expect(exactChipFigure(0.1 + 0.2)).toBe('0.30');
    expect(exactChipFigure(-42.1)).toBe('-42.10');
    expect(exactChipFigure(Number.NaN)).toBe('0');
    expect(TRADE).toContain('{exactChipFigure(receipt.amountText ?? receipt.amount)}');
    // Head zones and list rows keep the console reading.
    expect(TRADE).toContain('const fmt = compactChips;');
  });
});

describe('P-20: a comma-grouped amount is understood, any other comma is named', () => {
  it('accepts conventional grouping and sends the plain number', async () => {
    state.agentWallet = 5000;
    mountCashier();
    await synchronized();
    await openSendOut('1,000', 1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
    );
    const batch = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
    expect((batch.args.p_items as Array<{ amount: number }>)[0].amount).toBe(1000);
  });

  it('normalizes edited grouping while the submitted parser still refuses malformed spelling', async () => {
    mountCashier();
    await synchronized();
    await openSendOut('1,0', 1);
    expect(screen.getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('10');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
    );
    const batch = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
    expect((batch.args.p_items as Array<{ amount: number }>)[0].amount).toBe(10);
    expect(parseTradeAmount('1,234,567.89')).toEqual({ ok: true, value: 1234567.89 });
    expect(parseTradeAmount('12,34')).toEqual({
      ok: false,
      error: 'Enter The Amount Without Commas',
    });
    expect(parseTradeAmount('')).toEqual({ ok: false, error: 'Enter A Positive Amount' });
    expect(parseTradeAmount('-5')).toEqual({ ok: false, error: 'Enter A Positive Amount' });
  });
});

describe('G-06: the Trade route module exports only its page', () => {
  it('keeps the amount helpers in src/utils/cashierAmount.ts', () => {
    expect(TRADE.match(/^export (?!default)/gm) ?? []).toHaveLength(0);
    expect(TRADE).toMatch(
      /import \{[^}]*exactChipFigure[^}]*parseTradeAmount[^}]*sumChips[^}]*\} from '\.\.\/utils\/cashierAmount'/
    );
    const helpers = read('src/utils/cashierAmount.ts');
    for (const name of ['exactChipFigure', 'sumChips', 'parseTradeAmount'])
      expect(helpers).toContain(`export function ${name}(`);
  });
});

describe('G-08: the Trade amount is read on its spelling, not by Number()', () => {
  const digits = { ok: false, error: 'Enter The Amount As Digits, With Up To Two Decimals' };

  it('refuses exponent, hex, signed and over-precise spellings', () => {
    expect(parseTradeAmount('1e3')).toEqual(digits);
    expect(parseTradeAmount('1E9')).toEqual(digits);
    expect(parseTradeAmount('0x10')).toEqual(digits);
    expect(parseTradeAmount('+5')).toEqual(digits);
    expect(parseTradeAmount('.5')).toEqual(digits);
    expect(parseTradeAmount('5.')).toEqual(digits);
    expect(parseTradeAmount('10.005')).toEqual(digits);
    expect(parseTradeAmount('1,000.123')).toEqual(digits);
  });

  it('still accepts plain and grouped amounts with up to two decimals', () => {
    expect(parseTradeAmount('1000')).toEqual({ ok: true, value: 1000 });
    expect(parseTradeAmount(' 12.5 ')).toEqual({ ok: true, value: 12.5 });
    expect(parseTradeAmount('0.07')).toEqual({ ok: true, value: 0.07 });
    expect(parseTradeAmount('1,000.50')).toEqual({ ok: true, value: 1000.5 });
  });

  it('a Send Out typed as 1e3 is refused and nothing moves', async () => {
    state.agentWallet = 5000;
    mountCashier();
    await synchronized();
    await openSendOut('1e3', 1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        'Enter The Amount As Digits, With Up To Two Decimals'
      )
    );
    expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
  });
});

describe('S-06: the batch-send reason is the same on every retry', () => {
  it('sends a constant reason, never a display name or a UUID; op_id is the identity (G-07)', async () => {
    state.roster = [player(0, 10, 'Mutable Alias')];
    state.agentWallet = 5000;
    let attempt = 0;
    state.batch = (args) => {
      attempt += 1;
      const items = args.p_items as Array<{ user_id: string }>;
      return Promise.resolve({
        data: {
          success: true,
          results: items.map((item) => ({
            user_id: item.user_id,
            success: attempt > 1,
            error: attempt > 1 ? undefined : 'Outcome Not Yet Confirmed',
          })),
        },
        error: null,
      });
    };
    mountCashier();
    await synchronized();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Mutable Alias/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send Out' }));
    await screen.findByRole('dialog', { name: /Send Out/ });
    fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), {
      target: { value: '10' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(attempt).toBe(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(attempt).toBe(2));

    const batches = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer');
    expect(batches).toHaveLength(2);
    const [first, second] = batches.map(
      (call) => (call.args.p_items as Array<{ reason: string; op_id: string }>)[0]
    );
    expect(first.reason).toBe('Cashier Send Out');
    expect(first.reason).not.toContain('Mutable Alias');
    expect(first.reason).not.toContain(String(batches[0].args.p_batch_id));
    expect(first.reason).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(second.reason).toBe(first.reason);
    expect(first.op_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(second.op_id).toBe(first.op_id);
    expect(batches[1].args.p_batch_id).toBe(batches[0].args.p_batch_id);
    expect(TRADE).toContain("const CASHIER_SEND_OUT_REASON = 'Cashier Send Out';");
    expect(TRADE).toContain('reason: CASHIER_SEND_OUT_REASON,');
  });
});

describe('P-16: money on the page is summed in cents', () => {
  it('sumChips never carries binary drift', () => {
    expect(sumChips([0.1, 0.2])).toBe(0.3);
    expect(sumChips([100.1, 200.2, -300.3])).toBe(0);
    expect(sumChips([Number.NaN, 5])).toBe(5);
    expect(TRADE).toContain('sumChips(recipients.map((r) => r.chipBalance))');
    expect(TRADE).toContain('sumChips(picked.map((r) => r.chipBalance))');
    expect(TRADE).toContain('sumChips(downline.filter((r) => r.isMine).map((r) => r.chipBalance))');
    expect(TRADE).not.toMatch(/reduce\(\(sum, r\) => sum \+/);
  });

  // The Transaction History's In / Out / Net now come from the server over the
  // whole filtered book (fn_cashier_history_summary sums in numeric, exact to
  // the cent), not from the rows on screen (Dan 2026-10-24, "true totals").
  it('computes the ledger net in cents so cancelling legs read +0, never -0', () => {
    expect(TRADE).toContain("supabase.rpc('fn_cashier_history_summary'");
    expect(TRADE).not.toContain("sumChips(amountsIn('in'))");
    // The net is the RPC's exact text since 2026-11-14; its sign is read from
    // the digits, and historyTotalAmount drops the sign of any zero, so a
    // cancelled pair still reads +0.00, never -0.00.
    expect(TRADE).toContain("!totalIsNegative(wallet.net) ? '+' : '-'");
    expect(TRADE).toContain("`${digits.negative ? '-' : ''}${digits.whole}");
    expect(figureDigits('-0.00')).toEqual({ negative: false, whole: '0', fraction: '' });
    const incoming = sumChips([100.1, 200.2]);
    const outgoing = sumChips([300.3]);
    const net = (Math.round(incoming * 100) - Math.round(outgoing * 100)) / 100;
    expect(net >= 0 ? '+' : '-').toBe('+');
    expect(Object.is(net, -0)).toBe(false);
  });
});

describe('P-17: the Chip Requests badge keeps the exact head count', () => {
  it('does not lower a head count of 140 to the 100-row page', async () => {
    state.pendingHead = 140;
    state.chipRequests = Array.from({ length: 100 }, (_, index) => ({
      id: `req-${index}`,
      requester_id: PLAYER_IDS[index % PLAYER_IDS.length],
      approver_id: USER_ID,
      amount: 10,
      note: null,
      status: 'pending',
      created_at: '2026-10-09T00:00:00Z',
    }));
    mountCashier();
    await synchronized();
    const tab = screen.getByRole('tab', { name: /Chip Requests/ });
    await waitFor(() => expect(tab).toHaveTextContent('140'));
    fireEvent.click(tab);
    await waitFor(() => expect(screen.getAllByText('Approve')).toHaveLength(100));
    expect(tab).toHaveTextContent('140');
    expect(screen.getAllByText('140 Waiting').length).toBeGreaterThan(0);
    expect(screen.queryByText('100 Waiting')).not.toBeInTheDocument();
  });

  it('a short page is the whole queue and corrects the badge', async () => {
    state.pendingHead = 3;
    state.chipRequests = [
      {
        id: 'req-1',
        requester_id: PLAYER_IDS[0],
        approver_id: USER_ID,
        amount: 10,
        note: null,
        status: 'pending',
        created_at: '2026-10-09T00:00:00Z',
      },
    ];
    mountCashier();
    await synchronized();
    const tab = screen.getByRole('tab', { name: /Chip Requests/ });
    await waitFor(() => expect(tab).toHaveTextContent('3'));
    fireEvent.click(tab);
    await waitFor(() => expect(screen.getAllByText('Approve')).toHaveLength(1));
    await waitFor(() => expect(tab).toHaveTextContent('1'));
  });
});

describe('Cashier never reloads its working roster on background balance events', () => {
  it('keeps the working roster after Approve and unrelated balance events', async () => {
    state.chipRequests = [
      {
        id: 'req-1',
        requester_id: PLAYER_IDS[0],
        approver_id: USER_ID,
        amount: 10,
        note: null,
        status: 'pending',
        created_at: '2026-10-09T00:00:00Z',
      },
    ];
    state.pendingHead = 1;
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('tab', { name: /Chip Requests/ }));
    const approve = await screen.findByRole('button', { name: 'Approve' });
    const rosterReads = () =>
      state.rpcCalls.filter((call) => call.name === 'fn_club_cashier_members_page_v3').length;
    const before = rosterReads();
    fireEvent.click(approve);
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('Request Approved'));
    await waitFor(() => expect(rosterReads()).toBe(before));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(rosterReads()).toBe(before);

    const respond = TRADE.slice(
      TRADE.indexOf('const respondToRequest ='),
      TRADE.indexOf('const askForChips =')
    );
    // A call statement, not the comment that explains its absence.
    expect(respond).not.toMatch(/^\s*loadClub\(\);/m);
    const modal = TRADE.slice(
      TRADE.indexOf('<WalletCashierModal'),
      TRADE.indexOf('{/* Amount modal */}')
    );
    expect(modal).not.toMatch(/^\s*loadClub\(\);/m);
  });
});

describe('P-04, P-12, P-15, L-03: the Trade page is reachable and truthful', () => {
  it('offers the decimal keypad on every two-decimal amount input', async () => {
    mountCashier();
    await synchronized();
    await openSendOut('1', 1);
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    expect(amount).toHaveAttribute('inputmode', 'decimal');
    expect(amount).toHaveAttribute('type', 'text');
    for (const tag of TRADE.match(/<input[^>]*type="number"[^>]*>/gs) ?? []) {
      expect(tag).toContain('inputMode="decimal"');
      expect(tag).toContain('step="0.01"');
    }
  });

  it("points the switcher's aria-controls at the listbox and prints its label in Title Case", async () => {
    const directory = deferred<void>();
    vi.mocked(UnionService.getOwnedUnions).mockImplementationOnce(async () => {
      await directory.promise;
      throw new Error('Roster directory unavailable');
    });
    mountCashier();
    await synchronized();
    const trigger = screen.getByRole('button', { name: /Open Another Club Cashier/ });
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
    expect(trigger).not.toHaveAttribute('aria-controls');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('listbox', { name: 'Club Cashiers' })).toBeNull();
    expect(trigger).not.toHaveAttribute('aria-controls');
    await act(async () => directory.resolve());
    const failure = await screen.findByText('Could Not Load Your Club Cashiers.');
    expect(trigger).not.toHaveAttribute('aria-controls');
    fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }));
    const listbox = await screen.findByRole('listbox', { name: 'Club Cashiers' });
    expect(listbox.id).toBe(trigger.getAttribute('aria-controls'));
    expect(screen.getByText('Open Cashier For')).toBeInTheDocument();
    expect(TRADE).not.toContain('OPEN CASHIER FOR');
    fireEvent.click(trigger);
    expect(trigger).not.toHaveAttribute('aria-controls');
  });

  it('names the document', async () => {
    mountCashier();
    await synchronized();
    expect(document.title).toBe('Cashier | Smarter Poker');
    expect(read('src/pages/CashierStatementsPage.tsx')).toContain(
      "document.title = 'Cashier Statement | Smarter Poker';"
    );
  });
});

describe('P-11, P-15, P-24: the player wallet', () => {
  it('keeps both cent digits on a chip plate and prints whole chips whole', () => {
    render(
      <WalletPlate type="PLAYER" available={12.3} locked={0} total={12.3} totalOfAll={12.3} />
    );
    expect(
      screen.getByLabelText('Player Wallet: 12.30 Available, 0 Locked, 12.30 Total')
    ).toBeInTheDocument();
    expect(screen.getAllByText('12.30').length).toBeGreaterThan(0);
    expect(WALLET).toContain('maximumFractionDigits: 2');
  });

  it('claims only the ledger state it actually read, in Title Case', () => {
    expect(WALLET).not.toContain('WALLET LEDGER // SYNCHRONIZED');
    expect(WALLET).toContain("synced: { status: 'Wallet Ledger // Synced', ink: 'green' }");
    expect(WALLET).toContain(
      "unavailable: { status: 'Wallet Ledger // Unavailable', ink: 'gold' }"
    );
    expect(WALLET).toContain("offline: { status: 'Wallet Ledger // Offline', ink: 'red' }");
    // The Cashier dock's own line prints it (Dan 2026-10-16, the wallet desk).
    expect(WALLET).toContain("{LEDGER_STATUS[ledgerState].status.replace(' // ', ' ')}");
    expect(WALLET).toContain(
      "const ledgerState: LedgerReadState | 'offline' = isOnline ? ledgerRead : 'offline';"
    );
    // Every read the page starts is the wrapped one, so its outcome is seen.
    expect(WALLET).toContain('loadBalances: storeLoadBalances,');
    expect(WALLET).toContain('await storeLoadBalances(userId, opts);');
    expect(WALLET.match(/\bstoreLoadBalances\(/g)).toHaveLength(1);
    expect(WALLET).toContain(
      "setLedgerRead(held && (advanced || servedFromCache) ? 'synced' : 'unavailable');"
    );
  });

  it('gives every wallet word control the 44px thumb target', () => {
    const css = read('src/pages/PlayerWalletPage.css');
    expect(css).toMatch(/\.vault-btn\.small \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.wallet-plate__cta \{[^}]*min-height: 44px/);
    expect(css).not.toMatch(/\.vault-btn\.small \{[^}]*min-height: 34px/);
    expect(css).not.toMatch(/\.wallet-plate__cta \{[^}]*min-height: 40px/);
  });
});

it('removes the previous club recipients and transfer dialog while the next slug resolves', async () => {
  const resolution = deferred<string>();
  mountCashier();
  await synchronized();
  await openSendOut('25', 1);
  state.resolveClub = (id) => (id === 'resolving-club' ? resolution.promise : Promise.resolve(id));
  fireEvent.click(screen.getByRole('button', { name: 'Switch Unresolved Club' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: /Send Out/ })).not.toBeInTheDocument()
  );
  expect(screen.queryByRole('checkbox', { name: /Player 1/ })).not.toBeInTheDocument();
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
  await act(async () => resolution.resolve(CLUB_B));
  await synchronized();
});

it('keeps a late uncertain transfer in its original club instead of poisoning the next cashier', async () => {
  const batch = deferred<unknown>();
  state.batch = () => batch.promise;
  mountCashier();
  await synchronized();
  await openSendOut('25', 1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Switch Fixture Club' }));
  await synchronized();
  await act(async () => batch.resolve({ data: null, error: { message: 'Connection Lost' } }));
  expect(screen.queryByText(/Nothing Was Sent/)).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Include Player 1' })).toBeEnabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include Player 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send Out', exact: true }));
  expect(await screen.findByRole('dialog', { name: /Send Out/ })).toBeInTheDocument();
});

it('restores the original server envelope after a quota-blocked uncertain send and retries its original keys', async () => {
  const storage = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('Quota Exceeded', 'QuotaExceededError');
  });
  try {
    const priorRpc = vi.mocked(supabase.rpc).getMockImplementation()!;
    vi.mocked(supabase.rpc).mockImplementation((name, args) =>
      name === 'fn_cashier_recovery_receipts'
        ? (Promise.resolve({ data: { operations: [], tickets: [] }, error: null }) as never)
        : priorRpc(name, args)
    );
    state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
    const first = mountCashier();
    await synchronized();
    const dialog = await openSendOut('25', 1);
    const confirm = within(dialog).getByRole('button', { name: 'Confirm' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(
        state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')
      ).toHaveLength(1)
    );
    await screen.findByText('Transfer Recovery Required');
    const original = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!.args;
    expect(durableRows.size).toBe(1);
    expect(localStorage.length).toBe(0);
    first.unmount();
    mountCashier();
    await synchronized();
    fireEvent.click(await screen.findByRole('button', { name: 'Review And Retry' }));
    const retry = await screen.findByRole('dialog', { name: /Send Out/ });
    fireEvent.click(within(retry).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(
        state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')
      ).toHaveLength(2)
    );
    const repeated = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')[1]
      .args;
    expect(repeated.p_batch_id).toBe(original.p_batch_id);
    expect(repeated.p_items).toEqual(original.p_items);
    expect(durableRows.size).toBe(1);
  } finally {
    storage.mockRestore();
  }
});

it('Phase 2: editing an uncertain transfer preserves its original journal and honest outcome', async () => {
  state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(screen.getByText('Transfer Recovery Required')).toBeInTheDocument());
  const journalKeys = Array.from(
    { length: localStorage.length },
    (_, i) => localStorage.key(i)!
  ).filter((key) => key.includes('cashier-transfer-recovery'));
  expect(journalKeys).toHaveLength(1);
  const original = localStorage.getItem(journalKeys[0]);
  expect(toastMocks.error.mock.calls.flat().join(' ')).not.toContain('Nothing Was Sent');
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), {
    target: { value: '11' },
  });
  await waitFor(() => expect(localStorage.getItem(journalKeys[0])).toBe(original));
  expect(screen.getByText('Transfer Recovery Required')).toBeInTheDocument();
});

it('Phase 2: withdrawing operator role refreshes an open cashier and prevents a fresh batch', async () => {
  mountCashier();
  await synchronized();
  await openSendOut('10', 1);
  await act(async () =>
    bus.emit('MEMBER_ROLE_CHANGED', { clubId: CLUB_A, userId: USER_ID, newRole: 'player' })
  );
  await waitFor(() =>
    expect(screen.queryByRole('checkbox', { name: /Player 1/ })).not.toBeInTheDocument()
  );
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
});

it.each(['self-send', 'bank-claim'] as const)(
  'does not submit a %s after authority changes during its durable reservation',
  async (action) => {
    if (action === 'self-send')
      state.roster = [{ ...player(0, 75, 'Original Owner'), user_id: USER_ID, role: 'owner' }];
    const original = vi.mocked(supabase.rpc).getMockImplementation()!;
    let release: (() => void) | undefined;
    let held: Promise<unknown> | undefined;
    vi.mocked(supabase.rpc).mockImplementation(((name: string, args?: unknown) => {
      const result = original(name, args as never);
      if (name !== 'fn_cashier_browser_recovery_reserve') return result;
      held = Promise.resolve(result).then(
        (answer) =>
          new Promise((resolve) => {
            release = () => resolve(answer);
          })
      );
      return held;
    }) as never);
    mountCashier();
    await synchronized();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: action === 'self-send' ? 'Include Original Owner' : 'Include Player 1',
        exact: true,
      })
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: action === 'self-send' ? 'Send Out' : 'Claim Back',
        exact: true,
      })
    );
    const dialog = await screen.findByRole('dialog', {
      name: action === 'self-send' ? 'Send Out' : 'Claim Back',
      exact: true,
    });
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: action === 'self-send' ? 'Amount' : 'Claim Back Amount',
        exact: true,
      }),
      { target: { value: '10' } }
    );
    if (action === 'self-send')
      fireEvent.change(within(dialog).getByRole('combobox', { name: 'Send From' }), {
        target: { value: 'club_bank' },
      });
    const confirm = within(dialog).getByRole('button', {
      name: action === 'self-send' ? 'Confirm' : 'Claim Back',
      exact: true,
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    await act(async () => {
      state.myRole = 'player';
      bus.emit('MEMBER_ROLE_CHANGED', { clubId: CLUB_A, userId: USER_ID, newRole: 'player' });
      release!();
      await held;
    });
    expect(
      state.rpcCalls.some(
        (call) =>
          call.name ===
          (action === 'self-send' ? 'fn_club_bank_send' : 'fn_owner_wallet_claim_back')
      )
    ).toBe(false);
    expect(durableRows.size).toBe(1);
  }
);

it('Phase 2: a balance-only realtime update leaves the open transfer authorized', async () => {
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 1);
  const hook = vi
    .mocked(useMasterBusChannel)
    .mock.calls.map(([options]) => options)
    .findLast((options) => options.channelName?.startsWith('cashier-member-authority:'))!;
  await act(async () =>
    hook.onPayload?.({
      eventType: 'UPDATE',
      new: {
        club_id: CLUB_A,
        role: 'owner',
        status: 'active',
        chip_balance: 490,
      },
      old: {},
    } as never)
  );
  expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeEnabled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')).toHaveLength(
      1
    )
  );
});

it('Phase 2: a partial recovery skips an already committed removed recipient and preserves the remaining original key and destination', async () => {
  const firstId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const secondId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  const submissionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  expect(
    writeCashierTransferRecovery({
      version: 1,
      userId: USER_ID,
      clubId: CLUB_A,
      kind: 'send',
      amount: 10,
      targetIds: PLAYER_IDS.slice(0, 2),
      failures: PLAYER_IDS.slice(0, 2).map((userId) => ({
        userId,
        name: 'Original Recipient',
        message: 'Unknown',
      })),
      submissionId,
      opIds: { [PLAYER_IDS[0]]: firstId, [PLAYER_IDS[1]]: secondId },
      destinations: { [PLAYER_IDS[0]]: 'player_wallet', [PLAYER_IDS[1]]: 'agent_wallet' },
      ticketNote: 'Cashier Ticket',
      createdAt: Date.now(),
    })
  ).toBe(true);
  state.roster = [player(1, 100)]; // Today the remaining player has a different role.
  mountCashier();
  await synchronized();
  const priorRpc = vi.mocked(supabase.rpc).getMockImplementation()!;
  vi.mocked(supabase.rpc).mockImplementation((name, args) =>
    name === 'fn_cashier_recovery_receipts'
      ? (Promise.resolve({
          data: {
            operations: [{ operation_id: firstId, receipt: { success: true } }],
            tickets: [],
          },
          error: null,
        }) as never)
      : priorRpc(name, args)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review And Retry' }));
  const dialog = await screen.findByRole('dialog', { name: /Send Out/ });
  expect(readCashierTransferRecovery(USER_ID, CLUB_A)?.targetIds).toEqual(PLAYER_IDS.slice(0, 2));
  // The simplified dialog names only where the chips come from; the original
  // destination is proved below on the replayed item itself.
  expect(
    within(dialog).getByRole('region', { name: 'From Your Agent Wallet' })
  ).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')).toHaveLength(
      1
    )
  );
  expect(
    state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')?.args.p_items
  ).toEqual([
    expect.objectContaining({
      user_id: PLAYER_IDS[1],
      amount: 10,
      destination: 'agent_wallet',
      op_id: secondId,
    }),
  ]);
});

it('wires the real Trade reconcile action through refreshed authority into the validated accounting RPC', async () => {
  mountCashier();
  await synchronized();
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_conservation_report')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Reconcile Now' }));
  const report = await screen.findByRole('region', { name: 'Accounting Report' });
  expect(within(report).getByRole('status')).toHaveTextContent('Coverage Incomplete');
  expect(state.rpcCalls.filter((call) => call.name === 'fn_cashier_conservation_report')).toEqual([
    { name: 'fn_cashier_conservation_report', args: { p_club_id: CLUB_A } },
  ]);
  expect(toastMocks.success).not.toHaveBeenCalledWith('Cashier Balances Reconciled');
});

it('Phase 4: clears search and filters, retains focus, and prunes hidden selections', async () => {
  state.roster = [
    player(0, 120, 'First Player'),
    { ...player(1, 240, 'Second Agent'), role: 'agent', role_rank: 3 },
  ];
  mountCashier();
  await synchronized();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include First Player' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter Roster By Role' }), {
    target: { value: 'agent' },
  });
  expect(screen.queryByRole('link', { name: 'Manage First Player' })).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Send Out', exact: true })).toBeDisabled()
  );
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'no-match' } });
  fireEvent.click(screen.getByRole('button', { name: 'Clear Search' }));
  expect(screen.getByRole('searchbox')).toHaveFocus();
  expect(screen.getByRole('combobox', { name: 'Filter Roster By Role' })).toHaveValue('agent');
  fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
  expect(screen.getByRole('link', { name: 'Manage First Player' })).toBeInTheDocument();
  expect(screen.getByRole('searchbox')).toHaveFocus();
});
it('Phase 4: shows the selected identity, separate player balance and actual send destination', async () => {
  state.roster = [{ ...player(0, 120, 'First Agent'), role: 'agent', role_rank: 3 }];
  mountCashier();
  await synchronized();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include First Agent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send Out', exact: true }));
  const dialog = await screen.findByRole('dialog', { name: 'Send Out' });
  // Dan 2026-10-15: a large name, the player number, a large balance and the
  // sender's own balance, and no paragraph of words.
  const card = within(dialog).getByRole('region', { name: 'Selected Player' });
  expect(card).toHaveTextContent('First Agent');
  await waitFor(() => expect(card).toHaveTextContent('340'));
  // Dan 2026-10-17: no extra balance strip between the player frame and the
  // funding frame; each frame prints its balance once and the selector
  // options carry the rest.
  expect(
    within(dialog).queryByRole('region', { name: 'Selected Player Wallet Balances' })
  ).toBeNull();
  expect(dialog.textContent?.match(/340\.00/g)?.length ?? 0).toBeLessThanOrEqual(2);
  expect(within(card).getByRole('option', { name: 'Agent Wallet: 340.00' })).toBeInTheDocument();
  expect(within(card).getByRole('option', { name: 'Player Wallet: 120.00' })).toBeInTheDocument();
  expect(
    within(card).getByRole('combobox', { name: 'Recipient Wallet For First Agent' })
  ).toHaveValue('agent_wallet');
  // The one native control is a direct child of the frame, allowing its
  // transparent hit area to cover the avatar, identity and balance together.
  const selector = within(card).getByRole('combobox');
  expect(selector.parentElement).toBe(card);
  selector.focus();
  expect(selector).toHaveFocus();
  const face = card.cloneNode(true) as HTMLElement;
  face.querySelector('select')!.remove();
  expect(face.textContent).toContain('Agent Wallet');
  expect(face.textContent?.match(/340\.00/g)).toHaveLength(1);
  expect(card).not.toHaveTextContent('Sending To');
  expect(within(card).getByRole('option', { name: 'Promo Wallet: 80.00' })).toBeInTheDocument();
  fireEvent.change(within(card).getByRole('combobox'), { target: { value: 'player_wallet' } });
  expect(within(card).getByRole('option', { name: 'Player Wallet: 120.00' })).toBeInTheDocument();
  const changedFace = card.cloneNode(true) as HTMLElement;
  changedFace.querySelector('select')!.remove();
  expect(changedFace.textContent).toContain('Player Wallet');
  expect(changedFace.textContent?.match(/120\.00/g)).toHaveLength(1);
  expect(within(dialog).getByRole('region', { name: 'From Your Agent Wallet' })).toHaveTextContent(
    '500'
  );
  const funding = within(dialog).getByRole('region', { name: 'From Your Agent Wallet' });
  const source = within(funding).getByRole('combobox', { name: 'Send From' });
  expect(source.parentElement).toBe(funding);
  const fundingFace = funding.cloneNode(true) as HTMLElement;
  fundingFace.querySelector('select')!.remove();
  expect(fundingFace.textContent).toContain('From Your Agent Wallet');
  expect(fundingFace.textContent?.match(/500\.00/g)).toHaveLength(1);
  expect(
    within(source).getByRole('option', { name: 'From Your Agent Wallet: 500.00' })
  ).toBeInTheDocument();
  expect(dialog).not.toHaveTextContent('Amount Per Player');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket' }));
  expect(within(dialog).getByRole('region', { name: 'From Your Player Wallet' })).toHaveTextContent(
    '250'
  );
  expect(within(dialog).getByRole('combobox', { name: 'Ticket Value' })).toBeInTheDocument();
  expect(within(dialog).getByRole('option', { name: '40 Ticket', exact: true })).toHaveValue('40');
});
it('Phase 4: places the working roster before the read-only reconciliation report', async () => {
  mountCashier();
  await synchronized();
  const roster = screen.getByRole('tabpanel', { name: 'Trade' });
  const report = screen.getByRole('region', { name: 'Reconciliation Console' });
  expect(roster.compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('sends exact individual amounts and resets the cashier after confirmation', async () => {
  state.roster = [player(0, 75), player(1, 50)];
  state.agentWallet = 0.3;
  state.batch = async (args) => ({
    data: {
      success: true,
      results: (args.p_items as Array<{ user_id: string }>).map((item, index) => ({
        user_id: item.user_id,
        success: true,
        transaction_id: `receipt-${index}`,
      })),
    },
    error: null,
  });
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('0.10', 2);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' }), {
    target: { value: '0.20' },
  });
  expect(within(dialog).getByText(/Total: 0.30/)).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Send Out' })).toBeNull());
  expect(screen.queryByRole('region', { name: 'Batch Transfer Receipt' })).toBeNull();
  expect(
    screen
      .getAllByRole('checkbox', { name: /^Include / })
      .every((box) => !(box as HTMLInputElement).checked)
  ).toBe(true);
  expect(toastMocks.success).toHaveBeenCalledWith(
    expect.stringContaining('Sent 0.30 Total'),
    undefined,
    undefined,
    expect.stringContaining('receipt-0')
  );
  expect(
    state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')?.args.p_items
  ).toEqual([
    expect.objectContaining({ user_id: PLAYER_IDS[0], amount: 0.1 }),
    expect.objectContaining({ user_id: PLAYER_IDS[1], amount: 0.2 }),
  ]);
});

it('Phase 5: rejects an invalid individual amount before sending any recipient', async () => {
  state.roster = [player(0, 75), player(1, 50)];
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 2);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' }), {
    target: { value: '10.005' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
  expect(toastMocks.error).toHaveBeenCalledWith(
    'Enter The Amount As Digits, With Up To Two Decimals'
  );
  expect(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' })).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  expect(within(dialog).getByRole('status')).toHaveTextContent(
    'Amount For Player 2: Enter The Amount As Digits'
  );
});

it('Phase 5: preserves individual amounts and original retry keys after lost responses and a reload', async () => {
  state.roster = [player(0, 75), player(1, 50)];
  state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
  const mounted = mountCashier();
  await synchronized();
  let dialog = await openSendOut('10', 2);
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' }), {
    target: { value: '21.05' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await screen.findByRole('region', { name: 'Batch Transfer Receipt' });
  expect(screen.getByRole('region', { name: 'Batch Transfer Receipt' })).toHaveTextContent(
    'Outcome Needs Verification'
  );
  expect(screen.queryByText(/Did Not Go Through/)).toBeNull();
  const first = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
  const saved = readCashierTransferRecovery(USER_ID, CLUB_A)!;
  expect(saved.targetAmounts).toEqual({ [PLAYER_IDS[0]]: 10, [PLAYER_IDS[1]]: 21.05 });
  mounted.unmount();
  mountCashier();
  await synchronized();
  const priorRpc = vi.mocked(supabase.rpc).getMockImplementation()!;
  vi.mocked(supabase.rpc).mockImplementation((name, args) =>
    name === 'fn_cashier_recovery_receipts'
      ? (Promise.resolve({ data: { operations: [], tickets: [] }, error: null }) as never)
      : priorRpc(name, args)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review And Retry' }));
  dialog = await screen.findByRole('dialog', { name: /Send Out/ });
  expect(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' })).toHaveValue('21.05');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')).toHaveLength(
      2
    )
  );
  const retry = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')[1];
  expect(retry.args.p_items).toEqual(first.args.p_items);
  expect(retry.args.p_batch_id).toBe(first.args.p_batch_id);
});

it('Phase 5: reports partial refusals separately from duplicate or missing acknowledgements', async () => {
  state.roster = [player(0, 75), player(1, 50), player(2, 25)];
  state.batch = async () => ({
    data: {
      success: true,
      results: [
        { user_id: PLAYER_IDS[0], success: true, transaction_id: 'real-receipt' },
        { user_id: PLAYER_IDS[1], success: false, error: 'Recipient Changed' },
        { user_id: PLAYER_IDS[2], success: true },
        { user_id: PLAYER_IDS[2], success: true },
      ],
    },
    error: null,
  });
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 3);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  const receipt = await screen.findByRole('region', { name: 'Batch Transfer Receipt' });
  expect(receipt).toHaveTextContent('Confirmed Total: 10 Chips');
  expect(receipt).toHaveTextContent('Refused');
  expect(receipt).toHaveTextContent('Outcome Needs Verification');
  // The refusal is definitive and is not journaled; only the unknown outcome is.
  expect(readCashierTransferRecovery(USER_ID, CLUB_A)?.failures).toEqual([
    expect.objectContaining({ userId: PLAYER_IDS[2] }),
  ]);
});

it('Phase 5: amounts cannot change while a batch acknowledgement is pending', async () => {
  state.roster = [player(0, 75), player(1, 50)];
  const pending = deferred<unknown>();
  state.batch = () => pending.promise;
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 2);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  for (const input of within(dialog).getAllByRole('textbox')) expect(input).toBeDisabled();
  await act(async () => pending.resolve({ data: null, error: { message: 'Connection Lost' } }));
});

it('Phase 5: a mismatched batch acknowledgement never confirms money movement', async () => {
  state.batch = async () => ({
    data: { success: true, batch_id: CLUB_B, results: [{ user_id: PLAYER_IDS[0], success: true }] },
    error: null,
  });
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  const receipt = await screen.findByRole('region', { name: 'Batch Transfer Receipt' });
  expect(receipt).toHaveTextContent('Confirmed Total: 0 Chips');
  expect(receipt).toHaveTextContent('Outcome Needs Verification');
  expect(readCashierTransferRecovery(USER_ID, CLUB_A)).not.toBeNull();
});

it('Phase 5: value ticket keys include the denomination and survive a reload', async () => {
  state.roster = [player(0, 75), player(1, 50)];
  state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
  const mounted = mountCashier();
  await synchronized();
  let dialog = await openSendOut('10', 2);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket' }));
  await chooseTournament(dialog);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await screen.findByRole('region', { name: 'Batch Transfer Receipt' });
  const first = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
  expect(first.args.p_kind).toBe('ticket');
  expect(first.args.p_items).toEqual([
    expect.objectContaining({
      user_id: PLAYER_IDS[0],
      amount: 10,
      idempotency_key: expect.stringContaining(':10'),
    }),
    expect.objectContaining({
      user_id: PLAYER_IDS[1],
      amount: 10,
      idempotency_key: expect.stringContaining(':10'),
    }),
  ]);
  expect(readCashierTransferRecoveries(USER_ID, CLUB_A)[0].tournamentId).toBeUndefined();
  mounted.unmount();
  mountCashier();
  await synchronized();
  const priorRpc = vi.mocked(supabase.rpc).getMockImplementation()!;
  vi.mocked(supabase.rpc).mockImplementation((name, args) =>
    name === 'fn_cashier_recovery_receipts'
      ? (Promise.resolve({ data: { operations: [], tickets: [] }, error: null }) as never)
      : priorRpc(name, args)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review And Retry' }));
  dialog = await screen.findByRole('dialog', { name: /Send Ticket/ });
  const lookup = vi
    .mocked(supabase.rpc)
    .mock.calls.find(([name]) => name === 'fn_cashier_recovery_receipts')!;
  expect(lookup[1]?.p_ticket_keys).toEqual(
    (first.args.p_items as Array<{ idempotency_key: string }>).map((item) => item.idempotency_key)
  );
  await within(dialog).findByRole('option', { name: /10 Ticket/ });
  await waitFor(() =>
    expect(within(dialog).getByRole('combobox', { name: 'Ticket Value' })).toHaveValue('10')
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')).toHaveLength(
      2
    )
  );
  expect(
    state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')[1].args
  ).toEqual(first.args);
});

it('Phase 5: confirmed removed recipients retain their own amount while only the original pending intent retries', async () => {
  const submissionId = '55555555-5555-4555-8555-555555555555';
  const keys = {
    [PLAYER_IDS[0]]: '66666666-6666-4666-8666-666666666661',
    [PLAYER_IDS[1]]: '66666666-6666-4666-8666-666666666662',
  };
  state.roster = [player(1, 50)];
  writeCashierTransferRecovery({
    version: 1,
    userId: USER_ID,
    clubId: CLUB_A,
    kind: 'send',
    amount: 10,
    targetAmounts: { [PLAYER_IDS[0]]: 10, [PLAYER_IDS[1]]: 21.05 },
    targetIds: PLAYER_IDS.slice(0, 2),
    failures: PLAYER_IDS.slice(0, 2).map((userId) => ({
      userId,
      name: 'Original Recipient',
      message: 'Unknown',
    })),
    submissionId,
    opIds: keys,
    destinations: { [PLAYER_IDS[0]]: 'player_wallet', [PLAYER_IDS[1]]: 'player_wallet' },
    createdAt: Date.now(),
  });
  state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
  mountCashier();
  await synchronized();
  const priorRpc = vi.mocked(supabase.rpc).getMockImplementation()!;
  vi.mocked(supabase.rpc).mockImplementation((name, args) =>
    name === 'fn_cashier_recovery_receipts'
      ? (Promise.resolve({
          data: {
            operations: [{ operation_id: keys[PLAYER_IDS[0]], receipt: { success: true } }],
            tickets: [],
          },
          error: null,
        }) as never)
      : priorRpc(name, args)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review And Retry' }));
  const dialog = await screen.findByRole('dialog', { name: /Send Out/ });
  expect(within(dialog).getByText(/Total: 21.05/)).toBeInTheDocument();
  expect(within(dialog).getByRole('textbox', { name: 'Amount' })).toHaveValue('21.05');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
  );
  const request = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
  expect(request.args.p_batch_id).toBe(submissionId);
  expect(request.args.p_items).toEqual([
    expect.objectContaining({ user_id: PLAYER_IDS[1], amount: 21.05, op_id: keys[PLAYER_IDS[1]] }),
  ]);
  const receipt = screen.getByRole('region', { name: 'Batch Transfer Receipt' });
  expect(receipt).toHaveTextContent('Confirmed Total: 10 Chips');
  expect(readCashierTransferRecovery(USER_ID, CLUB_A)?.targetAmounts).toEqual({
    [PLAYER_IDS[0]]: 10,
    [PLAYER_IDS[1]]: 21.05,
  });
});

it('Phase 5: editing one individual amount creates a new intent without erasing the old uncertain receipt', async () => {
  state.roster = [player(0, 75), player(1, 50)];
  state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10', 2);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await screen.findByRole('region', { name: 'Batch Transfer Receipt' });
  const first = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' }), {
    target: { value: '21.05' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')).toHaveLength(
      2
    )
  );
  const next = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')[1];
  expect(next.args.p_batch_id).not.toBe(first.args.p_batch_id);
  const recoveries = readCashierTransferRecoveries(USER_ID, CLUB_A);
  expect(recoveries).toHaveLength(2);
  expect(
    recoveries.find((row) => row.submissionId === first.args.p_batch_id)?.targetAmounts
  ).toEqual({ [PLAYER_IDS[0]]: 10, [PLAYER_IDS[1]]: 10 });
  expect(
    recoveries.find((row) => row.submissionId === next.args.p_batch_id)?.targetAmounts
  ).toEqual({ [PLAYER_IDS[0]]: 10, [PLAYER_IDS[1]]: 21.05 });
});

it('Phase 7: associates a single send amount refusal with its field', async () => {
  state.roster = [player(0, 75)];
  mountCashier();
  await synchronized();
  await openSendOut('10.005', 1);
  const field = screen.getByRole('textbox', { name: 'Amount' });
  expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(field).toHaveAccessibleDescription(/Enter The Amount As Digits, With Up To Two Decimals/);
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
  fireEvent.change(field, { target: { value: '0.20' } });
  expect(field).toHaveAttribute('aria-invalid', 'false');
  expect(field).toHaveAccessibleDescription('');
});

it('Phase 7: a ticket requires a valid denomination and sends no event binding', async () => {
  state.roster = [player(0, 75)];
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('10.005', 1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket', exact: true }));
  expect(within(dialog).queryByRole('textbox', { name: 'Amount' })).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeDisabled();
  await chooseTournament(dialog);
  expect(within(dialog).getByText(/Total: 10/)).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeEnabled();
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
});

it('Phase 7: the native player composer traps both Tab directions and returns focus on Escape', async () => {
  state.roster = [player(0, 75)];
  mountCashier();
  await synchronized();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include Player 1', exact: true }));
  const trigger = screen.getByRole('button', { name: 'Send Out', exact: true });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Send Out', exact: true });
  const field = within(dialog).getByRole('textbox', { name: 'Amount' });
  fireEvent.change(field, { target: { value: '10' } });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  expect(document.body.style.overflow).toBe('hidden');
  const controls = dialog.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled)'
  );
  controls[controls.length - 1].focus();
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(document.activeElement).toBe(controls[0]);
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(controls[controls.length - 1]);
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(document.body.style.overflow).not.toBe('hidden');
  expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(false);
});

describe('Simple Cashier Default', () => {
  it('keeps one compact roster, all three actions and the same filter when tools reopen', async () => {
    const { container } = mountCashier();
    await waitFor(() => expect(screen.getByText('Balances Synchronized')).toBeInTheDocument());
    expect(container.querySelector('[data-cashier-mode="simple"]')).not.toBeNull();
    expect(screen.queryByRole('tablist', { name: 'Cashier Actions' })).toBeNull();
    for (const name of ['Claim Back', 'Send Ticket', 'Send Out']) {
      expect(screen.getByRole('button', { name, exact: true })).toBeInTheDocument();
    }
    expect(screen.getByPlaceholderText('Search Name Or ID Number')).toBeInTheDocument();
    expect(screen.getByText('ID: P-1').parentElement?.querySelector('img')).not.toBeNull();
    expect(
      within(screen.getByRole('link', { name: 'Manage Player 1' }).parentElement!).getByText(
        '75.00',
        {
          exact: true,
        }
      )
    ).toBeInTheDocument();
    const css = readFileSync('src/pages/CashierTradePage.module.css', 'utf8');
    expect(css).toContain(
      ".page.simple[data-cashier-tools='closed'] .glass .rowSub:not(.simpleId)"
    );
    expect(css).not.toContain('.page.simple .rowSub:not(.simpleId)');
    expect(screen.queryByRole('button', { name: /^(Simple|Advanced)$/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Requests, Tickets And Tools/ })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    fireEvent.click(screen.getByRole('button', { name: /^Requests, Tickets And Tools/ }));
    expect(screen.getByRole('tablist', { name: 'Cashier Actions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconcile Now' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: /Role/ }), {
      target: { value: 'player' },
    });
    expect(screen.getByRole('combobox', { name: /Role/ })).toHaveValue('player');
    fireEvent.click(screen.getByRole('button', { name: /^Requests, Tickets And Tools/ }));
    expect(container.querySelector('[data-cashier-mode="simple"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Requests, Tickets And Tools/ }));
    expect(screen.getByRole('combobox', { name: /Role/ })).toHaveValue('player');
  });
});

describe('Simple And Advanced Action Recovery Audit', () => {
  const recentSend = {
    transaction_id: '77777777-7777-4777-8777-777777777777',
    to_user_id: PLAYER_IDS[0],
    to_name: 'Recent Recipient',
    amount: 40,
    claimed_back: 0,
    remaining: 40,
    destination: 'player_wallet',
    seconds_left: 500,
  };

  it('names the actual Promo Wallet on a reversible Agent Wallet send', async () => {
    state.myRole = 'agent';
    state.reversible = async () => ({
      data: [{ ...recentSend, destination: 'promo_wallet' }],
      error: null,
    });
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
    await within(dialog).findByText('Recent Recipient');
    expect(dialog).toHaveTextContent('Promo Wallet');
  });

  it('reports a rejected Claim Back read and allows a successful Retry', async () => {
    state.reversible = async () => {
      throw new Error('Transport Rejected');
    };
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could Not Read Your Recent Sends.'
    );
    expect(within(dialog).queryByText('Reading Your Recent Sends...')).toBeNull();
    state.reversible = async () => ({ data: [recentSend], error: null });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByText('Recent Recipient')).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('hides the previous Claim Back rows until a same-club reread completes', async () => {
    state.myRole = 'agent';
    state.reversible = async () => ({ data: [recentSend], error: null });
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    let dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
    await within(dialog).findByText('Recent Recipient');
    fireEvent.keyDown(document, { key: 'Escape' });
    const reread = deferred<unknown>();
    state.reversible = () => reread.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
    expect(within(dialog).getByText('Reading Your Recent Sends...')).toBeInTheDocument();
    expect(within(dialog).queryByText('Recent Recipient')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Claim Back', exact: true })).toBeNull();
    await act(async () => reread.resolve({ data: [], error: null }));
    expect(
      await within(dialog).findByText(/Nothing Is Still Inside Its Ten Minute Window/)
    ).toBeInTheDocument();
  });

  it.each([
    ['send', false],
    ['send', true],
    ['ticket', false],
    ['ticket', true],
  ] as const)(
    'keeps an unresolved %s journal when the other action is submitted in Advanced=%s',
    async (firstKind, advanced) => {
      state.batch = async () => ({ data: null, error: { message: 'Connection Lost' } });
      mountCashier();
      await waitFor(() => expect(screen.getByText('Balances Synchronized')).toBeInTheDocument());
      if (advanced)
        fireEvent.click(screen.getByRole('button', { name: /^Requests, Tickets And Tools/ }));
      let dialog = await openSendOut('10', 1);
      if (firstKind === 'ticket') {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket', exact: true }));
        await chooseTournament(dialog);
      }
      fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm', exact: true }));
      await screen.findByRole('region', { name: 'Batch Transfer Receipt' });
      const original = readCashierTransferRecoveries(USER_ID, CLUB_A)[0];
      expect(original.kind).toBe(firstKind);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel', exact: true }));
      const nextKind = firstKind === 'send' ? 'ticket' : 'send';
      fireEvent.click(
        screen.getByRole('button', {
          name: nextKind === 'send' ? 'Send Out' : 'Send Ticket',
          exact: true,
        })
      );
      dialog = await screen.findByRole('dialog', {
        name: nextKind === 'send' ? 'Send Out' : 'Send Ticket',
        exact: true,
      });
      if (nextKind === 'ticket') await chooseTournament(dialog);
      state.batch = async (params) => ({
        data: {
          success: true,
          results: (params.p_items as Array<{ user_id: string }>).map((item) => ({
            user_id: item.user_id,
            success: true,
          })),
        },
        error: null,
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm', exact: true }));
      await waitFor(() =>
        expect(
          state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer')
        ).toHaveLength(2)
      );
      const calls = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer');
      expect(calls[1].args.p_kind).toBe(nextKind);
      expect(calls[1].args.p_batch_id).not.toBe(calls[0].args.p_batch_id);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(readCashierTransferRecoveries(USER_ID, CLUB_A)).toEqual([original]);
      expect(screen.getByRole('button', { name: 'Review And Retry' })).toBeInTheDocument();
      expect(toastMocks.error).not.toHaveBeenCalledWith(
        'Cashier Safety Storage Is Unavailable. Free Browser Storage And Try Again'
      );
    }
  );

  it.each([false, true])(
    'claims the original send once in Advanced=%s and retains its key on an uncertain retry',
    async (advanced) => {
      state.reversible = async () => ({ data: [recentSend], error: null });
      mountCashier();
      await waitFor(() => expect(screen.getByText('Balances Synchronized')).toBeInTheDocument());
      if (advanced)
        fireEvent.click(screen.getByRole('button', { name: /^Requests, Tickets And Tools/ }));
      const originalRpc = vi.mocked(supabase.rpc).getMockImplementation()!;
      const firstReply = deferred<unknown>();
      const claimCalls: Array<Record<string, unknown>> = [];
      vi.mocked(supabase.rpc).mockImplementation((name, args) => {
        if (name !== 'fn_club_wallet_claim_back') return originalRpc(name, args);
        claimCalls.push(args as Record<string, unknown>);
        return (
          claimCalls.length === 1
            ? firstReply.promise
            : Promise.resolve({ data: { success: true, amount: 40, replayed: true }, error: null })
        ) as never;
      });
      fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
      const dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
      const claim = await within(dialog).findByRole('button', { name: 'Claim Back', exact: true });
      fireEvent.click(claim);
      fireEvent.click(claim);
      await waitFor(() => expect(claimCalls).toHaveLength(1));
      expect(claimCalls[0]).toEqual(
        expect.objectContaining({
          p_club_id: CLUB_A,
          p_transaction_id: recentSend.transaction_id,
          p_amount: null,
        })
      );
      await act(async () =>
        firstReply.resolve({ data: null, error: { message: 'Connection Lost' } })
      );
      await waitFor(() =>
        expect(
          within(dialog).getByRole('button', { name: 'Claim Back', exact: true })
        ).toBeEnabled()
      );
      fireEvent.click(within(dialog).getByRole('button', { name: 'Claim Back', exact: true }));
      await waitFor(() => expect(claimCalls).toHaveLength(2));
      expect(claimCalls[1]).toEqual(claimCalls[0]);
      await waitFor(() =>
        expect(toastMocks.success).toHaveBeenCalledWith(
          expect.stringContaining('That Claim Had Already Gone Through'),
          undefined,
          undefined,
          expect.any(String)
        )
      );
    }
  );
});

it('the sender chooses a recipient agent player wallet and the batch retains that destination', async () => {
  state.roster = [{ ...player(0, 10, 'Player 1'), role: 'agent' }];
  state.agentWallet = 5000;
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('5', 1);
  fireEvent.change(
    within(dialog).getByRole('combobox', { name: 'Recipient Wallet For Player 1' }),
    {
      target: { value: 'player_wallet' },
    }
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm', exact: true }));
  await waitFor(() =>
    expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
  );
  const batch = state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')!;
  expect(batch.args.p_items).toEqual([
    expect.objectContaining({ user_id: PLAYER_IDS[0], destination: 'player_wallet' }),
  ]);
});

/* Dan 2026-11-13: the roster defaults to each member's LAST TRANSACTION in
   the club ledger (fn_cashier_roster_sort_keys), newest first, and members
   who never transacted fall to the end by balance. Agent Wallet and Player
   Wallet sort High To Low on the first tap and flip on the next. */
it('defaults to last transaction, then sorts by player wallet both ways', async () => {
  state.roster = [player(0, 9000), player(1, 5), player(2, 10)];
  state.lastTransactionAt = {
    [PLAYER_IDS[2]]: '2026-11-13T16:00:00Z',
    [PLAYER_IDS[1]]: '2026-11-12T16:00:00Z',
  };
  mountCashier();
  await synchronized();
  const order = () =>
    screen
      .getAllByRole('checkbox', { name: /^Include Player/ })
      .map((button) => button.getAttribute('aria-label'));
  await waitFor(() =>
    expect(order()).toEqual(['Include Player 3', 'Include Player 2', 'Include Player 1'])
  );
  fireEvent.click(screen.getByRole('button', { name: 'Sort By Player Wallet High To Low' }));
  await waitFor(() =>
    expect(order()).toEqual(['Include Player 1', 'Include Player 3', 'Include Player 2'])
  );
  fireEvent.click(screen.getByRole('button', { name: 'Sort By Player Wallet Low To High' }));
  await waitFor(() =>
    expect(order()).toEqual(['Include Player 2', 'Include Player 3', 'Include Player 1'])
  );
});

it('background balance events and browser wake preserve a typed transfer', async () => {
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('100000', 1);
  const field = within(dialog).getByRole('textbox', { name: 'Amount' });
  expect(field).toHaveValue('100,000');
  const before = state.rpcCalls.filter(
    (call) => call.name === 'fn_club_cashier_members_page_v3'
  ).length;
  act(() => {
    bus.emit('BALANCE_UPDATED', { clubId: CLUB_A });
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(field).toHaveValue('100,000');
  expect(
    state.rpcCalls.filter((call) => call.name === 'fn_club_cashier_members_page_v3')
  ).toHaveLength(before);
  expect(screen.getByRole('dialog', { name: 'Send Out' })).toBe(dialog);
});

it('withholds both personal cashout entries from an admin after the club role resolves', async () => {
  state.myRole = 'admin';
  mountCashier();
  await synchronized();
  const actions = screen.getByRole('group', { name: 'Wallet Actions' });
  expect(within(actions).queryByRole('button', { name: 'Send' })).toBeNull();
  expect(within(actions).queryByRole('button', { name: 'Cash-Out' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Request Cash Out' })).toBeNull();
});

it.each(['player', 'agent', 'owner'])(
  'Simple Cashier opens the amount-based cashout sheet for a %s',
  async (role) => {
    state.myRole = role;
    state.myBalance = 6000;
    mountCashier();
    const entry = await screen.findByRole('button', { name: 'Request Cash Out' });
    await waitFor(() => expect(entry).toHaveTextContent('6,000.00 Chips'));
    fireEvent.click(entry);
    const sheet = await screen.findByRole('dialog', { name: 'Request Cashout' });
    expect(within(sheet).getByText('Balance')).toBeInTheDocument();
    expect(within(sheet).getByText('6,000.00 Chips')).toBeInTheDocument();
    expect(within(sheet).getByRole('textbox', { name: /Amount/i })).toBeInTheDocument();
    const note = within(sheet).getByRole('textbox', { name: 'Note For Agent (Optional)' });
    expect(note).toHaveAttribute('maxlength', '2000');
    fireEvent.change(note, { target: { value: 'Please Review My Request' } });
    expect(note).toHaveValue('Please Review My Request');
    expect(
      within(sheet).getByText(/Chips Will Be Locked Until Your Agent Approves/i)
    ).toBeInTheDocument();
    expect(state.rpcCalls.some((call) => call.name === 'fn_cashout_request_v2')).toBe(false);
  }
);

it.each(['club_bank', 'promo_wallet', 'club_promo_wallet', 'player_wallet'] as const)(
  'Send Out binds selected %s source, balance and recipient promo wallet',
  async (source) => {
    state.roster = [{ ...player(0, 120), role: 'agent' }];
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('5', 1);
    const sourceSelect = within(dialog).getByRole('combobox', { name: 'Send From' });
    expect(sourceSelect).toHaveValue('agent_wallet');
    await waitFor(() =>
      expect(
        within(sourceSelect).getByRole('option', { name: /From The Main Bank: 1,000\.00/ })
      ).toBeInTheDocument()
    );
    fireEvent.change(sourceSelect, { target: { value: source } });
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Recipient Wallet For Player 1' }),
      { target: { value: 'promo_wallet' } }
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm', exact: true }));
    await waitFor(() =>
      expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
    );
    expect(
      state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')?.args.p_items
    ).toEqual([expect.objectContaining({ source, destination: 'promo_wallet', amount: 5 })]);
  }
);
it('Send Out gives an agent only their own sending wallets', async () => {
  state.myRole = 'agent';
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('5', 1);
  const source = within(dialog).getByRole('combobox', { name: 'Send From' });
  expect(within(source).getAllByRole('option')).toHaveLength(3);
  expect(source).toHaveValue('agent_wallet');
  expect(within(source).queryByRole('option', { name: /Main Bank/ })).toBeNull();
});

it('keeps each batch recipient identity, selected wallet and current balance together', async () => {
  state.roster = [0, 1].map((index) => ({ ...player(index, 10), role: 'agent' }));
  mountCashier();
  await synchronized();
  const dialog = await openSendOut('5', 2);
  const cards = within(dialog).getAllByRole('region', { name: 'Selected Player' });
  expect(cards).toHaveLength(2);
  for (let index = 0; index < 2; index++) {
    expect(cards[index]).toHaveTextContent(`Player ${index + 1}`);
    expect(cards[index]).toHaveTextContent(`ID: P-${index + 1}`);
    await waitFor(() =>
      expect(
        within(cards[index]).getByRole('option', { name: 'Agent Wallet: 340.00' })
      ).toBeInTheDocument()
    );
    expect(within(cards[index]).getByRole('combobox')).toHaveValue('agent_wallet');
  }
  fireEvent.change(within(cards[1]).getByRole('combobox'), { target: { value: 'promo_wallet' } });
  expect(within(cards[0]).getByRole('combobox')).toHaveValue('agent_wallet');
  expect(within(cards[1]).getByRole('combobox')).toHaveValue('promo_wallet');
  expect(within(dialog).getByRole('textbox', { name: 'Amount For Player 2' })).toHaveValue('5');
});

it('reports a rolled-back maintenance refusal without retaining an uncertain transfer', async () => {
  state.frozen = true;
  state.batch = async () => ({
    data: {
      success: true,
      results: [
        { user_id: PLAYER_IDS[0], success: false, error: 'Transfer Failed', error_code: 'P0001' },
      ],
    },
    error: null,
  });
  mountCashier();
  await synchronized();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include Player 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send Out', exact: true }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm', exact: true }));
  await waitFor(() =>
    expect(
      screen.getByText('Paused For Maintenance. No Chips Were Moved. Try Again When Play Resumes')
    ).toBeInTheDocument()
  );
  expect(toastMocks.error).toHaveBeenCalledWith(
    '1 Transfers Were Refused. No Chips Were Moved For Those Recipients'
  );
  expect(readCashierTransferRecovery(USER_ID, CLUB_A)).toBeNull();
});

it.each(['agent', 'super_agent', 'sub_agent'])(
  'allows %s to claim their personal wallet without a recent send',
  async (role) => {
    state.myRole = role;
    state.roster = [{ ...player(0, 250, 'My Account'), user_id: USER_ID, role }];
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claim From My Wallets' }));
    await within(dialog).findByRole('button', { name: 'Claim All 250.00' });
    expect(dialog).toHaveTextContent('Any Time');
    const source = within(dialog).getByRole('combobox', { name: 'Claim From' });
    expect(source).toHaveValue('player_wallet');
    const destination = within(dialog).getByRole('combobox', { name: 'Claim Back To' });
    expect(destination).toHaveValue('agent_wallet');
    expect(within(destination).queryByRole('option', { name: 'My Player Wallet' })).toBeNull();
    expect(state.rpcCalls.some((call) => call.name === 'fn_club_wallet_claim_back')).toBe(false);
  }
);

describe('management claims from the selected member wallet', () => {
  it('queues the balance of a claim from the owner’s own wallet into the Club Bank', async () => {
    state.myRole = 'owner';
    state.roster = [{ ...player(0, 5, 'My Account'), user_id: USER_ID, role: 'owner' }];
    const original = vi.mocked(supabase.rpc).getMockImplementation()!;
    vi.mocked(supabase.rpc).mockImplementation((name, args) => {
      if (name !== 'fn_owner_wallet_claim_back') return original(name, args);
      state.rpcCalls.push({ name, args: args as Record<string, unknown> });
      return Promise.resolve({
        data: { success: true, collected_amount: 5, outstanding_amount: 15 },
        error: null,
      }) as never;
    });
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claim From My Wallets' }));
    await within(dialog).findByRole('button', { name: 'Claim All 5.00' });
    const destination = within(dialog).getByRole('combobox', { name: 'Claim Back To' });
    expect(within(destination).queryByRole('option', { name: 'My Player Wallet' })).toBeNull();
    fireEvent.change(destination, { target: { value: 'club_bank' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Claim Back Amount' }), {
      target: { value: '20' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claim Back', exact: true }));
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith(
        'Collected 5 Into Club Bank. 15 Remains Due From Future Available Chips.',
        undefined,
        undefined,
        expect.any(String)
      )
    );
    expect(
      state.rpcCalls.find((call) => call.name === 'fn_owner_wallet_claim_back')?.args
    ).toMatchObject({
      p_from_user_id: USER_ID,
      p_source: 'player_wallet',
      p_destination: 'club_bank',
      p_amount: 20,
    });
  });
  async function openClaim() {
    mountCashier();
    await synchronized();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Player 1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
    return screen.findByRole('dialog', { name: 'Claim Back', exact: true });
  }

  it('opens restricted grant recovery for the selected Trade member and exact source', async () => {
    state.roster = [{ ...player(0, 1.13), role: 'agent' }];
    const original = vi.mocked(supabase.rpc).getMockImplementation()!;
    vi.mocked(supabase.rpc).mockImplementation((name: string, args?: unknown) =>
      name === 'fn_owner_promo_principal_options'
        ? (Promise.resolve({ data: [], error: null }) as never)
        : original(name, args)
    );
    const dialog = await openClaim();
    const select = within(dialog).getByRole('combobox', { name: 'Claim From' });
    fireEvent.change(select, { target: { value: 'agent_wallet' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Return Restricted Promo' }));
    await within(dialog).findByText('No Returnable Promo Grants In This Wallet.');
    expect(supabase.rpc).toHaveBeenCalledWith('fn_owner_promo_principal_options', {
      p_club_id: CLUB_A,
      p_member_id: state.roster[0].user_id,
      p_wallet: 'agent_wallet',
      p_union_id: null,
    });
    fireEvent.change(select, { target: { value: 'member_promo_wallet' } });
    expect(within(dialog).queryByRole('button', { name: 'Return Restricted Promo' })).toBeNull();
  });
  it.each([
    ['player_wallet', 'Player Wallet', '1.13'],
    ['agent_wallet', 'Agent Wallet', '340.00'],
    ['promo_wallet', 'Agent Promo Wallet', '80.00'],
    ['member_promo_wallet', 'Member Promo Wallet', '14.50'],
  ])('binds %s balance, Claim All and durable claim source', async (source, label, balance) => {
    state.roster = [{ ...player(0, 1.13), role: 'agent' }];
    const original = vi.mocked(supabase.rpc).getMockImplementation()!;
    vi.mocked(supabase.rpc).mockImplementation((name: string, args?: unknown) => {
      if (name !== 'fn_owner_wallet_claim_back') return original(name, args);
      state.rpcCalls.push({ name, args: args as Record<string, unknown> });
      return Promise.resolve({
        data: { success: true, collected_amount: (args as any).p_amount, outstanding_amount: 0 },
        error: null,
      }) as never;
    });
    const dialog = await openClaim();
    const select = within(dialog).getByRole('combobox', { name: 'Claim From' });
    await within(select).findByRole('option', { name: `${label}: ${balance}` });
    fireEvent.change(select, { target: { value: source } });
    const all = within(dialog).getByRole('button', { name: `Claim All ${balance}` });
    expect(all).toBeEnabled();
    fireEvent.click(all);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claim Back', exact: true }));
    await waitFor(() =>
      expect(state.rpcCalls.some((call) => call.name === 'fn_owner_wallet_claim_back')).toBe(true)
    );
    const claim = state.rpcCalls.find((call) => call.name === 'fn_owner_wallet_claim_back')!;
    expect(claim.args).toMatchObject({
      p_source: source,
      p_destination:
        source === 'member_promo_wallet'
          ? 'club_promo_wallet'
          : source === 'promo_wallet'
            ? 'promo_wallet'
            : 'agent_wallet',
      p_amount: Number(balance),
      p_from_user_id: PLAYER_IDS[0],
    });
    const reservation = state.rpcCalls.find(
      (call) =>
        call.name === 'fn_cashier_browser_recovery_reserve' &&
        (call.args.p_envelope as any)?.action === 'fn_owner_wallet_claim_back'
    );
    const { p_op_id: operationId, ...intent } = claim.args;
    const canonical = JSON.stringify(
      Object.keys(intent)
        .sort()
        .map((key) => [key, intent[key]])
    );
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)))
    )
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    expect(reservation?.args.p_envelope).toMatchObject({ digest, operationId });
  });

  it('clears an amount when switching wallets and checks the selected balance', async () => {
    state.myRole = 'co_owner';
    state.roster = [{ ...player(0, 0), role: 'agent' }];
    const dialog = await openClaim();
    const select = within(dialog).getByRole('combobox', { name: 'Claim From' });
    await within(select).findByRole('option', { name: 'Agent Wallet: 340.00' });
    expect(within(dialog).getByRole('button', { name: 'Claim All 0.00' })).toBeDisabled();
    fireEvent.change(select, { target: { value: 'agent_wallet' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claim All 340.00' }));
    fireEvent.change(select, { target: { value: 'promo_wallet' } });
    const amount = within(dialog).getByRole('textbox', { name: 'Claim Back Amount' });
    expect(amount).toHaveValue('');
    fireEvent.change(amount, { target: { value: '81' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Claim Back', exact: true }));
    expect(toastMocks.error).toHaveBeenCalledWith('Agent Promo Wallet Only Holds 80');
    expect(state.rpcCalls.some((call) => call.name === 'fn_owner_wallet_claim_back')).toBe(false);
  });

  it('never treats a missing wallet as a zero balance or falls back to the player balance', async () => {
    state.roster = [player(0, 75)];
    const dialog = await openClaim();
    const select = within(dialog).getByRole('combobox', { name: 'Claim From' });
    await within(select).findByRole('option', { name: 'Player Wallet: 75.00' });
    fireEvent.change(select, { target: { value: 'agent_wallet' } });
    expect(within(dialog).getByRole('button', { name: 'Claim All Unavailable' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Claim Back Amount' }), {
      target: { value: '1' },
    });
    expect(within(dialog).getByRole('button', { name: 'Claim Back', exact: true })).toBeDisabled();
    expect(state.rpcCalls.some((call) => call.name === 'fn_owner_wallet_claim_back')).toBe(false);
  });
  it('blocks claims during a delayed read, reports failure and recovers through Retry', async () => {
    state.roster = [{ ...player(0, 75), role: 'agent' }];
    const read = deferred<any>();
    const original = vi.mocked(supabase.rpc).getMockImplementation()!;
    let failed = true;
    vi.mocked(supabase.rpc).mockImplementation((name: string, args?: unknown) => {
      if (name === 'fn_cashier_recipient_wallet_balances' && failed) return read.promise as never;
      return original(name, args);
    });
    const dialog = await openClaim();
    const amount = within(dialog).getByRole('textbox', { name: 'Claim Back Amount' });
    fireEvent.change(amount, { target: { value: '1' } });
    expect(within(dialog).getByRole('button', { name: 'Claim Back', exact: true })).toBeDisabled();
    await act(async () => read.resolve({ data: null, error: { message: 'Read Refused' } }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Wallet Balances Could Not Be Verified'
    );
    failed = false;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await within(dialog).findByRole('button', { name: 'Claim All 75.00' });
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Claim Back', exact: true })).toBeEnabled();
    expect(state.rpcCalls.some((call) => call.name === 'fn_owner_wallet_claim_back')).toBe(false);
  });
});

it('finds a member from the owner Claim Back dialog and reports exactly what was collected', async () => {
  state.roster = [];
  const original = vi.mocked(supabase.rpc).getMockImplementation()!;
  vi.mocked(supabase.rpc).mockImplementation((name, args) => {
    if (name === 'fn_owner_claim_wallet_search')
      return Promise.resolve({
        data: [
          {
            user_id: PLAYER_IDS[0],
            alias: 'MERK616',
            display_name: 'Private Profile Name',
            username: 'merk616',
            player_number: '1022942',
            role: 'player',
            status: 'departed',
            player_wallet: 25,
          },
        ],
        error: null,
      }) as never;
    if (name === 'fn_cashier_recipient_wallet_balances')
      return Promise.resolve({
        data: [{ user_id: PLAYER_IDS[0], player_wallet: 25, member_promo_wallet: 0 }],
        error: null,
      }) as never;
    if (name !== 'fn_owner_wallet_claim_back') return original(name, args);
    state.rpcCalls.push({ name, args: args as Record<string, unknown> });
    return Promise.resolve({
      data: { success: true, collected_amount: 25, outstanding_amount: 75 },
      error: null,
    }) as never;
  });
  mountCashier();
  await synchronized();
  fireEvent.click(screen.getByRole('button', { name: 'Claim Back', exact: true }));
  const dialog = await screen.findByRole('dialog', { name: 'Claim Back', exact: true });
  expect(within(dialog).queryByText(/Nothing Is Still Inside/)).toBeNull();
  fireEvent.change(within(dialog).getByRole('searchbox', { name: 'Find A Member To Claim From' }), {
    target: { value: 'merk616' },
  });
  fireEvent.click(await within(dialog).findByRole('button', { name: /MERK616/i }));
  await within(dialog).findByRole('button', { name: 'Claim All 25.00' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Claim Back Amount' }), {
    target: { value: '100' },
  });
  expect(dialog).toHaveTextContent('At Least 75 Will Be Collected From Future Available Chips');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Claim Back', exact: true }));
  await waitFor(() =>
    expect(toastMocks.success).toHaveBeenCalledWith(
      'Collected 25 Into My Agent Wallet. 75 Remains Due From Future Available Chips.',
      undefined,
      undefined,
      expect.any(String)
    )
  );
});

it.each(
  ['super_agent', 'agent', 'sub_agent'].flatMap((role) =>
    ['agent_wallet', 'player_wallet'].map((source) => [role, source])
  )
)(
  '%s can directly transfer from their %s without finding their roster row',
  async (role, sourceWallet) => {
    state.myRole = role;
    state.roster = [{ ...player(0, 250, 'My Account'), user_id: USER_ID, role }];
    mountCashier();
    await synchronized();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Someone Else' } });
    fireEvent.click(screen.getByRole('button', { name: 'Transfer Between My Wallets' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send Out' });
    const source = within(dialog).getByRole('combobox', { name: 'Send From' });
    const destination = within(dialog).getByRole('combobox', {
      name: 'Recipient Wallet For My Account',
    });
    expect(source).toHaveValue('agent_wallet');
    expect(destination).toHaveValue('player_wallet');
    expect(within(source).queryByRole('option', { name: /Your Promo Wallet/ })).toBeNull();
    fireEvent.change(source, { target: { value: 'player_wallet' } });
    expect(destination).toHaveValue('agent_wallet');
    expect(within(destination).queryByRole('option', { name: /Player Wallet/ })).toBeNull();
    fireEvent.change(source, { target: { value: sourceWallet } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), { target: { value: '5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm', exact: true }));
    await waitFor(() =>
      expect(state.rpcCalls.some((call) => call.name === 'fn_cashier_batch_transfer')).toBe(true)
    );
    expect(
      state.rpcCalls.find((call) => call.name === 'fn_cashier_batch_transfer')?.args.p_items
    ).toEqual([
      expect.objectContaining({
        user_id: USER_ID,
        source: sourceWallet,
        destination: sourceWallet === 'agent_wallet' ? 'player_wallet' : 'agent_wallet',
        amount: 5,
      }),
    ]);
  }
);

it.each(['send', 'ticket'] as const)(
  'returns to the cashier start after a confirmed %s, with fresh keys for the next send',
  async (kind) => {
    state.roster = [player(0, 75), player(1, 50)];
    mountCashier();
    await synchronized();
    fireEvent.change(screen.getByRole('searchbox', { name: /Search .*Members/ }), {
      target: { value: 'Player 1' },
    });
    const dialog = await openSendOut('10', 1);
    if (kind === 'ticket') {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket', exact: true }));
      await chooseTournament(dialog);
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('searchbox', { name: /Search .*Members/ })).toHaveValue('');
    expect(screen.queryByRole('region', { name: 'Batch Transfer Receipt' })).toBeNull();
    expect(
      screen.queryByText('Unconfirmed Outcomes Must Be Verified Before Starting A New Transfer.')
    ).toBeNull();
    expect(screen.getAllByRole('checkbox', { name: /^Include / })).toHaveLength(2);
    for (const box of screen.getAllByRole('checkbox', { name: /^Include / }))
      expect(box).not.toBeChecked();
    expect(readCashierTransferRecovery(USER_ID, CLUB_A)).toBeNull();
    const next = await openSendOut('10', 1);
    fireEvent.click(within(next).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = state.rpcCalls.filter((call) => call.name === 'fn_cashier_batch_transfer');
    expect(calls).toHaveLength(2);
    expect(calls[1].args.p_batch_id).not.toBe(calls[0].args.p_batch_id);
    expect((calls[1].args.p_items as any[])[0].op_id).not.toBe(
      (calls[0].args.p_items as any[])[0].op_id
    );
  }
);

/**
 * November16 owner rule: new tickets spend cashable Player or Agent Wallet
 * chips. Direct promo-chip sends retain their original recipient allowance.
 */
describe('Send Ticket uses cashable Player or Agent Wallet chips', () => {
  const namesCalled = (name: string) => state.rpcCalls.filter((call) => call.name === name);

  async function openTicket(role: string) {
    state.myRole = role;
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('10', 1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket', exact: true }));
    await within(dialog).findByRole('combobox', { name: 'Send Ticket From' });
    return dialog;
  }

  function chooseAgentWallet(dialog: HTMLElement) {
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Send Ticket From' }), {
      target: { value: 'agent_wallet' },
    });
  }

  it('offers only cashable player and agent funding for a new ticket', async () => {
    state.promoRemaining = 15;
    const dialog = await openTicket('agent');
    const source = within(dialog).getByRole('combobox', { name: 'Send Ticket From' });
    expect(source).toHaveValue('player_wallet');
    expect(
      within(source)
        .getAllByRole('option')
        .map((option) => (option as HTMLOptionElement).value)
    ).toEqual(['player_wallet', 'agent_wallet']);
    expect(within(source).queryByRole('option', { name: /Promo/ })).toBeNull();
    expect(namesCalled('fn_cashier_promo_allowance')).toHaveLength(0);
    expect(within(dialog).queryByTitle('Promo Allowance Remaining')).toBeNull();
    expect(namesCalled('fn_cashier_promo_ticket_batch')).toHaveLength(0);
  });

  it('sends an agent-funded ticket through its explicit compatible source RPC only', async () => {
    const dialog = await openTicket('agent');
    chooseAgentWallet(dialog);
    await chooseTournament(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(namesCalled('fn_cashier_agent_ticket_batch')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const args = namesCalled('fn_cashier_agent_ticket_batch')[0].args as {
      p_club_id: string;
      p_kind: string;
      p_batch_id: string;
      p_items: Array<{ user_id: string; amount: number; source: string; idempotency_key: string }>;
    };
    expect(args.p_club_id).toBe(CLUB_A);
    expect(args.p_kind).toBe('ticket');
    expect(args.p_items).toHaveLength(1);
    expect(args.p_items[0]).toEqual(
      expect.objectContaining({ user_id: PLAYER_IDS[0], amount: 10, source: 'agent_wallet' })
    );
    expect(args.p_items[0].idempotency_key).toBe(
      `ticket:${CLUB_A}:${args.p_batch_id}:${PLAYER_IDS[0]}:10`
    );
    expect(namesCalled('fn_cashier_batch_transfer')).toHaveLength(0);
    expect(namesCalled('fn_cashier_promo_ticket_batch')).toHaveLength(0);
    expect(toastMocks.error).not.toHaveBeenCalled();
  });

  it('keeps a default Player Wallet ticket on the wallet batch', async () => {
    state.promoRemaining = 15;
    const dialog = await openTicket('agent');
    expect(within(dialog).getByRole('combobox', { name: 'Send Ticket From' })).toHaveValue(
      'player_wallet'
    );
    await chooseTournament(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(namesCalled('fn_cashier_batch_transfer')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = namesCalled('fn_cashier_batch_transfer');
    expect(calls).toHaveLength(1);
    expect(calls[0].args.p_club_id).toBe(CLUB_A);
    expect(calls[0].args.p_kind).toBe('ticket');
    expect(calls[0].args.p_items).toEqual([
      expect.objectContaining({ user_id: PLAYER_IDS[0], amount: 10 }),
    ]);
    expect(namesCalled('fn_cashier_promo_ticket_batch')).toHaveLength(0);
    expect(namesCalled('fn_cashier_promo_allowance')).toHaveLength(0);
  });

  it('refuses a ticket larger than the selected agent wallet without a money call', async () => {
    state.agentWallet = 5;
    const dialog = await openTicket('agent');
    chooseAgentWallet(dialog);
    await chooseTournament(dialog);
    expect(dialog).toHaveTextContent('Insufficient Chips In The Funding Wallet');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        'Insufficient Chips: Sending 10 Needs More Than 5'
      )
    );
    expect(within(dialog).getByRole('combobox', { name: 'Send Ticket From' })).toHaveValue(
      'agent_wallet'
    );
    expect(namesCalled('fn_cashier_agent_ticket_batch')).toHaveLength(0);
    expect(namesCalled('fn_cashier_promo_ticket_batch')).toHaveLength(0);
    expect(namesCalled('fn_cashier_batch_transfer')).toHaveLength(0);
  });

  const EIGHT_IDS = [
    ...PLAYER_IDS,
    '44444444-4444-4444-8444-444444444446',
    '44444444-4444-4444-8444-444444444447',
    '44444444-4444-4444-8444-444444444448',
  ];
  const eightPlayers = () =>
    EIGHT_IDS.map((id, index) => ({
      ...player(0, 75, `Player ${index + 1}`),
      user_id: id,
      username: `player_${index + 1}`,
      player_number: `P-${index + 1}`,
    }));

  it('keeps promo-funded ticket creation unavailable for a multi-player batch', async () => {
    state.roster = eightPlayers();
    state.promoRemaining = 4;
    state.myRole = 'agent';
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('10', 8);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Ticket', exact: true }));
    const source = await within(dialog).findByRole('combobox', { name: 'Send Ticket From' });
    expect(within(source).queryByRole('option', { name: /Promo/ })).toBeNull();
    expect(within(dialog).queryByTitle('Promo Allowance Remaining')).toBeNull();
    expect(namesCalled('fn_cashier_promo_allowance')).toHaveLength(0);
    expect(namesCalled('fn_cashier_promo_ticket_batch')).toHaveLength(0);
  });

  it('caps the named players at five and counts the rest in Send Out', async () => {
    state.roster = eightPlayers();
    state.promoRemaining = 4;
    state.promoRemainingBy = { [PLAYER_IDS[0]]: 50 };
    state.myRole = 'agent';
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('10', 8);
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Send From' }), {
      target: { value: 'promo_wallet' },
    });
    const below = await within(dialog).findByTitle('Promo Allowance Below This Send');
    expect(below).toHaveTextContent(
      'Can Not Receive Their Amount: Player 2 (4 Remaining), Player 3 (4 Remaining), Player 4 (4 Remaining), Player 5 (4 Remaining), Player 6 (4 Remaining), And 2 More.'
    );
    expect(below).not.toHaveTextContent('Player 1 ');
    expect(within(dialog).getByTitle('Promo Allowance Remaining')).toHaveTextContent(
      'Lowest Remaining Allowance Among The Selected Players: 4 Of 50 Promo Chips.'
    );
  });

  it('keeps the single player sentence and lists nobody for one recipient', async () => {
    state.promoRemaining = 5;
    state.myRole = 'agent';
    mountCashier();
    await synchronized();
    const dialog = await openSendOut('10', 1);
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Send From' }), {
      target: { value: 'promo_wallet' },
    });
    expect(await within(dialog).findByTitle('Promo Allowance Remaining')).toHaveTextContent(
      'Player 1 Can Still Receive 5 Of 50 Promo Chips.'
    );
    expect(within(dialog).queryByTitle('Promo Allowance Below This Send')).toBeNull();
  });
});

/**
 * The Tickets tab knows a promo funded ticket by the note its door writes
 * (20261113021529) and tells the issuer where a cancel returns the chips.
 */
describe('Tickets tab names a promo funded ticket', () => {
  const ticket = (id: string, over: Record<string, unknown>) => ({
    id,
    holder_id: PLAYER_IDS[0],
    issued_by: USER_ID,
    value: 20,
    note: 'Cashier Ticket',
    status: 'issued',
    redemption_mode: 'wallet_chips',
    created_at: '2026-11-12T18:00:00Z',
    ...over,
  });

  async function openTickets() {
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('tab', { name: /Tickets/ }));
    return screen.findByRole('tabpanel', { name: /Tickets/ });
  }

  it('labels an issued promo ticket and says its cancel returns to the Promo Wallet', async () => {
    state.tickets = [
      ticket('a0000000-0000-4000-8000-000000000001', { note: 'Promo Cashier Ticket' }),
      ticket('a0000000-0000-4000-8000-000000000002', { value: 40 }),
    ];
    const panel = await openTickets();
    const rows = await within(panel).findAllByText('To Player 1');
    expect(rows).toHaveLength(2);
    const promoRow = rows[0].parentElement!.parentElement!;
    const plainRow = rows[1].parentElement!.parentElement!;
    expect(promoRow).toHaveTextContent(/Promo · Issued · .+ · Cancel Returns To Your Promo Wallet/);
    // The label replaces the raw note; it is not printed twice.
    expect(promoRow).not.toHaveTextContent('Promo Cashier Ticket');
    const promoCancel = within(promoRow).getByRole('button', {
      name: 'Cancel: Returns To Your Promo Wallet',
    });
    expect(promoCancel).toHaveTextContent('Cancel');
    expect(promoCancel).toHaveAttribute('title', 'Cancel: Returns To Your Promo Wallet');
    expect(plainRow).toHaveTextContent('Cashier Ticket');
    expect(plainRow).not.toHaveTextContent('Promo');
    const plainCancel = within(plainRow).getByRole('button', { name: 'Cancel', exact: true });
    expect(plainCancel).not.toHaveAttribute('title');
    expect(plainCancel).not.toHaveAttribute('aria-label');
  });

  it('shows the holder a promo ticket as Promo with Redeem and no cancel wording', async () => {
    state.tickets = [
      ticket('a0000000-0000-4000-8000-000000000003', {
        holder_id: USER_ID,
        issued_by: PLAYER_IDS[1],
        note: 'Promo Cashier Ticket',
      }),
      ticket('a0000000-0000-4000-8000-000000000004', {
        note: 'Promo Cashier Ticket',
        status: 'cancelled',
      }),
    ];
    const panel = await openTickets();
    const held = (await within(panel).findByText('From Player 2')).parentElement!.parentElement!;
    expect(held).toHaveTextContent(/Promo · Issued/);
    expect(held).not.toHaveTextContent('Promo Wallet');
    expect(within(held).getByRole('button', { name: 'Redeem' })).toBeInTheDocument();
    const cancelled = within(panel).getByText('To Player 1').parentElement!.parentElement!;
    expect(cancelled).toHaveTextContent(/Promo · Cancelled/);
    expect(cancelled).not.toHaveTextContent('Promo Wallet');
    expect(within(cancelled).queryByRole('button')).toBeNull();
  });

  it('cancels a promo ticket through the cancel door and names the Promo Wallet', async () => {
    const id = 'a0000000-0000-4000-8000-000000000005';
    state.tickets = [ticket(id, { note: 'Promo Cashier Ticket' })];
    const panel = await openTickets();
    const rpc = vi.mocked(supabase.rpc).getMockImplementation()!;
    vi.mocked(supabase.rpc).mockImplementation(((name: string, args?: unknown) =>
      name === 'fn_cancel_tournament_ticket'
        ? (state.rpcCalls.push({ name, args: args as Record<string, unknown> }),
          Promise.resolve({ data: { success: true, refund_wallet: 'promo_wallet' }, error: null }))
        : rpc(name, args as never)) as never);
    fireEvent.click(
      await within(panel).findByRole('button', { name: 'Cancel: Returns To Your Promo Wallet' })
    );
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith(
        'Cancelled The Ticket. 20 Chips Are Back In Your Promo Wallet'
      )
    );
    expect(state.rpcCalls.filter((call) => call.name === 'fn_cancel_tournament_ticket')).toEqual([
      { name: 'fn_cancel_tournament_ticket', args: { p_ticket_id: id } },
    ]);
  });
});

describe('Cashier request and ticket decisions', () => {
  const target = 'a0000000-0000-4000-8000-000000000001';

  async function decision(action: 'Approve' | 'Decline' | 'Cancel' | 'Redeem') {
    state.pendingHead = 1;
    state.chipRequests = [
      {
        id: target,
        requester_id: action === 'Cancel' ? USER_ID : PLAYER_IDS[0],
        approver_id: action === 'Cancel' ? PLAYER_IDS[0] : USER_ID,
        amount: 20,
        note: null,
        status: 'pending',
        created_at: '2026-10-09T00:00:00Z',
      },
    ];
    state.tickets = [
      {
        id: target,
        holder_id: USER_ID,
        issued_by: PLAYER_IDS[0],
        value: 20,
        status: 'issued',
        redemption_mode: 'wallet_chips',
        note: null,
        created_at: '2026-10-09T00:00:00Z',
      },
    ];
    mountCashier();
    await synchronized();
    fireEvent.click(
      screen.getByRole('tab', { name: action === 'Redeem' ? /Tickets/ : /Chip Requests/ })
    );
    return screen.findByRole('button', { name: action, exact: true });
  }

  it.each(['Decline', 'Cancel', 'Redeem'] as const)(
    'sends the exact %s decision once and waits for its receipt',
    async (action) => {
      const button = await decision(action);
      const rpc = vi.mocked(supabase.rpc);
      const method =
        action === 'Redeem' ? 'fn_redeem_tournament_ticket' : 'fn_respond_chip_request';
      const original = rpc.getMockImplementation()!;
      const response = deferred<{ data: { success: boolean }; error: null }>();
      rpc.mockImplementation(((name: string, args?: unknown) =>
        name === method ? response.promise : original(name, args as never)) as never);
      fireEvent.click(button);
      fireEvent.click(button);
      expect(rpc.mock.calls.filter(([name]) => name === method)).toEqual([
        [
          method,
          action === 'Redeem'
            ? { p_ticket_id: target }
            : { p_request_id: target, p_action: action.toLowerCase() },
        ],
      ]);
      expect(toastMocks.success).not.toHaveBeenCalled();
      await act(async () => response.resolve({ data: { success: true }, error: null }));
      expect(toastMocks.success).toHaveBeenCalledWith(
        action === 'Redeem'
          ? 'Redeemed A Ticket Worth 20 Chips'
          : action === 'Decline'
            ? 'Request Declined'
            : 'Request Cancelled'
      );
    }
  );

  it.each(['Approve', 'Redeem'] as const)(
    'refuses a malformed %s receipt without announcing movement',
    async (action) => {
      const button = await decision(action);
      const rpc = vi.mocked(supabase.rpc),
        original = rpc.getMockImplementation()!;
      const method =
        action === 'Redeem' ? 'fn_redeem_tournament_ticket' : 'fn_respond_chip_request';
      rpc.mockImplementation(((name: string, args?: unknown) =>
        name === method
          ? Promise.resolve({ data: { success: 'false' }, error: null })
          : original(name, args as never)) as never);
      fireEvent.click(button);
      await waitFor(() =>
        expect(toastMocks.error).toHaveBeenCalledWith(
          expect.stringMatching(/Outcome Needs Verification/)
        )
      );
      expect(toastMocks.success).not.toHaveBeenCalled();
    }
  );

  it.each(['Approve', 'Redeem'] as const)(
    'keeps a late %s receipt out of the new club',
    async (action) => {
      const button = await decision(action);
      const rpc = vi.mocked(supabase.rpc),
        original = rpc.getMockImplementation()!;
      const method =
        action === 'Redeem' ? 'fn_redeem_tournament_ticket' : 'fn_respond_chip_request';
      const response = deferred<{ data: { success: boolean }; error: null }>();
      rpc.mockImplementation(((name: string, args?: unknown) =>
        name === method ? response.promise : original(name, args as never)) as never);
      fireEvent.click(button);
      fireEvent.click(screen.getByRole('button', { name: 'Switch Fixture Club' }));
      await act(async () => response.resolve({ data: { success: true }, error: null }));
      expect(toastMocks.success).not.toHaveBeenCalled();
    }
  );

  it('does not submit a chip request after switching clubs during its reservation', async () => {
    const rpc = vi.mocked(supabase.rpc);
    const gate = deferred<void>();
    const reservation = vi
      .spyOn(cashierJournal, 'reserveCashierChipRequestOperation')
      .mockImplementation(async (intent, createOperationId) => {
        await gate.promise;
        return {
          ...intent,
          note: null,
          version: 1,
          intentHash: 'f'.repeat(64),
          operationId: createOperationId(),
          createdAt: Date.now(),
        };
      });
    mountCashier();
    await synchronized();
    fireEvent.click(screen.getByRole('tab', { name: /Chip Requests/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Request Chips From Your Agent' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Chips Requested' }), {
      target: { value: '20' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Request' }));
    await waitFor(() => expect(reservation).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Switch Fixture Club' }));
    await act(async () => gate.resolve());
    reservation.mockRestore();
    expect(rpc.mock.calls.filter(([name]) => name === 'fn_request_chips')).toEqual([]);
  });
});
