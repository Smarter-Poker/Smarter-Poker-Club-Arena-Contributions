import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { supabase } from '../../src/lib/supabase';
import { masterBus } from '../../src/core/MasterBus';
import CashierStatementsPage from '../../src/pages/CashierStatementsPage';
import CreditAdminPanel from '../../src/pages/CreditAdminPanel';
import SettlementHistoryPage from '../../src/pages/SettlementHistoryPage';

const CLUB = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';

const STABLE_AUTH = { user: { id: USER }, isHydrating: false };
const STABLE_TOAST = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};
const STABLE_SCOPE = {
  status: 'ready',
  userId: USER,
  clubId: CLUB,
  clubRole: 'owner',
  platformWide: false,
  clubName: 'Kings Club',
};

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => STABLE_AUTH,
}));

vi.mock('../../src/services/CashoutService', () => ({
  captureCashoutAccountGuard: () => () => true,
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => STABLE_TOAST,
}));

vi.mock('../../src/hooks/useFinancialAdminScope', () => ({
  useFinancialAdminScope: () => STABLE_SCOPE,
  clubScoped: (query: unknown) => query,
}));

vi.mock('../../src/components/agent/CreditRequestWidget', () => ({
  CreditRequestManagerInbox: () => <div data-testid="credit-request-inbox" />,
}));

vi.mock('../../src/utils/retryFetch', () => ({
  retryFetch: <T,>(fn: () => Promise<T>) => fn(),
}));

describe('Round 2 Slice 2 — Financial & Settlement Operator Pages Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('CashierStatementsPage does NOT fire RPCs per keystroke while typing in Exact Reference until Apply Filters is clicked', async () => {
    const rpcSpy = vi.mocked(supabase.rpc);
    rpcSpy.mockImplementation((async (fn: string) => {
      if (fn === 'fn_cashier_statement_page') {
        return {
          data: {
            authorized: true,
            scope: 'club',
            viewer: USER,
            range: { from: '2026-11-25T07:00:00Z', to: '2026-12-02T07:00:00Z' },
            filters: {},
            rows: [],
            next_cursor: null,
            generated_at: '2026-12-01T12:00:00Z',
          },
          error: null,
        } as never;
      }
      if (fn === 'fn_cashier_statement_totals') {
        return {
          data: {
            authorized: true,
            scope: 'club',
            range: { from: '2026-11-25T07:00:00Z', to: '2026-12-02T07:00:00Z' },
            filters: {},
            totals: { in: '0.00', out: '0.00', managed: '0.00', count: 0 },
            generated_at: '2026-12-01T12:00:00Z',
          },
          error: null,
        } as never;
      }
      return { data: null, error: null } as never;
    }) as typeof supabase.rpc);

    render(
      <MemoryRouter initialEntries={[`/clubs/${CLUB}/cashier/statements`]}>
        <Routes>
          <Route path="/clubs/:clubId/cashier/statements" element={<CashierStatementsPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /show filters/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /show filters/i }));
    const refInput = screen.getByLabelText(/filter by exact reference/i);
    const initialCalls = rpcSpy.mock.calls.length;

    fireEvent.change(refInput, { target: { value: 'a' } });
    fireEvent.change(refInput, { target: { value: 'ab' } });
    fireEvent.change(refInput, { target: { value: 'abc-123' } });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    // Zero RPCs while typing in the draft filter input.
    expect(rpcSpy.mock.calls.length).toBe(initialCalls);

    // Submitting via Apply Filters commits the draft and triggers a fresh fetch with p_filters.reference.
    fireEvent.click(screen.getByRole('button', { name: /apply filters/i }));
    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith(
        'fn_cashier_statement_page',
        expect.objectContaining({ p_filters: expect.objectContaining({ reference: 'abc-123' }) })
      );
    });
  });

  it('CreditAdminPanel preserves verified agent rows and an open edit draft across background bus refresh', async () => {
    let agentReads = 0;
    const fromSpy = vi.mocked(supabase.from);
    fromSpy.mockImplementation(((table: string) => {
      if (table === 'agents') {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'order']) q[m] = () => q;
        q.limit = () => {
          agentReads += 1;
          if (agentReads === 1) {
            return Promise.resolve({
              data: [
                {
                  id: AGENT_ID,
                  user_id: '44444444-4444-4444-8444-444444444444',
                  club_id: CLUB,
                  status: 'active',
                  credit_limit: 5000,
                  credit_used: 1200,
                  agent_wallet_balance: 3000,
                  business_balance: 1000,
                },
              ],
              error: null,
            });
          }
          return Promise.resolve({
            data: null,
            error: { message: 'transient timeout' },
          });
        };
        return q as never;
      }
      if (table === 'profiles') {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'limit']) q[m] = () => q;
        q.in = () =>
          Promise.resolve({
            data: [
              {
                id: '44444444-4444-4444-8444-444444444444',
                username: 'agent_alpha',
                display_name: 'Agent Alpha',
              },
            ],
            error: null,
          });
        return q as never;
      }
      if (table === 'clubs') {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'limit']) q[m] = () => q;
        q.in = () => Promise.resolve({ data: [{ id: CLUB, name: 'Kings Club' }], error: null });
        return q as never;
      }
      const emptyQ: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order']) emptyQ[m] = () => emptyQ;
      emptyQ.limit = () => Promise.resolve({ data: [], error: null });
      return emptyQ as never;
    }) as typeof supabase.from);

    render(
      <MemoryRouter initialEntries={[`/clubs/${CLUB}/credit-admin`]}>
        <CreditAdminPanel />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/agent_alpha/i)).toBeTruthy();
    });

    // Open the inline edit form for agent_alpha and type a new limit.
    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    const limitInput = screen.getByRole('spinbutton');
    fireEvent.change(limitInput, { target: { value: '7500' } });

    // Emit a bus event for this club (triggers debounced background refresh which fails transiently).
    act(() => {
      masterBus.emit('CREDIT_UPDATED', { clubId: CLUB });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });

    // Verified row AND in-progress edit input must remain intact (not wiped by background error).
    expect(screen.getByText(/agent_alpha/i)).toBeTruthy();
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('7500');
  });

  it('SettlementHistoryPage renders placeholder dashes during initial load instead of fabricated 0/0/0 totals', () => {
    const neverQuery: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'not', 'order']) neverQuery[m] = () => neverQuery;
    neverQuery.limit = () => new Promise(() => {});

    vi.mocked(supabase.from).mockReturnValue(neverQuery as never);

    render(
      <MemoryRouter initialEntries={[`/clubs/${CLUB}/settlement-history`]}>
        <SettlementHistoryPage />
      </MemoryRouter>
    );

    // While loading, summary totals must not claim fabricated 0 chip totals.
    expect(screen.queryByText(/^0$/)).toBeNull();
    expect(screen.getAllByText('-').length).toBeGreaterThanOrEqual(1);
  });

  it('Slice 2 source contracts pin root-cause fixes across CashierTradePage, CashierPage, ClubFinancialsPage, CreditAdminPanel, SettlementHistoryPage, and FinancialAdminHub', () => {
    const tradeSrc = readFileSync('src/pages/CashierTradePage.tsx', 'utf8');
    // Unwraps busEvent.payload and preserves restoredTicketSource signature for agent_wallet recovery.
    expect(tradeSrc).toContain('busEvent?.payload');
    expect(tradeSrc).toContain('restoredTicketSource');

    const cashierSrc = readFileSync('src/pages/CashierPage.tsx', 'utf8');
    expect(cashierSrc).toContain('recipientsCurrent');
    expect(cashierSrc).toContain("distributeDestination === 'agent_wallet'");

    const finSrc = readFileSync('src/pages/ClubFinancialsPage.tsx', 'utf8');
    expect(finSrc).toContain('membership.error');
    expect(finSrc).toContain("document.visibilityState === 'hidden'");

    const creditSrc = readFileSync('src/pages/CreditAdminPanel.tsx', 'utf8');
    // Unpublished agents table must not have a dead postgres_changes subscription.
    expect(creditSrc).not.toMatch(/['"]postgres_changes['"][\s\S]{0,160}table:\s*['"]agents['"]/);

    const settlementSrc = readFileSync('src/pages/SettlementHistoryPage.tsx', 'utf8');
    expect(settlementSrc).toContain('filter: `club_id=eq.${scopeClubId}`');

    const hubSrc = readFileSync('src/pages/FinancialAdminHub.tsx', 'utf8');
    expect(hubSrc).toContain('filter: `club_id=eq.${scopeClubId}`');
  });
});
