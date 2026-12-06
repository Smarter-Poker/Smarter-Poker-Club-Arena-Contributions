import { unionWalletIntentRpc } from './helpers/unionWalletIntentRpc';
/**
 * Union wallets must open and be able to send funds to any union member.
 *
 * Dan 2026-08-22: "WHEN OWNER, CO OWNER OR ADMIN CLICKS ON ANY OF THE WALLETS
 * IT SHOULD OPEN UP, AND THEY BE ABLE TO SEND CHIPS, DIAMONDS OR PROMO FUNDS
 * TO ANY MEMBER OF THE UNION." The tiles used to be static divs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

const UNION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const sourceState = vi.hoisted(() => ({
  clubError: null as null | { message: string },
  unionOwner: '',
}));

const rpc = vi.fn();
const durableIntents = unionWalletIntentRpc();
/** The roster is read in pages (.order().range()); one mocked page holds it all. */
function pageable(value: unknown) {
  const p: any = Promise.resolve(value);
  p.order = () => p;
  p.range = () => p;
  return p;
}
// The modal also loads a recent-sends feed via supabase.from(...); a thenable
// chain stub keeps that path alive without a real client.
const unionClubs = [
  { club_id: 'c-1', clubs: { name: 'Club JAQK' } },
  { club_id: 'c-2', clubs: { name: 'SHARK CLUB' } },
];
const fromChain = (table?: string) => {
  const chain: Record<string, unknown> = {};
  let projection = '';
  chain.select = (columns: string) => {
    projection = columns;
    return chain;
  };
  for (const m of ['eq', 'in', 'order', 'limit', 'contains']) {
    chain[m] = () => chain;
  }
  chain.then = (resolve: (v: { data: unknown[]; error: null | { message: string } }) => void) => {
    // Production grants club identity columns but protects financial columns.
    // Selecting the embedded clubs wildcard fails before RLS can return rows.
    const clubError =
      sourceState.clubError ||
      (projection.includes('(*)') ? { message: 'permission denied for table clubs' } : null);
    resolve({
      data:
        table === 'unions'
          ? [{ owner_id: sourceState.unionOwner }]
          : table === 'union_clubs' && !clubError
            ? unionClubs
            : [],
      error: table === 'union_clubs' ? clubError : null,
    });
  };
  return chain;
};
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) =>
      durableIntents.call(name, args, () => rpc(name, args)),
    from: (t: string) => fromChain(t),
  },
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: { id: '11111111-1111-4111-8111-111111111111' },
    isAuthenticated: true,
    isHydrating: false,
  }),
}));
const promoSend = vi.fn();
const sendToClub = vi.fn();
vi.mock('../src/services/UnionApiService', () => ({
  unionApi: {
    promoSend: (...a: unknown[]) => promoSend(...a),
    sendToClub: (...a: unknown[]) => sendToClub(...a),
  },
}));

import UnionWalletModal, { theClub } from '../src/components/union/UnionWalletModal';

const roster = [
  {
    user_id: 'u-1',
    username: 'danny',
    display_name: 'Danny',
    avatar_url: null,
    club_id: 'c-1',
    club_name: 'JAQK',
    member_role: 'owner',
    member_status: 'active',
  },
  {
    user_id: 'u-2',
    username: 'fish',
    display_name: 'Fish',
    avatar_url: null,
    club_id: 'c-2',
    club_name: 'SHARK',
    member_role: 'member',
    member_status: 'active',
  },
];

const base = {
  isOpen: true,
  onClose: vi.fn(),
  unionId: UNION_ID,
  walletKey: 'rake' as const,
  walletLabel: 'Weekly Rake Wallet',
  balance: 5000,
};

beforeEach(() => {
  durableIntents.clear();
  window.localStorage.clear();
  sourceState.clubError = null;
  sourceState.unionOwner = '';
  base.onClose.mockClear();
  rpc.mockReset();
  promoSend.mockReset();
  sendToClub.mockReset();
  promoSend.mockResolvedValue({ success: true });
  sendToClub.mockResolvedValue({ success: true });
  rpc.mockImplementation((fn: string) => {
    if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
    if (fn === 'fn_union_send_to_member')
      return Promise.resolve({ data: { success: true }, error: null });
    return Promise.resolve({ data: null, error: null });
  });
});

describe('UnionWalletModal', () => {
  it.each([
    ['chips', 'Fish', 'player_wallet', 'union_bank', 'u-2', 'c-2'],
    ['promo', 'Fish', 'member_promo_wallet', 'union_promo_wallet', 'u-2', 'c-2'],
    ['chips', 'Club JAQK', 'club_bank', 'union_bank', 'c-1', 'c-1'],
    ['promo', 'Club JAQK', 'club_promo_wallet', 'union_promo_wallet', 'c-1', 'c-1'],
  ] as const)(
    'queues owner recovery from the selected %s wallet for %s (%s)',
    async (key, name, source, destination, holder, club) => {
      sourceState.unionOwner = '11111111-1111-4111-8111-111111111111';
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation((fn: string, args: unknown) =>
        fn === 'fn_owner_wallet_claim_back'
          ? Promise.resolve({
              data: { success: true, collected_amount: 25, outstanding_amount: 2475.25 },
              error: null,
              status: 200,
            })
          : previous(fn, args)
      );
      render(<UnionWalletModal {...base} walletKey={key} />);
      fireEvent.click(await screen.findByText(new RegExp(`^${name}$`, 'i')));
      fireEvent.click(
        await screen.findByRole('button', { name: new RegExp(`pull back from ${name}`, 'i') })
      );
      if (source === 'member_promo_wallet')
        fireEvent.change(screen.getByLabelText('Claim From Wallet'), { target: { value: source } });
      fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '2500.25' } });
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^pull from ${name}$`, 'i') }));
      await waitFor(() =>
        expect(rpc).toHaveBeenCalledWith(
          'fn_owner_wallet_claim_back',
          expect.objectContaining({
            p_union_id: UNION_ID,
            p_club_id: club,
            p_from_user_id: holder,
            p_source: source,
            p_destination: destination,
            p_amount: 2500.25,
          })
        )
      );
      expect(await screen.findByRole('status')).toHaveTextContent(/2,475.25 remains due/i);
    }
  );

  it('opens original promotional grants for a player in the selected union and club', async () => {
    sourceState.unionOwner = '11111111-1111-4111-8111-111111111111';
    const previous = rpc.getMockImplementation()!;
    rpc.mockImplementation((name: string, args: unknown) =>
      name === 'fn_owner_promo_principal_options'
        ? Promise.resolve({ data: [], error: null })
        : previous(name, args)
    );
    render(<UnionWalletModal {...base} walletKey="chips" />);
    fireEvent.click(await screen.findByText('Fish'));
    fireEvent.click(await screen.findByRole('button', { name: /pull back from fish/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Return Restricted Promo' }));
    await screen.findByText('No Returnable Promo Grants In This Wallet.');
    expect(rpc).toHaveBeenCalledWith('fn_owner_promo_principal_options', {
      p_club_id: 'c-2',
      p_member_id: 'u-2',
      p_wallet: 'player_wallet',
      p_union_id: UNION_ID,
    });
    expect(rpc).not.toHaveBeenCalledWith('fn_owner_return_promo_principal', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'View Return History' }));
    expect(
      await screen.findByRole('button', { name: 'Pending And Recent Claims' })
    ).toBeInTheDocument();
  });

  it('keeps a union lead without ownership on the existing club-only pull route', async () => {
    render(<UnionWalletModal {...base} walletKey="chips" />);
    fireEvent.click(await screen.findByText('Fish'));
    expect(screen.getByRole('button', { name: /pull back - pick a club/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Return Restricted Promo' })).toBeNull();
    expect(rpc).not.toHaveBeenCalledWith('fn_owner_wallet_claim_back', expect.anything());
  });

  it('finds a retained wallet inside the selected club and holds it to claims', async () => {
    sourceState.unionOwner = '11111111-1111-4111-8111-111111111111';
    const previous = rpc.getMockImplementation()!;
    rpc.mockImplementation((fn: string, args: unknown) =>
      fn === 'fn_owner_claim_wallet_search'
        ? Promise.resolve({
            data: [
              {
                user_id: 'past',
                alias: 'Retained',
                username: 'archived',
                display_name: 'Private Profile Name',
                role: 'player',
                status: 'departed',
              },
            ],
            error: null,
          })
        : previous(fn, args)
    );
    render(<UnionWalletModal {...base} walletKey="chips" />);
    fireEvent.change(await screen.findByLabelText(/Owner Claim Directory/i), {
      target: { value: 'c-2' },
    });
    fireEvent.click(await screen.findByText('Retained'));
    expect(screen.queryByText('Private Profile Name')).toBeNull();
    expect(rpc).toHaveBeenCalledWith('fn_owner_claim_wallet_search', {
      p_union_id: UNION_ID,
      p_club_id: 'c-2',
      p_query: '',
    });
    expect(screen.getByRole('button', { name: /send out to retained/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /pull back from retained/i })).toBeEnabled();
  });

  it.each([
    ['chips', 'union', true],
    ['chips', 'club', false],
    ['chips', null, false],
    ['rake', 'union', false],
  ] as const)(
    'opens mint only for an authorized union bank (%s, %s)',
    async (walletKey, allowed, shown) => {
      const onMint = vi.fn();
      const previous = rpc.getMockImplementation()!;
      rpc.mockImplementation((name: string, args?: unknown) =>
        name === 'fn_cashier_mint_scope'
          ? Promise.resolve({ data: allowed, error: null })
          : previous(name, args)
      );
      render(<UnionWalletModal {...base} walletKey={walletKey} onMint={onMint} />);
      if (walletKey === 'chips')
        await waitFor(() =>
          expect(rpc).toHaveBeenCalledWith('fn_cashier_mint_scope', { p_club_id: UNION_ID })
        );
      if (shown) {
        const mint = await screen.findByRole('button', { name: 'Mint', exact: true });
        fireEvent.click(mint);
        expect(onMint).toHaveBeenCalledOnce();
      } else {
        expect(screen.queryByRole('button', { name: 'Mint', exact: true })).toBeNull();
        expect(onMint).not.toHaveBeenCalled();
      }
    }
  );
  it('prints the chip wallet to cents while transaction amounts retain their ledger format', async () => {
    render(<UnionWalletModal {...base} balance={1000} />);
    expect(await screen.findByText('1,000.00 Chips')).toBeTruthy();
    expect(screen.getByText('Weekly Rake Wallet Balance 1,000.00')).toBeTruthy();
    expect(screen.queryByText('1K')).toBeNull();
  });

  it('loads the union-wide roster with roles when opened', async () => {
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Danny')).toBeTruthy());
    expect(rpc).toHaveBeenCalledWith('fn_union_player_directory', { p_union_id: UNION_ID });
    expect(screen.getByText('Owner')).toBeTruthy();
    expect(screen.getByText('Member')).toBeTruthy();
    expect(screen.getByText('SHARK')).toBeTruthy();
  });

  it('fails the wallet directory closed and exposes a retry when club wallets cannot load', async () => {
    sourceState.clubError = { message: 'network unavailable' };
    render(<UnionWalletModal {...base} />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load club wallets/i);
    expect(screen.getByRole('button', { name: 'Retry Directory' })).toBeVisible();
    expect(screen.getByRole('button', { name: /pick a member or club/i })).toBeDisabled();
  });

  it('sends chips from the wallet that was clicked', async () => {
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());

    fireEvent.click(screen.getByText('Fish'));

    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_union_send_to_member',
        expect.objectContaining({
          p_union_id: UNION_ID,
          p_target_user_id: 'u-2',
          p_kind: 'chips',
          p_amount: 250,
          p_source_wallet: 'rake', // the wallet the manager opened
          p_op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        })
      )
    );
    /* FLAKE, fixed 2026-08-26. This was a SYNCHRONOUS `getByRole('status')`
       immediately after the waitFor above — but that waitFor settles the moment
       the RPC has been CALLED, while the banner only renders once the promise
       resolves and the state update flushes. Locally the microtask always won
       that race; under CI load it lost, and the run that caught it took a
       green PR to red with `Unable to find an accessible element with the role
       "status"`. Await the element itself rather than the call that precedes
       it. */
    expect((await screen.findByRole('status')).textContent).toMatch(/sent 250/i);
  });

  it('sends diamonds without a source wallet', async () => {
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());

    fireEvent.click(screen.getByText('Fish'));
    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Diamonds' }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_union_send_to_member',
        expect.objectContaining({ p_kind: 'diamonds', p_source_wallet: null })
      )
    );
  });

  it('stays open and shows the refusal when the server says no', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      return Promise.resolve({
        data: { success: false, error: 'Insufficient balance in the selected union wallet.' },
        error: null,
      });
    });
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());

    fireEvent.click(screen.getByText('Fish'));

    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    /* Within the figure on screen (5,000), so the screen lets it go and the
       SERVER is the one refusing: another session may have drained the wallet
       since the balance was read. Over-balance amounts never reach the RPC;
       the launch-audit cases below pin that. */
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '4000' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toMatch(/insufficient/i);
    expect(base.onClose).not.toHaveBeenCalled();
  });

  describe('launch audit D-07 / D-15: the amount is validated before anything is sent', () => {
    it('refuses an over-balance member send on the screen and never prints a negative figure', async () => {
      render(<UnionWalletModal {...base} />);
      await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
      fireEvent.click(screen.getByText('Fish'));
      fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
      fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '9000' } });

      expect(screen.getByRole('alert').textContent).toBe('This Wallet Only Holds 5,000.00.');
      expect(screen.queryByText(/Would Hold/)).toBeNull();
      expect(document.body.textContent).not.toMatch(/-4,000/);
      const plate = screen.getByRole('button', { name: /send to fish/i });
      expect((plate as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(plate);
      expect(rpc).not.toHaveBeenCalledWith('fn_union_send_to_member', expect.anything());
    });

    it.each([
      ['10.005', 'Enter An Amount In Whole Cents.'],
      ['1e3', 'Enter An Amount In Whole Cents.'],
      ['-5', 'Enter An Amount Greater Than Zero.'],
    ])('refuses the spelling %s', async (typed, sentence) => {
      render(<UnionWalletModal {...base} />);
      await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
      fireEvent.click(screen.getByText('Fish'));
      fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
      fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: typed } });
      expect(screen.getByRole('alert').textContent).toBe(sentence);
      expect(
        (screen.getByRole('button', { name: /send to fish/i }) as HTMLButtonElement).disabled
      ).toBe(true);
      expect(rpc).not.toHaveBeenCalledWith('fn_union_send_to_member', expect.anything());
    });

    it('still accepts a plain amount to the cent', async () => {
      render(<UnionWalletModal {...base} />);
      await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
      fireEvent.click(screen.getByText('Fish'));
      fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
      fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '12.50' } });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText(/Would Hold 4,987\.50 Afterwards/)).toBeTruthy();
    });
  });

  it('retires the key after a definitive business refusal', async () => {
    let sendAttempt = 0;
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_send_to_member') {
        sendAttempt += 1;
        return Promise.resolve({
          data:
            sendAttempt === 1
              ? { success: false, error: 'Insufficient balance.' }
              : { success: true },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    fireEvent.click(screen.getByText('Fish'));
    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));
    await screen.findByRole('status');

    const sends = rpc.mock.calls.filter(([fn]) => fn === 'fn_union_send_to_member');
    expect((sends[1][1] as { p_op_id: string }).p_op_id).not.toBe(
      (sends[0][1] as { p_op_id: string }).p_op_id
    );
  });

  it('reuses the member-send operation id after a lost response and a remount', async () => {
    let sendAttempt = 0;
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_send_to_member') {
        sendAttempt += 1;
        if (sendAttempt === 1) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve({ data: { success: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const firstView = render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    fireEvent.click(screen.getByText('Fish'));
    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));
    await screen.findByRole('alert');

    const firstSend = rpc.mock.calls.find(([fn]) => fn === 'fn_union_send_to_member');
    const firstOpId = (firstSend?.[1] as { p_op_id?: string })?.p_op_id;
    expect(firstOpId).toMatch(/^[0-9a-f-]{36}$/);
    firstView.unmount();

    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    fireEvent.click(screen.getByText('Fish'));
    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));
    expect((await screen.findByRole('status')).textContent).toMatch(/sent 250/i);

    const sends = rpc.mock.calls.filter(([fn]) => fn === 'fn_union_send_to_member');
    expect(sends).toHaveLength(2);
    expect((sends[1][1] as { p_op_id: string }).p_op_id).toBe(firstOpId);
  });

  it('cannot be dismissed while a money response is unresolved', async () => {
    let settle!: (value: { data: { success: true }; error: null }) => void;
    const pending = new Promise<{ data: { success: true }; error: null }>((resolve) => {
      settle = resolve;
    });
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_send_to_member') return pending;
      return Promise.resolve({ data: null, error: null });
    });

    render(<UnionWalletModal {...base} />);
    await screen.findByText('Fish');
    fireEvent.click(screen.getByText('Fish'));
    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(base.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/wait for the current money move/i);
    settle({ data: { success: true }, error: null });
    await screen.findByRole('status');
  });

  it('sends safely through server recovery when browser storage is unavailable', async () => {
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    try {
      render(<UnionWalletModal {...base} />);
      await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
      fireEvent.click(screen.getByText('Fish'));
      fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
      fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '250' } });
      fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));

      expect(await screen.findByRole('status')).toHaveTextContent(/sent 250/i);
      expect(rpc).toHaveBeenCalledWith(
        'fn_union_send_to_member',
        expect.objectContaining({ p_op_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
      );
    } finally {
      setItem.mockRestore();
    }
  });

  it('cannot send until a member and a positive amount are chosen', async () => {
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    const btn = screen.getByRole('button', { name: /pick a member/i });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  /* THE 2026-09-05 BUG, AS A TEST. Dan opened the Promo Wallet, picked a club,
     sent 5,000, and the modal called sendToClub - union BANK to club BANK.
     The promo wallet must reach the club's PROMO wallet through promoSend,
     and the bank route must never be taken from the promo wallet. */
  it('sends from the promo wallet to a club through promoSend, never sendToClub', async () => {
    render(<UnionWalletModal {...base} walletKey="promo" walletLabel="Promo Wallet" />);
    await waitFor(() => expect(screen.getByText('Club JAQK')).toBeTruthy());
    expect(screen.getAllByText('Club Promo Wallet').length).toBe(2);

    fireEvent.click(screen.getByText('Club JAQK'));

    fireEvent.click(screen.getByRole('button', { name: /send out to club jaqk/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: /send to club jaqk/i }));

    await waitFor(() =>
      expect(promoSend).toHaveBeenCalledWith(
        UNION_ID,
        5000,
        'club',
        'c-1',
        expect.any(String),
        expect.stringMatching(/^[0-9a-f-]{36}$/)
      )
    );
    expect(sendToClub).not.toHaveBeenCalled();
    expect((await screen.findByRole('status')).textContent).toMatch(/promo wallet/i);
  });

  it('reuses the caller-owned API key when a promo-send response is lost', async () => {
    promoSend
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ success: true, promoAfter: 4500 });
    render(<UnionWalletModal {...base} walletKey="promo" walletLabel="Promo Wallet" />);
    await waitFor(() => expect(screen.getByText('Club JAQK')).toBeTruthy());
    fireEvent.click(screen.getByText('Club JAQK'));
    fireEvent.click(screen.getByRole('button', { name: /send out to club jaqk/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /send to club jaqk/i }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: /send to club jaqk/i }));
    await screen.findByRole('status');

    expect(promoSend).toHaveBeenCalledTimes(2);
    expect(promoSend.mock.calls[0][5]).toMatch(/^[0-9a-f-]{36}$/);
    expect(promoSend.mock.calls[1][5]).toBe(promoSend.mock.calls[0][5]);
  });

  it('sends from the union bank to a club through sendToClub, into the Club Bank', async () => {
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('SHARK CLUB')).toBeTruthy());
    expect(screen.getAllByText('Club Bank').length).toBe(2);

    fireEvent.click(screen.getByText('SHARK CLUB'));

    fireEvent.click(screen.getByRole('button', { name: /send out to shark club/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: /send to shark club/i }));

    await waitFor(() =>
      expect(sendToClub).toHaveBeenCalledWith(
        UNION_ID,
        'c-2',
        250,
        expect.any(String),
        expect.stringMatching(/^[0-9a-f-]{36}$/)
      )
    );
    expect(promoSend).not.toHaveBeenCalled();
  });

  it('refuses a club send from the rake wallet instead of drawing on the bank in silence', async () => {
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Club JAQK')).toBeTruthy());
    const row = screen.getByText('Club JAQK').closest('button') as HTMLButtonElement;
    expect(row.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(row);
    expect(
      (screen.getByRole('button', { name: /pick a member/i }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(sendToClub).not.toHaveBeenCalled();
    expect(promoSend).not.toHaveBeenCalled();
  });

  it('discards a ledger page that arrives for the wallet that was open before (launch audit D-06)', async () => {
    let releaseRake: (v: unknown) => void = () => {};
    const rakePage = new Promise((resolve) => {
      releaseRake = resolve;
    });
    const page = (category: string, total: number) => ({
      data: {
        authorized: true,
        total,
        totals: { in: 0, out: 1, net: -1 },
        rows: [
          {
            id: `${category}-1`,
            created_at: '2026-09-05T03:07:38Z',
            amount: 1,
            direction: 'out',
            category,
            notes: null,
            balance_after: 1,
            counterparty_type: 'club',
            counterparty_name: 'Club JAQK',
            actor_name: 'KingFish',
          },
        ],
      },
      error: null,
    });
    rpc.mockImplementation((fn: string, args: { p_wallet?: string }) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_promo_wallet_ledger')
        return args.p_wallet === 'rake_wallet'
          ? rakePage
          : Promise.resolve(page('promo_to_club', 7));
      return Promise.resolve({ data: null, error: null });
    });
    const view = render(
      <UnionWalletModal {...base} walletKey="rake" walletLabel="Weekly Rake Wallet" />
    );
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Ledger' }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_promo_wallet_ledger',
        expect.objectContaining({ p_wallet: 'rake_wallet' })
      )
    );

    view.rerender(<UnionWalletModal {...base} walletKey="promo" walletLabel="Promo Wallet" />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    // The reset put the count back to 0 before the promo page answered.
    fireEvent.click(screen.getByRole('button', { name: 'Ledger' }));
    expect(await screen.findByText('Promo To Club')).toBeTruthy();
    expect(screen.getByText(/7 Entries/)).toBeTruthy();

    await act(async () => {
      releaseRake(page('rake_to_union', 99));
      await Promise.resolve();
    });
    expect(screen.queryByText('Rake To Union')).toBeNull();
    expect(screen.queryByText(/99 Entries/)).toBeNull();
    expect(screen.getByText(/7 Entries/)).toBeTruthy();
  });

  it('has a ledger tab that reads fn_promo_wallet_ledger for the open wallet', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_promo_wallet_ledger')
        return Promise.resolve({
          data: {
            authorized: true,
            total: 1,
            totals: { in: 0, out: 5000, net: -5000 },
            rows: [
              {
                id: 'l-1',
                created_at: '2026-09-05T03:07:38Z',
                amount: 5000,
                direction: 'out',
                category: 'promo_to_club',
                notes: 'Promo Wallet To Club Promo Wallet',
                balance_after: 32482.58,
                counterparty_type: 'club',
                counterparty_name: 'Club JAQK',
                actor_name: 'KingFish',
              },
            ],
          },
          error: null,
        });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="promo" walletLabel="Promo Wallet" />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Ledger' }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_promo_wallet_ledger',
        expect.objectContaining({
          p_scope: 'union',
          p_scope_id: UNION_ID,
          p_wallet: 'promo_wallet',
        })
      )
    );
    expect(await screen.findByText('Promo To Club')).toBeTruthy();
    expect(screen.getByText('To Club JAQK')).toBeTruthy();
    // the row amount, and the Net total beneath the tab, both carry the sign
    expect(screen.getAllByText('-5,000').length).toBe(2);
    expect(screen.getByText('Wallet After 32,482.58')).toBeTruthy();
  });

  /* THE PULL TAB, ONE TAB OVER FROM THE SEND BUG. Opened on the promo
     wallet it used to call fn_union_clawback_from_club - club Club Bank to
     union bank - and grew the promo figure on screen. A promo pull now comes
     back from the club PROMO wallet, op-keyed; a bank pull stays on the bank
     RPC and carries an op id too. */
  it('pulls from the club promo wallet when opened on the promo wallet', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_clawback_promo_from_club')
        return Promise.resolve({ data: { success: true, promo_after: 33000 }, error: null });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="promo" walletLabel="Promo Wallet" />);
    await waitFor(() => expect(screen.getByText('Club JAQK')).toBeTruthy());
    expect(screen.getAllByText('Into The Club Promo Wallet').length).toBe(2);
    fireEvent.click(screen.getByText('Club JAQK'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from club jaqk/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /pull from club jaqk/i }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_union_clawback_promo_from_club',
        expect.objectContaining({
          p_union_id: UNION_ID,
          p_club_id: 'c-1',
          p_amount: 400,
          p_op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        })
      )
    );
    expect(rpc).not.toHaveBeenCalledWith('fn_union_clawback_from_club', expect.anything());
    expect((await screen.findByRole('status')).textContent).toMatch(/promo wallet/i);
    expect(screen.getByText('33,000.00')).toBeTruthy();
  });

  it('pulls from the club bank when opened on the union bank, with an op id', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_clawback_from_club')
        return Promise.resolve({ data: { success: true, union_balance: 70000 }, error: null });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('SHARK CLUB')).toBeTruthy());
    fireEvent.click(screen.getByText('SHARK CLUB'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from shark club/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /pull from shark club/i }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_union_clawback_from_club',
        expect.objectContaining({ p_club_id: 'c-2', p_amount: 10, p_op_id: expect.any(String) })
      )
    );
    expect(await screen.findByText('70,000.00')).toBeTruthy();
  });

  /* Dan, 2026-10-21: in the Union Bank a selected club must show its balance.
     Club money columns are withheld from the browser, so the balances come
     from fn_union_club_bank_balances (union owner and union leads only). */
  it('shows each club bank balance and refuses a pull past the opening grant floor', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_club_bank_balances')
        return Promise.resolve({
          data: [
            { club_id: 'c-1', club_bank: 250000, club_promo: 0, pull_floor: 100000 },
            { club_id: 'c-2', club_bank: 4321.5, club_promo: 12, pull_floor: 0 },
          ],
          error: null,
        });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('250,000.00')).toBeTruthy());
    expect(screen.getByText('4,321.50')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('fn_union_club_bank_balances', { p_union_id: UNION_ID });
    fireEvent.click(screen.getByText('Club JAQK'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from club jaqk/i }));
    expect(screen.getByText('Club Bank Balance')).toBeTruthy();
    expect(
      screen.getByText('Pullable 150,000.00. The 100,000.00 Opening Grant Stays In The Club.')
    ).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '200000' } });
    expect(
      await screen.findByText(
        'At Most 150,000.00 Can Be Pulled. The 100,000.00 Opening Grant Stays In The Club.'
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /pull from club jaqk/i }));
    expect(rpc).not.toHaveBeenCalledWith('fn_union_clawback_from_club', expect.anything());
  });

  it('still lists the clubs, without figures, when the balances are refused', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_club_bank_balances')
        return Promise.resolve({ data: null, error: { message: 'union lead access required' } });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('SHARK CLUB')).toBeTruthy());
    expect(screen.queryByText('Could Not Load Club Wallets.')).toBeNull();
    expect(screen.queryByText('0.00')).toBeNull();
  });

  /* Dan, 2026-10-22: a confirmed pull or send toasts and closes the Union
     Bank by itself, and a club named "The ..." is never "The The ...". */
  it('closes itself after a confirmed pull, naming a "The" club once', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_clawback_from_club')
        return Promise.resolve({ data: { success: true, union_balance: 70000 }, error: null });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('SHARK CLUB')).toBeTruthy());
    fireEvent.click(screen.getByText('SHARK CLUB'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from shark club/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /pull from shark club/i }));
    await waitFor(() => expect(base.onClose).toHaveBeenCalledTimes(1));
    expect(theClub('The Felt Society')).toBe('The Felt Society');
    expect(theClub('KINGS CLUB')).toBe('The KINGS CLUB');
  });

  it('stays open with the reason when a pull is refused', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_clawback_from_club')
        return Promise.resolve({
          data: { success: false, error: 'insufficient treasury' },
          error: null,
        });
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('SHARK CLUB')).toBeTruthy());
    fireEvent.click(screen.getByText('SHARK CLUB'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from shark club/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /pull from shark club/i }));
    expect(await screen.findByText('Club Has Insufficient Treasury Balance')).toBeTruthy();
    expect(base.onClose).not.toHaveBeenCalled();
  });

  it('reuses the clawback operation id after an ambiguous transport failure', async () => {
    let clawbackAttempt = 0;
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_clawback_from_club') {
        clawbackAttempt += 1;
        if (clawbackAttempt === 1) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve({ data: { success: true, union_balance: 5010 }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    render(<UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" />);
    await waitFor(() => expect(screen.getByText('SHARK CLUB')).toBeTruthy());
    fireEvent.click(screen.getByText('SHARK CLUB'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from shark club/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /pull from shark club/i }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: /pull from shark club/i }));
    await screen.findByRole('status');

    const calls = rpc.mock.calls.filter(([fn]) => fn === 'fn_union_clawback_from_club');
    expect(calls).toHaveLength(2);
    expect((calls[0][1] as { p_op_id: string }).p_op_id).toMatch(/^[0-9a-f-]{36}$/);
    expect((calls[1][1] as { p_op_id: string }).p_op_id).toBe(
      (calls[0][1] as { p_op_id: string }).p_op_id
    );
  });

  it('treats a duplicate clawback response as the confirmed earlier operation', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') return pageable({ data: roster, error: null });
      if (fn === 'fn_union_clawback_from_club') {
        return Promise.resolve({
          data: { success: false, duplicate: true, error: 'operation already processed' },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });
    const onSent = vi.fn();
    render(
      <UnionWalletModal {...base} walletKey="chips" walletLabel="Union Bank" onSent={onSent} />
    );
    await screen.findByText('SHARK CLUB');
    fireEvent.click(screen.getByText('SHARK CLUB'));
    fireEvent.click(screen.getByRole('button', { name: /pull back from shark club/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /pull from shark club/i }));

    expect(await screen.findByRole('status')).toHaveTextContent(/already processed/i);
    expect(onSent).toHaveBeenCalledOnce();
  });

  it('refuses a pull from the rake wallet instead of pulling into the bank in silence', async () => {
    render(<UnionWalletModal {...base} />);
    await waitFor(() => expect(screen.getByText('Club JAQK')).toBeTruthy());
    const row = screen.getByText('Club JAQK').closest('button') as HTMLButtonElement;
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getAllByText('Not Available From Here').length).toBeGreaterThan(0);
    expect(rpc).not.toHaveBeenCalledWith('fn_union_clawback_from_club', expect.anything());
  });

  it('defaults the promo wallet to sending promo funds', async () => {
    render(<UnionWalletModal {...base} walletKey="promo" walletLabel="Promo Wallet" />);
    await waitFor(() => expect(screen.getByText('Fish')).toBeTruthy());

    fireEvent.click(screen.getByText('Fish'));

    fireEvent.click(screen.getByRole('button', { name: /send out to fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: /send to fish/i }));

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_union_send_to_member',
        expect.objectContaining({ p_kind: 'promo' })
      )
    );
  });
});
