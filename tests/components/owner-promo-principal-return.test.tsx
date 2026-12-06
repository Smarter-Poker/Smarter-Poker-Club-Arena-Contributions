import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cashierRecoveryRpc } from '../helpers/cashierRecoveryRpc';
import OwnerPromoPrincipalReturn from '../../src/components/wallet/OwnerPromoPrincipalReturn';
import OwnerWalletClaims from '../../src/components/wallet/OwnerWalletClaims';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const recovery = cashierRecoveryRpc();
const read = 'fn_owner_promo_principal_options';
const write = 'fn_owner_return_promo_principal';
const actorId = '11111111-1111-4111-8111-111111111111';
const clubId = '22222222-2222-4222-8222-222222222222';
const memberId = '33333333-3333-4333-8333-333333333333';
const unionId = '44444444-4444-4444-8444-444444444444';
const agentId = '55555555-5555-4555-8555-555555555555';
const grantId = '66666666-6666-4666-8666-666666666666';
const otherId = '77777777-7777-4777-8777-777777777777';
const onComplete = vi.fn();
const props = {
  actorId,
  clubId,
  memberId,
  sourceWallet: 'player_wallet',
  unionId,
  onComplete,
  actionClassName: 'action',
};
const grant = {
  grant_id: grantId,
  club_id: clubId,
  holder_id: memberId,
  source_wallet: 'player_wallet',
  destination: 'union_promo_wallet',
  destination_id: unionId,
  funding_name: 'Midway Union',
  grant_label: 'Signup',
  available_amount_text: '5.25',
  requestable_amount_text: '25.00',
  remaining_principal_text: '30.25',
};
const receipt = (args: Record<string, unknown>) => ({
  success: true,
  op_id: args.p_op_id,
  club_id: args.p_club_id,
  holder_id: args.p_member_id,
  union_id: args.p_union_id ?? unionId,
  submitted_union_id: args.p_union_id,
  source_wallet: args.p_wallet,
  grant_id: args.p_grant_id,
  destination: grant.destination,
  destination_id: grant.destination_id,
  status: 'partially_collected',
  requested_amount_text: '25',
  collected_amount_text: '5.25',
  outstanding_amount_text: '19.75',
});
const ok = (data: unknown) => ({ data, error: null });
const enter = async (value = '25') =>
  fireEvent.change(await screen.findByLabelText('Promo Principal To Return'), {
    target: { value },
  });
const dispatches = () => rpc.mock.calls.filter(([name]) => name === write);
const open = async () =>
  fireEvent.click(screen.getByRole('button', { name: 'Return Restricted Promo' }));
const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Return To Original Funder' }));
beforeEach(() => {
  onComplete.mockReset();
  rpc.mockReset();
  recovery.clear();
  rpc.mockImplementation(
    async (name, args) =>
      recovery.answer(name, args) ??
      (name === read ? ok([grant]) : name === write ? ok(receipt(args)) : ok([]))
  );
});
afterEach(cleanup);

it('returns the selected grant to the recorded original union and queues only its own future custody', async () => {
  render(<OwnerPromoPrincipalReturn {...props} />);
  expect(rpc).not.toHaveBeenCalled();
  await open();
  await enter();
  expect(rpc).toHaveBeenCalledWith(read, {
    p_club_id: clubId,
    p_member_id: memberId,
    p_wallet: 'player_wallet',
    p_union_id: unionId,
  });
  expect(
    screen.getByText(/Original Funder · Midway Union · Union Promo Wallet/)
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Available In This Wallet 5.25 · Available To Request 25/)
  ).toBeInTheDocument();
  expect(
    screen.getByText(/The Remainder Can Only Be Collected From This Grant/)
  ).toBeInTheDocument();
  submit();
  expect(
    await screen.findByText(
      /Collected 5.25 Into Midway Union · Union Promo Wallet. 19.75 Remains Due From This Grant In This Wallet/
    )
  ).toBeInTheDocument();
  expect(dispatches()).toHaveLength(1);
  expect(dispatches()[0][1]).toEqual({
    p_club_id: clubId,
    p_member_id: memberId,
    p_wallet: 'player_wallet',
    p_grant_id: grantId,
    p_amount: 25,
    p_union_id: unionId,
    p_reason: null,
    p_op_id: expect.any(String),
  });
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith(
    'fn_cashier_browser_recovery_ack',
    expect.objectContaining({ p_identity: dispatches()[0][1].p_op_id })
  );
});

it('requires a choice between grants; a club owner can return agent custody to a different original agent', async () => {
  rpc.mockImplementation(
    async (name, args) =>
      recovery.answer(name, args) ??
      (name === read
        ? ok(
            [
              grant,
              {
                ...grant,
                grant_id: otherId,
                destination: 'promo_wallet',
                destination_id: agentId,
                funding_name: 'River Fox',
              },
            ].map((g) => ({ ...g, source_wallet: 'agent_wallet' }))
          )
        : ok({ ...receipt(args), destination: 'promo_wallet', destination_id: agentId }))
  );
  render(<OwnerPromoPrincipalReturn {...props} sourceWallet="agent_wallet" unionId={undefined} />);
  await open();
  const select = await screen.findByRole('combobox', { name: 'Promo Grant' });
  expect(screen.queryByLabelText('Promo Principal To Return')).toBeNull();
  fireEvent.change(select, { target: { value: otherId } });
  expect(screen.getByText(/Original Funder · River Fox · Agent Promo Wallet/)).toBeInTheDocument();
  await enter('25.01');
  expect(screen.getByRole('button', { name: 'Return To Original Funder' })).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(/Exceeds This Grant/);
  expect(dispatches()).toHaveLength(0);
  await enter();
  submit();
  await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
  expect(dispatches()[0][1]).toMatchObject({
    p_grant_id: otherId,
    p_union_id: null,
    p_wallet: 'agent_wallet',
    p_member_id: memberId,
  });
});

it.each([
  'club_id',
  'holder_id',
  'union_id',
  'submitted_union_id',
  'grant_id',
  'source_wallet',
  'destination',
  'destination_id',
  'op_id',
  'requested_amount_text',
  'outstanding_amount_text',
  'status',
])(
  'retains the immutable operation after a mismatched %s and retries the same key',
  async (field) => {
    let calls = 0;
    const original = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, args) =>
      name !== write
        ? original(name, args)
        : ok(++calls === 1 ? { ...receipt(args), [field]: 'unknown' } : receipt(args))
    );
    render(<OwnerPromoPrincipalReturn {...props} />);
    await open();
    await enter();
    submit();
    await screen.findByText(/Receipt Unconfirmed/);
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Promo Principal To Return')).toBeDisabled();
    expect(rpc.mock.calls.some(([name]) => name === 'fn_cashier_browser_recovery_ack')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Retry Same Return' }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
    expect(dispatches()).toHaveLength(2);
    expect(dispatches()[0][1]).toEqual(dispatches()[1][1]);
  }
);

it('keeps exact large decimal amounts through custody and receipt accounting', async () => {
  const amount = '9007199254740993.27';
  const original = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (name, args) =>
    name === read
      ? ok([
          {
            ...grant,
            available_amount_text: '0',
            remaining_principal_text: amount,
            requestable_amount_text: amount,
          },
        ])
      : name === write
        ? ok({
            ...receipt(args),
            status: 'queued',
            requested_amount_text: amount,
            collected_amount_text: '0',
            outstanding_amount_text: amount,
          })
        : original(name, args)
  );
  render(<OwnerPromoPrincipalReturn {...props} />);
  await open();
  await enter(amount);
  submit();
  await waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
  expect(dispatches()[0][1].p_amount).toBe(amount);
  expect(screen.getByRole('status')).toHaveTextContent('9,007,199,254,740,993.27');
});

it('ignores a late read for another holder and hides restricted actions for a separate promo wallet', async () => {
  let finish!: (response: unknown) => void;
  rpc.mockImplementation(async (name, args) =>
    name === read && args.p_member_id === memberId
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : ok([])
  );
  const view = render(<OwnerPromoPrincipalReturn {...props} />);
  await open();
  await screen.findByText(/Reading Promo Grants/);
  view.rerender(<OwnerPromoPrincipalReturn {...props} memberId={otherId} />);
  await open();
  await screen.findByText('No Returnable Promo Grants In This Wallet.');
  finish(ok([grant]));
  await waitFor(() => expect(screen.queryByLabelText('Promo Principal To Return')).toBeNull());
  view.rerender(<OwnerPromoPrincipalReturn {...props} sourceWallet="member_promo_wallet" />);
  expect(screen.queryByText('Return Restricted Promo')).toBeNull();
});
it.each([
  { holder_id: otherId },
  { club_id: otherId },
  { source_wallet: 'agent_wallet' },
  { destination: 'club_bank' },
  { destination: 'club_promo_wallet', destination_id: otherId },
  { destination_id: otherId },
])('refuses an option outside the selected custody %#', async (change) => {
  rpc.mockResolvedValue(ok([{ ...grant, ...change }]));
  render(<OwnerPromoPrincipalReturn {...props} />);
  await open();
  expect(await screen.findByRole('alert')).toHaveTextContent(/Grants Could Not Be Read/);
  expect(screen.queryByLabelText('Promo Principal To Return')).toBeNull();
});
it('keeps grant history available after the grant closes or no options remain', async () => {
  rpc.mockResolvedValue(
    ok([
      {
        op_id: otherId,
        grant_id: grantId,
        holder_id: memberId,
        source_wallet: 'player_wallet',
        source: 'player_wallet',
        destination: 'promo_wallet',
        funding_name: 'River Fox',
        opened_at: '2026-12-06T05:00:00Z',
        status: 'unrecoverable',
        requested_amount: 25,
        collected_amount: 5.25,
        outstanding_amount: 0,
        unrecoverable_amount_text: '19.75',
      },
    ])
  );
  render(
    <OwnerWalletClaims clubId={clubId} memberName={() => 'Player Alias'} actionClassName="action" />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pending And Recent Claims' }));
  expect(
    await screen.findByText('Restricted Promo In Player Wallet To Agent Promo Wallet · River Fox')
  ).toBeInTheDocument();
  expect(screen.getByText('Grant ' + grantId)).toBeInTheDocument();
  expect(screen.getByText('Grant Closed With 19.75 Unrecoverable')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Release Remaining/ })).toBeNull();
});
