import { beforeEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  snapshot: null as any,
  roster: [] as any[],
  payload: '',
  sha256: '',
  refuse: false,
  rpc: vi.fn(),
}));
vi.mock('./client.js', () => ({
  supabase: {
    rpc: (...args: any[]) => {
      const result = fixture.rpc(...args);
      return Object.assign(result, { abortSignal: (_signal: AbortSignal) => result });
    },
    from: (name: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        is: () => Promise.resolve({ data: fixture.roster, error: null }),
        maybeSingle: () => Promise.resolve({ data: fixture.snapshot, error: null }),
      };
      if (!['hand_state_snapshots', 'table_seats'].includes(name)) throw Error('Unexpected read');
      return q;
    },
  },
}));
import {
  HAND_CONTINUATION_RETRY_DELAYS_MS,
  claimLegacyRiverContinuation,
  retainHandContinuation,
} from './handContinuation.js';
import { HandController } from '../../engine/HandController.js';
import type { HandConfig, SeatPlayer } from '../../types.js';
const ids = {
  tournament_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  table_id: 'cccccccc-0000-4000-8000-000000000001',
  lease_generation: 'bbbbbbbb-0000-4000-8000-000000000001',
  permit_id: 'dddddddd-0000-4000-8000-000000000001',
  custody_id: 'eeeeeeee-0000-4000-8000-000000000001',
  hand_number: '42',
  lifecycle: '1',
};
const writer = 'bbbbbbbb-0000-4000-8000-000000000002';
beforeEach(() => {
  fixture.rpc.mockReset();
  fixture.refuse = false;
  fixture.payload = '';
  const config: HandConfig = {
    tableId: ids.table_id,
    handNumber: 42,
    gameVariant: 'plo5',
    smallBlind: 10,
    bigBlind: 20,
    ante: 0,
    isTournament: true,
    rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    bbjConfig: { enabled: false, feeBB: 0, minPotBB: 0, minPlayersDealt: 2 },
  };
  const players: SeatPlayer[] = [1, 2].map((seat) => ({
    seat,
    user_id: 'u' + seat,
    username: 'P' + seat,
    stack: 1000,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  }));
  const c = new HandController(config, players, 1);
  c.start();
  while (c.getState().stage !== 'river') {
    const s = c.getState(),
      p = s.players.find((p) => p.seat === s.currentPlayerSeat)!;
    c.performAction(p.seat, p.bet < s.currentBet ? 'call' : 'check');
  }
  const { deck: _deck, ...state } = c.getState();
  const { isTournament: _t, ...legacyConfig } = config;
  fixture.snapshot = {
    table_id: ids.table_id,
    hand_number: 42,
    state_json: state,
    config_json: legacyConfig,
    created_at: '2026-10-28T23:00:00Z',
    updated_at: '2026-10-28T23:01:00Z',
    stage: 'river',
  };
  fixture.roster = players.map((p) => ({
    id: 's' + p.seat,
    user_id: p.user_id,
    joined_at: '2026-10-28T22:00:00Z',
    stack: 1000,
    seat_number: p.seat,
  }));
  fixture.rpc.mockImplementation(async (name: string, args: any) => {
    if (name === 'fn_f06_hand_number_state')
      return {
        data: {
          ok: true,
          unresolved_permit: { ...ids, generation: ids.lease_generation, state: 'reserved' },
        },
        error: null,
      };
    if (name === 'fn_f06_claim_legacy_river_continuation') {
      fixture.payload = args.p_payload;
      fixture.sha256 = args.p_sha256;
      return { data: { ok: !fixture.refuse, sha256: args.p_sha256 }, error: null };
    }
    if (name === 'fn_f06_claim_hand_continuation')
      return {
        data: {
          ok: true,
          table_id: ids.table_id,
          writer_generation: writer,
          continuation: {
            payload: fixture.payload,
            sha256: fixture.sha256,
            hand_number: '42',
            sequence: '0',
          },
        },
        error: null,
      };
    throw Error('Unexpected RPC ' + name);
  });
});
it('constructs the exact original river, empty unused deck and original financial identity before canonical claim', async () => {
  const result = await claimLegacyRiverContinuation(
    ids.tournament_id,
    writer,
    ids.table_id,
    () => true
  );
  expect(result!.original).toEqual(ids);
  const ctrl = JSON.parse(result!.batch.controller);
  expect(ctrl.state).toEqual(fixture.snapshot.state_json);
  expect(ctrl.deck).toEqual([]);
  expect(ctrl.deckAvailability).toBe('unused_after_river');
  expect(result!.batch.events).toEqual([]);
  expect(result!.seats.map((s) => s.stack_before)).toEqual([1000, 1000]);
  expect(fixture.rpc.mock.calls.map((c) => c[0])).toEqual([
    'fn_f06_hand_number_state',
    'fn_f06_claim_legacy_river_continuation',
    'fn_f06_claim_hand_continuation',
  ]);
});
it('does not claim an earlier street or changed original chair stack', async () => {
  fixture.snapshot.stage = 'turn';
  expect(
    await claimLegacyRiverContinuation(ids.tournament_id, writer, ids.table_id, () => true)
  ).toBeNull();
  expect(fixture.payload).toBe('');
  fixture.snapshot.stage = 'river';
  fixture.roster[0].stack = 999;
  await expect(
    claimLegacyRiverContinuation(ids.tournament_id, writer, ids.table_id, () => true)
  ).rejects.toThrow('Seat Changed');
  expect(fixture.payload).toBe('');
});
it('does not convert a refused legacy admission into canonical ownership', async () => {
  fixture.refuse = true;
  await expect(
    claimLegacyRiverContinuation(ids.tournament_id, writer, ids.table_id, () => true)
  ).rejects.toThrow('Claim Is Unproven');
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
});
it('refuses an unknown or mismatched original write acknowledgement without a retry', async () => {
  const transport = vi.fn(async () => ({
    data: {
      ok: true,
      table_id: ids.table_id,
      hand_number: '42',
      sequence: '999',
      writer_generation: writer,
    },
    error: null,
  }));
  await expect(
    retainHandContinuation(
      ids,
      writer,
      [],
      { version: 1, sequence: 1, controller: 'private', events: [], engine: {} },
      () => true,
      transport
    )
  ).rejects.toThrow('Write Is Unproven');
  expect(transport).toHaveBeenCalledOnce();
});

const privateBatch = {
  version: 1 as const,
  sequence: 1,
  controller: 'PRIVATE_CONTROLLER',
  events: [],
  engine: {},
};
it.each([
  ['ok', 'receipt_not_ok'],
  ['table_id', 'receipt_table_id'],
  ['hand_number', 'receipt_hand_number'],
  ['sequence', 'receipt_sequence'],
  ['sha256', 'receipt_sha256'],
  ['writer_generation', 'receipt_writer_generation'],
])('names only the mismatched %s receipt field without retrying', async (field, reason) => {
  const transport = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
    data: {
      ok: true,
      table_id: ids.table_id,
      hand_number: '42',
      sequence: '1',
      sha256: args.p_sha256,
      writer_generation: writer,
      [field]: 'PRIVATE_RECEIPT',
    },
    error: null,
  }));
  const failure = await retainHandContinuation(
    ids,
    writer,
    [],
    privateBatch,
    () => true,
    transport
  ).catch((error: Error) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toBe(`Hand Continuation Write Is Unproven [${reason}]`);
  expect(JSON.stringify(failure)).not.toContain('PRIVATE');
  expect(transport).toHaveBeenCalledOnce();
});
const noWait = vi.fn(async (_ms: number) => {});
const okReceipt = (args: Record<string, unknown>) => ({
  data: {
    ok: true,
    table_id: ids.table_id,
    hand_number: '42',
    sequence: '1',
    sha256: args.p_sha256,
    writer_generation: writer,
  },
  error: null,
});
const privateError = (code: unknown) => ({
  data: null,
  error: { code, message: 'PRIVATE_MESSAGE', details: 'PRIVATE_CARDS', hint: 'PRIVATE_PAYLOAD' },
});
it.each([
  ['55P03', '55P03', 4],
  ['40001', '40001', 4],
  ['40P01', '40P01', 4],
  ['57014', '57014', 4],
  ['08006', '08006', 4],
  ['PRIVATE_CONTROLLER', 'unknown', 4],
  ['55P03\nsecret', 'unknown', 4],
  [55, 'unknown', 4],
  [null, 'unknown', 4],
  ['', 'unknown', 4],
  ['22023', '22023', 1],
  ['42501', '42501', 1],
  ['55000', '55000', 1],
  ['P0001', 'P0001', 1],
] as const)(
  'retains only a well-shaped SQLSTATE from a returned transport error (%s) after a bounded retry',
  async (code, sqlstate, calls) => {
    noWait.mockClear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const transport = vi.fn(async () => privateError(code));
    const failure = await retainHandContinuation(
      ids,
      writer,
      [],
      privateBatch,
      () => true,
      transport,
      noWait
    ).catch((error: Error) => error);
    expect((failure as Error).message).toBe(
      `Hand Continuation Write Is Unproven [transport_error sqlstate=${sqlstate}]`
    );
    expect(failure).not.toHaveProperty('code');
    expect(failure).not.toHaveProperty('cause');
    expect(transport).toHaveBeenCalledTimes(calls);
    expect(noWait.mock.calls.map((c) => c[0])).toEqual(
      HAND_CONTINUATION_RETRY_DELAYS_MS.slice(0, calls - 1)
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('PRIVATE');
    warn.mockRestore();
  }
);
it('retries a lost acknowledgement with the byte-identical call and accepts the same receipt', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let n = 0;
  const transport = vi.fn(async (_name: string, args: Record<string, unknown>) =>
    ++n < 3 ? privateError(n === 1 ? '' : '08006') : okReceipt(args)
  );
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => true, transport, noWait)
  ).resolves.toBeUndefined();
  expect(transport).toHaveBeenCalledTimes(3);
  const [first, ...rest] = transport.mock.calls;
  expect(first[0]).toBe('fn_f06_retain_hand_continuation');
  for (const call of rest) {
    expect(call[0]).toBe(first[0]);
    expect(call[1]).toEqual(first[1]);
  }
  expect(warn.mock.calls.map((c) => c[0])).toEqual([
    '[HandContinuation] retain retry attempt=2 sqlstate=unknown',
    '[HandContinuation] retain retry attempt=3 sqlstate=08006',
  ]);
  warn.mockRestore();
});
it('stops retrying once ownership changes between attempts', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let current = true;
  const transport = vi.fn(async () => privateError(''));
  const wait = vi.fn(async () => {
    current = false;
  });
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => current, transport, wait)
  ).rejects.toThrow('[owner_changed]');
  expect(transport).toHaveBeenCalledOnce();
  expect(wait).toHaveBeenCalledOnce();
  warn.mockRestore();
});
it('does not retry a receipt that disagrees after a transient retry', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let n = 0;
  const transport = vi.fn(async (_name: string, args: Record<string, unknown>) =>
    ++n === 1
      ? privateError('40001')
      : { ...okReceipt(args), data: { ...okReceipt(args).data, sequence: '2' } }
  );
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => true, transport, noWait)
  ).rejects.toThrow('[receipt_sequence]');
  expect(transport).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});
it('distinguishes lost ownership and missing receipt, preserving successful identity and raw rejection behavior', async () => {
  const transport = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
    data: {
      ok: true,
      table_id: ids.table_id,
      hand_number: '42',
      sequence: '1',
      sha256: args.p_sha256,
      writer_generation: writer,
    },
    error: null,
  }));
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => true, transport)
  ).resolves.toBeUndefined();
  expect(transport).toHaveBeenCalledOnce();
  transport.mockClear();
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => false, transport)
  ).rejects.toThrow('Owner Changed');
  expect(transport).not.toHaveBeenCalled();
  let current = true;
  const lost = vi.fn(async () => {
    current = false;
    return { data: null, error: null };
  });
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => current, lost)
  ).rejects.toThrow('[owner_changed]');
  const absent = vi.fn(async () => ({ data: null, error: null }));
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => true, absent)
  ).rejects.toThrow('[receipt_missing]');
  const original = new Error('transport rejection');
  const rejected = vi.fn(async () => {
    throw original;
  });
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => true, rejected)
  ).rejects.toBe(original);
  expect(lost).toHaveBeenCalledOnce();
  expect(absent).toHaveBeenCalledOnce();
  expect(rejected).toHaveBeenCalledOnce();
});

const frozenReply = { data: null, error: { code: 'P0001', message: 'PLATFORM_FROZEN' } };

it('holds two ordered original batches through the freeze until their exact replies arrive', async () => {
  const { ServerTableEngineBase } = await import('../../engine/ServerTableEngineBase.js');
  const { HandContinuationLane } = await import('../../engine/HandContinuationLane.js');
  let frozen = true;
  let thaw!: () => void;
  let waiting!: () => void;
  const enteredWait = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const waitForRetainedHandThaw = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        thaw = resolve;
        waiting();
      })
  );
  const table = {
    handCount: Number(ids.hand_number),
    handController: {},
    retainedPublicHandState: null,
    lifecycleCanMutate: () => true,
    getEngineLeaseAuthority: () => ({ scope: 'tournament', verified: true, generation: writer }),
    trackWeeklyPayoutOriginalWork: () => {},
    markProgress: vi.fn(),
    waitForRetainedHandThaw,
  };
  const dispatch = vi.fn(async () => {});
  const fail = vi.fn();
  fixture.rpc.mockImplementation(async (_name: string, args: Record<string, unknown>) =>
    frozen
      ? frozenReply
      : { data: { ...okReceipt(args).data, sequence: args.p_sequence }, error: null }
  );
  const lane = new HandContinuationLane(
    0,
    () => JSON.stringify({ handStarted: true, state: {} }),
    () => ({}),
    (batch) =>
      (ServerTableEngineBase.prototype as any).retainOriginalBatch.call(table, ids, [], batch),
    dispatch,
    () => true,
    fail
  );
  const action = { type: 'TURN_CHANGE' as const, seat: 1, availableActions: [] };
  lane.enqueue(action);
  await enteredWait;
  lane.enqueue({ ...action, seat: 2 });
  await Promise.resolve();
  expect(dispatch).not.toHaveBeenCalled();
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  expect(table.retainedPublicHandState).toBeNull();
  expect(table.markProgress).toHaveBeenCalledOnce();
  expect(waitForRetainedHandThaw).toHaveBeenCalledWith(5000);
  frozen = false;
  thaw();
  await lane.drainOwnedWork();
  expect(fixture.rpc.mock.calls.map(([, args]) => args.p_sequence)).toEqual(['1', '1', '2']);
  expect(fixture.rpc.mock.calls[1]).toEqual(fixture.rpc.mock.calls[0]);
  expect(dispatch.mock.calls).toHaveLength(2);
  expect(fail).not.toHaveBeenCalled();
  lane.close();
});

it.each([
  { code: 'P0001', message: 'PLATFORM_FROZEN_UNRELATED' },
  { code: '42501', message: 'PLATFORM_FROZEN' },
])('keeps nonmatching database refusals final during a pause', async (error) => {
  const transport = vi.fn(async () => ({ data: null, error }));
  const waitForThaw = vi.fn(async () => {});
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => true, transport, noWait, {
      maxWaitMs: 300000,
      waitForThaw,
    })
  ).rejects.toThrow('transport_error');
  expect(transport).toHaveBeenCalledOnce();
  expect(waitForThaw).not.toHaveBeenCalled();
});

it('fences a frozen original that lost its owner before thaw, without another write', async () => {
  let current = true;
  const transport = vi.fn(async () => frozenReply);
  const waitForThaw = vi.fn(async () => {
    current = false;
  });
  await expect(
    retainHandContinuation(ids, writer, [], privateBatch, () => current, transport, noWait, {
      maxWaitMs: 300000,
      waitForThaw,
    })
  ).rejects.toThrow('[owner_changed]');
  expect(transport).toHaveBeenCalledOnce();
});

it('expires at the first freeze deadline even when every subsequent reply is frozen', async () => {
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const transport = vi.fn(async () => frozenReply);
    const waitForThaw = vi.fn(async () => {
      now += 4000;
    });
    await expect(
      retainHandContinuation(ids, writer, [], privateBatch, () => true, transport, noWait, {
        maxWaitMs: 10000,
        waitForThaw,
      })
    ).rejects.toThrow('[platform_frozen_timeout]');
    expect(transport).toHaveBeenCalledTimes(3);
    expect(waitForThaw.mock.calls).toEqual([[10000], [6000], [2000]]);
  } finally {
    clock.mockRestore();
  }
});
