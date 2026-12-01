/**
 * THE PLAYER RECORD KEEPS ITS VERIFIED STATE (2026-11-29)
 *
 * Dan: Player Management "KEEPS RESETTING" and glitches over and over. Beside
 * the refresh storm (tests/player-record-automatic-refreshes-wait-for-the-floor.law.test.tsx)
 * the audit found the record freezing, flickering or throwing away what it had:
 *
 * - R3: a signal during the first read aborted it and started it again.
 * - R5: identity, role and presence were taken from the first read for ever,
 *   so a transfer to another agent left "Upline Agent" on the old agent and a
 *   role change by another operator left the old role badge.
 * - R7: a failed background role read removed the Role section and its drafts.
 * - R9: "Today" kept reading the day the page was opened after Chicago midnight.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.unmock('../../src/core/MasterBus');

type Channel = {
  channelName?: string | null;
  enabled?: boolean;
  onPayload: (value: unknown) => void;
  onSubscriptionStatus?: (status: string) => void;
};

const MEMBER = '11111111-1111-4111-8111-111111111111';
const CLUB = '22222222-2222-4222-8222-222222222222';

const state = vi.hoisted(() => ({
  broadcasts: new Map<string, Channel>(),
  memberChannel: null as Channel | null,
  getMemberDetail: vi.fn(),
  getDownline: vi.fn(),
  getGrantableRoles: vi.fn(),
  roleError: null as Error | null,
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ clubId: 'kings-club', userId: '11111111-1111-4111-8111-111111111111' }),
  useLocation: () => ({ pathname: '/clubs/kings-club/members/x', state: null }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useNavigate: () => vi.fn(),
}));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (options: Channel) => {
    state.memberChannel = options;
  },
}));
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', async () => {
  const { useEffect } = await import('react');
  return {
    useMasterBusBroadcastChannel: (options: Channel) => {
      useEffect(() => {
        const { channelName, enabled } = options;
        if (!channelName || enabled === false) return;
        state.broadcasts.set(channelName, options);
        return () => {
          if (state.broadcasts.get(channelName) === options) state.broadcasts.delete(channelName);
        };
      }, [options]);
    },
  };
});
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'viewer-1' }, isHydrating: false }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => state.toast,
  useOptionalToast: () => state.toast,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  ClubNotFoundError: class ClubNotFoundError extends Error {},
  resolveClubUUIDStrict: async () => '22222222-2222-4222-8222-222222222222',
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      Object.assign(chain, {
        select: self,
        eq: self,
        in: self,
        abortSignal: self,
        maybeSingle: async () => {
          if (table === 'agents')
            return {
              data: {
                club_id: '22222222-2222-4222-8222-222222222222',
                user_id: '11111111-1111-4111-8111-111111111111',
                role: 'agent',
                is_prepaid: false,
                credit_limit: 5000,
              },
              error: null,
            };
          if (state.roleError) return { data: null, error: state.roleError };
          return { data: { role: 'owner' }, error: null };
        },
      });
      return chain;
    },
    rpc: (...args: unknown[]) => ({
      setHeader() {
        return this;
      },
      abortSignal: () => state.rpc(...args),
    }),
  },
}));
vi.mock('../../src/services/ClubRosterService', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/ClubRosterService')>(
    '../../src/services/ClubRosterService'
  );
  return {
    ...actual,
    default: {
      ...actual.default,
      getMemberDetail: state.getMemberDetail,
      getDownline: state.getDownline,
      getGrantableRoles: state.getGrantableRoles,
    },
  };
});

import { masterBus } from '../../src/core/MasterBus';
import { lastDaysRange } from '../../src/lib/clubDataDay';
import { playerRecordRefreshPolicy } from '../../src/lib/flooredRefresh';
import MemberManagementPage from '../../src/pages/MemberManagementPage';

const FLOOR = playerRecordRefreshPolicy.minIntervalMs;
const memberTopic = `member-record:${CLUB}:${MEMBER}`;

type Identity = Record<string, unknown>;
const detail = (
  range: { from: string | null; to: string | null },
  identity: Identity = {},
  extra: Record<string, unknown> = {}
) => ({
  identity: {
    user_id: MEMBER,
    player_number: '1042',
    alias: 'River Shark',
    username: 'rivershark',
    display_name: 'River Shark',
    avatar_url: null,
    role: 'player',
    role_rank: 70,
    nickname: 'The Closer',
    remark: 'Strong Late Position Pressure',
    last_login: '2026-09-06T12:00:00Z',
    joined_at: '2026-08-01T12:00:00Z',
    home_club_id: CLUB,
    home_club_name: 'Kings Club',
    upline_user_id: 'agent-old',
    upline_name: 'Old Agent',
    upline_player_number: '5',
    ...identity,
  },
  presence: { is_online: false, is_seated: false },
  wallets: { chip_balance: 500, player_wallet: 500, agent_wallet: 0, promo_wallet: 0 },
  downline: { downline_direct: 0, downline_total: 0 },
  stats: {
    hands: 200,
    mtt_hands: 0,
    total_fee: 0,
    mtt_fee: 0,
    claimed_back: 0,
    sent_out: 0,
    total_winnings: 0,
    mtt_winnings: 0,
  },
  range: { ...range, is_overall: range.from === null && range.to === null },
  capabilities: {
    access: 'staff',
    can_view_financials: true,
    can_view_notes: true,
    can_edit_notes: true,
    can_manage_role: true,
  },
  ...extra,
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}
async function openRecord() {
  await act(async () => {
    render(<MemberManagementPage />);
  });
  await settle();
}
const roleBadge = () => document.querySelector('.mm-identity .role-badge__label')?.textContent;
const infoValue = (label: string) =>
  [...document.querySelectorAll('.mm-info')]
    .find((row) => row.querySelector('.mm-info__label')?.textContent === label)
    ?.querySelector('.mm-info__value')?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-11-29T18:00:00Z'));
  state.broadcasts.clear();
  state.memberChannel = null;
  state.roleError = null;
  state.toast.error.mockReset();
  state.getMemberDetail.mockReset().mockImplementation(async (_c, _u, range) => detail(range));
  state.getDownline.mockReset().mockResolvedValue([]);
  state.getGrantableRoles.mockReset().mockResolvedValue(['admin']);
  state.rpc.mockReset().mockResolvedValue({ data: [], error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('R3: rejoins and signals during the first read neither abort nor restart it', async () => {
  let finish!: (value: unknown) => void;
  state.getMemberDetail.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await openRecord();
  expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
  const first = state.getMemberDetail.mock.calls[0];
  // The three channels subscribe while the first read is still in flight.
  await act(async () => {
    state.memberChannel?.onSubscriptionStatus?.('SUBSCRIBED');
    state.broadcasts.get(`club-roster-wallet:${CLUB}`)?.onSubscriptionStatus?.('SUBSCRIBED');
    state.broadcasts.get(memberTopic)?.onSubscriptionStatus?.('SUBSCRIBED');
    state.broadcasts.get(memberTopic)?.onPayload({});
  });
  await settle();
  expect((first[3] as AbortSignal).aborted).toBe(false);
  expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
  await act(async () => finish(detail(first[2])));
  await settle();
  expect(screen.getByText('River Shark')).toBeInTheDocument();
  expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
  expect(state.getDownline).toHaveBeenCalledTimes(1);
});

it('R5: a role change by another operator updates the role badge and upline and keeps typed drafts', async () => {
  await openRecord();
  expect(roleBadge()).toBe('Player');
  expect(infoValue('Upline Agent')).toBe('Old Agent (ID: 5)');
  fireEvent.change(screen.getByRole('textbox', { name: 'Nickname' }), {
    target: { value: 'Typed Nickname Draft' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Remark' }), {
    target: { value: 'Typed Remark Draft' },
  });
  // The other operator's write: the database signals the member's own topic.
  state.getMemberDetail.mockImplementation(async (_c, _u, range) =>
    detail(range, {
      role: 'agent',
      role_rank: 40,
      nickname: 'Remote Nickname',
      remark: 'Remote Remark',
      upline_user_id: 'agent-new',
      upline_name: 'Darth Bayter',
      upline_player_number: '7',
    })
  );
  await act(async () => state.broadcasts.get(memberTopic)?.onPayload({}));
  await wait(FLOOR + 2_000);
  expect(roleBadge()).toBe('Agent');
  expect(infoValue('Upline Agent')).toBe('Darth Bayter (ID: 7)');
  expect(screen.getByRole('textbox', { name: 'Nickname' })).toHaveValue('Typed Nickname Draft');
  expect(screen.getByRole('textbox', { name: 'Remark' })).toHaveValue('Typed Remark Draft');
  // The credit card reads terms for the role on screen, so it never refuses them.
  expect(screen.queryByText(/Credit Line Unavailable/)).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Credit Tracking' })).toBeInTheDocument();
});

it('R5: a transfer to another agent moves "Upline Agent" at once through the cheap check', async () => {
  await openRecord();
  expect(infoValue('Upline Agent')).toBe('Old Agent (ID: 5)');
  const reads = state.getMemberDetail.mock.calls.length;
  state.getMemberDetail.mockImplementation(async (_c, _u, range) =>
    detail(range, {
      upline_user_id: 'agent-new',
      upline_name: 'New Agent',
      upline_player_number: '9',
    })
  );
  // MemberAssignAgent announces the move it just saved.
  await act(async () => masterBus.emit('AGENT_UPDATED', { clubId: CLUB, agentId: 'agent-new' }));
  await settle();
  expect(infoValue('Upline Agent')).toBe('New Agent (ID: 9)');
  expect(state.getMemberDetail).toHaveBeenCalledTimes(reads + 1);
  expect(state.getMemberDetail.mock.calls.at(-1)?.[2]).toEqual(lastDaysRange(1));
  expect(state.getDownline).toHaveBeenCalledTimes(1);
});

it('R5: presence follows the record, so a seat taken later is shown', async () => {
  await openRecord();
  expect(screen.getByText('Offline')).toBeInTheDocument();
  state.getMemberDetail.mockImplementation(async (_c, _u, range) =>
    detail(range, {}, { presence: { is_online: true, is_seated: true } })
  );
  await act(async () => state.broadcasts.get(memberTopic)?.onPayload({}));
  await wait(FLOOR + 2_000);
  expect(screen.getByText('At A Table')).toBeInTheDocument();
});

it('R7: a failed role read on a silent re-read (Try Again) keeps the role section', async () => {
  state.getDownline.mockRejectedValueOnce(new Error('downline down'));
  await openRecord();
  expect(screen.getByRole('button', { name: /^Admin/ })).toBeInTheDocument();
  expect(screen.getByText('The Downline List Could Not Be Loaded.')).toBeInTheDocument();
  state.roleError = new Error('role transport unavailable');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Again' })));
  await settle();
  expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: /^Admin/ })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Transaction History' })).toBeInTheDocument();
});

it('R7: a failed background role read keeps the verified role section and its state', async () => {
  await openRecord();
  expect(screen.getByRole('button', { name: /^Admin/ })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Nickname' }), {
    target: { value: 'Draft Through A Role Outage' },
  });
  state.roleError = new Error('role transport unavailable');
  await act(async () => state.broadcasts.get(memberTopic)?.onPayload({}));
  await wait(FLOOR + 2_000);
  expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: /^Admin/ })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Nickname' })).toHaveValue(
    'Draft Through A Role Outage'
  );
  expect(screen.getByRole('region', { name: 'Transaction History' })).toBeInTheDocument();
});

it('R9: "Today" moves to the new Chicago day at 12 AM America/Chicago', async () => {
  // 11:59:59 PM Chicago on November 29 (CST, UTC-6).
  vi.setSystemTime(new Date('2026-11-30T05:59:59Z'));
  await openRecord();
  expect(state.getMemberDetail.mock.calls[0][2]).toEqual({ from: '2026-11-29', to: '2026-11-29' });
  expect(screen.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await wait(2_000);
  expect(state.getMemberDetail.mock.calls.at(-1)?.[2]).toEqual({
    from: '2026-11-30',
    to: '2026-11-30',
  });
  expect(screen.getByLabelText('From')).toHaveValue('2026-11-30');
  expect(screen.getByLabelText('To')).toHaveValue('2026-11-30');
});

it('R9: a chosen 7 Days window stays as chosen across midnight', async () => {
  vi.setSystemTime(new Date('2026-11-30T05:59:59Z'));
  await openRecord();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '7 Days' })));
  await settle();
  const reads = state.getMemberDetail.mock.calls.length;
  await wait(2_000);
  expect(state.getMemberDetail).toHaveBeenCalledTimes(reads);
});
