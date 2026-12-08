import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JoinClubModal from '../../src/components/modals/JoinClubModal';
import { ToastProvider } from '../../src/components/common/Toast';
import { ClubJoinService } from '../../src/services/ClubJoinService';
import { shortInviteUrl } from '../../src/services/ClubInviteService';

const api = vi.hoisted(() => ({ rpc: vi.fn(), session: vi.fn(), decode: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { rpc: api.rpc, auth: { getSession: api.session } },
}));
vi.mock('../../src/utils/decodeClubInviteQr', () => ({ decodeClubInviteQr: api.decode }));
vi.mock('../../src/services/ClubEntryTrustService', () => ({
  ClubEntryTrustService: { track: vi.fn() },
}));
vi.mock('../../src/services/ArenaContextService', () => ({ getArenaContext: async () => null }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../../src/lib/pushNudgePolicy', () => ({ requestPushNudge: vi.fn() }));

const clubId = '11111111-1111-4111-8111-111111111111';
const code = 'ACE2345';
const sharedUrl = () => shortInviteUrl(code);
const path = (ref: string, invite = code, id = clubId) =>
  `/hub/club-arena/invite/${id}?ref=${ref}&i=${invite}`;
const pendingKey = 'club-arena:pending-join:v1';
let resolution: unknown, claim: unknown;
let membership: string | null;

function mount() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <JoinClubModal isOpen onClose={vi.fn()} />
      </ToastProvider>
    </MemoryRouter>
  );
}
function paste(value: string) {
  fireEvent.paste(screen.getByRole('textbox', { name: 'Club Code' }), {
    clipboardData: { getData: () => value },
  });
}
function rpcNames() {
  return api.rpc.mock.calls.map(([name]) => name);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  resolution = { found: true, join_path: path('22222') };
  claim = { success: true, status: 'verified', join_path: path('33333', 'ABC5678') };
  membership = null;
  api.session.mockResolvedValue({ data: { session: { user: { id: 'current-player' } } } });
  api.rpc.mockImplementation(async (name: string) => {
    switch (name) {
      case 'fn_club_invite_resolve':
        return { data: resolution };
      case 'fn_preview_club_join':
        return {
          data: {
            found: true,
            id: clubId,
            club_id: 48291,
            name: 'Royal Club',
            membership_status: membership,
          },
        };
      case 'fn_club_invite_claim':
        return { data: claim };
      case 'fn_join_club_atomic':
        return {
          data: {
            success: true,
            status: 'active',
            club: { id: clubId, club_id: 48291, name: 'Royal Club' },
          },
        };
      default:
        throw new Error(`Unexpected RPC ${name}`);
    }
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Join Club shared invitations', () => {
  it.each(['field', 'clipboard', 'QR'])(
    'previews the %s import and uses the server-winning sender after confirmation',
    async (entry) => {
      membership = entry === 'QR' ? 'pending' : entry === 'field' ? 'active' : null;
      const { container } = mount();
      if (entry === 'field') paste(sharedUrl());
      else if (entry === 'clipboard') {
        vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(sharedUrl());
        fireEvent.click(screen.getByRole('button', { name: 'Paste Invitation' }));
      } else {
        api.decode.mockResolvedValue(sharedUrl());
        const file = new File(['fixture'], 'invite.png', { type: 'image/png' });
        fireEvent.change(container.querySelector('input[type=file]')!, {
          target: { files: [file] },
        });
        await waitFor(() => expect(api.decode).toHaveBeenCalledWith(file));
      }
      const confirm = await screen.findByRole('button', { name: 'Confirm Join Royal Club' });
      expect(rpcNames()).toEqual(['fn_club_invite_resolve', 'fn_preview_club_join']);
      expect(api.rpc).toHaveBeenCalledWith('fn_club_invite_resolve', {
        p_code: code,
        p_count_click: false,
      });
      expect(localStorage.getItem(pendingKey)).toBeNull();
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(rpcNames()).toEqual([
          'fn_club_invite_resolve',
          'fn_preview_club_join',
          'fn_club_invite_claim',
          'fn_join_club_atomic',
        ])
      );
      expect(api.rpc).toHaveBeenCalledWith(
        'fn_join_club_atomic',
        expect.objectContaining({ p_identifier: clubId, p_referral_code: '33333' })
      );
    }
  );
  it('enters an established membership after the server declines late attribution, without joining again', async () => {
    membership = 'active';
    claim = {
      success: true,
      status: 'already_member',
      club: { id: clubId, club_id: 48291, name: 'Royal Club' },
    };
    mount();
    paste(sharedUrl());
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Join Royal Club' }));
    await waitFor(() => expect(rpcNames()).toContain('fn_club_invite_claim'));
    expect(rpcNames()).not.toContain('fn_join_club_atomic');
    expect(localStorage.getItem(pendingKey)).toBeNull();
  });

  it.each([true, false])(
    'retains a browser first touch only for its own club (same club %s)',
    async (sameClub) => {
      const firstSeen = Date.now() - 3600_000;
      localStorage.setItem('sp-club-invite', JSON.stringify({ code: 'ABC5678', firstSeen }));
      const normalRpc = api.rpc.getMockImplementation()!;
      api.rpc.mockImplementation((name, args) =>
        name === 'fn_club_invite_resolve' && args.p_code === 'ABC5678'
          ? Promise.resolve({
              data: {
                found: true,
                join_path: path('33333', 'ABC5678', sameClub ? clubId : 'other-club'),
              },
            })
          : normalRpc(name, args)
      );
      mount();
      paste(sharedUrl());
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm Join Royal Club' }));
      await waitFor(() => expect(rpcNames()).toContain('fn_join_club_atomic'));
      expect(api.rpc).toHaveBeenCalledWith(
        'fn_club_invite_claim',
        expect.objectContaining({
          p_code: sameClub ? 'ABC5678' : code,
          ...(sameClub ? { p_first_clicked_at: new Date(firstSeen).toISOString() } : {}),
        })
      );
    }
  );
  it('rejects foreign URLs and clears the preceding verified target', async () => {
    mount();
    paste(sharedUrl());
    await screen.findByRole('button', { name: 'Confirm Join Royal Club' });
    paste('https://example.org/i/ACE2345');
    expect(screen.getByRole('button', { name: 'Verify A Club Code' })).toBeDisabled();
    expect(rpcNames()).toEqual(['fn_club_invite_resolve', 'fn_preview_club_join']);
  });
  it('discards a stale lookup when the input changes', async () => {
    let finish!: (value: { data: unknown }) => void;
    api.rpc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    mount();
    paste(sharedUrl());
    await waitFor(() => expect(api.rpc).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('textbox', { name: 'Club Code' }), {
      target: { value: '12' },
    });
    await act(async () => finish({ data: resolution }));
    expect(screen.getByRole('button', { name: 'Verify A Club Code' })).toBeDisabled();
    expect(rpcNames()).not.toContain('fn_club_invite_claim');
  });
  it('leaves an unavailable invite unconfirmed', async () => {
    resolution = { found: false, reason: 'club_unavailable' };
    mount();
    paste(sharedUrl());
    await screen.findByText('No Club Was Found For That Code.');
    expect(screen.getByRole('button', { name: 'Verify A Club Code' })).toBeDisabled();
    expect(rpcNames()).toEqual(['fn_club_invite_resolve']);
  });
  it.each([
    { success: false, code: 'expired' },
    { success: false, code: 'self_referral' },
    { success: false, code: 'disabled' },
    { success: true, status: 'blocked', join_path: path('33333') },
    { success: true, status: 'verified', join_path: path('33333', code, 'another-club') },
  ])('refuses a rejected or mismatched claim (%j)', async (result) => {
    claim = result;
    expect(
      (await ClubJoinService.join({ identifier: clubId, invite: { code, firstSeen: Date.now() } }))
        .success
    ).toBe(false);
    expect(rpcNames()).toEqual(['fn_club_invite_claim']);
    expect(localStorage.getItem(pendingKey)).toBeNull();
  });
  it('retries an interrupted confirmation with the original invitation, account and request ID', async () => {
    api.rpc.mockRejectedValueOnce(new Error('Connection interrupted'));
    await expect(
      ClubJoinService.join({ identifier: clubId, invite: { code, firstSeen: Date.now() } })
    ).rejects.toThrow();
    const stored = JSON.parse(localStorage.getItem(pendingKey)!);
    const firstClaim = api.rpc.mock.calls[0][1];
    api.session.mockResolvedValueOnce({ data: { session: { user: { id: 'different-player' } } } });
    expect((await ClubJoinService.resumePending())?.success).toBe(false);
    expect(rpcNames()).toEqual(['fn_club_invite_claim']);
    expect((await ClubJoinService.resumePending())?.success).toBe(true);
    expect(api.rpc.mock.calls[1]).toEqual(['fn_club_invite_claim', firstClaim]);
    expect(api.rpc).toHaveBeenCalledWith(
      'fn_join_club_atomic',
      expect.objectContaining({ p_request_id: stored.requestId, p_referral_code: '33333' })
    );
    expect(localStorage.getItem(pendingKey)).toBeNull();
  });
  it('recognizes canonical shares and legacy forms while refusing foreign and malformed links', () => {
    for (const value of [
      sharedUrl(),
      'https://smarter.poker/i/ace2345',
      '/i/ACE2345',
      path('22222'),
    ])
      expect(ClubJoinService.parseInput(value)).toEqual({ inviteCode: code });
    for (const value of [
      'https://example.org/invite/48291',
      'https://example.org/?c=48291',
      'https://smarter.poker/help?c=48291',
      'https://user@smarter.poker/i/ACE2345',
      '/i/INVALID',
      '/invite/x?i=bad',
      '/i/bad?c=48291',
    ])
      expect(ClubJoinService.parseInput(value)).toBeNull();
    expect(ClubJoinService.parseInput('48291')).toEqual({
      identifier: '48291',
      referralCode: null,
    });
    for (const value of [
      '/?c=48291&ref=55555',
      '?c=48291&ref=55555',
      'clubs?join=true&c=48291&ref=55555',
      '/clubs-list?c=48291&ref=55555',
      'https://smarter.poker/hub/club-arena/clubs-list/?c=48291&ref=55555',
      '/join?c=48291&ref=55555',
      '/invite?c=48291&ref=55555',
    ]) {
      expect(ClubJoinService.parseInput(value)).toEqual({
        identifier: '48291',
        referralCode: '55555',
      });
    }
    expect(ClubJoinService.parseInput('/invite/river-room?ref=55555')).toEqual({
      identifier: 'river-room',
      referralCode: '55555',
    });
  });
});
