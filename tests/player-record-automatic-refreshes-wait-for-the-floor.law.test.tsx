/**
 * THE PLAYER RECORD AND PLAYER STATISTICS REFRESH AT MOST ONCE EVERY 180
 * SECONDS, AND NEVER WHILE THE TAB IS HIDDEN (Dan, 2026-10-25 and 2026-11-29)
 *
 * Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE
 * EVERY 180 SECONDS IS FINE, NOTHING SOONER." Dan, 2026-11-29: Player
 * Management "KEEPS RESETTING" and glitches over and over.
 *
 * Measured on production 2026-11-29, Dan viewing his own KINGS CLUB record
 * (he is the top of the agent chain, about 1,000 horses below him), nobody
 * touching the page, the tab HIDDEN: the record reloaded itself 23 times in 20
 * seconds (52 ca_club_member_detail calls plus the upline chain, transaction
 * history, win/loss, downline and a role read each cycle), and Player
 * Statistics ran ca_club_member_statistics 59 times in 20 seconds.
 *
 * The cause: the database sends `record_changed` on member-record:<club>:<user>
 * for the member AND every agent above them, on every hand of the member or of
 * anyone below them, and on profile heartbeats. Each signal, and each channel
 * SUBSCRIBED, focus, online and visibilitychange, read the whole record at once.
 *
 * The law: every AUTOMATIC trigger on these two pages goes through one floored
 * refresh (src/lib/flooredRefresh.ts): no read sooner than 180 seconds after the
 * last read began, none while the document is hidden, any number of signals
 * collapsed into one read, and a read that signals arrived during is applied,
 * never thrown away. A real access change still re-checks at once (cheaply).
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The law is about what the real bus delivers (recheck vs a real change).
vi.unmock('../src/core/MasterBus');

type Channel = {
  channelName?: string | null;
  enabled?: boolean;
  event?: string;
  onPayload: (value: unknown) => void;
  onSubscriptionStatus?: (status: string) => void;
  onSubscriptionError?: (error: unknown) => void;
};

const MEMBER = '11111111-1111-4111-8111-111111111111';
const CLUB = '22222222-2222-4222-8222-222222222222';
const VIEWER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const state = vi.hoisted(() => ({
  broadcasts: new Map<string, Channel>(),
  memberChannel: null as Channel | null,
  getMemberDetail: vi.fn(),
  getDownline: vi.fn(),
  getMemberStatistics: vi.fn(),
  getGrantableRoles: vi.fn(),
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ clubId: 'kings-club', userId: '11111111-1111-4111-8111-111111111111' }),
  useLocation: () => ({ pathname: '/clubs/kings-club/members/x', state: null }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useNavigate: () => vi.fn(),
}));
vi.mock('../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (options: Channel) => {
    state.memberChannel = options;
  },
}));
vi.mock('../src/hooks/useMasterBusBroadcastChannel', async () => {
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
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, isHydrating: false }),
}));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => state.toast,
  useOptionalToast: () => state.toast,
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/utils/strictClubIdResolver', () => ({
  ClubNotFoundError: class ClubNotFoundError extends Error {},
  resolveClubUUIDStrict: async () => '22222222-2222-4222-8222-222222222222',
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      Object.assign(chain, {
        select: self,
        eq: self,
        in: self,
        abortSignal: self,
        maybeSingle: async () => ({ data: { role: 'owner' }, error: null }),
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
vi.mock('../src/services/ClubRosterService', async () => {
  const actual = await vi.importActual<typeof import('../src/services/ClubRosterService')>(
    '../src/services/ClubRosterService'
  );
  return {
    ...actual,
    default: {
      ...actual.default,
      getMemberDetail: state.getMemberDetail,
      getDownline: state.getDownline,
      getMemberStatistics: state.getMemberStatistics,
      getGrantableRoles: state.getGrantableRoles,
    },
  };
});

import { masterBus } from '../src/core/MasterBus';
import { playerRecordRefreshPolicy } from '../src/lib/flooredRefresh';
import MemberManagementPage from '../src/pages/MemberManagementPage';
import PlayerStatisticsPage from '../src/pages/PlayerStatisticsPage';

const ROOT = join(__dirname, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const FLOOR = playerRecordRefreshPolicy.minIntervalMs;

const detail = (range: { from: string | null; to: string | null }, hands = 200) => ({
  identity: {
    user_id: MEMBER,
    player_number: '1042',
    alias: 'River Shark',
    username: 'rivershark',
    display_name: 'River Shark',
    avatar_url: null,
    role: 'player',
    role_rank: 70,
    nickname: null,
    remark: null,
    last_login: null,
    joined_at: '2026-08-01T12:00:00Z',
    home_club_id: CLUB,
    home_club_name: 'Kings Club',
    upline_user_id: null,
    upline_name: null,
    upline_player_number: null,
  },
  presence: { is_online: false, is_seated: false },
  wallets: { chip_balance: 500, player_wallet: 500, agent_wallet: 0, promo_wallet: 0 },
  downline: { downline_direct: 0, downline_total: 0 },
  stats: {
    hands,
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
    can_manage_role: false,
  },
});

const statistics = (range: { from: string | null; to: string | null }, hands = 100) => ({
  authorized: true,
  reason: null,
  variant: 'all',
  variants: ['nlh'],
  hands,
  hands_won: 25,
  win_rate: 25,
  vpip: 30,
  pfr: 20,
  three_bet: 5,
  three_bets: 5,
  fold_to_three_bet: 40,
  faced_three_bets: 10,
  cbet: 50,
  cbet_opportunities: 12,
  net: -20,
  fees: 10,
  ...range,
  is_overall: range.from === null && range.to === null,
});

let hidden = false;
const memberTopic = `member-record:${CLUB}:${MEMBER}`;
const viewerTopic = `member-record:${CLUB}:${VIEWER}`;
const walletTopic = `club-roster-wallet:${CLUB}`;

/** Let promise chains and effects settle without moving the clock. */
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
const reads = (name: string) => state.rpc.mock.calls.filter(([rpc]) => rpc === name).length;

/** Every automatic trigger the pages hear, fifty times over ten seconds. */
async function storm(topics: string[]) {
  let at = 0;
  for (let n = 0; n < 50; n++) {
    await act(async () => {
      for (const topic of topics) {
        state.broadcasts.get(topic)?.onPayload({ payload: { user_id: `horse-${n}` } });
        if (n % 10 === 0) {
          state.broadcasts.get(topic)?.onSubscriptionStatus?.('SUBSCRIBED');
          state.broadcasts.get(topic)?.onSubscriptionError?.(new Error('rejoin'));
        }
      }
      if (n % 10 === 0) {
        state.memberChannel?.onSubscriptionStatus?.('SUBSCRIBED');
        state.broadcasts.get(walletTopic)?.onSubscriptionStatus?.('SUBSCRIBED');
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
        masterBus.emit('GAME_MANAGEMENT_ACCESS_CHANGED', { userId: VIEWER, recheck: true });
      }
      await vi.advanceTimersByTimeAsync(200);
    });
    at += 200;
  }
  await settle();
  return at;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-11-29T18:00:00Z'));
  hidden = false;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  state.broadcasts.clear();
  state.memberChannel = null;
  state.toast.error.mockReset();
  state.getMemberDetail.mockReset().mockImplementation(async (_c, _u, range) => detail(range));
  state.getDownline.mockReset().mockResolvedValue([]);
  state.getMemberStatistics
    .mockReset()
    .mockImplementation(async (_c, _u, _variant, range) => statistics(range));
  state.getGrantableRoles.mockReset().mockResolvedValue([]);
  state.rpc.mockReset().mockResolvedValue({ data: [], error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  hidden = false;
});

describe('every automatic refresh of the player record waits for the 180-second floor', () => {
  it('the floor is 180 seconds', () => {
    expect(playerRecordRefreshPolicy.minIntervalMs).toBe(180_000);
  });

  it('routes every live signal, rejoin and recheck on both pages through the floored refresh', () => {
    for (const path of [
      'src/pages/MemberManagementPage.tsx',
      'src/pages/PlayerStatisticsPage.tsx',
    ]) {
      const page = source(path);
      expect(page, path).toContain('useFlooredRefresh(');
      // Every channel callback on these pages: a live signal or a rejoin is
      // automatic and is answered only by the floored request.
      const blocks = [
        ...page.matchAll(/useMasterBus(?:Broadcast)?Channel\(\{([\s\S]*?)\n {2}\}\);/g),
      ];
      expect(blocks.length, path).toBeGreaterThan(0);
      for (const [, block] of blocks) {
        const statuses = [...block.matchAll(/onSubscription(?:Status|Error): [^\n]*\n?[^\n]*/g)];
        for (const [callback] of statuses)
          expect(callback, `${path}: ${callback}`).toContain('automaticRefresh.request()');
        if (/event: 'record_changed'/.test(block)) {
          expect(block, path).toMatch(/onPayload: \(\) => automaticRefresh\.request\(\)/);
        }
      }
      // A recheck knows of no change: it waits for the floor. A change among
      // the players below the viewer may be THIS player leaving their reach,
      // so it checks access at once (2026-12-01).
      expect(page, path).toMatch(
        /if \(change\?\.recheck && !change\.members\) automaticRefresh\.request\(\);/
      );
      // Browser lifecycle events are automatic too.
      for (const event of ['focus', 'online']) {
        const listener = page.match(new RegExp(`addEventListener\\('${event}', (\\w+)\\)`));
        if (listener)
          expect(page, `${path} ${event}`).toMatch(
            new RegExp(`const ${listener[1]} = \\(\\) => automaticRefresh\\.request\\(\\);`)
          );
      }
      // Every read restarts the floor.
      expect(page, path).toContain('automaticRefresh.markRead();');
    }
  });

  it('the record: fifty signals in ten seconds read nothing before the floor and once after it', async () => {
    await act(async () => {
      render(<MemberManagementPage />);
    });
    await settle();
    expect(screen.getByText('River Shark')).toBeInTheDocument();
    expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
    expect(state.getDownline).toHaveBeenCalledTimes(1);
    const cards = reads('ca_club_member_win_loss');
    const elapsed = await storm([memberTopic]);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
    expect(state.getDownline).toHaveBeenCalledTimes(1);
    expect(reads('ca_club_member_win_loss')).toBe(cards);
    await wait(FLOOR - elapsed - 2_000);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
    await wait(4_000);
    // Exactly one refresh, of the range on screen, downline and cards with it.
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
    expect(state.getMemberDetail.mock.calls[1][2]).toEqual(state.getMemberDetail.mock.calls[0][2]);
    expect(state.getDownline).toHaveBeenCalledTimes(2);
    await wait(2 * FLOOR);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
  });

  it('the record: a hidden tab reads nothing, and its next visible moment reads once', async () => {
    await act(async () => {
      render(<MemberManagementPage />);
    });
    await settle();
    hidden = true;
    await storm([memberTopic]);
    await wait(3 * FLOOR);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(1);
    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await wait(2_000);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
    await wait(FLOOR - 10_000);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
  });

  it('the record: a signal during a read never discards it, and gets one follow-up on the floor', async () => {
    await act(async () => {
      render(<MemberManagementPage />);
    });
    await settle();
    let finish!: (value: unknown) => void;
    state.getMemberDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    await act(async () => state.broadcasts.get(memberTopic)?.onPayload({}));
    await wait(FLOOR + 2_000);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
    const signal = state.getMemberDetail.mock.calls[1][3] as AbortSignal;
    const range = state.getMemberDetail.mock.calls[1][2];
    await storm([memberTopic]);
    expect(signal.aborted).toBe(false);
    await act(async () => finish(detail(range, 4321)));
    await settle();
    expect(screen.getByText('4,321')).toBeInTheDocument();
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
    await wait(FLOOR);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(3);
    await wait(2 * FLOOR);
    expect(state.getMemberDetail).toHaveBeenCalledTimes(3);
  });

  it('the record: a real access change still checks at once, with one cheap read and no reload', async () => {
    await act(async () => {
      render(<MemberManagementPage />);
    });
    await settle();
    const cards = reads('ca_club_member_win_loss');
    await act(async () => {
      masterBus.emit('GAME_MANAGEMENT_ACCESS_CHANGED', {
        userId: VIEWER,
        clubId: CLUB,
        scope: 'club',
        scopeId: CLUB,
      });
    });
    await settle();
    expect(state.getMemberDetail).toHaveBeenCalledTimes(2);
    // One Chicago day answers capabilities; the all-history totals are not read.
    const day = state.getMemberDetail.mock.calls[1][2];
    expect(day.from).not.toBeNull();
    expect(day.from).toBe(day.to);
    expect(state.getDownline).toHaveBeenCalledTimes(1);
    expect(reads('ca_club_member_win_loss')).toBe(cards);
  });

  it('statistics: fifty signals on both channels read nothing before the floor and once after it', async () => {
    await act(async () => {
      render(<PlayerStatisticsPage />);
    });
    await settle();
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(1);
    expect(state.broadcasts.has(memberTopic)).toBe(true);
    expect(state.broadcasts.has(viewerTopic)).toBe(true);
    const elapsed = await storm([memberTopic, viewerTopic]);
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(1);
    await wait(FLOOR - elapsed - 2_000);
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(1);
    await wait(4_000);
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(2);
    await wait(2 * FLOOR);
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(2);
  });

  it('statistics: a hidden tab reads nothing, and a tab return reads once, not twice', async () => {
    await act(async () => {
      render(<PlayerStatisticsPage />);
    });
    await settle();
    hidden = true;
    await storm([memberTopic, viewerTopic]);
    await wait(3 * FLOOR);
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(1);
    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await wait(2_000);
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(2);
  });

  it('statistics: a role change or a real access change re-checks at once', async () => {
    await act(async () => {
      render(<PlayerStatisticsPage />);
    });
    await settle();
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(1);
    state.getMemberStatistics.mockResolvedValueOnce({
      ...statistics({ from: null, to: null }),
      authorized: false,
      reason: 'restricted',
      variants: [],
    });
    await act(async () => {
      masterBus.emit('MEMBER_ROLE_CHANGED', { clubId: CLUB, userId: VIEWER, newRole: 'player' });
    });
    await settle();
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Statistics Restricted')).toBeInTheDocument();
    await act(async () => {
      vi.setSystemTime(Date.now() + 1_000);
      masterBus.emit('GAME_MANAGEMENT_ACCESS_CHANGED', {
        userId: VIEWER,
        clubId: CLUB,
        scope: 'club',
        scopeId: CLUB,
      });
    });
    await settle();
    expect(state.getMemberStatistics).toHaveBeenCalledTimes(3);
  });
});
