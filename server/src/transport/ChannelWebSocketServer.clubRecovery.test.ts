// Explicit live durable grant for synthetic membership/recovery fixtures.
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readMember = vi.hoisted(() => vi.fn());
vi.mock('../services/supabase.js', () => ({
  supabase: {
    auth: { getUser: vi.fn() },
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: readMember }) }) }) }),
  },
  default: {},
}));
import { playerSessionVerdict } from '../services/PlayerSessionAccess.js';
import { ChannelWebSocketServer } from './ChannelWebSocketServer.js';
import { channelHub } from '../hub/ChannelHub.js';

class FakeWs {
  readyState = 1;
  sent: any[] = [];
  handlers = new Map<string, (arg?: unknown) => void>();
  on(event: string, callback: (arg?: unknown) => void) {
    this.handlers.set(event, callback);
  }
  send(raw: string, complete?: (error?: Error) => void) {
    this.sent.push(JSON.parse(raw));
    complete?.();
  }
  close() {
    this.readyState = 3;
    this.handlers.get('close')?.();
  }
  receive(frame: unknown) {
    this.handlers.get('message')?.(Buffer.from(JSON.stringify(frame)));
  }
}
let server: ChannelWebSocketServer;
let sockets: FakeWs[];
let serial = 0;
let user: string;
function socket(id = user) {
  const ws = new FakeWs();
  sockets.push(ws);
  (server as any).onUpgraded(ws, id);
  return ws;
}
function deferred() {
  let resolve!: (value: { data: unknown; error: unknown }) => void;
  const promise = new Promise<{ data: unknown; error: unknown }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const club = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const pendingClub = (i: number) => 'cccccccc-cccc-4ccc-8ccc-' + i.toString(16).padStart(12, '0');
const join = { type: 'JOIN_CLUB', clubId: club };
const leave = { type: 'LEAVE_CLUB', clubId: club };
const member = {
  data: {
    user_id: 'member',
    status: 'active',
    is_active: true,
    membership_lifecycle_status: 'active',
    clubs: { asset: 'chips' },
  },
  error: null,
};
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  readMember.mockReset().mockResolvedValue(member);
  vi.mocked(playerSessionVerdict).mockResolvedValue('alive');
  server = new ChannelWebSocketServer();
  sockets = [];
  user = 'club-recovery-' + ++serial;
});
afterEach(() => {
  for (const ws of sockets) ws.close();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('club subscriptions survive temporary reads without reviving retired intent', () => {
  it.each([
    ['departed', { status: 'active', is_active: true, membership_lifecycle_status: 'departed' }],
    ['suspended', { status: 'suspended' }],
    ['inactive', { is_active: false }],
    ['missing lifecycle', { membership_lifecycle_status: null }],
    ['automatic chip membership', { status: 'automatic' }],
  ])('refuses %s membership without granting a club channel', async (_name, fields) => {
    readMember.mockResolvedValue({ data: { ...member.data, ...fields }, error: null });
    socket().receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(false);
  });
  it.each(
    ['active', 'approved'].flatMap((status) =>
      ['player', 'agent', 'super_agent', 'manager', 'owner'].map((role) => ({ status, role }))
    )
  )('admits an active $status $role member', async ({ status, role }) => {
    readMember.mockResolvedValue({ data: { ...member.data, status, role }, error: null });
    socket().receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(true);
  });
  it('preserves native automatic Diamond participation', async () => {
    readMember.mockResolvedValue({
      data: { ...member.data, status: 'automatic', clubs: { asset: 'diamonds' } },
      error: null,
    });
    socket().receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(true);
  });
  it('retries a temporary membership error without another client JOIN', async () => {
    readMember.mockResolvedValueOnce({ data: null, error: { code: 'PGRST003' } });
    const ws = socket();
    ws.receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(false);
    await vi.advanceTimersByTimeAsync(2500);
    expect(channelHub.isInClub(user, club)).toBe(true);
    await flush();
    expect(readMember).toHaveBeenCalledTimes(2);
  });
  it('retries a rejected read but never grants unknown membership', async () => {
    readMember.mockRejectedValueOnce(new Error('transport unavailable'));
    socket().receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(false);
    await vi.advanceTimersByTimeAsync(2500);
    expect(channelHub.isInClub(user, club)).toBe(true);
  });
  it('does not retry an explicit nonmember verdict', async () => {
    readMember.mockResolvedValue({ data: null, error: null });
    socket().receive(join);
    await flush();
    await vi.advanceTimersByTimeAsync(120000);
    await flush();
    expect(readMember).toHaveBeenCalledOnce();
    expect(channelHub.isInClub(user, club)).toBe(false);
  });
  it('coalesces repeated JOIN frames during the same read', async () => {
    const read = deferred();
    readMember.mockReturnValue(read.promise);
    const ws = socket();
    ws.receive(join);
    ws.receive(join);
    ws.receive(join);
    await flush();
    expect(readMember).toHaveBeenCalledOnce();
    read.resolve(member);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(true);
  });
  it('a late membership response cannot undo LEAVE', async () => {
    const read = deferred();
    readMember.mockReturnValue(read.promise);
    const ws = socket();
    ws.receive(join);
    ws.receive(leave);
    read.resolve(member);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(false);
  });
  it('a closed socket cannot subscribe the replacement socket', async () => {
    const read = deferred();
    readMember.mockReturnValue(read.promise);
    const ws = socket();
    ws.receive(join);
    ws.close();
    socket();
    read.resolve(member);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(false);
  });
  it.each(['leave', 'close'])('cancels pending retries on %s', async (action) => {
    readMember.mockResolvedValue({ data: null, error: { code: 'PGRST003' } });
    const ws = socket();
    ws.receive(join);
    await flush();
    if (action === 'leave') ws.receive(leave);
    else ws.close();
    await vi.advanceTimersByTimeAsync(120000);
    await flush();
    expect(readMember).toHaveBeenCalledOnce();
  });
  it('retains only the latest presence while membership is pending', async () => {
    const read = deferred();
    readMember.mockReturnValue(read.promise);
    const presence = vi.spyOn(channelHub, 'updatePresence');
    const ws = socket();
    ws.receive(join);
    ws.receive({ type: 'UPDATE_PRESENCE', clubId: club, status: 'online' });
    ws.receive({
      type: 'UPDATE_PRESENCE',
      clubId: club,
      status: 'at_table',
      currentTableId: 'table-a',
    });
    expect(presence).not.toHaveBeenCalled();
    read.resolve(member);
    await flush();
    expect(presence).toHaveBeenCalledOnce();
    expect(presence).toHaveBeenCalledWith(user, club, 'at_table', 'table-a');
  });
  it('does not publish queued presence for a nonmember', async () => {
    const read = deferred();
    readMember.mockReturnValue(read.promise);
    const presence = vi.spyOn(channelHub, 'updatePresence');
    const ws = socket();
    ws.receive(join);
    ws.receive({ type: 'UPDATE_PRESENCE', clubId: club, status: 'at_table' });
    read.resolve({ data: null, error: null });
    await flush();
    expect(presence).not.toHaveBeenCalled();
    expect(channelHub.isInClub(user, club)).toBe(false);
  });

  it('backs off repeated read failures and coalesces reasserts without renewing that deadline', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    readMember.mockResolvedValue({ data: null, error: { code: 'PGRST003' } });
    const ws = socket();
    ws.receive(join);
    await flush();
    await vi.advanceTimersByTimeAsync(900);
    ws.receive(join);
    ws.receive(join);
    await flush();
    expect(readMember).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(100);
    await flush();
    expect(readMember).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(119000);
    await flush();
    expect(readMember).toHaveBeenCalledTimes(8);
    expect(channelHub.isInClub(user, club)).toBe(false);
  });

  it('revokes an existing feed after a fresh read confirms membership was removed', async () => {
    const ws = socket();
    ws.receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(true);
    await vi.advanceTimersByTimeAsync(60001);
    readMember.mockResolvedValue({ data: null, error: null });
    ws.receive(join);
    await flush();
    await flush();
    expect(readMember).toHaveBeenCalledTimes(2);
    expect(channelHub.isInClub(user, club)).toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    await flush();
    expect(readMember).toHaveBeenCalledTimes(2);
  });

  it('a cancelled generation cannot overwrite the replacement membership verdict', async () => {
    const oldRead = deferred();
    readMember.mockReturnValueOnce(oldRead.promise);
    const ws = socket();
    ws.receive(join);
    await flush(); // The old membership read has actually begun.
    ws.receive(leave);
    ws.receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(true);
    oldRead.resolve({ data: null, error: null });
    await flush();
    ws.receive(join);
    await flush();
    expect(channelHub.isInClub(user, club)).toBe(true);
    await flush();
    expect(readMember).toHaveBeenCalledTimes(2);
  });

  it('bounds unresolved club intents and releases their capacity on Leave', async () => {
    readMember.mockReturnValue(new Promise(() => {}));
    const ws = socket();
    for (let i = 0; i < 65; i++) {
      vi.setSystemTime(Date.now() + 1001);
      ws.receive({ type: 'JOIN_CLUB', clubId: pendingClub(i) });
    }
    await flush();
    expect(readMember).toHaveBeenCalledTimes(64);
    expect(ws.sent).toContainEqual(
      expect.objectContaining({ type: 'CHANNEL_ERROR', code: 'CLUB_JOIN_LIMIT' })
    );
    ws.receive({ type: 'LEAVE_CLUB', clubId: pendingClub(0) });
    ws.receive({ type: 'JOIN_CLUB', clubId: pendingClub(64) });
    await flush();
    expect(readMember).toHaveBeenCalledTimes(65);
  });

  it('rejects malformed club IDs without starting reads or retries', async () => {
    const ws = socket();
    ws.receive({ type: 'JOIN_CLUB', clubId: 'not-a-uuid' });
    await vi.advanceTimersByTimeAsync(120000);
    await flush();
    expect(readMember).not.toHaveBeenCalled();
    expect(ws.sent).toContainEqual(
      expect.objectContaining({ type: 'CHANNEL_ERROR', code: 'INVALID_CLUB_ID' })
    );
  });
});

describe('tournament presentation on the authenticated channel', () => {
  const tournamentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const joinTournament = { type: 'JOIN_TOURNAMENT', tournamentId };
  it('reads after subscribing and returns the current snapshot on every reconnect', () => {
    let active: boolean | null = true;
    const observe = vi.fn((id: string) => {
      expect(id).toBe(tournamentId);
      expect(channelHub.tournamentSubscriberCount(id)).toBe(1);
      return active;
    });
    server = new ChannelWebSocketServer(observe);
    const first = socket();
    first.receive(joinTournament);
    expect(first.sent.at(-1)).toMatchObject({
      type: 'TOURNAMENT_EVENT',
      tournamentId,
      event: { type: 'tournament_presentation', payload: { handForHand: true } },
    });
    first.close();
    active = false;
    const replacement = socket();
    replacement.receive(joinTournament);
    expect(replacement.sent.at(-1).event.payload).toEqual({ handForHand: false });
    active = null;
    replacement.receive(joinTournament);
    expect(replacement.sent.at(-1).event.payload).toEqual({ handForHand: null });
    expect(observe).toHaveBeenCalledTimes(3);
  });

  it('rejects malformed tournament IDs with INVALID_TOURNAMENT_ID and zero map growth', () => {
    const observe = vi.fn(() => true);
    server = new ChannelWebSocketServer(observe);
    const ws = socket();
    const hubMaps = channelHub as unknown as {
      tournamentSubs: Map<string, Set<string>>;
      userTournamentSubs: Map<string, Set<string>>;
    };
    const beforeTournaments = hubMaps.tournamentSubs.size;
    const beforeUsers = hubMaps.userTournamentSubs.size;

    for (const badId of ['not-a-uuid', '', '../../etc/passwd', '12345']) {
      ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: badId });
      expect(ws.sent.at(-1)).toMatchObject({
        type: 'CHANNEL_ERROR',
        code: 'INVALID_TOURNAMENT_ID',
      });
    }
    expect(observe).not.toHaveBeenCalled();
    expect(hubMaps.tournamentSubs.size).toBe(beforeTournaments);
    expect(hubMaps.userTournamentSubs.size).toBe(beforeUsers);
    expect(channelHub.userTournamentSubscriptionCount(user)).toBe(0);
  });

  it('enforces per-user tournament subscription cap and releases slots on leave and close', () => {
    const observe = vi.fn(() => false);
    server = new ChannelWebSocketServer(observe);
    const ws = socket();
    const tid = (i: number) => 'dddddddd-dddd-4ddd-8ddd-' + i.toString(16).padStart(12, '0');
    const hubMaps = channelHub as unknown as {
      tournamentSubs: Map<string, Set<string>>;
      userTournamentSubs: Map<string, Set<string>>;
    };

    for (let i = 0; i < 64; i++) {
      vi.setSystemTime(Date.now() + 1001);
      ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: tid(i) });
    }
    expect(channelHub.userTournamentSubscriptionCount(user)).toBe(64);
    expect(observe).toHaveBeenCalledTimes(64);

    // 65th distinct tournament is refused with zero map growth
    vi.setSystemTime(Date.now() + 1001);
    ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: tid(64) });
    expect(ws.sent.at(-1)).toMatchObject({
      type: 'CHANNEL_ERROR',
      code: 'TOURNAMENT_JOIN_LIMIT',
    });
    expect(channelHub.userTournamentSubscriptionCount(user)).toBe(64);
    expect(hubMaps.tournamentSubs.has(tid(64))).toBe(false);
    expect(observe).toHaveBeenCalledTimes(64);

    // Re-joining an already-subscribed tournament while at the cap remains idempotent
    vi.setSystemTime(Date.now() + 1001);
    ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: tid(0) });
    expect(ws.sent.at(-1)).toMatchObject({ type: 'TOURNAMENT_EVENT', tournamentId: tid(0) });
    expect(observe).toHaveBeenCalledTimes(65);

    // Leaving one tournament deletes its empty Set and frees capacity for tid(64)
    vi.setSystemTime(Date.now() + 1001);
    ws.receive({ type: 'LEAVE_TOURNAMENT', tournamentId: tid(0) });
    expect(hubMaps.tournamentSubs.has(tid(0))).toBe(false);
    expect(channelHub.userTournamentSubscriptionCount(user)).toBe(63);

    ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: tid(64) });
    expect(channelHub.userTournamentSubscriptionCount(user)).toBe(64);
    expect(hubMaps.tournamentSubs.get(tid(64))?.has(user)).toBe(true);

    // Disconnecting removes all 64 subscriptions and leaves zero empty entries
    ws.close();
    expect(channelHub.userTournamentSubscriptionCount(user)).toBe(0);
    expect(hubMaps.userTournamentSubs.has(user)).toBe(false);
    for (let i = 0; i <= 64; i++) {
      expect(hubMaps.tournamentSubs.has(tid(i))).toBe(false);
    }
  });
});

describe('delayed channel private authority', () => {
  it.each(['revoked', 'unknown'] as const)(
    'does not admit membership after a delayed %s session',
    async (verdict) => {
      const read = deferred();
      readMember.mockReturnValue(read.promise);
      const ws = socket();
      ws.receive(join);
      await flush();
      vi.mocked(playerSessionVerdict).mockResolvedValue(verdict);
      read.resolve(member);
      await flush();
      expect(channelHub.clubSubscriberCount(club)).toBe(0);
      expect(ws.readyState).toBe(verdict === 'revoked' ? 3 : 1);
    }
  );
  it.each(['revoked', 'unknown'] as const)(
    'refuses a financial push under current %s authority',
    async (verdict) => {
      const ws = socket();
      vi.mocked(playerSessionVerdict).mockResolvedValue(verdict);
      channelHub.sendToUser(user, {
        type: 'FINANCIAL_UPDATE',
        userId: user,
        walletType: 'PLAYER',
        available: 50,
        total: 50,
      });
      await flush();
      expect(ws.sent.some((frame) => frame.type === 'FINANCIAL_UPDATE')).toBe(false);
      expect(ws.readyState).toBe(verdict === 'revoked' ? 3 : 1);
      if (verdict === 'unknown') {
        vi.mocked(playerSessionVerdict).mockResolvedValue('alive');
        channelHub.sendToUser(user, {
          type: 'FINANCIAL_UPDATE',
          userId: user,
          walletType: 'PLAYER',
          available: 50,
          total: 50,
        });
        await flush();
        expect(ws.sent.filter((frame) => frame.type === 'FINANCIAL_UPDATE')).toHaveLength(1);
      }
    }
  );
});
