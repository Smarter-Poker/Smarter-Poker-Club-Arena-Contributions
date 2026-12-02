import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('./client.js', () => ({ supabase: mock }));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('./tables.js', () => ({ tableCountChangedFilter: () => 'current_players.neq.1' }));
import { reportError } from '../errorReporter.js';
import {
  __resetCashoutDestinationMissingBackoffForTest,
  atomicCashout,
  markSeatAsLeft,
  processLeavePending,
  requestSeatDeparture,
  getAdminSeatCashoutReceipt,
} from './seats.js';
import { LeavePendingOperation } from '../../observability/LeavePendingDiagnostic.js';
const occupancyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const receipt = {
  occupancy_id: occupancyId,
  user_id: 'player',
  table_id: 'table',
  ok: true,
  stack: 12.5,
  credited: true,
  seat_number: 2,
  idempotency_key: 'cashout:occupancy:' + occupancyId,
  tournament_table: false,
};
beforeEach(() => {
  vi.resetAllMocks();
  __resetCashoutDestinationMissingBackoffForTest();
});
function arrange(data: unknown, error: unknown = null) {
  mock.rpc.mockImplementation(async (name: string) =>
    name === 'fn_cashout_seat_occupancy'
      ? { data, error }
      : { data: { ok: false, reason: 'nobody_waiting' }, error: null }
  );
  const chain: any = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    or: vi.fn().mockResolvedValue({ error: null }),
    is: vi.fn().mockResolvedValue({
      data: [{ user_id: 'player', seat_number: 2, occupancy_id: occupancyId }],
      count: 1,
      error: null,
    }),
  };
  mock.from.mockReturnValue(chain);
}
const invalid = [
  { ...receipt, occupancy_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
  { ...receipt, user_id: 'another-player' },
  { ...receipt, table_id: 'another-table' },
  { ok: true, stack: 0, reason: 'no_active_seat' },
  null,
  {},
  { ...receipt, ok: false },
  { ...receipt, stack: null },
  { ...receipt, stack: 'garbage' },
  { ...receipt, stack: -1 },
  { ...receipt, stack: 12.501 },
  { ...receipt, asset: 'diamonds', stack: 12.5 },
  { ...receipt, stack: Infinity },
  { ...receipt, seat_number: 3 },
  { ...receipt, idempotency_key: '' },
  { ...receipt, credited: undefined },
  { ok: true, reason: 'no_active_seat', stack: 7 },
];
describe('callers without failure callbacks', () => {
  it.each(invalid)('rejects unconfirmed response %#', async (data) => {
    arrange(data);
    await expect(atomicCashout('player', 'table', 2, { occupancyId })).rejects.toThrow();
  });
  it.each(['connection lost', 'LEAVE_LOCKED:1234'])(
    'rejects %s without a handler',
    async (message) => {
      arrange(null, { message });
      await expect(atomicCashout('player', 'table', 2, { occupancyId })).rejects.toThrow();
    }
  );
});
describe('cashout departure proof', () => {
  it.each(invalid)('keeps pending player tracking on an unconfirmed receipt %#', async (data) => {
    arrange(data);
    expect(await processLeavePending('table', 'club')).toEqual([]);
    expect(mock.rpc.mock.calls.every(([name]) => name === 'fn_cashout_seat_occupancy')).toBe(true);
  });
  it.each(invalid)('rejects markSeatAsLeft so callers cannot clear tracking %#', async (data) => {
    arrange(data);
    await expect(markSeatAsLeft('table', 'player', 2, occupancyId)).rejects.toThrow();
    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    receipt,
    { ...receipt, stack: 0, credited: false },
    { ...receipt, asset: 'diamonds', stack: 300 },
    { ...receipt, asset: 'diamonds', stack: 0, credited: false },
  ])('accepts confirmed departures %#', async (data) => {
    arrange(data);
    expect(await processLeavePending('table', 'club')).toEqual([{ userId: 'player', occupancyId }]);
    await expect(markSeatAsLeft('table', 'player', 2, occupancyId)).resolves.toBeUndefined();
  });
  it('returns the confirmed amount and preserves voluntary mode', async () => {
    arrange(receipt);
    expect(await atomicCashout('player', 'table', 2, { occupancyId, leaveMode: 'voluntary' })).toBe(
      12.5
    );
    expect(mock.rpc).toHaveBeenCalledWith('fn_cashout_seat_occupancy', {
      p_user_id: 'player',
      p_table_id: 'table',
      p_seat_number: 2,
      p_occupancy_id: occupancyId,
      p_leave_mode: 'voluntary',
    });
  });
  it('preserves tracking on transport failure', async () => {
    arrange(null, { message: 'connection lost' });
    expect(await processLeavePending('table', 'club')).toEqual([]);
    await expect(markSeatAsLeft('table', 'player', 2, occupancyId)).rejects.toThrow();
  });
  it('retains the leave clock refusal callback', async () => {
    arrange(null, { message: 'LEAVE_LOCKED:1234' });
    const onLocked = vi.fn();
    expect(await processLeavePending('table', 'club', onLocked)).toEqual([]);
    expect(onLocked).toHaveBeenCalledWith('player', 1234, occupancyId);
    expect(mock.from.mock.results[0].value.update).not.toHaveBeenCalled();
    // A fresh caller, with no old countdown map, must still see the request.
    arrange(receipt);
    expect(await processLeavePending('table', 'club')).toEqual([{ userId: 'player', occupancyId }]);
  });
});

describe('cashout request identity', () => {
  it.each([undefined, '', 'invalid'])(
    'rejects missing or invalid occupancy before transport %#',
    async (occupancyId) => {
      arrange(receipt);
      await expect(atomicCashout('player', 'table', 2, { occupancyId })).rejects.toThrow(
        'original seat occupancy'
      );
      expect(mock.rpc).not.toHaveBeenCalled();
    }
  );
});

describe('departure diagnostics do not change cashout or callback behavior', () => {
  it('attributes an exact rejected enumeration, with the original query and error', async () => {
    arrange(receipt);
    const chain = mock.from.mock.results[0]?.value ?? mock.from();
    const failure = Object.freeze(new Error('supabase_timeout'));
    chain.is.mockRejectedValueOnce(failure);
    const diagnostic = new LeavePendingOperation();
    await expect(
      processLeavePending('table', 'club', undefined, undefined, diagnostic)
    ).rejects.toBe(failure);
    expect(diagnostic.snapshot().phase).toBe('table_seats_query');
    expect(chain.select).toHaveBeenCalledWith('user_id, seat_number, occupancy_id');
    expect(chain.eq.mock.calls).toEqual([
      ['table_id', 'table'],
      ['leave_pending', true],
    ]);
    expect(chain.is).toHaveBeenCalledWith('left_at', null);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('keeps returned enumeration errors and handled cashout failures distinct', async () => {
    arrange(receipt);
    const chain = mock.from();
    chain.is.mockResolvedValueOnce({
      data: null,
      error: { message: 'read refused', code: '42501' },
    });
    const read = new LeavePendingOperation();
    await expect(processLeavePending('table', 'club', undefined, undefined, read)).rejects.toThrow(
      'read refused'
    );
    expect(read.snapshot()).toMatchObject({
      phase: 'table_seats_query',
      failure_kind: 'returned_error',
      error: { message: 'read refused', code: '42501' },
    });
    expect(mock.rpc).not.toHaveBeenCalled();

    arrange(null, { message: 'supabase_timeout' });
    const cashout = new LeavePendingOperation();
    await expect(
      processLeavePending('table', 'club', undefined, undefined, cashout)
    ).resolves.toEqual([]);
    expect(cashout.snapshot()).toMatchObject({ phase: 'departure_processing', error: null });
    expect(mock.rpc).toHaveBeenCalledWith('fn_cashout_seat_occupancy', {
      p_user_id: 'player',
      p_table_id: 'table',
      p_seat_number: 2,
      p_occupancy_id: occupancyId,
      p_leave_mode: 'voluntary',
    });
  });

  it('does not attribute a lock callback failure to the completed query or cashout', async () => {
    arrange(null, { message: 'LEAVE_LOCKED:1234' });
    const diagnostic = new LeavePendingOperation();
    const failure = Object.freeze(new Error('presentation callback failed'));
    const onLocked = vi.fn(() => {
      throw failure;
    });
    await expect(
      processLeavePending('table', 'club', onLocked, undefined, diagnostic)
    ).rejects.toBe(failure);
    expect(diagnostic.snapshot().phase).toBe('departure_locked_callback');
    expect(onLocked).toHaveBeenCalledWith('player', 1234, occupancyId);
    expect(mock.from.mock.results[0].value.update).not.toHaveBeenCalled();
  });
});

describe('durable departure request receipts', () => {
  const accepted = {
    accepted: true,
    user_id: 'player',
    table_id: 'table',
    seat_number: 2,
    occupancy_id: occupancyId,
    leave_mode: 'forced',
    tournament_table: false,
  };
  it.each([
    null,
    {},
    { ...accepted, accepted: false },
    { ...accepted, user_id: 'other' },
    { ...accepted, occupancy_id: 'other' },
    { ...accepted, seat_number: 3 },
    { ...accepted, table_id: 'other' },
    { ...accepted, leave_mode: 'voluntary' },
    { ...accepted, tournament_table: undefined },
  ])('rejects unconfirmed forced authority %#', async (data) => {
    mock.rpc.mockResolvedValue({ data, error: null });
    await expect(requestSeatDeparture('player', 'table', 2, occupancyId, 'forced')).rejects.toThrow(
      'Departure Request Was Not Confirmed'
    );
  });
  it('passes the original scope and requires a confirmed durable request', async () => {
    mock.rpc.mockResolvedValue({ data: accepted, error: null });
    await expect(
      requestSeatDeparture('player', 'table', 2, occupancyId, 'forced')
    ).resolves.toBeUndefined();
    expect(mock.rpc).toHaveBeenCalledWith('fn_request_seat_departure', {
      p_user_id: 'player',
      p_table_id: 'table',
      p_seat_number: 2,
      p_occupancy_id: occupancyId,
      p_leave_mode: 'forced',
    });
  });
  const admin = {
    actorId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    clubId: 'club',
    reason: 'house decision',
  };
  it('uses the admin transaction and verifies retained authority before returning', async () => {
    mock.rpc.mockResolvedValue({
      data: {
        ...accepted,
        admin_authorization: {
          occupancy_id: occupancyId,
          actor_id: admin.actorId,
          club_id: admin.clubId,
          reason: admin.reason,
        },
      },
      error: null,
    });
    await expect(
      requestSeatDeparture('player', 'table', 2, occupancyId, 'forced', admin)
    ).resolves.toBeUndefined();
    expect(mock.rpc).toHaveBeenCalledWith('fn_request_admin_seat_departure', {
      p_user_id: 'player',
      p_table_id: 'table',
      p_seat_number: 2,
      p_occupancy_id: occupancyId,
      p_actor_id: admin.actorId,
      p_club_id: admin.clubId,
      p_reason: admin.reason,
    });
  });
  it.each([
    undefined,
    {},
    { occupancy_id: 'other' },
    {
      occupancy_id: occupancyId,
      actor_id: admin.actorId,
      club_id: 'wrong',
      reason: admin.reason,
    },
  ])('refuses missing or mismatched administrative proof %#', async (admin_authorization) => {
    mock.rpc.mockResolvedValue({ data: { ...accepted, admin_authorization }, error: null });
    await expect(
      requestSeatDeparture('player', 'table', 2, occupancyId, 'forced', admin)
    ).rejects.toThrow('Admin Departure Authority Was Not Confirmed');
  });
  it('propagates database failure instead of acknowledging the request', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: { message: 'transaction rejected' } });
    await expect(
      requestSeatDeparture('player', 'table', 2, occupancyId, 'voluntary')
    ).rejects.toThrow('transaction rejected');
  });
});

describe('original administrative outcome service boundary', () => {
  it('sends verified actor and full original scope to the read-only RPC', async () => {
    mock.rpc.mockResolvedValue({ data: receipt, error: null });
    expect(await getAdminSeatCashoutReceipt('actor', 'player', 'table', 2, occupancyId)).toEqual(
      receipt
    );
    expect(mock.rpc).toHaveBeenCalledWith('fn_get_admin_seat_cashout_receipt', {
      p_actor_id: 'actor',
      p_user_id: 'player',
      p_table_id: 'table',
      p_seat_number: 2,
      p_occupancy_id: occupancyId,
    });
  });
  it('returns null only for a confirmed absent retained outcome', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: null });
    expect(await getAdminSeatCashoutReceipt('actor', 'player', 'table', 2, occupancyId)).toBe(null);
  });
  it.each(invalid.filter((value) => value !== null))(
    'rejects malformed original outcome %#',
    async (data) => {
      mock.rpc.mockResolvedValue({ data, error: null });
      await expect(
        getAdminSeatCashoutReceipt('actor', 'player', 'table', 2, occupancyId)
      ).rejects.toThrow();
    }
  );
  it('propagates lookup failure rather than authorizing a replacement request', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: { message: 'connection lost' } });
    await expect(
      getAdminSeatCashoutReceipt('actor', 'player', 'table', 2, occupancyId)
    ).rejects.toThrow('connection lost');
  });
});

// A last-moment paid rebuy must be decided by the transaction, not the prior roster read.
describe('Lightning expiry uses a locked unfunded predicate', () => {
  it('selects the guarded RPC and retains the original occupancy and forced mode', async () => {
    const zero = { ...receipt, stack: 0, credited: false };
    mock.rpc.mockImplementation(async (name: string) =>
      name === 'fn_cashout_unfunded_seat_occupancy'
        ? { data: zero, error: null }
        : { data: null, error: null }
    );
    await expect(
      atomicCashout('player', 'table', 2, {
        occupancyId,
        leaveMode: 'forced',
        requireUnfunded: true,
      })
    ).resolves.toBe(0);
    expect(mock.rpc).toHaveBeenCalledWith('fn_cashout_unfunded_seat_occupancy', {
      p_user_id: 'player',
      p_table_id: 'table',
      p_seat_number: 2,
      p_occupancy_id: occupancyId,
      p_leave_mode: 'forced',
    });
  });
  it.each(['BUST_REBUY_PENDING', 'BUST_REBUY_FUNDED'])(
    'preserves the seat on %s without falling back to an unguarded cashout',
    async (message) => {
      mock.rpc.mockResolvedValue({ data: null, error: { message } });
      await expect(
        atomicCashout('player', 'table', 2, {
          occupancyId,
          leaveMode: 'forced',
          requireUnfunded: true,
        })
      ).rejects.toThrow(message);
      expect(mock.rpc.mock.calls.map(([name]) => name)).toEqual([
        'fn_cashout_unfunded_seat_occupancy',
      ]);
    }
  );
});

describe('CLUB_CREDIT_DESTINATION_MISSING bounded exponential backoff and structured reporting', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('backs off per occupancy (15s -> 30s -> 60s -> max 5m), emits reportError once per escalation, and resets on success or seat gone', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));

    const missingDestError = {
      code: '23503',
      message: 'CLUB_CREDIT_DESTINATION_MISSING: player player, club club',
    };
    const destOccupancy = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const arrangeMissing = (
      seats: Array<{ user_id: string; seat_number: number; occupancy_id: string }> = [
        { user_id: 'player', seat_number: 2, occupancy_id: destOccupancy },
      ],
      rpcResult: { data: unknown; error: unknown } = { data: null, error: missingDestError }
    ) => {
      mock.rpc.mockImplementation(async () => rpcResult);
      const chain: any = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        update: vi.fn().mockReturnThis(),
        or: vi.fn().mockResolvedValue({ error: null }),
        is: vi.fn().mockResolvedValue({ data: seats, count: seats.length, error: null }),
      };
      mock.from.mockReturnValue(chain);
    };

    arrangeMissing();

    // 1st failure: executes RPC once, reports structured error once, arms 15s backoff.
    expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError)).toHaveBeenLastCalledWith(
      missingDestError,
      'atomicCashout.club_credit_destination_missing',
      expect.objectContaining({
        userId: 'player',
        tableId: 'table-backoff',
        seatNumber: 2,
        occupancyId: destOccupancy,
        code: '23503',
        escalations: 1,
        backoffMs: 15_000,
      })
    );

    // Immediate retries inside the 15s window do NOT hit Postgres or re-emit reportError.
    vi.advanceTimersByTime(14_999);
    expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);

    // At 15s: 2nd failure escalates to 30s.
    vi.advanceTimersByTime(1);
    expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
    expect(mock.rpc).toHaveBeenCalledTimes(2);
    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(reportError)).toHaveBeenLastCalledWith(
      missingDestError,
      'atomicCashout.club_credit_destination_missing',
      expect.objectContaining({ escalations: 2, backoffMs: 30_000 })
    );

    // Inside 30s window: still skipped.
    vi.advanceTimersByTime(29_999);
    expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
    expect(mock.rpc).toHaveBeenCalledTimes(2);

    // Escalate 30s -> 60s -> 120s -> 240s -> 300s cap (5m).
    const expectedLadder = [60_000, 120_000, 240_000, 300_000, 300_000];
    let prevDelay = 30_000;
    for (let i = 0; i < expectedLadder.length; i++) {
      vi.advanceTimersByTime(i === 0 ? 1 : prevDelay);
      expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
      expect(vi.mocked(reportError)).toHaveBeenLastCalledWith(
        missingDestError,
        'atomicCashout.club_credit_destination_missing',
        expect.objectContaining({
          escalations: i + 3,
          backoffMs: expectedLadder[i],
        })
      );
      prevDelay = expectedLadder[i]!;
    }

    // Seat gone resets the backoff immediately so a future failure starts back at 15s.
    arrangeMissing([]);
    expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
    arrangeMissing();
    const rpcCountBeforeReset = mock.rpc.mock.calls.length;
    expect(await processLeavePending('table-backoff', 'club')).toEqual([]);
    expect(mock.rpc).toHaveBeenCalledTimes(rpcCountBeforeReset + 1);
    expect(vi.mocked(reportError)).toHaveBeenLastCalledWith(
      missingDestError,
      'atomicCashout.club_credit_destination_missing',
      expect.objectContaining({ escalations: 1, backoffMs: 15_000 })
    );

    // Success after cooldown clears backoff cleanly.
    vi.advanceTimersByTime(15_000);
    arrangeMissing([{ user_id: 'player', seat_number: 2, occupancy_id: destOccupancy }], {
      data: {
        ...receipt,
        table_id: 'table-backoff',
        occupancy_id: destOccupancy,
        idempotency_key: 'cashout:occupancy:' + destOccupancy,
      },
      error: null,
    });
    expect(await processLeavePending('table-backoff', 'club')).toEqual([
      { userId: 'player', occupancyId: destOccupancy },
    ]);
  });
});
