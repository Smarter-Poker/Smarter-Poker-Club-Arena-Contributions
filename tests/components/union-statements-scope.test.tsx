import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testState = vi.hoisted(() => ({
  route: { unionId: 'union-a', unionRef: 'union-a' },
  actorId: 'operator-a',
  rpc: vi.fn(),
  getSession: vi.fn(),
  fetch: vi.fn(),
  navigate: vi.fn(),
  downloadCsv: vi.fn(),
  reportError: vi.fn(),
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => testState.navigate,
}));

vi.mock('../../src/hooks/useUnionRouteId', () => ({
  useUnionRouteId: () => testState.route,
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: testState.actorId }, isHydrating: false }),
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => testState.toast,
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => testState.rpc(...args),
    auth: { getSession: (...args: unknown[]) => testState.getSession(...args) },
  },
}));

// The real spreadsheet escaping runs, so CSV assertions read the exact file.
vi.mock('../../src/utils/downloadCsv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/downloadCsv')>();
  return {
    csvEscape: actual.csvEscape,
    downloadCsv: (...args: unknown[]) => testState.downloadCsv(...args),
  };
});

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => testState.reportError(...args),
}));

function ConsoleMock({
  title,
  children,
  plates,
}: {
  title: string;
  children?: ReactNode;
  plates?: {
    secondary?: { label: string; disabled?: boolean; onClick?: () => void };
    primary?: { label: string; disabled?: boolean; onClick?: () => void };
  };
}) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
      {plates?.secondary && (
        <button
          type="button"
          disabled={plates.secondary.disabled}
          onClick={plates.secondary.onClick}
        >
          {plates.secondary.label}
        </button>
      )}
      {plates?.primary && (
        <button type="button" disabled={plates.primary.disabled} onClick={plates.primary.onClick}>
          {plates.primary.label}
        </button>
      )}
    </section>
  );
}

vi.mock('../../src/components/console/SpadeConsole', () => ({
  SpadeConsole: ConsoleMock,
}));

vi.mock('../../src/components/rewards/RewardsSurfaceHeader', () => ({
  default: ConsoleMock,
}));

vi.mock('../../src/components/agent/UnionAccountingRunStatus', () => ({
  default: ({ unionId }: { unionId: string }) => <div>Accounting {unionId}</div>,
}));

import UnionStatementsPage from '../../src/pages/UnionStatementsPage';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function statementBoard(
  unionId: string,
  unionName: string,
  clubName: string,
  invoiceId = `${unionId}-invoice`
) {
  return {
    union_id: unionId,
    union_name: unionName,
    period_start: '2026-09-07',
    period_end: '2026-09-14',
    totals: {
      clubs: 1,
      issued: 1,
      missing: 0,
      delivered: 1,
      paid: 0,
      clubs_owe: 120.25,
      union_owes: 0,
      net: 120.25,
      collected: 0,
      outstanding: 120.25,
      rake_generated: 200,
      eco_amount: 0,
    },
    clubs: [
      {
        club_id: `${unionId}-club`,
        club_name: clubName,
        club_code: null,
        club_slug: null,
        invoice_id: invoiceId,
        snapshot_complete: true,
        status: 'generated',
        issued_at: '2026-09-14T09:00:00Z',
        due_at: '2026-09-21T09:00:00Z',
        amount: 120.25,
        direction: 'club owes union',
        message_sent: true,
        overdue: false,
        paid_total: 0,
        outstanding: 120.25,
        rake_generated: 200,
        rakeback_due: 180,
        union_fee_kept: 20,
        players_won: 0,
        eco_amount: 0,
        presettled: 0,
      },
    ],
    history: [],
    generated_at: '2026-10-03T12:00:00Z',
  };
}

function insurance(unionId = testState.route.unionId) {
  const daily = Array.from({ length: 14 }, (_, index) => {
    const date = new Date('2026-09-20T00:00:00.000Z');
    date.setUTCDate(date.getUTCDate() + index);
    return {
      d: date.toISOString().slice(0, 10),
      contracts: 0,
      premiums: 0,
      payouts: 0,
      net: 0,
      overlay: 0,
    };
  });
  return {
    data: {
      union_id: unionId,
      range_days: 14,
      totals: { contracts: 0, premiums: 0, payouts: 0, net: 0 },
      overlay: { events: 0, funded: 0 },
      daily,
      by_club: [],
      generated_at: '2026-10-03T12:00:00.000Z',
    },
    error: null,
  };
}

beforeEach(() => {
  sessionStorage.clear();
  testState.route.unionId = 'union-a';
  testState.route.unionRef = 'union-a';
  testState.actorId = 'operator-a';
  testState.rpc.mockReset();
  testState.getSession.mockReset().mockResolvedValue({
    data: { session: { access_token: 'test-token' } },
    error: null,
  });
  testState.fetch.mockReset();
  testState.navigate.mockReset();
  testState.downloadCsv.mockReset();
  testState.reportError.mockReset();
  for (const fn of Object.values(testState.toast)) fn.mockReset();
  vi.stubGlobal('fetch', (...args: unknown[]) => testState.fetch(...args));
});

describe('Union Statements request identity', () => {
  it('shows original cash and tournament losses separately from the unpaid balance', async () => {
    const value: any = statementBoard('union-a', 'Midway Union', 'Result Club');
    value.clubs[0].players_won = -300;
    value.clubs[0].weekly_player_results = {
      version: 1,
      cash_net_loss: 350,
      tournament_net_loss: -50,
      total_net_loss: 300,
      rakeback_credit: 180,
      eco_charge: 0,
      weekly_net_due_to_union: 120,
      sign_convention: 'positive_club_owes_union',
    };
    testState.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'ca_union_insurance_pnl' ? insurance() : { data: value, error: null }
      )
    );
    render(<UnionStatementsPage />);
    await screen.findByText('Result Club');
    fireEvent.click(screen.getByRole('button', { name: 'Result Club Statement Details' }));
    for (const label of [
      'Cash Player Net Loss',
      'Tournament Player Net Loss',
      'Total Player Net Loss',
      'Less Club Rakeback Credit',
      'Full Weekly Net (Positive Club Owes)',
      'Remaining Unpaid Balance',
    ])
      expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText(/Summary, Not An Additional Payment Request/)).toBeVisible();
  });

  it('reads a post-rakeback collectible independently of ECO and keeps a payer from confirming', async () => {
    const value: any = statementBoard('union-a', 'Midway Union', 'Prospective Club');
    Object.assign(value.clubs[0], {
      players_won: -330.25,
      eco_amount: -64,
      presettled: 30,
      stored_outstanding: -120.25,
      weekly_collection: {
        version: 1,
        basis: 'player_result_plus_rakeback',
        player_win_loss: -330.25,
        rakeback_credit: 180,
        net_before_advances: 150.25,
        prior_advance_to_union: 30,
        net_after_advances: 120.25,
      },
    });
    value.totals.eco_amount = -64;
    testState.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'ca_union_insurance_pnl'
          ? insurance()
          : {
              data:
                name === 'ca_union_statement_payment_actions'
                  ? { receive: false, reopen: false }
                  : value,
              error: null,
            }
      )
    );
    render(<UnionStatementsPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Prospective Club Statement Details' })
    );
    expect(screen.getByText('Player Result After Rakeback (Positive Club Owes)')).toBeVisible();
    expect(screen.getByText('Invoice At Issue After Advances (Positive Club Owes)')).toBeVisible();
    expect(screen.queryByText(/Amount Due Is What Remains: Combined ECO/)).toBeNull();
    await waitFor(() =>
      expect(testState.rpc).toHaveBeenCalledWith('ca_union_statement_payment_actions', {
        p_invoice_id: 'union-a-invoice',
      })
    );
    expect(screen.queryByRole('button', { name: 'Mark Paid' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const csv = testState.downloadCsv.mock.calls[0][1] as string;
    expect(csv).toContain('weekly_collectible_before_advances_positive_club_owes');
    expect(csv).toMatch(/150.25,120.25$/);
  });

  it('renders explicit legacy payment uncertainty without hiding valid invoices or inventing zero', async () => {
    const value: any = statementBoard('union-a', 'Midway Union', 'Legacy Club');
    Object.assign(value.clubs[0], {
      status: 'paid',
      payment_details_available: false,
      paid_total: null,
      outstanding: null,
    });
    Object.assign(value.totals, {
      paid: 1,
      payment_details_available: false,
      collected: null,
      outstanding: null,
    });
    testState.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'ca_union_insurance_pnl' ? insurance() : { data: value, error: null }
      )
    );
    render(<UnionStatementsPage />);
    expect(await screen.findByText('Legacy Club')).toBeVisible();
    expect(screen.getByText('Paid Record Only')).toBeVisible();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Legacy Club Statement Details' }));
    expect(screen.getByText(/Historical Payment Details Are Unavailable/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
    expect(screen.queryByText('Could Not Load Statements.')).toBeNull();
  });

  it('ignores a delayed board from the previous union route', async () => {
    const alpha = deferred<{ data: ReturnType<typeof statementBoard>; error: null }>();
    const beta = deferred<{ data: ReturnType<typeof statementBoard>; error: null }>();
    testState.rpc.mockImplementation((name: string, args: { p_union_id?: string }) => {
      if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
      return args.p_union_id === 'union-a' ? alpha.promise : beta.promise;
    });

    const view = render(<UnionStatementsPage />);
    await waitFor(() =>
      expect(testState.rpc).toHaveBeenCalledWith(
        'ca_union_statement_board',
        expect.objectContaining({ p_union_id: 'union-a' })
      )
    );

    testState.route.unionId = 'union-b';
    testState.route.unionRef = 'union-b';
    view.rerender(<UnionStatementsPage />);
    await waitFor(() =>
      expect(testState.rpc).toHaveBeenCalledWith(
        'ca_union_statement_board',
        expect.objectContaining({ p_union_id: 'union-b' })
      )
    );

    await act(async () =>
      beta.resolve({ data: statementBoard('union-b', 'beta union', 'beta club'), error: null })
    );
    expect(await screen.findByText('Beta Union')).toBeVisible();
    expect(screen.getByText('Beta Club')).toBeVisible();

    await act(async () =>
      alpha.resolve({ data: statementBoard('union-a', 'alpha union', 'alpha club'), error: null })
    );
    expect(screen.queryByText('Alpha Union')).toBeNull();
    expect(screen.queryByText('Alpha Club')).toBeNull();
    expect(screen.getByText('Beta Club')).toBeVisible();
  });

  it('renders only a fully reconciled insurance payload', async () => {
    testState.rpc.mockImplementation((name: string, args: { p_union_id?: string }) => {
      if (name === 'ca_union_insurance_pnl') {
        const response = insurance(args.p_union_id);
        response.data.totals.net = 1;
        return Promise.resolve(response);
      }
      return Promise.resolve({
        data: statementBoard('union-a', 'alpha union', 'alpha club'),
        error: null,
      });
    });

    render(<UnionStatementsPage />);

    expect(await screen.findByText('Alpha Club')).toBeVisible();
    await waitFor(() =>
      expect(testState.reportError).toHaveBeenCalledWith(
        expect.any(Error),
        'UnionStatementsPage.insurance_shape',
        { unionId: 'union-a' }
      )
    );
    expect(screen.queryByLabelText('Insurance Profit And Loss')).toBeNull();
  });

  it('does not reuse the prior actor board on an account change', async () => {
    const firstActor = deferred<{ data: ReturnType<typeof statementBoard>; error: null }>();
    testState.rpc
      .mockImplementationOnce(() => Promise.resolve(insurance()))
      .mockImplementationOnce(() => firstActor.promise)
      .mockImplementationOnce(() => Promise.resolve(insurance()))
      .mockImplementationOnce(() =>
        Promise.resolve({
          data: statementBoard('union-a', 'second actor union', 'second actor club'),
          error: null,
        })
      );

    const view = render(<UnionStatementsPage />);
    await waitFor(() =>
      expect(testState.rpc).toHaveBeenCalledWith('ca_union_statement_board', expect.anything())
    );
    testState.actorId = 'operator-b';
    view.rerender(<UnionStatementsPage />);

    expect(await screen.findByText('Second Actor Club')).toBeVisible();
    await act(async () =>
      firstActor.resolve({
        data: statementBoard('union-a', 'first actor union', 'first actor club'),
        error: null,
      })
    );
    expect(screen.queryByText('First Actor Club')).toBeNull();
    expect(screen.getByText('Second Actor Club')).toBeVisible();
  });

  it('does not deliver a completed old-route issue action into the new union', async () => {
    const initialBoard = deferred<{ data: ReturnType<typeof statementBoard>; error: null }>();
    const issueResponse = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    testState.rpc.mockImplementation((name: string, args: { p_union_id?: string }) => {
      if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
      if (args.p_union_id === 'union-a') return initialBoard.promise;
      return Promise.resolve({
        data: statementBoard('union-b', 'beta union', 'beta club'),
        error: null,
      });
    });
    testState.fetch.mockReturnValue(issueResponse.promise);

    const view = render(<UnionStatementsPage />);
    const pendingIssue = screen.getByRole('button', {
      name: 'Issue Statements For The Closed Week',
    });
    expect(pendingIssue).toBeDisabled();
    fireEvent.click(pendingIssue);
    expect(screen.queryByRole('button', { name: 'Yes, Issue And Deliver' })).toBeNull();
    expect(testState.fetch).not.toHaveBeenCalled();
    await act(async () =>
      initialBoard.resolve({
        data: statementBoard('union-a', 'alpha union', 'alpha club'),
        error: null,
      })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Issue Statements For The Closed Week' })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Issue Statements For The Closed Week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Issue And Deliver' }));
    await waitFor(() => expect(testState.fetch).toHaveBeenCalledTimes(1));

    testState.route.unionId = 'union-b';
    testState.route.unionRef = 'union-b';
    view.rerender(<UnionStatementsPage />);
    expect(await screen.findByText('Beta Club')).toBeVisible();

    await act(async () =>
      issueResponse.resolve({ ok: true, json: async () => ({ success: true, issued: 1 }) })
    );
    expect(testState.toast.success).not.toHaveBeenCalled();
    expect(screen.getByText('Beta Club')).toBeVisible();
  });

  it.each([
    ['an empty object', {}],
    ['a string success flag', { success: 'true', issued: 1 }],
    ['a string issued count', { success: true, issued: '1' }],
    ['a negative issued count', { success: true, issued: -1 }],
    ['conflicting issued counts', { success: true, issued: 1, invoices: 2 }],
    ['another union receipt', { success: true, issued: 1, union_id: 'union-b' }],
    ['another period receipt', { success: true, issued: 1, period_end: '2026-09-21' }],
  ])('refuses %s as a successful statement-delivery receipt', async (_label, payload) => {
    testState.rpc.mockImplementation((name: string) => {
      if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
      return Promise.resolve({
        data: statementBoard('union-a', 'alpha union', 'alpha club'),
        error: null,
      });
    });
    testState.fetch.mockResolvedValue({ ok: true, json: async () => payload });

    render(<UnionStatementsPage />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Issue Statements For The Closed Week' })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Issue Statements For The Closed Week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Issue And Deliver' }));

    await waitFor(() =>
      expect(testState.toast.error).toHaveBeenCalledWith(
        'Statement Delivery Receipt Could Not Be Verified. Review The Board.'
      )
    );
    expect(testState.toast.success).not.toHaveBeenCalled();
    expect(testState.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      'UnionStatementsPage.issue_receipt',
      { unionId: 'union-a', periodEnd: '2026-09-14' }
    );
  });

  it('accepts a literal, scope-bound statement-delivery receipt', async () => {
    testState.rpc.mockImplementation((name: string) => {
      if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
      return Promise.resolve({
        data: statementBoard('union-a', 'alpha union', 'alpha club'),
        error: null,
      });
    });
    testState.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        issued: 1,
        union_id: 'union-a',
        period_end: '2026-09-14',
      }),
    });

    render(<UnionStatementsPage />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Issue Statements For The Closed Week' })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Issue Statements For The Closed Week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Issue And Deliver' }));

    await waitFor(() =>
      expect(testState.toast.success).toHaveBeenCalledWith('Issued And Delivered 1 Statements')
    );
    expect(testState.toast.error).not.toHaveBeenCalled();
  });

  it('uses the maintained presettlement RPC and refuses a mismatched success receipt', async () => {
    testState.rpc.mockImplementation((name: string) => {
      if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
      if (name === 'fn_union_record_presettlement') {
        return Promise.resolve({
          data: {
            success: true,
            presettlement_id: '1d243df4-a97b-4d21-840a-890c5ccdc162',
            amount: 15.26,
          },
          error: null,
        });
      }
      return Promise.resolve({
        data: statementBoard('union-a', 'alpha union', 'alpha club'),
        error: null,
      });
    });

    render(<UnionStatementsPage />);
    const clubName = await screen.findByText('Alpha Club');
    fireEvent.click(clubName.closest('button') as HTMLButtonElement);
    fireEvent.click(screen.getByRole('button', { name: 'Record An Advance' }));
    fireEvent.change(screen.getByLabelText('Payment Received From Alpha Club'), {
      target: { value: '15.25' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));

    await waitFor(() =>
      expect(testState.rpc).toHaveBeenCalledWith('fn_union_record_presettlement', {
        p_union_id: 'union-a',
        p_club_id: 'union-a-club',
        p_amount: 15.25,
        p_method: null,
        p_reference: null,
        p_note: 'Recorded on the statement board',
        p_operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      })
    );
    await waitFor(() =>
      expect(testState.reportError).toHaveBeenCalledWith(
        expect.any(Error),
        'UnionStatementsPage.presettlement_receipt',
        { unionId: 'union-a', clubId: 'union-a-club' }
      )
    );
    expect(testState.toast.success).not.toHaveBeenCalled();
    expect(testState.toast.error).toHaveBeenCalledWith(
      'Payment Receipt Could Not Be Verified. Retry To Check The Same Payment.'
    );
  });

  it('sends the displayed remaining balance and refuses a receipt for another invoice', async () => {
    testState.rpc.mockImplementation((name: string) => {
      if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
      if (name === 'ca_union_statement_payment_actions')
        return Promise.resolve({ data: { receive: true, reopen: false }, error: null });
      return Promise.resolve({
        data: statementBoard('union-a', 'alpha union', 'alpha club'),
        error: null,
      });
    });
    testState.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        payments: [{ success: true, invoice_id: 'another-invoice' }],
      }),
    });
    render(<UnionStatementsPage />);
    const clubName = await screen.findByText('Alpha Club');
    fireEvent.click(clubName.closest('button') as HTMLButtonElement);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Paid' }));
    await waitFor(() =>
      expect(testState.fetch).toHaveBeenCalledWith(
        '/api/messenger/receivables',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"expected_remaining":120.25'),
        })
      )
    );
    await waitFor(() =>
      expect(testState.reportError).toHaveBeenCalledWith(
        expect.any(Error),
        'UnionStatementsPage.set_paid_receipt',
        { invoiceId: 'union-a-invoice', paid: true }
      )
    );
    expect(testState.toast.success).not.toHaveBeenCalled();
    expect(testState.toast.error).toHaveBeenCalledWith(
      'Statement Receipt Could Not Be Verified. Review The Refreshed Board.'
    );
  });
});

describe('Union Statements painted-console contract', () => {
  const source = readFileSync('src/pages/UnionStatementsPage.tsx', 'utf8');
  const css = readFileSync('src/pages/UnionStatementsPage.module.css', 'utf8');

  it('keeps every page state and action on approved, intentional console families', () => {
    expect(source).toContain('RewardsSurfaceHeader');
    // 2026-10-17: the page header is a page bar with the "?" (Dan: "PAGES
    // DON'T NEED TITLES LIKE THIS"); it paints no console of its own.
    const header = source.match(/<CasinoSurfaceHeader\b[\s\S]*?\/>/)?.[0] ?? '';
    expect(header).not.toMatch(/\b(?:crest|family|eyebrow)=/);
    expect(source).toContain("label: 'Back'");
    expect(source).toContain("label: 'Export CSV'");

    const consoles = source.match(/<SpadeConsole\b[\s\S]*?>/g) ?? [];
    expect(consoles).toHaveLength(4);
    for (const consoleOpening of consoles) {
      expect(consoleOpening).toMatch(/family="(?:spade|shark|riveted)"/);
      expect(consoleOpening).toMatch(/crest="(?:spade|flat)"/);
      expect(consoleOpening).not.toMatch(/crest="(?:club|diamond)"/);
    }
  });

  it('uses engraved glass rows without CSS-drawn frames or generic effects', () => {
    expect(css).not.toMatch(/border-radius\s*:/);
    expect(css).not.toMatch(/(?:linear|radial|conic)-gradient\s*\(/);
    expect(css).not.toMatch(/:hover\b/);
    expect(css).toContain('border-top: 1px solid #000');
    expect(css).toContain('box-shadow: inset 0 1px 0 rgb(255 255 255 / 8%)');
  });

  it('binds reads and every mutation to route, account, period, and mount identity', () => {
    expect(source).toContain("user?.id ?? 'signed-out'");
    expect(source).toContain('unionRef');
    expect(source).toContain('scopeIdentity');
    expect(source).toContain('activeRouteRef.current === requestRoute');
    expect(source).toContain('activeScopeRef.current === requestScope');
    expect(source).toContain('useIsMounted');
    expect(source.match(/const actionScope = scopeIdentity/g)).toHaveLength(3);
    expect(source.match(/if \(!isCurrent\(\)\) return;/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
  });

  it('title-cases every dynamic name and status at its print site', () => {
    expect(source).toContain('titleCase(board.union_name)');
    expect(source).toContain('titleCase(c.club_name)');
    expect(source).toContain('titleCase(c.status)');
  });

  it.each(['transport', 'malformed'] as const)(
    'recovers the same payment after a %s response and remount instead of adding another credit',
    async (response) => {
      let calls = 0;
      const payments: Record<string, unknown>[] = [];
      testState.rpc.mockImplementation((name: string, args: Record<string, unknown>) => {
        if (name === 'ca_union_insurance_pnl') return Promise.resolve(insurance());
        if (name === 'fn_union_record_presettlement') {
          payments.push(args);
          calls++;
          if (calls === 1)
            return Promise.resolve(
              response === 'transport'
                ? { data: null, error: { message: 'Response Lost' } }
                : {
                    data: {
                      success: true,
                      presettlement_id: '1d243df4-a97b-4d21-840a-890c5ccdc162',
                      amount: 999,
                    },
                    error: null,
                  }
            );
          return Promise.resolve({
            data: {
              success: true,
              presettlement_id: '1d243df4-a97b-4d21-840a-890c5ccdc162',
              amount: args.p_amount,
              operation_id: args.p_operation_id,
              union_id: args.p_union_id,
              club_id: args.p_club_id,
              duplicate: true,
              invoice_id: 'ab000000-0000-4000-8000-000000000002',
              received_at: '2026-10-09T02:00:00Z',
            },
            error: null,
          });
        }
        return Promise.resolve({
          data: statementBoard('union-a', 'alpha union', 'alpha club'),
          error: null,
        });
      });
      const openPayment = async () => {
        const club = await screen.findByText('Alpha Club');
        fireEvent.click(club.closest('button') as HTMLButtonElement);
        fireEvent.click(screen.getByRole('button', { name: 'Record An Advance' }));
      };
      const view = render(<UnionStatementsPage />);
      await openPayment();
      fireEvent.change(screen.getByLabelText('Payment Received From Alpha Club'), {
        target: { value: '15.25' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
      await waitFor(() => expect(testState.toast.error).toHaveBeenCalled());
      expect(payments[0].p_operation_id).toMatch(/^[0-9a-f-]{36}$/i);
      view.unmount();
      render(<UnionStatementsPage />);
      await openPayment();
      expect(screen.getByLabelText('Payment Received From Alpha Club')).toHaveValue(15.25);
      expect(screen.getByLabelText('Payment Received From Alpha Club')).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Retry Payment Check' }));
      await waitFor(() => expect(testState.toast.success).toHaveBeenCalled());
      expect(payments).toHaveLength(2);
      expect(payments[1]).toEqual(payments[0]);
      const club = await screen.findByText('Alpha Club');
      fireEvent.click(club.closest('button') as HTMLButtonElement);
      fireEvent.click(screen.getByRole('button', { name: 'Record An Advance' }));
      expect(screen.getByLabelText('Payment Received From Alpha Club')).not.toBeDisabled();
    }
  );

  it('refuses amounts above the stored payment maximum before saving a request or calling the RPC', async () => {
    testState.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'ca_union_insurance_pnl'
          ? insurance()
          : { data: statementBoard('union-a', 'alpha union', 'alpha club'), error: null }
      )
    );
    render(<UnionStatementsPage />);
    const club = await screen.findByText('Alpha Club');
    fireEvent.click(club.closest('button') as HTMLButtonElement);
    fireEvent.click(screen.getByRole('button', { name: 'Record An Advance' }));
    const amount = screen.getByLabelText('Payment Received From Alpha Club');
    fireEvent.change(amount, { target: { value: '10000000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() =>
      expect(testState.toast.error).toHaveBeenCalledWith(
        'Enter An Amount No Greater Than 9,999,999,999.99 Chips'
      )
    );
    expect(
      testState.rpc.mock.calls.some(([name]) => name === 'fn_union_record_presettlement')
    ).toBe(false);
    expect(sessionStorage.length).toBe(0);
    expect(amount).toBeEnabled();
  });
});

it('renders legacy separate ECO as unavailable and exports that uncertainty', async () => {
  const value = statementBoard('union-a', 'Midway Union', 'Legacy ECO Club');
  testState.rpc.mockImplementation((name: string) =>
    Promise.resolve(name === 'ca_union_insurance_pnl' ? insurance() : { data: value, error: null })
  );
  render(<UnionStatementsPage />);
  expect(await screen.findByText('Legacy ECO Club')).toBeVisible();
  expect(screen.getByText('Cash ECO')).toBeVisible();
  expect(screen.getByText('Tournament ECO')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  const args = testState.downloadCsv.mock.calls[0];
  expect(JSON.stringify(args)).toContain('cash_eco_amount');
  expect(JSON.stringify(args)).toContain('tournament_eco_amount');
  expect(JSON.stringify(args)).toContain('Unavailable');
});

describe('the five stored invoices for the week ending 2026-11-09', () => {
  const UNION = 'fade0000-0000-0000-0000-000000000001';
  const load = async () => {
    const { default: fixture } =
      await import('../fixtures/union-invoice-week-2026-11-02/board.json');
    testState.route.unionId = UNION;
    testState.route.unionRef = UNION;
    testState.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'ca_union_insurance_pnl'
          ? insurance(UNION)
          : { data: structuredClone(fixture), error: null }
      )
    );
    render(<UnionStatementsPage />);
    await screen.findByText('Deep Stack Society');
  };
  const open = (club: string) =>
    fireEvent.click(screen.getByRole('button', { name: `${club} Statement Details` }));

  it('shows the selected accounting week as its 2 AM Chicago boundaries', async () => {
    await load();
    expect(
      screen.getByText('Week: Mon Nov 2, 2026 2:00 AM to Mon Nov 9, 2026 2:00 AM Chicago Time')
    ).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Week Ending Mon Nov 9' })).toBeVisible();
    expect(screen.queryByText(/2026-11-02 To 2026-11-09/)).toBeNull();
  });

  it('lists the union house row apart from the member clubs', async () => {
    await load();
    const house = screen.getByRole('region', { name: 'Union House Club Statement' });
    expect(house).toHaveTextContent('Midway Union');
    expect(house).toHaveTextContent('21.25');
    expect(house).toHaveTextContent('Union Pays House Club');
    expect(house).not.toHaveTextContent('Deep Stack Society');
    expect(screen.getByText(/Totals Above Include The Union House Club Statement/)).toBeVisible();
  });

  it('prints each document: invoice, week, issuer, recipient, who pays whom and exact figures', async () => {
    await load();
    open('Deep Stack Society');
    const doc = screen.getByRole('definition', {
      name: (_, el) => el.textContent?.startsWith('Deep Stack Society Pays') ?? false,
    });
    expect(doc).toHaveTextContent('Deep Stack Society Pays Midway Union 96,919.54');
    expect(screen.getByText('MIDWAY-2026-000038')).toBeVisible();
    expect(
      screen.getByText(/Mon Nov 2, 2026 2:00 AM to Mon Nov 9, 2026 2:00 AM Chicago Time/, {
        selector: 'dd',
      })
    ).toBeVisible();
    expect(screen.getByText('Thu Nov 12, 2026 2:00 AM Chicago Time')).toBeVisible();
    for (const figure of [
      '452,206.43',
      '45,220.65',
      '406,985.78',
      '-562,209.57',
      '-110,003.14',
      '296,982.64',
      '-96,919.54',
    ])
      expect(screen.getAllByText(figure).length).toBeGreaterThan(0);
    const settled = screen.getByText(/^Settled In Chips Is 296,982.64 And Has Already Moved/);
    expect(settled).toHaveTextContent(
      '406,985.78 Is The Rakeback Midway Union Paid To Deep Stack Society With The Monday Rakeback, The Only Union To Club Transfer In It.'
    );
    expect(settled).toHaveTextContent(
      '-110,003.14 Is The Player Result Excluding Fees, Already Settled At The Tables'
    );
    expect(settled).toHaveTextContent(
      'It Is Not A Union Or Club Transfer. Neither Part Is Billed Again.'
    );
    expect(
      screen.getByText(/Amount Due Is What Remains: Combined ECO -96,919.54 Plus Recorded/)
    ).toHaveTextContent('Equals -96,919.54. Deep Stack Society Pays Midway Union 96,919.54.');
    expect(screen.getByText(/Cash And Tournament Player Split Was Not Recorded/)).toBeVisible();
  });

  it('says square when nothing is due, and names the house club as the payee', async () => {
    await load();
    open('Club Savage');
    expect(screen.getAllByText('Square, Nothing Due').length).toBeGreaterThan(0);
    open('Midway Union');
    expect(screen.getByText('Midway Union Pays Midway Union (House Club) 21.25')).toBeVisible();
    expect(screen.getByText("Midway Union (The Union's Own House Club)")).toBeVisible();
    expect(screen.getByText(/No Rakeback Was Paid To Midway Union For This Week/)).toBeVisible();
  });

  it('shows every stored document exactly as the signed-in live check reads it', async () => {
    const { default: fixture } =
      await import('../fixtures/union-invoice-week-2026-11-02/board.json');
    const { parseUnionStatementBoard, unionStatementAmountDue, unionStatementWeekLabel } =
      await import('../../src/utils/unionStatementBoard');
    await load();
    const parsed = parseUnionStatementBoard(structuredClone(fixture), UNION, null);
    const house = screen.getByRole('region', { name: 'Union House Club Statement' });
    for (const statement of parsed.clubs) {
      const label = statement.club_name;
      expect(house.querySelectorAll(`button[aria-label="${label} Statement Details"]`).length).toBe(
        statement.union_house ? 1 : 0
      );
      open(label);
      const rows = [
        ...document.querySelectorAll(`dl[aria-label="${label} Statement Document"] > div`),
      ];
      const lines = Object.fromEntries(
        rows.map((row) => [
          row.querySelector('dt')?.textContent ?? '',
          row.querySelector('dd')?.textContent ?? '',
        ])
      );
      expect(lines.Invoice).toBe(statement.invoice_number);
      expect(
        lines.Week.startsWith(
          unionStatementWeekLabel(statement.period_start_at, statement.period_end_at)!
        )
      ).toBe(true);
      expect(lines['Issued By']).toBe('Midway Union');
      expect(lines['Issued To'].startsWith(label)).toBe(true);
      expect(lines['Amount Due']).toBe(unionStatementAmountDue(statement, label, 'Midway Union'));
    }
  });

  it('exports every document with its week, parties, direction and exact figures', async () => {
    await load();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const [name, csv] = testState.downloadCsv.mock.calls[0] as [string, string];
    expect(name).toBe('union_statements_2026-11-09.csv');
    const rows = csv.split('\n');
    expect(rows).toHaveLength(6);
    expect(rows[0].split(',').slice(0, 12)).toEqual([
      'statement_kind',
      'invoice_number',
      'week_start_inclusive_chicago',
      'week_end_exclusive_chicago',
      'week_start_inclusive_instant',
      'week_end_exclusive_instant',
      'issued_by',
      'issued_to',
      'payer_pays_payee',
      'amount_due',
      'credited_by',
      'amount_due_after_credits',
    ]);
    // The union's own house club statement is last; money cells keep two places.
    expect(rows[5]).toContain('MIDWAY-2026-000040');
    const felt = rows.find((r) => r.includes('MIDWAY-2026-000041'))!;
    expect(felt).toContain(',-65196.80,');
    expect(felt).toContain(',-473091.31,');
    expect(felt).not.toContain("'-");
    expect(rows.find((r) => r.includes('MIDWAY-2026-000037'))).toContain(',0.00,');
    const deep = rows.find((r) => r.includes('MIDWAY-2026-000038'))!;
    expect(deep).toContain('member club statement,MIDWAY-2026-000038');
    expect(deep).toContain('Mon Nov 2, 2026 2:00 AM Chicago Time');
    expect(deep).toContain('Mon Nov 9, 2026 2:00 AM Chicago Time');
    expect(deep).toContain('Deep Stack Society Pays Midway Union');
    expect(deep).toContain('296982.64');
    const house = rows.find((r) => r.includes('MIDWAY-2026-000040'))!;
    expect(house).toContain('union house club statement');
    expect(house).toContain('Midway Union Pays Midway Union (House Club)');
    expect(rows.find((r) => r.includes('MIDWAY-2026-000037'))).toContain('Square, Nothing Due');
  });
});

describe('a credited invoice and an invoice with the cash and tournament split', () => {
  const UNION = 'fade0000-0000-0000-0000-000000000001';
  const render1 = async (mutate: (value: any) => void) => {
    const { default: fixture } =
      await import('../fixtures/union-invoice-week-2026-11-02/board.json');
    const value: any = structuredClone(fixture);
    mutate(value);
    testState.route.unionId = UNION;
    testState.route.unionRef = UNION;
    testState.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'ca_union_insurance_pnl' ? insurance(UNION) : { data: value, error: null }
      )
    );
    render(<UnionStatementsPage />);
    await screen.findByText('Deep Stack Society');
  };
  const amountDue = (club: string) =>
    [...document.querySelectorAll(`dl[aria-label="${club} Statement Document"] > div`)]
      .find((row) => row.querySelector('dt')?.textContent === 'Amount Due')
      ?.querySelector('dd')?.textContent;

  it('names the credit note and states only what remains, never the full original', async () => {
    await render1((value) => {
      const deep = value.clubs.find((c: any) => c.invoice_number === 'MIDWAY-2026-000038');
      deep.credit_notes = [{ invoice_number: 'MIDWAY-2026-000099', amount: 96919.54 }];
      deep.remaining_after_credits = 0;
      const kings = value.clubs.find((c: any) => c.invoice_number === 'MIDWAY-2026-000039');
      kings.credit_notes = [{ invoice_number: 'MIDWAY-2026-000098', amount: 42.96 }];
      kings.remaining_after_credits = 6000;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Deep Stack Society Statement Details' }));
    expect(amountDue('Deep Stack Society')).toBe('Credited In Full, Nothing Due');
    expect(
      screen.getByText(/MIDWAY-2026-000099 \(96,919.54\) Against An Original 96,919.54/)
    ).toBeVisible();
    expect(screen.queryByText('Deep Stack Society Pays Midway Union 96,919.54')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'KINGS CLUB Statement Details' }));
    expect(amountDue('KINGS CLUB')).toBe('KINGS CLUB Pays Midway Union 6,000.00 After Credit');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const csv = testState.downloadCsv.mock.calls[0][1] as string;
    const deepRow = csv.split('\n').find((r) => r.includes('MIDWAY-2026-000038'))!;
    expect(deepRow).toContain('"Credited In Full, Nothing Due",MIDWAY-2026-000099,0.00,');
  });

  it('subtracts credit notes from the tiles and the remaining unpaid balance', async () => {
    await render1((value) => {
      const deep = value.clubs.find((c: any) => c.invoice_number === 'MIDWAY-2026-000038');
      deep.credit_notes = [{ invoice_number: 'MIDWAY-2026-000099', amount: 96919.54 }];
      deep.remaining_after_credits = 0;
      const kings = value.clubs.find((c: any) => c.invoice_number === 'MIDWAY-2026-000039');
      kings.credit_notes = [{ invoice_number: 'MIDWAY-2026-000098', amount: 42.96 }];
      kings.remaining_after_credits = 6000;
    });
    const tile = (label: string) =>
      screen.getByText(label, { selector: 'dt' }).parentElement?.querySelector('dd')?.textContent;
    expect(tile('Clubs Owe')).toBe('94,305.04');
    expect(tile('Union Owes')).toBe('21.25');
    expect(tile('Still Outstanding')).toBe('94,326.29');
    fireEvent.click(screen.getByRole('button', { name: 'KINGS CLUB Statement Details' }));
    const unpaid = screen.getByText('Remaining Unpaid Balance').parentElement;
    expect(unpaid).toHaveTextContent('6,000.00');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const csv = testState.downloadCsv.mock.calls[0][1] as string;
    const header = csv.split('\n')[0].split(',');
    const deepRow = csv.split('\n').find((r) => r.includes('MIDWAY-2026-000038'))!;
    expect(header).toContain('remaining_unpaid_balance');
    expect(header).not.toContain('outstanding');
    expect(deepRow).toContain(',0.00,');
  });

  it('states which lines count toward the club and which from the club side', async () => {
    await render1((value) => {
      const deep = value.clubs.find((c: any) => c.invoice_number === 'MIDWAY-2026-000038');
      deep.weekly_player_results = {
        version: 1,
        cash_net_loss: 366655.46,
        tournament_net_loss: 195554.11,
        total_net_loss: 562209.57,
        rakeback_credit: 406985.78,
        eco_charge: 96919.54,
        weekly_net_due_to_union: 252143.33,
        sign_convention: 'positive_club_owes_union',
      };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Deep Stack Society Statement Details' }));
    expect(screen.getByText('ECO Charge Or Credit (Positive Means The Club Pays)')).toBeVisible();
    expect(
      screen.getByText('Combined ECO Adjustment (Negative Means The Club Pays)')
    ).toBeVisible();
    expect(screen.getByText('252,143.33')).toBeVisible();
    const note = screen.getByText(/^Signs: Player Win\/Loss, Player Result Excluding Fees/);
    expect(note).toHaveTextContent('Negative Means Players Lost Or The Club Pays');
    expect(note).toHaveTextContent(
      'The Net Loss Lines, ECO Charge Or Credit And Full Weekly Net Are Counted From The Club Side, So Positive Means Players Lost Or The Club Pays. Less Club Rakeback Credit Is The Rakeback The Union Paid The Club, Subtracted In The Full Weekly Net.'
    );
    expect(screen.queryByText(/Cash And Tournament Player Split Was Not Recorded/)).toBeNull();
  });
});
