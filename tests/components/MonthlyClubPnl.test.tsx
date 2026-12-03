import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import MonthlyClubPnl from '../../src/components/accounting/MonthlyClubPnl';

const week = (pe: string, from: string, through: string, extra: Record<string, unknown> = {}) => ({
  period_end: pe,
  play_from: from,
  play_through: through,
  status: 'closed',
  rake: 116744.64,
  rakeback: 69855.41,
  union_fees: 35861.23,
  union_share: 11674.47,
  eco: 24186.76,
  net: 11027.99,
  ...extra,
});
const november = {
  kind: 'monthly_club_pnl',
  club_id: 'club-k',
  club_name: 'KINGS CLUB',
  month: '2026-11-01',
  month_label: 'November 2026',
  play_from: '2026-10-26',
  play_through: '2026-11-29',
  standalone: false,
  closed: true,
  state: 'sent',
  delivered_at: '2026-12-01T12:15:00Z',
  rake: 583723.21,
  union_share: 58372.39,
  eco: 120933.77,
  union_fees: 179306.16,
  paid_by_club: 349230.89,
  owner_funded_rakeback: 46.19,
  rakeback: 349277.08,
  net: 55139.97,
  weeks: [week('2026-11-02T08:00:00Z', '2026-10-26', '2026-11-01')],
};
const december = {
  ...november,
  month: '2026-12-01',
  month_label: 'December 2026',
  play_from: '2026-11-30',
  play_through: '2026-12-27',
  state: 'in_progress',
  closed: false,
  delivered_at: null,
  rake: 0,
  union_share: 0,
  eco: 0,
  union_fees: 0,
  rakeback: 0,
  owner_funded_rakeback: 0,
  net: 0,
  weeks: [week('2026-12-07T08:00:00Z', '2026-11-30', '2026-12-06', { status: 'in_progress', rake: 0, rakeback: 0, union_fees: 0, net: 0 })],
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('monthly club P&L in the club dashboard', () => {
  it('opens on the last finished month and shows what was sent, cut never rounded', async () => {
    state.rpc.mockResolvedValue({ data: { success: true, club_id: 'club-k', months: [december, november] }, error: null });
    render(<MonthlyClubPnl clubId="club-k" />);
    await screen.findByText('583,723.21');
    expect(state.rpc).toHaveBeenCalledWith('fn_club_monthly_pnl', { p_club_id: 'club-k', p_months: 6 });
    expect(screen.getByText('349,277.08')).toBeDefined();
    expect(screen.getByText('179,306.16')).toBeDefined();
    expect(screen.getByText('55,139.97')).toBeDefined();
    expect(screen.getByText('Union Share 58,372.39, ECO 120,933.77')).toBeDefined();
    expect(screen.getByText('46.19 Funded Through The Owner Wallet')).toBeDefined();
    expect(screen.getByText(/Play From Oct 26 Through Nov 29, 2026 \(Pacific\)\. Sent To Messenger On Dec 1\./)).toBeDefined();
    expect(screen.getByRole('tab', { name: 'November 2026' }).getAttribute('aria-selected')).toBe('true');
  });

  it('shows the month in progress as weeks closed so far, never a sent statement', async () => {
    state.rpc.mockResolvedValue({ data: { success: true, club_id: 'club-k', months: [december, november] }, error: null });
    render(<MonthlyClubPnl clubId="club-k" />);
    await screen.findByText('583,723.21');
    fireEvent.click(screen.getByRole('tab', { name: 'December 2026' }));
    expect(screen.getByText(/Month In Progress: Weeks Closed So Far/)).toBeDefined();
    expect(screen.getAllByText('In Progress').length).toBeGreaterThan(0);
  });

  it('names a standalone club instead of showing a union split', async () => {
    state.rpc.mockResolvedValue({
      data: { success: true, club_id: 'club-s', months: [{ ...november, standalone: true, union_fees: 0, union_share: 0, eco: 0 }] },
      error: null,
    });
    render(<MonthlyClubPnl clubId="club-s" />);
    await screen.findByText('Standalone Club');
  });

  it('renders nothing for someone the server refuses', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Not authorized' } });
    const view = render(<MonthlyClubPnl clubId="club-k" />);
    await vi.waitFor(() => expect(state.rpc).toHaveBeenCalled());
    await vi.waitFor(() => expect(view.container.innerHTML).toBe(''));
  });

  it('refuses a payload it cannot verify rather than showing zeros', async () => {
    state.rpc.mockResolvedValue({ data: { success: true, months: [{ ...november, net: null }] }, error: null });
    render(<MonthlyClubPnl clubId="club-k" />);
    await screen.findByText('Monthly P&L Unavailable');
    expect(screen.queryByText('0')).toBeNull();
  });
});
