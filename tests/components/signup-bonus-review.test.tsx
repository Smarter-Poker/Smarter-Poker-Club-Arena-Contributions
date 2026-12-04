/**
 * OWNER REVIEW OF A HELD SIGNUP (Dan, 2026-12-03 16:23).
 *
 * The Monitoring board lets the KINGS CLUB owner and the Midway Union owner
 * rule on a signup the bonus holds as an existing player. The database decides
 * who may rule; these pin what the page shows and asks.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SignupBonusReview, {
  type SignupReviewRow,
} from '../../src/components/ops/SignupBonusReview';

const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: m.rpc } }));

const held: SignupReviewRow = {
  user_id: 'u-1',
  username: 'newB',
  bonus: 'existing_player',
  existing_reason: 'older_account_on_this_device',
  same_network: false,
  review: null,
};

beforeEach(() => m.rpc.mockReset());
afterEach(() => cleanup());

describe('owner review of a held signup', () => {
  it('renders nothing for a board that predates the review fields', () => {
    const { container } = render(
      <SignupBonusReview
        row={{ user_id: 'u-0', username: 'old', bonus: 'waiting' }}
        canReview
        onDone={() => {}}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('shows the reason to everyone on the board, and the keys only to an owner', () => {
    const { rerender } = render(
      <SignupBonusReview row={held} canReview={false} onDone={() => {}} />
    );
    expect(screen.getByText('Held For Review: Same Device As An Older Account')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    expect(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
  });

  it('asks nothing until the owner confirms, and Cancel goes back', () => {
    render(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' }));
    expect(
      screen.getByText('Approve newB And Pay 25 Chips From The Union Promo Wallet?')
    ).toBeTruthy();
    expect(m.rpc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' })).toBeTruthy();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('approves through the database, prints the door answer and reads the board again', async () => {
    let finish: (v: unknown) => void = () => {};
    m.rpc.mockReturnValueOnce(new Promise((r) => (finish = r)));
    const onDone = vi.fn();
    render(<SignupBonusReview row={held} canReview onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Approve' }));
    expect(m.rpc).toHaveBeenCalledWith('fn_bankroll_challenge_review', {
      p_user_id: 'u-1',
      p_decision: 'approved',
      p_note: null,
    });
    const working = screen.getByRole('button', { name: 'Working' }) as HTMLButtonElement;
    expect(working.disabled).toBe(true);
    finish({
      data: { success: true, status: 'approved', door: { success: true, status: 'granted' } },
      error: null,
    });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Approved. 25 Chips Paid.')
    );
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('denies through the database and says no chips will be paid', async () => {
    m.rpc.mockResolvedValueOnce({ data: { success: true, status: 'denied' }, error: null });
    render(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(
      screen.getByText('Deny newB? No Signup Chips Will Be Paid To This Account.')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deny' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Denied. No Chips Will Be Paid.')
    );
    expect(m.rpc.mock.calls[0][1].p_decision).toBe('denied');
  });

  it.each([
    [
      { status: 'club_cap_reached', success: false },
      'Approval Saved. Payment Has Not Been Confirmed.',
    ],
    [
      { status: 'ineligible_account', success: false },
      'Approval Saved. Payment Has Not Been Confirmed.',
    ],
    [{ status: 'granted', success: false }, 'Approval Saved. Payment Has Not Been Confirmed.'],
    [null, 'Approval Saved. Payment Has Not Been Confirmed.'],
    [
      { status: 'waiting_for_club_join', success: false },
      'Approved. The 25 Chips Pay When The Club Join Completes.',
    ],
  ])('keeps an unpaid or unconfirmed response amber (%j)', async (door, expected) => {
    m.rpc.mockResolvedValueOnce({ data: { success: true, status: 'approved', door }, error: null });
    render(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Approve' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(expected));
    expect(screen.getByRole('status').getAttribute('data-tone')).toBe('attention');
  });

  it('withdraws an open confirmation when the viewer loses permission', () => {
    const { rerender } = render(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' }));
    rerender(<SignupBonusReview row={held} canReview={false} onDone={() => {}} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Confirm Approve' })).toBeNull();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('keeps a saved unpaid ruling visible and removes its keys after payment', () => {
    const reviewed: SignupReviewRow = {
      ...held,
      bonus: 'waiting_for_club_join',
      review: { decision: 'approved', decided_at: '2026-12-04T16:00:00Z' },
    };
    const { rerender } = render(<SignupBonusReview row={reviewed} canReview onDone={() => {}} />);
    expect(screen.getByText(/Approved By Owner/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve And Pay 25 Chips' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    rerender(
      <SignupBonusReview row={{ ...reviewed, bonus: 'paid' }} canReview onDone={() => {}} />
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('holds the controls until the board refresh finishes', async () => {
    let resolveRefresh: () => void = () => {};
    const onDone = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        })
    );
    m.rpc.mockResolvedValueOnce({ data: { success: true, status: 'denied' }, error: null });
    render(<SignupBonusReview row={held} canReview onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deny' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Working' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    resolveRefresh();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Working' })).toBeNull());
  });

  it('prints a refusal and a failed call as words, never as success', async () => {
    m.rpc.mockResolvedValueOnce({
      data: { success: false, status: 'outside_the_law' },
      error: null,
    });
    const { unmount } = render(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Approve' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'This Account Is Older Than The Promotion And Cannot Be Approved.'
      )
    );
    unmount();
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    render(<SignupBonusReview row={held} canReview onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deny' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'The Review Could Not Be Saved. Try Again.'
      )
    );
  });

  it('lets an owner reverse a ruling, and shows the network flag as a flag only', () => {
    const { rerender } = render(
      <SignupBonusReview
        row={{ ...held, bonus: 'review_denied', review: { decision: 'denied', decided_at: null } }}
        canReview
        onDone={() => {}}
      />
    );
    expect(screen.getByText('Denied By Owner: Same Device As An Older Account')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve And Pay 25 Chips' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    rerender(
      <SignupBonusReview
        row={{ user_id: 'u-2', username: 'newD', bonus: 'waiting', same_network: true }}
        canReview
        onDone={() => {}}
      />
    );
    expect(screen.getByText('Flag Only: Same Network As An Older Account')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is wired into the Monitoring signups and uses no browser dialog', () => {
    const root = resolve(__dirname, '../..');
    const page = readFileSync(resolve(root, 'src/pages/BankrollChallengePage.tsx'), 'utf8');
    const part = readFileSync(resolve(root, 'src/components/ops/SignupBonusReview.tsx'), 'utf8');
    const rules = readFileSync(resolve(root, 'src/config/bankrollChallengeRules.ts'), 'utf8');
    expect(page).toContain('<SignupBonusReview');
    expect(page).toContain('canReview={board.can_review === true}');
    expect(part).toContain("supabase.rpc('fn_bankroll_challenge_review'");
    expect(part).not.toMatch(/window\.(confirm|alert|prompt)|\bconfirm\(|\balert\(/);
    expect(part).toContain('arena-switch arena-ops-keys');
    expect(rules).toContain("review_denied: 'Denied By Owner'");
    expect(rules).toContain("approved_by_owner: 'Approved By Owner'");
    expect(part + rules).not.toMatch(/—/);
  });
});
