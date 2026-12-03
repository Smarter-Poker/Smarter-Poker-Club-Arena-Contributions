import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: { id: 'agent-1' } as { id: string } | null,
  roster: vi.fn(),
  statement: vi.fn(),
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: state.user }) }));
vi.mock('../../src/hooks/usePlayerPreference', async () => {
  const { useState } = await import('react');
  return { usePlayerPreference: (_k: string, d: unknown) => useState(d) };
});
vi.mock('../../src/services/UnionOpsService', () => ({
  UnionOpsService: { getAgentRoster: state.roster, getAgentStatement: state.statement },
  describeRpcError: (e: Error) => e.message,
}));

import AgentSelfServe from '../../src/components/agent/AgentSelfServe';
import AgentBackOffice from '../../src/components/agent/AgentBackOffice';

const mine = {
  success: true,
  balances: [
    { club_id: 'club-d', club_name: 'Deep Stack Society', role: 'super_agent', status: 'active', agent_wallet_balance: 1250.5 },
  ],
  statements: [
    {
      club_id: 'club-d',
      club_name: 'Deep Stack Society',
      period_start: '2026-11-23T08:00:00+00:00',
      period_end: '2026-11-30T08:00:00+00:00',
      message_id: 'm-1',
      conversation_id: 'conv-1',
      delivered_at: '2026-11-30T16:00:00+00:00',
      commission_earned: 166.22,
      rakeback_earned: 195.52,
      sent_to_players: 0.7,
      sent_to_agents: 29.3,
      kept: 165.52,
      own_play_commission: 113.77,
      downline_commission: 52.45,
    },
    {
      club_id: 'club-d',
      club_name: 'Deep Stack Society',
      period_start: '2026-11-16T08:00:00+00:00',
      period_end: '2026-11-23T08:00:00+00:00',
      message_id: 'm-2',
      conversation_id: null,
      delivered_at: null,
      commission_earned: 0.1,
      rakeback_earned: 0.2,
      sent_to_players: 0,
      sent_to_agents: 0,
      kept: 0.2,
      own_play_commission: 0.1,
      downline_commission: 0,
    },
  ],
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.user = { id: 'agent-1' };
  state.roster.mockResolvedValue([]);
  state.statement.mockResolvedValue({
    agent_user_id: 'agent-1',
    period_start: '2026-11-23T08:00Z',
    period_end: '2026-11-30T08:00Z',
    rake_generated: 1,
    commission_earned: 1,
    rakeback_passed_to_players: 0,
    commission_net_of_rakeback: 1,
    player_net_result: 0,
    credit_outstanding: 500,
    net_settlement_position: null,
    settlement_verified: false,
  });
});

describe('agent self-serve', () => {
  it('reads only the signed-in agent and shows balance, earnings and history', async () => {
    state.rpc.mockResolvedValue({ data: mine, error: null });
    render(<AgentSelfServe clubId="club-d" />);
    await screen.findByText('1,250.50');
    expect(state.rpc).toHaveBeenCalledWith('fn_my_agent_statements', { p_club_id: 'club-d', p_limit: 26 });
    expect(screen.getByText('Last Statement: Nov 23 To Nov 29')).toBeDefined();
    expect(screen.getAllByText('166.22').length).toBe(2);
    expect(screen.getAllByText('195.52').length).toBe(2);
    expect(screen.getByText('30')).toBeDefined();
    expect(screen.getByText(/166\.32 Commission Earned/)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/hub/messenger?conversation=conv-1');
    expect(screen.getByText('Prepaid Agent Wallet. Chips On Hand, No Credit Line.')).toBeDefined();
    expect(screen.queryByText(/Credit Limit|Credit Outstanding|Credit Available/)).toBeNull();
  });

  it('says so when no statement has been sent yet', async () => {
    state.rpc.mockResolvedValue({ data: { success: true, balances: mine.balances, statements: [] }, error: null });
    render(<AgentSelfServe />);
    await screen.findByText(/No Weekly Statements Yet/);
  });

  it('shows a retry, not zeros, when the read fails', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Not authorized' } });
    render(<AgentSelfServe />);
    await screen.findByText('Your Statements Could Not Be Loaded');
    expect(screen.queryByText('0.00')).toBeNull();
  });

  it('appears in the agent back office for your own book, with no credit line anywhere', async () => {
    state.rpc.mockResolvedValue({ data: mine, error: null });
    render(<AgentBackOffice clubId="club-d" />);
    await screen.findByText('1,250.50');
    await screen.findByText('Settlement Requires Reconciliation');
    expect(screen.queryByText(/Credit Outstanding/)).toBeNull();
  });

  it('stays out when an owner reads another agent\'s book', async () => {
    state.user = { id: 'owner' };
    render(<AgentBackOffice agentUserId="agent-1" clubId="club-d" />);
    await screen.findByText('Settlement Requires Reconciliation');
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
