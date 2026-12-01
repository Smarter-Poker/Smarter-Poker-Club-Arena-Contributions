/**
 * THE SOURCE REVIEW CONFIRMATION IS SEEN (2026-11-29, R11)
 *
 * Releasing a source review asked the parent promo card to re-read. That read
 * set its snapshot to null, which unmounted the review section in the same
 * moment, so "Source Review Recorded" never rendered. A re-read of the same
 * request now keeps its snapshot until the answer lands, and the confirmation
 * also goes through the toast layer, which outlives the section when the last
 * case is gone.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  readMember: vi.fn(),
  readReview: vi.fn(),
  release: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/services/PromoPlayThroughService', () => ({
  readMemberPromoPlayThrough: state.readMember,
  overrideMemberPromoPlayThrough: vi.fn(),
}));
vi.mock('../../src/services/PromoIntegrityService', () => ({
  readPromoIntegrityReview: state.readReview,
  releasePromoIntegrityCase: state.release,
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'viewer' } }) }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => state.toast,
  useOptionalToast: () => state.toast,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { MemberPromoPlayThrough } from '../../src/components/club/MemberPromoPlayThrough';

const MEMBER = 'a0000000-0000-4000-8000-000000000001';
const CLUB = 'c0000000-0000-4000-8000-000000000001';
const CASE = 'f0000000-0000-4000-8000-000000000001';
const summary = (reviewOpen: boolean) => ({
  locked: 0,
  wallet_locked: 0,
  open_grants: 0,
  fee_target: 0,
  fee_progress: 0,
  fee_remaining: 0,
  percent: 0,
  wallet: 80,
  cashable: 80,
  next_expiry_at: null,
  integrity_held: reviewOpen ? 20 : 0,
  integrity_review_available: reviewOpen,
});
const pendingCase = {
  case_id: CASE,
  created_at: '2026-11-16T12:00:00Z',
  held: 20,
  can_release: true,
  review_club_id: CLUB,
  reason: 'Promo Source Review',
};

beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(cleanup);

it('shows the recorded confirmation while promo progress re-reads, and toasts it', async () => {
  state.readMember.mockResolvedValueOnce({ [MEMBER]: summary(true) });
  state.readReview
    .mockResolvedValueOnce({ cases: [pendingCase], wallet_held: 20, agent_held: 0 })
    .mockResolvedValue({ cases: [], wallet_held: 0, agent_held: 0 });
  state.release.mockResolvedValue({ success: true, case_id: CASE });
  render(<MemberPromoPlayThrough clubId={CLUB} userId={MEMBER} revision={1} canOverride />);
  fireEvent.click(screen.getByRole('button', { name: 'Check Promo Progress' }));
  const reason = await screen.findByLabelText('Reason For Source Review');
  let reread!: (value: unknown) => void;
  state.readMember.mockReturnValueOnce(
    new Promise((resolve) => {
      reread = resolve;
    })
  );
  fireEvent.change(reason, { target: { value: 'Reviewed The Original Hand Evidence' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark Reviewed And Release Hold' }));
  // The promo card is re-reading: the review section and its message stay.
  await waitFor(() => expect(state.readMember).toHaveBeenCalledTimes(2));
  expect(await screen.findByText(/Source Review Recorded/)).toBeInTheDocument();
  expect(document.querySelector('[aria-label="Source Review Cases"]')).not.toBeNull();
  expect(state.toast.success).toHaveBeenCalledWith(
    'Source Review Recorded. The Separate Promo Play Through Requirement Still Applies.'
  );
  // The last case is gone, so the section leaves with the answer; the toast remains the record.
  await act(async () => reread({ [MEMBER]: summary(false) }));
  expect(document.querySelector('[aria-label="Source Review Cases"]')).toBeNull();
  expect(state.release).toHaveBeenCalledTimes(1);
});
