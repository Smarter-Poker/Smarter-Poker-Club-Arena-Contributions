/**
 * Review F4.9 (2026-12-08): JOIN_TOURNAMENT applies the read rule the lobby
 * applies to that tournament. Part one drives the channel server with the
 * rule's three answers; part two runs the rule itself over a small row store
 * that applies the filters the code asks for.
 */
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  rows: {} as Record<string, Row[]>,
  failing: new Set<string>(),
  scope: [] as string[],
  overseer: false,
}));
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: async (name: string) =>
      db.failing.has(name)
        ? { data: null, error: { message: 'failed' } }
        : { data: name === 'fn_club_scope_ids' ? db.scope : db.overseer, error: null },
    from(name: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const result = () =>
        db.failing.has(name)
          ? { data: null, error: { message: 'failed' } }
          : { data: (db.rows[name] ?? []).filter((r) => filters.every((f) => f(r))), error: null };
      const chain: any = {
        select: () => chain,
        limit: () => chain,
        eq: (col: string, value: unknown) => (filters.push((r) => r[col] === value), chain),
        in: (col: string, values: unknown[]) => (
          filters.push((r) => values.includes(r[col])),
          chain
        ),
        maybeSingle: async () => {
          const r = result();
          return { data: r.data ? (r.data[0] ?? null) : null, error: r.error };
        },
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return chain;
    },
  },
}));

import { ChannelWebSocketServer } from './ChannelWebSocketServer.js';
import { channelHub } from '../hub/ChannelHub.js';
import {
  tournamentViewerVerdict,
  type TournamentViewerVerdict,
} from '../services/TournamentViewerAccess.js';

const TOURNAMENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLUB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_CLUB = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

class FakeWs {
  readyState = 1;
  sent: any[] = [];
  handlers = new Map<string, (arg?: unknown) => void>();
  on(event: string, cb: (arg?: unknown) => void) {
    this.handlers.set(event, cb);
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

describe('the tournament channel applies the lobby read rule (review F4.9)', () => {
  let verdict: TournamentViewerVerdict;
  let asked: number;
  let server: ChannelWebSocketServer;
  let user: string;
  let serial = 0;
  const open = () => {
    const ws = new FakeWs();
    (server as any).onUpgraded(ws, user);
    return ws;
  };
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const join = { type: 'JOIN_TOURNAMENT', tournamentId: TOURNAMENT };

  beforeEach(() => {
    vi.useFakeTimers();
    verdict = 'allowed';
    asked = 0;
    user = `tournament-viewer-${++serial}`;
    server = new ChannelWebSocketServer(
      () => true,
      async () => (asked++, verdict)
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('subscribes a viewer the lobby would show the tournament to', async () => {
    const ws = open();
    ws.receive(join);
    await flush();
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(true);
    expect(ws.sent.at(-1)).toMatchObject({ type: 'TOURNAMENT_EVENT', tournamentId: TOURNAMENT });
    ws.close();
  });

  it('refuses a viewer the lobby would not, and sends no event', async () => {
    verdict = 'refused';
    const ws = open();
    ws.receive(join);
    await flush();
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(false);
    expect(ws.sent.at(-1)).toMatchObject({
      type: 'CHANNEL_ERROR',
      code: 'TOURNAMENT_ACCESS_REQUIRED',
    });
    expect(ws.sent.some((m) => m.type === 'TOURNAMENT_EVENT')).toBe(false);
    ws.close();
  });

  it('joins nothing while the rule could not be read, then asks again', async () => {
    verdict = 'unavailable';
    const ws = open();
    ws.receive(join);
    await flush();
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(false);
    expect(ws.sent.some((m) => m.type === 'TOURNAMENT_EVENT')).toBe(false);
    verdict = 'allowed';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked).toBe(2);
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(true);
    ws.close();
  });

  it('does not join after the viewer left while the read was pending', async () => {
    verdict = 'unavailable';
    const ws = open();
    ws.receive(join);
    await flush();
    ws.receive({ type: 'LEAVE_TOURNAMENT', tournamentId: TOURNAMENT });
    verdict = 'allowed';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toBe(1);
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(false);
    ws.close();
  });

  it('ends a feed whose access was withdrawn at the next reassert', async () => {
    const ws = open();
    ws.receive(join);
    await flush();
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(true);
    verdict = 'refused';
    vi.setSystemTime(Date.now() + 61_000); // past the short verdict memory
    ws.receive(join);
    await flush();
    expect(channelHub.isInTournament(user, TOURNAMENT)).toBe(false);
    ws.close();
  });
});

describe('the rule itself: who may follow a tournament', () => {
  const seed = (over: Partial<Record<string, Row[]>> = {}) => {
    db.failing.clear();
    db.scope = [CLUB];
    db.overseer = false;
    db.rows = {
      tournaments: [{ id: TOURNAMENT, club_id: CLUB, union_id: null }],
      tournament_players: [],
      clubs: [{ id: CLUB, asset: 'chips', is_platform: false, union_id: null }],
      club_members: [{ club_id: CLUB, user_id: USER, status: 'active' }],
      ...over,
    } as Record<string, Row[]>;
  };
  const ask = () => tournamentViewerVerdict(TOURNAMENT, USER);

  it('admits an active or approved member of the club', async () => {
    seed();
    expect(await ask()).toBe('allowed');
    seed({ club_members: [{ club_id: CLUB, user_id: USER, status: 'approved' }] });
    expect(await ask()).toBe('allowed');
  });

  it('refuses a stranger, a former member and a member of another club', async () => {
    seed({ club_members: [] });
    expect(await ask()).toBe('refused');
    seed({ club_members: [{ club_id: CLUB, user_id: USER, status: 'removed' }] });
    expect(await ask()).toBe('refused');
    seed({ club_members: [{ club_id: OTHER_CLUB, user_id: USER, status: 'active' }] });
    expect(await ask()).toBe('refused');
  });

  it('admits a member of a club in the same union scope, and a union overseer', async () => {
    seed({ club_members: [{ club_id: OTHER_CLUB, user_id: USER, status: 'active' }] });
    db.scope = [CLUB, OTHER_CLUB];
    expect(await ask()).toBe('allowed');
    seed({ club_members: [] });
    db.overseer = true;
    expect(await ask()).toBe('allowed');
  });

  it('admits an account entered in the tournament whatever its membership says', async () => {
    seed({
      club_members: [],
      tournament_players: [{ tournament_id: TOURNAMENT, user_id: USER }],
    });
    expect(await ask()).toBe('allowed');
  });

  it('admits everyone to a tournament with no club and to the Diamond Arena', async () => {
    seed({ tournaments: [{ id: TOURNAMENT, club_id: null, union_id: null }], club_members: [] });
    expect(await ask()).toBe('allowed');
    seed({
      clubs: [{ id: CLUB, asset: 'diamonds', is_platform: true, union_id: null }],
      club_members: [],
    });
    expect(await ask()).toBe('allowed');
  });

  it('refuses a retired club and a tournament that does not exist', async () => {
    seed({
      clubs: [{ id: CLUB, asset: 'chips', is_platform: false, lifecycle_status: 'retired' }],
    });
    expect(await ask()).toBe('refused');
    seed({ tournaments: [] });
    expect(await ask()).toBe('refused');
  });

  it.each([
    'tournaments',
    'tournament_players',
    'clubs',
    'club_members',
    'fn_club_scope_ids',
    'fn_union_oversees_club',
  ])('answers unavailable, never allowed, when %s cannot be read', async (source) => {
    seed();
    db.failing.add(source);
    expect(await ask()).toBe('unavailable');
  });
});
