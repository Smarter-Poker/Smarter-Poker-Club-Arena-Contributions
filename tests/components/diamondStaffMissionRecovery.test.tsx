import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DiamondStaffDeskPage from '../../src/pages/admin/DiamondStaffDeskPage';
import {
  readAdjustmentQueue,
  readMissionCorrectionReserve,
  type MissionCorrectionReserve,
} from '../../src/services/DiamondStaffDeskService';
import { proposeDiamondAdjustment } from '../../src/services/DiamondAdjustmentService';

vi.mock('../../src/components/help/PageBar', () => ({ default: () => null }));
vi.mock('../../src/services/DiamondAdjustmentService', () => ({
  proposeDiamondAdjustment: vi.fn(),
}));
vi.mock('../../src/services/DiamondStaffDeskService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/DiamondStaffDeskService')>()),
  readMissionCorrectionReserve: vi.fn(),
  listDiamondTables: async () => [],
  listDiamondEvents: async () => [],
  readAdjustmentQueue: vi.fn(),
}));

const player = 'aaaaaaaa-0000-4000-8000-000000000001';
const caseId = 'bbbbbbbb-0000-4000-8000-000000000002';
const propose = vi.mocked(proposeDiamondAdjustment);
const readReserve = vi.mocked(readMissionCorrectionReserve);
const readQueue = vi.mocked(readAdjustmentQueue);
const adjustmentId = 'cccccccc-0000-4000-8000-000000000003';
const reserve: MissionCorrectionReserve = {
  ok: true,
  donor_id: player,
  authorized: 2_000_000,
  deposited: 0,
  spent: 0,
  remaining: 0,
  single_mint_cap: 1_000_000,
  deposit_reason: 'KingFish Daily Missions correction reserve',
  funding_adjustment_id: null,
  funding_status: null,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // 23:00 in Chicago on December 7, already December 8 UTC.
  vi.setSystemTime(new Date('2026-12-08T05:00:00Z'));
  readReserve.mockReset().mockResolvedValue(reserve);
  readQueue.mockReset().mockResolvedValue({ correction_source: null, counts: {}, adjustments: [] });
  propose.mockReset().mockResolvedValue({
    ok: true,
    adjustmentId: 'test-adjustment',
    status: 'proposed',
    amount: 4,
    targetKind: 'diamond_wallet',
  });
});
afterEach(() => vi.useRealTimers());

async function openRecovery() {
  render(<DiamondStaffDeskPage />);
  fireEvent.click(screen.getByRole('tab', { name: 'Adjustments' }));
  fireEvent.click(await screen.findByText('Recover a Daily Missions payout'));
  const form = screen.getByRole('form', { name: 'Daily Missions recovery' });
  const input = (label: string, value: string) =>
    fireEvent.change(within(form).getByLabelText(label), { target: { value } });
  return { form, input, button: within(form).getByRole('button') };
}

it.each(['2026-12-06', '2026-12-07'])(
  'previews and proposes the verified case earned on %s',
  async (day) => {
    const { form, input, button } = await openRecovery();
    const reason = `Daily Missions recovery ${day} case ${caseId}`;
    input('Player wallet UUID', player.toUpperCase());
    input('Reward date (Chicago)', day);
    input('Private recovery case UUID', ` ${caseId.toUpperCase()} `);
    const preview = within(form).getByRole('status');
    expect(preview).toHaveTextContent(`Credit 4 diamonds to player wallet ${player}.`);
    expect(preview).toHaveTextContent(reason);
    expect(propose).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(propose).toHaveBeenCalledExactlyOnceWith({
      targetKind: 'diamond_wallet',
      targetId: player,
      amount: 4,
      reason,
    });
    await screen.findByText(/another staff member must approve/i);
    expect(button).toBeDisabled();
    expect(within(form).getByLabelText('Private recovery case UUID')).toHaveValue('');
  }
);

it('refuses incomplete identifiers, impossible dates and future Chicago days even on a direct submit', async () => {
  const { form, input, button } = await openRecovery();
  expect(within(form).getByLabelText('Reward date (Chicago)')).toHaveAttribute('max', '2026-12-07');
  input('Private recovery case UUID', caseId);
  input('Reward date (Chicago)', '2026-12-06');
  input('Player wallet UUID', 'not-a-player');
  fireEvent.submit(form);
  expect(button).toBeDisabled();
  input('Player wallet UUID', player);
  input('Private recovery case UUID', 'case note');
  fireEvent.submit(form);
  expect(button).toBeDisabled();
  input('Private recovery case UUID', caseId);
  for (const date of ['2026-02-30', '2026-12-08']) {
    input('Reward date (Chicago)', date);
    expect(button).toBeDisabled();
    fireEvent.submit(form);
  }
  expect(propose).not.toHaveBeenCalled();
});

it('retains the case after a server refusal and leaves general adjustments available', async () => {
  const { form, input, button } = await openRecovery();
  input('Player wallet UUID', player);
  input('Private recovery case UUID', caseId);
  input('Reward date (Chicago)', '2026-12-06');
  propose.mockResolvedValueOnce({ ok: false, refusedReason: 'four_eyes_violated', detail: {} });
  fireEvent.click(button);
  await screen.findByText(/A Different Staff Member Must Approve A Correction/);
  expect(within(form).getByLabelText('Private recovery case UUID')).toHaveValue(caseId);
  expect(button).toBeEnabled();
  const generalReason = 'Documented general adjustment for the house.';
  fireEvent.change(screen.getByLabelText('Target'), { target: { value: 'diamond_house' } });
  fireEvent.change(screen.getByLabelText('Diamonds (Minus To Take)'), { target: { value: '-8' } });
  fireEvent.change(screen.getByPlaceholderText('Reason (20 Characters Or More)'), {
    target: { value: generalReason },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Propose', exact: true }));
  await waitFor(() =>
    expect(propose).toHaveBeenLastCalledWith({
      targetKind: 'diamond_house',
      targetId: null,
      amount: -8,
      reason: generalReason,
    })
  );
});

async function submitRecovery(refusedReason: string, detail: Record<string, unknown> = {}) {
  propose.mockResolvedValueOnce({ ok: false, refusedReason, detail });
  const { form, input, button } = await openRecovery();
  input('Player wallet UUID', player);
  input('Reward date (Chicago)', '2026-12-06');
  input('Private recovery case UUID', caseId);
  fireEvent.click(button);
  return { form, button };
}

it.each(['proposed', 'approved'] as const)(
  'displays the existing %s adjustment and refreshes the staff queue when another request won',
  async (status) => {
    // A stale initial queue is possible when another staff session just submitted the same case.
    readQueue.mockResolvedValueOnce({ correction_source: null, counts: {}, adjustments: [] });
    readQueue.mockResolvedValue({
      correction_source: null,
      counts: { [status]: 1 },
      adjustments: [
        {
          id: adjustmentId,
          status,
          target_kind: 'diamond_wallet',
          target_id: player,
          target_label: null,
          amount: 4,
          reason: `Daily Missions recovery 2026-12-06 case ${caseId}`,
          proposed_by: 'staff-proposer',
          proposed_by_label: null,
          proposed_at: '2026-12-07T15:00:00Z',
          approved_by: status === 'approved' ? 'staff-approver' : null,
          approved_by_label: null,
          approved_at: null,
          rejected_by: null,
          rejected_by_label: null,
          rejected_at: null,
          decision_note: null,
          receipt: null,
        },
      ],
    });
    const { form } = await submitRecovery('mission_recovery_already_requested', {
      adjustment_id: adjustmentId.toUpperCase(),
      status,
      internal_note: 'private detail',
    });
    const notice = await screen.findByText(
      new RegExp('This Case Already Has.*' + adjustmentId + ' · ' + status, 'i')
    );
    expect(notice).toHaveClass('admin-error-banner');
    expect(within(form).getByLabelText('Private recovery case UUID')).toHaveValue(caseId);
    await waitFor(() => expect(readQueue).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText(
        new RegExp('^Adjustment ' + adjustmentId + ' · Daily Missions recovery')
      )
    ).toBeVisible();
    expect(propose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Recovery proposed|private detail/i)).toBeNull();
  }
);

it.each([
  [
    'mission_recovery_staff_identity_mismatch',
    'Open The Verified Case In Your Own Signed-In Staff Session And Try Again.',
  ],
  [
    'invalid_mission_recovery_request',
    'Check The Case ID, Reward Date, Wallet Target And Four-Diamond Amount On This Request.',
  ],
  [
    'mission_recovery_not_verified',
    'The Wallet, Reward Date And Case ID Could Not Be Verified Together. Check The Private Case Record.',
  ],
  ['mission_recovery_already_paid', 'This Daily Missions Payout Has Already Been Recorded.'],
  [
    'mission_recovery_ineligible',
    'The Recorded Reward Policy Decision Makes This Case Ineligible For A Correction.',
  ],
  [
    'mission_recovery_busy',
    'A Reward Is Being Processed For This Wallet. Retry After It Finishes.',
  ],
])('keeps the entered case and shows only the named refusal for %s', async (reason, message) => {
  const { form, button } = await submitRecovery(reason, {
    adjustment_id: adjustmentId,
    status: 'approved',
  });
  expect(await screen.findByText(message)).toHaveClass('admin-error-banner');
  expect(within(form).getByLabelText('Private recovery case UUID')).toHaveValue(caseId);
  expect(button).toBeEnabled();
  expect(screen.queryByText(new RegExp(adjustmentId))).toBeNull();
  expect(screen.queryByText(/Recovery proposed/i)).toBeNull();
  expect(readQueue).toHaveBeenCalledTimes(1);
});

it.each([
  { adjustment_id: 'not-a-valid-adjustment', status: 'proposed' },
  { adjustment_id: adjustmentId, status: 'settled' },
])(
  'displays only the generic duplicate message when its queue reference is invalid',
  async (detail) => {
    await submitRecovery('mission_recovery_already_requested', detail);
    expect(
      await screen.findByText('This Case Already Has An Adjustment In The Staff Queue.')
    ).toBeVisible();
    expect(screen.queryByText(new RegExp(detail.adjustment_id))).toBeNull();
    expect(screen.queryByText(/already been recorded|Recovery proposed/i)).toBeNull();
  }
);

it('shows the same existing reference when the case is entered in the general adjustment form', async () => {
  propose.mockResolvedValueOnce({
    ok: false,
    refusedReason: 'mission_recovery_already_requested',
    detail: { adjustment_id: adjustmentId, status: 'approved' },
  });
  await openRecovery();
  fireEvent.change(screen.getByLabelText('Player ID (Wallet Only)'), { target: { value: player } });
  fireEvent.change(screen.getByLabelText('Diamonds (Minus To Take)'), { target: { value: '4' } });
  fireEvent.change(screen.getByPlaceholderText('Reason (20 Characters Or More)'), {
    target: { value: `Daily Missions recovery 2026-12-06 case ${caseId}` },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Propose', exact: true }));
  expect(
    await screen.findByText(new RegExp('Adjustment ' + adjustmentId + ' · Approved'))
  ).toHaveClass('admin-error-banner');
  expect(readQueue).toHaveBeenCalledTimes(2);
});

it('proposes exactly the fixed KingFish debit and displays the live limit before any settlement', async () => {
  readReserve
    .mockResolvedValueOnce(reserve)
    .mockResolvedValue({ ...reserve, funding_status: 'proposed', funding_adjustment_id: caseId });
  render(<DiamondStaffDeskPage />);
  fireEvent.click(screen.getByRole('tab', { name: 'Adjustments' }));
  const box = await screen.findByRole('region', { name: 'KingFish correction reserve' });
  expect(within(box).getByText(/single-operation limit of 1,000,000/i)).toBeVisible();
  expect(within(box).getByText('Available for corrections').nextElementSibling).toHaveTextContent(
    '0 diamonds'
  );
  fireEvent.click(within(box).getByRole('button', { name: 'Propose KingFish reserve deposit' }));
  await waitFor(() =>
    expect(propose).toHaveBeenCalledExactlyOnceWith({
      targetKind: 'diamond_wallet',
      targetId: player,
      amount: -2000000,
      reason: reserve.deposit_reason,
    })
  );
  await screen.findByText(new RegExp(caseId + ' · Proposed', 'i'));
  expect(screen.queryByRole('button', { name: 'Propose KingFish reserve deposit' })).toBeNull();
});
it('displays the settled reserve and only the balance available after recorded payments', async () => {
  readReserve.mockResolvedValue({
    ...reserve,
    deposited: 2000000,
    spent: 12,
    remaining: 1999988,
    funding_status: 'settled',
    funding_adjustment_id: caseId,
  });
  render(<DiamondStaffDeskPage />);
  fireEvent.click(screen.getByRole('tab', { name: 'Adjustments' }));
  const box = await screen.findByRole('region', { name: 'KingFish correction reserve' });
  expect(within(box).getByText('Paid to players').nextElementSibling).toHaveTextContent(
    '12 diamonds'
  );
  expect(within(box).getByText('Available for corrections').nextElementSibling).toHaveTextContent(
    '1,999,988 diamonds'
  );
  expect(within(box).queryByRole('button')).toBeNull();
});
it('keeps the adjustment queue available if the reserve read fails and sends no deposit for a missing donor', async () => {
  readReserve
    .mockRejectedValueOnce(new Error('Reserve unavailable'))
    .mockResolvedValue({ ...reserve, donor_id: null });
  render(<DiamondStaffDeskPage />);
  fireEvent.click(screen.getByRole('tab', { name: 'Adjustments' }));
  expect(await screen.findByText(/Could Not Be Read: Reserve unavailable/i)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Propose', exact: true })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Retry', exact: true }));
  expect(
    await screen.findByRole('button', { name: 'Propose KingFish reserve deposit' })
  ).toBeDisabled();
  expect(propose).not.toHaveBeenCalled();
});
