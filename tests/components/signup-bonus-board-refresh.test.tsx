import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import BankrollChallengePage from '../../src/pages/BankrollChallengePage';

const { rpc, getSession } = vi.hoisted(() => ({ rpc: vi.fn(), getSession: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc, auth: { getSession } } }));
vi.mock('../../src/components/lobby/ArenaWorkspaceHeader', () => ({ default: () => null }));

beforeEach(() => {
  rpc.mockReset();
  getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'owner' } } } });
});

it('shows the rules and sign-in prompt without requesting private progress for a guest', async () => {
  getSession.mockResolvedValue({ data: { session: null } });
  render(<BankrollChallengePage />);
  expect(await screen.findByText('Sign In To See Your Progress')).toBeTruthy();
  expect(screen.getByText('New Players Only')).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
});

it('reports a signed-in progress failure and lets the player retry', async () => {
  rpc
    .mockResolvedValueOnce({ data: null, error: { message: 'temporarily unavailable' } })
    .mockResolvedValueOnce({ data: { signed_in: true, enrolled: false } })
    .mockResolvedValueOnce({ data: { allowed: false } });
  render(<BankrollChallengePage />);
  expect(await screen.findByText('Your Challenge Could Not Be Read')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
  expect(await screen.findByText('You Are Not In The Challenge Yet')).toBeTruthy();
});

it('distinguishes a failed session lookup from a signed-out visitor', async () => {
  getSession.mockResolvedValue({
    data: { session: null },
    error: { message: 'session read failed' },
  });
  render(<BankrollChallengePage />);
  expect(await screen.findByText('Your Challenge Could Not Be Read')).toBeTruthy();
  expect(screen.queryByText('Sign In To See Your Progress')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});

it('an older owner-board reply cannot restore the review controls after access was revoked', async () => {
  const board = {
    allowed: true,
    can_review: true,
    totals: {
      signups: 2,
      verified: 2,
      paid: 0,
      active: 0,
      completed: 0,
      ended: {},
      signup_bonus_chips_paid: 0,
      challenge_bonus_chips_paid: 0,
      union_promo_wallet: 100,
    },
    signups: ['first', 'second'].map((name) => ({
      user_id: name,
      username: name,
      law: 'open_signup',
      bonus: 'existing_player',
      existing_reason: 'older_account_on_this_device',
      signed_up_at: '2026-12-04T12:00:00Z',
    })),
  };
  let finishOlderRead: (value: unknown) => void = () => {};
  const olderRead = new Promise((resolve) => {
    finishOlderRead = resolve;
  });
  const getBoard = vi
    .fn()
    .mockResolvedValueOnce({ data: board })
    .mockReturnValueOnce(olderRead)
    .mockResolvedValueOnce({ data: { allowed: false } });
  rpc.mockImplementation(async (name: string) => {
    if (name === 'fn_bankroll_challenge_board') return getBoard();
    if (name === 'fn_bankroll_challenge_my_status')
      return { data: { signed_in: true, enrolled: false } };
    if (name === 'fn_bankroll_challenge_review')
      return { data: { success: true, status: 'denied' } };
    throw new Error('Unexpected RPC');
  });

  render(<BankrollChallengePage />);
  for (const [index, name] of ['first', 'second'].entries()) {
    const row = within((await screen.findByText(name)).closest('li')!);
    fireEvent.click(row.getByRole('button', { name: 'Deny' }));
    fireEvent.click(row.getByRole('button', { name: 'Confirm Deny' }));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(index + 2));
  }
  await waitFor(() => expect(screen.queryByRole('heading', { name: /Monitoring/ })).toBeNull());
  await act(async () => {
    finishOlderRead({ data: board });
    await olderRead;
  });
  expect(screen.queryByRole('button', { name: 'Approve And Pay 25 Chips' })).toBeNull();
  expect(screen.getByText('You Are Not In The Challenge Yet')).toBeTruthy();
});
