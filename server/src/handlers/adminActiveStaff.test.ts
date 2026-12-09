/**
 * Review F4.7 (2026-12-08): a staff role only counts on a membership that is
 * in force. The lookups in authorizeTableAdmin read `club_members.role` with no
 * status filter, so a removed or suspended admin whose row kept its role could
 * still pause, resume and kick.
 *
 * The database here is a small row store that applies the filters the handler
 * asks for, so the test reads the handler's own query and not a canned answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  rows: {} as Record<string, Row[]>,
  failing: new Set<string>(),
}));
vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/supabase/seats.js', () => ({
  getSeatCashoutReceipt: vi.fn(async () => null),
  getAdminSeatCashoutReceipt: vi.fn(async () => null),
}));
vi.mock('../services/supabase.js', () => ({
  supabase: {
    from(name: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const result = () =>
        db.failing.has(name)
          ? { data: null, error: { message: 'read failed' } }
          : { data: (db.rows[name] ?? []).filter((r) => filters.every((f) => f(r))), error: null };
      const chain: any = {
        select: () => chain,
        order: () => chain,
        range: () => chain,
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

import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { handleAdminKickOccupancy, handleAdminPause, handleAdminResume } from './admin.js';
import { mockReq, mockRes, parseJson } from './_testHelpers.js';

const TABLE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const UNION_TABLE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const CLUB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEMBER_CLUB = '99999999-9999-4999-8999-999999999999';
const UNION = '88888888-8888-4888-8888-888888888888';
const STAFF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PLAYER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OCCUPANCY = '77777777-7777-4777-8777-777777777777';

const adminPause = vi.fn(() => ({ success: true, paused: true }));
const adminResume = vi.fn(() => ({ success: true, paused: false }));
const leaveTable = vi.fn(async () => ({ success: true, immediate: false }));
const gameServer = { getTableEngine: vi.fn(() => ({ adminPause, adminResume, leaveTable })) };

function seed(status: string, role = 'admin'): void {
  db.failing.clear();
  db.rows = {
    tables: [
      { id: TABLE, club_id: CLUB, union_id: null, tournament_id: null, arena: { asset: 'chips' } },
      {
        id: UNION_TABLE,
        club_id: CLUB,
        union_id: UNION,
        tournament_id: null,
        arena: { asset: 'chips' },
      },
    ],
    unions: [{ id: UNION, owner_id: 'someone-else' }],
    union_admins: [],
    union_clubs: [{ union_id: UNION, club_id: MEMBER_CLUB }],
    club_members: [
      { club_id: CLUB, user_id: STAFF, role, status },
      { club_id: MEMBER_CLUB, user_id: STAFF, role, status },
    ],
  };
}

async function call(
  handler: typeof handleAdminPause,
  body: Record<string, unknown>
): Promise<{ status: number | undefined; json: any }> {
  vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
  const { res, captured } = mockRes();
  await handler(mockReq(), res, { gameServer } as never);
  return { status: captured.statusCode, json: parseJson(captured) };
}
const kickBody = {
  tableId: TABLE,
  userId: PLAYER,
  occupancyId: OCCUPANCY,
  seatNumber: 3,
  reason: 'house decision',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authenticateRequest).mockResolvedValue({ userId: STAFF });
});

describe('engine staff actions need a membership that is in force (review F4.7)', () => {
  it.each(['active', 'approved'])('lets an %s admin pause, resume and kick', async (status) => {
    seed(status);
    expect((await call(handleAdminPause, { tableId: TABLE })).status).toBe(200);
    expect((await call(handleAdminResume, { tableId: TABLE })).status).toBe(200);
    expect((await call(handleAdminKickOccupancy, kickBody)).status).toBe(200);
    expect(adminPause).toHaveBeenCalledTimes(1);
    expect(adminResume).toHaveBeenCalledTimes(1);
    expect(leaveTable).toHaveBeenCalledTimes(1);
  });

  it.each(['removed', 'suspended', 'banned', 'left', 'inactive', 'pending'])(
    'refuses an admin whose membership is %s, on pause, resume and kick',
    async (status) => {
      seed(status);
      expect((await call(handleAdminPause, { tableId: TABLE })).status).toBe(403);
      expect((await call(handleAdminResume, { tableId: TABLE })).status).toBe(403);
      expect((await call(handleAdminKickOccupancy, kickBody)).status).toBe(403);
      expect(adminPause).not.toHaveBeenCalled();
      expect(adminResume).not.toHaveBeenCalled();
      expect(leaveTable).not.toHaveBeenCalled();
    }
  );

  it('applies the same rule to a union table reached through a member club', async () => {
    seed('active');
    expect((await call(handleAdminPause, { tableId: UNION_TABLE })).status).toBe(200);
    seed('removed');
    expect((await call(handleAdminPause, { tableId: UNION_TABLE })).status).toBe(403);
    expect(adminPause).toHaveBeenCalledTimes(1);
  });

  it('still refuses an active member with no staff role', async () => {
    seed('active', 'player');
    expect((await call(handleAdminPause, { tableId: TABLE })).status).toBe(403);
  });

  it('refuses when the membership could not be read', async () => {
    seed('active');
    db.failing.add('club_members');
    expect((await call(handleAdminPause, { tableId: TABLE })).status).toBe(403);
    expect((await call(handleAdminPause, { tableId: UNION_TABLE })).status).toBe(403);
    expect(adminPause).not.toHaveBeenCalled();
  });
});
